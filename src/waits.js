// Semantic waits: "wait until Save or Retry shows up" / "wait until Uploading is gone", checked here on the PC
// (Windows' button/text list, or the live view's pictures) instead of spending model turns on screenshots.
// Idea from BUA Dive (MIT, github.com/AliSharjeell/BUADive: wait_for / wait_gone in crates/buadive-agent/src/executor.rs);
// this is our own JavaScript version.

export const WAIT_DEFAULT_S = 8;
export const WAIT_MAX_S = 30;

/** "Save|Retry" -> ["save", "retry"] (lower case, trimmed, no empties). */
export function alternatives(text) {
  return String(text ?? "").split("|").map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 8);
}

/** Seconds -> milliseconds, default 8 s, at most 30 s. */
export function waitMs(seconds) {
  const s = Number(seconds);
  return Math.round(Math.max(0.5, Math.min(WAIT_MAX_S, Number.isFinite(s) && s > 0 ? s : WAIT_DEFAULT_S)) * 1000);
}

/** The first control/text whose name contains one of the words. */
export function firstMatch(list, words) {
  for (const e of list ?? []) {
    const n = String(e?.name ?? "").toLowerCase();
    if (words.some((w) => n.includes(w))) return e;
  }
  return null;
}

/**
 * Wait until something appears ("appear") or disappears ("gone"). No model calls.
 * io.find(query) -> [{ name, type, x, y }] (controls AND text of the window in front; throws if the app doesn't share them)
 * io.screenChange(ms) -> "changed" | "unchanged" | "settled" (the live-view fallback when the app shares nothing)
 * Returns { ok: true|false|null, how: "ui"|"screen", ms, match?, note }  (ok null = couldn't tell, look at the screen)
 */
export async function waitUntil(mode, text, { timeoutMs = WAIT_DEFAULT_S * 1000, find, screenChange, signal, pollMs = 350, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  const words = alternatives(text);
  const t0 = now();
  const ms = () => now() - t0;
  if (!words.length) return { ok: false, how: "ui", ms: 0, note: "nothing to wait for (give the text, e.g. \"Save|Retry\")" };
  const query = words.join("|");
  let failures = 0, seen = null, polls = 0;
  while (ms() < timeoutMs) {
    if (signal?.aborted) throw Object.assign(new Error("Stopped"), { stopped: true });
    let list = null;
    try { list = await find(query); failures = 0; } catch { failures++; }
    polls++;
    if (list) {
      const m = firstMatch(list, words);
      if (mode === "appear" && m) return { ok: true, how: "ui", ms: ms(), match: m };
      if (mode === "gone") {
        if (m) seen = m;
        // Gone: it was there and now isn't, or it never showed up in ~1.5 s of looking.
        else if (seen || ms() >= 1500) return { ok: true, how: "ui", ms: ms(), note: seen ? `"${seen.name}" is gone` : "it isn't on screen (already gone, or this app doesn't list it)" };
      }
    } else if (failures >= 2) {
      // The app doesn't share its controls (games, some web pages): watch the pictures instead.
      if (!screenChange) break;
      const r = await screenChange(Math.max(0, timeoutMs - ms()));
      return { ok: null, how: "screen", ms: ms(), note: r === "changed" ? "this app doesn't list its text; the screen changed and settled: look at it" : "this app doesn't list its text and the screen didn't change: look at it" };
    }
    await sleep(Math.max(0, Math.min(pollMs, timeoutMs - ms())));
  }
  return { ok: false, how: "ui", ms: ms(), match: seen ?? undefined, note: mode === "appear" ? "it didn't appear in time" : `still there after ${Math.round(timeoutMs / 1000)} s`, polls };
}

/** A short result for the model. pos(match) -> "[x, y]" in that model's coordinates (or ""). */
export function describeWait(mode, text, r, pos = () => "") {
  const s = (r.ms / 1000).toFixed(1);
  if (r.ok === true && mode === "appear") return `Appeared after ${s} s: ${r.match.type || "item"} "${r.match.name}"${pos(r.match) ? ` at ${pos(r.match)}` : ""}.`;
  if (r.ok === true) return `Gone after ${s} s (${r.note}).`;
  if (r.ok === null) return `Couldn't check "${text}" directly (${r.note}).`;
  return `Timed out after ${s} s: "${text}" ${r.note}. Look at the screen and decide what to do (don't just wait again).`;
}
