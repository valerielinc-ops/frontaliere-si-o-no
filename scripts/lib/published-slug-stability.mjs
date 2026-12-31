/**
 * Stability of a job's published per-locale slug.
 *
 * Rule (SEO, ratified 2026-11-13): once a job's slug for a locale has been
 * served, that slug stays canonical. A writer may replace it only when
 *
 *   - the slot is empty, or
 *   - the slug was never served (no canonical URL with it ever reached a
 *     sitemap — `data/url-first-seen.json` — or the job is still held out of
 *     publication for translation), or
 *   - the job's IDENTITY no longer matches the slug: the slug carries neither
 *     the job's company nor its location any more (a real relocation, a
 *     declared brand relabel, a legacy slug without the company/location tail).
 *
 * A different TITLE is not an identity change. Title-derived rules — re-derive
 * when the slug no longer encodes the current title, fall back to the
 * employer's title when a translation drops words (`localeTitleDropsSourceWords`),
 * translate a slug that still copies another locale — apply to NEW slugs only.
 * The title a page shows may keep following its own quality rules
 * (`localizedJobDisplayTitle`); the URL does not.
 *
 * Why: `hardenJobLocaleFields` runs at deploy on `data/jobs.json` and re-derived
 * the source-locale slug from the current title whenever the slug no longer
 * matched it. The slice kept the indexed slug, the build published another
 * one, and the indexed URL became a noindex bridge (cippatrasporti-c38396f76831:
 * `servizio-clienti-transport-specialista-cippa-trasporti-sa-chiasso`, canonical
 * since 2026-09-02, 425 GSC impressions in 28 days, replaced by the
 * title-derived `customer-service-transport-specialist-cippa-trasporti-sa-chiasso`).
 *
 * Why the served-URL ledger and not the slice alone: on 2026-11-13 the same
 * deploy-time pass served a title-derived slug instead of the slice's for 3,286
 * locale slots, and for 2,516 of them the slice slug never reached a sitemap
 * while the derived one did (137 of those derived URLs have GSC impressions,
 * against 9 slice slugs). The slug that was SERVED is the published one; the
 * slice value is only the published one when it was served. Without the ledger
 * (a checkout that excludes it) the rule falls back to "slice slug present =
 * published", which is the conservative reading for the slice writers.
 *
 * Explicit slug DEFECT repairs (German/French trade words in an Italian slug,
 * boilerplate, garbled registry pin, low-quality or federal-placeholder slugs)
 * and the immutable slug-registry pin are not title re-derivations: callers
 * keep them outside this gate.
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonFile } from './read-large-json.mjs';
import { JOB_BOARD_COMPANY_HUB_PATH_RX } from './jobBoardCompanyHubPath.mjs';
import { slugify, slugTokenSet } from './regenerate-slugs-helpers.mjs';
import {
  activeJobEmittedRouteSlugsForLocale,
  activeJobPersistedSlugForLocale,
} from './active-job-route-slug.mjs';
import { introducesOffensiveTerm, jobOffensiveSourceTitle } from './offensive-term-guard.mjs';
import { slugHasPlaceholderArtifact } from './placeholder-artifact.mjs';
import {
  URL_FIRST_SEEN_PREVIOUS_BUILD_FILE,
  loadFirstSeen,
  readPreviousBuildPages,
  urlFirstSeenStorePaths,
} from './url-first-seen-store.mjs';
import {
  TRANSLATION_HOLD_RELEASED_FIELD,
  isHeldFromPublication,
} from './translation-publication-hold.mjs';

const DEFAULT_LEDGER_STORE = urlFirstSeenStorePaths(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'),
);
const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'data');
let jobBoardDetailPathMatcher;
let jobBoardDetailPathCore;

// This module is also imported by slug writers in script-only checkouts that
// omit build-plugins/ and the canton data. The detail-path core imports the
// shared canton resolver, so defer loading it until a present served-URL
// ledger actually needs route classification.
function getJobBoardDetailPathCore() {
  if (!jobBoardDetailPathCore) {
    jobBoardDetailPathCore = createRequire(import.meta.url)('./job-board-detail-path-core.mjs');
  }
  return jobBoardDetailPathCore;
}

function getJobBoardDetailPathMatcher() {
  if (!jobBoardDetailPathMatcher) {
    const { createJobBoardDetailPathMatcher } = getJobBoardDetailPathCore();
    jobBoardDetailPathMatcher = createJobBoardDetailPathMatcher({
      cantonSlugFile: readJsonFile(path.join(DATA_DIR, 'canton-url-slugs.json')),
      municipalitiesFile: readJsonFile(path.join(DATA_DIR, 'canton-municipalities.json')),
    });
  }
  return jobBoardDetailPathMatcher;
}

/**
 * An agency job held for translation is not published, and translate-pending
 * releases it (`release-translation-holds.mjs`) in the step right before it
 * regenerates the locale slugs: its slug is first published by that commit.
 * Six hours cover the release → regeneration window of one run and no more.
 */
export const RELEASED_HOLD_SLUG_WINDOW_MS = 6 * 60 * 60 * 1000;

function identityTokens(value) {
  return slugTokenSet(slugify(String(value || '')));
}

/**
 * Match the pathname form written by refresh-url-first-seen: leading slash,
 * no trailing slash. Keep case and locale prefixes exact so aliases cannot
 * stand in for a renderer-generated canonical path.
 *
 * @param {string} urlPath
 * @returns {string}
 */
export function normalizeServedPath(urlPath) {
  let clean = String(urlPath || '').trim();
  if (!clean.startsWith('/')) clean = `/${clean}`;
  clean = clean.replace(/\/index\.html$/, '').replace(/\/+$/, '');
  return clean || '/';
}

// Loaded on first use, like the ledger: the slug writers that import this
// module also run from script-only sandboxes and sparse checkouts that carry
// neither build-plugins/ nor the canton data, and only a lookup needs them.
let routeResolvers = null;
function cantonResolvers() {
  if (!routeResolvers) {
    const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'data');
    const { SECTION_LEGACY_TI, createCantonResolvers } = createRequire(import.meta.url)('../../build-plugins/shared/cantonResolvers.mjs');
    routeResolvers = {
      SECTION_LEGACY_TI,
      ...createCantonResolvers({
        cantonSlugFile: JSON.parse(fs.readFileSync(path.join(dataDir, 'canton-url-slugs.json'), 'utf8')),
        municipalitiesFile: JSON.parse(fs.readFileSync(path.join(dataDir, 'canton-municipalities.json'), 'utf8')),
      }),
    };
  }
  return routeResolvers;
}

function normalizeCanonicalSlug(slug) {
  if (typeof slug === 'string' && !slug.includes('/')) return slug.trim();
  return String(slug ?? '').trim().replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
}

// The archive asks for one canton and section per route, millions of times, and
// the records name a few dozen cantons.
const knownCantons = new Map();
/** `resolveKnownJobCanton` for a canton written in a record. */
function knownCanton(explicit) {
  let canton = knownCantons.get(explicit);
  if (canton === undefined) {
    canton = cantonResolvers().resolveKnownJobCanton({ canton: explicit });
    knownCantons.set(explicit, canton);
  }
  return canton;
}

const sectionRoots = new Map();
/** `/<section>/` of a canton, with the locale prefix. */
function sectionRoot(locale, canton) {
  const key = `${locale}:${canton}`;
  let root = sectionRoots.get(key);
  if (root === undefined) {
    root = `/${locale === 'it' ? '' : `${locale}/`}${cantonResolvers().resolveCantonSection(locale, canton)}/`;
    sectionRoots.set(key, root);
  }
  return root;
}

/** The paths of `jobDetailPathsFor` once the canton is resolved. */
function detailPathsInCanton(locale, slug, canton, masterSlug) {
  const clean = normalizeCanonicalSlug(slug);
  if (!clean) return [];
  // `clean` has no slash at either end: this is already a served path.
  const paths = [`${sectionRoot(locale, canton)}${clean}`];
  // jobsSeoPagesPlugin emits this compatibility route only for the active IT
  // master slug of a non-TI job. The canonical renderer path remains the
  // canton-specific path above.
  if (locale === 'it' && canton !== 'TI' && normalizeCanonicalSlug(masterSlug) === clean) {
    const legacyPath = `/${cantonResolvers().SECTION_LEGACY_TI.it}/${clean}`;
    if (legacyPath !== paths[0]) paths.push(legacyPath);
  }
  return paths;
}

/**
 * The canonical detail paths a build serves for `job` in `locale` with
 * `slug`: the job's canton section — the formula of
 * `buildCanonicalJobDetailPath` (build-plugins/shared/jobDetailPath.ts, TS-only,
 * so mirrored here with the same `resolveJobCanton` + `resolveCantonSection`
 * resolvers). The only additional path is the Italian legacy-TI active-job
 * bridge emitted for a non-TI job when its slug equals `job.slug`; other
 * locale mirrors are not part of the active canonical-path contract. Detail
 * routes are always `/[locale/]<section>/<slug>/`: there is no city-nested
 * detail route. Exact paths ensure a different section, hub, company page,
 * pagination or article that shares only the last segment never counts.
 *
 * @param {string} locale
 * @param {string} slug
 * @param {object | null} job
 * @returns {string[]}
 */
export function jobDetailPathsFor(locale, slug, job = null) {
  if (!job || typeof job !== 'object' || !['it', 'en', 'de', 'fr'].includes(locale)) return [];
  if (!normalizeCanonicalSlug(slug)) return [];
  return detailPathsInCanton(locale, slug, cantonResolvers().resolveJobCanton(job), job.slug);
}

/**
 * Route paths whose canton ownership is supported by the record itself.
 * Unknown or invalid explicit canton values stay unresolved instead of being
 * replaced by the active renderer's TI/location fallback. Expired aliases may
 * carry a historical canton per locale and slug; an invalid mapped value is
 * unresolved and does not fall through to the row's current canton.
 *
 * Active rows model the paths emitted by the active-job renderer, including
 * only its Italian legacy-TI master-slug mirror. Expired rows model the exact
 * canton-qualified paths emitted by the expired-job renderer and never add an
 * active compatibility mirror.
 *
 * @param {string} locale
 * @param {string} slug
 * @param {object | null} job
 * @param {{ expired?: boolean }} [options]
 * @returns {{ canton: string, paths: string[] } | null}
 */
export function jobDetailOwnershipPathsFor(locale, slug, job = null, { expired = false } = {}) {
  if (!job || typeof job !== 'object' || !['it', 'en', 'de', 'fr'].includes(locale)) return null;

  const resolvers = cantonResolvers();
  const resolveOwnedCanton = (record) => {
    const explicit = record?.canton;
    if (typeof explicit !== 'string' || !explicit.trim()) return null;
    // Ownership evidence must be explicit. The active renderer can fall back
    // to location/TI, but an ownership check cannot claim that guessed route.
    return knownCanton(explicit);
  };
  let canton;
  if (expired) {
    if (Object.hasOwn(job, 'previousSlugCantonByLocale')
      && job.previousSlugCantonByLocale !== undefined) {
      const mappings = job.previousSlugCantonByLocale;
      if (!mappings || typeof mappings !== 'object' || Array.isArray(mappings)) return null;
      if (Object.hasOwn(mappings, locale)) {
        const mappedCantons = mappings[locale];
        if (!mappedCantons || typeof mappedCantons !== 'object' || Array.isArray(mappedCantons)) return null;
        if (Object.hasOwn(mappedCantons, slug)) {
          const mapped = mappedCantons[slug];
          if (typeof mapped !== 'string' || !mapped.trim()) return null;
          // A mapped alias canton is explicit route ownership: validate it alone.
          canton = knownCanton(mapped);
        } else {
          canton = resolveOwnedCanton(job);
        }
      } else {
        canton = resolveOwnedCanton(job);
      }
    } else {
      canton = resolveOwnedCanton(job);
    }
  } else {
    canton = resolveOwnedCanton(job);
  }

  if (!canton) return null;

  // The owned canton is a known code, so it resolves to itself and nothing else
  // of the record can change the section.
  const currentItalianSlug = job.slugByLocale?.it || job.slug;
  const masterItalianMirror = !expired && locale === 'it'
    && typeof job.slug === 'string' && job.slug === slug
    && typeof currentItalianSlug === 'string' && currentItalianSlug !== job.slug;
  if (masterItalianMirror) {
    const localeAliases = job.previousSlugsByLocale?.it;
    const attributedAliases = new Set(
      Object.values(job.previousSlugsByLocale || {})
        .filter(Array.isArray)
        .flat(),
    );
    const isActiveAlias = (Array.isArray(localeAliases) && localeAliases.includes(slug))
      || (Array.isArray(job.previousSlugs) && job.previousSlugs.includes(slug)
        && !attributedAliases.has(slug))
      // The renderer materializes the previous Italian master slug as an
      // alias when the localized Italian canonical differs, even if the raw
      // crawler row has not persisted it in previousSlugs yet.
      || masterItalianMirror;
    if (isActiveAlias) {
      const paths = detailPathsInCanton(locale, slug, canton, job.slug);
      return paths.length > 0 ? { canton, paths } : null;
    }
    if (canton === 'TI') return { canton, paths: [] };
    const { SECTION_LEGACY_TI } = resolvers;
    return {
      canton,
      paths: [normalizeServedPath(`/${SECTION_LEGACY_TI.it}/${normalizeCanonicalSlug(slug)}/`)],
    };
  }

  const paths = detailPathsInCanton(locale, slug, canton, expired ? undefined : job.slug);
  return paths.length > 0 ? { canton, paths } : null;
}

/** `COMPANY_ROUTE_PREFIX` of build-plugins/shared/cantonSection.ts (TS-only, parity in tests). */
const COMPANY_HUB_SLUG_PREFIX = { it: 'azienda-', en: 'company-', de: 'unternehmen-', fr: 'entreprise-' };

/**
 * The pages jobsSeoPagesPlugin also writes in the legacy Ticino section for
 * the previous slugs of an active job in another canton, in each slug's own
 * language (its `legacyTiMirror` bridges). They are kept out of the ownership
 * claims: many jobs share that section, so such a page proves that an address
 * still answers, never that this job owns it.
 *
 * @param {object | null} job an active job
 * @returns {string[]}
 */
export function activeLegacyTicinoAliasPathsFor(job) {
  if (!job || typeof job !== 'object' || typeof job.canton !== 'string' || !job.canton.trim()) return [];
  const canton = knownCanton(job.canton);
  if (!canton || canton === 'TI') return [];
  const aliasesOf = (locale) => {
    const aliases = job.previousSlugsByLocale?.[locale];
    return Array.isArray(aliases) ? aliases : [];
  };
  const locales = Object.keys(COMPANY_HUB_SLUG_PREFIX);
  const attributed = new Set(locales.flatMap(aliasesOf));
  const flat = (Array.isArray(job.previousSlugs) ? job.previousSlugs : []).filter((slug) => !attributed.has(slug));
  const paths = new Set();
  for (const locale of locales) {
    const current = activeJobPersistedSlugForLocale(job, locale);
    for (const slug of [...aliasesOf(locale), ...flat]) {
      if (typeof slug !== 'string' || slug === current || slug.startsWith(COMPANY_HUB_SLUG_PREFIX[locale])) continue;
      for (const routePath of detailPathsInCanton(locale, slug, 'TI')) paths.add(routePath);
    }
  }
  return [...paths];
}

export const EXPIRED_ROUTE_OWNER_FIELDS = [
  'routeOwnerLocale', 'routeOwnerSlug', 'routeOwnerPath', 'routeOwnerCanton',
];

/**
 * Read the canonical path-keyed owner list and migrate the former scalar shape
 * in memory. Writers persist only `routeOwners`; malformed legacy evidence is
 * returned explicitly so callers cannot silently drop an archived route.
 */
export function explicitExpiredRouteOwnersFor(job) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) {
    return { owners: [], invalid: [] };
  }
  const owners = [];
  const invalid = [];
  if (Object.hasOwn(job, 'routeOwners') && job.routeOwners !== undefined) {
    if (Array.isArray(job.routeOwners)) owners.push(...job.routeOwners);
    else invalid.push(job.routeOwners);
  }
  const hasLegacyRouteOwner = EXPIRED_ROUTE_OWNER_FIELDS.some((field) => Object.hasOwn(job, field));
  if (hasLegacyRouteOwner) {
    const legacy = {
      locale: job.routeOwnerLocale,
      slug: job.routeOwnerSlug,
      path: job.routeOwnerPath,
      canton: job.routeOwnerCanton,
    };
    if (EXPIRED_ROUTE_OWNER_FIELDS.every((field) => (
      typeof job[field] === 'string' && job[field].trim()
    ))) owners.push(legacy);
    else invalid.push(legacy);
  }

  const uniqueOwners = [];
  const byPath = new Map();
  for (const owner of owners) {
    if (!owner || typeof owner !== 'object' || Array.isArray(owner)
      || !['it', 'en', 'de', 'fr'].includes(owner.locale)
      || typeof owner.slug !== 'string' || !owner.slug.trim()
      || typeof owner.canton !== 'string' || !owner.canton.trim()
      || typeof owner.path !== 'string' || !owner.path.trim()) {
      invalid.push(owner);
      continue;
    }
    const normalized = { ...owner, path: normalizeServedPath(owner.path) };
    const prior = byPath.get(normalized.path);
    if (prior) {
      if (prior.locale !== normalized.locale || prior.slug !== normalized.slug || prior.canton !== normalized.canton) {
        invalid.push(normalized);
      }
      continue;
    }
    byPath.set(normalized.path, normalized);
    uniqueOwners.push(normalized);
  }
  return { owners: uniqueOwners, invalid };
}

/**
 * The route claims emitted for a complete active or expired job record.
 * Unknown route ownership is represented explicitly so callers can refuse a
 * write instead of silently dropping the route or using renderer fallbacks.
 *
 * @param {object | null} job
 * @param {{ expired?: boolean | null }} [options]
 * @returns {Array<{locale: string, slug: string, routeKey: string, path: string | null, canton: string | null, resolved: boolean, routeOwner?: boolean}>}
 */
export function jobDetailOwnershipRouteClaimsFor(job = null, { expired = null } = {}) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) return [];
  let isExpired = expired;
  if (isExpired === null) {
    if (Object.hasOwn(job, 'expiredAt')) isExpired = true;
    else if (Object.hasOwn(job, 'crawledAt') || Object.hasOwn(job, 'url')) isExpired = false;
  }

  const locales = ['it', 'en', 'de', 'fr'];
  const byLocale = job.previousSlugsByLocale;
  const attributed = new Set();
  for (const locale of locales) {
    const aliases = byLocale?.[locale];
    if (Array.isArray(aliases)) for (const slug of aliases) attributed.add(slug);
  }
  const flatAliases = Array.isArray(job.previousSlugs)
    ? job.previousSlugs.filter((slug) => !attributed.has(slug))
    : [];

  // One claim per (locale, slug, route): the slugs of a locale are a set, and so
  // are the paths of a slug.
  const recordClaims = [];
  for (const locale of locales) {
    const activeCurrentRoutes = isExpired === false
      ? activeJobEmittedRouteSlugsForLocale(job, locale)
      : [];
    const current = isExpired === false
      ? activeCurrentRoutes.find((route) => route.kind === 'canonical')?.slug || ''
      : job.slugByLocale?.[locale] || (locale === 'it' ? job.slug : '');
    const slugs = new Set(activeCurrentRoutes.map((route) => route.slug));
    if (isExpired !== false && typeof current === 'string' && current.trim()) slugs.add(current);
    // The active renderer falls back to the master and emits a distinct master
    // bridge in EN/DE/FR. Expired rows claim only their stored locale leaves;
    // live-only fallback and bridge paths survive expiry through exact
    // routeOwners captured when the archive entry is created.
    if (isExpired === false && locale === 'it' && typeof job.slug === 'string'
      && job.slug.trim() && current !== job.slug) {
      slugs.add(job.slug);
    }
    const localizedAliases = byLocale?.[locale];
    if (Array.isArray(localizedAliases)) {
      for (const slug of localizedAliases) if (typeof slug === 'string' && slug.trim()) slugs.add(slug);
    }
    for (const slug of flatAliases) if (typeof slug === 'string' && slug.trim()) slugs.add(slug);

    for (const slug of slugs) {
      const ownership = typeof isExpired === 'boolean'
        ? jobDetailOwnershipPathsFor(locale, slug, job, { expired: isExpired })
        : null;
      if (!ownership) {
        const routeKey = `unresolved:${JSON.stringify([locale, slug])}`;
        recordClaims.push({
          locale,
          slug,
          routeKey,
          path: null,
          canton: null,
          resolved: false,
        });
        continue;
      }
      // A known active Italian master slug for a TI posting does not have the
      // compatibility mirror. An empty path list means it is not emitted.
      for (const routePath of ownership.paths) {
        recordClaims.push({
          locale,
          slug,
          routeKey: routePath,
          path: routePath,
          canton: ownership.canton,
          resolved: true,
        });
      }
    }
  }
  if (isExpired !== true || !(Object.hasOwn(job, 'routeOwners')
    || EXPIRED_ROUTE_OWNER_FIELDS.some((field) => Object.hasOwn(job, field)))) return recordClaims;
  const claims = new Map(recordClaims.map((claim) => [
    `${claim.locale}\u0000${claim.slug}\u0000${claim.routeKey}`, claim,
  ]));
  const { owners: routeOwners, invalid } = explicitExpiredRouteOwnersFor(job);
  const addUnresolvedRouteOwner = (owner) => {
    const locale = ['it', 'en', 'de', 'fr'].includes(owner?.locale) ? owner.locale : 'it';
    const slug = typeof owner?.slug === 'string' && owner.slug.trim()
      ? owner.slug
      : String(job.slug || '').trim() || '__unresolved-route-owner__';
    const routeKey = `unresolved:${JSON.stringify([locale, slug])}`;
    claims.set(`${locale}\u0000${slug}\u0000${routeKey}`, {
      locale, slug, routeKey, path: null, canton: null, resolved: false, routeOwner: true,
    });
  };
  for (const owner of invalid) addUnresolvedRouteOwner(owner);
  for (const owner of routeOwners) {
      const locale = owner?.locale;
      const slug = owner?.slug;
      const routePath = owner?.path;
      const canton = knownCanton(owner.canton);
      const structurallyValid = ['it', 'en', 'de', 'fr'].includes(locale)
        && typeof slug === 'string' && slug.trim()
        && typeof routePath === 'string' && routePath.trim()
        && canton;
      const canonicalPath = structurallyValid
        ? normalizeServedPath(routePath)
        : null;
      const emittedPaths = structurallyValid
        ? detailPathsInCanton(locale, slug, canton, undefined)
        : [];
      if (!structurallyValid || !emittedPaths.includes(canonicalPath)) {
        addUnresolvedRouteOwner(owner);
        continue;
      }
      const key = `${locale}\u0000${slug}\u0000${canonicalPath}`;
      const prior = claims.get(key);
      if (prior && prior.canton !== canton) {
        addUnresolvedRouteOwner(owner);
      } else if (prior?.routeOwner === true) {
        // Repeated explicit evidence for the same exact route is idempotent.
      } else if (prior) {
        // Keep one claim per exact URL. The explicit owner upgrades this
        // exact canonical route's proof; canonical-route resolution accepts
        // it only when the path also matches the record-derived route.
        claims.set(key, { ...prior, routeOwner: true });
      } else {
        claims.set(key, {
          locale,
          slug,
          routeKey: canonicalPath,
          path: canonicalPath,
          canton,
          resolved: true,
          routeOwner: true,
        });
      }
  }
  return [...claims.values()];
}

/**
 * Preserve exact routes emitted by the active renderer when the posting is archived.
 * The expired renderer does not implicitly emit the Italian master-slug bridge or
 * legacy-TI mirror, so each such URL needs an exact path and canton owner.
 * @param {object} expiredEntry
 * @param {object} activeJob
 * @returns {boolean} whether an owner was added
 */
export function preserveActiveRouteOwnersInExpiredEntry(expiredEntry, activeJob) {
  if (!expiredEntry || typeof expiredEntry !== 'object' || Array.isArray(expiredEntry)
    || !activeJob || typeof activeJob !== 'object' || Array.isArray(activeJob)) return false;
  const expiredClaims = jobDetailOwnershipRouteClaimsFor(expiredEntry, { expired: true });
  const expiredPaths = new Set(expiredClaims.filter((claim) => claim.resolved && claim.path).map((claim) => claim.path));
  const unresolvedKeys = new Set(expiredClaims.filter((claim) => !claim.resolved)
    .map((claim) => `${claim.locale}\u0000${claim.slug}`));
  const emittedClaims = jobDetailOwnershipRouteClaimsFor(activeJob, { expired: false });
  let owners = Array.isArray(expiredEntry.routeOwners) ? [...expiredEntry.routeOwners] : [];
  let changed = false;
  for (const claim of emittedClaims) {
    if (!claim.resolved || !claim.path || expiredPaths.has(claim.path)) continue;
    if (unresolvedKeys.has(`${claim.locale}\u0000${claim.slug}`)) {
      const error = new Error(`cannot preserve active route ${claim.path}: expired ownership is unresolved`);
      error.code = 'UNRESOLVED_ROUTE_OWNERSHIP';
      throw error;
    }
    const cantons = [claim.canton];
    if (claim.locale === 'it' && claim.slug === activeJob.slug && claim.canton !== 'TI') cantons.push('TI');
    let exactOwner;
    for (const canton of cantons) {
      if (typeof canton !== 'string' || !canton.trim()) continue;
      const candidateOwner = { locale: claim.locale, slug: claim.slug, path: claim.path, canton };
      const candidate = { ...expiredEntry, routeOwners: [...owners, candidateOwner] };
      if (jobDetailOwnershipRouteClaimsFor(candidate, { expired: true }).some((routeClaim) => (
        routeClaim.resolved && routeClaim.routeOwner === true
        && routeClaim.locale === claim.locale && routeClaim.slug === claim.slug
        && routeClaim.path === claim.path && routeClaim.canton === canton
      ))) {
        exactOwner = candidateOwner;
        break;
      }
    }
    if (!exactOwner) {
      const error = new Error(`active route ${claim.path} has no exact expired owner proof`);
      error.code = 'UNRESOLVED_ROUTE_OWNERSHIP';
      throw error;
    }
    const existing = owners.find((owner) => owner?.path === exactOwner.path);
    if (existing && (existing.locale !== exactOwner.locale || existing.slug !== exactOwner.slug
      || existing.canton !== exactOwner.canton)) {
      const error = new Error(`active route ${claim.path} conflicts with existing expired owner evidence`);
      error.code = 'UNRESOLVED_ROUTE_OWNERSHIP';
      throw error;
    }
    if (!existing) {
      owners.push(exactOwner);
      changed = true;
    }
    expiredPaths.add(claim.path);
  }
  if (changed) expiredEntry.routeOwners = owners;
  return changed;
}

/**
 * Whether two ownership claim sets conflict. A known claim conflicts only
 * when both records name the same emitted URL. If either canton is unknown,
 * equal locale+slug claims are ambiguous and must be held fail-closed.
 *
 * @param {Array<{locale: string, slug: string, path: string | null, resolved: boolean}>} leftClaims
 * @param {Array<{locale: string, slug: string, path: string | null, resolved: boolean}>} rightClaims
 */
export function jobDetailRouteClaimsOverlap(leftClaims = [], rightClaims = []) {
  for (const left of leftClaims) {
    for (const right of rightClaims) {
      if (left.resolved && right.resolved && left.path === right.path) return true;
      if ((!left.resolved || !right.resolved)
        && left.locale === right.locale && left.slug === right.slug) return true;
    }
  }
  return false;
}

/**
 * True when `key` (already normalized) is a job DETAIL route. The parser
 * validates the route shape, the company matcher rejects company pages and the
 * data-backed matcher rejects unknown sections and city hubs.
 *
 * @param {string} key
 * @returns {boolean}
 */
function isServedJobDetailPath(key) {
  const { parseJobBoardDetailPath } = getJobBoardDetailPathCore();
  return Boolean(parseJobBoardDetailPath(key))
    && !JOB_BOARD_COMPANY_HUB_PATH_RX.test(key.toLowerCase())
    && getJobBoardDetailPathMatcher()(key);
}

/**
 * Cheap proof that `normalizeServedPath(key) === key`, true for every key the
 * deploy writes. A false answer only means "normalize it and compare".
 */
function isPlainlyNormalized(key) {
  const last = key.charCodeAt(key.length - 1);
  return key.charCodeAt(0) === 47 /* / */
    && last > 32 && last < 127 && last !== 47
    && !key.endsWith('/index.html');
}

/**
 * The first-seen entries, readable only through job detail routes. The route
 * filter runs on the path being looked up, not on the whole ledger: a crawler
 * member asks for a few hundred paths, and classifying all 2.8 million entries
 * first took most of the 18-21 s CPU of its slug validation (2026-12-23).
 * The complete normalized path is the key, so lookups compare the route
 * emitted for this job.
 */
class ServedDetailLedger {
  #entries;

  /** @param {Map<string, string>} entries owned by this instance from here on */
  constructor(entries) {
    const unnormalized = [];
    for (const [key, date] of entries) {
      if (!isPlainlyNormalized(key) && normalizeServedPath(key) !== key) unnormalized.push([key, date]);
    }
    for (const [rawKey] of unnormalized) entries.delete(rawKey);
    for (const [rawKey, date] of unnormalized) {
      const key = normalizeServedPath(rawKey);
      const prev = entries.get(key);
      if (!prev || date < prev) entries.set(key, date);
    }
    this.#entries = entries;
  }

  /** First date `servedPath` was served, undefined when it never was or is not a job detail route. */
  get(servedPath) {
    const date = this.#entries.get(servedPath);
    return date !== undefined && isServedJobDetailPath(servedPath) ? date : undefined;
  }

  has(servedPath) {
    return this.get(servedPath) !== undefined;
  }
}

let ledgerCache = { path: null, index: undefined };

/**
 * Where the ledger lives for this call. `URL_FIRST_SEEN_PATH_OVERRIDE` points
 * tests at a fixture: a directory is read as a shard store, anything else as
 * the legacy single file.
 */
function ledgerLocation() {
  const override = process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
  if (!override) {
    return { key: DEFAULT_LEDGER_STORE.dir, dir: DEFAULT_LEDGER_STORE.dir, legacyFile: DEFAULT_LEDGER_STORE.legacyFile };
  }
  let isDirectory = false;
  try { isDirectory = fs.statSync(override).isDirectory(); } catch { /* absent: treated as a file path */ }
  return isDirectory
    ? { key: override, dir: override, legacyFile: null }
    : { key: override, dir: null, legacyFile: override };
}

/**
 * The served-URL ledger as normalized path → first date the URL reached a
 * sitemap. The ledger is `data/url-first-seen/<h>.json` (sharded: the single
 * file outgrew GitHub's 100 MB limit), written by every deploy
 * (`refresh-url-first-seen.mjs`) and monotonic; the legacy
 * `data/url-first-seen.json` is read only when there is no shard directory.
 * `URL_FIRST_SEEN_PATH_OVERRIDE` points tests at a fixture.
 *
 * A checkout without the ledger returns null and the callers fall back to the
 * conservative slice reading. A ledger that IS there but cannot be read as an
 * object throws: silently falling back there would flip thousands of served
 * slugs back to never-served slice values in one deploy (measured 2026-11-13:
 * 3,286 locale slots), which is worse than a failed step. That includes ONE
 * unreadable shard, which would flip its sixteenth of them.
 *
 * @returns {{ get(servedPath: string): string | undefined, has(servedPath: string): boolean } | null}
 */
export function loadServedSlugLedger() {
  const location = ledgerLocation();
  if (ledgerCache.path === location.key && ledgerCache.index !== undefined) return ledgerCache.index;
  const dirPresent = Boolean(location.dir)
    && Boolean(fs.statSync(location.dir, { throwIfNoEntry: false })?.isDirectory());
  const legacyPresent = Boolean(location.legacyFile) && fs.existsSync(location.legacyFile);
  if (!dirPresent && !legacyPresent) {
    ledgerCache = { path: location.key, index: null };
    return null;
  }
  let raw;
  try {
    // The legacy file is frozen (no writer since the shards landed) and every
    // deploy merges it into the shards, earliest date per path, so it cannot
    // add an entry or an earlier date to a complete directory (strict: a
    // missing shard still throws). It is parsed only when it is all there is.
    raw = loadFirstSeen({
      dir: location.dir,
      legacyFile: dirPresent ? null : location.legacyFile,
      strict: true,
    }).entries;
  } catch (error) {
    throw new Error(`[published-slug-stability] served-URL ledger ${location.key} is present but unreadable: ${error?.message || error}`);
  }
  // An empty present ledger is known to contain no served routes, so it needs
  // no route-core (which is absent from script-only sparse checkouts).
  //
  // During a deploy the pages of the previous build are published and not in
  // the ledger yet: a slug served for the first time by that build is served.
  if (dirPresent) {
    const previousBuildFile = path.join(path.dirname(location.dir), path.basename(URL_FIRST_SEEN_PREVIOUS_BUILD_FILE));
    for (const [key, date] of readPreviousBuildPages(previousBuildFile)) if (!raw.has(key)) raw.set(key, date);
  }
  const index = raw.size === 0 ? new Map() : new ServedDetailLedger(raw);
  ledgerCache = { path: location.key, index };
  return index;
}

/**
 * Whether one of the job's canonical `locale` detail URLs with `slug` was
 * ever served. null when the ledger is not available in this checkout.
 *
 * @param {string} locale
 * @param {string} slug
 * @param {object | null} [job]
 * @returns {boolean | null}
 */
export function slugWasServed(locale, slug, job = null) {
  const firstServedAt = slugFirstServedAt(locale, slug, job);
  if (firstServedAt === undefined) return null;
  return firstServedAt !== null;
}

/**
 * Earliest date on which one of the job's exact canonical detail paths was
 * served. `undefined` means the ledger is unavailable; `null` means the
 * ledger is present and none of the exact paths was served.
 *
 * Keeping those states distinct is required by the source-backed repair
 * writers: an absent ledger must stop the repair, while a present ledger may
 * prove that the slice slug was never public.
 *
 * @param {string} locale
 * @param {string} slug
 * @param {object | null} [job]
 * @returns {string | null | undefined}
 */
export function slugFirstServedAt(locale, slug, job = null) {
  const ledger = loadServedSlugLedger();
  if (!ledger) return undefined;
  let earliest = null;
  for (const detailPath of jobDetailPathsFor(locale, slug, job)) {
    const servedAt = ledger.get(detailPath);
    if (servedAt && (!earliest || String(servedAt) < earliest)) {
      earliest = String(servedAt);
    }
  }
  return earliest;
}

/**
 * True when `slug` still carries the identity of the job: at least one
 * company token (when the company has any) and at least one location token
 * (when the location has any). Tokens shorter than 3 chars and connectives are
 * ignored (`slugTokenSet`); location tokens shared with the company name count
 * for the location only, so "PUK Zürich" relabelled to "Psychiatrische
 * Universitätsklinik Zürich" in Zürich is an identity change.
 *
 * @param {string} slug
 * @param {{ company?: string, location?: string }} identity
 * @returns {boolean}
 */
export function publishedSlugKeepsIdentity(slug, { company = '', location = '' } = {}) {
  const clean = String(slug || '').trim();
  if (!clean) return false;
  const slugTokens = slugTokenSet(clean);
  const locationTokens = identityTokens(location);
  const companyTokens = new Set([...identityTokens(company)].filter((t) => !locationTokens.has(t)));
  if (companyTokens.size === 0 && locationTokens.size === 0) return false;
  const hasAny = (tokens) => tokens.size === 0 || [...tokens].some((t) => slugTokens.has(t));
  return hasAny(companyTokens) && hasAny(locationTokens);
}

/**
 * True when the job's slugs have not been served yet: it is held out of
 * publication for translation or — only for the translate-run regeneration
 * that follows `release-translation-holds.mjs` (`justReleased: true`) — it was
 * released from that hold moments ago. The deploy-time pass never gets the
 * release window: a slug it re-derived there would be served for six hours
 * and then flip back to the slice's.
 *
 * @param {object | null | undefined} job
 * @param {{ justReleased?: boolean, nowMs?: number }} [opts]
 * @returns {boolean}
 */
export function jobSlugsUnpublished(job, { justReleased = false, nowMs = Date.now() } = {}) {
  if (!job || typeof job !== 'object') return false;
  if (isHeldFromPublication(job)) return true;
  if (!justReleased) return false;
  const releasedAt = Date.parse(String(job[TRANSLATION_HOLD_RELEASED_FIELD] || ''));
  return Number.isFinite(releasedAt) && nowMs - releasedAt >= 0 && nowMs - releasedAt <= RELEASED_HOLD_SLUG_WINDOW_MS;
}

/**
 * Whether a writer may replace `currentSlug` with a title-derived slug.
 *
 * @param {string} currentSlug - the slug the locale has now ('' when missing)
 * @param {{ company?: string, location?: string }} identity
 * @param {{ job?: object | null, locale?: string, justReleased?: boolean, nowMs?: number }} [opts]
 * @returns {boolean}
 */
export function mayReplacePublishedSlug(
  currentSlug,
  identity = {},
  { job = null, locale = '', justReleased = false, nowMs } = {},
) {
  if (!String(currentSlug || '').trim()) return true;
  // The one exception to "a served slug stays canonical" (K7, offensive_repair):
  // a slug carrying an offensive term the employer's title lacks is replaced
  // even when it was served and indexed. Everything else stays frozen.
  if (job && locale && introducesOffensiveTerm(currentSlug, locale, jobOffensiveSourceTitle(job))) return true;
  // Same for a slug printed from a program value (`object-object`, `undefined`).
  if (job && slugHasPlaceholderArtifact(currentSlug, job)) return true;
  if (jobSlugsUnpublished(job, { justReleased, nowMs })) return true;
  if (locale && slugWasServed(locale, currentSlug, job) === false) return true;
  return !publishedSlugKeepsIdentity(currentSlug, identity);
}
