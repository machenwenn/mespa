import { describe, expect, it } from 'vitest'

import { healthPayload, SERVICE, VERSION } from './sante'

describe('healthPayload', () => {
  it('produit une charge utile stable et horodatée en UTC', () => {
    const now = new Date('2026-12-27T10:30:00.000Z')
    expect(healthPayload(now)).toEqual({
      status: 'ok',
      service: SERVICE,
      version: VERSION,
      at: '2026-12-27T10:30:00.000Z',
    })
  })
})
