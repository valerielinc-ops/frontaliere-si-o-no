import { describe, expect, it } from 'vitest';
import {
  dropHousekeepingDuplicatePostings,
  housekeepingDuplicateKeys,
  titleCompanyLocationKey,
} from '../scripts/lib/housekeeping-duplicate-postings.mjs';

const daysAgo = (days: number) => new Date(Date.now() - days * 86400000).toISOString();

// Records shaped like main's slices on 2026-09-29 (URLs and addresses from the
// live sources); step 3 of cleanup-jobs.mjs used to group them on
// title|company|location alone.
const coopStore = (uuid: string, extra: Record<string, unknown> = {}) => ({
  url: `https://jobs.coopjobs.ch/offene-stellen/verkaeufer-in-food/${uuid}`,
  title: 'Verkäufer:in Food', company: 'Coop Genossenschaft', location: 'Zürich',
  crawledAt: daysAgo(1), ...extra,
});

describe('cleanup-jobs step 3: duplicates need a proof from the source (parser-quality audit #5253)', () => {
  it('keeps same-title postings of one city when no postal code and street tell them apart', () => {
    // Coop publishes no store address in its slice: two UUIDs are two vacancies.
    const jobs = [coopStore('9000e66a-ba53-453a-b8a3-a683ddfdcb66'), coopStore('0ca63bc2-a44f-4444-ad40-ef66098c763b')];
    expect(jobs.map((job) => housekeepingDuplicateKeys(job).filter((key) => key.startsWith('place')))).toEqual([[], []]);
    expect(dropHousekeepingDuplicatePostings(jobs).removed).toEqual([]);
  });

  it('keeps two stores of one city with different postal codes or streets', () => {
    const jobs = [
      coopStore('2f1b4fc6-b883-4d7c-963f-a29fd82e6a17', { postalCode: '8047', streetAddress: 'Albisriederstrasse 334' }),
      coopStore('6940a7ef-9cc8-4c7c-86f6-829aa54e066b', { postalCode: '8050', streetAddress: 'Leutschenbachstrasse 70' }),
      coopStore('da3094fe-d01f-49b7-98e1-750f5808ca3f', { postalCode: '8008', streetAddress: 'Seefeldstrasse 199' }),
      coopStore('a9cac79a-4e87-4a32-8dc0-3f9915ee4da0', { postalCode: '8008', streetAddress: 'Seefeldstrasse 123' }),
    ];
    expect(dropHousekeepingDuplicatePostings(jobs).kept).toEqual(jobs);
  });

  it('keeps one Workday requisition per vacancy even with an assembler-filled postal code', () => {
    const jobs = ['R2402', 'R2403', 'R2404'].map((req) => ({
      url: `https://rituals.wd3.myworkdayjobs.com/en-US/Rituals/job/Carouge-La-Praille/Stockiste--h-f-_${req}`,
      title: 'Stockiste (h/f)', company: 'Rituals Cosmetics', location: 'Carouge',
      // assemble-jobs-dataset fills postalCode from the locality, never the street.
      postalCode: '1227', crawledAt: daysAgo(2),
    }));
    expect(dropHousekeepingDuplicatePostings(jobs).removed).toEqual([]);
  });

  it('still removes the same posting at the same full address, keeping the newest crawl in place', () => {
    const base = {
      title: 'Detailhandelsfachfrau:mann EFZ', company: 'Fust', location: 'Oberbüren',
      postalCode: '9245', streetAddress: 'Industrie Haslen 3',
    };
    const older = { ...base, url: 'https://jobs.fust.ch/offene-stellen/detailhandelsfachfrau-mann-efz/8b94f408-ac6f-4721-8f5b-831bada3ab46', crawledAt: daysAgo(3) };
    const other = { ...base, title: 'Servicetechniker:in', url: 'https://jobs.fust.ch/offene-stellen/servicetechniker-in/4237f7bb-f54a-486a-9e2b-d33795a23065', crawledAt: daysAgo(1) };
    const newer = { ...base, url: 'https://jobs.fust.ch/offene-stellen/detailhandelsfachfrau-mann-efz/4fc73b52-740d-4acb-b587-96c4a0651d9d', crawledAt: daysAgo(1) };
    const { kept, removed } = dropHousekeepingDuplicatePostings([older, other, newer]);

    expect(kept).toEqual([newer, other]);
    expect(removed).toEqual([{ loser: older, retained: newer, duplicateKey: 'detailhandelsfachfrau:mann efz|fust|oberbüren' }]);
    // The proof sidecar still carries the key crawler-slice-integrity recomputes.
    expect(removed[0].duplicateKey).toBe(titleCompanyLocationKey(newer));
  });

  it('removes one requisition published under two URLs of the same source', () => {
    const base = { title: 'Kundenberater:in vermögende Privatkunden Biel (w/m)', company: 'Bank Cler', location: 'Biel', crawledAt: daysAgo(1) };
    const current = { ...base, url: 'https://www.cler.ch/de/bank-cler/jobs-und-karriere/suchen-und-bewerben/offene-stellen/kundenberaterin-vermoegende-privatkunden-biel-w-m-2740' };
    const renamed = { ...base, url: 'https://www.cler.ch/de/bank-cler/jobs-und-karriere-2026/suchen-und-bewerben/offene-stellen/kundenberaterin-vermoegende-privatkunden-biel-w-m-2740' };
    const otherReq = { ...base, url: 'https://www.cler.ch/de/bank-cler/jobs-und-karriere/suchen-und-bewerben/offene-stellen/kundenberaterin-vermoegende-privatkunden-biel-w-m-2741' };
    const { kept, removed } = dropHousekeepingDuplicatePostings([renamed, current, otherReq]);

    expect(removed.map(({ loser, retained }) => [loser.url, retained.url])).toEqual([[current.url, renamed.url]]);
    expect(kept).toEqual([renamed, otherReq]);
  });

  it('never groups a record without a title', () => {
    expect(housekeepingDuplicateKeys({ url: 'https://example.ch/job/1', postalCode: '6900', streetAddress: 'Via Nassa 1' })).toEqual([]);
  });
});

describe('one source, two numbers, two texts (#23573)', () => {
  // Invented adverts: one employer, one title, one head office.
  const advert = (id: string, description: string, extra: Record<string, unknown> = {}) => ({
    url: `https://careers.example-rail.test/jobs/example-planner/${id}`,
    title: 'Example Planner', company: 'Example Rail AG', location: 'Bern',
    postalCode: '3000', streetAddress: 'Example Street 1', description, crawledAt: daysAgo(2), ...extra,
  });
  const north = advert('1327d90d-0000-4000-8000-000000000001', 'Plans the invented northern depot.');
  const south = advert('5f104c39-0000-4000-8000-000000000002', 'Plans the invented southern depot.');

  it('keeps both, although title and full workplace match', () => {
    expect(dropHousekeepingDuplicatePostings([north, south])).toEqual({ kept: [north, south], removed: [] });
  });

  it('still removes a repost that carries the same text under a new number', () => {
    const repost = advert('794198a8-0000-4000-8000-000000000003', '<p>Plans the invented  northern depot.</p>', { crawledAt: daysAgo(1) });
    const { kept, removed } = dropHousekeepingDuplicatePostings([north, south, repost]);

    expect(kept).toEqual([repost, south]);
    expect(removed.map(({ loser, retained }) => [loser, retained])).toEqual([[north, repost]]);
  });

  it('still removes the copy another source publishes of one of them', () => {
    const portal = advert('99', 'The same vacancy on a job board.', {
      url: 'https://board.example-jobs.test/offers/1234567', crawledAt: daysAgo(5),
    });
    const { kept, removed } = dropHousekeepingDuplicatePostings([north, south, portal]);

    expect(kept).toEqual([north, south]);
    expect(removed.map(({ loser, retained }) => [loser, retained])).toEqual([[portal, north]]);
  });

  it('does not let another source bridge two distinct adverts into one', () => {
    const portal = advert('98', 'The same vacancy on a job board.', {
      url: 'https://board.example-jobs.test/offers/7654321', crawledAt: daysAgo(1),
    });
    const { kept, removed } = dropHousekeepingDuplicatePostings([north, portal, south]);

    // The newer board copy stands for the northern advert; the southern one stays.
    expect(kept).toEqual([portal, south]);
    expect(removed.map(({ loser }) => loser)).toEqual([north]);
  });
});

describe('a source that renumbers its adverts at every crawl (#23573)', () => {
  // Invented advert, restamped night after night: new number, date, counter, punctuation.
  const copy = (night: number) => ({
    url: `https://careers.example-rail.test/jobs/example-clerk/${String(7000000 + night)}`,
    title: 'Example Clerk', company: 'Example Rail AG', location: 'Bern',
    postalCode: '3000', streetAddress: 'Example Street 1', crawledAt: daysAgo(30 - night),
    description: `<p>Online since ${night} ${night < 15 ? 'November' : 'December'} 2026 &ndash; ${night * 17} views${night % 2 ? '!' : '.'}</p>`
      + `<p>Updated ${String(night).padStart(2, '0')}.12.2026 at 0${night % 10}:15, ${night} applications.</p>`
      + '<p>Keeps the invented ledgers, workload 80%.</p>',
  });

  it('keeps the newest copy only, however many nights have passed', () => {
    const nights = Array.from({ length: 30 }, (_, night) => copy(night + 1));
    const { kept, removed } = dropHousekeepingDuplicatePostings(nights);

    expect(kept).toEqual([nights.at(-1)]);
    expect(removed).toHaveLength(29);
  });

  it('still keeps two adverts whose words differ', () => {
    // Built once: `crawledAt` reads the clock at every call.
    const first = copy(1);
    const other = { ...first, url: copy(2).url, description: 'Keeps the invented timetables, reference 9.' };

    expect(dropHousekeepingDuplicatePostings([first, other]).kept).toEqual([first, other]);
  });

  it.each([
    ['the workload', 'Workload 60%.', 'Workload 100%.'],
    ['the school cycle', 'Teacher for Zyklus 1.', 'Teacher for Zyklus 2.'],
    ['the language level', 'German at level B2.', 'German at level C1.'],
    ['the salary', 'Pay CHF 525.55 per week.', 'Pay CHF 1’384.71 per week.'],
  ])('still keeps two adverts that differ only in %s', (_label, one, two) => {
    const first = { ...copy(1), description: one };
    const second = { ...first, url: copy(2).url, description: two };

    expect(dropHousekeepingDuplicatePostings([first, second]).kept).toEqual([first, second]);
  });

  it.each([
    ['dates', 'Online since Monday, 2 November 2026.', 'Online since Tuesday, 3 November 2026.'],
    ['numeric dates and times', 'Stand 2026-11-02T08:00:00Z, 11.11.26.', 'Stand 2026-12-03T21:45:10Z, 15.12.2026.'],
    ['ages and counters', '3 days ago, Views: 41, vor 2 Tagen.', '4 days ago, Views: 977, vor 5 Tagen.'],
  ])('reads two restamped copies as one: %s', (_label, one, two) => {
    const first = { ...copy(1), description: `Keeps the invented ledgers. ${one}` };
    const second = { ...first, url: copy(2).url, description: `Keeps the invented ledgers. ${two}` };

    expect(dropHousekeepingDuplicatePostings([first, second]).kept).toHaveLength(1);
  });
});

describe('advert numbers shorter than the shared URL key reads (#23573)', () => {
  const advert = (url: string, description: string) => ({
    url, description, title: 'Example Teacher', company: 'Example Canton', location: 'Geneva',
    postalCode: '1200', streetAddress: 'Example Street 2', crawledAt: daysAgo(1),
  });
  const base = 'https://jobs.example-canton.test';

  it.each([
    ['a path segment', `${base}/offers/1001`, `${base}/offers/1002`],
    ['a slug suffix', `${base}/detail/example-teacher-1884`, `${base}/detail/example-teacher-1885`],
    ['a query parameter', `${base}/detail?jobid=1001`, `${base}/detail?jobid=1002`],
  ])('tells two adverts apart by %s', (_label, first, second) => {
    const pair = [advert(first, 'Teaches the invented morning class.'), advert(second, 'Teaches the invented evening class.')];

    expect(dropHousekeepingDuplicatePostings(pair).kept).toEqual(pair);
  });

  it('still merges two languages of one number, and pages without any number', () => {
    for (const [first, second] of [
      [`${base}/de/offers/1001`, `${base}/fr/offres/1001`],
      [`${base}/de/example-teacher`, `${base}/fr/example-teacher`],
    ]) {
      const pair = [advert(first, 'Unterrichtet die erfundene Klasse.'), advert(second, 'Enseigne la classe inventée.')];

      expect(dropHousekeepingDuplicatePostings(pair).kept).toHaveLength(1);
    }
  });
});

describe('adverts whose source numbers none of them (#23573)', () => {
  // Invented addresses, shaped like the ones in the data.
  const base = 'https://jobs.example-works.test';
  const advert = (path: string, description: string) => ({
    url: `${base}${path}`, description, title: 'Example Fitter', company: 'Example Works AG', location: 'Chur',
    postalCode: '7000', streetAddress: 'Example Street 3', crawledAt: daysAgo(1),
  });
  const pair = (one: string, two: string, words = ['Fits the invented pumps.', 'Fits the invented turbines.']) => [
    advert(one, words[0]), advert(two, words[1]),
  ];

  it.each([
    ['path', '/jobs/example-fitter', '/jobs/example-fitter-2'],
    ['fragment', '/careers#example-fitter', '/careers#example-fitter-turbines'],
    ['a query parameter that names the advert', '/job?ref=ab12', '/job?ref=cd34'],
  ])('keeps two that differ in the %s and in the text', (_label, one, two) => {
    const adverts = pair(one, two);

    expect(dropHousekeepingDuplicatePostings(adverts).kept).toEqual(adverts);
  });

  it('still merges one address published twice, whatever the text', () => {
    expect(dropHousekeepingDuplicatePostings(pair('/jobs/example-fitter', '/jobs/example-fitter')).kept).toHaveLength(1);
  });

  it('still merges two addresses with the same text', () => {
    const same = ['Fits the invented pumps.', 'Fits the invented pumps.'];

    expect(dropHousekeepingDuplicatePostings(pair('/jobs/example-fitter', '/jobs/example-fitter-2', same)).kept).toHaveLength(1);
  });

  it.each([
    ['tracking parameters', '/jobs/fitter?utm_source=a&utm_content=de', '/jobs/fitter?utm_source=b&fbclid=x'],
    ['session and language parameters', '/jobs/fitter?sessid=a1&lng=de', '/jobs/fitter?ssid=b2&sprache=fr'],
    ['a session', '/jobs/fitter;jsessionid=AAA?sessionid=1a', '/jobs/fitter?sessionid=9z'],
    ['the language', '/de/jobs/fitter?lang=de', '/fr/jobs/fitter?lang=ru'],
    ['a publication revision', '/878019/0489/pub/1/index.html', '/878019/0489/pub/3/index.html'],
    ['a revision suffix', '/offene-stellen/abcd4317.9/', '/offene-stellen/abcd4317.10/'],
  ])('still merges two addresses that differ only in %s', (_label, one, two) => {
    expect(dropHousekeepingDuplicatePostings(pair(one, two)).kept).toHaveLength(1);
  });
});
