/**
 * What the owner's panel shows as «Modello di decisione»: one row per use (the page of a portal, the employer's
 * mail) with what the decision model did in the last 30 days, to decide when a use goes from `shadow` to `on`.
 *
 * Read from the records decisionModel.js writes in `decision_shadow` (shadow records only: they carry the outcome
 * of the rules, the outcome of the model, the confidence, the provider and the time, never the text).
 *
 *   cases      how many texts the model was asked about
 *   answered   the ones it answered above the threshold of the use (what `on` would act on)
 *   agreement  among the answered ones where the rules had a label, how many the model repeated
 *   falseSent  portal only: the model said «already sent» above the threshold, and the order was not sent a day
 *              later or more (the one wrong answer that must be zero)
 *   byLocale   cases per language: a use needs 30 per language before its threshold means anything
 *
 * Pure: the endpoint (assistedApplicationAdminCore.js) reads the records and the orders and hands them here.
 */

import { DECISION_SHADOW_COLLECTION, DECISION_USES, decisionThreshold, parseDecisionMode } from './lib/decisionModel.js';

export const DECISION_STATS_WINDOW_DAYS = 30;
export const DECISION_STATS_MAX_RECORDS = 5000;
/** Orders read per `getAll`. */
export const DECISION_ORDER_BATCH = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A record is judged against its order's final state only once this much time has passed. */
export const DECISION_SETTLE_MS = DAY_MS;
export const DECISION_MIN_CASES_PER_LANGUAGE = 30;

/** The question each use is judged on, and what the panel calls it. */
export const DECISION_STATS_USES = Object.freeze({
  portal_page: Object.freeze({ question: 'state', label: 'Pagina del portale', sentValue: 'submitted' }),
  inbox: Object.freeze({ question: 'category', label: 'Posta dei datori', sentValue: null }),
});

const millis = (value) => {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return Number(value.toMillis()) || 0;
  if (value instanceof Date) return value.getTime() || 0;
  return Number(value) || 0;
};

function median(values) {
  const sorted = values.filter((value) => Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

/** The orders whose final state is needed: the portal readings «sent» above the threshold, old enough to be judged. */
export function sentRefsToCheck(records, { nowMs = Date.now() } = {}) {
  const spec = DECISION_STATS_USES.portal_page;
  return [...new Set((records || [])
    .filter((record) => (record?.mode ?? 'shadow') === 'shadow' && record?.use === 'portal_page' && record.question === spec.question
      && record.model_outcome === spec.sentValue && record.ref
      && Number(record.confidence) >= decisionThreshold('portal_page', record.locale)
      && millis(record.created_at) <= nowMs - DECISION_SETTLE_MS)
    .map((record) => String(record.ref)))];
}

/**
 * @param {object} args
 * @param {Array<object>} args.records decision_shadow documents
 * @param {Map<string, boolean>} [args.orderSent] order id → whether the order ended up sent (absent = unknown)
 * @param {Record<string, string>} [args.modes] the switch of each use (off | shadow | on)
 * @param {number} [args.nowMs]
 * @param {boolean} [args.partial] the read hit its cap
 */
export function buildDecisionStats({ records, orderSent = new Map(), modes = {}, nowMs = Date.now(), partial = false }) {
  const since = nowMs - DECISION_STATS_WINDOW_DAYS * DAY_MS;
  const inWindow = (records || []).filter((record) => record && (record.mode ?? 'shadow') === 'shadow' && millis(record.created_at) >= since);
  const uses = Object.entries(DECISION_STATS_USES).map(([use, spec]) => {
    const cases = inWindow.filter((record) => record.use === use && record.question === spec.question);
    const threshold = (record) => decisionThreshold(use, record.locale);
    const answered = cases.filter((record) => record.model_outcome !== null && record.model_outcome !== undefined
      && Number(record.confidence) >= threshold(record));
    const comparable = answered.filter((record) => record.rules_outcome && record.rules_outcome !== 'unknown');
    const agree = comparable.filter((record) => record.rules_outcome === record.model_outcome).length;
    const byLocale = {};
    for (const record of cases) byLocale[record.locale || 'xx'] = (byLocale[record.locale || 'xx'] || 0) + 1;
    const providers = {};
    for (const record of cases) providers[record.provider || 'none'] = (providers[record.provider || 'none'] || 0) + 1;

    let falseSent = null;
    if (spec.sentValue) {
      const judged = answered.filter((record) => record.model_outcome === spec.sentValue && record.ref
        && millis(record.created_at) <= nowMs - DECISION_SETTLE_MS && orderSent.has(String(record.ref)));
      falseSent = { checked: judged.length, wrong: judged.filter((record) => orderSent.get(String(record.ref)) !== true).length };
    }
    const mode = DECISION_USES[use] ? parseDecisionMode(modes[use]) : 'off';
    return {
      use,
      label: spec.label,
      mode,
      threshold: decisionThreshold(use, ''),
      cases: cases.length,
      answered: answered.length,
      failed: cases.filter((record) => record.failure).length,
      agreement: { compared: comparable.length, agree },
      falseSent,
      byLocale,
      languagesReady: Object.keys(byLocale).filter((language) => byLocale[language] >= DECISION_MIN_CASES_PER_LANGUAGE).length,
      providers: Object.entries(providers).map(([provider, count]) => ({ provider, count })).sort((a, b) => b.count - a.count),
      medianMs: median(cases.map((record) => Number(record.ms))),
    };
  });
  return { generatedAt: nowMs, windowDays: DECISION_STATS_WINDOW_DAYS, partial, minCasesPerLanguage: DECISION_MIN_CASES_PER_LANGUAGE, uses };
}

/**
 * The endpoint's read: the records of the window, the final state of the orders behind the «sent» readings, and
 * the switch of each use. Never reads a text (the records hold none).
 * @param {object} db Firestore Admin
 * @param {object} [options] `readSetting(name)`, `nowMs`
 */
export async function handleDecisionStats(db, { readSetting = async () => '', nowMs = Date.now(), ordersCollection = 'assisted_applications' } = {}) {
  const sinceDate = new Date(nowMs - DECISION_STATS_WINDOW_DAYS * DAY_MS);
  // One row more than the cap: exactly the cap is not «partial».
  const collection = db.collection(DECISION_SHADOW_COLLECTION);
  const readWindow = (query) => query.where('created_at', '>=', sinceDate)
    .limit(DECISION_STATS_MAX_RECORDS + 1).get();
  let snapshots;
  try {
    snapshots = await Promise.all(Object.keys(DECISION_STATS_USES)
      .map((use) => readWindow(collection.where('use', '==', use))));
  } catch (error) {
    // The combined index can still be building when the function rolls out.
    if (error?.code !== 9 && error?.code !== 'failed-precondition') throw error;
    snapshots = [await readWindow(collection)];
  }
  const partial = snapshots.some(({ docs }) => docs.length > DECISION_STATS_MAX_RECORDS);
  const records = snapshots.flatMap(({ docs }) => docs.slice(0, DECISION_STATS_MAX_RECORDS)
    .map((doc) => doc.data() || {}));
  // Every eligible order, in bounded batches one after the other: a cut here would hide a false «sent».
  const refs = sentRefsToCheck(records, { nowMs });
  const orderSent = new Map();
  for (let index = 0; index < refs.length; index += DECISION_ORDER_BATCH) {
    const docRefs = refs.slice(index, index + DECISION_ORDER_BATCH).map((ref) => db.collection(ordersCollection).doc(ref));
    const docs = typeof db.getAll === 'function'
      ? await db.getAll(...docRefs)
      : await Promise.all(docRefs.map((docRef) => docRef.get()));
    docs.forEach((doc, offset) => {
      if (doc?.exists) orderSent.set(refs[index + offset], doc.data()?.submissionStatus === 'submitted');
    });
  }
  const settings = await Promise.all(Object.entries(DECISION_USES).map(async ([use, definition]) => {
    try { return [use, await readSetting(definition.setting)]; } catch { return [use, '']; }
  }));
  const stats = buildDecisionStats({ records, orderSent, modes: Object.fromEntries(settings), nowMs, partial });
  return { status: 200, body: { ok: true, stats } };
}
