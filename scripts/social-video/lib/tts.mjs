// Sintesi vocale del copione: UN punto d'ingresso, provider intercambiabili.
//
//   synthesizeExplainerVoice(segments, { voiceId, outDir, provider?, language?, env? })
//     → { wavPath, durationMs, words?: [{text,start,end}], provider, voice }
//
// `segments` = una voce per scena: [{ index, text }] (anche semplici stringhe).
// Il provider è scelto da SOCIAL_EXPLAINER_VOICE_PROVIDER (interruttore Remote Config); se manca vale
// `voice.provider` di config/explainer.json (oggi `supertonic`; `fixture` solo per test e anteprime).
// Un provider può restituire anche `speech[]` ({index, shown, tokens:[{spoken, shownIndex}]}): il testo
// PARLATO differisce da quello mostrato (numeri in lettere) e la mappa riporta i tempi sui sottotitoli.
//
// COME SI AGGANCIA UN PROVIDER (quello di produzione è `supertonic`, vedi il README del kit):
//   1. crea `lib/tts-providers/<nome>.mjs` con `export default async function
//      synthesize(segments, { voiceId, outDir, env, signal })`;
//   2. restituisce lo stesso oggetto di cui sopra: `wavPath` = WAV su disco
//      (qualsiasi frequenza/canali: la pipeline lo porta a 48 kHz mono),
//      `words` SOLO se il servizio dà i tempi per parola (secondi dall'inizio
//      del WAV; altrimenti il kit trascrive con Parakeet);
//   3. SOCIAL_EXPLAINER_VOICE_PROVIDER=<nome>. Nessun altro file cambia.
// Credenziali: dall'`env` passato (mai scritte su disco né nei log).
// Il provider `fixture` NON è una voce: è un segnale sintetico per test e anteprime.
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rng, seedFrom, wavInfo, writeWav } from './wav.mjs';
import { CONFIG } from './config.mjs';

export const DEFAULT_PROVIDER = CONFIG.voice.provider;
const PROVIDER_NAME = /^[a-z][a-z0-9-]{1,30}$/u;
const PROVIDERS_DIR = fileURLToPath(new URL('./tts-providers/', import.meta.url));

export function normalizeSegments(segments) {
  return segments.map((s, i) => (typeof s === 'string' ? { index: i, text: s } : { index: s.index ?? i, text: String(s.text), ...(s.type ? { type: String(s.type) } : {}) }));
}

/** Provider di prova: burst armonici a ritmo di parlato, tempi per parola esatti. */
export async function fixtureProvider(segments, { outDir, voiceId = 'fixture' }) {
  const SR = 24000;
  const rand = rng(seedFrom(segments.map((s) => s.text).join('|')));
  const chunks = [];
  const words = [];
  let t = 0;
  const pushSilence = (sec) => { chunks.push(new Float32Array(Math.round(sec * SR))); t += sec; };
  for (const seg of segments) {
    for (const w of seg.text.split(/\s+/u).filter(Boolean)) {
      const len = [...w.replace(/[^\p{L}\p{N}]/gu, '')].length || 1;
      const dur = Math.min(0.8, 0.1 + 0.034 * len);
      const n = Math.round(dur * SR);
      const f0 = 110 + rand() * 70;
      const buf = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = i / SR;
        const env = Math.min(1, x / 0.015) * Math.min(1, (dur - x) / 0.04) * (0.65 + 0.35 * Math.sin(2 * Math.PI * 4.2 * x));
        buf[i] = 0.22 * env * (Math.sin(2 * Math.PI * f0 * x) + 0.5 * Math.sin(2 * Math.PI * 2 * f0 * x) + 0.25 * Math.sin(2 * Math.PI * 3 * f0 * x)) / 1.75;
      }
      chunks.push(buf);
      words.push({ text: w, start: round3(t), end: round3(t + dur) });
      t += dur;
      pushSilence(/[,;]$/u.test(w) ? 0.14 : /[.?!:]$/u.test(w) ? 0.24 : 0.055);
    }
    pushSilence(0.3);
  }
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  mkdirSync(outDir, { recursive: true });
  const wavPath = path.join(outDir, 'voice-fixture.wav');
  writeWav(wavPath, all, SR);
  return { wavPath, durationMs: Math.round((all.length / SR) * 1000), words, provider: 'fixture', voice: voiceId };
}

async function loadProvider(name) {
  if (name === 'fixture') return fixtureProvider;
  if (!PROVIDER_NAME.test(name)) throw new Error(`SOCIAL_EXPLAINER_VOICE_PROVIDER non valido: «${name}»`);
  const file = path.join(PROVIDERS_DIR, `${name}.mjs`);
  if (!existsSync(file)) throw new Error(`provider voce «${name}» non installato (manca lib/tts-providers/${name}.mjs)`);
  const mod = await import(pathToFileURL(file).href);
  if (typeof mod.default !== 'function') throw new Error(`lib/tts-providers/${name}.mjs deve esportare una funzione di default`);
  return mod.default;
}

export async function synthesizeExplainerVoice(segments, { voiceId, outDir, provider, language, env = process.env } = {}) {
  if (!outDir) throw new Error('synthesizeExplainerVoice: outDir obbligatorio');
  const name = (provider ?? env.SOCIAL_EXPLAINER_VOICE_PROVIDER ?? DEFAULT_PROVIDER).trim() || DEFAULT_PROVIDER;
  const segs = normalizeSegments(segments);
  if (!segs.length || segs.some((s) => !s.text.trim())) throw new Error('synthesizeExplainerVoice: segmenti vuoti');
  const synth = await loadProvider(name);
  const res = await synth(segs, { voiceId, outDir, env, config: CONFIG, ...(language ? { language } : {}) });
  return validateVoiceResult(res, name);
}

export function validateVoiceResult(res, providerName = 'sconosciuto') {
  if (!res || typeof res !== 'object') throw new Error(`provider ${providerName}: risposta non valida`);
  if (typeof res.wavPath !== 'string' || !existsSync(res.wavPath)) throw new Error(`provider ${providerName}: wavPath mancante su disco`);
  if (!Number.isFinite(res.durationMs) || res.durationMs <= 0) {
    // ricava la durata dal WAV se il provider non la dichiara
    try { res = { ...res, durationMs: Math.round(wavInfo(res.wavPath).durationSec * 1000) }; } catch { /* resta l'errore sotto */ }
    if (!Number.isFinite(res.durationMs) || res.durationMs <= 0) throw new Error(`provider ${providerName}: durationMs non valida`);
  }
  if (res.words !== undefined) {
    if (!Array.isArray(res.words) || res.words.some((w) => typeof w?.text !== 'string' || !Number.isFinite(w.start) || !Number.isFinite(w.end) || w.end < w.start)) {
      throw new Error(`provider ${providerName}: words non valide`);
    }
  }
  if (res.speech !== undefined) {
    const okTok = (t) => typeof t?.spoken === 'string' && Number.isInteger(t.shownIndex) && t.shownIndex >= 0;
    if (!Array.isArray(res.speech) || res.speech.some((sp) => !Number.isInteger(sp?.index) || !Array.isArray(sp.tokens) || !sp.tokens.length || !sp.tokens.every(okTok))) {
      throw new Error(`provider ${providerName}: speech non valido (serve [{index, tokens:[{spoken, shownIndex}]}])`);
    }
  }
  return { provider: providerName, voice: 'default', ...res };
}

const round3 = (n) => Math.round(n * 1000) / 1000;
