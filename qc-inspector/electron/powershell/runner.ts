// Runs ONLY the approved PowerShell scripts listed below. No user text ever
// reaches the command line: callers pass a script name from the whitelist.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { logger } from '../services/logger';

const SCRIPTS = {
  identity: { file: 'identity.ps1', timeoutMs: 20000 },
  hardware: { file: 'hardware.ps1', timeoutMs: 90000 }, // battery report + licensing can take a while
  health: { file: 'health.ps1', timeoutMs: 60000 },     // SMART counters + Wi-Fi networks
  thermal: { file: 'thermal.ps1', timeoutMs: 15000 },   // polled during the CPU stress test
  power: { file: 'power.ps1', timeoutMs: 20000 },       // charger + charging state
  brightness: { file: 'brightness.ps1', timeoutMs: 20000 },             // dim / brighten / restore
  brightness_watch: { file: 'brightness_watch.ps1', timeoutMs: 30000 }, // Fn brightness keys
} as const;

export type ScriptName = keyof typeof SCRIPTS;

export class PowerShellError extends Error {}

export function powershellSupported(): boolean {
  return process.platform === 'win32';
}

export function runScript(name: ScriptName): Promise<unknown> {
  const def = SCRIPTS[name];
  if (!def) return Promise.reject(new PowerShellError(`Script not allowed: ${String(name)}`));
  if (!powershellSupported()) return Promise.reject(new PowerShellError('PowerShell diagnostics need Windows'));

  // In the packaged app the scripts are unpacked from app.asar (powershell.exe cannot read inside it).
  const scriptPath = join(__dirname, 'powershell', def.file).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const ps = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { windowsHide: true, shell: false },
    );
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      ps.kill();
      reject(new PowerShellError(`${name} timed out after ${def.timeoutMs / 1000}s`));
    }, def.timeoutMs);

    ps.stdout.on('data', (d) => { out += d; if (out.length > 5_000_000) ps.kill(); });
    ps.stderr.on('data', (d) => { err += d; });
    ps.on('error', (e) => { clearTimeout(timer); reject(new PowerShellError(e.message)); });
    ps.on('close', (code) => {
      clearTimeout(timer);
      logger.info(`[ps] ${name} exit=${code} in ${Date.now() - started}ms`);
      if (code !== 0) return reject(new PowerShellError(`${name} failed: ${err.trim().slice(0, 500)}`));
      try {
        resolve(JSON.parse(out.trim()));
      } catch {
        reject(new PowerShellError(`${name} returned invalid JSON`));
      }
    });
  });
}
