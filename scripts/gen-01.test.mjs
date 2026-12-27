// GEN-01 (MES-007) : reproductibilité, jeux versionnés et indicateurs de référence.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

import { generateV2, manifesteJeu, PROFILS } from './generate-v2.mjs'
import { empreinteJeu } from './empreinte.mjs'
import { indicateursReference } from './indicateurs.mjs'

const racine = fileURLToPath(new URL('..', import.meta.url))

test('GEN-01 · même graine, même fichier', () => {
  for (const profil of PROFILS) {
    const a = generateV2(42, 120, profil)
    const b = generateV2(42, 120, profil)
    assert.deepEqual(a, b)
    assert.equal(empreinteJeu(a), empreinteJeu(b))
    assert.notEqual(empreinteJeu(generateV2(1, 120, profil)), empreinteJeu(generateV2(2, 120, profil)))
  }
  assert.throws(() => generateV2(42, 10, 'inconnu'), RangeError)
})

test('GEN-01 · profils normal et saturé diffèrent et enrichissent le jeu', () => {
  const normal = generateV2(42, 200, 'normal')
  const sature = generateV2(42, 200, 'sature')
  assert.notEqual(empreinteJeu(normal), empreinteJeu(sature))
  assert.ok(sature.calendars[0].exceptions.length >= normal.calendars[0].exceptions.length)
  assert.ok(indicateursReference(sature).urgences >= indicateursReference(normal).urgences)
  // Enrichissements présents : références, échéances, setupKey, effectifs par phase.
  const op = normal.operations[0]
  assert.ok(op.slotIds.length >= 1 && op.setupKey && op.poolId)
  assert.ok(normal.workOrders[0].externalRef && normal.workOrders[0].dueOffsetSeconds > 0)
})

test('GEN-01 · les jeux versionnés correspondent à leur manifeste', () => {
  const dossier = join(racine, 'examples', 'jeux')
  const manifest = JSON.parse(readFileSync(join(dossier, 'manifest.json'), 'utf8'))
  assert.ok(manifest.jeux.length >= 2)
  const fichiers = readdirSync(dossier).filter(f => f.endsWith('.json') && f !== 'manifest.json')
  assert.deepEqual(fichiers.sort(), manifest.jeux.map(j => j.file).sort())
  for (const entree of manifest.jeux) {
    const jeu = JSON.parse(readFileSync(join(dossier, entree.file), 'utf8'))
    // Régénération exacte : même empreinte que le manifeste.
    const regenere = generateV2(entree.seed, entree.operations, entree.profil)
    assert.equal(empreinteJeu(regenere), entree.sha256, entree.file)
    assert.equal(empreinteJeu(jeu), entree.sha256, entree.file)
    assert.equal(manifesteJeu(jeu).sha256, entree.sha256)
  }
})

test('GEN-01 · indicateurs de référence stables et cohérents', () => {
  const jeu = generateV2(7, 150, 'normal')
  const a = indicateursReference(jeu)
  const b = indicateursReference(generateV2(7, 150, 'normal'))
  assert.deepEqual(a, b)
  assert.equal(a.operations, 150)
  assert.ok(a.chargeTotaleSecondes > 0 && a.capaciteOuverteSecondes > 0)
  assert.ok(a.tauxCharge > 0)
  assert.equal(a.operationsSansPredecesseur, a.workOrders.length) // une tête de chaîne par OF
  assert.ok(a.workOrders.length <= 150)
  assert.throws(() => indicateursReference({ schema: 'mespa-fixture-v1' }))
})
