-- Windowed aggregates read an hourly rollup instead of scanning the request
-- table per read; see backend/src/rollup.rs and the SQLite migration of the
-- same name for the design notes. MySQL has no partial indexes (the in-flight
-- lookup uses a (status, created_at) index) and no prefix-free index over a
-- TEXT column, so `user_agent` stays out of the covering index: the client
-- (User-Agent) dimension reads its rows from the table.
-- `requests_window` leads with `created_at` and replaces `requests_created`.
CREATE INDEX requests_window ON requests (
  created_at, status, client_key_id, route, model, priced,
  input_tokens, output_tokens, cost_micros, latency_ms, first_byte_ms,
  cached_tokens, reasoning_tokens, cache_write_tokens
);
DROP INDEX requests_created ON requests;
CREATE INDEX requests_status_created ON requests (status, created_at);
CREATE INDEX attempts_serving ON attempts (request_id, status, model, provider_id);

CREATE TABLE `usage_hourly` (
  `hour` VARCHAR(16) NOT NULL,
  `dimension` VARCHAR(16) NOT NULL,
  `group_value` VARCHAR(255) NOT NULL,
  `requests` BIGINT NOT NULL DEFAULT 0,
  `successful` BIGINT NOT NULL DEFAULT 0,
  `failed` BIGINT NOT NULL DEFAULT 0,
  `cancelled` BIGINT NOT NULL DEFAULT 0,
  `in_flight` BIGINT NOT NULL DEFAULT 0,
  `input_tokens` BIGINT NOT NULL DEFAULT 0,
  `output_tokens` BIGINT NOT NULL DEFAULT 0,
  `cached_tokens` BIGINT NOT NULL DEFAULT 0,
  `reasoning_tokens` BIGINT NOT NULL DEFAULT 0,
  `cost_micros` BIGINT NOT NULL DEFAULT 0,
  `latency_sum` BIGINT NOT NULL DEFAULT 0,
  `latency_count` BIGINT NOT NULL DEFAULT 0,
  `success_latency_sum` BIGINT NOT NULL DEFAULT 0,
  `success_latency_count` BIGINT NOT NULL DEFAULT 0,
  `first_byte_sum` BIGINT NOT NULL DEFAULT 0,
  `first_byte_count` BIGINT NOT NULL DEFAULT 0,
  `priced` BIGINT NOT NULL DEFAULT 0,
  `unpriced` BIGINT NOT NULL DEFAULT 0,
  `last_active` VARCHAR(64) NULL,
  `attempts` BIGINT NOT NULL DEFAULT 0,
  `attempt_requests` BIGINT NOT NULL DEFAULT 0,
  `attempt_success_requests` BIGINT NOT NULL DEFAULT 0,
  `successful_attempts` BIGINT NOT NULL DEFAULT 0,
  `attempt_latency_sum` BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (`dimension`, `hour`, `group_value`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE INDEX `usage_hourly_hour` ON `usage_hourly` (`hour`);
CREATE TABLE `usage_hourly_dirty` (
  `hour` VARCHAR(16) NOT NULL,
  PRIMARY KEY (`hour`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE `usage_rollup_meta` (
  `key` VARCHAR(32) NOT NULL,
  `value` VARCHAR(64) NOT NULL,
  PRIMARY KEY (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
