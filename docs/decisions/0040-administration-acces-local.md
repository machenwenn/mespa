# ADR 0040 · Administration scopée et accès local persistant

- Date : 2026-12-28
- Statut : acté pour MES-026, preuve technique locale en revue
- Mission : [MES-026](../missions/MES-026.md) · cas ADM-02

## Problème observable

L’accueil annonçait des composants futurs, l’en-tête `x-mespa-user` était accepté sans session, un second slot violait une contrainte unique et les référentiels n’avaient pas de parcours d’administration complet. Les groupes d’alternatives devaient en outre être consommés sans modifier les gammes ou OF historiques. Il fallait un atelier configurable sans SQL manuel, avec droits par portée, MFA, concurrence et récupération auditée.

## Options évaluées

| Option | Sécurité et portée | Historique et concurrence | Exploitation | Décision |
|---|---|---|---|---|
| Conserver l’en-tête d’identité et des formulaires directs SQL | Identité usurpable, contrôles dispersés | Aucun reçu commun | Simple au départ mais non auditable | Rejetée |
| Jeton signé seul, stocké seulement dans le navigateur | Signature vérifiable mais révocation et désactivation difficiles | Expiration possible, état courant non relu | Peu d’infrastructure | Rejetée seule |
| Session signée relue dans PostgreSQL, MFA et CSRF | Identité, expiration, révocation et compte actif revérifiés | Révocation persistante après redémarrage | Secret injecté, cookies durcis | Retenue |
| Droits administrateur implicites sur toutes les sections | Simple mais fuite inter-sections | Effets non bornés | Rôles difficiles à déléguer | Rejetée |
| Portée explicite globale/site/section/ressource, déduite côté serveur | Refus par défaut et héritage contrôlé | Verrous et reçus par acteur/commande | Navigation filtrée par droits | Retenue |
| Groupes résolus à chaque lecture | alternatives vivantes | Une gamme publiée changerait avec le groupe | Comportement historique instable | Rejetée |
| Groupes résolus et matérialisés à la publication | Références du même site contrôlées par triggers | Slots figés, OF inchangés | Expansion explicite et testable | Retenue |

## Décision

1. **Amorçage local unique.** Un verrou consultatif `260026` sérialise la création du premier administrateur global et du site initial. Argon2id hache les mots de passe, TOTP RFC 6238 est obligatoire, cinq échecs verrouillent le compte quinze minutes et les refus de connexion restent génériques. Aucun identifiant ou secret n’est livré.
2. **Sessions persistantes.** Le jeton signé porte `sub`, `sid`, `purpose` et expiration. Seule son empreinte SHA-256 est stockée. Les purposes `session` et `mfa-pending` sont distincts ; ce dernier expire après 600 s. Chaque lecture vérifie signature, empreinte, expiration, révocation et compte actif. Les cookies sont HttpOnly, SameSite=Strict et Secure en production.
3. **CSRF et contrats stricts.** Les POST exigent cookie et en-tête `x-mespa-csrf` identiques et une origine de même hôte. Les corps sont limités à 64 Kio en octets réellement lus. Les schémas Zod refusent les propriétés inconnues et les durées de réglage/démarrage n’ont pas de défaut.
4. **Administration bornée.** La persistance déduit la portée de la cible et revérifie le droit courant. Seule une attribution `global` explicite couvre toutes les portées locales. Les commandes partagent transaction, version optimiste lorsque l’entité est mutable, clé d’idempotence liée à l’acteur et au contenu, audit et outbox. Les simulations concernées deviennent `STALE` et leurs jobs en file `CANCELLED`.
5. **Référentiels et historique.** Plusieurs slots par machine sont uniques par `(resource_id, label)`. Les affectations de calendrier ne se chevauchent pas. Les groupes d’alternatives sont résolus dans le même site puis matérialisés dans `routing_step_slot` à la publication. Leur modification ultérieure ne change ni une gamme publiée ni un OF. Les instantanés de libération conservent les 39 600 s de GAM-02.
6. **Temps et avancement.** Les dates locales sont résolues dans le fuseau du site puis échangées en UTC. Les heures inexistantes ou ambiguës sont refusées. L’aperçu distingue `OUVERT`, `FERME`, `ZERO` et `INCONNU`. L’avancement conserve reste validé, reste calculé, origine, version et motif. Pour raccorder les timestamps PostgreSQL à millisecondes à CP-SAT, la projection utilise des arrondis conservateurs documentés dans la spécification API, refuse de déplacer un segment figé non aligné et laisse le contrôleur original juger le résultat sur les timestamps exacts.
7. **Récupération auditée.** `scripts/recovery.mjs` est réservé à PostgreSQL loopback avec approbation et nom de base confirmés, opérateur et motif explicites. Il ne cible qu’un administrateur global, réactive le compte, réinitialise le MFA, révoque les sessions et peut changer le mot de passe fourni par l’opérateur. Il n’affiche aucun secret et journalise succès ou refus.

## Conséquences

- L’ancien en-tête `x-mespa-user` et les anciennes routes sans session ne sont plus des chemins applicatifs valides. Les tests utilisent de vraies lignes `auth_session` et de vrais cookies signés.
- `admin` ne possède plus implicitement `planning.move`, `planning.lock`, `planning.restore`, `aps.apply` ou `aps.discard`. L’ordonnanceur conserve les droits qui lui sont explicitement attribués.
- La navigation et les lectures filtrent sites, sections, ressources, utilisateurs, droits, audit et événements. Un refus hors portée ne modifie pas la cible et produit un audit de refus.
- Les profils de section affichent la version MES-023 disponible. Leur raccordement final reste MES-028 ; le banc à deux navigateurs reste MES-029.
- La migration `0013_administration` ajoute les sessions, verrous, permissions et contraintes. Son retour refuse les affectations globales, les multi-slots incompatibles, les brouillons à groupes et les nouvelles preuves d’avancement qui seraient perdus.

## Compatibilité et retour arrière

Les instantanés et révisions publiées des migrations précédentes sont conservés. Les slots de groupes sont matérialisés avant publication, donc la suppression du lien de brouillon lors d’un retour ne perd pas une alternative déjà publiée. `up → down → up` est exigé sur base neuve. Une upgrade depuis `0012` avec données représentatives et les refus de retour sont consignés dans la preuve. Le retour applicatif ne supprime jamais une révision publiée.

## Preuves et révision

La [preuve ADM-02](../recette/MES-026-preuve.md) consigne les commandes, versions, comptes réels, défauts avant/après, migrations, tests HTTP/PostgreSQL et le parcours Chromium avec captures synthétiques. Sont hors de cette décision la validation métier signée, le pilote, les volumes ATELIER/CALCUL/VOLUME, la recette à deux navigateurs et les mesures de charge. Réviser cet ADR si une consommation de groupe contourne le figement, si une lecture fuit une portée ou si la récupération peut être exécutée sans double approbation locale.
