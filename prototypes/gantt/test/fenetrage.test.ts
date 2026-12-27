// Virtualisation : fenêtre glissante sur l'index par ressource, sans parcourir
// les 5 000 segments un par un hors de la fenêtre.

import test from 'node:test'
import assert from 'node:assert/strict'

import { indexerParRessource, visiblesDans, decrireRendu } from '../src/fenetrage.ts'
import { genererSegments } from '../src/donnees.ts'

test('fenêtrage · ne retient que les segments visibles, ressource par ressource', () => {
  const segments = genererSegments(5000, 200, 30 * 24 * 3600, 42)
  const index = indexerParRessource(segments)
  const fenetre = { debut: 8 * 3600, fin: 16 * 3600 }
  let total = 0
  for (const [ressourceId, groupe] of index) {
    const visibles = visiblesDans(groupe, fenetre)
    assert.ok(visibles.length < segments.length)
    for (const s of visibles) {
      assert.equal(s.ressourceId, ressourceId)
      assert.ok(s.fin > fenetre.debut && s.debut < fenetre.fin)
    }
    total += visibles.length
  }
  assert.ok(total > 0 && total < 5000)
})

test('fenêtrage · la liste de rendu porte position et largeur pour chaque segment visible', () => {
  const segments = genererSegments(5000, 200, 30 * 24 * 3600, 42)
  const index = indexerParRessource(segments)
  const fenetre = { debut: 8 * 3600, fin: 16 * 3600 }
  const groupe = index.get('R007') ?? []
  const visibles = visiblesDans(groupe, fenetre)
  const rendu = decrireRendu(visibles, fenetre, 0.1)
  assert.equal(rendu.length, visibles.length)
  for (const r of rendu) {
    assert.ok(r.x >= 0)
    assert.ok(r.largeur > 0)
  }
})

test('générateur · déterministe et conforme aux bornes du scénario', () => {
  const a = genererSegments(5000, 200, 30 * 24 * 3600, 42)
  const b = genererSegments(5000, 200, 30 * 24 * 3600, 42)
  assert.deepEqual(a, b)
  assert.equal(a.length, 5000)
  for (const s of a) {
    assert.ok(s.fin > s.debut)
    assert.ok(s.debut >= 0 && s.fin <= 30 * 24 * 3600)
  }
})
