-- Replica request backfill (see the SQLite migration of the same name) and
-- the rollup hour keys: `usage_hourly.hour` and `usage_hourly_dirty.hour`
-- hold keys of twenty characters (`2026-12-28T09:00:00Z`) and were created
-- too narrow to store one on this engine.
ALTER TABLE `requests` ADD COLUMN `backfill_hold` INTEGER NOT NULL DEFAULT 0;
CREATE INDEX `requests_backfill_hold` ON `requests` (`backfill_hold`, `created_at`);
ALTER TABLE `usage_hourly` MODIFY COLUMN `hour` VARCHAR(32) NOT NULL;
ALTER TABLE `usage_hourly_dirty` MODIFY COLUMN `hour` VARCHAR(32) NOT NULL;
