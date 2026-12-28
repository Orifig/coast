// Map xdotool-style key names (what Claude sends, e.g. "ctrl+s", "Return",
// "alt+Tab") to Windows virtual-key codes.

const NAMED = {
  return: 0x0d, enter: 0x0d, kp_enter: 0x0d,
  tab: 0x09, iso_left_tab: 0x09,
  escape: 0x1b, esc: 0x1b,
  backspace: 0x08,
  delete: 0x2e, del: 0x2e,
  insert: 0x2d, ins: 0x2d,
  home: 0x24, end: 0x23,
  page_up: 0x21, pageup: 0x21, prior: 0x21, pgup: 0x21,
  page_down: 0x22, pagedown: 0x22, next: 0x22, pgdn: 0x22,
  left: 0x25, up: 0x26, right: 0x27, down: 0x28,
  space: 0x20,
  ctrl: 0x11, control: 0x11, control_l: 0x11, control_r: 0x11,
  shift: 0x10, shift_l: 0x10, shift_r: 0x10,
  alt: 0x12, alt_l: 0x12, alt_r: 0x12, option: 0x12,
  super: 0x5b, super_l: 0x5b, super_r: 0x5c, win: 0x5b, windows: 0x5b,
  meta: 0x5b, meta_l: 0x5b, cmd: 0x5b, command: 0x5b,
  caps_lock: 0x14, capslock: 0x14,
  num_lock: 0x90, scroll_lock: 0x91,
  print: 0x2c, printscreen: 0x2c, print_screen: 0x2c,
  menu: 0x5d, apps: 0x5d,
  pause: 0x13,
  minus: 0xbd, equal: 0xbb, plus: 0xbb, comma: 0xbc, period: 0xbe,
  slash: 0xbf, semicolon: 0xba, apostrophe: 0xde, quoteright: 0xde,
  grave: 0xc0, quoteleft: 0xc0, bracketleft: 0xdb, backslash: 0xdc,
  bracketright: 0xdd,
  xf86audioraisevolume: 0xaf, xf86audiolowervolume: 0xae, xf86audiomute: 0xad,
  xf86audioplay: 0xb3, xf86audiopause: 0xb3, xf86audionext: 0xb0, xf86audioprev: 0xb1,
  volumeup: 0xaf, volumedown: 0xae, volumemute: 0xad,
  kp_add: 0x6b, kp_subtract: 0x6d, kp_multiply: 0x6a, kp_divide: 0x6f, kp_decimal: 0x6e,
};

const PUNCT = {
  "-": 0xbd, "=": 0xbb, ",": 0xbc, ".": 0xbe, "/": 0xbf, ";": 0xba,
  "'": 0xde, "`": 0xc0, "[": 0xdb, "\\": 0xdc, "]": 0xdd, " ": 0x20,
};

export function keyToVk(name) {
  if (typeof name !== "string" || name.length === 0) throw new Error("Empty key name");
  if (name.length === 1) {
    const c = name;
    if (/[a-z]/i.test(c)) return c.toUpperCase().charCodeAt(0);
    if (/[0-9]/.test(c)) return c.charCodeAt(0);
    if (c in PUNCT) return PUNCT[c];
  }
  const n = name.toLowerCase();
  if (n in NAMED) return NAMED[n];
  let m = /^f([1-9]|1[0-9]|2[0-4])$/.exec(n);
  if (m) return 0x6f + Number(m[1]);
  m = /^kp_([0-9])$/.exec(n);
  if (m) return 0x60 + Number(m[1]);
  throw new Error(`Unknown key: "${name}"`);
}

// "ctrl+shift+t" -> [VK_CONTROL, VK_SHIFT, 0x54]. A lone "+" is the plus key.
export function comboToVks(combo) {
  if (typeof combo !== "string" || combo.trim() === "") throw new Error("Empty key combination");
  const s = combo.trim();
  if (s === "+") return [0xbb];
  const parts = s.split("+");
  // "ctrl++" -> ["ctrl", "", ""]: treat trailing empty parts as the plus key
  const keys = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i].trim();
    if (p === "") {
      if (i === parts.length - 1) keys.push("plus");
      continue;
    }
    keys.push(p);
  }
  return keys.map(keyToVk);
}

// Modifier text on clicks/scrolls: "shift", "ctrl+shift", ...
export function modifiersToVks(text) {
  if (!text) return [];
  return comboToVks(text);
}
