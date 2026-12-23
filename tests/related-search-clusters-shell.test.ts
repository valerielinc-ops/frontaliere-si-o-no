import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import {
  getRelatedSearchClusterFamilyKey,
  renderClusterPage,
  isClusterBelowFloor,
  markReachedSitemap,
  selectRelatedClusterLinks,
  stripHreflangForClusterMirror,
} from '../build-plugins/relatedSearchClustersPlugin';
import { countHtmlBodyWords, MIN_INDEXABLE_WORDS } from '../build-plugins/constants';
import { buildFlatBridgeFromSibling } from '../build-plugins/flatHtmlRedirectPlugin';
import { countHreflangLinks } from '../build-plugins/shared/headLinkPatterns';
import { SPA_ENTRY_JS_FILENAME, SPA_ENTRY_CSS_FILENAME } from '../build-plugins/shared/spaEntryFilenames';
import { AD_SLOTS } from '../services/adsenseSlots';
import { _resetForTests, getTrafficEvidenceFilter } from '../build-plugins/shared/trafficEvidenceFilter';

const tmpDirs: string[] = [];

function makeDist(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rsc-shell-'));
  tmpDirs.push(dir);
  const assetsDir = join(dir, 'assets');
  mkdirSync(assetsDir, { recursive: true });
  writeFileSync(join(assetsDir, SPA_ENTRY_JS_FILENAME), 'console.log(1)', 'utf8');
  writeFileSync(join(assetsDir, SPA_ENTRY_CSS_FILENAME), 'body{}', 'utf8');
  return dir;
}

describe('related-search shell checkout contract', () => {
  it('materializes the tracked profession route fixture', () => {
    const routes = JSON.parse(
      readFileSync(new URL('../data/profession-landing-routes.json', import.meta.url), 'utf8'),
    ) as Record<string, unknown>;

    expect(routes).toEqual(expect.objectContaining({
      professionLegacyRoutes: expect.arrayContaining([expect.any(String)]),
      professionCantonRoutes: expect.arrayContaining([expect.any(String)]),
      professionCityRoutes: expect.arrayContaining([expect.any(String)]),
      salaryProfessionCantonRoutes: expect.arrayContaining([expect.any(String)]),
    }));
  });
});

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('source-backed related-search hreflang families', () => {
  it('uses the locale slug prefix and shared URL core as the family identity', () => {
    const candidates = [
      { locale: 'it', slug: 'ricerca-data-center-technician-lugano' },
      { locale: 'en', slug: 'search-data-center-technician-lugano' },
      { locale: 'de', slug: 'suche-data-center-technician-lugano' },
      { locale: 'fr', slug: 'recherche-data-center-technician-lugano' },
    ] as const;

    expect(new Set(candidates.map(getRelatedSearchClusterFamilyKey))).toEqual(
      new Set(['data-center-technician-lugano']),
    );
  });

  it('fails closed for an invalid or cross-locale slug instead of guessing a family', () => {
    expect(getRelatedSearchClusterFamilyKey({
      locale: 'it',
      slug: 'search-data-center-technician-lugano',
    })).toBeNull();
    expect(getRelatedSearchClusterFamilyKey({
      locale: 'en',
      slug: 'search-unknown/variant',
    })).toBeNull();
  });
});

describe('canton-aware cluster URL emission', () => {
  // Post-2026-05-28 refactor: `buildClusterContext` always sets
  // `cantonGroup: AGGREGATE_KEY` so every cluster canonicalizes to
  // /cerca-lavoro-svizzera/ricerca-{slug}/ regardless of the top-match
  // canton. Legacy per-canton URLs are emitted as mirror copies (see the
  // emit loop in `closeBundle`). `renderClusterPage` itself remains
  // canton-agnostic — it honours whatever `ctx.cantonGroup` is passed,
  // so the per-canton tests below still exercise the rendering path that
  // produces the mirror HTML.
  it('emits canonical at /cerca-lavoro-svizzera/ when cantonGroup is _AGGREGATE_', () => {
    const distDir = makeDist();
    const page = renderClusterPage({
      distDir,
      dateStamp: '2026-05-28',
      ctx: {
        candidate: {
          slug: 'ricerca-offerte-lavoro-addetto-a-cucina',
          locale: 'it',
          jobCount: 1,
          sampleTerms: ['offerte lavoro Addetto a cucina'],
          editorialCollision: null,
        },
        keyword: 'addetto a cucina',
        city: null,
        // 3 entries — clears MIN_JOBS_FOR_INDEXABLE_CLUSTER (issue #4303
        // item 4) so this test still exercises the full-page canton
        // routing path, not the below-floor bridge.
        matchingJobs: [
          { id: 'ksgr-x', title: 'Mitarbeiter:in Küche', company: 'KSGR', location: 'Walenstadt', canton: 'SG', slug: 'mitarbeiter-kueche-walenstadt' },
          { id: 'ksgr-y', title: 'Koch/Köchin', company: 'KSGR', location: 'Walenstadt', canton: 'SG', slug: 'koch-koechin-walenstadt' },
          { id: 'ksgr-z', title: 'Küchenhilfe', company: 'KSGR', location: 'Walenstadt', canton: 'SG', slug: 'kuechenhilfe-walenstadt' },
        ],
        topCompanies: ['KSGR'],
        cantonGroup: '_AGGREGATE_',
        legacyCantonGroup: 'SG',
      } as any,
      enriched: undefined,
      hreflang: [],
      related: [],
    });

    expect(page.urlPath).toBe('/cerca-lavoro-svizzera/ricerca-offerte-lavoro-addetto-a-cucina/');
    expect(page.loc).toBe('https://frontaliereticino.ch/cerca-lavoro-svizzera/ricerca-offerte-lavoro-addetto-a-cucina/');
    expect(page.html).toMatch(/<link rel=canonical href="https:\/\/frontaliereticino\.ch\/cerca-lavoro-svizzera\/ricerca-offerte-lavoro-addetto-a-cucina\/"/);
  });

  it('keeps hreflang on the aggregate page and strips it from canonical mirrors', () => {
    const distDir = makeDist();
    const slug = 'ricerca-offerte-lavoro-addetto-a-cucina';
    const slugCore = slug.replace(/^ricerca-/, '');
    const page = renderClusterPage({
      distDir,
      dateStamp: '2026-05-28',
      ctx: {
        candidate: {
          slug,
          locale: 'it',
          jobCount: 3,
          matchingJobCount: 3,
          sampleTerms: ['offerte lavoro Addetto a cucina'],
          editorialCollision: null,
        },
        keyword: 'addetto a cucina',
        city: null,
        matchingJobs: [
          { id: 'job-it', title: 'Cuoco', company: 'KSGR', location: 'Chur', canton: 'GR', slug: 'cuoco-chur' },
          { id: 'job-en', title: 'Cook', company: 'KSGR', location: 'Chur', canton: 'GR', slug: 'cook-chur' },
          { id: 'job-de', title: 'Koch', company: 'KSGR', location: 'Chur', canton: 'GR', slug: 'koch-chur' },
        ],
        topCompanies: ['KSGR'],
        cantonGroup: '_AGGREGATE_',
        legacyCantonGroup: 'GR',
      },
      enriched: undefined,
      hreflang: [
        { locale: 'it', url: `https://frontaliereticino.ch/cerca-lavoro-svizzera/${slug}/` },
        { locale: 'en', url: `https://frontaliereticino.ch/en/find-jobs-switzerland/search-${slugCore}/` },
        { locale: 'de', url: `https://frontaliereticino.ch/de/jobs-in-schweiz/suche-${slugCore}/` },
        { locale: 'fr', url: `https://frontaliereticino.ch/fr/trouver-emploi-suisse/recherche-${slugCore}/` },
      ],
      related: [],
    });

    const mirrorHtml = stripHreflangForClusterMirror(page.html);
    const pageHeadEnd = page.html.indexOf('</head>');
    const mirrorHeadEnd = mirrorHtml.indexOf('</head>');

    expect(countHreflangLinks(page.html)).toBe(5);
    expect(countHreflangLinks(mirrorHtml)).toBe(0);
    expect(mirrorHtml).toContain(`<link rel=canonical href="${page.loc}"`);
    expect(mirrorHtml.slice(mirrorHeadEnd)).toBe(page.html.slice(pageHeadEnd));
  });

  it('pins a Liestal-only cluster under /cerca-lavoro-basilea/ via cantonGroup', () => {
    const distDir = makeDist();
    const page = renderClusterPage({
      distDir,
      dateStamp: '2026-05-26',
      ctx: {
        candidate: {
          slug: 'ricerca-genitori-liestal',
          locale: 'it',
          jobCount: 1,
          sampleTerms: ['genitori Liestal'],
          editorialCollision: null,
        },
        keyword: 'genitori',
        city: 'Liestal',
        // 3 entries — clears MIN_JOBS_FOR_INDEXABLE_CLUSTER (issue #4303
        // item 4) so this test still exercises the full-page canton
        // routing path, not the below-floor bridge. First entry stays
        // the one asserted against below (job link href).
        matchingJobs: [
          { id: 'ksbl-x', title: 'Hebamme', company: 'Kantonsspital Baselland (KSBL)', location: 'Liestal', canton: 'BL', slug: 'hebamme-liestal' },
          { id: 'ksbl-y', title: 'Pflegefachperson', company: 'Kantonsspital Baselland (KSBL)', location: 'Liestal', canton: 'BL', slug: 'pflegefachperson-liestal' },
          { id: 'ksbl-z', title: 'Fachangestellte Gesundheit', company: 'Kantonsspital Baselland (KSBL)', location: 'Liestal', canton: 'BL', slug: 'fage-liestal' },
        ],
        topCompanies: ['Kantonsspital Baselland (KSBL)'],
        cantonGroup: 'BASILEA',
      } as any,
      enriched: undefined,
      hreflang: [],
      related: [],
    });

    expect(page.urlPath).toBe('/cerca-lavoro-basilea/ricerca-genitori-liestal/');
    expect(page.loc).toBe('https://frontaliereticino.ch/cerca-lavoro-basilea/ricerca-genitori-liestal/');
    // The HTML minifier strips quotes from attributes whose value has no
    // spaces, so `rel` becomes unquoted but `href` keeps its quotes.
    expect(page.html).toMatch(/<link rel=canonical href="https:\/\/frontaliereticino\.ch\/cerca-lavoro-basilea\/ricerca-genitori-liestal\/"/);
    // Job link uses the job's OWN canton-aware section (BL → basilea).
    // PR #651 relativized body anchors in cluster pages — drop the `https://frontaliereticino.ch` prefix.
    expect(page.html).toContain('href="/cerca-lavoro-basilea/hebamme-liestal/"');
  });

  it('falls back to TI when cantonGroup is omitted (backwards-compat)', () => {
    const distDir = makeDist();
    const page = renderClusterPage({
      distDir,
      dateStamp: '2026-05-26',
      ctx: {
        candidate: { slug: 'ricerca-test', locale: 'it', jobCount: 0, sampleTerms: ['test'], editorialCollision: null },
        keyword: 'test',
        city: null,
        matchingJobs: [],
        topCompanies: [],
      } as any,
      enriched: undefined,
      hreflang: [],
      related: [],
    });

    expect(page.urlPath).toBe('/cerca-lavoro-ticino/ricerca-test/');
  });
});

describe('localized city joiner in headline (issue #4397)', () => {
  // buildHeadline() used to hardcode the Italian "a" preposition when
  // joining keyword + city regardless of locale, so every non-IT page (3
  // of 4 locales, ~240k pages) rendered a grammatically wrong <title>/<h1>
  // (e.g. "Globus a Basel" on a DE page). Pin the per-locale joiner in
  // both places it's used.
  const JOINER_BY_LOCALE: Record<'it' | 'en' | 'de' | 'fr', string> = {
    it: 'a',
    en: 'in',
    de: 'in',
    fr: 'à',
  };

  for (const locale of ['it', 'en', 'de', 'fr'] as const) {
    it(`joins keyword + city with "${JOINER_BY_LOCALE[locale]}" on ${locale} pages`, () => {
      const distDir = makeDist();
      const page = renderClusterPage({
        distDir,
        dateStamp: '2026-07-18',
        ctx: {
          candidate: { slug: 'ricerca-globus-basel', locale, jobCount: 3, sampleTerms: ['globus Basel'], editorialCollision: null },
          keyword: 'globus',
          city: 'Basel',
          // 3 entries clears MIN_JOBS_FOR_INDEXABLE_CLUSTER so this renders
          // the full self-canonical page, not the below-floor bridge.
          matchingJobs: [
            { id: 'a', title: 'Job A', company: 'Globus', location: 'Basel', canton: 'BS', slug: 'job-a' },
            { id: 'b', title: 'Job B', company: 'Globus', location: 'Basel', canton: 'BS', slug: 'job-b' },
            { id: 'c', title: 'Job C', company: 'Globus', location: 'Basel', canton: 'BS', slug: 'job-c' },
          ],
          topCompanies: ['Globus'],
        } as any,
        enriched: undefined,
        hreflang: [],
        related: [],
      });

      const joiner = JOINER_BY_LOCALE[locale];
      expect(page.html).toContain(`<h1>Globus ${joiner} Basel`);
      expect(page.html).toMatch(new RegExp(`<title>Globus ${joiner} Basel`));
      // H1 and title share the same headline prefix — the audit's
      // `audit:h1-title-duplicates` check pairs them, so both must carry
      // the identical localized joiner (not just one of the two).
      const h1Match = page.html.match(/<h1>([^<]*)<\/h1>/);
      const titleMatch = page.html.match(/<title>([^<]*)<\/title>/);
      expect(h1Match?.[1].startsWith(`Globus ${joiner} Basel`)).toBe(true);
      expect(titleMatch?.[1].startsWith(`Globus ${joiner} Basel`)).toBe(true);
    });
  }
});

describe('related-search static job links', () => {
  it('removes whole-title markdown wrappers without corrupting a real triple-star brand', () => {
    const distDir = makeDist();
    const page = renderClusterPage({
      distDir,
      dateStamp: '2026-09-14',
      ctx: {
        candidate: { slug: 'ricerca-retail-lenzburg', locale: 'it', jobCount: 3, sampleTerms: ['retail Lenzburg'], editorialCollision: null },
        keyword: 'retail',
        city: 'Lenzburg',
        matchingJobs: [
          { id: 'bold', title: '**Specialista nel commercio al dettaglio EFZ &quot;Progettazione di esperienze di acquisto&quot;**', company: 'Coop', location: 'Lenzburg', canton: 'AG', slug: 'bold' },
          { id: 'brand', title: 'Verkaufsberater:in ***delicatessa 40-60% (w/m/d)', company: 'Globus', location: 'Luzern', canton: 'LU', slug: 'brand' },
          { id: 'plain', title: 'Retail Specialist', company: 'ACME', location: 'Zürich', canton: 'ZH', slug: 'plain' },
          { id: 'narrative', title: 'I need to see the current job data to understand the context and identify which job title needs translation. Let me check the job data files. The complete translation is: **Assistant Store Manager (m/w/d) 80-100% — Hägendorf** The translation breaks down as follows.', company: 'Lidl', location: 'Hägendorf', canton: 'SO', slug: 'narrative' },
        ],
        topCompanies: ['Coop'],
      } as any,
      enriched: undefined,
      hreflang: [],
      related: [],
    });

    expect(page.html).toContain('Specialista nel commercio al dettaglio EFZ');
    const main = page.html.slice(page.html.indexOf('<main'));
    expect(main).not.toContain('**Specialista');
    expect(main).toContain('***delicatessa 40-60%');
    expect(main).toContain('Assistant Store Manager (m/w/d) 80-100% — Hägendorf');
    expect(main).not.toContain('I need to see the current job data');
  });
});

describe('related search cluster SEO shell', () => {
  it('keeps the full SEO shell, indexation tags, SPA assets, and crawl links', () => {
    const distDir = makeDist();
    const page = renderClusterPage({
      distDir,
      dateStamp: '2026-05-25',
      ctx: {
        candidate: {
          slug: 'ricerca-data-analyst-lugano',
          locale: 'it',
          jobCount: 1,
          sampleTerms: ['data analyst Lugano'],
          editorialCollision: null,
        },
        keyword: 'data analyst',
        city: 'Lugano',
        matchingJobs: [],
        topCompanies: [],
      } as any,
      enriched: {
        slug: 'ricerca-data-analyst-lugano',
        locale: 'it',
        keyword: 'data analyst',
        city: 'Lugano',
        intro: 'Pagina di ricerca per data analyst a Lugano con offerte aggiornate, aziende attive, criteri di candidatura, stipendio in franchi, costi da frontaliere e strumenti per confrontare netto, cambio e copertura sanitaria prima di inviare una candidatura. La pagina aiuta a verificare mansioni, datore, località, contratto e percorso di candidatura prima di scegliere un\'offerta.',
        faqs: [],
      },
      hreflang: [
        { locale: 'it', url: 'https://frontaliereticino.ch/cerca-lavoro-ticino/ricerca-data-analyst-lugano/' },
        { locale: 'en', url: 'https://frontaliereticino.ch/en/find-jobs-ticino/search-data-analyst-lugano/' },
        { locale: 'de', url: 'https://frontaliereticino.ch/de/jobs-im-tessin/suche-data-analyst-lugano/' },
        { locale: 'fr', url: 'https://frontaliereticino.ch/fr/trouver-emploi-tessin/recherche-data-analyst-lugano/' },
      ],
      related: [
        { keyword: 'Rel 1', url: 'https://frontaliereticino.ch/cerca-lavoro-ticino/ricerca-rel-1/' },
        { keyword: 'Rel 2', url: 'https://frontaliereticino.ch/cerca-lavoro-ticino/ricerca-rel-2/' },
        { keyword: 'Rel 3', url: 'https://frontaliereticino.ch/cerca-lavoro-ticino/ricerca-rel-3/' },
        { keyword: 'Rel 4', url: 'https://frontaliereticino.ch/cerca-lavoro-ticino/ricerca-rel-4/' },
        { keyword: 'Rel 5', url: 'https://frontaliereticino.ch/cerca-lavoro-ticino/ricerca-rel-5/' },
      ],
    });

    expect(page.html).toMatch(/<meta name="?robots"? content="?index, follow/);
    expect(page.html).toContain('max-image-preview:large');
    expect(page.html).toMatch(/<link rel="?canonical"? href="https:\/\/frontaliereticino\.ch\/cerca-lavoro-ticino\/ricerca-data-analyst-lugano\/"/);
    expect(page.html).toMatch(/hreflang="?x-default"?/);
    expect(page.html).toContain('<script type="application/ld+json">');
    expect(page.html).not.toContain('https:/frontaliereticino.ch');
    expect(page.html).toContain(`/assets/${SPA_ENTRY_JS_FILENAME}`);
    expect(page.html).toContain(`/assets/${SPA_ENTRY_CSS_FILENAME}`);
    expect(page.html).toContain('<!--EJP_STRIPPED-->');
    expect(page.html).toContain('og:image');
    expect(page.html).toContain('Rel 4');
    expect(page.html).toContain('Rel 5');
  });

  it('restores the full prose context when the stripped shell would be thin', () => {
    const page = renderClusterPage({
      distDir: makeDist(),
      dateStamp: '2026-10-05',
      ctx: {
        candidate: {
          slug: 'ricerca-sparse-indexable',
          locale: 'en',
          jobCount: 3,
          sampleTerms: ['sparse indexable'],
          editorialCollision: null,
        },
        keyword: 'sparse indexable',
        city: null,
        matchingJobs: [
          { id: 'a', title: 'Job A', company: 'Co', location: 'Lugano', canton: 'TI', slug: 'job-a' },
          { id: 'b', title: 'Job B', company: 'Co', location: 'Lugano', canton: 'TI', slug: 'job-b' },
          { id: 'c', title: 'Job C', company: 'Co', location: 'Lugano', canton: 'TI', slug: 'job-c' },
        ],
        topCompanies: [],
      } as any,
      enriched: {
        slug: 'ricerca-sparse-indexable',
        locale: 'en',
        keyword: 'sparse indexable',
        city: null,
        intro: 'Short intro.',
        faqs: [],
      },
      hreflang: [],
      related: [],
    });
    const mainStart = page.html.indexOf('<main');
    const mainEnd = page.html.indexOf('</main>', mainStart) + '</main>'.length;
    const main = page.html.slice(mainStart, mainEnd);

    expect(page.html).not.toContain('<!--EJP_STRIPPED-->');
    expect(countHtmlBodyWords(main)).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
    expect(main).toContain('job-board-commuter-context');
  });

  it('does not put the manual multiplex slot on an AdSense-thin enriched cluster (#9244)', () => {
    const render = (intro: string) => renderClusterPage({
      distDir: makeDist(),
      dateStamp: '2026-09-21',
      ctx: {
        candidate: {
          slug: 'ricerca-thin-ad-test',
          locale: 'de',
          jobCount: 0,
          sampleTerms: ['thin ad test'],
          editorialCollision: null,
        },
        keyword: 'thin ad test',
        city: null,
        matchingJobs: [],
        topCompanies: [],
      } as any,
      enriched: {
        slug: 'ricerca-thin-ad-test',
        locale: 'de',
        keyword: 'thin ad test',
        city: null,
        intro,
        faqs: [],
      },
      hreflang: [],
      related: [],
    });
    const staticSlot = new RegExp(`data-ad-slot=["']?${AD_SLOTS.SSG_END_MULTIPLEX.slot}["']?`);

    expect(render('Kurzer einzigartiger Hinweis für neue Stellenangebote.').html).not.toMatch(staticSlot);
    expect(render(Array.from({ length: 160 }, (_, i) => `Inhalt${i}`).join(' ')).html).toMatch(staticSlot);
  });

  it('gates the related-search hub multiplex slot on the same AdSense threshold (#9244)', () => {
    const src = readFileSync(
      join(process.cwd(), 'build-plugins/relatedSearchClustersPlugin.ts'),
      'utf8',
    );

    expect(src).toContain('countHtmlBodyWords(hubBodyContentHtml) >= ADSENSE_THIN_WORDS');
    expect(src).not.toContain('endOfContentMultiplexHtml({ indexable: true })');
  });
});

describe('below-floor bridge floor decision (issue #4303 item 4 / run 29636707053)', () => {
  // Regression coverage for the sitemap leak fixed alongside CACHE_VERSION
  // v8: the locale-shard render-skip branch in closeBundle used to push
  // every cross-locale cluster URL into sitemapLocs unconditionally, without
  // checking whether renderClusterPage would actually render it as a
  // below-floor noindex bridge. Both call sites now share
  // `isClusterBelowFloor` as the single source of truth — these tests pin
  // that decision function directly and prove renderClusterPage's output
  // agrees with it, so the two can't silently diverge again.
  const belowFloorCtx = {
    candidate: { slug: 'ricerca-floor-test', locale: 'it', jobCount: 0, sampleTerms: ['floor test'], editorialCollision: null },
    keyword: 'floor test',
    city: null,
    matchingJobs: [],
    topCompanies: [],
  } as any;

  const aboveFloorCtx = {
    ...belowFloorCtx,
    matchingJobs: [
      { id: 'a', title: 'Job A', company: 'Co', location: 'Lugano', canton: 'TI', slug: 'job-a' },
      { id: 'b', title: 'Job B', company: 'Co', location: 'Lugano', canton: 'TI', slug: 'job-b' },
      { id: 'c', title: 'Job C', company: 'Co', location: 'Lugano', canton: 'TI', slug: 'job-c' },
    ],
  };

  it('is true below MIN_JOBS_FOR_INDEXABLE_CLUSTER with no enriched intro', () => {
    expect(isClusterBelowFloor(belowFloorCtx, undefined)).toBe(true);
  });

  it('is false at/above MIN_JOBS_FOR_INDEXABLE_CLUSTER', () => {
    expect(isClusterBelowFloor(aboveFloorCtx, undefined)).toBe(false);
  });

  it('is false below floor when a substantive AI-enriched intro exempts the cluster', () => {
    const enriched = {
      slug: 'ricerca-floor-test',
      locale: 'it',
      keyword: 'floor test',
      city: null,
      intro: Array.from({ length: 50 }, (_, i) => `parola-${i}`).join(' '),
      faqs: [],
    } as any;
    expect(isClusterBelowFloor(belowFloorCtx, enriched)).toBe(false);
  });

  it('keeps a below-floor cluster bridged when its enriched intro is short', () => {
    const enriched = {
      slug: 'ricerca-floor-test',
      locale: 'it',
      keyword: 'floor test',
      city: null,
      intro: 'Non-empty AI intro.',
      faqs: [],
    } as any;
    const page = renderClusterPage({
      distDir: makeDist(),
      dateStamp: '2026-07-18',
      ctx: belowFloorCtx,
      enriched,
      hreflang: [],
      related: [],
    });

    expect(page.html).toMatch(/<meta name="?robots"? content="?noindex,follow"?/);
    // The bridge, not the full page: the short intro is not rendered.
    expect(page.html).toContain('<!--REDIRECT_STUB-->');
    expect(page.html).not.toContain('Non-empty AI intro.');
  });

  it('is true below floor when the enriched intro is present but blank', () => {
    const enriched = { slug: 'ricerca-floor-test', locale: 'it', keyword: 'floor test', city: null, intro: '   ', faqs: [] } as any;
    expect(isClusterBelowFloor(belowFloorCtx, enriched)).toBe(true);
  });

  it('renderClusterPage emits a noindex self-canonical bridge with the real ads, when below floor', () => {
    const distDir = makeDist();
    const page = renderClusterPage({
      distDir,
      dateStamp: '2026-07-18',
      ctx: belowFloorCtx,
      enriched: undefined,
      hreflang: [],
      related: [],
    });

    expect(page.html).toMatch(/<meta name="?robots"? content="?noindex,follow"?/);
    // One signal: noindex. The canonical names the page itself, not the hub.
    expect(page.html).toMatch(new RegExp(`<link rel="?canonical"? href="${page.loc}"`));
    expect(page.html).not.toContain('<ul>');
  });

  it('a bridge lists the matching ads it has, and links them', () => {
    const page = renderClusterPage({
      distDir: makeDist(),
      dateStamp: '2026-07-18',
      ctx: { ...aboveFloorCtx, matchingJobs: aboveFloorCtx.matchingJobs.slice(0, 2) },
      enriched: undefined,
      hreflang: [],
      related: [],
    });
    expect(page.html).toContain('Annunci trovati');
    expect(page.html).toContain('/cerca-lavoro-ticino/job-a/');
    expect(page.html).toContain('Job B · Co · Lugano');
  });

  it('keeps a once-published page at two ads and drops it below that', () => {
    const jobs = aboveFloorCtx.matchingJobs;
    const at = (count: number, reachedSitemap: boolean) =>
      isClusterBelowFloor({ ...belowFloorCtx, matchingJobs: jobs.slice(0, count), reachedSitemap }, undefined);
    expect(at(2, false)).toBe(true);
    expect(at(2, true)).toBe(false);
    expect(at(1, true)).toBe(true);
    expect(at(3, false)).toBe(false);
  });

  describe('the «already in a sitemap» floor reads the URL ledger fail-closed', () => {
    const twoAds = () => ({
      ...aboveFloorCtx,
      cantonGroup: '_AGGREGATE_',
      matchingJobs: aboveFloorCtx.matchingJobs.slice(0, 2),
    });
    const render = (ctx: any) => renderClusterPage({
      distDir: makeDist(),
      dateStamp: '2026-07-18',
      ctx,
      enriched: undefined,
      hreflang: [],
      related: [],
    });
    const ledgerWith = (paths: string[]) => {
      const root = makeDist();
      mkdirSync(join(root, 'data'), { recursive: true });
      writeFileSync(
        join(root, 'data', 'url-first-seen.json'),
        JSON.stringify(Object.fromEntries(paths.map((path) => [path, '2026-01-01']))),
      );
      _resetForTests();
      return getTrafficEvidenceFilter(root);
    };
    afterEach(() => _resetForTests());

    it('aborts on an empty ledger instead of dropping indexed pages', () => {
      expect(() => markReachedSitemap(twoAds(), ledgerWith([]))).toThrow(/ledger is empty/);
    });

    it('keeps a two-ad cluster indexable when its URL is in the ledger', () => {
      const ctx = twoAds();
      markReachedSitemap(ctx, ledgerWith([new URL(render(twoAds()).loc).pathname]));
      expect(render(ctx).html).toMatch(/<meta name="?robots"? content="?index, follow/);
    });

    it('makes a two-ad cluster noindex when the ledger has no entry for it', () => {
      const ctx = twoAds();
      markReachedSitemap(ctx, ledgerWith(['/un-altra-pagina/']));
      expect(render(ctx).html).toMatch(/<meta name="?robots"? content="?noindex,follow"?/);
    });
  });

  it('renderClusterPage emits a self-canonical index,follow page at/above floor', () => {
    const distDir = makeDist();
    const page = renderClusterPage({
      distDir,
      dateStamp: '2026-07-18',
      ctx: aboveFloorCtx,
      enriched: undefined,
      hreflang: [],
      related: [],
    });

    expect(page.html).toMatch(/<meta name="?robots"? content="?index, follow/);
    expect(page.html).toContain('max-image-preview:large');
    expect(page.html).toContain(`<link rel=canonical href="${page.loc}"`);
  });

  it('does not link Ricerche correlate to a below-floor bridge', () => {
    const primary = {
      candidate: { slug: 'ricerca-primary', locale: 'it', jobCount: 3, sampleTerms: ['primary'], editorialCollision: null },
      keyword: 'primary',
      city: 'Biel/Bienne',
      matchingJobs: [
        { id: 'a', title: 'A', company: 'Co', location: 'Biel', canton: 'BE', slug: 'a' },
        { id: 'b', title: 'B', company: 'Co', location: 'Biel', canton: 'BE', slug: 'b' },
        { id: 'c', title: 'C', company: 'Co', location: 'Biel', canton: 'BE', slug: 'c' },
      ],
      topCompanies: ['Co'],
      cantonGroup: '_AGGREGATE_',
      legacyCantonGroup: 'BE',
    } as any;
    const belowFloor = {
      candidate: { slug: 'ricerca-secondary', locale: 'it', jobCount: 1, sampleTerms: ['secondary'], editorialCollision: null },
      keyword: 'secondary',
      city: 'Biel/Bienne',
      matchingJobs: [{ id: 'd', title: 'D', company: 'Co', location: 'Biel', canton: 'BE', slug: 'd' }],
      topCompanies: ['Co'],
      cantonGroup: '_AGGREGATE_',
      legacyCantonGroup: 'BE',
    } as any;

    expect(selectRelatedClusterLinks(primary, [primary, belowFloor], {})).toEqual([]);

    const enriched = {
      'it::ricerca-secondary': {
        slug: 'ricerca-secondary',
        locale: 'it',
        keyword: 'secondary',
        city: 'Biel/Bienne',
        intro: Array.from({ length: 50 }, (_, i) => `parola-${i}`).join(' '),
        faqs: [],
      },
    } as any;
    expect(selectRelatedClusterLinks(primary, [primary, belowFloor], enriched)).toHaveLength(1);
  });
});

describe('flat redirect bridge payload', () => {
  it('keeps noindex/canonical redirect and preview meta by default', () => {
    const sibling = `<!doctype html><html><head>
      <title>Sample title</title>
      <meta name="description" content="Long social description">
      <meta property="og:title" content="OG title">
      <meta property="og:description" content="OG description">
      <meta property="og:image" content="https://frontaliereticino.ch/og-image.png">
    </head><body></body></html>`;
    const bridge = buildFlatBridgeFromSibling(
      sibling,
      'https://frontaliereticino.ch/cerca-lavoro-ticino/sample/',
    );

    expect(bridge).toContain('<meta name="robots" content="noindex,follow">');
    expect(bridge).toContain('<link rel="canonical" href="https://frontaliereticino.ch/cerca-lavoro-ticino/sample/">');
    expect(bridge).toContain('location.replace');
    expect(bridge).toContain('og:image');
    expect(bridge).toContain('og:description');
    expect(bridge).toContain('Long social description');
  });

  it('emits related-search hub flat variants with the standard bridge builder', () => {
    const src = readFileSync(
      join(process.cwd(), 'build-plugins/relatedSearchClustersPlugin.ts'),
      'utf8',
    );

    expect(src).toContain('collector.add(flatPath, buildFlatBridgeFromSibling(out.html, out.loc));');
    expect(src).not.toContain('renderLeanFlatBridge');
    expect(src).not.toContain('collector.add(flatPath, out.html);');
  });

  it('writes hreflang only on self-canonical cluster pages, not their mirrors', () => {
    const src = readFileSync(
      join(process.cwd(), 'build-plugins/relatedSearchClustersPlugin.ts'),
      'utf8',
    );

    expect(src).toContain('const __clMirrorHtml = __clMirrorPaths.size > 0');
    expect(src).toContain('stripHreflangForClusterMirror(__clHtml)');
    expect(src).toContain('collector.add(indexPath, __clHtml);');
    expect(src).toContain('collector.add(mirrorIndexPath, __clMirrorHtml);');
  });
});
