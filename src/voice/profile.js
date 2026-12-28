// "Train to my voice": the user reads a few sentences; we learn, all on this computer:
//  - how loud they talk  -> mic sensitivity
//  - what they say vs what we heard -> personal fixes ("validi" -> "Vivaldi"), applied to everything heard later

const BASE_SENTENCES = [
  "Hey, could you open up my browser?",
  "Open Spotify and play my liked songs.",
  "Never mind, close it.",
  "Search YouTube for how to make pasta carbonara.",
  "Write an email to my dad saying I'll be home at seven.",
  "Turn the volume down a little.",
  "Move this window to the left side of the screen.",
  "What's the weather tomorrow?",
];

/** Ten sentences: the base ones plus two that use apps this person actually has. */
export function trainingSentences(appNames = []) {
  const common = new Set(["spotify", "settings", "calculator", "notepad", "file explorer", "photos", "camera"]);
  const picks = appNames
    .map((a) => String(a).trim())
    .filter((a) => a.length >= 3 && a.length <= 24 && /^[\w .'+-]+$/.test(a) && !common.has(a.toLowerCase()))
    .slice(0, 40);
  const shuffled = picks.sort(() => Math.random() - 0.5);
  const extra = [];
  if (shuffled[0]) extra.push(`Open ${shuffled[0]}, please.`);
  if (shuffled[1]) extra.push(`Switch to ${shuffled[1]} and make it full screen.`);
  while (extra.length < 2) extra.push(extra.length ? "Go to Vivaldi and open a new tab." : "Open Discord, please.");
  return [...BASE_SENTENCES.slice(0, 2), extra[0], ...BASE_SENTENCES.slice(2, 6), extra[1], ...BASE_SENTENCES.slice(6)];
}

const norm = (w) => w.toLowerCase().replace(/[^a-z0-9']/g, "");
const words = (t) => String(t).split(/\s+/).filter((w) => norm(w));

/** Word alignment (edit distance). Returns [{ref, hyp}] pairs; ref or hyp may be null. */
export function alignWords(refText, hypText) {
  const r = words(refText), h = words(hypText);
  const n = r.length, m = h.length;
  const d = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (norm(r[i - 1]) === norm(h[j - 1]) ? 0 : 1));
  const out = [];
  let i = n, j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && d[i][j] === d[i - 1][j - 1] + (norm(r[i - 1]) === norm(h[j - 1]) ? 0 : 1)) { out.push({ ref: r[i - 1], hyp: h[j - 1] }); i--; j--; }
    else if (j > 0 && d[i][j] === d[i][j - 1] + 1) { out.push({ ref: null, hyp: h[j - 1] }); j--; }
    else { out.push({ ref: r[i - 1], hyp: null }); i--; }
  }
  return out.reverse();
}

export function wordErrors(refText, hypText) {
  return alignWords(refText, hypText).filter((p) => !p.ref || !p.hyp || norm(p.ref) !== norm(p.hyp)).length;
}

// Short everyday words: never "fix" these, they're too easy to get wrong in the other direction.
const SKIP = new Set("a an the to and or of on in at it is i my me you your up for be with this that so no yes do go".split(" "));

/**
 * Learn fixes from [{ref, hyp}] sentence pairs. Only names and longer words, never tiny everyday words.
 * Handles one heard word for one said word ("validi" -> "Vivaldi") and two heard words for one ("you tube" -> "YouTube").
 */
// Real everyday words are never rewritten (a training once learned "model" -> "email", "return" -> "1Password", "light" -> "liked").
const COMMON = new Set(("light like liked model email return little below above open close play pause stop next back go see show find book "
  + "room rooms hotel flight date dates time today tomorrow night week month year new old good great nice best five star stars two three four "
  + "one first last more less bit up down left right top bottom page tab window screen browser music song video search type write send read "
  + "make take get give want need help start end call mail message text word words name home work school day morning evening yes no okay "
  + "please thanks thank sorry can could would will just also then now here there this that these those what when where which who how why "
  + "price prices cheap expensive suite king queen bed beds view sea pool book booking check in out for with from to at on of by and or but "
  + "the a an my your our their his her its me you we they it is are was were be been have has had do does did not all any some many much").split(/\s+/));

/** A learned fix is only kept if the heard word isn't a real everyday word and looks like what was said (a mishearing, not a swap). */
export function isSafeFix(heard, said) {
  const h = String(heard).toLowerCase(), w = String(said).toLowerCase();
  if (!h || !w) return false;
  if (!h.includes(" ") && COMMON.has(h)) return false;
  const a = h.replace(/[^a-z0-9]/g, ""), b = w.replace(/[^a-z0-9]/g, "");
  if (a === b) return true; // "you tube" -> "YouTube"
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return 1 - d[a.length][b.length] / Math.max(a.length, b.length) >= 0.5;
}
export function safeFixes(fixes = {}) {
  return Object.fromEntries(Object.entries(fixes || {}).filter(([k, v]) => isSafeFix(k, v)));
}

export function learnCorrections(pairs, existing = {}) {
  const fixes = { ...existing };
  for (const { ref, hyp } of pairs) {
    if (!ref || !hyp) continue;
    const al = alignWords(ref, hyp);
    for (let k = 0; k < al.length; k++) {
      const p = al[k], next = al[k + 1];
      // same, aligned the other way round: extra heard word first, then the substitution
      if (!p.ref && p.hyp && next?.ref && next.hyp && norm(next.ref) === norm(p.hyp) + norm(next.hyp)) {
        fixes[`${norm(p.hyp)} ${norm(next.hyp)}`] = clean(next.ref);
        k++;
        continue;
      }
      if (!p.ref || !p.hyp) continue;
      const said = norm(p.ref), heard = norm(p.hyp);
      // one said word heard as two ("YouTube" -> "you tube", "Vivaldi" -> "vi valdi")
      if (next && !next.ref && next.hyp && said === heard + norm(next.hyp)) {
        fixes[`${heard} ${norm(next.hyp)}`] = clean(p.ref);
        k++;
        continue;
      }
      if (said === heard || SKIP.has(said) || SKIP.has(heard)) continue;
      const isName = /^[A-Z]/.test(p.ref.replace(/^[^A-Za-z]+/, "")) && k > 0; // capitalised mid-sentence = a name
      if (!isName && said.length < 5) continue;
      if (/^\d+$/.test(heard) || /^\d+$/.test(said)) continue; // "7" vs "seven" is fine
      if (isSafeFix(heard, clean(p.ref))) fixes[heard] = clean(p.ref);
    }
  }
  return safeFixes(fixes);
}
const clean = (w) => w.replace(/^[^\w']+|[^\w']+$/g, "");

/** Apply learned fixes to a heard sentence (whole words, case-insensitive, keeps punctuation). */
export function applyCorrections(text, fixes) {
  if (!fixes || !text) return text;
  const keys = Object.keys(fixes);
  if (!keys.length) return text;
  let out = String(text);
  // two-word fixes first
  for (const k of keys.filter((k) => k.includes(" "))) {
    const [a, b] = k.split(" ");
    out = out.replace(new RegExp(`\\b${esc(a)}[\\s,]+${esc(b)}\\b`, "gi"), fixes[k]);
  }
  out = out.replace(/[A-Za-z0-9']+/g, (w) => {
    const f = fixes[w.toLowerCase()];
    return f && !f.includes(" ") ? f : w;
  });
  return out;
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Mic sensitivity from how loud the person's sentences were (peak 0..1 before any boost). */
export function suggestSensitivity(peaks, current = 1.5) {
  const p = peaks.filter((x) => x > 0.005).sort((a, b) => a - b);
  if (!p.length) return current;
  const median = p[Math.floor(p.length / 2)];
  const target = 0.45; // comfortable level for the speech detector
  const s = current * (target / median);
  // Never below 1.25: turning the mic down (0.5 once) made sentences arrive in broken pieces.
  return Math.round(Math.min(3, Math.max(1.25, s)) * 4) / 4; // the slider's 0.25 steps
}
