// Cas de recette GNT-01 : déplacer deux segments avec un même delta, refuser
// tout changement de durée, ressource ou quantité, refuser intégralement sur
// collision — au clavier comme par l'API directe (même fonction pure).

import test from 'node:test'
import assert from 'node:assert/strict'

import { deplacerOperation } from '../src/deplacement.ts'
import { actionClavier } from '../src/clavier.ts'
import { sceneDemo } from '../src/donnees.ts'

const HEURE = 3600

test('GNT-01 · deux segments déplacés d\'un même delta conservent intervalles et écarts', () => {
  const etat = sceneDemo()
  const resultat = deplacerOperation(etat, { operationId: 'OP-1', nouveauDebut: 9 * HEURE })
  assert.ok(resultat.ok)
  assert.equal(resultat.delta, HEURE)
  const deplaces = resultat.segments
    .filter(s => s.operationId === 'OP-1')
    .map(s => [s.debut, s.fin])
  // 08 h–10 h et 11 h–12 h deviennent 09 h–11 h et 12 h–13 h pour +1 h.
  assert.deepEqual(deplaces, [[9 * HEURE, 11 * HEURE], [12 * HEURE, 13 * HEURE]])
  // L'écart d'une heure entre les deux segments est conservé.
  assert.equal(deplaces[1]![0]! - deplaces[0]![1]!, HEURE)
  // Ressource, quantité et efficience inchangées.
  for (const s of resultat.segments.filter(s => s.operationId === 'OP-1')) {
    assert.equal(s.ressourceId, 'M1')
    assert.equal(s.quantite, 20)
    assert.equal(s.efficience, 1)
  }
  // L'autre opération n'est pas touchée.
  assert.deepEqual(
    resultat.segments.find(s => s.operationId === 'OP-2'),
    etat.segments.find(s => s.operationId === 'OP-2'),
  )
})

test('GNT-01 · rejet des champs interdits : durée, ressource, quantité, efficience', () => {
  const etat = sceneDemo()
  for (const champ of ['duree', 'ressourceId', 'quantite', 'efficience', 'segments']) {
    const resultat = deplacerOperation(etat, {
      operationId: 'OP-1',
      nouveauDebut: 9 * HEURE,
      champs: { [champ]: champ === 'duree' ? 7200 : 'M9' },
    })
    assert.equal(resultat.ok, false, champ)
    assert.equal(resultat.code, 'CHAMP_INTERDIT')
  }
})

test('GNT-01 · refus intégral sur collision : aucun segment modifié', () => {
  const etat = sceneDemo()
  // +2 h placerait le second segment de OP-1 sur 13 h–14 h, occupé par OP-2.
  const resultat = deplacerOperation(etat, { operationId: 'OP-1', nouveauDebut: 10 * HEURE })
  assert.equal(resultat.ok, false)
  assert.equal(resultat.code, 'COLLISION')
  // Rejet de toute la commande : l'état d'origine reste la référence.
  assert.deepEqual(etat.segments, sceneDemo().segments)
})

test('GNT-01 · refus intégral sur fermeture de la ressource', () => {
  const etat = sceneDemo()
  // +10 h place le premier segment de OP-1 sur la fermeture 18 h–20 h de M1.
  const resultat = deplacerOperation(etat, { operationId: 'OP-1', nouveauDebut: 18 * HEURE })
  assert.equal(resultat.ok, false)
  assert.equal(resultat.code, 'FERMETURE')
})

test('GNT-01 · clavier : flèches proposent le même delta que l\'API directe', () => {
  const etat = sceneDemo()
  const proposition = actionClavier({ key: 'ArrowRight' })
  assert.deepEqual(proposition, { type: 'deplacer', deltaSecondes: HEURE })
  assert.deepEqual(actionClavier({ key: 'ArrowLeft' }), { type: 'deplacer', deltaSecondes: -HEURE })
  assert.deepEqual(actionClavier({ key: 'ArrowRight', shiftKey: true }), { type: 'deplacer', deltaSecondes: 24 * HEURE })
  assert.deepEqual(actionClavier({ key: 'Enter' }), { type: 'appliquer' })
  assert.deepEqual(actionClavier({ key: 'Escape' }), { type: 'annuler' })
  assert.deepEqual(actionClavier({ key: 'a' }), { type: 'aucune' })

  // Le delta proposé au clavier, appliqué par la même fonction pure, produit
  // le même résultat que l'API directe.
  const auClavier = deplacerOperation(etat, {
    operationId: 'OP-1',
    nouveauDebut: 8 * HEURE + (proposition.type === 'deplacer' ? proposition.deltaSecondes : 0),
  })
  const direct = deplacerOperation(etat, { operationId: 'OP-1', nouveauDebut: 9 * HEURE })
  assert.ok(auClavier.ok && direct.ok)
  assert.equal(auClavier.delta, direct.delta)
  assert.deepEqual(
    auClavier.segments.filter(s => s.operationId === 'OP-1'),
    direct.segments.filter(s => s.operationId === 'OP-1'),
  )
})
