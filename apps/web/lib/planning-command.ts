import { IdempotencyKey } from '@mespa/contracts'
import { ErreurCommandePlanning, type ContextePlanningSource } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import type { NextResponse } from 'next/server'

import { construireContexteSection } from '@/lib/contexte'
import { estCsrfValide } from '@/lib/csrf'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireCorpsJson } from '@/lib/json-body'
import { lireSession, type SessionCourante } from '@/lib/session'

export interface CommandePlanning<T> {
  session: SessionCourante
  body: T
  versionAttendue: number
  cleIdempotence: string
  correlationId: string
}

export type ResultatLectureCommande<T> =
  | { ok: true; commande: CommandePlanning<T> }
  | { ok: false; response: NextResponse }

interface SchemaCommande<T> {
  safeParse(value: unknown):
    | { success: true; data: T }
    | { success: false; error: { issues: { path: readonly PropertyKey[]; message: string }[] } }
}

export async function lireCommandePlanning<T>(
  req: NextRequest,
  schema: SchemaCommande<T>,
): Promise<ResultatLectureCommande<T>> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) return { ok: false, response: problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId) }
  if (!estCsrfValide(req)) return { ok: false, response: problemDetail('FORBIDDEN', 'origine ou jeton CSRF refusé', correlationId) }
  const cleIdempotence = req.headers.get('idempotency-key')
  if (!cleIdempotence) return { ok: false, response: problemDetail('PRECONDITION_REQUIRED', 'en-tête Idempotency-Key requis', correlationId) }
  if (!IdempotencyKey.safeParse(cleIdempotence).success) {
    return { ok: false, response: problemDetail('INVALID_CONTENT', 'Idempotency-Key UUID invalide', correlationId) }
  }
  const ifMatch = req.headers.get('if-match')
  if (!ifMatch) return { ok: false, response: problemDetail('PRECONDITION_REQUIRED', 'en-tête If-Match requis', correlationId) }
  const match = /^"plan-(0|[1-9][0-9]*)"$/.exec(ifMatch)
  if (!match) return { ok: false, response: problemDetail('INVALID_CONTENT', 'If-Match invalide : format "plan-N" attendu', correlationId) }
  const corps = await lireCorpsJson(req)
  if (!corps.ok) return { ok: false, response: problemDetail('INVALID_CONTENT', corps.detail, correlationId) }
  const parsed = schema.safeParse(corps.body)
  if (!parsed.success) {
    return {
      ok: false,
      response: problemDetail('INVALID_CONTENT', 'commande de planning invalide', correlationId, {
        issues: parsed.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })),
      }),
    }
  }
  return {
    ok: true,
    commande: {
      session,
      body: parsed.data,
      versionAttendue: Number(match[1]),
      cleIdempotence,
      correlationId,
    },
  }
}

export function sourceContextePlanning(sectionId: string, origineUtcMs: number, horizonSeconds: number): ContextePlanningSource {
  const origineSecondes = Math.floor(origineUtcMs / 1000) * 1000
  return async client => {
    const contexte = await construireContexteSection(client, sectionId, origineSecondes, horizonSeconds)
    if (!contexte) throw new ErreurCommandePlanning('NOT_FOUND', `section ${sectionId} introuvable`)
    return contexte.contexte
  }
}

export function reponseErreurPlanning(erreur: unknown, correlationId: string): NextResponse {
  return erreurVersProblem(erreur, correlationId)
}
