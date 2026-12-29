import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import pg from 'pg'

import { ORIGINE } from './e2e-02-types'

const APP_ROOT = fileURLToPath(new URL('../', import.meta.url))
const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const NEXT_BIN = fileURLToPath(new URL('../node_modules/next/dist/bin/next', import.meta.url))
const WORKER_BIN = fileURLToPath(new URL('../../worker/dist/index.js', import.meta.url))

interface JobView {
  state: string
  solver_status: string | null
  decision: string | null
  error: string | null
  attempts: number
  lease_token: string | null
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export class E2ERuntime {
  readonly pool: pg.Pool
  readonly baseURL: string
  readonly workerId: string
  private readonly port: string
  private readonly sessionSecret: string
  private readonly password: string
  private web: ChildProcess | undefined
  private worker: ChildProcess | undefined
  private logs: string[] = []

  constructor() {
    const databaseUrl = process.env.DATABASE_URL
    const sessionSecret = process.env.MESPA_SESSION_SECRET
    const password = process.env.MESPA_E2E_USER_PASSWORD
    if (!databaseUrl || !sessionSecret || sessionSecret.length < 32 || !password || password.length < 12) {
      throw new Error('DATABASE_URL, MESPA_SESSION_SECRET et MESPA_E2E_USER_PASSWORD sont requis')
    }
    const url = new URL(databaseUrl)
    if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname) || !url.pathname.includes('e2e')) {
      throw new Error('E2E-02 exige une base jetable loopback dont le nom contient e2e')
    }
    if (process.env.MESPA_BROWSER_ALLOW_RESET !== '1') throw new Error('MESPA_BROWSER_ALLOW_RESET=1 est requis sur la base jetable')
    if (!process.env.MESPA_PYTHON) throw new Error('MESPA_PYTHON est requis pour le processus CP-SAT réel')
    this.pool = new pg.Pool({ connectionString: databaseUrl, max: 20 })
    this.sessionSecret = sessionSecret
    this.password = password
    this.port = process.env.MESPA_E2E_PORT ?? '53029'
    this.baseURL = `http://localhost:${this.port}`
    this.workerId = `worker-e2e-${process.env.MESPA_E2E_RUN_ID ?? 'local'}`
  }

  get userPassword(): string {
    return this.password
  }

  get workerProcessId(): number | undefined {
    return this.worker?.pid
  }

  get webProcessId(): number | undefined {
    return this.web?.pid
  }

  private environment(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      MESPA_SESSION_SECRET: this.sessionSecret,
      MESPA_BROWSER_ALLOW_RESET: '1',
      MESPA_TEST_REFERENCE_DATE: ORIGINE,
      MESPA_WORKER_ID: this.workerId,
      MESPA_WORKER_INTERVAL_MS: '1000',
      MESPA_WORKER_LEASE_SECONDS: process.env.MESPA_E2E_LEASE_SECONDS ?? '2',
      MESPA_WORKER_BUDGET_SECONDS: process.env.MESPA_E2E_WORKER_BUDGET_SECONDS ?? (process.env.MESPA_E2E_PROFILE === 'ATELIER' ? '90' : '5'),
    }
  }

  private sanitize(value: string): string {
    return value
      .replaceAll(this.sessionSecret, '[secret-session]')
      .replaceAll(this.password, '[mot-de-passe]')
      .replaceAll(process.env.DATABASE_URL ?? '', '[database-url]')
      .replace(/Bearer\s+[A-Za-z0-9._~-]+/g, 'Bearer [jeton]')
      .replace(/(mespa_session=)[^;\s]+/g, '$1[cookie]')
      .replace(/(mespa_csrf=)[^;\s]+/g, '$1[jeton]')
  }

  private record(source: string, chunk: unknown): void {
    const line = `[${source}] ${this.sanitize(String(chunk))}`
    this.logs.push(line)
    if (this.logs.length > 500) this.logs.splice(0, this.logs.length - 500)
  }

  private launch(source: string, args: string[], cwd: string): ChildProcess {
    const child = spawn(process.execPath, args, {
      cwd,
      env: this.environment(),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout?.on('data', chunk => this.record(source, chunk))
    child.stderr?.on('data', chunk => this.record(source, chunk))
    child.on('exit', (code, signal) => this.record(source, `arrêt code=${code ?? 'null'} signal=${signal ?? 'null'}`))
    return child
  }

  async startWeb(): Promise<void> {
    if (this.web && this.web.exitCode === null && this.web.signalCode === null) return
    this.web = this.launch('web', [NEXT_BIN, 'start', '--port', this.port, '--hostname', '127.0.0.1'], APP_ROOT)
    for (let attempt = 0; attempt < 160; attempt += 1) {
      if (this.web.exitCode !== null || this.web.signalCode !== null) throw new Error(`Next arrêté pendant le démarrage\n${this.logs.join('\n')}`)
      try {
        const response = await fetch(`${this.baseURL}/api/health`)
        if (response.ok) return
      } catch {
        await delay(250)
        continue
      }
      await delay(250)
    }
    throw new Error(`Next indisponible\n${this.logs.join('\n')}`)
  }

  async startWorker(): Promise<void> {
    if (this.worker && this.worker.exitCode === null && this.worker.signalCode === null) return
    const before = await this.pool.query<{ count: number }>('SELECT count(*)::int AS count FROM worker_heartbeat WHERE worker_id = $1', [this.workerId])
    this.worker = this.launch('worker', [WORKER_BIN], ROOT)
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (this.worker.exitCode !== null || this.worker.signalCode !== null) throw new Error(`Worker arrêté pendant le démarrage\n${this.logs.join('\n')}`)
      const current = await this.pool.query<{ count: number }>('SELECT count(*)::int AS count FROM worker_heartbeat WHERE worker_id = $1', [this.workerId])
      if (current.rows[0]!.count > before.rows[0]!.count) return
      await delay(250)
    }
    throw new Error(`Worker indisponible\n${this.logs.join('\n')}`)
  }

  private async stopChild(child: ChildProcess | undefined, signal: NodeJS.Signals): Promise<void> {
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    try {
      process.kill(-child.pid!, signal)
    } catch {
      child.kill(signal)
    }
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      exited,
      new Promise(resolve => {
        timer = setTimeout(resolve, 5000)
        timer.unref()
      }),
    ])
    if (timer) clearTimeout(timer)
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
      await exited
    }
  }

  async stopWeb(): Promise<void> {
    await this.stopChild(this.web, 'SIGTERM')
    this.web = undefined
  }

  async stopWorker(signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
    await this.stopChild(this.worker, signal)
    this.worker = undefined
  }

  async restartAll(): Promise<void> {
    await Promise.all([this.stopWeb(), this.stopWorker()])
    await Promise.all([this.startWeb(), this.startWorker()])
  }

  async waitJob(jobId: string, expected: 'SUCCEEDED' | 'RUNNING' = 'SUCCEEDED', timeoutMs = 180_000): Promise<JobView> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const result = await this.pool.query<JobView>(
        `SELECT j.state, sr.solver_status, sr.payload->'verification'->>'decision' AS decision,
           j.last_error AS error, j.attempt AS attempts, j.lease_token
         FROM job j LEFT JOIN simulation_result sr ON sr.job_id = j.id WHERE j.id = $1`,
        [jobId],
      )
      const row = result.rows[0]
      if (!row) throw new Error(`job ${jobId} introuvable`)
      if (row.state === expected) return row
      if (expected === 'RUNNING' && ['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(row.state)) {
        throw new Error(`job ${jobId} terminé avant interruption: ${row.state}`)
      }
      if (['FAILED', 'CANCELLED'].includes(row.state) && expected !== row.state) {
        throw new Error(`job ${jobId} ${row.state}: ${row.error ?? 'sans détail'}`)
      }
      await delay(250)
    }
    throw new Error(`délai dépassé pour le job ${jobId} en attente de ${expected}`)
  }

  async waitForWorkerLog(fragment: string, timeoutMs = 30_000): Promise<string> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const line = this.logs.find(candidate => candidate.includes(fragment))
      if (line) return line
      await delay(50)
    }
    throw new Error(`journal worker absent pour « ${fragment} »\n${this.logs.join('\n')}`)
  }

  writeLogs(): void {
    const target = process.env.MESPA_E2E_LOG_FILE
    if (!target) return
    mkdirSync(dirname(target), { recursive: true })
    appendFileSync(target, `${this.logs.join('\n')}\n`, { mode: 0o600 })
  }

  async close(): Promise<void> {
    await Promise.all([this.stopWeb(), this.stopWorker()])
    this.writeLogs()
    await this.pool.end()
  }
}
