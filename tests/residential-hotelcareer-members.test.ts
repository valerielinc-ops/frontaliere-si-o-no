import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readResidentialPageStore } from '../scripts/lib/residential-page-store.mjs';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';
import { createResidentialRecordRuntime } from '../scripts/lib/hotelcareer-employer-page.mjs';
import { loadResidentialMembers } from '../scripts/residential/members.mjs';
import { recordMember, replayCrawl } from '../scripts/residential/page-store.mjs';
import { clearPoliteFetchStateForTests } from '../scripts/lib/prospector/polite-fetch.mjs';
import { crawlVereinaklostersForResidentialStore } from '../scripts/lib/vereinaklosters-job-parser.mjs';
import { crawlBlattersHotelForResidentialStore } from '../scripts/lib/blatters-hotel-job-parser.mjs';
import { crawlGasthofschuetzenChForResidentialStore, fetchAllGasthofschuetzenChJobs } from '../scripts/lib/gasthofschuetzen-ch-job-parser.mjs';
import { createResidentialStoreGate, setResidentialStoreGate } from '../scripts/lib/residential-store-gate.mjs';
import { crawlGraceForResidentialStore, fetchGraceEmployerPageZero } from '../scripts/update-grace-jobs.mjs';

const fixture = (name: string) => fs.readFileSync(new URL(`./fixtures/hotelcareer/${name}`, import.meta.url), 'utf8');
const VEREINA_PAGE = fixture('hotel-vereina-52746-no-vacancy.html');
const GRACE_PAGE = fixture('grace-la-margna-st-moritz-120155-no-vacancy.html');
const GRACE_URL = 'https://www.hotelcareer.com/jobs/grace-la-margna-st-moritz-120155';
const HOTELJOB_URL = 'https://hoteljob.ch/company/grace-la-margna-st-moritz';
// What Hoteljob serves for an employer without vacancy (and for an unknown slug): a Next.js error shell.
const HOTELJOB_NO_RECORDS = '<html><body><script id="__NEXT_DATA__" type="application/json">'
  + JSON.stringify({ props: { pageProps: { data: { status: 404, statusText: 'No records found' } } } }) + '</script></body></html>';
// Blatter's own page in the same empty state: the vereina fixture re-pointed at Blatter's employer path.
const BLATTER_PAGE = VEREINA_PAGE.replaceAll('hotel-vereina-52746', 'blatter-s-hotel-arosa-4340');
const VEREINA_URL = 'https://www.hotelcareer.ch/jobs/hotel-vereina-52746';
const BLATTER_URL = 'https://www.hotelcareer.ch/jobs/blatter-s-hotel-arosa-4340?intcid=autosuggest-company-4340';
// The 1.9 KB 200 shell GCP egress receives from Hotelcareer instead of the employer page.
const CHALLENGE_SHELL = '<html><head><title>Challenge Validation</title></head><body>Just a moment...</body></html>';

type Member = { member: string; family: string; hosts: string[]; crawl: { module: string; export: string }; sparse?: string[]; maxRequests?: number };
const members = () => loadResidentialMembers() as Member[];
const entryOf = (name: string) => members().find((candidate) => candidate.member === name) as Member;

let dir: string;
let requests: string[];
let serve: (url: string) => Response;

const page = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } });
const realFetch = (async (input: string) => { requests.push(String(input)); return serve(String(input)); }) as never;
const noWait = { minIntervalMs: 0, sleep: async () => {}, realFetch };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotelcareer-residential-'));
  requests = [];
  // robots and per-host pacing are per process: each test starts like a fresh recorder run
  clearPoliteFetchStateForTests();
  serve = (url) => {
    if (url.endsWith('/robots.txt')) return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
    if (url === VEREINA_URL) return page(VEREINA_PAGE);
    if (url === BLATTER_URL) return page(BLATTER_PAGE);
    if (url === GRACE_URL) return page(GRACE_PAGE);
    if (url === HOTELJOB_URL) return page(HOTELJOB_NO_RECORDS);
    return new Response('?', { status: 404, headers: { 'content-type': 'text/html' } });
  };
  vi.stubGlobal('fetch', async () => { throw new Error('the crawl must go through the recorder'); });
});

afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('registry rows for the Hotelcareer members', () => {
  it.each([
    ['vereinaklosters', 'crawlVereinaklostersForResidentialStore', ['hotelcareer.ch', 'local-job.ch']],
    ['blatters-hotel', 'crawlBlattersHotelForResidentialStore', ['hotelcareer.ch']],
    // the employer's own site proves the address of the workplace
    ['gasthofschuetzen-ch', 'crawlGasthofschuetzenChForResidentialStore', ['hotelcareer.ch', 'gasthofschuetzen.ch']],
  ])('%s is an http member whose crawl export exists and whose hosts are only its own sources', async (name, exportName, hosts) => {
    const entry = entryOf(name);
    expect(entry.family).toBe('http');
    expect(entry.hosts).toEqual(hosts);
    expect(entry.crawl.export).toBe(exportName);
    const mod = await import(`../${entry.crawl.module}`);
    expect(typeof mod[exportName]).toBe('function');
    expect(entry.maxRequests).toBeLessThanOrEqual(100);
    // the spec the crawl loads at run time must be in the Mac's sparse checkout
    expect(entry.sparse).toContain(`/data/prospector/crawlers/${name}.json`);
    expect(fs.existsSync(new URL(`../data/prospector/crawlers/${name}.json`, import.meta.url))).toBe(true);
  });
});

describe('recording the Hotelcareer employer pages from a residential IP', () => {
  it.each([
    ['vereinaklosters', crawlVereinaklostersForResidentialStore, VEREINA_URL],
    ['blatters-hotel', crawlBlattersHotelForResidentialStore, BLATTER_URL],
  ])('%s: a clean employer page makes a complete store and the VM replay finds the source-proven zero with no network', async (name, crawlFn, seed) => {
    let result: unknown;
    const crawl = async () => { result = await crawlFn(); return result as unknown[]; };
    const recorded = await recordMember({ entry: entryOf(name) as never, crawl, stageDir: dir, ...noWait });
    expect(recorded).toMatchObject({ complete: true, stop: null, crawlError: null, jobs: 0 });
    expect(isAuthoritativeEmptySnapshot(result as never)).toBe(true);
    expect(requests).toContain(seed);
    // no third-party proxy and no browser rescue were attempted while recording
    expect(requests.filter((url) => !/^https:\/\/www\.hotelcareer\.ch\//.test(url))).toEqual([]);
    expect(Object.keys(recorded.recorder.foreignHosts)).toEqual([]);
    const store = await readResidentialPageStore({ member: name, dir });
    expect(store).toMatchObject({ complete: true, family: 'http' });

    requests.length = 0;
    let replayed: unknown;
    const replay = await replayCrawl({ entry: entryOf(name) as never, stageDir: dir, crawl: async () => { replayed = await crawlFn(); return replayed as unknown[]; } });
    expect(replay).toMatchObject({ misses: 0, networkAttempts: 0, jobs: 0, error: null });
    expect(replay.hits).toBeGreaterThanOrEqual(1);
    expect(isAuthoritativeEmptySnapshot(replayed as never)).toBe(true);
    expect(requests).toEqual([]);
  });

  it.each([
    ['vereinaklosters', crawlVereinaklostersForResidentialStore, VEREINA_URL],
    ['blatters-hotel', crawlBlattersHotelForResidentialStore, BLATTER_URL],
  ])('%s: a challenge shell is a recording failure, never sealed as the employer page and never sent to Jina', async (name, crawlFn, seed) => {
    serve = (url) => (url === seed ? page(CHALLENGE_SHELL) : new Response('x', { status: 404, headers: { 'content-type': 'text/html' } }));
    const recorded = await recordMember({ entry: entryOf(name) as never, crawl: crawlFn as never, stageDir: dir, ...noWait });
    expect(recorded.complete).toBe(false);
    // the prospector refuses the challenge itself; the runtime guard is the second line (see createResidentialRecordRuntime)
    expect(recorded.crawlError).toMatch(/not served cleanly|Prospector fetch failed/);
    expect(requests.some((url) => /jina/i.test(url))).toBe(false);
    expect(Object.keys(recorded.recorder.foreignHosts)).toEqual([]);
  });
});

describe('gasthofschuetzen-ch: vacancies recorded on the Mac, read on the VM', () => {
  const EMPLOYER_PATH = '/jobs/gasthof-zum-sch%C3%BCtzen-ag-75678';
  const EMPLOYER_URL = `https://www.hotelcareer.ch${EMPLOYER_PATH}`;
  const VACANCIES = [['chef-de-partie-1000001', 'Chef de Partie'], ['koch-1000002', 'Koch im Restaurant']];
  // Blatter's live vacancy page re-pointed at this employer, with one list row per vacancy.
  const ONE_VACANCY = fixture('blatter-s-hotel-arosa-4340-one-vacancy.html').replaceAll('blatter-s-hotel-arosa-4340', 'gasthof-zum-sch%C3%BCtzen-ag-75678');
  const LIST = /(<ul class="resultlist"[^>]*>)[\s\S]*?(<\/ul>\s*<\/div>\s*<\/div>)/;
  const EMPLOYER_PAGE = ONE_VACANCY.replace(LIST, (_all, open, close) => open
    + VACANCIES.map(([slug, title]) => `<li class="clearfix"><a href="${EMPLOYER_PATH}/${slug}?rltr=comp" class="main_link">${title}</a><ul><li class="location">Aarau</li></ul></li>`).join('')
    + close);
  const vacancyPage = (title: string) => `<html><head><title>${title}</title><script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org', '@type': 'JobPosting', title,
    datePosted: new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10),
    description: `${title}: ${Array.from({ length: 60 }, (_, index) => `Aufgabe${index}`).join(' ')}`,
    hiringOrganization: { '@type': 'Organization', name: 'Gasthof zum Schützen' },
    jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: 'Aarau', postalCode: '5000', addressRegion: 'AG', addressCountry: 'CH' } },
  })}</script></head><body><h1>${title}</h1></body></html>`;
  const serveSchuetzen = (url: string) => {
    if (url === EMPLOYER_URL) return page(EMPLOYER_PAGE);
    const vacancy = VACANCIES.find(([slug]) => url.startsWith(`${EMPLOYER_URL}/${slug}`));
    if (vacancy) return page(vacancyPage(vacancy[1]));
    if (url === 'https://gasthofschuetzen.ch/') return page('<html><body>Gasthof zum Schützen</body></html>');
    return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
  };
  const record = () => recordMember({
    entry: entryOf('gasthofschuetzen-ch') as never, crawl: crawlGasthofschuetzenChForResidentialStore as never, stageDir: dir, ...noWait,
  });

  afterEach(() => { setResidentialStoreGate(null); });

  it('records a complete store that the production crawl reads with no network', async () => {
    serve = serveSchuetzen;
    const recorded = await record();
    expect(recorded).toMatchObject({ complete: true, stop: null, crawlError: null, jobs: 2 });
    expect(Object.keys(recorded.recorder.foreignHosts)).toEqual([]);

    // The VM is another process, runs the normal crawl and gets nothing from the network.
    requests.length = 0;
    clearPoliteFetchStateForTests();
    const gate = createResidentialStoreGate({
      family: 'http', env: { JOBS_RESIDENTIAL_SNAPSHOT_DIR: dir, JOBS_HOUSEKEEPING_SCOPE: 'gasthofschuetzen-ch' }, registerExit: false, log: () => {},
    });
    setResidentialStoreGate(gate);
    const jobs = await fetchAllGasthofschuetzenChJobs() as Array<{ title: string; location: string; canton: string }>;
    expect(jobs.map((job) => job.title).sort()).toEqual(['Chef de Partie', 'Koch im Restaurant']);
    expect(jobs.every((job) => job.canton === 'AG')).toBe(true);
    expect(gate.counters).toMatchObject({ hits: recorded.requests, misses: 0 });
    expect(requests).toEqual([]);
  });

  it('a challenge shell is a recording failure, never sealed and never sent to Jina', async () => {
    serve = (url) => (url === EMPLOYER_URL ? page(CHALLENGE_SHELL) : serveSchuetzen(url));
    const recorded = await record();
    expect(recorded.complete).toBe(false);
    expect(recorded.crawlError).toMatch(/not served cleanly|Prospector fetch failed/);
    expect(requests.some((url) => /jina/i.test(url))).toBe(false);
    expect(Object.keys(recorded.recorder.foreignHosts)).toEqual([]);
  });

  it('a vacancy page answered with a challenge leaves the store incomplete', async () => {
    serve = (url) => (url.includes(VACANCIES[1][0]) ? page(CHALLENGE_SHELL) : serveSchuetzen(url));
    const recorded = await record();
    expect(recorded.complete).toBe(false);
    expect(recorded.crawlError).toMatch(/not served cleanly/);
  });
});

describe('createResidentialRecordRuntime', () => {
  it('turns the proxy and browser rescues off and reports page failures', () => {
    const record = createResidentialRecordRuntime();
    expect(record.runtime.disableWafProxy).toBe(true);
    expect(record.runtime.browserFetchImpl).toBeUndefined();
    expect(() => record.assertClean()).not.toThrow();
    record.runtime.onPageFetchFailed({ status: 200, url: 'https://www.hotelcareer.ch/x' });
    expect(() => record.assertClean()).toThrow(/1 page\(s\) not served cleanly.*200 https:\/\/www\.hotelcareer\.ch\/x/);
  });
});

describe('grace-la-margna: plain HTTP, no browser', () => {
  it('is an http member over its two plain sources, with no sparse extras', async () => {
    const entry = entryOf('grace-la-margna');
    expect(entry.family).toBe('http');
    expect(entry.hosts).toEqual(['hoteljob.ch', 'hotelcareer.com']);
    expect(entry.crawl).toEqual({ module: 'scripts/update-grace-jobs.mjs', export: 'crawlGraceForResidentialStore' });
    expect(entry.maxRequests).toBeLessThanOrEqual(100);
    expect(typeof (await import(`../${entry.crawl.module}`))[entry.crawl.export]).toBe('function');
  });

  it('Hoteljob without records + the English empty statement is a complete store and a source-proven zero, replayed with no network', async () => {
    let result: unknown;
    const crawl = async () => { result = await crawlGraceForResidentialStore(); return result as unknown[]; };
    const recorded = await recordMember({ entry: entryOf('grace-la-margna') as never, crawl, stageDir: dir, ...noWait });
    expect(recorded).toMatchObject({ complete: true, stop: null, crawlError: null, jobs: 0 });
    expect(isAuthoritativeEmptySnapshot(result as never)).toBe(true);
    expect(requests).toEqual([HOTELJOB_URL, GRACE_URL]);

    requests.length = 0;
    const replay = await replayCrawl({ entry: entryOf('grace-la-margna') as never, stageDir: dir, crawl: crawlGraceForResidentialStore as never });
    expect(replay).toMatchObject({ hits: 2, misses: 0, networkAttempts: 0, jobs: 0, error: null });
    expect(requests).toEqual([]);
  });

  it('a challenge shell on the employer page is a recording failure, never a zero', async () => {
    serve = (url) => (url === GRACE_URL ? page(CHALLENGE_SHELL) : url === HOTELJOB_URL ? page(HOTELJOB_NO_RECORDS) : new Response('x', { status: 404 }));
    const recorded = await recordMember({ entry: entryOf('grace-la-margna') as never, crawl: crawlGraceForResidentialStore as never, stageDir: dir, ...noWait });
    expect(recorded.complete).toBe(false);
    expect(recorded.crawlError).toMatch(/does not prove a zero/);
  });

  it('fetchGraceEmployerPageZero: proof for the empty page, null for a vacancy page, error on HTTP failure', async () => {
    const fetchOf = (status: number, body: string) => (async () => new Response(body, { status })) as never;
    await expect(fetchGraceEmployerPageZero({ fetchImpl: fetchOf(200, GRACE_PAGE) })).resolves.toMatchObject({ state: 'authoritative-empty' });
    const withVacancy = GRACE_PAGE.replace('<div class="footer">', '<a href="/jobs/grace-la-margna-st-moritz-120155/sommelier-3694182">Sommelier</a><div class="footer">');
    await expect(fetchGraceEmployerPageZero({ fetchImpl: fetchOf(200, withVacancy) })).resolves.toBeNull();
    await expect(fetchGraceEmployerPageZero({ fetchImpl: fetchOf(200, CHALLENGE_SHELL) })).resolves.toBeNull();
    await expect(fetchGraceEmployerPageZero({ fetchImpl: fetchOf(503, '') })).rejects.toThrow(/HTTP 503/);
  });
});
