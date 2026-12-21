import { digestDocument } from './canonical-json-digest.mjs';
import { isCrawlerGroupId } from './crawler-generation-group-ids.mjs';
import { isCrawlerGenerationToken } from './crawler-generation-token.mjs';

export const GROUP_MANIFEST_REASON_CODES = Object.freeze([
  'wait_failed',
  'remote_fetch_failed',
  'invalid_expected_roster',
  'receipt_missing',
  'receipt_invalid',
  'generation_token_missing',
  'ledger_persistence_failed',
  'receipt_primary_slice_missing',
  'receipt_failed',
  'receipt_commit_not_ancestor',
  'receipt_blob_mismatch',
  'slice_hash_mismatch',
  'duplicate_slice_ownership',
  'manifest_internal_error',
]);

/**
 * Chi puo' firmare un manifest/ledger di generazione crawler: un repository
 * GitHub (`owner/repo`, il workflow di gruppo) oppure il Cloud Run Job
 * `crawler-wave`, il cui `callerRunId` e' l'id numerico dell'ondata
 * (secondi epoch della creazione di `crawler_waves/<execution>` e suffisso
 * dell'esecuzione in decimale: iniettivo, 18 cifre) e il cui
 * token `<callerRunId>-<tentativo>` e' lo stesso per i 25 gruppi dell'ondata.
 * Il barrier GitHub continua a pretendere il repository del workflow: i
 * manifest cloud-run entrano nel ledger e nel delivery gate, non
 * nell'osservatore GitHub. Vive qui (e non in un modulo a parte) per non
 * allargare la chiusura di import hash-bound dei workflow di gruppo.
 */
export const CLOUD_RUN_CALLER_REPOSITORY = 'cloud-run:frontaliere-ticino/crawler-wave';
const GITHUB_REPOSITORY_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function isCrawlerCallerRepository(value) {
  return typeof value === 'string'
    && (GITHUB_REPOSITORY_RE.test(value) || value === CLOUD_RUN_CALLER_REPOSITORY);
}

export function isCloudRunCaller(value) {
  return value === CLOUD_RUN_CALLER_REPOSITORY;
}

const LEDGER_COMMIT_RE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const LEDGER_HASH_RE = /^sha256:[a-f0-9]{64}$/;
const LEDGER_REASON_SET = new Set(GROUP_MANIFEST_REASON_CODES);
const LEDGER_CRAWLER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const LEDGER_V1_KEYS = [
  'schemaVersion', 'group', 'generationToken', 'callerRepository', 'callerRunId', 'callerRunAttempt',
  'checkedAt', 'remoteCommit', 'manifestDigest', 'valid', 'reasons', 'digest',
];

const LEDGER_V2_KEYS = [...LEDGER_V1_KEYS, 'expectedCrawlerIds'];
const LEDGER_V3_KEYS = [...LEDGER_V2_KEYS, 'failedCrawlerIds'];

function exactKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function ledgerPayload(manifest, memberCrawlOutcomes) {
  const failedCrawlerIds = manifest.expectedCrawlerIds.filter(
    (id) => memberCrawlOutcomes?.[id] === 'crawl_failed',
  );
  return {
    schemaVersion: failedCrawlerIds.length === 0 ? 2 : 3,
    group: manifest.group,
    generationToken: manifest.generationToken,
    callerRepository: manifest.callerRepository,
    callerRunId: manifest.callerRunId,
    callerRunAttempt: manifest.callerRunAttempt,
    checkedAt: manifest.checkedAt,
    remoteCommit: manifest.remote?.commit ?? null,
    manifestDigest: manifest.digest,
    valid: manifest.valid,
    reasons: manifest.reasons,
    // The finalizer manifest carries the members selected for this run.
    // The Cloud Run launcher narrows its roster before invoking the finalizer.
    expectedCrawlerIds: [...manifest.expectedCrawlerIds],
    ...(failedCrawlerIds.length > 0 ? { failedCrawlerIds } : {}),
  };
}

export function createCrawlerGenerationLedgerEntry(manifest, memberCrawlOutcomes) {
  const payload = ledgerPayload(manifest, memberCrawlOutcomes);
  return { ...payload, digest: digestDocument(payload) };
}

export function validateCrawlerGenerationLedgerEntry(entry) {
  const version = entry?.schemaVersion;
  if (version !== 1 && version !== 2 && version !== 3) {
    return { valid: false, errors: ['unsupported_schema_version'] };
  }
  if (!exactKeys(entry, version === 1 ? LEDGER_V1_KEYS : version === 2 ? LEDGER_V2_KEYS : LEDGER_V3_KEYS)) {
    return { valid: false, errors: ['unsupported_schema'] };
  }
  const errors = [];
  if (version >= 2) {
    const ids = entry.expectedCrawlerIds;
    if (!Array.isArray(ids)
        || ids.some((id) => typeof id !== 'string' || !LEDGER_CRAWLER_ID_RE.test(id))
        || new Set(ids).size !== ids.length
        || (entry.valid === true && ids.length === 0)) {
      errors.push('invalid_expected_crawler_ids');
    }
  }
  if (version === 3) {
    const { failedCrawlerIds, expectedCrawlerIds } = entry;
    if (!Array.isArray(failedCrawlerIds) || failedCrawlerIds.length === 0
        || !Array.isArray(expectedCrawlerIds)
        || failedCrawlerIds.some((id) => !expectedCrawlerIds.includes(id))
        || new Set(failedCrawlerIds).size !== failedCrawlerIds.length) {
      errors.push('invalid_failed_crawler_ids');
    }
  }
  if (!isCrawlerGroupId(entry.group)) errors.push('invalid_group');
  if (entry.generationToken !== null && !isCrawlerGenerationToken(entry.generationToken)) errors.push('invalid_generation_token');
  if (!isCrawlerCallerRepository(entry.callerRepository)) errors.push('invalid_caller_repository');
  if (!/^[1-9][0-9]*$/.test(entry.callerRunId ?? '')) errors.push('invalid_caller_run_id');
  if (!Number.isInteger(entry.callerRunAttempt) || entry.callerRunAttempt < 1) errors.push('invalid_caller_run_attempt');
  if (typeof entry.checkedAt !== 'string' || Number.isNaN(Date.parse(entry.checkedAt))) errors.push('invalid_checked_at');
  if (entry.remoteCommit !== null && !LEDGER_COMMIT_RE.test(entry.remoteCommit ?? '')) errors.push('invalid_remote_commit');
  if (!LEDGER_HASH_RE.test(entry.manifestDigest ?? '')) errors.push('invalid_manifest_digest');
  if (typeof entry.valid !== 'boolean') errors.push('invalid_valid_flag');
  if (!Array.isArray(entry.reasons) || entry.reasons.some((reason) => !LEDGER_REASON_SET.has(reason))) errors.push('invalid_reasons');
  if (Array.isArray(entry.reasons) && new Set(entry.reasons).size !== entry.reasons.length) errors.push('duplicate_reasons');
  if (entry.valid === true && Array.isArray(entry.reasons) && entry.reasons.length > 0) errors.push('valid_entry_has_reasons');
  if (entry.valid === false && Array.isArray(entry.reasons) && entry.reasons.length === 0) errors.push('invalid_entry_without_reasons');
  if (entry.generationToken === null && Array.isArray(entry.reasons) && !entry.reasons.includes('generation_token_missing')) errors.push('missing_generation_token_reason');
  if (!LEDGER_HASH_RE.test(entry.digest ?? '')) errors.push('invalid_digest');
  try {
    const { digest: _digest, ...payload } = entry;
    if (digestDocument(payload) !== entry.digest) errors.push('digest_mismatch');
  } catch { errors.push('digest_mismatch'); }
  return errors.length === 0 ? { valid: true, errors: [] } : { valid: false, errors: [...new Set(errors)] };
}
