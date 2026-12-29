/**
 * Employers counted once, whichever of its declared names an ad carries: the
 * two names of the Ente Ospedaliero Cantonale are one row, under the one most
 * ads use.
 */
import { employerProfileSlugForJob } from './employerProfileRecords.mjs';

interface EmployerAd {
  readonly company?: string;
  readonly companyKey?: string;
}

export function employerKey(job: EmployerAd): string {
  return employerProfileSlugForJob(job) || String(job.company ?? '').trim();
}

export function countEmployers(jobs: readonly EmployerAd[]): number {
  return new Set(jobs.map(employerKey).filter(Boolean)).size;
}

export interface RankedEmployer {
  /** Canonical slug of the employer, or its name when it has none. */
  readonly key: string;
  readonly name: string;
  readonly count: number;
}

/** Every employer with at least one named ad, most ads first. */
export function rankEmployers(jobs: readonly EmployerAd[]): RankedEmployer[] {
  const employers = new Map<string, Map<string, number>>();
  for (const job of jobs) {
    const name = String(job.company ?? '').trim();
    if (!name) continue;
    const key = employerKey(job);
    const names = employers.get(key) ?? new Map<string, number>();
    employers.set(key, names.set(name, (names.get(name) ?? 0) + 1));
  }
  return [...employers]
    .map(([key, names]) => ({
      key,
      name: [...names].reduce((top, entry) => (entry[1] > top[1] ? entry : top))[0],
      count: [...names.values()].reduce((sum, count) => sum + count, 0),
    }))
    .sort((a, b) => b.count - a.count);
}

/** The employers with the most ads, most ads first. */
export function topEmployersByAds(jobs: readonly EmployerAd[], limit = 6): Array<{ name: string; count: number }> {
  return rankEmployers(jobs).slice(0, limit).map(({ name, count }) => ({ name, count }));
}
