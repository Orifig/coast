// Makes the installed Windows app look like "Coast Agent" with the current logo, without a new download:
// code updates only replace src/, never the .exe, so the exe's own icon and name are patched here.
// 1. copy "<old>.exe" -> "Coast Agent.exe" next to it and give the copy the icon from src/icon.ico + the name
// 2. Desktop / Start menu shortcuts -> "Coast Agent.lnk" (old "Claude Agent.lnk" removed); a pinned taskbar
//    shortcut keeps its place but points at the new exe with the new icon
// 3. the caller restarts from the new exe once; on that run the old exe is deleted.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

export const BRAND = "Coast Agent";

const psq = (s) => String(s).replace(/'/g, "''");

/** Returns the new exe path when the app should restart from it now, else null. */
export async function rebrand({ execPath, srcDir, log = () => {} }) {
  if (process.platform !== "win32") return null;
  const dir = path.dirname(execPath);
  const target = path.join(dir, `${BRAND}.exe`);
  const icon = path.join(srcDir, "icon.ico");
  const marker = path.join(dir, "brand.txt");
  const want = crypto.createHash("sha256").update(fs.readFileSync(icon)).update(BRAND).digest("hex").slice(0, 16);
  const runningNew = path.resolve(execPath).toLowerCase() === path.resolve(target).toLowerCase();

  // Old exe left behind after the switch: remove it (only when nothing points at it any more).
  if (runningNew) {
    for (const name of fs.readdirSync(dir)) {
      if (/^claude agent\.exe$/i.test(name)) { try { fs.rmSync(path.join(dir, name)); log(`rebrand: removed old ${name}`); } catch {} }
    }
  }

  let done = "";
  try { done = fs.readFileSync(marker, "utf8").trim(); } catch {}
  if (done === want && fs.existsSync(target)) { shortcuts(target, icon, log); return runningNew ? null : target; } // started from an old shortcut: hop to the new exe
  if (runningNew) {
    // Running exe can't patch itself; shortcuts still get refreshed. (A later logo change needs a new step.)
    log("rebrand: already Coast Agent.exe (installer build); shortcuts refreshed");
    try { fs.writeFileSync(marker, want); } catch {} // don't redo this on every start
    shortcuts(target, icon, log);
    return null;
  }

  // Build the patched copy in a temp file, then move it into place.
  const source = execPath;
  const tmp = path.join(dir, `${BRAND}.new.exe`);
  try {
    const R = await import("./vendor/resedit/dist/index.js");
    const exe = R.NtExecutable.from(fs.readFileSync(source), { ignoreCert: true });
    const res = R.NtExecutableResource.from(exe);
    const ico = R.Data.IconFile.from(fs.readFileSync(icon));
    const g = R.Resource.IconGroupEntry.fromEntries(res.entries)[0];
    R.Resource.IconGroupEntry.replaceIconsForResource(res.entries, g ? g.id : 1, g ? g.lang : 1033, ico.icons.map((i) => i.data));
    const vi = R.Resource.VersionInfo.fromEntries(res.entries)[0];
    if (vi) {
      vi.setStringValues({ lang: 1033, codepage: 1200 }, { ProductName: BRAND, FileDescription: BRAND, CompanyName: "Ori", OriginalFilename: `${BRAND}.exe`, InternalName: BRAND });
      vi.outputToResourceEntries(res.entries);
    }
    res.outputResource(exe);
    const out = Buffer.from(exe.generate());
    if (out.length < fs.statSync(source).size * 0.9) throw new Error("patched exe looks too small");
    fs.writeFileSync(tmp, out);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    log(`rebrand: couldn't make ${BRAND}.exe (${e.message})`);
    return null;
  }

  try {
    fs.rmSync(target, { force: true });
    fs.renameSync(tmp, target);
  } catch (e) {
    log(`rebrand: couldn't place ${BRAND}.exe (${e.message})`);
    return null;
  }
  fs.writeFileSync(marker, want);
  shortcuts(target, icon, log);
  log(`rebrand: made ${BRAND}.exe with the new logo; restarting from it`);
  return target;
}

function shortcuts(exe, icon, log) {
  const dir = path.dirname(exe);
  const ps = `
$s = New-Object -ComObject WScript.Shell
$exe = '${psq(exe)}'; $dir = '${psq(dir)}'; $ico = '${psq(exe)},0'
foreach ($d in @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'))) {
  $old = Join-Path $d 'Claude Agent.lnk'; $new = Join-Path $d '${BRAND}.lnk'
  $had = (Test-Path $old) -or (Test-Path $new)
  if (-not $had) { continue }
  $l = $s.CreateShortcut($new); $l.TargetPath = $exe; $l.WorkingDirectory = $dir; $l.IconLocation = $ico; $l.Description = '${BRAND}'; $l.Save()
  if (Test-Path $old) { Remove-Item $old -Force }
}
$tb = Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar'
if (Test-Path $tb) {
  Get-ChildItem $tb -Filter *.lnk | ForEach-Object {
    $l = $s.CreateShortcut($_.FullName)
    if ($l.TargetPath -and ((Split-Path $l.TargetPath -Parent) -eq $dir)) { $l.TargetPath = $exe; $l.IconLocation = $ico; $l.Save() }
  }
}
`;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps], { windowsHide: true, encoding: "utf8", timeout: 15000 });
  if (r.status !== 0) log(`rebrand: shortcuts: ${(r.stderr || "").trim().slice(0, 200)}`);
  // Windows caches icons: ask Explorer to refresh them.
  spawnSync("ie4uinit.exe", ["-show"], { windowsHide: true, timeout: 5000 });
}
