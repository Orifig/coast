// Self-update for the packaged app (USB stick / installed copies; the home PC dev copy uses git).
// On start, if online: ask GitHub for the newest commit; if it's newer than this copy,
// download the code (small), check nothing big changed (dependencies), swap in the new
// src/ folder and restart. The code comes from our own update server on Vercel (update-server/), which only
// answers this app's Vercel AI Gateway key: no GitHub key in the app (the repo stays private).

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const UPDATE_SERVER = "https://claude-agent-updates.vercel.app";

export async function checkForUpdate({ appDir, tmpDir, token, log = () => {} }) {
  const headers = { Authorization: `Bearer ${token}`, "User-Agent": "claude-agent-updater" };
  const versionFile = path.join(appDir, "version.txt");
  const current = fs.existsSync(versionFile) ? fs.readFileSync(versionFile, "utf8").trim() : "";

  const res = await fetch(`${UPDATE_SERVER}/api/latest`, { headers, signal: AbortSignal.timeout(8000) });
  if (res.status === 401 || res.status === 404) return { status: "bad-key" };
  if (!res.ok) return { status: "offline" };
  const latest = (await res.json()).sha;
  if (!latest || latest === current) return { status: "up-to-date", sha: latest };

  // Download the code as a .tar.gz and unpack it with Windows' built-in tar.
  const tgz = await fetch(`${UPDATE_SERVER}/api/code`, { headers, signal: AbortSignal.timeout(60000) });
  if (!tgz.ok) return { status: "offline" };
  const got = tgz.headers.get("x-code-sha") || latest; // the server may have moved on since /latest
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  const file = path.join(tmpDir, "code.tar.gz");
  fs.writeFileSync(file, Buffer.from(await tgz.arrayBuffer()));
  const r = spawnSync("tar", ["-xzf", file, "-C", tmpDir], { windowsHide: true });
  if (r.status !== 0) return { status: "error", error: "couldn't unpack the update" };
  const root = fs.readdirSync(tmpDir).map((n) => path.join(tmpDir, n)).find((p) => fs.statSync(p).isDirectory());
  if (!root || !fs.existsSync(path.join(root, "src", "main.js"))) return { status: "error", error: "update looks incomplete" };

  // Bigger updates (new building blocks) need the full download.
  const deps = (p) => { try { return JSON.stringify(JSON.parse(fs.readFileSync(p, "utf8")).dependencies ?? {}); } catch { return ""; } };
  if (deps(path.join(root, "package.json")) !== deps(path.join(appDir, "package.json"))) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return { status: "needs-full-download", sha: latest };
  }

  // Swap in the new code: keep the old one as a backup until the copy is complete.
  const src = path.join(appDir, "src");
  const backup = path.join(appDir, "src.old");
  fs.rmSync(backup, { recursive: true, force: true });
  // back up only the code: the films (ui/media, 100+ MB) aren't in updates and stay where they are
  // (copying them made updates crawl on USB sticks, and closing Coast mid-copy left a broken app)
  const notMedia = (p) => !p.replace(/\\/g, "/").includes("/ui/media/");
  fs.cpSync(src, backup, { recursive: true, filter: notMedia });
  try {
    fs.cpSync(path.join(root, "src"), src, { recursive: true, force: true });
    fs.writeFileSync(versionFile, got);
  } catch (e) {
    fs.cpSync(backup, src, { recursive: true, force: true }); // put the old code back (films were never touched)
    return { status: "error", error: e.message };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  fs.rmSync(backup, { recursive: true, force: true });
  log(`updated ${current.slice(0, 7) || "?"} -> ${got.slice(0, 7)}`);
  return { status: "updated", sha: got };
}
