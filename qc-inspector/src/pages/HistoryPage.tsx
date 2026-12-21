import { useCallback, useEffect, useMemo, useState } from 'react';
import type { HistoryFilter, HistoryRow, User } from '../../shared/types';
import type { View } from '../App';
import { qc } from '../qc';
import { StatusTag } from '../components/StatusTag';

export const histNo = (r: { id: number | string; started_at: string }) => `QC-${String(r.id).padStart(5, '0')}`;
export const fmtShort = (s: string | null) => {
  if (!s) return '—';
  const d = new Date(s.replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? s : `${d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }).replace(' ', '-')} ${d.toTimeString().slice(0, 5)}`;
};
const daysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

/** 8.9 QC history and reports. */
export function HistoryPage({ user, go }: { user: User; go: (v: View) => void }) {
  const [f, setF] = useState<HistoryFilter>({ q: '', from: daysAgo(15), to: daysAgo(0), status: '', technician: '' });
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const isSup = user.role === 'SUPERVISOR' || user.role === 'ADMIN';

  const load = useCallback(async (filter: HistoryFilter) => {
    setError(null);
    const r = await qc.listSessions(filter);
    if (r.ok) setRows(r.data); else { setRows([]); setError(r.error); }
  }, []);
  useEffect(() => { const t = setTimeout(() => void load(f), 250); return () => clearTimeout(t); }, [f, load]);

  const techs = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of rows ?? []) m.set(String(r.technician_uid), r.technician);
    return [...m.entries()];
  }, [rows]);

  const exp = async (kind: 'xlsx' | 'pdf') => {
    setBusy(kind);
    const r = kind === 'xlsx' ? await qc.exportExcel(f) : await qc.exportHistoryPdf(f, `QC history ${f.from ?? ''} → ${f.to ?? ''}`);
    setBusy(null);
    if (!r.ok) setError(r.error);
  };

  return (
    <div>
      <div className="page-head">
        <h2>QC history</h2>
        <div className="row">
          <button className="btn outline" disabled={!!busy} onClick={() => void exp('xlsx')}>{busy === 'xlsx' ? 'Exporting…' : 'Export Excel'}</button>
          <button className="btn outline" disabled={!!busy} onClick={() => void exp('pdf')}>{busy === 'pdf' ? 'Exporting…' : 'Export PDF'}</button>
        </div>
      </div>
      <div className="filters">
        <input placeholder="Asset ID / serial…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <div className="row"><input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></div>
        <div className="row"><input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></div>
        <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
          <option value="">All status</option><option>PASS</option><option>FAIL</option><option>DOA</option><option>PENDING</option>
        </select>
        <select value={f.technician} onChange={(e) => setF({ ...f, technician: e.target.value })}>
          <option value="">All techs</option>
          {techs.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>
      {isSup && (
        <label className="check-row" style={{ marginBottom: 10 }}>
          <input type="checkbox" checked={!!f.pending_approval} onChange={(e) => setF({ ...f, pending_approval: e.target.checked })} /> Only waiting for my approval
        </label>
      )}
      {error && <div className="alert error">{error}</div>}
      <section className="card flush">
        <table className="t">
          <thead><tr><th>Session</th><th>Asset</th><th>Model</th><th>Technician</th><th>Date</th><th>Result</th><th>Approved</th></tr></thead>
          <tbody>
            {rows === null && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
            {rows?.length === 0 && <tr><td colSpan={7} className="empty">No QC sessions match.</td></tr>}
            {rows?.map((r) => (
              <tr key={r.id} className="click" onClick={() => go(r.asset_id ? { name: 'asset', assetId: String(r.asset_id), code: r.asset_code } : { name: 'session', uuid: r.session_uuid, step: 'Summary' })}>
                <td className="mono">{histNo(r)}</td>
                <td className="strong">{r.asset_code}</td>
                <td>{r.model ?? '—'}</td>
                <td>{r.technician}</td>
                <td>{fmtShort(r.started_at)}</td>
                <td><StatusTag status={r.status} /></td>
                <td>{r.approver ?? (Number(r.needs_approval) === 1 && r.submitted_at ? <span className="muted">waiting</span> : '—')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <p className="muted small">Click a row to see the full history of that asset.</p>
    </div>
  );
}
