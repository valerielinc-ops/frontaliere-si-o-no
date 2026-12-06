import { afterEach, expect, it, vi } from 'vitest';
import { fetchAllOphtalmiqueJobs } from '../scripts/lib/ophtalmique-job-parser.mjs';
const now = new Date();
const past = new Date(now.getTime() - 7 * 86400000).toISOString();
const future = new Date(now.getTime() + 7 * 86400000).toISOString();
const body = 'La clinique propose une collaboration professionnelle pour accompagner les patients avec notre équipe de soins. '.repeat(7);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it.each([['reported',past,past],['missing',undefined,''],['invalid','bad',''],['future',future,''],['invalidcalendar',`${now.getUTCFullYear()-1}-02-30`,'']] as const)('Ophtalmique %s through actual eRecruit fetch and producer', async (_name, raw, expected) => {
  const transport = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    return new Response(url.includes('rss') ? '<item><JobID>42</JobID><link>https://emploi.ophtalmique.ch/?page=advertisement_display&amp;id=42</link></item>' : `<script type="application/ld+json">${JSON.stringify({'@type':'JobPosting',datePosted:raw,validThrough:past,dateCreated:past})}</script><div class="title-container"><h2>Infirmier</h2></div><div id="advert">${body}</div></main>`, {status:200});
  });
  vi.stubGlobal('fetch',transport);
  const jobs = await fetchAllOphtalmiqueJobs(); expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({postedDate:expected,datePosted:expected,postingDateSource:expected?'reported':'unknown'});
  expect(jobs[0].description).toContain('collaboration professionnelle'); expect(jobs[0].applyUrl).toContain('id=42'); expect(jobs[0].id).toBeTruthy();expect(jobs[0].slug).toBeTruthy();
  expect(transport).toHaveBeenCalledTimes(2);
});

it('recovers an eRecruit RSS connection failure through clean Jina egress', async () => {
  vi.stubEnv('JOBS_CRAWLER_RETRIES', '1');
  vi.stubEnv('JOBS_CRAWLER_RETRY_BASE_MS', '0');
  vi.stubEnv('JOBS_JINA_RETRIES', '0');
  vi.stubEnv('JOBS_JINA_RETRY_BASE_MS', '0');
  vi.stubEnv('JOBS_JINA_BREAKER_THRESHOLD', '0');

  const rssUrl = 'https://emploi.ophtalmique.ch/rss.php';
  const detailUrl = 'https://emploi.ophtalmique.ch/?page=advertisement_display&id=42';
  const rss = `<rss version="2.0"><channel><title>Hôpital ophtalmique</title><description>${'Offres de postes et informations sur les carrières de la Fondation Asile des aveugles. '.repeat(4)}</description><item><JobID>42</JobID><link>https://emploi.ophtalmique.ch/?page=advertisement_display&amp;id=42</link></item></channel></rss>`;
  const detail = `<div class="title-container"><h2>Infirmier</h2></div><div id="advert">${body}</div></main>`;
  let directRssAttempts = 0;
  const transport = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === rssUrl) {
      directRssAttempts += 1;
      throw Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('socket reset'), { code: 'ECONNRESET' }),
      });
    }
    if (url === `https://r.jina.ai/${rssUrl}`) return new Response(rss, { status: 200 });
    if (url === detailUrl) return new Response(detail, { status: 200 });
    throw new Error(`Unexpected eRecruit transport URL: ${url}; headers=${JSON.stringify(init?.headers)}`);
  });
  vi.stubGlobal('fetch', transport);

  const jobs = await fetchAllOphtalmiqueJobs();

  expect(jobs).toHaveLength(1);
  expect(directRssAttempts).toBe(2);
  expect(transport.mock.calls.map(([input]) => String(input))).toEqual([
    rssUrl,
    rssUrl,
    `https://r.jina.ai/${rssUrl}`,
    detailUrl,
  ]);
  const directInit = transport.mock.calls[0]?.[1];
  expect(new Headers(directInit?.headers).get('accept')).toBe('application/rss+xml,application/xml,text/xml');
});
