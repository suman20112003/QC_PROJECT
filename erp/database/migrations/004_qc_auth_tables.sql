-- QC Inspector · Phase 2 · Migration 004: API tokens + QC roles

SET NAMES utf8mb4;

-- Bearer tokens for the desktop app. Only the SHA-256 of the token is stored.
CREATE TABLE IF NOT EXISTS qc_api_tokens (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  token_hash   CHAR(64)     NOT NULL,
  user_uid     INT(11)      NOT NULL,
  device_name  VARCHAR(100) NULL,
  app_version  VARCHAR(20)  NULL,
  ip_address   VARCHAR(45)  NULL,
  created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at   DATETIME     NOT NULL,
  last_used_at DATETIME     NULL,
  revoked_at   DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_qc_token_hash (token_hash),
  KEY idx_qc_token_user (user_uid),
  CONSTRAINT fk_qctok_user FOREIGN KEY (user_uid) REFERENCES admin_users (uid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Who may use QC Inspector and with which role. No row = no access.
CREATE TABLE IF NOT EXISTS qc_user_roles (
  user_uid    INT(11)     NOT NULL,
  role        ENUM('TECHNICIAN','SUPERVISOR','ADMIN') NOT NULL,
  is_active   TINYINT(1)  NOT NULL DEFAULT 1,
  created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_uid),
  CONSTRAINT fk_qcrole_user FOREIGN KEY (user_uid) REFERENCES admin_users (uid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Approval tracking on sessions (set at submit time from the approval rules).
ALTER TABLE qc_sessions
  ADD COLUMN needs_approval  TINYINT(1)   NOT NULL DEFAULT 0 AFTER submitted_at,
  ADD COLUMN approval_remarks VARCHAR(500) NULL AFTER approved_at,
  ADD KEY idx_qc_sessions_approval (needs_approval, approved_at);

-- Example: give users access (replace usernames).
-- INSERT INTO qc_user_roles (user_uid, role)
--   SELECT uid, 'TECHNICIAN' FROM admin_users WHERE username IN ('tech1','tech2');
-- INSERT INTO qc_user_roles (user_uid, role)
--   SELECT uid, 'SUPERVISOR' FROM admin_users WHERE username = 'qc_lead';
