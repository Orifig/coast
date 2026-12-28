import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { SoundTriggers } from "../src/voice/sounds.js";

const D = "/tmp/claude-1001/s/565955535130/scratchpad/at/sherpa-onnx-ced-mini-audio-tagging-2024-04-19";
const have = fs.existsSync(`${D}/model.int8.onnx`);

test("sound names resolve", { skip: !have }, () => {
  const st = new SoundTriggers({ model: `${D}/model.int8.onnx`, labels: `${D}/class_labels_indices.csv` });
  assert.deepEqual(st.resolve("double clap"), { label: "Clapping", count: 2 });
  assert.deepEqual(st.resolve("snap"), { label: "Finger snapping", count: 1 });
  assert.deepEqual(st.resolve("whistle"), { label: "Whistling", count: 1 });
  assert.equal(st.resolve("xyzzy"), null);
});

test("hears a finger snap and fires its action; speech does not", { skip: !have }, () => {
  const sherpa = createRequire(import.meta.url)("sherpa-onnx-node");
  const fired = [];
  const st = new SoundTriggers({ model: `${D}/model.int8.onnx`, labels: `${D}/class_labels_indices.csv`, onTrigger: (a) => fired.push(a.label) });
  st.setActions([{ ...st.resolve("snap"), keys: "space" }]);
  const speechDir = "/tmp/claude-1001/s/565955535130/scratchpad/spikecode/wavs";
  if (fs.existsSync(speechDir)) for (const f of fs.readdirSync(speechDir).slice(0, 8)) st.feed(sherpa.readWave(`${speechDir}/${f}`).samples);
  assert.equal(fired.length, 0, "speech should not trigger");
  st.lastFire = 0;
  st.feed(sherpa.readWave(`${D}/test_wavs/5.wav`).samples);
  assert.ok(fired.includes("Finger snapping"));
});
