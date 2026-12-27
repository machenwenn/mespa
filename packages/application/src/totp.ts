// TOTP RFC 6238 (HMAC-SHA1, période 30 s, 6 chiffres) pour la MFA administrateur.
// Implémentation pure sur node:crypto : aucun secret ne sort du processus.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const ALPHABET_BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/** Génère un secret TOTP de 20 octets encodé en base32. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20))
}

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0
  let valeur = 0
  let sortie = ''
  for (const octet of bytes) {
    valeur = (valeur << 8) | octet
    bits += 8
    while (bits >= 5) {
      sortie += ALPHABET_BASE32[(valeur >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) sortie += ALPHABET_BASE32[(valeur << (5 - bits)) & 31]
  return sortie
}

export function base32Decode(texte: string): Uint8Array {
  const propre = texte.toUpperCase().replace(/=+$/, '').replace(/[^A-Z2-7]/g, '')
  let bits = 0
  let valeur = 0
  const sortie: number[] = []
  for (const c of propre) {
    const index = ALPHABET_BASE32.indexOf(c)
    if (index < 0) throw new Error('secret base32 invalide')
    valeur = (valeur << 5) | index
    bits += 5
    if (bits >= 8) {
      sortie.push((valeur >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return new Uint8Array(sortie)
}

/** Code HOTP RFC 4226 pour un compteur donné. */
export function hotp(secret: string, compteur: number, digits = 6): string {
  const cle = base32Decode(secret)
  const msg = new Uint8Array(8)
  let c = compteur
  for (let i = 7; i >= 0; i--) {
    msg[i] = c & 0xff
    c = Math.floor(c / 256)
  }
  const hmac = createHmac('sha1', cle).update(msg).digest()
  const offset = hmac[hmac.length - 1]! & 0x0f
  const code = ((hmac[offset]! & 0x7f) << 24) | (hmac[offset + 1]! << 16) | (hmac[offset + 2]! << 8) | hmac[offset + 3]!
  return String(code % 10 ** digits).padStart(digits, '0')
}

/** Code TOTP attendu à un instant donné (période 30 s). */
export function totpAt(secret: string, timeMs: number, periodSeconds = 30, digits = 6): string {
  return hotp(secret, Math.floor(timeMs / 1000 / periodSeconds), digits)
}

/** Vérifie un code saisi, avec une fenêtre d'une période de chaque côté. */
export function verifyTotp(secret: string, code: string, timeMs: number, window = 1, periodSeconds = 30): boolean {
  if (!/^\d{6}$/.test(code)) return false
  const compteur = Math.floor(timeMs / 1000 / periodSeconds)
  for (let delta = -window; delta <= window; delta++) {
    const attendu = hotp(secret, compteur + delta, 6)
    const a = Buffer.from(code)
    const b = Buffer.from(attendu)
    if (a.length === b.length && timingSafeEqual(a, b)) return true
  }
  return false
}
