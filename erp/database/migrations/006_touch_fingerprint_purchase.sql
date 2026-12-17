-- 006: touch screen + fingerprint tests, interactive touchpad test,
-- and Purchase QC before the asset code exists. Safe to run twice. Run after 005.
SET NAMES utf8mb4;

-- ---------------------------------------------------------------- new tests
INSERT IGNORE INTO qc_parameters (code, name, test_level, diagnostic_key, description, sort_order) VALUES
  ('TOUCHPAD',    'Touchpad and buttons', 'MANUAL', 'touchpad',    'Pointer moves over the whole pad, left/right click, two-finger scroll', 23),
  ('TOUCHSCREEN', 'Touch screen',         'SEMI',   'touchscreen', 'Touch every area of the screen (N/A when the model has none)',          24),
  ('FINGERPRINT', 'Fingerprint reader',   'SEMI',   'fingerprint', 'Reader detected and a finger is recognised (N/A when none)',             25);
-- 005 created TOUCHPAD as a checklist row: switch it to the interactive test.
UPDATE qc_parameters SET diagnostic_key = 'touchpad', description = 'Pointer moves over the whole pad, left/right click, two-finger scroll'
 WHERE code = 'TOUCHPAD';

DROP TEMPORARY TABLE IF EXISTS tmp_qc_rules;
CREATE TEMPORARY TABLE tmp_qc_rules (cat VARCHAR(30), param VARCHAR(40), mand TINYINT, crit TINYINT);
-- Mandatory, but the app sets N/A by itself when the laptop has no touch screen / reader.
INSERT INTO tmp_qc_rules VALUES
  ('LAPTOP','TOUCHPAD',1,1), ('LAPTOP','TOUCHSCREEN',1,1), ('LAPTOP','FINGERPRINT',1,0);

INSERT IGNORE INTO qc_category_parameters
  (category_id, qc_type_id, parameter_id, is_mandatory, is_critical, thresholds, sort_order)
SELECT c.id, t.id, p.id, r.mand, r.crit, NULL, p.sort_order
FROM tmp_qc_rules r
JOIN qc_categories c ON c.code = r.cat
JOIN qc_parameters p ON p.code = r.param
CROSS JOIN qc_types t;
DROP TEMPORARY TABLE tmp_qc_rules;

-- ---------------------------------------------------------------- Purchase QC without asset code
-- A new purchase is checked before the ERP gives it an asset code. The session keeps the
-- machine serial (and the PO / invoice no.); the API links it to the asset automatically
-- as soon as an asset with the same device_serial_no exists.
ALTER TABLE qc_sessions MODIFY asset_id INT(11) NULL;
ALTER TABLE qc_sessions ADD COLUMN IF NOT EXISTS pending_serial VARCHAR(100) NULL AFTER asset_id;
ALTER TABLE qc_sessions ADD COLUMN IF NOT EXISTS purchase_ref   VARCHAR(100) NULL AFTER pending_serial;
ALTER TABLE qc_sessions ADD INDEX IF NOT EXISTS idx_qc_sessions_pending_serial (pending_serial);
