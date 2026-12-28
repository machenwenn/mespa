// Session par jeton signé HMAC-SHA256 (cookie HttpOnly côté web, hors périmètre de ce paquet).
// Le jeton porte l'identifiant utilisateur et une échéance ; la vérification est à temps constant.

import { createHmac, timingSafeEqual } from 'node:crypto'

export interface SessionPayload {
  sub: string
  iat: number
  exp: number
  sid?: string
  purpose?: 'session' | 'mfa-pending'
}

function b64url(bytes: Buffer | string): string {
  return Buffer.from(bytes).toString('base64url')
}

function depuisB64url(texte: string): Buffer {
  return Buffer.from(texte, 'base64url')
}

/** Signe un jeton de session pour une durée de vie en secondes. */
export function signSession(payload: Omit<SessionPayload, 'iat' | 'exp'>, secret: string, dureeVieSecondes: number, nowMs: number): string {
  const corps: SessionPayload = { ...payload, iat: Math.floor(nowMs / 1000), exp: Math.floor(nowMs / 1000) + dureeVieSecondes }
  const data = b64url(JSON.stringify(corps))
  const signature = createHmac('sha256', secret).update(data).digest()
  return `${data}.${b64url(signature)}`
}

/** Vérifie un jeton : signature, puis échéance. Retourne le contenu ou null. */
export function verifySession(jeton: string, secret: string, nowMs: number): SessionPayload | null {
  const [data, signature, ...reste] = jeton.split('.')
  if (!data || !signature || reste.length > 0) return null
  const attendu = createHmac('sha256', secret).update(data).digest()
  const fourni = depuisB64url(signature)
  if (attendu.length !== fourni.length || !timingSafeEqual(attendu, fourni)) return null
  let corps: SessionPayload
  try {
    corps = JSON.parse(depuisB64url(data).toString('utf8')) as SessionPayload
  } catch {
    return null
  }
  if (typeof corps.sub !== 'string' || typeof corps.iat !== 'number' || typeof corps.exp !== 'number') return null
  if (corps.sid !== undefined && (typeof corps.sid !== 'string' || !corps.sid)) return null
  if (corps.purpose !== undefined && !['session', 'mfa-pending'].includes(corps.purpose)) return null
  if (Math.floor(nowMs / 1000) >= corps.exp) return null
  return corps
}
