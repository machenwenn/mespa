# Contrat REST et flux SSE

Contrat cible. Les schémas et routes du lot 1 sont à aligner sur [MES-020](../missions/MES-020.md) et [MES-025](../missions/MES-025.md). Toutes les routes utilisent le préfixe `/api/v1` et les portées site, section et ressource. UUID, timestamps ISO avec décalage, durées entières en secondes. Ne jamais faire confiance au périmètre envoyé par le client.

| Méthode et chemin | Droit minimal | Effet attendu |
|---|---|---|
| POST `/work-orders` et `/work-orders/{id}/release` | `work-order.create` puis `work-order.release` | Créer puis figer la gamme |
| GET `/sections/{id}/plan?from=…&to=…&cursor=…` | `planning.read` | Projection fenêtrée avec ETag, curseur, version et horodatage |
| POST `/operations/{id}/move` | `planning.move` | Translation stricte. Exiger aussi `planning.lock` si verrou demandé |
| POST `/operations/{id}/locks` et DELETE `/locks/{id}` | `planning.lock` | Ajouter ou retirer selon la portée et le motif |
| POST `/simulations` | `aps.simulate` | 202, identifiants de simulation et de job, URL de suivi |
| GET `/simulations/{id}` et `/jobs/{id}` | `aps.read` | Résultat, progression, indicateurs, statuts et explications |
| POST `/simulations/{id}/preview` | `aps.read` | Recomposer le plan pour les OF sélectionnés, retourner résumé et jeton lié aux versions |
| POST `/simulations/{id}/apply` | `aps.apply` et droits du périmètre | Confirmer exactement la sélection prévisualisée |
| POST `/simulations/{id}/discard` | `aps.discard` | Abandon audité |
| GET `/sections/{id}/versions` | `planning.history` | Versions et différences autorisées |
| POST `/versions/{id}/restore-preview` | `planning.restore` | Créer une proposition de restauration soumise à validation |
| GET `/sections/{id}/events` | `planning.read` et filtrage par événement | Flux SSE authentifié |

La projection de plan expose aussi `operations`, `unplaced`, `diagnostics` et `totalRemainingSeconds`. Les opérations sont lues depuis les instantanés figés, jamais reconstituées depuis le corps client. `includeCompleted=true` rend l'historique des OF terminés consultable avec le même droit de lecture. Un segment historique non résolu porte `orderId: null` et reste inventorié dans `legacy_operation_inventory`.

## Contrats à raccorder au lot 2

- Création de simulation · le client transmet `sectionId`, horizon, sélection, référence de profil et variantes autorisées. Le serveur fixe la photographie et renvoie 202. Aucun `payload` libre.
- Prévisualisation · seuls les `workOrderIds` sont choisis par le client. Le serveur retrouve les segments dans le résultat vérifié, recompose le plan et lie la réponse à un jeton. Refuser toute propriété `segmentsProposes`.
- Application · contrôler l’empreinte métier par relecture des données pertinentes dans la transaction et non par comparaison avec la seule valeur enregistrée. Un succès publie l’identifiant de la version engagée.
- Restauration · la route existante `POST /versions/{id}/restore` doit devenir une confirmation liée à une prévisualisation. Documenter la transition du client, refuser les commandes anciennes sans prévisualisation et couvrir l’absence de mutation lors du refus.

## Exemple de commande de déplacement

```http
POST /api/v1/operations/ab50ce24-5ea7-4803-b399-c65bb516eac7/move HTTP/1.1
Content-Type: application/json
If-Match: "plan-18"
Idempotency-Key: 073d2bf3-8bf2-409c-90ab-95e4116ddc70

{"startAt":"2027-01-11T09:00:00+01:00","lock":true,"reason":"Créneau confirmé avec l’atelier"}
```

Exemple hors en-têtes de session et CSRF. Schéma strict. Refuser toute propriété inconnue. La réponse fournit la nouvelle version, les segments résultants et la corrélation. Pour l’application, le corps contient `workOrderIds`, `previewToken` et `reason`. La clé d’idempotence est liée à l’acteur, à la commande et au contenu canonique. Rejouer la réponse pour une requête identique encore autorisée. Une même clé avec un contenu différent produit 409.

Erreurs `application/problem+json` avec code stable, titre localisé, statut, détail sûr, paramètres et `correlationId`. 401 session absente, 403 droit refusé, 409 conflit métier, 412 version périmée, 422 contenu invalide, 428 précondition manquante. Borner corps, tailles de lots, horizon, chaînes et profondeur. Aucun détail d’OF hors portée.

## REQ-SSE-001 · Temps réel

Émettre après validation transactionnelle via une outbox. Identifiant durable ordonné par flux, type et version de contrat. Exemples de types : `plan.committed`, `lock.changed`, `simulation.stale`, `job.progress` et `job.finished`.

```text
id: 1458
event: plan.committed
data: {"schemaVersion":1,"planVersion":19,"scope":"section"}
```

Le client relit les données autorisées, déduplique les événements et refuse les versions régressives. Pendant un glissement, conserver la version initiale et reporter le rafraîchissement. La sauvegarde reste conditionnelle. Envoyer un signal de vie, couper le buffering du proxy et arrêter le flux sur expiration ou retrait des droits. À la reconnexion, reprendre depuis `Last-Event-ID` ou recharger la projection complète si le curseur a expiré. Interrogation périodique de secours en cas d’interruption prolongée. La livraison peut être répétée, les consommateurs sont idempotents.

L’API REST sert au premier jalon. Pour le futur adaptateur ERP SOAP, prévoir contrats de conversion, clé source, ordre, réconciliation des doublons et politique de reprise. Aucun échange avec un ERP réel dans le prototype.
