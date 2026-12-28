INSERT INTO site (id, code, timezone) VALUES
  ('11111111-1111-4111-8111-111111111111', 'SITE-LEGACY', 'Europe/Paris');
INSERT INTO section (id, site_id, code, name) VALUES
  ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'LEGACY', 'Section héritée');
INSERT INTO resource (id, section_id, code, kind) VALUES
  ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', 'M-LEGACY', 'machine');
INSERT INTO resource_slot (id, resource_id, label) VALUES
  ('44444444-4444-4444-8444-444444444444', '33333333-3333-4333-8333-333333333333', 'Slot hérité');
INSERT INTO work_order (id, section_id, state, quantity, unit) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '22222222-2222-4222-8222-222222222222', 'RELEASED', 1, 'piece');
INSERT INTO work_order_external_ref (work_order_id, source, number, sequence, observed_at)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'ERP-LEGACY', 'OF-1', NULL, '2027-01-11T07:00:00Z');
INSERT INTO work_order_snapshot (id, work_order_id, gamme_revision, gamme_version, quantity, unit, version_calcul)
VALUES ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'LEGACY', 1, 1, 'piece', '1');
INSERT INTO plan_version (id, section_id, version, source, motive)
VALUES ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '22222222-2222-4222-8222-222222222222', 1, 'manual', 'Historique fictif');
INSERT INTO plan_segment (version_id, operation_id, slot_id, start_at, end_at) VALUES
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '44444444-4444-4444-8444-444444444444', '2027-01-11T08:00:00Z', '2027-01-11T09:00:00Z'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '44444444-4444-4444-8444-444444444444', '2027-01-11T09:00:00Z', '2027-01-11T10:00:00Z');
