import { buildAssistedApplicationEvent } from './assistedApplicationAudit.js';
import { ASSISTED_APPLICATIONS_COLLECTION, hasUnpaidSubmissionDecline } from './assistedApplicationConstants.js';
import { FieldValue } from 'firebase-admin/firestore';
import { candidateWithEdits } from './assistedApplicationCandidateEdits.js';
import { recordOutboundMail } from './assistedApplicationOutboundMail.js';
import { readConciergeSlot, releaseConciergeSlot } from './assistedApplicationWithdrawal.js';
import { replySubject, employerMailIdentity, textToHtml } from './assistedApplicationEmployerMail.js';
import { FOLLOWUP_SENDING_STALE_MS, followupRefFor } from './assistedApplicationFollowup.js';

export function withdrawalThread({ subject, messageId }, ownMessageId) {
  return {
    subject: replySubject(subject),
    headers: {
      'Message-ID': ownMessageId,
      ...(messageId ? { 'In-Reply-To': messageId, References: messageId } : {}),
    },
  };
}

export function employerWithdrawalText({ language, role, sentDate, name }) {
  const copy = {
    it: `Desidero ritirare la mia candidatura per il ruolo di ${role}, inviata il ${sentDate}. Grazie per l’attenzione.`,
    de: `Ich möchte meine Bewerbung für die Stelle als ${role} vom ${sentDate} zurückziehen. Vielen Dank für Ihre Aufmerksamkeit.`,
    fr: `Je souhaite retirer ma candidature au poste de ${role}, envoyée le ${sentDate}. Merci de votre attention.`,
    en: `I would like to withdraw my application for ${role}, submitted on ${sentDate}. Thank you for your consideration.`,
  };
  return `${copy[language] || copy.it}\n\n${name}`;
}

export async function markUnpaidWithdrawalDue({ db, orderId, nowMs }) {
  const ref = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  const followupRef = followupRefFor(db, orderId);
  return db.runTransaction(async transaction => {
    const order = (await transaction.get(ref)).data();
    const deadline = Number(order?.submissionCharge?.dunning?.deadlineAt);
    if (!deadline || deadline > nowMs || order.unpaidWithdrawal || !hasUnpaidSubmissionDecline(order)) return false;
    const followup = (await transaction.get(followupRef)).data();
    if (followup?.state === 'sending' && nowMs - Number(followup.sendingSince) <= FOLLOWUP_SENDING_STALE_MS) return false;
    const draft = (await transaction.get(ref.collection('ai_drafts').doc('current'))).data() || {};
    const flow = (await transaction.get(ref.collection('automation').doc('flow'))).data() || {};
    const { identity } = candidateWithEdits({ order, draft, flow });
    const language = draft.language || order.language || 'it';
    const preview = employerWithdrawalText({
      language, role: order.jobTitle, name: identity.name,
      sentDate: employerWithdrawalDate(order, { language, dueAt: nowMs }),
    });
    const outbound = order.outboundMail?.find(item => item.to && Number(item.at) === Number(followup?.submittedAt ?? order.submittedAt));
    const to = followup?.to || outbound?.to || order.outboundMail?.find(item => item.to)?.to;
    transaction.set(ref, {
      followupDueAt: null,
      unpaidWithdrawal: {
        status: 'due',
        dueAt: nowMs,
        language,
        preview,
        channel: to ? 'email' : 'manual',
        ...(to ? { to, subject: followup?.subject || outbound?.subject || '',
          messageId: followup?.messageId || outbound?.messageIds?.[0] || '' } : {}),
      },
    }, { merge: true });
    transaction.set(followupRef, { state: 'stopped', stopReason: 'unpaid_withdrawal_due', dueAt: null }, { merge: true });
    transaction.set(ref.collection('events').doc('unpaid-withdrawal-due'),
      buildAssistedApplicationEvent('unpaid_withdrawal_due', { at: nowMs }));
    return true;
  });
}

function withdrawalMessageId(orderId, sentAt) {
  return `<wd-${orderId.replace(/[^A-Za-z0-9_-]/g, '')}-${sentAt}@candidature.frontaliereticino.ch>`;
}

function withdrawalPaymentConfirmed(order) {
  return order.paymentStatus === 'paid' || Boolean(order.paidAt && order.checkoutSessionStatus === 'completed');
}

export async function actOnUnpaidWithdrawal({ db, orderId, action, actor, sendCascade, nowMs }) {
  const ref = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  const flowRef = ref.collection('automation').doc('flow');
  const draftRef = ref.collection('ai_drafts').doc('current');
  function closeAsPaid(transaction, patch = {}) {
    transaction.set(ref, {
      unpaidWithdrawal: { ...patch, status: 'paid_before_withdrawal', closedAt: nowMs, by: actor },
      submissionCharge: { dunning: { closedAt: nowMs, closeReason: 'payment_confirmed' } },
    }, { merge: true });
    return { status: 'paid_before_withdrawal' };
  }
  async function finish(transaction, order, patch) {
    const slot = await readConciergeSlot(transaction, db, order);
    const release = !order.conciergeSlotReleasedAt && slot?.service && slot.proposal?.status === 'accepted'
      && slot.proposal.childApplicationId === orderId && !slot.proposal.withdrawnAt;
    if (release) releaseConciergeSlot(transaction, slot, {
      orderId, nowMs, declineReason: 'unpaid_fee', requestedBy: actor, requestPrefix: 'unpaid-withdrawal',
    });
    if (withdrawalPaymentConfirmed(order) && !order.unpaidWithdrawal.paymentAfterWithdrawalAt) {
      recordPaymentAfterUnpaidWithdrawal(transaction, ref, nowMs);
    }
    transaction.set(ref, {
      unpaidWithdrawal: { ...patch, status: 'sent', sentAt: nowMs, by: actor },
      submissionStatus: 'withdrawn', withdrawalReason: 'unpaid_fee', withdrawnAt: nowMs,
      chargePending: false, cardToDeactivate: true,
      ...(release ? { conciergeSlotReleasedAt: nowMs } : {}),
      submissionCharge: { dunning: { closedAt: nowMs, closeReason: 'withdrawn' } },
    }, { merge: true });
    transaction.set(flowRef, { state: 'withdrawn', withdrawnReason: 'unpaid_fee', withdrawnAt: nowMs }, { merge: true });
  }
  const claim = await db.runTransaction(async transaction => {
    const order = (await transaction.get(ref)).data();
    const withdrawal = order?.unpaidWithdrawal;
    if (order?.retentionPurgedAt || order?.retentionPurgingAt) return { status: 'order_purged' };
    const verifiesOutcome = action === 'confirm_sent' || action === 'confirm_not_sent';
    const accepted = verifiesOutcome ? withdrawal?.status === 'unknown'
      : withdrawal?.status === 'due' || (withdrawal?.status === 'unknown' && ['manual', 'keep'].includes(action));
    if (!accepted) return { status: withdrawal?.status || 'not_due' };
    const unknownAt = withdrawal.unknownAt ?? withdrawal.sendingAt ?? nowMs;
    if (action === 'confirm_sent') {
      const sentMessageId = withdrawal.sendingAt == null ? null : withdrawalMessageId(orderId, withdrawal.sendingAt);
      const verified = { channel: 'email', unknownAt, verifiedBy: actor, verifiedAt: nowMs,
        ...(sentMessageId ? { sentMessageId } : {}) };
      const paid = withdrawalPaymentConfirmed(order);
      if (paid) {
        closeAsPaid(transaction, { ...verified, paymentBeforeWithdrawalConfirmedAt: nowMs });
        transaction.set(ref.collection('events').doc('payment-before-withdrawal-confirmed'),
          buildAssistedApplicationEvent('payment_before_withdrawal_confirmed', { at: nowMs, by: actor }));
      } else {
        await finish(transaction, order, verified);
      }
      return { status: paid ? 'paid_before_withdrawal' : 'sent', outbound: {
        messageIds: sentMessageId ? [sentMessageId] : [], to: withdrawal.to,
        subject: replySubject(withdrawal.subject), at: withdrawal.sendingAt ?? nowMs,
      } };
    }
    if (action === 'confirm_not_sent') {
      transaction.set(ref, { unpaidWithdrawal: {
        status: 'due', unknownAt, verifiedNotSentAt: nowMs, verifiedNotSentBy: actor, sendingAt: FieldValue.delete(),
      } }, { merge: true });
      return { status: 'due' };
    }
    if (withdrawal.status === 'due' && withdrawalPaymentConfirmed(order)) return closeAsPaid(transaction);
    if (action === 'keep') {
      transaction.set(ref, {
        unpaidWithdrawal: { status: 'kept', closedAt: nowMs, by: actor },
        chargePending: false, cardToDeactivate: true,
        submissionCharge: { dunning: { closedAt: nowMs, closeReason: 'owner_kept' } },
      }, { merge: true });
      return { status: 'kept' };
    }
    if (action === 'manual') {
      await finish(transaction, order, { channel: 'manual', to: FieldValue.delete() });
      return { status: 'sent' };
    }
    if (withdrawal.channel !== 'email' || !sendCascade) return { status: 'email_unavailable' };
    const draft = (await transaction.get(draftRef)).data() || {};
    const flow = (await transaction.get(flowRef)).data() || {};
    transaction.set(ref, { unpaidWithdrawal: { status: 'sending', sendingAt: nowMs, by: actor } }, { merge: true });
    return { status: 'sending', order, withdrawal, draft, flow };
  });
  if (claim.outbound) {
    await recordOutboundMail(db, orderId, claim.outbound);
    return { status: claim.status, verifiedSent: true };
  }
  if (!claim.order) return claim;
  const { order, withdrawal, draft, flow } = claim;
  const { identity } = candidateWithEdits({ order, draft, flow });
  const { from, replyTo, providers, ...providerOptions } = employerMailIdentity(order, identity);
  const ownMessageId = withdrawalMessageId(orderId, nowMs);
  const thread = withdrawalThread(withdrawal, ownMessageId);
  const text = withdrawal.preview;
  const cancelled = await db.runTransaction(async transaction => {
    const current = (await transaction.get(ref)).data();
    if (current?.unpaidWithdrawal?.status !== 'sending' || current.unpaidWithdrawal.sendingAt !== nowMs) {
      return { status: current?.unpaidWithdrawal?.status || 'not_due' };
    }
    return withdrawalPaymentConfirmed(current) ? closeAsPaid(transaction) : null;
  });
  if (cancelled) return cancelled;
  let status = 'unknown';
  try {
    const result = await sendCascade([{
      payload: { from, to: [withdrawal.to], ...thread, text, html: textToHtml(text), replyTo, tracking: false, openTracking: false },
      recipient: { email: withdrawal.to },
      meta: { orderId, key: 'employer_unpaid_withdrawal' },
    }], { delayMs: 0, forceProvider: providers, ...providerOptions });
    if (result.sent.length && !result.failed.length) status = 'sent';
  } catch {
    // Delivery might already have happened.
  }
  await db.runTransaction(async transaction => {
    const current = (await transaction.get(ref)).data();
    if (!['sending', 'unknown'].includes(current?.unpaidWithdrawal?.status)
      || current.unpaidWithdrawal.sendingAt !== nowMs) return;
    if (status === 'sent') await finish(transaction, current, { sentMessageId: ownMessageId });
    else transaction.set(ref, { unpaidWithdrawal: {
      status, unknownAt: current.unpaidWithdrawal.status === 'unknown' ? current.unpaidWithdrawal.unknownAt ?? nowMs : nowMs,
    } }, { merge: true });
  });
  if (status === 'sent') await recordOutboundMail(db, orderId, {
    messageIds: [ownMessageId], to: withdrawal.to, subject: thread.subject, at: nowMs,
  });
  return { status };
}

export function recordPaymentAfterUnpaidWithdrawal(transaction, ref, nowMs) {
  transaction.set(ref, { unpaidWithdrawal: { paymentAfterWithdrawalAt: nowMs } }, { merge: true });
  transaction.set(ref.collection('events').doc('payment-after-unpaid-withdrawal'),
    buildAssistedApplicationEvent('payment_after_unpaid_withdrawal', { at: nowMs }));
}

export function employerWithdrawalDate(order, withdrawal) {
  const date = order.submittedAt?.toMillis?.() ?? order.submittedAt ?? withdrawal.dueAt;
  const language = ['it', 'de', 'fr', 'en'].includes(withdrawal.language) ? withdrawal.language : 'it';
  return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'Europe/Zurich' })
    .format(Number.isFinite(Number(date)) ? Number(date) : Date.parse(date) || withdrawal.dueAt);
}

export async function expireUnpaidWithdrawalSend({ db, orderId, nowMs }) {
  const ref = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  await db.runTransaction(async transaction => {
    const withdrawal = (await transaction.get(ref)).data()?.unpaidWithdrawal;
    if (withdrawal?.status === 'sending' && nowMs - withdrawal.sendingAt > FOLLOWUP_SENDING_STALE_MS) {
      transaction.set(ref, { unpaidWithdrawal: { status: 'unknown', unknownAt: nowMs } }, { merge: true });
    }
  });
}
