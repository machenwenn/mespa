# Développer MESPA

## Commencer une tâche

- Lire [le périmètre](docs/produit.md), [les décisions](docs/decisions/README.md) et [le plan](docs/plan.md), puis les spécifications liées à la tâche. Vérifier l’état réel avec `git status --short --branch` et `git log -5 --oneline`.
- Utiliser le numéro MES demandé. À défaut, choisir la première tâche disponible sans travail concurrent sur ses fichiers. Vérifier ses prérequis sur la branche de départ. Ne pas attendre la réalisation de l’administration pour expérimenter le solveur.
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
pnpm db:migrate                   # applique les migrations de infra/migrations
pnpm db:rollback                  # annule la dernière migration (réversible)
docker compose -f infra/docker-compose.yml up -d   # PostgreSQL local
```

## Vérifier et livrer

```sh
node scripts/check.mjs
node --test scripts/recette.test.mjs
git diff --check
git diff --cached --check
```

Ces commandes couvrent le cadrage et les exemples. Dès MES-001, compléter par les scripts réellement disponibles de lint, types, tests et build. Utiliser PostgreSQL réel pour les contraintes et la concurrence. Exécuter les scénarios navigateur avec deux sessions pour les interactions critiques. Si une commande manque, indiquer ce qui reste non vérifié.

Branches courtes `feat/MES-xxx-sujet` ou `docs/MES-xxx-sujet`. Commits de type Conventional Commits avec résumé français. Préparer une PR ciblée avec [le modèle](.github/PULL_REQUEST_TEMPLATE.md). Mettre à jour la spécification et les tests dans la même livraison. Ne jamais marquer une tâche terminée sur la seule présence d’un document ou d’un test non exécuté.

Dans le compte rendu, donner le numéro de tâche, les fichiers et contrats modifiés, les commandes et résultats observés, les risques résiduels et la prochaine tâche débloquée.
