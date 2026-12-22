import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SOURCE = readFileSync(
  resolve(__dirname, '../../components/community/BlogArticles.tsx'),
  'utf8',
);

function routeBlock(start: string, end: string): string {
  const startAt = SOURCE.indexOf(start);
  const endAt = SOURCE.indexOf(end, startAt);
  expect(startAt, `missing route block start: ${start}`).toBeGreaterThan(-1);
  expect(endAt, `missing route block end: ${end}`).toBeGreaterThan(startAt);
  return SOURCE.slice(startAt, endAt);
}

describe('BlogArticles related job links', () => {
  it.each([
    {
      name: 'inline teaser',
      start: '{relatedJobs.slice(0, 2).map(job => {',
      end: '/* Related jobs (cross-linking) */',
    },
    {
      name: 'related jobs grid',
      start: '{relatedJobs.map(job => {',
      end: '/* Editorial transparency disclosure',
    },
  ])('uses one persisted slug for both href and navigateTo in the $name', ({ start, end }) => {
    const block = routeBlock(start, end);
    expect(block).toContain('activeJobPersistedSlugForLocale(job, locale) || job.id');
    expect(block).toContain("href={buildPath({ activeTab: 'job-board', jobBoardCanton: resolveJobCanton(job), jobSlug })}");
    expect(block).toContain("nav.navigateTo('job-board', jobSlug, resolveJobCanton(job))");
  });
});
