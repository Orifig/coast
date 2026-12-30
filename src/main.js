import os from "node:os";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { app, BrowserWindow, ipcMain, globalShortcut, screen, safeStorage, session, systemPreferences, clipboard, dialog, shell } from "electron";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { Agent, StoppedError, MODELS, DEFAULT_MODEL, FAST_MODEL, costOf } from "./agent.js";
import { Computer, WinHost, LiveView, MOD } from "./computer.js";
import { Vault } from "./vault.js";
import { UPDATE_SERVER, checkForUpdate } from "./updater.js";
import { mergeInstallSettings, packKeys, takeKeys, storeKeys, HANDOFF_ENV, usbSettings, KEY_FIELDS, OLD_KEY_FIELDS } from "./install.js";
import { comboToVks } from "./keys.js";
import { isDictationStart, isDictationEnd, dictationPieces } from "./quick.js";
import { parseOpenCommand, parseLocalCommand, parseCloseCommand, resolveTarget, looseTarget, splitCancel, splitSteps, restAfter, isQuitCommand, isBareQuit, isFillerQuit, scrollIntent, isClickWords, isBrowserWord, OPEN_VERBS, CLOSE_VERBS } from "./quick.js";
import { VoiceEngine } from "./voice/engine.js";
import { Router, webAddress, quickAction, planStart } from "./router.js";
import { geminiPoint } from "./gemini.js";
import { tabSwitchTarget, pickTab, isBackgroundMonologue } from "./tabs.js";
import { GeminiAgent } from "./geminiAgent.js";
import { CliEngine, CliAgent, checkCli, openLogin, isCliEngine, cliProblemText, ENGINES as CLI_ENGINES } from "./cliAgent.js";
import { createElectronDriver, research as sandboxResearch } from "./sandbox.js";
import { waitUntil, waitMs, describeWait } from "./waits.js";
import { isPointerQuestion, explainPointer } from "./pointer.js";
import { TaskStack, isNewTask, controlPhrase, resumeNote } from "./tasks.js";
import { Steerer, wordsOf, isLeadIn, hasDestination, isMonologue, steerNote } from "./steer.js";
import { prompterSentences } from "./voice/prompter-sentences.js";
import { trainingSentences, learnCorrections, wordErrors, suggestSensitivity, applyCorrections, safeFixes } from "./voice/profile.js";
import { LocalGate, decide, isFiller, looksLikeCommand, startsLikeCommand, cleanHeard, stripWakeWord } from "./voice/gate.js";
import { rebrand, BRAND } from "./rebrand.js";
import { ensureModels, missingModels, modelPaths, removeOldModels, hasPersonal, downloadPersonal, PERSONAL_MODEL } from "./voice/models.js";

const here = path.dirname(fileURLToPath(import.meta.url));
// Slow PCs (school laptops: <= 8 GB RAM or <= 4 cores): fewer live-view frames, lighter everything.
const LOW_END = os.totalmem() <= 8.6e9 || os.cpus().length <= 4;
const FPS_IDLE = LOW_END ? 2 : 5, FPS_BUSY = LOW_END ? 5 : 10;
const WIDTH = 600; // room for the expanded island; the empty parts let clicks through
const HEIGHT = 760;

if (!app.requestSingleInstanceLock()) app.quit();
app.setName("Coast Agent"); // display name only: data stays in %APPDATA%\claude-agent (set below)
// USB stick mode: a "portable.txt" next to the program = keep EVERYTHING in the "data" folder
// beside it (settings, keys, voice models, logs, browser caches), nothing on the PC.
const exeDir = path.dirname(process.execPath);
const PORTABLE = fs.existsSync(path.join(exeDir, "portable.txt"));
if (PORTABLE) {
  const d = path.join(exeDir, "data");
  app.setPath("userData", d);
  app.setPath("sessionData", path.join(d, "session"));
  app.setPath("logs", path.join(d, "logs"));
  app.setPath("crashDumps", path.join(d, "crash"));
  try { fs.mkdirSync(path.join(d, "temp"), { recursive: true }); app.setPath("temp", path.join(d, "temp")); } catch {}
} else {
  // Keep settings, key and voice models in %APPDATA%\claude-agent (renaming the app must not lose them).
  app.setPath("userData", path.join(app.getPath("appData"), "claude-agent"));
}
if (process.platform === "win32") app.setAppUserModelId("Coast Agent");

// ---------- settings (API key is encrypted with Windows' own protection) ----------
const settingsFile = () => path.join(app.getPath("userData"), "settings.json");
const settingsBak = () => path.join(app.getPath("userData"), "settings.bak.json");
let settingsRecovered = null;
const SETTINGS_VERSION = 11;
const defaults = { settingsVersion: SETTINGS_VERSION, liveView: true, shareLog: true, stt: "cloud", sensitivity: 1.5, micDevice: "", model: DEFAULT_MODEL, effort: "low", speak: false, maxSteps: 60, listen: true, haikuCheck: true, showHeard: true, earlyStart: true, usePointer: true, liveWords: false, onboarded: false };

function loadSettings() {
  let saved;
  // A half-written file (Coast closed / stick pulled mid-save) must not wipe the key: fall back to the last good copy.
  for (const f of [settingsFile(), settingsFile() + ".tmp", settingsBak()]) {
    try { saved = JSON.parse(fs.readFileSync(f, "utf8")); if (saved && typeof saved === "object") { if (f !== settingsFile()) settingsRecovered = f; break; } } catch {}
    saved = undefined;
  }
  if (!saved) return { ...defaults };
  const s = { ...defaults, ...saved };
  const v = saved.settingsVersion ?? 1;
  if (v < 2) s.effort = "low"; // faster default
  if (v < 3) s.showHeard = true; // testing: show what it hears
  if (v < 4) s.model = "auto"; // fastest: Haiku for quick jobs, Sonnet when needed
  if (v < 5 && !s.answerStyle) s.answerStyle = { position: "bottom-right", seconds: 8 }; // Ori asked: replies bottom-right, fading
  if (v < 6) s.stt = "local"; // Ori chose 2026-12-25: free Parakeet on the PC by default (ElevenLabs still in Settings)
  if (v < 7) { // 2026-12-26: undo a bad voice training (mic turned down to 0.5, everyday words rewritten)
    if ((s.sensitivity ?? 1.5) < 1.25) s.sensitivity = 1.5;
    if (s.voiceProfile?.fixes) s.voiceProfile.fixes = safeFixes(s.voiceProfile.fixes);
  }
  if (v < 8) { // 2026-12-27: the personal voice model got ~3 in 10 words right on Ori's PC (Parakeet was near-perfect the day before) -> back to standard Parakeet; drop the training fixes made from its bad output
    s.personalVoice = false;
    if (s.voiceProfile) s.voiceProfile.fixes = {};
    if ((s.sensitivity ?? 1.5) < 1.5) s.sensitivity = 1.5;
  }
  if (v < 11) s.onboarded = true; // existing installs: no welcome tour (it's in Settings)
  if (v < 10) s.liveWords = false; // 2026-12-28 Ori: no live words while talking (also no live model in memory: ~1 GB RAM, 480 MB download)
  if (v < 9) s.stt = "cloud"; // 2026-12-27: Microsoft MAI-Transcribe in the cloud (90% right with music vs 68% Parakeet on Ori's recordings)
  if (s.snapAction && !s.soundActions) { s.soundActions = [{ sound: "snap", label: "Finger snapping", count: 1, ...s.snapAction }]; delete s.snapAction; }
  s.settingsVersion = SETTINGS_VERSION;
  return s;
}

// ---------- timing log (to find what's slow): %APPDATA%\claude-agent\timing.log ----------
// A copy is also kept in Google Drive (if Google Drive for desktop is installed),
// as "My Drive\Claude Agent\claude-agent-log.txt", so it can be read without copying by hand.
function logTiming(line) {
  // Never write card numbers or security codes to the log (it's copied to Google Drive).
  line = String(line).replace(/\b(?:\d[ -]?){12,19}\b/g, "[card number hidden]").replace(/\b(?:cvv|cvc|security code)\D{0,12}\d{3,4}\b/gi, "[security code hidden]");
  try {
    const f = path.join(app.getPath("userData"), "timing.log");
    const d = new Date();
    fs.appendFileSync(f, `${d.toISOString().slice(0, 10)} ${d.toTimeString().slice(0, 8)}  ${line}\n`);
    scheduleDriveCopy(f);
    scheduleCloudLog(f);
  } catch {}
}

// The log also goes to Coast's own update server (private), so it can be read from copies without Google Drive
// (Mac, USB stick, school PCs). Same "share my log" switch as the Drive copy; needs the Vercel key.
let cloudLogTimer = null;
function scheduleCloudLog(logFile) {
  if (cloudLogTimer || (settings && settings.shareLog === false)) return;
  cloudLogTimer = setTimeout(async () => {
    try {
      const key = getVercelKey();
      if (!key) return;
      const lines = fs.readFileSync(logFile, "utf8").split("\n").slice(-2000).join("\n");
      const name = process.platform === "darwin" ? "mac" : PORTABLE ? "usb" : "pc";
      await fetch(`${UPDATE_SERVER}/api/log-upload?name=${name}`, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "text/plain" }, body: lines, signal: AbortSignal.timeout(20000) });
    } catch {} finally { cloudLogTimer = null; }
  }, 15000);
}

let myDrive = undefined; // undefined = not looked yet, null = not found
let myDriveCheckedAt = 0;
function findMyDrive() {
  if (process.platform === "darwin") {
    // Google Drive for desktop on a Mac: ~/Library/CloudStorage/GoogleDrive-<account>/My Drive
    try {
      const cs = path.join(app.getPath("home"), "Library", "CloudStorage");
      const d = fs.readdirSync(cs).find((n) => n.startsWith("GoogleDrive"));
      const md = d && [path.join(cs, d, "My Drive"), path.join(cs, d, "המחשב שלי")].find((c) => fs.existsSync(c));
      return md ?? null;
    } catch { return null; }
  }
  if (process.platform !== "win32") return null;
  if (myDrive !== undefined && Date.now() - myDriveCheckedAt < 5 * 60 * 1000) return myDrive;
  myDriveCheckedAt = Date.now();
  const home = app.getPath("home");
  const candidates = [];
  for (const l of "GHIJKLMNOPQRSTUVWXYZDEF") candidates.push(`${l}:\\My Drive`);
  candidates.push(path.join(home, "My Drive"), path.join(home, "Google Drive", "My Drive"), path.join(home, "Google Drive"));
  myDrive = candidates.find((c) => { try { return fs.statSync(c).isDirectory(); } catch { return false; } }) ?? null;
  return myDrive;
}

let driveTimer = null;
let driveWaitingSince = 0;
function scheduleDriveCopy(logFile) {
  if (PORTABLE || (settings && settings.shareLog === false)) return; // USB mode writes nothing to the PC
  // Copy 3 s after the last line, but never later than 10 s after the first waiting line (busy tasks log constantly).
  clearTimeout(driveTimer);
  const now = Date.now();
  if (!driveWaitingSince) driveWaitingSince = now;
  const delay = Math.max(0, Math.min(3000, driveWaitingSince + 10000 - now));
  driveTimer = setTimeout(() => {
    driveWaitingSince = 0;
    try {
      const drive = findMyDrive();
      if (!drive) return;
      const dir = path.join(drive, "Claude Agent");
      fs.mkdirSync(dir, { recursive: true });
      const lines = fs.readFileSync(logFile, "utf8").split("\n");
      const base = PORTABLE ? "coast-usb-log" : "claude-agent-log"; // the USB copy gets its own file (it used to be invisible)
      fs.writeFileSync(path.join(dir, `${base}.txt`), lines.slice(-3000).join("\n"));
      fs.writeFileSync(path.join(dir, `${base}-latest.txt`), lines.slice(-150).join("\n")); // short version
    } catch {}
  }, delay);
}
function saveSettingsFile(s) {
  const f = settingsFile(), tmp = f + ".tmp";
  fs.mkdirSync(path.dirname(f), { recursive: true });
  // All-or-nothing: write a temp file, flush it to the disk (USB sticks cache writes), then swap it in.
  const fd = fs.openSync(tmp, "w");
  try { fs.writeSync(fd, JSON.stringify(s, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { if (fs.existsSync(f)) { JSON.parse(fs.readFileSync(f, "utf8")); fs.copyFileSync(f, settingsBak()); } } catch {} // keep the last good copy
  try { fs.renameSync(tmp, f); } catch { fs.copyFileSync(tmp, f); fs.rmSync(tmp, { force: true }); } // Windows: a virus scanner can briefly lock the file
}
let vault = null;
function getElevenKey() { return ""; } // ElevenLabs removed (Ori 2026-12-26): hearing is always on this PC
/** The one model key: Vercel AI Gateway (Claude + Gemini, Ori's own Anthropic/Google keys are stored in Vercel). */
function getVercelKey() { return vault ? vault.decrypt(settings?.vercelKeyEnc) : ""; }
/** Once a Vercel key is saved, the old separate keys are deleted from this copy. */
function dropOldKeys() {
  if (!settings?.vercelKeyEnc) return false;
  let n = 0;
  for (const k of OLD_KEY_FIELDS) if (settings[k]) { delete settings[k]; n++; }
  if (settings.stt === "elevenlabs") settings.stt = "local";
  if (n) logTiming(`removed ${n} old key${n === 1 ? "" : "s"} (Vercel key replaces them)`);
  return n > 0;
}
let router = null;
function getRouter() {
  const key = vault ? vault.decrypt(settings.sqwishKeyEnc) : "";
  if (key) {
    if (!router || router.apiKey !== key) router = new Router(key);
    return router;
  }
  // No Sqwish key (friends' copies): Ori's trained router through Coast's update server, with the Vercel key.
  const vk = getVercelKey();
  if (!vk) return (router = null);
  if (!router || router.apiKey !== vk) router = new Router(vk, { url: `${UPDATE_SERVER}/api/decide`, timeoutMs: 2500, tunedWaitMs: 1200 });
  return router;
}
let lastScroll = { at: 0, dir: "down" };
let nextStartSmart = 0; // when the router last said "big": start that task on Sonnet
/** Requests only Claude's tools can do: the webcam, drawing/writing on the screen, clearing those drawings. */
export function needsClaudeTools(t) {
  return /\b(camera|webcam|web cam)\b|\b(can you see|look at) (me|this|what i'?m holding)|\bholding (up|this|now)\b|\b(draw|write|show|put)\b[^.?!]{0,40}\bon (my |the )?screen\b|\bclear (my|the) (screen|drawings?)\b|\b(drawings?|circle|arrow|highlight) (on|it)\b/i.test(String(t));
}

function applyCloudStt() {
  // Cloud hearing (default since 2026-12-27, Ori: "I don't mind paying"): Microsoft MAI-Transcribe via the Vercel key; local Parakeet if it fails/offline.
  const key = getVercelKey();
  voice?.engine.setCloud(settings.stt === "cloud" && key ? { apiKey: key, gateway: true, model: "microsoft/mai-transcribe-2.5" } : null);
  voice?.engine.setLiveLocal(settings.liveWords !== false);
}

function getApiKey() { return getVercelKey(); }

const GATEWAY = "https://ai-gateway.vercel.sh";
/** Claude through the Vercel AI Gateway: same API, model names like "anthropic/claude-haiku-5.5". */
function gatewayModel(m) { return !m || m.includes("/") ? m : `anthropic/${m.replace(/-(\d+)-(\d+)$/, "-$1.$2")}`; }
function gatewayClient(key) {
  const c = new Anthropic({ apiKey: key, baseURL: GATEWAY });
  const map = (p) => ({ ...p, model: gatewayModel(p.model) });
  return {
    messages: { create: (p, o) => c.messages.create(map(p), o) },
    beta: { messages: { create: (p, o) => c.beta.messages.create(map(p), o), stream: (p, o) => c.beta.messages.stream(map(p), o) } },
  };
}

let settings;
let win;
let agent;
let client;
let clientKey;
let host;
let computer;
let running = null; // AbortController of the current task
let pendingAnswer = null; // resolver for ask_user

// ---------- task stack: pause a task for a different command, then go back to it (newest first) ----------
const taskStack = new TaskStack();
let currentTask = null; // { said, did: [], opened: Set, startedAt }
let switching = null;   // { kind: "pause" | "scratch", task, next: { text, context } | null }: why the running task is being stopped
let awaitingNext = 0;   // when a paused task's replacement was sent (don't resume before it has run)
let pendingResume = null; // the paused task being started again
/** Stop / Esc / "stop": also forget every paused task. */
function stopAll() {
  const n = taskStack.clear();
  if (n) logTiming(`  task stack: cleared ${n} paused task${n === 1 ? "" : "s"}`);
  switching = null; pendingResume = null; awaitingNext = 0;
  running?.abort();
}
/** Pause (or drop, for "scratch that") the running task, then run `next` if given. */
function switchTask(kind, next) {
  if (!running || !currentTask) return false;
  switching = { kind, task: currentTask, next };
  running.abort();
  return true;
}
/** After a task ends: go back to the most recently paused one. */
function scheduleResume(delay = 400) {
  setTimeout(() => {
    if (running || pendingAnswer || !taskStack.size) return;
    if (awaitingNext && Date.now() - awaitingNext < 8000) return scheduleResume(1000); // the new task hasn't started yet
    awaitingNext = 0;
    const t = taskStack.pop();
    pendingResume = t;
    logTiming(`  task stack: resuming "${t.said.slice(0, 80)}" (${taskStack.size} still paused)`);
    send({ type: "action", text: `↩ Back to: ${t.said.slice(0, 60)}` });
    send({ type: "voice-command", text: t.said, context: resumeNote(t, t.pausedFor) });
  }, delay);
}

// ---------- webcam photo (taken by the island window, which has camera access) ----------
let camSeq = 0;
const camWaiting = new Map();
ipcMain.on("camera-reply", (_e, id, res) => { camWaiting.get(id)?.(res); camWaiting.delete(id); });
function lookThroughCamera() {
  return new Promise((resolve) => {
    const id = ++camSeq;
    camWaiting.set(id, resolve);
    win?.webContents.send("camera-request", id);
    setTimeout(() => { if (camWaiting.has(id)) { camWaiting.delete(id); resolve({ ok: false, error: "The camera didn't answer." }); } }, 10000);
  });
}

// ---------- drawing overlay (full screen, always click-through) ----------
let overlay = null;
function createOverlay() {
  const d = screen.getPrimaryDisplay();
  overlay = new BrowserWindow({
    x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
    frame: false, transparent: true, resizable: false, movable: false, focusable: false,
    skipTaskbar: true, hasShadow: false, show: false, alwaysOnTop: true,
    webPreferences: { preload: path.join(here, "overlay-preload.cjs"), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  overlay.setAlwaysOnTop(true, "screen-saver"); // above normal and full-screen windows
  overlay.setIgnoreMouseEvents(true);
  overlay.loadFile(path.join(here, "ui", "overlay.html"));
  overlay.once("ready-to-show", () => overlay.showInactive());
}
let drawCount = 0;
/** Claude's draw_on_screen / clear_drawings: screenshot pixels -> window coordinates. */
async function draw(name, input) {
  if (!overlay || overlay.isDestroyed()) return null;
  if (name === "clear_drawings") {
    overlay.webContents.send("overlay", input?.id ? { op: "remove", id: input.id } : { op: "clear" });
    return null;
  }
  if (!computer.screen) await computer.init();
  // Windows: the helper works in real pixels (DIP = pixels / scale). Mac: it already works in points (= DIP), so no division
  // (dividing by 2 on a Retina Mac put every drawing at half its place).
  const sf = process.platform === "darwin" ? 1 : screen.getPrimaryDisplay().scaleFactor || 1;
  const k = 1 / (computer.fit.scale * sf); // screenshot px -> DIP
  const item = { ...input, id: input.id || `d${++drawCount}` };
  for (const key of ["x", "y", "x2", "y2", "w", "h"]) if (typeof item[key] === "number") item[key] = Math.round(item[key] * k);
  raiseOverlay();
  overlay.webContents.send("overlay", { op: "add", item });
  return item.id;
}

/** Windows sometimes drops an always-on-top window behind others: put the overlay (replies, drawings) and the island back on top. */
function raiseOverlay() {
  for (const w of [overlay, win]) {
    if (!w || w.isDestroyed()) continue;
    try { w.setAlwaysOnTop(true, "screen-saver"); if (!w.isVisible()) w.showInactive(); w.moveTop(); } catch {}
  }
}
setInterval(raiseOverlay, 4000);

const send = (ev) => {
  if (ev.type === "timing") { logTiming(ev.text); return; }
  if (ev.type === "action" && currentTask && ev.text) { currentTask.did.push(String(ev.text).slice(0, 80)); if (currentTask.did.length > 20) currentTask.did.shift(); }
  // Replies in a corner card (user's choice), not in the island bubble.
  const style = settings?.answerStyle;
  if (ev.type === "done" && ev.text && !/\(free\)|\bfree\)$/.test(ev.text) && style && style.position !== "island") {
    if (style.position !== "hidden" && overlay && !overlay.isDestroyed()) {
      raiseOverlay();
      overlay.webContents.send("overlay", { op: "add", item: { id: "answer", kind: "answer", corner: style.position, text: ev.text, seconds: style.seconds } });
    }
    ev = { ...ev, text: "Done", elsewhere: true };
  }
  win?.webContents.send("event", ev);
  // The welcome tour shows what happened ("Opened YouTube") and when you're talking.
  for (const w of tourWins()) {
    if (ev.type === "speaking") w.webContents.send("onboard", { type: "speaking", on: ev.on });
    if ((ev.type === "done" || ev.type === "voice-local") && (ev.text || ev.result)) w.webContents.send("onboard", { type: "result", text: ev.result || ev.text });
  }
};
let onboardWin = null, guideWin = null; // the full-screen film window, and the guide's own solid window
const tourWins = () => [onboardWin, guideWin].filter((w) => w && !w.isDestroyed());

// ---------- instant app opening ----------
let apps = [];
let appsLoadedAt = 0;
let defaultBrowser = null; // { name, exe }
async function loadApps() {
  try { apps = await computer.listApps(); appsLoadedAt = Date.now(); } catch (e) { console.error(e); }
  try { defaultBrowser = await computer.defaultBrowser(); } catch {}
  return apps;
}

async function findTarget(name) {
  // "my browser" / "the internet" -> the default browser (e.g. Vivaldi)
  if (isBrowserWord(name) && defaultBrowser) return { kind: "exe", label: defaultBrowser.name, target: defaultBrowser.exe };
  let t = resolveTarget(name, apps);
  // The list may be stale (a new install): refresh once.
  if ((!t || t.kind === "url") && Date.now() - appsLoadedAt > 15000) {
    await loadApps();
    t = resolveTarget(name, apps) ?? t;
  }
  return t;
}

async function launchTarget(t) {
  if (t.kind === "exe") await computer.launchExe(t.target);
  else if (t.kind === "app") await computer.launchApp(t.target);
  else await computer.openUrl(t.target, defaultBrowser?.exe);
  if (t.kind === "url") lastTab = { label: t.label, at: Date.now() }; // every way a site gets opened ("close it" closes that tab)
  return `Opened ${t.label}`;
}

/** Open an app or site by name. Returns a short message, or null if nothing matched. */
const BROWSERS = /\b(?:chrome|vivaldi|msedge|edge|firefox|brave|opera|arc|safari)\b/i;
async function openByName(name, { sameTab = false } = {}) {
  const t = await findTarget(name);
  if (!t) return null;
  if (t.kind !== "url") lastOpened = t.label; else lastTab = { label: t.label, at: Date.now() };
  // Claude moving between pages: use the tab that's open instead of piling up new tabs.
  if (sameTab && t.kind === "url") {
    const front = await computer.activeWindow?.().catch(() => null);
    if (front && BROWSERS.test(`${front.Name} ${front.Title}`)) {
      await computer.run("key", { text: `${MOD}+l` });
      await computer.run("type", { text: t.target });
      await computer.run("key", { text: "Return" });
      return `Opened ${t.label} in the current tab`;
    }
  }
  return launchTarget(t);
}

let lastOpened = null; // for "close it"
let lastTab = null; // { label, at }: the website opened last (for "close it": closes that tab, even if minimized)
async function closeTab(label) {
  const words = String(label).replace(/^www\./, "").split(/[\s.\/]/).filter((w) => w.length > 2);
  const name = words[0] || label; // "YouTube", "Gmail", "classroom"...
  const title = await computer.host.send("closetab", { title: name }).catch(() => "");
  if (!title) return null;
  lastTab = null;
  return `Closed the ${name} tab`;
}
const secs = (t0) => `${((Date.now() - t0) / 1000).toFixed(1)}s`;

async function closeByName(name) {
  const n = /^(?:it|that|this|this app|that app)$/.test(name) ? lastOpened : name;
  if (!n) return null;
  const count = await computer.closeApp(n).catch(() => 0);
  if (!count) return null;
  if (n === lastOpened) lastOpened = null;
  return `Closed ${n.replace(/^./, (c) => c.toUpperCase())}`;
}

/** "switch tab to Google": bring an already-open tab to the front (Chrome/Edge/Brave/Arc/Safari). Message or null. */
async function switchToTab(query) {
  const t0 = Date.now();
  const list = await computer.uiHost.send("tabs").catch((e) => { logTiming(`  tabs: ${e.message}`); return []; });
  const tabs = Array.isArray(list) ? list : list ? [list] : [];
  const tab = pickTab(tabs, query);
  logTiming(`  tab switch "${query}": ${tabs.length} tab(s) open, ${tab ? `picked "${String(tab.title).slice(0, 60)}" in ${tab.browser}` : "none matches"} (${Date.now() - t0} ms)`);
  if (!tab) return null;
  const ok = await computer.uiHost.send("selecttab", { browser: tab.browser, w: tab.w, t: tab.t, hwnd: tab.hwnd, title: tab.title }).catch((e) => { logTiming(`  selecttab: ${e.message}`); return false; });
  if (!ok) return null;
  lastTab = { label: tab.title, at: Date.now() };
  return `Switched to the ${String(tab.title).slice(0, 40)} tab`;
}
async function tryTabSwitch(text) {
  const q = tabSwitchTarget(text);
  return q ? switchToTab(q) : null;
}

/** Things we can do instantly without Claude. Returns a message, or null. */
async function tryInstant(text) {
  const t0 = Date.now();
  const tabbed = await tryTabSwitch(text);
  if (tabbed) return `${tabbed} (${secs(t0)}, free)`;
  // Lead-in words don't matter: "All right, uh, never mind, just clear my screen", "Okay, clear my screen" (both went to Claude).
  const tc = String(text).trim()
    .replace(/^(?:(?:hey|hi|ok|okay|alright|all right|right|uh+|um+|so|now|then|and|also|just|never ?mind|actually|great|cool|nice|yeah|yes|no|wait|oh|coast|claude?|claud)[\s,.!]+)+/i, "")
    .replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:just\s+)?/i, "").replace(/[.!?]+$/, "");
  if (/^(?:clear|remove|erase|delete|hide|wipe)\s+(?:off\s+)?(?:the\s+|all\s+(?:the\s+)?|your\s+|my\s+)?(?:screen|drawings?|notes?|labels?|everything)(?:\s+(?:on|from|off)\s+(?:the\s+|my\s+)?screen)?(?:\s+(?:please|for me|now))*$/i.test(tc)
    || /^(?:take|get)\s+(?:everything|it all|all of it|the drawings?|your drawings?)\s+off\s+(?:of\s+)?(?:the|my)\s+screen$/i.test(tc)) {
    await draw("clear_drawings", {});
    return "Cleared the screen (free)";
  }
  const local = parseLocalCommand(text);
  if (local && local.type !== "stop") return `${await runLocal(local)} (free)`;

  const strictClose = parseCloseCommand(text);
  if (strictClose) {
    const done = [];
    for (const n of strictClose) { const r = await closeByName(n); if (r) done.push(r); }
    if (done.length === strictClose.length) return `${done.join(", ")} (${secs(t0)}, free)`;
  }
  const looseClose = looseTarget(text, CLOSE_VERBS);
  if (looseClose) for (const c of looseClose) { const r = await closeByName(c); if (r) return `${r} (${secs(t0)}, free)`; }

  const strictOpen = parseOpenCommand(text);
  if (strictOpen) {
    const targets = [];
    for (const p of strictOpen) targets.push(await findTarget(p).catch(() => null));
    if (targets.every(Boolean)) {
      const opened = [];
      for (const t of targets) { if (t.kind !== "url") lastOpened = t.label; else lastTab = { label: t.label, at: Date.now() }; opened.push(await launchTarget(t)); }
      return `${opened.join(", ")} (${secs(t0)}, free)`;
    }
  }
  const looseOpen = looseTarget(text, OPEN_VERBS);
  if (looseOpen) {
    for (const c of looseOpen) {
      const t = await findTarget(c).catch(() => null);
      if (t) { if (t.kind !== "url") lastOpened = t.label; else lastTab = { label: t.label, at: Date.now() }; return `${await launchTarget(t)} (${secs(t0)}, free)`; }
    }
  }
  return null;
}

function getClient() {
  const key = getApiKey(settings);
  if (!key) return null;
  if (!client || clientKey !== key) {
    client = gatewayClient(key);
    clientKey = key;
    if (agent) agent.client = client;
  }
  return client;
}

function createWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  win = new BrowserWindow({
    width: WIDTH,
    height: Math.min(HEIGHT, area.height), // small screens: never taller than the screen
    x: area.x + Math.round((area.width - WIDTH) / 8) * 4, // multiple of 4 px: whole pixels at any Windows scaling, so the island isn't blurred/shifted half a pixel
    y: area.y,
    focusable: false,
    hasShadow: false,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    title: "Coast",
    icon: path.join(here, process.platform === "win32" ? "icon.ico" : "icon.png"),
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false, // keep listening while hidden
    },
  });
  win.setAlwaysOnTop(true, "screen-saver");
  // Keep our own bar out of Claude's screenshots.
  win.setContentProtection(true);
  win.loadFile(path.join(here, "ui", "index.html"));
  win.once("ready-to-show", () => { win.showInactive(); applyMouse(); });
}

// Clicks go through the window except on the island itself.
let overIsland = false;
let actionActive = false;
function applyMouse() {
  if (!win || win.isDestroyed()) return;
  // during the welcome tour the island window never catches clicks (it sits right over the guide)
  const touring = tourWins().length > 0;
  const ignore = actionActive || !overIsland || touring;
  if (win.__ignoring !== ignore) { win.__ignoring = ignore; win.setIgnoreMouseEvents(ignore, { forward: true }); }
  applyTourMouse();
  // while Coast itself clicks on the page, its clicks pass through the guide window (only then)
  if (guideWin && !guideWin.isDestroyed() && guideWin.__ignoring !== actionActive) { guideWin.__ignoring = actionActive; guideWin.setIgnoreMouseEvents(actionActive); }
}

function wantFocus() {
  if (!win || win.isDestroyed()) return;
  win.setFocusable(true);
  win.focus();
}

function showAndFocus() {
  if (!win) return;
  win.showInactive();
  wantFocus();
  send({ type: "focus-input" });
}

function releaseFocus() {
  if (!win || win.isDestroyed()) return;
  win.setFocusable(false);
  win.blur();
}

// ---------- always-on voice ----------
let voice = null; // { engine, gate }
let voiceInit = null;
let listening = false;
const recentHeard = []; // [{ t, text }] for context
// Sentences that weren't commands but may hold details for the next one ("we're going to London, 20th to 25th
// of September", then "book a hotel for those dates"). Kept 10 minutes, added to the next task.
const asides = []; // [{ t, text }]
function rememberAside(text) {
  const t = String(text).split(/\n\n\(/)[0].trim();
  if (t.split(/\s+/).length < 6) return;
  asides.push({ t: Date.now(), text: t });
  while (asides.length > 6) asides.shift();
}
function asidesNote(exclude = "") {
  while (asides.length && Date.now() - asides[0].t > 10 * 60 * 1000) asides.shift();
  const list = asides.filter((a) => !exclude.includes(a.text)).map((a) => `"${a.text}"`);
  return list.length ? `\n\n(Said in the last few minutes, not as a command: ${list.join(" ")}. Use any details from it (dates, places, people, budget, preferences) if they matter for this request.)` : "";
}
let burstUntil = 0; // conversation window after a command: unclear sentences get a second opinion instead of being dropped
let wakeUntil = 0; // right after a bare "Hey Claude": the next sentence is the command
let burstDone = [];
let lastRunIgnored = false; // what was done in this burst, as context for the next step

let warmAt = 0;
/** Open (or keep open) the connection to the AI gateway: free, and the next real request skips the handshake. */
function warmGateway() {
  if (Date.now() - warmAt < 2500) return;
  warmAt = Date.now();
  fetch(`${GATEWAY}/v1/models`, { signal: AbortSignal.timeout(5000) }).then((r) => r.arrayBuffer()).catch(() => {});
}

async function initVoice() {
  if (voiceInit) return voiceInit;
  voiceInit = (async () => {
    const dir = path.join(app.getPath("userData"), "models");
    const token = ""; // our voice-v1 model comes with the USB copy / is already here; else NVIDIA's public one
    const live = settings.liveWords === true;
    // Cloud hearing: only the tiny speech detector is needed to start (school wifi: don't wait for 1.7 GB first).
    const essentialOnly = settings.stt === "cloud"; // fresh install: listen right away; the key from the tour turns on cloud hearing
    if (missingModels(dir, { token, live, essentialOnly }).length) {
      let last = 0;
      await ensureModels(dir, (p) => {
        if (p - last >= 0.01 || p === 1) { last = p; send({ type: "voice-status", state: "downloading", progress: p }); }
      }, { token, live, essentialOnly });
    }
    removeOldModels(dir, { live: settings.liveWords === true });
    // Your own voice model: fetch it in the background (about 890 MB, once), then switch to it without a restart.
    if (!PORTABLE) setTimeout(() => fetchPersonalVoice(dir).catch((e) => logTiming(`personal voice model download failed: ${e.message}`)), 15000);
    send({ type: "voice-status", state: "loading" });
    const engine = new VoiceEngine(dir, { personal: settings.personalVoice === true, live: settings.liveWords === true, lazyAsr: essentialOnly });
    // The backups (Parakeet hearing, local "is this for me?" model) download quietly later, in case the internet/cloud fails.
    // Not on a USB stick: 1.7 GB onto a slow stick would crawl for ages and slow everything down (hearing is in the cloud).
    if (essentialOnly && !PORTABLE && missingModels(dir, { token, live }).length) {
      setTimeout(() => ensureModels(dir, () => {}, { token, live }).then(() => logTiming("backup voice models downloaded")).catch((e) => logTiming(`backup models download failed: ${e.message}`)), 90000);
    }
    await engine.init();
    engine.setCorrections(safeFixes(settings.voiceProfile?.fixes));
    // The small local model is only a backup (the Sqwish router does its job): loaded the first time it's needed
    // (~1.2 GB of memory and a slow start on school laptops otherwise). If it can't load, keep going without it.
    const gateModel = new LocalGate(modelPaths(dir).gate);
    let gateState = null; // null = not tried, true = ready, false = unavailable
    const gate = {
      async ask(t) {
        if (gateState === null) {
          gateState = fs.existsSync(modelPaths(dir).gate) ? await gateModel.init().then(() => true, (e) => { logTiming(`local backup model not available: ${e?.message || e}`); return false; }) : false;
          if (gateState === false && !fs.existsSync(modelPaths(dir).gate)) gateState = null; // not downloaded yet: try again later
        }
        if (!gateState) return looksLikeCommand(t); // no backup model: only act on what clearly sounds like a command
        return gateModel.ask(t);
      },
    };
    let lastCloudError = 0;
    engine.on("cloud-error", (e) => {
      logTiming(`  cloud hearing failed, used Parakeet on this PC instead: ${e.message}`);
      if (e.status === 0) return; // cloud answered in another language: quietly used this PC's text
      if (Date.now() - lastCloudError > 60000) send({ type: "error", message: `Cloud hearing: ${e.status === 401 || e.status === 403 ? "the Vercel key was rejected" : e.message.slice(0, 80)}. Using this PC's hearing for now.` });
      lastCloudError = Date.now();
    });
    engine.on("heard", (text, ms, via, peak, raw) => {
      if (training) { onTrainHeard(raw || text, peak); return; }
      logTiming(`heard "${text}" (speech-to-text ${ms} ms, ${via || "local"})${running ? " while busy" : ""}`);
      for (const w of tourWins()) w.webContents.send("onboard", { type: "heard", text });
      onHeard(text, ms).catch((e) => {
        logTiming(`  ERROR: ${e?.stack || e}`);
        send({ type: "error", message: `Voice: ${e?.message || e}` });
      });
    });
    engine.on("speaking", (on) => {
      send({ type: "speaking", on });
      duckWhileTalking(on);
      // You started talking: get Claude ready now, so the answer comes faster.
      if (on) { early.fired = false; early.partial = ""; clearTimeout(early.timer); steerer.reset(); }
      if (!running) warmGateway(); // open the connection now (start and end of speech): the first step skips ~0.2 s of handshake
      if (on && !running && settings.geminiFirst === false) { const c = getClient(); if (c) { agent.client = c; agent.prewarm(settings.model, settings.effort); } }
    });
    engine.on("partial", (text) => { send({ type: "partial", text }); onPartial(text); }); // live captions while you talk
    engine.on("sound", (a, top) => onSound(a, top).catch((e) => logTiming(`  sound action error: ${e.message}`)));
    engine.sounds.setActions(settings.soundActions || []);
    engine.on("error", (e) => console.error(e));
    voice = { engine, gate };
    applyCloudStt();
    send({ type: "voice-status", state: "ready" });
  })();
  voiceInit.catch((e) => {
    voiceInit = null;
    logTiming(`VOICE FAILED TO START: ${e?.stack || e}`);
    send({ type: "voice-status", state: "error", message: e.message });
  });
  return voiceInit;
}

// A sound action fired ("when I double clap, ...")
async function onSound(a, top) {
  logTiming(`sound: ${a.count > 1 ? `${a.count}× ` : ""}${a.label} (heard ${top?.name} ${Math.round((top?.prob ?? 0) * 100)}%)`);
  if (!listening) return;
  const label = `👏 ${a.sound || a.label}`;
  if (a.keys) {
    await computer.host.send("combo", { vks: comboToVks(a.keys), repeat: 1 });
    send({ type: "voice-local", text: label, result: `Pressed ${a.keys}`, keepTask: !!running });
    return;
  }
  if (a.instruction) {
    if (running) agent.addInstruction(`(${a.sound}) ${a.instruction}`);
    else send({ type: "voice-command", text: a.instruction, context: `\n\n(Triggered by the user's ${a.sound || a.label}.)` });
  }
}

async function runLocal(cmd) {
  if (cmd.type === "stop") { stopAll(); computer.stopAutoKeys(); return "Stopped"; }
  if (cmd.type === "appmedia") {
    try {
      const how = await computer.host.send("appmedia", { name: cmd.app, action: cmd.action });
      logTiming(`  ${cmd.label} via ${how}`);
      return cmd.label;
    } catch (e) {
      logTiming(`  ${cmd.label} failed (${e.message}), using the media key`);
      if (/isn't open/.test(e.message)) return `${cmd.label.split(" ").pop()} isn't open`;
      await computer.host.send("combo", { vks: [0xb3], repeat: 1 }); // play/pause key
      return "Play/pause";
    }
  }
  if (cmd.window) { await computer.host.send("window", { action: cmd.window }); return cmd.label; }
  if (cmd.vks?.length === 2 && cmd.vks[0] === 0x12 && cmd.vks[1] === 0x73) {
    // "close it / this window": a site opened just now -> close that tab; otherwise Alt+F4, never on the desktop.
    if (lastTab && Date.now() - lastTab.at < 10 * 60e3) { const t = await closeTab(lastTab.label); if (t) return t; }
    const r = await computer.host.send("safeclose").catch(() => "error");
    if (r === "desktop") { logTiming("  close it: the desktop is in front, nothing closed (Alt+F4 there = Shut down box)"); return "Nothing open to close"; }
    if (r === "self") return "That's me: say \"quit\" to close Coast";
    return cmd.label;
  }
  await computer.host.send("combo", { vks: cmd.vks, repeat: cmd.repeat ?? 1 });
  return cmd.label;
}

// ---------- what it costs: per task in the log, and a monthly total (Settings) ----------
function addSpend(usd, kind = "claude") {
  if (!(usd > 0)) return;
  const month = new Date().toISOString().slice(0, 7);
  if (settings.spend?.month !== month) settings.spend = { month, claude: 0, sqwish: 0, gemini: 0 };
  settings.spend[kind] = (settings.spend[kind] ?? 0) + usd;
  clearTimeout(addSpend.t);
  addSpend.t = setTimeout(() => saveSettingsFile(settings), 2000);
}
let routerCostSeen = 0;
function trackRouterCost() {
  if (!router) return;
  const d = router.cost - routerCostSeen;
  routerCostSeen = router.cost;
  addSpend(d, "sqwish");
}
setInterval(trackRouterCost, 60000);

// ---------- lower the music while you talk (so the mic hears you, not Spotify) ----------
let ducked = false, unduckTimer = null, lastDuckAt = 0;
function duckWhileTalking(on) {
  if (process.platform !== "win32" && process.platform !== "darwin") return;
  if (on) {
    clearTimeout(unduckTimer);
    if (ducked || settings.duckMusic === false || Date.now() - lastDuckAt < 3000) return; // not on every syllable of a song
    ducked = true; lastDuckAt = Date.now();
    computer.host.send("duck", { level: 0.1 }).then((n) => { if (n) logTiming(`  music lowered while you talk (${n} app${n === 1 ? "" : "s"})`); }).catch(() => {});
  } else if (ducked) {
    clearTimeout(unduckTimer);
    unduckTimer = setTimeout(() => { ducked = false; computer.host.send("unduck").catch(() => {}); }, 1500);
  }
}

// ---------- "Train to my voice": read 10 sentences, learn mic level + personal fixes (all on this PC) ----------
let training = null; // { sentences, i, results: [{ ref, hyp, peak }] }

function trainStep(extra = {}) {
  const t = training;
  send({ type: "train", state: "read", i: t.i, total: t.sentences.length, sentence: t.sentences[t.i], ...extra });
}

async function startTraining() {
  if (running) return { error: "Wait until the current task is done." };
  if (!voice) return { error: "Turn the microphone on first (voice must be ready)." };
  if (!apps.length) await loadApps().catch(() => {});
  training = { sentences: trainingSentences(apps.map((a) => a.Name)), i: 0, results: [] };
  logTiming("voice training started");
  trainStep();
  return { ok: true };
}

function onTrainHeard(raw, peak) {
  const t = training;
  const ref = t.sentences[t.i];
  // Too short to be the sentence (a cough, "uh"): ignore it and keep waiting.
  if (raw.split(/\s+/).length < Math.max(2, ref.split(/\s+/).length / 3)) return;
  t.results.push({ ref, hyp: raw, peak: peak ?? 0 });
  const errors = wordErrors(ref, raw);
  logTiming(`  training ${t.i + 1}/${t.sentences.length}: said "${ref}" heard "${raw}" (${errors} wrong words, level ${(peak ?? 0).toFixed(2)})`);
  t.i++;
  if (t.i < t.sentences.length) return trainStep({ heard: raw, ok: errors === 0 });
  finishTraining();
}

function finishTraining() {
  const t = training; training = null;
  const fixes = learnCorrections(t.results.map(({ ref, hyp }) => ({ ref, hyp })), settings.voiceProfile?.fixes);
  const words = t.results.reduce((a, r) => a + r.ref.split(/\s+/).length, 0) || 1;
  const before = t.results.reduce((a, r) => a + wordErrors(r.ref, r.hyp), 0);
  const after = t.results.reduce((a, r) => a + wordErrors(r.ref, applyCorrections(r.hyp, fixes)), 0);
  const sensitivity = suggestSensitivity(t.results.map((r) => r.peak), settings.sensitivity ?? 1.5);
  settings.voiceProfile = { fixes, trainedAt: new Date().toISOString(), accuracyBefore: 1 - before / words, accuracyAfter: 1 - after / words };
  settings.sensitivity = sensitivity;
  saveSettingsFile(settings);
  voice?.engine.setCorrections(fixes);
  const summary = { before: Math.round(100 * (1 - before / words)), after: Math.round(100 * (1 - after / words)), fixes: Object.keys(fixes).length, sensitivity };
  logTiming(`voice training done: ${summary.before}% -> ${summary.after}% words right, ${summary.fixes} personal fixes, sensitivity ${sensitivity} | fixes ${JSON.stringify(fixes)}`);
  send({ type: "train", state: "done", ...summary });
}

// ---------- early start: begin the task while you are still talking ----------
// The live words (ElevenLabs or Nemotron on the PC) arrive every ~0.3 s. When they already read as a
// clear command and you pause for a moment ("open Spotify… and play…"), start right away; the rest of
// the sentence is added to the running task when the final text arrives.
const early = { fired: false, partial: "", timer: null, done: null };
const EARLY_PAUSE_MS = 300;

const steerer = new Steerer(); // three-word steering (see steer.js)

function onPartial(text) {
  if (prompter) { prompterWin?.webContents.send("prompter", { type: "partial", text }); return; } // reading sentences: never start anything
  if (settings.earlyStart === false || !listening || pendingAnswer || training) return;
  const settled = steerer.feed(text);
  early.partial = text;
  // This sentence already started a task: about every 3 new words, send it the sentence so far.
  if (early.fired) {
    if (early.done?.kind === "claude") {
      steerNow(settled, false);
      clearTimeout(early.timer);
      early.timer = setTimeout(() => steerNow(wordsOf(text), true), EARLY_PAUSE_MS); // a pause: the last few words count too
    }
    return;
  }
  if (running) return; // a task that this sentence didn't start: its words are handled when the sentence ends
  // Not started yet: ask "is this a task?" every ~3 settled words, or as soon as a destination shows up ("open YouTube").
  const s = settled.join(" ");
  if (settled.length >= 2 && settled.length < wordsOf(text).length && steerer.dueStart(settled, hasDestination(s, (n) => resolveTarget(n, apps)?.kind === "app")))
    tryEarly(s, text).catch((e) => logTiming(`  early start failed: ${e.message}`));
  // No new words for a moment = a pause: everything heard so far is settled.
  clearTimeout(early.timer);
  early.timer = setTimeout(() => tryEarly(text, text).catch((e) => logTiming(`  early start failed: ${e.message}`)), EARLY_PAUSE_MS);
}

/** Send the sentence so far into the task it started (replaces the previous partial). */
function steerNow(words, flush) {
  if (!early.fired || early.done?.kind !== "claude" || !steerer.dueSteer(words, flush)) return;
  const t = words.join(" ").replace(/[\s,]+$/, "");
  if (!sameSentence(t, early.done.text)) return; // the live words changed beyond recognition: wait for the final text
  steerer.markSent(words);
  agent.setSteer(steerNote(t, false));
  early.done.steered = t;
  logTiming(`  steering (still talking, ${words.length} words): "${t}"`);
}

const DANGLING = /\b(?:my|the|a|an|to|and|or|for|of|on|in|at|with|up|then|some|your|this|that|is|me|it's|from|about|by|into|so|but|like)$/i;

async function tryEarly(text, partialNow) {
  if (early.fired || running || pendingAnswer || early.partial !== partialNow) return;
  const t = text.replace(/[\s,]+$/, "").trim();
  const words = t.split(/\s+/).length;
  if (words < 2 || !startsLikeCommand(t)) return;
  // Commands start early in the sentence: a long stream of words is a video, a podcast or someone talking.
  if (words > 18) return;
  // "Claude, close…" may be the start of "Claude, close yourself": wait for the whole sentence.
  if (/^(?:(?:hey|ok|okay)[, ]+)?claude(?: agent)?[,.! ]+(?:please )?(?:close|quit|exit|shut|turn)\b/i.test(t)) return;
  const steps = splitSteps(t);
  // Free instant command ("open spotify", "next song"): do it now.
  if (steps.length === 1 && (parseOpenCommand(t) || parseLocalCommand(t) || parseCloseCommand(t))) {
    early.fired = true;
    // Mark it right away: the full sentence can arrive while the command is still running.
    early.done = { text: t, at: Date.now(), kind: "instant", result: null, pending: true };
    const r = await tryInstant(t).catch(() => null);
    if (!r) { early.fired = false; early.done = null; return; }
    early.done = { text: t, at: Date.now(), kind: "instant", result: r };
    burstDone.push(r); burstUntil = Date.now() + 20000;
    send({ type: "voice-local", text: t, result: r });
    logTiming(`early start (instant, still talking): "${t}" -> ${r}`);
    return;
  }
  // A real task: needs a few words so we know what it is, and must not stop mid-phrase ("open up my…").
  // "Can you open…" / "please find me…": hold it until the destination comes ("open YouTube and" is enough).
  const dest = hasDestination(t, (n) => resolveTarget(n, apps)?.kind === "app");
  if ((words < 4 && !dest) || DANGLING.test(t.replace(/[.?!]+$/, "")) || isLeadIn(t) || isHalfRequest(t)) return;
  // With the router: only start early for real tasks (click/big); websites wait for the full sentence (fast anyway).
  const rt = settings.useRouter !== false ? await getRouter()?.route(t) : null;
  if (rt) lastRoute = { ...rt, at: Date.now() };
  if (rt) {
    if (!["click", "big"].includes(rt.route) || early.fired || running) return;
  } else {
    const d = await decide(t, { localGate: voice?.gate, client: null, useHaiku: false, inConversation: Date.now() < burstUntil });
    if (!d.accept || early.fired || running) return;
  }
  early.fired = true;
  early.done = { text: t, at: Date.now(), kind: "claude" };
  steerer.markSent(wordsOf(t)); // steering counts new words from here
  burstUntil = Date.now() + 20000;
  const context = (burstDone.length ? `\n\n(Just before this, already done: ${burstDone.join("; ")}.)` : "") +
    "\n\n(Heard by the always-on microphone while the user is STILL TALKING: start on what is already clear. The rest of what they say will arrive as added instructions.)";
  burstDone = [];
  send({ type: "heard", text: t, accepted: true, via: "early start", ms: 0 });
  send({ type: "voice-command", text: t, context });
  logTiming(`early start (Claude, still talking): "${t}"`);
}

/** Does this web page load? (A guessed hotel address can be wrong or down.) */
async function linkWorks(u) {
  try {
    const r = await fetch(u, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(2500), headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" } });
    return r.status < 400 || r.status === 403;
  } catch { return false; }
}
const works = linkWorks;
/** "ok" if the page loads and (when we can read it) mentions the city or country; "wrong-place"; or "dead". */
async function pageCheck(u, places) {
  try {
    const r = await fetch(u, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(3000), headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" } });
    if (r.status === 403) return "ok"; // bot wall: can't read it, but the site exists
    if (r.status >= 400) return "dead";
    const html = (await r.text()).slice(0, 400000).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
    const names = places.map((x) => String(x || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").trim()).filter((x) => x.length > 2);
    if (!names.length || names.some((n) => html.includes(n))) return "ok";
    return "wrong-place";
  } catch { return "dead"; }
}
/** open_app for Gemini and Claude: a web address is checked first, so a dead site is never opened (it once flailed on one for 18 steps). */
async function checkedOpen(name) {
  if (/^https?:\/\//i.test(name) && !(await linkWorks(name))) {
    const home = new URL(name).origin;
    if (home !== name.replace(/\/$/, "") && (await linkWorks(home))) name = home;
    else return `NOT opened: ${name} doesn't load (the address is wrong or the site is down). Choose a different option and open ITS official site with open_app. Never type addresses into the browser yourself.`;
  }
  currentTask?.opened.add(String(name).trim().toLowerCase()); // a paused task, when resumed, doesn't open it again
  return (await openByName(name, { sameTab: true })) ?? `No app or website called "${name}" was found.`;
}

/** The planning step: pick a specific option and its official page, check the link works, open it. */
async function thinkFirst(text) {
  const said = text.split(/\n\n\(/)[0];
  const before = text.includes("Said in the last few minutes") ? text.split("Said in the last few minutes")[1].slice(0, 400) : "";
  if (!/\b(?:find|book|booking|reserve|hotels?|resort|restaurant|table|flights?|tickets?|buy|order|shop|rent)\b/i.test(said + " " + before)) return null;
  const t0 = performance.now();
  const front = await computer.activeWindow().catch(() => null);
  const ask = said + (before ? `\n${before}` : "");
  let p = null, url = null;
  const avoid = [];
  for (let attempt = 0; attempt < 3 && !url; attempt++) {
    p = await planStart(getClient(), ask, { screenTitle: front?.Title || "", avoid });
    if (!p) break;
    // A guessed link can be wrong: the exact link, then without the query, then the parent page (never just a dead domain).
    const u0 = new URL(p.url);
    for (const u of [...new Set([p.url, u0.origin + u0.pathname, u0.origin + u0.pathname.replace(/\/[^/]+\/?$/, "/")])]) {
      // Its city/country must match what the user asked for ("Switzerland" once got a hotel in France), and the page must mention it.
      const norm = (x) => String(x || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").trim();
      const asked = norm(p.asked);
      if (asked && asked.length > 2 && ![p.city, p.country].some((x) => norm(x).includes(asked) || asked.includes(norm(x)) && norm(x).length > 2)) {
        const onPage = await pageCheck(u, [p.asked]);
        if (onPage !== "ok") { logTiming(`  plan: ${p.pick} is in ${p.city}, ${p.country}, not ${p.asked}`); break; }
      }
      const v = await pageCheck(u, [p.city, p.country]);
      if (v === "ok") { url = u; break; }
      if (v === "wrong-place") { logTiming(`  plan: ${p.pick} -> page doesn't mention ${p.city || p.country}`); break; }
    }
    if (!url) { avoid.push(p.url); logTiming(`  plan: ${p.pick} -> ${p.url} not usable${attempt === 0 ? ", asking for another" : ""}`); }
  }
  if (!p) { logTiming(`  plan: start from the screen (${Math.round(performance.now() - t0)} ms)`); return null; }
  if (!url) { logTiming(`  plan: no working site found, start from the screen`); return null; }
  logTiming(`  plan: ${p.pick} -> ${url} (${Math.round(performance.now() - t0)} ms)`);
  // Sandbox (Ori 2026-12-27): the app's own hidden browser does the clicking (dates, guests, rooms) by reading the page,
  // then only the final direct link opens in the user's browser. Off: settings.sandbox = false.
  let box = null;
  if (settings.sandbox !== false) {
    send({ type: "action", text: `Looking in the background: ${p.pick}` });
    let driver = null;
    try {
      driver = await createElectronDriver({ BrowserWindow, session });
      box = await sandboxResearch(driver, ask, url, {
        client: getClient(), signal: running?.signal, log: logTiming,
        onStep: (x) => send({ type: "action", text: x }),
      });
    } catch (e) { if (!running?.signal.aborted) logTiming(`  sandbox failed: ${e.message}`); }
    finally { driver?.close(); }
    if (running?.signal.aborted) throw new StoppedError();
    if (box) { addSpend(box.cost); logTiming(`  sandbox: ${box.url ? `-> ${box.url}` : "nothing usable"} | ${box.summary || box.reason || ""}${box.filled ? ` | still to do: ${box.filled}` : ""} (${box.steps} steps, ${box.ms} ms, $${box.cost.toFixed(4)})`); }
  }
  const final = box?.url || url;
  const t = resolveTarget(final, apps);
  if (t?.kind !== "url") return null;
  await launchTarget(t);
  send({ type: "action", text: box?.summary ? box.summary.slice(0, 90) : `Opening ${p.pick}` });
  await new Promise((r) => setTimeout(r, 1200)); // let the page start loading before the first look
  return { ...p, url: final, summary: box?.url ? box.summary : "", filled: box?.url ? box.filled : "" };
}

/**
 * wait_for / wait_gone for both agents: Windows' (or the Mac's) list of buttons and text, checked every ~0.35 s
 * on this PC, or the live view's pictures when the app lists nothing. No model turns while waiting.
 * coords: "shot" = Claude's screenshot pixels, "k" = Gemini's 0-1000.
 */
async function waitUi(mode, text, seconds, signal, coords = "shot") {
  const timeoutMs = waitMs(seconds);
  const r = await waitUntil(mode, text, {
    timeoutMs, signal,
    find: (q) => Promise.race([computer.findUi(q, 20, { text: true }), new Promise((_, no) => setTimeout(() => no(new Error("too slow")), Math.min(3000, timeoutMs)))]),
    screenChange: (ms) => computer.screenChange(ms, signal),
  }).catch((e) => { if (e?.stopped) throw new StoppedError(); throw e; });
  const pos = (m) => coords === "k" && computer.fit
    ? `[${Math.round((m.x / computer.fit.outW) * 1000)}, ${Math.round((m.y / computer.fit.outH) * 1000)}] (0-1000)`
    : `[${m.x}, ${m.y}]`;
  logTiming(`  ${mode === "appear" ? "wait_for" : "wait_gone"} "${String(text).slice(0, 60)}": ${r.ok === true ? "yes" : r.ok === null ? "couldn't tell" : "timed out"} via ${r.how} in ${(r.ms / 1000).toFixed(1)} s${r.match && r.ok ? ` (${r.match.type} "${String(r.match.name).slice(0, 40)}")` : ""}`);
  return describeWait(mode, text, r, pos);
}

let geminiAgent = null;
let lastRoute = { route: "", p: 0, at: 0 }; // the router's last answer (a sure command must not be ignored by Gemini)
function getGeminiAgent() {
  geminiAgent ??= new GeminiAgent({
    computer,
    onEvent: send,
    openApp: checkedOpen,
    mediaControl: async (app, action) => {
      try { await computer.host.send("appmedia", { name: app.toLowerCase(), action }); return `Done: ${action} ${app}.`; }
      catch (e) { return `Couldn't control ${app}: ${e.message}`; }
    },
    askUser: (question, signal) => new Promise((resolve, reject) => {
      pendingAnswer = (t) => { releaseFocus(); resolve(t); };
      signal?.addEventListener("abort", () => { pendingAnswer = null; reject(new StoppedError()); }, { once: true });
    }),
    takePending: () => agent.takePending(),
    waitUi,
    // Let clicks pass through our bar while Gemini uses the mouse.
    mouse: async (fn) => { actionActive = true; applyMouse(); try { return await fn(); } finally { actionActive = false; applyMouse(); } },
  });
  return geminiAgent;
}

// "Use my subscription" (Settings > Engine): big tasks through the user's own Claude Code / Codex CLI.
let cliEngine = null, cliAgent = null;
const cliKind = () => (isCliEngine(settings?.engine) ? settings.engine : null);
/** Start (or stop) the warm CLI process to match the setting. Called at start and when Settings change. */
function applyEngine() {
  const kind = cliKind();
  const model = String(settings.cliModel?.[kind] ?? (kind === "claude" ? "sonnet" : "")); // Sonnet: fast and sharp at clicking (~1.3 s a step)
  if (cliEngine && (cliEngine.kind !== kind || cliEngine.model !== model)) { cliEngine.stop(); cliEngine = null; }
  if (!kind) return;
  if (!cliEngine) {
    cliEngine = new CliEngine(kind, { model, effort: "low", mac: process.platform === "darwin", onLog: logTiming });
    logTiming(`engine: ${cliEngine.label} (your ${cliEngine.info.plan})${model ? `, model ${model}` : ""}`);
    checkCli(kind).then((st) => {
      cliEngine && (cliEngine.status = st);
      logTiming(`  ${st.label}: ${st.installed ? `found ${st.version || ""}` : "not installed"}${st.installed ? `, ${st.loggedIn ? "logged in" : "NOT logged in"}` : ""}`);
      if (st.loggedIn && cliEngine?.kind === kind) cliEngine.prewarm();
    }).catch((e) => logTiming(`  engine check failed: ${e.message}`));
  }
  if (cliAgent) cliAgent.setEngine(cliEngine);
}
// Mac: without Accessibility, clicks and keys silently do nothing; without Screen Recording, screenshots show only
// the wallpaper. Say so plainly and open the right System Settings page (at start and, at most every 10 min, on a task).
let macPermsAskedAt = 0;
function checkMacPermissions(reason = "start") {
  if (process.platform !== "darwin") return true;
  let ax = true, scr = "granted";
  try { ax = systemPreferences.isTrustedAccessibilityClient(false); } catch {}
  try { scr = systemPreferences.getMediaAccessStatus("screen"); } catch {}
  const missing = [!ax && "Accessibility", scr !== "granted" && "Screen Recording"].filter(Boolean);
  if (!missing.length) return true;
  logTiming(`Mac permissions missing (${reason}): ${missing.join(", ")} (screen: ${scr})`);
  if (Date.now() - macPermsAskedAt < 10 * 60 * 1000) return false;
  macPermsAskedAt = Date.now();
  const what = missing.join(" and ");
  send({ type: "error", message: `Coast needs ${what} permission on this Mac. System Settings > Privacy & Security > ${missing[0]}: turn on Coast Agent, then quit and reopen Coast.` });
  const pane = !ax ? "Privacy_Accessibility" : "Privacy_ScreenCapture";
  dialog.showMessageBox({
    type: "warning", buttons: [`Open ${missing[0]} settings`, "Later"], defaultId: 0, cancelId: 1,
    message: `Coast Agent needs ${what} permission`,
    detail: `${!ax ? "Accessibility lets Coast click and type for you. " : ""}${scr !== "granted" ? "Screen Recording lets Coast see the screen (without it, it only sees the wallpaper). " : ""}\n\nIn System Settings > Privacy & Security > ${missing.join(" / ")}, turn on "Coast Agent" (press + and choose it from Applications if it isn't listed). Then quit Coast and open it again.`,
  }).then(({ response }) => {
    if (response !== 0) return;
    if (!ax) { try { systemPreferences.isTrustedAccessibilityClient(true); } catch {} } // also adds Coast to the list
    shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`).catch(() => {});
  }).catch(() => {});
  return false;
}

function getCliAgent() {
  const g = getGeminiAgent(); // same io (screen, open, media, ask, pending words, mouse pass-through)
  cliAgent ??= new CliAgent(g.io, cliEngine);
  if (cliAgent.engine !== cliEngine) cliAgent.setEngine(cliEngine);
  return cliAgent;
}

/** What quickAction may do: list the buttons on screen, press keys, click (screenshot coordinates). */
function quickIo() {
  return {
    findUi: () => Promise.race([computer.findUi("", 150), new Promise((_, no) => setTimeout(() => no(new Error("buttons list too slow")), 1500))]),
    key: (combo) => computer.run("key", { text: combo }),
    window: (action) => computer.host.send("window", { action }),
    click: async (x, y) => {
      actionActive = true; applyMouse();
      try { await computer.run("left_click", { coordinate: [x, y] }); } finally { actionActive = false; applyMouse(); }
    },
  };
}

/** Did the early start come from this sentence? (Its words appear at the start of the final text, most of them in order.) */
function sameSentence(final, used) {
  const w = (t) => t.toLowerCase().replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter(Boolean);
  const f = w(final), u = w(used);
  if (!u.length) return false;
  let j = 0, hit = 0;
  for (const x of u) { const k = f.indexOf(x, j); if (k >= 0 && k - j <= 3) { hit++; j = k + 1; } }
  return hit / u.length >= 0.7 && f.indexOf(u[0]) <= 3;
}

/** "web" requests: one quick text-only Haiku call for the exact address, then open it in the browser. */
async function openWeb(text) {
  const c = getClient();
  if (!c) return null;
  const t0 = performance.now();
  const url = await webAddress(c, text);
  if (!url) return null;
  // Spotify search with the Spotify app installed: search in the app (a web search opened open.spotify.com in the browser).
  const sp = /^(?:https?:\/\/)?open\.spotify\.com\/search\/([^/?#]+)/i.exec(url);
  if (sp && resolveTarget("spotify", apps)?.kind === "app") {
    await computer.openAppLink(`spotify:search:${encodeURIComponent(decodeURIComponent(sp[1]))}`);
    lastOpened = "Spotify";
    return `Searched Spotify for "${decodeURIComponent(sp[1])}" (${((performance.now() - t0) / 1000).toFixed(1)} s)`;
  }
  const t = resolveTarget(url, apps);
  if (t?.kind !== "url") return null;
  const r = await launchTarget(t);
  return `${r} (${((performance.now() - t0) / 1000).toFixed(1)} s)`;
}

let heldStart = null; // { text, at }: the first half of a request
// Dictation: after a "write … in the email / type this" request, everything said is typed until "done" or a long pause.
const DICTATION_IDLE_MS = 25000;
const dictation = { on: false, last: 0, queue: [] };
function startDictation() {
  dictation.on = true; dictation.last = Date.now(); dictation.queue = [];
  send({ type: "voice-local", text: "", result: "✍️ Dictating — say \"done\" when you finish" });
  logTiming("  dictation on");
}
function endDictation(why) {
  if (!dictation.on) return;
  dictation.on = false;
  send({ type: "voice-local", text: "", result: why === "done" ? "✍️ Done" : "✍️ Dictation off" });
  logTiming(`  dictation off (${why})`);
}
async function typeDictation(text) {
  for (const p of dictationPieces(text)) {
    if (p.keys) await computer.run("key", { text: p.keys });
    else await computer.run("type", { text: p.text });
  }
}
async function flushDictation() {
  while (dictation.queue.length) await typeDictation(dictation.queue.shift()).catch((e) => logTiming(`  dictation typing failed: ${e.message}`));
}
let lastAddedAt = 0; // when something was last added to the running task
/** "can you please find me", "book me a", "I want to": clearly unfinished. */
function isHalfRequest(text) {
  const t = String(text).trim().replace(/[.,!?…]+$/, "").toLowerCase();
  if (t.split(/\s+/).length > 12) return false;
  return /\b(?:find|book|get|show|open|search|look up|look for|give|bring|reserve|order|play|write|send|tell)(?:\s+(?:me|us|for me|for us|up))?(?:\s+(?:a|an|the|some|my))?$/.test(t)
    || /\b(?:i want to|i'd like to|can you|could you|please|and then|and|a|an|the|for|to|in|with)$/.test(t) && /\b(?:find|book|show|open|get|search|hotel|want|like|can you|could you)\b/.test(t);
}

/** "What does this mean?" while pointing at something: explain what's under the real mouse pointer (Haiku, answer card). */
async function answerPointer(text, ms) {
  const c = getClient();
  if (!c) return false;
  send({ type: "heard", text, accepted: true, via: "pointer question", ms });
  send({ type: "voice-local", text, result: "🔎 Looking under the pointer…" });
  try {
    const r = await explainPointer(text, {
      cursor: () => computer.cursorReal(),
      uiAt: (x, y) => computer.uiAt(x, y),
      crop: (x, y) => computer.cropAround(x, y),
      ask: (params) => c.messages.create(params, { timeout: 15000, maxRetries: 1 }),
    }, { model: FAST_MODEL });
    const cost = costOf(r.usage, FAST_MODEL);
    addSpend(cost);
    logTiming(`heard "${text}" -> pointer question at ${r.point.x},${r.point.y}: ${r.el?.type || "?"} "${String(r.el?.name || "").slice(0, 50)}"${r.el?.app ? ` in ${r.el.app}` : ""} | look ${r.ms.look} ms, Haiku ${r.ms.model} ms, $${cost.toFixed(4)}`);
    burstUntil = Date.now() + 20000;
    send({ type: "done", text: r.text });
  } catch (e) {
    logTiming(`  pointer question failed: ${e.message}`);
    send({ type: "error", message: `Couldn't look under the pointer: ${e.message.slice(0, 80)}` });
  }
  return true;
}

async function onHeard(text, ms) {
  if (prompter) { prompterWin?.webContents.send("prompter", { type: "partial", text }); return; } // reading sentences: don't act on them
  // "Hey Claude, quit": stop whatever is running and close the app.
  if (isQuitCommand(text) || isFillerQuit(text) || (isBareQuit(text) && Date.now() < wakeUntil)) {
    logTiming(`heard "${text}" -> quitting`);
    running?.abort(); computer.stopAutoKeys();
    send({ type: "voice-local", text, result: "Bye! 👋" });
    setTimeout(() => app.quit(), 700);
    return;
  }
  // The early start already handled the beginning of this sentence: only the rest is new.
  if (early.done && Date.now() - early.done.at < 20000 && !sameSentence(text, early.done.text)) {
    logTiming(`  (early start "${early.done.text}" doesn't match "${text}": treated as a new sentence)`);
    early.done = null;
  }
  if (early.done && Date.now() - early.done.at < 20000) {
    const e = early.done; early.done = null;
    const rest = restAfter(text, e.text);
    // The early start only had "Could you please write…": the whole sentence shows it's dictation.
    if (e.kind === "claude" && !dictation.on && isDictationStart(text)) {
      startDictation();
      agent.addInstruction("(Dictation: type only what the user dictated in this sentence into the right text field, then finish. What they say next is typed automatically — don't wait for it, don't send.)");
    }
    logTiming(`heard "${text}" (speech-to-text ${ms} ms) | early start used "${e.text}" | rest: "${rest}"`);
    const restNew = rest && !isFiller(rest.replace(/[.?!]/g, ""));
    if (e.kind === "claude" && (restNew || e.steered)) for (let i = 0; i < 20 && !running; i++) await new Promise((r) => setTimeout(r, 50)); // task is starting
    // Three-word steering: the final sentence replaces the partial words the task got (it is the same sentence that
    // started the task, so no "is this for me?" check). A "stop" / "scratch that" in it still goes the normal way.
    if (e.kind === "claude" && running && (restNew || e.steered) && !splitCancel(rest).cancel && !controlPhrase(rest)) {
      agent.setSteer(steerNote(text, true)); lastAddedAt = Date.now(); burstUntil = Date.now() + 20000;
      if (currentTask) currentTask.said = cleanHeard(stripWakeWord(text) ?? text); // if it gets paused, it resumes with the whole sentence
      send({ type: "heard", text, accepted: true, via: "full sentence → task", ms });
      logTiming(`  steering: final sentence replaces the partial words${e.steered ? ` (last sent while talking: "${e.steered}")` : ""}`);
      return;
    }
    // Nothing new, or just "more / a bit / please" after an instant command: it's already done.
    if (!restNew || (e.kind === "instant" && /^(?:(?:a|bit|little|more|please|now|thanks|thank|you|then|and|so)\b[\s,.!?]*)+$/i.test(rest))) return;
    if (!running) wakeUntil = Date.now() + 10000; // the rest is a follow-up to the instant command
    text = rest;
  }
  // Half a request ("Hey Claude, can you please find me…"): wait for the rest instead of starting on it.
  if (heldStart && Date.now() - heldStart.at < 8000 && !running) { text = `${heldStart.text} ${text}`; logTiming(`  joined with the half sentence before: "${text}"`); }
  heldStart = null;
  if (!running && !pendingAnswer && isHalfRequest(text)) {
    heldStart = { text, at: Date.now() };
    wakeUntil = Date.now() + 8000;
    send({ type: "heard", text, accepted: true, via: "listening…", ms });
    logTiming(`heard "${text}" -> half a request, waiting for the rest`);
    return;
  }
  const now = Date.now();
  while (recentHeard.length && now - recentHeard[0].t > 60000) recentHeard.shift();
  const recent = recentHeard.map((r) => r.text);
  recentHeard.push({ t: now, text });

  // Dictating ("write in the email: Hi Neesh, …"): what you say next is typed as it is, not treated as commands or chatter.
  if (dictation.on) {
    if (Date.now() - dictation.last > DICTATION_IDLE_MS) endDictation("paused");
    else if (isDictationEnd(text)) { endDictation("done"); send({ type: "heard", text, accepted: true, via: "dictation done", ms }); return; }
    else if (stripWakeWord(text) !== null || parseLocalCommand(text)?.type === "stop" || /^(?:send it|send the (?:email|message)|send)[.!]*$/i.test(text.trim())) endDictation("command"); // "Hey Claude, …" / "send it": back to normal
    else {
      dictation.last = Date.now();
      send({ type: "heard", text, accepted: true, via: "dictating", ms });
      if (running) dictation.queue.push(text); else await typeDictation(text);
      logTiming(`  dictated: "${text}"${running ? " (typed when the current step finishes)" : ""}`);
      return;
    }
  }
  // Claude asked a question: whatever you say next is the answer.
  if (pendingAnswer) {
    send({ type: "heard", text, accepted: true, via: "answer", ms });
    send({ type: "voice-local", text: `You answered: ${text}` });
    const r = pendingAnswer; pendingAnswer = null; r(text);
    return;
  }
  // "Don't do the previous task": forget the most recently paused task (the running one carries on).
  const ctl = controlPhrase(text);
  if (ctl?.kind === "drop-previous" && taskStack.size) {
    const t = taskStack.pop();
    send({ type: "heard", text, accepted: true, via: "task stack", ms });
    send({ type: "voice-local", text, result: `Won't go back to: ${t.said.slice(0, 50)}`, keepTask: !!running });
    logTiming(`heard "${text}" -> task stack: dropped paused task "${t.said.slice(0, 80)}" (${taskStack.size} left)`);
    return;
  }
  // Mac (cloud hearing): a video or podcast on the speakers gets transcribed too. Long talk with no wake word and
  // no command at the start is ignored (a 16 s YouTube monologue once ran as a task).
  if (process.platform === "darwin" && settings.stt === "cloud" && stripWakeWord(text) === null && isBackgroundMonologue(text)) {
    send({ type: "heard", text, accepted: false, via: "speakers? (long talk, no command)", ms });
    logTiming(`heard "${text.slice(0, 120)}${text.length > 120 ? "…" : ""}" -> ignored: long talk with no wake word or command (probably a video on the speakers)`);
    return;
  }
  // While working, only listen for "stop".
  if (running) {
    // "Scratch that": drop the running task and go back to the paused one ("scratch that, open Paint": do that first).
    if (ctl?.kind === "scratch" && !dictation.on) {
      send({ type: "heard", text, accepted: true, via: "scratch that", ms });
      const next = ctl.rest ? { text: ctl.rest, context: "" } : null;
      logTiming(`heard "${text}" -> task stack: dropping the running task${next ? `, then "${next.text}"` : ""}${taskStack.size ? ", then back to the paused one" : ""}`);
      switchTask("scratch", next);
      return;
    }
    // "stop" / "never mind" / "nvm, close it": stop now (and forget paused tasks), then do the rest.
    const { cancel, rest } = splitCancel(text);
    if (cancel) {
      send({ type: "heard", text, accepted: true, via: "stop", ms });
      computer.stopAutoKeys();
      stopAll();
      for (let i = 0; i < 50 && running; i++) await new Promise((r) => setTimeout(r, 100));
      if (rest) return onHeard(rest, 0);
      return;
    }
    // Quick things (volume, next song, open/close an app) work even while Claude is busy.
    if (parseLocalCommand(text) || parseOpenCommand(text) || parseCloseCommand(text)) {
      const r = await tryInstant(text).catch(() => null);
      send({ type: "heard", text, accepted: !!r, via: r ? "instant" : "busy", ms });
      if (r) send({ type: "voice-local", text, result: r, keepTask: true });
      return;
    }
    // Chatter while Claude works ("Yeah.", talking to someone, a video playing): don't add it to the task.
    if (isFiller(text)) { send({ type: "heard", text, accepted: false, via: "busy", ms }); return; }
    if (isMonologue(text, { addressed: stripWakeWord(text) !== null })) {
      send({ type: "heard", text, accepted: false, via: "sounds like a video / someone talking", ms });
      logTiming(`  long speech that never asks Coast anything (${wordsOf(text).length} words) while busy -> not added`);
      return;
    }
    const rtBusy = settings.useRouter !== false ? await getRouter()?.route(text, recent) : null;
    // Pieces of one sentence ("it's March thirty" / "to a" / "second"): right after the last added piece, keep it.
    const pieceOfSentence = Date.now() - (lastAddedAt || 0) < 6000 && text.split(/\s+/).length <= 5;
    if (rtBusy?.route === "not_for_me" && rtBusy.p >= 0.7 && !pieceOfSentence) {
      logTiming(`  router: not for me (${Math.round(rtBusy.p * 100)}%) while busy -> not added`);
      send({ type: "heard", text, accepted: false, via: "router: not for me", ms });
      return;
    }
    // A different, clear command ("open Calculator and add 5 and 7" while it's drawing): pause this task, do that, come back.
    if (settings.taskStack !== false && currentTask && isNewTask(text, rtBusy, { sinceStartMs: Date.now() - currentTask.startedAt, sinceAddedMs: Date.now() - (lastAddedAt || 0) })) {
      const said = cleanHeard(stripWakeWord(text) ?? text);
      send({ type: "heard", text, accepted: true, via: "new task (pausing the current one)", ms });
      logTiming(`  task stack: new task "${said}" (router ${rtBusy ? `${rtBusy.route} ${Math.round(rtBusy.p * 100)}%` : "off"}) -> pausing "${currentTask.said.slice(0, 80)}"`);
      switchTask("pause", { text: said, context: "" });
      return;
    }
    // Said right after a command ("…, go to chatgpt, and ask it to…"): add it to the running task.
    if (Date.now() < burstUntil || (await decide(text, { localGate: voice?.gate, client: null, useHaiku: false })).accept) {
      burstUntil = Date.now() + 20000;
      agent.addInstruction(text); lastAddedAt = Date.now();
      send({ type: "heard", text, accepted: true, via: "added to task", ms });
      send({ type: "action", text: `➕ ${text}` });
      logTiming("  added to the running task");
      return;
    }
    if (!isFiller(text)) {
      agent.addInstruction(`${text} (said while you were working; ignore it if it wasn't for you)`); lastAddedAt = Date.now();
      send({ type: "heard", text, accepted: true, via: "added to task", ms });
      send({ type: "action", text: `➕ ${text}` });
      logTiming("  added to the running task");
      return;
    }
    send({ type: "heard", text, accepted: false, via: "busy", ms });
    return;
  }

  // Right after a command, the next sentence is almost surely a follow-up: skip the checks.
  if (Date.now() < wakeUntil && (!isFiller(text) || parseLocalCommand(text))) {
    wakeUntil = 0;
    burstUntil = Date.now() + 20000;
    send({ type: "heard", text, accepted: true, via: "follow-up", ms });
    const r = await tryInstant(text).catch(() => null);
    if (r) { burstDone.push(r); send({ type: "voice-local", text, result: r }); return; }
    const context = burstDone.length ? `\n\n(Just before this, already done: ${burstDone.join("; ")}. Continue from there.)` : "";
    burstDone = [];
    send({ type: "voice-command", text, context });
    return;
  }

  const tDecide = performance.now();
  const inConversation = Date.now() < burstUntil;
  // Fast path: no separate double-check. The free local model filters obvious chatter;
  // anything that might be for Claude goes straight to Claude, which ignores it if it isn't.
  let d = null;
  // "Yeah." / "Okay." / "Uh": never worth a Claude call.
  if (isFiller(text) && !parseLocalCommand(text)) {
    send({ type: "heard", text, accepted: false, via: "filler", ms });
    return;
  }
  // "scroll down a bit", "skirt a bit more" (misheard), or "a bit more / again" right after a scroll: scroll now.
  const sc = scrollIntent(text) ?? (Date.now() - lastScroll.at < 20000 && /^(?:and |ok(?:ay)? |uh )*(?:a (?:bit|little) more|more|again|keep going|further|a bit further|one more time)\b/i.test(text.trim()) ? lastScroll.dir : null);
  if (sc) {
    const keys = { down: "Page_Down", up: "Page_Up", top: process.platform === "darwin" ? "cmd+Up" : "Home", bottom: process.platform === "darwin" ? "cmd+Down" : "End" }[sc];
    await computer.run("key", { text: keys });
    lastScroll = { at: Date.now(), dir: sc };
    burstUntil = Date.now() + 20000;
    send({ type: "heard", text, accepted: true, via: "instant scroll", ms });
    send({ type: "voice-local", text, result: `Scrolled ${sc}` });
    logTiming(`heard "${text}" -> scroll ${sc} (instant)`);
    return;
  }
  // Just "Hey Claude" (the command comes in the next breath): listen for it.
  if (stripWakeWord(text) === "") {
    wakeUntil = Date.now() + 10000; burstUntil = Date.now() + 20000;
    send({ type: "heard", text, accepted: true, via: "listening…", ms });
    logTiming(`heard "${text}" -> wake word, listening for the command`);
    return;
  }
  // A long stream of words that never speaks to Coast (a YouTube narrator, a podcast, a TV): not a command.
  if (isMonologue(text, { addressed: stripWakeWord(text) !== null })) {
    rememberAside(text);
    send({ type: "heard", text, accepted: false, via: "sounds like a video / someone talking", ms });
    logTiming(`heard "${text.slice(0, 120)}…" (${wordsOf(text).length} words) -> ignore (long speech that never asks Coast anything)`);
    return;
  }
  // "What does this mean?" / "what's this button?": about what's under the mouse pointer right now.
  if (settings.usePointer !== false && isPointerQuestion(stripWakeWord(text) ?? text) && (await answerPointer(text, ms))) return;
  // "switch tab to Google": bring the open tab forward before the router can send it to the web shortcut (a NEW google.com).
  if (tabSwitchTarget(text)) {
    const r = await tryTabSwitch(text).catch(() => null);
    if (r) {
      burstDone.push(r); burstUntil = Date.now() + 20000;
      send({ type: "heard", text, accepted: true, via: "tab switch", ms });
      send({ type: "voice-local", text, result: r });
      logTiming(`heard "${text}" -> ${r}`);
      return;
    }
  }
  const rt = settings.useRouter !== false ? await getRouter()?.route(text, recent) : null;
  if (rt) lastRoute = { ...rt, at: Date.now() };
  // Unsure about a few garbled words ("Okay, closer.", "What", "And the cloud."): most likely not a command.
  if (rt && rt.p < 0.6 && text.split(/\s+/).length <= 4 && !parseLocalCommand(text) && !parseOpenCommand(text) && !parseCloseCommand(text)) {
    send({ type: "heard", text, accepted: false, via: "unclear", ms });
    logTiming(`heard "${text}" | router ${rt.route} only ${Math.round(rt.p * 100)}% -> ignore (unclear)`);
    return;
  }
  if (rt) {
    logTiming(`  router: ${rt.route} (${Math.round(rt.p * 100)}%, ${rt.ms} ms, ${rt.model})`);
    // Chatter: ignore it without asking Claude (unless we're mid-conversation and it's not sure).
    // Never ignore: anything starting with "Hey Claude", or an instruction ("…, put her name above her head") right after a task.
    const addressed = stripWakeWord(text) !== null || (inConversation && looksLikeCommand(text));
    // "Finally, a five star hotel in Switzerland" (misheard "find me"): something to find/book is never dropped here; Gemini decides.
    const wantsSomething = text.split(/\s+/).length >= 4 && /\b(?:hotels?|resort|restaurant|flights?|tickets?|book|booking|reserve|suite|rooms?)\b/i.test(text) && !/\b(?:was|were|looked|loved|hated|stayed)\b/i.test(text);
    // Talk in the room that the router half-thinks is a quick action ("We're naming 20 NBA players…" -> instant 79% closed a tab):
    // a quick action without "Hey Coast" must sound like a command, or the router must be very sure.
    if ((rt.route === "instant" || rt.route === "click") && !addressed && rt.p < 0.9 && !startsLikeCommand(text) && !parseLocalCommand(text) && !parseOpenCommand(text) && !parseCloseCommand(text) && !scrollIntent(text)) {
      rememberAside(text);
      send({ type: "heard", text, accepted: false, via: "router: not sure it's for me", ms });
      logTiming(`heard "${text}" | router ${rt.route} only ${Math.round(rt.p * 100)}%, doesn't sound like a command -> ignore`);
      return;
    }
    if (rt.route === "not_for_me" && !addressed && !wantsSomething && rt.p >= (inConversation ? 0.7 : 0.6)) {
      rememberAside(text);
      send({ type: "heard", text, accepted: false, via: "router: not for me", ms });
      logTiming(`heard "${text}" | speech-to-text ${ms} ms | router ${rt.ms} ms -> ignore (not for me)`);
      return;
    }
    // A website: get the exact address with one quick text call and open it. No screenshots, no agent.
    // One web address covers it, unless the sentence also opens a real app ("open Spotify and search YouTube…").
    const opensApp = splitSteps(text).some((x) => {
      const m = /\b(?:open|launch|start)\s+(?:up\s+)?(?:my\s+|the\s+)?([a-z0-9][\w .+-]{1,30}?)(?:\s+(?:and|then)\b|[,.!?]|$)/i.exec(x);
      return m && !isBrowserWord(m[1]) && resolveTarget(m[1], apps)?.kind === "app";
    });
    const plainInstant = rt.route === "instant" && splitSteps(text).length === 1 && (parseOpenCommand(text) || parseLocalCommand(text) || parseCloseCommand(text));
    const webby = /\b(?:gmail|mail|inbox|youtube|google|website|site|page|search|maps?|netflix|amazon|reddit|wikipedia|twitter|instagram|facebook|linkedin|news|weather)\b|\.\w{2,}\b/i.test(text);
    // Finding/booking something goes through the planning step instead (a specific hotel's own page, not a search page).
    const shopping = /\b(?:book|booking|reserve|hotels?|resort|restaurant|table|flights?|tickets?|buy|order|rent)\b/i.test(text);
    if ((rt.route === "web" || (rt.route === "instant" && !plainInstant && webby)) && !opensApp && !shopping) {
      const r = await openWeb(text).catch((e) => { logTiming(`  web shortcut failed: ${e.message}`); return null; });
      if (r) {
        burstDone.push(r); burstUntil = Date.now() + 20000;
        send({ type: "heard", text, accepted: true, via: "router: web", ms });
        send({ type: "voice-local", text, result: r });
        logTiming(`heard "${text}" | router ${rt.ms} ms -> web: ${r}`);
        return;
      }
    }
    // A simple on-screen action ("press play", "scroll down", "go back"): Kettei + Windows' button list, no Claude.
    if (rt.route === "click" && splitSteps(text).length === 1 && settings.quickClicks !== false) {
      const r = await quickAction(getRouter(), text, quickIo()).catch((e) => { logTiming(`  quick action failed: ${e.message}`); return null; });
      if (r) {
        burstDone.push(r); burstUntil = Date.now() + 20000;
        send({ type: "heard", text, accepted: true, via: "router: quick", ms });
        send({ type: "voice-local", text, result: r });
        if (/^scroll (down|up)/.test(r)) lastScroll = { at: Date.now(), dir: r.includes("up") ? "up" : "down" };
        logTiming(`heard "${text}" | router ${rt.ms} ms -> quick: ${r}`);
        return;
      }
      // Kettei couldn't do it from Windows' button list: one sharp look by Gemini Flash-Lite (~0.8 s) before the full Claude loop.
      const gk = getVercelKey();
      if (gk && settings.geminiClicks !== false && isClickWords(text)) {
        const shot = await computer.sharpShot().catch(() => null);
        const pt = shot && await geminiPoint(gk, shot, text);
        if (pt && !pt.error) {
          const [sx, sy] = computer.shotFrom(pt.x, pt.y, shot.width);
          await quickIo().click(sx, sy);
          const r = `Clicked ${pt.label ? `"${pt.label}"` : "it"} (Gemini, ${pt.ms} ms)`;
          burstDone.push(r); burstUntil = Date.now() + 20000;
          send({ type: "heard", text, accepted: true, via: "router: gemini click", ms });
          send({ type: "voice-local", text, result: r });
          logTiming(`heard "${text}" | router ${rt.ms} ms -> gemini click at ${sx},${sy} ${pt.ms} ms`);
          return;
        }
        logTiming(`  gemini click: ${pt?.error ? `error ${pt.error}` : "not sure / not on screen"}, Claude does it`);
      } else logTiming("  quick action: not sure, Claude does it");
    }
    // "big": Haiku first too (cost: Sonnet is ~10-20x a Haiku step); it switches to Sonnet only if stuck, and writing jobs start on Sonnet anyway.
    d = { accept: true, text: cleanHeard(stripWakeWord(text) ?? text), via: `router: ${rt.route}`, cost: 0 }; // "Hey Coast, open Spotify" -> "open Spotify" (else it counts as 2 steps and skips the instant path)
  } else {
    d = await decide(text, { inConversation, localGate: voice?.gate, client: null, recent, useHaiku: false });
    if (!d.accept && d.via === "local" && (looksLikeCommand(d.text) || inConversation)) {
      d = { ...d, accept: true, via: "maybe (Claude decides)", maybe: true };
    }
  }
  if (d.cost && agent) agent.totalCost += d.cost;
  // Just "Hey Claude" (then a pause): the next thing you say is for Claude.
  if (d.via === "wake word only") {
    wakeUntil = Date.now() + 10000;
    burstUntil = Date.now() + 20000;
    send({ type: "heard", text, accepted: true, via: "listening…", ms });
    logTiming(`heard "${text}" -> wake word, listening for the command`);
    return;
  }
  send({ type: "heard", text, accepted: d.accept, via: d.via, ms });
  logTiming(`heard "${text}" | speech-to-text ${ms} ms | decide ${Math.round(performance.now() - tDecide)} ms via ${d.via} -> ${d.accept ? "ACT" : "ignore"}`);
  if (!d.accept) return;
  if (Date.now() > burstUntil) burstDone = []; // new conversation
  burstUntil = Date.now() + 20000;

  // Not busy: plain "stop" still stops a game that's playing in the background.
  if (parseLocalCommand(d.text)?.type === "stop") {
    const n = computer.stopAutoKeys();
    if (n) send({ type: "voice-local", text: d.text, result: "Stopped playing" });
    return;
  }
  if (splitSteps(d.text).length === 1) {
    try {
      const r = await tryInstant(d.text);
      if (r) { burstDone.push(r); send({ type: "voice-local", text: d.text, result: r }); logTiming(`  instant: ${r}`); return; }
    } catch (e) { send({ type: "error", message: e.message }); return; }
  }
  let context = burstDone.length ? `\n\n(Just before this, already done: ${burstDone.join("; ")}. Continue from there.)` : "";
  if (d.via !== "wake word" && d.via !== "instant") {
    context += `\n\n(Heard by the always-on microphone. Recently said: ${recent.slice(-3).map((r) => `"${r}"`).join(" ") || "nothing"}. ` +
      `If earlier in this conversation the user asked you to keep doing something with what they say (draw it, write it down, translate it, react to it), this IS for you: keep doing it. ` +
      `Only call not_for_me when it's clearly chatter with someone else.)`;
  }
  burstDone = [];
  send({ type: "voice-command", text: d.text, context });
}

// Mac: no Dock icon (the island is the app), like a menu-bar app.
if (process.platform === "darwin") app.dock?.hide();

app.whenReady().then(async () => {
  settings = loadSettings();
  vault = new Vault({ portable: PORTABLE, safeStorage, settings });
  if (PORTABLE) saveSettingsFile(settings);
  // First start after "Install on this PC": keys handed over by the USB copy.
  const handed = takeKeys(process.env);
  if (!PORTABLE && storeKeys(handed, settings, vault)) saveSettingsFile(settings);
  if (dropOldKeys()) saveSettingsFile(settings);
  setTimeout(() => runUpdateCheck(), 4000); // once the window is up
  setTimeout(() => uploadVoiceRecordings().catch((e) => logTiming(`voice upload failed: ${e.message}`)), 20000);
  if (settingsRecovered) logTiming(`settings.json was damaged: restored from ${path.basename(settingsRecovered)}`);
  if (PORTABLE) logTiming(`USB copy: data in ${app.getPath("userData")}, key saved: ${!!settings.vercelKeyEnc}, readable: ${!!getVercelKey()}, PIN: ${vault.needsPin ? "locked" : settings.pinCheck ? "unlocked" : "none"}`);
  logTiming(`=== App started${LOW_END ? ` | slow-PC mode (${Math.round(os.totalmem() / 1e9)} GB, ${os.cpus().length} cores)` : ""} | speed ${settings.model} | hearing ${settings.stt} | log copy in Google Drive: ${findMyDrive() ?? "Google Drive for desktop not found"} ===`);
  // Installed Windows app: become "Coast Agent.exe" with the current logo (code updates never touch the exe).
  if (app.isPackaged && !PORTABLE) { // never on a USB stick: copying a 180 MB exe there is slow and got cut off
    const next = await rebrand({ execPath: process.execPath, srcDir: here, log: logTiming }).catch((e) => { logTiming(`rebrand failed: ${e.message}`); return null; });
    if (next) { app.relaunch({ execPath: next, args: [] }); app.exit(0); return; }
  }
  host = new WinHost(path.join(here, "winctl.ps1"));
  computer = new Computer(host);
  // Live view: 5 frames a second, last 15 seconds, in memory only.
  computer.live = new LiveView(computer, path.join(here, "winctl.ps1"));
  computer.live.setFps(FPS_IDLE);
  if (settings.liveView !== false) computer.init().then(() => computer.live.start()).catch(() => {});
  host.onLog = (m) => logTiming(m);
  computer.uiHost.onLog = (m) => logTiming(`(buttons helper) ${m}`);
  computer.init().then(loadApps).catch((e) => send({ type: "error", message: e.message }));
  if (process.platform === "darwin") setTimeout(() => checkMacPermissions("start"), 3000);
  if (cliKind()) applyEngine(); // my subscription: start the CLI now so the first task doesn't wait for it
  setInterval(loadApps, 10 * 60 * 1000);

  // While Claude uses the mouse, let clicks pass through our bar.
  const mouseActions = new Set(["left_click", "right_click", "middle_click", "double_click", "triple_click",
    "left_click_drag", "left_mouse_down", "left_mouse_up", "scroll", "mouse_move"]);
  const agentComputer = {
    init: () => computer.init(),
    listWindows: () => computer.listWindows(),
    look: (o) => computer.look(o),
    history: () => (computer.live?.running ? computer.live.history() : []),
    lookBack: (sec) => (computer.live?.running ? computer.live.at(sec) : null),
    findUi: (q) => computer.findUi(q),
    startAutoKeys: (k, i, sec) => computer.startAutoKeys(k, i, sec),
    stopAutoKeys: () => computer.stopAutoKeys(),
    screenshot: () => computer.screenshot(),
    run: async (name, input) => {
      const pass = mouseActions.has(name);
      if (pass) { actionActive = true; applyMouse(); }
      try { return await computer.run(name, input); }
      finally { if (pass && name !== "left_mouse_down") { actionActive = false; applyMouse(); } }
    },
  };

  agent = new Agent({
    client: null,
    computer: agentComputer,
    openApp: checkedOpen,
    mediaControl: async (app, action) => {
      try { await computer.host.send("appmedia", { name: app.toLowerCase(), action }); return `Done: ${action} ${app}.`; }
      catch (e) { return `Couldn't control ${app}: ${e.message}`; }
    },
    draw,
    waitUi,
    lookThroughCamera,
    setPref: async (name, input) => {
      if (name === "set_answer_style") {
        settings.answerStyle = { position: input.position || "island", seconds: Math.max(2, Math.min(60, Number(input.seconds) || 8)) };
        saveSettingsFile(settings);
        return `Replies will show: ${settings.answerStyle.position}${settings.answerStyle.position === "hidden" || settings.answerStyle.position === "island" ? "" : ` (fade after ${settings.answerStyle.seconds}s)`}`;
      }
      const prefs = settings.prefs || [];
      const t = String(input.text || "").trim();
      if (input.remove) {
        const low = t.toLowerCase();
        const i = prefs.findIndex((p) => p.toLowerCase().includes(low) || low.includes(p.toLowerCase()));
        if (i >= 0) prefs.splice(i, 1);
      } else if (t) prefs.push(t);
      settings.prefs = prefs.slice(-25);
      saveSettingsFile(settings);
      return input.remove ? "Preference removed" : `Remembered: ${t}`;
    },
    getContext: () => {
      const parts = [];
      if (settings.prefs?.length) parts.push(`User preferences (always follow): ${settings.prefs.map((p) => `- ${p}`).join(" ")}`);
      const a = settings.answerStyle;
      if (a && a.position !== "island") parts.push(`Replies are shown ${a.position === "hidden" ? "nowhere (keep them minimal)" : `in a card at the ${a.position} of the screen, automatically`}: just reply normally, don't draw your answer yourself.`);
      return parts.length ? `\n\n(${parts.join(" ")})` : "";
    },
    setSound: async ({ sound, count, instruction, keys, clear }) => {
      const st = voice?.engine.sounds;
      if (!st) return "Sound actions need the microphone on (voice ready) first.";
      const r = st.resolve(sound, count);
      if (!r) return `I don't know the sound "${sound}". Try clap, snap, whistle or knock.`;
      const list = (settings.soundActions || []).filter((a) => !(a.label === r.label && a.count === r.count));
      if (clear) { settings.soundActions = list; saveSettingsFile(settings); st.setActions(list); return `Removed the ${sound} action`; }
      if (keys) comboToVks(keys); // throws if the key name is unknown
      list.push({ sound, ...r, instruction: instruction || "", keys: keys || "" });
      settings.soundActions = list;
      saveSettingsFile(settings);
      st.setActions(list);
      return `Set: ${r.count > 1 ? `${r.count}× ` : ""}${r.label} → ${keys ? `press ${keys}` : instruction}`;
    },
    onEvent: send,
    askUser: (question, signal) =>
      new Promise((resolve, reject) => {
        pendingAnswer = (text) => { releaseFocus(); resolve(text); };
        signal?.addEventListener("abort", () => { pendingAnswer = null; reject(new StoppedError()); }, { once: true });
      }),
  });

  // Let our own window use the microphone.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "media"));
  if (process.platform === "darwin") systemPreferences.askForMediaAccess("camera").catch(() => {});
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === "media");
  if (process.platform === "darwin") systemPreferences.askForMediaAccess("microphone").catch(() => {});

  createWindow();
  createOverlay();
  // Fresh install: the welcome tour (a USB copy waits until its PIN is entered).
  if (!settings.onboarded && !vault.needsPin) setTimeout(openOnboarding, 1500);

  globalShortcut.register("Control+Alt+Space", () => showAndFocus());
  globalShortcut.register("Control+Alt+V", () => send({ type: "toggle-mic" }));
  globalShortcut.register("Control+Alt+X", () => stopAll());

  app.on("second-instance", showAndFocus);
});

// Quitting while the music is turned down: put it back first.
let unduckedForQuit = false;
app.on("before-quit", (e) => {
  if (!ducked || unduckedForQuit) return;
  e.preventDefault();
  unduckedForQuit = true;
  const done = () => { ducked = false; app.quit(); };
  computer.host.send("unduck").then(done, done);
  setTimeout(done, 1000);
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  running?.abort();
  cliEngine?.stop();
  host?.stop();
  computer?.live?.stop();
  computer?.live?.host?.stop();
  computer?.uiHost?.stop();
});
app.on("window-all-closed", () => app.quit());

// ---------- IPC ----------
ipcMain.handle("run", async (_e, textIn) => {
  let text = String(textIn);
  if (running) return { error: "Already working on something. Press Stop first." };
  awaitingNext = 0; // a paused task's replacement (or anything else) is starting
  const resuming = pendingResume && text.includes("(Resuming a paused task") ? pendingResume : null;
  pendingResume = null;

  // Long requests are done step by step: instant steps right away (free),
  // and Claude takes over from the first step that needs thinking.
  const steps = splitSteps(String(text));
  const doneSteps = [];
  while (steps.length) {
    const r = await tryInstant(steps[0]);
    if (!r) break;
    doneSteps.push(r);
    steps.shift();
    if (steps.length) { send({ type: "action", text: `↗ ${r}` }); await new Promise((res) => setTimeout(res, 700)); }
  }
  if (!steps.length) {
    send({ type: "done", text: doneSteps.join(" · ") });
    scheduleResume();
    return { text: doneSteps.join(" · "), cost: 0 };
  }
  if (doneSteps.length) {
    text = `${steps.join(", then ")}\n\n(Already done just now, don't redo: ${doneSteps.join("; ")}. Wait a moment for pages to load if needed.)`;
  }

  text += asidesNote(text);
  if (!resuming && isDictationStart(String(text).split(/\n\n\(/)[0])) {
    startDictation();
    text += "\n\n(Dictation: put the cursor in the right text field and type only what the user has dictated so far (e.g. the greeting), then finish right away. Everything they say next is typed automatically by the app — don't wait for it, don't send.)";
  }
  const c = getClient();
  const gk = getVercelKey();
  const startSmart = Date.now() - nextStartSmart < 5000; nextStartSmart = 0;
  // Gemini first (Ori 2026-12-26), Claude (Haiku -> Sonnet for a few steps) when it hands over.
  // Camera and drawing on the screen are Claude-only tools: Gemini always handed those over (~1.5 s lost) and said "I can't".
  const claudeOnly = needsClaudeTools(String(text).split(/\n\n\(/)[0]);
  // My subscription: the whole task loop runs on the user's Claude Code / Codex (camera/drawing tasks still need the paid Claude, if there's a key).
  const useCli = !!cliKind() && !(claudeOnly && c);
  if (useCli && !cliEngine) applyEngine();
  const geminiFirst = !useCli && !!gk && settings.geminiFirst !== false && (settings.model ?? "auto") === "auto" && !startSmart && !claudeOnly;
  if (!c && !geminiFirst && !useCli) { scheduleResume(); return { error: "Add your Vercel AI Gateway key in Settings first." }; }
  agent.client = c;
  checkMacPermissions("task");
  running = new AbortController();
  const task = currentTask = { said: String(text).split(/\n\n\(/)[0].trim(), did: [], opened: new Set(resuming?.opened ?? []), startedAt: Date.now() };
  const opened = [...task.opened];
  lastAddedAt = Date.now(); // the next few words right after starting are usually the rest of the sentence
  computer.live?.setFps(FPS_BUSY); // working: more frames = shorter waits
  // Hand the keyboard back to whatever window the user was in.
  releaseFocus();
  try {
    var costBefore = agent.totalCost;
    // Think first: "5 star hotel in Italy, book it" -> open that hotel's own booking page now (no Google, no calendar hunting).
    const plan = c && !useCli && !(resuming && resuming.opened.size) ? await thinkFirst(String(text)).catch((e) => { if (e instanceof StoppedError) throw e; logTiming(`  plan failed: ${e.message}`); return null; }) : null;
    // "Find me a hotel in Paris" = open the hotel's page and stop. Rooms, rates, carts and booking only when asked for (Ori 2026-12-28).
    const said0 = String(text).split(/\n\n\(/)[0];
    const wantsMore = /\b(?:book|booking|reserve|reservation|rooms?|suites?|rates?|availability|available|prices?|cost|how much|check[- ]?in|check[- ]?out|dates?|nights?|tonight|tomorrow|weekend|guests?|people|adults?|cart|buy|order|pay)\b/i.test(said0);
    if (plan && !wantsMore) {
      send({ type: "done", text: `Opened ${plan.pick}` });
      logTiming(`  find only: opened ${plan.pick}, nothing more (no rooms/rates/booking asked)`);
      return { text: `Opened ${plan.pick}`, cost: agent.totalCost - costBefore };
    }
    if (plan) text += `\n\n(Already opened for this task: ${plan.pick} — ${plan.url}. It is on screen now: continue on that page (dates/guests may already be filled in from the address). Don't search Google or open other sites unless this page is wrong.${plan.summary ? ` The app's background browser already researched it: ${plan.summary}.` : ""}${plan.filled ? ` Still to do on this page: ${plan.filled}` : ""})`;
    if (useCli) {
      const said = String(text).split(/\n\n\(/)[0];
      const mustAct = stripWakeWord(said) !== null || (Date.now() - lastRoute.at < 8000 && lastRoute.route !== "not_for_me" && lastRoute.p >= 0.7)
        || !/Heard by the always-on microphone/.test(String(text));
      let g;
      try {
        g = await getCliAgent().run(String(text), { signal: running.signal, StoppedError, mustAct });
      } catch (e) {
        if (e instanceof StoppedError || running?.signal.aborted) throw e;
        const msg = cliProblemText(cliKind(), e);
        logTiming(`  ${cliEngine?.label ?? "CLI"} can't run the task: ${e.message}`);
        send({ type: "error", message: msg });
        return { error: msg };
      }
      if (g.ignored) { lastRunIgnored = true; rememberAside(text); logTiming(`  ${cliEngine.label}: not for me, ignored (kept as background for the next task)`); return { text: "", ignored: true, cost: 0 }; }
      if (g.handoff) {
        logTiming(`  ${cliEngine.label} stopped: ${g.handoff.reason}`);
        const msg = `I got stuck (${g.handoff.reason}).`;
        send({ type: "done", text: msg });
        return { text: msg, cost: 0 };
      }
      return g;
    }
    if (geminiFirst) {
      const said = String(text).split(/\n\n\(/)[0];
      const mustAct = stripWakeWord(said) !== null || (Date.now() - lastRoute.at < 8000 && lastRoute.route !== "not_for_me" && lastRoute.p >= 0.7)
        || !/Heard by the always-on microphone/.test(String(text)); // typed tasks are always meant
      const g = await getGeminiAgent().run(String(text), { gatewayKey: gk, signal: running.signal, StoppedError, mustAct, opened });
      addSpend(g.cost, "gemini");
      logTiming(`  Gemini task cost $${g.cost.toFixed(4)}${g.handoff ? ` -> Claude takes over (${g.handoff.reason})` : ""}`);
      if (g.ignored) { lastRunIgnored = true; rememberAside(text); logTiming("  Gemini: not for me, ignored (kept as background for the next task)"); return { text: "", ignored: true, cost: g.cost }; }
      if (!g.handoff) return g;
      if (!c) { send({ type: "done", text: `I got stuck (${g.handoff.reason}).` }); return { error: g.handoff.reason }; }
      send({ type: "action", text: "Claude is taking over" });
      text += `\n\n(A faster assistant started this task${g.handoff.did.length ? ` and already did: ${g.handoff.did.join("; ")}` : ""}. It stopped because: ${g.handoff.reason}. That assistant has fewer tools than you: YOU can use the webcam (look_through_camera) and draw/write on the screen (draw_on_screen, clear_drawings), so don't repeat its "I can't". Continue from the screen as it is now; don't redo what's done.)`;
    }
    const earlier = geminiAgent?.summary();
    if (earlier && !geminiFirst) text += `\n\n(Earlier requests, done by the faster assistant: ${earlier}.)`;
    const result = await agent.run(String(text), {
      startSmart,
      model: settings.model,
      effort: settings.effort,
      maxSteps: settings.maxSteps,
      signal: running.signal,
      opened: [...task.opened],
      freshLook: !!resuming,
    });
    if (result?.ignored) { lastRunIgnored = true; rememberAside(text); logTiming("  Claude: not for me, ignored (kept as background for the next task)"); }
    return result;
  } catch (e) {
    // Paused for another command, or dropped with "scratch that": not a stop.
    if (switching?.task === task && (e instanceof StoppedError || running?.signal.aborted)) {
      const sw = switching; switching = null;
      if (sw.kind === "pause") {
        task.pausedFor = sw.next?.text || "";
        taskStack.push(task);
        send({ type: "action", text: `⏸ Paused: ${task.said.slice(0, 60)}` });
        logTiming(`  task stack: paused "${task.said.slice(0, 80)}" (${taskStack.size} paused)`);
      } else send({ type: "action", text: "Dropped that task" });
      if (sw.next) { awaitingNext = Date.now(); send({ type: "voice-command", text: sw.next.text, context: "" }); } // the island starts it as soon as this one has ended
      task.switched = true;
      return { paused: true };
    }
    if (e instanceof StoppedError || running?.signal.aborted) {
      send({ type: "done", text: "Stopped." });
      return { stopped: true };
    }
    const message = friendlyError(e);
    logTiming(`  TASK ERROR: ${e?.stack || e}`);
    send({ type: "error", message });
    return { error: message };
  } finally {
    const taskCost = agent.totalCost - (costBefore ?? agent.totalCost);
    if (taskCost > 0) {
      addSpend(taskCost);
      trackRouterCost();
      logTiming(`  task cost $${taskCost.toFixed(4)} | this month: Claude $${settings.spend.claude.toFixed(3)}, Gemini $${(settings.spend.gemini ?? 0).toFixed(3)}, Sqwish $${(settings.spend.sqwish ?? 0).toFixed(4)}`);
    }
    computer.live?.setFps(FPS_IDLE); // idle: 5 a second (Ori), 2 on slow PCs; last 15 s
    if (dictation.on) flushDictation().catch(() => {});
    if (!lastRunIgnored) burstUntil = Date.now() + 20000; // keep listening for follow-ups ("yes, count it", "now do B")
    lastRunIgnored = false;
    running = null;
    if (currentTask === task) currentTask = null;
    agent.setSteer?.(null);
    pendingAnswer = null;
    actionActive = false;
    applyMouse();
    // Done (or failed): back to a paused task, if any. Paused just now: the new task's own end resumes it (9 s = safety net).
    scheduleResume(task.switched && awaitingNext ? 9000 : 400);
  }
});

function friendlyError(e) {
  const s = e?.status;
  if (s === 401) return "Vercel rejected the key in Settings. It must be the AI Gateway key (Vercel → AI Gateway → API Keys, starts with vck_).";
  if (s === 402 || /credit balance/i.test(e?.message)) return "Your API account is out of credit. Add credit at platform.claude.com (Billing).";
  if (s === 429) return "Too many requests right now. Wait a minute and try again.";
  if (s === 529 || s === 503) return "Claude is overloaded right now. Try again in a moment.";
  return e?.message || String(e);
}

ipcMain.handle("stop", () => {
  stopAll();
  return true;
});

ipcMain.handle("new-chat", () => {
  if (running) return false;
  agent.reset();
  return true;
});

ipcMain.handle("answer", (_e, text) => {
  const r = pendingAnswer;
  pendingAnswer = null;
  r?.(String(text));
  return !!r;
});

ipcMain.handle("voice-start", async () => {
  try {
    await initVoice();
    listening = true;
    return true;
  } catch {
    return false;
  }
});
ipcMain.handle("train-start", () => startTraining());
ipcMain.handle("train-skip", () => {
  if (!training) return;
  training.i++;
  if (training.i < training.sentences.length) trainStep(); else if (training.results.length) finishTraining(); else { training = null; send({ type: "train", state: "cancelled" }); }
});
ipcMain.handle("train-offered", () => { settings.trainOffered = true; saveSettingsFile(settings); });
ipcMain.handle("train-cancel", () => { training = null; send({ type: "train", state: "cancelled" }); });
ipcMain.handle("voice-stop", () => {
  listening = false;
  voice?.engine.reset();
  return true;
});
ipcMain.on("audio", (_e, samples) => {
  if (!listening || !voice) return;
  const f = samples instanceof Float32Array ? samples : Float32Array.from(samples);
  if (prompter) prompterAudio(f);
  voice.engine.feed(f);
});

// ---------- "Record my voice": teleprompter recordings for training a model on the user's own voice ----------
// Each sentence = one 16 kHz WAV + its exact text (metadata.jsonl), in the app's data folder and copied to
// Google Drive ("Claude Agent/voice-recordings") so the training side can fetch them. Nothing is acted on meanwhile.
let prompter = null; // { dir, drive, chunks: [Float32Array], levelAt }
let prompterWin = null;
function prompterAudio(f) {
  prompter.chunks.push(f);
  let sum = 0; for (let k = 0; k < f.length; k++) sum += f[k] * f[k];
  if (Date.now() - prompter.levelAt > 80) { prompter.levelAt = Date.now(); prompterWin?.webContents.send("prompter", { type: "level", level: Math.sqrt(sum / f.length) }); }
}
/** Cut long silence before/after the speech (keep 0.4 s on each side). */
function trimSilence(x) {
  const win = 320, thr = 0.012; // 20 ms windows
  let first = -1, last = -1;
  for (let k = 0; k + win <= x.length; k += win) {
    let sum = 0; for (let m = k; m < k + win; m++) sum += x[m] * x[m];
    if (Math.sqrt(sum / win) > thr) { if (first < 0) first = k; last = k + win; }
  }
  if (first < 0) return x;
  return x.slice(Math.max(0, first - 6400), Math.min(x.length, last + 6400));
}
function wavBuffer(samples) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(samples.length * 2, 40);
  for (let k = 0; k < samples.length; k++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[k] * 32767))), 44 + k * 2);
  return b;
}
function openPrompterWindow() {
  if (prompterWin && !prompterWin.isDestroyed()) { prompterWin.show(); prompterWin.focus(); return; }
  prompterWin = new BrowserWindow({
    width: 1000, height: 640, minWidth: 700, minHeight: 480, title: "Coast · Record my voice", autoHideMenuBar: true, backgroundColor: "#121213",
    icon: path.join(here, process.platform === "win32" ? "icon.ico" : "icon.png"),
    webPreferences: { preload: path.join(here, "preload.cjs"), contextIsolation: true, nodeIntegration: false },
  });
  prompterWin.loadFile(path.join(here, "ui", "prompter.html"));
  prompterWin.on("closed", () => { prompterWin = null; prompter = null; saveSettingsFile(settings); uploadVoiceRecordings().catch(() => {}); });
}
ipcMain.on("open-prompter", () => { settingsWin?.close(); openPrompterWindow(); });
ipcMain.handle("prompter-begin", () => {
  const sentences = prompterSentences();
  const dir = path.join(app.getPath("userData"), "voice-recordings");
  fs.mkdirSync(dir, { recursive: true });
  const md = findMyDrive();
  const drive = md ? path.join(md, "Claude Agent", "voice-recordings") : null;
  if (drive) try { fs.mkdirSync(drive, { recursive: true }); } catch {}
  prompter = { dir, drive, chunks: [], levelAt: 0 };
  if (!listening) send({ type: "toggle-mic" }); // recording needs the mic on
  const st = settings.prompter || { index: 0, words: 0, count: 0 };
  logTiming(`voice recording opened (at sentence ${st.index + 1}, ${st.words} words so far)`);
  return { sentences, startIndex: Math.min(st.index, sentences.length), words: st.words, count: st.count, folder: drive ? "Google Drive › Claude Agent › voice-recordings" : dir };
});
ipcMain.handle("prompter-redo", () => { if (prompter) prompter.chunks = []; return true; });
ipcMain.handle("prompter-mark", async (_e, { index, text, keep }) => {
  if (!prompter) return { error: "Not recording." };
  const chunks = prompter.chunks; prompter.chunks = [];
  const st = settings.prompter || { index: 0, words: 0, count: 0 };
  st.index = index + 1;
  let saved = false, warn = "";
  if (keep) {
    const n = chunks.reduce((a, c) => a + c.length, 0);
    if (n < 16000 * 0.6) warn = "That one was too short to save (is the mic on?) — skipped.";
    else if (n > 16000 * 90) warn = "That one was very long (over a minute) — skipped. Press R and read it again.";
    else {
      let all = new Float32Array(n); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
      all = trimSilence(all);
      const name = `${String(index).padStart(5, "0")}.wav`;
      const wav = wavBuffer(all);
      const line = JSON.stringify({ file: name, text, seconds: +(n / 16000).toFixed(2), at: new Date().toISOString() }) + "\n";
      fs.writeFileSync(path.join(prompter.dir, name), wav);
      fs.appendFileSync(path.join(prompter.dir, "metadata.jsonl"), line);
      if (prompter.drive) {
        const d = prompter.drive;
        fs.promises.writeFile(path.join(d, name), wav).then(() => fs.promises.appendFile(path.join(d, "metadata.jsonl"), line)).catch((e) => logTiming(`  recording copy to Drive failed: ${e.message}`));
      }
      st.words += text.split(/\s+/).length; st.count++; saved = true;
    }
  }
  settings.prompter = st;
  clearTimeout(prompterSave); prompterSave = setTimeout(() => saveSettingsFile(settings), 1500);
  return { saved, warn };
});
let prompterSave = null;

/** Send new "Record my voice" files to our private storage (for training the voice model). Safe to call often. */
async function fetchPersonalVoice(dir) {
  const key = getVercelKey();
  if (!key || settings.personalVoice !== true || hasPersonal(dir)) return;
  logTiming("personal voice model: downloading (about 890 MB, once)");
  const ok = await downloadPersonal(dir, async () => {
    const r = await fetch(`${UPDATE_SERVER}/api/voice-model?name=${PERSONAL_MODEL}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`links ${r.status}`);
    return r.json();
  }, (m) => logTiming(m));
  if (ok && voice?.engine) {
    const on = await voice.engine.reloadAsr(true);
    logTiming(`personal voice model ${on ? "is now writing what you say" : "downloaded"}`);
    if (on) send({ type: "voice-local", text: "", result: "Your personal voice model is on 🎙️" });
  }
}

let voiceUploading = false;
async function uploadVoiceRecordings() {
  const key = getVercelKey();
  const dir = path.join(app.getPath("userData"), "voice-recordings");
  if (voiceUploading || !key || !fs.existsSync(dir)) return;
  voiceUploading = true;
  try {
    const done = new Set(settings.voiceUploaded || []);
    const todo = fs.readdirSync(dir).filter((f) => /^\d{5}\.wav$/.test(f) && !done.has(f)).sort();
    if (!todo.length) return;
    let ok = 0;
    const up = async (name) => {
      const r = await fetch(`${UPDATE_SERVER}/api/voice-upload?name=${name}`, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/octet-stream" }, body: fs.readFileSync(path.join(dir, name)), signal: AbortSignal.timeout(60000) });
      if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 120)}`);
    };
    for (const f of todo) {
      try { await up(f); done.add(f); ok++; }
      catch (e) { logTiming(`  voice upload stopped at ${f}: ${e.message}`); break; }
      if (ok % 25 === 0) { settings.voiceUploaded = [...done]; saveSettingsFile(settings); }
    }
    if (ok && fs.existsSync(path.join(dir, "metadata.jsonl"))) await up("metadata.jsonl").catch((e) => logTiming(`  voice metadata upload failed: ${e.message}`));
    settings.voiceUploaded = [...done]; saveSettingsFile(settings);
    logTiming(`voice recordings uploaded for training: ${ok} new, ${done.size} total`);
  } finally { voiceUploading = false; }
}
ipcMain.handle("prompter-end", () => {
  const st = settings.prompter || { words: 0, count: 0 };
  logTiming(`voice recording paused: ${st.count} sentences, ${st.words} words saved`);
  saveSettingsFile(settings);
  prompter = null;
  uploadVoiceRecordings().catch((e) => logTiming(`voice upload failed: ${e.message}`));
  return true;
});

ipcMain.handle("get-settings", () => ({
  model: settings.model,
  effort: settings.effort,
  speak: settings.speak,
  maxSteps: settings.maxSteps,
  listen: settings.listen,
  haikuCheck: settings.haikuCheck,
  showHeard: settings.showHeard,
  earlyStart: settings.earlyStart !== false,
  usePointer: settings.usePointer !== false,
  voiceTrained: !!settings.voiceProfile,
  trainOffered: !!settings.trainOffered,
  onboarded: !!settings.onboarded,
  liveWords: settings.liveWords === true,
  hasVercelKey: !!getVercelKey(),
  duckMusic: settings.duckMusic !== false,
  allowTyping: !!settings.allowTyping,
  spend: settings.spend?.month === new Date().toISOString().slice(0, 7) ? settings.spend : { claude: 0, sqwish: 0 },
  sensitivity: settings.sensitivity,
  stt: settings.stt,
  hasElevenKey: !!getElevenKey(settings),
  liveView: settings.liveView !== false,
  micDevice: settings.micDevice,
  hasKey: !!getApiKey(settings),
  portable: PORTABLE,
  needsPin: !!vault?.needsPin,
  hasPin: !!settings.pinCheck,
  packaged: app.isPackaged,
  hasSqwishKey: !!vault?.decrypt(settings.sqwishKeyEnc),
  geminiFirst: settings.geminiFirst !== false,
  engine: cliKind() ?? "pay",
  cliModel: settings.cliModel ?? {},
  personalVoice: settings.personalVoice === true,
  geminiClicks: settings.geminiClicks !== false,
  useRouter: settings.useRouter !== false,
  models: Object.entries(MODELS).map(([id, m]) => ({ id, label: m.label })),
}));

// Settings > Engine: is Claude Code / Codex installed and logged in? (no secrets: just yes/no and a message)
ipcMain.handle("cli-status", async (_e, kind) => {
  if (!isCliEngine(kind)) return null;
  const st = await checkCli(kind).catch((e) => ({ kind, installed: false, loggedIn: false, message: e.message }));
  if (cliEngine?.kind === kind) { cliEngine.status = st; if (st.loggedIn) cliEngine.prewarm(); }
  return st;
});
// Opens the CLI's own login in a terminal window: Coast never handles the password or tokens.
ipcMain.handle("cli-login", async (_e, kind) => {
  try { await openLogin(kind); return { ok: true }; } catch (e) { return { error: e.message }; }
});

ipcMain.handle("save-settings", (e, s) => {
  if (settingsWin && e.sender === settingsWin.webContents) setTimeout(() => send({ type: "settings-changed", sensitivity: settings.sensitivity, micDevice: settings.micDevice, speak: settings.speak, showHeard: settings.showHeard, allowTyping: !!settings.allowTyping }), 50);
  if (typeof s.vercelKey === "string" && s.vercelKey.trim()) {
    const vk = s.vercelKey.trim().replace(/^["']|["']$/g, "").replace(/\s+/g, "");
    if (/^vcp_/.test(vk)) return { error: "That's a Vercel deploy token (vcp_…). Paste the AI Gateway key instead: Vercel → AI Gateway → API Keys (starts with vck_)." };
    settings.vercelKeyEnc = vault.encrypt(vk) || settings.vercelKeyEnc;
    client = null;
    dropOldKeys();
    setTimeout(() => runUpdateCheck(true), 500);
  }
  if (s.model in MODELS) settings.model = s.model;
  if (["low", "medium", "high", "xhigh"].includes(s.effort)) settings.effort = s.effort;
  for (const k of ["speak", "listen", "haikuCheck", "showHeard", "liveView", "earlyStart", "usePointer", "liveWords", "duckMusic", "allowTyping"]) if (typeof s[k] === "boolean") settings[k] = s[k];
  if (typeof s.liveView === "boolean" && computer?.live) { if (s.liveView) computer.live.start(); else computer.live.stop(); }
  if (typeof s.sensitivity === "number" && s.sensitivity >= 0.5 && s.sensitivity <= 3) settings.sensitivity = s.sensitivity;
  if (typeof s.micDevice === "string") settings.micDevice = s.micDevice;
  if (["local", "cloud"].includes(s.stt)) settings.stt = s.stt;
  if (typeof s.geminiClicks === "boolean") settings.geminiClicks = s.geminiClicks;
  if (typeof s.geminiFirst === "boolean") settings.geminiFirst = s.geminiFirst;
  if (s.engine === "pay" || isCliEngine(s.engine)) settings.engine = s.engine;
  if (s.cliModel && typeof s.cliModel === "object") {
    settings.cliModel = { ...(settings.cliModel ?? {}) };
    for (const k of Object.keys(CLI_ENGINES)) if (typeof s.cliModel[k] === "string") settings.cliModel[k] = s.cliModel[k].trim().replace(/[^\w.:\-\[\]]/g, "").slice(0, 60);
  }
  applyEngine();
  if (typeof s.personalVoice === "boolean" && s.personalVoice !== (settings.personalVoice === true)) {
    settings.personalVoice = s.personalVoice;
    voice?.engine?.reloadAsr(s.personalVoice).then((on) => logTiming(`voice model: ${on ? "personal" : "standard Parakeet"}`)).catch(() => {});
  }
  if (typeof s.sqwishKey === "string" && s.sqwishKey.trim()) {
    settings.sqwishKeyEnc = vault.encrypt(s.sqwishKey.trim()) || settings.sqwishKeyEnc;
    router = null;
  }
  if (typeof s.useRouter === "boolean") settings.useRouter = s.useRouter;
  if (PORTABLE && typeof s.newPin === "string" && s.newPin !== "__keep__") vault.setPin(s.newPin);
  applyCloudStt();
  saveSettingsFile(settings);
  return true;
});

// ---------- self-update (USB stick and installed copies) ----------
let updateChecked = false;
async function runUpdateCheck(force = false) {
  if (!app.isPackaged || (updateChecked && !force)) return;
  const token = getVercelKey();
  if (!token || vault.needsPin) return;
  updateChecked = true;
  try {
    const r = await checkForUpdate({
      appDir: path.dirname(here),
      tmpDir: path.join(app.getPath("userData"), "update-tmp"),
      token,
      log: (m) => logTiming(`update: ${m}`),
    });
    logTiming(`update check: ${r.status}${r.error ? ` (${r.error})` : ""}`);
    if (r.status !== "updated") setTimeout(() => syncMedia(token).catch((e) => logTiming(`media sync failed: ${e.message}`)), 30000);
    if (r.status === "updated") {
      // never in the middle of something: a task, or the welcome tour (a restart replayed the intro mid-tour)
      const restart = () => {
        if (running || tourWins().length || !settings.onboarded) return setTimeout(restart, 3000);
        send({ type: "done", text: "Updated to the newest version, restarting…" });
        setTimeout(() => { app.relaunch(); app.exit(0); }, 1200);
      };
      setTimeout(restart, 1500);
    } else if (r.status === "needs-full-download") {
      send({ type: "error", message: "A bigger update is ready: download the new USB zip from GitHub (releases)." });
    } else if (r.status === "bad-key") {
      send({ type: "error", message: "The update server didn't accept this copy's Vercel key. Ask Claude (cloud) to allow the new key." });
    }
  } catch (e) {
    logTiming(`update check failed: ${e.message}`);
  }
}

// ---------- USB stick: PIN + install on this PC ----------
ipcMain.handle("unlock", (_e, pin) => {
  const ok = vault.unlock(pin);
  if (ok) { applyCloudStt(); logTiming("USB unlocked"); runUpdateCheck(); if (!settings.onboarded) setTimeout(openOnboarding, 800); }
  return ok;
});

// "Show my keys": your own saved keys, only after your PIN (on the USB stick).
// The island window is hidden from screenshots, so Claude never sees them.
ipcMain.handle("reveal-keys", (_e, pin) => {
  if (vault.needsPin) return { error: "Unlock with your PIN first." };
  if (!vault.verifyPin(pin)) return { error: "Wrong PIN." };
  logTiming("keys shown in Settings");
  return {
    vercel: vault.decrypt(settings.vercelKeyEnc) || "",
    sqwish: vault.decrypt(settings.sqwishKeyEnc) || "",
  };
});

// Copy text with Windows' own clipboard (works even though the island never takes focus).
ipcMain.handle("copy-text", (_e, text) => {
  clipboard.writeText(String(text ?? ""));
  return clipboard.readText() === String(text ?? "");
});

// ---------- "Copy to a USB stick" (installed copy -> stick, with all keys, protected by a PIN) ----------
ipcMain.handle("copy-to-usb", async (e, { pin, withModels = true, withMac = true } = {}) => {
  if (PORTABLE) return { error: "This already is the USB copy." };
  if (process.platform !== "win32") return { error: "USB copies are Windows-only for now." };
  if (!app.isPackaged) return { error: "Only the installed app can make a USB copy." };
  if (!pin || String(pin).length < 4) return { error: "Choose a PIN of at least 4 digits first: it protects your keys if you lose the stick." };
  const win2 = BrowserWindow.fromWebContents(e.sender);
  const pick = await dialog.showOpenDialog(win2, { title: "Choose your USB stick", properties: ["openDirectory"], buttonLabel: "Copy here" });
  if (pick.canceled || !pick.filePaths[0]) return { canceled: true };
  const target = path.join(pick.filePaths[0], "Claude Agent");
  const progress = (text) => { try { e.sender.send("event", { type: "usb-progress", text }); } catch {} };
  try {
    // 1. the program (this installed copy is up to date, incl. the latest self-update)
    progress("Copying the program…");
    fs.mkdirSync(target, { recursive: true });
    for (const name of fs.readdirSync(exeDir)) {
      if (name === "data" || name === "portable.txt") continue;
      await fs.promises.cp(path.join(exeDir, name), path.join(target, name), { recursive: true, force: true });
    }
    fs.writeFileSync(path.join(target, "portable.txt"), "Claude Agent runs from this folder: settings, keys (PIN-protected) and voice models are in the data folder next to it.\r\n");
    // 2. settings + every key, re-encrypted with the USB PIN
    const dataDir = path.join(target, "data");
    fs.mkdirSync(dataDir, { recursive: true });
    const usbFile = path.join(dataDir, "settings.json");
    let existingUsb = null;
    try { existingUsb = JSON.parse(fs.readFileSync(usbFile, "utf8")); } catch {}
    const plain = Object.fromEntries(KEY_FIELDS.map((k) => [k, vault.decrypt(settings[k])]).filter(([, v]) => v));
    const s2 = usbSettings(settings, plain, pin, (st) => new Vault({ portable: true, safeStorage, settings: st }), existingUsb);
    fs.writeFileSync(usbFile, JSON.stringify(s2, null, 2));
    // 3. voice models (so the stick works right away, no 1.7 GB download on each new PC)
    if (withModels) {
      const models = path.join(app.getPath("userData"), "models");
      if (fs.existsSync(models)) { progress("Copying the voice models (about 1.7 GB, a few minutes)…"); await fs.promises.cp(models, path.join(dataDir, "models"), { recursive: true, force: true }); }
    }
    // 4. the Mac version, as a zip (a Mac app unpacked by Windows onto a stick would break): unzip it on the Mac
    let macNote = "";
    if (withMac) {
      try {
        progress("Downloading the Mac version (about 180 MB)…");
        throw new Error("the Mac version isn't copied any more (no GitHub key in the app)");
        const token = "";
        const h = { Authorization: `Bearer ${token}`, "User-Agent": "claude-agent", Accept: "application/vnd.github+json" };
        const rel = await (await fetch("https://api.github.com/repos/Orifig/claude-agent/releases/tags/mac-test", { headers: h })).json();
        const asset = rel.assets?.find((a) => /mac.*\.zip$/i.test(a.name));
        if (!asset) throw new Error("no Mac build on GitHub");
        const res = await fetch(`https://api.github.com/repos/Orifig/claude-agent/releases/assets/${asset.id}`, { headers: { ...h, Accept: "application/octet-stream" }, redirect: "follow" });
        if (!res.ok) throw new Error(`GitHub ${res.status}`);
        const { Readable } = await import("node:stream");
        const { pipeline } = await import("node:stream/promises");
        await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(path.join(pick.filePaths[0], "Claude Agent for Mac.zip")));
        macNote = " + Mac version (zip)";
      } catch (err) { logTiming(`  Mac version not copied: ${err.message}`); macNote = ` (Mac version skipped: ${err.message})`; }
    }
    logTiming(`USB copy made: ${target}${macNote} (keys: ${Object.keys(plain).map((k) => k.replace(/KeyEnc|TokenEnc|Enc/, "")).join(", ")})`);
    progress("");
    return { ok: true, target, keys: Object.keys(plain).length, macNote };
  } catch (err) {
    logTiming(`USB copy failed: ${err.message}`);
    progress("");
    return { error: `Copy failed: ${err.message}` };
  }
});

// ---------- "Import keys from a USB stick" (e.g. on a Mac, or a new PC) ----------
ipcMain.handle("import-usb-keys", async (e, { pin } = {}) => {
  if (PORTABLE) return { error: "This is the USB copy: it already uses the stick's keys." };
  const pick = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title: "Choose the stick's \"Claude Agent\" folder", properties: ["openDirectory"], buttonLabel: "Import keys" });
  if (pick.canceled || !pick.filePaths[0]) return { canceled: true };
  const candidates = [path.join(pick.filePaths[0], "data", "settings.json"), path.join(pick.filePaths[0], "Claude Agent", "data", "settings.json")];
  const file = candidates.find((f) => fs.existsSync(f));
  if (!file) return { error: "No Claude Agent keys found there (looking for Claude Agent\\data\\settings.json)." };
  let usb;
  try { usb = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return { error: "The stick's settings file can't be read." }; }
  const v = new Vault({ portable: true, safeStorage, settings: usb });
  if (usb.pinCheck && !v.unlock(String(pin ?? ""))) return { error: "Wrong PIN for that stick." };
  let n = 0;
  for (const k of KEY_FIELDS) {
    const val = v.decrypt(usb[k]);
    if (val) { const enc = vault.encrypt(val); if (enc) { settings[k] = enc; n++; } }
  }
  saveSettingsFile(settings);
  router = null; applyCloudStt();
  logTiming(`Imported ${n} keys from a USB stick`);
  return { ok: true, keys: n };
});

ipcMain.handle("install-here", async () => {
  if (!PORTABLE) return { error: "Already installed on this PC." };
  if (vault.needsPin) return { error: "Enter your PIN first." };
  const target = path.join(app.getPath("home"), "AppData", "Local", "Programs", "Claude Agent");
  const dataDir = path.join(app.getPath("appData"), "claude-agent");
  // the program (everything next to the exe except the USB data and the USB marker)
  fs.mkdirSync(target, { recursive: true });
  for (const name of fs.readdirSync(exeDir)) {
    if (name === "data" || name === "portable.txt") continue;
    fs.cpSync(path.join(exeDir, name), path.join(target, name), { recursive: true, force: true });
  }
  // settings + voice models (keys are handed to the installed copy below)
  fs.mkdirSync(dataDir, { recursive: true });
  const usbModels = path.join(exeDir, "data", "models");
  if (fs.existsSync(usbModels)) fs.cpSync(usbModels, path.join(dataDir, "models"), { recursive: true, force: true });
  const pcSettings = path.join(dataDir, "settings.json");
  let existing = null;
  if (fs.existsSync(pcSettings)) {
    fs.copyFileSync(pcSettings, path.join(dataDir, "settings.backup.json"));
    try { existing = JSON.parse(fs.readFileSync(pcSettings, "utf8")); } catch {}
  }
  fs.writeFileSync(pcSettings, JSON.stringify(mergeInstallSettings(existing, settings), null, 2));
  // Desktop + Start menu shortcuts
  const exe = path.join(target, path.basename(process.execPath));
  const ps = `$s=New-Object -ComObject WScript.Shell; foreach($d in @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'))){ $l=$s.CreateShortcut((Join-Path $d '${BRAND}.lnk')); $l.TargetPath='${exe.replace(/'/g, "''")}'; $l.Arguments=''; $l.WorkingDirectory='${target.replace(/'/g, "''")}'; $l.Save() }`;
  const { spawnSync } = await import("node:child_process");
  spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps], { windowsHide: true });
  logTiming(`Installed on this PC: ${target}`);
  // close the USB copy, then start the installed one (only one copy can run at a time)
  process.env[HANDOFF_ENV] = packKeys(settings, vault);
  process.chdir(target); // don't keep the stick busy
  app.relaunch({ execPath: exe, args: [] });
  setTimeout(() => app.quit(), 800);
  return { ok: true };
});

ipcMain.on("mouse-over", () => {}); // replaced by the cursor-position check below
// Clickable parts of the island window ([x, y, w, h] in window coordinates), checked against the cursor 20x a second.
let islandRects = [];
ipcMain.on("island-rects", (e, rects) => { if (win && e.sender === win.webContents) islandRects = Array.isArray(rects) ? rects : []; }); // only from the island window
setInterval(() => {
  if (!win || win.isDestroyed()) return;
  const p = screen.getCursorScreenPoint(), b = win.getBounds();
  const over = islandRects.some(([x, y, w, h]) => p.x >= b.x + x - 2 && p.x <= b.x + x + w + 2 && p.y >= b.y + y - 2 && p.y <= b.y + y + h + 2);
  if (over !== overIsland) { overIsland = over; applyMouse(); }
}, 50);
// The Settings window is a normal window: its fields must keep the keyboard (focusing the island stole it: "can't type in Settings").
const fromSettings = (e) => settingsWin && !settingsWin.isDestroyed() && e.sender === settingsWin.webContents;
ipcMain.on("want-focus", (e) => { if (!fromSettings(e)) wantFocus(); });
ipcMain.on("release-focus", (e) => { if (!fromSettings(e)) releaseFocus(); });
ipcMain.on("quit", () => app.quit());

// ---------- Settings: its own normal window (the island stays just the dot) ----------
let settingsWin = null;
function openSettingsWindow() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 560, height: 820, minWidth: 460, minHeight: 500,
    title: "Coast · Settings",
    autoHideMenuBar: true,
    backgroundColor: "#141414",
    icon: path.join(here, process.platform === "win32" ? "icon.ico" : "icon.png"),
    webPreferences: { preload: path.join(here, "preload.cjs"), contextIsolation: true, nodeIntegration: false },
  });
  settingsWin.loadFile(path.join(here, "ui", "index.html"), { query: { view: "settings" } });
  settingsWin.on("closed", () => { settingsWin = null; });
}
ipcMain.on("open-settings", () => openSettingsWindow());

// ---------- welcome tour (first start, or Settings → "Show the welcome tour again") ----------
// The island knows when the tour is on (it then stays a dot: nothing may open over the guide).
function tourChanged() { setTimeout(() => send({ type: "tour", on: tourWins().length > 0 }), 50); }
function openOnboarding() {
  if (onboardWin && !onboardWin.isDestroyed()) { onboardWin.show(); onboardWin.focus(); return; }
  send({ type: "tour", on: true });
  settingsWin?.close();
  // Full screen, transparent, no title bar: the intro plays over the whole screen, then the guide sits under the Coast mark.
  const b = screen.getPrimaryDisplay().bounds;
  onboardWin = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    hasShadow: false, alwaysOnTop: true, skipTaskbar: false, show: false, backgroundColor: "#00000000",
    title: "Welcome to Coast",
    icon: path.join(here, process.platform === "win32" ? "icon.ico" : "icon.png"),
    webPreferences: { preload: path.join(here, "preload.cjs"), contextIsolation: true, nodeIntegration: false, autoplayPolicy: "no-user-gesture-required", backgroundThrottling: false },
  });
  onboardWin.setAlwaysOnTop(true, "screen-saver", 1); // above the island and every app (the guide must stay visible over YouTube)
  onboardWin.setContentProtection(true); // like the island: never in the AI's screenshots (Gemini once clicked the guide's "Continue")
  tour = { catchAll: true, rect: null, ignoring: null };
  send({ type: "island-visible", on: false }); // the Coast mark appears only when the light lands on it
  tourTimer = setInterval(applyTourMouse, 40);
  onboardWin.loadFile(path.join(here, "ui", "onboarding.html"));
  onboardWin.once("ready-to-show", () => { onboardWin.show(); onboardWin.focus(); });
  onboardWin.on("closed", () => { onboardWin = null; clearInterval(tourTimer); send({ type: "island-visible", on: true }); applyMouse(); tourChanged(); });
  applyMouse(); // the island window stops catching clicks while the tour is open
  logTiming("welcome tour opened");
}
// Where the Coast mark (the dot) is, inside the tour window.
ipcMain.handle("tour-geometry", () => {
  const d = screen.getPrimaryDisplay(), b = d.bounds, area = d.workArea;
  const islandX = area.x + Math.round((area.width - WIDTH) / 8) * 4;
  const has4k = fs.existsSync(path.join(here, "ui", "media", "intro-4k.mp4"));
  return { dotX: islandX + WIDTH / 2 - b.x, dotY: area.y - b.y + 8 + 28, lowEnd: LOW_END, film: has4k && !LOW_END ? "media/intro-4k.mp4" : "media/intro.mp4" };
});
// Clicks: the intro catches everything; afterwards only the guide panel does (checked from the cursor position:
// mouseenter/leave on a click-through window flickers on Windows and made the buttons unclickable).
let tour = { catchAll: true, rect: null, ignoring: null }, tourTimer = null;
function applyTourMouse() {
  if (!onboardWin || onboardWin.isDestroyed()) return;
  const p = screen.getCursorScreenPoint(), b = onboardWin.getBounds(), r = tour.rect;
  const over = !!r && p.x >= b.x + r.x && p.x <= b.x + r.x + r.w && p.y >= b.y + r.y && p.y <= b.y + r.y + r.h;
  const ignore = actionActive || !(tour.catchAll || over); // while Coast clicks for you, its clicks go to the page underneath
  if (ignore !== tour.ignoring) { tour.ignoring = ignore; onboardWin.setIgnoreMouseEvents(ignore, { forward: true }); }
}
ipcMain.on("tour-mouse", (_e, on) => { tour.catchAll = !!on; applyTourMouse(); });
ipcMain.on("tour-rect", (_e, r) => { tour.rect = r && Number.isFinite(r.x) ? r : null; applyTourMouse(); });
ipcMain.on("tour-island", (_e, on) => send({ type: "island-visible", on: !!on }));
// The guide gets its OWN solid (not see-through) window: click-through switching on a transparent window
// didn't reliably switch back on Ori's PC, so the guide never uses it. Win 11 gives it rounded corners + shadow.
const GUIDE_W = 460;
function openGuide() {
  if (guideWin && !guideWin.isDestroyed()) return;
  const d = screen.getPrimaryDisplay(), area = d.workArea;
  const islandX = area.x + Math.round((area.width - WIDTH) / 8) * 4;
  guideWin = new BrowserWindow({
    x: islandX + WIDTH / 2 - GUIDE_W / 2, y: area.y + 80, width: GUIDE_W, height: 300, useContentSize: true,
    frame: false, thickFrame: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: false, show: false, backgroundColor: "#0b0d0e", title: "Welcome to Coast",
    icon: path.join(here, process.platform === "win32" ? "icon.ico" : "icon.png"),
    webPreferences: { preload: path.join(here, "preload.cjs"), contextIsolation: true, nodeIntegration: false, autoplayPolicy: "no-user-gesture-required" },
  });
  guideWin.setAlwaysOnTop(true, "screen-saver", 2);
  guideWin.setContentProtection(true); // never in the AI's screenshots
  guideWin.loadFile(path.join(here, "ui", "onboarding.html"), { query: { view: "guide" } });
  guideWin.once("ready-to-show", () => {
    guideWin.show(); guideWin.moveTop(); guideWin.focus();
    logTiming(`tour: guide window shown at ${JSON.stringify(guideWin.getBounds())}, focused=${guideWin.isFocused()}`);
  });
  guideWin.on("focus", () => logTiming("tour: guide window got focus"));
  guideWin.on("blur", () => logTiming("tour: guide window lost focus"));
  guideWin.on("closed", () => { guideWin = null; applyMouse(); tourChanged(); });
}
// The light has landed: the guide opens; the film window lets every click through and closes once its music has faded.
ipcMain.on("tour-log", (_e, msg) => logTiming(`tour: ${String(msg).slice(0, 200)}`));
ipcMain.on("tour-guide", () => {
  openGuide();
  if (onboardWin && !onboardWin.isDestroyed()) {
    // HIDE the full-screen film window (click-through didn't reliably let clicks pass on Ori's PC, so it can't be
    // left on top of the guide). Its music keeps playing hidden, then it closes.
    clearInterval(tourTimer);
    const w = onboardWin;
    setTimeout(() => { if (!w.isDestroyed()) { w.setIgnoreMouseEvents(true); w.hide(); logTiming("tour: film window hidden"); } }, 300);
    setTimeout(() => { if (!w.isDestroyed()) w.close(); }, 7000);
  }
});
// The guide window fits its content (height only).
ipcMain.handle("tour-compact", (e, r) => {
  if (guideWin && !guideWin.isDestroyed() && e.sender === guideWin.webContents) {
    const area = screen.getDisplayMatching(guideWin.getBounds()).workArea, b = guideWin.getBounds();
    guideWin.setContentSize(GUIDE_W, Math.max(120, Math.min(Math.round(r.h), area.y + area.height - b.y - 10)));
    return true;
  }
  if (!onboardWin || onboardWin.isDestroyed() || !r) return false;
  const b = onboardWin.getBounds();
  const nb = Number.isFinite(r.x) ? { x: b.x + r.x, y: b.y + r.y, width: Math.round(r.w), height: Math.round(r.h) } : { ...b, height: Math.round(r.h) };
  const area = screen.getDisplayMatching(nb).workArea;
  nb.height = Math.min(nb.height, area.y + area.height - nb.y);
  onboardWin.setBounds(nb);
  tour.catchAll = true; tour.rect = null; applyTourMouse(); // the whole small window is the guide: every click lands
  return true;
});

// ---------- big media (the welcome film) comes once, separately from code updates ----------
// /api/media lists the files with a sha256 and a 1-hour private download link; a file is fetched only when it changed.
// The 4K film is skipped on slow PCs (they play the 1080p one).
async function syncMedia(token) {
  const dir = path.join(here, "ui", "media");
  const r = await fetch(`${UPDATE_SERVER}/api/media`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) return;
  const { items = [] } = await r.json();
  for (const it of items) {
    if (!/^[a-z0-9.-]+$/i.test(it.name) || (it.name.includes("4k") && (LOW_END || PORTABLE))) continue; // USB sticks keep the 1080p film
    const dest = path.join(dir, it.name);
    const known = settings.mediaSha?.[it.name];
    if (known === it.sha256 && fs.existsSync(dest) && fs.statSync(dest).size === it.size) continue;
    if (fs.existsSync(dest) && fs.statSync(dest).size === it.size) {
      const h = crypto.createHash("sha256").update(fs.readFileSync(dest)).digest("hex");
      if (h === it.sha256) { settings.mediaSha = { ...settings.mediaSha, [it.name]: h }; saveSettingsFile(settings); continue; }
    }
    logTiming(`media: downloading ${it.name} (${Math.round(it.size / 1e6)} MB)`);
    const res = await fetch(it.url, { signal: AbortSignal.timeout(20 * 60e3) });
    if (!res.ok || !res.body) { logTiming(`media: ${it.name} failed (${res.status})`); continue; }
    fs.mkdirSync(dir, { recursive: true });
    const part = dest + ".part";
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(part));
    const h = crypto.createHash("sha256").update(fs.readFileSync(part)).digest("hex");
    if (h !== it.sha256) { fs.rmSync(part, { force: true }); logTiming(`media: ${it.name} checksum mismatch, discarded`); continue; }
    fs.renameSync(part, dest);
    settings.mediaSha = { ...settings.mediaSha, [it.name]: h }; saveSettingsFile(settings);
    logTiming(`media: ${it.name} ready`);
  }
}
ipcMain.on("open-onboarding", () => { settingsWin?.close(); guideWin?.close(); openOnboarding(); });
// "Check" in the tour: does this Vercel AI Gateway key work? Saved only when it does.
ipcMain.handle("check-key", async (_e, key) => {
  const k = String(key || "").trim().replace(/^["']|["']$/g, "").replace(/\s+/g, "");
  if (/^vcp_/.test(k)) return { ok: false, error: "That's a Vercel deploy token (vcp_…), not a Coast key. It should start with vck_." };
  try {
    const r = await fetch("https://ai-gateway.vercel.sh/v1/credits", { headers: { Authorization: `Bearer ${k}` }, signal: AbortSignal.timeout(8000) });
    if (r.status === 401 || r.status === 403) return { ok: false, error: "That key didn't work. Check you copied all of it." };
    if (!r.ok) return { ok: false, error: `Couldn't check the key right now (${r.status}). Check your internet and try again.` };
    const d = await r.json().catch(() => ({}));
    try { settings.vercelKeyEnc = vault.encrypt(k) || settings.vercelKeyEnc; }
    catch (e) { logTiming(`welcome tour: key NOT saved: ${e.message}`); return { ok: false, error: vault.needsPin ? "Unlock with your USB PIN first, then paste the key again." : `Couldn't save the key: ${e.message}` }; }
    client = null; router = null;
    dropOldKeys(); applyCloudStt();
    try { saveSettingsFile(settings); }
    catch (e) { logTiming(`welcome tour: key NOT saved (settings file): ${e.message}`); return { ok: false, error: `Couldn't save the key on this drive: ${e.message}` }; }
    setTimeout(() => runUpdateCheck(true), 500);
    logTiming(`welcome tour: key saved${PORTABLE ? ` on the USB stick (${settingsFile()}, readable back: ${getVercelKey() === k})` : ""}`);
    return { ok: true, balance: d.balance ?? null };
  } catch (e) {
    return { ok: false, error: "Couldn't reach Vercel. Check your internet and try again." };
  }
});
ipcMain.handle("onboard-listen", () => { if (!listening) send({ type: "toggle-mic" }); return true; });
ipcMain.handle("onboarding-done", () => {
  settings.onboarded = true; saveSettingsFile(settings);
  logTiming("welcome tour finished");
  onboardWin?.close(); guideWin?.close();
  return true;
});
// "Train to my voice" pressed in the Settings window: the training runs in the island (it owns the mic).
ipcMain.on("train-from-settings", () => { settingsWin?.close(); send({ type: "start-training" }); });
