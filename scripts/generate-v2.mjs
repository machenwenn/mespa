// Générateur enrichi MES-007 : jeu versionné au schéma v2, profils « normal » et « saturé ».
// Données synthétiques uniquement ; aucune télémétrie. Graine entière non signée.

import { pathToFileURL } from 'node:url'

import { generateAtelierManifest } from './atelier-manifest.mjs'
import { empreinteJeu } from './empreinte.mjs'
import { generate } from './generate.mjs'
import { generateLoadableProfile } from './generate-loadable.mjs'

export const PROFILS = ['normal', 'sature']
export const PROFILS_CHARGE = ['ATELIER', 'CALCUL', 'VUE', 'VOLUME']
export const SCHEMA_V2 = 'mespa-fixture-v2'

function horizonOrThrow(value) {
  if (value !== undefined && ![30, 90].includes(value)) {
    throw new RangeError('horizon attendu : 30 ou 90 jours')
  }
  return value ?? 30
}

function baseForProfile(seed, count, options) {
  const profile = options.profile ?? 'PERSONNALISE'
  const horizonDays = horizonOrThrow(options.horizonDays)
  if (profile === 'VUE') {
    if (count !== 5000) throw new RangeError('VUE attend exactement 5 000 opérations')
    const full = generate(seed, 20000)
    return {
      ...full,
      horizon: horizonDays * 86400,
      orders: full.orders.slice(0, 1250),
      operations: full.operations.slice(0, 5000),
    }
  }
  if (profile === 'VOLUME' && count !== 20000) {
    throw new RangeError('VOLUME attend exactement 20 000 opérations')
  }
  if (profile === 'CALCUL' && count !== 1000) {
    throw new RangeError('CALCUL attend exactement 1 000 opérations')
  }
  return { ...generate(seed, count), horizon: horizonDays * 86400 }
}

/**
 * Génère un jeu enrichi : sections, ressources à slot, calendriers avec exceptions
 * (pannes selon profil), effectifs par plage, OF avec échéance et urgence, opérations
 * avec éligibilité, changements de série (setupKey) et besoins humains par phase.
 */
export function generateV2(seed = 42, count = 1000, profil = 'normal', options = {}) {
  if (!PROFILS.includes(profil)) throw new RangeError(`profil attendu : ${PROFILS.join(' | ')}`)
  const base = baseForProfile(seed, count, options)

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
  for (let d = 0; d < base.horizon / day; d++) {
    if (d % 7 >= 5) continue
    for (const h of [6, 14]) {
      windows.push({ start: d * day + h * hour, end: d * day + (h + 8) * hour })
    }
    if ((sature ? d % 3 === 0 : d % 7 === 2) && d < base.horizon / day - 2) {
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

  const orderById = new Map(base.orders.map(order => [order.id, order]))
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
    setupKey: `famille-${orderById.get(op.orderId)?.family ?? 0}`,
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

export function generatePerformanceProfile(profile, variant = 'normal', seed = 42, options = {}) {
  if (!PROFILS_CHARGE.includes(profile)) throw new RangeError(`profil de charge attendu : ${PROFILS_CHARGE.join(' | ')}`)
  if (!PROFILS.includes(variant)) throw new RangeError(`variante attendue : ${PROFILS.join(' | ')}`)
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) throw new RangeError('graine entière non signée attendue')
  const horizonDays = horizonOrThrow(options.horizonDays)
  if (profile === 'ATELIER' && horizonDays !== 30) throw new RangeError('ATELIER est défini sur 30 jours')
  if (profile === 'VUE' && horizonDays !== 30) throw new RangeError('VUE est défini sur 30 jours')
  const data = profile === 'ATELIER'
    ? generateAtelierManifest(seed, variant)
    : generateLoadableProfile(profile, variant, seed, { horizonDays })
  const workOrders = data.workOrders.length
  const operations = profile === 'ATELIER' ? data.cardinalities.operations : data.operations.length
  const resources = profile === 'ATELIER' ? data.machines.length : data.resources.length
  const cardinalities = { workOrders, operations, resources }
  if (profile === 'VUE') cardinalities.segments = operations
  return {
    schema: 'mespa-performance-profile-v1',
    profile,
    variant,
    seed,
    horizonDays,
    generatorVersion: data.generatorVersion ?? '1.0.0',
    cardinalities,
    data,
    sha256: empreinteJeu(data),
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

function option(args, name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const profile = option(args, '--profile', undefined)
  if (profile !== undefined) {
    const result = generatePerformanceProfile(
      profile.toUpperCase(),
      option(args, '--variant', 'normal'),
      Number(option(args, '--seed', '42')),
      { horizonDays: Number(option(args, '--horizon-days', '30')) },
    )
    process.stdout.write(JSON.stringify(result) + '\n')
  } else {
    const [seed = '42', count = '1000', profil = 'normal'] = args
    process.stdout.write(JSON.stringify(generateV2(Number(seed), Number(count), profil)) + '\n')
  }
}
