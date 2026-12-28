export type SimilarTopPercent = 0 | 50;
export type SimilarTopGroup = 'test' | 'control';

export const SIMILAR_TOP_SALT: 'v11-similar-top-2026-12';

export function similarTopPercent(env?: Record<string, string | undefined>): SimilarTopPercent;
export function similarTopGroup(id: string, percent: SimilarTopPercent): SimilarTopGroup | null;
