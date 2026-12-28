import test from "node:test";
import assert from "node:assert/strict";
import { mergeInstallSettings, packKeys, takeKeys, storeKeys, HANDOFF_ENV } from "../src/install.js";

// Like Windows' encryption: each copy can only read what it encrypted itself.
const vault = (id) => ({
  encrypt: (t) => `${id}:${t}`,
  decrypt: (e) => (e?.startsWith(`${id}:`) ? e.slice(id.length + 1) : ""),
});

test("installing from a stick without keys keeps this PC's keys and preferences", () => {
  const pc = { stt: "elevenlabs", vercelKeyEnc: "pc:a", sqwishKeyEnc: "pc:e", soundActions: [1] };
  const usb = { stt: "local", speak: false, sqwishKeyEnc: "usb:g", pinCheck: "x", usbSalt: "y" };
  const s = mergeInstallSettings(pc, usb);
  assert.deepEqual(s, { ...pc, speak: false });
  const env = { [HANDOFF_ENV]: packKeys(usb, vault("usb")) };
  assert.equal(storeKeys(takeKeys(env), s, vault("pc")), true);
  assert.equal(env[HANDOFF_ENV], undefined);
  assert.equal(vault("pc").decrypt(s.sqwishKeyEnc), "g");
  assert.equal(vault("pc").decrypt(s.vercelKeyEnc), "a");
});

test("installing on a new PC brings the stick's settings and keys", () => {
  const usb = { stt: "elevenlabs", vercelKeyEnc: "usb:a" };
  const s = mergeInstallSettings(null, usb);
  assert.deepEqual(s, { stt: "elevenlabs" });
  storeKeys(takeKeys({ [HANDOFF_ENV]: packKeys(usb, vault("usb")) }), s, vault("pc"));
  assert.equal(vault("pc").decrypt(s.vercelKeyEnc), "a");
  assert.deepEqual(takeKeys({}), {});
  assert.deepEqual(takeKeys({ [HANDOFF_ENV]: "broken" }), {});
});

test("copy to USB: both keys re-encrypted with the PIN, readable only with it", async () => {
  const { usbSettings } = await import("../src/install.js");
  const { Vault } = await import("../src/vault.js");
  const plain = { vercelKeyEnc: "vck_x", sqwishKeyEnc: "onehot_sk_z" };
  const s = usbSettings({ model: "auto", vercelKeyEnc: "PC-ONLY", micDevice: "abc" }, plain, "1234", (st) => new Vault({ portable: true, settings: st }));
  assert.equal(s.model, "auto");
  assert.equal(s.micDevice, undefined);
  assert.ok(s.sqwishKeyEnc.startsWith("usb:"));
  const onUsb = new Vault({ portable: true, settings: s });
  assert.ok(onUsb.needsPin);
  assert.equal(onUsb.unlock("0000"), false);
  assert.equal(onUsb.unlock("1234"), true);
  for (const [k, v] of Object.entries(plain)) assert.equal(onUsb.decrypt(s[k]), v);
});
