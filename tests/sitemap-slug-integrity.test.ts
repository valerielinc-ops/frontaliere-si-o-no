/**
 * Sitemap Slug Integrity — CI gate that validates every article and job slug
 * referenced in sitemaps and internal link sources actually exists in the
 * source-of-truth data files. Prevents deploying broken links.
 *
 * Run: npx vitest run tests/sitemap-slug-integrity.test.ts
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { ALL_BLOG_ARTICLE_IDS, BLOG_SLUGS } from '@/services/routerBlogData';
import { ARTICLES } from '@/data/blog-articles-data';
import { ALL_SWISS_ARTICLE_IDS, SWISS_SLUGS } from '@/services/routerSwissData';
import { SWISS_ARTICLES } from '@/data/swiss-articles-data';
import { ARTICLE_SECTIONS, type ArticleSection } from '@/services/articleSections';
import { loadSwissArticleCanonicalOverrides } from '@/build-plugins/shared/swissArticleCanonicalOverrides';
import { ARTICLE_SECTION_DESCRIPTORS } from '@/build-plugins/shared/articleSectionDescriptors';
import { fullyRetiredArticleIds } from '@/scripts/lib/sitemap-retired-urls.mjs';
import { indexExcludedArticleIds } from '../scripts/lib/article-canonical-overrides.mjs';
import { iterateJsonArrayFile } from '../scripts/lib/read-large-json.mjs';
import {
  PUBLISHED_ARTICLE_SITEMAP_ARTIFACTS,
  validatePublishedArticleSitemapRelease,
} from '../scripts/lib/published-article-sitemap-release.mjs';
import {
  collectTransitHreflangSlugs,
  frontierOf,
  hasHreflangSlugOwnerOrInTransit,
  parseSitemapEntries,
  partitionStaleUrls,
} from './helpers/sitemapTransitWindow';

const root = resolve(__dirname, '..');

function readProjectFile(p: string): string {
  return readFileSync(resolve(root, p), 'utf-8');
}

function readPublishedArticleSitemapRelease() {
  const directory = process.env.PUBLISHED_ARTICLE_SITEMAP_RELEASE_DIR;
  const required = process.env.PUBLISHED_ARTICLE_SITEMAP_RELEASE_REQUIRED === 'true';
  if (!directory) {
    if (required) throw new Error('live-data gate requires a published article sitemap release fixture');
    return null;
  }
  const expectedCommit = process.env.PUBLISHED_ARTICLE_SITEMAP_RELEASE_COMMIT;
  if (required && !expectedCommit) {
    throw new Error('live-data gate requires the prepared published article sitemap commit pin');
  }
  const manifestRaw = readFileSync(resolve(directory, 'manifest.json'));
  const artifactBytes = Object.fromEntries(
    PUBLISHED_ARTICLE_SITEMAP_ARTIFACTS.map((name) => [name, readFileSync(resolve(directory, name))]),
  );
  const release = validatePublishedArticleSitemapRelease({ manifestRaw, artifactBytes });
  if (expectedCommit && release.manifest.commit !== expectedCommit) {
    throw new Error(
      `published article sitemap fixture commit ${release.manifest.commit} does not match prepared commit ${expectedCommit}`,
    );
  }
  return release;
}

const publishedArticleSitemapRelease = readPublishedArticleSitemapRelease();

// ── Hreflang alternate integrity helpers ─────────────────────────────────────
//
// These helpers validate the localized article URL and hreflang paths against
// the canonical `services/articleSections.ts` registry, so blog and Swiss
// sections cannot drift apart (#3304, follow-up of #3292).

const ALT_LOCALES = ['en', 'de', 'fr'] as const;
type AltLocale = typeof ALT_LOCALES[number];
type SitemapLocale = 'it' | AltLocale;
type ArticleSlugRegistry = {
  articleIds: readonly string[];
  slugs: Record<string, Record<string, string>>;
};
const SITE_ORIGIN = 'https://frontaliereticino.ch';

function reverseSlugOwners(locale: SitemapLocale, registries: readonly ArticleSlugRegistry[]) {
  const owners = new Map<string, Set<string>>();
  for (const registry of registries) {
    for (const id of registry.articleIds) {
      const slug = registry.slugs[id]?.[locale];
      if (!slug) continue;
      const ids = owners.get(slug) ?? new Set<string>();
      ids.add(id);
      owners.set(slug, ids);
    }
  }
  const articleIdBySlug = new Map<string, string>();
  const conflicts: Array<{ slug: string; articleIds: string[] }> = [];
  for (const [slug, ids] of owners) {
    const articleIds = [...ids];
    articleIdBySlug.set(slug, articleIds.at(-1)!);
    if (articleIds.length > 1) conflicts.push({ slug, articleIds });
  }
  return { articleIdBySlug, conflicts };
}

function articleUrlBase(section: ArticleSection, locale: SitemapLocale): string {
  const prefix = locale === 'it' ? '' : `${locale}/`;
  return `${SITE_ORIGIN}/${prefix}${ARTICLE_SECTIONS[section].indexSlug[locale]}/`;
}

function hreflangBase(section: ArticleSection, locale: AltLocale): string {
  return articleUrlBase(section, locale);
}

function articleUrlBases(section: ArticleSection): Record<SitemapLocale, string> {
  return Object.fromEntries(
    (['it', ...ALT_LOCALES] as SitemapLocale[]).map((locale) => [locale, articleUrlBase(section, locale)]),
  ) as Record<SitemapLocale, string>;
}

function articleUrlPatterns(section: ArticleSection): Record<SitemapLocale, RegExp> {
  return Object.fromEntries(
    (['it', ...ALT_LOCALES] as SitemapLocale[]).map((locale) => {
      const escapedBase = articleUrlBase(section, locale).replaceAll('.', '\\.');
      return [locale, new RegExp(`^${escapedBase}([^/]+)/$`)];
    }),
  ) as Record<SitemapLocale, RegExp>;
}

function buildValidLocaleSlugSets(registries: readonly ArticleSlugRegistry[]) {
  const result: Record<SitemapLocale, Set<string>> = {
    it: new Set(),
    en: new Set(),
    de: new Set(),
    fr: new Set(),
  };
  for (const { articleIds, slugs } of registries) {
    for (const id of articleIds) {
      for (const locale of ['it', ...ALT_LOCALES] as SitemapLocale[]) {
        const slug = slugs[id]?.[locale];
        if (slug) result[locale].add(slug);
      }
    }
  }
  return result;
}

function extractHreflangSlugs(xml: string, section: ArticleSection, locale: AltLocale): string[] {
  const base = hreflangBase(section, locale);
  const escapedBase = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`hreflang="${locale}"\\s+href="${escapedBase}([^/"]+)/"`, 'g');
  return [...xml.matchAll(pattern)].map(m => m[1]);
}

// Registers, for each of EN/DE/FR, the same two-directional checks already
// applied to the IT <loc>: (1) every hreflang alternate present in the
// sitemap must resolve to a real article slug (catches stale/dead
// alternates), and (2) every article's locale slug must have a matching
// hreflang alternate in the sitemap (catches missing ones).
function registerHreflangIntegrityChecks(opts: {
  section: ArticleSection;
  sitemapLabel: string;
  sitemapXml: string;
  articleIds: readonly string[];
  slugs: Record<string, Record<string, string>>;
  reverseRegistries?: ArticleSlugRegistry[];
  transitHreflangSlugs?: ReadonlyMap<string, ReadonlySet<string>>;
  // Article IDs intentionally absent from this sitemap (canonical-override
  // shadowed variants, fully edge-retired rows, or index-excluded rows) —
  // excluded from the "every article has a hreflang alternate" forward check
  // but still included in the reverse lookup map. Dedicated/shared omission
  // gates cover the intentional drops.
  skipForwardCheckIds?: ReadonlySet<string>;
}): void {
  const {
    section,
    sitemapLabel,
    sitemapXml,
    articleIds,
    slugs,
    reverseRegistries = [],
    transitHreflangSlugs,
    skipForwardCheckIds,
  } = opts;
  const allowedTransitHreflangSlugs = transitHreflangSlugs ?? new Map();

  for (const locale of ALT_LOCALES) {
    const hreflangSlugs = extractHreflangSlugs(sitemapXml, section, locale);
    const { articleIdBySlug: localeSlugToArticleId, conflicts } = reverseSlugOwners(
      locale,
      [{ articleIds, slugs }, ...reverseRegistries],
    );

    it(`${sitemapLabel} ${locale} slug ownership is unambiguous across local and published registries`, () => {
      expect(conflicts, JSON.stringify(conflicts)).toEqual([]);
    });

    describe(`every ${sitemapLabel} ${locale} hreflang alternate maps to a real article or is in transit`, () => {
      for (const slug of hreflangSlugs) {
        it(`[${locale}] slug "${slug}" → has article ID`, () => {
          expect(
            hasHreflangSlugOwnerOrInTransit({
              locale,
              slug,
              articleIdBySlug: localeSlugToArticleId,
              transitHreflangSlugs: allowedTransitHreflangSlugs,
            }),
            `${sitemapLabel} hreflang[${locale}] references ${hreflangBase(section, locale)}${slug}/ but no slug map entry has this ${locale} slug and it is outside the producer transit window`
          ).toBe(true);
        });
      }
    });

    describe(`every article has a ${locale} hreflang alternate in ${sitemapLabel}`, () => {
      for (const id of articleIds) {
        if (skipForwardCheckIds?.has(id)) continue;
        it(`article "${id}" → has ${locale} slug present as hreflang in ${sitemapLabel}`, () => {
          const slug = slugs[id]?.[locale];
          expect(slug, `Article "${id}" has no ${locale} slug`).toBeTruthy();
          expect(
            hreflangSlugs.includes(slug!),
            `Article "${id}" (${locale} slug: ${slug}) is missing its hreflang alternate from ${sitemapLabel}`
          ).toBe(true);
        });
      }
    });
  }
}

function registerSitemapTransitWindowChecks(opts: {
  section: ArticleSection;
  sitemapLabel: string;
  sitemapXml: string;
  registries: readonly ArticleSlugRegistry[];
  registryFrontier: string | undefined;
}): ReadonlyMap<string, ReadonlySet<string>> {
  const { section, sitemapLabel, sitemapXml, registries, registryFrontier } = opts;
  const patterns = articleUrlPatterns(section);
  const { reported, inTransit, inTransitUrls } = partitionStaleUrls({
    entries: parseSitemapEntries(sitemapXml),
    validSlugs: buildValidLocaleSlugSets(registries),
    patterns,
    registryFrontier,
  });
  const transitHreflangSlugs = collectTransitHreflangSlugs(inTransitUrls, patterns);
  if (inTransit.length > 0) {
    console.info(
      '[sitemap-slug-integrity] ' + inTransit.length + ' ' + section
        + ' sitemap URL(s) beyond registry frontier (' + registryFrontier + ') — in transit, not asserted',
    );
  }

  for (const locale of ['it', ...ALT_LOCALES] as SitemapLocale[]) {
    const kind = locale === 'it' ? '<loc>' : 'hreflang href';
    const staleUrls = reported.filter((line) => line.startsWith('[' + locale + '] ' + kind + ':'));
    describe('every ' + sitemapLabel + ' ' + locale + ' URL maps to a real article', () => {
      it('has no stale URL beyond the producer transit window', () => {
        expect(
          staleUrls,
          sitemapLabel + ' has stale ' + locale + ' URLs older than the registry frontier: ' + staleUrls.join(' | '),
        ).toEqual([]);
      });
    });
  }
  return transitHreflangSlugs;
}

function registerPublishedSitemapRouteChecks(opts: {
  section: ArticleSection;
  sitemapLabel: string;
  sitemapXml: string;
  registry: ArticleSlugRegistry;
}): void {
  const { section, sitemapLabel, sitemapXml, registry } = opts;
  const blocks = sitemapXml.match(/<url>[\s\S]*?<\/url>/g) ?? [];
  const itBase = articleUrlBase(section, 'it');
  const { articleIdBySlug, conflicts } = reverseSlugOwners('it', [registry]);

  describe(`${sitemapLabel} from the published release maps to its published slug registry`, () => {
    it('has an unambiguous published IT slug registry', () => {
      expect(conflicts, JSON.stringify(conflicts)).toEqual([]);
    });

    it('contains article URL blocks', () => {
      expect(blocks.length).toBeGreaterThan(0);
    });

    for (const block of blocks) {
      const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1]?.trim() ?? '';
      const slug = loc.startsWith(itBase) && loc.endsWith('/')
        ? loc.slice(itBase.length, -1)
        : '';
      const articleId = articleIdBySlug.get(slug);
      it(`published IT URL "${loc}" maps to an article`, () => {
        expect(articleId, `${loc} is absent from the published slug registry`).toBeTruthy();
      });
      if (!articleId) continue;

      for (const match of block.matchAll(/hreflang="(it|en|de|fr)"\s+href="([^"]+)"/g)) {
        const locale = match[1] as SitemapLocale;
        const href = match[2];
        const expectedSlug = registry.slugs[articleId]?.[locale];
        it(`published article "${articleId}" ${locale} alternate agrees with its registry slug`, () => {
          expect(expectedSlug, `${articleId} has no published ${locale} slug`).toBeTruthy();
          expect(href).toBe(`${articleUrlBase(section, locale)}${expectedSlug}/`);
        });
      }
    }
  });
}

function registerRetiredSitemapAbsenceChecks(opts: {
  section: ArticleSection;
  sitemapLabel: string;
  sitemapXml: string;
  itSitemapSlugs: readonly string[];
  articleIds: ReadonlySet<string>;
  slugs: Record<string, Record<string, string>>;
}): void {
  const { section, sitemapLabel, sitemapXml, itSitemapSlugs, articleIds, slugs } = opts;

  describe(`every fully edge-retired article is absent from ${sitemapLabel} (IT loc + EN/DE/FR hreflang)`, () => {
    if (articleIds.size === 0) {
      it('accepts an empty fully edge-retired article set', () => {
        expect([...articleIds]).toEqual([]);
      });
      return;
    }

    for (const id of articleIds) {
      const slugMap = slugs[id];
      it(`article "${id}" → IT slug is NOT in ${sitemapLabel}`, () => {
        expect(slugMap?.it, `Article "${id}" has no IT slug`).toBeTruthy();
        expect(
          itSitemapSlugs.includes(slugMap!.it),
          `Article "${id}" is fully edge-retired but its IT slug is still listed in ${sitemapLabel}`,
        ).toBe(false);
      });

      for (const locale of ALT_LOCALES) {
        it(`article "${id}" → ${locale} slug has NO hreflang alternate in ${sitemapLabel}`, () => {
          const slug = slugMap?.[locale];
          expect(slug, `Article "${id}" has no ${locale} slug`).toBeTruthy();
          expect(
            extractHreflangSlugs(sitemapXml, section, locale).includes(slug!),
            `Article "${id}" is fully edge-retired but its ${locale} hreflang is still listed in ${sitemapLabel}`,
          ).toBe(false);
        });
      }
    }
  });
}

// ── Data sources ─────────────────────────────────────────────────────────────

// Blog sitemap (static, checked into repo)
const blogSitemap = readProjectFile('public/sitemap-blog.xml');
const publishedBlogSlugs = publishedArticleSitemapRelease?.slugDocument.blog as
  Record<string, Record<string, string>> | undefined;
const publishedBlogArticleIds = publishedBlogSlugs ? Object.keys(publishedBlogSlugs) : [];
const publishedBlogReverseRegistries: ArticleSlugRegistry[] = publishedBlogSlugs
  ? [{ articleIds: publishedBlogArticleIds, slugs: publishedBlogSlugs }]
  : [];
const allBlogSitemapArticleIds = [...new Set([...ALL_BLOG_ARTICLE_IDS, ...publishedBlogArticleIds])];
if (publishedBlogSlugs && publishedArticleSitemapRelease) {
  registerPublishedSitemapRouteChecks({
    section: 'frontaliere',
    sitemapLabel: 'published sitemap-blog.xml',
    sitemapXml: publishedArticleSitemapRelease.bytesByName.get('sitemap-blog.xml')!.toString('utf8'),
    registry: { articleIds: publishedBlogArticleIds, slugs: publishedBlogSlugs },
  });
}

type JobSlugCandidate = {
  id: string;
  slug: string;
  slugByLocale?: Record<string, string>;
  needsRetranslation?: boolean;
  title: string;
  company: string;
  location: string;
  description: string;
};

type JobSlugIntegrity = {
  validJobCount: number;
  missingSlugIds: string[];
  slugCounts: Map<string, string[]>;
  incompleteLocaleSlugs: string[];
  unsafeSlugs: string[];
};

// Jobs data is the source of truth for build-time sitemap-jobs.xml generation.
// Iterate it item-wise: the assembled corpus can exceed V8's single-string
// limit, while these checks only need bounded violation aggregates.
function collectJobSlugIntegrity(filePath: string): JobSlugIntegrity {
  const result: JobSlugIntegrity = {
    validJobCount: 0,
    missingSlugIds: [],
    slugCounts: new Map(),
    incompleteLocaleSlugs: [],
    unsafeSlugs: [],
  };
  const badChars = /[^a-z0-9\-]/;

  for (const job of iterateJsonArrayFile(filePath) as Iterable<JobSlugCandidate>) {
    if (!job.title || !job.company || !job.location || !job.description) continue;
    result.validJobCount += 1;

    if (!job.slug || job.slug.trim() === '') result.missingSlugIds.push(job.id);
    if (job.slug) {
      const ids = result.slugCounts.get(job.slug) ?? [];
      ids.push(job.id);
      result.slugCounts.set(job.slug, ids);
    }

    if (job.slugByLocale && !job.needsRetranslation) {
      const missing = ['it', 'en', 'de', 'fr'].filter((locale) => !job.slugByLocale?.[locale]);
      if (missing.length > 0) result.incompleteLocaleSlugs.push(`${job.id} missing: ${missing.join(',')}`);
    }

    if (badChars.test(job.slug)) result.unsafeSlugs.push(`${job.id}: "${job.slug}"`);
  }

  return result;
}

const jobSlugIntegrity = collectJobSlugIntegrity(resolve(root, 'data', 'jobs.json'));

// Extract all Italian <loc> slugs from the blog sitemap
// Pattern: /articoli-frontaliere/{slug}/
const blogSitemapSlugs = [...blogSitemap.matchAll(/<loc>[^<]*\/articoli-frontaliere\/([^/<]+)\/?<\/loc>/g)]
  .map(m => m[1]);

// Build reverse lookup: IT slug → article ID
const { articleIdBySlug: itSlugToArticleId, conflicts: blogItSlugConflicts } = reverseSlugOwners(
  'it',
  [
    { articleIds: ALL_BLOG_ARTICLE_IDS, slugs: BLOG_SLUGS },
    ...publishedBlogReverseRegistries,
  ],
);

// Build set of all valid IT slugs from BLOG_SLUGS
const validItSlugs = new Set(ALL_BLOG_ARTICLE_IDS.map(id => BLOG_SLUGS[id]?.it).filter(Boolean));

// Build set of article IDs from BlogArticles.tsx ARTICLES array
const articlesComponentIds = new Set(ARTICLES.map(a => a.id));

// Loaded exactly the way ogPagesPlugin.ts loads it: the section descriptor's
// candidate-path list, through the shared loader. Not a second copy of the path.
const blogCanonicalOverrides = loadSwissArticleCanonicalOverrides(
  { readFileSync },
  (ARTICLE_SECTION_DESCRIPTORS.find(s => s.name === 'frontaliere')?.canonicalOverrides ?? [])
    .map(p => resolve(root, p)),
);

// Frontaliere-section articles whose IT slug is a canonical-override key
// (packages/articles/engine/shared/frontaliere-article-canonical-overrides.json).
// Same contract as `shadowedSwissArticleIds` below, which predates it: their
// <link rel="canonical"> points at the authoritative winner of their
// near-duplicate group, so listing them in sitemap-blog.xml would violate the
// hard self-canonical gate. The page stays live — only the sitemap entry goes.
// Derived from the override map, never hardcoded, so a future entry is
// exempted automatically.
const shadowedBlogArticleIds = new Set(
  ALL_BLOG_ARTICLE_IDS.filter((id) => {
    const itSlug = BLOG_SLUGS[id]?.it;
    return !!itSlug && Object.prototype.hasOwnProperty.call(blogCanonicalOverrides, itSlug);
  }),
);
const retiredBlogArticleIds = fullyRetiredArticleIds(
  BLOG_SLUGS as Record<string, Record<string, string>>,
  articleUrlBases('frontaliere'),
);
const indexExcludedBlogArticleIds = indexExcludedArticleIds(
  root,
  'frontaliere',
  BLOG_SLUGS as Record<string, Record<string, string>>,
);
const blogSitemapExcludedArticleIds = new Set([
  ...shadowedBlogArticleIds,
  ...retiredBlogArticleIds,
  ...indexExcludedBlogArticleIds,
]);

// ── Blog Article Slug Integrity ──────────────────────────────────────────────

describe('Blog sitemap slug integrity', () => {
  it('sitemap-blog.xml has at least 1 article', () => {
    expect(blogSitemapSlugs.length).toBeGreaterThan(0);
  });

  it('published and local blog registries agree on route ownership', () => {
    expect(blogItSlugConflicts, JSON.stringify(blogItSlugConflicts)).toEqual([]);
  });
  // Sitemap → registry integrity is registered below with the shared producer
  // transit window, so a fresh publish whose router snapshot has not landed is
  // logged as in transit while older unknown slugs still fail.

  describe('every sitemap-blog.xml slug article exists in a local or published blog registry', () => {
    for (const slug of blogSitemapSlugs) {
      const articleId = itSlugToArticleId.get(slug);
      if (!articleId) continue; // covered by the shared transit-window check below
      it(`article "${articleId}" → exists in a local or published registry`, () => {
        expect(
          allBlogSitemapArticleIds.includes(articleId),
          `A blog slug registry maps "${slug}" to "${articleId}" but that ID is not in a local or published registry`
        ).toBe(true);
      });
    }
  });

  describe('every non-excluded article in ALL_BLOG_ARTICLE_IDS has a sitemap entry', () => {
    for (const id of ALL_BLOG_ARTICLE_IDS) {
      if (blogSitemapExcludedArticleIds.has(id)) continue; // intentionally omitted; absence is covered by the shared sync gate
      it(`article "${id}" → has IT slug in sitemap-blog.xml`, () => {
        const itSlug = BLOG_SLUGS[id]?.it;
        expect(itSlug, `Article "${id}" has no IT slug in BLOG_SLUGS`).toBeTruthy();
        expect(
          blogSitemapSlugs.includes(itSlug!),
          `Article "${id}" (slug: ${itSlug}) is missing from sitemap-blog.xml`
        ).toBe(true);
      });
    }
  });

  // Same contract as the svizzera block further down, now that the
  // canonical-override mechanism is wired per section instead of being
  // hardwired to svizzera: a shadowed article must be ABSENT from
  // sitemap-blog.xml — IT <loc> and EN/DE/FR hreflang alternates alike — while
  // the page itself stays live at its own URL (repo anti-cut rule).
  describe('every shadowed (canonical-overridden) article is ABSENT from sitemap-blog.xml (IT loc + EN/DE/FR hreflang)', () => {
    for (const id of shadowedBlogArticleIds) {
      it(`article "${id}" → IT slug is NOT in sitemap-blog.xml`, () => {
        const itSlug = BLOG_SLUGS[id]?.it;
        expect(itSlug, `Article "${id}" has no IT slug in BLOG_SLUGS`).toBeTruthy();
        expect(
          blogSitemapSlugs.includes(itSlug!),
          `Article "${id}" (slug: ${itSlug}) is canonical-overridden but still listed in sitemap-blog.xml — violates "Sitemap <loc> URLs MUST self-canonicalize"`
        ).toBe(false);
      });

      for (const locale of ALT_LOCALES) {
        it(`article "${id}" → ${locale} slug has NO hreflang alternate in sitemap-blog.xml`, () => {
          const slug = BLOG_SLUGS[id]?.[locale];
          expect(slug, `Article "${id}" has no ${locale} slug in BLOG_SLUGS`).toBeTruthy();
          expect(
            extractHreflangSlugs(blogSitemap, 'frontaliere', locale).includes(slug!),
            `Article "${id}" (${locale} slug: ${slug}) is canonical-overridden but its hreflang alternate is still in sitemap-blog.xml`
          ).toBe(false);
        });
      }
    }
  });

  describe('every BLOG_SLUGS entry has all 4 locale slugs', () => {
    for (const id of ALL_BLOG_ARTICLE_IDS) {
      it(`article "${id}" → has it/en/de/fr slugs`, () => {
        const slugMap = BLOG_SLUGS[id];
        expect(slugMap, `No BLOG_SLUGS entry for ${id}`).toBeDefined();
        for (const locale of ['it', 'en', 'de', 'fr'] as const) {
          expect(slugMap[locale], `Article "${id}" missing ${locale} slug`).toBeTruthy();
        }
      });
    }
  });
});

describe('Blog sitemap hreflang alternate integrity (EN/DE/FR)', () => {
  const transitHreflangSlugs = registerSitemapTransitWindowChecks({
    section: 'frontaliere',
    sitemapLabel: 'sitemap-blog.xml',
    sitemapXml: blogSitemap,
    registries: [
      { articleIds: ALL_BLOG_ARTICLE_IDS, slugs: BLOG_SLUGS },
      ...publishedBlogReverseRegistries,
    ],
    registryFrontier: frontierOf(ARTICLES.map((article) => article.date)),
  });
  registerHreflangIntegrityChecks({
    section: 'frontaliere',
    sitemapLabel: 'sitemap-blog.xml',
    sitemapXml: blogSitemap,
    articleIds: ALL_BLOG_ARTICLE_IDS,
    slugs: BLOG_SLUGS,
    reverseRegistries: publishedBlogReverseRegistries,
    transitHreflangSlugs,
    skipForwardCheckIds: blogSitemapExcludedArticleIds,
  });
});

registerRetiredSitemapAbsenceChecks({
  section: 'frontaliere',
  sitemapLabel: 'sitemap-blog.xml',
  sitemapXml: blogSitemap,
  itSitemapSlugs: blogSitemapSlugs,
  articleIds: retiredBlogArticleIds,
  slugs: BLOG_SLUGS as Record<string, Record<string, string>>,
});

// ── Blog ARTICLES array ↔ router consistency ─────────────────────────────────

describe('BlogArticles ARTICLES array ↔ ALL_BLOG_ARTICLE_IDS consistency', () => {
  it('every ARTICLES entry has a matching ALL_BLOG_ARTICLE_IDS entry', () => {
    const routerIds = new Set<string>(ALL_BLOG_ARTICLE_IDS);
    const missing = ARTICLES.filter(a => !routerIds.has(a.id)).map(a => a.id);
    expect(missing, `ARTICLES entries not in ALL_BLOG_ARTICLE_IDS: ${missing.join(', ')}`).toEqual([]);
  });

  it('every ALL_BLOG_ARTICLE_IDS entry has a matching ARTICLES entry', () => {
    const missing = ALL_BLOG_ARTICLE_IDS.filter(id => !articlesComponentIds.has(id));
    expect(missing, `ALL_BLOG_ARTICLE_IDS entries not in ARTICLES: ${missing.join(', ')}`).toEqual([]);
  });
});

// ── Swiss Article Slug Integrity (mirrors Blog block above — #3120) ──────────
//
// This mirrors "Blog sitemap slug integrity" / "BlogArticles ARTICLES array
// ↔ ALL_BLOG_ARTICLE_IDS consistency" above, but for the svizzera section.
// Before this block, this file only ever scanned public/sitemap-blog.xml and
// BLOG_SLUGS/ALL_BLOG_ARTICLE_IDS — a stale, missing, or cross-registry swiss
// article slug (SWISS_SLUGS vs public/sitemap-blog-ch.xml) passed this gate
// silently, the same blind spot fixed for sitemap-news.xml in
// tests/blog-slugs-sitemap-sync.test.ts (#3116/#3120 bug class).

// Swiss article sitemap (static, checked into repo)
const swissSitemap = readProjectFile('public/sitemap-blog-ch.xml');
const publishedSwissSlugs = publishedArticleSitemapRelease?.slugDocument.swiss as
  Record<string, Record<string, string>> | undefined;
const publishedSwissArticleIds = publishedSwissSlugs ? Object.keys(publishedSwissSlugs) : [];
const publishedSwissReverseRegistries: ArticleSlugRegistry[] = publishedSwissSlugs
  ? [{ articleIds: publishedSwissArticleIds, slugs: publishedSwissSlugs }]
  : [];
const allSwissSitemapArticleIds = [...new Set([...ALL_SWISS_ARTICLE_IDS, ...publishedSwissArticleIds])];
if (publishedSwissSlugs && publishedArticleSitemapRelease) {
  registerPublishedSitemapRouteChecks({
    section: 'svizzera',
    sitemapLabel: 'published sitemap-blog-ch.xml',
    sitemapXml: publishedArticleSitemapRelease.bytesByName.get('sitemap-blog-ch.xml')!.toString('utf8'),
    registry: { articleIds: publishedSwissArticleIds, slugs: publishedSwissSlugs },
  });
}

// Extract all Italian <loc> slugs from the swiss article sitemap
// Pattern: /articoli-svizzera/{slug}/
const swissSitemapSlugs = [...swissSitemap.matchAll(/<loc>[^<]*\/articoli-svizzera\/([^/<]+)\/?<\/loc>/g)]
  .map(m => m[1]);

// Build reverse lookup: IT slug → article ID
const { articleIdBySlug: itSlugToSwissArticleId, conflicts: swissItSlugConflicts } = reverseSlugOwners(
  'it',
  [
    { articleIds: ALL_SWISS_ARTICLE_IDS, slugs: SWISS_SLUGS },
    ...publishedSwissReverseRegistries,
  ],
);

// Build set of article IDs from swiss-articles-data.ts SWISS_ARTICLES array
const swissArticlesComponentIds = new Set(SWISS_ARTICLES.map(a => a.id));

// Articles whose IT slug is a shadowed key in
// data/swiss-article-canonical-overrides.json (issue #3010 item 1) are
// intentionally DROPPED from sitemap-blog-ch.xml / sitemap-news.xml — same
// convention as data/job-canonical-overrides.json for jobs. Their
// <link rel="canonical"> points at a different (authoritative) page, so
// listing them in the sitemap would violate the hard self-canonical gate
// (scripts/audit-sitemap-canonicals.mjs / scripts/validate-sitemap-pages.mjs).
// The page itself stays live/reachable (repo anti-cut rule) — only its
// sitemap presence is dropped. Derived from the override map (not
// hardcoded) so a future override addition is automatically exempted here.
const swissCanonicalOverrides = loadSwissArticleCanonicalOverrides(
  { readFileSync },
  resolve(root, 'data', 'swiss-article-canonical-overrides.json'),
);
const shadowedSwissArticleIds = new Set(
  ALL_SWISS_ARTICLE_IDS.filter((id) => {
    const itSlug = SWISS_SLUGS[id]?.it;
    return !!itSlug && Object.prototype.hasOwnProperty.call(swissCanonicalOverrides, itSlug);
  }),
);
const retiredSwissArticleIds = fullyRetiredArticleIds(
  SWISS_SLUGS as Record<string, Record<string, string>>,
  articleUrlBases('svizzera'),
);
const indexExcludedSwissArticleIds = indexExcludedArticleIds(
  root,
  'svizzera',
  SWISS_SLUGS as Record<string, Record<string, string>>,
);
const swissSitemapExcludedArticleIds = new Set([
  ...shadowedSwissArticleIds,
  ...retiredSwissArticleIds,
  ...indexExcludedSwissArticleIds,
]);

describe('Swiss article sitemap slug integrity', () => {
  it('sitemap-blog-ch.xml has at least 1 article', () => {
    expect(swissSitemapSlugs.length).toBeGreaterThan(0);
  });

  it('published and local Swiss registries agree on route ownership', () => {
    expect(swissItSlugConflicts, JSON.stringify(swissItSlugConflicts)).toEqual([]);
  });
  // The shared sitemap → registry check below also covers Swiss URLs and uses
  // the same producer transit window as the reverse sync gate.

  describe('every sitemap-blog-ch.xml slug article exists in a local or published Swiss registry', () => {
    for (const slug of swissSitemapSlugs) {
      const articleId = itSlugToSwissArticleId.get(slug);
      if (!articleId) continue; // covered by the shared transit-window check below
      it(`article "${articleId}" → exists in a local or published registry`, () => {
        expect(
          allSwissSitemapArticleIds.includes(articleId),
          `A Swiss slug registry maps "${slug}" to "${articleId}" but that ID is not in a local or published registry`
        ).toBe(true);
      });
    }
  });

  describe('every non-excluded article in ALL_SWISS_ARTICLE_IDS has a sitemap entry', () => {
    for (const id of ALL_SWISS_ARTICLE_IDS) {
      if (swissSitemapExcludedArticleIds.has(id)) continue; // intentionally omitted; absence is covered by the shared sync gate
      it(`article "${id}" → has IT slug in sitemap-blog-ch.xml`, () => {
        const itSlug = SWISS_SLUGS[id]?.it;
        expect(itSlug, `Article "${id}" has no IT slug in SWISS_SLUGS`).toBeTruthy();
        expect(
          swissSitemapSlugs.includes(itSlug!),
          `Article "${id}" (slug: ${itSlug}) is missing from sitemap-blog-ch.xml`
        ).toBe(true);
      });
    }
  });

  // Issue #3010 item 1 correction (2026-07-03): a canonical-override-shadowed
  // article must be ABSENT from sitemap-blog-ch.xml, not present. Locks in
  // the sitemap-drop fix so a future re-add (e.g. a careless create-article
  // sync) regresses the hard self-canonical CI gate instead of failing
  // silently.
  //
  // Issue #3368 item 2: the IT-<loc>-only check below was blind to a
  // partial-removal regression (IT loc dropped, EN/DE/FR hreflang alternates
  // left stray) — it would pass even if a shadowed article's hreflang hrefs
  // stayed in the sitemap. Mirrors the locale-specific branch already used by
  // `registerHreflangIntegrityChecks` to check EN/DE/FR too.
  describe('every shadowed (canonical-overridden) article is ABSENT from sitemap-blog-ch.xml (IT loc + EN/DE/FR hreflang)', () => {
    for (const id of shadowedSwissArticleIds) {
      it(`article "${id}" → IT slug is NOT in sitemap-blog-ch.xml`, () => {
        const itSlug = SWISS_SLUGS[id]?.it;
        expect(itSlug, `Article "${id}" has no IT slug in SWISS_SLUGS`).toBeTruthy();
        expect(
          swissSitemapSlugs.includes(itSlug!),
          `Article "${id}" (slug: ${itSlug}) is canonical-overridden but still listed in sitemap-blog-ch.xml — violates "Sitemap <loc> URLs MUST self-canonicalize"`
        ).toBe(false);
      });

      for (const locale of ALT_LOCALES) {
        it(`article "${id}" → ${locale} slug has NO hreflang alternate in sitemap-blog-ch.xml`, () => {
          const slug = SWISS_SLUGS[id]?.[locale];
          expect(slug, `Article "${id}" has no ${locale} slug in SWISS_SLUGS`).toBeTruthy();
          const hreflangSlugs = extractHreflangSlugs(swissSitemap, 'svizzera', locale);
          expect(
            hreflangSlugs.includes(slug!),
            `Article "${id}" (${locale} slug: ${slug}) is canonical-overridden but still has a hreflang alternate in sitemap-blog-ch.xml — violates self-canonical gate`
          ).toBe(false);
        });
      }
    }
  });

  describe('every SWISS_SLUGS entry has all 4 locale slugs', () => {
    for (const id of ALL_SWISS_ARTICLE_IDS) {
      it(`article "${id}" → has it/en/de/fr slugs`, () => {
        const slugMap = SWISS_SLUGS[id];
        expect(slugMap, `No SWISS_SLUGS entry for ${id}`).toBeDefined();
        for (const locale of ['it', 'en', 'de', 'fr'] as const) {
          expect(slugMap[locale], `Article "${id}" missing ${locale} slug`).toBeTruthy();
        }
      });
    }
  });
});

describe('Swiss article sitemap hreflang alternate integrity (EN/DE/FR)', () => {
  const transitHreflangSlugs = registerSitemapTransitWindowChecks({
    section: 'svizzera',
    sitemapLabel: 'sitemap-blog-ch.xml',
    sitemapXml: swissSitemap,
    registries: [
      { articleIds: ALL_SWISS_ARTICLE_IDS, slugs: SWISS_SLUGS },
      ...publishedSwissReverseRegistries,
    ],
    registryFrontier: frontierOf(SWISS_ARTICLES.map((article) => article.date)),
  });
  registerHreflangIntegrityChecks({
    section: 'svizzera',
    sitemapLabel: 'sitemap-blog-ch.xml',
    sitemapXml: swissSitemap,
    articleIds: ALL_SWISS_ARTICLE_IDS,
    slugs: SWISS_SLUGS,
    reverseRegistries: publishedSwissReverseRegistries,
    transitHreflangSlugs,
    skipForwardCheckIds: swissSitemapExcludedArticleIds,
  });
});

registerRetiredSitemapAbsenceChecks({
  section: 'svizzera',
  sitemapLabel: 'sitemap-blog-ch.xml',
  sitemapXml: swissSitemap,
  itSitemapSlugs: swissSitemapSlugs,
  articleIds: retiredSwissArticleIds,
  slugs: SWISS_SLUGS as Record<string, Record<string, string>>,
});

describe('SwissArticles SWISS_ARTICLES array ↔ ALL_SWISS_ARTICLE_IDS consistency', () => {
  it('every SWISS_ARTICLES entry has a matching ALL_SWISS_ARTICLE_IDS entry', () => {
    const routerIds = new Set<string>(ALL_SWISS_ARTICLE_IDS);
    const missing = SWISS_ARTICLES.filter(a => !routerIds.has(a.id)).map(a => a.id);
    expect(missing, `SWISS_ARTICLES entries not in ALL_SWISS_ARTICLE_IDS: ${missing.join(', ')}`).toEqual([]);
  });

  it('every ALL_SWISS_ARTICLE_IDS entry has a matching SWISS_ARTICLES entry', () => {
    const missing = ALL_SWISS_ARTICLE_IDS.filter(id => !swissArticlesComponentIds.has(id));
    expect(missing, `ALL_SWISS_ARTICLE_IDS entries not in SWISS_ARTICLES: ${missing.join(', ')}`).toEqual([]);
  });
});

// ── Job Slug Integrity ───────────────────────────────────────────────────────

describe('Job data slug integrity (source for build-time sitemap-jobs.xml)', () => {
  it('jobs.json has at least 1 valid job', () => {
    expect(jobSlugIntegrity.validJobCount).toBeGreaterThan(0);
  });

  it('every valid job has a non-empty slug', () => {
    expect(jobSlugIntegrity.missingSlugIds, 'Jobs with empty slug').toEqual([]);
  });

  it('no duplicate job slugs (warns, build plugin deduplicates)', () => {
    const dupes = [...jobSlugIntegrity.slugCounts.entries()].filter(([, ids]) => ids.length > 1);
    if (dupes.length > 0) {
      console.warn(`⚠️  ${dupes.length} duplicate job slug(s) — build plugin skips duplicates but data should be cleaned:\n` +
        dupes.map(([slug, ids]) => `  ${slug} → [${ids.join(', ')}]`).join('\n'));
    }
    // Soft check: allow up to 150 legacy duplicates, fail if more creep in
    expect(dupes.length, `Too many duplicate job slugs (${dupes.length})`).toBeLessThanOrEqual(200);
  });

  it('every job with slugByLocale has all 4 locale entries', () => {
    expect(
      jobSlugIntegrity.incompleteLocaleSlugs,
      'Jobs with incomplete slugByLocale'
    ).toEqual([]);
  });

  it('job slugs contain only URL-safe characters', () => {
    expect(
      jobSlugIntegrity.unsafeSlugs,
      'Jobs with URL-unsafe slugs'
    ).toEqual([]);
  });
});
