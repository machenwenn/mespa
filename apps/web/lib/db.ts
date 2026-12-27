// Accès PostgreSQL pour les routes API du web (MES-014).
// Pool paresseux partagé ; la configuration vient de DATABASE_URL.

import { creerPool } from '@mespa/persistence'
import type { Pool } from 'pg'

let pool: Pool | null = null

export function getPool(): Pool {
  if (!pool) {
    const url = process.env.DATABASE_URL
    if (!url) throw new Error('DATABASE_URL absent : base non configurée')
    pool = creerPool(url)
  }
  return pool
}
