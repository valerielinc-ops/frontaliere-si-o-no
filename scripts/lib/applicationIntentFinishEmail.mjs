/**
 * Who gets the «your application is half done» version of the application-intent
 * reminder, when, and with which choices. Everything here applies only while
 * APPLICATION_INTENT_FINISH_EMAIL_ENABLED is `true`; off, the sender behaves as
 * before and reads none of this.
 */

import { createHash } from 'node:crypto';

import {
  ASSISTED_APPLICATIONS_COLLECTION,
  ASSISTED_APPLICATION_CHECKOUT_INITIATIONS,
  ASSISTED_APPLICATION_PAYMENT_RECOVERY_COLLECTION,
} from '../../functions/src/assistedApplicationConstants.js';
import { APPLICATION_INTENT_REMINDER_DELIVERIES_COLLECTION } from '../../functions/src/applicationIntentPrivacy.js';
import { isAddressSuppressed } from '../../services/emailSuppression.mjs';
import { isAdvertisingOptedOut } from '../../services/publisherBlastMatch.mjs';
import { timestampMillis } from './applicationIntentReminder.mjs';

export const APPLICATION_INTENT_FINISH_FLAG = 'APPLICATION_INTENT_FINISH_EMAIL_ENABLED';
/** Quiet period after the click; the previous one is APPLICATION_INTENT_REMINDER_DELAY_MS (48 h). */
export const APPLICATION_INTENT_FINISH_DELAY_MS = 3 * 60 * 60 * 1000;
export const APPLICATION_INTENT_FINISH_MIN_GAP_MS = 7 * 86400000;
export const APPLICATION_INTENT_FINISH_HOLDOUT_PERCENT = 10;

/** Accounts that saw and accepted the communications notice. Sign-in alone is not consent. */
const CONSENT_ACTS = new Set(['registration_terms_acceptance', 'communications_banner_confirm_click']);
/** A ledger row in one of these states used up the recipient's weekly slot. */
const SLOT_STATES = new Set(['sending', 'sent', 'unknown', 'holdout']);
const UNPAID_STATUSES = new Set(['', 'pending', 'failed']);

const flag = (value) => String(value ?? '').trim().toLowerCase() === 'true';

export function isFinishEmailEnabled(env = process.env) {
  return flag(env[APPLICATION_INTENT_FINISH_FLAG]);
}

/**
 * What the job page offers today, read from the same parameters as the site:
 * the rewarded video unless its kill switch is on, and the paid choice on top
 * of it under ASSISTED_APPLICATION_OFFERWALL_FALLBACK.
 */
export function finishEmailOffers(env = process.env) {
  const video = !flag(env.KILL_ASSISTED_APPLICATION_REWARDED_AD);
  return { video, paid: video && flag(env.ASSISTED_APPLICATION_OFFERWALL_FALLBACK) };
}

/** `paid` and/or `video`; `apply` alone when the job page offers neither (in-house forms included). */
export function finishChoicesForJob(job, offers) {
  if (job?.applyMode === 'in_house' || job?.applyMode === 'forward_email') return ['apply'];
  const choices = [offers?.paid ? 'paid' : null, offers?.video ? 'video' : null].filter(Boolean);
  return choices.length ? choices : ['apply'];
}

export function finishEmailRecipientBlock(subscriber) {
  const act = String(subscriber?.consent_act ?? subscriber?.consentAct ?? '').trim().toLowerCase();
  // An address typed under the notice counts; the older gates never showed it.
  const typedUnderNotice = act === 'typed_email_submit' && subscriber.consent_text_displayed === true;
  if (!CONSENT_ACTS.has(act) && !typedUnderNotice) return 'no_valid_consent';
  if (isAdvertisingOptedOut(subscriber)) return 'advertising_opt_out';
  if (isAddressSuppressed(subscriber.status)) return 'address_suppressed';
  return null;
}

/** Stable per person, so the withheld group never receives the email on a later run. */
export function finishEmailArm(uid) {
  const bucket = createHash('sha256')
    .update(`application-intent-finish-holdout:v1:${uid}`)
    .digest()
    .readUInt32BE(0) % 100;
  return bucket < APPLICATION_INTENT_FINISH_HOLDOUT_PERCENT ? 'holdout' : 'treatment';
}

/**
 * Whether an order closes the matter for this email: paid, under way, sent, or
 * with a chosen or attempted payment (those belong to the payment reminders). A
 * checkout the offer opened by itself does not.
 */
function orderSettles(order) {
  return order.billingMode === 'application_concierge'
    || !UNPAID_STATUSES.has(String(order.paymentStatus || ''))
    || Boolean(order.submissionStatus && order.submissionStatus !== 'awaiting_payment')
    || order.submittedAt != null
    || order.checkoutInitiation === ASSISTED_APPLICATION_CHECKOUT_INITIATIONS.EXPLICIT
    || Boolean(order.paymentAttemptSeenAt);
}

function orderIsForJob(order, job) {
  if (order.jobId && String(order.jobId) === String(job?.id || '')) return true;
  const slug = String(order.jobUrl || '').split(/[?#]/)[0].replace(/\/+$/, '').split('/').pop();
  return Boolean(slug) && [job?.slug, ...Object.values(job?.slugByLocale || {})].includes(slug);
}

const docsOf = (snapshot) => snapshot?.docs || [];

/**
 * The recipient's history: whether this email (or the older reminder) reached
 * them in the last 7 days, and which jobs are no longer theirs to finish.
 * Throws on a failed read: the caller skips the person.
 */
export async function loadFinishEmailHistory(db, uid, nowMs) {
  const [deliveries, orders, recovery] = await Promise.all([
    db.collection(APPLICATION_INTENT_REMINDER_DELIVERIES_COLLECTION).where('uid', '==', uid).get(),
    db.collection(ASSISTED_APPLICATIONS_COLLECTION).where('userId', '==', uid).get(),
    db.collection(ASSISTED_APPLICATION_PAYMENT_RECOVERY_COLLECTION).where('userId', '==', uid).get(),
  ]);
  const recentlyEmailed = docsOf(deliveries).some((doc) => {
    const data = doc.data() || {};
    const at = timestampMillis(data.sent_at) ?? timestampMillis(data.claimed_at);
    return SLOT_STATES.has(data.state) && at !== null && nowMs - at < APPLICATION_INTENT_FINISH_MIN_GAP_MS;
  });
  // Both the per-account state and the per-digest records name the reminded orders.
  const reminded = new Set();
  for (const doc of docsOf(recovery)) {
    const data = doc.data() || {};
    for (const id of [...(data.orderIds || []), ...Object.keys(data.orders || {})]) reminded.add(String(id));
  }
  const closed = docsOf(orders)
    .map((doc) => ({ id: String(doc.id), ...(doc.data() || {}) }))
    .filter((order) => reminded.has(order.id) || orderSettles(order));
  return {
    recentlyEmailed,
    isSettled: (entry) => closed.some((order) => orderIsForJob(order, entry.sourceJob)),
  };
}
