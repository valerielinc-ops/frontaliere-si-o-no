// Colonna sonora: voce (con 0,3 s di silenzio iniziale) + effetti sonori agganciati
// agli eventi + musica opzionale con ducking, poi loudnorm a due passaggi.
// L'audio NON passa dal renderer (che alzerebbe il livello di ~3 dB): si renderizza
// il video muto e si fa il mux con ffmpeg; il livello si misura sull'MP4 finale.
import { copyFileSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ffmpeg, measureLoudness } from './media.mjs';
import { run } from './hf.mjs';
import { encodeWav, wavInfo, writeWav } from './wav.mjs';
import { CONFIG } from './config.mjs';

export const LEAD_SILENCE_SEC = 0.3;
export const SFX_SR = 44100;
export const SFX_BASE_GAIN = 0.2; // ≈ -14 dB rispetto al picco normalizzato dei campioni → ben sotto la voce
export const MUSIC_BELOW_VOICE_DB = 19;
const SFX_DIR = fileURLToPath(new URL('../assets/sfx/', import.meta.url));
const FF = process.env.FFMPEG_BIN || 'ffmpeg';

const CEDAR_LONG_TARGET_SEC = 87.5;
const MAX_CEDAR_LONG_TEMPO = 1.10;
const CEDAR_LONG_TEMPO_AFTER_TRIM = 1.097;
const CEDAR_PAUSE_THRESHOLD = 32768 * 10 ** (-46 / 20);
const CEDAR_PAUSE_MIN_SEC = 0.55;
const CEDAR_PAUSE_KEEP_SEC = 0.45;
const CEDAR_MAX_TRIM_SEC = 2.3;

function shortenCedarPauses(inPath, outPath, targetVoiceSec) {
  const { sr, data } = readMonoPcm(inPath);
  const samples = data.length / 2;
  const minimum = Math.ceil(CEDAR_PAUSE_MIN_SEC * sr);
  const keep = Math.ceil(CEDAR_PAUSE_KEEP_SEC * sr);
  const desired = Math.ceil(samples - targetVoiceSec * CEDAR_LONG_TEMPO_AFTER_TRIM * sr);
  const budget = Math.min(desired, Math.floor(CEDAR_MAX_TRIM_SEC * sr));
  let left = budget;
  let previousLoudSample = -1;
  let cursor = 0;
  const chunks = [];
  for (let end = 0; end < samples && left > 0; end++) {
    if (Math.abs(data.readInt16LE(end * 2)) <= CEDAR_PAUSE_THRESHOLD) continue;
    const start = previousLoudSample + 1;
    previousLoudSample = end;
    if (start === 0 || end - start < minimum) continue;
    const removed = Math.min(left, end - start - keep);
    const from = start + Math.floor((end - start - removed) / 2);
    chunks.push(data.subarray(cursor * 2, from * 2));
    cursor = from + removed;
    left -= removed;
  }
  // La pausa iniziale e quella finale non entrano nei tagli. Copia PCM senza ricampionare.
  const removed = budget - left;
  if (removed <= 0 || (samples - removed) / sr / targetVoiceSec > MAX_CEDAR_LONG_TEMPO) return null;
  chunks.push(data.subarray(cursor * 2));
  const header = encodeWav([], sr);
  const bytes = (samples - removed) * 2;
  header.writeUInt32LE(36 + bytes, 4);
  header.writeUInt32LE(bytes, 40);
  writeFileSync(outPath, Buffer.concat([header, ...chunks]));
  return samples / sr;
}

/** Adatta una sola presa long Cedar prima dell'allineamento, con intonazione preservata. */
export async function paceCedarLongVoice(voice, { profile, outPath, tailSec, transcode = ffmpeg }) {
  if (profile !== 'long' || voice.provider !== 'openai-realtime' || voice.voice !== 'cedar') return { voice, tempo: null };

  const spokenSec = voice.durationMs / 1000;
  const paddingSec = LEAD_SILENCE_SEC + tailSec;
  if (spokenSec + paddingSec <= CONFIG.longProfile.durationSec.max) return { voice, tempo: 1 };

  const targetVoiceSec = CEDAR_LONG_TARGET_SEC - paddingSec;
  const originalTempo = spokenSec / targetVoiceSec;
  let tempo = originalTempo;
  let source = voice.wavPath;
  const shortened = `${outPath}.silence-trimmed.wav`;
  const capError = () => new Error(`voce Cedar long: ${spokenSec.toFixed(2)} s richiedono ${originalTempo.toFixed(4)}×, oltre il cap ${MAX_CEDAR_LONG_TEMPO.toFixed(2)}×`);
  try {
    if (tempo > MAX_CEDAR_LONG_TEMPO) {
      if (spokenSec - CEDAR_MAX_TRIM_SEC > targetVoiceSec * MAX_CEDAR_LONG_TEMPO) throw capError();
      const originalSec = shortenCedarPauses(source, shortened, targetVoiceSec);
      if (originalSec === null) throw capError();
      source = shortened;
      const measured = wavInfo(source).durationSec;
      tempo = measured / targetVoiceSec;
      if (!(measured > 0) || tempo > MAX_CEDAR_LONG_TEMPO || originalSec - measured > CEDAR_MAX_TRIM_SEC + 1e-9) throw capError();
      console.log(`voce Cedar long: silenzio ridotto ${(originalSec - measured).toFixed(3)} s, durata ${measured.toFixed(3)} s`);
    }
    await transcode(['-y', '-i', source, '-af', `atempo=${tempo.toFixed(6)}`, '-c:a', 'pcm_s16le', outPath]);
  } finally {
    if (source === shortened) rmSync(shortened, { force: true });
  }
  const durationMs = Math.round(wavInfo(outPath).durationSec * 1000);
  if (!(durationMs > 0)) throw new Error('voce Cedar long: WAV accelerato senza durata valida');

  // I tempi del provider riguarderebbero la presa originale. Il builder rilegge il WAV con ASR.
  return { voice: { ...voice, wavPath: outPath, durationMs, words: undefined }, tempo };
}

/** Voce → WAV 48 kHz mono con `LEAD_SILENCE_SEC` di silenzio davanti e `tailSec` in coda. */
export async function padVoice(inWav, outWav, { tailSec = 1.4 } = {}) {
  await ffmpeg(['-y', '-i', inWav, '-af', `aresample=48000,aformat=channel_layouts=mono,adelay=${Math.round(LEAD_SILENCE_SEC * 1000)}:all=1,apad=pad_dur=${tailSec}`, '-c:a', 'pcm_s16le', outWav]);
}

function readMonoPcm(file) {
  const b = readFileSync(file);
  let off = 12; let fmt = null; let data = null;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4); const size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { sr: b.readUInt32LE(off + 12), ch: b.readUInt16LE(off + 10), bits: b.readUInt16LE(off + 22) };
    if (id === 'data') { data = b.subarray(off + 8, off + 8 + size); break; }
    off += 8 + size + (size % 2);
  }
  if (!fmt || !data || fmt.bits !== 16 || fmt.ch !== 1) throw new Error(`WAV non supportato (serve PCM16 mono): ${file}`);
  return { sr: fmt.sr, data };
}

export function readWavMono(file) {
  const { sr, data } = readMonoPcm(file);
  const out = new Float32Array(data.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = data.readInt16LE(i * 2) / 32768;
  return { sr, samples: out };
}

const sfxCache = new Map();
export function loadSfx(name, dir = SFX_DIR) {
  const key = `${dir}/${name}`;
  if (!sfxCache.has(key)) sfxCache.set(key, readWavMono(path.join(dir, `${name}.wav`)));
  return sfxCache.get(key);
}

/** Mescola gli effetti sonori in una traccia mono PCM16 a 44,1 kHz lunga `durationSec`. */
export function renderSfxTrack(events, durationSec, { dir = SFX_DIR, baseGain = SFX_BASE_GAIN } = {}) {
  const out = new Float32Array(Math.ceil(durationSec * SFX_SR));
  let placed = 0;
  for (const e of events) {
    const s = loadSfx(e.name, dir);
    const at = Math.round(e.t * SFX_SR);
    const g = baseGain * (e.gain ?? 1);
    if (at < 0 || at >= out.length) continue;
    for (let i = 0; i < s.samples.length && at + i < out.length; i++) out[at + i] += s.samples[i] * g;
    placed++;
  }
  // limitatore dolce: niente picchi oltre ±0,9 anche con effetti sovrapposti
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i] * 1.1) / Math.tanh(1.1) * 0.9;
  return { samples: out, placed };
}

/** Peso massimo del file finale (MP4 con audio) e margine di sicurezza sul calcolo. */
export const MAX_BYTES = CONFIG.checks.maxBytes;
const AUDIO_KBPS = 160;

/**
 * Ricodifica il video del renderer (qualità «standard», 20+ MB) in H.264 per stare sotto MAX_BYTES:
 * CRF con tetto di bitrate ricavato dalla durata, tune animation (grafica piatta a bordi netti).
 * Se il risultato sfora, abbassa il tetto e riprova (max 3 volte).
 */
export async function encodeVideo({ videoPath, outPath, durationSec, maxBytes = MAX_BYTES }) {
  const budgetKbps = Math.floor(((maxBytes * 0.93) * 8) / 1000 / durationSec - AUDIO_KBPS - 40);
  let cap = Math.min(5200, Math.max(700, budgetKbps));
  let bytes = 0;
  for (let attempt = 1; attempt <= 3; attempt++) {
    // il fotogramma 0 del renderer può uscire in uno stato non ancora «cercato» (corsa col caricamento della pagina):
    // lo sostituisce il fotogramma 1 (33 ms di scarto, nessun cambio di durata)
    await ffmpeg(['-y', '-i', videoPath, '-an', '-filter_complex', '[0:v]trim=start_frame=1,setpts=PTS-STARTPTS[rest];[0:v]trim=start_frame=1:end_frame=2,setpts=PTS-STARTPTS[first];[first][rest]concat=n=2:v=1:a=0,fps=30[v]', '-map', '[v]', '-c:v', 'libx264', '-preset', 'slow', '-tune', 'animation', '-crf', '19', '-maxrate', `${cap}k`, '-bufsize', `${cap * 2}k`, '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', '30', '-g', '60', '-movflags', '+faststart', outPath]);
    bytes = statSync(outPath).size;
    const audioBytes = (AUDIO_KBPS * 1000 / 8) * durationSec;
    if (bytes + audioBytes <= maxBytes * 0.97) break;
    cap = Math.floor(cap * 0.85);
  }
  return { bytes, maxrateKbps: cap };
}

async function loudnormMeasure(input, filterPre, target) {
  const af = `${filterPre ? `${filterPre},` : ''}loudnorm=I=${target.I}:TP=${target.TP}:LRA=11:print_format=json`;
  const r = await run(FF, ['-hide_banner', '-nostdin', ...input, '-af', af, '-f', 'null', '-'], { timeoutMs: 300000 });
  const a = r.stderr.lastIndexOf('{');
  const b = r.stderr.indexOf('}', a);
  if (a < 0 || b < 0) throw new Error(`loudnorm: nessun JSON di misura: ${r.stderr.slice(-300)}`);
  return JSON.parse(r.stderr.slice(a, b + 1));
}

function peakLimitedGain(gainDb, ceilingDb) {
  const limit = (10 ** (ceilingDb / 20)).toFixed(5);
  // Il sovracampionamento intercetta i picchi fra campioni. Il lookahead non sposta il parlato.
  return `volume=${gainDb.toFixed(3)}dB,aresample=192000,alimiter=limit=${limit}:attack=5:release=35:level=disabled:latency=1,aresample=48000`;
}

function loudnessPenalty(loudness, targetLufs) {
  if (!Number.isFinite(loudness.integratedLufs) || !Number.isFinite(loudness.truePeakDb)) return Infinity;
  return Math.max(0, Math.abs(loudness.integratedLufs - targetLufs) - CONFIG.checks.lufs.tolerance)
    + Math.max(0, loudness.truePeakDb - CONFIG.checks.truePeakMaxDb);
}

/**
 * Colonna sonora finale in AAC dentro l'MP4 (video ricodificato < 12 MB, faststart).
 * @param {{videoPath:string, voicePadded:string, sfxEvents:object[], durationSec:number, outPath:string, workDir:string, music?:string|null, targetLufs?:number}} o
 * @returns {Promise<{loudness:{integratedLufs:number,truePeakDb:number}, attempts:number, sfxPlaced:number, music:boolean}>}
 */
export async function muxAudio({ videoPath, voicePadded, sfxEvents, durationSec, outPath, workDir, music = null, targetLufs = CONFIG.checks.lufs.target, maxBytes = MAX_BYTES }) {
  const sfx = renderSfxTrack(sfxEvents, durationSec);
  const sfxWav = path.join(workDir, 'sfx-track.wav');
  writeWav(sfxWav, sfx.samples, SFX_SR);

  // misura la voce per posizionare la musica 19 dB sotto
  let musicGainDb = 0;
  const inputs = ['-i', voicePadded, '-i', sfxWav];
  if (music) {
    const vm = await measureLoudness(voicePadded);
    const mm = await measureLoudness(music);
    musicGainDb = vm.integratedLufs - MUSIC_BELOW_VOICE_DB - mm.integratedLufs;
    inputs.push('-stream_loop', '-1', '-i', music);
  }
  const graph = music
    ? `[0:a]aresample=48000,asplit=2[v][vs];[1:a]aresample=48000[s];[2:a]aresample=48000,volume=${musicGainDb.toFixed(2)}dB[m0];[m0][vs]sidechaincompress=threshold=0.02:ratio=8:attack=20:release=350[md];[v][s][md]amix=inputs=3:normalize=0:duration=first,acompressor=threshold=0.1:ratio=2.5:attack=5:release=120,alimiter=limit=0.4:attack=3:release=60:level=disabled,atrim=0:${durationSec},asetpts=PTS-STARTPTS[mix]`
    : '[0:a]aresample=48000[v];[1:a]aresample=48000[s];[v][s]amix=inputs=2:normalize=0:duration=first,acompressor=threshold=0.1:ratio=2.5:attack=5:release=120,alimiter=limit=0.4:attack=3:release=60:level=disabled,atrim=0:' + durationSec + ',asetpts=PTS-STARTPTS[mix]';
  const mixWav = path.join(workDir, 'mix.wav');
  await ffmpeg(['-y', ...inputs, '-filter_complex', graph, '-map', '[mix]', '-c:a', 'pcm_s16le', '-ar', '48000', mixWav]);

  // il video si ricodifica UNA volta (peso < 12 MB); poi le prove di loudness copiano il flusso già pronto
  const enc = await encodeVideo({ videoPath, outPath: path.join(workDir, 'video-enc.mp4'), durationSec, maxBytes });
  videoPath = path.join(workDir, 'video-enc.mp4');
  const target = { I: targetLufs, TP: -2 };
  const m = await loudnormMeasure(['-i', mixWav], '', target);
  const normal = `loudnorm=I=${target.I}:TP=${target.TP}:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
  let gainDb = targetLufs - Number(m.input_i);
  let ceilingDb = target.TP;
  let attempts = 0;
  let best = null;
  let bestPenalty = Infinity;
  const retryPath = path.join(workDir, 'loudness-retry.mp4');
  try {
    while (attempts < 3) {
      const retry = attempts > 0;
      if (retry && !Number.isFinite(gainDb)) break;
      const candidate = retry ? retryPath : outPath;
      const af = retry ? peakLimitedGain(gainDb, ceilingDb) : normal;
      attempts++;
      await ffmpeg(['-y', '-i', videoPath, '-i', mixWav, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-af', af, '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '1', '-movflags', '+faststart', '-shortest', candidate]);
      const loudness = await measureLoudness(candidate);
      const penalty = loudnessPenalty(loudness, targetLufs);
      if (!retry || penalty < bestPenalty) {
        if (retry) copyFileSync(candidate, outPath);
        best = loudness;
        bestPenalty = penalty;
      }
      if (penalty === 0) break;

      if (retry) {
        // L'AAC può rialzare i picchi. Correggi guadagno e ceiling separatamente.
        const delta = targetLufs - loudness.integratedLufs;
        gainDb += Math.max(-2, Math.min(2, delta));
        const peakExcess = loudness.truePeakDb - CONFIG.checks.truePeakMaxDb;
        if (peakExcess > 0) ceilingDb -= Math.min(2, peakExcess + 0.3);
      }
    }
  } finally {
    rmSync(retryPath, { force: true });
  }
  return { loudness: best, attempts, sfxPlaced: sfx.placed, music: Boolean(music), video: enc };
}

export { writeFileSync };
