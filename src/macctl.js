// Claude Agent - Mac control host (the Mac twin of winctl.ps1).
// Run with: osascript -l JavaScript macctl.js
// Reads one JSON command per line on stdin, writes one JSON reply per line on stdout.
// Coordinates are screen points (top-left origin), the same space screencapture and CGEvent use.
// Needs (System Settings > Privacy & Security): Accessibility (mouse/keyboard/buttons) and Screen Recording.

ObjC.import("Cocoa");
ObjC.import("CoreGraphics");
ObjC.import("ApplicationServices"); // AXIsProcessTrusted (Accessibility permission)
// Checked against BUA Dive's macOS code (MIT, https://github.com/AliSharjeell/BUADive, crates/buadive-cursor/src/*/macos.rs):
// global points with the origin at the top-left of the PRIMARY display, arrow keys keep their own flags,
// a private event source, scroll one wheel tick at a time (positive horizontal = left), permission checks.

// Constants as plain values: older macOS bridge files miss some of the newer names (an undefined constant
// would break screenshots or typing silently).
const PASTEBOARD_STRING = "public.utf8-plain-text"; // NSPasteboardTypeString
const JPEG = 3, PNG = 4;                            // NSBitmapImageFileTypeJPEG / PNG
const COMPOSITE_COPY = 1, INTERPOLATION_HIGH = 3;   // NSCompositingOperationCopy, NSImageInterpolationHigh

const sys = Application.currentApplication();
sys.includeStandardAdditions = true;
const fin = $.NSFileHandle.fileHandleWithStandardInput;
const fout = $.NSFileHandle.fileHandleWithStandardOutput;
const TMP = $.NSTemporaryDirectory().js + "claude-agent-shot-" + $.NSProcessInfo.processInfo.processIdentifier;

function out(obj) {
  fout.writeData($(JSON.stringify(obj) + "\n").dataUsingEncoding($.NSUTF8StringEncoding));
}

// ---------- screen ----------
function screenSize() {
  // The PRIMARY display (menu bar), index 0. mainScreen is the screen with the active window, which on
  // two monitors can be the other one: then every click and screenshot would be off.
  const screens = $.NSScreen.screens;
  const f = (screens && screens.count ? screens.objectAtIndex(0) : $.NSScreen.mainScreen).frame;
  return { w: Math.round(f.size.width), h: Math.round(f.size.height) };
}

/** Capture a region (points) and return it scaled to outW x outH, base64 JPEG or PNG. */
function capture(x, y, w, h, outW, outH, type, q) {
  const file = `${TMP}.${type === "jpg" ? "jpg" : "png"}`;
  sys.doShellScript(`/usr/sbin/screencapture -x -t ${type === "jpg" ? "jpg" : "png"} -R${Math.round(x)},${Math.round(y)},${Math.round(w)},${Math.round(h)} '${file}'`);
  const img = $.NSImage.alloc.initWithContentsOfFile(file);
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, outW, outH, 8, 4, true, false, $("NSDeviceRGBColorSpace"), 0, 0);
  const ctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.currentContext = ctx;
  ctx.imageInterpolation = INTERPOLATION_HIGH;
  // The file is Retina-sized (2x pixels per point); drawing it into outW x outH scales it to the size asked for,
  // so screenshot pixels map back to points with the same scale Windows uses.
  img.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, outW, outH), $.NSZeroRect, COMPOSITE_COPY, 1);
  $.NSGraphicsContext.restoreGraphicsState;
  const props = type === "jpg" ? $.NSDictionary.dictionaryWithObjectForKey($(q / 100), $("NSImageCompressionFactor")) : $.NSDictionary.dictionary;
  const data = rep.representationUsingTypeProperties(type === "jpg" ? JPEG : PNG, props);
  if (!data || data.isNil()) throw new Error("Couldn't read the screenshot (is Screen Recording allowed for Coast Agent?)");
  return data.base64EncodedStringWithOptions(0).js;
}

// ---------- mouse ----------
let leftDown = false;
function cursor() {
  const p = $.CGEventGetLocation($.CGEventCreate(null));
  return { x: Math.round(p.x), y: Math.round(p.y) };
}
function point(x, y) {
  try { if (typeof $.CGPointMake === "function") return $.CGPointMake(x, y); } catch (e) { }
  return { x: x, y: y }; // JXA turns a plain {x, y} into a CGPoint
}
// A private source: keys the user is holding down (e.g. Shift) don't leak into our events.
let SOURCE = null;
function source() {
  if (SOURCE === null) { try { SOURCE = $.CGEventSourceCreate(-1 /* kCGEventSourceStatePrivate */) || false; } catch (e) { SOURCE = false; } }
  return SOURCE || null;
}
function mouse(type, x, y, button, clicks) {
  const ev = $.CGEventCreateMouseEvent(source(), type, point(x, y), button);
  if (clicks) $.CGEventSetIntegerValueField(ev, 1 /* kCGMouseEventClickState */, clicks);
  $.CGEventPost(0 /* kCGHIDEventTap */, ev);
}
const BTN = { left: [1, 2, 0], right: [3, 4, 1], middle: [25, 26, 2] }; // [down, up, CGMouseButton]
function move(x, y) { mouse(leftDown ? 6 /* dragged */ : 5 /* moved */, x, y, 0, 0); }
function button(name, down) {
  const b = BTN[name] || BTN.left, c = cursor();
  if (name === "left" || !name) leftDown = !!down;
  mouse(down ? b[0] : b[1], c.x, c.y, b[2], 1);
}
function click(name, count) {
  const b = BTN[name] || BTN.left, c = cursor();
  for (let i = 1; i <= Math.max(1, count); i++) { mouse(b[0], c.x, c.y, b[2], i); delay(0.008); mouse(b[1], c.x, c.y, b[2], i); }
}
/** clicks: Windows wheel ticks (+ = up / right). One tick = 3 lines, sent one at a time (one big jump is often ignored). */
function scroll(clicks, horizontal) {
  const n = Math.max(1, Math.min(50, Math.abs(Math.round(clicks))));
  const dir = clicks > 0 ? 1 : -1;
  const c = cursor();
  for (let i = 0; i < n; i++) {
    // macOS: positive vertical = up (like Windows), but positive horizontal = LEFT (Windows: right).
    const ev = $.CGEventCreateScrollWheelEvent2(source(), 1 /* line */, 2, horizontal ? 0 : 3 * dir, horizontal ? -3 * dir : 0, 0);
    try { $.CGEventSetLocation(ev, point(c.x, c.y)); } catch (e) { }
    $.CGEventPost(0, ev);
    if (i + 1 < n) delay(0.008);
  }
}

// ---------- keyboard: the app sends Windows virtual-key codes; translate to Mac key codes ----------
const VK2MAC = {
  0x41: 0x00, 0x53: 0x01, 0x44: 0x02, 0x46: 0x03, 0x48: 0x04, 0x47: 0x05, 0x5A: 0x06, 0x58: 0x07, 0x43: 0x08, 0x56: 0x09,
  0x42: 0x0B, 0x51: 0x0C, 0x57: 0x0D, 0x45: 0x0E, 0x52: 0x0F, 0x59: 0x10, 0x54: 0x11, 0x31: 0x12, 0x32: 0x13, 0x33: 0x14,
  0x34: 0x15, 0x36: 0x16, 0x35: 0x17, 0xBB: 0x18, 0x39: 0x19, 0x37: 0x1A, 0xBD: 0x1B, 0x38: 0x1C, 0x30: 0x1D, 0xDD: 0x1E,
  0x4F: 0x1F, 0x55: 0x20, 0xDB: 0x21, 0x49: 0x22, 0x50: 0x23, 0x0D: 0x24, 0x4C: 0x25, 0x4A: 0x26, 0xDE: 0x27, 0x4B: 0x28,
  0xBA: 0x29, 0xDC: 0x2A, 0xBC: 0x2B, 0xBF: 0x2C, 0x4E: 0x2D, 0x4D: 0x2E, 0xBE: 0x2F, 0x09: 0x30, 0x20: 0x31, 0xC0: 0x32,
  0x08: 0x33, 0x1B: 0x35, 0x2E: 0x75, 0x24: 0x73, 0x23: 0x77, 0x21: 0x74, 0x22: 0x79,
  0x25: 0x7B, 0x27: 0x7C, 0x28: 0x7D, 0x26: 0x7E,
  0x70: 0x7A, 0x71: 0x78, 0x72: 0x63, 0x73: 0x76, 0x74: 0x60, 0x75: 0x61, 0x76: 0x62, 0x77: 0x64, 0x78: 0x65, 0x79: 0x6D, 0x7A: 0x67, 0x7B: 0x6F,
  0x14: 0x39, 0x2D: 0x72, // caps lock, insert (= help)
};
// modifier VK -> [mac key code, event flag]
const MODS = {
  0x10: [0x38, 1 << 17], 0xA0: [0x38, 1 << 17], 0xA1: [0x3C, 1 << 17],  // shift
  0x11: [0x3B, 1 << 18], 0xA2: [0x3B, 1 << 18], 0xA3: [0x3E, 1 << 18],  // control
  0x12: [0x3A, 1 << 19], 0xA4: [0x3A, 1 << 19], 0xA5: [0x3D, 1 << 19],  // option (alt)
  0x5B: [0x37, 1 << 20], 0x5C: [0x36, 1 << 20],                         // command (the Windows key / "super" / "cmd")
};
const MEDIA = { 0xB3: "playpause", 0xB0: "next", 0xB1: "previous", 0xB2: "pause", 0xAD: "mute", 0xAE: "voldown", 0xAF: "volup" };

function keyEvent(code, down, flags) {
  const ev = $.CGEventCreateKeyboardEvent(source(), code, down);
  // Keep the key's own flags (arrow/Home/End keys carry "numeric pad" + "fn"; without them cmd+Up etc. can misbehave).
  let own = 0;
  try { own = Number($.CGEventGetFlags(ev)) || 0; } catch (e) { }
  $.CGEventSetFlags(ev, own | flags);
  $.CGEventPost(0, ev);
}
function flagsOf(vks) { return vks.reduce((f, v) => f | (MODS[v] ? MODS[v][1] : 0), 0); }
let held = []; // keys held down by keysDown

function keysDown(vks) {
  for (const v of vks) {
    held.push(v);
    const f = flagsOf(held);
    if (MODS[v]) keyEvent(MODS[v][0], true, f);
    else if (VK2MAC[v] !== undefined) keyEvent(VK2MAC[v], true, f);
  }
}
function keysUp(vks) {
  for (const v of vks.slice().reverse()) {
    held = held.filter((h) => h !== v);
    const f = flagsOf(held);
    if (MODS[v]) keyEvent(MODS[v][0], false, f);
    else if (VK2MAC[v] !== undefined) keyEvent(VK2MAC[v], false, f);
  }
}
function combo(vks, repeat) {
  const media = vks.find((v) => MEDIA[v]);
  if (media !== undefined) { for (let i = 0; i < Math.max(1, repeat); i++) mediaKey(MEDIA[media]); return; }
  const mods = vks.filter((v) => MODS[v]), keys = vks.filter((v) => !MODS[v]);
  const f = flagsOf(mods);
  for (let i = 0; i < Math.max(1, repeat); i++) {
    let cur = 0;
    for (const m of mods) { cur |= MODS[m][1]; keyEvent(MODS[m][0], true, cur); }
    for (const k of keys) if (VK2MAC[k] !== undefined) keyEvent(VK2MAC[k], true, f);
    for (const k of keys.slice().reverse()) if (VK2MAC[k] !== undefined) keyEvent(VK2MAC[k], false, f);
    for (const m of mods.slice().reverse()) { cur &= ~MODS[m][1]; keyEvent(MODS[m][0], false, cur); }
  }
}

/** Typing: put the text on the clipboard and paste (fast, any language/emoji), then restore the clipboard. */
function typeText(text) {
  const pb = $.NSPasteboard.generalPasteboard;
  const before = pb.stringForType(PASTEBOARD_STRING);
  pb.clearContents;
  if (!pb.setStringForType($(text), PASTEBOARD_STRING)) throw new Error("Couldn't put the text on the clipboard to type it.");
  combo([0x5B, 0x56], 1); // cmd+V
  delay(0.3 + Math.min(0.5, text.length / 4000)); // let the app read the clipboard before it is restored
  pb.clearContents;
  if (before && !before.isNil()) pb.setStringForType(before, PASTEBOARD_STRING);
}

// ---------- media & volume ----------
let savedVolume = null;
function setVolume(v) { sys.setVolume(null, { outputVolume: Math.max(0, Math.min(100, Math.round(v))) }); }
function mediaKey(what) {
  const vol = sys.getVolumeSettings();
  if (what === "volup") return setVolume(vol.outputVolume + 6);
  if (what === "voldown") return setVolume(vol.outputVolume - 6);
  if (what === "mute") return sys.setVolume(null, { outputMuted: !vol.outputMuted });
  // play/pause etc.: whichever player is running (Spotify first, then Music)
  for (const name of ["Spotify", "Music"]) {
    try { if (Application(name).running()) return appMedia(name, what === "playpause" ? "toggle" : what); } catch (e) { }
  }
}
function appMedia(name, action) {
  const known = { spotify: "Spotify", music: "Music", itunes: "Music", vlc: "VLC" };
  const appName = known[String(name).toLowerCase()] || name;
  const a = Application(appName);
  if (!a.running()) throw new Error(`${appName} isn't open.`);
  if (action === "pause") a.pause();
  else if (action === "play") a.play();
  else if (action === "next") a.nextTrack();
  else if (action === "previous") a.previousTrack();
  else a.playpause();
  return "AppleScript";
}

// ---------- apps & windows ----------
function listApps() {
  const fm = $.NSFileManager.defaultManager, out = [], home = $.NSHomeDirectory().js;
  for (const dir of ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", home + "/Applications"]) {
    const items = fm.contentsOfDirectoryAtPathError(dir, null);
    if (!items || items.isNil()) continue;
    for (let i = 0; i < items.count; i++) {
      const n = items.objectAtIndex(i).js;
      if (n.endsWith(".app")) out.push({ Name: n.slice(0, -4), AppID: `${dir}/${n}` });
    }
  }
  return out;
}
function openPath(p) { $.NSWorkspace.sharedWorkspace.openURL($.NSURL.fileURLWithPath(p)); }
function openUrl(u) {
  if (!/^https?:\/\//i.test(u)) throw new Error("Only web addresses can be opened.");
  $.NSWorkspace.sharedWorkspace.openURL($.NSURL.URLWithString(u));
}
function defaultBrowser() {
  const url = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("https://example.com"));
  if (!url || url.isNil()) return { ProgId: "", Exe: "", Name: "" };
  const p = url.path.js;
  return { ProgId: "", Exe: p, Name: p.split("/").pop().replace(/\.app$/, "") };
}
function runningApps() {
  const apps = $.NSWorkspace.sharedWorkspace.runningApplications, out = [];
  for (let i = 0; i < apps.count; i++) {
    const a = apps.objectAtIndex(i);
    if (a.activationPolicy !== 0) continue; // regular apps only (with a Dock icon)
    out.push(a);
  }
  return out;
}
function frontTitle() {
  try { return Application("System Events").processes.whose({ frontmost: true })[0].windows[0].name() || ""; } catch (e) { return ""; }
}
function activeWindow() {
  const a = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  return { Name: a && !a.isNil() ? a.localizedName.js : "", Title: frontTitle() };
}
/** Every window of every regular app, with its title (System Events; Accessibility needed for titles). */
function windowsList() {
  const se = Application("System Events"), out = [];
  for (const a of runningApps()) {
    const name = a.localizedName.js;
    if (SELF_NAMES.includes(name)) continue;
    let titles = [];
    try { titles = se.processes.byName(name).windows.name(); } catch (e) { }
    if (!titles.length) out.push({ Name: name, Title: "", Id: a.processIdentifier });
    for (const t of titles) if (t) out.push({ Name: name, Title: String(t), Id: a.processIdentifier });
  }
  return out;
}
const SELF_NAMES = ["Coast Agent", "Claude Agent", "Electron"];
const SELF = ["Coast Agent", "Claude Agent", "Electron"];
/** "Close it": cmd+W on the front window, but never on Coast itself or the bare desktop (Finder with no windows). */
function safeClose() {
  const a = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  const name = a && !a.isNil() ? a.localizedName.js : "";
  if (SELF.includes(name)) return "self";
  if (name === "Finder") {
    let n = 0;
    try { n = Application("System Events").processes.byName("Finder").windows.length; } catch (e) { }
    if (!n) return "desktop";
  }
  combo([0x5B, 0x57], 1); // cmd+W
  return "closed";
}
/** Close one site's tab: find a browser window whose title has it, bring it to the front, cmd+W. Returns the title or "". */
function closeTab(title) {
  const t = String(title || "").toLowerCase();
  if (!t) return "";
  const se = Application("System Events");
  for (const a of runningApps()) {
    const ln = a.localizedName.js;
    if (SELF.includes(ln)) continue;
    let wins = [];
    try { wins = se.processes.byName(ln).windows(); } catch (e) { continue; }
    for (const w of wins) {
      let wn = "";
      try { wn = w.name() || ""; } catch (e) { }
      if (!wn.toLowerCase().includes(t)) continue;
      a.activateWithOptions(1 << 1); // NSApplicationActivateIgnoringOtherApps
      try { w.actions.byName("AXRaise").perform(); } catch (e) { }
      delay(0.3);
      const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;
      if (!front || front.isNil() || front.localizedName.js !== ln) return "";
      combo([0x5B, 0x57], 1); // cmd+W
      return wn;
    }
  }
  return "";
}
// ---------- browser tabs (AppleScript): "switch to the Google tab" picks an existing tab ----------
const CHROMIUM = ["Google Chrome", "Arc", "Brave Browser", "Microsoft Edge", "Vivaldi", "Chromium", "Opera"];
function running(name) { try { return Application(name).running(); } catch (e) { return false; } }
/** All tabs of the open browsers: [{ browser, w, t, title, url, active }] (w, t start at 1, front window first). */
function listTabs() {
  const out = [];
  for (const b of CHROMIUM.concat(["Safari"])) {
    if (!running(b)) continue;
    try {
      const app = Application(b);
      const safari = b === "Safari";
      // One Apple Event per property for all windows at once (fast even with many tabs).
      const titles = safari ? app.windows.tabs.name() : app.windows.tabs.title();
      const urls = app.windows.tabs.url();
      let active = [];
      try { active = safari ? app.windows.currentTab.index() : app.windows.activeTabIndex(); } catch (e) { }
      for (let w = 0; w < titles.length; w++) {
        const ts = titles[w] || [];
        for (let t = 0; t < ts.length; t++) out.push({ browser: b, w: w + 1, t: t + 1, title: String(ts[t] || ""), url: String((urls[w] || [])[t] || ""), active: active[w] === t + 1 });
      }
    } catch (e) { } // no Automation permission for this browser, or it has no windows
  }
  return out;
}
/** Bring one tab to the front: select it, raise its window, activate the browser. */
function selectTab(browser, w, t) {
  if (CHROMIUM.concat(["Safari"]).indexOf(browser) < 0) throw new Error("Unknown browser");
  const app = Application(browser);
  const win = app.windows[w - 1];
  if (browser === "Safari") win.currentTab = win.tabs[t - 1];
  else if (browser === "Arc") win.tabs[t - 1].select();
  else win.activeTabIndex = t;
  try { win.index = 1; } catch (e) { }
  app.activate();
  return true;
}

/** Accessibility (mouse, keyboard, buttons) and Screen Recording (screenshots) for Coast Agent. */
function permissions() {
  let ax = null, screen = null;
  try { ax = !!$.AXIsProcessTrusted(); } catch (e) { }
  try { screen = !!$.CGPreflightScreenCaptureAccess(); } catch (e) { }
  return { accessibility: ax, screen: screen };
}

function closeApp(name) {
  const n = String(name).toLowerCase();
  let count = 0;
  for (const a of runningApps()) {
    const ln = a.localizedName.js;
    if (SELF.includes(ln)) continue; // never quit Coast itself
    if (ln.toLowerCase().includes(n)) { a.terminate; count++; }
  }
  return count;
}

/** Named buttons/links (and, with withText, static text / progress) in the front window (Accessibility),
 * centres in screen points. "Save|Retry" = any of these words. Time-limited. */
function uiFind(query, max, withText) {
  const qs = String(query || "").toLowerCase().split("|").map((x) => x.trim()).filter(Boolean), found = [], t0 = Date.now();
  let queue;
  try { queue = [Application("System Events").processes.whose({ frontmost: true })[0].windows[0]]; } catch (e) { return []; }
  while (queue.length && found.length < max && Date.now() - t0 < 2500) {
    const el = queue.shift();
    let kids = [];
    try { kids = el.uiElements(); } catch (e) { }
    for (const k of kids) {
      try {
        let name = k.name() || k.description() || "";
        if (!name && withText) { try { const v = k.value(); if (typeof v === "string") name = v; } catch (e) { } }
        if (name && (!qs.length || qs.some((q) => name.toLowerCase().includes(q)))) {
          const pos = k.position(), size = k.size();
          if (size[0] > 1 && size[1] > 1) found.push({ name: String(name).slice(0, 80), type: String(k.role()).replace(/^AX/, ""), x: Math.round(pos[0] + size[0] / 2), y: Math.round(pos[1] + size[1] / 2) });
        }
      } catch (e) { }
      queue.push(k);
      if (found.length >= max) break;
    }
  }
  return found;
}

/** The smallest named element of the front window under a point (screen points): for "what does this mean?". */
function uiAt(x, y) {
  const t0 = Date.now();
  let queue, best = null;
  try { queue = [Application("System Events").processes.whose({ frontmost: true })[0].windows[0]]; } catch (e) { return { name: "" }; }
  const app = activeWindow().Name;
  while (queue.length && Date.now() - t0 < 1500) {
    const el = queue.shift();
    let kids = [];
    try { kids = el.uiElements(); } catch (e) { }
    for (const k of kids) {
      try {
        const pos = k.position(), size = k.size();
        if (!(x >= pos[0] && y >= pos[1] && x < pos[0] + size[0] && y < pos[1] + size[1])) continue; // only look inside what's under the point
        queue.push(k);
        const area = size[0] * size[1];
        const get = (f) => { try { const v = f(); return typeof v === "string" ? v : ""; } catch (e) { return ""; } };
        const name = get(() => k.name()) || get(() => k.description()) || get(() => k.title());
        if (!best || area <= best.area) best = { area, name, type: String(k.role()).replace(/^AX/, ""), help: get(() => k.help()), value: get(() => k.value()).slice(0, 160), parent: best ? best.name : "", app, x: Math.round(pos[0]), y: Math.round(pos[1]), w: Math.round(size[0]), h: Math.round(size[1]) };
      } catch (e) { }
    }
  }
  if (!best) return { name: "" };
  delete best.area;
  best.name = String(best.name).slice(0, 200); best.help = String(best.help).slice(0, 300);
  return best;
}

// ---------- main loop ----------
function handle(line) {
  let id = null;
  try {
    const r = JSON.parse(line);
    id = r.id;
    let data = "OK";
    switch (r.cmd) {
      case "size": { const s = screenSize(); data = `${s.w}x${s.h}`; break; }
      case "frame": data = capture(0, 0, r.w, r.h, r.outW, r.outH, "jpg", r.q || 70); break;
      case "screenshot": data = capture(r.x, r.y, r.w, r.h, r.outW, r.outH, "png", 100); break;
      case "move": move(r.x, r.y); break;
      case "cursor": { const c = cursor(); data = `${c.x},${c.y}`; break; }
      case "button": button(r.button, r.down); break;
      case "click": click(r.button, r.count); break;
      case "scroll": scroll(r.clicks, r.horizontal); break;
      case "keysDown": keysDown(r.vks || []); break;
      case "keysUp": keysUp(r.vks || []); break;
      case "combo": combo(r.vks || [], r.repeat || 1); break;
      case "apps": data = listApps(); break;
      case "launch": openPath(String(r.appId)); break;
      case "launchexe": openPath(String(r.path)); break;
      case "openurl": openUrl(String(r.url)); break;
      case "defaultbrowser": data = defaultBrowser(); break;
      case "uifind": data = uiFind(r.query, r.max || 40, !!r.text); break;
      case "uiat": data = uiAt(Number(r.x), Number(r.y)); break;
      case "windows": data = windowsList(); break;
      case "activewindow": data = activeWindow(); break;
      case "window": { // minimize = cmd+M (to the Dock), maximize = green-button zoom
        const se = Application("System Events");
        if (r.action === "minimize") se.keystroke("m", { using: "command down" });
        else { const p = se.processes.whose({ frontmost: true })[0]; try { p.windows[0].attributes["AXFullScreen"].value = r.action === "maximize"; } catch (e) {} }
        data = true; break;
      }
      case "closeapp": data = closeApp(r.name); break;
      case "safeclose": data = safeClose(); break;
      case "closetab": data = closeTab(r.title); break;
      case "tabs": data = listTabs(); break;
      case "selecttab": data = selectTab(String(r.browser), Number(r.w), Number(r.t)); break;
      case "perms": data = permissions(); break;
      case "type": data = typeText($.NSString.alloc.initWithDataEncoding($.NSData.alloc.initWithBase64EncodedStringOptions(r.b64, 0), $.NSUTF8StringEncoding).js) || "OK"; break;
      case "appmedia": data = appMedia(r.name, r.action); break;
      case "duck": {
        const v = sys.getVolumeSettings().outputVolume;
        if (savedVolume === null && v > 0) { savedVolume = v; setVolume(v * (r.level || 0.25)); data = 1; } else data = 0;
        break;
      }
      case "unduck": if (savedVolume !== null) { setVolume(savedVolume); savedVolume = null; data = 1; } else data = 0; break;
      default: throw new Error(`Unknown command: ${r.cmd}`);
    }
    out({ id, ok: true, data });
  } catch (e) {
    out({ id, ok: false, error: String(e && e.message ? e.message : e) });
  }
}

function run() {
  const s = screenSize();
  out({ id: 0, ok: true, data: `${s.w}x${s.h}` });
  let buf = "";
  while (true) {
    const d = fin.availableData;
    if (!d || d.length === 0) break; // the app closed: stop
    buf += $.NSString.alloc.initWithDataEncoding(d, $.NSUTF8StringEncoding).js;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) handle(line);
    }
  }
}
