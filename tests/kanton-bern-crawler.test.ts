// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fetchAllKantonBernJobs, kantonBernListingUrl } from '../scripts/lib/kanton-bern-job-parser.mjs';
import { resolvePublicWorkplace } from '../scripts/lib/public-employer-source.mjs';
import { jobPostingPage, pagesReader, place } from './helpers/publicEmployerPages';

const ad = (slug: string) => `https://www.jobs.apps.be.ch/offene-stellen/${slug}/00000000-0000-0000-0000-${slug}`;
const tile = (url: string, title: string, organisation: string) => `<li><a class="job" href="${url}" title="${title}">
  <h5>${title}</h5><div class="job-meta"><div class="organisation"><span id="level1" class="inst-parent">${organisation}</span></div>
  <div class="location"><span>Bern</span></div></div></a></li>`;
const listing = (declared: number, ...tiles: string[]) => `<b>${declared}</b> Treffer<ul>${tiles.join('')}</ul>`;

describe('Kanton Bern', () => {
  it('reads every listing page, leaves the other employers out and keeps the ad’s place, workload and deadline', async () => {
    const jobs = await fetchAllKantonBernJobs({
      read: pagesReader({
        [kantonBernListingUrl(0)]: listing(4,
          tile(ad('a'), 'Sachbearbeiter/in Muster 60 - 80 %', 'Finanzdirektion'),
          tile(ad('b'), 'Dozent/in Muster 50 %', 'Berner Fachhochschule')),
        [kantonBernListingUrl(250)]: listing(4,
          tile('https://jobs.unibe.ch/offene-stellen/x/1', 'Assistenz Muster', 'Universität Bern'),
          tile(ad('c'), 'Stage Muster, 100 - 80 %', 'Direktion für Inneres und Justiz')),
        [ad('a')]: jobPostingPage({
          datePosted: '2026-12-01',
          validThrough: '2027-01-15',
          jobLocation: place({ addressLocality: 'Biel', addressRegion: 'Bern', postalCode: '2501', streetAddress: 'Musterstrasse 1' }),
        }),
        [ad('c')]: jobPostingPage({ datePosted: '2026-12-02' }),
      }),
    });

    expect(jobs.map((job) => job.url)).toEqual([ad('a'), ad('c')]);
    expect(jobs.discoveredCount).toBe(2);
    expect(jobs[0]).toMatchObject({
      company: 'Kanton Bern', companyKey: 'kanton-bern', location: 'Biel', canton: 'BE', postalCode: '2501',
      streetAddress: 'Musterstrasse 1', pensumMin: 60, pensumMax: 80, employmentType: 'PART_TIME',
      datePosted: '2026-12-01', validThrough: '2027-01-15', sector: 'Amministrazione Pubblica', sourceLang: 'de',
    });
    expect(jobs[1].location).toBe('Bern');
    expect(jobs[1]).not.toHaveProperty('validThrough');
    expect(jobs[1]).toMatchObject({ pensumMin: 80, pensumMax: 100 });
  });

  it('fails instead of returning a shorter board, so the stored jobs stay', async () => {
    const run = (page: string | number) => fetchAllKantonBernJobs({
      read: pagesReader({ [kantonBernListingUrl(0)]: page, [kantonBernListingUrl(250)]: listing(9) }),
    });
    await expect(run(503)).rejects.toThrow('503');
    await expect(run('<html>Wartung</html>')).rejects.toThrow('declared total');
    await expect(run(listing(9, tile(ad('a'), 'Muster', 'Finanzdirektion')))).rejects.toThrow('incomplete');
  });

  it('takes the canton the source states over a namesake municipality', () => {
    expect(resolvePublicWorkplace({ locality: 'Biel' }, { canton: 'BE' })).toMatchObject({ canton: 'BE' });
    expect(resolvePublicWorkplace({ locality: 'Le Landeron', addressRegion: 'Bern', postalCode: '2525' }, { canton: 'BE' })).toMatchObject({ canton: 'NE' });
    expect(resolvePublicWorkplace({ locality: 'Berne-Bümpliz' }, { canton: 'BE' })).toMatchObject({ locality: 'Berne', canton: 'BE' });
    expect(resolvePublicWorkplace({ locality: 'Biel VS' }, { canton: 'BE' })).toMatchObject({ canton: 'VS' });
    expect(resolvePublicWorkplace({ locality: 'Diverse Standorte' }, { canton: 'BE' })).toEqual({ kind: 'none' });
    expect(resolvePublicWorkplace({ locality: 'Konstanz', addressCountry: 'DE' }, { canton: 'BE' })).toEqual({ kind: 'foreign' });
    expect(resolvePublicWorkplace({ locality: 'Nirgendwo' }, { canton: 'BE' })).toEqual({ kind: 'unresolved' });
  });
});
