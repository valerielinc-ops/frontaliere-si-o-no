// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fetchAllKantonAppenzellArJobs, kantonAppenzellArListingUrl } from '../scripts/lib/kanton-appenzell-ausserrhoden-job-parser.mjs';
import { jobPostingPage, pagesReader, place, SAMPLE_BODY } from './helpers/publicEmployerPages';

const ad = (id: number) => `${kantonAppenzellArListingUrl(1)}job/details/${id}`;
const tile = (id: number, title: string, town: string, min: number, max: number | '') => `<article class="job">
  <a id="${id}" href="job/details/${id}" target="_blank"><h3 class="jobtitle">${title}</h3><div class="location">${town}</div>
  <span class="workload-group"><span class="min workload-from">${min}</span><span class="range">-</span><span class="max workload-to">${max}</span><span class="percent">%</span></span></a></article>`;
const detail = (town: string) => `${jobPostingPage({
  datePosted: '2026-12-03',
  jobLocation: place({ addressLocality: town, postalCode: 'Musterhaus', streetAddress: 'Musterweg 2' }),
})}<div class="intro">${SAMPLE_BODY}</div>`;

describe('Kanton Appenzell Ausserrhoden', () => {
  it('follows the board’s pages and keeps place and workload', async () => {
    const jobs = await fetchAllKantonAppenzellArJobs({
      read: pagesReader({
        [kantonAppenzellArListingUrl(1)]: `${tile(11, 'Musterleitung', 'Herisau', 80, 100)}<a href="?page=2">2</a>`,
        [kantonAppenzellArListingUrl(2)]: tile(12, 'Musterassistenz', 'Trogen', 60, ''),
        [ad(11)]: detail('Herisau'),
        [ad(12)]: detail('Trogen'),
      }),
    });

    expect(jobs.map((job) => [job.location, job.canton, job.pensum])).toEqual([
      ['Herisau', 'AR', '80 - 100%'],
      ['Trogen', 'AR', '60%'],
    ]);
    expect(jobs[0]).toMatchObject({ company: 'Kanton Appenzell Ausserrhoden', streetAddress: 'Musterweg 2', postalCode: '', datePosted: '2026-12-03', url: ad(11) });
    expect(jobs[0]).not.toHaveProperty('validThrough');
  });

  it('follows the next page whatever path the link writes before the page number', async () => {
    const run = (link: string) => fetchAllKantonAppenzellArJobs({
      read: pagesReader({
        [kantonAppenzellArListingUrl(1)]: `${tile(11, 'Musterleitung', 'Herisau', 80, 100)}<li class="nextbtn" onclick="nextPage()"><a href="${link}">&gt;</a></li>`,
        [kantonAppenzellArListingUrl(2)]: `${tile(12, 'Musterassistenz', 'Trogen', 60, '')}<li class="links" onclick="toPage(1)"><a href="?page=1">1</a></li>`,
        [ad(11)]: detail('Herisau'),
        [ad(12)]: detail('Trogen'),
      }),
    });
    for (const link of ['/kanton-appenzell-ausserrhoden/?page=2', `${kantonAppenzellArListingUrl(1)}?page=2`, 'index.php?lang=de&amp;page=2']) {
      await expect(run(link)).resolves.toHaveLength(2);
    }
  });

  it('fails when the board has page navigation that does not name the next page', async () => {
    const run = (navigation: string) => fetchAllKantonAppenzellArJobs({
      read: pagesReader({
        [kantonAppenzellArListingUrl(1)]: `${tile(11, 'Musterleitung', 'Herisau', 80, 100)}${navigation}`,
        [ad(11)]: detail('Herisau'),
      }),
    });
    await expect(run('<li class="nextbtn" onclick="nextPage()"><a href="#">&gt;</a></li>')).rejects.toThrow('next page');
    await expect(run('<li class="links" onclick="toPage(2)"><a href="/seite/2">2</a></li>')).rejects.toThrow('next page');
    await expect(run('<li class="lastbtn"><a href="?page=5">&raquo;</a></li>')).rejects.toThrow('next page');
    await expect(run('<li class="nextbtn active"><a href="#">&gt;</a></li>')).rejects.toThrow('next page');
  });

  it('reads a switched-off «next» button as the last page', async () => {
    for (const state of ['hide', 'disabled']) {
      const jobs = await fetchAllKantonAppenzellArJobs({
        read: pagesReader({
          [kantonAppenzellArListingUrl(1)]: `${tile(11, 'Musterleitung', 'Herisau', 80, 100)}<li class="links active" onclick="toPage(1)"><a href="./">1</a></li>
            <li class="nextbtn ${state}" onclick="nextPage()"><a><i></i></a></li><li class="lastbtn ${state}" onclick="lastPage()"><a><i></i></a></li>`,
          [ad(11)]: detail('Herisau'),
        }),
      });
      expect(jobs).toHaveLength(1);
    }
  });

  it('stops with an error at the page cap', async () => {
    const read = async (url: string) => {
      const page = Number(new URL(url).searchParams.get('page') || 1);
      return { body: `${tile(page, 'Musterleitung', 'Herisau', 80, 100)}<a href="?page=${page + 1}">&gt;</a>` };
    };
    await expect(fetchAllKantonAppenzellArJobs({ read })).rejects.toThrow('more than 20 listing pages');
  });

  it('fails on an error or an empty linked page and proves nothing with an empty board', async () => {
    const run = (first: string | number, second: string | number = 404) => fetchAllKantonAppenzellArJobs({
      read: pagesReader({ [kantonAppenzellArListingUrl(1)]: first, [kantonAppenzellArListingUrl(2)]: second }),
    });
    const paged = `${tile(11, 'Musterleitung', 'Herisau', 80, 100)}<a href="?page=2">2</a>`;

    await expect(run(503)).rejects.toThrow('503');
    await expect(run(paged, '<html></html>')).rejects.toThrow('page 2 is empty');
    const empty = await run('<p>keine Stellen vorhanden</p>');
    expect(empty).toHaveLength(0);
    expect(empty.discoveredCount).toBe(0);
  });
});
