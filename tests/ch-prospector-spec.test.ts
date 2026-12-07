import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs, { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildArchivedJobPosting, resolveArchivedEmployer } from '../build-plugins/shared/archivedJobPosting';
import { assembleExpiredJobs, normalizeParsedJobsForSlice } from '../scripts/assemble-jobs-dataset.mjs';
import { carryReplacedExpiredEntry, localeRouteKeys, writeSliceWithArchiveProjection } from '../scripts/lib/expired-jobs-archive.mjs';
import { isHeldFromPublication, publishedOnNextDeploy } from '../scripts/lib/translation-publication-hold.mjs';
import { fetchAllChJobs, reconcileTalentEmployerEvidence } from '../scripts/lib/ch-job-parser.mjs';
import { collectSpecListingRows, createSpecUrlPolicy, loadSpec } from '../scripts/lib/prospector/spec-crawler.mjs';
import { clearPoliteFetchStateForTests } from '../scripts/lib/prospector/polite-fetch.mjs';

const origin = 'https://ch.talent.com';
const careerUrl = 'https://globalsana.ch/karriere/';
const seedId = '554547064889945322';
const seedUrl = `${origin}/view?id=${seedId}`;
const relatedUrl = (id: string) => `${origin}/view?id=${id}&trigger_from=related_jobs`;

function posting(id: string, employer?: string, url = `${origin}/view?id=${id}`) {
  return {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    url,
    title: 'Kundenberater für die berufliche Vorsorge in Zürich',
    description: 'Sie beraten unsere Kundinnen und Kunden bei Entscheidungen zur beruflichen Vorsorge und erarbeiten tragfähige Lösungen für ihre Mitarbeitenden. Sie führen selbständig Gespräche, bereiten die Unterlagen sorgfältig vor und begleiten die Umsetzung. Unser Team unterstützt Sie bei fachlichen Fragen und bietet regelmäßige Weiterbildung. Für diese Aufgabe erwarten wir Erfahrung in der Beratung und Freude am persönlichen Kontakt.',
    identifier: { '@type': 'PropertyValue', value: id },
    ...(employer ? { hiringOrganization: { '@type': 'Organization', name: employer } } : {}),
    jobLocation: {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        streetAddress: 'Bahnhofstrasse 12',
        postalCode: '8001',
        addressLocality: 'Zürich',
        addressRegion: 'ZH',
        addressCountry: 'CH',
      },
    },
  };
}

function structuredHtml(...nodes: ReturnType<typeof posting>[]) {
  return `<script type="application/ld+json">${JSON.stringify(nodes)}</script>`;
}

function response(url: string, body: string, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: { get: () => null },
    body: { cancel: vi.fn() },
    text: async () => body,
    clone: () => response(url, body, status),
  } as any;
}

describe('Global Sana Talent.com detail identity', () => {
  beforeEach(() => clearPoliteFetchStateForTests());

  it('discovers vacancies from the official career page and follows its Talent.com detail link', async () => {
    const spec = loadSpec('ch');
    expect(spec.seedUrls).toEqual([careerUrl]);
    expect(spec.allowedDetailOrigins).toEqual([origin]);

    const html = `<main><h2>Aktuell offene Stellen</h2><a href="${seedUrl}">Kundenberater/in mit VBV / IAF-Abschluss</a></main>`;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === `${new URL(careerUrl).origin}/robots.txt`) {
        return response(url, 'User-agent: *\nAllow: /');
      }
      if (url === careerUrl) return response(url, html);
      throw new Error(`unexpected URL ${url}`);
    });
    const lookupImpl = async () => [{ address: '93.184.216.34', family: 4 }];
    const policy = createSpecUrlPolicy(spec, { lookupImpl });

    try {
      const rows = await collectSpecListingRows(spec, {
        fetchImpl, lookupImpl, sleepImpl: async () => {}, retries: 0, disableWafProxy: true,
      }, policy);
      expect(rows).toEqual([expect.objectContaining({
        url: seedUrl,
        title: 'Kundenberater/in mit VBV / IAF-Abschluss',
        company: 'Global Sana',
      })]);
    } finally {
      await policy.dispatcher.close();
    }
  });

  it('publishes the matching JobPosting and excludes foreign and unproven employers', async () => {
    const seedPosting = posting(seedId, ' Global Sana AG ');
    const badIds = ['8801', '8802', '8803', '8804', '8805'];
    const listingHtml = structuredHtml(
      seedPosting,
      ...badIds.map((id) => posting(id, 'Global Sana AG', relatedUrl(id))),
    );
    const detailHtml = new Map([
      [relatedUrl('8801'), structuredHtml(posting('8801', 'Other AG'), seedPosting)],
      [relatedUrl('8802'), structuredHtml(posting('8802'))],
      [relatedUrl('8803'), structuredHtml(seedPosting)],
      [relatedUrl('8804'), structuredHtml(posting('8804', 'Global Sana AG Services'))],
      [relatedUrl('8805'), structuredHtml(posting('8805', 'Global Sana AG'), posting('8805', 'Other AG'))],
    ]);

    const fetchImpl = vi.fn(async (url: string) => {
      if (url === `${origin}/robots.txt`) return response(url, 'User-agent: *\nAllow: /');
      if (url === `${new URL(careerUrl).origin}/robots.txt`) return response(url, 'User-agent: *\nAllow: /');
      if (url === careerUrl) return response(url, listingHtml);
      if (url === seedUrl) return response(url, listingHtml);
      const body = detailHtml.get(url);
      if (body) return response(url, body);
      throw new Error(`unexpected URL ${url}`);
    });

    const jobs = await fetchAllChJobs({
      fetchImpl,
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      sleepImpl: async () => {},
      retries: 0,
    });

    expect(jobs).toEqual([expect.objectContaining({ url: seedUrl, company: 'Global Sana' })]);
    for (const id of badIds) expect(fetchImpl).toHaveBeenCalledWith(relatedUrl(id), expect.anything());
    expect(jobs).toHaveProperty('expectedFilters.tenant_scope', 2);
    expect(jobs).toHaveProperty('detailDrop.gone', 3);
  });
});

const date = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();
const stored = (id: string) => ({
  id: `ch-${id}`, title: 'Archived vacancy', slug: `vault-${id}`,
  previousSlugsByLocale: { it: [`historic-${id}`] },
  company: 'Global Sana', companyKey: 'ch', url: relatedUrl(id), location: 'Zürich',
});
const archive = (job: ReturnType<typeof stored>) => ({
  ...job, sourceIdentity: `url:${job.url}`, expiredAt: date(20),
});

describe('Talent.com employer reconciliation', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'talent-employer-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('checks individual stored IDs with an empty listing and preserves the listing receipt', async () => {
    clearPoliteFetchStateForTests();
    const foreign = stored('9002');
    const gone = stored('9003');
    const unknown = stored('9004');
    const legacy = stored('9005');
    writeFileSync(join(dir, 'ch.json'), JSON.stringify([archive(legacy)]));
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === `${origin}/robots.txt`) return response(url, 'User-agent: *\nAllow: /');
      if (url === `${new URL(careerUrl).origin}/robots.txt`) return response(url, 'User-agent: *\nAllow: /');
      if (url === careerUrl) return response(url, '<main>No vacancy cards</main>');
      if (url === foreign.url) return response(url, structuredHtml(posting('9002', 'Other AG', foreign.url)));
      if (url === legacy.url) return response(url, structuredHtml(posting('9005', 'Other AG', legacy.url)));
      if (url === gone.url) return response(url, 'Gone', 410);
      if (url === unknown.url) return response(url, 'Unavailable', 503);
      throw new Error('unexpected fixture URL');
    });
    const jobs = await fetchAllChJobs({
      existingJobs: [foreign, gone, unknown], expiredSliceDir: dir,
      fetchImpl, disableWafProxy: true, retries: 0,
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      sleepImpl: async () => {},
    });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: unknown.id, company: '', employerAttributionHold: true });
    expect(publishedOnNextDeploy(jobs)).toEqual([]);
    expect(jobs).toHaveProperty('retiredSourceProof', [
      { job: foreign, reason: 'talent-different-employer', definitive: true },
      { job: gone, reason: 'talent-posting-gone', definitive: true },
    ]);
    expect(jobs).toHaveProperty('fetchReceipt', expect.any(Object));
    expect(jobs).toHaveProperty('discoveredCount', 0);
    expect(jobs).toHaveProperty('observedJobs', []);
    const projection = Reflect.get(jobs, 'projectArchiveRow');
    expect(projection(archive(legacy))).toMatchObject({ company: 'Other AG', employerAttribution: 'verified' });
  });

  it('returns the original failure without deriving proof from a failed listing', async () => {
    clearPoliteFetchStateForTests();
    const job = stored('9005');
    const fetchImpl = vi.fn(async (url: string) => url.endsWith('/robots.txt')
      ? response(url, 'User-agent: *\nAllow: /')
      : response(url, 'Unavailable', 503));
    await expect(fetchAllChJobs({
      existingJobs: [job], expiredSliceDir: dir,
      fetchImpl, disableWafProxy: true, retries: 0,
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      sleepImpl: async () => {},
    })).rejects.toMatchObject({ specFetchReceipt: expect.any(Object) });
    expect(fetchImpl).not.toHaveBeenCalledWith(job.url, expect.anything());
  });

  it('distinguishes confirmed retirements from unverified active rows', () => {
    const confirmed = stored('1');
    const foreign = stored('2');
    const gone = stored('3');
    const unknown = stored('4');
    const plan = reconcileTalentEmployerEvidence([confirmed, foreign, gone, unknown], [confirmed], new Map([
      ['2', { employer: 'Adecco' }],
      ['3', { gone: true }],
    ]));
    expect(plan.retiredSourceProof).toEqual([
      { job: foreign, reason: 'talent-different-employer', definitive: true },
      { job: gone, reason: 'talent-posting-gone', definitive: true },
    ]);
    expect(plan.jobs).toEqual([confirmed, { ...unknown, company: '', companyDomain: '', employerAttributionHold: true }]);
    expect(isHeldFromPublication(plan.jobs[1])).toBe(true);
    normalizeParsedJobsForSlice(plan.jobs);
    expect(plan.jobs[1].company).toBe('');
    expect(publishedOnNextDeploy(plan.jobs)).toEqual([confirmed]);
    const released = reconcileTalentEmployerEvidence([plan.jobs[1]], [], new Map([['4', { employer: 'Global Sana AG' }]]));
    expect(isHeldFromPublication(released.jobs[0])).toBe(false);
  });

  it('commits archive changes only after the active guard admits the proven shrink', () => {
    const sliceDir = join(dir, 'data/jobs/by-crawler');
    const expiredDir = join(dir, 'data/jobs/expired/by-crawler');
    mkdirSync(sliceDir, { recursive: true });
    mkdirSync(expiredDir, { recursive: true });
    const sliceFile = join(sliceDir, 'ch.json');
    const archiveFile = join(expiredDir, 'ch.json');
    const live = stored('1');
    const foreign = { ...stored('2'), description: 'fixture '.repeat(130_000) };
    const unknown = stored('3');
    const existing = archive({ ...stored('2'), previousSlugsByLocale: { it: ['proven-older-route'] } });
    const initialActive = JSON.stringify({ crawlerKey: 'ch', jobs: [live, foreign, unknown] });
    const initialExpired = JSON.stringify([existing]);
    writeFileSync(sliceFile, initialActive);
    writeFileSync(archiveFile, initialExpired);

    const plan = reconcileTalentEmployerEvidence([live, foreign, unknown], [live], new Map([
      ['2', { employer: 'Adecco' }],
    ]));
    const candidate = { crawlerKey: 'ch', jobs: plan.jobs };
    const opts = { dir: expiredDir, retiringRoutes: [foreign, unknown], visible: [live], projectRow: plan.projectArchiveRow };
    expect(() => writeSliceWithArchiveProjection(sliceFile, candidate, opts)).toThrow(/shrink/i);
    expect(readFileSync(sliceFile, 'utf8')).toBe(initialActive);
    expect(readFileSync(archiveFile, 'utf8')).toBe(initialExpired);

    writeSliceWithArchiveProjection(sliceFile, candidate, { ...opts, housekeepingProof: plan.retiredSourceProof });
    expect(JSON.parse(readFileSync(sliceFile, 'utf8')).jobs).toMatchObject([
      { id: live.id }, { id: unknown.id, employerAttributionHold: true },
    ]);
    const migratedBytes = readFileSync(archiveFile, 'utf8');
    const rows = JSON.parse(migratedBytes);
    const corrected = rows.find((row: typeof existing) => row.id === foreign.id);
    expect(corrected).toMatchObject({
      id: existing.id, expiredAt: existing.expiredAt, sourceIdentity: existing.sourceIdentity,
      company: 'Adecco', companyKey: '', employerAttribution: 'verified',
    });
    expect(localeRouteKeys(corrected)).toEqual(new Set([...localeRouteKeys(foreign), ...localeRouteKeys(existing)]));
    expect(rows.find((row: typeof existing) => row.id === unknown.id)).toMatchObject({
      company: '', companyKey: '', employerAttribution: 'unverified',
    });

    writeSliceWithArchiveProjection(sliceFile, candidate, { ...opts, retiringRoutes: [] });
    expect(readFileSync(archiveFile, 'utf8')).toBe(migratedBytes);
  });

  it('restores archive bytes if the active atomic rename fails', () => {
    const activeDir = join(dir, 'data/jobs/by-crawler');
    const expiredDir = join(dir, 'data/jobs/expired/by-crawler');
    mkdirSync(activeDir, { recursive: true });
    mkdirSync(expiredDir, { recursive: true });
    const slice = join(activeDir, 'ch.json');
    const archived = join(expiredDir, 'ch.json');
    const row = stored('2');
    const activeBytes = JSON.stringify({ crawlerKey: 'ch', jobs: [row] });
    const archivedBytes = JSON.stringify([archive(row)]);
    writeFileSync(slice, activeBytes);
    writeFileSync(archived, archivedBytes);
    const plan = reconcileTalentEmployerEvidence([row], [], new Map([['2', { employer: 'Adecco' }]]));
    const rename = fs.renameSync;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === slice) throw new Error('injected active write failure');
      rename(from, to);
    });
    try {
      expect(() => writeSliceWithArchiveProjection(slice, { crawlerKey: 'ch', jobs: [] }, {
        dir: expiredDir, retiringRoutes: [row], visible: [], projectRow: plan.projectArchiveRow,
      })).toThrow('injected active write failure');
    } finally {
      spy.mockRestore();
    }
    expect(readFileSync(slice, 'utf8')).toBe(activeBytes);
    expect(readFileSync(archived, 'utf8')).toBe(archivedBytes);
  });

  it('carries attribution when a later archival writer selects a newer copy of the same posting', () => {
    const historical = archive(stored('2'));
    const unverified = reconcileTalentEmployerEvidence([], [], new Map()).projectArchiveRow(historical);
    const replay = { ...historical, expiredAt: date(1), companyDomain: 'old-employer.example.test' };
    expect(carryReplacedExpiredEntry(replay, unverified, 'cleanup-fixture')).toBe(true);
    expect(replay).toMatchObject({ company: '', companyKey: '', employerAttribution: 'unverified' });
    expect(replay).not.toHaveProperty('companyDomain');
    const other = archive(stored('3'));
    expect(carryReplacedExpiredEntry(other, unverified, 'cleanup-fixture')).toBe(true);
    expect(other.company).toBe('Global Sana');
    expect(other).not.toHaveProperty('employerAttribution');
  });

  it('keeps archive attribution authoritative while retaining routes cached in the aggregate', () => {
    const expiredDir = join(dir, 'slices');
    const aggregatePath = join(dir, 'expired-jobs.json');
    mkdirSync(expiredDir);
    const historical = archive(stored('2'));
    const plan = reconcileTalentEmployerEvidence([], [], new Map());
    writeFileSync(join(expiredDir, 'ch.json'), JSON.stringify([plan.projectArchiveRow(historical)]));
    writeFileSync(aggregatePath, JSON.stringify([{ ...historical, previousSlugsByLocale: { it: ['extra-cached-route'] } }]));
    const rows = assembleExpiredJobs({ sliceDir: expiredDir, aggregatePath });
    expect(rows).toHaveLength(1);
    expect(localeRouteKeys(rows?.[0])).toContain('it:extra-cached-route');
    const employer = resolveArchivedEmployer(rows?.[0], historical);
    expect(employer).toEqual({ company: '', companyKey: '' });
    expect(buildArchivedJobPosting(rows?.[0], 'Closed vacancy', {
      locale: 'it', url: 'https://frontaliereticino.ch/cerca-lavoro-zurigo/vault-2/',
    })).toBeNull();
    expect(resolveArchivedEmployer({ employerAttribution: 'verified', company: 'Adecco' }, historical))
      .toEqual({ company: 'Adecco', companyKey: '' });
  });
});
