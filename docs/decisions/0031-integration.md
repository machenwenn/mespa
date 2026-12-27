# ADR 0031 · Lot 2 et conditions de passage au pilote

**Statut** · Orientation de développement retenue à la suite de la revue de [da0dcf7](https://github.com/machenwenn/mespa/commit/da0dcf7191649fa94f798ce91af711a5c8d70b15). L’exécution reste à prouver mission par mission.

## Problème

Une suite peut vérifier correctement un modèle réduit alors que des contraintes ont disparu avant l’appel. Une route de planning peut afficher un OF sans sa véritable gamme. La présence d’un protocole ou d’un script de mesure n’atteste aucune exécution sur site.

| Écart constaté à la revue | Correction attendue |
|---|---|
| `apps/web/lib/contexte.ts` substitue une opération d’une heure et un slot par défaut | MES-018 et 019 restaurent les opérations réelles et le calcul unique |
| `apps/worker/src/simulation.ts` réduit le modèle et omet la quantité de l’OF dans la formule | MES-019 à 023 transmettent les contraintes à CP-SAT |
| `solver/adapter/src/adaptateur.ts` contrôle le cas réduit | MES-024 contrôle la photographie originale |
| Création et prévisualisation acceptent les données de calcul du client | MES-020 et 025 replacent la construction et le résultat sous autorité serveur |
| Composants d’interface et indicateurs disponibles séparément | MES-026 à 029 démontrent l’intégration |
| Premiers outils d’exploitation et protocole de bilan | MES-030 et 031 préparent la décision sur preuves |

## Options et décision

Conserver le socle et le processus CP-SAT, rattacher les flux par étapes et couvrir les régressions dès leur point d’entrée. Une réécriture complète ferait perdre les migrations, les tests et les contrôles transactionnels déjà utiles. Continuer l’extension fonctionnelle avant l’intégration laisserait les défauts de projection contaminer les nouveaux parcours.

Le serveur construit l’entrée canonique et relit le résultat persisté. Les profils et hypothèses sont explicites. Le vérificateur de domaine lit les contraintes originales indépendamment de la conversion. Les entrées invalides restent diagnostiquées. Aucun remplacement silencieux par une opération, une capacité ou un résultat fictif.

## Conséquences, compatibilité et retour

Les ADR 0022 à 0030 documentent les choix du lot 1. Leur périmètre de preuve est complété par le [plan](../plan.md). Les modifications de contrats sont additives si possible, sinon versionnées avec migration des consommateurs. Conserver les anciens résultats en consultation quand leur engagement ne peut être garanti. Le coût inclut des scénarios PostgreSQL, Python et navigateur réellement reliés.

En cas de régression, suspendre les nouveaux engagements affectés, conserver le dernier plan validé et sa consultation, puis revenir à une version applicative compatible avec les données. Ne pas réactiver de calcul incomplet comme repli automatique. Réviser cette décision après [REC-02](../missions/MES-031.md) ou si le modèle d’optimisation et ses contraintes changent.
