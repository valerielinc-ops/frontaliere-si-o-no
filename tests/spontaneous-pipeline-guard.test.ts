import { describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => '') }));

import { verifyShrinkWithProvidedHousekeepingProof } from '../scripts/assemble-jobs-dataset.mjs';
import {
  buildSpontaneousHousekeepingProof,
  createSightingBuffer,
  divertSpontaneousJobs,
  pendingSpontaneousSightings,
  recordSpontaneousChannel,
  recordSpontaneousJob,
} from '../scripts/lib/spontaneous-channels.mjs';

const job = (id: string, title = `Capocantiere ${id}`, company = 'Esempio Costruzioni SA') => ({
  id, slug: id, title, company, companyKey: 'esempio', location: 'Lugano',
  url: `https://careers.esempio-costruzioni.ch/jobs/${id}`,
});

describe('divertSpontaneousJobs / recordSpontaneousJob (shared by mergeAndDeduplicate and the standard pipeline)', () => {
  it('splits spontaneous titles from ads, keeping the order of the ads', () => {
    const buffer = createSightingBuffer();
    const jobs = [job('a1'), job('s1', 'Candidatura spontanea'), job('a2')];
    const out = divertSpontaneousJobs(jobs, { sourceCrawler: 'esempio', buffer });
    expect(out.kept.map((j) => j.id)).toEqual(['a1', 'a2']);
    expect(out.diverted.map((d) => d.job.id)).toEqual(['s1']);
    expect(out.channels).toBe(1);
  });

  it('records the same sighting as the explicit recordSpontaneousChannel call', () => {
    const a = createSightingBuffer();
    const b = createSightingBuffer();
    const s = job('s1', 'Spontanbewerbung');
    recordSpontaneousJob(s, { sourceCrawler: 'esempio', seenInFeed: false, buffer: a });
    recordSpontaneousChannel({
      company: s.company, companyKey: s.companyKey, title: s.title, url: s.url, location: s.location,
      sourceCrawler: 'esempio', seenInFeed: false,
    }, { buffer: b });
    expect(pendingSpontaneousSightings({ buffer: a })).toEqual(pendingSpontaneousSightings({ buffer: b }));
  });

  it('keeps one channel per employer and marks seenInFeed only when the feed carried the entry', () => {
    const buffer = createSightingBuffer();
    const jobs = [job('s1', 'Candidatura spontanea'), job('s2', 'Candidatura spontanea Ufficio')];
    const out = divertSpontaneousJobs(jobs, { sourceCrawler: 'esempio', isSeenInFeed: (j) => j.id === 's2', buffer });
    expect(out.diverted).toHaveLength(2);
    expect(out.channels).toBe(1);
    // the feed proof of one entry is added to the employer's record
    expect(pendingSpontaneousSightings({ buffer })[0].seenInFeed).toBe(true);
  });

  it('an entry that cannot be registered (link not allowed) leaves the ads but gets no proof', () => {
    const buffer = createSightingBuffer();
    const s = { ...job('s1', 'Candidatura spontanea'), url: 'http://careers.esempio-costruzioni.ch/jobs/s1' };
    const out = divertSpontaneousJobs([s], { sourceCrawler: 'esempio', buffer });
    expect(out.kept).toEqual([]);
    expect(out.diverted[0].recorded).toBe(false);
    expect(buildSpontaneousHousekeepingProof([s], out.diverted)).toEqual([]);
  });
});

describe('buildSpontaneousHousekeepingProof + shrink guard', () => {
  // stored: 6 ads + 3 spontaneous; the new slice keeps 2 ads
  const stored = [
    ...Array.from({ length: 6 }, (_, i) => job(`a${i}`)),
    ...Array.from({ length: 3 }, (_, i) => job(`s${i}`, `Candidatura spontanea ${i}`)),
  ];
  const next = [stored[0], stored[1]];
  const diverted = stored.slice(6).map((j) => ({ job: j, recorded: true }));

  it('names only the removed spontaneous rows that were registered', () => {
    const removed = stored.slice(2);
    const proof = buildSpontaneousHousekeepingProof(removed, diverted);
    expect(proof.map((p) => p.job.id)).toEqual(['s0', 's1', 's2']);
    expect(proof.every((p) => p.definitive === true && p.reason === 'spontaneous-application-channel')).toBe(true);
  });

  it('a real drop in the same round still trips the guard (source check on the ads only)', async () => {
    const proof = buildSpontaneousHousekeepingProof(stored.slice(2), diverted);
    const checked: string[] = [];
    const verdict = await verifyShrinkWithProvidedHousekeepingProof(stored, next, proof, {
      validate: async (jobs: Array<{ id: string; url: string }>) => {
        checked.push(...jobs.map((j) => j.id));
        // the dropped ads are still live at the source: a degraded scrape
        return jobs.map((j) => ({ id: j.id, valid: true, reason: 'ok' }));
      },
      expectedNewCount: next.length,
    });
    expect(checked).toEqual(['a2', 'a3', 'a4', 'a5']);
    expect(verdict.corroborated).toBe(false);
  });

  it('the spontaneous rows alone never need a source check', async () => {
    const onlySpontaneousNext = stored.slice(0, 6);
    const proof = buildSpontaneousHousekeepingProof(stored.slice(6), diverted);
    const verdict = await verifyShrinkWithProvidedHousekeepingProof(stored, onlySpontaneousNext, proof, {
      validate: async () => { throw new Error('must not probe the spontaneous rows'); },
    });
    expect(verdict.corroborated).toBe(true);
    expect(verdict.dead).toBe(3);
  });

  it('a real drop that is dead at the source is accepted next to the spontaneous proof', async () => {
    const proof = buildSpontaneousHousekeepingProof(stored.slice(2), diverted);
    const verdict = await verifyShrinkWithProvidedHousekeepingProof(stored, next, proof, {
      validate: async (jobs: Array<{ id: string }>) => jobs.map((j) => ({ id: j.id, valid: false, definitive: true, reason: 'http-404' })),
      expectedNewCount: next.length,
    });
    expect(verdict.corroborated).toBe(true);
    expect(verdict.dead).toBe(7);
  });
});
