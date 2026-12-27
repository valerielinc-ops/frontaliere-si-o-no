/** «Benchmark salari» under the job list led to the home page. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildPath } from '@/services/router';

const source = readFileSync(resolve(__dirname, '..', 'components/community/JobBoard.tsx'), 'utf8');

describe('salary benchmark link of the job board', () => {
  it('points at the salary comparison, in every language', () => {
    expect(source).toMatch(/href=\{buildPath\(\{ activeTab: 'stats', statsSubTab: 'salary-compare' \}, locale\)\}[^<]*>\s*<Calculator[^\n]*\n\s*\{t\('seoLinks\.jobBoard\.salary'\)\}/);
    expect((['it', 'en', 'de', 'fr'] as const).map((locale) => buildPath({ activeTab: 'stats', statsSubTab: 'salary-compare' }, locale))).toEqual([
      '/statistiche/confronta-stipendi/',
      '/en/statistics/compare-salaries/',
      '/de/statistiken/gehaelter-vergleichen/',
      '/fr/statistiques/comparer-salaires/',
    ]);
  });
});

// Identical ads from several publishers share one row: counting rows on the
// phone gave «di 1401» next to «1408 offerte» on the same screen.
describe('mobile «showing N of M» line', () => {
  it('counts the ads, as every other count of the list does', () => {
    expect(source).toContain("t('jobBoard.showingNJobs', { count: String(displayJobs.length), total: String(filteredJobs.length) })");
  });
});
