#!/usr/bin/env node
// Costruisce un video explainer a 30 fps da un copione JSON.
//
//   import { buildExplainer } from './build-explainer.mjs';
//   const r = await buildExplainer(script, { outDir, synthesize, log });
//   // → { videoPath, coverPath, durationMs, width, height, bytes, sha256, voice, qa }
//
//   node scripts/social-video/build-explainer.mjs --script=<file.json> --out=<dir> [--music=<file>] [--voice=<id>] [--format=portrait|landscape]
//
// Se un controllo bloccante fallisce lancia un Error con l'elenco e scrive comunque
// qa.json nella cartella di uscita. Dettagli: README.md.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateExplainerScript, normalizeScript } from './lib/script-schema.mjs';
import { synthesizeExplainerVoice } from './lib/tts.mjs';
import { alignSpoken, alignWords, scriptWords } from './lib/align.mjs';
import { requiresExplainerAiDisclosure } from './lib/ai-disclosure.mjs';
import { composeExplainer, explainerLayout, FPS, TAIL_SEC } from './lib/compose.mjs';
import { LEAD_SILENCE_SEC, muxAudio, paceCedarLongVoice, padVoice } from './lib/audio.mjs';
import { detectSilences, probe } from './lib/media.mjs';
import { runHyperframes } from './lib/hf.mjs';
import { transcribe } from './lib/asr.mjs';
import { runTranscriptionChecks } from './lib/asr-checks.mjs';
import { CONFIG, kitVersion } from './lib/config.mjs';
import { coverShotProblem, runDomChecks } from './lib/dom-qa.mjs';
import { checkChartProportions, checkLongDeliveryDuration, planCadence, qaMargins, runHyperframesCheck, runVideoChecks, summarize } from './lib/qa.mjs';
import { hookCoverTime } from './lib/scenes.mjs';

const KIT = fileURLToPath(new URL('./', import.meta.url));
const noop = () => {};
const r2 = (n) => Math.round(n * 100) / 100;

function writeProject(dir, html) {
  mkdirSync(path.join(dir, 'assets'), { recursive: true });
  cpSync(path.join(KIT, 'assets', 'fonts'), path.join(dir, 'assets', 'fonts'), { recursive: true });
  cpSync(path.join(KIT, 'assets', 'maps'), path.join(dir, 'assets', 'maps'), { recursive: true });
  cpSync(path.join(KIT, 'assets', 'vendor'), path.join(dir, 'assets', 'vendor'), { recursive: true });
  writeFileSync(path.join(dir, 'index.html'), html);
  writeFileSync(path.join(dir, 'hyperframes.json'), `${JSON.stringify({
    $schema: 'https://hyperframes.heygen.com/schema/hyperframes.json',
    paths: { blocks: 'compositions', components: 'compositions/components', assets: 'assets' },
    media: { autoProxy: true },
  }, null, 2)}\n`);
  writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify({ name: 'project', private: true, type: 'module' }, null, 2)}\n`);
}

/** Numero di worker: intero ≥ 1, stessa regola per la variabile d'ambiente e per `opts.workers`. */
export function parseWorkers(value, label) {
  const workers = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
  if (!Number.isInteger(workers) || workers < 1) throw new Error(`${label} non valido: «${value}» (intero da 1 in su)`);
  return workers;
}

export function defaultWorkers(env = process.env) {
  if (env.SOCIAL_EXPLAINER_WORKERS) return parseWorkers(env.SOCIAL_EXPLAINER_WORKERS, 'SOCIAL_EXPLAINER_WORKERS');
  return Math.max(2, Math.min(4, Math.floor(os.cpus().length / 2)));
}

/**
 * @param {object} script  copione JSON (contratto «explainer-v1»)
 * @param {{ outDir: string, synthesize?: Function, log?: Function, music?: string|null, voiceId?: string, workers?: number, format?: "portrait"|"landscape", keepWork?: boolean, env?: object }} opts
 */
export async function buildExplainer(script, opts = {}) {
  const { outDir, synthesize = synthesizeExplainerVoice, log = noop, music = null, voiceId = CONFIG.voice.voiceId, keepWork = true, format = 'portrait', env = process.env } = opts;
  const layout = explainerLayout(format);
  if (!outDir) throw new Error('buildExplainer: outDir obbligatorio');
  const v = validateExplainerScript(script);
  if (!v.ok) throw new Error(`copione non valido:\n- ${v.errors.join('\n- ')}`);
  const s = normalizeScript(script);
  const out = path.resolve(outDir);
  const work = path.join(out, 'work');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const t0 = Date.now();
  const times = {};
  const lap = (k, t) => { times[k] = r2((Date.now() - t) / 1000); };

  // 1) voce
  let t = Date.now();
  log(`voce: ${s.scenes.length} scene`);
  const originalVoice = await synthesize(s.scenes.map((x, i) => ({ index: i, text: x.say, type: x.type })), { voiceId, outDir: work, env, ...(s.language ? { language: s.language } : {}) });
  if (!originalVoice?.wavPath || !(originalVoice.durationMs > 0)) throw new Error('synthesize: manca wavPath/durationMs');
  const { voice, tempo } = await paceCedarLongVoice(originalVoice, {
    profile: s.profile, outPath: path.join(work, 'voice-cedar-paced.wav'), tailSec: TAIL_SEC,
  });
  const cedarLong = tempo !== null;
  if (cedarLong && tempo !== 1) log(`voce Cedar long: tempo ${tempo.toFixed(4)}×, ${r2(originalVoice.durationMs / 1000)} → ${r2(voice.durationMs / 1000)} s`);
  const padded = path.join(work, 'voice-padded.wav');
  await padVoice(voice.wavPath, padded, { tailSec: TAIL_SEC + 0.2 });
  lap('voce', t);
  const vt = voice.diagnostics?.timingMs;
  if (vt) log(`tempi voce: ${r2(times.voce)} s (sintesi ${r2(vt.synth / 1000)} s, trascrizione delle prese ${r2(vt.asr / 1000)} s${voice.diagnostics.asr?.engine ? ` con ${voice.diagnostics.asr.engine}` : ''}, intonazione ${r2((vt.intonation ?? 0) / 1000)} s)`);

  // 2) parole con tempi: del provider se ci sono, altrimenti trascrizione
  t = Date.now();
  let timed = voice.words?.length ? voice.words.map((w) => ({ text: w.text, start: w.start + LEAD_SILENCE_SEC, end: w.end + LEAD_SILENCE_SEC })) : null;
  let timingSource = 'provider';
  if (!timed) { timed = await transcribe(padded, { dir: path.join(work, 'asr-voice'), env }); timingSource = 'asr'; }
  const voiceDur = voice.durationMs / 1000 + LEAD_SILENCE_SEC;
  const silences = await detectSilences(padded);
  const shownWords = scriptWords(s.scenes);
  // voce con testo parlato diverso dal mostrato: si allinea il parlato, i tempi tornano sulle parole dei sottotitoli
  const aligned = voice.speech?.length ? alignSpoken(shownWords, voice.speech, timed, { duration: voiceDur, silences }) : alignWords(shownWords, timed, { duration: voiceDur, silences });
  const duration = Math.ceil((aligned.words[aligned.words.length - 1].end + TAIL_SEC) * FPS) / FPS;
  log(`allineamento: ${aligned.stats.matched}/${aligned.stats.script} parole (${timingSource}), durata ${r2(duration)} s`);
  if (cedarLong) {
    const durationCheck = checkLongDeliveryDuration(duration);
    if (!durationCheck.ok) throw new Error(`voce Cedar long dopo allineamento: ${durationCheck.detail}`);
  }
  lap('allineamento', t);

  // 3) composizione
  const includeAiDisclosure = requiresExplainerAiDisclosure(voice.provider, env);
  const comp = composeExplainer(s, { words: aligned.words, duration }, { format, includeAiDisclosure, theme: env.SOCIAL_EXPLAINER_THEME });
  log(`tema: ${comp.plan.theme}`);
  const proj = path.join(work, 'project');
  writeProject(proj, comp.html);
  const spokenValues = s.scenes.flatMap(({ type, show }, scene) => type === 'number' && show.spokenValue
    ? [{ scene, spokenValue: show.spokenValue, value: show.value }]
    : []);
  const speechPlan = {
    ...(s.language ? { language: s.language } : {}),
    ...(spokenValues.length ? { spokenValues } : {}),
  };
  writeFileSync(path.join(work, 'plan.json'), `${JSON.stringify({ plan: comp.plan, sfx: comp.sfx, events: comp.events, charts: comp.charts, words: aligned.words, ...speechPlan }, null, 1)}\n`);

  // 4) hyperframes check (lint, layout, contrasto, safe zone)
  t = Date.now();
  const hfCheck = await runHyperframesCheck(proj, { env });
  log(`hyperframes check: ${hfCheck.detail}`);
  lap('check', t);

  // 5) render del video muto
  t = Date.now();
  const silent = path.join(work, 'video-silent.mp4');
  const workers = opts.workers === undefined ? defaultWorkers(env) : parseWorkers(opts.workers, 'opts.workers');
  const rr = await runHyperframes(['render', '--quality', 'standard', '--workers', String(workers), '--fps', String(FPS), '-o', silent, '--quiet'], { cwd: proj, env, timeoutMs: 1800000 });
  if (rr.code !== 0 || !existsSync(silent)) throw new Error(`render fallito (exit ${rr.code}): ${(rr.stderr || rr.stdout).slice(-600)}`);
  lap('render', t);
  log(`render: ${times.render} s (${workers} worker)`);

  // 6) audio + mux, e in parallelo i controlli sul DOM e lo scatto della copertina (dipendono solo dal progetto, non dal video finito)
  t = Date.now();
  mkdirSync(out, { recursive: true });
  const videoPath = path.join(out, `${s.id}.mp4`);
  const hookBeats = comp.plan.scenes[0].beats;
  // la copertina è uno scatto dedicato della composizione: a entrata del titolo finita, senza sottotitoli,
  // col motivo animato nel suo stato migliore (dopo la vincita/il timbro/l'ultima moneta, se il gancio ne ha)
  const coverT = hookCoverTime({ end: comp.plan.scenes[0].end, words: hookBeats.words, optIn: hookBeats.optIn, motif: hookBeats.motif });
  const coverPath = path.join(out, `${s.id}-cover.jpg`);
  const timedStep = async (key, fn) => { const t1 = Date.now(); try { return await fn(); } finally { times[key] = r2((Date.now() - t1) / 1000); } };
  const [mux, dom] = await Promise.all([
    timedStep('audio', () => muxAudio({ videoPath: silent, voicePadded: padded, sfxEvents: comp.sfx, durationSec: duration, outPath: videoPath, workDir: work, music, maxBytes: layout.maxVideoBytes })),
    timedStep('dom', () => runDomChecks(proj, { plan: comp.plan, script: s, coverT, coverPath, format, includeAiDisclosure, env })),
  ]);
  // niente ripiego sul fotogramma del video (può contenere i sottotitoli): se lo scatto dal DOM non c'è, errore bloccante
  const coverProblem = coverShotProblem(dom, { exists: existsSync(coverPath), bytes: existsSync(coverPath) ? statSync(coverPath).size : 0 });
  if (coverProblem) throw new Error(coverProblem);
  log(`audio + controlli DOM in parallelo: ${r2((Date.now() - t) / 1000)} s (audio ${times.audio} s, DOM ${times.dom} s)`);

  // 8) controlli sul video finito: i filmati (ffmpeg) e la trascrizione (Parakeet) in parallelo, senza toglierne nessuno
  t = Date.now();
  const fixture = voice.provider === 'fixture';
  const forms = aligned.forms
    ? aligned.forms.map((f, i) => ({ ...f, at: aligned.forms.length === aligned.words.length ? aligned.words[i].start : undefined }))
    : shownWords.map((w) => w.norm);
  const [vc, tr] = await Promise.all([
    timedStep('controlliVideo', () => runVideoChecks(videoPath, { fps: FPS, ...layout, profile: s.profile })),
    fixture ? null : timedStep('trascrizione', () => runTranscriptionChecks({ forms, words: aligned.words, videoPath, workDir: work, env, language: s.language, spokenValues })),
  ]);
  const checks = [hfCheck, ...dom.checks, ...vc.checks, checkChartProportions(comp.charts)];
  if (layout.maxVideoBytes) {
    const bytes = statSync(videoPath).size;
    checks.push({ name: 'peso MP4', ok: bytes < layout.maxVideoBytes, detail: `${bytes} byte (limite ${layout.maxVideoBytes})` });
  }
  const cadence = planCadence(comp.events, { from: 0.3, to: comp.plan.outro.start });
  checks.push({ name: 'cadenza eventi (piano)', ok: cadence.ok, advisory: true, detail: `buco massimo ${cadence.worstGapSec} s, un evento maggiore ogni ${cadence.perMajorSec} s`, ...cadence });
  if (fixture) checks.push({ name: 'ritrascrizione', ok: true, advisory: true, skipped: true, detail: `non eseguita (provider ${voice.provider}: segnale sintetico, non parlato)` });
  else checks.push(...tr.checks);
  lap('qa', t);
  log(`tempi: voce ${times.voce} s, allineamento ${times.allineamento} s, check ${times.check} s, render ${times.render} s, audio ${times.audio} s, DOM ${times.dom} s, filmati ${times.controlliVideo} s, trascrizione ${times.trascrizione ?? 0} s${tr?.asr?.secondOpinion ? ' (con secondo parere Whisper)' : ''}, controlli in parallelo ${times.qa} s`);
  log(`margini: ${qaMargins(checks)}`);
  const qa = {
    ...summarize(checks), id: s.id, ...(s.profile === 'long' ? { profile: s.profile } : {}), provider: voice.provider, voice: voice.voice, timingSource, alignment: aligned.stats, theme: comp.plan.theme,
    renderSeconds: times.render, timings: times, totalSeconds: r2((Date.now() - t0) / 1000),
    sfx: { events: comp.sfx.length, placed: mux.sfxPlaced }, music: mux.music, audioAttempts: mux.attempts,
    videoBytes: statSync(videoPath).size, videoMaxrateKbps: mux.video?.maxrateKbps,
    hookStaticSec: vc.hookAnalysis.maxStaticSec, hookStaticAt: vc.hookAnalysis.maxStaticAt,
    maxStaticSec: vc.cardAnalysis.maxStaticSec, maxStaticAt: vc.cardAnalysis.maxStaticAt, maxBlankSec: vc.cardAnalysis.maxBlankSec,
    loudness: vc.loud,
  };
  qa.kitVersion = kitVersion(); qa.hookMotif = comp.plan.scenes[0].data?.motif ?? null; qa.hookType = (comp.plan.scenes[0].data?.n ?? 0) > 0 ? 'quiz' : 'titolo';
  qa.voiceDirection = voice.direction ?? (voice.provider === 'supertonic'
    ? { version: CONFIG.voice.direction.version, style: CONFIG.voice.direction.style }
    : null);
  qa.voiceCostUsd = voice.diagnostics?.estimatedUsd ?? null;
  if (cedarLong) qa.voiceTempo = { factor: tempo, originalMs: originalVoice.durationMs, alignedInputMs: voice.durationMs };
  qa.coverT = r2(coverT);
  qa.asr = tr?.asr ?? null; // motore e tempi della trascrizione del video finito (primario, eventuale secondo parere)
  qa.voiceAsr = voice.diagnostics?.asr ?? null; // motore della trascrizione delle prese durante la sintesi
  const { report: _drop, ...hfLite } = hfCheck;
  qa.checks = qa.checks.map((c) => (c === hfCheck ? hfLite : c));
  writeFileSync(path.join(out, `${s.id}-qa.json`), `${JSON.stringify(qa, null, 2)}\n`);

  const info = await probe(videoPath);
  const bytes = statSync(videoPath).size;
  const sha256 = createHash('sha256').update(readFileSync(videoPath)).digest('hex');
  if (!keepWork) rmSync(work, { recursive: true, force: true });
  if (!qa.ok) {
    const lines = qa.checks.filter((c) => !c.ok && !c.advisory).map((c) => `- ${c.name}: ${c.detail}`);
    const err = new Error(`controlli bloccanti falliti per ${s.id}:\n${lines.join('\n')}`);
    err.qa = qa; err.videoPath = videoPath;
    throw err;
  }
  const hookData = comp.plan.scenes[0].data ?? {};
  const failedBlocking = qa.checks.filter((c) => !c.ok && !c.advisory).map((c) => c.name);
  const trace = {
    kitVersion: kitVersion(),
    theme: comp.plan.theme,
    voiceId: voice.voice,
    voiceDirection: qa.voiceDirection,
    hookMotif: hookData.motif ?? null,
    hookType: hookData.n > 0 ? 'quiz' : 'titolo',
    aiDisclosureInVideo: dom.aiDisclosureInVideo === true,
    checksSummary: { ok: failedBlocking.length === 0, total: qa.checks.length, blockingFailed: failedBlocking, advisoryFailed: qa.checks.filter((c) => !c.ok && c.advisory).map((c) => c.name) },
  };
  const captionsPath = format === 'landscape' ? path.join(out, `${s.id}.vtt`) : undefined;
  if (captionsPath) {
    const timestamp = (seconds) => new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23);
    const cues = comp.plan.captions.map(({ start, end, words }) => {
      const caption = words.map(({ i }) => aligned.words[i].text).join(' ').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      return `${timestamp(start)} --> ${timestamp(Math.min(end, duration))}\n${caption}`;
    });
    writeFileSync(captionsPath, `WEBVTT\n\n${cues.join('\n\n')}\n`);
  }
  return { ...trace, ...(captionsPath ? { captionsPath } : {}), videoPath, coverPath, durationMs: Math.round(info.durationSec * 1000), width: info.video.width, height: info.video.height, bytes, sha256, voice: { provider: voice.provider, id: voice.voice }, qa };
}

function parseArgs(argv) {
  const a = {};
  for (const x of argv) { const m = /^--([a-z-]+)(?:=(.*))?$/u.exec(x); if (m) a[m[1]] = m[2] ?? true; }
  return a;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const a = parseArgs(process.argv.slice(2));
  if (!a.script || !a.out) {
    console.error('uso: node scripts/social-video/build-explainer.mjs --script=<file.json> --out=<cartella> [--music=<file>] [--voice=<id>] [--format=portrait|landscape]');
    process.exit(2);
  }
  const script = JSON.parse(readFileSync(path.resolve(a.script), 'utf8'));
  buildExplainer(script, { outDir: a.out, music: a.music || null, voiceId: a.voice, format: a.format, log: (m) => console.error(`[explainer] ${m}`) })
    .then((r) => { console.log(JSON.stringify({ ...r, qa: { ok: r.qa.ok, renderSeconds: r.qa.renderSeconds, maxStaticSec: r.qa.maxStaticSec } }, null, 2)); })
    .catch((e) => { console.error(e.message); process.exit(1); });
}
