// Accés PostgreSQL du worker : sonde de connexion et battement.
import type { Client } from 'pg'

export async function sonde(client: Client): Promise<void> {
  await client.query('SELECT 1')
}

export const REQUETE_BATTEMENT = 'INSERT INTO worker_heartbeat (worker_id) VALUES ($1)'

export async function enregistreBattement(client: Client, workerId: string): Promise<boolean> {
  try {
    await client.query(REQUETE_BATTEMENT, [workerId])
    return true
  } catch {
    // La migration 0001 n'est pas forcément appliquée : le worker reste vivant.
    return false
  }
}
