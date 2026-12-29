# PERF-02 · CALCUL · normal

- Commit : `44208f4d7184fdd7532103a14db895b21def27f8`
- Graine : 42
- Verdict : **échoué**
- Matériel de référence : non

| Mesure | n | p50 ms | p95 ms | Max ms | Écart-type | Erreurs | Timeouts | Cible |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| plan-read | 30/30 | 607.7854360000056 | 672.7913340000086 | 688.9857119999942 | 26.810964363080178 | 0 | 0 | < 500 |
| validated-move | 0/30 | n/a | n/a | n/a | n/a | 33 | 0 | < 1000 |
| calculate-1000 | 0/20 | n/a | n/a | n/a | n/a | 23 | 0 | < 60000 |

## Écarts

- plan-read: objectif p95 non démontré
- gantt-5000: mesure absente
- local-gesture: mesure absente
- validated-move: échantillon insuffisant (0/30)
- validated-move: essais invalides ou incomplets
- validated-move: objectif p95 non démontré
- calculate-1000: échantillon insuffisant (0/20)
- calculate-1000: essais invalides ou incomplets
- calculate-1000: objectif p95 non démontré
- couverture non démontrée: queue
- couverture non démontrée: model
- couverture non démontrée: solverSearch
- couverture non démontrée: verification
- couverture non démontrée: engagement
- couverture non démontrée: sse
- couverture non démontrée: heuristic
