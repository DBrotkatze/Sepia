-- Replica request backfill (backend/src/replication.rs): a request still
-- running when the replica's upload cursor passes it is remembered here and
-- uploaded once it ends, so one long request never holds back the finished
-- requests behind it. 0 = not remembered.
ALTER TABLE requests ADD COLUMN backfill_hold INTEGER NOT NULL DEFAULT 0;
CREATE INDEX requests_backfill_hold ON requests (backfill_hold, created_at);
