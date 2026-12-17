/**
 * What the owner's panel shows as «Invii per portale»: for the last 7 and 30 days, per portal family, how many
 * applications left, how many without a hand on them, by which channel, the top causes of the orders still stuck
 * and the median time from payment to send. Also the split by payment option and the refused charges.
 *
 * Pure: the endpoint (assistedApplicationAdminCore.js handleSendStats) reads the orders and hands them here, so the
 * calculation is tested on invented orders. The sums carry no personal data: no names, no order ids.
 *
 * «Senza intervento a mano» = the send went out by the robot (`submittedVia` portal or email) and the flow's
 * history never entered `owner_takeover`.
 */

import { stuckCauseFor } from './assistedApplicationHoldCauses.js';
import { totalRunStats } from './assistedApplicationRunStats.js';

export const SEND_STATS_WINDOWS_DAYS = Object.freeze({ week: 7, month: 30 });
/** The orders read at all: older ones are not looked at (the endpoint's query bound). */
export const SEND_STATS_MAX_AGE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const AUTOMATIC_CHANNELS = new Set(['portal', 'email']);
const FALLBACK_FAMILY = 'unknown';

/** Epoch ms of a Firestore Timestamp, a Date, an ISO string or a number; 0 when there is none. */
export function millisOf(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return Number(value.toMillis()) || 0;
  if (typeof value.toDate === 'function') return value.toDate().getTime() || 0;
  if (value instanceof Date) return value.getTime() || 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function medianOf(values) {
  const sorted = values.filter((value) => Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

/** The channel a sent order left by: portal, email, owner (by hand), owner_extension, whatsapp, postal, candidate, or '' when unrecorded. */
export function sendChannelOf(flow) {
  return String(flow?.submittedVia || '').toLowerCase();
}

export function hadOwnerTakeover(flow) {
  return (Array.isArray(flow?.history) ? flow.history : []).some((entry) => entry?.state === 'owner_takeover');
}

/** The portal family of an order, from the draft's own channel (the existing ATS classification). */
export function familyOf(draft) {
  const type = String(draft?.channel?.type || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (!type) return { family: FALLBACK_FAMILY, label: 'Non classificato' };
  const label = String(draft?.channel?.label || '').trim().slice(0, 60);
  return { family: type, label: label || (type === 'unknown' ? 'Non classificato' : type) };
}

function emptyRow(family, label) {
  return {
    family, label, sent: 0, automatic: 0, manual: 0, extension: 0, email: 0, other: 0,
    medianPayToSendMs: null, medianRunMs: null, inputTokens: 0, outputTokens: 0, tokenOrders: 0, topCauses: [],
  };
}

function addSent(row, flow) {
  const channel = sendChannelOf(flow);
  row.sent += 1;
  if (AUTOMATIC_CHANNELS.has(channel) && !hadOwnerTakeover(flow)) row.automatic += 1;
  if (channel === 'owner') row.manual += 1;
  else if (channel === 'owner_extension') row.extension += 1;
  else if (channel === 'email') row.email += 1;
  else if (channel !== 'portal') row.other += 1;
}

/**
 * @param {object} args
 * @param {Array<{order: object, flow?: object|null, draft?: object|null}>} args.orders paid orders of the last 90 days
 * @param {number} [args.nowMs]
 */
export function buildSendStats({ orders, nowMs = Date.now() }) {
  const items = (orders || []).map(({ order, flow, draft }) => {
    const submissionStatus = String(order?.submissionStatus || '');
    return {
      order: order || {},
      flow: flow || null,
      draft: draft || null,
      paidMs: millisOf(order?.paidAt),
      sentMs: submissionStatus === 'submitted' ? millisOf(order?.submittedAt) || millisOf(order?.updatedAt) : 0,
      submissionStatus,
    };
  }).filter((item) => item.paidMs >= nowMs - SEND_STATS_MAX_AGE_DAYS * DAY_MS || item.sentMs >= nowMs - SEND_STATS_MAX_AGE_DAYS * DAY_MS);

  const windows = {};
  for (const [name, days] of Object.entries(SEND_STATS_WINDOWS_DAYS)) {
    const since = nowMs - days * DAY_MS;
    const rows = new Map();
    const totals = emptyRow('all', 'Tutti i portali');
    const rowFor = (item) => {
      const { family, label } = familyOf(item.draft);
      if (!rows.has(family)) rows.set(family, { row: emptyRow(family, label), pay: [], run: [], causes: new Map() });
      return rows.get(family);
    };
    const totalPay = [];
    const totalRun = [];
    const totalCauses = new Map();
    const payment = new Map();
    let chargeFailed = 0;

    for (const item of items) {
      const sentInWindow = item.sentMs >= since;
      const paidInWindow = item.paidMs >= since;
      if (sentInWindow) {
        const bucket = rowFor(item);
        addSent(bucket.row, item.flow);
        addSent(totals, item.flow);
        if (item.paidMs && item.sentMs >= item.paidMs) { bucket.pay.push(item.sentMs - item.paidMs); totalPay.push(item.sentMs - item.paidMs); }
        const run = totalRunStats(item.flow);
        if (run.phases) {
          bucket.run.push(run.ms); totalRun.push(run.ms);
          for (const target of [bucket.row, totals]) {
            if (run.tokenPhases) { target.inputTokens += run.inputTokens; target.outputTokens += run.outputTokens; target.tokenOrders += 1; }
          }
        }
      }
      if (paidInWindow) {
        const option = String(item.order.paymentOption || '').replace(/[^a-z0-9_-]/gi, '').toLowerCase().slice(0, 30) || 'subito';
        const entry = payment.get(option) || { option, orders: 0, sent: 0, stuck: 0 };
        entry.orders += 1;
        const cause = item.submissionStatus === 'submitted' ? null : stuckCauseFor({
          submissionStatus: item.submissionStatus, hasCv: Boolean(item.order.cvStorageKey), candidateStaleArchivedAt: item.order.candidateStaleArchivedAt,
          automation: { flow: item.flow },
        });
        if (item.submissionStatus === 'submitted') entry.sent += 1;
        if (cause) {
          entry.stuck += 1;
          const bucket = rowFor(item);
          for (const map of [bucket.causes, totalCauses]) {
            const current = map.get(cause.key) || { key: cause.key, label: cause.label, count: 0 };
            current.count += 1;
            map.set(cause.key, current);
          }
        }
        payment.set(option, entry);
        const held = Array.isArray(item.flow?.heldBy) ? item.flow.heldBy : [];
        if (held.includes('charge_failed') || item.order.paymentStatus === 'charge_failed') chargeFailed += 1;
      }
    }

    const top = (map) => [...map.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'it')).slice(0, 3);
    totals.medianPayToSendMs = medianOf(totalPay);
    totals.medianRunMs = medianOf(totalRun);
    totals.topCauses = top(totalCauses);
    const families = [...rows.values()].map(({ row, pay, run, causes }) => ({
      ...row, medianPayToSendMs: medianOf(pay), medianRunMs: medianOf(run), topCauses: top(causes),
    })).filter((row) => row.sent > 0 || row.topCauses.length > 0)
      .sort((a, b) => b.sent - a.sent || a.label.localeCompare(b.label, 'it'));
    windows[name] = {
      days,
      totals,
      families,
      byPaymentOption: [...payment.values()].sort((a, b) => b.orders - a.orders),
      chargeFailed,
    };
  }
  return { generatedAt: nowMs, maxAgeDays: SEND_STATS_MAX_AGE_DAYS, windows };
}
