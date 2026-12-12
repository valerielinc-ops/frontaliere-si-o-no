import { createHash } from 'node:crypto';
import { canonicalJson } from './canonical-json-digest.mjs';
import { editorialMarkerSigningBytes } from './editorial-marker-receipt-verifier.mjs';

const ADMISSION_FIELDS = [
  'originAdmissionSha256', 'sourceSha', 'sourceRunId', 'sourceAttempt', 'publisherSha',
  'publisherRunId', 'publisherAttempt', 'buildId',
];
const TARGET_FIELDS = ['provider', 'ref', 'repoId', 'path', 'remote', 'deployKeySha256'];
const NATIVE_FIELDS = [
  'locale', 'repoId', 'path', 'remote', 'deployKeySha256', 'source', 'buildId',
  'before', 'after', 'beforeSource', 'changed', 'releaseAuthorized',
];
const LOCALES = ['it', 'en', 'de', 'fr'];
const SHA = /^[a-f0-9]{40}$/u;
const MAX_RECEIPT_BYTES = 4096;

function sameFields(actual, expected, fields) {
  return fields.every((field) => Object.hasOwn(actual, field)
    && Object.hasOwn(expected, field) && actual[field] === expected[field]);
}

function selectFields(record, fields) {
  return Object.fromEntries(fields.map((key) => [key, record[key]]));
}

/**
 * Prepare canonical bytes for the receipt issuer from an existing native CAS
 * receipt. The issuer must independently authenticate admission, target, and
 * transaction. The transaction represents the durable same-attempt provenance
 * captured by the coordinator under the writer fence, including both intent
 * identity and the canonical native result digest. The legacy native receipt
 * alone carries no attempt and is insufficient for this join.
 */
export function bindNativeEditorialReceipt({
  admission, target, transaction, nativeBytes, locale, phase, issuedAt, expiresAt,
}) {
  if (!LOCALES.includes(locale) || admission?.locales?.[locale] !== true
    || !target || target.provider !== 'forgejo' || target.ref !== 'refs/heads/main'
    || !transaction || transaction.locale !== locale
    || !sameFields(transaction, admission, ADMISSION_FIELDS)
    || !sameFields(transaction, target, TARGET_FIELDS)
    || !['publisher', 'pages'].includes(phase)) {
    throw new Error('Native transaction does not match the admitted marker handoff');
  }

  if (!Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt)
    || issuedAt < 1 || expiresAt <= issuedAt || expiresAt - issuedAt > 120) {
    throw new Error('Invalid native marker signing window');
  }

  if (!Buffer.isBuffer(nativeBytes) || !nativeBytes.length || nativeBytes.length > MAX_RECEIPT_BYTES
    || createHash('sha256').update(nativeBytes).digest('hex') !== transaction.nativeReceiptSha256) {
    throw new Error('Native receipt does not match the durable transaction digest');
  }

  let receipt;
  try {
    receipt = JSON.parse(nativeBytes.toString('utf8'));
  } catch {
    throw new Error('Invalid native receipt JSON');
  }

  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)
    || !Buffer.from(canonicalJson(receipt)).equals(nativeBytes)
    || Object.keys(receipt).length !== NATIVE_FIELDS.length
    || !NATIVE_FIELDS.every((name) => Object.hasOwn(receipt, name))
    || !sameFields(receipt, target, ['repoId', 'path', 'remote', 'deployKeySha256'])
    || receipt.locale !== locale || receipt.source !== admission.sourceSha || receipt.buildId !== admission.buildId
    || receipt.releaseAuthorized !== false || !Array.isArray(receipt.changed)
    || receipt.changed.length !== 1 || receipt.changed[0] !== '.shard-source'
    || ![receipt.before, receipt.after, receipt.beforeSource].every((value) => typeof value === 'string'
      && value.length === 40 && SHA.test(value))
    || receipt.before === receipt.after || receipt.beforeSource === receipt.source) {
    throw new Error('Native result is not an exact marker-only receipt');
  }

  const payload = {
    schemaVersion: 1, ...selectFields(admission, ADMISSION_FIELDS), ...selectFields(target, TARGET_FIELDS),
    locale, phase, issuedAt, expiresAt, receipt,
  };
  return { payload, signingBytes: editorialMarkerSigningBytes('receipt', payload) };
}
