-- QC Inspector · Phase 1 · Migration 002: seed QC master data
-- Safe to re-run (INSERT IGNORE on unique codes).
-- Thresholds are STARTING VALUES — open decision #2; tune in Phase 10.

SET NAMES utf8mb4;

INSERT IGNORE INTO qc_categories (code, name, sort_order) VALUES
  ('LAPTOP',  'Laptop',  1),
  ('DESKTOP', 'Desktop', 2);

INSERT IGNORE INTO qc_types (code, name, sort_order) VALUES
  ('PURCHASE',      'Purchase',      1),
  ('REFURBISH',     'Refurbish',     2),
  ('RENTAL_RETURN', 'Rental Return', 3),
  ('CUSTOM',        'Custom',        4);

INSERT IGNORE INTO qc_statuses (code, name, is_final, color, sort_order) VALUES
  ('PASS',    'Pass',           1, '#2e7d32', 1),
  ('FAIL',    'Fail',           1, '#c62828', 2),
  ('DOA',     'Dead on Arrival',1, '#6a1b9a', 3),
  ('NA',      'Not Applicable', 1, '#757575', 4),
  ('PENDING', 'Pending',        0, '#f9a825', 5);

INSERT IGNORE INTO qc_parameters (code, name, test_level, diagnostic_key, description, sort_order) VALUES
  ('CPU',       'Processor',      'AUTO',   'cpu',       'Model, cores/threads, clock, stress test with temperature watch', 1),
  ('RAM',       'Memory',         'AUTO',   'ram',       'Capacity, speed, slots, optional memory test',                    2),
  ('SSD',       'Storage',        'AUTO',   'disk',      'SMART health, wear, read/write speed',                            3),
  ('BATTERY',   'Battery',        'AUTO',   'battery',   'Health % (full charge vs design), cycle count, charging',        4),
  ('GPU',       'Graphics',       'SEMI',   'gpu',       'Detection, VRAM, driver, rendering test',                         5),
  ('WIFI',      'Wi-Fi',          'AUTO',   'wifi',      'Adapter present/enabled, networks visible, connectivity',         6),
  ('BLUETOOTH', 'Bluetooth',      'AUTO',   'bluetooth', 'Adapter presence and availability',                               7),
  ('LAN',       'LAN',            'AUTO',   'lan',       'Adapter, link speed, connectivity',                               8),
  ('DRIVERS',   'Drivers',        'AUTO',   'drivers',   'Missing / problem drivers (error codes)',                         9),
  ('OS',        'Operating System','AUTO',  'os',        'Edition, version, build, activation, BIOS',                      10),
  ('CAMERA',    'Camera',         'SEMI',   'camera',    'Detection + live preview; technician confirms',                  11),
  ('KEYBOARD',  'Keyboard',       'MANUAL', 'keyboard',  'Every key must be pressed',                                      12),
  ('DISPLAY',   'Display',        'MANUAL', 'display',   'Full-screen colours: dead pixels, bleeding, lines',              13),
  ('SPEAKER',   'Speaker',        'SEMI',   'speaker',   'Left/right tones; technician confirms',                          14);

-- Default rules per category, applied to every QC type.
-- Columns: category, parameter, mandatory, critical, thresholds
DROP TEMPORARY TABLE IF EXISTS tmp_qc_rules;
CREATE TEMPORARY TABLE tmp_qc_rules (
  cat VARCHAR(30), param VARCHAR(40), mand TINYINT, crit TINYINT, th TEXT
);
INSERT INTO tmp_qc_rules VALUES
  -- LAPTOP
  ('LAPTOP','CPU',      1,1,'{"max_temp_c":95,"stress_seconds":60}'),
  ('LAPTOP','RAM',      1,1,'{"min_gb":4}'),
  ('LAPTOP','SSD',      1,1,'{"smart_ok":true,"max_wear_pct":20,"min_read_mbps":150}'),
  ('LAPTOP','BATTERY',  1,1,'{"min_health_pct":70,"max_cycles":800}'),
  ('LAPTOP','GPU',      1,0,NULL),
  ('LAPTOP','WIFI',     1,1,'{"require_connectivity":false}'),
  ('LAPTOP','BLUETOOTH',0,0,NULL),
  ('LAPTOP','LAN',      0,0,NULL),
  ('LAPTOP','DRIVERS',  1,0,'{"max_problem_devices":0}'),
  ('LAPTOP','OS',       1,0,'{"require_activated":true}'),
  ('LAPTOP','CAMERA',   1,0,NULL),
  ('LAPTOP','KEYBOARD', 1,1,NULL),
  ('LAPTOP','DISPLAY',  1,1,NULL),
  ('LAPTOP','SPEAKER',  1,0,NULL),
  -- DESKTOP (no battery; camera/speaker optional; LAN critical)
  ('DESKTOP','CPU',      1,1,'{"max_temp_c":90,"stress_seconds":60}'),
  ('DESKTOP','RAM',      1,1,'{"min_gb":4}'),
  ('DESKTOP','SSD',      1,1,'{"smart_ok":true,"max_wear_pct":20,"min_read_mbps":150}'),
  ('DESKTOP','GPU',      1,0,NULL),
  ('DESKTOP','WIFI',     0,0,NULL),
  ('DESKTOP','BLUETOOTH',0,0,NULL),
  ('DESKTOP','LAN',      1,1,'{"min_link_mbps":100}'),
  ('DESKTOP','DRIVERS',  1,0,'{"max_problem_devices":0}'),
  ('DESKTOP','OS',       1,0,'{"require_activated":true}'),
  ('DESKTOP','CAMERA',   0,0,NULL),
  ('DESKTOP','KEYBOARD', 0,0,NULL),
  ('DESKTOP','DISPLAY',  0,0,NULL),
  ('DESKTOP','SPEAKER',  0,0,NULL);

INSERT IGNORE INTO qc_category_parameters
  (category_id, qc_type_id, parameter_id, is_mandatory, is_critical, thresholds, sort_order)
SELECT c.id, t.id, p.id, r.mand, r.crit, r.th, p.sort_order
FROM tmp_qc_rules r
JOIN qc_categories c ON c.code = r.cat
JOIN qc_parameters p ON p.code = r.param
CROSS JOIN qc_types t;

DROP TEMPORARY TABLE tmp_qc_rules;
