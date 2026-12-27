# MESPA

MESPA est un projet de logiciel de pilotage de production (MES). Le premier jalon aide un ordonnanceur à construire, comparer et engager des plannings à capacité finie sur une section d’atelier. Le solveur d’optimisation APS fait partie du premier jalon.

**État du dépôt — cadrage v0.2, socle MES-001 en place, prototypes MES-002 et MES-003 livrés.** Ce dépôt fournit les règles métier, les décisions techniques, un plan de développement, des exemples vérifiables, un socle technique exécutable (workspace pnpm, `apps/web`, `apps/worker`, `infra`, CI), un prototype de solveur APS dans `solver/prototype` (voir [ADR 0006](docs/decisions/0006-solveur.md)) et un prototype Gantt dans `prototypes/gantt` (voir [ADR 0013](docs/decisions/0013-gantt.md)). La base de production complète et l'intégration du solveur au worker restent à développer.

## Démarrer en cinq minutes

1. Lire [AGENTS.md](AGENTS.md) et le [périmètre du pilote](docs/produit.md).
2. Avec Node.js 24 (≥ 22 accepté), installer les dépendances depuis la racine : `pnpm install --frozen-lockfile`. Les contrôles de cadrage restent exécutables sans aucune installation :

```sh
node scripts/check.mjs
node --test scripts/recette.test.mjs
node scripts/generate.mjs 42 1000 > /tmp/mespa-1000.json
```

## Commandes de développement

| Commande | Effet |
|---|---|
| `pnpm install --frozen-lockfile` | Installation reproductible depuis le lockfile pnpm |
| `pnpm lint` | ESLint (config plate racine) sur tout le dépôt |
| `pnpm typecheck` | TypeScript strict de chaque paquet (`pnpm -r typecheck`) |
| `pnpm test` | Tests unitaires Vitest de `apps/*` puis recette `node --test` |
| `pnpm build` | Build de `apps/web` (Next.js) et de `apps/worker` (tsc) |
| `pnpm dev` | Démarre web et worker en mode développement |
| `pnpm --filter @mespa/web start` | Sert la page minimale et `GET /api/health` |
| `pnpm --filter @mespa/worker start` | Démarre le worker (sonde PostgreSQL et battement) |
| `docker compose -f infra/docker-compose.yml up -d` | PostgreSQL local (voir [infra/docker-compose.yml](infra/docker-compose.yml)) |
| `pnpm db:migrate` / `pnpm db:rollback` / `pnpm db:status` | Migrations réversibles de `infra/migrations` via `scripts/migrate.mjs` |
| `cd solver/prototype && .venv/Scripts/python -m unittest discover -s tests` | Tests du prototype de solveur MES-002 (OPT-01, HUM-01) |

La configuration locale se déclare dans `infra/.env` à partir de [infra/.env.example](infra/.env.example) (valeurs fictives uniquement). Télémétrie désactivée par `NEXT_TELEMETRY_DISABLED=1`.

3. Prendre une tâche disponible dans le [plan de développement](docs/plan.md). Point de départ restant : MES-004 (contrat commun). Les prototypes de MES-002 (solveur, [`solver/prototype`](solver/prototype/README.md)) et MES-003 (Gantt, [prototypes/gantt](prototypes/gantt/README.md)) sont livrés.

## Guide de lecture

| Question | Référence |
|---|---|
| Que doit pouvoir faire l’ordonnanceur ? | [Produit et parcours](docs/produit.md) |
| Comment calculer la charge et la capacité ? | [OF, gammes et ressources](docs/specs/metier.md) |
| Que doit optimiser le solveur ? | [Spécification APS](docs/specs/aps.md) |
| Que se passe-t-il après un déplacement ou une application partielle ? | [Gantt, versions et transactions](docs/specs/planning.md) |
| Comment interfacer web, calcul et stockage ? | [Architecture](docs/architecture.md) · [API et SSE](docs/specs/api.md) |
| Quels choix sont actés ou proposés ? | [Registre des décisions](docs/decisions/README.md) |
| Comment accepter une livraison ? | [Recette](docs/recette/README.md) · [Exploitation](docs/exploitation.md) |
| Quelles leçons tirer d’OpenMES ? | [Revue des sources publiques](docs/references/openmes.md) |

## Première démonstration attendue

Charger un poste de travail avec trois machines et deux opérateurs disponibles. Comparer deux scénarios, comprendre pourquoi une opération attend, déplacer une opération dans le temps puis la verrouiller. Constater le refus du scénario périmé. Recalculer, engager une sélection compatible et retrouver la version antérieure. Vérifier la notification dans une seconde session.

Les exemples utilisent exclusivement des données fictives. Ne jamais déposer de secrets, de sauvegardes, d’identifiants clients ou d’extraits d’usine. Aucune licence de redistribution du projet n’est accordée dans ce cadrage.
