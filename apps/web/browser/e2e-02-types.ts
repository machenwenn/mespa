import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { localVersUtc } from '@mespa/domain'

export const H = 3600
export const ORIGINE = '2027-01-11T00:00:00.000Z'
export const ORIGINE_MS = Date.parse(ORIGINE)
export const iso = (seconds: number) => new Date(ORIGINE_MS + seconds * 1000).toISOString()

export interface AtelierStep {
  code: string
  position: number
  quantityReference: number
  quantityUnit: string
  rawTimeSeconds: number
  rawTimeUnit: 'second'
  setupSeconds: number
  startupSeconds: number
  efficiencyRatio: number
  efficiencyUnit: 'ratio'
  interruptible: boolean
  pauseRule: 'AUCUNE' | 'PAUSES_EXCLUES'
  setupKey: string
  resourceGroupKey: string
  workforcePoolKey: 'P1' | 'P2' | 'P3'
  workforce: { setup: number; startup: number; run: number }
  predecessors: { code: string; delaySeconds: number; delayUnit: 'second'; maxDelaySeconds?: number }[]
}

export interface AtelierManifest {
  schema: string
  profile: 'ATELIER'
  generatorVersion: string
  seed: number
  origin: string
  timezone: string
  horizonSeconds: number
  idNamespace: string
  initialPlanStartSeconds: number
  lockCount: number
  sections: { key: 'A' | 'B'; code: string; name: string }[]
  machines: { key: string; sectionKey: 'A' | 'B'; code: string; slotLabel: string; initialSetupKey: string }[]
  resourceGroups: { key: string; sectionKey: 'A' | 'B'; code: string; machineKeys: string[] }[]
  workforcePools: { key: 'P1' | 'P2' | 'P3'; ownerSectionKey: 'A' | 'B'; sharedSectionKeys: ('A' | 'B')[]; capacities: number[]; code: string }[]
  shifts: { key: string; startHour: number; endHour: number }[]
  staffingWindows: { poolKey: 'P1' | 'P2' | 'P3'; startLocal: string; endLocal: string; headcount: number }[]
  maintenances: { key: string; machineKey: string; kind: 'maintenance'; startAt: string; endAt: string; label: string }[]
  routings: {
    key: string
    sectionKey: 'A' | 'B'
    articleCode: string
    revisionCode: string
    routingCode: string
    operationCount: number
    steps: AtelierStep[]
  }[]
  workOrders: {
    key: string
    sectionKey: 'A' | 'B'
    routingKey: string
    reference: string
    operationCount: number
    quantity: number
    unit: string
    dueAt: string
    urgent: boolean
    urgency: { motive: string; weight: number; validUntil: string } | null
  }[]
  cardinalities: Record<string, number>
  sha256: string
}

export const atelierManifest = JSON.parse(readFileSync(
  fileURLToPath(new URL('../../../examples/jeux/atelier-42.manifest.json', import.meta.url)),
  'utf8',
)) as AtelierManifest

export interface SectionWorld {
  id: string
  profileId: string
}

export interface MachineWorld {
  resourceId: string
  slotId: string
  calendarId: string
  cycleId: string
}

export interface RoutingWorld {
  routingId: string
  articleRevisionId: string
  revisionCode: string
  revisionVersion: number
}

export interface OrderWorld {
  orderId: string
  operationIds: string[]
  reference: string
  sectionKey: 'A' | 'B'
  routingKey: string
}

export interface E2EWorld {
  siteId: string
  adminId: string
  schedulerAId: string
  schedulerBId: string
  schedulerCId: string
  readerId: string
  sections: Record<'A' | 'B', SectionWorld>
  machines: Record<string, MachineWorld>
  resourceGroups: Record<string, { id: string; sectionKey: 'A' | 'B' }>
  pools: Record<string, { id: string; ownerSectionKey: 'A' | 'B' }>
  routings: Record<string, RoutingWorld>
  orders: Record<string, OrderWorld>
}

export function stableUuid(namespace: string, key: string): string {
  const hash = createHash('sha256').update(`${namespace}:${key}`).digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

export function localToIso(local: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(local)
  if (!match) throw new Error(`horaire local ATELIER invalide: ${local}`)
  const [, year, month, day, hour, minute, second] = match
  if (Number(second) !== 0) throw new Error(`secondes non nulles non prises en charge: ${local}`)
  const result = localVersUtc(atelierManifest.timezone, {
    year: Number(year), month: Number(month), day: Number(day),
    hour: Number(hour), minute: Number(minute),
  })
  if (!result.ok) throw new Error(`horaire local ATELIER ambigu ou inexistant: ${local}`)
  return new Date(result.utcMs).toISOString()
}

export function staffingLines(poolKey: 'P1' | 'P2' | 'P3'): string {
  return atelierManifest.staffingWindows
    .filter(window => window.poolKey === poolKey)
    .map(window => `${localToIso(window.startLocal)}|${localToIso(window.endLocal)}|${window.headcount}`)
    .join('\n')
}
