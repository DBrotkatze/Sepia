-- Primary / replica site roles; see the SQLite migration of the same name.
-- No seed row: a missing row means "primary, version 0", so the table stays
-- empty for `migrate-database` imports.
CREATE TABLE `site_replication` (
  `id` BIGINT NOT NULL,
  `site_role` VARCHAR(16) NOT NULL DEFAULT 'primary',
  `config_version` BIGINT NOT NULL DEFAULT 0,
  `primary_url` TEXT NULL,
  `primary_name` VARCHAR(255) NULL,
  `pairing_id` BIGINT NULL,
  `pairing_nonce` TEXT NULL,
  `pairing_ciphertext` TEXT NULL,
  `last_sync_at` TEXT NULL,
  `last_sync_version` BIGINT NOT NULL DEFAULT 0,
  `last_sync_error` VARCHAR(64) NULL,
  `sync_count` BIGINT NOT NULL DEFAULT 0,
  `updated_at` VARCHAR(64) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE `replica_pairings` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(255) NOT NULL,
  `token_hash` VARCHAR(64) NOT NULL,
  `created_at` TEXT NOT NULL,
  `last_seen_at` TEXT NULL,
  `last_ip` VARCHAR(64) NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_replica_pairings_token` (`token_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
