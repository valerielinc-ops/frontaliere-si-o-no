import { assembleUrlKey, identityUrlKey } from './job-url-key.mjs';
import { stableStringify } from './stable-stringify.mjs';

function normalizeSpace(value = '') {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * Whether a stored crawler row carries anything that can become a published
 * job route or stable posting identity.
 *
 * Rows with only company/source metadata are quarantine bookkeeping, not
 * indexable vacancies. Keep route-bearing rows in quality metrics even when
 * their URL is temporarily absent: a slug, id, or historical route still
 * represents publication that must not be hidden from an audit.
 *
 * @param {object} job
 * @returns {boolean}
 */
export function hasPublishedRouteIdentity(job = {}) {
  if (!job || typeof job !== 'object') return false;
  const slugByLocale = job.slugByLocale && typeof job.slugByLocale === 'object'
    ? Object.values(job.slugByLocale)
    : [];
  const previousSlugsByLocale = job.previousSlugsByLocale && typeof job.previousSlugsByLocale === 'object'
    ? Object.values(job.previousSlugsByLocale).flatMap((slugs) => (
      Array.isArray(slugs) ? slugs : []
    ))
    : [];
  return [
    job.url,
    job.applyUrl,
    job.slug,
    job.id,
    job.externalId,
    job.jobId,
    ...slugByLocale,
    ...(Array.isArray(job.previousSlugs) ? job.previousSlugs : []),
    ...previousSlugsByLocale,
  ].some((value) => String(value || '').trim());
}

// Identity URL normalization now lives in the shared scripts/lib/job-url-key.mjs
// (identityUrlKey variant) alongside the crawl-time merge key and the
// assemble-time dedup key, so all three are visible — and their intentional
// divergences documented — in one place. Behavior unchanged; pinned by
// tests/job-url-key.test.ts.
function normalizeIdentityUrl(value = '') {
  return identityUrlKey(value);
}

function normalizeLocaleMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [key, inner] of Object.entries(value)) {
    if (Array.isArray(inner)) {
      out[key] = inner.map((item) => normalizeSpace(item)).filter(Boolean);
    } else {
      out[key] = normalizeSpace(inner);
    }
  }
  return out;
}

function identityFallback(job = {}) {
  return stableStringify({
    title: normalizeSpace(job.title || ''),
    company: normalizeSpace(job.company || ''),
    location: normalizeSpace(job.location || ''),
  });
}

function normalizeDeclaredSourceIdentity(value = '') {
  const sourceIdentity = normalizeSpace(value);
  if (!sourceIdentity) return '';
  return /^id:/iu.test(sourceIdentity)
    ? `id:${sourceIdentity.slice(3).trim().toLowerCase()}`
    : sourceIdentity;
}

export function buildStableJobIdentity(job = {}) {
  const rawUrl = normalizeIdentityUrl(job.url || '');
  if (rawUrl) return `url:${rawUrl}`;

  const rawId = normalizeSpace(job.id || job.externalId || job.jobId || '');
  if (rawId) return `id:${rawId.toLowerCase()}`;

  const rawSlug = normalizeSpace(job.slug || job.slugByLocale?.it || '');
  if (rawSlug) return `slug:${rawSlug.toLowerCase()}`;

  return `fallback:${identityFallback(job)}`;
}

function addStableIdentityForRecord(ids, record = {}) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return;

  const url = normalizeSpace(record.url ?? '');
  if (url) ids.add(buildStableJobIdentity({ url }));

  const rawId = normalizeSpace(record.id || record.externalId || record.jobId || '');
  if (rawId) ids.add(`id:${rawId.toLowerCase()}`);

  const sourceIdentity = normalizeDeclaredSourceIdentity(record.sourceIdentity);
  if (sourceIdentity) ids.add(sourceIdentity);
}

/**
 * The Swiss McDonald's portal identifies a vacancy by its complete
 * requisition, including the numeric suffix. The language and role path
 * may change. A merged archive's sourceIdentityHistory is not own evidence.
 * Returns null for contradictory own requisitions and an empty string
 * when neither own field names a McDonald's requisition.
 */
export function mcdoExactPostingIdentity(record = {}) {
  const direct = record?.sourceIdentity?.startsWith?.('url:') ? record.sourceIdentity.slice(4) : '';
  let identity = '';
  for (const value of [record?.url, direct]) {
    try {
      const url = new URL(value);
      if (url.origin !== 'https://jobs.mcdonalds.ch' || url.username || url.password) continue;
      const match = /^\/[a-z]{2}-ch\/[^/]+\/job\/(P8-\d+-\d+)\/?$/iu.exec(url.pathname);
      if (!match) continue;
      const key = `req:mcdonalds.ch:${match[1].toLowerCase()}`;
      if (identity && identity !== key) return null;
      identity = key;
    } catch {
      // No exact first-party posting URL on this field.
    }
  }
  return identity;
}

/** Stable posting identities explicitly carried by an active or archived row. */
export function stablePostingIdentities(record = {}) {
  const mcdoIdentity = mcdoExactPostingIdentity(record);
  if (mcdoIdentity === null) return new Set();
  if (mcdoIdentity) return new Set([mcdoIdentity]);
  const ids = new Set();
  addStableIdentityForRecord(ids, record);

  const history = Array.isArray(record?.sourceIdentityHistory) ? record.sourceIdentityHistory : [];
  for (const entry of history) addStableIdentityForRecord(ids, entry);

  return ids;
}

/**
 * Source-posting identities an expired archive record declares: its own URL
 * or job id when present, the `sourceIdentity` written by the archivers, and
 * every identity a dedup merge recorded in `sourceIdentityHistory`.
 *
 * @param {object} expiredJob archive record
 * @returns {Set<string>} stable-job identities (possibly empty)
 */
export function archiveRecordSourceIdentities(expiredJob = {}) {
  return stablePostingIdentities(expiredJob);
}

/**
 * Explicit source-posting identities declared by a record and its merge
 * history. Raw `id` fields and URLs are auxiliary stable identities, not
 * declarations; source identities retain the same `id:` normalization used
 * by stablePostingIdentities, while other declared values remain exact.
 *
 * @param {object} record
 * @returns {Set<string>}
 */
export function declaredSourcePostingIdentities(record = {}) {
  const mcdoIdentity = mcdoExactPostingIdentity(record);
  if (mcdoIdentity === null) return new Set();
  if (mcdoIdentity) return new Set([mcdoIdentity]);
  const identities = new Set();
  if (!record || typeof record !== 'object' || Array.isArray(record)) return identities;

  const add = (value) => {
    const identity = normalizeDeclaredSourceIdentity(value);
    if (identity) identities.add(identity);
  };

  add(record.sourceIdentity);
  const history = Array.isArray(record.sourceIdentityHistory) ? record.sourceIdentityHistory : [];
  for (const entry of history) add(entry?.sourceIdentity);
  return identities;
}

/**
 * Whether an expired archive record may describe `activeJob`'s posting.
 *
 * Merging an archive record's routes into an active job is only correct when
 * both describe the SAME posting. Explicit `sourceIdentity` declarations on
 * either record and in its sourceIdentityHistory are stronger than auxiliary
 * URL/raw-id identities: when both sides declare source identities, they must
 * intersect, even if an auxiliary identity overlaps. If only one side declares
 * source identities, preserve the established stable-identity matching so a
 * current URL or raw id can still confirm that one-sided declaration. The
 * legacy fallback remains only for records where neither side has any stable
 * identity, because the caller's exact route/title/company/location evidence
 * is the only available proof in that deliberately bounded case.
 *
 * @param {object} expiredJob archive record
 * @param {object} activeJob candidate active owner
 * @returns {boolean}
 */
export function archiveRecordNamesPosting(expiredJob = {}, activeJob = {}) {
  const archivedMcdo = mcdoExactPostingIdentity(expiredJob);
  const activeMcdo = mcdoExactPostingIdentity(activeJob);
  if (archivedMcdo !== '' || activeMcdo !== '') return Boolean(archivedMcdo && archivedMcdo === activeMcdo);
  const expiredDeclaredIds = declaredSourcePostingIdentities(expiredJob);
  const activeDeclaredIds = declaredSourcePostingIdentities(activeJob);
  if (expiredDeclaredIds.size > 0 && activeDeclaredIds.size > 0) {
    return [...expiredDeclaredIds].some((identity) => activeDeclaredIds.has(identity));
  }

  const expiredIds = archiveRecordSourceIdentities(expiredJob);
  const activeIds = stablePostingIdentities(activeJob);
  if (expiredIds.size === 0 && activeIds.size === 0) return true;
  return [...expiredIds].some((identity) => activeIds.has(identity));
}

/**
 * Identity of a record in the assembled jobs population.
 *
 * URL keys deliberately retain hash fragments, matching the assembler's
 * deduplication semantics. Other identity fallbacks remain stable-job keys.
 */
export function buildAssembledJobIdentity(job = {}) {
  const rawUrl = assembleUrlKey(job.url);
  if (rawUrl) return `url:${rawUrl}`;
  return buildStableJobIdentity(job);
}

/** Normalize a source-posting URL exactly as the positive-identity guard does. */
export function sourcePostingUrlHref(value) {
  try {
    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    return parsed.href;
  } catch { return null; }
}

/**
 * URL identities declared by an orphan or archive record.
 * Keeps path case and fragments, matching the positive-identity guard.
 */
export function sourcePostingUrlHrefs(historical = {}) {
  const source = historical && typeof historical === 'object' ? historical : {};
  const sourceUrls = [source.sourceUrl, source.url];
  const identities = [source.sourceIdentity, ...safeArray(source.sourceIdentityHistory).map((entry) => entry?.sourceIdentity)];
  for (const identity of identities) {
    if (typeof identity === 'string' && identity.startsWith('url:')) sourceUrls.push(identity.slice(4));
  }
  return new Set(sourceUrls.map(sourcePostingUrlHref).filter(Boolean));
}

/** Positive posting proof for inferred slug aliases; similar titles are not identity. */
export function hasSameJobSourcePosting(historical = {}, active = {}) {
  const priorMcdo = mcdoExactPostingIdentity(historical);
  const activeMcdo = mcdoExactPostingIdentity(active);
  if (priorMcdo !== '' || activeMcdo !== '') return Boolean(priorMcdo && priorMcdo === activeMcdo);
  const targetHref = sourcePostingUrlHref(active.url);
  if (!targetHref) return false;
  // Unlike legacy dedup keys, positive proof preserves path case AND fragments.
  // /AbC and /abc, or two #job.id values, can name different vacancies.
  return sourcePostingUrlHrefs(historical).has(targetHref);
}

export function comparableJobShape(job = {}) {
  return {
    title: normalizeSpace(job.title || ''),
    company: normalizeSpace(job.company || ''),
    companyKey: normalizeSpace(job.companyKey || ''),
    location: normalizeSpace(job.location || ''),
    canton: normalizeSpace(job.canton || ''),
    url: normalizeSpace(job.url || ''),
    applyUrl: normalizeSpace(job.applyUrl || ''),
    slug: normalizeSpace(job.slug || ''),
    description: normalizeSpace(job.description || ''),
    requirements: safeArray(job.requirements).map((item) => normalizeSpace(item)).filter(Boolean),
    postedDate: normalizeSpace(job.postedDate || ''),
    contract: normalizeSpace(job.contract || ''),
    category: normalizeSpace(job.category || ''),
    salaryMin: job.salaryMin ?? null,
    salaryMax: job.salaryMax ?? null,
    titleByLocale: normalizeLocaleMap(job.titleByLocale),
    descriptionByLocale: normalizeLocaleMap(job.descriptionByLocale),
    requirementsByLocale: normalizeLocaleMap(job.requirementsByLocale),
    slugByLocale: normalizeLocaleMap(job.slugByLocale),
  };
}

export function jobsDiffer(previousJob = {}, currentJob = {}) {
  return stableStringify(comparableJobShape(previousJob)) !== stableStringify(comparableJobShape(currentJob));
}
