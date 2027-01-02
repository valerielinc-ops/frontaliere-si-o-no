// The overlay is what makes an article generated after this build appear in
// the site's lists without a redeploy (issue #4974 item 3). Its contract is
// entirely about failure: it must ADD what the bundle lacks and must never
// change or lose what the bundle has, whatever the network returns.
import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { articleFromOverlay, mergeOverlay, fetchArticleOverlay, fetchCompleteArticleIndex } from '../services/articlesOverlay';
import { t } from '../services/i18n';
import { getAuthorBySlug } from '../data/authors';
import { resolveArticleProvenance, shouldRenderHumanDisclosure } from '../packages/articles/engine/shared/articleProvenance';

const bundled = [{ id: 'vecchio-1' }, { id: 'vecchio-2' }];

describe('mergeOverlay', () => {
  it('adds an article the bundle does not have, newest first', () => {
    const r = mergeOverlay(bundled, [{ id: 'nuovo', title: 'Titolo nuovo' }], 'it');
    expect(r.added).toBe(1);
    expect(r.articles.map((a) => a.id)).toEqual(['nuovo', 'vecchio-1', 'vecchio-2']);
  });

  it('makes the new title resolvable through t()', () => {
    mergeOverlay(bundled, [{ id: 'con-titolo', title: 'Il titolo pubblicato' }], 'it');
    expect(t('blog.article.con-titolo.title')).toBe('Il titolo pubblicato');
  });

  it('drops an overlay entry the bundle already has — this build wins', () => {
    const r = mergeOverlay(bundled, [{ id: 'vecchio-1', title: 'RISCRITTO' }], 'it');
    expect(r.added).toBe(0);
    expect(r.updated).toBe(0);
    expect(r.articles).toBe(bundled);
    expect(t('blog.article.vecchio-1.title')).not.toBe('RISCRITTO');
  });

  it('fills missing trust metadata without replacing the bundled title', () => {
    const bundledArticle = [{ id: 'vecchio-1', title: 'Titolo canonico' }];
    const r = mergeOverlay(bundledArticle, [{
      id: 'vecchio-1',
      title: 'Titolo da cache overlay',
      authorSlug: 'samuele-valente',
      authorName: 'Samuele Valente',
      aiAssisted: true,
    }], 'it');

    expect(r.added).toBe(0);
    expect(r.updated).toBe(1);
    expect(r.articles).toEqual([{
      id: 'vecchio-1',
      title: 'Titolo canonico',
      authorSlug: 'samuele-valente',
      authorName: 'Samuele Valente',
      aiAssisted: true,
    }]);
  });

  it('is a no-op on an empty overlay', () => {
    const r = mergeOverlay(bundled, [], 'it');
    expect(r.added).toBe(0);
    expect(r.updated).toBe(0);
    expect(r.articles).toBe(bundled);
  });
});

describe('article overlay hydration contract', () => {
  it('keeps static and hydrated disclosure decisions identical', () => {
    // The published index may carry the slug and declaration without a
    // duplicated display name. The SPA must recover that name from the same
    // author registry the static renderer uses.
    const overlay = {
      id: 'guest-authored-without-ai',
      title: 'Titolo pubblicato',
      authorSlug: 'samuele-valente',
      aiAssisted: false,
    } as const;
    const staticAuthor = getAuthorBySlug(overlay.authorSlug);
    const staticProvenance = resolveArticleProvenance(overlay, staticAuthor);
    const hydrated = articleFromOverlay(overlay);
    const hydratedAuthor = hydrated.authorSlug ? getAuthorBySlug(hydrated.authorSlug) : undefined;
    const hydratedProvenance = resolveArticleProvenance(hydrated, hydratedAuthor);

    expect(hydrated).toMatchObject({
      authorSlug: overlay.authorSlug,
      authorName: staticAuthor?.name,
      aiAssisted: overlay.aiAssisted,
    });
    expect(hydratedProvenance).toEqual(staticProvenance);
    expect(shouldRenderHumanDisclosure(staticProvenance, staticAuthor?.name))
      .toBe(shouldRenderHumanDisclosure(hydratedProvenance, hydrated.authorName));
  });
});

describe('fetchArticleOverlay — every failure resolves to []', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it.each([
    ['HTTP 404', () => Promise.resolve({ ok: false, status: 404 } as Response)],
    ['JSON malformato', () => Promise.resolve({ ok: true, json: () => Promise.reject(new Error('bad')) } as unknown as Response)],
    ['forma inattesa', () => Promise.resolve({ ok: true, json: () => Promise.resolve({ nope: 1 }) } as unknown as Response)],
    ['rete giù', () => Promise.reject(new Error('offline'))],
  ])('%s', async (_label, impl) => {
    vi.stubGlobal('fetch', vi.fn(impl));
    await expect(fetchArticleOverlay('frontaliere', 'it')).resolves.toEqual([]);
  });

  it('drops entries without a usable id or title', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ articles: [
        { id: 'buono', title: 'Buono' },
        { id: '', title: 'senza id' },
        { id: 'senza-titolo' },
        null,
      ] }),
    } as unknown as Response)));
    const r = await fetchArticleOverlay('frontaliere', 'it');
    expect(r.map((a) => a.id)).toEqual(['buono']);
  });

  it('keeps articles from both cache identities when either one is newer', async () => {
    vi.stubGlobal('fetch', vi.fn((u: string) => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        total: 2,
        articles: String(u).includes('?v=')
          ? [{ id: 'solo-rotated', title: 'Rotated' }]
          : [{ id: 'solo-bare', title: 'Bare' }],
      }),
    } as unknown as Response)));
    const r = await fetchArticleOverlay('frontaliere', 'it');
    expect(r.map((a) => a.id)).toEqual(['solo-bare', 'solo-rotated']);
  });

  it('uses the surviving cache identity when the other read fails', async () => {
    vi.stubGlobal('fetch', vi.fn((u: string) => Promise.resolve(
      String(u).includes('?v=')
        ? { ok: false, status: 503 }
        : { ok: true, json: () => Promise.resolve({ total: 1, articles: [{ id: 'bare', title: 'Bare' }] }) },
    ) as Promise<Response>));
    await expect(fetchArticleOverlay('frontaliere', 'it')).resolves.toEqual([
      { id: 'bare', title: 'Bare' },
    ]);
  });
});

// The published window (RECENT_LIMIT=150) was sized against how often the site
// deploys. When deploys stall, the bundle stops advancing while articles keep
// publishing, and anything older than the window and newer than the bundle is
// in NEITHER — live at its own URL, invisible in every list, with nothing
// reporting it. The escalation below is what removes that cliff.
describe('fetchArticleOverlay — escalates past the published window', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  const recent = { total: 3000, articles: [{ id: 'r1', title: 'Recente' }] };
  const full = {
    total: 3000,
    articles: [{ id: 'r1', title: 'Recente' }, { id: 'v1', title: 'Vecchio ma non nel bundle' }],
  };

  const stub = (impl: (url: string) => unknown) =>
    vi.stubGlobal('fetch', vi.fn((u: string) => Promise.resolve({
      ok: true, json: () => Promise.resolve(impl(u)),
    } as unknown as Response)));

  it('fetches the full index when the window cannot close the gap', async () => {
    stub((u) => (String(u).includes('-full') ? full : recent));
    // 100 bundled + 1 in the window = 101, against a corpus of 3000.
    const out = await fetchArticleOverlay('frontaliere', 'it', 100);
    expect(out.map((a) => a.id)).toEqual(['r1', 'v1']);
  });

  it('does not fetch the full index when the bundle is current', async () => {
    const fn = vi.fn((_u: string) => Promise.resolve({
      ok: true, json: () => Promise.resolve(recent),
    } as unknown as Response));
    vi.stubGlobal('fetch', fn);
    const out = await fetchArticleOverlay('frontaliere', 'it', 2999);
    expect(out.map((a) => a.id)).toEqual(['r1']);
    expect(fn).toHaveBeenCalledTimes(3);
    expect(fn.mock.calls.map((call) => String(call[0])).every((url) => !url.includes('-full'))).toBe(true);
  });

  it('keeps the window when the full index is missing — never drops the overlay', async () => {
    stub((u) => (String(u).includes('-full') ? { nope: 1 } : recent));
    const out = await fetchArticleOverlay('frontaliere', 'it', 100);
    expect(out.map((a) => a.id)).toEqual(['r1']);
  });

  it('behaves exactly as before when the caller passes no bundle size', async () => {
    const fn = vi.fn((_u: string) => Promise.resolve({
      ok: true, json: () => Promise.resolve(recent),
    } as unknown as Response));
    vi.stubGlobal('fetch', fn);
    const out = await fetchArticleOverlay('frontaliere', 'it');
    expect(out.map((a) => a.id)).toEqual(['r1']);
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

// The count alone has a blind spot: ids this build ships that the corpus has
// since dropped inflate `bundledCount` and hide a real shortfall. The date test
// closes it — `oldest` is published for exactly this.
describe('fetchArticleOverlay — the date trigger catches what the count misses', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  const recent = {
    total: 3074,
    oldest: '2026-07-21',
    articles: [{ id: 'r1', title: 'Recente' }],
  };
  const full = {
    total: 3074,
    oldest: '2026-01-01',
    articles: [{ id: 'r1', title: 'Recente' }, { id: 'gap', title: 'Nel buco' }],
  };

  const stub = () => vi.stubGlobal('fetch', vi.fn((u: string) => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(String(u).includes('-full') ? full : recent),
  } as unknown as Response)));

  it('escalates when the bundle ends before the window starts, even though the counts agree', async () => {
    stub();
    // 3073 bundled + 1 in the window >= 3074, so the count trigger stays quiet —
    // but this build's newest article predates the window's oldest entry.
    const out = await fetchArticleOverlay('frontaliere', 'it', 3073, '2026-07-01');
    expect(out.map((a) => a.id)).toEqual(['r1', 'gap']);
  });

  it('does not escalate when the window reaches back past the bundle', async () => {
    const fn = vi.fn((_u: string) => Promise.resolve({
      ok: true, json: () => Promise.resolve(recent),
    } as unknown as Response));
    vi.stubGlobal('fetch', fn);
    const out = await fetchArticleOverlay('frontaliere', 'it', 3073, '2026-08-01');
    expect(out.map((a) => a.id)).toEqual(['r1']);
    expect(fn).toHaveBeenCalledTimes(3);
  });
});

describe('fetchArticleOverlay — detects an index behind the published corpus', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('escalates when the manifest is newer even if the recent index total matches the bundle', async () => {
    const recent = {
      total: 15,
      articles: [{ id: 'recent', title: 'Recente' }],
    };
    const full = {
      total: 16,
      articles: [
        { id: 'recent', title: 'Recente' },
        { id: 'startup-innovazione-sociale-open-call', title: 'Startup e innovazione sociale' },
      ],
    };
    const fn = vi.fn((u: string) => {
      const url = String(u);
      const body = url.includes('/manifest.json')
        ? { counts: { swissArticles: 16 } }
        : url.includes('-full') ? full : recent;
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(body),
      } as unknown as Response);
    });
    vi.stubGlobal('fetch', fn);

    const out = await fetchArticleOverlay('svizzera', 'it', 15);

    expect(out.map((a) => a.id)).toEqual(['recent', 'startup-innovazione-sociale-open-call']);
    expect(fn.mock.calls.some(([url]) => String(url).includes('/manifest.json?v='))).toBe(true);
    expect(fn.mock.calls.some(([url]) => String(url).includes('-full.json'))).toBe(true);
  });

  it('escalates when the recent total is current but its rows are incomplete', async () => {
    const recent = {
      total: 16,
      articles: [{ id: 'recent', title: 'Recente' }],
    };
    const full = {
      total: 16,
      articles: [
        { id: 'recent', title: 'Recente' },
        { id: 'startup-innovazione-sociale-open-call', title: 'Startup e innovazione sociale' },
      ],
    };
    const fn = vi.fn((u: string) => {
      const url = String(u);
      const body = url.includes('/manifest.json')
        ? { counts: { swissArticles: 16 } }
        : url.includes('-full') ? full : recent;
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(body),
      } as unknown as Response);
    });
    vi.stubGlobal('fetch', fn);

    const out = await fetchArticleOverlay('svizzera', 'it', 15);

    expect(out.map((a) => a.id)).toEqual(['recent', 'startup-innovazione-sociale-open-call']);
    expect(fn.mock.calls.some(([url]) => String(url).includes('-full.json'))).toBe(true);
  });
});

// The index is fetched under both its stable and ROTATING urls, and that is not
// a detail.
//
// Measured 2026-08-06: the publisher purged these urls and the purge returned
// success, yet the copy the app received did not move for 28 hours. The
// responses carry `Vary: Origin`, so the edge holds a separate variant for
// requests that send one — and a cross-origin fetch from the app is the only
// caller that does. Purge-by-url clears the variant the purge itself matches,
// which sends no `Origin`, so the app's variant is never cleared.
//
// That is why `curl`, a direct navigation and every no-Origin CI probe read
// fresh while the browser read stale, and why the only lever that reaches a
// different cache entry is a different url. `cache: 'no-store'` was verified
// NOT to help: it governs the browser's cache, not the edge's.
describe('fetchArticleOverlay — the url carries a bounded freshness key', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  const urlsFrom = (fn: ReturnType<typeof vi.fn>) =>
    fn.mock.calls.map((c) => String(c[0]));

  const stubOk = (body: unknown = { total: 1, articles: [{ id: 'a', title: 'A' }] }) => {
    const fn = vi.fn((_u: string) => Promise.resolve({
      ok: true, json: () => Promise.resolve(body),
    } as unknown as Response));
    vi.stubGlobal('fetch', fn);
    return fn;
  };

  it('reads both the publisher-purged URL and a versioned cache identity', async () => {
    const fn = stubOk();
    await fetchArticleOverlay('frontaliere', 'it');
    expect(urlsFrom(fn)).toEqual([
      expect.stringMatching(/blog-index-frontaliere-it\.json$/),
      expect.stringMatching(/blog-index-frontaliere-it\.json\?v=\d+$/),
    ]);
  });

  it('reuses one url inside a bucket, so the CDN still absorbs the traffic', async () => {
    const fn = stubOk();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000_000_000);
    await fetchArticleOverlay('frontaliere', 'it');
    now.mockReturnValue(1_000_000_000_000 + 60_000); // +1 min, same bucket
    await fetchArticleOverlay('frontaliere', 'it');
    const [, a, , b] = urlsFrom(fn);
    // Assert the token is there before asserting it is stable, else this test
    // passes for the wrong reason on a build that dropped versioning entirely.
    expect(a).toMatch(/\?v=\d+$/);
    expect(a).toBe(b);
  });

  it('moves to a new url once the bucket rolls, bounding how stale a list can be', async () => {
    const fn = stubOk();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000_000_000);
    await fetchArticleOverlay('frontaliere', 'it');
    now.mockReturnValue(1_000_000_000_000 + 5 * 60_000); // +5 min, next bucket
    await fetchArticleOverlay('frontaliere', 'it');
    const [, a, , b] = urlsFrom(fn);
    expect(a).not.toBe(b);
  });

  it('versions the full index too — the escalation path must not be stale either', async () => {
    const fn = stubOk();
    // Force the escalation: 0 bundled + 1 in the window, against a corpus of 3000.
    vi.stubGlobal('fetch', vi.fn((u: string) => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(String(u).includes('-full')
        ? { total: 3000, articles: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] }
        : { total: 3000, articles: [{ id: 'a', title: 'A' }] }),
    } as unknown as Response)));
    await fetchArticleOverlay('frontaliere', 'it', 0);
    const calls = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]));
    expect(calls.some((u) => /-full\.json\?v=\d+$/.test(u))).toBe(true);
    void fn;
  });
});

// A recent row cannot discharge the manifest signal: a handoff can still omit
// another row even when the published total matches the recent index.
describe('fetchArticleOverlay — the bundled ids spare the full index', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  const bundledIds = new Set(Array.from({ length: 15 }, (_, index) => `b${index}`));
  const row = (id: string) => ({ id, title: id });
  const recent = { total: 16, articles: [row('nuovo'), row('b0')] };
  const full = { total: 17, articles: [row('nuovo'), row('b0'), row('fuori-finestra')] };

  type FullReply = { status: number } | { body: unknown } | { hangs: true };

  const stub = (
    manifestCount: number,
    opts: { window?: unknown; rotated?: FullReply; bare?: FullReply; publishedIds?: string[] } = {},
  ) => {
    const membership = opts.publishedIds && {
      count: opts.publishedIds.length,
      sha256: createHash('sha256').update(JSON.stringify([...opts.publishedIds].sort())).digest('hex'),
    };
    const fn = vi.fn((u: string, init?: RequestInit) => {
      const url = String(u);
      const reply: FullReply = url.includes('/manifest.json')
        ? { body: {
          counts: { swissArticles: manifestCount },
          blogIndexMembership: { 'data/blog-index-svizzera-it.json': membership },
        } }
        : url.includes('-full')
          ? (url.includes('?v=') ? opts.rotated : opts.bare) ?? { body: full }
          : { body: opts.window ?? recent };
      // Never answers: only the caller's abort settles it.
      if ('hangs' in reply) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      return Promise.resolve(('status' in reply
        ? { ok: false, status: reply.status }
        : { ok: true, json: () => Promise.resolve(reply.body) }) as unknown as Response);
    });
    vi.stubGlobal('fetch', fn);
    return fn;
  };

  const fullReads = (fn: ReturnType<typeof stub>) =>
    fn.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('-full'));
  const overlay = (bundledCount = 15, ids: ReadonlySet<string> = bundledIds) =>
    fetchArticleOverlay('svizzera', 'it', bundledCount, undefined, ids);

  it('skips both full reads when the manifest proves coverage by the bundle and recent window', async () => {
    const fn = stub(16, { publishedIds: [...bundledIds, 'nuovo'] });
    expect((await overlay()).map(({ id }) => id)).toEqual(['nuovo', 'b0']);
    expect(fullReads(fn)).toEqual([]);
  });

  it('recovers a missing older ID even if the bundle and publisher have equal counts', async () => {
    const fn = stub(15, {
      window: { total: 15, articles: [row('b0')] },
      publishedIds: [...bundledIds].filter((id) => id !== 'b14').concat('fuori-finestra'),
    });
    expect((await overlay()).map(({ id }) => id)).toContain('fuori-finestra');
    expect(fullReads(fn)).toHaveLength(2);
  });

  it('reads the full index when recent rows can replace deleted bundle ids at an unchanged manifest count', async () => {
    const complete = { total: 15, articles: [row('nuovo'), row('fuori-finestra')] };
    const fn = stub(15, {
      window: { total: 16, articles: [row('nuovo'), row('b0')] },
      rotated: { body: complete },
      bare: { body: complete },
    });
    const out = await overlay();
    expect(out.map((a) => a.id)).toEqual(['nuovo', 'b0', 'fuori-finestra']);
    expect(fullReads(fn)).toHaveLength(2);
  });

  it('keeps the fast path when the recent window only repeats bundle ids', async () => {
    const window = { total: 15, articles: [row('b0'), row('b1')] };
    const fn = stub(15, { window });
    const out = await overlay();
    expect(out.map((a) => a.id)).toEqual(['b0', 'b1']);
    expect(fullReads(fn)).toEqual([]);
  });

  it('reads it when the manifest is ahead even if the window covers its reported total', async () => {
    const fn = stub(17);
    const out = await overlay();
    expect(out.map((a) => a.id)).toContain('fuori-finestra');
    expect(fullReads(fn)).toHaveLength(2);
  });

  it('reads it when the window only repeats the bundle and the manifest is ahead', async () => {
    const fn = stub(16, { window: { total: 15, articles: [row('b0'), row('b1')] } });
    await overlay();
    expect(fullReads(fn)).toHaveLength(2);
  });

  it('reads both full-index cache identities and merges unique article ids', async () => {
    const rotated = { total: 17, articles: [row('a'), row('b'), row('c')] };
    const bare = { total: 17, articles: [row('a'), row('b'), row('d')] };
    const fn = stub(17, {
      window: { total: 17, articles: [row('a'), row('b')] },
      rotated: { body: rotated },
      bare: { body: bare },
    });
    const out = await overlay();
    expect(out.map((article) => article.id)).toEqual(['a', 'b', 'd', 'c']);
    expect(fullReads(fn)).toEqual([
      expect.stringMatching(/-full\.json$/),
      expect.stringMatching(/-full\.json\?v=\d+$/),
    ]);
  });

  it('tries the bare full index after the rotating identity times out', async () => {
    vi.useFakeTimers();
    try {
      const bare = { total: 17, articles: [row('nuovo'), row('b0'), row('vecchio')] };
      const fn = stub(17, { rotated: { hangs: true }, bare: { body: bare } });
      let out: string[] | undefined;
      void overlay().then((rows) => { out = rows.map((a) => a.id); });
      await vi.advanceTimersByTimeAsync(4000);
      expect(out).toEqual(['nuovo', 'b0', 'vecchio']);
      expect(fullReads(fn)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps manifest escalation when the recent index reports the total but omits a row', async () => {
    const ids = new Set(['a', 'b', 'c']);
    const window = { total: 4, articles: [row('b'), row('c'), row('e')] };
    const full = { total: 4, articles: [row('b'), row('c'), row('d'), row('e')] };
    const fn = stub(4, {
      window,
      rotated: { body: full },
      bare: { body: full },
    });

    const out = await overlay(3, ids);

    expect(out.map((article) => article.id)).toEqual(['b', 'c', 'e', 'd']);
    expect(fullReads(fn)).toHaveLength(2);
  });

  it.each([
    ['fails', { status: 503 }],
    ['is behind the expected total', { body: { total: 16, articles: [row('nuovo'), row('b0')] } }],
  ] as const)('uses bare-index rows when the versioned one %s', async (_label, rotated) => {
    const fn = stub(17, { rotated });
    const out = await overlay();
    expect(out.map((a) => a.id)).toEqual(['nuovo', 'b0', 'fuori-finestra']);
    expect(fullReads(fn)).toHaveLength(2);
  });
});

describe('fetchCompleteArticleIndex — complete localized list records', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  const row = (id: string) => ({ id, title: `Titolo ${id}`, slug: `slug-${id}` });
  const allRows = [row('vecchio'), row('recente')];
  const membership = {
    count: allRows.length,
    sha256: createHash('sha256').update(JSON.stringify(allRows.map(({ id }) => id).sort())).digest('hex'),
  };

  it('returns the full index after proving its ID set against blogIndexMembership', async () => {
    vi.stubGlobal('fetch', vi.fn((input: string) => {
      const url = String(input);
      const body = url.includes('/manifest.json')
        ? { counts: { articles: 2 }, blogIndexMembership: { 'data/blog-index-frontaliere-it.json': membership } }
        : url.includes('-full')
          ? { total: 2, articles: allRows }
          : { total: 2, articles: [row('recente')] };
      return Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as unknown as Response);
    }));

    await expect(fetchCompleteArticleIndex('frontaliere', 'it')).resolves.toEqual(allRows);
  });

  it('rejects a complete-index payload that cannot route every current-locale card', async () => {
    vi.stubGlobal('fetch', vi.fn((input: string) => {
      const url = String(input);
      const body = url.includes('-full')
        ? { total: 1, articles: [{ id: 'senza-slug', title: 'Titolo' }] }
        : { total: 1, articles: [{ id: 'senza-slug', title: 'Titolo' }] };
      return Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as unknown as Response);
    }));

    await expect(fetchCompleteArticleIndex('svizzera', 'it')).resolves.toBeNull();
  });
});
