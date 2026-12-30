// "What does this mean?" about whatever is under the mouse pointer.
// Where the real pointer is + the control under it (Windows UI Automation / Mac Accessibility: its name and help text)
// + a picture of the area around it -> one quick Haiku answer in the answer card. No clicking, nothing changes on screen.
// Idea from BUA Dive (MIT, github.com/AliSharjeell/BUADive, "Ask about something under your pointer"); our own code.

const LEAD = /^(?:(?:hey|hi|ok|okay|so|um+|uh+|and|now|wait|hmm+|claude|coast)[\s,.!]+)*/i;
const THING = "(?:button|icon|thing|setting|option|word|error|warning|message|symbol|sign|menu|link|box|toggle|switch|one|part|bit|field|number|label|tab)";
const Q = new RegExp(
  "^(?:(?:can|could) you (?:please )?(?:tell me |explain )?)?(?:please )?" +
  "(?:what(?:'s| is| does| do)?|explain|what am i)\\s+" +
  `(?:(?:this|that)(?:\\s+${THING})?(?:\\s+(?:mean|means|do|does|say|for|called|about))?` +
  "|(?:pointing at|pointing to|hovering over|hovering on)" +
  "|(?:under|by|next to) (?:my|the) (?:mouse|cursor|pointer))" +
  "(?:\\s+(?:here|right here|for me|mean|exactly))?[\\s?.!]*$", "i");

/** "What does this mean?", "what's this button?", "Hey Claude, what is this?", "what am I pointing at" */
export function isPointerQuestion(text) {
  const t = String(text ?? "").trim().replace(/[’‘]/g, "'").replace(LEAD, "");
  return t.length > 0 && t.split(/\s+/).length <= 9 && Q.test(t);
}

/** A short description of the control for the model (no values from password fields: the helper never reads them). */
export function describeElement(el) {
  if (!el || !(el.name || el.help || el.type)) return "(no information about the item under the pointer: use the picture)";
  const parts = [];
  if (el.type) parts.push(`type: ${el.type}`);
  if (el.name) parts.push(`label: "${String(el.name).slice(0, 200)}"`);
  if (el.help) parts.push(`help text: "${String(el.help).slice(0, 300)}"`);
  if (el.value && el.value !== el.name) parts.push(`value: "${String(el.value).slice(0, 120)}"`);
  if (el.parent) parts.push(`inside: "${String(el.parent).slice(0, 120)}"`);
  if (el.app) parts.push(`app: ${el.app}`);
  return parts.join("; ");
}

export const POINTER_SYSTEM = "You explain what is under the user's mouse pointer on their computer. You get a picture of the area around the pointer " +
  "(the pointer's position in the picture is given) and, when available, the label and help text of the item under it from the operating system. " +
  "Answer the user's question in one to three short, plain sentences (it may be read aloud): what it is and what it does or means. " +
  "If it's a word, abbreviation or error message, explain it simply. If you can't tell exactly, say what it most likely is. No markdown.";

/**
 * io: { cursor() -> {x,y}, uiAt(x,y) -> element, crop(x,y) -> { data (base64 png), px, py, w, h }, ask(params) -> message }
 * Returns { text, el, usage, ms: { look, model } }.
 */
export async function explainPointer(question, io, { model = "claude-haiku-5-5", timeoutMs = 1500 } = {}) {
  const t0 = performance.now();
  const p = await io.cursor();
  const [el, crop] = await Promise.all([
    Promise.race([io.uiAt(p.x, p.y).catch(() => null), new Promise((r) => setTimeout(() => r(null), timeoutMs))]),
    io.crop(p.x, p.y),
  ]);
  const look = Math.round(performance.now() - t0);
  const t1 = performance.now();
  const msg = await io.ask({
    model, max_tokens: 300, thinking: { type: "disabled" }, system: POINTER_SYSTEM,
    messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: "image/png", data: crop.data } },
      { type: "text", text: `The user is pointing at something and asked: "${String(question).slice(0, 200)}"\nThe mouse pointer is at (${crop.px}, ${crop.py}) in this ${crop.w}x${crop.h} picture (a crop of their screen around the pointer).\nThe item under the pointer: ${describeElement(el)}` },
    ] }],
  });
  const text = (msg.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join(" ").trim() || "I couldn't tell what that is.";
  return { text, el, point: p, usage: msg.usage ?? {}, ms: { look, model: Math.round(performance.now() - t1) } };
}
