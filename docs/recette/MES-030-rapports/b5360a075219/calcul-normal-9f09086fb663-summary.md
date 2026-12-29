# PERF-02 · CALCUL · normal

- Commit : `9f09086fb6634abb19ea1d6165a0a9e1f265f7b7`
- Graine : 42
- Verdict : **échoué**
- Matériel de référence : non

| Mesure | n | p50 ms | p95 ms | Max ms | Écart-type | Erreurs | Timeouts | Cible |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
- Démarrage à froid : navigateur 637.7 ms, premier rendu 2197.9 ms

| plan-read | 30/30 | 635.9743169999856 | 749.076824000018 | 807.5707549999934 | 44.17751199888356 | 0 | 0 | < 500 |
| validated-move | 30/30 | 816.4962630000082 | 894.8150859999878 | 939.6381260000053 | 40.108260043316236 | 0 | 0 | < 1000 |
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
