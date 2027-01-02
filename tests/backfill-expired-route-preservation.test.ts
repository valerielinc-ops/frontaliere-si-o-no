// @vitest-environment node
/**
 * The history backfill must never lose a served expired route and never mint a
 * second record (or alias) for a posting the archive already represents.
 * Every case runs the real `processSlice` over a throwaway git history.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collapseBackfillArchiveCandidates, processSlice } from '../scripts/backfill-expired-from-history.mjs';
import { buildExpiredEntry, carryReplacedExpiredEntry, localeRouteKeys } from '../scripts/lib/expired-jobs-archive.mjs';
import {
  jobDetailOwnershipPathsFor,
  jobDetailOwnershipRouteClaimsFor,
  preserveActiveRouteOwnersInExpiredEntry,
} from '../scripts/lib/published-slug-stability.mjs';

type Row = Record<string, any>;

const FILE = 'acme.json';
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const daysAgo = (n: number) => new Date(NOW - n * DAY).toISOString();

let root: string;
let clock: number;

function git(args: string[], env: Record<string, string> = {}) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH || '/usr/bin:/bin',
      HOME: root,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
      ...env,
    },
  });
}

const activePath = () => path.join(root, 'data', 'jobs', 'by-crawler', FILE);
const expiredPath = () => path.join(root, 'data', 'jobs', 'expired', 'by-crawler', FILE);
const readActive = (): Row[] => JSON.parse(readFileSync(activePath(), 'utf8'));
const readArchive = (): Row[] => JSON.parse(readFileSync(expiredPath(), 'utf8'));

function commit({ active, expired }: { active?: Row[]; expired?: Row[] }) {
  if (active) writeFileSync(activePath(), `${JSON.stringify(active, null, 2)}\n`);
  if (expired) writeFileSync(expiredPath(), `${JSON.stringify(expired, null, 2)}\n`);
  clock += 60;
  const date = `${clock} +0000`;
  git(['add', '-A']);
  git(['commit', '--allow-empty', '-qm', `step ${clock}`], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
}

/**
 * An unrelated vanished posting. A real run almost always adds one, which is what
 * makes it write the archive (and persist whatever else it did to other rows).
 */
const unrelatedDrop = () => activeJob('acme-unrelated', 'custode-airolo', 999);

const run = () => processSlice(FILE, { rootDir: root, includeRouteSnapshots: true });

const routesOf = (rows: Row[]) => new Set(rows.flatMap((row) => [...localeRouteKeys(row)]));
const routePath = (locale: string, slug: string, canton = 'TI') => jobDetailOwnershipPathsFor(
  locale,
  slug,
  { slug, slugByLocale: { [locale]: slug }, canton, expiredAt: '2026-01-01T00:00:00.000Z' },
  { expired: true },
)?.paths[0];
const fallbackLocaleRoutes = (slug: string) => ['it', 'en', 'de', 'fr']
  .map((locale) => routePath(locale, slug)!)
  .sort();
const missing = (before: Set<string>, rows: Row[]) => {
  const after = routesOf(rows);
  return [...before].filter((key) => !after.has(key)).sort();
};
const hex8Routes = (rows: Row[]) => [...routesOf(rows)].filter((key) => /-[0-9a-f]{8}$/.test(key));

// A detail URL: its leaf carries a posting token.
const sourceUrl = (n: number) => `https://jobs.example.invalid/vacancy/${7_000_000 + n}`;

function record(slug: string, source: number, extra: Row = {}): Row {
  return {
    slug,
    title: `Posting ${source}`,
    company: 'Acme',
    companyKey: 'acme',
    location: 'Chiasso',
    canton: 'TI',
    slugByLocale: { it: slug },
    descriptionByLocale: {},
    expiredAt: daysAgo(30),
    sourceIdentity: `url:${sourceUrl(source)}`,
    ...extra,
  };
}

function activeJob(id: string, slug: string, source: number, extra: Row = {}): Row {
  return {
    id,
    slug,
    title: `Posting ${source}`,
    company: 'Acme',
    companyKey: 'acme',
    location: 'Chiasso',
    canton: 'TI',
    slugByLocale: { it: slug },
    url: sourceUrl(source),
    crawledAt: daysAgo(5),
    ...extra,
  };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  root = mkdtempSync(path.join(tmpdir(), 'backfill-expired-routes-'));
  clock = Math.floor((NOW - 90 * DAY) / 1000);
  mkdirSync(path.dirname(activePath()), { recursive: true });
  mkdirSync(path.dirname(expiredPath()), { recursive: true });
  git(['init', '-q', '-b', 'main']);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe('history backfill: served expired routes', () => {
  it('refuses to overwrite a different expired owner when a lost job reuses its emitted route', () => {
    const archived = record('magazziniere-chiasso', 1, {
      slugByLocale: { it: 'magazziniere-chiasso', de: 'lagerist-chiasso' },
      previousSlugsByLocale: { it: ['addetto-magazzino-chiasso'], fr: ['magasinier-chiasso'] },
      previousSlugs: ['vecchio-magazziniere-chiasso'],
      expiredAt: daysAgo(40),
    });
    const lost = activeJob('acme-2', 'magazziniere-chiasso', 2, {
      slugByLocale: { it: 'magazziniere-chiasso', de: 'logistiker-chiasso' },
      crawledAt: daysAgo(3),
    });
    commit({ active: [lost, unrelatedDrop()], expired: [archived] });
    commit({ active: [] });
    const before = routesOf([archived]);
    const expiredBytes = readFileSync(expiredPath());

    const result = run();

    const rows = readArchive();
    expect(missing(before, rows)).toEqual([]);
    expect(result?.ambiguousRoutes).toBeGreaterThan(0);
    expect(result?.refusedRoutes).toBeGreaterThan(0);
    expect(readFileSync(expiredPath())).toEqual(expiredBytes);
  });

  it('refuses an older lost job that collides with a different expired route owner', () => {
    const lost = activeJob('acme-2', 'autista-lugano', 2, {
      slugByLocale: { it: 'autista-lugano', en: 'driver-lugano' },
      crawledAt: daysAgo(60),
    });
    commit({ active: [lost] });
    commit({ active: [], expired: [record('autista-lugano', 1, { expiredAt: daysAgo(10) })] });
    const expiredBytes = readFileSync(expiredPath());

    const result = run();

    expect(result?.ambiguousRoutes).toBeGreaterThan(0);
    expect(result?.refusedRoutes).toBeGreaterThan(0);
    expect(readFileSync(expiredPath())).toEqual(expiredBytes);
  });

  it.each([
    ['a lost active job', 'active'],
    ['a vanished archive entry', 'expired'],
  ])('creates neither a record nor an alias for a pre-rename slug recovered from %s', (_label, side) => {
    const renamed = record('contabile-senior-mendrisio', 7, {
      previousSlugsByLocale: { it: ['contabile-mendrisio'] },
    });
    if (side === 'active') {
      commit({ active: [activeJob('acme-old-id', 'contabile-mendrisio', 7)] });
    } else {
      commit({ active: [], expired: [record('contabile-mendrisio', 7, { expiredAt: daysAgo(50) })] });
    }
    commit({ active: [], expired: [renamed] });

    run();

    const rows = readArchive();
    expect(rows.map((row) => row.slug)).toEqual(['contabile-senior-mendrisio']);
    expect(hex8Routes(rows)).toEqual([]);
    expect(missing(routesOf([renamed]), rows)).toEqual([]);
  });

  it('does not add back an unattributed historical row whose routes the archive already serves', () => {
    const unattributed = (slug: string, extra: Row = {}) => {
      const { sourceIdentity: _unused, ...row } = record(slug, 11, { expiredAt: daysAgo(60), ...extra });
      return row;
    };
    const survivor = record('infermiere-chur', 11, {
      previousSlugsByLocale: {
        it: ['curante-chur', 'assistente-chur'],
        en: ['curante-chur', 'assistente-chur'],
        de: ['curante-chur', 'assistente-chur'],
        fr: ['curante-chur', 'assistente-chur'],
      },
    });
    // An earlier run merged this row into the survivor; history still has it.
    commit({
      active: [],
      expired: [unattributed('curante-chur', { previousSlugsByLocale: { it: ['assistente-chur'] } })],
    });
    commit({ active: [unrelatedDrop()], expired: [survivor] });
    commit({ active: [] });

    run();

    const rows = readArchive();
    expect(rows.map((row) => row.slug).sort()).toEqual(['custode-airolo', 'infermiere-chur']);
    expect(missing(routesOf([survivor]), rows)).toEqual([]);
  });

  it('still recovers an unattributed historical row that serves a route of its own', () => {
    const { sourceIdentity: _unused, ...orphan } = record('portiere-davos', 12, { expiredAt: daysAgo(60) });
    commit({ active: [], expired: [orphan] });
    commit({ active: [unrelatedDrop()], expired: [record('barista-davos', 13)] });
    commit({ active: [] });

    run();

    expect(routesOf(readArchive()).has(routePath('it', 'portiere-davos'))).toBe(true);
  });

  it('merges an unserved historical slug into the record of the same posting', () => {
    commit({ active: [activeJob('acme-old-id', 'cuoco-locarno', 7, { slugByLocale: { it: 'cuoco-locarno', de: 'koch-locarno' } })] });
    commit({ active: [], expired: [record('chef-locarno', 7)] });

    run();

    const rows = readArchive();
    expect(rows.map((row) => row.slug)).toEqual(['chef-locarno']);
    expect(routesOf(rows).has(routePath('it', 'cuoco-locarno'))).toBe(true);
    expect(routesOf(rows).has(routePath('de', 'koch-locarno'))).toBe(true);
  });

  it('keeps separate records for postings that only share a listing-page identity', () => {
    const listing = 'https://jobs.example.invalid/open-positions';
    commit({
      active: [
        { ...activeJob('acme-a', 'venditore-bellinzona', 0), url: `${listing}#job=a` },
        { ...activeJob('acme-b', 'cassiere-bellinzona', 0), url: `${listing}#job=b` },
      ],
    });
    commit({ active: [] });

    run();

    expect(readArchive().map((row) => row.slug).sort())
      .toEqual(['cassiere-bellinzona', 'venditore-bellinzona']);
  });

  it('restores a historical entry that names no source posting', () => {
    const legacy = record('stagista-biasca', 9, { expiredAt: daysAgo(50) });
    delete legacy.sourceIdentity;
    commit({ active: [], expired: [legacy] });
    commit({ active: [], expired: [record('apprendista-biasca', 9)] });

    run();

    expect(readArchive().map((row) => row.slug).sort())
      .toEqual(['apprendista-biasca', 'stagista-biasca']);
  });

  it('is a fixed point when the history already contains the output of the previous run', () => {
    // `other` owns the slug the lost posting used before its rename.
    const other = record('infermiere-bellinzona', 1, { expiredAt: daysAgo(45) });
    const renamed = record('infermiere-bellinzona-0a1b2c3d', 2, { expiredAt: daysAgo(20) });
    commit({
      active: [
        activeJob('acme-2', 'infermiere-bellinzona', 2, { crawledAt: daysAgo(2) }),
        unrelatedDrop(),
      ],
    });
    commit({ active: [], expired: [other, renamed] });
    const before = routesOf([other, renamed]);

    run();
    const first = readArchive();
    commit({});
    run();
    const second = readArchive();

    expect(missing(before, first)).toEqual([]);
    expect(first.map((row) => row.slug).sort())
      .toEqual(['custode-airolo', 'infermiere-bellinzona', 'infermiere-bellinzona-0a1b2c3d']);
    // The owner of the reused slug must not be turned into the other posting.
    expect(first.find((row) => row.slug === 'infermiere-bellinzona')?.sourceIdentity)
      .toBe(`url:${sourceUrl(1)}`);
    expect(hex8Routes(first)).toEqual(hex8Routes([other, renamed]));
    expect(second).toEqual(first);
  });

  it('keeps the complete route set of a deep record whose slug is absorbed (planzer shape)', () => {
    const depth = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);
    // A flat slug that also sits in some buckets is served only by those buckets.
    const holder = record('addetto-al-trasbordo-dintikon', 4088386, {
      slugByLocale: {
        it: 'addetto-al-trasbordo-dintikon',
        en: 'employee-envelope-dintikon-33c84872',
      },
      previousSlugs: ['employee-envelope-dintikon', 'umschlag-dintikon', ...depth('flat', 40)],
      previousSlugsByLocale: {
        it: ['employee-envelope-dintikon', ...depth('it', 20)],
        de: ['employee-envelope-dintikon', ...depth('de', 3)],
        fr: ['employee-envelope-dintikon', ...depth('fr', 20)],
        en: ['umschlag-dintikon', ...depth('en', 20)],
      },
      expiredAt: daysAgo(40),
    });
    const current = record('busta-dipendenti-dintikon', 4104005, {
      previousSlugs: ['employee-envelope-dintikon'],
      previousSlugsByLocale: { en: ['employee-envelope-dintikon'] },
      expiredAt: daysAgo(4),
    });
    const newerPayload = activeJob('acme-busta', 'busta-dipendenti-dintikon', 4104005, {
      slugByLocale: { it: 'busta-dipendenti-dintikon', de: 'mitarbeiter-umschlag-dintikon' },
      crawledAt: daysAgo(1),
    });
    commit({ active: [newerPayload, unrelatedDrop()], expired: [holder, current] });
    commit({ active: [] });
    const before = routesOf([holder, current]);

    run();
    const first = readArchive();
    commit({});
    run();

    expect(missing(before, first)).toEqual([]);
    expect(routesOf(first).has(routePath('de', 'mitarbeiter-umschlag-dintikon'))).toBe(true);
    expect(missing(before, readArchive())).toEqual([]);
  });
});

describe('history backfill: one listing URL for successive postings', () => {
  // No posting token anywhere: the URL names the page that lists the vacancies.
  const listing = 'https://jobs.example.invalid/jobs';
  const onListing = (id: string, slug: string, extra: Row = {}) => (
    activeJob(id, slug, 0, { url: listing, title: `Posting ${id}`, ...extra })
  );
  const listingRecord = (slug: string, extra: Row = {}) => {
    const active = record(slug, 0, { sourceIdentity: `url:${listing}`, ...extra });
    const expired = buildExpiredEntry(active);
    preserveActiveRouteOwnersInExpiredEntry(expired, active);
    return {
      ...active,
      routeOwners: expired.routeOwners || [],
    };
  };
  const routesBySlug = (rows: Row[]) => Object.fromEntries(
    rows.filter((row) => row.slug !== 'custode-airolo')
      .map((row) => [row.slug, [...routesOf([row])].sort()]),
  );
  const runTwice = () => {
    run();
    const first = readArchive();
    commit({});
    run();
    return { first, second: readArchive() };
  };

  it('keeps two records when no single version shows both postings', () => {
    commit({ active: [onListing('a', 'old', { crawledAt: daysAgo(40), slugByLocale: { it: 'old', de: 'alt' } })] });
    commit({ active: [onListing('b', 'new', { slugByLocale: { it: 'new', de: 'neu' } })] });
    commit({ active: [] });

    const { first, second } = runTwice();

    expect(routesBySlug(first)).toEqual({
      old: [routePath('de', 'alt'), routePath('de', 'old'), routePath('it', 'old'), routePath('en', 'old'), routePath('fr', 'old')].sort(),
      new: [routePath('de', 'neu'), routePath('de', 'new'), routePath('it', 'new'), routePath('en', 'new'), routePath('fr', 'new')].sort(),
    });
    expect(second).toEqual(first);
  });

  it('keeps them apart while the second posting is still open', () => {
    commit({ active: [onListing('a', 'old', { crawledAt: daysAgo(40) }), unrelatedDrop()] });
    commit({ active: [onListing('b', 'new')] });

    const { first, second } = runTwice();

    expect(routesBySlug(first)).toEqual({ old: fallbackLocaleRoutes('old') });
    expect(second).toEqual(first);
  });

  it('keeps apart a posting known only from the archive and a later lost job', () => {
    commit({ active: [onListing('b', 'new')], expired: [listingRecord('old', { id: 'a' })] });
    commit({ active: [] });

    const { first, second } = runTwice();

    expect(routesBySlug(first)).toEqual({ old: fallbackLocaleRoutes('old'), new: fallbackLocaleRoutes('new') });
    expect(second).toEqual(first);
  });

  it('keeps a recovered posting separate when an archived identity history retains the listing URL', () => {
    const listingIdentity = `url:${listing}`;
    const archived = listingRecord('archive-current', {
      id: 'a',
      sourceIdentity: `url:${sourceUrl(1)}`,
      previousSlugs: ['archive-historical'],
      sourceIdentityHistory: [{ sourceIdentity: listingIdentity }],
    });
    const recovered = onListing('b', 'recovered-current', {
      sourceIdentity: listingIdentity,
      previousSlugs: ['recovered-historical'],
    });
    commit({ active: [recovered], expired: [archived] });
    commit({ active: [], expired: [archived] });

    const { first, second } = runTwice();

    expect(first).toHaveLength(2);
    const routes = routesBySlug(first);
    expect(routes['archive-current']).toEqual(expect.arrayContaining([
      routePath('it', 'archive-current'), routePath('it', 'archive-historical'),
      routePath('de', 'archive-historical'), routePath('en', 'archive-historical'), routePath('fr', 'archive-historical'),
    ]));
    expect(routes['recovered-current']).toEqual(expect.arrayContaining([
      routePath('it', 'recovered-current'), routePath('it', 'recovered-historical'),
      routePath('de', 'recovered-historical'), routePath('en', 'recovered-historical'), routePath('fr', 'recovered-historical'),
    ]));
    expect(second).toEqual(first);
  });

  it('keeps apart a lost job that declares the listing identity only in its history', () => {
    // `a` has its own detail page today and the listing URL in its history; the
    // older `b` is identified by the listing URL. Never open together.
    const ownDetail = 'https://jobs.example.invalid/jobs/a';
    commit({ active: [onListing('b', 'new', { crawledAt: daysAgo(40) })] });
    commit({
      active: [onListing('a', 'old', {
        url: ownDetail,
        sourceIdentityHistory: [{ sourceIdentity: `url:${listing}` }],
        crawledAt: daysAgo(3),
      })],
    });
    commit({ active: [] });

    const { first, second } = runTwice();
    commit({});
    run();

    expect(routesBySlug(first)).toEqual({ old: fallbackLocaleRoutes('old'), new: fallbackLocaleRoutes('new') });
    expect(routesBySlug(second)).toEqual(routesBySlug(first));
    // The second run only completes `a`'s identity history with its own primary
    // identity (the existing same-slug merge); from there nothing moves.
    expect(readArchive()).toEqual(second);
  });

  it('still folds a rename that keeps the id into one record', () => {
    commit({ active: [], expired: [listingRecord('lattoniere-faido', { id: 'a' })] });
    commit({ active: [], expired: [listingRecord('lattoniere-esperto-faido', { id: 'a', expiredAt: daysAgo(10) })] });

    const { first, second } = runTwice();

    expect(first.map((row) => row.slug)).toEqual(['lattoniere-esperto-faido']);
    expect(routesOf(first).has(routePath('it', 'lattoniere-faido'))).toBe(true);
    expect(hex8Routes(first)).toEqual([]);
    expect(second).toEqual(first);
  });

  it('folds a same-id rename into its own record on a page shared by other postings', () => {
    commit({ active: [onListing('c', 'gessatore-faido'), onListing('a', 'lattoniere-faido')] });
    commit({
      active: [],
      expired: [
        listingRecord('gessatore-faido', { id: 'c', expiredAt: daysAgo(2) }),
        listingRecord('lattoniere-faido', { id: 'a', expiredAt: daysAgo(40) }),
      ],
    });
    commit({
      active: [unrelatedDrop()],
      expired: [
        listingRecord('gessatore-faido', { id: 'c', expiredAt: daysAgo(2) }),
        listingRecord('lattoniere-esperto-faido', { id: 'a', expiredAt: daysAgo(10) }),
      ],
    });
    commit({ active: [] });

    const { first, second } = runTwice();

    expect(Object.keys(routesBySlug(first)).sort())
      .toEqual(['gessatore-faido', 'lattoniere-esperto-faido']);
    expect(routesBySlug(first)['lattoniere-esperto-faido'])
      .toEqual([
        ...fallbackLocaleRoutes('lattoniere-esperto-faido'),
        ...fallbackLocaleRoutes('lattoniere-faido'),
      ].sort());
    expect(second).toEqual(first);
  });

  it('still folds a rename with a new id when the URL names one posting', () => {
    commit({ active: [activeJob('first-id', 'selciatore-olivone', 21, { crawledAt: daysAgo(40) })] });
    commit({ active: [activeJob('second-id', 'selciatore-esperto-olivone', 21)] });
    commit({ active: [] });

    const { first, second } = runTwice();

    expect(first.map((row) => row.slug)).toEqual(['selciatore-esperto-olivone']);
    expect(routesOf(first).has(routePath('it', 'selciatore-olivone'))).toBe(true);
    expect(hex8Routes(first)).toEqual([]);
    expect(second).toEqual(first);
  });
});

describe('replacing an archived record with a newer payload (cleanup-jobs)', () => {
  it('carries the replaced routes and identities onto the newer payload', () => {
    const previous = record('fiorista-ascona', 1, {
      slugByLocale: { it: 'fiorista-ascona', de: 'florist-ascona' },
      previousSlugsByLocale: { fr: ['fleuriste-ascona'] },
    });
    const entry: Row = record('fiorista-ascona', 2, { expiredAt: daysAgo(1) });
    const before = routesOf([previous]);

    expect(carryReplacedExpiredEntry(entry, previous, 'test')).toBe(true);

    expect(missing(before, [entry])).toEqual([]);
    expect(entry.sourceIdentityHistory.map((h: Row) => h.sourceIdentity).sort())
      .toEqual([`url:${sourceUrl(1)}`, `url:${sourceUrl(2)}`]);
  });

  it('accepts a payload that replaces nothing', () => {
    expect(carryReplacedExpiredEntry(record('barista-ascona', 3), undefined, 'test')).toBe(true);
  });
});

/** A collision already on disk, with the same claimants after the run, stops nothing and moves nobody (#24471). */
function expectKnownCollisionKept(result: Row | null | undefined) {
  expect(result?.preexistingAmbiguousRoutes).toBeGreaterThan(0);
  expect(result).toMatchObject({ ambiguousRoutes: 0, refusedRoutes: 0, lost: 0, ownerChanged: 0 });
}

describe('history backfill complete ownership and evidence gates', () => {
  it('enriches a job whose route already collides on disk without moving either owner', () => {
    const historicalActive = activeJob('acme-active', 'shared-route', 31, { firstSeenAt: daysAgo(70) });
    const currentActive = activeJob('acme-active', 'shared-route', 31);
    const conflictingExpired = record('shared-route', 32);
    commit({ active: [historicalActive] });
    commit({ active: [currentActive], expired: [conflictingExpired] });
    const expiredBytes = readFileSync(expiredPath());

    const result = run();

    expect(result?.activeEnriched).toBe(1);
    expectKnownCollisionKept(result);
    expect(readActive()).toEqual([
      { ...currentActive, firstSeenAt: historicalActive.firstSeenAt, sourceIdentity: `url:${currentActive.url}` },
    ]);
    expect(readFileSync(expiredPath())).toEqual(expiredBytes);
  });

  it('leaves both owners in place when an active route already collides with an expired alias', () => {
    const active = activeJob('acme-active', 'shared-route', 31);
    const expiredAlias = record('retired-route', 32, {
      previousSlugsByLocale: { it: ['shared-route'] },
      previousSlugCantonByLocale: { it: { 'shared-route': 'TI' } },
    });
    commit({ active: [active], expired: [expiredAlias] });
    const expiredBytes = readFileSync(expiredPath());

    const result = run();

    expectKnownCollisionKept(result);
    expect(readActive()).toEqual([{ ...active, sourceIdentity: `url:${active.url}` }]);
    expect(readFileSync(expiredPath())).toEqual(expiredBytes);
  });

  it('keeps equal locale slugs when their emitted canton paths differ', () => {
    const current = activeJob('acme-active', 'shared-route', 31, { canton: 'TI' });
    const expiredOtherCanton = record('shared-route', 32, { canton: 'ZH' });
    commit({ active: [current], expired: [expiredOtherCanton] });

    const result = run();

    expect(result?.refusedRoutes).toBe(0);
    expect(result?.ambiguousRoutes).toBe(0);
    const routeOwners = (result?.routesAfter || []).filter(
      (route) => route.locale === 'it' && route.slug === 'shared-route',
    );
    expect(routeOwners.map((route) => route.cantons).flat().sort()).toEqual(['TI', 'ZH']);
    expect(new Set(routeOwners.map((route) => route.routeKey)).size).toBe(2);
    expect(readArchive()).toHaveLength(1);
    expect(readArchive()[0].canton).toBe('ZH');
  });

  it('preserves the exact master canton route and legacy-TI mirror when backfill archives a lost active job', () => {
    const masterSlug = 'sachbearbeiter-acme-zurich-master';
    const lost = activeJob('acme-master-route', masterSlug, 39, {
      canton: 'ZH',
      slugByLocale: {
        it: 'sachbearbeiter-acme-zurich',
        en: 'clerk-acme-zurich',
        de: 'sachbearbeiter-acme-zurich',
        fr: 'assistant-acme-zurich',
      },
    });
    commit({ active: [lost] });
    commit({ active: [] });

    const result = run();

    const archived = readArchive().find((entry) => entry.sourceIdentity === `url:${sourceUrl(39)}`);
    expect(archived).toBeDefined();
    if (!archived) throw new Error('backfill did not persist the identified posting');
    expect(result?.refusedRoutes).toBe(0);
    const expectedMasterPaths = new Set(jobDetailOwnershipRouteClaimsFor(lost, { expired: false })
      .filter((claim) => claim.locale === 'it' && claim.slug === masterSlug && claim.resolved)
      .flatMap((claim) => (claim.path ? [claim.path] : [])));
    const archiveMasterClaims = jobDetailOwnershipRouteClaimsFor(archived, { expired: true })
      .filter((claim) => claim.locale === 'it' && claim.slug === masterSlug);
    expect(new Set(archiveMasterClaims.filter((claim) => claim.resolved && claim.path)
      .flatMap((claim) => (claim.path ? [claim.path] : [])))).toEqual(expectedMasterPaths);
    expect(archiveMasterClaims.every((claim) => claim.resolved && claim.routeOwner === true)).toBe(true);
    expect(archived?.routeOwners).toEqual(expect.arrayContaining([
      expect.objectContaining({
        locale: 'it', slug: masterSlug, canton: 'ZH',
        path: jobDetailOwnershipPathsFor('it', masterSlug, lost, { expired: false })?.paths[0],
      }),
      expect.objectContaining({
        locale: 'it', slug: masterSlug, canton: 'TI',
        path: jobDetailOwnershipPathsFor('it', masterSlug, { ...lost, canton: 'TI' }, { expired: true })?.paths[0],
      }),
    ]));
  });

  it('recovers historical expired entries with one slug from distinct canton paths', () => {
    const expiredTi = record('shared-history-route', 41, { canton: 'TI' });
    const expiredZurich = record('shared-history-route', 42, { canton: 'ZH' });
    commit({ active: [], expired: [expiredTi, expiredZurich] });
    commit({ active: [], expired: [] });

    const result = run();

    expect(result?.refusedRoutes).toBe(0);
    expect(readArchive().map((entry) => entry.canton).sort()).toEqual(['TI', 'ZH']);
    const routeOwners = (result?.routesAfter || []).filter(
      (route) => route.locale === 'it' && route.slug === 'shared-history-route',
    );
    expect(routeOwners.map((route) => route.cantons).flat().sort()).toEqual(['TI', 'ZH']);
    expect(new Set(routeOwners.map((route) => route.routeKey)).size).toBe(2);
  });

  it('refuses two historical owners of the same emitted path without writing either', () => {
    const firstOwner = record('shared-historical-owner-route', 47, { canton: 'TI' });
    const secondOwner = record('shared-historical-owner-route', 48, { canton: 'TI' });
    commit({ active: [], expired: [firstOwner, secondOwner] });
    commit({ active: [], expired: [] });
    const expiredBytes = readFileSync(expiredPath());

    const result = run();

    expect(result?.ambiguousRoutes).toBeGreaterThan(0);
    expect(result?.refusedRoutes).toBeGreaterThan(0);
    expect(readFileSync(expiredPath())).toEqual(expiredBytes);
  });

  it('collapses exact emitted-path duplicates beside a distinct canton path', () => {
    const current = record('shared-component-route', 43, { canton: 'TI' });
    const aliasOwner = record('renamed-component-route', 43, {
      canton: 'TI',
      previousSlugsByLocale: { it: ['shared-component-route'] },
      previousSlugCantonByLocale: { it: { 'shared-component-route': 'TI' } },
    });
    const otherCanton = record('shared-component-route', 44, { canton: 'ZH' });

    const collapsed = collapseBackfillArchiveCandidates([current, aliasOwner, otherCanton]);

    expect(collapsed).toHaveLength(2);
    expect(collapsed.map((entry) => entry.canton).sort()).toEqual(['TI', 'ZH']);
  });

  it('refuses a newly recovered route with an invalid explicit canton before writing', () => {
    const lost = activeJob('acme-invalid-canton', 'invalid-route', 33, {
      firstSeenAt: daysAgo(70),
      canton: 'ZZ',
      location: 'Lugano',
    });
    commit({ active: [lost], expired: [] });
    commit({ active: [], expired: [] });
    const expiredBytes = readFileSync(expiredPath());

    const result = run();

    expect(result?.unresolvedRoutes).toBeGreaterThan(0);
    expect(result?.refusedRoutes).toBeGreaterThan(0);
    expect(readFileSync(expiredPath())).toEqual(expiredBytes);
  });

  it('refuses an expired alias with an invalid mapped canton instead of using its row canton', () => {
    const invalidAlias = record('current-route', 34, {
      canton: 'TI',
      previousSlugsByLocale: { it: ['invalid-alias'] },
      previousSlugCantonByLocale: { it: { 'invalid-alias': 'ZZ' } },
    });
    commit({ active: [], expired: [invalidAlias] });
    commit({ active: [], expired: [] });
    const expiredBytes = readFileSync(expiredPath());

    const result = run();

    expect(result?.unresolvedRoutes).toBeGreaterThan(0);
    expect(result?.refusedRoutes).toBeGreaterThan(0);
    expect(readFileSync(expiredPath())).toEqual(expiredBytes);
  });

  it('leaves a known route alone when an unresolved owner already claims the same locale and slug', () => {
    const unresolved = record('shared-unknown-route', 45, {
      canton: 'ZZ',
      location: 'Lugano',
    });
    const known = record('shared-unknown-route', 46, { canton: 'TI' });
    commit({ active: [], expired: [unresolved] });
    commit({ active: [], expired: [unresolved, known] });
    const expiredBytes = readFileSync(expiredPath());

    const result = run();

    expect(result).toMatchObject({ outcome: 'nothing-to-recover', refusedRoutes: 0 });
    expect(readFileSync(expiredPath())).toEqual(expiredBytes);
  });

  it('leaves same-route expired owners alone when one of them has no posting identity', () => {
    const unknownExpired = record('shared-route', 71);
    delete unknownExpired.sourceIdentity;
    const knownExpired = record('shared-route', 72);
    commit({ active: [], expired: [unknownExpired, knownExpired] });
    const expiredBytes = readFileSync(expiredPath());

    const result = run();

    expect(result).toMatchObject({ outcome: 'nothing-to-recover', refusedRoutes: 0 });
    expect(readFileSync(expiredPath())).toEqual(expiredBytes);
  });

  it('deduplicates repeated blob OIDs without changing recovered records or canton route evidence', () => {
    const lost = activeJob('acme-lost', 'caporeparto-lugano', 41, {
      firstSeenAt: daysAgo(50),
      canton: 'TI',
      slugByLocale: {
        it: 'caporeparto-lugano',
        de: 'teamleiter-lugano',
        en: 'team-lead-lugano',
        fr: 'chef-equipe-lugano',
      },
      previousSlugsByLocale: {
        it: ['capo-lugano'],
        de: ['leiter-lugano'],
      },
      previousSlugCantonByLocale: {
        it: { 'capo-lugano': 'TI' },
        de: { 'leiter-lugano': 'TI' },
      },
    });
    commit({ active: [lost] });
    commit({ active: [] });
    commit({ active: [lost] }); // same blob OID as the first commit
    commit({ active: [] });

    const controlParent = mkdtempSync(path.join(tmpdir(), 'backfill-expired-no-dedup-'));
    const controlRoot = path.join(controlParent, 'repo');
    // A Git clone copies the committed object graph as Git objects and avoids
    // racing Vitest workers while recursively copying a live `.git/objects`
    // directory in parallel tests.
    git(['clone', '--quiet', '--no-hardlinks', root, controlRoot]);
    const optimized = run();
    const reference = processSlice(FILE, {
      rootDir: controlRoot,
      byCrawlerDir: path.join(controlRoot, 'data', 'jobs', 'by-crawler'),
      expiredDir: path.join(controlRoot, 'data', 'jobs', 'expired', 'by-crawler'),
      deduplicateHistoryBlobs: false,
      includeRouteSnapshots: true,
    });
    const optimizedArchive = readArchive();
    const referenceArchive = JSON.parse(readFileSync(
      path.join(controlRoot, 'data', 'jobs', 'expired', 'by-crawler', FILE),
      'utf8',
    ));

    expect(optimized?.lostJobs).toBeGreaterThan(0);
    expect(optimized?.added).toBeGreaterThan(0);
    expect(optimized?.historyBlobParseCount).toBe(optimized?.historyBlobCount);
    expect(reference?.historyBlobParseCount).toBeGreaterThan(reference?.historyBlobCount || 0);
    expect(optimizedArchive).toEqual(referenceArchive);
    expect(optimizedArchive[0].previousSlugCantonByLocale).toEqual({
      it: { 'capo-lugano': 'TI' },
      de: { 'leiter-lugano': 'TI' },
    });
    for (const [locale, slug] of [
      ['it', 'caporeparto-lugano'], ['de', 'teamleiter-lugano'], ['en', 'team-lead-lugano'],
      ['fr', 'chef-equipe-lugano'], ['it', 'capo-lugano'], ['de', 'leiter-lugano'],
    ]) {
      expect(optimized?.routesAfter).toEqual(expect.arrayContaining([
        expect.objectContaining({ locale, slug, resolved: true }),
      ]));
    }
    expect(optimized?.routesAfter.find((route) => route.locale === 'it' && route.slug === 'capo-lugano')?.cantons)
      .toContain('TI');
    rmSync(controlParent, { recursive: true, force: true });
  });

  it('discovers a renamed slice predecessor and recovers its historical posting', () => {
    const oldPath = path.join(root, 'data', 'jobs', 'by-crawler', 'acme-legacy.json');
    const previous = activeJob('acme-renamed', 'impiegato-mendrisio', 51, { firstSeenAt: daysAgo(60) });
    writeFileSync(oldPath, `${JSON.stringify([previous], null, 2)}\n`);
    const commitWithDate = (message: string) => {
      clock += 60;
      const date = `${clock} +0000`;
      git(['add', '-A']);
      git(['commit', '-qm', message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
    };
    commitWithDate('legacy crawler path');
    git(['mv', oldPath, activePath()]);
    commitWithDate('rename crawler path');
    writeFileSync(activePath(), '[]\n');
    commitWithDate('posting disappeared');

    const result = run();

    expect(result?.historyComplete).toBe(true);
    expect(result?.historyBlobParseCount).toBe(result?.historyBlobCount);
    expect(readArchive().some((row) => row.slug === 'impiegato-mendrisio')).toBe(true);
  });
});
