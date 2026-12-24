import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchAllKlinikSonnenhaldeJobs } from '../scripts/lib/klinik-sonnenhalde-job-parser.mjs';
import { restoreDeferredDetailBodies } from '../scripts/lib/deferred-detail-body.mjs';

// Umantis factory: a vacancy page that cannot be read this time (429, 5xx,
// dropped connection) says nothing about the vacancy. The listing teaser of 50
// words or more used to replace the full text stored from an earlier read, and
// the merge then dropped its translations. Same rule as the Prospective parser
// (tests/prospective-detail-temporary-failure.test.ts). Real Klinik Sonnenhalde
// pages; only the teaser of vacancy 406 is made longer than the 50-word floor.
const fixture = (name: string) => readFileSync(resolve(__dirname, 'fixtures', 'umantis-sonnenhalde', name), 'utf8');
const LONG_TEASER_END = 'beitragen können. Sie arbeiten eng mit dem ärztlichen und therapeutischen Dienst zusammen, '
  + 'planen die Pflege gemeinsam mit den Betroffenen und bringen Ihre Ideen in ein Team ein, das Neues gern ausprobiert.';
const LISTING = fixture('listing-3030.html').replace('beitragen können.', LONG_TEASER_END);
const DETAIL_406 = fixture('detail-406.html');

function stubTenant(detail: () => Response | Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).includes('/Jobs/All')) return new Response(LISTING, { status: 200 });
    if (String(url).includes('/Vacancies/406/Description/')) return detail();
    return new Response('not found', { status: 404 });
  }));
}

const vacancy = (jobs: any[]) => jobs.find((job) => job.url.includes('/Vacancies/406/'));
const read = async (detail: () => Response | Promise<Response>) => {
  stubTenant(detail);
  return fetchAllKlinikSonnenhaldeJobs();
};
const good = () => new Response(DETAIL_406, { status: 200 });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Umantis factory — a temporarily unreadable page keeps the stored text', () => {
  it.each([
    ['429', () => new Response('slow down', { status: 429 })],
    ['503', () => new Response('unavailable', { status: 503 })],
    ['a dropped connection', () => Promise.reject(new TypeError('fetch failed'))],
  ])('%s', async (_name, failure) => {
    const stored = await read(good);
    const full = vacancy(stored).description;
    const fresh = await read(failure);
    expect(vacancy(fresh).description).toContain('das Neues gern ausprobiert');
    expect(vacancy(fresh).description.length).toBeLessThan(full.length);

    expect(restoreDeferredDetailBodies(fresh, stored)).toBe(1);
    expect(vacancy(fresh).description).toBe(full);
    expect(vacancy(fresh).descriptionByLocale.de).toBe(full);
  });

  it('a page that is gone (404) is not a temporary failure', async () => {
    const stored = await read(good);
    const fresh = await read(() => new Response('not found', { status: 404 }));
    const teaser = vacancy(fresh).description;
    expect(restoreDeferredDetailBodies(fresh, stored)).toBe(0);
    expect(vacancy(fresh).description).toBe(teaser);
  });
});
