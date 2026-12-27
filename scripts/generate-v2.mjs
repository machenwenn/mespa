// Générateur enrichi MES-007 : jeu versionné au schéma v2, profils « normal » et « saturé ».
// Données synthétiques uniquement ; aucune télémétrie. Graine entière non signée.

import { pathToFileURL } from 'node:url'

import { generate } from './generate.mjs'
import { empreinteJeu } from './empreinte.mjs'

export const PROFILS = ['normal', 'sature']
export const SCHEMA_V2 = 'mespa-fixture-v2'

/**
 * Génère un jeu enrichi : sections, ressources à slot, calendriers avec exceptions
 * (pannes selon profil), effectifs par plage, OF avec échéance et urgence, opérations
 * avec éligibilité, changements de série (setupKey) et besoins humains par phase.
 */
export function generateV2(seed = 42, count = 1000, profil = 'normal') {
  if (!PROFILS.includes(profil)) throw new RangeError(`profil attendu : ${PROFILS.join(' | ')}`)
  const base = generate(seed, count)

  const sature = profil === 'sature'
  const day = 86400
  const hour = 3600
  const sectionId = 'section-atelier-1'
  const siteId = 'site-1'
  const calendarId = 'cal-atelier-1'
  const poolId = 'equipe-a'
  const slotId = 'slot-principal'

  // Calendrier : deux quarts 6 h–14 h et 14 h–22 h du lundi au vendredi, avec
  // pannes (exceptions de maintenance) plus fréquentes en profil saturé.
  const windows = []
  const exceptions = []
  for (let d = 0; d < 30; d++) {
    if (d % 7 >= 5) continue
    for (const h of [6, 14]) {
      windows.push({ start: d * day + h * hour, end: d * day + (h + 8) * hour })
    }
    if ((sature ? d % 3 === 0 : d % 7 === 2) && d < 28) {
      const start = d * day + (8 + (d % 5)) * hour
      exceptions.push({ id: `panne-${d}`, kind: 'maintenance', start, end: start + (sature ? 4 : 2) * hour, label: `Panne M-${d % 4}` })
    }
  }

  const resources = base.machines.map(m => ({
    id: m.id, code: m.id, sectionId, slotId: `${slotId}-${m.id}`,
    maintenance: m.maintenance,
  }))

  const workforcePools = [{
    id: poolId,
    sectionId,
    windows: windows.map(w => ({ ...w, headcount: sature ? 2 : 3 + (w.start / day) % 2 })),
  }]

  const workOrders = base.orders.map(o => ({
    id: o.id,
    sectionId,
    externalRef: { source: 'ERP-FICTIF', number: o.id, observedAt: base.origin },
    quantity: o.quantity,
    unit: 'piece',
    dueOffsetSeconds: o.due,
    urgent: o.urgent || (sature && o.family === 0),
    urgentMotive: o.urgent || (sature && o.family === 0) ? 'Commande prioritaire client' : undefined,
    createdOffsetSeconds: Math.max(0, o.due - 20 * day),
  }))

  const operations = base.operations.map(op => ({
    id: op.id,
    orderId: op.orderId,
    predecessorId: op.predecessorId ?? undefined,
    slotIds: op.machineIds.map(id => `${slotId}-${id}`),
    poolId,
    setupKey: `famille-${base.orders.find(o => o.id === op.orderId)?.family ?? 0}`,
    setupSeconds: op.setupSeconds,
    runSecondsPerUnit: op.runSecondsPerUnit,
    quantityReference: 10,
    efficiencyPercent: op.efficiencyPercent,
    interruptible: op.interruptible,
    workforceSetup: op.setupStaff,
    workforceRun: op.runStaff,
    earliestOffsetSeconds: 0,
  }))

  return {
    schema: SCHEMA_V2,
    profil,
    seed,
    origin: base.origin,
    timeZone: base.timeZone,
    horizonSeconds: base.horizon,
    site: { id: siteId },
    sections: [{ id: sectionId, code: 'ATELIER-1' }],
    calendars: [{ id: calendarId, sectionId, windows, exceptions }],
    resources,
    workforcePools,
    workOrders,
    operations,
  }
}

/** Manifeste d'un jeu : empreinte canonique pour le versionner (GEN-01). */
export function manifesteJeu(jeu) {
  return {
    schema: jeu.schema,
    profil: jeu.profil,
    seed: jeu.seed,
    operations: jeu.operations.length,
    workOrders: jeu.workOrders.length,
    sha256: empreinteJeu(jeu),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [seed = '42', count = '1000', profil = 'normal'] = process.argv.slice(2)
  process.stdout.write(JSON.stringify(generateV2(Number(seed), Number(count), profil)) + '\n')
}
