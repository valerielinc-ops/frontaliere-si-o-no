// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { fetchProspectiveTenantJobs } from '../scripts/update-prospective-tenant-jobs.mjs';

it('crawls each listed vacancy once and excludes a detail without a municipality', async () => {
  const listing = 'https://sz.prospective.ch';
  const details = 'https://jobs.sz.ch';
  const paths = Array.from({ length: 6 }, (_, i) =>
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
      ...(index === 5 ? {} : {
        jobLocation: {
          '@type': 'Place',
          address: { '@type': 'PostalAddress', addressLocality: 'Freienbach', addressRegion: 'Region Zentralschweiz', addressCountry: 'Schweiz' },
        },
      }),
    };
    return new Response(`<main><h1>${title}</h1><p>${description}</p></main><script type="application/ld+json">${JSON.stringify(posting)}</script>`);
  });
  const jobs = await fetchProspectiveTenantJobs('prospective-kanton-schwyz', { fetchImpl: request });
  expect(jobs).toHaveLength(5);
  expect(jobs.locationExclusions).toEqual({ count: 1, reasons: { 'location-missing': 1 } });
  expect(jobs.map((job: { addressLocality: string }) => job.addressLocality)).toEqual(Array(5).fill('Freienbach'));
  for (const path of paths) {
    expect(request.mock.calls.filter(([url]) => url === details + path)).toHaveLength(1);
  }
}, 20_000);
