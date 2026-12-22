#!/usr/bin/env node
import { realpathSync } from 'node:fs';
/**
 * Fail-closed integrity check for the cross-border pharmacy snapshots.
 *
 * The importer is deliberately allowed to leave optional contact, hours and
 * service fields empty. It is not allowed to publish an incomplete official
 * identity, move a record outside the configured corridor, lose a duty
 * reference, or claim OSM-derived values without ODbL provenance.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BORDER_MINIMUMS, verifyPharmacyReleaseContract } from './lib/pharmacy-border-release-validation.mjs';
import { validatePharmacyEnrichmentConfig, validatePharmacyEnrichmentSnapshot } from './lib/pharmacy-enrichment-validation.mjs';
import { validatePharmacyReleaseContract } from '../services/pharmacies/release-contract-validator.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TICINO_PATH = path.join(ROOT, 'data', 'pharmacies-ticino-complete.json');
const ITALY_PATH = path.join(ROOT, 'data', 'pharmacies-italy-border.json');
const ENRICHMENT_PATH = path.join(ROOT, 'data', 'pharmacy-enrichment.json');
const ENRICHMENT_SOURCES_PATH = path.join(ROOT, 'data', 'pharmacy-enrichment-sources.json');
const DUTIES_PATH = path.join(ROOT, 'data', 'pharmacy-duties-ticino.json');
const DUTIES_STATUS_PATH = path.join(ROOT, 'data', 'pharmacy-duties-ticino-status.json');
const SOURCES_PATH = path.join(ROOT, 'data', 'pharmacy-border-sources.json');
const TICINO_RETIRED_PATH = path.join(ROOT, 'data', 'pharmacy-ticino-retired.json');
const PROVINCES = new Set(['CO', 'VA', 'VB']);
const COUNTRIES = new Set(['CH', 'IT']);
const OPTIONAL_FIELDS = new Set(['phone', 'website', 'coordinates', 'openingHours', 'services']);
const FIELD_STATUSES = new Set(['verified', 'not_published', 'not_checked']);

function validateBorderEnrichment({ ticino, italy, config, enrichment }) {
  const errors = [
    ...validatePharmacyEnrichmentConfig(config),
    ...validatePharmacyEnrichmentSnapshot(enrichment),
  ];
  const knownIds = new Set([...(ticino?.pharmacies || []), ...(italy?.pharmacies || [])].map((pharmacy) => pharmacy.id));
  for (const id of Object.keys(enrichment?.records || {})) {
    if (!knownIds.has(id)) errors.push(`enrichment record ${id} is not in the catalogue`);
  }
  for (const source of config?.sources || []) {
    if (!knownIds.has(source.pharmacyId)) errors.push(`enrichment source ${source.id} references unknown ${source.pharmacyId}`);
  }
  if (JSON.stringify(enrichment).match(/farmacia-aperta|federfarma/i)) errors.push('enrichment contains prohibited Farmacia Aperta/Federfarma source text');
  return errors;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function validateBorderSources(registry) {
  const errors = [];
  const sources = registry?.sources;
  if (!sources || typeof sources !== 'object') return ['Border source registry is missing sources'];
  for (const key of ['ticino-complete', 'italy-border', 'osm-enrichment']) {
    const source = sources[key];
    if (!source) {
      errors.push(`Border source registry is missing ${key}`);
      continue;
    }
    if (source.status !== 'active') errors.push(`${key}: source is not active`);
    try {
      if (new URL(source.officialSourceUrl).protocol !== 'https:') errors.push(`${key}: source URL is not HTTPS`);
    } catch {
      errors.push(`${key}: source URL is invalid`);
    }
    if (!source.fetchFrequency) errors.push(`${key}: fetch frequency is missing`);
  }
  if (!/ODbL/i.test(sources['osm-enrichment']?.license || '')) {
    errors.push('osm-enrichment: ODbL licence is missing');
  }
  return errors;
}

export function validateBorderSnapshot({ ticino, italy, duties, status, verifyRelease = false }) {
  const errors = [];
  if (verifyRelease) {
    for (const [label, snapshot] of [['catalogue', ticino], ['duties', duties], ['duty status', status]]) {
      errors.push(...validatePharmacyReleaseContract(snapshot?._release).map((error) => `${label}: ${error}`));
    }
    errors.push(...verifyPharmacyReleaseContract({ catalogue: ticino, duties, status }));
  }
  if (verifyRelease && status !== undefined) {
    if (!status?._release?.releaseId) errors.push('duty status release metadata is missing');
    else if (status._release.releaseId !== ticino?._release?.releaseId) errors.push('duty status releaseId differs from the catalogue releaseId');
  }
  const all = [...(ticino?.pharmacies || []), ...(italy?.pharmacies || [])];
  const ids = new Set();
  const slugs = new Set();
  const fail = (message) => errors.push(message);

  if (ticino?._pharmacyCount !== (ticino?.pharmacies || []).length) {
    fail(`Ticino snapshot _pharmacyCount ${(ticino?._pharmacyCount ?? '<missing>')} does not match ${(ticino?.pharmacies || []).length} records`);
  }
  if (italy?._pharmacyCount !== (italy?.pharmacies || []).length) {
    fail(`Italian snapshot _pharmacyCount ${(italy?._pharmacyCount ?? '<missing>')} does not match ${(italy?.pharmacies || []).length} records`);
  }
  if ((ticino?.pharmacies || []).length < BORDER_MINIMUMS.ticino) fail(`Ticino snapshot has only ${(ticino?.pharmacies || []).length} records (minimum ${BORDER_MINIMUMS.ticino})`);
  if ((italy?.pharmacies || []).length < BORDER_MINIMUMS.italy) fail(`Italian snapshot has only ${(italy?.pharmacies || []).length} records (minimum ${BORDER_MINIMUMS.italy})`);
  for (const province of PROVINCES) {
    const count = (italy?.pharmacies || []).filter((pharmacy) => pharmacy.province === province).length;
    const minimum = BORDER_MINIMUMS.italyByProvince[province];
    if (count < minimum) fail(`Italian snapshot has only ${count} records for ${province} (minimum ${minimum})`);
  }

  for (const pharmacy of all) {
    const label = pharmacy?.id || pharmacy?.name || '<unknown>';
    for (const field of ['id', 'name', 'slug', 'address', 'postalCode', 'city', 'country', 'sourceUrl', 'lastVerifiedAt']) {
      if (typeof pharmacy?.[field] !== 'string' || pharmacy[field].trim() === '') fail(`${label}: missing ${field}`);
    }
    if (pharmacy.country === 'IT' && (typeof pharmacy.ministryId !== 'string' || pharmacy.ministryId.trim() === '')) {
      fail(`${label}: missing ministryId`);
    }
    if (ids.has(pharmacy.id)) fail(`${label}: duplicate id`);
    if (slugs.has(pharmacy.slug)) fail(`${label}: duplicate slug`);
    ids.add(pharmacy.id);
    slugs.add(pharmacy.slug);
    if (!COUNTRIES.has(pharmacy.country)) fail(`${label}: unsupported country ${pharmacy.country}`);
    if (pharmacy.country === 'CH' && pharmacy.canton !== 'Ticino') fail(`${label}: non-Ticino Swiss record`);
    if (pharmacy.country === 'IT' && !PROVINCES.has(pharmacy.province)) fail(`${label}: Italian record outside CO/VA/VB`);
    if (!Number.isFinite(Date.parse(pharmacy.lastVerifiedAt))) fail(`${label}: invalid lastVerifiedAt`);
    if (pharmacy.website) {
      try {
        if (new URL(pharmacy.website).protocol !== 'https:') fail(`${label}: website is not HTTPS`);
      } catch {
        fail(`${label}: website is invalid`);
      }
    }

    for (const [field, source] of Object.entries(pharmacy.fieldSources || {})) {
      if (!source || typeof source.url !== 'string' || !source.url.trim()) fail(`${label}: ${field} source has no URL`);
      if (source?.url) {
        try {
          if (new URL(source.url).protocol !== 'https:') fail(`${label}: ${field} source URL is not HTTPS`);
        } catch {
          fail(`${label}: ${field} source URL is invalid`);
        }
      }
      if (!Number.isFinite(Date.parse(source.checkedAt))) fail(`${label}: ${field} source has invalid checkedAt`);
      if (source.license?.includes('ODbL') && source.sourceType !== 'directory') fail(`${label}: ODbL source for ${field} is not marked directory`);
      if (OPTIONAL_FIELDS.has(field) && source.sourceType === 'directory' && !/ODbL/i.test(source.license || '')) fail(`${label}: directory source for ${field} has no ODbL licence`);
    }
    for (const [field, status] of Object.entries(pharmacy.dataAvailability || {})) {
      if (!FIELD_STATUSES.has(status)) fail(`${label}: invalid availability status for ${field}`);
    }
    if (JSON.stringify(pharmacy).match(/farmacia-aperta|federfarma/i)) fail(`${label}: prohibited Farmacia Aperta/Federfarma source text`);
  }

  const swissIds = new Set((ticino?.pharmacies || []).map((pharmacy) => pharmacy.id));
  for (const duty of duties?.duties || []) {
    if (!swissIds.has(duty.pharmacyId)) fail(`duty ${duty.id || '<unknown>'}: unresolved pharmacyId ${duty.pharmacyId}`);
  }
  return errors;
}

/** Ogni slug ticinese ritirato resta raggiungibile, oppure dice perche' no. */
export function validateRetiredTicinoSlugs(registry, ticino) {
  if (!Array.isArray(registry?.retired)) return ['Retired Ticino slug registry is missing its entries'];
  const canonical = new Map((ticino?.pharmacies || []).map((pharmacy) => [pharmacy.slug, pharmacy.id]));
  const aliases = (ticino?.pharmacies || []).flatMap((pharmacy) => (pharmacy.urlAliases || [])
    .filter((alias) => alias.country === 'CH').map((alias) => ({ slug: alias.slug, id: pharmacy.id })));
  const reachable = new Set([...canonical.keys(), ...aliases.map(({ slug }) => slug)]);
  return [
    ...registry.retired
      .filter(({ slug, unresolved }) => !reachable.has(slug) && !String(unresolved || '').trim())
      .map(({ slug }) => `retired slug ${slug}: neither canonical, nor alias, nor explained`),
    ...aliases
      .filter(({ slug, id }) => canonical.has(slug) && canonical.get(slug) !== id)
      .map(({ slug, id }) => `${id}: alias ${slug} is the canonical slug of ${canonical.get(slug)}`),
  ];
}

export function main() {
  try {
    const errors = [
      ...validateBorderSources(readJson(SOURCES_PATH)),
      ...validateBorderEnrichment({
        ticino: readJson(TICINO_PATH),
        italy: readJson(ITALY_PATH),
        config: readJson(ENRICHMENT_SOURCES_PATH),
        enrichment: readJson(ENRICHMENT_PATH),
      }),
      ...validateBorderSnapshot({
        ticino: readJson(TICINO_PATH),
        italy: readJson(ITALY_PATH),
        duties: readJson(DUTIES_PATH),
        status: readJson(DUTIES_STATUS_PATH),
        verifyRelease: true,
      }),
      ...validateRetiredTicinoSlugs(readJson(TICINO_RETIRED_PATH), readJson(TICINO_PATH)),
    ];
    assert(errors.length === 0, errors.join('\n'));
    const ticino = readJson(TICINO_PATH);
    const italy = readJson(ITALY_PATH);
    console.log(`[pharmacy-border-health] OK — Ticino ${ticino.pharmacies.length}; Italy CO/VA/VB ${italy.pharmacies.length}`);
    return 0;
  } catch (error) {
    console.error(`[pharmacy-border-health] FAIL\n${error?.message || error}`);
    return 1;
  }
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) process.exitCode = main();
