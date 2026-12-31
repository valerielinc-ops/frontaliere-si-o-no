import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── An in-memory Firestore, enough for the previews, the kept postings and the orders ──
let store: Record<string, Record<string, Record<string, any>>> = {};
let generatedOrderNumber = 0;

function makeCollectionRef(collectionName: string) {
  return {
    doc: (id?: string) => makeDocRef(collectionName, id || `order-${++generatedOrderNumber}`),
    async get() {
      return { docs: Object.entries(store[collectionName] || {}).map(([id, data]) => ({ id, data: () => data, ref: makeDocRef(collectionName, id) })) };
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
    async get() { const data = store[collectionName]?.[id]; return { id, exists: data != null, data: () => data }; },
    async set(data: Record<string, unknown>, options?: { merge?: boolean }) {
      const current = store[collectionName]?.[id] || {};
      store[collectionName] ||= {};
      store[collectionName][id] = options?.merge ? { ...current, ...data } : data;
    },
    collection: (name: string) => makeCollectionRef(`${collectionName}/${id}/${name}`),
  };
}
function makeDb() {
  return {
    collection: (name: string) => makeCollectionRef(name),
    runTransaction: async (callback: any) => callback({
      get: (ref: any) => ref.get(),
      set: (ref: any, data: Record<string, unknown>, options?: { merge?: boolean }) => ref.set(data, options),
    }),
  };
}
const firestore = Object.assign(() => makeDb(), { FieldValue: { serverTimestamp: () => '__server_timestamp__' } });

const verifyIdToken = vi.fn(async (token: string) => {
  if (token === 'good-token') return { uid: 'user-42', email: 'candidate@example.com', firebase: { sign_in_provider: 'google.com' } };
  if (token === 'other-token') return { uid: 'user-43', email: 'other@example.com', firebase: { sign_in_provider: 'google.com' } };
  if (token === 'anon-token') return { uid: 'anon-1', firebase: { sign_in_provider: 'anonymous' } };
  throw new Error('invalid_token');
});
vi.mock('firebase-admin', () => ({ default: { firestore, auth: () => ({ verifyIdToken }) } }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => firestore(), FieldValue: firestore.FieldValue }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ verifyIdToken }) }));

let pasteLinkSwitch = 'on';
const getRemoteConfigValueMock = vi.fn(async (key: string) => {
  if (key === 'PASTE_LINK_APPLICATION') return pasteLinkSwitch;
  if (key === 'STRIPE_SECRET_KEY') return 'sk_test_assisted';
  if (key === 'STRIPE_WEBHOOK_SECRET') return 'whsec_assisted';
  return '';
});
vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: (key: string) => getRemoteConfigValueMock(key),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));
const stripeCheckoutSessionsCreate = vi.fn(async () => ({ id: 'cs_ext_1', url: 'https://checkout.stripe.com/cs_ext_1', expires_at: 4102444800 }));
vi.mock('stripe', () => {
  class MockStripe {
    checkout = { sessions: { create: stripeCheckoutSessionsCreate, retrieve: vi.fn() } };
    webhooks = { constructEvent: vi.fn() };
  }
  return { default: MockStripe };
});
vi.mock('../functions/src/sumupAssistedApplicationCore.js', () => ({
  getAssistedApplicationPaymentProvider: vi.fn(async () => 'stripe'),
  createSumUpAssistedApplicationCheckout: vi.fn(),
  SUMUP_PAYMENT_PROVIDER: 'sumup',
  retrieveSumUpCheckout: vi.fn(),
}));
vi.mock('../functions/src/assistedApplicationSumupWebhook.js', () => ({ applyAssistedApplicationSumUpCheckout: vi.fn() }));
vi.mock('../functions/src/geminiGenerate.js', () => ({ generateServerText: vi.fn() }));
const postingClosedForSale = vi.hoisted(() => vi.fn());
vi.mock('../functions/src/assistedApplicationSaleCheck.js', () => ({ postingClosedForSale }));

const PUBLIC = [{ address: '93.184.216.34', family: 4 }];
const NOW = Date.UTC(2026, 11, 17, 10, 0, 0);

/** A pinned `https.request` stand-in, as in the candidate-link tests. */
type FakeRoute = { status?: number; headers?: Record<string, string>; body?: string };
function fakeRequest(routes: Record<string, FakeRoute | FakeRoute[]>) {
  const seen: string[] = [];
  const requests: { headers: Record<string, string>; signal: AbortSignal }[] = [];
  const impl = (url: URL, options: any, onResponse: (response: any) => void) => {
    seen.push(url.href);
    requests.push(options);
    const req: any = new EventEmitter();
    req.destroy = (error?: Error) => { if (error) req.emit('error', error); };
    req.end = () => {
      const entry = routes[url.href];
      const route = (Array.isArray(entry) ? entry.shift() : entry) || { status: 404 };
      const response: any = new EventEmitter();
      response.statusCode = route.status ?? 200;
      response.headers = { 'content-type': 'text/html; charset=utf-8', ...(route.headers || {}) };
      response.resume = () => {};
      response.destroy = () => {};
      queueMicrotask(() => {
        onResponse(response);
        if (route.body !== undefined) response.emit('data', Buffer.from(route.body));
        response.emit('end');
      });
    };
    return req;
  };
  return { impl, seen, requests };
}

const jobLd = (extra: Record<string, unknown> = {}) => `<html><head><script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Addetto logistica', description: 'Gestione del magazzino.',
  hiringOrganization: { '@type': 'Organization', name: 'Esempio Logistica SA' },
  jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: 'Mendrisio', addressCountry: 'CH' } },
  ...extra,
})}</script></head><body><h1>Addetto logistica</h1><p>Candidati subito per questo posto presso Esempio Logistica SA a Mendrisio. ${'Descrizione del ruolo. '.repeat(20)}</p></body></html>`;

function previewRequest(url: unknown, token = 'good-token', headers: Record<string, string> = {}) {
  return {
    method: 'POST',
    body: { url },
    get: (name: string) => (name.toLowerCase() === 'authorization' ? `Bearer ${token}` : headers[name.toLowerCase()] || ''),
  };
}

async function runPreview(url: unknown, pages: Record<string, any> = {}, extra: Record<string, unknown> = {}, token = 'good-token') {
  const { handlePreviewExternalPosting } = await import('../functions/src/assistedApplicationExternalPreview.js');
  const { readPublicPage } = await import('../functions/src/assistedApplicationCandidateLinks.js');
  const fake = fakeRequest(pages);
  const response = await handlePreviewExternalPosting(previewRequest(url, token) as any, {
    db: () => makeDb(),
    readFlag: async () => pasteLinkSwitch === 'on',
    findCatalogJob: async () => null,
    now: () => NOW,
    readPage: (start: string, options: any) => readPublicPage(start, { ...options, resolve: async () => PUBLIC, requestImpl: fake.impl }),
    ...extra,
  } as any);
  return { response, seen: fake.seen, requests: fake.requests };
}

const rejectedWith = (reason: string) => ({ status: 200, body: { ok: true, status: 'rejected', reason } });

beforeEach(() => {
  store = {};
  generatedOrderNumber = 0;
  pasteLinkSwitch = 'on';
  vi.clearAllMocks();
  postingClosedForSale.mockResolvedValue(false);
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
});

describe('previewExternalPosting: the address and the protection', () => {
  it.each([
    'https://127.0.0.1/job', 'https://localhost/job', 'https://10.0.0.5/job', 'https://192.168.1.4/job',
    'https://169.254.169.254/latest/meta-data', 'https://[::1]/job', 'https://intranet/job',
  ])('refuses the internal address %s without reading anything', async (url) => {
    const { response, seen } = await runPreview(url, { [url]: { body: jobLd() } });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: 'rejected' });
    expect(['not_public', 'invalid_link']).toContain((response.body as any).reason);
    expect(seen).toEqual([]);
  });

  it('refuses http, other schemes and a link that is too long', async () => {
    for (const scheme of ['ftp://jobs.example.ch/a', 'javascript:alert(1)', 'file:///etc/passwd']) {
      expect(['not_https', 'invalid_link']).toContain(((await runPreview(scheme)).response.body as any).reason);
    }
    expect((await runPreview('')).response).toEqual(rejectedWith('invalid_link'));
    expect((await runPreview(`https://jobs.example.ch/${'a'.repeat(600)}`)).response).toEqual(rejectedWith('too_long'));
  });

  it('refuses a public name that resolves to an internal address', async () => {
    const { readPublicPage } = await import('../functions/src/assistedApplicationCandidateLinks.js');
    await expect(readPublicPage('https://jobs.example.ch/a', { resolve: async () => [{ address: '10.1.2.3', family: 4 }], requestImpl: fakeRequest({}).impl }))
      .rejects.toMatchObject({ code: 'link_page_not_public' });
  });

  it('refuses a redirect to an internal address, also when it is the third hop', async () => {
    const pages = {
      'https://jobs.example.ch/a': { status: 302, headers: { location: 'https://jobs.example.ch/b' } },
      'https://jobs.example.ch/b': { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data' } },
    };
    const { response, seen } = await runPreview('https://jobs.example.ch/a', pages);
    expect(response).toEqual(rejectedWith('not_public'));
    expect(seen).toEqual(['https://jobs.example.ch/a', 'https://jobs.example.ch/b']);
  });

  it('follows at most three redirects', async () => {
    const hop = (to: string) => ({ status: 301, headers: { location: to } });
    const pages = {
      'https://jobs.example.ch/1': hop('https://jobs.example.ch/2'),
      'https://jobs.example.ch/2': hop('https://jobs.example.ch/3'),
      'https://jobs.example.ch/3': hop('https://jobs.example.ch/4'),
      'https://jobs.example.ch/4': hop('https://jobs.example.ch/5'),
      'https://jobs.example.ch/5': { body: jobLd() },
    };
    expect((await runPreview('https://jobs.example.ch/1', pages)).response).toEqual(rejectedWith('unreadable'));
    const three = { ...pages, 'https://jobs.example.ch/4': { body: jobLd() } };
    expect((await runPreview('https://jobs.example.ch/1', three)).response).toMatchObject({ body: { status: 'accepted' } });
  });

  it('reads one posting from its JSON-LD and keeps it for the checkout', async () => {
    const { response } = await runPreview('https://jobs.example.ch/addetto?utm_source=newsletter', {
      'https://jobs.example.ch/addetto': { body: jobLd() },
    });
    expect(response.status).toBe(200);
    const posting = (response.body as any).posting;
    expect(posting).toMatchObject({ source: 'external', title: 'Addetto logistica', company: 'Esempio Logistica SA', location: expect.stringContaining('Mendrisio'), jobUrl: 'https://jobs.example.ch/addetto' });
    expect(posting.jobId).toMatch(/^ext-[a-f0-9]{24}$/);
    const kept = Object.values(store['assisted_application_fit_checks/user-42/external_postings'] || {});
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ userId: 'user-42', jobId: posting.jobId, jobTitle: 'Addetto logistica', companyName: 'Esempio Logistica SA' });
  });
});

describe('previewExternalPosting: what is refused before paying', () => {
  it.each([
    ['a page about a profession', { body: { ok: true, text: '{"kind":"other"}' } }, 'not_a_posting'],
    ['no model response', undefined, 'unreadable'],
    ['an unrecognized model classification', { body: { ok: true, text: '{"kind":"unknown"}' } }, 'not_a_posting'],
  ])('handles %s', async (_scenario, modelResponse, reason) => {
    const url = 'https://jobs.example.ch/professions/software-architect.html';
    const page = '<h1>Software architect</h1><p>' + 'Software architects design systems and help teams make technical decisions. '.repeat(8) + '</p>';
    const generate = vi.fn(async () => modelResponse);
    const { response } = await runPreview(url, { [url]: { body: page } }, { generate });
    expect(generate).toHaveBeenCalledOnce();
    expect(response).toEqual(rejectedWith(reason));
  });

  it('refuses a page that lists several postings', async () => {
    const list = `<script type="application/ld+json">${JSON.stringify([
      { '@type': 'JobPosting', title: 'A', hiringOrganization: { name: 'X SA' } },
      { '@type': 'JobPosting', title: 'B', hiringOrganization: { name: 'X SA' } },
    ])}</script>`;
    expect((await runPreview('https://jobs.example.ch/', { 'https://jobs.example.ch/': { body: list } })).response).toEqual(rejectedWith('list_page'));
    const itemList = `<script type="application/ld+json">${JSON.stringify({ '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', position: 1, url: 'https://jobs.example.ch/a' }] })}</script>`;
    expect((await runPreview('https://jobs.example.ch/', { 'https://jobs.example.ch/': { body: itemList } })).response).toEqual(rejectedWith('list_page'));
  });

  it('refuses a closed posting: gone, past closing date, or saying so', async () => {
    expect((await runPreview('https://jobs.example.ch/a', { 'https://jobs.example.ch/a': { status: 404 } })).response).toEqual(rejectedWith('closed'));
    expect((await runPreview('https://jobs.example.ch/a', { 'https://jobs.example.ch/a': { status: 410 } })).response).toEqual(rejectedWith('closed'));
    expect((await runPreview('https://jobs.example.ch/a', { 'https://jobs.example.ch/a': { body: jobLd({ validThrough: '2026-12-01T00:00:00Z' }) } })).response).toEqual(rejectedWith('closed'));
    const said = jobLd().replace('Candidati subito', 'Questa posizione non è più disponibile. Candidati subito');
    expect((await runPreview('https://jobs.example.ch/a', { 'https://jobs.example.ch/a': { body: said } })).response).toEqual(rejectedWith('closed'));
  });

  it('refuses a posting outside Switzerland, and one whose country cannot be told on a foreign domain', async () => {
    const abroad = jobLd({ jobLocation: { '@type': 'Place', address: { addressLocality: 'Como', addressCountry: 'IT' } } });
    expect((await runPreview('https://jobs.example.ch/a', { 'https://jobs.example.ch/a': { body: abroad } })).response).toEqual(rejectedWith('not_switzerland'));
    const unknown = jobLd({ jobLocation: undefined });
    expect((await runPreview('https://jobs.example.com/a', { 'https://jobs.example.com/a': { body: unknown } })).response).toEqual(rejectedWith('country_unknown'));
    expect((await runPreview('https://jobs.example.ch/a', { 'https://jobs.example.ch/a': { body: unknown } })).response).toMatchObject({ body: { status: 'accepted' } });
  });

  it('asks for the employer link on portals that need a login', async () => {
    for (const url of ['https://www.linkedin.com/jobs/view/123', 'https://ch.indeed.com/viewjob?jk=abc', 'https://www.glassdoor.com/job/x']) {
      const { response, seen } = await runPreview(url);
      expect(response).toEqual(rejectedWith('login_required'));
      expect(seen).toEqual([]);
    }
    expect((await runPreview('https://jobs.example.ch/a', { 'https://jobs.example.ch/a': { status: 401 } })).response).toEqual(rejectedWith('login_required'));
  });

  it.each([
    [403, '', 200, 'accepted'],
    [403, '', 403, 'blocked'],
    [403, '', 429, 'blocked'],
    [429, '<title>Just a moment...</title>', 200, 'accepted'],
    [429, 'window._cf_chl_opt = {"example":true}', 200, 'accepted'],
    [429, 'Too many requests', 200, 'unreadable'],
    [200, jobLd(), 403, 'accepted'],
  ])('previews the response sequence %#', async (status, body, retryStatus, outcome) => {
    const url = 'https://jobs.example.ch/a';
    const { response, seen, requests } = await runPreview(url, {
      [url]: [{ status, body }, { status: retryStatus, body: jobLd() }],
    });
    expect(response.body).toMatchObject(outcome === 'accepted' ? { status: outcome } : { reason: outcome });
    expect(requests[0].headers['User-Agent']).toBe('FrontaliereTicino-AssistedApplication/1.0');
    if (status === 200 || outcome === 'unreadable') {
      expect(seen).toEqual([url]);
    } else {
      expect(seen).toEqual([url, url]);
      expect(requests[1].headers).toMatchObject({
        'User-Agent': expect.stringContaining('Chrome/'),
        Accept: expect.stringContaining('application/xhtml+xml'),
        'Accept-Language': expect.any(String),
      });
      expect(requests[1].signal).toBe(requests[0].signal);
    }
  });

  it('enforces byte and redirect limits during the browser retry', async () => {
    const { readPublicPage } = await import('../functions/src/assistedApplicationCandidateLinks.js');
    const url = 'https://jobs.example.ch/a';
    const options = { resolve: async () => PUBLIC, retryBlocked: true, maxBytes: 4, maxRedirects: 0 };
    const large = fakeRequest({ [url]: [{ status: 403 }, { body: '12345' }] });
    await expect(readPublicPage(url, { ...options, requestImpl: large.impl })).rejects.toMatchObject({ code: 'link_page_too_large' });
    const redirected = fakeRequest({ [url]: [{ status: 403 }, { status: 302, headers: { location: '/b' } }] });
    await expect(readPublicPage(url, { ...options, requestImpl: redirected.impl })).rejects.toMatchObject({ code: 'link_page_redirects' });
    expect(redirected.seen).toEqual([url, url]);
  });

  it('aborts the browser retry with the original deadline', async () => {
    const { readPublicPage } = await import('../functions/src/assistedApplicationCandidateLinks.js');
    const url = 'https://jobs.example.ch/a';
    const deadline = new AbortController();
    const first = fakeRequest({ [url]: { status: 403 } });
    const requestImpl = vi.fn<typeof first.impl>((address, options, onResponse) => {
      if (first.seen.length === 0) return first.impl(address, options, onResponse);
      const req: any = new EventEmitter();
      req.end = () => {
        options.signal.addEventListener('abort', () => req.emit('error', options.signal.reason), { once: true });
        deadline.abort(new DOMException('Deadline', 'TimeoutError'));
      };
      return req;
    });
    await expect(readPublicPage(url, { resolve: async () => PUBLIC, retryBlocked: true, requestImpl, signal: deadline.signal }))
      .rejects.toMatchObject({ name: 'TimeoutError' });
    expect(requestImpl).toHaveBeenCalledTimes(2);
    expect(requestImpl.mock.calls[1][1].signal).toBe(deadline.signal);
  });

  it.each([
    ['{"kind":"profession"}', 'not_a_posting'],
    ['{"kind":', 'unreadable'],
    ['', 'unreadable'],
    ['{}', 'unreadable'],
  ])('classifies a model answer %j as %s', async (text, reason) => {
    const url = 'https://jobs.example.ch/professioni/restauratore/';
    const normalizedUrl = url.slice(0, -1);
    const page = `<h1>Il mestiere del restauratore</h1><p>${'Un restauratore studia i materiali e conserva le opere. '.repeat(8)}</p>`;
    const generate = vi.fn(async () => ({ status: 200, body: { ok: true, text } }));
    const { response } = await runPreview(url, { [normalizedUrl]: { body: page } }, { generate });
    expect(generate).toHaveBeenCalledOnce();
    expect(response).toEqual(rejectedWith(reason));
  });

  it('reads a page without structured data through the model, which may only copy what the page says', async () => {
    const page = `<html><body><h1>Magazziniere</h1><p>Esempio Logistica SA cerca un magazziniere a Mendrisio. ${'Compiti del ruolo. '.repeat(25)}</p></body></html>`;
    const generate = vi.fn(async () => ({ status: 200, body: { ok: true, text: JSON.stringify({ kind: 'posting', title: 'Magazziniere', company: 'Esempio Logistica SA', location: 'Mendrisio', country: 'CH', closed: false }) } }));
    const { response } = await runPreview('https://jobs.example.ch/m', { 'https://jobs.example.ch/m': { body: page } }, { generate });
    expect(response).toMatchObject({ status: 200, body: { status: 'accepted', posting: { title: 'Magazziniere', company: 'Esempio Logistica SA' } } });
    const invented = vi.fn(async () => ({ status: 200, body: { ok: true, text: JSON.stringify({ kind: 'posting', title: 'Direttore generale', company: 'Altra Azienda SA', location: 'Zurigo', country: 'CH', closed: false }) } }));
    const second = await runPreview('https://jobs.example.ch/m', { 'https://jobs.example.ch/m': { body: page } }, { generate: invented });
    expect(second.response.body).not.toMatchObject({ posting: { title: 'Direttore generale' } });
  });
});

describe('previewExternalPosting: already applied and already in the catalogue', () => {
  const postingUrl = 'https://jobs.example.ch/addetto';
  const pages = { [postingUrl]: { body: jobLd() } };

  it('refuses a posting the user already applied to through us, also with another tracking suffix', async () => {
    store.assisted_applications = {
      'order-old': { userId: 'user-42', jobUrl: postingUrl, jobId: 'ext-000000000000000000000000', paymentStatus: 'paid', status: 'paid', companyName: 'Esempio Logistica SA' },
    };
    const { response } = await runPreview(`${postingUrl}?utm_campaign=x`, pages);
    expect(response).toEqual(rejectedWith('already_applied'));
  });

  it('does not count another user\'s order', async () => {
    store.assisted_applications = { 'order-old': { userId: 'user-43', jobUrl: postingUrl, paymentStatus: 'paid', status: 'paid' } };
    expect((await runPreview(postingUrl, pages)).response).toMatchObject({ body: { status: 'accepted' } });
  });

  it('uses the catalogue copy when the posting is ours, without reading the web', async () => {
    const findCatalogJob = vi.fn(async () => ({ id: 'job-77', url: 'https://frontaliereticino.ch/lavoro/addetto-77/', title: 'Addetto logistica', company: 'Esempio Logistica SA', location: 'Mendrisio', active: true }));
    const { response, seen } = await runPreview('https://frontaliereticino.ch/lavoro/addetto-77/', {}, { findCatalogJob });
    expect(response).toMatchObject({ status: 200, body: { status: 'accepted', posting: { source: 'catalog', jobId: 'job-77', title: 'Addetto logistica' } } });
    expect(seen).toEqual([]);
    expect(store['assisted_application_fit_checks/user-42/external_postings']).toBeUndefined();
  });

  it('refuses a catalogue posting that is closed or already applied to by the user', async () => {
    const closed = vi.fn(async () => ({ id: 'job-77', url: 'https://frontaliereticino.ch/lavoro/x/', title: 'T', company: 'C', location: '', active: false }));
    expect((await runPreview('https://frontaliereticino.ch/lavoro/x/', {}, { findCatalogJob: closed })).response).toEqual(rejectedWith('closed'));
    store.assisted_applications = { 'order-old': { userId: 'user-42', jobId: 'job-77', jobUrl: 'https://frontaliereticino.ch/lavoro/x/', paymentStatus: 'paid', status: 'paid' } };
    const open = vi.fn(async () => ({ id: 'job-77', url: 'https://frontaliereticino.ch/lavoro/x/', title: 'T', company: 'C', location: '', active: true }));
    expect((await runPreview('https://frontaliereticino.ch/lavoro/x/', {}, { findCatalogJob: open })).response).toEqual(rejectedWith('already_applied'));
  });

  it('does not read a page of our own site that the catalogue does not know', async () => {
    const { response, seen } = await runPreview('https://frontaliereticino.ch/lavoro/sconosciuto/', {});
    expect(response).toEqual(rejectedWith('unreadable'));
    expect(seen).toEqual([]);
  });
});

describe('previewExternalPosting: who may ask, and how often', () => {
  it('is closed with the switch off, and for anonymous or unknown callers', async () => {
    const url = 'https://jobs.example.ch/a';
    const pages = { [url]: { body: jobLd() } };
    pasteLinkSwitch = 'off';
    expect((await runPreview(url, pages)).response).toEqual({ status: 404, body: { ok: false, error: 'paste_link_unavailable' } });
    pasteLinkSwitch = 'on';
    expect((await runPreview(url, pages, {}, 'anon-token')).response).toMatchObject({ status: 403, body: { error: 'sign_in_required' } });
    const { handlePreviewExternalPosting } = await import('../functions/src/assistedApplicationExternalPreview.js');
    expect(await handlePreviewExternalPosting({ method: 'GET', body: {}, get: () => '' } as any, { readFlag: async () => true } as any)).toMatchObject({ status: 405 });
    expect(await handlePreviewExternalPosting(previewRequest(url, 'good-token', { 'user-agent': 'Googlebot/2.1' }) as any, { readFlag: async () => true } as any)).toMatchObject({ status: 403 });
  });

  it('answers 429 after 10 previews in an hour and after 30 in a day, and counts a refused link too', async () => {
    const url = 'https://jobs.example.ch/a';
    for (let i = 0; i < 10; i += 1) expect((await runPreview('https://jobs.example.ch/x', { [url]: { status: 404 } })).response.status).toBe(200);
    const eleventh = await runPreview(url, { [url]: { body: jobLd() } });
    expect(eleventh.response).toMatchObject({ status: 429, body: { error: 'too_many_requests' } });
    expect(eleventh.seen).toEqual([]);

    const { takeExternalPreview } = await import('../functions/src/assistedApplicationExternalPosting.js');
    const db = makeDb();
    const results: boolean[] = [];
    for (let i = 0; i < 31; i += 1) results.push((await takeExternalPreview({ db, userId: 'user-9', nowMs: NOW + i * 61 * 60 * 1000 / 4 })).ok);
    // 10 an hour: a preview every 15 minutes is 4 an hour, so the day cap (30) is the one that stops the 31st.
    expect(results.slice(0, 30).every(Boolean)).toBe(true);
    expect(results[30]).toBe(false);
    expect((await takeExternalPreview({ db, userId: 'user-9', nowMs: NOW + 25 * 60 * 60 * 1000 })).ok).toBe(true);
  });
});

describe('checkout of an external posting', () => {
  const extId = 'ext-0123456789abcdef01234567';
  function seedPosting(overrides: Record<string, unknown> = {}, userId = 'user-42') {
    store[`assisted_application_fit_checks/${userId}/external_postings`] = {
      [extId]: {
        userId, jobId: extId, jobUrl: 'https://jobs.example.ch/addetto', jobTitle: 'Addetto logistica', companyName: 'Esempio Logistica SA',
        location: 'Mendrisio', expiresAtMs: Date.now() + 3600_000, ...overrides,
      },
    };
  }
  const checkoutRequest = (body: Record<string, unknown> = {}, token = 'good-token') => ({
    method: 'POST',
    body: {
      jobId: extId, successUrl: 'https://frontaliereticino.ch/candidati-con-un-link/', cancelUrl: 'https://frontaliereticino.ch/candidati-con-un-link/',
      requestKey: 'ext-request-key-1', ...body,
    },
    get: (name: string) => (name.toLowerCase() === 'authorization' ? `Bearer ${token}` : ''),
  });

  it('takes title, employer, address and price from the server, never from the browser', async () => {
    seedPosting();
    const { handleCreateAssistedApplicationCheckout } = await import('../functions/src/assistedApplicationCheckout.js');
    const result = await handleCreateAssistedApplicationCheckout(checkoutRequest({
      jobTitle: 'Direttore generale', companyName: 'Altra SA', companyId: 'altra', jobUrl: 'https://evil.example.com/x',
      amount: 1, expectedAmountCents: 1, priceVariant: 'cheap', unit_amount: 1, jobSource: 'catalog',
    }) as any);
    expect(result).toMatchObject({ status: 200, body: { ok: true } });
    const order = Object.values(store.assisted_applications)[0];
    expect(order).toMatchObject({
      jobId: extId, jobUrl: 'https://jobs.example.ch/addetto', jobTitle: 'Addetto logistica', companyName: 'Esempio Logistica SA',
      jobSource: 'external_link', expectedAmountCents: 299, userId: 'user-42',
    });
    expect(JSON.stringify(stripeCheckoutSessionsCreate.mock.calls)).not.toContain('evil.example.com');
    const created = JSON.stringify(stripeCheckoutSessionsCreate.mock.calls[0]);
    expect(created).toContain('299');
    expect(created).not.toMatch(/"unit_amount":1[,}]/);
  });

  it('needs the record kept by the preview: missing, expired, someone else\'s', async () => {
    const { handleCreateAssistedApplicationCheckout } = await import('../functions/src/assistedApplicationCheckout.js');
    expect(await handleCreateAssistedApplicationCheckout(checkoutRequest() as any)).toEqual({ status: 409, body: { ok: false, error: 'external_posting_expired' } });
    seedPosting({ expiresAtMs: Date.now() - 1 });
    expect(await handleCreateAssistedApplicationCheckout(checkoutRequest() as any)).toMatchObject({ status: 409, body: { error: 'external_posting_expired' } });
    store = {};
    seedPosting({}, 'user-43');
    expect(await handleCreateAssistedApplicationCheckout(checkoutRequest() as any)).toMatchObject({ status: 409, body: { error: 'external_posting_expired' } });
    expect(store.assisted_applications).toBeUndefined();
    expect(stripeCheckoutSessionsCreate).not.toHaveBeenCalled();
  });

  it('does not sell a posting closed since the preview, read at the address the server kept', async () => {
    seedPosting();
    postingClosedForSale.mockResolvedValue(true);
    const { handleCreateAssistedApplicationCheckout } = await import('../functions/src/assistedApplicationCheckout.js');
    expect(await handleCreateAssistedApplicationCheckout(checkoutRequest({ jobUrl: 'https://evil.example.com/x' }) as any))
      .toEqual({ status: 409, body: { ok: false, error: 'job_unavailable' } });
    expect(postingClosedForSale).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ jobId: extId, jobUrl: 'https://jobs.example.ch/addetto' }), { entry: 'pasted_link' },
    );
    expect(store.assisted_applications).toBeUndefined();
    expect(stripeCheckoutSessionsCreate).not.toHaveBeenCalled();
  });

  it('is closed with the switch off', async () => {
    seedPosting();
    pasteLinkSwitch = 'off';
    const { handleCreateAssistedApplicationCheckout } = await import('../functions/src/assistedApplicationCheckout.js');
    expect(await handleCreateAssistedApplicationCheckout(checkoutRequest() as any)).toEqual({ status: 404, body: { ok: false, error: 'paste_link_unavailable' } });
  });

  it('does not offer «pay later» for this product', async () => {
    const { handleCreateAssistedApplicationCardSetup } = await import('../functions/src/assistedApplicationCardSetup.js');
    expect(typeof handleCreateAssistedApplicationCardSetup).toBe('function');
    const source = (await import('node:fs')).readFileSync(new URL('../functions/src/assistedApplicationCardSetup.js', import.meta.url), 'utf8');
    expect(source).toMatch(/jobSource === 'external_link'[\s\S]{0,80}unavailable/);
  });
});

describe('an external posting after payment', () => {
  it('is never «gone» from our dataset, and has no catalogue detail to read', async () => {
    const { isExternalPostingId } = await import('../functions/src/lib/externalPostingId.js');
    expect(isExternalPostingId('ext-0123456789abcdef01234567')).toBe(true);
    for (const bad of ['ext-123', 'job-42', 'ext-0123456789ABCDEF01234567', 'xext-0123456789abcdef01234567', '']) expect(isExternalPostingId(bad)).toBe(false);
    const { checkPostingLiveness } = await import('../functions/src/assistedApplicationLiveness.js');
    // The dataset index lists other postings only: for a catalogue id that means «gone», for an external one it says nothing.
    const fetchImpl = vi.fn(async (url: string) => {
      if (String(url).includes('jobs-active-ids')) return { ok: true, status: 200, json: async () => ['job-1'], text: async () => JSON.stringify(['job-1']), headers: { get: () => '' } };
      throw new Error('offline');
    });
    const external = await checkPostingLiveness({ order: { jobId: 'ext-0123456789abcdef01234567', jobUrl: 'https://jobs.example.ch/addetto' }, posting: null, fetchImpl: fetchImpl as any, resolve: async () => PUBLIC } as any);
    expect(external.datasetGone).toBe(false);
    expect(external.closed).toBe(false);
  });

  it('counts against the employer and portal limits like any order', async () => {
    const { limitKeys } = await import('../functions/src/assistedApplicationSendLimits.js');
    const keys = limitKeys(
      { jobId: 'ext-0123456789abcdef01234567', companyName: 'Esempio Logistica SA', companyId: 'Esempio Logistica SA', jobSource: 'external_link' },
      { channel: { type: 'employer_site', host: 'jobs.example.ch' } },
    );
    expect(keys.employer).toMatch(/^e_.+/);
    expect(keys.portal).toBe('p_h_jobs.example.ch');
    expect(limitKeys({ companyName: 'Esempio Logistica SA' }, { channel: { type: 'workday' } }).portal).toBe('p_f_workday');
  });
});

describe('the catalogue slug shard', () => {
  it('uses the same shard as the site', async () => {
    const { jobSlugShardKeyOf } = await import('../functions/src/assistedApplicationExternalPreview.js');
    const site = await import('../services/jobSlugShards');
    const slugs = ['addetto-logistica-mendrisio', 'infermiere-lugano-12345', 'a', 'cuoco-ristorante-lago'];
    const fn = (site as any).jobSlugShardKey || (site as any).slugShardKey || Object.values(site).find((value) => typeof value === 'function');
    expect(typeof fn).toBe('function');
    for (const slug of slugs) expect(jobSlugShardKeyOf(slug)).toBe(fn(slug));
  });
});

describe('previewExternalPosting: a Workday posting, read from Workday\'s JSON', () => {
  const postingUrl = 'https://acme-retail.wd3.myworkdayjobs.com/en-US/Careers/job/Zurich/Synthetic-Analyst_JR100200';
  const apiUrl = 'https://acme-retail.wd3.myworkdayjobs.com/wday/cxs/acme-retail/Careers/job/Zurich/Synthetic-Analyst_JR100200';
  const shell = '<html><body><div id="root"></div></body></html>';
  const workdayFetch = (answer: { status?: number; body?: unknown }, seen: string[] = []) => vi.fn(async (url: string) => {
    seen.push(url);
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200, headers: { 'content-type': 'application/json' } });
  });
  const info = (extra: Record<string, unknown> = {}) => ({
    jobPostingInfo: {
      title: 'Synthetic Analyst', location: 'Zurich', country: { descriptor: 'Switzerland', alpha2Code: 'CH' },
      jobDescription: '<p>Synthetic role.</p>', canApply: true, posted: true, ...extra,
    },
    hiringOrganization: { name: 'Acme Retail Schweiz AG' },
  });
  const run = (fetchImpl: any, url = postingUrl) => runPreview(url, { [url]: { body: shell } }, { fetchImpl, resolve: async () => PUBLIC });

  it('accepts an open posting with its title, employer, place and country', async () => {
    const seen: string[] = [];
    const { response } = await run(workdayFetch({ body: info() }, seen));
    expect(seen).toEqual([apiUrl]);
    expect((response.body as any).posting).toMatchObject({
      source: 'external', title: 'Synthetic Analyst', company: 'Acme Retail Schweiz AG', location: 'Zurich', jobUrl: postingUrl, state: 'open',
    });
    const kept = Object.values(store['assisted_application_fit_checks/user-42/external_postings'] || {});
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ jobTitle: 'Synthetic Analyst', companyName: 'Acme Retail Schweiz AG', readBy: 'workday' });
  });

  it('names the employer after the tenant when Workday gives none, and the host is not needed for the country', async () => {
    const body = { jobPostingInfo: info().jobPostingInfo };
    const { response } = await run(workdayFetch({ body }));
    expect((response.body as any).posting).toMatchObject({ company: 'Acme Retail', state: 'open' });
  });

  it('reads the country from a place that names it when Workday has no country field', async () => {
    const body = info({ country: undefined, location: 'Zurich, Switzerland' });
    expect((await run(workdayFetch({ body }))).response).toMatchObject({ body: { status: 'accepted' } });
  });

  it('refuses a posting that Workday no longer has, or that takes no applications', async () => {
    expect((await run(workdayFetch({ status: 404, body: { message: 'not found: Job_Posting_Anchor_ID' } }))).response).toEqual(rejectedWith('closed'));
    expect((await run(workdayFetch({ body: info({ canApply: false }) }))).response).toEqual(rejectedWith('closed'));
    expect((await run(workdayFetch({ body: info({ posted: false }) }))).response).toEqual(rejectedWith('closed'));
  });

  it('refuses a posting outside Switzerland, and one whose country is not told', async () => {
    const abroad = info({ country: { descriptor: 'Italy', alpha2Code: 'IT' }, location: 'Milano' });
    expect((await run(workdayFetch({ body: abroad }))).response).toEqual(rejectedWith('not_switzerland'));
    const unknown = info({ country: undefined, location: 'Zurich' });
    expect((await run(workdayFetch({ body: unknown }))).response).toEqual(rejectedWith('country_unknown'));
  });

  it('takes a posting listing another place in Switzerland as Swiss, and shows that place', async () => {
    const abroadFirst = info({ country: { descriptor: 'France', alpha2Code: 'FR' }, location: 'Argenteuil', additionalLocations: ['Lyon, France', 'Kemptthal, Switzerland'] });
    const { response } = await run(workdayFetch({ body: abroadFirst }));
    expect((response.body as any).posting).toMatchObject({ source: 'external', location: 'Kemptthal, Switzerland' });
    const noneSwiss = info({ country: { descriptor: 'France', alpha2Code: 'FR' }, location: 'Argenteuil', additionalLocations: ['Lyon, France'] });
    expect((await run(workdayFetch({ body: noneSwiss }))).response).toEqual(rejectedWith('not_switzerland'));
    const swissFirst = info({ additionalLocations: ['Lyon, France'] });
    expect(((await run(workdayFetch({ body: swissFirst }))).response.body as any).posting).toMatchObject({ location: 'Zurich' });
  });

  it('refuses a posting the user already applied to through us', async () => {
    store.assisted_applications = { 'order-old': { userId: 'user-42', jobUrl: postingUrl, paymentStatus: 'paid', status: 'paid', companyName: 'Acme Retail Schweiz AG' } };
    expect((await run(workdayFetch({ body: info() }))).response).toEqual(rejectedWith('already_applied'));
  });

  it('keeps the protection against internal addresses: nothing is fetched when the host resolves to one', async () => {
    const fetchImpl = workdayFetch({ body: info() });
    const { runPreview: _unused, ...rest } = { runPreview };
    void rest;
    const { handlePreviewExternalPosting } = await import('../functions/src/assistedApplicationExternalPreview.js');
    const { readPublicPage } = await import('../functions/src/assistedApplicationCandidateLinks.js');
    const response = await handlePreviewExternalPosting(previewRequest(postingUrl) as any, {
      db: () => makeDb(), readFlag: async () => true, findCatalogJob: async () => null, now: () => NOW,
      fetchImpl, resolve: async () => [{ address: '10.1.2.3', family: 4 }],
      readPage: (start: string, options: any) => readPublicPage(start, { ...options, resolve: async () => [{ address: '10.1.2.3', family: 4 }], requestImpl: fakeRequest({}).impl }),
    } as any);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(response.body).toMatchObject({ status: 'rejected' });
  });

  it('falls back to the page when Workday\'s JSON says nothing', async () => {
    const { response } = await run(workdayFetch({ status: 500, body: {} }));
    expect(response).toEqual(rejectedWith('unreadable'));
  });
});

describe('previewExternalPosting: the text of the page', () => {
  it('reads numeric character references, Windows-1252 included (ostjob.ch «80 &#150; 100%»)', async () => {
    const page = jobLd({ title: 'Mitarbeiter Lager 80 &#150; 100%', hiringOrganization: { name: 'M&#252;ller &#x26; Co. &#8211; Lager' } });
    const { response } = await runPreview('https://jobs.example.ch/a', { 'https://jobs.example.ch/a': { body: page } });
    expect((response.body as any).posting).toMatchObject({ title: 'Mitarbeiter Lager 80 – 100%', company: 'Müller & Co. – Lager' });
  });

  it('says a place once when locality and region are the same name', async () => {
    const same = jobLd({ jobLocation: { '@type': 'Place', address: { addressLocality: 'Stans', addressRegion: 'Stans', addressCountry: 'CH' } } });
    expect((await runPreview('https://jobs.example.ch/a', { 'https://jobs.example.ch/a': { body: same } })).response.body).toMatchObject({ posting: { location: 'Stans' } });
    const differs = jobLd({ jobLocation: { '@type': 'Place', address: { addressLocality: 'Stans', addressRegion: 'Nidwalden', addressCountry: 'CH' } } });
    expect((await runPreview('https://jobs.example.ch/b', { 'https://jobs.example.ch/b': { body: differs } })).response.body).toMatchObject({ posting: { location: 'Stans, Nidwalden' } });
  });

  const withSiteName = (html: string, content: string, attribute = 'property') => html.replace('<head>', `<head><meta ${attribute}="og:site_name" content="${content}">`);
  const unnamed = (extra: Record<string, unknown> = {}) => jobLd({ hiringOrganization: { '@type': 'Organization', name: '' }, ...extra });

  it('names an employer the posting leaves out after the site\'s og:site_name, then after its host', async () => {
    const pages = {
      'https://jobs.example-group.ch/a': { body: withSiteName(unnamed(), 'Example Group AG') },
      'https://jobs.example-group.ch/b': { body: withSiteName(unnamed({ title: 'Magazziniere' }), 'Example Group AG', 'name') },
      'https://jobs.example-group.ch/c': { body: unnamed() },
    };
    const first = await runPreview('https://jobs.example-group.ch/a', pages);
    const second = await runPreview('https://jobs.example-group.ch/b', pages);
    // Two postings of one site give one name, so what counts applications by employer keeps counting per site.
    expect((first.response.body as any).posting.company).toBe('Example Group AG');
    expect((second.response.body as any).posting.company).toBe('Example Group AG');
    expect((await runPreview('https://jobs.example-group.ch/c', pages)).response.body).toMatchObject({ posting: { company: 'jobs.example-group.ch' } });
  });

  it('keeps the employer the posting names over the site name, and drops a site name that is empty, an address or a host', async () => {
    const named = await runPreview('https://jobs.example.ch/a', { 'https://jobs.example.ch/a': { body: withSiteName(jobLd(), 'Example Group AG') } });
    expect((named.response.body as any).posting.company).toBe('Esempio Logistica SA');
    for (const content of ['', '   ', 'https://jobs.example.ch/', 'jobs.example.ch', 'www.example.ch/jobs']) {
      const { response } = await runPreview('https://jobs.example.ch/a', { 'https://jobs.example.ch/a': { body: withSiteName(unnamed(), content) } });
      expect((response.body as any).posting.company).toBe('jobs.example.ch');
    }
  });

  it('names the employer after the site also when the model read the page', async () => {
    const page = `<html><head><meta property="og:site_name" content="Example Group AG"></head><body><h1>Magazziniere</h1><p>Cerchiamo un magazziniere a Mendrisio. ${'Compiti del ruolo. '.repeat(25)}</p></body></html>`;
    const generate = vi.fn(async () => ({ status: 200, body: { ok: true, text: JSON.stringify({ kind: 'posting', title: 'Magazziniere', company: '', location: 'Mendrisio', country: 'CH', closed: false }) } }));
    const { response } = await runPreview('https://jobs.example.ch/m', { 'https://jobs.example.ch/m': { body: page } }, { generate });
    expect((response.body as any).posting).toMatchObject({ title: 'Magazziniere', company: 'Example Group AG' });
  });

  it('takes a posting open in several places as Swiss when one of them is, and shows the Swiss place', async () => {
    const place = (locality: string, addressCountry: string) => ({ '@type': 'Place', address: { addressLocality: locality, addressCountry } });
    const mixed = jobLd({ jobLocation: [place('Argenteuil', 'FR'), place('Kemptthal', 'CH'), place('Vernier', 'CH')] });
    const { response } = await runPreview('https://jobs.example.com/a', { 'https://jobs.example.com/a': { body: mixed } });
    expect((response.body as any).posting).toMatchObject({ location: 'Kemptthal' });
    const none = jobLd({ jobLocation: [place('Argenteuil', 'FR'), place('Lyon', 'FR')] });
    expect((await runPreview('https://jobs.example.ch/b', { 'https://jobs.example.ch/b': { body: none } })).response).toEqual(rejectedWith('not_switzerland'));
    const { postingFieldsFromJsonLd } = await import('../functions/src/assistedApplicationExternalPosting.js');
    expect(postingFieldsFromJsonLd({ title: 'X', jobLocation: [place('Argenteuil', 'FR'), place('Lyon', 'DE')] })).toMatchObject({ country: 'FR', location: 'Argenteuil' });
    expect(postingFieldsFromJsonLd({ title: 'X', jobLocation: [place('Kemptthal', 'CH'), place('Argenteuil', 'FR')] })).toMatchObject({ country: 'CH', location: 'Kemptthal' });
  });

  it('decodes references as a browser does, and never leaves a control character', async () => {
    const { cleanText, decodeNumericReferences } = await import('../functions/src/assistedApplicationExternalPosting.js');
    expect(decodeNumericReferences('&#146; &#x2019; &#8364; &#128; &#129; &#65;')).toBe('’ ’ € €   A');
    expect(cleanText('a&#0;b&#x7f;c&#99999999;d&#xD800;e')).toBe('a b c d e');
    expect(cleanText('Stans&#44; Stans')).toBe('Stans, Stans');
  });
});

describe('the address of a posting', () => {
  it('drops tracking and fragments, so the same posting has one identity', async () => {
    const { cleanPostingUrl, externalPostingId, externalPostingIdentity } = await import('../functions/src/assistedApplicationExternalPosting.js');
    const a = externalPostingId(externalPostingIdentity('https://Jobs.Example.ch/addetto?utm_source=a&id=7#apply'));
    const b = externalPostingId(externalPostingIdentity('https://jobs.example.ch/addetto?id=7&gclid=zzz'));
    expect(a).toBe(b);
    expect(cleanPostingUrl('https://jobs.example.ch/addetto?utm_medium=x#top')).toBe('https://jobs.example.ch/addetto');
    expect(externalPostingId(externalPostingIdentity('https://jobs.example.ch/altro'))).not.toBe(a);
  });
});
