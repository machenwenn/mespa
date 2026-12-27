# 0013 · Composant Gantt libre (MES-003)

- **Date** : 2026-12-27
- **Statut** : Acté pour le prototype, réversible à la revue des prototypes
- **Lié à** : [plan](../plan.md) MES-003 et MES-014, ADR 0011, [REQ-GANTT-003](../specs/planning.md), cas [GNT-01](../recette/README.md)

## Problème observable

Le planning de MESPA doit afficher jusqu'à 5 000 segments visibles sur des lignes de ressources virtualisées, permettre un déplacement **strictement temporel** de l'opération entière (aucun redimensionnement, aucun changement de ressource, durée ou quantité), rester pilotable au clavier (WCAG 2.2 AA) et ne jamais coupler la faisabilité au navigateur : la même règle doit être rejouable hors interface. Il faut choisir entre bibliothèques libres et une vue virtualisée interne, en vérifiant la licence des fonctionnalités réellement nécessaires.

## Options évaluées

Critères communs : licence couvrant les fonctionnalités nécessaires (déplacement, clavier, virtualisation, lignes de ressources) ; virtualisation de 5 000 segments ; compatibilité avec la translation stricte sans redimensionnement ; accessibilité clavier ; indépendance de la logique de faisabilité vis-à-vis du navigateur ; coût d'intégration.

| Option | Licence vérifiée | Avantages | Inconvénients | Verdict |
|---|---|---|---|---|
| Frappe Gantt (`frappe/gantt`) | MIT (© 2024 Frappe Technologies Pvt. Ltd., `license.txt`) | Léger, SVG, drag natif | Pas de virtualisation, pas de navigation clavier native, redimensionnement des extrémités intégré et à désactiver | Écarté pour le prototype |
| dhtmlx Gantt Community Edition | MIT (édition communautaire ; les versions ≤ 9 restent GPL v2) | Smart rendering annoncé au-delà de 30 000 tâches, navigation clavier, drag | Le modèle d'interaction (drag libre, redimensionnement, snapping) doit être entièrement neutralisé pour respecter REQ-GANTT-003 ; les vues par ressource avancées et l'édition de liens sont en édition PRO | Repli acceptable |
| SVAR React Gantt (`@svar-ui/react-gantt`) | Cœur MIT, mais les vues par ressource et l'affectation de ressources sont PRO (commercial) | — | La fonctionnalité cœur du planning (lignes de ressources) n'est pas dans l'édition libre | Écarté |
| Vue virtualisée interne (prototype `prototypes/gantt`) | Aucune dépendance de licence | Contrôle total du déplacement strict, clavier natif, aucune poignée de redimensionnement, logique pure testable en Node, coût nul | Effort de développement interne à poursuivre en MES-014 | **Retenu pour le prototype** |

## Décision

Prototyper le Gantt en **vue virtualisée interne** dans [`prototypes/gantt`](../../prototypes/gantt/README.md) : index par ressource trié par début, fenêtre glissante en O(log n + k) par ligne, mapping clavier pur, et translation stricte de l'opération entière (`deplacerOperation`) avec rejet des champs interdits (durée, ressource, quantité, efficience, découpage) et refus intégral sur collision ou fermeture. dhtmlx Gantt Community Edition (MIT) reste l'option de repli si MES-014 a besoin d'édition avancée ; aucune bibliothèque n'est ajoutée au manifeste racine ni au lockfile. Le prototype est volontairement hors du workspace pnpm.

## Conséquences

- La faisabilité du déplacement est identique au clavier et par l'« API directe » : même fonction pure, testée en Node (GNT-01).
- Le domaine et l'API restent indépendants du composant Gantt ([architecture](../architecture.md)) ; MES-014 branche ce prototype sur le planning réel et les SSE.
- Le rendu navigateur en pixels n'est pas mesuré dans ce prototype ; seule la construction de la liste de rendu virtualisée l'est.

## Compatibilité

Node.js ≥ 22.18 (exécution TypeScript native avec effacement de types) pour les tests et la mesure du prototype ; TypeScript strict via `prototypes/gantt/tsconfig.json`. Aucun changement des paquets du workspace ni de la CI.

## Retour arrière

Supprimer la branche `feat/MES-003-gantt` : le prototype vit dans `prototypes/gantt` et l'arbitrage dans ce fichier ; aucune dépendance, migration ni contrat du socle n'est touché. Tester ensuite le repli dhtmlx Gantt Community (MIT) si la revue des prototypes l'exige.

## Preuves mesurées

- `node --test prototypes/gantt/test/*.test.ts` : **8 tests, 8 succès** — GNT-01 (deux segments déplacés d'un même delta 09–11/12–13 pour +1 h, écart d'une heure conservé, refus des champs interdits, refus intégral sur collision et sur fermeture, clavier ≡ API directe) et fenêtrage sur 5 000 segments.
- `node_modules/.bin/tsc -p prototypes/gantt/tsconfig.json` : typecheck strict sans erreur.
- `node prototypes/gantt/bench/mesure.mjs` : 5 000 segments sur 200 ressources, fenêtre de 8 h balayée sur 200 vues, construction de la liste de rendu — **min 0,055 ms, p50 0,074 ms, p95 0,206 ms, max 1,55 ms** par vue. Matériel documenté : Intel Core Ultra 5 125H, 18 cœurs logiques, 16 Go, win32 x64, Node v22.19.0, mesuré le 2026-12-27 (résultat archivé dans `prototypes/gantt/bench/dernier-mesure.json`).

## Condition de révision

Rouvrir à la revue des prototypes (avant MES-014) si la mesure navigateur réelle contredit la mesure Node (rendu de 5 000 segments non fluide), ou si une bibliothèque sous licence MIT ajoute nativement le déplacement strict sans redimensionnement avec virtualisation et clavier.
