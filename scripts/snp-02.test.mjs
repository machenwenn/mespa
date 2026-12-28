import assertStrict from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'

import { DEFAULT_OBJECTIVE_LEVELS, DEFAULT_PRIORITY_CRITERIA } from '../packages/contracts/dist/index.js'
import {
  creerGammePubliee,
  creerOF,
  creerPool,
  creerRessource,
  creerSection,
  creerSessionAuth,
  creerSite,
  enTransaction,
  libererOF,
  lireEntreeSimulation,
  lireResultatSimulation,
} from '../packages/persistence/dist/index.js'
import { traiterProchainJob } from '../apps/worker/dist/jobs.js'

const ROOT = new URL('..', import.meta.url).pathname
const PORT = 3100
const SESSION_SECRET = 'secret-de-test-snp-02-0123456789-abcdefghijklmnopqrstuvwxyz'

async function attendreServeur(logs) {
  for (let tentative = 0; tentative < 120; tentative += 1) {
    let disponible = false
    try {
      const response = await fetch(`http://localhost:${PORT}/api/health`)
      disponible = response.ok
    } catch {
      disponible = false
    }
    if (disponible) return
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error(`serveur Next indisponible : ${logs().slice(-4000)}`)
}

async function creerMonde(pool) {
  const reference = new Date(Math.floor(Date.now() / 1000) * 1000)
  const base = await enTransaction(pool, async client => {
    const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'Europe/Paris')
    const sectionId = await creerSection(client, site.id, 'SNP-E2E', 'Atelier HTTP worker')
    const { resourceId, slotId } = await creerRessource(client, sectionId, 'M-E2E', 'Slot E2E')
    const profile = await client.query(
      `INSERT INTO scheduling_profile (
         section_id, code, version, priorities, objective, frozen_until_seconds, limited_until_seconds
       ) VALUES ($1, 'PROFIL-E2E', 1, $2, $3, 0, 1) RETURNING id`,
      [sectionId, JSON.stringify(DEFAULT_PRIORITY_CRITERIA), JSON.stringify({ levels: DEFAULT_OBJECTIVE_LEVELS })],
    )
    const calendar = await client.query(
      'INSERT INTO calendar (site_id, label) VALUES ($1, $2) RETURNING id',
      [site.id, 'Calendrier E2E'],
    )
    const cycle = await client.query(
      'INSERT INTO calendar_cycle (calendar_id, label) VALUES ($1, $2) RETURNING id',
      [calendar.rows[0].id, 'Continu'],
    )
    await client.query(
      `INSERT INTO calendar_shift (cycle_id, days_of_week, start_local, end_local)
       VALUES ($1, $2, '00:00', '23:59')`,
      [cycle.rows[0].id, [1, 2, 3, 4, 5, 6, 7]],
    )
    await client.query(
      `INSERT INTO calendar_assignment (calendar_id, resource_id, cycle_id, from_at, to_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [calendar.rows[0].id, resourceId, cycle.rows[0].id, new Date(reference.getTime() - 86_400_000), new Date(reference.getTime() + 30 * 86_400_000)],
    )
    const user = await client.query(
      `INSERT INTO mespa_user (email, display_name, password_hash)
       VALUES ($1, 'Ordonnanceur E2E', 'hash-fictif') RETURNING id`,
      [`e2e-${crypto.randomUUID()}@example.invalid`],
    )
    const scope = await client.query(
      `INSERT INTO scope (kind, ref_id) VALUES ('site', $1)
       ON CONFLICT (kind, ref_id) DO UPDATE SET kind = EXCLUDED.kind RETURNING id`,
      [site.id],
    )
    await client.query(
      'INSERT INTO user_role (user_id, role_code, scope_id) VALUES ($1, $2, $3)',
      [user.rows[0].id, 'ordonnanceur', scope.rows[0].id],
    )
    return { siteId: site.id, sectionId, slotId, profileId: profile.rows[0].id, userId: user.rows[0].id }
  })
  const gamme = await creerGammePubliee(pool, {
    siteId: base.siteId,
    articleCode: 'ARTICLE-E2E',
    unit: 'piece',
    revisionCode: 'REV-E2E',
    revisionVersion: 1,
    routingCode: 'GAMME-E2E',
    routingVersion: 1,
    steps: [{
      code: 'OP-E2E',
      position: 1,
      quantityReference: 1,
      quantityUnit: 'piece',
      rawTimeSeconds: 3600,
      rawTimeUnit: 'second',
      setupSeconds: 0,
      startupSeconds: 0,
      efficiencyRatio: 1,
      efficiencyUnit: 'ratio',
      interruptible: false,
      pauseRule: 'AUCUNE',
      slotIds: [base.slotId],
      workforce: [],
      predecessors: [],
    }],
  })
  const order = await creerOF(pool, base.sectionId, {
    quantity: 1,
    unit: 'piece',
    articleRevisionId: gamme.articleRevisionId,
  })
  const release = await libererOF(pool, order.id, {
    routingId: gamme.routingId,
    gammeRevision: 'REV-E2E',
    gammeVersion: 1,
    quantite: 1,
    unite: 'piece',
    versionCalcul: '1',
  }, { at: reference })
  return { ...base, orderId: order.id, operationId: release.operationIds[0] }
}

test('SNP-02 · POST HTTP puis job lu par le worker et CP-SAT réels', { timeout: 120_000 }, async t => {
  assertStrict.ok(process.env.DATABASE_URL, 'DATABASE_URL requis')
  const pool = creerPool(process.env.DATABASE_URL)
  let serveur
  let sortie = ''
  t.after(async () => {
    if (serveur && serveur.exitCode === null) {
      try {
        process.kill(-serveur.pid, 'SIGTERM')
      } catch {
        serveur.kill('SIGTERM')
      }
      serveur.stdout.destroy()
      serveur.stderr.destroy()
      await Promise.race([once(serveur, 'exit'), new Promise(resolve => setTimeout(resolve, 5000))])
    }
    await pool.query('TRUNCATE simulation_input CASCADE').catch(() => undefined)
    await pool.query('DELETE FROM command_receipt').catch(() => undefined)
    await pool.end()
  })

  await pool.query('TRUNCATE simulation_input CASCADE')
  await pool.query('DELETE FROM command_receipt')
  const monde = await creerMonde(pool)
  const cle = crypto.randomUUID()
  const session = await creerSessionAuth(pool, {
    userId: monde.userId,
    secret: SESSION_SECRET,
    purpose: 'session',
    ttlSeconds: 3600,
  })
  const csrf = crypto.randomUUID()
  const headers = {
    'content-type': 'application/json',
    cookie: `mespa_session=${session.token}; mespa_csrf=${csrf}`,
    'x-mespa-csrf': csrf,
    origin: `http://localhost:${PORT}`,
    'idempotency-key': cle,
  }
  serveur = spawn('corepack', [
    'pnpm', '--filter', '@mespa/web', 'exec', 'next', 'dev', '--hostname', '127.0.0.1', '--port', String(PORT),
  ], {
    cwd: ROOT,
    env: { ...process.env, MESPA_SESSION_SECRET: SESSION_SECRET, NEXT_TELEMETRY_DISABLED: '1' },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  serveur.stdout.on('data', data => { sortie += data.toString() })
  serveur.stderr.on('data', data => { sortie += data.toString() })
  await attendreServeur(() => sortie)

  const response = await fetch(`http://localhost:${PORT}/api/v1/simulations`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      schemaVersion: 1,
      sectionId: monde.sectionId,
      horizonSeconds: 7200,
      profileId: monde.profileId,
      label: 'Preuve HTTP worker SNP-02',
      parameters: { seed: 42, threads: 1, timeBudgetSeconds: 5 },
      hypotheses: [],
    }),
  })
  const accepted = await response.json()
  assertStrict.equal(response.status, 202, JSON.stringify(accepted))
  assertStrict.equal(accepted.schemaVersion, 1)
  assertStrict.ok(accepted.simulationId)
  assertStrict.ok(accepted.jobId)
  assertStrict.ok(accepted.inputId)

  const entree = await enTransaction(pool, client => lireEntreeSimulation(client, accepted.inputId))
  assertStrict.ok(entree)
  assertStrict.equal(entree.payload.inputId, accepted.inputId)
  assertStrict.equal(entree.payload.operations.length, 1)
  assertStrict.equal(entree.payload.operations[0].id, monde.operationId)
  assertStrict.equal(entree.payload.operations[0].calculatedRemainingSeconds, 3600)
  assertStrict.equal(entree.snapshotVersion, 2)
  assertStrict.match(entree.businessFingerprint, /^[0-9a-f]{64}$/)
  assertStrict.match(entree.parametersFingerprint, /^[0-9a-f]{64}$/)

  const issue = await traiterProchainJob(pool, 'worker-snp-02-http', {
    budgetSeconds: 5,
    pythonPath: process.env.MESPA_PYTHON,
  })
  const job = await pool.query('SELECT last_error FROM job WHERE id = $1', [accepted.jobId])
  assertStrict.deepEqual(issue, { jobId: accepted.jobId, issue: 'succeeded' }, job.rows[0]?.last_error)
  const resultat = await enTransaction(pool, client => lireResultatSimulation(client, accepted.simulationId))
  assertStrict.ok(resultat)
  assertStrict.equal(resultat.payload.verified, true)
  assertStrict.equal(resultat.payload.format, 'mespa-industrial-v1')
  assertStrict.equal(resultat.payload.segments.length, 1)
  assertStrict.equal(resultat.payload.segments[0].operationId, monde.operationId)
  assertStrict.equal(resultat.payload.segments[0].slotId, monde.slotId)
  assertStrict.equal(resultat.payload.segments[0].end - resultat.payload.segments[0].start, 3600)
  assertStrict.equal(resultat.payload.verificationScope, 'original-snapshot')
  assertStrict.equal(resultat.payload.engageable, true)

  const rejou = await fetch(`http://localhost:${PORT}/api/v1/simulations`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      schemaVersion: 1,
      sectionId: monde.sectionId,
      horizonSeconds: 7200,
      profileId: monde.profileId,
      label: 'Preuve HTTP worker SNP-02',
      parameters: { seed: 42, threads: 1, timeBudgetSeconds: 5 },
      hypotheses: [],
    }),
  })
  assertStrict.equal(rejou.status, 202)
  assertStrict.deepEqual(await rejou.json(), accepted)
})
