-- TravelerCore: tables and columns added for shared sign-in links, shared profile, shared token
-- wallet, token packages and shared trips. In development TypeORM's synchronize creates these;
-- run this in production (where synchronize should be off) before deploying. Safe to run again:
-- tables use CREATE TABLE IF NOT EXISTS and each added column is checked first (MySQL 8 has no
-- ADD COLUMN IF NOT EXISTS).

-- Which app signed each traveler in (wallet/profile/trip calls are limited to linked apps).
CREATE TABLE IF NOT EXISTS traveler_core_account_links (
  subject VARCHAR(36) NOT NULL,
  client VARCHAR(50) NOT NULL,
  linked_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (subject, client)
) ENGINE=InnoDB;

-- Shared profile: each column is added only when it is missing.
SET @sql := IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'traveler_core_accounts' AND COLUMN_NAME = 'photo_url') = 0,
  'ALTER TABLE traveler_core_accounts ADD COLUMN photo_url VARCHAR(1024) NULL', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'traveler_core_accounts' AND COLUMN_NAME = 'phone') = 0,
  'ALTER TABLE traveler_core_accounts ADD COLUMN phone VARCHAR(30) NULL', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'traveler_core_accounts' AND COLUMN_NAME = 'language') = 0,
  'ALTER TABLE traveler_core_accounts ADD COLUMN language VARCHAR(10) NULL', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'traveler_core_accounts' AND COLUMN_NAME = 'currency') = 0,
  'ALTER TABLE traveler_core_accounts ADD COLUMN currency VARCHAR(3) NULL', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'traveler_core_accounts' AND COLUMN_NAME = 'profile_version') = 0,
  'ALTER TABLE traveler_core_accounts ADD COLUMN profile_version INT NOT NULL DEFAULT 0', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Shared token wallet.
CREATE TABLE IF NOT EXISTS traveler_core_wallets (
  subject VARCHAR(36) NOT NULL,
  balance INT NOT NULL DEFAULT 0,
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (subject)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS traveler_core_wallet_entries (
  id VARCHAR(36) NOT NULL,
  subject VARCHAR(36) NOT NULL,
  kind VARCHAR(10) NOT NULL,
  delta INT NOT NULL,
  balance_after INT NOT NULL,
  reason VARCHAR(200) NOT NULL,
  source VARCHAR(50) NOT NULL,
  idempotency_key VARCHAR(150) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  INDEX IDX_wallet_entries_subject (subject, created_at),
  UNIQUE INDEX UQ_wallet_entries_idempotency (source, idempotency_key)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS traveler_core_ai_prices (
  service VARCHAR(50) NOT NULL,
  token_cost INT NOT NULL,
  PRIMARY KEY (service)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS traveler_core_token_packages (
  id VARCHAR(64) NOT NULL,
  name VARCHAR(150) NOT NULL,
  description VARCHAR(500) NULL,
  token_count INT NOT NULL,
  price DECIMAL(10,2) NOT NULL,
  currency VARCHAR(3) NOT NULL,
  active TINYINT NOT NULL DEFAULT 1,
  source VARCHAR(50) NOT NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB;

-- Shared trips (common fields only; each app keeps its own trip).
CREATE TABLE IF NOT EXISTS traveler_core_trips (
  id VARCHAR(36) NOT NULL,
  owner_subject VARCHAR(36) NOT NULL,
  title VARCHAR(150) NOT NULL,
  destination VARCHAR(200) NULL,
  country VARCHAR(100) NULL,
  start_date DATE NULL,
  end_date DATE NULL,
  travelers INT NOT NULL DEFAULT 1,
  cover_url VARCHAR(1024) NULL,
  notes TEXT NULL,
  budget_total DECIMAL(12,2) NULL,
  currency VARCHAR(3) NULL,
  version INT NOT NULL DEFAULT 1,
  updated_by VARCHAR(50) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  deleted_at DATETIME NULL,
  PRIMARY KEY (id),
  INDEX IDX_core_trips_owner (owner_subject, deleted_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS traveler_core_trip_members (
  trip_id VARCHAR(36) NOT NULL,
  subject VARCHAR(36) NOT NULL,
  PRIMARY KEY (trip_id, subject)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS traveler_core_trip_links (
  id VARCHAR(36) NOT NULL,
  trip_id VARCHAR(36) NOT NULL,
  platform VARCHAR(50) NOT NULL,
  local_id VARCHAR(64) NOT NULL,
  linked_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  UNIQUE INDEX UQ_core_trip_links_local (platform, local_id),
  UNIQUE INDEX UQ_core_trip_links_trip (trip_id, platform)
) ENGINE=InnoDB;
