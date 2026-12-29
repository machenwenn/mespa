import { Uuid } from '@mespa/contracts'
import {
  controlerDroit,
  enTransaction,
  readEventsAfter,
  readLatestEventId,
} from '@mespa/persistence'
import type { NextRequest } from 'next/server'

import { getPool } from '@/lib/db'
import { problemDetail } from '@/lib/erreurs'
import { lireSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

interface Params {
  params: Promise<{ id: string }>
}

const SIGNAL_VIE_MS = 15_000
const INTERROGATION_MS = 2_000
const RATTRAPAGE_MS = 50

export async function GET(req: NextRequest, { params }: Params): Promise<Response> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  const { id: sectionId } = await params
  if (!Uuid.safeParse(sectionId).success) return problemDetail('NOT_FOUND', 'section introuvable', correlationId)
  const pool = getPool()
  try {
    await enTransaction(pool, client => controlerDroit(client, session.userId, 'planning.read', sectionId))
  } catch {
    return problemDetail('FORBIDDEN', 'droit de lecture refusé sur cette section', correlationId)
  }
  const curseurBrut = req.headers.get('last-event-id') ?? req.nextUrl.searchParams.get('lastEventId')
  const curseurValide = curseurBrut === null || /^(0|[1-9][0-9]*)$/.test(curseurBrut)
  let dernierId = curseurValide && curseurBrut ? Number(curseurBrut) : 0
  if (!Number.isSafeInteger(dernierId)) return problemDetail('INVALID_CONTENT', 'Last-Event-ID invalide', correlationId)
  const encoder = new TextEncoder()
  let arrete = false
  let minuteurLecture: ReturnType<typeof setTimeout> | undefined
  let minuteurVie: ReturnType<typeof setInterval> | undefined

  const flux = new ReadableStream<Uint8Array>({
    start(controleur) {
      const nettoyer = () => {
        if (minuteurLecture) clearTimeout(minuteurLecture)
        if (minuteurVie) clearInterval(minuteurVie)
      }
      const fermer = () => {
        if (arrete) return
        arrete = true
        nettoyer()
        try {
          controleur.close()
        } catch {
          arrete = true
        }
      }
      const envoyer = (contenu: string) => {
        if (arrete) return
        try {
          controleur.enqueue(encoder.encode(contenu))
        } catch {
          fermer()
        }
      }
      const reinitialiser = (reason: string) => {
        envoyer(`event: plan.reset\ndata: ${JSON.stringify({ schemaVersion: 1, reason })}\n\n`)
        fermer()
      }
      const interroger = async (): Promise<void> => {
        if (arrete) return
        let delai = INTERROGATION_MS
        try {
          if (!curseurValide) {
            reinitialiser('curseur invalide')
            return
          }
          const sessionCourante = await lireSession(req)
          if (!sessionCourante || sessionCourante.sessionId !== session.sessionId) {
            fermer()
            return
          }
          const lecture = await enTransaction(pool, async client => {
            await controlerDroit(client, session.userId, 'planning.read', sectionId)
            const latestId = await readLatestEventId(client)
            if (dernierId > latestId) return { reset: true, evenements: [] }
            const evenements = await readEventsAfter(client, sectionId, dernierId, 100)
            return { reset: false, evenements }
          })
          if (lecture.reset) {
            reinitialiser('curseur expiré')
            return
          }
          for (const evenement of lecture.evenements) {
            envoyer(`id: ${evenement.id}\nevent: ${evenement.eventType}\ndata: ${JSON.stringify(evenement.payload)}\n\n`)
            dernierId = evenement.id
          }
          if (lecture.evenements.length === 100) delai = RATTRAPAGE_MS
        } catch {
          fermer()
          return
        }
        if (!arrete) minuteurLecture = setTimeout(() => void interroger(), delai)
      }
      envoyer('retry: 3000\n\n')
      minuteurVie = setInterval(() => envoyer(`: signal de vie ${Date.now()}\n\n`), SIGNAL_VIE_MS)
      req.signal.addEventListener('abort', fermer, { once: true })
      void interroger()
    },
    cancel() {
      arrete = true
      if (minuteurLecture) clearTimeout(minuteurLecture)
      if (minuteurVie) clearInterval(minuteurVie)
    },
  })

  return new Response(flux, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  })
}
