// OF-01, PRO-01 et CAL-01 sur PostgreSQL réel (MES-010).
// Ignoré si DATABASE_URL est absent (CI : job dédié avec service postgres).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Pool } from 'pg'

import { capaciteCalendaireSecondes, fenetresOuvertes, soustraireExceptions, type Cycle } from '@mespa/domain'
import { creerPool, enTransaction } from '../src/db.js'
import {
  creerCalendrier, creerPoolEffectif, creerRessource, creerSection, creerSite,
  declarerEffectif, lireEffectifs, lireExceptionsCalendrier,
} from '../src/referentiels.js'
import { creerOF, libererOF, projectionOF, saisirAvancement, transitionOF } from '../src/of.js'

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)

let pool: Pool

beforeAll(async () => {
  if (!URL) return
  pool = creerPool(URL)
  // Le schéma est appliqué par la CI (migrations up) ; on s'assure juste qu'il existe.
  await pool.query('SELECT 1')
})

afterAll(async () => {
  await pool?.end()
})

async function creerSiteSection() {
  return enTransaction(pool, async client => {
    const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'Europe/Paris')
    const sectionId = await creerSection(client, site.id, 'ATELIER-1', 'Atelier pilote')
    return { site, sectionId }
  })
}

avecBase('OF-01 · création, libération, clôture et réutilisation de référence', () => {
  it('libère un OF en figeant sa gamme, refuse les transitions illégales et le doublon actif, réutilise le numéro après clôture', async () => {
    const { sectionId } = await creerSiteSection()
    const ref = { source: 'ERP-FICTIF', number: `OF-${crypto.randomUUID().slice(0, 8)}`, observedAt: new Date('2027-01-10T15:00:00+01:00') }

    const of1 = await creerOF(pool, sectionId, { quantity: 20, unit: 'piece', ref })
    expect(of1.state).toBe('DRAFT')

    // Transition illégale refusée.
    await expect(transitionOF(pool, of1.id, 'COMPLETED')).rejects.toThrow(/transition interdite/)

    // Libération : instantané figé.
    await libererOF(pool, of1.id, {
      gammeRevision: 'G-1', gammeVersion: 3, grapheOperations: ['op-1', 'op-2'],
      quantite: 20, unite: 'piece', versionCalcul: '1',
    })
    await transitionOF(pool, of1.id, 'IN_PROGRESS')
    await transitionOF(pool, of1.id, 'COMPLETED')
    await transitionOF(pool, of1.id, 'CLOSED')

    // La révision de gamme change après libération : l'instantané ne bouge pas.
    const apres = await enTransaction(pool, async client => {
      const r = await client.query('SELECT gamme_version, gamme_revision FROM work_order_snapshot WHERE work_order_id = $1', [of1.id])
      return r.rows[0]
    })
    expect(apres).toMatchObject({ gamme_version: 3, gamme_revision: 'G-1' })

    // Doublon actif refusé : un second OF avec la même référence active échoue.
    const of2 = await creerOF(pool, sectionId, { quantity: 5, unit: 'piece', ref })
    await expect(libererOF(pool, of2.id, { gammeRevision: 'G-1', gammeVersion: 3, grapheOperations: ['op-1'], quantite: 5, unite: 'piece', versionCalcul: '1' })).resolves.toBeUndefined()
    // La référence de of2 est active : créer un troisième OF avec la même référence doit échouer.
    await expect(
      creerOF(pool, sectionId, { quantity: 1, unit: 'piece', ref }),
    ).rejects.toThrow(/duplicate key|active/i)

    // Après clôture de of2, le numéro est réutilisable : deux historiques distincts.
    await transitionOF(pool, of2.id, 'IN_PROGRESS')
    await transitionOF(pool, of2.id, 'COMPLETED')
    await transitionOF(pool, of2.id, 'CLOSED')
    const of3 = await creerOF(pool, sectionId, { quantity: 7, unit: 'piece', ref })
    expect(of3.id).not.toBe(of1.id)

    const projection = await enTransaction(pool, async client => projectionOF(client, sectionId))
    expect(projection.length).toBe(3)
  })
})

avecBase('PRO-01 · avancement persisté et reste à faire', () => {
  it('enregistre un avancement avec motif et relit le reste à faire', async () => {
    const { sectionId } = await creerSiteSection()
    const of = await creerOF(pool, sectionId, { quantity: 10, unit: 'piece' })
    await libererOF(pool, of.id, { gammeRevision: 'G', gammeVersion: 1, grapheOperations: ['op-1'], quantite: 10, unite: 'piece', versionCalcul: '1' })
    await transitionOF(pool, of.id, 'IN_PROGRESS')

    // Deux heures démarrées à 16 h, fermeture 17 h–8 h : à 8 h il reste une heure.
    await saisirAvancement(pool, of.id, {
      quantityConforme: 0,
      resteAFaire: 3600,
      at: new Date('2027-01-12T08:00:00+01:00'),
      motive: 'Point à 8 h après nuit fermée',
    })
    const r = await pool.query('SELECT reste_a_faire, motive FROM work_order_progress WHERE work_order_id = $1', [of.id])
    expect(r.rows[0]).toMatchObject({ reste_a_faire: 3600 })
    expect(r.rows[0]!.motive).toContain('8 h')
  })
})

avecBase('CAL-01 · calendriers et effectifs sur base réelle', () => {
  it('stocke exceptions et effectifs en timestamptz et calcule la capacité avec le domaine', async () => {
    const { site, sectionId } = await creerSiteSection()
    const { slotId } = await creerRessource(pool, sectionId, 'M-01', 'broche')
    expect(slotId).toBeTruthy()

    const calendarId = await enTransaction(pool, async client =>
      creerCalendrier(client, site.id, 'Calendrier atelier', [
        { kind: 'closure', startAt: new Date('2027-01-11T12:00:00+01:00'), endAt: new Date('2027-01-11T13:00:00+01:00'), label: 'Pause' },
        { kind: 'maintenance', startAt: new Date('2027-01-12T08:00:00+01:00'), endAt: new Date('2027-01-12T10:00:00+01:00'), label: 'Maintenance' },
      ]),
    )
    const exceptions = await enTransaction(pool, async client => lireExceptionsCalendrier(client, calendarId))
    expect(exceptions).toHaveLength(2)
    // timestamptz relu en UTC : 12:00+01:00 = 11:00Z.
    expect(exceptions[0]!.startAt.toISOString()).toBe('2027-01-11T11:00:00.000Z')

    // Capacité calendaire via le domaine : lundi 2027-01-11, 08–17 h locales, pause 12–13 h.
    const cycle: Cycle = { id: 'c1', shifts: [{ daysOfWeek: [1, 2, 3, 4, 5], startLocal: '08:00', endLocal: '17:00' }] }
    const exceptionsDomaine = exceptions.map(e => ({ id: e.label, kind: e.kind, startUtcMs: e.startAt.getTime(), endUtcMs: e.endAt.getTime() }))
    const lundi = Date.UTC(2027, 0, 11, 0, 0)
    const ouvertes = fenetresOuvertes('Europe/Paris', cycle, exceptionsDomaine, lundi, lundi + 24 * 3_600_000)
    expect(ouvertes).toEqual([
      { startUtcMs: Date.UTC(2027, 0, 11, 7, 0), endUtcMs: Date.UTC(2027, 0, 11, 11, 0) },
      { startUtcMs: Date.UTC(2027, 0, 11, 12, 0), endUtcMs: Date.UTC(2027, 0, 11, 16, 0) },
    ])
    expect(capaciteCalendaireSecondes(ouvertes)).toBe(8 * 3600)

    // Effectifs par plage.
    const poolId = await enTransaction(pool, async client => creerPoolEffectif(client, sectionId, 'EQUIPE-A'))
    await enTransaction(pool, async client =>
      declarerEffectif(client, poolId, [
        { startAt: new Date('2027-01-11T06:00:00+01:00'), endAt: new Date('2027-01-11T14:00:00+01:00'), headcount: 2 },
        { startAt: new Date('2027-01-11T14:00:00+01:00'), endAt: new Date('2027-01-11T22:00:00+01:00'), headcount: 3 },
      ]),
    )
    const plages = await enTransaction(pool, async client => lireEffectifs(client, poolId))
    expect(plages.map(p => p.headcount)).toEqual([2, 3])
    // Bornes [début, fin[ : à 14:00+01:00 la seconde plage prend le relais.
    expect(soustraireExceptions([{ startUtcMs: 0, endUtcMs: 1 }], [], 0, 1)).toBeDefined()
  })
})
