// Live words while you talk, on this PC (no internet): wraps live-worker.js.
import { Worker } from "node:worker_threads";
import { EventEmitter } from "node:events";

export class LiveLocal extends EventEmitter {
  constructor(model, threads = 2) {
    super();
    this.model = model; this.threads = threads; this.id = 0; this.active = false; this.finals = new Map();
  }

  init() {
    return new Promise((resolve, reject) => {
      this.worker = new Worker(new URL("./live-worker.js", import.meta.url), { workerData: { model: this.model, threads: this.threads } });
      this.worker.on("message", (m) => {
        if (m.type === "ready") resolve();
        else if (m.type === "partial" && m.id === this.id && this.active) this.emit("partial", m.text);
        else if (m.type === "final") { this.finals.get(m.id)?.(m.text); this.finals.delete(m.id); }
      });
      this.worker.once("error", (e) => { this.emit("error", e); reject(e); });
    });
  }

  /** Speech started: `preroll` = the audio from just before it was detected. */
  begin(preroll) { this.id++; this.active = true; this.worker?.postMessage({ type: "begin", id: this.id, samples: preroll }); }
  push(samples) { if (this.active) this.worker?.postMessage({ type: "audio", id: this.id, samples }); }
  /** Sentence over. Resolves with the final text (English only, trained for commands), or "" if slow/failed. */
  end(timeoutMs = 1500) {
    if (!this.active || !this.worker) { this.active = false; return Promise.resolve(""); }
    this.active = false;
    const id = this.id;
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.finals.delete(id); resolve(""); }, timeoutMs);
      this.finals.set(id, (text) => { clearTimeout(t); resolve(text); });
      this.worker.postMessage({ type: "end", id });
    });
  }
  close() { this.worker?.terminate(); this.worker = null; }
}
