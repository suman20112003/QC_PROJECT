import { useCallback, useEffect, useState } from 'react';
import type { Master, QueueState, User } from '../shared/types';
import { qc } from './qc';
import { LoginPage } from './pages/LoginPage';
import { AssetScanPage } from './pages/AssetScanPage';
import { SessionView, STEPS, type Step } from './pages/SessionView';
import { HistoryPage } from './pages/HistoryPage';
import { AssetHistoryPage } from './pages/AssetHistoryPage';
import { ReportsPage } from './pages/ReportsPage';
import { SettingsPage } from './pages/SettingsPage';

export type View =
  | { name: 'newqc' }
  | { name: 'session'; uuid: string; step: Step }
  | { name: 'history' }
  | { name: 'asset'; assetId: string; code: string }
  | { name: 'reports' }
  | { name: 'settings' };

const ROLE = { TECHNICIAN: 'Technician', SUPERVISOR: 'Supervisor', ADMIN: 'Admin', VENDOR: 'Vendor' } as const;

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [master, setMaster] = useState<Master | null>(null);
  const [view, setView] = useState<View>({ name: 'newqc' });
  const [queue, setQueue] = useState<QueueState>({ pending: 0, failed: 0, online: true, lastError: null });
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState('');
  const [server, setServer] = useState('');
  const [title, setTitle] = useState('New QC');
  const [status, setStatus] = useState('');
  const [doneSteps, setDoneSteps] = useState<Step[]>([]);

  useEffect(() => {
    void qc.appInfo().then((i) => setVersion(i.version));
    void qc.getSettings().then((s) => setServer(s.serverUrl));
    void qc.currentUser().then(setUser);
    void qc.queueState().then(setQueue);
    const offQ = qc.onQueueChange(setQueue);
    const offE = qc.onSessionExpired(() => {
      setUser(null);
      setNotice('Your login has expired. Please log in again: unsent results are kept and will sync.');
    });
    const offU = qc.onUserChange(setUser);
    return () => { offQ(); offE(); offU(); };
  }, []);

  useEffect(() => {
    if (!user) return;
    void qc.getMaster().then((r) => { if (r.ok) setMaster(r.data); });
  }, [user]);

  // Title + status text follow the page; pages may set their own.
  useEffect(() => {
    setStatus('');
    if (view.name === 'newqc') setTitle('New QC');
    if (view.name === 'history') setTitle('QC History');
    if (view.name === 'reports') setTitle('Reports');
    if (view.name === 'settings') setTitle('Settings');
    if (view.name === 'asset') setTitle(`QC History · ${view.code}`);
  }, [view.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const logout = async () => {
    await qc.logout();
    setUser(null);
    setView({ name: 'newqc' });
  };
  const go = useCallback((v: View) => setView(v), []);

  if (!user) {
    return (
      <LoginPage version={version} server={server} notice={notice}
        onLogin={(u) => { setNotice(null); setUser(u); setView({ name: 'newqc' }); }}
        onServerChange={setServer} />
    );
  }

  const connText = user.offline
    ? `Offline mode${queue.pending ? ` · ${queue.pending} saved on this PC` : ''}`
    : !queue.online ? `ERP: offline${queue.pending ? ` · ${queue.pending} waiting` : ''}`
    : queue.pending ? `ERP: connected · ${queue.pending} waiting to sync` : 'ERP: connected';

  return (
    <div className="frame">
      <div className="titlebar">
        <img src="./verisquire-icon.png" alt="" style={{ height: 22, borderRadius: 3, marginRight: 8 }} />
        <span className="title">VeriSquire · {title}</span>
        {user.offline && <span className="offline-pill">Offline mode</span>}
        <span className="user">{user.name} ({ROLE[user.role]})</span>
      </div>

      <nav className="sidebar">
        {view.name === 'session' ? (
          <>
            {STEPS.map((s, i) => (
              <button key={s} className={`item ${view.step === s ? 'active' : ''}`}
                onClick={() => setView({ ...view, step: s })}>
                {i + 1}. {s}{doneSteps.includes(s) && view.step !== s && <span className="check">✔</span>}
              </button>
            ))}
            <div className="sep" />
            <button className="item" onClick={() => setView({ name: 'newqc' })}>← Leave session</button>
          </>
        ) : (
          <>
            <button className={`item ${view.name === 'newqc' ? 'active' : ''}`} onClick={() => setView({ name: 'newqc' })}>New QC</button>
            <button className={`item ${view.name === 'history' || view.name === 'asset' ? 'active' : ''}`} onClick={() => setView({ name: 'history' })} disabled={!!user.offline}>QC History</button>
            <button className={`item ${view.name === 'reports' ? 'active' : ''}`} onClick={() => setView({ name: 'reports' })} disabled={!!user.offline}>Reports</button>
            <button className={`item ${view.name === 'settings' ? 'active' : ''}`} onClick={() => setView({ name: 'settings' })}>Settings</button>
          </>
        )}
      </nav>

      <main className="main">
        {view.name === 'newqc' && (
          <AssetScanPage master={master} user={user} setStatus={setStatus}
            onSessionStarted={(uuid) => { setDoneSteps(['Asset']); setView({ name: 'session', uuid, step: 'Hardware' }); }} />
        )}
        {view.name === 'session' && (
          <SessionView key={view.uuid} uuid={view.uuid} step={view.step} user={user}
            onStep={(step) => setView({ name: 'session', uuid: view.uuid, step })}
            setTitle={setTitle} setStatus={setStatus} setDoneSteps={setDoneSteps}
            onClose={() => setView({ name: 'newqc' })} />
        )}
        {view.name === 'history' && <HistoryPage user={user} go={go} />}
        {view.name === 'asset' && <AssetHistoryPage assetId={view.assetId} code={view.code} go={go} />}
        {view.name === 'reports' && <ReportsPage />}
        {view.name === 'settings' && <SettingsPage user={user} version={version} queue={queue} onQueue={setQueue} onLogout={logout} />}
      </main>

      <div className="statusbar">
        <button className="conn" onClick={() => void qc.syncNow().then(setQueue)} title={queue.lastError ?? 'Click to sync now'}>
          <span className={`dot ${user.offline || !queue.online ? 'off' : ''}`} /> {connText}
          {queue.failed > 0 && <span className="tag tag-fail" style={{ marginLeft: 8 }}>{queue.failed} not accepted</span>}
        </button>
        <span>{status}</span>
      </div>
    </div>
  );
}
