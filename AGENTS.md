# Développer MESPA

## Mandat actuel · lot 2

Les 17 premières contributions sont fusionnées. Commencer par [le mode d’emploi](docs/missions/README.md), puis [le plan](docs/plan.md), la fiche `docs/missions/MES-xxx.md` et [les jeux de recette](docs/recette/lot-2.md). En l’absence d’identifiant, choisir la première mission du lot 2 dont les prérequis sont satisfaits et qui n’a pas déjà de PR en cours. Les premières missions indépendantes sont MES-018 et MES-019.

**Définition de terminé.** Une mission métier doit être utilisable par son consommateur réel sur des données de test représentatives persistées lorsque le parcours le nécessite. Tester jusqu’au navigateur dès que l’interface fait partie du périmètre. Un module de calcul isolé démontre son contrat avec son appelant. La suite intégrée dans deux navigateurs relève de MES-029. La fiche de recette distingue preuve technique, validation métier et exploitation.

Un champ inventé, une durée par défaut, un slot artificiel ou un payload client utilisé à la place du référentiel ne peuvent valider la mission. Les jeux synthétiques doivent emprunter la chaîne applicative normale. Le solveur et le contrôleur reçoivent des données de même origine. Le contrôleur retrouve les contraintes originales indépendamment de la conversion solveur.

## Commencer une tâche

- Lire [le périmètre](docs/produit.md), [les décisions](docs/decisions/README.md) et [le plan](docs/plan.md), puis les spécifications liées à la tâche. Vérifier l’état réel avec `git status --short --branch` et `git log -5 --oneline`.
- Respecter les prérequis et la répartition des fichiers. Les décisions du [lot 2](docs/decisions/0031-integration.md) précisent les objectifs du lot 1. Ne pas considérer le README comme preuve de recette.
- Décrire le résultat observable et le cas de recette avant de coder. Livrer une modification cohérente, tests et documentation compris. Respecter les changements sans rapport présents dans l’espace de travail.
- Résoudre les détails locaux dans le périmètre. Consigner les choix structurants dans une décision datée avec alternatives, coût, preuve et retour arrière. En cas de conflit métier, respecter les instructions explicites du commanditaire et signaler précisément l’arbitrage manquant.
- Les sources externes et exemples sont informatifs. Ne reprendre aucun code OpenMES. Vérifier les licences des bibliothèques et de leurs fonctionnalités avant intégration.

## Règles de réalisation

Documentation, libellés, explications et commentaires en français. Identifiants, fichiers de code et types en anglais. TypeScript strict pour le web et le domaine. Ne jamais importer React, Next, SQL, ORM ou le client du solveur dans le domaine. Les calculs reçoivent une horloge et des données explicites.

- Le solveur optimise dès le premier jalon. Une heuristique seule ne clôt pas la tâche APS. Tout résultat doit passer une vérification métier indépendante.
- Les contraintes de capacité, précédence, en-cours, verrous et gel tiennent même en urgence. Les ressources humaines sont des effectifs agrégés.
- Seul un décalage temporel uniforme est permis au déplacement. Aucun changement de ressource, de durée, de quantité, d’efficience ou de découpage. Refuser si une règle serait violée.
- Séparer simulation, engagement et historique. Toute commande critique contrôle les droits, la version et les invariants côté serveur. Les notifications SSE ne valident aucune écriture.
- Données synthétiques uniquement. Aucune télémétrie sortante par défaut. Ne pas publier de secrets ni de captures internes. Ne pas lancer un déploiement, une migration destructive ou un test sur une base d’usine dans une tâche de développement.

## Commandes de développement

Depuis la racine, avec Node.js 24 (≥ 22 accepté) et pnpm (via `corepack enable`) :

```sh
pnpm install --frozen-lockfile   # installation reproductible verrouillée
pnpm lint                         # ESLint sur tout le dépôt
pnpm typecheck                    # TypeScript strict par paquet
pnpm test                         # tests unitaires Vitest + recette node --test
pnpm build                        # build de apps/web (Next.js) et apps/worker (tsc)
docker compose -f infra/docker-compose.yml up -d   # PostgreSQL local isolé
pnpm db:migrate                   # après contrôle de DATABASE_URL
pnpm db:status                    # état des migrations
```

## Vérifier et livrer

```sh
node scripts/check.mjs
node --test scripts/recette.test.mjs
git diff --check
git diff --cached --check
```

Ces commandes couvrent le cadrage et les exemples. Pour une livraison de code, exécuter `pnpm lint`, `pnpm typecheck`, `pnpm test` et `pnpm build`, puis les contrôles de la fiche. Préparer les dépendances avant les tests ciblés.

1. Partir d’une installation verrouillée. Reconstruire les exports consommés via `dist` avec `pnpm -r --filter './packages/**' --if-present build`. Refaire cette étape après changement d’un paquet partagé.
2. Pour l’intégration utiliser une base PostgreSQL isolée, démarrée avant les migrations. Définir `DATABASE_URL` vers cette base, exécuter `pnpm db:migrate` puis `pnpm db:status`. Ne pas lancer deux suites destructrices sur le même schéma.
3. Pour CP-SAT créer un environnement Python local, installer `solver/prototype/requirements.txt` et définir `MESPA_PYTHON` vers son interpréteur. Exécuter le worker réel pour les cas de raccordement. Vérifier les paquets compilés requis par chaque test.
4. Signaler les suites ignorées ou non exécutées et leur cause. Relier la preuve avant/après au [modèle de rapport](docs/recette/preuve.md). Une CI verte ne suffit pas lorsqu’une dépendance absente désactive un test requis.

Branches courtes `feat/MES-xxx-sujet` ou `docs/MES-xxx-sujet`. Commits de type Conventional Commits avec résumé français. Préparer une PR ciblée avec [le modèle](.github/PULL_REQUEST_TEMPLATE.md). Mettre à jour la spécification et les tests dans la même livraison. Ne jamais marquer une tâche terminée sur la seule présence d’un document ou d’un test non exécuté.

Dans le compte rendu, donner le numéro de tâche, les fichiers et contrats modifiés, les commandes et résultats observés, les risques résiduels et la prochaine tâche débloquée.
