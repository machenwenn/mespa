# @mespa/domain — calculs purs du domaine (MES-006)

Aucune dépendance d'infrastructure : pas de React, Next, SQL, ORM ni client solveur.
Chaque calcul reçoit une horloge et des données explicites.

| Module | Contenu | Cas de recette |
|---|---|---|
| `src/charge.ts` | charge = réglage + démarrage + (q / réf) × tempsBrut / efficience, arrondi supérieur unique | CHG-01 |
| `src/calendrier.ts` | cycles, quarts, exceptions, fuseau Europe/Paris (Intl), DST, plages [début, fin[ | CAL-01 |
| `src/ressources.ts` | slots, anti-chevauchement, cohérence des segments | REQ-RES-001 |
| `src/effectifs.ts` | effectifs agrégés par plage, vérification cumulative par intervalle | HUM-01 (modèle) |
| `src/of.ts` | états de l'OF, références externes, libération, graphe acyclique | OF-01 |
| `src/avancement.ts` | reste à faire (reste validé > quantité restante > travail consommé), sous-traitance 3 600 s | PRO-01 |

## Commandes

```sh
pnpm --filter @mespa/domain typecheck
pnpm --filter @mespa/domain test
```
