// Runs Claude's computer actions on the real Windows screen.
// Claude sees a downscaled screenshot; every coordinate it sends is in that
// screenshot's pixel space, and we scale it back to real screen pixels.

import { spawn } from "node:child_process";

function launchDetached(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: false });
    p.once("error", reject);
    p.once("spawn", () => { p.unref(); resolve("OK"); });
  });
}
import { createInterface } from "node:readline";
import { comboToVks, modifiersToVks } from "./keys.js";

const MAC = process.platform === "darwin";
/** The shortcut key: Cmd on a Mac, Ctrl on Windows ("ctrl+l" -> "cmd+l"). */
export const MOD = MAC ? "cmd" : "ctrl";
/** What the helper is called in the log and in errors ("Windows control helper stopped" on a Mac confused everyone). */
export const HELPER = MAC ? "Mac control helper" : "Windows control helper";
const MAX_W = 1120;
const MAX_H = 700;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function fitSize(w, h, maxW = MAX_W, maxH = MAX_H) {
  const scale = Math.min(1, maxW / w, maxH / h);
  return { scale, outW: Math.max(1, Math.round(w * scale)), outH: Math.max(1, Math.round(h * scale)) };
}

// Talks to winctl.ps1 over stdin/stdout, one JSON line each way.
export class WinHost {
  constructor(scriptPath) {
    this.scriptPath = scriptPath;
    this.nextId = 1;
    this.pending = new Map();
    this.ready = null;
  }

  start() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      // Windows: PowerShell helper (winctl.ps1). Mac: the JavaScript-for-Automation twin (macctl.js), built into macOS.
      const proc = process.platform === "darwin"
        ? spawn("/usr/bin/osascript", ["-l", "JavaScript", this.scriptPath.replace(/winctl\.ps1$/, "macctl.js")], { stdio: ["pipe", "pipe", "pipe"] })
        : spawn(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", this.scriptPath],
          { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
        );
      this.proc = proc;
      let stderr = "";
      proc.stderr.on("data", (d) => { stderr += d.toString(); });
      proc.on("error", (e) => reject(e));
      proc.on("exit", (code) => {
        const err = new Error(`${HELPER} stopped (code ${code}). ${stderr.slice(-400)}`);
        this.onLog?.(err.message);
        if (this.proc === proc || this.proc === null) {
          for (const p of this.pending.values()) p.reject(err);
          this.pending.clear();
          if (this.proc === proc) { this.ready = null; this.proc = null; }
        }
        reject(err);
      });
      const rl = createInterface({ input: proc.stdout });
      rl.on("line", (line) => {
        let msg;
        try { msg = JSON.parse(line.replace(/^﻿/, "")); } catch { return; }
        if (msg.id === 0) {
          const [w, h] = String(msg.data).split("x").map(Number);
          resolve({ width: w, height: h });
          return;
        }
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.ok) p.resolve(msg.data);
        else p.reject(new Error(msg.error || "Unknown error"));
      });
    });
    return this.ready;
  }

  async send(cmd, args = {}) {
    await this.start();
    if (!this.proc) await this.start();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // A stuck helper would block every later action: restart it.
        this.restart(`it didn't answer (${cmd})`);
        reject(new Error(`The ${HELPER} didn't answer (${cmd}); restarted it.`));
      }, cmd === "type" || cmd === "combo" ? 60000 : cmd === "uifind" || cmd === "tabs" ? 6000 : 20000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.proc.stdin.write(JSON.stringify({ id, cmd, ...args }) + "\n");
    });
  }

  restart(why) {
    this.onLog?.(`${HELPER} restarted: ${why}`);
    const proc = this.proc;
    this.ready = null;
    this.proc = null;
    try { proc?.kill(); } catch {}
  }

  stop() {
    try { this.proc?.kill(); } catch {}
  }
}

export class Computer {
  constructor(host) {
    this.host = host;
    // Reading buttons from slow apps can take a while: do it in a second helper
    // so the mouse and keyboard never wait for it.
    this.uiHost = host.scriptPath ? new WinHost(host.scriptPath) : host;
    this.screen = null;
  }

  async init() {
    this.screen = await this.host.start();
    this.fit = fitSize(this.screen.width, this.screen.height);
    return { ...this.screen, ...this.fit };
  }

  // screenshot-space -> real pixels
  toReal([x, y]) {
    const { scale } = this.fit;
    const rx = Math.round(Number(x) / scale);
    const ry = Math.round(Number(y) / scale);
    return [
      Math.min(Math.max(rx, 0), this.screen.width - 1),
      Math.min(Math.max(ry, 0), this.screen.height - 1),
    ];
  }

  toShot([x, y]) {
    const { scale } = this.fit;
    return [Math.round(x * scale), Math.round(y * scale)];
  }

  async screenshot() {
    if (!this.screen) await this.init();
    return this.host.send("screenshot", {
      x: 0, y: 0, w: this.screen.width, h: this.screen.height,
      outW: this.fit.outW, outH: this.fit.outH,
    });
  }

  async zoom(region) {
    if (!Array.isArray(region) || region.length !== 4) throw new Error("zoom needs region [x0, y0, x1, y1]");
    const [x0, y0] = this.toReal([Math.min(region[0], region[2]), Math.min(region[1], region[3])]);
    const [x1, y1] = this.toReal([Math.max(region[0], region[2]), Math.max(region[1], region[3])]);
    const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
    // Show the region as large as a normal screenshot (enlarging small regions).
    const s = Math.min(this.fit.outW / w, this.fit.outH / h);
    const outW = Math.max(1, Math.round(w * s));
    const outH = Math.max(1, Math.round(h * s));
    return this.host.send("screenshot", { x: x0, y: y0, w, h, outW, outH });
  }

  async moveTo(coord) {
    const [x, y] = this.toReal(coord);
    await this.host.send("move", { x, y });
  }

  async withModifiers(text, fn) {
    const mods = modifiersToVks(text);
    if (mods.length) await this.host.send("keysDown", { vks: mods });
    try { await fn(); } finally {
      if (mods.length) await this.host.send("keysUp", { vks: mods });
    }
  }

  async click(input, button, count) {
    if (input.coordinate) await this.moveTo(input.coordinate);
    await sleep(30);
    await this.withModifiers(input.text, () => this.host.send("click", { button, count }));
  }

  /** A sharp JPEG of the whole screen (for Gemini quick clicks): { data, width, height } in its own pixels. */
  async sharpShot(maxW = 1440, q = 88) {
    if (!this.screen) await this.init();
    const k = Math.min(1, maxW / this.screen.width);
    const outW = Math.round(this.screen.width * k), outH = Math.round(this.screen.height * k);
    const data = await this.host.send("frame", { w: this.screen.width, h: this.screen.height, outW, outH, q });
    return { data, width: outW, height: outH, media: "image/jpeg" };
  }

  /** Convert a point in a sharpShot (width x height) to screenshot coordinates for run("left_click"). */
  shotFrom(x, y, width) {
    const real = this.screen.width / width;
    return [Math.round(x * real * this.fit.scale), Math.round(y * real * this.fit.scale)];
  }

  /** The window in front: { Name (process), Title }. */
  async activeWindow() {
    return this.host.send("activewindow");
  }

  async listApps() {
    const data = await this.host.send("apps");
    return Array.isArray(data) ? data : data ? [data] : [];
  }

  /** Named controls in the active window, positions in screenshot pixels. query "Save|Retry" = any of them; text: also plain text/progress. */
  async findUi(query = "", max = 40, { text = false } = {}) {
    if (!this.screen) await this.init();
    const data = await this.uiHost.send("uifind", text ? { query, max, text: true } : { query, max });
    const list = Array.isArray(data) ? data : data ? [data] : [];
    return list.map((e) => {
      const [x, y] = this.toShot([e.x, e.y]);
      return { name: e.name, type: e.type, x, y };
    }).filter((e) => e.x >= 0 && e.y >= 0 && e.x < this.fit.outW && e.y < this.fit.outH);
  }

  /** Where the real mouse pointer is, in real screen pixels (Mac: points). */
  async cursorReal() {
    const [x, y] = String(await this.host.send("cursor")).split(",").map(Number);
    return { x, y };
  }

  /** The control under a real screen point: { name, type, help, value, parent, app, x, y, w, h } (real pixels). */
  async uiAt(x, y) {
    if (!this.screen) await this.init();
    return (await this.uiHost.send("uiat", { x: Math.round(x), y: Math.round(y) })) ?? { name: "" };
  }

  /** A PNG of the area around a real screen point (w x h real pixels, kept inside the screen), not scaled. */
  async cropAround(x, y, w = 520, h = 340) {
    if (!this.screen) await this.init();
    w = Math.min(w, this.screen.width); h = Math.min(h, this.screen.height);
    const left = Math.max(0, Math.min(this.screen.width - w, Math.round(x - w / 2)));
    const top = Math.max(0, Math.min(this.screen.height - h, Math.round(y - h / 2)));
    const data = await this.host.send("screenshot", { x: left, y: top, w, h, outW: w, outH: h });
    return { data, left, top, w, h, px: Math.round(x - left), py: Math.round(y - top) };
  }

  /**
   * Wait for the screen to change and then settle (for waits in apps that don't list their text).
   * "changed" | "unchanged" | "settled" (no live view: just waited for a still screen).
   */
  async screenChange(timeoutMs = 8000, signal) {
    if (!this.live?.running) { await this.settle(Math.max(600, Math.min(timeoutMs, 3000))); return "settled"; }
    const start = this.live.frames.at(-1)?.data;
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      if (signal?.aborted) return "unchanged";
      const f = await this.live.nextAfter(Date.now(), Math.min(500, Math.max(50, timeoutMs - (Date.now() - t0))));
      if (f && f.data !== start) { await this.settleLive(1500); return "changed"; }
    }
    return "unchanged";
  }

  async listWindows() {
    const data = await this.host.send("windows");
    return Array.isArray(data) ? data : data ? [data] : [];
  }

  /** Close an app's windows by (part of) its name. Returns how many were closed. */
  async closeApp(name) { return Number(await this.host.send("closeapp", { name })) || 0; }

  async defaultBrowser() {
    const b = await this.host.send("defaultbrowser");
    return b && b.Exe ? { name: b.Name || "your browser", exe: b.Exe } : null;
  }

  // Opening apps goes straight through Windows (not the helper), so a slow app can never freeze anything.
  launchExe(path) { return MAC ? launchDetached("/usr/bin/open", [path]) : launchDetached(path, []); }

  launchApp(appId) {
    if (MAC) return launchDetached("/usr/bin/open", [appId]); // appId = the .app path
    return /\.lnk$/i.test(appId) ? launchDetached("explorer.exe", [appId]) : launchDetached("explorer.exe", [`shell:AppsFolder\\${appId}`]);
  }

  /** Open a web address in the default browser. (Explorer opens File Explorer for addresses with "?" in them, so never use it.) */
  openUrl(url, browserExe) {
    if (!/^https?:\/\//i.test(url)) throw new Error("Only web addresses can be opened.");
    if (MAC) return launchDetached("/usr/bin/open", [url]);
    if (browserExe) return launchDetached(browserExe, [url]);
    return launchDetached("rundll32.exe", ["url.dll,FileProtocolHandler", url]); // Windows' own "open this link" handler
  }

  /** An app link like spotify:search:miguel (opens the desktop app, not the browser). Only known app schemes. */
  openAppLink(uri) {
    if (!/^spotify:[A-Za-z0-9:%._~+-]+$/.test(uri)) throw new Error("Only Spotify app links can be opened.");
    if (MAC) return launchDetached("/usr/bin/open", [uri]);
    return launchDetached("rundll32.exe", ["url.dll,FileProtocolHandler", uri]);
  }

  /** A current look at the screen: from the live view when running (instant), else a fresh capture. */
  async look({ fresh = true } = {}) {
    if (this.live?.running) {
      const f = fresh ? await this.live.nextAfter(Date.now(), 1200) : this.live.latest();
      if (f) return { data: f.data, media: "image/jpeg" };
    }
    return { data: await this.screenshot(), media: "image/png" };
  }

  /** Wait until the live view shows the same picture twice in a row (page done loading). */
  async settleLive(maxMs) {
    // Fast: one new frame after the last action is usually enough. Only if the page
    // is visibly still changing, wait for it a little (never more than maxMs).
    const t0 = Date.now();
    const since = Math.max(this.lastActionAt || 0, t0 - 50);
    let f = await this.live.nextAfter(since, 400);
    let prev = this.live.frames.at(-2)?.data;
    while (f && f.data !== prev && Date.now() - t0 < maxMs) {
      prev = f.data;
      f = await this.live.nextAfter(Date.now(), 250);
    }
  }

  /** Keep pressing a pattern of keys in the background (games), until stopped or time runs out. */
  startAutoKeys(keys, intervalMs = 90, seconds = 30) {
    this.stopAutoKeys();
    const combos = keys.map((k) => comboToVks(k)); // validates key names up front
    const until = Date.now() + Math.min(180, Math.max(1, seconds)) * 1000;
    const run = { stopped: false, presses: 0 };
    this.autoRun = run;
    (async () => {
      let i = 0;
      while (!run.stopped && Date.now() < until) {
        try { await this.host.send("combo", { vks: combos[i % combos.length], repeat: 1 }); } catch {}
        run.presses++; i++;
        await sleep(Math.max(25, intervalMs));
      }
      if (this.autoRun === run) this.autoRun = null;
    })();
    return run;
  }

  stopAutoKeys() {
    if (this.autoRun) { this.autoRun.stopped = true; const n = this.autoRun.presses; this.autoRun = null; return n; }
    return 0;
  }

  /** Wait until the screen stops changing (page loaded), at most maxMs. */
  async settle(maxMs = 2500) {
    if (!this.screen) await this.init();
    const t0 = Date.now();
    let prev = null, same = 0;
    while (Date.now() - t0 < maxMs) {
      const tiny = await this.host.send("screenshot", { x: 0, y: 0, w: this.screen.width, h: this.screen.height, outW: 96, outH: 54 }).catch(() => null);
      if (tiny && tiny === prev) { if (++same >= 1) break; } else same = 0;
      prev = tiny;
      await sleep(200);
    }
    return Date.now() - t0;
  }

  // Run one member of the computer toolset. Returns a tool_result content array.
  async run(name, input = {}) {
    if (!this.screen) await this.init();
    const ok = [{ type: "text", text: "OK" }];
    const image = (b64) => [{ type: "image", source: { type: "base64", media_type: "image/png", data: b64 } }];

    switch (name) {
      case "screenshot": {
        if (this.live?.running) {
          // One frame taken after the last action (and a stable page) is all Claude needs: don't wait for yet another.
          if (!this.autoRun) await this.settleLive(500);
          const latest = this.live.latest();
          const f = latest && latest.t0 > (this.lastActionAt || 0) ? { data: latest.data, media: "image/jpeg" } : await this.look();
          return [{ type: "image", source: { type: "base64", media_type: f.media, data: f.data } }];
        }
        if (!this.autoRun) await this.settle(1800); // let pages finish loading first (not while a game is running)
        return image(await this.screenshot());
      }
      case "zoom":
        return image(await this.zoom(input.region));
      case "left_click": await this.click(input, "left", 1); break;
      case "right_click": await this.click(input, "right", 1); break;
      case "middle_click": await this.click(input, "middle", 1); break;
      case "double_click": await this.click(input, "left", 2); break;
      case "triple_click": await this.click(input, "left", 3); break;
      case "left_click_drag": {
        if (!input.start_coordinate || !input.coordinate) throw new Error("left_click_drag needs start_coordinate and coordinate");
        await this.withModifiers(input.text, async () => {
          const [sx, sy] = this.toReal(input.start_coordinate);
          const [ex, ey] = this.toReal(input.coordinate);
          await this.host.send("move", { x: sx, y: sy });
          await sleep(50);
          await this.host.send("button", { button: "left", down: true });
          const steps = 12;
          for (let i = 1; i <= steps; i++) {
            await this.host.send("move", {
              x: Math.round(sx + ((ex - sx) * i) / steps),
              y: Math.round(sy + ((ey - sy) * i) / steps),
            });
            await sleep(15);
          }
          await this.host.send("button", { button: "left", down: false });
        });
        break;
      }
      case "mouse_move": await this.moveTo(input.coordinate); break;
      case "left_mouse_down": await this.host.send("button", { button: "left", down: true }); break;
      case "left_mouse_up": await this.host.send("button", { button: "left", down: false }); break;
      case "cursor_position": {
        const [x, y] = String(await this.host.send("cursor")).split(",").map(Number);
        const [sx, sy] = this.toShot([x, y]);
        return [{ type: "text", text: `[${sx}, ${sy}]` }];
      }
      case "scroll": {
        const dir = input.scroll_direction;
        const amount = Math.max(1, Math.min(50, Number(input.scroll_amount) || 3));
        const map = { up: [amount, false], down: [-amount, false], right: [amount, true], left: [-amount, true] };
        if (!map[dir]) throw new Error(`Unknown scroll_direction: ${dir}`);
        if (input.coordinate) await this.moveTo(input.coordinate);
        const [clicks, horizontal] = map[dir];
        await this.withModifiers(input.text, () => this.host.send("scroll", { clicks, horizontal }));
        break;
      }
      case "type": {
        const text = String(input.text ?? "");
        await this.host.send("type", { b64: Buffer.from(text, "utf8").toString("base64") });
        break;
      }
      case "key": {
        const repeat = Math.max(1, Math.min(100, Number(input.repeat) || 1));
        await this.host.send("combo", { vks: comboToVks(input.text), repeat });
        break;
      }
      case "hold_key": {
        const vks = comboToVks(input.text);
        const secs = Math.max(0, Math.min(300, Number(input.duration) || 0));
        await this.host.send("keysDown", { vks });
        try { await sleep(secs * 1000); } finally { await this.host.send("keysUp", { vks }); }
        break;
      }
      case "wait": {
        // Don't sit idle for a fixed time: continue as soon as the screen stops changing.
        const secs = Math.max(0, Math.min(10, Number(input.duration) || 1));
        if (this.autoRun) await sleep(Math.min(2000, secs * 1000)); // a running game never "settles"
        else if (this.live?.running) await this.settleLive(Math.min(500, secs * 1000)); // short: the next look waits for the page anyway
        else await this.settle(Math.max(600, secs * 1000));
        break;
      }
      default:
        throw new Error(`Unsupported computer action: ${name}`);
    }
    this.lastActionAt = Date.now();
    // Give the screen a moment to react after clicks and scrolls (not after keys: games need speed).
    if (!["key", "type", "hold_key", "wait", "mouse_move", "left_mouse_down", "left_mouse_up"].includes(name)) await sleep(120);
    return ok;
  }
}

/**
 * Live view: grabs the screen a few times a second into a small in-memory ring
 * (last ~5 seconds). Nothing is written to disk; old frames are simply overwritten.
 * Claude gets the newest frame instantly, plus a couple of earlier ones for context.
 */
export class LiveView {
  constructor(computer, scriptPath) {
    this.computer = computer;
    this.host = new WinHost(scriptPath); // its own helper, so capturing never delays clicks
    this.frames = []; // [{ t, t0, data }]
    this.keepMs = 15000; // Ori: always the last 15 seconds
    this.fps = 5;        // a frame every 200 ms
    this.running = false;
  }

  start() {
    if (this.running) return;
    this.running = true;
    (async () => {
      while (this.running) {
        const t0 = Date.now();
        try {
          if (!this.computer.screen) await this.computer.init();
          const { width, height } = this.computer.screen;
          const { outW, outH } = this.computer.fit;
          const data = await this.host.send("frame", { w: width, h: height, outW, outH, q: 70 });
          const now = Date.now();
          const last = this.frames.at(-1);
          // Same picture as before: just mark it as still current (saves memory, and "what changed" stays easy).
          if (last && last.data === data) { last.t = now; last.t0 = t0; last.same = (last.same ?? 0) + 1; }
          else this.frames.push({ t: now, t0, data, since: t0 }); // t0 = when the capture started
          while (this.frames.length && now - this.frames[0].t > this.keepMs) this.frames.shift();
          this.waiters = (this.waiters ?? []).filter((w) => (w.after < t0 ? (w.resolve(this.frames.at(-1)), false) : true));
        } catch {
          await sleep(1000);
        }
        await sleep(Math.max(30, 1000 / this.fps - (Date.now() - t0)));
      }
    })();
  }

  stop() { this.running = false; this.frames = []; }

  setFps(fps) { this.fps = Math.max(1, Math.min(10, fps)); }

  latest(maxAgeMs = 600) {
    const f = this.frames.at(-1);
    return f && Date.now() - f.t <= maxAgeMs ? f : null;
  }

  /** The next frame captured after time t (or null after timeoutMs). */
  nextAfter(t = Date.now(), timeoutMs = 1200) {
    const f = this.frames.at(-1);
    if (f && (f.t0 ?? f.t) > t) return Promise.resolve(f); // captured entirely after t
    return new Promise((resolve) => {
      const w = { after: t, resolve };
      (this.waiters ??= []).push(w);
      setTimeout(() => { this.waiters = this.waiters.filter((x) => x !== w); resolve(null); }, timeoutMs);
    });
  }

  /** Frames from about 1 s and 2 s ago, oldest first (for "what just happened"). */
  /**
   * What happened on screen lately, for the start of a task: up to 3 earlier pictures from the last 15 s,
   * only moments when the screen actually changed (each kept frame is a different picture), at least 1.5 s apart.
   */
  history(max = 3) {
    const now = Date.now();
    const older = this.frames.filter((f) => now - f.t > 600); // the current picture is sent separately
    const out = [];
    for (let i = older.length - 1; i >= 0 && out.length < max; i--) {
      const f = older[i];
      if (!out.length || (out.at(-1).since ?? out.at(-1).t) - (f.since ?? f.t) >= 1500) out.push(f);
    }
    return out.reverse();
  }

  /** The picture that was on screen `secondsAgo` seconds ago (up to 15 s back), or null. */
  at(secondsAgo) {
    const want = Date.now() - secondsAgo * 1000;
    let best = null;
    for (const f of this.frames) if ((f.since ?? f.t0) <= want) best = f;
    return best ?? this.frames[0] ?? null;
  }
}
