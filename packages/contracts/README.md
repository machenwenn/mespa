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
| `src/fingerprints.ts` | Photographie v2, cohérence des références et empreintes métier, paramètres et stockage (MES-020) |
| `src/openapi.ts` | Document OpenAPI 3.1 des routes du [contrat API](../../docs/specs/api.md) |

## Preuves (MES-004)

- Versions : `SCHEMA_VERSION = 1` épinglé, toute charge utile porte sa version (test `versions.test.ts`).
- Erreurs : statuts 401/403/404/409/412/422/428, codes stables, `correlationId` obligatoire (test `errors.test.ts`).
- Aller-retour : entrée validée → empreinte canonique → sortie validée et re-sérialisée sans perte (test `simulation-roundtrip.test.ts`).
- OpenAPI : toutes les routes du contrat déclarées et sécurisées, exemples validés par les schémas Zod (test `openapi.test.ts`).

## Contrat de charge (MES-019)

Les champs `quantityReferenceUnit`, `quantityConversions`, `derivedRunSeconds`, `progress` et `engine.chargeRule` sont additifs et facultifs à la lecture. Les anciennes photographies restent ainsi validables par `SimulationInput`. Une nouvelle exécution du worker exige `engine.chargeRule = CHG-02-rationnel-v1`, les unités nécessaires et un avancement horodaté lorsqu’un reste validé est fourni. Les tests `simulation-roundtrip.test.ts` couvrent le nouveau format et la lecture de l’ancien.

## Photographie APS (MES-020)

`CreateSimulation` et `SimulationPreview` refusent toute propriété inconnue, notamment `payload`, `fingerprint` et `segmentsProposes`. Les dates calendaires impossibles et les fuseaux IANA inconnus sont refusés. `SimulationInput` conserve la lecture des versions 1 et 2 ; `validerSimulationInputCourante` réserve les nouvelles exécutions à la v2 et consolide les prédécesseurs historiques sans inventer de date.

L'empreinte métier exclut les hypothèses, la corrélation et les identifiants techniques. L'empreinte de paramètres couvre la graine, les fils, le budget, l'objectif, les hypothèses ordonnées, le parent et le moteur. L'empreinte de stockage lie ces deux valeurs au diff de scénario et aux métadonnées volatiles. Les tests `fingerprints.test.ts` vérifient cette séparation, la stabilité après réorganisation des ensembles et la conservation de l'ordre des priorités.

`ResourceSlot.initialSetupKey` et `ExternalCommitmentInput.resourceId` sont des ajouts facultifs à la lecture pour ne pas inventer l'état initial de réglage ou la correspondance slot/ressource lors d'une exécution industrielle. Depuis MES-021, les effets temporels des hypothèses sont projetés par le format `mespa-industrial-v1` ; les limites d'engagement sont documentées dans l'[ADR 0035](../../docs/decisions/0035-contraintes-cpsat.md), qui complète l'[ADR 0034](../../docs/decisions/0034-photographie-aps.md).

## Personnel par phase (MES-022)

`AllocatedPhaseSeconds` conserve `setup`, `startup`, `run` et `unallocated` sur les segments d'entrée, de sortie et d'historique. Les valider et les empreintes refusent les groupes dupliqués, capacités invalides et chevauchements ambigus. `WorkforceGroupExplanation` expose les pics et intervalles de demande, occupation engagée, disponibilité et déficit. Les champs sont additifs à la lecture ; une exécution avec besoins humains exige les phases nécessaires, sans valeur de substitution. Les limites d'engagement sont précisées dans l'[ADR 0036](../../docs/decisions/0036-personnel-phases.md).

## Engagement et restauration (MES-025)

`SimulationPreviewResponse` expose la version attendue, l’expiration, les différences, les indicateurs et les effets de voisinage. `SimulationApplyResponse` expose les OF appliqués, le reliquat et le caractère idempotent du reçu. `RestorePreview` et `RestoreApply` séparent la proposition de restauration de sa confirmation. Les schémas refusent les propriétés inconnues ; `If-Match` et `Idempotency-Key` sont documentés dans OpenAPI avec les statuts 409, 412, 422 et 428.

## Commandes

```sh
pnpm --filter @mespa/contracts typecheck
pnpm --filter @mespa/contracts test
```
