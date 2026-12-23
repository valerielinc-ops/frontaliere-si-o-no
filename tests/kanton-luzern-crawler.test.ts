// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fetchAllKantonLuzernJobs, isTrustedDomain, KANTON_LUZERN_LISTING_URL } from '../scripts/lib/kanton-luzern-job-parser.mjs';
import { jobPostingPage, pagesReader, place } from './helpers/publicEmployerPages';

const ad = (id: number) => `https://apply.refline.ch/891537/${id}/pub/1`;
const part = (value: string, separated = true) => `<span class="sr-meta-part">${separated ? '<span class="sr-sep">|</span>' : ''}<span>${value}</span></span>`;
const card = (id: number, title: string, workload: string, town: string) => `<div class="sr-card"><div class="sr-card-body">
  <strong class="sr-title">${title}</strong><span class="sr-meta">${part(workload, false)}${part('Dienststelle Muster')}${part(town)}${part('22.12.2026')}</span>
  <a class="sr-btn-arrow sr-card-link" href="${ad(id)}">&#8594;</a></div></div>`;
const listing = (declared: number, ...cards: string[]) => `<div class="sr-count">${declared} <span>Treffer</span></div><div class="sr-cards">${cards.join('')}</div>`;

describe('Kanton Luzern', () => {
  it('reads the cards with their current publication date, place and workload, without the computed end date', async () => {
    const jobs = await fetchAllKantonLuzernJobs({
      read: pagesReader({
        [KANTON_LUZERN_LISTING_URL]: listing(2, card(1, 'Musterstelle Informatik', '80% - 100%', 'Emmenbrücke'), card(2, 'Musterstelle Museum', '50%', 'Sursee')),
        [ad(1)]: jobPostingPage({
          datePosted: '2024-04-11T08:00:00.123456+00:00', validThrough: '2027-01-21',
          jobLocation: place({ addressLocality: 'Emmenbrücke', addressRegion: 'LU', postalCode: '6020' }),
        }),
        [ad(2)]: jobPostingPage({ datePosted: '2026-12-20' }),
      }),
    });

    expect(jobs[0]).toMatchObject({
      company: 'Kanton Luzern', location: 'Emmenbrücke', canton: 'LU', postalCode: '6020',
      pensumMin: 80, pensumMax: 100, datePosted: '2026-12-22',
    });
    // `validThrough` is the card date plus 30 days: nobody declared that deadline.
    expect(jobs.every((job) => !('validThrough' in job))).toBe(true);
    // Without structured data the card still names the place.
    expect(jobs[1]).toMatchObject({ location: 'Sursee', pensum: '50%', employmentType: 'PART_TIME' });
    expect(jobs.locationSources).toEqual({ ad: 2, fallback: 0 });
  });

  it('fails on an error or a shorter list, so the stored jobs stay', async () => {
    const run = (page: string | number) => fetchAllKantonLuzernJobs({ read: pagesReader({ [KANTON_LUZERN_LISTING_URL]: page }) });
    await expect(run(500)).rejects.toThrow('500');
    await expect(run('<html></html>')).rejects.toThrow('declared total');
    await expect(run(listing(60))).rejects.toThrow('incomplete');
  });

  it('trusts only the canton’s own Refline tenant', () => {
    expect(isTrustedDomain(ad(1))).toBe(true);
    expect(isTrustedDomain('https://apply.refline.ch/999999/1/pub/1')).toBe(false);
  });
});
