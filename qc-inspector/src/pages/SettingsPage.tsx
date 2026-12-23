import { useEffect, useState } from 'react';
import type { LabelSize, PrinterInfo, QueueState, Settings, User } from '../../shared/types';
import { qc } from '../qc';

interface Props { user: User; version: string; queue: QueueState; onQueue: (q: QueueState) => void; onLogout: () => void }

/** 8.12 Settings. Technicians see only Offline sync and Account and about. */
export function SettingsPage({ user, version, queue, onQueue, onLogout }: Props) {
  const [s, setS] = useState<Settings | null>(null);
  const [url, setUrl] = useState('');
  const [conn, setConn] = useState<{ ok: boolean; text: string } | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const isAdmin = user.role === 'ADMIN';
  const isSup = user.role === 'SUPERVISOR' || user.role === 'ADMIN';

  useEffect(() => { void qc.getSettings().then((x) => { setS(x); setUrl(x.serverUrl); }); }, []);
  const test = async () => {
    setConn(null);
    const r = await qc.testConnection();
    setConn(r.ok ? { ok: true, text: `Connected (${r.data.ms} ms)` } : { ok: false, text: r.error });
  };
  useEffect(() => { void test(); }, []);

  const saveUrl = async () => {
    const r = await qc.setServerUrl(url);
    if (r.ok) { setS(r.data); setMsg({ kind: 'ok', text: 'Saved. Log in again to use the new server.' }); void test(); }
    else setMsg({ kind: 'error', text: r.error });
  };
  const setSsd = async (mb: number) => {
    const r = await qc.setSsdTestMb(mb);
    if (r.ok) setS(r.data); else setMsg({ kind: 'error', text: r.error });
  };

  return (
    <div>
      <div className="page-head"><h2>Settings</h2></div>
      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
      <div className="grid-2">
        {isAdmin && (
          <section className="card">
            <h3>ERP connection</h3>
            <label>Server address<input value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} /></label>
            <div className="row" style={{ marginTop: 8 }}>
              {conn && <span className={`tag ${conn.ok ? 'tag-pass' : 'tag-fail'}`} style={{ textTransform: 'none' }}>● {conn.text}</span>}
              <button className="btn sm outline" onClick={() => void test()}>Test connection</button>
              <span className="spacer" />
              <button className="btn sm primary" disabled={!s || url === s.serverUrl} onClick={() => void saveUrl()}>Save</button>
            </div>
          </section>
        )}
        {isSup && s && <PrinterCard s={s} onSaved={(x) => { setS(x); setMsg({ kind: 'ok', text: 'Printers saved.' }); }} onError={(t) => setMsg({ kind: 'error', text: t })} />}
        {isAdmin && s && (
          <section className="card">
            <h3>Diagnostics</h3>
            <div className="setting-row"><span>CPU stress duration</span><span className="strong">from ERP QC master (stress_seconds)</span></div>
            <div className="setting-row"><span>SSD test file size</span>
              <select style={{ width: 120 }} value={s.ssdTestMb} onChange={(e) => void setSsd(Number(e.target.value))}>
                {[128, 256, 512, 1024].map((m) => <option key={m} value={m}>{m >= 1024 ? '1 GB' : `${m} MB`}</option>)}
              </select>
            </div>
            <div className="setting-row"><span>Network test address</span><span className="strong">{(() => { try { return new URL(s.serverUrl).host; } catch { return s.serverUrl; } })()}</span></div>
            <div className="setting-row"><span>Thresholds</span><span className="muted">ERP QC master (qc_category_parameters)</span></div>
          </section>
        )}
        {isAdmin && s && (
          <section className="card">
            <h3>Reports</h3>
            <div className="setting-row"><span>Save folder</span><span className="strong mono small">{s.reportsDir}</span></div>
            <div className="setting-row"><span>Company</span><span className="strong">{s.company}</span></div>
            <div className="setting-row"><span>Data folder</span><span className="mono small">{s.dataDir}</span></div>
            <button className="btn sm" onClick={() => void qc.openReportsFolder()}>Open reports folder</button>
          </section>
        )}
        <section className="card">
          <h3>Offline sync</h3>
          <p>Results waiting to upload: <strong>{queue.pending}</strong>{queue.failed > 0 && <> · <span className="tag tag-fail">{queue.failed} not accepted</span></>}</p>
          {queue.lastError && !queue.online && <p className="muted small">{queue.lastError}</p>}
          <button className="btn primary" onClick={() => void qc.syncNow().then(onQueue)}>Sync now</button>
        </section>
        <FinishAndRemove pending={queue.pending} />
        <section className="card">
          <h3>Account and about</h3>
          <p>{user.name} · {user.role[0] + user.role.slice(1).toLowerCase()}{user.offline ? ' · offline login' : ''}<br />Version {version}{s?.portable ? ' · portable' : ''}</p>
          <div className="row">
            <button className="btn grey" onClick={onLogout}>Log out</button>
            <button className="btn outline" onClick={() => void qc.exportLogs().then((r) => setMsg(r.ok ? { kind: 'ok', text: `Log saved: ${r.data.path}` } : { kind: 'error', text: r.error }))}>Export logs</button>
          </div>
        </section>
      </div>
    </div>
  );
}

const SIZES: { v: LabelSize; t: string }[] = [
  { v: '50x25', t: '50 × 25 mm' }, { v: '50x30', t: '50 × 30 mm' }, { v: '60x40', t: '60 × 40 mm' }, { v: '100x50', t: '100 × 50 mm' },
];

/** Label and report printer. "Ask every time" opens the Windows print dialog. */
function PrinterCard({ s, onSaved, onError }: { s: Settings; onSaved: (s: Settings) => void; onError: (t: string) => void }) {
  const [printers, setPrinters] = useState<PrinterInfo[] | null>(null);
  const [label, setLabel] = useState(s.labelPrinter ?? '');
  const [report, setReport] = useState(s.reportPrinter ?? '');
  const [size, setSize] = useState<LabelSize>(s.labelSize);
  const load = () => void qc.listPrinters().then((r) => (r.ok ? setPrinters(r.data) : onError(r.error)));
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = label !== (s.labelPrinter ?? '') || report !== (s.reportPrinter ?? '') || size !== s.labelSize;
  const missing = (n: string) => !!n && !!printers && !printers.some((p) => p.name === n);
  const pick = (value: string, set: (v: string) => void) => (
    <select value={value} onChange={(e) => set(e.target.value)} style={{ width: 230 }}>
      <option value="">Ask every time (print dialog)</option>
      {printers?.map((p) => <option key={p.name} value={p.name}>{p.displayName}{p.isDefault ? ' (default)' : ''}</option>)}
      {missing(value) && <option value={value}>{value} (not connected)</option>}
    </select>
  );
  const save = async () => {
    const r = await qc.setPrinters({ labelPrinter: label || null, reportPrinter: report || null, labelSize: size });
    if (r.ok) onSaved(r.data); else onError(r.error);
  };
  const test = async (which: 'label' | 'report') => { const r = await qc.testPrint(which); if (!r.ok) onError(r.error); };
  return (
    <section className="card">
      <h3>Printers</h3>
      <div className="setting-row"><span>Label printer</span>{pick(label, setLabel)}</div>
      <div className="setting-row"><span>Label size</span>
        <select value={size} onChange={(e) => setSize(e.target.value as LabelSize)} style={{ width: 230 }}>{SIZES.map((x) => <option key={x.v} value={x.v}>{x.t}</option>)}</select>
      </div>
      <div className="setting-row"><span>Report printer (A4)</span>{pick(report, setReport)}</div>
      {printers && printers.length === 0 && <p className="muted small">No printers found in Windows. Add the printer in Windows settings, then refresh.</p>}
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn sm" onClick={load}>Refresh list</button>
        <button className="btn sm outline" disabled={dirty} onClick={() => void test('label')}>Test label</button>
        <button className="btn sm outline" disabled={dirty} onClick={() => void test('report')}>Test report</button>
        <span className="spacer" />
        <button className="btn sm primary" disabled={!dirty} onClick={() => void save()}>Save</button>
      </div>
      <p className="muted small">With a printer chosen, labels and reports print straight away without the dialog.</p>
    </section>
  );
}

/** Remove everything QC Inspector left on this PC (reports, logs, cache, saved login) and the app itself. */
function FinishAndRemove({ pending }: { pending: number }) {
  const [kind, setKind] = useState<string>('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void qc.removeInfo().then((r) => { if (r.ok) setKind(r.data.kind); }); }, []);
  const what = kind === 'installed' ? 'uninstalls QC Inspector' : kind === 'usb-folder' ? 'deletes the QC Inspector folder' : kind === 'single-file' ? 'deletes the QC Inspector .exe' : 'deletes the local data';
  const go = async () => {
    if (!window.confirm(`Finish and remove?\n\nThis logs you out, deletes all QC Inspector files on this PC (reports, logs, saved login, the downloaded QC-Inspector.zip) and ${what}. The QC results already in the ERP are kept.`)) return;
    setBusy(true); setErr(null);
    const r = await qc.finishAndRemove();
    if (!r.ok) { setBusy(false); setErr(r.error); }
  };
  return (
    <section className="card">
      <h3>Finish and remove</h3>
      <p>When QC work on this PC is done: logs out, deletes everything QC Inspector saved here, the downloaded zip, and {what}. Results in the ERP are kept.</p>
      {pending > 0 && <div className="alert warn">{pending} result(s) still need to be sent to the ERP. Press Sync now first.</div>}
      {err && <div className="alert error">{err}</div>}
      <button className="btn danger" disabled={busy || pending > 0} onClick={() => void go()}>{busy ? 'Removing…' : 'Finish and remove'}</button>
    </section>
  );
}
