# APS · optimisation à capacité finie

**Critère de livraison.** Le premier parcours de bout en bout doit exécuter un solveur, comparer son résultat à une référence, expliquer les décisions et faire vérifier le plan par un validateur indépendant. Une heuristique gloutonne ne suffit pas à accepter le jalon.

## REQ-APS-001 et 002 · Entrées et contraintes

Un calcul reçoit une photographie cohérente, versionnée et immuable. Inclure date de référence, fuseau, horizon, sections, OF, état d’avancement, délais, précédences, durées par phase, éligibilité, plages et exceptions, slots, effectifs partagés, changements de série, réservations externes, versions du plan, verrous, paramètres et hypothèses. Inclure les prédécesseurs hors section comme bornes fixes ou signaler leur date manquante. Refuser un cycle. Capturer l’empreinte sur une sérialisation canonique, les versions du moteur, du modèle et du profil, la graine et le budget.

Contraintes dures communes au solveur, au Gantt et à l’engagement :

- Opérations commencées épinglées à leur ressource et à leur progression. Respecter les placements verrouillés, le gel et le travail hors sélection. Un conflit entre contraintes doit être expliqué.
- Fin du prédécesseur augmentée du délai minimal au plus égale au début du successeur. Contrôler aussi les délais maximaux configurés. Si une opération n’est pas placée, ses successeurs dépendants restent en attente.
- Une affectation éligible par opération placée, fenêtres autorisées, durée utile conservée, aucun chevauchement par slot, besoins humains cumulés par phase et groupe. Vérifier les réglages des deux voisins après toute insertion.
- Un placement finit dans l’horizon. Une échéance dépassée produit un retard mesuré, sauf engagement contractuel explicitement déclaré dur. Aucun raccourcissement artificiel pour faire rentrer le travail.

## REQ-APS-003 · Priorités configurables et explicables

| Rang initial | Règle | Interprétation |
|---|---|---|
| 1 | Opérations commencées | Immobiliser avant le calcul |
| 2 | Verrous manuels | Immobiliser le placement conservé |
| 3 | Urgence déclarée | Priorité métier avec motif, auteur et validité |
| 4 | Risque de retard | Marge restante croissante, négative d’abord |
| 5 | Échéance | Date de livraison la plus proche |
| 6 | Ancienneté | OF le plus ancien en premier |

Départage final stable par UUID. Proposition de marge initiale = échéance moins fin au plus tôt de la chaîne restante, selon calendriers et délais, avant contention avec les autres OF. Sans échéance, placer les critères de marge et de date en dernier dans leur classe. Conserver la date de création d’origine pour l’ancienneté. Afficher les valeurs et unités qui ont départagé deux OF.

Les rangs 1 et 2 sont des protections. Un profil de section versionné permet de réordonner les critères métier 3 à 6, d’activer des critères et de paramétrer les pénalités. Autorisation dédiée, aperçu sur un cas connu et audit à chaque changement. Montrer les écarts entre ordre préféré et résultat optimisé avec la contrainte ou le compromis observé. Une urgence ne lève aucun verrou.

## REQ-APS-004 et 005 · Modèle et reproductibilité

**Moteur retenu** · OR-Tools CP-SAT dans un processus Python isolé, piloté par le worker Node.js. Le prototype et l’adaptateur du lot 1 constituent la base. [MES-021](../missions/MES-021.md) industrialise les machines et précédences, [MES-022](../missions/MES-022.md) et [MES-023](../missions/MES-023.md) complètent les capacités et objectifs. [MES-024](../missions/MES-024.md) vérifie la sortie contre les entrées industrielles d’origine.

1. Convertir en secondes relatives à une origine stable. Modéliser placement optionnel, intervalles alternatifs par slot, contraintes d’exclusion et capacité cumulative humaine variable. Une fermeture peut produire des segments sur une même machine selon la politique de pause. Éviter une variable par seconde et par machine.
2. Construire une solution de référence déterministe par premier créneau faisable, fin la plus proche puis ressource stable. L’utiliser comme point de comparaison et, si possible, comme suggestion initiale.
3. Pour l’objectif lexicographique à calibrer avec l’atelier, minimiser les OF incomplets par classe de priorité, puis le retard pondéré, les déplacements en zone limitée, le coût des changements de série et enfin la fin du dernier OF. Comparer sur une même sélection. Ne pas améliorer artificiellement le retard en laissant des OF sans date. Exposer les contributions, les poids et la priorité de chaque objectif. Les poids internes à un niveau ne doivent pas annuler un niveau supérieur.
4. Retourner `OPTIMAL` uniquement avec preuve sur tous les objectifs, `FEASIBLE` pour une solution vérifiée sans preuve d’optimalité, `INFEASIBLE` pour une impossibilité démontrée du modèle et `UNKNOWN` si aucune conclusion. Un OF non placé dans une solution partielle ne prouve pas l’infaisabilité globale. Distinguer également refus d’entrée, échec et annulation. Sous limite de temps, afficher meilleure solution vérifiée, borne et écart si disponibles. Un résultat inconnu sans solution ne peut être engagé.
5. Pour la recette, fixer versions, ordre des entrées, graine, nombre de threads et budget déterministe. Canoniser les ex æquo et comparer affectations, dates, segments, statuts et raisons. Mesurer séparément la limite de temps réel. En exploitation conserver le résultat exact et les paramètres, sans promettre une reproduction bit à bit sous interruption temporelle.

### Déclinaison industrielle MES-021

Le format `mespa-industrial-v1` est distinct des petits cas historiques et sans repli implicite. Il conserve les UUID, secondes relatives, phases, fenêtres, éligibilités, précédences min/max, bornes externes, profils, paramètres et réservations. CP-SAT utilise des intervalles optionnels par fenêtre, une enveloppe anti-entrelacement par opération et slot, et un circuit de voisin immédiat pour les réglages ; aucune variable binaire par seconde n'est créée.

Depuis MES-029, une réservation distingue `setupSeconds`, réglage observé et figé, de `baseSetupSeconds`, base métier facultative utilisée pour calculer le réglage après changement de voisin. Le worker renseigne les deux depuis la photographie ; à défaut, l’ancienne valeur sert de repli pour les cas historiques. Les validateurs Node, domaine et Python appliquent la même règle et ne modifient jamais les phases figées pour faire accepter un résultat.

Les segments retournés sont ordonnés, indexés et porteurs de leur ressource et de leurs phases. `allowPartial` rend le placement partiel explicite et les OF incomplets précèdent le retard dans l'objectif. `solutionKind` distingue optimum complet, optimum partiel, impossibilité dure et recherche indéterminée, séparément du statut CP-SAT et de la borne.

À la clôture de MES-021, les contraintes non modélisées sont listées dans `unsupportedConstraints`, notamment les effectifs par phase et les restes sans répartition démontrable. La preuve porte uniquement sur `supported-constraints`. Le modèle et les règles de retour arrière sont actés dans l'[ADR 0035](../decisions/0035-contraintes-cpsat.md).

### Déclinaison industrielle MES-022

Les intervalles optionnels de phase sont synchronisés avec les fragments et le slot. Une cumulative par groupe utilise des indisponibilités fixes égales à la différence entre le plafond maximal et la capacité locale ; les trous de calendrier bloquent toute demande positive. Les capacités nulles, besoins nuls et données inconnues restent distincts. Les réservations fixes portent leurs phases et participent une seule fois au cumul.

La sortie `workforce` expose par groupe le pic et, par intervalle élémentaire, la demande, la part déjà engagée, la disponibilité, le déficit et le caractère contraignant. Les motifs `WORKFORCE_CAPACITY` et `WORKFORCE_UNKNOWN` identifient le groupe et la phase. Python et Node recalculent ces projections depuis les entrées. Un besoin agrégé positif sans phases est refusé au lieu d'être appliqué à tout le segment ; un besoin nul explicite ne consomme aucune capacité. `workforce-phases` n'est plus déclaré non pris en charge ; les autres limites explicites demeurent. L'engagement reste interdit avant MES-023 et MES-024 selon l'[ADR 0036](../decisions/0036-personnel-phases.md).


### Déclinaison industrielle MES-023

Les profils de section sont immuables et versionnés. Les rangs 1 `started` et 2 `locked` sont des protections ; les quatre critères métier des rangs 3 à 6 sont réordonnables et activables, avec des poids entiers bornés. La publication est conditionnelle à la dernière version, idempotente, auditée et sans effet sur les photographies ou brouillons antérieurs. Les routes de lecture, publication et aperçu sur deux OF sont décrites dans [le contrat API](api.md) et l'[ADR 0037](../decisions/0037-priorites-stabilite.md).

Pour un critère de rang `r` de 3 à 6, la conversion documentée est `contribution = valeur normalisée (0…100) × poids (0…100) × (7 − r)`. Le critère d'urgence est en outre multiplié par son poids d'urgence ou d'hypothèse et n'est actif qu'avant expiration. Le score est plafonné à 1 000 000 et le poids solveur vaut `max(1, score)`. La classe est le premier critère activé de rang au moins 3 à valeur positive, sinon `standard`. L'ordre de départ suit les rangs et valeurs brutes ; le score borné alimente le poids solveur, sans constituer une optimalité globale.

Les zones initiales sont gelée `[0, 86400[`, limitée `[86400, 259200[` et libre à partir de `259200` secondes. Les seuils 43200/172800 sont également recettés. La zone la plus restrictive des anciens et nouveaux segments s'applique. Les références actives conservent slot, dates et phases ; encours, verrous, engagements externes et segments touchant le gel sont fixes. Le solveur ne crée pas de nouvelle affectation dans le gel. La commande initiale manuelle explicite et confirmée reste distincte et revalide toutes les contraintes. Un verrou incompatible avec une maintenance produit `LOCK_CONFLICT` sans suppression de la réservation.

Les cinq niveaux lexicographiques sont : nombre **non pondéré** d'OF incomplets par classe, retard pondéré en secondes par OF, pénalités de mouvement dans la zone limitée, coût des réglages, puis makespan. Une passe technique par classe est possible. Dans la zone limitée, une opération changée coûte 1, un changement de slot 10 et le décalage absolu s'ajoute en secondes, avant application du poids du niveau. Les passes partagent le budget global et déterministe ; seule une valeur prouvée est figée. La première recherche est hintée par la photographie de référence ; après chaque valeur prouvée, la passe suivante reçoit la dernière solution CP-SAT complète afin que les hints ne contredisent pas les contraintes déjà figées. `OPTIMAL` global exige toutes les passes prouvées. Une solution interrompue reste `FEASIBLE` avec niveau, borne, écart et temps ; une passe terminale sans solution conserve `status: UNKNOWN` et `value: null` sans effacer la meilleure solution précédente, tandis qu'une absence de solution globale reste `UNKNOWN` avec valeurs nulles.

Chaque passe expose `value`, `referenceValue`, `status`, `bound`, `optimalityGap`, `level` et `pass`, ainsi que `class` pour les OF incomplets. La référence vaut zéro explicitement pour une classe complète. Les explications par OF distinguent rang de départ, rang optimisé, écart à la référence, retard et contrainte active ; les pénalités de stabilité détaillent opération, slot et décalage. Python et Node recalculent ces valeurs indépendamment. La portée du prototype reste `supported-constraints` ; le worker ne persiste un candidat qu’après le contrôle VER-02 sur la photographie originale, en portée `original-snapshot` ([ADR 0038](../decisions/0038-verification-originale.md)). `engagementAllowed` du cas solveur reste `false` et ne doit pas être confondu avec la candidature du résultat.

### Vérification originale · VER-02

Le contrôleur pur compare la sortie brute à `SimulationInput`, sans reconstruire celle-ci depuis le cas Python. Il recalcule les charges, segments complets, calendriers et hypothèses, précédences et bornes externes, phases, réglages, interruptions, effectifs, verrous, stabilité, priorités et indicateurs. Les violations sont ordonnées et portent entité, intervalle, valeurs attendue/observée, version du contrôleur et empreintes. Les profils et zones sont résolus par section.

La preuve distingue validité physique, complétude, statut déclaré et candidature à l’engagement. `optimalityCertified` reste `false` : le contrôle de faisabilité ne certifie pas la preuve mathématique d’optimalité. Un partiel physiquement valide peut être accepté comme diagnostic mais reste non engageable. `UNKNOWN`, `INFEASIBLE`, une preuve absente ou une contrainte non prise en charge sont refusés.

Le worker conserve le résultat refusé et sa preuve, marque le job `FAILED` sans reprise automatique de la même incohérence et écrit l’audit corrélé `simulation.verification.refused`. Aucun jeton, segment actif ou événement d’engagement n’est créé. Preview et apply relisent la preuve stricte, sa version, sa portée `original-snapshot` et les empreintes exactes dans leur transaction. Les anciens résultats restent lisibles mais ne sont pas engageables sans nouvelle vérification.

## REQ-APS-006 à 008 · Scénarios et explications

Plusieurs scénarios par périmètre et auteur. Séparer l’état du job, le statut solveur et le cycle `DRAFT → APPLIED | DISCARDED | STALE`. Aucun calcul ne modifie les engagements. Une variante référence son parent et liste ses hypothèses. La sélection puis l’application obéissent au [protocole transactionnel](planning.md).

Pour chaque opération exposer la ressource, la première date admissible, le choix retenu, les facteurs déterminants, le détail des pénalités et les alternatives observées. Distinguer un conflit vérifié d’une préférence de l’objectif. Une cause non démontrée doit rester qualifiée d’hypothèse. Si nécessaire rejouer une variante contrôlée et signaler son budget.

Associer des paramètres, des identifiants de contraintes et une clé de traduction aux codes stables `UNESTIMATED_OPERATION`, `NO_ELIGIBLE_RESOURCE`, `RESOURCE_CAPACITY`, `CALENDAR_CAPACITY`, `WORKFORCE_CAPACITY`, `WORKFORCE_UNKNOWN`, `PREDECESSOR_NOT_SCHEDULABLE`, `OUTSIDE_HORIZON`, `LOCK_CONFLICT`, `FROZEN_WINDOW`, `SETUP_CONFLICT`, `LATE`, `OBJECTIVE_TRADEOFF` et `TIME_LIMIT`. Une opération non placée doit toujours avoir une raison exploitable.

## REQ-APS-009 · Comparaison visuelle

Superposer les segments modifiés à la référence ou synchroniser deux Gantt. Filtrer par OF, machine et motif. Utiliser une légende textuelle pour créé, déplacé, inchangé et non placé. Afficher paramètres et différences d’entrées. Signaler des périmètres différents et désactiver les classements trompeurs.

Comparer le nombre d’OF incomplets, les retards positifs cumulés et maximaux par OF terminé dans la simulation, les urgences en retard, la charge par capacité ouverte, les pics humains, le nombre et la durée des réglages, les opérations déplacées par horizon et la somme des décalages absolus. Compter une opération multisegment une seule fois. Indiquer « non calculable » si le dénominateur est nul. Afficher durée de calcul, état et écart d’optimalité séparément des indicateurs de production.

Depuis CMP-02, la comparaison exige aussi la même empreinte métier et réserve les classements aux résultats `OPTIMAL` ou `FEASIBLE` avec vérification `ACCEPTED`. `UNKNOWN`, `INFEASIBLE` et une preuve refusée restent des diagnostics : ils ne produisent ni segments de substitution, ni différences, ni indicateurs de plan. Les OF sans échéance sont comptés séparément des OF incomplets et exclus du calcul de retard. Les ratios de charge dont la capacité ouverte est nulle ou absente sont non calculables, jamais égaux à zéro par convention. Le détail des règles est dans l’[ADR 0042](../decisions/0042-scenarios-comparaison.md).
