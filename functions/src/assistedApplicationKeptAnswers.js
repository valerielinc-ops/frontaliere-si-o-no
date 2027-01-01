/**
 * What the candidate wrote on the review page and could not be saved as an answer, kept as written.
 *
 * A save is all or nothing: one answer that fails its rule refuses it, so that an application never
 * leaves with part of what the candidate meant to say. Until 1 January 2027 the refused text lived only
 * in the open page (a reload lost it), and a text for a question that was no longer there was dropped
 * without a word. Both now stay on the flow (`flow.keptAnswers`), apart from the answers: never counted as
 * given, never read by the runner, shown again on the page and to the owner. They follow the flow
 * document in the retention purge (assistedApplicationRetention.js) and are never logged.
 */

import { cleanBlock } from './assistedApplicationAiDraftCore.js';
import { portalQuestionText } from './lib/portalQuestionText.js';

/** Longest text kept for one question. A longer one is not kept and the answer says so (`kept`). */
export const MAX_KEPT_ANSWER_CHARS = 10_000;
const MAX_KEPT_TOTAL_CHARS = 200_000;
const MAX_KEPT_ANSWERS = 80;
// An id as the questions carry it; the first character leaves `__proto__` out.
const ANSWER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/;

const isMap = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const comparable = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

/**
 * The texts of a request that did not become answers.
 * @param {object} input raw: the request's answers; visible: the questions the page can show; all: every
 *   question of the draft (for the words of one hidden meanwhile); fields: the refused ids with their
 *   message; stored: the answers as stored; written: the ids the candidate typed in, when the page says so
 *   (a proposal of ours shown in a field and left as it was is not their text); onlyUnmatched: the save went
 *   through, only what no question takes
 * @returns {Record<string, {text:string, question:string, reason:'invalid'|'waiting'|'unmatched', message:string, round:number, at:number}>}
 */
export function keptAnswerEntries({ raw, visible = [], all = [], fields = {}, stored = {}, written = null, onlyUnmatched = false, round = 1, nowMs = Date.now() }) {
  const visibleIds = new Set(visible.map((question) => String(question?.id)));
  const questionOf = new Map([...(all || []), ...visible].map((question) => [String(question?.id), question]));
  const typed = Array.isArray(written) ? new Set(written.map(String)) : null;
  const entries = {};
  for (const [id, value] of Object.entries(isMap(raw) ? raw : {})) {
    if (!ANSWER_ID_RE.test(id) || typeof value !== 'string') continue;
    const matched = visibleIds.has(id);
    if (matched && (onlyUnmatched || (typed && !typed.has(id) && !Object.hasOwn(fields, id)))) continue;
    const text = cleanBlock(value, MAX_KEPT_ANSWER_CHARS + 1);
    if (!text || text.length > MAX_KEPT_ANSWER_CHARS || comparable(text) === comparable(stored?.[id])) continue;
    const question = questionOf.get(id);
    entries[id] = {
      text,
      question: String((question && (portalQuestionText(question) || question.question)) || '').trim().slice(0, 500),
      reason: !matched ? 'unmatched' : Object.hasOwn(fields, id) ? 'invalid' : 'waiting',
      message: matched && Object.hasOwn(fields, id) ? String(fields[id] || '').slice(0, 300) : '',
      round: Number(round) || 1,
      at: nowMs,
    };
  }
  return entries;
}

/**
 * The kept texts after a save: `drop` are the questions now answered, `add` what this save could not take.
 * A text already kept is never pushed out by a new one: what does not fit is left out of `kept`, and the
 * page says it holds the only copy.
 * @returns {{map: object, kept: string[]}}
 */
export function nextKeptAnswers(current, { drop = [], add = {} } = {}) {
  const dropped = new Set(drop);
  const before = Object.entries(isMap(current) ? current : {})
    .filter(([id, entry]) => isMap(entry) && String(entry.text || '') && !dropped.has(id) && !Object.hasOwn(add, id));
  const map = {};
  const kept = [];
  let total = 0;
  for (const [id, entry] of [...before, ...Object.entries(add)]) {
    const size = String(entry.text).length;
    if (Object.keys(map).length >= MAX_KEPT_ANSWERS || total + size > MAX_KEPT_TOTAL_CHARS) continue;
    total += size;
    map[id] = entry;
    if (Object.hasOwn(add, id)) kept.push(id);
  }
  return { map, kept };
}

/**
 * The kept texts the page shows: this round's, unless the question now holds the same words. `matched`
 * goes back into its field; the others are listed with the question they answered.
 */
export function keptAnswersView(flow, { questions = [], answers = {}, round = 1 } = {}) {
  const ids = new Set(questions.map((question) => String(question?.id)));
  return Object.entries(isMap(flow?.keptAnswers) ? flow.keptAnswers : {})
    .filter(([id, entry]) => isMap(entry) && String(entry.text || '') && Number(entry.round || 1) === Number(round || 1)
      && comparable(entry.text) !== comparable(answers?.[id]))
    .sort(([, left], [, right]) => (Number(left.at) || 0) - (Number(right.at) || 0))
    .map(([id, entry]) => ({
      id,
      text: String(entry.text),
      question: String(entry.question || ''),
      message: String(entry.message || ''),
      matched: ids.has(id),
    }));
}

/**
 * The kept texts an owner's save settles. The panel sends every answer it shows, also the ones nobody touched:
 * only an answer that changes here, or that now holds the kept words, takes the place of what was kept.
 */
export function keptAnswersSettledBy(flow, answers) {
  const kept = isMap(flow?.keptAnswers) ? flow.keptAnswers : {};
  return Object.entries(isMap(answers) ? answers : {})
    .filter(([id, value]) => comparable(value) !== comparable(flow?.answers?.[id]) || comparable(value) === comparable(kept[id]?.text))
    .map(([id]) => id);
}

/** The same for the owner's queue, every round, with the time. */
export function keptAnswersForOwner(flow) {
  return Object.entries(isMap(flow?.keptAnswers) ? flow.keptAnswers : {})
    .filter(([, entry]) => isMap(entry) && String(entry.text || ''))
    .map(([id, entry]) => ({ id, text: String(entry.text), question: String(entry.question || ''), reason: String(entry.reason || ''),
      message: String(entry.message || ''), round: Number(entry.round) || 1, at: Number(entry.at) || null }));
}
