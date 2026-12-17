// Unit tests for Phase 5 diagnostics rules + a real (short) CPU stress and disk speed run. Run: npm test
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseReport } from '../electron/diagnostics/hardware';
import { evaluate } from '../electron/diagnostics/evaluate';
import { evalCpu, evalSsd, evalWifi, runCpuStress, runDiskSpeed, type CpuStressResult, type HealthReport } from '../electron/diagnostics/advanced';

let fails = 0;
const ok = (name: string, cond: boolean, extra: unknown = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra)}`);
  if (!cond) fails++;
};
const report = parseReport(JSON.parse(readFileSync(join(process.cwd(), 'test/fixtures/dell-latitude.json'), 'utf8')));
const cpu = (o: Partial<CpuStressResult>): CpuStressResult => ({ seconds: 60, threads: 8, aborted: false, temps: [], max_temp_c: null, start_temp_c: null, ops_first: 100, ops_last: 95, throttle_pct: 5, ...o });

// CPU
ok('CPU 84°C ≤ 95 → PASS', evalCpu(cpu({ max_temp_c: 84, temps: [50, 84] }), { max_temp_c: 95 }, 'i5').status === 'PASS');
ok('CPU 98°C > 95 → FAIL', evalCpu(cpu({ max_temp_c: 98 }), { max_temp_c: 95 }, 'i5').status === 'FAIL');
const noTemp = evalCpu(cpu({}), { max_temp_c: 95 }, 'i5');
ok('CPU temp unknown → PASS with note', noTemp.status === 'PASS' && !!noTemp.note && noTemp.detected_value.includes('not reported'));
ok('CPU throttling noted', evalCpu(cpu({ max_temp_c: 80, throttle_pct: 45 }), { max_temp_c: 95 }, 'i5').detected_value.includes('throttled 45%'));

// SSD
const h = (o: Partial<HealthReport['smart'][number]> = {}): HealthReport => ({ smart: [{ name: 'NVMe', serial: null, media_type: 'SSD', health_status: 'Healthy', wear_pct: 6, temperature_c: 40, power_on_hours: 900, read_errors: 0, write_errors: 0, ...o }], wifi: { networks_visible: 5, sample: [] }, admin: true, errors: {} });
const sp = { size_mb: 256, write_mbps: 900, read_mbps: 1800, read_uncached: true, path: '' };
const th = { smart_ok: true, max_wear_pct: 20, min_read_mbps: 150 };
ok('SSD healthy, wear 6%, 1800 MB/s → PASS', evalSsd(report, h(), sp, th).status === 'PASS', evalSsd(report, h(), sp, th));
ok('SSD wear 35% → FAIL', evalSsd(report, h({ wear_pct: 35 }), sp, th).status === 'FAIL');
ok('SSD Warning → FAIL', evalSsd(report, h({ health_status: 'Warning' }), sp, th).status === 'FAIL');
ok('SSD slow read 90 MB/s → FAIL', evalSsd(report, h(), { ...sp, read_mbps: 90 }, th).status === 'FAIL');
ok('SSD uncorrected errors → FAIL', evalSsd(report, h({ read_errors: 3 }), sp, th).status === 'FAIL');
const noWear = evalSsd(report, h({ wear_pct: null }), sp, th);
ok('SSD wear unreadable (no admin) → PASS + note', noWear.status === 'PASS' && /administrator/.test(noWear.note ?? ''));
ok('SSD no SMART at all → uses scan health', evalSsd(report, null, sp, th).status === 'PASS');
ok('SSD detected text', evalSsd(report, h(), sp, th).detected_value.includes('R 1800 / W 900 MB/s'));

// Wi-Fi
const wifiItem = { rule_id: 1, parameter_id: 1, code: 'WIFI', name: 'Wi-Fi', test_level: 'AUTO' as const, diagnostic_key: null, is_mandatory: true, is_critical: true, thresholds: { require_connectivity: false } };
const base = evaluate(report, [wifiItem], 'LAPTOP')[0];
ok('Wi-Fi base from scan', !!base);
ok('Wi-Fi networks + ERP → PASS', evalWifi(base, h(), true, {})!.status === 'PASS');
ok('Wi-Fi require connectivity, ERP down → FAIL', evalWifi(base, h(), false, { require_connectivity: true })!.status === 'FAIL');
ok('Wi-Fi no adapter stays FAIL', evalWifi({ ...base, status: 'FAIL' }, h(), true, {})!.status === 'FAIL');

// Real runs (short): proves the worker + file I/O code works.
(async () => {
  const progress: number[] = [];
  const r = await runCpuStress(3, (f) => progress.push(f), { aborted: false });
  ok('CPU stress ran on all threads', r.threads >= 1 && r.ops_first > 0 && progress.length >= 2, r);
  const ab = { aborted: false };
  setTimeout(() => { ab.aborted = true; }, 1200);
  const r2 = await runCpuStress(30, () => {}, ab);
  ok('CPU stress can be stopped', r2.aborted);
  const d = await runDiskSpeed(64, () => {}, { aborted: false });
  ok('Disk speed measured', d.write_mbps > 0 && d.read_mbps > 0, d);
  console.log(`---- failures: ${fails}`);
  process.exit(fails ? 1 : 0);
})();
