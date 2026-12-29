# ADR 0042 · Scénarios persistés, comparaison probante et restauration vivante

- Date : 2026-12-29
- Statut : acté pour MES-028, preuve technique locale en revue
- Mission : [MES-028](../missions/MES-028.md) · cas CMP-02

## Problème observable

Les calculs APS, les résultats vérifiés et l’historique existaient, mais le Gantt ne permettait ni de paramétrer et suivre des variantes, ni de comparer leurs effets, ni de préparer une restauration. Une comparaison qui traiterait `UNKNOWN` comme une liste vide de segments inventerait un plan et un classement. Les phases absentes d’un ancien segment manuel ne doivent pas davantage être converties en zéro de production. Les lecteurs doivent consulter les scénarios et versions sans recevoir de droit d’engagement.

## Options évaluées

| Option | Exactitude et permissions | Coût et bornes | Décision |
|---|---|---|---|
| Saisir les opérations et segments dans le navigateur | Prototype rapide, mais contraintes client contournables | Données fictives possibles | Rejetée |
| Construire la photographie et les options depuis PostgreSQL | Mêmes OF, gammes, profils, calendriers et droits que le calcul | Lectures serveur supplémentaires | Retenue |
| Laisser chaque composant décider de la faisabilité | Règles divergentes possibles | Comparaisons trompeuses | Rejetée |
| Mettre la comparaison et ses éligibilités dans le domaine pur | Règles uniques, testables sans React | Empreintes à recalculer à la lecture | Retenue |
| Afficher tout résultat comme un plan, y compris `UNKNOWN` | Interface uniforme | Un absence de solution deviendrait un plan vide | Rejetée |
| Conserver les échecs comme diagnostics sans classement | Statuts et violations consultables | Trois panneaux dont certains sans Gantt | Retenue |
| Réutiliser preview/apply/restore transactionnels | Jetons, droits et révisions déjà prouvés | Aucun second protocole d’engagement | Retenue |
| Déduire toutes les phases absentes depuis la gamme | Anciens segments lisibles | Multisegment ambigu et travail inventé | Rejetée |
| Déduire seulement un segment unique de durée exactement égale, sinon refuser | Allocation non ambiguë, aucun zéro implicite | Quelques anciennes restaurations restent refusées | Retenue |

## Décision

1. **Annuaire et suivi serveur.** `GET /sections/{id}/scenarios` pagine par keyset, borné à 50 éléments, dans une transaction `REPEATABLE READ`. `scenario-options` expose les OF libérés, opérations, ressources, slots, profils et permissions réels. Le détail conserve entrée, résultat, preuve et job. `progress` reste `null` : seul le temps écoulé calculé depuis les timestamps et le budget persisté sont affichés. L’URL `simulation` et `compare` survit au rechargement et le polling de deux secondes ne concerne que les jobs actifs.
2. **Paramétrage sans mutation implicite.** La console utilise le profil immuable courant, ses deux seuils, ses priorités et son aperçu de deux OF. Panne, urgence et heures supplémentaires sont des variantes séparées. `deterministicTimeBudget` est facultatif et distinct du budget mural ; il est persisté dans la photographie et conservé à la relecture pour ne pas changer l’empreinte de paramètres. Une nouvelle tentative lie son parent. L’abandon annule le brouillon sans toucher au plan.
3. **Comparaison du domaine.** La référence et deux variantes partagent zoom, filtre et défilement seulement si section, date, horizon, sélection, version de plan et empreinte métier sont compatibles. Les hypothèses restent visibles et ne sont pas confondues avec un changement du référentiel. Seuls `OPTIMAL` et `FEASIBLE` avec vérification indépendante `ACCEPTED` produisent différences, indicateurs et classement. `UNKNOWN`, `INFEASIBLE` et les preuves refusées restent des diagnostics sans Gantt vide, faux déplacements ou mesures déduites.
4. **Indicateurs uniques.** Le domaine calcule les OF complets, incomplets et sans échéance, retards cumulé et maximal, urgences, charges et capacités ouvertes, pics humains, réglages, zones et décalages absolus. Une opération multisegment compte une fois. Zéro et non calculable sont distincts ; les deltas sont signés, unitaires et qualifiés de favorable ou défavorable.
5. **Engagement existant, jamais dupliqué.** Preview et apply restent les protocole ENG-02 : OF entiers, jeton lié à l’acteur, au résultat, au profil, à la sélection et à la version, droits courants et hypothèses effectives. Toute modification de sélection, de profil ou de référence invalide la préparation affichée. Un reliquat prépare une variante liée explicite. L’application ou la restauration invalide les autres brouillons dont la référence change et émet `simulation.stale`.
6. **Restauration vivante.** L’historique expose parent, auteur, motif, date, profil, paramètres et écarts. La restauration exige une prévisualisation contre les contraintes actuelles puis crée une nouvelle version, sans effacer les intermédiaires ni le réalisé. Si les phases historiques sont absentes, seule une opération à un segment dont la somme des phases vivantes égale exactement sa durée peut être réallocée sans ambiguïté ; un multisegment ou une durée divergente reste refusé.
7. **Lecture seule réelle.** La migration 0014 ajoute uniquement `aps.read` et `planning.history` au rôle `lecteur`. La comparaison reste disponible, tandis que simulation, publication, application et restauration sont refusés par les droits courants.

## Conséquences

- Le navigateur ne reçoit aucun segment de substitution et ne calcule pas ses propres règles de faisabilité ; il consomme les fonctions pures du domaine et les preuves persistées.
- Trois vues bornées — référence et deux variantes au maximum — partagent leur état de comparaison. Le calcul d’empreinte métier est effectué à la lecture des deux entrées, pas à chaque image.
- Les routes et schémas Zod/OpenAPI sont additifs. Les anciennes photographies sans budget déterministe restent lisibles ; le champ facultatif ne change pas leur contrat.
- La migration 0014 est réversible et ne supprime ni compte, ni scénario, ni version. Son down retire seulement les deux permissions ajoutées.
- Le banc à deux navigateurs et le parcours industriel automatisé restent MES-029 ; aucune mission suivante n’est incluse ici.

## Compatibilité et retour arrière

Le retour applicatif retire la console et les nouvelles routes de lecture sans modifier les simulations ou l’historique existants. `node scripts/migrate.mjs down` annule 0014 et retire les deux droits lecteur ajoutés ; un nouveau `up` les restitue sans doublon. Les routes ENG-02 et les jetons existants conservent leur protocole. Les segments historiques ne sont jamais réécrits pendant une lecture ou un retour arrière.

## Preuves et révision

La [preuve CMP-02](../recette/MES-028-preuve.md), les [mesures](../recette/MES-028-mesures.json), les captures et le [test de migration](../../scripts/mes-028-migration.test.mjs) consignent les calculs CP-SAT réels, les statuts, les droits, la restauration et le down/up PostgreSQL. Sont exclus la CI distante, la revue humaine, la validation métier, le second navigateur et la décision d’exploitation. Réviser cet ADR si un résultat non vérifié redevient classable, si une donnée client remplace la photographie, si une phase ambiguë est déduite ou si une restauration modifie une ancienne version.
