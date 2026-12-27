# @mespa/application — autorisations, identité, audit et registre (MES-005)

Couche application : fonctions pures d'autorisation (refus par défaut, portées
site > section > ressource), hachage Argon2id, TOTP RFC 6238, sessions signées,
port d'audit en ajout seul et registre minimal des modules. Aucun accès direct
à la base : les adaptateurs vivent dans `packages/persistence` (MES-010).

## Preuves SEC-01

- `test/permissions.test.ts` : refus par défaut, portées, permissions effectives.
- `test/identite.test.ts` : Argon2id (hash-wasm, MIT), vecteur RFC 6238 à T = 59 s,
  session HMAC signée (échéance, altération).
- `scripts/sec-01.test.mjs` (CI, PostgreSQL réel) : rôles seedés, journal
  `audit_event` inaltérable (trigger + `REVOKE`), rôle applicatif restreint.

Voir [ADR 0021](../../docs/decisions/0021-securite.md).
