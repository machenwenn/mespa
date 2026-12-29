# PERF-02 · ATELIER · normal

- Commit : `9f09086fb6634abb19ea1d6165a0a9e1f265f7b7`
- Graine : 42
- Verdict : **suspendu**
- Matériel de référence : non

| Mesure | n | p50 ms | p95 ms | Max ms | Écart-type | Erreurs | Timeouts | Cible |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
- Démarrage à froid : navigateur 352.9 ms, premier rendu 1539.1 ms

| plan-read | 30/30 | 128.13484600000083 | 156.8160019999923 | 178.30796700000064 | 11.764639895248983 | 0 | 0 | < 500 |
| local-gesture | 30/30 | 177.07751499999722 | 196.4576309999975 | 208.88696200000413 | 9.414085526699218 | 0 | 0 | < 200 |
| validated-move | 30/30 | 190.18682900001295 | 234.2235240000009 | 254.88893799998914 | 20.618916953122795 | 0 | 0 | < 1000 |

## Écarts

- gantt-5000: mesure absente
- calculate-1000: mesure absente
- couverture non démontrée: queue
- couverture non démontrée: model
- couverture non démontrée: solverSearch
- couverture non démontrée: verification
- couverture non démontrée: heuristic
