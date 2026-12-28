DROP TRIGGER scheduling_profile_immutable ON scheduling_profile;
DROP TRIGGER scheduling_profile_validate ON scheduling_profile;
DROP FUNCTION protect_scheduling_profile_immutable();
DROP FUNCTION validate_scheduling_profile();

DELETE FROM role_permission WHERE permission_code IN ('aps.profile.read', 'aps.profile.publish');
DELETE FROM permission WHERE code IN ('aps.profile.read', 'aps.profile.publish');

ALTER TABLE scheduling_profile
  DROP COLUMN publication_reason,
  DROP COLUMN published_at,
  DROP COLUMN published_by,
  DROP COLUMN parent_profile_id;
