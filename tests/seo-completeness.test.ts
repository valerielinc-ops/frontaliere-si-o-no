/**
 * SEO Completeness Test — Prevents shipping new pages without proper SEO setup.
 *
 * Verifies that the routes in the shared SEO inventory have:
 * 1. SEO_METADATA entry (title, description, canonical)
 * 2. Structured data with valid @type where the page declares JSON-LD
 * 3. Sitemap entry when indexable (public/sitemap.xml — all 4 locales + hreflang)
 * 4. IndexNow submission when indexable (scripts/submit-indexnow.js)
 * 5. Breadcrumb coverage in seoService.ts
 * 6. getSeoSection mapping in router.ts
 *
 * Run: npx vitest run tests/seo-completeness.test.ts
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  buildPath,
  getPasteLinkApplicationPath,
  getSeoSection,
  parsePath,
  preloadBlogData,
  preloadSwissData,
  ALL_CALCOLATORE_SUBTABS,
  ALL_CONFRONTI_SUBTABS,
  ALL_FISCO_SUBTABS,
  ALL_GUIDA_SUBTABS,
  ALL_VITA_SUBTABS,
  ALL_STATS_SUBTABS,
  ALL_SEO_LANDING_IDS,
  ALL_GLOSSARY_TERM_IDS,
  ALL_BORDER_CROSSING_IDS,
} from '@/services/router';
import { ALL_BLOG_ARTICLE_IDS, BLOG_SLUGS } from '@/services/routerBlogData';
import { ALL_SWISS_ARTICLE_IDS, SWISS_SLUGS } from '@/services/routerSwissData';
import { AUTHORS } from '@/data/authors';
import type { AppRoute, BlogArticleId } from '@/services/router';
import { loadSwissArticleCanonicalOverrides } from '@/build-plugins/shared/swissArticleCanonicalOverrides';
import { ARTICLE_SECTION_DESCRIPTORS } from '@/build-plugins/shared/articleSectionDescriptors';
import { GLOSSARY_TERM_DEFINITIONS, GLOSSARY_PLACEHOLDER_DESCRIPTION_RX } from '@/services/seo/glossaryTermDefinitions';
import { BORDER_WAIT_ROUTES, buildOggiPath, type BorderCrossingSlug } from '@/build-plugins/borderWaitData';
import { BORDER_WAIT_LEGACY_REDIRECTS } from '@/build-plugins/shared/borderWaitLegacyRedirects';
import { parseRetiredLocaleGroups } from '@/scripts/lib/retired-locale-groups.mjs';
import { indexExcludedArticleIds } from '../scripts/lib/article-canonical-overrides.mjs';

// Preload blog data so buildPath can resolve blog slugs (both sections)
await preloadBlogData();
await preloadSwissData();

// Import SEO_METADATA bypassing the global mock from setup.tsx
// getAllSeoMetadata() eagerly loads core + blog + landing chunks for exhaustive testing
const { getAllSeoMetadata } = await vi.importActual<typeof import('@/services/seoService')>('@/services/seoService');
const SEO_METADATA = await getAllSeoMetadata();

// ── Helpers ─────────────────────────────────────────────────────────────────

const BASE_URL = 'https://frontaliereticino.ch';

/** Read a project file relative to root */
function readProjectFile(relativePath: string): string {
  return readFileSync(resolve(__dirname, '..', relativePath), 'utf-8');
}

function hasStructuredDataProperty(meta: { structuredData?: unknown }): boolean {
  return Object.prototype.hasOwnProperty.call(meta, 'structuredData');
}

/** Build all navigable routes (every tab + every sub-tab) */
function getAllRoutes(): { route: AppRoute; label: string }[] {
  const routes: { route: AppRoute; label: string }[] = [];

  // Calculator sub-tabs
  for (const sub of ALL_CALCOLATORE_SUBTABS) {
    routes.push({
      route: { activeTab: 'calculator', calcolatoreSubTab: sub as any },
      label: `calculator/${sub}`,
    });
  }

  // Confronti sub-tabs
  for (const sub of ALL_CONFRONTI_SUBTABS) {
    routes.push({
      route: { activeTab: 'confronti', confrontiSubTab: sub as any },
      label: `confronti/${sub}`,
    });
  }

  // Fisco sub-tabs
  for (const sub of ALL_FISCO_SUBTABS) {
    routes.push({
      route: { activeTab: 'fisco', fiscoSubTab: sub as any },
      label: `fisco/${sub}`,
    });
  }

  // Guida sub-tabs
  for (const sub of ALL_GUIDA_SUBTABS) {
    routes.push({
      route: { activeTab: 'guida', guidaSubTab: sub as any },
      label: `guida/${sub}`,
    });
  }

  // Vita sub-tabs
  for (const sub of ALL_VITA_SUBTABS) {
    routes.push({
      route: { activeTab: 'vita', vitaSubTab: sub as any },
      label: `vita/${sub}`,
    });
  }

  // Stats sub-tabs
  for (const sub of ALL_STATS_SUBTABS) {
    routes.push({
      route: { activeTab: 'stats', statsSubTab: sub as any },
      label: `stats/${sub}`,
    });
  }

  // Standalone pages
  const standalones: AppRoute['activeTab'][] = [
    'feedback', 'forum', 'contact', 'partners', 'consulting',
    'job-board', 'profile', 'morning', 'gamification', 'for-employers', 'direct-employers', 'permanent-employers',
    'privacy', 'terms', 'data-deletion', 'api-status', 'glossario', 'faq', 'sitemap',
    'dialetto',
    'email-confirmed',
    'chi-siamo',
    'tassazione-hub',
    'correzioni',
    'metodologia',
    'petition',
  ];
  for (const tab of standalones) {
    routes.push({ route: { activeTab: tab }, label: tab });
  }

  // The social bio landing is a real static-overlay route, emitted by
  // socialHubPlugin into its own localized sitemap.
  routes.push({
    route: { activeTab: 'social-hub', staticOverlay: true },
    label: 'social-hub',
  });

  // The public application-concierge landing uses the job-board shell, but
  // has locale-specific SEO entries and canonical paths of its own.
  for (const locale of ['it', 'en', 'de', 'fr'] as const) {
    routes.push({
      route: { activeTab: 'job-board', applicationConciergeLocale: locale },
      label: `application-concierge/${locale}`,
    });
  }

  // «Incolla link» is an indexable localized page with its own SEO metadata.
  // Parse the canonical path so this shared inventory also guards router wiring.
  for (const locale of ['it', 'en', 'de', 'fr'] as const) {
    routes.push({
      route: parsePath(getPasteLinkApplicationPath(locale)).route,
      label: `paste-link-application/${locale}`,
    });
  }

  // SEO landings (long-tail)
  for (const id of ALL_SEO_LANDING_IDS) {
    routes.push({
      route: { activeTab: 'calculator', calcolatoreSubTab: 'calculator' as any, seoLanding: id as any },
      label: `landing/${id}`,
    });
  }

  // Glossary term deep links
  for (const term of ALL_GLOSSARY_TERM_IDS) {
    routes.push({
      route: { activeTab: 'glossario', glossaryTerm: term as any },
      label: `glossario/${term}`,
    });
  }

  // Border crossing deep links (valichi)
  for (const id of ALL_BORDER_CROSSING_IDS) {
    routes.push({
      route: { activeTab: 'guida', guidaSubTab: 'border' as any, borderCrossing: id as any },
      label: `valico/${id}`,
    });
  }

  // Blog list + individual articles (frontaliere section)
  routes.push({ route: { activeTab: 'blog' }, label: 'blog' });
  for (const id of ALL_BLOG_ARTICLE_IDS) {
    routes.push({
      // packages/articles/content/routerBlogData.ts (issue #4881 Fase 6)
      // exports ALL_BLOG_ARTICLE_IDS as string[] (confinement — the package
      // can't import the real BlogArticleId union). Every entry here IS a
      // valid BlogArticleId by construction, so narrow at this test-only
      // consumption site (mirrors services/router.ts's REVERSE_BLOG cast).
      route: { activeTab: 'blog', blogArticle: id as BlogArticleId },
      label: `blog/${id}`,
    });
  }

  // Switzerland-wide article section (svizzera) — mirror of the blog routes.
  routes.push({ route: { activeTab: 'blog', blogSection: 'svizzera' }, label: 'blog/svizzera' });
  for (const id of ALL_SWISS_ARTICLE_IDS) {
    routes.push({
      route: { activeTab: 'blog', blogSection: 'svizzera', swissArticle: id },
      label: `blog/svizzera/${id}`,
    });
  }

  // The author hub is a routable page in its own right; keep it alongside the
  // profile pages so the shared `autore` metadata entry is exercised too.
  routes.push({ route: { activeTab: 'autore' }, label: 'autore' });

  // Author profile pages
  for (const author of AUTHORS) {
    routes.push({
      route: { activeTab: 'autore', author: author.slug } as AppRoute,
      label: `autore/${author.slug}`,
    });
  }

  return routes;
}

// ── Data ─────────────────────────────────────────────────────────────────────

const ALL_ROUTES = getAllRoutes();

type SitemapLocale = 'it' | 'en' | 'de' | 'fr';

/** Normalize the route-builder output to the key shape used by the redirect registry. */
function normalizeSitemapPath(path: string): string {
  const pathWithoutHash = path.split('#', 1)[0];
  return `${pathWithoutHash.replace(/\/+$/, '')}/`;
}

/** Resolve a route's legacy bridge from the same registry used by the build plugin. */
function getBorderWaitBridgeTarget(route: AppRoute, locale: SitemapLocale): string | undefined {
  return BORDER_WAIT_LEGACY_REDIRECTS.get(normalizeSitemapPath(buildPath(route, locale)));
}

// `sitemap-border-wait.xml` is emitted at build time, so it is not a committed
// public/ input for this live-data test. BORDER_WAIT_ROUTES is the route set
// consumed by that emitter; post-build sitemap tests validate the physical XML.
const BORDER_WAIT_CANONICAL_SITEMAP_PATHS = new Set(BORDER_WAIT_ROUTES);

/** Border-wait hubs and leaves are emitted by borderWaitPagesPlugin into its own sitemap. */
function isGeneratedBorderWaitRoute(route: AppRoute): boolean {
  const candidate = route as AppRoute & { guidaSubTab?: string };
  return candidate.activeTab === 'guida'
    && candidate.guidaSubTab === 'border';
}

/** Social bio pages are emitted into sitemap-social-hub.xml at build time. */
function isGeneratedSocialHubRoute(route: AppRoute): boolean {
  return route.activeTab === 'social-hub';
}
// sitemap.xml is now a sitemap index — read all sub-sitemaps for URL checking
const sitemapContent = ['public/sitemap-pages.xml', 'public/sitemap-blog.xml', 'public/sitemap-blog-ch.xml', 'public/sitemap-glossario.xml']
  .map(f => { try { return readProjectFile(f); } catch { return ''; } }).join('\n');

// Issue #3010 item 1 correction (2026-07-03): svizzera articles whose IT
// slug is a canonical-override key (data/swiss-article-canonical-overrides.json)
// are intentionally DROPPED from sitemap-blog-ch.xml — same convention as
// data/job-canonical-overrides.json for jobs. A sitemap <loc> whose own page
// canonicalizes elsewhere is a hard CI gate failure ("Sitemap <loc> URLs
// MUST self-canonicalize", scripts/audit-sitemap-canonicals.mjs /
// scripts/validate-sitemap-pages.mjs), so these routes are excluded from the
// "every route has a sitemap entry" checks below. The page itself stays
// live/reachable (repo anti-cut rule) — only its sitemap presence is dropped.
const swissCanonicalOverrides = loadSwissArticleCanonicalOverrides(
  { readFileSync },
  resolve(__dirname, '..', 'data', 'swiss-article-canonical-overrides.json'),
);
const SHADOWED_SWISS_ARTICLE_IDS = new Set(
  ALL_SWISS_ARTICLE_IDS.filter((id) => {
    const itSlug = SWISS_SLUGS[id]?.it;
    return !!itSlug && Object.prototype.hasOwnProperty.call(swissCanonicalOverrides, itSlug);
  }),
);
// Same thing for the frontaliere section, which the mechanism reaches now that
// ogPagesPlugin.ts drives it from the section descriptor instead of hardwiring
// `SECTION.name === 'svizzera'`. Loaded through the descriptor's own
// candidate-path list so this test cannot point at a path the renderer does not
// use.
const blogCanonicalOverrides = loadSwissArticleCanonicalOverrides(
  { readFileSync },
  (ARTICLE_SECTION_DESCRIPTORS.find(s => s.name === 'frontaliere')?.canonicalOverrides ?? [])
    .map(p => resolve(__dirname, '..', p)),
);
const SHADOWED_BLOG_ARTICLE_IDS = new Set(
  ALL_BLOG_ARTICLE_IDS.filter((id) => {
    const itSlug = (BLOG_SLUGS as Record<string, Record<string, string>>)[id]?.it;
    return !!itSlug && Object.prototype.hasOwnProperty.call(blogCanonicalOverrides, itSlug);
  }),
);
/**
 * A route whose page deliberately canonicalises onto another URL, in either
 * section — excluded from the "every route has a sitemap entry" checks below.
 * The page stays live and reachable; only its sitemap entry is dropped.
 */
function isShadowedArticleRoute(route: AppRoute): boolean {
  const swissArticle = (route as { swissArticle?: string }).swissArticle;
  if (swissArticle && SHADOWED_SWISS_ARTICLE_IDS.has(swissArticle)) return true;
  const blogArticle = (route as { blogArticle?: string }).blogArticle;
  return !!blogArticle && SHADOWED_BLOG_ARTICLE_IDS.has(blogArticle);
}
// Articles withdrawn from the search index remain live and reachable, but the
// shared sitemap publisher deliberately omits their complete <url> blocks.
// Keep route/SEO coverage intact while excluding them from sitemap and IndexNow
// presence checks, using the same ledger reader as the publisher and its sync
// gates.
const INDEX_EXCLUDED_BLOG_ARTICLE_IDS = indexExcludedArticleIds(
  resolve(__dirname, '..'),
  'frontaliere',
  BLOG_SLUGS as Record<string, Record<string, string>>,
);
const INDEX_EXCLUDED_SWISS_ARTICLE_IDS = indexExcludedArticleIds(
  resolve(__dirname, '..'),
  'svizzera',
  SWISS_SLUGS as Record<string, Record<string, string>>,
);
function isIndexExcludedArticleRoute(route: AppRoute): boolean {
  const candidate = route as AppRoute & { blogArticle?: string; swissArticle?: string };
  if (candidate.blogArticle && INDEX_EXCLUDED_BLOG_ARTICLE_IDS.has(candidate.blogArticle)) return true;
  return Boolean(candidate.swissArticle && INDEX_EXCLUDED_SWISS_ARTICLE_IDS.has(candidate.swissArticle));
}
const retiredLocaleGroups = parseRetiredLocaleGroups(
  readProjectFile('data/retired-article-locale-groups.json'),
);
const RETIRED_ARTICLE_SITEMAP_PATHS = new Set([
  ...[...retiredLocaleGroups.groups.values()].flat(),
  ...retiredLocaleGroups.individualPaths,
]);
/** Retired article groups are intentionally absent from all sitemap coverage checks. */
function isRetiredArticleRoute(route: AppRoute): boolean {
  const candidate = route as AppRoute & { blogArticle?: string; swissArticle?: string };
  if (!candidate.blogArticle && !candidate.swissArticle) return false;
  return (['it', 'en', 'de', 'fr'] as const)
    .some((locale) => RETIRED_ARTICLE_SITEMAP_PATHS.has(buildPath(route, locale)));
}
const indexNowContent = readProjectFile('scripts/submit-indexnow.js');
// The IndexNow key/host/POST moved into a shared module (#4837) so the
// sitemap-driven submitter and the fast-publish direct-URL submitter cannot
// drift apart on the key. Assert against its new home, and against the key
// FILE that must be served at the domain root — a key/keyfile mismatch is the
// actual way IndexNow submissions start silently failing.
const indexNowLibContent = readProjectFile('scripts/lib/indexnow-submit.mjs');
const llmsTxtContent = readProjectFile('public/llms.txt');

// Valid Schema.org types for Google/Bing rich results
const VALID_SCHEMA_TYPES = new Set([
  'WebSite', 'WebPage', 'WebApplication', 'SoftwareApplication',
  'Article', 'BlogPosting', 'NewsArticle', 'HowTo', 'FAQPage', 'Dataset', 'Quiz',
  'CollectionPage', 'ContactPage', 'ItemList', 'AboutPage',
  'Service', 'BreadcrumbList',
  'Organization', 'NewsMediaOrganization', 'FinancialService', 'DefinedTermSet', 'DefinedTerm',
  'Product', 'Offer', 'Event', 'Review', 'AggregateRating',
  // Domain-specific Schema.org types used by a small number of landings:
  // - ExchangeRateSpecification: confronti/exchange (currency exchange hub)
  // - Place: guida/border-map (geographic border crossings map)
  // - ProfilePage: author profile pages (A1/A2 Google News compliance)
  // - Person: embedded inside ProfilePage structuredData for author profiles
  // - CreativeWork: fisco/new-frontier-tax-sim (the estimate model behind the simulator)
  // All are first-class Schema.org types.
  'ExchangeRateSpecification', 'Place', 'ProfilePage', 'Person', 'CreativeWork',
]);

// ── Tests ────────────────────────────────────────────────────────────────────

describe('SEO Completeness — shared route inventory has proper SEO setup', () => {

  // 1. Every route must have a getSeoSection mapping
  describe('getSeoSection covers all routes', () => {
    for (const { route, label } of ALL_ROUTES) {
      it(`${label} → getSeoSection returns a non-empty string`, () => {
        const section = getSeoSection(route);
        expect(section).toBeTruthy();
        expect(typeof section).toBe('string');
      });
    }
  });

  // 2. Every SEO section must have a SEO_METADATA entry
  describe('SEO_METADATA covers all route sections', () => {
    for (const { route, label } of ALL_ROUTES) {
      it(`${label} → SEO_METADATA['${getSeoSection(route)}'] exists`, () => {
        const section = getSeoSection(route);
        const metadata = SEO_METADATA[section];
        expect(metadata, `Missing SEO_METADATA['${section}'] for route ${label}`).toBeDefined();
      });
    }
  });

  // 3. Every SEO_METADATA entry must have required SEO fields; JSON-LD is optional.
  describe('SEO_METADATA entries have required SEO fields', () => {
    for (const { route, label } of ALL_ROUTES) {
      it(`${label} → has required SEO fields and valid optional structuredData`, () => {
        const section = getSeoSection(route);
        const meta = SEO_METADATA[section];
        if (!meta) return; // covered by previous test
        expect(meta.title, `${label}: missing title`).toBeTruthy();
        expect(meta.description, `${label}: missing description`).toBeTruthy();
        expect(meta.canonicalPath, `${label}: missing canonicalPath`).toBeTruthy();
        expect(meta.ogTitle, `${label}: missing ogTitle`).toBeTruthy();
        expect(meta.ogDescription, `${label}: missing ogDescription`).toBeTruthy();
        expect(meta.keywords, `${label}: missing keywords`).toBeTruthy();
        if (hasStructuredDataProperty(meta)) {
          expect(meta.structuredData, `${label}: structuredData is explicitly undefined`).toBeDefined();
          expect(meta.structuredData, `${label}: structuredData is explicitly null`).not.toBeNull();
        }
      });
    }
  });

  // 3b. No glossario term ships the generic auto-generated placeholder text
  // as its DefinedTerm.description (issue #4409 regression guard). Runtime
  // metadata (services/seoService.ts) must resolve every term id to a real,
  // backfilled entry in the shared services/seo/glossaryTermDefinitions.ts
  // registry — this is the exact fallback path that used to leak the
  // placeholder onto every non-hand-curated term page.
  describe('Glossario terms never ship the placeholder DefinedTerm.description (#4409)', () => {
    it('every ALL_GLOSSARY_TERM_IDS entry has a backfilled definition in the shared registry', () => {
      for (const termId of ALL_GLOSSARY_TERM_IDS) {
        const slug = buildPath({ activeTab: 'glossario', glossaryTerm: termId }, 'it')
          .replace(/\/+$/, '')
          .split('/')
          .filter(Boolean)
          .pop();
        expect(slug, `termId ${termId}: could not resolve IT slug`).toBeTruthy();
        const def = GLOSSARY_TERM_DEFINITIONS[slug as string];
        expect(def, `glossario term "${termId}" (slug "${slug}") has no entry in GLOSSARY_TERM_DEFINITIONS`).toBeTruthy();
        expect(
          GLOSSARY_PLACEHOLDER_DESCRIPTION_RX.test(def || ''),
          `glossario term "${termId}": definition text still matches the placeholder pattern`,
        ).toBe(false);
      }
    });

    for (const termId of ALL_GLOSSARY_TERM_IDS) {
      it(`glossario/${termId} → runtime SEO_METADATA description is not the placeholder`, () => {
        const route: AppRoute = { activeTab: 'glossario', glossaryTerm: termId };
        const section = getSeoSection(route);
        const meta = SEO_METADATA[section];
        if (!meta) return; // covered by earlier "required fields" test
        expect(
          GLOSSARY_PLACEHOLDER_DESCRIPTION_RX.test(meta.description || ''),
          `glossario/${termId}: SEO_METADATA.description is the generic placeholder`,
        ).toBe(false);
      });
    }
  });

  // 4. Structured data must have valid @type
  describe('Structured data has valid Schema.org @type', () => {
    for (const { route, label } of ALL_ROUTES) {
      it(`${label} → structuredData has valid @type`, () => {
        const section = getSeoSection(route);
        const meta = SEO_METADATA[section];
        if (!meta || !hasStructuredDataProperty(meta)) return;
        expect(meta.structuredData, `${label}: structuredData is explicitly undefined`).toBeDefined();
        expect(meta.structuredData, `${label}: structuredData is explicitly null`).not.toBeNull();

        const schemas = Array.isArray(meta.structuredData)
          ? meta.structuredData
          : [meta.structuredData as Record<string, any>];

        for (const schema of schemas) {
          expect(schema['@context'], `${label}: missing @context`).toBe('https://schema.org');
          const type = schema['@type'];
          expect(type, `${label}: missing @type`).toBeTruthy();
          expect(
            VALID_SCHEMA_TYPES.has(type),
            `${label}: unknown @type "${type}" — add to VALID_SCHEMA_TYPES if intentional`
          ).toBe(true);
        }
      });
    }
  });

  // 5. HowTo schemas must have step array (Google requirement)
  describe('HowTo structured data has steps (Google Rich Results requirement)', () => {
    for (const [key, meta] of Object.entries(SEO_METADATA)) {
      if (!hasStructuredDataProperty(meta)) continue;
      const schemas = Array.isArray(meta.structuredData)
        ? meta.structuredData
        : [meta.structuredData as Record<string, any>];

      for (const schema of schemas) {
        if (schema['@type'] === 'HowTo') {
          it(`SEO_METADATA['${key}'] HowTo has step array with ≥2 steps`, () => {
            expect(
              Array.isArray(schema.step),
              `${key}: HowTo missing 'step' array`
            ).toBe(true);
            expect(
              schema.step.length,
              `${key}: HowTo needs ≥2 steps for Google Rich Results`
            ).toBeGreaterThanOrEqual(2);
            for (const step of schema.step) {
              expect(step['@type']).toBe('HowToStep');
              expect(step.name, `${key}: HowToStep missing 'name'`).toBeTruthy();
              expect(step.text, `${key}: HowToStep missing 'text'`).toBeTruthy();
            }
          });
        }
      }
    }
  });

  // 6. FAQPage schemas must have mainEntity (Google requirement)
  describe('FAQPage structured data has mainEntity', () => {
    for (const [key, meta] of Object.entries(SEO_METADATA)) {
      if (!hasStructuredDataProperty(meta)) continue;
      const schemas = Array.isArray(meta.structuredData)
        ? meta.structuredData
        : [meta.structuredData as Record<string, any>];

      for (const schema of schemas) {
        if (schema['@type'] === 'FAQPage') {
          it(`SEO_METADATA['${key}'] FAQPage has mainEntity with ≥2 questions`, () => {
            expect(
              Array.isArray(schema.mainEntity),
              `${key}: FAQPage missing 'mainEntity' array`
            ).toBe(true);
            expect(
              schema.mainEntity.length,
              `${key}: FAQPage needs ≥2 questions`
            ).toBeGreaterThanOrEqual(2);
          });
        }
      }
    }
  });

  // 7. No phantom SEO_METADATA entries (entries without routes)
  describe('No phantom SEO_METADATA entries (every key maps to an actual route)', () => {
    const allSeoKeys = new Set<string>();
    for (const { route } of ALL_ROUTES) {
      allSeoKeys.add(getSeoSection(route));
    }

    // Keys that are used as parent metadata or for internal routing purposes.
    // Section landing keys (calcolatore, guide, fisco, vita) are used by the static
    // page generator to build SEO-optimised section index pages (/calcola-stipendio,
    // /guida-frontaliere, /tasse-e-pensione, /vivere-in-ticino) but the runtime
    // router maps them to their default sub-tab keys.
    const INTERNAL_KEYS = new Set([
      'newsletter', 'salarySurvey', 'comparatori',
      'calcolatore', 'guide', 'fisco', 'vita',
      'tax-return-italia', 'tax-return-svizzera',
      'contracts',
      'tfr-calculator',
      'permit-quiz',
      'frontaliere-wizard',
      'tredicesima',
      'weekly-digest',
      'tool-of-week',
      'guidaCompleta',
      'sindacati',
      'about', 'contact-alias', 'privacy-policy-alias',
      // Workstream C SemRush landing pages — long-tail SEO pages generated
      // as static HTML from `canonicalPath` by staticPagesPlugin. They are
      // not reachable via SPA sub-tab navigation (they are deep-link only,
      // same pattern as `guidaCompleta`) so getSeoSection does not need to
      // return these keys.
      'tassa-salute-frontalieri',
      'lamal-frontalieri',
      'outlet-fox-town-mendrisio',
      'ponti-2026-ticino',
      'vacanze-scolastiche-ticino-2026',
      // Sprint 2 pillar pages — static HTML only, deep-link accessible,
      // generated from `canonicalPath` by staticPagesPlugin (same pattern
      // as the SemRush landings above). Not reachable via SPA sub-tab nav.
      'pillarTasseSvizzere',
      'pillarLavoroLugano',
      'pillarNuovaLegge2026',
      'pillarOssSvizzera',
      'pillarStipendiChVsIt',
      // Locale-specific SEO enrichment entry for the German rendering of
      // /de/steuern-und-vorsorge/tessin-feiertage. Consumed at build time
      // by staticPagesPlugin from its `canonicalPath`. The SPA runtime
      // resolves all locales of this page via the `holidays` key.
      'holidaysDe',
      // The petition has one SPA route key; these locale-specific metadata
      // entries are consumed by staticPagesPlugin for the three localized
      // static HTML variants, so they are intentionally not returned by the
      // locale-agnostic getSeoSection(route) helper.
      'petitionEn',
      'petitionDe',
      'petitionFr',
      // The employers page has one locale-agnostic SPA route key; these
      // localized metadata entries are consumed by staticPagesPlugin for the
      // three localized static HTML variants and are not returned by
      // getSeoSection(route).
      'for-employers-en',
      'for-employers-de',
      'for-employers-fr',
      // Locale-specific direct-employer pages are emitted from their explicit
      // canonical metadata blocks; the SPA resolves all locales through the
      // locale-agnostic route keys above.
      'direct-employers-en',
      'direct-employers-de',
      'direct-employers-fr',
      'permanent-employers-en',
      'permanent-employers-de',
      'permanent-employers-fr',
      // The 2026/27 school-calendar page has one Italian SPA route plus
      // locale-specific metadata entries consumed by staticPagesPlugin for
      // the generated EN/DE/FR shells. These keys are intentionally absent
      // from the locale-agnostic getSeoSection(route) result.
      'schoolHolidays2026En',
      'schoolHolidays2026De',
      'schoolHolidays2026Fr',
    ]);

    for (const key of Object.keys(SEO_METADATA)) {
      if (INTERNAL_KEYS.has(key)) continue;
      it(`SEO_METADATA['${key}'] is reachable via getSeoSection`, () => {
        expect(
          allSeoKeys.has(key),
          `SEO_METADATA['${key}'] is a phantom entry — no route maps to it. Remove it or create a route.`
        ).toBe(true);
      });
    }
  });
});

// ── Sitemap Coverage ─────────────────────────────────────────────────────────

describe('Sitemap — every IT canonical URL is in sitemap.xml', () => {
  // Utility/legal pages intentionally excluded from sitemap (noindex — thin content by design)
  const NOINDEX_ROUTES = new Set(['contact', 'partners', 'consulting', 'privacy', 'api-status']);

  for (const { route, label } of ALL_ROUTES) {
    const activeTab = (route as { activeTab: string }).activeTab;
    if (NOINDEX_ROUTES.has(activeTab)) continue;
    if (isShadowedArticleRoute(route)) continue; // #3010 item 1: intentionally dropped from sitemap (both sections)
    if (isRetiredArticleRoute(route)) continue; // Retired locale groups are intentionally absent from sitemap.
    if (isIndexExcludedArticleRoute(route)) continue; // noindex,follow articles are intentionally absent from sitemap.
    if (isGeneratedBorderWaitRoute(route)) continue; // emitted into sitemap-border-wait.xml at build time
    if (isGeneratedSocialHubRoute(route)) continue; // emitted into sitemap-social-hub.xml at build time
    if (getBorderWaitBridgeTarget(route, 'it')) continue;

    it(`${label} → sitemap has ${buildPath(route, 'it')}`, () => {
      const itPath = buildPath(route, 'it');
      const fullUrl = `${BASE_URL}${itPath}`;
      // The remediation hint matters: `public/sitemap-pages.xml` is a static
      // committed file that Vite copies verbatim, so it does NOT pick up new
      // routes on its own. Border-wait crossings drifted silently this way
      // when BORDER_WAIT_CROSSINGS grew (#4952) — the failure was caught here,
      // but told nobody there is a script that fixes it.
      const remedy = activeTab === 'border'
        ? '\n  Border leaves are emitted by borderWaitPagesPlugin into sitemap-border-wait.xml.'
        : '\n  Fix: add the URL to the matching public/sitemap-*.xml, or to the generator that emits it.';
      expect(
        sitemapContent.includes(fullUrl),
        `Missing from sitemap.xml: ${fullUrl}${remedy}`
      ).toBe(true);
    });
  }

  it('sitemap has hreflang alternates for all 4 locales in every entry', () => {
    // Count <xhtml:link rel="alternate"> occurrences per locale
    const hreflangIT = (sitemapContent.match(/hreflang="it"/g) || []).length;
    const hreflangEN = (sitemapContent.match(/hreflang="en"/g) || []).length;
    const hreflangDE = (sitemapContent.match(/hreflang="de"/g) || []).length;
    const hreflangFR = (sitemapContent.match(/hreflang="fr"/g) || []).length;
    const hreflangDefault = (sitemapContent.match(/hreflang="x-default"/g) || []).length;
    const urlCount = (sitemapContent.match(/<url>/g) || []).length;

    expect(hreflangIT, 'Missing IT hreflang entries').toBe(urlCount);
    expect(hreflangEN, 'Missing EN hreflang entries').toBe(urlCount);
    expect(hreflangDE, 'Missing DE hreflang entries').toBe(urlCount);
    expect(hreflangFR, 'Missing FR hreflang entries').toBe(urlCount);
    expect(hreflangDefault, 'Missing x-default entries').toBe(urlCount);
  });
});

// ── IndexNow Coverage ────────────────────────────────────────────────────────

describe('IndexNow — submit-indexnow.js reads sitemap and submits to Bing', () => {
  it('reads URLs from sub-sitemaps (not hardcoded)', () => {
    expect(indexNowContent).toContain('sitemap-pages.xml');
    expect(indexNowContent).toContain('CORE_SITEMAPS');
    expect(indexNowContent).toContain('INDEXNOW_SITEMAPS');
    expect(readProjectFile('scripts/lib/sitemap-files.mjs')).toContain('sitemap-blog.xml');
    expect(indexNowContent).toContain('readFileSync');
    expect(indexNowContent).toContain('<loc>');
  });

  it('submits to all 3 IndexNow endpoints (api.indexnow.org, Bing, Yandex)', () => {
    expect(indexNowContent).toContain('api.indexnow.org/indexnow');
    expect(indexNowContent).toContain('www.bing.com/indexnow');
    expect(indexNowContent).toContain('yandex.com/indexnow');
  });

  it('uses the correct IndexNow key, and it matches the hosted key file', () => {
    const KEY = '39093e02a74b4a2dbf867c74bc53a7d8';

    // 1. The key is declared once, in the shared module.
    expect(indexNowLibContent).toContain(KEY);

    // 2. The submitter imports it rather than redeclaring its own copy.
    expect(indexNowContent).toMatch(/from '\.\/lib\/indexnow-submit\.mjs'/);
    expect(indexNowContent).toContain('INDEXNOW_KEY');
    const ownDeclaration = /const\s+INDEXNOW_KEY\s*=\s*['"]/.test(indexNowContent);
    expect(ownDeclaration, 'submit-indexnow.js must import the key, not redeclare it').toBe(false);

    // 3. The key matches the file actually served at the domain root — IndexNow
    //    verifies ownership by fetching https://<host>/<key>.txt and comparing
    //    its contents to the submitted key.
    expect(readProjectFile(`public/${KEY}.txt`).trim()).toBe(KEY);
  });

  it('extracts hreflang alternate URLs for all locales', () => {
    expect(indexNowContent).toContain('hreflang');
  });

  // Verify every indexable route is in the sitemap (which IndexNow now reads from)
  // Utility/legal pages intentionally excluded from sitemap (noindex — thin content by design)
  const NOINDEX_ROUTES_INDEXNOW = new Set(['contact', 'partners', 'consulting', 'privacy', 'api-status']);

  for (const { route, label } of ALL_ROUTES) {
    const activeTab = (route as { activeTab: string }).activeTab;
    if (NOINDEX_ROUTES_INDEXNOW.has(activeTab)) continue;
    if (isShadowedArticleRoute(route)) continue; // #3010 item 1: intentionally dropped from sitemap (both sections)
    if (isRetiredArticleRoute(route)) continue; // Retired locale groups are intentionally absent from sitemap.
    if (isIndexExcludedArticleRoute(route)) continue; // noindex,follow articles are intentionally absent from sitemap.
    if (isGeneratedBorderWaitRoute(route)) continue; // emitted into sitemap-border-wait.xml at build time
    if (isGeneratedSocialHubRoute(route)) continue; // emitted into sitemap-social-hub.xml at build time
    if (getBorderWaitBridgeTarget(route, 'it')) continue;

    it(`${label} → sitemap contains ${buildPath(route, 'it')} (indexed via IndexNow)`, () => {
      const itPath = buildPath(route, 'it');
      expect(
        sitemapContent.includes(`https://frontaliereticino.ch${itPath}`),
        `Missing from sitemap.xml (and thus IndexNow): ${itPath}`
      ).toBe(true);
    });
  }
});

// ── llms.txt Coverage (content pages only) ───────────────────────────────────

describe('llms.txt — content-rich pages are listed for AI crawlers', () => {
  // These are the content-rich pages that should be in llms.txt
  // Utility/legal pages (privacy, data-deletion, api-status, gamification, profile) are excluded,
  // and so is /servizi-partner: it answers with a redirect to the home page.
  const CONTENT_PAGES = [
    { path: '/calcola-stipendio', label: 'Calculator' },
    { path: '/compara-servizi', label: 'Confronti' },
    { path: '/tasse-e-pensione', label: 'Fisco' },
    { path: '/guida-frontaliere', label: 'Guida' },
    { path: '/vivere-in-ticino', label: 'Vita' },
    { path: '/statistiche', label: 'Statistiche' },
    { path: '/buongiorno-frontaliere', label: 'Morning Dashboard' },
    { path: '/cerca-lavoro-ticino', label: 'Job Board' },
    { path: '/supporto', label: 'Feedback' },
    { path: '/community', label: 'Community Forum' },
    { path: '/consulenza', label: 'Consulting' },
    { path: '/contattaci', label: 'Contact' },
  ];

  for (const { path, label } of CONTENT_PAGES) {
    it(`${label} (${path}) is in llms.txt`, () => {
      expect(
        llmsTxtContent.includes(path),
        `Missing from llms.txt: ${path} (${label})`
      ).toBe(true);
    });
  }
});

// ── Sitemap ↔ Router consistency ─────────────────────────────────────────────

describe('Sitemap URLs match router buildPath for all locales', () => {
  const locales: readonly SitemapLocale[] = ['it', 'en', 'de', 'fr'];

  // Utility/legal pages intentionally excluded from sitemap (noindex — thin content by design).
  // Removed from sitemap to fix Bing "insufficient content" audit warnings.
  const NOINDEX_ROUTES = new Set(['contact', 'partners', 'consulting', 'privacy', 'api-status']);

  for (const { route, label } of ALL_ROUTES) {
    const activeTab = (route as { activeTab: string }).activeTab;
    if (NOINDEX_ROUTES.has(activeTab)) continue;
    if (isShadowedArticleRoute(route)) continue; // #3010 item 1: intentionally dropped from sitemap (both sections)
    if (isRetiredArticleRoute(route)) continue; // Retired locale groups are intentionally absent from sitemap.
    if (isIndexExcludedArticleRoute(route)) continue; // noindex,follow articles are intentionally absent from sitemap.
    if (isGeneratedSocialHubRoute(route)) continue; // emitted into sitemap-social-hub.xml at build time
    for (const locale of locales) {
      const bridgeTarget = getBorderWaitBridgeTarget(route, locale);
      if (isGeneratedBorderWaitRoute(route)) {
        it(`${label} [${locale}] → uses the data-driven border-wait path`, () => {
          const generatedPath = buildPath(route, locale);
          const crossing = (route as { borderCrossing?: string }).borderCrossing;
          expect(
            BORDER_WAIT_CANONICAL_SITEMAP_PATHS.has(generatedPath),
            `${label} [${locale}] is missing from the data-driven border-wait sitemap route set`,
          ).toBe(true);
          if (crossing) {
            expect(generatedPath).toBe(buildOggiPath(locale, crossing as BorderCrossingSlug));
            expect(generatedPath)
              .toMatch(locale === 'it'
                ? /^\/traffico-dogane\/.+\/oggi\/$/
                : new RegExp(`^\\/${locale}\\/[^/]+\\/.+\\/$`));
          } else {
            expect(generatedPath)
              .toMatch(locale === 'it'
                ? /^\/traffico-dogane\/$/
                : new RegExp(`^\\/${locale}\\/[^/]+\\/$`));
          }
        });
        continue;
      }
      if (bridgeTarget) continue;

      it(`${label} [${locale}] → sitemap hreflang URL matches buildPath`, () => {
        const path = buildPath(route, locale);
        const fullUrl = `${BASE_URL}${path}`;
        expect(
          sitemapContent.includes(fullUrl),
          `Sitemap missing [${locale}] URL: ${fullUrl} for route ${label}`
        ).toBe(true);
      });
    }
  }
});

describe('Sitemap — legacy border-wait bridges target canonical generated pages', () => {
  it('every registry bridge points to a page emitted in the canonical border-wait sitemap', () => {
    for (const [legacyPath, canonicalPath] of BORDER_WAIT_LEGACY_REDIRECTS) {
      expect(
        BORDER_WAIT_CANONICAL_SITEMAP_PATHS.has(canonicalPath),
        `${legacyPath} redirects to ${canonicalPath}, which is not in BORDER_WAIT_ROUTES`,
      ).toBe(true);
    }
  });
});

// ── Structured Data Compliance Summary ───────────────────────────────────────

describe('Structured data — Google/Bing compliance rules', () => {
  it('no SEO_METADATA entry has empty structuredData', () => {
    for (const [key, meta] of Object.entries(SEO_METADATA)) {
      if (!hasStructuredDataProperty(meta)) continue;
      expect(meta.structuredData, `${key}: structuredData is explicitly undefined`).toBeDefined();
      expect(meta.structuredData, `${key}: structuredData is explicitly null`).not.toBeNull();
      const schemas = Array.isArray(meta.structuredData)
        ? meta.structuredData
        : [meta.structuredData as Record<string, any>];
      expect(schemas.length, `${key}: structuredData array is empty`).toBeGreaterThan(0);
      for (const schema of schemas) {
        expect(schema, `${key}: structuredData contains an explicit null or undefined schema`).toBeDefined();
        expect(schema, `${key}: structuredData contains an explicit null schema`).not.toBeNull();
        expect(
          Object.keys(schema).length,
          `${key}: structuredData is empty object`
        ).toBeGreaterThan(0);
      }
    }
  });

  it('all canonical paths start with /', () => {
    for (const [key, meta] of Object.entries(SEO_METADATA)) {
      expect(
        meta.canonicalPath.startsWith('/'),
        `${key}: canonicalPath "${meta.canonicalPath}" must start with /`
      ).toBe(true);
    }
  });

  it('no structuredData URLs contain undefined or null', () => {
    for (const [key, meta] of Object.entries(SEO_METADATA)) {
      if (!hasStructuredDataProperty(meta)) continue;
      expect(meta.structuredData, `${key}: structuredData is explicitly undefined`).toBeDefined();
      expect(meta.structuredData, `${key}: structuredData is explicitly null`).not.toBeNull();
      const json = JSON.stringify(meta.structuredData);
      expect(json, `${key}: structuredData is explicitly undefined`).toBeDefined();
      expect(json ?? '').not.toContain('undefined');
      expect(
        /:\s*null\b|\[\s*null\b|\bnull\s*]/.test(json ?? ''),
        `${key}: structuredData contains a real null value`
      ).toBe(false);
    }
  });

  it('all structuredData URLs use the correct BASE_URL', () => {
    for (const [key, meta] of Object.entries(SEO_METADATA)) {
      if (!hasStructuredDataProperty(meta)) continue;
      expect(meta.structuredData, `${key}: structuredData is explicitly undefined`).toBeDefined();
      expect(meta.structuredData, `${key}: structuredData is explicitly null`).not.toBeNull();
      const json = JSON.stringify(meta.structuredData);
      expect(json, `${key}: structuredData is explicitly undefined`).toBeDefined();
      if (json?.includes('http')) {
        const urlMatches = json.match(/https?:\/\/[^"]+/g) || [];
        for (const url of urlMatches) {
          // Match on the HOST, not on the URL string.
          //
          // `url.includes('frontaliereticino')` also matches a third-party URL
          // whose PATH carries our brand — `https://www.facebook.com/
          // frontaliereticino`, which is a legitimate `sameAs` value and is
          // supposed to point off-site. `sameAs` exists precisely to name
          // profiles on other domains, so asserting it starts with BASE_URL
          // asserts the opposite of what the property means.
          //
          // This is narrower, not weaker: the typos this guard exists to catch
          // (`http://` instead of https, `www.frontaliereticino.ch` instead of
          // the canonical apex) all live in the HOST and are still caught —
          // `www.frontaliereticino.ch` still fails, exactly as before.
          let host: string;
          try {
            host = new URL(url).hostname;
          } catch {
            continue; // not a parseable URL — other assertions cover shape
          }
          if (host === 'frontaliereticino.ch' || host.endsWith('.frontaliereticino.ch')) {
            expect(
              url.startsWith(BASE_URL),
              `${key}: URL "${url}" doesn't use BASE_URL "${BASE_URL}"`
            ).toBe(true);
          }
        }
      }
    }
  });
});

// ── OG Meta Integrity — escaped quotes must survive build regex extraction ──

describe('OG Meta Integrity — no truncated titles/descriptions from escaped quotes', () => {
  const seoSrc = readProjectFile('services/seoService.ts');
  const blogKeys = Object.keys(SEO_METADATA).filter(k => k.startsWith('blog-'));

  // This is the regex the ogPagesPlugin uses to extract quoted strings from
  // seoService.ts source. It must handle escaped quotes like dell\'USI and BOTH
  // single- and double-quoted values (seo-pages.ts entries mix styles — #2996).
  const extractFromSource = (block: string, key: string, flags = ''): string => {
    const rxSingle = new RegExp(String.raw`${key}:\s*'((?:[^'\\]|\\.)*)'`, flags);
    const rxDouble = new RegExp(String.raw`${key}:\s*"((?:[^"\\]|\\.)*)"`, flags);
    const m = block.match(rxSingle) || block.match(rxDouble);
    return m?.[1]?.replace(/\\'/g, "'") ?? '';
  };

  for (const seoKey of blogKeys) {
    const meta = SEO_METADATA[seoKey];

    it(`${seoKey} → ogTitle/title not truncated at apostrophe`, () => {
      const ogT = meta.ogTitle ?? meta.title;
      expect(ogT.endsWith('\\'), `Truncated ogTitle: "${ogT}"`).toBe(false);
      expect(ogT.length).toBeGreaterThan(10);
    });

    it(`${seoKey} → ogDescription/description not truncated at apostrophe`, () => {
      const ogD = meta.ogDescription ?? meta.description;
      expect(ogD.endsWith('\\'), `Truncated ogDescription: "${ogD}"`).toBe(false);
      expect(ogD.length).toBeGreaterThan(10);
    });

    it(`${seoKey} → build regex extracts title matching runtime value`, () => {
      // Find this entry's block in the source
      const blockRx = new RegExp(String.raw`'${seoKey}':\s*\{[\s\S]*?canonicalPath:\s*'[^']*'`, 'm');
      const blockMatch = seoSrc.match(blockRx);
      if (!blockMatch) return; // entry generated dynamically, skip source check

      const block = blockMatch[0];
      const extracted = extractFromSource(block, 'title', 'm');
      expect(extracted, `Build regex failed to extract title for ${seoKey}`).toBe(meta.title);
    });
  }
});
