import { repairOffensiveJobsInPlace } from '../scripts/lib/dedicated-crawler-common.mjs';
import { publicJobSlugHistory, safeJobDisplayTitle } from '../scripts/lib/offensive-term-guard.mjs';
import { ExpiredArchiveOwnerIndex, ExpiredSliceOverflow } from '../build-plugins/shared/expiredSliceOverflow';
import { jobCanonTarget } from '../infra/cloudflare-worker/locale-router.js';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  JOB_SEO_LOCALES,
  hasSearchLandingEligibleLocale,
  buildReservedHubSlugs,
  pickSearchLandingFallbackJobs,
  capSearchStatsLandingTitle,
  deriveJobCanton,
  deriveJobAddressLocality,
  deriveJobStreetAddress,
  expiredOffensiveAliasTarget,
  expiredOffensiveAliasTargetStaysStatic,
  groupCategoryListingJobs,
  normalizeCategoryListingKey,
} from '../build-plugins/jobsSeoPagesPlugin';
import { HUB_SLUG_BY_LOCALE } from '../build-plugins/seoHubsData';
import { JOB_RECENCY_LANDING_SLUGS } from '../build-plugins/jobRecencyLanding';
import { TITLE_MAX_CHARS, MIN_PEELED_TITLE_CHARS } from '../build-plugins/shared/titleSuffix';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('jobsSeoPagesPlugin search landing fallback', () => {
  it('keeps a later locale eligible when the first fallback locale is below the floor', () => {
    const matchingJobsByLocale = {
      it: [{ slug: 'it-1' }, { slug: 'it-2' }],
      en: [{ slug: 'en-1' }, { slug: 'en-2' }, { slug: 'en-3' }],
      de: [],
      fr: [],
    };

    expect(hasSearchLandingEligibleLocale(matchingJobsByLocale)).toBe(true);
    expect(
      JOB_SEO_LOCALES.filter((locale) => matchingJobsByLocale[locale].length >= 3),
    ).toEqual(['en']);
  });

  it('falls back to the first locale with matching jobs instead of assuming italian exists', () => {
    const matchingJobsByLocale = {
      it: [],
      en: [{ slug: 'search-retail-specialist' }],
      de: [],
      fr: [],
    };

    const fallback = pickSearchLandingFallbackJobs(matchingJobsByLocale);

    expect(fallback).toEqual([{ slug: 'search-retail-specialist' }]);
  });

  it('returns italian jobs first when they exist', () => {
    const matchingJobsByLocale = {
      it: [{ slug: 'ricerca-infermiere' }],
      en: [{ slug: 'search-nurse' }],
      de: [],
      fr: [],
    };

    const fallback = pickSearchLandingFallbackJobs(matchingJobsByLocale);

    expect(fallback).toEqual([{ slug: 'ricerca-infermiere' }]);
    expect(JOB_SEO_LOCALES).toEqual(['it', 'en', 'de', 'fr']);
  });
});

describe('jobsSeoPagesPlugin reserved hub slugs', () => {
  it('keeps all eight recency hubs out of expired-job fallback ownership', () => {
    const reserved = buildReservedHubSlugs();
    for (const locales of Object.values(JOB_RECENCY_LANDING_SLUGS)) {
      for (const slug of Object.values(locales)) expect(reserved.has(slug), slug).toBe(true);
    }
  });

  it('protects every localized canton hub slug from stale expired-job fallbacks', () => {
    const reserved = buildReservedHubSlugs();

    for (const locale of JOB_SEO_LOCALES) {
      for (const slug of Object.values(HUB_SLUG_BY_LOCALE[locale])) {
        expect(reserved.has(slug), `${locale}/${slug}`).toBe(true);
      }
    }
  });
});

describe('category listing inventory contract', () => {
  it('normalizes only canonical category keys before emitter and navigation share them', () => {
    expect(normalizeCategoryListingKey({ category: '  HEALTH ' })).toBe('health');
    expect(normalizeCategoryListingKey({ category: 'Healthcare' })).toBeNull();
    expect(normalizeCategoryListingKey({ category: '' })).toBeNull();

    const grouped = groupCategoryListingJobs([
      { id: 'h1', category: ' health ' },
      { id: 'h2', category: 'HEALTH' },
      { id: 'f1', category: 'finance' },
      { id: 'alias', category: 'healthcare' },
    ]);

    expect(grouped.get('health')?.map((job) => job.id)).toEqual(['h1', 'h2']);
    expect(grouped.get('finance')?.map((job) => job.id)).toEqual(['f1']);
    expect(grouped.has('other')).toBe(false);
  });
});

describe('job-card accessible names', () => {
  it('derives both static card names from their complete visible contents', () => {
    const source = readFileSync(resolve(__dirname, '../build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');

    expect(source).toContain('<a href="${href}" class="rja">');
    expect(source).toContain('<a href="${cHref}" class="cb">');
    expect(source).toContain('<div class="rjt">${esc(relatedTitle)}</div>');
    expect(source).toContain('<div class="rjs">${esc(rCompany)}${rLocation ? ` · ${esc(rLocation)}` : \'\'}</div>');
    expect(source).toContain('<div class="rjp">${esc(rSalary)}</div>');
    expect(source).not.toContain('aria-label="${esc(relatedTitle)} — ${esc(r.company)}"');
    expect(source).not.toContain('aria-label="${esc(anchorText)}"');
  });
});

describe('jobsSeoPagesPlugin static payload budget', () => {
  it('uses job-offer intent for Italian canton landing titles', () => {
    const source = readFileSync(resolve(__dirname, '../build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');

    expect(source).toContain('const title = buildCantonLandingTitle({ locale, cantonDisplay: display, count, year });');
    expect(source).toContain('const labels = buildCantonLocaleLabels(entry.locale, display, cantonCount, cantonTitleYear);');
  });

  it('does not inline the remote Google Fonts loader on every job detail page', () => {
    const source = readFileSync(resolve(__dirname, '../build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');

    expect(source).not.toContain('fonts.googleapis.com/css2?family=Manrope');
    expect(source).not.toContain('fonts.gstatic.com');
  });

  it('bounds company hub cards and ItemList entries while keeping the total explicit', () => {
    const source = readFileSync(resolve(__dirname, '../build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');

    expect(source).toContain('const COMPANY_JOB_PAYLOAD_CAP = JOBLIST_AD_EVERY_N * JOBLIST_AD_MAX_PER_LIST + 1;');
    expect(source).toContain('const listedCompanyJobs = companyJobs.slice(0, COMPANY_JOB_PAYLOAD_CAP);');
    expect(source).toContain('const cappedJobs = sortedJobs.slice(0, COMPANY_JOB_PAYLOAD_CAP);');
    expect(source).not.toContain('COMPANY_HUB_ITEMLIST_JOB_CAP');
    expect(source).not.toContain('COMPANY_CANTON_ITEMLIST_JOB_CAP');
    expect(source).not.toContain('const jobListHtml = jobCardListBody(companyJobs, locale);');
    expect(source).not.toContain('const openRolesListHtml = jobCardListBody(companyJobs, locale);');
    expect(source).not.toContain('const cappedJobs = sortedJobs;');
    expect(source).not.toContain('itemListElement: cappedJobs.slice(0, 10).map');
    expect(source).toContain('(${companyJobs.length})');
  });

  it('keeps curated employer openings before the long-form sections', () => {
    const source = readFileSync(resolve(__dirname, '../build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');
    const curatedBody = source.slice(
      source.indexOf('curatedBodyHtml = ['),
      source.indexOf('// Apply curated meta overrides so brand-queried SERPs show branded titles.'),
    );

    expect(curatedBody).toContain('sectionHeadings.openRoles');
    expect(curatedBody.indexOf('sectionHeadings.openRoles')).toBeLessThan(
      curatedBody.indexOf('sectionHeadings.about'),
    );
  });
});

describe('capSearchStatsLandingTitle (#3589 sibling: same escape-unaware title-budget class as eventDetailMetaTitle)', () => {
  it('leaves a short title untouched', () => {
    expect(capSearchStatsLandingTitle('Offerte di lavoro Infermiere in Svizzera')).toBe(
      'Offerte di lavoro Infermiere in Svizzera',
    );
  });

  it('never ends on a dangling function word, even when that costs length', () => {
    // The degenerate case, and the one that caught TWO review rounds. This title carries a
    // single content word inside a 20-char budget, so no prefix is both >= 10 chars AND
    // ends on a content word: the options are "Lavoro" (6, clean) or "Lavoro: e di il la"
    // (18, ends on an article). The tie breaks toward the clean ending.
    //
    // The first version of this test asserted only length/prefix/no-ellipsis and therefore
    // passed while shipping "Lavoro: e di il la" as the indexed <title> — the exact defect
    // class the whole PR exists to remove. Asserting the ENDING is the point.
    const rawTitle = 'Lavoro: e di il la per con in su tra fra Svizzera italiana';
    const capped = capSearchStatsLandingTitle(rawTitle, 20);

    expect(capped).not.toMatch(/[\s:,;.!?—–·-]$/);
    expect(capped).not.toMatch(/(^|\s)(di|in|per|con|il|la|e|su|tra|fra)$/);
    expect(capped.length).toBeGreaterThan(0);
    expect(rawTitle.startsWith(capped)).toBe(true);
    expect(capped.length).toBeLessThanOrEqual(20);
    expect(capped).not.toContain('…');
  });

  it('never ends mid-word either, even when the longer candidate looks clean', () => {
    // The stopword check alone is not enough: when no space sits before half the budget,
    // truncateClauseAware returns a raw slice, and a mid-word slice has NOTHING to peel — so
    // it passes the "clean" test unchanged. Here the ladder yields "Lavoro Amminis" (14, no
    // dangling stopword, but cut inside a word) while the peel yields "Lavoro" (6, whole
    // word). Before the boundary check the mid-word candidate won on length.
    const rawTitle = 'Lavoro Amministrazione Ticino';
    const capped = capSearchStatsLandingTitle(rawTitle, 14);

    expect(capped).toBe('Lavoro');
    // Stated as the general rule too, so a future refactor cannot satisfy it by luck.
    const nextChar = rawTitle.charAt(capped.length);
    expect(nextChar === '' || /[^\p{L}\p{N}]/u.test(nextChar)).toBe(true);
  });

  it('still prefers the longer candidate when it is BOTH long enough and unbroken', () => {
    // Guard against "fixing" this by always taking the short clean peel: the longer
    // candidate must still win whenever it ends on a real boundary. Different input and
    // budget from the cases above so this is not a subset of them.
    const rawTitle = 'Assistente amministrativa a Chiasso per studio legale';
    const capped = capSearchStatsLandingTitle(rawTitle, 28);
    expect(capped.length).toBeGreaterThan(MIN_PEELED_TITLE_CHARS);
    expect(capped.length).toBeLessThanOrEqual(28);
    expect(rawTitle.startsWith(capped)).toBe(true);
    expect(capped).not.toMatch(/(^|\s)(di|in|per|con|il|la|a|e)$/);
    const nextChar = rawTitle.charAt(capped.length);
    expect(nextChar === '' || /[^\p{L}\p{N}]/u.test(nextChar)).toBe(true);
  });

  it('keeps the peel when it clears the floor', () => {
    // Guard against "fix" by always hard-cutting: a healthy peel must still win,
    // otherwise the clause-aware truncation this file exists for is dead code.
    const rawTitle = 'Offerte di lavoro Infermiere qualificato in Svizzera italiana';
    const capped = capSearchStatsLandingTitle(rawTitle, 40);
    expect(capped.length).toBeGreaterThanOrEqual(MIN_PEELED_TITLE_CHARS);
    expect(capped.length).toBeLessThanOrEqual(40);
    // A peel never ends on a separator or a dangling function word.
    expect(capped).not.toMatch(/[\s:,;.!?—–·-]$/);
    expect(capped).not.toMatch(/\b(di|in|per|con|il|la|e)$/);
  });

  it('caps an overlong title on a whitespace boundary with NO ellipsis (titleSuffix.ts no-`…` policy)', () => {
    const rawTitle =
      'Offerte di lavoro Responsabile Amministrativo e Finanziario Senior in Svizzera';
    const capped = capSearchStatsLandingTitle(rawTitle);
    expect(capped.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
    expect(capped).not.toContain('…');
    expect(rawTitle.startsWith(capped)).toBe(true);
  });

  it('budgets on the ESCAPED length so a raw `&`/`<`/`>`/`"` in a crawled job-title keyword cannot push the rendered <title> past the cap', () => {
    // 41 raw chars, one `&` — fits the pre-fix raw-length budget (<=66)
    // untouched, but `&` -> `&amp;` on escape (the render layer applies
    // `esc(title)` exactly once), so the escaped length must still be
    // re-checked and truncated if it overflows.
    const rawTitle = 'Offerte di lavoro Sales & Marketing in Svizzera';
    expect(rawTitle.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
    const capped = capSearchStatsLandingTitle(rawTitle);
    const escapedLength = capped
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').length;
    expect(escapedLength).toBeLessThanOrEqual(TITLE_MAX_CHARS);
  });

  it('converges (does not loop forever / return empty) for a title with no whitespace to cut on', () => {
    const rawTitle = 'A'.repeat(120);
    const capped = capSearchStatsLandingTitle(rawTitle);
    expect(capped.length).toBeGreaterThan(0);
    expect(capped.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
  });
});

describe('deriveJobCanton — visible-page canton resolution', () => {
  it('trusts an explicit canton code that is a real Swiss canton', () => {
    expect(deriveJobCanton({ canton: 'BE' })).toBe('BE');
    expect(deriveJobCanton({ addressRegion: 'zh' })).toBe('ZH');
  });

  it('rejects a well-formed-but-fake canton code and infers from location text instead', () => {
    expect(deriveJobCanton({ canton: 'XX', location: 'Lugano' })).toBe('TI');
  });

  it('infers canton from addressLocality/location when no explicit canton is set', () => {
    expect(deriveJobCanton({ addressLocality: 'Bern' })).toBe('BE');
    expect(deriveJobCanton({ location: 'Winterthur' })).toBe('ZH');
  });

  it('falls back to the default canton (TI) when nothing resolves', () => {
    expect(deriveJobCanton({})).toBe('TI');
    expect(deriveJobCanton({ location: 'not a real place' })).toBe('TI');
  });
});

describe('deriveJobAddressLocality — visible-page locality sanitization (Hirslanden Bern leak)', () => {
  it('garbage/leaked free-text addressLocality never reaches the rendered page', () => {
    const locality = deriveJobAddressLocality(
      { addressLocality: 'Bern - Futsal Minerva Besetzung per: 1', location: 'Bern' },
      'BE',
    );
    expect(locality).not.toBe('Bern - Futsal Minerva Besetzung per: 1');
    expect(locality).toBe('Bern');
  });

  it('a real city from the WRONG canton is rejected, falling through to job.location then the canton capital', () => {
    const locality = deriveJobAddressLocality({ addressLocality: 'Bellinzona' }, 'BE');
    expect(locality).not.toBe('Bellinzona');
    expect(locality).toBe('Bern'); // BE canton-capital, no coherent location fallback available
  });

  it('accepts a real city that agrees with the resolved region', () => {
    expect(deriveJobAddressLocality({ addressLocality: 'Lugano' }, 'TI')).toBe('Lugano');
  });

  it('falls through to job.location when addressLocality is empty/invalid but location is coherent', () => {
    expect(deriveJobAddressLocality({ location: 'Winterthur' }, 'ZH')).toBe('Winterthur');
  });
});

describe('deriveJobStreetAddress — the listing\'s own street before canonical fallback', () => {
  it('returns no street when the listing states none, instead of a city-hall or capital street', () => {
    expect(deriveJobStreetAddress({ addressLocality: 'Weinfelden', canton: 'TG' }, 'Weinfelden')).toBe('');
    expect(deriveJobStreetAddress({ addressLocality: 'Pully', canton: 'VD' }, 'Pully')).toBe('');
    expect(deriveJobStreetAddress({ location: 'Lyssach · Bern' }, 'Bern')).toBe('');
    // Was "Piazza Riforma 1" (Lugano town hall) on every Lugano job.
    expect(deriveJobStreetAddress({ addressLocality: 'Lugano' }, 'Lugano')).toBe('');
    expect(deriveJobStreetAddress({ addressLocality: 'Zurich' }, 'Zurich')).toBe('');
  });

  it('keeps the job\'s own street and rejects a stored locality name', () => {
    expect(deriveJobStreetAddress({ streetAddress: 'Via Nassa 5', addressLocality: 'Lugano' }, 'Lugano')).toBe('Via Nassa 5');
    expect(deriveJobStreetAddress({ streetAddress: 'Lugano', addressLocality: 'Lugano' }, 'Lugano')).toBe('');
  });
});

describe('JobPosting locality equals the page locality (review of #9870)', () => {
  it('a known locality without a source address receives a complete local fallback', async () => {
    const { resolveJobPostingAddress } = await import('../build-plugins/shared/jobPostingSchema');
    const job = { addressLocality: 'Oerlikon', canton: 'ZH' };
    const region = deriveJobCanton(job);
    const pageLocality = deriveJobAddressLocality(job, region);
    const address = resolveJobPostingAddress({
      addressLocality: pageLocality,
      addressRegion: region,
      streetAddress: deriveJobStreetAddress(job, pageLocality),
    }, 'de');
    expect(pageLocality).toBe('Oerlikon');
    expect(address.addressLocality).toBe(pageLocality);
    expect(address.postalCode).toBe('8001');
    expect(address.streetAddress).toBe('Oerlikon');
  });
});

describe('expired translated slug aliases', () => {
  const clean = 'aiuto-muratore-example-lugano-abcdef12';
  const old = 'murder-aid-example-lugano-0123abcd';
  const archive = {
    title: 'Aiuto muratore',
    originalTitle: 'Aiuto muratore',
    company: 'Example',
    canton: 'TI',
    location: 'Lugano',
    slug: clean,
    slugByLocale: { it: clean, en: clean, de: clean, fr: clean },
    previousSlugsByLocale: { en: [old] },
  };

  it('resolves a localized bad alias to the same archived vacancy in each request language', () => {
    expect(expiredOffensiveAliasTarget(archive, old, 'en', () => false)).toBe(`/en/find-jobs-ticino/${clean}/`);
    expect(expiredOffensiveAliasTarget(archive, old, 'de', () => false)).toBe(`/de/jobs-im-tessin/${clean}/`);
    expect(expiredOffensiveAliasTarget(archive, old, 'fr', () => false)).toBe(`/fr/trouver-emploi-tessin/${clean}/`);
  });

  it('recovers an archived translation with no row id or locality in the old leaf', () => {
    const bad = 'pedophile-pour-la-classe-example-12345';
    const original = 'logopadin-example-bern-12345';
    const posting = {
      title: 'Logopädin',
      sourceLang: 'de',
      sourceIdentity: 'url:https://example.invalid/listings/12345',
      company: 'Example',
      canton: 'BE',
      location: 'Bern',
      slug: original,
      slugByLocale: { de: original, fr: bad },
      titleByLocale: { de: 'Logopädin', fr: 'Pédophile pour la classe' },
    };
    expect(repairOffensiveJobsInPlace([posting], { preferSourceSlug: true }))
      .toEqual({ records: 1, titles: 1, slugs: 1 });
    expect(posting.titleByLocale.fr).toBe('Logopädin');
    const rows = new Map<string, typeof posting>();
    const overflow = new ExpiredSliceOverflow<typeof posting>();
    const owners = new ExpiredArchiveOwnerIndex(rows, overflow, () => true);
    try {
      owners.add([posting], 0, () => 0, undefined, (row, slug) => {
        if (slug === bad) owners.observeRedirectClaim(row, slug);
      });
      expect(owners.matches(posting, bad)).toBe(false);
      expect(owners.matches(overflow.get(original)!, original)).toBe(true);
      const claim = owners.redirectClaim(bad)!;
      const target = expiredOffensiveAliasTarget(claim, bad, 'fr', () => false);
      expect(target).toBe(`/fr/trouver-emploi-berne/${original}/`);
      expect(jobCanonTarget({ alias: { fr: target } }, bad, 'fr')).toBe(target);
      expect(JSON.stringify(publicJobSlugHistory(posting))).not.toContain('pedophil');
      expect(safeJobDisplayTitle('Pédophile', 'fr', undefined, 'Référence non vérifiée'))
        .toBe('Référence non vérifiée');
      owners.observeRedirectClaim({ ...posting, sourceIdentity: 'url:https://example.invalid/listings/98765' }, bad);
      expect(owners.redirectClaim(bad)).toBeUndefined();
    } finally {
      overflow.close();
    }
  });

  it('preserves terminology documented in the employer title', () => {
    const posting = {
      ...archive,
      title: 'Murder investigator',
      originalTitle: 'Murder investigator',
      slugByLocale: { en: old },
    };
    expect(repairOffensiveJobsInPlace([posting], { preferSourceSlug: true }).records).toBe(0);
    expect(safeJobDisplayTitle('Murder investigator', 'en', posting, '')).toBe(posting.title);
    expect(publicJobSlugHistory(posting).previousSlugsByLocale).toEqual({ en: [old] });
  });

  it('keeps the historic page when an active job claims the archive target as a previous slug', () => {
    const activePreviousSlugs = new Set([clean]);
    expect(expiredOffensiveAliasTarget(archive, old, 'en', (slug) => activePreviousSlugs.has(slug))).toBeNull();
  });

  it('retains the Ticino alias target under a Bern-only rollout and blocks it when selected for the edge in Ticino', () => {
    const sectionSlugs = {
      ticino: { en: 'find-jobs-ticino', de: 'jobs-im-tessin', fr: 'trouver-emploi-tessin' },
      berna: { en: 'find-jobs-bern', de: 'jobs-in-bern', fr: 'trouver-emploi-berne' },
    };
    for (const locale of ['en', 'de', 'fr'] as const) {
      const target = expiredOffensiveAliasTarget(archive, old, locale, () => false)!;
      expect(expiredOffensiveAliasTargetStaysStatic(target, locale, sectionSlugs, true, ['berna'])).toBe(true);
      expect(expiredOffensiveAliasTargetStaysStatic(target, locale, sectionSlugs, true, ['ticino'])).toBe(false);
      expect(expiredOffensiveAliasTargetStaysStatic(target, locale, sectionSlugs, false, ['ticino'])).toBe(true);
    }
  });

  it('requires localized history, a source which does not contain the term, and a verified target', () => {
    expect(expiredOffensiveAliasTarget({ ...archive, previousSlugsByLocale: {}, previousSlugs: [old] }, old, 'en', () => false)).toBeNull();
    expect(expiredOffensiveAliasTarget({ ...archive, title: 'Murder investigator' }, old, 'en', () => false)).toBeNull();
    expect(expiredOffensiveAliasTarget({ ...archive, slugByLocale: { en: 'unrelated-vacancy-zurich' } }, old, 'en', () => false)).toBeNull();
  });
});
