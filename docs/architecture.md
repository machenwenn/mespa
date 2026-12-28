# Architecture de référence

Le socle comprend une application Next.js, des paquets TypeScript, PostgreSQL, un worker Node et un adaptateur CP-SAT isolé en Python. Le diagramme décrit le parcours cible. Les [missions du lot 2](plan.md) précisent les raccordements et les preuves encore nécessaires.

```mermaid
flowchart LR
  U[Ordonnanceur] --> W[Next.js et React]
  W --> A[Cas métier]
  A --> D[Domaine TypeScript]
  A --> P[(PostgreSQL)]
  P --> J[Worker Node.js]
  J --> O[Solveur isolé]
  J --> D
  J --> P
  P --> E[Événements validés]
  E -->|SSE| W
```

## Responsabilités des dossiers

| Dossier cible | Responsabilité | Limite |
|---|---|---|
| `apps/web` | Next.js App Router, React, adaptateurs REST, SSE et UI | Aucune décision de faisabilité ni requête SQL dans les pages |
| `apps/worker` | File persistante, appels au solveur, validation et reprise | Aucun rendu web |
| `packages/domain` | Calculs, calendriers, ressources, OF, contraintes et vérificateur de planning | Aucune dépendance d’infrastructure |
| `packages/application` | Cas d’utilisation purs, autorisations et ports | Aucun accès direct à l’infrastructure |
| `packages/contracts` | Validation Zod, types, schémas JSON et OpenAPI versionnés | Pas d’entités ORM exposées |
| `packages/persistence` | Client `pg`, transactions, migrations SQL relues, projections et adaptateurs PostgreSQL | Propriétaire explicite par table |
| `solver` | Adaptateur du solveur retenu, dépendances verrouillées et tests de modèle | Entrées et sorties sérialisées, aucun accès direct à la base |
| `infra` | Compose, proxy TLS, migrations, sauvegardes et supervision | Aucun secret commité |

Un module commence comme dossier. Introduire un paquet indépendant quand le contrat est stable. Identité, permissions et audit sont transverses. Organisation, ressources et calendriers fournissent les capacités. Articles et gammes alimentent les OF. Le module APS possède ses brouillons. Seul le module planning écrit les engagements. Aucune lecture des tables internes d’un autre module depuis le domaine.

Le registre simple déclare nom stable, version, contrat, dépendances, permissions, routes, migrations et responsable. Une activation vérifie la compatibilité. Un module désactivé conserve ses données et ne traite plus de commandes ou d’événements. Livrer le code par le pipeline. Aucune installation d’archive depuis le navigateur.

## Modèle relationnel minimal à traduire en migrations

| Propriétaire | Entités et contraintes |
|---|---|
| Organisation et ressources | Site, Section, Resource, ResourceCapacitySlot, ResourceGroup, WorkforcePool, StaffingWindow. Un slot appartient à une seule ressource. |
| Calendriers | Calendar, CalendarAssignment, Cycle, Shift, CalendarException. Affectations temporelles cohérentes et révisions datées. |
| Gammes et OF | ProductRevision, ProcessPlan, OperationDefinition, RoutingStepGroup, WorkOrder, WorkOrderExternalRef, WorkOrderSnapshot, WorkOrderOperation, OperationSnapshot et ScheduleDependency. Figer les temps, alternatives et révisions. |
| APS | SchedulingProfile, InputSnapshot, ScheduleSimulation, SimulationSegment, Reason et Job. Paramètres et résultats immuables par exécution. |
| Planning | PlanCommitment, PlanChange, ScheduledSegment, ManualLock. Conserver la projection active séparément des versions historiques. |
| Plateforme | User, AuthSession, Role, Permission, Scope, AuditEvent, CommandReceipt, IntegrationOutboxMessage. Inbox à prévoir pour les flux entrants. |

UUID internes, clés étrangères et contrôles SQL. Unités explicites, quantités décimales et durées en secondes. Unicité de (opération, index) sur les segments actifs. Vérifier la correspondance du couple ressource et slot. Interdire les chevauchements sur la projection active avec `btree_gist` et `EXCLUDE USING gist (capacity_slot_id WITH =, tstzrange(start_at, end_at, '[)') WITH &&)`. Exiger les colonnes non nulles et `end_at > start_at`. Les brouillons et archives n’occupent aucun slot. Protéger séparément la capacité agrégée du personnel. Depuis MES-022, les segments historisés et actifs conservent leurs phases et les plages d'effectif refusent tout chevauchement ambigu, afin que les commandes manuelles et APS recalculent les mêmes cumuls.

## Administration et sessions locales

Le domaine reste pur et la persistance possède les transactions. Le web valide les contrats mais ne décide ni de l’identité, ni de la portée, ni de la version de gamme, ni de la charge. Chaque lecture et commande d’administration revérifie le compte actif et le droit courant sur la portée déduite de la cible. Les sessions signées sont aussi relues dans PostgreSQL : empreinte du jeton, purpose, expiration, révocation et état du compte.

Les groupes d’alternatives sont résolus par la persistance à la publication, puis matérialisés dans les slots immuables. Les commandes à effet partagent le verrou de périmètre, le reçu d'idempotence, l’audit et l’outbox dans la même transaction. Les aperçus de calendrier et de libération sont des lectures sans mutation. La récupération locale utilise un script loopback explicitement approuvé et le même journal ; elle ne fait pas partie des parcours navigateur anonymes.

## Exécution du calcul

1. Construire une photographie cohérente en transaction courte. Créer le job et son identifiant de corrélation. Fermer la transaction avant le solveur.
2. Réserver le job avec `FOR UPDATE SKIP LOCKED`, bail, compteur d’essais et jeton de possession. Renouveler le bail et publier la progression. Borner CPU, mémoire, durée et volume des échanges. Aucune entrée utilisateur ne devient une commande shell.
3. Valider le résultat avec un vérificateur indépendant et le schéma versionné. Persister sous condition que le bail soit encore valable. Un worker ancien ne doit pas écraser le résultat d’une reprise. Annuler proprement, borner les reprises et isoler les échecs définitifs.
4. L’ordonnanceur applique via le [protocole de planning](specs/planning.md). Le solveur ne possède aucun accès aux engagements.

## Contrats de passage du lot 2

Un instantané de libération fige les opérations. La photographie de simulation assemble ces opérations avec les capacités et engagements du moment. Le modèle du solveur en est une projection vérifiable. Le résultat ne devient applicable qu’après contrôle sur la photographie initiale et nouvelle validation dans la transaction d’engagement. Seule la version validée déclenche le rafraîchissement du plan actif. Voir [ADR 0031](decisions/0031-integration.md).

## Technologies candidates

pnpm workspaces, TypeScript strict, React Hook Form et Zod, TanStack Query pour les lectures, Tailwind et composants accessibles. Tests Vitest, Testcontainers, Playwright et k6 ou équivalent. File PostgreSQL initiale sans broker supplémentaire. Comparer les coûts d’exploitation avant toute séparation en services. Le domaine reste indépendant du choix du composant Gantt et du moteur d’optimisation.
