// «Paga dopo»: the e-mails to a candidate whose card is registered and who pays ONCE, after the application is sent.
// The rules under test: nobody is told «hai pagato» before the charge went through; nobody is told about a refund of
// money that was never taken; the amount is the one the candidate accepted, never a fixed figure; the refused-charge
// e-mail goes out once. Every order, name and posting here is invented.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAutologinPolicyConfig, getNewsletterSecrets } from '../functions/src/remoteConfigSecrets.js';
import { handleSubscriptionManagement } from '../functions/src/newsletterSubscriptionManagement.js';
import { resolveAutologinPolicy } from '../functions/src/lib/autologinCode.js';
import { handleResumeAssistedApplicationPayment } from '../functions/src/assistedApplicationPaymentRecovery.js';
import {
  APPLICATION_CONCIERGE_CURRENCY,
  APPLICATION_CONCIERGE_DURATION_DAYS,
  APPLICATION_CONCIERGE_MAX_POSITIONS,
  APPLICATION_CONCIERGE_PATHS,
  APPLICATION_CONCIERGE_PRICE_EUR_CENTS,
} from '../functions/src/applicationConciergeConstants.js';

const auth = vi.hoisted(() => ({
  getUser: vi.fn(async (uid: string) => ({ uid, email: 'candidata@example.com' })),
  getUserByEmail: vi.fn(async (email: string) => ({ uid: email === 'account@example.test' ? 'user-1' : 'other-user' })),
  createCustomToken: vi.fn(async (uid: string) => `session-${uid}`),
  verifyIdToken: vi.fn(async (token: string) => ({ uid: token === 'session-user-1' ? 'user-1' : 'other-user' })),
}));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => auth }));
vi.mock('../functions/src/newsletterResendWebhookCore.js', () => ({ ensureAdminApp: vi.fn(), getAdminDb: vi.fn() }));

type Doc = Record<string, any>;
let store: Record<string, Doc> = {};

function isPlainObject(value: unknown): value is Doc {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && !(value instanceof Date) && Object.getPrototypeOf(value) === Object.prototype;
}

function deepMerge(target: Doc, source: Doc): Doc {
  const result: Doc = { ...target };
  for (const [key, value] of Object.entries(source)) {
    result[key] = isPlainObject(value) && isPlainObject(result[key]) ? deepMerge(result[key], value) : value;
  }
  return result;
}

function docRef(id: string) {
  return {
    id,
    async get() {
      const data = store[id];
      return { id, exists: data != null, data: () => data, ref: docRef(id) };
    },
    async set(data: Doc, options?: { merge?: boolean }) {
      store[id] = options?.merge ? deepMerge(store[id] || {}, data) : data;
    },
    collection: (name: string) => ({ doc: (sub: string) => docRef(`${id}/${name}/${sub}`) }),
  };
}

const db = {
  collection: (name: string) => {
    expect(['assisted_applications', 'application_concierge_services', 'newsletter_subscribers']).toContain(name);
    return {
      doc: (id: string) => docRef(id),
      where: (field: string, op: string, value: unknown) => ({
        async get() {
          const matches = (actual: unknown) => (op === 'in' ? (value as unknown[]).includes(actual) : actual === value);
          const docs = Object.entries(store)
            .filter(([id, data]) => !id.includes('/') && matches(data?.[field]))
            .map(([id, data]) => ({ id, data: () => data, ref: docRef(id) }));
          return { docs };
        },
      }),
    };
  },
  runTransaction: async (callback: any) => callback({
    get: (ref: any) => ref.get(),
    set: (ref: any, data: Doc, options?: { merge?: boolean }) => ref.set(data, options),
  }),
};

vi.mock('firebase-admin', () => ({
  default: { firestore: Object.assign(() => db, { FieldValue: { serverTimestamp: () => '__server_timestamp__' } }) },
}));
vi.mock('firebase-admin/firestore', () => {
  class DeleteTransform {}
  return {
    FieldValue: {
      delete: () => new DeleteTransform(),
      serverTimestamp: () => '__server_timestamp__',
      increment: (value: number) => ({ __increment: value }),
    },
    Timestamp: { now: () => new Date(), fromMillis: (value: number) => new Date(value) },
  };
});
vi.mock('../functions/src/assistedApplicationAutomation.js', () => ({
  flowRefFor: (database: any, orderId: string) => database.collection('assisted_applications').doc(orderId)
    .collection('automation').doc('flow'),
  isAutomationEnabledFor: vi.fn(async () => false),
}));
vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
  getRemoteConfigValue: vi.fn(async () => ''),
  getNewsletterSecrets: vi.fn(async () => ({ newsletterSecret: '' })),
  getAutologinPolicyConfig: vi.fn(async () => ({ NEWSLETTER_AC_SCHEME: '', NEWSLETTER_AC_TTL_DAYS: '', NEWSLETTER_AC_LEGACY_SUNSET: '' })),
}));
const sendEmailCascade = vi.fn();
vi.mock('../functions/src/emailCascade.js', () => ({
  PROVIDERS: [{ id: 'mailgun' }],
  isProviderConfigured: () => true,
  sendEmailCascade: (...args: unknown[]) => sendEmailCascade(...args),
}));

const {
  buildCustomerEmail,
  buildOwnerEmail,
  handleAssistedApplicationOrderWritten,
  runAssistedApplicationNotificationSweep,
  payLaterEmailTransitions,
  NOTIFICATION_KEYS,
  ASSISTED_APPLICATION_OWNER_EMAIL,
  sendOrderNotification,
} = await import('../functions/src/assistedApplicationNotifications.js');
const { buildCandidateAutomationEmail } = await import('../functions/src/assistedApplicationAutomationEmails.js');

const loginSecret = 'test-order-login-secret';

const NOW = Date.parse('2026-12-17T10:00:00Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const PAGES: Record<string, string> = {
  it: '/cerca-lavoro-ticino/', en: '/en/find-jobs-ticino/', de: '/de/jobs-im-tessin/', fr: '/fr/trouver-emploi-tessin/',
};
const LOCALES = ['it', 'en', 'de', 'fr'] as const;
// What each language says where the payment-at-checkout copy would claim money was taken or promise a refund.
const PAID_OR_REFUND = {
  it: /hai pagato|ricevuto il tuo pagamento|rimbors/i,
  en: /you paid|received your payment|refund/i,
  de: /hast bezahlt|Zahlung von .* erhalten|erstatt|Rückzahlung/i,
  fr: /vous avez payé|reçu votre paiement|rembours/i,
} as const;

function payLaterOrder(overrides: Doc = {}): Doc {
  return {
    orderId: 'order-1',
    userId: 'user-1',
    jobId: 'job-1',
    jobTitle: 'Infermiere/a cure acute',
    companyName: 'Clinica Esempio',
    jobUrl: 'https://jobs.example.ch/infermiere',
    paymentProvider: 'sumup',
    paymentOption: 'on_submission',
    paymentStatus: 'authorized',
    submissionStatus: 'awaiting_upload',
    paymentAuthorization: { amountCents: 599, currency: 'EUR', textVersion: 'pay-later-v1', acceptedAt: new Date(NOW - 2 * HOUR) },
    authorizedAt: new Date(NOW - 2 * HOUR),
    chargePending: true,
    submissionCharge: { status: 'scheduled' },
    customerEmail: 'candidata@example.com',
    applicantName: 'Anna Esempio',
    locale: 'it',
    ...overrides,
  };
}

const charged = (extra: Doc = {}) => payLaterOrder({
  paymentStatus: 'paid',
  submissionStatus: 'submitted',
  chargePending: false,
  paidAt: new Date(NOW - HOUR),
  submittedAt: new Date(NOW - 2 * HOUR),
  amountTotal: 599,
  sumupTransactionCode: 'TAAAAAAAA1',
  submissionCharge: { status: 'succeeded', attempt: 1, chargedAt: NOW - HOUR },
  ...extra,
});

const refused = () => payLaterOrder({
  paymentStatus: 'charge_failed',
  submissionStatus: 'submitted',
  submissionCharge: { status: 'failed', attempt: 3, failedAt: NOW - HOUR, lastError: 'provider_failed', dunning: { startedAt: NOW - HOUR, deadlineAt: NOW + 7 * 24 * HOUR } },
});

const closedUnsent = (extra: Doc = {}) => payLaterOrder({
  submissionStatus: 'refunded', chargePending: false, refundedAt: new Date(NOW - HOUR),
  submissionCharge: { status: 'not_due', reason: 'refund_requested' }, ...extra,
});

function dailyOrder(charge: Doc = {}, overrides: Doc = {}) {
  return payLaterOrder({
    companyName: 'Alpenblick Hotels',
    submissionStatus: 'submitted',
    notifications: { customer_intro: { status: 'sent' }, owner_new_order: { status: 'sent' } },
    submissionCharge: {
      status: 'retry_wait', attempt: 1, nextAttempt: 2,
      dunning: { schedule: 'daily3', startedAt: NOW, deadlineAt: NOW + 3 * DAY },
      ...charge,
    },
    ...overrides,
  });
}

function orderIn(locale: string, order: Doc) {
  return { ...order, locale, orderPageUrl: `https://frontaliereticino.ch${PAGES[locale]}?assisted_application_order_id=order-1` };
}

function acceptAll() {
  sendEmailCascade.mockImplementation(async (emails: any[]) => ({
    sent: emails.map((email) => ({ ...email, provider: 'mailgun', messageId: `msg-${email.meta.key}` })),
    accepted: emails, ambiguous: [], failed: [], providerBreakdown: {},
  }));
}
const sentKeys = () => sendEmailCascade.mock.calls.map((call) => call[0][0].meta.key);

beforeEach(() => {
  store = {};
  sendEmailCascade.mockReset();
  acceptAll();
});

it.each([
  ['intro', NOTIFICATION_KEYS.customerIntro, payLaterOrder],
  ['recovery', NOTIFICATION_KEYS.customerIntro, payLaterOrder],
  ['reminder', NOTIFICATION_KEYS.customerReminder, payLaterOrder],
  ['received', NOTIFICATION_KEYS.customerMaterialsReceived, payLaterOrder],
  ['submitted', NOTIFICATION_KEYS.customerSubmitted, charged],
  ['withdrawn', NOTIFICATION_KEYS.customerWithdrawn, payLaterOrder],
  ['charged', NOTIFICATION_KEYS.customerCharged, charged],
  ['charge_declined_1', NOTIFICATION_KEYS.customerChargeDeclined1, refused],
  ['charge_declined_2', NOTIFICATION_KEYS.customerChargeDeclined2, refused],
  ['charge_final_notice', NOTIFICATION_KEYS.customerChargeFinalNotice, refused],
  ['charge_failed', NOTIFICATION_KEYS.customerChargeFailed, refused],
  ['not_charged', NOTIFICATION_KEYS.customerNotCharged, closedUnsent],
] as const)('sends an order login for the owning account in %s', async (kind, key, fixture) => {
  const ownerEmail = 'account@example.test';
  const order = { ...fixture(), applicantEmail: 'candidate@example.test', customerEmail: 'billing@example.test' };
  store['order-1'] = order;
  auth.getUser.mockResolvedValueOnce({ uid: 'user-1', email: ownerEmail });
  vi.mocked(getNewsletterSecrets).mockResolvedValueOnce({ newsletterSecret: loginSecret } as any);
  await sendOrderNotification({
    db, orderId: 'order-1', key,
    build: (current, { autologin } = {}) => buildCustomerEmail(kind, current, 'order-1', { nowMs: NOW, autologin }),
  });
  const { to, html, text } = sendEmailCascade.mock.calls[0][0][0].payload;
  expect(to).toEqual([ownerEmail]);
  const link = text.match(/https:\/\/\S*assisted_application_order_id=\S+/)?.[0];
  const url = new URL(link!);
  expect(html).toContain(`href="${link!.replaceAll('&', '&amp;')}" target="_blank"`);
  expect(url.searchParams.get('assisted_application_order_id')).toBe('order-1');
  expect(url.searchParams.get('ne')).toBe(ownerEmail);
  const token = url.searchParams.get('ac');
  expect(token).toBeTruthy();
  const session = await handleSubscriptionManagement({
    action: 'exchange_auth_code', email: ownerEmail, token, secret: loginSecret, locale: 'it',
    autologinPolicy: resolveAutologinPolicy(), db,
  });
  expect(session.status).toBe(200);
  expect(auth.getUserByEmail).toHaveBeenLastCalledWith(ownerEmail);
  expect(session.json.authToken).toBe('session-user-1');
  if (kind === 'charged') {
    const response = await handleResumeAssistedApplicationPayment({
      method: 'POST', body: { orderId: url.searchParams.get('assisted_application_order_id') },
      get: () => `Bearer ${session.json.authToken}`,
    }, { db, postingClosed: async () => false });
    expect(response).toMatchObject({ status: 200, body: { orderId: 'order-1', status: 'paid' } });
  }
});

it('delivers an unsigned order link and records an unavailable autologin policy', async () => {
  const key = NOTIFICATION_KEYS.customerChargeFailed;
  store['order-1'] = refused();
  vi.mocked(getNewsletterSecrets).mockResolvedValueOnce({ newsletterSecret: loginSecret } as any);
  vi.mocked(getAutologinPolicyConfig).mockRejectedValueOnce(new Error('policy_unavailable'));
  await sendOrderNotification({
    db, orderId: 'order-1', key,
    build: (order, { autologin } = {}) => buildCustomerEmail('charge_failed', order, 'order-1', { nowMs: NOW, autologin }),
  });
  const { html, text } = sendEmailCascade.mock.calls[0][0][0].payload;
  for (const part of [html, text]) {
    expect(part).toContain('assisted_application_order_id=order-1');
    expect(part).not.toContain('ac=');
  }
  expect(store['order-1'].notifications[key]).toMatchObject({ status: 'sent', autologinEvent: 'autologin_unavailable' });
});

describe('the confirmation of an order whose card is registered', () => {
  it.each(LOCALES)('says nothing was paid and what will be charged, with the accepted text, in %s', (locale) => {
    const email = buildCustomerEmail('intro', orderIn(locale, payLaterOrder()), 'order-1', { nowMs: NOW });
    expect(email.locale).toBe(locale);
    const text = email.text;
    expect(text).not.toMatch(PAID_OR_REFUND[locale]);
    expect(text).toMatch(/5[,.]99/);
    expect(text).not.toMatch(/2[,.]99|1[,.]99/);
    expect(text).toContain('pay-later-v1');
    expect(text).toContain(`${PAGES[locale]}?assisted_application_order_id=order-1`);
    expect(email.html).toContain('pay-later-v1');
  });

  it('opens with «Oggi non paghi nulla» and the single charge after the sending', () => {
    const email = buildCustomerEmail('intro', payLaterOrder(), 'order-1', { nowMs: NOW });
    expect(email.html).toContain('Oggi non paghi nulla: ti addebitiamo');
    expect(email.html).toContain('una sola volta, quando la candidatura risulta inviata');
    expect(email.html).toContain('Se l’annuncio viene chiuso o l’invio non è possibile, non ti addebitiamo nulla');
  });

  it('takes the amount from the accepted authorization, never from a fixed price', () => {
    const email = buildCustomerEmail('intro', payLaterOrder({ paymentAuthorization: { amountCents: 799, currency: 'EUR', textVersion: 'v9', acceptedAt: new Date(NOW) } }), 'order-1', { nowMs: NOW });
    expect(email.text).toMatch(/7,99/);
    expect(email.text).not.toMatch(/5,99/);
    // An order paid at checkout keeps its own amount.
    const normal = buildCustomerEmail('intro', { ...payLaterOrder(), paymentOption: undefined, paymentStatus: 'paid', amountTotal: 299 }, 'order-1', { nowMs: NOW });
    expect(normal.text).toMatch(/2,99/);
  });

  it.each([
    ['a pending 2,99 € order', { expectedAmountCents: 299 }, /2,99/],
    ['a pending 3,99 € order', { expectedAmountCents: 399 }, /3,99/],
    ['an order older than expectedAmountCents', {}, /1,99/],
  ])('names the amount of %s, not today’s price', (_label, amounts, shown) => {
    const email = buildCustomerEmail('intro', { ...payLaterOrder(), paymentOption: undefined, paymentStatus: 'pending', amountTotal: undefined, ...amounts }, 'order-1', { nowMs: NOW });
    expect(email.text).toMatch(shown);
  });

  it('names «the amount you authorised» when the authorization is unusable, never a number', () => {
    const email = buildCustomerEmail('intro', payLaterOrder({ paymentAuthorization: { amountCents: 'x' } }), 'order-1', { nowMs: NOW });
    expect(email.text).toContain('l’importo che hai autorizzato');
    expect(email.text).not.toMatch(/\d,\d\d\s€/);
  });

  it('turns the 48-hour reminder and the candidate’s withdrawal into «non ti addebitiamo / non ti è stato addebitato nulla»', () => {
    for (const locale of LOCALES) {
      const reminder = buildCustomerEmail('reminder', orderIn(locale, payLaterOrder()), 'order-1', { nowMs: NOW });
      expect(reminder.text).not.toMatch(PAID_OR_REFUND[locale]);
      const withdrawn = buildCustomerEmail('withdrawn', orderIn(locale, payLaterOrder({ submissionStatus: 'withdrawn' })), 'order-1', { nowMs: NOW });
      expect(withdrawn.text).not.toMatch(PAID_OR_REFUND[locale]);
    }
    const withdrawn = buildCustomerEmail('withdrawn', payLaterOrder({ submissionStatus: 'withdrawn' }), 'order-1', { nowMs: NOW });
    expect(withdrawn.text).toContain('non ti è stato addebitato nulla');
  });

  it('tells the owner a card was registered, not that an order was paid', () => {
    const owner = buildOwnerEmail('new_order', payLaterOrder(), 'order-1', { nowMs: NOW });
    expect(owner.subject).toContain('carta registrata');
    expect(owner.subject).not.toMatch(/pagata/);
    expect(owner.text).toContain('Non è stato addebitato nulla');
    expect(owner.text).not.toMatch(/Pagato:/);
    expect(buildOwnerEmail('new_order', { ...payLaterOrder(), paymentOption: undefined, paymentStatus: 'paid', amountTotal: 299 }, 'order-1', { nowMs: NOW }).subject).toContain('pagata');
  });
});

describe('the «inviata» e-mail of an order that pays after the sending', () => {
  const sent = (extra: Doc = {}) => payLaterOrder({ submissionStatus: 'submitted', submittedAt: new Date(NOW - HOUR), ...extra });

  it('promises the single charge while it is due, and says the receipt follows', () => {
    const email = buildCustomerEmail('submitted', sent(), 'order-1', { nowMs: NOW });
    expect(email.text).toContain('Ti addebitiamo 5,99');
    expect(email.text).toContain('ricevi una ricevuta per e-mail');
    expect(email.chargeShown).toBe(false);
  });

  it('carries the receipt (amount, date, transaction code) when the charge already went through', () => {
    const email = buildCustomerEmail('submitted', charged(), 'order-1', { nowMs: NOW });
    expect(email.text).toMatch(/ti ho addebitato 5,99\s€ il 17 dicembre 2026, una sola volta\. Codice transazione: TAAAAAAAA1/);
    expect(email.chargeShown).toBe(true);
  });

  it('does not promise a charge the owner decides on (WhatsApp, post)', () => {
    const viaFlow = buildCustomerEmail('submitted', sent(), 'order-1', { nowMs: NOW, chargeHeld: true });
    expect(viaFlow.text).toContain('lo decido io dopo aver verificato l’invio');
    expect(viaFlow.text).not.toContain('Ti addebitiamo 5,99');
    const whatsapp = buildCustomerEmail('submitted', sent({ submissionChannel: 'whatsapp', whatsappApplyUrl: 'https://wa.example.ch/apply' }), 'order-1', { nowMs: NOW });
    expect(whatsapp.text).toContain('lo decido io dopo aver verificato l’invio');
  });

  it('says nothing about money for an order paid at checkout', () => {
    const email = buildCustomerEmail('submitted', { ...sent(), paymentOption: undefined, paymentStatus: 'paid', amountTotal: 299 }, 'order-1', { nowMs: NOW });
    expect(email.text).not.toMatch(/addebit/);
  });

  it.each(LOCALES)('adds the after-send service link with the existing recipient session in %s', (locale) => {
    const email = buildCustomerEmail('submitted', orderIn(locale, sent()), 'order-1', {
      nowMs: NOW,
      afterSendOffer: true,
      autologin: { email: 'candidate@example.test', autologinCode: 'fixture-code' },
    });
    const serviceUrl = email.text.split('\n').find((line) => line.startsWith(`${locale === 'it' ? 'Scopri il servizio' : locale === 'en' ? 'Explore the service' : locale === 'de' ? 'Service ansehen' : 'Découvrir le service'}: `));
    expect(serviceUrl).toBeTruthy();
    const url = new URL(String(serviceUrl).split(': ').slice(1).join(': '));
    expect(url.pathname).toBe(`${APPLICATION_CONCIERGE_PATHS[locale as keyof typeof APPLICATION_CONCIERGE_PATHS]}/`);
    expect(url.search).toContain('fixture-code');
    expect(email.text).toContain(String(APPLICATION_CONCIERGE_MAX_POSITIONS));
    expect(email.text).toContain(String(APPLICATION_CONCIERGE_DURATION_DAYS));
    const formatterLocale: Record<string, string> = { it: 'it-IT', en: 'en-IE', de: 'de-DE', fr: 'fr-FR' };
    expect(email.text).toContain(new Intl.NumberFormat(formatterLocale[locale] || 'it-IT', {
      style: 'currency', currency: APPLICATION_CONCIERGE_CURRENCY.toUpperCase(),
    }).format(APPLICATION_CONCIERGE_PRICE_EUR_CENTS / 100));
  });

  it('leaves the offer out when disabled, withdrawn, or sent through WhatsApp', () => {
    const normal = buildCustomerEmail('submitted', sent(), 'order-1', { nowMs: NOW });
    expect(normal.text).not.toContain('Scopri il servizio');
    const whatsapp = buildCustomerEmail('submitted', sent({ submissionChannel: 'whatsapp' }), 'order-1', { nowMs: NOW, afterSendOffer: true });
    expect(whatsapp.text).not.toContain('Scopri il servizio');
    const withdrawn = buildCustomerEmail('withdrawn', sent({ submissionStatus: 'withdrawn' }), 'order-1', { nowMs: NOW, afterSendOffer: true });
    expect(withdrawn.text).not.toContain('Scopri il servizio');
  });
});

it.each(LOCALES)('links the order in the receipt, closure and submission in %s', (locale) => {
  for (const [kind, order] of [
    ['charged', charged()],
    ['not_charged', closedUnsent()],
    ['not_charged', closedUnsent({ notChargedReason: 'posting_closed' })],
    ['submitted', payLaterOrder({ submissionStatus: 'submitted', submittedAt: new Date(NOW - HOUR) })],
  ] as const) {
    const email = buildCustomerEmail(kind, orderIn(locale, order), 'order-1', { nowMs: NOW });
    for (const body of [email.text, email.html]) {
      expect(body).toContain('assisted_application_order_id=order-1');
      if (locale === 'fr') expect(body).not.toMatch(/\b(vous|votre|vos)\b/i);
    }
  }
});

describe('the three messages about the charge', () => {
  it.each(LOCALES)('the receipt names the amount, the date and the transaction in %s', (locale) => {
    const email = buildCustomerEmail('charged', orderIn(locale, charged()), 'order-1', { nowMs: NOW });
    expect(email.locale).toBe(locale);
    expect(email.text).toMatch(/5[,.]99/);
    expect(email.text).toContain('TAAAAAAAA1');
    expect(email.text).toMatch(/2026/);
    expect(email.subject).toMatch(/5[,.]99/);
  });

  it.each(LOCALES)('the refused charge is gentle and links the order page to pay, in %s', (locale) => {
    const email = buildCustomerEmail('charge_failed', orderIn(locale, refused()), 'order-1', { nowMs: NOW });
    expect(email.text).toContain(`https://frontaliereticino.ch${PAGES[locale]}?assisted_application_order_id=order-1`);
    expect(email.text).toMatch(/5[,.]99/);
    expect(email.text).not.toMatch(/inadempien|(?<!ad)debito|legal|avvocat|penale|recupero|Inkasso|Mahnung|recouvrement|collection|overdue/i);
  });

  it.each(LOCALES)('renders the four reminders with the order data in %s', (locale) => {
    for (const kind of ['charge_declined_1', 'charge_declined_2', 'charge_failed', 'charge_final_notice'] as const) {
      const order = orderIn(locale, { ...refused(), jobTitle: 'Receptionist', companyName: 'Alpenblick Hotels',
        submissionCharge: { ...refused().submissionCharge, dueAt: NOW + 48 * HOUR },
      });
      const email = buildCustomerEmail(kind, order, 'order-1', { nowMs: NOW });
      expect(email.text).toContain('Receptionist');
      expect(email.text).toContain('Alpenblick Hotels');
      expect(email.text).toMatch(/5[,.]99/);
      expect(email.text).not.toMatch(/\{(?:job|company|price|nextDate|deadline)\}/);
      expect(email.text).toContain(order.orderPageUrl);
    }
  });

  it.each(LOCALES)('sends localized daily3 notices to the customer with autologin in %s', async locale => {
    const order = orderIn(locale, dailyOrder());
    const accountEmail = 'account@example.test';
    store['order-1'] = order;
    const kinds = ['charge_declined_1', 'charge_declined_2', 'charge_final_notice'];
    const keys = [
      NOTIFICATION_KEYS.customerChargeDeclined1,
      NOTIFICATION_KEYS.customerChargeDeclined2,
      NOTIFICATION_KEYS.customerChargeFinalNotice,
    ];
    for (const [index, kind] of kinds.entries()) {
      const key = keys[index];
      const nowMs = NOW + index * DAY;
      expect(key).toMatch(/^customer_/);
      auth.getUser.mockResolvedValueOnce({ uid: 'user-1', email: accountEmail });
      vi.mocked(getNewsletterSecrets).mockResolvedValueOnce({ newsletterSecret: loginSecret } as any);
      expect(await sendOrderNotification({
        db, orderId: 'order-1', key, nowMs,
        build: (current, { autologin } = {}) => buildCustomerEmail(kind, current, 'order-1', { nowMs, autologin }),
      })).toMatchObject({ ok: true });
      const email = sendEmailCascade.mock.calls[index][0][0].payload;
      expect(email.to).toEqual([accountEmail]);
      expect(email.text).toContain('Alpenblick Hotels');
      expect(email.text).toMatch(/5[,.]99/);
      expect(email.text).toContain(new Intl.DateTimeFormat(locale === 'en' ? 'en-IE' : locale, { dateStyle: 'long', timeZone: 'Europe/Zurich' }).format(NOW + 3 * DAY));
      const url = new URL(email.text.match(/https:\/\/\S*assisted_application_order_id=\S+/)![0]);
      expect(url.searchParams.get('assisted_application_order_id')).toBe('order-1');
      expect(url.searchParams.get('ne')).toBe(accountEmail);
      expect(url.searchParams.get('ac')).toBeTruthy();
      expect(email.html).toContain(url.href.replaceAll('&', '&amp;'));
      expect([email.subject, email.text, email.html].join(' ')).not.toMatch(/\{[a-zA-Z][a-zA-Z0-9_]*\}/);
      expect(email.text).not.toMatch(PAID_OR_REFUND[locale]);
    }
  });

  it.each(LOCALES)('the closure says nothing was charged, in %s', (locale) => {
    const email = buildCustomerEmail('not_charged', orderIn(locale, closedUnsent()), 'order-1', { nowMs: NOW });
    expect(email.text).not.toMatch(PAID_OR_REFUND[locale]);
    expect(email.text).not.toMatch(/\d[,.]\d\d/);
  });

  it('picks the closure wording from the reason recorded on the order', () => {
    const generic = buildCustomerEmail('not_charged', closedUnsent(), 'order-1', { nowMs: NOW });
    expect(generic.text).toContain('Non ti è stato addebitato nulla');
    const closedAd = buildCustomerEmail('not_charged', closedUnsent({ notChargedReason: 'posting_closed' }), 'order-1', { nowMs: NOW });
    expect(closedAd.subject).toBe('L’annuncio Infermiere/a cure acute si è chiuso: non ti è stato addebitato nulla');
    const expired = buildCustomerEmail('not_charged', closedUnsent({ notChargedReason: 'candidate_requirements_expired' }), 'order-1', { nowMs: NOW });
    expect(expired.text).toContain('sono passati 30 giorni');
  });

  it('exists only for an order that pays after the sending', () => {
    for (const kind of ['charged', 'charge_failed', 'not_charged'] as const) {
      expect(() => buildCustomerEmail(kind, { ...charged(), paymentOption: undefined }, 'order-1', { nowMs: NOW })).toThrow(/pay_later_email_for_other_order/);
    }
  });
});

describe('the automated flow’s e-mails never speak of a refund to a card that was not charged', () => {
  const vars = (payLater: boolean, locale: string) => ({
    locale, name: 'Anna', job: 'Infermiere/a', company: 'Clinica Esempio', jobUrl: 'https://jobs.example.ch/x',
    reviewUrl: 'https://frontaliereticino.ch/review', orderId: 'order-1', held: true, openQuestions: 2, payLater,
    noRefundAfterStartConsent: true,
  });

  it.each(LOCALES)('the waiting, withdrawn and expired e-mails in %s', (locale) => {
    for (const kind of ['candidate_review', 'candidate_questions_reminder', 'candidate_posting_withdrawn', 'candidate_requirements_expired'] as const) {
      const before = buildCandidateAutomationEmail(kind, vars(false, locale)).text;
      const after = buildCandidateAutomationEmail(kind, vars(true, locale)).text;
      if (kind !== 'candidate_review') expect(before).toMatch(PAID_OR_REFUND[locale]);
      expect(after).not.toMatch(PAID_OR_REFUND[locale]);
    }
  });

  it('keeps the existing wording for an order paid at checkout', () => {
    const email = buildCandidateAutomationEmail('candidate_posting_withdrawn', vars(false, 'it'));
    expect(email.text).toContain('l’importo non è rimborsabile');
    const payLater = buildCandidateAutomationEmail('candidate_posting_withdrawn', vars(true, 'it'));
    expect(payLater.text).toContain('Non ti è stato addebitato nulla');
  });

  it('turns a refund e-mail that reaches a card that was never charged into «nessun addebito»', () => {
    const closed = buildCandidateAutomationEmail('candidate_posting_closed', { ...vars(true, 'it'), price: '2,99 €' });
    expect(closed.text).not.toMatch(/rimbors|2,99/);
    expect(closed.text).toMatch(/non ti è stato addebitato nulla/i);
  });
});

describe('who gets which message, once', () => {
  const write = (before: Doc, after: Doc) => {
    store['order-1'] = after;
    return handleAssistedApplicationOrderWritten(before, after, 'order-1', { db, nowMs: NOW, automationEnabled: async () => false });
  };

  it('finds the transition of each state, and none for an order paid at checkout', () => {
    expect(payLaterEmailTransitions(payLaterOrder(), charged())).toEqual(['charged']);
    expect(payLaterEmailTransitions(payLaterOrder({ submissionStatus: 'submitted' }), refused(), NOW)).toEqual(['charge_failed']);
    expect(payLaterEmailTransitions(payLaterOrder(), closedUnsent())).toEqual(['not_charged']);
    expect(payLaterEmailTransitions(payLaterOrder(), payLaterOrder({ cvStorageKey: 'x' }))).toEqual([]);
    expect(payLaterEmailTransitions({ paymentStatus: 'pending' }, { paymentStatus: 'paid', paymentOption: undefined })).toEqual([]);
    // Paid twice: the charge is not a «payment made» to announce.
    expect(payLaterEmailTransitions(payLaterOrder(), charged({ submissionCharge: { status: 'succeeded', duplicate: true } }))).toEqual([]);
  });

  it('selects each reminder only while unpaid, within its window and before its key is sent', () => {
    const first = { ...refused(), paymentStatus: 'authorized', submissionCharge: {
      ...refused().submissionCharge, status: 'retry_wait', attempt: 1, nextAttempt: 2, dueAt: NOW + HOUR,
    } };
    const second = { ...first, submissionCharge: { ...first.submissionCharge, attempt: 2, nextAttempt: 3 } };
    const failed = refused();
    const deadline = failed.submissionCharge.dunning.deadlineAt;
    for (const [order, kind, time] of [
      [first, 'charge_declined_1', NOW],
      [second, 'charge_declined_2', NOW],
      [failed, 'charge_failed', NOW],
      [{ ...failed, notifications: { customer_charge_failed: { status: 'sent' } } }, 'charge_final_notice', deadline - 48 * HOUR],
    ] as const) {
      expect(payLaterEmailTransitions({}, order, time)).toEqual([kind]);
      for (const patch of [{ paymentStatus: 'paid' }, { paymentStatus: 'refunded' }, { submissionStatus: 'withdrawn' }, { submissionStatus: 'closed' }]) {
        expect(payLaterEmailTransitions({}, { ...order, ...patch }, time)).not.toContain(kind);
      }
      expect(payLaterEmailTransitions({}, { ...order, notifications: {
        ...('notifications' in order ? order.notifications : {}), [`customer_${kind}`]: { status: 'sent' },
      } }, time)).not.toContain(kind);
    }
    expect(payLaterEmailTransitions({}, failed, deadline - 48 * HOUR - 1)).not.toContain('charge_final_notice');
    expect(payLaterEmailTransitions({}, failed, deadline)).toEqual([]);
  });

  it('sends one daily3 notice per slot, after each definitive result, without the failed-charge email', async () => {
    const first = dailyOrder();
    await write(payLaterOrder({ submissionStatus: 'submitted' }), first);
    expect(sentKeys()).toEqual([NOTIFICATION_KEYS.customerChargeDeclined1]);

    const second = dailyOrder({ attempt: 2, nextAttempt: 3 }, { notifications: store['order-1'].notifications });
    expect(payLaterEmailTransitions(first, second, NOW + DAY - 1)).toEqual([]);
    expect(payLaterEmailTransitions(first, second, NOW + DAY)).toEqual(['charge_declined_2']);
    store['order-1'] = second;
    await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + DAY });
    await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + DAY + HOUR });
    expect(sentKeys()).toEqual([NOTIFICATION_KEYS.customerChargeDeclined1, NOTIFICATION_KEYS.customerChargeDeclined2]);

    const third = dailyOrder({ status: 'failed', attempt: 3 }, {
      paymentStatus: 'charge_failed', notifications: store['order-1'].notifications,
    });
    expect(payLaterEmailTransitions(second, third, NOW + 2 * DAY)).toEqual(['charge_final_notice']);
    store['order-1'] = third;
    await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + 2 * DAY });
    await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + 3 * DAY });
    expect(sentKeys()).toEqual([
      NOTIFICATION_KEYS.customerChargeDeclined1, NOTIFICATION_KEYS.customerChargeDeclined2, NOTIFICATION_KEYS.customerChargeFinalNotice,
    ]);
  });

  it('does not recover an expired first daily notice under its old key', async () => {
    const { key, entry } = seedMisdelivery('owner');
    store['order-1'] = dailyOrder({ attempt: 2, nextAttempt: 3 }, {
      notifications: store['order-1'].notifications,
    });
    await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + DAY });
    expect(sentKeys()).toEqual([NOTIFICATION_KEYS.customerChargeDeclined2]);
    expect(store['order-1'].notifications[key]).toEqual(entry);
  });

  it.each(['unknown', 'retry_wait'])('uses the hourly backstop while the attempt is %s', async status => {
    const order = dailyOrder({ status, attempt: status === 'unknown' ? 2 : 1, nextAttempt: 2 });
    store['order-1'] = order;
    await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + DAY + HOUR - 1 });
    expect(sentKeys()).toEqual([]);
    await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + DAY + 2 * HOUR - 1 });
    expect(sentKeys()).toEqual([NOTIFICATION_KEYS.customerChargeDeclined2]);
    expect(sendEmailCascade.mock.calls[0][0][0].payload.text).not.toMatch(/rifiutato|riprovato/i);
  });

  it('does not send a daily3 notice again after an interrupted send with unknown delivery', async () => {
    store['order-1'] = dailyOrder({}, { notifications: {
      customer_charge_declined_1: { status: 'sending', claimedAt: new Date(NOW) },
    } });
    await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + HOUR });
    expect(sentKeys().filter(key => key.startsWith('customer_charge_'))).toEqual([]);
    expect(store['order-1'].notifications.customer_charge_declined_1.status).toBe('ambiguous');
  });

  it('skips a second notice on the same Zurich date and stops all reminders once paid', async () => {
    const order = dailyOrder({ attempt: 2, nextAttempt: 3 }, {
      notifications: { customer_charge_declined_1: { status: 'sent', sentAt: new Date(NOW + DAY - HOUR) } },
    });
    expect(payLaterEmailTransitions({}, order, NOW + DAY)).toEqual([]);
    store['order-1'] = { ...order, paymentStatus: 'paid' };
    await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + 2 * DAY + HOUR });
    expect(sentKeys().filter(key => key.startsWith('customer_charge_'))).toEqual([]);
  });

  it('sends the receipt once, however many times the order is written afterwards', async () => {
    const before = payLaterOrder({ submissionStatus: 'submitted', notifications: { customer_submitted: { status: 'sent' } } });
    await write(before, { ...charged(), notifications: before.notifications });
    await write(before, { ...store['order-1'] });
    await write(before, { ...store['order-1'] });
    expect(sentKeys().filter((key) => key === NOTIFICATION_KEYS.customerCharged)).toHaveLength(1);
    const payload = sendEmailCascade.mock.calls[0][0][0].payload;
    expect(payload.to).toEqual(['candidata@example.com']);
    expect(payload.text).toContain('TAAAAAAAA1');
  });

  it('sends the refused-charge e-mail once, and never when the candidate then pays', async () => {
    const before = payLaterOrder({ submissionStatus: 'submitted' });
    await write(before, refused());
    await write(before, { ...store['order-1'] });
    expect(sentKeys()).toEqual([NOTIFICATION_KEYS.customerChargeFailed]);
    // A later sweep does not send it again either.
    await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + HOUR });
    expect(sentKeys().filter((key) => key === NOTIFICATION_KEYS.customerChargeFailed)).toHaveLength(1);
  });

  it('never sends «paid» to an order that did not pay', async () => {
    await write(payLaterOrder(), payLaterOrder({ submissionStatus: 'submitted' }));
    await write(payLaterOrder(), refused());
    expect(sentKeys()).not.toContain(NOTIFICATION_KEYS.customerCharged);
    // Even a stale write that claims it: the state is checked again inside the claim.
    store['order-1'] = payLaterOrder({ submissionStatus: 'submitted' });
    const forged = await handleAssistedApplicationOrderWritten(payLaterOrder(), charged(), 'order-1', { db, nowMs: NOW, automationEnabled: async () => false });
    expect(forged.results.filter((r: any) => r.key === NOTIFICATION_KEYS.customerCharged).every((r: any) => r.ok === false)).toBe(true);
    expect(sentKeys()).not.toContain(NOTIFICATION_KEYS.customerCharged);
  });

  it('sends the closure e-mail when an order closes without going out', async () => {
    await write(payLaterOrder(), closedUnsent({ notChargedReason: 'posting_closed' }));
    expect(sentKeys()).toEqual([NOTIFICATION_KEYS.customerNotCharged]);
    expect(sendEmailCascade.mock.calls[0][0][0].payload.subject).toContain('si è chiuso');
  });

  it('puts the receipt in the «inviata» e-mail when the charge already went through, and then sends no second one', async () => {
    await write(payLaterOrder(), charged());
    expect(sentKeys()).toEqual([NOTIFICATION_KEYS.customerSubmitted]);
    expect(store['order-1'].notifications[NOTIFICATION_KEYS.customerSubmitted].chargeIncluded).toBe(true);
    // The welcome pair is not what is under test: it already went.
    store['order-1'].notifications.customer_intro = { status: 'sent' };
    store['order-1'].notifications.owner_new_order = { status: 'sent' };
    await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + HOUR });
    expect(sentKeys()).toEqual([NOTIFICATION_KEYS.customerSubmitted]);
  });

  it('sends the receipt on its own when the «inviata» e-mail went out before the charge', async () => {
    await write(payLaterOrder({ submissionStatus: 'ready_for_manual_submission' }), payLaterOrder({ submissionStatus: 'submitted' }));
    expect(sentKeys()).toEqual([NOTIFICATION_KEYS.customerSubmitted]);
    expect(store['order-1'].notifications[NOTIFICATION_KEYS.customerSubmitted].chargeIncluded).toBeUndefined();
    await write(store['order-1'], { ...charged(), notifications: store['order-1'].notifications });
    expect(sentKeys()).toEqual([NOTIFICATION_KEYS.customerSubmitted, NOTIFICATION_KEYS.customerCharged]);
  });

  it('the sweep retries a failed receipt, leaves an old one to the owner and never touches a settled order twice', async () => {
    store['order-1'] = charged({ notifications: { customer_submitted: { status: 'sent' }, customer_charged: { status: 'failed' } } });
    store['order-2'] = charged({ orderId: 'order-2', submissionCharge: { status: 'succeeded', chargedAt: NOW - 30 * DAY }, notifications: { customer_submitted: { status: 'sent' } } });
    const first = await runAssistedApplicationNotificationSweep({ db, nowMs: NOW });
    expect(first.payLater).toBe(1);
    await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + HOUR });
    expect(sentKeys().filter((key) => key === NOTIFICATION_KEYS.customerCharged)).toHaveLength(1);
    expect(store['order-2'].notifications.customer_charged).toBeUndefined();
  });
});


it.each(Object.values(NOTIFICATION_KEYS))('routes %s by its prefix without exceptions', async (key) => {
  const order = payLaterOrder();
  store['order-1'] = order;
  expect(key).toMatch(/^(customer|owner)_/);
  const to = key.startsWith('customer_') ? order.customerEmail : ASSISTED_APPLICATION_OWNER_EMAIL;
  const result = await sendOrderNotification({
    db, orderId: 'order-1', key, nowMs: NOW,
    build: () => ({ subject: 'Test', html: '<p>Test</p>', text: 'Test' }),
  });
  expect(result).toMatchObject({ ok: true, to });
  expect(sendEmailCascade.mock.calls[0][0][0].payload.to).toEqual([to]);
});

it.each(LOCALES)('renders all pay-later customer templates in %s', (locale) => {
  const cases = [
    ['intro', payLaterOrder()], ['recovery', payLaterOrder()], ['reminder', payLaterOrder()],
    ['received', payLaterOrder()], ['submitted', charged()], ['withdrawn', payLaterOrder()],
    ['charged', charged()], ['charge_declined_1', refused()], ['charge_declined_2', refused()],
    ['charge_failed', refused()], ['charge_final_notice', refused()], ['not_charged', closedUnsent()],
    ['not_charged', closedUnsent({ notChargedReason: 'posting_closed' })],
    ['not_charged', closedUnsent({ notChargedReason: 'candidate_requirements_expired' })],
  ] as const;
  for (const [kind, order] of cases) {
    const { subject, text, html } = buildCustomerEmail(kind, orderIn(locale, order), 'order-1', { nowMs: NOW, automation: true });
    for (const part of [subject, text, html]) expect(part, kind).not.toMatch(/\{[A-Za-z]+\}/);
    if (kind.startsWith('charge_')) expect(html.match(/font-size:24px;font-weight:800;[^"]*">(.*?)<\/div>/s)?.[1], kind).toMatch(/5[,.]99/);
  }
});

it.each(LOCALES)('renders all automated candidate templates with pay later in %s', (locale) => {
  for (const kind of [
    'candidate_review', 'candidate_reminder', 'candidate_handoff', 'candidate_handoff_reminder',
    'candidate_action_needed', 'candidate_questions_reminder', 'candidate_posting_closed',
    'candidate_posting_withdrawn', 'candidate_requirements_expired',
    'candidate_requirements_expired_refunded', 'candidate_followup_review',
  ] as const) {
    const { subject, text, html } = buildCandidateAutomationEmail(kind, {
      locale, payLater: true, job: 'Receptionist', company: 'Hotel Esempio', orderId: 'order-1',
      reviewUrl: 'https://example.com/review/', deadlineAt: NOW + DAY, held: true, price: '5,99 €',
    });
    for (const part of [subject, text, html]) expect(part, kind).not.toMatch(/\{[A-Za-z]+\}/);
  }
});

function seedMisdelivery(scenario = 'owner') {
  const key = NOTIFICATION_KEYS.customerChargeDeclined1;
  const order = payLaterOrder({
    paymentStatus: scenario === 'paid' ? 'paid' : 'authorized',
    submissionStatus: scenario === 'withdrawn' ? 'withdrawn' : 'submitted',
    submissionCharge: {
      status: 'retry_wait', attempt: 1, nextAttempt: 2, dueAt: NOW + DAY,
      dunning: { startedAt: NOW - HOUR, deadlineAt: NOW + 7 * DAY },
    },
  });
  const entry = {
    status: 'sent', deliveryStatus: 'delivered', sentAt: new Date(NOW - HOUR),
    to: scenario === 'customer' ? order.customerEmail : ASSISTED_APPLICATION_OWNER_EMAIL,
  };
  store['order-1'] = {
    ...order,
    notifications: { [key]: entry, customer_intro: { status: 'sent' }, owner_new_order: { status: 'sent' } },
  };
  return { key, order, entry };
}

it.each(['owner', 'customer', 'paid', 'withdrawn'] as const)('sweep corrects a due misdelivery once (%s)', async (scenario) => {
  const { key, order, entry } = seedMisdelivery(scenario);
  await runAssistedApplicationNotificationSweep({ db, nowMs: NOW });
  await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + HOUR });
  if (scenario === 'owner') {
    expect(sentKeys()).toEqual([key]);
    expect(sendEmailCascade.mock.calls[0][0][0].payload.to).toEqual([order.customerEmail]);
    expect(store['order-1'].notifications[key]).toMatchObject({
      status: 'sent', to: order.customerEmail, deliveryStatus: 'unknown',
      misdelivered: { to: 'owner', at: entry.sentAt, resentAt: new Date(NOW) },
    });
  } else {
    expect(sentKeys()).toEqual([]);
    expect(store['order-1'].notifications[key]).toEqual(entry);
  }
});

it.each([
  { scenario: 'provider recovery', ambiguous: false, recovers: true, attempts: 2 },
  { scenario: 'ambiguous delivery', ambiguous: true, recovers: true, attempts: 1 },
  { scenario: 'persistent rejection', ambiguous: false, recovers: false, attempts: 3 },
])('bounds correction retries after $scenario', async ({ ambiguous, recovers, attempts }) => {
  const { key, order, entry } = seedMisdelivery();
  const rejection = { sent: [], ambiguous: [], failed: [{ error: 'provider_error', ambiguousDelivery: ambiguous }] };
  if (recovers) sendEmailCascade.mockResolvedValueOnce(rejection);
  else sendEmailCascade.mockResolvedValue(rejection);

  await runAssistedApplicationNotificationSweep({ db, nowMs: NOW });
  await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + 1 });
  expect(sentKeys()).toEqual([key]);
  for (let hour = 1; hour <= 4; hour += 1) {
    await runAssistedApplicationNotificationSweep({ db, nowMs: NOW + hour * HOUR });
  }

  expect(sentKeys()).toEqual(Array(attempts).fill(key));
  for (const call of sendEmailCascade.mock.calls) expect(call[0][0].payload.to).toEqual([order.customerEmail]);
  expect(store['order-1'].notifications[key]).toMatchObject({
    attempts,
    status: ambiguous ? 'ambiguous' : recovers ? 'sent' : 'failed',
    misdelivered: { at: entry.sentAt, resentAt: recovers && !ambiguous ? new Date(NOW + HOUR) : null },
  });
});
