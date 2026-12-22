import { qualityContractVersionOf } from './quality-contract.mjs';
import {
  compareCoveragePriority,
  compareValuePriority,
  selectWithRestCantonQuota,
} from './coverage-priority.mjs';
import {
  CURRENT_GENERIC_SOURCE_ADAPTER_VERSION,
  recordedSourceAdapterVersion,
} from './source-adapter-version.mjs';
import { lastValidationAt, promotionQueueFailures } from './promotion-gate.mjs';

/** Share of the daily budget reserved for the second distinct-day observation. */
export const SECOND_DAY_SHARE = 0.25;
/** Cap, as a share of the daily budget, for promoted candidates to re-prove. */
export const PROMOTED_REPROOF_SHARE = 0.25;

export function parseValidationLimit(value) {
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new Error('--limit must be a non-negative safe integer');
  }
  return limit;
}

function utcDay(value) {
  return String(value || '').slice(0, 10);
}

function historyFor(spec, candidate, adapterVersionFor, previousValidationForSpec) {
  const history = Array.isArray(candidate?.validationHistory) ? candidate.validationHistory.slice() : [];
  const previous = previousValidationForSpec?.(spec);
  const previousAt = String(previous?.at || previous?.validationStartedAt || '');
  if (previous && previousAt
    && !history.some((entry) => String(entry?.at || entry?.validationStartedAt || '') === previousAt)) {
    history.push({ ...previous, at: previousAt });
  }
  history.sort((a, b) => String(a?.at || a?.validationStartedAt || '')
    .localeCompare(String(b?.at || b?.validationStartedAt || '')));
  const adapterVersion = String(adapterVersionFor?.(spec) || '').trim()
    || CURRENT_GENERIC_SOURCE_ADAPTER_VERSION;
  const contractVersion = qualityContractVersionOf(spec);
  // As in the gate: a re-keyed candidate starts over with its new spec.
  const rekeyedAt = String(candidate?.rekeyedAt || '');
  const currentContract = history.filter((entry) => qualityContractVersionOf(entry) === contractVersion
    && (!rekeyedAt || String(entry?.at || '') > rekeyedAt));
  return currentContract.filter((entry) => recordedSourceAdapterVersion(entry) === adapterVersion);
}

function lastAt(spec, candidate, adapterVersionFor, previousValidationForSpec) {
  const history = historyFor(spec, candidate, adapterVersionFor, previousValidationForSpec);
  return String(history.at(-1)?.at || '');
}

function validationSortAt(spec, candidate, adapterVersionFor, previousValidationForSpec) {
  return lastAt(spec, candidate, adapterVersionFor, previousValidationForSpec)
    || String(candidate?.firstSeenAt || candidate?.updatedAt || spec?.firstSeenAt || spec?.updatedAt || '\uffff');
}

export const VALIDATION_RETRY_DELAYS_HOURS = Object.freeze({
  not_found: 72,
  dns: 6,
  rate_limited: 12,
  timeout: 6,
  pagination: 12,
  empty_listing: 24,
  all_rows_filtered: 24,
  runtime: 24,
});

/** Classify an incomplete runtime snapshot without retaining external payloads. */
export function classifyValidationFailure(report = {}) {
  const statuses = (report.samples || []).map((sample) => Number(sample?.status)).filter(Number.isFinite);
  const text = [
    report.runtimeObservation?.failure,
    ...(Array.isArray(report.runErrors) ? report.runErrors : []),
    ...((report.problems || []).slice(0, 3)),
  ].filter(Boolean).join(' ').toLowerCase();
  if (statuses.some((status) => status === 404 || status === 410) || /http[_ ]?(404|410)|not found|gone/.test(text)) return 'not_found';
  if (statuses.includes(429) || /rate.?limit|too many requests|http[_ ]?429/.test(text)) return 'rate_limited';
  if (/enotfound|eai_again|name_not_resolved|dns|resolve(host|d|ing)?/.test(text)) return 'dns';
  if (/timeout|timed out|aborterror|etimedout/.test(text)) return 'timeout';
  if (/pagination|page token|next page|cursor/.test(text)) return 'pagination';
  const observation = report.runtimeObservation || {};
  const listingCount = observation.listingCount;
  const publishableCount = observation.publishableCount ?? report.vacancyCount;
  if (Number.isSafeInteger(listingCount) && listingCount > 0
    && Number.isSafeInteger(publishableCount) && publishableCount === 0) return 'all_rows_filtered';
  if (listingCount === 0
    && observation.exactListingCount === true
    && observation.listingPopulationComplete === true) return 'empty_listing';
  return 'runtime';
}

export function validationRetryAt(category, at = Date.now()) {
  const delayHours = VALIDATION_RETRY_DELAYS_HOURS[category] ?? VALIDATION_RETRY_DELAYS_HOURS.runtime;
  const base = at instanceof Date ? at.getTime() : new Date(at).getTime();
  return new Date(base + delayHours * 3_600_000).toISOString();
}

/** Keep report verdict and retry metadata aligned with snapshot completeness. */
export function applyValidationRuntimeState(report, runtimeSnapshotComplete, at = Date.now()) {
  report.runtimeSnapshotComplete = runtimeSnapshotComplete === true;
  if (!report.runtimeSnapshotComplete) {
    report.verdict = 'weak';
    const failure = report.runtimeObservation?.failure || 'snapshot runtime incompleto';
    const problem = `runtime snapshot incompleto: ${String(failure).slice(0, 300)}`;
    if (!Array.isArray(report.problems)) report.problems = [];
    report.problems.push(problem);
  }
  report.runtimeFailureCategory = report.runtimeSnapshotComplete ? null : classifyValidationFailure(report);
  report.retryAfterAt = report.runtimeSnapshotComplete
    ? null
    : validationRetryAt(report.runtimeFailureCategory, at);
  return report;
}

export function isValidationRetryDue(candidate, now = Date.now(), { qualityContractVersion, sourceAdapterVersion } = {}) {
  const history = Array.isArray(candidate?.validationHistory) ? candidate.validationHistory : [];
  const expectedSourceAdapterVersion = String(sourceAdapterVersion || '').trim()
    || CURRENT_GENERIC_SOURCE_ADAPTER_VERSION;
  const latest = history.filter((entry) =>
    (qualityContractVersion === undefined || qualityContractVersionOf(entry) === qualityContractVersion)
    && recordedSourceAdapterVersion(entry) === expectedSourceAdapterVersion).at(-1);
  if (latest?.runtimeSnapshotComplete !== false || !latest?.retryAfterAt) return true;
  const retryAt = Date.parse(latest.retryAfterAt);
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  return !Number.isFinite(retryAt) || retryAt <= nowMs;
}

/**
 * Production output is never downgraded by this audit. The audit only fills
 * missing current-contract evidence, requiring two complete good observations
 * on distinct UTC days before calling its evidence current and stable.
 */
export function needsProductionQualityAudit(spec, candidate, {
  date = new Date(),
  adapterVersionFor,
  previousValidationForSpec,
  minimumDays = 2,
} = {}) {
  const now = date instanceof Date ? date : new Date(date);
  const today = now.toISOString().slice(0, 10);
  const history = historyFor(spec, candidate, adapterVersionFor, previousValidationForSpec)
    .slice()
    .sort((a, b) => String(a?.at || '').localeCompare(String(b?.at || '')));
  const latest = history.at(-1);
  const lastUnstableIndex = history.findLastIndex((entry) =>
    entry.runtimeSnapshotComplete !== true || entry.verdict !== 'good');
  const stabilityHistory = history.slice(lastUnstableIndex + 1);
  const goodDays = new Set(stabilityHistory
    .filter((entry) => entry.runtimeSnapshotComplete === true && entry.verdict === 'good')
    .map((entry) => utcDay(entry.at))
    .filter(Boolean));
  if (latest?.runtimeSnapshotComplete === true && latest.verdict === 'good'
    && goodDays.size >= minimumDays) return false;

  const retryAt = Date.parse(String(latest?.retryAfterAt || ''));
  if (latest?.runtimeSnapshotComplete === false && Number.isFinite(retryAt) && retryAt > now.getTime()) return false;
  if (latest && utcDay(latest.at) === today) return false;
  return true;
}

/** Rotate due production audits by their oldest current-contract observation. */
export function prioritizeProductionAuditSpecs(specs, candidateForSpec, options = {}) {
  const adapterVersionFor = options.adapterVersionFor;
  const previousValidationForSpec = options.previousValidationForSpec;
  return specs.slice().sort((a, b) => {
    const aAt = lastAt(a, candidateForSpec(a), adapterVersionFor, previousValidationForSpec);
    const bAt = lastAt(b, candidateForSpec(b), adapterVersionFor, previousValidationForSpec);
    const aCandidate = { ...(candidateForSpec(a) || {}), canton: candidateForSpec(a)?.canton || a?.canton };
    const bCandidate = { ...(candidateForSpec(b) || {}), canton: candidateForSpec(b)?.canton || b?.canton };
    return compareCoveragePriority(
      aCandidate,
      bCandidate,
      options.date instanceof Date ? options.date.getTime() : Date.parse(String(options.date || '')) || Date.now(),
      () => aAt.localeCompare(bAt) || String(a.companyKey).localeCompare(String(b.companyKey)),
    );
  });
}

/**
 * Order validation work without letting never-validated alphabetical entries
 * consume every slot while one-good-day candidates wait indefinitely for the
 * second, distinct-day observation.
 *
 * A quarter of the daily budget is reserved for candidates whose latest
 * complete result is their first good UTC day and which are now due for day 2.
 * Promoted candidates come first there: only they can use the second day.
 * Up to another quarter goes to promoted candidates that PROMOTE holds back for
 * anything but stability, oldest validation first: their proof predates the
 * current contract, and one run either renews it or sends them back to
 * `validated`. Unused reserved slots return to the other pools.
 * Remaining slots rank each validation pool by shared vacancy value,
 * breaking ties by the oldest observation or first-seen time.
 * Candidates with two good days stay in the background
 * while unfinished candidates remain.
 *
 * @param {any[]} specs
 * @param {(spec: any) => any} candidateForSpec
 * @param {{ limit?: number, date?: Date|string|number, adapterVersionFor?: (spec: any) => string|null, previousValidationForSpec?: (spec: any) => any, promotionContext?: Parameters<typeof promotionQueueFailures>[1] }} [options]
 * @returns {any[]}
 */
export function prioritizeValidationSpecs(specs, candidateForSpec, options = {}) {
  const limit = Math.max(0, Math.floor(Number(options.limit ?? specs.length) || 0));
  const now = options.date instanceof Date ? options.date : new Date(options.date ?? Date.now());
  const today = now.toISOString().slice(0, 10);
  let dueSecondDay = [];
  let retryable = [];
  let alreadyStable = [];
  const toReprove = [];

  for (const spec of specs) {
    const candidate = candidateForSpec(spec);
    const history = historyFor(spec, candidate, options.adapterVersionFor, options.previousValidationForSpec);
    const latestAttempt = history.at(-1);
    const retryAt = Date.parse(String(latestAttempt?.retryAfterAt || ''));
    if (latestAttempt?.runtimeSnapshotComplete === false
      && Number.isFinite(retryAt) && retryAt > now.getTime()) continue;
    if (candidate?.status === 'promoted' && utcDay(lastValidationAt(candidate)) !== today
      && promotionQueueFailures(candidate, options.promotionContext).length) toReprove.push(spec);
    const lastIncompleteIndex = history.findLastIndex((entry) => entry.runtimeSnapshotComplete === false);
    const stabilityHistory = history.slice(lastIncompleteIndex + 1);
    const latest = stabilityHistory.at(-1);
    const goodDays = new Set(stabilityHistory
      .filter((entry) => entry.verdict === 'good' && entry.runtimeSnapshotComplete !== false)
      .map((entry) => utcDay(entry.at))
      .filter(Boolean));

    if (latest?.verdict === 'good' && latest.runtimeSnapshotComplete !== false
      && goodDays.size === 1 && [...goodDays][0] !== today) {
      dueSecondDay.push(spec);
    } else if (latest?.verdict === 'good' && latest.runtimeSnapshotComplete !== false
      && (goodDays.size >= 2 || (goodDays.size === 1 && utcDay(latest.at) === today))) {
      alreadyStable.push(spec);
    } else {
      retryable.push(spec);
    }
  }

  const candidateForPriority = (spec) => {
    const candidate = candidateForSpec(spec) || {};
    return { ...candidate, canton: candidate.canton || spec?.canton || candidate.addressRegion };
  };
  const compareWithinPool = (a, b) => compareValuePriority(
    candidateForPriority(a),
    candidateForPriority(b),
    now.getTime(),
    () => validationSortAt(a, candidateForSpec(a), options.adapterVersionFor, options.previousValidationForSpec)
      .localeCompare(validationSortAt(b, candidateForSpec(b), options.adapterVersionFor, options.previousValidationForSpec))
      || String(a.companyKey).localeCompare(String(b.companyKey)),
  );
  const promotedFirst = (spec) => Number(candidateForSpec(spec)?.status !== 'promoted');
  dueSecondDay.sort((a, b) => promotedFirst(a) - promotedFirst(b) || compareWithinPool(a, b));
  retryable.sort(compareWithinPool);
  alreadyStable.sort(compareWithinPool);
  const provedAt = (spec) => lastValidationAt(candidateForSpec(spec)) || '';
  toReprove.sort((a, b) => provedAt(a).localeCompare(provedAt(b)) || compareWithinPool(a, b));

  const reservedSlots = dueSecondDay.length
    ? Math.min(limit, Math.max(1, Math.ceil(limit * SECOND_DAY_SHARE)))
    : 0;
  const reproofSlots = Math.min(limit - reservedSlots, Math.ceil(limit * PROMOTED_REPROOF_SHARE));
  const reproof = new Set(toReprove.slice(0, reproofSlots));
  const notReserved = (spec) => !reproof.has(spec);
  dueSecondDay = dueSecondDay.filter(notReserved);
  retryable = retryable.filter(notReserved);
  alreadyStable = alreadyStable.filter(notReserved);
  const reserved = [...dueSecondDay.slice(0, reservedSlots), ...reproof];
  const remaining = [
    ...retryable,
    ...dueSecondDay.slice(reservedSlots),
    ...alreadyStable,
  ];
  const remainingOrder = new Map(remaining.map((spec, index) => [spec, index]));
  const selected = selectWithRestCantonQuota(remaining, limit, {
    reserved,
    compare: (a, b) => remainingOrder.get(a) - remainingOrder.get(b),
    cantonFor: (spec) => candidateForPriority(spec).canton,
  });
  return [...reserved, ...selected];
}
