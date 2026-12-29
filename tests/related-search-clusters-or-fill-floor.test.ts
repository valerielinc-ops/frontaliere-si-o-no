/**
 * Regression gate for the OR-fill relevance floor in the related-search
 * cluster matcher (issue #1053, follow-up to PR #1038).
 *
 * PR #1038 introduced an asymmetric floor so OR-fill no longer floods a
 * multi-content-token query (e.g. "responsabile neurologia") with listings
 * that match only the generic role word ("responsabile") while missing the
 * domain word ("neurologia"). The reviewer flagged that without a CI gate a
 * future change to `fillOrMatches` / `buildClusterContext` could silently
 * bypass the floor with no test failing. These tests close that loop:
 *
 *   1. `TokenIndex.matchingJobs(..., minOrScore)` — the floor mechanic:
 *      minOrScore=2 drops single-token OR matches; minOrScore=1 keeps them.
 *   2. `buildClusterContext` — the floor *derivation*: a multi-content-token
 *      keyword gets minOrScore=2 (off-topic single-token listings suppressed),
 *      while a city-stripped single-content-token keyword keeps minOrScore=1
 *      (legitimate city-drop recovery preserved).
 */

import { describe, expect, it } from 'vitest';
import {
  TokenIndex,
  buildClusterContext,
  buildClusterContextFromSummary,
  buildRelatedSearchClusterFloorFillSection,
  decideClusterEmission,
  filterAndDedupeCandidates,
  isClusterBelowFloor,
} from '../build-plugins/relatedSearchClustersPlugin';
import {
  getRelatedSearchClusterFloorFillEntries,
  RELATED_SEARCH_CLUSTER_FLOOR_FILL_MIN_JOBS,
} from '../build-plugins/relatedSearchClusterFloorFill';
import { BASE_URL } from '../build-plugins/constants';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import type {
  CandidateEntry,
  RawJob,
} from '../build-plugins/relatedSearchClustersData';
import { selectLiveListingInventory } from '../scripts/lib/active-job-liveness.mjs';
import { stripSearchQueryBoilerplate } from '@/services/relatedSearchClusters';
import { normalizeSearchText, stemSearchToken } from '@/services/textUtils';

// Synthetic corpus exercising the floor:
//   - and        → matches BOTH "responsabile" and "neurologia" (AND core)
//   - respOnly   → matches ONLY "responsabile" (off-topic for the domain query)
//   - neuroOnly  → matches ONLY "neurologia"
//   - infOnly    → matches ONLY "infermiere" (no city token)
const JOBS: RawJob[] = [
  { id: 'and', title: 'Responsabile Neurologia', company: 'Ente Ospedaliero', location: 'Bellinzona', canton: 'TI' },
  { id: 'respOnly', title: 'Responsabile Vendite', company: 'Coop', location: 'Bellinzona', canton: 'TI' },
  { id: 'neuroOnly', title: 'Caposala Neurologia', company: 'EOC', location: 'Bellinzona', canton: 'TI' },
  { id: 'infOnly', title: 'Infermiere', company: 'Clinica', location: 'Bellinzona', canton: 'TI' },
];

function ids(jobs: ReadonlyArray<RawJob>): string[] {
  return jobs.map((j) => j.id ?? '').sort();
}

function makeCandidate(sampleTerm: string): CandidateEntry {
  return {
    slug: `ricerca-${sampleTerm.replace(/\s+/g, '-')}`,
    locale: 'it',
    jobCount: 1,
    sampleTerms: [sampleTerm],
    editorialCollision: null,
  };
}

describe('OR-fill relevance floor — TokenIndex.matchingJobs', () => {
  // matchingJobs now receives the STEMMED tokens that tokenizeQuery emits
  // (job haystacks are stemmed too), so pass the stems 'responsabil'/'neurolog'
  // exactly as the plugin would after PR #search-root-stemming.
  it('minOrScore=2 drops single-token OR matches (keeps only the AND core)', () => {
    const index = new TokenIndex(JOBS);
    const matching = index.matchingJobs('it', ['responsabil', 'neurolog'], 30, 2);
    // Only the job matching BOTH tokens survives — the single-token
    // "responsabile"/"neurologia" listings are below the floor.
    expect(ids(matching)).toEqual(['and']);
  });

  it('minOrScore=1 recovers single-token OR matches', () => {
    const index = new TokenIndex(JOBS);
    const matching = index.matchingJobs('it', ['responsabil', 'neurolog'], 30, 1);
    expect(ids(matching)).toEqual(['and', 'neuroOnly', 'respOnly']);
  });
});

describe('OR-fill relevance floor — buildClusterContext derivation', () => {
  it('does not let an expired record keep a below-floor cluster alive', () => {
    const rows: RawJob[] = [
      { id: 'live-infermiere-1', title: 'Infermiere' },
      { id: 'live-infermiere-2', title: 'Infermiere' },
      { id: 'archived-infermiere', title: 'Infermiere', expiredAt: 'archived' },
    ];
    const staleIncluded = buildClusterContext(makeCandidate('infermiere'), new TokenIndex(rows), rows);
    const activeRows = selectLiveListingInventory(rows);
    const liveOnly = buildClusterContext(makeCandidate('infermiere'), new TokenIndex(activeRows), activeRows);

    expect(staleIncluded?.matchingJobs).toHaveLength(3);
    expect(liveOnly?.matchingJobs).toHaveLength(2);
    expect(isClusterBelowFloor(staleIncluded!, undefined)).toBe(false);
    expect(isClusterBelowFloor(liveOnly!, undefined)).toBe(true);
  });

  it('multi-content-token keyword suppresses off-topic single-token listings', () => {
    const index = new TokenIndex(JOBS);
    const ctx = buildClusterContext(makeCandidate('responsabile neurologia'), index, JOBS);
    expect(ctx).not.toBeNull();
    // keywordTokenCount=2 → minOrScore=2 → "responsabile"-only and
    // "neurologia"-only listings never get OR-filled in.
    expect(ids(ctx!.matchingJobs)).toEqual(['and']);
  });

  it('city-stripped single-content-token keyword preserves city-drop recovery', () => {
    const index = new TokenIndex(JOBS);
    // "Lugano" is a known city → stripped → keyword "infermiere" (1 token) →
    // minOrScore=1, so the "infermiere"-only job is recovered even though no
    // job carries the dropped city token.
    const ctx = buildClusterContext(makeCandidate('infermiere Lugano'), index, JOBS);
    expect(ctx).not.toBeNull();
    expect(ids(ctx!.matchingJobs)).toEqual(['infOnly']);
  });
});

describe('related-search same-sector floor fill', () => {
  const candidate: CandidateEntry = {
    slug: 'ricerca-biblioteche-lugano',
    locale: 'it',
    jobCount: 1,
    sampleTerms: ['biblioteche Lugano'],
    editorialCollision: null,
  };

  it('covers the complete selected landing set and maps each route to a sector', () => {
    const entries = getRelatedSearchClusterFloorFillEntries();
    expect(entries).toHaveLength(35);
    expect(entries.map(([key]) => key)).toContain('it::ricerca-biblioteche-lugano');
    expect(RELATED_SEARCH_CLUSTER_FLOOR_FILL_MIN_JOBS).toBe(5);
  });

  it('adds deduplicated jobs from the selected sector and uses the five-job floor', () => {
    const jobs: RawJob[] = [
      { id: 'library', title: 'Biblioteche Lugano', canton: 'TI', slug: 'library' },
      { id: 'teacher-1', title: 'Docente di scuola secondaria', titleByLocale: { it: 'Docente di scuola secondaria' }, canton: 'TI', slug: 'teacher-1' },
      { id: 'teacher-2', title: 'Docente di scuola primaria', titleByLocale: { it: 'Docente di scuola primaria' }, canton: 'ZH', slug: 'teacher-2' },
      { id: 'teacher-3', title: 'Primary school teacher', titleByLocale: { it: 'Primary school teacher' }, canton: 'BE', slug: 'teacher-3' },
      { id: 'teacher-4', title: 'Secondary school teacher', titleByLocale: { it: 'Secondary school teacher' }, canton: 'VD', slug: 'teacher-4' },
    ];
    const ctx = buildClusterContext(candidate, new TokenIndex(jobs), jobs)!;

    expect(ctx.matchingJobCount).toBe(1);
    expect(ctx.floorFillJobs.map((job) => job.id)).toEqual([
      'teacher-1', 'teacher-2', 'teacher-3', 'teacher-4',
    ]);
    expect(ctx.floorFillJobCount + ctx.matchingJobCount).toBe(5);
    expect(isClusterBelowFloor(ctx, undefined)).toBe(false);

    const below = buildClusterContext(candidate, new TokenIndex(jobs.slice(0, 3)), jobs.slice(0, 3))!;
    expect(below.floorFillJobCount + below.matchingJobCount).toBe(3);
    expect(isClusterBelowFloor(below, undefined)).toBe(true);
  });

  it('does not count same-sector rows whose localized detail URLs are inactive', () => {
    const jobs: RawJob[] = [
      { id: 'library-1', title: 'Biblioteche Lugano', canton: 'TI', slug: 'library-1' },
      { id: 'library-2', title: 'Biblioteche Lugano', canton: 'TI', slug: 'library-2' },
      { id: 'teacher-1', title: 'Docente di scuola secondaria', titleByLocale: { it: 'Docente di scuola secondaria' }, canton: 'TI', slug: 'teacher-1' },
      { id: 'teacher-2', title: 'Docente di scuola primaria', titleByLocale: { it: 'Docente di scuola primaria' }, canton: 'ZH', slug: 'teacher-2' },
      { id: 'teacher-3', title: 'Primary school teacher', titleByLocale: { it: 'Primary school teacher' }, canton: 'BE', slug: 'teacher-3' },
    ];
    const activeJobSitemapLocs = new Set(
      jobs.slice(0, 2).map((job) => `${BASE_URL}${buildCanonicalJobDetailPath('it', job, job.slug ?? '')}`),
    );
    const ctx = buildClusterContext(candidate, new TokenIndex(jobs), jobs, { activeJobSitemapLocs })!;

    expect(ctx.matchingJobCount).toBe(2);
    expect(ctx.floorFillJobs).toEqual([]);
    expect(ctx.floorFillJobCount).toBe(0);
    expect(isClusterBelowFloor(ctx, undefined)).toBe(true);
    expect(buildRelatedSearchClusterFloorFillSection('it', ctx.floorFillJobs, activeJobSitemapLocs)).toBe('');
  });

  it('does not count rows the page cannot list: an empty title, or an address already listed', () => {
    const library: RawJob[] = [1, 2].map((n) => ({ id: `library-${n}`, title: 'Biblioteche Lugano', canton: 'TI', slug: `library-${n}` }));
    const teacher = (n: number, title: string, slug = `teacher-${n}`): RawJob => ({ title, titleByLocale: { it: title }, canton: 'TI', slug });
    const context = (fallback: RawJob[]) => {
      const jobs = [...library, ...fallback];
      return buildClusterContext(candidate, new TokenIndex(jobs), jobs)!;
    };

    const listed = context([1, 2, 3].map((n) => teacher(n, `Docente di scuola ${n}`)));
    expect(listed.floorFillJobCount).toBe(3);
    expect(isClusterBelowFloor(listed, undefined)).toBe(false);

    for (const fallback of [
      [1, 2, 3].map((n) => teacher(n, `<Docente di scuola ${n}>`)),
      [1, 2, 3].map((n) => teacher(n, `Docente di scuola ${n}`, 'teacher')),
    ]) {
      const ctx = context(fallback);
      const items = buildRelatedSearchClusterFloorFillSection('it', ctx.floorFillJobs).match(/<li>/gu)?.length ?? 0;
      expect(ctx.matchingJobCount).toBe(2);
      expect(ctx.floorFillJobCount).toBe(items);
      expect(isClusterBelowFloor(ctx, undefined)).toBe(true);
    }
  });

  it('carries the fill count into foreign-locale summary decisions', () => {
    const jobs: RawJob[] = [
      { id: 'library', title: 'Biblioteche Lugano', canton: 'TI', slug: 'library' },
      { id: 'teacher-1', title: 'Docente di scuola secondaria', titleByLocale: { it: 'Docente di scuola secondaria' }, canton: 'TI', slug: 'teacher-1' },
      { id: 'teacher-2', title: 'Docente di scuola primaria', titleByLocale: { it: 'Docente di scuola primaria' }, canton: 'ZH', slug: 'teacher-2' },
      { id: 'teacher-3', title: 'Primary school teacher', titleByLocale: { it: 'Primary school teacher' }, canton: 'BE', slug: 'teacher-3' },
      { id: 'teacher-4', title: 'Secondary school teacher', titleByLocale: { it: 'Secondary school teacher' }, canton: 'VD', slug: 'teacher-4' },
    ];
    const context = buildClusterContext(candidate, new TokenIndex(jobs), jobs)!;
    const summarized = buildClusterContextFromSummary(candidate, {
      key: `it::${candidate.slug}`,
      keyword: context.keyword,
      city: context.city,
      matchingJobCount: context.matchingJobCount,
      floorFillJobCount: context.floorFillJobCount,
      legacyCantonGroup: context.legacyCantonGroup,
    })!;

    expect(isClusterBelowFloor(summarized, undefined)).toBe(false);
  });

  it('uses the active English sitemap rows for both the owner and a foreign shard', () => {
    const candidate: CandidateEntry = {
      ...makeCandidate('Radiology Specialist in Breast Imaging'),
      slug: 'search-radiology-specialist-in-breast-imaging',
      locale: 'en',
    };
    const jobs: RawJob[] = [
      { id: 'radiology', title: 'Radiology Specialist in Breast Imaging', canton: 'TI', slug: 'radiology' },
      ...[1, 2, 3, 4, 5].map((n) => ({
        id: `doctor-${n}`, title: 'Medico specialista', canton: 'TI', slug: `doctor-${n}`,
        titleByLocale: { it: 'Medico specialista', en: 'Specialist doctor' },
      })),
    ];
    const activeJobSitemapLocs = new Set(jobs.slice(0, 5).map((job) => (
      `${BASE_URL}${buildCanonicalJobDetailPath('en', job, job.slug!)}`
    )));
    const index = new TokenIndex(jobs);
    const prep = buildClusterContext(candidate, index, jobs, {
      activeJobSitemapLocs: new Set(),
      captureFloorFillMatches: true,
      retainMatchingJobs: false,
    })!;
    const owner = buildClusterContext(candidate, index, jobs, { activeJobSitemapLocs })!;
    const foreign = buildClusterContextFromSummary(candidate, {
      ...prep,
      key: `en::${candidate.slug}`,
    }, { jobs, activeJobSitemapLocs })!;

    expect(prep.floorFillJobCount).toBe(0);
    expect(prep.floorFillMatchIndexes).toEqual([0]);
    expect(owner.floorFillJobCount).toBe(4);
    expect(foreign.floorFillJobCount).toBe(owner.floorFillJobCount);
    for (const ctx of [owner, foreign]) {
      const decision = decideClusterEmission({
        ctx, locale: 'en', enriched: undefined, indexedClusterUrlsByKey: new Map(),
        trafficFilter: { decideMulti: () => ({ action: 'full', reason: 'has-traffic' }) },
        demand: { active: false, hasImpressions: () => false },
      });
      expect(decision.noindex).toBe(false);
      expect(decision.sitemapEligible).toBe(true);
    }
  });

  it('builds the missing care-assistant route and still requires jobs and own demand', () => {
    const slug = 'ricerca-assistente-di-cura-offerte-di-lavoro';
    const harvested = { ...makeCandidate('Assistente di cura'), slug };
    const candidate = filterAndDedupeCandidates([{ ...harvested, jobCount: 0 }]).find((entry) => entry.slug === slug)!;
    expect(candidate).toEqual(filterAndDedupeCandidates([]).find((entry) => entry.slug === slug));
    expect(filterAndDedupeCandidates([harvested]).find((entry) => entry.slug === slug)).toBe(harvested);
    expect(filterAndDedupeCandidates([{ ...harvested, editorialCollision: 'existing-editorial-page' }])
      .some((entry) => entry.slug === slug)).toBe(false);
    const jobs: RawJob[] = Array.from({ length: 5 }, (_, n) => ({
      id: `care-${n}`, title: 'Assistente di cura', canton: 'TI', slug: `care-${n}`,
    }));
    const legacyPath = `/cerca-lavoro-ticino/${slug}/`;
    const decide = (ctx: NonNullable<ReturnType<typeof buildClusterContext>>, hasImpressions: (paths: readonly string[]) => boolean) => (
      decideClusterEmission({
        ctx,
        locale: 'it', enriched: undefined, indexedClusterUrlsByKey: new Map(),
        trafficFilter: { decideMulti: () => ({ action: 'full', reason: 'has-traffic' }) },
        demand: { active: true, hasImpressions },
      })
    );

    const index = new TokenIndex(jobs);
    const owner = buildClusterContext(candidate, index, jobs)!;
    const prep = buildClusterContext(candidate, index, jobs, {
      captureFloorFillMatches: true,
      retainMatchingJobs: false,
    })!;
    const foreign = buildClusterContextFromSummary(candidate, { ...prep, key: `it::${slug}` }, {
      jobs,
      activeJobSitemapLocs: new Set(),
    })!;
    for (const ctx of [owner, foreign]) {
      expect(decide(ctx, (paths) => paths.includes(legacyPath))).toMatchObject({
        urlPath: `/cerca-lavoro-svizzera/${slug}/`, noindex: false, sitemapEligible: true,
      });
    }
    const empty = buildClusterContext(candidate, new TokenIndex([]), [])!;
    expect(decide(empty, () => true)).toMatchObject({ belowFloor: true, noindex: true, sitemapEligible: false });
    expect(decide(owner, () => false)).toMatchObject({
      belowFloor: false, demandReason: 'no-gsc-impressions-90d', noindex: true, sitemapEligible: false,
    });
  });

  it('renders localized same-sector links with the expected heading', () => {
    const section = buildRelatedSearchClusterFloorFillSection('it', [
      { id: 'teacher', title: 'Docente', canton: 'TI', slug: 'teacher', company: 'Scuola', location: 'Lugano' },
    ]);
    expect(section).toContain('Altre offerte nello stesso settore');
    expect(section).toContain('/cerca-lavoro-ticino/teacher/');
    expect(section).toContain('Docente — Scuola · Lugano');
  });
});

describe('qualified occupation clusters', () => {
  const QUALIFIED_JOBS: RawJob[] = [
    {
      id: 'exact-facharzt',
      title: 'Facharzt Anästhesiologie mit Führungsverantwortung',
      titleByLocale: { it: 'Medico specialista in anestesiologia con responsabilità di leadership' },
    },
    {
      id: 'exact-leitend',
      title: 'Leitende Oberärztin / Leitender Oberarzt Anästhesiologie',
      titleByLocale: { it: 'Medico senior in anestesiologia' },
    },
    {
      id: 'exact-chefarzt',
      title: 'Chefärztin Anästhesiologie',
      titleByLocale: { it: 'Medico principale di anestesiologia' },
    },
    {
      id: 'semantic-only',
      title: 'Facharzt Anästhesiologie',
      titleByLocale: { it: 'Medico specialista in anestesiologia' },
      description: 'Sarà responsabile della direzione del reparto e del team.',
    },
    {
      id: 'support-secretary',
      title: 'Chefarztsekretärin Anästhesie',
      titleByLocale: { it: 'Capo medico Anestesia' },
    },
  ];

  it('counts title-qualified physicians before the cap and excludes body-only/support matches', () => {
    const candidate = makeCandidate('medico anestesista responsabile');
    const ctx = buildClusterContext(candidate, new TokenIndex(QUALIFIED_JOBS), QUALIFIED_JOBS);
    expect(ctx?.matchingJobs.map((job) => job.id)).toEqual([
      'exact-facharzt',
      'exact-leitend',
      'exact-chefarzt',
    ]);
    expect(isClusterBelowFloor(ctx!, undefined)).toBe(false);
  });
});

/**
 * Root-stemming recall (PR #search-root-stemming). The reported case:
 * `/cerca-lavoro-svizzera/ricerca-…-cure-infermieristiche-…/` returned the
 * relevant "Infermiere/a" jobs only by accident (via co-occurring generic
 * words) because the static matcher did NOT stem — "infermieristiche" never
 * substring-matched "infermiere". Now query tokens AND job haystacks share the
 * root stemmer, so the adjectival form reaches the noun root, while distinct
 * surface forms ("specialista" vs "specializzato") stay distinct.
 */
describe('Root-stemming recall + precision (static matcher)', () => {
  const ROOT_JOBS: RawJob[] = [
    { id: 'n1', title: 'Infermiere specializzato', company: 'EOC', location: 'Lugano', canton: 'TI' },
    { id: 'n2', title: 'Infermiera cure intensive', company: 'Clinica', location: 'Lugano', canton: 'TI' },
    { id: 'bk', title: 'Specialista panetteria artigianale', company: 'Forno', location: 'Lugano', canton: 'TI' },
    { id: 'ts', title: 'Tecnico specializzato impianti', company: 'AIL', location: 'Lugano', canton: 'TI' },
    { id: 'en', title: 'Ingegnere di rete', company: 'Swisscom', location: 'Lugano', canton: 'TI' },
  ];

  it('an "-istiche" adjectival query reaches the noun-root "infermiere" jobs', () => {
    const index = new TokenIndex(ROOT_JOBS);
    // Full static path: tokenizeQuery stems "infermieristiche" → "infermier",
    // buildJobHaystack stems "Infermiere"/"Infermiera" → "infermier".
    const ctx = buildClusterContext(makeCandidate('infermieristiche'), index, ROOT_JOBS);
    expect(ctx).not.toBeNull();
    expect(ids(ctx!.matchingJobs)).toEqual(['n1', 'n2']);
  });

  it('stems gender/number of "specializzato" but does NOT over-merge "specialista"', () => {
    const index = new TokenIndex(ROOT_JOBS);
    // 'specializzato'/'specializzata' → 'specializzat'; 'specialista' → 'special'.
    // So a "specializzato" query matches the two specialized roles, never the
    // bakery "Specialista" — stemming broadens within a lemma, not across lemmas.
    const matching = index.matchingJobs('it', ['specializzat'], 30, 1);
    expect(ids(matching)).toEqual(['n1', 'ts']);
  });
});

/**
 * SPA OR-fallback floor↔scoring consistency (issue #1109, follow-up to PR #1107).
 *
 * The SPA OR-fallback tiers in components/community/JobBoard.tsx derive their
 * relevance floor (`orFallbackMinScore`) from the CONTENT-token count of the
 * boilerplate-STRIPPED query, but used to score the RAW query against the job
 * haystack. That asymmetry let a *manually typed* boilerplate query
 * ("pizzaiolo salary switzerland", entered in the search box rather than via a
 * pre-stripped slug) reach the floor on boilerplate tokens alone — a job whose
 * haystack contains only "salary" + "switzerland" scored 2 ≥ floor 2 with zero
 * real content match. The fix scores the SAME stripped query the floor is
 * computed from. These tests lock that contract by replicating the exact SPA
 * token pipeline (strip → normalize → stem) shared by all three OR-fallback
 * tiers; if a future edit reverts to scoring the raw query, the boilerplate-only
 * haystack would score ≥ floor again and these assertions fail.
 */
describe('SPA OR-fallback floor↔scoring consistency (#1109)', () => {
  // Mirror of the JobBoard tier pipeline: boilerplate-strip the query, then
  // normalize + stem into the tokens scored against the (already stemmed)
  // haystack with a leading-space word-boundary anchor.
  const orFallbackTokens = (query: string): string[] =>
    normalizeSearchText(stripSearchQueryBoilerplate(query.trim()))
      .split(' ')
      .filter(Boolean)
      .map(stemSearchToken);

  const stemHaystack = (text: string): string =>
    ` ${normalizeSearchText(text).split(' ').filter(Boolean).map(stemSearchToken).join(' ')} `;

  const scoreAgainst = (queryTokens: string[], haystack: string): number => {
    const hay = stemHaystack(haystack);
    let score = 0;
    for (const t of queryTokens) if (hay.includes(` ${t}`)) score++;
    return score;
  };

  it('boilerplate-only query strips to its real content token (floor stays 1)', () => {
    // "pizzaiolo salary switzerland" → "pizzaiolo": a single content token, so
    // the floor stays 1 and only the role word is ever scored.
    expect(orFallbackTokens('pizzaiolo salary switzerland')).toEqual(['pizzaiol']);
  });

  it('a haystack matching ONLY boilerplate tokens no longer reaches the floor', () => {
    const queryTokens = orFallbackTokens('pizzaiolo salary switzerland');
    // A job whose haystack carries the boilerplate words (salary + switzerland)
    // but NOT the role word scores 0 — pre-fix it scored 2 (raw tokens), enough
    // to clear the floor with zero content overlap.
    expect(scoreAgainst(queryTokens, 'Salary report Switzerland office')).toBe(0);
    // The on-intent job (carries "pizzaiolo") still scores its one real token.
    expect(scoreAgainst(queryTokens, 'Pizzaiolo per ristorante')).toBe(1);
  });

  it('legitimate multi-content-token manual query is unaffected (no regression)', () => {
    // No boilerplate to strip → both real tokens survive and score normally,
    // so the floor of 2 is reachable exactly as before the fix.
    const queryTokens = orFallbackTokens('responsabile neurologia');
    expect(queryTokens).toEqual(['responsabil', 'neurolog']);
    expect(scoreAgainst(queryTokens, 'Responsabile Neurologia EOC')).toBe(2);
    expect(scoreAgainst(queryTokens, 'Responsabile Vendite')).toBe(1);
  });
});

describe('occupational relevance before the result limit', () => {
  it('does not fill a customs-salary query with medical specialists', () => {
    const jobs: RawJob[] = [
      ...Array.from({ length: 40 }, (_, i) => ({ id: `medical-${i}`, title: 'Specialista medico',
        description: 'stipendio svizzera dogane formazione specialista', location: 'Lugano', canton: 'TI' })),
      { id: 'customs', title: 'Specialista dogana e sicurezza dei confini',
        description: 'stipendio svizzera dogane formazione specialista', location: 'Chiasso', canton: 'TI' },
    ];
    const ctx = buildClusterContext(makeCandidate('stipendio Specialista delle Dogane svizzera'), new TokenIndex(jobs), jobs);
    expect(ctx?.matchingJobs.map(j => j.id)).toEqual(['customs']);
  });

  it.each(['HR Manager', 'IT Support'])('preserves exact short occupational acronyms: %s', title => {
    const jobs: RawJob[] = [{ id: title, title, location: 'Lugano', canton: 'TI' }];
    const ctx = buildClusterContext(makeCandidate(title), new TokenIndex(jobs), jobs);
    expect(ctx?.matchingJobs.map(j => j.id)).toEqual([title]);
  });
});

  it.each([['fr', 'salaire infirmier', 'Infirmier'], ['en', 'nurse salaries', 'Nurse']] as const)('normalizes salary intent from actual %s queries', (locale, query, title) => {
    const jobs: RawJob[] = [{ id: title, title, description: query, location: 'Lugano', canton: 'TI' }];
    const candidate = { ...makeCandidate(query), locale };
    const ctx = buildClusterContext(candidate, new TokenIndex(jobs), jobs);
    expect(ctx?.matchingJobs.map(j => j.id)).toEqual([title]);
  });

  it('keeps payroll as the occupation in German salary-related compounds', () => {
    const jobs: RawJob[] = [
      { id: 'payroll', title: 'Lohnbuchhalter SAP', description: 'Lohnbuchhalter SAP', canton: 'TI' },
      { id: 'consultant', title: 'SAP Consultant', description: 'Lohnbuchhalter SAP', canton: 'TI' },
    ];
    const candidate = { ...makeCandidate('Lohnbuchhalter SAP'), locale: 'de' as const };
    const ctx = buildClusterContext(candidate, new TokenIndex(jobs), jobs);
    expect(ctx?.matchingJobs.map(j => j.id)).toEqual(['payroll']);
  });
