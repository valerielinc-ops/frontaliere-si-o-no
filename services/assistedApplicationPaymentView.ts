/**
 * What the owner's queue says about the payment of one order, and which actions on it are offered.
 *
 * Pure: it reads only the serialized order (functions/src/assistedApplicationAdminCore.js serializeOrder), so the page
 * and the tests share it. For an order paid at checkout it says «Pagato» only when the money is in; for a «paga dopo»
 * order (card registered, one charge after the sending) it says what the charge is doing, and offers the owner's
 * two answers on a held charge only for an application that went out: there is never a button to charge one that
 * did not.
 */

import { chargeHoldCause } from '../functions/src/assistedApplicationHoldCauses.js';

export type PaymentTone = 'success' | 'warning' | 'danger' | 'neutral';

export interface AdminPaymentOrder {
  paymentStatus: string;
  paymentOption?: string | null;
  submissionStatus: string;
  amountTotal: number | null;
  currency: string;
  paidAt: string | null;
  authorizedAt?: string | null;
  authorizedAmountCents?: number | null;
  chargeReleasable?: boolean;
  submissionCharge?: {
    status: string | null;
    attempt: number;
    reason: string | null;
    lastError: string | null;
    dueAt: number | null;
    chargedAt: number | null;
  } | null;
  duplicatePayment?: {
    source: string | null;
    amountCents: number | null;
    refundable: boolean;
    refundStatus: string | null;
  } | null;
}

export interface PaymentView {
  /** `Subito` (paid at checkout) or `Paga dopo` (card registered, charged once after the sending). */
  option: string;
  /** The headline: the amount, as it is due or as it was taken. */
  amount: string;
  /** The state of the charge in a few words. */
  status: string;
  tone: PaymentTone;
  /** One more line (when the next attempt is, why it is held, what the candidate was told), or ''. */
  detail: string;
  /** «Addebita»: a held charge of a SENT application, held for want of proof only. */
  canRelease: boolean;
  /** «Non addebitare»: any held charge. */
  canDecline: boolean;
  /** The double payment, when there is one. */
  duplicate: { label: string; note: string; canRefund: boolean } | null;
}

const NOT_DUE_REASONS: Record<string, string> = {
  owner_declined: 'deciso da te',
  withdrawn: 'candidatura ritirata',
  refunded: 'ordine chiuso da te',
  refund: 'ordine chiuso da te',
  refund_requested: 'ordine chiuso da te',
  stale_archived: 'candidatura archiviata',
  purged: 'dati cancellati',
  payment_settled_otherwise: 'pagato in un altro modo',
};

const SHORT_HOLD_LABELS: Record<string, string> = {
  submitted_via_whatsapp: 'Trattenuto: inviata via WhatsApp',
  submitted_via_postal: 'Trattenuto: spedita per posta',
};

export function formatEuroCents(cents: number | null | undefined, currency = 'EUR'): string {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return '—';
  try {
    return (cents / 100).toLocaleString('it-IT', { style: 'currency', currency: currency || 'EUR' });
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency || 'EUR'}`;
  }
}

function clock(ms: number | null | undefined): string {
  if (!ms) return '';
  return new Date(ms).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zurich' });
}

function duplicateView(order: AdminPaymentOrder): PaymentView['duplicate'] {
  const duplicate = order.duplicatePayment;
  if (!duplicate) return null;
  const amount = formatEuroCents(duplicate.amountCents, order.currency);
  if (duplicate.refundStatus === 'refunded') return { label: `Pagamento doppio: ${amount} rimborsati`, note: '', canRefund: false };
  if (duplicate.refundStatus === 'requested') {
    return { label: `Pagamento doppio: rimborso di ${amount} richiesto`, note: 'L’esito non è noto: controlla sul provider di pagamento, da qui non si ripete.', canRefund: false };
  }
  return {
    label: `Pagamento doppio: ${amount} presi due volte`,
    note: duplicate.refundable ? '' : 'Manca il riferimento della transazione: rimborsa dal provider di pagamento.',
    canRefund: duplicate.refundable,
  };
}

/** The payment of an order, for the owner's queue. */
export function paymentViewFor(order: AdminPaymentOrder): PaymentView {
  const duplicate = duplicateView(order);
  const charge = order.submissionCharge || null;
  const status = String(charge?.status || '');
  const sent = order.submissionStatus === 'submitted';

  if (order.paymentOption !== 'on_submission') {
    const paid = order.paymentStatus === 'paid';
    return {
      option: 'Subito',
      amount: order.amountTotal === null ? (order.paymentStatus || '—') : formatEuroCents(order.amountTotal, order.currency),
      status: paid ? 'Pagato' : order.paymentStatus || '—',
      tone: paid ? 'success' : 'neutral',
      detail: '',
      canRelease: false,
      canDecline: false,
      duplicate,
    };
  }

  const amount = formatEuroCents(order.authorizedAmountCents ?? null, order.currency);
  const base = { option: 'Paga dopo', amount, canRelease: false, canDecline: false, duplicate };

  if (status === 'paid_after_failure') {
    return { ...base, status: 'Pagato dopo il rifiuto', tone: 'success', detail: 'Il candidato ha pagato dal link ricevuto per e-mail' };
  }
  if (status === 'succeeded' || order.paymentStatus === 'paid') {
    return {
      ...base, amount: order.amountTotal === null ? amount : formatEuroCents(order.amountTotal, order.currency),
      status: 'Addebito riuscito', tone: 'success', detail: charge?.chargedAt ? `Addebitato il ${clock(charge.chargedAt)}` : '',
    };
  }
  if (status === 'failed' || order.paymentStatus === 'charge_failed') {
    return {
      ...base, status: 'Addebito rifiutato (3 tentativi)', tone: 'danger',
      detail: 'Il candidato ha ricevuto una sola e-mail con il link per pagare dalla pagina dell’ordine.',
    };
  }
  if (status === 'retry_wait') {
    return {
      ...base, status: `Addebito rifiutato, riprovo${charge?.dueAt ? ` il ${clock(charge.dueAt)}` : ''}`, tone: 'warning',
      detail: `Tentativo ${Math.max(1, charge?.attempt || 1)} di 3 non riuscito${charge?.lastError ? ` (${charge.lastError})` : ''}`,
    };
  }
  if (status === 'unknown') {
    return { ...base, status: 'Esito incerto', tone: 'danger', detail: 'Controlla sul provider se l’addebito è andato a buon fine prima di fare altro.' };
  }
  if (status === 'held') {
    const reason = String(charge?.reason || '').replace(/^closed_/, '');
    const label = SHORT_HOLD_LABELS[reason] || chargeHoldCause({ submissionCharge: charge })?.label || 'Addebito da decidere';
    return {
      ...base, status: label, tone: 'warning',
      detail: 'Decidi tu: «Addebita» lo riporta al ciclo di addebito, «Non addebitare» lo chiude e disattiva la carta.',
      canRelease: sent && Boolean(order.chargeReleasable),
      canDecline: order.paymentStatus === 'authorized',
    };
  }
  if (status === 'not_due') {
    const why = NOT_DUE_REASONS[String(charge?.reason || '')];
    return { ...base, status: 'Non dovuto', tone: 'neutral', detail: `Nessun addebito${why ? `: ${why}` : ''}. La carta è disattivata.` };
  }
  // scheduled, charging, or not started yet.
  return {
    ...base,
    status: status === 'charging' ? 'Addebito in corso' : 'Addebito in sospeso',
    tone: 'neutral',
    detail: sent ? 'L’invio è partito: l’addebito segue a breve.' : 'Parte solo dopo l’invio: finché non è inviata non si addebita nulla.',
  };
}

export function paymentToneClass(tone: PaymentTone): string {
  if (tone === 'success') return 'text-success';
  if (tone === 'warning') return 'text-warning';
  if (tone === 'danger') return 'text-danger';
  return 'text-subtle';
}
