# 0021 · Identité locale, autorisations et audit (MES-005)

- **Date** : 2026-12-27
- **Statut** : Acté pour le premier jalon
- **Lié à** : [plan](../plan.md) MES-005, [exploitation](../exploitation.md), recette SEC-01, ADR 0010 et 0014

## Problème observable

Le premier jalon a besoin de comptes locaux, de droits par rôle et portée avec refus par
défaut, d'un journal d'audit inviolable et d'un registre minimal des modules — le tout
vérifiable sur PostgreSQL réel, sans SSO ni fournisseur tiers (ADR 0014).

## Options évaluées

| Critère | hash-wasm (Argon2id, MIT) | argon2 natif (node-argon2) | crypto scrypt (natif) |
|---|---|---|---|
| Licence | MIT, WASM embarqué | MIT, binaire natif précompilé | aucune dépendance |
| Installation CI Ubuntu | aucune compilation | binaire précompilé, risque de plateforme | natif |
| Conformité spec (Argon2id) | oui | oui | non (scrypt) |

TOTP : implémentation RFC 6238 en `node:crypto` (HMAC-SHA1) plutôt qu'une dépendance,
validée sur les vecteurs officiels de la RFC. Sessions : jeton signé HMAC-SHA256 à
échéance, cookie HttpOnly côté web (hors de ce paquet).

## Décision

- **hash-wasm 4.13.0** (MIT) pour Argon2id, paramètres OWASP usuels (19 Mio, 3 itérations,
  parallélisme 1), sel aléatoire de 16 octets, mot de passe minimum 12 caractères.
- **TOTP maison** (`packages/application/src/totp.ts`), testé contre le vecteur RFC 6238
  à T = 59 s, fenêtre d'une période ; MFA obligatoire pour le rôle `admin`.
- **Autorisations pures** dans `packages/application/src/permissions.ts` : refus par
  défaut, portées site > section > ressource résolues par chaîne de parenté explicite.
- **Audit en ajout seul côté base** : trigger PostgreSQL `audit_event_ajout_seul` qui
  lève une exception sur tout `UPDATE`/`DELETE`, plus `REVOKE UPDATE, DELETE … FROM
  PUBLIC`. Le rôle applicatif (`mespa_app`) reçoit `SELECT, INSERT` sur le journal et
  `SELECT` sur les tables de droits : il ne peut ni modifier ni effacer le journal.
- **Registre minimal** `module_registry` : nom, version, contrat, activation, permissions.

## Conséquences

- Migration `0002_securite` réversible ; CI : job `securite` exécutant
  `node --test scripts/sec-01.test.mjs` sur le service PostgreSQL (rôles seedés,
  immutabilité du journal testée même en superutilisateur et via le rôle applicatif).
- Les mots de passe en clair ne sont jamais journalisés ni sérialisés.
- SSO/OIDC reste un lot ultérieur (ADR 0014) via un port OIDC.

## Compatibilité

Aucune dépendance du domaine vers l'infrastructure. `packages/application` ne connaît
que des ports (ex. `AuditPort`) ; l'adaptateur `pg` arrivera avec la persistance (MES-010).

## Retour arrière

Supprimer la branche `feat/MES-005-securite`, la migration 0002 et
`packages/application` ; revenir à ADR 0014 « comptes locaux » non implémentés.

## Preuves mesurées

- `pnpm --filter @mespa/application test` : permissions (refus par défaut, portées),
  Argon2id, TOTP (vecteur RFC 6238), session signée, audit, registre — au vert.
- `node --test scripts/sec-01.test.mjs` (CI, PostgreSQL 17) : rôles seedés, journal
  inaltérable, rôle applicatif restreint — au vert.

## Condition de révision

Reouvrir si un SSO devient prioritaire, si Argon2id doit être remplacé (ex. Argon2id
indisponible hors ligne) ou si la rétention du journal doit évoluer.
