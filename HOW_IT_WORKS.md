# How QC Inspector Works

This explains, step by step, what happens when a technician checks a laptop or desktop with QC Inspector.

## The big picture

```
Technician ─► QC Inspector (.exe on the machine being tested)
                 │
                 ├─ React screens  (what the technician sees)
                 ├─ Node.js main   (runs approved PowerShell scripts, applies rules)
                 │     └─ PowerShell + WMI/CIM (reads this machine's hardware)
                 │
                 └─ HTTPS + token ─► PHP ERP APIs ─► MySQL/MariaDB (qc_* tables)
                        (if ERP is down → local SQLite queue → auto-sync later)
```

The app runs **on the machine under test** because Windows only reports its own hardware.
It **never** talks to MySQL directly; everything goes through the PHP APIs.

## Step-by-step flow

### 1. Login
- Technician enters ERP username/password.
- PHP API returns a token with an expiry and the user's role (technician / supervisor / admin).
- Password is never saved on the machine.

### 2. Identify the asset
The app reads the machine's IDs and asks the ERP to match them, in this order:
1. BIOS asset tag (`Win32_SystemEnclosure.SMBIOSAssetTag`)
2. BIOS serial number (`Win32_BIOS.SerialNumber`)
3. Motherboard serial / system UUID
4. If nothing matches → technician scans the asset label; a supervisor confirms the link.

Junk values like "To be filled by O.E.M." are skipped.

### 3. Start a QC session
- Technician picks the QC type: PURCHASE, REFURBISH, RENTAL_RETURN or CUSTOM.
- ERP creates a `qc_sessions` row and returns the test list for that **category + QC type**
  from `qc_category_parameters` (which tests apply, which are mandatory/critical, thresholds).
- Because the test list and thresholds live in the database, admins can change them
  without a new app release.

### 4. Hardware snapshot
- Node.js runs the whitelisted PowerShell scripts (each with a timeout).
- Output is validated with `zod` and saved once to `qc_hardware_snapshots`
  (manufacturer, model, serial, CPU, RAM, storage, OS, BIOS).

### 5. Automatic diagnostics
CPU, RAM, disk (SMART, wear, speed), battery health, Wi-Fi, Bluetooth, LAN, drivers, OS.
For each test:
1. Script runs → JSON result.
2. Main process compares the detected value with the threshold → PASS / FAIL.
3. Result is **saved immediately** to `/api/qc/sessions/{id}/results` (upsert).

### 6. Semi-automatic and manual tests
- **Camera:** live preview, technician confirms.
- **Speaker:** left/right tones, technician confirms.
- **GPU:** detection + rendering test.
- **Keyboard:** every key must be pressed.
- **Display:** full-screen colours to find dead pixels, bleeding, lines.

Each answer is saved immediately, just like the automatic tests.

### 7. Final status
| Condition | Result |
|-----------|--------|
| Machine doesn't power on / boot | DOA |
| Any critical test FAIL | FAIL |
| Any mandatory test still PENDING | PENDING (cannot submit) |
| Only non-critical failures | PASS with remarks (or FAIL, configurable) |
| All mandatory PASS or N/A | PASS |

### 8. Approval and audit
- Supervisor approves (all assets, or only FAIL/overrides — still an open decision).
- Every change, override and approval is written to `qc_audit_log`.

### 9. Reports and labels
- PDF report (PDFKit), Excel export (ExcelJS), QR label (qrcode).
- Files are stored as `qc_attachments`.

## What happens when the ERP is offline?
- Results go into a local SQLite queue (`better-sqlite3`).
- When the ERP is reachable again, the queue syncs automatically.
- Closing the app mid-QC loses nothing, because every result is saved as soon as it finishes.

## Security in one line each
- Electron: `contextIsolation` on, `nodeIntegration` off, `sandbox` on, small preload API.
- PowerShell: only built-in scripts, no user text in commands, timeouts everywhere.
- APIs: token + role check on every request, prepared SQL only.
- Installer: code-signed so Windows SmartScreen trusts it.

## Where things live
| Piece | Location |
|-------|----------|
| Screens | `qc-inspector/src/pages/` |
| Hardware scripts | `qc-inspector/electron/powershell/` |
| Diagnostics logic | `qc-inspector/electron/diagnostics/` |
| ERP API calls / offline queue | `qc-inspector/electron/services/` |
| PHP endpoints | `erp/api/qc/` |
| Admin QC master screens | `erp/modules/qc_master/` |
| Database migrations | `erp/database/migrations/` |
