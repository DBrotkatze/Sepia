-- Windowed aggregates (analytics, usage, usage series, key usage, the
-- activity grid) used to scan every request row of the window on every read,
-- and the console re-reads them on every finished request. They now read an
-- hourly rollup (`usage_hourly`, see backend/src/rollup.rs): closed hours are
-- aggregated once and only recomputed when a request that was still in flight
-- inside them finishes; the partial edge hours of a window are read raw.
--
-- `requests_window` lets those raw edge reads, the client (User-Agent)
-- dimension, the live lanes and the hourly recompute run as index-only scans.
-- `requests_inflight` finds hours that still hold in-flight rows without a
-- table scan. `attempts_serving` serves the serving-attempt lookups
-- (`SERVED_MODEL` / `SERVED_PROVIDER`) from the index.
-- `requests_window` leads with `created_at`, so it serves every range scan the
-- older `requests_created` index did and replaces it: left in place, SQLite's
-- planner kept choosing the narrower index and paid a table lookup per row.
CREATE INDEX IF NOT EXISTS requests_window ON requests (
  created_at, status, client_key_id, route, model, priced,
  input_tokens, output_tokens, cost_micros, latency_ms, first_byte_ms,
  cached_tokens, reasoning_tokens, cache_write_tokens, user_agent
);
DROP INDEX IF EXISTS requests_created;
CREATE INDEX IF NOT EXISTS requests_inflight
  ON requests (created_at) WHERE status IN ('pending', 'routing');
CREATE INDEX IF NOT EXISTS attempts_serving
  ON attempts (request_id, status, model, provider_id);

-- One row per hour, dimension and group. Request-level dimensions carry the
-- per-request measures; the `provider` dimension aggregates upstream attempts
-- (attempts, distinct requests, distinct requests with a successful attempt)
-- and leaves the request measures at zero. Sums are exact addends: averages
-- are rebuilt as sum / count, `last_active` is the newest `created_at`.
-- `group_value` is the identity as text ('' = no id: the ungrouped total, a
-- deleted key or provider).
CREATE TABLE usage_hourly (
  hour TEXT NOT NULL,
  dimension TEXT NOT NULL,
  group_value TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  successful INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  cancelled INTEGER NOT NULL DEFAULT 0,
  in_flight INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  cost_micros INTEGER NOT NULL DEFAULT 0,
  latency_sum INTEGER NOT NULL DEFAULT 0,
  latency_count INTEGER NOT NULL DEFAULT 0,
  success_latency_sum INTEGER NOT NULL DEFAULT 0,
  success_latency_count INTEGER NOT NULL DEFAULT 0,
  first_byte_sum INTEGER NOT NULL DEFAULT 0,
  first_byte_count INTEGER NOT NULL DEFAULT 0,
  priced INTEGER NOT NULL DEFAULT 0,
  unpriced INTEGER NOT NULL DEFAULT 0,
  last_active TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  attempt_requests INTEGER NOT NULL DEFAULT 0,
  attempt_success_requests INTEGER NOT NULL DEFAULT 0,
  successful_attempts INTEGER NOT NULL DEFAULT 0,
  attempt_latency_sum INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (dimension, hour, group_value)
);

-- Closed hours that still held in-flight requests when they were rolled up;
-- each is recomputed once no in-flight request remains inside it.
CREATE TABLE usage_hourly_dirty (hour TEXT PRIMARY KEY);

-- `rolled_through`: the first closed hour not maintained yet (hours at or
-- after it are rolled by the next read); `history_through`: the earliest hour
-- such that every hour from it up to `rolled_through` is rolled.
CREATE TABLE usage_rollup_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
