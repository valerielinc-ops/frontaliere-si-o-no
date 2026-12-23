// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fetchAllKantonNidwaldenJobs, kantonNidwaldenListingUrl } from '../scripts/lib/kanton-nidwalden-job-parser.mjs';
import { pagesReader, SAMPLE_BODY } from './helpers/publicEmployerPages';

const ad = (slug: string) => `https://jobs.nw.ch/stelle/${slug}/`;
const post = (id: number, slug: string, title: string) => ({ id, link: ad(slug), date: '2026-12-10T08:00:00', title: { rendered: title } });
const listing = (total: number, ...posts: object[]) => ({ body: JSON.stringify(posts), headers: { 'x-wp-total': String(total) } });
const detail = (meta: string, task: string) => `<h1>Muster</h1><h2>${meta}</h2><h2>Stelle Teilen</h2><h2>Ihre Aufgaben</h2>
  <p>Werbung für den Arbeitgeber in Hergiswil.</p><h2>Aufgabe</h2><p>${task} ${SAMPLE_BODY}</p>
  <h2>Feierabend</h2><p>Freizeit in Beckenried.</p><footer><p>Personalamt 6371 Stans</p></footer>`;

describe('Kanton Nidwalden', () => {
  it('reads both API pages and takes the place from the job text, else the seat', async () => {
    const jobs = await fetchAllKantonNidwaldenJobs({
      read: pagesReader({
        [kantonNidwaldenListingUrl(1)]: listing(4, post(1, 'a', 'Musterlehrperson'), post(2, 'b', 'Mustersachbearbeitung')),
        [kantonNidwaldenListingUrl(2)]: listing(4, post(3, 'c', 'Selbständige/r Pächter/in Musterbistro'), post(4, 'd', 'Musterverwaltung')),
        [ad('a')]: detail('60 - 80 % | per sofort | Schulamt', 'Du unterrichtest in Buochs.'),
        [ad('b')]: detail('50 % | 1. März 2027 | Steueramt', 'Du prüfst Muster.'),
        [ad('d')]: { body: '%PDF-1.7 Muster', url: `${ad('d')}pdf/` },
      }),
      readPdf: async (url: string) => ({ text: url.endsWith('/pdf/') ? `Aufgaben ${SAMPLE_BODY}` : '' }),
    });

    expect(jobs.map((job) => job.externalId)).toEqual(['1', '2', '4']);
    expect(jobs[0]).toMatchObject({ company: 'Kanton Nidwalden', location: 'Buochs', canton: 'NW', pensumMin: 60, pensumMax: 80, datePosted: '2026-12-10' });
    expect(jobs[0].description).not.toMatch(/Hergiswil|Beckenried|Personalamt/);
    expect(jobs[0]).not.toHaveProperty('validThrough');
    expect(jobs[1]).toMatchObject({ location: 'Stans', postalCode: '6371', pensum: '50%' });
    expect(jobs.locationSources).toEqual({ ad: 1, fallback: 2 });
  });

  it('fails on an error, a short list or an unreadable ad, so the stored jobs stay', async () => {
    const run = (page: number | object, html = '<h1>leer</h1>') => fetchAllKantonNidwaldenJobs({
      read: pagesReader({ [kantonNidwaldenListingUrl(1)]: page as never, [kantonNidwaldenListingUrl(2)]: listing(5), [ad('a')]: html }),
    });
    await expect(run(503)).rejects.toThrow('503');
    await expect(run({ body: JSON.stringify([post(1, 'a', 'Muster')]) })).rejects.toThrow('declared total');
    await expect(run(listing(5, post(1, 'a', 'Muster')))).rejects.toThrow('incomplete');
    await expect(run(listing(1, post(1, 'a', 'Muster')))).rejects.toThrow('no title or body');
  });
});
