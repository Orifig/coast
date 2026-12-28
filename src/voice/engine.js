// Always-on listening: voice activity detection -> speech-to-text (Parakeet on the PC writes the final text;
// our streaming model shows live words while you talk and backs Parakeet up).
// Audio arrives as 16 kHz mono Float32 chunks from the window's microphone.

import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { modelPaths } from "./models.js";
import { RealtimeStt } from "./realtime.js";
import { SoundTriggers } from "./sounds.js";
import { LiveLocal } from "./live.js";
import fs from "node:fs";
import { applyCorrections } from "./profile.js";

const require = createRequire(import.meta.url);

// Names the cloud hearing should expect (Microsoft phrase list).
const CLOUD_PHRASES = ["Coast", "Hey Coast", "Claude", "Hey Claude", "Dia", "WhatsApp", "Spotify", "Vivaldi", "ChatGPT", "Gmail", "YouTube", "Aim Assist", "Antigravity", "Four Seasons", "shekels", "stop stop stop"];

export class VoiceEngine extends EventEmitter {
  constructor(modelsDir, { personal = false, live = false, lazyAsr = false } = {}) {
    super();
    this.wantLive = live;
    this.lazyAsr = lazyAsr; // cloud hearing: load Parakeet (~1 GB RAM) only the first time the cloud fails
    this.dir = modelsDir;
    this.paths = modelPaths(modelsDir, { personal });
    this.pending = new Float32Array(0);
    this.queue = Promise.resolve();
    // Keep the last 20 s of audio so each sentence can include a little audio from
    // just before speech was detected (otherwise the first word gets cut off).
    this.history = new Float32Array(16000 * 20);
    this.total = 0; // samples fed to the VAD so far
    this.ready = false;
  }

  async init() {
    const sherpa = require("sherpa-onnx-node");
    this.vad = new sherpa.Vad({
      sileroVad: {
        model: this.paths.vad,
        threshold: 0.3, // lower = hears quieter voices
        minSilenceDuration: 0.35, // pause that ends a sentence
        minSpeechDuration: 0.2,
        maxSpeechDuration: 15,
        windowSize: 512,
      },
      sampleRate: 16000,
      numThreads: 1,
      debug: false,
    }, 30);
    if (!this.lazyAsr) this.asr = await this.makeAsr(sherpa);
    // Live words while you talk (on this PC). Off by default (Ori 2026-12-28): the model isn't even loaded.
    if (this.wantLive && fs.existsSync(this.paths.nemotron.encoder)) {
      try {
        const live = new LiveLocal(this.paths.nemotron, 2);
        await live.init();
        live.on("partial", (t) => { if (!this.rt) this.emit("partial", applyCorrections(t, this.fixes)); });
        live.on("error", (e) => this.emit("error", e));
        this.live = live;
      } catch (e) { this.emit("error", e); }
    }
    this.liveOn = true;
    this.sounds = new SoundTriggers({ ...this.paths.sound, onTrigger: (action, top) => this.emit("sound", action, top) });
    this.ready = true;
  }

  makeAsr(sherpa = require("sherpa-onnx-node")) {
    return sherpa.OfflineRecognizer.createAsync({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        transducer: this.paths.parakeet,
        modelType: "nemo_transducer",
        tokens: this.paths.tokens,
        numThreads: 3,
        provider: "cpu",
        debug: false,
      },
    });
  }

  /** Switch the final-text model (personal on/off) without restarting. */
  async reloadAsr(personal) {
    const paths = modelPaths(this.dir, { personal });
    if (paths.parakeet.encoder === this.paths.parakeet.encoder) return this.paths.personal;
    this.paths = { ...this.paths, parakeet: paths.parakeet, tokens: paths.tokens, personal: paths.personal };
    this.asr = await this.makeAsr();
    return this.paths.personal;
  }

  /** Feed 16 kHz mono samples. */
  feed(samples) {
    if (!this.ready) return;
    const all = new Float32Array(this.pending.length + samples.length);
    all.set(this.pending);
    all.set(samples, this.pending.length);
    let i = 0;
    for (; i + 512 <= all.length; i += 512) {
      const win = all.subarray(i, i + 512);
      this.remember(win);
      this.vad.acceptWaveform(win);
      // Speech just started: open the connection to the cloud hearing now, so it's ready when the sentence ends
      // (a fresh secure connection from Israel costs ~0.6 s; idle connections are closed after a few seconds).
      const detected = this.vad.isDetected();
      if (detected && !this.wasDetected) this.warmCloud();
      this.wasDetected = detected;
      // Live words on this PC while you talk (only when ElevenLabs isn't doing it)
      if (this.live && this.liveOn && !this.rt) {
        if (!this.localStreaming && this.vad.isDetected()) {
          this.localStreaming = true;
          this.liveBuf = [];
          this.live.begin(this.recent(0.4));
        } else if (this.localStreaming) {
          this.liveBuf.push(Float32Array.from(win));
          if (this.liveBuf.length >= 3) this.flushLive();
        }
      }
      // Live streaming to ElevenLabs while you talk
      if (this.rt) {
        if (!this.streaming && this.vad.isDetected()) {
          this.streaming = true;
          this.rtBuf = [];
          this.rt.begin(this.recent(0.4));
        } else if (this.streaming) {
          this.rtBuf.push(Float32Array.from(win));
          if (this.rtBuf.length >= 3) this.flushRt();
        }
      }
    }
    this.pending = all.slice(i);
    this.sounds?.feed(samples);
    const speaking = this.vad.isDetected();
    if (speaking !== this.speaking) { this.speaking = speaking; this.emit("speaking", speaking); }
    while (!this.vad.isEmpty()) {
      const seg = this.vad.front(false);
      this.vad.pop();
      const audio = this.withPreroll(seg);
      let liveFinal = null;
      if (this.localStreaming) { this.flushLive(); this.localStreaming = false; liveFinal = this.live.end(); }
      let live = null;
      if (this.rt && this.streaming) {
        this.flushRt();
        this.streaming = false;
        live = this.rt.commit();
        live.catch(() => {}); // handled in transcribe
      }
      // Transcribe one sentence at a time, in order.
      this.queue = this.queue.then(() => this.transcribe(audio, live, liveFinal)).catch((e) => this.emit("error", e));
    }
  }

  remember(win) {
    const h = this.history, n = h.length;
    for (let k = 0; k < win.length; k++) h[(this.total + k) % n] = win[k];
    this.total += win.length;
  }

  withPreroll(seg, prerollSec = 0.35, tailSec = 0.15) {
    const h = this.history, n = h.length;
    const len = seg.samples.length;
    const start = Math.max(seg.start - Math.round(prerollSec * 16000), this.total - n, 0);
    const end = Math.min(seg.start + len + Math.round(tailSec * 16000), this.total);
    if (!(end > start) || seg.start < this.total - n) return Float32Array.from(seg.samples);
    const out = new Float32Array(end - start);
    for (let k = 0; k < out.length; k++) out[k] = h[(start + k) % n];
    return out;
  }

  /** Cloud hearing: { apiKey, gateway: true, model } = Vercel AI Gateway (default: Microsoft MAI-Transcribe 2.5), or null for local only. */
  setCloud(cloud) {
    this.cloud = cloud && cloud.apiKey ? cloud : null;
    if (this.rt && (!this.cloud || this.cloud.gateway || this.rt.apiKey !== this.cloud.apiKey)) { this.rt.close(); this.rt = null; }
    if (this.cloud && !this.cloud.gateway && !this.rt) {
      this.rt = new RealtimeStt(this.cloud.apiKey);
      this.rt.on("error", (e) => this.emit("cloud-error", e));
      this.rt.on("partial", (t) => this.emit("partial", applyCorrections(t, this.fixes)));
    }
    this.streaming = false;
  }

  flushLive() {
    if (!this.liveBuf?.length) return;
    const n = this.liveBuf.reduce((a, b) => a + b.length, 0);
    const out = new Float32Array(n);
    let o = 0;
    for (const b of this.liveBuf) { out.set(b, o); o += b.length; }
    this.liveBuf = [];
    this.live.push(out);
  }

  /** Personal fixes learned by "Train to my voice" ({ heard: said }). */
  setCorrections(fixes) { this.fixes = fixes && Object.keys(fixes).length ? fixes : null; }

  /** Live words on this PC on/off (Settings). */
  setLiveLocal(on) { this.liveOn = !!on; if (!on && this.localStreaming) { this.localStreaming = false; this.live?.end().catch(() => {}); } }

  flushRt() {
    if (!this.rtBuf?.length) return;
    const n = this.rtBuf.reduce((a, b) => a + b.length, 0);
    const out = new Float32Array(n);
    let o = 0;
    for (const b of this.rtBuf) { out.set(b, o); o += b.length; }
    this.rtBuf = [];
    this.rt.push(out);
  }

  /** The last `sec` seconds of audio (for the start of a live stream). */
  recent(sec) {
    const n = Math.min(Math.round(sec * 16000), this.total, this.history.length);
    const out = new Float32Array(n);
    for (let k = 0; k < n; k++) out[k] = this.history[(this.total - n + k) % this.history.length];
    return out;
  }

  async cloudTranscribe(samples) {
    // 16 kHz mono 16-bit PCM, sent only for detected speech (never silence)
    const pcm = Buffer.alloc(samples.length * 2);
    for (let i = 0; i < samples.length; i++) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), i * 2);
    if (this.cloud.gateway) return this.gatewayTranscribe(pcm);
    const send = async (withKeyterms) => {
      const form = new FormData();
      form.append("model_id", "scribe_v2");
      form.append("file_format", "pcm_s16le_16");
      form.append("language_code", "en");
      form.append("tag_audio_events", "false");
      if (withKeyterms) for (const k of ["Coast", "Hey Coast", "Claude", "Hey Claude", "Spotify", "Vivaldi", "ChatGPT"]) form.append("keyterms", k);
      form.append("file", new Blob([pcm], { type: "application/octet-stream" }), "speech.pcm");
      const res = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
        method: "POST", headers: { "xi-api-key": this.cloud.apiKey }, body: form, signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) { const e = new Error(`ElevenLabs ${res.status}: ${(await res.text()).slice(0, 200)}`); e.status = res.status; throw e; }
      return String((await res.json()).text ?? "").trim();
    };
    try { return await send(!this.cloud.noKeyterms); }
    catch (e) {
      if (e.status === 400 || e.status === 422) { this.cloud.noKeyterms = true; return await send(false); }
      throw e;
    }
  }

  /** One finished sentence -> text, through Vercel AI Gateway with the app's Vercel key.
   *  Microsoft MAI-Transcribe 2.5: on Ori's own recordings with music behind him it got 90% of words right
   *  (Parakeet 68%, ElevenLabs 62%, OpenAI 73%), ~0.4 s, $0.10 per hour of audio (Dec 2026 test). */
  warmCloud() {
    if (!this.cloud?.gateway || Date.now() - (this.warmedAt || 0) < 1500) return;
    this.warmedAt = Date.now();
    fetch("https://ai-gateway.vercel.sh/v1/models", { method: "HEAD", signal: AbortSignal.timeout(3000) }).catch(() => {});
  }

  async gatewayTranscribe(pcm) {
    const t0 = performance.now();
    const h = Buffer.alloc(44);
    h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8); h.write("fmt ", 12);
    h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24);
    h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
    const res = await fetch("https://ai-gateway.vercel.sh/v4/ai/transcription-model", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.cloud.apiKey}`, "ai-gateway-protocol-version": "0.0.1",
        "ai-transcription-model-specification-version": "4", "ai-model-id": this.cloud.model || "microsoft/mai-transcribe-2.5",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        audio: Buffer.concat([h, pcm]).toString("base64"), mediaType: "audio/wav",
        // English only (once wrote Hindi with music behind), and the names it kept mishearing ("Dia" -> "dear", "Hey Coast" -> "They ghost").
        providerOptions: { azure: { locales: ["en"], phraseList: { phrases: CLOUD_PHRASES } } },
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) { const err = new Error(`cloud hearing ${res.status}: ${(await res.text()).slice(0, 200)}`); err.status = res.status; throw err; }
    const text = String((await res.json()).text ?? "").trim();
    this.lastCloudMs = Math.round(performance.now() - t0);
    if (/[^\x00-\x7F’‘“”–—…€£]/.test(text)) { const err = new Error(`not English: "${text.slice(0, 40)}"`); err.status = 0; throw err; } // -> Parakeet/Nemotron on the PC
    return text;
  }

  async transcribe(samples, live = null, liveFinal = null) {
    const t0 = performance.now();
    // Bring every sentence to the same loudness so quiet speech is read as well as loud.
    let peak = 0;
    for (let i = 0; i < samples.length; i++) { const a = Math.abs(samples[i]); if (a > peak) peak = a; }
    if (peak > 0.001 && peak < 0.7) { const g = Math.min(20, 0.7 / peak); for (let i = 0; i < samples.length; i++) samples[i] *= g; }
    let text = "";
    let via = "local";
    if (live) {
      try { text = await live; via = "ElevenLabs live"; }
      catch (e) { this.emit("cloud-error", e); }
    }
    if (via === "local" && this.cloud) {
      try { text = await this.cloudTranscribe(samples); via = this.cloud.gateway ? `Microsoft (cloud ${this.lastCloudMs} ms, ${(samples.length / 16000).toFixed(1)} s of audio)` : "ElevenLabs"; }
      catch (e) { this.emit("cloud-error", e); }
    }
    // Two passes: NVIDIA Nemotron EN (English only) shows live words while you talk; when the sentence ends Parakeet v3
    // re-reads the whole thing and writes the final text. Parakeet knows 25 languages and with music behind you it can
    // drift (Portuguese, Czech): then the English-only Nemotron text is used instead.
    if (via === "local" && !this.asr) {
      // Backup hearing on this PC, loaded on first need (slow laptops: saves ~1 GB of memory while the cloud works).
      if (!fs.existsSync(this.paths.parakeet.encoder)) { this.emit("error", new Error("backup hearing not downloaded yet")); return; }
      try { this.asr = await (this.asrLoading ??= this.makeAsr()); } catch (err) { this.asrLoading = null; this.emit("error", err); return; }
    }
    if (via === "local") {
      const stream = this.asr.createStream();
      stream.acceptWaveform({ sampleRate: 16000, samples });
      const r = await this.asr.decodeAsync(stream);
      text = String(r?.text ?? "").trim();
      const notEnglish = /[^\x00-\x7F’‘“”–—…]/.test(text) || /\b(?:que|não|para|com|está|muito|pero|una|esto|eso|obrigado|gracias|você)\b/i.test(text);
      if ((!text || notEnglish) && liveFinal) {
        const t = await liveFinal;
        if (t && /[a-z]/i.test(t)) { text = t; via = "nemotron"; }
      }
    }
    if (text) this.emit("heard", applyCorrections(text, this.fixes), Math.round(performance.now() - t0), via === "local" ? (this.paths.personal ? "your voice model on this PC" : "Parakeet on this PC") : via === "nemotron" ? "Nemotron EN on this PC" : via, peak, text);
  }

  reset() {
    this.pending = new Float32Array(0);
    this.total = 0;
    try { this.vad?.reset(); } catch {}
  }
}
