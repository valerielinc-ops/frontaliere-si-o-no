/**
 * Dependency-free validation for the pharmacy enrichment registry and snapshot.
 *
 * The border-data validator is also imported by the scheduled health monitor,
 * which runs without `npm ci`. Keep this module limited to pure validation so
 * that the monitor does not pull the optional HTML parser into its closure.
 */

import { PHARMACY_GOOGLE_PLACES_MONTHLY_LIMIT, validGooglePlacesMonth } from './google-places-budget.mjs';

export const SOURCE_TYPES = new Set([
  'official',
  'association',
  'pharmacy',
  'verified_partner',
  'directory',
  'google_business_profile',
  'facebook',
]);
export const SOURCE_KINDS = new Set(['html', 'pdf']);
export const FIELDS = new Set(['address', 'phone', 'website', 'openingHours', 'services', 'contactEmail', 'vatNumber']);
// Kept under the Text Search Pro free-use cap and under the shared-key
// allocation reserved alongside the prospector's Enterprise requests.
export const MAX_GOOGLE_PLACES_MONTHLY_REQUESTS = PHARMACY_GOOGLE_PLACES_MONTHLY_LIMIT;

export function safeHttpsUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function validatePharmacyEnrichmentConfig(config) {
  const errors = [];
  if (config?.schemaVersion !== 1) errors.push('enrichment source registry schemaVersion must be 1');
  if (!Array.isArray(config?.sources)) errors.push('enrichment source registry sources must be an array');
  for (const source of config?.sources || []) {
    if (!source?.id) errors.push('enrichment source is missing id');
    if (!source?.pharmacyId) errors.push(`${source?.id || '<unknown>'}: missing pharmacyId`);
    if (!safeHttpsUrl(source?.url)) errors.push(`${source?.id || '<unknown>'}: URL must be HTTPS`);
    if (!SOURCE_KINDS.has(source?.kind || 'html')) errors.push(`${source?.id || '<unknown>'}: invalid source kind`);
    if (!SOURCE_TYPES.has(source?.sourceType)) errors.push(`${source?.id || '<unknown>'}: invalid sourceType`);
    if (!Array.isArray(source?.fields) || source.fields.some((field) => !FIELDS.has(field))) errors.push(`${source?.id || '<unknown>'}: invalid fields`);
    if (source?.status !== 'active') errors.push(`${source?.id || '<unknown>'}: source must be active`);
  }
  for (const [providerName, provider] of Object.entries(config?.providers || {})) {
    if (typeof provider?.enabled !== 'boolean') errors.push(`${providerName}: enabled must be boolean`);
    if (!Array.isArray(provider?.pharmacyIds)) errors.push(`${providerName}: pharmacyIds must be an array`);
    if (provider?.maxAgeDays !== undefined && (!Number.isFinite(Number(provider.maxAgeDays)) || Number(provider.maxAgeDays) <= 0)) errors.push(`${providerName}: maxAgeDays must be a positive number`);
    if (provider?.discoveryPharmacyIds !== undefined && !Array.isArray(provider.discoveryPharmacyIds)) {
      errors.push(`${providerName}: discoveryPharmacyIds must be an array`);
    }
    if (provider?.monthlyRequestLimit !== undefined) {
      const limit = Number(provider.monthlyRequestLimit);
      if (!Number.isInteger(limit) || limit <= 0) errors.push(`${providerName}: monthlyRequestLimit must be a positive integer`);
      if (providerName === 'googlePlaces' && limit > MAX_GOOGLE_PLACES_MONTHLY_REQUESTS) {
        errors.push(`${providerName}: monthlyRequestLimit cannot exceed ${MAX_GOOGLE_PLACES_MONTHLY_REQUESTS}`);
      }
    }
  }
  return errors;
}

const SNAPSHOT_KEYS = new Set(['schemaVersion', 'generatedAt', 'records', 'warnings', 'providerUsage']);
const RECORD_KEYS = new Set([...FIELDS, 'checkedAt', 'fieldSources', 'externalSources', 'googlePlaceId']);
const FIELD_SOURCE_KEYS = new Set(['url', 'sourceType', 'checkedAt', 'license']);
const VAT_SOURCE_KEYS = new Set([...FIELD_SOURCE_KEYS, 'legalEntityName']);
const EXTERNAL_SOURCE_KEYS = new Set([...FIELD_SOURCE_KEYS, 'label', 'fields', 'placeId', 'status', 'sourceUpdatedAt']);
const HOURS_KEYS = new Set(['dayOfWeek', 'opens', 'closes', 'isClosed']);
const DAYS = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);
const TIME = /^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/;
const PLACE_ID = /^[A-Za-z0-9_-]+$/;
const USAGE_KEYS = new Set(['month', 'googlePlaces']);
const GOOGLE_USAGE_KEYS = new Set(['requests']);
const EXTERNAL_SOURCE_STATUSES = new Set(['verified', 'unavailable', 'not_found']);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value, keys) {
  return isObject(value) && Object.keys(value).every((key) => keys.has(key));
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function validDate(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function validPlaceId(value) {
  return typeof value === 'string' && PLACE_ID.test(value);
}

function validFieldSource(source) {
  return isObject(source)
    && Boolean(safeHttpsUrl(source.url))
    && SOURCE_TYPES.has(source.sourceType)
    && validDate(source.checkedAt)
    && (source.license === undefined || nonEmptyString(source.license));
}

function validExternalSource(source) {
  return hasOnlyKeys(source, EXTERNAL_SOURCE_KEYS)
    && validFieldSource(source)
    && nonEmptyString(source.label)
    && Array.isArray(source.fields)
    && source.fields.every((field) => FIELDS.has(field))
    && (source.fields.length > 0 || source.sourceType === 'google_business_profile')
    && (source.sourceType !== 'google_business_profile' || validPlaceId(source.placeId))
    && (source.placeId === undefined || validPlaceId(source.placeId))
    && (source.status === undefined || EXTERNAL_SOURCE_STATUSES.has(source.status))
    && (source.sourceUpdatedAt === undefined || validDate(source.sourceUpdatedAt));
}

function validHours(hour) {
  if (!hasOnlyKeys(hour, HOURS_KEYS) || !DAYS.has(hour.dayOfWeek)) return false;
  if (hour.isClosed === true) return hour.opens === '' && hour.closes === '';
  return (hour.isClosed === undefined || hour.isClosed === false)
    && typeof hour.opens === 'string' && TIME.test(hour.opens)
    && typeof hour.closes === 'string' && TIME.test(hour.closes);
}

function validFact(field, value) {
  if (field === 'openingHours') return Array.isArray(value) && value.length > 0 && value.every(validHours);
  if (field === 'services') return Array.isArray(value) && value.length > 0 && value.every(nonEmptyString);
  if (field === 'website') return Boolean(safeHttpsUrl(value));
  if (field === 'vatNumber') return typeof value === 'string' && /^\d{11}$/.test(value);
  return nonEmptyString(value);
}

export function validatePharmacyEnrichmentSnapshot(snapshot) {
  if (!hasOnlyKeys(snapshot, SNAPSHOT_KEYS)) return ['enrichment snapshot has unsupported properties or shape'];

  const errors = [];
  if (snapshot.schemaVersion !== 1) errors.push('enrichment snapshot schemaVersion must be 1');
  if (!validDate(snapshot.generatedAt)) errors.push('enrichment snapshot generatedAt is invalid');
  if (snapshot.warnings !== undefined && (!Array.isArray(snapshot.warnings) || !snapshot.warnings.every(nonEmptyString))) {
    errors.push('enrichment snapshot warnings must be strings');
  }
  if (snapshot.providerUsage !== undefined) {
    const usage = snapshot.providerUsage;
    if (!hasOnlyKeys(usage, USAGE_KEYS) || !validGooglePlacesMonth(usage.month)) {
      errors.push('enrichment snapshot providerUsage is invalid');
    }
    const googleRequests = usage?.googlePlaces?.requests;
    if (!hasOnlyKeys(usage?.googlePlaces, GOOGLE_USAGE_KEYS)
      || !Number.isInteger(googleRequests) || googleRequests < 0 || googleRequests > MAX_GOOGLE_PLACES_MONTHLY_REQUESTS) {
      errors.push('enrichment snapshot Google Places usage must contain a valid request count');
    }
  }
  if (!isObject(snapshot.records)) {
    errors.push('enrichment snapshot records must be an object');
    return errors;
  }

  for (const [id, record] of Object.entries(snapshot.records)) {
    if (!hasOnlyKeys(record, RECORD_KEYS)) {
      errors.push(id + ': unsupported enrichment record properties or shape');
      continue;
    }
    if (!validDate(record.checkedAt)) errors.push(id + ': checkedAt is invalid');
    if (record.googlePlaceId !== undefined && !validPlaceId(record.googlePlaceId)) {
      errors.push(id + ': googlePlaceId is invalid');
    }
    if (record.fieldSources !== undefined && !hasOnlyKeys(record.fieldSources, FIELDS)) {
      errors.push(id + ': fieldSources has unsupported properties or shape');
    }
    for (const [field, source] of Object.entries(isObject(record.fieldSources) ? record.fieldSources : {})) {
      if (!hasOnlyKeys(source, field === 'vatNumber' ? VAT_SOURCE_KEYS : FIELD_SOURCE_KEYS)
        || !validFieldSource(source)
        || (field === 'vatNumber' && !nonEmptyString(source.legalEntityName))) {
        errors.push(id + '.' + field + ': field source is invalid');
      }
    }
    for (const field of FIELDS) {
      if (!Object.hasOwn(record, field)) continue;
      if (!validFact(field, record[field])) errors.push(id + '.' + field + ': field value is invalid');
      if (!isObject(record.fieldSources) || !Object.hasOwn(record.fieldSources, field)) {
        errors.push(id + '.' + field + ': field source is required');
      }
    }
    if (record.externalSources !== undefined
      && (!Array.isArray(record.externalSources) || !record.externalSources.every(validExternalSource))) {
      errors.push(id + ': externalSources contains unsupported properties or invalid sources');
    }
  }
  return errors;
}
