import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseActions, toThousandths, parseLoginStatus, cmdQuote, codexServerReply, codexInput, cliSystemText, cliEnv, installDirs,
  ClaudeCodeSession, CodexSession, CliEngine, CliAgent, CliError, cliProblemText } from "../src/cliAgent.js";

test("parseActions: plain JSON, fences, text around it, aliases", () => {
  const a = parseActions('{"say":"ok","actions":[{"do":"click","x":10,"y":20,"what":"Search"},{"do":"type_text","text":"hi","enter":true}]}');
  assert.equal(a.say, "ok");
  assert.deepEqual(a.actions.map((x) => x.name), ["click", "type_text"]);
  assert.equal(a.actions[0].args.x, 10);
  const b = parseActions('Sure!\n```json\n{"actions":[{"action":"key","keys":"ctrl+l"}]}\n```');
  assert.deepEqual(b.actions[0], { name: "press_keys", args: { keys: "ctrl+l" } });
  const c = parseActions('[{"do":"double_click","coordinate":[5,6]}]');
  assert.deepEqual(c.actions[0].args, { double: true, x: 5, y: 6 });
  const d = parseActions('{"do":"done","reply":"All set {really}"}');
  assert.equal(d.actions[0].args.reply, "All set {really}");
  assert.equal(parseActions('{"type":"type_text","text":"x"}').actions[0].name, "type_text");
  assert.equal(parseActions('{"do":"type","text":"x"}').actions[0].name, "type_text");
  assert.equal(parseActions('{"do":"fly"}').actions[0].unknown, true);
  assert.equal(parseActions("The capital is Paris."), null);
  assert.equal(parseActions('{"broken": '), null);
  assert.equal(parseActions('{"foo":1}'), null);
  // the reply text with a quote and brace inside a string doesn't confuse the matcher
  assert.equal(parseActions('{"actions":[{"do":"done","reply":"He said \\"}\\" ok"}]}').actions[0].args.reply, 'He said "}" ok');
});

test("toThousandths keeps fractions and clamps", () => {
  assert.deepEqual(toThousandths({ x: 640, y: 400, what: "a" }, 1280, 800), { x: 500, y: 500, what: "a" });
  assert.equal(toThousandths({ x: 1, y: 1 }, 1280, 800).x, 1000 / 1280);
  assert.equal(toThousandths({ x: 5000, y: -3 }, 1280, 800).x, 1000);
  assert.equal(toThousandths({ x: 5000, y: -3 }, 1280, 800).y, 0);
  assert.deepEqual(toThousandths({ direction: "down" }, 1280, 800), { direction: "down" });
  assert.throws(() => toThousandths({ x: "left", y: 2 }, 100, 100));
});

test("login status: Claude JSON, API key, Codex text", () => {
  assert.equal(parseLoginStatus("claude", 0, '{"loggedIn": true, "authMethod": "claude.ai"}').loggedIn, true);
  assert.equal(parseLoginStatus("claude", 1, '{"loggedIn": false}').loggedIn, false);
  const k = parseLoginStatus("claude", 0, '{"loggedIn": true, "authMethod": "api_key"}');
  assert.equal(k.apiKey, true);
  assert.match(k.message, /API key/);
  assert.equal(parseLoginStatus("claude", 1, "Not logged in").loggedIn, false);
  assert.equal(parseLoginStatus("codex", 1, "Not logged in").loggedIn, false);
  assert.equal(parseLoginStatus("codex", 0, "Logged in using ChatGPT").loggedIn, true);
  assert.equal(parseLoginStatus("codex", 0, "Logged in using an API key - sk-***").apiKey, true);
});

test("cmd.exe quoting: plain args bare, spaces quoted, dangerous characters refused", () => {
  assert.equal(cmdQuote("-p"), "-p");
  assert.equal(cmdQuote(""), '""');
  assert.equal(cmdQuote("C:\\Users\\A B\\npm\\claude.cmd"), '"C:\\Users\\A B\\npm\\claude.cmd"');
  assert.throws(() => cmdQuote('a"b'));
  assert.throws(() => cmdQuote("a&b"));
  assert.throws(() => cmdQuote("%PATH%"));
});

test("env for the CLI drops API keys and Electron's node flag", () => {
  const e = cliEnv("/x:/y", { PATH: "/old", ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "k", ELECTRON_RUN_AS_NODE: "1", HOME: "/h" });
  assert.equal(e.ANTHROPIC_API_KEY, undefined);
  assert.equal(e.OPENAI_API_KEY, undefined);
  assert.equal(e.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(e.HOME, "/h");
  assert.equal(e.PATH, "/x:/y");
});

test("Windows install folders include %APPDATA%\\npm and .local\\bin", () => {
  const d = installDirs({ APPDATA: "C:\\Users\\o\\AppData\\Roaming", USERPROFILE: "C:\\Users\\o", LOCALAPPDATA: "C:\\Users\\o\\AppData\\Local" }, "win32");
  assert.ok(d.includes("C:\\Users\\o\\AppData\\Roaming\\npm"));
  assert.ok(d.includes("C:\\Users\\o\\.local\\bin"));
});

test("Codex: every tool/approval request is declined; images become data URLs", () => {
  assert.deepEqual(codexServerReply(7, "item/commandExecution/requestApproval"), { id: 7, result: { decision: "decline" } });
  assert.equal(codexServerReply(8, "item/tool/call").result.success, false);
  assert.equal(codexServerReply(9, "something/new").error.code, -32601);
  assert.deepEqual(codexInput([{ type: "image", source: { media_type: "image/jpeg", data: "AAA" } }, { type: "text", text: "hi" }]),
    [{ type: "image", url: "data:image/jpeg;base64,AAA" }, { type: "text", text: "hi" }]);
});

test("system prompt: JSON format, pixels, no hand_off", () => {
  const s = cliSystemText(true);
  assert.match(s, /ONLY one JSON object/);
  assert.match(s, /PIXELS/);
  assert.match(s, /cmd\+l/);
  assert.doesNotMatch(s, /hand_off/);
  assert.doesNotMatch(s, /0-1000/);
});

// ---------- a mock CLI that speaks Claude Code's stream-json / Codex's app-server protocol ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coast-cli-test-"));
function script(name, body) {
  const f = path.join(dir, name);
  fs.writeFileSync(f, `#!${process.execPath}\n${body}`);
  fs.chmodSync(f, 0o755);
  return f;
}
const mockClaude = script("claude", `
const rl = require("readline").createInterface({ input: process.stdin });
const args = process.argv.slice(2);
if (args.includes("--safe-mode") && process.env.MOCK_NO_SAFE) { console.error("error: unknown option '--safe-mode'"); process.exit(1); }
let turn = 0;
rl.on("line", (l) => {
  const m = JSON.parse(l); turn++;
  const blocks = m.message.content;
  const img = blocks.some((b) => b.type === "image");
  const txt = blocks.filter((b) => b.type === "text").map((b) => b.text).join(" ");
  console.log(JSON.stringify({ type: "system", subtype: "init" }));
  if (/CRASH/.test(txt)) process.exit(3);
  if (/LOGOUT/.test(txt)) { console.log(JSON.stringify({ type: "result", is_error: true, result: "Not logged in · Please run /login" })); return; }
  const reply = turn === 1
    ? { say: "on it", actions: [{ do: "click", x: 640, y: 400, what: "Search box" }, { do: "type_text", text: "hello", enter: true }] }
    : { actions: [{ do: "done", reply: "Typed hello (turn " + turn + ", img " + img + ", tools " + args[args.indexOf("--tools") + 1] + "|" + ")" }] };
  console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: JSON.stringify(reply) }], usage: { output_tokens: 12 } } }));
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(reply), usage: { output_tokens: 12 } }));
});
`);
const mockCodex = script("codex", `
const rl = require("readline").createInterface({ input: process.stdin });
const out = (m) => console.log(JSON.stringify(m));
let n = 0;
rl.on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "initialize") out({ id: m.id, result: { userAgent: "mock" } });
  else if (m.method === "thread/start") out({ id: m.id, result: { thread: { id: "T1" } } });
  else if (m.method === "turn/start") {
    n++;
    const tid = "turn" + n;
    out({ id: m.id, result: { turn: { id: tid, status: "inProgress" } } });
    out({ method: "turn/started", params: { threadId: "T1", turn: { id: tid } } });
    // a tool request must be declined by the client
    out({ id: 900 + n, method: "item/commandExecution/requestApproval", params: {} });
    const text = m.params.input.find((i) => i.type === "text").text;
    if (/LOGOUT/.test(text)) { out({ method: "error", params: { threadId: "T1", turnId: tid, willRetry: true, error: { message: "Reconnecting... 1/5", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 401 } } } } }); return; }
    const img = m.params.input.some((i) => i.type === "image" && i.url.startsWith("data:image/jpeg;base64,"));
    const reply = JSON.stringify({ actions: [{ do: "done", reply: "codex ok img " + img }] });
    out({ method: "item/agentMessage/delta", params: { threadId: "T1", turnId: tid, delta: reply.slice(0, 10) } });
    out({ method: "item/agentMessage/delta", params: { threadId: "T1", turnId: tid, delta: reply.slice(10) } });
    out({ method: "turn/completed", params: { threadId: "T1", turn: { id: tid, status: "completed" } } });
  } else if (m.id >= 900) { require("fs").appendFileSync(process.env.MOCK_LOG, JSON.stringify(m) + "\\n"); }
});
`);

const img = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } };

test("Claude Code session: warm process, several turns, image + text, errors", async () => {
  const s = new ClaudeCodeSession({ exe: mockClaude, systemPrompt: "SYS", env: process.env });
  await s.start();
  const pid = s.proc.pid;
  const r1 = await s.turn([img, { type: "text", text: "go" }]);
  assert.equal(parseActions(r1.text).actions[0].name, "click");
  const r2 = await s.turn([{ type: "text", text: "next" }]);
  assert.match(parseActions(r2.text).actions[0].args.reply, /turn 2, img false, tools \|/);
  assert.equal(s.proc.pid, pid, "same warm process for both turns");
  await assert.rejects(s.turn([{ type: "text", text: "LOGOUT" }]), (e) => e instanceof CliError && e.login);
  await assert.rejects(s.turn([{ type: "text", text: "CRASH" }]), CliError);
  assert.equal(s.alive, false);
  s.kill();
});

test("Claude Code session: older CLI without --safe-mode starts again without it", async () => {
  const s = new ClaudeCodeSession({ exe: mockClaude, systemPrompt: "SYS", env: { ...process.env, MOCK_NO_SAFE: "1" } });
  await s.start();
  assert.equal(s.safeMode, false);
  const r = await s.turn([{ type: "text", text: "go" }]);
  assert.ok(parseActions(r.text));
  s.kill();
});

test("Claude Code session: stop while waiting kills the turn", async () => {
  const slow = script("slowclaude", `require("readline").createInterface({ input: process.stdin }).on("line", () => {});`);
  const s = new ClaudeCodeSession({ exe: slow, systemPrompt: "SYS", env: process.env });
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 1800);
  await assert.rejects(s.turn([{ type: "text", text: "x" }], { signal: ac.signal }), (e) => e.aborted);
  assert.equal(s.alive, false);
});

test("Codex session: initialize, thread, turn with image, declines tool requests, fast 401", async () => {
  const log = path.join(dir, "codex-replies.log");
  const s = new CodexSession({ exe: mockCodex, systemPrompt: "SYS", env: { ...process.env, MOCK_LOG: log } });
  await s.start();
  assert.equal(s.threadId, "T1");
  const r = await s.turn([img, { type: "text", text: "go" }]);
  assert.equal(parseActions(r.text).actions[0].args.reply, "codex ok img true");
  const t0 = Date.now();
  await assert.rejects(s.turn([{ type: "text", text: "LOGOUT" }]), (e) => e.login);
  assert.ok(Date.now() - t0 < 2000, "stops at the first 401");
  await new Promise((res) => setTimeout(res, 100));
  const replies = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(replies[0].result, { decision: "decline" });
  s.kill();
});

test("engine keeps one warm process and starts a new one when it exits", async () => {
  const logs = [];
  const e = new CliEngine("claude", { onLog: (m) => logs.push(m), makeSession: () => new ClaudeCodeSession({ exe: mockClaude, systemPrompt: "SYS", env: process.env }) });
  assert.equal(await e.prewarm(), true);
  const first = e.session;
  await assert.rejects(e.turn([{ type: "text", text: "CRASH" }]));
  await new Promise((res) => setTimeout(res, 3200)); // restarted after ~1 s, ready after 1.5 s
  assert.ok(e.session && e.session !== first && e.session.alive, "a fresh warm process is waiting");
  assert.ok(logs.some((l) => /process stopped/.test(l)));
  e.stop();
});

// ---------- the agent loop with a fake computer ----------
function fakeComputer(log) {
  return {
    live: null,
    sharpShot: async () => ({ data: "SHOT" + log.length, width: 1280, height: 800 }),
    shotFrom: (x, y) => [x, y],
    run: async (name, input) => { log.push([name, input]); return [{ type: "text", text: "OK" }]; },
    settleLive: async () => {},
  };
}
function fakeEngine(replies) {
  const sent = [];
  return { sent, label: "Claude Code", info: { plan: "Claude subscription" }, session: { turns: 0 }, usedAt: Date.now(),
    fresh() {},
    async turn(content) { sent.push(content); const r = replies.shift(); if (r instanceof Error) throw r; return { text: r, ms: 5 }; } };
}

test("agent: runs the JSON actions with pixel coordinates and finishes with done", async () => {
  const log = [], events = [];
  const engine = fakeEngine([
    JSON.stringify({ say: "Searching", actions: [{ do: "click", x: 640, y: 400, what: "Search" }, { do: "type_text", text: "cats", enter: true }] }),
    JSON.stringify({ actions: [{ do: "done", reply: "Searched for cats." }] }),
  ]);
  const a = new CliAgent({ computer: fakeComputer(log), onEvent: (e) => events.push(e), mouse: (fn) => fn(), openApp: async () => "opened" }, engine);
  const r = await a.run("search cats");
  assert.deepEqual(r, { text: "Searched for cats.", cost: 0 });
  assert.deepEqual(log[0], ["left_click", { coordinate: [640, 400] }]);
  assert.deepEqual(log.slice(1).map((x) => x[0]), ["type", "key"]);
  assert.equal(engine.sent[0][0].type, "image");
  assert.match(engine.sent[0][1].text, /NEW REQUEST: search cats/);
  assert.match(engine.sent[0][1].text, /1280x800 pixels/);
  assert.match(engine.sent[1][1].text, /Results:\n1\. Clicking "Search": clicked\n2\. Typing "cats": typed/);
  assert.ok(events.some((e) => e.type === "timing" && /^Claude Code step 1: 5 ms/.test(e.text)));
  assert.ok(events.some((e) => e.type === "say" && e.text === "Searching"));
});

test("agent: bad replies get one nudge; plain words become the answer", async () => {
  const engine = fakeEngine(["Paris is the capital.", "Paris is the capital of France."]);
  const a = new CliAgent({ computer: fakeComputer([]), onEvent: () => {} }, engine);
  const r = await a.run("what's the capital of France");
  assert.equal(r.text, "Paris is the capital of France.");
  assert.match(engine.sent[1][1].text, /wasn't the JSON object/);
});

test("agent: not_for_me is refused when the request was clearly meant; ignored otherwise", async () => {
  const nf = JSON.stringify({ actions: [{ do: "not_for_me" }] });
  const ignored = await new CliAgent({ computer: fakeComputer([]), onEvent: () => {} }, fakeEngine([nf])).run("we're going to London");
  assert.deepEqual(ignored, { ignored: true, cost: 0 });
  const engine = fakeEngine([nf, JSON.stringify({ do: "done", reply: "ok" })]);
  const r = await new CliAgent({ computer: fakeComputer([]), onEvent: () => {} }, engine).run("open it", { mustAct: true });
  assert.equal(r.text, "ok");
  assert.match(engine.sent[1][1].text, /not allowed/);
});

test("agent: repeating the same click stops as stuck; login errors are thrown for the app to explain", async () => {
  const click = JSON.stringify({ actions: [{ do: "click", x: 1, y: 1, what: "Next" }] });
  const r = await new CliAgent({ computer: fakeComputer([]), onEvent: () => {}, mouse: (fn) => fn() }, fakeEngine([click, click, click, click])).run("x");
  assert.match(r.handoff.reason, /repeating/);
  const err = new CliError("Claude Code: Not logged in", { login: true });
  await assert.rejects(new CliAgent({ computer: fakeComputer([]), onEvent: () => {} }, fakeEngine([err])).run("x"), (e) => e.login);
  assert.match(cliProblemText("claude", err), /Log in/);
  assert.match(cliProblemText("codex", new CliError("x", { limit: true })), /ChatGPT subscription limit/);
});

test("agent: ask_user waits for the answer and stops the rest of that reply", async () => {
  const log = [];
  const engine = fakeEngine([
    JSON.stringify({ actions: [{ do: "ask_user", question: "Which size?" }, { do: "click", x: 5, y: 5, what: "Buy" }] }),
    JSON.stringify({ actions: [{ do: "done", reply: "ok" }] }),
  ]);
  const a = new CliAgent({ computer: fakeComputer(log), onEvent: () => {}, askUser: async () => "large" }, engine);
  await a.run("buy it");
  assert.equal(log.length, 0, "the click planned before the answer is not done");
  assert.match(engine.sent[1][1].text, /The user answered: large/);
  assert.match(engine.sent[1][1].text, /remaining actions were not done/);
});

// Real Claude Code (only when asked: uses the subscription): COAST_REAL_CLAUDE=1 node --test test/cli-agent.test.js
test("REAL Claude Code: one screenshot step", { skip: !process.env.COAST_REAL_CLAUDE }, async () => {
  const { findCli, searchPath } = await import("../src/cliAgent.js");
  const exe = await findCli("claude");
  assert.ok(exe, "claude on PATH");
  const s = new ClaudeCodeSession({ exe, model: "sonnet", systemPrompt: cliSystemText(false), env: cliEnv(await searchPath()) });
  const jpg = fs.readFileSync(process.env.COAST_REAL_CLAUDE_IMG);
  const r = await s.turn([{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpg.toString("base64") } },
    { type: "text", text: "NEW REQUEST: click the blue SUBMIT button\n(Screenshot: 1280x800 pixels.)" }]);
  console.log("real reply", r.ms, "ms:", r.text);
  const p = parseActions(r.text);
  assert.equal(p.actions[0].name, "click");
  assert.ok(Math.abs(p.actions[0].args.x - 1000) < 60 && Math.abs(p.actions[0].args.y - 640) < 40, "clicks the button");
  s.kill();
});
