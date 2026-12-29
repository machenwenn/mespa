import type { PlanSegment } from '@mespa/domain'
import {
  lireCalendriers,
  lirePools,
  lireProjectionOperations,
  lireResources,
  lireSegmentsActifs,
  lireVerrousActifs,
  type OperationSectionLue,
} from '@mespa/persistence'
import type { PoolClient } from 'pg'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { construireContexteSection } from './contexte'

vi.mock('@mespa/persistence', async importOriginal => {
  const actual = await importOriginal<typeof import('@mespa/persistence')>()
  return {
    ...actual,
    lireCalendriers: vi.fn(),
    lirePools: vi.fn(),
    lireProjectionOperations: vi.fn(),
    lireResources: vi.fn(),
    lireSegmentsActifs: vi.fn(),
    lireVerrousActifs: vi.fn(),
  }
})

const ORIGINE_MS = Date.UTC(2027, 0, 11)
const SECTION_ID = '11111111-1111-4111-8111-111111111111'

function operation(id: string, remainingSeconds: number, operationState: 'PENDING' | 'IN_PROGRESS'): OperationSectionLue {
  return {
    operationId: id,
    orderId: `OF-${id}`,
    orderState: 'RELEASED',
    operationState,
    code: id,
    position: 1,
    durationSeconds: 3660,
    remainingSeconds,
    interruptible: false,
    pauseRule: 'AUCUNE',
    setupSeconds: 60,
    startupSeconds: 0,
    runSeconds: 3600,
    slotIds: ['slot-1'],
    workforcePhases: [],
    predecessors: [],
    startedAt: operationState === 'IN_PROGRESS' ? new Date(ORIGINE_MS) : null,
    completedAt: null,
    createdAt: new Date(ORIGINE_MS),
    dueAt: null,
  }
}

function client(): PoolClient {
  return {
    query: vi.fn().mockResolvedValue({
      rows: [{
        id: SECTION_ID,
        code: 'ATELIER',
        site_id: 'site-1',
        timezone: 'Europe/Paris',
        frozen_until_seconds: 0,
        limited_until_seconds: 0,
      }],
    }),
  } as unknown as PoolClient
}

describe('contexte de planification · phases de base et restantes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(lireResources).mockResolvedValue([])
    vi.mocked(lireCalendriers).mockResolvedValue({ calendars: [], windows: new Map() })
    vi.mocked(lirePools).mockResolvedValue([])
    vi.mocked(lireVerrousActifs).mockResolvedValue([])
    vi.mocked(lireProjectionOperations).mockResolvedValue({
      orders: [],
      operations: [operation('BASE', 3660, 'PENDING'), operation('RESTE', 3600, 'IN_PROGRESS')],
      operationOrderIds: { BASE: 'OF-BASE', RESTE: 'OF-RESTE' },
      diagnostics: [],
    })
    const observed: PlanSegment[] = ['BASE', 'RESTE'].map(operationId => ({
      operationId,
      slotId: 'slot-1',
      start: 0,
      end: 3600,
      phases: { setup: 0, startup: 0, run: 3600, unallocated: 0 },
    }))
    vi.mocked(lireSegmentsActifs).mockResolvedValue(observed)
  })

  it('distingue la charge de gamme intacte des phases restantes observées', async () => {
    const result = await construireContexteSection(client(), SECTION_ID, ORIGINE_MS, 7200)

    expect(result?.contexte.operations).toMatchObject([
      {
        id: 'BASE',
        durationSeconds: 3660,
        phaseDurations: { setup: 60, startup: 0, run: 3600, unallocated: 0 },
      },
      {
        id: 'RESTE',
        durationSeconds: 3600,
        phaseDurations: { setup: 0, startup: 0, run: 3600, unallocated: 0 },
      },
    ])
  })
})
