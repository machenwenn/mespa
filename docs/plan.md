# Plan de développement par tâches

Ce plan remplace l’ordre des tickets du cadrage initial. Ces identifiants sont locaux au dépôt. Aucune issue GitHub n’est requise pour commencer. Une dépendance est satisfaite quand le livrable correspondant existe et que sa preuve est vérifiée. Les prototypes MES-002 et MES-003 peuvent commencer sur les exemples, indépendamment du socle.

## Trois missions prêtes à lancer

**MES-001 · Socle de développement** — Prendre en charge la racine technique, `apps/web`, `apps/worker`, `infra` et la CI. Créer le workspace pnpm verrouillé, TypeScript strict, page minimale, worker démarrable, PostgreSQL Compose et une migration réversible en développement. Documenter les commandes install, lint, typecheck, test et build dans le README et AGENTS. Vérifier depuis un environnement vierge. Conserver les contrôles initiaux. Ne pas décider du moteur ni du composant Gantt dans cette tâche.

**MES-002 · Prototype d’optimisation** — Travailler dans `solver/prototype` et `docs/decisions/0006-solveur.md`. Lire [APS](specs/aps.md), [recette](recette/README.md) et [cas discriminant](../examples/solver.json). Comparer au moins deux options libres sur licence, installation sur site, contraintes cumulatives, temps et reproductibilité. Exécuter un candidat et la référence gloutonne sur OPT-01 puis un cas à deux opérateurs. Rendre un exemple de sortie structuré, les commandes reproductibles, les mesures et la recommandation. Ne pas modifier le manifeste racine. Aucune dépendance à la base.

**MES-003 · Gantt libre** — Travailler dans `prototypes/gantt` et `docs/decisions/0013-gantt.md`. Comparer deux bibliothèques libres ou une bibliothèque libre et une vue virtualisée interne. Vérifier les licences des fonctionnalités réellement nécessaires. Prototyper le clavier, deux segments, le déplacement strict et la comparaison visuelle. Mesurer le rendu de 5 000 segments sur du matériel documenté. Ne pas coupler la faisabilité au navigateur.

## Ordre et responsabilités

| ID | Dépend de | Livrable et fichiers principaux | Preuve de sortie |
|---|---|---|---|
| MES-001 | — | Socle et CI | Installation vierge et compilation |
| MES-002 | — | Prototype solveur | OPT-01, HUM-01 |
| MES-003 | — | Prototype Gantt | GNT-01 et mesure initiale |
| MES-004 | MES-001, MES-002 | `packages/contracts`, entrées et sorties communes APS, schémas HTTP et OpenAPI | Versions, erreurs et aller-retour d’une simulation |
| MES-005 | MES-001 | Identité, autorisations, registre minimal et audit PostgreSQL | SEC-01 |
| MES-006 | MES-004 | Domaine OF, calendriers, ressources, effectifs et calculs purs | OF-01, CAL-01, CHG-01, PRO-01 |
| MES-007 | MES-004 | Générateur enrichi, jeux versionnés et indicateurs de référence | GEN-01, profils normal et saturé |
| MES-008 | MES-006 | Vérificateur indépendant et référence déterministe | HUM-01, SEQ-01, PRI-01, HOR-01, rejets de plans erronés |
| MES-009 | MES-002, MES-008 | Adaptateur du solveur, objectifs et explications | OPT-01, OPT-02, OPT-03 |
| MES-010 | MES-005, MES-006 | Référentiels, création, libération, avancement et projections PostgreSQL | OF-01, PRO-01, CAL-01 sur base réelle |
| MES-011 | MES-010, MES-008 | Planning manuel, verrous, versionnage, audit et outbox | GNT-01, TX-01, HIS-01 |
| MES-012 | MES-009, MES-010 | Worker persistant, entrées cohérentes et résultats de simulation | JOB-01, SIM-01 |
| MES-013 | MES-011, MES-012 | Sélection, prévisualisation et engagement transactionnel | TX-01, SEL-01, SIM-01 |
| MES-014 | MES-003, MES-011 | Gantt, vue de charge, clavier et SSE | GNT-01, SSE-01 |
| MES-015 | MES-013, MES-014 | Comparaison, explications, restauration et parcours complet | CMP-01, HIS-01 et démonstration du README |
| MES-016 | MES-007, MES-015 | Charge, validation du modèle, reprise et déploiement de test | PERF-01 et OPS-01 |
| MES-017 | MES-016 | Pilote en parallèle et bilan | PIL-01 et décision humaine documentée |

## Coordination et jalons

- Au démarrage, limiter les changements aux dossiers de chaque mission. Confier le contrat commun à MES-004. Une modification ultérieure du contrat livre aussi ses consommateurs et migrations.
- À la revue des prototypes, choisir la technologie du solveur et du Gantt à partir des mesures. Si un candidat échoue, traiter la cause ou tester l’alternative. Maintenir le solveur dans le jalon.
- Après MES-009, démontrer l’optimisation et la vérification hors interface. Après MES-015, démontrer les deux sessions. Après MES-017, décider de l’utilisation réelle. L’administration avancée et les connecteurs attendent ces preuves.
- Chaque livraison mentionne le commit de départ, les exigences couvertes, le test avant et après, les limites et la reprise. Ne pas partager d’état mutable entre branches. Les durées seront recalibrées sur les premiers résultats.
