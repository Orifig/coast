import test from "node:test";
import assert from "node:assert/strict";
import { alternatives, waitMs, waitUntil, describeWait } from "../src/waits.js";
import { ALL_TOOLS } from "../src/agent.js";
import { TOOLS as GEMINI_TOOLS } from "../src/geminiAgent.js";

// A fake clock so the tests don't really wait.
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => { t += Math.max(1, ms); } };
}

test("wait text: choices and time limits", () => {
  assert.deepEqual(alternatives(" Save | Retry |"), ["save", "retry"]);
  assert.deepEqual(alternatives(""), []);
  assert.equal(waitMs(undefined), 8000);
  assert.equal(waitMs(100), 30000);
  assert.equal(waitMs(3), 3000);
});

test("wait_for returns as soon as one of the choices shows up", async () => {
  const c = clock();
  let n = 0;
  const find = async (q) => { assert.equal(q, "save|retry"); n++; return n < 3 ? [] : [{ name: "Retry upload", type: "Button", x: 10, y: 20 }]; };
  const r = await waitUntil("appear", "Save|Retry", { find, ...c, timeoutMs: 8000 });
  assert.equal(r.ok, true);
  assert.equal(r.match.name, "Retry upload");
  assert.match(describeWait("appear", "Save|Retry", r, (m) => `[${m.x}, ${m.y}]`), /Appeared after .* "Retry upload" at \[10, 20\]/);
});

test("wait_for times out with a clear note", async () => {
  const c = clock();
  const r = await waitUntil("appear", "Save", { find: async () => [], ...c, timeoutMs: 2000 });
  assert.equal(r.ok, false);
  assert.match(describeWait("appear", "Save", r), /Timed out/);
});

test("wait_gone: seen, then gone", async () => {
  const c = clock();
  let n = 0;
  const r = await waitUntil("gone", "Uploading", { find: async () => (++n < 4 ? [{ name: "Uploading 40%", type: "Text", x: 1, y: 1 }] : []), ...c });
  assert.equal(r.ok, true);
  assert.match(r.note, /gone/);
});

test("wait_gone: never seen counts as gone only after a short look", async () => {
  const c = clock();
  const r = await waitUntil("gone", "Uploading", { find: async () => [], ...c });
  assert.equal(r.ok, true);
  assert.ok(r.ms >= 1500);
});

test("apps that don't list their text: falls back to watching the screen", async () => {
  const c = clock();
  const r = await waitUntil("appear", "Save", { find: async () => { throw new Error("no UIA"); }, screenChange: async () => "changed", ...c });
  assert.equal(r.ok, null);
  assert.equal(r.how, "screen");
  assert.match(describeWait("appear", "Save", r), /Couldn't check/);
});

test("a stop during a wait ends it", async () => {
  const c = clock();
  const ac = new AbortController(); ac.abort();
  await assert.rejects(waitUntil("appear", "Save", { find: async () => [], signal: ac.signal, ...c }), (e) => e.stopped === true);
});

test("both agents have wait_for and wait_gone", () => {
  for (const list of [ALL_TOOLS, GEMINI_TOOLS]) {
    const names = list.map((t) => t.name);
    assert.ok(names.includes("wait_for") && names.includes("wait_gone"), names.join(","));
  }
});

test("Claude's wait_for runs on the PC (waitUi) and its answer goes back to Claude", async () => {
  const { Agent } = await import("../src/agent.js");
  const usage = { input_tokens: 10, output_tokens: 5 };
  const replies = [
    { stop_reason: "tool_use", usage, content: [{ type: "tool_use", id: "w1", name: "wait_for", input: { text: "Save|Retry", timeout_seconds: 5 } }] },
    { stop_reason: "end_turn", usage, content: [{ type: "text", text: "Saved." }] },
  ];
  const seen = [];
  const client = { beta: { messages: { stream: (p) => { seen.push(structuredClone(p)); const r = replies.shift(); return { on() {}, finalMessage: async () => r }; } } } };
  const computer = { init: async () => ({ outW: 1280, outH: 720 }), screenshot: async () => "AAAA", run: async () => [{ type: "text", text: "OK" }] };
  const asked = [];
  const a = new Agent({ client, computer, waitUi: async (mode, text, sec) => { asked.push([mode, text, sec]); return "Appeared after 0.4 s: Button \"Save\" at [5, 6]."; } });
  const r = await a.run("save it", { model: "claude-haiku-5-5" });
  assert.equal(r.text, "Saved.");
  assert.deepEqual(asked, [["appear", "Save|Retry", 5]]);
  assert.match(JSON.stringify(seen[1].messages.at(-1)), /Appeared after 0.4 s/);
});
