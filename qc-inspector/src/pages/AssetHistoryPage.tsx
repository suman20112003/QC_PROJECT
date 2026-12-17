import { useEffect, useState } from 'react';
import type { HistoryRow } from '../../shared/types';
import type { View } from '../App';
import { qc } from '../qc';
import { StatusTag } from '../components/StatusTag';
import { fmtShort, histNo } from './HistoryPage';

const pct = (s: string | null) => { const m = /([\d.]+)%/.exec(s ?? ''); return m ? Math.round(Number(m[1])) : null; };

/** 8.10 QC history: asset detail. */
export function AssetHistoryPage({ assetId, code, go }: { assetId: string; code: string; go: (v: View) => void }) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const filter = { asset_id: assetId };

  useEffect(() => {
    void qc.listSessions(filter).then((r) => { if (r.ok) setRows(r.data); else { setRows([]); setError(r.error); } });
  }, [assetId]); // eslint-disable-line react-hooks/exhaustive-deps

  const latest = rows?.[0];
  const batteries = (rows ?? []).map((r) => pct(r.battery)).filter((x): x is number => x !== null);
  const trend = batteries.length >= 2 ? `${batteries[batteries.length - 1]} % → ${batteries[0]} %` : batteries.length ? `${batteries[0]} %` : '—';
  const run = async (name: string, fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(name); const r = await fn(); setBusy(null);
    if (!r.ok) setError((r as { error: string }).error);
  };

  return (
    <div>
      <div className="page-head">
        <h2>{code}{latest?.model ? ` · ${[latest.manufacturer, latest.model].filter(Boolean).join(' ')}` : ''}{latest?.serial_no ? ` · Serial ${latest.serial_no}` : ''}</h2>
        <div className="row">
          <button className="btn" onClick={() => go({ name: 'history' })}>← Back</button>
          <button className="btn outline" disabled={!!busy} onClick={() => void run('x', () => qc.exportExcel(filter))}>Export Excel</button>
          <button className="btn outline" disabled={!!busy} onClick={() => void run('p', () => qc.exportHistoryPdf(filter, `QC history · ${code}`))}>Print report</button>
        </div>
      </div>
      <div className="grid-4" style={{ marginBottom: 14 }}>
        <div className="stat"><div className="k">Total QCs</div><div className="v">{rows?.length ?? '…'}</div></div>
        <div className="stat"><div className="k">Current status</div><div className="v">{latest ? <StatusTag status={latest.status} /> : '—'}</div></div>
        <div className="stat"><div className="k">Battery trend</div><div className="v">{trend}</div></div>
        <div className="stat"><div className="k">Last QC</div><div className="v">{latest ? new Date(latest.started_at.replace(' ', 'T')).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-') : '—'}</div></div>
      </div>
      {error && <div className="alert error">{error}</div>}
      <section className="card flush">
        <table className="t">
          <thead><tr><th>Session</th><th>Date</th><th>Technician</th><th>Result</th><th>Failed items</th><th>Approved by</th><th>Report</th></tr></thead>
          <tbody>
            {rows === null && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
            {rows?.map((r) => (
              <tr key={r.id} className="click" onClick={() => go({ name: 'session', uuid: r.session_uuid, step: 'Summary' })}>
                <td className="mono">{histNo(r)}</td>
                <td>{fmtShort(r.started_at)}</td>
                <td>{r.technician}</td>
                <td><StatusTag status={r.status} /></td>
                <td>{r.failed_items ?? '–'}</td>
                <td>{r.approver ?? '–'}</td>
                <td><button className="link" onClick={(e) => { e.stopPropagation(); void run('pdf' + r.id, () => qc.reportPdf(r.session_uuid)); }}>PDF</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="muted small" style={{ padding: '8px 12px' }}>Click a row to open the full session: every test result, hardware snapshot and remarks.</div>
      </section>
    </div>
  );
}
