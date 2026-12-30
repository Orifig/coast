// Claude Agent: Dynamic Island-style overlay.
// dot  = just the spark (idle)        live = one-line pill (working / result)
// full = expanded panel (a question for you, typing after a double click, settings)

const $ = (id) => document.getElementById(id);
// The same page runs twice: the island (the dot at the top) and the Settings window (?view=settings).
const SETTINGS_VIEW = new URLSearchParams(location.search).get("view") === "settings";
if (SETTINGS_VIEW) document.body.classList.add("settings-window");
const island = $("island");

const st = {
  micOn: false, busy: false, hover: false, settings: false, typing: false, allowTyping: false, voiceBroken: false,
  ask: null, task: null, steps: [], answer: null, answerErr: false,
  flash: null, flashTimer: null, download: null, hearing: false,
  cost: "", showHeard: false, speak: false, heard: [],
  train: null, // { state: "offer" | "read" | "done", ... }
};

// ---------- rendering ----------
const ICONS = [
  [/^looking/i, "👁"], [/^zoom/i, "🔍"], [/^typing/i, "⌨"], [/^pressing/i, "⌨"],
  [/click|drag/i, "🖱"], [/^scroll/i, "↕"], [/^opening|^opened/i, "↗"], [/^waiting/i, "⏳"], [/^💬/, "💬"],
];
const iconFor = (t) => (ICONS.find(([re]) => re.test(t)) || [0, "•"])[1];

function mode() {
  // During the welcome tour the island stays a dot (or a one-line pill): no panels, questions or menus over the guide.
  if (st.tourActive) return st.busy || st.flash || st.partial || st.download != null ? "live" : "dot";
  if (st.hover || st.settings || st.typing || st.ask || st.train) return "full";
  if (st.busy || st.flash || st.partial || st.download != null) return "live";
  return "dot";
}

// Typing is off unless turned on in Settings (voice only). Still allowed if the voice engine failed, so the app is never unusable.
function canType() { return st.allowTyping || st.voiceBroken; }
function render() {
  const m = mode();
  island.className = [m, st.micOn ? "" : "muted", st.busy ? "busy" : "", st.hearing && st.micOn ? "hearing" : "", st.tourHidden ? "tour-hidden" : ""].join(" ").trim(); // tour-hidden must survive every redraw

  // one-line pill
  const pt = $("pillText");
  pt.classList.remove("ok");
  if (st.busy) pt.textContent = st.steps.at(-1)?.replace(/^💬 /, "") || `Thinking… ${Math.max(0, Math.round((Date.now() - (st.startedAt || Date.now())) / 1000))}s`;
  else if (st.flash) { pt.textContent = st.flash; if (!st.answerErr) pt.classList.add("ok"); }
  else if (st.partial) pt.textContent = `🎙 ${st.partial}…`;
  else if (st.download != null) pt.textContent = `Getting voice ready… ${Math.round(st.download * 100)}%`;
  else pt.textContent = "";
  $("pillCost").textContent = st.busy || st.flash ? st.cost : "";

  // expanded panel
  $("stateLabel").textContent = st.busy ? "Working" : st.micOn ? "Listening" : "Muted";
  $("stateSub").textContent = st.busy
    ? "Say “stop” to cancel"
    : st.micOn ? "Just say what you need" : "Type a task, or unmute to talk";
  $("stopBtn").classList.toggle("hidden", !st.busy);

  const hasTask = !!st.task;
  $("task").classList.toggle("hidden", !hasTask || st.settings);
  if (hasTask) {
    $("taskText").textContent = st.task;
    const ol = $("steps");
    const shown = st.steps.slice(-6);
    if (ol.dataset.sig !== shown.join("|")) {
      ol.innerHTML = "";
      for (const s of shown) {
        const li = document.createElement("li");
        const ic = document.createElement("span");
        ic.className = "ic"; ic.textContent = iconFor(s);
        li.append(ic, document.createTextNode(s.replace(/^💬 /, "")));
        ol.append(li);
      }
      ol.dataset.sig = shown.join("|");
    }
    $("answer").classList.toggle("hidden", !st.answer);
    $("answer").classList.toggle("err", st.answerErr);
    $("answer").textContent = st.answer || "";
  }

  // voice training
  const tr = st.train;
  $("train").classList.toggle("hidden", !tr || st.settings);
  if (tr) {
    $("trainIntro").classList.toggle("hidden", tr.state !== "offer");
    $("trainGo").classList.toggle("hidden", tr.state !== "offer");
    $("trainSkip").classList.toggle("hidden", tr.state !== "read");
    $("trainCancel").textContent = tr.state === "done" ? "Close" : tr.state === "offer" ? "Not now" : "Cancel";
    $("trainProg").textContent = tr.state === "read" ? ` · ${tr.i + 1} of ${tr.total}` : tr.state === "done" ? " · done" : "";
    $("trainSay").textContent = tr.state === "read" ? `“${tr.sentence}”` : tr.state === "done"
      ? `All set! Words heard right: ${tr.before}% → ${tr.after}% with your ${tr.fixes} personal fix${tr.fixes === 1 ? "" : "es"}. Mic sensitivity set to ${tr.sensitivity}.`
      : "";
    const h = $("trainHeard");
    h.className = "muted" + (tr.heard ? (tr.ok ? " ok" : " bad") : "");
    h.textContent = tr.state === "read" ? (tr.heard ? `${tr.ok ? "✓" : "≈"} heard: “${tr.heard}”` : (st.micOn ? "Read it out loud at your normal volume…" : "Unmute the mic first")) : "";
  }

  $("ask").classList.toggle("hidden", !st.ask);
  if (st.ask) {
    $("askQ").textContent = st.ask;
    $("askVoice").classList.toggle("hidden", !st.micOn);
    $("askText").classList.toggle("hidden", st.micOn || !canType());
  }

  const showType = canType() && (!st.micOn || st.typing) && !st.ask && !st.settings && !st.needsPin && !st.train;
  $("typeRow").classList.toggle("hidden", !showType);
  $("typeInstead").classList.toggle("hidden", !canType() || showType || st.busy || !!st.ask || st.settings || !!st.train);
  $("settings").classList.toggle("hidden", !st.settings);

  $("heard").classList.toggle("hidden", !st.showHeard || !st.heard.length || st.settings);
  $("cost").textContent = st.cost;
  $("footLeft").textContent = st.micOn ? "Ctrl+Alt+V mute · Ctrl+Alt+Space type" : "Ctrl+Alt+V unmute · Ctrl+Alt+Space type";

  reportHit();
  // animate height to fit the content
  if (m === "full") {
    island.style.height = `${Math.min($("full").scrollHeight, window.innerHeight - 20)}px`;
  } else {
    island.style.height = "";
  }
}

// ---------- answer card (for longer answers, like Skydive's summary cards) ----------
let cardTimer = null;
const card = $("answerCard");
function showCard(title, text) {
  $("cardTitle").textContent = title;
  $("cardText").textContent = text;
  card.classList.remove("hidden");
  clearTimeout(cardTimer);
  cardTimer = setTimeout(hideCard, Math.min(40000, 8000 + text.length * 60));
}
function hideCard() { card.classList.add("hidden"); window.agent.mouseOver(false); }
card.addEventListener("mouseenter", () => { clearTimeout(cardTimer); window.agent.mouseOver(true); });
card.addEventListener("mouseleave", () => { window.agent.mouseOver(false); cardTimer = setTimeout(hideCard, 4000); });
$("cardClose").addEventListener("click", hideCard);

function flash(text, ms = 5000) {
  st.flash = text;
  clearTimeout(st.flashTimer);
  st.flashTimer = setTimeout(() => { st.flash = null; render(); }, ms);
  render();
}

// ---------- click, not hover: 1 click = mute/unmute, 2 fast clicks = type (if on in Settings) or Settings ----------
let leaveTimer = null, clickTimer = null;
island.addEventListener("mouseenter", () => {
  clearTimeout(leaveTimer);
  window.agent.mouseOver(true); // only so clicks reach the island (the rest of the window lets clicks through)
});
island.addEventListener("click", (e) => {
  if (mode() === "full" || !e.target.closest("#pill")) return; // buttons inside the open panel work as normal
  if (e.detail >= 2) {
    clearTimeout(clickTimer);
    if (canType()) { st.typing = true; render(); focusInput($("input")); }
    else if (!st.tourActive) window.agent.openSettings();
    return;
  }
  clearTimeout(clickTimer);
  clickTimer = setTimeout(() => setListening(!st.micOn), 260); // wait to see if a second click is coming
});
island.addEventListener("mouseleave", () => { window.agent.mouseOver(false); });
// The type box (opened by a double click) closes with Escape, after sending, or when you click elsewhere with it empty.
$("input").addEventListener("blur", () => {
  setTimeout(() => {
    if (!st.typing || $("input").value.trim() || document.activeElement === $("input")) return;
    if (!st.busy) { st.typing = false; render(); window.agent.releaseFocus(); }
  }, 200);
});

// Inputs need the keyboard: ask for focus when clicked.
function focusInput(el) {
  window.agent.wantFocus();
  setTimeout(() => el.focus(), 30);
}
for (const id of ["input", "askText", "key", "newPin"]) {
  $(id).addEventListener("mousedown", () => window.agent.wantFocus());
}

// ---------- speaking answers aloud ----------
let talking = false;
function say(text) {
  if (!st.speak || !text) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.onstart = () => { talking = true; };
    u.onend = u.onerror = () => { setTimeout(() => { talking = false; }, 300); };
    speechSynthesis.speak(u);
  } catch {}
}

// ---------- running tasks ----------
let queuedVoice = [];
async function submit(voiceText, context = "") {
  if (st.busy) { if (voiceText) queuedVoice.push([voiceText, context]); return; }
  const text = (voiceText ?? $("input").value).trim();
  if (!text) return;
  if (!voiceText) $("input").value = "";
  st.task = text; st.steps = []; st.answer = null; st.answerErr = false; st.cost = "";
  st.busy = true; st.typing = false; st.flash = null;
  render();
  if (!voiceText) window.agent.releaseFocus();
  st.startedAt = Date.now();
  const res = await window.agent.run(text + context);
  st.busy = false;
  if (res?.ignored) { st.task = null; st.steps = []; st.flash = null; render(); if (queuedVoice.length) { const [q, c] = queuedVoice.shift(); submit(q, c); } return; }
  if (res?.error) { st.answer = res.error; st.answerErr = true; flash(res.error, 7000); }
  render();
  if (queuedVoice.length) { const [q, c] = queuedVoice.shift(); submit(q, c); }
}
// Show it's alive: "Thinking… 4s"
setInterval(() => { if (st.busy && !st.steps.length) render(); }, 1000);

$("go").addEventListener("click", () => submit());
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") submit();
  if (e.key === "Escape") { st.typing = false; st.hover = false; render(); window.agent.releaseFocus(); }
});
$("typeInstead").addEventListener("click", () => { st.typing = true; render(); focusInput($("input")); });
$("stopBtn").addEventListener("click", () => window.agent.stop());

// ---------- questions from Claude ----------
function answer(text) {
  st.ask = null;
  st.steps.push(`💬 You said: ${text}`);
  window.agent.answer(text);
  render();
  window.agent.releaseFocus();
}
$("yes").addEventListener("click", () => answer("Yes"));
$("no").addEventListener("click", () => answer("No"));
$("askText").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && $("askText").value.trim()) { answer($("askText").value.trim()); $("askText").value = ""; }
});

// ---------- always-on microphone ----------
let mic = null;
async function startMic() {
  if (mic) return;
  try {
    const audio = { echoCancellation: false, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
    if (st.micDevice) audio.deviceId = { exact: st.micDevice };
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio }); }
    catch { delete audio.deviceId; stream = await navigator.mediaDevices.getUserMedia({ audio }); }
    const ctx = new AudioContext();
    await ctx.audioWorklet.addModule("mic-worklet.js");
    const node = new AudioWorkletNode(ctx, "mic-processor");
    node.port.postMessage({ sensitivity: st.sensitivity });
    node.port.onmessage = (e) => {
      if (!talking) window.agent.audio(e.data.samples);
      if (st.settings) $("meterFill").style.width = `${Math.round(e.data.level * 100)}%`;
    };
    ctx.createMediaStreamSource(stream).connect(node);
    mic = { ctx, stream, node };
  } catch (e) {
    st.micOn = false;
    flash(`Microphone: ${e.message}`, 7000);
  }
}
function stopMic() {
  if (!mic) return;
  mic.stream.getTracks().forEach((t) => t.stop());
  mic.ctx.close();
  mic = null;
}
async function setListening(on, save = true) {
  st.micOn = on;
  render();
  if (save) window.agent.saveSettings({ listen: on });
  if (on) {
    const ok = await window.agent.voiceStart();
    if (!st.micOn) return;
    if (ok) await startMic(); else st.micOn = false;
  } else {
    stopMic();
    window.agent.voiceStop();
  }
  render();
}
$("micBtn").addEventListener("click", () => setListening(!st.micOn));

// ---------- settings ----------
async function openSettings() {
  const s = await window.agent.getSettings();
  $("model").innerHTML = "";
  for (const m of s.models) {
    const o = document.createElement("option");
    o.value = m.id; o.textContent = m.label;
    $("model").append(o);
  }
  $("model").value = s.model;
  $("effort").value = s.effort;
  $("speak").checked = s.speak;
  $("liveView").checked = s.liveView;
  $("haikuCheck").checked = s.haikuCheck;
  $("showHeard").checked = s.showHeard;
  $("earlyStart").checked = s.earlyStart !== false;
  $("usePointer").checked = s.usePointer !== false;
  $("liveWords").checked = s.liveWords === true;
  $("duckMusic").checked = s.duckMusic !== false;
  $("allowTyping").checked = !!s.allowTyping;
  $("sens").value = String(s.sensitivity ?? 1.5);
  $("trainState").textContent = s.voiceTrained ? "Trained to your voice. Train again anytime (e.g. new mic)." : "Not trained yet: it helps it understand you better.";
  $("stt").value = s.stt || "local";
  $("sqwishKey").value = "";
  $("sqwishKey").placeholder = s.hasSqwishKey ? "A key is saved (leave empty to keep it)" : "Optional: not needed, the router works through Coast with the Vercel key";
  $("useRouter").checked = s.useRouter !== false;
  $("geminiClicks").checked = s.geminiClicks !== false;
  $("geminiFirst").checked = s.geminiFirst !== false;
  $("engine").value = s.engine || "pay";
  st.cliModel = { ...(s.cliModel || {}) };
  showEngine();
  $("personalVoice").checked = s.personalVoice === true;
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications");
    $("micDevice").innerHTML = '<option value="">Windows default</option>';
    for (const d of devs) {
      const o = document.createElement("option");
      o.value = d.deviceId; o.textContent = d.label || "Microphone";
      $("micDevice").append(o);
    }
    $("micDevice").value = s.micDevice || "";
  } catch {}
  $("key").value = "";
  $("usbBox").classList.toggle("hidden", !s.portable);
  $("revealPin").classList.toggle("hidden", !(s.portable && s.hasPin));
  $("revealPin").value = "";
  $("keysOut").classList.add("hidden");
  $("keysOut").innerHTML = "";
  $("toUsbBox").classList.toggle("hidden", !s.packaged || !!s.portable || navigator.platform.startsWith("Mac"));
  $("fromUsbBox").classList.toggle("hidden", !!s.portable);
  $("newPin").value = "";
  $("newPin").placeholder = s.hasPin ? "PIN is set (type a new one to change it)" : "No PIN yet (recommended: set one)";
  $("keyState").textContent = s.hasKey ? "A Vercel key is saved." : "No Vercel key saved yet. Paste it above.";
  if (s.spend) $("spendLine").textContent = `This month so far: Claude $${(s.spend.claude ?? 0).toFixed(3)} · Gemini $${(s.spend.gemini ?? 0).toFixed(3)} · Sqwish router $${(s.spend.sqwish ?? 0).toFixed(4)}`;
  st.settings = true;
  render();
}
function closeSettings() { if (SETTINGS_VIEW) { window.close(); return; } st.settings = false; $("keysOut").classList.add("hidden"); $("keysOut").innerHTML = ""; $("revealBtn").textContent = "Show my keys"; render(); window.agent.releaseFocus(); }
$("gearBtn").addEventListener("click", () => window.agent.openSettings());
$("closeSettings").addEventListener("click", closeSettings);
$("saveSettings").addEventListener("click", async () => {
  const saved = await window.agent.saveSettings({
    vercelKey: $("key").value, model: $("model").value, effort: $("effort").value,
    speak: $("speak").checked, liveView: $("liveView").checked, haikuCheck: $("haikuCheck").checked, showHeard: $("showHeard").checked, earlyStart: $("earlyStart").checked, usePointer: $("usePointer").checked, liveWords: $("liveWords").checked, duckMusic: $("duckMusic").checked, allowTyping: $("allowTyping").checked,
    sensitivity: Number($("sens").value), micDevice: $("micDevice").value,
    newPin: $("newPin").value ? $("newPin").value : "__keep__",
    stt: $("stt").value, sqwishKey: $("sqwishKey").value, useRouter: $("useRouter").checked, geminiClicks: $("geminiClicks").checked, geminiFirst: $("geminiFirst").checked, engine: $("engine").value, cliModel: engineModels(), personalVoice: $("personalVoice").checked,
  });
  if (saved?.error) { $("keyState").textContent = saved.error; flash(saved.error, 7000); return; }
  const deviceChanged = $("micDevice").value !== (st.micDevice || "");
  st.sensitivity = Number($("sens").value);
  st.micDevice = $("micDevice").value;
  mic?.node.port.postMessage({ sensitivity: st.sensitivity });
  if (deviceChanged && st.micOn) { stopMic(); await startMic(); }
  st.speak = $("speak").checked;
  st.showHeard = $("showHeard").checked;
  st.allowTyping = $("allowTyping").checked;
  closeSettings();
  flash("Settings saved", 2500);
});
// ---------- Settings > Engine: my subscription (Claude Code / Codex) ----------
const ENGINE_DEFAULT_MODEL = { claude: "sonnet", codex: "" };
function engineModels() {
  const k = $("engine").value;
  const m = { ...(st.cliModel || {}) };
  if (k in ENGINE_DEFAULT_MODEL) m[k] = $("cliModel").value.trim();
  return m;
}
let engineCheckSeq = 0;
async function showEngine() {
  const k = $("engine").value;
  $("engineBox").classList.toggle("hidden", k === "pay");
  if (k === "pay") return;
  $("cliModel").value = (st.cliModel || {})[k] ?? ENGINE_DEFAULT_MODEL[k];
  const seq = ++engineCheckSeq;
  $("engineStatus").textContent = "Checking…";
  $("engineLogin").classList.add("hidden");
  const r = await window.agent.cliStatus(k).catch((e) => ({ message: e.message }));
  if (seq !== engineCheckSeq || !r) return;
  $("engineStatus").textContent = r.message || "";
  $("engineLogin").classList.toggle("hidden", !r.installed || (r.loggedIn && !r.apiKey));
}
$("engine").addEventListener("change", () => { st.cliModel = engineModels(); showEngine(); });
$("engineCheck").addEventListener("click", () => showEngine());
$("engineLogin").addEventListener("click", async () => {
  const r = await window.agent.cliLogin($("engine").value);
  $("engineStatus").textContent = r?.error || "A login window opened. Finish there, then press \"Check again\".";
});
$("prompterBtn").addEventListener("click", () => window.agent.openPrompter());
$("tourBtn").addEventListener("click", () => window.agent.openOnboarding());
$("trainBtn").addEventListener("click", async () => { if (SETTINGS_VIEW) { window.agent.trainFromSettings(); return; } closeSettings(); await beginTraining(); });
async function beginTraining() {
  if (!st.micOn) await setListening(true);
  const r = await window.agent.trainStart();
  if (r?.error) { st.train = null; flash(r.error, 4000); }
  render();
}
$("trainGo").addEventListener("click", beginTraining);
$("trainSkip").addEventListener("click", () => window.agent.trainSkip());
$("trainCancel").addEventListener("click", () => {
  if (st.train?.state === "read") window.agent.trainCancel();
  if (st.train?.state === "offer") window.agent.trainOffered();
  st.train = null; render(); window.agent.releaseFocus();
});
$("copyToUsb").addEventListener("click", async () => {
  $("usbState").textContent = "";
  const r = await window.agent.copyToUsb({ pin: $("usbPin").value, withModels: $("usbModels").checked, withMac: false });
  if (r?.canceled) return;
  if (!r) return;
  $("usbState").textContent = r?.error ? r.error : `Done! ${r.keys} keys copied to ${r.target}${r.macNote || ""}. On any PC: open the stick, run Coast (the Claude Agent program), enter your PIN.`;
  if (r?.ok) $("usbPin").value = "";
});
$("importUsb").addEventListener("click", async () => {
  const r = await window.agent.importUsbKeys({ pin: $("importPin").value });
  if (r?.canceled) return;
  if (!r) return;
  $("importState").textContent = r?.error ? r.error : `Imported ${r.keys} keys. All set!`;
  $("importPin").value = "";
});
$("newChat").addEventListener("click", async () => {
  if (await window.agent.newChat()) { st.task = null; st.steps = []; st.answer = null; st.cost = ""; closeSettings(); flash("New chat", 2000); }
});
$("quit").addEventListener("click", () => window.agent.quit());
let keysTimer = null;
$("revealBtn").addEventListener("click", async () => {
  const out = $("keysOut");
  if (!out.classList.contains("hidden")) { out.classList.add("hidden"); out.innerHTML = ""; $("revealBtn").textContent = "Show my keys"; render(); return; }
  const r = await window.agent.revealKeys($("revealPin").value);
  $("revealPin").value = "";
  if (r?.error) { flash(r.error, 2500); return; }
  out.innerHTML = "";
  for (const [label, val] of [["Vercel AI Gateway", r.vercel], ["Sqwish", r.sqwish]]) {
    const row = document.createElement("div"); row.className = "k";
    const name = document.createElement("span"); name.textContent = label;
    const code = document.createElement("code"); code.textContent = val || "(none saved)";
    const copy = document.createElement("button"); copy.textContent = "Copy";
    copy.disabled = !val;
    copy.addEventListener("click", async () => {
      const ok = await window.agent.copyText(val);
      copy.textContent = ok ? "Copied ✓" : "Copy failed";
      setTimeout(() => { copy.textContent = "Copy"; }, 2000);
    });
    row.append(name, code, copy); out.append(row);
  }
  out.classList.remove("hidden");
  $("revealBtn").textContent = "Hide my keys";
  render();
  clearTimeout(keysTimer); // hide again automatically after a minute
  keysTimer = setTimeout(() => { out.classList.add("hidden"); out.innerHTML = ""; $("revealBtn").textContent = "Show my keys"; render(); }, 60000);
});
$("revealPin").addEventListener("mousedown", () => window.agent.wantFocus());
$("installHere").addEventListener("click", async () => {
  $("installHere").textContent = "Installing…";
  const r = await window.agent.installHere();
  $("installHere").textContent = r?.ok ? "Installed! Starting the PC version…" : (r?.error || "Install failed");
});
async function tryPin() {
  if (await window.agent.unlock($("pinInput").value)) {
    st.needsPin = false; $("pinInput").value = ""; $("pinRow").classList.add("hidden"); flash("Unlocked", 2000); window.agent.releaseFocus();
  } else { $("pinInput").value = ""; flash("Wrong PIN", 2500); }
  render();
}
$("pinGo").addEventListener("click", tryPin);
$("pinInput").addEventListener("keydown", (e) => { if (e.key === "Enter") tryPin(); });
$("pinInput").addEventListener("mousedown", () => window.agent.wantFocus());
$("sens").addEventListener("input", () => mic?.node.port.postMessage({ sensitivity: Number($("sens").value) }));

// ---------- webcam: one photo when Claude asks to look ----------
window.agent.onCameraRequest?.(async () => {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } } });
    const v = document.createElement("video");
    v.srcObject = stream; v.muted = true; await v.play();
    await new Promise((r) => setTimeout(r, 700)); // let the camera adjust its exposure
    const scale = Math.min(1, 1120 / v.videoWidth);
    const c = document.createElement("canvas");
    c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
    c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
    return { ok: true, jpeg: c.toDataURL("image/jpeg", 0.85).split(",")[1] };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  } finally {
    stream?.getTracks().forEach((t) => t.stop()); // camera light goes off right away
  }
});

// ---------- events from the app ----------
window.agent.onEvent((ev) => {
  switch (ev.type) {
    case "action": st.steps.push(ev.text); break;
    case "say": st.steps.push(`💬 ${ev.text}`); break;
    case "ask":
      st.ask = ev.question;
      say(ev.question);
      if (!st.micOn && canType()) { render(); focusInput($("askText")); }
      break;
    case "done":
      st.ask = null;
      if (ev.elsewhere) { st.answer = null; flash("Done", 1500); break; }
      if (ev.text) {
        st.answer = ev.text; st.answerErr = false; say(ev.text);
        if (ev.text.length > 90) { showCard(st.task || "Answer", ev.text); flash("Done", 3000); }
        else flash(ev.text, 6000);
      }
      break;
    case "error": st.answer = ev.message; st.answerErr = true; flash(ev.message, 7000); break;
    case "cost": st.cost = `$${ev.task.toFixed(3)}`; break;
    case "focus-input": if (!canType()) break; st.typing = true; render(); focusInput($("input")); break;
    case "toggle-mic": setListening(!st.micOn); break;
    case "island-visible": st.tourHidden = !ev.on; break; // render() below applies it
    case "tour": st.tourActive = !!ev.on; if (ev.on) { st.train = null; st.typing = false; st.hover = false; } break;
    case "voice-command": submit(ev.text, ev.context || ""); break;
    case "voice-local":
      if (ev.keepTask) { st.steps.push(`↗ ${ev.result}`); break; } // quick command while Claude works
      st.ask = null;
      st.task = ev.text; st.steps = []; st.answer = ev.result || null; st.answerErr = false; st.cost = "";
      if (ev.result) flash(ev.result, 3000);
      break;
    case "speaking": st.hearing = ev.on; if (!ev.on) st.partial = null; break;
    case "partial": if (!st.busy) { st.partial = ev.text; clearTimeout(st.partialTimer); st.partialTimer = setTimeout(() => { st.partial = null; render(); }, 2500); } break;
    case "heard": {
      if (ev.accepted && !st.busy && !["instant", "answer"].includes(ev.via)) flash(`“${ev.text}”`, 1800); // instant feedback
      st.heard = [...st.heard, { text: ev.text, yes: ev.accepted, via: ev.via }].slice(-5);
      const box = $("heard");
      box.innerHTML = "";
      for (const h of st.heard) {
        const d = document.createElement("div");
        d.className = h.yes ? "yes" : "";
        d.textContent = `${h.yes ? "✓" : "·"} “${h.text}” (${h.via})`;
        box.append(d);
      }
      break;
    }
    case "start-training": beginTraining(); break;
    case "usb-progress": if ($("usbState")) $("usbState").textContent = ev.text; break;
    case "settings-changed":
      st.sensitivity = ev.sensitivity; st.speak = ev.speak; st.showHeard = ev.showHeard; st.allowTyping = !!ev.allowTyping; if (!st.allowTyping) st.typing = false;
      mic?.node.port.postMessage({ sensitivity: ev.sensitivity });
      if ((ev.micDevice || "") !== (st.micDevice || "")) { st.micDevice = ev.micDevice || ""; if (st.micOn) { stopMic(); startMic(); } }
      break;
    case "train":
      if (ev.state === "cancelled") { st.train = null; break; }
      st.train = { ...ev };
      if (ev.state === "done") {
        st.sensitivity = ev.sensitivity; mic?.node.port.postMessage({ sensitivity: ev.sensitivity });
        window.agent.trainOffered();
      }
      break;
    case "voice-status":
      st.download = ev.state === "downloading" ? ev.progress : null;
      // First time the voice is ready: offer the one-minute training once.
      if (ev.state === "ready" && !st.trainOfferDone) {
        st.trainOfferDone = true; // (the 'Train to my voice?' offer is gone: cloud hearing doesn't need it, and it popped up over the tour)
      }
      if (ev.state === "error") { st.micOn = false; st.voiceBroken = true; flash(`Voice: ${ev.message}`, 7000); }
      break;
  }
  render();
});

(async () => {
  if (SETTINGS_VIEW) { await openSettings(); return; }
  const s = await window.agent.getSettings();
  st.speak = s.speak;
  st.showHeard = s.showHeard;
  st.allowTyping = !!s.allowTyping;
  st.sensitivity = s.sensitivity ?? 1.5;
  st.micDevice = s.micDevice || "";
  if (s.needsPin) { st.needsPin = true; st.typing = true; $("pinRow").classList.remove("hidden"); render(); focusInput($("pinInput")); }
  render();
  if (!s.hasKey && s.onboarded) window.agent.openSettings(); // first start: the welcome tour asks for the key, nothing else pops up
  if (s.listen) setListening(true, false);
})();

// ---------- where the clickable parts are (the app checks the cursor against these; mouseenter/leave on a
// click-through window got stuck on Windows and swallowed clicks over the whole top of the screen) ----------
var lastHit = ""; // var: render() can run before this line
function reportHit() {
  if (SETTINGS_VIEW) return; // only the island window has a click-through area
  const rects = [];
  if (!st.tourHidden) { const r = island.getBoundingClientRect(); rects.push({ x: r.left, y: r.top, w: r.width, h: r.height }); }
  const c = document.getElementById("answerCard");
  if (c && !c.classList.contains("hidden")) { const r = c.getBoundingClientRect(); rects.push({ x: r.left, y: r.top, w: r.width, h: r.height }); }
  const j = JSON.stringify(rects.map((r) => [Math.round(r.x), Math.round(r.y), Math.round(r.w), Math.round(r.h)]));
  if (j !== lastHit) { lastHit = j; window.agent.islandRects?.(JSON.parse(j)); }
}
setInterval(reportHit, 250); // also catches the island's size animations
