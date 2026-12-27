// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import * as platform from '../scripts/lib/prospective-platform-fetch.mjs';
import { enrichCoopSourceBackedJobs } from '../scripts/lib/coop-job-parser.mjs';
import { enrichProspectiveJobsFromDetailPages } from '../scripts/lib/prospective-ch-job-parser-common.mjs';
import { fetchProspectiveTenantJobs } from '../scripts/update-prospective-tenant-jobs.mjs';

const { prospectivePlatformFetch } = platform;

function clock() {
  let time = Date.now();
  return { now: () => time, wait: async (ms: number) => { time += ms; } };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('shares cooldown and logs one line per positive wait across tenant domains', async () => {
  vi.stubEnv('CRAWLER_MEMBER', '');
  vi.stubEnv('CRAWLER_GROUP', '');
  vi.stubEnv('CRAWLER_LAUNCH_SLUG', 'prospective-fixture');
  vi.stubEnv('GROUP_OVERRIDE', '19');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const time = clock();
  const calls: [string, number][] = [];
  const transport = prospectivePlatformFetch(async (url: string | Request) => {
    calls.push([new URL(typeof url === 'string' ? url : url.url).hostname, time.now()]);
    if (calls.length === 1) return new Response('', { status: 429, headers: { 'Retry-After': '90' } });
    if (calls.length === 3) return new Response('', { status: 429 });
    return new Response('ok');
  }, time);
  await Promise.all([
    transport('https://zg.prospective.ch/private-path?fixture=hidden'),
    transport(new Request('https://jobs.unibe.ch/private-path')),
  ]);
  expect(calls.map(([host]) => host)).toEqual(['zg.prospective.ch', 'jobs.unibe.ch', 'zg.prospective.ch', 'zg.prospective.ch']);
  expect(calls.slice(1).map(([, time], i) => time - calls[i][1])).toEqual([60_000, 2500, 5000]);
  const at = (call: number) => new Date(calls[call][1]).toISOString();
  expect(log.mock.calls).toEqual([
    [`PROSPECTIVE_THROTTLE wait_ms=60000 reason=retry-after host=jobs.unibe.ch member=prospective-fixture group=19 at=${at(0)}`],
    [`PROSPECTIVE_THROTTLE wait_ms=2500 reason=gap host=zg.prospective.ch member=prospective-fixture group=19 at=${at(1)}`],
    [`PROSPECTIVE_THROTTLE wait_ms=5000 reason=backoff host=zg.prospective.ch member=prospective-fixture group=19 at=${at(2)}`],
  ]);
  log.mockClear();
  await time.wait(2500);
  await transport('https://zg.prospective.ch/');
  expect(log).not.toHaveBeenCalled();
});

it('stops shared detail enrichment after three 429s and keeps listing text', async () => {
  const source = vi.fn(async () => new Response('', { status: 429 }));
  const job = { url: 'https://jobs.unibe.ch/test', title: 'Titolo sintetico', description: 'Testo elenco' };
  const result = await enrichProspectiveJobsFromDetailPages([job], {
    transport: prospectivePlatformFetch(source, clock()), delayMs: 0,
  });
  expect(source).toHaveBeenCalledTimes(3);
  expect(result.fallback).toEqual({ 'http-429': 1 });
  expect(job.description).toBe('Testo elenco');
});

it('applies the shared 429 budget to each Coop retailer detail redirect hop', async () => {
  const time = clock();
  const claimedUrl = 'https://jobs.coopjobs.ch/fixture-jumbo';
  const redirectedUrl = 'https://jobs.coopjobs.ch/fixture-detail';
  const requests: { url: string; time: number }[] = [];
  const request = vi.fn(async (input: string) => {
    requests.push({ url: input, time: time.now() });
    if (input === claimedUrl) {
      return new Response(null, { status: 302, headers: { Location: redirectedUrl } });
    }
    return new Response(null, { status: 429, headers: { 'Retry-After': '8' } });
  });
  const scheduler = vi.spyOn(platform, 'prospectivePlatformFetch')
    .mockImplementation((fetchImpl, options) => prospectivePlatformFetch(fetchImpl, { ...options, ...time }));
  const listing = { url: claimedUrl, description: 'Original listing' };
  await expect(enrichCoopSourceBackedJobs([listing], { fetchImpl: request, allowedHosts: ['jobs.coopjobs.ch'] }))
    .rejects.toMatchObject({ status: 429, retryExhausted: true });
  expect(scheduler).toHaveBeenCalledOnce();
  expect(requests.map(({ url }) => url)).toEqual([claimedUrl, redirectedUrl, redirectedUrl, redirectedUrl]);
  expect(requests.slice(1).map((request, index) => request.time - requests[index].time))
    .toEqual([2500, 8000, 8000]);
  expect(listing.description).toBe('Original listing');
});

for (const scenario of ['listing 429', 'detail 429', 'listing 503 then 200']) {
  it(`handles ${scenario}`, async () => {
    const portal = 'https://sz.prospective.ch';
    const details = 'https://jobs.sz.ch';
    const paths = Array.from({ length: 5 }, (_, i) =>
      `/offene-stellen/test-${i}/12345678-1234-1234-1234-${String(i).padStart(12, '0')}`);
    let listingAttempts = 0;
    const request = vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /');
      if (url.href === portal + '/') {
        listingAttempts++;
        if (scenario === 'listing 429') return new Response('', { status: 429 });
        if (scenario === 'listing 503 then 200' && listingAttempts === 1) return new Response('', { status: 503 });
        return new Response('<a href="/careercenter/1677/jobabo">Test</a>'
          + paths.map((path) => `<a href="${details}${path}">Offerta sintetica</a>`).join(''));
      }
      const index = paths.indexOf(url.pathname);
      if (url.origin !== details || index < 0) throw new Error(`Unexpected fixture URL: ${input}`);
      if (index === 0 && scenario === 'detail 429') return new Response('', { status: 429, headers: { 'Retry-After': '4' } });
      const title = 'Offerta sintetica';
      const description = 'Descrizione sintetica della posizione con attività, requisiti e condizioni.';
      const posting = {
        '@context': 'https://schema.org', '@type': 'JobPosting', title, description, url: url.href,
        jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressCountry: 'CH', addressLocality: 'Schwyz', addressRegion: 'SZ' } },
      };
      return new Response(`<main><h1>${title}</h1><p>${description}</p></main><script type="application/ld+json">${JSON.stringify(posting)}</script>`);
    });
    const result = fetchProspectiveTenantJobs('prospective-kanton-schwyz', {
      transport: prospectivePlatformFetch(request, clock()),
    });
    if (scenario === 'listing 429') {
      await expect(result).rejects.toThrow('Prospective page unavailable (429)');
      expect(request.mock.calls.filter(([url]) => url === portal + '/')).toHaveLength(3);
      expect(request.mock.calls.some(([url]) => url.startsWith(details))).toBe(false);
    } else if (scenario === 'detail 429') {
      const jobs = await result;
      expect(jobs).toHaveLength(4);
      expect(jobs.locationExclusions).toEqual({ count: 1, reasons: { 'location-unverifiable': 1 } });
      expect(request.mock.calls.filter(([url]) => url === details + paths[0])).toHaveLength(3);
    } else {
      expect(await result).toHaveLength(5);
      expect(listingAttempts).toBe(2);
    }
  });
}
