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
  const userRef = useRef<HTMLInputElement>(null);
  const passRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setServerInput(server); }, [server]);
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

  const host = (() => { try { return new URL(server).host; } catch { return server; } })();

  return (
    <div className="login-screen">
      <div className="login-win">
        <div className="wbar">QC Inspector</div>
        <div className="login-body">
          <div className="login-left">
            <img src="./logo.png" alt="Get It Rent" style={{ width: 170, borderRadius: 8, marginBottom: 16 }} />
            <h1>QC Inspector</h1>
            <div className="sub">Hardware Quality Control · Get It Rent</div>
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
              onClick={() => { setBadgeMode(true); setUsername(''); userRef.current?.focus(); }}>scan your employee badge</button></div>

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
