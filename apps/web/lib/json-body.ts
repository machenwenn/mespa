import type { NextRequest } from 'next/server'

const LIMIT_BYTES = 64 * 1024

export type JsonBodyResult =
  | { ok: true; body: unknown }
  | { ok: false; detail: string }

export async function lireCorpsJson(req: NextRequest): Promise<JsonBodyResult> {
  const declared = Number(req.headers.get('content-length') ?? 0)
  if (Number.isFinite(declared) && declared > LIMIT_BYTES) {
    return { ok: false, detail: 'corps de requête trop volumineux' }
  }
  if (!req.body) return { ok: false, detail: 'corps JSON invalide' }
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.byteLength
      if (total > LIMIT_BYTES) {
        await reader.cancel()
        return { ok: false, detail: 'corps de requête trop volumineux' }
      }
      chunks.push(value)
    }
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return { ok: true, body: JSON.parse(text) as unknown }
  } catch {
    return { ok: false, detail: 'corps JSON invalide' }
  }
}
