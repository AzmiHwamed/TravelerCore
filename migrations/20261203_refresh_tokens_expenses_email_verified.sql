-- TravelerCore: schema added after 20261126_shared_platform.sql. Run it once in production (MySQL 8),
-- after 20261126_shared_platform.sql. Safe to run again: every step checks first.
-- Matches the TypeORM entities exactly (column types, defaults and index names), so a database
-- created this way and one created by `synchronize` in development are identical.

-- 1. Verified-email flag on identities (refresh/issue rules). Existing identities start unverified.
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'traveler_core_accounts' AND COLUMN_NAME = 'email_verified');
SET @sql := IF(@col = 0,
  'ALTER TABLE traveler_core_accounts ADD COLUMN email_verified TINYINT NOT NULL DEFAULT 0',
  'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. Stored, rotating refresh tokens (entity CoreRefreshToken).
CREATE TABLE IF NOT EXISTS traveler_core_refresh_tokens (
  id VARCHAR(80) NOT NULL,
  subject VARCHAR(36) NOT NULL,
  family_id VARCHAR(36) NOT NULL,
  expires_at DATETIME NOT NULL,
  revoked_at DATETIME NULL,
  revoked_reason VARCHAR(20) NULL,
  replaced_by VARCHAR(80) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  INDEX IDX_aa7b9f87809f773f325f3f28cc (family_id),
  INDEX IDX_6b4fa4998aaa0136874f8ce25e (subject)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 3. Shared expenses (entity CoreExpense).
CREATE TABLE IF NOT EXISTS traveler_core_expenses (
  id VARCHAR(36) NOT NULL,
  owner_subject VARCHAR(36) NOT NULL,
  trip_id VARCHAR(36) NULL,
  platform VARCHAR(50) NOT NULL,
  local_id VARCHAR(64) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  currency VARCHAR(3) NULL,
  trip_amount DECIMAL(12,2) NULL,
  trip_currency VARCHAR(3) NULL,
  category VARCHAR(100) NULL,
  category_color VARCHAR(20) NULL,
  shop VARCHAR(255) NULL,
  description VARCHAR(500) NULL,
  spent_at DATETIME NOT NULL,
  place_id VARCHAR(255) NULL,
  address VARCHAR(500) NULL,
  latitude DECIMAL(10,7) NULL,
  longitude DECIMAL(10,7) NULL,
  maps_uri VARCHAR(1024) NULL,
  scanned TINYINT NOT NULL DEFAULT 0,
  version INT NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  deleted_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE INDEX UQ_core_expenses_local (platform, local_id),
  INDEX IDX_core_expenses_owner (owner_subject, deleted_at),
  INDEX IDX_core_expenses_trip (trip_id, deleted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Rollback (only if nothing depends on it yet):
--   DROP TABLE traveler_core_expenses;
--   DROP TABLE traveler_core_refresh_tokens;
--   ALTER TABLE traveler_core_accounts DROP COLUMN email_verified;
