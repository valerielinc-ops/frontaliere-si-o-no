#!/usr/bin/env node
/**
 * post-social-explainer.mjs — builds the day's explainer videos once and queues
 * each on Instagram (Reel) and TikTok for the social robot.
 *
 *   npx tsx scripts/post-social-explainer.mjs [--only=article,job,border]
 *       [--date=YYYY-MM-DD]   report day of the GA4 ranking (default: yesterday, Zurich)
 *       [--dry-run]           build only, no R2 upload, no queue entry
 *       [--out=<dir>]         where mp4, cover, script and attempts are written
 *
 * Always via `npx tsx`: the `border` content reads the crossing names from
 * build-plugins/borderWaitData.ts, like post-to-instagram.mjs --only=border.
 *
 * What it does in each SOCIAL_EXPLAINER_MODE (scripts/lib/social-explainer-mode.mjs):
 *   off   scheduled run: exits at once. Manual run: a dry run.
 *   dry   builds, never queues.
 *   live  builds, uploads to R2, queues on both platforms; a content that
 *         cannot be built raises ONE deduplicated issue and the run fails (the
 *         recovery pass retries). It never falls back to slides.
 *
 * The orchestration is scripts/lib/social-explainer-run.mjs; this file only
 * connects it to GA4, the corpus API, the model router, the video kit, R2 and
 * the queue files.
 */
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ARTICLES_API_BASE } from './lib/articles-api-base.mjs';
import { articleBodyApiPath } from './lib/tiktok-answer-format.mjs';
import { previousReportDay, rankCandidates } from './lib/daily-top-content.mjs';
import { computeWeekWindow } from './lib/border-wait-ranking.mjs';
import { fetchGa4PageReport } from './lib/ga4-service-account.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { loadJobIndex, loadJobSections, loadLedger } from './lib/social-post-utils.mjs';
import { enqueuePost, ledgerPathFor, loadQueue, queuePathFor } from './lib/social-publish-queue.mjs';
import { uploadCarouselSlides, uploadCarouselVideo } from './lib/social-carousel-upload.mjs';
import { isScheduledTrigger, resolveSocialExplainerMode, resolveSocialStoryMode } from './lib/social-explainer-mode.mjs';
import { topSearchQuery } from './gsc-page-query-export.mjs';
import { buildArticleSource, loadArticlePrompt } from './lib/social-explainer-script-article.mjs';
import { ALARM_TITLE, addDays, runExplainer } from './lib/social-explainer-run.mjs';
import { createModelCaller } from './lib/social-explainer-model-calls.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
export const KIT_DIR = path.join(ROOT, 'scripts', 'social-video');
const USER_AGENT = 'frontaliereticino-social-explainer/1.0 (+https://frontaliereticino.ch)';
const WORKFLOW_NAME = 'Social Explainer Video';

// Preserve GA4's ordering exactly when the experiment is disabled.
export function rankSocialTopics(candidates, topics, configuredWeight) {
  const weight = Number(configuredWeight);
  if (!Number.isFinite(weight) || weight <= 0 || !Array.isArray(topics) || !topics.length) return candidates;
  const tokens = (text) => new Set(String(text ?? '').toLocaleLowerCase('it')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[a-z0-9]{4,}/g) ?? []);
  const signals = topics.map((topic) => ({
    words: tokens(topic.argomento),
    performance: Math.max(0, Math.min(100, Number(topic.punteggioPerformance) || 0)) / 100,
  }));
  const maxViews = Math.max(...candidates.map((candidate) => candidate.views), 1);
  return candidates.map((candidate, index) => {
    const words = tokens(`${candidate.title} ${candidate.slug.replace(/-/g, ' ')}`);
    const social = Math.max(0, ...signals.map(({ words: topicWords, performance }) => {
      const overlap = [...topicWords].filter((word) => words.has(word)).length;
      return topicWords.size ? (overlap / topicWords.size) * performance : 0;
    }));
    return { candidate, index, score: candidate.views / maxViews + Math.min(weight, 1) * social };
  }).sort((a, b) => b.score - a.score || a.index - b.index).map(({ candidate }) => candidate);
}

/** Parse `--flag` and `--flag=value`. */
export function parseArgs(argv) {
  const get = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? null;
  return {
    only: get('only'),
    date: get('date'),
    out: get('out'),
    dryRun: argv.includes('--dry-run'),
    // a synthetic voice, for a local look at the layout only: refused whenever SOCIAL_EXPLAINER_LIVE=true
    allowFixtureVoice: argv.includes('--allow-fixture-voice'),
  };
}

/**
 * The video kit (PR scripts/social-video), imported on demand: the pipeline and
 * its tests need nothing from it until a video is really built.
 */
export async function loadVideoKit(kitDir = KIT_DIR) {
  const imp = (rel) => import(pathToFileURL(path.join(kitDir, rel)).href);
  let build; let schema; let tts;
  try {
    [build, schema, tts] = await Promise.all([imp('build-explainer.mjs'), imp('lib/script-schema.mjs'), imp('lib/tts.mjs')]);
  } catch (error) {
    throw new Error(`kit video non disponibile in scripts/social-video (${String(error.message).split('\n')[0]}): installa le dipendenze con «npm ci --prefix scripts/social-video»`);
  }
  return {
    buildExplainer: build.buildExplainer,
    validateExplainerScript: schema.validateExplainerScript,
    synthesizeExplainerVoice: tts.synthesizeExplainerVoice,
  };
}

/**
 * Publication and update dates of the published articles (`articles.json`, one request for the whole run): the video
 * says «today», so the article's age is an input of the script. Absent (the index cannot be read) = unknown dates, and
 * the checks that need them say so instead of guessing.
 */
let articleDatesPromise = null;
export function loadArticleDates({ fetchImpl = fetch, base = ARTICLES_API_BASE } = {}) {
  articleDatesPromise ??= (async () => {
    try {
      const response = await fetchImpl(`${base}/articles.json`, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
      if (!response.ok) return new Map();
      const list = await response.json();
      const entries = Array.isArray(list) ? list : Object.values(list?.articles ?? {});
      return new Map(entries.filter((e) => e?.id).map((e) => [String(e.id), { publishedAt: String(e.date ?? '').slice(0, 10) || null, updatedAt: String(e.updatedAt ?? '').slice(0, 10) || null }]));
    } catch {
      return new Map();
    }
  })();
  return articleDatesPromise;
}
/** Test seam: forget the dates read in this process. */
export function resetArticleDates() { articleDatesPromise = null; }

export async function fetchArticleSource(pick) {
  const apiPath = articleBodyApiPath(pick.path);
  if (!apiPath) return null;
  const response = await fetch(`${ARTICLES_API_BASE}/${apiPath}`, {
    headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return null;
  const source = buildArticleSource(await response.json());
  if (!source) return null;
  const id = String(pick.path || '').split('/').filter(Boolean)[1];
  const dates = (await loadArticleDates()).get(id);
  return { ...source, publishedAt: dates?.publishedAt ?? null, updatedAt: dates?.updatedAt ?? null };
}

/**
 * The model call of the article scripts: the project router, Codex first, behind its own budget, with a time limit per
 * call and for the whole script (social-explainer-model-calls.mjs).
 */
export function makeArticleGenerator({ day, env = process.env, log = console.log, load = () => import('./lib/ai-models.mjs'), reserve = null, now = Date.now, limits } = {}) {
  let codexAllowed = null;
  let caller = null;
  return async function generate(messages, meta = {}) {
    const { callLLM, AI_MODELS } = await load();
    if (codexAllowed === null) {
      try {
        const doReserve = reserve || (async (args) => {
          const { getFirestoreDb } = await import('./lib/firestore-admin.mjs');
          const { reserveSocialExplainerCodexInvocation } = await import('./lib/social-copy-invocation-limit.mjs');
          return reserveSocialExplainerCodexInvocation({ db: await getFirestoreDb(), ...args });
        });
        const verdict = await doReserve({ invocationId: `${env.GITHUB_REPOSITORY || 'local'}/explainer-article/${day}` });
        codexAllowed = verdict?.allowed === true;
        log(codexAllowed ? `ℹ️  budget Codex: ${verdict.count}/${verdict.limit} nei 7 giorni` : `⚠️  budget Codex esaurito (${verdict.count}/${verdict.limit}): uso le riserve del router`);
      } catch (error) {
        codexAllowed = false;
        log(`⚠️  budget Codex non verificabile (${String(error.message).slice(0, 120)}): uso le riserve del router`);
      }
    }
    caller ??= createModelCaller({ callLLM, codexModel: AI_MODELS.CODEX_CLI_PRIMARY, codexAllowed: () => codexAllowed === true, now, ...(limits ? { limits } : {}), log });
    return caller(messages, meta);
  };
}

const SUPERSEDED_ARTICLE_DAYS = 30;
/** A rejected script says little about the article for long: the writer and the checks change. */
const REJECTED_ARTICLE_DAYS = 7;

/** A versioned memory of articles, `{ slug: { day, motivo } }`, read and kept for `days` days. */
function articleMemory(file, days, log) {
  const read = (todayIso) => readRememberedArticles(file, days, todayIso, log);
  return {
    slugs: (todayIso) => read(todayIso).map(([slug]) => slug),
    remember: (list, todayIso) => {
      const entries = new Map(read(todayIso));
      for (const { slug, motivo } of list) entries.set(slug, { day: todayIso, motivo });
      const articles = Object.fromEntries([...entries.keys()].sort().map((slug) => [slug, entries.get(slug)]));
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify({ schemaVersion: 1, articles }, null, 2)}\n`);
    },
  };
}

function readRememberedArticles(file, days, todayIso, log) {
  const cutoff = addDays(todayIso, -days);
  try {
    const { schemaVersion, articles } = JSON.parse(readFileSync(file, 'utf8'));
    if (schemaVersion !== 1 || !articles || typeof articles !== 'object' || Array.isArray(articles)) {
      throw new Error('schema non valido');
    }
    return Object.entries(articles).filter(([, entry]) =>
      typeof entry?.day === 'string' && entry.day >= cutoff && entry.day <= todayIso);
  } catch (error) {
    log(`ℹ️  ${path.basename(file)} non disponibile (${error.code || error.message})`);
    return [];
  }
}

/** Real dependencies of the run. */
export function createDeps({ day, outRoot, env = process.env, log = console.log, root = ROOT, allowFixtureVoice = false } = {}) {
  const discovery = env.SOCIAL_EXPLAINER_SEARCH_MODE === 'on';
  const recordDir = path.join(root, 'data', 'social-explainer');
  const supersededArticles = articleMemory(path.join(recordDir, 'superseded-articles.json'), SUPERSEDED_ARTICLE_DAYS, log);
  const rejectedArticles = articleMemory(path.join(recordDir, 'rejected-articles.json'), REJECTED_ARTICLE_DAYS, log);
  const ledger = (channel) => loadLedger(ledgerPathFor(root, channel));
  const queue = (channel) => loadQueue(queuePathFor(root, channel));
  let ga4Rows;
  let jobIndex;
  // one request for the run even when the article and the job ask together (they are prepared at the same time)
  const rows = (reportDay) => (ga4Rows ??= fetchGa4PageReport(reportDay));
  return {
    // every video also as a story: off | dry | live (Remote Config SOCIAL_STORY_MODE, default off)
    storyMode: resolveSocialStoryMode(env),
    // the voice guard (social-explainer-voice-guard.mjs): a missing or `fixture` provider builds nothing
    env,
    voice: { provider: String(env.SOCIAL_EXPLAINER_VOICE_PROVIDER ?? '').trim().toLowerCase(), allowFixture: allowFixtureVoice, live: String(env.SOCIAL_EXPLAINER_LIVE ?? '') === 'true' },
    ledger,
    queue,
    enqueue: (channel, entry, now) => enqueuePost(queuePathFor(root, channel), entry, now),
    loadKit: () => loadVideoKit(),
    toJpeg: async (file) => {
      const { default: sharp } = await import('sharp');
      return sharp(file).jpeg({ quality: 90 }).toBuffer();
    },
    uploadVideo: (file, { channel, keyPrefix }) => uploadCarouselVideo(readFileSync(file), { channel, keyPrefix }),
    uploadCover: (buffer, { channel, keyPrefix }) => uploadCarouselSlides([buffer], { channel, keyPrefix })[0],
    saveArtifacts: ({ outDir, script, attempts, meaning, captions }) => {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(path.join(outDir, 'script.json'), `${JSON.stringify(script, null, 2)}\n`);
      if (captions) writeFileSync(path.join(outDir, 'captions.json'), `${JSON.stringify(captions, null, 2)}\n`);
      if (attempts) writeFileSync(path.join(outDir, 'attempts.json'), `${JSON.stringify(attempts, null, 2)}\n`);
      if (meaning) writeFileSync(path.join(outDir, 'meaning.json'), `${JSON.stringify(meaning, null, 2)}\n`);
    },
    discovery,
    article: {
      ...(discovery ? { topSearchQuery } : {}),
      prompt: loadArticlePrompt(),
      candidates: async (reportDay) => {
        const report = await rows(reportDay);
        if (!report) return [];
        const candidates = rankCandidates(report).articles;
        const weight = Number(env.SOCIAL_TOPIC_FEED_WEIGHT);
        if (!Number.isFinite(weight) || weight <= 0) return candidates;
        try {
          const topics = JSON.parse(readFileSync(path.join(root, 'data/social-reference-topics/feed.json'), 'utf8'));
          return rankSocialTopics(candidates, topics, weight);
        } catch {
          log('Feed argomenti social non disponibile, conservato ordine GA4');
          return candidates;
        }
      },
      fetchSource: fetchArticleSource,
      superseded: supersededArticles.slugs,
      rememberSuperseded: supersededArticles.remember,
      rejected: rejectedArticles.slugs,
      rememberRejected: rejectedArticles.remember,
      // ONE model closure: the question on the article's currency, the writer and the meaning reviewer share the
      // day's Codex reservation, and the run's call ceiling (MAX_MODEL_CALLS) counts them all
      ...(() => {
        const model = makeArticleGenerator({ day, env, log });
        return { generate: model, verify: model, screen: model };
      })(),
    },
    job: {
      // the report day is yesterday's GA4: the script may say «ieri»
      viewsSource: 'ga4-yesterday',
      candidates: async (reportDay) => {
        const report = await rows(reportDay);
        jobIndex ??= loadJobIndex();
        if (!report || jobIndex.size === 0) return [];
        return rankCandidates(report, { jobSections: loadJobSections(), isJobSlug: (slug) => jobIndex.has(slug) }).jobs;
      },
      record: (slug) => (jobIndex ??= loadJobIndex()).get(slug),
    },
    border: {
      weekStart: (todayIso) => computeWeekWindow(todayIso).weekStart,
      week: async (todayIso) => {
        const { buildHourlyRanking } = await import('./lib/social-explainer-border-hours.mjs');
        const { BORDER_WAIT_CROSSINGS, BORDER_CROSSING_DISPLAY, isTicinoCrossing, buildOggiPath } = await import('../build-plugins/borderWaitData.ts');
        const { weekStart, weekEnd } = computeWeekWindow(todayIso);
        // the peak hour of each Ticino crossing on working days, in Zurich time
        const hourly = buildHourlyRanking({
          historyDir: path.join(root, 'data', 'border-wait-history'),
          todayIso,
          include: (slug) => BORDER_WAIT_CROSSINGS.includes(slug) && isTicinoCrossing(slug),
        });
        return {
          hourly,
          weekStart,
          weekEnd,
          displayName: (slug) => BORDER_CROSSING_DISPLAY[slug] || slug,
          pagePath: (slug) => buildOggiPath('it', slug),
        };
      },
    },
    manifest: createManifestStore({ dir: recordDir }),
    alarm: createAlarm({ env, log }),
  };
}

/**
 * The record of a built video (script, hashes, R2 urls), one file per slot. The
 * recovery pass reads it to fill a missing platform with the SAME video, even
 * after the other platform's queue entry has been published and removed. Files
 * older than `keepDays` are dropped when a new one is written.
 */
export function createManifestStore({ dir, keepDays = 60 }) {
  const file = (kind, slotDay) => path.join(dir, `${kind}-${slotDay}.json`);
  return {
    load(kind, slotDay) {
      try { return JSON.parse(readFileSync(file(kind, slotDay), 'utf8')); } catch { return null; }
    },
    save(record) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file(record.kind, record.slotDay), `${JSON.stringify(record, null, 2)}\n`);
      const cutoff = Date.parse(record.slotDay) - keepDays * 86400000;
      for (const name of readdirSync(dir)) {
        const day = /(\d{4}-\d{2}-\d{2})\.json$/.exec(name)?.[1];
        if (day && Date.parse(day) < cutoff) rmSync(path.join(dir, name), { force: true });
      }
    },
  };
}

/**
 * The robot's alarm channel: one deduplicated GitHub issue with a stable title.
 * An issue really written is told to the workflow as the step output
 * `alarm=raised`: the last step of the workflow raises the same alarm for any
 * failed live run that did not get here (a crash before the alarm, a lost
 * queue push), and stays quiet when this one did.
 */
export function createAlarm({ env = process.env, log = console.log, load = () => import('./lib/github-issue-creator.mjs') } = {}) {
  const runUrl = env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
    ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    : null;
  if (env.GITHUB_REPOSITORY && !env.GH_REPO) env.GH_REPO = env.GITHUB_REPOSITORY;
  return {
    async raise({ title = ALARM_TITLE, results }) {
      const lines = results.map((r) => `- **${r.kind}-${r.slotDay}**: ${r.reason ?? 'errore'}${r.errors?.length ? `\n  - ${r.errors.slice(0, 5).join('\n  - ')}` : ''}`);
      const description = [
        '## Video explainer non generato',
        'Con `SOCIAL_EXPLAINER_MODE=live` le slide non sono un ripiego: il contenuto resta senza post finché il video non viene prodotto. Il passaggio di recupero del workflow riprova da solo.',
        '',
        ...lines,
        '',
        runUrl ? `**Run:** ${runUrl}` : '',
        '**Per tornare alle slide subito:** Remote Config `SOCIAL_EXPLAINER_MODE` → `off`.',
      ].filter((l) => l !== '').join('\n');
      try {
        const { createGithubIssue } = await load();
        const written = await createGithubIssue({ title, description, priority: 2, labels: ['Bug'], workflow: WORKFLOW_NAME, exactTitle: true });
        if (written?.persisted === true && env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, 'alarm=raised\n');
      } catch (error) {
        log(`⚠️  allarme non inviato: ${String(error.message).slice(0, 200)}`);
      }
    },
    async resolve({ title = ALARM_TITLE }) {
      try {
        const { resolveGithubIssue } = await load();
        resolveGithubIssue(title, { workflow: WORKFLOW_NAME, exactTitle: true });
      } catch (error) {
        log(`⚠️  allarme non chiuso: ${String(error.message).slice(0, 200)}`);
      }
    },
  };
}

/** The effective plan of this invocation from its environment and flags. */
export function resolveInvocation({ args, env = process.env, now = Date.now() }) {
  const mode = resolveSocialExplainerMode(env);
  const scheduled = isScheduledTrigger(env);
  const todayIso = env.TODAY_ISO || (args.date ? addDays(args.date, 1) : new Date(now).toISOString().slice(0, 10));
  return {
    mode,
    skip: scheduled && mode === 'off',
    // a manual run under `off` is only ever a proof; a live queue needs `live`
    dryRun: args.dryRun || mode !== 'live',
    day: args.date || previousReportDay(now),
    todayIso,
  };
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const plan = resolveInvocation({ args, env });
  if (plan.skip) {
    console.log('ℹ️  SOCIAL_EXPLAINER_MODE=off: i video explainer sono spenti, le slide restano come prima.');
    return 0;
  }
  if (args.allowFixtureVoice && String(env.SOCIAL_EXPLAINER_LIVE ?? '') === 'true') {
    console.error('✖ --allow-fixture-voice è rifiutato con SOCIAL_EXPLAINER_LIVE=true: in coda non entra mai una voce sintetica.');
    return 1;
  }
  const outRoot = path.resolve(args.out || path.join(env.RUNNER_TEMP || ROOT, 'social-explainer'));
  mkdirSync(outRoot, { recursive: true });
  const deps = createDeps({ day: plan.day, outRoot, env, allowFixtureVoice: args.allowFixtureVoice });
  const result = await runExplainer({
    mode: plan.mode,
    dryRun: plan.dryRun,
    only: args.only,
    day: plan.day,
    todayIso: plan.todayIso,
    outRoot,
    deps,
  });
  for (const r of result.results) console.log(`  ${r.status.padEnd(8)} ${r.kind}-${r.slotDay}${r.reason ? ` — ${r.reason}` : ''}`);
  return result.ok ? 0 : 1;
}

if (isInvokedDirectly(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(`✖ ${error?.stack || error}`);
    process.exitCode = 1;
  });
}
