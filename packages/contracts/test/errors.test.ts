// Erreurs `application/problem+json` : statuts prévus, code stable et corrélation.

import { describe, expect, it } from 'vitest'

import { ErrorCode, ProblemDetails } from '../src/index.js'

const CORRELATION = '22222222-2222-4222-8222-222222222222'

function problem(status: number, detail: string) {
  return ProblemDetails.parse({
    type: 'https://mespa.invalid/problems/conflict',
    title: 'Conflit métier',
    status,
    detail,
    correlationId: CORRELATION,
  })
}

describe('problem+json', () => {
  it('accepte les sept statuts d’erreur prévus par le contrat', () => {
    for (const status of [401, 403, 404, 409, 412, 422, 428]) {
      expect(problem(status, 'détail sûr').status).toBe(status)
    }
  })

  it('refuse un statut hors contrat', () => {
    expect(() => problem(500, 'erreur interne')).toThrow()
    expect(() => problem(200, 'ok inattendu')).toThrow()
  })

  it('expose des codes d’erreur applicatifs stables et en majuscules', () => {
    for (const code of ErrorCode.options) {
      expect(code).toMatch(/^[A-Z_]+$/)
    }
    expect(ErrorCode.options).toContain('INPUT_REJECTED')
    expect(ErrorCode.options).toContain('IDEMPOTENCY_CONFLICT')
  })

  it('refuse un paramètre dont la valeur n’est pas un scalaire', () => {
    expect(() =>
      ProblemDetails.parse({
        type: 'about:blank',
        title: 't',
        status: 422,
        detail: 'détail',
        correlationId: CORRELATION,
        params: { at: { imbrique: true } },
      }),
    ).toThrow()
  })
})
