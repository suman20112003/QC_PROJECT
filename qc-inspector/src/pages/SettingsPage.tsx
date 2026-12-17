import { useEffect, useState } from 'react';
import type { QueueState, Settings, User } from '../../shared/types';
import { qc } from '../qc';

interface Props { user: User; version: string; queue: QueueState; onQueue: (q: QueueState) => void; onLogout: () => void }

/** 8.12 Settings. Technicians see only Offline sync and Account and about. */
export function SettingsPage({ user, version, queue, onQueue, onLogout }: Props) {
  const [s, setS] = useState<Settings | null>(null);
  const [url, setUrl] = useState('');
  const [conn, setConn] = useState<{ ok: boolean; text: string } | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const isAdmin = user.role === 'ADMIN';
  const isSup = user.role !== 'TECHNICIAN';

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
        {isSup && (
          <section className="card">
            <h3>Printers</h3>
            <div className="setting-row"><span>Label printer</span><span className="muted">Chosen in the Windows print dialog · 50 × 25 mm</span></div>
            <div className="setting-row"><span>Report printer</span><span className="muted">Open the PDF report and print (A4)</span></div>
            <p className="muted small">Tip: set the label printer&apos;s paper size to 50 × 25 mm once in Windows printer settings.</p>
          </section>
        )}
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
            <div className="setting-row"><span>Company name</span><span className="strong">{s.company}</span></div>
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
