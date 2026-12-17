import { useState } from 'react';
import type { HardwareReport } from '../../shared/types';

const gb = (mb: number) => `${Math.round((mb / 1024) * 10) / 10} GB`;

/** Compact summary of what the scan found; details expand on click. */
export function HardwarePanel({ report: r }: { report: HardwareReport }) {
  const [open, setOpen] = useState(false);
  const errors = Object.entries(r.errors ?? {});

  return (
    <section className="card">
      <div className="row between">
        <h3 style={{ margin: 0 }}>All hardware details</h3>
        <button className="link" onClick={() => setOpen((o) => !o)}>{open ? 'Hide details' : 'Show details'}</button>
      </div>
      {errors.length > 0 && (
        <div className="alert warn small">Could not read: {errors.map(([k, v]) => `${k} (${v})`).join('; ')}</div>
      )}
      {open && (
        <div className="details">
          <Detail title="Graphics" rows={r.gpu.map((g) => `${g.name} · driver ${g.driver_version ?? '?'} · ${g.status ?? '?'}${g.resolution ? ` · ${g.resolution}` : ''}`)} />
          <Detail title="Network" rows={r.network.map((n) => `${n.description ?? n.name} · ${n.media ?? '?'} · ${n.status}${n.link_mbps ? ` · ${n.link_mbps} Mbps` : ''}`)} />
          <Detail title="Bluetooth" rows={r.bluetooth.map((d) => `${d.name} · ${d.status}`)} />
          <Detail title="Camera" rows={r.camera.map((d) => `${d.name} · ${d.status}`)} />
          <Detail title="Audio" rows={r.audio.map((d) => `${d.name} · ${d.status}`)} />
          <Detail title="Memory modules" rows={(r.ram?.modules ?? []).map((m) => `${m.slot ?? '?'}: ${m.capacity_mb ? gb(m.capacity_mb) : '?'} ${m.manufacturer ?? ''} ${m.part_number ?? ''} @ ${m.configured_mhz || m.speed_mhz || '?'} MHz`)} />
          <Detail title="Disks" rows={r.disks.map((d) => `${d.name} · ${d.bus_type ?? ''} ${d.media_type ?? ''} · ${d.size_gb} GB · ${d.health_status ?? '?'} · S/N ${d.serial ?? '?'}`)} />
          <Detail title="Problem devices" rows={r.drivers.map((d) => `${d.name} · code ${d.code}`)} empty="None" />
          <Detail title="BIOS" rows={r.os ? [`${r.os.bios_vendor ?? ''} ${r.os.bios_version ?? ''} (${r.os.bios_date ?? '?'})`] : []} />
          <Detail title="IDs" rows={[`Serial ${r.system?.serial ?? '—'}`, `Asset tag ${r.system?.asset_tag ?? '—'}`, `Board ${r.system?.board_serial ?? '—'}`, `UUID ${r.system?.uuid ?? '—'}`]} />
        </div>
      )}
    </section>
  );
}

function Detail({ title, rows, empty = '—' }: { title: string; rows: string[]; empty?: string }) {
  return (
    <div className="detail">
      <div className="muted small strong">{title}</div>
      {rows.length ? rows.map((x, i) => <div key={i} className="small">{x}</div>) : <div className="small muted">{empty}</div>}
    </div>
  );
}
