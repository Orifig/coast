import test from "node:test";
import assert from "node:assert/strict";
import { Vault } from "../src/vault.js";

test("USB vault: keys work with the PIN, not without", () => {
  const settings = {};
  const v = new Vault({ portable: true, safeStorage: null, settings });
  settings.vercelKeyEnc = v.encrypt("sk-ant-secret");
  assert.equal(v.decrypt(settings.vercelKeyEnc), "sk-ant-secret");
  v.setPin("4321");
  const again = new Vault({ portable: true, safeStorage: null, settings });
  assert.equal(again.needsPin, true);
  assert.equal(again.decrypt(settings.vercelKeyEnc), "");
  assert.equal(again.unlock("0000"), false);
  assert.equal(again.unlock("4321"), true);
  assert.equal(again.decrypt(settings.vercelKeyEnc), "sk-ant-secret");
});

test("verifyPin checks without unlocking anything new", () => {
  const settings = {};
  const v = new Vault({ portable: true, safeStorage: null, settings });
  v.setPin("1234");
  assert.equal(v.verifyPin("1234"), true);
  assert.equal(v.verifyPin("9999"), false);
});
