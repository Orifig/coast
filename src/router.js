// The router: one very fast, very cheap question before anything else ("what kind of request is this?"),
// answered by Sqwish's kettei-core decision model (~0.1 s, ~$0.000003 per command; 39/40 on our test set,
// vs 19/40 for the small local model). Then each kind goes the fastest way:
//   not_for_me -> ignored (no Claude call)     instant -> free local command
//   web        -> one quick text-only Haiku call for the exact address, then open it (no screenshots)
//   click      -> Claude (Haiku) with the screen  big -> Claude starts on Sonnet right away
import { FAST_MODEL } from "./agent.js";

export const ROUTES = {
  not_for_me: "Not meant for the computer assistant: chatter, talking to another person or to themselves.",
  instant: "A quick system action with no screen reading: open or close an app, media keys (play, pause, next song), volume, mute.",
  web: "Open a specific website or a web search / search results page (Google, YouTube, maps, a named site).",
  click: "One simple action on what is on screen right now: click a named button or link, scroll, go back, close a tab, resize a window.",
  big: "A multi-step or thinking task: writing a message or email, filling forms, playing a game, summarizing, comparing, booking.",
};

export class Router {
  /** url: Sqwish directly (own Sqwish key), or Coast's update server (/api/decide) with the Vercel key: friends
   *  get Ori's trained router without a Sqwish key. The extra hop is slower, so it waits a little longer. */
  constructor(apiKey, { model = "kettei-core", tunedModel = "claude-agent-router-v5", timeoutMs = 1500, url = "https://api.sqwish.ai/v1/decide", tunedWaitMs = 700 } = {}) {
    this.apiKey = apiKey; this.model = model; this.tunedModel = tunedModel; this.timeoutMs = timeoutMs; this.url = url; this.tunedWaitMs = tunedWaitMs;
    this.failures = 0; this.cost = 0;
  }

  /** One question with fixed answers: { top, p, ms } or null (no key / network trouble). */
  async decide(context, question, outcomes, model = this.model) {
    if (!this.apiKey || this.failures >= 3 && Date.now() - this.lastFail < 60000) return null;
    const t0 = performance.now();
    try {
      const res = await fetch(this.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model, context, decisions: [{ id: "q", question, outcomes }], fallback: "none" }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) throw new Error(`Sqwish ${res.status}: ${(await res.text()).slice(0, 160)}`);
      const d = await res.json();
      this.failures = 0;
      this.cost += Number(d.charge?.amount_usd || 0);
      const r = d.decisions?.q;
      return r ? { top: r.top, p: r.p_top, ms: Math.round(performance.now() - t0) } : null;
    } catch (e) {
      this.failures++; this.lastFail = Date.now(); this.lastError = e.message;
      return null;
    }
  }

  /**
   * { route, p, ms, model } or null (the caller uses the old way).
   * Our own fine-tuned router (trained on Ori's real sentences: 94% vs 89% for the base model on unseen ones)
   * and the base model are asked at the same time; the tuned answer is used if it comes within 0.7 s
   * (a fine-tuned model can be asleep for a moment on Sqwish), otherwise the base one. Each costs ~$0.000003.
   */
  async route(text, recent = []) {
    const before = recent.length ? `Said just before: "${recent.slice(-1)[0]}"\n` : "";
    const ctx = `${before}The user said out loud, to an always-listening computer assistant: "${text}"`;
    const q = "What kind of request is this?";
    const base = this.decide(ctx, q, ROUTES);
    const tuned = this.tunedModel
      ? Promise.race([this.decide(ctx, q, ROUTES, this.tunedModel), new Promise((r) => setTimeout(() => r(null), this.tunedWaitMs))])
      : Promise.resolve(null);
    const t = await tuned;
    if (t) return { route: t.top, p: t.p, ms: t.ms, model: "tuned" };
    const b = await base;
    return b ? { route: b.top, p: b.p, ms: b.ms, model: "base" } : null;
  }
}

/** The exact web address for a "web" request, from one quick text-only Haiku call (no screenshots). */
export async function webAddress(client, text) {
  const msg = await client.messages.create({
    model: FAST_MODEL,
    max_tokens: 120,
    thinking: { type: "disabled" },
    system: "Turn the user's spoken request into the single best web address to open in their browser, so they see what they asked for right away. " +
      "Prefer the exact page (e.g. https://www.mandarinoriental.com/en/tokyo), otherwise a search results page: " +
      "https://www.google.com/search?q=..., https://www.youtube.com/results?search_query=..., https://www.google.com/maps/search/... . " +
      "Reply with only the address, nothing else. If one web page can't do everything they asked (e.g. it also needs typing, clicking, logging in, or another app), reply NONE.",
    messages: [{ role: "user", content: text }],
  }, { timeout: 8000 });
  const out = msg.content?.find((b) => b.type === "text")?.text?.trim() ?? "";
  const url = out.split(/\s+/)[0];
  return /^https?:\/\/\S+\.\S+/.test(url) ? url : null;
}


// ---------- quick actions: simple "click / scroll / back" requests without Claude ----------
export const ACTIONS = {
  click_named: "Click, press, select or open one specific named thing that is on the screen (a button, link, tab, menu item, video, result).",
  scroll_down: "Scroll down / see more below.", scroll_up: "Scroll up.",
  top: "Go to the top of the page.", bottom: "Go to the bottom / end of the page.",
  back: "Go back to the previous page.", forward: "Go forward.",
  close_tab: "Close this tab.", new_tab: "Open a new empty tab.", next_tab: "Switch to the next tab.",
  refresh: "Reload / refresh the page.", full_screen: "Make the window full screen / maximize it / make it big again.", minimize: "Minimize / hide this window (to the taskbar).",
  other: "Anything else (typing text, several steps, something that needs reading the screen).",
};
// Keyboard shortcuts for the simple ones (Windows; Mac would use cmd).
// Window size: a real minimize/maximize of the window in front (not keys).
export const ACTION_WINDOW = { full_screen: "maximize", minimize: "minimize" };
export const ACTION_KEYS = process.platform === "darwin" ? {
  scroll_down: "Page_Down", scroll_up: "Page_Up", top: "cmd+Up", bottom: "cmd+Down", back: "cmd+bracketleft", forward: "cmd+bracketright",
  close_tab: "cmd+w", new_tab: "cmd+t", next_tab: "ctrl+Tab", refresh: "cmd+r",
} : {
  scroll_down: "Page_Down", scroll_up: "Page_Up", top: "Home", bottom: "End", back: "alt+Left", forward: "alt+Right",
  close_tab: "ctrl+w", new_tab: "ctrl+t", next_tab: "ctrl+Tab", refresh: "F5",
};

/**
 * Try to do a simple on-screen request directly. Returns a short result ("Clicked "Send"") or null (let Claude do it).
 * io: { findUi(): [{name,type,x,y}], key(combo), click(x, y), window(action) }
 */
export async function quickAction(router, text, io) {
  const said = `The user said to their computer assistant: "${text}"`;
  const uiPromise = io.findUi().catch(() => []); // ask Windows for the buttons while Kettei thinks
  const a = await router.decide(said, "What should the computer do?", ACTIONS);
  if (!a) return null;
  if (ACTION_WINDOW[a.top] && a.p >= 0.75 && io.window) { await io.window(ACTION_WINDOW[a.top]); return `${a.top.replace(/_/g, " ")} (${a.ms} ms)`; }
  if (ACTION_KEYS[a.top] && a.p >= 0.75) { await io.key(ACTION_KEYS[a.top]); return `${a.top.replace(/_/g, " ")} (${a.ms} ms)`; }
  if (a.top === "other" && a.p >= 0.6) return null; // typing, several steps…: Claude
  // Click something: pick the control from what's on screen
  const seen = new Set();
  const items = (await uiPromise).filter((e) => {
    const n = String(e.name ?? "").trim();
    if (!n || n.length > 80 || seen.has(`${e.type}|${n}`)) return false;
    seen.add(`${e.type}|${n}`);
    return true;
  }).slice(0, 120);
  if (items.length < 2) return null;
  const outcomes = Object.fromEntries(items.map((e, i) => [`c${i}`, `${e.type || "control"} "${e.name}"`]));
  outcomes.none = "None of these is what the user means.";
  const pick = await router.decide(`${said}\nControls visible on the screen right now are the answer options.`, "Which control should be clicked?", outcomes);
  // Both agree it's a click: a bit less certainty is fine. Otherwise the pick must be very sure.
  const need = a.top === "click_named" && a.p >= 0.7 ? 0.6 : 0.8;
  if (!pick || pick.top === "none" || pick.p < need) return null;
  const e = items[Number(pick.top.slice(1))];
  if (!e) return null;
  await io.click(e.x, e.y);
  return `Clicked "${e.name}" (${a.ms + pick.ms} ms)`;
}

/**
 * Think first ("sandbox"): before the agent touches the screen, one quick text-only call decides where the task
 * should start, so "5 star hotel in Italy, book it" opens a specific hotel's own booking page right away instead of
 * Google -> results -> site -> calendar clicking. Returns { url, pick } or null (start from the screen as it is).
 */
// Planner model: Gemini 3.5 Flash knew the most real hotel sites (7/8 load vs Sonnet 6/8, Haiku 5/8) and is fastest (~0.8 s).
export const PLAN_MODEL = "google/gemini-3.5-flash";
export async function planStart(client, text, { screenTitle = "", today = new Date(), model = PLAN_MODEL, avoid = [] } = {}) {
  const msg = await client.messages.create({
    model,
    max_tokens: 200,
    thinking: { type: "disabled" },
    system: `You plan the first step of a computer assistant. Today is ${today.toDateString()}. The window in front: "${screenTitle}".
If the request is to find, see, choose or book something on the web (a hotel, restaurant, flight, product, tickets), choose ONE specific, real, highly rated option that fits (e.g. "5 star hotel in Italy" -> a famous 5-star hotel you know well) and give the most direct page on its OFFICIAL website: its booking / reservation page, with dates and guests in the address ONLY if you are sure of that site's exact booking link format; otherwise the property's own page on the official site (it must be a real page that exists). For hotels prefer famous properties of big luxury brands whose official domain you know for certain (fourseasons.com, belmond.com, aman.com, mandarinoriental.com, rosewoodhotels.com, ritzcarlton.com, aman.com, dorchestercollection.com, roccofortehotels.com, marriott.com, hilton.com, hyatt.com), and use the property page on that brand's domain.
Never Google, never Booking.com / Expedia / comparison sites unless the user names them. Dates without a year = the next upcoming one.
If the request is about what is already on screen ("it", "this", "the room", "there", "book it" when a hotel site is open), or needs no web page, answer {"url": null}.
Make sure the place you pick is really IN the city/country the user asked for.
Answer only JSON: {"url": "https://..." or null, "pick": "<what you chose, a few words>", "city": "<its city>", "country": "<its country>", "asked": "<the place the user asked for, as they said it, e.g. Switzerland>"}`,
    messages: [{ role: "user", content: text + (avoid.length ? `\n\n(These addresses did NOT load, choose a different place: ${avoid.join(", ")})` : "") }],
  }, { timeout: 6000 });
  const out = (msg.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");
  const m = /\{[\s\S]*\}/.exec(out);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    return j.url && /^https:\/\/[^\s"]+\.[^\s"]+/.test(j.url) && !/google\.|booking\.com|expedia\./i.test(j.url) ? { url: j.url, pick: String(j.pick || ""), city: String(j.city || ""), country: String(j.country || ""), asked: String(j.asked || "") } : null;
  } catch { return null; }
}
