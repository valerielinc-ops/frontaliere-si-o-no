import { AGGREGATE_KEY } from '@/build-plugins/shared/cantonSection';
import { normalizeCitySlug } from '@/build-plugins/shared/cantonCities';
import { resolveJobLinkCanton } from '@/build-plugins/shared/jobLinkCanton';
import { matchProfessionTitle } from '../scripts/lib/profession-taxonomy.mjs';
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
  };
}

function sameTrade(source: SimilarJobCandidate, candidate: SimilarJobCandidate): boolean {
  const profession = matchProfessionTitle(source.title) ?? null;
  return Boolean(profession) && (matchProfessionTitle(candidate.title) ?? null) === profession;
}

function samePlace(source: SimilarJobCandidate, candidate: SimilarJobCandidate): boolean {
  const sourcePlace = normalizeCitySlug(String(source.location || '').split(',')[0]);
  return Boolean(sourcePlace) && normalizeCitySlug(String(candidate.location || '').split(',')[0]) === sourcePlace;
}

function notExpired(candidate: SimilarJobCandidate, nowMs: number): boolean {
  const expiresAt = Date.parse(candidate.validThrough || '');
  return Number.isNaN(expiresAt) || expiresAt >= nowMs;
}

/** Exact existing JobBoard ranking for a caller's already-filtered job pool. */
export function computeSimilarJobs<T extends SimilarJobCandidate>(source: T, pool: T[], limit = 6, nowMs = Date.now()): T[] {
  const sourceId = String(source.id || '').trim();
  const sourceSlug = String(source.slug || '').trim();
  const sourceCanton = resolveJobLinkCanton(source);
  const sourceProfession = matchProfessionTitle(source.title) ?? null;
  if (!sourceProfession || !sourceCanton || sourceCanton === AGGREGATE_KEY) return [];

  const withScore = pool
    .filter((candidate) => Boolean(String(candidate.id || '').trim())
      && (!sourceId || String(candidate.id || '').trim() !== sourceId)
      && !(sourceSlug && candidate.slug === sourceSlug)
      && !(Date.parse(candidate.validThrough || '') < nowMs))
    .map((candidate) => {
      const sameProfession = (matchProfessionTitle(candidate.title) ?? null) === sourceProfession;
      const inSamePlace = samePlace(source, candidate);
      const sameEmployer = Boolean(normalizeSearchText(source.company || '')
        && normalizeSearchText(candidate.company || '') === normalizeSearchText(source.company || ''));
      const match = (sameProfession ? 8 : 0) + (inSamePlace ? 2 : 0) + (sameEmployer ? 1 : 0);
      const sameCanton = match > 0 && resolveJobLinkCanton(candidate) === sourceCanton;
      const score = sameCanton ? match + 16 : match;
      const freshness = new Date(candidate.crawledAt || candidate.displayPostingDate || '').getTime();
      return { candidate, score, freshness };
    })
    .filter((item) => item.score > 0);
  return withScore
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : b.freshness - a.freshness))
    .slice(0, limit)
    .map(({ candidate }) => candidate);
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
