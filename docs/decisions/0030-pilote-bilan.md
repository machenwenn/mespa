# ADR 0030 · Protocole de pilote en parallèle et bilan

- **Date** : 2027-01-11
- **Statut** : Acté
- **Tâche** : MES-017 (dépend de MES-016)
- **Preuves** : PIL-01 (protocole documenté) ; décision humaine à documenter

## Problème observable

Avant toute utilisation réelle, le commanditaire exige un pilote en parallèle :
rejouer des journées de production sur MESPA à côté de l'outil existant, mesurer
les écarts et documenter une décision humaine (docs/produit.md point 6 ;
docs/exploitation.md « Décision de pilote »).

## Décision

**Protocole documenté** dans `docs/exploitation/pilote-protocole.md` :
- prérequis (recette signée, revue de sécurité, retour arrière éprouvé,
  utilisateurs formés, restauration exercée, mesures PERF-01) ;
- déroulement des journées communes (préparation, exécution parallèle,
  recueil des mesures, avis des ordonnanceurs) ;
- grille de recueil par journée (retards, changements, interventions manuelles,
  temps de préparation, incidents) ;
- modèle de bilan avec case de décision humaine (autorisation, poursuite, arrêt).

**Principe directeur** : la décision d'utilisation réelle est humaine et
documentée ; aucune bascule de section tant qu'un écart critique reste inexpliqué.

## Conséquences

- **Compatibilité** : documentary uniquement ; aucun code modifié.
- **Limites** : l'exercice du pilote et la décision relèvent du commanditaire et
  des utilisateurs du site ; ce dépôt fournit le cadre et les outils de mesure.

## Retour arrière

Supprimer `docs/exploitation/pilote-protocole.md`.

## Condition de révision

Réviser après le premier pilote réel pour ajuster la grille de recueil et les
seuils de décision à partir des mesures observées sur site.
