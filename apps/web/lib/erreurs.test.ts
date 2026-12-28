import { describe, expect, it } from 'vitest'

import { erreurVersProblem } from './erreurs'

describe('erreurs HTTP', () => {
  it('ne divulgue pas le message brut d’une erreur interne', async () => {
    const correlationId = crypto.randomUUID()
    const response = erreurVersProblem(new Error('détail SQL et secret interne'), correlationId)
    expect(response.status).toBe(500)
    const body = await response.json() as { detail: string; correlationId: string }
    expect(body).toMatchObject({ detail: 'erreur interne', correlationId })
    expect(JSON.stringify(body)).not.toContain('secret interne')
  })
})
