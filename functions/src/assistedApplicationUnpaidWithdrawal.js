import { deactivateSumUpCheckout, retrieveSumUpCheckout } from './sumupAssistedApplicationCore.js';
import { randomUUID } from 'node:crypto';
import { buildAssistedApplicationEvent } from './assistedApplicationAudit.js';
import { ASSISTED_APPLICATIONS_COLLECTION, ASSISTED_APPLICATION_PAYMENT_SECRETS_COLLECTION, hasUnpaidSubmissionDecline } from './assistedApplicationConstants.js';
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

export async function actOnUnpaidWithdrawal({ db, orderId, action, actor, sendCascade, nowMs, sumup = { deactivate: deactivateSumUpCheckout, retrieve: retrieveSumUpCheckout } }) {
  const ref = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(orderId);
  const flowRef = ref.collection('automation').doc('flow');
  const draftRef = ref.collection('ai_drafts').doc('current');
  function closeAsPaid(transaction, patch = {}, closeReason = 'payment_confirmed') {
    transaction.set(ref, {
      unpaidWithdrawal: {
        ...patch,
        status: 'paid_before_withdrawal',
        closedAt: nowMs,
        by: actor,
        sendIntentId: FieldValue.delete(),
        dispatchStartedAt: FieldValue.delete(),
      },
      submissionCharge: { dunning: { closedAt: nowMs, closeReason } },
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
    const applied = applyHeldWithdrawalPayment(transaction, ref, order.unpaidWithdrawal, nowMs, 'sent');
    if ((applied || withdrawalPaymentConfirmed(order)) && !order.unpaidWithdrawal.paymentAfterWithdrawalAt) {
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
  const intentId = randomUUID();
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
        status: 'due', unknownAt, verifiedNotSentAt: nowMs, verifiedNotSentBy: actor,
        sendingAt: FieldValue.delete(), sendIntentId: FieldValue.delete(), sendIntentAt: FieldValue.delete(),
        dispatchStartedAt: FieldValue.delete(),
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
    transaction.set(ref, { unpaidWithdrawal: { status: 'claimed', claimId: intentId, claimedAt: nowMs, by: actor } }, { merge: true });
    return { status: 'claimed', order, withdrawal, draft, flow };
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
  // This write establishes the ordering with the payment transaction.
  const intent = await db.runTransaction(async transaction => {
    const current = (await transaction.get(ref)).data();
    if (current?.unpaidWithdrawal?.status !== 'claimed' || current.unpaidWithdrawal.claimId !== intentId) {
      return { status: current?.unpaidWithdrawal?.status || 'not_due' };
    }
    if (withdrawalPaymentConfirmed(current)) return closeAsPaid(transaction);
    const secrets = (await transaction.get(db.collection(ASSISTED_APPLICATION_PAYMENT_SECRETS_COLLECTION).doc(orderId))).data();
    const charge = secrets?.charge;
    if (Number(charge?.leaseUntil) > nowMs || charge?.phase === 'putting'
      || ['charging', 'unknown'].includes(current.submissionCharge?.status)
      || current.checkoutSessionStatus === 'creating') {
      transaction.set(ref, { unpaidWithdrawal: { status: 'due' } }, { merge: true });
      return { status: 'payment_in_progress' };
    }
    transaction.set(ref, { unpaidWithdrawal: {
      status: 'sending', sendingAt: nowMs, sendIntentAt: nowMs, sendIntentId: intentId,
      dispatchStartedAt: FieldValue.delete(),
    } }, { merge: true });
    return { status: 'sending', sendIntentId: intentId, checkoutId: current.sumupCheckoutId || null,
      unsupportedCheckout: Boolean(current.stripeCheckoutSessionId || current.stripeSessionId) && current.paymentProvider !== 'sumup' };
  });
  if (intent.sendIntentId !== intentId) return intent;
  let checkoutResult = intent.unsupportedCheckout ? 'failed' : 'closed';
  if (intent.checkoutId) {
    try {
      let checkout = await sumup.retrieve(intent.checkoutId);
      if (checkout?.id === intent.checkoutId && checkout.status !== 'EXPIRED' && checkout.status !== 'PAID') {
        try {
          await sumup.deactivate(intent.checkoutId);
        } catch {
          checkoutResult = 'failed';
        }
        checkout = await sumup.retrieve(intent.checkoutId);
      }
      const transactions = Array.isArray(checkout?.transactions) ? checkout.transactions : [];
      if (checkout?.id !== intent.checkoutId) checkoutResult = 'failed';
      else if (checkout.status === 'PAID') {
        const { applyAssistedApplicationSumUpCheckout } = await import('./assistedApplicationSumupWebhook.js');
        await applyAssistedApplicationSumUpCheckout(checkout, { db: () => db });
        checkoutResult = 'payment';
      } else if (transactions.some(entry => ['PENDING', 'SUCCESSFUL'].includes(entry.status))) checkoutResult = 'payment';
      else if (checkout.status !== 'EXPIRED') checkoutResult = 'failed';
    } catch {
      checkoutResult = 'failed';
    }
  }
  // SumUp confirms EXPIRED before sending. No replacement checkout or saved-card attempt can start under this intent.
  const cancelled = await db.runTransaction(async transaction => {
    const current = (await transaction.get(ref)).data();
    if (current?.unpaidWithdrawal?.status !== 'sending' || current.unpaidWithdrawal.sendIntentId !== intentId) {
      return { status: current?.unpaidWithdrawal?.status || 'not_due' };
    }
    if (applyHeldWithdrawalPayment(transaction, ref, current.unpaidWithdrawal, nowMs, 'paid_before_withdrawal')
      || withdrawalPaymentConfirmed(current)) return closeAsPaid(transaction);
    if (checkoutResult === 'payment') {
      closeAsPaid(transaction, {}, 'payment_in_progress');
      return { status: 'payment_in_progress' };
    }
    if (checkoutResult === 'failed' || (current.sumupCheckoutId || null) !== intent.checkoutId) {
      transaction.set(ref, { unpaidWithdrawal: {
        status: 'due', deactivationFailedAt: nowMs, sendIntentId: FieldValue.delete(), sendIntentAt: FieldValue.delete(),
      } }, { merge: true });
      transaction.set(ref.collection('events').doc(`withdrawal-deactivation-failed-${intentId}`),
        buildAssistedApplicationEvent('unpaid_withdrawal_deactivation_failed', { at: nowMs, by: actor }));
      return { status: 'deactivation_failed' };
    }
    return null;
  });
  if (cancelled) return cancelled;
  // Linearize delivery against payment writes after checkout cancellation. A capture
  // committed after the previous read is still held while status is `sending`; this
  // transaction applies it and closes the withdrawal before the mail provider is called.
  const dispatch = await db.runTransaction(async transaction => {
    const current = (await transaction.get(ref)).data();
    const active = current?.unpaidWithdrawal;
    if (active?.status !== 'sending' || active.sendIntentId !== intentId) {
      return { status: active?.status || 'not_due' };
    }
    if (applyHeldWithdrawalPayment(transaction, ref, active, nowMs, 'paid_before_withdrawal')
      || withdrawalPaymentConfirmed(current)) return closeAsPaid(transaction);
    if ((current.sumupCheckoutId || null) !== intent.checkoutId) {
      transaction.set(ref, { unpaidWithdrawal: {
        status: 'due', deactivationFailedAt: nowMs, sendIntentId: FieldValue.delete(),
        sendIntentAt: FieldValue.delete(), dispatchStartedAt: FieldValue.delete(),
      } }, { merge: true });
      transaction.set(ref.collection('events').doc(`withdrawal-deactivation-failed-${intentId}`),
        buildAssistedApplicationEvent('unpaid_withdrawal_deactivation_failed', { at: nowMs, by: actor }));
      return { status: 'deactivation_failed' };
    }
    transaction.set(ref, { unpaidWithdrawal: { dispatchStartedAt: nowMs } }, { merge: true });
    return { status: 'dispatch_started', sendIntentId: intentId };
  });
  if (dispatch.sendIntentId !== intentId) return dispatch;
  async function authorizeWithdrawalDispatch() {
    return db.runTransaction(async transaction => {
      const current = (await transaction.get(ref)).data();
      const active = current?.unpaidWithdrawal;
      if (active?.status !== 'sending' || active.sendIntentId !== intentId) {
        return { allowed: false, status: active?.status || 'not_due' };
      }
      if (applyHeldWithdrawalPayment(transaction, ref, active, nowMs, 'paid_before_withdrawal')
        || withdrawalPaymentConfirmed(current)) {
        return { ...closeAsPaid(transaction), allowed: false };
      }
      return { allowed: true, status: 'dispatch_started' };
    });
  }
  // A payment may be recorded after the dispatch-intent transaction resolves.
  // Reconcile it before invoking the mail cascade, then repeat the same check at
  // the provider-attempt boundary to close the async gap inside the cascade.
  const beforeSend = await authorizeWithdrawalDispatch();
  if (!beforeSend.allowed) return { status: beforeSend.status };
  let status = 'unknown';
  let confirmedNotSent = false;
  try {
    // Any capture reported during sending is held until this delivery result is known.
    // This function verifies the SumUp checkout is EXPIRED and reconciles a capture preceding deactivation.
    // claimAttempt (assistedApplicationSubmissionCharge.js) rejects saved-card attempts during withdrawal.
    // handleCreateAssistedApplicationCheckout (assistedApplicationCheckout.js) rejects new checkouts for this order.
    // inspectPendingAssistedApplicationPayment (assistedApplicationPaymentRecovery.js) rejects manual recovery.
    const result = await sendCascade([{
      payload: { from, to: [withdrawal.to], ...thread, text, html: textToHtml(text), replyTo, tracking: false, openTracking: false },
      recipient: { email: withdrawal.to },
      meta: { orderId, key: 'employer_unpaid_withdrawal' },
    }], {
      delayMs: 0,
      forceProvider: providers,
      ...providerOptions,
      beforeProviderAttempt: async () => {
        const authorization = await authorizeWithdrawalDispatch();
        return authorization.allowed
          ? { allowed: true }
          : { allowed: false, reason: `withdrawal-${authorization.status}` };
      },
    });
    if (result.sent.length && !result.failed.length) status = 'sent';
    confirmedNotSent = !result.sent.length && result.failed.length > 0
      && result.failed.every(entry => entry.ambiguousDelivery === false);
  } catch {
    // Delivery might already have happened.
  }
  const settled = await db.runTransaction(async transaction => {
    const current = (await transaction.get(ref)).data();
    const active = current?.unpaidWithdrawal;
    if (!['sending', 'unknown'].includes(active?.status) || active.sendIntentId !== intentId) {
      return { status: active?.status || 'not_due', finalized: false };
    }
    if (status === 'sent') {
      await finish(transaction, current, { sentMessageId: ownMessageId });
    } else if (confirmedNotSent && (applyHeldWithdrawalPayment(transaction, ref, active, nowMs, 'paid_before_withdrawal')
      || withdrawalPaymentConfirmed(current))) {
      return { ...closeAsPaid(transaction), finalized: true };
    } else {
      applyHeldWithdrawalPayment(transaction, ref, active, nowMs, 'unknown');
      transaction.set(ref, { unpaidWithdrawal: { status, unknownAt: active.unknownAt ?? nowMs } }, { merge: true });
    }
    return { status, finalized: true };
  });
  if (settled.finalized && settled.status === 'sent') await recordOutboundMail(db, orderId, {
    messageIds: [ownMessageId], to: withdrawal.to, subject: thread.subject, at: nowMs,
  });
  return { status: settled.status };
}

function applyHeldWithdrawalPayment(transaction, ref, withdrawal, nowMs, outcome) {
  if (!withdrawal?.heldPayment) return false;
  transaction.set(ref, {
    ...withdrawal.heldPayment,
    unpaidWithdrawal: { heldPayment: FieldValue.delete(), heldPaymentAppliedAt: nowMs },
  }, { merge: true });
  transaction.set(ref.collection('events').doc('held-withdrawal-payment-applied'),
    buildAssistedApplicationEvent('held_withdrawal_payment_applied', { at: nowMs, outcome }));
  return true;
}

export function coordinateUnpaidWithdrawalPayment(transaction, ref, order, nowMs, payment) {
  const withdrawal = order?.unpaidWithdrawal;
  if (['due', 'claimed'].includes(withdrawal?.status)) {
    transaction.set(ref, { unpaidWithdrawal: {
      status: 'paid_before_withdrawal', closedAt: nowMs, sendIntentId: FieldValue.delete(),
    } }, { merge: true });
  } else if (['sending', 'sent', 'unknown'].includes(withdrawal?.status)) {
    if (!withdrawal.paidAfterIntentAt) {
      transaction.set(ref, { unpaidWithdrawal: { paidAfterIntentAt: nowMs } }, { merge: true });
      transaction.set(ref.collection('events').doc('payment-after-withdrawal-intent'),
        buildAssistedApplicationEvent('payment_after_withdrawal_intent', { at: nowMs }));
    }
    if (withdrawal.status === 'sending') {
      if (!withdrawal.heldPayment) {
        // The final withdrawal transaction owns the submission status and applies the captured payment.
        const fields = { ...payment };
        delete fields.submissionStatus;
        transaction.set(ref, { unpaidWithdrawal: { heldPayment: fields } }, { merge: true });
      } else {
        const checkoutId = payment.sumupChargeCheckoutId || payment.sumupCheckoutId || payment.stripeSessionId;
        const previous = withdrawal.heldPayment;
        const previousId = previous.sumupChargeCheckoutId || previous.sumupCheckoutId || previous.stripeSessionId;
        if (checkoutId && checkoutId !== previousId && previous.duplicatePayment?.checkoutId !== checkoutId) {
          const source = payment.sumupChargeCheckoutId ? 'charge_after_payment' : 'payment_after_charge';
          transaction.set(ref, { unpaidWithdrawal: { heldPayment: { duplicatePayment: {
            key: `${source}-${checkoutId}`.slice(0, 120), source, checkoutId,
            transactionId: payment.sumupTransactionId || null, amountCents: payment.amountTotal, detectedAt: nowMs,
          } } } }, { merge: true });
          transaction.set(ref.collection('events').doc(`duplicate-held-${checkoutId}`.slice(0, 120)),
            buildAssistedApplicationEvent('duplicate_payment_detected', { at: nowMs, source, amountCents: payment.amountTotal }));
        }
      }
      return { held: true };
    }
    if (withdrawal.status === 'sent' && !withdrawal.paymentAfterWithdrawalAt) {
      recordPaymentAfterUnpaidWithdrawal(transaction, ref, nowMs);
    }
  }
  return { held: false };
}

function recordPaymentAfterUnpaidWithdrawal(transaction, ref, nowMs) {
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
    if (withdrawal?.status === 'claimed' && nowMs - withdrawal.claimedAt > FOLLOWUP_SENDING_STALE_MS) {
      transaction.set(ref, { unpaidWithdrawal: { status: 'due', claimId: FieldValue.delete() } }, { merge: true });
    }
    if (withdrawal?.status === 'sending' && nowMs - withdrawal.sendingAt > FOLLOWUP_SENDING_STALE_MS) {
      applyHeldWithdrawalPayment(transaction, ref, withdrawal, nowMs, 'unknown');
      transaction.set(ref, { unpaidWithdrawal: { status: 'unknown', unknownAt: nowMs } }, { merge: true });
    }
  });
}
