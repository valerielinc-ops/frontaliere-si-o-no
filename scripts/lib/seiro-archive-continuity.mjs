import { SECTION_LEGACY_TI_PATH } from '../../build-plugins/shared/cantonResolvers.mjs';
import {
  jobDetailOwnershipRouteClaimsFor,
  jobDetailPathsFor,
} from './published-slug-stability.mjs';

const providerUrl = /^https:\/\/seiro\.ch\/jobs\/[a-z0-9-]+$/u;
// The old Italian mirror is the only authorized cross-canton source.
const legacyMirror = {
  ownerId: 'seiro-6d72227d37c4',
  source: `${SECTION_LEGACY_TI_PATH.it}specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich`,
};
const withSlash = (pathname) => pathname.replace(/\/+$/u, '') + '/';

export function hasExactSeiroProviderEvidence(row) {
  const proof = row?.seiroExactPosting;
  return row?.companyKey === 'seiro' && typeof row.id === 'string' && Boolean(row.id)
    && typeof row.firstSeenAt === 'string' && Boolean(row.firstSeenAt)
    && typeof row.url === 'string' && providerUrl.test(row.url)
    && proof?.url === row.url && Number.isSafeInteger(proof.providerId) && proof.providerId > 0
    && (Number(row.crawlerMissStreak) || 0) === 0;
}

function matchesArchive(row, active) {
  return row.id === active.id || row.sourceIdentity === `url:${active.url}` || row.url === active.url;
}

function possibleSlugOwner(row, slugs) {
  const pathLeaf = (value) => typeof value === 'string'
    ? value.replace(/\/+$/u, '').split('/').at(-1) : null;
  return slugs.has(row.slug) || slugs.has(row.routeOwnerSlug) || slugs.has(pathLeaf(row.routeOwnerPath))
    || Object.values(row.slugByLocale || {}).some((slug) => slugs.has(slug))
    || (Array.isArray(row.previousSlugs) && row.previousSlugs.some((slug) => slugs.has(slug)))
    || Object.values(row.previousSlugsByLocale || {})
      .some((aliases) => Array.isArray(aliases) && aliases.some((slug) => slugs.has(slug)))
    || (Array.isArray(row.routeOwners) && row.routeOwners.some((owner) => (
      slugs.has(owner?.slug) || slugs.has(pathLeaf(owner?.path))
    )));
}

function prepareSeiroArchivePlan(active, archived) {
  if (archived.companyKey !== 'seiro' || archived.id !== active.id
    || archived.sourceIdentity !== `url:${active.url}` || archived.firstSeenAt !== active.firstSeenAt
    || archived.canton !== active.canton) return null;
  const old = jobDetailOwnershipRouteClaimsFor(archived, { expired: true });
  if (!old.length || old.some((claim) => !claim.resolved || !claim.path)) return null;
  const paths = new Set(old.map(({ path }) => path));
  if (paths.size !== old.length || old.some((claim) => claim.canton !== active.canton
    && !(active.id === legacyMirror.ownerId && claim.path === legacyMirror.source
      && claim.canton === 'TI' && claim.locale === 'it' && claim.routeOwner))) return null;
  const slugs = new Set(old.map(({ slug }) => slug));
  const conflicts = (rows, selected, expired) => rows.some((row) => row !== selected
    && possibleSlugOwner(row, slugs)
    && jobDetailOwnershipRouteClaimsFor(row, { expired }).some((claim) => (
      paths.has(claim.path) || (!claim.resolved && slugs.has(claim.slug))
    )));

  const activeClaims = jobDetailOwnershipRouteClaimsFor(active, { expired: false });
  if (activeClaims.some((claim) => !claim.resolved || !claim.path)) return null;
  const present = new Set(activeClaims.map(({ path }) => path));
  const routes = [];
  for (const { locale, path } of old) {
    const slug = active.slugByLocale?.[locale] || active.slug;
    const target = jobDetailPathsFor(locale, slug, active)[0];
    if (!target || !present.has(target)) return null;
    slugs.add(slug);
    paths.add(target);
    routes.push({ locale, source: withSlash(path), target: withSlash(target) });
  }
  return {
    ownerId: active.id, canton: active.canton, routes, slugs, conflicts,
    signature: claimSignature(old),
  };
}

function claimSignature(claims) {
  return JSON.stringify(claims.map((claim) => JSON.stringify(claim)).sort());
}

// Discover candidate route leaves from Seiro's own archive slice, then
// observe just matching records while the publisher streams every slice.
export function collectSeiroArchiveContinuityCandidates(activeJobs, seiroArchive) {
  const candidates = [];
  const watched = new Set();
  for (const active of activeJobs) {
    if (!hasExactSeiroProviderEvidence(active)) continue;
    const same = seiroArchive.filter((row) => matchesArchive(row, active));
    if (same.length !== 1) continue;
    const draft = prepareSeiroArchivePlan(active, same[0]);
    if (!draft) continue;
    for (const slug of draft.slugs) watched.add(slug);
    candidates.push({ active, draft });
  }
  if (!candidates.length) return null;
  const activeClaimants = activeJobs.filter((row) => row.companyKey === 'seiro'
    || candidates.some(({ active }) => row.id === active.id || row.url === active.url)
    || possibleSlugOwner(row, watched));
  const assembled = [];
  const slices = [];
  return {
    observe(row, rawSlice) {
      if (possibleSlugOwner(row, watched) || candidates.some(({ active }) => matchesArchive(row, active))) {
        (rawSlice ? slices : assembled).push(row);
      }
    },
    plans() {
      const output = [];
      for (const { active, draft } of candidates) {
        const sameActive = (row) => row.id === active.id || row.url === active.url
          || (row.companyKey === 'seiro' && row.seiroExactPosting?.providerId === active.seiroExactPosting.providerId);
        if (activeClaimants.filter(sameActive).length !== 1) continue;
        const sameArchive = (row) => matchesArchive(row, active);
        const raw = slices.filter(sameArchive);
        const derived = assembled.filter(sameArchive);
        const matchesSnapshot = (row) => row.companyKey === 'seiro' && row.id === active.id
          && row.sourceIdentity === `url:${active.url}` && row.firstSeenAt === active.firstSeenAt
          && row.canton === active.canton
          && claimSignature(jobDetailOwnershipRouteClaimsFor(row, { expired: true })) === draft.signature;
        if (raw.length !== 1 || derived.length > 1 || !raw.every(matchesSnapshot) || !derived.every(matchesSnapshot)) continue;
        if (draft.conflicts(activeClaimants, active, false)
          || draft.conflicts([...slices, ...assembled].filter((row) => !sameArchive(row)), null, true)) continue;
        output.push({ ownerId: draft.ownerId, canton: draft.canton, routes: draft.routes });
      }
      return output;
    },
  };
}

export function planSeiroArchiveContinuity(activeJobs, archiveJobs) {
  const observer = collectSeiroArchiveContinuityCandidates(activeJobs, archiveJobs);
  for (const row of archiveJobs) observer?.observe(row, true);
  return observer?.plans() ?? [];
}
