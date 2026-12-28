// Sound triggers: "when I double clap, pause Spotify", "when I whistle, next song".
// A small sound-recognition model (CED mini, ~500 kinds of sounds, runs on this PC,
// ~20 ms per check) listens to the last ~1.2 s of audio a few times a second.
// Only runs while at least one sound action is set.

import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Everyday words -> the model's sound names
const ALIASES = {
  clap: "Clapping", claps: "Clapping", clapping: "Clapping", "double clap": "Clapping", "hand clap": "Clapping",
  snap: "Finger snapping", "finger snap": "Finger snapping", snapping: "Finger snapping", "snap my fingers": "Finger snapping",
  whistle: "Whistling", whistling: "Whistling",
  knock: "Knock", knocking: "Knock", "knock on the desk": "Knock", "knock on the table": "Knock",
  cough: "Cough", sneeze: "Sneeze", laugh: "Laughter", laughing: "Laughter",
  "dog bark": "Bark", bark: "Bark", doorbell: "Doorbell", "phone ring": "Telephone bell ringing", ringtone: "Ringtone",
  "baby cry": "Baby cry, infant cry", alarm: "Alarm", "smoke alarm": "Smoke detector, smoke alarm", tap: "Tap",
};

export class SoundTriggers {
  constructor({ model, labels, onTrigger }) {
    this.modelPath = model;
    this.labelsPath = labels;
    this.onTrigger = onTrigger;
    this.actions = [];
    this.ring = new Float32Array(16000 * 2);
    this.total = 0;
    this.sinceCheck = 0;
    this.lastFire = 0;
    this.names = null;
  }

  loadNames() {
    if (this.names) return this.names;
    const csv = fs.readFileSync(this.labelsPath, "utf8").split(/\r?\n/).slice(1);
    this.names = csv.map((l) => { const m = /"([^"]+)"\s*$/.exec(l); return m ? m[1] : null; }).filter(Boolean);
    return this.names;
  }

  /** "double clap" -> { label: "Clapping", count: 2 }; null if unknown. */
  resolve(sound, count) {
    const s = String(sound || "").toLowerCase().trim();
    let n = Number(count) || (/\bdouble\b/.test(s) ? 2 : /\btriple\b/.test(s) ? 3 : 1);
    const plain = s.replace(/\b(double|triple|two|three|times?)\b/g, "").trim();
    let label = ALIASES[plain] ?? ALIASES[s];
    if (!label) label = this.loadNames().find((x) => x.toLowerCase() === plain) ?? this.loadNames().find((x) => x.toLowerCase().includes(plain));
    return label ? { label, count: Math.max(1, Math.min(4, n)) } : null;
  }

  setActions(list) {
    this.actions = (list || []).filter((a) => a && a.label);
    if (this.actions.length && !this.tagger) {
      const sherpa = require("sherpa-onnx-node");
      this.tagger = new sherpa.AudioTagging({ model: { ced: this.modelPath, numThreads: 1 }, labels: this.labelsPath, topK: 15 });
    }
  }

  feed(samples) {
    if (!this.actions.length) return;
    const r = this.ring, n = r.length, step = 16000 * 0.4; // check ~2.5 times a second
    for (let i = 0; i < samples.length; i++) {
      r[this.total % n] = samples[i];
      this.total++;
      if (++this.sinceCheck >= step) { this.sinceCheck = 0; this.check(); }
    }
  }

  window(sec) {
    const len = Math.min(Math.round(sec * 16000), this.total, this.ring.length);
    const out = new Float32Array(len);
    for (let k = 0; k < len; k++) out[k] = this.ring[(this.total - len + k) % this.ring.length];
    return out;
  }

  /** Count sharp sound starts (claps, knocks) in a clip, at least 90 ms apart. */
  static onsets(clip) {
    let count = 0, prev = 0, last = -1e9, floor = 0.01;
    for (let i = 0; i + 160 <= clip.length; i += 160) {
      let sq = 0;
      for (let k = i; k < i + 160; k++) sq += clip[k] * clip[k];
      const rms = Math.sqrt(sq / 160);
      if (rms > Math.max(0.05, floor * 5) && prev < rms / 3 && i - last >= 1440) { count++; last = i; }
      floor = rms < floor ? floor * 0.8 + rms * 0.2 : floor * 0.98 + rms * 0.02;
      prev = rms;
    }
    return count;
  }

  check() {
    if (Date.now() - this.lastFire < 1500) return;
    const clip = this.window(1.2);
    let peak = 0;
    for (const x of clip) { const a = Math.abs(x); if (a > peak) peak = a; }
    if (peak < 0.05) return; // silence
    const s = this.tagger.createStream();
    s.acceptWaveform({ sampleRate: 16000, samples: clip });
    const events = this.tagger.compute(s, 15);
    const hits = this.actions.filter((a) => {
      const e = events.find((ev) => ev.name === a.label);
      if (!e || e.prob < 0.2) return false;
      return a.count <= 1 || SoundTriggers.onsets(clip) >= a.count;
    });
    if (hits.length) {
      this.lastFire = Date.now();
      for (const a of hits) this.onTrigger?.(a, events[0]);
    }
  }
}
