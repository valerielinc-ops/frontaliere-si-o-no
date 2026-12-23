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
const wordpressAd = (town: string, description = 'Muster <span data-x="1">Text</span>') => `<script type="application/ld+json">{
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
        [wordpress('muster-5001')]: wordpressAd('Neuhausen'),
        [wordpress('muster-5002-spitex-sh')]: wordpressAd('Schaffhausen', 'ohne Anführungszeichen'),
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

  it('fails on an error or a shorter list, so the stored jobs stay', async () => {
    const run = (first: string | number) => fetchAllStadtSchaffhausenJobs({
      read: pagesReader({ [stadtSchaffhausenListingUrl(1)]: first, [stadtSchaffhausenListingUrl(2)]: listing(24) }),
    });
    await expect(run(503)).rejects.toThrow('503');
    await expect(run('<html></html>')).rejects.toThrow('declared total');
    await expect(run(listing(24, item(wordpress('muster-5001'), 'Muster', '50 %')))).rejects.toThrow('incomplete');
  });
});
