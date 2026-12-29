import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { User } from '../../shared/types';
import { qc } from '../qc';

interface Props { version: string; server: string; notice: string | null; onLogin: (u: User) => void; onServerChange: (url: string) => void }

const REMEMBER_KEY = 'qc.rememberUsername';

/** 8.1 Login (ERP credentials). */
export function LoginPage({ version, server, notice, onLogin, onServerChange }: Props) {
  const [username, setUsername] = useState(() => localStorage.getItem(REMEMBER_KEY) ?? '');
  const [remember, setRemember] = useState(() => !!localStorage.getItem(REMEMBER_KEY));
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [badgeMode, setBadgeMode] = useState(false);
  const [showServer, setShowServer] = useState(false);
  const [serverInput, setServerInput] = useState(server);
  const [online, setOnline] = useState<boolean | null>(null);
  const [qrMode, setQrMode] = useState(false);
  const userRef = useRef<HTMLInputElement>(null);
  const passRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setServerInput(server); }, [server]);
  // downloaded with the GIR One QR: signs in by itself the first time
  useEffect(() => { void qc.autoLogin().then((r) => { if (r.ok && r.data) onLogin(r.data); }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    void qc.testConnection().then((r) => setOnline(r.ok));
    (username ? passRef : userRef).current?.focus();
  }, [server]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await qc.login(username, password);
    setBusy(false);
    setPassword('');
    if (r.ok) {
      if (remember) localStorage.setItem(REMEMBER_KEY, username.trim()); else localStorage.removeItem(REMEMBER_KEY);
      onLogin(r.data);
    } else setError(r.error);
  };

  const saveServer = async () => {
    const r = await qc.setServerUrl(serverInput);
    if (r.ok) { onServerChange(r.data.serverUrl); setShowServer(false); setError(null); }
    else setError(r.error);
  };

  if (qrMode) return <QrLogin version={version} onLogin={onLogin} onBack={() => setQrMode(false)} />;

  const host = (() => { try { return new URL(server).host; } catch { return server; } })();

  return (
    <div className="login-screen">
      <div className="login-win">
        <div className="wbar">VeriSquire</div>
        <div className="login-body">
          <div className="login-left">
            <img src="./verisquire.png" alt="VeriSquire · Your Trusted Asset Companion · by Get It Rent" style={{ width: 300, maxWidth: '100%', marginBottom: 12, background: '#fff', borderRadius: 10, padding: '8px 10px' }} />
            <div className="sub">Hardware QC · by Get It Rent</div>
            <div className="meta">
              {online === null ? 'Checking ERP connection…'
                : online ? <>Connected to ERP: {host} <span className="dot" /></>
                : <>ERP not reachable: {host} <span className="dot off" /><br />Offline login works after one online login.</>}
              <br />App version {version}
              <br /><button type="button" className="link" style={{ color: '#cfe0ff' }} onClick={() => setShowServer((s) => !s)}>Server settings</button>
            </div>
          </div>

          <form className="login-right" onSubmit={submit}>
            <h2>Sign in with your ERP account</h2>
            {notice && <div className="alert warn">{notice}</div>}
            {badgeMode && <div className="alert info">Scan your employee badge now; the scanner fills in the username. Then type your password.</div>}
            <label>Username
              <input ref={userRef} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username"
                onKeyDown={(e) => { if (e.key === 'Enter' && !password) { e.preventDefault(); passRef.current?.focus(); setBadgeMode(false); } }} />
            </label>
            <label>Password
              <input ref={passRef} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </label>
            <label className="check-row"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember username</label>
            {error && <div className="alert error">{error}</div>}
            <div><button className="btn primary" style={{ padding: '8px 30px' }} disabled={busy || !username || !password}>{busy ? 'Signing in…' : 'Sign in'}</button></div>
            <div className="muted">or <button type="button" className="link" style={{ fontWeight: 700 }}
              onClick={() => { setBadgeMode(true); setUsername(''); userRef.current?.focus(); }}>scan your employee badge</button>
              {' '}or <button type="button" className="link" style={{ fontWeight: 700 }} disabled={online === false} onClick={() => setQrMode(true)}>sign in with the GIR One app (QR)</button></div>

            {showServer && (
              <div className="card" style={{ marginTop: 6 }}>
                <label>ERP server address
                  <input value={serverInput} onChange={(e) => setServerInput(e.target.value)} spellCheck={false} />
                </label>
                <div className="row end" style={{ marginTop: 8 }}>
                  <button type="button" className="btn sm" onClick={() => setShowServer(false)}>Cancel</button>
                  <button type="button" className="btn sm primary" onClick={saveServer}>Save</button>
                </div>
              </div>
            )}
          </form>
        </div>
      </div>
    </div>
  );
}

/** QR login: the technician scans this with GIR One (Me → Log in to web) and taps Approve. */
function QrLogin({ version, onLogin, onBack }: { version: string; onLogin: (u: User) => void; onBack: () => void }) {
  const [image, setImage] = useState<string | null>(null);
  const [state, setState] = useState<'loading' | 'waiting' | 'scanned' | 'expired' | 'denied' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setState('loading'); setImage(null); setError(null);
    void (async () => {
      const r = await qc.qrLoginStart();
      if (!alive) return;
      if (!r.ok) { setState('error'); setError(r.error); return; }
      setImage(r.data.image); setState('waiting');
      const until = Date.now() + r.data.ttl * 1000;
      const poll = async () => {
        if (!alive) return;
        const p = await qc.qrLoginPoll();
        if (!alive) return;
        if (!p.ok) { setState('error'); setError(p.error); return; }
        if (p.data.status === 'approved' && p.data.user) { onLogin(p.data.user); return; }
        if (p.data.status === 'denied') { setState('denied'); return; }
        if (p.data.status === 'expired' || Date.now() > until) { setState('expired'); return; }
        if (p.data.status === 'scanned') setState('scanned');
        timer = setTimeout(poll, 2000);
      };
      timer = setTimeout(poll, 2000);
    })();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [round]); // eslint-disable-line react-hooks/exhaustive-deps

  const over = state === 'expired' ? 'QR code expired' : state === 'denied' ? 'Login denied on the phone' : null;
  return (
    <div className="login-screen">
      <div className="login-win">
        <div className="wbar">VeriSquire</div>
        <div className="login-body">
          <div className="login-left">
            <img src="./verisquire.png" alt="VeriSquire · Your Trusted Asset Companion · by Get It Rent" style={{ width: 300, maxWidth: '100%', marginBottom: 12, background: '#fff', borderRadius: 10, padding: '8px 10px' }} />
            <div className="sub">Hardware QC · by Get It Rent</div>
            <div className="meta">App version {version}</div>
          </div>
          <div className="login-right" style={{ alignItems: 'center', textAlign: 'center' }}>
            <h2>Sign in with the GIR One app</h2>
            <div className="muted">On your phone: GIR One → Me → <b>Log in to VeriSquire (scan QR)</b>, scan this code, then tap <b>Approve</b>.</div>
            <div style={{ position: 'relative', width: 220, height: 220, margin: '8px auto', background: '#fff', borderRadius: 10, border: '1px solid #d6dde8' }}>
              {image && <img src={image} alt="QR code" style={{ width: '100%', height: '100%', opacity: over ? 0.15 : 1 }} />}
              {state === 'loading' && <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>Loading…</div>}
              {over && (
                <button type="button" className="btn primary" style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%,-50%)' }}
                  onClick={() => setRound((n) => n + 1)}>{over} · New code</button>
              )}
            </div>
            {state === 'waiting' && <div className="muted">Waiting for the scan… (code valid for 2 minutes)</div>}
            {state === 'scanned' && <div className="alert info">Scanned. Tap <b>Approve</b> on your phone.</div>}
            {state === 'error' && <><div className="alert error">{error}</div><button type="button" className="btn" onClick={() => setRound((n) => n + 1)}>Try again</button></>}
            <div><button type="button" className="link" style={{ fontWeight: 700 }} onClick={onBack}>← Use username and password</button></div>
          </div>
        </div>
      </div>
    </div>
  );
}
