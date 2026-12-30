// Task stack: a new, different command while a task runs pauses that task, runs the new one, then goes back to it
// (newest first). "Make it red" is a correction and stays with the running task. In memory only.
// Idea from BUA Dive (MIT, github.com/AliSharjeell/BUADive, crates/buadive-agent/src/agenda.rs); our own, much simpler code.

import { startsLikeCommand, stripWakeWord } from "./voice/gate.js";

const FILLER = /^(?:(?:hey|hi|ok|okay|alright|all right|so|um+|uh+|oh|now|then|please|great|cool|nice|right)[\s,.!]+)+/i;
const clean = (t) => String(t ?? "").trim().replace(/[’‘]/g, "'").replace(FILLER, "").trim();

/** "scratch that" -> "scratch"; "don't do the previous task" -> "drop-previous"; else null. Also returns what follows ("scratch that, open Paint"). */
export function controlPhrase(text) {
  const orig = clean(stripWakeWord(text) ?? text), t = orig.toLowerCase();
  const drop = /\b(?:don'?t|do not|no need to|never ?mind|forget|skip|drop|cancel|stop)\b(?:\s+(?:do|doing|about|with))?\s+(?:the\s+|that\s+|my\s+)?(?:previous|other|last|earlier|first|old|paused)\s+(?:task|one|thing|job|request)\b/;
  if (drop.test(t)) return { kind: "drop-previous", rest: "" };
  const m = /^(?:(?:no|actually|wait)[\s,]+)*(?:scratch (?:that|this)|forget (?:this|the current) (?:one|task)|drop (?:that|this)(?: one)?|don'?t do (?:that|this|it) any ?more|cancel this one)\b[\s,.!]*(?:(?:and|instead|then)\s+)*(.*)$/.exec(t);
  if (m) return { kind: "scratch", rest: orig.slice(m[0].length - m[1].length).replace(/[.!]+$/, "").trim() };
  return null;
}

// Words that tie a sentence to the task already running ("make IT red", "search for THAT", "do it in French INSTEAD").
const REFERS = /\b(?:it|its|it's|that|this|them|those|these|there|here|instead|too|as well|again|same|first one|second one|one of)\b/i;
// Sentences that adjust the running task rather than starting another one.
const ADJUSTS = /^(?:no|nope|not|actually|wait|instead|and|also|plus|then|but|make|change|use|try|keep|i said|i meant|i mean|rather|more|less|bigger|smaller|faster|slower|louder|quieter|yes|yeah|yep|ok|okay|sure|just|only|with|without|in|on|at|for|to|from|by|the|a|an|like|so)\b/i;
// What a separate task usually starts with.
const NEW_VERB = /^(?:(?:can|could|would|will) you\s+(?:please\s+)?|please\s+|go ahead and\s+)?(?:open|launch|start|play|search|google|look up|find|show me|write|send|email|text|message|book|order|buy|check|go to|navigate to|visit|turn on|turn off|set|create|draw|read|tell me|what's|what is|how)\b/i;

/**
 * Is this a NEW, different task (pause the running one) rather than more words for it?
 * rt = the router's { route, p } (or null); sinceStartMs = how long the running task has been going.
 */
export function isNewTask(text, rt, { sinceStartMs = Infinity, sinceAddedMs = Infinity } = {}) {
  const t = clean(stripWakeWord(text) ?? text);
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 25) return false;
  if (sinceStartMs < 4000 || sinceAddedMs < 2500) return false; // still the rest of the sentence that started it
  if (ADJUSTS.test(t) || REFERS.test(t)) return false;
  if (!NEW_VERB.test(t) || !startsLikeCommand(t)) return false;
  if (rt) return ["big", "web"].includes(rt.route) && rt.p >= 0.7;
  return stripWakeWord(text) !== null; // no router: only when clearly said to Coast ("Hey Coast, open Calculator")
}

export class TaskStack {
  constructor(max = 5) { this.max = max; this.items = []; }
  get size() { return this.items.length; }
  top() { return this.items.at(-1) ?? null; }
  push(task) { this.items.push(task); while (this.items.length > this.max) this.items.shift(); }
  pop() { return this.items.pop() ?? null; }
  clear() { const n = this.items.length; this.items = []; return n; }
}

/** The note that goes with a resumed task. */
export function resumeNote(task, whatInBetween = "") {
  const did = (task.did ?? []).filter((d) => !/^(?:Thinking|Looking at the screen)/i.test(d)).slice(-8);
  return `\n\n(Resuming a paused task: you paused it${whatInBetween ? ` to do "${whatInBetween}" for the user, which is finished now` : " for something else, which is finished now"}. ` +
    (did.length ? `Before the pause you already did: ${did.join("; ")}. ` : "") +
    "Take a fresh look at the screen first: the other task may have opened windows or tabs, so switch back to the right one if needed. Continue from where it was; don't redo what's done or open the same addresses again.)";
}
