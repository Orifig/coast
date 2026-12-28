// The voice engine must at least be constructible with every option (2026-12-28: a line before super() broke all voice).
import { test } from "node:test";
import assert from "node:assert";
import os from "node:os";
import { VoiceEngine } from "../src/voice/engine.js";

test("VoiceEngine constructs with live/lazy options", () => {
  for (const opts of [{}, { live: false, lazyAsr: true }, { live: true, lazyAsr: false, personal: false }]) {
    const e = new VoiceEngine(os.tmpdir(), opts);
    assert.ok(e);
    assert.strictEqual(e.lazyAsr, !!opts.lazyAsr);
  }
});
