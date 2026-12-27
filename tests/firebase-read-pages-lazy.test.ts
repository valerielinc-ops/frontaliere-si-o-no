import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeFirestoreFields, readPublicDocument } from '@/services/firestorePublicRead';
import { incrementPublicCounter } from '@/services/firestorePublicCounter';
import { trackJobView } from '@/services/jobViewsService';
import { trackPublisherJobView } from '@/services/publisherAnalyticsService';
import { runOnFirstEngagement } from '@/services/runOnFirstEngagement';

const firestore = vi.hoisted(() => ({
  getApp: vi.fn(async () => ({})),
  getFirestore: vi.fn(() => ({})),
  runTransaction: vi.fn(async () => {}),
}));
vi.mock('@/services/firebase', () => ({ getApp: firestore.getApp }));
vi.mock('firebase/firestore', () => ({
  getFirestore: firestore.getFirestore,
  runTransaction: firestore.runTransaction,
  doc: vi.fn(),
  increment: vi.fn(),
}));

const read = (file: string) => readFileSync(resolve(import.meta.dirname, '..', file), 'utf8');

/**
 * Live 2026-10-31, anonymous visitor, no interaction: vendor-fdb-firestore.js
 * (598 KB decoded) on home, job search and article; the GSI client on all three.
 */
describe('read-only pages do not load the Firestore client', () => {
  it.each([
    'components/community/PublisherApplyForm.tsx',
    'components/community/SignupPromptModal.tsx',
    'components/calculator/SalaryAlertCTA.tsx',
  ])('%s has no static value import: JobBoard reaches it statically', (file) => {
    expect(read(file)).not.toMatch(/^import \{[^}]*\} from 'firebase\/firestore';/m);
  });

  it('the exchange rate and the byline reads go over REST', () => {
    const rate = read('services/exchangeRateService.ts');
    const body = rate.slice(rate.indexOf('async function getFirestoreRate'), rate.indexOf('// ─── Live rate'));
    expect(body).toContain("readPublicDocument('config/exchange_rate')");
    expect(body).not.toContain("import('firebase/firestore')");
    // The shared rate is stored by the getExchangeRate function: the browser only reads.
    expect(rate).not.toMatch(/\b(setDoc|addDoc|updateDoc)\b/);
    const authors = read('services/authorProfileService.ts');
    expect(authors).toContain('readPublicDocument(`article_author_overrides/${articleId}`)');
    expect(authors).toContain('readPublicDocument(`author_profiles/${slug}`)');
  });

  it.each([
    'components/shared/SocialProofBadge.tsx',
    'services/jobViewsService.ts',
    'services/firestorePublicCounter.ts',
    'components/community/BlogArticles.tsx',
  ])('%s reaches Firestore over REST only', (file) => {
    expect(read(file)).not.toMatch(/firebase\/firestore|@\/services\/firebase'/);
  });

  it('the exchange history read goes over REST', () => {
    const rate = read('services/exchangeRateService.ts');
    const body = rate.slice(rate.indexOf('async function getHistoryFromFirestore'), rate.indexOf('async function fetchFrankfurter'));
    expect(body).toContain('readPublicDocument(`exchangeHistory/chf-eur-${period}`, (error) => {');
    // A failed read is still reported, as the SDK read was.
    expect(body).toContain("reportCaughtError(error, 'exchangeRate.firestoreHistoryRead'");
    expect(rate).not.toContain("import('firebase/firestore')");
  });

  it('the footer newsletter loads GSI only near the viewport', () => {
    const source = read('components/community/Newsletter.tsx');
    expect(source).toContain('new IntersectionObserver');
    expect(source).toMatch(/if \(!googleButtonNearViewport\) return;/);
  });

  it('counts the article view after engagement, not during hydration', () => {
    const articles = read('components/community/BlogArticles.tsx');
    expect(articles).toMatch(/runOnFirstEngagement\(\(\) => \{ void trackArticleView\(articleId\); \}\)/);
    expect(articles).toContain("incrementPublicCounter('article_views', articleId, { lastViewed: new Date() })");
  });

  it('an anonymous visitor without a stored profile skips the profile chunks', () => {
    const app = read('App.tsx');
    const guard = app.indexOf('if (!authUser?.uid && !loadStoredUserProfile(null)) return;');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(app.indexOf("import('@/components/pages/UserProfile')", guard));
  });
});

describe('decodeFirestoreFields', () => {
  it('maps the REST value types to the shapes the SDK readers expect', () => {
    expect(decodeFirestoreFields({
      rate: { doubleValue: 1.07 },
      count: { integerValue: '3' },
      flag: { booleanValue: true },
      name: { stringValue: 'x' },
      none: { nullValue: null },
      at: { timestampValue: '2026-10-31T09:24:06.358Z' },
      nested: { mapValue: { fields: { a: { stringValue: 'b' } } } },
      list: { arrayValue: { values: [{ integerValue: '1' }] } },
      empty: { arrayValue: {} },
    })).toEqual({
      rate: 1.07,
      count: 3,
      flag: true,
      name: 'x',
      none: null,
      at: Date.parse('2026-10-31T09:24:06.358Z'),
      nested: { a: 'b' },
      list: [1],
      empty: [],
    });
  });
});

describe('readPublicDocument', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('returns the decoded document and encodes every path segment', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ fields: { a: { stringValue: 'b' } } }) });
    vi.stubGlobal('fetch', fetchMock);
    await expect(readPublicDocument('author_profiles/a b')).resolves.toEqual({ a: 'b' });
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/documents\/author_profiles\/a%20b$/);
  });

  it.each([
    ['a missing document', () => Promise.resolve({ ok: false, status: 404 })],
    ['a denied read', () => Promise.resolve({ ok: false, status: 403 })],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('treats %s as no value', async (_label, respond) => {
    vi.stubGlobal('fetch', vi.fn(respond));
    await expect(readPublicDocument('config/exchange_rate')).resolves.toBeNull();
  });

  it.each([
    ['a denied read', () => Promise.resolve({ ok: false, status: 403 })],
    ['an exhausted quota', () => Promise.resolve({ ok: false, status: 429 })],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('tells the caller that asks about %s', async (_label, respond) => {
    vi.stubGlobal('fetch', vi.fn(respond));
    const onFailure = vi.fn();
    await expect(readPublicDocument('exchangeHistory/chf-eur-1m', onFailure)).resolves.toBeNull();
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls[0][0]).toBeInstanceOf(Error);
  });

  it('does not report a missing document as a failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    const onFailure = vi.fn();
    await expect(readPublicDocument('exchangeHistory/chf-eur-1m', onFailure)).resolves.toBeNull();
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('reads on a browser without AbortSignal.timeout', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      throw new TypeError('AbortSignal.timeout is not a function');
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ fields: { total: { integerValue: '7' } } }) }));
    await expect(readPublicDocument('counters/simulations')).resolves.toEqual({ total: 7 });
  });

  it('gives up on a read that hangs for five seconds', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(new Error('aborted')));
    })));
    const pending = readPublicDocument('config/exchange_rate');
    await vi.advanceTimersByTimeAsync(5000);
    await expect(pending).resolves.toBeNull();
  });
});

describe('public view counters over REST', () => {
  const session = new Map<string, string>();
  beforeEach(() => {
    session.clear();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => session.get(key) ?? null,
      setItem: (key: string, value: string) => { session.set(key, value); },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const writeOf = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string).writes[0];

  it('commits the merge-with-increment write, and lets it outlive the page', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await incrementPublicCounter('job_views', 'contabile-lugano', { lastViewed: new Date() });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/databases\/\(default\)\/documents:commit$/);
    expect(init).toMatchObject({ method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' } });
    const write = writeOf(fetchMock.mock.calls[0]);
    expect(write.update.name).toMatch(/^projects\/[^/]+\/databases\/\(default\)\/documents\/job_views\/contabile-lugano$/);
    expect(Number.isNaN(Date.parse(write.update.fields.lastViewed.timestampValue))).toBe(false);
    // The mask keeps every other field; the counter is added server-side.
    expect(write.updateMask).toEqual({ fieldPaths: ['lastViewed'] });
    expect(write.updateTransforms).toEqual([{ fieldPath: 'views', increment: { integerValue: '1' } }]);
  });

  it('counts a job once per session, under its Italian slug', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const job = { id: 'j1', slug: 'accountant-lugano', slugByLocale: { it: 'contabile-lugano' } };
    await trackJobView(job);
    await trackJobView(job);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(writeOf(fetchMock.mock.calls[0]).update.name).toMatch(/\/job_views\/contabile-lugano$/);
  });

  it('counts a publisher ad view with the fields its dashboard reads', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await trackPublisherJobView({ publisherJobId: 'ad-1' });
    const write = writeOf(fetchMock.mock.calls[0]);
    expect(write.update.name).toMatch(/\/publisher_job_events\/ad-1$/);
    expect(write.update.fields.jobId).toEqual({ stringValue: 'ad-1' });
    expect(write.updateMask).toEqual({ fieldPaths: ['jobId', 'updatedAt'] });
    expect(write.updateTransforms).toEqual([{ fieldPath: 'views', increment: { integerValue: '1' } }]);
  });

  it.each([
    ['a denied write', () => Promise.resolve({ ok: false, status: 403 })],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('never breaks the job page on %s', async (_label, respond) => {
    vi.stubGlobal('fetch', vi.fn(respond));
    await expect(trackJobView('contabile-lugano')).resolves.toBeUndefined();
  });
});

describe('publisher ad apply clicks', () => {
  beforeEach(async () => {
    // Let a warm-up started by an earlier test finish before counting calls.
    await vi.dynamicImportSettled();
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {} });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
  });
  afterEach(() => vi.unstubAllGlobals());

  const load = () => import('@/services/publisherAnalyticsService');

  it('loads the client on the view of a paid ad only', async () => {
    const { trackPublisherJobView } = await load();
    await trackPublisherJobView({});
    await new Promise((done) => setTimeout(done, 0));
    expect(firestore.getApp).not.toHaveBeenCalled();
    await trackPublisherJobView({ publisherJobId: 'ad-1' });
    await vi.waitFor(() => expect(firestore.getFirestore).toHaveBeenCalledTimes(1));
    expect(firestore.runTransaction).not.toHaveBeenCalled();
  });

  it('counts both clicks made while the client is still loading', async () => {
    const { trackPublisherApplyClick } = await load();
    await Promise.all([
      trackPublisherApplyClick('ad-1', { eventId: 'a' }),
      trackPublisherApplyClick('ad-1', { eventId: 'b' }),
    ]);
    expect(firestore.getFirestore).toHaveBeenCalledTimes(1);
    expect(firestore.runTransaction).toHaveBeenCalledTimes(2);
  });

  it('tries again after a load that failed', async () => {
    firestore.getApp.mockRejectedValueOnce(new Error('public config unavailable'));
    const { trackPublisherApplyClick } = await load();
    await trackPublisherApplyClick('ad-1', { eventId: 'a' });
    expect(firestore.runTransaction).not.toHaveBeenCalled();
    await trackPublisherApplyClick('ad-1', { eventId: 'b' });
    expect(firestore.runTransaction).toHaveBeenCalledTimes(1);
  });
});

describe('runOnFirstEngagement', () => {
  beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('runs once on the first engagement and cancels the timeout', () => {
    vi.useFakeTimers();
    const task = vi.fn();
    runOnFirstEngagement(task, 1000);
    window.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(5000);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('runs after the timeout when nobody interacts', () => {
    vi.useFakeTimers();
    const task = vi.fn();
    runOnFirstEngagement(task, 1000);
    expect(task).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(task).toHaveBeenCalledTimes(1);
  });
});
