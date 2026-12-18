// Provider voce «supertonic» per il kit social explainer (lib/tts-providers/supertonic.mjs).
//   SOCIAL_EXPLAINER_VOICE_PROVIDER=supertonic
//   synthesize(segments, { voiceId, outDir, env, config?, language?, deps? }) → { wavPath, durationMs, provider, voice, segments, units, diagnostics }
// Supertonic 3 (ONNX, CPU) in Node puro con onnxruntime-node. Nessun Python, nessun ripiego: errore del modello o hash sbagliato = eccezione.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { toSpeech } from '../speech-it.mjs';
import { ensureModel, MANIFEST } from './supertonic/model.mjs';
import { SupertonicEngine } from './supertonic/engine.mjs';
import { splitUnits, mergeShortUnits, roleOf, pauseKind, engineText, planRhythm, chooseWpm, DIRECTION_VERSION } from './supertonic/direction.mjs';
import { resolveConfig } from './supertonic/config.mjs';
import { concat, longestInternalGap, peak, silence, trim, writeWav16 } from './supertonic/audio.mjs';
import { estimateF0, f0Stats } from './supertonic/f0.mjs';
import { ensurePraat, expandPitch } from './supertonic/praat.mjs';
import { similarityAlignedForms, unitFormItems } from './supertonic/compare.mjs';

export const PROVIDER = 'supertonic';
export const ORT_VERSION = '1.31.1';

const crc32 = (s) => { let c; let crc = 0xffffffff; for (const b of Buffer.from(s)) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; };
/** Semi deterministici per unità: stesso testo → stesse prese (stessa ricetta del campione approvato). */
export const unitSeeds = (text, n, salt = 0) => Array.from({ length: n }, (_, k) => (crc32(text) % 100000) + 7 * k + 1000 * salt);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r3 = (v) => Math.round(v * 1000) / 1000;

async function loadOrt() {
  try { return await import('onnxruntime-node'); } catch (e) { throw new Error(`onnxruntime-node ${ORT_VERSION} non installato o non caricabile (${e.message}). Nessun ripiego su altre voci.`); }
}
async function resolveTranscribe(deps, env) {
  if (typeof deps?.transcribe === 'function') return deps.transcribe;
  const mod = env.SUPERTONIC_ASR_MODULE ?? new URL('../asr.mjs', import.meta.url).href;
  const href = mod.startsWith('file:') ? mod : (existsSync(mod) ? pathToFileURL(path.resolve(mod)).href : mod);
  try { return (await import(href)).transcribe; } catch (e) { throw new Error(`motore ASR del kit non trovato (${href}): ${e.message}. Serve lib/asr.mjs del kit o SUPERTONIC_ASR_MODULE; con takes=1 non serve.`); }
}

function normalizeSegments(segments) {
  return segments.map((s, i) => (typeof s === 'string' ? { index: i, text: s } : { index: s.index ?? i, text: String(s.text), type: s.type }));
}
const SEGMENT_TYPES_END = new Set(['outro', 'follow']);

/** Pianifica unità e ruoli per tutto il copione. */
export function planScript(segments, cfg, lexicon) {
  const segs = normalizeSegments(segments); const units = [];
  segs.forEach((seg, si) => {
    const type = seg.type ?? (si === 0 ? 'hook' : si === segs.length - 1 ? 'outro' : 'free');
    const shownWords = seg.text.trim().split(/\s+/u);
    const sp = cfg.language === 'it'
      ? toSpeech(seg.text, { lexicon: { ...(cfg.lexicon ?? {}), ...(lexicon ?? {}) } })
      : { shownWords, spoken: seg.text, tokens: shownWords.map((spoken, shownIndex) => ({ spoken, shownIndex })) };
    const us = mergeShortUnits(splitUnits(sp), cfg.mergeMinWords);
    us.forEach((u, i) => {
      const role = roleOf(u, i, us.length, { type: type === 'hook' ? 'hook' : SEGMENT_TYPES_END.has(type) ? type : 'free', first: i === 0 && si === 0, last: i === us.length - 1 && (si === segs.length - 1 || SEGMENT_TYPES_END.has(type)) });
      const kind = pauseKind(u.text);
      units.push({ ...u, scene: si, sceneIndex: seg.index, sceneType: type, role, engineText: engineText(u, role, cfg.punctuation), pauseAfter: cfg.pauses[kind], pauseBefore: cfg.roles[role].pauseBefore, lastInScene: i === us.length - 1, shownWords: sp.shownWords, speech: sp });
    });
  });
  return { segs, units };
}

/**
 * @param {Array<string|{index?:number,text:string,type?:string}>} segments una voce per scena
 * @param {{ voiceId?: string, outDir: string, env?: object, config?: object, level?: string, language?: string, deps?: { transcribe?: Function, ort?: any, fetch?: Function, log?: Function }, lexicon?: object }} opts
 */
export default async function synthesize(segments, { voiceId, outDir, env = process.env, config = {}, level, language, deps = {}, lexicon } = {}) {
  if (!outDir) throw new Error('supertonic: outDir obbligatorio');
  const log = deps.log ?? (() => {});
  const t0 = Date.now(); const cpu0 = process.cpuUsage();
  const cfg = resolveConfig(config.voice ?? config, { voiceId, level });
  if (language !== undefined) cfg.language = language;
  const { segs, units } = planScript(segments, cfg, lexicon);
  if (!units.length) throw new Error('supertonic: nessun testo da sintetizzare');
  mkdirSync(outDir, { recursive: true });
  const timing = {}; let diagnosticsAsr = null;
  const tick = (k, t) => { timing[k] = (timing[k] ?? 0) + (Date.now() - t); };

  let t = Date.now();
  let engine = deps.engine; // iniezione solo per i test del montaggio
  if (!engine) {
    const model = await ensureModel({ cacheDir: cfg.modelDir ?? env.SUPERTONIC_MODEL_DIR, env, fetchImpl: deps.fetch, log });
    const ort = deps.ort ?? await loadOrt();
    engine = await SupertonicEngine.create({ ort, modelDir: model.dir, threads: Number(env.SUPERTONIC_THREADS ?? cfg.threads) });
  }
  // Praat (eseguibile separato) si risolve PRIMA della sintesi lunga: se manca o ha l'hash sbagliato si sa subito, e non c'è ripiego
  const usePraat = cfg.intonation.engine === 'praat' && cfg.intonation.factor > 1;
  const praat = usePraat ? await (deps.ensurePraat ?? ensurePraat)({ cacheDir: cfg.modelDir ?? env.SUPERTONIC_MODEL_DIR, env, fetchImpl: deps.fetch, log }) : null;
  tick('load', t);
  const style = engine.mixStyle(cfg.styleMix.map((p) => ({ voice: p.voice, weight: p.weight })));
  const sr = engine.sampleRate;
  for (const u of units) { const bad = u.engineText.normalize('NFKD'); engine.encode(bad, cfg.language); } // errore esplicito su caratteri non supportati, prima di spendere CPU

  // ritmo: durata target per unità (parole mostrate/minuto, pause comprese)
  const rolesPerUnit = units.map((u) => cfg.roles[u.role]);
  const pauseBefore = units.map((u, i) => (i === 0 ? 0 : u.pauseBefore)); const pauseAfter = units.map((u, i) => (i === units.length - 1 ? 0 : u.pauseAfter + (u.lastInScene ? cfg.sceneGapSec : 0)));
  const naturalPred = []; for (const u of units) naturalPred.push(await engine.predictDuration(u.engineText, style, cfg.language));
  // ritmo obiettivo: automatico = il più lento fra wpmRange che tiene il video sotto maxVideoSec (vedi chooseWpm)
  const pace = chooseWpm(units.reduce((a, u) => a + u.shown, 0), cfg);
  const plan = planRhythm(units, rolesPerUnit, { targetWpm: pace.wpm, pauseBefore, pauseAfter, natural: naturalPred });

  // numero di prese deterministico dal copione: il costo cresce con (prese × durata); oltre il budget si scende fino a `minTakes`
  const nTakes = Math.max(Math.min(cfg.minTakes, cfg.takes), Math.min(cfg.takes, Math.floor(cfg.takeBudgetAudioSec / plan.total)));
  const asrTakes = Math.min(cfg.asrTakes, nTakes);
  // sintesi per unità: calibra la velocità sulla durata REALE della presa, poi N prese con semi deterministici
  t = Date.now();
  const synth = (text, speed, seed) => engine.synthesize(text, style, { speed, steps: cfg.steps, seed, noise: cfg.noise, lang: cfg.language }).then((w) => trim(w, sr));
  const cands = []; const cSeen = []; let cEst = 0.62;
  for (let i = 0; i < units.length; i++) {
    const u = units[i]; const role = rolesPerUnit[i]; const target = plan.durations[i]; const seeds = unitSeeds(u.engineText, nTakes, cfg.seedSalt);
    const pred = naturalPred[i];
    // La durata PARLATA di una presa (silenzi ai bordi tolti) non è lineare nella velocità e cambia da seme a seme (fino a ±30% sopra 1,5):
    // si calibra con due sonde sulla durata reale e un aggiornamento moltiplicativo, poi si scelgono le prese più vicine al target.
    // Una sola sonda per unità (la presa col primo seme); il coefficiente c = durata·velocità/predetta si aggiorna a ogni unità.
    let speed = clamp(cEst * pred / target, role.speed[0], role.speed[1]); let probes = 1;
    let w0 = await synth(u.engineText, speed, seeds[0]);
    cSeen.push(w0.length / sr * speed / pred); cEst = cSeen.slice(-6).sort((x, y) => x - y)[Math.floor(Math.min(cSeen.length, 6) / 2)];
    if (Math.abs(w0.length / sr / target - 1) > cfg.rhythmTolerance) {
      const next = clamp(speed * (w0.length / sr) / target, role.speed[0], role.speed[1]);
      if (Math.abs(next / speed - 1) >= 0.03) { speed = next; w0 = await synth(u.engineText, speed, seeds[0]); probes++; }
    }
    const takes = seeds.map((seed, k) => ({ seed, w: k === 0 ? w0 : null }));
    for (const c of takes) if (!c.w) c.w = await synth(u.engineText, speed, c.seed);
    for (const c of takes) {
      c.dur = c.w.length / sr; c.peak = peak(c.w); c.gap = longestInternalGap(c.w, sr);
      const st = f0Stats(estimateF0(c.w, sr).f0); c.f0sd = st.sdSemitones; c.f0voiced = st.voiced;
      c.durDev = Math.abs(c.dur - target) / target;
      c.ok = c.peak < 0.985 && c.gap < 0.35 && c.dur > 0.5 * target && c.dur < 1.6 * target;
      c.pre = cfg.selection.f0 * (c.f0voiced >= 25 ? Math.min(c.f0sd, 7) / 7 : 0.5) + cfg.selection.dur * (1 - Math.min(1, c.durDev / 0.2));
    }
    cands.push({ unit: u, speed, target, probes, takes });
    log(`unità ${i + 1}/${units.length} [${u.role}] speed ${r3(speed)} target ${r3(target)}s prese ${takes.map((c) => r3(c.dur)).join('/')}s`);
  }
  tick('synth', t);

  // verifica di trascrizione con il motore del kit: una sola chiamata per tutte le prese candidate (le migliori `asrTakes` per unità)
  t = Date.now();
  const batch = [];
  for (const c of cands) {
    const pool = c.takes.filter((x) => x.ok); const ranked = (pool.length ? pool : c.takes).slice().sort((a, b) => b.pre - a.pre);
    c.shortlist = nTakes === 1 ? ranked.slice(0, 1) : ranked.slice(0, asrTakes);
  }
  // ordine «a giri»: tutte le prese di rango 1, poi quelle di rango 2… (testi vicini diversi → l'allineamento non si confonde)
  for (let r = 0; r < asrTakes; r++) for (const c of cands) if (c.shortlist[r]) batch.push({ c, x: c.shortlist[r] });
  if (nTakes > 1) {
    const transcribe = await resolveTranscribe(deps, env);
    const GAP = 1.4; const parts = [silence(0.6, sr)];
    for (const b of batch) parts.push(b.x.w, silence(GAP, sr));
    const asrDir = path.join(outDir, 'asr'); mkdirSync(asrDir, { recursive: true });
    const asrWav = path.join(asrDir, 'candidates.wav'); writeWav16(asrWav, concat(parts), sr);
    const words = await transcribe(asrWav, { dir: asrDir, language: cfg.language, env, engine: cfg.asrEngine });
    if (!Array.isArray(words) || !words.length) throw new Error('supertonic: la trascrizione delle prese non ha restituito parole');
    // ogni parola vale con la forma parlata o con quella mostrata («esse esse enne» / «SSN», «la mal» / «LAMal»): vedi forms-match.mjs
    const sims = similarityAlignedForms(batch.map((b) => unitFormItems(b.c.unit.tokens, b.c.unit.shownWords)), words.map((w) => w.text).join(' '));
    batch.forEach((b, k) => { b.x.sim = sims[k]; });
    // il motore usato si legge dalla risposta (transcribe di asr.mjs lo verifica); un transcribe iniettato che non lo dice conta come configurato
    if (words.engine && words.engine !== cfg.asrEngine) throw new Error(`supertonic: motore ASR diverso dal richiesto (chiesto ${cfg.asrEngine}, usato ${words.engine})`);
    diagnosticsAsr = { engine: words.engine ?? cfg.asrEngine, model: words.model ?? null, seconds: words.seconds ?? null, words: words.length, takes: batch.length, audioSec: r3(batch.reduce((a, b) => a + b.x.w.length / sr + GAP, 0.6)) };
  }
  tick('asr', t);

  if (cfg.keepTakes) { // solo diagnosi: tutte le prese su disco con le loro misure
    const td = path.join(outDir, 'takes'); mkdirSync(td, { recursive: true }); const meta = [];
    cands.forEach((c, i) => c.takes.forEach((x, k) => { const f = `u${i}-t${k}.wav`; writeWav16(path.join(td, f), x.w, sr); meta.push({ file: f, unit: i, take: k, seed: x.seed, dur: x.dur, f0sd: x.f0sd, f0voiced: x.f0voiced, peak: x.peak, gap: x.gap, durDev: x.durDev, ok: x.ok, sim: x.sim ?? null, speed: c.speed }); }));
    writeFileSync(path.join(td, 'takes.json'), JSON.stringify(meta));
  }
  // scelta della presa: la trascrizione è la condizione, poi intonazione/durata
  const chosen = [];
  for (const c of cands) {
    const sl = c.shortlist; const top = Math.max(...sl.map((x) => x.sim ?? 1));
    const gated = sl.filter((x) => (x.sim ?? 1) >= Math.max(0.8, top - 0.06));
    const pool = gated.length ? gated : sl;
    for (const x of pool) x.score = cfg.selection.f0 * (x.f0voiced >= 25 ? Math.min(x.f0sd, 7) / 7 : 0.5) + cfg.selection.sim * (x.sim ?? 1) + cfg.selection.dur * (1 - Math.min(1, x.durDev / 0.2));
    const best = pool.reduce((a, b) => (b.score > a.score ? b : a));
    chosen.push(best);
  }

  // montaggio con pause variabili, accento sui numeri chiave
  const accentGain = 10 ** (cfg.accentDb / 20); const parts = []; const timeline = []; let pos = 0;
  // le pause si ridimensionano (0,35×–1,8×) perché il ritmo REALE, misurato sulle prese scelte, cada sul target: le prese non seguono la velocità richiesta alla lettera
  const gaps = cands.map((c, i) => (i === 0 ? 0 : Math.max(0.04, pauseBefore[i] + pauseAfter[i - 1])));
  const speechSum = chosen.reduce((a, x) => a + x.w.length / sr, 0); const gapSum = gaps.reduce((a, b) => a + b, 0);
  const totalShownWords = units.reduce((a, u) => a + u.shown, 0);
  const gapScale = gapSum > 0 && cfg.rescalePauses ? clamp((60 * totalShownWords / pace.wpm - speechSum) / gapSum, 0.35, 1.8) : 1;
  const lead = silence(cfg.leadSec, sr); parts.push(lead); pos += lead.length;
  cands.forEach((c, i) => {
    if (i > 0) { const g = silence(gaps[i] * gapScale, sr); parts.push(g); pos += g.length; }
    let w = chosen[i].w; if (cfg.accentRoles.includes(c.unit.role) && cfg.accentDb) w = w.map((v) => v * accentGain);
    timeline.push({ start: pos / sr, end: (pos + w.length) / sr }); parts.push(w); pos += w.length;
  });
  let voice = concat(parts);
  t = Date.now();
  if (praat && cfg.keepPreIntonation) writeWav16(path.join(outDir, 'voice-supertonic.pre-intonation.wav'), voice, sr);
  if (praat) voice = await (deps.expandPitch ?? expandPitch)(voice, sr, { ...cfg.intonation, bin: praat.bin });
  tick('intonation', t);
  const tailPad = silence(cfg.tailSec, sr); voice = concat([voice, tailPad]);
  const pk = peak(voice); if (pk > 0.97) voice = voice.map((v) => (v * 0.97) / pk);
  const wavPath = path.join(outDir, 'voice-supertonic.wav'); writeWav16(wavPath, voice, sr);

  // risultato: tempi per scena (ancore per i sottotitoli) e misure
  const sceneTimes = segs.map((s, si) => {
    const idx = cands.map((c, i) => (c.unit.scene === si ? i : -1)).filter((i) => i >= 0);
    return { index: s.index, startMs: Math.round(timeline[idx[0]].start * 1000), endMs: Math.round(timeline[idx[idx.length - 1]].end * 1000), shown: cands[idx[0]].unit.shownWords, spoken: idx.map((i) => cands[i].unit.text).join(' ') };
  });
  const speechSec = timeline.reduce((a, b) => a + (b.end - b.start), 0);
  const totalShown = units.reduce((a, u) => a + u.shown, 0); const totalSpoken = units.reduce((a, u) => a + u.spokenWords, 0);
  const durSec = voice.length / sr; const speechWindow = (timeline[timeline.length - 1].end - timeline[0].start);
  const f0 = f0Stats(estimateF0(voice, sr).f0);
  const wpmShown = totalShown / speechWindow * 60;
  const warnings = [];
  if (!pace.fits) warnings.push(`il video non entra in ${cfg.maxVideoSec} s nemmeno a ${pace.wpm} parole/min (serve ${pace.needWpm}): stima ${pace.estVideoSec} s`);
  if (wpmShown < cfg.wpmWindow[0] || wpmShown > cfg.wpmWindow[1]) warnings.push(`ritmo ${Math.round(wpmShown)} parole/min fuori da ${cfg.wpmWindow.join('–')}`);
  const lowSim = chosen.filter((x) => (x.sim ?? 1) < 0.8).length; if (lowSim) warnings.push(`${lowSim} unità con trascrizione < 80%`);
  const cpu = process.cpuUsage(cpu0);
  const diagnostics = {
    direction: DIRECTION_VERSION, level: cfg.level, styleMix: cfg.styleMix, steps: cfg.steps, takes: nTakes, takesConfigured: cfg.takes, asrTakes, intonation: cfg.intonation,
    pace, gapScale: r3(gapScale), wpmShown: Math.round(wpmShown * 10) / 10, wpmSpoken: Math.round(totalSpoken / speechWindow * 600) / 10, f0SdSemitones: r3(f0.sdSemitones), durationSec: r3(durSec),
    timingMs: { ...timing, total: Date.now() - t0 }, cpuSec: r3((cpu.user + cpu.system) / 1e6), threads: Number(env.SUPERTONIC_THREADS ?? cfg.threads), onnxruntime: ORT_VERSION, modelRevision: MANIFEST.revision,
    warnings, asr: diagnosticsAsr,
    units: cands.map((c, i) => ({ startSec: r3(timeline[i].start), endSec: r3(timeline[i].end), role: c.unit.role, text: c.unit.text, speed: r3(c.speed), targetSec: r3(c.target), durSec: r3(chosen[i].w.length / sr), seed: chosen[i].seed, sim: chosen[i].sim === undefined ? null : r3(chosen[i].sim), f0sd: r3(chosen[i].f0sd), probes: c.probes })),
  };
  writeFileSync(path.join(outDir, 'voice-supertonic.json'), `${JSON.stringify({ scenes: sceneTimes, ...diagnostics }, null, 1)}\n`);
  return {
    wavPath, durationMs: Math.round(durSec * 1000), provider: PROVIDER,
    voice: `supertonic-3/${cfg.voiceId}/${cfg.level}`,
    scenes: sceneTimes, speech: segs.map((s, si) => { const u = units.find((x) => x.scene === si); return { index: s.index, shown: u.shownWords, tokens: u.speech.tokens, spoken: u.speech.spoken }; }),
    diagnostics,
  };
}
