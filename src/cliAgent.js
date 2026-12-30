// "Use my subscription" (optional, off by default): big tasks run through the user's own logged-in
// Claude Code CLI (Claude Pro/Max) or Codex CLI (ChatGPT plan) instead of the pay-per-use Vercel gateway.
// One warm CLI process is kept per session (started when the setting is on, started again if it exits),
// each step sends the screenshot + short notes, and the model answers with a compact JSON list of actions
// that we run with the same actions as the Gemini engine (geminiAgent.js).
// We never touch credentials: logging in is done by the CLI's own login command in a terminal window.
//
// Ideas ported from BUA Dive by Ali Sharjeel (MIT License, https://github.com/AliSharjeell/BUADive,
// crates/buadive-providers/src: claude_stream.rs, codex_app.rs, discovery.rs): warm
// `claude -p --input-format stream-json --output-format stream-json` with all built-in tools off,
// `codex app-server` JSON-RPC with every tool/approval request declined, CLI discovery folders, a clean env.

import { spawn, execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GeminiAgent, taskRules, describe } from "./geminiAgent.js";

const WIN = process.platform === "win32";
const MAC = process.platform === "darwin";

export const ENGINES = {
  claude: { cli: "claude", label: "Claude Code", plan: "Claude subscription", loginArgs: ["auth", "login"], install: "npm install -g @anthropic-ai/claude-code" },
  codex: { cli: "codex", label: "Codex", plan: "ChatGPT subscription", loginArgs: ["login"], install: "npm install -g @openai/codex" },
};
export const isCliEngine = (e) => e === "claude" || e === "codex";

// ---------- finding the CLI ----------
let loginPathCache = null;
/** Mac/Linux: apps opened from Finder get a bare PATH; ask the user's login shell for the real one (once). */
export function loginShellPath() {
  if (WIN) return Promise.resolve(process.env.PATH || "");
  if (loginPathCache) return loginPathCache;
  loginPathCache = new Promise((resolve) => {
    const shell = process.env.SHELL || (MAC ? "/bin/zsh" : "/bin/sh");
    execFile(shell, ["-ilc", 'printf "__COAST_PATH__%s__COAST_PATH__" "$PATH"'], { timeout: 6000, env: { ...process.env, TERM: "dumb" } }, (err, out) => {
      const m = /__COAST_PATH__(.*?)__COAST_PATH__/s.exec(String(out || ""));
      resolve(m ? m[1] : process.env.PATH || "");
    });
  });
  return loginPathCache;
}

/** Folders the CLIs install into, besides PATH (npm global, native installers, Homebrew, WinGet). */
export function installDirs(env = process.env, platform = process.platform) {
  const home = env.USERPROFILE || env.HOME || os.homedir();
  if (platform === "win32") {
    const j = path.win32.join;
    return [
      env.APPDATA && j(env.APPDATA, "npm"),
      j(home, ".local", "bin"),
      env.LOCALAPPDATA && j(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"),
      env.LOCALAPPDATA && j(env.LOCALAPPDATA, "Programs", "claude"),
      env.ProgramFiles && j(env.ProgramFiles, "nodejs"),
    ].filter(Boolean);
  }
  const dirs = ["/opt/homebrew/bin", "/usr/local/bin", `${home}/.local/bin`, `${home}/.claude/local`, `${home}/.npm-global/bin`, `${home}/.bun/bin`, `${home}/.volta/bin`];
  try { for (const v of fs.readdirSync(`${home}/.nvm/versions/node`)) dirs.push(`${home}/.nvm/versions/node/${v}/bin`); } catch {}
  return dirs;
}

/** The environment for the CLI: never our Electron flags, and no API keys (those would bill the API instead of the plan). */
export function cliEnv(pathValue, base = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (/^(ELECTRON_RUN_AS_NODE|ELECTRON_NO_ATTACH_CONSOLE|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_BASE_URL|OPENAI_API_KEY|OPENAI_BASE_URL|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT)$/i.test(k)) continue;
    env[k] = v;
  }
  if (pathValue) env[WIN ? Object.keys(base).find((k) => /^path$/i.test(k)) || "Path" : "PATH"] = pathValue;
  env.NO_COLOR = "1";
  return env;
}

function runQuiet(cmd, args, timeout = 6000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, out) => resolve(err ? "" : String(out || "")));
  });
}

const executable = (p) => { try { fs.accessSync(p, WIN ? fs.constants.F_OK : fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } };

/** Full path of the CLI, or "". Windows: where.exe, then %APPDATA%\npm etc. Mac: the login shell's PATH. */
export async function findCli(name) {
  const fullPath = await searchPath();
  if (WIN) {
    const found = (await runQuiet("where.exe", [name])).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    for (const dir of installDirs()) for (const ext of [".exe", ".cmd", ".bat"]) found.push(path.join(dir, name + ext));
    // Only things Windows can start: npm also leaves an extensionless shell script and a .ps1 next to the .cmd.
    return found.find((p) => /\.(exe|cmd|bat)$/i.test(p) && executable(p)) || "";
  }
  for (const dir of fullPath.split(path.delimiter)) {
    if (dir && executable(path.join(dir, name))) return path.join(dir, name);
  }
  return "";
}

/** PATH for finding and running the CLIs (npm launchers must find `node` too). */
export async function searchPath() {
  const base = (await loginShellPath()).split(path.delimiter).filter(Boolean);
  for (const d of installDirs()) if (!base.includes(d)) base.push(d);
  return base.join(path.delimiter);
}

/** Quote one argument for cmd.exe (npm's .cmd launchers can only be started through it). */
export function cmdQuote(arg) {
  const s = String(arg);
  if (/["%^&|<>\r\n]/.test(s)) throw new Error(`Can't pass this to the CLI safely: ${s.slice(0, 40)}`);
  return s && /^[\w\-.:\\/=@+,]+$/.test(s) ? s : `"${s}"`;
}

/** Start the CLI. Windows .cmd/.bat go through cmd.exe /d /s /c with our own quoting (like Node's shell mode). */
export function spawnCli(exe, args, { cwd, env, platform = process.platform } = {}) {
  const opts = { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true };
  if (platform === "win32" && /\.(cmd|bat)$/i.test(exe)) {
    const line = [exe, ...args].map(cmdQuote).join(" ");
    return spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${line}"`], { ...opts, windowsVerbatimArguments: true });
  }
  return spawn(exe, args, opts);
}

function runCli(exe, args, env, timeoutMs = 10000) {
  return new Promise((resolve) => {
    let out = "", err = "", done = false;
    let p;
    try { p = spawnCli(exe, args, { env, cwd: os.tmpdir() }); } catch (e) { resolve({ code: -1, out: "", err: e.message }); return; }
    const finish = (code) => { if (done) return; done = true; clearTimeout(t); resolve({ code, out, err }); };
    const t = setTimeout(() => { try { p.kill(); } catch {} finish(-2); }, timeoutMs);
    p.stdin.end();
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { err += d; });
    p.on("error", (e) => { err += e.message; finish(-1); });
    p.on("exit", (code) => finish(code));
  });
}

/**
 * Is the CLI there and logged in? { kind, label, installed, loggedIn, path, version, message }.
 * The message is plain words for Settings. Nothing secret is returned (no tokens, no email).
 */
export async function checkCli(kind) {
  const info = ENGINES[kind];
  if (!info) return { kind, installed: false, loggedIn: false, message: "Unknown engine." };
  const exe = await findCli(info.cli);
  const base = { kind, label: info.label, path: exe };
  if (!exe) return { ...base, installed: false, loggedIn: false, message: `${info.label} isn't installed on this computer. Install it (${info.install}), log in once, then press "Check again".` };
  const env = cliEnv(await searchPath());
  const v = await runCli(exe, ["--version"], env, 15000);
  const version = (v.out.match(/\d+\.\d+\.\d+/) || [""])[0];
  if (v.code !== 0) return { ...base, installed: true, loggedIn: false, version, message: `${info.label} is installed but didn't start (${(v.err || v.out || `code ${v.code}`).trim().slice(0, 120)}).` };
  const st = await runCli(exe, kind === "claude" ? ["auth", "status"] : ["login", "status"], env, 15000);
  const r = parseLoginStatus(kind, st.code, `${st.out}\n${st.err}`);
  return { ...base, installed: true, version, ...r };
}

/** Pure: read `claude auth status` / `codex login status`. */
export function parseLoginStatus(kind, code, text) {
  const label = ENGINES[kind]?.label ?? kind;
  if (kind === "claude") {
    let j = null;
    try { j = JSON.parse(String(text).slice(String(text).indexOf("{"), String(text).lastIndexOf("}") + 1)); } catch {}
    const loggedIn = j ? j.loggedIn === true : code === 0 && !/not logged in/i.test(text);
    if (!loggedIn) return { loggedIn: false, message: `${label} isn't logged in. Press "Log in", finish in the window that opens, then press "Check again".` };
    if (j && j.authMethod && !/claude\.ai|oauth|subscription/i.test(j.authMethod)) return { loggedIn: true, apiKey: true, message: `${label} is logged in with an API key (${j.authMethod}), not a Claude subscription: tasks would be billed to that API account. Press "Log in" to use your subscription.` };
    return { loggedIn: true, message: `Ready: ${label} is logged in with your Claude subscription.` };
  }
  const loggedIn = code === 0 && !/not logged in/i.test(text);
  if (!loggedIn) return { loggedIn: false, message: `${label} isn't logged in. Press "Log in", finish in the browser/window that opens, then press "Check again".` };
  if (/api key/i.test(text)) return { loggedIn: true, apiKey: true, message: `${label} is logged in with an API key, not your ChatGPT plan: tasks would be billed to that API account. Press "Log in" to use your plan.` };
  return { loggedIn: true, message: `Ready: ${label} is logged in with your ChatGPT plan.` };
}

/** Open the CLI's own login in a terminal window. We never see or store credentials. */
export async function openLogin(kind) {
  const info = ENGINES[kind];
  if (!info) throw new Error("Unknown engine.");
  const exe = await findCli(info.cli);
  if (!exe) throw new Error(`${info.label} isn't installed. Install it first: ${info.install}`);
  const dir = path.join(os.tmpdir(), "coast-cli");
  fs.mkdirSync(dir, { recursive: true });
  if (WIN) {
    const file = path.join(dir, `${kind}-login.cmd`);
    fs.writeFileSync(file, `@echo off\r\ntitle ${info.label} login\r\necho Logging in to ${info.label} (Coast Agent never sees your password).\r\necho.\r\ncall "${exe}" ${info.loginArgs.join(" ")}\r\necho.\r\necho Done. You can close this window and press "Check again" in Coast.\r\npause\r\n`);
    spawn(process.env.ComSpec || "cmd.exe", ["/d", "/c", "start", "", file], { detached: true, stdio: "ignore", windowsHide: false, env: cliEnv(await searchPath()) }).unref();
    return true;
  }
  if (MAC) {
    const file = path.join(dir, `${kind}-login.command`);
    const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
    fs.writeFileSync(file, `#!/bin/zsh -l\necho "Logging in to ${info.label} (Coast Agent never sees your password)."\necho\n${q(exe)} ${info.loginArgs.join(" ")}\necho\necho "Done. You can close this window and press 'Check again' in Coast."\n`);
    fs.chmodSync(file, 0o755);
    spawn("/usr/bin/open", ["-a", "Terminal", file], { detached: true, stdio: "ignore" }).unref();
    return true;
  }
  throw new Error(`Open a terminal and run: ${info.cli} ${info.loginArgs.join(" ")}`);
}

// ---------- the warm sessions ----------
const workDir = () => { const d = path.join(os.tmpdir(), "coast-cli", "work"); fs.mkdirSync(d, { recursive: true }); return d; };

/** Lines of JSON from a stream (ignores anything that isn't JSON, e.g. a banner). */
function onJsonLines(stream, fn) {
  let buf = "";
  stream.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("{")) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      fn(msg);
    }
  });
}

export class CliError extends Error {
  constructor(message, { login = false, limit = false } = {}) { super(message); this.login = login; this.limit = limit; }
}

const LOGIN_RE = /not logged in|please run \/login|log ?in again|invalid api key|authentication|unauthori[sz]ed|\b401\b|oauth token/i;
const LIMIT_RE = /usage limit|rate limit|limit reached|out of (?:credits|usage)|too many requests|\b429\b/i;
const asCliError = (label, msg) => new CliError(`${label}: ${String(msg).slice(0, 300)}`, { login: LOGIN_RE.test(msg), limit: LIMIT_RE.test(msg) });

/** Claude Code: `claude -p --input-format stream-json --output-format stream-json`, built-in tools off. */
export class ClaudeCodeSession {
  constructor({ exe, model = "", effort = "low", systemPrompt, env, safeMode = true, onLog }) {
    Object.assign(this, { exe, model, effort, systemPrompt, env, safeMode, onLog });
    this.label = "Claude Code";
    this.turns = 0;
    this.current = null;
    this.alive = false;
  }

  args() {
    const promptFile = path.join(workDir(), "..", `claude-system-${process.pid}.txt`);
    fs.writeFileSync(promptFile, this.systemPrompt);
    // Replaces Claude Code's own coding prompt entirely; no tools, no MCP servers, no slash commands, nothing saved to disk.
    const a = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence",
      "--system-prompt-file", promptFile, "--effort", this.effort];
    if (this.safeMode) a.push("--safe-mode"); // ignore the user's CLAUDE.md, hooks, plugins (older CLIs: retried without)
    if (this.model) a.push("--model", this.model);
    return a;
  }

  start() {
    if (this.alive) return this.ready;
    const p = spawnCli(this.exe, this.args(), { cwd: workDir(), env: this.env });
    this.proc = p;
    this.alive = true;
    this.startedAt = Date.now();
    let stderr = "", settled = false, settle;
    p.stderr.on("data", (d) => { stderr = (stderr + d).slice(-2000); });
    p.stdin.on("error", () => {});
    onJsonLines(p.stdout, (m) => { if (this.proc === p) this.onMessage(m); });
    this.ready = new Promise((resolve, reject) => {
      // stream-json input: the CLI prints nothing until the first message, so "running after 1.5 s" = ready.
      const t = setTimeout(() => { settled = true; resolve(true); }, 1500);
      settle = (err, retry) => { if (settled) return; settled = true; clearTimeout(t); if (retry) resolve(retry()); else reject(err); };
    });
    this.ready.catch(() => {});
    const ended = (code, why) => {
      if (this.proc !== p) return; // an older process we already replaced
      this.alive = false;
      const tail = why || stderr.trim().split("\n").slice(-3).join(" ") || `stopped (code ${code})`;
      // Older Claude Code without --safe-mode: start again without it.
      if (this.safeMode && Date.now() - this.startedAt < 8000 && /safe-mode/i.test(stderr)) {
        this.safeMode = false;
        this.onLog?.("  Claude Code: this version has no --safe-mode, starting without it");
        settle(null, () => this.start());
        return;
      }
      const err = asCliError(this.label, tail);
      settle(err);
      const cur = this.current; this.current = null;
      cur?.reject(err);
      this.onExit?.(code, stderr || why);
    };
    p.on("error", (e) => ended(-1, e.message)); // e.g. the file isn't there any more
    p.on("exit", (code) => ended(code));
    return this.ready;
  }

  onMessage(m) {
    const cur = this.current;
    if (m.type === "rate_limit_event") {
      const s = m.rate_limit_info?.status;
      if (s && s !== "allowed") this.limitNote = `limit ${s}${m.rate_limit_info?.resetsAt ? `, resets ${new Date(m.rate_limit_info.resetsAt * 1000).toLocaleTimeString()}` : ""}`;
      return;
    }
    if (!cur) return;
    if (m.type === "assistant") {
      const t = (m.message?.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");
      if (t) cur.text = t;
      if (m.message?.usage) cur.usage = m.message.usage;
      return;
    }
    if (m.type === "result") {
      this.current = null;
      const text = (typeof m.result === "string" && m.result) || cur.text || "";
      if (m.is_error || m.subtype === "error_during_execution") cur.reject(asCliError(this.label, text || m.subtype || "error"));
      else cur.resolve({ text, usage: m.usage ?? cur.usage, apiMs: m.duration_api_ms });
    }
  }

  /** One turn: content = Claude message blocks (image + text). Resolves { text, usage, ms }. */
  async turn(content, { signal, timeoutMs = 60000 } = {}) {
    await this.start();
    if (this.current) throw new CliError(`${this.label} is still busy with the last step.`);
    const t0 = performance.now();
    const res = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.kill(); reject(new CliError(`${this.label} took more than ${Math.round(timeoutMs / 1000)} s to answer.`)); }, timeoutMs);
      const onAbort = () => { this.kill(); reject(Object.assign(new Error("stopped"), { aborted: true })); };
      signal?.addEventListener("abort", onAbort, { once: true });
      const done = (fn) => (v) => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); fn(v); };
      this.current = { resolve: done(resolve), reject: done(reject), text: "" };
    });
    this.proc.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
    this.turns++;
    const r = await res;
    return { ...r, ms: Math.round(performance.now() - t0) };
  }

  kill() {
    const p = this.proc;
    this.alive = false;
    this.onExit = null; // asked to stop: not a crash
    try { p?.stdin.end(); p?.kill(); } catch {}
    const cur = this.current; this.current = null;
    cur?.reject(Object.assign(new Error("stopped"), { aborted: true }));
  }
}

/** Server -> client requests from codex app-server: decline everything (no shell, no files, no tools). From BUA Dive. */
export function codexServerReply(id, method) {
  if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") return { id, result: { decision: "decline" } };
  if (method === "execCommandApproval" || method === "applyPatchApproval") return { id, result: { decision: "denied" } };
  if (method === "item/permissions/requestApproval") return { id, result: { permissions: {} } };
  if (method === "mcpServer/elicitation/request") return { id, result: { action: "decline" } };
  if (method === "item/tool/call") return { id, result: { contentItems: [{ type: "input_text", text: "Tools are disabled. Reply ONLY with the JSON object of actions." }], success: false } };
  return { id, error: { code: -32601, message: "Not supported by Coast Agent" } };
}

/** Claude-style blocks -> Codex turn input items. */
export function codexInput(content) {
  return content.map((b) => b.type === "image"
    ? { type: "image", url: `data:${b.source.media_type};base64,${b.source.data}` }
    : { type: "text", text: String(b.text ?? "") });
}

/** Codex: `codex app-server` (JSON-RPC over stdio), one ephemeral read-only thread with our instructions. */
export class CodexSession {
  constructor({ exe, model = "", effort = "low", systemPrompt, env, onLog }) {
    Object.assign(this, { exe, model, effort, systemPrompt, env, onLog });
    this.label = "Codex";
    this.turns = 0;
    this.nextId = 1;
    this.pending = new Map();
    this.current = null;
    this.alive = false;
    this.plainArgs = false;
  }

  start() {
    if (this.alive) return this.ready;
    const args = this.plainArgs ? ["app-server", "--listen", "stdio://"]
      : ["app-server", "--listen", "stdio://", "-c", "notify=[]", "--disable", "plugins", "--disable", "apps"];
    const p = spawnCli(this.exe, args, { cwd: workDir(), env: this.env });
    this.proc = p;
    this.alive = true;
    this.startedAt = Date.now();
    let stderr = "";
    p.stderr.on("data", (d) => { stderr = (stderr + d).slice(-2000); });
    p.stdin.on("error", () => {});
    onJsonLines(p.stdout, (m) => { if (this.proc === p) this.onMessage(m); });
    const ended = (code, why) => {
      if (this.proc !== p) return; // an older process we already replaced
      this.alive = false;
      const err = asCliError(this.label, why || stderr.replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n").slice(-2).join(" ") || `stopped (code ${code})`);
      for (const w of this.pending.values()) w.reject(err);
      this.pending.clear();
      const cur = this.current; this.current = null;
      cur?.reject(err);
      this.onExit?.(code, stderr || why);
    };
    p.on("error", (e) => ended(-1, e.message));
    p.on("exit", (code) => ended(code));
    this.ready = (async () => {
      try {
        await this.request("initialize", { clientInfo: { name: "coast-agent", version: "1.0" } }, 15000);
      } catch (e) {
        // Older Codex without these flags: once more, plain.
        if (!this.plainArgs && Date.now() - this.startedAt < 5000 && !e.login) {
          this.plainArgs = true; this.alive = false;
          const old = this.proc; this.proc = null; try { old?.kill(); } catch {}
          return this.start();
        }
        throw e;
      }
      const params = {
        cwd: workDir(), ephemeral: true, approvalPolicy: "never", sandbox: "read-only", personality: "none",
        baseInstructions: this.systemPrompt, config: { notify: [], mcp_servers: {} },
      };
      if (this.model) params.model = this.model;
      const r = await this.request("thread/start", params, 20000);
      this.threadId = r?.thread?.id;
      if (!this.threadId) throw new CliError("Codex didn't start a conversation.");
      return true;
    })();
    this.ready.catch(() => {});
    return this.ready;
  }

  request(method, params, timeoutMs = 15000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new CliError(`Codex didn't answer (${method}).`)); }, timeoutMs);
      this.pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.write({ id, method, params });
    });
  }

  write(msg) { try { this.proc.stdin.write(JSON.stringify(msg) + "\n"); } catch {} }

  onMessage(m) {
    if (m.id != null && m.method) { this.write(codexServerReply(m.id, m.method)); return; } // a request to us: decline
    if (m.id != null) {
      const w = this.pending.get(m.id);
      if (!w) return;
      this.pending.delete(m.id);
      if (m.error) w.reject(asCliError(this.label, m.error.message || "error"));
      else w.resolve(m.result);
      return;
    }
    const cur = this.current, p = m.params ?? {};
    if (!cur || (p.threadId && p.threadId !== this.threadId)) return;
    if (p.turnId && cur.turnId && p.turnId !== cur.turnId) return; // late events of a stopped turn
    switch (m.method) {
      case "turn/started": cur.turnId ??= p.turn?.id; break;
      case "item/agentMessage/delta": cur.text += p.delta ?? ""; break;
      case "item/completed": if (p.item?.type === "agentMessage" && p.item.text) cur.final = p.item.text; break;
      case "thread/tokenUsage/updated": cur.usage = p.tokenUsage ?? p.usage ?? cur.usage; break;
      case "error": {
        // Not logged in: Codex retries 10 times (~15 s) before giving up. Stop at the first 401.
        const e = p.error ?? {};
        const status = e.codexErrorInfo?.responseStreamDisconnected?.httpStatusCode ?? e.codexErrorInfo?.httpStatusCode;
        if (status === 401 || p.willRetry === false) {
          this.current = null;
          cur.reject(asCliError(this.label, status === 401 ? "not logged in (401 Unauthorized)" : e.message || "error"));
        }
        break;
      }
      case "turn/completed": {
        this.current = null;
        const t = p.turn ?? {};
        const text = cur.final || cur.text;
        if (t.status === "failed" || (t.status && t.status !== "completed" && !text)) cur.reject(asCliError(this.label, t.error?.message || t.status));
        else cur.resolve({ text, usage: cur.usage });
        break;
      }
    }
  }

  async turn(content, { signal, timeoutMs = 60000 } = {}) {
    await this.start();
    if (this.current) throw new CliError("Codex is still busy with the last step.");
    const t0 = performance.now();
    const res = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.kill(); reject(new CliError(`Codex took more than ${Math.round(timeoutMs / 1000)} s to answer.`)); }, timeoutMs);
      const onAbort = () => { this.interrupt(); this.kill(); reject(Object.assign(new Error("stopped"), { aborted: true })); };
      signal?.addEventListener("abort", onAbort, { once: true });
      const done = (fn) => (v) => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); fn(v); };
      this.current = { resolve: done(resolve), reject: done(reject), text: "", final: "", turnId: null };
    });
    const params = { threadId: this.threadId, input: codexInput(content), effort: this.effort, summary: "none" };
    if (this.model) params.model = this.model;
    this.request("turn/start", params, 15000).then((r) => { if (this.current && r?.turn?.id) this.current.turnId ??= r.turn.id; })
      .catch((e) => { const cur = this.current; this.current = null; cur?.reject(e); });
    this.turns++;
    const r = await res;
    return { ...r, ms: Math.round(performance.now() - t0) };
  }

  interrupt() {
    const turnId = this.current?.turnId;
    if (turnId) this.write({ id: this.nextId++, method: "turn/interrupt", params: { threadId: this.threadId, turnId } });
  }

  kill() {
    this.alive = false;
    this.onExit = null;
    try { this.proc?.stdin.end(); this.proc?.kill(); } catch {}
    const cur = this.current; this.current = null;
    cur?.reject(Object.assign(new Error("stopped"), { aborted: true }));
  }
}

// ---------- the engine: one warm session, started again when it exits ----------
export class CliEngine {
  constructor(kind, { model = "", effort = "low", mac = MAC, onLog, makeSession } = {}) {
    if (!ENGINES[kind]) throw new Error(`Unknown engine ${kind}`);
    Object.assign(this, { kind, model, effort, mac, onLog });
    this.info = ENGINES[kind];
    this.label = this.info.label;
    this.session = null;
    this.crashes = [];
    this.stopped = false;
    this.status = null; // last checkCli result
    this.makeSession = makeSession; // tests
  }

  async create() {
    if (this.makeSession) return this.makeSession(this);
    const exe = await findCli(this.info.cli);
    if (!exe) throw new CliError(`${this.label} isn't installed on this computer.`, { login: true });
    const env = cliEnv(await searchPath());
    const o = { exe, model: this.model, effort: this.effort, systemPrompt: cliSystemText(this.mac), env, onLog: this.onLog };
    return this.kind === "claude" ? new ClaudeCodeSession(o) : new CodexSession(o);
  }

  /** Start the warm process now (app start / setting turned on / after a task). Never throws. */
  async prewarm() {
    try { await this.get(); return true; } catch (e) { this.onLog?.(`  ${this.label}: couldn't start (${e.message})`); return false; }
  }

  async get() {
    if (this.stopped) throw new CliError(`${this.label} engine is off.`);
    if (this.session?.alive) return this.session;
    if (!this.starting) {
      this.starting = (async () => {
        const s = await this.create();
        s.onExit = (code, stderr) => this.onCrash(s, code, stderr);
        const t0 = Date.now();
        await s.start();
        this.onLog?.(`  ${this.label} warm process ready (${Date.now() - t0} ms)`);
        this.session = s;
        this.usedAt = Date.now();
        return s;
      })().finally(() => { this.starting = null; });
    }
    return this.starting;
  }

  onCrash(s, code, stderr) {
    if (this.session !== s || this.stopped) return;
    this.session = null;
    const now = Date.now();
    this.crashes = this.crashes.filter((t) => now - t < 60000).concat(now);
    this.onLog?.(`  ${this.label} process stopped (code ${code})${stderr ? `: ${String(stderr).replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n").pop().slice(0, 160)}` : ""}`);
    // Keep one warm: start again, but not in a loop (3 stops in a minute = something is wrong, wait for the next task).
    if (this.crashes.length < 3) setTimeout(() => { if (!this.stopped && !this.session) this.prewarm(); }, 1000);
  }

  /** A clean conversation (old screenshots dropped), warmed in the background. */
  fresh() {
    const s = this.session;
    this.session = null;
    s?.kill();
    if (!this.stopped) this.prewarm();
  }

  async turn(content, opts) {
    const s = await this.get();
    this.usedAt = Date.now();
    try { return await s.turn(content, opts); }
    finally { this.usedAt = Date.now(); if (!s.alive && this.session === s) { this.session = null; if (!this.stopped) setTimeout(() => this.prewarm(), 300); } }
  }

  stop() { this.stopped = true; const s = this.session; this.session = null; s?.kill(); }
}

// ---------- the prompt and the replies ----------
export function cliSystemText(mac) {
  return `You are the assistant inside Coast Agent, controlling the user's ${mac ? "Mac" : "Windows PC"} while they watch. Each turn you get a fresh screenshot (its size in pixels is given with it) and the results of your last actions.

You have NO tools of your own: never try to run commands, read files or browse. Everything happens through the actions below, which the app runs for you.

Reply with ONLY one JSON object, no other text and no code fences:
{"say":"optional few words for the user","actions":[ ...one or more actions, run in order... ]}

Actions:
{"do":"click","x":<px>,"y":<px>,"what":"<what you click>"}   (add "double":true or "right":true when needed)
{"do":"type_text","text":"...","enter":false}   (types where the keyboard focus is: click the field first)
{"do":"press_keys","keys":"Return"}   (a key or shortcut: "Escape", "Tab", "${mac ? "cmd" : "ctrl"}+l", "alt+Left", "Page_Down")
{"do":"scroll","direction":"down","amount":5}   (up/down/left/right; amount 1-15; optional "x","y" to scroll the part under that point)
{"do":"open_app","name":"<installed app name, or a FULL https:// web address>"}   (fastest way to any website)
{"do":"media_control","app":"spotify","action":"pause"}   (pause/play/toggle/next/previous)
{"do":"wait","seconds":1}
{"do":"ask_user","question":"..."}   (the answer comes with the next screenshot)
{"do":"done","reply":"<one or two plain sentences for the user, may be read aloud>"}
{"do":"not_for_me"}   (what was heard wasn't meant for the computer assistant: nothing is done)

x and y are PIXELS on the latest screenshot (0,0 = top-left). Click the centre of the thing.
Several actions in one reply only when you can predict the result (click a field, then type_text with enter). After they run you get a new screenshot.

Rules:
${taskRules(mac, { handOff: false })}`;
}

const ALIASES = { type: "type_text", write: "type_text", key: "press_keys", keys: "press_keys", press: "press_keys", hotkey: "press_keys",
  open: "open_app", open_url: "open_app", left_click: "click", double_click: "click", right_click: "click", finish: "done", answer: "done", reply: "done",
  ask: "ask_user", media: "media_control", sleep: "wait", ignore: "not_for_me" };
const KNOWN = new Set(["click", "type_text", "press_keys", "scroll", "open_app", "media_control", "wait", "ask_user", "done", "not_for_me"]);

/** The first complete {...} or [...] in the text (strings and escapes respected), or null. */
function firstJson(text) {
  const s = String(text);
  for (let start = 0; start < s.length; start++) {
    const open = s[start];
    if (open !== "{" && open !== "[") continue;
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < s.length; i++) {
      const ch = s[i];
      if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") {
        if (--depth === 0) {
          try { return JSON.parse(s.slice(start, i + 1)); } catch { break; }
        }
      }
    }
  }
  return null;
}

/**
 * Pure: the model's text -> { say, actions: [{ name, args }] } or null when there is no usable JSON.
 * Tolerates code fences, text around the JSON, a bare list, a single action, and other key names ("action", "type").
 */
export function parseActions(text) {
  const j = firstJson(String(text ?? "").replace(/```(?:json)?/gi, ""));
  if (!j || typeof j !== "object") return null;
  let list = Array.isArray(j) ? j : Array.isArray(j.actions) ? j.actions : (j.do || j.action || KNOWN.has(j.type)) ? [j] : null;
  if (!list) return null;
  const actions = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const { do: d, action, type, ...rest } = raw;
    let name = String(d ?? action ?? (KNOWN.has(type) || ALIASES[type] ? type : "") ?? "").trim().toLowerCase();
    // {"type":"type_text"...} used "type" as the action; but {"do":"type","text":..} means typing too.
    if (!d && !action && type && !KNOWN.has(type) && !ALIASES[type]) continue;
    const args = { ...rest };
    if (name === "double_click") args.double = true;
    if (name === "right_click") args.right = true;
    name = ALIASES[name] ?? name;
    if (!KNOWN.has(name)) { actions.push({ name, args, unknown: true }); continue; }
    if (Array.isArray(args.coordinate) && args.x == null) { [args.x, args.y] = args.coordinate; delete args.coordinate; }
    if (name === "press_keys" && args.keys == null) args.keys = args.key ?? args.combo ?? args.text;
    if (name === "open_app" && args.name == null) args.name = args.url ?? args.app ?? args.target;
    if (name === "done" && args.reply == null) args.reply = args.text ?? args.message ?? j.say;
    actions.push({ name, args });
  }
  if (!actions.length) return null;
  return { say: typeof j.say === "string" ? j.say.trim() : "", actions };
}

/** Pixels on a w x h screenshot -> the 0-1000 scale GeminiAgent.act() expects (fractions kept: no rounding loss). */
export function toThousandths(args, w, h) {
  const a = { ...args };
  for (const [k, size] of [["x", w], ["y", h]]) {
    if (a[k] == null) continue;
    const n = Number(a[k]);
    if (!Number.isFinite(n)) throw new Error("x and y must be numbers (pixels on the screenshot)");
    a[k] = Math.max(0, Math.min(1000, (n / size) * 1000));
  }
  return a;
}

/** Big tasks through the subscription CLI. Same io and return shape as GeminiAgent.run(). */
export class CliAgent extends GeminiAgent {
  constructor(io, engine) {
    super(io);
    this.engine = engine;
  }

  setEngine(engine) { this.engine = engine; this.recentTasks = []; }

  /**
   * { text, cost: 0 } when done, { ignored: true, cost: 0 }, or { handoff: { reason, did }, cost: 0 } when stuck.
   * Throws CliError when the CLI can't be used at all (not installed / logged out / limit), StoppedError when stopped.
   */
  async run(text, { signal, maxSteps = 30, StoppedError = Error, mustAct = false } = {}) {
    const { computer, onEvent } = this.io;
    const engine = this.engine;
    const label = engine.label;
    this.request = String(text);
    // A clean conversation after 5 quiet minutes or a long one (every old screenshot stays in the CLI's memory).
    const fresh = Date.now() - (engine.usedAt ?? 0) > 5 * 60 * 1000 || (engine.session?.turns ?? 0) > 40;
    if (fresh && engine.session?.turns) engine.fresh();
    const did = [];
    const opened = new Set();
    let errors = 0, lastAction = "", sameCount = 0, lastWhat = "", sameWhat = 0, prevShot = null, badReplies = 0, steps = 0;
    const stuck = (reason) => {
      this.recentTasks.push({ request: this.request.split(/\n\n\(/)[0], result: `stuck (${reason})` });
      return { handoff: { reason, did }, cost: 0 };
    };
    const finish = (reply) => {
      this.recentTasks.push({ request: this.request.split(/\n\n\(/)[0], result: String(reply).slice(0, 120) });
      onEvent({ type: "done", text: reply });
      onEvent({ type: "timing", text: `  ${label}: ${steps} step(s) on your ${engine.info.plan} (no charge here)` });
      return { text: reply, cost: 0 };
    };
    const now = new Date();
    const timeNote = `(Now: ${now.toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })}.)`;
    const earlier = (engine.session?.turns ?? 0) === 0 && this.recentTasks.length ? `\n(Earlier requests: ${this.summary()}.)` : "";
    const actNote = mustAct ? "\n(This was said to you as a request: do it, don't answer not_for_me. If a word was misheard, do the most sensible thing, or ask_user if you really can't tell.)" : "";
    let notes = [`NEW REQUEST: ${text}${actNote}\n${timeNote}${earlier}`];

    for (let step = 0; step < maxSteps; step++) {
      if (signal?.aborted) throw new StoppedError();
      onEvent({ type: "thinking" });
      let changing = false;
      if (step > 0 && computer.live?.running) {
        const ts = performance.now();
        await computer.settleLive(700).catch(() => {});
        changing = performance.now() - ts >= 690;
      }
      const shot = await computer.sharpShot(1280, 78).catch(() => null);
      if (!shot) return stuck("couldn't take a screenshot");
      if (step > 0 && prevShot && shot.data === prevShot) notes.push("(The screen looks exactly the same as before your last action.)");
      prevShot = shot.data;
      if (step > 0 && computer.lastActionAt) notes.push(`(Screenshot taken ${((Date.now() - computer.lastActionAt) / 1000).toFixed(1)} s after your last action${changing ? "; the page was still changing" : ""}.)`);
      const more = this.io.takePending?.();
      if (more) notes.push(more);
      const content = [
        { type: "image", source: { type: "base64", media_type: "image/jpeg", data: shot.data } },
        { type: "text", text: `${notes.join("\n")}\n(Screenshot: ${shot.width}x${shot.height} pixels.)` },
      ];
      notes = [];

      let r;
      try {
        r = await engine.turn(content, { signal, timeoutMs: step === 0 ? 90000 : 60000 });
      } catch (e) {
        if (signal?.aborted || e.aborted) throw new StoppedError();
        onEvent({ type: "timing", text: `  ${label} error: ${e.message}` });
        if (e.login || e.limit || step === 0) throw e instanceof CliError ? e : new CliError(e.message);
        return stuck(`${label} error: ${e.message.slice(0, 80)}`);
      }
      steps++;
      const u = r.usage ?? {};
      onEvent({ type: "timing", text: `${label} step ${step + 1}: ${r.ms} ms${u.output_tokens ? ` (${u.output_tokens} tokens out)` : ""}` });
      const plan = parseActions(r.text);
      if (!plan) {
        const said = String(r.text ?? "").trim();
        // Plain words, no JSON at all: that's the answer (like "The capital is Paris.").
        if (said && !/[{[]/.test(said) && ++badReplies >= 2) return finish(said);
        if (++badReplies >= 3) return stuck("replies weren't in the action format");
        notes.push("(Your last reply wasn't the JSON object. Reply ONLY with {\"say\":\"...\",\"actions\":[...]}.)");
        continue;
      }
      badReplies = 0;
      if (plan.say) onEvent({ type: "say", text: plan.say });
      const results = [];
      let failed = false;
      for (const [i, { name, args, unknown }] of plan.actions.entries()) {
        if (unknown) { results.push(`${i + 1}. "${name}": unknown action, not done`); continue; }
        if (name === "done") return finish(String(args.reply || plan.say || "Done."));
        if (name === "not_for_me") {
          if (mustAct) { results.push(`${i + 1}. not_for_me: not allowed, the user asked for this: do it`); break; }
          onEvent({ type: "ignored" });
          return { ignored: true, cost: 0 };
        }
        if (name === "ask_user") {
          onEvent({ type: "ask", question: String(args.question ?? "") });
          const answer = await this.io.askUser(String(args.question ?? ""), signal);
          results.push(`${i + 1}. You asked "${String(args.question ?? "").slice(0, 80)}". The user answered: ${answer || "(no answer)"}`);
          break; // the rest was planned before the answer
        }
        const key = `${name}:${JSON.stringify(args)}`;
        sameCount = key === lastAction ? sameCount + 1 : 0;
        lastAction = key;
        const what = name === "click" ? String(args.what ?? "").toLowerCase().trim() : "";
        sameWhat = what && what === lastWhat ? sameWhat + 1 : 0;
        lastWhat = what;
        if (sameWhat >= 7) return stuck(`clicked "${what}" 8 times in a row`);
        if (sameWhat === 3) notes.push(`(You clicked "${what}" 4 times in a row. Find a faster way: type the date/number into the field, use a month/year dropdown, or a direct link.)`);
        if (sameCount >= (name === "scroll" ? 5 : 2)) return stuck("repeating the same action");
        try {
          const a = name === "click" || name === "scroll" ? toThousandths(args, shot.width, shot.height) : args;
          const res = await this.act(name, a, shot, signal, opened);
          results.push(`${i + 1}. ${describe(name, args)}: ${res}`);
          did.push(describe(name, args));
          errors = 0;
        } catch (e) {
          if (signal?.aborted) throw new StoppedError();
          results.push(`${i + 1}. ${describe(name, args)}: Error: ${e.message}`);
          if (++errors >= 2) return stuck(`errors: ${e.message.slice(0, 60)}`);
          failed = true;
          break; // the rest was planned on a screen that may not be there
        }
      }
      if (failed || results.length < plan.actions.length) results.push("(The remaining actions were not done.)");
      notes.unshift(`Results:\n${results.join("\n")}`);
    }
    return stuck(`still going after ${maxSteps} steps`);
  }
}

/** Plain words for the user when the CLI can't be used. */
export function cliProblemText(kind, e) {
  const info = ENGINES[kind] ?? { label: kind, plan: "subscription" };
  if (e?.limit) return `Your ${info.plan} limit is reached for now (${info.label} said: ${String(e.message).replace(/^[^:]+:\s*/, "").slice(0, 120)}). Try again later, or switch Settings > Engine to Pay per use.`;
  if (e?.login) return `${info.label} isn't ready (not installed or not logged in). Open Settings > Engine and press "Log in".`;
  return `${info.label} couldn't do it: ${String(e?.message ?? e).slice(0, 160)}`;
}
