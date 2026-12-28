import fs from 'node:fs';
import path from 'node:path';
import { readJsonFile } from './read-large-json.mjs';
import { readAllAttr, readAttr, readMetaContent, readTagByAttr } from './html-attr.mjs';
import { sourcePostingUrlHref } from './job-identity.mjs';
import { jobDetailOwnershipRouteClaimsFor } from './published-slug-stability.mjs';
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
  const confirmedByUrl = new Map(confirmed.map((job) => [sourcePostingUrlHref(job.url), job]));
  return storedJobs.map((row) => {
    if (!exactOwner(row) || storedJobs.filter((job) => job.id === row.id || job.url === row.url).length !== 1) return row;
    const url = sourcePostingUrlHref(row.url);
    const current = confirmedByUrl.get(url);
    if (current?.id === row.id && current.canton === row.canton && !unresolvedUrls.has(url) && isWorkplaceVerificationHeld(row)) {
      const held = row.workplaceVerificationHold.routes;
      const currentKeys = new Set(currentRoutes(current).map(({ locale, path }) => `${locale}:${path}`));
      if (Array.isArray(held) && held.length && held.every(({ locale, path }) => currentKeys.has(`${locale}:${path}`))) {
        const { workplaceVerificationHold, ...released } = row;
        return released;
      }
    }
    if (!unresolvedUrls.has(url) || confirmedByUrl.has(url) || isWorkplaceVerificationHeld(row)) return row;
    const routes = currentRoutes(row);
    if (!routes.length) return row;
    return { ...row, workplaceVerificationHold: { kind: 'medimeo-source-workplace-unresolved', routes } };
  });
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

// Fast publication may resume when each exact route serves the full-build hold page.
export function isMedimeoWorkplaceContinuityHtml(html, { ownerId, sourceUrl, path: route }) {
  if (typeof html !== 'string' || html.includes('"JobPosting"')) return false;
  const canonical = `https://frontaliereticino.ch${route}`;
  return readAllAttr(html, 'data-workplace-hold-owner').includes(ownerId)
    && readAllAttr(html, 'href').includes(sourceUrl)
    && readAttr(readTagByAttr(html, 'rel', 'canonical'), 'href') === canonical
    && readMetaContent(html, 'robots').split(',').map((part) => part.trim()).includes('noindex');
}
