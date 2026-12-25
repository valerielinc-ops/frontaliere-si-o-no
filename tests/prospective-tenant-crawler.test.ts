// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { prospectivePlatformFetch } from '../scripts/lib/prospective-platform-fetch.mjs';
import { fetchProspectiveTenantJobs } from '../scripts/update-prospective-tenant-jobs.mjs';

it('resolves an official locality and excludes ambiguous or missing workplaces', async () => {
  const listing = 'https://sz.prospective.ch';
  const details = 'https://jobs.sz.ch';
  const localities = ['Ibach', ...Array(11).fill('Freienbach'), 'Colombier', null, 'Ibach'];
  const paths = localities.map((_, i) =>
    `/offene-stellen/offerta-${i}/12345678-1234-1234-1234-${String(i).padStart(12, '0')}`);
  const request = vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.pathname === '/robots.txt' && [listing, details].includes(url.origin)) {
      return new Response('User-agent: *\nAllow: /');
    }
    if (url.href === `${listing}/`) {
      const links = paths.map((path, i) => `<a href="${details}${path}">Offerta sintetica ${i}</a>`);
      return new Response(`<a href="/public/v1/careercenter/1677/jobabo">Abbonamento</a>${links.join('')}${links[0]}`);
    }
    const index = paths.indexOf(url.pathname);
    if (url.origin !== details || index < 0) throw new Error(`Unexpected fixture URL: ${input}`);
    const title = `Offerta sintetica ${index}`;
    const description = 'Una descrizione sintetica del lavoro con dettagli sulle responsabilità, i requisiti e le condizioni del posto.';
    const posting = {
      '@context': 'https://schema.org',
      '@type': 'JobPosting',
      url: url.href,
      title,
      description,
      ...(localities[index] === null ? {} : {
        jobLocation: {
          '@type': 'Place',
          address: { '@type': 'PostalAddress', addressLocality: localities[index], addressRegion: index === localities.length - 1 ? 'ZH' : 'Region Zentralschweiz', addressCountry: 'Schweiz' },
        },
      }),
    };
    return new Response(`<main><h1>${title}</h1><p>${description}</p></main><script type="application/ld+json">${JSON.stringify(posting)}</script>`);
  });
  let now = Date.now();
  const jobs = await fetchProspectiveTenantJobs('prospective-kanton-schwyz', { transport: prospectivePlatformFetch(request, { now: () => now, wait: async (ms) => { now += ms; } }) });
  expect(jobs).toHaveLength(12);
  expect(jobs.locationExclusions).toEqual({ count: 3, reasons: { 'location-unverifiable': 2, 'location-missing': 1 } });
  expect(jobs.map((job: { addressLocality: string }) => job.addressLocality)).toEqual(['Ibach', ...Array(11).fill('Freienbach')]);
  expect(jobs[0].canton).toBe('SZ');
  for (const path of paths) {
    expect(request.mock.calls.filter(([url]) => url === details + path)).toHaveLength(1);
  }
}, 35_000);

// #23363: the canton of Zug writes the Rotkreuz campus as "Risch-Rotkreuz";
// three of ten vacancies were excluded and the crawler failed.
it('reads the municipality-village spelling of the Zug source', async () => {
  const listing = 'https://zg.prospective.ch';
  // the second compound joins villages of two cantons: it stays unverifiable
  const localities = ['Risch-Rotkreuz', ...Array(4).fill('Zug'), 'Baar-Inwil'];
  const paths = localities.map((_, i) => `/jobs/offene-stellen/offerta-${i}/12345678-1234-1234-1234-${String(i).padStart(12, '0')}`);
  const request = vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /');
    if (url.href === `${listing}/`) {
      const links = paths.map((path, i) => `<a href="${listing}${path}">Offerta sintetica ${i}</a>`);
      return new Response(`<a href="/public/v1/careercenter/1002390/jobabo">Abbonamento</a>${links.join('')}`);
    }
    const index = paths.indexOf(url.pathname);
    const description = 'Una descrizione sintetica del lavoro con dettagli sulle responsabilità, i requisiti e le condizioni del posto.';
    const posting = {
      '@context': 'https://schema.org',
      '@type': 'JobPosting',
      url: url.href,
      title: `Offerta sintetica ${index}`,
      description,
      jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: localities[index], addressCountry: 'CH' } },
    };
    return new Response(`<main><h1>${posting.title}</h1><p>${description}</p></main><script type="application/ld+json">${JSON.stringify(posting)}</script>`);
  });
  let now = Date.now();
  const jobs = await fetchProspectiveTenantJobs('prospective-kanton-zug', { transport: prospectivePlatformFetch(request, { now: () => now, wait: async (ms) => { now += ms; } }) });
  expect(jobs.map((job: { addressLocality: string }) => job.addressLocality)).toEqual(['Risch-Rotkreuz', ...Array(4).fill('Zug')]);
  expect(jobs[0].canton).toBe('ZG');
  expect(jobs.locationExclusions).toEqual({ count: 1, reasons: { 'location-unverifiable': 1 } });
}, 35_000);
