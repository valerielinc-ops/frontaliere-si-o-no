import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fetchAllSpitalZofingenJobs } from '../scripts/lib/spital-zofingen-job-parser.mjs';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';

afterEach(() => vi.unstubAllGlobals());

const emptyBoard = (chip = 'Alle 0', message = 'Zurzeit haben wir keine offenen Stellen.') => `
  <div class="chips">
    <a title="reset" class="reset btn-chip active">${chip}</a>
  </div>
  <p>${message}</p>
`;

const existingJob = {
  companyKey: 'spital-zofingen',
  url: 'https://jobs.spitalzofingen.ch/offene-stellen/pflege/old-job',
};

describe('Spital Zofingen proven empty board', () => {
  it('stamps an explicit official zero and proves the stored listing is absent', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(emptyBoard())));

    const jobs = await fetchAllSpitalZofingenJobs({ existingJobs: [existingJob] });

    expect(jobs).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(true);
    expect(jobs.authoritativeEmptyEvidence).toContain('Alle 0');
    expect(jobs.retiredSourceProof).toMatchObject([
      { job: existingJob, reason: 'spital-zofingen-official-complete-listing-omission', definitive: true },
    ]);
  });

  it.each([
    ['missing official empty message', emptyBoard('Alle 0', 'Karriere bei Spital Zofingen')],
    ['contenitore vuoto senza il messaggio', emptyBoard('Alle 0', '') + '<div class="jobsList"></div>'],
    ['missing parsed zero count', emptyBoard('Alle Stellen', 'Zurzeit haben wir keine offenen Stellen.')],
  ])('keeps an unconfirmed empty response fail-closed (%s)', async (_label, html) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(html)));

    const jobs = await fetchAllSpitalZofingenJobs({ existingJobs: [existingJob] });

    expect(jobs).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(false);
    expect(jobs.retiredSourceProof).toBeUndefined();
  });

  it('opts the standard runner into parser-stamped authoritative empty snapshots', () => {
    const runner = readFileSync(new URL('../scripts/update-spital-zofingen-jobs.mjs', import.meta.url), 'utf8');
    expect(runner).toMatch(/allowAuthoritativeEmptySnapshot:\s*true/u);
  });
});
