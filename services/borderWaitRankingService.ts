import { cdnDataUrl } from './cdnDataBase';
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
  weekStart: string;
  weekEnd: string;
  ranking: BorderWaitRankingRow[];
  funFacts: BorderWaitRankingFunFacts | null;
  movers: BorderWaitRankingMovers | null;
}

const DATA_URL = '/data/border-wait-ranking.json';
const MAX_RANKING_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export async function fetchBorderWaitRanking(): Promise<BorderWaitRankingSnapshot | null> {
  try {
    const res = await fetch(cdnDataUrl(DATA_URL));
    if (!res.ok) return null;
    const data = (await res.json()) as BorderWaitRankingSnapshot;
    if (!data || data.waitQuality !== 'live' || !Array.isArray(data.ranking) || typeof data.updatedAt !== 'string') return null;
    const age = Date.now() - Date.parse(data.weekEnd);
    if (!(age >= 0 && age <= MAX_RANKING_AGE_MS)) return null;
    return data;
  } catch {
    return null;
  }
}
