import { describe, expect, it } from 'vitest';
import { expectedCtrForPosition } from '../scripts/lib/seo-ctr-curve.mjs';
import {
  CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE,
  evaluateCarTransferGrowthAcceptance,
} from '../scripts/lib/seo-ctr-page-acceptance.mjs';

const page = {
  path: CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.path,
  url: CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.url,
  clicks: 16,
  impressions: 657,
  ctr: CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.expectedCtr,
  position: CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.baselinePosition,
};

const visibleQueryRows = [{
  path: CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.path,
  url: CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.url,
  query: 'query-text-must-not-be-persisted',
  clicks: 0,
  impressions: 69,
}];

const sample = (overrides: Record<string, unknown> = {}) => evaluateCarTransferGrowthAcceptance({
  page,
  visibleQueryRows,
  measureVersion: CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.measureVersion,
  operatorExcludedImpressions: 0,
  prior: null,
  nowIso: '2027-01-01T00:00:00.000Z',
  isMainRun: true,
  ...overrides,
});

describe('page-specific car-transfer CTR acceptance', () => {
  it('requires the exact page, unchanged measure, comparable position and available exact-page queries', () => {
    expect(Number(expectedCtrForPosition(CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.baselinePosition).toFixed(4)))
      .toBe(CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.expectedCtr);
    expect(sample().status).toBe('pending');
    expect(sample().reason).toBe('awaiting-full-post-merge-window');
    expect(CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.expectedCtr).toBe(0.0237);

    expect(sample({ page: { ...page, path: `${page.path}other/` } }).reason).toBe('exact-page-missing');
    expect(sample({ page: { ...page, url: 'https://www.frontaliereticino.ch/guida-frontaliere/trasferire-auto-svizzera/' } }).reason)
      .toBe('exact-page-missing');
    expect(sample({ measureVersion: 'changed-query-measure' }).reason).toBe('query-measure-version-changed');
    expect(sample({ operatorExcludedImpressions: 1 }).reason).toBe('query-segment-not-comparable');
    expect(sample({ page: { ...page, impressions: 656 } }).reason).toBe('insufficient-page-impressions');
    expect(sample({ page: { ...page, position: 11 } }).reason).toBe('position-not-comparable');
    expect(sample({ visibleQueryRows: [] }).reason).toBe('visible-query-data-empty');
    expect(sample({ visibleQueryRows: [{ ...visibleQueryRows[0], url: 'https://www.frontaliereticino.ch/guida-frontaliere/trasferire-auto-svizzera/' }] }).reason)
      .toBe('visible-query-data-empty');
    expect(sample({ visibleQueryRows: [{ ...visibleQueryRows[0], impressions: 0 }] }).reason)
      .toBe('visible-query-data-empty');
    expect(sample({ visibleQueryRows: [{ ...visibleQueryRows[0], impressions: 100 }] }).reason)
      .toBe('awaiting-full-post-merge-window');
    expect(sample({ visibleQueryRows: [{ ...visibleQueryRows[0], impressions: 700 }] }).reason)
      .toBe('visible-query-total-exceeds-page');
    expect(sample({ page: { ...page, ctr: 0.0236 } }).reason).toBe('ctr-below-fixed-expected');
  });

  it('requires two qualified main-branch samples spanning a full post-merge window', () => {
    const first = sample();
    expect(first.close).toBe(false);
    expect(first.state).toMatchObject({ qualifiedRuns: 1 });

    const atSevenDays = sample({
      prior: first.state,
      nowIso: '2027-01-08T00:00:00.000Z',
    });
    expect(atSevenDays.close).toBe(false);
    expect(atSevenDays.state).toMatchObject({ qualifiedRuns: 2 });

    const atSixteenDays = sample({
      prior: atSevenDays.state,
      nowIso: '2027-01-17T00:00:00.000Z',
    });
    expect(atSixteenDays.status).toBe('accepted');
    expect(atSixteenDays.close).toBe(true);
  });

  it('keeps off-cadence, non-main and missing-query samples pending without query text in state', () => {
    const first = sample();
    const offCadence = sample({
      prior: first.state,
      nowIso: '2027-01-02T00:00:00.000Z',
    });
    expect(offCadence.reason).toBe('off-cadence');
    expect(offCadence.state).toEqual(first.state);

    const nonMain = sample({ isMainRun: false });
    expect(nonMain.reason).toBe('not-main-monitor-run');
    expect(nonMain.close).toBe(false);

    const missingQueryData = sample({ visibleQueryRows: null });
    expect(missingQueryData.reason).toBe('visible-query-data-missing');
    expect(JSON.stringify(first.state)).not.toContain('query-text-must-not-be-persisted');
  });
});
