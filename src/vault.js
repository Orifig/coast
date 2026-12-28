// Where API keys are kept.
// Installed on a PC: Windows' own encryption (only that Windows account can read them).
// On a USB stick: AES-256 with a key made from your PIN, so the keys work on any PC
// but are useless to someone who finds the stick without the PIN.

import crypto from "node:crypto";
import { KEY_FIELDS } from "./install.js";

export class Vault {
  constructor({ portable, safeStorage, settings }) {
    this.portable = portable;
    this.safeStorage = safeStorage;
    this.settings = settings;
    this.key = null; // unlocked AES key (USB mode)
    if (portable) {
      settings.usbSalt ??= crypto.randomBytes(16).toString("base64");
      if (!settings.pinCheck) this.key = this.derive(""); // no PIN set: unlocked
    }
  }

  derive(pin) {
    return crypto.scryptSync(`claude-agent:${pin}`, Buffer.from(this.settings.usbSalt, "base64"), 32);
  }

  get needsPin() { return this.portable && !this.key; }

  /** Try a PIN. true if it's right. */
  unlock(pin) {
    const key = this.derive(String(pin ?? ""));
    try {
      if (this.settings.pinCheck && this.aesDecrypt(this.settings.pinCheck, key) !== "ok") return false;
      this.key = key;
      return true;
    } catch { return false; }
  }

  /** Check a PIN without changing anything. */
  verifyPin(pin) {
    if (!this.portable || !this.settings.pinCheck) return true;
    try { return this.aesDecrypt(this.settings.pinCheck, this.derive(String(pin ?? ""))) === "ok"; } catch { return false; }
  }

  /** Set or change the USB PIN ("" = no PIN). Re-encrypts saved keys. */
  setPin(pin) {
    if (!this.portable || this.needsPin) return false;
    const plain = {};
    for (const k of KEY_FIELDS) if (this.settings[k]) plain[k] = this.decrypt(this.settings[k]);
    this.key = this.derive(String(pin ?? ""));
    this.settings.pinCheck = pin ? this.aesEncrypt("ok", this.key) : undefined;
    for (const [k, v] of Object.entries(plain)) if (v) this.settings[k] = this.encrypt(v);
    return true;
  }

  aesEncrypt(text, key) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", key, iv);
    const ct = Buffer.concat([c.update(text, "utf8"), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
  }

  aesDecrypt(b64, key) {
    const b = Buffer.from(b64, "base64");
    const d = crypto.createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
  }

  encrypt(text) {
    if (this.portable) {
      if (!this.key) throw new Error("Enter your PIN first.");
      return `usb:${this.aesEncrypt(text, this.key)}`;
    }
    if (!this.safeStorage.isEncryptionAvailable()) return "";
    return this.safeStorage.encryptString(text).toString("base64");
  }

  decrypt(enc) {
    if (!enc) return "";
    try {
      if (enc.startsWith("usb:")) return this.key ? this.aesDecrypt(enc.slice(4), this.key) : "";
      return this.safeStorage.decryptString(Buffer.from(enc, "base64"));
    } catch { return ""; }
  }
}
