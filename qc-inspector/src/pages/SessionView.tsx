import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DiagProgress, Evaluation, HardwareReport, ResultInput, ResultRow, ResultStatus, SessionDetail, User } from '../../shared/types';
import { qc } from '../qc';
import { StatusTag } from '../components/StatusTag';
import { HardwarePanel } from '../components/HardwarePanel';
import { BrightnessTest, CameraTest, MicTest, Checklist, FnKeysTest, LidTest, DisplayOutTest, DisplayTest, FingerprintTest, KeyboardTest, SpeakerTest, TouchpadTest, TouchscreenTest, UsbPortsTest } from '../components/ManualTests';
import { runGpuTest } from '../components/gpuTest';
import { Attachments } from '../components/Attachments';

export const STEPS = ['Asset', 'Hardware', 'Diagnostics', 'Manual tests', 'Summary'] as const;
export type Step = (typeof STEPS)[number];

interface Props {
  uuid: string; step: Step; user: User;
  onStep: (s: Step) => void; onClose: () => void;
  setTitle: (t: string) => void; setStatus: (s: string) => void; setDoneSteps: (s: Step[]) => void;
}

const AUTO_DIAG = ['CPU', 'RAM', 'SSD', 'CHARGING', 'WIFI'];
const MANUAL_UI = ['KEYBOARD', 'TOUCHPAD', 'DISPLAY', 'TOUCHSCREEN', 'CAMERA', 'SPEAKER', 'FINGERPRINT', 'USB_PORTS', 'DISPLAY_OUT', 'BRIGHTNESS', 'LID', 'FN_KEYS', 'MIC'];
export const sessionNo = (id: number | string, started: string) => (Number(id) ? `QC-${started.slice(0, 4)}-${String(id).padStart(5, '0')}` : 'QC-(offline)');

/** One QC session, shown as the five steps of the spec (8.4 – 8.8). */
export function SessionView({ uuid, step, user, onStep, onClose, setTitle, setStatus, setDoneSteps }: Props) {
  const [data, setData] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [queuedMsg, setQueuedMsg] = useState<string | null>(null);
  const [report, setReport] = useState<HardwareReport | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [scanning, setScanning] = useState(false);
  const [autoDiag, setAutoDiag] = useState(false);
  const autoScanned = useRef(false);

  const load = useCallback(async () => {
    const r = await qc.getSession(uuid);
    if (r.ok) {
      setData(r.data); setError(null);
      const raw = (r.data.hardware as { raw_json?: unknown } | null)?.raw_json;
      if (raw && typeof raw === 'object') setReport(raw as HardwareReport);
    } else setError(r.error);
  }, [uuid]);
  useEffect(() => { void load(); }, [load]);

  // When the offline queue has synced, drop the banner and show the server's copy.
  useEffect(() => qc.onQueueChange((s) => {
    if (s.online && s.pending === 0) setQueuedMsg((m) => { if (m) void load(); return null; });
  }), [load]);

  const byCode = useMemo(() => new Map((data?.results ?? []).map((r) => [r.parameter, r])), [data]);
  const asset = data?.session.asset_code ?? '';

  useEffect(() => {
    if (!data) return;
    setTitle(`${asset || 'Asset'} · ${step === 'Asset' ? `Session ${sessionNo(data.session.id, data.session.started_at)}` : step}`);
  }, [data, step, asset, setTitle]);

  // Sidebar ticks: a step is done when all of its tests have a result.
  useEffect(() => {
    if (!data) return;
    const st = (c: string) => byCode.get(c)?.status ?? 'PENDING';
    const has = (c: string) => data.plan.some((p) => p.code === c);
    const done: Step[] = ['Asset'];
    if (report) done.push('Hardware');
    if (data.plan.filter((p) => AUTO_DIAG.includes(p.code) || p.code === 'GPU').every((p) => st(p.code) !== 'PENDING')) done.push('Diagnostics');
    if (data.plan.filter((p) => p.test_level === 'MANUAL' || MANUAL_UI.includes(p.code)).every((p) => st(p.code) !== 'PENDING')) done.push('Manual tests');
    if (data.session.submitted_at) done.push('Summary');
    void has;
    setDoneSteps(done);
  }, [data, byCode, report, setDoneSteps]);

  /** Apply a result locally (offline) so the screen is right before the ERP has it. */
  const applyLocal = useCallback((code: string, input: ResultInput) => {
    setData((d) => d && ({
      ...d,
      results: [...d.results.filter((x) => x.parameter !== code), {
        parameter: code, status: input.status, detected_value: input.detected_value ?? null, expected_value: input.expected_value ?? null,
        result_json: input.result ?? null, remarks: input.remarks ?? null, is_override: false, tested_at: '', updated_at: '',
      }],
    }));
  }, []);

  const save = useCallback(async (code: string, input: ResultInput) => {
    const r = await qc.saveResult(uuid, code, input);
    if (!r.ok) { setError(r.error); return; }
    setError(null);
    if (r.data.queued) { setQueuedMsg('ERP is offline: results are saved on this PC and will sync automatically.'); applyLocal(code, input); }
    else await load();
  }, [uuid, load, applyLocal]);

  const applyEvaluations = useCallback((evals: Evaluation[], saved?: string[]) => {
    for (const e of evals) if (!saved || saved.includes(e.code)) applyLocal(e.code, { status: e.status, detected_value: e.detected_value, expected_value: e.expected_value ?? undefined, result: { source: 'auto', note: e.note ?? null } });
  }, [applyLocal]);

  const scan = useCallback(async () => {
    setScanning(true); setError(null);
    const t0 = performance.now();
    const r = await qc.runHardwareScan(uuid);
    setScanning(false);
    if (!r.ok) { setError(r.error); return; }
    setReport(r.data.report);
    setNotes((n) => ({ ...n, ...Object.fromEntries(r.data.evaluations.filter((e) => e.note).map((e) => [e.code, e.note!])) }));
    setStatus(`Detection completed in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    if (r.data.queued) { setQueuedMsg('ERP is offline: results are saved on this PC and will sync automatically.'); applyEvaluations(r.data.evaluations, r.data.saved); }
    else await load();
  }, [uuid, load, setStatus, applyEvaluations]);

  // First open of a session without a hardware snapshot: scan automatically.
  useEffect(() => {
    if (!data || autoScanned.current) return;
    autoScanned.current = true;
    if (!data.hardware && !data.session.submitted_at) void scan();
  }, [data, scan]);

  if (error && !data) return <div><div className="alert error">{error}</div><button className="btn" onClick={onClose}>Back</button></div>;
  if (!data) return <p className="muted">Loading session…</p>;

  const submitted = !!data.session.submitted_at;
  const common = { data, byCode, save, submitted };

  return (
    <div>
      {queuedMsg && <div className="alert warn">{queuedMsg}</div>}
      {error && <div className="alert error">{error}</div>}
      {submitted && step !== 'Summary' && <div className="alert info">This session has been submitted. Results can only be changed by a supervisor.</div>}

      {step === 'Asset' && <AssetStep data={data} report={report} onNext={() => onStep('Hardware')} />}
      {step === 'Hardware' && (
        <HardwareStep {...common} report={report} scanning={scanning} notes={notes} onScan={() => void scan()}
          onNext={() => { setAutoDiag(true); onStep('Diagnostics'); }} />
      )}
      {step === 'Diagnostics' && (
        <DiagnosticsStep {...common} uuid={uuid} report={report} autoStart={autoDiag} onStarted={() => setAutoDiag(false)}
          onDone={(evals, queued) => { if (queued) { setQueuedMsg('ERP is offline: results are saved on this PC and will sync automatically.'); applyEvaluations(evals); } else void load(); }}
          setStatus={setStatus} onNext={() => onStep('Manual tests')} />
      )}
      {step === 'Manual tests' && <ManualStep {...common} uuid={uuid} reload={load} onNext={() => onStep('Summary')} />}
      {step === 'Summary' && <SummaryStep {...common} uuid={uuid} user={user} reload={load} report={report} onQueued={setQueuedMsg} onClose={onClose} />}
    </div>
  );
}

type Common = { data: SessionDetail; byCode: Map<string, ResultRow>; save: (code: string, input: ResultInput) => Promise<void>; submitted: boolean };

// ------------------------------------------------------------------ 1. Asset

function AssetStep({ data, report, onNext }: { data: SessionDetail; report: HardwareReport | null; onNext: () => void }) {
  const s = data.session;
  return (
    <>
      <div className="page-head"><h2>Asset</h2><button className="btn primary" onClick={onNext}>Hardware ▸</button></div>
      <div className="identified">
        <div>
          <div className="k">QC SESSION {sessionNo(s.id, s.started_at)}</div>
          <div className="code">{s.asset_code ?? '—'}</div>
          <div>{[report?.system?.manufacturer, report?.system?.model].filter(Boolean).join(' · ') || '—'} · {s.category[0] + s.category.slice(1).toLowerCase()}</div>
        </div>
        <StatusTag status={s.status} />
      </div>
      <section className="card">
        <dl className="kv">
          <dt>QC type</dt><dd>{s.qc_type.replace('_', ' ').toLowerCase()}</dd>
          <dt>Technician</dt><dd>{s.technician ?? '—'}</dd>
          <dt>Started</dt><dd>{s.started_at}</dd>
          <dt>Serial (this machine)</dt><dd className="mono">{report?.system?.serial ?? '—'}</dd>
          <dt>Serial (ERP)</dt><dd className="mono">{s.device_serial_no ?? '—'}</dd>
          <dt>Tests in this QC</dt><dd>{data.plan.length} ({data.plan.filter((p) => p.is_mandatory).length} mandatory, {data.plan.filter((p) => p.is_critical).length} critical)</dd>
        </dl>
      </section>
    </>
  );
}

// ------------------------------------------------------------------ 2. Hardware (8.4)

const HW_ROWS: { label: string; codes: string[] }[] = [
  { label: 'CPU', codes: ['CPU'] }, { label: 'RAM', codes: ['RAM'] }, { label: 'Storage', codes: ['SSD'] }, { label: 'Battery', codes: ['BATTERY'] },
  { label: 'GPU', codes: ['GPU'] }, { label: 'Wi-Fi / BT / LAN', codes: ['WIFI', 'BLUETOOTH', 'LAN'] }, { label: 'Drivers', codes: ['DRIVERS'] }, { label: 'Windows', codes: ['OS'] },
  { label: 'Touch screen / fingerprint', codes: ['TOUCHSCREEN', 'FINGERPRINT'] },
];

function matchOf(rows: (ResultRow | undefined)[]): 'ok' | 'bad' | 'none' {
  const st = rows.filter(Boolean).map((r) => r!.status);
  if (st.length === 0) return 'none';
  if (st.includes('FAIL')) return 'bad';
  if (st.every((x) => x === 'PASS' || x === 'NA')) return 'ok';
  return 'none';
}

function HardwareStep({ data, byCode, report, scanning, notes, submitted, onScan, onNext }: Common & {
  report: HardwareReport | null; scanning: boolean; notes: Record<string, string>; onScan: () => void; onNext: () => void;
}) {
  const inPlan = new Set(data.plan.map((p) => p.code));
  const exp = (code: string) => byCode.get(code)?.expected_value ?? '';
  return (
    <>
      <div className="page-head">
        <h2>Detected hardware</h2>
        <div className="row">
          {!submitted && <button className="btn outline" disabled={scanning} onClick={onScan}>{scanning ? 'Detecting…' : 'Re-detect'}</button>}
          <button className="btn primary" disabled={scanning || !report} onClick={onNext}>Start Diagnostics ▸</button>
        </div>
      </div>
      {scanning && <div className="card"><div className="muted">Reading hardware… this can take up to a minute.</div><div className="bar" style={{ marginTop: 8 }}><div style={{ width: '70%' }} /></div></div>}
      {report && (
        <>
          <div className="grid-3" style={{ marginBottom: 14 }}>
            <div className="stat"><div className="k">Manufacturer / model</div><div className="v">{[report.system?.manufacturer, report.system?.model].filter(Boolean).join(' ') || '—'}</div></div>
            <div className="stat"><div className="k">Serial number</div><div className="v mono">{report.system?.serial ?? '—'}</div></div>
            <div className="stat"><div className="k">OS</div><div className="v">{report.os?.caption?.replace('Microsoft ', '') ?? '—'} {report.os?.display_version ?? ''}</div></div>
          </div>
          <section className="card flush">
            <table className="t">
              <thead><tr><th>Component</th><th>Detected</th><th>Expected (ERP)</th><th className="c">Match</th></tr></thead>
              <tbody>
                {HW_ROWS.filter((r) => r.codes.some((c) => inPlan.has(c))).map((row) => {
                  const rs = row.codes.filter((c) => inPlan.has(c)).map((c) => byCode.get(c));
                  const detected = row.codes.filter((c) => inPlan.has(c)).map((c) => byCode.get(c)?.detected_value).filter(Boolean).join(' · ');
                  const expected = row.codes.length === 1 ? exp(row.codes[0]) : rs.some((r) => r) ? 'Required' : '';
                  const m = matchOf(rs);
                  const note = row.codes.map((c) => notes[c] ?? (byCode.get(c)?.result_json as { note?: string } | null)?.note).find((n) => n && rs.some((r) => r?.status === 'PENDING'));
                  return (
                    <tr key={row.label}>
                      <td className="strong">{row.label}</td>
                      <td>{detected || <span className="muted">—</span>}{note && <div className="muted small">{note}</div>}</td>
                      <td>{expected || '—'}</td>
                      <td className="c"><span className={`match ${m}`}>{m === 'ok' ? '✔' : m === 'bad' ? '✖' : '—'}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
          <HardwarePanel report={report} />
        </>
      )}
      {!report && !scanning && <div className="card"><p className="muted">No hardware read yet.</p><button className="btn primary" onClick={onScan}>Detect hardware</button></div>}
    </>
  );
}

// ------------------------------------------------------------------ 3. Diagnostics (8.5)

type Row = { code: string; label: string; state: DiagProgress['state'] | 'from-scan'; progress: number; text: string; status?: ResultStatus };

function DiagnosticsStep({ data, byCode, uuid, report, submitted, autoStart, onStarted, onDone, setStatus, save, onNext }: Common & {
  uuid: string; report: HardwareReport | null; autoStart: boolean; onStarted: () => void;
  onDone: (e: Evaluation[], queued: boolean) => void; setStatus: (s: string) => void; onNext: () => void;
}) {
  const inPlan = new Set(data.plan.map((p) => p.code));
  const [live, setLive] = useState<Record<string, Row>>({});
  const [running, setRunning] = useState(false);
  const [gpu, setGpu] = useState<{ progress: number; text: string; running: boolean } | null>(null);

  useEffect(() => qc.onDiagProgress((p) => setLive((l) => ({ ...l, [p.code]: { ...p } }))), []);

  const runGpu = useCallback(async () => {
    if (!inPlan.has('GPU')) return;
    setGpu({ progress: 0, text: 'Rendering…', running: true });
    const minFps = Number(data.plan.find((p) => p.code === 'GPU')?.thresholds?.min_fps ?? 10);
    const r = await runGpuTest(6, minFps, (f) => setGpu({ progress: f, text: 'Rendering…', running: true }));
    const name = report?.gpu?.[0]?.name ?? r.renderer;
    // Windows device status of the graphics adapter (driver error codes) must also be OK
    const badDevice = (report?.gpu ?? []).find((g) => g.status && g.status !== 'OK');
    const checks = `drawing ${r.drawOk ? 'OK' : 'FAIL'} · memory ${r.memoryOk ? 'OK' : 'FAIL'} · ${r.fps} fps`;
    const detected = `${name} · ${checks}${badDevice ? ` · device status ${badDevice.status}` : ''}${r.error ? ` · ${r.error}` : ''}`;
    const ok = r.ok && !badDevice;
    setGpu({ progress: 1, text: detected, running: false });
    await save('GPU', { status: ok ? 'PASS' : 'FAIL', detected_value: detected.slice(0, 255),
      expected_value: `hardware driver, drawing + memory OK, >= ${minFps} fps`, result: { source: 'auto', data: { ...r, device_status: badDevice?.status ?? 'OK' } } });
  }, [inPlan, report, save]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = useCallback(async () => {
    setRunning(true); setLive({});
    const t0 = performance.now();
    const r = await qc.runDiagnostics(uuid);
    if (r.ok) onDone(r.data.evaluations, r.data.queued);
    else setLive((l) => ({ ...l, _err: { code: '_err', label: r.error, state: 'error', progress: 0, text: r.error } }));
    if (r.ok && !r.data.stopped) await runGpu();
    setRunning(false);
    setStatus(`Diagnostics finished in ${Math.round((performance.now() - t0) / 1000)} s`);
  }, [uuid, onDone, runGpu, setStatus]);

  useEffect(() => { if (autoStart && !submitted) { onStarted(); void start(); } }, [autoStart]); // eslint-disable-line react-hooks/exhaustive-deps

  const LABEL: Record<string, string> = {
    CPU: `CPU stress (${Number(data.plan.find((p) => p.code === 'CPU')?.thresholds?.stress_seconds ?? 45)} s)`,
    SSD: 'SSD SMART + read/write', WIFI: 'Wi-Fi connectivity', GPU: 'GPU rendering', RAM: 'RAM size + memory test', BATTERY: 'Battery health', CHARGING: 'Battery charging', DRIVERS: 'Drivers', LAN: 'LAN',
  };
  const order = ['CPU', 'RAM', 'SSD', 'BATTERY', 'CHARGING', 'GPU', 'WIFI', 'LAN', 'DRIVERS'].filter((c) => inPlan.has(c));
  const rows: Row[] = order.map((c) => {
    const r = byCode.get(c);
    if (c === 'GPU' && gpu) return { code: c, label: LABEL[c], state: gpu.running ? 'running' : 'done', progress: gpu.progress, text: gpu.text, status: gpu.running ? undefined : r?.status };
    if (live[c]) return { ...live[c], label: LABEL[c], status: live[c].status ?? (live[c].state === 'done' ? r?.status : undefined) };
    const fromScan = !AUTO_DIAG.includes(c) && c !== 'GPU';
    const tested = !!r && r.status !== 'PENDING';
    return { code: c, label: LABEL[c], state: fromScan ? 'from-scan' : tested ? 'done' : 'queued', progress: tested || (fromScan && r) ? 1 : 0,
      text: r?.detected_value ?? (fromScan ? 'From hardware scan' : 'Queued'), status: r?.status };
  });
  const overall = rows.length ? Math.round((rows.reduce((s, r) => s + (r.state === 'running' ? r.progress : r.state === 'queued' ? 0 : 1), 0) / rows.length) * 100) : 0;
  const pendingLeft = rows.filter((r) => (r.status ?? 'PENDING') === 'PENDING');
  const err = live._err;

  return (
    <>
      <div className="page-head">
        <h2>Automatic diagnostics</h2>
        <div className="row">
          <span className="strong" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>Overall {overall} %</span>
          {running
            ? <button className="btn danger" onClick={() => void qc.stopDiagnostics()}>Stop</button>
            : <button className="btn primary" disabled={submitted || !report} onClick={() => void start()}>{Object.keys(live).length || overall === 100 ? 'Run again' : 'Start diagnostics'}</button>}
          <button className="btn" disabled={running} onClick={onNext}>Manual tests ▸</button>
        </div>
      </div>
      <div className="bar" style={{ marginBottom: 12 }}><div style={{ width: `${overall}%` }} /></div>
      {err && <div className="alert error">{err.text}</div>}
      {!report && <div className="alert warn">Detect the hardware first (step 2).</div>}
      <section className="card flush">
        <table className="t">
          <thead><tr><th style={{ width: '20%' }}>Test</th><th style={{ width: '28%' }}>Progress</th><th>Result</th><th style={{ width: 110 }}>Status</th></tr></thead>
          <tbody>
            {rows.map((r) => {
              const st = r.state === 'running' ? 'RUNNING' : r.status ?? (r.state === 'error' ? 'FAIL' : 'PENDING');
              const color = st === 'FAIL' ? 'red' : st === 'PASS' ? 'green' : '';
              return (
                <tr key={r.code}>
                  <td>{r.label}</td>
                  <td style={{ verticalAlign: 'middle' }}><div className={`bar ${color}`}><div style={{ width: `${Math.round(r.progress * 100)}%` }} /></div></td>
                  <td className="small">{r.text}</td>
                  <td>{st === 'RUNNING' ? <span className="tag tag-running">Running</span> : <StatusTag status={st} />}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <p className="muted small">Tests run one after another; each result is saved to the ERP as soon as it finishes. {pendingLeft.length > 0 && !running && 'Anything still pending can be decided by hand on the Summary step.'}</p>
    </>
  );
}

// ------------------------------------------------------------------ 4. Manual tests (8.6 / 8.7)

function ManualStep({ data, byCode, save, submitted, uuid, reload, onNext }: Common & { uuid: string; reload: () => Promise<void>; onNext: () => void }) {
  const has = (c: string) => data.plan.some((p) => p.code === c);
  const checklist = data.plan.filter((p) => p.test_level === 'MANUAL' && !MANUAL_UI.includes(p.code));
  return (
    <>
      <div className="page-head"><h2>Manual tests</h2><button className="btn primary" onClick={onNext}>Summary ▸</button></div>
      {has('KEYBOARD') && <KeyboardTest result={byCode.get('KEYBOARD')} save={save} disabled={submitted} />}
      <div className="grid-3">
        {has('DISPLAY') && <DisplayTest result={byCode.get('DISPLAY')} save={save} disabled={submitted} />}
        {has('CAMERA') && <CameraTest result={byCode.get('CAMERA')} save={save} disabled={submitted} />}
        {has('SPEAKER') && <SpeakerTest result={byCode.get('SPEAKER')} save={save} disabled={submitted} />}
        {has('MIC') && <MicTest result={byCode.get('MIC')} save={save} disabled={submitted} minLevel={Number(data.plan.find((p) => p.code === 'MIC')?.thresholds?.min_level_pct) || 5} />}
      </div>
      {has('TOUCHPAD') && <div style={{ marginTop: 14 }}><TouchpadTest result={byCode.get('TOUCHPAD')} save={save} disabled={submitted} /></div>}
      {(has('TOUCHSCREEN') || has('FINGERPRINT')) && (
        <div className="grid-3" style={{ marginBottom: 14 }}>
          {has('TOUCHSCREEN') && <TouchscreenTest result={byCode.get('TOUCHSCREEN')} save={save} disabled={submitted} />}
          {has('FINGERPRINT') && <FingerprintTest result={byCode.get('FINGERPRINT')} save={save} disabled={submitted} openSettings={() => void qc.openFingerprintSettings()} />}
        </div>
      )}
      {(has('BRIGHTNESS') || has('LID') || has('FN_KEYS')) && (
        <div className="grid-3" style={{ marginBottom: 14 }}>
          {has('BRIGHTNESS') && <BrightnessTest result={byCode.get('BRIGHTNESS')} save={save} disabled={submitted} />}
          {has('LID') && <LidTest result={byCode.get('LID')} save={save} disabled={submitted} />}
          {has('FN_KEYS') && <FnKeysTest result={byCode.get('FN_KEYS')} save={save} disabled={submitted} />}
        </div>
      )}
      {(has('USB_PORTS') || has('DISPLAY_OUT')) && (
        <div className="grid-3" style={{ marginBottom: 14 }}>
          {has('USB_PORTS') && <UsbPortsTest result={byCode.get('USB_PORTS')} save={save} disabled={submitted} />}
          {has('DISPLAY_OUT') && <DisplayOutTest result={byCode.get('DISPLAY_OUT')} save={save} disabled={submitted} />}
        </div>
      )}
      <Checklist items={checklist} results={byCode} save={save} disabled={submitted} />
      {checklist.length === 0 && <p className="muted small">No physical checklist items configured. An admin can add them in the ERP QC master (migration 005 adds body, hinges and ports).</p>}
      <Attachments uuid={uuid} plan={data.plan} items={data.attachments ?? []} disabled={false} onChanged={() => void reload()} />
    </>
  );
}

// ------------------------------------------------------------------ 5. Summary (8.8)

function SummaryStep({ data, byCode, save, submitted, uuid, user, reload, onQueued, onClose }: Common & {
  uuid: string; user: User; reload: () => Promise<void>; report: HardwareReport | null; onQueued: (m: string) => void; onClose: () => void;
}) {
  const s = data.session;
  const [remarks, setRemarks] = useState(s.remarks ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null);
  const [doa, setDoa] = useState(false);
  const [approveRemark, setApproveRemark] = useState('');

  // Same rules as the server (lib/rules.php); the server decides at submit.
  const st = (c: string) => byCode.get(c)?.status ?? 'PENDING';
  const pending = data.plan.filter((p) => p.is_mandatory && st(p.code) === 'PENDING');
  const failCrit = data.plan.filter((p) => p.is_critical && st(p.code) === 'FAIL');
  const failAll = data.plan.filter((p) => st(p.code) === 'FAIL');
  const final = submitted ? s.status : doa ? 'DOA' : failCrit.length ? 'FAIL' : pending.length ? 'PENDING' : 'PASS';
  const passed = data.plan.filter((p) => st(p.code) === 'PASS').length;
  const na = data.plan.filter((p) => st(p.code) === 'NA').length;
  const start = new Date(s.started_at.replace(' ', 'T'));
  const end = s.submitted_at && s.submitted_at !== 'queued' ? new Date(s.submitted_at.replace(' ', 'T')) : new Date();
  const minutes = Number.isNaN(start.getTime()) ? null : Math.max(0, Math.round((end.getTime() - start.getTime()) / 60000));
  const why = doa ? 'Device dead on arrival'
    : failCrit.length ? `${failCrit.length} critical failure${failCrit.length > 1 ? 's' : ''}: ${failCrit.map((p) => `${p.name}${byCode.get(p.code)?.detected_value ? ` (${byCode.get(p.code)!.detected_value!.split(' · ')[0]})` : ''}`).join(', ')}`
    : pending.length ? `Still pending: ${pending.map((p) => p.name).join(', ')}`
    : failAll.length ? `Non-critical: ${failAll.map((p) => p.name).join(', ')}` : 'All mandatory tests passed';

  const half = Math.ceil(data.plan.length / 2);
  const cols = [data.plan.slice(0, half), data.plan.slice(half)];
  const isSup = user.role === 'SUPERVISOR' || user.role === 'ADMIN';
  const awaitingApproval = submitted && Number(s.needs_approval) === 1 && !s.approved_at;

  const act = async (name: string, fn: () => Promise<void>) => { setBusy(name); setMsg(null); try { await fn(); } finally { setBusy(null); } };

  const submit = () => act('submit', async () => {
    const r = await qc.submitSession(uuid, { doa: doa || undefined, remarks: remarks.trim() || undefined });
    if (!r.ok) { setMsg({ kind: 'error', text: r.error }); return; }
    if (r.data.queued) { onQueued('Submitted on this PC: it reaches the ERP when the connection is back.'); setMsg({ kind: 'info', text: 'Submit queued (offline).' }); }
    else setMsg({ kind: 'ok', text: `Submitted: ${r.data.final?.status ?? ''}${r.data.needs_approval ? ' · waiting for supervisor approval' : ''}` });
    await reload();
  });
  const approve = (decision: 'APPROVE' | 'REJECT') => act(decision, async () => {
    const r = await qc.approveSession(uuid, decision, approveRemark.trim() || undefined);
    if (!r.ok) { setMsg({ kind: 'error', text: r.error }); return; }
    setMsg({ kind: 'ok', text: decision === 'APPROVE' ? 'Approved.' : 'Rejected: the session is open again for re-testing.' });
    await reload();
  });
  const pdf = () => act('pdf', async () => { const r = await qc.reportPdf(uuid); setMsg(r.ok ? { kind: 'ok', text: `Saved ${r.data.path}` } : { kind: 'error', text: r.error }); });
  const printReport = () => act('print', async () => { const r = await qc.reportPrint(uuid); if (!r.ok) setMsg({ kind: 'error', text: r.error }); });
  const label = () => act('label', async () => { const r = await qc.printLabel(uuid); if (!r.ok) setMsg({ kind: 'error', text: r.error }); });

  return (
    <>
      <div className="summary-top">
        <div className={`final-card ${final.toLowerCase()}`}>
          <div className="k">Final QC result{submitted ? '' : ' (preview)'}</div>
          <div className="v">{final}</div>
          <div>{why}</div>
        </div>
        <div style={{ display: 'grid', gap: 12 }}>
          <div className="stat"><div className="k">Passed</div><div className="v green">{passed}</div></div>
          <div className="stat"><div className="k">N/A</div><div className="v">{na}</div></div>
        </div>
        <div style={{ display: 'grid', gap: 12 }}>
          <div className="stat"><div className="k">Failed</div><div className="v red">{failAll.length}</div></div>
          <div className="stat"><div className="k">Duration</div><div className="v">{minutes === null ? '—' : `${minutes} min`}</div></div>
        </div>
      </div>

      <section className="card flush">
        <div className="grid-2" style={{ gap: 0 }}>
          {cols.map((col, i) => (
            <table key={i} className="t">
              <thead><tr><th>Parameter</th><th>Detected</th><th>Status</th></tr></thead>
              <tbody>
                {col.map((p) => {
                  const r = byCode.get(p.code);
                  return (
                    <tr key={p.code}>
                      <td>{p.name}{p.is_critical && <span className="muted small"> ★</span>}</td>
                      <td className="small">{r?.detected_value?.split(' · ').slice(0, 2).join(' · ') ?? <span className="muted">Not tested</span>}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <StatusTag status={r?.status ?? 'PENDING'} />
                        {!submitted && (r?.status ?? 'PENDING') === 'PENDING' && <Decide code={p.code} save={save} />}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ))}
        </div>
      </section>
      <p className="muted small" style={{ marginTop: -8 }}>★ critical: a FAIL here fails the whole QC.</p>

      <Attachments uuid={uuid} plan={data.plan} items={data.attachments ?? []} disabled={false} onChanged={() => void reload()} />
      <section className="card">
        <label>Technician remarks
          <textarea rows={2} value={remarks} disabled={submitted} onChange={(e) => setRemarks(e.target.value)} placeholder="e.g. Unknown device: install chipset driver and re-test." />
        </label>
        {!submitted && <label className="check-row" style={{ marginTop: 6 }}><input type="checkbox" checked={doa} onChange={(e) => setDoa(e.target.checked)} /> Device is dead on arrival (DOA): remarks required</label>}
        {s.approval_remarks && <div className="alert info">Supervisor: {s.approval_remarks}</div>}
        {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn outline" disabled={!!busy} onClick={pdf}>{busy === 'pdf' ? 'Creating…' : 'PDF report'}</button>
          <button className="btn outline" disabled={!!busy} onClick={printReport}>Print report</button>
          <button className="btn outline" disabled={!!busy} onClick={label}>Print label</button>
          <span className="spacer" />
          {!submitted && <button className="btn grey" disabled={!!busy} onClick={onClose} title="Everything is already saved; come back any time from New QC">Save draft</button>}
          {!submitted && <button className="btn primary" disabled={!!busy || (final === 'PENDING')} onClick={submit}
            title={final === 'PENDING' ? 'Finish the pending mandatory tests first' : ''}>{busy === 'submit' ? 'Submitting…' : 'Submit to ERP'}</button>}
          {isSup && awaitingApproval && (
            <>
              <input style={{ width: 220 }} placeholder="Approval remark (required to reject)" value={approveRemark} onChange={(e) => setApproveRemark(e.target.value)} />
              <button className="btn danger" disabled={!!busy || !approveRemark.trim()} onClick={() => approve('REJECT')}>Reject</button>
              <button className="btn success" disabled={!!busy} onClick={() => approve('APPROVE')}>Supervisor approve</button>
            </>
          )}
          {submitted && !awaitingApproval && <span className="muted">{s.approved_at ? `Approved by ${s.approver ?? 'supervisor'}` : s.submitted_at === 'queued' ? 'Submit waiting to sync' : 'Submitted: no approval needed'}</span>}
          {submitted && awaitingApproval && !isSup && <span className="muted">Waiting for supervisor approval</span>}
        </div>
      </section>
    </>
  );
}

/** Small Pass/Fail/N/A picker for a test that the automatic checks could not decide. */
function Decide({ code, save }: { code: string; save: (c: string, i: ResultInput) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [remark, setRemark] = useState('');
  if (!open) return <button className="link" style={{ marginLeft: 6 }} onClick={() => setOpen(true)}>decide</button>;
  const set = (status: 'PASS' | 'FAIL' | 'NA') => { void save(code, { status, detected_value: 'Decided by technician', remarks: remark.trim() || undefined }); setOpen(false); };
  return (
    <div className="row" style={{ marginTop: 4 }}>
      <input style={{ padding: '2px 6px', width: 120 }} placeholder="remark" value={remark} onChange={(e) => setRemark(e.target.value)} />
      <button className="btn sm success" onClick={() => set('PASS')}>Pass</button>
      <button className="btn sm danger" onClick={() => set('FAIL')}>Fail</button>
      <button className="btn sm" onClick={() => set('NA')}>N/A</button>
    </div>
  );
}
