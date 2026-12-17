-- 005: Physical checklist items (spec 8.7). They are ordinary MANUAL parameters,
-- so admins can add more later without code changes. Safe to run twice.
SET NAMES utf8mb4;

INSERT IGNORE INTO qc_parameters (code, name, test_level, diagnostic_key, description, sort_order) VALUES
  ('BODY',     'Body / housing condition', 'MANUAL', 'checklist', 'Cracks, dents, scratches, missing rubber feet', 20),
  ('HINGES',   'Hinges',                   'MANUAL', 'checklist', 'Lid opens and holds position, no cracks',        21),
  ('PORTS',    'USB / HDMI / audio ports', 'MANUAL', 'checklist', 'Every port loose-free and working',              22),
  ('TOUCHPAD', 'Touchpad and buttons',     'MANUAL', 'checklist', 'Pointer moves, both buttons click',              23);

DROP TEMPORARY TABLE IF EXISTS tmp_qc_rules;
CREATE TEMPORARY TABLE tmp_qc_rules (cat VARCHAR(30), param VARCHAR(40), mand TINYINT, crit TINYINT);
INSERT INTO tmp_qc_rules VALUES
  ('LAPTOP','BODY',1,0), ('LAPTOP','HINGES',1,0), ('LAPTOP','PORTS',1,0), ('LAPTOP','TOUCHPAD',1,1),
  ('DESKTOP','BODY',1,0), ('DESKTOP','PORTS',1,0);

INSERT IGNORE INTO qc_category_parameters
  (category_id, qc_type_id, parameter_id, is_mandatory, is_critical, thresholds, sort_order)
SELECT c.id, t.id, p.id, r.mand, r.crit, NULL, p.sort_order
FROM tmp_qc_rules r
JOIN qc_categories c ON c.code = r.cat
JOIN qc_parameters p ON p.code = r.param
CROSS JOIN qc_types t;

DROP TEMPORARY TABLE tmp_qc_rules;
