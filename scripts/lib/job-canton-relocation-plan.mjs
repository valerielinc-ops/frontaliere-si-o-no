import { activeJobPersistedSlugForLocale } from './active-job-route-slug.mjs';
import { sourcePostingUrlHref } from './job-identity.mjs';
import { exactVacancyPath, isExactVacancyOwnerId } from './job-canton-detail-path.mjs';
import { jobDetailOwnershipPathsFor, jobDetailOwnershipRouteClaimsFor } from './published-slug-stability.mjs';

const LOCALES = new Set(['it', 'en', 'de', 'fr']);
const withSlash = (path) => `${path.replace(/\/+$/, '')}/`;
const ownerOf = (job) => String(job?.id || job?.slug || '');
const pathsFor = (locale, slug, job) => (
  jobDetailOwnershipPathsFor(locale, slug, job, { expired: false })?.paths ?? []
).map(withSlash);
const claimsFor = (job, expired) => jobDetailOwnershipRouteClaimsFor(job, { expired })
  .filter((claim) => claim.resolved && claim.path)
  .map((claim) => withSlash(claim.path));

/** Only canonical canton namespaces take part in an exact relocation. */
function cantonDetailPath(path) {
  try { return exactVacancyPath(path); } catch { return null; }
}
const isLocalizedRoute = ({ path, locale }) => {
  const route = cantonDetailPath(path);
  return route !== null && route.locale === locale;
};

/** Preserve the old canton on the route itself before reassigning any job fields. */
export function mergeHistoricalJobRoutes(previous, next) {
  const ownerId = next?.id;
  const posting = sourcePostingUrlHref(next?.url);
  const ownerMatches = entry => entry?.ownerId === ownerId && entry?.sourcePostingUrlHref === posting;
  if (!posting || !isExactVacancyOwnerId(ownerId)) return undefined;
  const history = new Map();
  const retain = (entries) => {
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (!ownerMatches(entry) || !isLocalizedRoute(entry)) continue;
      history.set(entry.path, entry);
    }
  };
  retain(next.historicalJobRoutes);
  if (previous?.id === ownerId && sourcePostingUrlHref(previous.url) === posting) {
    retain(previous.historicalJobRoutes);
    if (previous.canton !== next.canton && pathsFor('it', 'test-vacancy', next).length) {
      for (const path of claimsFor(previous, false)) {
        const route = cantonDetailPath(path);
        // Compatibility mirrors in other roots are outside a canton move.
        if (!route || route.canton !== previous.canton || route.canton === next.canton) continue;
        history.set(path, { path, locale: route.locale, ownerId, sourcePostingUrlHref: posting });
      }
    }
  }
  return history.size ? [...history.values()] : undefined;
}

export function historicalJobRouteProjection(job, seeds = []) {
  const ownerId = job.id;
  const posting = sourcePostingUrlHref(job.url);
  if (!posting || !isExactVacancyOwnerId(ownerId)) return undefined;
  const recorded = Array.isArray(job.historicalJobRoutes) ? job.historicalJobRoutes : [];
  const entries = [...seeds, ...recorded].filter(entry => entry?.ownerId === ownerId
    && entry.sourcePostingUrlHref === posting && isLocalizedRoute(entry));
  return entries.length ? [...new Map(entries.map(entry => [entry.path, entry])).values()] : undefined;
}

/**
 * Derive only current canonical destinations and check both ends for other route owners.
 * A route that cannot be proven is rejected by itself, with its reason: one bad
 * record must not stop the pages of every other vacancy.
 */
export function planHistoricalJobRoutes({ activeJobs, archivedJobs = [], seedsByOwner = new Map() }) {
  const bySource = new Map();
  const reasons = new Map();
  const watched = new Map();
  const idRows = new Map();
  const postingRows = new Map();
  const reject = (route, reason) => { if (!reasons.has(route)) reasons.set(route, reason); };
  const watch = (path, route) => {
    const routes = watched.get(path) ?? new Set();
    routes.add(route);
    watched.set(path, routes);
  };
  for (const job of activeJobs) {
    const projected = historicalJobRouteProjection(job, seedsByOwner.get(job.id));
    if (!projected) continue;
    idRows.set(job.id, 0);
    postingRows.set(sourcePostingUrlHref(job.url), 0);
    for (const entry of projected) {
      const [target] = pathsFor(entry.locale, activeJobPersistedSlugForLocale(job, entry.locale), job);
      if (entry.path === target) continue;
      const known = bySource.get(entry.path);
      if (known) {
        // The same posting listed twice is ambiguous below; two postings compete here.
        if (known.ownerId !== entry.ownerId || known.sourcePostingUrlHref !== entry.sourcePostingUrlHref) {
          reject(known, 'competing_historical_owner');
        }
        continue;
      }
      const route = { ...entry, source: entry.path, target };
      bySource.set(entry.path, route);
      if (!target || !cantonDetailPath(target)) reject(route, 'missing_current_canonical');
      watch(entry.path, route);
      if (target) watch(target, route);
    }
  }
  if (!bySource.size) return { active: [], rejected: [] };
  for (const { target } of bySource.values()) {
    const chained = bySource.get(target);
    if (chained) reject(chained, 'source_is_current_target');
  }
  for (const job of activeJobs) {
    const posting = sourcePostingUrlHref(job.url);
    if (idRows.has(job.id)) idRows.set(job.id, idRows.get(job.id) + 1);
    if (postingRows.has(posting)) postingRows.set(posting, postingRows.get(posting) + 1);
  }
  for (const route of bySource.values()) {
    if (idRows.get(route.ownerId) !== 1 || postingRows.get(route.sourcePostingUrlHref) !== 1) {
      reject(route, 'ambiguous_active_owner');
    }
  }
  for (const [jobs, expired] of [[activeJobs, false], [archivedJobs, true]]) {
    for (const job of jobs) {
      for (const path of claimsFor(job, expired)) {
        for (const route of watched.get(path) ?? []) {
          if (job.id !== route.ownerId || sourcePostingUrlHref(job.url) !== route.sourcePostingUrlHref) {
            reject(route, expired ? 'foreign_archived_claim' : 'foreign_active_claim');
          }
        }
      }
    }
  }
  const active = [];
  const rejected = [];
  for (const route of bySource.values()) {
    const reason = reasons.get(route);
    if (reason) rejected.push({ ownerId: route.ownerId, source: route.source, reason });
    else active.push(route);
  }
  return { active, rejected };
}

/** One build-log line for the routes left out: how many, why, and the first few. */
export function describeRejectedHistoricalRoutes(rejected) {
  const counts = {};
  for (const { reason } of rejected) counts[reason] = (counts[reason] ?? 0) + 1;
  const examples = rejected.slice(0, 10).map(({ ownerId, source, reason }) => `${ownerId} ${source} (${reason})`);
  return `historical job routes left out=${rejected.length} reasons=${JSON.stringify(counts)}: ${examples.join(', ')}`
    + (rejected.length > examples.length ? ` (+${rejected.length - examples.length} more)` : '');
}

function validateMove(move) {
  const { ownerId, sourcePostingUrl, fromCanton, toCanton, sources, historicalSlugs, compatibilitySource } = move ?? {};
  const posting = sourcePostingUrlHref(sourcePostingUrl);
  const canton = /^[A-Z]{2}$/;
  if (typeof ownerId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(ownerId) || !posting
    || !canton.test(fromCanton) || !canton.test(toCanton) || fromCanton === toCanton
    || !pathsFor('it', 'test-vacancy', { canton: toCanton }).length
    || !Array.isArray(sources) || !sources.length
    || typeof historicalSlugs?.slug !== 'string' || !historicalSlugs.slug.trim()) {
    throw new Error(`Invalid canton relocation for ${ownerId || '(unknown owner)'}`);
  }
  for (const { locale, path } of sources) {
    const slug = typeof path === 'string' && path.split('/').at(-2);
    const [expected] = pathsFor(locale, slug, { canton: fromCanton });
    if (!LOCALES.has(locale) || !slug || !expected || expected !== path) {
      throw new Error(`Invalid canton relocation source for ${ownerId}`);
    }
  }
  const historical = {
    slug: historicalSlugs.slug,
    slugByLocale: historicalSlugs.slugByLocale,
    previousSlugs: historicalSlugs.previousSlugs,
    previousSlugsByLocale: historicalSlugs.previousSlugsByLocale,
  };
  if (compatibilitySource !== undefined) {
    const exactMirror = pathsFor('it', historical.slug, { ...historical, canton: fromCanton })[1];
    if (!exactMirror || exactMirror !== compatibilitySource) {
      throw new Error(`Invalid canton relocation compatibility source for ${ownerId}`);
    }
  }
  return { ownerId, posting, fromCanton, toCanton, sources, historical, compatibilitySource };
}

/** Derive exact old-root bridges from explicitly attested canton moves. */
export function planJobCantonRelocations({ moves, activeJobs, archivedJobs = [], followCurrentCanton = false }) {
  const validated = moves.map(validateMove);
  const seenSources = new Set();
  const seenOwners = new Set();
  for (const move of validated) {
    if (seenOwners.has(move.ownerId)) throw new Error(`Duplicate canton relocation for ${move.ownerId}`);
    seenOwners.add(move.ownerId);
    const sourcePaths = move.sources.map(({ path }) => path);
    if (move.compatibilitySource) sourcePaths.push(move.compatibilitySource);
    for (const path of sourcePaths) {
      if (seenSources.has(path)) throw new Error(`Duplicate canton relocation source: ${path}`);
      seenSources.add(path);
    }
  }

  const result = { active: [], dormant: [], rejected: [] };
  const pending = [];
  const watched = new Set(seenSources);
  for (const { ownerId, posting, fromCanton, toCanton, sources, historical, compatibilitySource } of validated) {
    const matches = activeJobs.filter((job) => (
      ownerOf(job) === ownerId || sourcePostingUrlHref(job?.url) === posting
    ));
    if (matches.length === 0) {
      result.dormant.push(ownerId);
      continue;
    }
    const [owner] = matches;
    if (matches.length !== 1 || ownerOf(owner) !== ownerId || sourcePostingUrlHref(owner.url) !== posting) {
      result.rejected.push({ ownerId, reason: 'ambiguous_or_changed_posting_owner' });
      continue;
    }
    if (owner.canton !== fromCanton && owner.canton !== toCanton && !followCurrentCanton) {
      result.rejected.push({ ownerId, reason: 'unexpected_canton' });
      continue;
    }
    if (owner.canton === fromCanton) {
      result.dormant.push(ownerId);
      continue;
    }
    const oldClaims = new Set(claimsFor({ ...historical, canton: fromCanton }, false));
    // Use the same historical slug set in both cantons to exclude shared
    // compatibility mirrors regardless of subsequent master slug changes.
    const newClaims = new Set(claimsFor({ ...historical, canton: toCanton }, false));
    const disappearing = new Set([...oldClaims].filter((path) => !newClaims.has(path)));
    if (sources.length !== disappearing.size || sources.some(({ path }) => !disappearing.has(path))) {
      result.rejected.push({ ownerId, reason: 'source_not_claimed_by_posting' });
      continue;
    }
    const missingMirror = compatibilitySource && !claimsFor(owner, false).includes(compatibilitySource);
    const requiredSources = missingMirror ? [...sources, { locale: 'it', path: compatibilitySource }] : sources;
    const routes = requiredSources.map(({ locale, path: source }) => {
      const [target] = pathsFor(locale, activeJobPersistedSlugForLocale(owner, locale), owner);
      return { ownerId, locale, source, target };
    });
    if (routes.some(({ target }) => !target || seenSources.has(target))) {
      result.rejected.push({ ownerId, reason: 'missing_or_overlapping_canonical_target' });
      continue;
    }
    for (const { target } of routes) watched.add(target);
    pending.push({ ownerId, owner, routes });
  }

  if (!pending.length) return result;
  const claims = new Map();
  for (const [rows, expired] of [[activeJobs, false], [archivedJobs, true]]) {
    for (const job of rows) {
      for (const path of claimsFor(job, expired)) {
        if (!watched.has(path)) continue;
        if (!claims.has(path)) claims.set(path, []);
        claims.get(path).push({ job, expired });
      }
    }
  }

  for (const { ownerId, owner, routes } of pending) {
    const collision = routes.some(({ source, target }) => (
      claims.has(source) || !claims.get(target)?.some((claim) => claim.job === owner && !claim.expired)
      || claims.get(target)?.some((claim) => claim.expired || claim.job !== owner)
    ));
    if (collision) result.rejected.push({ ownerId, reason: 'source_or_target_collision' });
    else result.active.push(...routes);
  }
  return result;
}
