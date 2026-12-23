import { articlesApiBase } from './articlesApiBase';
import type { BorderCrossingSlug } from '@/build-plugins/borderWaitData';

export interface BorderWaitRankingRow {
  slug: BorderCrossingSlug;
  rank: number;
  avgMinutes: number;
  totalSamples: number;
  trend: 'better' | 'worse' | 'flat';
  /** Week-over-week change in minutes (positive = slower). Null = no prior-week data. */
  deltaMinutes: number | null;
}

export interface BorderWaitRankingFunFacts {
  bestSlug: BorderCrossingSlug;
  worstSlug: BorderCrossingSlug;
  deltaMinutesPerCrossing: number;
  minutesPerYear: number;
  hoursPerYear: number;
  workingDaysLostPerYear: number;
}

export interface BorderWaitRankingMover {
  slug: BorderCrossingSlug;
  deltaMinutes: number;
}

export interface BorderWaitRankingMovers {
  improved: BorderWaitRankingMover[];
  worsened: BorderWaitRankingMover[];
}

export interface BorderWaitRankingSnapshot {
  updatedAt: string;
  windowDays: number;
  waitQuality?: string;
  /** Set by the generator when the latest week had too few verified readings. */
  suspended?: boolean;
  weekStart: string;
  weekEnd: string;
  ranking: BorderWaitRankingRow[];
  funFacts: BorderWaitRankingFunFacts | null;
  movers: BorderWaitRankingMovers | null;
}

const MAX_RANKING_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * The published edition, `'suspended'` when there is one but it was not made of
 * enough verified readings, or null when it cannot be read or is too old.
 *
 * Read from the articles API, where the corpus publishes it together with the
 * article. The copy under `/data/` had no writer left after the corpus moved
 * out of this repository and stayed at the week of 20–26 July 2026.
 */
export async function fetchBorderWaitRanking(): Promise<BorderWaitRankingSnapshot | 'suspended' | null> {
  try {
    const res = await fetch(`${articlesApiBase()}/border-wait-ranking.json`);
    if (!res.ok) return null;
    const data = (await res.json()) as BorderWaitRankingSnapshot;
    if (!data || !Array.isArray(data.ranking) || typeof data.updatedAt !== 'string') return null;
    if (data.suspended === true || data.waitQuality !== 'live') return 'suspended';
    const age = Date.now() - Date.parse(data.weekEnd);
    if (!(age >= 0 && age <= MAX_RANKING_AGE_MS)) return null;
    return data;
  } catch {
    return null;
  }
}
