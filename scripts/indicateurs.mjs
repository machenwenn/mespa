// Indicateurs de référence d'un jeu généré (MES-007, GEN-01).
// Calculs purs sur le jeu seul : charge, capacité ouverte, urgences, changements de série.

export function indicateursReference(jeu) {
  if (jeu.schema !== 'mespa-fixture-v2') throw new Error('schéma v2 attendu')

  const chargeTotale = jeu.operations.reduce((somme, op) => {
    const of = jeu.workOrders.find(o => o.id === op.orderId)
    return somme + op.setupSeconds + (of?.quantity ?? 0) * op.runSecondsPerUnit
  }, 0)

  const capaciteOuverte = jeu.calendars.reduce((somme, cal) => {
    const brut = cal.windows.reduce((s, w) => s + (w.end - w.start), 0)
    const pannes = cal.exceptions.reduce((s, e) => s + (e.end - e.start), 0)
    return somme + Math.max(0, brut - pannes)
  }, 0)

  const urgents = jeu.workOrders.filter(o => o.urgent).length
  const familles = new Set(jeu.operations.map(op => op.setupKey))
  const sansPredecesseur = jeu.operations.filter(op => !op.predecessorId).length

  return {
    profil: jeu.profil,
    seed: jeu.seed,
    operations: jeu.operations.length,
    workOrders: jeu.workOrders.length,
    chargeTotaleSecondes: chargeTotale,
    capaciteOuverteSecondes: capaciteOuverte,
    tauxCharge: capaciteOuverte > 0 ? chargeTotale / capaciteOuverte : null,
    urgences: urgents,
    famillesSerie: familles.size,
    operationsSansPredecesseur: sansPredecesseur,
    pannes: jeu.calendars.reduce((s, c) => s + c.exceptions.length, 0),
  }
}
