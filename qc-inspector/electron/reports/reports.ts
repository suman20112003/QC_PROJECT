// Phase 8: PDF QC report, QR label, history PDF and Excel export.
// PDFs are rendered from HTML in a hidden, script-free window (Chromium's printToPDF),
// which gives the same look as the app and needs no font files.
import { BrowserWindow, app } from 'electron';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import QRCode from 'qrcode';
import ExcelJS from 'exceljs';
import type { HistoryRow, LabelSize, PlanItem, ResultRow, SessionDetail } from '../../shared/types';

let logoCache: string | null | undefined;
/** Get It Rent logo (dist/logo.png, copied from public/ by Vite) as a data URL, or null. */
export function logoDataUrl(): string | null {
  if (logoCache === undefined) {
    const p = join(app.getAppPath(), 'dist', 'logo.png');
    logoCache = existsSync(p) ? `data:image/png;base64,${readFileSync(p).toString('base64')}` : null;
  }
  return logoCache;
}
/** ERP base address (from the API server address), so QR codes open the QC report in the ERP. */
let erpBase = 'https://erp.getitrent.com';
export function setReportServer(apiUrl: string): void {
  try {
    const u = new URL(apiUrl);
    const path = u.pathname.replace(/\/api\/qc(\/.*)?$/i, '').replace(/\/$/, '');
    erpBase = `${u.origin}${path}`;
  } catch { /* keep the default */ }
}
/** Scanned with any phone: opens the read-only QC report (ERP login required). */
export const reportUrl = (uuid: string) => `${erpBase}/qc/report.php?u=${encodeURIComponent(uuid)}`;

export const LABEL_MM: Record<LabelSize, [number, number]> = { '50x25': [50, 25], '50x30': [50, 30], '60x40': [60, 40], '100x50': [100, 50] };

export function reportsDir(): string {
  const dir = join(app.getPath('documents'), 'QC Reports');
  mkdirSync(dir, { recursive: true });
  return dir;
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const safeName = (s: string) => s.replace(/[^\w.-]+/g, '_').slice(0, 60);
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
const fmtDate = (s: string | null | undefined) => {
  if (!s) return '';
  const d = new Date(s.replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};
export const sessionNo = (id: number | string | null | undefined, started?: string) =>
  id ? `QC-${(started ?? '').slice(0, 4) || new Date().getFullYear()}-${String(id).padStart(5, '0')}` : 'QC-(not synced yet)';

/** Load report HTML from a temp file (data: URLs get cut off at ~2 MB and break the layout). */
export async function loadReportHtml(w: BrowserWindow, html: string): Promise<void> {
  const dir = join(app.getPath('temp'), 'qc-inspector-print');
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `r-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
  writeFileSync(f, html, 'utf8');
  try { await w.loadFile(f); } finally { setTimeout(() => { try { rmSync(f); } catch { /* ignore */ } }, 60_000); }
}

export async function htmlToPdf(html: string, pageSize: Electron.PrintToPDFOptions['pageSize'], landscape = false): Promise<Buffer> {
  const w = new BrowserWindow({ show: false, webPreferences: { partition: 'qc-reports', javascript: false, sandbox: true, contextIsolation: true } });
  try {
    await loadReportHtml(w, html);
    // Callers give label sizes in microns; printToPDF wants inches.
    const size = typeof pageSize === 'object' && pageSize.width > 100 ? { width: pageSize.width / 25400, height: pageSize.height / 25400 } : pageSize;
    return await w.webContents.printToPDF({ pageSize: size, landscape, printBackground: true, margins: { marginType: 'none' } });
  } finally {
    w.destroy();
  }
}

const TAG = (s: string) => {
  const c = { PASS: '#137333;background:#e6f4ea', FAIL: '#b3261e;background:#fce8e6', DOA: '#b3261e;background:#fce8e6', NA: '#5f6368;background:#eef1f5', PENDING: '#5f6368;background:#eef1f5' }[s] ?? '#5f6368;background:#eef1f5';
  return `<span style="color:${c.split(';')[0]};${c.split(';')[1]};border-radius:10px;padding:1px 8px;font-weight:700;font-size:9pt">${esc(s === 'NA' ? 'N/A' : s)}</span>`;
};

const BASE_CSS = `*{box-sizing:border-box}body{font-family:"Segoe UI",Arial,sans-serif;color:#1d2430;margin:0;font-size:10pt}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:5px 6px;border-bottom:1px solid #e3e8ef;vertical-align:top}
th{background:#eef2f8;color:#0f2a4a;font-size:9pt}`;

function hw(d: SessionDetail) {
  const raw = (d.hardware as { raw_json?: any } | null)?.raw_json ?? null;
  const h = (d.hardware ?? {}) as Record<string, any>;
  const ramMb = Number(h.ram_total_mb) || 0;
  const bat = d.results.find((r) => r.parameter === 'BATTERY')?.detected_value ?? '';
  return {
    model: [h.manufacturer, h.model].filter(Boolean).join(' ') || '—',
    serial: h.serial_no ?? '—',
    cpu: h.cpu ?? '—',
    ram: ramMb ? `${Math.round(ramMb / 1024)} GB` : '—',
    storage: h.storage_summary ?? '—',
    os: h.os_caption ?? raw?.os?.caption ?? '—',
    battery: bat.split('·')[0]?.trim() || (d.session.category === 'DESKTOP' ? 'N/A' : '—'),
  };
}

/** One-line result for the report table (short version of detected_value). */
function short(r: ResultRow | undefined): string {
  if (!r) return 'Not tested';
  return (r.detected_value ?? '').split(' · ').slice(0, 2).join(' · ') || '—';
}

export async function sessionReportHtml(d: SessionDetail, company: string): Promise<string> {
  const s = d.session;
  const h = hw(d);
  const by = new Map(d.results.map((r) => [r.parameter, r]));
  const qr = await QRCode.toDataURL(reportUrl(s.session_uuid), { margin: 0, width: 220 });
  const rows = d.plan.map((p: PlanItem) => ({ p, r: by.get(p.code) }));
  const half = Math.ceil(rows.length / 2);
  const cell = (x?: { p: PlanItem; r?: ResultRow }) => x
    ? `<td>${esc(x.p.name)}</td><td>${esc(short(x.r))}</td><td>${TAG(x.r?.status ?? 'PENDING')}</td>`
    : '<td></td><td></td><td></td>';
  const body = Array.from({ length: half }, (_, i) => `<tr>${cell(rows[i])}${cell(rows[i + half])}</tr>`).join('');
  const final = s.status;
  const finalBg = final === 'PASS' ? '#e6f4ea;color:#137333' : final === 'PENDING' ? '#eef1f5;color:#5f6368' : '#fce8e6;color:#b3261e';
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}
  @page{size:A4;margin:14mm}.top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #0f2a4a;padding-bottom:8px}
  h1{font-size:17pt;margin:0;color:#0f2a4a}.muted{color:#5f6b7a;font-size:9pt}.grid td{border:none;padding:3px 6px}
  .final{margin:10px 0;padding:8px;text-align:center;font-weight:800;font-size:14pt;border-radius:6px;background:${finalBg}}
  .foot{display:flex;justify-content:space-between;border-top:1px solid #cfd8e3;margin-top:14px;padding-top:6px}</style></head><body>
  <div class="top"><div style="display:flex;gap:12px;align-items:center">${logoDataUrl() ? `<img src="${logoDataUrl()}" style="height:44px;border-radius:5px">` : ''}<div><h1>Hardware QC Report</h1><div style="font-weight:700;color:#0f2a4a">${esc(company)}</div>
  <div class="muted">Session ${esc(sessionNo(s.id, s.started_at))} · ${esc(fmtDate(s.submitted_at ?? s.started_at))} · ${esc(s.qc_type.replace('_', ' '))}</div></div></div>
  <img src="${qr}" style="width:70px;height:70px"></div>
  <table class="grid" style="margin-top:8px">
  <tr><td><b>Asset</b> ${esc(s.asset_code ?? '—')}</td><td><b>Model</b> ${esc(h.model)}</td><td><b>Serial</b> ${esc(h.serial)}</td></tr>
  <tr><td><b>CPU</b> ${esc(h.cpu)}</td><td><b>RAM</b> ${esc(h.ram)}</td><td><b>Storage</b> ${esc(h.storage)}</td></tr>
  <tr><td><b>OS</b> ${esc(h.os)}</td><td><b>Battery</b> ${esc(h.battery)}</td><td><b>Category</b> ${esc(s.category)}</td></tr></table>
  <div class="final">FINAL RESULT: ${esc(final)}</div>
  <table><tr><th>Test</th><th>Result</th><th>Status</th><th>Test</th><th>Result</th><th>Status</th></tr>${body}</table>
  ${s.remarks ? `<p><b>Remarks:</b> ${esc(s.remarks)}</p>` : ''}
  <div class="foot"><span>Tested by: ${esc(s.technician ?? '—')}</span>
  <span>${s.approved_at ? `Approved by: ${esc(s.approver ?? '—')} · ${esc(fmtDate(s.approved_at))}` : s.submitted_at ? 'Awaiting approval' : 'Not submitted'}</span></div>
  <div class="muted" style="text-align:center;margin-top:10px">${esc(company)} · QC Inspector</div>
  </body></html>`;
  return html;
}

export async function sessionReportPdf(d: SessionDetail, company: string): Promise<string> {
  const s = d.session;
  const pdf = await htmlToPdf(await sessionReportHtml(d, company), 'A4');
  const path = join(reportsDir(), `${safeName(s.asset_code ?? 'asset')}_${safeName(sessionNo(s.id, s.started_at))}_${stamp()}.pdf`);
  writeFileSync(path, pdf);
  return path;
}

/** QR sticker (default 50 × 25 mm): company, asset, result, date. Text scales with the label height. */
export async function labelHtml(d: SessionDetail, size: LabelSize = '50x25', company = 'Get It Rent'): Promise<string> {
  const s = d.session;
  const [w, h] = LABEL_MM[size];
  const k = h / 25; // 1 for the standard label
  const qr = await QRCode.toDataURL(reportUrl(s.session_uuid), { margin: 0, width: 300 });
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  @page{size:${w}mm ${h}mm;margin:0}*{box-sizing:border-box}body{margin:0;width:${w}mm;height:${h}mm;font-family:Arial,sans-serif;display:flex;align-items:center;gap:${2 * k}mm;padding:${1.5 * k}mm;overflow:hidden}
  img{width:${h - 4 * k}mm;height:${h - 4 * k}mm}b{font-size:${11 * k}pt;display:block}span{font-size:${7 * k}pt;display:block;line-height:1.3}
  .co{font-size:${6 * k}pt;font-weight:700;letter-spacing:.2px}</style></head><body>
  <img src="${qr}"><div><span class="co">${esc(company)}</span><b>${esc(s.asset_code ?? '')}</b><span>QC: <b style="display:inline;font-size:${9 * k}pt">${esc(s.status)}</b></span>
  <span>${esc(new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }))}</span><span>${esc(sessionNo(s.id, s.started_at))}</span></div></body></html>`;
}

export async function labelPdf(d: SessionDetail, size: LabelSize = '50x25', company = 'Get It Rent'): Promise<string> {
  const [w, h] = LABEL_MM[size];
  const pdf = await htmlToPdf(await labelHtml(d, size, company), { width: w * 1000, height: h * 1000 } as never);
  const path = join(reportsDir(), `label_${safeName(d.session.asset_code ?? 'asset')}_${stamp()}.pdf`);
  writeFileSync(path, pdf);
  return path;
}

export async function historyPdf(rows: HistoryRow[], title: string): Promise<string> {
  const body = rows.map((r) => `<tr><td>${esc(sessionNo(r.id, r.started_at))}</td><td>${esc(r.asset_code)}</td><td>${esc(r.model ?? '')}</td>
    <td>${esc(r.technician)}</td><td>${esc(fmtDate(r.started_at))}</td><td>${TAG(r.status)}</td><td>${esc(r.failed_items ?? '')}</td><td>${esc(r.approver ?? '—')}</td></tr>`).join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}@page{size:A4 landscape;margin:12mm}h1{font-size:15pt;color:#0f2a4a}</style></head><body>
  <div style="display:flex;gap:12px;align-items:center">${logoDataUrl() ? `<img src="${logoDataUrl()}" style="height:38px;border-radius:5px">` : ''}<h1>${esc(title)}</h1></div><p style="color:#5f6b7a">${rows.length} session(s) · printed ${esc(fmtDate(new Date().toISOString()))}</p>
  <table><tr><th>Session</th><th>Asset</th><th>Model</th><th>Technician</th><th>Date</th><th>Result</th><th>Failed items</th><th>Approved</th></tr>${body}</table></body></html>`;
  const pdf = await htmlToPdf(html, 'A4', true);
  const path = join(reportsDir(), `qc_history_${stamp()}.pdf`);
  writeFileSync(path, pdf);
  return path;
}

/** History + daily summary by technician + failure analysis by model, in one workbook. */
export async function historyExcel(rows: HistoryRow[]): Promise<string> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'QC Inspector';
  const head = (ws: ExcelJS.Worksheet) => {
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2A4A' } };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } };
  };

  const h = wb.addWorksheet('QC history');
  h.columns = [
    { header: 'Session', key: 'session', width: 16 }, { header: 'Asset', key: 'asset_code', width: 14 },
    { header: 'Manufacturer', key: 'manufacturer', width: 14 }, { header: 'Model', key: 'model', width: 26 },
    { header: 'Serial', key: 'serial_no', width: 16 }, { header: 'Category', key: 'category', width: 10 },
    { header: 'QC type', key: 'qc_type', width: 14 }, { header: 'Technician', key: 'technician', width: 18 },
    { header: 'Started', key: 'started_at', width: 18 }, { header: 'Submitted', key: 'submitted_at', width: 18 },
    { header: 'Result', key: 'status', width: 10 }, { header: 'Failed items', key: 'failed_items', width: 30 },
    { header: 'Battery', key: 'battery', width: 24 }, { header: 'Approved by', key: 'approver', width: 18 },
    { header: 'Approved at', key: 'approved_at', width: 18 }, { header: 'Remarks', key: 'remarks', width: 40 },
  ];
  for (const r of rows) {
    const row = h.addRow({ ...r, session: sessionNo(r.id, r.started_at) });
    const c = row.getCell('status');
    c.font = { bold: true, color: { argb: r.status === 'PASS' ? 'FF137333' : r.status === 'PENDING' ? 'FF5F6368' : 'FFB3261E' } };
  }
  head(h);

  const day = wb.addWorksheet('Daily summary');
  day.columns = [
    { header: 'Date', key: 'date', width: 12 }, { header: 'Technician', key: 'tech', width: 20 },
    { header: 'Total', key: 'total', width: 8 }, { header: 'PASS', key: 'PASS', width: 8 }, { header: 'FAIL', key: 'FAIL', width: 8 },
    { header: 'DOA', key: 'DOA', width: 8 }, { header: 'PENDING', key: 'PENDING', width: 9 }, { header: 'Pass rate', key: 'rate', width: 10 },
  ];
  const byDay = new Map<string, Record<string, any>>();
  for (const r of rows) {
    const k = `${r.started_at.slice(0, 10)}|${r.technician}`;
    const e = byDay.get(k) ?? { date: r.started_at.slice(0, 10), tech: r.technician, total: 0, PASS: 0, FAIL: 0, DOA: 0, PENDING: 0 };
    e.total++; e[r.status] = (e[r.status] ?? 0) + 1;
    byDay.set(k, e);
  }
  for (const e of [...byDay.values()].sort((a, b) => b.date.localeCompare(a.date))) day.addRow({ ...e, rate: e.total ? `${Math.round((e.PASS / e.total) * 100)}%` : '' });
  head(day);

  const fail = wb.addWorksheet('Failure analysis');
  fail.columns = [{ header: 'Model', key: 'model', width: 30 }, { header: 'Failed item', key: 'item', width: 26 }, { header: 'Count', key: 'count', width: 8 }];
  const byFail = new Map<string, number>();
  for (const r of rows) for (const item of (r.failed_items ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const k = `${r.model ?? 'Unknown'}|${item}`;
    byFail.set(k, (byFail.get(k) ?? 0) + 1);
  }
  for (const [k, count] of [...byFail.entries()].sort((a, b) => b[1] - a[1])) fail.addRow({ model: k.split('|')[0], item: k.split('|')[1], count });
  head(fail);

  const path = join(reportsDir(), `qc_history_${stamp()}.xlsx`);
  await wb.xlsx.writeFile(path);
  return path;
}
