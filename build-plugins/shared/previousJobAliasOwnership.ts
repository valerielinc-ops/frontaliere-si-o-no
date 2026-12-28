import {
  hasSinglePostingToken, ownPostingIdentities, postingIdentityRouteKey,
} from '../../scripts/lib/single-posting-identity.mjs';
import { jobDetailOwnershipRouteClaimsFor } from '../../scripts/lib/published-slug-stability.mjs';
import { localizedActiveJobSlug } from './activeJobPageSelection';
import { verifiedExpiredArchiveRoute, type ExpiredArchiveRecord } from './expiredArchiveOwner';
import {
  archiveOwnedRoutePath, type ExpiredArchiveRouteClaims, type ExpiredArchiveRouteSource,
} from './expiredArchiveRoute';
import { JOB_CANON_LOCALES, type ActiveJobSlugMapRow, type AdmitPreviousJobAlias, type JobCanonLocale } from './jobCanonBridgePaths';
import { resolveJobCanton } from './cantonSection';
import { buildCanonicalJobDetailPath } from './jobDetailPath';

type Posting = { id?: unknown; url?: unknown; sourceIdentity?: unknown };
type Archive = ExpiredArchiveRecord & ExpiredArchiveRouteSource & Posting;

function primaryPosting(record: Posting): string | null {
  const identities = new Set<string>();
  for (const identity of ownPostingIdentities(record) as Set<string>) {
    if (!hasSinglePostingToken(identity)) continue;
    identities.add(postingIdentityRouteKey(identity));
  }
  return identities.size === 1 ? identities.values().next().value ?? null : null;
}

// Employer, title and place of a record: null when one of them is missing.
function advertisement(record: unknown): string | null {
  const { companyKey, company, title, location, addressLocality } = record as Record<string, unknown>;
  const parts = [companyKey || company, title, addressLocality || location].map((value) =>
    (typeof value === 'string' ? value.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') : ''));
  return parts.every(Boolean) ? parts.join('\u0000') : null;
}

function postingPlace(record: unknown): string | null {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const row = record as Record<string, unknown>;
  const value = row.addressLocality || row.location;
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return normalized || null;
}

/** The advertisements more than one open record carries: none of them is "the" copy. */
function repeatedAdvertisements(openRecords: readonly unknown[]): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const record of openRecords) {
    const ad = advertisement(record);
    if (ad) (seen.has(ad) ? repeated : seen).add(ad);
  }
  return repeated;
}

// The record's address in this language today: the expired page, its sitemap
// row and its archive link live there. Without a localized slug it is unknown
// whether the address is a former one, so it counts as standing.
function standsAt(record: Archive, locale: JobCanonLocale, slug: string): boolean {
  const current = record.slugByLocale?.[locale];
  return !current || current === slug;
}

export function createPreviousJobAliasOwnership(
  activeLeaves: ReadonlySet<string>,
  registryPath: (locale: JobCanonLocale, slug: string) => string | undefined = () => undefined,
  activeCurrentLeaves: ReadonlySet<string> = new Set(),
  masterLeaves: ReadonlySet<string> = new Set(),
  openRecords: readonly unknown[] = [],
) {
  const archives = new Map<string, string | null>();
  // The one advertisement every archived claimant of a path carries, if any.
  const archiveAds = new Map<string, string | null>();
  // Paths where a closed record still has its current page.
  const standingPaths = new Set<string>();
  // A legacy TI or cross-locale Worker alias can cross canton paths, so retain
  // the known places for every standing (locale, slug) archive address too.
  const standingPlacesByAlias = new Map<string, Set<string>>();
  const repeatedAds = repeatedAdvertisements(openRecords);
  // One closed advertisement, open again exactly once.
  const republishedAs = (ad: string | null | undefined, job: unknown): boolean =>
    Boolean(ad) && ad === advertisement(job) && !repeatedAds.has(ad as string);
  // The same, for the closed records that name an untranslated active slug.
  const masterClaimAds = new Map<string, string | null>();
  const archiveWorkerOwners = new Map<string, string | null>();
  const archiveWorkerPaths = new Map<string, string | null>();
  const crossLocaleTargetOwners = new Map<string, string | null>();
  const recordOwner = (index: Map<string, string | null>, key: string, owner: string | null): void => {
    if (!index.has(key)) index.set(key, owner);
    else if (index.get(key) !== owner) index.set(key, null);
  };
  const recordArchiveWorkerOwner = (locale: string, slug: string, path: string, owner: string | null): void => {
    const key = workerKey(locale, slug);
    const priorPath = archiveWorkerPaths.get(key);
    if (priorPath === undefined) archiveWorkerPaths.set(key, path);
    else if (priorPath !== path) archiveWorkerPaths.set(key, null);
    if (archiveWorkerPaths.get(key) === null) {
      archiveWorkerOwners.set(key, null);
      rejectedWorkerKeys.add(key);
    }
    else recordOwner(archiveWorkerOwners, key, owner);
  };
  const archiveLeaves = new Set<string>();
  const admitted = new Map<string, Set<string>>();
  const rejected = new Map<string, Set<string>>();
  const rejectedWorkerKeys = new Set<string>();
  const admittedWorkerTargets = new Map<string, Set<string>>();
  const workerKey = (locale: string, slug: string) => `${locale}\u0000${slug}`;
  const normalizedTarget = (path: string) => path.replace(/\/+$/, '');
  const candidateKey = (job: ActiveJobSlugMapRow, locale: string): string =>
    JSON.stringify([String(job.id || job.slug || ''), localizedActiveJobSlug(job, locale)]);
  const conflictsWithStandingPlace = (locale: JobCanonLocale, slug: string, job: unknown): boolean => {
    const claimantPlace = postingPlace(job);
    return Boolean(claimantPlace)
      && [...(standingPlacesByAlias.get(workerKey(locale, slug)) ?? [])]
        .some((archivedPlace) => archivedPlace !== claimantPlace);
  };

  // Every closed record passes here, whether or not the archive index keeps the
  // slug: an address another advertisement used is never redirected.
  const observeMasterClaims = (record: Archive & { previousSlugs?: unknown }): void => {
    if (!masterLeaves.size) return;
    let ad: string | null | undefined;
    const claim = (locale: JobCanonLocale, value: unknown): void => {
      if (typeof value !== 'string' || !masterLeaves.has(value)) return;
      if (ad === undefined) ad = advertisement(record);
      // Where the closed record still stands, nothing may replace it.
      recordOwner(masterClaimAds, workerKey(locale, value), standsAt(record, locale, value) ? null : ad);
    };
    const unlocalized = [record.slug, ...(Array.isArray(record.previousSlugs) ? record.previousSlugs : [])];
    for (const locale of JOB_CANON_LOCALES) {
      const history = record.previousSlugsByLocale?.[locale];
      claim(locale, record.slugByLocale?.[locale]);
      for (const value of unlocalized) claim(locale, value);
      if (Array.isArray(history)) for (const value of history) claim(locale, value);
    }
  };

  /** False for a slug that was not watched: nothing is known about it. */
  const admitsMasterAddress = (locale: JobCanonLocale, slug: string, job: unknown): boolean => {
    if (!masterLeaves.has(slug)) return false;
    const key = workerKey(locale, slug);
    return !masterClaimAds.has(key) || republishedAs(masterClaimAds.get(key), job);
  };

  // `slugClaims`: the record's expired route claims for `slug`, as the
  // archive owner index already grouped them. Without it they are derived here,
  // once per call rather than once per locale.
  const observeArchive = (record: Archive, slug: string, slugClaims?: ExpiredArchiveRouteClaims): void => {
    const previousCandidate = activeLeaves.has(slug);
    if (!previousCandidate && !activeCurrentLeaves.has(slug)) return;
    let ownClaims = slugClaims;
    let owner: string | null | undefined;
    let ad: string | null | undefined;
    for (const locale of JOB_CANON_LOCALES) {
      const history = record.previousSlugsByLocale?.[locale];
      const hasLocalizedClaim = record.slugByLocale?.[locale] === slug
        || (Array.isArray(history) && history.includes(slug));
      if (!hasLocalizedClaim && record.slug !== slug) continue;
      ownClaims ??= jobDetailOwnershipRouteClaimsFor(record, { expired: true })
        .filter((claim) => claim.slug === slug);
      if (!verifiedExpiredArchiveRoute(record, slug, locale, false, ownClaims)) continue;
      if (owner === undefined) owner = primaryPosting(record);
      const claims = ownClaims.filter((claim) => claim.locale === locale);
      const observedClaims = [...claims];
      if (!hasLocalizedClaim && record.slug === slug && observedClaims.length === 0) {
        const path = archiveOwnedRoutePath({ locale, slug, archive: record, identityRecorded: true, routeClaims: ownClaims });
        const registeredPath = registryPath(locale, slug);
        if (path && registeredPath && normalizedTarget(path) === normalizedTarget(registeredPath)) {
          // The registry is the only path evidence for a legacy unlocalized
          // master slug. Admit exactly that canonical path; never infer a
          // second canton from a slug-only record.
          observedClaims.push({ locale, slug, path, routeKey: path, canton: record.canton || null, resolved: true });
        }
      }
      for (const claim of observedClaims) {
        if (!claim.resolved || !claim.path) continue;
        // Explicit routeOwners are already validated against their canonical
        // canton path. Keep their exact emitted path, including the legacy TI
        // mirror that the generic archive-owned Worker redirect intentionally
        // excludes.
        const path = claim.routeOwner === true
          ? claim.path
          : archiveOwnedRoutePath({
            locale, slug, path: claim.path, archive: record, identityRecorded: true, routeClaims: ownClaims,
          });
        // A compatibility route owner is itself exact emitted-path evidence.
        // The unlocalized master route still needs the registry to name its
        // path, so a slug-only lookup cannot claim a second canton by chance.
        if (!path || (!hasLocalizedClaim && claim.routeOwner !== true
          && registryPath(locale, slug) !== path)) continue;
        if (previousCandidate) {
          archiveLeaves.add(slug);
          recordOwner(archives, path, owner);
          if (ad === undefined) ad = advertisement(record);
          recordOwner(archiveAds, path, ad);
          if (standsAt(record, locale, slug)) {
            standingPaths.add(path);
            const place = postingPlace(record);
            if (place) {
              const key = workerKey(locale, slug);
              const places = standingPlacesByAlias.get(key) ?? new Set<string>();
              places.add(place);
              standingPlacesByAlias.set(key, places);
            }
          }
        }
        recordArchiveWorkerOwner(locale, slug, path, owner);
      }
    }
  };

  const admitRendered: AdmitPreviousJobAlias = (locale, canton, slug, job) => {
    const path = buildCanonicalJobDetailPath(locale, canton, slug);
    const aliasKey = workerKey(locale, slug);
    // Check the canton-blind alias before the exact active path: the archive's
    // current route can stand in another canton than this claimant's bridge.
    const reject = (): false => {
      const paths = rejected.get(slug) ?? new Set<string>();
      paths.add(path);
      rejected.set(slug, paths);
      rejectedWorkerKeys.add(aliasKey);
      return false;
    };
    if (conflictsWithStandingPlace(locale, slug, job)) return reject();
    if (!archives.has(path)) return true;
    const owner = archives.get(path);
    const claimant = owner && primaryPosting(job);
    // A posting that was closed and republished under a new id (same employer,
    // title and place) keeps claiming its former address. Sending that address
    // to the one open copy is what the reader wants; refusing left it on the
    // listing. An address where the closed copy still has its page stays.
    const samePosting = Boolean(owner && claimant && owner === claimant);
    const sameRepublishedAd = !standingPaths.has(path) && republishedAs(archiveAds.get(path), job);
    if (!samePosting && !sameRepublishedAd) return reject();
    const claims = admitted.get(path) ?? new Set<string>();
    claims.add(candidateKey(job, locale));
    admitted.set(path, claims);
    const key = workerKey(locale, slug);
    const targets = admittedWorkerTargets.get(key) ?? new Set<string>();
    targets.add(normalizedTarget(buildCanonicalJobDetailPath(locale, canton, localizedActiveJobSlug(job, locale))));
    admittedWorkerTargets.set(key, targets);
    return true;
  };

  const admitWorker: AdmitPreviousJobAlias = (locale, canton, slug, job) => {
    const key = workerKey(locale, slug);
    if (conflictsWithStandingPlace(locale, slug, job)) {
      rejectedWorkerKeys.add(key);
      return false;
    }
    const path = buildCanonicalJobDetailPath(locale, canton, slug);
    return !archives.has(path) || admitted.get(path)?.has(candidateKey(job, locale)) === true;
  };

  // V2 aliases are keyed by locale and leaf, so a generated TI or other
  // canton alias must not redirect a contested archive route on an origin miss.
  const admitWorkerDestination = (locale: JobCanonLocale, slug: string, target: string): boolean => {
    const key = workerKey(locale, slug);
    return !rejectedWorkerKeys.has(key) || admittedWorkerTargets.get(key)?.has(normalizedTarget(target)) === true;
  };

  const observeCrossLocaleTargets = (
    jobs: readonly ActiveJobSlugMapRow[],
    isActiveCanonical: (path: string) => boolean,
  ): void => {
    const owners = new Set(archiveWorkerOwners.values());
    owners.delete(null);
    if (!owners.size) return;
    // Candidate paths stay bounded by archive owners. Include every active
    // claimant of those exact paths so a duplicate canonical cannot lend proof.
    const candidatePaths = new Set<string>();
    for (const job of jobs) {
      const owner = primaryPosting(job);
      if (!owner || !owners.has(owner)) continue;
      const canton = resolveJobCanton(job);
      for (const locale of JOB_CANON_LOCALES) {
        const slug = localizedActiveJobSlug(job, locale);
        if (!slug) continue;
        const target = buildCanonicalJobDetailPath(locale, job, slug, canton);
        if (isActiveCanonical(target)) candidatePaths.add(normalizedTarget(target));
      }
    }
    if (!candidatePaths.size) return;
    for (const job of jobs) {
      const canton = resolveJobCanton(job);
      for (const locale of JOB_CANON_LOCALES) {
        const slug = localizedActiveJobSlug(job, locale);
        if (!slug) continue;
        const target = normalizedTarget(buildCanonicalJobDetailPath(locale, job, slug, canton));
        if (candidatePaths.has(target)) recordOwner(crossLocaleTargetOwners, target, primaryPosting(job));
      }
    }
  };

  const admitsCrossLocaleTarget = (owner: string | null | undefined, target: string): boolean =>
    owner === undefined || (owner !== null && crossLocaleTargetOwners.get(normalizedTarget(target)) === owner);

  const admitCrossLocaleDestination = (locale: JobCanonLocale, slug: string, target: string): boolean =>
    !rejectedWorkerKeys.has(workerKey(locale, slug))
      && admitsCrossLocaleTarget(archiveWorkerOwners.get(workerKey(locale, slug)), target);

  const ownsObservedArchive = (path: string, record: Posting | undefined): boolean => {
    const owner = archives.get(path);
    const selected = record && primaryPosting(record);
    return Boolean(owner && selected === owner);
  };

  const canRestoreArchive = (slug: string, path: string, record: Posting | undefined): boolean =>
    rejected.get(slug)?.has(path) === true && ownsObservedArchive(path, record);

  return {
    observeArchive, admitRendered, admitWorker, admitWorkerDestination,
    observeMasterClaims, admitsMasterAddress,
    observeCrossLocaleTargets, admitCrossLocaleDestination,
    rejected, canRestoreArchive, ownsObservedArchive, archiveLeaves,
  };
}
