import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { iterateJsonArrayFile } from '../../scripts/lib/read-large-json.mjs';
import { sourcePostingUrlHref } from '../../scripts/lib/job-identity.mjs';
import { hasSinglePostingToken, postingIdentityRouteKey } from '../../scripts/lib/single-posting-identity.mjs';
import { parseJsonNoDuplicates } from '../../scripts/lib/json-no-duplicates.mjs';
import { buildCanonicalJobDetailPath } from './jobDetailPath';
import { ALL_CANTON_CODES, resolveCantonFromSection, resolveCantonGroup } from './cantonSection';
import { JOB_CANON_LOCALES, type JobCanonLocale, type ActiveJobSlugMapRow } from './jobCanonBridgePaths';
import { localizedActiveJobSlug } from './activeJobPageSelection';
import { activeJobEmittedRouteSlugsForLocale } from '../../scripts/lib/active-job-route-slug.mjs';
import { postingRoleWords, slugNamesRole } from './slugNamesRole';

const SCHEMA = 'job-canon-preprep-active-owners-v2';
export const jobCanonOwnerHandoff = 'data/job-canon-active-owners.json';
const leaf = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const stableId = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const sha256 = /^[a-f0-9]{64}$/;
const revision = /^[a-f0-9]{40}$/;
const buildId = /^[1-9][0-9]*$/;
const ownerKey = (locale: JobCanonLocale, slug: string) => JSON.stringify([locale, slug]);
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

type Owner = { id: string; ats: string; sameRecord?: true };
type RouteOwner = Owner & { route: string };
type LocaleLeaves = Partial<Record<JobCanonLocale, string[]>>;
type SourceClaim = [string, string, string, LocaleLeaves] | [string, null, null, LocaleLeaves];
interface SourceOwners {
  forAlias(locale: JobCanonLocale, slug: string): RouteOwner | null | undefined;
  forPath(path: string): Owner | null | undefined;
  admitsPhysicalBridge(path: string, job: unknown): boolean;
  matchesArchive(path: string, job: unknown): boolean;
}
export type JobCanonAliasAdmission = (locale: JobCanonLocale, slug: string, target: string, sourcePath?: string) => boolean;

/**
 * `sameRecord` also identifies a row whose URL names no single posting (a PDF, a
 * careers page), by its id and that URL: enough to recognise the record again
 * after prep, never to tell that two ids are one vacancy. Only alias redirects
 * use it: physical copies and archive matches keep the strict rule. The result
 * is marked, because such a page can later hold another vacancy under the same
 * id: a redirect on it also needs the old slug to name the current role.
 */
function postingOwner(
  row: unknown,
  { archived = false, sameRecord = false }: { archived?: boolean; sameRecord?: boolean } = {},
): Owner | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const { id, sourceIdentity, url } = row as { id?: unknown; sourceIdentity?: unknown; url?: unknown };
  if (typeof id !== 'string' || !stableId.test(id)) return null;
  const archivedUrl = archived && (url == null || url === '')
    && typeof sourceIdentity === 'string' && sourceIdentity.startsWith('url:') ? sourceIdentity.slice(4) : null;
  const postingUrl = archivedUrl ?? url;
  if (typeof postingUrl !== 'string' || postingUrl.trim() !== postingUrl) return null;
  const href = sourcePostingUrlHref(postingUrl);
  if (!href) return null;
  const parsed = new URL(href);
  const identity = 'url:' + href;
  if (parsed.username || parsed.password) return null;
  if (hasSinglePostingToken(identity)) return { id, ats: digest(postingIdentityRouteKey(identity)) };
  return sameRecord ? { id, ats: digest('record:' + identity), sameRecord: true } : null;
}

function addUnique<K, V>(map: Map<K, V | null>, key: K, value: V, equal: (a: V, b: V) => boolean): void {
  const prior = map.get(key);
  if (prior === undefined) map.set(key, value);
  else if (prior !== null && !equal(prior, value)) map.set(key, null);
}

function sameOwner(a: Owner, b: Owner): boolean {
  return a.id === b.id && a.ats === b.ats;
}

// Owner evidence requires an explicit canton. The rendering resolver also
// accepts more inputs, but inferred locations and truncated names are not proof.
export function explicitCantonScope(canton: unknown): string | null {
  if (typeof canton !== 'string' || !canton.trim()) return null;
  const scope = resolveCantonGroup(canton);
  return scope && ALL_CANTON_CODES.includes(scope) ? scope : null;
}

export function captureJobCanonActiveOwners(files: readonly string[], sourceSha: string, generation: string, sliceTree: string): string {
  if (!revision.test(sourceSha) || !buildId.test(generation) || !revision.test(sliceTree) || files.length === 0) {
    throw new Error('[job-canon] invalid pre-prep owner inventory inputs');
  }
  const claims: SourceClaim[] = [];
  for (const file of files) {
    for (const raw of iterateJsonArrayFile(file)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('[job-canon] active crawler slice contains a non-record');
      }
      const record = raw as ActiveJobSlugMapRow & { expired?: unknown; expiredAt?: unknown };
      if (record.expired || record.expiredAt) continue;
      const owner = postingOwner(record, { sameRecord: true });
      const canton = explicitCantonScope(record.canton);
      if (!canton) continue;
      const leaves: LocaleLeaves = {};
      for (const locale of JOB_CANON_LOCALES) {
        for (const { slug } of activeJobEmittedRouteSlugsForLocale(record, locale)) {
          if (!leaf.test(slug)) continue;
          const route = buildCanonicalJobDetailPath(locale, canton, slug);
          if (routeCanton(locale, route) !== canton) continue;
          (leaves[locale] ??= []).push(slug);
        }
      }
      if (Object.keys(leaves).length) {
        claims.push(owner ? [canton, owner.id, owner.ats, leaves] : [canton, null, null, leaves]);
      }
    }
  }
  return JSON.stringify({ schema: SCHEMA, sourceSha, generation, sliceTree, sliceCount: files.length, claims }) + '\n';
}

/** The canton of a canonical job detail path, or null for any other path. */
export function routeCanton(locale: JobCanonLocale, route: string): string | null {
  const pieces = route.split('/');
  if (pieces[0] !== '' || pieces.at(-1) !== '' || pieces.length !== (locale === 'it' ? 4 : 5)) return null;
  if (locale !== 'it' && pieces[1] !== locale) return null;
  const slug = pieces.at(-2)!;
  const canton = resolveCantonFromSection(locale, pieces.at(-3)!);
  return canton && ALL_CANTON_CODES.includes(canton) && leaf.test(slug) && buildCanonicalJobDetailPath(locale, canton, slug) === route ? canton : null;
}

export function loadJobCanonSourceOwners(
  rootDir: string,
  env: NodeJS.ProcessEnv = process.env,
): SourceOwners | null {
  const { JOB_CANON_ACTIVE_OWNER_SHA256: expected, GITHUB_SHA: sourceSha, DEPLOY_BUILD_ID: generation } = env;
  if (!expected && env.JOB_CANON_ACTIVE_OWNER_REQUIRED !== '1') return null;
  if (!expected || !sha256.test(expected) || !sourceSha || !revision.test(sourceSha)
      || !generation || !buildId.test(generation)) {
    throw new Error('[job-canon] pre-prep owner authority is missing or invalid');
  }
  const bytes = fs.readFileSync(path.join(rootDir, jobCanonOwnerHandoff));
  if (digest(bytes) !== expected) throw new Error('[job-canon] pre-prep owner inventory digest mismatch');
  const snapshot = parseJsonNoDuplicates(bytes.toString('utf8'), 'pre-prep owner inventory') as {
    schema?: unknown;
    sourceSha?: unknown;
    generation?: unknown;
    sliceTree?: unknown;
    sliceCount?: unknown;
    claims?: unknown;
  };
  if (snapshot?.schema !== SCHEMA || snapshot.sourceSha !== sourceSha || snapshot.generation !== generation
      || typeof snapshot.sliceTree !== 'string' || !revision.test(snapshot.sliceTree)
      || typeof snapshot.sliceCount !== 'number' || !Number.isSafeInteger(snapshot.sliceCount) || snapshot.sliceCount <= 0 || !Array.isArray(snapshot.claims)) {
    throw new Error('[job-canon] pre-prep owner inventory has the wrong source, scope or generation');
  }
  const exactOwners = new Map<string, Owner | null>();
  const protectedOwners = new Map<string, RouteOwner | null>();
  for (const claim of snapshot.claims) {
    if (!Array.isArray(claim) || claim.length !== 4) throw new Error('[job-canon] invalid owner claim');
    const [canton, id, ats, leaves] = claim;
    if (typeof canton !== 'string' || !ALL_CANTON_CODES.includes(canton) || !leaves
        || typeof leaves !== 'object' || Array.isArray(leaves) || !Object.keys(leaves).length) {
      throw new Error('[job-canon] invalid owner claim scope');
    }
    const unknown = id === null && ats === null;
    if (!unknown && (typeof id !== 'string' || !stableId.test(id) || typeof ats !== 'string' || !sha256.test(ats))) {
      throw new Error('[job-canon] invalid owner claim identity');
    }
    for (const [name, slugs] of Object.entries(leaves)) {
      const locale = name as JobCanonLocale;
      if (!JOB_CANON_LOCALES.includes(locale) || !Array.isArray(slugs) || slugs.length === 0
          || slugs.some((slug) => typeof slug !== 'string' || !leaf.test(slug))
          || new Set(slugs).size !== slugs.length) {
        throw new Error('[job-canon] invalid owner claim locale or leaf');
      }
      for (const slug of slugs) {
        const route = buildCanonicalJobDetailPath(locale, canton, slug);
        if (routeCanton(locale, route) !== canton) throw new Error('[job-canon] invalid owner claim canton');
        const key = ownerKey(locale, slug);
        if (unknown) {
          exactOwners.set(route, null);
          protectedOwners.set(key, null);
        } else {
          addUnique(exactOwners, route, { id, ats }, sameOwner);
          addUnique(protectedOwners, key, { route, id, ats }, (a, b) => a.route === b.route && sameOwner(a, b));
        }
      }
    }
  }
  return {
    forAlias: (locale, slug) => protectedOwners.get(ownerKey(locale, slug)),
    forPath: (route) => exactOwners.get(route),
    admitsPhysicalBridge: (route, job) => {
      const claimant = exactOwners.get(route);
      if (claimant === undefined) return true;
      const candidate = postingOwner(job);
      return Boolean(claimant && candidate && sameOwner(claimant, candidate));
    },
    matchesArchive: (route, record) => {
      const claimant = exactOwners.get(route);
      const archive = postingOwner(record, { archived: true });
      return Boolean(claimant && archive && sameOwner(claimant, archive));
    },
  };
}

export function bindJobCanonActiveOwnerAdmission(
  source: SourceOwners | null,
  rootDir: string,
  slugMapPath: string,
  isRendered: (route: string) => boolean,
): JobCanonAliasAdmission | null {
  if (!source) return null;
  // Join the projection to actual final routes, then to the prepared posting.
  // The public slug map carries an ID but no ATS URL.
  const destinations = new Map<string, string | null>();
  for (const raw of iterateJsonArrayFile(slugMapPath)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('[job-canon] invalid final slug map row');
    const job = raw as ActiveJobSlugMapRow;
    const canton = explicitCantonScope(job.canton);
    for (const locale of JOB_CANON_LOCALES) {
      const slug = localizedActiveJobSlug(job, locale);
      if (!slug || !canton) continue;
      const route = buildCanonicalJobDetailPath(locale, job, slug, canton);
      if (!isRendered(route)) continue;
      const id = typeof job.id === 'string' && stableId.test(job.id) ? job.id : null;
      if (id === null) destinations.set(route, null);
      else addUnique(destinations, route, id, (a, b) => a === b);
    }
  }

  const preparedOwners = new Map<string, Owner | null>();
  const sameRecordRoles = new Map<string, ReturnType<typeof postingRoleWords>>();
  for (const row of iterateJsonArrayFile(path.join(rootDir, 'data/jobs.json'))) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('[job-canon] invalid prepared job row');
    const { id } = row as { id?: unknown };
    if (typeof id !== 'string' || !stableId.test(id)) continue;
    const owner = postingOwner(row, { sameRecord: true });
    if (owner) addUnique(preparedOwners, id, owner, sameOwner);
    else preparedOwners.set(id, null);
    if (!owner?.sameRecord) continue;
    // Two different postings under one id and one generic URL: neither is proven.
    const roles = postingRoleWords(row as Parameters<typeof postingRoleWords>[0]);
    const prior = sameRecordRoles.get(id);
    if (prior === undefined) sameRecordRoles.set(id, roles);
    else if (JSON.stringify(prior) !== JSON.stringify(roles)) preparedOwners.set(id, null);
  }
  return (locale, slug, target, sourcePath) => {
    const targetRoute = target.endsWith('/') ? target : target + '/';
    const globalClaimant = sourcePath === undefined ? source.forAlias(locale, slug) : undefined;
    // A prefix naming the one exact canonical route cannot redirect that
    // request. Every other redirect must prove the destination's owner.
    if (globalClaimant?.route === targetRoute) return true;
    const claimant = sourcePath === undefined ? globalClaimant : source.forPath(sourcePath);
    if (claimant === undefined) return true;
    const targetId = destinations.get(targetRoute);
    const targetOwner = targetId ? preparedOwners.get(targetId) : null;
    if (!claimant || !targetOwner || !sameOwner(claimant, targetOwner)
      || routeCanton(locale, targetRoute) === null) return false;
    // In doubt the old address stays as it was: see `postingOwner`.
    const roles = targetOwner.sameRecord ? sameRecordRoles.get(targetOwner.id) : undefined;
    return roles === undefined || slugNamesRole(slug, roles);
  };
}
