# ADR 0028 · Comparaison, routes de simulation et restauration

- **Date** : 2027-01-11
- **Statut** : Acté
- **Tâche** : MES-015 (dépend de MES-013, MES-014)
- **Preuves** : CMP-01 (6 tests domaine), HIS-01 (non-régression), parcours complet

## Problème observable

Le parcours pilote exige de comparer des scénarios (indicateurs et écarts),
d'expliquer les décisions du solveur, de restaurer une version antérieure par
un nouvel engagement validé, et d'exposer le cycle complet de simulation via
l'API REST (créer, lire, prévisualiser, appliquer, abandonner).

## Options évaluées

| Option | Avantages | Inconvénients | Coût |
|---|---|---|---|
| **A. Indicateurs domaine purs + routes adossées à la persistance** (retenue) | Réutilise l'existant ; testable sans base ; contrats stables | Contexte de planification simplifié pour le pilote | Faible |
| B. Indicateurs calculés côté SQL | Proche des données | Logique métier dans le SQL, non testable unitairement | Moyen |
| C. Service de comparaison dédié | Découplage | Surcoût premature | Élevé |

## Décision

**Option A.**

**Indicateurs (CMP-01)** : `calculerIndicateurs` et `comparerIndicateurs` dans
`packages/domain/src/indicateurs.ts` — fonctions pures. OF incomplet si au
moins une opération sans segment ; retard mesuré entre fin planifiée et
échéance (OF sans échéance exclus) ; opération multisegment comptée une seule
fois pour les déplacements ; charge par slot et pic d'effectif par groupe ;
« non calculable » si dénominateur nul.

**Routes de simulation** (`/api/v1/simulations`) :
- `POST /` — crée brouillon + job (202, aps.simulate) ;
- `GET /{id}` — cycle, résultat, explications (aps.read) ;
- `POST /{id}/preview` — jeton lié aux versions (aps.read) ;
- `POST /{id}/apply` — engagement transactionnel (aps.apply, Idempotency-Key) ;
- `POST /{id}/discard` — abandon sans mutation (aps.discard).

**Restauration** : `POST /api/v1/versions/{id}/restore` — relit la version
cible, revalide contre les contraintes ACTUELLES (exceptions datées, verrous,
effectifs), puis crée une NOUVELLE version (source `manual`) avec audit et
outbox. L'historique n'est jamais réécrit (REQ-HIST-001).

**Comparaison** : `GET /api/v1/sections/{id}/compare?from=N&to=M` — indicateurs
des deux versions et écarts signés (planning.read).

## Conséquences

- **Compatibilité** : additive ; aucune rupture.
- **Limites** : la photographie d'entrée de simulation est fournie par
  l'appelant (payload explicite) ; le câblage automatique depuis les gammes
  figées arrive avec le module gammes. Le contexte de planification reste
  simplifié (une opération synthetic par OF libéré).

## Retour arrière

Supprimer `packages/domain/src/indicateurs.ts`, les routes
`apps/web/app/api/v1/simulations/` et `apps/web/app/api/v1/versions/`, et la
route `compare`. Aucune migration.

## Mise à jour MES-025

La restauration directe décrite initialement est dépréciée. L'[ADR 0039](0039-engagement-resultat-persiste.md) impose `POST /versions/{id}/restore-preview`, puis une confirmation de `POST /versions/{id}/restore` avec jeton, motif, `If-Match` et `Idempotency-Key`. La cible et les contraintes vivantes sont relues sous les mêmes verrous que l’engagement ; seule une nouvelle version est écrite. Une ancienne commande sans jeton produit 428 sans mutation et porte `Deprecation: true`.

## Condition de révision

Réviser quand les indicateurs devront inclure le coût des changements de série
et la fin du dernier OF (objectifs lexicographiques complets), et quand la
photographie d'entrée sera construite automatiquement depuis les référentiels.
