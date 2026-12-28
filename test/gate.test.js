import test from "node:test";
import assert from "node:assert/strict";
import { decide, stripWakeWord, isFiller } from "../src/voice/gate.js";

const gateSays = (yes) => ({ ask: async () => yes });
const haikuSays = (answer) => ({ messages: { create: async () => ({ content: [{ type: "text", text: answer }], usage: { input_tokens: 300, output_tokens: 1 } }) } });

test("wake word", () => {
  assert.equal(stripWakeWord("Claude, open Spotify."), "open Spotify.");
  assert.equal(stripWakeWord("Hey Cloud open chrome"), "open chrome");
  assert.equal(stripWakeWord("cloud storage is full"), null);
  assert.equal(stripWakeWord("I talked to Claude yesterday"), null);
});

test("fillers are ignored", () => {
  assert.ok(isFiller("Uh-huh."));
  assert.ok(isFiller("Okay."));
  assert.ok(!isFiller("Open Spotify."));
});

test("pipeline", async () => {
  // instant commands skip both checks
  let d = await decide("Next song.", { localGate: gateSays(false), client: haikuSays("no") });
  assert.equal(d.accept, true); assert.equal(d.via, "instant");
  // local model says no -> dropped, Haiku never asked
  let asked = false;
  d = await decide("I'm so tired today.", { localGate: gateSays(false), client: { messages: { create: async () => { asked = true; } } } });
  assert.equal(d.accept, false); assert.equal(asked, false);
  // local yes, haiku no -> dropped
  d = await decide("Close the deal on Friday.", { localGate: gateSays(true), client: haikuSays("no") });
  assert.equal(d.accept, false); assert.equal(d.via, "haiku"); assert.ok(d.cost > 0 && d.cost < 0.001);
  // local yes, haiku yes -> accepted
  d = await decide("Write an email to my teacher.", { localGate: gateSays(true), client: haikuSays("yes") });
  assert.equal(d.accept, true);
  // wake word bypasses everything
  d = await decide("Claude, I'm tired, play something calm.", { localGate: gateSays(false), client: haikuSays("no") });
  assert.equal(d.accept, true); assert.equal(d.text, "I'm tired, play something calm.");
});

test("commands the local model misses get a second opinion", async () => {
  const d = await decide("Search for cheap flights to Rome", { localGate: gateSays(false), client: haikuSays("yes") });
  assert.equal(d.accept, true); assert.equal(d.via, "haiku");
  const chat = await decide("I like pizza a lot", { localGate: gateSays(false), client: haikuSays("yes") });
  assert.equal(chat.accept, false);
  assert.equal(stripWakeWord("Hey clon, open Spotify"), "open Spotify");
});
