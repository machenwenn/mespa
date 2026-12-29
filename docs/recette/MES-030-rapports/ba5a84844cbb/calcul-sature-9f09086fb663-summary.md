# PERF-02 · CALCUL · sature

- Commit : `9f09086fb6634abb19ea1d6165a0a9e1f265f7b7`
- Graine : 42
- Verdict : **échoué**
- Matériel de référence : non

| Mesure | n | p50 ms | p95 ms | Max ms | Écart-type | Erreurs | Timeouts | Cible |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
- Démarrage à froid : navigateur 634.6 ms, premier rendu 1813.3 ms

| plan-read | 30/30 | 611.198275999981 | 651.2041069999977 | 751.2137900000089 | 33.28880694302209 | 0 | 0 | < 500 |
| validated-move | 30/30 | 856.9386790000135 | 918.2512529999949 | 940.7547999999952 | 35.830502509342736 | 0 | 0 | < 1000 |
| calculate-1000 | 0/20 | n/a | n/a | n/a | n/a | 23 | 23 | < 60000 |

## Écarts

- plan-read: objectif p95 non démontré
- gantt-5000: mesure absente
- local-gesture: mesure absente
- calculate-1000: échantillon insuffisant (0/20)
- calculate-1000: essais invalides ou incomplets
- calculate-1000: objectif p95 non démontré
- couverture non démontrée: queue
- couverture non démontrée: model
- couverture non démontrée: solverSearch
- couverture non démontrée: verification
- couverture non démontrée: heuristic
