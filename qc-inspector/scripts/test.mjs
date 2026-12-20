// Bundles and runs the unit tests in plain Node (Electron modules stubbed).
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('.test-out', { recursive: true });
writeFileSync('.test-out/stub-log.js', 'const l={info(){},warn(){},error(){},initialize(){},transports:{file:{}}};module.exports=l;module.exports.default=l;');
for (const name of ['evaluate', 'advanced']) {
await build({
  entryPoints: [`test/${name}.test.ts`],
  outfile: `.test-out/${name}.test.cjs`,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  alias: { 'electron-log/main': './.test-out/stub-log.js' },
  external: ['electron'],
  logLevel: 'warning',
  loader: { '.ps1': 'text' },
});
execFileSync(process.execPath, [`.test-out/${name}.test.cjs`], { stdio: 'inherit' });
}
