# @mespa/solver-adapter — adaptateur du solveur (MES-009)

Pilote le solveur retenu (OR-Tools CP-SAT, ADR 0006) dans son processus Python
isolé (`solver/prototype`), échange des JSON sérialisés via fichiers temporaires
(aucune entrée ne devient une commande shell), et revérifie chaque solution avec
le vérificateur indépendant du domaine (`@mespa/domain`) avant émission.

## Contenu

| Module | Rôle |
|---|---|
| `src/cas.ts` | cas historique et format `mespa-industrial-v1`, validation stricte sans repli implicite |
| `src/adaptateur.ts` | `resoudre()` (processus CLI, budget, graine, fils, annulation), `verifierAssignations()` côté domaine |
| `src/verification-industrielle.ts` | décodage de sortie et contrôles des segments, phases, enveloppes, précédences, réglages et cumuls humains par groupe |
| `src/hypotheses.ts` | variantes historiques, aucune mutation du parent ; les hypothèses v2 sont projetées par le worker |

## Preuves

- OPT-01 : ordre [B, A], retard pondéré 0, statut `OPTIMAL` prouvé, `verified: true`.
- OPT-02 : reproductibilité (graine/threads/budget fixés), budget infime sans preuve,
  modèle impossible refusé en entrée, solution volontairement invalide rejetée.
- OPT-03 : variantes indépendantes (panne/urgence/HS), hypothèses et motifs conservés,
  cas parent intact (aucun effet engagé).
- HUM-01 : deux départs à 0, troisième à 3600 avec deux personnes.
- OPT-04 : éligibilité et fermetures, segments interruptibles, précédences min/max, adjacence, réglages de voisins fixes, réservations et motifs de non-placement. Les UUID métier sont conservés et une collision injectée est rejetée.
- HUM-02 : capacités locales et phases, réglage autonome, réservation externe comptée une fois, projections par groupe et refus d'une surconsommation d'une seconde injectée.

Le format industriel porte `allowPartial`, `engagementAllowed` et `unsupportedConstraints`. La preuve est limitée à `supported-constraints` ; un résultat incomplet n'est pas engageable. L'adaptateur distingue `INPUT_REJECTED`, `FAILED` et `CANCELLED`, et termine le processus sur signal ou dépassement de sa limite technique.

Interpréteur Python : `MESPA_PYTHON`, sinon le venv du prototype
(`.venv/Scripts/python.exe` sur Windows, `.venv/bin/python` sinon).
CI : job `solveur` (pip install de `requirements.txt` épinglé, `MESPA_PYTHON=python3`).

```sh
pnpm --filter @mespa/solver-adapter test
pnpm --filter @mespa/worker build
node --test scripts/opt-04.test.mjs
node --test scripts/hum-02.test.mjs
```

Ces scénarios relient la photographie métier, le JSON industriel et les segments CP-SAT, notamment M2 fermée jusqu'à 9 h et les plafonds humains 8/5/2. Le modèle et les limites sont actés dans les [ADR 0035](../../docs/decisions/0035-contraintes-cpsat.md) et [ADR 0036](../../docs/decisions/0036-personnel-phases.md).
