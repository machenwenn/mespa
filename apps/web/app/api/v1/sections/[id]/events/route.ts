// GET /api/v1/sections/{id}/events — flux SSE authentifié (MES-014, REQ-SSE-001).
// Droit minimal : planning.read. Les événements sont lus depuis l'outbox
// transactionnelle ; l'identifiant durable suit Last-Event-ID à la reconnexion.
// Un signal de vie est émis périodiquement ; le flux s'arrête sur retrait des droits.

import { controlerDroit, enTransaction, lireEvenementsNonPublies, marquerEvenementsPublies } from '@mespa/persistence'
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

export async function GET(req: NextRequest, { params }: Params): Promise<Response> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) {
    return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  }

  const { id: sectionId } = await params
  const pool = getPool()

  // Contrôle initial du droit de lecture.
  try {
    await enTransaction(pool, async client => {
      await controlerDroit(client, session.userId, 'planning.read', sectionId)
    })
  } catch {
    return problemDetail('FORBIDDEN', 'droit de lecture refusé sur cette section', correlationId)
  }

  const lastEventId = req.headers.get('last-event-id')
  let dernierId = lastEventId ? Number.parseInt(lastEventId, 10) : 0
  if (Number.isNaN(dernierId)) dernierId = 0

  const encoder = new TextEncoder()
  let arrêté = false
  req.signal.addEventListener('abort', () => {
    arrêté = true
  })

  const flux = new ReadableStream<Uint8Array>({
    async start(controleur) {
      const envoyer = (id: number, type: string, data: unknown) => {
        const charge = `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`
        controleur.enqueue(encoder.encode(charge))
      }

      const signalerVie = () => {
        controleur.enqueue(encoder.encode(`: signal de vie ${Date.now()}\n\n`))
      }

      // Reprise depuis Last-Event-ID : on relit les événements postérieurs.
      const interroger = async () => {
        if (arrêté) return
        try {
          // Revérification des droits à chaque interrogation (retrait en cours de flux).
          await enTransaction(pool, async client => {
            await controlerDroit(client, session.userId, 'planning.read', sectionId)
          })

          const evenements = await enTransaction(pool, async client => {
            const lus = await lireEvenementsNonPublies(client, sectionId, 100)
            const nouveaux = lus.filter(e => e.id > dernierId)
            if (nouveaux.length > 0) {
              await marquerEvenementsPublies(client, nouveaux.map(e => e.id))
            }
            return nouveaux
          })

          for (const e of evenements) {
            envoyer(e.id, e.eventType, e.payload)
            dernierId = e.id
          }
        } catch {
          // Droit retiré ou base indisponible : on arrête le flux.
          arrêté = true
          try {
            controleur.close()
          } catch {
            // Déjà fermé.
          }
          return
        }
        if (!arrêté) setTimeout(interroger, INTERROGATION_MS)
      }

      const minuteurVie = setInterval(() => {
        if (arrêté) {
          clearInterval(minuteurVie)
          return
        }
        try {
          signalerVie()
        } catch {
          arrêté = true
          clearInterval(minuteurVie)
        }
      }, SIGNAL_VIE_MS)

      req.signal.addEventListener('abort', () => {
        clearInterval(minuteurVie)
        try {
          controleur.close()
        } catch {
          // Déjà fermé.
        }
      })

      void interroger()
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
