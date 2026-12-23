// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fetchAllStadtSchaffhausenJobs, stadtSchaffhausenListingUrl } from '../scripts/lib/stadt-schaffhausen-job-parser.mjs';
import { pagesReader, SAMPLE_BODY } from './helpers/publicEmployerPages';

const wordpress = (slug: string) => `https://jobs.stadt-schaffhausen.ch/jobs/${slug}/`;
const umantis = 'https://recruitingapp-2808.umantis.com/Vacancies/5003/Description/1?Reset=G&lang=ger';
const item = (url: string, title: string, workload: string) => `<a href="${url.replace('&', '&amp;')}" class="job-post" target="_blank">
  <h2>${title} <br><span class="show-percent">(${workload})</span></h2></a>`;
const listing = (declared: number, ...items: string[]) => `<div class="result">Den Filterkriterien entsprechende Inserate: <span class="res">${declared}</span></div>${items.join('')}`;
// An unescaped quote in the body text, as the portal's converted markup emits it.
const wordpressAd = (town: string, description = 'Muster <span data-x="1">Text</span>', applyId = '') => `${applyId ? `<a href="https://recruitingapp-2808.umantis.com/Vacancies/${applyId}/Application/New/1">Bewerben</a>` : ''}<script type="application/ld+json">{
  "@type": "JobPosting",
  "description": "${description}",
  "datePosted": "07.12.2026",
  "validThrough": "07.01.2027",
  "jobLocation": { "address": { "addressLocality": "${town}", "addressRegion": "SH", "postalCode": "8212", "streetAddress": "Musterstrasse 4,," } }
}</script><div class="block lead">${SAMPLE_BODY}</div><div class="bg-beige">Werbung</div>`;

describe('Stadt Schaffhausen', () => {
  it('reads both pages and both ad templates, without publishing the page’s generated end date', async () => {
    const jobs = await fetchAllStadtSchaffhausenJobs({
      read: pagesReader({
        [stadtSchaffhausenListingUrl(1)]: listing(3, item(wordpress('muster-5001'), 'Musterbetreuung', '70–80 %'), item(wordpress('muster-5002-spitex-sh'), 'Musterpflege befristet', '100 %')),
        [stadtSchaffhausenListingUrl(2)]: listing(3, item(umantis, 'Mustermonteur/in', '80-100%')),
        [wordpress('muster-5001')]: wordpressAd('Neuhausen', undefined, '5001'),
        [wordpress('muster-5002-spitex-sh')]: wordpressAd('Schaffhausen', 'ohne Anführungszeichen', '5002'),
        [umantis]: `<p class="customdatablock" id="customdatablock_1">${SAMPLE_BODY}</p>`,
      }),
    });

    expect(jobs.map((job) => job.externalId)).toEqual(['5001', '5002', '5003']);
    expect(jobs[0]).toMatchObject({
      company: 'Stadt Schaffhausen', location: 'Neuhausen', canton: 'SH', streetAddress: 'Musterstrasse 4',
      pensumMin: 70, pensumMax: 80, datePosted: '2026-12-07',
    });
    expect(jobs[0].description).not.toContain('Werbung');
    expect(jobs[1]).toMatchObject({ contract: 'temporary', pensum: '100%' });
    expect(jobs[2]).toMatchObject({ location: 'Schaffhausen', postalCode: '8200', datePosted: '' });
    expect(jobs.every((job) => !('validThrough' in job))).toBe(true);
    expect(jobs.locationSources).toEqual({ ad: 2, fallback: 1 });
  });

  it('names a vacancy by the number its page applies with, else by the whole address segment', async () => {
    const slugs = ['lehre-2027', 'praktikum-2027', 'muster-5238-alterszentrum', 'kampagne-4583'];
    const jobs = await fetchAllStadtSchaffhausenJobs({
      read: pagesReader({
        [stadtSchaffhausenListingUrl(1)]: listing(4, ...slugs.map((slug) => item(wordpress(slug), `Muster ${slug}`, '50 %'))),
        [wordpress('lehre-2027')]: wordpressAd('Schaffhausen', 'x'),
        [wordpress('praktikum-2027')]: wordpressAd('Schaffhausen', 'x'),
        [wordpress('muster-5238-alterszentrum')]: wordpressAd('Schaffhausen', 'x', '5238'),
        // A campaign page applies with another vacancy's number.
        [wordpress('kampagne-4583')]: wordpressAd('Schaffhausen', 'x', '3754'),
      }),
    });

    expect(jobs.map((job) => job.externalId)).toEqual(['lehre-2027', 'praktikum-2027', '5238', 'kampagne-4583']);
    expect(new Set(jobs.map((job) => job.id)).size).toBe(4);
  });

  it('keeps percent-encoded characters out of the id', async () => {
    const jobs = await fetchAllStadtSchaffhausenJobs({
      read: pagesReader({
        [stadtSchaffhausenListingUrl(1)]: listing(1, item(wordpress('g%C3%A4rtner-in-2027'), 'Muster', '50 %')),
        [wordpress('g%C3%A4rtner-in-2027')]: wordpressAd('Schaffhausen', 'x'),
      }),
    });
    expect(jobs.map((job) => [job.externalId, job.id])).toEqual([['gartner-in-2027', 'stadt-schaffhausen-gartner-in-2027']]);
  });

  it('publishes SH POWER ads under the employer they declare, still as public sector', async () => {
    const block = `<p class="customdatablock" id="customdatablock_1">${SAMPLE_BODY}</p>`;
    const other = umantis.replace('5003', '5004');
    const jobs = await fetchAllStadtSchaffhausenJobs({
      read: pagesReader({
        [stadtSchaffhausenListingUrl(1)]: listing(2, item(umantis, 'Mustermonteur/in', '100%'), item(other, 'Musterkraft', '100%')),
        [umantis]: `<p>SH POWER ist das führende kommunale Energieversorgungsunternehmen in der Region.</p>${block}`,
        [other]: `<p>Die Stadt arbeitet mit SH POWER zusammen.</p>${block}`,
      }),
    });

    expect(jobs.map((job) => job.company)).toEqual(['SH POWER', 'Stadt Schaffhausen']);
    expect(jobs[0]).toMatchObject({ companyKey: 'stadt-schaffhausen', sector: 'Amministrazione Pubblica' });
  });

  it('fails on an error or a shorter list, so the stored jobs stay', async () => {
    const run = (first: string | number) => fetchAllStadtSchaffhausenJobs({
      read: pagesReader({ [stadtSchaffhausenListingUrl(1)]: first, [stadtSchaffhausenListingUrl(2)]: listing(24) }),
    });
    await expect(run(503)).rejects.toThrow('503');
    await expect(run('<html></html>')).rejects.toThrow('declared total');
    await expect(run(listing(24, item(wordpress('muster-5001'), 'Muster', '50 %')))).rejects.toThrow('incomplete');
  });
});
