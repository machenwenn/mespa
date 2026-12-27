# @mespa/contracts — contrat commun MESPA (MES-004)

Schémas Zod versionnés, codes stables, empreintes canoniques et document OpenAPI 3.1 du
contrat REST `/api/v1`. Ce paquet est consommé par le web, le worker et le domaine ;
il n'importe aucune infrastructure (ni React, ni SQL, ni client solveur).

## Contenu

| Module | Rôle |
|---|---|
| `src/common.ts` | UUID, horodatages ISO 8601 avec décalage obligatoire, durées en secondes, `ProblemDetails` (`application/problem+json`) |
| `src/codes.ts` | Codes de raison APS (REQ-APS-007), statuts solveur, états de job, cycle de simulation, codes d'erreur HTTP |
| `src/aps.ts` | Photographie d'entrée `SimulationInput` et sortie `SimulationOutput` du calcul APS |
| `src/http.ts` | Corps stricts des commandes REST (déplacement, verrous, simulations, application) |
| `src/canonical.ts` + `src/sha256.ts` | Sérialisation canonique et empreinte SHA-256 pure TypeScript, isomorphe navigateur/worker |
| `src/openapi.ts` | Document OpenAPI 3.1 des routes du [contrat API](../../docs/specs/api.md) |

## Preuves (MES-004)

- Versions : `SCHEMA_VERSION = 1` épinglé, toute charge utile porte sa version (test `versions.test.ts`).
- Erreurs : statuts 401/403/404/409/412/422/428, codes stables, `correlationId` obligatoire (test `errors.test.ts`).
- Aller-retour : entrée validée → empreinte canonique → sortie validée et re-sérialisée sans perte (test `simulation-roundtrip.test.ts`).
- OpenAPI : toutes les routes du contrat déclarées et sécurisées, exemples validés par les schémas Zod (test `openapi.test.ts`).

## Contrat de charge (MES-019)

Les champs `quantityReferenceUnit`, `quantityConversions`, `derivedRunSeconds`, `progress` et `engine.chargeRule` sont additifs et facultifs à la lecture. Les anciennes photographies restent ainsi validables par `SimulationInput`. Une nouvelle exécution du worker exige `engine.chargeRule = CHG-02-rationnel-v1`, les unités nécessaires et un avancement horodaté lorsqu’un reste validé est fourni. Les tests `simulation-roundtrip.test.ts` couvrent le nouveau format et la lecture de l’ancien.

## Commandes

```sh
pnpm --filter @mespa/contracts typecheck
pnpm --filter @mespa/contracts test
```
