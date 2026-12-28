# @mespa/domain — calculs purs du domaine (MES-006)

Aucune dépendance d'infrastructure : pas de React, Next, SQL, ORM ni client solveur.
Chaque calcul reçoit une horloge et des données explicites.

| Module | Contenu | Cas de recette |
|---|---|---|
| `src/charge.ts` | charge rationnelle = réglage + démarrage + (q / réf) × tempsBrut / efficience, détail des phases, conversions explicites et arrondi supérieur unique | CHG-01, CHG-02 |
| `src/gamme.ts` | étapes, unités explicites, alternatives, besoins par phase, précédences multiples et validation acyclique | GAM-02 |
| `src/calendrier.ts` | cycles, quarts, exceptions, fuseau Europe/Paris (Intl), DST, plages [début, fin[, union du travail consommé | CAL-01, CHG-02 |
| `src/ressources.ts` | slots, anti-chevauchement, cohérence des segments | REQ-RES-001 |
| `src/effectifs.ts` | effectifs agrégés par plage, vérification cumulative par intervalle | HUM-01 (modèle) |
| `src/workforce.ts` | phases, capacités locales par groupe, projections demande/disponibilité/déficit et répartition initiale, sans repli vers le besoin agrégé | HUM-02 |
| `src/of.ts` | états de l'OF, références externes, libération, graphe acyclique | OF-01 |
| `src/avancement.ts` | indexation OF/opérations, reste à faire (reste validé horodaté > quantité restante > travail consommé), réservation incertaine, sous-traitance 3 600 s | PRO-01, CHG-02 |
| `src/plan.ts` + `src/verificateur.ts` | modèle de plan et vérificateur indépendant (codes stables REQ-APS-007), phases persistées et réglages variables | MES-008 : HUM-01, SEQ-01, rejets ; MES-022 : HUM-02 |
| `src/reference.ts` + `src/priorites.ts` | référence déterministe « premier créneau faisable » et priorités configurables | MES-008 : HUM-01, PRI-01 |
| `src/zones.ts` | zones de stabilité [0,24 h[ / [24 h,72 h[ / libre et translation stricte | MES-008 : HOR-01, GNT-01 |

## Commandes

```sh
pnpm --filter @mespa/domain typecheck
pnpm --filter @mespa/domain test
```
