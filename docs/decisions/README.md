# Décisions d’architecture et de produit

Ce registre intègre les arbitrages du cadrage et de la revue. Les décisions actées définissent le résultat demandé. Les propositions donnent un point de départ aux prototypes. Modifier une décision en conservant sa trace et en indiquant celle qui la remplace.

| ADR | Statut | Décision et conséquence | Preuve attendue |
|---|---|---|---|
| 0001 | Acté | Français pour la documentation, les commentaires et l’UI. Anglais pour le code. | Revue de contribution |
| 0002 | Proposé | Monolithe modulaire Next.js et worker Node séparé pour isoler le coût du calcul. | UI disponible pendant optimisation |
| 0003 | Proposé | pnpm workspaces et frontières de dépendances contrôlées. | CI sans cycles ni import d’infrastructure dans le domaine |
| 0004 | Proposé | PostgreSQL et migrations SQL relues. Accès actuel par `pg`, voir ADR 0023. | Deux connexions réelles en concurrence |
| 0005 | Acté / proposé | REST dès le MVP. Zod et OpenAPI retenus pour partager les contrats. | Génération et validation des exemples |
| 0006 | Acté | Solveur dès le premier jalon. Heuristique de comparaison. CP-SAT via l’adaptateur de l’ADR 0022, intégration complète à éprouver. | [Modèle et critères](../specs/aps.md), [ADR 0006](0006-solveur.md), MES-002 et MES-009 |
| 0007 | Acté | Simulations multiples, application partielle par OF entier, historique et explication. | Sélection recomposée et revalidée, aucun OF ignoré modifié |
| 0008 | Proposé | UTC, secondes, quantité de référence et ratio explicite. | Tests DST, 80 %, 110 % et 300 % |
| 0009 | Proposé | UUID interne et référence externe réutilisable après clôture. | Retrouver les deux historiques |
| 0010 | Proposé | Permissions par rôle et portée, refus par défaut. | Tests de chaque frontière |
| 0011 | Acté | Inspiration fonctionnelle OpenMES, développement indépendant. | Revue de provenance et licences |
| 0012 | Acté | Docker sur site, un site initial puis déploiements séparés. | Installation et restauration répétables |
| 0013 | Acté | Gantt libre, mouvement temporel strict, aucun redimensionnement. Vue virtualisée interne prototypée ; licence à revérifier avant tout recours à une bibliothèque externe. | [ADR 0013](0013-gantt.md) · prototype GNT-01 et mesure 5 000 segments |
| 0014 | Acté | Comptes locaux, SSO dans un autre lot. | Accès local sans fournisseur tiers |
| 0015 | Acté | Server-Sent Events, reprise et relecture autorisée. | Coupure et reconnexion de deux sessions |
| 0016 | Proposé | Télémétrie sortante désactivée. | Vérification de configuration et du fonctionnement hors ligne réseau externe |
| 0017 | Acté | Effectifs agrégés par plage, aucune gestion nominative ni compétence individuelle. | Trois machines et deux opérateurs |
| 0018 | Acté | Trois zones de stabilité et priorités configurables et explicables. Seuils et pondérations à calibrer. | Cas aux bornes et comparaison de deux profils |
| 0019 | Acté | Comparaison visuelle, indicateurs, générateur reproductible et historique dès le pilote. | Écarts reproductibles et version antérieure consultable |
| 0020 | Acté | Socle MES-001 : pnpm verrouillé, Next.js, worker Node + pg, PostgreSQL Compose épinglé par digest, migrations SQL réversibles, CI épinglée. | [ADR 0020](0020-socle.md) · installation vierge et build CI |
| 0021 | Acté | Comptes locaux Argon2id (hash-wasm MIT), TOTP RFC 6238, refus par défaut par portée, audit PostgreSQL en ajout seul, registre minimal. | [ADR 0021](0021-securite.md) · SEC-01 sur PostgreSQL réel |
| 0022 | Acté | Adaptateur Node → processus Python isolé CP-SAT, vérification indépendante côté domaine, variantes de scénarios sans mutation. | [ADR 0022](0022-adaptateur.md) · OPT-01/02/03, HUM-01 via l’adaptateur |
| 0023 | Acté | Référentiels et OF sur PostgreSQL (migration 0003), instantané de libération figé, références actives uniques par site, avancement avec motif. | [ADR 0023](0023-persistence.md) · OF-01, PRO-01, CAL-01 sur base réelle |
| 0024 | Acté | Planning manuel (migration 0004) : translation stricte revalidée, projection active avec exclusion anti-chevauchement, verrous, versions historisées, reçus d'idempotence, audit et outbox transactionnelle. | [ADR 0024](0024-planning.md) · GNT-01, TX-01, HIS-01 sur base réelle |
| 0025 | Acté | Worker persistant : jobs avec bail à expiration et fencing par jeton, simulations avec cycle DRAFT → APPLIED \| DISCARDED \| STALE, détection de changement par empreinte (migration 0005). | [ADR 0025](0025-worker-persistant.md) · JOB-01, SIM-01 sur base réelle |
| 0026 | Acté | Prévisualisation et engagement transactionnel (migration 0006) : jeton lié à la sélection d'OF, à la version du plan et à l'empreinte d'entrée ; application partielle par OF entier dans une seule transaction avec revalidation. | [ADR 0026](0026-preview-engagement.md) · SEL-01, TX-01 sur base réelle |
| 0027 | Acté | API REST `/api/v1` (plan, move, versions, events SSE) adossée à la persistance ; page Gantt avec vue de charge ; exports des paquets vers `dist` pour Turbopack ; tests séquentiels sur base partagée. | [ADR 0027](0027-api-sse-gantt.md) · GNT-01, SSE-01 sur base réelle |
| 0028 | Acté | Indicateurs de comparaison purs (CMP-01) ; routes de simulation complètes (créer, lire, preview, apply, discard) ; restauration par nouvel engagement validé ; comparaison de versions par écarts signés. | [ADR 0028](0028-comparaison-restauration.md) · CMP-01, HIS-01 |
| 0029 | Acté | Script de mesure PERF-01 (p50/p95 domaine et API) ; runbook OPS-01 (sauvegarde, restauration isolée, retour applicatif, reprise worker, dégradation). | [ADR 0029](0029-perf-exploitation.md) · PERF-01, OPS-01 |
| 0030 | Acté | Protocole de pilote en parallèle (PIL-01) : prérequis, déroulement des journées communes, grille de recueil, modèle de bilan avec décision humaine documentée. | [ADR 0030](0030-pilote-bilan.md) · PIL-01 |
| 0031 | Retenu pour le lot 2 | Raccorder le modèle industriel et distinguer livraison des composants, recette intégrée et autorisation de pilote. | [ADR 0031](0031-integration.md) · MES-018 à MES-031 |
| 0032 | Acté | Calcul de charge rationnel unique, reste à faire priorisé et reprise versionnée ; ancienne règle consultable mais non engageable. | [ADR 0032](0032-charge-reste-a-faire.md) · MES-019, CHG-02 |
| 0033 | Acté pour MES-018, en revue | Publier les gammes relationnelles, figer les opérations à la libération et préserver les identités historiques avec diagnostic. | [ADR 0033](0033-gammes-operations.md) · [GAM-02](../recette/MES-018-preuve.md) |
| 0034 | Acté pour MES-020, preuve partielle complétée sur le périmètre temporel par 0035 | Construire la photographie v2 sur PostgreSQL sous autorité serveur, séparer les empreintes et revalider les scénarios dans la transaction. | [ADR 0034](0034-photographie-aps.md) · [SNP-02](../recette/MES-020-preuve.md) |
| 0035 | Acté pour MES-021, preuve technique en revue | Transporter les contraintes industrielles dans un format CP-SAT versionné : slots, fenêtres, précédences, réservations et réglages ; engagement interdit avant MES-022 à 024. | [ADR 0035](0035-contraintes-cpsat.md) · [OPT-04](../recette/MES-021-preuve.md) |
| 0036 | Acté pour MES-022, preuve technique en revue | Modéliser les effectifs anonymes par phase, groupe et plage avec cumuls locaux, explications et phases persistées ; engagement toujours interdit avant MES-023 et MES-024. | [ADR 0036](0036-personnel-phases.md) · [HUM-02](../recette/MES-022-preuve.md) |
| 0037 | Acté pour MES-023, preuve technique locale en revue | Profils immuables et publication conditionnelle, protections et zones persistées, scores explicables et passes CP-SAT lexicographiques vérifiées par Python et Node ; engagement industriel ensuite conditionné à VER-02 et MES-025. | [ADR 0037](0037-priorites-stabilite.md) · [PRI-02](../recette/MES-023-preuve.md) |
| 0038 | Acté pour MES-024, preuve technique locale en revue | Contrôleur pur sur la photographie originale, diagnostics empreintés et persistés, distinction physique/complétude/statut/engagement et revalidation à la consommation ; aucune certification mathématique d’optimalité. | [ADR 0038](0038-verification-originale.md) · [VER-02](../recette/MES-024-preuve.md) |
| 0039 | Acté pour MES-025, preuve technique locale en revue | Résultat exact relu en base, jeton lié à l’acteur et au résumé, révisions vivantes sous verrous partagés, idempotence et restauration prévisualisée. | [ADR 0039](0039-engagement-resultat-persiste.md) · [ENG-02](../recette/MES-025-preuve.md) |
| 0040 | Acté pour MES-026, preuve technique locale en revue | Amorçage unique, sessions PostgreSQL, MFA/CSRF, administration scopée et idempotente, groupes figés à la publication et récupération locale auditée. | [ADR 0040](0040-administration-acces-local.md) · [ADM-02](../recette/MES-026-preuve.md) |
| 0041 | Acté pour MES-027, preuve technique locale en revue | Gantt virtualisé sur deux axes, projection active paginée et révisée, translation/affectation strictement recalculées côté serveur, intentions conservées, SSE non destructeur et chemins chauds indexés. | [ADR 0041](0041-gantt-interactif.md) · [GNT-02](../recette/MES-027-preuve.md) |
| 0042 | Acté pour MES-028, preuve technique locale en revue | Scénarios persistés et paramétrables, comparaison du domaine limitée aux résultats vérifiés, indicateurs uniques, engagement ENG-02 réutilisé, restauration vivante et lecture seule par migration 0014. | [ADR 0042](0042-scenarios-comparaison.md) · [CMP-02](../recette/MES-028-preuve.md) |
| 0043 | Acté pour MES-029, preuve technique locale en revue | Parcours E2E sur bases jetables, deux navigateurs authentifiés, Next compilé, worker et CP-SAT distincts ; traçabilité terminale par migration 0015 et distinction entre base et réglage observé des réservations. | [ADR 0043](0043-parcours-industriel-e2e.md) · [E2E-02](../recette/MES-029-preuve.md) |
| 0044 | Acté pour MES-030, preuves partielles consignées | Mesures strictes sur HTTP/PostgreSQL/Chromium/worker/CP-SAT, profils chargeables, métriques additives 0016 et reprise physique WAL sur instance distincte ; export logique seulement diagnostique. | [ADR 0044](0044-mesure-charge-reprise.md) · [PERF-02/OPS-02](../recette/MES-030-preuve.md) |
| 0045 | Acté pour MES-030, à consolider dans REC-02 | Référence topologique et réglages chronologiques, modèle CP-SAT compact à contraintes identiques, amorce facultative conditionnée au fingerprint et contrôleur `VER-02-1.1.0`. | [ADR 0045](0045-reference-amorce-cpsat.md) · tests de référence, adaptateur et worker |

## Format pour la suite

Créer un fichier numéroté dans ce dossier et l’indexer ici. Renseigner titre, date, statut, problème observable, options évaluées selon les mêmes critères, décision, conséquences, compatibilité, retour arrière, preuves mesurées et condition de révision. Pour les ADR 0006 et 0013, conserver les résultats de prototype séparément des mesures intégrées.
