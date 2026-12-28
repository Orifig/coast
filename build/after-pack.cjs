// Give the Windows .exe the Coast icon and name (no Wine needed).
const fs = require("node:fs");
const path = require("node:path");
module.exports = async function afterPack(ctx) {
  const ResEdit = await import(path.join(__dirname, "node_modules/resedit/dist/index.js")).catch(() => import("resedit"));
  const R = ResEdit.default ?? ResEdit;
  const exePath = path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.exe`);
  const exe = R.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = R.NtExecutableResource.from(exe);
  const ico = R.Data.IconFile.from(fs.readFileSync(path.join(ctx.packager.projectDir, "src/icon.ico")));
  const groups = R.Resource.IconGroupEntry.fromEntries(res.entries);
  const g = groups[0];
  R.Resource.IconGroupEntry.replaceIconsForResource(res.entries, g ? g.id : 1, g ? g.lang : 1033, ico.icons.map((i) => i.data));
  const vi = R.Resource.VersionInfo.fromEntries(res.entries)[0];
  if (vi) {
    vi.setStringValues({ lang: 1033, codepage: 1200 }, { ProductName: "Coast Agent", FileDescription: "Coast Agent", CompanyName: "Ori", OriginalFilename: "Coast Agent.exe" });
    vi.outputToResourceEntries(res.entries);
  }
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log("  • icon + name set on", path.basename(exePath));
};
