/**
 * decisionModel.js — one module for the decisions with a closed set of answers
 * («what does this portal page show?», «is this e-mail an acknowledgement?»).
 *
 *   decide({ text, questions, use, locale, known, rules })
 *     → { [questionName]: { answer, confidence, provider } | { answer: null, reason } }
 *
 * Providers (measured 2026-12-17 on 72 invented texts): OpenAI Decisions
 * (`gpt-6-luna`) first, Clef 27B on Workers AI (`@cf/cloudflare/clef`) as the
 * one reserve. Both take every question of a call in one request. The options
 * of a choice go out in the order the caller wrote them and are never
 * reordered: OpenAI changes 8 of 32 hard answers when the order is inverted.
 *
 * The doubt is always `null`, never an error toward the caller: an unknown
 * use, a switch that is off, a text too long, a provider that fails, an answer
 * the provider invented, a confidence under the threshold of the use and the
 * language. The caller keeps its own rules for every `null`.
 *
 * Switches (Remote Config, read from the caller's `config`, then the
 * environment, then Remote Config itself like the other server modules):
 *   DECISION_API_ENABLED   `1` to allow any call (global kill switch)
 *   DECISION_API_KEY       OpenAI Decisions key
 *   CF_API_TOKEN, CF_ACCOUNT_ID   Cloudflare, for the reserve
 *   DECISION_USE_<USE>     `off` (default) | `shadow` | `on`, one per entry of DECISION_USES
 * `off` never touches the network for a provider. `shadow` asks the model,
 * records the outcome next to the caller's `rules` outcome (never the text)
 * in `decision_shadow`, and answers `null` so the caller's behaviour does not
 * change. `on` answers and records the outcome for portal pages and inbox messages.
 *
 * The text is cleaned before it leaves (decisionRedaction.js), whatever the
 * caller does. Nothing here logs a key, a text or a provider message.
 */

import { createHash, randomUUID } from 'node:crypto';
import { redactPersonalData } from './decisionRedaction.js';

export const DECISION_PRIMARY_MODEL = 'gpt-6-luna';
export const DECISION_FALLBACK_MODEL = '@cf/cloudflare/clef';
export const DECISION_PROVIDER_TIMEOUT_MS = 8_000;
export const DECISION_SHADOW_COLLECTION = 'decision_shadow';
export const DECISION_SHADOW_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// Versioned cohort boundary for readiness reports. Legacy rows without this
// marker remain visible as historical counts but never enter active readiness.
export const DECISION_SINK_CORRELATION_VERSION = 1;
export const DECISION_SINK_TELEMETRY_VERSION = 2;
export const DECISION_BREAKER_THRESHOLD = 3;
export const DECISION_BREAKER_OPEN_MS = 60_000;
export const DECISION_MODES = Object.freeze(['off', 'shadow', 'on']);

const OPENAI_URL = 'https://api.openai.com/v1/decisions';
const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4';
const REMOTE_CONFIG_TIMEOUT_MS = 5_000;
const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const MAX_QUESTIONS = 8;
const MAX_OPTIONS = 16;
const isSinkId = (value) => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

const SAME_THRESHOLD = Object.freeze({ default: 0.85, it: 0.85, en: 0.85, de: 0.85, fr: 0.85 });

/**
 * The uses. `setting` is the Remote Config switch; `maxChars` the longest text
 * (after cleaning) sent; `thresholds` the confidence under which the answer is
 * `null`, per language. The thresholds are the ones scripts/assisted-application/
 * decision-bench.mjs recommends on real cases: until it has run, every language
 * shares the conservative 0.85.
 */
export const DECISION_USES = Object.freeze({
  portal_page: Object.freeze({ setting: 'DECISION_USE_PORTAL_PAGE', maxChars: 6_000, thresholds: SAME_THRESHOLD, recordOn: true }),
  inbox: Object.freeze({ setting: 'DECISION_USE_INBOX', maxChars: 8_000, thresholds: SAME_THRESHOLD, recordOn: true }),
  crawler: Object.freeze({ setting: 'DECISION_USE_CRAWLER', maxChars: 8_000, thresholds: SAME_THRESHOLD, recordOn: false }),
});

export function parseDecisionMode(value) {
  const mode = String(value ?? '').trim().toLowerCase();
  return mode === 'on' || mode === 'shadow' ? mode : 'off';
}

export function decisionThreshold(use, locale) {
  const thresholds = DECISION_USES[use]?.thresholds || SAME_THRESHOLD;
  const language = normalizeLocale(locale);
  return thresholds[language] ?? thresholds.default;
}

function normalizeLocale(locale) {
  const language = String(locale ?? '').trim().toLowerCase().slice(0, 2);
  return /^[a-z]{2}$/.test(language) ? language : 'xx';
}

// ---------------------------------------------------------------------------
// Circuit breaker: three failures in a row open a provider for a minute.
// ---------------------------------------------------------------------------

const breakers = new Map();

export function resetDecisionModelState() {
  breakers.clear();
  cloudflareAccountCache.clear();
}

function breakerOpen(provider, now) {
  const state = breakers.get(provider);
  return Boolean(state && state.openUntil > now);
}

function breakerRecord(provider, ok, now) {
  const state = breakers.get(provider) || { failures: 0, openUntil: 0 };
  if (ok) {
    breakers.set(provider, { failures: 0, openUntil: 0 });
    return;
  }
  state.failures += 1;
  if (state.failures >= DECISION_BREAKER_THRESHOLD) {
    state.openUntil = now + DECISION_BREAKER_OPEN_MS;
    state.failures = 0;
  }
  breakers.set(provider, state);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

async function remoteConfigValue(name) {
  let timer = null;
  try {
    const { getRemoteConfigValue } = await import('../remoteConfigSecrets.js');
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(''), REMOTE_CONFIG_TIMEOUT_MS);
    });
    return String(await Promise.race([getRemoteConfigValue(name), timeout]) || '');
  } catch {
    return '';
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function settingReader({ config, env = process.env, readRemote = remoteConfigValue } = {}) {
  return async (name) => {
    if (config && Object.prototype.hasOwnProperty.call(config, name)) return String(config[name] ?? '').trim();
    if (env && env[name] !== undefined) return String(env[name]).trim();
    return String(await readRemote(name) || '').trim();
  };
}

// ---------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------

/**
 * A question is `{name, type: 'choice', instructions, options: [{value, description}]}`
 * or `{name, type: 'predicate', instructions}`. Returns the questions as they
 * are, or null when any of them could not be sent without guessing.
 */
function validQuestions(questions) {
  if (!Array.isArray(questions) || !questions.length || questions.length > MAX_QUESTIONS) return null;
  const names = new Set();
  for (const question of questions) {
    if (!question || typeof question !== 'object') return null;
    if (!NAME_PATTERN.test(String(question.name)) || names.has(question.name)) return null;
    names.add(question.name);
    if (typeof question.instructions !== 'string' || !question.instructions.trim()) return null;
    if (question.type === 'predicate') continue;
    if (question.type !== 'choice' || !Array.isArray(question.options)) return null;
    if (question.options.length < 2 || question.options.length > MAX_OPTIONS) return null;
    const values = new Set();
    for (const option of question.options) {
      // An integer-like key would be reordered by a JS object (the reserve takes the options as a map).
      if (!option || !/^[A-Za-z_][A-Za-z0-9_-]{0,39}$/.test(String(option.value)) || values.has(option.value)) return null;
      if (typeof option.description !== 'string' || !option.description.trim()) return null;
      values.add(option.value);
    }
  }
  return questions;
}

function nullAnswers(questions, reason, extra = {}) {
  const out = {};
  for (const question of Array.isArray(questions) ? questions : []) {
    if (question && typeof question.name === 'string') out[question.name] = { answer: null, reason, ...extra };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

/** `promise`, or a rejection with the abort reason as soon as `signal` fires (whatever the promise is waiting on). */
function abortable(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([promise, aborted]).finally(() => signal.removeEventListener('abort', onAbort));
}

/** The JSON body of a response, inside the attempt's time limit; null when it is not JSON. */
const readBody = (response, signal) => abortable(Promise.resolve().then(() => response.json()).catch(() => null), signal);

const isProbability = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

/** The answers of a provider, checked against the questions asked; null when any is missing or invented. */
function checkedAnswers(questions, pick) {
  const out = {};
  for (const question of questions) {
    const raw = pick(question);
    if (!raw) return null;
    if (question.type === 'predicate') {
      if (!isProbability(raw.probability)) return null;
      out[question.name] = { answer: raw.probability >= 0.5, confidence: Math.max(raw.probability, 1 - raw.probability) };
    } else {
      if (!question.options.some((option) => option.value === raw.choice) || !isProbability(raw.confidence)) return null;
      out[question.name] = { answer: raw.choice, confidence: raw.confidence };
    }
  }
  return out;
}

async function callOpenAi({ text, questions, fetchImpl, signal, read }) {
  const key = await read('DECISION_API_KEY');
  if (!key) return { code: 'no_key' };
  const response = await fetchImpl(OPENAI_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      model: DECISION_PRIMARY_MODEL,
      input: text,
      questions: questions.map((question) => (question.type === 'predicate'
        ? { type: 'predicate', name: question.name, instructions: question.instructions }
        : {
          type: 'choice',
          name: question.name,
          instructions: question.instructions,
          choices: question.options.map(({ value, description }) => ({ value, description })),
        })),
    }),
  });
  if (!response.ok) return { code: `http_${response.status}` };
  const json = await readBody(response, signal);
  const byName = new Map((Array.isArray(json?.answers) ? json.answers : []).map((answer) => [answer?.name, answer]));
  const answers = checkedAnswers(questions, (question) => byName.get(question.name));
  return answers ? { answers } : { code: 'invalid_response' };
}

const cloudflareAccountCache = new Map();

async function cloudflareAccountId({ token, fetchImpl, signal, read }) {
  const configured = await read('CF_ACCOUNT_ID') || await read('CLOUDFLARE_ACCOUNT_ID');
  if (configured) return configured;
  if (cloudflareAccountCache.has(token)) return cloudflareAccountCache.get(token);
  const response = await fetchImpl(`${CLOUDFLARE_API}/accounts`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  const json = response.ok ? await readBody(response, signal) : null;
  const id = String(json?.result?.[0]?.id || '');
  if (id) cloudflareAccountCache.set(token, id);
  return id;
}

async function callClef({ text, questions, fetchImpl, signal, read }) {
  const token = await read('CF_API_TOKEN');
  if (!token) return { code: 'no_key' };
  const account = await cloudflareAccountId({ token, fetchImpl, signal, read });
  if (!account) return { code: 'no_account' };
  const response = await fetchImpl(`${CLOUDFLARE_API}/accounts/${encodeURIComponent(account)}/ai/run/${DECISION_FALLBACK_MODEL}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    signal,
    // The text goes under `state`, as in the measured exchange (the 17-12 comparison).
    body: JSON.stringify({
      model: 'clef',
      state: text,
      questions: Object.fromEntries(questions.map((question) => [question.name, question.type === 'predicate'
        ? { type: 'noul', instructions: question.instructions }
        : {
          type: 'choice',
          instructions: question.instructions,
          criteria: Object.fromEntries(question.options.map(({ value, description }) => [value, description])),
        }])),
    }),
  });
  if (!response.ok) return { code: `http_${response.status}` };
  const json = await readBody(response, signal);
  const result = json?.result?.answers;
  const answers = result && checkedAnswers(questions, (question) => {
    const raw = result[question.name];
    return raw && (question.type === 'predicate' ? { probability: raw.noul } : raw);
  });
  return answers ? { answers } : { code: 'invalid_response' };
}

const PROVIDERS = Object.freeze([
  Object.freeze({ id: 'openai', call: callOpenAi }),
  Object.freeze({ id: 'clef', call: callClef }),
]);

/**
 * One provider, with its breaker and ONE time limit for the whole attempt: the signal made here goes to
 * every request of the attempt (account lookup, model call, reading of the bodies) and bounds the Remote
 * Config reads too. Never throws.
 */
async function askProvider(provider, args, now) {
  if (breakerOpen(provider.id, now())) return { provider: provider.id, code: 'circuit_open' };
  const started = now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), args.timeoutMs);
  const { signal } = controller;
  let result;
  try {
    result = await provider.call({
      text: args.text,
      questions: args.questions,
      fetchImpl: args.fetchImpl,
      signal,
      read: (name) => abortable(args.read(name), signal),
    });
  } catch (error) {
    result = { code: signal.aborted || error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
  const ms = Math.max(0, now() - started);
  // A missing key is a configuration state, not an outage: it does not trip the breaker.
  if (result.code !== 'no_key' && result.code !== 'no_account') breakerRecord(provider.id, !result.code, now());
  if (result.code) console.warn(`decision_model: provider=${provider.id} code=${result.code}`);
  return { provider: provider.id, ms, ...result };
}

// ---------------------------------------------------------------------------
// Shadow record
// ---------------------------------------------------------------------------

/** The sink that writes to Firestore with an already built `db` (the Admin SDK instance the caller owns). */
export function firestoreShadowSink(db) {
  return async (records) => {
    const collection = db.collection(DECISION_SHADOW_COLLECTION);
    if (records.every((record) => record.page_key && record.mode === 'shadow')) {
      let duplicates = 0;
      const documents = records.map((record) => collection.doc(`${record.page_key}-${record.question}`));
      const writes = await Promise.allSettled(records.map(async (record, index) => {
        try {
          await documents[index].create(record);
        } catch (error) {
          if (error?.code !== 6) throw error;
          duplicates++;
        }
      }));
      if (duplicates) console.info(`decision_model: shadow_duplicates=${duplicates}`);
      const failures = writes.filter((write) => write.status === 'rejected');
      if (failures.length) {
        console.warn(`decision_model: shadow_create_failures=${failures.length}`);
        throw new AggregateError(failures.map(({ reason }) => reason), 'Shadow row creation failed');
      }
      if (duplicates) {
        // Deterministic documents may already belong to a previous run. Read
        // every row before reporting success so the caller can correlate the
        // receipt to the identity that actually remains persisted.
        const snapshots = await Promise.all(documents.map((document) => document.get()));
        const persistedIds = snapshots.map((snapshot) => {
          if (snapshot?.exists !== true || typeof snapshot.data !== 'function') return null;
          const persisted = snapshot.data();
          return persisted?.sink_correlation_version === DECISION_SINK_CORRELATION_VERSION
            && isSinkId(persisted.sink_id) ? persisted.sink_id : null;
        });
        if (persistedIds.some((sinkId) => sinkId === null) || new Set(persistedIds).size !== 1) return false;
        const [persistedSinkId] = persistedIds;
        return { saved: true, duplicateOf: persistedSinkId };
      }
    } else {
      await Promise.all(records.map((record) => collection.add(record)));
    }
    return true;
  };
}

let warnedTestShadowSink = false;
async function defaultShadowSink(records) {
  if (process.env.VITEST || process.env.NODE_ENV === 'test') {
    if (!warnedTestShadowSink) {
      warnedTestShadowSink = true;
      console.warn('decision_model: shadow records not written in tests');
    }
    return false;
  }
  const { getApps } = await import('firebase-admin/app');
  if (!getApps().length) return false;
  const { getFirestore } = await import('firebase-admin/firestore');
  return firestoreShadowSink(getFirestore())(records);
}

const outcomeText = (value) => (value === null || value === undefined ? null : String(value).slice(0, 60));

function shadowRecords({ use, locale, questions, shadowQuestions, rules, outcome, textHash, ms, now, ref, pageKey, routeOutcome, sinkId }) {
  const created = new Date(now());
  const expires = new Date(now() + DECISION_SHADOW_TTL_MS);
  return questions.map((question) => {
    const model = outcome.answers?.[question.name];
    return {
      use,
      locale,
      mode: shadowQuestions.has(question.name) ? 'shadow' : 'on',
      question: question.name,
      rules_outcome: outcomeText(rules?.[question.name]),
      model_outcome: model ? outcomeText(model.answer) : null,
      confidence: model ? model.confidence : null,
      provider: outcome.provider || 'none',
      failure: outcome.answers ? null : (outcome.failure || 'unavailable'),
      ms,
      text_hash: textHash,
      ref: typeof ref === 'string' && ref ? ref.slice(0, 128) : null,
      ...(use === 'portal_page' && {
        sink_correlation_version: DECISION_SINK_CORRELATION_VERSION,
        sink_id: sinkId,
      }),
      ...(pageKey && { page_key: pageKey, route_outcome: routeOutcome || null }),
      created_at: created,
      expires_at: expires,
    };
  });
}

// ---------------------------------------------------------------------------
// decide
// ---------------------------------------------------------------------------

/**
 * @param {object} input
 * @param {string} input.text the page or message, as read
 * @param {Array} input.questions see validQuestions
 * @param {Function} [input.checkAnswers] checks answers against the questions sent before routing or recording
 * @param {Function} [input.questionsForText] builds questions from redacted provider input
 * @param {string} input.use a key of DECISION_USES
 * @param {string} [input.locale]
 * @param {unknown} [input.known] values to strike out first (decisionRedaction.js), or a function returning them:
 *   it runs only once the switch of the use is not `off`, so a caller can read them from storage without paying for it while off
 * @param {string} [input.ref] an opaque reference of the caller (the order id) kept in the shadow record, to join the outcome later
 * @param {Record<string, unknown>} [input.rules] what the caller's current rules answered, per question (shadow record)
 * @param {object} [deps] overrides for tests and tools: `mode`, `threshold` (answers below it are null), `config`,
 *   `env`, `readRemote`, `fetchImpl`, `timeoutMs`, `shadowSink`, `now`,
 *   `shadowQuestions` (optional set of question names in shadow when the use is enabled)
 */
export async function decide(input = {}, deps = {}) {
  try {
    return await decideChecked(input || {}, deps || {});
  } catch {
    return nullAnswers(input?.questions, 'internal_error');
  }
}

async function decideChecked(input, deps) {
  const { use, locale, text, rules } = input;
  let questions = validQuestions(input.questions);
  if (!questions) return nullAnswers(input.questions, 'invalid_questions');
  const definition = DECISION_USES[use];
  if (!definition) return nullAnswers(questions, 'unknown_use');

  const read = settingReader(deps);
  const mode = deps.mode !== undefined ? parseDecisionMode(deps.mode) : parseDecisionMode(await read(definition.setting));
  if ((input.shadowOnly && mode !== 'shadow') || (input.activeOnly && mode === 'shadow')) return nullAnswers(input.questions, 'off');
  if (mode === 'off') return nullAnswers(questions, 'off');
  if (await read('DECISION_API_ENABLED') !== '1') return nullAnswers(questions, 'disabled');

  let known = input.known;
  if (typeof known === 'function') {
    try { known = await known(); } catch { return nullAnswers(questions, 'known_unavailable'); }
  }
  const cleaned = redactPersonalData(typeof text === 'string' ? text : '', known).trim();
  if (!cleaned) return nullAnswers(questions, 'empty_text');
  if (cleaned.length > definition.maxChars) return nullAnswers(questions, 'text_too_long');

  if (input.questionsForText) {
    const expanded = validQuestions(input.questionsForText(cleaned));
    if (!expanded) return nullAnswers(questions, 'invalid_questions');
    questions = expanded;
  }

  const now = deps.now || Date.now;
  const args = {
    text: cleaned,
    questions,
    fetchImpl: deps.fetchImpl || globalThis.fetch,
    timeoutMs: deps.timeoutMs || DECISION_PROVIDER_TIMEOUT_MS,
    read,
  };
  const started = now();
  // One pass to the reserve, never more: the primary, then the reserve if the primary gave nothing usable.
  let outcome = { failure: 'unavailable' };
  for (const provider of PROVIDERS) {
    const attempt = await askProvider(provider, args, now);
    if (attempt.answers) {
      outcome = { provider: attempt.provider, answers: attempt.answers };
      break;
    }
    outcome = { failure: attempt.code };
  }
  if (outcome.answers && input.checkAnswers) outcome.answers = input.checkAnswers(outcome.answers, questions);
  const ms = Math.max(0, now() - started);
  const normalizedLocale = normalizeLocale(locale);

  const shadowQuestions = deps.shadowQuestions ?? new Set(mode === 'shadow' ? questions.map(({ name }) => name) : []);
  const recorded = questions.filter(({ name }) => shadowQuestions.has(name) || (definition.recordOn && Object.hasOwn(outcome.answers ?? {}, name)));
  if (recorded.length) {
    const textHash = createHash('sha256').update(cleaned).digest('hex').slice(0, 24);
    const sinkId = randomUUID();
    let saved = false;
    let duplicateOf;
    try {
      const result = await (deps.shadowSink || defaultShadowSink)(
        shadowRecords({ use, locale: normalizedLocale, questions: recorded, shadowQuestions, rules: shadowQuestions.size && input.observeRules ? await input.observeRules() : rules, outcome, textHash, ms, now, ref: input.ref, pageKey: input.pageKey, routeOutcome: input.routeOutcome, sinkId }),
      );
      if (result && typeof result === 'object') {
        const hasDuplicateOf = Object.hasOwn(result, 'duplicateOf');
        saved = result.saved === true && (!hasDuplicateOf || isSinkId(result.duplicateOf));
        if (saved && hasDuplicateOf) duplicateOf = result.duplicateOf;
      } else {
        saved = result !== false;
      }
    } catch {
      // The record is a measurement: losing one changes nothing for the caller.
    }
    try {
      if (duplicateOf === undefined) deps.onShadowSinkResult?.(saved, sinkId);
      else deps.onShadowSinkResult?.(saved, sinkId, duplicateOf);
    } catch {
      // Telemetry must never change the decision result.
    }
  }
  const threshold = deps.threshold ?? decisionThreshold(use, normalizedLocale);
  const out = {};
  for (const question of questions) {
    if (shadowQuestions.has(question.name)) {
      out[question.name] = { answer: null, reason: 'shadow' };
      continue;
    }
    if (!outcome.answers) {
      out[question.name] = { answer: null, reason: 'provider_unavailable' };
      continue;
    }
    const { answer, confidence } = outcome.answers[question.name];
    out[question.name] = confidence >= threshold
      ? { answer, confidence, provider: outcome.provider }
      : { answer: null, reason: 'below_threshold', confidence, provider: outcome.provider };
  }
  return out;
}
