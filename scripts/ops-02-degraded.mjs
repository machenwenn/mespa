#!/usr/bin/env node
import { execFile } from 'node:child_process'

import pg from 'pg'

function run(command, args, env = process.env) {
  return new Promise((resolvePromise, reject) => {
    execFile(command, args, { env, timeout: 120_000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }))
      else resolvePromise({ stdout, stderr })
    })
  })
}

function command(value, name) {
  const parsed = JSON.parse(value)
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.some(part => typeof part !== 'string')) {
    throw new Error(`${name} doit être un tableau JSON executable`)
  }
  return parsed
}

async function counts(pool) {
  const result = await pool.query(`SELECT
    (SELECT count(*)::int FROM plan_version) AS versions,
    (SELECT count(*)::int FROM plan_segment_active) AS segments,
    (SELECT count(*)::int FROM command_receipt) AS receipts,
    (SELECT count(*)::int FROM simulation_result) AS results,
    (SELECT count(*)::int FROM outbox_message) AS events,
    (SELECT count(*)::int FROM audit_event) AS audits`)
  return result.rows[0]
}

async function waitReady(url) {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 2000 })
    try {
      await client.connect()
      await client.query('SELECT 1')
      return
    } catch {
      await new Promise(resolvePromise => setTimeout(resolvePromise, 250))
    } finally {
      await client.end().catch(() => {})
    }
  }
  throw new Error('base cible non rétablie dans le délai')
}

async function main() {
  if (process.env.MESPA_OPS02_DEGRADED_APPROVAL !== 'DEGRADATION_ISOLE_AUTORISEE') {
    throw new Error('MESPA_OPS02_DEGRADED_APPROVAL=DEGRADATION_ISOLE_AUTORISEE est requis')
  }
  const url = new URL(process.env.DATABASE_URL)
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname) || !/_(ops02_source|ops02_target)$/.test(url.pathname)) {
    throw new Error('base loopback *_ops02_source ou *_ops02_target requise')
  }
  const stop = command(process.env.MESPA_OPS02_TARGET_STOP_COMMAND, 'MESPA_OPS02_TARGET_STOP_COMMAND')
  const start = command(process.env.MESPA_OPS02_TARGET_START_COMMAND, 'MESPA_OPS02_TARGET_START_COMMAND')
  const mutation = command(process.env.MESPA_OPS02_MUTATION_COMMAND, 'MESPA_OPS02_MUTATION_COMMAND')
  let pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 })
  let stopped = false
  try {
    const before = await counts(pool)
    await pool.end()
    pool = null
    await run(stop[0], stop.slice(1))
    stopped = true
    let refusal = null
    try {
      await run(mutation[0], mutation.slice(1))
    } catch (error) {
      refusal = `${error?.stdout ?? ''}\n${error?.stderr ?? ''}\n${error instanceof Error ? error.message : String(error)}`
    }
    const explicitRefusal = Boolean(refusal && /ECONNREFUSED|connection|connexion|database|base de données|terminating connection|server closed|timeout/i.test(refusal))
    await run(start[0], start.slice(1))
    stopped = false
    await waitReady(process.env.DATABASE_URL)
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 })
    const after = await counts(pool)
    const unchanged = JSON.stringify(before) === JSON.stringify(after)
    const result = {
      degradedModesChecked: explicitRefusal && unchanged,
      explicitMutationRefusal: explicitRefusal,
      countersUnchanged: unchanged,
      before,
      after,
    }
    console.log(JSON.stringify(result))
    if (!result.degradedModesChecked) process.exitCode = 2
  } finally {
    if (stopped) await run(start[0], start.slice(1)).catch(() => {})
    await pool?.end().catch(() => {})
  }
}

main().catch(error => {
  console.error(`Dégradation OPS-02 échouée: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
