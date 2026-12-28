import test from "node:test";
import assert from "node:assert/strict";
import { alignWords, wordErrors, learnCorrections, applyCorrections, suggestSensitivity, trainingSentences } from "../src/voice/profile.js";

test("alignment and errors", () => {
  assert.equal(wordErrors("Open Spotify and play my liked songs.", "open spotify and play my liked songs"), 0);
  assert.equal(wordErrors("Never mind, open Vivaldi instead.", "Never mind open validi instead"), 1);
  assert.equal(alignWords("a b c", "a c").filter((p) => !p.hyp).length, 1);
});

test("learns personal fixes, skips small everyday words and numbers", () => {
  const fixes = learnCorrections([
    { ref: "Never mind, open Vivaldi instead.", hyp: "Never mind, open validi instead." },
    { ref: "Search YouTube for pasta carbonara.", hyp: "Search you tube for pasta garbonara." },
    { ref: "Write an email to my dad saying I'll be home at seven.", hyp: "Write an email to my dad saying I'll be home at 7." },
    { ref: "Turn it up.", hyp: "Turn at up." },
  ]);
  assert.equal(fixes.validi, "Vivaldi");
  assert.equal(fixes["you tube"], "YouTube");
  assert.equal(fixes.garbonara, "carbonara");
  assert.equal(fixes["7"], undefined);
  assert.equal(fixes.at, undefined);
});

test("applies fixes to new sentences", () => {
  const fixes = { validi: "Vivaldi", "you tube": "YouTube" };
  assert.equal(applyCorrections("Open validi, then search you tube.", fixes), "Open Vivaldi, then search YouTube.");
  assert.equal(applyCorrections("Validi please", fixes), "Vivaldi please");
  assert.equal(applyCorrections("nothing here", fixes), "nothing here");
});

test("sensitivity from loudness", () => {
  assert.equal(suggestSensitivity([0.1, 0.12, 0.09], 1.5), 3);   // quiet talker -> max boost
  assert.equal(suggestSensitivity([0.9, 0.85, 0.95], 1.5), 1.25); // loud talker -> less, but never below 1.25 (0.5 chopped sentences)
  assert.equal(suggestSensitivity([], 1.5), 1.5);
});

test("ten sentences, using the person's apps", () => {
  const s = trainingSentences(["Discord", "Obsidian", "Spotify"]);
  assert.equal(s.length, 10);
  assert.ok(s.some((x) => /Discord|Obsidian/.test(x)));
});

test("learned fixes never rewrite everyday words", async () => {
  const { safeFixes } = await import("../src/voice/profile.js");
  assert.deepEqual(safeFixes({ light: "liked", model: "email", return: "1Password", below: "little", articulate: "IDE", "to morrow": "tomorrow", amossyst: "Assist", "anti gravity": "Antigravity" }),
    { "to morrow": "tomorrow", amossyst: "Assist", "anti gravity": "Antigravity" });
});
