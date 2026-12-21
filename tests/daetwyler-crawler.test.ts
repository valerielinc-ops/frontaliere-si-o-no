// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { fetchDaetwylerJobs } from '../scripts/update-daetwyler-jobs.mjs';

it('keeps an explicit Uri alternative and counts unknown workplaces separately from foreign ones', async () => {
  const origin = 'https://careers.datwyler.com';
  const workplaces = [
    ['Schattdorf, CH'], ['Pregnana Milanese, IT', 'Altdorf, CH'], ['Schattdorf, CH'],
    ['Pregnana Milanese, IT'], ['Zug, CH'], [],
  ];
  const paths = workplaces.map((_, i) => `/job/test-vacancy-${i}/${100 + i}/`);
  const request = vi.fn(async (raw: string) => {
    const url = new URL(raw);
    if (url.origin !== origin) throw new Error(`Unexpected fixture origin: ${raw}`);
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /');
    if (url.pathname === '/search/' && url.searchParams.get('locationsearch') === 'Switzerland') {
      const links = paths.map((path) => `<a href="${path}">Offerta sintetica</a>`);
      return new Response(`<span>Results 1 – 6 of 6</span>${links.join('')}${links[0]}`);
    }
    const index = paths.indexOf(url.pathname);
    if (index < 0) throw new Error(`Unexpected fixture detail: ${raw}`);
    const title = `Offerta sintetica ${index}`;
    const description = 'Una descrizione sintetica del lavoro e delle responsabilità per la posizione pubblicata.';
    const locations = workplaces[index].map((text) => `<span class="jobGeoLocation"><span aria-hidden="true"></span>${text}</span>`);
    const posting = {
      '@context': 'https://schema.org', '@type': 'JobPosting', title, description, url: url.href,
      ...(index === 1 ? {
        jobLocation: {
          '@type': 'Place',
          address: { '@type': 'PostalAddress', addressLocality: 'Pregnana Milanese', addressCountry: 'IT' },
        },
      } : {}),
    };
    return new Response(`<main><h1>${title}</h1><p>${description}</p><div class="jobLocation">${locations.join('')}</div></main><script type="application/ld+json">${JSON.stringify(posting)}</script>`);
  });
  const jobs = await fetchDaetwylerJobs({ fetchImpl: request });
  expect(jobs.map((job: { addressLocality: string }) => job.addressLocality)).toEqual(['Schattdorf', 'Altdorf', 'Schattdorf']);
  expect(jobs.filteredOut).toBe(2);
  expect(jobs.locationExclusions).toEqual({ count: 1, reasons: { 'location-missing': 1 } });
  for (const path of paths) {
    expect(request.mock.calls.filter(([url]) => url === origin + path)).toHaveLength(1);
  }
}, 20_000);
