# Recette d’intégration · lot 2

Ce protocole définit des attentes, sans résultat présumé. [Catalogue des cas](README.md) · [Plan des missions](../plan.md) · [Modèle de preuve](preuve.md).

## Jeux à préparer et versionner

| Profil | Taille et usage | Propriétaire initial |
|---|---|---|
| MICRO | Petits cas indépendants avec oracle manuel. Un cas doit pouvoir échouer pour une seule cause. | Chaque mission |
| ATELIER | 2 sections, 12 machines, 3 groupes anonymes, 3 équipes, 100 OF, 500 opérations, 30 jours, 5 maintenances, 15 opérations verrouillées, 10 OF urgents | MES-029 |
| CALCUL | 1 000 opérations effectivement transmises à CP-SAT, version normale puis saturée | MES-030 |
| VUE | 5 000 segments dans le périmètre du Gantt, 200 lignes de ressources, zoom et virtualisation | MES-027 puis MES-030 |
| VOLUME | 5 000 OF, 20 000 opérations et 200 ressources, horizons de 30 puis 90 jours | MES-030 |

Graine proposée 42, origine UTC `2027-01-11T00:00:00Z`, fuseau `Europe/Paris`. Fixer la même horloge dans tous les processus de recette et tracer les décalages simulés. Préparer séparément les changements d’heure. Le temps simulé doit être injectable uniquement dans l’environnement de test.

## Construction d’ATELIER

- Deux sections de six machines avec un slot par machine. Trois groupes P1, P2, P3. P1 sert la première section, P2 la seconde et P3 est partagé entre des postes des deux sections. Respecter les périmètres d’accès et inclure les engagements externes du groupe. Équipes locales 06–14 h, 14–22 h et 22–06 h. Exemple de capacités P1 = 8/5/2, P2 = 4/3/2 et P3 = 2/1/1.
- 50 OF par section. Pour atteindre exactement 500 opérations, prévoir un OF de quatre étapes GAM-02, un autre de six étapes et 98 de cinq étapes. Répartir 10 urgences de manière stable et conserver leur motif fictif. Choisir cinq fermetures de maintenance sur des slots distincts. Créer une version valide avant de verrouiller 15 opérations, sans conflit avec les maintenances.
- Déclarer les alternatives, branches de gamme, délais, phases autonomes, réglages et états de départ dans le manifeste. Réserver au moins une opération mobile hors gel et un couple A/B pour la sélection partielle. Vérifier avant les essais que l’initialisation respecte les contraintes. Les variantes impossibles sont des copies isolées.
- Calculer par section et agréger les preuves. La vue opérationnelle cible une section à la fois. La deuxième éprouve la portée et les ressources partagées. Aucune exigence d’optimisation globale multisite.
- Même profil, graine et version de générateur doivent reproduire le contenu métier. Vérifier cardinalités et références avant chronométrage. Une base réutilisée ne doit pas cumuler les mêmes données. Le générateur initial à quatre opérations par OF ne suffit pas pour ATELIER.

## Cas à raccorder aux suites

| Code | Fiche | Résultat discriminant |
|---|---|---|
| GAM-02 | [Opérations réelles et gammes figées](../missions/MES-018.md) | Un OF de quatre opérations restitue quatre identités et 39 600 s de travail. |
| CHG-02 | [Charge unique et reste à faire](../missions/MES-019.md) | 100 pièces à 3 600 s pour dix donnent 36 000 s de marche jusque dans le worker. |
| SNP-02 | [Photographie APS construite par le serveur](../missions/MES-020.md) | La même révision produit les mêmes entrées métier. Aucun corps client ne remplace la gamme. |
| OPT-04 | [Contraintes machines et précédences CP-SAT](../missions/MES-021.md) | Le solveur respecte les créneaux, alternatives, dépendances et réglages voisins. |
| HUM-02 | [Personnel par phase et par plage](../missions/MES-022.md) | Les plafonds 8, 5 et 2 restent locaux à chaque plage et à chaque groupe. |
| PRI-02 | [Priorités, stabilité et objectifs explicables](../missions/MES-023.md) · [Preuve locale en revue](MES-023-preuve.md) | Les urgences respectent les protections et chaque compromis est quantifiable. |
| VER-02 | [Vérification indépendante des solutions](../missions/MES-024.md) · [Preuve locale en revue](MES-024-preuve.md) | Le contrôleur bloque tout plan qui enfreint une contrainte de la photographie d’origine. |
| ENG-02 | [Engagement depuis le résultat persisté](../missions/MES-025.md) · [Preuve locale en revue](MES-025-preuve.md) | La sélection exacte est revalidée en base et engagée une seule fois. |
| ADM-02 | [Administration, accès local et saisie d’atelier](../missions/MES-026.md) · [Preuve locale en revue](MES-026-preuve.md) | Un administrateur configure un atelier et libère un OF sans SQL manuel. |
| GNT-02 | [Gantt interactif, déplacements et SSE](../missions/MES-027.md) · [Preuve locale en revue](MES-027-preuve.md) | Deux sessions convergent après une translation stricte, un conflit et une reconnexion. |
| CMP-02 | [Scénarios, explications et restauration](../missions/MES-028.md) · [Preuve locale en revue](MES-028-preuve.md) | L’ordonnanceur compare, confirme une sélection et prépare une restauration depuis le navigateur. |
| E2E-02 | [Parcours industriel automatisé](../missions/MES-029.md) · [Preuve locale en revue](MES-029-preuve.md) · [Runbook](../exploitation/e2e-02-runbook.md) | Deux navigateurs traversent le système réel, y compris calcul, conflit et redémarrage. |
| PERF-02 | [Mesure de charge et reprise en environnement isolé](../missions/MES-030.md) · [Preuve locale avec écarts bloquants](MES-030-preuve.md) | Mesurer le trajet complet de 1 000 opérations et vérifier une restauration isolée. |
| REC-02 | [Recette préalable au pilote en parallèle](../missions/MES-031.md) · [Preuve candidate](MES-031-preuve.md) · [Matrice](bilans/REC-02-traceabilite.md) | Dossier versionné avec preuves absentes visibles ; avis suspendu tant que PERF-02 et les compléments OPS-02 sont ouverts. |
| OPS-02 | [Reprise isolée](../missions/MES-030.md) · [Preuve locale réussie](MES-030-preuve.md) | RPO et RTO réellement mesurés, versions intactes, aucun effet rejoué deux fois. |

## Règles d’interprétation

Chaque ligne exige un cas positif, le refus ou cas limite pertinent et une observation indépendante. Comparer nombres d’OF, durées et affectations, jamais seulement le statut HTTP. Une exécution factice ou une suite sans base ne prouve pas une intégration PostgreSQL. Un résultat sous limite de temps et une preuve d’optimalité sont comptés séparément. Un test local ne remplace ni la mesure sur matériel de référence ni la décision humaine.
