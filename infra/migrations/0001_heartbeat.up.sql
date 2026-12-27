-- 0001 : table de battement du worker (socle MES-001).
CREATE TABLE IF NOT EXISTS worker_heartbeat (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  worker_id TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS worker_heartbeat_checked_at_idx ON worker_heartbeat (checked_at);
