INSERT INTO role_permission (role_code, permission_code) VALUES
  ('lecteur', 'aps.read'),
  ('lecteur', 'planning.history')
ON CONFLICT (role_code, permission_code) DO NOTHING;
