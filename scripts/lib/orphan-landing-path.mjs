/**
 * Canonical URL contract for GSC orphan-query landings.
 *
 * The build plugin and the CI outcome exporter must join the same emitted
 * routes. Keeping the locale sections here prevents a bare `/<slug>/` from
 * silently becoming a different analytics cohort.
 */

export const ORPHAN_LANDING_LOCALES = Object.freeze(['it', 'en', 'de', 'fr']);

export const ORPHAN_LANDING_SECTION = Object.freeze({
  it: 'ricerca',
  en: 'search',
  de: 'suche',
  fr: 'recherche',
});

export const ORPHAN_LANDING_LOCALE_PREFIX = Object.freeze({
  it: '',
  en: '/en',
  de: '/de',
  fr: '/fr',
});

/** Build the canonical trailing-slash route emitted by orphanQueryLandingPlugin. */
export function buildOrphanLandingPath(locale, slug) {
  if (!Object.prototype.hasOwnProperty.call(ORPHAN_LANDING_SECTION, locale)) {
    throw new Error(`unsupported orphan landing locale: ${locale}`);
  }
  const normalizedSlug = String(slug ?? '').trim().replace(/^\/+|\/+$/gu, '');
  if (!normalizedSlug || normalizedSlug.includes('/')) {
    throw new Error('orphan landing slug is empty or contains a path separator');
  }
  return `${ORPHAN_LANDING_LOCALE_PREFIX[locale]}/${ORPHAN_LANDING_SECTION[locale]}/${normalizedSlug}/`
    .replace(/\/+/gu, '/');
}

function clusterRoute(row) {
  if (!row || !ORPHAN_LANDING_LOCALES.includes(row.locale)
    || typeof row.canonicalSlug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*-?$/u.test(row.canonicalSlug)) return null;
  return buildOrphanLandingPath(row.locale, row.canonicalSlug);
}

function clusterSignature(row) {
  const validTokens = (tokens) => Array.isArray(tokens)
    && tokens.every((token) => typeof token === 'string' && token.length > 0);
  if (!validTokens(row.roleTokens) || !row.roleTokens.length || !validTokens(row.regionTokens)) return null;
  return JSON.stringify([row.locale, [...row.roleTokens].sort(), [...row.regionTokens].sort()]);
}

/** Keep removed paths across refreshes. A conflicting historical owner disables redirection. */
export function retainOrphanLandingHistory(previous, nextClusters) {
  const current = new Map();
  for (const row of nextClusters) {
    const route = clusterRoute(row);
    if (route) current.set(route, current.has(route) ? null : clusterSignature(row));
  }
  const history = new Map();
  function remember(row, signature) {
    const route = clusterRoute(row);
    if (!route) return;
    const existing = history.get(route);
    history.set(route, {
      locale: row.locale,
      canonicalSlug: row.canonicalSlug,
      signature: existing && existing.signature !== signature ? null : signature,
    });
  }
  for (const row of previous?.retiredRoutes ?? []) remember(row, row?.signature ?? null);
  for (const row of previous?.clusters ?? []) {
    const route = clusterRoute(row);
    const signature = clusterSignature(row);
    if (current.has(route) && current.get(route) !== signature) remember(row, null);
    else if (!current.has(route) || history.has(route)) remember(row, signature);
  }
  return [...history.values()];
}

/** A redirect needs one exact current signature and one owner of its destination path. */
export function planRetiredOrphanLandings(clusters, history) {
  const owners = new Map();
  const signatures = new Map();
  for (const row of clusters) {
    const route = clusterRoute(row);
    if (!route) continue;
    owners.set(route, (owners.get(route) ?? 0) + 1);
    const signature = clusterSignature(row);
    if (signature) signatures.set(signature, [...(signatures.get(signature) ?? []), route]);
  }
  return retainOrphanLandingHistory({ retiredRoutes: history }, clusters).flatMap((row) => {
    const source = clusterRoute(row);
    if (owners.has(source)) return [];
    const matches = signatures.get(row.signature) ?? [];
    const target = matches.length === 1 && owners.get(matches[0]) === 1 ? matches[0] : null;
    return [{ locale: row.locale, source, target }];
  });
}
