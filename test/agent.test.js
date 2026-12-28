import test from "node:test";
import assert from "node:assert/strict";
import { Agent, costOf } from "../src/agent.js";

function fakeClient(responses, seen) {
  return { beta: { messages: { stream: (params) => {
    seen.push(structuredClone(params));
    const r = responses.shift();
    const handlers = [];
    return {
      on: (ev, fn) => { if (ev === "contentBlock") handlers.push(fn); },
      finalMessage: async () => {
        if (r instanceof Error) throw r;
        for (const b of r.content) for (const h of handlers) h(b); // blocks arrive one by one
        await new Promise((res) => setTimeout(res, 5));
        return r;
      },
    };
  } } } };
}
const fakeComputer = (calls) => ({
  init: async () => ({ width: 1920, height: 1080, outW: 1280, outH: 720, scale: 2 / 3 }),
  screenshot: async () => "AAAA",
  run: async (name, input) => {
    calls.push([name, input]);
    if (name === "boom") throw new Error("kaput");
    return name === "screenshot" ? [{ type: "image", source: { type: "base64", media_type: "image/png", data: "BBBB" } }] : [{ type: "text", text: "OK" }];
  },
});
const usage = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

test("runs tools, echoes toolset_name, finishes", async () => {
  const seen = [], calls = [], events = [];
  const client = fakeClient([
    { stop_reason: "tool_use", usage, content: [
      { type: "text", text: "Opening Notepad." },
      { type: "tool_use", id: "t1", name: "key", toolset_name: "computer", input: { text: "super" } },
      { type: "tool_use", id: "t2", name: "type", toolset_name: "computer", input: { text: "notepad" } },
      { type: "tool_use", id: "t3", name: "screenshot", toolset_name: "computer", input: {} },
    ] },
    { stop_reason: "end_turn", usage, content: [{ type: "text", text: "Notepad is open." }] },
  ], seen);
  const a = new Agent({ client, computer: fakeComputer(calls), onEvent: (e) => events.push(e), askUser: async () => "Yes" });
  const r = await a.run("open notepad", { model: "claude-sonnet-5-6", effort: "medium" });
  assert.equal(r.text, "Notepad is open.");
  assert.deepEqual(calls.map((c) => c[0]), ["key", "type", "screenshot"]);
  const results = seen[1].messages[2].content;
  assert.equal(results.length, 3);
  for (const x of results) assert.equal(x.toolset_name, "computer");
  assert.equal(results[2].content[0].type, "image");
  // request shape
  assert.equal(seen[0].model, "claude-sonnet-5-6");
  assert.deepEqual(seen[0].tools[0], { type: "computer_toolset_20260801" });
  assert.equal(seen[0].output_config.effort, "medium");
  assert.equal(seen[0].messages[0].content[1].type, "image");
  assert.ok(r.cost > 0);
});

test("failure stops the rest of the batch", async () => {
  const seen = [], calls = [];
  const client = fakeClient([
    { stop_reason: "tool_use", usage, content: [
      { type: "tool_use", id: "a", name: "boom", toolset_name: "computer", input: {} },
      { type: "tool_use", id: "b", name: "left_click", toolset_name: "computer", input: {} },
    ] },
    { stop_reason: "end_turn", usage, content: [{ type: "text", text: "Done" }] },
  ], seen);
  const a = new Agent({ client, computer: fakeComputer(calls), askUser: async () => "" });
  await a.run("x");
  const res = seen[1].messages[2].content;
  assert.equal(res[0].is_error, true);
  assert.match(res[1].content, /Not executed/);
  assert.equal(calls.length, 1);
});

test("ask_user goes to the user", async () => {
  const seen = [];
  const client = fakeClient([
    { stop_reason: "tool_use", usage, content: [{ type: "tool_use", id: "q", name: "ask_user", input: { question: "Send it?" } }] },
    { stop_reason: "end_turn", usage, content: [{ type: "text", text: "Sent." }] },
  ], seen);
  let asked;
  const a = new Agent({ client, computer: fakeComputer([]), askUser: async (q) => { asked = q; return "Yes"; } });
  await a.run("send email");
  assert.equal(asked, "Send it?");
  assert.equal(seen[1].messages[2].content[0].content[0].text, "Yes");
  assert.equal(seen[1].messages[2].content[0].toolset_name, undefined);
});

test("drops fallbacks if the API rejects them", async () => {
  const seen = [];
  const err = Object.assign(new Error("fallbacks: not supported"), { status: 400 });
  const client = fakeClient([err, { stop_reason: "end_turn", usage, content: [{ type: "text", text: "hi" }] }], seen);
  const a = new Agent({ client, computer: fakeComputer([]), askUser: async () => "" });
  const r = await a.run("hi", { model: "claude-sonnet-5-6" });
  assert.equal(r.text, "hi");
  assert.equal(seen[0].fallbacks, "default");
  assert.equal(seen[1].fallbacks, undefined);
});

test("cost math", () => {
  assert.equal(costOf({ input_tokens: 1e6, output_tokens: 1e6 }, "claude-opus-5-5"), 24);
});

test("starts fresh when the chat is big or idle", () => {
  const a = new Agent({ client: null, computer: fakeComputer([]), askUser: async () => "" });
  assert.equal(a.shouldStartFresh(), false);
  a.messages.push({ role: "user", content: [] });
  a.lastUsedAt = Date.now();
  a.contextTokens = 1000;
  assert.equal(a.shouldStartFresh(), false);
  a.contextTokens = 70000;
  assert.equal(a.shouldStartFresh(), true);
  a.contextTokens = 1000;
  a.lastUsedAt = Date.now() - 6 * 60 * 1000;
  assert.equal(a.shouldStartFresh(), true);
});

test("no fallbacks param for Haiku", async () => {
  const seen = [];
  const client = fakeClient([{ stop_reason: "end_turn", usage, content: [{ type: "text", text: "hi" }] }], seen);
  const a = new Agent({ client, computer: fakeComputer([]), askUser: async () => "" });
  await a.run("hi", { model: "claude-haiku-5-5" });
  assert.equal(seen[0].fallbacks, undefined);
  assert.equal(seen[0].betas, undefined);
});

test("instructions added while working are picked up", async () => {
  const seen = [];
  let a;
  const client = fakeClient([
    { stop_reason: "tool_use", usage, content: [{ type: "tool_use", id: "s1", name: "screenshot", toolset_name: "computer", input: {} }] },
    { stop_reason: "end_turn", usage, content: [{ type: "text", text: "Opened ChatGPT." }] },
    { stop_reason: "end_turn", usage, content: [{ type: "text", text: "Asked for the essay." }] },
  ], seen);
  const comp = fakeComputer([]);
  const origRun = comp.run;
  comp.run = async (n, i) => { a.addInstruction("ask it to write an essay"); return origRun(n, i); };
  a = new Agent({ client, computer: comp, askUser: async () => "" });
  const r = await a.run("go to chatgpt");
  assert.equal(r.text, "Opened ChatGPT.");
  const second = seen[1].messages.at(-1).content;
  assert.ok(second.some((b) => b.type === "text" && /essay/.test(b.text)));
});

test("auto mode: Haiku for quick jobs, Sonnet for writing, upgrades when stuck", async () => {
  assert.equal(Agent.pickStart("open youtube and play lofi"), "claude-haiku-5-5");
  assert.equal(Agent.pickStart("write an email to my teacher"), "claude-sonnet-5-6");
  const seen = [];
  const boom = { type: "tool_use", toolset_name: "computer", name: "boom", input: {} };
  const client = fakeClient([
    { stop_reason: "tool_use", usage, content: [{ ...boom, id: "e1" }] },
    { stop_reason: "tool_use", usage, content: [{ ...boom, id: "e2" }] },
    { stop_reason: "tool_use", usage, content: [{ ...boom, id: "e3" }] },
    ...[1, 2, 3].map((i) => ({ stop_reason: "tool_use", usage, content: [{ type: "tool_use", id: `s${i}`, name: "screenshot", toolset_name: "computer", input: {} }] })),
    { stop_reason: "end_turn", usage, content: [{ type: "text", text: "done" }] },
  ], seen);
  const a = new Agent({ client, computer: fakeComputer([]), askUser: async () => "" });
  await a.run("click the thing", { model: "auto" });
  assert.equal(seen[0].model, "claude-haiku-5-5");
  assert.equal(seen[0].fallbacks, undefined);
  assert.equal(seen[2].model, "claude-haiku-5-5"); // 3 errors in a row before Sonnet helps
  assert.equal(seen[3].model, "claude-sonnet-5-6");
  assert.equal(seen[5].model, "claude-sonnet-5-6"); // Sonnet for 3 steps…
  assert.equal(seen[6].model, "claude-haiku-5-5"); // …then back to Haiku
});

test("actions start while the reply is still streaming", async () => {
  const order = [];
  const seen = [];
  const client = { beta: { messages: { stream: (params) => {
    seen.push(params);
    const n = seen.length;
    const handlers = [];
    return {
      on: (ev, fn) => { if (ev === "contentBlock") handlers.push(fn); },
      finalMessage: async () => {
        if (n === 1) {
          const tu = { type: "tool_use", id: "k1", name: "key", toolset_name: "computer", input: { text: "super" } };
          handlers.forEach((h) => h(tu));
          await new Promise((r) => setTimeout(r, 20));
          order.push("stream finished");
          return { stop_reason: "tool_use", usage, content: [tu] };
        }
        return { stop_reason: "end_turn", usage, content: [{ type: "text", text: "ok" }] };
      },
    };
  } } } };
  const comp = fakeComputer([]);
  comp.run = async (name) => { order.push(`ran ${name}`); return [{ type: "text", text: "OK" }]; };
  const a = new Agent({ client, computer: comp, askUser: async () => "" });
  await a.run("press windows key");
  assert.deepEqual(order, ["ran key", "stream finished"]);
});

test("overheard chatter: Claude calls not_for_me and nothing happens", async () => {
  const seen = [], calls = [];
  const client = fakeClient([{ stop_reason: "tool_use", usage, content: [{ type: "tool_use", id: "n1", name: "not_for_me", input: {} }] }], seen);
  const a = new Agent({ client, computer: fakeComputer(calls), askUser: async () => "" });
  const r = await a.run("mom I'm eating soon");
  assert.equal(r.ignored, true);
  assert.equal(calls.length, 0);
  assert.equal(a.messages.at(-1).content[0].tool_use_id, "n1");
});

test("web search pauses are continued, and the time is included", async () => {
  const seen = [];
  const client = fakeClient([
    { stop_reason: "pause_turn", usage, content: [{ type: "server_tool_use", id: "s1", name: "web_search", input: { query: "weather" } }] },
    { stop_reason: "end_turn", usage, content: [{ type: "text", text: "It's sunny." }] },
  ], seen);
  const a = new Agent({ client, computer: fakeComputer([]), askUser: async () => "" });
  const r = await a.run("what's the weather");
  assert.equal(r.text, "It's sunny.");
  assert.equal(seen.length, 2);
  assert.match(seen[0].messages[0].content[0].text, /Now: /);
  assert.ok(seen[0].tools.some((t) => t.type === "web_search_20260318"));
});

test("sanitizeServerTools drops web/code steps that have no result", async () => {
  const { sanitizeServerTools } = await import("../src/agent.js");
  const msgs = [
    { role: "user", content: [{ type: "text", text: "hi" }] },
    { role: "assistant", content: [
      { type: "text", text: "looking" },
      { type: "server_tool_use", id: "a", name: "web_fetch", input: {} },
      { type: "web_fetch_tool_result", tool_use_id: "a", content: {} },
      { type: "server_tool_use", id: "b", name: "code_execution", input: {} },
      { type: "tool_use", id: "c", name: "computer", input: {} },
    ] },
  ];
  sanitizeServerTools(msgs);
  const ids = msgs[1].content.map((b) => b.id || b.tool_use_id || b.type);
  assert.deepEqual(ids, ["text", "a", "a", "c"]);
});

test("pickStart looks only at the user's words, not the app's notes", async () => {
  const { Agent, FAST_MODEL, SMART_MODEL } = await import("../src/agent.js");
  assert.equal(Agent.pickStart("Open my Gmail\n\n(Heard by the always-on microphone. ... write it down, translate it ...)"), FAST_MODEL);
  assert.equal(Agent.pickStart("Write an email to my dad saying hi"), SMART_MODEL);
});

test("open_app: the same address only once per task", async () => {
  const { Agent } = await import("../src/agent.js");
  let opens = 0;
  const a = new Agent({ client: null, computer: {}, openApp: async () => { opens++; return "Opened"; } });
  a.opened = new Map();
  const tu = (id) => ({ id, name: "open_app", input: { name: "https://www.aman.com/hotels/aman-new-york" } });
  await a.runTool(tu("1"), { failed: false });
  const second = await a.runTool(tu("2"), { failed: false });
  assert.equal(opens, 1);
  assert.match(second.content[0].text, /NOT opened again/);
});

test("open_app: booking/comparison sites only when the user names them", async () => {
  const { Agent } = await import("../src/agent.js");
  let opens = 0;
  const a = new Agent({ client: null, computer: {}, openApp: async () => { opens++; return "Opened"; } });
  a.opened = new Map(); a.request = "book a 5 star hotel in Italy";
  const r = await a.runTool({ id: "1", name: "open_app", input: { name: "https://www.booking.com/searchresults.html?ss=italy" } }, { failed: false });
  assert.equal(opens, 0);
  assert.match(r.content[0].text, /isn't allowed/);
  a.request = "find it on booking.com";
  await a.runTool({ id: "2", name: "open_app", input: { name: "https://www.booking.com/searchresults.html?ss=italy" } }, { failed: false });
  assert.equal(opens, 1);
});
