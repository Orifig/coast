// Three-word steering: while the user is still talking, the live words (Nemotron on this PC) go into the task that
// this sentence started, about every 3 new words ("open youtube and" -> start; "... go to mrbeast" -> steer).
// The final transcript replaces the partial versions. Holds lead-ins like "can you open" until a destination appears.
// Idea from BUA Dive (MIT, github.com/AliSharjeell/BUADive, crates/buadive-voice/src/steerer.rs); our own, simpler code.

import { startsLikeCommand } from "./voice/gate.js";

export const STRIDE = 3;
const norm = (w) => String(w).toLowerCase().replace(/[^a-z0-9']/g, "");
export const wordsOf = (t) => String(t ?? "").trim().split(/\s+/).filter(Boolean);

/** How many words two word lists share at the start (ignoring case and punctuation). */
export function commonPrefix(a, b) {
  let n = 0;
  while (n < a.length && n < b.length && norm(a[n]) && norm(a[n]) === norm(b[n])) n++;
  return n;
}

export class Steerer {
  constructor(stride = STRIDE) { this.stride = stride; this.reset(); }
  reset() { this.prev = []; this.sent = []; this.tried = 0; }

  /** A new live hypothesis. Returns the settled words: the ones two updates in a row agree on. */
  feed(text) {
    const cur = wordsOf(text);
    const n = commonPrefix(this.prev, cur);
    this.prev = cur;
    return cur.slice(0, n);
  }

  /** Not started yet: worth asking "is this a task?" now? (every ~3 new settled words, or as soon as a destination shows up) */
  dueStart(settled, destination = false) {
    if (settled.length < 2 || settled.length <= this.tried) return false;
    if (!(destination || settled.length >= this.tried + this.stride || this.tried === 0)) return false;
    this.tried = settled.length;
    return true;
  }

  /** Started: send the sentence so far? (every ~3 new words, or at once when earlier words changed: "go to X" -> "go to Excalidraw") */
  dueSteer(settled, flush = false) {
    if (!settled.length) return false;
    const lcp = commonPrefix(this.sent, settled);
    // A word was re-heard differently ("go to X" -> "go to Excalidraw"), not just cut short ("mrbeast" -> "mr").
    if (lcp < this.sent.length && settled.length >= this.sent.length - 1 && settled[lcp] && !norm(this.sent[lcp]).startsWith(norm(settled[lcp]))) return true;
    if (lcp < this.sent.length) return false; // a shorter, older hypothesis: ignore
    return flush ? settled.length > this.sent.length : settled.length >= this.sent.length + this.stride;
  }

  markSent(words) { this.sent = [...words]; }
  sentText() { return this.sent.join(" "); }
}

const FILLER_WORDS = new Set(["hey", "hi", "ok", "okay", "so", "um", "uh", "umm", "uhh", "alright", "please", "can", "could", "would", "will", "you", "i", "want", "need", "to", "like", "just", "now", "go", "ahead", "and", "coast", "claude", "me", "for", "quickly", "the", "a", "an", "my", "up", "some"]);
const VERBS = new Set(["open", "launch", "start", "play", "search", "google", "find", "look", "show", "write", "type", "send", "book", "order", "buy", "check", "draw", "make", "create", "go", "visit", "navigate", "close", "turn", "set", "read", "tell", "get"]);

/** "Can you open", "please find me", "I want to", "open up my": a start with no object yet (hold it). */
export function isLeadIn(text) {
  const w = wordsOf(text).map(norm).filter(Boolean);
  const meaningful = w.filter((x) => !FILLER_WORDS.has(x));
  if (!meaningful.length) return true;
  return meaningful.length === 1 && VERBS.has(meaningful[0]);
}

const SITES = /\b(?:youtube|google|gmail|spotify|netflix|amazon|maps|wikipedia|chatgpt|reddit|twitter|instagram|facebook|linkedin|whatsapp|github|excalidraw|calculator|notepad|paint|word|excel|powerpoint|outlook|teams|zoom|slack|discord|settings|chrome|edge|firefox|safari|vivaldi|finder|calendar|photos|music)\b/i;
/** A clear destination: "open YouTube", "go to amazon.com", "search Spotify for…", "on Google Maps". resolve(name) may look up installed apps. */
export function hasDestination(text, resolve = () => null) {
  const t = String(text ?? "");
  if (/\b[a-z0-9-]+\.(?:com|org|net|io|co|ai|dev|app|il|uk|de)\b/i.test(t)) return true;
  const m = /\b(?:open|launch|start|go to|visit|navigate to|search|google|look up|play|on|in)\s+(?:up\s+)?(?:my\s+|the\s+|a\s+)?([a-z0-9][\w'-]*)/i.exec(t);
  if (!m) return false;
  const obj = m[1];
  if (FILLER_WORDS.has(norm(obj))) return false;
  return SITES.test(obj) || !!resolve(obj);
}

/**
 * Long speech that never addresses the assistant: a YouTube narrator, a podcast, a TV, a monologue in the room.
 * (A real Mac log had a 16 s YouTube monologue routed as "big".) addressed = "Hey Coast…" was said.
 */
export function isMonologue(text, { addressed = false } = {}) {
  const t = String(text ?? "");
  if (addressed || wordsOf(t).length < 30) return false;
  if (startsLikeCommand(t)) return false;
  if (/\b(?:can|could|would|will) you\b|\bplease\b|\bi (?:want|need) you\b|\bfor (?:me|us)\b|\b(?:hey|ok|okay) (?:coast|claude)\b/i.test(t)) return false;
  // "…something Italian around 8, find us a table": the ask often comes at the end of a long sentence.
  const tail = wordsOf(t).slice(-12).join(" ");
  return !/\b(?:find|book|open|search|show|get|reserve|order|play|send|write|look up|check)\s+(?:me|us|a|an|the|my|some)\b/i.test(tail);
}

/** What the running task is told while the user is still talking / once they finished. */
export function steerNote(text, final) {
  return final
    ? `(The user finished the sentence. The full request is: "${text}". It replaces the partial versions you got before; don't redo what's done.)`
    : `(The user is still talking. Their sentence so far: "${text}". If the newer words change or add to the request, follow them; don't redo what's done.)`;
}
