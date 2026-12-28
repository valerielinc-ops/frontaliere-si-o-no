import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from './config.mjs';
import { knownStaffingBrandAlias, staffingAliasMatchesEmployer } from '../staffing-brand-aliases.mjs';

/**
 * The checked-in registry is deliberately curated, not a claim that it is the
 * complete SECO register.  A non-match is therefore a residual `direct`
 * classification, and the result keeps its confidence/reason so reports do
 * not present that residual as an independently verified legal status.
 */
export const STAFFING_CLASSIFIER_VERSION = 2;
export const STAFFING_REGISTRY_RELATIVE_PATH = 'seco-staffing-registry.json';
export const STAFFING_REGISTRY_PATH = path.join(DATA_ROOT, STAFFING_REGISTRY_RELATIVE_PATH);

const STRONG_STAFFING_TERMS = Object.freeze([
  'agence', 'agenzia', 'agentur', 'agency',
  'human resource', 'human resources', 'personaldienst', 'personalberatung',
  'personalvermittlung', 'personnel', 'placement', 'recruit', 'recrut',
  'ressources humaines', 'staffing', 'temporar', 'temporaire', 'interim',
  'emploi', 'emplois', 'personal',
]);

const MEDIUM_STAFFING_TERMS = new Set(['job', 'jobs', 'talent', 'team', 'work']);

const LEGAL_FORM_TOKENS = new Set([
  'ag', 'gmbh', 'inc', 'llc', 'ltd', 'sa', 'sagl', 'sarl', 'sasu', 'spa', 'srl',
  'limited', 'societa', 'societe', 'company', 'co', 'cie',
]);
const GEOGRAPHY_TOKENS = new Set([
  'ch', 'schweiz', 'swiss', 'switzerland', 'suisse', 'svizzera', 'ticino',
]);

function tokenize(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function meaningfulTokens(value) {
  return tokenize(value).filter((token) => !LEGAL_FORM_TOKENS.has(token) && !GEOGRAPHY_TOKENS.has(token));
}

function compactTokens(value) {
  return meaningfulTokens(value).join(' ');
}

function unique(values) {
  return [...new Set(values.map((value) => String(value || '').trim()).filter(Boolean))];
}

/**
 * Build aliases from the registry row, while retaining an explicit `aliases`
 * field if the registry grows one later.  The first meaningful token is the
 * important brand bridge: `Adecco Resources SA` must match SECO's `Adecco`.
 */
export function staffingAgencyAliases(agency = {}) {
  const rawName = String(agency?.name || '').trim();
  const tokens = meaningfulTokens(rawName);
  const explicit = Array.isArray(agency?.aliases) ? agency.aliases : [];
  const prefixes = [];
  for (let length = tokens.length; length >= 1; length -= 1) {
    prefixes.push(tokens.slice(0, length).join(' '));
  }
  return unique([
    compactTokens(rawName),
    ...prefixes,
    ...explicit.map(compactTokens),
  ]).filter((alias) => alias.length >= 3);
}

function normalizedRegistry(document, registryPath) {
  if (!document || !Array.isArray(document.agencies)) {
    return {
      available: false,
      malformed: true,
      path: registryPath,
      agencies: [],
      fetchedAt: null,
      curated: false,
    };
  }
  return {
    available: true,
    malformed: false,
    path: registryPath,
    agencies: document.agencies
      .filter((agency) => agency && typeof agency === 'object' && String(agency.name || '').trim())
      .map((agency) => ({
        ...agency,
        aliases: staffingAgencyAliases(agency),
      })),
    fetchedAt: document.fetchedAt || null,
    curated: document.curated === true,
    source: document.source || null,
    sourceLabel: document.sourceLabel || null,
  };
}

/**
 * Read the registry's actual shape (`{ agencies: [...] }`). A missing file is
 * an unknown classification, never permission to call every employer direct.
 */
export function loadStaffingRegistry(registryPath = STAFFING_REGISTRY_PATH) {
  let document;
  try {
    document = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      return {
        available: false,
        malformed: true,
        path: registryPath,
        agencies: [],
        fetchedAt: null,
        curated: false,
        missing: false,
      };
    }
    return {
      available: false,
      malformed: false,
      path: registryPath,
      agencies: [],
      fetchedAt: null,
      curated: false,
      missing: true,
    };
  }
  return normalizedRegistry(document, registryPath);
}

function firstKnownBrandAlias(employerName, employerTokens) {
  return knownStaffingBrandAlias(employerName, employerTokens);
}

function staffingEvidence(employerName, context = {}) {
  const tokens = meaningfulTokens(employerName);
  const normalized = tokens.join(' ');
  const offerCount = Math.max(
    0,
    Number(context.offerCount ?? context.adCount ?? context.officialOffers ?? 0) || 0,
  );
  const cantons = Array.isArray(context.cantons)
    ? unique(context.cantons.map((canton) => String(canton).toUpperCase()))
    : [];
  const cantonCount = Math.max(
    cantons.length,
    Number(context.cantonCount ?? 0) || 0,
  );
  const undisclosedCount = Math.max(
    0,
    Number(context.undisclosedCount ?? 0) || 0,
    context.employerDisclosed === false ? 1 : 0,
  );
  const strongTerms = STRONG_STAFFING_TERMS.filter((term) => normalized.includes(term));
  const mediumTerms = tokens.filter((token) => MEDIUM_STAFFING_TERMS.has(token));
  const crossCantonHighVolume = cantonCount >= 3 && offerCount >= 12;
  const undisclosedAcrossCantons = undisclosedCount > 0 && cantonCount >= 2;
  const mediumAcrossCantons = mediumTerms.length > 0 && cantonCount >= 2 && offerCount >= 8;
  return {
    offerCount,
    cantonCount,
    undisclosedCount,
    strongTerms,
    mediumTerms,
    crossCantonHighVolume,
    undisclosedAcrossCantons,
    mediumAcrossCantons,
  };
}

/**
 * Classify one SECO employer name against a normalized registry.
 *
 * @param {string} employerName
 * @param {ReturnType<typeof loadStaffingRegistry>} [registry]
 * @param {{ offerCount?: number, adCount?: number, officialOffers?: number, cantonCount?: number, cantons?: string[], employerDisclosed?: boolean, undisclosedCount?: number }} [context]
 */
export function classifyStaffingEmployer(employerName, registry = loadStaffingRegistry(), context = {}) {
  const name = String(employerName || '').trim();
  const employerTokens = meaningfulTokens(name);
  const evidence = staffingEvidence(name, context);
  const base = {
    classifierVersion: STAFFING_CLASSIFIER_VERSION,
    employerName: name,
    registryPath: registry?.path || STAFFING_REGISTRY_PATH,
    registryAvailable: registry?.available === true,
    registryCurated: registry?.curated === true,
  };
  if (!employerTokens.length) {
    return { ...base, classification: 'unknown', confidence: 'missing-employer-name', reason: 'missing-employer-name' };
  }
  if (!registry?.available) {
    return {
      ...base,
      classification: 'unknown',
      confidence: registry?.malformed ? 'malformed-registry' : 'registry-unavailable',
      reason: registry?.missing ? 'registry-missing' : 'registry-unavailable',
      evidence,
    };
  }

  for (const agency of registry.agencies) {
    const matchedAlias = agency.aliases.find((alias) => staffingAliasMatchesEmployer(alias, employerTokens));
    if (!matchedAlias) continue;
    return {
      ...base,
      classification: 'agency',
      confidence: 'registry-alias',
      reason: 'matched-registry-agency',
      matchedAgency: agency.name,
      matchedAlias,
      agencyType: agency.type || null,
      evidence,
    };
  }

  const matchedBrand = firstKnownBrandAlias(name, employerTokens);
  if (matchedBrand) {
    return {
      ...base,
      classification: 'agency',
      confidence: 'known-brand-signal',
      reason: 'matched-staffing-brand-signal',
      matchedAgency: null,
      matchedAlias: matchedBrand,
      agencyType: 'heuristic-staffing-signal',
      evidence,
    };
  }

  if (evidence.strongTerms.length) {
    return {
      ...base,
      classification: 'agency',
      confidence: 'name-signal',
      reason: 'matched-staffing-name-signal',
      matchedAgency: null,
      matchedAlias: null,
      agencyType: 'heuristic-staffing-signal',
      evidence,
    };
  }

  if (evidence.crossCantonHighVolume || evidence.undisclosedAcrossCantons || evidence.mediumAcrossCantons) {
    return {
      ...base,
      classification: 'agency',
      confidence: evidence.undisclosedAcrossCantons
        ? 'undisclosed-and-cross-canton-signal'
        : evidence.crossCantonHighVolume
          ? 'volume-and-cross-canton-signal'
          : 'name-and-cross-canton-signal',
      reason: 'matched-staffing-behavior-signal',
      matchedAgency: null,
      matchedAlias: null,
      agencyType: 'heuristic-staffing-signal',
      evidence,
    };
  }

  return {
    ...base,
    classification: 'direct',
    confidence: registry.curated ? 'curated-registry-and-signal-residual' : 'registry-and-signal-residual',
    reason: 'not-matched-in-registry-or-staffing-signals',
    matchedAgency: null,
    matchedAlias: null,
    agencyType: null,
    evidence,
  };
}
