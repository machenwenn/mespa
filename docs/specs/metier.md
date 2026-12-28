# Données industrielles et calculs

## REQ-OF-001 à 004 · Identité, références et libération

UUID interne immuable par OF. Référence externe indépendante avec source, numéro, séquence éventuellement absente, date d’observation et intervalle de validité. Pour une même source et un même site, empêcher deux références actives identiques, y compris sans séquence. Réutiliser un numéro après clôture sans renommer les archives. Un import rejeté ne laisse aucune référence partielle.

États du parcours manuel · `DRAFT → RELEASED → IN_PROGRESS → COMPLETED → CLOSED → ARCHIVED`. Une reprise externe peut entrer en `IMPORTED` avant libération. Annulation motivée avant clôture, avec contrôle d’avancement et historique, puis archivage. Les transitions illégales sont refusées. Clôture et corrections exigent droit et motif.

La libération fige la révision article, la gamme et sa version, le graphe acyclique des opérations, quantités, unités, réglages, démarrages, temps bruts, référence de quantité, efficience brute et normalisée, besoins humains, ressources éligibles, délais et version de calcul. Une modification ultérieure du référentiel ne réécrit jamais cette version. Distinguer l’opération vivante, l’instantané de libération, les données d’entrée du calcul et les segments proposés ou engagés.

## REQ-CALC-001 et 002 · Charge

`charge = réglage + démarrage + (quantité / quantitéDeRéférence) × tempsBrut / efficience`

Le temps brut est celui de la quantité de référence. Le calcul utilise des rationnels décimaux et des durées finales en secondes entières. Pour le solveur, la durée totale est arrondie à la seconde supérieure une seule fois, puis les secondes sont réparties sans perte entre réglage, démarrage et marche ; la marche reçoit le solde d’arrondi. Tout dépassement de la capacité entière sûre est refusé. Rejeter une quantité de référence ou une efficience absente, non positive ou non finie, ainsi que les unités ambiguës. Convertir les pourcentages déclarés à l’entrée. Un ratio 1,10 vaut 110 %. Ne jamais déduire une unité de l’ordre de grandeur : toute conversion directe ou inverse doit être déclarée dans `quantityConversions`.

`calculerChargeDetaillee` retourne le total, le détail des phases, le reste, son origine et la version de règle. Une `derivedRunSeconds` facultative doit concorder avec la marche calculée et n’est jamais additionnée au temps brut. La règle courante `CHG-02-rationnel-v1` est portée par `engine.chargeRule`. Une ancienne photographie reste lisible, mais le worker refuse `charge-rule-stale` et la prévisualisation comme l’application refusent `VERSION_STALE` jusqu’à un recalcul explicite.

| Quantité / référence | Temps brut | Réglage + démarrage | Ratio | Charge attendue |
|---|---:|---:|---:|---:|
| 20 / 10 | 3 600 s | 1 800 + 0 s | 0,80 | 10 800 s |
| 20 / 10 | 3 600 s | 1 800 + 0 s | 1,00 | 9 000 s |
| 20 / 10 | 3 600 s | 1 800 + 0 s | 1,10 | 8 346 s |
| 20 / 10 | 3 600 s | 1 800 + 0 s | 3,00 | 4 200 s |
| 5 / 10 | 3 600 s | 600 + 120 s | 1,00 | 2 520 s |

Le réglage dépend éventuellement du produit précédent. Une insertion doit encore laisser assez de temps pour le réglage du successeur. Ne pas facturer un second réglage après une simple fermeture. Une dérogation liée à la reprise doit être explicite.

## REQ-RES-001, REQ-CAL-001 et REQ-CAP-001 · Ressources

Un site contient des sections, chaque machine ou poste porte un code unique par site, des dates d’activité, des groupes d’éligibilité et une ou plusieurs unités de capacité. Représenter chaque unité planifiable par un slot. Un groupe d’alternatives n’ajoute aucune capacité aux machines qu’il contient.

Un brouillon de gamme peut référencer des slots directs et des groupes du même site. Le serveur contrôle ces références par contraintes PostgreSQL et résout l’union des membres à la publication. Cette union est matérialisée dans les slots de la gamme avant son passage immuable. Les changements ultérieurs du groupe ne réécrivent ni la gamme publiée ni les instantanés des OF. Un groupe vide ne satisfait pas l’exigence d’au moins une alternative.

Une affectation datée sélectionne un calendrier, ses cycles et ses plages. Refuser les affectations contradictoires. Les exceptions datées priment sur le cycle. Soustraire l’union des fermetures et maintenances une seule fois. Capacité calendaire = somme des secondes ouvertes par slot. Si un facteur de disponibilité est activé, expliciter les plages indisponibles pour que le solveur et la vue de charge concordent. Ne pas réappliquer l’efficience de production ni déduire le facteur de l’OEE.

Stockage `timestamptz`, échanges ISO 8601 avec décalage explicite, affichage dans le fuseau IANA du site (`Europe/Paris` pour le jeu de recette). Résoudre chaque horaire dans le fuseau du site avant conversion en UTC. Rejeter une heure locale inexistante et exiger le décalage pour une heure ambiguë. Utiliser des bornes [début, fin[. Affecter une équipe de nuit à sa date locale de début.

Une opération interruptible peut traverser le temps non ouvré via plusieurs segments, sans entrelacement sur son slot. Un segment est continu, de durée positive égale à la différence de ses bornes. La somme des durées égale la charge restante. Agréger la quantité au niveau de l’opération. Une opération non interruptible exige une fenêtre continue.

## REQ-HUM-001 · Effectif agrégé

Un groupe de personnel possède un effectif entier disponible par plage. Un même groupe peut couvrir plusieurs postes. Pour chaque intervalle entre deux changements, la somme des besoins simultanés du groupe ne peut dépasser l’effectif. Déclarer séparément les besoins de réglage, démarrage et marche, y compris zéro pour une phase autonome. Sur trois machines avec deux personnes, deux réglages simultanés sont possibles si chacun mobilise une personne. La marche autonome libère ensuite ces personnes.

Aucune identité ni compétence individuelle. Zéro disponible bloque une demande positive. Sur le périmètre pilote, une donnée obligatoire manquante produit `WORKFORCE_UNKNOWN`. Pour une extension explicitement désactivée, afficher « non suivi » et conserver cette information dans le scénario.

Les affectations de personnel sont résolues dans le fuseau du site en UTC `[début, fin[`. Les exceptions `closure` et `maintenance` priment sur le cycle ; leurs ouvertures sont intersectées avec les effectifs datés. Sans affectation, les plages d’effectif sont effectives directement. Les chevauchements ambigus, effectifs négatifs ou fractionnaires sont refusés. Les segments historisés et actifs conservent leur répartition de phases ; une réservation avec besoins humains mais sans répartition explicite n’est pas exécutable. Les groupes partagés ne sont exposés que dans les sections autorisées.

## REQ-PROG-001 · En-cours et sous-traitance

Saisir quantités conformes, état, horodatage et reste à faire éventuel. Priorité au reste à faire validé entier et horodaté, puis à la quantité restante avec phases déjà réalisées déduites. À défaut, retrancher uniquement le travail effectivement consommé sur l’union des plages réellement ouvertes, pauses et chevauchements exclus. Marquer l’estimation et son origine. Persister séparément `reste_a_faire`, `computed_remaining_seconds` et `remaining_origin`, avec la version optimiste de l’opération et le motif de correction. Ne pas retrancher deux fois le réalisé. Un reste nul confirmé écarte le job correspondant. Ne pas libérer automatiquement une machine encore déclarée occupée si le reste devient incertain : tant que l’occupation est incertaine, la réservation conservative et son origine explicite sont conservées. Un avancement supérieur au lot, un UUID source absent ou une donnée de progression incohérente est refusé avec un code stable, sans durée de remplacement.

Pour la sous-traitance simplifiée, utiliser un délai fixe paramétrable entre deux opérations, valeur initiale proposée de 3 600 s écoulées. Afficher la barre distinctement sans imputer du temps machine ou humain interne. Garder séparés le délai entre tâches et une future opération externe consommant une ressource.
