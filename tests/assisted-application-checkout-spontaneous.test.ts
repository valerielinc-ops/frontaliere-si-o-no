/**
 * Il checkout di una candidatura spontanea (scheda 18b): l'interruttore, il canale ufficiale, il ruolo desiderato,
 * «già candidato» e l'ordine normale che non cambia. Datori e URL inventati.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

let store: Record<string, Record<string, Record<string, unknown>>> = {};
let generatedOrderNumber = 0;

function makeCollectionRef(collectionName: string) {
  return {
    doc: (id?: string) => makeDocRef(collectionName, id || `order-${++generatedOrderNumber}`),
    async get() {
      return {
        docs: Object.entries(store[collectionName] || {}).map(([id, data]) => ({
          id,
          data: () => data,
          ref: makeDocRef(collectionName, id),
        })),
      };
    },
    where(field: string, _operator: string, value: unknown) {
      return {
        async get() {
          return {
            docs: Object.entries(store[collectionName] || {})
              .filter(([, data]) => data[field] === value)
              .map(([id, data]) => ({ id, data: () => data, ref: makeDocRef(collectionName, id) })),
          };
        },
      };
    },
  };
}

function makeDocRef(collectionName: string, id: string) {
  return {
    id,
    async get() {
      const data = store[collectionName]?.[id];
      return { id, exists: data != null, data: () => data };
    },
    async set(data: Record<string, unknown>, options?: { merge?: boolean }) {
      const current = store[collectionName]?.[id] || {};
      store[collectionName] ||= {};
      store[collectionName][id] = options?.merge ? { ...current, ...data } : data;
    },
    collection: (name: string) => makeCollectionRef(`${collectionName}/${id}/${name}`),
  };
}

function makeFirestore() {
  const database = () => ({
    collection: (name: string) => makeCollectionRef(name),
    runTransaction: async (callback: any) => callback({
      get: (ref: any) => ref.get(),
      set: (ref: any, data: Record<string, unknown>, options?: { merge?: boolean }) => ref.set(data, options),
    }),
  });
  return Object.assign(
    database,
    { FieldValue: { serverTimestamp: () => '__server_timestamp__' } },
  );
}

const { generateServerTextMock, preflightSpy, resolveProposalCheckoutMock } = vi.hoisted(() => ({
  generateServerTextMock: vi.fn(),
  preflightSpy: vi.fn(),
  resolveProposalCheckoutMock: vi.fn(),
}));
vi.mock('../functions/src/geminiGenerate.js', () => ({ generateServerText: generateServerTextMock }));
// The real preflight by default; a test replaces it to pin what the checkout does with its verdict.
vi.mock('../functions/src/applicationConciergeEligibility.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../functions/src/applicationConciergeEligibility.js')>();
  preflightSpy.mockImplementation(actual.preflightExistingCvEligibility);
  return { ...actual, preflightExistingCvEligibility: (...args: unknown[]) => preflightSpy(...args) };
});
const postingClosedForSale = vi.hoisted(() => vi.fn());
vi.mock('../functions/src/assistedApplicationSaleCheck.js', () => ({ postingClosedForSale }));
vi.mock('../functions/src/candidateApplicationProposals.js', () => ({
  resolveCandidateProposalCheckout: (...args: unknown[]) => resolveProposalCheckoutMock(...args),
}));

const firestore = makeFirestore();
const verifyIdToken = vi.fn(async (token: string) => {
  if (token === 'good-token') return { uid: 'user-42', email: 'candidate@example.com' };
  if (token === 'other-token') return { uid: 'user-43', email: 'other@example.com' };
  throw new Error('invalid_token');
});

vi.mock('firebase-admin', () => ({
  default: {
    firestore,
    auth: () => ({ verifyIdToken }),
  },
}));

vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => firestore(),
  FieldValue: firestore.FieldValue,
}));

vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ verifyIdToken }),
}));

let spontaneousFlag = 'on';
const getRemoteConfigValueMock = vi.fn(async (key: string) => {
  if (key === 'STRIPE_SECRET_KEY') return 'sk_test_assisted';
  if (key === 'STRIPE_WEBHOOK_SECRET') return 'whsec_assisted';
  if (key === 'SPONTANEOUS_APPLICATIONS') return spontaneousFlag;
  return '';
});

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: (key: string) => getRemoteConfigValueMock(key),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

const stripeCheckoutSessionsCreate = vi.fn(async () => ({
  id: 'cs_assisted_1',
  url: 'https://checkout.stripe.com/cs_assisted_1',
  expires_at: 4102444800,
}));
const stripeCheckoutSessionsRetrieve = vi.fn(async () => ({
  id: 'cs_assisted_1',
  status: 'open',
  expires_at: 4102444800,
}));
const stripeConstructEvent = vi.fn();
const assistedApplicationPaymentProvider = vi.fn(async () => 'stripe');
const sumUpCheckoutCreate = vi.fn(async () => ({
  id: 'sumup_checkout_1',
}));
const retrieveSumUpCheckoutMock = vi.fn();
const applySumUpCheckoutMock = vi.fn();

vi.mock('stripe', () => {
  class MockStripe {
    checkout = {
      sessions: {
        create: stripeCheckoutSessionsCreate,
        retrieve: stripeCheckoutSessionsRetrieve,
      },
    };
    webhooks = { constructEvent: stripeConstructEvent };
  }
  return { default: MockStripe };
});

vi.mock('../functions/src/sumupAssistedApplicationCore.js', () => ({
  getAssistedApplicationPaymentProvider: (...args: unknown[]) => assistedApplicationPaymentProvider(...args),
  createSumUpAssistedApplicationCheckout: (...args: unknown[]) => sumUpCheckoutCreate(...args),
  SUMUP_PAYMENT_PROVIDER: 'sumup',
  retrieveSumUpCheckout: (...args: unknown[]) => retrieveSumUpCheckoutMock(...args),
}));
vi.mock('../functions/src/assistedApplicationSumupWebhook.js', () => ({
  applyAssistedApplicationSumUpCheckout: (...args: unknown[]) => applySumUpCheckoutMock(...args),
}));

function request(overrides: Record<string, unknown> = {}) {
  return {
    method: 'POST',
    body: {
      jobId: 'job-42',
      companyId: 'company-acme',
      jobUrl: 'https://jobs.example.test/jobs/job-42',
      companyName: 'ACME SA',
      jobTitle: 'Software Developer',
      companyLogo: 'https://cdn.example.test/logos/acme.png',
      companyKey: 'company-acme',
      location: 'Lugano',
      canton: 'TI',
      contract: 'full-time',
      salaryMin: 75000,
      salaryMax: 90000,
      salarySource: 'reported',
      salaryCurrency: 'CHF',
      baseSalary: { currency: 'CHF', value: { minValue: 75000, maxValue: 90000, unitText: 'YEAR' } },
      postedDate: '2026-10-01',
      firstSeenAt: '2026-10-02T10:00:00.000Z',
      sector: 'Tecnologia',
      category: 'tech',
      experimentVariant: 'assisted_application',
      copyVariant: 'time_saved',
      successUrl: 'https://frontaliereticino.ch/lavoro/job-42',
      cancelUrl: 'https://frontaliereticino.ch/lavoro/job-42',
      requestKey: 'assisted-request-key-42',
      amount: 1,
    },
    get: (name: string) => (name.toLowerCase() === 'authorization' ? 'Bearer good-token' : ''),
    ...overrides,
  };
}

async function loadCheckout() {
  return import('../functions/src/assistedApplicationCheckout.js');
}

beforeEach(() => {
  store = {};
  generatedOrderNumber = 0;
  vi.clearAllMocks();
  generateServerTextMock.mockReset();
  getRemoteConfigValueMock.mockImplementation(async (key: string) => {
    if (key === 'STRIPE_SECRET_KEY') return 'sk_test_assisted';
    if (key === 'STRIPE_WEBHOOK_SECRET') return 'whsec_assisted';
    return '';
  });
  stripeCheckoutSessionsCreate.mockImplementation(async () => ({
    id: 'cs_assisted_1',
    url: 'https://checkout.stripe.com/cs_assisted_1',
    expires_at: 4102444800,
  }));
  stripeCheckoutSessionsRetrieve.mockImplementation(async (id?: string) => ({
    id: id || 'cs_assisted_1', status: 'open', payment_status: 'unpaid', amount_total: 299, currency: 'eur',
    url: 'https://checkout.stripe.com/' + (id || 'cs_assisted_1'), expires_at: Math.floor(Date.now() / 1000) + 3600,
  }));
  assistedApplicationPaymentProvider.mockResolvedValue('stripe');
  sumUpCheckoutCreate.mockImplementation(async () => ({
    id: 'sumup_checkout_1',
  }));
  retrieveSumUpCheckoutMock.mockImplementation(async (id: string) => {
    const entry = Object.entries(store.assisted_applications || {}).find(([, row]) => row.sumupCheckoutId === id);
    return { id, checkout_reference: entry?.[0], amount: 2.99, currency: 'EUR', status: 'PENDING' };
  });
  applySumUpCheckoutMock.mockImplementation(async (checkout: { id: string; checkout_reference: string }) => {
    const row = store.assisted_applications[checkout.checkout_reference];
    if (row?.sumupCheckoutId === checkout.id && row.paymentStatus !== 'refunded') {
      Object.assign(row, { paymentStatus: 'paid', checkoutSessionStatus: 'completed' });
    }
    return { paymentStatus: row?.paymentStatus };
  });
});


import { spontaneousJobId } from '../functions/src/lib/spontaneousChannelId.js';

const ID = spontaneousJobId('employer-demo');
const recent = new Date(Date.now() - 4 * 86_400_000).toISOString();
const channelFile = {
  version: 1, count: 1,
  channels: [{
    id: ID, company: 'Demo AG', companyKey: 'demo-ag', url: 'https://demo.example/lavora-con-noi/', canton: 'TI', location: 'Lugano',
    titleLang: 'it', evidence: 'page', lastSeenAt: recent, lastVerifiedAt: recent,
  }],
};

function spontaneousRequest(overrides: Record<string, unknown> = {}) {
  const base = request();
  return {
    ...base,
    body: {
      requestKey: 'spontaneous-key-1', amount: 1, experimentVariant: 'assisted_application', copyVariant: 'time_saved',
      successUrl: 'https://frontaliereticino.ch/lavoro/', cancelUrl: 'https://frontaliereticino.ch/lavoro/',
      jobId: ID, applicationKind: 'spontaneous', desiredRole: 'Infermiere', desiredArea: 'Cure',
      // What the browser claims about the employer is not trusted.
      companyName: 'Altro SA', jobUrl: 'https://evil.example/', jobTitle: 'Posto inventato', salaryMin: 99000,
      ...overrides,
    },
  };
}

beforeEach(async () => {
  store = {};
  generatedOrderNumber = 0;
  spontaneousFlag = 'on';
  vi.clearAllMocks();
  postingClosedForSale.mockResolvedValue(false);
  getRemoteConfigValueMock.mockImplementation(async (key: string) => {
    if (key === 'STRIPE_SECRET_KEY') return 'sk_test_assisted';
    if (key === 'STRIPE_WEBHOOK_SECRET') return 'whsec_assisted';
    if (key === 'SPONTANEOUS_APPLICATIONS') return spontaneousFlag;
    return '';
  });
  stripeCheckoutSessionsCreate.mockImplementation(async () => ({
    id: 'cs_assisted_1', url: 'https://checkout.stripe.com/cs_assisted_1', expires_at: 4102444800,
  }));
  assistedApplicationPaymentProvider.mockResolvedValue('stripe');
  const { resetSpontaneousChannelsCache } = await import('../functions/src/assistedApplicationSpontaneous.js');
  resetSpontaneousChannelsCache();
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(channelFile), json: async () => channelFile,
  })));
});
afterEach(() => vi.unstubAllGlobals());

describe('spontaneous application checkout', () => {
  it('with the switch off the server refuses it, and the ordinary order is unchanged', async () => {
    spontaneousFlag = 'off';
    const { handleCreateAssistedApplicationCheckout } = await loadCheckout();
    await expect(handleCreateAssistedApplicationCheckout(spontaneousRequest())).resolves.toMatchObject({ status: 404, body: { error: 'spontaneous_unavailable' } });
    await expect(handleCreateAssistedApplicationCheckout(request())).resolves.toMatchObject({ status: 200 });
    const order = Object.values(store.assisted_applications)[0];
    expect(order.applicationKind).toBeUndefined();
    expect(order.desiredRole).toBeUndefined();
  });

  it('creates the order from the published channel, with the kind and the desired role', async () => {
    const { handleCreateAssistedApplicationCheckout } = await loadCheckout();
    await expect(handleCreateAssistedApplicationCheckout(spontaneousRequest())).resolves.toMatchObject({ status: 200, body: { ok: true } });
    const order = Object.values(store.assisted_applications)[0];
    expect(order).toMatchObject({
      applicationKind: 'spontaneous', desiredRole: 'Infermiere', desiredArea: 'Cure', jobId: ID,
      companyName: 'Demo AG', jobUrl: 'https://demo.example/lavora-con-noi/',
    });
    expect(order.jobTitle).toBe('Candidatura spontanea: Infermiere');
    expect(order.salaryMin).toBeUndefined();
    // Its channel was just read from the published file: no second look.
    expect(postingClosedForSale).not.toHaveBeenCalled();
  });

  it('needs the desired role', async () => {
    const { handleCreateAssistedApplicationCheckout } = await loadCheckout();
    await expect(handleCreateAssistedApplicationCheckout(spontaneousRequest({ desiredRole: '  ' })))
      .resolves.toMatchObject({ status: 400, body: { error: 'spontaneous_role_required' } });
    expect(store.assisted_applications).toBeUndefined();
  });

  it('refuses a channel the file no longer publishes', async () => {
    const { handleCreateAssistedApplicationCheckout } = await loadCheckout();
    await expect(handleCreateAssistedApplicationCheckout(spontaneousRequest({ jobId: spontaneousJobId('unknown-employer') })))
      .resolves.toMatchObject({ status: 409, body: { error: 'spontaneous_channel_unavailable' } });
  });

  it('refuses a channel that opens a list of roles: no order, no payment session', async () => {
    const listFile = { ...channelFile, channels: [{ ...channelFile.channels[0], listing: true }] };
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(listFile), json: async () => listFile,
    })));
    const { handleCreateAssistedApplicationCheckout } = await loadCheckout();
    await expect(handleCreateAssistedApplicationCheckout(spontaneousRequest()))
      .resolves.toMatchObject({ status: 409, body: { error: 'spontaneous_channel_unavailable' } });
    expect(store.assisted_applications).toBeUndefined();
    expect(stripeCheckoutSessionsCreate).not.toHaveBeenCalled();
  });

  it('refuses a second application to the same employer within six months, not another employer', async () => {
    const { handleCreateAssistedApplicationCheckout } = await loadCheckout();
    await handleCreateAssistedApplicationCheckout(spontaneousRequest());
    const [firstId] = Object.keys(store.assisted_applications);
    store.assisted_applications[firstId].paymentStatus = 'paid';
    store.assisted_applications[firstId].createdAt = new Date(Date.now() - 30 * 86_400_000).toISOString();
    await expect(handleCreateAssistedApplicationCheckout(spontaneousRequest({ requestKey: 'spontaneous-key-2', desiredRole: 'Capo reparto' })))
      .resolves.toMatchObject({ status: 409, body: { error: 'spontaneous_already_applied' } });
    store.assisted_applications[firstId].createdAt = new Date(Date.now() - 200 * 86_400_000).toISOString();
    await expect(handleCreateAssistedApplicationCheckout(spontaneousRequest({ requestKey: 'spontaneous-key-3', desiredRole: 'Capo reparto' })))
      .resolves.toMatchObject({ status: 200 });
  });

  it('the fit check never blocks a spontaneous application', async () => {
    const { handleCheckAssistedApplicationFit } = await loadCheckout();
    const result = await handleCheckAssistedApplicationFit({
      method: 'POST', body: { jobId: ID, jobUrl: 'https://demo.example/lavora-con-noi/', jobTitle: 'Candidatura spontanea: Infermiere', companyName: 'Demo AG' },
      get: (name: string) => (name.toLowerCase() === 'authorization' ? 'Bearer good-token' : ''),
    });
    expect(result.body).toMatchObject({ ok: true, status: 'unverified' });
  });
});
