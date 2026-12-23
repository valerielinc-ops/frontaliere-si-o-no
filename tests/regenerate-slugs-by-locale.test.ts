import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanSelfBridgeJobs,
  flatOnlyPreviousSlugs,
  indexServedSlugCandidateClaims,
  servedSlugCandidates,
  selfBridgeRowsOfJob,
  servedSlugSliceWriter,
  MAX_ROUTE_REPAIRS_PER_RUN,
  flatLengthReport,
  repairMissingRoutes,
  slugProofFailureDiagnostics,
  syncItalianMasterSlug,
} from '../scripts/regenerate-slugs-by-locale.mjs';
import { assertSlugRegenerationPostRun, snapshotSlugCorpus } from '../scripts/lib/slug-regeneration-proof.mjs';
import { denylistKey } from '../scripts/lib/slug-preservation-guard.mjs';
import { cleanPreviousSlugsPerLocale, getPreviousSlugsForLocale } from '../scripts/lib/dedicated-crawler-common.mjs';
import { getEvents, clear as clearSlugJournal } from '../scripts/lib/slug-history-journal.mjs';
import { jobDetailPathsFor } from '../scripts/lib/published-slug-stability.mjs';

const originalLedgerOverride = process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
const tempRoots: string[] = [];

function jobFor(locale: string) {
  return {
    id: 'served-slug-job',
    slug: 'master-italian-slice-route',
    slugByLocale: {
      it: locale === 'it' ? 'old-italian-slice-route' : 'master-italian-slice-route',
      en: locale === 'en' ? 'old-english-slice-route' : 'old-english-slice-route',
      de: 'old-german-slice-route',
      fr: 'old-french-slice-route',
    },
    title: 'Senior Operator',
    titleByLocale: {
      it: 'Senior Operator',
      en: 'Senior Operator',
      de: 'Senior Operator',
      fr: 'Senior Operator',
    },
    sourceLang: 'it',
    company: 'Example AG',
    location: 'Lugano',
    addressLocality: 'Lugano',
    canton: 'TI',
  };
}

function candidateFor(job: ReturnType<typeof jobFor>, locale: string) {
  const candidate = servedSlugCandidates(job, locale).find((entry) => entry.origin === 'title-derived');
  if (!candidate) throw new Error(`fixture has no title-derived candidate for ${locale}`);
  return candidate.slug;
}

function useLedger(entries: Record<string, string> | null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'served-slug-writer-'));
  tempRoots.push(root);
  const ledgerPath = path.join(root, 'ledger.json');
  if (entries) fs.writeFileSync(ledgerPath, JSON.stringify(entries), 'utf8');
  process.env.URL_FIRST_SEEN_PATH_OVERRIDE = ledgerPath;
}

function ledgerFor(job: ReturnType<typeof jobFor>, locale: string, candidate: string) {
  return Object.fromEntries(jobDetailPathsFor(locale, candidate, job).map((route) => [route, '2026-11-01']));
}

function claimsFor(...jobs: ReturnType<typeof jobFor>[]) {
  const byLocale = new Map(['it', 'en', 'de', 'fr'].map((locale) => [locale, new Map()]));
  for (const job of jobs) indexServedSlugCandidateClaims(job, byLocale);
  return byLocale;
}

function snapshot(job: ReturnType<typeof jobFor>) {
  return JSON.parse(JSON.stringify(job));
}

beforeEach(() => clearSlugJournal());
afterEach(() => {
  clearSlugJournal();
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  if (originalLedgerOverride === undefined) delete process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
  else process.env.URL_FIRST_SEEN_PATH_OVERRIDE = originalLedgerOverride;
});

describe('Italian master route synchronization', () => {
  it('preserves a replaced master route when the locale slot already has the old route', () => {
    const job = {
      slug: 'old-italian-route',
      slugByLocale: { it: 'old-italian-route' },
      previousSlugsByLocale: { it: ['old-italian-route'] },
    };

    expect(syncItalianMasterSlug(job, 'old-italian-route', 'pinned-italian-route')).toBe(true);
    expect(job.slug).toBe('pinned-italian-route');
    expect(job.previousSlugsByLocale.it).toEqual(['old-italian-route']);
  });

  it('preserves the fallback master route when a missing locale slot is pinned', () => {
    const job = {
      slug: 'fallback-master-route',
      slugByLocale: {},
    };

    expect(syncItalianMasterSlug(job, '', 'pinned-italian-route')).toBe(true);
    expect(job.slug).toBe('pinned-italian-route');
    expect(job.previousSlugsByLocale.it).toEqual(['fallback-master-route']);
  });

  it('preserves flat-only aliases at capacity when a master route is displaced', () => {
    const legacy = Array.from({ length: 81 }, (_, index) => `historical-route-${index}`);
    const job = {
      slug: 'fallback-master-route',
      slugByLocale: {},
      previousSlugs: [...legacy],
      previousSlugsByLocale: { it: [] as string[] },
    };

    expect(syncItalianMasterSlug(job, '', 'pinned-italian-route')).toBe(true);
    expect(job.previousSlugs).toEqual(legacy);
    expect(job.previousSlugsByLocale.it).toEqual(['fallback-master-route']);
  });

  it('promotes the master route when the Italian slot already equals the pin', () => {
    const job = {
      slug: 'fallback-master-route',
      slugByLocale: { it: 'pinned-italian-route' },
    };

    expect(syncItalianMasterSlug(job, 'pinned-italian-route', 'pinned-italian-route')).toBe(true);
    expect(job.slug).toBe('pinned-italian-route');
    expect(job.previousSlugsByLocale.it).toEqual(['fallback-master-route']);
  });
});

describe('served slug slice writer', () => {
  it('archives a replaced URL in its own locale and journals the source-backed replacement', () => {
    const job = jobFor('en');
    const candidate = candidateFor(job, 'en');
    useLedger(ledgerFor(job, 'en', candidate));
    const claims = claimsFor(job);

    const result = servedSlugSliceWriter(job, 'en', {
      usedSlugs: new Map([['old-english-slice-route', job.id], [candidate, job.id]]),
      candidateClaims: claims.get('en'),
      source: 'test/FU-007',
    });

    expect(result).toMatchObject({ changed: true, locale: 'en', previousSlug: 'old-english-slice-route', nextSlug: candidate });
    expect(job.slugByLocale.en).toBe(candidate);
    expect(job.previousSlugsByLocale.en).toContain('old-english-slice-route');
    expect(job.previousSlugsByLocale.it || []).not.toContain('old-english-slice-route');
    expect(getEvents()).toEqual(expect.arrayContaining([
      expect.objectContaining({ locale: 'en', slug: 'old-english-slice-route', action: 'capture', source: 'dedicated-crawler-common.test/FU-007' }),
      expect.objectContaining({ locale: 'en', slug: candidate, action: 'sync', source: 'dedicated-crawler-common.test/FU-007' }),
    ]));
  });

  it('keeps the Italian master route synchronized with the replaced Italian slot', () => {
    const job = jobFor('it');
    const candidate = candidateFor(job, 'it');
    useLedger(ledgerFor(job, 'it', candidate));
    const claims = claimsFor(job);

    const result = servedSlugSliceWriter(job, 'it', {
      usedSlugs: new Map([['old-italian-slice-route', job.id], [candidate, job.id]]),
      candidateClaims: claims.get('it'),
      source: 'test/FU-007',
    });

    expect(result.changed).toBe(true);
    expect(job.slugByLocale.it).toBe(candidate);
    expect(job.slug).toBe(candidate);
    expect(job.previousSlugsByLocale.it).toContain('old-italian-slice-route');
    expect(getEvents()).toEqual(expect.arrayContaining([
      expect.objectContaining({ locale: 'it', slug: candidate, action: 'sync', source: 'dedicated-crawler-common.test/FU-007' }),
    ]));
  });

  it('fails closed when the served ledger is absent', () => {
    const job = jobFor('en');
    useLedger(null);
    const before = snapshot(job);

    const result = servedSlugSliceWriter(job, 'en', { source: 'test/FU-007' });

    expect(result).toMatchObject({ changed: false, reason: 'missing-ledger' });
    expect(job).toEqual(before);
  });

  it('fails closed when another job owns the served candidate as its active slug', () => {
    const job = jobFor('en');
    const candidate = candidateFor(job, 'en');
    useLedger(ledgerFor(job, 'en', candidate));
    const before = snapshot(job);

    const result = servedSlugSliceWriter(job, 'en', {
      usedSlugs: new Map([[candidate, 'different-active-owner']]),
      candidateClaims: claimsFor(job).get('en'),
      source: 'test/FU-007',
    });

    expect(result).toMatchObject({ changed: false, reason: 'active-owner-conflict' });
    expect(job).toEqual(before);
  });

  it('fails closed when historical claims make the served candidate ambiguous', () => {
    const job = jobFor('en');
    const other = { ...jobFor('en'), id: 'other-served-slug-job' };
    const candidate = candidateFor(job, 'en');
    useLedger(ledgerFor(job, 'en', candidate));
    const before = snapshot(job);

    const result = servedSlugSliceWriter(job, 'en', {
      usedSlugs: new Map([[candidate, job.id]]),
      candidateClaims: claimsFor(job, other).get('en'),
      source: 'test/FU-007',
    });

    expect(result).toMatchObject({ changed: false, reason: 'ambiguous-history' });
    expect(job).toEqual(before);
  });

  it('fails closed when the source-backed candidate was never served', () => {
    const job = jobFor('en');
    useLedger({});
    const before = snapshot(job);

    const result = servedSlugSliceWriter(job, 'en', {
      candidateClaims: claimsFor(job).get('en'),
      source: 'test/FU-007',
    });

    expect(result).toMatchObject({ changed: false, reason: 'no-served-candidate' });
    expect(job).toEqual(before);
  });
});

describe('K3-3b: a URL that is both history and title-derived is persisted', () => {
  it('labels a history slug that is also the title-derived slug as title-derived, keeping both origins', () => {
    const job = jobFor('en');
    const derived = candidateFor(job, 'en');
    const withHistory = {
      ...job,
      previousSlugsByLocale: { en: ['unrelated-old-route', derived] },
    };

    const candidates = servedSlugCandidates(withHistory, 'en');
    const merged = candidates.filter((entry) => entry.slug === derived);

    // One candidate per slug, not one per origin.
    expect(merged).toHaveLength(1);
    expect(merged[0].origin).toBe('title-derived');
    expect(merged[0].origins).toEqual(expect.arrayContaining(['locale-history', 'title-derived']));
    // A pure history slug keeps its own label.
    expect(candidates.find((entry) => entry.slug === 'unrelated-old-route')?.origin).toBe('locale-history');
  });

  it('writes the derived URL even though it already sits in the locale history, with no redirect chain', () => {
    const job = jobFor('en');
    const derived = candidateFor(job, 'en');
    const withHistory = {
      ...job,
      previousSlugsByLocale: { en: [derived] },
    };
    useLedger(ledgerFor(withHistory, 'en', derived));

    const result = servedSlugSliceWriter(withHistory, 'en', {
      usedSlugs: new Map([['old-english-slice-route', withHistory.id]]),
      candidateClaims: claimsFor(withHistory).get('en'),
      source: 'test/FU-007',
    });

    expect(result).toMatchObject({ changed: true, previousSlug: 'old-english-slice-route', nextSlug: derived });
    expect(withHistory.slugByLocale.en).toBe(derived);

    // The regeneration run cleans every job of a changed slice right after the
    // writer: the live slug must leave the bridge list, the old one must stay.
    cleanPreviousSlugsPerLocale(withHistory);
    expect(withHistory.previousSlugsByLocale.en).toEqual(['old-english-slice-route']);
    expect(withHistory.previousSlugs || []).not.toContain(derived);
  });

  it('does not touch a slug that is already published and served (F14 non-regression)', () => {
    const job = jobFor('en');
    const derived = candidateFor(job, 'en');
    const withHistory = {
      ...job,
      slugByLocale: { ...job.slugByLocale, en: 'published-english-route' },
      previousSlugsByLocale: { en: [derived] },
    };
    useLedger({
      ...ledgerFor(withHistory, 'en', derived),
      ...ledgerFor(withHistory, 'en', 'published-english-route'),
    });
    const before = snapshot(withHistory);

    const result = servedSlugSliceWriter(withHistory, 'en', {
      usedSlugs: new Map([['published-english-route', withHistory.id]]),
      candidateClaims: claimsFor(withHistory).get('en'),
      source: 'test/FU-007',
    });

    expect(result).toMatchObject({ changed: false, reason: 'current-served' });
    expect(withHistory).toEqual(before);
  });

  it('keeps the FU-005 restoration eligible for a history URL that is also title-derived', () => {
    const job = jobFor('en');
    const derived = candidateFor(job, 'en');
    const withHistory = {
      ...job,
      slugByLocale: { ...job.slugByLocale, en: 'later-served-english-route' },
      previousSlugsByLocale: { en: [derived] },
    };
    useLedger({
      ...ledgerFor(withHistory, 'en', 'later-served-english-route'),
      ...Object.fromEntries(jobDetailPathsFor('en', derived, withHistory).map((route: string) => [route, '2026-10-01'])),
    });

    const result = servedSlugSliceWriter(withHistory, 'en', {
      usedSlugs: new Map([['later-served-english-route', withHistory.id]]),
      candidateClaims: claimsFor(withHistory).get('en'),
      allowFirstServedRestore: true,
      source: 'test/FU-005',
    });

    expect(result).toMatchObject({ changed: true, reason: 'restore-first-served', nextSlug: derived });
  });
});

describe('active master bridge ownership during slug restoration', () => {
  it('blocks a locale restore when another same-canton posting owns the master bridge', () => {
    const master = 'shared-master-bridge-lugano';
    const bridgeOwner = {
      ...jobFor('en'),
      id: 'bridge-owner-a',
      slug: master,
      slugByLocale: { it: 'owner-it-lugano', en: 'owner-en-lugano', de: 'owner-de-lugano', fr: 'owner-fr-lugano' },
      title: '', titleByLocale: {}, company: '',
    };
    const restoring = {
      ...jobFor('en'),
      id: 'restoring-job-b',
      slug: 'restoring-master-lugano',
      slugByLocale: { it: 'restoring-it-lugano', en: 'later-served-en-lugano', de: 'restoring-de-lugano', fr: 'restoring-fr-lugano' },
      previousSlugsByLocale: { en: [master] },
      title: '', titleByLocale: {}, company: '',
    };
    const bridgeCandidate = servedSlugCandidates(bridgeOwner, 'en')
      .find((candidate) => candidate.slug === master);
    expect(bridgeCandidate).toMatchObject({ origin: 'master-bridge', origins: ['master-bridge'] });
    const restoringCandidate = servedSlugCandidates(restoring, 'en')
      .find((candidate) => candidate.slug === master);
    expect(restoringCandidate).toMatchObject({ origin: 'locale-history', origins: ['locale-history'] });
    const candidateClaims = claimsFor(bridgeOwner, restoring).get('en')!;
    expect(candidateClaims.get(`en\u0000${master}`)).toEqual(new Set([bridgeOwner.id, restoring.id]));

    const ledger: Record<string, string> = {
      ...ledgerFor(restoring, 'en', master),
      ...ledgerFor(restoring, 'en', 'later-served-en-lugano'),
    };
    for (const route of jobDetailPathsFor('en', master, restoring)) ledger[route] = '2026-10-01';
    for (const route of jobDetailPathsFor('en', 'later-served-en-lugano', restoring)) ledger[route] = '2026-11-01';
    useLedger(ledger);

    const before = snapshot(restoring);
    const activeLocaleRoutes = new Map([['later-served-en-lugano', restoring.id]]);
    expect(activeLocaleRoutes.has(master)).toBe(false);
    const result = servedSlugSliceWriter(restoring, 'en', {
      usedSlugs: activeLocaleRoutes,
      candidateClaims,
      allowFirstServedRestore: true,
      source: 'test/master-bridge-collision',
    });

    expect(result).toMatchObject({ changed: false, reason: 'ambiguous-history' });
    expect(restoring).toEqual(before);
  });

  it('counts a bridge as an owned route without selecting bridge-only provenance as canonical', () => {
    const master = 'master-bridge-only-lugano';
    const job = {
      ...jobFor('en'),
      id: 'bridge-only-job',
      slug: master,
      slugByLocale: { it: 'bridge-only-it-lugano', en: 'bridge-only-en-lugano', de: 'bridge-only-de-lugano', fr: 'bridge-only-fr-lugano' },
      title: '', titleByLocale: {}, company: '',
    };
    expect(servedSlugCandidates(job, 'en')).toContainEqual(expect.objectContaining({
      slug: master, origin: 'master-bridge', origins: ['master-bridge'],
    }));
    const ledger = {
      ...ledgerFor(job, 'en', master),
      ...ledgerFor(job, 'en', 'bridge-only-en-lugano'),
    };
    for (const route of jobDetailPathsFor('en', master, job)) ledger[route] = '2026-10-01';
    for (const route of jobDetailPathsFor('en', 'bridge-only-en-lugano', job)) ledger[route] = '2026-11-01';
    useLedger(ledger);

    const before = snapshot(job);
    const result = servedSlugSliceWriter(job, 'en', {
      usedSlugs: new Map([['bridge-only-en-lugano', job.id]]),
      candidateClaims: claimsFor(job).get('en'),
      allowFirstServedRestore: true,
      source: 'test/bridge-is-not-canonical-provenance',
    });

    expect(result.changed).toBe(false);
    expect(job).toEqual(before);
  });
});

describe('flatOnlyPreviousSlugs', () => {
  it('does not count a bucket for an unsupported locale as attribution', () => {
    expect(flatOnlyPreviousSlugs({
      previousSlugs: ['ruolo-storico', 'ruolo-attribuito'],
      previousSlugsByLocale: { es: ['ruolo-storico'], en: ['ruolo-attribuito'] },
    })).toEqual(['ruolo-storico']);
  });
});

// #20768: the post-run proof counts self bridges over every slice, but only
// the slices this run changed went through the cleaner.
describe('self bridges in a slice the regeneration did not change', () => {
  const ACTIVE = {
    it: 'operaio-di-linea-esempio-lugano',
    en: 'line-operator-example-lugano',
    de: 'linienarbeiter-beispiel-lugano',
    fr: 'operateur-de-ligne-exemple-lugano',
  };
  const base = (id: string, extra: Record<string, unknown> = {}): any => ({
    id,
    slug: ACTIVE.it,
    slugByLocale: { ...ACTIVE },
    ...extra,
  });
  // Locale-kind self bridge: the `it` bucket still holds the active `it` slug.
  const localeKind = (id: string) => base(id, {
    previousSlugs: [ACTIVE.it, 'rotta-storica'],
    previousSlugsByLocale: { it: [ACTIVE.it, 'rotta-storica'] },
  });
  const clean = (id: string) => base(id, {
    previousSlugs: ['rotta-storica'],
    previousSlugsByLocale: { it: ['rotta-storica'] },
  });
  const selfBridges = (jobs: any[]) =>
    snapshotSlugCorpus(['slice'], { read: () => ({ jobs }) }).selfBridgeCount;

  it('cleans the jobs that have a self bridge with the proof predicate and leaves the others alone', () => {
    const jobs = [localeKind('esempio-1'), clean('esempio-2'), localeKind('esempio-3')];
    const untouched = structuredClone(jobs[1]);
    expect(selfBridges(jobs)).toBe(2);

    expect(cleanSelfBridgeJobs(jobs)).toBe(2);

    expect(selfBridges(jobs)).toBe(0);
    expect(jobs[0].previousSlugsByLocale).toEqual({ it: ['rotta-storica'] });
    expect(jobs[1]).toEqual(untouched);
  });

  it('does nothing, and says so, on a slice without self bridges', () => {
    const jobs = [clean('esempio-1'), clean('esempio-2')];
    const untouched = structuredClone(jobs);

    expect(cleanSelfBridgeJobs(jobs)).toBe(0);
    expect(jobs).toEqual(untouched);
  });

  it('settles after one pass (the second pass changes nothing)', () => {
    const jobs = [localeKind('esempio-1')];
    cleanSelfBridgeJobs(jobs);
    expect(cleanSelfBridgeJobs(jobs)).toBe(0);
  });

  it('reports a self bridge it cannot settle instead of hiding it', () => {
    const full = Array.from({ length: 20 }, (_, i) => `solo-bucket-${i}`);
    const stuck = base('esempio-bloccato', {
      previousSlugs: [ACTIVE.de],
      previousSlugsByLocale: { it: full },
    });

    expect(cleanSelfBridgeJobs([stuck])).toBe(0);
    expect(selfBridges([stuck])).toBe(1);
  });
});

describe('post-run proof failure diagnostics', () => {
  const fullIt = Array.from({ length: 20 }, (_, i) => `rotta-storica-it-${i}`);
  const stuck = (id: string): any => ({
    id,
    slug: 'canonical-it',
    slugByLocale: { it: 'canonical-it', en: 'canonical-en', de: 'canonical-de', fr: 'canonical-fr' },
    previousSlugs: ['canonical-de', 'canonical-fr'],
    previousSlugsByLocale: { it: fullIt, en: ['rotta-en'] },
  });

  it('names job, locale, slug, kind and bucket lengths of each self bridge', () => {
    const rows = selfBridgeRowsOfJob(stuck('esempio-1'));

    expect(rows).toHaveLength(2);
    expect(rows[0]).toBe('id=esempio-1 locale=flat slug=canonical-de tipo=flat buckets=it:20,en:1,de:0,fr:0 flat=2');
    expect(rows[1]).toContain('slug=canonical-fr tipo=flat');
  });

  it('classifies a locale-bucket self bridge as locale kind', () => {
    const rows = selfBridgeRowsOfJob({
      id: 'esempio-2',
      slug: 'canonical-it',
      slugByLocale: { it: 'canonical-it' },
      previousSlugsByLocale: { it: ['canonical-it'] },
    });

    expect(rows).toEqual([expect.stringContaining('locale=it slug=canonical-it tipo=locale')]);
  });

  it('prints at most the limit, with the self bridges first, and names the slice', () => {
    const jobs = Array.from({ length: 15 }, (_, i) => stuck(`esempio-${i}`));
    const read = () => ({ jobs });
    const after = snapshotSlugCorpus(['slice-esempio.json'], { read });

    const lines = slugProofFailureDiagnostics({
      before: after,
      after,
      slicePaths: ['slice-esempio.json'],
      read,
    });

    expect(lines).toHaveLength(20);
    expect(lines[0]).toMatch(/^self_bridge slice=slice-esempio\.json id=esempio-0 locale=flat slug=canonical-de tipo=flat/);
  });

  it('lists missing bridges and missing active routes from the proof comparison', () => {
    const before = snapshotSlugCorpus(['slice'], {
      read: () => ({ jobs: [{ id: 'esempio-3', slug: 'vecchio', slugByLocale: { en: 'servito-en' }, previousSlugs: ['rotta-persa'] }] }),
    });
    const after = snapshotSlugCorpus(['slice'], {
      read: () => ({ jobs: [{ id: 'esempio-3', slug: 'vecchio', slugByLocale: { en: 'altro-en' } }] }),
    });

    const lines = slugProofFailureDiagnostics({ before, after, slicePaths: ['slice'], read: () => ({ jobs: [] }) });

    expect(lines).toContain('missing_bridge locale=flat slug=rotta-persa tipo=flat');
    expect(lines).toContain('missing_active_route locale=en slug=servito-en tipo=locale');
  });
});

// #20768: one job that lost a redirect stopped the slug commit and the cache
// save of the whole fleet.
describe('routes lost by the run are put back before the proof', () => {
  const ownership = { moved: 0, emptyLocaleBucketsPruned: 0 };
  const run = (beforeJobs: any[], afterJobs: any[], options: any = {}) => {
    const disk = new Map<string, any>([['slice', { jobs: structuredClone(beforeJobs) }]]);
    const read = (file: string) => structuredClone(disk.get(file));
    const before = snapshotSlugCorpus(['slice'], { read });
    disk.set('slice', { jobs: structuredClone(afterJobs) });
    const after = snapshotSlugCorpus(['slice'], { read });
    const result = repairMissingRoutes({
      before, after, read, write: (file: string, value: any) => disk.set(file, structuredClone(value)), denylist: new Set<string>(), ...options,
    });
    const settled = snapshotSlugCorpus(['slice'], { read });
    return { before, after, settled, result, jobs: disk.get('slice').jobs };
  };

  it('restores flat, bucketed and active routes on the job that held them and passes the same proof', () => {
    const full = Array.from({ length: 20 }, (_, i) => `storico-en-${i}`);
    const other = { id: 'esempio-altro', slug: 'altro', slugByLocale: { it: 'altro', en: 'nuovo-altro-en' } };
    const { before, after, settled, result, jobs } = run([
      {
        id: 'esempio-perde', slug: 'master', slugByLocale: { it: 'master', en: 'servito-en' },
        previousSlugs: ['solo-piatto'], previousSlugsByLocale: { en: ['bucket-perso', ...full.slice(1)] },
      },
      { ...other, slugByLocale: { it: 'altro', en: 'altro-en' } },
    ], [
      {
        id: 'esempio-perde', slug: 'master', slugByLocale: { it: 'master', en: 'nuovo-en' },
        previousSlugsByLocale: { en: full },
      },
      { ...other, previousSlugsByLocale: { en: ['altro-en'] } },
    ]);

    expect(() => assertSlugRegenerationPostRun({ before, after, ownership })).toThrow(/missing_bridge_count=2/);
    expect(assertSlugRegenerationPostRun({ before, after: settled, ownership })).toMatchObject({ pass: true });
    expect(result.unresolved).toEqual([]);
    expect(result.repaired).toHaveLength(3);
    // The new slug of the run stays, and so does the other job's work.
    expect(jobs[0].slugByLocale.en).toBe('nuovo-en');
    expect(jobs[0].previousSlugsByLocale.en).toEqual(expect.arrayContaining(['bucket-perso', 'servito-en', ...full]));
    for (const locale of ['it', 'en', 'de', 'fr']) {
      expect(getPreviousSlugsForLocale(jobs[0], locale)).toContain('solo-piatto');
    }
    expect(jobs[1]).toEqual({ ...other, previousSlugsByLocale: { en: ['altro-en'] } });
  });

  it('does not write anything when no route is missing', () => {
    const job = { id: 'esempio-ok', slug: 'master', previousSlugs: ['storico'] };
    const { result, jobs } = run([job], [job]);
    expect(result).toEqual({ repaired: [], unresolved: [], overLimit: false });
    expect(jobs).toEqual([job]);
  });

  it('repairs up to the limit and, one route above it, writes nothing and stays red', () => {
    const lossOf = (count: number) => {
      const jobs = Array.from({ length: count }, (_, i) => ({ id: `esempio-${i}`, slug: `master-${i}` }));
      return run(jobs.map((job, i) => ({ ...job, previousSlugs: [`storico-${i}`] })), jobs);
    };

    const within = lossOf(MAX_ROUTE_REPAIRS_PER_RUN);
    expect(within.result.repaired).toHaveLength(MAX_ROUTE_REPAIRS_PER_RUN);
    expect(assertSlugRegenerationPostRun({ before: within.before, after: within.settled, ownership })).toMatchObject({ pass: true });

    const above = lossOf(MAX_ROUTE_REPAIRS_PER_RUN + 1);
    expect(above.result).toMatchObject({ repaired: [], overLimit: true });
    expect(above.jobs.every((job: any) => job.previousSlugs === undefined)).toBe(true);
    expect(() => assertSlugRegenerationPostRun({ before: above.before, after: above.settled, ownership }))
      .toThrow(new RegExp(`missing_bridge_count=${MAX_ROUTE_REPAIRS_PER_RUN + 1}`));
  });

  it('does not bring back a slug on the restore denylist', () => {
    const { before, settled, result } = run(
      [{ id: 'esempio-negato', slug: 'master', previousSlugs: ['tolto-apposta'] }],
      [{ id: 'esempio-negato', slug: 'master' }],
      { denylist: new Set([denylistKey('slice', 'tolto-apposta')]) },
    );
    expect(result.repaired).toEqual([]);
    expect(result.unresolved).toHaveLength(1);
    expect(() => assertSlugRegenerationPostRun({ before, after: settled, ownership })).toThrow(/missing_bridge_count=1/);
  });

  it('exempts only the flat route the hard cap evicted from that very job', () => {
    const lost = [{ id: 'esempio-cap', slug: 'master', previousSlugs: ['sfrattato'] }];
    const kept = [{ id: 'esempio-cap', slug: 'master' }];
    const own = [{ jobId: 'esempio-cap', file: 'slice', slug: 'sfrattato' }];
    const evicted = run(lost, kept, { declaredEvictions: own });
    expect(evicted.result.repaired).toEqual([]);
    expect(assertSlugRegenerationPostRun({ before: evicted.before, after: evicted.settled, ownership, declaredEvictions: own }))
      .toMatchObject({ pass: true, declaredEvictionCount: 1 });
    expect(() => assertSlugRegenerationPostRun({
      before: evicted.before, after: evicted.settled, ownership, declaredEvictions: [{ ...own[0], jobId: 'esempio-diverso' }],
    })).toThrow(/missing_bridge_count=1/);
  });

  it('reports how many flat lists are above the soft cap and the longest one', () => {
    const jobs = [81, 90, 3].map((length, i) => ({
      id: `esempio-${i}`, slug: `master-${i}`, previousSlugs: Array.from({ length }, (_, n) => `s-${i}-${n}`),
    }));
    expect(flatLengthReport(snapshotSlugCorpus(['slice'], { read: () => ({ jobs }) })))
      .toMatch(/2 job\(s\) above 80, longest 90 \(esempio-1\), hard cap 200/);
  });

  it('leaves the proof red when the job that held the route is gone', () => {
    const { before, settled, result } = run(
      [{ id: 'esempio-sparito', slug: 'master', previousSlugs: ['storico'] }, { id: 'esempio-resta', slug: 'resta' }],
      [{ id: 'esempio-resta', slug: 'resta' }],
    );
    expect(result.repaired).toEqual([]);
    expect(result.unresolved.length).toBeGreaterThan(0);
    expect(() => assertSlugRegenerationPostRun({ before, after: settled, ownership })).toThrow(/missing_bridge_count=1/);
  });
});
