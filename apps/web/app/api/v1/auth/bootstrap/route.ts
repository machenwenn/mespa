import { BootstrapLocal } from '@mespa/contracts'
import { amorcerInstallation, creerSessionAuth } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { effacerCookiesAuth, poserCookieMfaPending } from '@/lib/cookies'
import { estCsrfValide } from '@/lib/csrf'
import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireCorpsJson } from '@/lib/json-body'
import { otpauthUrl } from '@/lib/mfa'
import { secretSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  if (!estCsrfValide(req)) return problemDetail('FORBIDDEN', 'origine ou jeton CSRF refusé', correlationId)
  const lecture = await lireCorpsJson(req)
  if (!lecture.ok) return problemDetail('INVALID_CONTENT', lecture.detail, correlationId)
  const command = BootstrapLocal.safeParse(lecture.body)
  if (!command.success) {
    return problemDetail('INVALID_CONTENT', 'contrat d’amorçage invalide', correlationId, {
      issues: command.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })),
    })
  }
  try {
    const pool = getPool()
    const result = await amorcerInstallation(pool, { ...command.data, correlationId })
    const pending = await creerSessionAuth(pool, {
      userId: result.userId,
      secret: secretSession(),
      purpose: 'mfa-pending',
      ttlSeconds: 600,
    })
    const response = NextResponse.json({
      schemaVersion: 1,
      status: 'MFA_ENROLLMENT_REQUIRED',
      userId: result.userId,
      siteId: result.siteId,
      mfaSecret: result.mfaSecret,
      otpauthUrl: otpauthUrl(command.data.email, result.mfaSecret),
      correlationId,
    }, { status: 201, headers: { 'cache-control': 'no-store' } })
    effacerCookiesAuth(response)
    poserCookieMfaPending(response, pending.token)
    return response
  } catch (error) {
    return erreurVersProblem(error, correlationId)
  }
}
