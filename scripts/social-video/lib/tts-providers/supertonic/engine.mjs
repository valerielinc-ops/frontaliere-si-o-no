// Porta di `supertonic` (Python, licenza MIT, © 2026 Supertone Inc.): la nota di copyright va conservata.
// Permission is hereby granted, free of charge, to any person obtaining a copy of the original software and associated
// documentation files, to deal in it without restriction, subject to the MIT License conditions (copyright notice and
// this permission notice included in all copies or substantial portions). THE SOFTWARE IS PROVIDED «AS IS», WITHOUT WARRANTY.
// Motore Supertonic 3 in Node puro (onnxruntime-node). Porta fedele di supertonic==1.3.1 (core.py): stesso testo → stessi id,
// stesso rumore (RandomState di NumPy) → stesse forme d'onda a meno degli arrotondamenti float di ORT.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NumpyRandomState } from './rng.mjs';

const EMOJI = /[\u{1f600}-\u{1f64f}\u{1f300}-\u{1f5ff}\u{1f680}-\u{1f6ff}\u{1f700}-\u{1f77f}\u{1f780}-\u{1f7ff}\u{1f800}-\u{1f8ff}\u{1f900}-\u{1f9ff}\u{1fa00}-\u{1fa6f}\u{1fa70}-\u{1faff}\u{2600}-\u{26ff}\u{2700}-\u{27bf}\u{1f1e6}-\u{1f1ff}]+/gu;
const SYMBOLS = { '\u2013': '-', '\u2011': '-', '\u2014': '-', '\u00af': ' ', _: ' ', '\u201c': '"', '\u201d': '"', '\u2018': "'", '\u2019': "'", '\u00b4': "'", '`': "'", '[': ' ', ']': ' ', '|': ' ', '/': ' ', '#': ' ', '→': ' ', '←': ' ' };
const SPECIAL = /[♥☆♡©\\]/gu;
const SPACING = [[/ ,/g, ','], [/ \./g, '.'], [/ !/g, '!'], [/ \?/g, '?'], [/ ;/g, ';'], [/ :/g, ':'], [/ '/g, "'"]];
const DUP_QUOTES = /(["'`])\1+/gu;
const ENDING = /[.!?;:,'")\]}…。」』】〉》›»]$/u;
export const LANGS_NOTE = 'solo `it` è usato dal kit; il motore accetta qualunque codice del modello';

export function preprocess(text, lang = 'it') {
  let t = text.normalize('NFKD').replace(EMOJI, '');
  for (const [k, v] of Object.entries(SYMBOLS)) t = t.split(k).join(v);
  t = t.replace(SPECIAL, '');
  t = t.split('@').join(' at ').split('e.g.,').join('for example, ').split('i.e.,').join('that is, ');
  for (const [re, rep] of SPACING) t = t.replace(re, rep);
  t = t.replace(DUP_QUOTES, '$1').replace(/\s+/gu, ' ').trim();
  if (!ENDING.test(t)) t += '.';
  return `<${lang}>${t}</${lang}>`;
}

export class SupertonicEngine {
  /** @param {{ ort: any, modelDir: string, threads?: number }} o */
  static async create({ ort, modelDir, threads = 4 }) {
    const dir = path.resolve(modelDir);
    const cfg = JSON.parse(readFileSync(path.join(dir, 'onnx/tts.json'), 'utf8'));
    const indexer = JSON.parse(readFileSync(path.join(dir, 'onnx/unicode_indexer.json'), 'utf8'));
    const opts = { intraOpNumThreads: threads, interOpNumThreads: 1, graphOptimizationLevel: 'all', executionProviders: ['cpu'], logSeverityLevel: 3 };
    const load = (n) => ort.InferenceSession.create(path.join(dir, 'onnx', n), opts);
    const [dp, te, ve, vo] = await Promise.all([load('duration_predictor.onnx'), load('text_encoder.onnx'), load('vector_estimator.onnx'), load('vocoder.onnx')]);
    return new SupertonicEngine(ort, dir, cfg, indexer, { dp, te, ve, vo });
  }
  constructor(ort, dir, cfg, indexer, s) {
    this.ort = ort; this.dir = dir; this.cfg = cfg; this.indexer = indexer; this.s = s;
    this.sampleRate = cfg.ae.sample_rate; this.baseChunk = cfg.ae.base_chunk_size;
    this.compress = cfg.ttl.chunk_compress_factor; this.ldim = cfg.ttl.latent_dim;
    this.styles = new Map();
  }
  /** Stile (ttl, dp) da JSON dei preset. Mix: [{voice, weight}] → combinazione lineare. */
  loadStyle(voice) {
    if (!this.styles.has(voice)) {
      const j = JSON.parse(readFileSync(path.join(this.dir, 'voice_styles', `${voice}.json`), 'utf8'));
      this.styles.set(voice, { ttl: Float32Array.from(j.style_ttl.data.flat(Infinity)), ttlDims: j.style_ttl.dims, dp: Float32Array.from(j.style_dp.data.flat(Infinity)), dpDims: j.style_dp.dims });
    }
    return this.styles.get(voice);
  }
  mixStyle(parts) {
    const total = parts.reduce((a, p) => a + p.weight, 0);
    if (!(total > 0)) throw new Error('mix di stile: pesi non validi');
    const first = this.loadStyle(parts[0].voice);
    const ttl = new Float32Array(first.ttl.length); const dp = new Float32Array(first.dp.length);
    for (const p of parts) {
      const st = this.loadStyle(p.voice); const w = p.weight / total;
      for (let i = 0; i < ttl.length; i++) ttl[i] += w * st.ttl[i];
      for (let i = 0; i < dp.length; i++) dp[i] += w * st.dp[i];
    }
    return { ttl, ttlDims: first.ttlDims, dp, dpDims: first.dpDims };
  }
  encode(text, lang = 'it') {
    const pre = preprocess(text, lang);
    const cps = Array.from(pre);
    const ids = new BigInt64Array(cps.length);
    cps.forEach((ch, i) => {
      const idx = this.indexer[ch.codePointAt(0)];
      if (idx === undefined || idx === -1) throw new Error(`carattere non supportato dal modello: «${ch}» (U+${ch.codePointAt(0).toString(16)}) in «${text}»`);
      ids[i] = BigInt(idx);
    });
    return { ids, len: cps.length };
  }
  _inputs(text, style, lang) {
    const { ort } = this; const { ids, len } = this.encode(text, lang);
    return {
      len,
      text_ids: new ort.Tensor('int64', ids, [1, len]),
      text_mask: new ort.Tensor('float32', new Float32Array(len).fill(1), [1, 1, len]),
      style_dp: new ort.Tensor('float32', style.dp, style.dpDims),
      style_ttl: new ort.Tensor('float32', style.ttl, style.ttlDims),
    };
  }
  /** Durata prevista (s) a velocità 1: il predittore è deterministico e costa pochissimo. */
  async predictDuration(text, style, lang = 'it') {
    const inp = this._inputs(text, style, lang);
    const out = await this.s.dp.run({ text_ids: inp.text_ids, style_dp: inp.style_dp, text_mask: inp.text_mask });
    return out[this.s.dp.outputNames[0]].data[0];
  }
  /**
   * Una frase → Float32Array mono a `sampleRate`. Deterministica a parità di (testo, stile, speed, steps, seed, noise).
   */
  async synthesize(text, style, { speed = 1.2, steps = 8, seed = 0, noise = 1, lang = 'it' } = {}) {
    const { ort } = this;
    if (!(speed >= 0.7 && speed <= 2)) throw new Error(`speed fuori da 0,7–2,0: ${speed}`);
    if (!(steps >= 1 && steps <= 100)) throw new Error(`steps fuori da 1–100: ${steps}`);
    const inp = this._inputs(text, style, lang);
    const dpOut = await this.s.dp.run({ text_ids: inp.text_ids, style_dp: inp.style_dp, text_mask: inp.text_mask });
    const dur = Math.fround(dpOut[this.s.dp.outputNames[0]].data[0] / Math.fround(speed)); // float32 come in NumPy
    const te = await this.s.te.run({ text_ids: inp.text_ids, style_ttl: inp.style_ttl, text_mask: inp.text_mask });
    const textEmb = te[this.s.te.outputNames[0]];
    const chunk = this.baseChunk * this.compress; const ld = this.ldim * this.compress;
    const wavLenMax = Math.fround(dur * this.sampleRate);
    const latentLen = Math.trunc(Math.fround(Math.fround(wavLenMax + chunk - 1) / chunk));
    const wavLen = Math.trunc(dur * this.sampleRate);
    const maskLen = Math.trunc((wavLen + chunk - 1) / chunk);
    const rs = new NumpyRandomState(seed);
    const n = ld * latentLen; const xt0 = new Float32Array(n);
    for (let i = 0; i < n; i++) xt0[i] = Math.fround(rs.randn()); // randn float64 → float32
    const mask = new Float32Array(latentLen); for (let i = 0; i < Math.min(maskLen, latentLen); i++) mask[i] = 1;
    const nz = Math.fround(noise);
    for (let c = 0; c < ld; c++) for (let t = 0; t < latentLen; t++) xt0[c * latentLen + t] = Math.fround(Math.fround(xt0[c * latentLen + t] * nz) * mask[t]);
    const latentMask = new ort.Tensor('float32', mask, [1, 1, latentLen]);
    const total = new ort.Tensor('float32', Float32Array.of(steps), [1]);
    let xt = new ort.Tensor('float32', xt0, [1, ld, latentLen]);
    for (let i = 0; i < steps; i++) {
      const o = await this.s.ve.run({ noisy_latent: xt, text_emb: textEmb, style_ttl: inp.style_ttl, text_mask: inp.text_mask, latent_mask: latentMask, current_step: new ort.Tensor('float32', Float32Array.of(i), [1]), total_step: total });
      xt = o[this.s.ve.outputNames[0]];
    }
    const wo = await this.s.vo.run({ latent: xt });
    return Float32Array.from(wo[this.s.vo.outputNames[0]].data);
  }
}
