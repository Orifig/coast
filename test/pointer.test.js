import test from "node:test";
import assert from "node:assert/strict";
import { isPointerQuestion, describeElement, explainPointer } from "../src/pointer.js";

test("pointer questions are recognised", () => {
  for (const t of ["What does this mean?", "what's this button?", "What is this", "Hey Claude, what does this do?", "what does that say",
    "Okay, what's this icon for?", "explain this", "What am I pointing at?", "what is under my mouse", "Can you tell me what this means?", "what’s that"]) {
    assert.ok(isPointerQuestion(t), t);
  }
});

test("other questions and commands are not pointer questions", () => {
  for (const t of ["what is the weather today", "what does this video say about the election in Brazil and why", "open this", "what's this song called on Spotify right now please",
    "What is Bitcoin?", "explain quantum physics", "this is what it means", "find me a hotel"]) {
    assert.ok(!isPointerQuestion(t), t);
  }
});

test("element description never invents details", () => {
  assert.match(describeElement(null), /no information/);
  const d = describeElement({ type: "Button", name: "Sync", help: "Sync your files now", parent: "Toolbar", app: "OneDrive" });
  assert.match(d, /label: "Sync"/); assert.match(d, /help text: "Sync your files now"/); assert.match(d, /app: OneDrive/);
});

test("explainPointer: pointer position + element + crop go to the model, answer comes back", async () => {
  let sent = null;
  const r = await explainPointer("what does this mean?", {
    cursor: async () => ({ x: 900, y: 500 }),
    uiAt: async (x, y) => { assert.deepEqual([x, y], [900, 500]); return { type: "Button", name: "VPN", help: "Turn the VPN on or off" }; },
    crop: async () => ({ data: "PNG", px: 260, py: 170, w: 520, h: 340 }),
    ask: async (p) => { sent = p; return { content: [{ type: "text", text: "It turns your VPN on or off." }], usage: { input_tokens: 900, output_tokens: 20 } }; },
  });
  assert.equal(r.text, "It turns your VPN on or off.");
  assert.equal(sent.model, "claude-haiku-5-5");
  assert.equal(sent.messages[0].content[0].type, "image");
  assert.match(sent.messages[0].content[1].text, /\(260, 170\)/);
  assert.match(sent.messages[0].content[1].text, /help text: "Turn the VPN on or off"/);
});

test("explainPointer still answers when the app shares nothing (slow or no element)", async () => {
  const r = await explainPointer("what's this", {
    cursor: async () => ({ x: 1, y: 1 }),
    uiAt: () => new Promise(() => {}), // never answers
    crop: async () => ({ data: "PNG", px: 1, py: 1, w: 520, h: 340 }),
    ask: async (p) => ({ content: [{ type: "text", text: p.messages[0].content[1].text.includes("no information") ? "A logo." : "?" }] }),
  }, { timeoutMs: 20 });
  assert.equal(r.text, "A logo.");
});
