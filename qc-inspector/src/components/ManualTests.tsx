import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { BrightnessResult, DisplayInfo, PlanItem, ResultInput, ResultRow, UsbEvent } from '../../shared/types';
import { qc } from '../qc';
import { StatusTag } from './StatusTag';

export type Save = (code: string, input: ResultInput) => Promise<void>;

// ------------------------------------------------------------------ 8.6 keyboard

type K = [code: string, label: string, grow?: number];
const LAYOUT: K[][] = [
  [['Escape', 'Esc'], ['F1', 'F1'], ['F2', 'F2'], ['F3', 'F3'], ['F4', 'F4'], ['F5', 'F5'], ['F6', 'F6'], ['F7', 'F7'], ['F8', 'F8'], ['F9', 'F9'], ['F10', 'F10'], ['F11', 'F11'], ['F12', 'F12'], ['Delete', 'Del']],
  [['Backquote', '`'], ['Digit1', '1'], ['Digit2', '2'], ['Digit3', '3'], ['Digit4', '4'], ['Digit5', '5'], ['Digit6', '6'], ['Digit7', '7'], ['Digit8', '8'], ['Digit9', '9'], ['Digit0', '0'], ['Minus', '-'], ['Equal', '='], ['Backspace', 'Bksp', 2]],
  [['Tab', 'Tab', 1.5], ['KeyQ', 'Q'], ['KeyW', 'W'], ['KeyE', 'E'], ['KeyR', 'R'], ['KeyT', 'T'], ['KeyY', 'Y'], ['KeyU', 'U'], ['KeyI', 'I'], ['KeyO', 'O'], ['KeyP', 'P'], ['BracketLeft', '['], ['BracketRight', ']'], ['Backslash', '\\', 1.5]],
  [['CapsLock', 'Caps', 1.8], ['KeyA', 'A'], ['KeyS', 'S'], ['KeyD', 'D'], ['KeyF', 'F'], ['KeyG', 'G'], ['KeyH', 'H'], ['KeyJ', 'J'], ['KeyK', 'K'], ['KeyL', 'L'], ['Semicolon', ';'], ['Quote', "'"], ['Enter', 'Enter', 2.2]],
  [['ShiftLeft', 'Shift', 2.4], ['KeyZ', 'Z'], ['KeyX', 'X'], ['KeyC', 'C'], ['KeyV', 'V'], ['KeyB', 'B'], ['KeyN', 'N'], ['KeyM', 'M'], ['Comma', ','], ['Period', '.'], ['Slash', '/'], ['ShiftRight', 'Shift', 2.6]],
  [['ControlLeft', 'Ctrl', 1.2], ['Fn', 'Fn'], ['MetaLeft', 'Win'], ['AltLeft', 'Alt'], ['Space', 'Space', 6], ['AltRight', 'Alt'], ['ControlRight', 'Ctrl', 1.2], ['ArrowLeft', '◀'], ['ArrowUp', '▲'], ['ArrowDown', '▼'], ['ArrowRight', '▶']],
];
// Fn never reaches Windows, so it cannot be tested from software.
const NOT_TESTABLE = new Set(['Fn']);
const ALL_KEYS = LAYOUT.flat().map((k) => k[0]).filter((c) => !NOT_TESTABLE.has(c));
// Keys many laptops do not have (no right Ctrl / right Alt, Delete or ` elsewhere, Copilot key instead of Win...).
// Not needed for PASS: pressed = green; not pressed = saved as "not on this keyboard".
const OPTIONAL = new Set(['ControlRight', 'AltRight', 'MetaLeft', 'Delete', 'Backquote']);
// Same key, other code on some keyboards
const ALIAS: Record<string, string> = { NumpadEnter: 'Enter', MetaRight: 'MetaLeft', OSLeft: 'MetaLeft', OSRight: 'MetaLeft', IntlYen: 'Backslash' };
const label = (c: string) => LAYOUT.flat().find((k) => k[0] === c)?.[1] ?? c;
// Keys some laptops put on the F-row (or as extra keys). They prove the key works but are not F1-F12.
const SPECIAL_RE = /^(Audio|Media|Brightness|Launch|Browser|Mic|Lang|Zoom|Power|Sleep|WakeUp|Eject|Help|Print|Select|Open|Find|Again|Undo|Copy|Paste|Cut|Props|ContextMenu|PrintScreen|ScrollLock|Pause|Insert|Home|End|PageUp|PageDown|NumLock|Numpad|F1[3-9]|F2[0-4])/;
const prettySpecial = (k: string) => k.replace(/^Audio/, '').replace(/([a-z])([A-Z0-9])/g, '$1 $2');

export function KeyboardTest({ result, save, disabled }: { result?: ResultRow; save: Save; disabled: boolean }) {
  const [pressed, setPressed] = useState<Set<string>>(new Set());
  const [bad, setBad] = useState<Set<string>>(new Set());
  const [last, setLast] = useState<string | null>(null);
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fnLock, setFnLock] = useState(false);
  const [absent, setAbsent] = useState<Set<string>>(new Set());   // not on this keyboard
  const [special, setSpecial] = useState<Set<string>>(new Set()); // volume, brightness, media... keys seen
  const box = useRef<HTMLDivElement>(null);

  const onKey = (e: ReactKeyboardEvent) => {
    e.preventDefault(); // Tab, Space, F-keys etc. must not act on the app while testing
    const code = ALIAS[e.code] ?? e.code;
    // Fn lock on: the F-row sends volume/brightness/media keys instead of F1-F12.
    if (/^(Audio|Media|Brightness|Launch|BrowserHome|Browser)/.test(code) || /^(Audio|Media|Brightness|Launch)/.test(e.key)) setFnLock(true);
    const sp = SPECIAL_RE.test(code) ? code : SPECIAL_RE.test(e.key) ? e.key : (!code || code === 'Unidentified') && e.key && e.key !== 'Unidentified' && e.key.length > 1 ? e.key : null;
    if (sp && !ALL_KEYS.includes(sp)) setSpecial((x) => (x.has(sp) ? x : new Set(x).add(sp)));
    setLast(code);
    setPressed((p) => (p.has(code) ? p : new Set(p).add(code)));
  };
  // Right-click: normal -> faulty (red) -> not on this keyboard (grey, left out) -> normal.
  const cycle = (code: string) => {
    if (bad.has(code)) { setBad((b) => { const n = new Set(b); n.delete(code); return n; }); setAbsent((a) => new Set(a).add(code)); }
    else if (absent.has(code)) setAbsent((a) => { const n = new Set(a); n.delete(code); return n; });
    else setBad((b) => new Set(b).add(code));
  };
  const ALL = ALL_KEYS.filter((c) => !absent.has(c));
  const REQUIRED = ALL.filter((c) => !OPTIONAL.has(c));

  const done = REQUIRED.filter((c) => pressed.has(c)).length;
  const allPressed = done === REQUIRED.length;
  const optionalPressed = ALL.filter((c) => OPTIONAL.has(c) && pressed.has(c)).length;
  const badLabels = [...bad].map(label);

  const mark = async (status: 'PASS' | 'FAIL') => {
    setBusy(true);
    const missing = REQUIRED.filter((c) => !pressed.has(c)).map(label);
    // optional keys never pressed: this laptop does not have them
    const notOnKb = [...absent, ...ALL.filter((c) => OPTIONAL.has(c) && !pressed.has(c) && !bad.has(c))];
    const notOnLabels = notOnKb.map(label);
    await save('KEYBOARD', {
      status,
      detected_value: (status === 'PASS' ? `${done}/${REQUIRED.length} keys` : `${done}/${REQUIRED.length} keys${badLabels.length ? ` · faulty: ${badLabels.join(' ')}` : ''}${missing.length ? ` · not pressed: ${missing.slice(0, 12).join(' ')}` : ''}`)
        + (optionalPressed ? ` + ${optionalPressed} extra` : '') + (notOnLabels.length ? ` · not on this keyboard: ${notOnLabels.join(' ')}` : '') + (special.size ? ` · special keys: ${special.size}` : ''),
      expected_value: 'All main keys',
      result: { pressed: [...pressed], faulty: [...bad], not_on_keyboard: notOnKb, special_keys: [...special], not_testable: [...NOT_TESTABLE], optional: [...OPTIONAL] },
      remarks: badLabels.length ? `Faulty keys: ${badLabels.join(', ')}` : undefined,
    });
    setBusy(false);
  };

  return (
    <section className="card">
      <div className="row between">
        <h3 style={{ margin: 0 }}>Keyboard: press every key {result && <StatusTag status={result.status} />}</h3>
        <span className="strong">{done} / {REQUIRED.length} keys{optionalPressed ? ` + ${optionalPressed} extra` : ''}</span>
      </div>
      <div ref={box} tabIndex={0} className="kb" onKeyDown={onKey} onFocus={() => setActive(true)} onBlur={() => setActive(false)}
        style={{ outline: 'none', marginTop: 10, padding: 8, borderRadius: 8, background: active ? '#f7faff' : '#f8fafc', border: active ? '2px solid #1f6fe5' : '2px dashed #cfd8e3' }}
        onClick={() => box.current?.focus()}>
        {LAYOUT.map((row, i) => (
          <div key={i} className="krow">
            {row.map(([code, label, grow]) => (
              <div key={code} title={NOT_TESTABLE.has(code) ? 'Cannot be read by Windows: check by hand' : OPTIONAL.has(code) ? 'Optional: many laptops do not have this key. Press it if this laptop has it.' : /^F\d+$/.test(code) ? 'Click to confirm (special function works) · right-click: faulty / not on this keyboard' : 'Right-click: faulty, then not on this keyboard'}
                onClick={() => { if (/^F\d+$/.test(code) && !NOT_TESTABLE.has(code)) setPressed((p) => new Set(p).add(code)); }}
                onContextMenu={(e) => { e.preventDefault(); if (!NOT_TESTABLE.has(code)) cycle(code); }}
                className={`key ${NOT_TESTABLE.has(code) || absent.has(code) ? 'na' : bad.has(code) ? 'bad' : pressed.has(code) ? 'on' : OPTIONAL.has(code) ? 'opt' : ''} ${last === code ? 'last' : ''}`}
                style={{ flex: grow ?? 1 }}>{label}</div>
            ))}
          </div>
        ))}
        {/* Always rendered (only hidden) so the buttons below never move while the box loses focus. */}
        <div className="muted small" style={{ textAlign: 'center', visibility: active ? 'hidden' : 'visible' }}>Click here, then press every key. Dashed keys are optional (many laptops do not have them). Right-click a key once: faulty; twice: not on this keyboard.</div>
      </div>
      <div className="small muted" style={{ marginTop: 6 }}>
        <b>F1–F12 with special functions</b> (volume, brightness, mute, airplane mode…): press the key. If its function works on screen, <b>click that F-key</b> above to confirm it.
        {special.size > 0 && <> · Special keys detected: <b>{[...special].map(prettySpecial).join(', ')}</b></>}
      </div>
      {fnLock && (
        <div className="small" style={{ marginTop: 8, padding: '8px 10px', borderRadius: 6, background: '#fff4e0', color: '#7a4b00' }}>
          <b>Fn lock is on:</b> F1–F12 are sending volume/brightness instead. Hold <b>Fn</b> while pressing each F-key,
          or turn Fn lock off (HP / Dell: <b>Fn + Esc</b>; Lenovo: <b>Fn + Esc</b> or Fn Lock key). If a function works (volume changes,
          brightness changes), you may click that F-key above to confirm it.
        </div>
      )}
      <div className="row" style={{ marginTop: 10 }}>
        <span className="legend"><span className="sw" style={{ background: '#c9f0d6', color: '#0b5d32' }}>green</span> pressed</span>
        <span className="legend"><span className="sw" style={{ background: '#eef1f5' }}>white</span> not yet</span>
        <span className="legend"><span className="sw" style={{ background: '#fce8e6', color: '#b3261e' }}>red</span> faulty</span>
        <span className="legend"><span className="sw" style={{ background: '#fff', border: '1px dashed #9aa6b6', color: '#5f6b7a' }}>dashed</span> optional (press if this laptop has it)</span>
        <span className="legend"><span className="sw" style={{ background: '#f1f4f8', color: '#9aa6b6' }}>grey</span> not on this keyboard</span>
        <span className="spacer" />
        <button className="btn" disabled={disabled} onClick={() => { setPressed(new Set()); setBad(new Set()); setAbsent(new Set()); setSpecial(new Set()); setLast(null); }}>Reset</button>
        <button className="btn danger" disabled={disabled || busy} onClick={() => void mark('FAIL')}>Mark FAIL</button>
        <button className="btn success" disabled={disabled || busy || !allPressed || bad.size > 0} onClick={() => void mark('PASS')}
          title={allPressed ? '' : 'PASS is enabled when every main key has been pressed (dashed keys are optional)'}>Mark PASS</button>
      </div>
    </section>
  );
}

/** Fail button that asks for a short remark inline (window.prompt does not exist in Electron). */
function FailWithRemark({ disabled, placeholder, label = 'Fail', onFail }: { disabled: boolean; placeholder: string; label?: string; onFail: (remark: string) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  if (!open) return <button className="btn sm danger" disabled={disabled} onClick={() => setOpen(true)}>{label}</button>;
  return (
    <span className="row" style={{ flex: 1 }}>
      <input autoFocus value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} style={{ padding: '3px 6px' }}
        onKeyDown={(e) => { if (e.key === 'Enter' && text.trim()) { onFail(text.trim()); setOpen(false); } }} />
      <button className="btn sm danger" disabled={!text.trim()} onClick={() => { onFail(text.trim()); setOpen(false); }}>Save</button>
    </span>
  );
}

// ------------------------------------------------------------------ 8.7 display

const COLORS = ['#ffffff', '#000000', '#ff0000', '#00ff00', '#0000ff', '#808080'];

export function DisplayTest({ result, save, disabled }: { result?: ResultRow; save: Save; disabled: boolean }) {
  const [idx, setIdx] = useState<number | null>(null);
  const [seen, setSeen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const startFs = async () => {
    setIdx(0);
    setTimeout(() => { void ref.current?.requestFullscreen?.().catch(() => undefined); }, 0);
  };
  const stop = () => { setIdx(null); setSeen(true); if (document.fullscreenElement) void document.exitFullscreen(); };
  const next = () => setIdx((i) => { if (i === null) return null; if (i + 1 >= COLORS.length) { stop(); return null; } return i + 1; });

  useEffect(() => {
    if (idx === null) return;
    const k = (e: KeyboardEvent) => { e.preventDefault(); if (e.key === 'Escape') stop(); else next(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [idx]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="card" style={{ marginBottom: 0 }}>
      <h3>Display {result && <StatusTag status={result.status} />}</h3>
      <div className="muted small">Full-screen colours; look for dead pixels, lines, bleeding</div>
      <div className="swatches">{COLORS.slice(0, 5).map((c) => <span key={c} style={{ background: c }} />)}</div>
      <button className="btn primary" disabled={disabled} onClick={() => void startFs()}>Start full screen</button>
      {(seen || result) && (
        <div className="decide">
          <FailWithRemark disabled={disabled} placeholder="Dead pixels, lines, bleeding…" onFail={(r) => void save('DISPLAY', { status: 'FAIL', detected_value: `Defects: ${r}`.slice(0, 255), remarks: r })} />
          <button className="btn sm success" disabled={disabled} onClick={() => void save('DISPLAY', { status: 'PASS', detected_value: 'No defects', expected_value: 'No defects' })}>Pass</button>
        </div>
      )}
      {idx !== null && (
        <div ref={ref} className="fullscreen-test" style={{ background: COLORS[idx] }} onClick={next}>
          <span className="hint">{idx + 1}/{COLORS.length} · click or press a key for the next colour · Esc to stop</span>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ 8.7 camera

export function CameraTest({ result, save, disabled }: { result?: ResultRow; save: Save; disabled: boolean }) {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const video = useRef<HTMLVideoElement>(null);

  const start = async () => {
    setErr(null);
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      setStream(s);
      setLabel(s.getVideoTracks()[0]?.label ?? 'Camera');
    } catch (e) {
      setErr((e as Error).name === 'NotFoundError' ? 'No camera found' : `Camera error: ${(e as Error).message}`);
    }
  };
  useEffect(() => { if (video.current && stream) video.current.srcObject = stream; }, [stream]);
  useEffect(() => () => stream?.getTracks().forEach((t) => t.stop()), [stream]);
  const finish = async (status: 'PASS' | 'FAIL') => {
    await save('CAMERA', { status, detected_value: status === 'PASS' ? `${label || 'Camera'} · image OK` : err ?? `${label || 'Camera'} · bad image`, expected_value: 'Clear image' });
    stream?.getTracks().forEach((t) => t.stop());
    setStream(null);
  };

  return (
    <div className="card" style={{ marginBottom: 0 }}>
      <h3>Camera {result && <StatusTag status={result.status} />}</h3>
      <div className="muted small">Live preview from detected camera</div>
      <div className="cam" style={{ marginTop: 8 }}>
        {stream ? <video ref={video} autoPlay muted playsInline /> : <span>{err ?? '● live preview'}</span>}
      </div>
      <div className="decide">
        {!stream && <button className="btn sm primary" disabled={disabled} onClick={() => void start()}>Start preview</button>}
        <button className="btn sm danger" disabled={disabled || (!stream && !err)} onClick={() => void finish('FAIL')}>Fail</button>
        <button className="btn sm success" disabled={disabled || !stream} onClick={() => void finish('PASS')}>Pass</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 8.7 speaker

export function SpeakerTest({ result, save, disabled }: { result?: ResultRow; save: Save; disabled: boolean }) {
  const [played, setPlayed] = useState<Set<string>>(new Set());
  const ctx = useRef<AudioContext | null>(null);
  useEffect(() => () => { void ctx.current?.close(); }, []);

  const play = (side: 'Left' | 'Right' | 'Both') => {
    ctx.current ??= new AudioContext();
    const c = ctx.current;
    const osc = c.createOscillator();
    const gain = c.createGain();
    const pan = c.createStereoPanner();
    osc.frequency.value = side === 'Both' ? 523 : 440;
    pan.pan.value = side === 'Left' ? -1 : side === 'Right' ? 1 : 0;
    gain.gain.setValueAtTime(0.0001, c.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.5, c.currentTime + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 1.2);
    osc.connect(gain).connect(pan).connect(c.destination);
    osc.start(); osc.stop(c.currentTime + 1.25);
    setPlayed((p) => new Set(p).add(side));
  };

  return (
    <div className="card" style={{ marginBottom: 0 }}>
      <h3>Speaker {result && <StatusTag status={result.status} />}</h3>
      <div className="muted small">Play tones and confirm</div>
      <div className="row wrap" style={{ margin: '8px 0' }}>
        {(['Left', 'Right', 'Both'] as const).map((s) => <button key={s} className="btn sm outline" disabled={disabled} onClick={() => play(s)}>▶ {s}</button>)}
      </div>
      <div className="small">Heard both channels clearly?</div>
      <div className="decide">
        <FailWithRemark label="No" disabled={disabled || played.size === 0} placeholder="Which side / what problem?" onFail={(r) => void save('SPEAKER', { status: 'FAIL', detected_value: `Sound problem: ${r}`.slice(0, 255), remarks: r })} />
        <button className="btn sm success" disabled={disabled || !(played.has('Left') && played.has('Right'))} onClick={() => void save('SPEAKER', { status: 'PASS', detected_value: 'L+R OK', expected_value: 'Left and right clear' })}>Yes</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 8.7 physical checklist

export function Checklist({ items, results, save, disabled }: { items: PlanItem[]; results: Map<string, ResultRow>; save: Save; disabled: boolean }) {
  const [remarks, setRemarks] = useState<Record<string, string>>({});
  if (items.length === 0) return null;
  const set = (p: PlanItem, status: 'PASS' | 'FAIL' | 'NA') =>
    save(p.code, { status, detected_value: status === 'PASS' ? 'OK' : status === 'NA' ? 'Not applicable' : 'Problem found', remarks: (remarks[p.code] ?? results.get(p.code)?.remarks ?? '') || undefined });
  return (
    <section className="card flush" style={{ marginTop: 14 }}>
      <div style={{ padding: '12px 16px 4px' }}><h3>Physical checklist</h3></div>
      <table className="t">
        <thead><tr><th>Check</th><th>Status</th><th>Remark</th><th /></tr></thead>
        <tbody>
          {items.map((p) => {
            const r = results.get(p.code);
            return (
              <tr key={p.code}>
                <td>{p.name}{p.is_mandatory ? '' : <span className="muted small"> (optional)</span>}</td>
                <td><StatusTag status={r?.status ?? 'PENDING'} /></td>
                <td style={{ width: '38%' }}>
                  <input value={remarks[p.code] ?? r?.remarks ?? ''} placeholder="e.g. minor scratches on lid" disabled={disabled}
                    onChange={(e) => setRemarks((m) => ({ ...m, [p.code]: e.target.value }))}
                    onBlur={() => { if (r && r.status !== 'PENDING' && (remarks[p.code] ?? '') !== (r.remarks ?? '')) void set(p, r.status as 'PASS' | 'FAIL' | 'NA'); }} />
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button className="btn sm success" disabled={disabled} onClick={() => void set(p, 'PASS')}>Pass</button>{' '}
                  <button className="btn sm danger" disabled={disabled} onClick={() => void set(p, 'FAIL')}>Fail</button>{' '}
                  <button className="btn sm" disabled={disabled} onClick={() => void set(p, 'NA')}>N/A</button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

// ------------------------------------------------------------------ touchpad

const TP_COLS = 8, TP_ROWS = 4;

/** Move over the whole test area with the touchpad, click left and right, scroll with two fingers. */
export function TouchpadTest({ result, save, disabled }: { result?: ResultRow; save: Save; disabled: boolean }) {
  const [cells, setCells] = useState<Set<number>>(new Set());
  const [left, setLeft] = useState(false);
  const [right, setRight] = useState(false);
  const [scroll, setScroll] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  // Two-finger scroll inside the box must not scroll the page (the box would slide away under the finger).
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const h = (e: WheelEvent) => { e.preventDefault(); setScroll(true); };
    el.addEventListener('wheel', h, { passive: false });
    return () => el.removeEventListener('wheel', h);
  }, []);

  const mark = (e: ReactPointerEvent) => {
    if (e.pointerType !== 'mouse' || !area.current) return; // a touch screen finger must not count here
    const b = area.current.getBoundingClientRect();
    const c = Math.min(TP_COLS - 1, Math.floor(((e.clientX - b.left) / b.width) * TP_COLS));
    const r = Math.min(TP_ROWS - 1, Math.floor(((e.clientY - b.top) / b.height) * TP_ROWS));
    const i = r * TP_COLS + c;
    setCells((s) => (s.has(i) ? s : new Set(s).add(i)));
  };
  const total = TP_COLS * TP_ROWS;
  const allDone = cells.size === total && left && right && scroll;
  const reset = () => { setCells(new Set()); setLeft(false); setRight(false); setScroll(false); };
  const Chk = ({ ok, label }: { ok: boolean; label: string }) => <span className={`tag ${ok ? 'tag-pass' : 'tag-pending'}`} style={{ marginRight: 6 }}>{ok ? '✔' : '○'} {label}</span>;

  return (
    <section className="card">
      <div className="row between">
        <h3 style={{ margin: 0 }}>Touchpad {result && <StatusTag status={result.status} />}</h3>
        <span className="strong">{cells.size} / {total} areas</span>
      </div>
      <div className="muted small" style={{ margin: '6px 0' }}>Using the touchpad (not a mouse): move the pointer over every box, left-click, right-click and scroll with two fingers inside the box.</div>
      <div ref={area} onPointerMove={mark} onPointerDown={mark}
        onMouseDown={(e) => { if (e.button === 0) setLeft(true); if (e.button === 2) setRight(true); }}
        onContextMenu={(e) => { e.preventDefault(); setRight(true); }}
        style={{ display: 'grid', gridTemplateColumns: `repeat(${TP_COLS}, 1fr)`, gap: 3, height: 170, padding: 4, borderRadius: 8, border: '2px dashed #cfd8e3', userSelect: 'none', cursor: 'crosshair', overflow: 'hidden' }}>
        {Array.from({ length: total }, (_, i) => <div key={i} style={{ borderRadius: 4, background: cells.has(i) ? '#c9f0d6' : '#eef1f5' }} />)}
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <Chk ok={cells.size === total} label="whole pad" /><Chk ok={left} label="left click" /><Chk ok={right} label="right click" /><Chk ok={scroll} label="2-finger scroll" />
        <span className="spacer" />
        <button className="btn sm" disabled={disabled} onClick={reset}>Reset</button>
        <FailWithRemark disabled={disabled} placeholder="Dead area, button not clicking, no scroll…"
          onFail={(r) => void save('TOUCHPAD', { status: 'FAIL', detected_value: `${cells.size}/${total} areas · L ${left ? 'ok' : 'no'} · R ${right ? 'ok' : 'no'} · scroll ${scroll ? 'ok' : 'no'} · ${r}`.slice(0, 255), remarks: r, result: { cells: cells.size, left, right, scroll } })} />
        <button className="btn sm success" disabled={disabled || !allDone} title={allDone ? '' : 'Finish every check first'}
          onClick={() => void save('TOUCHPAD', { status: 'PASS', detected_value: 'Pointer, left/right click and scroll OK', expected_value: 'All working', result: { cells: total, left, right, scroll } })}>Pass</button>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ touch screen

const TS_COLS = 8, TS_ROWS = 5;

/** Full screen grid: every box must be touched with a finger (mouse clicks do not count). */
export function TouchscreenTest({ result, save, disabled }: { result?: ResultRow; save: Save; disabled: boolean }) {
  const [on, setOn] = useState(false);
  const [cells, setCells] = useState<Set<number>>(new Set());
  const [tested, setTested] = useState(false);
  const [forced, setForced] = useState(false); // run anyway although Windows found no touch screen
  const ref = useRef<HTMLDivElement>(null);
  const total = TS_COLS * TS_ROWS;
  const notPresent = result?.status === 'NA' && !forced;

  const start = () => { setCells(new Set()); setOn(true); setTimeout(() => { void ref.current?.requestFullscreen?.().catch(() => undefined); }, 0); };
  const stop = () => { setOn(false); setTested(true); if (document.fullscreenElement) void document.exitFullscreen(); };
  const touch = (e: ReactPointerEvent) => {
    if (e.pointerType !== 'touch') return;
    const c = Math.min(TS_COLS - 1, Math.floor((e.clientX / window.innerWidth) * TS_COLS));
    const r = Math.min(TS_ROWS - 1, Math.floor((e.clientY / window.innerHeight) * TS_ROWS));
    const i = r * TS_COLS + c;
    setCells((s) => (s.has(i) ? s : new Set(s).add(i)));
  };
  useEffect(() => {
    if (!on) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') stop(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (on && cells.size === total) stop(); }, [cells, on, total]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="card" style={{ marginBottom: 0 }}>
      <h3>Touch screen {result && <StatusTag status={result.status} />}</h3>
      {notPresent ? (
        <>
          <div className="muted small">{result?.detected_value ?? 'No touch screen detected'}. Nothing to test.</div>
          <button className="link small" disabled={disabled} onClick={() => setForced(true)}>This model has a touch screen: test it</button>
        </>
      ) : (
        <>
          <div className="muted small">Touch every box with a finger. Mouse clicks do not count.</div>
          {result?.detected_value && result.status === 'PENDING' && <div className="small" style={{ marginTop: 4 }}>{result.detected_value}</div>}
          <button className="btn primary" style={{ marginTop: 8 }} disabled={disabled} onClick={start}>Start touch test</button>
          {(tested || (result && result.status !== 'PENDING')) && (
            <>
              <div className="small" style={{ marginTop: 6 }}>{cells.size} / {total} areas touched</div>
              <div className="decide">
                <FailWithRemark disabled={disabled} placeholder="Dead area, ghost touches…"
                  onFail={(r) => void save('TOUCHSCREEN', { status: 'FAIL', detected_value: `${cells.size}/${total} areas · ${r}`.slice(0, 255), remarks: r })} />
                <button className="btn sm success" disabled={disabled || cells.size < total}
                  onClick={() => void save('TOUCHSCREEN', { status: 'PASS', detected_value: `All ${total} areas respond`, expected_value: 'Whole screen responds' })}>Pass</button>
              </div>
            </>
          )}
        </>
      )}
      {on && (
        <div ref={ref} className="fullscreen-test" style={{ background: '#fff', display: 'grid', gridTemplateColumns: `repeat(${TS_COLS}, 1fr)`, gridTemplateRows: `repeat(${TS_ROWS}, 1fr)`, touchAction: 'none' }}
          onPointerDown={touch} onPointerMove={touch}>
          {Array.from({ length: total }, (_, i) => <div key={i} style={{ border: '1px solid #cfd8e3', background: cells.has(i) ? '#7bd89a' : 'transparent' }} />)}
          <span className="hint">{cells.size}/{total} · touch every box · Esc or the Done button to stop</span>
          <button className="btn" style={{ position: 'fixed', top: 12, right: 12 }} onClick={stop}>Done</button>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ fingerprint

/** Windows does not let other apps read a finger, so: open Windows Hello set-up, scan, technician confirms. */
export function FingerprintTest({ result, save, disabled, openSettings }: { result?: ResultRow; save: Save; disabled: boolean; openSettings: () => void }) {
  const [opened, setOpened] = useState(false);
  const [forced, setForced] = useState(false);
  const [checking, setChecking] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const notPresent = result?.status === 'NA' && !forced;
  const reader = result?.detected_value && result.status === 'PENDING' ? result.detected_value : 'Fingerprint reader';

  // Quick check: a small window asks for a touch; Windows reports it (no Windows Hello set-up needed).
  const quick = async () => {
    setChecking(true); setMsg(null);
    const r = await qc.fingerprintCheck();
    setChecking(false);
    if (!r.ok) { setMsg(r.error); return; }
    const d = r.data;
    if (d.ok) {
      setMsg('Finger detected by the reader ✔');
      void save('FINGERPRINT', { status: 'PASS', detected_value: `${reader} · finger detected (quick check)`.slice(0, 255), expected_value: 'Reader detects a finger', result: { source: 'auto', check: d } });
      return;
    }
    setMsg(d.outcome === 'timeout' ? 'No touch detected in 25 seconds. Try again, or use the Windows set-up below.'
      : d.outcome === 'closed' ? 'The check window was closed. Try again.'
      : d.outcome === 'open' ? `Windows could not open the fingerprint reader (code ${d.code}). The driver may be missing: check Drivers, or use the Windows set-up below.`
      : d.outcome === 'locate' ? `The reader reported an error (code ${d.code}). Try again, or use the Windows set-up below.`
      : `Quick check not possible here: ${d.error ?? 'unknown error'}. Use the Windows set-up below.`);
  };

  return (
    <div className="card" style={{ marginBottom: 0 }}>
      <h3>Fingerprint {result && <StatusTag status={result.status} />}</h3>
      {notPresent ? (
        <>
          <div className="muted small">{result?.detected_value ?? 'No fingerprint reader detected'}. Nothing to test.</div>
          <button className="link small" disabled={disabled} onClick={() => setForced(true)}>This model has a reader: test it</button>
        </>
      ) : (
        <>
          <div className="muted small">{reader} · Click Quick check, then touch the sensor once. No set-up needed.</div>
          <button className="btn primary" style={{ marginTop: 8 }} disabled={disabled || checking} onClick={() => void quick()}>{checking ? 'Touch the sensor now…' : 'Quick check'}</button>
          {msg && <div className="small" style={{ marginTop: 4 }}>{msg}</div>}
          <details style={{ marginTop: 8 }}>
            <summary className="small muted" style={{ cursor: 'pointer' }}>Quick check not working? Use the Windows set-up</summary>
            <div className="muted small" style={{ marginTop: 4 }}>Windows Hello opens: touch the reader a few times. If Windows accepts the finger, it works. Remove the finger afterwards.</div>
            <button className="btn" style={{ marginTop: 6 }} disabled={disabled} onClick={() => { openSettings(); setOpened(true); }}>Open fingerprint set-up</button>
          </details>
          <div className="small" style={{ marginTop: 6 }}>Finger recognised?</div>
          <div className="decide">
            <FailWithRemark label="No" disabled={disabled} placeholder="Not detected, error message…"
              onFail={(r) => void save('FINGERPRINT', { status: 'FAIL', detected_value: `Not recognised: ${r}`.slice(0, 255), remarks: r })} />
            <button className="btn sm success" disabled={disabled || !opened}
              title={opened ? '' : 'Use Quick check (passes by itself), or open the Windows set-up first'}
              onClick={() => void save('FINGERPRINT', { status: 'PASS', detected_value: 'Finger recognised (Windows set-up)', expected_value: 'Reader works' })}>Yes</button>
          </div>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ desktop: USB ports

/** Plug one USB stick into each port in turn; every plug-in is detected and counted. */
export function UsbPortsTest({ result, save, disabled }: { result?: ResultRow; save: Save; disabled: boolean }) {
  const [on, setOn] = useState(false);
  const [events, setEvents] = useState<UsbEvent[]>([]);
  const [ports, setPorts] = useState('');
  useEffect(() => {
    if (!on) return;
    void qc.watchUsb(true);
    const off = qc.onUsbEvent((e) => setEvents((x) => [...x, e]));
    return () => { off(); void qc.watchUsb(false); };
  }, [on]);
  const plugged = events.filter((e) => e.type === 'in').length;
  const want = Number(ports) || 0;
  return (
    <div className="card" style={{ marginBottom: 0 }}>
      <h3>USB ports {result && <StatusTag status={result.status} />}</h3>
      <div className="muted small">Start, then plug a USB stick into every USB port one by one (front and back). Each plug-in is counted.</div>
      <div className="row" style={{ marginTop: 8 }}>
        {!on ? <button className="btn primary" disabled={disabled} onClick={() => { setEvents([]); setOn(true); }}>Start USB test</button>
          : <button className="btn" onClick={() => setOn(false)}>Stop</button>}
        <span className="strong">{plugged} port{plugged === 1 ? '' : 's'} detected</span>
      </div>
      {on && <div className="small" style={{ marginTop: 4 }}>{events.length === 0 ? 'Waiting for a USB stick…' : events.slice(-4).map((e, i) => <div key={i}>{e.type === 'in' ? '✔ plugged in' : '○ removed'} · drive {e.drive}</div>)}</div>}
      <div className="row" style={{ marginTop: 8 }}>
        <span className="small" style={{ display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>USB ports on this PC <input aria-label="USB ports on this PC"  type="number" min={1} max={20} value={ports} onChange={(e) => setPorts(e.target.value)} style={{ width: 70 }} /></span>
      </div>
      <div className="decide">
        <FailWithRemark disabled={disabled} placeholder="Which port does not work? e.g. rear port 3"
          onFail={(r) => { setOn(false); void save('USB_PORTS', { status: 'FAIL', detected_value: `${plugged}/${want || '?'} ports work · ${r}`.slice(0, 255), remarks: r, result: { plugged, ports: want } }); }} />
        <button className="btn sm success" disabled={disabled || want < 1 || plugged < want} title={plugged < want ? 'Plug the stick into every port first' : ''}
          onClick={() => { setOn(false); void save('USB_PORTS', { status: 'PASS', detected_value: `All ${want} USB ports work`, expected_value: 'Every port detects a USB stick', result: { plugged, ports: want } }); }}>Pass</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ desktop: display outputs

/** Connect a monitor to each video port (HDMI / DisplayPort / VGA / DVI); the app lists what Windows sees. */
export function DisplayOutTest({ result, save, disabled }: { result?: ResultRow; save: Save; disabled: boolean }) {
  const [displays, setDisplays] = useState<DisplayInfo[]>([]);
  const [seen, setSeen] = useState<string[]>([]);
  const [ports, setPorts] = useState('');
  useEffect(() => {
    const add = (d: DisplayInfo[]) => { setDisplays(d); setSeen((s) => [...new Set([...s, ...d.map((x) => `${x.label} ${x.width}×${x.height}`)])]); };
    void qc.listDisplays().then((r) => r.ok && add(r.data));
    return qc.onDisplaysChanged(add);
  }, []);
  const want = Number(ports) || 0;
  return (
    <div className="card" style={{ marginBottom: 0 }}>
      <h3>Display outputs {result && <StatusTag status={result.status} />}</h3>
      <div className="muted small">Connect a monitor to each video port in turn. Every port must show a picture.</div>
      <div className="small" style={{ marginTop: 6 }}>
        <b>Connected now:</b> {displays.map((d) => `${d.label} (${d.width}×${d.height}${d.hz ? ` ${d.hz} Hz` : ''})`).join(', ') || 'none'}
        <br /><b>Seen during the test:</b> {seen.length}
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <span className="small" style={{ display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>Video ports on this PC <input aria-label="Video ports on this PC"  type="number" min={1} max={8} value={ports} onChange={(e) => setPorts(e.target.value)} style={{ width: 70 }} /></span>
      </div>
      <div className="small" style={{ marginTop: 4 }}>Picture on every port?</div>
      <div className="decide">
        <FailWithRemark label="No" disabled={disabled} placeholder="Which port has no picture? e.g. HDMI"
          onFail={(r) => void save('DISPLAY_OUT', { status: 'FAIL', detected_value: `No picture: ${r}`.slice(0, 255), remarks: r, result: { seen, ports: want } })} />
        <button className="btn sm success" disabled={disabled || want < 1 || displays.length === 0}
          onClick={() => void save('DISPLAY_OUT', { status: 'PASS', detected_value: `All ${want} video port${want === 1 ? '' : 's'} show a picture`, expected_value: 'Picture on every port', result: { seen, ports: want } })}>Yes</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ laptop: brightness

/** The app dims the built-in screen to 10 %, brightens it to 100 %, then restores it. */
export function BrightnessTest({ result, save, disabled }: { result?: ResultRow; save: Save; disabled: boolean }) {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<BrightnessResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setErr(null);
    const r = await qc.brightnessTest();
    setBusy(false);
    if (!r.ok) { setErr(r.error); return; }
    setRes(r.data);
  };
  const changed = !!res?.seen && res.seen.length === 2 && res.seen[0] < res.seen[1];
  const detail = res?.supported ? `Set 10% → read ${res.seen?.[0]}%, set 100% → read ${res.seen?.[1]}%` : '';
  return (
    <div className="card" style={{ marginBottom: 0 }}>
      <h3>Screen brightness {result && <StatusTag status={result.status} />}</h3>
      <div className="muted small">The screen goes dark, then fully bright, then back to normal (about 4 seconds). Watch the screen.</div>
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn primary" disabled={disabled || busy} onClick={() => void run()}>{busy ? 'Testing…' : 'Run brightness test'}</button>
      </div>
      {err && <div className="small" style={{ color: '#c62828', marginTop: 4 }}>{err}</div>}
      {res && !res.supported && <div className="small" style={{ marginTop: 4 }}>Windows cannot control the brightness here ({res.error ?? 'no built-in screen'}). Check with the Fn brightness keys and decide below.</div>}
      {res?.supported && <div className="small" style={{ marginTop: 4 }}>{detail}{changed ? ' ✔' : ' · level did not change'}</div>}
      <div className="small" style={{ marginTop: 6 }}>Did the screen get dark and then bright?</div>
      <div className="decide">
        <FailWithRemark label="No" disabled={disabled} placeholder="What happened? e.g. stays dark, flickers"
          onFail={(r) => void save('BRIGHTNESS', { status: 'FAIL', detected_value: `${detail || 'Brightness'} · ${r}`.slice(0, 255), remarks: r, result: { data: res } })} />
        <button className="btn sm success" disabled={disabled || (!res && !result)}
          onClick={() => void save('BRIGHTNESS', { status: 'PASS', detected_value: (detail || 'Brightness changes').slice(0, 255), expected_value: 'Dims and brightens', result: { data: res } })}>Yes</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ laptop: lid sensor

/** Close the lid → Windows sleeps (suspend); open it → it wakes (resume). Both events are detected. */
export function LidTest({ result, save, disabled }: { result?: ResultRow; save: Save; disabled: boolean }) {
  const [on, setOn] = useState(false);
  const [slept, setSlept] = useState(false);
  const [msg, setMsg] = useState('');
  const saveRef = useRef(save); saveRef.current = save;
  const sleptRef = useRef(false);
  useEffect(() => {
    if (!on) return;
    sleptRef.current = false;
    return qc.onPowerEvent((e) => {
      if (e.type === 'suspend' || e.type === 'lock-screen') { sleptRef.current = true; setSlept(true); }
      if ((e.type === 'resume' || e.type === 'unlock-screen') && sleptRef.current) {
        sleptRef.current = false;
        setOn(false);
        setMsg('Lid closed and opened: laptop slept and woke up ✔');
        void saveRef.current('LID', { status: 'PASS', detected_value: `Sleep on lid close and wake on open detected (${e.type})`, expected_value: 'Sleeps and wakes', result: { source: 'auto' } });
      }
    });
  }, [on]);
  return (
    <div className="card" style={{ marginBottom: 0 }}>
      <h3>Lid sensor {result && <StatusTag status={result.status} />}</h3>
      <div className="muted small">Click Start, close the lid fully, wait 5 seconds until the laptop sleeps, then open it. The app detects it by itself.</div>
      <div className="row" style={{ marginTop: 8 }}>
        {!on ? <button className="btn primary" disabled={disabled} onClick={() => { setSlept(false); setMsg(''); setOn(true); }}>Start lid test</button>
          : <button className="btn" onClick={() => setOn(false)}>Stop</button>}
        {on && <span className="small">{slept ? 'Lid closed… now open it' : 'Waiting: close the lid now'}</span>}
      </div>
      {msg && <div className="small" style={{ marginTop: 4 }}>{msg}</div>}
      <div className="small muted" style={{ marginTop: 6 }}>If closing the lid is set to "Do nothing" in Windows, check that the screen turns off and decide yourself.</div>
      <div className="decide">
        <FailWithRemark disabled={disabled} placeholder="What happened? e.g. screen stays on, does not wake"
          onFail={(r) => { setOn(false); void save('LID', { status: 'FAIL', detected_value: `Lid: ${r}`.slice(0, 255), remarks: r }); }} />
        <button className="btn sm success" disabled={disabled}
          onClick={() => { setOn(false); void save('LID', { status: 'PASS', detected_value: 'Checked by technician', expected_value: 'Sleeps and wakes' }); }}>Pass</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ laptop: Fn keys

const FN_ITEMS = [
  { id: 'vol_up', label: 'Volume up', key: 'AudioVolumeUp' },
  { id: 'vol_down', label: 'Volume down', key: 'AudioVolumeDown' },
  { id: 'mute', label: 'Mute', key: 'AudioVolumeMute' },
  { id: 'bri_down', label: 'Brightness down', key: '' },
  { id: 'bri_up', label: 'Brightness up', key: '' },
] as const;

/** Volume keys arrive as key presses; brightness keys are seen as a change of screen brightness. */
export function FnKeysTest({ result, save, disabled }: { result?: ResultRow; save: Save; disabled: boolean }) {
  const [done, setDone] = useState<Record<string, 'auto' | 'hand'>>({});
  const [watching, setWatching] = useState(false);
  const [note, setNote] = useState('');
  const mark = (id: string, how: 'auto' | 'hand') => setDone((d) => (d[id] ? d : { ...d, [id]: how }));
  useEffect(() => {
    const h = (e: KeyboardEvent) => { const it = FN_ITEMS.find((i) => i.key && i.key === e.key); if (it) mark(it.id, 'auto'); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  const watch = async () => {
    setWatching(true); setNote('Press brightness DOWN, then brightness UP (15 seconds)…');
    const r = await qc.brightnessWatch();
    setWatching(false);
    if (!r.ok) { setNote(r.error); return; }
    if (!r.data.supported) { setNote('Windows cannot read the brightness here: tick the brightness keys by hand.'); return; }
    const lv = r.data.levels ?? [];
    let down = false, up = false;
    for (let i = 1; i < lv.length; i++) { if (lv[i] < lv[i - 1]) down = true; if (lv[i] > lv[i - 1]) up = true; }
    if (down) mark('bri_down', 'auto');
    if (up) mark('bri_up', 'auto');
    setNote(`Brightness levels seen: ${lv.join(' → ')}%${!down || !up ? ' · press both keys and try again' : ''}`);
  };
  const all = FN_ITEMS.every((i) => done[i.id]);
  const summary = FN_ITEMS.map((i) => `${i.label}: ${done[i.id] === 'auto' ? 'detected' : done[i.id] === 'hand' ? 'confirmed' : 'not working'}`).join(', ');
  return (
    <div className="card" style={{ marginBottom: 0 }}>
      <h3>Fn keys {result && <StatusTag status={result.status} />}</h3>
      <div className="muted small">Press each key (hold Fn if needed). Volume keys are detected when pressed. For brightness, click Watch and press the keys.</div>
      <div style={{ marginTop: 8 }}>
        {FN_ITEMS.map((i) => (
          <label key={i.id} className="small" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={!!done[i.id]} disabled={disabled}
              onChange={(e) => setDone((d) => { const n = { ...d }; if (e.target.checked) n[i.id] = 'hand'; else delete n[i.id]; return n; })} />
            {i.label} {done[i.id] === 'auto' && <span className="muted">· detected ✔</span>}
          </label>
        ))}
      </div>
      <div className="row" style={{ marginTop: 6 }}>
        <button className="btn sm" disabled={disabled || watching} onClick={() => void watch()}>{watching ? 'Watching…' : 'Watch brightness keys'}</button>
      </div>
      {note && <div className="small" style={{ marginTop: 4 }}>{note}</div>}
      <div className="decide">
        <FailWithRemark disabled={disabled} placeholder="Which key does not work? e.g. mute"
          onFail={(r) => void save('FN_KEYS', { status: 'FAIL', detected_value: `${summary} · ${r}`.slice(0, 255), remarks: r, result: { keys: done } })} />
        <button className="btn sm success" disabled={disabled || !all} title={all ? '' : 'Every key must be detected or ticked'}
          onClick={() => void save('FN_KEYS', { status: 'PASS', detected_value: summary.slice(0, 255), expected_value: 'All Fn keys work', result: { keys: done } })}>Pass</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ microphone recording

/** Records 5 seconds from the microphone with a live level bar, then plays it back. */
export function MicTest({ result, save, disabled, minLevel = 5 }: { result?: ResultRow; save: Save; disabled: boolean; minLevel?: number }) {
  const SECONDS = 5;
  const [state, setState] = useState<'idle' | 'recording' | 'done'>('idle');
  const [level, setLevel] = useState(0);      // live level 0–100
  const [peak, setPeak] = useState(0);        // loudest level in the recording
  const [left, setLeft] = useState(SECONDS);
  const [url, setUrl] = useState<string | null>(null);
  const [device, setDevice] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const stopRef = useRef<() => void>(() => undefined);
  useEffect(() => () => stopRef.current(), []);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const record = async () => {
    setErr(null); setPeak(0); setLevel(0);
    if (url) { URL.revokeObjectURL(url); setUrl(null); }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (e) {
      setErr(/NotFound|DevicesNotFound/i.test(String((e as Error).name)) ? 'No microphone found on this machine.' : `Microphone not available: ${(e as Error).message}`);
      return;
    }
    setDevice(stream.getAudioTracks()[0]?.label ?? 'Microphone');
    const ctx = new AudioContext();
    const an = ctx.createAnalyser(); an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    let max = 0, raf = 0;
    const tick = () => {
      an.getFloatTimeDomainData(buf);
      let sum = 0; for (const v of buf) sum += v * v;
      const pct = Math.min(100, Math.round(Math.sqrt(sum / buf.length) * 300));
      max = Math.max(max, pct); setLevel(pct); setPeak(max);
      raf = requestAnimationFrame(tick);
    };
    tick();
    const chunks: Blob[] = [];
    const rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const started = Date.now();
    const timer = setInterval(() => setLeft(Math.max(0, SECONDS - Math.floor((Date.now() - started) / 1000))), 200);
    let finished = false;
    const finish = () => { if (finished) return; finished = true; clearInterval(timer); cancelAnimationFrame(raf); stream.getTracks().forEach((t) => t.stop()); void ctx.close(); };
    rec.onstop = () => {
      finish();
      const u = URL.createObjectURL(new Blob(chunks, { type: rec.mimeType || 'audio/webm' }));
      setUrl(u); setState('done'); setLevel(0);
      void new Audio(u).play().catch(() => undefined);
    };
    stopRef.current = () => { if (rec.state === 'recording') rec.stop(); else finish(); };
    rec.start(); setState('recording'); setLeft(SECONDS);
    setTimeout(() => { if (rec.state === 'recording') rec.stop(); }, SECONDS * 1000);
  };

  const heard = peak >= minLevel;
  const detail = `${device || 'Microphone'} · loudest ${peak}%`;
  return (
    <div className="card" style={{ marginBottom: 0 }}>
      <h3>Microphone {result && <StatusTag status={result.status} />}</h3>
      <div className="muted small">Click Record and speak normally for {SECONDS} seconds ("one, two, three…"). The recording plays back by itself.</div>
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn primary" disabled={disabled || state === 'recording'} onClick={() => void record()}>
          {state === 'recording' ? `● Recording… ${left}s` : state === 'done' ? 'Record again' : '● Record'}
        </button>
        {url && <audio src={url} controls style={{ height: 32 }} />}
      </div>
      <div style={{ marginTop: 8, height: 10, background: '#e3e8ef', borderRadius: 5, overflow: 'hidden' }} aria-label="Sound level">
        <div style={{ width: `${state === 'recording' ? level : peak}%`, height: '100%', background: heard ? '#2e9d5b' : '#e39b00', transition: 'width 80ms' }} />
      </div>
      {state !== 'idle' && <div className="small" style={{ marginTop: 4 }}>{detail}{state === 'done' && (heard ? ' · sound picked up ✔' : ' · almost no sound: speak louder or check the mic')}</div>}
      {err && <div className="small" style={{ color: '#c62828', marginTop: 4 }}>{err}</div>}
      <div className="small" style={{ marginTop: 6 }}>Heard your voice clearly in the playback?</div>
      <div className="decide">
        {err && <button className="btn sm" disabled={disabled} onClick={() => void save('MIC', { status: 'NA', detected_value: 'No microphone on this machine', remarks: err })}>N/A</button>}
        <FailWithRemark label="No" disabled={disabled} placeholder="What was wrong? e.g. no sound, noise, very low"
          onFail={(r) => void save('MIC', { status: 'FAIL', detected_value: `${state === 'done' ? detail : 'Microphone'} · ${r}`.slice(0, 255), remarks: r, result: { peak } })} />
        <button className="btn sm success" disabled={disabled || state !== 'done' || !heard} title={state !== 'done' ? 'Record first' : !heard ? 'No sound was picked up' : ''}
          onClick={() => void save('MIC', { status: 'PASS', detected_value: detail.slice(0, 255), expected_value: `Clear recording, level >= ${minLevel}%`, result: { peak, device } })}>Yes</button>
      </div>
    </div>
  );
}
