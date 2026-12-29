import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import pg from 'pg'

import { preparePerformanceStack } from './perf-02-load.mjs'
import { runPerformanceCli } from './perf-02.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

function argument(args, name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}

function run(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env: { ...process.env, ...options.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += String(chunk) })
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    child.on('error', reject)
    child.on('exit', code => {
      if (code === 0) resolvePromise({ stdout, stderr })
      else reject(new Error(`${command} ${args.join(' ')} a échoué (${code})\n${stdout}\n${stderr}`))
    })
  })
}

async function availablePort() {
  const server = createServer()
  await new Promise((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolvePromise)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('port loopback indisponible')
  const { port } = address
  await new Promise((resolvePromise, reject) => server.close(error => error ? reject(error) : resolvePromise()))
  return String(port)
}

async function createDatabase(adminUrl, name) {
  const client = new pg.Client({ connectionString: adminUrl })
  await client.connect()
  try {
    await client.query(`CREATE DATABASE "${name}"`)
  } finally {
    await client.end()
  }
  const url = new URL(adminUrl)
  url.pathname = `/${name}`
  return url.toString()
}

async function dropDatabase(adminUrl, name) {
  const client = new pg.Client({ connectionString: adminUrl })
  await client.connect()
  try {
    await client.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [name])
    await client.query(`DROP DATABASE IF EXISTS "${name}"`)
  } finally {
    await client.end()
  }
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    child.kill('SIGTERM')
  }
  let timer
  await Promise.race([
    exited,
    new Promise(resolvePromise => {
      timer = setTimeout(resolvePromise, 5000)
      timer.unref()
    }),
  ])
  if (timer) clearTimeout(timer)
  if (child.exitCode === null && child.signalCode === null) {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
    await exited
  }
}

async function waitWeb(baseURL, child, logs) {
  for (let attempt = 0; attempt < 160; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Next arrêté: ${logs()}`)
    try {
      const response = await fetch(`${baseURL}/api/health`)
      if (response.ok) return
    } catch {
      await new Promise(resolve => setTimeout(resolve, 250))
      continue
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`Next indisponible: ${logs()}`)
}

async function waitWorker(pool, workerId, child, logs) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Worker arrêté: ${logs()}`)
    const result = await pool.query('SELECT count(*)::int AS count FROM worker_heartbeat WHERE worker_id = $1', [workerId])
    if (result.rows[0].count > 0) return
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`Worker indisponible: ${logs()}`)
}

async function main() {
  const args = process.argv.slice(2)
  const profile = argument(args, '--profile', 'CALCUL').toUpperCase()
  const variant = argument(args, '--variant', 'normal')
  const horizonDays = Number(argument(args, '--horizon-days', '30'))
  const sectionKey = argument(args, '--section-key', 'A').toUpperCase()
  const sessions = Number(argument(args, '--sessions', '1'))
  const concurrent = args.includes('--concurrent')
  if (![1, 2].includes(sessions)) throw new Error('--sessions attend 1 ou 2')
  if (concurrent && sessions !== 2) throw new Error('--concurrent exige --sessions 2')
  const prepareOnly = args.includes('--prepare-only')
  const keepDatabase = args.includes('--keep-database')
  const adminUrl = process.env.MESPA_PERF_ADMIN_DATABASE_URL
  if (!adminUrl) throw new Error('MESPA_PERF_ADMIN_DATABASE_URL est requis')
  const parsedAdmin = new URL(adminUrl)
  if (!['127.0.0.1', 'localhost', '::1'].includes(parsedAdmin.hostname)) throw new Error('administration loopback requise')
  if (process.env.MESPA_PERF_APPROVAL !== 'CHARGE_ISOLE_AUTORISEE') throw new Error('MESPA_PERF_APPROVAL=CHARGE_ISOLE_AUTORISEE est requis')
  if (!process.env.MESPA_PYTHON) throw new Error('MESPA_PYTHON est requis')
  if (!['ATELIER', 'CALCUL', 'VUE', 'VOLUME'].includes(profile)) throw new Error('--profile attend ATELIER, CALCUL, VUE ou VOLUME')
  if (profile === 'ATELIER' && !['A', 'B'].includes(sectionKey)) throw new Error('--section-key attend A ou B pour ATELIER')
  const runId = crypto.randomUUID().replaceAll('-', '').slice(0, 12)
  const databaseName = `mespa_perf02_${profile.toLowerCase()}_${runId}`.slice(0, 63)
  const port = await availablePort()
  const baseURL = `http://localhost:${port}`
  const commit = argument(args, '--commit', process.env.MESPA_TEST_COMMIT ?? (await run('git', ['rev-parse', 'HEAD'])).stdout.trim())
  const reportRoot = resolve(argument(args, '--report-dir', join(ROOT, 'docs/recette/MES-030-rapports')))
  const reportDir = join(reportRoot, runId)
  mkdirSync(reportDir, { recursive: true })
  const base = join(reportDir, `campaign-${profile.toLowerCase()}-${variant}-${commit.slice(0, 12)}`)
  const summary = {
    schema: 'mespa-performance-campaign-v1',
    mission: 'MES-030',
    case: 'PERF-02',
    profile,
    variant,
    horizonDays,
    sectionKey: profile === 'ATELIER' ? sectionKey : null,
    sessions,
    concurrent,
    commit,
    databaseName,
    port,
    baseURL,
    status: 'running',
    prepareOnly,
    createdAt: new Date().toISOString(),
  }
  let databaseUrl
  let pool
  let web
  let worker
  let logs = ''
  const sessionSecret = randomBytes(32).toString('hex')
  const sanitize = value => String(value)
    .replaceAll(sessionSecret, '[secret-session]')
    .replaceAll(adminUrl, '[admin-url]')
    .replaceAll(databaseUrl ?? '', '[database-url]')
    .replace(/(mespa_session=)[^;\s]+/g, '$1[cookie]')
    .replace(/(mespa_csrf=)[^;\s]+/g, '$1[jeton]')
  const record = chunk => { logs += `${sanitize(chunk)}\n` }
  const launch = (args, env, cwd = ROOT) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: { ...process.env, ...env },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', record)
    child.stderr.on('data', record)
    return child
  }
  try {
    databaseUrl = await createDatabase(adminUrl, databaseName)
    await run(process.execPath, ['scripts/migrate.mjs', 'up'], { env: { DATABASE_URL: databaseUrl } })
    const common = {
      DATABASE_URL: databaseUrl,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      MESPA_SESSION_SECRET: sessionSecret,
      MESPA_BROWSER_ALLOW_RESET: '1',
      MESPA_TEST_REFERENCE_DATE: '2027-01-11T00:00:00.000Z',
    }
    web = launch([resolve(ROOT, 'apps/web/node_modules/next/dist/bin/next'), 'start', '--port', port, '--hostname', '127.0.0.1'], common, resolve(ROOT, 'apps/web'))
    const workerId = `perf02-${runId}`
    worker = launch([resolve(ROOT, 'apps/worker/dist/index.js')], {
      ...common,
      MESPA_WORKER_ID: workerId,
      MESPA_WORKER_INTERVAL_MS: '1000',
      MESPA_WORKER_LEASE_SECONDS: '2',
      MESPA_WORKER_BUDGET_SECONDS: argument(args, '--initial-budget-seconds', '60'),
    })
    await waitWeb(baseURL, web, () => logs)
    pool = new pg.Pool({ connectionString: databaseUrl, max: 20 })
    await waitWorker(pool, workerId, worker, () => logs)
    const prepared = await preparePerformanceStack({
      pool,
      baseURL,
      profile,
      variant,
      horizonDays,
      initialBudgetSeconds: Number(argument(args, '--initial-budget-seconds', profile === 'ATELIER' ? '90' : '60')),
      sectionKey,
    })
    const { env: preparedEnv, ...preparation } = prepared
    summary.preparation = preparation
    summary.status = 'préparé'
    if (!prepareOnly) {
      await stopChild(worker)
      const measurementWorkerId = `${workerId}-measure`
      const measurementBudgetSeconds = argument(args, '--time-budget-seconds', '60')
      worker = launch([resolve(ROOT, 'apps/worker/dist/index.js')], {
        ...common,
        MESPA_WORKER_ID: measurementWorkerId,
        MESPA_WORKER_INTERVAL_MS: '1000',
        MESPA_WORKER_LEASE_SECONDS: '2',
        MESPA_WORKER_BUDGET_SECONDS: measurementBudgetSeconds,
      })
      await waitWorker(pool, measurementWorkerId, worker, () => logs)
      summary.measurementWorker = { workerId: measurementWorkerId, budgetSeconds: Number(measurementBudgetSeconds) }
      const postgresqlVersion = (await pool.query('SHOW server_version')).rows[0].server_version
      const runSession = sessionIndex => runPerformanceCli([
        '--profile', profile,
        '--variant', variant,
        '--metrics', argument(args, '--metrics', 'plan-read,gantt-5000,local-gesture,validated-move,calculate-1000'),
        '--iterations', argument(args, '--iterations', '30'),
        '--calculate-iterations', argument(args, '--calculate-iterations', argument(args, '--iterations', '20')),
        '--warmups', argument(args, '--warmups', '3'),
        '--sessions', String(sessions),
        '--session-index', String(sessionIndex),
        ...(concurrent ? ['--concurrent'] : []),
        '--report-dir', reportDir,
        '--scenario-module', resolve(ROOT, 'scripts/perf-02-scenario.mjs'),
        '--commit', commit,
      ], {
        ...process.env,
        ...preparedEnv,
        MESPA_TEST_COMMIT: commit,
        MESPA_PERF_DATABASE_URL: databaseUrl,
        MESPA_PERF_HORIZON_DAYS: String(horizonDays),
        MESPA_PERF_TIME_BUDGET_SECONDS: argument(args, '--time-budget-seconds', '60'),
        MESPA_PERF_CALCULATION_TIMEOUT_MS: argument(args, '--calculation-timeout-ms', '60000'),
        MESPA_PERF_POSTGRESQL_VERSION: postgresqlVersion,
        MESPA_PERF_SESSIONS: String(sessions),
        MESPA_PERF_SESSION_INDEX: String(sessionIndex),
        MESPA_PERF_CONCURRENT: String(concurrent),
      })
      const measuredList = []
      if (concurrent) measuredList.push(...await Promise.all([runSession(0), runSession(1)]))
      else for (let sessionIndex = 0; sessionIndex < sessions; sessionIndex += 1) measuredList.push(await runSession(sessionIndex))
      const statuses = measuredList.map(measured => measured.validation.status)
      const status = statuses.includes('échoué') ? 'échoué' : statuses.every(candidate => candidate === 'réussi') ? 'réussi' : 'suspendu'
      summary.measurement = {
        status,
        reasons: measuredList.flatMap(measured => measured.validation.reasons.map(reason => `session ${measured.report.load.sessionIndex}: ${reason}`)),
        artifacts: measuredList.length === 1
          ? measuredList[0].report.artifacts
          : measuredList.map(measured => ({ sessionIndex: measured.report.load.sessionIndex, ...measured.report.artifacts })),
      }
      summary.status = status
    }
  } catch (error) {
    summary.status = 'échoué'
    summary.error = sanitize(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  } finally {
    await stopChild(worker)
    await stopChild(web)
    await pool?.end().catch(() => {})
    if (databaseUrl && !keepDatabase) await dropDatabase(adminUrl, databaseName).catch(error => {
      summary.cleanupError = sanitize(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    })
    summary.finishedAt = new Date().toISOString()
    writeFileSync(`${base}.json`, `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 })
    writeFileSync(`${base}.log`, sanitize(logs), { mode: 0o600 })
  }
  if (!prepareOnly && !['réussi'].includes(summary.status) && !process.exitCode) process.exitCode = 2
  console.log(JSON.stringify({ status: summary.status, report: `${base}.json`, measurement: summary.measurement ?? null }, null, 2))
}

main().catch(error => {
  console.error(`Campagne PERF-02 échouée: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
