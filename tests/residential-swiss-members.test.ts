/**
 * Members the Milan VM cannot read, moved from the Swiss fallback to the residential page-store: the Mac's recording
 * replays with no network, and a member served by the store is no longer an egress suspect (no Swiss rerun).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { egressSuspects, snapshotBaselines } from '../scripts/lib/crawler-egress-suspects.mjs';
import { fetchFachkraftSnapshot } from '../scripts/lib/fachkraft-job-parser.mjs';
import { fetchAllKsmlJobs } from '../scripts/lib/ksml-job-parser.mjs';
import { clearPoliteFetchStateForTests } from '../scripts/lib/prospector/polite-fetch.mjs';
import { createResidentialStoreGate, setResidentialStoreGate } from '../scripts/lib/residential-store-gate.mjs';
import { buildPageStoreEntry, readResidentialPageStore, writePageStoreFiles } from '../scripts/lib/residential-page-store.mjs';
import {
  crawlStadtspitalZuerichForResidentialStore,
  fetchAllStadtspitalZuerichJobs,
} from '../scripts/lib/stadtspital-zuerich-job-parser.mjs';
import { fetchAllVilleDeGeneveJobs, villeDeGeneveListingUrl } from '../scripts/lib/ville-de-geneve-job-parser.mjs';
import { loadResidentialMembers } from '../scripts/residential/members.mjs';
import { recordMember, replayCrawl } from '../scripts/residential/page-store.mjs';

type Entry = { member: string; family: string; hosts: string[]; crawl: { module: string; export: string }; maxRequests: number };
type Crawl = () => Promise<Array<Record<string, unknown>>>;
const entryOf = (name: string) => (loadResidentialMembers() as Entry[]).find((entry) => entry.member === name) as Entry;
const read = (file: string) => fs.readFileSync(new URL(file, import.meta.url), 'utf8');

// ---- KSML: public JSON index + one JSON per posting --------------------------------------------------------------
const KSML_API = 'https://www.bkd.apps.be.ch/ksml/ws/stellen';
const ksmlPosting = (id: number) => ({
  id,
  publikationsstatus: 'PUBLISHED',
  stellentitel: `Lehrperson Primarstufe ${id}`,
  organisation: { name: 'Beispielschule', plz: '3000', ort: 'Bern' },
  inseratesprache: 'D',
  arbeitspensum: { label: { de: 'Teilzeit' } },
  funktion: { label: { de: 'Lehrperson' } },
  aufgaben: 'Unterricht nach Lehrplan und individuelle Förderung im Klassenverband. Die Lehrperson bereitet wöchentlich abwechslungsreiche Lektionen vor und bespricht die Lernfortschritte regelmässig mit der Klasse und dem pädagogischen Team vor Ort.',
  wirBieten: 'Interessante Stelle mit Unterstützung durch ein kollegiales Team. Die Schule stellt Unterrichtsmaterial bereit und ermöglicht die Teilnahme an internen Fortbildungen sowie den Austausch mit Lehrpersonen aus anderen Klassen.',
});
const serveKsml = (url: string) => {
  if (url === KSML_API) return Response.json([{ id: 101 }, { id: 102 }]);
  const id = Number(url.slice(KSML_API.length + 1));
  return [101, 102].includes(id) ? Response.json(ksmlPosting(id)) : new Response('', { status: 404 });
};

// ---- Stadtspital Zürich: facet listing + JSON index of the city + one page per ad --------------------------------
const TILES = read('./__fixtures__/stadtspital-zuerich-listing.html');
const AD = read('./fixtures/stadt-zuerich-official-ad-gaertner.html');
const html = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
const cityIndex = (refs: string[]) => Response.json({
  results: refs.map((ref) => ({ tag: 'Job', href: `/jobs/de/stz-${ref}.html?q_type=jobs`, heading: `Ad ${ref}`, meta: ['Stadtspital Zürich'] })),
});
/** 49951 and 17521 are the fixture's two hospital tiles; 49867 belongs to another department. */
const serveCity = (refs: string[]) => (url: string) => {
  const target = new URL(url);
  if (target.pathname === '/search/') return html(target.searchParams.get('startrow') === '0' ? TILES : '<ul></ul>');
  if (target.pathname === '/stzh/search') return cityIndex(refs);
  const ref = /^\/jobs\/de\/stz-(\d+)\.html$/.exec(target.pathname)?.[1];
  return ref ? html(AD.replace(/51726/g, ref)) : new Response('', { status: 404 });
};

// ---- Ville de Genève: job table + one page per ad ---------------------------------------------------------------
const GENEVA_LISTING = read('./fixtures/ville-de-geneve/listing.html');
const GENEVA_AD = read('./fixtures/ville-de-geneve/detail.html');
const serveGeneva = (url: string) => {
  if (url === villeDeGeneveListingUrl(0)) return html(GENEVA_LISTING);
  return url.startsWith('https://www.geneve.ch/administration-municipale/offres-emploi/') ? html(GENEVA_AD) : new Response('', { status: 404 });
};

const MEMBERS: Array<[string, Crawl, Crawl, (url: string) => Response, number]> = [
  // member, crawl on the Mac, crawl on the VM, source, requests of a full run
  ['ksml', fetchAllKsmlJobs as Crawl, fetchAllKsmlJobs as Crawl, serveKsml, 3],
  ['stadtspital-zuerich', crawlStadtspitalZuerichForResidentialStore as Crawl, fetchAllStadtspitalZuerichJobs as Crawl, serveCity(['49951', '17521', '49867']), 4],
  ['ville-de-geneve', fetchAllVilleDeGeneveJobs as Crawl, fetchAllVilleDeGeneveJobs as Crawl, serveGeneva, 4], // robots.txt, the table and two ads
];

let dir: string;
let requests: string[];
const recorderFetch = (serve: (url: string) => Response) => (async (input: string) => {
  requests.push(String(input));
  return serve(String(input));
}) as never;
const noWait = { minIntervalMs: 0, sleep: async () => {} };
/** What Milan gets from these sites. */
const refusedFetch = async (input: unknown) => {
  requests.push(String(input));
  throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ETIMEDOUT' } });
};
const vmGate = (member: string) => createResidentialStoreGate({
  family: 'http', env: { JOBS_RESIDENTIAL_SNAPSHOT_DIR: dir, JOBS_HOUSEKEEPING_SCOPE: member }, registerExit: false, log: () => {},
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'residential-swiss-'));
  requests = [];
  clearPoliteFetchStateForTests();
  vi.stubGlobal('fetch', refusedFetch);
});

afterEach(() => {
  setResidentialStoreGate(null);
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('recording on the Mac, reading on the VM', () => {
  it.each(MEMBERS)('%s: a complete store, replayed with no network', async (name, recordCrawl, _vmCrawl, serve, total) => {
    const entry = entryOf(name);
    const mod = await import(`../${entry.crawl.module}`);
    expect(mod[entry.crawl.export]).toBe(recordCrawl);

    const recorded = await recordMember({ entry: entry as never, crawl: recordCrawl as never, stageDir: dir, realFetch: recorderFetch(serve), ...noWait });
    expect(recorded).toMatchObject({ complete: true, stop: null, crawlError: null, jobs: 2, requests: total });
    expect(recorded.recorder.foreignHosts).toEqual({});
    expect(await readResidentialPageStore({ member: name, dir })).toMatchObject({ complete: true, family: 'http' });

    expect(await replayCrawl({ entry: entry as never, stageDir: dir, crawl: recordCrawl as never }))
      .toMatchObject({ hits: total, misses: 0, networkAttempts: 0, jobs: 2, error: null });
  }, 30_000);

  it.each(MEMBERS)('%s: the VM crawl reads the store and sends nothing; the member is not an egress suspect', async (name, recordCrawl, vmCrawl, serve, total) => {
    await recordMember({ entry: entryOf(name) as never, crawl: recordCrawl as never, stageDir: dir, realFetch: recorderFetch(serve), ...noWait });

    const suspectsAfter = async () => {
      const root = path.join(dir, `wave-${Math.random()}`);
      const memberStateDir = path.join(root, 'state');
      const slice = path.join(root, `data/jobs/by-crawler/${name}.json`);
      const summary = path.join(root, `data/jobs-crawler-summaries/by-crawler/${name}.json`);
      for (const folder of [memberStateDir, path.dirname(slice), path.dirname(summary)]) fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(slice, JSON.stringify({ jobs: [{}, {}] }));
      fs.writeFileSync(summary, JSON.stringify({ generatedAt: 'before', parsed: 2 }));
      const members = [{ slug: name, crawlerId: name }];
      const baselines = snapshotBaselines(members, root);
      let status = '0';
      let log = '';
      try {
        const jobs = await vmCrawl();
        fs.writeFileSync(summary, JSON.stringify({ generatedAt: 'after', parsed: jobs.length, lastFetchOutcome: 'ok' }));
      } catch (error) {
        status = '1';
        log = `crawler failed: ${(error as Error).message}`;
      }
      fs.writeFileSync(path.join(memberStateDir, `${name}.status`), status);
      fs.writeFileSync(path.join(memberStateDir, `${name}.log`), log);
      return egressSuspects({ members, memberStateDir, workDir: root, baselines });
    };

    requests.length = 0;
    // The VM is another process: it has read no robots.txt yet.
    clearPoliteFetchStateForTests();
    const gate = vmGate(name);
    setResidentialStoreGate(gate);
    expect(await suspectsAfter()).toEqual([]);
    expect(gate.counters).toMatchObject({ hits: total, misses: 0 });
    expect(requests).toEqual([]);

    // The same member without the store is today's case: refused by the network, rerun from Switzerland.
    setResidentialStoreGate(null);
    expect(await suspectsAfter()).toEqual([{ slug: name, count: 0, refused: true }]);
    expect(requests.length).toBeGreaterThan(0);
  }, 30_000);
});

describe('stadtspital-zuerich: vacancy texts from the JSON index of the city', () => {
  const run = (serve: (url: string) => Response, options = {}) => {
    vi.stubGlobal('fetch', recorderFetch(serve));
    return fetchAllStadtspitalZuerichJobs(options) as Promise<Array<{ referenceNumber: string; description: string }>>;
  };
  const noBrowser = {
    fetchCurrentOfficialIndexPage: vi.fn(async () => ''),
    fetchCurrentDetailPage: vi.fn(async () => ({ html: '', descriptionHtml: '' })),
  };
  beforeEach(() => { vi.clearAllMocks(); });

  it('a tile the index does not list is not published and not chased through SuccessFactors or a browser', async () => {
    const jobs = await run(serveCity(['49951']), noBrowser);
    expect(jobs.map((job) => job.referenceNumber)).toEqual(['49951']);
    expect(jobs[0].description).toContain('Aufgaben');
    expect(requests.filter((url) => /successfactors|job-detailseite|jobsearch/.test(url))).toEqual([]);
    expect(noBrowser.fetchCurrentOfficialIndexPage).not.toHaveBeenCalled();
    expect(noBrowser.fetchCurrentDetailPage).not.toHaveBeenCalled();
  });

  it('a listed ad whose page gives no text goes through the older chain, alone', async () => {
    const city = serveCity(['49951', '17521']);
    const serve = (url: string) => (url.endsWith('/jobs/de/stz-17521.html') ? new Response('', { status: 404 })
      : url.includes('job-detailseite.17521') ? html(AD.replace(/51726/g, '17521')) : city(url));
    const jobs = await run(serve, noBrowser);
    expect(jobs.map((job) => job.referenceNumber).sort()).toEqual(['17521', '49951']);
    expect(requests.some((url) => url.includes('job-detailseite.49951'))).toBe(false);
  }, 30_000);

  it('on the Mac an index that does not answer fails the recording instead of opening a browser', async () => {
    const serve = (url: string) => (url.includes('/stzh/search') ? new Response('', { status: 404 }) : serveCity([])(url));
    const recorded = await recordMember({
      entry: entryOf('stadtspital-zuerich') as never, crawl: crawlStadtspitalZuerichForResidentialStore as never, stageDir: dir, realFetch: recorderFetch(serve), ...noWait,
    });
    expect(recorded.complete).toBe(false);
    expect(recorded.crawlError).toMatch(/plain HTTP only/);
  });
});

describe('fachkraft: re-reading a cached posting', () => {
  const LISTING = 'https://www.fachkraft.ch/stellen/';
  const DETAIL = 'https://www.fachkraft.ch/stellen/polymechaniker-in-luzern-123/';
  const listing = `<div data-count="1"><ul><li class="ff-job-entry" data-canton="LU"><a href="${DETAIL}">Polymechaniker/in</a>
    <p class="ff-job-entry__description">Teaser</p><div class="ff-job-entry__region">Region: Luzern</div></li></ul></div>`;

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Polymechaniker/in', datePosted: '2026-12-01',
    description: Array.from({ length: 55 }, (_, index) => `neu${index}`).join(' '),
    jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: 'Luzern', addressRegion: 'LU', addressCountry: 'CH' } },
  });
  const detail = `<html><head><script type="application/ld+json">${jsonLd}</script></head></html>`;

  it('reads the recorded page without a request to the site', async () => {
    writePageStoreFiles({
      stageDir: dir, member: 'stellentreff', family: 'http', fetchedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), complete: true,
      entries: [['https://www.fachkraft.ch/robots.txt', ''], [LISTING, listing], [DETAIL, detail]]
        .map(([url, text]) => buildPageStoreEntry({ url, status: 200, contentType: 'text/html', text })),
    } as never);
    // any member of the http family: the gate only needs one that is registered
    setResidentialStoreGate(vmGate('stellentreff'));
    const snapshot = await fetchFachkraftSnapshot({
      spec: { companyKey: 'fachkraft', companyName: 'fachkraft.ch GmbH', seedUrls: [LISTING] },
      retries: 0,
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      sleepImpl: async () => {},
      existingJobs: [{
        url: DETAIL, title: 'Polymechaniker/in', sourceLang: 'de', postingDateSource: 'reported', postedDate: '2026-12-01',
        description: Array.from({ length: 55 }, (_, index) => `wort${index}`).join(' '), location: 'Luzern', addressLocality: 'Luzern', addressRegion: 'LU', canton: 'LU', addressCountry: 'CH',
      }],
    } as never) as unknown as Array<{ description: string }> & { fachkraftSnapshot: { refreshed: number } };
    expect(snapshot).toHaveLength(1);
    expect(snapshot.fachkraftSnapshot.refreshed).toBe(1);
    expect(snapshot[0].description).toContain('neu1');
    expect(requests).toEqual([]);
  });
});
