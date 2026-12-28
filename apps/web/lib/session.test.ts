import { signSession } from '@mespa/application'
import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it } from 'vitest'

import { lireSession } from './session'

const SECRET = 'secret-de-test-mes-026-une-longueur-suffisante'
const USER_ID = '11111111-1111-4111-8111-111111111111'

afterEach(() => {
  delete process.env.MESPA_SESSION_SECRET
})

describe('ADM-02 · session locale', () => {
  it('refuse un identifiant fourni par en-tête sans session signée', async () => {
    process.env.MESPA_SESSION_SECRET = SECRET
    const request = new NextRequest('http://mespa.invalid', { headers: { 'x-mespa-user': USER_ID } })
    expect(await lireSession(request)).toBeNull()
  })

  it('accepte le cookie signé et refuse son expiration', async () => {
    process.env.MESPA_SESSION_SECRET = SECRET
    const now = Date.now()
    const sessionId = '22222222-2222-4222-8222-222222222222'
    const token = signSession({ sub: USER_ID, sid: sessionId, purpose: 'session' }, SECRET, 60, now)
    const request = new NextRequest('http://mespa.invalid', { headers: { cookie: `mespa_session=${token}` } })
    expect(await lireSession(request, async () => true)).toMatchObject({ userId: USER_ID, sessionId })
    const expired = signSession({ sub: USER_ID, sid: sessionId, purpose: 'session' }, SECRET, 60, now - 61_000)
    const expiredRequest = new NextRequest('http://mespa.invalid', { headers: { cookie: `mespa_session=${expired}` } })
    expect(await lireSession(expiredRequest, async () => true)).toBeNull()
  })

  it('refuse de fonctionner sans secret de session configuré', async () => {
    const request = new NextRequest('http://mespa.invalid')
    await expect(lireSession(request)).rejects.toThrow(/MESPA_SESSION_SECRET/)
  })
})
