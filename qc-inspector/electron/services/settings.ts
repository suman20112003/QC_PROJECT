import { app } from 'electron';
import { accessSync, constants, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { Settings } from '../../shared/types';
import { logger } from './logger';

export const DEFAULT_SERVER_URL = 'https://erp.getitrent.com/api/qc/index.php';

/**
 * Portable build: electron-builder sets PORTABLE_EXECUTABLE_DIR, so settings.json
 * and the offline queue live next to the .exe (they travel on the USB stick).
 * Installed build: they live in the user's AppData folder.
 */
export function dataDir(): string {
  const dir = process.env.PORTABLE_EXECUTABLE_DIR
    ? join(process.env.PORTABLE_EXECUTABLE_DIR, 'qc-inspector-data')
    : folderNextToExe() ?? app.getPath('userData');
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Zip / USB build: if a "qc-inspector-data" folder sits next to the .exe, keep everything there,
 * so the offline login, test list and unsent results travel with the folder to a laptop with no internet.
 */
function folderNextToExe(): string | null {
  if (!app.isPackaged) return null;
  const dir = join(dirname(process.execPath), 'qc-inspector-data');
  try {
    if (!existsSync(dir)) return null;
    accessSync(dir, constants.W_OK);
    return dir;
  } catch {
    return null; // read-only location: fall back to AppData
  }
}

const FileSchema = z.object({
  serverUrl: z.string().url().optional(),
  ssdTestMb: z.number().int().min(64).max(4096).optional(),
  company: z.string().max(60).optional(),
}).passthrough();
export const SSD_SIZES = [128, 256, 512, 1024];

function settingsPath(): string {
  return join(dataDir(), 'settings.json');
}

export function normalizeServerUrl(raw: string): string {
  const url = new URL(raw.trim());
  const isLocal = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(isLocal && url.protocol === 'http:')) {
    throw new Error('Server address must start with https://');
  }
  return url.toString().replace(/\/+$/, '');
}

function readFile(): z.infer<typeof FileSchema> {
  const path = settingsPath();
  if (!existsSync(path)) return {};
  try {
    return FileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch (e) {
    logger.warn('settings.json ignored:', (e as Error).message);
    return {};
  }
}

export function loadSettings(): Settings {
  const f = readFile();
  let serverUrl = DEFAULT_SERVER_URL;
  try { if (f.serverUrl) serverUrl = normalizeServerUrl(f.serverUrl); } catch (e) { logger.warn('serverUrl ignored:', (e as Error).message); }
  return {
    serverUrl,
    portable: Boolean(process.env.PORTABLE_EXECUTABLE_DIR) || folderNextToExe() !== null,
    settingsPath: settingsPath(),
    ssdTestMb: f.ssdTestMb ?? 256,
    company: f.company?.trim() || 'GetItRent',
    reportsDir: join(app.getPath('documents'), 'QC Reports'),
    dataDir: dataDir(),
  };
}

function save(patch: Record<string, unknown>): Settings {
  writeFileSync(settingsPath(), JSON.stringify({ ...readFile(), ...patch }, null, 2), 'utf8');
  return loadSettings();
}

export function saveServerUrl(raw: string): Settings {
  return save({ serverUrl: normalizeServerUrl(raw) });
}

export function saveSsdTestMb(mb: number): Settings {
  if (!SSD_SIZES.includes(mb)) throw new Error('Choose 128, 256, 512 or 1024 MB');
  return save({ ssdTestMb: mb });
}
