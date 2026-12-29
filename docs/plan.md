# Plan de développement · intégration industrielle

**État de départ** · Les contributions MES-001 à MES-017 ont été fusionnées dans [da0dcf7](https://github.com/machenwenn/mespa/commit/da0dcf7191649fa94f798ce91af711a5c8d70b15). Le lot 2 reste à réaliser. Le protocole du pilote est disponible. La recette intégrée, le pilote sur site et la décision d’utilisation restent à établir.

## Lot 2 · missions actives

Commencer par [les règles communes et le message de lancement](missions/README.md). Ouvrir la fiche de la mission attribuée et son [cas de recette](recette/lot-2.md). Les lignes du tableau sont des identifiants de travail du dépôt. La colonne des dépendances correspond aux livrables du lot 2 à intégrer sur la branche de départ. Le tiret désigne une mission lançable dès la base auditée.

| Mission | Dépend de | Fiche de réalisation | Preuve de sortie |
|---|---|---|---|
| MES-018 | — | [Opérations réelles et gammes figées](missions/MES-018.md) | GAM-02 · Un OF de quatre opérations restitue quatre identités et 39 600 s de travail. |
| MES-019 | — | [Charge unique et reste à faire](missions/MES-019.md) | CHG-02 · 100 pièces à 3 600 s pour dix donnent 36 000 s de marche jusque dans le worker. |
| MES-020 | MES-018, MES-019 | [Photographie APS construite par le serveur](missions/MES-020.md) | SNP-02 · La même révision produit les mêmes entrées métier. Aucun corps client ne remplace la gamme. |
| MES-021 | MES-020 | [Contraintes machines et précédences CP-SAT](missions/MES-021.md) | OPT-04 · Le solveur respecte les créneaux, alternatives, dépendances et réglages voisins. |
| MES-022 | MES-021 | [Personnel par phase et par plage](missions/MES-022.md) | HUM-02 · Les plafonds 8, 5 et 2 restent locaux à chaque plage et à chaque groupe. |
| MES-023 | MES-022 | [Priorités, stabilité et objectifs explicables](missions/MES-023.md) | PRI-02 · [preuve technique locale en revue](recette/MES-023-preuve.md) · Les urgences respectent les protections et chaque compromis est quantifiable. |
| MES-024 | MES-023 | [Vérification indépendante des solutions](missions/MES-024.md) | VER-02 · [preuve technique locale en revue](recette/MES-024-preuve.md) · Le contrôleur bloque tout plan qui enfreint une contrainte de la photographie d’origine. |
| MES-025 | MES-024 | [Engagement depuis le résultat persisté](missions/MES-025.md) | ENG-02 · [preuve technique locale en revue](recette/MES-025-preuve.md) · La sélection exacte est revalidée en base et engagée une seule fois. |
| MES-026 | MES-018, MES-019 | [Administration, accès local et saisie d’atelier](missions/MES-026.md) | ADM-02 · [preuve technique locale en revue](recette/MES-026-preuve.md) · Un administrateur configure un atelier et libère un OF sans SQL manuel. |
| MES-027 | MES-020, MES-026 | [Gantt interactif, déplacements et SSE](missions/MES-027.md) | GNT-02 · [preuve technique locale en revue](recette/MES-027-preuve.md) · Deux sessions convergent après une translation stricte, un conflit et une reconnexion. |
| MES-028 | MES-025, MES-027 | [Scénarios, explications et restauration](missions/MES-028.md) | CMP-02 · [Preuve technique locale en revue](recette/MES-028-preuve.md) · L’ordonnanceur compare, confirme une sélection et prépare une restauration depuis le navigateur. |
| MES-029 | MES-028 | [Parcours industriel automatisé](missions/MES-029.md) | E2E-02 · [Preuve technique locale en revue](recette/MES-029-preuve.md) · Deux navigateurs traversent le système réel, y compris calcul, conflit et redémarrage. |
| MES-030 | MES-029 | [Mesure de charge et reprise en environnement isolé](missions/MES-030.md) | PERF-02 · [Preuve locale avec écarts bloquants](recette/MES-030-preuve.md) · OPS-02 local réussi ; PERF-02 échoué et cellules critiques non mesurées. |
| MES-031 | MES-030 | [Recette préalable au pilote en parallèle](missions/MES-031.md) | REC-02 · [Preuve candidate](recette/MES-031-preuve.md) · [Matrice suspendue](recette/bilans/REC-02-traceabilite.md) · PERF-02 et les compléments OPS-02 restent ouverts ; PIL-01 en attente. |

## Ordonnancement des agents

```mermaid
flowchart LR
  A[018 Gammes] --> C[020 Entrées]
  B[019 Charge] --> C
  A --> J[026 Administration]
  B --> J
  C --> D[021 Machines] --> E[022 Effectifs] --> F[023 Priorités] --> G[024 Vérification] --> H[025 Engagement]
  C --> K[027 Gantt]
  J --> K
  H --> L[028 Scénarios]
  K --> L
  L --> M[029 Parcours] --> N[030 Charge et reprise] --> O[031 Recette]
```

- **Départ** · MES-018 et MES-019 sur deux branches. Geler ensemble le format des durées et des identifiants. Vérifier GAM-02 et CHG-02 après intégration commune.
- **Deux parcours parallèles** · MES-020 puis MES-021 à 025 portent la chaîne APS. MES-026 peut avancer en parallèle de MES-020. MES-027 démarre après ces deux contrats. Ne pas modifier en parallèle le même schéma partagé sans coordonner les versions.
- **Convergence** · MES-028 assemble l’interface et l’engagement. MES-029 démontre le parcours complet. MES-030 mesure puis MES-031 statue sur les preuves. Une décision humaine distincte est requise pour le site.

## Lot 1 · historique des objectifs

Les lignes suivantes servent de traçabilité. Les critères décrivent l’objectif de départ et ne constituent pas une attestation d’exécution. Les prototypes MES-002 et MES-003 restent des références. Les chemins incomplets des missions MES-009 à MES-015 sont repris ci-dessus. MES-016 fournit les premiers outils de mesure, MES-017 un protocole.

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
