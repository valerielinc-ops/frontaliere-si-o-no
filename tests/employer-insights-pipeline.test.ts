import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  aggregateApplicationEvidence,
  aggregateEmployerEvents,
  assertCompleteEventCoverage,
  buildIdentityCatalog,
  buildDryRunPayload,
  buildGa4EventQueryBody,
  buildInsightsDocuments,
  collapseTechnicalDuplicates,
  findFirstCompleteGa4IdentityAt,
  loadApplicationRecords,
  queryGa4EmissionEvidence,
  queryGa4EventRows,
  queryEventRows,
  resolveEventIdentity,
} from '../scripts/build-employer-insights.mjs';
import { validateEmployerInsightsPayload } from '../scripts/ci/validate-employer-insights-payload.mjs';
import {
  appendApplyClickEmissionId,
  decideApplyClickDedup,
} from '../services/publisherAnalyticsService';

const windowToDate = new Date();
windowToDate.setMilliseconds(0);
const windowFromDate = new Date(windowToDate);
windowFromDate.setUTCDate(windowFromDate.getUTCDate() - 31);
const WINDOW = {
  from: windowFromDate.toISOString(),
  to: windowToDate.toISOString(),
  kind: 'test',
  timezone: 'UTC',
};
const IN_WINDOW_TIMESTAMP = new Date(windowFromDate.getTime() + 60 * 60 * 1000).toISOString();
const OUTSIDE_WINDOW_TIMESTAMP = new Date(windowFromDate.getTime() - 1).toISOString();
const EMPLOYER_INSIGHTS_SOURCE = readFileSync(new URL('../scripts/build-employer-insights.mjs', import.meta.url), 'utf8');
const EMPLOYER_TRAFFIC_REPORT_SOURCE = readFileSync(new URL('../scripts/employer-traffic-report.mjs', import.meta.url), 'utf8');
const PUBLISHER_ANALYTICS_SOURCE = readFileSync(new URL('../services/publisherAnalyticsService.ts', import.meta.url), 'utf8');
const ANALYTICS_SOURCE = readFileSync(new URL('../services/analytics.ts', import.meta.url), 'utf8');
const JOB_BOARD_SOURCE = readFileSync(new URL('../components/community/JobBoard.tsx', import.meta.url), 'utf8');
const PUBLISHER_APPLY_FORM_SOURCE = readFileSync(new URL('../components/community/PublisherApplyForm.tsx', import.meta.url), 'utf8');

function job(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    companyKey: 'acme',
    company: 'Acme SA',
    title: 'Role',
    slug: 'role-it',
    slugByLocale: { it: 'role-it', en: 'role-en', de: 'rolle-de', fr: 'poste-fr' },
    previousSlugs: ['role-old'],
    previousSlugsByLocale: { en: ['old-role-en'] },
    canton: 'TI',
    ...overrides,
  };
}

function event(overrides: Record<string, unknown> = {}) {
  return {
    event: 'job_apply',
    timestamp: IN_WINDOW_TIMESTAMP,
    jobSlug: 'role-it',
    observed: 1,
    persons: 1,
    sessions: 1,
    ...overrides,
  };
}

function build(rows: Array<Record<string, unknown>>, jobs = [job()], applicationEvidence = undefined) {
  const catalog = buildIdentityCatalog(jobs);
  return buildInsightsDocuments({
    eventRows: rows,
    catalog,
    window: WINDOW,
    applicationEvidence,
    generatedAt: WINDOW.to,
  });
}

function gatePayload(overrides: Record<string, unknown> = {}) {
  const payload = {
    schemaVersion: 2,
    generatedAt: WINDOW.to,
    source: 'posthog',
    window: WINDOW,
    coverage: {
      source: 'posthog',
      sourceObserved: 100,
      returned: 100,
      totalRows: 1,
      returnedRows: 1,
      pages: 1,
      queryHash: 'query-hash',
      snapshotId: 'snapshot-id',
      truncated: false,
    },
    documents: Array.from({ length: 9 }, (_, index) => ({
      companyKey: `company-${index}`,
      source: 'posthog',
      window: { ...WINDOW, inclusive: '[from,to)' },
      coverage: { source: 'posthog', observed: 1 },
      limits: {
        events: { returned: 100, truncated: false },
        adsSerialized: { limit: null, truncated: false },
      },
      provenance: {
        source: 'posthog',
        truncated: false,
        snapshotId: 'snapshot-id',
      },
    })),
    ...overrides,
  };
  return payload;
}

describe('employer insights event coverage', () => {
  it('rejects a truncated dry-run payload before write', () => {
    const result = validateEmployerInsightsPayload(
      gatePayload({ coverage: { ...gatePayload().coverage, truncated: true } }),
      { currentDocumentCount: 10, expectedSource: 'posthog' },
    );

    expect(result.ok).toBe(false);
    expect(result.errors).toContain('coverage.truncated must be false');
  });

  it('rejects coverage below the 90% floor before write', () => {
    const result = validateEmployerInsightsPayload(
      gatePayload({ coverage: { ...gatePayload().coverage, returned: 89 } }),
      { currentDocumentCount: 10, expectedSource: 'posthog' },
    );

    expect(result.ok).toBe(false);
    expect(result.errors).toContain('coverage returned/sourceObserved is below 90%');
  });

  it('rejects a payload without a declared source before write', () => {
    const payload = gatePayload();
    delete (payload as { source?: string }).source;
    delete (payload.coverage as { source?: string }).source;

    const result = validateEmployerInsightsPayload(payload, {
      currentDocumentCount: 10,
      expectedSource: 'posthog',
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toContain('payload.source must declare the expected source');
  });

  it('accepts a complete payload at the 90% coverage floor', () => {
    const result = validateEmployerInsightsPayload(gatePayload(), {
      currentDocumentCount: 10,
      expectedSource: 'posthog',
    });

    expect(result).toMatchObject({ ok: true, coverage: { returned: 100, sourceObserved: 100 } });
  });

  it('keeps the document-coverage floor at the exact 622/623 boundary for 692 companies', () => {
    const documents = (count: number) => Array.from({ length: count }, (_, index) => ({
      companyKey: `company-${index}`,
      source: 'posthog',
      window: { ...WINDOW, inclusive: '[from,to)' },
      coverage: { source: 'posthog', observed: 1 },
      limits: {
        events: { returned: 100, truncated: false },
        adsSerialized: { limit: null, truncated: false },
      },
      provenance: { source: 'posthog', truncated: false, snapshotId: 'snapshot-id' },
    }));
    const rejected = validateEmployerInsightsPayload(gatePayload({ documents: documents(622) }), {
      currentDocumentCount: 692,
      expectedSource: 'posthog',
    });
    const accepted = validateEmployerInsightsPayload(gatePayload({ documents: documents(623) }), {
      currentDocumentCount: 692,
      expectedSource: 'posthog',
    });

    expect(rejected.ok).toBe(false);
    expect(rejected.errors).toContain('document coverage is below 90%: 622/692');
    expect(accepted).toMatchObject({ ok: true, coverage: { documents: 623, currentDocuments: 692 } });
  });

  it('treats document windows with reordered keys as equivalent', () => {
    const payload = gatePayload();
    const document = payload.documents[0];
    document.window = Object.fromEntries(Object.entries(document.window).reverse()) as typeof document.window;

    const result = validateEmployerInsightsPayload(payload, {
      currentDocumentCount: 10,
      expectedSource: 'posthog',
    });

    expect(result.ok).toBe(true);
  });

  it('fails closed when a document window is missing', () => {
    const payload = gatePayload();
    delete (payload.documents[0] as { window?: unknown }).window;

    const result = validateEmployerInsightsPayload(payload, {
      currentDocumentCount: 10,
      expectedSource: 'posthog',
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toContain('document window does not match payload window: company-0');
  });

  it('serializes a complete machine-readable dry-run envelope', () => {
    const [doc] = build([event({ eventKey: 'dry-run-event' })]);
    const payload = buildDryRunPayload({
      documents: [doc],
      generatedAt: WINDOW.to,
      source: 'posthog',
      window: WINDOW,
      queryCoverage: {
        pageSize: 10_000,
        sourceObserved: 1,
        totalRows: 1,
        returnedRows: 1,
        returned: 1,
        pages: 1,
        truncated: false,
        queryHash: 'query-hash',
        snapshotId: 'snapshot-id',
      },
    });

    expect(payload).toMatchObject({
      source: 'posthog',
      window: WINDOW,
      coverage: {
        source: 'posthog',
        sourceObserved: 1,
        totalRows: 1,
        returnedRows: 1,
        returned: 1,
        truncated: false,
      },
    });
    expect(payload.documents).toEqual([doc]);
  });

  it('normalizes query coverage aliases before validating the dry-run envelope', () => {
    const [doc] = build([event({ eventKey: 'normalized-dry-run-event' })]);
    const payload = buildDryRunPayload({
      documents: [doc],
      generatedAt: WINDOW.to,
      source: 'posthog',
      window: WINDOW,
      queryCoverage: {
        pageSize: 10_000,
        sourceObserved: 1,
        totalBeforeCut: 1,
        groupRowsBeforeCut: 1,
        rowsReturned: 1,
        returned: 1,
        pages: 1,
        truncated: false,
        queryHash: 'query-hash',
        snapshotId: 'snapshot-id',
      },
    });

    expect(payload.coverage).toMatchObject({
      sourceObserved: 1,
      totalRows: 1,
      returnedRows: 1,
      returned: 1,
      pages: 1,
      queryHash: 'query-hash',
      snapshotId: 'snapshot-id',
    });
    expect(validateEmployerInsightsPayload(payload, {
      currentDocumentCount: 1,
      expectedSource: 'posthog',
    })).toMatchObject({ ok: true });
  });

  it('serializes a zero-observed company instead of dropping the source state', () => {
    const docs = build([], [
      job(),
      job({ id: 'job-beta', companyKey: 'beta', company: 'Beta SA', slug: 'beta-role' }),
    ]);

    expect(docs).toHaveLength(2);
    expect(docs.every((doc) => doc.coverage.companyStatus === 'zero_observed')).toBe(true);
    expect(docs[0]).toMatchObject({
      companyKey: 'acme',
      coverage: { status: 'zero_observed', companyStatus: 'zero_observed', observed: 0, residualTotal: 0 },
      totals: { views: 0, applyClicks: 0, adsCount: 0 },
    });
    expect(docs[0].ads).toEqual([]);
  });

  it('materializes catalog companies with unknown/partial state while preserving unattributed residuals', () => {
    const jobs = [
      job({ id: 'job-alpha', companyKey: 'alpha', company: 'Alpha SA', slug: 'alpha-role' }),
      job({ id: 'job-beta', companyKey: 'beta', company: 'Beta SA', slug: 'beta-role' }),
    ];
    const docs = build([
      event({
        event: '$pageview',
        jobSlug: 'alpha-role',
        employerKey: 'alpha',
        path: '/find-jobs-ticino/alpha-role/',
        observed: 4,
        views: 4,
        persons: 3,
        sessions: 2,
      }),
      event({ jobSlug: 'unmapped-role', employerKey: '', itemId: '', jobId: '', providerId: '', path: '', observed: 7 }),
    ], jobs);
    const alpha = docs.find((doc) => doc.companyKey === 'alpha');
    const beta = docs.find((doc) => doc.companyKey === 'beta');

    expect(docs.map((doc) => doc.companyKey).sort()).toEqual(['alpha', 'beta']);
    expect(alpha?.coverage).toMatchObject({
      observed: 11,
      attributed: 4,
      residualTotal: 7,
      residuals: { unknown_job_alias: 7 },
      invariant: true,
      companyStatus: 'coverage_partial',
    });
    expect(alpha?.totals.views).toBe(4);
    expect(beta?.coverage).toMatchObject({
      observed: 11,
      attributed: 4,
      residualTotal: 7,
      residuals: { unknown_job_alias: 7 },
      invariant: true,
      companyStatus: 'unknown',
    });
    expect(beta?.totals).toMatchObject({ views: 0, profileViews: 0, applyClicks: 0, adsCount: 0 });
    expect(beta?.ads).toEqual([]);
  });

  it('keeps a keyed event with value zero as an observed event identity', () => {
    const [doc] = build([event({ eventKey: 'zero-event', observed: 0, clicks: 0 })]);

    expect(doc.coverage.observed).toBe(0);
    expect(doc.ads).toHaveLength(1);
    expect(doc.ads[0]).toMatchObject({ eventsObserved: 0, applyClicks: 0 });
  });

  it('reconciles grouped provider metrics with the retained emission count', () => {
    const [doc] = build([
      event({ event: 'page_view', emissionId: 'view-group', observed: 7, views: 7, persons: 3 }),
      event({ emissionId: 'apply-group', observed: 4, clicks: 4, persons: 2 }),
      event({ emissionId: '', observed: 3, clicks: 3, persons: 2 }),
    ]);

    expect(doc.totals).toMatchObject({ views: 1, visitors: 1, applyClicks: 4, applyClickUsers: 3 });
    expect(doc.ads[0]).toMatchObject({ views: 1, applyClicks: 4, eventsObserved: 5 });
    expect(doc.coverage).toMatchObject({ rawObserved: 14, observed: 5, attributed: 5, technicalDuplicatesRemoved: 9 });
  });

  it('creates an ad from an apply event even when no pageview exists', () => {
    const [doc] = build([event({ jobSlug: 'role-en' })]);

    expect(doc.totals.adsCount).toBe(1);
    expect(doc.ads).toHaveLength(1);
    expect(doc.ads[0]).toMatchObject({ views: 0, applyClicks: 1, applyClickUsers: 1, eventsObserved: 1 });
    expect(doc.totals.applyClickUsers).toBe(1);
  });

  it('excludes an event outside the explicit documentable window', () => {
    const [doc] = build([
      event({ timestamp: OUTSIDE_WINDOW_TIMESTAMP }),
      event({ timestamp: WINDOW.from }),
    ]);

    expect(doc.totals.applyClicks).toBe(1);
    expect(doc.coverage.observed).toBe(1);
    expect(doc.window).toMatchObject({ from: WINDOW.from, to: WINDOW.to });
  });

  it('fails closed for missing or malformed event timestamps', () => {
    const result = aggregateEmployerEvents([
      event({ timestamp: null }),
      event({ timestamp: 'not-a-timestamp' }),
      event({ timestamp: { toDate: () => { throw new Error('malformed timestamp'); } } }),
    ], { window: WINDOW, catalog: buildIdentityCatalog([job()]) });

    expect(result.coverage).toMatchObject({
      observed: 3,
      attributed: 0,
      residualTotal: 3,
      residuals: { invalid_timestamp: 3 },
      invariant: true,
    });
    expect(result.states.size).toBe(0);
  });

  it('keeps applications without a valid timestamp in the residual ledger', () => {
    const result = aggregateApplicationEvidence([
      { id: 'application-missing-date', jobSlug: 'role-it' },
      { id: 'application-bad-date', jobSlug: 'role-it', createdAt: 'not-a-timestamp' },
    ], { window: WINDOW, catalog: buildIdentityCatalog([job()]) });

    expect(result).toMatchObject({
      observed: 2,
      attributed: 0,
      residualTotal: 2,
      residuals: { invalid_timestamp: 2 },
      invariant: true,
    });
  });

  it('serializes more than 100 ads and declares that no ad cap applies', () => {
    const jobs = Array.from({ length: 101 }, (_, index) => job({
      id: `job-${index}`,
      slug: `role-${index}`,
      slugByLocale: { it: `role-${index}` },
    }));
    const [doc] = build(jobs.map((j) => event({ jobSlug: j.slug })), jobs);

    expect(doc.ads).toHaveLength(101);
    expect(doc.totals.adsCount).toBe(101);
    expect(doc.limits.adsSerialized).toMatchObject({ limit: null, total: 101, truncated: false });
  });

  it('resolves current, historical and localized aliases to one ad identity', () => {
    const [doc] = build([
      event({ event: '$pageview', path: '/en/find-jobs-ticino/role-en/', jobSlug: '' }),
      event({ event: '$pageview', path: '/offerte-di-lavoro-ticino/old-role-en/', jobSlug: '' }),
      event({ jobSlug: 'rolle-de' }),
      event({ jobSlug: 'old-role-en' }),
    ]);

    expect(doc.ads).toHaveLength(1);
    expect(doc.ads[0]).toMatchObject({ jobId: 'job-1', views: 2, applyClicks: 2 });
    expect(doc.coverage.attributed).toBe(4);
  });

  it('resolves the historical prefixed company hub as an explicit alias', () => {
    const [doc] = build([event({ event: '$pageview', jobSlug: '', path: '/cerca-lavoro-ticino/azienda-acme/' })]);

    expect(doc).toMatchObject({
      companyKey: 'acme',
      totals: { views: 0, profileViews: 1, profileVisitors: 1, adsCount: 0 },
    });
    expect(doc.coverage.attributed).toBe(1);
  });

  it('keeps the visits of an ad republished by the same company, and still rejects a slug shared by two companies', () => {
    const active = job({ id: 'edition-2' });
    const expired = job({ id: 'edition-1' });
    const rows = [
      event({ event: '$pageview', jobSlug: 'role-it', employerKey: 'acme' }),
      event({ event: '$pageview', jobSlug: '', employerKey: '', path: '/cerca-lavoro-ticino/role-it/' }),
    ];
    const [doc] = build(rows, [active, expired]);
    expect(doc.ads.map((ad: { jobId: string; views: number }) => [ad.jobId, ad.views])).toEqual([['edition-2', 2]]);
    expect(doc.totals).toMatchObject({ views: 2, profileViews: 0 });

    const docs = build([rows[1]], [active, job({ id: 'other', companyKey: 'beta', company: 'Beta SA' })]);
    expect(docs.map((entry: { totals: { views: number } }) => entry.totals.views)).toEqual([0, 0]);
    expect(docs[0].coverage.residuals).toEqual({ ambiguous_job_alias: 1 });
  });

  it('counts views of an ad outside the catalog as ad views, not profile visits', () => {
    const [doc] = build([
      event({ event: '$pageview', jobSlug: 'removed-role', employerKey: 'acme', path: '/cerca-lavoro-ticino/removed-role/' }),
      event({ event: '$pageview', jobSlug: 'removed-role', employerKey: 'acme', path: '' }),
      event({ event: '$pageview', jobSlug: '', employerKey: 'acme', path: '/cerca-lavoro-ticino/azienda-acme/' }),
    ]);

    expect(doc).toMatchObject({
      companyKey: 'acme',
      totals: { views: 2, visitors: 2, profileViews: 1, profileVisitors: 1, adsCount: 0 },
    });
    expect(doc.trend.reduce((sum: number, point: { views?: number }) => sum + (point.views || 0), 0)).toBe(2);
    expect(doc.profileTrend.reduce((sum: number, point: { views?: number }) => sum + (point.views || 0), 0)).toBe(1);
    expect(doc.coverage.attributed).toBe(3);
  });

  it('counts a select_content/job_apply pair once when they share an emission id', () => {
    const identifying = event({
      event: 'job_apply',
      eventKey: 'job-event',
      emissionId: 'action-1',
      jobSlug: 'role-it',
      employerKey: 'acme',
    });
    const anonymous = event({
      event: 'select_content',
      eventKey: 'select-event',
      emissionId: 'action-1',
      contentType: 'job_board_apply',
      jobSlug: '',
      employerKey: '',
      jobId: '',
    });
    const orders = [
      [identifying, anonymous],
      [anonymous, identifying],
    ];
    for (let index = orders.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      [orders[index], orders[swap]] = [orders[swap], orders[index]];
    }

    for (const rows of orders) {
      const collapsed = collapseTechnicalDuplicates(rows);
      expect(collapsed.rows).toHaveLength(1);
      expect(collapsed.rows[0]).toMatchObject({
        event: 'job_apply',
        jobSlug: 'role-it',
        employerKey: 'acme',
      });
      expect(collapsed).toMatchObject({
        rawObserved: 2,
        observed: 1,
        removed: 1,
        dedupUnavailable: 0,
      });

      const [doc] = build(rows);
      expect(doc.totals.applyClicks).toBe(1);
      expect(doc.ads[0].applyClicks).toBe(1);
      expect(doc.ads[0]).toMatchObject({ jobId: 'job-1' });
      expect(doc.coverage).toMatchObject({
        rawObserved: 2,
        observed: 1,
        technicalDuplicatesRemoved: 1,
        dedupUnavailable: 0,
        deduplication: { key: 'emission_id', status: 'available', unavailableCount: 0 },
      });
    }
  });

  it('counts two actions with different emission ids as two events', () => {
    const result = collapseTechnicalDuplicates([
      event({ event: 'job_apply', eventKey: 'same-provider-key', emissionId: 'action-1' }),
      event({ event: 'select_content', eventKey: 'same-provider-key', emissionId: 'action-2', contentType: 'job_board_apply' }),
    ]);

    expect(result).toMatchObject({ observed: 2, removed: 0, dedupUnavailable: 0 });
  });

  it('counts two real page views of the same route when their emission ids differ', () => {
    const path = '/offerte-di-lavoro-ticino/role-it/';
    const result = collapseTechnicalDuplicates([
      event({ event: '$pageview', path, jobSlug: 'role-it', emissionId: 'page-view-visit-1' }),
      event({ event: '$pageview', path, jobSlug: 'role-it', emissionId: 'page-view-visit-2' }),
    ]);

    expect(result).toMatchObject({ observed: 2, removed: 0, dedupUnavailable: 0 });
  });

  it('counts one page view when a retry shares its emission id', () => {
    const path = '/offerte-di-lavoro-ticino/role-it/';
    const result = collapseTechnicalDuplicates([
      event({ event: '$pageview', path, jobSlug: 'role-it', emissionId: 'page-view-retry' }),
      event({ event: '$pageview', path, jobSlug: 'role-it', emissionId: 'page-view-retry' }),
    ]);

    expect(result).toMatchObject({ observed: 1, removed: 1, dedupUnavailable: 0 });
  });

  it('does not fuse events without an emission id and marks dedup as unavailable', () => {
    const rows = [
      event({ event: 'job_apply', eventKey: 'same-provider-key', emissionId: '' }),
      event({ event: 'select_content', eventKey: 'same-provider-key', emissionId: '', contentType: 'job_board_apply' }),
    ];
    const result = collapseTechnicalDuplicates(rows);
    const [doc] = build(rows);

    expect(result).toMatchObject({ observed: 2, removed: 0, dedupUnavailable: 2 });
    expect(doc.coverage).toMatchObject({
      technicalDuplicatesRemoved: 0,
      dedupUnavailable: 2,
      deduplication: {
        key: 'emission_id',
        status: 'dedup non disponibile',
        unavailableCount: 2,
      },
    });
  });

  it('parses grouped query rows with the emission id after views and clicks', () => {
    const groupedRow = (eventName: string, eventKey: string) => [
      eventKey,
      eventName,
      '2026-09-01',
      '/offerte-di-lavoro-ticino/role-it/',
      'role-it',
      '',
      '',
      'acme',
      '',
      eventName === 'select_content' ? 'job_board_apply' : '',
      1,
      1,
      1,
      eventName === '$pageview' ? 1 : 0,
      eventName === 'select_content' || eventName === 'job_apply' ? 1 : 0,
      'action-array-1',
      IN_WINDOW_TIMESTAMP,
    ];
    const [doc] = build([
      groupedRow('job_apply', 'job-array-event'),
      groupedRow('select_content', 'select-array-event'),
    ]);

    expect(doc.totals.applyClicks).toBe(1);
    expect(doc.coverage).toMatchObject({ rawObserved: 2, observed: 1, technicalDuplicatesRemoved: 1 });
  });

  it('does not pick a company by substring when an explicit alias is ambiguous', () => {
    const jobs = [
      job({ id: 'job-acme', companyKey: 'acme', slug: 'shared-role' }),
      job({ id: 'job-omega', companyKey: 'omega', company: 'Omega SA', slug: 'shared-role' }),
    ];
    const [acme, omega] = build([event({ jobSlug: 'shared-role' })], jobs);

    expect(acme).toMatchObject({
      companyKey: 'acme',
      coverage: { companyStatus: 'unknown', residuals: { ambiguous_job_alias: 1 } },
      totals: { views: 0, applyClicks: 0, adsCount: 0 },
      ads: [],
    });
    expect(omega).toMatchObject({
      companyKey: 'omega',
      coverage: { companyStatus: 'unknown', residuals: { ambiguous_job_alias: 1 } },
      totals: { views: 0, applyClicks: 0, adsCount: 0 },
      ads: [],
    });
    const catalog = buildIdentityCatalog(jobs);
    expect(catalog.collisions.jobAliases).toBeGreaterThan(0);
  });

  it('keeps attributed plus residual event counts equal to observed events', () => {
    const [doc] = build([
      event({ jobSlug: 'role-it' }),
      event({ jobSlug: 'unknown-role' }),
      event({ event: 'scroll_depth', jobSlug: '', path: '' }),
    ]);

    const residualTotal = Object.values(doc.coverage.residuals as Record<string, number>).reduce((sum, value) => sum + value, 0);
    expect(doc.coverage.attributed + residualTotal).toBe(doc.coverage.observed);
    expect(doc.coverage.invariant).toBe(true);
    expect(doc.coverage.residuals).toMatchObject({ unknown_job_alias: 1, unidentified_event: 1 });
  });

  it('exposes applications and forwarding evidence without inventing delivery', () => {
    const applications = aggregateApplicationEvidence([
      {
        id: 'application-1',
        jobSlug: 'role-en',
        createdAt: new Date(windowFromDate.getTime() + 2 * 60 * 60 * 1000).toISOString(),
        forwardedAt: new Date(windowFromDate.getTime() + 3 * 60 * 60 * 1000).toISOString(),
      },
    ], { window: WINDOW, catalog: buildIdentityCatalog([job()]) });
    const [doc] = build([event({ jobSlug: 'role-en' })], [job()], applications);

    expect(doc.ads[0]).toMatchObject({
      applications: 1,
      forwardedAt: new Date(windowFromDate.getTime() + 3 * 60 * 60 * 1000).toISOString(),
      delivery: 'non disponibile',
    });
    expect(doc.totals).not.toHaveProperty('lost');
  });

  it('orders application pages by document name and reads every page beyond 500 records', async () => {
    const firstPage = Array.from({ length: 500 }, (_, index) => ({
      id: `application-${index}`,
      data: () => ({ jobSlug: 'role-it', createdAt: IN_WINDOW_TIMESTAMP }),
    }));
    const secondPage = [{
      id: 'application-500',
      data: () => ({ jobSlug: 'role-it', createdAt: IN_WINDOW_TIMESTAMP }),
    }];
    const calls: string[] = [];
    let page = 0;
    let query: any;
    query = {
      select: (...fields: string[]) => {
        calls.push(`select:${fields.join(',')}`);
        return query;
      },
      orderBy: (field: string) => {
        calls.push(`orderBy:${field}`);
        return query;
      },
      limit: (size: number) => {
        calls.push(`limit:${size}`);
        return query;
      },
      startAfter: (doc: { id: string }) => {
        calls.push(`startAfter:${doc.id}`);
        page = 1;
        return query;
      },
      get: async () => {
        const docs = page === 0 ? firstPage : secondPage;
        return { docs, empty: docs.length === 0, size: docs.length };
      },
    };
    const db = {
      collection: (name: string) => {
        expect(name).toBe('applications');
        return query;
      },
    };

    const records = await loadApplicationRecords(db);
    expect(records).toHaveLength(501);
    expect(calls.indexOf('orderBy:__name__')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('orderBy:__name__')).toBeLessThan(calls.indexOf('startAfter:application-499'));

    const evidence = aggregateApplicationEvidence(records, {
      window: WINDOW,
      catalog: buildIdentityCatalog([job()]),
    });
    expect(evidence).toMatchObject({ observed: 501, attributed: 501, residualTotal: 0 });
  });
});

describe('employer insights technical deduplication', () => {
  it('retains the ad identity regardless of the arrival order of shared-emission rows', () => {
    const [doc] = build([
      event({
        event: 'select_content',
        eventKey: 'select-event',
        emissionId: 'action-order-independent',
        jobSlug: '',
        employerKey: '',
        itemId: 'acme_role-it',
        contentType: 'job_board_apply',
      }),
      event({
        event: 'job_apply',
        eventKey: 'job-event',
        emissionId: 'action-order-independent',
        jobSlug: 'role-it',
        employerKey: 'acme',
      }),
    ]);

    expect(doc.ads).toHaveLength(1);
    expect(doc.ads[0]).toMatchObject({ jobId: 'job-1', applyClicks: 1 });
    expect(doc.coverage).toMatchObject({ rawObserved: 2, observed: 1, technicalDuplicatesRemoved: 1 });
  });

  it('does not use the provider event key as a deduplication fallback', () => {
    const result = collapseTechnicalDuplicates([
      event({ eventKey: 'event-1', emissionId: '', observed: 2 }),
      event({ eventKey: 'event-1', emissionId: '', observed: 1 }),
    ]);

    expect(result.observed).toBe(3);
    expect(result.removed).toBe(0);
    expect(result.rawObserved).toBe(3);
    expect(result.dedupUnavailable).toBe(3);
  });

  it('accounts for item_id-only identity loss instead of guessing an ad', () => {
    const aliasCatalog = buildIdentityCatalog([job()]);
    const aliasRow = event({
      event: 'select_content',
      eventKey: 'item-id-only',
      jobSlug: '',
      itemId: 'acme_role-it',
      contentType: 'job_board_apply',
    });
    const aliasIdentity = resolveEventIdentity(aliasRow, aliasCatalog);
    expect(aliasIdentity).toMatchObject({ scope: 'company', companyKey: 'acme' });

    const aliasAggregate = aggregateEmployerEvents([aliasRow], {
      catalog: aliasCatalog,
      window: WINDOW,
    });
    expect(aliasAggregate.coverage).toMatchObject({ observed: 1, attributed: 1, residualTotal: 0, invariant: true });
    expect(aliasAggregate.states.get('acme')?.ads.size).toBe(0);

    const ambiguousCatalog = buildIdentityCatalog([
      job({ id: 'job-first', companyKey: 'first', company: 'Shared Co', slug: 'role-first' }),
      job({ id: 'job-second', companyKey: 'second', company: 'Shared Co', slug: 'role-second' }),
    ]);
    const ambiguousRow = event({
      eventKey: 'ambiguous-item-id',
      jobSlug: '',
      itemId: 'shared-co_role',
    });
    const unidentifiedRow = event({
      eventKey: 'unidentified-event',
      jobSlug: '',
      itemId: '',
      employerKey: '',
      path: '',
      jobId: '',
      providerId: '',
    });
    expect(resolveEventIdentity(ambiguousRow, ambiguousCatalog)).toMatchObject({ residual: 'ambiguous_company_alias' });
    expect(resolveEventIdentity(unidentifiedRow, ambiguousCatalog)).toMatchObject({ residual: 'unidentified_event' });

    const residualAggregate = aggregateEmployerEvents([ambiguousRow, unidentifiedRow], {
      catalog: ambiguousCatalog,
      window: WINDOW,
    });
    expect(residualAggregate.coverage).toMatchObject({
      observed: 2,
      attributed: 0,
      residualTotal: 2,
      invariant: true,
      residuals: { ambiguous_company_alias: 1, unidentified_event: 1 },
    });
  });

  it('uses a non-empty event key as the final total cursor discriminator', () => {
    expect(EMPLOYER_INSIGHTS_SOURCE).toContain('const EVENT_KEY_EXPRESSION');
    expect(EMPLOYER_INSIGHTS_SOURCE).toContain('properties.$insert_id');
    expect(EMPLOYER_INSIGHTS_SOURCE).toContain('properties.$event_id');
    expect(EMPLOYER_INSIGHTS_SOURCE).toContain('toString(uuid)');
    expect(EMPLOYER_INSIGHTS_SOURCE).toContain("concat(toString(timestamp), '|'");
    expect(EMPLOYER_INSIGHTS_SOURCE).toContain('cursor_event_key');
  });

  it('fails closed instead of handing a truncated event snapshot to consumers', () => {
    expect(() => assertCompleteEventCoverage({ rowsReturned: 9, totalRows: 10, truncated: true }))
      .toThrow('event query truncated');
    expect(() => assertCompleteEventCoverage({ rowsReturned: 9, totalRows: 10, truncated: false }))
      .toThrow('event query incomplete');
    expect(() => assertCompleteEventCoverage({ rowsReturned: 0, totalRows: null, truncated: false }))
      .toThrow('event query row coverage is unavailable');
    expect(() => assertCompleteEventCoverage({ rowsReturned: '0', totalRows: 0, truncated: false }))
      .toThrow('event query row coverage is unavailable');
    expect(() => assertCompleteEventCoverage({ rowsReturned: 0, truncated: false }))
      .toThrow('event query row coverage is unavailable');
    expect(() => assertCompleteEventCoverage({ totalRows: 0, truncated: false }))
      .toThrow('event query row coverage is unavailable');
    expect(() => assertCompleteEventCoverage(null))
      .toThrow('event query coverage unavailable');
    expect(() => assertCompleteEventCoverage({ rowsReturned: 10, totalRows: 10, truncated: false }))
      .not.toThrow();
    expect(() => buildInsightsDocuments({
      eventRows: [event()],
      catalog: buildIdentityCatalog([job()]),
      window: WINDOW,
      queryCoverage: { rowsReturned: 9, totalRows: 10, truncated: false },
    })).toThrow('event query incomplete');
    expect(() => buildInsightsDocuments({
      eventRows: [event()],
      catalog: buildIdentityCatalog([job()]),
      window: WINDOW,
      queryCoverage: null,
    })).toThrow('event query coverage unavailable');
  });

  it('keeps views and clicks separate from the emission id in grouped rows', () => {
    const result = collapseTechnicalDuplicates([[
      'pageview-event',
      '$pageview',
      '2026-09-01',
      '/offerte-di-lavoro-ticino/role-it/',
      'role-it',
      '',
      '',
      'acme',
      '',
      '',
      7,
      1,
      1,
      7,
      0,
      'action-array-1',
      '2026-09-01 12:00:00',
    ]]);

    expect(result.rows[0]).toMatchObject({ views: 7, clicks: 0, emissionId: 'action-array-1' });
  });

  it('uses keyset pagination for PostHog queries', () => {
    expect(EMPLOYER_INSIGHTS_SOURCE).not.toMatch(/LIMIT\s+\$\{EVENT_QUERY_PAGE_SIZE\}\s+OFFSET/);
    const fromPostHogSource = EMPLOYER_TRAFFIC_REPORT_SOURCE.slice(
      EMPLOYER_TRAFFIC_REPORT_SOURCE.indexOf('async function fromPostHog'),
      EMPLOYER_TRAFFIC_REPORT_SOURCE.indexOf('async function postHogSourceFrom'),
    );
    expect(fromPostHogSource).not.toContain('OFFSET');
  });

  it('advances event pages with a timestamp and grouped-field cursor', async () => {
    const groupedRow = (unusedSlot: string, timestamp: string) => [
      unusedSlot,
      'scroll_depth',
      '2026-09-01',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      1,
      1,
      1,
      0,
      0,
      '',
      timestamp,
      'scroll_depth',
      '2026-09-01',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      unusedSlot,
    ];
    const pageRows = [
      groupedRow('slot-a', '2026-09-01 12:00:00.000000'),
      groupedRow('slot-b', '2026-09-01 12:00:01.000000'),
      groupedRow('slot-c', '2026-09-01 12:00:02.000000'),
    ];
    const queries: string[] = [];
    const runQuery = async (query: string) => {
      queries.push(query);
      if (query.startsWith('SELECT count() AS total FROM (')) return [[3]];
      if (query.includes('SELECT count() AS total') && query.includes('FROM events')) return [[3]];
      if (!query.includes(' LIMIT 3')) throw new Error(`unexpected test query: ${query}`);
      const pageNumber = queries.filter((candidate) => candidate.includes(' LIMIT 3')).length;
      return pageNumber === 1 ? pageRows.slice(0, 2) : pageRows.slice(2);
    };

    const result = await queryEventRows(WINDOW, { query: runQuery, pageSize: 3 });
    const pageQueries = queries.filter((query) => query.includes(' LIMIT 3'));

    expect(result.rows.map((row) => row[0])).toEqual(['slot-a', 'slot-b', 'slot-c']);
    expect(result.coverage).toMatchObject({ pages: 2, rowsReturned: 3, truncated: false });
    expect(pageQueries[0]).toContain('toString(timestamp) AS timestamp');
    expect(pageQueries.every((query) => !query.includes('OFFSET'))).toBe(true);
    expect(pageQueries[1]).toContain('timestamp >');
    expect(pageQueries[1]).toContain("2026-09-01 12:00:01.000000");
    expect(pageQueries[1]).toContain('cursor_event_key');
  });

  it('distinguishes an empty provider response from an explicit zero count', async () => {
    await expect(queryEventRows(WINDOW, {
      query: async () => [],
      pageSize: 1,
    })).rejects.toThrow('count response unavailable');

    const runQuery = async (query: string) => {
      if (query.startsWith('SELECT count() AS total FROM (')) return [[0]];
      if (query.includes('SELECT count() AS total') && query.includes('FROM events')) return [[0]];
      return [];
    };
    const result = await queryEventRows(WINDOW, { query: runQuery, pageSize: 1 });
    expect(result.coverage).toMatchObject({
      sourceObserved: 0,
      sourceResponse: 'present',
      sourceResponseRows: 1,
      groupedResponse: 'present',
      groupedResponseRows: 1,
    });
  });

  it('converts a non-UTC object cursor to UTC before resuming', async () => {
    const cursorRow = (timestamp: string, eventKey: string) => ({
      cursorTimestamp: timestamp,
      cursor_event: 'scroll_depth',
      cursor_week: '2026-09-01',
      cursor_path: '',
      cursor_job_slug: '',
      cursor_job_id: '',
      cursor_provider_id: '',
      cursor_employer_key: '',
      cursor_item_id: '',
      cursor_content_type: '',
      cursor_emission_id: '',
      cursor_event_key: eventKey,
      observed: 1,
    });
    const queries: string[] = [];
    const rows = [
      cursorRow('2026-09-01T12:00:01.123456+02:00', 'key-a'),
      cursorRow('2026-09-01T12:00:02.123456+02:00', 'key-b'),
    ];
    const runQuery = async (query: string) => {
      queries.push(query);
      if (query.startsWith('SELECT count() AS total FROM (')) return [[2]];
      if (query.includes('SELECT count() AS total') && query.includes('FROM events')) return [[2]];
      const pageNumber = queries.filter((candidate) => candidate.includes(' LIMIT 1')).length;
      return [rows[pageNumber - 1]];
    };

    const result = await queryEventRows(WINDOW, { query: runQuery, pageSize: 1 });
    const pageQueries = queries.filter((query) => query.includes(' LIMIT 1'));

    expect(result.rows).toHaveLength(2);
    expect(pageQueries[1]).toContain("toDateTime64('2026-09-01 10:00:01.123456', 6)");
  });

  it('rejects a page whose event discriminator is empty', async () => {
    const row = Array(28).fill('');
    row[10] = 1;
    row[16] = '2026-09-01 12:00:00.000000';
    row[17] = 'scroll_depth';
    row[27] = '';
    const runQuery = async (query: string) => {
      if (query.startsWith('SELECT count() AS total FROM (')) return [[1]];
      if (query.includes('SELECT count() AS total') && query.includes('FROM events')) return [[1]];
      return [row];
    };

    await expect(queryEventRows(WINDOW, { query: runQuery, pageSize: 1 }))
      .rejects.toThrow('posthog page missing keyset cursor');
  });

  it('filters array rows by the selected timestamp instead of a missing placeholder', () => {
    const arrayRow = (timestamp: string) => [
      '', 'job_apply', '2026-09-01', '', 'role-it', '', '', '', '', '',
      1, 1, 1, 0, 1, '', timestamp,
    ];
    const result = aggregateEmployerEvents([
      arrayRow(IN_WINDOW_TIMESTAMP),
      arrayRow(OUTSIDE_WINDOW_TIMESTAMP),
    ], { window: WINDOW, catalog: buildIdentityCatalog([job()]) });

    expect(result.coverage).toMatchObject({ observed: 1, attributed: 1, residualTotal: 0 });
    expect(result.coverage.invariant).toBe(true);
  });

  it('reads paginated GA4 pageview/apply rows with explicit employer identity', async () => {
    const ga4Window = {
      from: '2026-09-01T00:00:00.000Z',
      to: '2026-09-04T00:00:00.000Z',
      kind: 'ga4-test',
      timezone: 'UTC',
    };
    const ga4Row = (
      date: string,
      eventName: string,
      employerKey: string,
      jobSlug: string,
      path: string,
      eventCount: number,
      users: number,
      sessions: number,
    ) => ({
      dimensionValues: [date, eventName, employerKey || '(not set)', jobSlug || '(not set)', path],
      metricValues: [String(eventCount), String(users), String(sessions)].map((value) => ({ value })),
    });
    const rows = [
      ga4Row('20260901', 'page_view', 'acme', 'role-it', '/cerca-lavoro-ticino/role-it/', 7, 2, 3),
      ga4Row('20260902', 'page_view', '', '', '/cerca-lavoro-ticino/azienda-acme/', 2, 1, 1),
      ga4Row('20260903', 'job_apply', 'acme', 'role-it', '/cerca-lavoro-ticino/role-it/', 1, 1, 1),
    ];
    const calls: Array<{ body: Record<string, unknown> }> = [];
    const report = async ({ body }: { body: Record<string, unknown> }) => {
      calls.push({ body });
      const offset = Number(body.offset);
      return { rowCount: rows.length, rows: offset === 0 ? rows.slice(0, 2) : rows.slice(2) };
    };

    const result = await queryGa4EventRows(ga4Window, {
      token: 'test-token',
      propertyId: 'properties/test',
      report,
      pageSize: 2,
    });

    expect(calls.map(({ body }) => body.offset)).toEqual([0, 2]);
    expect(calls[0].body.dimensions).toEqual([
      { name: 'date' },
      { name: 'eventName' },
      { name: 'customEvent:employer_key' },
      { name: 'customEvent:job_slug' },
      { name: 'pagePath' },
    ]);
    expect(buildGa4EventQueryBody(ga4Window).dimensionFilter).toMatchObject({ orGroup: { expressions: expect.any(Array) } });
    expect(buildGa4EventQueryBody(ga4Window).dateRanges).toEqual([
      { startDate: '2026-09-01', endDate: '2026-09-03' },
    ]);
    expect(result).toMatchObject({
      coverage: {
        totalRows: 3,
        rowsReturned: 3,
        returned: 10,
        pages: 2,
        truncated: false,
        identityRows: 2,
        identityObserved: 8,
      },
    });
    expect(result.rows[0]).toMatchObject({
      event: 'page_view',
      timestamp: '2026-09-01T00:00:00.000Z',
      employerKey: 'acme',
      jobSlug: 'role-it',
      emissionId: '',
      views: 7,
      persons: 2,
      sessions: 3,
    });

    const [doc] = buildInsightsDocuments({
      eventRows: result.rows,
      catalog: buildIdentityCatalog([job()]),
      window: ga4Window,
      generatedAt: ga4Window.to,
      source: 'ga4',
      queryCoverage: result.coverage,
    });
    expect(doc).toMatchObject({
      companyKey: 'acme',
      totals: { views: 7, applyClicks: 1, applyClickUsers: 1, profileViews: 2 },
      source: 'ga4',
    });
    expect(doc.trend).toContainEqual({ week: '2026-08-31', views: 7, applyClicks: 1 });
    expect(doc.ads[0]).toMatchObject({ views: 7, applyClicks: 1, applyClickUsers: 1 });
    expect(doc.coverage.identityResolution.applyClickUsers).toMatchObject({
      identifier: 'person_id',
      globalUnique: false,
      pii: false,
    });
  });

  it('formats GA4 date ranges in the property timezone, including the DST boundary', () => {
    const summerWindow = {
      from: '2026-09-09T00:00:00+02:00',
      to: '2026-09-12T00:00:00+02:00',
      kind: 'ga4-d18-evidence-test',
      timezone: 'Europe/Zurich',
    };
    expect(buildGa4EventQueryBody(summerWindow, { includeEmissionId: true }).dateRanges).toEqual([
      { startDate: '2026-09-09', endDate: '2026-09-11' },
    ]);
    expect(buildGa4EventQueryBody(summerWindow, { includeEmissionId: true, includeCurrentDate: true }).dateRanges).toEqual([
      { startDate: '2026-09-09', endDate: '2026-09-12' },
    ]);

    const dstWindow = {
      from: '2026-10-24T00:00:00+02:00',
      to: '2026-10-26T00:00:00+01:00',
      kind: 'ga4-d18-dst-test',
      timezone: 'Europe/Zurich',
    };
    expect(buildGa4EventQueryBody(dstWindow).dateRanges).toEqual([
      { startDate: '2026-10-24', endDate: '2026-10-25' },
    ]);
  });

  it('marks a short or data-loss GA4 page as truncated instead of declaring full coverage', async () => {
    const ga4Window = {
      from: '2026-09-01T00:00:00.000Z',
      to: '2026-09-03T00:00:00.000Z',
      kind: 'ga4-test',
      timezone: 'UTC',
    };
    const report = async ({ body }: { body: Record<string, unknown> }) => ({
      rowCount: 3,
      rows: Number(body.offset) === 0 ? [{
        dimensionValues: ['20260901', 'page_view', 'acme', 'role-it', '/cerca-lavoro-ticino/role-it/'],
        metricValues: [{ value: '1' }, { value: '1' }, { value: '1' }],
      }] : [],
      metadata: { dataLossFromOtherRow: Number(body.offset) === 0 },
    });

    const result = await queryGa4EventRows(ga4Window, {
      token: 'test-token',
      report,
      pageSize: 2,
    });

    expect(result.coverage).toMatchObject({
      totalRows: 3,
      rowsReturned: 1,
      truncated: true,
      dataLossFromOtherRow: true,
    });
  });

  it('adds emission_id only to the explicit GA4 evidence probe', async () => {
    const ga4Window = {
      from: '2026-09-01T00:00:00.000Z',
      to: '2026-09-03T00:00:00.000Z',
      kind: 'ga4-evidence-test',
      timezone: 'UTC',
    };
    const calls: Array<{ body: Record<string, unknown> }> = [];
    const report = async ({ body }: { body: Record<string, unknown> }) => {
      calls.push({ body });
      return {
        rowCount: 1,
        rows: [{
          dimensionValues: ['20260901', 'page_view', 'acme', 'role-it', '/role-it/', 'emission-1'],
          metricValues: [{ value: '4' }, { value: '2' }, { value: '3' }],
        }],
      };
    };

    const result = await queryGa4EventRows(ga4Window, {
      token: 'test-token',
      propertyId: 'properties/test',
      report,
      includeEmissionId: true,
    });

    expect(calls[0].body.dimensions).toEqual([
      { name: 'date' },
      { name: 'eventName' },
      { name: 'customEvent:employer_key' },
      { name: 'customEvent:job_slug' },
      { name: 'pagePath' },
      { name: 'customEvent:emission_id' },
    ]);
    expect(calls[0].body.orderBys).toEqual([
      { dimension: { dimensionName: 'date' } },
      { dimension: { dimensionName: 'eventName' } },
      { dimension: { dimensionName: 'customEvent:employer_key' } },
      { dimension: { dimensionName: 'customEvent:job_slug' } },
      { dimension: { dimensionName: 'pagePath' } },
      { dimension: { dimensionName: 'customEvent:emission_id' } },
    ]);
    expect(result.rows[0]).toMatchObject({ emissionId: 'emission-1', observed: 4 });
    expect(result.coverage).toMatchObject({
      emissionIdDimensionRequested: true,
      emissionIdRows: 1,
      emissionIdObserved: 4,
      emissionIdMissingObserved: 0,
      firstCompleteIdentityAt: ga4Window.from,
    });
  });

  it('finds the first complete forward-only GA4 identity suffix without hiding a later gap', () => {
    const ga4Window = {
      from: '2026-09-09T00:00:00+02:00',
      to: '2026-09-13T00:00:00+02:00',
      kind: 'ga4-evidence-test',
      timezone: 'Europe/Zurich',
    };
    const rows = [
      { timestamp: '2026-09-09T00:00:00.000Z', observed: 10, emissionId: '' },
      { timestamp: '2026-09-10T00:00:00.000Z', observed: 4, emissionId: 'emission-10' },
      { timestamp: '2026-09-11T00:00:00.000Z', observed: 5, emissionId: 'emission-11' },
    ];

    expect(findFirstCompleteGa4IdentityAt(rows, ga4Window)).toBe('2026-09-10T00:00:00.000Z');
    expect(findFirstCompleteGa4IdentityAt([
      ...rows,
      { timestamp: '2026-09-12T00:00:00.000Z', observed: 1, emissionId: '' },
    ], ga4Window)).toBeNull();
  });

  it('re-queries the complete suffix instead of slicing a mixed GA4 report', async () => {
    const ga4Window = {
      from: '2026-09-09T00:00:00+02:00',
      to: '2026-09-13T00:00:00+02:00',
      kind: 'ga4-evidence-test',
      timezone: 'Europe/Zurich',
    };
    const row = (date: string, emissionId: string, eventCount: number) => ({
      dimensionValues: [date, 'page_view', 'acme', 'role-it', '/role-it/', emissionId || '(not set)'],
      metricValues: [{ value: String(eventCount) }, { value: '1' }, { value: '1' }],
    });
    const calls: string[] = [];
    const report = async ({ body }: { body: Record<string, any> }) => {
      const startDate = body.dateRanges[0].startDate;
      calls.push(startDate);
      if (startDate === '2026-09-10') {
        return {
          rowCount: 2,
          rows: [row('20260910', 'emission-10', 4), row('20260911', 'emission-11', 5)],
        };
      }
      return {
        rowCount: 3,
        rows: [row('20260909', '', 10), row('20260910', 'emission-10', 4), row('20260911', 'emission-11', 5)],
      };
    };

    const evidence = await queryGa4EmissionEvidence(ga4Window, {
      token: 'test-token',
      propertyId: 'properties/test',
      report,
    });

    expect(calls).toEqual(['2026-09-09', '2026-09-10']);
    expect(evidence.window.from).toBe('2026-09-10T00:00:00.000Z');
    expect(evidence.result.coverage).toMatchObject({
      returned: 9,
      emissionIdMissingObserved: 0,
      firstCompleteIdentityAt: evidence.window.from,
    });
  });

  it('scopes live emission evidence to Employer Insights surfaces', async () => {
    const ga4Window = {
      from: '2026-09-09T00:00:00+02:00',
      to: '2026-09-13T00:00:00+02:00',
      kind: 'ga4-evidence-test',
      timezone: 'Europe/Zurich',
    };
    const row = (path: string, employerKey: string, jobSlug: string, emissionId: string, eventCount: number) => ({
      dimensionValues: [
        '20260909',
        'page_view',
        employerKey || '(not set)',
        jobSlug || '(not set)',
        path,
        emissionId || '(not set)',
      ],
      metricValues: [{ value: String(eventCount) }, { value: '1' }, { value: '1' }],
    });
    const report = async () => ({
      rowCount: 2,
      rows: [
        row('/statistiche/', '', '', '', 50),
        row('/cerca-lavoro-ticino/role-it/', 'acme', 'role-it', 'emission-1', 4),
      ],
    });

    const evidence = await queryGa4EmissionEvidence(ga4Window, {
      token: 'test-token',
      propertyId: 'properties/test',
      report,
    });

    expect(evidence.result.rows).toHaveLength(1);
    expect(evidence.result.coverage).toMatchObject({
      selection: 'employer-insights',
      providerRowsReturned: 2,
      providerTotalRows: 2,
      returned: 4,
      sourceObserved: 4,
      identityObserved: 4,
      emissionIdObserved: 4,
      emissionIdMissingObserved: 0,
      firstCompleteIdentityAt: '2026-09-08T22:00:00.000Z',
    });

    const blocked = await queryGa4EmissionEvidence(ga4Window, {
      token: 'test-token',
      propertyId: 'properties/test',
      report: async () => ({
        rowCount: 2,
        rows: [
          row('/statistiche/', '', '', '', 50),
          {
            dimensionValues: [
              '20260909',
              'job_apply',
              'acme',
              'role-it',
              '/cerca-lavoro-ticino/role-it/',
              '(not set)',
            ],
            metricValues: [{ value: '2' }, { value: '1' }, { value: '1' }],
          },
        ],
      }),
    });
    expect(blocked.result.coverage).toMatchObject({
      returned: 2,
      emissionIdMissingObserved: 2,
      firstCompleteIdentityAt: null,
    });
  });

  it('does not attribute a sector-hub pageview to a job with the same short alias', () => {
    const catalog = buildIdentityCatalog([job({ slug: 'infermieri' })]);
    const result = aggregateEmployerEvents([{
      event: 'page_view',
      path: '/cerca-lavoro-ticino/infermieri/',
      observed: 4487,
      views: 4487,
      persons: 759,
      timestamp: IN_WINDOW_TIMESTAMP,
    }], { catalog, window: WINDOW, source: 'ga4' });

    expect(result.states.size).toBe(0);
    expect(result.coverage.residuals.unidentified_event).toBe(4487);
  });
});

describe('publisher apply-click deduplication', () => {
  it('keeps two real clicks distinct and drops only a repeated emission id', () => {
    const first = decideApplyClickDedup({ eventId: 'click-1' });
    const second = decideApplyClickDedup({ eventId: 'click-2' });
    const retry = decideApplyClickDedup({
      eventId: 'click-2',
      seenEventIds: ['click-1', 'click-2'],
    });

    expect(first).toMatchObject({ record: true, removed: 0, status: 'available' });
    expect(second).toMatchObject({ record: true, removed: 0, status: 'available' });
    expect(retry).toMatchObject({ record: false, removed: 1, status: 'available', reason: 'technical_duplicate' });
  });

  it('records a missing emission id without deduplicating and marks it unavailable', () => {
    expect(decideApplyClickDedup()).toMatchObject({
      record: true,
      removed: 0,
      unavailable: 1,
      status: 'dedup non disponibile',
      reason: 'dedup_unavailable',
    });
  });

  it('does not recount an evicted retry when the publisher ledger reaches its limit', () => {
    const existing = Array.from({ length: 64 }, (_, index) => `click-${index + 1}`);
    const overflow = decideApplyClickDedup({ eventId: 'click-65', seenEventIds: existing });
    const next = appendApplyClickEmissionId(existing, overflow.record ? 'click-65' : null);
    const retry = decideApplyClickDedup({ eventId: 'click-1', seenEventIds: next.emissionIds });

    expect(overflow).toMatchObject({
      record: false,
      removed: 0,
      unavailable: 1,
      status: 'dedup non disponibile',
      reason: 'dedup_unavailable',
    });
    expect(next).toMatchObject({ unavailable: 0 });
    expect(next.emissionIds).toHaveLength(64);
    expect(next.emissionIds[0]).toBe('click-1');
    expect(next.emissionIds.at(-1)).toBe('click-64');
    expect(retry).toMatchObject({ record: false, removed: 1, unavailable: 0, status: 'available' });
  });

  it('passes one stable emission id through the shared publisher apply handler', () => {
    const handleApplyStart = JOB_BOARD_SOURCE.indexOf('const handleApply =');
    const handleShareStart = JOB_BOARD_SOURCE.indexOf('const handleShare =', handleApplyStart);
    expect(handleApplyStart).toBeGreaterThanOrEqual(0);
    expect(handleShareStart).toBeGreaterThan(handleApplyStart);

    const handleApplySource = JOB_BOARD_SOURCE.slice(handleApplyStart, handleShareStart);
    const jobBoardCalls = [...handleApplySource.matchAll(/trackPublisherApplyClick\(([\s\S]*?)\)/g)].map((match) => match[1]);

    // All rendered apply surfaces enter this shared handler; its two mutually
    // exclusive branches are the only publisher click callsites.
    expect(jobBoardCalls).toHaveLength(2);
    expect(jobBoardCalls.every((call) => /\{\s*eventId\s*:/.test(call))).toBe(true);
    expect(JOB_BOARD_SOURCE.slice(0, handleApplyStart)).not.toMatch(/trackPublisherApplyClick\(/);
    expect(JOB_BOARD_SOURCE.slice(handleShareStart)).not.toMatch(/trackPublisherApplyClick\(/);
    expect(handleApplySource).toMatch(/const eventId = trackPublisherApplySignals\(/);
    expect(PUBLISHER_APPLY_FORM_SOURCE).toMatch(/trackPublisherApplyClick\([\s\S]*?\{\s*eventId\s*:/);
  });

  it('uses one emission id for both employer apply signals', () => {
    expect(JOB_BOARD_SOURCE).toContain('createPublisherApplyEventId');
    expect(JOB_BOARD_SOURCE.match(/emission_id: eventId/g)).toHaveLength(2);
  });

  it('instruments page views and outbound clicks with the shared emission id', () => {
    expect(ANALYTICS_SOURCE).toContain('createAnalyticsEmissionId');
    expect(ANALYTICS_SOURCE).toMatch(/trackPageView:[\s\S]*?emission_id: emissionId/);
    expect(ANALYTICS_SOURCE).toMatch(/trackExternalLink:[\s\S]*?emission_id: emissionId/);
    expect(PUBLISHER_ANALYTICS_SOURCE).toContain('createAnalyticsEmissionId');
    expect(EMPLOYER_INSIGHTS_SOURCE).not.toMatch(/const dedupKey = row\.emissionId[\s\S]*row\.eventKey/);
    expect(PUBLISHER_ANALYTICS_SOURCE).not.toContain('APPLY_CLICK_DEDUP_WINDOW_MS');
  });
});
