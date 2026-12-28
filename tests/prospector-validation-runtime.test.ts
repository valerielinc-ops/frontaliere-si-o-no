import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { clearPoliteFetchStateForTests } from '../scripts/lib/prospector/polite-fetch.mjs';
import { observeSpecInProduction, runSpecInProduction } from '../scripts/lib/prospector/spec-crawler.mjs';
import { gradeExtraction, gradeVacancy } from '../scripts/lib/prospector/validate.mjs';
import { isGenericVacancyTitle, rawDetailTitleEvidence, selectPublishableTitle } from '../scripts/lib/prospector/production-title.mjs';
import { selectValidationSample } from '../scripts/lib/prospector/validation-sample.mjs';
import { isValidationRetryDue, prioritizeValidationSpecs, applyValidationRuntimeState, PROMOTED_REPROOF_SHARE } from '../scripts/lib/prospector/validation-schedule.mjs';
import { reconcileOpenPromotions } from '../scripts/lib/prospector/promotion-reconciliation.mjs';
import { candidateStatusAfterValidation, evaluatePromotion, selectForPromotion, stalePromotedBlocks } from '../scripts/lib/prospector/promotion-gate.mjs';
import { requeuePromotedCandidate, requeueSpeclessTwinCandidate, specCandidateLookup } from '../scripts/lib/prospector/candidate-store.mjs';
import { createSourceClaims, findSpeclessPromotedTwins } from '../scripts/lib/prospector/spec-source.mjs';
import { CURRENT_QUALITY_CONTRACT_VERSION } from '../scripts/lib/prospector/quality-contract.mjs';
import {
  productionRuntimeOptionsFor,
  sourceAdapterRuntimeObservationFor,
} from '../scripts/lib/prospector/source-adapters.mjs';
import { matchExistingCrawlerForCompleteSnapshot } from '../scripts/lib/prospector/runtime-duplicate.mjs';
import {
  validationSnapshotAfterGradeFailure,
  validationSnapshotMetadataFor,
} from '../scripts/lib/prospector/snapshot-comparison.mjs';

const PUBLIC_IP = [{ address: '93.184.216.34', family: 4 }];
const DESCRIPTION = 'The successful candidate will plan and deliver reliable customer services, work with the engineering team, document procedures, solve operational issues, and support continuous improvement across the organisation. '.repeat(3);
const SHORT_SOURCE_DESCRIPTION = 'Wir bieten eine abwechslungsreiche und spannende Lehrstelle. Wenn dich dieser Lehrberuf interessiert, dann bist du bei uns genau richtig. Wir suchen motivierte und begeisterte Talente. Starte deine Zukunft bei uns noch heute.';
const VALIDATION_ENTRYPOINT = new URL('../scripts/prospect-validate.mjs', import.meta.url);

function fixtureSpec({
  firstTwoLocations = 'missing',
  populationCount = 10,
  genericListingTitleIndex = -1,
  allLocationsSwiss = false,
  foreignLocationIndex = -1,
  detailDescription = DESCRIPTION,
  detailDescriptions,
  listingTitle,
  nativeTitle,
  detailTitleLeadIn,
}: {
  firstTwoLocations?: 'missing' | 'foreign';
  populationCount?: number;
  genericListingTitleIndex?: number;
  allLocationsSwiss?: boolean;
  foreignLocationIndex?: number;
  detailDescription?: string;
  detailDescriptions?: string[];
  listingTitle?: string;
  nativeTitle?: string;
  detailTitleLeadIn?: string;
} = {}) {
  const seed = 'https://employer.example/careers/';
  const urls = Array.from({ length: populationCount }, (_, index) => `https://employer.example/jobs/${index + 1}`);
  const listing = urls.map((url, index) => `<a href="${url}">${index === genericListingTitleIndex
    ? 'Jobs'
    : listingTitle || `Platform Engineer ${index + 1}`}</a>`).join('\n');
  const detailBodies = new Map(urls.map((url, index) => {
    const description = detailDescriptions?.[index] ?? detailDescription;
    const isForeignLocation = index === foreignLocationIndex
      || (foreignLocationIndex < 0 && index < 2 && firstTwoLocations === 'foreign');
    const jobLocation = isForeignLocation
      ? { address: { addressLocality: 'Vaduz', addressCountry: 'LI' } }
      : index < 2 && !allLocationsSwiss
        ? undefined
      : { address: { addressLocality: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH' } };
    const posting = {
      '@type': 'JobPosting',
      title: 'Header',
      description,
      ...(jobLocation ? { jobLocation } : {}),
    };
    const nativeTitleBlock = detailTitleLeadIn && nativeTitle
      ? `<p>${detailTitleLeadIn} <strong>${nativeTitle}</strong></p>`
      : '';
    return [url, `<html><head><title>Header</title></head><body><h1>Header</h1>
      <script type="application/ld+json">${JSON.stringify(posting)}</script>
      <main>${nativeTitleBlock}<p>Platform Engineer ${index + 1}</p><p>${description}</p></main></body></html>`];
  }));
  const fetchImpl = async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n');
    if (url === seed) return new Response(listing);
    const detail = detailBodies.get(url);
    if (detail) return new Response(detail);
    throw new Error(`unexpected fixture URL: ${url}`);
  };
  return {
    spec: {
      companyKey: 'employer',
      companyName: 'Employer',
      companyHost: 'employer.example',
      mode: 'template',
      seedUrls: [seed],
      detailTemplate: '/jobs/*',
      detailEnrichment: true,
      ...(detailTitleLeadIn ? { detailTitleLeadIn } : {}),
      detailFetchWorkers: 4,
    } as any,
    urls,
    fetchImpl,
    runtime: {
      fetchImpl,
      lookupImpl: async () => PUBLIC_IP,
      sleepImpl: async () => {},
      hostDelayMs: 0,
      retries: 0,
      jinaRetries: 0,
      disableWafProxy: true,
    },
  };
}

describe('Prospector production validation', () => {
  it('wires source ownership into complete-snapshot duplicate validation', () => {
    const source = readFileSync(VALIDATION_ENTRYPOINT, 'utf8');
    const ownershipLoad = 'const ownership = loadSourceHostOwnership(ROOT, { urls: true });';
    const duplicateCheck = 'const twin = productionAudit ? null : matchExistingCrawlerForCompleteSnapshot(';
    const ownershipLoadAt = source.indexOf(ownershipLoad);
    const duplicateCheckAt = source.indexOf(duplicateCheck);
    const duplicateCall = source.slice(duplicateCheckAt, source.indexOf('\n  if (twin)', duplicateCheckAt));

    expect(source).toContain("import { loadSourceHostOwnership } from './lib/crawler-source-hosts.mjs';");
    expect(ownershipLoadAt).toBeGreaterThan(-1);
    expect(duplicateCheckAt).toBeGreaterThan(ownershipLoadAt);
    expect(duplicateCall).toContain('\n    ownership,\n');
  });

  it('keeps a grade exception incomplete and schedules the next validation retry', () => {
    const startedAt = '2026-10-20T10:00:00.000Z';
    const completeObservation = {
      exactListingCount: true,
      listingPopulationComplete: true,
      promotionObservationComplete: true,
      complete: true,
      listingCount: 1,
      publishableCount: 1,
    };
    const failed = validationSnapshotAfterGradeFailure(
      [{ url: 'https://employer.example/jobs/1' }],
      startedAt,
      'run-grade-failure',
      completeObservation,
      new Error('grade extraction failed'),
    );
    expect(failed.runtimeObservation).toMatchObject({
      complete: false,
      promotionObservationComplete: false,
      failure: 'grade extraction failed',
    });
    expect(failed.metadata.runtimeSnapshotComplete).toBe(false);
    expect(failed.snapshot).toMatchObject({
      complete: false,
      runtimeSnapshotComplete: false,
      exactListingCount: true,
      listingPopulationComplete: true,
    });

    const report: any = {
      verdict: 'good',
      problems: [],
      samples: [],
      runErrors: [],
      runtimeObservation: failed.runtimeObservation,
      vacancyCount: 1,
    };
    applyValidationRuntimeState(report, failed.metadata.runtimeSnapshotComplete, startedAt);
    expect(report).toMatchObject({
      verdict: 'weak',
      runtimeSnapshotComplete: false,
      runtimeFailureCategory: 'runtime',
      retryAfterAt: '2026-10-21T10:00:00.000Z',
    });
    expect(report.problems).toContain('runtime snapshot incompleto: grade extraction failed');
    expect(candidateStatusAfterValidation(report)).toBe('validated');

    const scheduleEntry = {
      at: startedAt,
      runtimeSnapshotComplete: report.runtimeSnapshotComplete,
      retryAfterAt: report.retryAfterAt,
    };
    expect(isValidationRetryDue({ validationHistory: [scheduleEntry] }, startedAt)).toBe(false);
    expect(isValidationRetryDue({ validationHistory: [scheduleEntry] }, report.retryAfterAt)).toBe(true);
  });

  it('reads Open Graph title regardless of meta attribute order', () => {
    expect(rawDetailTitleEvidence('<meta property="og:title" content="Senior Engineer">').rawOpenGraphTitle)
      .toBe('Senior Engineer');
    expect(rawDetailTitleEvidence('<meta content="Senior Engineer" property="og:title">').rawOpenGraphTitle)
      .toBe('Senior Engineer');
    expect(rawDetailTitleEvidence('<meta content="Senior Engineer" name="og:title">').rawOpenGraphTitle)
      .toBe('Senior Engineer');
    expect(rawDetailTitleEvidence('<meta property="og:title" content="Senior > Engineer">').rawOpenGraphTitle)
      .toBe('Senior > Engineer');
  });

  it('reads a source-configured vacancy title after its native detail label', () => {
    const title = 'Zerspanungsmechaniker/in (100%)';
    const leadIn = 'Sie suchen eine neue Herausforderung als';
    const rawTitles = rawDetailTitleEvidence(
      `<h1>Offene Stellen</h1><p>${leadIn} <strong>Zerspanungsmechaniker/in &#40;100%&#41;</strong></p>`,
      { detailTitleLeadIn: leadIn },
    );

    expect(rawTitles.rawLeadInTitle).toBe(title);
    expect(isGenericVacancyTitle('Mehr Info')).toBe(true);
    expect(selectPublishableTitle('Offene Stellen', 'Mehr Info', [
      rawTitles.rawH1Title,
      rawTitles.rawOpenGraphTitle,
      rawTitles.rawLeadInTitle,
      rawTitles.rawDocumentTitle,
    ])).toBe(title);
    expect(isGenericVacancyTitle('Details')).toBe(true);
    expect(selectPublishableTitle('Offene Stellen', 'Mehr Info', [
      'Offene Stellen',
      '',
      '',
      'Details - im-sibold.ch',
    ])).toBe('');
  });

  it('ignores metadata-shaped text inside attributes and raw-text elements', () => {
    const fake = '<meta property="og:title" content="Fake title">';
    const html = `<div data-template='${fake}'></div><script>const decoy = ${JSON.stringify(fake)};</script>`
      + '<meta property="og:title" content="Live title">';

    expect(rawDetailTitleEvidence(html).rawOpenGraphTitle).toBe('Live title');
  });

  it('keeps a valid listing title when the detail H1 is generic chrome', () => {
    expect(isGenericVacancyTitle('Header')).toBe(true);
    expect(selectPublishableTitle('Header', 'Platform Engineer')).toBe('Platform Engineer');
    expect(selectPublishableTitle('Jobs', 'Offene Stellen')).toBe('');
    expect(selectPublishableTitle('Mehr erfahren', 'Mehr erfahren', ['Mehr erfahren', 'Careers | Employer']))
      .toBe('');
    expect(selectPublishableTitle('Mehr erfahren', 'Mehr erfahren', ['', 'Disposition Küche - Jobportal | Hans Eisenring']))
      .toBe('Disposition Küche');
    expect(selectPublishableTitle('Mehr erfahren', 'Mehr erfahren', 'Careers | Employer')).toBe('');
  });

  it('drops a listing-card action only when detail evidence confirms the full role', () => {
    const role = 'Anlagen- und Apparatebauer / Schweisser - w / m / d (Pensum 100 %)';
    const card = `${role} Mehr erfahren`;
    expect(selectPublishableTitle('', card, ['', role, role])).toBe(role);
    expect(selectPublishableTitle('', 'C# developer apply now', ['C developer', '', '']))
      .toBe('C# developer apply now');
    expect(selectPublishableTitle(card, card, [role, '', role])).toBe(role);
    expect(selectPublishableTitle('', card, ['', 'Offene Stellen', role])).toBe(card);
    expect(selectPublishableTitle('', `${role} für die Produktion`, ['', role, role]))
      .toBe(`${role} für die Produktion`);
  });

  it('publishes the configured native detail title when the listing title is a CTA', async () => {
    const role = 'Zerspanungsmechaniker/in (100%)';
    const leadIn = 'Sie suchen eine neue Herausforderung als';
    const { spec, runtime, urls } = fixtureSpec({
      populationCount: 1,
      allLocationsSwiss: true,
      listingTitle: 'Mehr Info',
      nativeTitle: role,
      detailTitleLeadIn: leadIn,
    });
    clearPoliteFetchStateForTests();
    try {
      const observed = await observeSpecInProduction(spec, runtime);
      expect(observed.vacancies.map((vacancy) => vacancy.title)).toEqual([role]);
      expect(observed.vacancies.map((vacancy) => vacancy.url)).toEqual(urls);
      expect([...observed.titleEvidenceByUrl.values()].map((evidence) => evidence.titleSource))
        .toEqual(['raw_lead_in']);

      const report = await gradeExtraction(spec, observed.vacancies, {
        sampleSize: 1,
        runtimeObservation: observed.observation,
        observedDetailsByUrl: observed.detailPagesByUrl,
        titleEvidenceByUrl: observed.titleEvidenceByUrl,
        sampleDate: new Date(),
        lookupImpl: async () => PUBLIC_IP,
        fetchImpl: runtime.fetchImpl,
        sleepImpl: async () => {},
      });
      expect(report).toMatchObject({ vacancyCount: 1, sampled: 1, titleMatchRate: 1 });
      expect(report.samples[0]).toMatchObject({ titleEvidenceSource: 'raw_lead_in', titleMatch: 1 });
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('uses the detail title and labelled workplace when listing data contains CTAs and a company address', async () => {
    const seed = 'https://hanseisenring.ch/unternehmen/karriere/jobportal';
    const roles = [
      { slug: 'disposition-kueche', title: 'Disposition Küche', locality: 'Münchwilen', canton: 'TG' },
      { slug: 'sachbearbeitung-servicecenter', title: 'Sachbearbeitung Servicecenter', locality: 'Wängi', canton: 'TG' },
      { slug: 'projektleitung-abacus', title: 'Projektleitung Abacus', locality: 'Oensingen', canton: 'SO' },
      { slug: 'servicetechnik-ostschweiz', title: 'Servicetechnik', locality: 'Einsatzgebiet Ostschweiz oder Region Zürich', canton: '' },
    ];
    const urls = roles.map(({ slug }) => `${seed}/${slug}`);
    const detailsByUrl = new Map(roles.map((role, index) => {
      const structuredPosting = {
        '@type': 'JobPosting',
        title: 'Mehr erfahren',
        description: DESCRIPTION,
        jobLocation: {
          address: {
            '@type': 'PostalAddress',
            addressLocality: 'Sirnach',
            addressRegion: 'TG',
            addressCountry: 'CH',
          },
        },
      };
      const body = `<html><head><title>${role.title} - Jobportal - Karriere - Unternehmen | Hans Eisenring</title>
        <meta property="og:title" content="${role.title}" /></head><body>
        <main><script type="application/ld+json">${JSON.stringify(structuredPosting)}</script>
        <div><h3>Arbeitsort</h3><div class="c-bodytext"><p>${role.locality}${role.canton ? ` (${role.canton})` : ''}</p></div></div>
        <p>${DESCRIPTION}</p><p>Aufgaben und Anforderungen für ${role.title}.</p></main></body></html>`;
      return [urls[index], body];
    }));
    const listing = roles.map((_, index) => `<a href="${urls[index]}">Mehr erfahren</a>`).join('\n');
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /');
      if (url === seed) return new Response(listing);
      const body = detailsByUrl.get(url);
      if (body) return new Response(body);
      throw new Error(`unexpected fixture URL: ${url}`);
    };
    const spec = {
      companyKey: 'hanseisenring',
      companyName: 'Hans Eisenring AG',
      companyHost: 'hanseisenring.ch',
      mode: 'template',
      seedUrls: [seed],
      detailTemplate: '/unternehmen/karriere/jobportal/*',
      detailEnrichment: true,
      detailLocationLabel: 'Arbeitsort',
      qualityContractVersion: 2,
      detailFetchWorkers: 3,
    } as any;
    const runtime = {
      fetchImpl,
      lookupImpl: async () => PUBLIC_IP,
      sleepImpl: async () => {},
      hostDelayMs: 0,
      retries: 0,
      jinaRetries: 0,
      disableWafProxy: true,
    };

    expect(isGenericVacancyTitle('Mehr erfahren')).toBe(true);
    expect(selectPublishableTitle('Mehr erfahren', 'Mehr erfahren', ['Disposition Küche']))
      .toBe('Disposition Küche');

    clearPoliteFetchStateForTests();
    try {
      const observed = await observeSpecInProduction(spec, runtime);
      const publishableRoles = roles.filter((role) => role.canton);
      expect(observed.vacancies.map((vacancy) => vacancy.title)).toEqual(publishableRoles.map((role) => role.title));
      expect([...observed.titleEvidenceByUrl.values()].map((evidence) => evidence.titleSource))
        .toEqual(['raw_open_graph', 'raw_open_graph', 'raw_open_graph']);
      expect(observed.vacancies.map((vacancy) => vacancy.location))
        .toEqual(publishableRoles.map((role) => role.locality));
      expect(observed.vacancies.map((vacancy) => vacancy.canton))
        .toEqual(publishableRoles.map((role) => role.canton));
      expect(observed.observation.dropCounts).toMatchObject({ source_backed_geography_missing: 1 });

      const sampleDate = new Date();
      const report = await gradeExtraction(spec, observed.vacancies, {
        sampleSize: 3,
        runtimeObservation: observed.observation,
        observedDetailsByUrl: observed.detailPagesByUrl,
        titleEvidenceByUrl: observed.titleEvidenceByUrl,
        sampleDate,
        lookupImpl: async () => PUBLIC_IP,
        fetchImpl,
        sleepImpl: async () => {},
      });
      expect(report).toMatchObject({
        qualityContractVersion: 2,
        vacancyCount: 3,
        sampled: 3,
        titleMatchRate: 1,
        locationSourceRate: 0.75,
        verdict: 'good',
      });
      expect(report.samples.every((sample) => sample.titleEvidenceSource === 'raw_open_graph' && sample.titleMatch === 1))
        .toBe(true);
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('grades the production output, counts unexpected geography drops, and rejects an incomplete snapshot', async () => {
    const { spec, urls, runtime } = fixtureSpec();
    clearPoliteFetchStateForTests();
    try {
      let rejected: any;
      try {
        await runSpecInProduction(spec, runtime);
      } catch (error) {
        rejected = error;
      }
      expect(rejected).toBeInstanceOf(Error);
      expect(rejected.specRuntimeObservation).toMatchObject({
        listingCount: 10,
        publishableCount: 8,
        runtimeOutputCount: 0,
        snapshotAccepted: false,
        exactListingCount: true,
        qualityDropDenominator: 10,
        complete: false,
        sourceBackedLocationCount: 8,
        sourceBackedLocationDenominator: 10,
        dropCounts: { source_backed_geography_missing: 2 },
        detailDrop: { candidates: 10, rejected: 2, dropped: 2 },
      });

      clearPoliteFetchStateForTests();
      const observed = await observeSpecInProduction(spec, runtime);
      expect(observed.vacancies).toHaveLength(8);
      expect(observed.observation).toMatchObject({
        publishableCount: 8,
        runtimeOutputCount: 0,
        snapshotAccepted: false,
      });
      expect(observed.vacancies[0]).toMatchObject({
        title: 'Platform Engineer 3',
        datePosted: '',
        postingDateSource: 'unknown',
      });
      expect(observed.vacancies.some((vacancy) => vacancy.title === 'Header')).toBe(false);
      expect(observed.titleEvidenceByUrl?.get(observed.vacancies[0].url)).toMatchObject({
        listingTitle: 'Platform Engineer 3',
        rawH1Title: 'Header',
        rawDocumentTitle: 'Header',
        finalTitle: 'Platform Engineer 3',
        titleSource: 'listing',
      });

      const sampleDate = new Date();
      const report = await gradeExtraction(spec, observed.vacancies, {
        sampleSize: 3,
        runtimeObservation: observed.observation,
        observedDetailsByUrl: observed.detailPagesByUrl || undefined,
        sampleDate,
        lookupImpl: async () => PUBLIC_IP,
        fetchImpl: runtime.fetchImpl,
        sleepImpl: async () => {},
      });
      expect(report.vacancyCount).toBe(8);
      expect(report.locationSourceRate).toBe(0.8);
      expect(report.sampleSelection).toMatchObject({
        algorithmVersion: 'utc-cyclic-strata-anomaly-v2',
        populationCount: 8,
        sampleCount: 3,
        day: sampleDate.toISOString().slice(0, 10),
      });
      expect(report.sampleSelection.selected).toHaveLength(3);
      expect(report.samples.every((sample) => sample.titleMatch > 0.8)).toBe(true);
      expect(urls).toHaveLength(10);
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('reports a fully observed all-thin source as filtered_empty without publishing it', async () => {
    const { spec, runtime } = fixtureSpec({
      populationCount: 4,
      allLocationsSwiss: true,
      detailDescription: SHORT_SOURCE_DESCRIPTION,
    });
    clearPoliteFetchStateForTests();
    try {
      const observed = await observeSpecInProduction(spec, runtime);

      expect(observed.vacancies).toHaveLength(0);
      expect(observed.vacancies).toMatchObject({
        fetchOutcome: 'filtered_empty',
        discoveredCount: 4,
        sourceBodyFloorFilteredCount: 4,
      });
      expect(observed.observation).toMatchObject({
        listingCount: 4,
        publishableCount: 0,
        runtimeOutputCount: 0,
        snapshotAccepted: true,
        promotionObservationComplete: true,
        complete: true,
        fetchOutcome: 'filtered_empty',
        sourceBodyFloorFilteredCount: 4,
        dropCounts: { source_body_floor: 4 },
        detailDrop: { candidates: 4, gone: 0, rejected: 0, dropped: 0 },
      });

      const graded = await gradeVacancy({
        url: 'https://employer.example/jobs/short',
        title: 'Platform Engineer',
        description: SHORT_SOURCE_DESCRIPTION,
      }, {
        observedDetail: {
          body: `<html><h1>Platform Engineer</h1><p>${SHORT_SOURCE_DESCRIPTION}</p></html>`,
          status: 200,
          url: 'https://employer.example/jobs/short',
          detail: {
            title: 'Platform Engineer',
            description: SHORT_SOURCE_DESCRIPTION,
            locationCandidates: [],
          },
        },
      });
      expect(graded.contentful).toBe(false);
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('filters thin rows from a fully observed mixed source before publication', async () => {
    const { spec, runtime } = fixtureSpec({
      populationCount: 2,
      allLocationsSwiss: true,
      detailDescriptions: [DESCRIPTION, SHORT_SOURCE_DESCRIPTION],
    });
    clearPoliteFetchStateForTests();
    try {
      const observed = await observeSpecInProduction(spec, runtime);

      expect(observed.vacancies).toHaveLength(1);
      expect(observed.vacancies[0].url).toBe('https://employer.example/jobs/1');
      expect(observed.vacancies).toMatchObject({
        discoveredCount: 2,
        sourceBodyFloorFilteredCount: 1,
      });
      expect(observed.observation).toMatchObject({
        listingCount: 2,
        publishableCount: 1,
        runtimeOutputCount: 1,
        snapshotAccepted: true,
        promotionObservationComplete: true,
        complete: true,
        sourceBodyFloorFilteredCount: 1,
        dropCounts: { source_body_floor: 1 },
        detailDrop: { candidates: 2, gone: 0, rejected: 0, dropped: 0 },
      });
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('classifies an all-thin remainder as filtered_empty when expected filters are present', async () => {
    const { spec, runtime } = fixtureSpec({
      populationCount: 2,
      allLocationsSwiss: true,
      foreignLocationIndex: 0,
      detailDescription: SHORT_SOURCE_DESCRIPTION,
    });
    spec.companyKey = 'medimeo';
    const productionOptions = productionRuntimeOptionsFor(spec);
    clearPoliteFetchStateForTests();
    try {
      const observed = await observeSpecInProduction(spec, { ...runtime, ...productionOptions });

      expect(observed.vacancies).toHaveLength(0);
      expect(observed.vacancies).toMatchObject({
        fetchOutcome: 'filtered_empty',
        discoveredCount: 2,
        sourceBodyFloorFilteredCount: 1,
        expectedFilterCount: 1,
      });
      expect(observed.observation).toMatchObject({
        listingCount: 2,
        publishableCount: 0,
        runtimeOutputCount: 0,
        snapshotAccepted: true,
        promotionObservationComplete: true,
        complete: true,
        fetchOutcome: 'filtered_empty',
        sourceBodyFloorFilteredCount: 1,
        expectedFilterCount: 1,
        expectedFilters: { source_geography: 1 },
        dropCounts: { source_body_floor: 1 },
        detailDrop: { candidates: 1, gone: 0, rejected: 0, dropped: 0 },
      });
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('classifies opted-in definitive detail 404s as stale listing filters only after enough valid rows prove the source', async () => {
    const { spec, urls, runtime } = fixtureSpec({ populationCount: 12, allLocationsSwiss: true });
    spec.detailNotFoundPolicy = 'expected-filter';
    spec.detailNotFoundMinimumPublished = 10;
    const originalFetch = runtime.fetchImpl;
    runtime.fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (url === urls[0] || url === urls[1]) return new Response('gone', { status: 404 });
      return originalFetch(input);
    };
    clearPoliteFetchStateForTests();
    try {
      const observed = await observeSpecInProduction(spec, runtime);
      expect(observed.vacancies).toHaveLength(10);
      expect(observed.observation).toMatchObject({
        listingCount: 12,
        publishableCount: 10,
        runtimeOutputCount: 10,
        snapshotAccepted: true,
        complete: true,
        expectedFilterCount: 2,
        expectedFilters: { detail_not_found: 2 },
        dropCounts: { detail_not_found_expected: 2 },
        detailDrop: { candidates: 10, gone: 0, rejected: 0, dropped: 0 },
      });
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('keeps the 404s as fail-closed detail drops when the proof floor is not met', async () => {
    const { spec, urls, runtime } = fixtureSpec({ populationCount: 12, allLocationsSwiss: true });
    spec.detailNotFoundPolicy = 'expected-filter';
    spec.detailNotFoundMinimumPublished = 11;
    const originalFetch = runtime.fetchImpl;
    runtime.fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (url === urls[0] || url === urls[1]) return new Response('gone', { status: 404 });
      return originalFetch(input);
    };
    clearPoliteFetchStateForTests();
    try {
      const observed = await observeSpecInProduction(spec, runtime);
      expect(observed.vacancies).toHaveLength(10);
      expect(observed.observation).toMatchObject({
        listingCount: 12,
        publishableCount: 10,
        runtimeOutputCount: 0,
        snapshotAccepted: false,
        complete: false,
        expectedFilterCount: 0,
        dropCounts: { detail_fetch_or_extraction: 2 },
        detailDrop: { candidates: 12, gone: 2, rejected: 0, dropped: 2 },
      });
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it.each([
    ['missing', undefined],
    ['one', 1],
  ])('enforces the ten-row proof floor for an expected-filter policy with a %s configured minimum', async (_label, configuredMinimum) => {
    const { spec, urls, runtime } = fixtureSpec({ populationCount: 10, allLocationsSwiss: true });
    spec.detailNotFoundPolicy = 'expected-filter';
    if (configuredMinimum === undefined) delete spec.detailNotFoundMinimumPublished;
    else spec.detailNotFoundMinimumPublished = configuredMinimum;
    const originalFetch = runtime.fetchImpl;
    runtime.fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (urls.slice(1).includes(url)) return new Response('gone', { status: 404 });
      return originalFetch(input);
    };
    clearPoliteFetchStateForTests();
    try {
      const observed = await observeSpecInProduction(spec, runtime);
      expect(observed.vacancies).toHaveLength(1);
      expect(observed.observation).toMatchObject({
        listingCount: 10,
        publishableCount: 1,
        runtimeOutputCount: 0,
        snapshotAccepted: false,
        complete: false,
        expectedFilterCount: 0,
        expectedFilters: { detail_not_found: 0 },
      });
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('counts source-backed geography before a title drop and resets a small all-drop snapshot', async () => {
    const titleDropFixture = fixtureSpec({ genericListingTitleIndex: 2 });
    clearPoliteFetchStateForTests();
    try {
      const observed = await observeSpecInProduction(titleDropFixture.spec, titleDropFixture.runtime);
      expect(observed.observation).toMatchObject({
        listingCount: 10,
        publishableCount: 7,
        sourceBackedLocationCount: 8,
        sourceBackedLocationDenominator: 10,
        sourceBackedLocationRate: 0.8,
        dropCounts: {
          source_backed_geography_missing: 2,
          generic_or_missing_title: 1,
        },
      });
    } finally {
      clearPoliteFetchStateForTests();
    }

    const tinyFixture = fixtureSpec({
      populationCount: 1,
      genericListingTitleIndex: 0,
      allLocationsSwiss: true,
    });
    clearPoliteFetchStateForTests();
    try {
      const observed = await observeSpecInProduction(tinyFixture.spec, tinyFixture.runtime);
      expect(observed.observation).toMatchObject({
        listingCount: 1,
        publishableCount: 0,
        runtimeOutputCount: 0,
        snapshotAccepted: true,
        productionSnapshotAccepted: true,
        complete: false,
        promotionObservationComplete: false,
        sourceBackedLocationCount: 1,
        dropCounts: { generic_or_missing_title: 1 },
      });
      const candidate = {
        status: 'promoted',
        crawlerKey: 'employer',
        validationHistory: [
          { at: '2026-10-17T09:00:00Z', verdict: 'good', runtimeSnapshotComplete: true },
          { at: '2026-10-18T09:00:00Z', verdict: 'good', runtimeSnapshotComplete: true },
          { at: '2026-10-19T09:00:00Z', verdict: 'weak', runtimeSnapshotComplete: observed.observation.complete },
        ],
      };
      expect(evaluatePromotion(candidate).checks.days).toBe(false);
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('does not match a partial URL overlap as a terminal twin and ignores body title tokens', async () => {
    const url = 'https://existing.example/jobs/42';
    const ownership = {
      urlsByKey: new Map([['incumbent', new Set([url])]]),
    };
    const partialUrls = [url];
    expect(matchExistingCrawlerForCompleteSnapshot(partialUrls, ownership, {}, {
      complete: false,
      listingPopulationComplete: false,
    })).toBeNull();
    const antiBotRows: any[] = [];
    Object.defineProperties(antiBotRows, {
      fetchOutcome: { value: 'anti_bot_block', enumerable: false },
      discoveredCount: { value: 2, enumerable: false },
    });
    const failedObservation = sourceAdapterRuntimeObservationFor(antiBotRows);
    expect(matchExistingCrawlerForCompleteSnapshot(partialUrls, ownership, {}, failedObservation)).toBeNull();
    expect(matchExistingCrawlerForCompleteSnapshot(partialUrls, ownership, {}, {
      complete: true,
      listingPopulationComplete: true,
    })).toMatchObject({ key: 'incumbent', shared: 1, total: 1 });

    const description = 'A welcome page with office details, services, company history and contact information only.';
    const detailBody = `<html><title>Open positions</title><h1>Careers</h1><main><p>Platform Engineer</p>${DESCRIPTION}</main></html>`;
    const graded = await gradeVacancy({
      url,
      title: 'Platform Engineer',
      description,
    }, {
      observedDetail: {
        body: detailBody,
        status: 200,
        url,
        detail: { title: 'Platform Engineer', description: DESCRIPTION, locationCandidates: [] },
      },
      titleEvidence: {
        listingTitle: 'Accountant',
        detailTitle: 'Platform Engineer',
        finalTitle: 'Platform Engineer',
        titleSource: 'detail',
      },
    });
    expect(graded.titleMatch).toBe(0);
    expect(graded.listingTitle).toBe('Accountant');
    expect(graded.detailTitle).toBe('Platform Engineer');
    expect(graded.finalTitle).toBe('Platform Engineer');
    expect(graded.authoritativeTitle).toBe('Accountant');
    expect(graded.titleEvidenceSource).toBe('listing');
    expect(graded.titleSource).toBe('detail');
    expect(graded.jobLike).toBe(false);
  });

  it('uses matching JobPosting detail evidence when the description lexicon misses a real offer', async () => {
    const url = 'https://employer.example/jobs/platform-engineer';
    const detail = {
      title: 'Platform Engineer',
      description: 'Prenota una camera e scopri le nostre offerte speciali.',
      hasStructuredVacancy: true,
      employmentType: 'FULL_TIME',
      locationCandidates: [{ location: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH' }],
    };
    const graded = await gradeVacancy({
      url,
      title: 'Platform Engineer',
      description: detail.description,
    }, {
      observedDetail: {
        body: `<html><h1>Platform Engineer</h1>${'Prenota una camera e scopri le nostre offerte speciali. '.repeat(8)}</html>`,
        status: 200,
        url,
        detail,
      },
      spec: { companyName: 'Employer', companyHost: 'employer.example' },
    });

    expect(graded).toMatchObject({
      titleMatch: 1,
      employerIdentityStatus: 'match',
      sourceBackedLocation: true,
      jobLike: true,
      jobLikeEvidence: true,
      jobLikeEvidenceMode: 'structured_job_posting',
    });
    expect(graded.jobSignals).toContain('structured_job_posting');

    const commercialPage = await gradeVacancy({
      url: 'https://hotel-international.example/it/camera-deluxe',
      title: 'Camera Deluxe',
      description: 'Prenota una camera e scopri le nostre offerte speciali.',
    }, {
      observedDetail: {
        body: `<html><h1>Camera Deluxe</h1>${'Prenota una camera e scopri le nostre offerte speciali. '.repeat(8)}</html>`,
        status: 200,
        url: 'https://hotel-international.example/it/camera-deluxe',
        detail: {
          title: 'Camera Deluxe',
          description: 'Prenota una camera e scopri le nostre offerte speciali.',
          hasStructuredVacancy: false,
          locationCandidates: [{ location: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH' }],
        },
      },
      spec: { companyName: 'Hotel International', companyHost: 'hotel-international.example' },
    });
    expect(commercialPage.jobLike).toBe(false);
    expect(commercialPage.jobLikeEvidence).toBe(false);

    const spontaneousApplication = await gradeVacancy({
      url: 'https://employer.example/jobs/spontaneous-application',
      title: 'Employer AG',
      description: 'Wir suchen Macher:innen und engagierte Mitarbeitende. '
        + 'Bewerbungsunterlagen und Lebenslauf an Human Resources. '
        + 'Eigeninitiative, Zuverlässigkeit und Teamfähigkeit sind uns wichtig. '.repeat(3),
    }, {
      observedDetail: {
        body: '<html><h1>Spontanbewerbung</h1><p>'
          + 'Wir suchen Macher:innen und engagierte Mitarbeitende. '
          + 'Bewerbungsunterlagen und Lebenslauf an Human Resources. '
          + 'Eigeninitiative, Zuverlässigkeit und Teamfähigkeit sind uns wichtig. '.repeat(3)
          + '</p></html>',
        status: 200,
        url: 'https://employer.example/jobs/spontaneous-application',
        detail: {
          title: 'Spontanbewerbung',
          company: 'Employer AG',
          description: 'Wir suchen Macher:innen und engagierte Mitarbeitende. '
            + 'Bewerbungsunterlagen und Lebenslauf an Human Resources. '
            + 'Eigeninitiative, Zuverlässigkeit und Teamfähigkeit sind uns wichtig. '.repeat(3),
          hasStructuredVacancy: true,
          employmentType: 'FULL_TIME',
          locationCandidates: [{ location: 'Zürich', addressRegion: 'ZH', addressCountry: 'CH' }],
        },
        detailTitle: 'Spontanbewerbung',
        finalTitle: 'Employer AG',
        listingTitle: 'Employer AG',
      },
      spec: { companyName: 'Employer', companyHost: 'employer.example' },
    });
    expect(spontaneousApplication.jobLike).toBe(false);
    expect(spontaneousApplication.jobLikeEvidence).toBe(false);
  });

  it('accepts the PhysioSwiss listing-title fallback when raw detail headings are Header chrome', async () => {
    const title = 'Dipl. Physiotherapeut/-in (40-100%)';
    expect(selectPublishableTitle('Header', title)).toBe(title);
    const graded = await gradeVacancy({
      url: 'https://physioswiss.ch/stelleninserate/157790/dipl-physiotherapeut-in-40-100/',
      title,
      description: DESCRIPTION,
    }, {
      observedDetail: {
        body: `<html><title>Header</title><h1>Header</h1><main>${DESCRIPTION}</main></html>`,
        status: 200,
        url: 'https://physioswiss.ch/stelleninserate/157790/dipl-physiotherapeut-in-40-100/',
        detail: { title: 'Header', description: DESCRIPTION, locationCandidates: [] },
      },
      titleEvidence: {
        listingTitle: title,
        detailTitle: 'Header',
        finalTitle: title,
        titleSource: 'listing',
      },
    });
    expect(graded).toMatchObject({
      titleMatch: 1,
      titleSource: 'listing',
      titleEvidenceSource: 'listing',
      authoritativeTitle: title,
      rawH1Title: 'Header',
      rawDocumentTitle: 'Header',
    });
  });

  it('classifies explicitly expected geography filters separately from quality drops', async () => {
    const { spec, runtime } = fixtureSpec({ firstTwoLocations: 'foreign' });
    spec.companyKey = 'medimeo';
    const productionOptions = productionRuntimeOptionsFor(spec);
    expect(productionOptions?.isExpectedDetailFilter).toBeTypeOf('function');
    clearPoliteFetchStateForTests();
    try {
      const observed = await observeSpecInProduction(spec, { ...runtime, ...productionOptions });
      expect(observed.observation).toMatchObject({
        listingCount: 10,
        publishableCount: 8,
        runtimeOutputCount: 8,
        snapshotAccepted: true,
        qualityDropDenominator: 8,
        expectedFilterCount: 2,
        expectedFilters: { source_geography: 2 },
        dropCounts: { source_backed_geography_missing: 0 },
        complete: true,
      });
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('does not excuse missing or unknown Medimeo geography as an expected foreign filter', async () => {
    const { spec, runtime } = fixtureSpec();
    spec.companyKey = 'medimeo';
    clearPoliteFetchStateForTests();
    try {
      const observed = await observeSpecInProduction(spec, {
        ...runtime,
        ...productionRuntimeOptionsFor(spec),
      });
      expect(observed.observation).toMatchObject({
        listingCount: 10,
        publishableCount: 8,
        runtimeOutputCount: 0,
        snapshotAccepted: false,
        qualityDropDenominator: 10,
        expectedFilterCount: 0,
        dropCounts: { source_backed_geography_missing: 2 },
        complete: false,
      });
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('records a production anti-bot empty outcome as incomplete validation evidence', async () => {
    const { spec, runtime } = fixtureSpec();
    spec.rescueOnEmptyListing = true;
    spec.emptyListingOutcome = 'anti_bot_block';
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (/\/jobs\/\d+$/.test(url)) return new Response('Forbidden by edge policy', { status: 403 });
      return runtime.fetchImpl(input);
    };
    const blockedRuntime = {
      ...runtime,
      fetchImpl,
      disableWafProxy: false,
      jinaRetries: 0,
      jinaFetchImpl: async () => new Response('upstream unavailable', { status: 502 }),
      jinaSleepImpl: async () => {},
    };
    clearPoliteFetchStateForTests();
    try {
      const productionRows = await runSpecInProduction(spec, blockedRuntime);
      expect(productionRows).toHaveLength(0);
      expect((productionRows as any).fetchOutcome).toBe('anti_bot_block');

      clearPoliteFetchStateForTests();
      const observed = await observeSpecInProduction(spec, blockedRuntime);
      expect(observed.observation).toMatchObject({
        listingCount: 10,
        publishableCount: 0,
        runtimeOutputCount: 0,
        snapshotAccepted: false,
        complete: false,
        dropCounts: { detail_fetch_or_extraction: 10 },
      });
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it.each(['anti_bot_block', 'selector_miss'])('fails closed on empty listing extractor outcome %s', async (fetchOutcome) => {
    const { spec, runtime } = fixtureSpec({ populationCount: 0 });
    const fetch = runtime.fetchImpl;
    runtime.fetchImpl = async (input: string | URL | Request) => (
      String(input) === spec.seedUrls[0]
        ? new Response('<html><body>Source response</body></html>')
        : fetch(input)
    );
    (runtime as any).listingExtractor = () => {
      const empty: any[] = [];
      Object.defineProperties(empty, {
        fetchOutcome: { value: fetchOutcome, enumerable: false },
        discoveredCount: { value: 0, enumerable: false },
      });
      return empty;
    };
    clearPoliteFetchStateForTests();
    try {
      let rejected: any;
      try {
        await runSpecInProduction(spec, runtime);
      } catch (error) {
        rejected = error;
      }
      expect(rejected?.specRuntimeObservation).toMatchObject({
        fetchOutcome,
        listingCount: 0,
        exactListingCount: false,
        snapshotAccepted: false,
        complete: false,
      });

      clearPoliteFetchStateForTests();
      const observed = await observeSpecInProduction(spec, runtime);
      expect(observed.observation).toMatchObject({
        fetchOutcome,
        exactListingCount: false,
        snapshotAccepted: false,
        complete: false,
      });
      expect(validationSnapshotMetadataFor(observed.observation)).toMatchObject({
        exactListingCount: false,
        listingPopulationComplete: false,
        runtimeSnapshotComplete: false,
        complete: false,
      });
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('accepts an explicitly successful authoritative empty listing', async () => {
    const { spec, runtime } = fixtureSpec({ populationCount: 0 });
    const fetch = runtime.fetchImpl;
    runtime.fetchImpl = async (input: string | URL | Request) => (
      String(input) === spec.seedUrls[0]
        ? new Response('<html><body>No vacancies right now</body></html>')
        : fetch(input)
    );
    (runtime as any).listingExtractor = () => {
      const empty: any[] = [];
      Object.defineProperties(empty, {
        fetchOutcome: { value: 'ok', enumerable: false },
        discoveredCount: { value: 0, enumerable: false },
      });
      return empty;
    };
    clearPoliteFetchStateForTests();
    try {
      const observed = await observeSpecInProduction(spec, runtime);
      expect(observed.vacancies).toHaveLength(0);
      expect(observed.observation).toMatchObject({
        fetchOutcome: 'ok',
        listingCount: 0,
        exactListingCount: true,
        snapshotAccepted: true,
        complete: true,
      });
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('keeps an empty listing without an authoritative outcome retryable', async () => {
    const { spec, runtime } = fixtureSpec({ populationCount: 0 });
    clearPoliteFetchStateForTests();
    try {
      const observed = await observeSpecInProduction(spec, runtime);
      expect(observed.observation).toMatchObject({
        listingCount: 0,
        exactListingCount: false,
        snapshotAccepted: false,
        complete: false,
        dropCounts: { unverified_empty_listing: 1 },
      });
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('aborts a non-empty detail-enriched listing with a selector-miss outcome', async () => {
    const { spec, urls, runtime } = fixtureSpec({ populationCount: 1 });
    (runtime as any).listingExtractor = () => {
      const partial: any[] = [{ title: 'Platform Engineer 1', url: urls[0] }];
      Object.defineProperties(partial, {
        fetchOutcome: { value: 'selector_miss', enumerable: false },
        discoveredCount: { value: 1, enumerable: false },
      });
      return partial;
    };
    clearPoliteFetchStateForTests();
    try {
      let rejected: any;
      try {
        await runSpecInProduction(spec, runtime);
      } catch (error) {
        rejected = error;
      }
      expect(rejected?.specRuntimeObservation).toMatchObject({
        fetchOutcome: 'selector_miss',
        listingCount: 1,
        exactListingCount: false,
        snapshotAccepted: false,
        complete: false,
        dropCounts: { fetch_outcome_selector_miss: 1 },
      });
    } finally {
      clearPoliteFetchStateForTests();
    }
  });

  it('fails closed on a non-empty listing with an explicit undefined fetch outcome', async () => {
    const { spec, urls, runtime } = fixtureSpec({ populationCount: 1, allLocationsSwiss: true });
    (runtime as any).listingExtractor = () => {
      const rows: any[] = [{ title: 'Platform Engineer 1', url: urls[0] }];
      Object.defineProperties(rows, {
        fetchOutcome: { value: undefined, enumerable: false },
        discoveredCount: { value: 1, enumerable: false },
      });
      return rows;
    };
    clearPoliteFetchStateForTests();
    try {
      let rejected: any;
      try {
        await runSpecInProduction(spec, runtime);
      } catch (error) {
        rejected = error;
      }
      expect(rejected?.specRuntimeObservation).toMatchObject({
        fetchOutcome: null,
        exactListingCount: false,
        snapshotAccepted: false,
        complete: false,
        dropCounts: { unknown_fetch_outcome: 1 },
      });
    } finally {
      clearPoliteFetchStateForTests();
    }
  });
});

describe('Prospector validation sample and schedule', () => {
  it('replays a same-day sample, rotates it on the next UTC day, and takes a small-population census', () => {
    const vacancies = Array.from({ length: 10 }, (_, index) => ({ url: `https://employer.example/jobs/${index}` }));
    const first = selectValidationSample(vacancies, {
      companyKey: 'employer', sampleSize: 3, date: '2026-10-19T01:00:00.000Z',
    });
    const replay = selectValidationSample(vacancies, {
      companyKey: 'employer', sampleSize: 3, date: '2026-10-19T23:00:00.000Z',
    });
    const nextDay = selectValidationSample(vacancies, {
      companyKey: 'employer', sampleSize: 3, date: '2026-10-20T00:00:00.000Z',
    });
    expect(first.selected.map(({ id }) => id)).toEqual(replay.selected.map(({ id }) => id));
    expect(first.selected.map(({ index }) => index)).not.toEqual(nextDay.selected.map(({ index }) => index));
    expect(selectValidationSample(vacancies.slice(0, 2), { sampleSize: 4 }).sampleCount).toBe(2);
    expect(selectValidationSample(vacancies.slice(0, 2), { sampleSize: 4 }).selected.map(({ index }) => index))
      .toEqual([0, 1]);
  });

  it('reserves predictable slots for candidates due for their second distinct-day pass', () => {
    const candidates: Record<string, any> = {
      'due.example': {
        status: 'promoted',
        validationHistory: [{ at: '2026-10-18T09:00:00Z', verdict: 'good', runtimeSnapshotComplete: true }],
      },
    };
    const specs = [
      { companyKey: 'due.example' },
      ...Array.from({ length: 12 }, (_, index) => ({ companyKey: `new-${String(index).padStart(2, '0')}.example` })),
    ];
    const order = prioritizeValidationSpecs(specs, (spec) => candidates[spec.companyKey], {
      limit: 8,
      date: '2026-10-19T12:00:00Z',
    });
    expect(order[0].companyKey).toBe('due.example');
    expect(order).toHaveLength(8);
    expect(order.slice(1).every((spec) => spec.companyKey.startsWith('new-'))).toBe(true);
  });

  it('does not let a continuous stream of new specs starve an older validation retry', () => {
    const candidates: Record<string, any> = {
      'older-retry.example': {
        firstSeenAt: '2026-09-20T09:00:00.000Z',
        validationHistory: [{ at: '2026-10-01T09:00:00.000Z', verdict: 'weak', runtimeSnapshotComplete: true }],
      },
    };
    const newSpecs = Array.from({ length: 12 }, (_, index) => {
      const companyKey = `new-${String(index).padStart(2, '0')}.example`;
      candidates[companyKey] = { firstSeenAt: '2026-10-18T09:00:00.000Z' };
      return { companyKey };
    });
    const specs = [...newSpecs, { companyKey: 'older-retry.example' }];

    const order = prioritizeValidationSpecs(specs, (spec) => candidates[spec.companyKey], {
      limit: 5,
      date: '2026-10-20T12:00:00Z',
    });

    expect(order.map((spec) => spec.companyKey)).toContain('older-retry.example');
    expect(order[0].companyKey).toBe('older-retry.example');
  });

  it('does not treat a prior runtime-incomplete candidate as already stable', () => {
    const specs = [
      { companyKey: 'retry.example' },
      { companyKey: 'stable.example' },
    ];
    const candidates: Record<string, any> = {
      'retry.example': {
        validationHistory: [
          { at: '2026-10-17T09:00:00Z', verdict: 'good', runtimeSnapshotComplete: true },
          { at: '2026-10-18T09:00:00Z', verdict: 'good', runtimeSnapshotComplete: true },
          { at: '2026-10-19T09:00:00Z', verdict: 'weak', runtimeSnapshotComplete: false },
        ],
      },
      'stable.example': {
        validationHistory: [
          { at: '2026-10-17T09:00:00Z', verdict: 'good', runtimeSnapshotComplete: true },
          { at: '2026-10-18T09:00:00Z', verdict: 'good', runtimeSnapshotComplete: true },
        ],
      },
    };
    const order = prioritizeValidationSpecs(specs, (spec) => candidates[spec.companyKey], {
      limit: 1,
      date: '2026-10-19T12:00:00Z',
    });
    expect(order[0].companyKey).toBe('retry.example');
  });

  it('retries an incomplete Medimeo snapshot and clears previous good-day readiness', () => {
    expect(candidateStatusAfterValidation({ verdict: 'bad', runtimeSnapshotComplete: false }))
      .toBe('validated');
    const candidate = {
      status: 'promoted',
      crawlerKey: 'medimeo',
      validationHistory: [
        { at: '2026-10-17T09:00:00Z', verdict: 'good', score: 0.98, vacancyCount: 6, sampled: 4, reachableRate: 1, titleMatchRate: 1, contentfulRate: 1, locationSourceRate: 1, distinctRate: 1, detailDistinctRate: 1, jobLikeRate: 1, logoFound: true },
        { at: '2026-10-18T09:00:00Z', verdict: 'good', score: 0.98, vacancyCount: 6, sampled: 4, reachableRate: 1, titleMatchRate: 1, contentfulRate: 1, locationSourceRate: 1, distinctRate: 1, detailDistinctRate: 1, jobLikeRate: 1, logoFound: true },
        { at: '2026-10-19T09:00:00Z', verdict: 'weak', runtimeSnapshotComplete: false },
      ],
    };
    const gate = evaluatePromotion(candidate);
    expect(gate.checks.runs).toBe(false);
    expect(gate.checks.days).toBe(false);

    const store = { candidates: { 'medimeo@aarau': { ...candidate, key: 'medimeo@aarau' } } } as any;
    const next = candidateStatusAfterValidation({ verdict: 'weak', runtimeSnapshotComplete: false });
    expect(next).toBe('validated');
    expect(requeuePromotedCandidate(store, 'medimeo@aarau', {
      reason: 'runtime snapshot incompleto',
      validationHistory: candidate.validationHistory,
    }, null)?.status).toBe('validated');
  });
});

describe('Prospector promoted candidates with an outdated proof', () => {
  const CURRENT = CURRENT_QUALITY_CONTRACT_VERSION;
  const DAY_ONE = '2026-10-19T03:00:00Z';
  const DAY_TWO = '2026-10-20T03:00:00Z';
  const good = (at: string, qualityContractVersion = CURRENT) => ({
    at, qualityContractVersion, verdict: 'good', runtimeSnapshotComplete: true, score: 1,
    sampled: 3, reachableRate: 1, titleMatchRate: 1, contentfulRate: 1, locationSourceRate: 1,
    distinctRate: 1, jobLikeEvidenceRate: 1, employerIdentityRate: 1, employerIdentityMismatchCount: 0,
    logoFound: true, vacancyCount: 1,
  });
  const promoted = (key: string, history: Record<string, unknown>[]) => ({
    key, crawlerKey: key, status: 'promoted', canton: 'TI', vacancyCount: 1,
    qualityContractVersion: CURRENT, validationHistory: history,
  });
  const setup = (rows: Record<string, any>[]) => {
    const byKey = new Map(rows.map((row) => [row.crawlerKey, row]));
    return {
      specs: rows.map((row) => ({ companyKey: row.crawlerKey, qualityContractVersion: CURRENT })),
      candidateFor: (spec: any) => byKey.get(spec.companyKey),
    };
  };
  const fresh = Array.from({ length: 30 }, (_, index) => ({
    key: `fresh-${index}`, crawlerKey: `fresh-${index}`, status: 'synthesized', canton: 'TI',
    vacancyCount: 50, firstSeenAt: '2026-10-18T03:00:00Z',
  }));

  it('gives a low-value promoted candidate graded under an older contract a slot', () => {
    const { specs, candidateFor } = setup([...fresh, promoted('old-proof', [good('2026-09-20T03:00:00Z', CURRENT - 1)])]);
    const order = prioritizeValidationSpecs(specs, candidateFor, { limit: 8, date: DAY_ONE });
    expect(order).toHaveLength(8);
    expect(order[0].companyKey).toBe('old-proof');
    // Unused reserved slots stay with the other pools.
    expect(order.slice(1).every((spec) => spec.companyKey.startsWith('fresh-'))).toBe(true);
  });

  it('caps the reserve, serves the oldest proof first and leaves the rest to the queue', () => {
    const old = Array.from({ length: 6 }, (_, index) => promoted(`old-${index}`, [
      good(`2026-09-2${9 - index}T03:00:00Z`, CURRENT - 1),
    ]));
    const { specs, candidateFor } = setup([...fresh, ...old]);
    const order = prioritizeValidationSpecs(specs, candidateFor, { limit: 8, date: DAY_ONE });
    const cap = Math.ceil(8 * PROMOTED_REPROOF_SHARE);
    expect(order.filter((spec) => spec.companyKey.startsWith('old-')).map((spec) => spec.companyKey))
      .toEqual(['old-5', 'old-4'].slice(0, cap));
    expect(order.filter((spec) => spec.companyKey.startsWith('fresh-'))).toHaveLength(8 - cap);
    expect(new Set(order).size).toBe(order.length);
  });

  it('reserves nothing for a promoted candidate that only waits for stability', () => {
    const { specs, candidateFor } = setup([...fresh, promoted('today', [good(DAY_ONE)])]);
    const order = prioritizeValidationSpecs(specs, candidateFor, { limit: 8, date: '2026-10-19T22:00:00Z' });
    expect(order.map((spec) => spec.companyKey)).not.toContain('today');
  });

  it('keeps the slot on the second day, ahead of candidates PROMOTE cannot take', () => {
    const renewed = promoted('renewed', [good('2026-09-20T03:00:00Z', CURRENT - 1), good(DAY_ONE)]);
    const notPromotable = Array.from({ length: 10 }, (_, index) => ({
      ...promoted(`blocked-${index}`, [good(DAY_ONE)]), status: 'validated', vacancyCount: 50,
    }));
    const { specs, candidateFor } = setup([...fresh, ...notPromotable, renewed]);
    const order = prioritizeValidationSpecs(specs, candidateFor, { limit: 8, date: DAY_TWO });
    expect(order[0].companyKey).toBe('renewed');
    renewed.validationHistory.push(good(DAY_TWO));
    expect(evaluatePromotion(renewed).passed).toBe(true);
  });

  const twinStore = () => {
    const history = [good('2026-09-20T03:00:00Z')];
    const twin = { ...promoted('datore@lugano', history), crawlerKey: 'datore-ch' };
    const owner = { ...promoted('datore@locarno', []), crawlerKey: 'datore-ch', status: 'validated' };
    // The owner comes last, as VALIDATE's fallback on the crawler key wants it.
    const store = {
      candidates: { [twin.key]: twin, [owner.key]: owner },
      candidateAliases: { 'datore@vecchia-sede': owner.key },
    } as any;
    return { store, twin, owner, history };
  };

  it('moves nobody when the spec does not declare its candidate', () => {
    const { store, twin, owner } = twinStore();
    const spec = { companyKey: 'datore-ch', seedUrls: ['https://www.datore.example/offerte'] };
    // The real lookup guesses the last holder of the key: not a proof of ownership.
    expect(specCandidateLookup(store)(spec)).toBe(owner);
    expect(findSpeclessPromotedTwins(store, [spec])).toEqual([]);
    expect(findSpeclessPromotedTwins(store, [{ ...spec, candidateKey: 'datore@sparito' }])).toEqual([]);
    expect(twin).toMatchObject({ status: 'promoted', crawlerKey: 'datore-ch' });
    // It stays promoted and PROMOTE keeps naming it.
    twin.validationHistory[0].qualityContractVersion = CURRENT - 1;
    const { blocked } = selectForPromotion([twin]);
    expect(stalePromotedBlocks(blocked, { now: Date.parse(DAY_ONE) }).map(({ key }) => key)).toEqual([twin.key]);
  });

  it('moves a twin whose spec declares another candidate, on hold behind it and with its history', () => {
    const { store, twin, owner, history } = twinStore();
    const spec = {
      companyKey: 'datore-ch', candidateKey: 'datore@vecchia-sede', seedUrls: ['https://www.datore.example/offerte'],
    };
    expect(specCandidateLookup(store)(spec)).toBe(owner);
    const twins = findSpeclessPromotedTwins(store, [spec]);
    expect(twins).toEqual([{ candidate: twin, crawlerKey: 'datore-ch', ownerKey: owner.key }]);
    const moved = requeueSpeclessTwinCandidate(store, twin.key, twins[0], null) as any;
    expect(moved).toMatchObject({ status: 'traced', duplicateOfCrawlerKey: 'datore-ch', validationHistory: history });
    expect(moved.validationHistory).toHaveLength(1);
    expect(moved.crawlerKey).toBeUndefined();
    expect(moved.reason).toContain(owner.key);
    expect(findSpeclessPromotedTwins(store, [spec])).toEqual([]);
    expect(requeueSpeclessTwinCandidate(store, owner.key, { crawlerKey: 'datore-ch', ownerKey: 'x' }, null)).toBeNull();

    // SYNTHESIZE holds it exactly as long as the crawler claims the listing.
    const claims = createSourceClaims();
    expect(claims.holds(moved.duplicateOfCrawlerKey)).toBe(false);
    claims.claim(spec, 'datore-ch');
    expect(claims.holds(moved.duplicateOfCrawlerKey)).toBe(true);
  });

  it('does not count the history kept from an earlier spec as the first good day', () => {
    const rekeyed = { ...promoted('risintetizzato', [good(DAY_ONE)]), status: 'synthesized', rekeyedAt: '2026-10-19T12:00:00Z' };
    const waiting = { ...promoted('in-attesa', [good(DAY_ONE)]), status: 'validated' };
    const { specs, candidateFor } = setup([...fresh, rekeyed, waiting]);
    const order = prioritizeValidationSpecs(specs, candidateFor, { limit: 8, date: DAY_TWO }).map((spec) => spec.companyKey);
    expect(order).toContain('in-attesa');
    expect(order).not.toContain('risintetizzato');
  });

  it('leaves out of the warning a candidate that only yields to a twin of the same run', () => {
    const proof = [good('2026-10-01T03:00:00Z'), good('2026-10-02T03:00:00Z')];
    const { promotable, blocked } = selectForPromotion(
      [promoted('gemello-a', proof), promoted('gemello-b', proof)],
      { sourceKeyFor: () => 'datore.example/offerte' },
    );
    expect(promotable).toHaveLength(1);
    expect(blocked.map(({ checks }) => checks)).toEqual([{ sourceFree: false }]);
    expect(stalePromotedBlocks(blocked, { now: Date.parse(DAY_ONE) })).toEqual([]);
  });

  it('reports blocked promoted candidates VALIDATE has not measured for three days', () => {
    const { blocked } = selectForPromotion([
      promoted('stale', [good('2026-09-20T03:00:00Z', CURRENT - 1)]),
      promoted('never', []),
      promoted('recent', [good('2026-10-18T03:00:00Z', CURRENT - 1)]),
      promoted('stability-only', [good('2026-10-01T03:00:00Z')]),
    ]);
    expect(stalePromotedBlocks(blocked, { now: Date.parse(DAY_ONE) })).toEqual([
      { key: 'never', lastValidationAt: null },
      { key: 'stale', lastValidationAt: '2026-09-20T03:00:00Z' },
    ]);
  });
});

describe('Prospector promotion reconciliation', () => {
  const storeWith = (status = 'promoting') => ({
    candidates: {
      'employer.example': {
        key: 'employer.example', status, promotionPr: '42', promotionBranch: 'prospector/promote-42',
      },
    },
  });

  it('requeues only the exact closed, unmerged promotion PR and retains its audit record', async () => {
    const store = storeWith();
    const result = await reconcileOpenPromotions(store, async () => ({
      number: 42, state: 'CLOSED', mergedAt: null, closedAt: '2026-10-18T18:00:00Z', url: 'https://github.com/acme/site/pull/42',
    }), null);
    expect(result).toEqual({ landed: 0, reopened: 1 });
    expect(store.candidates['employer.example']).toMatchObject({
      status: 'promoted',
      reason: 'PR 42 chiusa senza merge, ricandidato',
      promotionHistory: [{ number: '42', state: 'CLOSED', mergedAt: null }],
    });
    expect(store.candidates['employer.example'].promotionPr).toBeUndefined();
    expect(store.candidates['employer.example'].promotionBranch).toBeUndefined();
  });

  it.each([
    ['open', async () => ({ number: 42, state: 'OPEN', mergedAt: null })],
    ['mismatched PR', async () => ({ number: 41, state: 'CLOSED', mergedAt: null })],
    ['closed but merged', async () => ({ number: 42, state: 'CLOSED', mergedAt: '2026-10-18T18:00:00Z' })],
    ['lookup failure', async () => { throw new Error('unavailable'); }],
  ])('leaves the in-flight record unchanged for %s', async (_label, lookup) => {
    const store = storeWith();
    const before = structuredClone(store.candidates['employer.example']);
    await reconcileOpenPromotions(store, lookup as any, null);
    expect(store.candidates['employer.example']).toEqual(before);
  });

  it('marks an exact merged PR as awaiting its first published crawl', async () => {
    const store = storeWith();
    const result = await reconcileOpenPromotions(store, async () => ({
      number: 42, state: 'MERGED', mergedAt: '2026-10-18T18:00:00Z',
    }), null);
    expect(result).toEqual({ landed: 1, reopened: 0 });
    expect(store.candidates['employer.example'].status).toBe('awaiting_first_crawl');
  });

  it('records the closed-PR transition in normal mode and omits the ledger in dry-run mode', async () => {
    const normalDirectory = mkdtempSync(path.join(tmpdir(), 'prospector-ledger-normal-'));
    const dryRunDirectory = mkdtempSync(path.join(tmpdir(), 'prospector-ledger-dry-run-'));
    const normalLedger = path.join(normalDirectory, 'ledger.jsonl');
    const dryRunLedger = path.join(dryRunDirectory, 'ledger.jsonl');
    try {
      const normalStore = storeWith();
      await reconcileOpenPromotions(normalStore, async () => ({
        number: 42, state: 'CLOSED', mergedAt: null, closedAt: '2026-10-18T18:00:00Z',
      }), normalLedger);
      expect(readFileSync(normalLedger, 'utf8')).toContain('"from":"promoting","to":"promoted"');

      const dryRunStore = storeWith();
      await reconcileOpenPromotions(dryRunStore, async () => ({
        number: 42, state: 'CLOSED', mergedAt: null, closedAt: '2026-10-18T18:00:00Z',
      }), null);
      expect(dryRunStore.candidates['employer.example'].status).toBe('promoted');
      expect(existsSync(dryRunLedger)).toBe(false);
    } finally {
      rmSync(normalDirectory, { recursive: true, force: true });
      rmSync(dryRunDirectory, { recursive: true, force: true });
    }
  });
});
