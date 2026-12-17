-- QC Inspector · Phase 1 · Rollback: drops ALL qc_* tables and their data.
-- Child tables first.
DROP TABLE IF EXISTS qc_audit_log;
DROP TABLE IF EXISTS qc_attachments;
DROP TABLE IF EXISTS qc_hardware_snapshots;
DROP TABLE IF EXISTS qc_results;
DROP TABLE IF EXISTS qc_sessions;
DROP TABLE IF EXISTS qc_category_parameters;
DROP TABLE IF EXISTS qc_parameters;
DROP TABLE IF EXISTS qc_statuses;
DROP TABLE IF EXISTS qc_types;
DROP TABLE IF EXISTS qc_categories;
-- To undo 003: ALTER TABLE asset_master DROP INDEX idx_asset_master_device_serial;
