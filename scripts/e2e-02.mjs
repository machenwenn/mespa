import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import pg from 'pg'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)
const valueAfter = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const profile = valueAfter('--profile', 'MICRO').toUpperCase()
const repeat = Number(valueAfter('--repeat', profile === 'MICRO' ? '3' : '1'))
const keepDatabase = args.includes('--keep-database')
const skipBuild = args.includes('--skip-build') || process.env.MESPA_E2E_SKIP_BUILD === '1'
const reportDir = valueAfter('--report-dir', join(ROOT, 'docs', 'recette', 'MES-029-rapports'))
const evidencePath = target => relative(ROOT, target)
if (!['MICRO', 'ATELIER'].includes(profile)) throw new Error('--profile attend MICRO ou ATELIER')
if (!Number.isInteger(repeat) || repeat < 1 || repeat > 3) throw new Error('--repeat attend un entier entre 1 et 3')

const adminUrl = process.env.MESPA_E2E_ADMIN_DATABASE_URL ?? process.env.DATABASE_URL
if (!adminUrl) throw new Error('MESPA_E2E_ADMIN_DATABASE_URL ou DATABASE_URL est requis pour créer les bases jetables')
const parsedAdmin = new URL(adminUrl)
if (!['127.0.0.1', 'localhost', '::1'].includes(parsedAdmin.hostname)) {
  throw new Error('E2E-02 refuse toute base non loopback')
}
if (!process.env.MESPA_PYTHON) throw new Error('MESPA_PYTHON est requis : le parcours ne peut pas être simulé')
mkdirSync(reportDir, { recursive: true })

function run(command, commandArgs, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd: ROOT,
      env: { ...process.env, ...options.env },
      stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', chunk => { stdout += String(chunk) })
    child.stderr?.on('data', chunk => { stderr += String(chunk) })
    child.on('error', reject)
    child.on('exit', code => {
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(`${command} ${commandArgs.join(' ')} a échoué (${code})\n${stdout}\n${stderr}`))
    })
  })
}

async function pythonVersion() {
  const result = await run(process.env.MESPA_PYTHON, ['-c', 'import ortools; print(ortools.__version__)'], { capture: true })
  return result.stdout.trim()
}

async function availableLoopbackPort() {
  const server = createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('port loopback indisponible')
  const { port } = address
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  return String(port)
}

async function gitCommit() {
  if (process.env.MESPA_TEST_COMMIT) return process.env.MESPA_TEST_COMMIT
  const result = await run('git', ['rev-parse', 'HEAD'], { capture: true })
  return result.stdout.trim()
}

async function dropDatabase(name) {
  const client = new pg.Client({ connectionString: adminUrl })
  await client.connect()
  try {
    await client.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [name])
    await client.query(`DROP DATABASE IF EXISTS "${name}"`)
  } finally {
    await client.end()
  }
}

async function createDatabase(name) {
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

const ortools = await pythonVersion()
const commit = await gitCommit()
if (!skipBuild) await run('corepack', ['pnpm', 'build'])
const summary = {
  mission: 'MES-029',
  case: 'E2E-02',
  profile,
  seed: 42,
  origin: '2027-01-11T00:00:00.000Z',
  timezone: 'Europe/Paris',
  commit,
  environment: { node: process.version, python: process.env.MESPA_PYTHON, ortools },
  runs: [],
}
let failed = false

for (let iteration = 1; iteration <= repeat; iteration += 1) {
  const runId = `${randomUUID().replaceAll('-', '').slice(0, 12)}-${iteration}`
  const databaseName = `mespa_e2e_${profile.toLowerCase()}_${runId}`.slice(0, 63)
  const junit = join(reportDir, `${profile.toLowerCase()}-${iteration}.xml`)
  const measures = join(reportDir, `${profile.toLowerCase()}-${iteration}.json`)
  const log = join(reportDir, `${profile.toLowerCase()}-${iteration}.log`)
  let databaseUrl
  const startedAt = new Date().toISOString()
  const port = process.env.MESPA_E2E_PORT ?? await availableLoopbackPort()
  try {
    databaseUrl = await createDatabase(databaseName)
    const migrationEnv = { DATABASE_URL: databaseUrl }
    await run(process.execPath, ['scripts/migrate.mjs', 'up'], { env: migrationEnv })
    await run(process.execPath, ['scripts/migrate.mjs', 'status'], { env: migrationEnv })
    await run('corepack', ['pnpm', '--filter', '@mespa/web', 'exec', 'playwright', 'test', '--config=playwright.e2e.config.ts', 'browser/e2e-02.spec.ts', '--workers=1'], {
      env: {
        DATABASE_URL: databaseUrl,
        MESPA_SESSION_SECRET: randomBytes(32).toString('hex'),
        MESPA_E2E_USER_PASSWORD: randomBytes(18).toString('base64url'),
        MESPA_BROWSER_ALLOW_RESET: '1',
        MESPA_E2E_PROFILE: profile,
        MESPA_E2E_RUN_ID: runId,
        MESPA_E2E_PORT: port,
        MESPA_E2E_WORKER_BUDGET_SECONDS: process.env.MESPA_E2E_WORKER_BUDGET_SECONDS ?? (profile === 'ATELIER' ? '90' : '5'),
        MESPA_E2E_JUNIT_PATH: junit,
        MESPA_E2E_MEASURES_PATH: measures,
        MESPA_E2E_LOG_FILE: log,
        MESPA_TEST_COMMIT: commit,
        NEXT_TELEMETRY_DISABLED: '1',
      },
    })
    summary.runs.push({ iteration, runId, databaseName, port, startedAt, finishedAt: new Date().toISOString(), status: 'passed', junit: evidencePath(junit), measures: evidencePath(measures), log: evidencePath(log) })
  } catch (error) {
    failed = true
    summary.runs.push({ iteration, runId, databaseName, port, startedAt, finishedAt: new Date().toISOString(), status: 'failed', junit: evidencePath(junit), measures: evidencePath(measures), log: evidencePath(log), error: error instanceof Error ? error.message : String(error) })
    console.error(error)
    break
  } finally {
    if (!keepDatabase) await dropDatabase(databaseName)
    writeFileSync(join(reportDir, `summary-${profile.toLowerCase()}.json`), `${JSON.stringify(summary, null, 2)}\n`)
  }
}

if (failed) process.exitCode = 1
else console.log(`E2E-02 ${profile}: ${summary.runs.length}/${repeat} exécution(s) réussie(s), rapports dans ${reportDir}`)
