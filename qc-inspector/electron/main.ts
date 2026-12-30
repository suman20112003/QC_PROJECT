import { app, BrowserWindow, dialog, ipcMain, nativeImage, powerMonitor, screen, shell, session, type IpcMainInvokeEvent } from 'electron';
import { powershellSupported, runScript } from './powershell/runner';
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname } from 'node:path';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import QRCode from 'qrcode';
import type { DiagProgress, Evaluation, HardwareReport, HistoryRow, Master, PlanItem, ResultInput, Res, SessionDetail } from '../shared/types';
import { createApi } from './services/api';
import { OfflineQueue } from './services/offlineQueue';
import { OfflineAuth, planKey } from './services/offlineAuth';
import { LABEL_SIZES, dataDir, loadSettings, savePrinters, saveServerUrl, saveSsdTestMb } from './services/settings';
import { evalCharging, evalCpu, evalRam, evalSsd, evalWifi, readHealth, runChargeTest, runCpuStress, runDiskSpeed, runMemTest, type Abort, type HealthReport } from './diagnostics/advanced';
import { LABEL_MM, htmlToPdf, historyExcel, setReportServer, historyPdf, labelHtml, reportsDir, sessionReportHtml, sessionReportPdf } from './reports/reports';
import { logger } from './services/logger';
import { cleanTemp, finishAndRemove, installKind } from './services/remove';
import { detectIdentity } from './diagnostics/identity';
import { scanHardware } from './diagnostics/hardware';
import { evaluate, snapshotFromReport } from './diagnostics/evaluate';

/** Last known copy of each session (plan + results), so a scan still works offline. */
const sessionCache = new Map<string, SessionDetail>();

const DEV_URL = process.env.VITE_DEV_SERVER_URL;
let win: BrowserWindow | null = null;

// Dev/test only: separate profile so automated tests can run next to a developer's open copy.
if (!app.isPackaged && process.env.QC_USER_DATA) {
  app.setPath('userData', process.env.QC_USER_DATA);
  app.setPath('documents', join(process.env.QC_USER_DATA, 'documents'));
}
if (!app.requestSingleInstanceLock()) app.quit();

let settings = loadSettings();
const api = createApi(settings.serverUrl, app.getVersion());
let queue: OfflineQueue;
let offline: OfflineAuth;
/** Offline login only: the password stays in memory (never on disk) so we can log in again when internet returns. */
let reconnect: { username: string; password: string } | null = null;
const OFFLINE_MSG = 'Working offline: results are saved on this PC and sync when internet returns';

let usbTimer: NodeJS.Timeout | null = null;
/** Drive letters (Windows) or mounted volumes (other systems, for testing). */
function listDrives(): string[] {
  if (process.platform === 'win32') return 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').filter((l) => existsSync(`${l}:\\`));
  try { return readdirSync('/Volumes'); } catch { return []; }
}
function displayList() {
  const primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d) => ({
    id: d.id, internal: d.internal, primary: d.id === primary, label: d.label || (d.internal ? 'Built-in screen' : 'External monitor'),
    width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor), hz: Math.round(d.displayFrequency || 0),
  }));
}

function send(channel: string, payload?: unknown) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ------------------------------------------------------------------ window

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1024,
    minHeight: 700,
    title: 'VeriSquire',
    backgroundColor: '#f4f6f9',
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win?.show());

  // The UI may never navigate away or open windows. External links go to the browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url)) e.preventDefault();
  });

  if (DEV_URL) void win.loadURL(DEV_URL);
  else void win.loadFile(join(__dirname, '../dist/index.html'));
}

function isAppUrl(url: string): boolean {
  return DEV_URL ? url.startsWith(DEV_URL) : url.startsWith('file://');
}

/** Only our own window may call IPC. */
function trusted(e: IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  return !!win && e.sender === win.webContents && isAppUrl(url);
}

function handle<A extends unknown[]>(channel: string, fn: (...args: A) => unknown) {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!trusted(e)) {
      logger.warn(`[ipc] blocked ${channel} from ${e.senderFrame?.url}`);
      throw new Error('Blocked');
    }
    return fn(...(args as A));
  });
}

// ------------------------------------------------------------------ input checks

const LookupIn = z.object({
  asset_tag: z.string().max(100).nullish(),
  serial: z.string().max(100).nullish(),
  board_serial: z.string().max(100).nullish(),
  uuid: z.string().max(64).nullish(),
  asset_code: z.string().max(30).nullish(),
});
const CreateIn = z.object({
  asset_id: z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]).optional(),
  asset_code: z.string().trim().min(2).max(30).regex(/^[A-Za-z0-9._\/-]+$/).optional(),
  serial: z.string().trim().min(3).max(100).optional(),
  category: z.string().regex(/^[A-Z_]{2,30}$/),
  qc_type: z.string().regex(/^[A-Z_]{2,30}$/),
  asset_match_by: z.enum(['ASSET_TAG', 'SERIAL', 'BOARD_SERIAL', 'UUID', 'MANUAL']),
  override_reason: z.string().trim().min(5).max(500).optional(),
  // Purchase QC before the ERP has an asset code: identified by the machine serial only.
  new_purchase: z.boolean().optional(),
  purchase_ref: z.string().trim().max(100).optional(),
}).refine((d) => d.asset_id || d.asset_code || d.serial, 'Asset is required')
  .refine((d) => !d.new_purchase || (d.serial && d.qc_type === 'PURCHASE' && !d.asset_code && !d.asset_id), 'New purchase needs the machine serial and QC type Purchase');
const ResultIn = z.object({
  status: z.enum(['PASS', 'FAIL', 'NA', 'PENDING']),
  detected_value: z.string().max(255).optional(),
  expected_value: z.string().max(255).optional(),
  result: z.unknown().optional(),
  remarks: z.string().max(500).optional(),
});
const HistoryIn = z.object({
  q: z.string().max(100).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
  status: z.enum(['', 'PASS', 'FAIL', 'DOA', 'PENDING']).optional(),
  technician: z.string().regex(/^\d*$/).optional(),
  asset_id: z.string().regex(/^\d*$/).optional(),
  pending_approval: z.boolean().optional(),
});
let diagAbort: Abort | null = null;
const AttachMeta = z.object({ parameter: z.string().regex(/^[A-Z_]{2,40}$/).optional(), note: z.string().trim().max(255).optional() });

/** Photos: max 1600 px and JPEG, so uploads stay small (≈ 300 KB). Returns null when it is not an image. */
function shrinkImage(buf: Buffer): Buffer | null {
  const img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return null;
  const { width, height } = img.getSize();
  const k = Math.min(1, 1600 / Math.max(width, height));
  return (k < 1 ? img.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'good' }) : img).toJPEG(80);
}

async function uploadAttachment(uuid: string, fileName: string, data: Buffer, meta: { parameter?: string; note?: string }) {
  const attUuid = crypto.randomUUID();
  const body = { attachment_uuid: attUuid, file_name: fileName, data_base64: data.toString('base64'), ...meta };
  const r = await sendOrQueue(uuid, `att:${attUuid}`, `/sessions/${uuid}/attachments`, body, 'POST');
  if (r.ok) {
    const s = sessionCache.get(uuid);
    if (s) s.attachments = [...(s.attachments ?? []), { id: 0, file_type: fileName.endsWith('.pdf') ? 'OTHER' : 'PHOTO', file_name: fileName, mime_type: fileName.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg',
      size_bytes: data.length, note: meta.note ?? null, parameter_code: meta.parameter ?? null, uploaded_at: new Date().toISOString(), uploaded_by: api.currentUser?.name ?? null, queued: r.data.queued }];
  }
  return r;
}

/**
 * Print HTML in a hidden, script-free window. With a saved printer that still exists, it prints
 * silently to it; otherwise the Windows print dialog opens.
 */
async function printHtml(html: string, printer: string | null, pageSize: Electron.PrintToPDFOptions['pageSize']): Promise<Res<{ path: string }>> {
  // Print the same PDF that "Save PDF" makes (webContents.print on Windows showed the CSS as text).
  try {
    const pdf = await htmlToPdf(html, pageSize);
    const file = join(reportsDir(), `print_${Date.now()}.pdf`);
    writeFileSync(file, pdf);
    let known = false;
    if (printer) {
      try { known = (await win!.webContents.getPrintersAsync()).some((p) => p.name === printer); } catch { /* ignore */ }
      if (!known) logger.warn(`[print] printer "${printer}" not found`);
    }
    if (!known || process.platform !== 'win32') { openFile(file); return { ok: true, data: { path: file } }; }
    const { print } = await import('pdf-to-printer');
    // pdf-to-printer cannot find its SumatraPDF inside the packaged app by itself: give the unpacked path
    const sumatra = join(dirname(require.resolve('pdf-to-printer')), 'SumatraPDF-3.4.6-32.exe').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
    logger.info(`[print] ${file} -> ${printer} (${existsSync(sumatra) ? 'SumatraPDF ok' : 'SumatraPDF missing: ' + sumatra})`);
    await print(file, { printer: printer!, scale: 'fit', ...(existsSync(sumatra) ? { sumatraPdfPath: sumatra } : {}) });
    return { ok: true, data: { path: '' } };
  } catch (e) {
    logger.error('[print]', e);
    return bad(`Printing failed: ${(e as Error).message}`);
  }
}
/** Open a created file for the user (not during automated dev tests). */
const openFile = (p: string) => { if (!app.isPackaged && process.env.QC_USER_DATA) return; void shell.openPath(p); };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PARAM_RE = /^[A-Z_]{2,40}$/;
const bad = (msg: string): Res<never> => ({ ok: false, error: msg });

// ------------------------------------------------------------------ IPC

function registerIpc() {
  handle('app:info', () => ({ version: app.getVersion(), platform: process.platform }));
  handle('settings:get', () => settings);
  handle('settings:setServerUrl', (url: string) => {
    // Before login anyone may set it (first run); afterwards only an admin.
    if (api.currentUser && api.currentUser.role !== 'ADMIN') return bad('Only an admin can change the server address');
    try {
      settings = saveServerUrl(url);
      api.setBaseUrl(settings.serverUrl);
      return { ok: true, data: settings };
    } catch (e) {
      return bad((e as Error).message);
    }
  });

  handle('auth:login', async (username: string, password: string) => {
    if (!username || !password || username.length > 40 || password.length > 200) return bad('Enter username and password');
    const name = username.trim();
    const res = await api.login(name, password, hostname());
    if (res.ok) {
      reconnect = null;
      offline.rememberLogin(name, password, res.data, settings.serverUrl);
      queue.setOnline(true);
      void refreshOfflineCache();
      void queue.flush(); // send anything left from before
      return res;
    }
    if (res.offline) {
      // No internet: accept the same login as last time, from the local cache.
      const c = offline.check(name, password, settings.serverUrl);
      if (!c.ok) { queue.setOnline(false, res.error); return bad(c.error); }
      api.setOfflineUser(c.user);
      reconnect = { username: name, password };
      queue.setOnline(false, OFFLINE_MSG);
      logger.info(`[auth] offline login as ${c.user.username}`);
      return { ok: true, data: api.currentUser! };
    }
    // The ERP said no (wrong password / access removed): the offline copy must not keep working.
    if (res.status === 401 || res.status === 403) offline.forget(name);
    return res;
  });
  // QR login with the GIR One app. The secret stays here; the screen only gets the picture.
  let qrPending: { code: string; secret: string } | null = null;
  handle('auth:qrStart', async () => {
    const r = await api.qrNew(hostname());
    if (!r.ok) { qrPending = null; return r.offline ? bad('No internet: QR login needs the ERP. Use username and password.') : r; }
    qrPending = { code: r.data.code, secret: r.data.secret };
    const image = await QRCode.toDataURL(r.data.qr_text, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
    return { ok: true, data: { image, ttl: r.data.ttl } };
  });
  handle('auth:qrPoll', async () => {
    if (!qrPending) return { ok: true, data: { status: 'expired' } };
    const r = await api.qrStatus(qrPending.code, qrPending.secret, hostname());
    if (!r.ok) return r.offline ? { ok: true, data: { status: 'waiting' } } : r;
    if (r.data.status === 'approved' && r.data.user) {
      qrPending = null;
      reconnect = null;
      queue.setOnline(true);
      void refreshOfflineCache();
      void queue.flush();
    } else if (r.data.status === 'expired' || r.data.status === 'denied') qrPending = null;
    return r;
  });
  // Downloaded by QR as VeriSquire-<key>.exe: log in once with that key (tried only once per run).
  let claimTried = false;
  handle('auth:autoLogin', async () => {
    const file = process.env.PORTABLE_EXECUTABLE_FILE;
    const m = file ? /VeriSquire-([a-f0-9]{32})/i.exec(basename(file)) : null;
    if (claimTried || !m) return { ok: true, data: null };
    claimTried = true;
    const r = await api.claimDownload(m[1].toLowerCase(), hostname());
    if (!r.ok) { logger.info(`[auth] download key not used: ${r.error}`); return { ok: true, data: null }; }
    queue.setOnline(true);
    void refreshOfflineCache();
    void queue.flush();
    return { ok: true, data: r.data };
  });
  handle('auth:logout', async () => { reconnect = null; cleanTemp(reportsDir()); return api.logout(); });
  // Finish and remove: everything this app left on the PC, then the app itself.
  handle('app:removeInfo', () => ({ ok: true, data: { kind: installKind(), pending: queue.state().pending } }));
  handle('app:finishRemove', async () => {
    const st = queue.state();
    if (st.pending > 0) return bad(`${st.pending} result(s) are not sent to the ERP yet. Connect to the internet and press Sync now first.`);
    try { await api.logout(); } catch { /* offline: the token expires by itself */ }
    queue.close();
    finishAndRemove({ dataDir: dataDir(), reportsDir: reportsDir() });
    return { ok: true, data: null };
  });
  handle('auth:current', () => api.currentUser);

  handle('master:get', async () => {
    const r = await api.request('GET', '/master');
    if (r.ok) return { ok: true, data: pickMaster(r.data) };
    if (r.offline && offline.master) return { ok: true, data: offline.master };
    return r;
  });

  handle('machine:identity', () => detectIdentity());

  handle('asset:lookup', async (q: unknown) => {
    const p = LookupIn.safeParse(q);
    if (!p.success) return bad('Invalid lookup');
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(p.data)) if (v) qs.set(k, v);
    if ([...qs.keys()].length === 0) return bad('Nothing to look up');
    const r = await api.request('GET', `/assets/lookup?${qs}`);
    return r.ok ? { ok: true, data: { matched_by: r.data.matched_by, asset: r.data.asset, last_qc: r.data.last_qc ?? null } } : r;
  });

  handle('session:create', async (input: unknown) => {
    const p = CreateIn.safeParse(input);
    if (!p.success) {
      const m = p.error.issues[0]?.message;
      return bad(m === 'Asset is required' ? 'Enter the asset code' : m?.startsWith('New purchase') ? m : 'Invalid session data');
    }
    const body = { ...p.data, session_uuid: crypto.randomUUID(), app_version: app.getVersion(), machine_name: hostname() };
    const r = await api.request('POST', '/sessions', body);
    if (r.ok) {
      sessionCache.set(r.data.session.session_uuid, stripOk(r.data) as SessionDetail);
      return { ok: true, data: stripOk(r.data) };
    }
    if (!r.offline) return r;

    // Offline: start the session on this PC with the downloaded test list; the ERP gets it at sync.
    const plan = offline.plan(p.data.category, p.data.qc_type);
    if (!plan) return bad('The test list for this category and QC type is not on this PC yet. Log in once with internet.');
    const local = localSession(body.session_uuid, p.data.asset_id ?? 0, p.data.category, p.data.qc_type, plan);
    sessionCache.set(body.session_uuid, local);
    // "0create" sorts first for this session and the queue keeps insert order anyway.
    queue.enqueue(`s:${body.session_uuid}:0create`, 'POST', '/sessions', body);
    queue.setOnline(false, OFFLINE_MSG);
    return { ok: true, data: local };
  });

  handle('session:get', async (ref: string) => {
    if (!/^(\d+|[0-9a-f-]{36})$/i.test(ref)) return bad('Invalid session');
    const cached = sessionCache.get(ref);
    // Still waiting to reach the ERP: our copy is the newest one.
    if (cached && queue.hasPendingFor(`s:${ref}:`)) return { ok: true, data: cached };
    const r = await api.request('GET', `/sessions/${ref}`);
    if (r.ok) {
      sessionCache.set(r.data.session.session_uuid, stripOk(r.data) as SessionDetail);
      return { ok: true, data: stripOk(r.data) };
    }
    if (r.offline && cached) return { ok: true, data: cached };
    return r;
  });

  // Save a result immediately; queue it if the ERP cannot be reached.
  handle('result:save', async (uuid: string, parameter: string, input: unknown) => {
    if (!UUID_RE.test(uuid) || !PARAM_RE.test(parameter)) return bad('Invalid result target');
    const p = ResultIn.safeParse(input);
    if (!p.success) return bad('Invalid result');
    return sendOrQueue(uuid, `result:${parameter}`, `/sessions/${uuid}/results/${parameter}`, p.data);
  });

  // Phase 4: full hardware scan → snapshot + automatic results.
  handle('hardware:scan', async (uuid: string) => {
    if (!UUID_RE.test(uuid)) return bad('Invalid session');
    const got = await openSession(uuid);
    if (!got.ok) return got;
    const s = got.data;

    let report: HardwareReport;
    try {
      report = await scanHardware();
      // Windows's own answer to "is there a working touch screen?" (GetSystemMetrics SM_DIGITIZER).
      const ts = screen.getAllDisplays().map((d) => d.touchSupport);
      report.touch_support = ts.includes('available') ? 'available' : ts.includes('unavailable') ? 'unavailable' : 'unknown';
    } catch (e) {
      return bad(`Hardware scan failed: ${(e as Error).message}`);
    }
    const evaluations = evaluate(report, s.plan, s.session.category);

    let queued = false;
    const hw = await sendOrQueue(uuid, 'hw', `/sessions/${uuid}/hardware`, snapshotFromReport(report));
    if (hw.ok) queued ||= hw.data.queued;

    const sv = await saveEvaluations(uuid, s, evaluations, report.captured);
    return { ok: true, data: { report, evaluations, saved: sv.saved, skipped: sv.skipped, queued: queued || sv.queued } };
  });

  // Phase 5: long-running diagnostics. Sequential; progress is pushed to the window.
  handle('diag:run', async (uuid: string, codes?: unknown) => {
    if (!UUID_RE.test(uuid)) return bad('Invalid session');
    if (diagAbort) return bad('Diagnostics are already running');
    const got = await openSession(uuid);
    if (!got.ok) return got;
    const s = got.data;
    const report = (s.hardware as { raw_json?: HardwareReport } | null)?.raw_json;
    if (!report || typeof report !== 'object') return bad('Scan the hardware first');
    const inPlan = new Map(s.plan.map((p) => [p.code, p]));
    const ORDER = ['CPU', 'RAM', 'SSD', 'CHARGING', 'WIFI'];
    const asked = Array.isArray(codes) ? codes.filter((c): c is string => typeof c === 'string') : ORDER;
    const wanted = ORDER.filter((c) => asked.includes(c) && inPlan.has(c));
    const LABEL: Record<string, string> = { CPU: 'CPU stress test', RAM: 'Memory write/verify test', SSD: 'Disk SMART + read/write speed', CHARGING: 'Battery charging', WIFI: 'Wi-Fi + network connectivity' };
    const emit = (p: DiagProgress) => send('diag:progress', p);
    for (const c of wanted) emit({ code: c, label: LABEL[c], state: 'queued', progress: 0, text: 'Queued' });

    const abort: Abort = { aborted: false };
    diagAbort = abort;
    const evaluations: Evaluation[] = [];
    let health: HealthReport | null = null;
    const getHealth = async () => {
      if (!health) health = await readHealth().catch((e) => { logger.warn('[diag] health failed', (e as Error).message); return null; });
      return health;
    };
    let queued = false;
    try {
      for (const code of wanted) {
        if (abort.aborted) { emit({ code, label: LABEL[code], state: 'skipped', progress: 0, text: 'Stopped' }); continue; }
        const th = (inPlan.get(code)!.thresholds ?? {}) as Record<string, unknown>;
        const prog = (f: number, text: string) => emit({ code, label: LABEL[code], state: 'running', progress: f, text });
        prog(0, 'Starting…');
        let e: Evaluation | null = null;
        try {
          if (code === 'CPU') {
            const secs = Math.min(1800, Math.max(10, Number(th.stress_seconds) || 45));
            const r = await runCpuStress(secs, prog, abort);
            if (!r.aborted) e = evalCpu(r, th, report.cpu?.[0]?.name ?? null);
          } else if (code === 'RAM') {
            const mb = Math.min(8192, Math.max(64, Number(th.memtest_mb) || 1024));
            const m = await runMemTest(mb, prog, abort);
            if (!m.aborted) e = evalRam(evaluate(report, [inPlan.get('RAM')!], s.session.category)[0], m);
          } else if (code === 'CHARGING') {
            const c = await runChargeTest(prog, abort);
            if (!abort.aborted) e = evalCharging(c, th, s.session.category);
          } else if (code === 'SSD') {
            prog(0.02, 'Reading SMART health…');
            const h = await getHealth();
            const speed = await runDiskSpeed(settings.ssdTestMb, (f, t) => prog(0.1 + f * 0.9, t), abort)
              .catch((err) => { if (abort.aborted) return null; logger.warn('[diag] speed failed', (err as Error).message); return null; });
            if (!abort.aborted) e = evalSsd(report, h, speed, th);
          } else if (code === 'WIFI') {
            prog(0.2, 'Looking for networks…');
            const h = await getHealth();
            prog(0.7, 'Testing connection to the ERP…');
            const ping = await api.request('GET', '/master');
            const reachable = ping.ok || !ping.offline;
            e = evalWifi(evaluate(report, [inPlan.get('WIFI')!], s.session.category)[0], h, reachable, th);
          }
        } catch (err) {
          emit({ code, label: LABEL[code], state: 'error', progress: 1, text: (err as Error).message });
          continue;
        }
        if (!e) { emit({ code, label: LABEL[code], state: 'skipped', progress: 0, text: 'Stopped' }); continue; }
        evaluations.push(e);
        const sv = await saveEvaluations(uuid, s, [e], new Date().toISOString(), true);
        queued ||= sv.queued;
        emit({ code, label: LABEL[code], state: 'done', progress: 1, text: e.detected_value, status: e.status });
      }
    } finally {
      diagAbort = null;
    }
    return { ok: true, data: { evaluations, queued, stopped: abort.aborted } };
  });
  handle('diag:stop', () => { if (diagAbort) diagAbort.aborted = true; });

  // Phase 7: submit (queued when offline) and supervisor approval (online only).
  handle('session:submit', async (uuid: string, input: unknown) => {
    if (!UUID_RE.test(uuid)) return bad('Invalid session');
    const p = z.object({ doa: z.boolean().optional(), remarks: z.string().max(2000).optional() }).safeParse(input ?? {});
    if (!p.success) return bad('Invalid submit');
    if (p.data.doa && !p.data.remarks?.trim()) return bad('Write what is wrong (remarks are required for DOA)');
    const prefix = `s:${uuid}:`;
    if (!queue.hasPendingFor(prefix)) {
      const r = await api.request('POST', `/sessions/${uuid}/submit`, p.data);
      if (r.ok) {
        sessionCache.delete(uuid);
        return { ok: true, data: { final: r.data.final, needs_approval: !!r.data.needs_approval, queued: false } };
      }
      if (!r.offline && (r.status ?? 0) < 500) {
        const pend = (r.details as { pending?: string[] } | undefined)?.pending;
        return bad(pend?.length ? `Still pending: ${pend.join(', ')}` : r.error);
      }
    }
    queue.enqueue(`${prefix}zsubmit`, 'POST', `/sessions/${uuid}/submit`, p.data);
    queue.setOnline(false, OFFLINE_MSG);
    const c = sessionCache.get(uuid);
    if (c) c.session.submitted_at = 'queued';
    return { ok: true, data: { final: null, needs_approval: false, queued: true } };
  });

  handle('session:approve', async (uuid: string, decision: string, remarks?: string) => {
    if (!UUID_RE.test(uuid) || !['APPROVE', 'REJECT'].includes(decision)) return bad('Invalid approval');
    const r = await api.request('POST', `/sessions/${uuid}/approve`, { decision, remarks: (remarks ?? '').slice(0, 500) || undefined });
    if (r.ok) sessionCache.delete(uuid);
    return r.ok ? { ok: true, data: { decision } } : r;
  });

  handle('sessions:list', async (f: unknown) => {
    const p = HistoryIn.safeParse(f ?? {});
    if (!p.success) return bad('Invalid filter');
    return listSessions(p.data);
  });

  // Phase 8: reports and exports → Documents\QC Reports, then opened.
  // Fingerprint test: Windows Hello settings, where the technician scans a finger. Fixed URI, no input.
  // Laptop screen brightness (built-in panel only; external monitors are not supported by Windows WMI).
  handle('brightness:test', async () => {
    if (!powershellSupported()) return { ok: true, data: { supported: false, error: 'Needs Windows' } };
    try { return { ok: true, data: await runScript('brightness') }; } catch (e) { return bad(`Brightness test failed: ${(e as Error).message}`); }
  });
  handle('brightness:watch', async () => {
    if (!powershellSupported()) return { ok: true, data: { supported: false, error: 'Needs Windows' } };
    try { return { ok: true, data: await runScript('brightness_watch') }; } catch (e) { return bad(`Brightness watch failed: ${(e as Error).message}`); }
  });

  // Fingerprint quick check: a finger on the reader is enough (no Windows Hello set-up).
  handle('fingerprint:check', async () => {
    if (!powershellSupported()) return { ok: true, data: { supported: false, ok: false, outcome: 'error', code: null, error: 'Needs Windows' } };
    try { return { ok: true, data: await runScript('fingerprint') }; } catch (e) { return bad(`Fingerprint check failed: ${(e as Error).message}`); }
  });
  handle('open:fingerprintSettings', () => { if (process.platform === 'win32') void shell.openExternal('ms-settings:signinoptions-launchfingerprintenrollment'); return { ok: true, data: null }; });

  // Photos and files for a session (stored on the ERP; queued when offline).
  handle('attach:photo', async (uuid: string, dataUrl: unknown, meta: unknown) => {
    if (!UUID_RE.test(uuid)) return bad('Invalid session');
    const m = AttachMeta.safeParse(meta ?? {});
    if (!m.success) return bad('Invalid note');
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/jpeg;base64,')) return bad('Invalid photo');
    const jpeg = shrinkImage(Buffer.from(dataUrl.slice(23), 'base64'));
    if (!jpeg) return bad('Invalid photo');
    return uploadAttachment(uuid, `photo_${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}.jpg`, jpeg, m.data);
  });
  handle('attach:file', async (uuid: string, meta: unknown) => {
    if (!UUID_RE.test(uuid)) return bad('Invalid session');
    const m = AttachMeta.safeParse(meta ?? {});
    if (!m.success) return bad('Invalid note');
    const pick = await dialog.showOpenDialog(win!, {
      title: 'Attach photos or PDF', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Photos and PDF', extensions: ['jpg', 'jpeg', 'png', 'pdf'] }],
    });
    if (pick.canceled || pick.filePaths.length === 0) return { ok: true, data: { count: 0, queued: false } };
    let count = 0; let queued = false;
    for (const f of pick.filePaths.slice(0, 10)) {
      if (statSync(f).size > 30 * 1024 * 1024) return bad(`${basename(f)} is too big`);
      const raw = readFileSync(f);
      const isPdf = raw.subarray(0, 5).toString('latin1') === '%PDF-';
      const data = isPdf ? raw : shrinkImage(raw);
      if (!data) return bad(`${basename(f)} is not a JPEG, PNG or PDF file`);
      if (data.length > 8 * 1024 * 1024) return bad(`${basename(f)} is larger than 8 MB`);
      const name = isPdf ? basename(f) : basename(f, extname(f)) + '.jpg';
      const r = await uploadAttachment(uuid, name, data, m.data);
      if (!r.ok) return r;
      count++; queued ||= r.data.queued;
    }
    return { ok: true, data: { count, queued } };
  });

  // Desktop tests. USB ports: watch for a USB stick being plugged in (a new drive letter appears).
  handle('usb:watch', (on: unknown) => {
    if (usbTimer) { clearInterval(usbTimer); usbTimer = null; }
    if (on !== true) return { ok: true, data: null };
    let known = listDrives();
    usbTimer = setInterval(() => {
      const now = listDrives();
      for (const d of now) if (!known.includes(d)) send('usb:event', { type: 'in', drive: d, at: Date.now() });
      for (const d of known) if (!now.includes(d)) send('usb:event', { type: 'out', drive: d, at: Date.now() });
      known = now;
    }, 1000);
    return { ok: true, data: null };
  });
  // Display outputs: the monitors Windows sees right now; changes arrive on 'displays:changed'.
  handle('displays:list', () => ({ ok: true, data: displayList() }));

  handle('report:pdf', async (uuid: string) => {
    if (!UUID_RE.test(uuid)) return bad('Invalid session');
    const got = await openSession(uuid, true);
    if (!got.ok) return got;
    try {
      setReportServer(settings.serverUrl);
      const path = await sessionReportPdf(got.data, settings.company);
      openFile(path);
      return { ok: true, data: { path } };
    } catch (e) { return bad(`Report failed: ${(e as Error).message}`); }
  });
  handle('report:label', async (uuid: string) => {
    if (!UUID_RE.test(uuid)) return bad('Invalid session');
    const got = await openSession(uuid, true);
    if (!got.ok) return got;
    const [w, h] = LABEL_MM[settings.labelSize];
    setReportServer(settings.serverUrl);
    return printHtml(await labelHtml(got.data, settings.labelSize, settings.company), settings.labelPrinter, { width: w * 1000, height: h * 1000 });
  });
  // A4 report straight to the chosen report printer (or the Windows print dialog).
  handle('report:print', async (uuid: string) => {
    if (!UUID_RE.test(uuid)) return bad('Invalid session');
    const got = await openSession(uuid, true);
    if (!got.ok) return got;
    setReportServer(settings.serverUrl);
    return printHtml(await sessionReportHtml(got.data, settings.company), settings.reportPrinter, 'A4');
  });
  handle('printers:list', async () => {
    if (!win) return bad('No window');
    const list = await win.webContents.getPrintersAsync();
    return { ok: true, data: list.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: Boolean((p as { isDefault?: boolean }).isDefault) })) };
  });
  handle('settings:setPrinters', (input: unknown) => {
    if (!api.currentUser || !['SUPERVISOR', 'ADMIN'].includes(api.currentUser.role)) return bad('Only a supervisor or admin can change printers');
    const p = z.object({
      labelPrinter: z.string().max(200).nullable(), reportPrinter: z.string().max(200).nullable(), labelSize: z.enum(LABEL_SIZES),
    }).safeParse(input);
    if (!p.success) return bad('Invalid printer settings');
    try { settings = savePrinters(p.data); return { ok: true, data: settings }; }
    catch (e) { return bad((e as Error).message); }
  });
  handle('printer:test', async (which: unknown) => {
    const printer = which === 'report' ? settings.reportPrinter : settings.labelPrinter;
    const [w, h] = LABEL_MM[settings.labelSize];
    const html = `<!doctype html><html><body style="font-family:Arial;margin:2mm"><b>${settings.company}</b><br>VeriSquire test print<br>${new Date().toLocaleString('en-GB')}</body></html>`;
    return printHtml(html, printer, which === 'report' ? 'A4' : { width: w * 1000, height: h * 1000 });
  });
  handle('export:excel', async (f: unknown) => {
    const p = HistoryIn.safeParse(f ?? {});
    if (!p.success) return bad('Invalid filter');
    const r = await listSessions(p.data);
    if (!r.ok) return r;
    const path = await historyExcel(r.data);
    openFile(path);
    return { ok: true, data: { path } };
  });
  handle('export:historyPdf', async (f: unknown, title: unknown) => {
    const p = HistoryIn.safeParse(f ?? {});
    if (!p.success) return bad('Invalid filter');
    const r = await listSessions(p.data);
    if (!r.ok) return r;
    const path = await historyPdf(r.data, typeof title === 'string' ? title.slice(0, 120) : 'QC history');
    openFile(path);
    return { ok: true, data: { path } };
  });
  handle('reports:open', () => { openFile(reportsDir()); });
  handle('logs:export', () => {
    try {
      const src = logger.transports.file.getFile().path;
      const dest = join(reportsDir(), `verisquire-log-${hostname()}-${Date.now()}.log`);
      copyFileSync(src, dest);
      if (app.isPackaged || !process.env.QC_USER_DATA) shell.showItemInFolder(dest);
      return { ok: true, data: { path: dest } };
    } catch (e) { return bad(`Could not export logs: ${(e as Error).message}`); }
  });
  handle('conn:test', async () => {
    const t0 = Date.now();
    const r = await api.request('GET', '/master', undefined, false);
    if (!r.ok && r.offline) return bad(r.error);
    return { ok: true, data: { ms: Date.now() - t0 } };
  });
  handle('settings:setSsdTestMb', (mb: unknown) => {
    if (api.currentUser?.role !== 'ADMIN') return bad('Only an admin can change diagnostics settings');
    try { settings = saveSsdTestMb(Number(mb)); return { ok: true, data: settings }; }
    catch (e) { return bad((e as Error).message); }
  });

  handle('queue:state', () => queue.state());
  handle('queue:sync', async () => { await tryReconnect(); return queue.flush(); });
}

/** Fresh copy when online (respects results others set); cached copy when offline or with unsent changes. */
async function openSession(uuid: string, allowSubmitted = false): Promise<Res<SessionDetail>> {
  const pendingLocal = queue.hasPendingFor(`s:${uuid}:`) && sessionCache.has(uuid);
  const fresh = pendingLocal ? null : await api.request('GET', `/sessions/${uuid}`);
  if (fresh?.ok) sessionCache.set(uuid, stripOk(fresh.data) as SessionDetail);
  const s = sessionCache.get(uuid);
  if (!s) return bad(fresh && !fresh.ok ? fresh.error : 'Session not found');
  if (!allowSubmitted && s.session.submitted_at) return bad('Session already submitted');
  return { ok: true, data: s };
}

/** Save automatic results, never overwriting a decision the technician made by hand. */
async function saveEvaluations(uuid: string, s: SessionDetail, evaluations: Evaluation[], at: string, force = false) {
  const existing = new Map(s.results.map((r) => [r.parameter, r]));
  const saved: string[] = [], skipped: string[] = [];
  let queued = false;
  for (const e of evaluations) {
    const prev = existing.get(e.code);
    const prevIsManual = prev && prev.status !== 'PENDING' && (prev.result_json as { source?: string } | null)?.source !== 'auto';
    if (prevIsManual && !force) { skipped.push(e.code); continue; }
    const body = {
      status: e.status,
      detected_value: e.detected_value,
      ...(e.expected_value ? { expected_value: e.expected_value } : {}),
      result: { source: 'auto', scanned_at: at, note: e.note ?? null, data: e.result },
    };
    const r = await sendOrQueue(uuid, `result:${e.code}`, `/sessions/${uuid}/results/${e.code}`, body);
    if (r.ok) { saved.push(e.code); queued ||= r.data.queued; }
    else { logger.error(`[save] ${e.code} not saved: ${r.error}`); skipped.push(e.code); }
  }
  return { saved, skipped, queued };
}

async function listSessions(f: z.infer<typeof HistoryIn>): Promise<Res<HistoryRow[]>> {
  const qs = new URLSearchParams();
  for (const k of ['q', 'from', 'to', 'status', 'technician', 'asset_id'] as const) if (f[k]) qs.set(k, String(f[k]));
  const r = await api.request<{ sessions: HistoryRow[] }>('GET', `/sessions?${qs}`);
  if (!r.ok) return r;
  let rows = r.data.sessions;
  if (f.pending_approval) rows = rows.filter((x) => Number(x.needs_approval) === 1 && x.submitted_at && !x.approved_at);
  return { ok: true, data: rows };
}

/** After an offline login: when internet is back, log in for real so the queue can sync. */
async function tryReconnect() {
  if (!reconnect || !api.offlineMode) return;
  const { username, password } = reconnect;
  const res = await api.login(username, password, hostname());
  if (res.ok) {
    reconnect = null;
    offline.rememberLogin(username, password, res.data, settings.serverUrl);
    queue.setOnline(true);
    logger.info(`[auth] back online as ${username}`);
    send('auth:changed', res.data);
    void refreshOfflineCache();
  } else if (res.status === 401 || res.status === 403) {
    // Password changed or access removed while offline: stop, ask for a fresh login. Queue is kept.
    reconnect = null;
    offline.forget(username);
    api.clearAuth();
    send('auth:expired');
  }
}

function pickMaster(d: Master): Master {
  return { categories: d.categories, qc_types: d.qc_types, statuses: d.statuses, parameters: d.parameters };
}

/** Download the master lists and every test plan so the next session can run offline. */
async function refreshOfflineCache() {
  try {
    const m = await api.request<Master>('GET', '/master');
    if (!m.ok) return;
    const master = pickMaster(m.data);
    const plans: Record<string, PlanItem[]> = {};
    for (const c of master.categories) {
      for (const t of master.qc_types) {
        const r = await api.request<{ rules: PlanItem[] }>('GET', `/master/rules?category=${encodeURIComponent(c.code)}&qc_type=${encodeURIComponent(t.code)}`);
        if (!r.ok) return; // keep the previous complete copy
        plans[planKey(c.code, t.code)] = r.data.rules;
      }
    }
    offline.saveMaster(master, plans);
    logger.info(`[offline] cached ${Object.keys(plans).length} test plans`);
  } catch (e) {
    logger.warn('[offline] cache refresh failed', (e as Error).message);
  }
}

function localSession(uuid: string, assetId: number | string, category: string, qcType: string, plan: PlanItem[]): SessionDetail {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const started = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  return {
    session: { id: 0, session_uuid: uuid, asset_id: assetId, category, qc_type: qcType, status: 'PENDING', started_at: started, submitted_at: null, approved_at: null, remarks: null },
    plan,
    hardware: null,
    results: [],
    preview: { status: 'PENDING', pending: plan.filter((p) => p.is_mandatory).map((p) => p.code), failed_critical: [], failed_noncritical: [] },
  };
}

/** Keep our cached copy in step with what we send, so the screen is right while offline. */
function noteLocal(uuid: string, what: string, body: unknown) {
  const s = sessionCache.get(uuid);
  if (!s) return;
  if (what === 'hw') {
    s.hardware = { ...(s.hardware ?? {}), raw_json: (body as { raw?: unknown }).raw ?? null };
  } else if (what.startsWith('result:')) {
    const code = what.slice(7);
    const b = body as ResultInput;
    s.results = [...s.results.filter((r) => r.parameter !== code), {
      parameter: code, status: b.status, detected_value: b.detected_value ?? null, expected_value: b.expected_value ?? null,
      result_json: b.result ?? null, remarks: b.remarks ?? null, is_override: false, tested_at: '', updated_at: '',
    }];
  }
}

/**
 * Send to the ERP now, or queue it. Everything for one session shares the key
 * prefix "s:<uuid>:" so later writes never overtake queued older ones.
 */
async function sendOrQueue(uuid: string, what: string, path: string, body: unknown, method: 'PUT' | 'POST' = 'PUT'): Promise<Res<{ queued: boolean }>> {
  const prefix = `s:${uuid}:`;
  const key = prefix + what;
  noteLocal(uuid, what, body);
  if (queue.hasPendingFor(prefix)) {
    queue.enqueue(key, method, path, body);
    void queue.flush();
    return { ok: true, data: { queued: true } };
  }
  const r = await api.request(method, path, body);
  if (r.ok) { queue.setOnline(true); return { ok: true, data: { queued: false } }; }
  if (r.offline || (r.status ?? 0) >= 500) {
    queue.enqueue(key, method, path, body);
    queue.setOnline(false, r.error);
    return { ok: true, data: { queued: true } };
  }
  return r;
}

function stripOk<T extends { ok?: unknown }>(d: T): Omit<T, 'ok'> {
  const { ok: _ok, ...rest } = d;
  return rest;
}

// ------------------------------------------------------------------ start

app.whenReady().then(() => {
  logger.info(`VeriSquire ${app.getVersion()} starting; data dir ${dataDir()}; server ${settings.serverUrl}`);
  // Lid test: closing the lid puts Windows to sleep; opening it wakes it up.
  for (const ev of ['suspend', 'resume', 'lock-screen', 'unlock-screen'] as const) powerMonitor.on(ev as 'suspend', () => send('power:event', { type: ev, at: Date.now() }));
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed'] as const) screen.on(ev as 'display-added', () => send('displays:changed', displayList()));

  // Content-Security-Policy for everything the window loads.
  session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    const devExtra = DEV_URL ? " 'unsafe-inline' 'unsafe-eval'" : '';
    const connect = DEV_URL ? " ws://localhost:5173 http://localhost:5173" : '';
    cb({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          `default-src 'self'; script-src 'self'${devExtra}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: mediastream:; connect-src 'self'${connect}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
        ],
      },
    });
  });
  // Only our own window, and only what the manual tests need: camera, microphone (recording test) and full screen.
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => {
    const ours = !!win && wc === win.webContents && isAppUrl(details.requestingUrl ?? '');
    const mediaOk = perm === 'media' && (details as { mediaTypes?: string[] }).mediaTypes?.every((m) => m === 'video' || m === 'audio');
    cb(ours && (perm === 'fullscreen' || !!mediaOk));
  });
  session.defaultSession.setPermissionCheckHandler((wc, perm, origin) =>
    !!win && wc === win.webContents && isAppUrl(origin.endsWith('/') ? origin : `${origin}/`) && (perm === 'media' || perm === 'fullscreen'));

  try {
    queue = new OfflineQueue(dataDir(), api);
  } catch (e) {
    logger.error('[main] offline queue failed to start', e);
    dialog.showErrorBox('VeriSquire cannot start',
      `The local results database could not be opened.\n\n${(e as Error).message}\n\nIf you are a developer: run "npx electron-builder install-app-deps".`);
    app.exit(1);
    return;
  }
  offline = new OfflineAuth(dataDir());
  queue.onChange = (s) => send('queue:changed', s);
  queue.beforeSync = tryReconnect;
  queue.startAutoSync();
  api.onSessionExpired = () => send('auth:expired');

  registerIpc();
  createWindow();
});

app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});
app.on('window-all-closed', () => {
  try { cleanTemp(reportsDir()); } catch { /* ignore */ }
  queue?.close();
  app.quit();
});
process.on('uncaughtException', (e) => logger.error('[main] uncaught', e));
