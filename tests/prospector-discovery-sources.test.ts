import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearPoliteFetchStateForTests } from '../scripts/lib/prospector/polite-fetch.mjs';
import { careerPagesOnIndexPage, loadCursor, planCommonCrawlPages, sweepSwissCareerPages } from '../scripts/lib/prospector/sources/commoncrawl-careers.mjs';
import { fetchOsmBusinesses } from '../scripts/lib/prospector/sources/osm-overpass.mjs';
import { fetchSecoEmployers } from '../scripts/lib/prospector/sources/seco-jobroom.mjs';
import { loadSecoPageCursors, saveSecoPageCursors } from '../scripts/lib/prospector/sources/seco-page-cursors.mjs';

function response(url: string, status: number, body = '') {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: { get: () => null },
    body: { cancel: async () => {} },
    text: async () => body,
  } as any;
}

const lookupImpl = async () => [{ address: '93.184.216.34', family: 4 }];
const sleepImpl = async () => {};

describe('Prospector discovery source outcomes', () => {
  let dir = '';

  beforeEach(() => clearPoliteFetchStateForTests());
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  it('reports an HTTP failure from SECO instead of returning a healthy empty result', async () => {
    const result = await fetchSecoEmployers({
      cantons: ['TI'],
      fetchImpl: async (url) => response(String(url), 400, 'bad request'),
      lookupImpl,
      sleepImpl,
    });

    expect(result).toMatchObject({ employers: [], outcome: 'unavailable', errorCode: 'http_400', pagesRead: 0 });
  });

  it('drops numeric placeholders without a website and validates employer and application URLs', async () => {
    const row = (id: string, name: string, website: string, externalUrl: string) => ({
      id,
      jobAdvertisement: { jobContent: { company: { name, website }, externalUrl } },
    });
    const result = await fetchSecoEmployers({
      cantons: ['TI'],
      fetchImpl: async (url) => response(String(url), 200, JSON.stringify([
        row('a', '1234', 'http://192.0.2.1', 'https://apply.refline.ch/321/jobs'),
        row('b', '5432', 'example.test', 'mailto:office@example.test'),
        row('c', 'Example AG', 'https://localhost', 'https://apply.refline.ch/123/jobs?attempt=foo'),
      ])),
      lookupImpl,
      sleepImpl,
    });
    expect(result.employers).toMatchObject([
      { name: '5432', website: 'https://example.test/', applyHosts: [] },
      { name: 'Example AG', applyHosts: ['apply.refline.ch'], applyTenantPaths: ['apply.refline.ch/123'] },
    ]);
    expect(result.employers[1].website).toBeUndefined();
  });

  it('separates canonical ATS tenants and classifies PDF-only evidence as a signal', async () => {
    const result = await careerPagesOnIndexPage('test', 0, {
      fetchImpl: async (url) => response(String(url), 200, [
        'https://apply.refline.ch/123/jobs/opening?tracking=foo',
        'https://apply.refline.ch/456/jobs/opening',
        'https://apply.refline.ch/jobs/opening',
        'https://directory.test/careers.pdf?tracking=foo',
        'https://company.test/careers.pdf',
        'https://company.test/careers/jobs',
      ].map((value) => JSON.stringify({ url: value })).join('\n')),
      lookupImpl,
      sleepImpl,
    });
    expect(result.employers).toEqual([
      { host: 'refline.ch', tenantHost: 'apply.refline.ch/123', url: 'https://apply.refline.ch/123/' },
      { host: 'refline.ch', tenantHost: 'apply.refline.ch/456', url: 'https://apply.refline.ch/456/' },
      { host: 'directory.test', tenantHost: '', documentUrl: 'https://directory.test/careers.pdf' },
      { host: 'company.test', url: 'https://company.test/careers/jobs' },
    ]);
  });

  it('retains SECO results while marking a later page failure as partial', async () => {
    let pageCalls = 0;
    const row = {
      id: 'ad-example',
      jobAdvertisement: {
        jobContent: {
          company: { name: 'Example Sagl', city: 'Lugano' },
          jobDescriptions: [{ title: 'Techniker' }],
        },
      },
    };
    const result = await fetchSecoEmployers({
      cantons: ['TI'],
      pageSize: 1,
      maxPages: 2,
      fetchImpl: async (url) => {
        pageCalls++;
        return pageCalls === 1
          ? response(String(url), 200, JSON.stringify([row]))
          : response(String(url), 503, 'unavailable');
      },
      lookupImpl,
      sleepImpl,
    });

    expect(result).toMatchObject({ outcome: 'partial', errorCode: 'http_503', pagesRead: 1, adCount: 1 });
    expect(result.employers.map(({ name }) => name)).toEqual(['Example Sagl']);
  });

  it('resumes SECO after a stable ad ID when new ads shift the date-descending feed', async () => {
    const ad = (id: string, employer = id) => ({
      id,
      jobAdvertisement: {
        jobContent: {
          company: { name: employer, city: 'Lugano' },
          jobDescriptions: [{ title: 'Techniker' }],
        },
      },
    });
    const firstPages = new Map([[0, [ad('A')]], [1, [ad('B')]]]);
    const firstRun = await fetchSecoEmployers({
      cantons: ['TI'],
      pageSize: 1,
      maxPages: 1,
      fetchImpl: async (url) => {
        const page = Number(new URL(String(url)).searchParams.get('page'));
        return response(String(url), 200, JSON.stringify(firstPages.get(page) || []));
      },
      lookupImpl,
      sleepImpl,
    });

    expect(firstRun).toMatchObject({
      outcome: 'partial', errorCode: 'page_limit_reached', headId: 'A', nextAfterId: 'A', nextAfterPageHint: 0,
    });

    const secondPages = new Map([[0, [ad('X')]], [1, [ad('A')]], [2, [ad('B')]]]);
    const secondRunPages: number[] = [];
    const secondRun = await fetchSecoEmployers({
      cantons: ['TI'],
      headId: firstRun.headId,
      startAfterId: firstRun.nextAfterId,
      startPageHint: firstRun.nextAfterPageHint,
      pageSize: 1,
      maxPages: 1,
      fetchImpl: async (url) => {
        const page = Number(new URL(String(url)).searchParams.get('page'));
        secondRunPages.push(page);
        return response(String(url), 200, JSON.stringify(secondPages.get(page) || []));
      },
      lookupImpl,
      sleepImpl,
    });

    expect(secondRunPages).toEqual([0, 1, 2]);
    expect(secondRun.employers.map(({ name }) => name)).toEqual(['X', 'B']);
    expect(secondRun).toMatchObject({ outcome: 'partial', nextAfterId: 'B' });
  });

  it('advances a bounded SECO head scan across runs instead of stalling on its prefix', async () => {
    const ad = (id: string) => ({
      id,
      jobAdvertisement: { jobContent: { company: { name: id }, jobDescriptions: [] } },
    });
    const firstRun = await fetchSecoEmployers({
      cantons: ['TI'],
      pageSize: 1,
      maxPages: 1,
      fetchImpl: async (url) => {
        const page = Number(new URL(String(url)).searchParams.get('page'));
        return response(String(url), 200, JSON.stringify(page === 0 ? [ad('A')] : []));
      },
      lookupImpl,
      sleepImpl,
    });

    const secondRun = await fetchSecoEmployers({
      cantons: ['TI'],
      headId: firstRun.headId,
      startAfterId: firstRun.nextAfterId,
      startPageHint: firstRun.nextAfterPageHint,
      headSearchPages: 1,
      pageSize: 1,
      maxPages: 1,
      fetchImpl: async (url) => {
        const page = Number(new URL(String(url)).searchParams.get('page'));
        return response(String(url), 200, JSON.stringify([[ad('X')], [ad('A')]][page] || []));
      },
      lookupImpl,
      sleepImpl,
    });

    expect(secondRun).toMatchObject({
      outcome: 'partial', errorCode: 'head_cursor_not_found', headId: 'X', nextAfterId: 'X',
    });

    const thirdRun = await fetchSecoEmployers({
      cantons: ['TI'],
      headId: secondRun.headId,
      startAfterId: secondRun.nextAfterId,
      startPageHint: secondRun.nextAfterPageHint,
      pageSize: 1,
      maxPages: 2,
      fetchImpl: async (url) => {
        const page = Number(new URL(String(url)).searchParams.get('page'));
        return response(String(url), 200, JSON.stringify([[ad('X')], [ad('A')], [ad('B')]][page] || []));
      },
      lookupImpl,
      sleepImpl,
    });

    expect(thirdRun.employers.map(({ name }) => name)).toEqual(['A', 'B']);
  });

  it('preserves the last stable SECO head boundary across an all-malformed page', async () => {
    const ad = (id: string) => ({
      id,
      jobAdvertisement: { jobContent: { company: { name: id }, jobDescriptions: [] } },
    });
    const malformedAd = { jobAdvertisement: { jobContent: { company: { name: 'No stable ID' } } } };
    const firstRun = await fetchSecoEmployers({
      cantons: ['TI'],
      pageSize: 1,
      maxPages: 1,
      fetchImpl: async (url) => {
        const page = Number(new URL(String(url)).searchParams.get('page'));
        return response(String(url), 200, JSON.stringify(page === 0 ? [ad('A')] : []));
      },
      lookupImpl,
      sleepImpl,
    });

    const secondRun = await fetchSecoEmployers({
      cantons: ['TI'],
      headId: firstRun.headId,
      startAfterId: firstRun.nextAfterId,
      startPageHint: firstRun.nextAfterPageHint,
      headSearchPages: 2,
      pageSize: 1,
      maxPages: 1,
      fetchImpl: async (url) => {
        const page = Number(new URL(String(url)).searchParams.get('page'));
        return response(String(url), 200, JSON.stringify([[ad('X')], [malformedAd], [ad('A')]][page] || []));
      },
      lookupImpl,
      sleepImpl,
    });

    expect(secondRun).toMatchObject({
      outcome: 'partial', errorCode: 'head_cursor_not_found', headId: 'X', nextAfterId: 'X', nextAfterPageHint: 0,
    });

    const thirdRun = await fetchSecoEmployers({
      cantons: ['TI'],
      headId: secondRun.headId,
      startAfterId: secondRun.nextAfterId,
      startPageHint: secondRun.nextAfterPageHint,
      pageSize: 1,
      maxPages: 2,
      fetchImpl: async (url) => {
        const page = Number(new URL(String(url)).searchParams.get('page'));
        return response(String(url), 200, JSON.stringify([
          [ad('X')], [malformedAd], [ad('Y')], [ad('A')], [ad('B')],
        ][page] || []));
      },
      lookupImpl,
      sleepImpl,
    });

    expect(thirdRun.employers.map(({ name }) => name)).toEqual(['Y']);
    expect(thirdRun).toMatchObject({ outcome: 'partial', nextAfterId: 'Y', nextAfterPageHint: 2 });
  });

  it('skips an SECO row without an ID and advances to the next stable ad', async () => {
    const ad = (id: string) => ({
      id,
      jobAdvertisement: { jobContent: { company: { name: id }, jobDescriptions: [] } },
    });
    const result = await fetchSecoEmployers({
      cantons: ['TI'],
      pageSize: 3,
      maxPages: 1,
      fetchImpl: async (url) => response(String(url), 200, JSON.stringify([
        ad('A'),
        { jobAdvertisement: { jobContent: { company: { name: 'No stable ID' } } } },
        ad('B'),
      ])),
      lookupImpl,
      sleepImpl,
    });

    expect(result.outcome).toBe('partial');
    expect(result.employers.map(({ name }) => name)).toEqual(['A', 'B']);
    expect(result).toMatchObject({ headId: 'A', nextAfterId: 'B', nextAfterPageHint: 0 });
  });

  it('loads and saves per-canton SECO page cursors without sharing mutable defaults', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-seco-cursors-'));
    const cursorFile = path.join(dir, 'seco-page-cursors.json');
    expect(loadSecoPageCursors(cursorFile)).toEqual({ version: 2, updatedAt: null, cantons: {} });
    fs.writeFileSync(cursorFile, JSON.stringify({
      version: 1,
      updatedAt: null,
      cantons: { TI: { nextPage: 3, onlineSinceDays: 30, updatedAt: '2026-10-19T03:00:00.000Z' } },
    }));
    expect(loadSecoPageCursors(cursorFile)).toMatchObject({
      version: 2,
      cantons: { TI: { headId: null, afterId: null, afterPageHint: 0, onlineSinceDays: 30 } },
      updatedAt: null,
    });
    saveSecoPageCursors(loadSecoPageCursors(cursorFile), cursorFile);
    expect(JSON.parse(fs.readFileSync(cursorFile, 'utf8')).version).toBe(2);
    expect(loadSecoPageCursors(path.join(dir, 'other.json')).cantons).toEqual({});
  });

  it('marks SECO rows without an employer name as malformed source data', async () => {
    const result = await fetchSecoEmployers({
      cantons: ['TI'],
      pageSize: 2,
      fetchImpl: async (url) => response(String(url), 200, JSON.stringify([{
        id: 'ad-malformed-company',
        jobAdvertisement: { jobContent: { company: { name: ' ' }, jobDescriptions: [{ title: 'Tecnico' }] } },
      }])),
      lookupImpl,
      sleepImpl,
    });

    expect(result).toMatchObject({
      employers: [],
      adCount: 1,
      outcome: 'partial',
      errorCode: 'malformed_records',
    });
  });

  it('reports malformed Overpass responses instead of disguising them as zero employers', async () => {
    const result = await fetchOsmBusinesses('TI', {
      fetchImpl: async (url) => response(String(url), 200, '{bad json'),
      lookupImpl,
      sleepImpl,
    });

    expect(result).toEqual({ businesses: [], outcome: 'malformed', errorCode: 'malformed_json' });
  });

  it('classifies an all-malformed Overpass row set instead of reporting an empty census', async () => {
    const result = await fetchOsmBusinesses('TI', {
      fetchImpl: async (url) => response(String(url), 200, JSON.stringify({ elements: [{}, { tags: { name: 'No website' } }] })),
      lookupImpl,
      sleepImpl,
    });

    expect(result).toEqual({ businesses: [], outcome: 'malformed', errorCode: 'malformed_records' });
  });

  it('keeps valid Overpass businesses while marking malformed rows partial', async () => {
    const result = await fetchOsmBusinesses('TI', {
      fetchImpl: async (url) => response(String(url), 200, JSON.stringify({ elements: [
        { tags: { name: 'Example AG', website: 'https://example.ch' } },
        { tags: { name: 'Missing website' } },
      ] })),
      lookupImpl,
      sleepImpl,
    });

    expect(result).toMatchObject({
      outcome: 'partial',
      errorCode: 'malformed_records',
    });
    expect(result.businesses).toHaveLength(1);
  });

  it('discovers all website tags, deduplicates domains and rejects directory URLs', async () => {
    let requestBody = '';
    const result = await fetchOsmBusinesses('TI', {
      fetchImpl: async (url, init) => {
        requestBody = decodeURIComponent(String(init?.body || ''));
        return response(String(url), 200, JSON.stringify({ elements: [
          { tags: { name: 'Alpha', website: 'https://alpha.ch', url: 'https://jobs.ch' } },
          { tags: { name: 'Beta', 'contact:website': 'https://beta.ch' } },
          { tags: { name: 'Gamma', url: 'https://gamma.ch' } },
          { tags: { name: 'Duplicate', url: 'https://gamma.ch' } },
          { tags: { name: 'Directory', url: 'https://jobs.ch' } },
        ] }));
      },
      lookupImpl,
      sleepImpl,
    });
    expect(requestBody).toContain('["website"]');
    expect(requestBody).toContain('["contact:website"]');
    expect(requestBody).toContain('["url"]');
    expect(result.businesses.map((business) => business.domain)).toEqual(['alpha.ch', 'beta.ch', 'gamma.ch']);
    expect(result.outcome).toBe('complete');
  });

  it('does not query generic man_made features that include non-employers such as masts', async () => {
    let requestBody = '';
    await fetchOsmBusinesses('TI', {
      fetchImpl: async (url, init) => {
        requestBody = String(init?.body || '');
        return response(String(url), 200, '{"elements":[]}');
      },
      lookupImpl,
      sleepImpl,
    });

    expect(decodeURIComponent(requestBody)).not.toContain('man_made');
  });

  it('filters infrastructure before dedup and accepts a bare URL after blank primary tags', async () => {
    const result = await fetchOsmBusinesses('TI', {
      fetchImpl: async (url) => response(String(url), 200, JSON.stringify({ elements: [
        { tags: { name: 'Parking', website: 'venue.ch', amenity: 'parking' } },
        { tags: { name: 'Viewpoint', website: 'view.ch', tourism: 'viewpoint' } },
        { tags: { name: 'Tower', website: 'tower.ch', man_made: 'communications_tower' } },
        { tags: { name: 'Memorial', website: 'memorial.ch', historic: 'memorial' } },
        { tags: { name: 'Museum', website: ' ', 'contact:website': ' ', url: 'venue.ch', historic: 'monument', tourism: 'museum' } },
        { tags: { name: 'Cafe', website: 'cafe.ch', amenity: 'shelter;cafe' } },
        { tags: { name: 'Email', url: 'mailto:office@example.test' } },
        { tags: { name: 'IP', website: 'http://192.0.2.1' } },
        { tags: { name: 'No suffix', website: 'https://localhost' } },
      ] })),
      lookupImpl,
      sleepImpl,
    });
    expect(result.businesses.map((business) => business.domain)).toEqual(['venue.ch', 'cafe.ch']);
  });

  it('marks an Overpass response at its output cap as partial', async () => {
    const elements = ['Alpha AG', 'Beta AG'].map((name) => ({
      tags: { name, website: `https://${name.split(' ')[0].toLowerCase()}-ag.ch` },
    }));
    const result = await fetchOsmBusinesses('TI', {
      limit: 2,
      fetchImpl: async (url) => response(String(url), 200, JSON.stringify({ elements })),
      lookupImpl,
      sleepImpl,
    });

    expect(result).toMatchObject({
      businesses: expect.any(Array),
      outcome: 'partial',
      errorCode: 'partition_result_limit_reached',
    });
    expect(result.businesses).toHaveLength(2);
  });

  it('recovers a capped Overpass union through tag partitions and deduplicates employers', async () => {
    const row = (name: string, host: string, tag: string) => ({
      tags: { name, website: `https://${host}`, [tag]: 'yes' },
    });
    const initial = [row('Alpha AG', 'alpha.example', 'office'), row('Beta AG', 'beta.example', 'shop'), row('Epsilon AG', 'epsilon.example', 'amenity')];
    const queries: string[] = [];
    const result = await fetchOsmBusinesses('TI', {
      limit: 3,
      fetchImpl: async (url, init) => {
        const form = new URLSearchParams(String(init?.body || ''));
        const query = form.get('data') || '';
        const requestIndex = queries.length;
        queries.push(query);
        let elements = initial;
        if (requestIndex === 0) {
          elements = initial;
        } else if (query.includes('["office"]') && !query.includes('["shop"]')) {
          elements = [row('Alpha AG', 'alpha.example', 'office'), row('Gamma AG', 'gamma.example', 'office')];
        } else if (query.includes('["shop"]') && !query.includes('["amenity"]')) {
          elements = [row('Beta AG', 'beta.example', 'shop'), row('Delta AG', 'delta.example', 'shop')];
        } else if (query.includes('["healthcare"]') || query.includes('["tourism"]') || query.includes('["amenity"]')) {
          elements = [];
        }
        return response(String(url), 200, JSON.stringify({ elements }));
      },
      lookupImpl,
      sleepImpl,
    });

    expect(queries).toHaveLength(6);
    expect(result).toMatchObject({ outcome: 'complete', errorCode: null });
    expect(result.businesses.map(({ domain }) => domain).sort()).toEqual([
      'alpha.example', 'beta.example', 'delta.example', 'epsilon.example', 'gamma.example',
    ]);
  });

  it('splits an individually capped Overpass family into narrower name ranges', async () => {
    const row = (name: string, host: string) => ({ tags: { name, website: `https://${host}`, office: 'yes' } });
    const alpha = row('Alpha AG', 'alpha.example');
    const beta = row('Beta AG', 'beta.example');
    const gamma = row('Gamma AG', 'gamma.example');
    const delta = row('Delta AG', 'delta.example');
    let request = 0;
    const queries: string[] = [];
    const result = await fetchOsmBusinesses('ZH', {
      limit: 3,
      fetchImpl: async (url, init) => {
        const query = new URLSearchParams(String(init?.body || '')).get('data') || '';
        queries.push(query);
        const index = request++;
        let elements: any[] = [];
        const hasNamePartition = query.includes('["name"~"^') || query.includes('["name"!~"^');
        if (index === 0 || (query.includes('["website"]["office"]') && !query.includes('["shop"]') && !hasNamePartition)) {
          elements = [alpha, beta, gamma];
        } else if (query.includes('["name"~"^[A-M]",i]')) {
          elements = [alpha, beta, gamma];
        } else if (query.includes('["name"~"^[N-Z]",i]')) {
          elements = [delta];
        } else if (query.includes('["name"~"^[A-F]",i]')) {
          elements = [alpha, beta];
        } else if (query.includes('["name"~"^[G-M]",i]')) {
          elements = [gamma];
        }
        return response(String(url), 200, JSON.stringify({ elements }));
      },
      lookupImpl,
      sleepImpl,
    });

    expect(queries.length).toBeGreaterThan(8);
    expect(result).toMatchObject({ outcome: 'complete', errorCode: null });
    expect(result.businesses.map(({ domain }) => domain).sort()).toEqual([
      'alpha.example', 'beta.example', 'delta.example', 'gamma.example',
    ]);
  });

  it('marks an empty HTTP 200 Common Crawl page malformed instead of checkpointing it', async () => {
    const result = await careerPagesOnIndexPage('CC-MAIN-test', 7, {
      fetchImpl: async (url) => response(String(url), 200, '  \n'),
      lookupImpl,
      sleepImpl,
    });

    expect(result).toEqual({ employers: [], outcome: 'malformed', errorCode: 'empty_index_page' });
  });

  it('sweeps all 1,230 index pages once in 31 batches of 40', () => {
    const cursor: any = { collection: 'CC-MAIN-test', nextPage: 0, totalPages: 0, stride: 0, sweptPages: [], pendingPages: [] };
    const visited = new Set<number>();
    for (let run = 0; run < 31; run++) {
      const plan = planCommonCrawlPages(cursor, 1230, 40);
      for (const page of plan.pages) {
        expect(visited.has(page)).toBe(false);
        visited.add(page);
      }
      cursor.totalPages = 1230;
      cursor.stride = plan.stride;
      cursor.nextPage = plan.nextPage;
      cursor.sweptPages = [...visited];
      cursor.pendingPages = plan.pendingPages;
    }
    expect(visited.size).toBe(1230);
  });

  it('defaults direct Common Crawl sweeps to 40 pages', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-commoncrawl-default-'));
    const pageCalls: number[] = [];
    const result = await sweepSwissCareerPages({
      collection: 'CC-MAIN-test',
      persist: false,
      cursorFile: path.join(dir, 'cursor.json'),
      healthFile: path.join(dir, 'health.json'),
      fetchImpl: async (input: string | URL) => {
        const url = String(input);
        if (url.includes('showNumPages=true')) return response(url, 200, '{"pages":1230}');
        pageCalls.push(Number(new URL(url).searchParams.get('page')));
        return response(url, 200, '{"url":"https://example.ch/jobs/careers"}\n');
      },
      lookupImpl,
      sleepImpl,
    });

    expect(result.pagesRead).toHaveLength(40);
    expect(pageCalls).toHaveLength(40);
  });

  it('reserves at most half the batch for retries while unseen pages remain', () => {
    const plan = planCommonCrawlPages({
      collection: 'CC-MAIN-test', nextPage: 9, totalPages: 100, stride: 23,
      sweptPages: [0], pendingPages: [40, 70],
    }, 100, 3);

    expect(plan.pages[0]).toBe(40);
    expect(plan.pages).toHaveLength(3);
    expect(plan.pendingPages).toEqual([70]);
  });

  it('rotates persistent malformed retries while continuing to visit unseen Common Crawl pages', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-commoncrawl-rotation-'));
    const cursorFile = path.join(dir, 'cursor.json');
    const healthFile = path.join(dir, 'health.json');
    fs.writeFileSync(cursorFile, JSON.stringify({
      collection: 'CC-MAIN-test',
      nextPage: 0,
      totalPages: 8,
      stride: 1,
      sweptPages: [],
      pendingPages: [0, 1, 2, 3],
    }));
    const pageCalls: number[] = [];
    const fetchImpl = async (input: string | URL) => {
      const url = String(input);
      if (url.includes('showNumPages=true')) return response(url, 200, '{"pages":8}');
      const page = Number(new URL(url).searchParams.get('page'));
      pageCalls.push(page);
      return page < 4
        ? response(url, 200, 'malformed JSON row')
        : response(url, 200, '{"url":"https://example.ch/about"}\n');
    };
    const options = {
      collection: 'CC-MAIN-test',
      pages: 2,
      persist: true,
      cursorFile,
      healthFile,
      fetchImpl,
      lookupImpl,
      sleepImpl,
    };

    const first = await sweepSwissCareerPages(options);
    const cursorAfterFirst = loadCursor(cursorFile);
    const second = await sweepSwissCareerPages(options);
    const cursorAfterSecond = loadCursor(cursorFile);

    expect(first.failedPages.map(({ page }) => page)).toEqual([0]);
    expect(first.pagesRead).toHaveLength(1);
    expect(cursorAfterFirst.pendingPages).toEqual([1, 2, 3, 0]);
    expect(second.failedPages.map(({ page }) => page)).toEqual([1]);
    expect(second.pagesRead).toHaveLength(1);
    expect(cursorAfterSecond.pendingPages).toEqual([2, 3, 0, 1]);
    expect(pageCalls).toEqual([0, first.pagesRead[0], 1, second.pagesRead[0]]);
  });

  it('preserves a malformed Common Crawl cursor instead of resetting coverage', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-commoncrawl-cursor-'));
    const cursorFile = path.join(dir, 'cursor.json');
    fs.writeFileSync(cursorFile, '{bad json', 'utf8');

    expect(() => loadCursor(cursorFile)).toThrow(/Malformed Common Crawl cursor/);
    expect(fs.readFileSync(cursorFile, 'utf8')).toBe('{bad json');
  });

  it('retries a failed Common Crawl page and checkpoints only a complete read', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-commoncrawl-retry-'));
    const cursorFile = path.join(dir, 'cursor.json');
    const healthFile = path.join(dir, 'health.json');
    let pageAvailable = false;
    const fetchImpl = async (input: string | URL) => {
      const url = String(input);
      if (url.includes('showNumPages=true')) return response(url, 200, '{"pages":1}');
      if (!pageAvailable) return response(url, 503, 'temporarily unavailable');
      return response(url, 200, `${JSON.stringify({ url: 'https://example.ch/jobs/careers' })}\n`);
    };
    const options = {
      collection: 'CC-MAIN-test',
      pages: 1,
      persist: true,
      cursorFile,
      healthFile,
      fetchImpl,
      lookupImpl,
      sleepImpl,
    };

    const failed = await sweepSwissCareerPages(options);
    expect(failed).toMatchObject({ outcome: 'unavailable', pagesRead: [], failedPages: [{ page: 0, outcome: 'unavailable' }], coverageRate: 0 });
    expect(loadCursor(cursorFile).sweptPages).toEqual([]);

    pageAvailable = true;
    const recovered = await sweepSwissCareerPages(options);
    expect(recovered).toMatchObject({ outcome: 'complete', pagesRead: [0], failedPages: [], coverageRate: 1 });
    expect(recovered.employers).toEqual([{ host: 'example.ch', url: 'https://example.ch/jobs/careers' }]);
    expect(loadCursor(cursorFile).sweptPages).toEqual([0]);
  });

  it('continues the same Common Crawl collection from cached page count after a 504', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-commoncrawl-page-count-504-'));
    const cursorFile = path.join(dir, 'cursor.json');
    const healthFile = path.join(dir, 'health.json');
    fs.writeFileSync(cursorFile, JSON.stringify({
      collection: 'CC-MAIN-test',
      nextPage: 1,
      totalPages: 4,
      stride: 1,
      sweptPages: [0],
      pendingPages: [],
      collectionHistory: [],
    }));
    const pageCalls: number[] = [];
    const result = await sweepSwissCareerPages({
      collection: 'CC-MAIN-test',
      pages: 1,
      persist: true,
      cursorFile,
      healthFile,
      fetchImpl: async (input: string | URL) => {
        const url = String(input);
        if (url.includes('showNumPages=true')) return response(url, 504, 'gateway timeout');
        pageCalls.push(Number(new URL(url).searchParams.get('page')));
        return response(url, 200, '{"url":"https://example.ch/jobs/careers"}\n');
      },
      lookupImpl,
      sleepImpl,
    });

    expect(result).toMatchObject({
      collection: 'CC-MAIN-test',
      totalPages: 4,
      pagesRead: [1],
      failedPages: [],
      outcome: 'partial',
      errorCode: 'http_504',
      coverageRate: 0.5,
    });
    expect(pageCalls).toEqual([1]);
    expect(loadCursor(cursorFile)).toMatchObject({
      collection: 'CC-MAIN-test',
      totalPages: 4,
      sweptPages: [0, 1],
    });
    expect(JSON.parse(fs.readFileSync(healthFile, 'utf8'))).toMatchObject([{
      collection: 'CC-MAIN-test',
      totalPages: 4,
      pagesRead: 1,
      outcome: 'partial',
      errorCode: 'http_504',
    }]);
  });

  it('recovers a legacy cursor page count from same-collection health history after a 504', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-commoncrawl-legacy-page-count-504-'));
    const cursorFile = path.join(dir, 'cursor.json');
    const healthFile = path.join(dir, 'health.json');
    const now = Date.now();
    fs.writeFileSync(cursorFile, JSON.stringify({
      collection: 'CC-MAIN-test',
      nextPage: 0,
      sweptPages: [],
    }));
    fs.writeFileSync(healthFile, JSON.stringify([
      { at: new Date(now - 60_000).toISOString(), collection: 'CC-MAIN-test', totalPages: 1196, pagesRead: 20, employers: 139, outcome: 'partial' },
      { at: new Date(now).toISOString(), collection: 'CC-MAIN-test', totalPages: 0, pagesRead: 0, employers: 0, outcome: 'unavailable', errorCode: 'http_504' },
    ]));
    const pageCalls: number[] = [];
    const result = await sweepSwissCareerPages({
      collection: 'CC-MAIN-test',
      pages: 1,
      persist: true,
      cursorFile,
      healthFile,
      fetchImpl: async (input: string | URL) => {
        const url = String(input);
        if (url.includes('showNumPages=true')) return response(url, 504, 'gateway timeout');
        pageCalls.push(Number(new URL(url).searchParams.get('page')));
        return response(url, 200, '{"url":"https://example.ch/jobs/careers"}\n');
      },
      lookupImpl,
      sleepImpl,
    });
    const savedHealth = JSON.parse(fs.readFileSync(healthFile, 'utf8'));

    expect(result).toMatchObject({
      collection: 'CC-MAIN-test',
      totalPages: 1196,
      pagesRead: [0],
      failedPages: [],
      outcome: 'partial',
      errorCode: 'http_504',
    });
    expect(pageCalls).toEqual([0]);
    expect(loadCursor(cursorFile)).toMatchObject({
      collection: 'CC-MAIN-test',
      totalPages: 1196,
      sweptPages: [0],
    });
    expect(savedHealth.at(-1)).toMatchObject({
      collection: 'CC-MAIN-test',
      totalPages: 1196,
      pagesRead: 1,
      outcome: 'partial',
      errorCode: 'http_504',
    });
  });

  it('preserves the existing Common Crawl cursor when a new collection page count fails', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-commoncrawl-new-collection-count-'));
    const cursorFile = path.join(dir, 'cursor.json');
    const healthFile = path.join(dir, 'health.json');
    const existingCursor = {
      collection: 'CC-MAIN-old',
      nextPage: 3,
      totalPages: 8,
      stride: 3,
      sweptPages: [0, 3],
      pendingPages: [2],
      collectionHistory: [],
    };
    fs.writeFileSync(cursorFile, JSON.stringify(existingCursor));
    fs.writeFileSync(healthFile, JSON.stringify([
      { at: new Date(Date.now() - 60_000).toISOString(), collection: 'CC-MAIN-old', totalPages: 8, pagesRead: 2, employers: 3, outcome: 'partial' },
    ]));
    const pageCalls: number[] = [];
    const result = await sweepSwissCareerPages({
      collection: 'CC-MAIN-new',
      pages: 1,
      persist: true,
      cursorFile,
      healthFile,
      fetchImpl: async (input: string | URL) => {
        const url = String(input);
        if (url.includes('showNumPages=true')) return response(url, 504, 'gateway timeout');
        pageCalls.push(Number(new URL(url).searchParams.get('page')));
        return response(url, 200, '{"url":"https://example.ch/jobs/careers"}\n');
      },
      lookupImpl,
      sleepImpl,
    });

    expect(result).toMatchObject({
      collection: 'CC-MAIN-new',
      totalPages: 0,
      pagesRead: [],
      outcome: 'unavailable',
      errorCode: 'http_504',
    });
    expect(pageCalls).toEqual([]);
    expect(loadCursor(cursorFile)).toEqual(existingCursor);
  });

  it('continues the saved collection when latest-collection metadata is unavailable', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-commoncrawl-latest-504-'));
    const cursorFile = path.join(dir, 'cursor.json');
    const healthFile = path.join(dir, 'health.json');
    fs.writeFileSync(cursorFile, JSON.stringify({
      collection: 'CC-MAIN-saved',
      nextPage: 1,
      totalPages: 4,
      stride: 1,
      sweptPages: [0],
      pendingPages: [],
      collectionHistory: [],
    }));
    const pageCalls: number[] = [];
    const result = await sweepSwissCareerPages({
      pages: 1,
      persist: true,
      cursorFile,
      healthFile,
      fetchImpl: async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith('/collinfo.json') || url.includes('showNumPages=true')) return response(url, 504, 'gateway timeout');
        pageCalls.push(Number(new URL(url).searchParams.get('page')));
        return response(url, 200, '{"url":"https://example.ch/jobs/careers"}\n');
      },
      lookupImpl,
      sleepImpl,
    });

    expect(result).toMatchObject({
      collection: 'CC-MAIN-saved',
      totalPages: 4,
      pagesRead: [1],
      outcome: 'partial',
      errorCode: 'http_504',
      coverageRate: 0.5,
    });
    expect(pageCalls).toEqual([1]);
    expect(loadCursor(cursorFile).sweptPages).toEqual([0, 1]);
    expect(JSON.parse(fs.readFileSync(healthFile, 'utf8'))).toMatchObject([{ outcome: 'partial', errorCode: 'http_504' }]);
  });

  it('does not write Common Crawl cursor or health state when persistence is disabled', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-commoncrawl-dry-run-'));
    const cursorFile = path.join(dir, 'cursor.json');
    const healthFile = path.join(dir, 'health.json');
    await sweepSwissCareerPages({
      collection: 'CC-MAIN-test',
      pages: 1,
      persist: false,
      cursorFile,
      healthFile,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes('showNumPages=true')) return response(url, 200, '{"pages":1}');
        return response(url, 200, '{"url":"https://example.ch/jobs/careers"}\n');
      },
      lookupImpl,
      sleepImpl,
    });

    expect(fs.existsSync(cursorFile)).toBe(false);
    expect(fs.existsSync(healthFile)).toBe(false);
  });
});
