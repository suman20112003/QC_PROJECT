-- QC Inspector · Phase 1 · Migration 003: index for serial-number asset lookup
-- asset_master.device_serial_no has no index today; the app looks assets up by
-- serial on every QC run. Run in a quiet window (asset_master is live ERP data).

ALTER TABLE asset_master ADD INDEX idx_asset_master_device_serial (device_serial_no);
