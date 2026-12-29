# PERF-02 · ATELIER · normal

- Commit : `9f09086fb6634abb19ea1d6165a0a9e1f265f7b7`
- Graine : 42
- Verdict : **échoué**
- Matériel de référence : non

| Mesure | n | p50 ms | p95 ms | Max ms | Écart-type | Erreurs | Timeouts | Cible |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
- Démarrage à froid : navigateur 577.3 ms, premier rendu 1161.7 ms

| plan-read | 30/30 | 126.50224300000082 | 148.40313699999933 | 163.08746799999972 | 9.843971645280838 | 0 | 0 | < 500 |
| local-gesture | 30/30 | 188.3369590000002 | 274.95658900000126 | 293.7412239999976 | 26.569839506053697 | 0 | 0 | < 200 |
| validated-move | 30/30 | 184.2828770000051 | 238.45161099999677 | 241.62635999999475 | 19.442874072507003 | 0 | 0 | < 1000 |

## Écarts

- gantt-5000: mesure absente
- local-gesture: objectif p95 non démontré
- calculate-1000: mesure absente
- couverture non démontrée: queue
- couverture non démontrée: model
- couverture non démontrée: solverSearch
- couverture non démontrée: verification
- couverture non démontrée: heuristic
