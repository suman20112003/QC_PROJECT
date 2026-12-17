import { hostname } from 'node:os';
import { z } from 'zod';
import type { Identity } from '../../shared/types';
import { powershellSupported, runScript } from '../powershell/runner';
import { logger } from '../services/logger';

// Values BIOS/boards report when the maker never filled them in.
const JUNK = new Set([
  'to be filled by o.e.m.', 'to be filled by oem', 'default string', 'system serial number', 'not applicable',
  'none', 'n/a', 'na', '0', 'oem', 'invalid', 'chassis serial number', 'base board serial number', 'no asset tag',
  'asset tag', 'asset-1234567890', '03000200-0400-0500-0006-000700080009',
  'ffffffff-ffff-ffff-ffff-ffffffffffff', '00000000-0000-0000-0000-000000000000',
]);

export function cleanId(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (s.length < 3 || JUNK.has(s.toLowerCase()) || /^(.)\1+$/.test(s)) return null;
  return s;
}

// Win32_SystemEnclosure.ChassisTypes that mean a portable machine.
const LAPTOP_CHASSIS = new Set([8, 9, 10, 11, 12, 14, 18, 21, 30, 31, 32]);

const Raw = z.object({
  asset_tag: z.string().nullable().optional(),
  serial: z.string().nullable().optional(),
  board_serial: z.string().nullable().optional(),
  uuid: z.string().nullable().optional(),
  manufacturer: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  chassis_types: z.union([z.array(z.number()), z.number()]).optional(),
  pc_system_type: z.number().optional(),
  has_battery: z.boolean().optional(),
  machine_name: z.string().nullable().optional(),
});

export async function detectIdentity(): Promise<Identity> {
  const empty: Identity = {
    supported: false, asset_tag: null, serial: null, board_serial: null, uuid: null,
    manufacturer: null, model: null, chassis: null, machine_name: hostname(),
  };
  if (!powershellSupported()) return { ...empty, error: 'Automatic detection works on Windows only. Enter the asset code.' };

  try {
    const r = Raw.parse(await runScript('identity'));
    const chassisList = r.chassis_types === undefined ? [] : Array.isArray(r.chassis_types) ? r.chassis_types : [r.chassis_types];
    const isLaptop = chassisList.some((c) => LAPTOP_CHASSIS.has(c)) || r.pc_system_type === 2 || r.has_battery === true;
    return {
      supported: true,
      asset_tag: cleanId(r.asset_tag),
      serial: cleanId(r.serial),
      board_serial: cleanId(r.board_serial),
      uuid: cleanId(r.uuid),
      manufacturer: cleanId(r.manufacturer),
      model: cleanId(r.model),
      chassis: isLaptop ? 'LAPTOP' : 'DESKTOP',
      machine_name: r.machine_name || hostname(),
    };
  } catch (e) {
    logger.error('[identity]', (e as Error).message);
    return { ...empty, supported: true, error: `Could not read machine IDs: ${(e as Error).message}` };
  }
}
