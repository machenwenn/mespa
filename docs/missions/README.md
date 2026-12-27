# Mode d’emploi pour les agents · lot 2

**Première vague** · Confier [MES-018](MES-018.md) et [MES-019](MES-019.md) à deux branches distinctes. Si un seul agent est disponible, traiter ces missions dans cet ordre. Le [plan](../plan.md) indique les prérequis, pas l’ordre numérique systématique.

## Message à transmettre à un agent

> Réalise MES-018 dans machenwenn/mespa. Lis AGENTS.md, docs/plan.md, docs/missions/README.md, ta fiche et ses références. Vérifie les dépendances sur ta branche. Commence par reproduire le défaut sur données fictives, développe le parcours demandé et ajoute les contrôles au bon niveau. Exécute la recette ciblée et les vérifications communes. Prépare une PR avec la preuve avant/après, les risques et les limites. Ne lance aucune autre mission ni aucun déploiement.

Remplacer MES-018 par l’identifiant choisi. La mission inclut le code, les consommateurs affectés, le test de régression et la documentation associée. La création de cette fiche n’implémente pas le code.

## Convention de travail

1. Vérifier les PR ouvertes et le commit de départ. Si une dépendance n’est pas intégrée, identifier exactement le contrat absent. Les travaux indépendants peuvent avancer sur une branche dédiée. Aucun remplacement silencieux par des données artificielles.
2. Écrire un exemple échouant avant correction. Pour une nouvelle fonction, poser un résultat attendu calculé indépendamment. Relier chaque test à son code de [recette](../recette/lot-2.md). Scinder une grande mission en PR liées si utile et conserver son état ouvert jusqu’à la preuve intégrée.
3. Décrire dans la PR les fichiers modifiés et le responsable du contrat commun. Les chemins donnés correspondent à la base auditée et peuvent évoluer. Les numéros de migrations doivent être uniques au moment de la fusion. Ne pas réécrire les migrations historiques.
4. Si deux agents partagent un contrat, fusionner d’abord une évolution additive avec tests de lecture ancienne et nouvelle. Mettre à jour schémas, OpenAPI, adaptateurs et jeux de tests ensemble. Reconstruire les paquets partagés avant les essais. Rejouer les tests des deux branches après intégration.
5. Les libellés, messages et indications d’exploitation sont en français. Préserver les API déjà utilisées ou livrer une transition documentée. Ne pas renommer un module existant sans nécessité. Garder les données et les comptes de test isolés.

## Contrats de passage

| Producteur | Consommateur | Preuve minimale |
|---|---|---|
| 018 et 019 | 020 et 026 | Même UUID et même charge entre OF libéré, lecture PostgreSQL et projection |
| 020 | 021, 025 et 027 | Photographie stable, version d’entrée, fenêtres réelles et relecture transactionnelle |
| 021 à 023 | 024 | Résultat par segment et phase, motifs, paramètres et statut de preuve |
| 024 | 025 | Vérification rattachée à l’entrée originale et au résultat exact |
| 025 et 027 | 028 | Prévisualisation serveur, engagement conditionnel et convergence SSE |
| 026 à 028 | 029 | Parcours pilotable au navigateur avec droits et sessions réels |
| 029 et 030 | 031 | Exécutions reproductibles et artefacts de mesure rattachés au même candidat |

## Responsabilités lors des travaux parallèles

- 018 possède gammes, migrations d’opérations et projection de lecture. 019 possède calculs et suppression de l’ancienne formule du worker. Les deux utilisent la fonction de domaine existante comme point de rencontre.
- 020 possède la construction d’entrée et les schémas APS. 026 possède l’administration, les formulaires et les commandes de référentiels. Éviter les modifications simultanées du fichier d’export commun et du lockfile.
- 021 à 025 font évoluer le même modèle par incréments. 027 peut intégrer les interactions de Gantt à part. Coordonner les changements de `packages/domain/src/plan.ts` et de persistance avec le responsable de la chaîne APS. 028 réalise la jonction et intègre le paramétrage des profils.
- 029 possède le banc Playwright commun. Les parcours introduits plus tôt restent maintenus par leurs auteurs. 030 ajoute les mesures. 031 rassemble les preuves sans modifier leurs seuils rétroactivement.

## États de livraison

**À faire → en cours → en revue → vérifiée.** Utiliser « bloquée » avec raison et test à reprendre en cas d’empêchement. Une PR fusionnée atteste la présence du changement. Pour déclarer la mission vérifiée, joindre les preuves demandées et les exécutions pertinentes sur la version intégrée. Rapporter distinctement les contrôles impossibles, ignorés ou simulés. Le statut du pilote se décide avec le [protocole du site](../exploitation/pilote-protocole.md).

## Rapport minimal

Copier [le modèle de preuve](../recette/preuve.md) dans la PR ou dans un rapport associé. Les contrôles communs sont dans [AGENTS.md](../../AGENTS.md). Une modification purement documentaire utilise les contrôles documentaires. Une livraison fonctionnelle doit exercer les couches qu’elle modifie. Les étapes portant sur le site restent sous responsabilité humaine.
