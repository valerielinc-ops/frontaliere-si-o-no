import {
  jobDetailOwnershipPathsFor,
  jobDetailOwnershipRouteClaimsFor,
  normalizeServedPath,
} from './published-slug-stability.mjs';

/**
 * Resolve the canton that owned one archived route.
 *
 * The archive's top-level `canton` describes the current content winner. A
 * historical alias can have been served under another canton, so transferred
 * aliases carry an exact per-locale slug → canton map. The top-level value is
 * the backward-compatible fallback for rows written before that map existed.
 *
 * `routeClaims`, when given, is what `jobDetailOwnershipRouteClaimsFor(entry,
 * { expired: true })` returns, or any subset that keeps every claim of `slug`.
 * Deriving them costs every locale × alias route of the entry: a caller that
 * resolves many routes of one entry passes them instead of paying it per call.
 */
export function resolveExpiredRouteCanton(entry, locale, slug, path = null, routeClaims = null) {
  const normalizePath = (value) => String(value ?? '').trim().replace(/^\/+|\/+$/g, '');
  const explicitClaims = (routeClaims ?? jobDetailOwnershipRouteClaimsFor(entry, { expired: true }))
    .filter((claim) => claim.routeOwner === true && claim.locale === locale && claim.slug === slug);
  if (explicitClaims.some((claim) => !claim.resolved || !claim.path || !claim.canton)) return undefined;
  const matchingExplicit = path == null
    ? []
    : explicitClaims.filter((claim) => normalizePath(claim.path) === normalizePath(path));
  if (matchingExplicit.length > 1) return undefined;
  if (matchingExplicit.length === 1) return matchingExplicit[0].canton;
  if (path == null && explicitClaims.length > 0) return undefined;
  if (path != null) {
    const standard = jobDetailOwnershipPathsFor(locale, slug, entry, { expired: true });
    if (!standard?.paths.some((candidate) => normalizePath(candidate) === normalizePath(path))) return undefined;
  }
  let value = entry?.canton;
  if (entry && Object.hasOwn(entry, 'previousSlugCantonByLocale')
    && entry.previousSlugCantonByLocale !== undefined) {
    const byLocale = entry.previousSlugCantonByLocale;
    if (!byLocale || typeof byLocale !== 'object' || Array.isArray(byLocale)) return undefined;
    if (Object.hasOwn(byLocale, locale)) {
      const bySlug = byLocale[locale];
      if (!bySlug || typeof bySlug !== 'object' || Array.isArray(bySlug)) return undefined;
      if (Object.hasOwn(bySlug, slug)) {
        const mapped = bySlug[slug];
        if (typeof mapped !== 'string' || !mapped.trim()) return undefined;
        value = mapped;
      }
    }
  }
  const normalized = String(value || '').trim().toUpperCase();
  return normalized || undefined;
}

/**
 * Resolve the single canonical claim for an archived locale+slug pair.
 * Explicit routeOwners may preserve additional emitted paths (for example an
 * Italian legacy-TI mirror); they do not make the canonical path ambiguous.
 * If the canonical claim is missing, unresolved, or duplicated, callers must
 * keep the route unknown instead of choosing an explicit mirror by order.
 * `routeClaims` has the same meaning as in resolveExpiredRouteCanton.
 */
export function resolveExpiredCanonicalRouteClaim(entry, locale, slug, routeClaims = null) {
  const claims = (routeClaims ?? jobDetailOwnershipRouteClaimsFor(entry, { expired: true }))
    .filter((claim) => claim.locale === locale && claim.slug === slug);
  if (claims.length === 0) return { kind: 'missing' };
  if (claims.some((claim) => !claim.resolved)) return { kind: 'unknown' };
  const canonicalClaims = claims.filter((claim) => claim.routeOwner !== true);
  if (canonicalClaims.length > 1) return { kind: 'unknown' };
  let claim = canonicalClaims[0];
  if (!claim) {
    // Some active Italian master slugs are emitted only through explicit
    // routeOwners after archival: the localized slug remains the record's
    // ordinary claim, while the master slug has a canton path and a legacy-TI
    // mirror. An explicit claim can serve as the canonical claim only when it
    // exactly matches the one path derived from this record's own canton
    // evidence. Other explicit routes remain additional paths, and ambiguity
    // or missing canton evidence stays unknown.
    const standard = jobDetailOwnershipPathsFor(locale, slug, entry, { expired: true });
    if (!standard || standard.paths.length !== 1) return { kind: 'unknown' };
    const normalizedPath = normalizeServedPath(standard.paths[0]);
    const exactOwners = claims.filter((candidate) => candidate.routeOwner === true
      && candidate.resolved
      && normalizeServedPath(candidate.path) === normalizedPath
      && candidate.canton === standard.canton);
    if (exactOwners.length !== 1) return { kind: 'unknown' };
    [claim] = exactOwners;
  }
  if (!claim.path || !claim.canton) return { kind: 'unknown' };
  return { kind: 'resolved', locale, slug, path: claim.path, canton: claim.canton };
}

export function setExpiredRouteCanton(entry, locale, slug, canton) {
  if (!entry || typeof entry !== 'object' || !locale || !slug) return false;
  const normalized = String(canton || '').trim().toUpperCase();
  if (!normalized) return false;
  if (!entry.previousSlugCantonByLocale
    || typeof entry.previousSlugCantonByLocale !== 'object'
    || Array.isArray(entry.previousSlugCantonByLocale)) {
    entry.previousSlugCantonByLocale = {};
  }
  const bySlug = entry.previousSlugCantonByLocale[locale];
  if (!bySlug || typeof bySlug !== 'object' || Array.isArray(bySlug)) {
    entry.previousSlugCantonByLocale[locale] = {};
  }
  if (entry.previousSlugCantonByLocale[locale][slug] === normalized) return false;
  entry.previousSlugCantonByLocale[locale][slug] = normalized;
  return true;
}

export function moveExpiredRouteCanton(entry, locale, fromSlug, toSlug, { path = null } = {}) {
  if (!entry || typeof entry !== 'object' || !locale || !fromSlug || !toSlug) return false;
  if (path != null) {
    const renamedPath = `${String(path).slice(0, -String(fromSlug).length)}${toSlug}`;
    const explicit = Array.isArray(entry.routeOwners)
      ? entry.routeOwners.some((owner) => owner?.locale === locale
        && owner?.slug === toSlug
        && String(owner?.path ?? '').replace(/^\/+|\/+$/g, '')
          === renamedPath.replace(/^\/+|\/+$/g, '')
        && typeof owner?.canton === 'string' && owner.canton.trim())
      : false;
    if (explicit) return true;
  }
  const canton = resolveExpiredRouteCanton(entry, locale, fromSlug, path);
  const changed = setExpiredRouteCanton(entry, locale, toSlug, canton);
  const bySlug = entry.previousSlugCantonByLocale?.[locale];
  if (bySlug && typeof bySlug === 'object' && !Array.isArray(bySlug)
    && Object.prototype.hasOwnProperty.call(bySlug, fromSlug)) {
    delete bySlug[fromSlug];
    if (Object.keys(bySlug).length === 0) delete entry.previousSlugCantonByLocale[locale];
    if (Object.keys(entry.previousSlugCantonByLocale).length === 0) {
      delete entry.previousSlugCantonByLocale;
    }
    return true;
  }
  return changed;
}
