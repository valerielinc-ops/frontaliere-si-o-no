/**
 * job-classifier.mjs — the decision model (functions/src/lib/decisionModel.js,
 * use `crawler`) asked about the postings the crawler rules cannot settle.
 *
 * Five tasks, switched by two Remote Config values instead of five switches:
 *   DECISION_USE_CRAWLER    `off` (default) | `shadow` | `on`: the general switch
 *   DECISION_CRAWLER_TASKS  comma list of the active tasks, default empty:
 *                           spontaneous, closed, language, category, crossborder
 *     Suffix a task with :on or :shadow to override the general mode.
 *     A bare task inherits the general mode. General off disables every task.
 *     The category task controls both category and level.
 *   DECISION_CRAWLER_MAX_CALLS  calls to the model per process, default 200
 * plus the global ones of the model (DECISION_API_ENABLED=1, DECISION_API_KEY).
 *
 *   spontaneous  standing «candidatura spontanea» rather than a vacancy
 *                (the rule: SPONTANEOUS_APPLICATION_RE on the title)
 *   closed       the page says the vacancy is closed
 *                (the rule: STRONG_PHRASES + portal signals of validate-job-url.mjs)
 *   language     language of the posting (the rule: the parser's `sourceLang`, detect-language.mjs)
 *   category     `category` and `experienceLevel` (the rules: guessCategory and the parsers)
 *   crossborder  can a cross-border commuter from Italy take it
 *                (the rules: the exclusion reasons of getMergeExclusionReasons)
 *
 * The model is asked ONLY where the rules do not decide (a generic or missing
 * category, a level that is missing, a language the detector doubts, a title
 * with a weak spontaneous cue, a page with a weak closing cue, a text with a
 * residence/permit cue). Nothing here runs inside a single crawler: the hooks
 * are the two common points, the end of the shared pipeline
 * (shared-jobs-crawler.mjs, every crawler that goes through
 * runDedicatedBaseCrawler) and the URL check (validate-job-url.mjs).
 *
 *  - `off`: nothing is imported, read or sent; the jobs are never touched.
 *  - `shadow`: asks, records rules-vs-model next to the hash of the text in
 *    `decision_shadow` (with the posting URL, never its text) and changes
 *    nothing. Samples to read by hand: scripts/crawler-classifier-samples.mjs.
 *  - `on`: fills only an EMPTY or GENERIC field, never overwrites what the
 *    employer's parser wrote, never removes a posting, and a model verdict can
 *    never remove anything, here or through another script. «crossborder» is
 *    advisory (`classifierHints`); «spontaneous» also proposes the posting to the
 *    spontaneous-channels sidecar as a sighting to verify (the posting stays);
 *    «closed» leaves the URL check's verdict `valid: true` and travels as a
 *    separate `modelHint: 'closed'` (+ `modelConfidence`) that no removal
 *    branch reads. No spot exists yet to ask the existing closing check sooner
 *    (cleanup-jobs probes every kept URL on each pass), so the hint is a record.
 *
 * Cost bounds, both mandatory: at most `maxCalls` requests per process (one
 * request carries every question of one posting) inside a 3 minute budget, and
 * a cache keyed on the fingerprint of the text: an unchanged posting is never
 * asked twice for the same question. Under shared-jobs-crawler the cache is
 * the persistent AI cache file (restored on Actions and on Cloud Run).
 * Everything fails open: any error leaves the crawler as it was.
 */
import { createHash } from 'node:crypto';
import { parse } from 'parse5';
import { detectLanguageWithConfidence } from './detect-language.mjs';
import { isSpontaneousApplicationTitle } from './spontaneous-application.mjs';

export const CLASSIFIER_TASKS = Object.freeze(['spontaneous', 'closed', 'language', 'category', 'crossborder']);
export const CLASSIFIER_USE = 'crawler';
export const CLASSIFIER_DEFAULT_MAX_CALLS = 200;
export const CLASSIFIER_BUDGET_MS = 180_000;
export const CLASSIFIER_CONCURRENCY = 4;
export const CLASSIFIER_SAMPLE_COLLECTION_FIELD = 'job_ref';

const CACHE_VERSION = 'job-classifier-v1';
const TEXT_CHARS = 3_500;
const PAGE_CHARS = 6_000;
const SUPPORTED_LANGS = new Set(['it', 'en', 'de', 'fr']);
const LANGUAGE_DOUBT_CONFIDENCE = 0.2;
const MIN_LANGUAGE_TEXT = 40;

/** The question name → task, for the readers of `decision_shadow`. */
export const QUESTION_TASK = Object.freeze({
  spontaneous: 'spontaneous',
  closed: 'closed',
  language: 'language',
  category: 'category',
  level: 'category',
  crossborder: 'crossborder',
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function parseMode(value) {
  const mode = String(value ?? '').trim().toLowerCase();
  return mode === 'on' || mode === 'shadow' ? mode : 'off';
}

export function classifierSettings(env = process.env) {
  const mode = parseMode(env?.DECISION_USE_CRAWLER);
  const taskModes = new Map();
  for (const token of String(env?.DECISION_CRAWLER_TASKS ?? '').toLowerCase().split(/[\s,;]+/u)) {
    const [task, override = mode, ...extra] = token.split(':');
    if (!CLASSIFIER_TASKS.includes(task) || extra.length || (token.includes(':') && parseMode(override) === 'off')) continue;
    taskModes.set(task, mode === 'off' ? mode : override);
  }
  const tasks = new Set(taskModes.keys());
  const cap = Number.parseInt(String(env?.DECISION_CRAWLER_MAX_CALLS ?? ''), 10);
  const maxCalls = Number.isSafeInteger(cap) && cap > 0 ? cap : CLASSIFIER_DEFAULT_MAX_CALLS;
  const enabled = String(env?.DECISION_API_ENABLED ?? '').trim() === '1';
  return { mode, tasks, taskModes, maxCalls, active: mode !== 'off' && enabled && tasks.size > 0 };
}

// ---------------------------------------------------------------------------
// State of the process: calls made, time budget, cache
// ---------------------------------------------------------------------------

const state = { calls: 0, startedAt: 0 };
const memoryCache = new Map();
let sharedCache = null;

export function resetClassifierState() {
  state.calls = 0;
  state.startedAt = 0;
  memoryCache.clear();
  sharedCache = null;
  baseSinkPromise = null;
  decisionModelPromise = null;
}

export function classifierCallsMade() {
  return state.calls;
}

/** `{ get(key) → value|null, set(key, value) }`: the persistent cache of the caller (shared-jobs-crawler passes its AI cache). */
export function setClassifierCache(cache) {
  sharedCache = cache && typeof cache.get === 'function' && typeof cache.set === 'function' ? cache : null;
}

function cacheOf(options) {
  return options?.cache || sharedCache || {
    get: (key) => memoryCache.get(key) ?? null,
    set: (key, value) => { memoryCache.set(key, value); },
  };
}

/** Reserve one call; false when the cap or the time budget is spent. */
function takeCall(settings, now) {
  if (!state.startedAt) state.startedAt = now();
  if (state.calls >= settings.maxCalls) return false;
  if (now() - state.startedAt > CLASSIFIER_BUDGET_MS) return false;
  state.calls += 1;
  return true;
}

const fingerprint = (text) => createHash('sha256').update(String(text)).digest('hex').slice(0, 32);
const cacheKey = (textFingerprint, name) => createHash('sha256').update(`${CACHE_VERSION}\n${name}\n${textFingerprint}`).digest('hex');

// ---------------------------------------------------------------------------
// The model and where its records go (both loaded only when a call is due)
// ---------------------------------------------------------------------------

let decisionModelPromise = null;
function loadDecisionModel() {
  decisionModelPromise ??= import('../../functions/src/lib/decisionModel.js').catch(() => null);
  return decisionModelPromise;
}

let baseSinkPromise = null;
let warnedTestShadowSink = false;
const testShadowSinkPromise = Promise.resolve(async () => false);

function baseShadowSink() {
  if (process.env.VITEST || process.env.NODE_ENV === 'test') {
    if (!warnedTestShadowSink) {
      warnedTestShadowSink = true;
      console.warn('job-classifier: shadow records not written in tests');
    }
    return testShadowSinkPromise;
  }
  baseSinkPromise ??= (async () => {
    try {
      const [{ firestoreShadowSink }, { getFirestoreDb }] = await Promise.all([
        loadDecisionModel(),
        import('./firestore-admin.mjs'),
      ]);
      return firestoreShadowSink(await getFirestoreDb());
    } catch (error) {
      console.warn(`job-classifier: shadow records not written (${error?.code || error?.name || 'error'})`);
      return async () => false;
    }
  })();
  return baseSinkPromise;
}

/** The shadow sink of one call: the same records, plus the posting they are about (its URL, never its text). */
function sinkFor(ref, options) {
  return async (records) => {
    const tagged = records.map((record) => ({ ...record, [CLASSIFIER_SAMPLE_COLLECTION_FIELD]: ref.url, crawler: ref.crawler }));
    if (options?.shadowSink) return options.shadowSink(tagged);
    return (await baseShadowSink())(tagged);
  };
}

// ---------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------

const CATEGORY_OPTIONS = Object.freeze([
  { value: 'health', description: 'Healthcare: nursing, medical, pharmacy, therapy, care work' },
  { value: 'finance', description: 'Finance: banking, accounting, insurance, audit, tax' },
  { value: 'tech', description: 'Technology: software, IT, data, cloud, security' },
  { value: 'engineering', description: 'Engineering and trades: construction, electrical, mechanical, industrial, automation' },
  { value: 'admin', description: 'Administration: office, HR, secretariat, general services, public administration' },
  { value: 'hospitality', description: 'Hospitality: hotels, restaurants, catering, tourism' },
  { value: 'sales', description: 'Sales and retail: shops, commercial roles, marketing, customer service' },
  { value: 'other', description: 'Anything else, or not clear from the text' },
]);
const CATEGORY_VALUES = new Set(CATEGORY_OPTIONS.map((option) => option.value));

const LEVEL_OPTIONS = Object.freeze([
  { value: 'intern', description: 'Internship, apprenticeship, trainee' },
  { value: 'junior', description: 'Entry level or up to about two years of experience' },
  { value: 'mid', description: 'Several years of experience, no team lead role' },
  { value: 'senior', description: 'Senior, lead, head or manager role, many years of experience' },
]);
const LEVEL_VALUES = new Set(LEVEL_OPTIONS.map((option) => option.value));

const LANGUAGE_OPTIONS = Object.freeze([
  { value: 'it', description: 'Italian' },
  { value: 'en', description: 'English' },
  { value: 'de', description: 'German' },
  { value: 'fr', description: 'French' },
  { value: 'other', description: 'Any other language, or no readable text' },
]);

const QUESTIONS = Object.freeze({
  spontaneous: Object.freeze({
    name: 'spontaneous',
    type: 'predicate',
    instructions: 'Is this posting a standing spontaneous or general application (an open invitation to apply, a talent pool, with no concrete vacancy for a defined role) rather than a concrete job opening? A talent pool or talent community for a named role is a concrete opening, even for ongoing hiring. Return false for titles such as “Talent pool – maintenance technician” and “Talent Community Bern – elevator mechanic”.',
  }),
  closed: Object.freeze({
    name: 'closed',
    type: 'predicate',
    instructions: 'Does this page say that the vacancy is closed, filled, expired or no longer accepting applications?',
  }),
  language: Object.freeze({
    name: 'language',
    type: 'choice',
    instructions: 'In which language is the main text of this job posting written?',
    options: LANGUAGE_OPTIONS,
  }),
  category: Object.freeze({
    name: 'category',
    type: 'choice',
    instructions: 'Which professional field does this job belong to?',
    options: CATEGORY_OPTIONS,
  }),
  level: Object.freeze({
    name: 'level',
    type: 'choice',
    instructions: 'Which seniority level does this job ask for?',
    options: LEVEL_OPTIONS,
  }),
  crossborder: Object.freeze({
    name: 'crossborder',
    type: 'predicate',
    instructions: 'Could a person who lives in Italy and commutes across the Swiss border every day (a cross-border commuter, without residence in Switzerland) take this job? Answer false if it requires living in Switzerland, Swiss citizenship, a residents-only permit, or civil service.',
  }),
});

// ---------------------------------------------------------------------------
// Where the rules do not decide
// ---------------------------------------------------------------------------

const WEAK_SPONTANEOUS_RE = /spontan|initiativ|blind\s*bewerb|talent[\s-]*(?:pool|community)|(?:general|open)\s+application|candidatur[ae]\s+(?:aperta|libera|generica)|(?:offene|allgemeine)\s+bewerbung|bewerbung\s+auf\s+verdacht|candidature\s+(?:libre|ouverte)|unsolicited|banca\s+(?:dei\s+)?talenti|pool\s+di\s+talenti/iu;
const WEAK_RESIDENCE_RE = /wohnsitz|wohnort\s+in\s+der\s+schweiz|domicil|residen[zc]|permess[oi]\s+(?:b|c|g|l)\b|permis\s+(?:b|c|g|l)\b|aufenthaltsbewilligung|arbeitsbewilligung|cittadinanz|staatsangeh|nationalit|swiss\s+citizen|schweizer\s+b[üu]rger|work\s+permit|grenzg[äa]nger|frontalier|zivildienst|servizio\s+civile|service\s+civil|civil\s+service/iu;
const WEAK_CLOSED_RE = /\bclosed\b|\bexpired\b|\bfilled\b|no\s+longer|not\s+(?:currently\s+)?accepting|deadline\s+(?:has\s+)?passed|\bchius[oa]\b|\bscadut[oa]\b|\bterminat[oa]\b|non\s+(?:è\s+)?(?:più\s+)?attiv|abgelaufen|geschlossen|besetzt|beendet|nicht\s+mehr|plus\s+disponible|expirée?|clôtur|fermée?|pourvu|archiv/iu;

const GENERIC_CATEGORIES = new Set(['', 'altro', 'altri', 'other', 'others', 'general', 'generale', 'varie', 'misc', 'null', 'undefined']);
const isGenericCategory = (value) => GENERIC_CATEGORIES.has(String(value ?? '').trim().toLowerCase());
const isMissing = (value) => !String(value ?? '').trim();

function clean(value) {
  return String(value ?? '').replace(/\s+/gu, ' ').trim();
}

/** The one text a posting's questions share: title, place and the start of the description. */
export function jobText(job) {
  return [clean(job?.title), clean(job?.location), clean(job?.description).slice(0, TEXT_CHARS)].filter(Boolean).join('\n');
}

function languageDoubt(job) {
  const sample = `${clean(job?.title)} ${clean(job?.description)}`.slice(0, 1_500);
  if (sample.length < MIN_LANGUAGE_TEXT) return null;
  const sourceLang = String(job?.sourceLang ?? '').trim().toLowerCase();
  const detected = detectLanguageWithConfidence(sample, SUPPORTED_LANGS.has(sourceLang) ? sourceLang : 'it');
  const doubtful = !SUPPORTED_LANGS.has(sourceLang)
    || detected.confidence < LANGUAGE_DOUBT_CONFIDENCE
    || detected.lang !== sourceLang;
  return doubtful ? { rule: sourceLang || detected.lang } : null;
}

/**
 * The questions the rules leave open for one posting. In `on` a question is
 * asked only if its answer could fill something (an empty or generic field);
 * in `shadow` every open one is asked, to measure the rules.
 *
 * @returns {Array<{ question: object, rule: unknown, apply: (job: object, answer: unknown, context?: object) => boolean }>}
 */
export function openQuestions(job, { tasks, mode, taskModes }) {
  const out = [];
  const languageOn = (taskModes?.get('language') ?? mode) === 'on';
  if (!job || typeof job !== 'object') return out;
  if (tasks.has('spontaneous') && !isSpontaneousApplicationTitle(job.title, { company: job.company })
    && WEAK_SPONTANEOUS_RE.test(`${clean(job.title)}\n${clean(job.description).slice(0, 400)}`)) {
    out.push({
      question: QUESTIONS.spontaneous,
      rule: false,
      apply: (target, answer, context) => {
        if (answer !== true) return false;
        // A sighting to verify, not a removal: the posting stays where it is.
        const proposed = Boolean(context?.recordChannel?.({
          company: target.company,
          companyKey: target.companyKey,
          title: target.title,
          url: target.url,
          location: target.location,
          sourceCrawler: String(target.companyKey ?? '').trim().toLowerCase(),
          seenInFeed: true,
        }));
        return setHint(target, 'spontaneous', true) || proposed;
      },
    });
  }
  if (tasks.has('language')) {
    const doubt = languageDoubt(job);
    const fillable = !SUPPORTED_LANGS.has(String(job.sourceLang ?? '').trim().toLowerCase());
    if (doubt && (!languageOn || fillable)) {
      out.push({
        question: QUESTIONS.language,
        rule: doubt.rule,
        apply: (target, answer) => {
          if (SUPPORTED_LANGS.has(String(target.sourceLang ?? '').trim().toLowerCase()) || !SUPPORTED_LANGS.has(answer)) return false;
          target.sourceLang = answer;
          return true;
        },
      });
    }
  }
  if (tasks.has('category')) {
    if (isGenericCategory(job.category)) {
      out.push({
        question: QUESTIONS.category,
        rule: 'other',
        apply: (target, answer) => {
          if (!isGenericCategory(target.category) || answer === 'other' || !CATEGORY_VALUES.has(answer)) return false;
          target.category = answer;
          return true;
        },
      });
    }
    if (isMissing(job.experienceLevel)) {
      out.push({
        question: QUESTIONS.level,
        rule: null,
        apply: (target, answer) => {
          if (!isMissing(target.experienceLevel) || !LEVEL_VALUES.has(answer)) return false;
          target.experienceLevel = answer;
          return true;
        },
      });
    }
  }
  if (tasks.has('crossborder') && WEAK_RESIDENCE_RE.test(`${clean(job.title)}\n${clean(job.description)}`)) {
    out.push({
      question: QUESTIONS.crossborder,
      rule: true,
      apply: (target, answer) => (answer === false ? setHint(target, 'crossBorder', 'unfit') : false),
    });
  }
  return out;
}

function setHint(job, name, value) {
  if (job.classifierHints?.[name] === value) return false;
  job.classifierHints = { ...(job.classifierHints || {}), [name]: value };
  return true;
}

// ---------------------------------------------------------------------------
// Asking
// ---------------------------------------------------------------------------

/**
 * Ask one text its questions, through the cache and the cap.
 * Returns `{ [name]: value|null }` for the questions answered or already
 * known (null = known to give nothing), and `skipped`/`asked`/`cached` counts
 * (calls: one call carries every pending question of the text).
 */
async function ask({ text, entries, locale, ref, settings, options }) {
  const cache = cacheOf(options);
  const now = options?.now || Date.now;
  const textFingerprint = fingerprint(text);
  const known = {};
  const confidence = {};
  const pending = [];
  let cached = 0;
  for (const entry of entries) {
    const hit = cache.get(cacheKey(textFingerprint, entry.question.name));
    // A `shadow` marker says «asked, answer not kept»: it answers nothing once the mode is `on`.
    if (hit && typeof hit === 'object' && (settings.taskModes.get(QUESTION_TASK[entry.question.name]) === 'shadow' || hit.mode === 'on')) {
      known[entry.question.name] = hit.mode === 'on' ? hit.answer ?? null : null;
      confidence[entry.question.name] = hit.confidence ?? null;
      cached += 1;
    } else pending.push(entry);
  }
  if (!pending.length) return { known, confidence, asked: 0, cached, skipped: 0 };
  if (!takeCall(settings, now)) return { known, confidence, asked: 0, cached, skipped: 1 };

  const model = await loadDecisionModel();
  if (!model?.decide) return { known, confidence, asked: 0, cached, skipped: 1 };
  const rules = Object.fromEntries(pending.map((entry) => [entry.question.name, entry.rule]));
  const answers = await model.decide(
    { text, questions: pending.map((entry) => entry.question), use: CLASSIFIER_USE, locale, rules },
    {
      mode: settings.mode,
      shadowQuestions: new Set(pending.filter(({ question }) => settings.taskModes.get(QUESTION_TASK[question.name]) === 'shadow').map(({ question }) => question.name)),
      env: options?.env ?? process.env,
      readRemote: async () => '',
      fetchImpl: options?.fetchImpl,
      timeoutMs: options?.timeoutMs,
      now: options?.now,
      shadowSink: sinkFor(ref, options),
    },
  );
  for (const entry of pending) {
    const name = entry.question.name;
    const answer = answers?.[name];
    // A refusal for a reason that will not change (shadow, below the threshold) is kept; an outage is retried next time.
    if (!answer || (answer.answer === null && answer.reason !== 'shadow' && answer.reason !== 'below_threshold')) continue;
    const value = answer.answer ?? null;
    cache.set(cacheKey(textFingerprint, name), { mode: settings.taskModes.get(QUESTION_TASK[name]), answer: value, confidence: answer.confidence ?? null, at: new Date((options?.now || Date.now)()).toISOString() });
    known[name] = value;
    confidence[name] = answer.confidence ?? null;
  }
  return { known, confidence, asked: 1, cached, skipped: 0 };
}

async function pool(items, size, worker) {
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      await worker(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, run));
}

/**
 * Classify postings in place. `shadow` leaves them untouched; `on` fills an
 * empty or generic field. Never throws, never removes a posting.
 *
 * @param {object[]} jobs
 * @param {object} [options] `env`, `cache`, `fetchImpl`, `shadowSink`, `recordChannel`, `now`, `timeoutMs` (tests and tools)
 * @returns {Promise<{ mode: string, eligible: number, asked: number, cached: number, skipped: number, applied: Record<string, number> }>}
 */
export async function classifyJobs(jobs, options = {}) {
  const report = { mode: 'off', eligible: 0, asked: 0, cached: 0, skipped: 0, applied: {} };
  try {
    const settings = classifierSettings(options.env ?? process.env);
    report.mode = settings.mode;
    if (!settings.active || !Array.isArray(jobs) || !jobs.length) return report;
    const work = [];
    for (const job of jobs) {
      const entries = openQuestions(job, settings);
      if (entries.length) work.push({ job, entries });
    }
    report.eligible = work.length;
    const context = { recordChannel: null };
    if (settings.taskModes.get('spontaneous') === 'on') {
      context.recordChannel = options.recordChannel
        || (await import('./spontaneous-channels.mjs').then((module) => module.recordSpontaneousChannel).catch(() => null));
    }
    await pool(work, CLASSIFIER_CONCURRENCY, async ({ job, entries }) => {
      try {
        const result = await ask({
          text: jobText(job),
          entries,
          locale: job.sourceLang,
          ref: { url: String(job.url || '').slice(0, 300), crawler: String(job.companyKey || '').slice(0, 80) },
          settings,
          options,
        });
        report.asked += result.asked;
        report.cached += result.cached;
        report.skipped += result.skipped;
        for (const entry of entries) {
          const name = entry.question.name;
          if (settings.taskModes.get(QUESTION_TASK[name]) !== 'on') continue;
          if (name in result.known && result.known[name] !== null && entry.apply(job, result.known[name], context)) {
            const task = QUESTION_TASK[name];
            report.applied[task] = (report.applied[task] || 0) + 1;
          }
        }
      } catch {
        // A posting that cannot be classified stays as the rules left it.
      }
    });
    if (report.asked || report.skipped || report.cached) {
      console.log(`🧭 Job classifier (${settings.mode}): eligible=${report.eligible} calls=${report.asked} cached=${report.cached} skipped=${report.skipped} applied=${JSON.stringify(report.applied)}`);
    }
  } catch {
    // Fail open.
  }
  return report;
}

// ---------------------------------------------------------------------------
// The closing check
// ---------------------------------------------------------------------------

const NON_RENDERED_TAGS = new Set(['head', 'script', 'style', 'noscript', 'template']);

/** Read the rendered body text, dropping subtrees hidden by HTML or inline CSS. */
export function pageText(html) {
  const document = parse(String(html ?? ''));
  const parts = [];
  const stack = [{ node: document, visible: true }];
  while (stack.length) {
    const { node, visible } = stack.pop();
    if (node.nodeName === '#text') {
      if (visible) parts.push(node.value);
      continue;
    }
    if (NON_RENDERED_TAGS.has(node.tagName)) continue;
    const attrs = node.attrs ?? [];
    if (attrs.some(({ name, value }) =>
      name === 'hidden' || (name === 'aria-hidden' && value.trim().toLowerCase() === 'true'))) continue;

    const classes = attrs.find(({ name }) => name === 'class')?.value.split(/\s+/u) ?? [];
    // Phenom toggles page-state sections and reveals the body after startup.
    if (classes.includes('hide') && attrs.some(({ name }) => name === 'ph-page-state')) continue;
    const phenomBody = node.tagName === 'body' && classes.includes('job-page')
      && attrs.some(({ name }) => name === 'data-ph-id');

    const style = attrs.find(({ name }) => name === 'style')?.value ?? '';
    const declarations = new Map();
    for (const declaration of style.replace(/\/\*[\s\S]*?\*\//g, '').split(';')) {
      const match = /^\s*(display|visibility)\s*:\s*([a-z-]+)\s*(!\s*important)?\s*$/i.exec(declaration);
      if (!match) continue;
      const [, property, value, important] = match;
      const key = property.toLowerCase();
      if (important || !declarations.get(key)?.important) {
        declarations.set(key, { value: value.toLowerCase(), important });
      }
    }
    if (declarations.get('display')?.value === 'none') continue;
    const visibility = phenomBody ? undefined : declarations.get('visibility')?.value;
    const childVisible = visibility === 'visible' || (visibility !== 'hidden' && visible);
    const children = node.childNodes ?? [];
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ node: children[i], visible: childVisible });
    }
  }
  return clean(parts.join(' '));
}

/**
 * Ask whether a page says its vacancy is closed, after the closing rules said
 * it is not. `closed` is true only in `on`, only above the threshold, and is a
 * suspicion for the caller to record, never a reason to remove: in `shadow` it
 * is null and the answer is recorded. Never throws.
 *
 * @returns {Promise<{ closed: boolean|null, confidence: number|null, reason: string }>}
 */
export async function classifyClosedPage({ url = '', html = '', crawler = '' } = {}, options = {}) {
  try {
    const settings = classifierSettings(options.env ?? process.env);
    if (!settings.active || !settings.tasks.has('closed')) return { closed: null, confidence: null, reason: 'off' };
    const text = pageText(html).slice(0, PAGE_CHARS);
    if (!text || !WEAK_CLOSED_RE.test(text)) return { closed: null, confidence: null, reason: 'no_cue' };
    const entries = [{ question: QUESTIONS.closed, rule: false, apply: () => false }];
    const result = await ask({
      text,
      entries,
      locale: undefined,
      ref: { url: String(url).slice(0, 300), crawler: String(crawler).slice(0, 80) },
      settings,
      options,
    });
    const verdict = result.known.closed;
    if (settings.taskModes.get('closed') !== 'on') return { closed: null, confidence: null, reason: 'shadow' };
    return { closed: verdict === true, confidence: result.confidence.closed ?? null, reason: verdict === true ? 'model' : 'not_closed' };
  } catch {
    return { closed: null, confidence: null, reason: 'error' };
  }
}

/**
 * The closing-check hint for `validateJobUrl` / `validateJobUrls` (`options.closedHint`). Only the crawler
 * callers build it, after their own check of `DECISION_USE_CRAWLER`: validate-job-url.mjs reads no switch and
 * imports nothing from here, because it also serves the jobs that send e-mail. An answer is a suspicion
 * (`{ confidence }`), never a verdict: the validator keeps `valid: true` and carries it apart.
 *
 * @param {object} [options] same as `classifyClosedPage` (`env`, `fetchImpl`, `shadowSink`, `cache`) plus `crawler`
 * @returns {(url: string, html: string) => Promise<{ confidence: number|null }|null>}
 */
export function closedHint(options = {}) {
  return async (url, html) => {
    const verdict = await classifyClosedPage({ url, html, crawler: options.crawler }, options);
    return verdict.closed === true ? { confidence: verdict.confidence } : null;
  };
}
