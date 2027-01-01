/**
 * social-explainer-run.mjs — one run of the explainer pipeline.
 *
 * For each content of the day it: skips what is already published or queued
 * (so the recovery pass is idempotent), writes and validates the script, has
 * the video kit build the video ONCE, and — in `live` — uploads it and queues
 * the same video on Instagram (Reel) and TikTok.
 *
 * Everything the run touches from outside (GA4, the corpus, the LLM, the kit,
 * R2, the queue files, the alarm channel) arrives through `deps`, so the whole
 * orchestration is tested with doubles; scripts/post-social-explainer.mjs wires
 * the real ones.
 *
 * CADENCE — the same as the slide posters it replaces, on both platforms:
 *   every day except Monday   article + job   (08:20 UTC)
 *   Monday                    border + article (border 07:05 UTC, article 08:20)
 * i.e. at most two posts a day per platform. The robot's own caps
 * (scripts/social-robot/lib/cadence.mjs: 2 a day, one per run, windows 11:30 and
 * 18:30 Zurich) are unchanged and still apply to what this queues.
 */
import path from 'node:path';

import { buildArticleScript } from './social-explainer-script-article.mjs';
import { buildJobScript, describeJob } from './social-explainer-script-job.mjs';
import { buildBorderScript } from './social-explainer-script-border.mjs';
import { validateScriptFacts } from './social-explainer-facts.mjs';
import { ARTICLE_WORDS, VIDEO_LIMITS, scriptWordCount, validateScriptStructure } from './social-explainer-script.mjs';
import { videoProblems, voiceProviderProblem } from './social-explainer-voice-guard.mjs';
import {
  EXPLAINER_VARIANT,
  buildExplainerCaption,
  buildExplainerLedgerEntries,
  buildExplainerQueueEntry,
  explainerTrace,
  alreadyPosted,
  recentSourceIds,
  slotStatus,
} from './social-explainer-publish.mjs';
import { SITE_URL } from './social-post-utils.mjs';

export const CHANNELS = Object.freeze(['instagram', 'tiktok']);
export const ALARM_TITLE = 'Robot social: video explainer non generato';
export const JOB_VIDEO_SIZE = 5;

/** ISO weekday of a YYYY-MM-DD date (1 = Monday … 7 = Sunday). */
export function isoWeekday(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.getUTCDay() === 0 ? 7 : d.getUTCDay();
}

/** `YYYY-MM-DD` + n days. */
export function addDays(iso, n) {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

/**
 * The contents of a run, in publishing order. `todayIso` is the run date (UTC).
 * Monday: border + article. Any other day: article + job.
 */
export function plannedKinds({ todayIso, only = null }) {
  const base = isoWeekday(todayIso) === 1 ? ['border', 'article'] : ['article', 'job'];
  if (!only) return base;
  const wanted = String(only).split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = wanted.filter((k) => !['article', 'job', 'border'].includes(k));
  if (unknown.length) throw new Error(`--only sconosciuto: ${unknown.join(', ')} (ammessi: article, job, border)`);
  return wanted;
}

/** Dedup union: both ledgers and both queues, for the same source kind. */
function usedSources(deps, kind, now, day = null) {
  return recentSourceIds({
    ledgers: CHANNELS.map((c) => deps.ledger(c)),
    queues: CHANNELS.map((c) => deps.queue(c)),
    kind,
    now,
    exceptDay: day,
  });
}

/** What a channel already has for this slot: [{channel, status}] and the channels left to fill. */
export function slotStatuses(deps, { kind, slotDay }) {
  const statuses = CHANNELS.map((channel) => ({
    channel,
    status: slotStatus({ ledger: deps.ledger(channel), queue: deps.queue(channel), kind, day: slotDay }),
  }));
  return { statuses, missing: statuses.filter((s) => !s.status).map((s) => s.channel) };
}

/**
 * Is today's article a long cut? `sun` = Sundays. `alternate` = every other day, the experiment that compares the
 * two lengths (the manifest keeps `profile: 'long'`, so the published videos can be split by length).
 */
export function isLongCutDay(env, todayIso) {
  const rule = env?.SOCIAL_LONG_CUT_WEEKDAY;
  if (rule === 'sun') return isoWeekday(todayIso) === 7;
  return rule === 'alternate' && (Date.parse(`${todayIso}T00:00:00Z`) / 86_400_000) % 2 === 0;
}

/**
 * A live long cut that was not born falls back to the standard article, so the experiment never costs the day's
 * video. A dry rehearsal keeps failing: it exists to show what is wrong with the long one.
 */
function standardFallback({ kind, live, deps, todayIso, stage, log }) {
  if (kind !== 'article' || !live || stage.stop?.status !== 'failed' || !isLongCutDay(deps.env, todayIso)) return null;
  log(`↩️  ${kind}: il taglio lungo non è nato (${stage.stop.reason}), costruisco quello standard`);
  // its own folder: the failed long cut stays on disk for the experiment's review
  return { ...deps, outSuffix: '-standard', env: { ...deps.env, SOCIAL_LONG_CUT_WEEKDAY: 'off' } };
}

// ───────────────────────── script per kind ─────────────────────────

async function scriptForArticle({ deps, day, todayIso, now, log }) {
  const candidates = await deps.article.candidates(day);
  if (!candidates?.length) throw new Error(`nessun dato GA4 per ${day}: nessun articolo candidato`);
  const recent = usedSources(deps, 'article', now, day);
  for (const slug of (await deps.article.superseded?.(todayIso)) ?? []) recent.add(slug);
  // An article whose script was rejected goes behind the ones not tried yet. The passes of 24, 26 and 28 December asked
  // for the same three articles five to seven times each, and every one of them ended without a video.
  const rejected = new Set((await deps.article.rejected?.(todayIso)) ?? []);
  const ranked = [...candidates.filter((c) => !rejected.has(c.slug)), ...candidates.filter((c) => rejected.has(c.slug))];
  const remember = async (outcome) => {
    if (outcome.superseded?.length) await deps.article.rememberSuperseded?.(outcome.superseded, todayIso);
    if (outcome.rejected?.length) await deps.article.rememberRejected?.(outcome.rejected, todayIso);
  };
  const profile = isLongCutDay(deps.env, todayIso) ? 'long' : 'standard';
  const result = await buildArticleScript({
    candidates: ranked,
    recent,
    day,
    // the run date: the writer and the reviewer are told it, and a past deadline told as current stops the article
    today: todayIso,
    profile,
    fetchSource: deps.article.fetchSource,
    topSearchQuery: deps.article.topSearchQuery,
    generate: deps.article.generate,
    verify: deps.article.verify,
    screen: deps.article.screen,
    prompt: profile === 'long' ? undefined : deps.article.prompt,
    // the day's ceiling of model calls (writer + reviewer); absent = the default of buildArticleScript
    maxModelCalls: deps.article.maxModelCalls,
    log,
  }).catch(async (error) => {
    await remember(error);
    throw error;
  });
  await remember(result);
  const pick = result.pick;
  return {
    script: result.script,
    attempts: result.attempts,
    meaning: result.meaning,
    sourceText: result.source.text,
    rewriteForDuration: result.rewriteForDuration,
    allowedNumbers: [],
    ledgerItems: [{ id: pick.slug, url: `${SITE_URL}${pick.path}/`, views: pick.views }],
    lines: [],
  };
}

async function scriptForJob({ deps, day, now, log }) {
  const candidates = await deps.job.candidates(day);
  if (!candidates?.length) throw new Error(`nessuna offerta candidata per ${day}`);
  const recent = usedSources(deps, 'job', now, day);
  const items = [];
  let skipped = 0;
  for (const pick of candidates) {
    if (items.length >= JOB_VIDEO_SIZE) break;
    if (recent.has(pick.slug)) { skipped += 1; continue; }
    const described = describeJob(pick, deps.job.record(pick.slug));
    if (described) items.push(described);
  }
  if (skipped) log(`↪️  job: saltate ${skipped} offerte già usate`);
  if (items.length < 3) throw new Error(`servono almeno 3 offerte non ancora usate (trovate ${items.length})`);
  const input = { items, day, viewsSource: deps.job.viewsSource, discovery: deps.discovery === true };
  const built = buildJobScript(input);
  return {
    script: built.script,
    shorten: (maxSpokenWords) => buildJobScript({ ...input, maxSpokenWords }).script,
    sourceText: built.factsSheet,
    allowedNumbers: built.allowedNumbers,
    ledgerItems: items.map((i) => ({ id: i.slug, url: `${SITE_URL}${i.path}/`, views: i.views })),
    lines: items.slice(0, 5).map((i, n) => `${n + 1}. ${i.shownRole}${i.shownCompany ? ` — ${i.shownCompany}` : ''}`),
  };
}

async function scriptForBorder({ deps, todayIso }) {
  const week = await deps.border.week(todayIso);
  const built = buildBorderScript({ ...week, discovery: deps.discovery === true });
  return {
    script: built.script,
    sourceText: built.factsSheet,
    allowedNumbers: built.allowedNumbers,
    ledgerItems: [{ id: week.weekStart, url: `${SITE_URL}${week.pagePath(week.hourly[0].slug)}` }],
    lines: built.rows.map((r, n) => `${n + 1}. ${week.displayName(r.slug).replace(/\s*\([^)]*\)/u, '')} — ${String(r.worst.hour).padStart(2, '0')}:00, ${r.worst.avg < 1 ? '< 1' : Math.round(r.worst.avg)} min`),
  };
}

const SCRIPT_BUILDERS = Object.freeze({ article: scriptForArticle, job: scriptForJob, border: scriptForBorder });

/** Deterministic scripts are checked here with the same blocking validator as the model's. */
function checkScript(kind, built) {
  if (kind === 'article') return { ok: true, errors: [] }; // already validated inside buildArticleScript
  const structure = validateScriptStructure(built.script);
  const facts = validateScriptFacts(built.script, built.sourceText, { allowedNumbers: built.allowedNumbers });
  return { ok: structure.ok && facts.ok, errors: [...structure.errors, ...facts.errors] };
}

// ───────────────────────── one content, in three stages ─────────────────────────
//
//   prepare   slot status, recovery from a saved video, voice guard, the SCRIPT   (the article waits for the network)
//   build     the kit makes the video                                              (Chrome, ffmpeg and the voice: CPU)
//   deliver   upload, queue entries, record                                        (in the planned order)
//
// runExplainer overlaps them: the article's script is written while the video of another content is built, one kit
// build at a time, and the contents are delivered in the planned order. runKind chains the three for one content.

/** The measured seconds when only duration and its related card-motion check failed. */
function retryableDurationFailure(error) {
  const blocking = error?.qa?.checks?.filter((check) => !check.ok && !check.advisory) ?? [];
  const duration = blocking.filter((check) => check.name === 'durata');
  const retryable = new Set(['durata', 'card: movimento e riempimento']);
  if (duration.length !== 1 || blocking.some((check) => !retryable.has(check.name))) return null;
  return Number.isFinite(duration[0].value) ? duration[0].value : null;
}

/**
 * The word cap only estimates the spoken length: long role names and acronyms are read slower, so the measured
 * duration says how many words fit. Null when there is nothing to retry.
 */
function shorterScript(built, seconds) {
  if (!built.shorten) return null;
  const limit = VIDEO_LIMITS.storyMaxSeconds;
  if (!(seconds > limit)) return null;
  const words = scriptWordCount(built.script);
  const shorter = built.shorten(Math.floor((words * (limit - 1)) / seconds));
  return scriptWordCount(shorter) < words ? shorter : null;
}

/** A stage that stops the content: the result the caller reports. */
const stop = (result) => ({ stop: result });

async function prepareKind({ kind, day, todayIso, live, deps, now, log }) {
  const slotDay = kind === 'border' ? deps.border.weekStart(todayIso) : day;
  const base = { kind, slotDay };
  const { statuses, missing } = slotStatuses(deps, { kind, slotDay });
  // A dry run builds regardless of the queue (it is only a proof); a live run
  // never builds twice for a slot that both channels already have.
  if (live && missing.length === 0) {
    const why = statuses.map((s) => `${s.channel}: ${s.status === 'published' ? 'già pubblicato' : 'già in coda'}`).join(', ');
    log(`ℹ️  ${kind}-${slotDay}: niente da fare (${why})`);
    return stop({ ...base, status: 'skipped', reason: why });
  }

  // A slot that already has its video (queued or published on one platform, or built and not yet queued) is filled
  // from THAT video: same url, same sha256, same script. A second build would be a different video and, for an
  // article, possibly a different article.
  const manifest = live ? deps.manifest?.load?.(kind, slotDay) : null;
  const reusable = manifest ? Object.values(manifest.urls ?? {}).find((u) => u?.video && u?.cover) : null;
  if (live && manifest && reusable) {
    // The robot refuses a channel whose ledger already holds one of these rows. A new video is built only when NO
    // channel has the slot: next to a video that is out or queued elsewhere it would be a second, different one.
    const rows = (manifest.ledgerItems ?? []).map((item) => ({ kind, id: item.id }));
    const open = missing.filter((channel) => !alreadyPosted(deps.ledger(channel), rows));
    if (open.length) return { reuse: { base, kind, slotDay, manifest, reusable, missing: open, deps, now, log } };
    if (missing.length < CHANNELS.length) {
      const why = `${missing.join(' e ')}: il video dello slot contiene contenuti già pubblicati lì`;
      log(`ℹ️  ${kind}-${slotDay}: niente da fare (${why})`);
      return stop({ ...base, status: 'skipped', reason: why });
    }
  }
  // The same rule without a saved video: a refused entry still queued on an open channel, beside a covered one.
  const stuck = missing.some((channel) => (deps.queue(channel)?.pending ?? []).some((entry) => entry.id === `${kind}-${slotDay}`));
  if (live && stuck && missing.length < CHANNELS.length) {
    const why = `${missing.join(' e ')}: voce in coda con contenuti già pubblicati lì, slot coperto sull'altro canale`;
    log(`ℹ️  ${kind}-${slotDay}: niente da fare (${why})`);
    return stop({ ...base, status: 'skipped', reason: why });
  }

  // Level 1 of the voice guard: no real voice provider, nothing is built (not even the script: no model call is spent)
  const voiceProblem = voiceProviderProblem({ provider: deps.voice?.provider, allowFixture: deps.voice?.allowFixture === true, live: deps.voice?.live === true || live });
  if (voiceProblem) {
    log(`✖ ${kind}-${slotDay}: ${voiceProblem}`);
    return stop({ ...base, status: 'failed', reason: `voce: ${voiceProblem}`, errors: [voiceProblem] });
  }

  let built;
  try {
    built = await SCRIPT_BUILDERS[kind]({ deps, day, todayIso, now, log });
  } catch (error) {
    log(`✖ ${kind}-${slotDay}: copione non generato: ${error.message}`);
    return stop({ ...base, status: 'failed', reason: `copione: ${error.message}`, errors: [error.message], attempts: error.attempts });
  }
  const verdict = checkScript(kind, built);
  if (!verdict.ok) {
    log(`✖ ${kind}-${slotDay}: copione non valido:\n   ${verdict.errors.join('\n   ')}`);
    return stop({ ...base, status: 'failed', reason: 'copione non valido', errors: verdict.errors });
  }
  return { ctx: { base, kind, slotDay, built, missing, deps, live, now, log } };
}

function longDurationProblem(durationMs) {
  const { min, max } = VIDEO_LIMITS.longProfile.durationSec;
  return Number.isSafeInteger(durationMs) && durationMs >= min * 1000 && durationMs <= max * 1000
    ? null
    : `durata profilo long fuori intervallo ${min}–${max} s`;
}

/** An estimate from actual aligned Cedar audio, with one second of margin at either end. */
export function cedarLongRewriteRange(words, seconds) {
  const { min: minSeconds, max: maxSeconds } = VIDEO_LIMITS.longProfile.durationSec;
  if (!Number.isSafeInteger(words) || !Number.isFinite(seconds) || seconds <= maxSeconds) return null;
  const wordsPerSecond = words / seconds;
  const min = Math.max(ARTICLE_WORDS.min, Math.ceil(wordsPerSecond * (minSeconds + 1)));
  const max = Math.min(words - 1, Math.floor(wordsPerSecond * (maxSeconds - 1)));
  if (min > max) return null;
  const target = Math.min(max, Math.max(min, Math.round(wordsPerSecond * ((minSeconds + maxSeconds) / 2))));
  return { min, max, target };
}

/** The same estimate for a standard article that came out longer than a story: the kit's own word floor still holds. */
export function storyRewriteRange(words, seconds) {
  const { storyMaxSeconds: limit, spokenWords } = VIDEO_LIMITS;
  if (!Number.isSafeInteger(words) || !Number.isFinite(seconds) || seconds <= limit) return null;
  const max = Math.min(words - 1, Math.floor((words * (limit - 1)) / seconds));
  const min = spokenWords.min;
  return min > max ? null : { min, max, target: Math.round((min + max) / 2) };
}

async function buildKindVideo({ ctx, outRoot }) {
  const { base, kind, slotDay, built, deps, live, log } = ctx;
  const outDir = path.join(outRoot, `${kind}-${slotDay}${deps.outSuffix ?? ''}`);
  let video;
  try {
    const kit = await deps.loadKit();
    const kitCheck = kit.validateExplainerScript?.(built.script);
    if (kitCheck && kitCheck.ok === false) {
      const details = (Array.isArray(kitCheck.errors) ? kitCheck.errors : []).slice(0, 5).map((error) => {
        const match = typeof error === 'string' && /^(scenes\[\d{1,2}\]\.(?:say|show\.items\[\d{1,2}\]\.subtitle|show\.lines\[\d{1,2}\])): (caratteri di controllo non ammessi|niente markup nel testo)$/.exec(error);
        return match ? `${match[1]}: ${match[2]}` : 'violazione del kit non classificata';
      });
      const reason = `il kit video rifiuta il copione: ${details.join('; ') || 'violazione del kit non classificata'}`;
      log(`✖ ${kind}-${slotDay}: ${reason}`);
      return stop({ ...base, status: 'failed', reason, errors: kitCheck.errors });
    }
    // the kit reads the voice provider (SOCIAL_EXPLAINER_VOICE_PROVIDER) from the SAME environment the guard checked
    const build = (longWordRange) => kit.buildExplainer(built.script, {
      outDir, synthesize: kit.synthesizeExplainerVoice, log,
      ...(deps.env ? { env: deps.env } : {}),
      ...(longWordRange ? { longWordRange } : {}),
    });
    let shorter;
    // an article has no deterministic cut: its writer condenses the same script once, from the measured seconds
    const condensed = async (seconds) => {
      const range = built.script.profile === 'long' || !built.rewriteForDuration
        ? null
        : storyRewriteRange(scriptWordCount(built.script), seconds);
      if (!range) return null;
      log(`✂️  ${kind}-${slotDay}: ${seconds.toFixed(2)} s, riscrivo per ${range.min}–${range.max} parole`);
      return built.rewriteForDuration({ range, seconds });
    };
    const tooLong = async (seconds) => {
      const cut = shorterScript(built, seconds);
      return cut ? { script: cut } : condensed(seconds);
    };
    try {
      video = await build();
      // the kit allows a second more than a story does
      shorter = (deps.storyMode ?? 'off') === 'off' ? null : await tooLong(video.durationMs / 1000);
    } catch (error) {
      const range = built.script.profile === 'long' && error.code === 'CEDAR_LONG_DURATION'
        ? cedarLongRewriteRange(scriptWordCount(built.script), error.durationSec)
        : null;
      if (range && built.rewriteForDuration) {
        log(`✂️  ${kind}-${slotDay}: Cedar long ${error.durationSec.toFixed(2)} s, riscrivo per ${range.min}–${range.max} parole`);
        const rewritten = await built.rewriteForDuration({ range, seconds: error.durationSec });
        const check = kit.validateExplainerScript?.(rewritten.script, { longWordRange: range });
        if (check?.ok === false) throw new Error('il kit video rifiuta il copione riscritto');
        Object.assign(built, rewritten);
        video = await build(range);
      } else {
        shorter = await tooLong(retryableDurationFailure(error));
        if (!shorter) throw error;
      }
    }
    if (shorter) {
      log(`✂️  ${kind}-${slotDay}: troppo lungo, rimonto con ${scriptWordCount(shorter.script)} parole invece di ${scriptWordCount(built.script)}`);
      Object.assign(built, shorter);
      video = await build();
    }
  } catch (error) {
    log(`✖ ${kind}-${slotDay}: video non costruito: ${error.message}`);
    return stop({ ...base, status: 'failed', reason: `video: ${error.message}`, errors: [error.message] });
  }
  // Level 2: validate the actual provider, re-transcription and disclosure before any upload.
  const refused = videoProblems(video, { allowFixture: deps.voice?.allowFixture === true, env: deps.env });
  if (refused.length) {
    const reason = `video senza voce verificata: ${refused.join('; ')}`;
    log(`✖ ${kind}-${slotDay}: ${reason}`);
    await deps.saveArtifacts?.({ outDir, script: built.script, video, attempts: built.attempts, meaning: built.meaning });
    return stop({ ...base, status: 'failed', reason, errors: refused });
  }
  const storyMode = deps.storyMode ?? 'off';
  const durationProblem = built.script.profile === 'long'
    ? longDurationProblem(video.durationMs)
    : storyMode !== 'off' && video.durationMs > VIDEO_LIMITS.storyMaxSeconds * 1000
      ? `dura ${(video.durationMs / 1000).toFixed(1)} s, oltre i ${VIDEO_LIMITS.storyMaxSeconds} s di una storia`
      : null;
  if (durationProblem) {
    const reason = `video: ${durationProblem}`;
    log(`✖ ${kind}-${slotDay}: ${reason}`);
    await deps.saveArtifacts?.({ outDir, script: built.script, video, attempts: built.attempts, meaning: built.meaning });
    return stop({ ...base, status: 'failed', reason, errors: [reason] });
  }
  const captions = Object.fromEntries(CHANNELS.map((channel) => [channel, buildExplainerCaption({
    channel, script: built.script, lines: built.lines, aiDisclosureInVideo: video.aiDisclosureInVideo,
  })]));
  await deps.saveArtifacts?.({ outDir, script: built.script, video, attempts: built.attempts, meaning: built.meaning, ...(!live ? { captions } : {}) });
  log(`🎬 ${kind}-${slotDay}: ${video.durationMs} ms, ${video.bytes} byte, voce ${video.voice?.id ?? video.voice ?? '?'}`);
  return { video, outDir, captions };
}

async function deliverKind({ ctx, video, outDir, captions, now }) {
  const { base, kind, slotDay, built, missing, deps, live, log } = ctx;
  const storyMode = deps.storyMode ?? 'off';
  if (!live) return { ...base, status: 'built', outDir, video, script: built.script };
  const isLong = built.script.profile === 'long';

  const channels = [];
  // how this video was made (kit, voice and direction, hook, outcome of the checks): null where the kit says nothing
  const trace = explainerTrace({ video, script: built.script });
  const record = {
    version: 1,
    kind,
    slotDay,
    builtAt: new Date(now).toISOString(),
    script: built.script,
    ledgerItems: built.ledgerItems,
    lines: built.lines ?? [],
    video: { bytes: video.bytes, sha256: video.sha256, durationMs: video.durationMs, width: video.width, height: video.height },
    trace,
    ...(isLong ? { profile: 'long' } : storyMode !== 'off' ? { story: true } : {}),
    aiDisclosureInVideo: trace.aiDisclosureInVideo,
    // the verdicts of the meaning check (articles only): what the source says about every claim of the video
    ...(built.meaning ? { meaning: built.meaning } : {}),
    urls: {},
  };
  try {
    const cover = await deps.toJpeg(video.coverPath);
    for (const channel of missing) {
      const keyPrefix = `${kind}-${slotDay}`;
      const videoUrl = await deps.uploadVideo(video.videoPath, { channel, keyPrefix });
      const coverUrl = await deps.uploadCover(cover, { channel, keyPrefix });
      if (!videoUrl || !coverUrl) throw new Error(`upload su R2 non riuscito per ${channel}`);
      // written before the queue entry: a failure from here on is recovered with this very video
      record.urls[channel] = { video: videoUrl, cover: coverUrl };
      deps.manifest?.save?.(record);
      const ledgerEntries = buildExplainerLedgerEntries({ channel, kind, day: slotDay, items: built.ledgerItems, trace });
      const entry = buildExplainerQueueEntry({
        channel,
        kind,
        day: slotDay,
        caption: captions[channel],
        coverUrl,
        video: {
          url: videoUrl, bytes: video.bytes, sha256: video.sha256, durationMs: video.durationMs, width: video.width, height: video.height,
        },
        ledgerEntries,
        trace,
        story: !isLong && storyMode === 'live',
        now,
      });
      deps.enqueue(channel, isLong ? { ...entry, profile: 'long' } : entry, now);
      channels.push(channel);
    }
  } catch (error) {
    log(`✖ ${kind}-${slotDay}: consegna in coda non riuscita: ${error.message}`);
    return { ...base, status: 'failed', reason: `coda: ${error.message}`, errors: [error.message], channels };
  }
  log(`✅ ${kind}-${slotDay}: in coda su ${channels.join(' e ')} (${EXPLAINER_VARIANT})`);
  return { ...base, status: 'queued', channels, outDir };
}

/** A stage that threw something nobody planned for: one failed content, never a stopped run. */
const unexpected = (kind, slotDay, error, log) => {
  log(`✖ ${kind}-${slotDay}: errore imprevisto: ${error?.message ?? error}`);
  return { kind, slotDay, status: 'failed', reason: `imprevisto: ${error?.message ?? error}`, errors: [String(error?.message ?? error)] };
};

/**
 * @returns {Promise<{ kind: string, slotDay: string, status: 'queued'|'built'|'skipped'|'failed',
 *   reason?: string, channels?: string[], outDir?: string, errors?: string[], attempts?: object[] }>}
 */
export async function runKind({ kind, day, todayIso, live, outRoot, deps, now = Date.now(), log = () => {} }) {
  const prepared = await prepareKind({ kind, day, todayIso, live, deps, now, log });
  if (prepared.reuse) return reuseVideo(prepared.reuse);
  const built = prepared.stop ? { stop: prepared.stop } : await buildKindVideo({ ctx: prepared.ctx, outRoot });
  const standard = standardFallback({ kind, live, deps, todayIso, stage: built, log });
  if (standard) return runKind({ kind, day, todayIso, live, outRoot, deps: standard, now, log });
  if (built.stop) return built.stop;
  return deliverKind({ ctx: prepared.ctx, video: built.video, outDir: built.outDir, captions: built.captions, now });
}

/** Fill the platforms that miss a slot from the video the slot already has. */
async function reuseVideo({ base, kind, slotDay, manifest, reusable, missing, deps, now, log }) {
  const isLong = manifest.profile === 'long' || manifest.script?.profile === 'long';
  if (isLong) {
    const problem = kind !== 'article' || manifest.profile !== 'long' || manifest.script?.profile !== 'long' || manifest.story === true
      ? 'manifest long incoerente con articolo, copione o storia'
      : longDurationProblem(manifest.video?.durationMs);
    if (problem) {
      log(`✖ ${kind}-${slotDay}: ${problem}`);
      return { ...base, status: 'failed', reason: problem, errors: [problem] };
    }
  }
  const channels = [];
  try {
    for (const channel of missing) {
      const urls = manifest.urls[channel]?.video && manifest.urls[channel]?.cover ? manifest.urls[channel] : reusable;
      const entry = buildExplainerQueueEntry({
        channel,
        kind,
        day: slotDay,
        caption: buildExplainerCaption({
          channel, script: manifest.script, lines: manifest.lines, aiDisclosureInVideo: manifest.trace?.aiDisclosureInVideo,
        }),
        coverUrl: urls.cover,
        video: { url: urls.video, ...manifest.video },
        ledgerEntries: buildExplainerLedgerEntries({ channel, kind, day: slotDay, items: manifest.ledgerItems, trace: manifest.trace ?? null }),
        trace: manifest.trace ?? null,
        story: !isLong && deps.storyMode === 'live',
        now,
      });
      deps.enqueue(channel, isLong ? { ...entry, profile: 'long' } : entry, now);
      channels.push(channel);
    }
  } catch (error) {
    log(`✖ ${kind}-${slotDay}: consegna in coda non riuscita: ${error.message}`);
    return { ...base, status: 'failed', reason: `coda: ${error.message}`, errors: [error.message], channels };
  }
  log(`♻️  ${kind}-${slotDay}: lo stesso video (${String(manifest.video.sha256).slice(0, 12)}) in coda su ${channels.join(' e ')}`);
  return { ...base, status: 'queued', channels, reused: true, sha256: manifest.video.sha256 };
}

// ───────────────────────── the run ─────────────────────────

/**
 * @param {{ mode: 'off'|'dry'|'live', dryRun?: boolean, only?: string|null, day: string,
 *   todayIso: string, outRoot: string, deps: object, now?: number, log?: Function }} opts
 *   `day` is the GA4 report day (article/job); `todayIso` the run date (border week, Monday rule).
 *
 * The contents are PREPARED together (the article's script waits for the network and the model, the job's and the
 * border's are instant), BUILT one at a time as soon as each script is ready (the kit takes the CPU: Chrome, ffmpeg
 * and the voice), and DELIVERED in the planned order, so the queue order is the one of the cadence. An error in one
 * content is that content's failure, never the run's.
 */
export async function runExplainer({ mode, dryRun = false, only = null, day, todayIso, outRoot, deps, now = Date.now(), log = console.log }) {
  const live = mode === 'live' && !dryRun;
  const kinds = plannedKinds({ todayIso, only });
  log(`─── Explainer video — day ${day}, oggi ${todayIso}, contenuti: ${kinds.join(', ')} — ${live ? 'LIVE (in coda)' : 'prova, solo artifact'} ───`);
  const slotOf = (kind) => (kind === 'border' ? deps.border.weekStart(todayIso) : day);

  const prepared = kinds.map((kind) => prepareKind({ kind, day, todayIso, live, deps, now, log })
    .catch((error) => stop(unexpected(kind, slotOf(kind), error, log))));

  // one kit build at a time: the next waits for the previous, whoever is ready first goes first
  let kitFree = Promise.resolve();
  const build = async (kind, stage) => {
    if (stage.stop || stage.reuse) return stage;
    const turn = kitFree;
    let release;
    kitFree = new Promise((resolve) => { release = resolve; });
    await turn;
    try {
      const result = await buildKindVideo({ ctx: stage.ctx, outRoot });
      return result.stop ? result : { ...stage, ...result };
    } catch (error) {
      return stop(unexpected(kind, stage.ctx.slotDay, error, log));
    } finally {
      release();
    }
  };
  const built = kinds.map((kind, index) => prepared[index].then(async (stage) => {
    const first = await build(kind, stage);
    const standard = standardFallback({ kind, live, deps, todayIso, stage: first, log });
    if (!standard) return first;
    const again = await prepareKind({ kind, day, todayIso, live, deps: standard, now, log })
      .catch((error) => stop(unexpected(kind, slotOf(kind), error, log)));
    return build(kind, again);
  }));

  const results = [];
  for (let index = 0; index < kinds.length; index += 1) {
    // eslint-disable-next-line no-await-in-loop -- delivered in the planned order
    const stage = await built[index];
    if (stage.stop) { results.push(stage.stop); continue; }
    try {
      // eslint-disable-next-line no-await-in-loop
      results.push(stage.reuse ? await reuseVideo(stage.reuse) : await deliverKind({ ctx: stage.ctx, video: stage.video, outDir: stage.outDir, captions: stage.captions, now }));
    } catch (error) {
      results.push(unexpected(kinds[index], slotOf(kinds[index]), error, log));
    }
  }
  const failed = results.filter((r) => r.status === 'failed');
  if (live) {
    if (failed.length) {
      await deps.alarm?.raise?.({ title: ALARM_TITLE, results: failed });
    } else {
      await deps.alarm?.resolve?.({ title: ALARM_TITLE });
    }
  }
  return { live, results, failed, ok: failed.length === 0 };
}
