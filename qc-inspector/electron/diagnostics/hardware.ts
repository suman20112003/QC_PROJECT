// Reads the hardware report from hardware.ps1 and validates it.
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { HardwareReport } from '../../shared/types';
import { powershellSupported, runScript } from '../powershell/runner';
import { logger } from '../services/logger';
import { cleanId } from './identity';

// PowerShell unrolls 1-item arrays and turns empty arrays into null: accept all three.
// PowerShell 5.1 sometimes writes a one-item list as {"value":[...],"Count":1}.
const unwrap = (v: unknown) =>
  v && typeof v === 'object' && !Array.isArray(v) && 'value' in v && 'Count' in v ? (v as { value: unknown }).value : v;
const list = <T extends z.ZodTypeAny>(item: T) =>
  z.preprocess(unwrap, z.union([z.array(item), item, z.null()]).optional().transform((v) => (v == null ? [] : Array.isArray(v) ? v : [v])));
const str = z.string().nullable().optional().transform((v) => (v == null || v === '' ? null : v));
const num = z.number().nullable().optional().transform((v) => (v == null ? null : v));

const Device = z.object({ name: str, class: str, status: str, problem: num, instance_id: str.optional() });

export const ReportSchema = z.object({
  schema: z.number(),
  captured: z.string(),
  system: z.object({
    manufacturer: str, model: str, serial: str, asset_tag: str, board_serial: str, board_product: str, uuid: str,
    chassis_types: list(z.number()), pc_system_type: num, machine_name: str,
  }).nullable(),
  cpu: list(z.object({ name: str, manufacturer: str, cores: num, threads: num, max_clock_mhz: num, socket: str })),
  ram: z.object({
    total_slots: num,
    modules: list(z.object({ slot: str, capacity_mb: num, speed_mhz: num, configured_mhz: num, manufacturer: str, part_number: str, serial: str })),
  }).nullable(),
  disks: list(z.object({ name: str, serial: str, media_type: str, bus_type: str, size_gb: num, health_status: str, operational: str })),
  battery: z.object({
    present: z.boolean(), name: str, charge_pct: num, status_code: num,
    design_mwh: num, full_charge_mwh: num, cycle_count: num, source: str,
  }).partial({ name: true, charge_pct: true, status_code: true, design_mwh: true, full_charge_mwh: true, cycle_count: true, source: true }).nullable(),
  gpu: list(z.object({ name: str, vram_mb: num, driver_version: str, driver_date: str, status: str, resolution: str })),
  network: list(z.object({ name: str, description: str, media: str, status: str, link_mbps: num, mac: str })),
  bluetooth: list(Device),
  camera: list(Device),
  audio: list(Device),
  touch: list(Device),
  touch_support: str.optional(),
  fingerprint: list(Device),
  drivers: list(z.object({ name: str, code: num, class: str })),
  os: z.object({
    caption: str, version: str, display_version: str, build: str, architecture: str, install_date: str,
    license_status: num, activated: z.boolean().nullable().optional().transform((v) => v ?? null),
    bios_vendor: str, bios_version: str, bios_date: str,
  }).nullable(),
  errors: z.record(z.string()).nullable().optional().transform((v) => v ?? {}),
});

export function parseReport(raw: unknown): HardwareReport {
  const r = ReportSchema.parse(raw);
  if (r.system) {
    r.system.serial = cleanId(r.system.serial);
    r.system.asset_tag = cleanId(r.system.asset_tag);
    r.system.board_serial = cleanId(r.system.board_serial);
    r.system.uuid = cleanId(r.system.uuid);
  }
  return r as HardwareReport;
}

export async function scanHardware(): Promise<HardwareReport> {
  // Dev/test only: a saved report lets the UI be exercised on a non-Windows machine.
  const fake = process.env.QC_FAKE_HARDWARE;
  if (fake && !powershellSupported()) {
    logger.warn(`[hardware] using fake report ${fake}`);
    return parseReport(JSON.parse(readFileSync(fake, 'utf8')));
  }
  const started = Date.now();
  const report = parseReport(await runScript('hardware'));
  logger.info(`[hardware] scan done in ${Date.now() - started}ms; section errors: ${JSON.stringify(report.errors)}`);
  return report;
}
