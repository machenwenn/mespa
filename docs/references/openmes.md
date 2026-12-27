# Enseignements de la revue OpenMES

Référence externe informative · [OpenMES 0.31.0, commit 41ede022](https://github.com/Mes-Open/OpenMes/commit/41ede0221cfdf0f6f18d3d620e48160f9f677018). Revue de code et lecture des résultats publiés, sans benchmark de MESPA. Les liens sont figés pour faciliter la comparaison. Les [conditions de licence](https://github.com/Mes-Open/OpenMes/blob/41ede0221cfdf0f6f18d3d620e48160f9f677018/LICENSING.md) distinguent le cœur AGPL et certains modules. Le projet MESPA est développé indépendamment.

| Observation | Conséquence pour MESPA |
|---|---|
| [Planificateur à capacité finie](https://github.com/Mes-Open/OpenMes/blob/41ede0221cfdf0f6f18d3d620e48160f9f677018/backend/app/Services/Schedule/Finite/FiniteScheduler.php#L457-L484) | Comparer le premier créneau faisable à une optimisation explicite. Isoler les données du calcul. |
| [Personnel partagé](https://github.com/Mes-Open/OpenMes/blob/41ede0221cfdf0f6f18d3d620e48160f9f677018/backend/tests/Feature/Schedule/Finite/WorkforceScenariosTest.php#L97-L123) | Vérifier les cumuls de personnel et les phases autonomes dès la première section. |
| [Application du brouillon](https://github.com/Mes-Open/OpenMes/blob/41ede0221cfdf0f6f18d3d620e48160f9f677018/backend/app/Services/Schedule/Finite/ScheduleSimulationService.php#L89-L151) | Vérifier la fraîcheur sous protection transactionnelle et conserver les opérations des OF ignorés. |
| [Changements de série](https://github.com/Mes-Open/OpenMes/blob/41ede0221cfdf0f6f18d3d620e48160f9f677018/backend/tests/Feature/Schedule/Finite/ChangeoverAndSkillsTest.php#L106-L146) | Vérifier le réglage de l’opération suivante après insertion. |
| [Synchronisation](https://github.com/Mes-Open/OpenMes/blob/41ede0221cfdf0f6f18d3d620e48160f9f677018/backend/resources/js/Pages/admin/schedule/Planner.jsx#L462-L492) | Différer le rafraîchissement pendant un déplacement et conserver la version attendue. |
| [Suite CI](https://github.com/Mes-Open/OpenMes/actions/runs/51936534459) et [configuration SQLite](https://github.com/Mes-Open/OpenMes/blob/41ede0221cfdf0f6f18d3d620e48160f9f677018/backend/phpunit.xml#L28-L29) | Les tests de domaine et les contrôles de concurrence PostgreSQL apportent des preuves différentes. Réaliser les deux. |
