ALTER TABLE simulation_result
  ADD COLUMN metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD CONSTRAINT simulation_result_metrics_object CHECK (jsonb_typeof(metrics) = 'object');
