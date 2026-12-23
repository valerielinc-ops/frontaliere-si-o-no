import { introducesOffensiveTerm, jobOffensiveSourceTitle } from '../../scripts/lib/offensive-term-guard.mjs';
import { AGGREGATE_KEY, resolveKnownJobCanton } from './cantonSection';
import {
  expiredSlugRank, verifiedExpiredArchiveRoute, type ExpiredArchiveRecord,
} from './expiredArchiveOwner';
import { expiredRoutePrefix, resolveExpiredRouteForEmission, type ExpiredArchiveRouteLocale } from './expiredArchiveRoute';
import { buildCanonicalJobDetailPath } from './jobDetailPath';

/**
 * A posting's slug of one language, requested under another language and in a
 * section that is not the posting's: `/fr/trouver-emploi-tessin/<English slug>/`
 * of a job in Vaud. The registry writes one path per slug for all four languages
 * and keeps the first section it saw.
 *
 * No page of the record is ever published there. The cross-locale pass skips the
 * right section because the registry names another one ("the Worker recovers
 * it"), the Worker reads that same registry section back, and the self-healing
 * pass answers there with an "unverified" stub: the right URL redirected to the
 * stub. The record itself says which page the reader wants, its own page in the
 * requested language, so that is where the request goes.
 *
 * A slug the record also used in the requested language is not such a case: the
 * expired pass publishes that route itself.
 */
function localizedTargetSlug(archive: ExpiredArchiveRecord, slug: string, locale: ExpiredArchiveRouteLocale): string | null {
  const byLocale = archive.slugByLocale;
  const targetSlug = byLocale?.[locale];
  if (!byLocale || typeof targetSlug !== 'string' || !targetSlug || targetSlug === slug) return null;
  if (!Object.entries(byLocale).some(([other, value]) => other !== locale && value === slug)) return null;
  return expiredSlugRank(archive, slug, locale) === 0 ? targetSlug : null;
}

const isRegisteredElsewhere = (registryPath: string, slug: string, target: string): boolean =>
  registryPath.split('/').filter(Boolean).at(-1) === slug
  && expiredRoutePrefix(registryPath) !== expiredRoutePrefix(target);

/** Does some language need the redirect? Compares strings only: it runs for every archive row. */
export function mayNeedCrossLocaleAlias(
  archive: ExpiredArchiveRecord, slug: string,
  registryPath: (locale: ExpiredArchiveRouteLocale, slug: string) => string | undefined,
  locales: readonly ExpiredArchiveRouteLocale[] = ['it', 'en', 'de', 'fr'],
): boolean {
  if (!archive.canton || !Object.values(archive.slugByLocale ?? {}).includes(slug)) return false;
  const canton = resolveKnownJobCanton({ canton: archive.canton });
  if (!canton || canton === AGGREGATE_KEY) return false;
  return locales.some((locale) => {
    const targetSlug = localizedTargetSlug(archive, slug, locale);
    const registered = targetSlug && registryPath(locale, slug);
    return Boolean(targetSlug && registered
      && isRegisteredElsewhere(registered, slug, buildCanonicalJobDetailPath(locale, canton, targetSlug)));
  });
}

/** The record's own page in `locale`, when `slug` is its slug in another language registered in a wrong section. */
export function expiredCrossLocaleAliasTarget(
  archive: ExpiredArchiveRecord, slug: string, locale: ExpiredArchiveRouteLocale, registryPath: string | undefined,
): string | null {
  const targetSlug = localizedTargetSlug(archive, slug, locale);
  if (!targetSlug || !registryPath
    || introducesOffensiveTerm(targetSlug, locale, jobOffensiveSourceTitle(archive))
    || !verifiedExpiredArchiveRoute(archive, targetSlug, locale, true)) return null;
  const claim = resolveExpiredRouteForEmission(archive, locale, targetSlug);
  if (claim.kind !== 'resolved' || claim.canton === AGGREGATE_KEY) return null;
  return isRegisteredElsewhere(registryPath, slug, claim.path) ? claim.path : null;
}
