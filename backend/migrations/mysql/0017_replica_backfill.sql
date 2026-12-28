-- Replica request backfill; see the SQLite migration of the same name.
ALTER TABLE `requests` ADD COLUMN `origin_site` VARCHAR(64) NOT NULL DEFAULT '';
ALTER TABLE `site_replication` ADD COLUMN `backfill_through` VARCHAR(64) NOT NULL DEFAULT '';
ALTER TABLE `site_replication` ADD COLUMN `backfill_count` BIGINT NOT NULL DEFAULT 0;
