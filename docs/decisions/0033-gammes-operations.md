# ADR 0033 · Gammes publiées et opérations figées

- **Date** : 2026-12-27
- **Statut** : acté pour MES-018, en revue dans la PR associée
- **Lié à** : MES-018, GAM-02, ADR 0023, ADR 0024 et ADR 0031

## Problème observable

La projection web substitue à chaque OF une opération portant son UUID, une durée de 3 600 s et le premier slot. La libération ne conserve qu'une révision et la migration 0004 ne relie pas les segments à une opération. Ce fonctionnement masque une gamme absente et rend impossibles les précédences, l'avancement par étape et la révalidation serveur.

La reproduction GAM-02 sur PostgreSQL 17 restituait une opération au lieu de quatre et ne pouvait pas produire les 39 600 s attendues.

## Options évaluées

| Option | Avantages | Coûts et risques | Décision |
|---|---|---|---|
| Accepter les opérations et durées dans le payload de libération | Intégration rapide | Le client devient la source de vérité, les contrôles sont contournables et MES-020 hériterait du défaut | Rejetée |
| Stocker toute la gamme dans un JSONB d'instantané | Schéma initial compact | Contraintes relationnelles, index de précédence et clés étrangères difficiles à garantir | Rejetée |
| Référentiel relationnel publié, instantané relationnel scellé et identité d'opération commune | Contrôles SQL et serveur, historique additif, réutilisation de `calculerCharge` | Migration et triggers plus nombreux, régularisation manuelle des anciennes lignes ambiguës | Retenue |

## Décision

MES-018 possède les articles, révisions, gammes, étapes, alternatives, besoins par phase, précédences, opérations figées et leur projection. La publication et la libération sont transactionnelles. La libération relit la gamme publiée au lieu de recevoir ses durées du client, calcule chaque charge avec le domaine puis scelle l'instantané avant de passer l'OF à `RELEASED`.

`operation_identity` donne une cible de clé étrangère commune aux segments, verrous et changements. Les nouvelles identités sont `STANDARD`. Les identifiants déjà présents lors de la migration sont inventoriés `LEGACY` avec un diagnostic ; seule la coïncidence prouvée avec un UUID d'OF est conservée comme indice, jamais comme gamme reconstituée.

La projection lit les opérations restantes, leurs relations, l'avancement explicite, les slots et les calendriers affectés. Une étape terminée sort du reste à faire tout en laissant sa borne aux successeurs. Une fenêtre absente reste vide. Les opérations incomplètes restent diagnostiquées et bloquent les commandes concernées.

MES-019 conserve la formule de reste à faire et la suppression de l'ancienne formule du worker. MES-020 construira la photographie APS serveur à partir de ces contrats.

## Conséquences et compatibilité

- La migration `0007_gammes_operations` est additive et réversible sur une base vierge.
- L'ancien index global de références actives est remplacé par un index par site, source, numéro et séquence normalisée.
- Les colonnes et tableaux JSON ajoutés à la réponse de plan sont additives ; `orderId` peut être `null` pour un segment historique non résolu.
- Les appels de libération doivent désormais fournir `routingId` et les contrôles de révision. Les anciens instantanés sans opérations restent lisibles avec `GAMME_ABSENTE`.
- Le retour arrière applicatif conserve les dernières versions validées. Le `down` SQL qui recrée l'ancien index global peut être refusé si des doublons inter-sites ont été autorisés entre-temps : il faut alors les régulariser sans supprimer l'historique.

## Preuves mesurées

Le [rapport GAM-02](../recette/MES-018-preuve.md) consigne la reproduction avant/après, les 25 tests de persistance, les 7 tests web, les contrôles communs, le schéma relationnel et le décompte de mise à niveau : 2 segments conservés, 2 identités `LEGACY`, 1 correspondance prouvée et 0 gamme fabriquée.

## Retour arrière et condition de révision

Suspendre les nouveaux engagements affectés, conserver le dernier plan validé et revenir à une version applicative compatible avec les colonnes additives. N'exécuter le `down` qu'après inventaire des références actives et des identités héritées.

Réviser cette décision si le modèle de phases, de reste à faire ou de photographie APS ne peut pas consommer les contrats sans conversion faisant perdre des contraintes, ou après REC-02.
