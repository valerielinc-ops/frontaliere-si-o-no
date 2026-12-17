#!/usr/bin/env node
// Genera gli effetti sonori ORIGINALI del kit, sintetizzati da codice (nessun
// campione di terzi, nessuna licenza da rispettare). Deterministico: stesso
// seme, stessi byte. Uscita: assets/sfx/<nome>.wav (PCM16 mono 44,1 kHz).
//   node scripts/social-video/tools/make-sfx.mjs
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { writeWav, rng } from '../lib/wav.mjs';

const SR = 44100;
const OUT = fileURLToPath(new URL('../assets/sfx/', import.meta.url));
const TAU = Math.PI * 2;

const buf = (sec) => new Float32Array(Math.round(sec * SR));
const env = (t, a, d) => (t < a ? t / a : Math.exp(-(t - a) / d));
function normalize(x, peak = 0.89) {
  let m = 0; for (const v of x) m = Math.max(m, Math.abs(v));
  if (m > 0) for (let i = 0; i < x.length; i++) x[i] = (x[i] / m) * peak;
  // dissolvenza finale di 8 ms: niente clic
  const f = Math.round(0.008 * SR);
  for (let i = 0; i < f && i < x.length; i++) x[x.length - 1 - i] *= i / f;
  return x;
}
function lowpass(x, k) { let y = 0; for (let i = 0; i < x.length; i++) { y += k * (x[i] - y); x[i] = y; } return x; }
function highpass(x, k) { let y = 0; for (let i = 0; i < x.length; i++) { y += k * (x[i] - y); x[i] -= y; } return x; }

const sounds = {
  // «pop» di un oggetto che compare: sinusoide con glissando verso l'alto
  pop() {
    const x = buf(0.16); let ph = 0;
    for (let i = 0; i < x.length; i++) { const t = i / SR; ph += TAU * (380 + 520 * Math.exp(-t * 38)) / SR; x[i] = Math.sin(ph) * env(t, 0.002, 0.045); }
    return x;
  },
  // fruscio d'aria che passa: rumore filtrato con apertura e chiusura
  whoosh() {
    const R = rng(11), x = buf(0.62), n = new Float32Array(x.length);
    for (let i = 0; i < n.length; i++) n[i] = R() * 2 - 1;
    lowpass(n, 0.12); const h = highpass(n.slice(), 0.02);
    for (let i = 0; i < x.length; i++) { const t = i / SR, u = t / 0.62; x[i] = h[i] * Math.sin(Math.PI * u) ** 2 * (0.6 + 0.8 * u); }
    return x;
  },
  // tic da orologio, per il conteggio
  tick() {
    const x = buf(0.06);
    for (let i = 0; i < x.length; i++) { const t = i / SR; x[i] = (Math.sin(TAU * 2100 * t) * 0.7 + Math.sin(TAU * 3300 * t) * 0.3) * env(t, 0.0008, 0.009); }
    return x;
  },
  // timbro che batte: colpo grave + schiocco
  stamp() {
    const R = rng(23), x = buf(0.34);
    for (let i = 0; i < x.length; i++) {
      const t = i / SR; const thump = Math.sin(TAU * (92 - 40 * Math.min(1, t * 9)) * t) * env(t, 0.001, 0.07);
      const click = (R() * 2 - 1) * env(t, 0.0005, 0.012);
      x[i] = thump * 1.0 + click * 0.45;
    }
    return x;
  },
  // campanello a due note («ding»), per il vincitore e il bottone Segui
  ding() {
    const x = buf(0.9);
    for (let i = 0; i < x.length; i++) {
      const t = i / SR, a = env(t, 0.002, 0.28), b = t > 0.11 ? env(t - 0.11, 0.002, 0.42) : 0;
      x[i] = (Math.sin(TAU * 1318.5 * t) + 0.35 * Math.sin(TAU * 2637 * t)) * a * 0.7 + (Math.sin(TAU * 1760 * t) + 0.3 * Math.sin(TAU * 3520 * t)) * b * 0.8;
    }
    return x;
  },
  // tonfo del pin che atterra
  thud() {
    const x = buf(0.22);
    for (let i = 0; i < x.length; i++) { const t = i / SR; x[i] = Math.sin(TAU * (140 - 70 * Math.min(1, t * 6)) * t) * env(t, 0.001, 0.05); }
    return x;
  },
  // scrittura a penna / evidenziatore: rumore a banda
  pen() {
    const R = rng(31), x = buf(0.28), n = new Float32Array(x.length);
    for (let i = 0; i < n.length; i++) n[i] = R() * 2 - 1;
    highpass(n, 0.3); lowpass(n, 0.5);
    for (let i = 0; i < x.length; i++) { const t = i / SR; x[i] = n[i] * Math.sin(Math.PI * Math.min(1, t / 0.28)) * (0.7 + 0.3 * Math.sin(TAU * 38 * t)); }
    return x;
  },
  // tocco sul telefono
  tap() {
    const x = buf(0.1);
    for (let i = 0; i < x.length; i++) { const t = i / SR; x[i] = Math.sin(TAU * 680 * t) * env(t, 0.001, 0.02) + Math.sin(TAU * 1020 * t) * env(t, 0.001, 0.012) * 0.5; }
    return x;
  },
  // coriandoli: raffica di microclic
  confetti() {
    const R = rng(47), x = buf(0.7);
    for (let k = 0; k < 46; k++) {
      const at = Math.floor(R() * 0.42 * SR), f = 1800 + R() * 3600, a = 0.25 + R() * 0.5;
      for (let i = 0; i < 0.02 * SR && at + i < x.length; i++) { const t = i / SR; x[at + i] += Math.sin(TAU * f * t) * env(t, 0.0004, 0.004) * a; }
    }
    return lowpass(x, 0.9);
  },
  // sferragliare del treno che passa: rumore con battito ritmico
  rumble() {
    const R = rng(59), x = buf(1.4), n = new Float32Array(x.length);
    for (let i = 0; i < n.length; i++) n[i] = R() * 2 - 1;
    lowpass(n, 0.04);
    for (let i = 0; i < x.length; i++) { const t = i / SR, u = t / 1.4; x[i] = n[i] * Math.sin(Math.PI * u) ** 1.5 * (0.55 + 0.45 * Math.max(0, Math.sin(TAU * 9 * t))); }
    return x;
  },
  // fischio/sirena della tendina TILO: due note, poi sferragliare
  train() {
    const R = rng(71), x = buf(1.3), n = new Float32Array(x.length);
    for (let i = 0; i < n.length; i++) n[i] = R() * 2 - 1;
    lowpass(n, 0.05);
    for (let i = 0; i < x.length; i++) {
      const t = i / SR, u = t / 1.3;
      const horn = (t < 0.16 ? Math.sin(TAU * 523 * t) : 0) * 0.5 + (t >= 0.2 && t < 0.52 ? Math.sin(TAU * 659 * t) : 0) * 0.5;
      const body = n[i] * Math.sin(Math.PI * u) * (0.5 + 0.5 * Math.max(0, Math.sin(TAU * 11 * t))) * 1.4;
      x[i] = horn * 0.5 * Math.min(1, t / 0.01) + body;
    }
    return x;
  },
};

mkdirSync(OUT, { recursive: true });
for (const [name, fn] of Object.entries(sounds)) {
  writeWav(`${OUT}${name}.wav`, normalize(fn()), SR);
  console.log(`assets/sfx/${name}.wav`);
}
