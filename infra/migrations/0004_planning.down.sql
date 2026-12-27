-- 0004 (retour arrière) : supprime le module planning de MES-011.
-- L'extension btree_gist est conservée : elle est partagée et réactivable sans risque.

DROP TABLE IF EXISTS outbox_message;
DROP TABLE IF EXISTS command_receipt;
DROP TABLE IF EXISTS manual_lock;
DROP TABLE IF EXISTS plan_segment_active;
DROP TABLE IF EXISTS plan_change;
DROP TABLE IF EXISTS plan_segment;
DROP TABLE IF EXISTS plan_version;
