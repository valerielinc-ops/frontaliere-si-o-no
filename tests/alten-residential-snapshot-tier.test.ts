import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ALTEN_ACCESS_TIERS,
  RESIDENTIAL_SNAPSHOT_TIER,
  buildAltenFromResidentialSnapshot,
  discoverListings,
  isTransientAltenBrowserError,
  selectAltenAccessTiers,
} from '../scripts/update-alten-jobs.mjs';
import { ResidentialSnapshotError, readResidentialSnapshot } from '../scripts/lib/residential-snapshot.mjs';
import { writeSnapshotFiles } from '../scripts/residential/alten-snapshot.mjs';
import { fixturePages } from './helpers-alten-residential-fixtures';

const NOW = Date.parse('2026-12-16T09:30:00Z');
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alten-tier-test-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('alten residential-snapshot tier', () => {
  it('is the first default tier, followed by the two browser tiers', () => {
    expect(ALTEN_ACCESS_TIERS).toEqual(['residential-snapshot', 'browser-primary', 'chromium-plain']);
    expect(selectAltenAccessTiers('')).toEqual([...ALTEN_ACCESS_TIERS]);
    expect(selectAltenAccessTiers('chromium-plain,residential-snapshot')).toEqual(['chromium-plain', 'residential-snapshot']);
  });

  it('builds the listing and the jobs from a valid copy, Swiss rows only', async () => {
    writeSnapshotFiles({ stageDir: dir, fetchedAt: '2026-12-16T06:30:00Z', pages: fixturePages() });
    const snapshot = await readResidentialSnapshot({ member: 'alten', dir, now: NOW });
    const listings = buildAltenFromResidentialSnapshot(snapshot);
    expect(listings.altenSourceAccess).toBe('residential-snapshot');
    expect(listings.altenSourceRows).toHaveLength(3);
    expect(listings).toHaveLength(2);
    expect(listings.altenSourceReadComplete).toBe(true);
    const jobs = listings.altenResidentialJobs;
    expect(jobs.map((job: { title: string }) => job.title)).toEqual(['Cloud Engineer Fixture', 'Platform Engineer Fixture']);
    expect(jobs.map((job: { canton: string }) => job.canton)).toEqual(['TI', 'GE']);
    expect(jobs[0].url).toBe('https://www.alten.ch/jobs/901-fixture-901/');
    expect(jobs[0].companyKey).toBe('alten-switzerland');
  });

  it('fails the whole tier when a Swiss detail page is missing from the copy', async () => {
    writeSnapshotFiles({ stageDir: dir, fetchedAt: '2026-12-16T06:30:00Z', pages: fixturePages().slice(0, 2) });
    const snapshot = await readResidentialSnapshot({ member: 'alten', dir, now: NOW });
    expect(() => buildAltenFromResidentialSnapshot(snapshot)).toThrow(ResidentialSnapshotError);
  });

  it('classifies a snapshot error as transient so the egress fallback still applies', () => {
    expect(isTransientAltenBrowserError(new ResidentialSnapshotError('snapshot_stale', 'old'))).toBe(true);
  });

  it('falls through to the browser tiers when the copy is stale', async () => {
    writeSnapshotFiles({ stageDir: dir, fetchedAt: '2026-12-10T06:30:00Z', pages: fixturePages() });
    const seen: string[] = [];
    const browserListings = Object.assign([], { altenAccessTier: 'browser-primary' });
    const listings = await discoverListings({
      tiers: ['residential-snapshot', 'browser-primary', 'chromium-plain'],
      readTier: async (tier: string) => {
        seen.push(tier);
        if (tier === RESIDENTIAL_SNAPSHOT_TIER) {
          const snapshot = await readResidentialSnapshot({ member: 'alten', dir, now: NOW });
          return buildAltenFromResidentialSnapshot(snapshot);
        }
        return browserListings;
      },
    });
    expect(seen).toEqual(['residential-snapshot', 'browser-primary']);
    expect(listings).toBe(browserListings);
  });

  it('stops at the snapshot tier when the copy is valid', async () => {
    writeSnapshotFiles({ stageDir: dir, fetchedAt: '2026-12-16T06:30:00Z', pages: fixturePages() });
    const seen: string[] = [];
    const listings = await discoverListings({
      tiers: ['residential-snapshot', 'browser-primary'],
      readTier: async (tier: string) => {
        seen.push(tier);
        const snapshot = await readResidentialSnapshot({ member: 'alten', dir, now: NOW });
        return buildAltenFromResidentialSnapshot(snapshot);
      },
    });
    expect(seen).toEqual(['residential-snapshot']);
    expect(listings.altenResidentialJobs).toHaveLength(2);
  });
});
