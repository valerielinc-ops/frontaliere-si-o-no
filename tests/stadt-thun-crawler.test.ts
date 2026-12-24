// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { fetchAllStadtThunJobs, stadtThunListingUrl } from '../scripts/lib/stadt-thun-job-parser.mjs';
import { jobPostingPage, pagesReader, place, SAMPLE_BODY } from './helpers/publicEmployerPages';

const ad = (id: number) => `https://jobs.thun.ch/offene-stellen/muster/00000000-0000-0000-0000-00000000000${id}`;
const tile = (id: number, title: string) => `<a class="job job-${id}" href="${ad(id)}" title="${title}" target="_blank"><h2>${title}</h2></a>`;
const page = (tiles: string[], ...offsets: number[]) => `<div id="joblist">${tiles.join('')}</div>
  ${offsets.map((offset) => `<a onclick="sendPagination(${offset});return false;">${offset}</a>`).join('')}`;
const posting = (extra = '') => jobPostingPage({
  description: `<p>${SAMPLE_BODY}</p>${extra}<p>Kontakt</p><p>Auskünfte erteilt Max Muster, 033 000 00 00.</p>`,
  datePosted: '2026-12-01', validThrough: '2026-12-30', employmentType: 'PART_TIME',
  jobLocation: place({ addressLocality: 'Thun', addressRegion: 'Region Bern', postalCode: '3600' }),
});

describe('Stadt Thun', () => {
  it('reads every page of the list and only a deadline the ad states', async () => {
    const jobs = await fetchAllStadtThunJobs({
      read: pagesReader({
        [stadtThunListingUrl(0)]: page([tile(1, 'Mustersekretariat (40 - 60 %)')], 0, 250),
        [stadtThunListingUrl(250)]: page([tile(2, 'Musterunterhalt (40 %)')], 0, 250),
        [ad(1)]: posting(),
        [ad(2)]: posting('<p>Bewerbungsfrist: 15. Januar 2027</p>'),
      }),
    });

    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      company: 'Stadt Thun', location: 'Thun', canton: 'BE', postalCode: '3600',
      pensumMin: 40, pensumMax: 60, datePosted: '2026-12-01',
    });
    // `validThrough` is always the publication date plus 29 days: nobody declared it.
    expect(jobs[0]).not.toHaveProperty('validThrough');
    expect(jobs[1].validThrough).toBe('2027-01-15');
    expect(jobs[0].description).not.toMatch(/Max Muster|000 00 00|Kontakt/);
    expect(jobs.locationSources).toEqual({ ad: 2, fallback: 0 });
  });

  it('fails on an error, a changed page or an unreadable tile, so the stored jobs stay', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const run = (first: string | number) => fetchAllStadtThunJobs({
      read: pagesReader({ [stadtThunListingUrl(0)]: first, [stadtThunListingUrl(250)]: 503 }),
    });
    await expect(run(500)).rejects.toThrow('500');
    await expect(run('<html>Wartung</html>')).rejects.toThrow('without its job list');
    await expect(run(page(['<a class="job job-0" href="/relativ"><h2>x</h2></a>']))).rejects.toThrow('0 posts read from 1 tiles');
    await expect(run(page([tile(1, 'A')], 0, 250))).rejects.toThrow('503');
    // A pager that always offers one more page stops at the cap.
    const endless = fetchAllStadtThunJobs({
      read: async (url: string) => {
        const offset = Number(new URL(url).searchParams.get('offset'));
        return { ok: true, status: 200, url, body: page([tile(1, 'A')], offset + 250) };
      },
    });
    await expect(endless).rejects.toThrow('more than 20 listing pages');
    const empty = await run(page([]));
    expect(empty).toHaveLength(0);
    expect(empty.discoveredCount).toBe(0);
    warn.mockRestore();
  });
});
