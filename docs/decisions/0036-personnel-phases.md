# ADR 0036 · Personnel agrégé par phase et par plage

- **Date** : 2026-12-28
- **Statut** : acté pour MES-022, preuve technique en revue ; engagement industriel toujours interdit
- **Lié à** : MES-022, HUM-02, ADR 0017, ADR 0031, ADR 0034 et ADR 0035

## Problème observable

La photographie transportait les besoins `setup`, `startup` et `run` ainsi que les plages d’effectif, mais le worker les déclarait non prises en charge. CP-SAT ne créait aucun intervalle humain : toutes les opérations pouvait donc commencer simultanément, y compris avec un groupe à capacité nulle. Le vérificateur Node remettait `workforcePools` à vide et le domaine appliquait le besoin de marche à tout le segment, y compris pendant le réglage. Les réservations fixes n’avaient pas de répartition temporelle démontrable.

## Options évaluées

| Option | Avantages | Coûts et risques | Décision |
|---|---|---|---|
| Conserver le maximum global des effectifs | Modification minime | Autorise des dépassements dans les plages basses et mélanger les groupes | Rejetée |
| Une variable binaire par seconde et par groupe | Capacité variable directe | Explosion mémoire et temps de calcul, contraire à l’ADR 0035 | Rejetée |
| Intervalles optionnels de phase et cumulative par groupe avec indisponibilités fixes | Secondes entières, preuve CP-SAT, capacité locale et groupes indépendants | Double validation et explications à maintenir | Retenue |
| Déduire les phases des réservations fixes | Anciennes données immédiatement exécutables | Inventerait des consommations humaines et fausse les cumuls | Rejetée ; répartition explicite exigée |

## Décision

Le format `mespa-industrial-v1` conserve ses identifiants et devient capable de modéliser le personnel sans repli vers le cas historique. Chaque fragment de travail contient des intervalles optionnels `setup → startup → run → unallocated`. Leur présence est liée au fragment et au slot, leur somme conserve chaque phase et leur ordre est global à l’opération. Le réglage et le démarrage ne sont donc comptés qu’une fois, même après une reprise. Une opération continue conserve une fenêtre continue ; une opération interruptible peut s’arrêter à une borne de capacité. Les fragments adjacents sont fusionnés dans la sortie métier.

Pour chaque groupe `g`, soit `M = max(capacités connues de g)`. Sur un intervalle élémentaire de capacité locale `c`, une indisponibilité fixe de demande `M − c` est ajoutée à la cumulative de capacité `M`. À tout instant de cet intervalle, la contrainte équivaut à :

```text
somme(des demandes de g) + (M − c) ≤ M  ⇔  somme(des demandes de g) ≤ c
```

Hors plage connue, l’indisponibilité vaut `M` et bloque toute demande positive. Sans aucune plage connue, `M` est le plus grand besoin positif du groupe, ce qui conserve le diagnostic `WORKFORCE_UNKNOWN` sans créer de capacité. Si toutes les capacités connues sont nulles, `M = 0` et la cumulative de capacité nulle refuse explicitement toute demande positive. Les besoins nuls restent dans le contrat mais ne créent aucune demande implicite.

Les réservations externes, le travail hors sélection et les opérations fixes participent une seule fois au cumul. Lorsqu’un vecteur de besoins est présent, chaque segment fixe porte une répartition `setup/startup/run/unallocated` dont la somme égale sa durée. Une répartition absente, fractionnaire, négative ou incohérente est refusée ; elle n’est jamais déduite d’une durée par défaut. Un reste `unallocated` accompagné de besoins humains positifs est également refusé.

## Calendriers et périmètres

Les plages `staffing_window` portent un effectif entier non négatif. Les affectations de personnel sont résolues dans le fuseau du site puis converties en UTC avec des bornes `[début, fin[`. Lorsque des affectations existent, les ouvertures du cycle sont intersectées avec les plages d’effectif. Les exceptions `closure` et `maintenance` priment sur le cycle et sont soustraites une seule fois. Sans affectation, les plages datées d’effectif sont déjà les fenêtres effectives. Les affectations ou capacités chevauchantes sont ambiguës et refusées ; une fin et un début à la même seconde restent adjacents et licites.

Un groupe partagé n’est lu que pour sa section propriétaire ou une section explicitement autorisée par `workforce_pool_section`. Les engagements d’autres sections consomment la capacité commune sans exposer leurs opérations non autorisées. Une absence de capacité pour un besoin positif produit `WORKFORCE_UNKNOWN` ; une capacité connue nulle produit `WORKFORCE_CAPACITY`. L’opération peut attendre une plage connue ultérieure.

## Explications et vérification

La sortie industrielle ajoute `workforce`, groupé par `poolId`. Chaque intervalle élémentaire expose `demand`, `committed`, `available`, `deficit` et `binding`, ainsi que le pic du groupe. Une attente humaine porte `WORKFORCE_CAPACITY` ou `WORKFORCE_UNKNOWN` avec le groupe et la phase, distinctement de `CALENDAR_CAPACITY`.

Python recalcule les projections et refuse toute surconsommation. L’adaptateur Node reconstruit un `PlanInput` avec les phases, les besoins et les plages originales, appelle le vérificateur du domaine puis compare les projections attendues à celles du solveur. Le domaine balaye tous les changements de phase, de demande, de réservation et de capacité. Les indicateurs de pic utilisent ce même calcul. La portée reste `supported-constraints` : la vérification complète contre la photographie originale demeure MES-024.

## Persistance et consommateurs

La migration additive `0010_personnel_phases` ajoute `phases JSONB` à `plan_segment` et `plan_segment_active`, ainsi qu’une contrainte d’exclusion sur les plages d’effectif. Les phases traversent résultat, preview, recomposition, déplacement strict, historique et engagement. Une affectation initiale manuelle peut répartir les phases depuis les durées réelles de l’opération ; tout reste incohérent est refusé. Un réglage recalculé par le voisin peut modifier la durée totale, jamais les autres phases.

Le worker et le web partagent la même résolution PostgreSQL des calendriers de personnel. Les anciennes lignes restent lisibles. Leur exécution avec des besoins humains positifs est refusée tant que les phases nécessaires ne sont pas explicites. Les anciens résultats portant `workforce-phases` dans `unsupportedConstraints` ne deviennent pas engageables rétroactivement.

## Compatibilité et retour arrière

Les petits cas OPT/HUM historiques conservent leurs résultats : leur adaptateur dédié traduit le besoin historique « pendant toute la tâche » en phase `run` de la durée réelle à la frontière du contrat. Cette traduction ne constitue pas un repli du format industriel. Les nouveaux champs d’entrée sont additifs et facultatifs à la lecture ; un ancien besoin agrégé positif sans vecteur de phases produit `WORKFORCE_UNKNOWN` et n’est jamais étendu à tout le segment dans le domaine. Un besoin explicitement nul reste distinct d’une donnée absente. `engagementAllowed` reste `false` : MES-023 et MES-024 restent requis avant tout engagement industriel.

En cas de régression, suspendre les calculs et engagements affectés, conserver les photographies et le dernier plan validé en lecture, puis restaurer une version applicative compatible. Ne pas réactiver le maximum global comme repli. Le `down` de `0010` supprime les phases et la contrainte anti-chevauchement : il ne doit être exécuté qu’après inventaire des données et suspension des écritures, sur une base isolée pour la recette.

## Preuves et condition de révision

Le [rapport HUM-02](../recette/MES-022-preuve.md) consigne les résultats avant/après, le tableau 8/5/2, les tests Python, le worker persistant, PostgreSQL et les contrôles communs. Réviser cette décision si le coût des intervalles de phase empêche de tenir les volumes, si une contrainte originale est perdue ou lors de l’intégration des objectifs MES-023 et de la vérification complète MES-024.
