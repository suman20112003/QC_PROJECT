// electron-builder afterPack hook: writes the Get It Rent company details and the app icon
// into "QC Inspector.exe". Pure JavaScript (resedit), so it also works when building on a Mac,
// where electron-builder's own rcedit step is switched off (signAndEditExecutable: false).
const fs = require('fs');
const path = require('path');
const ResEdit = require('resedit');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const pkg = context.packager.appInfo;
  const exe = path.join(context.appOutDir, `${pkg.productFilename}.exe`);

  // Stop the build if any whitelisted PowerShell script is missing from the package.
  const runner = fs.readFileSync(path.join(__dirname, '..', 'electron', 'powershell', 'runner.ts'), 'utf8');
  const needed = [...runner.matchAll(/file: '([\w-]+\.ps1)'/g)].map((m) => m[1]);
  const psDir = path.join(context.appOutDir, 'resources', 'app.asar.unpacked', 'dist-electron', 'powershell');
  const missing = needed.filter((f) => !fs.existsSync(path.join(psDir, f)));
  if (!needed.length || missing.length) throw new Error(`PowerShell scripts missing from the package: ${missing.join(', ') || 'none found'}`);
  const version = pkg.version; // e.g. 0.8.0
  const [a, b, c] = version.split('.').map((n) => parseInt(n, 10) || 0);

  const image = ResEdit.NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(image);

  const icon = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.ico')));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const groupId = groups.length ? groups[0].id : 1;
  const lang = groups.length ? groups[0].lang : 1033;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, icon.icons.map((i) => i.data));

  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0] ?? ResEdit.Resource.VersionInfo.createEmpty();
  vi.setFileVersion(a, b, c, 0, 1033);
  vi.setProductVersion(a, b, c, 0, 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, {
    CompanyName: 'Get It Rent',
    FileDescription: 'QC Inspector by Get It Rent',
    ProductName: 'QC Inspector',
    LegalCopyright: `© ${new Date().getFullYear()} Get It Rent`,
    OriginalFilename: `${pkg.productFilename}.exe`,
    InternalName: 'QC Inspector',
    FileVersion: version,
    ProductVersion: version,
  });
  vi.outputToResourceEntries(res.entries);

  res.outputResource(image);
  fs.writeFileSync(exe, Buffer.from(image.generate()));
  console.log(`  • afterPack: Get It Rent details and icon written to ${path.basename(exe)}`);
};
