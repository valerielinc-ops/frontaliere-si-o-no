import { describe, expect, it } from 'vitest';
import { formatEuroCents, paymentViewFor, type AdminPaymentOrder } from '../services/assistedApplicationPaymentView';

const NOW = Date.parse('2026-12-17T10:00:00Z');

function order(overrides: Partial<AdminPaymentOrder> = {}): AdminPaymentOrder {
  return {
    paymentStatus: 'authorized', paymentOption: 'on_submission', submissionStatus: 'awaiting_upload',
    amountTotal: null, currency: 'EUR', paidAt: null, authorizedAmountCents: 599,
    submissionCharge: { status: 'scheduled', attempt: 0, reason: null, lastError: null, dueAt: null, chargedAt: null },
    ...overrides,
  };
}
const charge = (status: string, extra: Record<string, unknown> = {}) => ({
  status, attempt: 0, reason: null, lastError: null, dueAt: null, chargedAt: null, ...extra,
});

describe('payment of one order in the owner’s queue', () => {
  it('never calls an order with a registered card «Pagato», and never offers to charge one that was not sent', () => {
    const view = paymentViewFor(order());
    expect(view.option).toBe('Paga dopo');
    expect(view.status).toBe('Addebito in sospeso');
    expect(view.status).not.toMatch(/pagato/i);
    expect(view.amount).toMatch(/5,99/);
    expect(view.canRelease).toBe(false);
    expect(view.canDecline).toBe(false);
    // Even a held charge with a server that (wrongly) says releasable: not sent → no button.
    const held = paymentViewFor(order({ submissionCharge: charge('held', { reason: 'submitted_via_whatsapp' }), chargeReleasable: true }));
    expect(held.canRelease).toBe(false);
    for (const status of ['awaiting_upload', 'ready_for_manual_submission', 'in_progress', 'refunded', 'withdrawn']) {
      expect(paymentViewFor(order({ submissionStatus: status, chargeReleasable: true, submissionCharge: charge('held', { reason: 'submitted_via_whatsapp' }) })).canRelease).toBe(false);
    }
  });

  it('says what the charge is doing in each state', () => {
    const sent = { submissionStatus: 'submitted' };
    expect(paymentViewFor(order({ ...sent, submissionCharge: charge('charging') })).status).toBe('Addebito in corso');
    const ok = paymentViewFor(order({ ...sent, paymentStatus: 'paid', amountTotal: 599, submissionCharge: charge('succeeded', { chargedAt: NOW }) }));
    expect(ok).toMatchObject({ status: 'Addebito riuscito', tone: 'success' });
    expect(ok.amount).toMatch(/5,99/);
    const retry = paymentViewFor(order({ ...sent, submissionCharge: charge('retry_wait', { attempt: 1, dueAt: NOW + 2 * 86400000, lastError: 'declined' }) }));
    expect(retry.status).toContain('Addebito rifiutato, riprovo il');
    expect(retry.detail).toContain('Tentativo 1 di 3');
    expect(paymentViewFor(order({ ...sent, paymentStatus: 'charge_failed', submissionCharge: charge('failed', { attempt: 3 }) })).status).toBe('Addebito rifiutato (3 tentativi)');
    expect(paymentViewFor(order({ ...sent, submissionCharge: charge('unknown') })).tone).toBe('danger');
    expect(paymentViewFor(order({ ...sent, paymentStatus: 'paid', submissionCharge: charge('paid_after_failure') })).status).toBe('Pagato dopo il rifiuto');
    expect(paymentViewFor(order({ submissionStatus: 'refunded', submissionCharge: charge('not_due', { reason: 'refund_requested' }) }))).toMatchObject({ status: 'Non dovuto' });
  });

  it('offers both answers on a held charge of a sent application, and only «Non addebitare» when the proof is the problem', () => {
    const whatsapp = paymentViewFor(order({ submissionStatus: 'submitted', chargeReleasable: true, submissionCharge: charge('held', { reason: 'submitted_via_whatsapp' }) }));
    expect(whatsapp.status).toContain('WhatsApp');
    expect(whatsapp).toMatchObject({ canRelease: true, canDecline: true });
    const postal = paymentViewFor(order({ submissionStatus: 'submitted', chargeReleasable: true, submissionCharge: charge('held', { reason: 'submitted_via_postal' }) }));
    expect(postal.status).toContain('posta');
    const rejected = paymentViewFor(order({ submissionStatus: 'submitted', chargeReleasable: false, submissionCharge: charge('held', { reason: 'provider_rejected_400' }) }));
    expect(rejected).toMatchObject({ canRelease: false, canDecline: true });
  });

  it('shows a double payment and offers its refund only when the transaction is known and not yet asked', () => {
    const base = { submissionStatus: 'submitted', paymentStatus: 'paid', submissionCharge: charge('succeeded') };
    const open = paymentViewFor(order({ ...base, duplicatePayment: { source: 'checkout', amountCents: 299, refundable: true, refundStatus: null } }));
    expect(open.duplicate).toMatchObject({ canRefund: true });
    expect(open.duplicate?.label).toMatch(/2,99/);
    expect(paymentViewFor(order({ ...base, duplicatePayment: { source: 'checkout', amountCents: 299, refundable: false, refundStatus: null } })).duplicate?.canRefund).toBe(false);
    expect(paymentViewFor(order({ ...base, duplicatePayment: { source: 'checkout', amountCents: 299, refundable: true, refundStatus: 'requested' } })).duplicate?.canRefund).toBe(false);
    expect(paymentViewFor(order({ ...base, duplicatePayment: { source: 'checkout', amountCents: 299, refundable: true, refundStatus: 'refunded' } })).duplicate?.canRefund).toBe(false);
    expect(paymentViewFor(order(base)).duplicate).toBeNull();
  });

  it('keeps «Pagato» for an order paid at checkout, only when it is paid', () => {
    const normal = paymentViewFor({ paymentStatus: 'paid', paymentOption: null, submissionStatus: 'awaiting_upload', amountTotal: 299, currency: 'EUR', paidAt: '2026-12-16T10:00:00Z' });
    expect(normal).toMatchObject({ option: 'Subito', status: 'Pagato', canRelease: false, canDecline: false });
    expect(normal.amount).toMatch(/2,99/);
    expect(paymentViewFor({ paymentStatus: 'refunded', submissionStatus: 'refunded', amountTotal: 299, currency: 'EUR', paidAt: null }).status).toBe('refunded');
  });

  it('formats cents and tolerates a missing amount', () => {
    expect(formatEuroCents(599)).toMatch(/5,99/);
    expect(formatEuroCents(null)).toBe('—');
  });
});
