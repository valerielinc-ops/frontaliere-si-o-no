// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { prospectivePlatformFetch } from '../scripts/lib/prospective-platform-fetch.mjs';
import { enrichProspectiveJobsFromDetailPages } from '../scripts/lib/prospective-ch-job-parser-common.mjs';
import { fetchProspectiveTenantJobs } from '../scripts/update-prospective-tenant-jobs.mjs';

function clock() {
  let time = Date.now();
  return { now: () => time, wait: async (ms: number) => { time += ms; } };
}

it('shares cooldown across tenant domains and caps Retry-After', async () => {
  const time = clock();
  const calls: [string, number][] = [];
  const transport = prospectivePlatformFetch(async (url: string) => {
    calls.push([new URL(url).hostname, time.now()]);
    if (calls.length === 1) return new Response('', { status: 429, headers: { 'Retry-After': '90' } });
    if (calls.length === 3) return new Response('', { status: 429 });
    return new Response('ok');
  }, time);
  await Promise.all([transport('https://zg.prospective.ch/'), transport('https://jobs.unibe.ch/')]);
  expect(calls.map(([host]) => host)).toEqual(['zg.prospective.ch', 'jobs.unibe.ch', 'zg.prospective.ch', 'zg.prospective.ch']);
  expect(calls.slice(1).map(([, time], i) => time - calls[i][1])).toEqual([60_000, 2500, 5000]);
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

for (const denied of ['listing', 'detail']) {
  it(`handles a persistent 429 on the ${denied}`, async () => {
    const portal = 'https://sz.prospective.ch';
    const details = 'https://jobs.sz.ch';
    const paths = Array.from({ length: 5 }, (_, i) =>
      `/offene-stellen/test-${i}/12345678-1234-1234-1234-${String(i).padStart(12, '0')}`);
    const request = vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /');
      if (url.href === portal + '/') {
        if (denied === 'listing') return new Response('', { status: 429 });
        return new Response('<a href="/careercenter/1677/jobabo">Test</a>'
          + paths.map((path) => `<a href="${details}${path}">Offerta sintetica</a>`).join(''));
      }
      const index = paths.indexOf(url.pathname);
      if (url.origin !== details || index < 0) throw new Error(`Unexpected fixture URL: ${input}`);
      if (index === 0) return new Response('', { status: 429, headers: { 'Retry-After': '4' } });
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
    if (denied === 'listing') {
      await expect(result).rejects.toThrow('Prospective page unavailable (429)');
      expect(request.mock.calls.filter(([url]) => url === portal + '/')).toHaveLength(3);
      expect(request.mock.calls.some(([url]) => url.startsWith(details))).toBe(false);
    } else {
      const jobs = await result;
      expect(jobs).toHaveLength(4);
      expect(jobs.locationExclusions).toEqual({ count: 1, reasons: { 'location-unverifiable': 1 } });
      expect(request.mock.calls.filter(([url]) => url === details + paths[0])).toHaveLength(3);
    }
  });
}
