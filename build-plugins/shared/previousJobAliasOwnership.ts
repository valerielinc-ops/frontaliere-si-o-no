import { hasSinglePostingToken, ownPostingIdentities } from '../../scripts/lib/ghost-route-transfer.mjs';
import { localizedActiveJobSlug } from './activeJobPageSelection';
import { verifiedExpiredArchiveRoute, type ExpiredArchiveRecord } from './expiredArchiveOwner';
import { archiveOwnedRoutePath, type ExpiredArchiveRouteSource } from './expiredArchiveRoute';
import { JOB_CANON_LOCALES, type ActiveJobSlugMapRow, type AdmitPreviousJobAlias, type JobCanonLocale } from './jobCanonBridgePaths';
import { buildCanonicalJobDetailPath } from './jobDetailPath';

type Posting = { id?: unknown; url?: unknown; sourceIdentity?: unknown };
type Archive = ExpiredArchiveRecord & ExpiredArchiveRouteSource & Posting;

function primaryPosting(record: Posting): string | null {
  const identities = new Set<string>();
  for (const identity of ownPostingIdentities(record) as Set<string>) {
    if (!hasSinglePostingToken(identity)) continue;
    if (!identity.startsWith('url:')) {
      identities.add(identity);
      continue;
    }
    const url = new URL(identity.slice(4));
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    identities.add(`url:${url.href}`);
  }
  return identities.size === 1 ? identities.values().next().value ?? null : null;
}

export function createPreviousJobAliasOwnership(
  activeLeaves: ReadonlySet<string>,
  registryPath: (locale: JobCanonLocale, slug: string) => string | undefined = () => undefined,
) {
  const archives = new Map<string, string | null>();
  const archiveLeaves = new Set<string>();
  const admitted = new Map<string, Set<string>>();
  const rejected = new Map<string, Set<string>>();
  const rejectedWorkerKeys = new Set<string>();
  const admittedWorkerTargets = new Map<string, Set<string>>();
  const workerKey = (locale: string, slug: string) => `${locale}\u0000${slug}`;
  const normalizedTarget = (path: string) => path.replace(/\/+$/, '');
  const candidateKey = (job: ActiveJobSlugMapRow, locale: string): string =>
    JSON.stringify([String(job.id || job.slug || ''), localizedActiveJobSlug(job, locale)]);

  const observeArchive = (record: Archive, slug: string): void => {
    if (!activeLeaves.has(slug)) return;
    for (const locale of JOB_CANON_LOCALES) {
      const history = record.previousSlugsByLocale?.[locale];
      const hasLocalizedClaim = record.slugByLocale?.[locale] === slug
        || (Array.isArray(history) && history.includes(slug));
      if (!hasLocalizedClaim && record.slug !== slug) continue;
      if (!verifiedExpiredArchiveRoute(record, slug, locale)) continue;
      const path = archiveOwnedRoutePath({ locale, slug, archive: record, identityRecorded: true });
      // The master slug can serve this locale under the stock archive rules.
      // Without localized history, require the registry to name that exact route.
      if (!path || (!hasLocalizedClaim && registryPath(locale, slug) !== path)) continue;
      archiveLeaves.add(slug);
      const owner = primaryPosting(record);
      if (!archives.has(path)) archives.set(path, owner);
      else if (archives.get(path) !== owner) archives.set(path, null);
    }
  };

  const admitRendered: AdmitPreviousJobAlias = (locale, canton, slug, job) => {
    const path = buildCanonicalJobDetailPath(locale, canton, slug);
    if (!archives.has(path)) return true;
    const owner = archives.get(path);
    const claimant = owner && primaryPosting(job);
    if (!owner || !claimant || owner !== claimant) {
      const paths = rejected.get(slug) ?? new Set<string>();
      paths.add(path);
      rejected.set(slug, paths);
      rejectedWorkerKeys.add(workerKey(locale, slug));
      return false;
    }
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
    const path = buildCanonicalJobDetailPath(locale, canton, slug);
    return !archives.has(path) || admitted.get(path)?.has(candidateKey(job, locale)) === true;
  };

  // V2 aliases are keyed by locale and leaf, so a generated TI or other
  // canton alias must not redirect a contested archive route on an origin miss.
  const admitWorkerDestination = (locale: JobCanonLocale, slug: string, target: string): boolean => {
    const key = workerKey(locale, slug);
    return !rejectedWorkerKeys.has(key) || admittedWorkerTargets.get(key)?.has(normalizedTarget(target)) === true;
  };

  const canRestoreArchive = (slug: string, path: string, record: Posting | undefined): boolean => {
    if (!rejected.get(slug)?.has(path)) return false;
    const owner = archives.get(path);
    const selected = record && primaryPosting(record);
    return Boolean(owner && selected === owner);
  };

  return { observeArchive, admitRendered, admitWorker, admitWorkerDestination, rejected, canRestoreArchive, archiveLeaves };
}
