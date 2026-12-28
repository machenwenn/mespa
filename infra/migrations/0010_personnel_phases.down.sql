ALTER TABLE staffing_window
  DROP CONSTRAINT IF EXISTS staffing_window_sans_chevauchement;

ALTER TABLE plan_segment_active
  DROP COLUMN phases;

ALTER TABLE plan_segment
  DROP COLUMN phases;
