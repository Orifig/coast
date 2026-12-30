// Switching to a browser tab that is already open ("switch tab to Google" used to open a NEW google.com),
// and ignoring long talk from the speakers (a YouTube video was heard and its 16 s monologue ran as a task).
// Pure functions: main.js does the asking (macctl / winctl "tabs" + "selecttab").

const norm = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");

/**
 * "switch tab to Google", "switch to the YouTube tab", "go to my Gmail tab", "go back to the Google tab",
 * "open the Netflix tab", "switch over to YouTube" -> "google" / "youtube" / ... ; anything else -> null.
 * Without the word "tab" only "switch (over/back) to X" counts (a short X, not a sentence).
 */
export function tabSwitchTarget(text) {
  const t = String(text ?? "").trim().toLowerCase()
    .replace(/^(?:(?:hey|ok|okay|alright|all right|so|now|and|just|please|coast|claude?|uh+|um+)[\s,.!]+)+/i, "")
    .replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?/, "")
    .replace(/[.!?]+$/, "").trim();
  const the = "(?:the |my |that |a )?";
  const name = "([a-z0-9][\\w .'&+-]{0,40}?)";
  const pats = [
    new RegExp(`^(?:switch|change|move|jump|flip)\\s+(?:the\\s+)?tabs?\\s+(?:over\\s+|back\\s+)?to\\s+${the}${name}(?:\\s+(?:tab|one|page|site|website))?(?:\\s+please)?$`),
    new RegExp(`^(?:switch|go|get|jump|flip|move|take me|bring me|change)\\s+(?:over\\s+|back\\s+)?to\\s+${the}${name}\\s+tab(?:\\s+please)?$`),
    new RegExp(`^(?:open|show|show me|bring up|pull up|find)\\s+${the}${name}\\s+tab(?:\\s+(?:again|please))?$`),
    new RegExp(`^(?:switch|flip)\\s+(?:over\\s+|back\\s+)?to\\s+${the}${name}(?:\\s+please)?$`),
  ];
  for (const re of pats) {
    const m = re.exec(t);
    if (!m) continue;
    const target = m[1].trim().replace(/\s+(?:tab|one)$/, "");
    if (!target || /^(?:next|previous|last|other|new|first|second|third|it|that|this|them)$/.test(target)) return null;
    if (target.split(/\s+/).length > 4) return null;
    return target;
  }
  return null;
}

function host(url) {
  try { return new URL(url).hostname.replace(/^www\d?\./, ""); } catch { return ""; }
}

/**
 * The best open tab for a name like "google", "you tube", "gmail", "the BBC": the site's address first
 * (google.com beats a "Google Docs" tab title), then the title. tabs: [{ title, url, active, ... }].
 * Returns the tab or null.
 */
export function pickTab(tabs, query) {
  const q = norm(query);
  if (q.length < 2 || !Array.isArray(tabs)) return null;
  const alias = { gmail: "mailgoogle", mail: "mailgoogle", calendar: "calendargoogle", drive: "drivegoogle", docs: "docsgoogle", maps: "googlemaps", twitter: "xcom" };
  let best = null, bestScore = 0;
  for (const tab of tabs) {
    const h = host(tab.url), hn = norm(h), first = norm(h.split(".")[0]), title = norm(tab.title);
    let score = 0;
    if (first === q) score = 100;                                  // youtube.com for "youtube"
    else if (alias[q] && hn.startsWith(alias[q])) score = 95;      // mail.google.com for "gmail"
    else if (hn.startsWith(q)) score = 80;
    else if (title.startsWith(q)) score = 70;
    else if (hn.includes(q)) score = 60;
    else if (q.length >= 4 && title.includes(q)) score = 50;
    if (!score) continue;
    if (/^(?:chrome|edge|about|arc|brave|vivaldi):/.test(String(tab.url))) score -= 30; // settings pages
    if (tab.active) score += 1; // same match: keep the one already showing
    if (score > bestScore) { best = tab; bestScore = score; }
  }
  return best;
}

const WAKE = /\b(?:hey|hi|ok|okay)[\s,]+(?:claude|clawed|cloud|coast)\b|^(?:claude|coast)\b/i;
const COMMAND_START = /^(?:(?:ok(?:ay)?|so|now|and|um+|uh+|please|just|also|then|hey|alright|all right)[\s,]+)*(?:open|close|quit|go|search|google|find|book|play|pause|stop|resume|skip|click|press|scroll|type|write|show|take|send|switch|turn|put|make|set|mute|unmute|reply|read|check|look|start|launch|bring|pull|can you|could you|would you|will you|please|i want|i need|i'd like|let's|help|tell me)\b/i;

/**
 * Long talk that is very likely a video/podcast on the speakers, not someone talking to the computer:
 * 25+ words, or 3+ sentences and 14+ words, with no wake word and no command or question at the start.
 * (Real requests are short or start with what to do; a monologue rarely says "Hey Claude".)
 */
export function isBackgroundMonologue(text) {
  const t = String(text ?? "").trim();
  const words = t.split(/\s+/).filter(Boolean).length;
  const sentences = t.split(/[.!?]+(?:\s|$)/).filter((x) => x.trim().split(/\s+/).length >= 2).length;
  if (!(words >= 25 || (sentences >= 3 && words >= 14))) return false;
  if (WAKE.test(t)) return false;
  if (COMMAND_START.test(t)) return false;
  return true;
}
