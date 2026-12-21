// Bundles the Electron main + preload processes with esbuild.
import { build } from 'esbuild';
import { cpSync, mkdirSync } from 'node:fs';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  sourcemap: true,
  external: ['electron', 'better-sqlite3', 'pdf-to-printer'],
  logLevel: 'info',
  loader: { '.ps1': 'text' }, // the approved scripts are built into main.js
};

export async function buildMain() {
  await build({ ...common, entryPoints: ['electron/main.ts'], outfile: 'dist-electron/main.js', format: 'cjs' });
  await build({ ...common, entryPoints: ['electron/preload.ts'], outfile: 'dist-electron/preload.js', format: 'cjs' });
  // Approved PowerShell scripts ship next to main.js (whitelist lives in code).
  mkdirSync('dist-electron/powershell', { recursive: true });
  cpSync('electron/powershell', 'dist-electron/powershell', { recursive: true, filter: (p) => !p.endsWith('.ts') });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await buildMain();
}
