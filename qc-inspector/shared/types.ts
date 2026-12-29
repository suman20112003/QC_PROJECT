// Types shared by the main process and the React UI.

export type Role = 'TECHNICIAN' | 'SUPERVISOR' | 'ADMIN' | 'VENDOR';
export type ResultStatus = 'PASS' | 'FAIL' | 'NA' | 'PENDING';
export type FinalStatus = 'PASS' | 'FAIL' | 'DOA' | 'PENDING';
export type MatchBy = 'ASSET_TAG' | 'SERIAL' | 'BOARD_SERIAL' | 'UUID' | 'MANUAL';

export interface User { uid: number; username: string; name: string; role: Role; offline?: boolean }

export interface CodeName { id: number | string; code: string; name: string }
export interface StatusDef extends CodeName { is_final: number | string; color: string | null }
export interface ParameterDef extends CodeName { test_level: 'AUTO' | 'SEMI' | 'MANUAL'; diagnostic_key: string | null; description: string | null }
export interface Master { categories: CodeName[]; qc_types: CodeName[]; statuses: StatusDef[]; parameters: ParameterDef[] }

export interface Asset {
  id: number | string; asset_code: string; item_code: string; partcode: string;
  device_serial_no: string | null; current_status: string; qc_status: number | string; location_code: string;
  /** Expected spec from the ERP's product_master (may be missing). */
  product_name?: string | null; product_model?: string | null; product_processor?: string | null; product_description?: string | null;
}
export interface LastQc { status: FinalStatus; date: string; model: string | null; cpu: string | null; ram_total_mb: number | string | null; storage_summary: string | null }
export interface LookupResult { matched_by: MatchBy; asset: Asset; last_qc?: LastQc | null }

/** Machine IDs read from Windows (null = not available / junk). */
export interface Identity {
  supported: boolean;            // false when not running on Windows
  asset_tag: string | null;
  serial: string | null;
  board_serial: string | null;
  uuid: string | null;
  manufacturer: string | null;
  model: string | null;
  chassis: 'LAPTOP' | 'DESKTOP' | null;
  machine_name: string | null;
  error?: string;
}

export interface PlanItem {
  rule_id: number | string; parameter_id: number | string; code: string; name: string;
  test_level: 'AUTO' | 'SEMI' | 'MANUAL'; diagnostic_key: string | null;
  is_mandatory: boolean; is_critical: boolean; thresholds: Record<string, unknown> | null;
}

export interface ResultRow {
  parameter: string; status: ResultStatus; detected_value: string | null; expected_value: string | null;
  result_json: unknown; remarks: string | null; is_override: boolean; tested_at: string; updated_at: string;
}

export interface Preview { status: FinalStatus; pending: string[]; failed_critical: string[]; failed_noncritical: string[] }

export interface SessionDetail {
  session: {
    id: number; session_uuid: string; asset_id: number | string | null; category: string; qc_type: string; status: FinalStatus;
    started_at: string; submitted_at: string | null; approved_at: string | null; needs_approval?: number | string; remarks: string | null;
    asset_code?: string; device_serial_no?: string | null; technician?: string; technician_uid?: number | string;
    approver?: string | null; approval_remarks?: string | null;
  };
  plan: PlanItem[];
  hardware: Record<string, unknown> | null;
  results: ResultRow[];
  attachments?: AttachmentRow[];
  preview: Preview;
}

export interface ResultInput {
  status: ResultStatus; detected_value?: string; expected_value?: string; result?: unknown; remarks?: string;
}

// ------------------------------------------------------------------ Phase 4: hardware

export interface HwDevice { name: string | null; class: string | null; status: string | null; problem: number | null; instance_id?: string | null }
export interface HardwareReport {
  schema: number;
  captured: string;
  system: {
    manufacturer: string | null; model: string | null; serial: string | null; asset_tag: string | null; board_serial: string | null;
    board_product: string | null; uuid: string | null; chassis_types: number[]; pc_system_type: number | null; machine_name: string | null;
  } | null;
  cpu: { name: string | null; manufacturer: string | null; cores: number | null; threads: number | null; max_clock_mhz: number | null; socket: string | null }[];
  ram: {
    total_slots: number | null;
    modules: { slot: string | null; capacity_mb: number | null; speed_mhz: number | null; configured_mhz: number | null; manufacturer: string | null; part_number: string | null; serial: string | null }[];
  } | null;
  disks: { name: string | null; serial: string | null; media_type: string | null; bus_type: string | null; size_gb: number | null; health_status: string | null; operational: string | null }[];
  battery: {
    present: boolean; name?: string | null; charge_pct?: number | null; status_code?: number | null;
    design_mwh?: number | null; full_charge_mwh?: number | null; cycle_count?: number | null; source?: string | null;
  } | null;
  gpu: { name: string | null; vram_mb: number | null; driver_version: string | null; driver_date: string | null; status: string | null; resolution: string | null }[];
  network: { name: string | null; description: string | null; media: string | null; status: string | null; link_mbps: number | null; mac: string | null }[];
  bluetooth: HwDevice[];
  camera: HwDevice[];
  audio: HwDevice[];
  touch: HwDevice[];
  /** Windows touch input, from Electron: 'available' | 'unavailable' | 'unknown'. */
  touch_support?: string;
  fingerprint: HwDevice[];
  drivers: { name: string | null; code: number | null; class: string | null }[];
  os: {
    caption: string | null; version: string | null; display_version: string | null; build: string | null; architecture: string | null;
    install_date: string | null; license_status: number | null; activated: boolean | null;
    bios_vendor: string | null; bios_version: string | null; bios_date: string | null;
  } | null;
  errors: Record<string, string>;
}

export interface Evaluation {
  code: string;                     // parameter code, e.g. RAM
  status: ResultStatus;
  detected_value: string;
  expected_value: string | null;
  result: unknown;
  note?: string;                    // why it is still PENDING, etc.
}

export interface ScanResult {
  report: HardwareReport;
  evaluations: Evaluation[];
  saved: string[];                  // codes written to the ERP (or queued)
  skipped: string[];                // codes kept because a technician already decided them
  queued: boolean;                  // true if anything went to the offline queue
}

// ------------------------------------------------------------------ Phase 5: diagnostics

export interface DiagProgress {
  code: string;                     // CPU, SSD, WIFI, GPU
  label: string;
  state: 'queued' | 'running' | 'done' | 'error' | 'skipped';
  progress: number;                 // 0..1
  text: string;
  status?: ResultStatus;
}
export interface DiagRunResult { evaluations: Evaluation[]; queued: boolean; stopped: boolean }

// ------------------------------------------------------------------ Phase 7/8: history, reports

export interface HistoryRow {
  id: number | string; session_uuid: string; asset_id: number | string | null; asset_code: string; purchase_ref?: string | null;
  manufacturer: string | null; model: string | null; serial_no: string | null; category: string; qc_type: string; status: FinalStatus;
  technician_uid: number | string; technician: string; approver: string | null;
  started_at: string; submitted_at: string | null; approved_at: string | null; needs_approval: number | string | null; remarks: string | null;
  failed_items: string | null; battery: string | null;
}
export interface HistoryFilter { q?: string; from?: string; to?: string; status?: string; technician?: string; asset_id?: string; pending_approval?: boolean }
export interface SubmitResult { final: Preview | null; needs_approval: boolean; queued: boolean }

export interface QueueState { pending: number; failed: number; online: boolean; lastError: string | null }

export type LabelSize = '50x25' | '50x30' | '60x40' | '100x50';
export interface Settings {
  serverUrl: string; portable: boolean; settingsPath: string; ssdTestMb: number; reportsDir: string; company: string; dataDir: string;
  /** null = show the Windows print dialog */
  labelPrinter: string | null; reportPrinter: string | null; labelSize: LabelSize;
}
export interface AttachmentRow {
  id: number; file_type: string; file_name: string; mime_type: string; size_bytes: number | null; note: string | null;
  parameter_code: string | null; uploaded_at: string; uploaded_by: string | null; queued?: boolean;
}
export interface UsbEvent { type: 'in' | 'out'; drive: string; at: number }
export interface FingerprintCheck { supported: boolean; ok: boolean; outcome: 'ok' | 'timeout' | 'closed' | 'open' | 'locate' | 'error'; code: string | null; error?: string }
export interface PowerEvent { type: 'suspend' | 'resume' | 'lock-screen' | 'unlock-screen'; at: number }
export interface BrightnessResult { supported: boolean; error?: string; original?: number; seen?: number[]; start?: number; levels?: number[] }
export interface DisplayInfo { id: number; internal: boolean; primary: boolean; label: string; width: number; height: number; hz: number }
export interface PrinterInfo { name: string; displayName: string; isDefault: boolean }

/** Every bridge call resolves to this — the UI never sees thrown errors. */
export type Res<T> = { ok: true; data: T } | { ok: false; error: string; offline?: boolean; status?: number; details?: unknown };

/** The API exposed on window.qc by the preload script. */
export interface QcBridge {
  appInfo(): Promise<{ version: string; platform: string }>;
  getSettings(): Promise<Settings>;
  setServerUrl(url: string): Promise<Res<Settings>>;

  login(username: string, password: string): Promise<Res<User>>;
  /** QR login with the GIR One app: picture of the QR code, then poll until approved. */
  qrLoginStart(): Promise<Res<{ image: string; ttl: number }>>;
  qrLoginPoll(): Promise<Res<{ status: string; user?: User }>>;
  /** Downloaded by QR: logs in by itself on first start (null if not possible). */
  autoLogin(): Promise<Res<User | null>>;
  logout(): Promise<void>;
  /** How this copy runs and how many results are still unsent (Finish and remove is blocked while > 0). */
  removeInfo(): Promise<Res<{ kind: 'single-file' | 'usb-folder' | 'installed' | 'dev'; pending: number }>>;
  /** Logs out, deletes all local data and the app itself, then closes. */
  finishAndRemove(): Promise<Res<null>>;
  currentUser(): Promise<User | null>;

  getMaster(): Promise<Res<Master>>;
  detectIdentity(): Promise<Identity>;
  lookupAsset(q: { asset_tag?: string | null; serial?: string | null; board_serial?: string | null; uuid?: string | null; asset_code?: string | null }):
    Promise<Res<LookupResult>>;

  /** Online: asset_id from lookup. Offline: asset_code (from the sticker) or serial; the ERP links it at sync. */
  createSession(input: { asset_id?: number | string; asset_code?: string; serial?: string; category: string; qc_type: string; asset_match_by: MatchBy; override_reason?: string; new_purchase?: boolean; purchase_ref?: string }): Promise<Res<SessionDetail>>;
  getSession(ref: string): Promise<Res<SessionDetail>>;
  /** Saves immediately; if the ERP is unreachable the result is queued and synced later. */
  saveResult(sessionUuid: string, parameter: string, input: ResultInput): Promise<Res<{ queued: boolean }>>;

  /** Phase 4: read all hardware, save snapshot + automatic results for this session. */
  runHardwareScan(sessionUuid: string): Promise<Res<ScanResult>>;

  /** Phase 5: CPU stress, SMART + disk speed, Wi-Fi connectivity. Progress arrives on onDiagProgress. */
  runDiagnostics(sessionUuid: string, codes?: string[]): Promise<Res<DiagRunResult>>;
  stopDiagnostics(): Promise<void>;
  onDiagProgress(cb: (p: DiagProgress) => void): () => void;
  /** Desktop tests: USB stick plug-in events and connected monitors. */
  watchUsb(on: boolean): Promise<Res<null>>;
  onUsbEvent(cb: (e: UsbEvent) => void): () => void;
  listDisplays(): Promise<Res<DisplayInfo[]>>;
  onDisplaysChanged(cb: (d: DisplayInfo[]) => void): () => void;

  /** Phase 7 */
  submitSession(sessionUuid: string, input: { doa?: boolean; remarks?: string }): Promise<Res<SubmitResult>>;
  approveSession(sessionUuid: string, decision: 'APPROVE' | 'REJECT', remarks?: string): Promise<Res<{ decision: string }>>;
  listSessions(f: HistoryFilter): Promise<Res<HistoryRow[]>>;

  /** Phase 8: files go to Documents\QC Reports and are opened. */
  openFingerprintSettings(): Promise<Res<null>>;
  /** Laptop tests: brightness dim/brighten, Fn brightness keys (15 s watch), lid close = sleep/wake. */
  brightnessTest(): Promise<Res<BrightnessResult>>;
  /** Fingerprint quick check: waits up to 25 s for a finger on the reader. */
  fingerprintCheck(): Promise<Res<FingerprintCheck>>;
  brightnessWatch(): Promise<Res<BrightnessResult>>;
  onPowerEvent(cb: (e: PowerEvent) => void): () => void;
  attachPhoto(sessionUuid: string, jpegDataUrl: string, meta: { parameter?: string; note?: string }): Promise<Res<{ queued: boolean }>>;
  attachFile(sessionUuid: string, meta: { parameter?: string; note?: string }): Promise<Res<{ count: number; queued: boolean }>>;
  reportPrint(sessionUuid: string): Promise<Res<{ path: string }>>;
  listPrinters(): Promise<Res<PrinterInfo[]>>;
  setPrinters(p: { labelPrinter: string | null; reportPrinter: string | null; labelSize: LabelSize }): Promise<Res<Settings>>;
  testPrint(which: 'label' | 'report'): Promise<Res<{ path: string }>>;
  reportPdf(sessionUuid: string): Promise<Res<{ path: string }>>;
  printLabel(sessionUuid: string): Promise<Res<{ path: string }>>;
  exportExcel(f: HistoryFilter): Promise<Res<{ path: string }>>;
  exportHistoryPdf(f: HistoryFilter, title: string): Promise<Res<{ path: string }>>;
  openReportsFolder(): Promise<void>;
  exportLogs(): Promise<Res<{ path: string }>>;

  testConnection(): Promise<Res<{ ms: number }>>;
  setSsdTestMb(mb: number): Promise<Res<Settings>>;

  queueState(): Promise<QueueState>;
  syncNow(): Promise<QueueState>;
  onQueueChange(cb: (s: QueueState) => void): () => void;
  onSessionExpired(cb: () => void): () => void;
  /** Fires when an offline login has been turned into a real one (internet came back). */
  onUserChange(cb: (u: User) => void): () => void;
}
