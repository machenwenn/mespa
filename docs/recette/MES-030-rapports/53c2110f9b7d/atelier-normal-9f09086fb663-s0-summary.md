# PERF-02 · ATELIER · normal

- Commit : `9f09086fb6634abb19ea1d6165a0a9e1f265f7b7`
- Graine : 42
- Verdict : **échoué**
- Matériel de référence : non

| Mesure | n | p50 ms | p95 ms | Max ms | Écart-type | Erreurs | Timeouts | Cible |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
- Démarrage à froid : navigateur 623.0 ms, premier rendu 2174.2 ms

| plan-read | 30/30 | 143.74115600000005 | 162.43874199999846 | 164.40618800000084 | 8.986254481721575 | 0 | 0 | < 500 |
| local-gesture | 30/30 | 189.7976430000017 | 208.00974399999905 | 274.65166899999895 | 18.279552807765533 | 0 | 0 | < 200 |
| validated-move | 30/30 | 190.11770999999135 | 245.72595699998783 | 248.41017999999895 | 21.41383552072069 | 0 | 0 | < 1000 |

## Écarts

- gantt-5000: mesure absente
- local-gesture: objectif p95 non démontré
- calculate-1000: mesure absente
- couverture non démontrée: queue
- couverture non démontrée: model
- couverture non démontrée: solverSearch
- couverture non démontrée: verification
- couverture non démontrée: heuristic
