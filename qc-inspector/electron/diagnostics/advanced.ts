// Phase 5: advanced diagnostics that take time (stress, disk speed, SMART, connectivity).
// Runners do the work; the eval* functions are pure so they can be unit-tested.
import { Worker } from 'node:worker_threads';
import { availableParallelism, freemem, tmpdir } from 'node:os';
import { closeSync, constants, fsyncSync, openSync, readSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { Evaluation, HardwareReport, ResultStatus } from '../../shared/types';
import { powershellSupported, runScript } from '../powershell/runner';
import { logger } from '../services/logger';

type Th = Record<string, unknown>;
const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const ev = (code: string, status: ResultStatus, detected: string, expected: string | null, result: unknown, note?: string): Evaluation =>
  ({ code, status, detected_value: detected.slice(0, 255), expected_value: expected, result, note });

export interface Abort { aborted: boolean }
export type Progress = (fraction: number, text: string) => void;

// ------------------------------------------------------------------ CPU stress

export interface CpuStressResult {
  seconds: number; threads: number; aborted: boolean;
  temps: number[]; max_temp_c: number | null; start_temp_c: number | null;
  ops_first: number; ops_last: number; throttle_pct: number | null;
}

const WORKER = `
const { parentPort, workerData } = require('worker_threads');
const end = Date.now() + workerData.ms;
let x = 0, cnt = 0, last = Date.now();
while (Date.now() < end && !globalThis.__stop) {
  for (let i = 1; i < 150000; i++) x += Math.sqrt(i * 1.0001) * Math.sin(i);
  cnt++;
  const t = Date.now();
  if (t - last >= 1000) { parentPort.postMessage(cnt); cnt = 0; last = t; }
}
parentPort.postMessage({ done: true, x });
`;

async function readTemp(): Promise<number | null> {
  if (!powershellSupported()) return null;
  try {
    const r = (await runScript('thermal')) as { max_c?: number | null };
    return n(r?.max_c);
  } catch (e) {
    logger.warn('[cpu] temperature read failed', (e as Error).message);
    return null;
  }
}

export async function runCpuStress(seconds: number, onProgress: Progress, abort: Abort): Promise<CpuStressResult> {
  const threads = Math.max(1, availableParallelism());
  const startTemp = await readTemp();
  const perSecond: number[] = [];
  let bucket = 0;
  const workers = Array.from({ length: threads }, () => new Worker(WORKER, { eval: true, workerData: { ms: seconds * 1000 } }));
  for (const w of workers) w.on('message', (m) => { if (typeof m === 'number') bucket += m; });
  const done = Promise.all(workers.map((w) => new Promise<void>((res) => { w.on('exit', () => res()); w.on('error', () => res()); })));

  const temps: number[] = [];
  if (startTemp !== null) temps.push(startTemp);
  const started = Date.now();
  let lastTempAt = 0;
  while (Date.now() - started < seconds * 1000) {
    if (abort.aborted) { await Promise.all(workers.map((w) => w.terminate())); break; }
    await new Promise((r) => setTimeout(r, 1000));
    perSecond.push(bucket); bucket = 0;
    const elapsed = (Date.now() - started) / 1000;
    if (elapsed - lastTempAt >= 5) {
      lastTempAt = elapsed;
      const t = await readTemp();
      if (t !== null) temps.push(t);
    }
    const tNow = temps.length ? temps[temps.length - 1] : null;
    onProgress(Math.min(1, elapsed / seconds), `${threads} threads · ${Math.round(elapsed)}/${seconds}s${tNow !== null ? ` · ${tNow} °C` : ''}`);
  }
  await done;
  const k = Math.min(5, Math.floor(perSecond.length / 3)) || 1;
  const avg = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  // skip second 1 (workers warming up)
  const first = avg(perSecond.slice(1, 1 + k));
  const last = avg(perSecond.slice(-k));
  return {
    seconds, threads, aborted: abort.aborted, temps,
    max_temp_c: temps.length ? Math.max(...temps) : null,
    start_temp_c: startTemp,
    ops_first: Math.round(first), ops_last: Math.round(last),
    throttle_pct: first > 0 ? Math.max(0, Math.round((1 - last / first) * 100)) : null,
  };
}

export function evalCpu(r: CpuStressResult, th: Th, cpuName: string | null): Evaluation {
  const max = n(th.max_temp_c);
  const throttled = r.throttle_pct !== null && r.throttle_pct >= 30;
  const tempTxt = r.max_temp_c !== null ? `Max ${r.max_temp_c} °C` : 'Temperature not reported';
  const detected = `${cpuName ?? 'CPU'} · ${r.seconds}s stress · ${tempTxt} · ${throttled ? `throttled ${r.throttle_pct}%` : 'no throttling'}`;
  const expected = max !== null ? `<= ${max} °C under load` : null;
  if (max !== null && r.max_temp_c !== null && r.max_temp_c > max) return ev('CPU', 'FAIL', detected, expected, r);
  const note = r.max_temp_c === null ? 'This machine does not report CPU temperature; stress test completed without errors.'
    : throttled ? 'Performance dropped under load (check fan / thermal paste).' : undefined;
  return ev('CPU', 'PASS', detected, expected, r, note);
}

// ------------------------------------------------------------------ disk

export interface SmartDisk {
  name: string | null; serial: string | null; media_type: string | null; health_status: string | null;
  wear_pct: number | null; temperature_c: number | null; power_on_hours: number | null; read_errors: number | null; write_errors: number | null;
}
export interface HealthReport { smart: SmartDisk[]; wifi: { networks_visible: number; sample: string[] } | null; admin: boolean; errors: Record<string, string> }

export async function readHealth(): Promise<HealthReport> {
  if (!powershellSupported()) {
    return { smart: [{ name: 'Test disk', serial: null, media_type: 'SSD', health_status: 'Healthy', wear_pct: 6, temperature_c: 38, power_on_hours: 1200, read_errors: 0, write_errors: 0 }],
      wifi: { networks_visible: 7, sample: ['Office'] }, admin: false, errors: {} };
  }
  const raw = (await runScript('health')) as Partial<HealthReport> & { smart?: unknown; wifi?: unknown };
  const arr = <T>(v: unknown): T[] => (v == null ? [] : Array.isArray(v) ? (v as T[]) : [v as T]);
  const wifi = raw.wifi as HealthReport['wifi'] | null;
  return {
    smart: arr<SmartDisk>(raw.smart),
    wifi: wifi ? { networks_visible: Number(wifi.networks_visible) || 0, sample: arr<string>(wifi.sample) } : null,
    admin: !!raw.admin,
    errors: (raw.errors as Record<string, string>) ?? {},
  };
}

export interface DiskSpeedResult { size_mb: number; write_mbps: number; read_mbps: number; read_uncached: boolean; path: string }

/** Writes then reads a temp file. Unbuffered I/O on Windows so the read is the disk, not RAM. */
export async function runDiskSpeed(sizeMb: number, onProgress: Progress, abort: Abort): Promise<DiskSpeedResult> {
  const direct = (constants as Record<string, number>).UV_FS_O_DIRECT ?? 0;
  if (!direct) return diskSpeed(sizeMb, onProgress, abort, 0);
  try {
    return await diskSpeed(sizeMb, onProgress, abort, direct);
  } catch (e) {
    if (abort.aborted) throw e;
    logger.warn('[disk] unbuffered I/O failed, using normal I/O', (e as Error).message);
    return diskSpeed(sizeMb, onProgress, abort, 0);
  }
}

async function diskSpeed(sizeMb: number, onProgress: Progress, abort: Abort, direct: number): Promise<DiskSpeedResult> {
  const path = join(tmpdir(), `qc-inspector-speed-${process.pid}.bin`);
  const chunk = 4 * 1024 * 1024;
  const total = sizeMb * 1024 * 1024;
  const buf = Buffer.allocUnsafeSlow(chunk);
  for (let i = 0; i < chunk; i += 4096) buf.writeUInt32LE((i * 2654435761) >>> 0, i); // not compressible
  const tick = () => new Promise((r) => setImmediate(r));
  let fd = -1;
  try {
    // write
    fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | direct);
    let t0 = process.hrtime.bigint();
    for (let done = 0; done < total; done += chunk) {
      if (abort.aborted) throw new Error('Stopped');
      writeSync(fd, buf, 0, chunk);
      if ((done / chunk) % 8 === 0) { onProgress((done / total) * 0.5, `Writing ${Math.round(done / 1048576)}/${sizeMb} MB`); await tick(); }
    }
    fsyncSync(fd);
    const writeS = Number(process.hrtime.bigint() - t0) / 1e9;
    closeSync(fd); fd = -1;

    // read
    const uncached = direct !== 0;
    fd = openSync(path, constants.O_RDONLY | direct);
    t0 = process.hrtime.bigint();
    for (let done = 0; done < total; done += chunk) {
      if (abort.aborted) throw new Error('Stopped');
      readSync(fd, buf, 0, chunk, done);
      if ((done / chunk) % 8 === 0) { onProgress(0.5 + (done / total) * 0.5, `Reading ${Math.round(done / 1048576)}/${sizeMb} MB`); await tick(); }
    }
    const readS = Number(process.hrtime.bigint() - t0) / 1e9;
    return { size_mb: sizeMb, write_mbps: Math.round(sizeMb / writeS), read_mbps: Math.round(sizeMb / readS), read_uncached: uncached, path };
  } finally {
    if (fd >= 0) try { closeSync(fd); } catch { /* ignore */ }
    try { unlinkSync(path); } catch { /* ignore */ }
  }
}

export function evalSsd(report: HardwareReport, health: HealthReport | null, speed: DiskSpeedResult | null, th: Th): Evaluation {
  const disks = health?.smart.length ? health.smart : report.disks.map((d) => ({ ...d, wear_pct: null, temperature_c: null, power_on_hours: null, read_errors: null, write_errors: null }));
  if (disks.length === 0) return ev('SSD', 'FAIL', 'No disk detected', null, null);
  const maxWear = n(th.max_wear_pct);
  const minRead = n(th.min_read_mbps);
  const fails: string[] = [];
  const parts: string[] = [];
  for (const d of disks) {
    const healthy = /healthy/i.test(d.health_status ?? '');
    if (th.smart_ok !== false && !healthy) fails.push(`${d.name}: ${d.health_status ?? 'unknown health'}`);
    if (maxWear !== null && d.wear_pct !== null && d.wear_pct > maxWear) fails.push(`${d.name}: wear ${d.wear_pct}%`);
    if ((d.read_errors ?? 0) > 0 || (d.write_errors ?? 0) > 0) fails.push(`${d.name}: uncorrected errors`);
  }
  const d0 = disks[0];
  parts.push(`${d0.health_status ?? '?'}`);
  parts.push(d0.wear_pct !== null ? `wear ${d0.wear_pct}%` : 'wear n/a');
  if (speed) {
    parts.push(`R ${speed.read_mbps} / W ${speed.write_mbps} MB/s`);
    if (minRead !== null && speed.read_mbps < minRead) fails.push(`read ${speed.read_mbps} MB/s < ${minRead}`);
  }
  if (d0.power_on_hours !== null) parts.push(`${d0.power_on_hours} h on`);
  const expected = [th.smart_ok !== false ? 'Healthy' : null, maxWear !== null ? `wear <= ${maxWear}%` : null, minRead !== null ? `read >= ${minRead} MB/s` : null].filter(Boolean).join(' · ') || null;
  const detected = parts.join(' · ');
  const result = { disks, speed, admin: health?.admin ?? null };
  if (fails.length) return ev('SSD', 'FAIL', detected, expected, result, fails.join('; '));
  const note = d0.wear_pct === null && maxWear !== null ? 'Wear level needs administrator rights (right-click the app → Run as administrator).'
    : speed && !speed.read_uncached ? 'Read speed may include Windows cache.' : undefined;
  return ev('SSD', 'PASS', detected, expected, result, note);
}

// ------------------------------------------------------------------ Wi-Fi connectivity

export function evalWifi(base: Evaluation | undefined, health: HealthReport | null, erpReachable: boolean, th: Th): Evaluation | null {
  if (!base) return null;
  if (base.status === 'FAIL') return base; // no adapter / disabled: nothing more to test
  const nets = health?.wifi?.networks_visible ?? null;
  const detected = `${base.detected_value}${nets !== null ? ` · ${nets} network(s) visible` : ''} · ERP ${erpReachable ? 'reachable' : 'not reachable'}`;
  const result = { base: base.result, networks: health?.wifi ?? null, erp_reachable: erpReachable };
  const connected = /· Up$/.test(base.detected_value) || base.detected_value.includes('· Up');
  if (th.require_connectivity === true && !(connected && erpReachable)) {
    return ev('WIFI', 'FAIL', detected, 'Connected + ERP reachable', result, 'Connect to Wi-Fi and run diagnostics again');
  }
  if (nets === 0 && !connected) return ev('WIFI', 'PENDING', detected, 'Networks visible', result, 'No Wi-Fi networks seen: check the antenna / try near an access point');
  return ev('WIFI', 'PASS', detected, base.expected_value, result);
}

// ------------------------------------------------------------------ RAM write/verify test

// Each worker fills its block with fixed patterns and an address pattern, then reads it back.
// A bad memory cell shows up as a value that differs from what was written.
const MEM_WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const words = (workerData.mb * 1024 * 1024) / 4;
let a;
try { a = new Uint32Array(words); } catch (e) { parentPort.postMessage({ type: 'nomem' }); process.exit(0); }
const patterns = [0x00000000, 0xFFFFFFFF, 0x55555555, 0xAAAAAAAA, -1];
let errors = 0, firstBad = null;
for (let p = 0; p < patterns.length; p++) {
  const v = patterns[p];
  if (v === -1) { for (let i = 0; i < words; i++) a[i] = (i * 2654435761) >>> 0; }
  else a.fill(v >>> 0);
  for (let i = 0; i < words; i++) {
    const want = v === -1 ? (i * 2654435761) >>> 0 : v >>> 0;
    if (a[i] !== want) { errors++; if (firstBad === null) firstBad = i * 4; }
  }
  parentPort.postMessage({ type: 'pass', errors });
}
parentPort.postMessage({ type: 'done', errors, firstBad });
`;

export interface MemTestResult { tested_mb: number; requested_mb: number; errors: number; passes: number; seconds: number; aborted: boolean }

export async function runMemTest(requestedMb: number, onProgress: Progress, abort: Abort): Promise<MemTestResult> {
  const started = Date.now();
  // Never take more than 60 % of the free memory: Windows must keep running.
  const freeMb = Math.floor(freemem() / 1024 / 1024);
  const totalMb = Math.max(64, Math.min(requestedMb, Math.floor(freeMb * 0.6)));
  const workersN = Math.max(1, Math.min(4, availableParallelism()));
  const perMb = Math.max(16, Math.floor(totalMb / workersN));
  const PASSES = 5;
  let passesDone = 0; let errors = 0; let tested = 0;
  const workers = Array.from({ length: workersN }, () => new Worker(MEM_WORKER, { eval: true, workerData: { mb: perMb }, resourceLimits: { maxOldGenerationSizeMb: perMb + 64 } }));
  await Promise.all(workers.map((w) => new Promise<void>((resolve) => {
    let ok = true;
    w.on('message', (m: { type: string; errors?: number }) => {
      if (m.type === 'nomem') ok = false;
      if (m.type === 'pass') { passesDone++; onProgress(passesDone / (PASSES * workersN), `${totalMb} MB · pattern ${Math.min(PASSES, Math.ceil(passesDone / workersN))}/${PASSES} · ${errors + (m.errors ?? 0)} errors`); }
      if (m.type === 'done') { errors += m.errors ?? 0; if (ok) tested += perMb; }
    });
    const timer = setInterval(() => { if (abort.aborted) void w.terminate(); }, 300);
    const end = () => { clearInterval(timer); resolve(); };
    w.on('exit', end); w.on('error', end);
  })));
  return { tested_mb: tested, requested_mb: requestedMb, errors, passes: PASSES, seconds: Math.round((Date.now() - started) / 1000), aborted: abort.aborted };
}

/** Combines the RAM size check from the hardware scan with the write/verify test. */
export function evalRam(detect: Evaluation | undefined, m: MemTestResult): Evaluation {
  const base = detect?.detected_value ?? 'RAM';
  const txt = `${base} · memory test ${m.tested_mb} MB, ${m.errors} error${m.errors === 1 ? '' : 's'}`;
  const result = { detect: detect?.result ?? null, memtest: m };
  if (m.errors > 0) return ev('RAM', 'FAIL', txt, 'No memory errors', result, 'Memory errors found: replace or re-seat the RAM module and test again.');
  if (m.tested_mb === 0) return ev('RAM', detect?.status === 'FAIL' ? 'FAIL' : 'PENDING', `${base} · memory test could not run`, null, result, 'Not enough free memory for the test: close other programs and run again.');
  return ev('RAM', detect?.status === 'FAIL' ? 'FAIL' : 'PASS', txt, detect?.expected_value ?? null, result,
    'Tests the memory Windows can give the app; a full MemTest86 boot test checks all of it.');
}

// ------------------------------------------------------------------ battery charging

export interface PowerState { present: boolean; ac_online: boolean | null; charging: boolean | null; charge_rate_mw: number | null; charge_pct: number | null }
export interface ChargeResult { first: PowerState; last: PowerState; waited_s: number }

async function readPower(): Promise<PowerState> {
  if (!powershellSupported()) {
    const fake = (globalThis as { __qcFakePower?: PowerState }).__qcFakePower;
    return fake ?? { present: true, ac_online: true, charging: true, charge_rate_mw: 24000, charge_pct: 81 };
  }
  const r = (await runScript('power')) as Partial<PowerState>;
  return { present: !!r.present, ac_online: r.ac_online ?? null, charging: r.charging ?? null, charge_rate_mw: n(r.charge_rate_mw), charge_pct: n(r.charge_pct) };
}

/** Reads the charger state; when on AC but not clearly charging, watches the charge % for up to 60 s. */
export async function runChargeTest(onProgress: Progress, abort: Abort, watchSeconds = 60): Promise<ChargeResult> {
  onProgress(0.05, 'Reading charger state…');
  const first = await readPower();
  let last = first;
  const clearlyCharging = first.charging === true || (first.charge_rate_mw ?? 0) > 0;
  if (first.present && first.ac_online && !clearlyCharging && (first.charge_pct ?? 100) < 95) {
    const t0 = Date.now();
    while (!abort.aborted && Date.now() - t0 < watchSeconds * 1000) {
      await new Promise((r) => setTimeout(r, 10000));
      last = await readPower();
      onProgress(0.1 + 0.9 * ((Date.now() - t0) / (watchSeconds * 1000)), `Watching the charge level: ${last.charge_pct ?? '?'} %`);
      if (last.charging || (last.charge_pct ?? 0) > (first.charge_pct ?? 0)) break;
    }
    return { first, last, waited_s: Math.round((Date.now() - t0) / 1000) };
  }
  return { first, last, waited_s: 0 };
}

export function evalCharging(r: ChargeResult, th: Th, category: string): Evaluation {
  const fullPct = n(th.full_pct) ?? 95;
  const { first, last } = r;
  const pct = last.charge_pct ?? first.charge_pct;
  const pctTxt = pct !== null ? `${pct} %` : '? %';
  if (!first.present) return category === 'LAPTOP' ? ev('CHARGING', 'FAIL', 'No battery detected', 'Battery charges', r) : ev('CHARGING', 'NA', 'No battery (desktop)', null, r);
  if (!first.ac_online && !last.ac_online) return ev('CHARGING', 'PENDING', `Charger not connected · ${pctTxt}`, 'Charging on AC', r, 'Plug in the charger and run diagnostics again.');
  const rate = last.charge_rate_mw ?? first.charge_rate_mw;
  if (last.charging || first.charging || (rate ?? 0) > 0) return ev('CHARGING', 'PASS', `Charging · ${pctTxt}${rate ? ` · ${(rate / 1000).toFixed(1)} W` : ''}`, 'Charging on AC', r);
  if ((last.charge_pct ?? 0) > (first.charge_pct ?? 0)) return ev('CHARGING', 'PASS', `Charge rose ${first.charge_pct} → ${last.charge_pct} %`, 'Charging on AC', r);
  if (pct !== null && pct >= fullPct) return ev('CHARGING', 'PASS', `On AC · battery full (${pctTxt})`, 'Charging on AC', r);
  // Many laptops stop at 60–80 % on purpose (battery-care mode in BIOS / vendor app): let the technician decide.
  if (pct !== null && pct >= 50) return ev('CHARGING', 'PENDING', `On AC but not charging · ${pctTxt}`, 'Charging on AC', r,
    'May be a battery-care charge limit (BIOS / HP, Lenovo, Dell app). Check it, then decide on the Summary step.');
  return ev('CHARGING', 'FAIL', `On AC but not charging · ${pctTxt} after ${r.waited_s}s`, 'Charging on AC', r, 'Check the charger, the charging port and the battery.');
}
