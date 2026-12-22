import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Pure-ESM script. The CLI block is gated on `import.meta.url ===
// file://${process.argv[1]}`, so importing is side-effect-free.
import * as scheduler from '../../scripts/schedule-fb-articles-daily.mjs';

interface ArticleLike {
  id: string;
  section: 'frontaliere' | 'svizzera';
  category?: string;
  date: string;
  url: string;
  ogTitle: string;
  ogDescription?: string;
}

interface PostedEntry {
  id: string;
  url: string;
  ts: string;
  fbPostId: string;
}

interface PostedLedger {
  schemaVersion: number;
  posted: PostedEntry[];
}

interface Payload {
  articleId: string;
  section: string;
  url: string;
  message: string;
}

const {
  parseArticleRegistry,
  parseSlugMap,
  parseMetaMap,
  loadArticles,
  selectUnpostedArticles,
  buildArticleUrl,
  buildArticleCaption,
  loadPosted,
  appendPosted,
  run: runImpl,
} = scheduler as unknown as {
  parseArticleRegistry: (src: string) => Array<{ id: string; category?: string; date: string }>;
  parseSlugMap: (src: string) => Record<string, string>;
  parseMetaMap: (src: string) => Record<string, { title?: string; excerpt?: string }>;
  loadArticles: (repoRoot: string, log?: (...a: unknown[]) => void) => ArticleLike[];
  selectUnpostedArticles: (
    articles: ArticleLike[],
    postedSet: Set<string>,
    opts?: { maxAgeDays?: number; limit?: number; now?: Date },
  ) => ArticleLike[];
  buildArticleUrl: (section: string, slugIt: string) => string | null;
  buildArticleCaption: (a: { ogTitle: string; ogDescription?: string; category?: string }) => string;
  loadPosted: (repoRoot: string) => PostedLedger;
  appendPosted: (repoRoot: string, entries: PostedEntry[]) => void;
  run: (opts: {
    env?: Record<string, string | undefined>;
    now?: Date;
    repoRoot?: string;
    fetchImpl?: typeof fetch;
    corpusFetchImpl?: typeof fetch;
    loadArticlesImpl?: (fetchImpl: typeof fetch, log: (...a: unknown[]) => void) => ArticleLike[];
    socialCopyPack?: any;
    selectSocialCopyForPublishImpl?: (options: object) => Promise<Record<string, unknown> | null>;
    releaseSocialCopyAssignmentImpl?: (copy: object) => Promise<boolean>;
    socialPublishReservations?: {
      reserveBatch: (options: { reservations: Array<{ key: string }> }) => Promise<Array<{ key: string; allowed: boolean; reason?: string }>>;
      markPublished: (options: object) => Promise<boolean>;
      release: (options: object) => Promise<boolean>;
    };
    log?: (...a: unknown[]) => void;
    warn?: (...a: unknown[]) => void;
  }) => Promise<{ ok: boolean; posted: number; dryRun: boolean; payloads: Payload[] }>;
};

const allowAllSocialPublishReservations = {
  reserveBatch: async ({ reservations }: { reservations: Array<{ key: string }> }) => (
    reservations.map(({ key }) => ({ key, allowed: true, reason: null }))
  ),
  markPublished: async () => true,
  release: async () => true,
};
const run = (opts: Parameters<typeof runImpl>[0]) => runImpl({
  ...opts,
  loadArticlesImpl: (_fetch, log) => loadArticles(opts.repoRoot!, log),
  socialPublishReservations: allowAllSocialPublishReservations,
});

// ── parseArticleRegistry ──────────────────────────────────

describe('parseArticleRegistry', () => {
  const REGISTRY = `
import type { BlogArticleId } from '@/services/router';
export interface Article {
 id: string;
 category: 'fiscale' | 'pratico' | 'novita' | 'pensione';
 date: string;
}
const RAW_ARTICLES = [
 {
 id: 'stipendio-netto-2026',
 category: 'fiscale',
 date: '2026-01-15',
 updatedAt: '2026-04-03',
 image: '/images/places/lugano-view.webp',
 },
 {
 id: 'lamal-vs-cmi',
 category: 'pratico',
 date: '2026-02-20',
 image: cdnBlogImage('mendrisio.webp'),
 },
];`;

  it('parses id, category, date for each entry', () => {
    const out = parseArticleRegistry(REGISTRY);
    expect(out).toEqual([
      { id: 'stipendio-netto-2026', category: 'fiscale', date: '2026-01-15' },
      { id: 'lamal-vs-cmi', category: 'pratico', date: '2026-02-20' },
    ]);
  });

  it('does NOT emit a phantom entry from the Article interface block', () => {
    // The interface has `id: string;` (no quoted value) → must be skipped.
    const out = parseArticleRegistry(REGISTRY);
    expect(out.find((a) => a.date === undefined)).toBeUndefined();
    expect(out).toHaveLength(2);
  });

  it('skips entries without a quoted date', () => {
    const src = `const X = [{ id: 'no-date', category: 'novita' }];`;
    expect(parseArticleRegistry(src)).toEqual([]);
  });

  it('returns [] for empty / non-string input', () => {
    expect(parseArticleRegistry('')).toEqual([]);
    expect(parseArticleRegistry(null as unknown as string)).toEqual([]);
  });
});

// ── parseSlugMap ──────────────────────────────────────────

describe('parseSlugMap', () => {
  it('maps article id → IT slug', () => {
    const src = `export const BLOG_SLUGS = {
 'stipendio-netto-2026': { it: 'stipendio-netto-frontaliere-2026', en: 'cross-border-net-salary-2026', de: 'x', fr: 'y' },
 'lamal-vs-cmi': { it: 'lamal-vs-cmi-frontaliere', en: 'z', de: 'a', fr: 'b' },
};`;
    const map = parseSlugMap(src);
    expect(map['stipendio-netto-2026']).toBe('stipendio-netto-frontaliere-2026');
    expect(map['lamal-vs-cmi']).toBe('lamal-vs-cmi-frontaliere');
  });

  it('returns {} for empty input', () => {
    expect(parseSlugMap('')).toEqual({});
  });
});

// ── parseMetaMap ──────────────────────────────────────────

describe('parseMetaMap', () => {
  it('maps id → title + excerpt and unescapes apostrophes', () => {
    const src = `const blogMetaIt: Record<string, string> = {
 'blog.article.stipendio-netto-2026.title': 'Stipendio netto 2026',
 'blog.article.stipendio-netto-2026.excerpt': 'Guida completa, porta d\\'ingresso al calcolo.',
 'blog.article.stipendio-netto-2026.imageAlt': 'Lugano',
};
export default blogMetaIt;`;
    const map = parseMetaMap(src);
    expect(map['stipendio-netto-2026'].title).toBe('Stipendio netto 2026');
    expect(map['stipendio-netto-2026'].excerpt).toBe("Guida completa, porta d'ingresso al calcolo.");
  });

  it('accepts an explicitly empty module and rejects a malformed present source', () => {
    expect(parseMetaMap('const meta: Record<string, string> = {}; export default meta;')).toEqual({});
    expect(() => parseMetaMap('')).toThrow(/translation module must contain exactly a const record and its default export/u);
  });
});

// ── loadArticles (joins the three sources via tmp files) ──

describe('loadArticles', () => {
  function setup(): string {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-art-load-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    mkdirSync(join(tmp, 'services', 'locales'), { recursive: true });
    // frontaliere
    writeFileSync(
      join(tmp, 'data', 'blog-articles-data.ts'),
      `const RAW_ARTICLES = [{ id: 'a1', category: 'fiscale', date: '2026-06-10' }, { id: 'no-meta', category: 'pratico', date: '2026-06-11' }];`,
    );
    writeFileSync(
      join(tmp, 'services', 'routerBlogData.ts'),
      `export const BLOG_SLUGS = { 'a1': { it: 'articolo-uno', en: 'x', de: 'y', fr: 'z' }, 'no-meta': { it: 'senza-meta', en: 'x', de: 'y', fr: 'z' } };`,
    );
    writeFileSync(
      join(tmp, 'services', 'locales', 'blog-meta-it.ts'),
      `const m: Record<string, string> = { 'blog.article.a1.title': 'Titolo Uno', 'blog.article.a1.excerpt': 'Estratto uno.' };\nexport default m;`,
    );
    // svizzera (empty registry but files present)
    writeFileSync(join(tmp, 'data', 'swiss-articles-data.ts'), `const RAW_SWISS_ARTICLES = [];`);
    writeFileSync(join(tmp, 'services', 'routerSwissData.ts'), `export const SWISS_SLUGS = {};`);
    writeFileSync(join(tmp, 'services', 'locales', 'blog-meta-ch-it.ts'), `const m: Record<string, string> = {}; export default m;`);
    return tmp;
  }

  it('joins registry+slug+meta and drops articles missing a title', () => {
    const tmp = setup();
    const out = loadArticles(tmp);
    // 'no-meta' has a slug but no title → dropped. Only 'a1' survives.
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      id: 'a1',
      section: 'frontaliere',
      category: 'fiscale',
      date: '2026-06-10',
      url: 'https://frontaliereticino.ch/articoli-frontaliere/articolo-uno/',
      ogTitle: 'Titolo Uno',
      ogDescription: 'Estratto uno.',
    });
  });

  it('fails closed when a metadata file exists but is malformed', () => {
    const tmp = setup();
    writeFileSync(join(tmp, 'services', 'locales', 'blog-meta-it.ts'), 'const m = {');
    expect(() => loadArticles(tmp)).toThrow(/TypeScript syntax error/u);
  });
});

// ── selectUnpostedArticles ────────────────────────────────

describe('selectUnpostedArticles', () => {
  const NOW = new Date(Date.UTC(2026, 5, 12, 12, 0, 0)); // 2026-06-12
  const articles: ArticleLike[] = [
    { id: 'fresh-1', section: 'frontaliere', date: '2026-06-12', url: 'u', ogTitle: 't' },
    { id: 'fresh-2', section: 'svizzera', date: '2026-06-11', url: 'u', ogTitle: 't' },
    { id: 'old', section: 'frontaliere', date: '2026-06-01', url: 'u', ogTitle: 't' },
    { id: 'bad-date', section: 'frontaliere', date: 'not-a-date', url: 'u', ogTitle: 't' },
  ];

  it('keeps only articles within the recency window, most-recent first', () => {
    const out = selectUnpostedArticles(articles, new Set(), { maxAgeDays: 2, limit: 10, now: NOW });
    expect(out.map((a) => a.id)).toEqual(['fresh-1', 'fresh-2']);
  });

  it('excludes already-posted ids', () => {
    const out = selectUnpostedArticles(articles, new Set(['fresh-1']), { maxAgeDays: 2, limit: 10, now: NOW });
    expect(out.map((a) => a.id)).toEqual(['fresh-2']);
  });

  it('respects the per-run limit', () => {
    const out = selectUnpostedArticles(articles, new Set(), { maxAgeDays: 30, limit: 1, now: NOW });
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('fresh-1');
  });

  it('drops unparseable dates', () => {
    const out = selectUnpostedArticles(articles, new Set(), { maxAgeDays: 9999, limit: 10, now: NOW });
    expect(out.map((a) => a.id)).not.toContain('bad-date');
  });

  it('returns [] for non-array input', () => {
    expect(selectUnpostedArticles(null as unknown as ArticleLike[], new Set(), {})).toEqual([]);
  });
});

// ── buildArticleUrl / buildArticleCaption ─────────────────

describe('buildArticleUrl', () => {
  it('builds a trailing-slash IT URL per section', () => {
    expect(buildArticleUrl('frontaliere', 'mio-slug')).toBe(
      'https://frontaliereticino.ch/articoli-frontaliere/mio-slug/',
    );
    expect(buildArticleUrl('svizzera', 'mio-slug')).toBe(
      'https://frontaliereticino.ch/articoli-svizzera/mio-slug/',
    );
  });

  it('returns null when slug or section is missing', () => {
    expect(buildArticleUrl('frontaliere', '')).toBeNull();
    expect(buildArticleUrl('unknown', 'x')).toBeNull();
  });
});

describe('buildArticleCaption', () => {
  it('uses category emoji + hashtags and includes title/description', () => {
    const c = buildArticleCaption({ ogTitle: 'Mio Titolo', ogDescription: 'Mia descrizione.', category: 'fiscale' });
    expect(c).toContain('📊 Mio Titolo');
    expect(c).toContain('Mia descrizione.');
    expect(c).toContain("👉 Leggi l'articolo completo:");
    expect(c).toContain('#frontalieri #ticino #tasse #fisco #svizzera #italia');
  });

  it('falls back to the default emoji + hashtags for an unknown category', () => {
    const c = buildArticleCaption({ ogTitle: 'X', category: 'mistero' });
    expect(c).toContain('📰 X');
    expect(c).toContain('#frontalieri #ticino #lavoro #svizzera #italia');
  });

  it('adds Codex hook and CTA while retaining the article destination label', () => {
    const c = buildArticleCaption({
      ogTitle: 'Mio Titolo',
      ogDescription: 'Mia descrizione.',
      category: 'fiscale',
      socialCopy: {
        copyMode: 'codex',
        hook: 'Un chiarimento utile per chi lavora oltre confine',
        cta: 'Leggi i dettagli completi',
      },
    });
    expect(c.startsWith('Un chiarimento utile per chi lavora oltre confine\n\n')).toBe(true);
    expect(c).toContain('👉 Leggi i dettagli completi');
    expect(c).toContain('Mia descrizione.');
  });
});

// ── loadPosted / appendPosted ─────────────────────────────

describe('loadPosted / appendPosted', () => {
  it('round-trips via <repoRoot>/data/fb-posted-articles.json', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-art-ledger-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    appendPosted(tmp, [{ id: 'a', url: 'u', ts: 't', fbPostId: 'p1' }]);
    const raw = readFileSync(join(tmp, 'data', 'fb-posted-articles.json'), 'utf-8');
    expect(JSON.parse(raw).posted[0].id).toBe('a');
    expect(loadPosted(tmp).posted).toHaveLength(1);
  });

  it('returns empty for a missing ledger', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-art-miss-'));
    expect(loadPosted(tmp).posted).toEqual([]);
  });
});

// ── run() integration ─────────────────────────────────────

describe('run()', () => {
  function setupRepo(opts: { articles: Array<{ id: string; date: string }>; posted?: string[] }): string {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-art-run-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    mkdirSync(join(tmp, 'services', 'locales'), { recursive: true });
    const reg = opts.articles
      .map((a) => `{ id: '${a.id}', category: 'novita', date: '${a.date}' }`)
      .join(', ');
    const slugs = opts.articles.map((a) => `'${a.id}': { it: '${a.id}-slug', en: 'x', de: 'y', fr: 'z' }`).join(', ');
    const meta = opts.articles
      .map((a) => `'blog.article.${a.id}.title': 'Titolo ${a.id}', 'blog.article.${a.id}.excerpt': 'Estratto ${a.id}.'`)
      .join(', ');
    writeFileSync(join(tmp, 'data', 'blog-articles-data.ts'), `const RAW_ARTICLES = [${reg}];`);
    writeFileSync(join(tmp, 'services', 'routerBlogData.ts'), `export const BLOG_SLUGS = { ${slugs} };`);
    writeFileSync(join(tmp, 'services', 'locales', 'blog-meta-it.ts'), `const m: Record<string, string> = { ${meta} }; export default m;`);
    writeFileSync(join(tmp, 'data', 'swiss-articles-data.ts'), `const RAW_SWISS_ARTICLES = [];`);
    writeFileSync(join(tmp, 'services', 'routerSwissData.ts'), `export const SWISS_SLUGS = {};`);
    writeFileSync(join(tmp, 'services', 'locales', 'blog-meta-ch-it.ts'), `const m: Record<string, string> = {}; export default m;`);
    writeFileSync(
      join(tmp, 'data', 'fb-posted-articles.json'),
      JSON.stringify({ schemaVersion: 1, posted: (opts.posted || []).map((id) => ({ id, url: 'u', ts: 't', fbPostId: 'p' })) }),
    );
    return tmp;
  }

  const NOW = new Date(Date.UTC(2026, 5, 12, 12, 0, 0));

  function snapshotFetch(mode?: 'timeout' | 'hash' | 'missing') {
    const commit = 'a'.repeat(40);
    const front = [
      { id: 'a1', date: '2026-06-12' }, { id: 'a2', date: '2026-06-11' },
      { id: 'a3', date: '2026-06-10T18:00:00Z' }, { id: 'a4', date: '2026-06-01' }, { id: 'undated', date: '' },
    ];
    const swiss = [{ id: 'b1', date: '2026-06-11' }];
    const slugsFor = (entries: typeof front) => Object.fromEntries(entries.map(({ id }) => [id, { it: `${id}-slug` }]));
    const metaFor = (entries: typeof front) => Object.fromEntries(entries.map(({ id }) => [`blog.article.${id}.title`, `Titolo ${id}`]));
    const artifacts: Record<string, unknown> = {
      'articles.json': front, 'swiss-articles.json': swiss,
      'slugs.json': { commit, blog: slugsFor(front), swiss: slugsFor(swiss) },
      'meta-it.json': metaFor(front), 'meta-ch-it.json': mode === 'missing' ? {} : metaFor(swiss),
    };
    const files = Object.fromEntries(Object.entries(artifacts).map(([path, payload]) => [path, JSON.stringify(payload)]));
    files['manifest.json'] = JSON.stringify({
      commit, schema: 1, counts: { articles: front.length, swissArticles: swiss.length },
      files: Object.fromEntries(Object.entries(files).map(([path, payload]) => [path, Buffer.byteLength(payload)])),
      fileHashes: Object.fromEntries(Object.entries(files).map(([path, payload]) => [
        path, createHash('sha256').update(payload).digest('hex'),
      ])),
    });
    return vi.fn<typeof fetch>(async (url, init) => {
      expect(init?.redirect).toBe('error');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const path = String(url).split('/').at(-1)!;
      if (path === 'meta-ch-it.json' && mode === 'timeout') throw new DOMException('Timeout', 'TimeoutError');
      const payload = files[path];
      return new Response(path === 'meta-ch-it.json' && mode === 'hash' ? payload.replace('Titolo', 'Titoli') : payload);
    });
  }

  it('selects both sections from one hashed corpus snapshot in dry mode, with unchanged dedup and cap', async () => {
    const tmp = setupRepo({ articles: [], posted: ['a2'] });
    const corpusFetchImpl = snapshotFetch();
    const facebookFetch = vi.fn<typeof fetch>();
    const result = await runImpl({
      env: { DRY_RUN: '1', FB_ARTICLE_VOLUME: '2' }, now: NOW, repoRoot: tmp,
      corpusFetchImpl, fetchImpl: facebookFetch, log: () => {}, warn: () => {},
    });
    expect(result.payloads.map(({ articleId, section }) => [articleId, section])).toEqual([
      ['a1', 'frontaliere'], ['b1', 'svizzera'],
    ]);
    expect(corpusFetchImpl).toHaveBeenCalledTimes(6);
    expect(facebookFetch).not.toHaveBeenCalled();
    expect(loadPosted(tmp).posted.map(({ id }) => id)).toEqual(['a2']);
  });

  it.each(['timeout', 'hash', 'missing'] as const)('fails closed on a corpus %s', async (mode) => {
    const tmp = setupRepo({ articles: [], posted: ['a2'] });
    const facebookFetch = vi.fn<typeof fetch>();
    const reserveBatch = vi.fn(async () => []);
    const selectSocialCopyForPublishImpl = vi.fn(async () => null);
    await expect(runImpl({
      env: { FB_PAGE_ID: 'pid', FB_PAGE_ACCESS_TOKEN: 'tok' }, now: NOW, repoRoot: tmp,
      corpusFetchImpl: snapshotFetch(mode), fetchImpl: facebookFetch, log: () => {}, warn: () => {},
      socialPublishReservations: { ...allowAllSocialPublishReservations, reserveBatch },
      selectSocialCopyForPublishImpl,
    })).rejects.toMatchObject({ code: 'FB_ARTICLE_CORPUS_SOURCE' });
    expect(facebookFetch).not.toHaveBeenCalled();
    expect(reserveBatch).not.toHaveBeenCalled();
    expect(selectSocialCopyForPublishImpl).not.toHaveBeenCalled();
    expect(loadPosted(tmp).posted.map(({ id }) => id)).toEqual(['a2']);
  });

  it('DRY_RUN: no fetch, payloads for recent unposted articles', async () => {
    const tmp = setupRepo({ articles: [{ id: 'a1', date: '2026-06-12' }, { id: 'a2', date: '2026-06-01' }] });
    const fetchSpy = vi.fn<typeof fetch>();
    const result = await run({
      env: { DRY_RUN: '1', FB_ARTICLE_MAX_AGE_DAYS: '2', FB_PAGE_ID: 'pid', FB_PAGE_ACCESS_TOKEN: 'tok' },
      now: NOW,
      repoRoot: tmp,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      log: () => {},
      warn: () => {},
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.dryRun).toBe(true);
    // a2 is older than the 2-day window → excluded.
    expect(result.payloads.map((p) => p.articleId)).toEqual(['a1']);
    expect(result.payloads[0].url).toBe('https://frontaliereticino.ch/articoli-frontaliere/a1-slug/');
    // Ledger untouched in dry-run.
    expect(loadPosted(tmp).posted).toHaveLength(0);
  });

  it('real run: posts each article (preflight + rescrape + feed) and updates the ledger', async () => {
    const tmp = setupRepo({ articles: [{ id: 'a1', date: '2026-06-12' }] });
    const fetchSpy = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      // Pre-flight HEAD probe of the landing page → live (2xx).
      if (init?.method === 'HEAD') return new Response(null, { status: 200 });
      if (u.includes('scrape=true')) return new Response(JSON.stringify({ scraped: true }), { status: 200 });
      expect(init?.method).toBe('POST');
      return new Response(JSON.stringify({ id: 'pid_post_1' }), { status: 200 });
    });
    const result = await run({
      env: { FB_ARTICLE_MAX_AGE_DAYS: '2', FB_PAGE_ID: 'pid', FB_PAGE_ACCESS_TOKEN: 'tok' },
      now: NOW,
      repoRoot: tmp,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      log: () => {},
      warn: () => {},
    });
    expect(result.posted).toBe(1);
    expect(result.ok).toBe(true);
    // pre-flight HEAD + OG rescrape + /feed POST = 3 calls.
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    const ledger = loadPosted(tmp);
    expect(ledger.posted).toHaveLength(1);
    expect(ledger.posted[0].id).toBe('a1');
    expect(ledger.posted[0].fbPostId).toBe('pid_post_1');
  });

  it('keeps the reservation and does not replay a Facebook feed POST after HTTP 5xx', async () => {
    const tmp = setupRepo({ articles: [{ id: 'a1', date: '2026-06-12' }] });
    const feedCalls: string[] = [];
    const fetchSpy = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const requestUrl = String(url);
      if (init?.method === 'HEAD') return new Response(null, { status: 200 });
      if (requestUrl.includes('scrape=true')) return new Response(JSON.stringify({ scraped: true }), { status: 200 });
      feedCalls.push(requestUrl);
      return new Response(JSON.stringify({ error: { code: 2, message: 'temporary service issue' } }), { status: 503 });
    });
    const reservationCalls: string[] = [];
    const socialPublishReservations = {
      reserveBatch: async ({ reservations }: { reservations: Array<{ key: string }> }) => (
        reservations.map(({ key }) => { reservationCalls.push('reserved'); return { key, allowed: true, reason: null }; })
      ),
      markPublished: async () => { reservationCalls.push('published'); return true; },
      release: async () => { reservationCalls.push('released'); return true; },
    };
    const result = await runImpl({
      env: { FB_ARTICLE_MAX_AGE_DAYS: '2', FB_PAGE_ID: 'pid', FB_PAGE_ACCESS_TOKEN: 'tok' },
      now: NOW,
      repoRoot: tmp,
      loadArticlesImpl: () => loadArticles(tmp),
      fetchImpl: fetchSpy as unknown as typeof fetch,
      socialPublishReservations,
      log: () => {},
      warn: () => {},
    });

    expect(result.posted).toBe(0);
    expect(feedCalls).toHaveLength(1);
    expect(reservationCalls).toEqual(['reserved']);
    expect(loadPosted(tmp).posted).toHaveLength(0);
  });

  it('releases the reservation after an explicit HTTP 4xx with an unreadable body', async () => {
    const tmp = setupRepo({ articles: [{ id: 'a1', date: '2026-06-12' }] });
    const reservationCalls: string[] = [];
    const socialPublishReservations = {
      reserveBatch: async ({ reservations }: { reservations: Array<{ key: string }> }) => (
        reservations.map(({ key }) => { reservationCalls.push('reserved'); return { key, allowed: true, reason: null }; })
      ),
      markPublished: async () => { reservationCalls.push('published'); return true; },
      release: async () => { reservationCalls.push('released'); return true; },
    };
    const fetchSpy = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const requestUrl = String(url);
      if (init?.method === 'HEAD') return new Response(null, { status: 200 });
      if (requestUrl.includes('scrape=true')) return new Response(JSON.stringify({ scraped: true }), { status: 200 });
      return new Response('not-json', { status: 429 });
    });
    const result = await runImpl({
      env: { FB_ARTICLE_MAX_AGE_DAYS: '2', FB_PAGE_ID: 'pid', FB_PAGE_ACCESS_TOKEN: 'tok' },
      now: NOW,
      repoRoot: tmp,
      loadArticlesImpl: () => loadArticles(tmp),
      fetchImpl: fetchSpy as unknown as typeof fetch,
      socialPublishReservations,
      log: () => {},
      warn: () => {},
    });

    expect(result.posted).toBe(0);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(reservationCalls).toEqual(['reserved', 'released']);
  });

  it('carries the selected Codex copy variant into the Facebook link attribution', async () => {
    const tmp = setupRepo({ articles: [{ id: 'a1', date: '2026-06-12' }] });
    let postedLink = '';
    const fetchSpy = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (init?.method === 'HEAD') return new Response(null, { status: 200 });
      if (u.includes('scrape=true')) return new Response(JSON.stringify({ scraped: true }), { status: 200 });
      if (init?.body instanceof URLSearchParams) postedLink = init.body.get('link') || '';
      return new Response(JSON.stringify({ id: 'pid_post_1' }), { status: 200 });
    });
    const socialCopyPack = {
      promptVersion: 'frontaliere-social-copy-v1',
      packId: '0123456789abcdef',
      channels: {
        facebook: {
          article: [
            { id: 'facebook-article-one', hook: 'Una novità sul lavoro', cta: 'Leggi l’approfondimento' },
            { id: 'facebook-article-two', hook: 'Un tema da conoscere', cta: 'Scopri i dettagli' },
            { id: 'facebook-article-three', hook: 'Uno spunto per oggi', cta: 'Apri la guida' },
          ],
        },
      },
    };
    const result = await run({
      env: { FB_ARTICLE_MAX_AGE_DAYS: '2', FB_PAGE_ID: 'pid', FB_PAGE_ACCESS_TOKEN: 'tok' },
      now: NOW,
      repoRoot: tmp,
      socialCopyPack,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      log: () => {},
      warn: () => {},
    });
    expect(result.posted).toBe(1);
    expect(new URL(postedLink).searchParams.get('utm_content')).toMatch(
      /^a1--cp0123456789abcdef-article\.facebook-article-/,
    );
  });

  it('skips the post when the landing page is not live yet (HEAD 4xx)', async () => {
    const tmp = setupRepo({ articles: [{ id: 'a1', date: '2026-06-12' }] });
    const socialCopy = { copyAssignmentMode: 'firebase-balanced', copyAssignment: { assignmentKey: 'a1' } };
    const release = vi.fn(async () => true);
    const fetchSpy = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'HEAD') return new Response(null, { status: 404 });
      return new Response(JSON.stringify({ id: 'pid_post_1' }), { status: 200 });
    });
    const result = await run({
      env: { FB_ARTICLE_MAX_AGE_DAYS: '2', FB_PAGE_ID: 'pid', FB_PAGE_ACCESS_TOKEN: 'tok' },
      now: NOW,
      repoRoot: tmp,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      selectSocialCopyForPublishImpl: async () => socialCopy,
      releaseSocialCopyAssignmentImpl: release,
      log: () => {},
      warn: () => {},
    });
    expect(result.posted).toBe(0);
    expect(result.skipped).toBe(1);
    // a 4xx landing short-circuits before any rescrape/feed POST.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(loadPosted(tmp).posted).toHaveLength(0);
    expect(release).toHaveBeenCalledWith(socialCopy.copyAssignment);
  });

  it('does not re-post an article already in the ledger', async () => {
    const tmp = setupRepo({ articles: [{ id: 'a1', date: '2026-06-12' }], posted: ['a1'] });
    const fetchSpy = vi.fn<typeof fetch>();
    const result = await run({
      env: { FB_ARTICLE_MAX_AGE_DAYS: '2', FB_PAGE_ID: 'pid', FB_PAGE_ACCESS_TOKEN: 'tok' },
      now: NOW,
      repoRoot: tmp,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      log: () => {},
      warn: () => {},
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.posted).toBe(0);
  });

  it('soft-fails when credentials are missing (no fetch, ok=false)', async () => {
    const tmp = setupRepo({ articles: [{ id: 'a1', date: '2026-06-12' }] });
    const fetchSpy = vi.fn<typeof fetch>();
    const warns: string[] = [];
    const socialCopy = { copyAssignmentMode: 'firebase-balanced', copyAssignment: { assignmentKey: 'a1' } };
    const release = vi.fn(async () => true);
    const result = await run({
      env: { FB_ARTICLE_MAX_AGE_DAYS: '2' }, // no creds
      now: NOW,
      repoRoot: tmp,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      selectSocialCopyForPublishImpl: async () => socialCopy,
      releaseSocialCopyAssignmentImpl: release,
      log: () => {},
      warn: (...a) => warns.push(a.join(' ')),
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(warns.some((w) => w.toLowerCase().includes('missing'))).toBe(true);
    expect(release).toHaveBeenCalledWith(socialCopy.copyAssignment);
  });

  it('continues releasing all article reservations after one Firebase release fails', async () => {
    const tmp = setupRepo({ articles: [
      { id: 'a1', date: '2026-06-12' },
      { id: 'a2', date: '2026-06-12' },
    ] });
    const release = vi.fn(async (assignment: object) => {
      const assignmentKey = (assignment as { assignmentKey: string }).assignmentKey;
      if (assignmentKey === 'a1') throw new Error('temporary Firestore error');
      return true;
    });
    const warns: string[] = [];
    const result = await run({
      env: { FB_ARTICLE_MAX_AGE_DAYS: '2' },
      now: NOW,
      repoRoot: tmp,
      selectSocialCopyForPublishImpl: async (options: object) => {
        const assignmentKey = (options as { assignmentKey: string }).assignmentKey;
        return {
          copyAssignmentMode: 'firebase-balanced',
          copyAssignment: { assignmentKey },
        };
      },
      releaseSocialCopyAssignmentImpl: release,
      log: () => {},
      warn: (...args) => warns.push(args.join(' ')),
    });

    expect(result.ok).toBe(false);
    expect(release).toHaveBeenCalledTimes(2);
    expect(release.mock.calls.map(([assignment]) => (assignment as { assignmentKey: string }).assignmentKey))
      .toEqual(['a1', 'a2']);
    expect(warns.join('\n')).toContain('temporary Firestore error');
  });

  it('exits gracefully when no recent articles exist', async () => {
    const tmp = setupRepo({ articles: [{ id: 'old', date: '2026-01-01' }] });
    const fetchSpy = vi.fn<typeof fetch>();
    const result = await run({
      env: { DRY_RUN: '1', FB_ARTICLE_MAX_AGE_DAYS: '2' },
      now: NOW,
      repoRoot: tmp,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      log: () => {},
      warn: () => {},
    });
    expect(result.posted).toBe(0);
    expect(result.payloads).toEqual([]);
  });
});

// Ledger file existence sanity (mirrors the jobs scheduler test).
describe('ledger path', () => {
  it('is a no-op for an empty append (no file created)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fb-art-noop-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    appendPosted(tmp, []);
    expect(existsSync(join(tmp, 'data', 'fb-posted-articles.json'))).toBe(false);
  });
});
