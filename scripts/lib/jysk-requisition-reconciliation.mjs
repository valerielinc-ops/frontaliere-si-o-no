import { transferSlugHistory } from './expired-jobs-archive.mjs';
import { extractJobPostingNodes } from './jobposting-jsonld.mjs';
import { jobDetailOwnershipRouteClaimsFor, jobDetailPathsFor } from './published-slug-stability.mjs';
import { mergeHistoricalJobRoutes, planJobCantonRelocations } from './job-canton-relocation-plan.mjs';
import { isHeldFromPublication } from './translation-publication-hold.mjs';
import { jobPostingDescriptionText } from './jsonld-jobposting.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { sourceBodyForJob } from './stored-source-body.mjs';

const PORTAL = 'https://jobs.de.jysk.ch';
const DESTINATIONS = [
  ['company-vzopyn', 'company-2m5o85', '744000168474609', 'verkaeuferin-30-50-verkauf-lager'],
  ['company-c6rn5', 'company-faol2v', '744000168474479', 'verkaeuferin-mit-bereichsverantwortung-60-80'],
  ['company-wv4cfz', 'company-sdvi2v', '744000167119859', 'verkaeuferin-20-30-samstags'],
  ['company-vpnb5v', 'company-qjzqy6', '744000167117069', 'verkaeuferin-40-cash-desk-master-freitag-samstag'],
];

export const JYSK_REQUISITION_PAIRS = DESTINATIONS.map(([ownerId, duplicateId, requisitionId, titlePath]) => ({
  ownerId, duplicateId, requisitionId,
  duplicateUrl: `${PORTAL}/offene-stellen/${titlePath}-neueroeffnung-shoppi-tivoli-spreitenbach`,
}));

function publicRoutePaths(job) {
  const claims = jobDetailOwnershipRouteClaimsFor(job, { expired: false });
  return claims.length && claims.every(({ resolved, path }) => resolved && path)
    ? new Set(claims.map(({ path }) => `${path.replace(/\/+$/, '')}/`))
    : null;
}

// A participant must prove every route, while a competing row must contribute
// even its partial census. An unresolved canton can overlap any root for the
// same locale/slug, but cannot occupy a different locale or slug.
function hasCompetingHandoffRoute(rows, owner, activeRelocations) {
  const routeIdentity = (locale, path) => {
    const relative = path.replace(/\/+$/, '').split('/').slice(locale === 'it' ? 2 : 3).join('/');
    return `${locale}:${relative}`;
  };
  const ownerClaims = jobDetailOwnershipRouteClaimsFor(owner, { expired: false });
  const affected = [
    ...ownerClaims.filter(({ resolved, path }) => resolved && path),
    ...activeRelocations.map(({ locale, source }) => ({ locale, path: source })),
  ];
  const affectedPaths = new Set(affected.map(({ path }) => path.replace(/\/+$/, '')));
  const affectedIdentities = new Set(affected.map(({ locale, path }) => routeIdentity(locale, path)));
  return rows.some((row) => row !== owner && jobDetailOwnershipRouteClaimsFor(row, { expired: false })
    .some(({ locale, slug, resolved, path }) => {
      if (resolved && path) return affectedPaths.has(path.replace(/\/+$/, ''));
      // The known root is used only to normalize the slug. It is not evidence
      // that the competing row belongs to this canton.
      const [shapedPath] = jobDetailPathsFor(locale, slug, { canton: 'AG' });
      return Boolean(shapedPath && affectedIdentities.has(routeIdentity(locale, shapedPath)));
    }));
}

function exactRow(rows, id, url) {
  const matches = rows.filter((row) => row?.id === id || row?.url === url);
  return matches.length === 1 && matches[0].id === id && matches[0].url === url ? matches[0] : null;
}

export function jyskSpreitenbachRequisition(html, now = Date.now()) {
  const [posting, ...otherPostings] = extractJobPostingNodes(html);
  const address = posting?.jobLocation?.address;
  const validThrough = posting?.validThrough;
  if (!posting?.title || typeof posting.description !== 'string'
    || !meetsSourceBodyFloor(jobPostingDescriptionText(posting.description))
    || otherPostings.length || !['CH', 'Switzerland'].includes(address?.addressCountry)
    || address.addressLocality?.trim().toLowerCase() !== 'spreitenbach' || String(address.postalCode) !== '8957'
    || (validThrough && !(Date.parse(validThrough) >= now))) return null;
  const requisitions = new Set();
  for (const [, href] of html.matchAll(/<a\b[^>]*\shref\s*=\s*["']([^"']+)["']/gi)) {
    let url;
    try { url = new URL(href); } catch { continue; }
    if (url.origin !== 'https://jobs.smartrecruiters.com' || url.username || url.password) continue;
    const id = /^\/JYSK\/([1-9]\d{14})(?:-[a-z0-9-]+)?\/?$/i.exec(url.pathname)?.[1];
    if (id) requisitions.add(id);
  }
  return requisitions.size === 1 ? [...requisitions][0] : null;
}

export async function fetchJyskRequisition(url, { fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  if (!/^https:\/\/jobs\.de\.jysk\.ch\/offene-stellen\/[a-z\d-]+$/.test(url)) return null;
  try {
    const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    return response.status === 200 && response.url === url
      ? jyskSpreitenbachRequisition(await response.text())
      : null;
  } catch {
    return null;
  }
}

export async function reconcileJyskRequisitions({
  jobs, priorJobs, observedJobs, moves, archivedJobs, fetchRequisition = fetchJyskRequisition,
}) {
  let kept = jobs;
  const coalesced = [];
  const observations = [...observedJobs];
  for (const { ownerId, duplicateId, duplicateUrl, requisitionId } of JYSK_REQUISITION_PAIRS) {
    const move = moves.find((entry) => entry.ownerId === ownerId);
    if (!move || move.fromCanton !== 'JU' || move.toCanton !== 'AG') continue;
    const owner = exactRow(kept, ownerId, move.sourcePostingUrl);
    const priorOwner = exactRow(priorJobs, ownerId, move.sourcePostingUrl);
    const duplicate = exactRow(kept, duplicateId, duplicateUrl);
    const observed = observedJobs.some((row) => row?.url === duplicateUrl);
    if (!owner || !priorOwner || !duplicate || duplicate.canton !== 'AG' || !observed
      || isHeldFromPublication(duplicate) || !duplicate.slug || !meetsSourceBodyFloor(sourceBodyForJob(duplicate))) continue;
    const exactRequisitions = await Promise.all([
      fetchRequisition(owner.url), fetchRequisition(duplicate.url),
    ]);
    if (exactRequisitions.some((value) => value !== requisitionId)) continue;
    const candidate = {
      ...structuredClone(duplicate), id: owner.id, url: owner.url,
      firstSeenAt: priorOwner.firstSeenAt || owner.firstSeenAt || priorOwner.crawledAt,
    };
    delete candidate.historicalJobRoutes;
    const historicalJobRoutes = mergeHistoricalJobRoutes(priorOwner, candidate);
    if (historicalJobRoutes) candidate.historicalJobRoutes = historicalJobRoutes;
    const priorDuplicate = exactRow(priorJobs, duplicateId, duplicateUrl);
    const originals = [...new Set([priorOwner, owner, duplicate, priorDuplicate].filter(Boolean))];
    const routeCensus = originals.map(publicRoutePaths);
    if (routeCensus.some((paths) => !paths)) continue;
    try {
      for (const original of originals) {
        if (original === duplicate) continue;
        transferSlugHistory(candidate, { ...original, canton: 'AG' }, 'jysk-exact-requisition', {
          allowDistinctRouteOwnership: true,
        });
      }
    } catch {
      continue;
    }
    const next = kept.filter((row) => row !== owner && row !== duplicate).concat(candidate);
    const relocation = planJobCantonRelocations({ moves: [move], activeJobs: next, archivedJobs });
    if (relocation.rejected.length || relocation.active.length < move.sources.length) continue;
    const directPaths = publicRoutePaths(candidate);
    if (!directPaths) continue;
    if (hasCompetingHandoffRoute(next, candidate, relocation.active)) continue;
    const servedPaths = new Set([...directPaths, ...relocation.active.map(({ source }) => source)]);
    if (routeCensus.some((paths) => [...paths].some((path) => !servedPaths.has(path)))) continue;
    kept = next;
    observations.push(candidate);
    coalesced.push({ ownerId, duplicateId, duplicateUrl, requisitionId,
      routes: [...new Set(routeCensus.flatMap((paths) => [...paths]))], move });
  }
  const superseded = new Set(coalesced.map(({ duplicateUrl }) => duplicateUrl));
  return { jobs: kept, coalesced, observedJobs: observations.filter((row) => !superseded.has(row?.url)) };
}

/** Check the route handoff on the actual payload at the archive/write boundary. */
export function validateJyskRequisitionHandoffs({ coalesced, priorJobs, finalJobs, archivedJobs }) {
  const exemptions = [];
  for (const { ownerId, duplicateId, duplicateUrl, requisitionId, routes, move } of coalesced) {
    const pair = JYSK_REQUISITION_PAIRS.find((entry) => entry.ownerId === ownerId);
    const owner = exactRow(finalJobs, ownerId, move.sourcePostingUrl);
    const previous = exactRow(priorJobs, duplicateId, duplicateUrl);
    if (pair?.duplicateId !== duplicateId || pair.duplicateUrl !== duplicateUrl
      || pair.requisitionId !== requisitionId || move.ownerId !== ownerId || !owner
      || isHeldFromPublication(owner) || finalJobs.some((row) => row.id === duplicateId || row.url === duplicateUrl)) {
      throw new Error(`JYSK exact requisition handoff refused for ${ownerId}: identity drift`);
    }
    const relocation = planJobCantonRelocations({ moves: [move], activeJobs: finalJobs, archivedJobs });
    const directPaths = publicRoutePaths(owner);
    const served = new Set([...(directPaths || []), ...relocation.active.map(({ source }) => source)]);
    const priorPaths = previous ? publicRoutePaths(previous) : [];
    if (relocation.rejected.length || !relocation.active.length || !directPaths || !priorPaths
      || hasCompetingHandoffRoute(finalJobs, owner, relocation.active)
      || [...routes, ...priorPaths].some((path) => !served.has(path))) {
      throw new Error(`JYSK exact requisition handoff refused for ${ownerId}: missing or competing route`);
    }
    if (previous) exemptions.push(previous);
  }
  return exemptions;
}
