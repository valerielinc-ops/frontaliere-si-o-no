import { AGGREGATE_KEY } from '@/build-plugins/shared/cantonSection';
import { normalizeCitySlug } from '@/build-plugins/shared/cantonCities';
import { resolveJobLinkCanton } from '@/build-plugins/shared/jobLinkCanton';
import { matchProfessionTitle } from '../scripts/lib/profession-taxonomy.mjs';
import { sanitizeJobTitle } from './relatedSearchClusters';
import { normalizeSearchText } from './textUtils';

/** The fields the existing JobBoard related-job scorer reads. */
export interface SimilarJobCandidate {
  id: string;
  slug?: string;
  title: string;
  company?: string;
  location: string;
  canton: string;
  category?: string;
  validThrough?: string;
  crawledAt?: string;
  displayPostingDate?: string;
  url?: string;
  source?: string;
}

export type SimilarJobComputer<T extends SimilarJobCandidate> = (
  source: T,
  pool: T[],
  limit?: number,
  nowMs?: number,
) => T[];

/** Keep only public listing fields needed for a safe after-send match and link. */
export function toSimilarJobCandidate(value: unknown): SimilarJobCandidate | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const id = String(record.id || '').trim();
  const slug = String(record.slug || '').trim();
  const title = String(record.title || '').trim();
  const location = String(record.addressLocality || record.location || '').trim();
  const canton = String(record.canton || '').trim();
  if (!id || !slug || !title || !location || !canton) return null;
  return {
    id, slug, title,
    company: String(record.company || '').trim(),
    location,
    canton,
    category: String(record.category || '').trim(),
    ...(typeof record.validThrough === 'string' ? { validThrough: record.validThrough } : {}),
    ...(typeof record.crawledAt === 'string' ? { crawledAt: record.crawledAt } : {}),
    ...(typeof record.displayPostingDate === 'string' ? { displayPostingDate: record.displayPostingDate } : {}),
    ...(typeof record.url === 'string' ? { url: record.url } : {}),
    ...(typeof record.source === 'string' ? { source: record.source } : {}),
  };
}

function normalizeUrlForDedup(raw: string): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    url.hash = '';
    return `${url.origin}${url.pathname}${url.search}`.toLowerCase();
  } catch {
    return value.toLowerCase();
  }
}

/** Shared stable identity for the JobBoard and post-send related-job surfaces. */
export function buildListingDedupKey(job: SimilarJobCandidate): string {
  const id = String(job.id ?? '').trim();
  if (id) return `id|${id}`;
  const company = normalizeSearchText(job.company || '');
  const title = normalizeSearchText(sanitizeJobTitle(job.title));
  const location = normalizeSearchText(job.location);
  const url = normalizeUrlForDedup(job.url || '');
  const source = normalizeSearchText(job.source || '');
  if (url) return `url|${url}`;
  return `meta|${company}|${title}|${location}|${source}`;
}

const professionByJob = new WeakMap<object, string | null>();

function jobProfession(job: SimilarJobCandidate): string | null {
  let profession = professionByJob.get(job);
  if (profession === undefined) {
    profession = matchProfessionTitle(job.title) ?? null;
    professionByJob.set(job, profession);
  }
  return profession;
}

/** 2 = same profession, 1 = same specific category, 0 = another trade. */
function similarTradeRank(source: SimilarJobCandidate, target: SimilarJobCandidate): 0 | 1 | 2 {
  const profession = jobProfession(source);
  if (profession && jobProfession(target) === profession) return 2;
  // `other` is the bucket of the unclassified, not a shared trade.
  return target.category === source.category && source.category !== 'other' ? 1 : 0;
}

function sameTrade(source: SimilarJobCandidate, candidate: SimilarJobCandidate): boolean {
  const profession = matchProfessionTitle(source.title) ?? null;
  return Boolean(profession) && (matchProfessionTitle(candidate.title) ?? null) === profession;
}

function samePlace(source: SimilarJobCandidate, candidate: SimilarJobCandidate): boolean {
  const sourcePlace = normalizeCitySlug(String(source.location || '').split(',')[0]);
  return Boolean(sourcePlace) && normalizeCitySlug(String(candidate.location || '').split(',')[0]) === sourcePlace;
}

function sameEmployer(source: SimilarJobCandidate, candidate: SimilarJobCandidate): boolean {
  const company = normalizeSearchText(source.company || '');
  return Boolean(company) && normalizeSearchText(candidate.company || '') === company;
}

function notExpired(candidate: SimilarJobCandidate, nowMs: number): boolean {
  const expiresAt = Date.parse(candidate.validThrough || '');
  return Number.isNaN(expiresAt) || expiresAt >= nowMs;
}

export type SimilarJobMatchReason = 'category' | 'location' | 'company' | 'other';

/** Why a job was surfaced, in the same priority order as the shared scorer. */
export function describeSimilarJobMatchReason(source: SimilarJobCandidate, target: SimilarJobCandidate): SimilarJobMatchReason {
  if (similarTradeRank(source, target) > 0) return 'category';
  if (samePlace(source, target)) return 'location';
  if (sameEmployer(source, target)) return 'company';
  return 'other';
}

/** Existing JobBoard ranking, shared by the detail page and after-send offers. */
export function computeSimilarJobs<T extends SimilarJobCandidate>(source: T, pool: T[], limit = 6, nowMs = Date.now()): T[] {
  const sourceKey = buildListingDedupKey(source);
  const sourceCanton = resolveJobLinkCanton(source);
  const withScore = pool
    .filter((job) => job.slug && job.slug !== source.slug
      && buildListingDedupKey(job) !== sourceKey
      && !(Date.parse(job.validThrough || '') < nowMs))
    .map((job) => {
      const match = similarTradeRank(source, job) * 4
        + (samePlace(source, job) ? 2 : 0)
        + (sameEmployer(source, job) ? 1 : 0);
      const sameCanton = match > 0 && sourceCanton !== AGGREGATE_KEY && resolveJobLinkCanton(job) === sourceCanton;
      const score = sameCanton ? match + 16 : match;
      const freshness = new Date(job.crawledAt || job.displayPostingDate || '').getTime();
      return { job, score, freshness };
    })
    .filter((item) => item.score > 0);
  return withScore
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : b.freshness - a.freshness))
    .slice(0, limit)
    .map(({ job }) => job);
}

/**
 * Select up to three related jobs after the order is sent. The existing
 * JobBoard scorer is injected so both surfaces keep the same ranking logic;
 * callers pass its current active inventory, while this wrapper enforces the
 * sent state, same trade, same normalized place and canton, expiry, and cap.
 */
export function findAfterSendRelatedJobs<T extends SimilarJobCandidate>(
  state: string,
  source: T | null | undefined,
  activePool: readonly T[],
  computeSimilarJobs: SimilarJobComputer<T>,
  nowMs = Date.now(),
): T[] {
  if (state !== 'submitted' || !source || !String(source.id || '').trim() || !activePool.length) return [];

  const sourceCanton = resolveJobLinkCanton(source);
  if (!sourceCanton || sourceCanton === AGGREGATE_KEY || !normalizeCitySlug(String(source.location || '').split(',')[0])) return [];

  const candidates = activePool.filter((candidate) => candidate.id !== source.id
    && resolveJobLinkCanton(candidate) === sourceCanton
    && samePlace(source, candidate)
    && sameTrade(source, candidate)
    && notExpired(candidate, nowMs));
  if (!candidates.length) return [];

  return computeSimilarJobs(source, candidates, 3, nowMs).slice(0, 3);
}
