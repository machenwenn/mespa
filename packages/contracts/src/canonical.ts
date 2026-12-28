// Sérialisation canonique : clés triées, sans espace superflu.
// Toute empreinte MESPA est calculée sur cette forme (REQ-APS-001).

import { sha256Hex } from './sha256.js'

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

/** Sérialise une valeur JSON de façon canonique (clés d'objet triées récursivement). */
export function canonicalize(value: unknown): string {
  return serialize(value as JsonValue)
}

function serialize(value: JsonValue | undefined): string {
  if (value === null || value === undefined) return 'null'
  if (Array.isArray(value)) return '[' + value.map(serialize).join(',') + ']'
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value)
    case 'number':
      if (!Number.isFinite(value)) throw new Error('valeur non finie interdite dans une empreinte')
      return JSON.stringify(value)
    case 'boolean':
      return value ? 'true' : 'false'
    case 'object': {
      const keys = Object.keys(value).sort().filter(key => value[key] !== undefined)
      return '{' + keys.map(k => JSON.stringify(k) + ':' + serialize(value[k])).join(',') + '}'
    }
    default:
      throw new Error(`type non sérialisable dans une empreinte : ${typeof value}`)
  }
}

/** Empreinte SHA-256 d'une photographie, sur sa sérialisation canonique. */
export function fingerprint(value: unknown): string {
  return sha256Hex(canonicalize(value))
}
