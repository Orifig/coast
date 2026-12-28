import test from "node:test";
import assert from "node:assert/strict";
import { RealtimeStt } from "../src/voice/realtime.js";

test("realtime: audio is queued until open, commit resolves with the final text", async () => {
  const rt = new RealtimeStt("key");
  const sent = [];
  rt.open = async () => {}; // no network in tests
  rt.ws = { readyState: 1, send: (m) => sent.push(JSON.parse(m)), close() {} };
  rt.begin(new Float32Array(1600));
  rt.push(new Float32Array(1600).fill(0.1));
  const p = rt.commit();
  assert.equal(sent.at(-1).commit, true);
  assert.equal(sent[0].message_type, "input_audio_chunk");
  rt.onMessage(JSON.stringify({ message_type: "partial_transcript", text: "open spo" }));
  rt.onMessage(JSON.stringify({ message_type: "committed_transcript", text: " Open Spotify. " }));
  assert.equal(await p, "Open Spotify.");
  rt.close();
});
