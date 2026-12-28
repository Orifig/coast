// Automatic volume levelling for the microphone (used by mic-worklet.js, and by tests).
// Boosts quiet *speech* up to a steady level, but never pumps up background noise:
// the gain only learns from sound that is clearly louder than the room's noise floor.
export class Agc {
  constructor() {
    this.sensitivity = 1;  // user setting, 0.5 .. 3
    this.gain = 3;         // current gain
    this.noise = 0.002;    // estimated noise floor (RMS)
  }

  /** Process one chunk in place. Returns a 0..1 level for a meter. */
  process(buf) {
    let sq = 0, peak = 0;
    for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > peak) peak = a; sq += buf[i] * buf[i]; }
    const rms = Math.sqrt(sq / buf.length);
    // noise floor: drops quickly to quieter chunks, rises very slowly
    this.noise = rms < this.noise ? this.noise * 0.7 + rms * 0.3 : this.noise * 0.995 + rms * 0.005;
    const isSpeech = rms > Math.max(this.noise * 3, 0.0015);
    if (isSpeech) {
      const want = Math.min(8, Math.max(1, 0.3 / Math.max(peak, 1e-4)));
      this.gain = this.gain * 0.85 + want * 0.15;
    }
    const g = this.gain * this.sensitivity;
    for (let i = 0; i < buf.length; i++) buf[i] = Math.tanh(buf[i] * g);
    return Math.min(1, rms * g * 4);
  }
}
