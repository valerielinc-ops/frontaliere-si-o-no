// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { fetchAllKantonNidwaldenJobs, kantonNidwaldenListingUrl } from '../scripts/lib/kanton-nidwalden-job-parser.mjs';
import { createPublicReader } from '../scripts/lib/public-employer-source.mjs';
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
        [ad('a')]: detail('60 - 80 % | per sofort | Schulamt', 'Dein Arbeitsort ist in Buochs.'),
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

  it('takes a place only from a line or sentence that says where the work is', async () => {
    const place = async (task: string) => {
      const [job] = await fetchAllKantonNidwaldenJobs({
        read: pagesReader({
          [kantonNidwaldenListingUrl(1)]: listing(1, post(1, 'a', 'Mustersachbearbeitung')),
          [ad('a')]: detail('80 % | per sofort | Schulamt', task),
        }),
      });
      return [job.location, job.canton];
    };

    await expect(place('Du arbeitest eng mit der Gemeinde Oberdorf (SO) zusammen.')).resolves.toEqual(['Stans', 'NW']);
    await expect(place('Du begleitest Projekte in Hergiswil.')).resolves.toEqual(['Stans', 'NW']);
    await expect(place('Arbeitsort: Buochs. Du koordinierst mit der Gemeinde Oberdorf (SO).')).resolves.toEqual(['Buochs', 'NW']);
    await expect(place('Dein Arbeitsplatz befindet sich in Hergiswil.')).resolves.toEqual(['Hergiswil', 'NW']);
    await expect(place('Arbeitsort: Oberdorf (SO).')).resolves.toEqual(['Oberdorf', 'SO']);
    await expect(place('Arbeitsplatz: Modern und hell. Arbeitsort ist Buochs.')).resolves.toEqual(['Buochs', 'NW']);
  });

  it('reads a PDF ad from the bytes of the same paced request and drops only one without text', async () => {
    const calls: Array<[string, boolean]> = [];
    // One unreadable ad in seven stays below the failure grace.
    const others = ['b', 'c', 'd', 'e', 'f', 'g'];
    const pages = pagesReader({
      [kantonNidwaldenListingUrl(1)]: listing(7, post(1, 'a', 'Musterverwaltung'), ...others.map((slug, i) => post(i + 2, slug, `Muster ${slug}`))),
      [ad('a')]: '%PDF-1.7 Bild',
      ...Object.fromEntries(others.map((slug) => [ad(slug), '%PDF-1.7 Text'])),
    });
    const warned: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((message: unknown) => { warned.push(String(message)); });
    const jobs = await fetchAllKantonNidwaldenJobs({
      read: async (url: string, options?: { captureBytes?: boolean }) => {
        calls.push([url, options?.captureBytes === true]);
        const page = await pages(url);
        return options?.captureBytes ? { ...page, bytes: new TextEncoder().encode(page.body).buffer } : page;
      },
      readPdf: async (_url: string, bytes: ArrayBuffer) => ({
        text: new TextDecoder().decode(bytes).endsWith('Text') ? `Aufgaben ${SAMPLE_BODY}` : '',
      }),
    });
    warn.mockRestore();

    expect(jobs.map((job) => job.externalId)).toEqual(['2', '3', '4', '5', '6', '7']);
    expect(jobs.discoveredCount).toBe(7);
    expect(calls.filter(([url]) => url === ad('a'))).toEqual([[ad('a'), true]]);
    expect(warned.join('\n')).toMatch(/PDF without text.*stelle\/a\//);
  });

  it('keeps the bytes of a page and refuses other hosts in the shared reader', async () => {
    const bytes = new Uint8Array([37, 80, 68, 70, 0, 255, 254]);
    const reader = createPublicReader({
      origins: ['https://jobs.nw.ch'],
      delayMs: 0,
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: async (url: string | URL) => new Response(String(url).endsWith('/robots.txt') ? '' : bytes, { status: String(url).endsWith('/robots.txt') ? 404 : 200 }),
    });
    const page = await reader.read(ad('a'), { captureBytes: true }) as { bytes?: ArrayBuffer };
    expect([...new Uint8Array(page.bytes as ArrayBuffer)]).toEqual([...bytes]);
    await expect(reader.read('https://example.org/anhang.pdf', { captureBytes: true })).rejects.toThrow('fetch failed');
    await reader.close();
  });

  it('counts a post once when it shifts onto the next page', async () => {
    const jobs = await fetchAllKantonNidwaldenJobs({
      read: pagesReader({
        [kantonNidwaldenListingUrl(1)]: listing(3, post(1, 'a', 'Muster A'), post(2, 'b', 'Muster B')),
        [kantonNidwaldenListingUrl(2)]: listing(3, post(2, 'b', 'Muster B'), post(3, 'c', 'Muster C')),
        ...Object.fromEntries(['a', 'b', 'c'].map((slug) => [ad(slug), detail('80 % | per sofort | Schulamt', 'Du prüfst Muster.')])),
      }),
    });
    expect(jobs.map((job) => job.externalId)).toEqual(['1', '2', '3']);
    expect(jobs.discoveredCount).toBe(3);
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
