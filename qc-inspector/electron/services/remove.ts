// Clean-up after QC work, and "Finish and remove": deletes everything VeriSquire left on this PC,
// then the app itself (USB folder, single-file exe, or installed copy via its uninstaller).
import { app } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { logger } from './logger';

const PRINT_TMP = () => join(app.getPath('temp'), 'verisquire-print');
const OLD_PRINT_TMP = () => join(app.getPath('temp'), 'qc-inspector-print');
/** AppData folder of the app's older name (QC Inspector). */
const OLD_USER_DATA = () => join(app.getPath('appData'), 'QC Inspector');

/** Light clean-up on log out and on close: temporary print files only (saved reports stay). */
export function cleanTemp(reportsDir: string): void {
  for (const d of [PRINT_TMP(), OLD_PRINT_TMP()]) { try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
  try {
    for (const f of readdirSync(reportsDir)) if (/^print_\d+\.pdf$/.test(f)) rmSync(join(reportsDir, f), { force: true });
  } catch { /* ignore */ }
}

export type InstallKind = 'single-file' | 'usb-folder' | 'installed' | 'dev';

export function installKind(): InstallKind {
  if (!app.isPackaged) return 'dev';
  if (process.env.PORTABLE_EXECUTABLE_FILE) return 'single-file';
  const dir = dirname(process.execPath);
  if (readdirSync(dir).some((f) => /^Uninstall .*\.exe$/i.test(f))) return 'installed';
  return 'usb-folder';
}

/** Is this folder really our app folder? (never delete a random folder) */
function looksLikeAppFolder(dir: string): boolean {
  return existsSync(join(dir, basename(process.execPath))) && existsSync(join(dir, 'resources', 'app.asar'));
}

/** VeriSquire (or older QC Inspector) zips the user downloaded (Downloads folder, and the folder the app was unzipped into). */
function downloadedZips(): string[] {
  const places = new Set<string>();
  try { places.add(app.getPath('downloads')); } catch { /* ignore */ }
  if (app.isPackaged) { const d = dirname(process.execPath); places.add(dirname(d)); places.add(dirname(dirname(d))); }
  const out: string[] = [];
  for (const dir of places) {
    try { for (const f of readdirSync(dir)) if (/^(VeriSquire|QC[- ]Inspector).*\.zip$/i.test(f)) out.push(join(dir, f)); } catch { /* ignore */ }
  }
  return out;
}

const q = (p: string) => `"${p.replace(/"/g, '')}"`;

/**
 * Deletes all local data, then the app. Windows cannot delete a running exe, so a small hidden
 * script waits for this process to end and does the deleting; the app quits right after.
 */
export function finishAndRemove(paths: { dataDir: string; reportsDir: string }): void {
  const kind = installKind();
  const folders = [paths.dataDir, paths.reportsDir, PRINT_TMP(), app.getPath('userData'), app.getPath('logs'), OLD_PRINT_TMP(), OLD_USER_DATA()];
  logger.info(`[remove] finish and remove (${kind})`);

  if (process.platform !== 'win32' || kind === 'dev') {
    // dev / not Windows: delete the data only, keep the program
    for (const f of [paths.reportsDir, PRINT_TMP()]) { try { rmSync(f, { recursive: true, force: true }); } catch { /* ignore */ } }
    app.exit(0);
    return;
  }

  const lines = [
    '@echo off',
    ':wait',
    `tasklist /FI "PID eq ${process.pid}" 2>nul | find "${process.pid}" >nul && (timeout /t 1 /nobreak >nul & goto wait)`,
    'timeout /t 2 /nobreak >nul',
  ];
  // retry a few times: a launcher or antivirus may hold the files for a moment
  const del = (cmd: string) => { for (let i = 0; i < 5; i++) lines.push(`${cmd} 2>nul`, 'timeout /t 1 /nobreak >nul'); };

  if (kind === 'installed') {
    const dir = dirname(process.execPath);
    const un = readdirSync(dir).find((f) => /^Uninstall .*\.exe$/i.test(f));
    if (un) lines.push(`start "" /wait ${q(join(dir, un))} /S`);
  }
  for (const f of folders) del(`if exist ${q(f)} rmdir /s /q ${q(f)}`);
  // the downloaded zip(s): VeriSquire.zip, "VeriSquire (1).zip" ... in Downloads and next to the app folder
  for (const z of downloadedZips()) del(`if exist ${q(z)} del /f /q ${q(z)}`);
  if (kind === 'single-file') del(`if exist ${q(process.env.PORTABLE_EXECUTABLE_FILE!)} del /f /q ${q(process.env.PORTABLE_EXECUTABLE_FILE!)}`);
  if (kind === 'usb-folder') {
    const dir = dirname(process.execPath);
    if (looksLikeAppFolder(dir)) {
      lines.push(`cd /d ${q(tmpdir())}`);
      del(`if exist ${q(dir)} rmdir /s /q ${q(dir)}`);
      // "Extract All" makes Downloads\VeriSquire\VeriSquire: remove that outer folder too, only if now empty
      const parent = dirname(dir);
      if (/^(VeriSquire|QC-Inspector)/i.test(basename(parent))) lines.push(`rmdir ${q(parent)} 2>nul`);
    }
  }
  lines.push('(goto) 2>nul & del "%~f0"');

  const script = join(tmpdir(), `qc-remove-${process.pid}.cmd`);
  writeFileSync(script, lines.join('\r\n'), 'utf8');
  spawn('cmd.exe', ['/c', script], { detached: true, stdio: 'ignore', windowsHide: true, cwd: tmpdir() }).unref();
  app.exit(0);
}
