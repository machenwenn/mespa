# ADR 0043 · Parcours industriel E2E sur processus réels et réservations temporelles

- Date : 2026-12-29
- Statut : acté pour MES-029, preuve technique locale en revue
- Mission : [MES-029](../missions/MES-029.md) · cas E2E-02

## Problème observable

Les suites de navigateur existantes utilisaient des appels de worker en processus et des sessions injectées. Elles ne démontraient ni deux moteurs authentifiés, ni la compilation Next.js, ni un worker distinct, ni PostgreSQL vierge, ni l’interruption réelle de CP-SAT. Le premier parcours ATELIER a aussi exposé plusieurs défauts concrets : le bail terminal effacé ne permettait plus de relier un résultat à son worker, une réservation figeait son réglage observé sans conserver la base nécessaire lorsqu’un voisin changeait, et les phases observées étaient confondues avec la charge de gamme intacte. Les hints de référence devenaient en outre incompatibles après une passe lexicographique figée, tandis que le contrôleur domaine rejetait une passe terminale `UNKNOWN` au lieu de conserver la meilleure solution `FEASIBLE` prévue par l’ADR 0037. Enfin, un simple clic sur un segment laissait la préparation du glissement active et le formulaire désactivé.

## Options évaluées

| Option | Exactitude et permissions | Coût et bornes | Décision |
|---|---|---|---|
| Simuler solveur, SSE, droits ou écritures | Prototype rapide, mais ne prouve pas le système | Faux positifs critiques | Rejetée |
| Réutiliser une base de développement | Moins de préparation | État résiduel et resets non reproductibles | Rejetée |
| Créer et migrer une base jetable par itération | Chemin réel identique à la production | Création et destruction PostgreSQL | Retenue |
| Injecter les sessions dans les navigateurs | Moins d’étapes UI | Authentification et CSRF non exercés | Rejetée |
| Suivre administrateur, gamme, OF et libération par l’UI | Parcours utilisateur réel | Préparation plus longue | Retenue |
| Conserver uniquement `lease_worker_id` | Lien pendant le calcul | Valeur effacée à l’état terminal | Rejetée |
| Persister le dernier worker du job et celui du résultat | Traçabilité après nettoyage du bail | Migration additive | Retenue |
| Utiliser le réglage observé comme base de voisin | Anciens cas simples | Change la contrainte quand le voisin change | Rejetée |
| Séparer base et réglage observé dans les réservations | Même règle dans worker, domaine, Node et Python | Champ additif et tests de voisinage | Retenue |
| Fixer un port HTTP unique | Configuration simple | `EADDRINUSE` et fausse sonde sur ancien processus | Rejetée |
| Allouer un port loopback libre par itération | Processus isolé, écoute limitée à 127.0.0.1 | Course résiduelle faible entre libération et écoute | Retenue |
| Laisser `preparing` après annulation du glissement | Aucun changement UI | Formulaire inutilisable après simple clic | Rejetée |
| Réactiver explicitement le formulaire à l’annulation | État observable cohérent | Correctif React minimal | Retenue |

## Décision

1. **Système réel de bout en bout.** Le lanceur racine compile les workspaces, crée une base PostgreSQL jetable, applique toutes les migrations, génère les secrets hors du dépôt, démarre Next.js compilé et un worker Node distinct sur loopback, puis lance Chromium et Firefox avec leurs propres contextes authentifiés. Le processus Python et OR-Tools sont obligatoires : leur absence fait échouer le parcours avec un diagnostic. Aucun double de solveur, SSE, droit ou écriture n’est présent sur le chemin critique.
2. **Reproductibilité et isolation.** L’origine est figée à `2027-01-11T00:00:00.000Z`, le fuseau à `Europe/Paris` et la graine à 42. Le manifeste ATELIER versionné contient deux sections, douze machines, trois groupes d’effectif, 100 OF et exactement 500 opérations. Chaque itération MICRO utilise une base vierge ; trois réussites sont exigées sans retry Playwright. ATELIER possède un rapport séparé et une interruption SIGKILL pendant CP-SAT suivie d’une reprise unique.
3. **Processus et délais bornés.** Le port est alloué sur `127.0.0.1`, jamais exposé publiquement. Les actions Playwright sont bornées à 15 s, les navigations à 30 s, les attentes à 15 s, le suivi d’un scénario à 180 s, MICRO à 480 s et ATELIER à 1 800 s. Les attentes portent sur un état persisté ou visible, pas sur des pauses arbitraires. Les processus sont arrêtés et les bases supprimées dans le cas normal ; `--keep-database` est réservé au diagnostic.
4. **Traçabilité terminale.** La migration 0015 ajoute `job.last_worker_id` et `simulation_result.worker_id`. L’acquisition du bail renseigne le dernier worker ; les deux chemins de persistance de résultat enregistrent le worker titulaire. Le bail actif reste effacé à la fin. Les colonnes sont nullables pour compatibilité et le down/up préserve les jobs et résultats, sans prétendre conserver les valeurs des colonnes supprimées pendant le down.
5. **Réglage de voisin sans confusion.** `setupSeconds` reste la valeur observée et figée d’une réservation. `baseSetupSeconds`, facultatif pour les anciens cas, porte la base métier utilisée pour calculer le réglage après changement de voisin. Le worker la dérive de la photographie ; les validateurs Node, domaine et Python l’utilisent pour les arcs de voisinage. À défaut, l’ancienne valeur sert de repli additif. Les phases observées et leur durée ne sont jamais réécrites pour faire passer un calcul.
6. **Fixture initiale valide puis complète.** Le plan ATELIER est construit depuis les photographies serveur, les prédécesseurs, les slots admissibles et les familles de réglage. MICRO contrôle d’abord une opération non placée, puis l’affecte par l’UI afin que la restauration obligatoire porte sur un plan complet. Le responsable B reçoit seulement le rôle lecteur sur A nécessaire aux engagements partagés ; le responsable A et le lecteur restent refusés sur B.
7. **Administration additive requise par le parcours.** La création de section initialise son profil de planification dans la même transaction. La commande `workforce.share` partage un effectif entre sections avec droits, audit, idempotence et validation de même site. Ces adaptations rendent les préparations UI/service exécutables sans contourner les contrôles de portée.
8. **Recherche lexicographique et contrôle original cohérents.** Les objectifs exacts et les hints de la photographie rendent la recherche ATELIER reproductible sans repli greedy. Après chaque passe prouvée, la solution CP-SAT complète devient le hint suivant. Une passe terminale sans solution garde une valeur nulle ; le contrôleur domaine applique la même règle que l’adaptateur et conserve la meilleure solution physiquement vérifiée en `FEASIBLE`, sans déclarer d’optimalité globale ni accepter de valeur inventée. Le contexte web distingue également phases de base et phases restantes observées.
9. **Preuves séparées.** Les rapports JUnit, mesures JSON, résumés et logs expurgés sont écrits sous `docs/recette/MES-029-rapports`. Les chemins y sont relatifs au dépôt. Aucun cookie, secret de session, mot de passe ou URL de connexion n’est archivé. Le job CI `e2e-02` exécute MICRO puis ATELIER et publie ces artefacts, y compris en échec.

## Conséquences

- Le navigateur ne fabrique ni opérations, ni durées, ni créneaux, ni réponses solveur : les volumes complémentaires passent par les mêmes services applicatifs et les cardinalités sont relues indépendamment.
- Le correctif de réglage change le résultat de cas où un voisin modifie une réservation dont la base diffère de la phase observé. C’est une correction de contrainte, pas un assouplissement.
- Le correctif `cancelDrag` réactive le formulaire sans annuler une préparation plus récente grâce au compteur de génération existant.
- Les tests unitaires ne suffisent pas à clôturer MES-029 : trois MICRO vierges, un ATELIER, les contrôles communs et l’absence de test critique ignoré restent obligatoires.

## Compatibilité et retour arrière

`baseSetupSeconds` est facultatif dans le contrat du solveur ; les anciens cas conservent leur comportement par repli. Les nouvelles réservations produites par le worker renseignent toujours la base et la valeur observé. La migration 0015 est additive et réversible : son down retire seulement les deux colonnes, sans supprimer les lignes métier. Le retour applicatif peut ignorer ces colonnes nullables. Le correctif React est local au composant Gantt.

## Preuves et révision

La [preuve E2E-02](../recette/MES-029-preuve.md), les [rapports MICRO](../recette/MES-029-rapports/summary-micro.json) et [ATELIER](../recette/MES-029-rapports/summary-atelier.json), le [test de migration](../../scripts/mes-029-migration.test.mjs), les tests worker/adaptateur et les tests Python consignent les commandes et résultats. Le [runbook](../exploitation/e2e-02-runbook.md) donne la préparation et le nettoyage. Réviser cet ADR si un double rejoint le chemin critique, si une base n’est plus jetable, si une phase observée est modifiée pour obtenir un succès, si la base de réglage redevient implicite ou si un test critique est ignoré.
