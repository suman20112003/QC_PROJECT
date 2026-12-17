# QC Inspector API (Phase 2)

Code: `code/api/qc/` in the ERP. Base URL: `https://erp.getitrent.com/api/qc/index.php/` (server is nginx/Plesk, so `.htaccess` short URLs do not apply).
All requests/responses are JSON. Every endpoint except login needs `Authorization: Bearer <token>`.
Errors: `{"ok": false, "error": "..."}` with 400/401/403/404/409/422/500.

## Setup on the ERP server
1. Run migrations 001 → 004 (in `qc_project/erp/database/migrations/`).
2. Give people access: insert rows into `qc_user_roles` (TECHNICIAN / SUPERVISOR / ADMIN). No row = no access.
3. Settings in `code/api/qc/config.php`: token lifetime, non-critical-fail result, approval mode.
4. Needs PHP 7.4+ with `mysqli` (mysqlnd) and `mbstring`. Uses the ERP's `config/dbconnect.php` connection.

## Endpoints

| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/auth/login` | anyone | `{username, password, device_name?, app_version?}` → `token`, `expires_at`, `user.role` |
| POST | `/auth/logout` | any | Revokes the token |
| GET | `/me` | any | Current user and role |
| GET | `/master` | any | Categories, QC types, statuses, parameters |
| GET | `/master/rules?category=&qc_type=` | any | Test plan: mandatory/critical flags, thresholds |
| PUT | `/master/rules/{id}` | ADMIN | Change `is_mandatory`, `is_critical`, `thresholds`, `is_active` |
| GET | `/assets/lookup?asset_tag=&serial=&board_serial=&uuid=&asset_code=` | any | Finds the asset in the agreed order; returns `matched_by`. Junk BIOS values ignored. 409 if several match |
| GET | `/assets/{id}/history` | any | Past QC sessions for an asset |
| POST | `/sessions` | any | `{session_uuid, asset_id, category, qc_type, asset_match_by?, app_version?, machine_name?}`. Same uuid again returns the existing session (safe for offline resend) |
| GET | `/sessions/{id or uuid}` | any | Session, test plan, hardware, results, status preview |
| PUT | `/sessions/{ref}/hardware` | owner/supervisor | Hardware snapshot (upsert) |
| PUT | `/sessions/{ref}/results/{PARAM}` | owner/supervisor | `{status: PASS/FAIL/NA/PENDING, detected_value?, expected_value?, result?, remarks?}`. Upsert; call as soon as each test finishes. After submit: supervisor-only override, remarks required |
| POST | `/sessions/{ref}/submit` | owner/supervisor | `{doa?, remarks?}`. Applies the QC rules; 422 with `pending` list if mandatory tests are missing |
| GET | `/sessions/pending-approval` | SUPERVISOR/ADMIN | Approval queue |
| POST | `/sessions/{ref}/approve` | SUPERVISOR/ADMIN | `{decision: APPROVE/REJECT, remarks}`. REJECT reopens the session |

## Rules applied at submit
DOA (with remarks) → DOA · any critical FAIL → FAIL · mandatory PENDING → cannot submit · only non-critical FAILs → `QC_NONCRITICAL_FAIL_RESULT` (default PASS) · else PASS.
Approval needed when: DOA, any override, or FAIL (or every session if `QC_APPROVAL_MODE = 'ALL'`).
Every create/update/override/submit/approve/reject/login is written to `qc_audit_log`.
