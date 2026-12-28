// ElevenLabs realtime speech-to-text: audio is streamed WHILE you talk, so the
// text is ready a moment after you stop (instead of uploading the whole sentence after).
// Only speech is sent (the local voice detector decides when), never silence.

import { EventEmitter } from "node:events";

const KEYTERMS = ["Coast", "Hey Coast", "Claude", "Hey Claude", "Spotify", "Vivaldi", "ChatGPT", "2048"];

function toPcm16Base64(samples) {
  const buf = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), i * 2);
  return buf.toString("base64");
}

export class RealtimeStt extends EventEmitter {
  constructor(apiKey) {
    super();
    this.apiKey = apiKey;
    this.ws = null;
    this.opening = null;
    this.pending = []; // resolvers waiting for a committed transcript, in order
    this.queue = []; // messages to send once open
    this.idleTimer = null;
  }

  async open() {
    if (this.ws && this.ws.readyState === 1) return this.ws;
    if (this.opening) return this.opening;
    this.opening = (async () => {
      const res = await fetch("https://api.elevenlabs.io/v1/single-use-token/realtime_scribe", {
        method: "POST", headers: { "xi-api-key": this.apiKey }, signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) throw new Error(`ElevenLabs token ${res.status}: ${(await res.text()).slice(0, 150)}`);
      const { token } = await res.json();
      const url = `wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v2_realtime&audio_format=pcm_16000&commit_strategy=manual&language_code=en&token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(url);
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("ElevenLabs realtime: connection timed out")), 5000);
        ws.addEventListener("open", () => { clearTimeout(t); resolve(); }, { once: true });
        ws.addEventListener("error", () => { clearTimeout(t); reject(new Error("ElevenLabs realtime: connection failed")); }, { once: true });
      });
      ws.addEventListener("message", (e) => this.onMessage(e.data));
      ws.addEventListener("close", () => {
        if (this.ws === ws) this.ws = null;
        for (const p of this.pending.splice(0)) p.reject(new Error("ElevenLabs realtime: connection closed"));
      });
      ws.send(JSON.stringify({ message_type: "update_keyterms", keyterms: KEYTERMS }));
      this.ws = ws;
      for (const m of this.queue.splice(0)) ws.send(m);
      return ws;
    })();
    try { return await this.opening; } finally { this.opening = null; }
  }

  onMessage(raw) {
    let m;
    try { m = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw).toString()); } catch { return; }
    if (m.message_type === "partial_transcript" && m.text) this.emit("partial", m.text);
    else if (m.message_type === "committed_transcript" || m.message_type === "committed_transcript_with_timestamps") {
      const p = this.pending.shift();
      p?.resolve(String(m.text ?? "").trim());
    } else if (/error|exceeded|throttled|rate_limited|invalid/.test(String(m.message_type))) {
      this.emit("error", new Error(`ElevenLabs realtime: ${m.message_type} ${m.message ?? m.error ?? ""}`.trim()));
    }
  }

  send(obj) {
    const msg = JSON.stringify(obj);
    if (this.ws && this.ws.readyState === 1) this.ws.send(msg);
    else this.queue.push(msg);
  }

  /** Speech started: open the connection (if needed) and send the bit of audio from just before. */
  begin(preroll) {
    clearTimeout(this.idleTimer);
    this.open().catch((e) => this.emit("error", e));
    if (preroll?.length) this.push(preroll);
  }

  push(samples) {
    this.send({ message_type: "input_audio_chunk", audio_base_64: toPcm16Base64(samples), commit: false, sample_rate: 16000 });
  }

  /** Speech ended: ask for the final text. Resolves with the transcript. */
  commit(timeoutMs = 1500) {
    const p = new Promise((resolve, reject) => {
      const entry = { resolve, reject };
      this.pending.push(entry);
      setTimeout(() => {
        const i = this.pending.indexOf(entry);
        if (i >= 0) { this.pending.splice(i, 1); reject(new Error("ElevenLabs realtime: no transcript in time")); }
      }, timeoutMs);
    });
    this.send({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 16000 });
    // Close after a quiet minute; a new one opens when you talk again.
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close(), 60000);
    return p;
  }

  close() {
    clearTimeout(this.idleTimer);
    try { this.ws?.close(); } catch {}
    this.ws = null;
    this.queue = [];
  }
}
