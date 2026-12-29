# MES-030 · PERF-02 et OPS-02 · preuve technique

- **Exigence** : mesurer les parcours réels de charge et démontrer une reprise physique isolée, sans substituer de données ni masquer les écarts.
- **Statut** : exécution en cours ; ce fichier sera remplacé par le bilan du commit candidat et les rapports finaux expurgés.
- **Commit de départ** : `44208f4d7184fdd7532103a14db895b21def27f8` (`main`).
- **Commit applicatif testé** : en cours de figement.
- **Commit de preuve** : distinct, documentaire, après exécution du candidat.

## Environnement et commandes

Les essais utilisent uniquement des bases PostgreSQL jetables et des processus loopback. Graine `42`, origine `2027-01-11T00:00:00.000Z`, fuseau `Europe/Paris`, migrations jusqu’à `0016_mesures_performance`. Les secrets, cookies, sauvegardes et URLs authentifiées restent hors du dépôt.

```sh
corepack pnpm typecheck
corepack pnpm lint
corepack pnpm build
DATABASE_URL='<BASE_JETABLE_LOOPBACK>' MESPA_PYTHON='<PYTHON_OR_TOOLS>' corepack pnpm test
DATABASE_URL='<BASE_LOOPBACK_MIGRATION>' MESPA_MIGRATION_TEST_ALLOW_RESET=1 corepack pnpm test:migration
node scripts/perf-02-campaign.mjs --help
node scripts/ops-02.mjs --mode physical --report-dir '<REPERTOIRE_HORS_DEPOT>'
```

## Résultat provisoire

| Cas | Attendu indépendant | Observé avant | Observé après | État | Lien vers l’exécution |
|---|---|---|---|---|---|
| PERF-02 | Cinq séries strictes sur les profils applicables | Anciens temps de fonctions pures et succès malgré API absente | Campagnes réelles en cours de rejeu sur le candidat | En cours | [Runbook](../exploitation/perf-02-runbook.md) |
| OPS-02 | RPO ≤ 300 s, RTO ≤ 14 400 s, snapshots identiques et aucun double effet | Export logique sans preuve WAL | Restauration physique à rejouer avec retour applicatif sur projection non vide | En cours | [Runbook](../exploitation/ops-02-runbook.md) |

Les diagnostics du working tree ont déjà reproduit des dépassements de seuils, des conflits de réglage et des défauts d’horodatage ; ils ne sont pas présentés comme des preuves du commit final. VUE et VOLUME restent non mesurés tant que leur préparation complète n’aboutit pas. Aucun gain industriel, RPO/RTO ou verdict de pilote n’est déduit de ces diagnostics.

## Contrôles complémentaires provisoires

Sur le working tree avant commit : typecheck, lint et build réussis ; suite commune `pnpm test` réussie avec 472 tests et zéro ignoré ; migrations 19/19 ; prototype Python 37/37 ; tests de recette 12/12. `node scripts/check.mjs` est bloqué tant que cette preuve et ses liens finaux ne sont pas présents. Ces résultats seront confirmés sur le commit candidat.

## Conclusion provisoire

**Mission ouverte.** Les mesures finales, les rapports expurgés, les trous de couverture et la décision de revue restent à consigners. Cette exécution ne constitue ni une validation de capacité du site ni une autorisation de pilote.
