# Prototype Gantt libre (MES-003)

Prototype du composant Gantt demandé par le [plan](../../../docs/plan.md) (MES-003) et la [spécification de planning](../../../docs/specs/planning.md) (REQ-GANTT-003, cas GNT-01). L'arbitrage entre bibliothèques libres et vue virtualisée interne est consigné dans [l'ADR 0013](../../../docs/decisions/0013-gantt.md).

Ce prototype est volontairement **hors du workspace pnpm** (`prototypes/` n'est pas dans `pnpm-workspace.yaml`) : il n'ajoute aucune dépendance au manifeste racine et ne dépend ni de Next.js ni de la base. Toute la faisabilité (translation stricte, collisions, fermetures, clavier) vit dans des fonctions pures de `src/`, exécutables et testées en Node, sans navigateur.

## Contenu

| Fichier | Rôle |
|---|---|
| `src/types.ts` | Modèle : segments [début, fin[ en secondes UTC relatives, fermetures, commande de déplacement |
| `src/deplacement.ts` | Translation stricte de l'opération entière (delta uniforme), rejet des champs interdits, refus intégral sur collision ou fermeture |
| `src/clavier.ts` | Mapping clavier pur (flèches ± quantum, Entrée, Échap) |
| `src/fenetrage.ts` | Virtualisation : segments visibles d'une ressource dans une fenêtre, liste de rendu |
| `src/donnees.ts` | Scène de démonstration à deux segments et générateur déterministe |
| `src/ui.ts` + `index.html` | Point d'entrée navigateur (comparaison visuelle avant/après, clavier, « API directe ») |
| `test/gnt-01.test.ts` | Cas de recette GNT-01, au clavier et par l'API directe |
| `test/fenetrage.test.ts` | Tests de la virtualisation |
| `bench/mesure.mjs` | Mesure du rendu de 5 000 segments sur le matériel courant |

## Commandes

Depuis la racine du dépôt (Node.js ≥ 22.18, exécution TypeScript native) :

```sh
node --test prototypes/gantt/test/*.test.ts   # tests du prototype (GNT-01 + fenêtrage)
node prototypes/gantt/bench/mesure.mjs        # mesure 5 000 segments → bench/dernier-mesure.json
node prototypes/gantt/scripts/build-ui.mjs      # transpile src/ → dist/ pour le navigateur
node_modules/.bin/tsc -p prototypes/gantt/tsconfig.json   # typecheck strict du prototype
```

Pour ouvrir l'interface : `node prototypes/gantt/scripts/build-ui.mjs` puis servir le dossier statiquement, par exemple `node -e "const h=require('node:http'),f=require('node:fs'),p=require('node:path');h.createServer((q,s)=>{const u=q.url==='/'?'/index.html':q.url;try{s.end(f.readFileSync(p.join('prototypes/gantt',u)))}catch{s.statusCode=404;s.end()}}).listen(8080)"` et ouvrir http://localhost:8080/.

## Limites du prototype

- Pas de redimensionnement : aucune poignée n'est affichée et les champs interdits sont rejetés côté logique (comme le fera le serveur).
- La prévisualisation hors ligne reste indicative ; seule la commande validée (ici `deplacerOperation`) produit un changement d'état.
- La mesure de `bench/` porte sur la construction de la liste de rendu virtualisée en Node ; le rendu navigateur réel (pixels) n'est pas mesuré dans ce prototype.
