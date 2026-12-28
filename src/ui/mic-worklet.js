// Microphone -> 16 kHz mono chunks (~100 ms), with automatic volume levelling.
import { Agc } from "./agc.js";

class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.acc = 0; this.sum = 0; this.count = 0;
    this.buf = new Float32Array(1600); this.n = 0;
    this.agc = new Agc();
    this.port.onmessage = (e) => { if (e.data && e.data.sensitivity) this.agc.sensitivity = e.data.sensitivity; };
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]; this.count++; this.acc += 1;
      if (this.acc >= this.ratio) {
        this.acc -= this.ratio;
        this.buf[this.n++] = this.sum / this.count;
        this.sum = 0; this.count = 0;
        if (this.n === this.buf.length) {
          const level = this.agc.process(this.buf);
          this.port.postMessage({ samples: this.buf, level });
          this.buf = new Float32Array(1600); this.n = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("mic-processor", MicProcessor);
