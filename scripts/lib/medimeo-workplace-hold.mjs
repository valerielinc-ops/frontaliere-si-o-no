import fs from 'node:fs';
import path from 'node:path';
import { readJsonFile } from './read-large-json.mjs';
import { sourcePostingUrlHref } from './job-identity.mjs';
import { jobDetailOwnershipRouteClaimsFor } from './published-slug-stability.mjs';
import { restoreExistingSlugIdentity } from './slug-history-journal.mjs';
import { isWorkplaceVerificationHeld } from './translation-publication-hold.mjs';

// Two exact already-published postings have disjoint historical route claims.
// The Neuchâtel posting is excluded because five routes also name another archive posting.
const OWNERS = new Map([
  ['medimeo-edd2b251dd18', 'https://medimeo.ch/job/oberaerztin-oberarzt-psychiatrie-privatklinik-80-100-eine-neue-klinik-von-anfang-an-mitpraegen-3858/'],
  ['medimeo-6e126e98e651', 'https://medimeo.ch/job/oberaerztin-oberarzt-gynaekologie-50-80-operieren-ohne-geburtshilfe-im-geregelten-tagesdienst-3867/'],
]);

const pathWithSlash = (path) => `${path.replace(/\/+$/, '')}/`;

function exactOwner(job) {
  return job?.companyKey === 'medimeo' && OWNERS.get(job.id) === job.url;
}

function currentRoutes(row) {
  const claims = jobDetailOwnershipRouteClaimsFor(row, { expired: false });
  if (!claims.length || claims.some(({ resolved, path }) => !resolved || !path)) return [];
  return claims.map(({ locale, path }) => ({ locale, path: pathWithSlash(path) }));
}

/** Transitions apply only after a successful exact, source-backed observation. */
export function prepareMedimeoWorkplaceHolds(storedJobs, { unresolved = [], confirmed = [] } = {}) {
  const unresolvedUrls = new Set(unresolved.map((url) => sourcePostingUrlHref(url)));
  const confirmedUrls = new Set(confirmed.map((job) => sourcePostingUrlHref(job.url)));
  return storedJobs.map((row) => {
    if (!exactOwner(row) || storedJobs.filter((job) => job.id === row.id || job.url === row.url).length !== 1) return row;
    const url = sourcePostingUrlHref(row.url);
    if (!unresolvedUrls.has(url) || confirmedUrls.has(url) || isWorkplaceVerificationHeld(row)) return row;
    const routes = currentRoutes(row);
    if (!routes.length) return row;
    return { ...row, workplaceVerificationHold: { kind: 'medimeo-source-workplace-unresolved', routes } };
  });
}

/** Apply release only to a fresh row that passes the exact source and historical route checks.
 * Keeping the prior row held prevents soft exits from publishing an unmerged vacancy.
 */
export function restoreConfirmedMedimeoWorkplaceRows(stored, incoming, { unresolved = [], confirmed = [] } = {}) {
  const unresolvedUrls = new Set(unresolved.map((url) => sourcePostingUrlHref(url)));
  const confirmedByUrl = Map.groupBy(confirmed, (job) => sourcePostingUrlHref(job.url));
  return incoming.map((fresh) => {
    if (!exactOwner(fresh)) return fresh;
    const url = sourcePostingUrlHref(fresh.url);
    const observations = confirmedByUrl.get(url);
    const prior = stored.filter((job) => job.id === fresh.id || sourcePostingUrlHref(job.url) === url);
    if (unresolvedUrls.has(url) || observations?.length !== 1 || observations[0].id !== fresh.id
      || observations[0].canton !== fresh.canton || prior.length !== 1
      || incoming.filter((job) => job.id === fresh.id || sourcePostingUrlHref(job.url) === url).length !== 1) return fresh;
    const [row] = prior;
    if (!exactOwner(row) || row.canton !== fresh.canton || !isWorkplaceVerificationHeld(row)) return fresh;
    const [candidate] = restoreExistingSlugIdentity([row], [fresh], { source: 'medimeo-workplace-confirmed' }).jobs;
    const held = row.workplaceVerificationHold.routes;
    const current = new Set(currentRoutes(candidate).map(({ locale, path }) => `${locale}:${path}`));
    if (!hasExactMedimeoHeldPublicationRoutes(row) || current.size !== held.length
      || !held.every(({ locale, path }) => current.has(`${locale}:${path}`))) return fresh;
    return { ...candidate, workplaceVerificationHold: null };
  });
}

export function hasExactMedimeoHeldPublicationRoutes(row) {
  if (!exactOwner(row) || !isWorkplaceVerificationHeld(row)) return false;
  const held = row.workplaceVerificationHold.routes;
  const known = new Set(currentRoutes(row).map(({ path, locale }) => `${locale}:${path}`));
  return Array.isArray(held) && held.length > 0 && held.length === known.size
    && held.every((route) => route && known.has(`${route.locale}:${route.path}`))
    && new Set(held.map(({ locale, path }) => `${locale}:${path}`)).size === known.size;
}

/** The full and additive publishers consult the same immutable route census. */
export function medimeoWorkplaceContinuityRoutes(rows) {
  const routes = [];
  const claimed = new Set();
  for (const row of rows.filter(isWorkplaceVerificationHeld)) {
    if (!exactOwner(row) || rows.filter((job) => job.id === row.id || job.url === row.url).length !== 1) {
      throw new Error('Medimeo workplace hold has ambiguous posting ownership');
    }
    const known = new Set(currentRoutes(row).map(({ path, locale }) => `${locale}:${path}`));
    const held = row.workplaceVerificationHold.routes;
    if (!Array.isArray(held) || !held.length || held.length !== known.size) {
      throw new Error(`Incomplete Medimeo hold route census for ${row.id}`);
    }
    for (const { locale, path } of held) {
      if (!known.has(`${locale}:${path}`) || claimed.has(path)) {
        throw new Error(`Invalid Medimeo hold route for ${row.id}`);
      }
      claimed.add(path);
      routes.push({ locale, path, ownerId: row.id, sourceUrl: row.url });
    }
  }
  return routes;
}

export function readMedimeoWorkplaceContinuity(rootDir) {
  const file = path.join(rootDir, 'data', 'jobs', 'by-crawler', 'medimeo.json');
  if (!fs.existsSync(file)) return [];
  const payload = readJsonFile(file);
  if (!Array.isArray(payload?.jobs)) throw new Error('Malformed Medimeo job slice');
  return medimeoWorkplaceContinuityRoutes(payload.jobs);
}
