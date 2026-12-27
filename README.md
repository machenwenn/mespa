# MESPA

MESPA est un projet de logiciel de pilotage de production (MES). Le premier jalon aide un ordonnanceur à construire, comparer et engager des plannings à capacité finie sur une section d’atelier. Le solveur d’optimisation APS fait partie du premier jalon.

**État du dépôt — jalon pilote complet : MES-001 à MES-017 livrés.** Le socle technique, le domaine métier, la persistance PostgreSQL, le worker persistant, l'engagement transactionnel de simulations, l'API REST `/api/v1`, le flux SSE, la page Gantt, les indicateurs de comparaison, la restauration, les outils de mesure de performance et le protocole de pilote sont en place. Prochaine étape : l'exercice du pilote en parallèle sur site et la décision humaine d'utilisation réelle (docs/exploitation/pilote-protocole.md).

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

3. Consulter le [plan de développement](docs/plan.md). Les tâches MES-001 à MES-017 sont livrées (voir [registre des décisions](docs/decisions/README.md), ADR 0020 à 0030). Prochaine étape : l'exercice du pilote en parallèle sur site selon [le protocole PIL-01](docs/exploitation/pilote-protocole.md).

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
