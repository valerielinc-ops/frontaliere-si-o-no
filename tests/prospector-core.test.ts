/**
 * Prospector — unit tests for the pieces that decide what gets crawled.
 *
 * These cover the judgements that are expensive to get wrong: what counts as
 * the same organisation, what counts as a platform, and what counts as a
 * vacancy. A defect in any of them does not fail loudly — it quietly files
 * thousands of wrong candidates or drops a whole vendor's tenant base.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { fetch as undiciFetch } from 'undici';
import { registrableDomain, tenantLabel, sameOrg, normalizeHost, safeDecodePath, stripPublicSuffix } from '../scripts/lib/prospector/registrable.mjs';
import { clearPoliteFetchStateForTests, parseRobots, robotsAllows } from '../scripts/lib/prospector/polite-fetch.mjs';
import {
  loadRegistry, observePlatform, isPlatformEligible, enumerablePlatforms, enumerablePathTenantPlatforms,
  sharedHostPlatforms, listingPathHints, recordExpansionAttempt, recordExpansionResult, seedCuratedTenants, probeCuratedCandidates,
} from '../scripts/lib/prospector/platform-registry.mjs';
import { resolveDetailOrListingSwissGeography } from '../scripts/lib/prospector/location-evidence.mjs';

it('probes both curated candidates from an empty registry within budget', async () => {
  const registry = { version: 1, updatedAt: null, platforms: {} };
  seedCuratedTenants(registry);
  const probe = vi.fn(async (host) => ({ host, live: true, vacancyCount: 1 }));
  const results = await probeCuratedCandidates(registry, { onlyPlatform: '', maxPlatforms: 3, maxProbe: 250, probe });
  expect(probe).toHaveBeenCalledTimes(2);
  expect(enumerablePlatforms(registry).map((platform) => platform.domain)).toEqual(['breezy.hr', 'softgarden.io']);
  expect([...results.values()].map((result) => result.host)).toEqual(['microhabitat.breezy.hr', 'lifefitness.softgarden.io']);
  seedCuratedTenants(registry);
  await probeCuratedCandidates(registry, { onlyPlatform: '', maxPlatforms: 3, maxProbe: 250, probe });
  expect(probe).toHaveBeenCalledTimes(2);
});

it('retains an inconclusive seed and respects target and probe budget', async () => {
  const registry = { version: 1, updatedAt: null, platforms: {} };
  seedCuratedTenants(registry);
  const probe = vi.fn(async (host) => ({ host, live: false, vacancyCount: 0 }));
  await probeCuratedCandidates(registry, { onlyPlatform: 'softgarden.io', maxPlatforms: 3, maxProbe: 1, probe });
  expect(probe).toHaveBeenCalledOnce();
  expect(probe).toHaveBeenCalledWith('lifefitness.softgarden.io');
  expect(registry.platforms['softgarden.io'].status).toBe('candidate');
  expect(registry.platforms['breezy.hr'].status).toBe('candidate');
});

it('seeds curated ATS tenants idempotently without changing learned evidence', () => {
  const registry = { version: 1, updatedAt: null, platforms: {
    'softgarden.io': { domain: 'softgarden.io', status: 'confirmed', hostSamples: ['existing.softgarden.io'], seenOn: ['one.ch'], hostHits: { 'existing.softgarden.io': 3 }, tenantCount: 1 },
  } };
  seedCuratedTenants(registry);
  const first = structuredClone(registry);
  seedCuratedTenants(registry);
  expect(registry).toEqual(first);
  expect(registry.platforms['breezy.hr']).toMatchObject({ status: 'candidate', hostSamples: ['microhabitat.breezy.hr'], seenOn: [], tenantCount: 0 });
  expect(registry.platforms['softgarden.io']).toMatchObject({ status: 'confirmed', hostSamples: ['existing.softgarden.io', 'lifefitness.softgarden.io'], seenOn: ['one.ch'], tenantCount: 1 });
  registry.platforms['breezy.hr'].status = 'rejected';
  registry.platforms['breezy.hr'].hostSamples = [];
  seedCuratedTenants(registry);
  expect(registry.platforms['breezy.hr'].hostSamples).toEqual([]);
});

it('resolves mixed-country offers individually without assigning unknown locations', () => {
  expect(resolveDetailOrListingSwissGeography({}, { location: 'Zürich', addressCountry: 'CH' }).geography?.canton).toBe('ZH');
  expect(resolveDetailOrListingSwissGeography({}, { location: 'Berlin', addressCountry: 'DE' }).geography).toBeNull();
  expect(resolveDetailOrListingSwissGeography({}, { addressCountry: 'CH' }).geography).toBeNull();
});
import {
  hasRecentSecoDemand,
  parseTraceLimit,
  prioritizeTraceCandidates,
  TRACE_SECO_FRESHNESS_DAYS,
} from '../scripts/lib/prospector/trace-priority.mjs';
import { pathTemplate, extractByTemplate, extractJsonLd, extractDetailFields, extractMicrodata, renderedWorkplaceLabelValues, renderedPostalAddressCandidates, scoreVacancyPage, textOf, isVacancyPath } from '../scripts/lib/prospector/extract.mjs';
import { cleanAnchorText, extractLinks, isCareerLink, externalAtsLinks, isDistinctCareerSurface } from '../scripts/lib/prospector/careers-trail.mjs';
import { tenantSlugCandidates, tenantIdsAreNameLike, employerNameFromPage } from '../scripts/lib/prospector/tenant-enum.mjs';
import { normalizeCompanyName, isCovered } from '../scripts/lib/prospector/coverage.mjs';
import { isTransportLogistics } from '../scripts/lib/prospector/sector-signal.mjs';
import { domainGuesses, verifyOwnership } from '../scripts/lib/prospector/domain-resolve.mjs';
import { tokenOverlap, gradeExtraction, isReadableText, bodySignature } from '../scripts/lib/prospector/validate.mjs';
import { extractRuntimeDetailFields, listingEvidenceFields } from '../scripts/lib/prospector/detail-extract.mjs';
import { extractApleonaDetailFields } from '../scripts/lib/apleona-schweiz-ag-job-parser.mjs';
import { gradeJobLike, hasAnyJobSignal } from '../scripts/lib/job-like.mjs';
import { commonUrlTemplate, crawlerKeyFor, detectPageLang, isExpectedSynthesisError } from '../scripts/lib/prospector/synthesize.mjs';
import {
  evaluatePromotion,
  selectForPromotion,
  summarizePromotionBlocks,
  diagnosePromotionBlocks,
  clampMinDays,
  findOpenPromotionPr,
  candidateStatusAfterValidation,
  GATE_DEFAULTS,
  passesSourceBackedLocationRate,
} from '../scripts/lib/prospector/promotion-gate.mjs';
import { alignCandidateQualityContractVersion, CURRENT_QUALITY_CONTRACT_VERSION } from '../scripts/lib/prospector/quality-contract.mjs';
import { createSpecUrlPolicy, geographyFieldsForDecision, needsDetailEnrichment, templateToRegex } from '../scripts/lib/prospector/spec-crawler.mjs';
import {
  constantPostalLocations,
  evaluateSourceBackedSwissGeography,
  freeTextPostalCandidates,
  resolveDetailOrListingSwissGeography,
  resolveSourceBackedSwissGeography,
  schemaJobLocationCandidates,
  variablePostalGeography,
} from '../scripts/lib/prospector/location-evidence.mjs';
import {
  COUNTRY_INVENTORY_VERSION,
  FOREIGN_COUNTRY_NAME_LABELS,
  ISO_ALPHA2_COUNTRY_CODES,
} from '../scripts/lib/prospector/country-inventory.mjs';
import {
  FOREIGN_SUBDIVISION_CODES,
  SUBDIVISION_INVENTORY_VERSION,
} from '../scripts/lib/prospector/subdivision-inventory.mjs';
import { constPrefix, pascalIdentifier } from '../scripts/lib/crawler-identifier.mjs';
import { fetchFollowingValidatedRedirects, fetchHtml } from '../scripts/lib/crawler-template.mjs';
import { attributableTraceHosts, traceCandidate } from '../scripts/lib/prospector/trace-candidate.mjs';
import { censusFromOwnCrawls } from '../scripts/lib/prospector/sources/known-crawlers.mjs';

const emptyRegistry = () => loadRegistry('/prospector/does-not-exist.json');

describe('registrable domains', () => {
  it('separates tenant from vendor', () => {
    expect(registrableDomain('cippatrasporti.altamiraweb.com')).toBe('altamiraweb.com');
    expect(tenantLabel('cippatrasporti.altamiraweb.com')).toBe('cippatrasporti');
    expect(tenantLabel('example.ch')).toBe('');
  });

  it('handles multi-label suffixes', () => {
    expect(registrableDomain('jobs.acme.co.uk')).toBe('acme.co.uk');
  });

  it('strips a compound public suffix, not just its last label', () => {
    // A single-label peel left `com` on `foo.com.br`, which is what pushed a
    // host off its own brand in the pairing guard (#7770).
    expect(stripPublicSuffix('foo.com.br')).toBe('foo');
    expect(stripPublicSuffix('www.acme.co.uk')).toBe('acme');
    expect(stripPublicSuffix('jobs.acme.ch')).toBe('jobs.acme');
    // `.swiss` is five letters: a `[a-z]{2,4}` cap would have kept it.
    expect(stripPublicSuffix('arosalenzerheide.swiss')).toBe('arosalenzerheide');
    // Nothing to strip below eTLD+1, and no crash on junk input.
    expect(stripPublicSuffix('co.uk')).toBe('co');
    expect(stripPublicSuffix('localhost')).toBe('localhost');
    expect(stripPublicSuffix('')).toBe('');
  });

  it('normalises www and ports', () => {
    expect(normalizeHost('https://WWW.Example.CH:8443/x')).toBe('example.ch');
  });

  it('treats one brand across TLDs as one organisation', () => {
    expect(sameOrg('acme.ch', 'www.acme.com')).toBe(true);
    // Short brands must NOT collapse, or unrelated employers merge.
    expect(sameOrg('abc.ch', 'abcdefg.com')).toBe(false);
    expect(sameOrg('cippatrasporti.ch', 'altamiraweb.com')).toBe(false);
  });
});

describe('decodifica dei path', () => {
  it('non lancia su un escape percentuale non valido', () => {
    // `decodeURIComponent` LANCIA su `%E9` (Latin-1), e i siti che il loop
    // visita ne sono pieni. In produzione un solo link cosi', su un solo
    // datore, ha ucciso l'intero stadio SYNTHESIZE.
    expect(() => safeDecodePath('https://x.ch/offre-d%E9taill%E9e/')).not.toThrow();
    expect(safeDecodePath('https://x.ch/offre-d%E9taill%E9e/')).toBe('/offre-d%E9taill%E9e/');
  });

  it('decodifica quando puo`', () => {
    expect(safeDecodePath('https://x.ch/lavora%20con%20noi')).toBe('/lavora con noi');
    expect(safeDecodePath('https://x.ch/lavora-con-noi/')).toBe('/lavora-con-noi/');
  });

  it('sopravvive a un input che non e` un URL', () => {
    expect(safeDecodePath('/annunci/%E9')).toBe('/annunci/%E9');
    expect(safeDecodePath('')).toBe('');
  });
});

describe('robots.txt', () => {
  it('lets a longer Allow beat a Disallow', () => {
    const r = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/jobs\n');
    expect(robotsAllows(r, '/private/secret')).toBe(false);
    expect(robotsAllows(r, '/private/jobs')).toBe(true);
    expect(robotsAllows(r, '/')).toBe(true);
  });

  it('ignores groups addressed to another agent', () => {
    const r = parseRobots('User-agent: SomeOtherBot\nDisallow: /\n');
    expect(robotsAllows(r, '/anything')).toBe(true);
  });
});

describe('platform registry', () => {
  it('bootstraps only when the registry file is missing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-platforms-missing-'));
    try {
      expect(loadRegistry(path.join(dir, 'platforms.json'))).toMatchObject({ platforms: {} });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['malformed JSON', 'not json'],
    ['invalid shape', '{"version":1}'],
    ['non-object platforms', '{"version":1,"platforms":[]}'],
  ])('refuses to turn %s into an empty registry that could overwrite platform history', (_label, contents) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-platforms-invalid-'));
    const file = path.join(dir, 'platforms.json');
    try {
      fs.writeFileSync(file, contents, 'utf8');
      expect(() => loadRegistry(file)).toThrow(/Prospector platform registry/);
      expect(fs.readFileSync(file, 'utf8')).toBe(contents);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('propagates non-missing filesystem errors instead of silently bootstrapping', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-platforms-io-'));
    try {
      expect(() => loadRegistry(dir)).toThrow(/Cannot read Prospector platform registry/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects social, CDN and aggregator hosts', () => {
    expect(isPlatformEligible('facebook.com')).toBe(false);
    expect(isPlatformEligible('jobs.ch')).toBe(false);
    expect(isPlatformEligible('itunes.apple.com')).toBe(false);
    expect(isPlatformEligible('cippatrasporti.altamiraweb.com')).toBe(true);
  });

  it('needs two unrelated employers before confirming a vendor', () => {
    const r = emptyRegistry();
    const first = observePlatform(r, { tenantHost: 'a.vendor.example', employerDomain: 'alpha.ch' });
    expect(first.platform?.status).toBe('candidate');
    const second = observePlatform(r, { tenantHost: 'b.vendor.example', employerDomain: 'beta.ch' });
    expect(second.platform?.status).toBe('confirmed');
  });

  it('never lets an employer confirm its own domain as a platform', () => {
    const r = emptyRegistry();
    const res = observePlatform(r, { tenantHost: 'jobs.acme.ch', employerDomain: 'acme.ch' });
    expect(res.platform).toBeNull();
  });

  it('tells a per-tenant subdomain vendor from a shared host', () => {
    const r = emptyRegistry();
    observePlatform(r, { tenantHost: 'alpha.ats.example', employerDomain: 'alpha.ch' });
    observePlatform(r, { tenantHost: 'beta.ats.example', employerDomain: 'beta.ch' });
    expect(r.platforms['ats.example'].tenantShape).toBe('subdomain');

    observePlatform(r, { tenantHost: 'apply.board.example', employerDomain: 'gamma.ch' });
    observePlatform(r, { tenantHost: 'apply.board.example', employerDomain: 'delta.ch' });
    expect(r.platforms['board.example'].tenantShape).toBe('shared');

    expect(enumerablePlatforms(r).map((p) => p.domain)).toContain('ats.example');
    expect(enumerablePlatforms(r).map((p) => p.domain)).not.toContain('board.example');
    expect(sharedHostPlatforms(r).map((p) => p.domain)).toContain('board.example');
  });

  it('records verified owners and keeps unknown ownership sticky for the exact tenant host', () => {
    const r = emptyRegistry();
    observePlatform(r, { tenantHost: 'recruitingapp-1.vendor.example', employerDomain: 'https://www.alpha.ch/jobs' });
    observePlatform(r, { tenantHost: 'recruitingapp-1.vendor.example', employerDomain: 'unresolved employer name' });
    observePlatform(r, { tenantHost: 'recruitingapp-2.vendor.example', employerDomain: 'beta.ch' });
    observePlatform(r, { tenantHost: 'recruitingapp-3.vendor.example' });

    expect(r.platforms['vendor.example'].hostEmployers).toEqual({
      'recruitingapp-1.vendor.example': ['alpha.ch'],
      'recruitingapp-2.vendor.example': ['beta.ch'],
    });
    expect(r.platforms['vendor.example'].hostEmployerUnknown).toEqual({
      'recruitingapp-1.vendor.example': true,
      'recruitingapp-3.vendor.example': true,
    });
  });

  it('preserves homonymous own-crawl employers by verified domain and carries unknown owners through', () => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-own-census-'));
    fs.writeFileSync(path.join(dataRoot, 'jobs.json'), JSON.stringify([
      { url: 'https://recruitingapp.vendor.example/jobs/1', company: 'Acme SA', companyDomain: 'alpha.ch' },
      { url: 'https://recruitingapp.vendor.example/jobs/2', company: 'Acme SA', companyDomain: 'beta.ch' },
      { url: 'https://recruitingapp.vendor.example/jobs/3', company: 'No Domain SA' },
      { url: 'https://another.vendor.example/jobs/1', company: 'owner-shaped.example' },
      { url: 'https://another.vendor.example/jobs/2', company: 'Beta AG', companyDomain: 'gamma.ch' },
    ]));

    try {
      const census = censusFromOwnCrawls({ dataRoot });
      const platform = census.platforms.find((item) => item.domain === 'vendor.example');
      expect(platform?.employers).toEqual(['Acme SA', 'Acme SA', 'No Domain SA', 'owner-shaped.example', 'Beta AG']);
      expect(platform?.employerHosts).toEqual([
        ['Acme SA', 'recruitingapp.vendor.example', '/jobs/1', 'alpha.ch'],
        ['Acme SA', 'recruitingapp.vendor.example', '/jobs/2', 'beta.ch'],
        ['No Domain SA', 'recruitingapp.vendor.example', '/jobs/3', undefined],
        ['owner-shaped.example', 'another.vendor.example', '/jobs/1', undefined],
        ['Beta AG', 'another.vendor.example', '/jobs/2', 'gamma.ch'],
      ]);

      const r = emptyRegistry();
      for (const [, host, jobPath, employerDomain] of platform!.employerHosts) {
        observePlatform(r, { tenantHost: host, path: jobPath, employerDomain });
      }
      expect(r.platforms['vendor.example'].hostEmployers['recruitingapp.vendor.example']).toEqual(['alpha.ch', 'beta.ch']);
      expect(r.platforms['vendor.example'].hostEmployers['another.vendor.example']).toEqual(['gamma.ch']);
      expect(r.platforms['vendor.example'].hostEmployerUnknown['recruitingapp.vendor.example']).toBe(true);
      expect(r.platforms['vendor.example'].hostEmployerUnknown['another.vendor.example']).toBe(true);
    } finally {
      fs.rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it('schedules only shared-host vendors with tenant ids in the path for slug probing', () => {
    const r = emptyRegistry();
    observePlatform(r, { tenantHost: 'apply.refline.example', employerDomain: 'alpha.ch', path: '/alpha/jobs' });
    observePlatform(r, { tenantHost: 'apply.refline.example', employerDomain: 'beta.ch', path: '/beta/jobs' });

    expect(enumerablePlatforms(r).map((platform) => platform.domain)).not.toContain('refline.example');
    expect(enumerablePathTenantPlatforms(r).map((platform) => platform.domain)).toContain('refline.example');
  });

  it('learns a listing path only when several employers share it', () => {
    const r = emptyRegistry();
    observePlatform(r, { tenantHost: 'a.ats.example', employerDomain: 'alpha.ch', path: '/Vacancies/1/Description' });
    observePlatform(r, { tenantHost: 'b.ats.example', employerDomain: 'beta.ch', path: '/Vacancies/2/Description' });
    expect(listingPathHints(r.platforms['ats.example'])).toContain('/Vacancies');

    // Tenant-in-path vendors give a different segment per employer: nothing to probe.
    const r2 = emptyRegistry();
    observePlatform(r2, { tenantHost: 'live.shared.example', employerDomain: 'alpha.ch', path: '/alpha/jobs' });
    observePlatform(r2, { tenantHost: 'live.shared.example', employerDomain: 'beta.ch', path: '/beta/jobs' });
    expect(listingPathHints(r2.platforms['shared.example'])).toEqual([]);
  });

  it('rotates expansion budget instead of repeating the highest-signal vendors', () => {
    const platform = (domain: string, seen: number, lastExpandedAt?: string) => ({
      domain,
      status: 'confirmed' as const,
      seenOn: Array.from({ length: seen }, (_, i) => `employer-${i}.ch`),
      tenantCount: 0,
      tenantShape: 'subdomain' as const,
      ...(lastExpandedAt ? { lastExpandedAt } : {}),
    });
    const r = {
      version: 1,
      updatedAt: null,
      platforms: {
        'highest-signal.example': platform('highest-signal.example', 20, '2026-09-14T03:00:00Z'),
        'oldest.example': platform('oldest.example', 2, '2026-09-12T03:00:00Z'),
        'never.example': platform('never.example', 1),
      },
    };

    expect(enumerablePlatforms(r).map((p) => p.domain)).toEqual([
      'never.example',
      'oldest.example',
      'highest-signal.example',
    ]);
    recordExpansionAttempt(r.platforms['never.example'], '2026-09-15T03:00:00Z');
    expect(r.platforms['never.example']).toMatchObject({
      lastExpandedAt: '2026-09-15T03:00:00Z',
      expansionAttempts: 1,
    });
    recordExpansionResult(r.platforms['never.example'], {
      outcome: 'partial',
      discovered: ['tenant-a.ats.example'],
      live: [],
      probeLimitReached: true,
      nextProbeOffset: 7,
      retryHosts: [{ host: 'tenant-retry.example', attempts: 1 }],
      sourceOutcomes: {
        commoncrawl: { outcome: 'complete', items: 1 },
        certspotter: { outcome: 'unavailable', items: 0, errorCode: 'http_503' },
      },
    }, '2026-09-15T03:00:00Z');
    expect(r.platforms['never.example'].lastExpansion).toEqual({
      at: '2026-09-15T03:00:00Z',
      outcome: 'partial',
      discoveredHosts: 1,
      liveTenants: 0,
      probeLimitReached: true,
      sources: {
        commoncrawl: { outcome: 'complete', items: 1, errorCode: null },
        certspotter: { outcome: 'unavailable', items: 0, errorCode: 'http_503' },
      },
    });
    expect(r.platforms['never.example'].expansionProbeOffset).toBe(7);
    expect(r.platforms['never.example'].expansionRetryHosts).toEqual([
      { host: 'tenant-retry.example', attempts: 1 },
    ]);
  });
});

describe('priorità della coda TRACE', () => {
  it('rejects malformed or excessive workflow budgets before queue selection', () => {
    expect(parseTraceLimit('750')).toBe(750);
    expect(parseTraceLimit('1000')).toBe(1000);
    expect(parseTraceLimit(undefined, 40)).toBe(40);
    for (const value of ['abc', '-1', '1201', '1.5']) {
      expect(() => parseTraceLimit(value)).toThrow(/--limit must be an integer/);
    }
  });

  it('ordina URL carriere, dominio e annunci SECO recenti senza riusare conteggi vecchi', () => {
    const now = Date.now();
    const ranked = prioritizeTraceCandidates([
      {
        key: 'z-stale-seco', adCount: 40,
        sourceSeenAt: { seco: new Date(now - (TRACE_SECO_FRESHNESS_DAYS + 1) * 86_400_000).toISOString() },
        firstSeenAt: new Date(now - 90 * 86_400_000).toISOString(),
      },
      {
        key: 'legacy-count-only', adCount: 100,
        firstSeenAt: new Date(now - 40 * 86_400_000).toISOString(),
      },
      {
        key: 'recent-seco', adCount: 1,
        sourceSeenAt: { seco: new Date(now - 2 * 86_400_000).toISOString() },
        firstSeenAt: new Date(now - 20 * 86_400_000).toISOString(),
      },
      { key: 'known-domain', domain: 'map-employer.ch', firstSeenAt: new Date(now - 30 * 86_400_000).toISOString() },
      { key: 'direct-careers', careersUrl: 'https://jobs.employer.ch/openings', firstSeenAt: new Date(now).toISOString() },
    ], 5, now);

    expect(ranked.map((c) => c.key)).toEqual([
      'direct-careers',
      'known-domain',
      'recent-seco',
      'z-stale-seco',
      'legacy-count-only',
    ]);
  });

  it('uses an explicit SECO freshness window and ignores apply hosts as employer domains', () => {
    const now = Date.now();
    const fresh = {
      key: 'fresh-seco',
      adCount: 2,
      sourceSeenAt: { seco: new Date(now - TRACE_SECO_FRESHNESS_DAYS * 86_400_000).toISOString() },
    };
    const stale = {
      key: 'stale-seco',
      adCount: 2,
      sourceSeenAt: { seco: new Date(now - (TRACE_SECO_FRESHNESS_DAYS + 1) * 86_400_000).toISOString() },
    };
    expect(hasRecentSecoDemand(fresh, now)).toBe(true);
    expect(hasRecentSecoDemand(stale, now)).toBe(false);

    const sameFirstSeenAt = new Date(now - 100 * 86_400_000).toISOString();
    const ranked = prioritizeTraceCandidates([
      { key: 'z-apply-host-only', applyHosts: ['jobs.vendor.example'], firstSeenAt: sameFirstSeenAt },
      { key: 'a-name-only', firstSeenAt: sameFirstSeenAt },
      fresh,
    ], 3, now);
    expect(ranked.map((candidate) => candidate.key)).toEqual([
      'fresh-seco',
      'a-name-only',
      'z-apply-host-only',
    ]);
    expect(prioritizeTraceCandidates([
      { key: 'z-apply-host-only', applyHosts: ['jobs.vendor.example'], firstSeenAt: sameFirstSeenAt },
      { key: 'a-name-only', firstSeenAt: sameFirstSeenAt },
      fresh,
    ], 1, now).map((candidate) => candidate.key)).toEqual(['fresh-seco']);
  });

  it('prioritizes Ticino, then other frontier cantons, among name-only candidates', () => {
    const now = Date.now();
    const ranked = prioritizeTraceCandidates([
      { key: 'interior', canton: 'ZH', firstSeenAt: new Date(now - 3 * 86_400_000).toISOString() },
      { key: 'frontier', canton: 'GE', firstSeenAt: new Date(now - 2 * 86_400_000).toISOString() },
      { key: 'ticino', canton: 'TI', firstSeenAt: new Date(now - 86_400_000).toISOString() },
    ], 3, now);
    expect(ranked.map((candidate) => candidate.key)).toEqual(['ticino', 'frontier', 'interior']);
  });

  it('allocates a 5/3/2/1 batch across direct careers, domains, recent SECO and fallback leads', () => {
    const now = Date.now();
    const direct = Array.from({ length: 7 }, (_, i) => ({
      key: `careers-${i}`,
      careersUrl: `https://jobs-${i}.example/openings`,
      firstSeenAt: new Date(now - i * 60_000).toISOString(),
    }));
    const domains = Array.from({ length: 5 }, (_, i) => ({
      key: `domain-${i}`,
      domain: `employer-${i}.example`,
      firstSeenAt: new Date(now - i * 60_000).toISOString(),
    }));
    const seco = Array.from({ length: 4 }, (_, i) => ({
      key: `seco-${i}`,
      adCount: i + 1,
      sourceSeenAt: { seco: new Date(now - (i + 1) * 86_400_000).toISOString() },
      firstSeenAt: new Date(now - 20 * 86_400_000).toISOString(),
    }));
    const fallback = [
      {
        key: 'stale-seco',
        adCount: 80,
        sourceSeenAt: { seco: new Date(now - (TRACE_SECO_FRESHNESS_DAYS + 1) * 86_400_000).toISOString() },
      },
      { key: 'apply-host-only', applyHosts: ['jobs.vendor.example'] },
      { key: 'name-only' },
    ];

    const ranked = prioritizeTraceCandidates([...direct, ...domains, ...seco, ...fallback], 11, now);
    expect(ranked.filter((candidate) => candidate.careersUrl)).toHaveLength(5);
    expect(ranked.filter((candidate) => !candidate.careersUrl && candidate.domain)).toHaveLength(3);
    expect(ranked.filter((candidate) => !candidate.careersUrl && !candidate.domain
      && hasRecentSecoDemand(candidate, now))).toHaveLength(2);
    expect(ranked.filter((candidate) => !candidate.careersUrl && !candidate.domain
      && !hasRecentSecoDemand(candidate, now))).toHaveLength(1);
    expect(ranked.filter((candidate) => candidate.key.startsWith('seco-')).map((candidate) => candidate.key))
      .toEqual(['seco-3', 'seco-2']);
  });

  it('redistributes an empty careers bucket across domain, recent SECO and fallback buckets', () => {
    const now = Date.now();
    const domains = Array.from({ length: 12 }, (_, i) => ({
      key: `domain-${i}`,
      domain: `employer-${i}.example`,
    }));
    const seco = Array.from({ length: 12 }, (_, i) => ({
      key: `seco-${i}`,
      adCount: 1,
      sourceSeenAt: { seco: new Date(now - (i + 1) * 86_400_000).toISOString() },
    }));
    const fallback = Array.from({ length: 12 }, (_, i) => ({ key: `fallback-${i}` }));

    const ranked = prioritizeTraceCandidates([...domains, ...seco, ...fallback], 12, now);
    expect(ranked.filter((candidate) => candidate.domain)).toHaveLength(6);
    expect(ranked.filter((candidate) => !candidate.domain && hasRecentSecoDemand(candidate, now)))
      .toHaveLength(4);
    expect(ranked.filter((candidate) => !candidate.domain && !hasRecentSecoDemand(candidate, now)))
      .toHaveLength(2);
  });

  it('does not synthesize or attribute a supplied careers URL without employer identity', async () => {
    const candidate = {
      key: 'direct-careers-only',
      name: 'Employer without a known domain',
      careersUrl: 'https://jobs.employer.example/openings',
    };
    const resolveDomain = vi.fn(async () => ({ domain: null, score: 0, evidence: [], tried: 0 }));
    const traceCareers = vi.fn();
    const traceFromCareersUrl = vi.fn(async (careersUrl: string, domain: string|null) => ({
      domain,
      reachable: true,
      careersUrls: [careersUrl],
      externalHosts: [{
        host: 'tenant.ats-vendor.example',
        url: 'https://tenant.ats-vendor.example/jobs',
        text: 'Open positions',
        score: 9,
        vacancyCount: 2,
      }],
      failureStatuses: [200],
      retryable: false,
      selfHosted: false,
      via: ['known-careers-url'],
    }));

    const result = await traceCandidate(candidate, { resolveDomain, traceCareers, traceFromCareersUrl });

    expect(resolveDomain).toHaveBeenCalledWith({ name: candidate.name, city: undefined, zip: undefined });
    expect(traceCareers).not.toHaveBeenCalled();
    expect(traceFromCareersUrl).toHaveBeenCalledWith(candidate.careersUrl, null);
    expect(result).toMatchObject({ verdict: 'retry', reason: 'dominio non risolto', domain: null });
    expect(attributableTraceHosts(result)).toEqual([]);
  });

  it('keeps direct URL ownership unknown when its host differs from the resolved employer', async () => {
    const candidate = {
      key: 'ats-url-with-resolved-employer',
      name: 'Employer with an ATS career URL',
      domain: 'employer.example',
      careersUrl: 'https://jobs.vendor.example/openings',
    };
    const result = await traceCandidate(candidate, {
      traceFromCareersUrl: async (careersUrl: string, domain: string|null) => ({
        domain,
        reachable: true,
        careersUrls: [careersUrl],
        externalHosts: [],
        failureStatuses: [200],
        retryable: false,
        selfHosted: true,
        via: ['known-careers-url'],
      }),
    });

    expect(result).toMatchObject({ verdict: 'traced', domain: 'employer.example', selfHosted: null });
  });

  it('uses the redirected careers URL when deciding whether a trail is self-hosted', async () => {
    const candidate = {
      key: 'redirected-careers-url',
      name: 'Employer with a redirected career URL',
      domain: 'employer.example',
      careersUrl: 'https://careers.employer.example/openings',
    };
    const result = await traceCandidate(candidate, {
      traceFromCareersUrl: async (careersUrl: string, domain: string|null) => ({
        domain,
        reachable: true,
        careersUrls: ['https://jobs.vendor.example/openings'],
        externalHosts: [],
        failureStatuses: [200],
        retryable: false,
        selfHosted: true,
        via: ['known-careers-url'],
      }),
    });

    expect(result).toMatchObject({ verdict: 'traced', domain: 'employer.example', selfHosted: null });
  });
});

describe('vacancy extraction', () => {
  it('keeps the detail location and the full rendered description', () => {
    const html = `<script type="application/ld+json">{"@type":"JobPosting","title":"Polymechaniker/in","description":"Teaser","jobLocation":{"address":{"addressLocality":"Pfäffikon","addressRegion":"Zürich"}}}</script><div class="ff-detail__intro">Intro</div><h1>Polymechaniker/in</h1><div class="ff-detail__text"><h3>Tätigkeiten</h3><ul><li>Installation und Wartung</li><li>Service beim Kunden</li></ul></div><div class="ff-detail__information-grid"></div>`;
    const detail = extractDetailFields(html, 'https://fachkraft.ch/stellen/test/');
    expect(detail.location).toBe('Pfäffikon, Zürich');
    expect(detail.description).toContain('Installation und Wartung');
    expect(detail.description).toContain('Service beim Kunden');
    expect(detail.description.length).toBeGreaterThan('Teaser'.length);
  });

  it('extracts a full description from vendor-neutral job markup', () => {
    const html = `<h1>Warehouse Specialist</h1><div class="job-location">Winterthur</div><article class="vacancy-description"><p>We are looking for a reliable specialist.</p><ul><li>Coordinate inbound logistics</li><li>Work with the warehouse team</li></ul></article>`;
    const detail = extractDetailFields(html, 'https://example.ch/jobs/warehouse/');
    expect(detail.location).toBe('Winterthur');
    expect(detail.description).toContain('Coordinate inbound logistics');
    expect(detail.description).toContain('Work with the warehouse team');
  });

  it('uses one vacancy-scoped rendered workplace when structured location is absent', () => {
    const html = '<h1>Platform Engineer</h1>'
      + '<article class="vacancy-description"><dl class="job-location"><dd>Bellinzona</dd></dl>'
      + '<p>Plan and deliver reliable customer services.</p></article>';
    const detail = extractDetailFields(html, 'https://example.ch/jobs/platform-engineer/');
    expect(detail.location).toBe('Bellinzona');
    expect(detail.locationCandidates).toEqual([
      expect.objectContaining({ location: 'Bellinzona' }),
    ]);
    expect(resolveDetailOrListingSwissGeography(detail).geography).toMatchObject({
      location: 'Bellinzona',
      canton: 'TI',
    });
  });

  it('does not choose the first workplace from an ambiguous multi-site field', () => {
    const html = '<h1>Platform Engineer</h1>'
      + '<article class="vacancy-description"><div class="job-location">'
      + '<span class="jobgeolocation">Bellinzona</span>'
      + '<span class="jobgeolocation">Lugano</span></div>'
      + '<p>Plan and deliver reliable customer services.</p></article>';
    const detail = extractDetailFields(html, 'https://example.ch/jobs/platform-engineer/');
    expect(detail.renderedJobLocationFields).toEqual(['Bellinzona', 'Lugano']);
    expect(detail.locationCandidates).toEqual([]);
    expect(resolveDetailOrListingSwissGeography(detail).geography).toBeNull();
  });

  it('prefers the structured vacancy title and semantic detail sections', () => {
    const html = '<h1>ParMag AG</h1>'
      + '<script type="application/ld+json">' + JSON.stringify({
        '@type': 'JobPosting',
        title: 'ICT Systemengineer Linux (m/w/d), Ref. 1236',
        description: 'Kurzer Beschreibungstext der ausgeschriebenen Stelle.',
      }) + '</script>'
      + '<div class="jobdescription"><p>Kurzer Teaser.</p></div>'
      + '<div class="jobtasks"><h3>Ihre Aufgaben</h3><p>Sie betreiben Linux-Systeme.</p></div>'
      + '<div class="jobprofile"><h3>Ihr Profil</h3><p>Sie bringen Erfahrung mit.</p></div>'
      + '<div class="jobperspective"><h3>Unser Angebot</h3><p>Wir bieten Entwicklungsmöglichkeiten.</p></div>';
    const detail = extractDetailFields(html, 'https://parmag.ch/stellen/311?view=joblisting');
    expect(detail.title).toBe('ICT Systemengineer Linux (m/w/d), Ref. 1236');
    expect(detail.description).toContain('Sie betreiben Linux-Systeme.');
    expect(detail.description).toContain('Sie bringen Erfahrung mit.');
    expect(detail.description).toContain('Wir bieten Entwicklungsmöglichkeiten.');
  });

  it('uses the listing title when a detail JobPosting title is generic chrome', () => {
    const recordTitle = 'Dipl. Physiotherapeut/-in (40-100%)';
    const pageUrl = 'https://physioswiss.ch/stelleninserate/157790/dipl-physiotherapeut-in-40-100/';
    const html = `<h1>${recordTitle}</h1><script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Header',
      description: 'Eine vollständige Beschreibung der ausgeschriebenen Stelle mit Aufgaben, Anforderungen und Einsatzinformationen.',
      url: pageUrl,
    })}</script>`;

    const detail = extractRuntimeDetailFields({}, html, pageUrl, {
      recordUrl: pageUrl,
      recordTitle,
    });

    expect(detail.title).toBe(recordTitle);
  });

  it('keeps rendered geography when stale structured data disagrees with the confirmed H1', () => {
    const recordTitle = 'Dipl. Physiotherapeut/-in (40-100%)';
    const pageUrl = 'https://physioswiss.ch/stelleninserate/157790/dipl-physiotherapeut-in-40-100/';
    const recordUrl = pageUrl.replace(/\/$/, '');
    const html = `<main><h1>${recordTitle}</h1><div class="job-location">9000 St. Gallen</div>`
      + '<div class="vacancy-description"><p>Eine vollständige Beschreibung der ausgeschriebenen Stelle mit Aufgaben, Anforderungen und Einsatzinformationen für das Team.</p></div>'
      + `<script type="application/ld+json">${JSON.stringify({
        '@type': 'JobPosting',
        title: 'Header',
        description: 'Eine vollständige Beschreibung der ausgeschriebenen Stelle mit Aufgaben, Anforderungen und Einsatzinformationen für das Team.',
        url: pageUrl,
      })}</script></main>`;

    const detail = extractRuntimeDetailFields({}, html, pageUrl, {
      recordUrl,
      recordTitle,
    });

    expect(detail.location).toBe('9000 St. Gallen');
    expect(detail.locationCandidates).toEqual([
      expect.objectContaining({ location: '9000 St. Gallen' }),
    ]);
  });

  it('does not use rendered geography after a detail redirect changes record identity', () => {
    const html = '<h1>Physiotherapist</h1>'
      + '<script type="application/ld+json">'
      + JSON.stringify({
        '@type': 'JobPosting',
        title: 'Header',
        url: 'https://example.test/jobs/other/',
      })
      + '</script><div class="location">Lugano</div>';
    const detail = extractDetailFields(html, 'https://example.test/jobs/final/', {
      recordUrl: 'https://example.test/jobs/requested/',
      recordTitle: 'Physiotherapist',
    });

    expect(detail.location).toBe('');
    expect(detail.locationCandidates).toEqual([]);
  });

  // jobs.admin.ch/agroscope (#7711). Il luogo di lavoro vero sta solo in un
  // campo etichettato renderizzato, che nessun record strutturato porta: senza
  // estrarne il VALORE la pagina non corrobora nulla e l'audit legge un
  // difetto del parser dove la fonte contraddice solo se stessa.
  it('reads the value of a labelled workplace field in the three languages', () => {
    const cases: Array<[string, string[]]> = [
      [`<main><label>Arbeitsort:</label><span>Reckenholzstrasse 191, 8046 Zürich</span></main>`,
        ['Reckenholzstrasse 191, 8046 Zürich']],
      [`<main><p>Einsatzort: Bäretswil und Umgebung</p></main>`, ['Bäretswil und Umgebung']],
      [`<main><p>Arbeitsort/Region</p><p>BE-Bern</p></main>`, ['BE-Bern']],
      [`<main><p>Arbeitsort / Region</p><p>BE-Bern</p></main>`, ['BE-Bern']],
      [`<main><p>Lieu de travail : 1201 Genève</p></main>`, ['1201 Genève']],
      [`<main><h1>Postdoc</h1><p><strong>Place of work</strong>: Brig<br><strong>Start date</strong>: Immediately</p></main>`, ['Brig']],
      [`<main><h1>Chargé de cours</h1><p><strong>Lieu de travail</strong> : Brigue<br><strong>Date d’entrée</strong> : février</p></main>`, ['Brigue']],
      [`<main><div><strong>Place of work</strong>: <span><b>Zurich</b></span><br><strong>Contract</strong>: full-time</div></main>`, ['Zurich']],
      [`<main><dl><dt>Luogo di lavoro</dt><dd>6900 Lugano</dd></dl></main>`, ['6900 Lugano']],
      // Etichetta nuda: non è un luogo, e non deve diventare una prova.
      [`<main><label>Arbeitsort:</label><span></span></main>`, []],
      [`<main><label>Arbeitsort:</label><label>Pensum:</label><span>80-100%</span></main>`, []],
      // La sede dell'azienda nel chrome della pagina resta fuori scope.
      [`<main><h1>Praktikum</h1></main><footer><p>Arbeitsort: 3003 Bern</p></footer>`, []],
      [`<main><h1>Postdoc</h1><p>The place of workplace policy is Zürich.</p></main>`, []],
      [`<main><h1>Postdoc</h1><p><strong>Place of work policy</strong>: Zürich</p></main>`, []],
    ];
    for (const [html, expected] of cases) {
      expect(renderedWorkplaceLabelValues(html), html).toEqual(expected);
      expect(extractDetailFields(html, 'https://jobs.admin.ch/x/y').workplaceLabels, html).toEqual(expected);
    }
  });

  it('does not promote workplace attributes from excluded vacancy chrome', () => {
    expect(renderedWorkplaceLabelValues('<article><div data-formatted-address="Bioggio"></div><aside data-location="Bern"></aside></article>'))
      .toEqual(['Bioggio']);
    expect(renderedWorkplaceLabelValues('<article><div data-formatted-address="Bioggio"></div>'
      + '<section class="similar-jobs"><div class="job-card"><div data-location="Bern"></div></div></section>'
      + '<div class="widget"><div data-workplace="Zürich"></div></div></article>'))
      .toEqual(['Bioggio']);
  });

  it('keeps compact Arbeitsort/Region fields as source-backed geography', () => {
    for (const label of ['Arbeitsort/Region', 'Arbeitsort / Region']) {
      const detail = extractDetailFields(
        '<main><h1>HR Business Partner</h1>'
        + `<p>${label}</p><p>BE-Bern</p>`
        + '<div class="job-description">Eine ausreichend ausführliche Stellenbeschreibung für die ausgeschriebene Position.</div></main>',
        'https://opus-personal.ch/aktuelle-jobs/job.aspx/v-185428/f-op/',
      );

      expect(detail.locationCandidates, label).toEqual([{ location: 'BE-Bern' }]);
      expect(resolveDetailOrListingSwissGeography(detail, {}).geography, label)
        .toMatchObject({ location: 'BE-Bern', canton: 'BE' });
    }
  });

  it('keeps multiline workplace labels and rendered formatted addresses intact', () => {
    const coop = '<main><h1>Stv. Geschäftsführer:in Region Brig</h1>'
      + '<h4>Arbeitsort</h4><p>Coop<br><br>Region Brig, Visp, Zermatt und Goms</p></main>';
    expect(renderedWorkplaceLabelValues(coop)).toEqual([
      'Coop, Region Brig, Visp, Zermatt und Goms',
    ]);

    const smartRecruiters = '<main><h1>Solution Manager</h1>'
      + '<spl-job-location formattedAddress="Strada Regina 40, Bioggio, Canton Ticino, Switzerland"></spl-job-location>'
      + '</main>';
    expect(renderedWorkplaceLabelValues(smartRecruiters)).toEqual([
      'Strada Regina 40, Bioggio, Canton Ticino, Switzerland',
    ]);
  });

  // Regressione arsante.ch/gmo (#7322). Il JobPosting reale non ha alcun
  // jobLocation: la sede della vacancy sta solo nel blocco indirizzo renderizzato
  // in fondo alla pagina, e nessun nome di classe della cascata dice "location"
  // → il gate source-backed scartava tutti e 10 gli annunci e il crawler
  // riportava 0 job da una pagina sana.
  it('reads the vacancy geography from a rendered postal address block', () => {
    const html = `<main><article itemscope itemtype="https://schema.org/JobPosting">`
      + `<h1 itemprop="title">Assistant·e médical·e</h1>`
      + `<div itemprop="description"><p>Le Centre Médical du Léman recrute un·e assistant·e médical·e.</p></div>`
      + `<div class="contact-info text-white"><h3>Centre Médical du Léman / Arsanté</h3>`
      + `<p>17 Rue Dr-Alfred-VINCENT</p><p>1201 Genève</p>`
      + `<div class="pt-3"><p><strong>Postuler</strong></p></div></div>`
      + `</article></main>`
      + `<footer><address itemscope itemtype="http://schema.org/PostalAddress">`
      + `<div itemprop="streetAddress">Route de Chancy 59C</div>`
      + `<div itemprop="postalCode">CH-1213 Petit-Lancy</div></address></footer>`;
    const detail = extractDetailFields(html, 'https://www.arsante.ch/emploi/assistant-e-medical-e-100');
    // Il codice postale rende la coppia un indirizzo, e il municipio non deve
    // inglobare le parole del <p> successivo ("Postuler").
    expect(detail.locationCandidates).toEqual([
      expect.objectContaining({ location: '1201 Genève', addressLocality: 'Genève', postalCode: '1201' }),
    ]);
    expect(resolveDetailOrListingSwissGeography(detail, {}).geography)
      .toMatchObject({ location: '1201 Genève', canton: 'GE' });
  });

  it('uses a verified workplace label as location evidence', () => {
    const html = `<main><article itemscope itemtype="https://schema.org/JobPosting">`
      + `<h1 itemprop="title">Comptable</h1>`
      + `<div itemprop="description"><p>Poste de comptable à pourvoir dans une équipe médicale.</p></div>`
      + `<p>Lieu de travail : Genève</p></article></main>`;
    const detail = extractDetailFields(html, 'https://www.arsante.ch/emploi/comptable-96');
    expect(detail.workplaceLabels).toEqual(['Genève']);
    expect(detail.locationCandidates).toEqual([{ location: 'Genève' }]);
    expect(resolveDetailOrListingSwissGeography(detail, {}).geography)
      .toMatchObject({ location: 'Genève', canton: 'GE' });
  });

  // Regressione #7772. Una detail page che elenca anche altre posizioni porta
  // più di un container main/article: prendere il PRIMO in ordine di documento
  // corrobora la sede leggendo l'annuncio sbagliato, e il mismatch si spegne
  // proprio dove la sede pubblicata è davvero errata. La regione della vacancy
  // è quella che contiene il suo titolo.
  it('reads the workplace from the container that carries this vacancy title', () => {
    const html = `<article class="related"><h2>Altre posizioni</h2>`
      + `<label>Arbeitsort:</label><span>3003 Bern</span></article>`
      + `<article><h1>Wissenschaftliche Mitarbeiterin</h1>`
      + `<label>Arbeitsort:</label><span>Reckenholzstrasse 191, 8046 Zürich</span></article>`;
    expect(renderedWorkplaceLabelValues(html, 'Wissenschaftliche Mitarbeiterin'))
      .toEqual(['Reckenholzstrasse 191, 8046 Zürich']);
    expect(extractDetailFields(html, 'https://jobs.admin.ch/x/y').workplaceLabels)
      .toEqual(['Reckenholzstrasse 191, 8046 Zürich']);
  });

  // Il <main> avvolge sia la vacancy sia il blocco di annunci correlati: fra i
  // container ANNIDATI che contengono il titolo vince il più interno, l'unico
  // che esclude i vicini. Senza titolo riconoscibile nessun container diventa
  // owner; i candidati top-level restano disponibili tutti insieme.
  it('prefers the innermost title-bearing region and keeps all unowned siblings', () => {
    const html = `<main><article itemscope itemtype="https://schema.org/JobPosting">`
      + `<h1 itemprop="title">Comptable</h1>`
      + `<div itemprop="description"><p>Poste de comptable à pourvoir.</p></div>`
      + `<div class="contact-info"><p>1201 Genève</p></div></article>`
      + `<article class="related"><h2>Autres postes</h2>`
      + `<div class="contact-info"><p>6900 Lugano</p></div></article></main>`;
    expect(renderedPostalAddressCandidates(html, 'Comptable'))
      .toEqual([expect.objectContaining({ location: '1201 Genève' })]);
    expect(extractDetailFields(html, 'https://www.arsante.ch/emploi/comptable-96').locationCandidates)
      .toEqual([expect.objectContaining({ location: '1201 Genève' })]);
    // Nessun titolo: nessun owner viene scelto; i candidati top-level restano
    // tutti visibili senza ridurli al primo container.
    expect(renderedPostalAddressCandidates(html))
      .toEqual([
        expect.objectContaining({ location: '1201 Genève' }),
        expect.objectContaining({ location: '6900 Lugano' }),
      ]);
  });

  // L'appartenenza è un match di sottostringa: la card di un annuncio correlato
  // il cui titolo è un SUPERSET (`Comptable` ⊂ `Comptable senior`) contiene il
  // titolo cercato pure lei, ed essendo una card è più corta dell'article della
  // vacancy vera. Fra FRATELLI il più corto non vince: l'ordine di documento
  // tiene, altrimenti la sede la corroborerebbe l'annuncio vicino.
  it('keeps document order between sibling regions whose teaser title is a superset', () => {
    const html = `<article itemscope itemtype="https://schema.org/JobPosting">`
      + `<h1 itemprop="title">Comptable</h1>`
      + `<div itemprop="description"><p>Poste de comptable à pourvoir.</p></div>`
      + `<div class="contact-info"><p>1201 Genève</p></div></article>`
      + `<article class="related"><h3>Comptable senior</h3>`
      + `<div class="contact-info"><p>6900 Lugano</p></div></article>`;
    expect(renderedPostalAddressCandidates(html, 'Comptable'))
      .toEqual([expect.objectContaining({ location: '1201 Genève' })]);
    expect(extractDetailFields(html, 'https://www.arsante.ch/emploi/comptable-96').locationCandidates)
      .toEqual([expect.objectContaining({ location: '1201 Genève' })]);
  });

  // L'indirizzo dell'azienda nel chrome del sito è ripetuto identico su ogni
  // pagina: leggerlo come luogo di lavoro pubblicherebbe un default del datore
  // di lavoro inventato, che è esattamente ciò che il gate source-backed vieta.
  it('ignores an employer address that only appears in the page chrome', () => {
    const html = `<header><address><p>CH-1213 Petit-Lancy</p></address></header>`
      + `<main><article itemscope itemtype="https://schema.org/JobPosting">`
      + `<h1 itemprop="title">Comptable</h1>`
      + `<div itemprop="description"><p>Poste de comptable à pourvoir.</p></div>`
      + `<div class="contact-info"><div class="pt-3"><p><strong>Postuler</strong></p></div></div>`
      + `</article></main>`
      + `<footer><address><div itemprop="postalCode">CH-1213 Petit-Lancy</div></address></footer>`;
    const detail = extractDetailFields(html, 'https://www.arsante.ch/emploi/comptable-96');
    expect(detail.locationCandidates).toEqual([]);
    expect(resolveDetailOrListingSwissGeography(detail, {}).geography).toBeNull();
  });

  // Una via senza codice postale né municipio non è una localita: la pagina
  // psychologue-psychotherapeute-fsp-94 di arsante.ch pubblica solo "2 Place du
  // Lignon", e dedurne Vernier sarebbe geografia inventata, non source-backed.
  it('does not invent a municipality from a street-only address block', () => {
    const html = `<main><article itemscope itemtype="https://schema.org/JobPosting">`
      + `<h1 itemprop="title">Psychologue psychothérapeute FSP</h1>`
      + `<div itemprop="description"><p>Poste de psychologue à pourvoir.</p></div>`
      + `<div class="contact-info"><h3>Centre Médical du Lignon / Arsanté</h3>`
      + `<p>2 Place du Lignon</p></div>`
      + `</article></main>`;
    const detail = extractDetailFields(html, 'https://www.arsante.ch/emploi/psychologue-psychotherapeute-fsp-94');
    expect(detail.locationCandidates).toEqual([]);
  });

  it('resolves an official postal locality without treating a bare locality as Swiss', () => {
    expect(resolveSourceBackedSwissGeography({
      location: '1219 Le Lignon', addressLocality: 'Le Lignon', postalCode: '1219',
    })).toMatchObject({ location: '1219 Le Lignon', canton: 'GE' });
    expect(resolveSourceBackedSwissGeography('Le Lignon')).toBeNull();
  });

  it('accepts an official locality when structured canton evidence disambiguates it', () => {
    for (const [locality, canton] of [['Alt St. Johann', 'SG'], ['Niederuzwil', 'SG']]) {
      const evidence = {
        location: locality,
        addressLocality: locality,
        addressRegion: canton,
        addressCountry: 'CH',
      };
      expect(resolveSourceBackedSwissGeography(evidence), locality).toMatchObject({
        location: locality,
        canton,
        addressCountry: 'CH',
      });
      expect(resolveDetailOrListingSwissGeography({ locationCandidates: [evidence] }, {}).geography)
        .toMatchObject({ location: locality, canton });
    }
    expect(resolveSourceBackedSwissGeography('Alt St. Johann')).toBeNull();
    expect(resolveSourceBackedSwissGeography({
      location: 'Alt St. Johann', addressLocality: 'Alt St. Johann', addressCountry: 'CH',
    })).toBeNull();
    const mismatchedLocality = {
      location: 'Niederuzwil',
      addressLocality: 'Alt St. Johann',
      addressRegion: 'SG',
      addressCountry: 'CH',
    };
    expect(resolveSourceBackedSwissGeography(mismatchedLocality)).toBeNull();
    expect(evaluateSourceBackedSwissGeography([mismatchedLocality]).geography).toBeNull();
  });

  // Regressione arsante.ch/gmo (#6372). Il markup microdata reale mette la
  // copia dentro un <p> nidificato, non come nodo di testo diretto del div
  // itemprop: `readItempropBody` deve leggere fino alla chiusura bilanciata
  // dell'elemento itemprop, non fermarsi al primo `<` incontrato.
  it('reads a microdata description wrapped in a nested tag', () => {
    const html = `<div itemscope itemtype="https://schema.org/JobPosting"><h2 itemprop="title">Assistant·e médical·e</h2><div class="pb-2" itemprop="description"> <p>Recherche assistant·e médical·e pour rejoindre notre équipe.</p> <a href="/emploi/assistant-e-medical-e-98" itemprop="url">Plus d'informations</a></div></div>`;
    const [job] = extractMicrodata(html, 'https://www.arsante.ch/emploi');
    expect(job.title).toBe('Assistant·e médical·e');
    expect(job.description).toContain('Recherche assistant·e médical·e pour rejoindre notre équipe.');
  });

  it('still reads a meta-style itemprop content attribute', () => {
    const html = `<div itemscope itemtype="https://schema.org/JobPosting"><span itemprop="title">Comptable</span><meta itemprop="datePosted" content="2026-08-01"></div>`;
    const [job] = extractMicrodata(html, 'https://example.ch/emploi');
    expect(job.title).toBe('Comptable');
    expect(job.postedDate).toBe('2026-08-01');
  });

  it('does not end a microdata start tag at > inside a quoted attribute', () => {
    const html = '<div data-label="A > B" itemscope itemtype="https://schema.org/JobPosting">' +
      '<meta data-label="A > B" itemprop="title" content="Quote-aware Engineer">' +
      '<div data-label="A > B" itemprop="jobLocation">' +
        '<meta data-label="A > B" itemprop="addressLocality" content="Zürich">' +
        '<meta itemprop="addressCountry" content="CH">' +
      '</div></div>';
    const [job] = extractMicrodata(html, 'https://x.example/job/quoted-angle');
    expect(job).toMatchObject({
      title: 'Quote-aware Engineer',
      location: 'Zürich',
      addressCountry: 'CH',
    });
  });

  it('recovers a valid JobPosting after an unterminated quoted tag', () => {
    const html = '<div data-label="unterminated><span>broken shell</span>' +
      '<article itemscope itemtype="https://schema.org/JobPosting">' +
      '<meta itemprop="title" content="Recovered Engineer">' +
      '<div itemprop="jobLocation"><meta itemprop="addressLocality" content="Zürich">' +
      '<meta itemprop="addressRegion" content="ZH"><meta itemprop="addressCountry" content="CH"></div>' +
      '</article>';
    expect(extractMicrodata(html, 'https://x.example/jobs')).toEqual([
      expect.objectContaining({ title: 'Recovered Engineer', location: 'Zürich, ZH' }),
    ]);
  });

  it('unifies JSON-LD and microdata detail evidence without losing a foreign negative', () => {
    const html = '<h1>Sales Executive</h1><script type="application/ld+json">' + JSON.stringify({
      '@type': 'JobPosting', title: 'Sales Executive', description: 'Teaser',
    }) + '</script>' +
      '<article itemscope itemtype="https://schema.org/JobPosting">' +
      '<meta itemprop="title" content="Sales Executive">' +
      '<div itemprop="jobLocation"><meta itemprop="addressLocality" content="Geneva">' +
      '<meta itemprop="addressRegion" content="NY"><meta itemprop="addressCountry" content="US"></div>' +
      '</article><div class="job-location">Geneva</div>';
    const detail = extractDetailFields(html, 'https://x.example/job/foreign');
    expect(detail.locationCandidates).toEqual([
      expect.objectContaining({ location: 'Geneva, NY', addressCountry: 'US', addressRegion: 'NY' }),
    ]);
    expect(resolveDetailOrListingSwissGeography(detail, { location: 'Geneva' })).toMatchObject({
      geography: null,
      explicitlyForeign: true,
    });
  });

  it('does not merge a Swiss recommended JobPosting into the foreign current vacancy', () => {
    const pageUrl = 'https://x.example/job/primary';
    const html = `<h1>Primary Sales Role</h1><script type="application/ld+json">${JSON.stringify([
      {
        '@type': 'JobPosting', title: 'Primary Sales Role', url: pageUrl,
        jobLocation: { address: { addressLocality: 'Geneva', addressRegion: 'NY', addressCountry: 'US' } },
      },
      {
        '@type': 'JobPosting', title: 'Recommended Sales Role', url: 'https://x.example/job/recommended',
        jobLocation: { address: { addressLocality: 'Genève', addressRegion: 'GE', addressCountry: 'CH' } },
      },
    ])}</script>`;
    const detail = extractDetailFields(html, pageUrl);
    expect(detail.locationCandidates).toEqual([
      expect.objectContaining({ location: 'Geneva, NY', addressCountry: 'US' }),
    ]);
    expect(resolveDetailOrListingSwissGeography(detail, { location: 'Genève' })).toMatchObject({
      geography: null,
      explicitlyForeign: true,
    });
  });

  it('fails closed on sibling JobPosting records with no matching detail identity', () => {
    const html = `<h1>Careers</h1><script type="application/ld+json">${JSON.stringify([
      {
        '@type': 'JobPosting', title: 'First Role',
        jobLocation: { address: { addressLocality: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH' } },
      },
      {
        '@type': 'JobPosting', title: 'Second Role',
        jobLocation: { address: { addressLocality: 'Genève', addressRegion: 'GE', addressCountry: 'CH' } },
      },
    ])}</script>`;
    const detail = extractDetailFields(html, 'https://x.example/careers');
    expect(detail.locationCandidates).toEqual([]);
    expect(resolveDetailOrListingSwissGeography(detail, {})).toMatchObject({ geography: null });
  });

  it('fails closed on same-title URL-less JSON-LD siblings', () => {
    const html = `<h1>Sales Engineer</h1><script type="application/ld+json">${JSON.stringify([
      {
        '@type': 'JobPosting', title: 'Sales Engineer',
        jobLocation: { address: { addressLocality: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH' } },
      },
      {
        '@type': 'JobPosting', title: 'Sales Engineer',
        jobLocation: { address: { addressLocality: 'Genève', addressRegion: 'GE', addressCountry: 'CH' } },
      },
    ])}</script>`;
    const detail = extractDetailFields(html, 'https://x.example/job/current');
    expect(detail.locationCandidates).toEqual([]);
    expect(resolveDetailOrListingSwissGeography(detail, {})).toMatchObject({ geography: null });
  });

  it('resolves relative structured URLs before selecting the current JobPosting', () => {
    const pageUrl = 'https://x.example/job/current';
    const html = `<h1>Careers</h1><script type="application/ld+json">${JSON.stringify([
      {
        '@type': 'JobPosting', title: 'Current Role', url: '/job/current',
        jobLocation: { address: { addressLocality: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH' } },
      },
      {
        '@type': 'JobPosting', title: 'Other Role', url: '/job/other',
        jobLocation: { address: { addressLocality: 'Genève', addressRegion: 'GE', addressCountry: 'CH' } },
      },
    ])}</script>`;
    const detail = extractDetailFields(html, pageUrl);
    expect(detail.locationCandidates).toEqual([
      expect.objectContaining({ location: 'Zürich, ZH', addressCountry: 'CH' }),
    ]);
  });

  it('gives an exact structured URL precedence over a URL-less title match', () => {
    const pageUrl = 'https://x.example/job/current';
    const html = `<h1>Rendered Recommended Role</h1><script type="application/ld+json">${JSON.stringify([
      {
        '@type': 'JobPosting', title: 'Canonical Current Role', url: pageUrl,
        jobLocation: { address: { addressLocality: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH' } },
      },
      {
        '@type': 'JobPosting', title: 'Rendered Recommended Role',
        jobLocation: { address: { addressLocality: 'Geneva', addressRegion: 'NY', addressCountry: 'US' } },
      },
    ])}</script>`;
    const detail = extractDetailFields(html, pageUrl);
    expect(detail.locationCandidates).toEqual([
      expect.objectContaining({ location: 'Zürich, ZH', addressCountry: 'CH' }),
    ]);
    expect(detail.authoritativeLocationConflict).toBe(false);
  });

  it('keeps complementary current-job microdata and fails closed on cross-format conflict', () => {
    const pageUrl = 'https://x.example/job/current';
    const html = `<h1>Current Engineer</h1><script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting', title: 'Current Engineer', url: pageUrl,
      jobLocation: { address: { addressLocality: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH' } },
    })}</script>` +
      '<article itemscope itemtype="https://schema.org/JobPosting">' +
      '<meta itemprop="title" content="Current Engineer">' +
      '<div itemprop="jobLocation"><meta itemprop="addressLocality" content="Geneva">' +
      '<meta itemprop="addressRegion" content="NY"><meta itemprop="addressCountry" content="US"></div>' +
      '</article>';
    const detail = extractDetailFields(html, pageUrl);
    expect(detail.locationCandidates).toHaveLength(2);
    expect(detail.authoritativeLocationConflict).toBe(true);
    expect(resolveDetailOrListingSwissGeography(detail, {})).toMatchObject({
      geography: null,
      explicitlyForeign: true,
    });
  });

  it('never raises the authoritative conflict on evidence that merely disagrees within Switzerland', () => {
    // The flag is the only input allowed to quarantine a single record in the
    // batch parsers (#7702): raising it without an explicitly foreign candidate
    // would let a live Swiss vacancy disappear from the published slice instead
    // of failing the batch closed. Two Swiss representations that name
    // different municipalities disagree, but neither excludes the vacancy.
    const pageUrl = 'https://x.example/job/current';
    const html = `<h1>Current Engineer</h1><script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting', title: 'Current Engineer', url: pageUrl,
      jobLocation: { address: { addressLocality: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH' } },
    })}</script>` +
      '<article itemscope itemtype="https://schema.org/JobPosting">' +
      '<meta itemprop="title" content="Current Engineer">' +
      '<div itemprop="jobLocation"><meta itemprop="addressLocality" content="Lausanne">' +
      '<meta itemprop="addressRegion" content="VD"><meta itemprop="addressCountry" content="CH"></div>' +
      '</article>';
    const detail = extractDetailFields(html, pageUrl);
    expect(detail.locationCandidates).toHaveLength(2);
    expect(detail.authoritativeLocationConflict).toBe(false);
  });

  it('always ships an explicitly foreign candidate alongside the authoritative conflict', () => {
    // Contract the batch parsers rely on to tell an exclusion the source proved
    // from evidence that merely disagrees: whenever the flag is up, the foreign
    // record that raised it is among `locationCandidates`.
    const pageUrl = 'https://x.example/job/current';
    const conflicting = [
      '<div itemprop="jobLocation"><meta itemprop="addressLocality" content="Geneva">'
        + '<meta itemprop="addressRegion" content="NY"><meta itemprop="addressCountry" content="US"></div>',
      '<div itemprop="jobLocation"><meta itemprop="addressLocality" content="Berlin">'
        + '<meta itemprop="addressRegion" content="Berlin"></div>',
    ];
    for (const jobLocation of conflicting) {
      const html = `<h1>Current Engineer</h1><script type="application/ld+json">${JSON.stringify({
        '@type': 'JobPosting', title: 'Current Engineer', url: pageUrl,
        jobLocation: { address: { addressLocality: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH' } },
      })}</script>`
        + '<article itemscope itemtype="https://schema.org/JobPosting">'
        + '<meta itemprop="title" content="Current Engineer">'
        + `${jobLocation}</article>`;
      const detail = extractDetailFields(html, pageUrl);
      expect(detail.authoritativeLocationConflict).toBe(true);
      expect(detail.locationCandidates.some(
        (candidate) => evaluateSourceBackedSwissGeography([candidate]).explicitlyForeign,
      )).toBe(true);
    }
  });

  it('detects authoritative foreign subdivision evidence without addressCountry', () => {
    const pageUrl = 'https://x.example/job/current';
    const html = `<h1>Current Engineer</h1><script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting', title: 'Current Engineer', url: pageUrl,
      jobLocation: { address: { addressLocality: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH' } },
    })}</script>` +
      '<article itemscope itemtype="https://schema.org/JobPosting">' +
      '<meta itemprop="title" content="Current Engineer">' +
      '<div itemprop="jobLocation"><meta itemprop="addressLocality" content="Berlin">' +
      '<meta itemprop="addressRegion" content="Berlin"></div></article>';
    const detail = extractDetailFields(html, pageUrl);
    expect(detail.authoritativeLocationConflict).toBe(true);
    expect(resolveDetailOrListingSwissGeography(detail, {})).toMatchObject({
      geography: null,
      explicitlyForeign: true,
    });
  });

  it('accepts colliding Swiss canton codes only when the locality corroborates them', () => {
    const herisau = {
      location: 'Herisau', addressLocality: 'Herisau', addressRegion: 'AR', postalCode: '9102',
    };
    expect(evaluateSourceBackedSwissGeography([herisau])).toMatchObject({
      geography: { location: 'Herisau', canton: 'AR' },
      explicitlyForeign: false,
    });

    const foreignArkansas = {
      location: 'North Little Rock',
      addressLocality: 'North Little Rock',
      addressRegion: 'AR',
      postalCode: '72116',
    };
    expect(resolveDetailOrListingSwissGeography(
      { locationCandidates: [foreignArkansas] },
      herisau,
    )).toMatchObject({ geography: null, explicitlyForeign: true });
  });

  it('fails closed on a tenant-flagged locationGateRejected without falling back to listing evidence', () => {
    // A tenant-specific extractor (e.g. Apleona's canton-suffix gate) can
    // verify and explicitly refuse a candidate; that refusal must not be
    // silently overridden by a generic listing fallback re-deriving a
    // different geography for the same row.
    const detail = { locationGateRejected: true, locationCandidates: [] };
    expect(resolveDetailOrListingSwissGeography(detail, { location: 'Lugano, ZH' })).toMatchObject({
      geography: null,
      explicitlyForeign: true,
    });
  });

  describe('localita dal testo libero: NPA variabile contro NPA di boilerplate', () => {
    // Le tre pagine misurate su physioswiss.ch il 2026-09-06: l'NPA
    // dell'annuncio cambia, `3013 Bern` (la sede dell'associazione) no.
    const pages = [
      'Physiotherapeut/in gesucht. Arbeitsort: 4528 Zuchwil. Physioswiss, Centralbahnplatz, 3013 Bern',
      'Physiotherapeutin 80-100%. Unsere Praxis in 9472 Grabs sucht Sie. Physioswiss, 3013 Bern',
      'Wir suchen fuer 4600 Olten eine Fachperson. Physioswiss, 3013 Bern',
    ];
    const perPage = pages.map((text) => freeTextPostalCandidates(text));

    it('tiene fuori dai candidati un NPA senza comune e una parola di tutti i giorni', () => {
      // `1271` e' un NPA reale (Givrins VD) e `Euro` non e' un comune; `alle`
      // e' un comune del Giura e la parola tedesca «tutti».
      expect(freeTextPostalCandidates('Lohn ab 1271 Euro pro Woche')).toEqual([]);
      expect(freeTextPostalCandidates('Wir bieten 2900 Alle Mitarbeitenden eine Zulage')).toEqual([]);
      expect(freeTextPostalCandidates('Postfach 9490 Vaduz')).toEqual([]);
    });

    it('riconosce come boilerplate l\'NPA che il datore ripete sulle sue pagine', () => {
      expect(constantPostalLocations(perPage)).toEqual(['3013 bern']);
      // Una pagina sola non ha varianza da osservare: `null`, non «niente e'
      // boilerplate», o la sede passerebbe per posto di lavoro.
      expect(constantPostalLocations(perPage.slice(0, 1))).toBeNull();
    });

    it('tiene la sede fra i boilerplate anche se una pagina non la stampa', () => {
      // Il quorum e' una FRAZIONE delle pagine, non «tutte»: con l'apparteneza
      // stretta bastava un footer variante — qui la sesta pagina, che nomina
      // solo l'annuncio — per far uscire `3013 Bern` dal set. E il set stretto
      // si restringe col numero di pagine, che validatore (campione) e runtime
      // (listing intero) NON vedono uguale: il fallimento viveva esattamente
      // dove il campione non arriva.
      const conVariante = [
        ...pages,
        'Wir suchen fuer 8004 Zürich eine Fachperson. Physioswiss, 3013 Bern',
        'Praxis in 2552 Orpund. Physioswiss, 3013 Bern',
        'Stelle in 8618 Oetwil am See. Bewerbung an unsere Geschaeftsstelle',
      ].map((text) => freeTextPostalCandidates(text));
      const boilerplate = constantPostalLocations(conVariante);
      expect(boilerplate).toContain('3013 bern');
      // E' questa la riga che prima pubblicava la sede del datore come posto
      // di lavoro: la sua unica coppia e' il boilerplate.
      expect(variablePostalGeography(
        freeTextPostalCandidates('Offene Stelle. Physioswiss, Centralbahnplatz, 3013 Bern'),
        boilerplate,
      ).geography).toBeNull();
      // Scala-invariante: il campione a 3 pagine e il run intero a 6 danno lo
      // stesso verdetto sulla sede.
      expect(constantPostalLocations(perPage)).toContain('3013 bern');
    });

    it('accetta l\'NPA variabile dell\'annuncio e rifiuta quello costante di boilerplate', () => {
      const boilerplate = constantPostalLocations(perPage);
      expect(variablePostalGeography(perPage[0], boilerplate).geography)
        .toMatchObject({ location: '4528 Zuchwil', canton: 'SO' });
      // La stessa pagina senza il confronto fra pagine non decide nulla.
      expect(variablePostalGeography(perPage[0], null).geography).toBeNull();
      // Rimasto il solo NPA di boilerplate, non c'e' localita' da pubblicare.
      expect(variablePostalGeography(
        freeTextPostalCandidates('Physioswiss, 3013 Bern'),
        boilerplate,
      ).geography).toBeNull();
      // Due NPA variabili sulla stessa pagina sono un'ambiguita' che la pagina
      // non scioglie: sceglierne uno fabbricherebbe la localita'.
      expect(variablePostalGeography(
        freeTextPostalCandidates('Einsatzorte: 4528 Zuchwil und 9472 Grabs. Physioswiss, 3013 Bern'),
        boilerplate,
      ).geography).toBeNull();
    });

    it('resta dietro la guardia source-backed: la prosa non copre un campo strutturato', () => {
      const context = {
        postalTextCandidates: perPage[0],
        boilerplatePostalLocations: constantPostalLocations(perPage),
      };
      // Nessun campo strutturato su detail o listing: la prosa e' l'ultima
      // risorsa e la riga si pubblica invece di essere scartata.
      expect(resolveDetailOrListingSwissGeography({}, {}, context).geography)
        .toMatchObject({ location: '4528 Zuchwil', canton: 'SO' });
      // Un campo strutturato c'e': decide quello, il testo non lo scavalca.
      expect(resolveDetailOrListingSwissGeography({ location: 'Lugano' }, {}, context).geography)
        .toMatchObject({ location: 'Lugano', canton: 'TI' });
      // Evidenza estera esplicita resta un rifiuto, contesto o no.
      expect(resolveDetailOrListingSwissGeography(
        { locationGateRejected: true }, {}, context,
      ).geography).toBeNull();
      // Senza contesto (ogni chiamante che non ha visto le altre pagine) il
      // comportamento e' quello di prima.
      expect(resolveDetailOrListingSwissGeography({}, {}).geography).toBeNull();
    });
  });

  it('propagates authoritative microdata country evidence', () => {
    const html = '<div itemscope itemtype="https://schema.org/JobPosting">' +
      '<span itemprop="title">Network Engineer</span>' +
      '<span itemprop="addressLocality">Geneva</span>' +
      '<span itemprop="addressRegion">NY</span>' +
      '<meta itemprop="addressCountry" content="US"></div>';
    const [job] = extractMicrodata(html, 'https://x.example/job/2');
    expect(job).toMatchObject({ location: 'Geneva, NY', addressCountry: 'US' });
    expect(resolveDetailOrListingSwissGeography(job).geography).toBeNull();
  });

  it('keeps sibling microdata jobLocation containers independent', () => {
    const html = '<div itemscope itemtype="https://schema.org/JobPosting">' +
      '<span itemprop="title">Network Engineer</span>' +
      '<div itemprop="jobLocation" itemscope itemtype="https://schema.org/Place">' +
        '<span itemprop="addressLocality">Paris</span><meta itemprop="addressCountry" content="FR">' +
      '</div>' +
      '<div itemprop="jobLocation" itemscope itemtype="https://schema.org/Place">' +
        '<span itemprop="addressLocality">Zürich</span><span itemprop="addressRegion">ZH</span>' +
        '<meta itemprop="addressCountry" content="CH">' +
      '</div>' +
      '</div>';
    const [job] = extractMicrodata(html, 'https://x.example/job/3');
    expect(job.locationCandidates).toEqual([
      expect.objectContaining({ location: 'Paris', addressCountry: 'FR', addressLocality: 'Paris' }),
      expect.objectContaining({ location: 'Zürich, ZH', addressCountry: 'CH', addressLocality: 'Zürich', addressRegion: 'ZH' }),
    ]);
    expect(resolveDetailOrListingSwissGeography(job).geography).toMatchObject({
      location: 'Zürich, ZH', canton: 'ZH', addressCountry: 'CH',
    });
  });

  // SKAN (#17539): SuccessFactors puts the workplace only in streetAddress.
  it('reads a street-only "<locality>, <ISO>" microdata address as locality and country', () => {
    const page = (street: string, successFactors = true) => (successFactors ? '<span data-careersite-propertyid="title">Team Lead ICT</span>' : '') +
      '<div itemscope itemtype="http://schema.org/JobPosting">' +
      '<span itemprop="jobLocation" itemscope itemtype="http://schema.org/Place">' +
        '<span itemprop="address" itemscope itemtype="http://schema.org/PostalAddress">' +
          `<meta itemprop="streetAddress" content="${street}"></span></span>` +
      '<span itemprop="title">Team Lead ICT</span></div>';
    const [swiss] = extractMicrodata(page('Allschwil, CH'), 'https://jobs.skan.com/job/1');
    expect(swiss.locationCandidates).toEqual([{ location: 'Allschwil', addressCountry: 'CH' }]);
    expect(resolveDetailOrListingSwissGeography(swiss).geography).toMatchObject({
      location: 'Allschwil', canton: 'BL', addressCountry: 'CH',
    });
    const [foreign] = extractMicrodata(page('Lörrach, DE'), 'https://jobs.skan.com/job/2');
    expect(foreign.locationCandidates).toEqual([{ location: 'Lörrach', addressCountry: 'DE' }]);
    expect(resolveDetailOrListingSwissGeography(foreign).geography).toBeNull();
    for (const street of ['Allschwil, BL', 'Paris, FR', 'Hauptstrasse, CH', 'Hauptstrasse 1, CH', 'Allschwil']) {
      const [job] = extractMicrodata(page(street), 'https://jobs.skan.com/job/3');
      expect(job.locationCandidates).toEqual([]);
    }
    const [untrustedSource] = extractMicrodata(page('Allschwil, CH', false), 'https://jobs.example/job/4');
    expect(untrustedSource.locationCandidates).toEqual([]);
  });

  it('reads a street-only "<locality>, <ISO>" JSON-LD address as locality and country', () => {
    const address = {
      '@type': 'Place',
      address: { '@type': 'PostalAddress', streetAddress: 'Allschwil, CH' },
    };
    expect(schemaJobLocationCandidates(address)).toEqual([]);
    expect(schemaJobLocationCandidates(address, { allowStreetOnlyAddress: true })).toEqual([{
      location: 'Allschwil', addressCountry: 'CH', addressLocality: '', addressRegion: '', postalCode: '', streetAddress: '',
    }]);
    expect(schemaJobLocationCandidates({
      address: { streetAddress: 'Gewerbestrasse 16', addressLocality: 'Allschwil', addressCountry: 'CH' },
    })).toEqual([expect.objectContaining({ location: 'Allschwil', streetAddress: 'Gewerbestrasse 16' })]);

    const jsonLdPage = (street: string, successFactors = true) =>
      (successFactors ? '<script src="https://sp-prod.candidateui.com/build/csb.esm.js"></script>' : '') +
      `<script type="application/ld+json">${JSON.stringify({
        '@type': 'JobPosting', title: 'Team Lead ICT',
        jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', streetAddress: street } },
      })}</script>`;
    const [swiss] = extractJsonLd(jsonLdPage('Allschwil, CH'), 'https://jobs.skan.com/job/1');
    expect(swiss.locationCandidates).toEqual([{
      location: 'Allschwil', addressCountry: 'CH', addressLocality: '', addressRegion: '', postalCode: '', streetAddress: '',
    }]);
    const [street] = extractJsonLd(jsonLdPage('Hauptstrasse, CH'), 'https://jobs.skan.com/job/2');
    expect(street.locationCandidates).toEqual([]);
    const [untrustedSource] = extractJsonLd(jsonLdPage('Allschwil, CH', false), 'https://jobs.example/job/3');
    expect(untrustedSource.locationCandidates).toEqual([]);
  });

  it('balances nested same-name microdata containers without crossing jobs', () => {
    const html = [
      '<article itemscope itemtype="https://schema.org/JobPosting">',
      '<div><div itemprop="title"><span>First nested role</span></div></div>',
      '<div itemprop="jobLocation"><div><span itemprop="addressLocality">Zürich</span></div></div>',
      '</article>',
      '<article itemscope itemtype="https://schema.org/JobPosting">',
      '<div><div itemprop="title"><span>Second nested role</span></div></div>',
      '<div itemprop="jobLocation"><div><span itemprop="addressLocality">Lausanne</span></div></div>',
      '</article>',
    ].join('');
    expect(extractMicrodata(html, 'https://x.example/jobs')).toEqual([
      expect.objectContaining({ title: 'First nested role', location: 'Zürich' }),
      expect.objectContaining({ title: 'Second nested role', location: 'Lausanne' }),
    ]);
  });

  it('indexes microdata in linear total input rather than rescanning the page per job', () => {
    const count = 160;
    const html = Array.from({ length: count }, (_, index) =>
      `<article data-label="A > B" itemscope itemtype="https://schema.org/JobPosting">`
      + `<div><div itemprop="title"><span>Role ${index}</span></div></div>`
      + '<div itemprop="jobLocation"><span itemprop="addressLocality">Zürich</span></div>'
      + '</article>').join('');
    const scans: Array<{sourceLength: number, tagCount: number}> = [];
    const jobs = extractMicrodata(html, 'https://x.example/jobs', {
      onIndex: (metrics) => scans.push(metrics),
    });
    expect(jobs).toHaveLength(count);
    expect(scans.length).toBeLessThanOrEqual((2 * count) + 1);
    expect(scans.reduce((sum, scan) => sum + scan.sourceLength, 0))
      .toBeLessThanOrEqual(html.length * 3);
  });

  it('collapses a slug+id path into a template', () => {
    expect(pathTemplate('/annunci-lavoro/Ocean-Freight-Specialist-662670289.htm')).toBe('/annunci-lavoro/*');
    expect(pathTemplate('/chi-siamo')).toBe('/chi-siamo');
  });

  it('reads a listing from link shape when there is no structured data', () => {
    const links = [
      { url: 'https://x.example/annunci-lavoro/Autista-Categoria-CE-111111.htm', text: 'Autista Categoria CE' },
      { url: 'https://x.example/annunci-lavoro/Magazziniere-Turni-222222.htm', text: 'Magazziniere Turni' },
      { url: 'https://x.example/chi-siamo', text: 'Chi siamo' },
    ];
    const out = extractByTemplate(links, 'https://x.example/');
    expect(out).toHaveLength(2);
    expect(out[0].via).toBe('template');
  });

  it('refuses a repeated template that is not vacancy-shaped', () => {
    const links = [
      { url: 'https://x.example/news/qualcosa-di-nuovo-111111', text: 'Qualcosa di nuovo' },
      { url: 'https://x.example/news/altra-notizia-222222', text: 'Altra notizia' },
    ];
    expect(extractByTemplate(links, 'https://x.example/')).toEqual([]);
  });

  it('prefers JSON-LD over anything inferred', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Autista CE',
      url: 'https://x.example/j/1',
      hiringOrganization: { name: 'Trasporti SA' },
      jobLocation: { address: { addressLocality: 'Chiasso' } },
      datePosted: '2026-08-01',
    })}</script>`;
    const [job] = extractJsonLd(html, 'https://x.example/');
    expect(job).toMatchObject({ title: 'Autista CE', company: 'Trasporti SA', location: 'Chiasso', via: 'jsonld' });
  });

  it('keeps multiple inline JobPosting nodes distinct when the source omits URLs', () => {
    const pageUrl = 'https://x.example/stellen/';
    const posting = (title: string, datePosted: string) => ({
      '@type': 'JobPosting',
      title,
      description: 'Eine ausreichend lange Stellenbeschreibung mit mehreren Worten und konkreten Aufgaben für die ausgeschriebene Position.',
      datePosted,
      jobLocation: { address: { addressLocality: 'Chur', addressCountry: 'CH' } },
    });
    const html = [posting('CAD-Zeichner', '2026-09-10'), posting('Bauführer', '2026-09-11')]
      .map((node) => `<script type="application/ld+json">${JSON.stringify(node)}</script>`)
      .join('');

    const jobs = extractJsonLd(html, pageUrl);
    expect(jobs).toHaveLength(2);
    expect(new Set(jobs.map((job) => job.url)).size).toBe(2);
    expect(jobs.every((job) => job.url.startsWith(`${pageUrl}#job-`))).toBe(true);
    expect(jobs.every((job) => job.sourceUrl === pageUrl)).toBe(true);
  });

  it('keeps structured discriminators in URL-less identities while ignoring freshness fields', () => {
    const pageUrl = 'https://x.example/stellen/';
    const posting = (identifier: string, dateModified: string) => ({
      '@type': 'JobPosting',
      title: 'Fachperson Betreuung',
      description: 'Eine ausreichend lange Stellenbeschreibung mit mehreren Worten und konkreten Aufgaben für die ausgeschriebene Position.',
      datePosted: '2026-09-10',
      dateModified,
      validThrough: '2026-12-31',
      identifier: { name: 'requisition', value: identifier },
      employmentType: 'FULL_TIME',
      hiringOrganization: { name: 'Grischa Personal AG' },
      jobLocation: { address: { addressLocality: 'Chur', addressCountry: 'CH' } },
    });
    const html = [
      posting('REQ-100', '2026-09-11'),
      posting('REQ-100', '2026-09-12'),
      posting('REQ-200', '2026-09-11'),
    ].map((node) => `<script type="application/ld+json">${JSON.stringify(node)}</script>`).join('');

    const jobs = extractJsonLd(html, pageUrl);
    expect(jobs[0].url).toBe(jobs[1].url);
    expect(jobs[0].url).not.toBe(jobs[2].url);
  });

  it('selects the matching inline record when a detail fetch returns the shared source page', () => {
    const pageUrl = 'https://x.example/stellen/';
    const posting = (identifier: string, title: string, location: string, description: string) => ({
      '@type': 'JobPosting',
      title,
      description,
      identifier,
      jobLocation: { address: { addressLocality: location, addressCountry: 'CH' } },
    });
    const html = [
      posting('REQ-100', 'Fachperson Betreuung', 'Chur', 'Erste Beschreibung mit eigenen Aufgaben und eigener Ortsangabe.'),
      posting('REQ-200', 'Sachbearbeiter Einkauf', 'Zürich', 'Zweite Beschreibung mit anderen Aufgaben und anderer Ortsangabe.'),
    ].map((node) => `<script type="application/ld+json">${JSON.stringify(node)}</script>`).join('');
    const [first, second] = extractJsonLd(html, pageUrl);

    const detail = extractRuntimeDetailFields({}, html, pageUrl, { recordUrl: second.url });
    expect(detail.title).toBe('Sachbearbeiter Einkauf');
    expect(detail.location).toBe('Zürich');
    expect(detail.description).toContain('Zweite Beschreibung');
    expect(detail.description).not.toContain('Erste Beschreibung');
    expect(first.url).not.toBe(second.url);
  });

  it('does not merge an explicitly different same-title inline representation', () => {
    const pageUrl = 'https://x.example/stellen/';
    const html = `<h1>Careers</h1><script type="application/ld+json">${JSON.stringify([
      {
        '@type': 'JobPosting',
        title: 'Primary Role',
        description: 'Primary description with its own duties and location evidence.',
        identifier: 'REQ-100',
        jobLocation: { address: { addressLocality: 'Chur', addressCountry: 'CH' } },
      },
      {
        '@type': 'JobPosting',
        title: 'Secondary Role',
        description: 'Secondary description with different duties and location evidence.',
        identifier: 'REQ-200',
        jobLocation: { address: { addressLocality: 'Zürich', addressCountry: 'CH' } },
      },
    ])}</script>` +
      '<article itemscope itemtype="https://schema.org/JobPosting">'
      + '<meta itemprop="title" content="Primary Role">'
      + '<meta itemprop="url" content="https://x.example/stellen/other">'
      + '<div itemprop="jobLocation"><meta itemprop="addressLocality" content="Lausanne">'
      + '<meta itemprop="addressCountry" content="CH"></div></article>';
    const [primary] = extractJsonLd(html, pageUrl);

    const detail = extractRuntimeDetailFields({}, html, pageUrl, { recordUrl: primary.url });
    expect(detail.title).toBe('Primary Role');
    expect(detail.location).toBe('Chur');
    expect(detail.description).toContain('Primary description');
    expect(detail.description).not.toContain('Secondary description');
    expect(detail.location).not.toContain('Lausanne');
  });

  it('preserves country evidence and every JSON-LD job location', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Network Engineer',
      jobLocation: [
        { address: { addressLocality: 'Paris', addressCountry: 'FR' } },
        { address: { addressLocality: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH' } },
      ],
    })}</script>`;
    const [job] = extractJsonLd(html, 'https://x.example/job/1');
    expect(job.locationCandidates).toEqual([
      expect.objectContaining({ location: 'Paris', addressCountry: 'FR', addressLocality: 'Paris' }),
      expect.objectContaining({ location: 'Zürich, ZH', addressCountry: 'CH', addressLocality: 'Zürich', addressRegion: 'ZH' }),
    ]);
    expect(resolveDetailOrListingSwissGeography(job).geography).toMatchObject({
      location: 'Zürich, ZH',
      canton: 'ZH',
      addressCountry: 'CH',
    });
  });

  it('preserves every address candidate inside one JSON-LD Place', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Platform Engineer',
      jobLocation: {
        '@type': 'Place',
        address: [
          { addressLocality: 'Paris', addressCountry: 'FR' },
          { addressLocality: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH' },
        ],
      },
    })}</script>`;
    const [job] = extractJsonLd(html, 'https://x.example/job/address-array');
    expect(job.locationCandidates).toEqual([
      expect.objectContaining({ location: 'Paris', addressCountry: 'FR' }),
      expect.objectContaining({ location: 'Zürich, ZH', addressCountry: 'CH' }),
    ]);
    expect(resolveDetailOrListingSwissGeography(job).geography).toMatchObject({
      location: 'Zürich, ZH', canton: 'ZH', addressCountry: 'CH',
    });
  });

  it('recovers JSON-LD that a CMS entity-escaped', () => {
    const escaped = '<script type="application/ld+json">{&quot;@type&quot;:&quot;JobPosting&quot;,&quot;title&quot;:&quot;Autista CE&quot;}</script>';
    expect(extractJsonLd(escaped, 'https://x.example/')).toHaveLength(1);
  });

  it('recovers JSON-LD carrying raw control characters inside a string', () => {
    // jobs.csd.ch ships a rich-text description interpolated into JSON-LD with
    // unescaped newlines. `JSON.parse` rejects any U+0000-U+001F inside a
    // string literal, both attempts failed, and the block was dropped in
    // silence — after which csd-engineers-job-parser.mjs substituted a
    // title-derived description and the loss looked like real data.
    const raw = '{"@type":"JobPosting","title":"Bauingenieur:in","description":"Aufgaben:\n- Planung\n- Bauleitung"}';
    const html = `<script type="application/ld+json">${raw}</script>`;
    const [job] = extractJsonLd(html, 'https://jobs.csd.example/jobs/1');
    expect(job).toMatchObject({ title: 'Bauingenieur:in' });
    expect(job.description).toContain('Planung');
    expect(job.description).toContain('Bauleitung');
  });

  it('recovers JSON-LD that is entity-escaped AND carries a raw control character', () => {
    // The two defects are independent, so a CMS can ship both at once: the
    // block needs entity decoding to become JSON at all, and control-char
    // escaping to survive `JSON.parse`. Chaining the repairs (escaping only
    // the raw text, after entity-decoding already failed) left this case
    // discarded — caught by the review of PR #9161.
    const raw = '{&quot;@type&quot;:&quot;JobPosting&quot;,&quot;title&quot;:&quot;Autista CE&quot;,&quot;description&quot;:&quot;Aufgaben:\n- Fahren&quot;}';
    const [job] = extractJsonLd(`<script type="application/ld+json">${raw}</script>`, 'https://x.example/');
    expect(job).toMatchObject({ title: 'Autista CE' });
    expect(job.description).toContain('Fahren');
  });

  it('leaves control characters BETWEEN tokens alone and still drops real garbage', () => {
    // Newlines outside a string literal are legal JSON whitespace: escaping
    // them blindly would corrupt every pretty-printed block on the web.
    const pretty = '<script type="application/ld+json">\n  {\n    "@type": "JobPosting",\n    "title": "Zeichner:in"\n  }\n</script>';
    expect(extractJsonLd(pretty, 'https://x.example/')).toHaveLength(1);
    // A genuinely malformed block must keep being discarded — the recovery
    // must not become a parser that invents structure.
    expect(extractJsonLd('<script type="application/ld+json">{"@type":"JobPosting",</script>', 'https://x.example/')).toHaveLength(0);
  });

  it('scores a page with no vacancy signal at zero', () => {
    const { score } = scoreVacancyPage('<html><body><p>Certificazioni e qualita</p></body></html>', 'https://sgs.example/', []);
    expect(score).toBe(0);
  });

  it('strips scripts and styles from text', () => {
    expect(textOf('<style>a{}</style><script>var x=1</script><p>Ciao</p>')).toBe('Ciao');
  });

  // Regressione hotel-international (2026-08-24). `/it/jobs/` dell'albergo non
  // ha UN annuncio — dice che le candidature si mandano per posta a gennaio —
  // ma linka il carosello promozionale del sito, nove `/it/offerte/<slug>/`.
  // Con `offerte` fra i token forti quel cluster prendeva il bonus job-ish,
  // vinceva senza concorrenti e quattro offerte di camere sono finite in
  // produzione come annunci di lavoro.
  it('rifiuta il carosello promozionale di un albergo sulla sua pagina jobs', () => {
    const links = [
      { url: 'https://hotel.example/it/offerte/offerta-speciale-3-notti/', text: 'Offerta speciale 3 notti' },
      { url: 'https://hotel.example/it/offerte/prenota-senza-carta-di-credito/', text: 'Prenota SENZA carta di credito!' },
      { url: 'https://hotel.example/it/offerte/perche-prenotare-direttamente/', text: 'Perché prenotare direttamente' },
      { url: 'https://hotel.example/it/offerte/weekend-romantico/', text: 'Weekend romantico' },
    ];
    expect(extractByTemplate(links, 'https://hotel.example/it/jobs/')).toEqual([]);
  });

  it('riconosce ancora «offerte di lavoro», che e\' il senso legittimo del token', () => {
    const links = [
      { url: 'https://x.example/offerte-di-lavoro/autista-ce-111111/', text: 'Autista categoria CE' },
      { url: 'https://x.example/offerte-di-lavoro/magazziniere-222222/', text: 'Magazziniere turni' },
    ];
    expect(extractByTemplate(links, 'https://x.example/')).toHaveLength(2);
  });

  it('distingue i token forti da quelli che valgono solo accanto a una parola di lavoro', () => {
    expect(isVacancyPath('/it/annunci-lavoro/*')).toBe(true);
    expect(isVacancyPath('/de/offene-stellen/*')).toBe(true);
    expect(isVacancyPath('/fr/emploi/*')).toBe(true);
    // Ambigui da soli...
    expect(isVacancyPath('/it/offerte/*/')).toBe(false);
    expect(isVacancyPath('/it/posti/*/')).toBe(false);
    expect(isVacancyPath('/it/hotel-3-stelle/*/')).toBe(false);
    // ...ma non accanto a una parola di lavoro.
    expect(isVacancyPath('/it/offerte-lavoro/*/')).toBe(true);
    expect(isVacancyPath('/it/offerte-di-impiego/*/')).toBe(true);
    expect(isVacancyPath('/de/stellenangebote/*/')).toBe(true);
  });
});

describe('e\' davvero un annuncio di lavoro?', () => {
  // Estratto reale della pagina promo che il crawler pubblicava come "lavoro".
  const promoAlbergo = `Prenotare Garanzia del miglior prezzo Prenota qui e ricevi il Ticino-Ticket
    Offerta speciale 3 notti 3 Pernottamenti consecutivi scontati fino al 15% e incluso ricco buffet
    della prima colazione prenotabile solo qui sul nostro sito Internet Prenota ora - paga alla partenza
    Conferma immediata tramite e-mail Prenotazione sicura. da 240 CHF Doppia Classic con vista laterale
    aria condizionata WiFi gratuito Camere Giardino e piscina Check-in dalle 14:00
    scegli la tariffa che ti permette di prenotare senza dover inserire i dati della carta di credito`;

  // Annuncio vero di un albergo: porta lo STESSO chrome di sito (camere,
  // colazione, prenota) piu' cio' che una promo non ha mai.
  const annuncioAlbergo = `Prenota la tua camera Camere Colazione Piscina Wellness
    Receptionist 80-100% Le tue mansioni: accoglienza degli ospiti, gestione delle prenotazioni,
    check-in e check-out. Il tuo profilo: esperienza nel settore alberghiero, ottime conoscenze
    di italiano e tedesco. Ti offriamo: un contratto a tempo indeterminato, stipendio secondo il CCNL.
    Invia la tua candidatura con curriculum vitae all'ufficio del personale. Sede di lavoro: Lugano.`;

  const paginaAziendale = `Chi siamo La nostra storia dal 1906 Il nostro team Rassegna stampa
    Dove siamo Come raggiungerci Contatti Impressum Protezione dei dati`;

  it('boccia il contenuto promozionale', () => {
    const g = gradeJobLike(promoAlbergo);
    expect(g.jobLike).toBe(false);
    expect(g.notJobHits.length).toBeGreaterThan(g.jobHits.length);
  });

  it('promuove un annuncio vero anche quando porta il chrome di un sito alberghiero', () => {
    // Il punto della soglia a margine invece del veto su un vocabolario
    // proibito: in Ticino l'ospitalita' e' il settore, e una regola che
    // respinge «prenota»/«camere» cancellerebbe proprio i datori che il loop
    // esiste per trovare.
    const g = gradeJobLike(annuncioAlbergo);
    expect(g.jobLike).toBe(true);
    expect(g.jobHits.length).toBeGreaterThanOrEqual(2);
  });

  it('non scambia i benefit di un annuncio per vocabolario promozionale', () => {
    // Estratto reale dell'apprendistato Griesser: `Sprachaufenthalte` e
    // «CHF 1000 Gutschein fuer einen Laptop» sono cio' che il datore OFFRE, non
    // cio' che vende. Con `aufenthalt` e `gutschein` fra i segnali contrari
    // questo annuncio vero veniva bocciato — una prima versione del vocabolario
    // lo faceva davvero.
    const apprendistato = `Lehrstelle Informatiker:in EFZ Plattformentwicklung (all genders) Aadorf 100%
      Deine Aufgaben: Entwicklung von Plattformen. Jetzt bewerben.
      Wir bieten: Kostenbeteiligung bei internationalen Sprachdiplomen, zusaetzlicher bezahlter
      Urlaub fuer Sprachaufenthalte, CHF 1000 Gutschein fuer einen Laptop fuer die Berufsfachschule.`;
    expect(gradeJobLike(apprendistato).jobLike).toBe(true);
  });

  it('tiene la percentuale nuda fuori dal veto, dentro il grado', () => {
    // «Aadorf 100%» e «50% di sconto» hanno la stessa forma. Nel grado il
    // margine la assorbe; in un veto — che UN gruppo decide da solo —
    // salverebbe la pagina commerciale che il chiamante deve scartare.
    expect(hasAnyJobSignal('approfitta del 50% di sconto sulla camera')).toBe(false);
    expect(gradeJobLike('Lehrstelle Aadorf 100% Deine Aufgaben Jetzt bewerben').jobLike).toBe(true);
  });

  it('boccia una pagina istituzionale senza segnale in nessuna direzione', () => {
    expect(gradeJobLike(paginaAziendale).jobLike).toBe(false);
  });

  it('il veto condiviso riconosce i token che shared-jobs-crawler gli ha ceduto', () => {
    // `isLikelyCommercialPromoContent` in `scripts/lib/shared-jobs-crawler.mjs`
    // scarta un record quando abbastanza vocabolario commerciale scatta E
    // nessun vocabolario di lavoro lo fa. Questi cinque token stavano nel suo
    // elenco locale e ora arrivano da qui: se smettessero di essere coperti, il
    // veto si restringerebbe e quel rilevatore butterebbe annunci veri.
    for (const t of ['responsibilities', 'requirements', 'requisiti', 'employment type', 'apply now']) {
      expect(hasAnyJobSignal(t)).toBe(true);
    }
    expect(hasAnyJobSignal('carrello spedizione shipping wishlist sneakers denim 5% off')).toBe(false);
  });

  it('non giudica byte che non sa leggere', () => {
    // Diversi datori pubblicano l'annuncio in PDF: letto come testo e' binario,
    // e bocciarlo sarebbe un difetto della misura, non un esito.
    expect(isReadableText('%PDF-1.7\n%âãÏÓ')).toBe(false);
    expect(isReadableText('<html><body>Offerte di lavoro</body></html>')).toBe(true);
  });
});

describe('careers trail', () => {
  it('collapses a doubled anchor label', () => {
    expect(cleanAnchorText('Ocean Freight &amp; Cargo Ocean Freight &amp; Cargo')).toBe('Ocean Freight & Cargo');
    expect(cleanAnchorText('Lavora con noi')).toBe('Lavora con noi');
  });

  it('finds a careers link that carries nested markup', () => {
    const html = '<a class="work" href="/it/azienda/lavora-con-noi/"><span>Lavora</span> con noi</a>';
    const [link] = extractLinks(html, 'https://acme.ch/');
    expect(isCareerLink(link)).toBe(true);
  });

  it('reads a card heading for an aria-hidden overlay link', () => {
    const html = '<li class="u-job-item"><a class="u-link-fit" href="/job/42/automaticien" aria-hidden="true"></a><div><h3>Automaticien de production</h3></div></li>';
    const [link] = extractLinks(html, 'https://acme.ch/');
    expect(link).toMatchObject({
      url: 'https://acme.ch/job/42/automaticien',
      text: 'Automaticien de production',
    });
  });

  it('does not borrow an overlay heading from outside a balanced list item', () => {
    const html = '<li><h3>Previous card</h3></li><a href="/job/42" aria-hidden="true"></a><h3>Unrelated heading</h3>';
    const [link] = extractLinks(html, 'https://acme.ch/');
    expect(link.text).toBe('');
  });

  it('does not bind a later closing tag to an earlier unclosed anchor', () => {
    const html = `<a href="/first">First ${'x'.repeat(500)}<a href="/second">Second</a>`;
    const links = extractLinks(html, 'https://acme.ch/');
    expect(links[0].text).not.toContain('Second');
    expect(links[1].text).toBe('Second');
  });

  it('keeps overlay link text bounded by a case-insensitive closing tag', () => {
    const links = extractLinks(
      '<A href="/jobs">Jobs</A><a href="/other">Other</a>',
      'https://acme.ch/',
    );
    expect(links.map(({ url, text }) => ({ url, text }))).toEqual([
      { url: 'https://acme.ch/jobs', text: 'Jobs' },
      { url: 'https://acme.ch/other', text: 'Other' },
    ]);
  });

  it('only accepts unlabelled third-party links in relaxed mode', () => {
    const links = [{ url: 'https://acme.ats.example/', text: '', host: 'acme.ats.example' }];
    expect(externalAtsLinks(links, 'acme.ch')).toEqual([]);
    expect(externalAtsLinks(links, 'acme.ch', { relaxed: true })).toHaveLength(1);
  });

  it('rejects semantic homepage aliases and global-chrome-only career signals', () => {
    const home = '<html><title>Hotel</title><body><nav><a href="/jobs">Jobs</a></nav><main>Benvenuti</main></body></html>';
    const alias = '<html data-path="/lavora-con-noi"><title>Hotel</title><body><nav><a href="/jobs">Jobs</a></nav><main>Benvenuti</main></body></html>';
    const generic = '<html><title>Hotel - contatti</title><body><nav><a href="/jobs">Jobs</a></nav><main>Contatti e orari</main></body></html>';
    expect(isDistinctCareerSurface(home, alias, 'https://hotel.example/lavora-con-noi')).toBe(false);
    expect(isDistinctCareerSurface(home, generic, 'https://hotel.example/lavora-con-noi')).toBe(false);
  });

  it('keeps a distinct careers page and its legitimate external ATS', () => {
    const home = '<html><title>Hotel</title><body><a href="https://partner.example/">Partner</a><main>Benvenuti</main></body></html>';
    const careers = '<html><title>Hotel careers</title><body><h1>Lavora con noi</h1><a href="https://partner.example/">Partner</a><a href="https://tenant.real-ats.example/openings"></a></body></html>';
    expect(isDistinctCareerSurface(home, careers, 'https://hotel.example/jobs')).toBe(true);

    const homeLinks = extractLinks(home, 'https://hotel.example/', { sameOriginOnly: false });
    const pageLinks = extractLinks(careers, 'https://hotel.example/jobs', { sameOriginOnly: false });
    expect(externalAtsLinks(pageLinks, 'hotel.example', { relaxed: true, globalLinks: homeLinks }))
      .toEqual([{ host: 'tenant.real-ats.example', url: 'https://tenant.real-ats.example/openings', text: '' }]);
  });

  it('resolves relative evidence against each document actual URL', () => {
    const home = '<html><title>Hotel</title><body><a href="jobs.html">Jobs</a><main>Benvenuti</main></body></html>';
    const careers = '<html><title>Hotel</title><body><a href="jobs.html">Jobs</a><main>Informazioni per il team</main></body></html>';
    expect(isDistinctCareerSurface(
      home,
      careers,
      'https://hotel.example/careers/index.html',
      'https://hotel.example/about/index.html',
    )).toBe(true);
  });

  it('resolves a deeper ../jobs.html relative href against each document actual URL', () => {
    // Same shape as the shallow `jobs.html` case above, but one directory
    // level deeper on both sides so `new URL('../jobs.html', pageUrl)` has to
    // walk up a segment rather than just join a filename. If evidence were
    // ever resolved against a single shared base instead of each document's
    // own URL, both `../jobs.html` hrefs would collapse onto the same
    // absolute URL and mask the two pages as identical.
    const home = '<html><title>Hotel</title><body><a href="../jobs.html">Jobs</a><main>Benvenuti</main></body></html>';
    const careers = '<html><title>Hotel</title><body><a href="../jobs.html">Jobs</a><main>Informazioni per il team</main></body></html>';
    const homeLinks = extractLinks(home, 'https://hotel.example/about/sub/index.html');
    const careersLinks = extractLinks(careers, 'https://hotel.example/careers/sub/index.html');
    expect(homeLinks[0].url).toBe('https://hotel.example/about/jobs.html');
    expect(careersLinks[0].url).toBe('https://hotel.example/careers/jobs.html');
    expect(homeLinks[0].url).not.toBe(careersLinks[0].url);
    expect(isDistinctCareerSurface(
      home,
      careers,
      'https://hotel.example/careers/sub/index.html',
      'https://hotel.example/about/sub/index.html',
    )).toBe(true);
  });
});

describe('tenant enumeration', () => {
  it('derives tenant ids from an employer name', () => {
    expect(tenantSlugCandidates('Cippà Trasporti SA')).toContain('cippatrasporti');
    expect(tenantSlugCandidates('Bio Recycling Sagl')).toContain('biorecycling');
  });

  it('refuses to probe names against an opaque tenant space', () => {
    expect(tenantIdsAreNameLike({ domain: 'umantis.com', hostHits: { 'recruitingapp-2761.umantis.com': 3 } })).toBe(false);
    expect(tenantIdsAreNameLike({ domain: 'softgarden.io', hostHits: { 'vaudoise.softgarden.io': 2 } })).toBe(true);
  });

  it('reads the employer name out of vendor furniture', () => {
    expect(employerNameFromPage('<title>Bewerberportal MPI AGE Stellen</title>', 'x.umantis.com')).toBe('MPI AGE');
    expect(employerNameFromPage('<title>Cipp&agrave; Trasporti S.A. | Lavora con noi</title>', 'y.example.com')).toBe('Cippà Trasporti S.A.');
    // Nothing identifying: fall back to the tenant id, never to "Jobs".
    expect(employerNameFromPage('<title>Offene Stellen</title>', 'recruitingapp-2731.umantis.com')).toBe('recruitingapp-2731');
  });

  it('finds a logo tag when its double-quoted class contains an apostrophe', () => {
    const html = `<title>Jobs</title><img class="marchio d'azienda logo" alt="L'Oréal Suisse">`;
    expect(employerNameFromPage(html, 'loreal.example.com')).toBe("L'Oréal Suisse");
  });
});

describe('coverage', () => {
  it('normalises away legal forms and geography', () => {
    expect(normalizeCompanyName('Artisa Group SA')).toBe('artisa');
    expect(normalizeCompanyName('AXA Svizzera')).toBe('axa');
  });

  it('matches a known crawler by key slug even when the name normalises short', () => {
    const coverage = { keys: new Set(['axa-svizzera']), names: new Set(), domains: new Set(), crawlerCount: 1 };
    expect(isCovered(coverage, { name: 'AXA Svizzera' })).toMatchObject({ covered: true, via: 'key-slug' });
  });

  it('does not claim an unknown employer', () => {
    const coverage = { keys: new Set(['artisa-group']), names: new Set(['artisa']), domains: new Set(), crawlerCount: 1 };
    expect(isCovered(coverage, { name: 'Polverini Spazzacamino Sagl' }).covered).toBe(false);
  });
});

describe('sector signal', () => {
  it('flags transport/logistics employer names across IT/DE/FR/EN', () => {
    expect(isTransportLogistics('Autotrasporti Rossi SA')).toBe(true);
    expect(isTransportLogistics('Spedizioni Ticino Sagl')).toBe(true);
    expect(isTransportLogistics('Muster Transport AG')).toBe(true);
    expect(isTransportLogistics('Logistik Schweiz GmbH')).toBe(true);
    expect(isTransportLogistics('Transports Léman Sàrl')).toBe(true);
    expect(isTransportLogistics('Acme Freight Forwarding Ltd')).toBe(true);
  });

  it('does not flag unrelated employer names', () => {
    expect(isTransportLogistics('Ristorante Centrale')).toBe(false);
    expect(isTransportLogistics('Studio Legale Bianchi')).toBe(false);
    expect(isTransportLogistics('')).toBe(false);
  });
});

describe('domain resolution', () => {
  it('never guesses a single generic token for a multi-word name', () => {
    const guesses = domainGuesses('CANTINA IL CAVALIERE SA');
    // `il` is a stopword, so the guess is built from the identifying tokens only.
    expect(guesses).toContain('cantinacavaliere.ch');
    expect(guesses).not.toContain('cantina.ch');
  });

  it('needs more than one weak signal to accept ownership', () => {
    const weak = verifyOwnership('<html><body>cantina di paese</body></html>', { name: 'Cantina Il Cavaliere SA', city: 'Contone', zip: '6594' });
    expect(weak.score).toBeLessThan(3);
    // Realistic length: verifyOwnership refuses to judge a page under 200
    // characters of text, because a holding page or an error stub would
    // otherwise "match" on a single token.
    const filler = 'Trasporti internazionali, logistica e magazzino. '.repeat(6);
    const strong = verifyOwnership(
      `<html><head><title>Cippà Trasporti SA</title></head><body>Cippà Trasporti SA, 6830 Chiasso, Svizzera. ${filler}</body></html>`,
      { name: 'Cippà Trasporti SA', city: 'Chiasso', zip: '6830' },
    );
    expect(strong.score).toBeGreaterThanOrEqual(3);
  });
});

describe('quality grading', () => {
  it('scores token overlap on words, not substrings', () => {
    expect(tokenOverlap('Ocean Freight Operations', 'Ocean Freight Operations Specialist | Acme')).toBe(1);
    expect(tokenOverlap('Ocean Freight Operations', 'Chi siamo contatti')).toBe(0);
  });

  it('refuses to grade on too small a sample', async () => {
    const report = await gradeExtraction({ companyKey: 'x' }, [], { sampleSize: 4 });
    expect(report.verdict).toBe('insufficient');
    expect(report.score).toBe(0);
  });

  it('can grade a one-vacancy employer without making the gate unreachable', async () => {
    const url = 'https://employer.example/jobs/software-engineer/';
    const html = `<html><head><title>Software Engineer | Acme</title></head><body>`
      + `<main><h1>Software Engineer</h1><div class="job-location">Lugano, Ticino, CH</div>`
      + `<article class="vacancy-description"><p>Acme is looking for a software engineer to join the engineering team and build reliable services for Swiss customers.</p>`
      + `<p>Your role includes designing, implementing, testing and documenting features, collaborating with product and operations, reviewing code, and supporting production releases.</p>`
      + `<p>Requirements include professional experience with software development, clear communication, and a practical approach to solving problems in a team. Apply now with your CV for this full-time position.</p></article></main>`
      + `</body></html>`;
    clearPoliteFetchStateForTests();
    try {
      const report = await gradeExtraction(
        { companyKey: 'acme', companyName: 'Acme', companyHost: 'employer.example', seedUrls: [url] },
        [{
          title: 'Software Engineer',
          url,
          description: 'Acme is looking for a software engineer to join the engineering team and build reliable services for Swiss customers. Your role includes designing, implementing, testing and documenting features, collaborating with product and operations, reviewing code, and supporting production releases. Requirements include professional experience with software development, clear communication, and a practical approach to solving problems in a team. Apply now with your CV for this full-time position.',
        }],
        {
          sampleSize: 4,
          fetchImpl: async (requestedUrl) => new Response(
            requestedUrl.endsWith('/robots.txt') ? 'User-agent: *\\nAllow: /\\n' : html,
            { status: 200, headers: { 'content-type': 'text/html' } },
          ),
          lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
          sleepImpl: async () => {},
        },
      );
      expect(report.sampled).toBe(1);
      expect(report.score).toBe(1);
      expect(report.verdict).toBe('good');
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('grades details through the source-specific extractor used by production', async () => {
    const url = 'https://employer.example/jobs/software-engineer/';
    const html = `<html><head><title>Software Engineer | Acme</title></head><body>`
      + `<main><h1>Software Engineer</h1><article><p>Acme is looking for a software engineer to join the engineering team and build reliable services for Swiss customers.</p>`
      + `<p>Your role includes designing, implementing, testing and documenting features, collaborating with product and operations, reviewing code, and supporting production releases.</p>`
      + `<p>Requirements include professional experience with software development, clear communication, and a practical approach to solving problems in a team. Apply now with your CV for this full-time position.</p></article></main></body></html>`;
    let extractorCalls = 0;
    const publishableDescription = 'Software Engineer responsibilities and requirements include designing, implementing, testing and documenting reliable services for Swiss customers. The role collaborates with product and operations, reviews code and supports production releases. Apply with your CV for this full-time position.'
      + ' The position includes careful planning, reliable communication, independent execution, team coordination, quality checks, customer support, risk awareness, clear documentation, and dependable cooperation with colleagues and internal specialists throughout the daily work and seasonal service.';
    clearPoliteFetchStateForTests();
    try {
      const report = await gradeExtraction(
        { companyKey: 'acme', seedUrls: [url] },
        [{ title: 'Software Engineer', url, description: publishableDescription }],
        {
          sampleSize: 1,
          detailExtractor: () => {
            extractorCalls++;
            return {
              title: 'Software Engineer',
              description: publishableDescription,
              locationCandidates: [{ location: 'Lugano', addressCountry: 'CH' }],
            };
          },
          fetchImpl: async (requestedUrl) => new Response(
            requestedUrl.endsWith('/robots.txt') ? 'User-agent: *\\nAllow: /\\n' : html,
            { status: 200, headers: { 'content-type': 'text/html' } },
          ),
          lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
          sleepImpl: async () => {},
        },
      );
      expect(extractorCalls).toBe(1);
      expect(report.contentfulRate).toBe(1);
      expect(report.locationSourceRate).toBe(1);
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('flags a listing whose titles are all the same', async () => {
    const dup = Array.from({ length: 5 }, (_, i) => ({ title: 'Candidatura spontanea', url: `https://x.example/j/${i}` }));
    const report = await gradeExtraction({ companyKey: 'x' }, dup, { sampleSize: 0 });
    expect(report.distinctRate).toBeLessThan(0.6);
    expect(report.problems.join(' ')).toMatch(/titoli ripetuti/);
  });

  it('riporta jobLikeRate null quando non ha giudicato nessuna pagina', () => {
    // `null` = non misurato, mai "misurato e va bene": e' la distinzione su cui
    // poggia il gate.
    return gradeExtraction({ companyKey: 'x' }, [], { sampleSize: 0 }).then((report) => {
      expect(report.jobLikeRate).toBeNull();
    });
  });
});

describe('crawler synthesis', () => {
  it('keys a crawler off the tenant label', () => {
    expect(crawlerKeyFor({ tenantHost: 'cippatrasporti.altamiraweb.com' })).toBe('cippatrasporti');
  });

  it('uses the employer name for generic hosted-ATS tenant labels', () => {
    expect(crawlerKeyFor({ tenantHost: 'apply.refline.ch', name: 'BSZ Stiftung' }))
      .toBe('bsz-stiftung');
    expect(crawlerKeyFor({ tenantHost: 'careers.accor.com', name: 'Ibis Budget' }))
      .toBe('ibis-budget');
  });

  it('uses the validated employer domain when a generic tenant has no usable name', () => {
    const keys = ['', '   ', undefined, '!!!'].map((name) => crawlerKeyFor({
      tenantHost: 'apply.refline.ch',
      domain: 'leitpuls.example',
      name,
    }));
    expect(keys).toEqual(['leitpuls-example', 'leitpuls-example', 'leitpuls-example', 'leitpuls-example']);
  });

  it('keeps the registrable-domain suffix in generic fallback keys', () => {
    const acmeCh = crawlerKeyFor({ tenantHost: 'apply.refline.ch', domain: 'acme.ch' });
    const acmeCom = crawlerKeyFor({ tenantHost: 'apply.refline.ch', domain: 'acme.com' });
    expect(acmeCh).toBe('acme-ch');
    expect(acmeCom).toBe('acme-com');
    expect(acmeCh).not.toBe(acmeCom);
  });

  it('finds the template shared by a listing', () => {
    expect(commonUrlTemplate([
      'https://x.example/annunci-lavoro/A-1.htm',
      'https://x.example/annunci-lavoro/B-2.htm',
    ])).toBe('/annunci-lavoro/*');
  });

  it('reads the page language', () => {
    expect(detectPageLang('<html lang="it"><body>x</body></html>')).toBe('it');
    expect(detectPageLang('<html><body>Wir suchen und bieten für die neue Stellen mit unsere Arbeit bei der das</body></html>')).toBe('de');
  });

  it('tells expected decode noise apart from a genuine programming bug', () => {
    expect(isExpectedSynthesisError(new URIError('URI malformed'))).toBe(true);
    expect(isExpectedSynthesisError(new TypeError('Cannot read properties of undefined'))).toBe(false);
    expect(isExpectedSynthesisError(new Error('boom'))).toBe(false);
  });
});

describe('promotion gate', () => {
  /** A candidate graded good on `days` distinct days. */
  const graded = (days, over = {}) => ({
    status: 'promoted',
    qualityContractVersion: CURRENT_QUALITY_CONTRACT_VERSION,
    crawlerKey: 'acme',
    vacancyCount: 6,
    mode: 'template',
    detailEnrichment: true,
    qualityScore: 0.97,
    validationHistory: Array.from({ length: days }, (_, i) => ({
      at: `2026-08-${String(10 + i).padStart(2, '0')}T03:00:00Z`,
      verdict: 'good',
      qualityContractVersion: CURRENT_QUALITY_CONTRACT_VERSION,
      score: 0.97,
      sampled: 4,
      reachableRate: 1,
      titleMatchRate: 1,
      contentfulRate: 1,
      locationSourceRate: 1,
      distinctRate: 1,
      jobLikeRate: 1,
      jobLikeEvidenceRate: 1,
      jobLikeEvidenceMeasured: 4,
      employerIdentityRate: 1,
      employerIdentityMatchCount: 4,
      employerIdentityMismatchCount: 0,
      employerIdentityUnknownCount: 0,
      logoFound: true,
      vacancyCount: 6,
    })),
    ...over,
  });

  it('keeps source-backed geography fail-closed across validation and promotion', () => {
    expect(passesSourceBackedLocationRate(undefined)).toBe(false);
    expect(passesSourceBackedLocationRate(0.749)).toBe(false);
    expect(passesSourceBackedLocationRate(0.75)).toBe(true);
    expect(passesSourceBackedLocationRate(1.01)).toBe(false);
    expect(passesSourceBackedLocationRate(true)).toBe(false);
    expect(passesSourceBackedLocationRate('0.75')).toBe(false);
    expect(candidateStatusAfterValidation({ verdict: 'good', locationSourceRate: 0.5 })).toBe('validated');
    expect(candidateStatusAfterValidation({ verdict: 'good', locationSourceRate: 1 })).toBe('promoted');
    expect(candidateStatusAfterValidation({ verdict: 'bad', locationSourceRate: 1 })).toBe('rejected');
  });

  it('requires two distinct days under the candidate quality contract version', () => {
    const candidate = graded(3, { qualityContractVersion: 2 });
    candidate.validationHistory[0].qualityContractVersion = 1;
    candidate.validationHistory[1].qualityContractVersion = 1;
    candidate.validationHistory[2].qualityContractVersion = 2;

    const firstCurrentContractRun = evaluatePromotion(candidate);
    expect(firstCurrentContractRun.passed).toBe(false);
    expect(firstCurrentContractRun.checks.runs).toBe(false);
    expect(firstCurrentContractRun.checks.days).toBe(false);

    candidate.validationHistory.push({
      ...candidate.validationHistory[2],
      at: '2026-08-13T03:00:00Z',
    });
    expect(evaluatePromotion(candidate).passed).toBe(true);
  });

  it('stamps a non-default spec quality contract on an in-flight candidate', () => {
    const candidate = { status: 'promoting' };
    expect(alignCandidateQualityContractVersion(candidate, { qualityContractVersion: 2 })).toBe(CURRENT_QUALITY_CONTRACT_VERSION);
    expect(candidate.qualityContractVersion).toBe(CURRENT_QUALITY_CONTRACT_VERSION);
  });

  it('ships a candidate proven on two distinct days', () => {
    expect(evaluatePromotion(graded(2)).passed).toBe(true);
  });

  it('requires both good days to come from the candidate source adapter', () => {
    const mixed = graded(2, { sourceAdapterVersion: 'le-team-dedicated-v1' });
    mixed.validationHistory[1].sourceAdapterVersion = 'le-team-dedicated-v1';
    const mixedResult = evaluatePromotion(mixed);
    expect(mixedResult.passed).toBe(false);
    expect(mixedResult.checks.runs).toBe(false);
    expect(mixedResult.checks.days).toBe(false);

    const dedicated = graded(2, { sourceAdapterVersion: 'le-team-dedicated-v1' });
    dedicated.validationHistory.forEach((entry) => {
      entry.sourceAdapterVersion = 'le-team-dedicated-v1';
    });
    expect(evaluatePromotion(dedicated).passed).toBe(true);
  });

  it('refuses a candidate proven only once, however good', () => {
    const res = evaluatePromotion(graded(1));
    expect(res.passed).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/giorno/);
  });

  // Regressione hotel-international (2026-08-24): quattro offerte di camere
  // d'albergo promosse in produzione con reachable/titleMatch/contentful/
  // distinct tutti a 1.00. Nessuna delle quattro chiedeva se la pagina fosse
  // un annuncio di lavoro; questa quinta lo chiede.
  it('rifiuta un listing che estrae contenuto promozionale, per quanto coerente', () => {
    const promo = graded(2);
    promo.validationHistory.forEach((h) => { h.jobLikeRate = 0; h.jobLikeEvidenceRate = 0; h.score = 0.83; });
    const res = evaluatePromotion(promo);
    expect(res.passed).toBe(false);
    expect(res.checks.jobLike).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/annuncio di lavoro/);
  });

  it('rifiuta un candidato la cui ultima validazione e\' anteriore al controllo semantico', () => {
    // Campo ASSENTE = mai misurato. Trattarlo come "passato" riaprirebbe
    // esattamente il buco: i candidati gia' in coda sono stati graduati dal
    // gate cieco, e la prossima validazione fornisce il dato.
    const legacy = graded(2);
    legacy.validationHistory.forEach((h) => { delete h.jobLikeEvidenceRate; });
    const res = evaluatePromotion(legacy);
    expect(res.passed).toBe(false);
    expect(res.checks.jobLike).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/nuova validazione/);
  });

  // Logo aziendale obbligatorio, stessa disciplina di jobLike: senza logo
  // verificabile il candidato pubblicherebbe pagine annuncio col badge generico
  // a iniziali colorate invece del brand del datore.
  it('rifiuta un candidato senza logo aziendale verificabile', () => {
    const noLogo = graded(2);
    noLogo.validationHistory.forEach((h) => { h.logoFound = false; });
    const res = evaluatePromotion(noLogo);
    expect(res.passed).toBe(false);
    expect(res.checks.logo).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/logo/);
  });

  it('rifiuta un candidato la cui ultima validazione e\' anteriore al controllo del logo', () => {
    // Campo ASSENTE = mai misurato, stesso trattamento di jobLikeRate assente:
    // i candidati gia' in coda dal gate cieco restano bloccati finche' non
    // vengono ri-validati, la prossima validazione fornisce il dato.
    const legacy = graded(2);
    legacy.validationHistory.forEach((h) => { delete h.logoFound; });
    const res = evaluatePromotion(legacy);
    expect(res.passed).toBe(false);
    expect(res.checks.logo).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/nuova validazione/);
  });

  it('rifiuta un template la cui localita source-backed non regge il campione', () => {
    const missingLocation = graded(2);
    missingLocation.validationHistory.at(-1).locationSourceRate = 0.5;
    const res = evaluatePromotion(missingLocation);
    expect(res.passed).toBe(false);
    expect(res.checks.sourceBackedLocation).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/source-backed/);
  });

  it('rifiuta un template legacy che non ha mai misurato la localita source-backed', () => {
    const legacy = graded(2);
    legacy.validationHistory.forEach((h) => { delete h.locationSourceRate; });
    const res = evaluatePromotion(legacy);
    expect(res.passed).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/nuova validazione/);
  });

  it('applica la prova source-backed anche a JSON-LD e microdata', () => {
    const structured = graded(2, { mode: 'jsonld', detailEnrichment: false });
    structured.validationHistory.at(-1).locationSourceRate = 0;
    expect(evaluatePromotion(structured).checks.sourceBackedLocation).toBe(false);

    structured.validationHistory.at(-1).locationSourceRate = 1;
    expect(evaluatePromotion(structured).passed).toBe(true);
  });

  it('promuove un datore che espone la localita su tre pagine campionate su quattro', () => {
    // La soglia misura la RESA, non la perfezione: il runtime SCARTA la riga
    // senza geografia source-backed invece di inventarne una, quindi la quarta
    // pagina costa un annuncio, non un dato falso. anker-swiss.ch, 2026-09-05:
    // 279 annunci pubblicabili fermi su questa singola pagina.
    const partial = graded(2);
    partial.validationHistory.at(-1).locationSourceRate = 0.75;
    const res = evaluatePromotion(partial);
    expect(res.checks.sourceBackedLocation).toBe(true);
    expect(res.passed).toBe(true);
  });

  it('non punisce i titoli ripetuti quando le pagine di dettaglio sono diverse', () => {
    // Agenzia interinale: lo stesso ruolo per sedi diverse. Il selettore rotto
    // e quello sano hanno gli stessi titoli — solo le pagine li separano.
    const agency = graded(2);
    agency.validationHistory.at(-1).distinctRate = 0.23;
    agency.validationHistory.at(-1).detailDistinctRate = 1;
    expect(evaluatePromotion(agency).checks.distinct).toBe(true);

    // Stessi titoli, ma le pagine campionate sono la stessa pagina: resta un
    // selettore che ha agganciato un elemento ricorrente.
    agency.validationHistory.at(-1).detailDistinctRate = 0.25;
    expect(evaluatePromotion(agency).checks.distinct).toBe(false);
  });

  it('ignora il flag detailEnrichment su una spec template', () => {
    // `needsDetailEnrichment()` arricchisce OGNI spec template, flag o non
    // flag: un check sul flag bloccherebbe per una condizione che il runtime
    // soddisfa per costruzione.
    const legacyTemplate = graded(2, { mode: 'template', detailEnrichment: false });
    expect(evaluatePromotion(legacyTemplate).passed).toBe(true);
    delete legacyTemplate.detailEnrichment;
    expect(evaluatePromotion(legacyTemplate).passed).toBe(true);
  });

  it('applica il merge Umantis in modo idempotente', () => {
    // `runSpecInProduction` passa un `detailExtractor` custom e poi applica la
    // stessa catena sopra il suo output: i parser tenant (recruitingapp-2649)
    // finiscono percio' per attraversarla due volte, come gia' accadeva prima
    // che l'estrazione fosse condivisa. Il secondo giro non deve cambiare
    // nulla, altrimenti ri-deriva campi che il primo aveva deciso.
    const html = '<html><body><h1>Posto</h1></body></html>';
    const once = extractRuntimeDetailFields({ platform: 'umantis.com' }, html, 'https://x.umantis.com/Vacancies/1/Description/1');
    const twice = extractRuntimeDetailFields(
      { platform: 'umantis.com' },
      html,
      'https://x.umantis.com/Vacancies/1/Description/1',
      { detailExtractor: () => once },
    );
    expect(twice).toEqual(once);
  });

  it('non ri-deriva sopra un detailExtractor tenant che ha gia\' deciso', () => {
    // Su HTML Umantis REALE (non sintetico: la pagina sintetica non porta i
    // container del tema Umantis, quindi la ri-derivazione generica non trova
    // nulla e il difetto non si vede). `extractApleonaDetailFields` e' un
    // estrattore tenant vero, con il suo gate sul suffisso di cantone e la sua
    // sezione vacancy-specific obbligatoria: su questa pagina non trova ne'
    // localita' ne' descrizione, e quel vuoto e' un VERDETTO. Prima del fix la
    // ri-derivazione generica gli ripopolava `location`, `locationCandidates` e
    // `description`, aggirando entrambi i gate senza che nessuna guardia se ne
    // accorgesse (`locationGateRejected` non viene alzato quando semplicemente
    // non si trova niente, e il ramo `description` non aveva guardia alcuna).
    const html = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/fixtures/umantis-prospector-2649.html'),
      'utf8',
    );
    const url = 'https://recruitingapp-2765.umantis.com/Vacancies/123/Description/1';
    const tenant = extractApleonaDetailFields(html, url);
    expect(tenant.location).toBe('');
    expect(tenant.description).toBe('');

    const runtime = extractRuntimeDetailFields(
      { platform: 'umantis.com' },
      html,
      url,
      { detailExtractor: extractApleonaDetailFields },
    );
    // La METRICA della issue: zero campi divergenti fra l'estrattore tenant e
    // cio' che il runtime pubblichera'.
    expect(runtime).toEqual(tenant);

    // Lo stesso contratto senza dipendere dagli interni di Apleona: un
    // estrattore tenant che lascia la localita' vuota SENZA alzare
    // `locationGateRejected` non se la vede ripopolare, e la sua descrizione
    // non viene sostituita da quella generica.
    const stub = () => ({ title: 'Posto', description: '', location: '', addressCountry: '', locationCandidates: [] });
    expect(extractRuntimeDetailFields({ platform: 'umantis.com' }, html, url, { detailExtractor: stub }))
      .toEqual(stub());

    // La ri-derivazione resta viva dove serve: senza estrattore tenant la base
    // e' la cascata generica, e su questa stessa pagina produce localita' e
    // descrizione (e' il caso recruitingapp-2924 per cui il modulo esiste).
    const generic = extractRuntimeDetailFields({ platform: 'umantis.com' }, html, url);
    expect(generic.locationCandidates.length).toBeGreaterThan(0);
    expect(generic.description.length).toBeGreaterThan(0);
  });

  it('lascia vincere la riga sull\'evidenza di listing', () => {
    const merged = listingEvidenceFields(
      { location: 'Bellinzona', locationCandidates: [{ location: 'Bellinzona' }] },
      { location: 'Lugano', addressLocality: 'Lugano', postalCode: '6900' },
    );
    expect(merged.location).toBe('Bellinzona');
    expect(merged.addressLocality).toBe('Lugano');
    expect(merged.postalCode).toBe('6900');
    expect(merged.locationCandidates).toHaveLength(2);
    expect(listingEvidenceFields({ location: 'Bellinzona' }, undefined)).toEqual({});
  });

  it('piegare due volte la stessa evidenza di listing non duplica i candidati', () => {
    const evidence = { location: 'Bellinzona', addressLocality: 'Bellinzona', addressCountry: 'CH' };
    const row = { title: 'Posto', url: 'https://x.umantis.com/Vacancies/1/Description/1' };
    const once = { ...row, ...listingEvidenceFields(row, evidence) };
    const twice = { ...once, ...listingEvidenceFields(once, evidence) };
    expect(once.locationCandidates).toHaveLength(1);
    expect(twice).toEqual(once);
  });

  it('non collassa due luoghi diversi della stessa riga', () => {
    const row = { locationCandidates: [{ location: 'Lugano' }] };
    const merged = listingEvidenceFields(row, { location: 'Bellinzona', addressLocality: 'Bellinzona' });
    expect(merged.locationCandidates).toHaveLength(2);
  });

  it('firma le pagine sul testo intero, non su un prefisso condiviso', () => {
    // Chrome lungo e identico, coda diversa: due annunci veri devono restare
    // due firme diverse, o `detailDistinctRate` li legge come una pagina sola.
    const chrome = 'menu contatti privacy cookie '.repeat(300);
    expect(bodySignature(`${chrome} posto uno`)).not.toBe(bodySignature(`${chrome} posto due`));
    expect(bodySignature(`${chrome} posto uno`)).toBe(bodySignature(`${chrome} posto uno`));
  });

  it('ignora il rumore per-richiesta in coda: N copie della stessa pagina firmano uguale', () => {
    // La coda dei layout server-rendered porta data, ora e contatore visite
    // diversi a ogni richiesta. Senza normalizzarli, quattro copie della stessa
    // pagina danno quattro firme e `detailDistinctRate` legge 1.00.
    const shell = `${'chrome '.repeat(900)}stesso annuncio identico`;
    const copy = (n: number) => `${shell} ultimo aggiornamento 05.09.2026 1${n}:0${n} visite ${1000 + n}`;
    expect(new Set([1, 2, 3, 4].map(copy).map(bodySignature)).size).toBe(1);
  });

  it('ignora anche il timestamp ISO con la T attaccata', () => {
    // `2026-09-05T11:01:22`: fra `05` e `T` non c'e' confine di parola, quindi
    // la regex data e quella orario non lo vedono. Se un layout stampa quella
    // forma come data di generazione, quattro copie della stessa pagina
    // firmano quattro volte diverso e `detailDistinctRate` legge 1.00.
    const shell = `${'chrome '.repeat(900)}stesso annuncio identico`;
    const copy = (n: number) => `${shell} generato il 2026-09-0${n}T1${n}:0${n}:2${n}`;
    expect(new Set([1, 2, 3, 4].map(copy).map(bodySignature)).size).toBe(1);
    // stesse varianti che i layout server-rendered serializzano
    const withMillis = `${shell} generato il 2026-09-05T11:01:22.417Z`;
    const withOffset = `${shell} generato il 2026-09-05T11:01+02:00`;
    expect(bodySignature(withMillis)).toBe(bodySignature(withOffset));
  });

  it('denoisa tutte le etichette del contatore senza denoisare il contenuto', () => {
    const shell = `${'chrome '.repeat(900)}stesso annuncio identico`;
    const labels = ['visite', 'hits', 'Klicks', 'letture', 'consultazioni', 'consultations'];
    for (const label of labels) {
      const copies = [1, 2, 3, 4].map((n) =>
        bodySignature(`${shell} ${label} ${1000 + n} ultimo aggiornamento 05.09.2026 1${n}:0${n}`),
      );
      expect(new Set(copies).size, `${label} non viene trattato come contatore`).toBe(1);
    }

    expect(bodySignature(`${shell} hits ruolo`)).not.toBe(bodySignature(`${shell} hits reparto`));
  });

  it('tiene distinti due annunci template che differiscono solo per la data di entrata', () => {
    // La data e' l'unica forma di coda che e' anche CONTENUTO: denoisata senza
    // distinguere, due annunci template dello stesso datore che differiscono
    // solo per l'entrata in servizio firmano uguale, `detailDistinctRate`
    // crolla e il promotion gate boccia un datore valido — il danno inverso a
    // quello che il denoise chiude.
    const shell = `${'chrome '.repeat(900)}sachbearbeiterin sede`;
    const ad = (marker: string, date: string) =>
      `${shell} ${marker} ${date} ultimo aggiornamento 05.09.2026 11:01 visite 1234`;
    for (const marker of [
      'Eintritt per',
      'Eintrittsdatum:',
      'Stellenantritt:',
      'data di inizio:',
      'entrata in servizio il',
      'a partire dal',
      'dès le',
      'à partir du',
      'entrée en fonction:',
      'start date:',
    ]) {
      expect(bodySignature(ad(marker, '01.11.2026'))).not.toBe(bodySignature(ad(marker, '01.03.2027')));
    }
    // idem sulle altre due forme che le regex data coprono
    expect(bodySignature(ad('Eintritt per', '2026-11-01'))).not.toBe(bodySignature(ad('Eintritt per', '2027-03-01')));
    expect(bodySignature(ad('Eintrittsdatum:', '2026-11-01T00:00:00'))).not.toBe(
      bodySignature(ad('Eintrittsdatum:', '2027-03-01T00:00:00')),
    );
  });

  it('denoisa comunque la data di coda senza marcatore di contenuto', () => {
    // La guardia vale solo dietro un marcatore esplicito: il footer di
    // generazione non ne ha, quindi resta rumore e quattro copie della stessa
    // pagina continuano a firmare uguale.
    const shell = `${'chrome '.repeat(900)}stesso annuncio identico`;
    const copy = (n: number) => `${shell} Stand: 0${n}.09.2026 generato il 2026-09-0${n}T1${n}:0${n}:2${n}`;
    expect(new Set([1, 2, 3, 4].map(copy).map(bodySignature)).size).toBe(1);
    // un marcatore che chiude la frase prima della data non la copre: la data
    // di coda che segue e' un'altra cosa e resta rumore
    const stale = (d: string) => `${shell} data di inizio 01.11.2026. Stand: ${d}`;
    expect(bodySignature(stale('05.09.2026'))).toBe(bodySignature(stale('06.09.2026')));
    // idem quando la data del marcatore e' in forma trattino: li' non c'e'
    // nessun `.` a chiudere la frase, e senza la cifra esclusa dal connettivo
    // il marcatore scavalcherebbe la propria data e terrebbe nell'hash quella
    // di generazione che segue
    const staleIso = (d: string) => `${shell} data di inizio 2026-11-01 Stand: ${d}`;
    expect(bodySignature(staleIso('05.09.2026'))).toBe(bodySignature(staleIso('06.09.2026')));
  });

  it('tiene distinti due annunci template che differiscono solo per NPA, pensum e riferimento', () => {
    // Il rumore di coda si toglie sulle forme grezze (data, ora, contatore),
    // non su ogni token di cifre: NPA, pensum e numero di riferimento sono
    // contenuto, e se collassassero il promotion gate leggerebbe «pagine
    // identiche» su un datore valido e non lo crawlerebbe piu'.
    const shell = `${'chrome '.repeat(900)}assistente amministrativa sede`;
    const ad = (npa: string, pensum: string, ref: string) =>
      `${shell} ${npa} Zürich pensum ${pensum}% riferimento ${ref} ultimo aggiornamento 05.09.2026 11:01 visite 1234`;
    const signatures = new Set([
      bodySignature(ad('8004', '80', '1001')),
      bodySignature(ad('8005', '60', '1002')),
    ]);
    expect(signatures.size).toBe(2);
  });

  it('non punisce un datore che pubblica gli annunci in PDF', () => {
    // PDF senza testo: la descrizione è illeggibile ma una JobPosting strutturata
    // ha già fornito la prova semantica alternativa.
    const pdf = graded(2);
    pdf.validationHistory.forEach((h) => { h.jobLikeRate = null; h.jobLikeEvidenceRate = 1; });
    expect(evaluatePromotion(pdf).checks.jobLike).toBe(true);
  });

  it('blocks opaque details without semantic proof and explicit employer identity mismatches', () => {
    const opaque = graded(2);
    opaque.validationHistory.forEach((entry) => { entry.jobLikeEvidenceRate = 0; });
    expect(evaluatePromotion(opaque).checks.jobLike).toBe(false);

    const mismatch = graded(2);
    mismatch.validationHistory.forEach((entry) => {
      entry.employerIdentityRate = 0.75;
      entry.employerIdentityMismatchCount = 1;
    });
    expect(evaluatePromotion(mismatch).checks.employerIdentity).toBe(false);
  });

  it('refuses two gradings that landed on the SAME day', () => {
    const sameDay = graded(2);
    sameDay.validationHistory[1].at = sameDay.validationHistory[0].at;
    expect(evaluatePromotion(sameDay).passed).toBe(false);
  });

  it('refuses a listing whose vacancies collapsed since the best run', () => {
    const collapsing = graded(2);
    collapsing.validationHistory[1].vacancyCount = 1; // 6 -> 1
    const res = evaluatePromotion(collapsing);
    expect(res.passed).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/scesi/);
  });

  // `needSample` is computed from `latest` alone, so a candidate whose two good
  // days have wildly different vacancyCount is never re-checked against the
  // OLDER day's own numbers. The two directions of that gap have to be sane:
  // growing is not a defect, collapsing has to be caught by something.
  it('promotes a listing that grew sharply between its two good days (2 -> 30)', () => {
    const growing = graded(2, { vacancyCount: 30 });
    growing.validationHistory[0].vacancyCount = 2;
    growing.validationHistory[0].sampled = 2;
    growing.validationHistory[1].vacancyCount = 30;
    growing.validationHistory[1].sampled = 4;
    expect(evaluatePromotion(growing).passed).toBe(true);
  });

  it('refuses a listing that collapsed sharply between its two good days (30 -> 2), caught by retention not sampling', () => {
    const collapsing = graded(2, { vacancyCount: 2 });
    collapsing.validationHistory[0].vacancyCount = 30;
    collapsing.validationHistory[0].sampled = 4;
    collapsing.validationHistory[1].vacancyCount = 2;
    collapsing.validationHistory[1].sampled = 2;
    const res = evaluatePromotion(collapsing);
    expect(res.passed).toBe(false);
    // The latest day's own sample (2 of 2) is complete on its own terms —
    // it is the retention check, comparing against the day-1 peak, that blocks.
    expect(res.checks.sampled).toBe(true);
    expect(res.checks.retention).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/scesi/);
  });

  it('promotes a two-vacancy micro-employer graded on both', () => {
    // Una soglia fissa a 3 pagine di dettaglio escluderebbe per sempre il
    // segmento per cui il loop esiste. Due su due e' copertura totale.
    const micro = graded(2, { vacancyCount: 2 });
    for (const h of micro.validationHistory) { h.vacancyCount = 2; h.sampled = 2; }
    expect(evaluatePromotion(micro).passed).toBe(true);
  });

  it('still demands a real sample from an employer with many vacancies', () => {
    const big = graded(2, { vacancyCount: 40 });
    for (const h of big.validationHistory) { h.vacancyCount = 40; h.sampled = 2; }
    const res = evaluatePromotion(big);
    expect(res.passed).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/pagine di dettaglio/);
  });

  it('refuses a candidate already inside an open promotion PR', () => {
    // Il passaggio a `production` vive sul branch della PR, non su main. Senza
    // questo stato il giro successivo — che riparte da main fresco — lo
    // riscaffolderebbe, aprendo una seconda PR con gli stessi file.
    const inFlight = graded(2, { status: 'promoting', promotionPr: '6245' });
    const res = evaluatePromotion(inFlight);
    expect(res.passed).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/gia' in promozione nella PR 6245/);
  });

  it('refuses an aggregator even when every number is perfect', () => {
    expect(evaluatePromotion(graded(2, { aggregator: true })).passed).toBe(false);
  });

  it('refuses a key that already exists in production', () => {
    const res = evaluatePromotion(graded(2), { existingKeys: new Set(['acme']) });
    expect(res.passed).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/esiste gia/);
  });

  it('non lascia che la leva di verifica DISATTIVI il vincolo sui giorni', () => {
    // A 0 la condizione diventa `distinctDays >= 0`, sempre vera: il vincolo
    // sparisce mentre l'etichetta dice ancora «ridotto a 1 giorno». L'input
    // arriva da workflow_dispatch e non e' validato.
    expect(clampMinDays(0)).toBe(GATE_DEFAULTS.minDistinctDays);
    expect(clampMinDays(-3)).toBe(GATE_DEFAULTS.minDistinctDays);
    expect(clampMinDays('non-un-numero')).toBe(GATE_DEFAULTS.minDistinctDays);
    expect(clampMinDays(undefined)).toBe(GATE_DEFAULTS.minDistinctDays);
    // Il caso d'uso vero resta possibile.
    expect(clampMinDays(1)).toBe(1);
    expect(clampMinDays('1')).toBe(1);
  });

  it('con un giorno solo il gate si allenta, ma di quel tanto e basta', () => {
    const oneDay = graded(1);
    expect(evaluatePromotion(oneDay, {}, { minDistinctDays: 1, minRuns: 1 }).passed).toBe(true);
    // Le altre condizioni NON si allentano insieme.
    const oneDayBadTitles = graded(1);
    oneDayBadTitles.validationHistory[0].titleMatchRate = 0.3;
    expect(evaluatePromotion(oneDayBadTitles, {}, { minDistinctDays: 1, minRuns: 1 }).passed).toBe(false);
  });

  it('riconosce una PR di promozione gia` in volo', () => {
    // Due PR aperte rigenerano gli stessi 22 crawler-group-*.yml dalla stessa
    // base: conflitto garantito e nessuna delle due mergia piu'. Misurato su
    // #6292 e #6297, 25 file in comune, entrambe bloccate.
    const rows = [
      { number: 6300, headRefName: 'fix/issue-1', title: 'altro', author: { login: 'valerielinc-ops' } },
      {
        number: 6297, headRefName: 'prospector/promote-2026-08-23', createdAt: '2026-08-23T04:39:39Z', title: 'promuove 10',
        author: { login: 'app/frontaliere-automation' },
      },
    ];
    expect(findOpenPromotionPr(rows)?.number).toBe('6297');
    // La REST API grezza spelle lo stesso autore diversamente da `gh pr list --json`.
    expect(findOpenPromotionPr([
      { number: 6298, headRefName: 'prospector/promote-2026-08-24', title: 'promuove 3', author: { login: 'frontaliere-automation[bot]' } },
    ])?.number).toBe('6298');
  });

  it('non scambia una PR qualsiasi per una promozione', () => {
    expect(findOpenPromotionPr([{ number: 1, headRefName: 'fix/issue-9' }])).toBeNull();
    expect(findOpenPromotionPr([])).toBeNull();
    // Un branch che CONTIENE il prefisso ma non ci comincia non conta.
    expect(findOpenPromotionPr([{ number: 2, headRefName: 'wip/prospector/promote-x' }])).toBeNull();
  });

  it('ignora un branch con lo stesso prefisso ma aperto da qualcun altro', () => {
    // Un test manuale con lo stesso prefisso non deve bloccare il loop
    // indefinitamente, scambiato per una promozione reale (#6305 item 3).
    const rows = [
      { number: 6301, headRefName: 'prospector/promote-manual-test', title: 'test a mano', author: { login: 'valerielinc-ops' } },
    ];
    expect(findOpenPromotionPr(rows)).toBeNull();
  });

  it('caps how many ship in one run and reports the overflow', () => {
    const many = Array.from({ length: GATE_DEFAULTS.maxPerRun + 4 }, (_, i) => graded(2, { crawlerKey: `acme-${i}` }));
    const { promotable, capped } = selectForPromotion(many);
    expect(promotable).toHaveLength(GATE_DEFAULTS.maxPerRun);
    expect(capped).toBe(4);
  });

  it('separa i blocchi di stabilita dagli altri fallimenti del gate', () => {
    const bad = graded(2, { crawlerKey: 'acme-bad' });
    bad.validationHistory.at(-1).score = 0.5;
    const candidates = [
      graded(1),
      graded(1, { crawlerKey: 'acme-two' }),
      bad,
    ];
    const { blocked } = selectForPromotion(candidates);
    expect(blocked.every((entry) => entry.checks)).toBe(true);
    expect(summarizePromotionBlocks(blocked)).toEqual({ stabilityOnly: 2, other: 1 });
    expect(summarizePromotionBlocks([{ checks: {} }])).toEqual({ stabilityOnly: 0, other: 1 });
  });

  it('attribuisce ogni blocco other ai predicati falliti, per nome del check (#9680)', () => {
    // Due candidati con la stessa causa ma valori diversi: il tally per testo
    // della ragione li separerebbe ("qualita' 0.50 ..." vs "qualita' 0.60 ...").
    const lowA = graded(2, { key: 'low-a', crawlerKey: 'low-a' });
    lowA.validationHistory.at(-1).score = 0.5;
    const lowB = graded(2, { key: 'low-b', crawlerKey: 'low-b' });
    lowB.validationHistory.at(-1).score = 0.6;
    lowB.validationHistory.at(-1).logoFound = false;
    // Fallisce stabilita' E qualita': e' `other`, e `days` entra nel tally.
    const mixed = graded(1, { key: 'mixed', crawlerKey: 'mixed' });
    mixed.validationHistory.at(-1).contentfulRate = 0;
    const waiting = graded(1, { key: 'waiting', crawlerKey: 'waiting' });
    const { blocked } = selectForPromotion([lowB, waiting, lowA, mixed]);

    const d = diagnosePromotionBlocks(blocked);
    expect(d.stabilityOnly).toBe(1);
    expect(d.other).toBe(3);
    expect(d.stabilityOnlyKeys).toEqual(['waiting']);
    expect(d.failedChecks).toEqual({ score: 2, contentful: 1, days: 1, logo: 1, runs: 1 });
    // Ordine deterministico: frequenza decrescente, poi nome.
    expect(Object.keys(d.failedChecks)).toEqual(['score', 'contentful', 'days', 'logo', 'runs']);
    expect(d.unattributed).toEqual([]);
    expect(d.candidateFailures).toEqual([
      { key: 'low-a', failedChecks: ['score'] },
      { key: 'low-b', failedChecks: ['score', 'logo'] },
      { key: 'mixed', failedChecks: ['runs', 'days', 'contentful'] },
      { key: 'waiting', failedChecks: ['runs', 'days'] },
    ]);
    // Coerente con la partizione gia' esistente.
    expect({ stabilityOnly: d.stabilityOnly, other: d.other }).toEqual(summarizePromotionBlocks(blocked));
  });

  it('segnala come unattributed un blocco other senza check fallito o senza ragione', () => {
    const d = diagnosePromotionBlocks([
      { candidate: { key: 'no-checks' }, reasons: ['qualcosa'], checks: {} },
      { candidate: { key: 'no-reason' }, reasons: [], checks: { score: false } },
      { candidate: { key: 'ok' }, reasons: ['qualita\' bassa'], checks: { score: false } },
      // Stability-only senza ragione non e' `other`: non entra in unattributed.
      { candidate: { key: 'wait' }, reasons: [], checks: { runs: false, days: true } },
    ]);
    expect(d.other).toBe(3);
    expect(d.unattributed).toEqual(['no-checks', 'no-reason']);
    expect(d.stabilityOnlyKeys).toEqual(['wait']);
    expect(d.candidateFailures).toEqual([
      { key: 'no-checks', failedChecks: [] },
      { key: 'no-reason', failedChecks: ['score'] },
      { key: 'ok', failedChecks: ['score'] },
      { key: 'wait', failedChecks: ['runs'] },
    ]);
  });

  it('ships the biggest inventory first', () => {
    const small = graded(2, { crawlerKey: 'small', vacancyCount: 2 });
    const big = graded(2, { crawlerKey: 'big', vacancyCount: 40 });
    expect(selectForPromotion([small, big]).promotable[0].crawlerKey).toBe('big');
  });
});

describe('production spec runtime', () => {
  it('arricchisce anche le spec template legacy prive del flag', () => {
    expect(needsDetailEnrichment({ mode: 'template', detailEnrichment: false } as any)).toBe(true);
    expect(needsDetailEnrichment({ mode: 'microdata', detailEnrichment: false } as any)).toBe(false);
  });

  it('accetta solo geografia svizzera estratta dalla sorgente', () => {
    expect(resolveSourceBackedSwissGeography('  Winterthur  ')).toEqual({ location: 'Winterthur', canton: 'ZH' });
    expect(resolveSourceBackedSwissGeography('Zürich')).toBeNull();
    expect(resolveSourceBackedSwissGeography({ location: 'Zürich', postalCode: '8000' })).toBeNull();
    expect(resolveSourceBackedSwissGeography({ location: 'Zürich', addressLocality: 'Zürich' }))
      .toMatchObject({ location: 'Zürich', canton: 'ZH' });
    for (const [locality, postalCode, canton] of [
      ['Court', '2738', 'BE'],
      ['Sâles', '1625', 'FR'],
      ['Concise', '1426', 'VD'],
      ['Le Lignon', '1219', 'GE'],
    ]) {
      expect(resolveSourceBackedSwissGeography({
        location: `${postalCode} ${locality}`,
        addressLocality: locality,
        postalCode,
        addressCountry: 'CH',
      }), locality).toMatchObject({ canton });
    }
    for (const bareAmbiguousLocality of ['Court', 'Sâles', 'Concise']) {
      expect(resolveSourceBackedSwissGeography(bareAmbiguousLocality), bareAmbiguousLocality).toBeNull();
    }
    expect(resolveSourceBackedSwissGeography('Geneva, Switzerland; Paris, France')).toEqual({
      location: 'Geneva, Switzerland; Paris, France',
      canton: 'GE',
    });
    expect(resolveSourceBackedSwissGeography('Brügg BE, Bern, Switzerland')).toEqual({
      location: 'Brügg BE, Bern, Switzerland',
      canton: 'BE',
    });
    expect(resolveSourceBackedSwissGeography('Example Company AG, Zürich, Switzerland')).toEqual({
      location: 'Example Company AG, Zürich, Switzerland',
      canton: 'ZH',
    });
    for (const foreign of [
      'Singapore (SG)',
      'Tbilisi (GE)',
      'Geneva NY US',
      'Zurich ON CA',
      'Baden DE',
      'Brussels (BE)',
      'Athens (GR)',
      'Geneva ny us',
      'Baden, DE 76530',
      'de 76530 Baden',
    ]) expect(resolveSourceBackedSwissGeography(foreign), foreign).toBeNull();
    expect(resolveSourceBackedSwissGeography('Geneva, NY', 'US')).toBeNull();
    expect(resolveSourceBackedSwissGeography('Geneva NY', 'CH')).toBeNull();
    expect(resolveSourceBackedSwissGeography('Geneva GE', 'Switzerland (CH)')).toEqual({
      location: 'Geneva GE',
      canton: 'GE',
      addressCountry: 'Switzerland (CH)',
    });
    expect(resolveSourceBackedSwissGeography('Geneva GE CH')).toEqual({ location: 'Geneva GE CH', canton: 'GE' });
    expect(resolveSourceBackedSwissGeography('St. Gallen SG, CH')).toEqual({
      location: 'St. Gallen SG, CH',
      canton: 'SG',
    });
    for (const [addressLocality, addressRegion] of [
      ['Geneva', 'GE'],
      ['Lucerne', 'LU'],
      ['Berne', 'BE'],
      ['Basle', 'BS'],
    ]) {
      const candidate = {
        location: `${addressLocality}, ${addressRegion}`,
        addressLocality,
        addressRegion,
        addressCountry: 'CH',
      };
      expect(resolveSourceBackedSwissGeography(candidate), addressLocality).toEqual({
        location: candidate.location,
        canton: addressRegion,
        addressCountry: 'CH',
      });
    }
    expect(resolveSourceBackedSwissGeography({
      location: 'Zürich, ZH,CH',
      addressLocality: 'Zürich',
      addressRegion: 'ZH,CH',
    })).toEqual({ location: 'Zürich, ZH,CH', canton: 'ZH' });
    expect(resolveSourceBackedSwissGeography({
      location: 'Geneva, NY',
      addressLocality: 'Geneva',
      addressRegion: 'NY',
      addressCountry: 'CH',
    })).toBeNull();
    expect(resolveSourceBackedSwissGeography({
      location: 'Geneva',
      addressLocality: 'Geneva',
      addressCountry: 'US',
    })).toBeNull();
    for (const [location, canton] of [
      ['St. Gallen', 'SG'],
      ['St Gallen', 'SG'],
      ['St. Moritz', 'GR'],
      ['St. Gallen Switzerland', 'SG'],
      ['La Chaux-de-Fonds', 'NE'],
      ['Le Locle', 'NE'],
      ['La Tour-de-Peilz', 'VD'],
    ]) {
      expect(resolveSourceBackedSwissGeography(location), location).toMatchObject({ location, canton });
    }
    for (const [location, canton] of [
      ['Zürich HQ', 'ZH'],
      ['Zürich HO', 'ZH'],
      ['Lausanne EP', 'VD'],
    ]) {
      expect(resolveSourceBackedSwissGeography(location), location).toEqual({ location, canton });
    }
    expect(resolveSourceBackedSwissGeography('Brügg be')).toEqual({ location: 'Brügg be', canton: 'BE' });
    expect(resolveSourceBackedSwissGeography('Brügg be, Bern, Switzerland')).toEqual({
      location: 'Brügg be, Bern, Switzerland',
      canton: 'BE',
    });
    expect(resolveSourceBackedSwissGeography('Baden, ag 5400')).toEqual({ location: 'Baden, ag 5400', canton: 'AG' });
    for (const [location, canton] of [
      ['Buchs AG', 'AG'],
      ['Stein AG', 'AG'],
      ['Küsnacht ZH', 'ZH'],
    ]) {
      expect(resolveSourceBackedSwissGeography(location, 'CH'), location).toEqual({
        location,
        canton,
        addressCountry: 'CH',
      });
    }
    for (const [addressLocality, addressRegion] of [
      ['Buchs', 'AG'],
      ['Stein', 'AG'],
      ['Küsnacht', 'ZH'],
      ['Zürich', 'CH-ZH'],
    ]) {
      const locationCandidates = schemaJobLocationCandidates({
        address: { addressLocality, addressRegion, addressCountry: 'CH' },
      });
      expect(locationCandidates).toEqual([expect.objectContaining({
        location: `${addressLocality}, ${addressRegion}`,
        addressCountry: 'CH',
        addressLocality,
        addressRegion,
      })]);
      expect(resolveDetailOrListingSwissGeography({ locationCandidates }, {}).geography).toEqual({
        location: `${addressLocality}, ${addressRegion}`,
        canton: addressRegion.replace(/^CH-/, ''),
        addressCountry: 'CH',
      });
    }
    for (const punctuation of ['.', ':', '!', '?']) {
      expect(resolveSourceBackedSwissGeography(`Brügg be${punctuation}`)).toEqual({
        location: `Brügg be${punctuation}`,
        canton: 'BE',
      });
      expect(resolveSourceBackedSwissGeography(`Sika AG${punctuation}`)).toBeNull();
    }
    expect(resolveSourceBackedSwissGeography('Example Company ag, Zürich')).toEqual({
      location: 'Example Company ag, Zürich',
      canton: 'ZH',
    });
    for (const foreignSubdivision of [
      'Geneva NY',
      'Zurich ON',
      'Geneva Illinois',
      'Baden-Württemberg',
      'Geneva NY14456',
      'Zurich ON N0J1Z0',
      'Geneva Illinois60134',
      'Baden-Württemberg76530',
      'Geneva NSW2000',
      'Geneva HH20095',
      'Geneva NY 14456-6789',
      'Geneva New York 14456-6789',
    ]) expect(resolveSourceBackedSwissGeography(foreignSubdivision), foreignSubdivision).toBeNull();
    expect(resolveSourceBackedSwissGeography('Buchs')).toBeNull();
    expect(resolveSourceBackedSwissGeography('Reinach')).toBeNull();
    expect(resolveSourceBackedSwissGeography('Buchs, Switzerland')).toBeNull();
    expect(resolveSourceBackedSwissGeography('Reinach, Switzerland')).toBeNull();
    expect(resolveSourceBackedSwissGeography({
      location: 'Buchs', addressLocality: 'Buchs', addressRegion: 'Buchs', addressCountry: 'CH',
    })).toBeNull();
    expect(SUBDIVISION_INVENTORY_VERSION).toMatch(/^ISO-3166-2:/);
    expect([...`BW BY BE BB HB HH HE MV NI NW RP SL SN ST SH TH`.split(' ')].every(
      (code) => FOREIGN_SUBDIVISION_CODES.has(code),
    )).toBe(true);
    expect(resolveDetailOrListingSwissGeography(
      { locationCandidates: [{ location: 'Geneva, NY', addressCountry: 'US' }] },
      { location: 'Geneva' },
    )).toMatchObject({ geography: null, explicitlyForeign: true, candidate: { location: '', addressCountry: '' } });
    expect(resolveDetailOrListingSwissGeography(
      { location: 'Remote' },
      { location: 'Chiasso' },
    ).geography).toMatchObject({ location: 'Chiasso', canton: 'TI' });
    const typedDecision = resolveDetailOrListingSwissGeography(
      { locationCandidates: [{
        location: 'Pratteln, BL', addressCountry: 'CH', addressLocality: 'Pratteln',
        addressRegion: 'BL', postalCode: '4133', streetAddress: 'Grüssenweg 1',
      }] },
      {},
    );
    expectTypeOf(typedDecision.candidate).toMatchTypeOf<{
      location: string;
      addressCountry: string;
      addressLocality: string;
      addressRegion: string;
      postalCode: string;
      streetAddress: string;
    }>();
    expect(geographyFieldsForDecision(typedDecision)).toMatchObject({
      location: 'Pratteln, BL',
      canton: 'BL',
      addressLocality: 'Pratteln',
      addressRegion: 'BL',
      postalCode: '4133',
      streetAddress: 'Grüssenweg 1',
    });
    const missingCountryDecision = resolveDetailOrListingSwissGeography(
      { locationCandidates: [{ location: 'Pratteln, BL', addressLocality: 'Pratteln', addressRegion: 'BL' }] },
      {},
    );
    expect(geographyFieldsForDecision(missingCountryDecision, {
      requireExplicitCountryEvidence: true,
    })).not.toHaveProperty('addressCountry');
    expect(geographyFieldsForDecision(missingCountryDecision, {
      requireExplicitCountryEvidence: true,
    })).not.toHaveProperty('country');
    expect(resolveSourceBackedSwissGeography('')).toBeNull();
    expect(resolveSourceBackedSwissGeography('Paris')).toBeNull();
    expect(resolveSourceBackedSwissGeography('Aix-en-Provence, France')).toBeNull();
    expect(resolveSourceBackedSwissGeography('Mercure Aix en Provence Beaumanoir, Aix-en-Provence, France')).toBeNull();
    expect(resolveSourceBackedSwissGeography('Como')).toBeNull();
    expect(resolveSourceBackedSwissGeography('Varese')).toBeNull();
    expect(resolveSourceBackedSwissGeography('Evian')).toBeNull();
  });

  it('usa un inventario ISO versionato e respinge nomi paese terminali non-CH', () => {
    expect(COUNTRY_INVENTORY_VERSION).toMatch(/^ISO-3166-1:/);
    expect(ISO_ALPHA2_COUNTRY_CODES.size).toBe(249);
    expect(FOREIGN_COUNTRY_NAME_LABELS.size).toBeGreaterThan(700);
    for (const location of [
      'Zurich, Netherlands',
      'Geneva, Czech Republic',
      'Buchs, Liechtenstein',
      'Basel, Luxembourg',
      'Geneva, Hong Kong',
      'Santiago, Chile',
      'Swiss Employer, Geneva, Netherlands',
      'Zürich, Paesi Bassi',
      'Genève, République tchèque',
      'Lugano, Fürstentum Liechtenstein',
    ]) {
      expect(resolveSourceBackedSwissGeography(location), location).toBeNull();
    }
    for (const location of [
      'Zürich, Switzerland',
      'Genève, Suisse',
      'Lugano, Svizzera',
      'Chur, Schweiz',
      'Chur, Svizra',
    ]) {
      expect(resolveSourceBackedSwissGeography(location), location).not.toBeNull();
    }
  });

  it('enforces an exact public-origin policy before every spec fetch', async () => {
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const policy = createSpecUrlPolicy(
      { seedUrls: ['https://jobs.example.com/list'] } as any,
      { lookupImpl: publicLookup as any },
    );
    await expect(policy('https://jobs.example.com/job/1')).resolves.toBe('https://jobs.example.com/job/1');
    await expect(policy('https://evil.example/job/1')).rejects.toThrow(/origin not allowed/);
    const credentialedUrl = ['https://user:pass', 'jobs.example.com/job/1'].join('@');
    await expect(policy(credentialedUrl)).rejects.toThrow(/credentials forbidden/);
    await expect(policy('file:///etc/passwd')).rejects.toThrow(/protocol/);

    const explicitCdnPolicy = createSpecUrlPolicy({
      seedUrls: ['https://jobs.example.com/list'],
      allowedDetailOrigins: ['https://cdn.example.com'],
    } as any, { lookupImpl: publicLookup as any });
    await expect(explicitCdnPolicy('https://cdn.example.com/job/1')).resolves.toBe('https://cdn.example.com/job/1');

    const nonPublicIpv4Cases = [
      ['0.0.0.0/8', '0.0.0.1'],
      ['10.0.0.0/8', '10.0.0.1'],
      ['100.64.0.0/10', '100.64.0.1'],
      ['127.0.0.0/8', '127.0.0.1'],
      ['169.254.0.0/16', '169.254.169.254'],
      ['172.16.0.0/12', '172.16.0.1'],
      ['192.0.0.0/24', '192.0.0.1'],
      ['192.0.2.0/24', '192.0.2.1'],
      ['192.88.99.0/24', '192.88.99.1'],
      ['192.168.0.0/16', '192.168.0.1'],
      ['198.18.0.0/15', '198.18.0.1'],
      ['198.51.100.0/24', '198.51.100.1'],
      ['203.0.113.0/24', '203.0.113.1'],
      ['224.0.0.0/4', '224.0.0.1'],
      ['240.0.0.0/4', '240.0.0.1'],
      ['240.0.0.0/4 broadcast', '255.255.255.255'],
    ];
    for (const [cidr, address] of nonPublicIpv4Cases) {
      const seed = `http://${address}/jobs`;
      const privatePolicy = createSpecUrlPolicy({ seedUrls: [seed] } as any, { lookupImpl: publicLookup as any });
      await expect(privatePolicy(seed), cidr).rejects.toThrow(/unsafe prospector URL host/);
    }
    for (const address of ['192.0.0.9', '192.0.0.10']) {
      const seed = `https://${address}/jobs`;
      const publicExceptionPolicy = createSpecUrlPolicy({ seedUrls: [seed] } as any, { lookupImpl: publicLookup as any });
      await expect(publicExceptionPolicy(seed), address).resolves.toBe(seed);
    }

    for (const [embeddedIpv4, address] of [
      ['127.0.0.1', '64:ff9b::7f00:1'],
      ['169.254.169.254', '64:ff9b::a9fe:a9fe'],
      ['10.0.0.1', '64:ff9b::a00:1'],
      ['192.0.2.1', '64:ff9b::c000:201'],
    ]) {
      const seed = `https://[${address}]/jobs`;
      const nat64Policy = createSpecUrlPolicy({ seedUrls: [seed] } as any, { lookupImpl: publicLookup as any });
      await expect(nat64Policy(seed), embeddedIpv4).rejects.toThrow(/unsafe prospector URL host/);
    }

    const nonPublicIpv6Cases = [
      ['::/128', '::'],
      ['::1/128', '::1'],
      ['::ffff:0:0/96', '::ffff:7f00:1'],
      ['64:ff9b:1::/48', '64:ff9b:1::1'],
      ['100::/64', '100::1'],
      ['100:0:0:1::/64', '100:0:0:1::1'],
      ['2001::/32 TEREDO', '2001::1'],
      ['2001:2::/48', '2001:2::1'],
      ['2001:10::/28 deprecated ORCHID', '2001:10::1'],
      ['2001::/23 unallocated gap', '2001:5::1'],
      ['2001::/23 unallocated gap', '2001:40::1'],
      ['2001::/23 unallocated gap', '2001:1ff::1'],
      ['2001:db8::/32', '2001:db8::1'],
      ['2002::/16 6to4', '2002::1'],
      ['3fff::/20', '3fff::1'],
      ['5f00::/16', '5f00::1'],
      ['fc00::/7', 'fc00::1'],
      ['fe80::/10', 'fe80::1'],
      ['ff00::/8', 'ff02::1'],
      ['deprecated site-local', 'fec0::1'],
      ['deprecated site-local upper edge', 'fedf::1'],
      ['unallocated top-level prefix', '4000::1'],
      ['unallocated top-level prefix', '8000::1'],
      ['legacy IPv4-compatible', '::7f00:1'],
      ['unallocated GUA gap', '2001:1000::1'],
      ['reserved GUA gap', '2b00::1'],
    ];
    for (const [cidr, address] of nonPublicIpv6Cases) {
      const seed = `http://[${address}]/jobs`;
      const privatePolicy = createSpecUrlPolicy({ seedUrls: [seed] } as any, { lookupImpl: publicLookup as any });
      await expect(privatePolicy(seed), cidr).rejects.toThrow(/unsafe prospector URL host/);
    }
    // The two common textual forms of IPv4-mapped IPv6 must stay equivalent.
    for (const seed of [
      'http://[::ffff:127.0.0.1]/jobs',
      'http://[::ffff:a9fe:a9fe]/jobs',
    ]) {
      const privatePolicy = createSpecUrlPolicy({ seedUrls: [seed] } as any, { lookupImpl: publicLookup as any });
      await expect(privatePolicy(seed), seed).rejects.toThrow(/unsafe prospector URL host/);
    }

    const publicIpv6Cases = [
      ['64:ff9b::/96 public 8.8.8.8', '64:ff9b::808:808'],
      ['64:ff9b::/96 public IANA exception 192.0.0.9', '64:ff9b::c000:9'],
      ['2001:1::1/128', '2001:1::1'],
      ['2001:1::2/128', '2001:1::2'],
      ['2001:1::3/128', '2001:1::3'],
      ['2001:3::/32', '2001:3::1'],
      ['2001:4:112::/48', '2001:4:112::1'],
      ['2001:20::/28', '2001:20::1'],
      ['2001:30::/28', '2001:30::1'],
      ['2620:4f:8000::/48', '2620:4f:8000::1'],
      ['allocated APNIC GUA', '2001:200::1'],
      ['allocated APNIC GUA upper block', '2001:b000::1'],
      ['allocated RIPE GUA', '2003::1'],
      ['allocated APNIC 2024 block', '2410::1'],
      ['allocated ARIN direct block', '2610::1'],
      ['allocated ARIN direct block', '2620::1'],
      ['allocated ARIN 2019 block', '2630::1'],
      ['allocated LACNIC GUA', '2800::1'],
      ['allocated RIPE 2019 block', '2a10::1'],
      ['allocated ARIN GUA', '2606:4700:4700::1111'],
      ['allocated RIPE GUA', '2a00:1450:4000::1'],
      ['allocated AFRINIC GUA', '2c0f:f248::1'],
    ];
    for (const [cidr, address] of publicIpv6Cases) {
      const seed = `https://[${address}]/jobs`;
      const publicSpecialPolicy = createSpecUrlPolicy({ seedUrls: [seed] } as any, { lookupImpl: publicLookup as any });
      await expect(publicSpecialPolicy(seed), cidr).resolves.toBe(seed);
    }
  });

  it('vincola al socket la risoluzione pubblica e non riusa un pre-check DNS vulnerabile al rebinding', async () => {
    const answers = [
      [{ address: '93.184.216.34', family: 4 }],
      [{ address: '10.0.0.7', family: 4 }],
    ];
    let calls = 0;
    const policy = createSpecUrlPolicy(
      { seedUrls: ['https://jobs.example.com/list'] } as any,
      { lookupImpl: (async () => answers[Math.min(calls++, answers.length - 1)]) as any },
    ) as any;
    // Structural URL validation performs no separately cached DNS pre-check.
    await expect(policy('https://jobs.example.com/job/1')).resolves.toBe('https://jobs.example.com/job/1');
    expect(calls).toBe(0);

    const connect = () => new Promise<{ address: string, family: number }>((resolve, reject) => {
      policy.connectionLookup('jobs.example.com', { family: 4 }, (error: Error | null, address: string, family: number) => {
        if (error) reject(error);
        else resolve({ address, family });
      });
    });
    await expect(connect()).resolves.toEqual({ address: '93.184.216.34', family: 4 });
    await expect(connect()).rejects.toThrow(/unsafe prospector DNS target/);
    expect(calls).toBe(2);
    expect(policy.dispatcher?.constructor?.name).toBe('Agent');
    await policy.dispatcher.close();

    const privateTargetUrl = 'http://jobs.example.test/list';
    const privateTargetPolicy = createSpecUrlPolicy(
      { seedUrls: [privateTargetUrl] } as any,
      { lookupImpl: (async () => [{ address: '127.0.0.1', family: 4 }]) as any },
    ) as any;
    try {
      await fetchFollowingValidatedRedirects(privateTargetUrl, {
        fetchImpl: undiciFetch as any,
        validateUrl: privateTargetPolicy,
        requestOptions: { dispatcher: privateTargetPolicy.dispatcher } as any,
      });
      throw new Error('expected the connection-time DNS guard to reject loopback');
    } catch (error: any) {
      expect(error?.cause?.message || error?.message).toMatch(/unsafe prospector DNS target/);
    } finally {
      await privateTargetPolicy.dispatcher.close();
    }
  });

  it('validates redirect and effective URLs without fetching a forbidden target', async () => {
    const policy = createSpecUrlPolicy(
      { seedUrls: ['https://jobs.example.com/list'] } as any,
      { lookupImpl: (async () => [{ address: '93.184.216.34', family: 4 }]) as any },
    );
    const fetched = [] as string[];
    const redirectingFetch = async (url: string) => {
      fetched.push(url);
      return {
        ok: false,
        status: 302,
        url,
        headers: { get: () => 'http://169.254.169.254/latest/meta-data' },
      } as any;
    };
    await expect(fetchFollowingValidatedRedirects('https://jobs.example.com/list', {
      fetchImpl: redirectingFetch as any,
      validateUrl: policy,
    })).rejects.toThrow(/origin not allowed|unsafe prospector URL host/);
    expect(fetched).toEqual(['https://jobs.example.com/list']);

    const forgedEffectiveFetch = async (url: string) => ({
      ok: true,
      status: 200,
      url: 'https://evil.example/job/1',
      headers: { get: () => null },
      text: async () => '<h1>Job</h1>',
    }) as any;
    await expect(fetchFollowingValidatedRedirects('https://jobs.example.com/list', {
      fetchImpl: forgedEffectiveFetch as any,
      validateUrl: policy,
    })).rejects.toThrow(/origin not allowed/);

    let observedDispatcher: unknown;
    const html = await fetchHtml('https://jobs.example.com/list', {
      fetchImpl: (async (url: string, options: any) => {
        observedDispatcher = options.dispatcher;
        return {
          ok: true,
          status: 200,
          url,
          headers: { get: () => null },
          text: async () => '<h1>Job</h1>',
        } as any;
      }) as any,
      validateRedirectUrl: policy,
      dispatcher: (policy as any).dispatcher,
    });
    expect(html).toBe('<h1>Job</h1>');
    expect(observedDispatcher).toBe((policy as any).dispatcher);
    await (policy as any).dispatcher.close();
  });

  it('non lascia fallback geografici nei parser prodotti dal prospector', () => {
    const parserDir = path.resolve(process.cwd(), 'scripts/lib');
    const parsers = fs.readdirSync(parserDir)
      .filter((name) => name.endsWith('-job-parser.mjs'))
      .map((name) => ({ name, source: fs.readFileSync(path.join(parserDir, name), 'utf8') }))
      .filter(({ source }) => source.includes('runSpecInProduction(spec'));
    expect(parsers.length).toBeGreaterThan(0);
    for (const { name, source } of parsers) {
      expect(source, name).not.toMatch(/listing\.location\s*\|\|\s*['"]Lugano['"]/);
      // A structured spread is stricter than the legacy location-only call:
      // the shared resolver also sees country, canton and postal evidence.
      expect(source, name).toMatch(
        /resolve(?:SpecRow|SourceBacked)SwissGeography\(\s*(?:listing(?:\.location)?|\{\s*\.\.\.listing(?:\s*[,}]))/,
      );
      expect(source, name).toContain('listing.addressLocality');
      expect(source, name).toMatch(/listing\.addressRegion|addressRegion:\s*(?:geography\.)?canton/);
      expect(source, name).toContain('listing.postalCode');
      expect(source, name).toContain('listing.streetAddress');
      // I parseri prodotti devono scartare anche descrizioni vuote. La forma
      // minima è usata dallo scaffold; i parser con soglia di qualità possono
      // usare direttamente una guardia più forte, che copre anche il caso vuoto.
      expect(
        source.includes('if (!descriptionText) continue;')
          || /if\s*\(\s*!descriptionText\s*\)\s*\{[^{}]*\bcontinue;\s*\}/.test(source)
          || source.includes('if (descriptionText.split(/\\s+/).filter(Boolean).length < MIN_DESCRIPTION_WORDS) continue;')
          // This source uses the shared 80-character/12-word body floor and
          // throws a typed snapshot failure, which is stricter than skipping.
          || source.includes('if (!isSufficientVacancyDescription(descriptionText))')
          || source.includes('meetsSourceBodyFloor(descriptionText)'),
        `${name}: description guard`,
      ).toBe(true);
      expect(source, name).not.toMatch(/description(?:ByLocale)?:.*descriptionText\s*\|\|/);
    }
    const scaffold = fs.readFileSync(path.resolve(process.cwd(), 'scripts/scaffold-crawler.mjs'), 'utf8');
    expect(scaffold).toContain('listing.addressLocality');
    expect(scaffold).toContain('listing.streetAddress');
    expect(scaffold).toContain('if (!descriptionText) continue;');
  });

  it('non lascia fallback HQ nei sibling dedicati con sorgenti multi-localita', () => {
    const parserDir = path.resolve(process.cwd(), 'scripts/lib');
    const forbiddenByParser = {
      'givaudan-job-parser.mjs': ["raw.city || 'Vernier, Switzerland'", '|| `${HQ.city}, Switzerland`'],
      'hermes-job-parser.mjs': ["|| 'Genève'", "|| 'GE'"],
      'hilti-job-parser.mjs': ['location: location || HQ.addressLocality', 'inferredCanton || HQ.canton'],
      'ikea-job-parser.mjs': ['|| HQ_CANTON', '|| HQ_CITY'],
      'implenia-job-parser.mjs': ['|| HQ.city', '|| HQ.canton'],
      'mabetex-job-parser.mjs': ["listing.location || 'Lugano'", "getCompanyDefaults('mabetex')"],
      'proton-job-parser.mjs': ["listing.location || 'Geneva'", "|| 'TI'"],
      'sika-job-parser.mjs': ['|| `${HQ.city}, ${HQ.addressRegion}, Switzerland`', '|| HQ.canton'],
      'thermo-fisher-scientific-job-parser.mjs': ['raw?.city || HQ.city', '|| `${HQ.city}, Switzerland`'],
    };

    for (const [name, forbidden] of Object.entries(forbiddenByParser)) {
      const source = fs.readFileSync(path.join(parserDir, name), 'utf8');
      const resolverReferences = source.match(
        /resolve(?:SourceBacked|DetailOrListing)SwissGeography/g,
      )?.length || 0;
      expect(resolverReferences, name).toBeGreaterThanOrEqual(2);
      for (const fragment of forbidden) expect(source, `${name}: ${fragment}`).not.toContain(fragment);
    }
  });

  it('accepts only URLs the learned template matches', () => {
    const rx = templateToRegex('/annunci-lavoro/*');
    expect(rx.test('/annunci-lavoro/Autista-CE-111111.htm')).toBe(true);
    // Navigation and deeper paths are chrome, and unattended chrome becomes a
    // published fake vacancy.
    expect(rx.test('/chi-siamo')).toBe(false);
    expect(rx.test('/annunci-lavoro/a/b')).toBe(false);
  });

  it('honours a numeric placeholder', () => {
    expect(templateToRegex('/job/#').test('/job/12345')).toBe(true);
    expect(templateToRegex('/job/#').test('/job/about')).toBe(false);
  });

  it('supports placeholders embedded in a path segment', () => {
    const rx = templateToRegex('/stellen/*-#/');
    expect(rx.test('/stellen/architekt-12345/')).toBe(true);
    expect(rx.test('/stellen/jobs_cat-architekt/')).toBe(false);
    expect(rx.test('/stellen/architekt-no-id/')).toBe(false);
  });

  it('accepts every shape of a multilingual template list', () => {
    // Un sito multilingue pubblica lo stesso annuncio sotto una forma di URL
    // per lingua: con una forma sola le altre lingue sparivano in silenzio e
    // il crawler pubblicava zero annunci (okjob, issue #6638).
    const rx = templateToRegex(['/offres-demplois/*/', '/de/jobangebote/*/']);
    expect(rx.test('/offres-demplois/mecatronicien-automobile-yverdon-les-bains/')).toBe(true);
    expect(rx.test('/de/jobangebote/leitung-pflege-zuerich/')).toBe(true);
    // La lista allarga le forme ammesse, non allenta il filtro: la chrome del
    // sito resta fuori.
    expect(rx.test('/contact')).toBe(false);
    expect(rx.test('/de/jobangebote/a/b/')).toBe(false);
  });
});

describe('classificazione degli errori di sintesi', () => {
  it('non riassorbe un errore qualsiasi col nome sovrascritto', () => {
    // Il duck-typing sul solo `.name` avrebbe fatto passare per «rumore
    // atteso» un errore di tutt'altra natura — cioe' esattamente il bug che la
    // distinzione vuole rendere visibile.
    const spoofed = { name: 'URIError', message: 'non sono un Error' };
    expect(isExpectedSynthesisError(spoofed)).toBe(false);
  });

  it('riconosce un URIError vero, anche ri-lanciato', () => {
    expect(isExpectedSynthesisError(new URIError('URI malformed'))).toBe(true);
    const rethrown = new Error('URI malformed');
    rethrown.name = 'URIError';
    expect(isExpectedSynthesisError(rethrown)).toBe(true);
  });

  it('non scambia un bug di programmazione per rumore', () => {
    expect(isExpectedSynthesisError(new TypeError('x is not a function'))).toBe(false);
    expect(isExpectedSynthesisError(new Error('boom'))).toBe(false);
    expect(isExpectedSynthesisError(null)).toBe(false);
  });
});

describe('identificatori del crawler generato', () => {
  it('non lascia un trattino dentro il nome di funzione', () => {
    // Il difetto: `replace(/-([a-z])/g, ...)` toglieva il trattino solo davanti
    // a una lettera MINUSCOLA, quindi `recruitingapp-2862` generava
    // `isRecruitingapp-2862Job` — non JavaScript. Nessun crawler scritto a mano
    // l'aveva colpito, perche' le loro chiavi non hanno cifre dopo un trattino;
    // le chiavi che arrivano dai tenant di un ATS ce l'hanno quasi sempre.
    expect(pascalIdentifier('recruitingapp-2862')).toBe('Recruitingapp2862');
    expect(`is${pascalIdentifier('recruitingapp-2862')}Job`).toMatch(/^[A-Za-z_$][A-Za-z0-9_$]*$/);
  });

  it('resta compatibile con le chiavi scritte a mano', () => {
    expect(pascalIdentifier('a-plus-plus-group')).toBe('APlusPlusGroup');
    expect(constPrefix('a-plus-plus-group')).toBe('A_PLUS_PLUS_GROUP');
  });

  it('non produce un identificatore che inizia con una cifra', () => {
    expect(pascalIdentifier('2862-tenant')).toBe('C2862Tenant');
    expect(pascalIdentifier('2862-tenant')).toMatch(/^[A-Za-z_$]/);
  });

  it('preferisce il nome dell`azienda quando il tenant id e` opaco', () => {
    // `recruitingapp-2862` non dice di chi e' il crawler, e finisce nei nomi
    // dei file, nel manifest e nei gruppi di workflow.
    expect(crawlerKeyFor({ tenantHost: 'recruitingapp-2862.umantis.com', name: 'Mammut eRecruiting' }))
      .toBe('mammut-erecruiting');
    // Un tenant leggibile resta la chiave migliore: e' stabile e unico.
    expect(crawlerKeyFor({ tenantHost: 'vaudoise.softgarden.io', name: 'Vaudoise Assurances' })).toBe('vaudoise');
  });
});
