# MESPA

MESPA est un projet de logiciel de pilotage de production (MES). Le premier jalon aide un ordonnanceur à construire, comparer et engager des plannings à capacité finie sur une section d’atelier. Le solveur d’optimisation APS fait partie du premier jalon.

**État du dépôt — composants du lot 1 fusionnés, intégration industrielle en cours de préparation.** Les contributions MES-001 à MES-017 couvrent le socle, le domaine, la persistance, CP-SAT, les routes web et les premières vues. La chaîne complète depuis les opérations de gamme jusqu’au planning engagé reste à démontrer. Le pilote sur site n’est pas validé.

## Démarrer le lot 2

- [Plan de développement et dépendances](docs/plan.md) · [Consignes de lancement des agents](docs/missions/README.md)
- Deux missions disponibles dès le départ, [MES-018 · Gammes et opérations réelles](docs/missions/MES-018.md) et [MES-019 · Charge et reste à faire](docs/missions/MES-019.md).
- [Recette commune](docs/recette/lot-2.md) · [Modèle de preuve](docs/recette/preuve.md) · [Décision d’intégration](docs/decisions/0031-integration.md)

La projection web contient encore des opérations de substitution. Le calcul du worker et son modèle de capacités doivent être raccordés aux contraintes originales. Les écrans, la concurrence intersessions et les performances de bout en bout sont à éprouver sur données synthétiques avant toute utilisation pour prendre des décisions d’atelier.

## Vérifier le dépôt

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
| `pnpm test` | Compilation des paquets partagés, suites du workspace et cas Node |
| `pnpm build` | Build de `apps/web` (Next.js) et de `apps/worker` (tsc) |
| `pnpm dev` | Démarre web et worker en mode développement |
| `pnpm --filter @mespa/web start` | Sert la page minimale et `GET /api/health` |
| `pnpm --filter @mespa/worker start` | Démarre le worker, sa sonde et le traitement des jobs de simulation |
| `docker compose -f infra/docker-compose.yml up -d` | PostgreSQL local (voir [infra/docker-compose.yml](infra/docker-compose.yml)) |
| `pnpm db:migrate` / `pnpm db:rollback` / `pnpm db:status` | Migrations réversibles de `infra/migrations` via `scripts/migrate.mjs` |
| `cd solver/prototype && .venv/Scripts/python -m unittest discover -s tests` | Tests du solveur (OPT-01, HUM-01, OPT-04 et vérifications indépendantes) |
| `node --test scripts/opt-04.test.mjs` | Parcours photographie métier → worker → CP-SAT → segments, après build et avec `MESPA_PYTHON` |

La configuration locale se déclare dans `infra/.env` à partir de [infra/.env.example](infra/.env.example) (valeurs fictives uniquement). Télémétrie désactivée par `NEXT_TELEMETRY_DISABLED=1`.

Pour les essais d’intégration, suivre [la préparation des contrôles](AGENTS.md). Les mesures et le protocole de pilote constituent des outils de travail. [MES-031](docs/missions/MES-031.md) prépare la revue humaine préalable au pilote.

## Guide de lecture

| Question | Référence |
|---|---|
| Que doit pouvoir faire l’ordonnanceur ? | [Produit et parcours](docs/produit.md) |
| Comment calculer la charge et la capacité ? | [OF, gammes et ressources](docs/specs/metier.md) |
| Que doit optimiser le solveur ? | [Spécification APS](docs/specs/aps.md) |
| Que se passe-t-il après un déplacement ou une application partielle ? | [Gantt, versions et transactions](docs/specs/planning.md) |
| Comment interfacer web, calcul et stockage ? | [Architecture](docs/architecture.md) · [API et SSE](docs/specs/api.md) |
| Quels choix sont actés ou proposés ? | [Registre des décisions](docs/decisions/README.md) |
| Comment accepter une livraison ? | [Recette](docs/recette/README.md) · [Preuve OPT-04](docs/recette/MES-021-preuve.md) · [Exploitation](docs/exploitation.md) |
| Quelles leçons tirer d’OpenMES ? | [Revue des sources publiques](docs/references/openmes.md) |

## Première démonstration attendue

Charger un poste de travail avec trois machines et deux opérateurs disponibles. Comparer deux scénarios, comprendre pourquoi une opération attend, déplacer une opération dans le temps puis la verrouiller. Constater le refus du scénario périmé. Recalculer, engager une sélection compatible et retrouver la version antérieure. Vérifier la notification dans une seconde session.

Les exemples utilisent exclusivement des données fictives. Ne jamais déposer de secrets, de sauvegardes, d’identifiants clients ou d’extraits d’usine. Aucune licence de redistribution du projet n’est accordée dans ce cadrage.
