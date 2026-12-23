import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  claimedTenantCoordinates,
  isUnnamedDiscoveryTenant,
  verifyDiscoveryTenant,
} from '../scripts/lib/prospector/discovery-tenants.mjs';
import { extractReflineListingCandidates, specListingExtractorFor } from '../scripts/lib/prospector/platform-extractors.mjs';
import { listingPathHints } from '../scripts/lib/prospector/platform-registry.mjs';
import { createSpecUrlPolicy } from '../scripts/lib/prospector/public-fetch-policy.mjs';
import { productionRuntimeOptionsFor } from '../scripts/lib/prospector/source-adapters.mjs';
import { loadCursor, sweepSwissCareerPages } from '../scripts/lib/prospector/sources/commoncrawl-careers.mjs';
import { collectSpecListingRows } from '../scripts/lib/prospector/spec-crawler.mjs';
import { synthesizeSpec } from '../scripts/lib/prospector/synthesize.mjs';
import { probeTenant } from '../scripts/lib/prospector/tenant-enum.mjs';
import { traceWithApplicationTenant } from '../scripts/lib/prospector/trace-candidate.mjs';

const row = (tenant: string, id: string, title: string) => `<tr class="even">
  <td class="position"><a href="https://apply.refline.ch/${tenant}/${id}/pub/1/index.html" target="_blank">${title}</a></td>
  <td class="workload">80%</td></tr>`;
const listing = (tenant: string, name = 'Gemeinde Musterwil', rows = row(tenant, '0154', 'Reinigungsfachperson')
  + row(tenant, '0155', 'Bademeister/in')) => `<html lang="de"><head><title>${name}</title>
  <script src="https://cdn.refline.ch/sbrowser/4.2.0/sbrowser.min.js"></script></head><body>
  <form action="https://apply.refline.ch/${tenant}/search.html?target=search" method="post">
  <table class="searchResult"><thead><tr><th class="position">Stellentitel</th></tr></thead><tbody>${rows}</tbody></table>
  <a href="https://apply.refline.ch/${tenant}/jobmail.html">Jobmail</a></form></body></html>`;

const registry = { platforms: {
  'refline.ch': {
    domain: 'refline.ch', status: 'confirmed', tenantShape: 'shared', hostSamples: ['apply.refline.ch'],
    pathHits: { '/700001': 129, '/700002': 129 },
  },
} } as any;
const coverage = { keys: new Set(), domains: new Set(), names: new Set(), hosts: new Set() };
const candidate = {
  key: 'tenant-123456@apply-refline-ch', status: 'new', sources: ['tenant:refline.ch'],
  tenantHost: 'apply.refline.ch/123456', platform: 'refline.ch', careersUrl: 'https://apply.refline.ch/123456/',
};

/** A tenant whose `/search.html` answers with the given page and everything else is a 404. */
const probeWith = (body: string, calls: string[] = [], status = 404) => (host: string, options: any) =>
  probeTenant(host, {
    ...options,
    fetcher: (async (url: string) => {
      calls.push(url);
      return url.endsWith('/search.html') && body
        ? { ok: true, status: 200, url, body }
        : { ok: false, status, url, body: '' };
    }) as any,
  });

describe('Refline tenants in the Common Crawl sweep', () => {
  let dir: string;
  let calls: string[];
  let archive: () => Response;
  const sweep = (extra: Record<string, unknown> = {}) => sweepSwissCareerPages({
    collection: 'CC-MAIN-test', pages: 5, persist: true, platforms: registry.platforms,
    cursorFile: path.join(dir, 'cursor.json'), healthFile: path.join(dir, 'health.json'),
    fetchImpl: async (input: string | URL) => {
      const url = String(input);
      if (url.includes('showNumPages=true')) return new Response('{"pages":100}');
      calls.push(url);
      return url.includes('url=apply.refline.ch/*')
        ? archive() : new Response('{"url":"https://example.ch/about"}\n');
    },
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    sleepImpl: async () => {},
    ...extra,
  } as any);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-tenants-'));
    calls = [];
    archive = () => new Response([
      'https://apply.refline.ch/123456/0154/pub/1',
      'https://apply.refline.ch/123456/search.html',
      'https://apply.refline.ch/654321/0001/pub/2/index.html',
      'https://apply.refline.ch/robots.txt',
      'https://other.refline.ch/999999/search.html',
    ].map((url) => JSON.stringify({ url })).join('\n'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('lists each tenant once, first, and inside the page budget', async () => {
    const result = await sweep();
    expect(calls).toHaveLength(5);
    expect(calls[0]).toContain('url=apply.refline.ch/*');
    expect(result.pagesRead).toHaveLength(4);
    expect(result.outcome).toBe('complete');
    expect(result.tenantArchive).toEqual({ outcome: 'complete', errorCode: null, tenants: 2 });
    expect(result.employers).toEqual([
      { host: 'refline.ch', tenantHost: 'apply.refline.ch/123456', url: 'https://apply.refline.ch/123456/' },
      { host: 'refline.ch', tenantHost: 'apply.refline.ch/654321', url: 'https://apply.refline.ch/654321/' },
    ]);
  });

  it('reads the tenants once per collection without restarting the page permutation', async () => {
    const first = await sweep();
    const stride = loadCursor(path.join(dir, 'cursor.json')).stride;
    calls = [];
    const second = await sweep();
    expect(second.tenantArchive).toBeNull();
    expect(calls).toHaveLength(5);
    expect(calls.some((url) => url.includes('apply.refline.ch'))).toBe(false);
    expect(loadCursor(path.join(dir, 'cursor.json')).stride).toBe(stride);
    expect(second.pagesRead.filter((page) => first.pagesRead.includes(page))).toEqual([]);
  });

  it('retries on the next run after an outage and reports it as partial', async () => {
    const ok = archive;
    archive = () => new Response('', { status: 504 });
    const failed = await sweep();
    expect(failed).toMatchObject({ outcome: 'partial', errorCode: 'tenant_archive_http_504', employers: [] });
    archive = ok;
    expect((await sweep()).tenantArchive).toMatchObject({ outcome: 'complete', tenants: 2 });
  });

  it('announces a truncated list once instead of rereading it on every run', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      archive = () => new Response(Array.from({ length: 15000 }, () => (
        '{"url":"https://apply.refline.ch/123456/search.html"}')).join('\n'));
      expect((await sweep()).tenantArchive).toEqual({ outcome: 'partial', errorCode: 'result_limit_reached', tenants: 1 });
      expect(warn.mock.calls.flat().join('\n')).toMatch(/::warning::.*troncato a 15000 righe, 1 tenant/);
      expect((await sweep()).tenantArchive).toBeNull();
    } finally { warn.mockRestore(); }
  });

  it('leaves the budget alone when the vendor is not confirmed or a single page is asked', async () => {
    expect((await sweep({ platforms: {} })).tenantArchive).toBeNull();
    expect((await sweep({ pages: 1 })).tenantArchive).toBeNull();
    expect(calls.some((url) => url.includes('apply.refline.ch'))).toBe(false);
  });
});

describe('tenants already held by an employer', () => {
  it('claims the exact path from candidates, SECO addresses and our own crawlers', () => {
    const claims = claimedTenantCoordinates([
      { key: 'acme.ch', status: 'dead', tenantHost: 'apply.refline.ch', careersUrl: 'https://apply.refline.ch/111111/search.html' },
      { key: 'beta@bern', applyTenantPaths: ['apply.refline.ch/222222'] },
      { key: 'gamma', tenantHost: 'gamma.jobs.personio.com' },
    ], registry);
    expect(claims.get('apply.refline.ch/111111')).toEqual(new Set(['acme.ch']));
    expect(claims.get('apply.refline.ch/222222')).toEqual(new Set(['beta@bern']));
    expect(claims.get('gamma.jobs.personio.com')).toEqual(new Set(['gamma']));
    expect(claims.get('apply.refline.ch/700001')).toEqual(new Set(['']));
    // The shared host alone belongs to nobody.
    expect(claims.has('apply.refline.ch')).toBe(false);
  });
});

describe('TRACE on an unnamed discovery tenant', () => {
  it('recognises only the nameless record of the tenant source', () => {
    expect(isUnnamedDiscoveryTenant(candidate)).toBe(true);
    expect(isUnnamedDiscoveryTenant({ ...candidate, name: 'Acme' })).toBe(false);
    expect(isUnnamedDiscoveryTenant({ ...candidate, sources: ['seco'] })).toBe(false);
    expect(isUnnamedDiscoveryTenant({ ...candidate, status: 'traced' })).toBe(false);
    expect(isUnnamedDiscoveryTenant({
      ...candidate, platform: 'personio.com', tenantHost: 'acme.jobs.personio.com', sources: ['tenant:personio.com'],
    })).toBe(false);
  });

  it('names the employer from the live listing without resolving a domain', async () => {
    const calls: string[] = [];
    const resolveDomain = vi.fn();
    const result = await traceWithApplicationTenant(candidate, {
      registry, coverage, resolveDomain, probeDiscoveryTenant: probeWith(listing('123456'), calls),
    } as any);
    expect(result).toMatchObject({
      verdict: 'discovery_tenant',
      tenantPatch: {
        name: 'Gemeinde Musterwil', platform: 'refline.ch', tenantHost: 'apply.refline.ch/123456',
        careersUrl: 'https://apply.refline.ch/123456/search.html', vacancyCount: 2,
      },
    });
    expect(resolveDomain).not.toHaveBeenCalled();
    // Never another employer's id, which is all `pathHits` can offer here.
    expect(calls).toEqual(['https://apply.refline.ch/123456', 'https://apply.refline.ch/123456/search.html']);
  });

  it.each([
    ['no open vacancy', probeWith(listing('123456', 'Gemeinde Musterwil', '')), 'dead', 'tenant ATS senza annunci'],
    ['vacancies of another tenant', probeWith(listing('654321')), 'dead', 'tenant ATS senza annunci'],
    ['a page naming no employer', probeWith(listing('123456', 'Offene Stellen')), 'dead', 'tenant ATS senza nome del datore'],
    ['a transient outage', probeWith('', [], 503), 'retry', 'tenant ATS temporaneamente non verificabile'],
    ['a tenant that no longer exists', probeWith(''), 'dead', 'tenant ATS senza annunci'],
  ])('does not trace %s', async (_label, probe, verdict, reason) => {
    expect(await verifyDiscoveryTenant(candidate, registry, coverage, probe as any)).toMatchObject({ verdict, reason });
  });

  it.each(['Refline', 'Refline AG', 'REFLINE AG | Stellen', 'Powered by Refline', 'apply.refline.ch', 'Apply'])(
    'never takes the vendor for the employer: %s', async (title) => {
      expect(await verifyDiscoveryTenant(candidate, registry, coverage, probeWith(listing('123456', title)) as any))
        .toMatchObject({ verdict: 'dead', reason: 'tenant ATS senza nome del datore' });
    });

  it('stops at an employer we already crawl', async () => {
    const covered = { ...coverage, names: new Set(['gemeinde musterwil']) };
    expect(await verifyDiscoveryTenant(candidate, registry, covered, probeWith(listing('123456')) as any))
      .toMatchObject({ verdict: 'dead', reason: 'datore già coperto da un crawler' });
  });
});

describe('Refline listings in the synthesis', () => {
  it('reads only the vacancies of the fetched tenant and never a vacancy page', () => {
    const html = listing('123456', 'Gemeinde Musterwil', row('123456', '0154', 'Reinigungsfachperson') + row('654321', '0001', 'Fremd'));
    expect(extractReflineListingCandidates(html, 'https://apply.refline.ch/123456/search.html?lang=de')).toEqual([{
      title: 'Reinigungsfachperson',
      url: 'https://apply.refline.ch/123456/0154/pub/1/index.html',
      sourceUrl: 'https://apply.refline.ch/123456/0154/pub/1/index.html',
      urlExplicit: true,
      via: 'known-template',
    }]);
    expect(extractReflineListingCandidates(html, 'https://apply.refline.ch/123456/0154/pub/1/index.html')).toEqual([]);
    expect(extractReflineListingCandidates(html, 'https://example.ch/123456/search.html')).toEqual([]);
  });

  it('turns the traced tenant into a spec', async () => {
    const page = 'https://apply.refline.ch/123456/search.html';
    const { spec, vacancies } = await synthesizeSpec({ ...candidate, name: 'Gemeinde Musterwil', careersUrl: page }, {
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      sleepImpl: async () => {},
      fetchImpl: async (input: string | URL) => (String(input) === page
        ? new Response(listing('123456')) : new Response('', { status: 404 })),
    } as any);
    expect(vacancies).toHaveLength(2);
    expect(spec).toMatchObject({
      companyKey: 'gemeinde-musterwil', companyName: 'Gemeinde Musterwil', platform: 'refline.ch',
      mode: 'known-template', seedUrls: [page], detailEnrichment: true,
      detailTemplate: ['/*/*/pub/*/index.html', '/*/*/pub/*'],
    });
  });

  it.each([
    ['jsonld', '/123456/0154/pub/5/index.html', '/123456/0154/pub/*/index.html', ['1', '2', '5']],
    ['template', '/123456/jobmail.html', '/123456/*/pub/*/index.html', ['1', '2']],
  ])('leaves an older %s spec on the generic cascade', async (mode, seedPath, detailTemplate, revisions) => {
    const seed = `https://apply.refline.ch${seedPath}`;
    const vacancy = (revision: string) => `https://apply.refline.ch/123456/0154/pub/${revision}/index.html`;
    const jsonLd = JSON.stringify({
      '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Reinigungsfachperson', url: seed,
      hiringOrganization: { '@type': 'Organization', name: 'Gemeinde Musterwil' },
    });
    const html = `<html><head><title>Reinigungsfachperson</title></head><body>
      ${mode === 'jsonld' ? `<script type="application/ld+json">${jsonLd}</script>` : ''}
      <a href="${vacancy('1')}">Reinigungsfachperson Schulhaus</a>
      <a href="${vacancy('2')}">Reinigungsfachperson Hallenbad</a></body></html>`;
    const spec = {
      companyKey: 'older-refline', companyName: 'Gemeinde Musterwil', companyHost: 'apply.refline.ch',
      platform: 'refline.ch', mode, seedUrls: [seed], detailTemplate,
    } as any;
    expect(specListingExtractorFor(spec)).toBeNull();
    expect(productionRuntimeOptionsFor(spec)).toBeNull();
    expect(specListingExtractorFor({ ...spec, mode: 'known-template' })).toBe(extractReflineListingCandidates);
    const lookupImpl = async () => [{ address: '93.184.216.34', family: 4 }];
    const policy = createSpecUrlPolicy(spec, { lookupImpl } as any);
    try {
      const rows = await collectSpecListingRows(spec, {
        lookupImpl, sleepImpl: async () => {}, disableWafProxy: true, fetchImpl: async () => new Response(html),
      } as any, policy);
      expect(rows.map((item: any) => item.url).sort()).toEqual(revisions.map(vacancy));
    } finally { await policy.dispatcher.close(); }
  });

  it('probes the listing documents instead of the ids of other tenants', () => {
    expect(listingPathHints(registry.platforms['refline.ch'])).toEqual(['/search.html', '/positions.html']);
  });
});
