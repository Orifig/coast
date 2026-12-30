// Instant commands that don't need the AI: "open Spotify", "launch chrome and notepad",
// "open youtube.com". They run in well under a second and cost nothing.

const SITES = {
  youtube: "https://www.youtube.com",
  gmail: "https://mail.google.com",
  google: "https://www.google.com",
  "google drive": "https://drive.google.com",
  drive: "https://drive.google.com",
  "google docs": "https://docs.google.com",
  netflix: "https://www.netflix.com",
  chatgpt: "https://chatgpt.com",
  claude: "https://claude.ai",
  notion: "https://www.notion.so",
  "whatsapp web": "https://web.whatsapp.com",
  instagram: "https://www.instagram.com",
  facebook: "https://www.facebook.com",
  x: "https://x.com",
  twitter: "https://x.com",
  github: "https://github.com",
  linkedin: "https://www.linkedin.com",
  amazon: "https://www.amazon.com",
  reddit: "https://www.reddit.com",
  tiktok: "https://www.tiktok.com",
};

// Common spoken names -> what the app is usually called in the Start menu.
const ALIASES = {
  chrome: "google chrome",
  edge: "microsoft edge",
  word: "word",
  excel: "excel",
  powerpoint: "powerpoint",
  "file explorer": "file explorer",
  explorer: "file explorer",
  files: "file explorer",
  calculator: "calculator",
  settings: "settings",
  terminal: "terminal",
  vscode: "visual studio code",
  "vs code": "visual studio code",
  "task manager": "task manager",
};

const norm = (s) =>
  String(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9.+ ]+/g, " ").replace(/\s+/g, " ").trim();

const OPEN_RE = /^(?:(?:hey|hi|ok|okay)\s+)?(?:claude\s+)?(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:open|launch|start|run|load|go\s+to|bring\s+up|pull\s+up)\s+(?:up\s+)?(.+?)(?:\s+(?:please|for\s+me|now|app|application))*$/;

/** Returns the list of things to open, or null if this isn't a pure "open X" command. */
export function parseOpenCommand(text) {
  const t = norm(text).replace(/\.$/, "");
  const m = OPEN_RE.exec(t);
  if (!m) return null;
  const parts = m[1]
    .split(/\s*(?:,|\band\b|\bthen\b|&)\s*/)
    .map((p) => p.replace(/^(?:the|my|a|an)\s+/, "").replace(/\s+(?:app|application|website|site)$/, "").trim())
    .filter(Boolean);
  if (parts.length === 0 || parts.length > 4) return null;
  // Anything that sounds like a task ("open spotify and play jazz") is for the AI.
  if (parts.some((p) => p.split(" ").length > 4)) return null;
  return parts;
}

function score(query, name) {
  const n = norm(name);
  if (n === query) return 100;
  if (n.startsWith(query + " ") || n.endsWith(" " + query)) return 80;
  if (n.startsWith(query)) return 70;
  const words = n.split(" ");
  if (words.includes(query)) return 60;
  const qWords = query.split(" ");
  if (qWords.length > 1 && qWords.every((w) => words.includes(w))) return 55;
  if (query.length >= 4 && n.includes(query)) return 40;
  return 0;
}

/** Pick the best Start-menu app for a spoken name. apps: [{Name, AppID}] */
export function matchApp(query, apps) {
  const q = ALIASES[norm(query)] ?? norm(query);
  let best = null;
  let bestScore = 0;
  for (const app of apps) {
    let s = score(q, app.Name);
    if (s === 0) continue;
    // Prefer the app itself over its uninstaller, help, etc.
    if (/uninstall|help|readme|documentation|manual|release notes|website/i.test(app.Name)) s -= 50;
    // Shorter names win ties ("Spotify" over "Spotify Widget").
    s -= norm(app.Name).length / 100;
    if (s > bestScore) { bestScore = s; best = app; }
  }
  return bestScore >= 39 ? best : null;
}

/** Decide what to open for one part: an app, a website, or nothing (let the AI handle it). */
export function resolveTarget(part, apps) {
  const raw = String(part).trim();
  // Full addresses, incl. searches ("https://www.youtube.com/results?search_query=lofi"): open exactly that.
  if (/^https?:\/\/\S+$/i.test(raw)) return { kind: "url", label: raw.replace(/^https?:\/\//i, "").slice(0, 60), target: raw };
  if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\/\S*[?=&]\S*$/i.test(raw)) return { kind: "url", label: raw.slice(0, 60), target: `https://${raw}` };
  const p = norm(part);
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/.test(p)) return { kind: "url", label: part, target: `https://${p}` };
  const app = matchApp(p, apps);
  if (app) return { kind: "app", label: app.Name, target: app.AppID };
  if (SITES[p]) return { kind: "url", label: part, target: SITES[p] };
  return null;
}

// ---------- free local commands: media keys, volume, stop ----------
const VK = { next: 0xb0, prev: 0xb1, playPause: 0xb3, volUp: 0xaf, volDown: 0xae, mute: 0xad };
const LOCAL = [
  [/^(?:next|skip)(?:\s+(?:song|track|one))?$|^skip (?:this|it)(?:\s+song)?$/, { vks: [VK.next], label: "Next track" }],
  [/^(?:previous|last|go back a)(?:\s+(?:song|track|one))$|^previous$/, { vks: [VK.prev], label: "Previous track" }],
  [/^(?:pause|resume|play|unpause)(?:\s+(?:the\s+)?(?:music|song|video|it|spotify))?$/, { vks: [VK.playPause], label: "Play/pause" }],
  [/^(?:turn\s+(?:the\s+)?volume\s+up|volume\s+up|louder|turn\s+it\s+up)(?:\s+a\s+(?:bit|little))?$/, { vks: [VK.volUp], repeat: 5, label: "Volume up" }],
  [/^(?:turn\s+(?:the\s+)?volume\s+down|volume\s+down|quieter|turn\s+it\s+down|lower\s+(?:the\s+)?volume)(?:\s+a\s+(?:bit|little))?$/, { vks: [VK.volDown], repeat: 5, label: "Volume down" }],
  [/^(?:mute|unmute)(?:\s+(?:the\s+)?(?:sound|volume|audio|computer))?$/, { vks: [VK.mute], label: "Mute" }],
  [/^close\s+(?:this|the|that)\s+tab$/, { vks: [0x11, 0x57], label: "Closed tab" }],
  [/^close\s+(?:both|the\s+two|two|2)(?:\s+(?:of\s+)?(?:the|these|those|my))?\s+tabs?$/, { vks: [0x11, 0x57], repeat: 2, label: "Closed 2 tabs" }],
  [/^close\s+(?:all|every)(?:\s+(?:of\s+)?(?:the|these|those|my))?\s+tabs?$/, { vks: [0x11, 0x10, 0x57], label: "Closed all tabs" }],
  // tiny instant commands, like Skydive's "left", "down", "press enter"
  [/^(?:press\s+)?(?:arrow\s+)?left$/, { vks: [0x25], label: "Left" }],
  [/^(?:press\s+)?(?:arrow\s+)?right$/, { vks: [0x27], label: "Right" }],
  [/^(?:press\s+)?(?:arrow\s+)?up$/, { vks: [0x26], label: "Up" }],
  [/^(?:press\s+)?(?:arrow\s+)?down$/, { vks: [0x28], label: "Down" }],
  [/^(?:press\s+)?(?:enter|return)$/, { vks: [0x0d], label: "Enter" }],
  [/^(?:press\s+)?(?:escape|esc)$/, { vks: [0x1b], label: "Escape" }],
  [/^(?:press\s+)?(?:space|spacebar)$/, { vks: [0x20], label: "Space" }],
  [/^(?:press\s+)?tab$/, { vks: [0x09], label: "Tab" }],
  [/^(?:press\s+)?(?:backspace|delete that)$/, { vks: [0x08], label: "Backspace" }],
  [/^(?:scroll\s+down|page\s+down)(?:\s+(?:a\s+bit|a\s+little|more))?$/, { vks: [0x22], label: "Scroll down" }],
  [/^(?:scroll\s+up|page\s+up)(?:\s+(?:a\s+bit|a\s+little|more))?$/, { vks: [0x21], label: "Scroll up" }],
  [/^(?:go\s+)?back$|^go\s+back(?:\s+a\s+page)?$/, { vks: [0x12, 0x25], label: "Back" }],
  [/^(?:go\s+)?forward$/, { vks: [0x12, 0x27], label: "Forward" }],
  [/^(?:refresh|reload)(?:\s+(?:the\s+)?page)?$/, { vks: [0x74], label: "Refresh" }],
  [/^(?:open\s+(?:a\s+)?)?new\s+tab$/, { vks: [0x11, 0x54], label: "New tab" }],
  [/^(?:next|switch)\s+tab$/, { vks: [0x11, 0x09], label: "Next tab" }],
  [/^(?:previous|last)\s+tab$/, { vks: [0x11, 0x10, 0x09], label: "Previous tab" }],
  [/^undo(?:\s+that)?$/, { vks: [0x11, 0x5a], label: "Undo" }],
  [/^redo(?:\s+that)?$/, { vks: [0x11, 0x59], label: "Redo" }],
  [/^copy(?:\s+(?:that|it))?$/, { vks: [0x11, 0x43], label: "Copy" }],
  [/^paste(?:\s+(?:that|it))?$/, { vks: [0x11, 0x56], label: "Paste" }],
  [/^select\s+all$/, { vks: [0x11, 0x41], label: "Select all" }],
  [/^save(?:\s+(?:it|this|that|the\s+file))?$/, { vks: [0x11, 0x53], label: "Save" }],
  [/^zoom\s+in$/, { vks: [0x11, 0xbb], label: "Zoom in" }],
  [/^zoom\s+out$/, { vks: [0x11, 0xbd], label: "Zoom out" }],
  // Real window commands (Win+Down only made a full-size window smaller, Ori 2026-12-26: "not smaller, just hide it").
  [/^(?:maximi[sz]e|full\s*screen|make\s+(?:it|this)\s+(?:full\s*screen|bigger|big))(?:\s+(?:it|this|the\s+(?:window|browser|app)|my\s+(?:browser|window)))?$/, { window: "maximize", label: "Maximized" }],
  [/^(?:minimi[sz]e|hide)(?:\s+(?:it|this|that|the\s+(?:window|browser|app)|my\s+(?:browser|window)|this\s+(?:window|browser|app)))?$/, { window: "minimize", label: "Minimized" }],
  [/^(?:show\s+(?:the\s+)?desktop|minimi[sz]e\s+everything)$/, { vks: [0x5b, 0x44], label: "Desktop" }],
  [/^(?:take\s+a\s+)?screenshot$/, { vks: [0x5b, 0x10, 0x53], label: "Screenshot tool" }],
  [/^switch\s+(?:app|apps|window|windows)$/, { vks: [0x12, 0x09], label: "Switch window" }],
  [/^close\s+(?:this|the|that|current)\s+window$|^close\s+(?:this|that|it)$/, { vks: [0x12, 0x73], label: "Closed window" }],
];

/**
 * Loosely worded window size requests: "minimize this uh browser, not make it smaller, just like hide it",
 * "make the browser full screen again". Only when nothing else is asked in the same sentence.
 */
export function windowIntent(text) {
  const t = norm(text);
  if (t.split(" ").length > 22) return null;
  if (/\b(?:open|launch|close|quit|search|type|write|send|click|go to|play|book|find|show me|scroll)\b/.test(t)) return null;
  const min = [...t.matchAll(/\bminimi[sz]e\b|\bhide (?:it|this|that|the|my)\b/g)].at(-1)?.index ?? -1;
  const max = [...t.matchAll(/\bmaximi[sz]e\b|\bfull ?screen\b/g)].at(-1)?.index ?? -1;
  if (min < 0 && max < 0) return null;
  if (!/\b(?:it|this|that|window|browser|app|screen|vivaldi|chrome|edge|firefox|spotify)\b|^(?:minimi[sz]e|maximi[sz]e|full ?screen)$/.test(t)) return null;
  return min > max ? { type: "keys", window: "minimize", label: "Minimized" } : { type: "keys", window: "maximize", label: "Maximized" };
}

/** "next song", "pause", "volume up", "stop" -> a free local action, or null. */
export function parseLocalCommand(text) {
  let t = norm(text).replace(/\.$/, "");
  // Leading filler: "No, no, no, uh, full screen it", "Amazing now, uh, could you…", "and also close the tab".
  t = t.replace(/^(?:(?:no|nope|uh+|um+|ok|okay|alright|amazing|great|perfect|cool|nice|yeah|yes|so|now|and|then|also|actually|wait|oh|hey|claude|just)\s+)+/, "");
  t = t.replace(/^(?:(?:hey|ok|okay)\s+)?(?:claude\s+)?(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:just\s+)?/, "").replace(/\s+please$/, "").trim();
  // "Stop stop stop stop" / "stop, stop it": any number of stops
  if (/^(?:(?:stop|cancel|never ?mind|abort|stop it|stop that|wait)[\s,.!]*)+$/.test(t) && /\b(?:stop|cancel|abort|never ?mind)\b/.test(t)) return { type: "stop", label: "Stop" };
  // "pause my Spotify (music)", "next song on spotify": tell that app directly, whatever window is in front.
  const media = parseAppMedia(t);
  if (media) return media;
  for (const [re, action] of LOCAL) if (re.test(t)) return { type: "keys", repeat: 1, ...action };
  const win = windowIntent(t);
  if (win) return win;
  // Mumbled or half-heard ("pause my my spot fi song", "please pause the spotify music"): still play/pause.
  if (t.split(" ").length <= 8 && /\b(?:pause|resume|unpause)\b/.test(t) && /\b(?:music|song|songs|spotify|spot ?i? ?fy|track|video|it)\b/.test(t))
    return { type: "keys", repeat: 1, vks: [VK.playPause], label: "Play/pause" };
  return null;
}

// ---------- "close Spotify" / "quit chrome and discord": free, instant ----------
const CLOSE_RE = /^(?:(?:hey|hi|ok|okay)\s+)?(?:claude\s+)?(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:close|quit|exit|shut\s+down|kill)\s+(?:out\s+of\s+)?(.+?)(?:\s+(?:please|for\s+me|now|app|application))*$/;

/** Returns app names to close, or null. "close this window/tab" is handled as keys instead. */
export function parseCloseCommand(text) {
  const t = norm(text).replace(/\.$/, "");
  const m = CLOSE_RE.exec(t);
  if (!m) return null;
  const parts = m[1].split(/\s*(?:,|\band\b|&)\s*/)
    .map((p) => p.replace(/^(?:the|my)\s+/, "").replace(/\s+(?:app|application|window)$/, "").trim())
    .filter(Boolean);
  if (!parts.length || parts.length > 4) return null;
  if (parts.some((p) => /^(?:this|that|it|the current|current)\b/.test(p) || p.split(" ").length > 3)) return null;
  // "close the deal on Friday" is talk, not an app name.
  if (parts.some((p) => /\b(?:on|with|to|for|at|by|in|of|from|before|after|tomorrow|today|tonight|deal|door|eyes)\b/.test(p))) return null;
  return parts.map((p) => ALIASES[p] ?? p);
}

// ---------- looser matching for natural speech ----------
// "yo open spotify for me real quick", "can you like open spotify", "nvm close it"
const FILLER = new Set(["please", "for", "me", "now", "real", "quick", "quickly", "thanks", "thank", "you", "app", "application",
  "up", "the", "my", "a", "like", "just", "would", "could", "can", "will", "right", "away", "again", "it's", "its"]);

/** Find "<verb> <thing>" anywhere in a short sentence. Returns candidate names, longest first. */
export function looseTarget(text, verbs) {
  const words = norm(text).replace(/\./g, " ").split(" ").filter(Boolean);
  if (words.length === 0 || words.length > 10) return null;
  const vi = words.findIndex((w, i) => verbs.includes(w) || verbs.includes(`${w} ${words[i + 1]}`));
  if (vi < 0 || vi > 4) return null; // the action word has to come first ("yo, can you open…"), not mid-sentence
  const other = verbs === OPEN_VERBS ? CLOSE_VERBS : OPEN_VERBS;
  if (words.slice(0, vi).some((w) => other.includes(w))) return null; // "close all my open windows" is not an "open"
  const skip = verbs.includes(`${words[vi]} ${words[vi + 1]}`) ? 2 : 1;
  let rest = words.slice(vi + skip);
  while (rest.length && FILLER.has(rest[0])) rest = rest.slice(1);
  if (!rest.length) return null;
  const cands = [];
  for (let k = Math.min(4, rest.length); k >= 1; k--) {
    let c = rest.slice(0, k);
    while (c.length && FILLER.has(c[c.length - 1])) c = c.slice(0, -1);
    if (c.length) cands.push(c.join(" "));
  }
  return [...new Set(cands)];
}

export const OPEN_VERBS = ["open", "launch", "start", "load", "bring up", "pull up", "go to", "fire up"];
export const CLOSE_VERBS = ["close", "quit", "exit", "kill", "shut down", "shut"];

const CANCEL_RE = /\b(?:stop|cancel|never ?mind|nvm|forget it|forget that|abort|hold on|wait)\b/;
/** "nvm close it" -> { cancel: true, rest: "close it" } */
// "don't stop", "stop taking so long": about how to do the task, not a request to end it.
const NOT_CANCEL_RE = /\b(?:(?:don t|dont|do not|never|without) stop(?:ping)?|stop (?:taking|wasting|being|going) (?:(?:so|too|such|a|much|long|slow|slowly|time) ?)+|can ?(?:no|t|not| t) wait)\b/g;

export function splitCancel(text) {
  const t = norm(text).replace(/\./g, "");
  const m = CANCEL_RE.exec(t.replace(NOT_CANCEL_RE, (x) => " ".repeat(x.length)));
  if (!m) return { cancel: false, rest: text };
  const rest = (t.slice(0, m.index) + " " + t.slice(m.index + m[0].length)).replace(/^\s*(?:it|that|this)?\s*(?:and|then)?\s*/, "").trim();
  return { cancel: true, rest };
}

// ---------- splitting one long request into steps ----------
const STEP_VERBS = "open|launch|start|go|close|quit|search|google|type|write|ask|tell|play|pause|click|scroll|find|make|send|turn|mute|take|show|check|read|create|fill|log|download|copy|paste|select|delete|save|print|reply|look|put|add|change|set|switch|watch|listen|navigate|visit|enter|press|sign|minimize|minimise|maximize|maximise|hide|refresh|reload|zoom|full screen|fullscreen";
const SPLIT_RE = new RegExp(`\\s*(?:,\\s*(?:and\\s+)?(?:then\\s+)?|\\s+(?:and\\s+then|then|after\\s+that|and)\\s+)(?=(?:also\\s+|please\\s+)*(?:${STEP_VERBS})\\b)`, "i");

/** "open my browser, go to chatgpt and ask it to write an essay" -> 3 steps */
export function splitSteps(text) {
  const parts = String(text).split(SPLIT_RE).map((p) => p.trim().replace(/^(?:(?:and|then|also)\s+)+/i, "").replace(/[.,]+$/, ""))
    .filter((p) => p && !/^(?:(?:hey|hi|coast|claude|no|nope|uh+|um+|ok|okay|alright|amazing|great|perfect|cool|nice|yeah|yes|so|now|and|then|also|actually|wait|oh)[\s,.!]*)+$/i.test(p));
  return parts.length ? parts : [String(text).trim()];
}

/** Words that mean "the default web browser". */
export function isBrowserWord(name) {
  return /^(?:(?:my|the|a|web|default|internet)\s+)*(?:browser|internet|web)$/.test(norm(name));
}

/** Words of the final sentence that come after what the early start already used. */
export function restAfter(final, used) {
  const norm = (w) => w.toLowerCase().replace(/[^a-z0-9']/g, "");
  const f = final.trim().split(/\s+/), u = used.trim().split(/\s+/).map(norm).filter(Boolean);
  // align: find where the last used word appears in the final text, near the used length
  const last = u[u.length - 1];
  let cut = -1;
  for (let i = Math.max(0, u.length - 3); i < Math.min(f.length, u.length + 3); i++) if (norm(f[i]) === last) cut = i;
  if (cut < 0) cut = Math.min(f.length, u.length) - 1;
  return f.slice(cut + 1).join(" ").replace(/^[\s,.;:-]+/, "").trim();
}


/** Just "quit" / "exit": counts only right after the user said "Hey Claude" on its own. */
export function isBareQuit(text) {
  return /^(?:quit|exit|close yourself|shut down|shutdown|turn off|go away)$/.test(String(text).trim().toLowerCase().replace(/[.!?]+$/, ""));
}

/** "Alright, uh, quit" / "okay quit now please": just "quit" with filler words around it. */
export function isFillerQuit(text) {
  const t = String(text).toLowerCase().replace(/[.,!?]/g, " ").replace(/\b(?:alright|all right|okay|ok|uh+|um+|so|now|please|thanks|thank you|then|and|just|yeah|yes|actually|go ahead|claude|coast|hey)\b/g, " ").replace(/\s+/g, " ").trim();
  return /^(?:quit|exit|close yourself|shut down|shutdown)$/.test(t);
}

/** "scroll / scrawl / skirt (down) a bit more": scroll, even when the word was misheard. */
export function scrollIntent(text) {
  const t = norm(text).replace(/[.!?,]/g, " ");
  if (t.split(/\s+/).length > 10) return null;
  const real = /\b(?:scroll(?:ing)?|scrol+|skrol+)\b/.test(t);
  const misheard = /\b(?:scrawl|skirt|squirrel)\b/.test(t) && /\b(?:more|down|up|bit|little|further)\b/.test(t);
  if (!real && !misheard) return null;
  if (/\b(?:pictures?|photos?|images?|gallery|carousel)\b/.test(t)) return null; // "scroll the pictures" = click through photos: Claude
  return /\bup\b/.test(t) ? "up" : /\b(?:top)\b/.test(t) ? "top" : /\b(?:bottom|end)\b/.test(t) ? "bottom" : "down";
}

/** Words that mean "click something" (so a one-look Gemini click makes sense). */
export function isClickWords(text) {
  return /\b(?:click|press|tap|hit|select|choose|pick|open|go into|go to the|play the|sign in|log ?in|accept|close the)\b/i.test(String(text));
}

/** "Hey Claude, quit" / "close yourself" / "quit Claude Agent": the app closes itself. */
export function isQuitCommand(text) {
  const t = String(text).trim().toLowerCase().replace(/[.!?]+$/, "").replace(/\s+/g, " ");
  // "um, actually, you can just go ahead and quit, thank you"
  if (/\b(?:you can|you may|go ahead and|please)\s+(?:just\s+)?(?:go ahead and\s+)?(?:quit|exit|close yourself|shut (?:yourself )?down)(?:\s+now)?(?:[,.]?\s*(?:thank you|thanks|please))?$/.test(t)) return true;
  // Misheard "Hey Claude, quit" (log 2026-12-26: "Case Claude quin", "He's hard quilt"): a Claude-ish word + a quit-ish word, nothing else.
  const w = t.replace(/[,.!?']/g, " ").split(/\s+/).filter(Boolean);
  if (w.length <= 4 && w.some((x) => /^(?:quit|quits|quin|quilt|quitt?e?|kwit)$/.test(x)) && w.some((x) => /^(?:claude|claud|clawed|cloud|clod|clad|hard|coast|cost|ghost|toast|coach)$/.test(x))) return true;
  const verb = "(?:quit|exit|close(?: yourself| down)?|shut (?:yourself )?down|shutdown|turn (?:yourself )?off|go to sleep)";
  return new RegExp(`^(?:(?:hey|ok|okay|yo)[, ]+)?(?:claude|coast)(?: agent)?[,.! ]+(?:please )?(?:you can )?${verb}(?: now| please)?$`).test(t) ||
    new RegExp(`^(?:(?:hey|ok|okay)[, ]+)?(?:please )?${verb} (?:claude(?: agent)?|coast|yourself|the agent)(?: now| please)?$`).test(t);
}


// Media players by name, including how speech-to-text tends to hear them ("spot fi", "spotty fy").
const PLAYERS = [
  [/\bspot+(?:\s*i)?\s*(?:fy|fi|fly|five|if?y)\b|\bspotify\b|\bspotty\b/, "spotify", "Spotify"],
  [/\bapple music\b|\bitunes\b/, "music", "Apple Music"],
  [/\byoutube music\b/, "youtube", "YouTube Music"],
  [/\bvlc\b/, "vlc", "VLC"],
  [/\bdeezer\b/, "deezer", "Deezer"],
  [/\btidal\b/, "tidal", "Tidal"],
  [/\bsoundcloud\b/, "soundcloud", "SoundCloud"],
];

/** "pause spotify" -> { type: "appmedia", app: "spotify", action: "pause", label } or null. */
export function parseAppMedia(text) {
  const t = norm(text).replace(/[.!?]/g, " ").replace(/\s+/g, " ").trim();
  if (t.split(" ").length > 10) return null;
  const player = PLAYERS.find(([re]) => re.test(t));
  if (!player) return null;
  let action = null;
  if (/\b(?:pause|stop|freeze|halt)\b/.test(t)) action = "pause";
  else if (/\b(?:resume|unpause|continue|play)\b/.test(t) && !/\bplay\s+(?!(?:it|the music|music|again|my music|spotify)\b)\w+/.test(t.replace(player[0], "spotify"))) action = "play";
  else if (/\b(?:next|skip)\b/.test(t)) action = "next";
  else if (/\b(?:previous|last song|go back|back one)\b/.test(t)) action = "previous";
  if (!action) return null;
  const verb = { pause: "Paused", play: "Playing", next: "Next song on", previous: "Previous song on" }[action];
  return { type: "appmedia", app: player[1], action, label: `${verb} ${player[2]}` };
}


// ---------- dictation: after "write ... in the email", what you say next is typed as it is ----------
/** A request to write what the user is about to say ("write down in the email: Hi Neesh", "type this", "take a note"). */
export function isDictationStart(text) {
  const t = String(text).toLowerCase();
  return /\b(?:write|type|dictate|jot)\s+(?:(?:this|that|it)\s+)?(?:down|in|into|out|on|this|the following|what i say)\b/.test(t)
    || /\b(?:take (?:a |some )?notes?|start dictating|dictation mode|write (?:an? )?(?:email|message|reply|note|text) (?:that says|saying)\s*$)/.test(t)
    || /\bwrite\b[^.?!]*\b(?:email|message|reply|note)\b[^.?!]*[,:]\s*(?:hi|hello|hey|dear)\b/.test(t);
}
/** "done", "that's it", "end of message", "stop dictating" -> stop typing what is heard. */
export function isDictationEnd(text) {
  return /^(?:(?:ok(?:ay)?|alright|and)[,\s]+)?(?:i'?m done|done|that'?s it|that'?s all|end (?:of )?(?:message|email|dictation|note)|stop (?:dictating|typing|writing)|finish(?:ed)?)(?:\s+(?:now|thanks|thank you|dictating))?[.!]*$/i.test(String(text).trim());
}
/** Cleans one dictated sentence: leading fillers out, "new line" -> line break. Returns { text, keys[] } pieces. */
export function dictationPieces(text) {
  let t = String(text).trim().replace(/^(?:(?:uh+|um+|erm|so|okay so)[,\s]+)+/i, "");
  if (/^(?:scratch that|undo that|delete that)[.!]*$/i.test(t)) return [{ keys: "ctrl+z" }];
  const out = [];
  for (const part of t.split(/\b(new (?:line|paragraph))\b[.,]?/i)) {
    if (!part) continue;
    if (/^new line$/i.test(part)) out.push({ keys: "shift+Return" });
    else if (/^new paragraph$/i.test(part)) out.push({ keys: "shift+Return" }, { keys: "shift+Return" });
    else if (part.trim()) out.push({ text: part.trim() + " " });
  }
  return out;
}
