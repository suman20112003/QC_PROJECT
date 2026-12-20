# QC Inspector

By **Get It Rent**. A Windows desktop app that QC technicians use to check laptops and desktops before purchase approval, delivery or rental. It runs on the machine being checked (from a USB stick, no install needed), reads that machine's hardware, runs diagnostics, guides the technician through manual tests and saves every result to the ERP.

## What it checks

| Part | Level | What is checked |
|---|---|---|
| CPU | Auto | Model, cores, clock; stress test at 100% load with temperature watch |
| RAM | Auto | Size, slots, speed against the ERP spec; memory write/verify test |
| SSD / HDD | Auto | Health, wear %, errors, read/write speed |
| Battery | Auto | Health % (full charge vs design capacity), cycle count |
| Battery charging | Auto | Charger connected and the battery actually charges |
| GPU | Semi | Model, driver, 6-second rendering test |
| Wi-Fi / Bluetooth / LAN | Auto | Adapters present and working, networks visible, ERP reachable |
| Drivers | Auto | Devices with errors in Device Manager |
| Windows / BIOS | Auto | Edition, version, activation, BIOS serial |
| Keyboard | Manual | Every key must be pressed; faulty keys can be marked |
| Display | Manual | Full-screen colours for dead pixels, lines, bleeding |
| Touchpad | Manual | Whole pad, left/right click, two-finger scroll |
| Touch screen | Semi | Every area touched with a finger (N/A when the model has none) |
| Fingerprint | Semi | Reader detected, finger recognised in Windows Hello (N/A when none) |
| Camera / Speaker | Semi | Live preview; left/right tones |
| Physical checklist | Manual | Body, hinges, ports (admins can add more items) |

**Laptop extras**

| Part | Level | What is checked |
|---|---|---|
| Screen brightness | Semi | The app dims the screen to 10 % and brightens it to 100 %; technician confirms |
| Lid sensor | Semi | Closing the lid puts the laptop to sleep and opening it wakes it; detected by the app |
| Fn keys | Semi | Volume up / down / mute detected as key presses; brightness keys detected as a brightness change |
| Microphone | Semi | Records 5 seconds with a live sound-level bar and plays it back; technician confirms |

**Desktop extras**

| Part | Level | What is checked |
|---|---|---|
| USB ports | Semi | A USB stick is plugged into every port; each plug-in is detected |
| Display outputs | Semi | A monitor on every video port (HDMI / DP / VGA); the app lists what Windows sees |
| Fans and power supply | Manual | All fans spin, no noise, PSU stable |
| Front audio | Manual | Headphone and mic jacks |

Limits (max CPU temperature, min battery health, max SSD wear and so on) are stored in the ERP database, so they can change without a new build.

## Final result

| Condition | Result |
|---|---|
| Machine does not power on | **DOA** (set by the technician) |
| Any critical test failed | **FAIL** |
| A mandatory test not done yet | **PENDING** (cannot submit) |
| All mandatory tests PASS or N/A | **PASS** |

FAIL and DOA results need supervisor approval.

## Main features

- **Automatic asset identification** from the BIOS asset tag or serial, with a manual label scan as fallback and protection against testing the wrong asset (supervisor override with a reason).
- **Purchase QC without an asset code**: a new purchase is checked under its serial number and linked to the asset automatically once the ERP creates it.
- **Offline mode**: after one online login, technicians can work without internet for 7 days; results are sent when the connection returns.
- **Portable**: put a `qc-inspector-data` folder next to the exe and all data stays on the USB stick.
- **Photos and files**: technicians take photos of damage with the laptop camera or attach photos / PDFs (for example the purchase invoice). They are stored on the ERP with the QC.
- **Reports**: PDF report with the Get It Rent logo and a QR code, QR label (50×25, 50×30, 60×40 or 100×50 mm), QC history as Excel or PDF.
- **QR code on the label** opens the QC report in the ERP (`/qc/report.php`) when scanned with a phone (ERP login needed).
- **QC dashboard** in the ERP (`/qc/dashboard.php`): QCs per day, pass / fail %, tests that fail most, results by model, technician and QC type.
- **Printers**: choose the label printer and the A4 report printer once in Settings; after that labels and reports print straight away.
- **Roles**: technician, supervisor (approvals), admin (settings).

## How it is built

```
React UI (renderer)
   ↕ secure preload bridge (IPC)
Electron main process (Node.js) ── PowerShell / WMI scripts (fixed whitelist)
   ↕ HTTPS + token
PHP REST API in the ERP
   ↕
MariaDB / MySQL
```

- The app never connects to the database directly, only through the ERP API.
- Electron runs with `contextIsolation`, `sandbox` and no `nodeIntegration`; the login token stays in the main process.
- PowerShell scripts are fixed in the app; no user text is ever run as a command.

Tech: Electron 33, React 18, TypeScript, Vite, zod, better-sqlite3 (offline queue), ExcelJS, qrcode, resedit (exe details).

## Project layout

```
qc-inspector/
├── electron/
│   ├── main.ts            IPC handlers
│   ├── preload.ts         bridge exposed to the UI
│   ├── diagnostics/       hardware parsing, PASS/FAIL rules, stress and speed tests
│   ├── powershell/        whitelisted .ps1 scripts
│   ├── reports/           PDF, label, Excel
│   └── services/          API client, offline queue and login, settings, logger
├── src/                   React screens and manual test components
├── shared/types.ts        types shared by UI and main process
└── test/                  rule and diagnostics tests
HOW_IT_WORKS.md            end-to-end flow
API.md                     ERP API reference
```

The ERP side lives in the ERP code base, not in this repository:

- the REST API used by the app (`api/qc/`),
- the database migrations (001–010),
- the **QC module in the ERP menu** (like Purchase): QC Dashboard, QC List, QC Approval Pending, Purchase QC Pending, QC Test Rules and QC Users. Each page, and the Approve / Reject / Excel buttons, is given per user on the normal ERP User Rights screens.

## Develop

Requires Node.js 20+.

```bash
cd qc-inspector
npm install
npm run dev        # run the app with live reload
npm test           # rule and diagnostics tests
npm run build      # typecheck and build
```

Hardware detection needs Windows. On other systems, set `QC_FAKE_HARDWARE` to a report JSON (see `test/fixtures/`) to try the screens.

## Build the Windows exe

On Windows:

```bash
cd qc-inspector
npm run dist:win
```

This makes `release/QC-Inspector-Portable-<version>.exe` (runs without install) and `release/QC-Inspector-Setup-<version>.exe` (installer). The exe carries the Get It Rent company details and icon (written by `scripts/after-pack.cjs`). It is not code-signed yet, so Windows SmartScreen shows a warning on first run: click **More info → Run anyway**.

The app icon is made from `build/icon.svg` with `npx electron scripts/make-icons.cjs`.

## Server address

The app connects to the ERP API set in **Settings → Server** (admin only after login). The default is set in `qc-inspector/electron/services/settings.ts`.

## Status

| Phase | Status |
|---|---|
| Database, ERP API, app shell, hardware detection | Done |
| Diagnostics, manual tests, ERP save and approval, reports | Built, testing on Windows laptops |
| ERP admin screens, photos, printer choice, RAM / charging / desktop tests | Built (v0.8.0), testing on Windows |
| QC dashboard, QR label opens ERP report, brightness / lid / Fn key tests | Built (v0.9.0), testing on Windows |
| Code signing and auto-update | To do |
| Validation on Dell / HP / Lenovo models and threshold tuning | To do |
