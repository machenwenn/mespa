# MESPA

MESPA est un projet de logiciel de pilotage de production (MES). Le premier jalon aide un ordonnanceur à construire, comparer et engager des plannings à capacité finie sur une section d’atelier. Le solveur d’optimisation APS fait partie du premier jalon.

**État du dépôt — MES-031 en recette, avis REC-02 suspendu.** Les contributions MES-001 à MES-030 couvrent le socle, le domaine, la persistance, CP-SAT, les routes web, l’engagement persisté, les parcours E2E et les outils de charge/reprise. MES-031 consolide leurs preuves sur un candidat distinct. PERF-02 reste échoué et incomplet ; la décision de démarrer PIL-01 demeure **en attente** et la production est **hors périmètre**.

## Suivre le lot 2

- [Plan de développement et dépendances](docs/plan.md) · [Consignes de lancement des agents](docs/missions/README.md)
- [MES-030 · Charge et reprise](docs/missions/MES-030.md) · [Preuve PERF-02/OPS-02](docs/recette/MES-030-preuve.md).
- [MES-031 · Recette préalable au pilote](docs/missions/MES-031.md) · [Preuve candidate](docs/recette/MES-031-preuve.md) · [Matrice REC-02](docs/recette/bilans/REC-02-traceabilite.md) · [ADR 0046](docs/decisions/0046-classification-rec-02.md).
- [Recette commune](docs/recette/lot-2.md) · [Modèle de preuve](docs/recette/preuve.md) · [Décision d’intégration](docs/decisions/0031-integration.md).
- Guides REC-02 : [ordonnanceur](docs/exploitation/rec-02-ordonnanceur.md) · [superviseur](docs/exploitation/rec-02-superviseur.md) · [exploitation](docs/exploitation/rec-02-exploitation.md).

Les parcours applicatifs utilisent les référentiels et instantanés PostgreSQL, sans données fictives de substitution. Les valeurs synthétiques sont confinées aux tests, scénarios de recette et captures expurgées. Les mesures sur matériel et personnes du site, la revue humaine et l’autorisation du pilote ne sont pas déduites des tests locaux.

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
| `pnpm --filter @mespa/web start` | Sert l’UI locale et `GET /api/health` ; `DATABASE_URL` et `MESPA_SESSION_SECRET` requis |
| `pnpm --filter @mespa/web test:browser` | Build Next puis parcours Chromium loopback sur base `*_browser` explicitement autorisée |
| `pnpm test:recovery` | Tests de récupération auditée sur base `*_recovery` explicitement autorisée |
| `pnpm test:rec02:unit` | Tests REC-02 et de traçabilité, après compilation du worker et des paquets |
| `pnpm test:rec02` | Deux journées synthétiques référence/CP-SAT, après build et avec `MESPA_PYTHON` |
| `pnpm trace:rec02` | Matrice candidate ; code 2 tant qu’un écart critique reste ouvert |
| `pnpm --filter @mespa/worker start` | Démarre le worker, sa sonde et le traitement des jobs de simulation |
| `docker compose -f infra/docker-compose.yml up -d` | PostgreSQL local (voir [infra/docker-compose.yml](infra/docker-compose.yml)) |
| `pnpm db:migrate` / `pnpm db:rollback` / `pnpm db:status` | Migrations réversibles de `infra/migrations` via `scripts/migrate.mjs` |
| `cd solver/prototype && .venv/Scripts/python -m unittest discover -s tests` | Tests du solveur (OPT-01, HUM-01, OPT-04 et vérifications indépendantes) |
| `node --test scripts/opt-04.test.mjs` | Parcours photographie métier → worker → CP-SAT → segments, après build et avec `MESPA_PYTHON` |

La configuration locale se déclare dans `infra/.env` à partir de [infra/.env.example](infra/.env.example) (valeurs fictives uniquement). Injecter un vrai `MESPA_SESSION_SECRET` hors Git ; la valeur vide de l’exemple refuse le démarrage. Télémétrie désactivée par `NEXT_TELEMETRY_DISABLED=1` ; le lanceur `apps/web/next.mjs` applique cette valeur avant `dev`, `build` et `start` lorsque la variable est absente ou vide. Les procédures d’[amorçage et de récupération](docs/exploitation.md#amorçage-et-récupération-locale--mes-026) sont documentées sans secret.

Pour les essais d’intégration, suivre [la préparation des contrôles](AGENTS.md). La [preuve MES-030](docs/recette/MES-030-preuve.md) consigne une reprise OPS-02 locale réussie, mais des objectifs PERF-02 non tenus et des cellules critiques non mesurées. [MES-031](docs/missions/MES-031.md) consolide ces écarts sans les masquer : REC-02 et le pilote restent suspendus à leur résolution et à une revue humaine distincte.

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

## Démonstrations ultérieures

Charger un poste de travail avec trois machines et deux opérateurs disponibles. Comparer deux scénarios, comprendre pourquoi une opération attend, déplacer une opération dans le temps puis la verrouiller. Constater le refus du scénario périmé. Recalculer, engager une sélection compatible et retrouver la version antérieure. Vérifier la notification dans une seconde session.

Les exemples utilisent exclusivement des données fictives. Ne jamais déposer de secrets, de sauvegardes, d’identifiants clients ou d’extraits d’usine. Aucune licence de redistribution du projet n’est accordée dans ce cadrage.
