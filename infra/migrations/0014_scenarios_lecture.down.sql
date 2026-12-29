DELETE FROM role_permission
WHERE role_code = 'lecteur'
  AND permission_code IN ('aps.read', 'planning.history');
