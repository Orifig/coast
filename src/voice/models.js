// Downloads the local voice models once (about 1.75 GB) into the app's data folder.

import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

// Speech-to-text on the PC: NVIDIA Parakeet TDT 0.6B v3 (int8). In our test it got 12/12 spoken
// commands right (Moonshine base, the old one, got 10/12; Parakeet is ~0.2 s slower).
const HF_PARAKEET = "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/main";

// With cloud hearing only these are needed to start listening (speech detector + sound detector, ~13 MB);
// the rest (Parakeet backup, local backup model) downloads quietly in the background.
export const ESSENTIAL = /^(silero_vad\.onnx|sound\/)/;

export const MODEL_FILES = [
  { file: "silero_vad.onnx", url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx", mb: 1 },
  { file: "parakeet/encoder.int8.onnx", url: `${HF_PARAKEET}/encoder.int8.onnx`, mb: 653 },
  { file: "parakeet/decoder.int8.onnx", url: `${HF_PARAKEET}/decoder.int8.onnx`, mb: 12 },
  { file: "parakeet/joiner.int8.onnx", url: `${HF_PARAKEET}/joiner.int8.onnx`, mb: 7 },
  { file: "parakeet/tokens.txt", url: `${HF_PARAKEET}/tokens.txt`, mb: 1 },
  // Live words while you talk: NVIDIA Nemotron Speech Streaming EN 0.6B (official, ENGLISH ONLY, so background music
  // can't flip it into Czech/Portuguese like multilingual Parakeet v3). Our own fine-tune (voice-v1) is gone.
  { file: "nemotron-en/encoder.int8.onnx", archive: "sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25", url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25.tar.bz2", mb: 480 },
  { file: "sound/model.int8.onnx", url: "https://huggingface.co/k2-fsa/sherpa-onnx-ced-mini-audio-tagging-2024-04-19/resolve/main/model.int8.onnx", mb: 11 },
  { file: "sound/labels.csv", url: "https://huggingface.co/k2-fsa/sherpa-onnx-ced-mini-audio-tagging-2024-04-19/resolve/main/class_labels_indices.csv", mb: 1 },
  { file: "gate.gguf", url: "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf", mb: 1066 },
];

// NVIDIA's original streaming model (public), for copies that can't download ours.
export const LIVE_FALLBACK = { file: "nemotron/encoder.int8.onnx", archive: "sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-320ms-int8-2026-06-11", url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-320ms-int8-2026-06-11.tar.bz2", mb: 475, live: true };

// The user's own speech model: Parakeet fine-tuned on their "Record my voice" recordings (2.1% vs 5.4% wrong words on
// their held-out sentences). Downloaded from our private storage with the app's Vercel key; used when present.
export const PERSONAL_MODEL = "pk-ori-v1";
export const PERSONAL_FILES = ["tokens.txt", "joiner.int8.onnx", "decoder.int8.onnx", "encoder.int8.onnx"];
export const personalDir = (dir) => path.join(dir, "personal", PERSONAL_MODEL);
export const hasPersonal = (dir) => PERSONAL_FILES.every((f) => { try { return fs.statSync(path.join(personalDir(dir), f)).size > 0; } catch { return false; } });

export function modelPaths(dir, { personal = true } = {}) {
  const pk = personal && hasPersonal(dir) ? personalDir(dir) : path.join(dir, "parakeet");
  return {
    vad: path.join(dir, "silero_vad.onnx"),
    parakeet: {
      encoder: path.join(pk, "encoder.int8.onnx"),
      decoder: path.join(pk, "decoder.int8.onnx"),
      joiner: path.join(pk, "joiner.int8.onnx"),
    },
    tokens: path.join(pk, "tokens.txt"),
    personal: pk !== path.join(dir, "parakeet"),
    nemotron: (() => {
      const d = "nemotron-en";
      return { encoder: path.join(dir, d, "encoder.int8.onnx"), decoder: path.join(dir, d, "decoder.int8.onnx"), joiner: path.join(dir, d, "joiner.int8.onnx"), tokens: path.join(dir, d, "tokens.txt") };
    })(),
    gate: path.join(dir, "gate.gguf"),
    sound: { model: path.join(dir, "sound/model.int8.onnx"), labels: path.join(dir, "sound/labels.csv") },
  };
}

const has = (dir, f) => { try { return fs.statSync(path.join(dir, f)).size > 0; } catch { return false; } };

export function missingModels(dir, { token, live = false, essentialOnly = false } = {}) {
  return MODEL_FILES.filter((m) => {
    if (essentialOnly && !ESSENTIAL.test(m.file)) return false;
    if (!live && m.file.startsWith("nemotron-en/")) return false; // live words off: don't download the live model
    if (m.live) return !has(dir, m.file) && !(has(dir, LIVE_FALLBACK.file) && !token);
    try { return fs.statSync(path.join(dir, m.file)).size === 0; } catch { return true; }
  });
}

/** Download whatever is missing. onProgress(fraction 0..1, label) */
async function resolveUrl(m, token) {
  if (!m.github) return { url: m.url, headers: {} };
  if (!token) return null;
  const h = { Authorization: `Bearer ${token}`, "User-Agent": "claude-agent", Accept: "application/vnd.github+json" };
  const rel = await fetch(`https://api.github.com/repos/${m.github.repo}/releases/tags/${m.github.tag}`, { headers: h, signal: AbortSignal.timeout(15000) });
  if (!rel.ok) return null;
  const asset = (await rel.json()).assets?.find((a) => a.name === m.github.name);
  if (!asset) return null;
  return { url: `https://api.github.com/repos/${m.github.repo}/releases/assets/${asset.id}`, headers: { Authorization: `Bearer ${token}`, "User-Agent": "claude-agent", Accept: "application/octet-stream" } };
}

export async function ensureModels(dir, onProgress = () => {}, { token, live = false, essentialOnly = false } = {}) {
  let todo = missingModels(dir, { token, live, essentialOnly });
  // Our own voice model needs the update key; without it (or if GitHub says no) use NVIDIA's original.
  const resolved = new Map();
  for (const m of todo) {
    let r = await resolveUrl(m, token).catch(() => null);
    if (!r && m.github) {
      if (has(dir, LIVE_FALLBACK.file)) { todo = todo.filter((x) => x !== m); continue; }
      todo = todo.map((x) => (x === m ? LIVE_FALLBACK : x));
      r = { url: LIVE_FALLBACK.url, headers: {} };
      resolved.set(LIVE_FALLBACK, r);
      continue;
    }
    resolved.set(m, r);
  }
  if (todo.length === 0) return;
  const totalMb = todo.reduce((a, m) => a + m.mb, 0);
  let doneBytes = 0;
  for (const m of todo) {
    const dest = m.archive ? path.join(dir, m.archive + ".tar.bz2") : path.join(dir, m.file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const part = dest + ".part";
    const { url, headers } = resolved.get(m) ?? { url: m.url, headers: {} };
    const res = await fetch(url, { redirect: "follow", headers });
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${m.file}`);
    let fileBytes = 0;
    const counter = new TransformStream({
      transform(chunk, ctrl) {
        fileBytes += chunk.byteLength;
        onProgress(Math.min(1, (doneBytes + fileBytes) / (totalMb * 1e6)), m.file);
        ctrl.enqueue(chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body.pipeThrough(counter)), fs.createWriteStream(part));
    fs.renameSync(part, dest);
    if (m.archive) await unpack(dir, dest, m.archive, path.dirname(path.join(dir, m.file)));
    doneBytes += fileBytes;
  }
  onProgress(1, "done");
}

async function unpack(dir, archive, inner, target) {
  await promisify(execFile)(process.platform === "win32" ? tarExe() : "tar", ["-xjf", archive, "-C", dir], { windowsHide: true, timeout: 600000 });
  fs.rmSync(target, { recursive: true, force: true });
  fs.renameSync(path.join(dir, inner), target);
  fs.rmSync(path.join(target, "test_wavs"), { recursive: true, force: true });
  fs.rmSync(archive, { force: true });
}
function tarExe() {
  const sys = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  return fs.existsSync(sys) ? sys : "tar";
}

/** Old models that are no longer used: free the space. */
export function removeOldModels(dir, { live = false } = {}) {
  const olds = ["moonshine", "voice-v1", "nemotron"]; // 2026-12-27: our trained live model + the multilingual Nemotron 3.5 -> NVIDIA's English-only one
  if (!live) olds.push("nemotron-en"); // live words off: no live model at all
  else if (!has(dir, "nemotron-en/encoder.int8.onnx")) olds.length = 1; // keep the old live model until the new one is in
  try { fs.rmSync(path.join(dir, "personal"), { recursive: true, force: true }); } catch {} // the personal model (~900 MB) that misheard everything
  for (const old of olds) {
    try { fs.rmSync(path.join(dir, old), { recursive: true, force: true }); } catch {}
  }
}


/** Download the personal model (about 890 MB) in the background. getLinks() -> { files: { name: url } }. */
export async function downloadPersonal(dir, getLinks, log = () => {}) {
  if (hasPersonal(dir)) return true;
  const d = personalDir(dir);
  fs.mkdirSync(d, { recursive: true });
  const { files } = await getLinks();
  for (const f of PERSONAL_FILES) {
    const out = path.join(d, f);
    if (fs.existsSync(out)) continue;
    const res = await fetch(files[f], { signal: AbortSignal.timeout(30 * 60 * 1000) });
    if (!res.ok) throw new Error(`${f}: ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(out + ".part"));
    fs.renameSync(out + ".part", out);
    log(`personal voice model: ${f} downloaded`);
  }
  return hasPersonal(dir);
}
