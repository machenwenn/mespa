# Agrégation PERF-02

- Commit : 9f09086fb6634abb19ea1d6165a0a9e1f265f7b7
- Verdict : **échoué**
- Exécutions évaluées : 10

| Profil | Variante | Horizon | Section | Sessions | Index | Concurrent | Séries |
|---|---|---:|---|---:|---:|---|---|
| ATELIER | normal | 30 | B | 1 | 0 | false | plan-read=30/148.40313699999933ms, local-gesture=30/274.95658900000126ms, validated-move=30/238.45161099999677ms |
| ATELIER | normal | 30 | A | 1 | 0 | false | plan-read=30/146.68587900000057ms, local-gesture=30/197.66847300000154ms, validated-move=30/231.06562400000257ms |
| ATELIER | normal | 30 | A | 2 | 0 | false | plan-read=30/162.43874199999846ms, local-gesture=30/208.00974399999905ms, validated-move=30/245.72595699998783ms |
| ATELIER | normal | 30 | A | 2 | 1 | false | plan-read=30/156.8160019999923ms, local-gesture=30/196.4576309999975ms, validated-move=30/234.2235240000009ms |
| ATELIER | normal | 30 | A | 2 | 0 | true | plan-read=30/360.28376600000047ms, local-gesture=30/319.65012900000147ms, validated-move=24/208.67918099999952ms |
| ATELIER | normal | 30 | A | 2 | 1 | true | plan-read=30/276.67245100000036ms, local-gesture=30/401.0354940000034ms, validated-move=24/229.34491500000877ms |
| ATELIER | sature | 30 | A | 1 | 0 | false | plan-read=30/152.17809699999998ms, local-gesture=30/198.87654499999917ms, validated-move=30/228.91409399999975ms |
| ATELIER | sature | 30 | B | 1 | 0 | false | plan-read=30/160.6638440000006ms, local-gesture=30/194.98905000000013ms, validated-move=30/226.61051900000166ms |
| CALCUL | normal | 30 | — | 1 | 0 | false | plan-read=30/749.076824000018ms, validated-move=30/894.8150859999878ms, calculate-1000=0/n/ams |
| CALCUL | sature | 30 | — | 1 | 0 | false | plan-read=30/651.2041069999977ms, validated-move=30/918.2512529999949ms, calculate-1000=0/n/ams |

## Écarts

- ATELIER/normal/30j/sessions=1/concurrent=false: local-gesture objectif p95 non démontré (rapport 4)
- ATELIER/normal/30j/sessions=2/concurrent=false: local-gesture objectif p95 non démontré (rapport 2)
- ATELIER/normal/30j/sessions=2/concurrent=true: local-gesture objectif p95 non démontré (rapport 8)
- ATELIER/normal/30j/sessions=2/concurrent=true: validated-move essais invalides (rapport 8)
- ATELIER/normal/30j/sessions=2/concurrent=true: local-gesture objectif p95 non démontré (rapport 9)
- ATELIER/normal/30j/sessions=2/concurrent=true: validated-move essais invalides (rapport 9)
- CALCUL/normal/30j/sessions=1/concurrent=false: plan-read objectif p95 non démontré (rapport 6)
- CALCUL/normal/30j/sessions=1/concurrent=false: calculate-1000 essais invalides (rapport 6)
- CALCUL/sature/30j/sessions=1/concurrent=false: plan-read objectif p95 non démontré (rapport 7)
- CALCUL/sature/30j/sessions=1/concurrent=false: calculate-1000 essais invalides (rapport 7)
- ATELIER/normal/30j/sessions=1/concurrent=true: exécution absente
- ATELIER/normal/30j/sessions=2/concurrent=false: section B absente
- ATELIER/normal/30j/sessions=2/concurrent=true: section B absente
- ATELIER/normal/30j/sessions=2/concurrent=true: validated-move échantillon 24/30 (rapport 8)
- ATELIER/normal/30j/sessions=2/concurrent=true: validated-move échantillon 24/30 (rapport 9)
- ATELIER/sature/30j/sessions=1/concurrent=true: exécution absente
- ATELIER/sature/30j/sessions=2/concurrent=false: exécution absente
- ATELIER/sature/30j/sessions=2/concurrent=true: exécution absente
- CALCUL/normal/30j/sessions=1/concurrent=false: local-gesture absent (rapport 6)
- CALCUL/normal/30j/sessions=1/concurrent=false: calculate-1000 échantillon 0/20 (rapport 6)
- CALCUL/normal/30j/sessions=1/concurrent=true: exécution absente
- CALCUL/normal/30j/sessions=2/concurrent=false: exécution absente
- CALCUL/normal/30j/sessions=2/concurrent=true: exécution absente
- CALCUL/sature/30j/sessions=1/concurrent=false: local-gesture absent (rapport 7)
- CALCUL/sature/30j/sessions=1/concurrent=false: calculate-1000 échantillon 0/20 (rapport 7)
- CALCUL/sature/30j/sessions=1/concurrent=true: exécution absente
- CALCUL/sature/30j/sessions=2/concurrent=false: exécution absente
- CALCUL/sature/30j/sessions=2/concurrent=true: exécution absente
- VUE/normal/30j/sessions=1/concurrent=false: exécution absente
- VUE/normal/30j/sessions=1/concurrent=true: exécution absente
- VUE/normal/30j/sessions=2/concurrent=false: exécution absente
- VUE/normal/30j/sessions=2/concurrent=true: exécution absente
- VUE/sature/30j/sessions=1/concurrent=false: exécution absente
- VUE/sature/30j/sessions=1/concurrent=true: exécution absente
- VUE/sature/30j/sessions=2/concurrent=false: exécution absente
- VUE/sature/30j/sessions=2/concurrent=true: exécution absente
- VOLUME/normal/30j/sessions=1/concurrent=false: exécution absente
- VOLUME/normal/30j/sessions=1/concurrent=true: exécution absente
- VOLUME/normal/30j/sessions=2/concurrent=false: exécution absente
- VOLUME/normal/30j/sessions=2/concurrent=true: exécution absente
- VOLUME/normal/90j/sessions=1/concurrent=false: exécution absente
- VOLUME/normal/90j/sessions=1/concurrent=true: exécution absente
- VOLUME/normal/90j/sessions=2/concurrent=false: exécution absente
- VOLUME/normal/90j/sessions=2/concurrent=true: exécution absente
- VOLUME/sature/30j/sessions=1/concurrent=false: exécution absente
- VOLUME/sature/30j/sessions=1/concurrent=true: exécution absente
- VOLUME/sature/30j/sessions=2/concurrent=false: exécution absente
- VOLUME/sature/30j/sessions=2/concurrent=true: exécution absente
- VOLUME/sature/90j/sessions=1/concurrent=false: exécution absente
- VOLUME/sature/90j/sessions=1/concurrent=true: exécution absente
- VOLUME/sature/90j/sessions=2/concurrent=false: exécution absente
- VOLUME/sature/90j/sessions=2/concurrent=true: exécution absente
- couverture non démontrée: queue
- couverture non démontrée: model
- couverture non démontrée: solverSearch
- couverture non démontrée: verification
- couverture non démontrée: heuristic
