// Runs on its own thread: NVIDIA Nemotron streaming speech-to-text, so words appear
// while you are still talking (live captions + starting tasks before you finish).
import { parentPort, workerData } from "node:worker_threads";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sherpa = require("sherpa-onnx-node");
const m = workerData.model;
const rec = new sherpa.OnlineRecognizer({
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: { transducer: { encoder: m.encoder, decoder: m.decoder, joiner: m.joiner }, tokens: m.tokens, numThreads: workerData.threads ?? 2, provider: "cpu", debug: false },
  decodingMethod: "greedy_search",
});
let stream = null, id = 0, last = "";

parentPort.on("message", (msg) => {
  if (msg.type === "begin") {
    stream = rec.createStream();
    try { stream.setOption("language", "en"); } catch {}
    id = msg.id; last = "";
    if (msg.samples?.length) push(msg.samples);
  } else if (msg.type === "audio" && stream && msg.id === id) {
    push(msg.samples);
  } else if (msg.type === "end" && msg.id === id) {
    // Sentence over: let the model hear a little silence so it commits the last word, then give the final text.
    let text = "";
    if (stream) {
      stream.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(9600) }); // 0.6 s
      stream.inputFinished();
      while (rec.isReady(stream)) rec.decode(stream);
      text = String(rec.getResult(stream).text ?? "").trim();
    }
    stream = null;
    parentPort.postMessage({ type: "final", id: msg.id, text });
  }
});

function push(samples) {
  stream.acceptWaveform({ sampleRate: 16000, samples });
  let n = 0;
  while (rec.isReady(stream)) { rec.decode(stream); n++; }
  if (!n) return;
  const text = String(rec.getResult(stream).text ?? "").trim();
  if (text && text !== last) { last = text; parentPort.postMessage({ type: "partial", id, text }); }
}
parentPort.postMessage({ type: "ready" });
