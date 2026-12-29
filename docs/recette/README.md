# Catalogue de recette

Les contrôles Node, les tests de paquets et les essais PostgreSQL apportent des preuves complémentaires. Pour le lot 2, lire [les jeux et le protocole](lot-2.md), puis compléter [la preuve de livraison](preuve.md). Les tableaux définissent les résultats à démontrer et ne constituent pas une recette signée.

## Intégration industrielle

| Cas | Observation attendue |
|---|---|
| GAM-02 | [MES-018](../missions/MES-018.md) · [Preuve locale](MES-018-preuve.md) · Un OF de quatre opérations restitue quatre identités et 39 600 s de travail. |
| CHG-02 | [MES-019](../missions/MES-019.md) · 100 pièces à 3 600 s pour dix donnent 36 000 s de marche jusque dans le worker. |
| SNP-02 | [MES-020](../missions/MES-020.md) · [Preuve locale initiale](MES-020-preuve.md) · La même révision produit les mêmes entrées métier. Aucun corps client ne remplace la gamme ; les effets temporels sont raccordés en MES-021. |
| OPT-04 | [MES-021](../missions/MES-021.md) · [Preuve locale](MES-021-preuve.md) · Le solveur respecte les créneaux, alternatives, dépendances et réglages voisins ; engagement encore interdit. |
| HUM-02 | [MES-022](../missions/MES-022.md) · Les plafonds 8, 5 et 2 restent locaux à chaque plage et à chaque groupe. |
| PRI-02 | [MES-023](../missions/MES-023.md) · [Preuve locale en revue](MES-023-preuve.md) · Les urgences respectent les protections et chaque compromis est quantifiable. |
| VER-02 | [MES-024](../missions/MES-024.md) · Le contrôleur bloque tout plan qui enfreint une contrainte de la photographie d’origine. |
| ENG-02 | [MES-025](../missions/MES-025.md) · [Preuve locale en revue](MES-025-preuve.md) · La sélection exacte est revalidée en base et engagée une seule fois. |
| ADM-02 | [MES-026](../missions/MES-026.md) · [Preuve locale en revue](MES-026-preuve.md) · Un administrateur configure un atelier et libère un OF sans SQL manuel. |
| GNT-02 | [MES-027](../missions/MES-027.md) · Deux sessions convergent après une translation stricte, un conflit et une reconnexion. |
| CMP-02 | [MES-028](../missions/MES-028.md) · L’ordonnanceur compare, confirme une sélection et prépare une restauration depuis le navigateur. |
| E2E-02 | [MES-029](../missions/MES-029.md) · [Preuve locale en revue](MES-029-preuve.md) · Deux navigateurs traversent le système réel, y compris calcul, conflit et redémarrage. |
| PERF-02 | [MES-030](../missions/MES-030.md) · [Preuve locale avec écarts bloquants](MES-030-preuve.md) · Objectifs non tenus et matrice incomplète. |
| REC-02 | [MES-031](../missions/MES-031.md) · [Preuve candidate](MES-031-preuve.md) · [Matrice suspendue](bilans/REC-02-traceabilite.md) · Les preuves absentes restent visibles et PIL-01 demeure en attente. |
| OPS-02 | [MES-030](../missions/MES-030.md) · [Preuve locale réussie](MES-030-preuve.md) · Reprise physique locale avec RPO/RTO mesurés et absence de double effet. |

## Cas métier et techniques

| Cas | Situation et résultat attendu |
|---|---|
| OF-01 | Clore puis réutiliser un numéro source sans séquence. Deux historiques distincts. Refuser un doublon actif et une transition interdite. Réviser une gamme après libération sans modifier l’OF. |
| CHG-01 | Rejouer le tableau de [calcul de charge](../specs/metier.md). Refuser ratio nul, négatif, absent ou unité ambiguë. Compter une quantité une seule fois après découpage. |
| CAL-01 | Deux plages adjacentes, maintenance chevauchante, changement de cycle, jour férié, minuit et changements d’heure Europe/Paris. Vérifier durées UTC et capacité parallèle. Une pause permise traverse la fermeture, une tâche continue attend. |
| PRO-01 | Deux heures de travail démarrées à 16 h. Fermeture de 17 h à 8 h. À 8 h il reste une heure. Contrôler aussi le délai externe d’une heure et le reste saisi. |
| HUM-01 | Trois machines, deux personnes, trois travaux d’une heure à 6 h. Deux départs à 6 h et le troisième à 7 h. Tester groupe partagé, zéro, donnée absente et marche autonome. |
| SEQ-01 | Prédécesseur impossible, délai minimal, insertion qui rallonge le réglage suivant, opération sans durée ou sans ressource. Rejet expliqué, sans date inventée. |
| PRI-01 | Inverser les poids ou l’ordre de deux critères et justifier le résultat en français. Préserver en-cours et verrous. Date absente, risque, ancienneté et UUID testés. |
| HOR-01 | Tester 24 h et 72 h à une seconde près, un segment à cheval et le passage dans le gel pendant une simulation. Bloquer les déplacements interdits. |
| OPT-01 | [Cas discriminant](../../examples/solver.json). Tous les travaux sont obligatoires et disponibles à zéro, sans réglage. Une machine, horizon 7 200 s. Minimiser la somme des retards pondérés. La référence par priorité A puis B donne 5 400 s pondérées. B puis A donne zéro. Le solveur doit trouver et prouver le minimum sur ce cas. |
| OPT-02 | Rejouer deux fois le même instantané à budget déterministe. Comparer toutes les sorties métier. Tester budget épuisé avec et sans solution, modèle impossible et solution volontairement invalide. |
| OPT-03 | Une panne, une urgence et des heures supplémentaires en variantes indépendantes. Contrôler motifs, contraintes, objectifs et preuves de statut. Aucun effet engagé. |
| GNT-01 | Déplacer deux segments avec un même delta. Tester les mêmes intervalles et écarts, refus d’un changement de durée, ressource ou quantité et refus intégral sur collision. Clavier et API directe. |
| TX-01 | Deux sessions PostgreSQL disputent un slot vide. Une seule réservation réussit. Tester aussi deux slots autorisés mais un seul opérateur, double application, ajout d’une maintenance concurrente et répétition de clé. |
| SEL-01 | B suppose que A libère son créneau. Appliquer B seul échoue sans mutation. Confirmer A et B ensemble si faisable. Vérifier que les OF ignorés conservent leurs segments. |
| SIM-01 | Deux brouillons simultanés. Changer une donnée pertinente dans la même seconde. Rejeter le brouillon touché. Abandonner l’autre sans mutation. |
| JOB-01 | Arrêter le worker avant puis après persistance. Reprendre le bail, refuser une écriture tardive et conserver un seul résultat. Tester l’annulation. |
| HIS-01 | Relire chaque version après déplacement, verrou et application. Restaurer une version valide par un nouvel engagement. Refuser si une maintenance est apparue. |
| SSE-01 | Deux utilisateurs, coupure, doublon, curseur expiré, retrait de droit et glissement en cours. Convergence des versions et absence d’information hors portée. |
| SEC-01 | Tester authentification locale, MFA admin, refus par défaut et portées. Vérifier que le rôle applicatif ne peut modifier ni effacer le journal. |
| CMP-01 | Comparer les indicateurs calculés à la main avec les écarts affichés, y compris OF multisegment, échéance absente et capacité nulle. |
| GEN-01 | Même graine, même fichier. Vérifier les références, les quantités et les contraintes. Enrichir les profils avec saturation, pannes, urgences, changements de série et charge variable. |
| PERF-01 | Mesurer les cibles ci-dessous, y compris profil saturé et exécutions concurrentes. |
| OPS-01 | Restaurer une sauvegarde isolée, exercer le retour applicatif et mesurer les interruptions. |
| PIL-01 | Rejouer les mêmes journées sur les deux outils. Recueillir l’avis des ordonnanceurs, les écarts de retards, la stabilité et les corrections manuelles. |

## Données synthétiques et cibles provisoires

`node scripts/generate.mjs 42 1000` écrit 1 000 opérations sur la sortie standard. Indiquer la graine entière non signée puis le nombre d’opérations. Les temps des exemples sont en secondes relatives à leur origine UTC. Les groupes sont partagés par les postes de la même cellule. Ce jeu de départ génère des demandes de production avec dépendances, horaires et indisponibilités. Il ne valide ni le modèle final ni la représentativité d’un atelier.

Tester jusqu’à 5 000 OF, 20 000 opérations, 200 ressources, 500 OF dans une section, 5 000 segments visibles et 30 à 90 jours. Mesurer effectif simultané et matériel. Les objectifs p95 proposés couvrent la lecture API sous 500 ms, vue initiale sous 2 s, interaction locale sous 200 ms, mutation sous 1 s et simulation de 1 000 opérations sous 60 s. Préciser le nombre d’essais, la mise en chauffe, le taux de solutions réalisables, la borne et l’écart d’optimalité. Le délai ne garantit aucune preuve d’optimalité globale.
