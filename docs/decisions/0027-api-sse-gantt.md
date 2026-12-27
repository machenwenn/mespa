# ADR 0027 · API REST, flux SSE et page Gantt du pilote

- **Date** : 2027-01-11
- **Statut** : Acté
- **Tâche** : MES-014 (dépend de MES-003, MES-011)
- **Preuves** : GNT-01 (non-régression), SSE-01 sur PostgreSQL réel

## Problème observable

Le pilote exige une interface web : projection du plan engagé, déplacement
strict d'une opération, historique des versions et notifications temps réel
entre deux sessions. Les commandes métier existent dans le domaine et la
persistance (MES-011, MES-013) ; il manque la couche HTTP et la vue.

## Options évaluées

| Option | Avantages | Inconvénients | Coût |
|---|---|---|---|
| **A. Routes Next.js App Router adossées à la persistance** (retenue) | Réutilise les commandes transactionnelles existantes ; problem+json normalisé ; SSE natif | Couplage web ↔ persistance assumé pour le pilote | Moyen |
| B. Couche de service intermédiaire | Découplage maximal | Surcoût d'architecture premature pour le pilote | Élevé |
| C. Server Actions Next.js | Simple | Contrat REST exigé par la spec (docs/specs/api.md) | Faible |

## Décision

**Option A.** Routes `/api/v1` dans `apps/web` adossées directement aux
fonctions de `packages/persistence` :

- `GET /sections/{id}/plan` — projection fenêtrée avec ETag `"plan-N"` ;
- `GET /sections/{id}/events` — flux SSE lus depuis l'outbox transactionnelle,
  reprise sur `Last-Event-ID`, signal de vie, arrêt sur retrait des droits ;
- `GET /sections/{id}/versions` — historique (REQ-HIST-001) ;
- `POST /operations/{id}/move` — translation stricte avec `If-Match` et
  `Idempotency-Key` (REQ-GANTT-003).

Erreurs en `application/problem+json` (code stable, titre localisé, statut,
`correlationId`). Session par cookie signé HMAC (paquet application) ; repli
développement par en-tête `X-MESPA-User` hors production.

Page `/planning/{sectionId}` : composant serveur affichant le Gantt (une ligne
par slot), la vue de charge séparée (charge/capacité/taux par slot) et la liste
des opérations non placées.

**Résolution des paquets workspace** : les `package.json` des paquets exposent
désormais des exports conditionnels — `types` et `default` vers `src/index.ts`
(pour vitest, tsx et TypeScript), `import` vers `dist/index.js` (pour Turbopack/
Next.js qui ne résout pas les imports ESM en `.js` depuis les sources). Le script
racine `pnpm test` compile d'abord les paquets (`pnpm -r --filter './packages/**'
build`) pour garantir la présence de `dist/` sur un clone frais.

**Exécution séquentielle des tests** : `pnpm test` racine utilise
`--workspace-concurrency=1` et chaque config vitest concerné pose
`fileParallelism: false` — les tests d'intégration partagent la même base
PostgreSQL.

## Conséquences

- **Compatibilité** : additive ; aucune rupture de contrat existant.
- **Limites assumées pour le pilote** : le contexte de planification est
  construit depuis la base de façon simplifiée (une opération synthetic par OF
  libéré, fenêtre unique par slot) ; le raffinement gama/calendaire complet
  arrive avec les modules suivants. La projection solveur → slots UUID reste à
  câbler dans les routes de simulation (MES-015).
- **SSE** : la livraison peut être répétée, les consommateurs sont idempotents ;
  le marquage publié de l'outbox est effectué à la lecture.

## Retour arrière

Supprimer les routes `apps/web/app/api/v1/` et la page `apps/web/app/planning/`,
restaurer les exports simples (`"exports": { ".": "./src/index.ts" }`) dans les
`package.json` des paquets et le script `test` racine d'origine. Aucune migration.

## Condition de révision

Réviser quand le contexte de planification sera construit depuis les gammes
figées (instantanés de libération) plutôt que de façon synthetic, et quand le
scénario navigateur deux sessions sera automatisé (pilote MES-017).
