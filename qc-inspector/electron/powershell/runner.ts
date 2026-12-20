// Runs ONLY the approved PowerShell scripts listed below. No user text ever
// reaches the command line: callers pass a script name from the whitelist.
import { spawn } from 'node:child_process';
import { logger } from '../services/logger';

// The script text is built into main.js (esbuild text loader), so nothing has to be read from disk:
// antivirus that removes .ps1 files from the temp folder cannot break the app.
import identityPs1 from './identity.ps1';
import hardwarePs1 from './hardware.ps1';
import healthPs1 from './health.ps1';
import thermalPs1 from './thermal.ps1';
import powerPs1 from './power.ps1';
import brightnessPs1 from './brightness.ps1';
import brightnessWatchPs1 from './brightness_watch.ps1';
import fingerprintPs1 from './fingerprint.ps1';

const SCRIPTS = {
  identity: { file: 'identity.ps1', text: identityPs1, timeoutMs: 20000 },
  hardware: { file: 'hardware.ps1', text: hardwarePs1, timeoutMs: 90000 }, // battery report + licensing can take a while
  health: { file: 'health.ps1', text: healthPs1, timeoutMs: 60000 },     // SMART counters + Wi-Fi networks
  thermal: { file: 'thermal.ps1', text: thermalPs1, timeoutMs: 15000 },   // polled during the CPU stress test
  power: { file: 'power.ps1', text: powerPs1, timeoutMs: 20000 },       // charger + charging state
  brightness: { file: 'brightness.ps1', text: brightnessPs1, timeoutMs: 20000 },             // dim / brighten / restore
  brightness_watch: { file: 'brightness_watch.ps1', text: brightnessWatchPs1, timeoutMs: 30000 }, // Fn brightness keys
  fingerprint: { file: 'fingerprint.ps1', text: fingerprintPs1, timeoutMs: 45000 },        // touch the reader (no set-up)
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

  return new Promise((resolve, reject) => {
    const started = Date.now();
    // The script is sent on stdin and run as one script block (no file on disk, no user text).
    const ps = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-Command',
        '$s = [Console]::In.ReadToEnd(); & ([scriptblock]::Create($s))'],
      { windowsHide: true, shell: false },
    );
    ps.stdin.on('error', () => undefined);
    ps.stdin.end(def.text);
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
