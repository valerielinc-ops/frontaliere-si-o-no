/** Merck and Philip Morris: Swiss vacancies of a Phenom careers site. All data is invented. */
import { describe, expect, it } from 'vitest';
import { fetchAllMerckJobs, isMerckJob, isMerckTrustedDomain, MERCK_EMPLOYER } from '../scripts/lib/merck-job-parser.mjs';
import {
  fetchAllPhilipMorrisJobs,
  isPhilipMorrisJob,
  isPhilipMorrisTrustedDomain,
} from '../scripts/lib/philip-morris-job-parser.mjs';

const TEXT = `<p>We are looking for a colleague who enjoys careful work in a laboratory and in a team.</p>
  <ul><li>Prepare the samples of the day</li><li>Write down every result</li></ul><p>#LI-Hybrid</p>`;

type Row = { jobId: string; title: string; location: string; multi_location?: string[]; type?: string; category?: string };
const row = (id: number, over: Partial<Row> = {}): Row => ({
  jobId: String(id), title: `Laboratory Technician ${id}`, location: 'Aubonne, Vaud, Switzerland', type: 'Full time', category: 'Operations', ...over,
});

const page = (ddo: unknown) => `<html lang="en"><script>phApp.ddo = ${JSON.stringify(ddo)}; phApp.experimentData = {};</script></html>`;
const search = (rows: Row[], totalHits: number) => page({
  eagerLoadRefineSearch: { totalHits, data: { jobs: rows.map((entry) => ({ postedDate: '2026-12-01T00:00:00.000+0000', ...entry })) } },
});

function board(rows: Row[], { description = TEXT, total = (_from: number) => rows.length } = {}) {
  const urls: string[] = [];
  const read = async (raw: string) => {
    urls.push(raw);
    const url = new URL(raw);
    const id = /\/job\/(\d+)\/$/.exec(url.pathname)?.[1];
    if (id) return { body: page({ jobDetail: { data: { job: { jobId: id, description } } } }) };
    const from = Number(url.searchParams.get('from') || 0);
    return { body: search(rows.slice(from, from + 10), total(from)) };
  };
  return { read, urls };
}

describe('Phenom careers sites', () => {
  it('reads every page of the Swiss list and the text of each ad', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => row(1000 + index));
    const { read, urls } = board(rows);
    const jobs = await fetchAllMerckJobs({ read } as never);
    expect(jobs).toHaveLength(12);
    expect(urls.slice(0, 2)).toEqual([
      `${MERCK_EMPLOYER.boardUrl}/search-results?qcountry=Switzerland`,
      `${MERCK_EMPLOYER.boardUrl}/search-results?qcountry=Switzerland&from=10`,
    ]);
    expect(jobs[0]).toMatchObject({
      companyKey: 'merck', company: 'Merck', location: 'Aubonne', canton: 'VD', sourceLang: 'en',
      employmentType: 'FULL_TIME', url: `${MERCK_EMPLOYER.boardUrl}/job/1000/`,
    });
    expect(jobs[0].description).toContain('• Prepare the samples of the day\n• Write down every result');
    expect(jobs[0].description).not.toContain('#LI-');
    expect(isMerckJob(jobs[0])).toBe(true);
    expect(isMerckTrustedDomain(jobs[0].url)).toBe(true);
  });

  it('writes the town with its accent and takes the category from the title first', async () => {
    const { read } = board([
      row(1, { title: 'Sales Representative', location: 'Zurich, Switzerland', category: 'Engineering' }),
      row(2, { title: 'Principal Scientist', location: 'Neuchatel, Neuchâtel, Switzerland', type: 'Regular' }),
    ]);
    const jobs = await fetchAllPhilipMorrisJobs({ read } as never);
    expect(jobs.map((job: { location: string; canton: string }) => [job.location, job.canton])).toEqual([['Zürich', 'ZH'], ['Neuchâtel', 'NE']]);
    expect(jobs[0].category).toBe('sales');
    expect(jobs[1].employmentType).not.toBe('FULL_TIME');
    expect(isPhilipMorrisJob(jobs[0])).toBe(true);
    expect(isPhilipMorrisTrustedDomain('https://join.pmicareers.com/gb/en/search-results')).toBe(false);
  });

  it('uses the Swiss place of an ad open in several countries', async () => {
    const { read } = board([row(1, { location: 'Darmstadt, Hesse, Germany', multi_location: ['Eysins, Vaud, Switzerland'] })]);
    const [job] = await fetchAllMerckJobs({ read } as never);
    expect(job).toMatchObject({ location: 'Eysins', canton: 'VD' });
  });

  /** A board whose order moves between requests: `order(n)` is the list as the n-th full reading sees it. */
  function shiftingBoard(rows: Row[], order: (reading: number, page: number) => Row[]) {
    const { read: readStable } = board(rows);
    let reading = -1;
    const listings: string[] = [];
    const read = async (raw: string) => {
      const url = new URL(raw);
      if (!url.pathname.endsWith('/search-results')) return readStable(raw);
      listings.push(raw);
      const from = Number(url.searchParams.get('from') || 0);
      if (!from) reading += 1;
      return { body: search(order(reading, from / 10).slice(from, from + 10), rows.length) };
    };
    return { read, listings, readings: () => reading + 1 };
  }

  it('reads the list again when the source repeats a vacancy and hides another', async () => {
    const rows = Array.from({ length: 28 }, (_, index) => row(1000 + index));
    // First reading: 1019 is on the second page and again on the third, 1020 is on none.
    const moved = [...rows.slice(0, 20), rows[19], ...rows.slice(21)];
    const { read, readings } = shiftingBoard(rows, (reading) => (reading === 0 ? moved : rows));
    const jobs = await fetchAllMerckJobs({ read } as never);
    expect(jobs).toHaveLength(28);
    expect(new Set(jobs.map((job: { url: string }) => job.url)).size).toBe(28);
    expect(readings()).toBe(2);
  });

  it('applies the same second reading to Philip Morris', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => row(1000 + index));
    const moved = [...rows.slice(0, 10), rows[9], rows[11]];
    const { read } = shiftingBoard(rows, (reading) => (reading === 0 ? moved : rows));
    await expect(fetchAllPhilipMorrisJobs({ read } as never)).resolves.toHaveLength(12);
  });

  it('gives up after two more readings and stays incomplete', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => row(1000 + index));
    const moved = [...rows.slice(0, 10), rows[9], rows[11]];
    const { read, readings, listings } = shiftingBoard(rows, () => moved);
    await expect(fetchAllMerckJobs({ read } as never)).rejects.toThrow(/11 of 12/);
    expect(readings()).toBe(3);
    expect(listings).toHaveLength(6);
  });

  it('does not read a complete list twice', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => row(1000 + index));
    const { read, listings } = shiftingBoard(rows, () => rows);
    await fetchAllMerckJobs({ read } as never);
    expect(listings).toHaveLength(2);
  });

  it('stops when the list loses its country filter or its format', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => row(1000 + index));
    const lost = board(rows, { total: (from) => (from ? 943 : 12) });
    await expect(fetchAllMerckJobs({ read: lost.read } as never)).rejects.toThrow(/total changed from 12 to 943/);
    const short = board(rows.slice(0, 5), { total: () => 9 });
    await expect(fetchAllMerckJobs({ read: short.read } as never)).rejects.toThrow(/5 of 9/);
    const abroad = board([row(1, { location: 'Aubonne' })]);
    await expect(fetchAllMerckJobs({ read: abroad.read } as never)).rejects.toThrow(/no listed vacancy names a Swiss place/);
    await expect(fetchAllMerckJobs({ read: async () => ({ body: '<html></html>' }) } as never)).rejects.toThrow(/without results data/);
  });
});
