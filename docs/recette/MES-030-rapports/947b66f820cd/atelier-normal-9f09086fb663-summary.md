# PERF-02 · ATELIER · normal

- Commit : `9f09086fb6634abb19ea1d6165a0a9e1f265f7b7`
- Graine : 42
- Verdict : **suspendu**
- Matériel de référence : non

| Mesure | n | p50 ms | p95 ms | Max ms | Écart-type | Erreurs | Timeouts | Cible |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
- Démarrage à froid : navigateur 617.3 ms, premier rendu 1189.1 ms

| plan-read | 30/30 | 129.80280400000083 | 146.68587900000057 | 158.2936609999997 | 7.849965595613821 | 0 | 0 | < 500 |
| local-gesture | 30/30 | 186.09518299999763 | 197.66847300000154 | 198.2451860000001 | 8.851588394748129 | 0 | 0 | < 200 |
| validated-move | 30/30 | 185.6212779999987 | 231.06562400000257 | 247.38130600001023 | 21.100068646629207 | 0 | 0 | < 1000 |

## Écarts

- gantt-5000: mesure absente
- calculate-1000: mesure absente
- couverture non démontrée: queue
- couverture non démontrée: model
- couverture non démontrée: solverSearch
- couverture non démontrée: verification
- couverture non démontrée: heuristic
