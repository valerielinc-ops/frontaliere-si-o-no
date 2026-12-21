import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readExisting: vi.fn(() => [] as object[]),
  writeSlice: vi.fn(async (_key: string, _jobs: object[], _options: object) => ({ written: true, shrinkAccepted: false })),
  writeSummary: vi.fn(),
  registerSummaryGuard: vi.fn(),
  assemble: vi.fn(async () => undefined),
  archiveRemoved: vi.fn(() => 0),
}));

vi.mock('../scripts/assemble-jobs-dataset.mjs', () => ({
  writeJobsCrawlerSlice: vi.fn(),
  writeJobsCrawlerSliceVerified: mocks.writeSlice,
  writeSummaryCrawlerSlice: mocks.writeSummary,
  registerCrawlerSummaryGuard: mocks.registerSummaryGuard,
  markCrawlerSummaryAbortKind: vi.fn(),
  assembleJobsDataset: mocks.assemble,
  readExistingCrawlerJobs: mocks.readExisting,
}));

vi.mock('../scripts/lib/dedicated-crawler-common.mjs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../scripts/lib/dedicated-crawler-common.mjs')>(),
  runDedicatedBaseCrawler: vi.fn(async () => undefined),
  validateDedicatedLocaleCoverage: vi.fn(),
}));

vi.mock('../scripts/lib/expired-jobs-archive.mjs', () => ({
  archiveRemovedJobsToSlice: mocks.archiveRemoved,
  readExpiredSlice: vi.fn(() => []),
}));

import { buildJobPostingFacts } from '../build-plugins/shared/jobPostingSchema';
import * as localityDirectory from '../scripts/lib/swiss-locality-directory.mjs';
import { runStandardCrawlerPipeline } from '../scripts/lib/crawler-template.mjs';
import {
  fetchAllTertianumJobs,
  parseTertianumDetailPage,
  parseTertianumUrlMetadata,
} from '../scripts/lib/tertianum-job-parser.mjs';

const detailHtml = (title: string) =>
  `<html lang="de"><meta property="og:title" content="${title}"><div class="joblayouttoken displayDTM">${'Source description text. '.repeat(30)}</div></div></div></div></html>`;

function sourceResponse(input: RequestInfo | URL, sitemap: string, details: Record<string, string>) {
  const url = String(input);
  if (url.endsWith('/sitemap.xml')) return new Response(sitemap, { status: 200, headers: { 'content-type': 'application/xml' } });
  const html = details[url];
  if (!html) throw new Error(`unexpected fake source URL: ${url}`);
  return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  mocks.readExisting.mockReset();
  mocks.readExisting.mockImplementation(() => []);
  mocks.writeSlice.mockClear();
  mocks.writeSummary.mockClear();
  mocks.registerSummaryGuard.mockClear();
  mocks.assemble.mockClear();
  mocks.archiveRemoved.mockClear();
});

describe('Tertianum route locality stays bound to the detail title and official address registry', () => {
  it('reconstructs St-Imier from the complete source slug in crawler output and JobPosting facts', async () => {
    const title = 'Infirmier·ère diplômé·e à 80%';
    const url = 'https://jobs.tertianum.ch/job/St_-Imier-Infirmier%C2%B7%C3%A8re-dipl%C3%B4m%C3%A9%C2%B7e-%C3%A0-80-BE-2610/1153869501/';
    const sitemap = `<urlset><url><loc>${url}</loc></url></urlset>`;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => sourceResponse(input, sitemap, {
      [url]: detailHtml(title),
    })));
    const jobs = await fetchAllTertianumJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      location: 'Saint-Imier', addressLocality: 'Saint-Imier', canton: 'BE', postalCode: '2610',
    });
    const facts = buildJobPostingFacts(jobs[0], 'fr');
    expect(facts.jobLocation.address).toMatchObject({
      addressLocality: 'Saint-Imier', addressRegion: 'BE', addressCountry: 'CH', postalCode: '2610',
    });
  });

  it('reconstructs Zürich 8053 from Tertianum’s exact source route pair', async () => {
    const title = 'Assistentin / Assistent Gesundheit und Soziales EBA ODER Pflegehelferin / Pflegehelfer SRK 60-80%';
    const url = 'https://jobs.tertianum.ch/job/Z%C3%BCrich-Assistentin-Assistent-Gesundheit-und-Soziales-EBA-ODER-Pflegehelferin-Pflegehelfer-SRK-60-80-Z%C3%BCri-8053/1258796501/';
    const sitemap = `<urlset><url><loc>${url}</loc></url></urlset>`;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => sourceResponse(input, sitemap, {
      [url]: detailHtml(title),
    })));
    const jobs = await fetchAllTertianumJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      location: 'Zürich', addressLocality: 'Zürich', canton: 'ZH', postalCode: '8053',
    });
    const facts = buildJobPostingFacts(jobs[0], 'de');
    expect(facts.jobLocation.address).toMatchObject({
      addressLocality: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH', postalCode: '8053',
    });
  });

  it('corroborates a non-primary postal code with the exact indexed locality and canton', () => {
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Winterthur-Pflegefachfrau-Z%C3%BCri-8408/1234567/',
      'Pflegefachfrau',
    )).toMatchObject({ city: 'Winterthur', canton: 'ZH', postalCode: '8408' });
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Horgen-Pflegefachfrau-ZH-8408/1234567/',
      'Pflegefachfrau',
    )).toBeNull();
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Winterthur-Pflegefachfrau-SG-8408/1234567/',
      'Pflegefachfrau',
    )).toBeNull();
  });

  it('requires the exact source locality when a postal code is shared', () => {
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Luzern-Pflegefachfrau-LU-6005/1234567/',
      'Pflegefachfrau',
    )).toMatchObject({ city: 'Luzern', canton: 'LU', postalCode: '6005' });
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Horgen-Pflegefachfrau-LU-6005/1234567/',
      'Pflegefachfrau',
    )).toBeNull();
  });

  it.each([true, false])('requires detail evidence for a qualified postal locality (present: %s)', async (hasLocality) => {
    const title = 'Assistant de soins';
    const url = 'https://jobs.tertianum.ch/job/Nendaz-Assistant-de-soins-VS-1994/1234567/';
    const sitemap = `<urlset><url><loc>${url}</loc></url></urlset>`;
    const html = detailHtml(title).replace('Source description text.', hasLocality ? 'Poste situé à Aproz.' : 'Poste situé à Sion.');
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => sourceResponse(input, sitemap, { [url]: html })));

    if (hasLocality) {
      await expect(fetchAllTertianumJobs()).resolves.toMatchObject([{
        addressLocality: 'Aproz (Nendaz)', canton: 'VS', postalCode: '1994',
      }]);
    } else {
      await expect(fetchAllTertianumJobs()).resolves.toMatchObject([{ addressLocality: 'Nendaz', canton: 'VS' }]);
    }
  });

  it('decodes XML apostrophes in sitemap URLs before matching the detail title', async () => {
    const title = "Responsable d'unité";
    const url = "https://jobs.tertianum.ch/job/Montreux-Responsable-d'unit%C3%A9-VD-1820/1234567/";
    const sitemap = `<urlset><url><loc>${url.replace("'", '&apos;')}</loc></url></urlset>`;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => sourceResponse(input, sitemap, {
      [url]: detailHtml(title),
    })));
    await expect(fetchAllTertianumJobs()).resolves.toMatchObject([{ addressLocality: 'Montreux', canton: 'VD' }]);
  });

  it.each([
    {
      postalCode: '8408',
      title: 'Dipl. Pflegefachfrau / Pflegefachmann HF/FH/DNII 80- 100 %',
      url: 'https://jobs.tertianum.ch/job/Winterthur-Dipl_-Pflegefachfrau-Pflegefachmann-HFFHDNII-80-100-Z%C3%BCri-8408/1462611833/',
    },
    {
      postalCode: '8409',
      title: 'Lehrstelle / Lehre als Koch / Köchin',
      url: 'https://jobs.tertianum.ch/job/Winterthur-Lehrstelle-Lehre-als-Koch-K%C3%B6chin-Z%C3%BCri-8409/1465071333/',
    },
  ])('publishes the exact Winterthur postal-code pair $postalCode through crawler output', async ({ postalCode, title, url }) => {
    const sitemap = `<urlset><url><loc>${url}</loc></url></urlset>`;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => sourceResponse(input, sitemap, {
      [url]: detailHtml(title),
    })));

    const jobs = await fetchAllTertianumJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      title,
      location: 'Winterthur',
      addressLocality: 'Winterthur',
      canton: 'ZH',
      postalCode,
    });
    const facts = buildJobPostingFacts(jobs[0], 'de');
    expect(facts.jobLocation.address).toMatchObject({
      addressLocality: 'Winterthur', addressRegion: 'ZH', addressCountry: 'CH', postalCode,
    });
  });

  it('matches the exact multi-hyphen detail title before choosing the city boundary', () => {
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Horgen-Directeur-de-projet-clinique-ZH-8810/1234567/',
      'Directeur de projet clinique',
    )).toMatchObject({ city: 'Horgen', canton: 'ZH', postalCode: '8810' });
  });

  it('keeps the simple city control and an encoded title separator', () => {
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Horgen-Engineer-ZH-8810/1234567/',
      'Engineer',
    )).toMatchObject({ city: 'Horgen', canton: 'ZH', postalCode: '8810' });
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Horgen-Infirmier%C2%B7%C3%A8re-ZH-8810/1234567/',
      'Infirmier·ère',
    )).toMatchObject({ city: 'Horgen', canton: 'ZH', postalCode: '8810' });
  });

  it('accepts the source-owned Bern route label and exact 3000 city postal alias', () => {
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Bern-Pflegefachfrau-Bern-3000/123456/',
      'Pflegefachfrau',
    )).toMatchObject({ city: 'Bern', canton: 'BE', postalCode: '3000' });
  });

  it('preserves internal title hyphens when the detail title falls back without og:title', async () => {
    const url = 'https://jobs.tertianum.ch/job/Bern-Pflegefachfrau-Nachtwache-BE-3000/1234567/';
    const html = `<html lang="de"><title>Pflegefachfrau-Nachtwache | Tertianum</title><div class="joblayouttoken displayDTM">${'Source description text. '.repeat(30)}</div></div></div></div></html>`;
    const detail = parseTertianumDetailPage(html);
    expect(detail?.title).toBe('Pflegefachfrau-Nachtwache');
    expect(parseTertianumUrlMetadata(url, detail?.title)).toMatchObject({
      city: 'Bern', canton: 'BE', postalCode: '3000',
    });

    const sitemap = `<urlset><url><loc>${url}</loc></url></urlset>`;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => sourceResponse(input, sitemap, { [url]: html })));
    const jobs = await fetchAllTertianumJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      title: 'Pflegefachfrau-Nachtwache',
      location: 'Bern',
      addressLocality: 'Bern',
      canton: 'BE',
      postalCode: '3000',
    });
  });

  it('rejects title mismatch, unresolved and ambiguous city/postal tuples, and encoded path separators', () => {
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Horgen-Engineer-ZH-8810/1234567/',
      'Another vacancy',
    )).toBeNull();
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Unknownville-Engineer-ZH-8810/1234567/',
      'Engineer',
    )).toBeNull();
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Aarburg-Engineer-Base-4663/1234567/',
      'Engineer',
    )).toBeNull();
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Horgen%2FUnknown-Engineer-ZH-8810/1234567/',
      'Engineer',
    )).toBeNull();
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Horgen-Engineer-BE-8810/1234567/',
      'Engineer',
    )).toBeNull();
    // A postal prefix can identify a canton, but cannot prove that this
    // particular municipality owns the postal code.
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Horgen-Engineer-ZH-8001/1234567/',
      'Engineer',
    )).toBeNull();
    // These postal codes are known only through the full postal index when the
    // locality's representative CAP differs. They still require an exact
    // route canton/locality match and cannot authorize an unknown code.
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Winterthur-Engineer-BE-8408/1234567/',
      'Engineer',
    )).toBeNull();
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Winterthur-Engineer-ZH-8600/1234567/',
      'Engineer',
    )).toBeNull();
    expect(parseTertianumUrlMetadata(
      'https://jobs.tertianum.ch/job/Winterthur-Engineer-ZH-9999/1234567/',
      'Engineer',
    )).toBeNull();
  });
});

describe('Tertianum snapshot publication', () => {
  it.each([
    { count: 5, emptyOfficialPostalCode: false },
    { count: 4, emptyOfficialPostalCode: false },
    { count: 5, emptyOfficialPostalCode: true },
  ])('applies the location exclusion limit to $count routes (empty official CAP: $emptyOfficialPostalCode)', async ({ count, emptyOfficialPostalCode }) => {
    const details = Object.fromEntries(Array.from({ length: count }, (_, index) => {
      const city = index === 0 && !emptyOfficialPostalCode ? 'Unknownville' : 'Horgen';
      const postalCode = index === 0 && emptyOfficialPostalCode ? '8013' : '8810';
      const url = `https://jobs.tertianum.ch/job/${city}-Engineer-${index}-ZH-${postalCode}/${1234600 + index}/`;
      return [url, detailHtml(`Engineer ${index}`)];
    }));
    const sitemap = `<urlset>${Object.keys(details).map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => sourceResponse(input, sitemap, details)));

    mocks.readExisting.mockImplementation(() => [{
      url: Object.keys(details)[0], id: 'previously-valid', companyKey: 'tertianum', slug: 'previously-valid',
    }]);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tertianum-location-exclusion-'));
    const postalLookup = vi.spyOn(localityDirectory, 'officialLocalityPostalCode');
    if (emptyOfficialPostalCode) postalLookup.mockReturnValueOnce('');
    try {
      const result = runStandardCrawlerPipeline({
        companyKey: 'tertianum',
        companyLabel: 'Tertianum',
        root,
        fetchJobs: fetchAllTertianumJobs,
        isCompanyJob: (job: { companyKey?: string }) => job.companyKey === 'tertianum',
        isTrustedDomain: () => true,
      });
      if (count === 4) {
        await expect(result).rejects.toThrow(/location exclusion limit.*excluded=1\/4/);
        expect(mocks.writeSlice).not.toHaveBeenCalled();
      } else {
        await result;
        const publishedJobs = mocks.writeSlice.mock.calls[0][1];
        expect(publishedJobs).toHaveLength(4);
        expect(publishedJobs).toEqual(expect.arrayContaining(
          Object.keys(details).slice(1).map((url) => expect.objectContaining({ url, postalCode: '8810' })),
        ));
        if (emptyOfficialPostalCode) expect(postalLookup).toHaveBeenCalledWith('Horgen', 'ZH');
        expect(mocks.writeSummary).toHaveBeenCalledWith(expect.objectContaining({
          locationExclusions: { count: 1, reasons: { 'location-unverifiable': 1 } },
        }));
      }
    } finally {
      postalLookup.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps the verified locality and records a contradictory source postal code', async () => {
    const url = 'https://jobs.tertianum.ch/job/Bern-Engineer-BE-8013/1234600/';
    const sitemap = `<urlset><url><loc>${url}</loc></url></urlset>`;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => sourceResponse(input, sitemap, {
      [url]: detailHtml('Engineer'),
    })));
    const warn = vi.spyOn(console, 'warn');
    try {
      const [job] = await fetchAllTertianumJobs();
      expect(job).toMatchObject({ addressLocality: 'Bern', canton: 'BE' });
      expect(job.postalCode).not.toBe('8013');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('sourcePostalCode=8013'));
    } finally {
      warn.mockRestore();
    }
  });

  it('rejects a known locality with contradictory canton evidence', async () => {
    const url = 'https://jobs.tertianum.ch/job/Horgen-Engineer-BE-8810/1234600/';
    const sitemap = `<urlset><url><loc>${url}</loc></url></urlset>`;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => sourceResponse(input, sitemap, {
      [url]: detailHtml('Engineer'),
    })));
    await expect(fetchAllTertianumJobs()).rejects.toThrow(/location exclusion limit.*excluded=1\/1/);
  });

  it('rejects a mixed snapshot at a mismatched detail title and leaves the previous slice untouched', async () => {
    const firstUrl = 'https://jobs.tertianum.ch/job/Horgen-Engineer-ZH-8810/1234567/';
    const secondUrl = 'https://jobs.tertianum.ch/job/Zurich-Manager-ZH-8001/7654321/';
    const sitemap = `<urlset><url><loc>${firstUrl}</loc></url><url><loc>${secondUrl}</loc></url></urlset>`;
    const existing = [{ id: 'tertianum-old', companyKey: 'tertianum', url: 'https://jobs.tertianum.ch/job/Horgen-Old-ZH-8810/1234000/', slug: 'old-tertianum' }];
    mocks.readExisting.mockImplementation(() => existing);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => sourceResponse(input, sitemap, {
      [firstUrl]: detailHtml('Engineer'),
      [secondUrl]: detailHtml('Another vacancy'),
    })));

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tertianum-locality-'));
    try {
      await expect(runStandardCrawlerPipeline({
        companyKey: 'tertianum',
        companyLabel: 'Tertianum',
        root,
        fetchJobs: fetchAllTertianumJobs,
        isCompanyJob: (job: { companyKey?: string }) => job.companyKey === 'tertianum',
        isTrustedDomain: () => true,
      })).rejects.toThrow(/could not be reconciled/i);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    expect(mocks.readExisting).toHaveBeenCalled();
    expect(mocks.writeSlice).not.toHaveBeenCalled();
    expect(mocks.writeSummary).not.toHaveBeenCalled();
    expect(mocks.archiveRemoved).not.toHaveBeenCalled();
    expect(mocks.assemble).not.toHaveBeenCalled();
  });
});
