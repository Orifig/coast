import test from "node:test";
import assert from "node:assert/strict";
import { isNewTask, controlPhrase, TaskStack, resumeNote } from "../src/tasks.js";

const big = { route: "big", p: 0.9 };
const later = { sinceStartMs: 20000, sinceAddedMs: 20000 };

test("a different clear command is a new task", () => {
  for (const t of ["Open Calculator and add 5 and 7", "search YouTube for lofi beats", "Hey Coast, write an email to Dana about Friday", "can you find me a pizza place nearby", "play some jazz on Spotify"]) {
    assert.ok(isNewTask(t, big, later), t);
  }
});

test("corrections and follow-ups stay with the running task", () => {
  for (const t of ["make it red", "actually make the roof blue", "no, the second one", "search for that instead", "also add a window", "open it", "and then send it", "bigger", "in French", "click the blue button"]) {
    assert.ok(!isNewTask(t, big, later), t);
  }
});

test("not a new task: router unsure / chatter, or right after the task started", () => {
  assert.ok(!isNewTask("open Calculator and add 5 and 7", { route: "not_for_me", p: 0.9 }, later));
  assert.ok(!isNewTask("open Calculator and add 5 and 7", { route: "big", p: 0.5 }, later));
  assert.ok(!isNewTask("open Calculator and add 5 and 7", { route: "click", p: 0.9 }, later));
  assert.ok(!isNewTask("open Calculator and add 5 and 7", big, { sinceStartMs: 1500 }));
  assert.ok(!isNewTask("open Calculator and add 5 and 7", null, later)); // no router: needs "Hey Coast"
  assert.ok(isNewTask("Hey Coast, open Calculator and add 5 and 7", null, later));
});

test("scratch that / don't do the previous task", () => {
  assert.deepEqual(controlPhrase("Scratch that."), { kind: "scratch", rest: "" });
  assert.deepEqual(controlPhrase("okay scratch that, open Paint"), { kind: "scratch", rest: "open Paint" });
  assert.equal(controlPhrase("Don't do the previous task").kind, "drop-previous");
  assert.equal(controlPhrase("forget the other one").kind, "drop-previous");
  assert.equal(controlPhrase("never mind the paused task").kind, "drop-previous");
  assert.equal(controlPhrase("open the previous tab"), null);
  assert.equal(controlPhrase("stop"), null);
});

test("stack: newest first, clear", () => {
  const s = new TaskStack(3);
  s.push({ said: "a" }); s.push({ said: "b" });
  assert.equal(s.pop().said, "b");
  s.push({ said: "c" }); s.push({ said: "d" }); s.push({ said: "e" });
  assert.equal(s.size, 3);
  assert.equal(s.clear(), 3);
  assert.equal(s.pop(), null);
});

test("resume note asks for a fresh look and no repeats", () => {
  const n = resumeNote({ did: ["Thinking", "Opening https://excalidraw.com", "Drawing the walls"] }, "open Calculator");
  assert.match(n, /Resuming a paused task/);
  assert.match(n, /fresh look at the screen/);
  assert.match(n, /Opening https:\/\/excalidraw.com; Drawing the walls/);
  assert.doesNotMatch(n, /Thinking/);
});

test("Gemini after a pause: open actions get answered, and a resumed task never re-opens an address", async () => {
  const { GeminiAgent } = await import("../src/geminiAgent.js");
  class Stopped extends Error {}
  const ac = new AbortController();
  const opened = [];
  const computer = { sharpShot: async () => ({ data: "IMG", width: 1000, height: 1000 }), run: async () => {}, shotFrom: (x, y) => [x, y] };
  const g = new GeminiAgent({ computer, onEvent: () => {}, openApp: async (n) => { opened.push(n); ac.abort(); return "Opened"; }, mouse: (f) => f() });
  let turn = 0, sent = [];
  g.call = async () => {
    sent.push(structuredClone(g.messages));
    turn++;
    if (turn === 1) return { content: [{ type: "tool_use", id: "a1", name: "open_app", input: { name: "https://excalidraw.com" } }] };
    if (turn === 2) return { content: [{ type: "tool_use", id: "b1", name: "open_app", input: { name: "https://excalidraw.com" } }] };
    return { content: [{ type: "tool_use", id: "b2", name: "done", input: { reply: "ok" } }] };
  };
  await assert.rejects(g.run("draw a house", { signal: ac.signal, StoppedError: Stopped }), Stopped);
  // Resumed: same address is refused, and the earlier open_app (a1) has an answer before the new request.
  const r = await g.run("draw a house (resumed)", { opened: ["https://excalidraw.com"] });
  assert.equal(r.text, "ok");
  assert.deepEqual(opened, ["https://excalidraw.com"]);
  const hist = sent[1];
  const i = hist.findIndex((m) => m.role === "assistant");
  assert.equal(hist[i + 1].content[0].tool_use_id, "a1");
  assert.match(JSON.stringify(sent[2]), /Already opened/);
});
