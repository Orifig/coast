// Sandbox browser (Ori 2026-12-27): the agent's own hidden browser inside the app.
// It does the web research by itself (reads page text + links, no screenshots, fast and cheap), fills in dates/guests,
// and only the FINAL direct link opens in the user's real browser. Separate from the user's browser: own in-memory
// cookies, no logins, no passwords, never pays.
import { FAST_MODEL } from "./agent.js";

export const SANDBOX_MODEL = FAST_MODEL; // Haiku: text-only steps ~0.6-1.2 s
const PRICE = { input: 0.1, output: 0.5 }; // $ per million tokens (Haiku 5.5)
const MAX_STEPS = 14;
const MAX_MS = 25000; // the user is waiting: after this the best page so far opens

// Buttons the sandbox must never press (payment / final confirmation happens only in the user's browser, by the user).
const FINAL_BUTTON = /\b(pay|payment|purchase|place (?:the )?order|checkout|check out|confirm (?:and|&) (?:pay|book)|complete (?:the )?(?:booking|reservation|purchase|order)|submit (?:booking|order|payment)|sign in|log ?in|create account|register)\b/i;
// Fields it must never type into.
const SECRET_FIELD = /password|card|cc-|cvv|cvc|csc|iban|expir|security.?code|ssn|passport/i;

const SNAPSHOT_JS = String.raw`(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0"; };
  const clean = (t, n = 80) => String(t || "").replace(/\s+/g, " ").trim().slice(0, n);
  let next = (window.__sbxNext ||= 1);
  const out = [];
  const els = document.querySelectorAll('a[href], button, input, select, textarea, [role=button], [role=link], [role=tab], [role=option], [role=gridcell], [role=menuitem], [role=checkbox], [role=combobox], [onclick], td[data-date], [data-date]');
  for (const el of els) {
    if (out.length >= 160) break;
    if (!vis(el)) continue;
    if (el.closest('[aria-hidden=true]') && !el.matches('input,select')) continue;
    if (!el.dataset.sbx) el.dataset.sbx = String(next++);
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'hidden') continue;
    let label = clean(el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || el.getAttribute('alt') || el.querySelector?.('img')?.alt || el.getAttribute('placeholder') || el.getAttribute('name') || el.value);
    if (!label && el.id) { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) label = clean(l.innerText); }
    if (!label && tag !== 'input' && tag !== 'select') continue;
    const e = { id: Number(el.dataset.sbx), kind: tag === 'a' ? 'link' : tag === 'input' ? 'input:' + (type || 'text') : tag === 'select' ? 'select' : tag === 'textarea' ? 'textbox' : (el.getAttribute('role') || 'button'), label };
    if (tag === 'a') { try { const u = new URL(el.href, location.href); e.href = (u.origin === location.origin ? u.pathname + u.search : u.href).slice(0, 140); } catch {} }
    if (tag === 'input' || tag === 'textarea') { e.value = clean(el.value, 40); if (el.placeholder) e.placeholder = clean(el.placeholder, 40); }
    if (tag === 'select') { e.value = clean(el.selectedOptions?.[0]?.text, 40); e.options = [...el.options].slice(0, 15).map((o) => clean(o.text, 30)); }
    if (el.getAttribute('aria-disabled') === 'true' || el.disabled) e.disabled = true;
    if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-pressed') === 'true' || el.checked) e.selected = true;
    if (el.dataset.date) e.date = el.dataset.date;
    out.push(e);
  }
  window.__sbxNext = next;
  const text = clean(document.body?.innerText, 3500);
  const secret = [...document.querySelectorAll('input')].some((i) => vis(i) && (i.type === 'password' || /cc-|card|cvv|cvc/i.test((i.autocomplete || '') + ' ' + (i.name || '') + ' ' + (i.id || ''))));
  return { url: location.href, title: document.title, text, elements: out, secret };
})()`;

const ACT_JS = (id, what, arg) => String.raw`(() => {
  const el = document.querySelector('[data-sbx="${Number(id)}"]');
  if (!el) return { error: "No element " + ${Number(id)} + " on this page any more. Look at the newest page." };
  el.scrollIntoView({ block: "center", inline: "center" });
  const what = ${JSON.stringify(what)}, arg = ${JSON.stringify(arg ?? "")};
  const r = el.getBoundingClientRect();
  const info = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label: (el.getAttribute('aria-label') || el.innerText || el.value || el.name || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    field: [el.type, el.name, el.id, el.autocomplete, el.getAttribute('aria-label'), el.placeholder].join(' ') };
  const at = document.elementFromPoint(info.x, info.y);
  info.reachable = !!at && (at === el || el.contains(at) || at.contains(el));
  if (what === "select") {
    const want = arg.toLowerCase();
    const o = [...el.options].find((o) => o.text.trim().toLowerCase() === want) || [...el.options].find((o) => o.text.toLowerCase().includes(want) || o.value.toLowerCase() === want);
    if (!o) return { error: "No option like '" + arg + "'. Options: " + [...el.options].map((o) => o.text.trim()).slice(0, 20).join(", ") };
    el.value = o.value; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ...info, done: "selected " + o.text.trim() };
  }
  if (what === "setvalue") { // date / number inputs
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
    set ? set.call(el, arg) : (el.value = arg);
    el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ...info, done: "set" };
  }
  if (what === "focus") { el.focus(); try { el.select?.(); } catch {} return { ...info, type: el.type }; }
  if (what === "jsclick") { el.click(); return { ...info, done: "clicked" }; }
  return info;
})()`;

const SYSTEM = (today) => `You are the research part of a computer assistant. You work in your OWN hidden web browser (not the user's). Today is ${today.toDateString()}.
Goal: get to the page that best answers the user's request, with their details (dates, guests, city, size…) already filled in or chosen, so the app can open THAT page in the user's real browser. Be fast: few steps, no wandering.
Each turn you get the page: its address, text and numbered elements [id]. Use the tools. Rules:
- Stay on the official site you were given unless it is clearly wrong. Never Google, Booking.com, Expedia or comparison sites unless the user named them.
- Dates without a year = the next upcoming ones. If the user gave no dates/guests, don't invent them: just reach the right page and finish.
- Close cookie / newsletter pop-ups when they block the page (accept or close).
- Prefer pages whose ADDRESS contains the choices (e.g. ...?checkIn=2027-03-03&checkOut=2027-03-06&adults=2). Search/check-availability buttons often lead there.
- NEVER log in, create accounts, type personal details, card or payment info, or press pay / purchase / complete booking. Stop BEFORE that: finish on the room / rates / product page.
- Finish with done() as soon as the page shows what the user wants (e.g. room list with prices for their dates, or the product page). If you can't get further in 2 tries, call done() with the best page so far.
- If the site doesn't work at all (error, blocked, empty), call give_up().`;

const TOOLS = [
  { name: "click", description: "Click an element by its [id].", input_schema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] } },
  { name: "type", description: "Type text into an input by [id] (replaces what's there). enter=true presses Enter after (e.g. to search). For date inputs use the format the field shows (input:date = YYYY-MM-DD).", input_schema: { type: "object", properties: { id: { type: "integer" }, text: { type: "string" }, enter: { type: "boolean" } }, required: ["id", "text"] } },
  { name: "select", description: "Choose an option of a select element by [id].", input_schema: { type: "object", properties: { id: { type: "integer" }, option: { type: "string" } }, required: ["id", "option"] } },
  { name: "go", description: "Open an address in your browser (only on the official site, or one the user named).", input_schema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } },
  { name: "find", description: "Search the whole page text for a word or phrase (the page text you see is cut short). Returns matching lines and elements.", input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
  { name: "done", description: "Finish: the current page (or the given address) is what the user should see. summary = one short sentence of what it shows (e.g. 'Deluxe rooms 3-6 Mar, from €890/night').", input_schema: { type: "object", properties: { summary: { type: "string" }, url: { type: "string", description: "Only if a different address than the current page is better." }, filled: { type: "string", description: "What still has to be chosen on that page in the user's browser, if anything (e.g. 'dates are not kept in the address: pick 3-6 March')." } }, required: ["summary"] } },
  { name: "give_up", description: "The site doesn't work for this.", input_schema: { type: "object", properties: { reason: { type: "string" } }, required: ["reason"] } },
];

function pageText(s, note = "") {
  const els = s.elements.map((e) => {
    let t = `[${e.id}] ${e.kind} "${e.label}"`;
    if (e.href) t += ` -> ${e.href}`;
    if (e.value) t += ` value="${e.value}"`;
    if (e.placeholder && e.placeholder !== e.label) t += ` placeholder="${e.placeholder}"`;
    if (e.options) t += ` options: ${e.options.join(" | ")}`;
    if (e.date) t += ` date=${e.date}`;
    if (e.disabled) t += " (disabled)";
    if (e.selected) t += " (selected)";
    return t;
  }).join("\n");
  return `${note ? note + "\n" : ""}PAGE: ${s.title}\nADDRESS: ${s.url}\nTEXT: ${s.text}\nELEMENTS:\n${els}${s.secret ? "\n(This page asks for a password or card details: don't fill anything in. Finish with done() now.)" : ""}`;
}

/**
 * A page driver: Electron hidden BrowserWindow (createElectronDriver) or a test driver with the same shape.
 * { load(url), eval(js), click(x, y), insertText(t), key(name), url(), close() }
 */
export async function createElectronDriver({ BrowserWindow, session }) {
  const ses = session.fromPartition("sandbox"); // no "persist:" = in memory only, nothing kept, nothing shared with the user
  if (!ses.__sbxSetup) {
    ses.__sbxSetup = true;
    ses.setUserAgent(ses.getUserAgent().replace(/\s*(?:Electron|claude-agent)\/\S+/gi, ""));
    // Faster: no pictures, video or fonts (the page text and links are what we read).
    ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: ["image", "media", "font"].includes(d.resourceType) }));
    ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
  }
  const w = new BrowserWindow({
    show: false, width: 1280, height: 900,
    webPreferences: { session: ses, backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false, images: false, autoplayPolicy: "user-gesture-required" },
  });
  w.webContents.setAudioMuted(true);
  const wc = w.webContents;
  wc.setWindowOpenHandler(({ url }) => { wc.loadURL(url).catch(() => {}); return { action: "deny" }; }); // new tabs open in the same window
  wc.on("will-prevent-unload", (e) => e.preventDefault());
  const settle = (max = 8000) => new Promise((res) => {
    const t0 = Date.now();
    const tick = () => (!wc.isLoading() || Date.now() - t0 > max) ? setTimeout(res, 500) : setTimeout(tick, 100);
    setTimeout(tick, 250);
  });
  return {
    async load(url) { try { await Promise.race([wc.loadURL(url), new Promise((r) => setTimeout(r, 12000))]); } catch (e) { if (!/ERR_ABORTED/.test(e.message)) this.lastError = e.message; } await settle(); },
    eval: (js) => wc.executeJavaScript(js, true),
    async click(x, y) {
      for (const type of ["mouseMove", "mouseDown", "mouseUp"]) wc.sendInputEvent({ type, x, y, button: "left", clickCount: 1 });
      await settle(6000);
    },
    async insertText(t) { await wc.insertText(t); },
    async key(name) { wc.sendInputEvent({ type: "keyDown", keyCode: name }); wc.sendInputEvent({ type: "char", keyCode: name === "Enter" ? "\r" : name }); wc.sendInputEvent({ type: "keyUp", keyCode: name }); await settle(8000); },
    url: () => wc.getURL(),
    settle,
    close() { if (!w.isDestroyed()) w.destroy(); },
  };
}

/**
 * Research in the hidden browser, starting at startUrl. Returns { url, summary, filled, steps, cost, ms } or null.
 * opts: { client, today, signal, onStep(text), log(line) }
 */
export async function research(driver, request, startUrl, { client, today = new Date(), signal, onStep = () => {}, log = () => {}, model = SANDBOX_MODEL } = {}) {
  const t0 = Date.now();
  let cost = 0, steps = 0;
  const say = (t) => { try { onStep(t); } catch {} };
  await driver.load(startUrl);
  let snap = await driver.eval(SNAPSHOT_JS);
  if (!snap.elements.length && (snap.text || "").length < 200) { log(`  sandbox: ${startUrl} didn't load (${driver.lastError || "empty page"})`); return { url: null, reason: "page didn't load", steps: 0, cost: 0, ms: Date.now() - t0 }; }
  log(`  sandbox: opened ${snap.url} (${Date.now() - t0} ms, ${snap.elements.length} elements)`);
  const messages = [{ role: "user", content: `User's request: ${request}\n\n${pageText(snap)}` }];
  let best = snap.url;
  while (steps < MAX_STEPS && Date.now() - t0 < MAX_MS) {
    if (signal?.aborted) return null;
    steps++;
    const ts = Date.now();
    const msg = await client.messages.create({ model, max_tokens: 400, thinking: { type: "disabled" }, system: SYSTEM(today), tools: TOOLS, tool_choice: { type: "any", disable_parallel_tool_use: true }, messages }, { timeout: 15000, signal });
    cost += ((msg.usage?.input_tokens ?? 0) * PRICE.input + (msg.usage?.output_tokens ?? 0) * PRICE.output) / 1e6;
    const use = msg.content.find((b) => b.type === "tool_use");
    if (!use) break;
    const a = use.input ?? {};
    log(`  sandbox step ${steps}: ${use.name} ${JSON.stringify(a).slice(0, 140)} (${Date.now() - ts} ms)`);
    if (use.name === "done") {
      let url = a.url && /^https?:\/\//.test(a.url) ? a.url : driver.url();
      if (!/^https?:\/\//.test(url)) url = best;
      return { url, summary: String(a.summary || ""), filled: String(a.filled || ""), steps, cost, ms: Date.now() - t0 };
    }
    if (use.name === "give_up") { log(`  sandbox gave up: ${a.reason}`); return { url: null, reason: String(a.reason || ""), steps, cost, ms: Date.now() - t0 }; }
    let result = "";
    try {
      result = await act(driver, use.name, a, snap, say);
    } catch (e) { result = `Error: ${e.message}`; }
    let note = result;
    if (use.name !== "find") {
      try { snap = await driver.eval(SNAPSHOT_JS); } catch { await driver.settle?.(4000); snap = await driver.eval(SNAPSHOT_JS); }
      if (/^https?:\/\//.test(snap.url)) best = snap.url;
    }
    // Only the newest page is kept in full (fewer tokens, faster answers).
    for (const m of messages) if (m.role === "user" && Array.isArray(m.content)) for (const c of m.content) if (c.type === "tool_result" && typeof c.content === "string" && c.content.includes("ELEMENTS:")) c.content = c.content.split("\nPAGE:")[0] + "\n(old page, see the newest one)";
    messages.push({ role: "assistant", content: msg.content });
    const extra = msg.content.filter((b) => b.type === "tool_use" && b.id !== use.id).map((b) => ({ type: "tool_result", tool_use_id: b.id, content: "Skipped: one action at a time." }));
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: use.id, content: use.name === "find" ? note : pageText(snap, note) }, ...extra] });
  }
  log(`  sandbox: out of steps/time, using the last page`);
  return { url: best, summary: "", filled: "", steps, cost, ms: Date.now() - t0, partial: true };
}

async function act(driver, name, a, snap, say) {
  if (name === "go") {
    if (!/^https?:\/\//.test(a.url || "")) return "Not an address.";
    if (/google\.|booking\.com|expedia\./i.test(a.url) && !/google\./i.test(snap.url)) return "Not allowed: stay on the official site.";
    await driver.load(a.url);
    return `Opened ${a.url}`;
  }
  if (name === "find") {
    const q = String(a.text || "").toLowerCase();
    const found = await driver.eval(`(() => { const q = ${JSON.stringify(q)}; const lines = (document.body?.innerText || "").split(/\\n+/).map((l) => l.trim()).filter((l) => l && l.toLowerCase().includes(q)).slice(0, 12); return lines; })()`);
    const els = snap.elements.filter((e) => `${e.label} ${e.href ?? ""}`.toLowerCase().includes(q)).slice(0, 15).map((e) => `[${e.id}] ${e.kind} "${e.label}"${e.href ? " -> " + e.href : ""}`);
    return `Lines with "${a.text}":\n${found.join("\n") || "(none)"}\nElements:\n${els.join("\n") || "(none; maybe it appears after scrolling or clicking)"}`;
  }
  const el = snap.elements.find((e) => e.id === Number(a.id));
  if (name === "click") {
    if (el && FINAL_BUTTON.test(el.label)) return `Not allowed: "${el.label}" is a login/payment/final step. Finish with done() now.`;
    const info = await driver.eval(ACT_JS(a.id, "info"));
    if (info.error) return info.error;
    if (FINAL_BUTTON.test(info.label)) return `Not allowed: "${info.label}" is a login/payment/final step. Finish with done() now.`;
    say(`Looking: ${info.label.slice(0, 40)}`);
    if (info.reachable) await driver.click(info.x, info.y);
    else { await driver.eval(ACT_JS(a.id, "jsclick")); await driver.settle?.(6000); }
    return `Clicked "${info.label}".`;
  }
  if (name === "type") {
    const info = await driver.eval(ACT_JS(a.id, "focus"));
    if (info.error) return info.error;
    if (SECRET_FIELD.test(info.field)) return "Not allowed: that's a password/payment field. Finish with done() now.";
    if (/^(date|number|month|time|datetime-local)$/.test(info.type || "")) { await driver.eval(ACT_JS(a.id, "setvalue", a.text)); }
    else {
      await driver.eval(`document.execCommand && document.execCommand("selectAll")`).catch(() => {});
      await driver.insertText(String(a.text ?? ""));
    }
    if (a.enter) await driver.key("Enter"); else await driver.settle?.(1500);
    return `Typed "${a.text}"${a.enter ? " and pressed Enter" : ""}.`;
  }
  if (name === "select") {
    const r = await driver.eval(ACT_JS(a.id, "select", a.option));
    await driver.settle?.(3000);
    return r.error ?? `Selected ${a.option}.`;
  }
  return "Unknown tool.";
}
