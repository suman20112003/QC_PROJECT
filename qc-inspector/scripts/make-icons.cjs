// Renders build/icon.svg to build/icon.png (512) and build/icon.ico (256/64/48/32/16).
// Run once with: npx electron scripts/make-icons.cjs   (outputs are committed)
const { app, BrowserWindow } = require('electron');
const fs = require('fs'); const path = require('path');
const dir = path.join(__dirname, '..', 'build');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const src = path.join(dir, 'icon-src.png');
  const svg = fs.existsSync(src)
    ? `<img src="data:image/png;base64,${fs.readFileSync(src).toString('base64')}" style="width:512px;height:512px;display:block">`
    : fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8');
  const pngs = {};
  const w = new BrowserWindow({ width: 512, height: 512, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } });
  const tmp = path.join(app.getPath('temp'), 'qc-icon.html');
  fs.writeFileSync(tmp, `<html><body style="margin:0;background:transparent">${svg}</body></html>`);
  await w.loadFile(tmp);
  await new Promise((r) => setTimeout(r, 500));
  const img = await w.webContents.capturePage({ x: 0, y: 0, width: 512, height: 512 });
  for (const size of [512, 256, 64, 48, 32, 16]) pngs[size] = img.resize({ width: size, height: size, quality: 'best' }).toPNG();
  w.destroy();
  fs.writeFileSync(path.join(dir, 'icon.png'), pngs[512]);
  // ICO with PNG-compressed entries (supported since Windows Vista).
  const sizes = [256, 64, 48, 32, 16];
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  sizes.forEach((s, i) => {
    const e = 6 + i * 16;
    head.writeUInt8(s === 256 ? 0 : s, e); head.writeUInt8(s === 256 ? 0 : s, e + 1);
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(pngs[s].length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += pngs[s].length;
  });
  fs.writeFileSync(path.join(dir, 'icon.ico'), Buffer.concat([head, ...sizes.map((s) => pngs[s])]));
  console.log('icons written');
  app.quit();
});
