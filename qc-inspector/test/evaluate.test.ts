// Unit tests for hardware parsing + evaluation. Run: npm test
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseReport } from '../electron/diagnostics/hardware';
import { evaluate } from '../electron/diagnostics/evaluate';
import type { PlanItem } from '../shared/types';

let fails = 0;
const ok = (name: string, cond: boolean, extra: unknown = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra)}`);
  if (!cond) fails++;
};

const item = (code: string, thresholds: Record<string, unknown> | null = null): PlanItem => ({
  rule_id: 1, parameter_id: 1, code, name: code, test_level: 'AUTO', diagnostic_key: null, is_mandatory: true, is_critical: true, thresholds,
});
// Same thresholds as 002_seed_qc_master.sql (laptop)
const laptopPlan = [
  item('CPU', { max_temp_c: 95 }), item('RAM', { min_gb: 4 }), item('SSD', { max_wear_pct: 20 }),
  item('BATTERY', { min_health_pct: 70, max_cycles: 800 }), item('GPU'), item('WIFI', { require_connectivity: false }),
  item('BLUETOOTH'), item('LAN'), item('DRIVERS', { max_problem_devices: 0 }), item('OS', { require_activated: true }),
  item('KEYBOARD'), item('DISPLAY'),
];

const base = JSON.parse(readFileSync(join(process.cwd(), 'test/fixtures/dell-latitude.json'), 'utf8'));
const clone = () => JSON.parse(JSON.stringify(base));
const byCode = (raw: unknown, plan = laptopPlan, cat = 'LAPTOP') =>
  Object.fromEntries(evaluate(parseReport(raw), plan, cat).map((e) => [e.code, e]));

// --- parsing PowerShell quirks
const r = parseReport(base);
ok('single CPU object becomes a list', r.cpu.length === 1 && r.cpu[0].cores === 4);
ok('single disk object becomes a list', r.disks.length === 1);
ok('drivers null becomes empty list', Array.isArray(r.drivers) && r.drivers.length === 0);
ok('chassis number becomes list', JSON.stringify(r.system?.chassis_types) === '[10]');
ok('empty asset tag cleaned to null', r.system?.asset_tag === null);

// --- healthy Dell laptop
const e = byCode(base);
ok('manual tests not decided', !e.KEYBOARD && !e.DISPLAY);
ok('CPU detected, pending stress', e.CPU.status === 'PENDING' && e.CPU.detected_value.includes('4C/8T'), e.CPU);
ok('RAM 16 GB PASS', e.RAM.status === 'PASS' && e.RAM.detected_value.startsWith('16 GB · 2/2 slots'), e.RAM);
ok('SSD healthy → pending SMART', e.SSD.status === 'PENDING', e.SSD);
ok('Battery 81.3% PASS', e.BATTERY.status === 'PASS' && e.BATTERY.detected_value.startsWith('81.3%'), e.BATTERY);
ok('GPU detected, pending', e.GPU.status === 'PENDING', e.GPU);
ok('Wi-Fi PASS', e.WIFI.status === 'PASS', e.WIFI);
ok('Bluetooth uses real radio, not enumerator', e.BLUETOOTH.status === 'PASS' && e.BLUETOOTH.detected_value.includes('Intel'), e.BLUETOOTH);
ok('LAN found (not the BT PAN adapter) PASS', e.LAN.status === 'PASS' && e.LAN.detected_value.includes('I219'), e.LAN);
ok('Drivers PASS', e.DRIVERS.status === 'PASS', e.DRIVERS);
ok('OS activated PASS', e.OS.status === 'PASS' && e.OS.detected_value.includes('23H2'), e.OS);

// --- failures
let x = clone(); x.battery.full_charge_mwh = 40000;
ok('Battery 63% FAIL', byCode(x).BATTERY.status === 'FAIL');
x = clone(); x.battery.cycle_count = 950;
ok('Battery 950 cycles FAIL', byCode(x).BATTERY.status === 'FAIL');
x = clone(); x.battery.cycle_count = 0;
ok('Battery cycles 0 (unreported) ignored', byCode(x).BATTERY.status === 'PASS');
x = clone(); x.battery = { present: false };
ok('Laptop without battery FAIL', byCode(x).BATTERY.status === 'FAIL');
ok('Desktop without battery N/A', byCode(x, laptopPlan, 'DESKTOP').BATTERY.status === 'NA');
x = clone(); x.battery.design_mwh = null; x.battery.full_charge_mwh = null;
ok('Battery capacity unknown → PENDING', byCode(x).BATTERY.status === 'PENDING');
x = clone(); x.ram.modules = [{ slot: 'DIMM A', capacity_mb: 2048, speed_mhz: 2400, configured_mhz: 2400 }];
ok('RAM 2 GB FAIL', byCode(x).RAM.status === 'FAIL');
x = clone(); x.ram.modules = { slot: 'DIMM A', capacity_mb: 4096, speed_mhz: 2400 };
ok('RAM single module object, 4 GB PASS', byCode(x).RAM.status === 'PASS');
x = clone(); x.disks.health_status = 'Warning';
ok('Disk Warning FAIL', byCode(x).SSD.status === 'FAIL');
x = clone(); x.disks = null;
ok('No disk FAIL', byCode(x).SSD.status === 'FAIL');
x = clone(); x.drivers = { name: 'PCI Data Acquisition and Signal Processing Controller', code: 28, class: null };
ok('1 missing driver (single object) FAIL', byCode(x).DRIVERS.status === 'FAIL' && byCode(x).DRIVERS.detected_value.includes('code 28'));
x = clone(); x.drivers = [{ name: 'Cisco AnyConnect Virtual Miniport Adapter for Windows x64', code: 22, class: 'Net' }];
ok('Disabled device (code 22) ignored → PASS', byCode(x).DRIVERS.status === 'PASS' && byCode(x).DRIVERS.detected_value.includes('1 disabled'));
x = clone(); x.os.activated = false; x.os.license_status = 5;
ok('Not activated FAIL', byCode(x).OS.status === 'FAIL');
x = clone(); x.os.activated = null;
ok('Activation unknown PENDING', byCode(x).OS.status === 'PENDING');
x = clone(); x.network[0].status = 'Disabled';
ok('Wi-Fi disabled FAIL', byCode(x).WIFI.status === 'FAIL');
x = clone(); x.network = [x.network[1]];
ok('No Wi-Fi adapter FAIL', byCode(x).WIFI.status === 'FAIL');
x = clone(); x.bluetooth = null;
ok('No Bluetooth FAIL', byCode(x).BLUETOOTH.status === 'FAIL');
x = clone(); x.gpu.name = 'Microsoft Basic Display Adapter';
ok('Basic display driver FAIL', byCode(x).GPU.status === 'FAIL');

// --- desktop LAN speed rule
const deskPlan = [item('LAN', { min_link_mbps: 100 })];
x = clone();
ok('Desktop LAN cable unplugged → PENDING', byCode(x, deskPlan, 'DESKTOP').LAN.status === 'PENDING');
x.network[1].status = 'Up'; x.network[1].link_mbps = 1000;
ok('Desktop LAN 1000 Mbps PASS', byCode(x, deskPlan, 'DESKTOP').LAN.status === 'PASS');
x.network[1].link_mbps = 10;
ok('Desktop LAN 10 Mbps FAIL', byCode(x, deskPlan, 'DESKTOP').LAN.status === 'FAIL');

// --- a section failed on the machine
x = clone(); x.os = null; x.errors = { os: 'Access denied' };
const pr = parseReport(x);
ok('section error kept', pr.errors.os === 'Access denied');
ok('OS unread → PENDING', byCode(x).OS.status === 'PENDING');

// --- touch screen + fingerprint (old reports have neither section)
const tf = [item('TOUCHSCREEN'), item('FINGERPRINT')];
x = clone(); delete x.touch; delete x.fingerprint;
ok('No touch screen → NA', byCode(x, tf).TOUCHSCREEN.status === 'NA');
ok('No fingerprint → NA', byCode(x, tf).FINGERPRINT.status === 'NA');
x.touch = { name: 'HID-compliant touch screen', class: 'HIDClass', status: 'OK', problem: 0 }; // PowerShell unrolls 1-item arrays
x.fingerprint = [{ name: 'Windows Hello Face Software Device', class: 'Biometric', status: 'OK', problem: 0 }];
ok('Touch screen found → PENDING (manual test)', byCode(x, tf).TOUCHSCREEN.status === 'PENDING');
ok('Face camera is not a fingerprint reader → NA', byCode(x, tf).FINGERPRINT.status === 'NA');
x.fingerprint.push({ name: 'Synaptics FS7605 Touch Fingerprint Sensor', class: 'Biometric', status: 'Error', problem: 10 });
ok('Fingerprint reader with driver error → FAIL', byCode(x, tf).FINGERPRINT.status === 'FAIL');
x.fingerprint[1].status = 'OK';
ok('Fingerprint reader OK → PENDING (manual test)', byCode(x, tf).FINGERPRINT.status === 'PENDING');
x = clone(); delete x.fingerprint;
x.touch = [{ name: 'HID-compliant touch screen', class: 'HIDClass', status: 'Error', problem: 10 }];
x.touch_support = 'unavailable';
ok('Broken touch device but Windows has no touch input → NA', byCode(x, tf).TOUCHSCREEN.status === 'NA');
x.touch_support = 'available';
ok('Broken touch device and Windows has touch input → FAIL', byCode(x, tf).TOUCHSCREEN.status === 'FAIL');
x.fingerprint = [{ name: 'Microsoft Biometric Device', class: 'Biometric', status: 'Error', problem: 10, instance_id: 'SWD\\WINBIO\\1' }];
ok('Software-only biometric entry → NA', byCode(x, tf).FINGERPRINT.status === 'NA');

console.log(`---- failures: ${fails}`);
process.exit(fails ? 1 : 0);
