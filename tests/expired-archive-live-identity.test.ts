// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  archiveRemovedJobsToSlice,
  createSameIdentityArchiveIndex,
  findLiveIdentityTwins,
  localeRouteKeys,
} from '../scripts/lib/expired-jobs-archive.mjs';
import { dedupHeuristicKey } from '../scripts/lib/dedicated-crawler-common.mjs';
import { archiveRecordNamesPosting, hasSameJobSourcePosting, mcdoExactPostingIdentity } from '../scripts/lib/job-identity.mjs';

const KEY = 'acme-testwerke';

type Job = Record<string, any>;

function job(overrides: Job = {}): Job {
  return {
    id: 'acme-1001',
    slug: 'operatore-cnc-acme-testwerke-lugano',
    slugByLocale: {
      it: 'operatore-cnc-acme-testwerke-lugano',
      en: 'cnc-operator-acme-testwerke-lugano',
      de: 'cnc-bediener-acme-testwerke-lugano',
      fr: 'operateur-cnc-acme-testwerke-lugano',
    },
    title: 'Operatore CNC',
    titleByLocale: { it: 'Operatore CNC' },
    company: 'Acme Testwerke',
    companyKey: KEY,
    location: 'Lugano',
    canton: 'TI',
    url: 'https://careers.acme-testwerke.example/jobs/1001',
    ...overrides,
  };
}

function readArchive(dir: string): Job[] {
  const files = readdirSync(dir).filter((name) => name.startsWith(KEY) && name.endsWith('.json'));
  return files.flatMap((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')));
}

describe('archiveRemovedJobsToSlice: a posting that is still active does not expire', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'live-identity-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('does not absorb a different McDonald’s requisition from contaminated history', () => {
    const oldUrl = 'https://jobs.mcdonalds.ch/fr-ch/crew/job/P8-319396-7';
    const nextUrl = 'https://jobs.mcdonalds.ch/fr-ch/crew/job/P8-319396-6';
    const retiredSlug = 'crew-mcdonalds-switzerland-zurich-p8-319396-7';
    const replacementSlug = 'crew-mcdonalds-switzerland-zurich-p8-319396-6';
    const retired = job({
      url: oldUrl, id: 'mcdonalds-old', slug: retiredSlug, slugByLocale: { it: retiredSlug },
      title: 'Crew', company: 'McDonald’s Switzerland', companyKey: 'mcdonald-s-switzerland',
      canton: 'ZH', location: 'Zürich',
    });
    const active = job({
      ...retired, url: nextUrl, id: 'mcdonalds-next', slug: replacementSlug,
      slugByLocale: { it: replacementSlug },
    });
    const archive = {
      ...active, url: undefined, sourceIdentity: `url:${nextUrl.toLowerCase()}`,
      sourceIdentityHistory: [{ sourceIdentity: `url:${oldUrl.toLowerCase()}` }],
    };
    const retiredArchive = { ...retired, url: undefined, sourceIdentity: `url:${oldUrl.toLowerCase()}` };
    const archiveIndex = createSameIdentityArchiveIndex([archive]);
    expect(archiveIndex.absorb(retiredArchive)).toBeNull();
    expect(archiveRecordNamesPosting(archive, retired)).toBe(false);
    expect(hasSameJobSourcePosting(archive, retired)).toBe(false);
    expect(dedupHeuristicKey(retired)).not.toBe(dedupHeuristicKey(active));

    const legacyUrl = 'https://jobs.mcdonalds.ch/fr-ch/crew';
    const legacy = {
      url: legacyUrl, sourceIdentityHistory: [{ sourceIdentity: `url:${oldUrl}` }],
    };
    expect(hasSameJobSourcePosting(legacy, retired)).toBe(false);
    expect(hasSameJobSourcePosting({
      ...retired, sourceIdentityHistory: [{ sourceIdentity: `url:${legacyUrl}` }],
    }, legacy)).toBe(false);
    expect(archiveRecordNamesPosting(legacy, retired)).toBe(false);
    expect(archiveRecordNamesPosting(retired, legacy)).toBe(false);

    const conflict = { ...retired, sourceIdentity: `url:${nextUrl}` };
    expect(mcdoExactPostingIdentity(conflict)).toBeNull();
    expect(hasSameJobSourcePosting(conflict, retired)).toBe(false);
    expect(hasSameJobSourcePosting(retired, conflict)).toBe(false);
    expect(archiveRecordNamesPosting(conflict, active)).toBe(false);
    expect(archiveIndex.absorb(conflict)).toBeNull();

    const reissuedPath = { ...active, url: nextUrl.replace('/fr-ch/crew/', '/de-ch/mitarbeit/'), id: 'new-row-id' };
    expect(dedupHeuristicKey(reissuedPath)).toBe(dedupHeuristicKey(active));
    expect(archiveRecordNamesPosting(archive, reissuedPath)).toBe(true);
    const renamed = 'crew-mcdonalds-switzerland-zurich-reissued';
    const sameArchive = {
      ...reissuedPath, url: undefined, sourceIdentity: `url:${reissuedPath.url}`,
      slug: renamed, slugByLocale: { it: renamed },
    };
    expect(archiveIndex.absorb(sameArchive)?.record).toBe(archive);
    for (const routeKey of localeRouteKeys(sameArchive, { expired: true })) {
      expect(localeRouteKeys(archive, { expired: true }).has(routeKey)).toBe(true);
    }

    expect(archiveRemovedJobsToSlice([retired], KEY, { dir, liveJobs: [active], retainedLive: [] })).toBe(1);
    const [written] = readArchive(dir);
    for (const routeKey of localeRouteKeys(retired, { expired: true })) {
      expect(localeRouteKeys(written, { expired: true }).has(routeKey)).toBe(true);
    }
    expect(active.previousSlugs).toBeUndefined();
  });

  it('keeps the old slugs as previous slugs of the active record and archives nothing', () => {
    // The crawler re-titled the posting: new slugs, same source URL and id.
    const removed = job();
    const active = job({
      slug: 'operatore-macchine-cnc-acme-testwerke-lugano',
      slugByLocale: {
        it: 'operatore-macchine-cnc-acme-testwerke-lugano',
        en: 'cnc-machine-operator-acme-testwerke-lugano',
        de: 'cnc-maschinenbediener-acme-testwerke-lugano',
        fr: 'operateur-machines-cnc-acme-testwerke-lugano',
      },
    });
    const retainedLive: Job[] = [];

    const added = archiveRemovedJobsToSlice([removed], KEY, { dir, activeJobs: [active], retainedLive });

    expect(added).toBe(0);
    expect(readArchive(dir)).toEqual([]);
    expect(retainedLive).toEqual([{ removed, active }]);
    const served = localeRouteKeys(active);
    for (const routeKey of localeRouteKeys(removed)) expect(served.has(routeKey)).toBe(true);
    expect(active.previousSlugsByLocale.it).toContain('operatore-cnc-acme-testwerke-lugano');
    expect(active.previousSlugsByLocale.de).toContain('cnc-bediener-acme-testwerke-lugano');
    // The current routes of the active record are untouched.
    expect(active.slugByLocale.it).toBe('operatore-macchine-cnc-acme-testwerke-lugano');
  });

  it('is idempotent: a second pass over the same twin adds nothing', () => {
    const removed = job();
    const active = job({ slug: 'operatore-cnc-senior-acme-testwerke-lugano', slugByLocale: { it: 'operatore-cnc-senior-acme-testwerke-lugano' } });
    archiveRemovedJobsToSlice([removed], KEY, { dir, activeJobs: [active], retainedLive: [] });
    const snapshot = JSON.stringify(active);

    archiveRemovedJobsToSlice([removed], KEY, { dir, activeJobs: [active], retainedLive: [] });

    expect(JSON.stringify(active)).toBe(snapshot);
    expect(readArchive(dir)).toEqual([]);
  });

  it('accepts a twin through a route it already serves when the removed record carries no id', () => {
    const removed = job({ id: undefined });
    const active = job({
      slug: 'operatore-cnc-v2-acme-testwerke-lugano',
      slugByLocale: { it: 'operatore-cnc-v2-acme-testwerke-lugano' },
      previousSlugs: ['operatore-cnc-acme-testwerke-lugano'],
    });
    const retainedLive: Job[] = [];

    archiveRemovedJobsToSlice([removed], KEY, { dir, activeJobs: [active], retainedLive });

    expect(retainedLive).toHaveLength(1);
    expect(readArchive(dir)).toEqual([]);
  });

  it('archives as before when the caller does not opt in', () => {
    const removed = job();
    const active = job({ slug: 'operatore-cnc-v2-acme-testwerke-lugano', slugByLocale: { it: 'operatore-cnc-v2-acme-testwerke-lugano' } });

    const added = archiveRemovedJobsToSlice([removed], KEY, { dir, activeJobs: [active] });

    expect(added).toBe(1);
    expect(readArchive(dir).map((entry) => entry.slug)).toEqual([removed.slug]);
    expect(active.previousSlugsByLocale).toBeUndefined();
  });

  it('archives every removed job when there are no active jobs (verified zero)', () => {
    const first = job();
    const second = job({ id: 'acme-2002', slug: 'magazziniere-acme-testwerke-lugano', slugByLocale: { it: 'magazziniere-acme-testwerke-lugano' }, url: 'https://careers.acme-testwerke.example/jobs/2002' });
    const retainedLive: Job[] = [];

    const added = archiveRemovedJobsToSlice([first, second], KEY, { dir, activeJobs: [], retainedLive });

    expect(added).toBe(2);
    expect(retainedLive).toEqual([]);
    expect(readArchive(dir).map((entry) => entry.slug).sort()).toEqual([first.slug, second.slug].sort());
  });

  it('archives a posting that really left the source', () => {
    const removed = job();
    const other = job({
      id: 'acme-2002',
      slug: 'magazziniere-acme-testwerke-lugano',
      slugByLocale: { it: 'magazziniere-acme-testwerke-lugano' },
      url: 'https://careers.acme-testwerke.example/jobs/2002',
    });
    const retainedLive: Job[] = [];

    const added = archiveRemovedJobsToSlice([removed], KEY, { dir, activeJobs: [other], retainedLive });

    expect(added).toBe(1);
    expect(retainedLive).toEqual([]);
    expect(readArchive(dir).map((entry) => entry.slug)).toEqual([removed.slug]);
    expect(other.previousSlugsByLocale).toBeUndefined();
  });

  it('keeps archiving when one listing URL names several active postings', () => {
    const listing = 'https://careers.acme-testwerke.example/jobs/';
    const removed = job({ id: 'acme-1001', url: listing });
    const activeA = job({ id: 'acme-1001', url: listing, slug: 'a-acme-testwerke-lugano', slugByLocale: { it: 'a-acme-testwerke-lugano' } });
    const activeB = job({ id: 'acme-3003', url: listing, slug: 'b-acme-testwerke-lugano', slugByLocale: { it: 'b-acme-testwerke-lugano' } });
    const retainedLive: Job[] = [];

    const added = archiveRemovedJobsToSlice([removed], KEY, { dir, activeJobs: [activeA, activeB], retainedLive });

    expect(added).toBe(1);
    expect(retainedLive).toEqual([]);
    expect(activeA.previousSlugsByLocale).toBeUndefined();
    expect(activeB.previousSlugsByLocale).toBeUndefined();
  });

  it('keeps archiving a different posting of the same listing URL (different ids)', () => {
    const listing = 'https://careers.acme-testwerke.example/jobs/';
    const removed = job({ id: 'acme-1001', url: listing });
    const survivor = job({ id: 'acme-3003', url: listing, slug: 'b-acme-testwerke-lugano', slugByLocale: { it: 'b-acme-testwerke-lugano' } });

    const twins = findLiveIdentityTwins([removed], [survivor]);

    expect(twins.size).toBe(0);
  });

  it('does not rely on the shared URL alone: no id and no shared route is no proof', () => {
    const removed = job({ id: undefined });
    const active = job({ id: 'acme-1001', slug: 'operatore-cnc-v2-acme-testwerke-lugano', slugByLocale: { it: 'operatore-cnc-v2-acme-testwerke-lugano' } });

    expect(findLiveIdentityTwins([removed], [active]).size).toBe(0);
  });

  it('refuses weak proof on a listing identity whose postings carry different ids', () => {
    const listing = 'https://careers.acme-testwerke.example/jobs/';
    const gone = job({ id: undefined, url: listing, slug: 'gone-role-acme-testwerke-lugano', slugByLocale: { it: 'gone-role-acme-testwerke-lugano' } });
    const alsoGone = job({ id: 'acme-9009', url: listing, slug: 'other-role-acme-testwerke-lugano', slugByLocale: { it: 'other-role-acme-testwerke-lugano' } });
    const active = job({
      id: 'acme-3003',
      url: listing,
      slug: 'gone-role-acme-testwerke-lugano',
      slugByLocale: { it: 'gone-role-acme-testwerke-lugano' },
    });

    const twins = findLiveIdentityTwins([gone, alsoGone], [active]);

    expect(twins.has(gone)).toBe(false);
  });

  it('removed and active rows with distinct sourceIdentity values, the same URL and the same slug produce no twin', () => {
    const removed = job({ id: undefined, sourceIdentity: 'url:https://careers.acme-testwerke.example/jobs/1001' });
    const active = job({ id: undefined, sourceIdentity: 'url:https://careers.acme-testwerke.example/jobs/9999' });
    // Same URL and same slug on both rows, so only the declared identities differ.
    expect(removed.url).toBe(active.url);
    expect(removed.slug).toBe(active.slug);
    expect(removed.sourceIdentity).not.toBe(active.sourceIdentity);

    expect(findLiveIdentityTwins([removed], [active]).size).toBe(0);
  });

  it('accepts the pair when both declare the same source identity', () => {
    const declared = 'url:https://careers.acme-testwerke.example/jobs/1001';
    const removed = job({ id: undefined, sourceIdentity: declared });
    const active = job({ id: undefined, sourceIdentity: declared });

    expect(findLiveIdentityTwins([removed], [active]).get(removed)).toBe(active);
  });

  it('never pairs records of different companies that happen to share an id', () => {
    const removed = job({ id: 'shared-77', url: 'https://a.example/1' });
    const active = job({ id: 'shared-77', url: 'https://b.example/9', companyKey: 'other-company' });

    expect(findLiveIdentityTwins([removed], [active]).size).toBe(0);
  });

  it('falls back to archiving when the active record cannot carry the routes', () => {
    const removed = job();
    const flat = Array.from({ length: 80 }, (_, index) => `old-flat-route-${index}`);
    const bucket = Array.from({ length: 20 }, (_, index) => `old-it-route-${index}`);
    const active = job({
      slug: 'operatore-cnc-v2-acme-testwerke-lugano',
      slugByLocale: { it: 'operatore-cnc-v2-acme-testwerke-lugano' },
      previousSlugs: flat,
      previousSlugsByLocale: { it: bucket },
    });
    const before = JSON.stringify(active);
    const retainedLive: Job[] = [];

    const added = archiveRemovedJobsToSlice([removed], KEY, { dir, activeJobs: [active], retainedLive });

    expect(JSON.stringify(active)).toBe(before);
    expect(retainedLive).toEqual([]);
    expect(added).toBe(1);
  });
});
