import { AGGREGATE_KEY } from '@/build-plugins/shared/cantonSection';
import { normalizeCitySlug } from '@/build-plugins/shared/cantonCities';
import { resolveJobLinkCanton } from '@/build-plugins/shared/jobLinkCanton';
import { matchProfessionTitle } from '../scripts/lib/profession-taxonomy.mjs';

/** The fields the existing JobBoard related-job scorer reads. */
export interface SimilarJobCandidate {
  id: string;
  slug?: string;
  title: string;
  company: string;
  location: string;
  canton: string;
  category: string;
  validThrough?: string;
}

export type SimilarJobComputer<T extends SimilarJobCandidate> = (
  source: T,
  pool: T[],
  limit?: number,
) => T[];

function sameTrade(source: SimilarJobCandidate, candidate: SimilarJobCandidate): boolean {
  const profession = matchProfessionTitle(source.title) ?? null;
  if (profession && (matchProfessionTitle(candidate.title) ?? null) === profession) return true;
  return candidate.category === source.category && source.category !== 'other';
}

function samePlace(source: SimilarJobCandidate, candidate: SimilarJobCandidate): boolean {
  const sourcePlace = normalizeCitySlug(String(source.location || '').split(',')[0]);
  return Boolean(sourcePlace) && normalizeCitySlug(String(candidate.location || '').split(',')[0]) === sourcePlace;
}

function notExpired(candidate: SimilarJobCandidate, nowMs: number): boolean {
  const expiresAt = Date.parse(candidate.validThrough || '');
  return Number.isNaN(expiresAt) || expiresAt >= nowMs;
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
  if (state !== 'submitted' || !source || !activePool.length) return [];

  const sourceCanton = resolveJobLinkCanton(source);
  if (!sourceCanton || sourceCanton === AGGREGATE_KEY || !normalizeCitySlug(String(source.location || '').split(',')[0])) return [];

  const candidates = activePool.filter((candidate) => candidate.id !== source.id
    && resolveJobLinkCanton(candidate) === sourceCanton
    && samePlace(source, candidate)
    && sameTrade(source, candidate)
    && notExpired(candidate, nowMs));
  if (!candidates.length) return [];

  return computeSimilarJobs(source, candidates, 3).slice(0, 3);
}
