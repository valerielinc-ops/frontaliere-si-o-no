/**
 * P1 noindex plan (2026-10-24): expired-job soft-landings leave the index 30
 * days after expiry unless Search Console still shows them. Robots and sitemap
 * only — page, links and JSON-LD stay (another agent owns JobPosting).
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  EXPIRED_JOB_INDEX_GRACE_DAYS,
  isExpiredJobDemandIndexable,
} from '../build-plugins/shared/expiredJobIndexPolicy';
import { buildExpiredSoftLandingPageInput } from '../build-plugins/shared/incrementalManifest.mjs';
import {
  buildGscDemandEvidence,
  GSC_DEMAND_MIN_IMPRESSED_PATHS,
} from '../build-plugins/shared/trafficEvidenceFilter';
import {
  collectRegistryOwnersOfCandidates,
  demandRouteKey,
  expiredDemandRoutePaths,
  normalizeDemandRoutePath,
} from '../build-plugins/shared/expiredDemandRoutes';
import { expiredJobSitemapLocales } from '../build-plugins/shared/expiredJobSitemapPolicy';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { AGGREGATE_KEY, resolveCantonFromSection } from '../build-plugins/shared/cantonSection';

const NOW = Date.parse('2026-10-24T00:00:00Z');
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const none = { active: true, hasImpressions: () => false };
const any = { active: true, hasImpressions: () => true };
const paths = ['/cerca-lavoro-ticino/x/', '/en/find-jobs-ticino/x/'];

describe('isExpiredJobDemandIndexable', () => {
  it('keeps a job that expired less than 30 days ago', () => {
    expect(EXPIRED_JOB_INDEX_GRACE_DAYS).toBe(30);
    expect(isExpiredJobDemandIndexable({ expiredAt: daysAgo(29), paths }, none, NOW)).toBe(true);
  });

  it('noindexes an older job without impressions, keeps it with impressions', () => {
    expect(isExpiredJobDemandIndexable({ expiredAt: daysAgo(31), paths }, none, NOW)).toBe(false);
    expect(isExpiredJobDemandIndexable({ expiredAt: daysAgo(31), paths }, any, NOW)).toBe(true);
  });

  it('probes every path of the job', () => {
    const asked: string[][] = [];
    const probe = { active: true, hasImpressions: (p: readonly string[]) => { asked.push([...p]); return false; } };
    isExpiredJobDemandIndexable({ expiredAt: daysAgo(60), paths }, probe, NOW);
    expect(asked).toEqual([paths]);
  });

  it('never noindexes on unknown age or dormant evidence', () => {
    expect(isExpiredJobDemandIndexable({ expiredAt: '', paths }, none, NOW)).toBe(true);
    expect(isExpiredJobDemandIndexable({ expiredAt: 'not-a-date', paths }, none, NOW)).toBe(true);
    expect(isExpiredJobDemandIndexable(
      { expiredAt: daysAgo(400), paths },
      { active: false, hasImpressions: () => false },
      NOW,
    )).toBe(true);
  });
});

describe('expired soft-landing incremental input', () => {
  const base = {
    job: { slug: 'x' }, locale: 'it', slug: 'x', path: '/cerca-lavoro-ticino/x/', title: 'X',
    trackingPaths: { it: '/cerca-lavoro-ticino/x/' }, company: '', location: '', canton: 'TI',
    sector: '', contract: '', datePosted: '', expiredAt: daysAgo(40), gscQueries: [],
    currentYear: 2026, candidatePaths: [], prosePaths: [], keepProse: false, action: 'full',
    expiredPayloadJson: '', postalCode: '', derivedFromUnhashedSource: false,
  };

  it('an indexable page keeps its pre-P1 input (no needless re-render)', () => {
    expect(buildExpiredSoftLandingPageInput({ ...base } as any))
      .toEqual(buildExpiredSoftLandingPageInput({ ...base, demandIndexable: true } as any));
  });

  it('a demand-noindexed page changes its input, so a cached index,follow page is not reused', () => {
    const noindexed = buildExpiredSoftLandingPageInput({ ...base, demandIndexable: false } as any);
    expect(noindexed).toMatchObject({ demandNoindex: true });
  });
});

describe('jobsSeoPagesPlugin wiring', () => {
  const src = fs.readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'build-plugins/jobsSeoPagesPlugin.ts'),
    'utf8',
  );

  it('the robots verdict and the incremental input read the same per-job variable', () => {
    expect(src).toMatch(/\} else if \(!expiredDemandIndexable\) \{\s*\n[^\n]*\n[^\n]*\n\s*expiredRobotsTag = ROBOTS_NOINDEX_FOLLOW;/);
    // The sitemap side is checked on the output, page by page, in
    // tests/build-plugins/expired-sitemap-current-address-render.test.ts.
    expect(src).toMatch(/demandIndexable: expiredDemandIndexable,/);
  });
});

// The demand of the SAME job indexed under another section (same locale and
// slug) counts for the archive page, unless another record emits that exact
// path. Only the probed path set grows; the P1 policy is the one above.
describe('expired demand: the same slug under another section', () => {
  const slug = 'synthetic-archive-seller';
  const locales = ['it', 'en', 'de', 'fr'] as const;
  const pathFor = (locale: (typeof locales)[number], canton: string, routeSlug = slug) =>
    normalizeDemandRoutePath(buildCanonicalJobDetailPath(locale, canton, routeSlug));
  const fillers = Object.fromEntries(
    Array.from({ length: GSC_DEMAND_MIN_IMPRESSED_PATHS }, (_, index) => [`/filler-${index}/`, 1]),
  );
  const evidenceWith = (extra: Record<string, number>) =>
    buildGscDemandEvidence({ windowDays: 90, gsc: { pages: { ...fillers, ...extra } } });
  const isJobRoutePath = (locale: string, path: string): boolean => {
    const segments = path.split('/').filter(Boolean);
    if (locale === 'it' ? segments.length !== 2 : segments.length !== 3 || segments[0] !== locale) return false;
    const canton = resolveCantonFromSection(locale as 'it' | 'en' | 'de' | 'fr', segments[segments.length - 2]);
    return canton !== null && canton !== AGGREGATE_KEY;
  };
  // The page lives in Lucerne (archive section); the old URL, with demand, is in Basel.
  const ownPaths = new Set(locales.map((locale) => pathFor(locale, 'LU')));
  const probe = (
    evidence: ReturnType<typeof evidenceWith>,
    emittedByAnotherRecord: (locale: string, path: string) => boolean = () => false,
    isRoute = isJobRoutePath,
  ) => expiredDemandRoutePaths({
    locales,
    slugForLocale: () => slug,
    ownPaths,
    evidence,
    isJobRoutePath: isRoute,
    emittedByAnotherRecord,
  });
  const verdict = (expiredDaysAgo: number, evidence: ReturnType<typeof evidenceWith>, extra: Partial<Record<string, string[]>>) =>
    isExpiredJobDemandIndexable(
      { expiredAt: daysAgo(expiredDaysAgo), paths: [...ownPaths, ...Object.values(extra).flat() as string[]] },
      evidence,
      NOW,
    );

  it('keeps a titled archive indexable when its URL in another section has impressions', () => {
    const oldUrl = pathFor('en', 'BS');
    const evidence = evidenceWith({ [`${oldUrl}/`]: 3 });
    const extra = probe(evidence);

    expect(extra).toEqual({ en: [oldUrl] });
    // Same job, same age: without the extension P1 noindexes it, with it the page stays index.
    expect(verdict(60, evidence, {})).toBe(false);
    expect(verdict(60, evidence, extra)).toBe(true);
  });

  it('does not attribute the demand when another record emits that exact path', () => {
    const oldUrl = pathFor('en', 'BS');
    const evidence = evidenceWith({ [`${oldUrl}/`]: 3 });
    const extra = probe(evidence, (_locale, path) => path === oldUrl);

    expect(extra).toEqual({});
    expect(verdict(60, evidence, extra)).toBe(false);
  });

  it('keeps noindex when no section has an impression, and never widens beyond job sections', () => {
    const none = evidenceWith({});
    expect(probe(none)).toEqual({});
    expect(verdict(60, none, probe(none))).toBe(false);

    // Same slug in a blog-like path is not a job route.
    const blog = evidenceWith({ [`/en/blog/${slug}/`]: 9 });
    expect(probe(blog)).toEqual({});
    // The job's own path is already probed: it is not an "other section".
    const own = evidenceWith({ [`${pathFor('en', 'LU')}/`]: 9 });
    expect(probe(own)).toEqual({});
  });

  it('does not touch the thresholds: age, grace and dormancy behave as before', () => {
    const oldUrl = pathFor('en', 'BS');
    const evidence = evidenceWith({ [`${oldUrl}/`]: 3 });
    const extra = probe(evidence);
    expect(verdict(29, none(), {})).toBe(true);
    expect(verdict(31, none(), {})).toBe(false);
    expect(verdict(400, evidence, extra)).toBe(true);
    // A dormant gate widens nothing and keeps the page, as before.
    const dormant = buildGscDemandEvidence(null);
    expect(probe(dormant as ReturnType<typeof evidenceWith>)).toEqual({});
    expect(isExpiredJobDemandIndexable({ expiredAt: daysAgo(400), paths: [...ownPaths] }, dormant, NOW)).toBe(true);

    function none() { return evidenceWith({}); }
  });

  it('feeds the sitemap language rule with the same widened path set', () => {
    const oldUrl = pathFor('en', 'BS');
    const evidence = evidenceWith({ [`${oldUrl}/`]: 3 });
    const extra = probe(evidence);
    const eligible = new Set(locales);
    const pathsFor = (withExtra: boolean) => (locale: (typeof locales)[number]) => [
      ...(ownPaths.has(pathFor(locale, 'LU')) ? [pathFor(locale, 'LU')] : []),
      ...(withExtra ? extra[locale] ?? [] : []),
    ];
    const job = { expiredAt: daysAgo(60) };

    // Beyond the 7-day window a language stays only with demand on one of its URLs.
    expect([...expiredJobSitemapLocales(job, eligible, pathsFor(false), evidence, NOW)]).toEqual([]);
    expect([...expiredJobSitemapLocales(job, eligible, pathsFor(true), evidence, NOW)]).toEqual(['en']);
    // The invariant of expiredJobSitemapPolicy holds: a listed language is index in P1.
    expect(verdict(60, evidence, extra)).toBe(true);
  });

  it('finds the registry keys that name a candidate path, and only those', () => {
    const shared = pathFor('en', 'BS');
    const candidates = new Set([demandRouteKey('en', shared), demandRouteKey('de', pathFor('de', 'BS'))]);
    const owners = collectRegistryOwnersOfCandidates({
      [slug]: { en: `${shared}/` },
      'synthetic-other-key': { en: shared, de: pathFor('de', 'ZH') },
      'synthetic-unrelated-key': { en: pathFor('en', 'ZG', 'synthetic-unrelated') },
    }, locales, candidates);

    expect([...(owners.get(demandRouteKey('en', shared)) ?? [])].sort()).toEqual(['synthetic-other-key', slug].sort());
    expect(owners.has(demandRouteKey('de', pathFor('de', 'BS')))).toBe(false);
    expect(owners.size).toBe(1);
  });

  it('indexes impressed routes by locale and slug without a section filter', () => {
    const evidence = evidenceWith({
      [`${pathFor('en', 'BS')}/`]: 2,
      [`${pathFor('it', 'BS')}/`]: 2,
      [`/en/blog/${slug}/`]: 1,
      '/en/blog/': 1,
    });
    expect([...evidence.impressedRoutePaths!('en', slug)].sort())
      .toEqual([`/en/blog/${slug}`, pathFor('en', 'BS')].sort());
    expect([...evidence.impressedRoutePaths!('it', slug)]).toEqual([pathFor('it', 'BS')]);
    expect(evidence.impressedRoutePaths!('de', slug)).toEqual([]);
    evidence.release();
    expect(evidence.impressedRoutePaths!('en', slug)).toEqual([]);
  });

  it('wires the widened set into the P1 verdict and the sitemap, and leaves the policy files alone', () => {
    const src = fs.readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'build-plugins/jobsSeoPagesPlugin.ts'),
      'utf8',
    );
    expect(src).toMatch(/isExpiredJobDemandIndexable\(\s*\{ expiredAt: __slExpiredAt, paths: __slP1DemandPaths \}/);
    expect(src).toContain('ownPaths.push(...(__slExtraDemandByLocale[locale] ?? []));');
    // The edge selection keeps its own, unwidened path set.
    expect(src).toMatch(/isEdgeServedExpiredJob\(\{\s*p1Noindex: !expiredDemandIndexable,\s*paths: __slDemandPaths,/);
    const policy = fs.readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'build-plugins/shared/expiredJobIndexPolicy.ts'),
      'utf8',
    );
    expect(policy).toContain('export const EXPIRED_JOB_INDEX_GRACE_DAYS = 30;');
  });
});
