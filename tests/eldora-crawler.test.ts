/** Eldora's softgarden feed. All data is invented. */
import { describe, expect, it } from 'vitest';
import { ELDORA_FEED_URL, fetchAllEldoraJobs, isEldoraTrustedDomain, parseEldoraFeed } from '../scripts/lib/eldora-job-parser.mjs';

const TEXT = '<p>Nous cherchons une personne qui aime cuisiner des produits frais et partager son métier.</p><ul><li>Préparer les menus</li><li>Tenir la cuisine propre</li></ul>';
type Address = { addressLocality?: string; addressRegion?: string; addressCountry?: string };
const item = (id: number, address: Address, over: Record<string, unknown> = {}) => ({
  '@type': 'DataFeedItem',
  item: {
    '@id': `https://groupeeldora.career.softgarden.de/jobs/${id}/poste-de-test/#job`,
    title: 'Chef(fe) de cuisine 80%',
    description: TEXT,
    datePosted: '2026-12-01',
    validThrough: '2028-12-01',
    hiringOrganization: { name: 'Eldora SA' },
    jobLocation: { address: { addressCountry: 'CH', ...address } },
    ...over,
  },
});
const feed = (...items: unknown[]) => JSON.stringify({ numberOfItems: items.length, dataFeedElement: items });
const run = (body: string) => fetchAllEldoraJobs({
  read: async (url: string) => {
    expect(url).toBe(ELDORA_FEED_URL);
    return { body };
  },
} as never);

describe('Eldora job parser', () => {
  it('reads a vacancy and ignores the automatic two-year end date', async () => {
    const [job] = await run(feed(item(11, { addressLocality: 'Renens', addressRegion: 'Vaud' })));
    expect(job).toMatchObject({
      companyKey: 'eldora', company: 'Eldora', location: 'Renens', canton: 'VD', sourceLang: 'fr',
      category: 'hospitality', url: 'https://groupeeldora.career.softgarden.de/jobs/11/poste-de-test/',
    });
    expect(job.description).toContain('• Préparer les menus\n• Tenir la cuisine propre');
    expect(JSON.stringify(job)).not.toContain('2028-12-01');
    expect(isEldoraTrustedDomain(job.url)).toBe(true);
  });

  it('keeps the other company of the group under its own name', async () => {
    const [job] = await run(feed(item(12, { addressLocality: 'Spreitenbach', addressRegion: 'Aargau' }, { hiringOrganization: { name: 'Menu and More AG' } })));
    expect(job).toMatchObject({ company: 'Menu and More AG', companyKey: 'eldora', canton: 'AG' });
  });

  it('takes the town from the text when the data names only the canton', async () => {
    const description = `<p>Rejoins notre équipe à St-Maurice dès la rentrée.</p>${TEXT}`;
    const [job] = await run(feed(item(13, { addressRegion: 'Valais' }, { description })));
    expect(job).toMatchObject({ location: 'Saint-Maurice', canton: 'VS' });
  });

  it('does not put a vacancy of another canton at the seat', async () => {
    const jobs = await run(feed(
      item(14, { addressRegion: 'Valais' }),
      item(15, { addressRegion: 'Valais' }, { description: `<p>Rejoins notre équipe à Renens.</p>${TEXT}` }),
      // Eight more, all in the seat's canton: a run stops when over a fifth of its ads have no usable place.
      ...Array.from({ length: 8 }, (_, index) => item(20 + index, { addressRegion: 'Vaud' })),
    ));
    expect(jobs.map((job: { externalId: string }) => job.externalId)).toEqual(['20', '21', '22', '23', '24', '25', '26', '27']);
    expect(new Set(jobs.map((job: { location: string }) => job.location))).toEqual(new Set(['Rolle']));
    expect(jobs.locationExclusions?.count).toBe(2);
  });

  it('fails on an incomplete or unknown feed', () => {
    expect(() => parseEldoraFeed(JSON.stringify({ numberOfItems: 3, dataFeedElement: [item(1, {})] }))).toThrow(/1 of 3/);
    expect(() => parseEldoraFeed('{}')).toThrow(/no list of vacancies/);
  });
});
