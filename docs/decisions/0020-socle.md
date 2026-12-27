# 0020 · Socle de développement (MES-001)

- **Date** : 2026-12-27
- **Statut** : Acté
- **Lié à** : [plan](../plan.md) MES-001, ADR 0002, 0003, 0004, 0012, 0016

## Problème observable

MESPA a besoin d'une racine technique exécutable avant toute mission fonctionnelle : installation reproductible, typage strict, application web minimale, worker démarrable, PostgreSQL local et migrations réversibles, le tout vérifié par une CI.

## Options évaluées

| Option | Avantages | Inconvénients | Verdict |
|---|---|---|---|
| pnpm workspaces + lockfile verrouillé | Installation reproductible, frontières de dépendances contrôlées (ADR 0003) | Nécessite corepack | Retenu |
| npm workspaces / yarn | Aucun outil supplémentaire | Frontières moins strictes, lockfile moins fiable | Rejeté |
| Next.js pour `apps/web` | Monolithe modulaire conforme à l'architecture, App Router | Poids de l'installation | Retenu (ADR 0002) |
| Serveur HTTP nu pour `apps/web` | Léger | Non conforme à l'architecture de référence | Rejeté |
| Migrations SQL nues + runner Node (`scripts/migrate.mjs`) | Réversibilité explicite et relISIBLE, aucune dépendance ORM | Pas de génération automatique | Retenu pour le socle |
| Drizzle dès MES-001 | Génération typée | Coût d'apprentissage avant le premier schéma métier | Reporté, ADR 0004 reste proposé |
| Vitest pour les tests unitaires | TypeScript natif, rapide | Dépendance supplémentaire | Retenu |
| `node --test` seul | Zéro dépendance | Pas de support TS natif | Retenu pour les contrôles de cadrage existants uniquement |

## Décision

Workspace pnpm verrouillé (`pnpm-workspace.yaml`, `packageManager` épinglé), TypeScript strict (`tsconfig.base.json`), ESLint 9 en config plate, `apps/web` en Next.js 16 avec une page minimale en français et `GET /api/health`, `apps/worker` en Node + `pg` avec boucle de battement et arrêt propre, `infra/docker-compose.yml` épinglé par digest pour PostgreSQL 17, migrations SQL réversibles `up`/`down` dans `infra/migrations` pilotées par `scripts/migrate.mjs`, et une CI GitHub Actions (actions épinglées par SHA) couvrant lint, types, tests, build, migrations sur PostgreSQL réel et validation Compose. Télémétrie désactivée (`NEXT_TELEMETRY_DISABLED=1`).

## Conséquences

- Toute nouvelle dépendance passe par le lockfile ; `pnpm install --frozen-lockfile` est la seule installation supportée en CI.
- Le worker écrit dans `worker_heartbeat` si la migration 0001 est appliquée, sinon il reste vivant et le signale.
- Le moteur de solveur et le composant Gantt restent ouverts (MES-002, MES-003) ; aucune décision n'est prise ici.

## Compatibilité

Node.js ≥ 22 (CI sur 24), pnpm 12, PostgreSQL 17. Aucun changement de contrat existant ; les contrôles de cadrage (`scripts/check.mjs`, `scripts/recette.test.mjs`) sont conservés et toujours exécutés.

## Retour arrière

Supprimer la branche `feat/MES-001-socle` ; aucune migration de production n'existe à ce stade. `node scripts/migrate.mjs down` annule la migration 0001 en développement.

## Preuves mesurées

- `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` : tous au vert depuis un arbre vierge (voir compte rendu de MES-001).
- `node scripts/migrate.mjs up` puis `down` exécutés avec succès sur PostgreSQL 17 réel ; `status` reflète l'état ; `up` est idempotent.
- Worker exécuté en mode unique contre PostgreSQL réel : sonde ok, battement inséré dans `worker_heartbeat`, arrêt propre.
- `next build` produit `/` (statique) et `/api/health` (dynamique) ; `curl /api/health` renvoie `{"status":"ok",...}`.

## Condition de révision

Rouvrir si le choix de Next.js, de pnpm ou des migrations SQL nues bloque une mission ultérieure (MES-004 et au-delà), ou si la CI dépasse 20 minutes.
