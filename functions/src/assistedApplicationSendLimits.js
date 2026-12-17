/**
 * Daily limits on the sends of the assisted application, per portal and per employer, and the pause between two
 * sends on the same portal (owner decision 2026-12-17, card 14).
 *
 * WHERE: the `dispatch` effect of a `submit` run (assistedApplicationAutomationEffects.js) asks gateSubmitDispatch()
 * before anything leaves. Preparation, drafts and the owner's dry runs are not sends and never pass here.
 *
 * WHAT COUNTS: not `submittedAt` (the CV upload writes it too) but sends proved or under way, kept in one ledger
 * document per portal family/host and per employer (`assisted_application_send_limits/{p_…|e_…}`):
 *   - `reserved`  a place taken in the transaction that lets the run start. It stays while the flow is still
 *                 `submitting` that round (at most RESERVATION_TTL_MS), and is given back when the run fails
 *                 before sending: a place is never held by a send that did not start;
 *   - `counted`   the submission record proves the send (`sent`) or may have left (clicked, outcome unknown): an
 *                 uncertain send counts as a send. The ledger never re-sends it: the limit only ever delays a run
 *                 that has not started, and an order whose record already shows a send passes through untouched
 *                 to the submission guard, which owns that case;
 *   - `manual`    a send the owner made with the extension: counted, never blocked.
 * E-mail sends count for the employer only. The window is the last 24 hours as elapsed time, not a calendar day:
 * the clock change of the Swiss summer time does not shorten or stretch it.
 *
 * A run over a limit is not dispatched: the flow stays `submitting` with `sendWait` = { cause, until }, the sweep
 * looks at it again at `until` (computeDueAt), no attempt is used and nobody is told. The panel shows it.
 *
 * An order whose posting expires within 24 hours (`draft.job.validThrough`) skips the pause and, when a place
 * frees up, goes before the orders that are not that urgent.
 *
 * Remote Config (default in the code, an empty or invalid value is the default):
 *   ASSISTED_APPLICATION_SEND_LIMITS            `on` switches everything on; anything else = off, as today
 *   ASSISTED_APPLICATION_PORTAL_DAILY_LIMIT     8
 *   ASSISTED_APPLICATION_EMPLOYER_DAILY_LIMIT   2
 *   ASSISTED_APPLICATION_SEND_PAUSE_MINUTES     `3-6` (a random pause between min and max minutes)
 */

import { employerCapKey } from './lib/employerCap.js';
import { getRemoteConfigValue } from './remoteConfigSecrets.js';
import { isUnconfirmedSubmission, submissionRefFor } from './assistedApplicationSubmissionGuard.js';
import {
  computeDueAt, draftRefFor, flowRefFor, orderRefFor, pendingDispatchRecord,
} from './assistedApplicationAutomation.js';

export const SEND_LIMITS_COLLECTION = 'assisted_application_send_limits';
export const SEND_LIMITS_FLAG_KEY = 'ASSISTED_APPLICATION_SEND_LIMITS';
export const PORTAL_DAILY_LIMIT_KEY = 'ASSISTED_APPLICATION_PORTAL_DAILY_LIMIT';
export const EMPLOYER_DAILY_LIMIT_KEY = 'ASSISTED_APPLICATION_EMPLOYER_DAILY_LIMIT';
export const SEND_PAUSE_KEY = 'ASSISTED_APPLICATION_SEND_PAUSE_MINUTES';
export const DEFAULT_PORTAL_DAILY_LIMIT = 8;
export const DEFAULT_EMPLOYER_DAILY_LIMIT = 2;
export const DEFAULT_SEND_PAUSE = Object.freeze({ minMinutes: 3, maxMinutes: 6 });

export const DAY_MS = 24 * 60 * 60 * 1000;
/** A reservation whose run never sent anything is given back after this (longer than the run watchdog, 150 min). */
export const RESERVATION_TTL_MS = 4 * 60 * 60 * 1000;
/** While a place is only reserved, the waiting order looks again this soon: the run may fail and give it back. */
const RESERVED_RECHECK_MS = 30 * 60 * 1000;
/** Never wake sooner than this: a sweep that finds nothing changed must not spin. */
const MIN_WAIT_MS = 60 * 1000;
/** An urgent order that woke up and has not taken its place still holds it for this long. */
const URGENT_GRACE_MS = 60 * 60 * 1000;
const MAX_PAUSE_MINUTES = 240;
const MAX_LIMIT = 1000;
// Without an e-mail address or a portal of its own there is no portal to protect.
const NO_PORTAL_TYPES = new Set(['', 'email', 'unknown', 'pastahr']);

function boundedInteger(value, fallback) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,4}$/.test(text)) return fallback;
  const number = Number(text);
  return number >= 1 && number <= MAX_LIMIT ? number : fallback;
}

/** `3-6` (minutes, a range) or `4` (fixed); anything else is the default. `0` and `0-0` mean no pause. */
export function parsePauseMinutes(value) {
  const text = String(value ?? '').trim().replace(/,/g, '.');
  const match = /^(\d+(?:\.\d+)?)(?:\s*[-–—]\s*(\d+(?:\.\d+)?))?$/.exec(text);
  if (!match) return { ...DEFAULT_SEND_PAUSE };
  const minMinutes = Number(match[1]);
  const maxMinutes = match[2] === undefined ? minMinutes : Number(match[2]);
  if (!Number.isFinite(minMinutes) || !Number.isFinite(maxMinutes) || minMinutes > maxMinutes || maxMinutes > MAX_PAUSE_MINUTES) {
    return { ...DEFAULT_SEND_PAUSE };
  }
  return { minMinutes, maxMinutes };
}

/** The four values from their raw Remote Config strings. */
export function parseSendLimitsConfig({ flag, portalLimit, employerLimit, pause } = {}) {
  const switchedOn = ['on', 'true'].includes(String(flag ?? '').trim().toLowerCase());
  return {
    enabled: switchedOn,
    portalLimit: boundedInteger(portalLimit, DEFAULT_PORTAL_DAILY_LIMIT),
    employerLimit: boundedInteger(employerLimit, DEFAULT_EMPLOYER_DAILY_LIMIT),
    pause: parsePauseMinutes(pause),
  };
}

/** Fails closed: a switch that cannot be read is off. A limit or pause that cannot be read is its default. */
export async function readSendLimitsConfig(read = getRemoteConfigValue) {
  let flag;
  try {
    flag = await read(SEND_LIMITS_FLAG_KEY);
  } catch (error) {
    console.warn('[assistedApplicationSendLimits] switch read failed', error instanceof Error ? error.message : String(error));
    return parseSendLimitsConfig({});
  }
  if (!parseSendLimitsConfig({ flag }).enabled) return parseSendLimitsConfig({ flag });
  const quiet = async (key) => {
    try {
      return await read(key);
    } catch {
      return '';
    }
  };
  const [portalLimit, employerLimit, pause] = await Promise.all([
    quiet(PORTAL_DAILY_LIMIT_KEY), quiet(EMPLOYER_DAILY_LIMIT_KEY), quiet(SEND_PAUSE_KEY),
  ]);
  return parseSendLimitsConfig({ flag, portalLimit, employerLimit, pause });
}

/**
 * The ledger documents an order counts against. The employer comes from the name shown (employerCapKey: the crawler's
 * `companyKey` is shared by an aggregator's employers); the portal from the channel of the draft: the ATS family
 * (Workday, SuccessFactors...) or, for an employer's own site, its host. An e-mail has no portal.
 */
export function limitKeys(order, draft) {
  const employerKey = employerCapKey({
    company: order?.companyName, companyKey: order?.companyKey ?? order?.companyId,
  });
  const channel = draft?.channel || {};
  const type = String(channel.type || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  const host = String(channel.host || '').trim().toLowerCase();
  let portal = null;
  if (type === 'employer_site') portal = /^[a-z0-9.-]{1,120}$/.test(host) ? `p_h_${host}` : null;
  else if (!NO_PORTAL_TYPES.has(type)) portal = `p_f_${type}`.slice(0, 80);
  return { employer: employerKey ? `e_${employerKey}`.slice(0, 150) : null, portal };
}

/** The posting says it ends within the next 24 hours (a date alone is valid through the end of that day). */
export function postingExpiresWithin24h(draft, nowMs) {
  const text = String(draft?.job?.validThrough || '').trim();
  if (!text) return false;
  let ends = Date.parse(text);
  if (!Number.isFinite(ends)) return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) ends += DAY_MS - 1;
  return ends > nowMs && ends <= nowMs + DAY_MS;
}

function pauseMs(pause, rng) {
  const span = pause.maxMinutes - pause.minMinutes;
  return Math.round((pause.minMinutes + span * Math.min(0.999999, Math.max(0, Number(rng()) || 0))) * 60) * 1000;
}

function ledgerRef(db, id) {
  return db.collection(SEND_LIMITS_COLLECTION).doc(id);
}

function validEntry(entry) {
  return entry && typeof entry.o === 'string' && Number.isFinite(Number(entry.at)) && Number.isFinite(Number(entry.r));
}

function normalizeLedger(data, nowMs) {
  const entries = (Array.isArray(data?.entries) ? data.entries : []).filter(validEntry)
    .map((entry) => ({ ...entry, r: Number(entry.r), at: Number(entry.at) }))
    .filter((entry) => nowMs - entry.at < DAY_MS);
  const urgent = (Array.isArray(data?.urgent) ? data.urgent : [])
    .filter((waiter) => waiter && typeof waiter.o === 'string' && Number(waiter.until) + URGENT_GRACE_MS > nowMs)
    .map((waiter) => ({ o: waiter.o, r: Number(waiter.r), until: Number(waiter.until) }));
  return { entries, urgent, nextAt: Number(data?.nextAt) > nowMs ? Number(data.nextAt) : 0 };
}

/**
 * What a reserved place is now. Sent or maybe-sent = counted for good; a run still under way keeps it; anything
 * else (the run failed before sending, the order moved on, a day-old reservation) gives it back.
 */
function resolveReserved(entry, { flow, record }, nowMs) {
  if (record?.state === 'sent' || isUnconfirmedSubmission(record)) {
    const left = Number(record.clickedAt) || Number(record.sentAt) || Number(record.startedAt) || entry.at;
    return { ...entry, st: 'counted', at: Math.min(nowMs, left) };
  }
  const underWay = (flow?.state === 'submitting' && (Number(flow.round) || 1) === entry.r)
    || (entry.manual === true && record?.state === 'sending');
  return underWay && nowMs - entry.at < RESERVATION_TTL_MS ? entry : null;
}

function releaseAt(entry, nowMs) {
  return entry.st === 'reserved' ? Math.min(entry.at + RESERVATION_TTL_MS, nowMs + RESERVED_RECHECK_MS) : entry.at + DAY_MS;
}

const BLOCK_PRIORITY = ['portal_daily_limit', 'employer_daily_limit', 'portal_pause'];

function sameLedger(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function ledgerDocument(ledger) {
  return { entries: ledger.entries, urgent: ledger.urgent, ...(ledger.nextAt ? { nextAt: ledger.nextAt } : {}) };
}

/**
 * May this submit run be dispatched now? Reserves the place when it may.
 * @returns {Promise<{wait:false, reserved?:boolean, disabled?:boolean}|{wait:true, cause?:string, until?:number, ignored?:string}>}
 */
export async function gateSubmitDispatch({ db, orderId, flow, nowMs = Date.now(), read = undefined, config = null, rng = Math.random }) {
  const cfg = config || await readSendLimitsConfig(read);
  // Switched off: identical to before, except that an order left waiting by an earlier «on» is let go.
  if (!cfg.enabled && !flow?.sendWait) return { wait: false, disabled: true };
  return db.runTransaction(async (transaction) => {
    const orderRef = orderRefFor(db, orderId);
    const flowRef = flowRefFor(db, orderId);
    const [orderSnap, flowSnap, draftSnap, submissionSnap] = await Promise.all([
      transaction.get(orderRef), transaction.get(flowRef), transaction.get(draftRefFor(db, orderId)),
      transaction.get(submissionRefFor(db, orderId)),
    ]);
    const order = orderSnap.data() || {};
    const live = flowSnap.data() || {};
    const draft = draftSnap.data() || {};
    const round = Number(live.round) || 1;
    // The order moved on since the run was asked for: nothing to dispatch.
    if (live.state !== 'submitting' || round !== (Number(flow?.round) || 1)) return { wait: true, ignored: 'not_submitting' };
    const record = submissionSnap.data()?.[`r${round}`] || null;
    const onRecord = record?.state === 'sent' || isUnconfirmedSubmission(record);
    const keys = cfg.enabled && !onRecord ? limitKeys(order, draft) : { employer: null, portal: null };
    const ids = [keys.portal, keys.employer].filter(Boolean);
    const snapshots = await Promise.all(ids.map((id) => transaction.get(ledgerRef(db, id))));
    const ledgers = new Map(ids.map((id, index) => [id, normalizeLedger(snapshots[index].data(), nowMs)]));
    const stored = new Map(ids.map((id, index) => [id, ledgerDocument(normalizeLedger(snapshots[index].data(), nowMs))]));

    // The reserved places of the other orders: the run they stand for may have sent, or failed.
    const others = new Map();
    for (const ledger of ledgers.values()) {
      for (const entry of ledger.entries) {
        if (entry.st === 'reserved' && !(entry.o === orderId && entry.r === round)) others.set(`${entry.o}:${entry.r}`, entry);
      }
    }
    const otherState = new Map();
    await Promise.all([...others.entries()].map(async ([key, entry]) => {
      const [otherFlow, otherSubmission] = await Promise.all([
        transaction.get(flowRefFor(db, entry.o)), transaction.get(submissionRefFor(db, entry.o)),
      ]);
      otherState.set(key, { flow: otherFlow.data() || null, record: otherSubmission.data()?.[`r${entry.r}`] || null });
    }));

    const view = new Map();
    for (const [id, ledger] of ledgers) {
      const active = [];
      let holds = false;
      for (const entry of ledger.entries) {
        const own = entry.o === orderId && entry.r === round;
        const resolved = entry.st === 'reserved'
          ? resolveReserved(entry, own ? { flow: live, record } : otherState.get(`${entry.o}:${entry.r}`) || {}, nowMs)
          : entry;
        if (!resolved) continue;
        if (own) holds = true;
        else active.push(resolved);
      }
      view.set(id, { ledger, active, holds });
    }

    const urgent = postingExpiresWithin24h(draft, nowMs);
    const blocks = [];
    const block = (cause, until) => blocks.push({ cause, until: Math.max(until, nowMs + MIN_WAIT_MS) });
    for (const [id, kind, limit] of [[keys.portal, 'portal', cfg.portalLimit], [keys.employer, 'employer', cfg.employerLimit]]) {
      if (!id) continue;
      const { ledger, active, holds } = view.get(id);
      if (holds) continue;
      // The urgent orders whose time has come go before the ones that are not.
      const ahead = urgent ? 0 : ledger.urgent.filter((waiter) => !(waiter.o === orderId && waiter.r === round)
        && waiter.until <= nowMs + MIN_WAIT_MS).length;
      if (active.length >= limit) {
        const releases = active.map((entry) => releaseAt(entry, nowMs)).sort((a, b) => a - b);
        block(`${kind}_daily_limit`, releases[active.length - limit]);
      } else if (active.length + ahead >= limit) {
        block(`${kind}_daily_limit`, nowMs + 2 * MIN_WAIT_MS);
      }
    }
    if (keys.portal && !urgent && !view.get(keys.portal).holds && view.get(keys.portal).ledger.nextAt > nowMs) {
      block('portal_pause', view.get(keys.portal).ledger.nextAt);
    }

    if (blocks.length) {
      blocks.sort((a, b) => b.until - a.until || BLOCK_PRIORITY.indexOf(a.cause) - BLOCK_PRIORITY.indexOf(b.cause));
      const { cause, until } = blocks[0];
      for (const id of ids) {
        const { ledger, active, holds } = view.get(id);
        const rest = ledger.urgent.filter((waiter) => !(waiter.o === orderId && waiter.r === round));
        const next = {
          entries: holds ? [...active, ledger.entries.find((entry) => entry.o === orderId && entry.r === round)] : active,
          urgent: urgent ? [...rest, { o: orderId, r: round, until }] : rest,
          nextAt: ledger.nextAt,
        };
        if (!sameLedger(ledgerDocument(next), stored.get(id))) transaction.set(ledgerRef(db, id), ledgerDocument(next));
      }
      const since = Number(live.sendWait?.round) === round && Number(live.sendWait?.since) > 0 ? Number(live.sendWait.since) : nowMs;
      transaction.set(flowRef, { sendWait: { cause, until, since, round, checkedAt: nowMs } }, { merge: true });
      transaction.set(orderRef, { automationDueAt: until }, { merge: true });
      return { wait: true, cause, until };
    }

    let reserved = false;
    for (const id of ids) {
      const { ledger, active, holds } = view.get(id);
      const own = holds ? ledger.entries.find((entry) => entry.o === orderId && entry.r === round) : null;
      const placed = own || { o: orderId, r: round, at: nowMs, st: 'reserved' };
      if (!holds) reserved = true;
      const next = {
        entries: [...active, placed],
        urgent: ledger.urgent.filter((waiter) => !(waiter.o === orderId && waiter.r === round)),
        nextAt: id === keys.portal && !holds ? nowMs + pauseMs(cfg.pause, rng) : ledger.nextAt,
      };
      if (!sameLedger(ledgerDocument(next), stored.get(id))) transaction.set(ledgerRef(db, id), ledgerDocument(next));
    }
    // Let go of a wait: the run goes out now, so its record is renewed (the watchdog counts from here, not from
    // the first request) and the attempt count stays as it was.
    if (live.sendWait) {
      const dispatch = pendingDispatchRecord({
        ...(live.dispatch || {}), mode: 'submit', round, requestedAt: nowMs, attempts: Number(live.dispatch?.attempts) || 1,
      }, nowMs);
      transaction.set(flowRef, { sendWait: null, dispatch }, { merge: true });
      transaction.set(orderRef, { automationDueAt: computeDueAt({ ...live, sendWait: null, dispatch }) }, { merge: true });
    }
    return { wait: false, reserved };
  });
}

/**
 * A send the owner makes by hand (extension click, «segna come inviata»): counted in the ledgers, never blocked.
 * Idempotent per order and round. Does nothing while the limits are off.
 */
export async function recordManualSend({ db, orderId, nowMs = Date.now(), read = undefined, config = null }) {
  const cfg = config || await readSendLimitsConfig(read);
  if (!cfg.enabled) return { recorded: false, disabled: true };
  return db.runTransaction(async (transaction) => {
    const [orderSnap, flowSnap, draftSnap] = await Promise.all([
      transaction.get(orderRefFor(db, orderId)), transaction.get(flowRefFor(db, orderId)), transaction.get(draftRefFor(db, orderId)),
    ]);
    const round = Number(flowSnap.data()?.round) || 1;
    const keys = limitKeys(orderSnap.data() || {}, draftSnap.data() || {});
    const ids = [keys.portal, keys.employer].filter(Boolean);
    const snapshots = await Promise.all(ids.map((id) => transaction.get(ledgerRef(db, id))));
    ids.forEach((id, index) => {
      const ledger = normalizeLedger(snapshots[index].data(), nowMs);
      const previous = ledger.entries.find((entry) => entry.o === orderId && entry.r === round);
      const entry = { o: orderId, r: round, at: previous?.at ?? nowMs, st: 'counted', manual: true };
      transaction.set(ledgerRef(db, id), ledgerDocument({
        ...ledger, entries: [...ledger.entries.filter((other) => other !== previous), entry],
      }));
    });
    return { recorded: ids.length > 0, round };
  });
}
