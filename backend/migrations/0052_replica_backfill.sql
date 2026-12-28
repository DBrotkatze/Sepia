-- Replica request backfill (backend/src/replication.rs). A replica hands the
-- requests it served to its primary; the primary stores them with the site
-- they came from, and the replica remembers how far it has uploaded.
ALTER TABLE requests ADD COLUMN origin_site TEXT NOT NULL DEFAULT '';
ALTER TABLE site_replication ADD COLUMN backfill_through TEXT NOT NULL DEFAULT '';
ALTER TABLE site_replication ADD COLUMN backfill_count INTEGER NOT NULL DEFAULT 0;
