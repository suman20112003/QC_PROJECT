import { useEffect, useRef, useState } from 'react';
import type { AttachmentRow, PlanItem } from '../../shared/types';
import { qc } from '../qc';

/** Photos of damage, invoices etc. Saved to the ERP with the QC (queued when offline). */
export function Attachments({ uuid, plan, items, disabled, onChanged }: {
  uuid: string; plan: PlanItem[]; items: AttachmentRow[]; disabled: boolean; onChanged: () => void;
}) {
  const [param, setParam] = useState('');
  const [note, setNote] = useState('');
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const meta = () => ({ ...(param ? { parameter: param } : {}), ...(note.trim() ? { note: note.trim() } : {}) });
  const done = (queued: boolean, n = 1) => {
    setMsg({ kind: 'ok', text: `${n} file${n === 1 ? '' : 's'} ${queued ? 'saved on this PC; uploads when internet is back' : 'saved to the ERP'}.` });
    setNote(''); onChanged();
  };

  const addFiles = async () => {
    setBusy(true); setMsg(null);
    const r = await qc.attachFile(uuid, meta());
    setBusy(false);
    if (!r.ok) setMsg({ kind: 'error', text: r.error }); else if (r.data.count) done(r.data.queued, r.data.count);
  };
  const addPhoto = async (dataUrl: string) => {
    setCamera(false); setBusy(true); setMsg(null);
    const r = await qc.attachPhoto(uuid, dataUrl, meta());
    setBusy(false);
    if (!r.ok) setMsg({ kind: 'error', text: r.error }); else done(r.data.queued);
  };
  const testName = (code: string | null) => (code ? plan.find((p) => p.code === code)?.name ?? code : '');

  return (
    <section className="card">
      <h3>Photos and files {items.length > 0 && <span className="muted small">({items.length})</span>}</h3>
      <div className="muted small">Take a photo of damage (scratches, cracked screen…) or attach a PDF such as the purchase invoice.</div>
      <div className="row wrap" style={{ marginTop: 8 }}>
        <select value={param} onChange={(e) => setParam(e.target.value)} style={{ width: 200 }} disabled={disabled}>
          <option value="">For the whole QC</option>
          {plan.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}
        </select>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note, e.g. scratch on lid" maxLength={255} style={{ flex: 1, minWidth: 180 }} disabled={disabled} />
        <button className="btn outline" disabled={disabled || busy} onClick={() => setCamera(true)}>Take photo</button>
        <button className="btn outline" disabled={disabled || busy} onClick={() => void addFiles()}>{busy ? 'Saving…' : 'Add photos / PDF'}</button>
      </div>
      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
      {items.length > 0 && (
        <table className="t" style={{ marginTop: 8 }}>
          <thead><tr><th>File</th><th>Test</th><th>Note</th><th>By</th><th /></tr></thead>
          <tbody>
            {items.map((a, i) => (
              <tr key={`${a.id}-${i}`}>
                <td>{a.file_type === 'PHOTO' ? '📷 ' : '📄 '}{a.file_name}</td>
                <td>{testName(a.parameter_code)}</td><td>{a.note}</td><td>{a.uploaded_by}</td>
                <td>{a.queued ? <span className="tag tag-pending">waiting to upload</span> : <span className="tag tag-pass">saved</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {camera && <CameraCapture onCapture={(d) => void addPhoto(d)} onClose={() => setCamera(false)} />}
    </section>
  );
}

function CameraCapture({ onCapture, onClose }: { onCapture: (jpegDataUrl: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  useEffect(() => {
    let s: MediaStream | null = null;
    navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then((x) => { s = x; setStream(x); })
      .catch((e: Error) => setErr(e.name === 'NotFoundError' ? 'No camera found. Use "Add photos / PDF" with a phone photo instead.' : `Camera error: ${e.message}`));
    return () => s?.getTracks().forEach((t) => t.stop());
  }, []);
  useEffect(() => { if (video.current && stream) video.current.srcObject = stream; }, [stream]);
  const snap = () => {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d')!.drawImage(v, 0, 0);
    onCapture(c.toDataURL('image/jpeg', 0.85));
  };
  return (
    <div className="modal-back">
      <div className="card" style={{ width: 680, margin: 0 }}>
        <h3>Take photo</h3>
        <div className="cam" style={{ height: 380 }}>{stream ? <video ref={video} autoPlay muted playsInline /> : <span>{err ?? 'Starting camera…'}</span>}</div>
        <div className="row" style={{ marginTop: 10 }}>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!stream} onClick={snap}>Capture</button>
        </div>
      </div>
    </div>
  );
}
