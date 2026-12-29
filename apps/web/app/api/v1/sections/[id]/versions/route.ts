// GET /api/v1/sections/{id}/versions — historique des versions du plan (MES-014).
// Droit minimal : planning.history. Chaque version conserve parent, source,
// acteur, motif et modifications (REQ-HIST-001).

import { VersionListResponse } from '@mespa/contracts'
import { controlerDroit, enTransaction, lireVersions } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

interface Params {
  params: Promise<{ id: string }>
}

export async function GET(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) {
    return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  }

  const { id: sectionId } = await params
  const pool = getPool()

  try {
    await enTransaction(pool, async client => {
      await controlerDroit(client, session.userId, 'planning.history', sectionId)
    })

    const versions = await lireVersions(pool, sectionId)
    return NextResponse.json(VersionListResponse.parse({
      schemaVersion: 1,
      sectionId,
      versions: versions.map(version => ({
        id: version.id,
        version: version.version,
        parentVersionId: version.parentVersionId,
        parentVersion: version.parentVersion,
        source: version.source,
        actorId: version.actorId,
        actorName: version.actorName,
        motive: version.motive,
        createdAt: version.createdAt.toISOString(),
        segments: version.segments,
        changes: version.changes,
        simulationId: version.simulationId,
        profileId: version.profileId,
        profileVersion: version.profileVersion,
        parameters: version.parameters,
      })),
      correlationId,
    }))
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
