/**
 * page-decision.mjs — the decision model's reading of a portal page where the rules give up
 * (`application_stage_unknown`). One switch, DECISION_USE_PORTAL_PAGE: off | shadow | on.
 *
 * Two questions go out together and must agree: the state of the page (submitted, form, review, error,
 * login, captcha, closed) and «has the employer already received this application?». A disagreement, a
 * doubt or a provider that fails is `null`, and the runner stops with the cause it has today.
 *
 *   off     never asked.
 *   shadow  asked, recorded next to the rules' answer (decision_shadow), never used.
 *   on      the answer picks which route the runner already has to try, and nothing else:
 *             form, review → plan and fill the page once (`continue`; the final send keeps its own guards)
 *             login        → stop as `account`
 *             captcha      → stop as `captcha`
 *             error        → stop as `portal_refused`
 *             closed       → no change: only the runner's own closure check (classifyLiveness) closes an order
 *             submitted    → look for the proof with today's checks (`proof`): never an outcome by itself
 */

import { createHash } from 'node:crypto';
import { decide as defaultDecide } from '../../../../functions/src/lib/decisionModel.js';
import { PORTAL_PAGE_QUESTIONS, portalEvidenceQuestion } from '../../../../functions/src/lib/decisionQuestions.js';
import { CONFIRM_RE, REFUSED_RE, VALIDATION_RE } from './fill.mjs';
import { knownValuesOf } from '../../../../functions/src/lib/decisionKnown.js';

export const PORTAL_PAGE_DECISION_USE = 'portal_page';
/** The longest page text sent: decisionModel.js refuses more than 6 000 characters after cleaning. */
export const PORTAL_PAGE_MAX_CHARS = 5_800;

/** The state the model read → what the runner does with it. `cause` is a stop the runner already has. */
export const PORTAL_STATE_ROUTES = Object.freeze({
  form: Object.freeze({ route: 'continue' }),
  review: Object.freeze({ route: 'continue' }),
  login: Object.freeze({ route: 'stop', cause: 'account' }),
  captcha: Object.freeze({ route: 'stop', cause: 'captcha' }),
  error: Object.freeze({ route: 'stop', cause: 'portal_refused' }),
  closed: Object.freeze({ route: 'none' }),
  submitted: Object.freeze({ route: 'proof' }),
});

const normalizeQuote = (text) => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();

function portalQuestions(pageText) {
  const sentences = pageText.match(/[^.!?]+(?:[.!?]+|$)/gu) || [];
  const lines = pageText.split(/\n+/u);
  const quotes = [...new Set([...sentences, ...lines].map((quote) => quote.trim()))]
    .filter((quote) => quote.length <= 300 && [CONFIRM_RE, REFUSED_RE, VALIDATION_RE]
      .some((marker) => marker.test(normalizeQuote(quote))))
    .slice(0, 14);
  return [...PORTAL_PAGE_QUESTIONS, portalEvidenceQuestion(quotes)];
}

function checkPortalAnswers(answers, questions) {
  const state = answers.state;
  if (state.answer !== 'submitted' && state.answer !== 'error') return answers;

  const selected = answers.evidence;
  const evidence = selected.answer.startsWith('quote_')
    ? questions.find(({ name }) => name === 'evidence').options.find(({ value }) => value === selected.answer)?.description
    : '';
  const quote = normalizeQuote(evidence ?? '');
  let answer = 'unknown';
  if (quote) {
    if (state.answer === 'submitted' && CONFIRM_RE.test(quote)) answer = 'submitted';
    if (state.answer === 'error') {
      if (VALIDATION_RE.test(quote)) answer = 'form';
      else if (REFUSED_RE.test(quote)) answer = 'error';
    }
  }
  return { ...answers, state: { answer, confidence: Math.min(state.confidence, selected.confidence) } };
}

/** The two answers → one state, or null when either is missing or they contradict each other. */
export function agreedPageState(answers) {
  const state = answers?.state;
  const sent = answers?.sent;
  if (!state || typeof state.answer !== 'string' || !sent || typeof sent.answer !== 'boolean') return null;
  if (!Object.hasOwn(PORTAL_STATE_ROUTES, state.answer)) return null;
  if ((state.answer === 'submitted') !== sent.answer) return null;
  return { state: state.answer, confidence: Math.min(state.confidence ?? 0, sent.confidence ?? 0), provider: state.provider };
}

/**
 * @param {object} args
 * @param {string} args.text the page's text
 * @param {string} [args.locale] the form's language
 * @param {object} [args.candidate] the run's candidate (identity, profile): struck out of the text first
 * @param {string} [args.ref] an opaque reference of the order, kept in the shadow record
 * @param {object} [deps] `decide` and its overrides (tests)
 * @returns {Promise<{state: string, route: string, cause?: string, confidence: number, provider: string}|null>}
 */
export async function readPortalPage({ text, locale = '', candidate = null, ref = '', observeRules, shadowOnly, activeOnly, pageKey, routeOutcome }, deps = {}) {
  try {
    const { decide = defaultDecide, ...decideDeps } = deps;
    const answers = await decide({
      text: String(text || '').slice(0, PORTAL_PAGE_MAX_CHARS),
      questions: PORTAL_PAGE_QUESTIONS,
      questionsForText: portalQuestions,
      checkAnswers: checkPortalAnswers,
      use: PORTAL_PAGE_DECISION_USE,
      locale,
      known: () => [knownValuesOf({}, candidate?.profile, { identity: candidate?.identity })],
      ref,
      observeRules, shadowOnly, activeOnly, pageKey, routeOutcome,
      // What the rules said about this page: nothing they could name.
      rules: { state: 'unknown', sent: 'unknown' },
    }, decideDeps);
    const agreed = agreedPageState(answers);
    return agreed ? { ...agreed, ...PORTAL_STATE_ROUTES[agreed.state] } : null;
  } catch {
    // The model is an extra look: whatever goes wrong, the runner stops with today's cause.
    return null;
  }
}

/** The most readings of the model in one run: a page that keeps changing must not call it forever. */
export const PORTAL_PAGE_MAX_READS = 6;

/** A page's identity for the run: its address and its text without the spaces (many portals change step at one address). */
export function pageFingerprint(url, text) {
  return `${url}\n${createHash('sha256').update(String(text || '').replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 24)}`;
}

/** One reading per page (address and content) and run, and at most `maxReads` readings: past that, null. */
export function pageReader(read = readPortalPage, { maxReads = PORTAL_PAGE_MAX_READS } = {}) {
  const seen = new Map();
  return async (url, args, deps) => {
    const key = args?.pageKey || pageFingerprint(url, args?.text);
    if (!seen.has(key)) {
      if (seen.size >= maxReads) return null;
      seen.set(key, read(args, deps));
    }
    return seen.get(key);
  };
}
