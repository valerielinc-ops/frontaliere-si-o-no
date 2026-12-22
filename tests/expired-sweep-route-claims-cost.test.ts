// The expired-page sweep checks each archive record's routes several times
// per alias and per locale. Every check used to re-derive the record's full
// locale × alias route claims, so the sweep was quadratic in a record's alias
// history: since #22589 the `build-locale` legs went from under 2 h to the 6 h
// timeout (deploy 50907065987, 1.59M slugs). These tests run the real sweep
// and pin the derivations to one per record, in memory and on disk.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const claimCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock('../scripts/lib/published-slug-stability.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../scripts/lib/published-slug-stability.mjs')>();
  return {
    ...actual,
    jobDetailOwnershipRouteClaimsFor: (...args: Parameters<typeof actual.jobDetailOwnershipRouteClaimsFor>) => {
      claimCalls.count++;
      return actual.jobDetailOwnershipRouteClaimsFor(...args);
    },
  };
});

import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { ExpiredSweepRouteClaims, type ExpiredSliceOverflow } from '../build-plugins/shared/expiredSliceOverflow';
import { writeAllKnownJobSlugs } from '../scripts/lib/all-known-job-slugs-store.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
type Locale = typeof LOCALES[number];
const description = 'Die Verwaltung sucht eine erfahrene Fachperson für die Sachbearbeitung. Das Team arbeitet eng mit der Personalabteilung zusammen und begleitet die Mitarbeitenden im gesamten Ablauf. Die Aufgaben umfassen die Planung, die Bearbeitung von Anfragen, die administrative Unterstützung und die Zusammenarbeit mit verschiedenen internen Stellen.';
const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

/** An archived Bern posting with `aliases` history slugs per locale. */
function archivedRow(name: string, aliases: number) {
  const slugByLocale = Object.fromEntries(LOCALES.map((locale) => [locale, `${locale}-${name}-sachbearbeitung-bern`]));
  const previousSlugsByLocale = Object.fromEntries(LOCALES.map((locale) => [
    locale, Array.from({ length: aliases }, (_, n) => `${locale}-${name}-sachbearbeitung-${n}-bern`),
  ]));
  const title = `Sachbearbeitung ${name}`;
  return {
    id: `${name}-posting`, url: `https://example.invalid/jobs/${name}`, slug: slugByLocale.it,
    title, titleByLocale: Object.fromEntries(LOCALES.map((locale) => [locale, title])),
    slugByLocale, previousSlugsByLocale,
    company: 'Beispiel Verwaltung AG', companyKey: 'beispiel-verwaltung',
    location: 'Bern', canton: 'BE', addressLocality: 'Bern', postalCode: '3011',
    description, descriptionByLocale: Object.fromEntries(LOCALES.map((locale) => [locale, description])),
    datePosted: daysAgo(40), crawledAt: daysAgo(20), expiredAt: daysAgo(10),
  };
}

const slugsByLocale = (row: ReturnType<typeof archivedRow>): Array<[Locale, string]> => LOCALES.flatMap((locale) => [
  [locale, row.slugByLocale[locale]] as [Locale, string],
  ...row.previousSlugsByLocale[locale].map((slug) => [locale, slug] as [Locale, string]),
]);

/** Run the jobs SEO plugin over one in-memory and one disk-backed archive record. */
async function sweep(aliases: number) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-sweep-claims-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  const slices = path.join(data, 'jobs', 'expired', 'by-crawler');
  const log = vi.spyOn(console, 'log');
  try {
    fs.mkdirSync(slices, { recursive: true });
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    const inMemory = archivedRow('memoria', aliases);
    const onDisk = archivedRow('disco', aliases);
    fs.writeFileSync(path.join(data, 'jobs.json'), '[]');
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), JSON.stringify([inMemory]));
    // No in-memory slice budget: every slice alias is served from disk.
    fs.writeFileSync(path.join(slices, 'example.json'), JSON.stringify([onDisk]));
    const tracking: Record<string, Partial<Record<Locale, string>>> = {};
    for (const row of [inMemory, onDisk]) {
      for (const [locale, slug] of slugsByLocale(row)) (tracking[slug] ??= {})[locale] = buildCanonicalJobDetailPath(locale, 'BE', slug);
    }
    writeAllKnownJobSlugs(tracking, root);
    vi.resetModules();
    vi.stubEnv('BUILD_LOCALE', 'de');
    vi.stubEnv('EXPIRED_SLICE_AUGMENT_CAP', '0');
    const { employerProfilePagesPlugin } = await import('../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../build-plugins/jobsSeoPagesPlugin');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    claimCalls.count = 0;
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
    const statsLine = log.mock.calls.map(([line]) => String(line)).find((line) => line.includes('Expired sweep route claims: '));
    const emitted = [inMemory, onDisk].map((row) => fs.existsSync(path.join(dist, buildCanonicalJobDetailPath('de', 'BE', row.previousSlugsByLocale.de[0]), 'index.html')));
    return {
      calls: claimCalls.count,
      stats: statsLine ? JSON.parse(statsLine.slice(statsLine.indexOf('{'))) : undefined,
      emitted,
    };
  } finally {
    log.mockRestore();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe('expired sweep route claims', () => {
  afterEach(() => { claimCalls.count = 0; });

  it('derives each archive record\'s route claims once, however long its alias history', async () => {
    const short = await sweep(2);
    const long = await sweep(24);
    // Both records render their aliases, from memory and from disk.
    expect(short.emitted).toEqual([true, true]);
    expect(long.emitted).toEqual([true, true]);
    // The whole build adds no derivation per alias: 88 more alias tasks per
    // record used to cost several derivations each (+704 before the fix).
    expect(long.calls - short.calls).toBeLessThanOrEqual(8);
    // Two records, (1 + 24) × 4 = 100 alias tasks each: one derivation per record.
    expect(long.stats).toMatchObject({ derivations: 2, evictions: 0, oversized: 0, leftover: 0, pendingRecords: 0 });
    expect(short.stats).toMatchObject({ derivations: 2, evictions: 0, oversized: 0, leftover: 0, pendingRecords: 0 });
  }, 600_000);
});

describe('ExpiredSweepRouteClaims', () => {
  const claimsOf = (slugs: string[]) => () => slugs.map((slug) => ({
    locale: 'de', slug, routeKey: `de/x/${slug}`, path: `de/x/${slug}`, canton: 'BE', resolved: true,
  }));

  it('groups a record\'s claims by slug and derives them once across its tasks', () => {
    const derive = vi.fn(claimsOf(['a', 'b', 'a']));
    const memo = new ExpiredSweepRouteClaims(100, derive);
    const key = {};
    memo.expect(key);
    memo.expect(key);
    expect(memo.claimsOf(key, {}, 'a').map((claim) => claim.routeKey)).toEqual(['de/x/a', 'de/x/a']);
    expect(memo.claimsOf(key, {}, 'missing')).toEqual([]);
    memo.finish(key);
    expect(memo.claimsOf(key, {}, 'b')).toHaveLength(1);
    expect(derive).toHaveBeenCalledTimes(1);
    memo.finish(key);
    expect(memo.size).toBe(0);
  });

  it('keys a disk record by its overflow entry, shared by all its aliases', () => {
    const overflow = { recordKey: (slug: string) => (slug === 'c' ? undefined : entry) } as unknown as ExpiredSliceOverflow<object>;
    const entry = {};
    expect(overflow.recordKey('a')).toBe(overflow.recordKey('b'));
    const derive = vi.fn(claimsOf(['a', 'b']));
    const memo = new ExpiredSweepRouteClaims(100, derive);
    // Two fresh parses of the same disk record.
    memo.claimsOf(overflow.recordKey('a')!, { parse: 1 }, 'a');
    memo.claimsOf(overflow.recordKey('b')!, { parse: 2 }, 'b');
    expect(derive).toHaveBeenCalledTimes(1);
  });

  it('bounds the retained claims by evicting the least recently used record', () => {
    const derive = vi.fn(claimsOf(['a', 'b', 'c']));
    const memo = new ExpiredSweepRouteClaims(6, derive);
    const [first, second, third] = [{}, {}, {}];
    memo.claimsOf(first, {}, 'a');
    memo.claimsOf(second, {}, 'a');
    memo.claimsOf(first, {}, 'b');
    memo.claimsOf(third, {}, 'a');
    // `second` was the least recently used: dropped, re-derived on its next read.
    expect(memo.stats).toMatchObject({ derivations: 3, evictions: 1, peakRetainedClaims: 6 });
    expect(memo.size).toBe(2);
    memo.claimsOf(first, {}, 'c');
    expect(derive).toHaveBeenCalledTimes(3);
    memo.claimsOf(second, {}, 'a');
    expect(derive).toHaveBeenCalledTimes(4);
  });

  it('never retains a record whose claims alone exceed the budget', () => {
    const derive = vi.fn(claimsOf(['a', 'b', 'c']));
    const memo = new ExpiredSweepRouteClaims(2, derive);
    const [small, big] = [{}, {}];
    const smallDerive = vi.fn(claimsOf(['a']));
    const smallMemo = new ExpiredSweepRouteClaims(2, smallDerive);
    smallMemo.claimsOf(small, {}, 'a');
    expect(smallMemo.size).toBe(1);
    // Every read still answers, from a fresh derivation.
    expect(memo.claimsOf(big, {}, 'b').map((claim) => claim.routeKey)).toEqual(['de/x/b']);
    expect(memo.claimsOf(big, {}, 'c')).toHaveLength(1);
    expect(derive).toHaveBeenCalledTimes(2);
    expect(memo.size).toBe(0);
    expect(memo.stats).toMatchObject({ oversized: 2, evictions: 0 });
    // Never retained: nothing ever counts toward the budget.
    expect(memo.stats.peakRetainedClaims).toBe(0);
  });

  it('keeps the retained claims within the budget after every derivation', () => {
    const sizes = [1, 3, 2, 1, 2, 3, 1];
    const memo = new ExpiredSweepRouteClaims(3, (job) => claimsOf(Array.from({ length: (job as { n: number }).n }, (_, i) => `s${i}`))());
    for (const n of sizes) {
      memo.claimsOf({}, { n }, 's0');
      expect(memo.stats.peakRetainedClaims).toBeLessThanOrEqual(3);
    }
    expect(memo.stats.oversized).toBe(0);
  });

  it('drops a compacted row before its last expected task', () => {
    const derive = vi.fn(claimsOf(['a']));
    const memo = new ExpiredSweepRouteClaims(100, derive);
    const row = {};
    memo.expect(row);
    memo.expect(row);
    memo.claimsOf(row, row, 'a');
    memo.forget(row);
    memo.claimsOf(row, row, 'a');
    expect(derive).toHaveBeenCalledTimes(2);
  });
});
