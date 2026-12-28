import { activeJobPersistedSlugForLocale } from './active-job-route-slug.mjs';
import { sourcePostingUrlHref } from './job-identity.mjs';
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
export function planJobCantonRelocations({ moves, activeJobs, archivedJobs = [] }) {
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
    if (owner.canton !== fromCanton && owner.canton !== toCanton) {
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
