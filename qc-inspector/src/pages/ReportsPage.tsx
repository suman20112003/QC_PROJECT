import { useState } from 'react';
import type { HistoryFilter } from '../../shared/types';
import { qc } from '../qc';

const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

/** Reports (section 10): Excel workbook (history, daily summary by technician, failure analysis) and PDF. */
export function ReportsPage() {
  const [f, setF] = useState<HistoryFilter>({ from: day(30), to: day(0), status: '' });
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const run = async (name: string, fn: () => Promise<{ ok: true; data: { path: string } } | { ok: false; error: string }>) => {
    setBusy(name); setMsg(null);
    const r = await fn();
    setBusy(null);
    setMsg(r.ok ? { kind: 'ok', text: `Saved and opened: ${r.data.path}` } : { kind: 'error', text: r.error });
  };

  return (
    <div>
      <div className="page-head"><h2>Reports</h2><button className="btn" onClick={() => void qc.openReportsFolder()}>Open reports folder</button></div>
      <section className="card">
        <h3>Period</h3>
        <div className="row wrap">
          <label style={{ width: 170 }}>From<input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
          <label style={{ width: 170 }}>To<input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
          <label style={{ width: 160 }}>Result
            <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              <option value="">All</option><option>PASS</option><option>FAIL</option><option>DOA</option><option>PENDING</option>
            </select>
          </label>
          <span className="spacer" />
          <button className="btn" onClick={() => setF({ ...f, from: day(0), to: day(0) })}>Today</button>
          <button className="btn" onClick={() => setF({ ...f, from: day(6), to: day(0) })}>Last 7 days</button>
          <button className="btn" onClick={() => setF({ ...f, from: day(29), to: day(0) })}>Last 30 days</button>
        </div>
      </section>
      <section className="card flush">
        <table className="t">
          <thead><tr><th>Report</th><th>Contents</th><th>Format</th><th /></tr></thead>
          <tbody>
            <tr><td className="strong">QC history + daily summary + failure analysis</td><td>Every session; per technician per day (pass rate); failures by model and part</td><td>Excel</td>
              <td><button className="btn sm primary" disabled={!!busy} onClick={() => void run('x', () => qc.exportExcel(f))}>{busy === 'x' ? 'Creating…' : 'Create'}</button></td></tr>
            <tr><td className="strong">QC history (printable)</td><td>Session list with results and approvals</td><td>PDF</td>
              <td><button className="btn sm primary" disabled={!!busy} onClick={() => void run('p', () => qc.exportHistoryPdf(f, `QC history ${f.from} → ${f.to}`))}>{busy === 'p' ? 'Creating…' : 'Create'}</button></td></tr>
            <tr><td className="strong">Per-asset QC report</td><td>One asset: hardware, every test, technician, approval, QR code</td><td>PDF</td><td className="muted small">From a session&apos;s Summary, or QC History → asset</td></tr>
            <tr><td className="strong">QR label</td><td>Asset ID, QC result, date, QR (50 × 25 mm)</td><td>Label printer</td><td className="muted small">From a session&apos;s Summary → Print label</td></tr>
          </tbody>
        </table>
      </section>
      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
    </div>
  );
}
