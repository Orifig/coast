// Helpers for "Install on this PC" (USB stick -> this computer).

// Only two keys (Ori 2026-12-26): Vercel AI Gateway (Claude + Gemini + updates) and Sqwish (router).
export const KEY_FIELDS = ["vercelKeyEnc", "sqwishKeyEnc"];
// Keys of older versions: removed from settings once a Vercel key is saved.
export const OLD_KEY_FIELDS = ["apiKeyEnc", "elevenKeyEnc", "geminiKeyEnc", "updateTokenEnc"];
export const HANDOFF_ENV = "CLAUDE_AGENT_KEY_HANDOFF";

/** Settings for the installed copy. What this PC already had wins; the stick only fills gaps.
 *  The stick's encrypted keys are left out: only the stick can read them (see packKeys). */
export function mergeInstallSettings(existing, usb) {
  const fromUsb = { ...usb };
  for (const k of [...KEY_FIELDS, "pinCheck", "usbSalt"]) delete fromUsb[k];
  return { ...fromUsb, ...(existing ?? {}) };
}

/** Windows encryption is tied to each copy's own data folder, so the installed copy must
 *  encrypt the keys itself. They're handed over in memory (environment), never on disk. */
export function packKeys(settings, vault) {
  const keys = {};
  for (const k of KEY_FIELDS) { const v = vault.decrypt(settings[k]); if (v) keys[k] = v; }
  return JSON.stringify(keys);
}

/** Take the handed-over keys out of the environment (so no child process sees them). */
export function takeKeys(env) {
  const raw = env[HANDOFF_ENV];
  delete env[HANDOFF_ENV];
  if (!raw) return {};
  try {
    const all = JSON.parse(raw);
    return Object.fromEntries(KEY_FIELDS.filter((k) => typeof all?.[k] === "string" && all[k]).map((k) => [k, all[k]]));
  } catch { return {}; }
}

/** Encrypt handed-over keys into settings. true if anything was saved. */
export function storeKeys(keys, settings, vault) {
  let changed = false;
  for (const [k, v] of Object.entries(keys)) {
    const enc = vault.encrypt(v);
    if (enc) { settings[k] = enc; changed = true; }
  }
  return changed;
}


/**
 * Settings for a USB copy made from this PC: everything except this PC's keys, plus the keys
 * re-encrypted with the USB PIN (so they work on any PC, and only with the PIN).
 * `plainKeys` = { apiKeyEnc: "sk-...", ... } decrypted on this PC; `makeVault(settings)` -> a USB Vault.
 */
export function usbSettings(pcSettings, plainKeys, pin, makeVault, existingUsb = null) {
  const s = { ...(existingUsb ?? {}), ...pcSettings };
  for (const k of [...KEY_FIELDS, "pinCheck", "usbSalt", "micDevice"]) delete s[k];
  s.onboarded = false; // whoever gets the stick sees the welcome tour
  const v = makeVault(s); // creates a fresh usbSalt, unlocked with no PIN
  v.setPin(String(pin ?? ""));
  for (const [k, val] of Object.entries(plainKeys)) if (val) s[k] = v.encrypt(val);
  return s;
}
