// Réponses d'erreur `application/problem+json` (docs/specs/api.md).
// Code stable, titre localisé, statut, détail sûr, paramètres et correlationId.

import { NextResponse } from 'next/server'

import { ErreurSimulationInput } from '@mespa/contracts'
import { ErreurCharge } from '@mespa/domain'
import { ErreurCommandePlanning, ErreurGamme } from '@mespa/persistence'

const TITRES: Record<string, string> = {
  NOT_FOUND: 'Ressource introuvable',
  FORBIDDEN: 'Droit refusé',
  VERSION_STALE: 'Version HTTP périmée',
  REVISION_STALE: 'Révision métier périmée',
  PREVIEW_EXPIRED: 'Prévisualisation expirée',
  IDEMPOTENCY_CONFLICT: "Conflit d'idempotence",
  CONFLICT: 'Conflit métier',
  INVALID_CONTENT: 'Contenu invalide',
  UNAUTHENTICATED: 'Session absente',
  PRECONDITION_REQUIRED: 'Précondition requise',
  INTERNAL: 'Erreur interne',
}

const STATUTS: Record<string, number> = {
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  VERSION_STALE: 412,
  REVISION_STALE: 409,
  PREVIEW_EXPIRED: 409,
  IDEMPOTENCY_CONFLICT: 409,
  CONFLICT: 409,
  INVALID_CONTENT: 422,
  UNAUTHENTICATED: 401,
  PRECONDITION_REQUIRED: 428,
  INTERNAL: 500,
}

export function problemDetail(
  code: string,
  detail: string,
  correlationId: string,
  extra?: Record<string, unknown>,
): NextResponse {
  const statut = STATUTS[code] ?? 500
  return NextResponse.json(
    {
      type: `https://mespa.invalid/problems/${code.toLowerCase()}`,
      title: TITRES[code] ?? 'Erreur',
      status: statut,
      detail,
      code,
      correlationId,
      ...extra,
    },
    {
      status: statut,
      headers: { 'content-type': 'application/problem+json' },
    },
  )
}

/** Traduit une erreur de commande en réponse problem+json. */
export function erreurVersProblem(erreur: unknown, correlationId: string): NextResponse {
  if (erreur instanceof ErreurCommandePlanning) {
    return problemDetail(erreur.code, erreur.message, correlationId, {
      ...erreur.details,
      violations: erreur.violations,
      ...(erreur.recoveryAction ? { recoveryAction: erreur.recoveryAction } : {}),
    })
  }
  if (erreur instanceof ErreurGamme) {
    return problemDetail('CONFLICT', erreur.message, correlationId, { diagnostics: erreur.diagnostics })
  }
  if (erreur instanceof ErreurSimulationInput) {
    return problemDetail(erreur.code === 'snapshot-version-stale' ? 'VERSION_STALE' : 'INVALID_CONTENT', erreur.message, correlationId)
  }
  if (erreur instanceof ErreurCharge || (erreur instanceof Error && erreur.name === 'ZodError')) {
    return problemDetail('INVALID_CONTENT', erreur.message, correlationId)
  }
  const message = erreur instanceof Error ? erreur.message : 'erreur interne'
  return problemDetail('INTERNAL', message, correlationId)
}
