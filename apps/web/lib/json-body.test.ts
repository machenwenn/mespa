import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'

import { lireCorpsJson } from './json-body'

function request(body: string): NextRequest {
  const req = new NextRequest('http://mespa.invalid/api/v1/test', { method: 'POST', body })
  req.headers.delete('content-length')
  return req
}

describe('lecture JSON bornée', () => {
  it('accepte un petit document et refuse un JSON invalide', async () => {
    expect(await lireCorpsJson(request('{"schemaVersion":1}'))).toEqual({ ok: true, body: { schemaVersion: 1 } })
    expect(await lireCorpsJson(request('{'))).toEqual({ ok: false, detail: 'corps JSON invalide' })
  })

  it('compte les octets réels sans Content-Length, y compris en UTF-8 multioctet', async () => {
    expect(await lireCorpsJson(request('x'.repeat(64 * 1024 + 1)))).toEqual({ ok: false, detail: 'corps de requête trop volumineux' })
    expect(await lireCorpsJson(request('é'.repeat(33 * 1024)))).toEqual({ ok: false, detail: 'corps de requête trop volumineux' })
  })
})
