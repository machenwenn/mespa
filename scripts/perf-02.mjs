#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statfsSync, writeFileSync } from 'node:fs'
import { cpus, platform, release, totalmem } from 'node:os'
import { performance } from 'node:perf_hooks'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

export const PERFORMANCE_TARGETS = Object.freeze([
  { id: 'plan-read', label: 'Lecture paginée du plan', targetMs: 500, minimumSamples: 30, warmupCount: 3 },
  { id: 'gantt-5000', label: 'Gantt interactif de 5 000 segments', targetMs: 2000, minimumSamples: 30, warmupCount: 3 },
  { id: 'local-gesture', label: 'Geste local après chargement', targetMs: 200, minimumSamples: 30, warmupCount: 3 },
  { id: 'validated-move', label: 'Déplacement validé', targetMs: 1000, minimumSamples: 30, warmupCount: 3 },
  { id: 'calculate-1000', label: 'Calcul vérifié de 1 000 opérations', targetMs: 60_000, minimumSamples: 20, warmupCount: 3 },
])

function finiteDuration(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

export function nearestRank(values, percentile) {
  if (!Array.isArray(values) || values.length === 0) throw new RangeError('série vide')
  if (!Number.isFinite(percentile) || percentile <= 0 || percentile > 1) throw new RangeError('percentile hors borne')
  const sorted = [...values].sort((left, right) => left - right)
  if (sorted.some(value => !finiteDuration(value))) throw new RangeError('durée invalide')
  return sorted[Math.ceil(percentile * sorted.length) - 1]
}

function rate(count, total) {
  return total === 0 ? null : count / total
}

export function coveredBySuccessful(attempts, predicate) {
  return attempts.length > 0 && attempts.every(predicate)
}

export function summarizeAttempts({ name, targetMs, minimumSamples, warmups = [], attempts = [] }) {
  const all = [...warmups, ...attempts]
  const validDurations = attempts
    .filter(attempt => attempt.ok === true && attempt.timeout !== true && !attempt.invalid && finiteDuration(attempt.durationMs))
    .map(attempt => attempt.durationMs)
  const errorCount = all.filter(attempt => attempt.ok !== true).length
  const timeoutCount = all.filter(attempt => attempt.timeout === true).length
  const invalidCount = all.filter(attempt => Boolean(attempt.invalid)).length
  const conflictCount = all.filter(attempt => attempt.conflict === true).length
  const count = validDurations.length
  const complete = count >= minimumSamples && errorCount === 0 && invalidCount === 0
  const p50Ms = count > 0 ? nearestRank(validDurations, 0.5) : null
  const p95Ms = count > 0 ? nearestRank(validDurations, 0.95) : null
  const maxMs = count > 0 ? Math.max(...validDurations) : null
  const meanMs = count > 0 ? validDurations.reduce((total, value) => total + value, 0) / count : null
  const standardDeviationMs = count > 0
    ? Math.sqrt(validDurations.reduce((total, value) => total + (value - meanMs) ** 2, 0) / count)
    : null
  return {
    name,
    targetMs,
    minimumSamples,
    count,
    totalAttempts: all.length,
    warmupCount: warmups.length,
    errorCount,
    timeoutCount,
    invalidCount,
    conflictCount,
    errorRate: rate(errorCount, all.length),
    timeoutRate: rate(timeoutCount, all.length),
    invalidRate: rate(invalidCount, all.length),
    conflictRate: rate(conflictCount, all.length),
    p50Ms,
    p95Ms,
    maxMs,
    meanMs,
    standardDeviationMs,
    valid: complete,
    targetMet: complete ? p95Ms < targetMs : null,
  }
}

export async function measureSeries({
  name,
  targetMs,
  minimumSamples,
  warmupCount = 3,
  iterationCount = minimumSamples,
  attempt,
  onAttempt,
}) {
  if (!Number.isInteger(warmupCount) || warmupCount < 0 || !Number.isInteger(iterationCount) || iterationCount < 1) {
    throw new RangeError('nombres d’essais invalides')
  }
  const warmups = []
  const attempts = []
  const total = warmupCount + iterationCount
  for (let index = 1; index <= total; index += 1) {
    const phase = index <= warmupCount ? 'warmup' : 'measurement'
    const started = performance.now()
    let result
    try {
      result = await attempt({ iteration: index, measurementIteration: index - warmupCount, phase })
      if (!result || typeof result !== 'object') throw new Error('résultat de mesure absent')
    } catch (error) {
      result = {
        ok: false,
        timeout: error instanceof Error && error.name === 'TimeoutError',
        error: error instanceof Error ? error.message : String(error),
      }
    }
    const elapsedMs = performance.now() - started
    const normalized = {
      iteration: index,
      phase,
      ...result,
      durationMs: finiteDuration(result.durationMs) ? result.durationMs : elapsedMs,
    }
    if (phase === 'warmup') warmups.push(normalized)
    else attempts.push(normalized)
    await onAttempt?.(normalized)
  }
  return {
    warmups,
    attempts,
    summary: summarizeAttempts({ name, targetMs, minimumSamples, warmups, attempts }),
  }
}

export function validatePerformanceReport(report) {
  const reasons = []
  if (report?.schema !== 'mespa-performance-report-v1') reasons.push('schéma de rapport absent')
  if (!/^[0-9a-f]{40}$/.test(report?.commit ?? '')) reasons.push('commit candidat absent')
  const byId = new Map((report?.series ?? []).map(series => [series.id, series]))
  for (const target of PERFORMANCE_TARGETS) {
    const series = byId.get(target.id)
    if (!series) {
      reasons.push(`${target.id}: mesure absente`)
      continue
    }
    if (series.summary.count < target.minimumSamples) {
      reasons.push(`${target.id}: échantillon insuffisant (${series.summary.count}/${target.minimumSamples})`)
    }
    if (!series.summary.valid) reasons.push(`${target.id}: essais invalides ou incomplets`)
    if (series.summary.targetMet !== true) reasons.push(`${target.id}: objectif p95 non démontré`)
  }
  const requiredCoverage = [
    'browser', 'network', 'api', 'queue', 'model', 'solverSearch',
    'verification', 'engagement', 'sse', 'postgresql', 'heuristic',
  ]
  for (const key of requiredCoverage) {
    if (report?.coverage?.[key] !== true) reasons.push(`couverture non démontrée: ${key}`)
  }
  const failed = reasons.some(reason => reason.includes('objectif') || reason.includes('essais invalides'))
  return { valid: reasons.length === 0, status: reasons.length === 0 ? 'réussi' : failed ? 'échoué' : 'suspendu', reasons }
}

export function sanitizeUrl(value) {
  const url = new URL(value)
  url.username = ''
  url.password = ''
  url.hash = ''
  return url.toString()
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function parseCookies(header) {
  const cookies = new Map()
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    cookies.set(part.slice(0, index).trim(), part.slice(index + 1).trim())
  }
  return cookies
}

export class PerfHttpSession {
  constructor(baseURL, cookieHeader = '') {
    this.baseURL = baseURL.replace(/\/$/, '')
    this.cookies = parseCookies(cookieHeader)
    this.csrfToken = this.cookies.get('mespa_csrf') ?? null
  }

  cookieHeader() {
    return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
  }

  async request(path, { method = 'GET', body, headers = {}, timeoutMs = 30_000 } = {}) {
    const started = performance.now()
    const response = await fetch(`${this.baseURL}${path}`, {
      method,
      redirect: 'error',
      headers: {
        cookie: this.cookieHeader(),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(method === 'GET' ? {} : { origin: this.baseURL }),
        ...(method === 'GET' || !this.csrfToken ? {} : { 'x-mespa-csrf': this.csrfToken }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const setCookies = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie')].filter(Boolean)
    for (const setCookie of setCookies) {
      const pair = setCookie.split(';')[0]
      const index = pair.indexOf('=')
      if (index <= 0) continue
      const name = pair.slice(0, index).trim()
      if (/;\s*max-age=0(?:;|$)/i.test(setCookie)) this.cookies.delete(name)
      else this.cookies.set(name, pair.slice(index + 1).trim())
    }
    const text = await response.text()
    let data = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = null
      }
    }
    return {
      status: response.status,
      ok: response.ok,
      data,
      text,
      bytes: Buffer.byteLength(text),
      durationMs: performance.now() - started,
    }
  }

  async ensureCsrf() {
    const response = await this.request('/api/v1/auth/csrf')
    if (!response.ok || typeof response.data?.token !== 'string') {
      throw new Error(`CSRF indisponible (${response.status})`)
    }
    this.csrfToken = response.data.token
    this.cookies.set('mespa_csrf', response.data.token)
  }
}

function expectHttp(response, expected, label) {
  if (response.status !== expected) {
    throw new Error(`${label}: HTTP ${response.status} au lieu de ${expected}: ${response.text.slice(0, 500)}`)
  }
  if (!response.data) throw new Error(`${label}: réponse JSON absente`)
  return response.data
}

export async function readFullPlan(session, { sectionId, from, to, expectedSegments }) {
  let cursor
  let pageCount = 0
  let bytes = 0
  let version = null
  let sourceRevision = null
  const segments = new Map()
  const operations = new Map()
  const unplaced = new Map()
  let resources = []
  let locks = []
  let zones = null
  let dependencies = []
  do {
    const params = new URLSearchParams({ from, to, limit: '1000' })
    if (cursor) params.set('cursor', cursor)
    const response = await session.request(`/api/v1/sections/${sectionId}/plan?${params}`, { timeoutMs: 30_000 })
    const page = expectHttp(response, 200, 'lecture du plan')
    if (version !== null && (page.version !== version || page.sourceRevision !== sourceRevision)) {
      throw new Error('révision changée pendant la pagination')
    }
    version ??= page.version
    sourceRevision ??= page.sourceRevision
    for (const segment of page.segments ?? []) segments.set(JSON.stringify(segment), segment)
    for (const operation of page.operations ?? []) operations.set(operation.operationId, operation)
    for (const operation of page.unplaced ?? []) unplaced.set(operation.operationId, operation)
    resources = page.resources ?? resources
    locks = page.locks ?? locks
    zones = page.zones ?? zones
    dependencies = page.dependencies ?? dependencies
    bytes += response.bytes
    pageCount += 1
    cursor = page.nextCursor
    if (pageCount > 10_000) throw new Error('pagination non bornée')
  } while (cursor)
  if (expectedSegments !== undefined && segments.size !== expectedSegments) {
    throw new Error(`segments lus ${segments.size} au lieu de ${expectedSegments}`)
  }
  return {
    version,
    sourceRevision,
    pageCount,
    bytes,
    segments: [...segments.values()],
    operations: [...operations.values()],
    unplaced: [...unplaced.values()],
    resources,
    locks,
    zones,
    dependencies,
  }
}

async function loadChromium() {
  const target = resolve(ROOT, 'apps/web/node_modules/@playwright/test/index.mjs')
  return import(pathToFileURL(target).href)
}

function debugBrowser(message) {
  if (process.env.MESPA_PERF_DEBUG === '1') console.error(`[PERF-02 navigateur] ${message}`)
}

export async function createBrowserSession(session, { sectionId, from, to, expectedSegments, focusStart }) {
  const { chromium } = await loadChromium()
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({
    baseURL: session.baseURL,
    locale: 'fr-FR',
    timezoneId: 'Europe/Paris',
    viewport: { width: 1600, height: 1000 },
  })
  await context.addCookies([...session.cookies.entries()].map(([name, value]) => ({ name, value, url: session.baseURL })))
  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  const openGantt = async () => {
    const params = new URLSearchParams({ from, to })
    await page.goto(`/planning/${sectionId}?${params}`, { waitUntil: 'domcontentloaded', timeout: 30_000 })
    await page.waitForSelector('[data-testid="gantt-root"]:not([data-loaded-version="none"])', { timeout: 30_000 })
    await page.waitForSelector('.gantt-axis .gantt-tick', { timeout: 30_000 })
    await page.waitForSelector('.gantt-resource-label', { timeout: 30_000 })
    await page.waitForFunction(expected => {
      const text = document.querySelector('[data-testid="plan-version"]')?.textContent ?? ''
      return text.includes(`${expected} segment(s) chargé(s)`)
    }, expectedSegments, { timeout: 30_000 })
    if (focusStart) {
      await page.locator('.gantt-scroll').evaluate((element, bounds) => {
        const ratio = (Date.parse(bounds.focusStart) - Date.parse(bounds.from)) / (Date.parse(bounds.to) - Date.parse(bounds.from))
        element.scrollLeft = Math.max(0, element.scrollWidth * ratio - 200)
      }, { focusStart, from, to })
      await page.waitForSelector('.gantt-segment', { state: 'visible', timeout: 30_000 })
    }
    if (pageErrors.length > 0) throw new Error(`erreurs navigateur: ${pageErrors.join(' | ')}`)
    const detail = {
      version: await page.getByTestId('gantt-root').getAttribute('data-loaded-version'),
      domSegments: await page.locator('.gantt-segment').count(),
      domRows: await page.locator('.gantt-row').count(),
      axisTicks: await page.locator('.gantt-axis .gantt-tick').count(),
      resourceRows: await page.locator('.gantt-resource-label').count(),
      scrollLeft: await page.locator('.gantt-scroll').evaluate(element => element.scrollLeft),
    }
    debugBrowser(`Gantt ${sectionId}: ${JSON.stringify(detail)}`)
    return detail
  }
  return {
    browser,
    context,
    page,
    version: browser.version(),
    openGantt,
    async close() {
      await context.close()
      await browser.close()
    },
  }
}

export async function measureLocalGesture(page) {
  const total = await page.locator('.gantt-segment').count()
  const visible = await page.locator('.gantt-segment:visible').count()
  const movable = page.locator('.gantt-segment:visible:not(.locked):not(.started)')
  const movableCount = await movable.count()
  debugBrowser(`segments total=${total} visibles=${visible} mobiles=${movableCount}`)
  if (movableCount === 0) throw new Error(`aucun segment mobile visible (total=${total}, visibles=${visible})`)
  const segment = movable.first()
  await segment.scrollIntoViewIfNeeded({ timeout: 5000 })
  const box = await segment.boundingBox()
  if (!box) throw new Error('segment mobile invisible')
  const operationId = await segment.getAttribute('data-operation-id')
  const started = performance.now()
  await page.mouse.move(box.x + Math.min(20, box.width / 2), box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + Math.min(20, box.width / 2) + 80, box.y + box.height / 2, { steps: 5 })
  await page.waitForSelector('[data-testid="drag-proposal"]', { state: 'visible', timeout: 5000 })
  await page.waitForSelector('.gantt-segment.proposed', { state: 'visible', timeout: 5000 })
  const durationMs = performance.now() - started
  const proposal = await page.getByTestId('drag-proposal').textContent()
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid="drag-proposal"]', { state: 'detached', timeout: 5000 })
  return { durationMs, ok: true, timeout: false, detail: { operationId, proposal } }
}

async function loadScenarioModule(path) {
  if (!path) return null
  const absolute = resolve(path)
  const module = await import(pathToFileURL(absolute).href)
  return {
    module,
    path: absolute,
    sha256: createHash('sha256').update(readFileSync(absolute)).digest('hex'),
  }
}

async function prepareMove(scenario, session, context) {
  if (scenario?.module.prepareMove) {
    return scenario.module.prepareMove({ session, ...context })
  }
  const env = context.env
  if (context.measurementIteration > 1) {
    throw new Error('un scénario réel prepareMove est requis pour les déplacements répétés')
  }
  const operationId = env.MESPA_PERF_MOVE_OPERATION_ID
  const startAt = env.MESPA_PERF_MOVE_START_AT
  const version = Number(env.MESPA_PERF_MOVE_VERSION)
  if (!operationId || !startAt || !Number.isInteger(version) || version < 0) {
    throw new Error('MESPA_PERF_MOVE_OPERATION_ID, MESPA_PERF_MOVE_START_AT et MESPA_PERF_MOVE_VERSION sont requis')
  }
  return {
    operationId,
    startAt,
    expectedVersion: version,
    lock: env.MESPA_PERF_MOVE_LOCK === '1',
    reason: env.MESPA_PERF_MOVE_REASON ?? 'Mesure PERF-02 sur données synthétiques',
  }
}

export async function measureValidatedMove(session, scenario, context) {
  const preparation = await prepareMove(scenario, session, context)
  const started = performance.now()
  const response = await session.request(`/api/v1/operations/${preparation.operationId}/move`, {
    method: 'POST',
    timeoutMs: 10_000,
    headers: {
      'if-match': `"plan-${preparation.expectedVersion}"`,
      'idempotency-key': preparation.idempotencyKey ?? crypto.randomUUID(),
    },
    body: {
      schemaVersion: 1,
      startAt: preparation.startAt,
      lock: preparation.lock ?? false,
      reason: preparation.reason,
    },
  })
  const responseMs = performance.now() - started
  if (response.status !== 200) {
    return {
      durationMs: responseMs,
      ok: false,
      timeout: false,
      conflict: [409, 412].includes(response.status),
      error: `déplacement HTTP ${response.status}: ${response.text.slice(0, 500)}`,
    }
  }
  const result = response.data
  if (!Number.isInteger(result.planVersion) || result.planVersion <= preparation.expectedVersion) {
    return { durationMs: responseMs, ok: false, timeout: false, invalid: 'version de déplacement absente ou régressive' }
  }
  let sseDelayMs = null
  if (context.page) {
    const sseStarted = performance.now()
    await context.page.waitForFunction(version => {
      const text = document.querySelector('[data-testid="plan-version"]')?.textContent ?? ''
      return text.includes(`Version ${version} `)
    }, result.planVersion, { timeout: 10_000 })
    sseDelayMs = performance.now() - sseStarted
  }
  return {
    durationMs: responseMs,
    ok: true,
    timeout: false,
    detail: {
      operationId: preparation.operationId,
      planVersion: result.planVersion,
      replayed: result.rejoue === true,
      sseDelayMs,
      responseBytes: response.bytes,
    },
  }
}

export async function measureCalculation(session, scenario, context) {
  const env = context.env
  const custom = scenario?.module.prepareCalculation
    ? await scenario.module.prepareCalculation({ session, ...context })
    : null
  const sectionId = custom?.sectionId ?? env.MESPA_PERF_SECTION ?? context.sectionId
  const profileId = custom?.profileId ?? env.MESPA_PERF_PROFILE_ID
  const horizonSeconds = Number(custom?.horizonSeconds ?? env.MESPA_PERF_HORIZON_SECONDS ?? 30 * 86400)
  const expectedOperations = Number(custom?.expectedOperations ?? env.MESPA_PERF_EXPECTED_OPERATIONS ?? 1000)
  if (!profileId || !Number.isInteger(horizonSeconds) || !Number.isInteger(expectedOperations)) {
    throw new Error('profil, horizon et nombre d’opérations attendu sont requis')
  }
  const workOrderIds = custom?.workOrderIds ?? (env.MESPA_PERF_WORK_ORDER_IDS ? env.MESPA_PERF_WORK_ORDER_IDS.split(',').filter(Boolean) : undefined)
  const started = performance.now()
  const acceptedResponse = await session.request('/api/v1/simulations', {
    method: 'POST',
    timeoutMs: 30_000,
    headers: { 'idempotency-key': custom?.idempotencyKey ?? crypto.randomUUID() },
    body: {
      schemaVersion: 1,
      sectionId,
      horizonSeconds,
      profileId,
      workOrderIds,
      label: `PERF-02 ${context.profile} ${context.variant} essai ${context.iteration}`,
      parameters: {
        seed: 42,
        threads: Number(env.MESPA_PERF_THREADS ?? 1),
        timeBudgetSeconds: Number(env.MESPA_PERF_TIME_BUDGET_SECONDS ?? 60),
        ...(env.MESPA_PERF_DETERMINISTIC_BUDGET ? { deterministicTimeBudget: Number(env.MESPA_PERF_DETERMINISTIC_BUDGET) } : {}),
      },
      hypotheses: custom?.hypotheses ?? [],
    },
  })
  const accepted = expectHttp(acceptedResponse, 202, 'création de simulation')
  const deadline = started + Number(env.MESPA_PERF_CALCULATION_TIMEOUT_MS ?? 60_000)
  let view
  while (performance.now() < deadline) {
    const response = await session.request(accepted.statusUrl, { timeoutMs: 10_000 })
    view = expectHttp(response, 200, 'suivi de simulation')
    if (view.job.state === 'SUCCEEDED' && view.resultat) break
    if (['FAILED', 'CANCELLED'].includes(view.job.state)) {
      return {
        ok: false,
        timeout: false,
        error: `job ${view.job.state}: ${view.job.lastError ?? 'sans détail'}`,
        detail: { simulationId: accepted.simulationId, jobId: accepted.jobId },
      }
    }
    await new Promise(resolvePromise => setTimeout(resolvePromise, Number(env.MESPA_PERF_POLL_INTERVAL_MS ?? 250)))
  }
  const durationMs = performance.now() - started
  if (!view?.resultat || view.job.state !== 'SUCCEEDED') {
    return { durationMs, ok: false, timeout: true, error: 'résultat vérifié non disponible dans le délai', detail: { simulationId: accepted.simulationId, jobId: accepted.jobId } }
  }
  const payload = view.resultat.payload
  const inputOperationCount = view.input?.operations?.length
  const operationCount = payload.operationStates?.length
  const invalid = []
  if (!Number.isInteger(operationCount) || operationCount !== expectedOperations) {
    invalid.push(`opérations transmises ${operationCount ?? 'absentes'} au lieu de ${expectedOperations}`)
  }
  if (!Number.isInteger(inputOperationCount) || inputOperationCount < expectedOperations) {
    invalid.push(`photographie incomplète: ${inputOperationCount ?? 'absentes'} opérations`)
  }
  if (view.verificationDecision !== 'ACCEPTED' || view.resultat.verification?.decision !== 'ACCEPTED') invalid.push('preuve non acceptée')
  if (!['OPTIMAL', 'FEASIBLE'].includes(view.resultat.solverStatus)) invalid.push(`statut ${view.resultat.solverStatus}`)
  if (env.MESPA_PERF_ALLOW_PARTIAL !== '1' && payload.complete !== true) invalid.push('solution incomplète')
  if (invalid.length > 0) {
    return { durationMs, ok: true, timeout: false, invalid: invalid.join(' | '), detail: { simulationId: accepted.simulationId, jobId: accepted.jobId } }
  }
  return {
    durationMs,
    ok: true,
    timeout: false,
    detail: {
      simulationId: accepted.simulationId,
      jobId: accepted.jobId,
      inputId: accepted.inputId,
      correlationId: accepted.correlationId,
      operationCount,
      inputOperationCount,
      solverStatus: view.resultat.solverStatus,
      complete: payload.complete,
      engageable: payload.engageable,
      unsupportedConstraints: payload.unsupportedConstraints,
      indicators: payload.indicators,
      objective: payload.objective,
      bound: payload.bound ?? null,
      optimalityGap: payload.optimalityGap ?? null,
      timing: payload.timing,
      metrics: view.resultat.metrics ?? null,
      job: view.job,
      resultCreatedAt: view.resultat.createdAt,
    },
  }
}

function cgroupValue(path) {
  try {
    return readFileSync(path, 'utf8').trim()
  } catch {
    return null
  }
}

function componentVersion(env, name) {
  if (!env[name]) return null
  try {
    return execFileSync(env[name], ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    return 'indisponible'
  }
}

export function performanceEnvironment(env, extra = {}) {
  let disk = null
  try {
    const stats = statfsSync(ROOT)
    disk = { blockSize: stats.bsize, blocks: stats.blocks, availableBlocks: stats.bavail }
  } catch {
    disk = null
  }
  return {
    hostLabel: env.MESPA_PERF_HOST_LABEL ?? 'non déclaré',
    referenceHardware: env.MESPA_PERF_REFERENCE_HARDWARE === '1',
    platform: `${platform()} ${release()}`,
    cpu: { model: cpus()[0]?.model ?? 'inconnu', cores: cpus().length, cgroupMax: cgroupValue('/sys/fs/cgroup/cpu.max') },
    memory: { totalBytes: totalmem(), cgroupMax: cgroupValue('/sys/fs/cgroup/memory.max') },
    disk,
    containerLimits: env.MESPA_PERF_CONTAINER_LIMITS ?? 'non déclaré',
    clientHardware: env.MESPA_PERF_CLIENT_HARDWARE ?? 'non déclaré',
    network: env.MESPA_PERF_NETWORK ?? 'non déclaré',
    timezone: 'Europe/Paris',
    node: process.version,
    python: componentVersion(env, 'MESPA_PYTHON'),
    postgresql: env.MESPA_PERF_POSTGRESQL_VERSION ?? 'non déclaré',
    ...extra,
  }
}

function argument(args, name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}

function writeReports(report, directory) {
  mkdirSync(directory, { recursive: true })
  const sessionSuffix = (report.load?.sessions ?? 1) > 1 ? `-s${report.load?.sessionIndex ?? 0}` : ''
  const base = join(directory, `${report.profile.toLowerCase()}-${report.variant}-${report.commit.slice(0, 12)}${sessionSuffix}`)
  const validation = validatePerformanceReport(report)
  const rawPath = `${base}-raw.json`
  const summaryPath = `${base}-summary.md`
  writeFileSync(rawPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
  const lines = [
    `# PERF-02 · ${report.profile} · ${report.variant}`,
    '',
    `- Commit : \`${report.commit}\``,
    `- Graine : ${report.seed}`,
    `- Verdict : **${validation.status}**`,
    `- Matériel de référence : ${report.environment.referenceHardware ? 'oui' : 'non'}`,
    '',
    '| Mesure | n | p50 ms | p95 ms | Max ms | Écart-type | Erreurs | Timeouts | Cible |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ]
  if (report.coldStart) {
    lines.push(`- Démarrage à froid : navigateur ${report.coldStart.browserLaunchMs.toFixed(1)} ms, premier rendu ${report.coldStart.initialRenderMs.toFixed(1)} ms`, '')
  }
  for (const series of report.series) {
    const summary = series.summary
    lines.push(`| ${series.id} | ${summary.count}/${summary.minimumSamples} | ${summary.p50Ms ?? 'n/a'} | ${summary.p95Ms ?? 'n/a'} | ${summary.maxMs ?? 'n/a'} | ${summary.standardDeviationMs ?? 'n/a'} | ${summary.errorCount} | ${summary.timeoutCount} | < ${summary.targetMs} |`)
  }
  lines.push('', '## Écarts', '', ...validation.reasons.map(reason => `- ${reason}`), '')
  writeFileSync(summaryPath, lines.join('\n'), { mode: 0o600 })
  return { rawPath, summaryPath, validation }
}

export async function runPerformanceCli(args = process.argv.slice(2), env = process.env) {
  const profile = (argument(args, '--profile', env.MESPA_PERF_PROFILE ?? 'CALCUL')).toUpperCase()
  const variant = argument(args, '--variant', env.MESPA_PERF_VARIANT ?? 'normal')
  const sessions = Number(argument(args, '--sessions', env.MESPA_PERF_SESSIONS ?? 1))
  const sessionIndex = Number(argument(args, '--session-index', env.MESPA_PERF_SESSION_INDEX ?? 0))
  const concurrent = args.includes('--concurrent') || String(argument(args, '--concurrent', env.MESPA_PERF_CONCURRENT ?? 'false')) === 'true'
  if (![1, 2].includes(sessions) || !Number.isInteger(sessionIndex) || sessionIndex < 0 || sessionIndex >= sessions) {
    throw new Error('sessions attend 1 ou 2 et session-index un indice valide')
  }
  if (concurrent && sessions !== 2) throw new Error('--concurrent exige deux sessions réelles')
  const selected = new Set((argument(args, '--metrics', 'plan-read,gantt-5000,local-gesture,validated-move,calculate-1000')).split(','))
  const commit = argument(args, '--commit', env.MESPA_TEST_COMMIT ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim())
  const baseURL = env.MESPA_URL
  const sectionId = env.MESPA_PERF_SECTION ?? env.MESPA_SECTION
  if (!baseURL || !sectionId || !env.MESPA_SESSION_COOKIE) {
    throw new Error('MESPA_URL, MESPA_PERF_SECTION et MESPA_SESSION_COOKIE sont requis ; aucune mesure ne sera simulée')
  }
  const parsedBaseURL = new URL(baseURL)
  if (!['http:', 'https:'].includes(parsedBaseURL.protocol) || !['127.0.0.1', 'localhost', '::1'].includes(parsedBaseURL.hostname)) {
    throw new Error('MESPA_URL doit désigner un service HTTP loopback')
  }
  const from = env.MESPA_PERF_FROM ?? '2027-01-11T00:00:00.000Z'
  const to = env.MESPA_PERF_TO ?? '2027-02-10T00:00:00.000Z'
  const defaultOperations = { ATELIER: 500, CALCUL: 1000, VUE: 5000, VOLUME: 20_000 }[profile] ?? 1000
  const defaultSegments = { ATELIER: 500, CALCUL: 1000, VUE: 5000, VOLUME: 20_000 }[profile] ?? 5000
  const expectedOperations = Number(env.MESPA_PERF_EXPECTED_OPERATIONS ?? defaultOperations)
  const expectedSegments = Number(env.MESPA_PERF_EXPECTED_SEGMENTS ?? defaultSegments)
  const session = new PerfHttpSession(baseURL, env.MESPA_SESSION_COOKIE)
  await session.ensureCsrf()
  const scenario = await loadScenarioModule(argument(args, '--scenario-module', env.MESPA_PERF_SCENARIO_MODULE))
  const report = {
    schema: 'mespa-performance-report-v1',
    mission: 'MES-030',
    case: 'PERF-02',
    commit,
    profile,
    variant,
    load: {
      horizonDays: Number(env.MESPA_PERF_HORIZON_DAYS ?? 30),
      expectedOperations,
      expectedSegments,
      profileExpectedOperations: Number(env.MESPA_PERF_PROFILE_OPERATIONS ?? expectedOperations),
      profileExpectedSegments: Number(env.MESPA_PERF_PROFILE_SEGMENTS ?? expectedSegments),
      sectionKey: env.MESPA_PERF_SECTION_KEY ?? null,
      sectionCount: Number(env.MESPA_PERF_SECTION_COUNT ?? 1),
      sessions,
      sessionIndex,
      concurrent,
    },
    seed: 42,
    origin: from,
    timezone: 'Europe/Paris',
    createdAt: new Date().toISOString(),
    scenario: scenario ? { sha256: scenario.sha256 } : null,
    environment: performanceEnvironment(env),
    series: [],
    coldStart: null,
    coverage: {
      browser: false,
      network: false,
      api: false,
      queue: false,
      model: false,
      solverSearch: false,
      verification: false,
      engagement: false,
      sse: false,
      postgresql: false,
      heuristic: false,
    },
    notMeasured: [],
  }
  const common = { env, profile, variant, sectionId }
  const onAttempt = target => attempt => {
    if (env.MESPA_PERF_DEBUG === '1') {
      console.error(`[PERF-02] ${target.id} ${attempt.phase} ${attempt.iteration}: ok=${attempt.ok === true} duration=${Math.round(attempt.durationMs)}ms`)
    }
  }
  if (selected.has('plan-read')) {
    const target = PERFORMANCE_TARGETS[0]
    const measured = await measureSeries({
      ...target,
      name: target.label,
      warmupCount: Number(argument(args, '--warmups', target.warmupCount)),
      iterationCount: Number(argument(args, '--iterations', target.minimumSamples)),
      onAttempt: onAttempt(target),
      attempt: async () => {
        const plan = await readFullPlan(session, { sectionId, from, to, expectedSegments })
        return { ok: true, timeout: false, detail: { pages: plan.pageCount, bytes: plan.bytes, segments: plan.segments.length, version: plan.version } }
      },
    })
    report.series.push({ id: target.id, ...measured })
    report.coverage.network = true
    report.coverage.api = true
    report.coverage.postgresql = true
  }
  let browserSession
  if (selected.has('gantt-5000') || selected.has('local-gesture') || selected.has('validated-move')) {
    const browserPlan = await readFullPlan(session, { sectionId, from, to, expectedSegments })
    const focusStart = browserPlan.segments.map(segment => segment.startAt).sort()[0]
    if (!focusStart) throw new Error('aucun segment réel à rendre dans le Gantt')
    const launchStarted = performance.now()
    browserSession = await createBrowserSession(session, { sectionId, from, to, expectedSegments, focusStart })
    const browserLaunchMs = performance.now() - launchStarted
    const renderStarted = performance.now()
    const firstRender = await browserSession.openGantt()
    report.coldStart = { browserLaunchMs, initialRenderMs: performance.now() - renderStarted, firstRender }
    report.environment.browser = { name: 'chromium', version: browserSession.version }
    report.coverage.browser = true
    report.coverage.network = true
    report.coverage.api = true
    report.coverage.postgresql = true
  }
  try {
    if (selected.has('gantt-5000')) {
      const target = PERFORMANCE_TARGETS[1]
      const measured = await measureSeries({
        ...target,
        name: target.label,
        warmupCount: Number(argument(args, '--warmups', target.warmupCount)),
        iterationCount: Number(argument(args, '--iterations', target.minimumSamples)),
        onAttempt: onAttempt(target),
        attempt: async () => ({ ok: true, timeout: false, detail: await browserSession.openGantt() }),
      })
      report.series.push({ id: target.id, ...measured })
    }
    if (selected.has('local-gesture')) {
      const target = PERFORMANCE_TARGETS[2]
      const measured = await measureSeries({
        ...target,
        name: target.label,
        warmupCount: Number(argument(args, '--warmups', target.warmupCount)),
        iterationCount: Number(argument(args, '--iterations', target.minimumSamples)),
        onAttempt: onAttempt(target),
        attempt: () => measureLocalGesture(browserSession.page),
      })
      report.series.push({ id: target.id, ...measured })
    }
    if (selected.has('validated-move')) {
      const target = PERFORMANCE_TARGETS[3]
      const measured = await measureSeries({
        ...target,
        name: target.label,
        warmupCount: Number(argument(args, '--warmups', target.warmupCount)),
        iterationCount: Number(argument(args, '--iterations', target.minimumSamples)),
        onAttempt: onAttempt(target),
        attempt: context => measureValidatedMove(session, scenario, { ...common, ...context, page: browserSession.page }),
      })
      report.series.push({ id: target.id, ...measured })
      report.coverage.sse = measured.attempts.every(attempt => finiteDuration(attempt.detail?.sseDelayMs))
      report.coverage.engagement = measured.attempts.some(attempt => attempt.ok && attempt.detail?.planVersion > 0)
    }
  } finally {
    await browserSession?.close()
  }
  if (selected.has('calculate-1000')) {
    const target = PERFORMANCE_TARGETS[4]
    const measured = await measureSeries({
      ...target,
      name: target.label,
      warmupCount: Number(argument(args, '--warmups', target.warmupCount)),
      iterationCount: Number(argument(args, '--calculate-iterations', argument(args, '--iterations', target.minimumSamples))),
      onAttempt: onAttempt(target),
      attempt: context => measureCalculation(session, scenario, { ...common, ...context }),
    })
    report.series.push({ id: target.id, ...measured })
    const successful = measured.attempts.filter(attempt => attempt.ok && !attempt.invalid)
    report.coverage.queue = coveredBySuccessful(successful, attempt => finiteDuration(attempt.detail?.metrics?.queueMs))
    report.coverage.model = coveredBySuccessful(successful, attempt => finiteDuration(attempt.detail?.metrics?.modelMs))
    report.coverage.solverSearch = coveredBySuccessful(successful, attempt => finiteDuration(attempt.detail?.metrics?.solver?.wallTimeMs))
    report.coverage.verification = coveredBySuccessful(successful, attempt => finiteDuration(attempt.detail?.metrics?.verificationMs))
    report.coverage.heuristic = coveredBySuccessful(successful, attempt => Array.isArray(attempt.detail?.objective) && attempt.detail.objective.some(objective => finiteDuration(objective.referenceValue)))
    report.coverage.api = report.coverage.api || successful.length > 0
    report.coverage.network = report.coverage.network || successful.length > 0
    report.coverage.postgresql = report.coverage.postgresql || successful.length > 0
  }
  for (const target of PERFORMANCE_TARGETS) {
    if (!selected.has(target.id)) report.notMeasured.push(`${target.id}: non sélectionné`)
  }
  if (!report.coverage.engagement) report.notMeasured.push('engagement: aucun scénario validé mesuré')
  if (!report.coverage.sse) report.notMeasured.push('SSE: aucun délai navigateur mesuré')
  const directory = resolve(argument(args, '--report-dir', env.MESPA_PERF_REPORT_DIR ?? join(ROOT, 'docs/recette/MES-030-rapports')))
  const written = writeReports(report, directory)
  report.artifacts = { raw: written.rawPath, summary: written.summaryPath }
  writeFileSync(written.rawPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
  return { report, ...written }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await runPerformanceCli()
    console.log(JSON.stringify({ status: result.validation.status, reasons: result.validation.reasons, artifacts: result.report.artifacts }, null, 2))
    if (!result.validation.valid) process.exitCode = 2
  } catch (error) {
    console.error(`PERF-02 échoué: ${errorMessage(error)}`)
    process.exitCode = 1
  }
}
