DROP VIEW legacy_operation_inventory;

ALTER TABLE plan_segment DROP CONSTRAINT plan_segment_operation_fk;
ALTER TABLE plan_segment_active DROP CONSTRAINT plan_segment_active_operation_fk;
ALTER TABLE plan_change DROP CONSTRAINT plan_change_operation_fk;
ALTER TABLE manual_lock DROP CONSTRAINT manual_lock_operation_fk;
DROP INDEX plan_segment_operation_idx;
DROP INDEX plan_segment_active_operation_idx;
DROP INDEX manual_lock_operation_history_idx;

ALTER TABLE work_order_progress DROP COLUMN operation_id;
DROP TABLE work_order_operation_predecessor;
DROP TABLE work_order_operation_workforce;
DROP TABLE work_order_operation_slot;
DROP TABLE work_order_operation_state;
DROP TABLE work_order_operation;
DROP TABLE operation_identity;

DROP TRIGGER work_order_snapshot_immutable ON work_order_snapshot;
DROP INDEX work_order_snapshot_of_unique;
ALTER TABLE work_order_snapshot DROP COLUMN routing_id;
ALTER TABLE work_order_snapshot DROP COLUMN sealed;
ALTER TABLE work_order_snapshot DROP COLUMN article_revision_id;
ALTER TABLE work_order DROP COLUMN routing_id;
ALTER TABLE work_order DROP COLUMN article_revision_id;

DROP INDEX work_order_external_ref_history_idx;
DROP INDEX work_order_external_ref_active_unique;
ALTER TABLE work_order_external_ref DROP COLUMN site_id;
CREATE UNIQUE INDEX work_order_external_ref_active_unique
  ON work_order_external_ref (source, number, COALESCE(sequence, ''))
  WHERE active;

DROP TABLE routing_step_predecessor;
DROP TABLE routing_step_workforce;
DROP TABLE routing_step_slot;
DROP TABLE routing_step;
DROP TABLE routing;
DROP TABLE article_revision;
DROP TABLE article;

DROP FUNCTION protect_frozen_operation_child();
DROP FUNCTION protect_standard_operation_identity();
DROP FUNCTION validate_operation_predecessor_acyclic();
DROP FUNCTION validate_routing_predecessor_acyclic();
DROP FUNCTION validate_routing_publication();
DROP FUNCTION validate_operation_workforce_section();
DROP FUNCTION validate_operation_slot_section();
DROP FUNCTION protect_frozen_operation();
DROP FUNCTION validate_routing_workforce_site();
DROP FUNCTION validate_routing_slot_site();
DROP FUNCTION protect_published_routing_child();
DROP FUNCTION protect_published_version();
