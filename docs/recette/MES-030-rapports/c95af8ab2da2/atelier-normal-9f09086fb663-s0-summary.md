# PERF-02 · ATELIER · normal

- Commit : `9f09086fb6634abb19ea1d6165a0a9e1f265f7b7`
- Graine : 42
- Verdict : **échoué**
- Matériel de référence : non

| Mesure | n | p50 ms | p95 ms | Max ms | Écart-type | Erreurs | Timeouts | Cible |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
- Démarrage à froid : navigateur 382.8 ms, premier rendu 2154.2 ms

| plan-read | 30/30 | 255.7541420000016 | 360.28376600000047 | 505.23741000000155 | 59.45640428340503 | 0 | 0 | < 500 |
| local-gesture | 30/30 | 290.8913709999979 | 319.65012900000147 | 393.4054060000017 | 46.024805931916205 | 0 | 0 | < 200 |
| validated-move | 24/30 | 188.30462899999839 | 208.67918099999952 | 228.19043000000238 | 13.494646238819282 | 7 | 4 | < 1000 |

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
