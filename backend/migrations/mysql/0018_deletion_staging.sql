-- Two-phase deletion; see the SQLite migration of the same name.
ALTER TABLE `client_keys` ADD COLUMN `deleting_at` TEXT NULL;
ALTER TABLE `providers` ADD COLUMN `deleting_at` TEXT NULL;
CREATE INDEX `requests_client_key` ON `requests` (`client_key_id`, `id`);
CREATE INDEX `attempts_provider` ON `attempts` (`provider_id`, `id`);
