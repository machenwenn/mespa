// Persistance des OF : création, référence externe, libération (instantané figé),
// avancement et clôture (MES-010). Les transitions sont contrôlées par le domaine.

import { transitionAutorisee, type EtatOF, type InstantaneLiberation } from '@mespa/domain'
import type { Pool, PoolClient } from 'pg'

import { enTransaction } from './db.js'

export interface OFCreé {
  id: string
  state: EtatOF
}

export async function creerOF(
  pool: Pool,
  sectionId: string,
  input: { quantity: number; unit: string; dueAt?: Date; ref?: { source: string; number: string; sequence?: string; observedAt: Date } },
): Promise<OFCreé> {
  return enTransaction(pool, async client => {
    const r = await client.query<{ id: string; state: string }>(
      `INSERT INTO work_order (section_id, quantity, unit, due_at) VALUES ($1, $2, $3, $4) RETURNING id, state`,
      [sectionId, input.quantity, input.unit, input.dueAt ?? null],
    )
    const of = r.rows[0]!
    if (input.ref) {
      // Un import rejeté ne laisse aucune référence partielle : la transaction couvre les deux écritures.
      await client.query(
        `INSERT INTO work_order_external_ref (work_order_id, source, number, sequence, observed_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [of.id, input.ref.source, input.ref.number, input.ref.sequence ?? null, input.ref.observedAt],
      )
    }
    return { id: of.id, state: of.state as EtatOF }
  })
}

/** Libération : fige la gamme dans un instantané ; la révision ultérieure ne la réécrit pas. */
export async function libererOF(pool: Pool, ofId: string, instantane: InstantaneLiberation): Promise<void> {
  await enTransaction(pool, async client => {
    const r = await client.query<{ state: string; quantity: unknown; unit: string }>(
      'SELECT state, quantity, unit FROM work_order WHERE id = $1 FOR UPDATE',
      [ofId],
    )
    const courant = r.rows[0]
    if (!courant) throw new Error(`OF ${ofId} introuvable`)
    if (!transitionAutorisee(courant.state as EtatOF, 'RELEASED')) {
      throw new Error(`transition interdite depuis ${courant.state}`)
    }
    await client.query('UPDATE work_order SET state = $2 WHERE id = $1', [ofId, 'RELEASED'])
    await client.query(
      `INSERT INTO work_order_snapshot (work_order_id, gamme_revision, gamme_version, quantity, unit, version_calcul)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [ofId, instantane.gammeRevision, instantane.gammeVersion, Number(courant.quantity), courant.unit, instantane.versionCalcul],
    )
  })
}

export async function transitionOF(pool: Pool, ofId: string, vers: EtatOF): Promise<void> {
  await enTransaction(pool, async client => {
    const r = await client.query<{ state: string }>('SELECT state FROM work_order WHERE id = $1 FOR UPDATE', [ofId])
    const courant = r.rows[0]
    if (!courant) throw new Error(`OF ${ofId} introuvable`)
    if (!transitionAutorisee(courant.state as EtatOF, vers)) {
      throw new Error(`transition interdite : ${courant.state} → ${vers}`)
    }
    await client.query('UPDATE work_order SET state = $2, closed_at = CASE WHEN $2 = $3 THEN now() ELSE closed_at END WHERE id = $1', [ofId, vers, 'CLOSED'])
    if (vers === 'CLOSED') {
      // Clôture : les références actives deviennent inactives, le numéro redevient réutilisable.
      await client.query('UPDATE work_order_external_ref SET active = FALSE WHERE work_order_id = $1', [ofId])
    }
  })
}

export async function saisirAvancement(
  pool: Pool,
  ofId: string,
  saisie: { quantityConforme: number; resteAFaire?: number; at: Date; motive: string },
): Promise<void> {
  await pool.query(
    `INSERT INTO work_order_progress (work_order_id, quantity_conforme, reste_a_faire, at, motive)
     VALUES ($1, $2, $3, $4, $5)`,
    [ofId, saisie.quantityConforme, saisie.resteAFaire ?? null, saisie.at, saisie.motive],
  )
}

/** Projection de lecture : OF d'une section avec leurs références et dernier instantané. */
export async function projectionOF(client: PoolClient, sectionId: string) {
  const r = await client.query(
    `SELECT w.id, w.state, w.quantity, w.unit, w.due_at, w.created_at,
            (SELECT json_agg(json_build_object('source', e.source, 'number', e.number, 'sequence', e.sequence))
               FROM work_order_external_ref e WHERE e.work_order_id = w.id) AS refs,
            (SELECT json_build_object('gammeRevision', s.gamme_revision, 'gammeVersion', s.gamme_version, 'versionCalcul', s.version_calcul)
               FROM work_order_snapshot s WHERE s.work_order_id = w.id ORDER BY s.created_at DESC LIMIT 1) AS snapshot
     FROM work_order w WHERE w.section_id = $1 ORDER BY w.created_at`,
    [sectionId],
  )
  return r.rows
}
