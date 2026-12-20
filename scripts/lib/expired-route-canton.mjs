import { jobDetailOwnershipPathsFor, jobDetailOwnershipRouteClaimsFor } from './published-slug-stability.mjs';

/**
 * Resolve the canton that owned one archived route.
 *
 * The archive's top-level `canton` describes the current content winner. A
 * historical alias can have been served under another canton, so transferred
 * aliases carry an exact per-locale slug → canton map. The top-level value is
 * the backward-compatible fallback for rows written before that map existed.
 */
export function resolveExpiredRouteCanton(entry, locale, slug, path = null) {
  const normalizePath = (value) => String(value ?? '').trim().replace(/^\/+|\/+$/g, '');
  const explicitClaims = jobDetailOwnershipRouteClaimsFor(entry, { expired: true })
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
 */
export function resolveExpiredCanonicalRouteClaim(entry, locale, slug) {
  const claims = jobDetailOwnershipRouteClaimsFor(entry, { expired: true })
    .filter((claim) => claim.locale === locale && claim.slug === slug);
  if (claims.length === 0) return { kind: 'missing' };
  if (claims.some((claim) => !claim.resolved)) return { kind: 'unknown' };
  const canonicalClaims = claims.filter((claim) => claim.routeOwner !== true);
  if (canonicalClaims.length !== 1) return { kind: 'unknown' };
  const [claim] = canonicalClaims;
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
