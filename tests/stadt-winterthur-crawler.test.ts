// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { fetchAllStadtWinterthurJobs, STADT_WINTERTHUR_LISTING_URL } from '../scripts/lib/stadt-winterthur-job-parser.mjs';
import { jobPostingPage, pagesReader, place } from './helpers/publicEmployerPages';

const ad = (id: number) => `https://jobs.winterthur.ch/?yid=${id}`;
const row = (id: number, title: string) => `<tr class="alternative_${id % 2}"><td class="real_table_col1"><a href="${ad(id)}" target="_top">${title}</a></td>
  <td class="real_table_col4">50 - 79 %, 80 - 100 %</td></tr>`;
// The live table has a header row and a footer row that carry no vacancy.
const table = (...rows: string[]) => `<table id="joboffers" class="real_table"><thead><tr><th>Stellenbezeichnung</th></tr></thead>
  <tfoot><tr><td colspan="5">Software</td></tr></tfoot><tbody>${rows.join('')}</tbody></table>`;

describe('Stadt Winterthur', () => {
  it('takes workload from the title, never from the search buckets, and names the seat only without a place', async () => {
    const jobs = await fetchAllStadtWinterthurJobs({
      read: pagesReader({
        [STADT_WINTERTHUR_LISTING_URL]: table(row(1, 'Musterberatung (90 %)'), row(2, 'Musterpraktikum')),
        [ad(1)]: jobPostingPage({
          datePosted: '2026-12-01', validThrough: '2027-01-10',
          jobLocation: place({ addressLocality: 'Winterthur', postalCode: '8406', streetAddress: 'Diverse Standorte' }),
        }),
        [ad(2)]: jobPostingPage({ datePosted: '2026-12-02' }),
      }),
    });

    expect(jobs[0]).toMatchObject({
      company: 'Stadt Winterthur', location: 'Winterthur', canton: 'ZH', postalCode: '8406',
      pensum: '90%', datePosted: '2026-12-01', validThrough: '2027-01-10',
    });
    expect(jobs[0]).not.toHaveProperty('streetAddress');
    expect(jobs[1]).toMatchObject({ location: 'Winterthur', postalCode: '8400' });
    expect(jobs[1]).not.toHaveProperty('pensum');
    expect(jobs.locationSources).toEqual({ ad: 1, fallback: 1 });
  });

  it('leaves out a page that is gone, keeps the stored record of one it cannot read, and fails on a broken table', async () => {
    const ids = [1, 2, 3, 4, 5, 6, 7];
    const all = table(...ids.map((id) => row(id, `Muster ${id}`)));
    const run = (listing: string | number, second: number, existingJobs: object[] = []) => fetchAllStadtWinterthurJobs({
      existingJobs,
      read: pagesReader({
        [STADT_WINTERTHUR_LISTING_URL]: listing,
        ...Object.fromEntries(ids.map((id) => [ad(id), jobPostingPage({})])),
        [ad(2)]: second,
      }),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(run(all, 410)).resolves.toHaveLength(6);
    await expect(run(all, 500)).resolves.toHaveLength(6);
    const kept = await run(all, 500, [{ url: ad(2), title: 'Muster 2 wie gestern' }]);
    expect(kept.map((job) => job.title)).toContain('Muster 2 wie gestern');
    expect(kept).toHaveLength(7);
    // A single dead page never stops an employer, unless it is the whole list.
    await expect(run(table(row(1, 'Muster A'), row(2, 'Muster B')), 500)).resolves.toHaveLength(1);
    await expect(run(table(row(2, 'Muster B')), 500)).rejects.toThrow('1/1 vacancies could not be read');
    await expect(run(503, 410)).rejects.toThrow('503');
    await expect(run(table(row(1, 'Muster A'), '<tr class="alternative_0"><td>neu</td></tr>'), 410)).rejects.toThrow('1 vacancies read from 2 rows');
    // A vacancy row in a class nobody expected still counts.
    await expect(run(table(row(1, 'Muster A'), '<tr class="neu"><td>Muster B</td></tr>'), 410)).rejects.toThrow('1 vacancies read from 2 rows');
    await expect(run(table(row(1, 'Muster A'), '<tr><td>Muster B</td></tr>'), 410)).rejects.toThrow('1 vacancies read from 2 rows');
    const empty = await run('<html>Wartung</html>', 410);
    expect(empty).toHaveLength(0);
    expect(empty.discoveredCount).toBe(0);
    warn.mockRestore();
  });
});
