#!/usr/bin/env node
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import pg from 'pg'

import { canonicalize } from './empreinte.mjs'
import { sanitizeUrl } from './perf-02.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const LOOPBACK = ['127.0.0.1', 'localhost', '::1']
const SNAPSHOT_TABLES = [
  'plan_version',
  'plan_segment',
  'plan_segment_active',
  'work_order_operation',
  'work_order_operation_predecessor',
  'manual_lock',
  'simulation',
  'simulation_input',
  'simulation_result',
  'job',
  'command_receipt',
  'outbox_message',
  'audit_event',
]

function parseDatabase(value, label) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${label}: URL PostgreSQL invalide`)
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error(`${label}: protocole PostgreSQL requis`)
  if (!LOOPBACK.includes(url.hostname)) throw new Error(`${label}: cible loopback requise`)
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''))
  if (!database) throw new Error(`${label}: base absente`)
  return { url, database }
}

export function sanitizeDatabaseUrl(value) {
  return sanitizeUrl(value)
}

export function validateRecoveryTarget({
  sourceUrl,
  targetUrl,
  approval,
  sourceConfirm,
  targetConfirm,
  targetInstanceConfirm,
  sourceInstanceConfirm,
  mode = 'logical-diagnostic',
}) {
  if (approval !== 'EXERCICE_ISOLE_AUTORISE') throw new Error('approbation explicite EXERCICE_ISOLE_AUTORISE requise')
  const source = parseDatabase(sourceUrl, 'source')
  const target = parseDatabase(targetUrl, 'cible')
  if (source.url.host === target.url.host) throw new Error('les instances source et cible doivent être distinctes')
  if (mode === 'physical') {
    if (!source.database.endsWith('_ops02_source') || source.database !== target.database) {
      throw new Error('la restauration physique exige la même base *_ops02_source sur les deux instances')
    }
  } else if (!source.database.endsWith('_ops02_source') || !target.database.endsWith('_ops02_target')) {
    throw new Error('les bases doivent porter les suffixes _ops02_source et _ops02_target')
  }
  if (sourceConfirm !== source.database || targetConfirm !== target.database) {
    throw new Error('la confirmation doit nommer exactement les bases source et cible')
  }
  if (sourceInstanceConfirm !== undefined && sourceInstanceConfirm !== source.url.host) {
    throw new Error('confirmation de l’instance source incorrecte')
  }
  if (targetInstanceConfirm !== target.url.host) throw new Error('confirmation de l’instance cible incorrecte')
  return {
    sourceUrl,
    targetUrl,
    sourceDatabase: source.database,
    targetDatabase: target.database,
    sourceInstance: source.url.host,
    targetInstance: target.url.host,
  }
}

function normalizedValue(value) {
  if (value instanceof Date) return value.toISOString()
  if (Buffer.isBuffer(value)) return { buffer: value.toString('hex') }
  if (typeof value === 'bigint') return value.toString()
  if (Array.isArray(value)) return value.map(normalizedValue)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, normalizedValue(entry)]))
  }
  return value
}

export async function snapshotDatabase(databaseUrl) {
  const client = new pg.Client({ connectionString: databaseUrl })
  await client.connect()
  try {
    const tables = {}
    for (const table of SNAPSHOT_TABLES) {
      const result = await client.query(`SELECT * FROM ${table}`)
      const rows = result.rows.map(row => canonicalize(normalizedValue(row))).sort()
      tables[table] = {
        count: rows.length,
        sha256: createHash('sha256').update(rows.join('\n')).digest('hex'),
      }
    }
    const tracking = await client.query('SHOW track_commit_timestamp')
    const committed = tracking.rows[0]?.track_commit_timestamp === 'on'
      ? await client.query('SELECT xid::text, timestamp FROM pg_last_committed_xact()')
      : { rows: [{}] }
    return {
      tables,
      lastCommittedXid: committed.rows[0]?.xid ?? null,
      lastCommittedAt: committed.rows[0]?.timestamp ? new Date(committed.rows[0].timestamp).toISOString() : null,
      commitTimestampTracked: tracking.rows[0]?.track_commit_timestamp === 'on',
    }
  } finally {
    await client.end()
  }
}

export function compareSnapshots(before, after) {
  const differences = []
  const tables = new Set([...Object.keys(before.tables), ...Object.keys(after.tables)])
  for (const table of [...tables].sort()) {
    const left = before.tables[table] ?? null
    const right = after.tables[table] ?? null
    if (left?.count !== right?.count || left?.sha256 !== right?.sha256) {
      differences.push({ table, before: left, after: right })
    }
  }
  return { equal: differences.length === 0, differences }
}

export function isDistinctWalCoverage(markerSegment, coverageSegment) {
  return Boolean(markerSegment && coverageSegment && markerSegment !== coverageSegment)
}

export function evaluateRecovery({
  mode,
  incidentInjected,
  walCovered,
  markerRecovered,
  rpoSeconds,
  rtoSeconds,
  snapshotsEqual,
  workerRestarted,
  expiredLeaseRecovery,
  noDuplicateEffect,
  applicationRollbackChecked,
  degradedModesChecked,
}) {
  const reasons = []
  if (!snapshotsEqual) reasons.push('les instantanés métier diffèrent après restauration')
  if (noDuplicateEffect === false) reasons.push('un effet a été rejoué en double')
  if (typeof rpoSeconds === 'number' && rpoSeconds > 300) reasons.push('RPO supérieur à 5 minutes')
  if (typeof rtoSeconds === 'number' && rtoSeconds > 14_400) reasons.push('RTO supérieur à 4 heures')
  const failed = reasons.length > 0
  if (mode !== 'physical') reasons.push('la restauration logique ne démontre pas le RPO WAL')
  if (incidentInjected !== true) reasons.push('incident réel non injecté sur la source isolée')
  if (!walCovered || markerRecovered !== true || typeof rpoSeconds !== 'number' || rpoSeconds < 0) {
    reasons.push('couverture WAL et dernière transaction récupérée non démontrées')
  }
  if (typeof rtoSeconds !== 'number' || rtoSeconds < 0) reasons.push('RTO non mesuré')
  if (!workerRestarted) reasons.push('redémarrage du worker non démontré')
  if (expiredLeaseRecovery !== true) reasons.push('reprise d’un bail expiré non démontrée')
  if (noDuplicateEffect !== true) reasons.push('absence de double effet non démontrée')
  if (!applicationRollbackChecked) reasons.push('retour applicatif compatible non démontré')
  if (!degradedModesChecked) reasons.push('modes dégradés non démontrés')
  return {
    status: failed ? 'échoué' : reasons.length === 0 ? 'réussi' : 'suspendu',
    reasons: [...new Set(reasons)],
    rpoTargetSeconds: 300,
    rtoTargetSeconds: 14_400,
  }
}

function run(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    execFile(command, args, {
      cwd: options.cwd ?? ROOT,
      env: { ...process.env, ...options.env },
      maxBuffer: 20 * 1024 * 1024,
      timeout: options.timeoutMs ?? 120_000,
    }, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(error, { stdout, stderr }))
      } else {
        resolvePromise({ stdout, stderr })
      }
    })
  })
}

function binary(env, name) {
  return env.MESPA_OPS02_PG_BIN ? join(env.MESPA_OPS02_PG_BIN, name) : name
}

function connectionArgs(url) {
  const parsed = new URL(url)
  return {
    connection: `host=${parsed.hostname} port=${parsed.port || '5432'} user=${decodeURIComponent(parsed.username)} dbname=${decodeURIComponent(parsed.pathname.slice(1))}`,
    password: decodeURIComponent(parsed.password),
  }
}

function assertExternalPath(path, label) {
  const absolute = resolve(path)
  const rel = relative(ROOT, absolute)
  if (rel === '' || (!rel.startsWith('..') && !rel.startsWith('/'))) {
    throw new Error(`${label} doit être hors du dépôt`)
  }
  return absolute
}

async function waitForFile(path, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      accessSync(path, constants.R_OK)
      return
    } catch {
      await new Promise(resolvePromise => setTimeout(resolvePromise, 250))
    }
  }
  throw new Error(`fichier WAL non archivé dans le délai: ${path}`)
}

async function waitForDatabase(url, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 2000 })
    try {
      await client.connect()
      const result = await client.query('SELECT pg_is_in_recovery() AS recovering')
      if (result.rows[0].recovering === false) return
    } catch {
      await new Promise(resolvePromise => setTimeout(resolvePromise, 250))
    } finally {
      await client.end().catch(() => {})
    }
    await new Promise(resolvePromise => setTimeout(resolvePromise, 250))
  }
  throw new Error('instance restaurée non disponible dans le délai')
}

async function sourceWalState(url) {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    const settings = await client.query("SELECT name, setting FROM pg_settings WHERE name IN ('archive_mode', 'archive_command', 'track_commit_timestamp')")
    const values = Object.fromEntries(settings.rows.map(row => [row.name, row.setting]))
    if (values.archive_mode !== 'on' || !values.archive_command || values.track_commit_timestamp !== 'on') {
      throw new Error('archive_mode=on, archive_command et track_commit_timestamp=on sont requis sur la source')
    }
    return values
  } finally {
    await client.end()
  }
}

async function markSourceTransaction(url) {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    const marked = await client.query(`SELECT txid_current()::text AS xid, now() AS at,
      pg_logical_emit_message(true, 'MESPA_OPS02', 'transaction technique de reprise') AS wal_position`)
    const segment = await client.query('SELECT pg_walfile_name(pg_current_wal_lsn()) AS name')
    const switched = await client.query('SELECT pg_switch_wal() AS lsn')
    const afterSwitch = await client.query('SELECT pg_walfile_name(pg_current_wal_lsn()) AS name')
    return {
      xid: marked.rows[0].xid,
      at: new Date(marked.rows[0].at).toISOString(),
      walPosition: marked.rows[0].wal_position,
      segment: segment.rows[0].name,
      segmentAfterSwitch: afterSwitch.rows[0].name,
      switchLsn: switched.rows[0].lsn,
    }
  } finally {
    await client.end()
  }
}

async function switchSourceWal(url) {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    await client.query("SELECT pg_logical_emit_message(true, 'MESPA_OPS02', 'couverture technique de reprise')")
    const segment = await client.query('SELECT pg_walfile_name(pg_current_wal_lsn()) AS name')
    const switched = await client.query('SELECT pg_switch_wal() AS lsn')
    const afterSwitch = await client.query('SELECT pg_walfile_name(pg_current_wal_lsn()) AS name')
    return { segment: segment.rows[0].name, segmentAfterSwitch: afterSwitch.rows[0].name, switchLsn: switched.rows[0].lsn }
  } finally {
    await client.end()
  }
}

async function runVerificationCommand(value, targetUrl) {
  if (!value) return { executed: false, status: 'non exécuté' }
  const parsed = JSON.parse(value)
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.some(part => typeof part !== 'string')) {
    throw new Error('commande de vérification JSON invalide')
  }
  const [command, ...args] = parsed
  try {
    const result = await run(command, args, { env: { DATABASE_URL: targetUrl, NEXT_TELEMETRY_DISABLED: '1' }, timeoutMs: 300_000 })
    const lines = result.stdout.trim().split('\n')
    const payload = lines.length > 0 ? JSON.parse(lines.at(-1)) : {}
    return { executed: true, status: 'réussi', result: payload }
  } catch (error) {
    const stdout = typeof error?.stdout === 'string' ? error.stdout.trim() : ''
    const lines = stdout ? stdout.split('\n') : []
    let payload = { error: error instanceof Error ? error.message : String(error) }
    if (lines.length > 0) {
      try {
        payload = JSON.parse(lines.at(-1))
      } catch {
        payload = { error: stdout.slice(0, 1000) }
      }
    }
    return { executed: true, status: 'échoué', result: payload }
  }
}

function redact(value, secrets) {
  let text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const secret of secrets.filter(Boolean)) text = text.replaceAll(secret, '[expurgé]')
  return text
}

async function logicalDiagnostic(target, env) {
  const workDir = mkdtempSync(join(tmpdir(), 'mespa-ops02-logical-'))
  const backup = join(workDir, 'source.dump')
  const incidentAt = new Date()
  try {
    const before = await snapshotDatabase(target.sourceUrl)
    await run(binary(env, 'pg_dump'), ['--format=custom', '--file', backup, target.sourceUrl], { timeoutMs: 300_000 })
    await run(binary(env, 'pg_restore'), [
      '--dbname', target.targetUrl,
      '--clean',
      '--if-exists',
      '--exit-on-error',
      '--no-owner',
      '--no-privileges',
      backup,
    ], { timeoutMs: 300_000 })
    const after = await snapshotDatabase(target.targetUrl)
    const comparison = compareSnapshots(before, after)
    const rtoSeconds = (Date.now() - incidentAt.getTime()) / 1000
    return {
      mode: 'logical',
      incidentInjected: false,
      incidentAt: incidentAt.toISOString(),
      walCovered: false,
      markerRecovered: false,
      rpoSeconds: null,
      rtoSeconds,
      snapshotsEqual: comparison.equal,
      comparison,
      workerRestarted: false,
      noDuplicateEffect: null,
      applicationRollbackChecked: false,
      degradedModesChecked: false,
      backupPublished: false,
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

async function physicalRecovery(target, env) {
  const required = [
    'MESPA_OPS02_TARGET_DATA_DIR',
    'MESPA_OPS02_WAL_ARCHIVE_DIR',
  ]
  for (const name of required) if (!env[name]) throw new Error(`${name} est requis pour la reprise physique`)
  const dataDir = assertExternalPath(env.MESPA_OPS02_TARGET_DATA_DIR, 'MESPA_OPS02_TARGET_DATA_DIR')
  const walDir = assertExternalPath(env.MESPA_OPS02_WAL_ARCHIVE_DIR, 'MESPA_OPS02_WAL_ARCHIVE_DIR')
  if (existsSync(dataDir) && readdirSync(dataDir).length > 0) throw new Error('le répertoire de données cible doit être vide')
  const walSettings = await sourceWalState(target.sourceUrl)
  const sourceConnection = connectionArgs(target.sourceUrl)
  mkdirSync(resolve(dataDir, '..'), { recursive: true })
  await run(binary(env, 'pg_basebackup'), [
    '--dbname', sourceConnection.connection,
    '--pgdata', dataDir,
    '--format=plain',
    '--wal-method=stream',
    '--checkpoint=fast',
    '--no-password',
  ], {
    env: { PGPASSWORD: sourceConnection.password },
    timeoutMs: 600_000,
  })
  const coverage = await switchSourceWal(target.sourceUrl)
  await waitForFile(join(walDir, coverage.segment))
  const marker = await markSourceTransaction(target.sourceUrl)
  await waitForFile(join(walDir, marker.segment))
  const before = await snapshotDatabase(target.sourceUrl)
  const incidentMs = env.MESPA_OPS02_INCIDENT_AT ? Date.parse(env.MESPA_OPS02_INCIDENT_AT) : Date.now()
  if (!Number.isFinite(incidentMs)) throw new Error('MESPA_OPS02_INCIDENT_AT invalide')
  const incidentAt = new Date(incidentMs)
  if (incidentMs < Date.parse(marker.at)) throw new Error('incident antérieur à la dernière transaction à récupérer')
  if (env.MESPA_OPS02_SOURCE_STOP_COMMAND) {
    const parsed = JSON.parse(env.MESPA_OPS02_SOURCE_STOP_COMMAND)
    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.some(part => typeof part !== 'string')) {
      throw new Error('MESPA_OPS02_SOURCE_STOP_COMMAND doit être un tableau JSON executable')
    }
    const [command, ...commandArgs] = parsed
    await run(command, commandArgs, { timeoutMs: 120_000 })
  }
  const targetUrl = new URL(target.targetUrl)
  const port = targetUrl.port || '5432'
  const listen = targetUrl.hostname === '::1' ? '::1' : '127.0.0.1'
  const configPath = join(dataDir, 'postgresql.conf')
  const hbaPath = join(dataDir, 'pg_hba.conf')
  const escapedWal = walDir.replaceAll("'", "''")
  const escapedData = dataDir.replaceAll("'", "''")
  writeFileSync(hbaPath, 'local all all trust\nhost all all 127.0.0.1/32 scram-sha-256\nhost all all ::1/128 scram-sha-256\n')
  writeFileSync(join(dataDir, 'pg_ident.conf'), '')
  writeFileSync(configPath, `\nlisten_addresses = '${listen}'\nport = ${port}\nhba_file = '${escapedData}/pg_hba.conf'\ntrack_commit_timestamp = on\narchive_mode = off\nrestore_command = 'cp ${escapedWal}/%f %p'\n`, { flag: 'a' })
  writeFileSync(join(dataDir, 'recovery.signal'), '')
  const logPath = `${dataDir}.log`
  let started = false
  try {
    await run(binary(env, 'pg_ctl'), [
      '-D', dataDir,
      '-l', logPath,
      '-o', `-h ${listen} -p ${port} -k /tmp`,
      'start',
    ], { timeoutMs: 120_000 })
    started = true
    await waitForDatabase(target.targetUrl)
    const after = await snapshotDatabase(target.targetUrl)
    const comparison = compareSnapshots(before, after)
    const markerRecovered = after.lastCommittedXid === marker.xid
    const coverageSegmentDistinct = isDistinctWalCoverage(marker.segment, coverage.segment)
    const recoveredMs = after.lastCommittedAt ? Date.parse(after.lastCommittedAt) : null
    const verification = await runVerificationCommand(env.MESPA_OPS02_VERIFY_COMMAND, target.targetUrl)
    const rollback = await runVerificationCommand(env.MESPA_OPS02_APPLICATION_ROLLBACK_COMMAND, target.targetUrl)
    const degraded = await runVerificationCommand(env.MESPA_OPS02_DEGRADED_COMMAND, target.targetUrl)
    const verificationResult = verification.result ?? {}
    const rollbackResult = rollback.result ?? {}
    const degradedResult = degraded.result ?? {}
    return {
      mode: 'physical',
      incidentInjected: Boolean(env.MESPA_OPS02_SOURCE_STOP_COMMAND),
      incidentAt: incidentAt.toISOString(),
      marker,
      walCovered: markerRecovered && coverageSegmentDistinct,
      markerRecovered,
      walArchive: {
        archiveMode: walSettings.archive_mode,
        archiveCommandConfigured: Boolean(walSettings.archive_command),
        trackCommitTimestamp: walSettings.track_commit_timestamp,
        requiredSegment: marker.segment,
        requiredSegmentArchived: true,
        coverageSegment: coverage.segment,
        coverageSegmentArchived: true,
        coverageSegmentDistinct,
        recoveryTarget: 'fin des WAL archivés comprenant la couverture et le marqueur',
      },
      rpoSeconds: recoveredMs === null ? null : (incidentMs - recoveredMs) / 1000,
      recoveredTransactionXid: after.lastCommittedXid,
      recoveredTransactionAt: after.lastCommittedAt,
      rtoSeconds: (Date.now() - incidentMs) / 1000,
      snapshotsEqual: comparison.equal,
      comparison,
      workerRestarted: verificationResult.workerRestarted === true,
      expiredLeaseRecovery: verificationResult.expiredLeaseRecovery === true ? true : verification.executed ? false : null,
      noDuplicateEffect: verificationResult.noDuplicateEffect === true ? true : verification.executed ? false : null,
      applicationRollbackChecked: rollbackResult.applicationRollbackChecked === true,
      degradedModesChecked: degradedResult.degradedModesChecked === true &&
        verificationResult.workerStoppedRead === true && verificationResult.workerStoppedMove === true,
      verification: verification.result ?? null,
      applicationRollback: rollback.result ?? null,
      degradedModes: degraded.result ?? null,
      backupPublished: false,
    }
  } finally {
    if (started && env.MESPA_OPS02_CLEANUP === '1') {
      await run(binary(env, 'pg_ctl'), ['-D', dataDir, '-m', 'fast', 'stop'], { timeoutMs: 120_000 }).catch(() => {})
    }
    if (env.MESPA_OPS02_CLEANUP === '1') rmSync(dataDir, { recursive: true, force: true })
  }
}

function argument(args, name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}

export async function runRecoveryCli(args = process.argv.slice(2), env = process.env) {
  const mode = argument(args, '--mode', 'physical')
  if (!['physical', 'logical-diagnostic'].includes(mode)) throw new Error('--mode attend physical ou logical-diagnostic')
  const target = validateRecoveryTarget({
    sourceUrl: env.MESPA_OPS02_SOURCE_DATABASE_URL,
    targetUrl: env.MESPA_OPS02_TARGET_DATABASE_URL,
    approval: env.MESPA_OPS02_APPROVAL,
    sourceConfirm: env.MESPA_OPS02_SOURCE_CONFIRM,
    targetConfirm: env.MESPA_OPS02_TARGET_CONFIRM,
    sourceInstanceConfirm: env.MESPA_OPS02_SOURCE_INSTANCE_CONFIRM,
    targetInstanceConfirm: env.MESPA_OPS02_TARGET_INSTANCE_CONFIRM,
    mode,
  })
  const result = mode === 'logical-diagnostic'
    ? await logicalDiagnostic(target, env)
    : await physicalRecovery(target, env)
  const evaluation = evaluateRecovery(result)
  const commit = env.MESPA_TEST_COMMIT ?? (await run('git', ['rev-parse', 'HEAD'])).stdout.trim()
  const report = {
    schema: 'mespa-recovery-report-v1',
    mission: 'MES-030',
    case: 'OPS-02',
    commit,
    createdAt: new Date().toISOString(),
    source: sanitizeDatabaseUrl(target.sourceUrl),
    target: sanitizeDatabaseUrl(target.targetUrl),
    result,
    evaluation,
  }
  const defaultDir = join(ROOT, 'docs/recette/MES-030-rapports')
  const reportDir = resolve(argument(args, '--report-dir', env.MESPA_OPS02_REPORT_DIR ?? defaultDir))
  mkdirSync(reportDir, { recursive: true })
  const reportPath = join(reportDir, `ops02-${mode}-${commit.slice(0, 12)}.json`)
  const secrets = [target.sourceUrl, target.targetUrl, new URL(target.sourceUrl).password, new URL(target.targetUrl).password]
  writeFileSync(reportPath, redact(report, secrets) + '\n', { mode: 0o600 })
  return { report, evaluation, reportPath }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await runRecoveryCli()
    console.log(JSON.stringify({ status: result.evaluation.status, reasons: result.evaluation.reasons, report: result.reportPath }, null, 2))
    if (result.evaluation.status !== 'réussi') process.exitCode = 2
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`OPS-02 échoué: ${message}`)
    process.exitCode = 1
  }
}
