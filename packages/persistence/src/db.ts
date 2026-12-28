// Connexion PostgreSQL et transaction courte : la photographie APS est construite
// en transaction, le job est créé, puis la transaction est fermée avant le solveur.

import { Pool, type PoolClient } from 'pg'

export function creerPool(databaseUrl: string): Pool {
  return new Pool({ connectionString: databaseUrl, max: 5 })
}

/** Exécute une fonction dans une transaction courte (commit/rollback automatique). */
export async function enTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
  options: { isolationLevel?: 'REPEATABLE READ' | 'SERIALIZABLE' } = {},
): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query(`BEGIN${options.isolationLevel ? ` ISOLATION LEVEL ${options.isolationLevel}` : ''}`)
    const resultat = await fn(client)
    await client.query('COMMIT')
    return resultat
  } catch (erreur) {
    await client.query('ROLLBACK')
    throw erreur
  } finally {
    client.release()
  }
}
