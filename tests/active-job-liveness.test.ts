import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import {
  activeJobLivenessExclusionReason,
  selectLiveListingInventory,
  selectLiveListingInventoryInSourceOrder,
} from '../scripts/lib/active-job-liveness.mjs';
import { crawlerJobActivity } from '../scripts/lib/crawler-job-activity.mjs';
import {
  activeJobDetailInventoryExclusionReason,
  selectActiveJobDetailInventoryWithRouteOwners,
  selectNormalizedActiveJobDetailRows,
} from '../build-plugins/shared/activeJobDetailInventory.mjs';
import { activeJobPathOwnerKey } from '../build-plugins/shared/activeJobPageSelection';

const RETIRED_SOURCE_URL =
  'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571';
const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

describe('shared active listing inventory', () => {
  it('keeps the public crawler activity API identical for expired, grace, and unknown metadata', () => {
    expect(crawlerJobActivity({ expiredAt: 'expired-by-archive' })).toBe('expired');
    expect(crawlerJobActivity({ crawlerMissStreak: 2 })).toBe('grace');
    expect(crawlerJobActivity({ expiredAt: { timestamp: 'unrecognized' }, crawlerMissStreak: 'unknown' })).toBe('active');
    expect(activeJobLivenessExclusionReason({ expiredAt: { timestamp: 'unrecognized' } })).toBeNull();
  });

  it('filters retired and expired rows before stable-ID deduplication while retaining crawler grace', () => {
    const expiredDuplicate = {
      id: 'stable-live-id',
      title: 'Infermiere',
      company: 'EOC',
      expiredAt: 'expired-by-archive',
    };
    const activeSurvivor = {
      id: 'stable-live-id',
      title: 'Infermiere',
      company: 'EOC',
      crawlerMissStreak: 2,
      datePosted: daysAgo(1),
    };
    const retired = {
      id: 'retired-id',
      title: 'Paramedico',
      company: 'Air Zermatt',
      sourceUrl: RETIRED_SOURCE_URL,
    };
    const duplicateSurvivor = { ...activeSurvivor, slug: 'older-route', datePosted: daysAgo(10) };
    const otherLive = { id: 'other-live-id', title: 'Tecnico', company: 'Altra SA' };

    expect(activeJobLivenessExclusionReason(expiredDuplicate)).toBe('expired');
    expect(activeJobLivenessExclusionReason(retired)).toBe('retired');
    expect(activeJobLivenessExclusionReason(activeSurvivor)).toBeNull();
    expect(selectLiveListingInventory([
      expiredDuplicate,
      retired,
      duplicateSurvivor,
      activeSurvivor,
      otherLive,
    ])).toEqual([activeSurvivor, otherLive]);
  });

  it('excludes legacy boolean-expired rows from the shared selector', () => {
    const legacyExpired = { id: 'job-1', expired: true };

    expect(activeJobLivenessExclusionReason(legacyExpired)).toBe('expired');
    expect(selectLiveListingInventory([legacyExpired])).toEqual([]);
  });

  it('excludes legacy boolean-expired rows before stable-ID and route ownership selection', () => {
    const expiredNewer = {
      id: 'legacy-expired-shared-id',
      slug: 'legacy-expired-shared-route',
      title: 'Expired listing',
      company: 'Datore attivo',
      canton: 'ZH',
      datePosted: daysAgo(0),
      expired: true,
    };
    const liveSurvivor = {
      id: 'legacy-expired-shared-id',
      slug: 'legacy-expired-shared-route',
      title: 'Live listing',
      company: 'Datore attivo',
      canton: 'ZH',
      datePosted: daysAgo(2),
    };
    const inventory = selectActiveJobDetailInventoryWithRouteOwners(
      [expiredNewer, liveSurvivor],
      () => 'ZH',
    );

    expect(activeJobDetailInventoryExclusionReason(expiredNewer)).toBe('expired');
    expect(inventory.jobs.map((job) => job.title)).toEqual(['Live listing']);
    expect(inventory.routeOwners.get(
      activeJobPathOwnerKey('ZH', 'de', 'legacy-expired-shared-route'),
    )?.title).toBe('Live listing');
  });

  it('retains identity-ambiguous records until a downstream route owner can resolve them', () => {
    const first = { title: 'Same role', company: 'Same company' };
    const second = { ...first, description: 'Different source copy with no stable URL or locality.' };

    expect(selectLiveListingInventory([first, second])).toEqual([first, second]);
    expect(selectLiveListingInventoryInSourceOrder([first, second])).toEqual([first, second]);
  });

  it('selects normalized active detail rows before deduplication and reserves admin routes', () => {
    const older = { id: 'shared-id', slug: 'older-route', title: 'Role', company: 'Employer', datePosted: daysAgo(10) };
    const newer = { ...older, slug: 'newer-route', datePosted: daysAgo(1) };
    const result = selectNormalizedActiveJobDetailRows([
      { ...newer, slug: 'expired-route', expired: true, datePosted: daysAgo(0) }, older, newer,
      { id: 'fixture-row', slug: 'fixture-role', title: 'Role', company: 'Employer' },
      { id: 'foreign', slug: 'foreign-role', title: 'Role', company: 'Employer', location: 'London' },
      { id: 'reserved', slug: 'public-administration-jobs', title: 'Role', company: 'Employer' },
      { id: 'localized-reserved', slug: 'ordinary-role', slugByLocale: { fr: 'emploi-administration' }, title: 'Role', company: 'Employer' },
      { id: 'normalized', title: 'Software Engineer', company: 'Example SA' },
    ]);

    expect(result.fixtureCount).toBe(1);
    expect(result.jobs.map((job: { id: string }) => job.id).sort()).toEqual(['normalized', 'shared-id']);
    expect(result.jobs.find((job: { id: string }) => job.id === 'shared-id').slug).toBe('newer-route');
    expect(result.jobs.find((job: { id: string }) => job.id === 'normalized').slug).toBe('software-engineer-example-sa-ticino');
  });

  it('routes both downstream opportunity aggregators through the shared inventory selector', () => {
    const locationGapMiner = fs.readFileSync(
      new URL('../scripts/mine-search-location-gaps.mjs', import.meta.url),
      'utf8',
    );
    const keywordOpportunityMiner = fs.readFileSync(
      new URL('../scripts/profession-keyword-opportunities.mjs', import.meta.url),
      'utf8',
    );
    const sectorCoverageMonitor = fs.readFileSync(
      new URL('../scripts/monitor-sector-coverage.mjs', import.meta.url),
      'utf8',
    );
    const sectorPagePlugin = fs.readFileSync(
      new URL('../build-plugins/jobSectorPagesPlugin.ts', import.meta.url),
      'utf8',
    );
    const relatedSearchPlugin = fs.readFileSync(
      new URL('../build-plugins/relatedSearchClustersPlugin.ts', import.meta.url),
      'utf8',
    );
    const jobsSeoPlugin = fs.readFileSync(
      new URL('../build-plugins/jobsSeoPagesPlugin.ts', import.meta.url),
      'utf8',
    );
    const weeklyEmployersPlugin = fs.readFileSync(
      new URL('../build-plugins/weeklyEmployersPlugin.ts', import.meta.url),
      'utf8',
    );

    expect(locationGapMiner).toMatch(/selectLiveListingInventory\(loadJobs\(\)\)\s*\.filter\(\(job\) => resolveJobCanton\(job\) === 'TI'\)/);
    expect(keywordOpportunityMiner).toContain('selectLiveListingInventory(loadJobs())');
    expect(sectorCoverageMonitor).toMatch(/selectLiveListingInventory\(jobs\)\s*\.filter\(\(job\) => resolveJobCanton\(job\) === 'TI'\)/);
    expect(sectorPagePlugin).toMatch(/selectActiveJobDetailInventoryWithRouteOwners\([\s\S]*?isActiveJobDetailLocaleRouteOwner\([\s\S]*?inventory\.routeOwners/);
    expect(weeklyEmployersPlugin).toMatch(/selectActiveJobDetailInventoryWithRouteOwners\([\s\S]*?partitionWeeklyEmployerJobs\(weeklyJobs, activeInventory\.routeOwners\)/);
    expect(relatedSearchPlugin).toMatch(/return selectLiveListingInventory\(Array\.isArray\(raw\) \? raw as RawJob\[\] : \[\]\)/);
    expect(jobsSeoPlugin).toMatch(/selectNormalizedActiveJobDetailRows\(iterateJsonArrayFile\(jobsPath\)\)/);
  });
});
