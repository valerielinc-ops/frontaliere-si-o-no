/**
 * The compact browser catalogue (`jobs-<locale>-board.json`): the same jobs as
 * the slim index for everything the browser reads from a list row.
 */
import { describe, expect, it } from 'vitest';
import { encodeJobBoardCatalog } from '../build-plugins/shared/jobBoardCatalogEncoder';
import { buildSlimSeed } from '../build-plugins/shared/slimJobIndex';
import { decodeJobBoardCatalog } from '../services/jobBoardCatalog';
import { resolveCompanyLogoUrl, resolveCompanyWebsiteHost } from '../services/jobDataNormalization';
import { groupIdenticalListings } from '../services/jobListGrouping';
import { companyLogoKeyForJob } from '../scripts/lib/company-logo-key.mjs';

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
const SHARED_TEXT = 'Preparazione degli ordini in magazzino, controllo delle consegne in uscita e tenuta delle scorte del reparto.';

const source = (n: number, extra: Record<string, unknown> = {}) => buildSlimSeed({
  id: `job-fixture-${n}`,
  slug: `addetto-logistica-esempio-mendrisio-${n}`,
  title: 'Addetto logistica',
  description: `Descrizione inventata numero ${n}, abbastanza lunga da superare la soglia di confronto fra annunci.`,
  company: 'Esempio Logistica SA',
  companyKey: 'esempio-logistica',
  companyDomain: 'esempio-logistica.example',
  location: 'Mendrisio',
  addressLocality: 'Mendrisio',
  canton: 'TI',
  url: `https://jobs.example.ch/addetto-${n}`,
  applyUrl: `https://apply.example.ch/addetto-${n}`,
  salaryMin: null,
  featured: false,
  datePosted: daysAgo(2).slice(0, 10),
  postedDate: daysAgo(2).slice(0, 10),
  crawledAt: daysAgo(1),
  firstSeenAt: daysAgo(3),
  ...extra,
}, 'it');

/** What the browser gets: the published bytes, parsed. */
const roundTrip = async (rows: Record<string, unknown>[]) =>
  decodeJobBoardCatalog(JSON.parse(JSON.stringify(encodeJobBoardCatalog(rows))));

describe('compact job-board catalogue', () => {
  it('keeps order and every listed field, without the preview and the application addresses', async () => {
    const rows = [source(1), source(2, { title: 'Magazziniere \ud83d', tier: 'gold', applyMode: 'in_house' }), source(3)];
    const decoded = await roundTrip(rows);
    expect(decoded).toHaveLength(rows.length);
    decoded.forEach((job, index) => {
      const { descriptionPreview, applyUrl, url, ...published } = JSON.parse(JSON.stringify(rows[index]));
      expect(job).toEqual({ ...published, addressInDetail: true });
    });
    expect(decoded[1].title).toBe('Magazziniere \ud83d');
  });

  it('leaves an absent field absent and a null one null', async () => {
    const rows = [
      { id: 'bare-1', slug: 'bare-1', title: 'Ruolo', company: 'Esempio SA', salaryMin: null, datePosted: daysAgo(1).slice(0, 10) },
      // A value the columns cannot hold travels as it is.
      { id: 'bare-2', slug: 'bare-2', title: null, company: 'Esempio SA', crawledAt: daysAgo(1).slice(0, 10), postedDate: daysAgo(4).slice(0, 10) },
    ];
    const decoded = await roundTrip(rows);
    expect(decoded[0]).toStrictEqual({ ...rows[0], addressInDetail: true });
    expect(decoded[1]).toStrictEqual({ ...rows[1], addressInDetail: true });
  });

  it('keeps `url` only where it names the employer, so logo and website stay the same', async () => {
    const rows = [
      source(1),
      source(2, { company: 'Esempio Montaggi SA', companyKey: 'esempio-montaggi', companyDomain: undefined, url: 'https://www.esempio-montaggi.example/lavoro' }),
    ];
    const decoded = await roundTrip(rows);
    expect(decoded[0].url).toBeUndefined();
    expect(decoded[1].url).toBe(rows[1].url);
    decoded.forEach((job, index) => {
      expect(resolveCompanyWebsiteHost(job)).toBe(resolveCompanyWebsiteHost(rows[index]));
      expect(companyLogoKeyForJob(job)).toBe(companyLogoKeyForJob(rows[index]));
      expect(resolveCompanyLogoUrl(job)).toBe(resolveCompanyLogoUrl(rows[index]));
    });
  });

  it('groups the same ads as the full previews did', async () => {
    const rows = [
      source(1, { description: SHARED_TEXT, company: 'Agenzia Uno SA', companyKey: 'agenzia-uno' }),
      source(2),
      source(3, { description: SHARED_TEXT, company: 'Agenzia Due SA', companyKey: 'agenzia-due' }),
      source(4, { description: 'Testo breve.' }),
      source(5, { description: 'Testo breve.', company: 'Agenzia Due SA' }),
    ] as Array<Record<string, unknown> & { id: string }>;
    const before = groupIdenticalListings(rows);
    const after = groupIdenticalListings(await roundTrip(rows) as typeof rows);
    expect(before.jobs.map((job) => job.id)).toHaveLength(4);
    expect(after.jobs.map((job) => job.id)).toEqual(before.jobs.map((job) => job.id));
    expect(after.alsoFrom).toEqual(before.alsoFrom);
  });

  // The board merges rows of several files (other locales, shards, seed).
  it('means the same text by the same group in every file and for a row with its preview', async () => {
    const agency = (n: number, text: string, name: string) => source(n, { description: text, company: `${name} SA`, companyKey: name });
    const otherText = SHARED_TEXT.replace('in magazzino', 'in deposito');
    type Rows = Array<Record<string, unknown> & { id: string }>;
    const first = await roundTrip([agency(1, SHARED_TEXT, 'uno'), agency(2, SHARED_TEXT, 'due')]) as Rows;
    const second = await roundTrip([agency(3, otherText, 'tre'), agency(4, otherText, 'quattro')]) as Rows;

    expect(groupIdenticalListings([first[0], second[0]]).jobs).toHaveLength(2);
    expect(groupIdenticalListings([first[0], agency(5, SHARED_TEXT, 'cinque') as Rows[number]]).jobs).toHaveLength(1);
  });

  it('decodes more jobs than one slice', async () => {
    const rows = Array.from({ length: 4500 }, (_, index) => ({ id: `job-${index}`, slug: `job-${index}`, title: 'Ruolo' }));
    const decoded = await roundTrip(rows);
    expect(decoded.map((job) => job.id)).toEqual(rows.map((job) => job.id));
  });

  it('refuses a payload it cannot read whole', async () => {
    const [header, ...rows] = encodeJobBoardCatalog([source(1), source(2)]);
    for (const payload of [
      [{ ...header, v: header.v + 1 }, ...rows],
      [header, rows[0]],
      [header, rows[0], rows[1].slice(0, 5)],
      [{ ...header, employers: [] }, ...rows],
      [source(1)],
      { jobs: [] },
      null,
    ]) {
      await expect(decodeJobBoardCatalog(payload)).rejects.toThrow('[jobBoardCatalog]');
    }
  });
});
