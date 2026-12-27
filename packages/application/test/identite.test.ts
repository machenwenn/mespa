// SEC-01 : mot de passe Argon2id, TOTP RFC 6238 et session signée.

import { describe, expect, it } from 'vitest'

import { hashPassword, verifyPassword } from '../src/password.js'
import { base32Decode, base32Encode, generateTotpSecret, hotp, totpAt, verifyTotp } from '../src/totp.js'
import { signSession, verifySession } from '../src/session.js'

// Vecteur de test RFC 6238 (SHA-1, secret ASCII « 12345678901234567890 » en base32).
const SECRET_RFC = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

describe('mot de passe', () => {
  it('hache en Argon2id et vérifie', async () => {
    const empreinte = await hashPassword('mot-de-passe-de-test-12')
    expect(empreinte).toMatch(/^\$argon2id\$/)
    expect(await verifyPassword(empreinte, 'mot-de-passe-de-test-12')).toBe(true)
    expect(await verifyPassword(empreinte, 'autre-mot-de-passe-12')).toBe(false)
  })

  it('refuse un mot de passe trop court', async () => {
    await expect(hashPassword('court')).rejects.toThrow()
  })
})

describe('TOTP RFC 6238', () => {
  it('retrouve le vecteur officiel à T = 59 s (8 chiffres)', () => {
    expect(hotp(SECRET_RFC, Math.floor(59 / 30), 8)).toBe('94287082')
  })

  it('vérifie un code dans la fenêtre et refuse hors fenêtre', () => {
    const t = 59_000
    expect(totpAt(SECRET_RFC, t)).toBe('287082')
    expect(verifyTotp(SECRET_RFC, '287082', t)).toBe(true)
    expect(verifyTotp(SECRET_RFC, '000000', t)).toBe(false)
    expect(verifyTotp(SECRET_RFC, '287082', t + 30_000, 0)).toBe(false)
  })

  it('encode et décode le secret en base32 sans perte', () => {
    const secret = generateTotpSecret()
    expect(base32Encode(base32Decode(secret))).toBe(secret)
  })
})

describe('session signée', () => {
  const secret = 'secret-de-session-de-test'

  it('vérifie un jeton signé non échu', () => {
    const jeton = signSession({ sub: 'user-1' }, secret, 3600, 1_000_000)
    const contenu = verifySession(jeton, secret, 1_000_000 + 60_000)
    expect(contenu?.sub).toBe('user-1')
  })

  it('refuse un jeton échu, altéré ou signé autrement', () => {
    const jeton = signSession({ sub: 'user-1' }, secret, 60, 1_000_000)
    expect(verifySession(jeton, secret, 1_000_000 + 61_000)).toBeNull()
    expect(verifySession(jeton, 'autre-secret', 1_000_000)).toBeNull()
    expect(verifySession(jeton.slice(0, -2) + 'xx', secret, 1_000_000)).toBeNull()
    expect(verifySession('invalide', secret, 1_000_000)).toBeNull()
  })
})
