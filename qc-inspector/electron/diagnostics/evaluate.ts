// Turns a hardware report into QC results using the thresholds from the ERP.
// PASS/FAIL only when detection alone can decide; otherwise PENDING with the
// detected value filled in (Phase 5 adds stress/SMART/speed/connectivity tests).
import type { Evaluation, HardwareReport, PlanItem } from '../../shared/types';

type Th = Record<string, unknown>;
const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const gb = (mb: number) => Math.round((mb / 1024) * 10) / 10;

const ev = (status: Evaluation['status'], detected: string, expected: string | null, result: unknown, note?: string): Omit<Evaluation, 'code'> =>
  ({ status, detected_value: detected.slice(0, 255), expected_value: expected, result, note });

export function evaluate(report: HardwareReport, plan: PlanItem[], category: string): Evaluation[] {
  const out: Evaluation[] = [];
  for (const p of plan) {
    const fn = RULES[p.code];
    if (!fn) continue; // manual tests (keyboard, display...) are not decided here
    const e = fn(report, p.thresholds ?? {}, category);
    if (e) out.push({ code: p.code, ...e });
  }
  return out;
}

const RULES: Record<string, (r: HardwareReport, th: Th, category: string) => Omit<Evaluation, 'code'> | null> = {
  CPU(r) {
    if (r.cpu.length === 0) return ev('FAIL', 'No processor detected', null, null);
    const c = r.cpu[0];
    const detected = `${c.name ?? 'CPU'} · ${c.cores ?? '?'}C/${c.threads ?? '?'}T · ${c.max_clock_mhz ? (c.max_clock_mhz / 1000).toFixed(2) + ' GHz' : '?'}`;
    return ev('PENDING', detected, null, { cpus: r.cpu }, 'Run diagnostics: stress test with temperature watch');
  },

  RAM(r, th) {
    const mods = r.ram?.modules ?? [];
    const totalMb = mods.reduce((s, m) => s + (m.capacity_mb ?? 0), 0);
    if (totalMb <= 0) return ev('FAIL', 'No memory detected', null, r.ram);
    const min = n(th.min_gb);
    const speed = mods.map((m) => m.configured_mhz || m.speed_mhz).find((x) => !!x);
    const slots = r.ram?.total_slots ? `${mods.length}/${r.ram.total_slots} slots` : `${mods.length} module(s)`;
    const detected = `${gb(totalMb)} GB · ${slots}${speed ? ` · ${speed} MHz` : ''}`;
    const sizeOk = min === null || gb(totalMb) >= min - 0.25;
    if (!sizeOk) return ev('FAIL', detected, `>= ${min} GB`, r.ram);
    // With a memory test configured, RAM is decided by the diagnostics run.
    if (n(th.memtest_mb) !== null) return ev('PENDING', detected, min === null ? null : `>= ${min} GB`, r.ram, 'Run diagnostics: memory write/verify test');
    return ev('PASS', detected, min === null ? null : `>= ${min} GB`, r.ram);
  },

  SSD(r) {
    if (r.disks.length === 0) return ev('FAIL', 'No disk detected', null, null);
    const bad = r.disks.filter((d) => d.health_status && !/^healthy$/i.test(d.health_status));
    const detected = r.disks.map((d) => `${d.name ?? 'Disk'} ${d.size_gb ?? '?'} GB ${d.media_type ?? ''} (${d.health_status ?? '?'})`).join('; ');
    if (bad.length) return ev('FAIL', detected, 'Healthy', { disks: r.disks });
    return ev('PENDING', detected, null, { disks: r.disks }, 'Run diagnostics: SMART wear and speed test');
  },

  BATTERY(r, th, category) {
    const b = r.battery;
    if (!b || !b.present) {
      return category === 'LAPTOP' ? ev('FAIL', 'No battery detected', 'Battery present', b) : ev('NA', 'No battery (desktop)', null, b);
    }
    const design = n(b.design_mwh), full = n(b.full_charge_mwh), cycles = n(b.cycle_count);
    if (!design || !full) return ev('PENDING', `${b.name ?? 'Battery'} · capacity unknown`, null, b, 'Windows did not report battery capacity');
    const health = Math.round((full / design) * 1000) / 10;
    const minH = n(th.min_health_pct), maxC = n(th.max_cycles);
    const detected = `${health}% health (${full}/${design} mWh)${cycles !== null && cycles > 0 ? ` · ${cycles} cycles` : ''}`;
    const okHealth = minH === null || health >= minH;
    const okCycles = maxC === null || cycles === null || cycles === 0 || cycles <= maxC; // 0 = not reported by many batteries
    const expected = [minH !== null && `>= ${minH}%`, maxC !== null && `<= ${maxC} cycles`].filter(Boolean).join(', ') || null;
    return ev(okHealth && okCycles ? 'PASS' : 'FAIL', detected, expected, { ...b, health_pct: health });
  },

  GPU(r) {
    if (r.gpu.length === 0) return ev('FAIL', 'No graphics adapter detected', null, null);
    const detected = r.gpu.map((g) => `${g.name ?? 'GPU'}${g.driver_version ? ` (driver ${g.driver_version})` : ''}`).join('; ');
    const broken = r.gpu.filter((g) => g.status && g.status !== 'OK');
    if (broken.length) return ev('FAIL', detected, 'Status OK', { gpus: r.gpu });
    if (r.gpu.every((g) => /basic display|microsoft basic/i.test(g.name ?? ''))) {
      return ev('FAIL', detected, 'Proper display driver', { gpus: r.gpu });
    }
    return ev('PENDING', detected, null, { gpus: r.gpu }, 'Run diagnostics: rendering test');
  },

  WIFI(r, th) {
    const a = r.network.filter((x) => /802\.11|wireless|wi-?fi|wlan/i.test(`${x.media} ${x.description}`));
    if (a.length === 0) return ev('FAIL', 'No Wi-Fi adapter', 'Adapter present', null);
    const w = a[0];
    const detected = `${w.description ?? w.name} · ${w.status}`;
    if (/disabled|not present/i.test(w.status ?? '')) return ev('FAIL', detected, 'Adapter enabled', { adapters: a });
    if (th.require_connectivity === true && w.status !== 'Up') return ev('PENDING', detected, 'Connected', { adapters: a }, 'Connect to Wi-Fi, then run diagnostics');
    return ev('PASS', detected, 'Adapter present and enabled', { adapters: a });
  },

  // Present → technician tests it on the Manual tests step. Absent → N/A (model has none).
  TOUCHSCREEN(r) {
    const t = r.touch ?? [];
    if (t.length === 0) return ev('NA', 'No touch screen on this model', null, null);
    const d = t.find((x) => x.status === 'OK') ?? t[0];
    // Many non-touch models list a "HID-compliant touch screen" that is not working. If Windows
    // itself reports no touch input and no listed device works, the model has no touch screen.
    if (d.status !== 'OK' && r.touch_support !== 'available') {
      return ev('NA', `No touch screen on this model (Windows lists "${d.name ?? 'touch device'}" but no touch input)`, null, { devices: t, touch_support: r.touch_support ?? null });
    }
    if (d.status === 'OK' && r.touch_support === 'unavailable') {
      return ev('PENDING', d.name ?? 'Touch screen', null, { devices: t, touch_support: r.touch_support }, 'Windows reports no touch input: test it; if the model has no touch screen, mark N/A');
    }
    if (d.status !== 'OK') return ev('FAIL', `${d.name ?? 'Touch screen'} · ${d.status ?? 'error'}`, 'Device working', { devices: t });
    return ev('PENDING', d.name ?? 'Touch screen', null, { devices: t }, 'Manual tests: touch every area of the screen');
  },

  FINGERPRINT(r) {
    // The Biometric class also holds Windows Hello face cameras: those are not a fingerprint reader.
    // Software-only entries (SWD\, ROOT\) are Windows Hello parts, not a reader.
    const f = (r.fingerprint ?? []).filter((d) => !/face|hello|software/i.test(d.name ?? '') && !/^(SWD|ROOT)\\/i.test(d.instance_id ?? ''));
    if (f.length === 0) return ev('NA', 'No fingerprint reader on this model', null, null);
    const d = f.find((x) => x.status === 'OK') ?? f[0];
    if (d.status !== 'OK') return ev('FAIL', `${d.name ?? 'Fingerprint reader'} · ${d.status ?? 'error'}`, 'Device working', { devices: f });
    return ev('PENDING', d.name ?? 'Fingerprint reader', null, { devices: f }, 'Manual tests: confirm a finger is recognised');
  },

  BLUETOOTH(r) {
    const radios = r.bluetooth.filter((d) => !/enumerator|le generic|rfcomm|avrcp|transport|device \(/i.test(d.name ?? ''));
    const all = radios.length ? radios : r.bluetooth;
    if (all.length === 0) return ev('FAIL', 'No Bluetooth adapter', 'Adapter present', null);
    const okDev = all.find((d) => d.status === 'OK');
    const detected = `${(okDev ?? all[0]).name} · ${(okDev ?? all[0]).status}`;
    return ev(okDev ? 'PASS' : 'FAIL', detected, 'Adapter working', { devices: r.bluetooth });
  },

  LAN(r, th) {
    const a = r.network.filter((x) => /802\.3/.test(x.media ?? '') || /ethernet|gbe|realtek pcie|intel.*connection/i.test(x.description ?? ''))
      .filter((x) => !/802\.11|wireless|wi-?fi|bluetooth/i.test(`${x.media} ${x.description}`));
    if (a.length === 0) return ev('FAIL', 'No LAN adapter', 'Adapter present', null);
    const l = a.find((x) => x.status === 'Up') ?? a[0];
    const detected = `${l.description ?? l.name} · ${l.status}${l.link_mbps ? ` · ${l.link_mbps} Mbps` : ''}`;
    if (/disabled|not present/i.test(l.status ?? '')) return ev('FAIL', detected, 'Adapter enabled', { adapters: a });
    const min = n(th.min_link_mbps);
    if (min !== null) {
      if (l.status !== 'Up') return ev('PENDING', detected, `>= ${min} Mbps`, { adapters: a }, 'Plug in a network cable and scan again');
      return ev((l.link_mbps ?? 0) >= min ? 'PASS' : 'FAIL', detected, `>= ${min} Mbps`, { adapters: a });
    }
    return ev('PASS', detected, 'Adapter present and enabled', { adapters: a });
  },

  DRIVERS(r, th) {
    const max = n(th.max_problem_devices) ?? 0;
    // Code 22 = disabled on purpose (e.g. a VPN adapter switched off): not a driver fault.
    const real = r.drivers.filter((d) => d.code != null && d.code !== 0);
    const problems = real.filter((d) => d.code !== 22);
    const disabled = real.length - problems.length;
    const count = problems.length;
    const extra = disabled ? ` · ${disabled} disabled device(s) ignored` : '';
    const detected = (count === 0 ? 'No problem devices' : `${count} problem device(s): ${problems.slice(0, 3).map((d) => `${d.name ?? d.class ?? 'Unknown device'} (code ${d.code})`).join(', ')}${count > 3 ? '…' : ''}`) + extra;
    return ev(count <= max ? 'PASS' : 'FAIL', detected, `<= ${max} problem devices`, { devices: r.drivers });
  },

  OS(r, th) {
    const o = r.os;
    if (!o) return ev('PENDING', 'OS not read', null, null);
    const detected = `${o.caption ?? 'Windows'} ${o.display_version ?? ''} (build ${o.build ?? '?'}) · ${o.activated === null ? 'activation unknown' : o.activated ? 'activated' : 'NOT activated'} · BIOS ${o.bios_version ?? '?'}`.replace(/\s+/g, ' ');
    if (th.require_activated === true) {
      if (o.activated === null) return ev('PENDING', detected, 'Activated', o, 'Could not read activation status');
      return ev(o.activated ? 'PASS' : 'FAIL', detected, 'Activated', o);
    }
    return ev('PASS', detected, null, o);
  },
};

/** Snapshot fields for qc_hardware_snapshots. */
export function snapshotFromReport(r: HardwareReport) {
  const totalMb = (r.ram?.modules ?? []).reduce((s, m) => s + (m.capacity_mb ?? 0), 0);
  return {
    manufacturer: r.system?.manufacturer ?? undefined,
    model: r.system?.model ?? undefined,
    serial_no: r.system?.serial ?? undefined,
    asset_tag: r.system?.asset_tag ?? undefined,
    board_serial: r.system?.board_serial ?? undefined,
    system_uuid: r.system?.uuid ?? undefined,
    cpu: r.cpu[0]?.name ?? undefined,
    ram_total_mb: totalMb || undefined,
    storage_summary: r.disks.map((d) => `${d.size_gb ?? '?'}GB ${d.media_type ?? ''} ${d.bus_type ?? ''}`.trim()).join(', ').slice(0, 255) || undefined,
    os_caption: r.os?.caption ?? undefined,
    os_build: r.os?.build ?? undefined,
    bios_version: r.os?.bios_version ?? undefined,
    raw: r,
  };
}
