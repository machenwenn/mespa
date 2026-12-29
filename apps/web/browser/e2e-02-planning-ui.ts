import { expect, type Page, type Request, type Response } from '@playwright/test'
import { SimulationAccepted, SimulationPreviewResponse } from '@mespa/contracts'

import type { E2ERuntime } from './e2e-02-runtime'
import { H, iso } from './e2e-02-types'

export async function openPlanning(page: Page, runtime: E2ERuntime, sectionId: string, query = '', from = 48 * H, to = 120 * H): Promise<void> {
  const suffix = query ? `&${query}` : ''
  await page.goto(`${runtime.baseURL}/planning/${sectionId}?from=${encodeURIComponent(iso(from))}&to=${encodeURIComponent(iso(to))}${suffix}`)
  await expect(page.getByTestId('gantt-root')).toHaveAttribute('data-csrf-ready', 'true')
  await expect(page.getByTestId('gantt-root')).not.toHaveAttribute('data-loaded-version', 'none', { timeout: 120_000 })
  await expect(page.getByTestId('scenario-console')).toBeVisible()
}

export async function expectVersion(page: Page, version: number): Promise<void> {
  await expect(page.getByTestId('gantt-root')).toHaveAttribute('data-loaded-version', String(version), { timeout: 120_000 })
}

async function selectOnly(page: Page, prefix: string, orderIds: string[]): Promise<void> {
  const boxes = page.locator(`[data-testid^="${prefix}"]`)
  const count = await boxes.count()
  for (let index = 0; index < count; index += 1) {
    const box = boxes.nth(index)
    const id = (await box.getAttribute('data-testid'))!.slice(prefix.length)
    if (orderIds.includes(id)) {
      await box.check()
    } else if (await box.isChecked()) {
      await box.uncheck()
    }
  }
}

export async function selectScenarioOrders(page: Page, orderIds: string[]): Promise<void> {
  await selectOnly(page, 'scenario-order-', orderIds)
}

export async function selectApplyOrders(page: Page, orderIds: string[]): Promise<void> {
  await selectOnly(page, 'apply-order-', orderIds)
}

export async function createScenario(page: Page, label: string): Promise<SimulationAccepted> {
  await page.getByTestId('scenario-label').fill(label)
  const waiting = page.waitForResponse(response => response.url().endsWith('/api/v1/simulations') && response.request().method() === 'POST')
  await page.getByTestId('scenario-submit').click()
  const response = await waiting
  if (response.status() !== 202) throw new Error(`création de simulation refusée (${response.status()}): ${await response.text()}`)
  return SimulationAccepted.parse(await response.json())
}

export async function waitScenario(page: Page, simulationId: string, state = 'SUCCEEDED'): Promise<void> {
  await page.getByTestId(`follow-${simulationId}`).click()
  const follow = page.getByTestId('scenario-follow')
  await expect.poll(async () => {
    const current = await follow.getAttribute('data-job-state')
    if ((current === 'FAILED' || current === 'CANCELLED') && current !== state) {
      throw new Error(`simulation ${simulationId} dans l’état terminal ${current}: ${await follow.textContent()}`)
    }
    return current
  }, { timeout: 180_000 }).toBe(state)
}

export async function moveOperation(
  page: Page,
  operationId: string,
  startAt: string,
  reason: string,
  lock = false,
): Promise<Response> {
  const segment = page.locator(`button.gantt-segment[data-operation-id="${operationId}"]`).first()
  const preparation = page.waitForResponse(response => {
    const url = new URL(response.url())
    return response.request().method() === 'GET' && url.pathname.includes('/api/v1/sections/') && url.searchParams.get('operationId') === operationId
  })
  await segment.click()
  expect((await preparation).status()).toBe(200)
  await expect(page.getByTestId('move-submit')).toBeEnabled()
  await page.getByTestId('move-date').fill(startAt)
  await expect(page.getByTestId('move-date')).toHaveValue(startAt)
  await page.getByTestId('move-reason').fill(reason)
  if (lock) await page.getByTestId('move-lock').check()
  const waiting = page.waitForResponse(response => response.url().includes(`/api/v1/operations/${operationId}/move`) && response.request().method() === 'POST')
  await page.getByTestId('move-submit').click()
  return waiting
}

export async function previewApplication(page: Page): Promise<{ response: Response; body: SimulationPreviewResponse | null }> {
  const waiting = page.waitForResponse(response => /\/api\/v1\/simulations\/[0-9a-f-]+\/preview$/.test(new URL(response.url()).pathname) && response.request().method() === 'POST')
  await page.getByTestId('apply-preview').click()
  const response = await waiting
  const payload = await response.json() as unknown
  return { response, body: response.status() === 200 ? SimulationPreviewResponse.parse(payload) : null }
}

export async function confirmApplication(page: Page, reason: string): Promise<{ response: Response; request: Request }> {
  await page.getByTestId('apply-reason').fill(reason)
  await page.getByTestId('apply-confirm-check').check()
  const requestWaiting = page.waitForRequest(request => /\/api\/v1\/simulations\/[0-9a-f-]+\/apply$/.test(new URL(request.url()).pathname) && request.method() === 'POST')
  const responseWaiting = page.waitForResponse(response => /\/api\/v1\/simulations\/[0-9a-f-]+\/apply$/.test(new URL(response.url()).pathname) && response.request().method() === 'POST')
  await page.getByTestId('apply-confirm').click()
  const request = await requestWaiting
  const response = await responseWaiting
  return { response, request }
}

export async function replayHeaders(request: Request): Promise<Record<string, string>> {
  const headers = await request.allHeaders()
  const selected: Record<string, string> = { 'content-type': 'application/json' }
  for (const name of ['x-mespa-csrf', 'idempotency-key', 'if-match', 'origin']) {
    if (headers[name]) selected[name] = headers[name]!
  }
  return selected
}

export async function restoreVersion(page: Page, versionId: string, reason: string): Promise<{ preview: Response; confirm: Response }> {
  await page.getByTestId('restore-target').selectOption(versionId)
  await page.getByTestId('restore-reason').fill(reason)
  const previewWaiting = page.waitForResponse(response => response.url().includes(`/api/v1/versions/${versionId}/restore-preview`))
  await page.getByTestId('restore-preview').click()
  const preview = await previewWaiting
  if (preview.status() !== 202) return { preview, confirm: preview }
  await page.getByTestId('restore-confirm-check').check()
  const confirmWaiting = page.waitForResponse(response => response.url().includes(`/api/v1/versions/${versionId}/restore`) && response.request().method() === 'POST')
  await page.getByTestId('restore-apply').click()
  const confirm = await confirmWaiting
  return { preview, confirm }
}

export async function assignOperation(page: Page, operationId: string, code: string, reference: string, slotId: string, startAt: string, reason: string): Promise<Response> {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  await page.getByTestId('unplaced-list').getByRole('button', { name: new RegExp(`${escape(code)}.*${escape(reference)}`) }).click()
  await page.getByTestId('assign-slot').selectOption(slotId)
  await page.getByTestId('assign-start').fill(startAt)
  await page.getByTestId('move-reason').fill(reason)
  const waiting = page.waitForResponse(response => response.url().includes(`/api/v1/operations/${operationId}/assign`) && response.request().method() === 'POST')
  await page.getByTestId('assign-submit').click()
  return waiting
}
