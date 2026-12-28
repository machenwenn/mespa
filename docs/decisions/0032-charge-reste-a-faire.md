# ADR 0032 · Charge unique, reste à faire et reprise versionnée

- **Date** : 2026-12-27
- **Statut** : Acté
- **Tâche** : MES-019 (indépendante à son démarrage)
- **Preuves** : CHG-02, du calcul pur au worker persistant et à CP-SAT

## Problème observable

Sur la base `5d7e0f9`, un OF fictif de 100 pièces avec une opération de 3 600 s pour 10 pièces produisait 360 s dans `construireCasSolveur` au lieu de 36 000 s. Le worker omettait la quantité de l’OF et transforma toute durée nulle en job d’une seconde. La formule existait déjà dans le domaine, mais le worker la dupliquait sans elle et l’avancement pouvait retrancher deux fois le réalisé ou réimputer des phases terminées.

## Options évaluées

| Option | Avantages | Inconvénients | Coût |
|---|---|---|---|
| A. Corriger la formule JavaScript dans le worker | Correctif minimal | Duplication du domaine, arrondis binaires et contrôles dispersés | Faible |
| B. Fonction de domaine détaillée avec rationnels `bigint` (retenue) | Source unique, arrondis exacts, erreurs stables, consommateurs alignés | Plus de code et de métadonnées dans le cas solveur | Moyen |
| C. Flottants avec epsilon et replis par défaut | Code court | Précision non démontrable et durées fictives possibles | Faible |

## Décision

**Option B.** `calculerChargeDetaillee` est la seule fonction qui transforme quantité, référence, temps brut, efficience et phases en secondes. Les nombres décimaux reçus sont convertis en rationnels à partir de leur représentation décimale explicite. Le total est arrondi au supérieur une fois ; le réglage et le démarrage restent entiers et la marche reçoit le solde d’arrondi. Tout dépassement de `Number.MAX_SAFE_INTEGER` est refusé.

`calculerChargesOperations` indexe les OF et opérations par UUID, indépendamment de l’ordre des tableaux. Les unités doivent être déclarées. Une conversion directe ou inverse est acceptée uniquement si elle figure dans `quantityConversions` ; aucune unité n’est déduite. `derivedRunSeconds`, lorsqu’il est présent, doit concorder avec la marche calculée et n’est jamais additionné au temps brut.

Le reste suit l’ordre suivant :

1. reste validé entier et horodaté ;
2. quantité conforme restante, avec exclusion des phases déjà réalisées et nouvel arrondi final unique ;
3. travail consommé sur l’union des plages réellement ouvertes.

Un reste nul confirmé ne produit aucun job. Une opération déclarée occupée avec occupation incertaine conserve conservativement toute sa charge et porte `origin = reservation-incertaine`. Les chevauchements de plages ouvertes sont fusionnés avant de mesurer le réalisé.

La règle courante est `CHG-02-rationnel-v1`, exposée par `VERSION_REGLE_CHARGE`, par `engine.chargeRule` et par les métadonnées `expected` transmises à l’adaptateur. Le worker refuse `charge-rule-stale`. La prévisualisation et l’application relisent la photographie persistée et refusent une règle absente ou dépassée avec `VERSION_STALE`, en demandant un recalcul explicite.

## Conséquences et compatibilité

- Les champs de contrat ajoutés sont optionnels afin que les anciennes photographies restent lisibles. Une nouvelle exécution exige toutefois la règle courante et les données nécessaires au calcul ; aucun repli silencieux n’est autorisé.
- MES-019 n’ajoute aucune migration SQL. L’intégration avec MES-018 applique sa migration additive `0007_gammes_operations`. Les anciennes simulations et leurs résultats restent consultables, mais ne peuvent plus être prévisualisés ou engagés avec une règle obsolète.
- Le coût est un calcul `bigint` par opération et un détail de charge dans `expected`. Les durées restent des secondes entières pour CP-SAT ; Python refuse désormais les flottants et booléens au lieu de les tronquer.
- `phaseDurations.run` historique n’est plus une source de calcul. Le temps brut de référence et la quantité font autorité ; une marche dérivée explicite est seulement contrôlée.
- L’intégration avec MES-018 (ADR 0033) fournit les gammes figées et supprime la projection web synthetic. La construction serveur canonique de toute la photographie APS reste sous MES-020.

## Preuves

- Avant : `apps/worker/test/simulation.test.ts`, 360 s observé pour 36 000 s attendus.
- Après : cas CHG-02 du domaine, contrats, worker et adaptateur ; deux OF avec tableaux inversés ; erreurs stables ; reste validé, quantité restante, plages ouvertes et réservation incertaine.
- Intégration initiale : migrations 0001 à 0006 sur PostgreSQL 17 isolé, job worker réel persistant un segment de 36 000 s, échec sans résultat sur référence nulle, et refus de prévisualisation d’une ancienne règle sans mutation.
- Intégration avec MES-018 (`68b0530`) : migration `0007` appliquée ; 76 tests domaine, 29 persistance, 19 worker, 7 web, 17 contrats et 10 adaptateur réussis, sans test ignoré. Les recettes GAM-02 et CHG-02 passent sur le même schéma.
- Solveurs : suite adaptateur et tests Python avec OR-Tools 9.15.6755 et PuLP 3.3.0.

## Retour arrière

Suspendre les nouveaux calculs et engagements affectés, conserver les photographies et résultats en lecture seule, puis restaurer une version applicative corrigée compatible. Ne pas réactiver l’ancienne formule du worker comme solution de repli. Aucune donnée n’est supprimée. MES-019 n’a pas de migration propre à annuler ; le retour arrière de `0007` reste régi par l’ADR 0033.

## Condition de révision

Réviser cette décision si le référentiel introduit de nouvelles conversions, si l’avancement devient propre à plusieurs opérations d’un OF, ou si le modèle CP-SAT commence à consommer directement les phases au lieu de leur total. MES-020 et MES-024 devront alors conserver la même version et les mêmes données d’origine.
