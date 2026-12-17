// WAV minimale (PCM16/float32 mono) senza dipendenze + utilità sul segnale.
import { readFileSync, writeFileSync } from 'node:fs';

export function encodeWav16(samples, sampleRate) {
  const n = samples.length; const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return buf;
}
export const writeWav16 = (file, samples, sr) => writeFileSync(file, encodeWav16(samples, sr));

/** Legge WAV PCM16, PCM32 o float32 (mono o stereo → mono). */
export function readWav(file) {
  const b = readFileSync(file); let off = 12; let fmt = null;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4); const size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { tag: (b.readUInt16LE(off + 8) === 0xFFFE && size >= 26) ? b.readUInt16LE(off + 8 + 24) : b.readUInt16LE(off + 8), ch: b.readUInt16LE(off + 10), sr: b.readUInt32LE(off + 12), bits: b.readUInt16LE(off + 22) };
    if (id === 'data') {
      const bytes = fmt.bits / 8; const frames = Math.floor(Math.min(size, b.length - off - 8) / (bytes * fmt.ch)); const x = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let a = 0;
        for (let c = 0; c < fmt.ch; c++) { const p = off + 8 + (i * fmt.ch + c) * bytes; a += fmt.bits === 16 ? b.readInt16LE(p) / 32768 : fmt.bits === 24 && fmt.tag === 1 ? b.readIntLE(p, 3) / 8388608 : fmt.bits === 32 && fmt.tag === 3 ? b.readFloatLE(p) : fmt.bits === 32 && fmt.tag === 1 ? b.readInt32LE(p) / 2147483648 : NaN; }
        x[i] = a / fmt.ch;
      }
      return { samples: x, sampleRate: fmt.sr };
    }
    off += 8 + size + (size % 2);
  }
  throw new Error(`WAV non valido: ${file}`);
}

export const silence = (sec, sr) => new Float32Array(Math.round(sec * sr));
export function peak(x) { let m = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > m) m = a; } return m; }
export function concat(parts) { const out = new Float32Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; }

/** Toglie il silenzio ai bordi (soglia assoluta) lasciando `keepSec` per lato. */
export function trim(x, sr, thr = 0.003, keepSec = 0.03) {
  let a = 0; while (a < x.length && Math.abs(x[a]) <= thr) a++;
  if (a >= x.length) return x;
  let b = x.length - 1; while (b > a && Math.abs(x[b]) <= thr) b--;
  const k = Math.round(keepSec * sr); return x.slice(Math.max(0, a - k), Math.min(x.length, b + 1 + k));
}
/** Silenzi interni più lunghi di `minSec` (indizio di un buco/artefatto nella presa). */
export function longestInternalGap(x, sr, thr = 0.004) {
  let run = 0; let best = 0; const lead = Math.round(0.08 * sr);
  for (let i = lead; i < x.length - lead; i++) { if (Math.abs(x[i]) < thr) { run++; if (run > best) best = run; } else run = 0; }
  return best / sr;
}
export function rms(x) { let a = 0; for (let i = 0; i < x.length; i++) a += x[i] * x[i]; return Math.sqrt(a / Math.max(1, x.length)); }
