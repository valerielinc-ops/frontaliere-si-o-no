import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseJsonNoDuplicates } from '../../scripts/lib/json-no-duplicates.mjs';
import { canonicalJobCanonExactVacancyPaths, exactVacancyPath, isExactVacancyOwnerId } from '../../scripts/lib/job-canon-exact-vacancy-paths.mjs';
import { iterateJsonArrayFile } from '../../scripts/lib/read-large-json.mjs';
import { localizedActiveJobSlug } from './activeJobPageSelection';
import { isCompanyHubNamespaceSlug, resolveJobCanton } from './cantonSection';
import { buildCanonicalJobDetailPath } from './jobDetailPath';
import { JOB_CANON_VACANCY_SHARD_PROOF } from '../../infra/cloudflare-worker/job-canon-vacancy-proof.js';
import type { ActiveJobSlugMapRow, JobCanonLocale } from './jobCanonBridgePaths';

interface ExactVacancyClaim {
  source: string;
  destination: string;
  ownerId: string;
  ownerUrl: string;
  proof?: typeof JOB_CANON_VACANCY_SHARD_PROOF;
  locale: JobCanonLocale;
  canton: string;
  sourceSlug: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function parseExactVacancyClaims(input: unknown): ExactVacancyClaim[] {
  if (!Array.isArray(input)) throw new Error('Invalid exact vacancy recovery policy');
  const sources = new Set<string>();
  const claims: ExactVacancyClaim[] = [];
  for (const row of input) {
    const usesProof = isObject(row) && Object.hasOwn(row, 'proof');
    if (!isObject(row) || Object.keys(row).length !== (usesProof ? 5 : 4)
      || (usesProof && row.proof !== JOB_CANON_VACANCY_SHARD_PROOF)
      || typeof row.source !== 'string' || typeof row.destination !== 'string'
      || typeof row.ownerId !== 'string' || !isExactVacancyOwnerId(row.ownerId)
      || typeof row.ownerUrl !== 'string') throw new Error('Malformed exact vacancy recovery claim');
    const owner = new URL(row.ownerUrl);
    if (owner.protocol !== 'https:' || owner.username || owner.password || owner.hash) {
      throw new Error('Invalid vacancy ATS owner URL');
    }
    const { locale, canton, slug } = exactVacancyPath(row.source);
    const proof: Pick<ExactVacancyClaim, 'proof'> = usesProof ? { proof: JOB_CANON_VACANCY_SHARD_PROOF } : {};
    canonicalJobCanonExactVacancyPaths({
      [row.source]: { destination: row.destination, ownerId: row.ownerId, ...proof },
    }, slug);
    if (sources.has(row.source)) throw new Error('Duplicate exact vacancy recovery source');
    sources.add(row.source);
    claims.push({
      source: row.source, destination: row.destination, ownerId: row.ownerId, ownerUrl: row.ownerUrl,
      locale: locale as JobCanonLocale, canton, sourceSlug: slug, ...proof,
    });
  }
  if (claims.some(({ destination }) => sources.has(destination))) throw new Error('Chained exact vacancy claims');
  return claims;
}

export function loadExactVacancyClaims(rootDir: string): ExactVacancyClaim[] {
  const file = path.join(rootDir, 'data', 'job-canonical-overrides.json');
  if (!existsSync(file)) return [];
  const policy = parseJsonNoDuplicates(readFileSync(file, 'utf8'), 'job-canonical-overrides.json');
  if (!isObject(policy)) throw new Error('Invalid job canonical overrides');
  return Object.hasOwn(policy, 'exactVacancyRedirects') ? parseExactVacancyClaims(policy.exactVacancyRedirects) : [];
}

export function stampExactVacancyDestination(html: string, buildId: string | null, stripBuildId: (value: string) => string) {
  if (!buildId) return html;
  if (!/^[0-9]+$/.test(buildId) || !html.includes('</head>')) throw new Error('Missing active vacancy generation');
  return stripBuildId(html).replace('</head>', `<meta name="ft-build-id" content="${buildId}"></head>`);
}

function matchesSourceHistory(row: Record<string, unknown>, claim: ExactVacancyClaim): boolean {
  const byLocale = row.previousSlugsByLocale;
  const localized = isObject(byLocale) ? byLocale[claim.locale] : undefined;
  if (Array.isArray(localized) && localized.includes(claim.sourceSlug)) return true;
  const global = row.previousSlugs;
  if (!Array.isArray(global) || !global.includes(claim.sourceSlug)) return false;
  return !isObject(byLocale) || !Object.values(byLocale)
    .some(value => Array.isArray(value) && value.includes(claim.sourceSlug));
}

export function bindExactVacancyClaims(
  claims: readonly ExactVacancyClaim[],
  aggregateFile: string,
  inActiveManifest: (path: string) => boolean,
  reserved: ReadonlySet<string>,
) {
  const scopedOwners = new Set(claims.map(({ ownerId }) => ownerId));
  const requestedUrls = new Set(claims.map(({ ownerUrl }) => ownerUrl));
  const ownerUrls = new Map<string, Set<string>>();
  const ownerCounts = new Map<string, number>();
  const sourceOwners = new Map<string, Set<string>>();
  for (const raw of iterateJsonArrayFile(aggregateFile)) {
    if (!isObject(raw)) continue;
    if (typeof raw.id === 'string' && scopedOwners.has(raw.id)) {
      ownerCounts.set(raw.id, (ownerCounts.get(raw.id) ?? 0) + 1);
    }
    for (const claim of claims) {
      if (!matchesSourceHistory(raw, claim) || resolveJobCanton(raw as ActiveJobSlugMapRow) !== claim.canton) continue;
      const owners = sourceOwners.get(claim.source) ?? new Set();
      owners.add(typeof raw.id === 'string' ? raw.id : '');
      sourceOwners.set(claim.source, owners);
    }
    if (typeof raw.url !== 'string' || !requestedUrls.has(raw.url)) continue;
    const ids = ownerUrls.get(raw.url) ?? new Set();
    ids.add(typeof raw.id === 'string' ? raw.id : '');
    ownerUrls.set(raw.url, ids);
  }
  const byTarget = new Map<string, ExactVacancyClaim[]>();
  for (const claim of claims) {
    const target = exactVacancyPath(claim.destination);
    const source = exactVacancyPath(claim.source);
    const sourceHistory = sourceOwners.get(claim.source);
    if (sourceHistory?.size !== 1 || !sourceHistory.has(claim.ownerId)
      || ownerCounts.get(claim.ownerId) !== 1 || ownerUrls.get(claim.ownerUrl)?.size !== 1
      || !ownerUrls.get(claim.ownerUrl)?.has(claim.ownerId)
      || !inActiveManifest(claim.destination) || inActiveManifest(claim.source)
      || reserved.has(source.slug) || reserved.has(target.slug)
      || isCompanyHubNamespaceSlug(source.slug, claim.locale)
      || isCompanyHubNamespaceSlug(target.slug, claim.locale)) {
      throw new Error(`Unproven exact vacancy recovery ownership for ${claim.source}`);
    }
    const targetClaims = byTarget.get(claim.destination) ?? [];
    targetClaims.push(claim);
    byTarget.set(claim.destination, targetClaims);
  }

  const scopedHistoryByJob = new Map<string, ExactVacancyClaim[]>();
  for (const claim of claims) {
    const scoped = scopedHistoryByJob.get(claim.ownerId) ?? [];
    scoped.push(claim);
    scopedHistoryByJob.set(claim.ownerId, scoped);
  }
  const observedTargets = new Map<string, string[]>();
  return {
    observeActiveRow(job: ActiveJobSlugMapRow) {
      const canton = resolveJobCanton(job);
      const id = String(job.id ?? '');
      for (const locale of ['it', 'en', 'de', 'fr'] as const) {
        const slug = localizedActiveJobSlug(job, locale);
        if (!slug) continue;
        const destination = buildCanonicalJobDetailPath(locale, job, slug, canton);
        if (!byTarget.has(destination)) continue;
        const owners = observedTargets.get(destination) ?? [];
        owners.push(id);
        observedTargets.set(destination, owners);
      }
    },
    scopeProjectedHistory(job: ActiveJobSlugMapRow): ActiveJobSlugMapRow {
      const claims = scopedHistoryByJob.get(String(job.id ?? ''));
      if (!claims || !job.previousSlugsByLocale) return job;
      const localized = { ...job.previousSlugsByLocale };
      const movedToExact = new Set<string>();
      for (const { locale, sourceSlug } of claims) {
        const history = localized[locale];
        if (!Array.isArray(history) || !history.includes(sourceSlug)) continue;
        localized[locale] = history.filter((slug) => slug !== sourceSlug);
        movedToExact.add(sourceSlug);
      }
      if (!movedToExact.size) return job;
      // Some crawlers duplicate localized history in the old flat field.
      // Retain genuinely global history, but do not unmask the flat duplicate
      // when moving the localized authority into the exact Worker slot.
      const legacyHistory = Array.isArray(job.previousSlugs)
        ? job.previousSlugs.filter((slug) => !movedToExact.has(slug))
        : job.previousSlugs;
      return { ...job, previousSlugs: legacyHistory, previousSlugsByLocale: localized };
    },
    finish() {
      const bySlug = new Map<string, ReturnType<typeof canonicalJobCanonExactVacancyPaths>>();
      for (const claim of claims) {
        const owners = observedTargets.get(claim.destination);
        if (owners?.length !== 1 || owners[0] !== claim.ownerId) {
          throw new Error(`Competing or absent exact vacancy owner for ${claim.destination}`);
        }
        const { slug } = exactVacancyPath(claim.source);
        const paths = bySlug.get(slug) ?? {};
        paths[claim.source] = {
          destination: claim.destination, ownerId: claim.ownerId, ...(claim.proof && { proof: claim.proof }),
        };
        bySlug.set(slug, paths);
      }
      return bySlug;
    },
  };
}
