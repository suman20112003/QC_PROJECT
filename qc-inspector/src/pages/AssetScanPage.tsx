import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Identity, LookupResult, Master, MatchBy, User } from '../../shared/types';
import { qc } from '../qc';
import { StatusTag } from '../components/StatusTag';

interface Props { master: Master | null; user: User; setStatus: (s: string) => void; onSessionStarted: (uuid: string) => void }

const MATCH_LABEL: Record<MatchBy, string> = {
  ASSET_TAG: 'BIOS asset tag', SERIAL: 'Serial number', BOARD_SERIAL: 'Motherboard serial', UUID: 'System UUID', MANUAL: 'Scanned asset label',
};
const norm = (v: string | null | undefined) => (v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const fmtDay = (s: string) => { const d = new Date(s.replace(' ', 'T')); return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-'); };

/** ✔ when both known and equal (or one contains the other), ✖ when both known and different, — otherwise. */
function cmp(a: string | null | undefined, b: string | null | undefined): 'ok' | 'bad' | 'none' {
  const x = norm(a), y = norm(b);
  if (!x || !y) return 'none';
  return x === y || x.includes(y) || y.includes(x) ? 'ok' : 'bad';
}
const Match = ({ m }: { m: 'ok' | 'bad' | 'none' }) => <span className={`match ${m}`}>{m === 'ok' ? '✔' : m === 'bad' ? '✖' : '—'}</span>;

/** 8.2 Automatic asset identification + 8.3 fallback scan and wrong-asset protection. */
export function AssetScanPage({ master, user, setStatus, onSessionStarted }: Props) {
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [detecting, setDetecting] = useState(true);
  const [found, setFound] = useState<(LookupResult & { offline?: boolean }) | null>(null);
  const [lookupMsg, setLookupMsg] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [manualMode, setManualMode] = useState(false);
  const [category, setCategory] = useState('');
  const [qcType, setQcType] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notLinked, setNotLinked] = useState(false); // ERP answered 404: these IDs are on no asset
  const [override, setOverride] = useState<string | null>(null); // reason, when a supervisor overrides a mismatch
  const scanRef = useRef<HTMLInputElement>(null);

  // On open: read this machine's IDs and try to find it in the ERP.
  useEffect(() => {
    let alive = true;
    (async () => {
      const t0 = performance.now();
      const id = await qc.detectIdentity();
      if (!alive) return;
      setIdentity(id);
      if (id.chassis) setCategory(id.chassis);
      if (id.asset_tag || id.serial || id.board_serial || id.uuid) {
        const r = await qc.lookupAsset({ asset_tag: id.asset_tag, serial: id.serial, board_serial: id.board_serial, uuid: id.uuid });
        if (!alive) return;
        if (r.ok) { setFound(r.data); setStatus(`Identified in ${((performance.now() - t0) / 1000).toFixed(1)} s`); }
        else if (r.offline) { setIsOffline(true); setLookupMsg('No internet: type the asset code from the sticker and continue offline. The ERP checks it when results sync.'); }
        else { setNotLinked(r.status === 404); setLookupMsg(r.status === 404 ? r.error : `ERP lookup failed: ${r.error}`); }
      } else {
        setLookupMsg(id.error ?? 'No usable IDs found on this machine.');
      }
      setDetecting(false);
    })();
    return () => { alive = false; };
  }, [setStatus]);

  useEffect(() => {
    if (master && !qcType && master.qc_types[0]) setQcType((master.qc_types.find((t) => t.code === 'CUSTOM') ?? master.qc_types[0]).code);
  }, [master, qcType]);
  useEffect(() => { if (!detecting && (!found || manualMode)) scanRef.current?.focus(); }, [detecting, found, manualMode]);

  const manualLookup = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setOverride(null);
    setBusy(true);
    const code = manualCode.trim().toUpperCase();
    const r = await qc.lookupAsset({ asset_code: code });
    setBusy(false);
    if (r.ok) { setFound(r.data); setManualMode(false); setLookupMsg(null); }
    else if (r.offline) {
      setIsOffline(true);
      setFound({ matched_by: 'MANUAL', offline: true, asset: { id: '', asset_code: code, item_code: '', partcode: '', device_serial_no: identity?.serial ?? null, current_status: '', qc_status: '', location_code: '' } });
      setManualMode(false);
      setLookupMsg(null);
    } else setError(r.status === 404 ? 'Asset not found. Check the label and scan again.' : r.error);
  };

  // Wrong-asset protection: a scanned label whose ERP serial differs from this machine's serial.
  const serialCheck = found && !found.offline ? cmp(identity?.serial, found.asset.device_serial_no) : 'none';
  const modelCheck = found && !found.offline ? cmp(identity?.model, found.asset.product_model ?? found.asset.product_name) : 'none';
  const wrongAsset = !!found && found.matched_by === 'MANUAL' && !found.offline && serialCheck === 'bad';
  const canOverride = user.role === 'SUPERVISOR' || user.role === 'ADMIN';
  const vendor = user.role === 'VENDOR'; // QC only on Get It Rent laptops found by their own serial

  const start = async () => {
    if (!found) return;
    setBusy(true);
    setError(null);
    const base = { category, qc_type: qcType };
    const r = found.offline
      ? await qc.createSession({ ...base, asset_code: found.asset.asset_code, ...(identity?.serial ? { serial: identity.serial } : {}), asset_match_by: 'MANUAL' })
      : await qc.createSession({ ...base, asset_id: found.asset.id, asset_match_by: found.matched_by,
        ...(override ? { override_reason: override, ...(identity?.serial ? { serial: identity.serial } : {}) } : {}) });
    setBusy(false);
    if (r.ok) onSessionStarted(r.data.session.session_uuid);
    else setError(r.error);
  };

  const a = found?.asset;
  const productLine = a ? [a.product_name || a.product_model, category ? category[0] + category.slice(1).toLowerCase() : null].filter(Boolean).join(' · ') : '';
  const machineLine = identity ? [identity.manufacturer, identity.model].filter(Boolean).join(' · ') : '';

  return (
    <div>
      <div className="page-head">
        <h2>This machine</h2>
        <span className="muted">{detecting ? 'Identifying…' : 'Identified automatically on app start'}</span>
      </div>

      {detecting && <div className="card"><p className="muted">Reading the BIOS and looking for this machine in the ERP…</p><div className="bar"><div style={{ width: '60%' }} /></div></div>}

      {/* ---------- identified ---------- */}
      {!detecting && found && !manualMode && !wrongAsset && (
        <>
          {found.offline ? (
            <div className="notfound">
              <strong>⚠ Offline:</strong> asset <strong>{found.asset.asset_code}</strong> will be checked by the ERP when results sync. Make sure it matches the sticker.
            </div>
          ) : (
            <div className="identified">
              <div>
                <div className="k">✔ ASSET IDENTIFIED</div>
                <div className="code">{a!.asset_code}</div>
                <div>{productLine || machineLine}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <button className="btn success big" disabled={busy || !category || !qcType} onClick={start}>{busy ? 'Starting…' : 'Start QC ▸'}</button>
                {!vendor && <div><button className="link" onClick={() => { setManualMode(true); setOverride(null); }}>Not this asset?</button></div>}
              </div>
            </div>
          )}

          <section className="card flush">
            <table className="t">
              <thead><tr><th>Identity check</th><th>Read from this machine</th><th>ERP record</th><th className="c">Match</th></tr></thead>
              <tbody>
                <tr><td>BIOS asset tag</td><td>{identity?.asset_tag ?? '—'}</td><td>{a!.asset_code}</td><td className="c"><Match m={cmp(identity?.asset_tag, a!.asset_code)} /></td></tr>
                <tr><td>Serial number (Service Tag)</td><td className="mono">{identity?.serial ?? '—'}</td><td className="mono">{a!.device_serial_no ?? '—'}</td><td className="c"><Match m={serialCheck} /></td></tr>
                <tr><td>Manufacturer / model</td><td>{machineLine || '—'}</td><td>{a!.product_name || a!.product_model || '—'}</td><td className="c"><Match m={modelCheck} /></td></tr>
                <tr><td>Category</td><td>{identity?.chassis ? `${identity.chassis[0]}${identity.chassis.slice(1).toLowerCase()}${identity.chassis === 'LAPTOP' ? ' (battery found)' : ''}` : '—'}</td>
                  <td>{category ? category[0] + category.slice(1).toLowerCase() : '—'}</td><td className="c"><Match m={cmp(identity?.chassis, category)} /></td></tr>
              </tbody>
            </table>
          </section>

          <div className="grid-3">
            <div className="stat"><div className="k">Expected spec</div><div className="v" style={{ fontSize: 15 }}>{[a!.product_processor, a!.product_description].filter(Boolean).join(' · ') || (found.last_qc ? [found.last_qc.cpu, found.last_qc.ram_total_mb ? `${Math.round(Number(found.last_qc.ram_total_mb) / 1024)} GB` : null].filter(Boolean).join(' · ') : '—')}</div></div>
            <div className="stat"><div className="k">Last QC</div><div className="v" style={{ fontSize: 15 }}>{found.last_qc ? <>{fmtDay(found.last_qc.date)} · <StatusTag status={found.last_qc.status} /></> : 'Never'}</div></div>
            <div className="stat"><div className="k">Identified by</div><div className="v" style={{ fontSize: 15 }}>{found.offline ? 'Typed asset code (offline)' : MATCH_LABEL[found.matched_by]}</div></div>
          </div>

          <section className="card" style={{ marginTop: 14 }}>
            <div className="row wrap">
              <label style={{ width: 200 }}>Category
                <select value={category} onChange={(e) => setCategory(e.target.value)}>
                  <option value="">Choose…</option>
                  {master?.categories.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                </select>
              </label>
              <label style={{ width: 220 }}>QC type
                <select value={qcType} onChange={(e) => setQcType(e.target.value)}>
                  {master?.qc_types.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}
                </select>
              </label>
              <span className="spacer" />
              {found.offline && <button className="btn success big" disabled={busy || !category || !qcType} onClick={start}>{busy ? 'Starting…' : 'Start QC ▸'}</button>}
            </div>
            {override && <div className="alert warn">Supervisor override: {override}</div>}
          </section>
        </>
      )}

      {/* ---------- wrong asset (8.3) ---------- */}
      {!detecting && found && wrongAsset && !override && (
        <WrongAsset found={found} identity={identity} canOverride={canOverride}
          onRescan={() => { setFound(null); setManualMode(true); setManualCode(''); }}
          onOverride={(reason) => setOverride(reason)} />
      )}
      {!detecting && found && wrongAsset && override && (
        <div className="identified">
          <div><div className="k" style={{ color: '#92400e' }}>⚠ OVERRIDDEN BY SUPERVISOR</div><div className="code">{a!.asset_code}</div><div>{override}</div></div>
          <div className="row">
            <select value={category} onChange={(e) => setCategory(e.target.value)} style={{ width: 130 }}>
              <option value="">Category…</option>
              {master?.categories.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
            <select value={qcType} onChange={(e) => setQcType(e.target.value)} style={{ width: 150 }}>
              {master?.qc_types.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}
            </select>
            <button className="btn success big" disabled={busy || !category || !qcType} onClick={start}>Start QC ▸</button>
          </div>
        </div>
      )}

      {/* ---------- not found / manual scan (8.3) ---------- */}
      {!detecting && (!found || manualMode) && (
        <section className="card">
          {!found && (
            <div className="notfound">
              <strong>⚠ Machine not found in ERP</strong><br />
              {notLinked && identity?.serial ? <>Serial <span className="mono">{identity.serial}</span> is not linked to any asset.</> : lookupMsg}
              {!isOffline && identity && (
                <div className="small muted" style={{ marginTop: 6 }}>
                  Searched the ERP for: serial <span className="mono">{identity.serial ?? '(none)'}</span>
                  {identity.asset_tag ? <> · asset tag <span className="mono">{identity.asset_tag}</span></> : null}
                  {identity.model ? <> · model {identity.model}</> : null}
                  {identity.error ? <><br />Machine ID error: {identity.error}</> : null}
                </div>
              )}
            </div>
          )}
          {vendor ? (
            <div className="alert warn">This laptop was not found as a Get It Rent asset. Vendor accounts can run QC only on Get It Rent laptops, and the laptop is found automatically by its serial number. Ask Get It Rent if this is a Get It Rent laptop.</div>
          ) : <>
          <form className="scanbox" onSubmit={manualLookup}>
            <div className="muted">Scan the asset label</div>
            <input ref={scanRef} value={manualCode} onChange={(e) => setManualCode(e.target.value)} placeholder="Scan or type asset code" />
            <button className="btn primary" disabled={busy || manualCode.trim().length < 2}>{isOffline ? 'Continue offline' : 'Load and link serial'}</button>
            {found && <button type="button" className="btn" style={{ marginLeft: 8 }} onClick={() => setManualMode(false)}>Cancel</button>}
          </form>
          <p className="muted small">This machine&apos;s serial is saved with the QC, so next time it is found automatically.</p>
          {!found && master?.qc_types.some((t) => t.code === 'PURCHASE') && (
            <NewPurchase master={master} identity={identity} busy={busy} defaultCategory={category}
              onStart={async (cat, serial, ref) => {
                setBusy(true); setError(null);
                const r = await qc.createSession({ category: cat, qc_type: 'PURCHASE', serial, new_purchase: true, asset_match_by: 'SERIAL', ...(ref ? { purchase_ref: ref } : {}) });
                setBusy(false);
                if (r.ok) onSessionStarted(r.data.session.session_uuid); else setError(r.error);
              }} />
          )}
          </>}
        </section>
      )}

      {error && <div className="alert error">{error}</div>}
    </div>
  );
}

/** Purchase QC before the ERP has given the machine an asset code. Linked later by serial. */
function NewPurchase({ master, identity, busy, defaultCategory, onStart }: {
  master: Master; identity: Identity | null; busy: boolean; defaultCategory: string; onStart: (category: string, serial: string, ref: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [serial, setSerial] = useState(identity?.serial ?? '');
  const [ref, setRef] = useState('');
  const [cat, setCat] = useState(defaultCategory);
  useEffect(() => { if (identity?.serial) setSerial(identity.serial); }, [identity?.serial]);
  if (!open) {
    return (
      <div className="row" style={{ marginTop: 6, paddingTop: 10, borderTop: '1px solid #e3e8ef' }}>
        <span className="muted small">New purchase and no asset code yet?</span>
        <button className="btn outline" onClick={() => setOpen(true)}>Purchase QC without asset code</button>
      </div>
    );
  }
  return (
    <div style={{ marginTop: 6, paddingTop: 10, borderTop: '1px solid #e3e8ef' }}>
      <h3 style={{ marginTop: 0 }}>Purchase QC without asset code</h3>
      <p className="muted small" style={{ marginTop: 0 }}>The QC is saved under the machine serial. When the asset is created in the ERP with this serial, the QC is linked to it automatically.</p>
      <div className="row wrap">
        <label style={{ width: 230 }}>Machine serial
          <input className="mono" value={serial} readOnly={!!identity?.serial} onChange={(e) => setSerial(e.target.value)} placeholder="Serial from the sticker" />
        </label>
        <label style={{ width: 220 }}>PO / invoice no. (optional)
          <input value={ref} onChange={(e) => setRef(e.target.value)} maxLength={100} />
        </label>
        <label style={{ width: 160 }}>Category
          <select value={cat} onChange={(e) => setCat(e.target.value)}>
            <option value="">Choose…</option>
            {master.categories.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </label>
        <span className="spacer" />
        <button className="btn" onClick={() => setOpen(false)}>Cancel</button>
        <button className="btn success big" disabled={busy || !cat || serial.trim().length < 3} onClick={() => onStart(cat, serial.trim(), ref.trim())}>Start Purchase QC ▸</button>
      </div>
    </div>
  );
}

function WrongAsset({ found, identity, canOverride, onRescan, onOverride }: {
  found: LookupResult; identity: Identity | null; canOverride: boolean; onRescan: () => void; onOverride: (reason: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const a = found.asset;
  return (
    <section className="card">
      <div className="wrong"><strong style={{ color: '#b3261e' }}>✖ Wrong asset</strong><br />{a.asset_code} does not match this machine.</div>
      <table className="t">
        <thead><tr><th /><th>{a.asset_code} (ERP)</th><th>This machine</th></tr></thead>
        <tbody>
          <tr><td>Serial</td><td className="mono">{a.device_serial_no ?? '—'}</td><td className="mono bad-val">{identity?.serial ?? '—'}</td></tr>
          <tr><td>Model</td><td>{a.product_model || a.product_name || '—'}</td><td className="bad-val">{identity?.model ?? '—'}</td></tr>
        </tbody>
      </table>
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn outline" onClick={onRescan}>Scan again</button>
        <button className="btn grey" disabled={!canOverride} onClick={() => setAsking(true)} title={canOverride ? '' : 'Only a supervisor can override'}>Supervisor override</button>
        {!canOverride && <span className="muted small">Ask a supervisor to log in and override (e.g. motherboard replaced).</span>}
      </div>
      {asking && (
        <div className="row" style={{ marginTop: 10 }}>
          <input placeholder="Reason (saved in the audit log), e.g. motherboard replaced" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="btn primary" disabled={reason.trim().length < 5} onClick={() => onOverride(reason.trim())}>Override</button>
        </div>
      )}
    </section>
  );
}
