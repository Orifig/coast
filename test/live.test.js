import test from "node:test";
import assert from "node:assert/strict";
import { LiveView } from "../src/computer.js";

test("live view keeps ~5 s in memory and serves fresh frames", async () => {
  let n = 0;
  const comp = { screen: { width: 1920, height: 1080 }, fit: { outW: 1120, outH: 630 }, init: async () => {} };
  const lv = new LiveView(comp, "x.ps1");
  lv.host = { send: async () => `frame${++n}` };
  lv.keepMs = 600;
  lv.setFps(5);
  lv.start();
  const f = await lv.nextAfter(Date.now(), 2000);
  assert.ok(f && f.data.startsWith("frame"));
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(lv.frames.length <= 4, `kept ${lv.frames.length}`); // old frames dropped
  assert.ok(lv.latest());
  lv.stop();
  assert.equal(lv.frames.length, 0);
});

test("live view: 15 s memory, history = moments the screen changed, look back in time", async () => {
  const { LiveView } = await import("../src/computer.js");
  const lv = Object.create(LiveView.prototype);
  const now = Date.now();
  // picture A from -14 s, B from -9 s, C from -4 s (current), each kept as one frame while unchanged
  lv.frames = [
    { since: now - 14000, t0: now - 9200, t: now - 9100, data: "A" },
    { since: now - 9000, t0: now - 4200, t: now - 4100, data: "B" },
    { since: now - 4000, t0: now - 200, t: now - 100, data: "C" },
  ];
  assert.deepEqual(lv.history().map((f) => f.data), ["A", "B"]); // C is "now", sent separately
  assert.equal(lv.at(12).data, "A");
  assert.equal(lv.at(6).data, "B");
  assert.equal(lv.at(1).data, "C");
});
