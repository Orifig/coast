// Decides whether something the user said is meant for the assistant.
// Layer 1: wake word / free local commands (instant).
// Layer 2: small local model, Qwen 2.5 1.5B (free, ~0.3 s).
// Layer 3: Claude Haiku 5.5 double-check with recent context (~$0.00005).

import { parseLocalCommand, parseOpenCommand, parseCloseCommand } from "../quick.js";

export const GATE_SYSTEM = `You are the ears of a computer assistant. The microphone is always on, so you hear everything the user says, including conversations with other people and talking to themselves.
Decide if the sentence is a request or question aimed at the computer assistant RIGHT NOW (control apps, music, browser, typing, settings, search, writing, a question the assistant can answer).
Say "no" for chatting with people in the room or on the phone, thinking out loud, plans for later, comments, and requests meant for a person (like passing food).

Examples:
"Open Chrome." -> yes
"Mute the sound." -> yes
"Who won the game last night?" -> yes
"Find my photos from the beach." -> yes
"Type hello world." -> yes
"I'm going to bed soon, babe." -> no
"Maybe I'll check my email later." -> no
"Can you get me some water?" -> no
"That movie was amazing." -> no
"Hold on, I'm on a call." -> no

Answer only yes or no.`;

// "Hey Coast ..." (the app's name since 2026-12-27; misheard as cost/ghost/toast/coach) or the old "Claude ..." / "Hey Claude/Cloud ...".
const WAKE_RE = /^\s*(?:(?:hey|hi|ok|okay|yo)[,\s]+(?:claude|claud|clod|cloud|clawed|claw|clon|clone|klaud|klod|clyde|cloth|plod|blood|claudia|clara|clarke|clark|colin|cleb|clive|clot|clore|clor|claw'd|clawd|clue|claudy|claro|clara|claude's|clod|clau|claw)|(?:he|a|she|hay|eh)\s+(?:clawed|claude|claud)|claude|claud|(?:hey|hi|ok|okay|yo|he|a|hay|eh)[,\s]+(?:coast|coasts|koast|kost|cost|ghost|toast|coats|coach)|coast)\b[,.!?\s]*/i;

/** If the sentence starts with "Claude" / "Hey Claude", return the rest; otherwise null. */
export function stripWakeWord(text) {
  const m = WAKE_RE.exec(text);
  if (!m) return null;
  return text.slice(m[0].length).trim();
}

export function cleanHeard(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

export const CMD_VERBS = "open|close|launch|start|play|pause|stop|go|search|google|find|look|show|write|type|send|reply|email|text|message|make|create|draw|turn|set|put|move|scroll|click|press|read|tell|check|take|add|delete|remove|save|copy|paste|switch|mute|unmute|skip|next|zoom|book|order|buy|call|help|fix|change|explain|summari[sz]e|translate";
const LOOKS_CMD = new RegExp(`(?:^|[.,!?;]\\s*)(?:please\\s+|so\\s+|okay\\s+|ok\\s+|now\\s+|and\\s+|then\\s+)*(?:${CMD_VERBS})\\b|\\b(?:can|could|would|will)\\s+you\\b|\\bi\\s+(?:want|need)\\s+you\\b|\\b(?:whenever|every\\s+time|when)\\s+i\\s+(?:snap|clap|double|whistle|knock)|\\b(?:whenever|every\\s+time)\\s+i\\b|\\b(?:snap|clap)\\b|\\bplease\\b|\\b(?:what|who|where|when|how)\\b.*\\?`, "i");
export function looksLikeCommand(text) { return LOOKS_CMD.test(String(text).trim()); }

// Stricter: the sentence STARTS as a command ("hey, could you open…", "open…", "please write…").
// Used to start a task while the user is still talking, so chatter must not match.
const STARTS_CMD = new RegExp(`^(?:(?:hey|hi|ok|okay|so|alright|um+|uh+|yo|now)[,.!]?\\s+)*(?:(?:claude|coast)[,.!]?\\s+)?(?:(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?|please\\s+|i\\s+(?:want|need)\\s+you\\s+to\\s+|go\\s+ahead\\s+and\\s+|quickly\\s+)?(?:${CMD_VERBS})\\b`, "i");
export function startsLikeCommand(text) { return STARTS_CMD.test(String(text).trim()); }

/** Text that is clearly not worth checking (noise, fillers). */
export function isFiller(text) {
  const t = text.toLowerCase().replace(/[^a-z' ]/g, "").trim();
  if (t.length < 2) return true;
  return /^(?:uh+|um+|hm+|mm+|ah+|oh+|huh|uhhuh|uh huh|mhm|mmhmm|yeah|yep|yes|no|nope|okay|ok|right|sure|thanks|thank you|bye|wow|lol|haha+)$/.test(t);
}

export class LocalGate {
  constructor(modelPath) {
    this.modelPath = modelPath;
    this.ready = null;
  }

  async init() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      const { getLlama, LlamaChatSession } = await import("node-llama-cpp");
      // CPU only and a few threads: keeps the rest of the PC smooth.
      // Windows: CPU only (keeps the laptop responsive). Mac: the only build shipped is Metal (Apple's GPU), and it's fast there.
      const llama = await getLlama({ gpu: process.platform === "darwin" ? "metal" : false });
      this.grammar = await llama.createGrammar({ grammar: 'root ::= "yes" | "no"' });
      const model = await llama.loadModel({ modelPath: this.modelPath });
      const os = await import("node:os");
      const threads = Math.max(2, Math.min(4, Math.floor(os.cpus().length / 2)));
      const ctx = await model.createContext({ contextSize: 1024, threads });
      this.session = new LlamaChatSession({ contextSequence: ctx.getSequence(), systemPrompt: GATE_SYSTEM });
      await this.ask("Hello.");
    })();
    return this.ready;
  }

  async lastWasNo() { return !!this.lastNo; }

  /** One question at a time: overlapping prompts on one session mix up its answers. */
  ask(text) {
    const run = async () => {
      const a = await this.session.prompt(`"${text}"`, { grammar: this.grammar, maxTokens: 2 });
      this.session.resetChatHistory();
      this.lastNo = a.trim() !== "yes";
      return !this.lastNo;
    };
    const p = (this.lock ?? Promise.resolve()).then(run, run);
    this.lock = p.catch(() => {});
    return p;
  }
}

const HAIKU = "claude-haiku-5-5";
const HAIKU_PRICE = { input: 0.1, output: 0.5 };

/** Ask Haiku whether the latest sentence is for the assistant, given what was said just before. */
export async function haikuConfirm(client, text, recent) {
  const context = recent.length
    ? recent.map((r) => `- ${r}`).join("\n")
    : "(nothing)";
  const msg = await client.messages.create({
    model: HAIKU,
    max_tokens: 16,
    thinking: { type: "disabled" },
    system:
      "An always-on microphone hears everything near a computer. Decide if the LATEST sentence is an instruction or question for the computer assistant to act on now. " +
      "Answer \"no\" if it is part of a conversation with another person, talking to oneself, a plan for later, song lyrics, TV/video audio, or meant for a human. Reply with exactly yes or no.",
    messages: [{
      role: "user",
      content: `Said in the last minute, before the latest sentence:\n${context}\n\nLATEST sentence: "${text}"\n\nIs the latest sentence for the computer assistant? yes or no`,
    }],
  }, { timeout: 5000, maxRetries: 0 });
  const answer = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim().toLowerCase();
  const u = msg.usage ?? {};
  const cost = ((u.input_tokens ?? 0) * HAIKU_PRICE.input + (u.output_tokens ?? 0) * HAIKU_PRICE.output) / 1e6;
  return { yes: answer.startsWith("yes"), cost };
}

/**
 * Full decision for one heard sentence.
 * @returns {{ accept: boolean, text: string, via: string, cost: number }}
 */
export async function decide(heard, { localGate, client, recent = [], useHaiku = true, inConversation = false }) {
  const text = cleanHeard(heard);
  if (!text || isFiller(text)) return { accept: false, text, via: "filler", cost: 0 };

  const afterWake = stripWakeWord(text);
  if (afterWake !== null) {
    return afterWake ? { accept: true, text: afterWake, via: "wake word", cost: 0 } : { accept: false, text, via: "wake word only", cost: 0 };
  }
  if (parseLocalCommand(text) || parseOpenCommand(text) || parseCloseCommand(text)) return { accept: true, text, via: "instant", cost: 0 };

  let localYes = null;
  if (localGate) {
    const yes = (localYes = await localGate.ask(text));
    // The small local model sometimes says "no" to real commands: anything that
    // sounds like an instruction gets a second opinion from Haiku instead of being dropped.
    if (!yes && !(useHaiku && client && (looksLikeCommand(text) || inConversation))) return { accept: false, text, via: "local", cost: 0 };
  }
  // Local model says yes AND it clearly sounds like an instruction: no need to wait for Haiku.
  if (localYes && /\b(?:can|could|would|will)\s+you\b|\bplease\b|\bi\s+(?:want|need)\s+you\b/i.test(text)) return { accept: true, text, via: "local+command", cost: 0 };
  if (useHaiku && client) {
    try {
      const r = await haikuConfirm(client, text, recent);
      return { accept: r.yes, text, via: "haiku", cost: r.cost };
    } catch {
      // If the double-check fails (offline etc.), trust the local model.
      return { accept: true, text, via: "local (haiku unavailable)", cost: 0 };
    }
  }
  return { accept: true, text, via: "local", cost: 0 };
}
