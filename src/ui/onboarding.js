// Coast welcome tour.
// Act 1: real 4K footage of Amalfi (Pexels), vivid grade, music "Rainbows" (Kevin MacLeod) all the way through.
//        The Coast logo rises out of the middle of the sea spinning very fast, shoots straight up, and slows
//        down until it rests perfectly still where the Coast mark lives.
// Act 2: the mark opens into a guide (key, mic test, three tries, essentials) in a small window of its own.
const $ = (id) => document.getElementById(id);
const A = window.agent;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

let geo = { dotX: innerWidth / 2, dotY: 36, lowEnd: false, film: "media/intro.mp4" };

// Film times (s). The music runs under all of it.
const T = { title: 3.0, titleOut: 6.6, emerge: 14.8, flight: 4.0, dissolve: 1.4 };
const SEA = { x: 0.585, y: 0.84 }; // open water between the boats, in film coordinates

// =====================================================================================
// sound: the film carries the music + waves; here only a soft chime and the quiet waves under the guide
// =====================================================================================
const Sound = {
  ctx: null, out: null, on: true, waves: null,
  init() { try { this.ctx = new AudioContext(); this.out = this.ctx.createGain(); this.out.connect(this.ctx.destination); } catch {} },
  chime(freqs = [1174.66, 1479.98], vol = 0.025) {
    if (!this.ctx || !this.on) return;
    const c = this.ctx;
    freqs.forEach((f, i) => {
      const t = c.currentTime + i * 0.09, o = c.createOscillator(), g = c.createGain();
      o.type = "sine"; o.frequency.value = f; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0005, t + 2.4);
      o.connect(g); g.connect(this.out); o.start(t); o.stop(t + 2.5);
    });
  },
  startWaves() {
    const a = new Audio("media/waves.m4a"); a.loop = true; a.volume = 0; a.play().catch(() => {});
    this.waves = a; let v = 0; const up = setInterval(() => { v = Math.min(0.3, v + 0.015); a.volume = this.on ? v : 0; if (v >= 0.3) clearInterval(up); }, 150);
  },
  toggle() {
    this.on = !this.on;
    if (!GUIDE) film.muted = !this.on;
    if (this.waves) this.waves.volume = this.on ? 0.3 : 0;
    return this.on;
  },
  stop() {
    for (const a of [this.waves, GUIDE ? null : film]) { if (!a) continue; let v = a.volume; const dn = setInterval(() => { v -= 0.04; if (v <= 0) { a.pause(); clearInterval(dn); } else a.volume = v; }, 60); }
    if (this.ctx) setTimeout(() => this.ctx?.close(), 1500);
  },
};

// =====================================================================================
// Act 1 · the film and the Coast logo: it rises out of the middle of the sea spinning very fast, shoots straight
// up, and slows down until it rests perfectly still where the Coast mark lives
// =====================================================================================
const GUIDE = new URLSearchParams(location.search).get("view") === "guide"; // this page as the guide's own window
const film = $("film"), stage = $("stage"), orb = $("orb"), fx = $("motes"), above = $("above");
let introDone = false, startedAt = null, fctx = null, landed = false;
const easeOutQuart = (t) => 1 - Math.pow(1 - t, 4);
const SPIN = 360 * 12; // total turns (a multiple of 90: the mark is four-fold symmetric, so it lands upright)

function seaOnScreen() { // the film is shown "cover": scaled and cropped
  const vw = film.videoWidth || 3840, vh = film.videoHeight || 2160;
  const s = Math.max(innerWidth / vw, innerHeight / vh);
  return { x: geo.dotX, y: (innerHeight - vh * s) / 2 + SEA.y * vh * s, s: Math.min(innerWidth, innerHeight * 16 / 9) / 1920 };
}
function sizeFx() { fx.width = innerWidth * devicePixelRatio; fx.height = innerHeight * devicePixelRatio; fx.style.width = innerWidth + "px"; fx.style.height = innerHeight + "px"; fctx = fx.getContext("2d"); fctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0); }

function waterGlow(P, a) { // a soft glow on the water where it comes out
  if (!fctx) return;
  fctx.clearRect(0, 0, innerWidth, innerHeight);
  if (a < 0.01) return;
  const w = 140 * Math.max(0.8, P.s), g = fctx.createRadialGradient(P.x, P.y, 0, P.x, P.y, w);
  g.addColorStop(0, `rgba(235,255,250,${0.45 * a})`); g.addColorStop(1, "rgba(108,197,184,0)");
  fctx.save(); fctx.translate(P.x, P.y); fctx.scale(1, 0.3); fctx.translate(-P.x, -P.y);
  fctx.fillStyle = g; fctx.beginPath(); fctx.arc(P.x, P.y, w, 0, Math.PI * 2); fctx.fill(); fctx.restore();
}

function frame(now) {
  if (introDone) return;
  const t = film.currentTime || 0, P = seaOnScreen();
  $("title").classList.toggle("on", t > T.title && t < T.titleOut);
  if (t >= T.emerge && startedAt === null) { startedAt = now; above.style.clipPath = `inset(0 0 ${Math.max(0, innerHeight - P.y)}px 0)`; }
  if (startedAt !== null) {
    const k = clamp((now - startedAt) / 1000 / T.flight);
    // rises out of the water slowly (already spinning), then shoots straight up and glides to a stop at the top
    const E = 0.16; // share of the flight spent coming out of the water
    const y = k < E ? lerp(P.y + 22, P.y - 46, ease(k / E)) : lerp(P.y - 46, geo.dotY, easeOutQuart((k - E) / (1 - E)));
    const ang = SPIN * (1 - Math.pow(1 - k, 3));                // very fast spin that winds down to perfectly still
    const spd = 3 * SPIN * Math.pow(1 - k, 2) / T.flight;       // degrees per second, for the motion blur
    const sc = k < E ? lerp(1.2, 3.0, ease(k / E)) : lerp(3.0, 1, easeOutQuart((k - E) / (1 - E)));
    orb.style.opacity = String(Math.min(1, k / 0.05));
    orb.style.transform = `translate(${geo.dotX}px, ${y}px) rotate(${ang}deg) scale(${sc})`;
    orb.style.filter = `blur(${Math.min(2.2, spd / 2200).toFixed(2)}px) drop-shadow(0 0 ${lerp(16, 6, k).toFixed(1)}px rgba(143,214,203,0.85))`;
    if (k > E) above.style.clipPath = "none"; // clear of the water
    waterGlow(P, Math.max(0, 1 - k * 4));
    if (k > 0.5 && !stage.dataset.fading) { stage.dataset.fading = "1"; stage.style.transition = `opacity ${T.dissolve}s ease`; stage.style.opacity = "0"; }
    if (k >= 1) { arrive(); return; }
  }
  requestAnimationFrame(frame);
}

function arrive() {
  introDone = true;
  fctx?.clearRect(0, 0, innerWidth, innerHeight);
  A.tourIsland?.(true); // the real Coast mark appears exactly under it, then the spinning one hands over
  const ring = $("ring"); ring.style.left = `${geo.dotX}px`; ring.style.top = `${geo.dotY}px`; ring.classList.add("go");
  orb.style.filter = "none";
  setTimeout(() => { orb.style.transition = "opacity 0.6s ease"; orb.style.opacity = "0"; }, 500);
  Sound.chime();
  setTimeout(() => { stage.style.display = "none"; }, 2000); // the music keeps playing and fades on its own
  document.body.classList.remove("intro");
  setTimeout(() => A.tourGuide?.(), 700); // the guide opens in its own window right under the mark
}

function skipIntro() {
  if (introDone || startedAt !== null) return;
  if (film.readyState >= 1 && film.duration) film.currentTime = Math.min(T.emerge - 0.3, film.duration - 0.1);
  else arriveFallback();
  $("veil").style.opacity = "0";
}
function arriveFallback() { // no film (missing/failed): straight to the logo and the guide
  if (introDone || startedAt !== null) return;
  startedAt = performance.now();
  stage.style.transition = "opacity 0.6s"; stage.style.opacity = "0";
  requestAnimationFrame(frame);
}

// =====================================================================================
// Act 2 · the guide
// =====================================================================================
const panel = $("panel"), steps = [...document.querySelectorAll(".step")], dots = [...$("dots").children];
let cur = 0;

function placePanel() {
  panel.style.left = `${Math.round(geo.dotX - 230)}px`;
  panel.style.top = `${Math.round(geo.dotY - 28)}px`;
}
// After it opens, the guide moves into a small window of exactly its own size: no full-screen window over the desktop
// (live wallpapers paused under it, and clicks sometimes fell through).
const M = 30; // room for the shadow
let compact = false, curH = 0;
function wantH() { return panel.querySelector(".bar").offsetHeight + steps[cur].offsetHeight; }
function fit() {
  requestAnimationFrame(async () => {
    const h = wantH();
    if (GUIDE) { // the guide's own window follows the content
      if (h > curH) await A.tourCompact?.({ h });
      panel.style.height = `${h}px`;
      if (h < curH) setTimeout(() => { if (wantH() === h) A.tourCompact?.({ h }); }, 450);
      curH = h;
      setTimeout(() => { if (wantH() !== curH) fit(); }, 160); // re-measure once the layout has settled
      return;
    }
    panel.style.height = `${h}px`; curH = h;
  });
}
function openPanel() {
  placePanel();
  panel.style.height = "56px";
  panel.classList.remove("closed");
  setTimeout(() => { panel.style.top = `${Math.round(geo.dotY + 40)}px`; go(0); }, 60);
  setTimeout(goCompact, 1000);
}
async function goCompact() {
  if (compact || !A.tourCompact) return;
  const r = panel.getBoundingClientRect(), h = wantH();
  panel.style.visibility = "hidden";
  await A.tourCompact({ x: Math.round(r.left) - M, y: Math.round(r.top) - M, w: Math.round(r.width) + 2 * M, h: h + 2 * M });
  compact = true; curH = h;
  document.body.classList.add("compact");
  panel.style.transition = "none"; panel.style.left = `${M}px`; panel.style.top = `${M}px`; panel.style.height = `${h}px`;
  requestAnimationFrame(() => { panel.style.visibility = ""; requestAnimationFrame(() => { panel.style.transition = ""; }); });
}
function go(n) {
  n = clamp(n, 0, steps.length - 1);
  steps.forEach((s, i) => s.classList.toggle("on", i === n));
  dots.forEach((d, i) => { d.classList.toggle("on", i === n); d.classList.toggle("done", i < n); });
  cur = n; fit();
  if (GUIDE) A.tourLog?.(`step ${n}`);
  if (n === 1) initKey();
  if (n === 2) startMicTest();
  const inp = steps[n].querySelector("input");
  if (inp && inp.offsetParent) setTimeout(() => inp.focus(), 400);
}
document.querySelectorAll("[data-next]").forEach((b) => b.addEventListener("click", () => go(cur + 1)));
document.querySelectorAll("[data-back]").forEach((b) => b.addEventListener("click", () => go(cur - 1)));
// Tell the app where the guide is, so only it catches clicks (the rest of the screen stays usable).
function reportRect() {
  if (panel.classList.contains("closed")) return A.tourRect?.(null);
  const r = panel.getBoundingClientRect();
  A.tourRect?.({ x: Math.round(r.left) - 4, y: Math.round(r.top) - 4, w: Math.round(r.width) + 8, h: Math.round(r.height) + 8 });
}
setInterval(() => { if (!compact) reportRect(); }, 200);
panel.addEventListener("transitionend", reportRect);
$("close").addEventListener("click", finish);
$("finish").addEventListener("click", finish);
$("sound").addEventListener("click", () => $("sound").classList.toggle("off", !Sound.toggle()));
function finish() {
  Sound.stop();
  A.tourRect?.(null);
  panel.classList.add("closed");
  setTimeout(() => A.onboardingDone(), 700);
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { if (!introDone) skipIntro(); return; }
  if (e.key !== "Enter" || e.repeat || !introDone) return;
  e.preventDefault(); // one Enter = one action
  if (cur === 1 && document.activeElement === $("key")) { checkKey(); return; }
  steps[cur].querySelector(".actions .primary:not(:disabled)")?.click();
});
$("skipIntro").addEventListener("click", skipIntro);

// key
let keyOk = false;
async function initKey() {
  if (keyOk) return;
  const s = await A.getSettings();
  if (s.hasVercelKey) { $("keyHave").classList.remove("hidden"); $("keyForm").classList.add("hidden"); $("keyNext").disabled = false; fit(); }
}
$("keyChange").addEventListener("click", () => { $("keyHave").classList.add("hidden"); $("keyForm").classList.remove("hidden"); $("keyNext").disabled = true; fit(); $("key").focus(); });
$("keyCheck").addEventListener("click", checkKey);
async function checkKey() {
  const k = $("key").value.trim(), m = $("keyMsg");
  if (!k) { m.textContent = "Paste your key first."; m.className = "msg bad"; return; }
  m.textContent = "Verifying…"; m.className = "msg";
  const r = await A.checkKey(k);
  if (r?.ok) {
    keyOk = true;
    m.textContent = `✓ Verified${r.balance != null ? ` · $${Number(r.balance).toFixed(2)} available` : ""}`; m.className = "msg ok";
    $("keyNext").disabled = false;
  } else { m.textContent = r?.error || "That key didn't work. Check that you copied all of it."; m.className = "msg bad"; }
  fit();
}
$("keyNext").addEventListener("click", () => go(2));

// mic
let micTimer = null, micHeard = false;
async function startMicTest() {
  if (micHeard) return;
  await A.onboardListen();
  clearTimeout(micTimer);
  micTimer = setTimeout(() => { if (!micHeard) { $("micHelp").classList.remove("hidden"); $("micNext").disabled = false; fit(); } }, 12000); // never stuck here
}
$("openSettings").addEventListener("click", () => A.openSettings());
$("micNext").addEventListener("click", () => go(3));

// tries
const TRIES = { youtube: /you ?tube/i, close: /\b(close|shut)\b/i, hotel: /\bhotel|paris\b/i };
const done = new Set();
function markTry(text) {
  for (const [id, re] of Object.entries(TRIES)) {
    if (done.has(id) || !re.test(text)) continue;
    if (id === "close" && !done.has("youtube")) continue;
    done.add(id); document.querySelector(`[data-try="${id}"]`).classList.add("done");
    Sound.chime([880 + done.size * 110], 0.02);
    break;
  }
  if (done.size === 3) $("tryNext").textContent = "Continue";
}
$("tryNext").addEventListener("click", () => go(4));

// what the app hears and does
A.onOnboard((ev) => {
  if (ev.type === "speaking") $("micState").parentElement.classList.toggle("hearing", !!ev.on);
  if (ev.type === "heard" && ev.text) {
    if (cur === 2 && introDone) {
      micHeard = true;
      $("micState").textContent = "Got it.";
      $("micHeard").textContent = `“${ev.text}”`; $("micHeard").classList.remove("hidden");
      $("micHelp").classList.add("hidden"); $("micNext").disabled = false; fit();
    }
    if (cur === 3) { $("tryLast").textContent = `Heard: “${ev.text}”`; markTry(ev.text); fit(); }
  }
  if (ev.type === "result" && cur === 3 && ev.text) { $("tryLast").textContent = ev.text; fit(); }
});

// =====================================================================================
// start
// =====================================================================================
(async () => {
  if (GUIDE) { // the guide window: no film, just the guide filling the window
    // diagnostics in Ori's log: does this window get clicks and keys at all?
    const L = (m) => A.tourLog?.(m);
    L(`guide page loaded (${innerWidth}x${innerHeight}, focus=${document.hasFocus()})`);
    let n = 0;
    addEventListener("pointerdown", (e) => { if (n++ < 12) L(`click on ${e.target.id || e.target.className || e.target.tagName} at ${e.clientX},${e.clientY}`); }, true);
    addEventListener("keydown", (e) => { if (n++ < 12) L(e.target.tagName === "INPUT" ? "typing in a text field" : `key ${e.key}`); }, true); // never log what is typed (the key field)
    addEventListener("error", (e) => L(`page error: ${e.message}`));
    document.body.className = "guide";
    introDone = true; // the film ran in the other window
    stage.remove(); $("veil").remove(); $("skipIntro").remove();
    panel.classList.remove("closed");
    try { await document.fonts.ready; } catch {}
    go(0);
    setTimeout(() => Sound.startWaves(), 4500); // quiet real waves once the film's music has faded
    return;
  }
  try { geo = { ...geo, ...(await A.tourGeometry()) }; } catch {}
  if (geo.film && film.getAttribute("src") !== geo.film) film.src = geo.film; // 4K when this PC has it and can play it
  A.tourMouse(true);
  sizeFx(); addEventListener("resize", sizeFx);
  Sound.init();
  film.addEventListener("error", () => arriveFallback());
  film.addEventListener("playing", () => { setTimeout(() => { $("veil").style.opacity = "0"; }, 60); });
  try { await film.play(); } catch { film.muted = true; try { await film.play(); } catch { arriveFallback(); } }
  setTimeout(() => { if (film.paused && !introDone && !launched) arriveFallback(); }, 8000); // never hang on a black screen
  requestAnimationFrame(frame);
})();
