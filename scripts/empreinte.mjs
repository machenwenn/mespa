// Empreinte canonique d'un jeu : sérialisation JSON à clés triées puis SHA-256 (node:crypto).
// Utilisée pour versionner les jeux générés (GEN-01).

import { createHash } from 'node:crypto'

export function canonicalize(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']'
  switch (typeof value) {
    case 'string': return JSON.stringify(value)
    case 'number':
      if (!Number.isFinite(value)) throw new Error('valeur non finie')
      return JSON.stringify(value)
    case 'boolean': return value ? 'true' : 'false'
    case 'object': {
      const keys = Object.keys(value).filter(k => value[k] !== undefined).sort()
      return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalize(value[k])).join(',') + '}'
    }
    case 'undefined': return 'null'
    default: throw new Error('type non sérialisable')
  }
}

export function empreinteJeu(jeu) {
  return createHash('sha256').update(canonicalize(jeu), 'utf8').digest('hex')
}
