-- 0002 (retour arrière) : supprimer identité, autorisations, registre et audit.

DROP TRIGGER IF EXISTS audit_event_ajout_seul ON audit_event;
DROP FUNCTION IF EXISTS audit_append_only();

DROP TABLE IF EXISTS module_registry;
DROP TABLE IF EXISTS audit_event;
DROP TABLE IF EXISTS user_role;
DROP TABLE IF EXISTS scope;
DROP TABLE IF EXISTS role_permission;
DROP TABLE IF EXISTS permission;
DROP TABLE IF EXISTS role;
DROP TABLE IF EXISTS mespa_user;
