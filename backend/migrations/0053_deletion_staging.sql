-- Two-phase deletion (backend/src/deletion.rs). Deleting a client key or a
-- channel used to rewrite every history row that referenced it inside one
-- transaction that held the write lock; on a large table that blocked every
-- other write for minutes. The row is now disabled and stamped at once, the
-- history is detached in small batches, and only then is the row removed.
-- The indexes let each batch find its rows without scanning the table.
ALTER TABLE client_keys ADD COLUMN deleting_at TEXT;
ALTER TABLE providers ADD COLUMN deleting_at TEXT;
CREATE INDEX requests_client_key ON requests(client_key_id, id);
CREATE INDEX attempts_provider ON attempts(provider_id, id);
