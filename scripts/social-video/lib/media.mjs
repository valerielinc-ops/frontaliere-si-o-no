// ffmpeg/ffprobe: sonde e misure usate dai controlli (nessuna dipendenza npm).
import { open } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { run } from './hf.mjs';

const FF = process.env.FFMPEG_BIN || 'ffmpeg';
const FP = process.env.FFPROBE_BIN || 'ffprobe';

export async function ffmpeg(args, opts = {}) {
  const r = await run(FF, ['-hide_banner', '-nostdin', ...args], { timeoutMs: 600000, ...opts });
  if (r.code !== 0) throw new Error(`ffmpeg ${args.slice(0, 6).join(' ')}… → exit ${r.code}\n${r.stderr.slice(-1200)}`);
  return r;
}

export async function probe(file) {
  const r = await run(FP, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { timeoutMs: 60000 });
  if (r.code !== 0) throw new Error(`ffprobe ${file}: ${r.stderr.slice(-400)}`);
  const j = JSON.parse(r.stdout);
  const v = j.streams.find((s) => s.codec_type === 'video');
  const a = j.streams.find((s) => s.codec_type === 'audio');
  const [n, d] = (v?.avg_frame_rate ?? '0/1').split('/').map(Number);
  return {
    durationSec: Number(j.format.duration),
    bytes: Number(j.format.size),
    video: v && { codec: v.codec_name, width: v.width, height: v.height, fps: d ? n / d : 0, pixFmt: v.pix_fmt, frames: Number(v.nb_frames) || undefined },
    audio: a && { codec: a.codec_name, sampleRate: Number(a.sample_rate), channels: a.channels },
  };
}

/** true se l'atomo `moov` precede `mdat` (faststart). Legge solo l'intestazione degli atomi di primo livello. */
export async function isFaststart(file) {
  const fh = await open(file, 'r');
  try {
    const { size } = await fh.stat();
    let pos = 0; let moov = -1; let mdat = -1;
    const head = Buffer.alloc(16);
    while (pos + 8 <= size && (moov < 0 || mdat < 0)) {
      await fh.read(head, 0, 16, pos);
      let len = head.readUInt32BE(0);
      const type = head.toString('ascii', 4, 8);
      if (len === 1) len = Number(head.readBigUInt64BE(8));
      if (type === 'moov') moov = pos; if (type === 'mdat') mdat = pos;
      if (len < 8) break;
      pos += len;
    }
    return moov >= 0 && mdat >= 0 && moov < mdat;
  } finally { await fh.close(); }
}

/** Loudness integrata (LUFS) e true peak (dBTP) misurati con ebur128 sul file così com'è. */
export async function measureLoudness(file) {
  const r = await run(FF, ['-hide_banner', '-nostdin', '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { timeoutMs: 300000 });
  const tail = r.stderr.slice(r.stderr.lastIndexOf('Summary:'));
  const I = /I:\s+(-?[\d.]+|-inf)\s+LUFS/u.exec(tail);
  const TP = /Peak:\s+(-?[\d.]+|-inf)\s+dBFS/u.exec(tail);
  if (!I || !TP) throw new Error(`misura loudness non riuscita: ${tail.slice(-300)}`);
  return { integratedLufs: Number(I[1]), truePeakDb: Number(TP[1]) };
}

/** Pause (silencedetect): [{start,end}] in secondi. */
export async function detectSilences(file, { noiseDb = -38, minSec = 0.12 } = {}) {
  const r = await run(FF, ['-hide_banner', '-nostdin', '-i', file, '-af', `silencedetect=noise=${noiseDb}dB:d=${minSec}`, '-f', 'null', '-'], { timeoutMs: 120000 });
  const out = []; let cur = null;
  for (const line of r.stderr.split('\n')) {
    const s = /silence_start:\s*(-?[\d.]+)/u.exec(line); if (s) cur = Math.max(0, Number(s[1]));
    const e = /silence_end:\s*(-?[\d.]+)/u.exec(line); if (e && cur !== null) { out.push({ start: cur, end: Number(e[1]) }); cur = null; }
  }
  if (cur !== null) out.push({ start: cur, end: Infinity });
  return out;
}

/**
 * Decodifica il video in fotogrammi grigi a bassa risoluzione (raw 8 bit) per le
 * misure pixel. `crop` = {x,y,w,h} in pixel del video; `scale` = {w,h} in uscita.
 */
export function grayFrames(video, { fps, crop, scale }) {
  return new Promise((resolve, reject) => {
    const vf = [];
    if (fps) vf.push(`fps=${fps}`);
    if (crop) vf.push(`crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}`);
    vf.push(`scale=${scale.w}:${scale.h}:flags=area`, 'format=gray');
    const child = spawn(FF, ['-hide_banner', '-nostdin', '-v', 'error', '-i', video, '-an', '-vf', vf.join(','), '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = []; let err = '';
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg grayFrames: ${err.slice(-400)}`));
      const buf = Buffer.concat(chunks); const size = scale.w * scale.h;
      resolve({ data: buf, frameSize: size, frames: Math.floor(buf.length / size), w: scale.w, h: scale.h });
    });
  });
}

export async function extractFrame(video, t, out, { jpegQuality = 2 } = {}) {
  await ffmpeg(['-y', '-ss', String(t), '-i', video, '-frames:v', '1', '-q:v', String(jpegQuality), '-pix_fmt', 'yuvj420p', out]);
}
