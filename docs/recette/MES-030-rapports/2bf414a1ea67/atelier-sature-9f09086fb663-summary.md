# PERF-02 · ATELIER · sature

- Commit : `9f09086fb6634abb19ea1d6165a0a9e1f265f7b7`
- Graine : 42
- Verdict : **suspendu**
- Matériel de référence : non

| Mesure | n | p50 ms | p95 ms | Max ms | Écart-type | Erreurs | Timeouts | Cible |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
- Démarrage à froid : navigateur 572.7 ms, premier rendu 1156.9 ms

| plan-read | 30/30 | 137.33312500000102 | 160.6638440000006 | 164.0472439999994 | 8.253001600805623 | 0 | 0 | < 500 |
| local-gesture | 30/30 | 181.3882900000026 | 194.98905000000013 | 207.40704899999764 | 9.733781612500788 | 0 | 0 | < 200 |
| validated-move | 30/30 | 185.37980699999753 | 226.61051900000166 | 251.66910900000948 | 21.242090010691545 | 0 | 0 | < 1000 |

## Écarts

- gantt-5000: mesure absente
- calculate-1000: mesure absente
- couverture non démontrée: queue
- couverture non démontrée: model
- couverture non démontrée: solverSearch
- couverture non démontrée: verification
- couverture non démontrée: heuristic
