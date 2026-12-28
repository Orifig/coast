import test from "node:test";
import assert from "node:assert/strict";
import { Router } from "../src/router.js";

test("router returns the top route, and null (old way) when Sqwish fails", async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ decisions: { q: { top: "web", p_top: 0.91 } }, charge: { amount_usd: "0.000003" } }) });
    const r = new Router("onehot_sk_test");
    const out = await r.route("search youtube for lofi");
    assert.equal(out.route, "web");
    assert.ok(r.cost > 0);
    globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => "down" });
    assert.equal(await r.route("open spotify"), null);
    assert.equal(await new Router("").route("x"), null);
  } finally { globalThis.fetch = realFetch; }
});

test("quickAction: shortcuts, confident clicks, and Claude when unsure", async () => {
  const { quickAction } = await import("../src/router.js");
  const ui = [{ name: "Send", type: "Button", x: 10, y: 20 }, { name: "Attach", type: "Button", x: 30, y: 20 }];
  const io = () => { const o = { did: null, findUi: async () => ui, key: async (k) => { o.did = `key ${k}`; }, click: async (x, y) => { o.did = `click ${x},${y}`; } }; return o; };
  const fake = (answers) => ({ i: 0, async decide() { return answers[this.i++]; } });
  let o = io(); await quickAction(fake([{ top: "back", p: 0.9, ms: 1 }]), "go back", o); assert.equal(o.did, "key alt+Left");
  o = io(); await quickAction(fake([{ top: "click_named", p: 0.9, ms: 1 }, { top: "c0", p: 0.9, ms: 1 }]), "click send", o); assert.equal(o.did, "click 10,20");
  o = io(); assert.equal(await quickAction(fake([{ top: "click_named", p: 0.9, ms: 1 }, { top: "c1", p: 0.5, ms: 1 }]), "click it", o), null); assert.equal(o.did, null);
  o = io(); assert.equal(await quickAction(fake([{ top: "other", p: 0.8, ms: 1 }]), "write a comment", o), null);
});
