# @mespa/solver-adapter — adaptateur du solveur (MES-009)

Pilote le solveur retenu (OR-Tools CP-SAT, ADR 0006) dans son processus Python
isolé (`solver/prototype`), échange des JSON sérialisés via fichiers temporaires
(aucune entrée ne devient une commande shell), et revérifie chaque solution avec
le vérificateur indépendant du domaine (`@mespa/domain`) avant émission.

## Contenu

| Module | Rôle |
|---|---|
| `src/cas.ts` | cas sérialisé, validation d'entrée (refus `INPUT_REJECTED`) |
| `src/adaptateur.ts` | `resoudre()` (spawn CLI, budget, graine, fils), `verifierAssignations()` côté domaine |
| `src/hypotheses.ts` | variantes de scénario (panne, urgence, heures supplémentaires), aucune mutation du parent |

## Preuves

- OPT-01 : ordre [B, A], retard pondéré 0, statut `OPTIMAL` prouvé, `verified: true`.
- OPT-02 : reproductibilité (graine/threads/budget fixés), budget infime sans preuve,
  modèle impossible refusé en entrée, solution volontairement invalide rejetée.
- OPT-03 : variantes indépendantes (panne/urgence/HS), hypothèses et motifs conservés,
  cas parent intact (aucun effet engagé).
- HUM-01 : deux départs à 0, troisième à 3600 avec deux personnes.

Interpréteur Python : `MESPA_PYTHON`, sinon le venv du prototype
(`.venv/Scripts/python.exe` sur Windows, `.venv/bin/python` sinon).
CI : job `solveur` (pip install de `requirements.txt` épinglé, `MESPA_PYTHON=python3`).
