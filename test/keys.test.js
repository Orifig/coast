import test from "node:test";
import assert from "node:assert/strict";
import { comboToVks, keyToVk } from "../src/keys.js";
import { fitSize } from "../src/computer.js";

test("key combos", () => {
  assert.deepEqual(comboToVks("ctrl+s"), [0x11, 0x53]);
  assert.deepEqual(comboToVks("alt+Tab"), [0x12, 0x09]);
  assert.deepEqual(comboToVks("Return"), [0x0d]);
  assert.deepEqual(comboToVks("super"), [0x5b]);
  assert.deepEqual(comboToVks("ctrl+shift+Escape"), [0x11, 0x10, 0x1b]);
  assert.deepEqual(comboToVks("ctrl++"), [0x11, 0xbb]);
  assert.deepEqual(comboToVks("F5"), [0x74]);
  assert.deepEqual(comboToVks("Page_Down"), [0x22]);
  assert.equal(keyToVk("5"), 0x35);
  assert.throws(() => keyToVk("nonsense_key"));
});

test("screen fit", () => {
  assert.deepEqual(fitSize(1920, 1080), { scale: 1120 / 1920, outW: 1120, outH: 630 });
  assert.deepEqual(fitSize(2560, 1600), { scale: 0.4375, outW: 1120, outH: 700 });
  assert.equal(fitSize(1024, 640).scale, 1);
});
