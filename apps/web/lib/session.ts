// Session applicative pour les routes API (MES-014).
// Le jeton signée HMAC est lu dans le cookie HttpOnly `mespa_session` ;
// à défaut, l'en-tête `X-MESPA-User` est accepté en développement (données fictives).

import { verifySession } from '@mespa/application'
import type { NextRequest } from 'next/server'

const COOKIE_SESSION = 'mespa_session'

export interface SessionCourante {
  userId: string
}

function secret(): string {
  return process.env.MESPA_SESSION_SECRET ?? 'secret-dev-fictif-mespa'
}

/**
 * Extrait la session de la requête. En développement sans cookie signé,
 * l'en-tête `X-MESPA-User` permet de simuler un utilisateur (tests, pilote).
 * Retourne null si aucune session valide : la route répondra 401.
 */
export function lireSession(req: NextRequest): SessionCourante | null {
  const jeton = req.cookies.get(COOKIE_SESSION)?.value
  if (jeton) {
    const payload = verifySession(jeton, secret(), Date.now())
    if (payload) return { userId: payload.sub }
  }
  // Repli développement : en-tête explicite, jamais en production sans cookie.
  if (process.env.NODE_ENV !== 'production') {
    const userId = req.headers.get('x-mespa-user')
    if (userId) return { userId }
  }
  return null
}
