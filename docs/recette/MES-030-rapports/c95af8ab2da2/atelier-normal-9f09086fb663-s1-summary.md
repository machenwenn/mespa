# PERF-02 · ATELIER · normal

- Commit : `9f09086fb6634abb19ea1d6165a0a9e1f265f7b7`
- Graine : 42
- Verdict : **échoué**
- Matériel de référence : non

| Mesure | n | p50 ms | p95 ms | Max ms | Écart-type | Erreurs | Timeouts | Cible |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
- Démarrage à froid : navigateur 807.0 ms, premier rendu 2210.0 ms

| plan-read | 30/30 | 253.85894700000063 | 276.67245100000036 | 311.7774509999999 | 24.57068797744709 | 0 | 0 | < 500 |
| local-gesture | 30/30 | 289.3059910000011 | 401.0354940000034 | 446.6896049999996 | 51.9470904669124 | 0 | 0 | < 200 |
| validated-move | 24/30 | 185.84699799999362 | 229.34491500000877 | 238.96549400000367 | 21.647687907293186 | 9 | 5 | < 1000 |

## Écarts

- gantt-5000: mesure absente
- local-gesture: objectif p95 non démontré
- validated-move: échantillon insuffisant (24/30)
- validated-move: essais invalides ou incomplets
- validated-move: objectif p95 non démontré
- calculate-1000: mesure absente
- couverture non démontrée: queue
- couverture non démontrée: model
- couverture non démontrée: solverSearch
- couverture non démontrée: verification
- couverture non démontrée: sse
- couverture non démontrée: heuristic
