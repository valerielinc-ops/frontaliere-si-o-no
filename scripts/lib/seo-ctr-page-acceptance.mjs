import { expectedCtrForPosition, nextCtrMonitorCounter } from './seo-ctr-curve.mjs';
import { ANALYTICS_PROCESSING_LAG_DAYS } from './analytics-settled-window.mjs';
import { CAR_TRANSFER_GROWTH_CTR_ISSUE_IDENTITY } from './seo-ctr-page-acceptance-identity.mjs';

/**
 * Page-specific acceptance for the car-transfer growth issue. The title and
 * path are deliberately bound together with the issue number: the family
 * monitor cannot close another growth issue or another URL by title alone.
 */
export const CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE = Object.freeze({
  ...CAR_TRANSFER_GROWTH_CTR_ISSUE_IDENTITY,
  expectedCtr: 0.0237,
  // Issue #21488 records this exact 14-day page measurement and target.
  baselinePosition: 10.438356164383562,
  baselineImpressions: 657,
  // GSC exposed only 10–11% of impressions as query rows in the reviewed
  // baseline; require the visible-query coverage to remain in that same band.
  baselineAnonymousQueryShareMin: 0.89,
  baselineAnonymousQueryShareMax: 0.90,
  // This is the existing measure fingerprint recorded by the reviewed GSC
  // inspection; any classifier/segment change must wait for a new baseline.
  measureVersion: 'query-segmented-7cbc90b9e069:operator',
  // Full 14-day GSC window plus the existing two-day data-settlement lag.
  minimumPostMergeWindowSpanDays: 14 + ANALYTICS_PROCESSING_LAG_DAYS,
  requiredQualifiedRuns: 2,
});

const DAY_MS = 86_400_000;

function validNonNegative(value) {
  return Number.isFinite(Number(value)) && Number(value) >= 0;
}

function pending(state, reason, counted = false) {
  return { status: 'pending', reason, counted, close: false, state };
}

/**
 * Evaluate one exact-page GSC sample and its acceptance cadence. This stores
 * aggregate coverage only; query text never enters the persisted monitor
 * state. Missing, changed, or non-comparable evidence leaves the issue open.
 */
export function evaluateCarTransferGrowthAcceptance({
  page,
  visibleQueryRows,
  measureVersion,
  operatorExcludedImpressions,
  prior,
  nowIso,
  isMainRun,
} = {}) {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) throw new TypeError(`invalid nowIso: ${nowIso}`);
  if (!isMainRun) return pending(prior ?? null, 'not-main-monitor-run');

  let reason = null;
  if (!page || page.path !== CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.path) {
    reason = 'exact-page-missing';
  } else if (
    !validNonNegative(page.impressions)
    || page.ctr === null
    || page.ctr === undefined
    || page.position === null
    || page.position === undefined
    || !Number.isFinite(Number(page.ctr))
    || !Number.isFinite(Number(page.position))
    || Number(page.impressions) <= 0
    || Number(page.ctr) < 0
    || Number(page.ctr) > 1
    || Number(page.position) < 1
  ) {
    reason = 'invalid-page-metrics';
  } else if (measureVersion !== CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.measureVersion) {
    reason = 'query-measure-version-changed';
  } else if (
    !validNonNegative(operatorExcludedImpressions)
    || Number(operatorExcludedImpressions) !== 0
  ) {
    reason = 'query-segment-not-comparable';
  } else if (Number(page.impressions) < CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.baselineImpressions) {
    reason = 'insufficient-page-impressions';
  } else if (
    Number(expectedCtrForPosition(Number(page.position)).toFixed(4))
      !== CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.expectedCtr
  ) {
    reason = 'position-not-comparable';
  }

  let anonymousQueryShare = null;
  if (!reason) {
    if (!Array.isArray(visibleQueryRows)) {
      reason = 'visible-query-data-missing';
    } else {
      const exactPageRows = visibleQueryRows.filter((row) => row?.path === CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.path);
      if (exactPageRows.some((row) => !validNonNegative(row?.impressions))) {
        reason = 'invalid-visible-query-data';
      } else {
        const visibleImpressions = exactPageRows.reduce((sum, row) => sum + Number(row.impressions), 0);
        const pageImpressions = Number(page.impressions);
        if (visibleImpressions > pageImpressions) {
          reason = 'visible-query-total-exceeds-page';
        } else {
          anonymousQueryShare = 1 - visibleImpressions / pageImpressions;
          if (
            anonymousQueryShare < CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.baselineAnonymousQueryShareMin
            || anonymousQueryShare > CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.baselineAnonymousQueryShareMax
          ) {
            reason = 'query-coverage-not-comparable';
          }
        }
      }
    }
  }

  const cadence = nextCtrMonitorCounter(
    { lastCountedIso: prior?.lastCountedIso ?? null },
    { belowTarget: false, nowIso },
  );
  if (!cadence.counted) return pending(prior ?? null, 'off-cadence', false);

  if (reason) {
    return pending({
      qualifiedRuns: 0,
      firstQualifiedIso: null,
      lastCountedIso: cadence.lastCountedIso,
      lastReason: reason,
      ...(anonymousQueryShare === null ? {} : { lastAnonymousQueryShare: anonymousQueryShare }),
    }, reason, true);
  }

  if (Number(page.ctr) < CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.expectedCtr) {
    return pending({
      qualifiedRuns: 0,
      firstQualifiedIso: null,
      lastCountedIso: cadence.lastCountedIso,
      lastReason: 'ctr-below-fixed-expected',
      lastAnonymousQueryShare: anonymousQueryShare,
    }, 'ctr-below-fixed-expected', true);
  }

  const priorRuns = Number.isInteger(prior?.qualifiedRuns) && prior.qualifiedRuns > 0
    ? prior.qualifiedRuns
    : 0;
  const priorFirstMs = Date.parse(prior?.firstQualifiedIso ?? '');
  const canContinue = priorRuns > 0 && Number.isFinite(priorFirstMs) && priorFirstMs <= nowMs;
  const firstQualifiedIso = canContinue ? prior.firstQualifiedIso : nowIso;
  const qualifiedRuns = (canContinue ? priorRuns : 0) + 1;
  const elapsedDays = (nowMs - Date.parse(firstQualifiedIso)) / DAY_MS;
  const close = qualifiedRuns >= CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.requiredQualifiedRuns
    && elapsedDays >= CAR_TRANSFER_GROWTH_CTR_ACCEPTANCE.minimumPostMergeWindowSpanDays;
  const state = {
    qualifiedRuns,
    firstQualifiedIso,
    lastCountedIso: cadence.lastCountedIso,
    lastReason: close ? 'accepted' : 'awaiting-full-post-merge-window',
    lastAnonymousQueryShare: anonymousQueryShare,
  };

  return close
    ? { status: 'accepted', reason: 'accepted', counted: true, close: true, state }
    : pending(state, 'awaiting-full-post-merge-window', true);
}
