/**
 * Closed, sanitized diagnostic fields shared by crawler summary writers and
 * the crawler-health reader. These values identify the observed boundary only;
 * they do not infer selector drift from a generic runtime or census failure.
 */

const CRAWLER_FAILURE_STAGES = new Set([
  'unknown',
  'crawler_spec',
  'robots_fetch',
  'robots_inventory',
  'locale_index_fetch',
  'locale_index',
  'pages_partition_fetch',
  'pages_partition',
  'jobs_partition_fetch',
  'jobs_partition',
  'runtime_census',
  'parser_output',
]);

const CRAWLER_FAILURE_KINDS = new Set([
  'unknown',
  'invalid_spec',
  'no_response',
  'http_error',
  'policy_blocked',
  'empty_response',
  'truncated_response',
  'malformed_xml',
  'xml_parse_error',
  'unexpected_xml_root',
  'invalid_declaration',
  'unknown_locale',
  'duplicate_locale',
  'incomplete_locale_set',
  'empty_partition',
  'invalid_entry',
  'out_of_route',
  'duplicate_entry',
  'invalid_query',
  'unknown_partition',
  'duplicate_partition',
  'missing_partition',
  'unexpected_partition',
  'runtime_error',
  'census_mismatch',
  'empty_census',
  'selector_miss',
]);

/**
 * @param {unknown} value
 * @returns {value is {failureStage?: unknown, failureKind?: unknown, failureStatus?: unknown}}
 */
function isCrawlerFailureDiagnosticRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Project listing-failure evidence onto a closed summary vocabulary. Source
 * error text, URLs, and arbitrary fields never cross this boundary.
 *
 * @param {unknown} value
 * @returns {{failureStage?: string, failureKind?: string, failureStatus?: number}}
 */
export function normalizeCrawlerFailureDiagnostic(value) {
  if (!isCrawlerFailureDiagnosticRecord(value)) return {};
  const stage = value.failureStage;
  const kind = value.failureKind;
  const hasFailureMetadata = stage !== undefined || kind !== undefined || value.failureStatus !== undefined;
  if (!hasFailureMetadata) return {};
  const failureStage = typeof stage === 'string' && CRAWLER_FAILURE_STAGES.has(stage)
    ? stage
    : 'unknown';
  const failureKind = typeof kind === 'string' && CRAWLER_FAILURE_KINDS.has(kind)
    ? kind
    : 'unknown';
  const status = value.failureStatus;
  const failureStatus = typeof status === 'number'
    && Number.isSafeInteger(status) && status >= 100 && status <= 599
    ? status
    : undefined;
  return {
    failureStage,
    failureKind,
    ...(failureStatus !== undefined ? { failureStatus } : {}),
  };
}
