-- Primary / replica site roles (backend/src/replication.rs). `site_replication`
-- holds this gateway's role, the configuration version a primary bumps on
-- every configuration change and, on a replica, its link to the primary.
-- No seed row: a missing row means "primary, version 0", so the table stays
-- empty for `migrate-database` imports and a restore keeps the current site's
-- role instead of the backup's.
CREATE TABLE IF NOT EXISTS site_replication (
  id INTEGER PRIMARY KEY,
  site_role TEXT NOT NULL DEFAULT 'primary',
  config_version INTEGER NOT NULL DEFAULT 0,
  primary_url TEXT,
  primary_name TEXT,
  pairing_id INTEGER,
  pairing_nonce TEXT,
  pairing_ciphertext TEXT,
  last_sync_at TEXT,
  last_sync_version INTEGER NOT NULL DEFAULT 0,
  last_sync_error TEXT,
  sync_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT ''
);

-- Pairing tokens a primary issued to its replicas. Only the SHA-256 hash is
-- stored; the token itself is shown once at creation.
CREATE TABLE IF NOT EXISTS replica_pairings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  last_ip TEXT
);
