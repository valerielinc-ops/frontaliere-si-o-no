// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ROUTE_OWNER_PRUNE_AFTER_DAYS,
  isCalendarDate,
  loadRouteOwners,
  mergeRouteOwners,
  mergeUpdatedAt,
  parseRouteOwners,
  routeOwnerKey,
  runLocaleSlugRouteClaims,
  serializeRouteOwners,
} from '../scripts/lib/locale-slug-route-claims.mjs';
import { appendSlugDisambiguator, stableSlugHash } from '../scripts/lib/dedicated-crawler-common.mjs';
import { MAX_SLUG_LENGTH } from '../scripts/lib/regenerate-slugs-helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();
// One shared instant: jobs of a group were first seen in the same crawl.
const FIRST_SEEN = daysAgo(30);
const dayString = (offsetDays = 0) => new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10);

type TestJob = {
  id: string;
  slug: string;
  title: string;
  company: string;
  location: string;
  canton: string;
  url: string;
  datePosted: string;
  firstSeenAt: string;
  slugByLocale: Record<string, string>;
  previousSlugs?: string[];
  previousSlugsByLocale?: Record<string, string[]>;
};

function job(id: string, overrides: Partial<TestJob> = {}): TestJob {
  return {
    id,
    slug: `it-${id}`,
    title: 'Verkaeufer Food',
    company: 'Beispiel Handel AG',
    location: 'Zuerich',
    canton: 'ZH',
    url: `https://jobs.example.test/${id}`,
    datePosted: daysAgo(5),
    firstSeenAt: FIRST_SEEN,
    slugByLocale: {
      it: `it-${id}`,
      en: `en-${id}`,
      de: 'verkaeufer-food-beispiel-handel-zuerich',
      fr: `fr-${id}`,
    },
    ...overrides,
  };
}

const DE_ZH = (slug = 'verkaeufer-food-beispiel-handel-zuerich') => routeOwnerKey('de', 'ZH', slug);

let tmp: string;
let ownersPath: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'route-claims-'));
  ownersPath = path.join(tmp, 'owners.json');
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

// The file last changed 10 days ago: FIRST_SEEN (30 days ago) is long-standing,
// a job first seen "today" is a newcomer.
const UPDATED_AT = daysAgo(10);

function seedOwners(owners: Record<string, { owner: string; since: string; inactiveSince?: string }> = {}, updatedAt = UPDATED_AT) {
  fs.writeFileSync(ownersPath, serializeRouteOwners(owners, updatedAt));
}

function run(jobs: TestJob[], today = dayString()) {
  return runLocaleSlugRouteClaims({ jobs, root: ROOT, ownersPath, today });
}

function owners() {
  const loaded = loadRouteOwners(ownersPath);
  if (loaded.status !== 'ok') throw new Error(`owners file ${loaded.status}`);
  return loaded.owners;
}

describe('locale slug route claims: a single holder per translated route', () => {
  it('keeps the build-order holder of three same-slug DE jobs and gives the others unique slugs', () => {
    seedOwners();
    const newest = job('co-aaa111', { datePosted: daysAgo(1) });
    const middle = job('co-bbb222', { datePosted: daysAgo(3) });
    const oldest = job('co-ccc333', { datePosted: daysAgo(9) });
    const plain = newest.slugByLocale.de;
    // Mutable previous slugs must be left exactly as they were (I4).
    middle.previousSlugsByLocale = { de: ['older-slug'] };

    const result = run([oldest, middle, newest]);

    expect(result.skipped).toBe(false);
    expect(newest.slugByLocale.de).toBe(plain);
    for (const loser of [middle, oldest]) {
      expect(loser.slugByLocale.de).toBe(appendSlugDisambiguator(plain, stableSlugHash(loser)));
      expect(loser.slugByLocale.de).not.toBe(plain);
      expect(loser.slugByLocale.en).toBe(`en-${loser.id}`);
      expect(loser.previousSlugs ?? []).not.toContain(plain);
      expect(Object.values(loser.previousSlugsByLocale ?? {}).flat()).not.toContain(plain);
    }
    expect(middle.previousSlugsByLocale).toEqual({ de: ['older-slug'] });
    expect(new Set([newest, middle, oldest].map((j) => j.slugByLocale.de)).size).toBe(3);
    expect(owners()[DE_ZH()]).toMatchObject({ owner: newest.id });
  });

  it('keeps expired and retired route claimants from displacing a live owner', () => {
    seedOwners();
    const expired = Object.assign(job('co-expired1', { datePosted: daysAgo(0) }), {
      expiredAt: daysAgo(1),
    });
    const retiredUrl = 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571';
    const retired = Object.assign(job('co-retired1', { datePosted: daysAgo(0), url: retiredUrl }), {
      sourceUrl: retiredUrl,
    });
    const survivor = job('co-live001', { datePosted: daysAgo(5) });
    const liveLoser = job('co-live002', { datePosted: daysAgo(6) });
    const canonicalSlug = survivor.slugByLocale.de;

    run([expired, retired, liveLoser, survivor]);

    expect(survivor.slugByLocale.de).toBe(canonicalSlug);
    expect(liveLoser.slugByLocale.de).not.toBe(canonicalSlug);
    expect(expired.slugByLocale.de).toBe(canonicalSlug);
    expect(retired.slugByLocale.de).toBe(canonicalSlug);
    expect(owners()[DE_ZH()]).toMatchObject({ owner: survivor.id });
  });

  it('treats BL and BS as one section (Basel)', () => {
    seedOwners();
    const bl = job('co-bl0001', { canton: 'BL', location: 'Liestal', datePosted: daysAgo(2) });
    const bs = job('co-bs0001', { canton: 'BS', location: 'Basel', datePosted: daysAgo(4) });
    const zh = job('co-zh0001', { canton: 'ZH', location: 'Zuerich', datePosted: daysAgo(1) });
    const plain = bl.slugByLocale.de;

    run([bs, bl, zh]);

    expect(bl.slugByLocale.de).toBe(plain);
    expect(bs.slugByLocale.de).not.toBe(plain);
    // Zurich is another section: its identical slug is not a collision.
    expect(zh.slugByLocale.de).toBe(plain);
    expect(Object.keys(owners())).toEqual([routeOwnerKey('de', 'BASILEA', plain)]);
  });

  it('settles a different-site case (slug without the city) and a same-site case', () => {
    seedOwners();
    // Post style: the slug has no city, the sites differ.
    const untervaz = job('post-0001', { location: 'Untervaz', canton: 'GR', datePosted: daysAgo(1), slugByLocale: { it: 'it-post-1', en: 'en-post-1', de: 'zusteller-briefe-post', fr: 'fr-post-1' } });
    const scuol = job('post-0002', { location: 'Scuol', canton: 'GR', datePosted: daysAgo(6), slugByLocale: { it: 'it-post-2', en: 'en-post-2', de: 'zusteller-briefe-post', fr: 'fr-post-2' } });
    // Coop style: same title, company and city.
    const coopA = job('coop-0001', { datePosted: daysAgo(2) });
    const coopB = job('coop-0002', { datePosted: daysAgo(3) });

    run([scuol, untervaz, coopB, coopA]);

    expect(untervaz.slugByLocale.de).toBe('zusteller-briefe-post');
    expect(scuol.slugByLocale.de).toBe(appendSlugDisambiguator('zusteller-briefe-post', stableSlugHash(scuol)));
    expect(coopA.slugByLocale.de).toBe('verkaeufer-food-beispiel-handel-zuerich');
    expect(coopB.slugByLocale.de).toBe(appendSlugDisambiguator('verkaeufer-food-beispiel-handel-zuerich', stableSlugHash(coopB)));
  });

  it('leaves Italian slugs and unique translated slugs alone (I5)', () => {
    seedOwners();
    const seeded = fs.readFileSync(ownersPath, 'utf8');
    const a = job('co-aaa111', { slugByLocale: { it: 'same-it-slug', en: 'en-a', de: 'de-a', fr: 'fr-a' } });
    const b = job('co-bbb222', { slugByLocale: { it: 'same-it-slug', en: 'en-b', de: 'de-b', fr: 'fr-b' } });

    const result = run([a, b]);

    expect(result.skipped).toBe(false);
    expect(a.slugByLocale.it).toBe('same-it-slug');
    expect(b.slugByLocale.it).toBe('same-it-slug');
    expect(b.slugByLocale.de).toBe('de-b');
    expect(owners()).toEqual({});
    // No route changed: the file stays byte for byte as it was (updatedAt included).
    expect(fs.readFileSync(ownersPath, 'utf8')).toBe(seeded);
  });

  it('does not let a foreign-location or fixture record take a route', () => {
    seedOwners();
    const foreign = job('co-foreign', { location: 'London', canton: 'ZH', datePosted: daysAgo(0) });
    const fixture = job('fixture-0001', { company: 'Fixture Corp SA', datePosted: daysAgo(0) });
    const real = job('co-real001', { datePosted: daysAgo(8) });
    const plain = real.slugByLocale.de;

    run([foreign, fixture, real]);

    expect(real.slugByLocale.de).toBe(plain);
    expect(foreign.slugByLocale.de).toBe(plain);
    expect(owners()).toEqual({});
  });
});

describe('locale slug route claims: stability over time (I2, I3)', () => {
  function cycleOne() {
    const holder = job('co-aaa111', { datePosted: daysAgo(2) });
    const loser = job('co-bbb222', { datePosted: daysAgo(6) });
    run([holder, loser]);
    return { holder, loser };
  }

  it('does not change holder when a loser is later posted more recently than the holder', () => {
    seedOwners();
    const first = cycleOne();
    const loserSlug = first.loser.slugByLocale.de;

    // Next deploy: both jobs come back from the crawler slices with the plain
    // slug again, and the loser now carries the newer datePosted.
    const holder = job('co-aaa111', { datePosted: daysAgo(6) });
    const loser = job('co-bbb222', { datePosted: daysAgo(0) });
    run([loser, holder], dayString(1));

    expect(holder.slugByLocale.de).toBe('verkaeufer-food-beispiel-handel-zuerich');
    expect(loser.slugByLocale.de).toBe(loserSlug);
    expect(owners()[DE_ZH()]).toMatchObject({ owner: 'co-aaa111' });
  });

  it('keeps the suffix of a loser when the holder expires, and never promotes it', () => {
    seedOwners();
    const first = cycleOne();
    const loserSlug = first.loser.slugByLocale.de;

    const loser = job('co-bbb222', { datePosted: daysAgo(6) });
    const result = run([loser], dayString(2));

    expect(result.skipped).toBe(false);
    if (result.skipped) return;
    expect(result.stats.ownersInactive).toBe(1);
    expect(loser.slugByLocale.de).toBe(loserSlug);
    expect(loser.slugByLocale.de).not.toBe('verkaeufer-food-beispiel-handel-zuerich');
    // The owner stays recorded while a claimant is still active.
    expect(owners()[DE_ZH()]).toMatchObject({ owner: 'co-aaa111' });
    expect(owners()[DE_ZH()].inactiveSince).toBeUndefined();
  });

  it('gives a newcomer that collides with a recorded holder the suffix, even with the newest datePosted', () => {
    seedOwners({ [DE_ZH()]: { owner: 'co-aaa111', since: dayString(-10) } });
    const holder = job('co-aaa111', { datePosted: daysAgo(20), firstSeenAt: daysAgo(40) });
    const newcomer = job('co-new0001', { datePosted: daysAgo(0), firstSeenAt: daysAgo(0) });

    run([newcomer, holder]);

    expect(holder.slugByLocale.de).toBe('verkaeufer-food-beispiel-handel-zuerich');
    expect(newcomer.slugByLocale.de).toBe(appendSlugDisambiguator('verkaeufer-food-beispiel-handel-zuerich', stableSlugHash(newcomer)));
  });

  it('protects an unrecorded sole holder from a newcomer with a more recent datePosted', () => {
    seedOwners();
    const established = job('co-old0001', { datePosted: daysAgo(30), firstSeenAt: daysAgo(30) });
    const newcomer = job('co-new0001', { datePosted: daysAgo(0), firstSeenAt: daysAgo(0) });

    run([newcomer, established]);

    expect(established.slugByLocale.de).toBe('verkaeufer-food-beispiel-handel-zuerich');
    expect(newcomer.slugByLocale.de).not.toBe('verkaeufer-food-beispiel-handel-zuerich');
    expect(owners()[DE_ZH()]).toMatchObject({ owner: 'co-old0001' });
  });

  it('keeps the renderer-served job when two long-standing claimants disagree on first-seen and datePosted', () => {
    seedOwners();
    // The reviewer's case: both are older than the file, so the renderer's
    // order (newest datePosted first) already serves A and must keep serving A.
    const a = job('co-aaa111', { datePosted: '2026-12-01T00:00:00.000Z', firstSeenAt: '2026-10-01T00:00:00.000Z' });
    const b = job('co-bbb222', { datePosted: '2026-11-01T00:00:00.000Z', firstSeenAt: '2026-09-01T00:00:00.000Z' });
    seedOwners({}, '2026-12-04T00:00:00.000Z');

    run([b, a]);

    expect(a.slugByLocale.de).toBe('verkaeufer-food-beispiel-handel-zuerich');
    expect(b.slugByLocale.de).not.toBe('verkaeufer-food-beispiel-handel-zuerich');
    expect(owners()[DE_ZH()]).toMatchObject({ owner: 'co-aaa111' });
  });

  it('lets the renderer order pick when every claimant is a newcomer', () => {
    seedOwners();
    const first = job('co-aaa111', { datePosted: daysAgo(0), firstSeenAt: daysAgo(1) });
    const second = job('co-bbb222', { datePosted: daysAgo(3), firstSeenAt: daysAgo(2) });

    run([second, first]);

    expect(first.slugByLocale.de).toBe('verkaeufer-food-beispiel-handel-zuerich');
    expect(second.slugByLocale.de).not.toBe('verkaeufer-food-beispiel-handel-zuerich');
  });

  it('advances updatedAt only when the routes change', () => {
    seedOwners();
    const jobs = [job('co-aaa111', { datePosted: daysAgo(1) }), job('co-bbb222', { datePosted: daysAgo(2) })];
    run(jobs);
    const afterFirst = loadRouteOwners(ownersPath);
    expect(afterFirst.status === 'ok' && Date.parse(afterFirst.updatedAt) > Date.parse(UPDATED_AT)).toBe(true);

    const text = fs.readFileSync(ownersPath, 'utf8');
    run(jobs);
    expect(fs.readFileSync(ownersPath, 'utf8')).toBe(text);
  });

  it('falls back to the build order when first-seen dates tie or are unknown', () => {
    seedOwners();
    const a = job('co-aaa111', { datePosted: daysAgo(1) });
    const b = job('co-bbb222', { datePosted: daysAgo(4) });
    const c = job('co-ccc333', { datePosted: daysAgo(0), firstSeenAt: '' });
    c.slugByLocale.de = 'another-route';
    const d = job('co-ddd444', { datePosted: daysAgo(9), firstSeenAt: '' });
    d.slugByLocale.de = 'another-route';

    run([b, a, d, c]);

    expect(a.slugByLocale.de).toBe('verkaeufer-food-beispiel-handel-zuerich');
    expect(b.slugByLocale.de).not.toBe('verkaeufer-food-beispiel-handel-zuerich');
    expect(c.slugByLocale.de).toBe('another-route');
    expect(d.slugByLocale.de).not.toBe('another-route');
  });

  it('is idempotent: a second pass over the already settled jobs changes nothing', () => {
    seedOwners();
    const jobs = [job('co-aaa111', { datePosted: daysAgo(1) }), job('co-bbb222', { datePosted: daysAgo(2) })];
    run(jobs);
    const settled = JSON.stringify(jobs.map((j) => j.slugByLocale));
    const ownersAfterFirst = fs.readFileSync(ownersPath, 'utf8');

    const second = run(jobs);

    expect(JSON.stringify(jobs.map((j) => j.slugByLocale))).toBe(settled);
    expect(fs.readFileSync(ownersPath, 'utf8')).toBe(ownersAfterFirst);
    expect(second.skipped).toBe(false);
    if (!second.skipped) expect(second.changed).toBe(false);
  });
});

describe('locale slug route claims: pruning', () => {
  it('keeps an entry while any claimant is active, even when the owner expired', () => {
    // The route has been idle in the past, then a loser is active again.
    seedOwners({ [DE_ZH()]: { owner: 'co-gone000', since: dayString(-200), inactiveSince: dayString(-150) } });
    const loser = job('co-bbb222');

    run([loser]);

    expect(owners()[DE_ZH()]).toEqual({ owner: 'co-gone000', since: dayString(-200) });
    expect(loser.slugByLocale.de).not.toBe('verkaeufer-food-beispiel-handel-zuerich');
  });

  it('marks a route idle, keeps it for 89 days and removes it only at 90', () => {
    seedOwners({ [DE_ZH()]: { owner: 'co-gone000', since: dayString(-200) } });
    const unrelated = job('co-zzz999', { slugByLocale: { it: 'x-it', en: 'x-en', de: 'x-de', fr: 'x-fr' } });

    run([unrelated], dayString(0));
    expect(owners()[DE_ZH()].inactiveSince).toBe(dayString(0));

    run([unrelated], dayString(ROUTE_OWNER_PRUNE_AFTER_DAYS - 1));
    expect(owners()[DE_ZH()]).toBeDefined();

    run([unrelated], dayString(ROUTE_OWNER_PRUNE_AFTER_DAYS));
    expect(owners()[DE_ZH()]).toBeUndefined();
  });
});

describe('locale slug route claims: invalid dates in an entry', () => {
  const unrelated = () => job('co-zzz999', { slugByLocale: { it: 'x-it', en: 'x-en', de: 'x-de', fr: 'x-fr' } });

  it('never prunes an entry whose inactiveSince is not a real day, and reports it', () => {
    seedOwners({ [DE_ZH()]: { owner: 'co-gone000', since: dayString(-400), inactiveSince: '2026-02-30' } });

    const result = run([unrelated()], dayString(0));

    expect(result.skipped).toBe(false);
    if (result.skipped) return;
    expect(result.stats.invalidDates).toEqual([DE_ZH()]);
    expect(owners()[DE_ZH()]).toMatchObject({ owner: 'co-gone000', inactiveSince: '2026-02-30' });
  });

  it('never prunes an entry whose since is not a real day', () => {
    seedOwners({ [DE_ZH()]: { owner: 'co-gone000', since: '2026-13-01', inactiveSince: dayString(-400) } });

    const result = run([unrelated()], dayString(0));

    expect(result.skipped).toBe(false);
    if (!result.skipped) expect(result.stats.invalidDates).toEqual([DE_ZH()]);
    expect(owners()[DE_ZH()]).toBeDefined();
  });

  it('recognises real calendar days only', () => {
    expect(isCalendarDate('2026-02-28')).toBe(true);
    expect(isCalendarDate('2026-02-30')).toBe(false);
    expect(isCalendarDate('2026-13-01')).toBe(false);
    expect(isCalendarDate('yesterday')).toBe(false);
  });
});

describe('locale slug route claims: fail-safe', () => {
  const holder = () => job('co-aaa111', { datePosted: daysAgo(1) });
  const loser = () => job('co-bbb222', { datePosted: daysAgo(2) });

  it('skips the pass and changes nothing when the owners file is malformed', () => {
    fs.writeFileSync(ownersPath, '{ not json');
    const a = holder();
    const b = loser();
    const before = JSON.stringify([a, b]);

    const result = run([a, b]);

    expect(result).toMatchObject({ skipped: true });
    if (result.skipped) expect(result.reason).toContain('unusable');
    expect(JSON.stringify([a, b])).toBe(before);
    expect(fs.readFileSync(ownersPath, 'utf8')).toBe('{ not json');
  });

  it('skips the pass when updatedAt is missing or not an instant', () => {
    for (const body of [{ [DE_ZH()]: { owner: 'x', since: '2026-12-01' } }, { updatedAt: '2026-12-04', [DE_ZH()]: { owner: 'x', since: '2026-12-01' } }]) {
      fs.writeFileSync(ownersPath, JSON.stringify(body));
      const a = holder();
      const b = loser();
      const before = JSON.stringify([a, b]);
      const result = run([a, b]);
      expect(result).toMatchObject({ skipped: true });
      if (result.skipped) expect(result.reason).toContain('updatedAt');
      expect(JSON.stringify([a, b])).toBe(before);
    }
  });

  it('skips the pass when an entry has a wrong shape', () => {
    fs.writeFileSync(ownersPath, JSON.stringify({ updatedAt: UPDATED_AT, [DE_ZH()]: { owner: 5 } }));
    const a = holder();
    const b = loser();
    const before = JSON.stringify([a, b]);

    expect(run([a, b])).toMatchObject({ skipped: true });
    expect(JSON.stringify([a, b])).toBe(before);
  });

  it('skips the pass, without creating the file, when the owners file is missing', () => {
    const a = holder();
    const b = loser();
    const before = JSON.stringify([a, b]);

    const result = run([a, b]);

    expect(result).toMatchObject({ skipped: true });
    if (result.skipped) expect(result.reason).toContain('missing');
    expect(JSON.stringify([a, b])).toBe(before);
    expect(fs.existsSync(ownersPath)).toBe(false);
  });

  it('skips the pass when the canton tables cannot be read', () => {
    seedOwners();
    const a = holder();
    const b = loser();
    const before = JSON.stringify([a, b]);

    const result = runLocaleSlugRouteClaims({ jobs: [a, b], root: tmp, ownersPath, today: dayString() });

    expect(result).toMatchObject({ skipped: true });
    expect(JSON.stringify([a, b])).toBe(before);
  });
});

describe('locale slug route owners file format', () => {
  it('serializes updatedAt first, then sorted routes one per line, and round-trips', () => {
    const map = {
      'fr|ZH|b': { owner: 'x-2', since: '2026-12-01' },
      'de|BE|a': { owner: 'x-1', since: '2026-12-02', inactiveSince: '2026-12-03' },
    };
    const text = serializeRouteOwners(map, '2026-12-04T10:00:00.000Z');
    expect(text).toBe(
      '{\n  "updatedAt": "2026-12-04T10:00:00.000Z",\n  "de|BE|a": {"owner":"x-1","since":"2026-12-02","inactiveSince":"2026-12-03"},\n  "fr|ZH|b": {"owner":"x-2","since":"2026-12-01"}\n}\n',
    );
    expect(parseRouteOwners(text)).toEqual({ status: 'ok', owners: map, updatedAt: '2026-12-04T10:00:00.000Z' });
  });

  it('rejects keys outside en/de/fr and a non-object file', () => {
    const head = '"updatedAt":"2026-12-04T10:00:00.000Z"';
    expect(parseRouteOwners(`{${head},"it|ZH|a":{"owner":"x","since":"2026-12-01"}}`).status).toBe('invalid');
    expect(parseRouteOwners('[]').status).toBe('invalid');
  });

  it('merges two versions without flipping an owner already on main', () => {
    const merged = mergeRouteOwners(
      { 'de|ZH|a': { owner: 'upstream', since: '2026-12-02' }, 'de|ZH|only-up': { owner: 'u', since: '2026-12-01' } },
      { 'de|ZH|a': { owner: 'local', since: '2026-12-01' }, 'de|ZH|only-local': { owner: 'l', since: '2026-12-03' } },
    );
    expect(merged['de|ZH|a']).toEqual({ owner: 'upstream', since: '2026-12-01' });
    expect(Object.keys(merged).sort()).toEqual(['de|ZH|a', 'de|ZH|only-local', 'de|ZH|only-up']);
  });

  it('merges idle markers towards the later pruning: the later date wins', () => {
    const merged = mergeRouteOwners(
      { 'de|ZH|a': { owner: 'o', since: '2025-01-01', inactiveSince: '2026-01-01' } },
      { 'de|ZH|a': { owner: 'o', since: '2025-01-01', inactiveSince: '2026-02-01' } },
    );
    expect(merged['de|ZH|a'].inactiveSince).toBe('2026-02-01');
    const reversed = mergeRouteOwners(
      { 'de|ZH|a': { owner: 'o', since: '2025-01-01', inactiveSince: '2026-02-01' } },
      { 'de|ZH|a': { owner: 'o', since: '2025-01-01', inactiveSince: '2026-01-01' } },
    );
    expect(reversed['de|ZH|a'].inactiveSince).toBe('2026-02-01');
  });

  it('drops the idle marker when either side still has an active claimant', () => {
    const idle = { owner: 'o', since: '2025-01-01', inactiveSince: '2026-01-01' };
    const active = { owner: 'o', since: '2025-01-01' };
    expect(mergeRouteOwners({ 'de|ZH|a': idle }, { 'de|ZH|a': active })['de|ZH|a']).toEqual(active);
    expect(mergeRouteOwners({ 'de|ZH|a': active }, { 'de|ZH|a': idle })['de|ZH|a']).toEqual(active);
  });

  it('keeps the more recent updatedAt', () => {
    expect(mergeUpdatedAt('2026-12-04T10:00:00.000Z', '2026-12-05T10:00:00.000Z')).toBe('2026-12-05T10:00:00.000Z');
    expect(mergeUpdatedAt('2026-12-06T10:00:00.000Z', '2026-12-05T10:00:00.000Z')).toBe('2026-12-06T10:00:00.000Z');
  });
});

describe('locale slug route claims: suffix length', () => {
  it('never exceeds the shared maximum slug length, trimming the base before the suffix', () => {
    const long = `${'verkaeufer-food-beispiel-handel-'.repeat(8)}zuerich`;
    seedOwners();
    const a = job('co-aaa111', { datePosted: daysAgo(1) });
    const b = job('co-bbb222', { datePosted: daysAgo(2) });
    a.slugByLocale.de = long;
    b.slugByLocale.de = long;

    run([a, b]);

    expect(b.slugByLocale.de.length).toBeLessThanOrEqual(MAX_SLUG_LENGTH);
    expect(b.slugByLocale.de).not.toBe(long);
  });
});
