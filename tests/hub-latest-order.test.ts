import { describe, expect, it } from 'vitest';
import {
  compareHubLatestJobs,
  hubShownPostingMs,
  pickHubLatestJobs,
} from '../build-plugins/shared/hubLatestOrder';
import { resolveRolloutPostingDate } from '../scripts/lib/job-posting-date-rollout.mjs';

// Invented fixtures. `crawledAt` is deliberately "today" on the undated
// postings: that is the field the old order used and the card never shows.
const CRAWLED_TODAY = '2026-12-05T06:00:00.000Z';

const reported = (id: string, day: string) => ({
  id, postingDateSource: 'reported', datePosted: `${day}T08:00:00Z`, crawledAt: CRAWLED_TODAY,
});
const undated = (id: string, firstSeenAt: string) => ({
  id, postingDateSource: 'first-seen', firstSeenAt, crawledAt: CRAWLED_TODAY,
});

describe('hub "latest jobs" order follows the date the card shows', () => {
  const jobs = [
    undated('u-luglio', '2026-07-14T10:00:00Z'),
    reported('r-dic', '2026-12-04'),
    reported('r-nov', '2026-11-20'),
    undated('u-dic', '2026-12-03T09:00:00Z'),
  ];

  it('sorts descending by resolveRolloutPostingDate, not by crawledAt', () => {
    const sorted = [...jobs].sort(compareHubLatestJobs);
    expect(sorted.map((j) => j.id)).toEqual(['r-dic', 'u-dic', 'r-nov', 'u-luglio']);
    const shown = sorted.map((j) => Date.parse(resolveRolloutPostingDate(j, () => '') as string));
    expect(shown).toEqual([...shown].sort((a, b) => b - a));
  });

  it('breaks ties by id and puts jobs without a shown date last', () => {
    const tie = [reported('b', '2026-12-01'), reported('a', '2026-12-01'), { id: 'z', crawledAt: CRAWLED_TODAY }];
    expect(hubShownPostingMs(tie[2])).toBe(0);
    expect([...tie].sort(compareHubLatestJobs).map((j) => j.id)).toEqual(['a', 'b', 'z']);
  });

  it('keeps 12 cards: linkability is applied before the cut', () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      reported(`j${String(i).padStart(2, '0')}`, `2026-12-${String(20 - i).padStart(2, '0')}`.replace('2026-12-20', '2026-11-30')));
    // the 5 newest are not canonical pages
    const sorted = [...many].sort(compareHubLatestJobs);
    const blocked = new Set(sorted.slice(0, 5).map((j) => j.id));
    const picked = pickHubLatestJobs(many, 12, (j) => (blocked.has(j.id) ? null : `/x/${j.id}/`));
    expect(picked).toHaveLength(12);
    expect(picked.every(({ job }) => !blocked.has(job.id))).toBe(true);
    expect(picked.map(({ job }) => job.id)).toEqual(sorted.slice(5, 17).map((j) => j.id));
  });

  it('grid and ItemList share one selection: an unlinkable job among the first 12 is skipped in both', () => {
    const thirteen = Array.from({ length: 13 }, (_, i) => reported(`k${String(i).padStart(2, '0')}`, `2026-11-${String(30 - i).padStart(2, '0')}`));
    const newest = [...thirteen].sort(compareHubLatestJobs)[0].id;
    const hrefFor = (j: { id: string }) => (j.id === newest ? null : `/x/${j.id}/`);
    const grid = pickHubLatestJobs(thirteen, 12, hrefFor);
    // the plugin hands this very array to the ItemList (linkableCollectionJobs = linkableCantonJobs)
    const itemList = grid.map(({ job, href }) => ({ id: job.id, href }));
    expect(grid).toHaveLength(12);
    expect(itemList.map((x) => x.id)).toEqual(grid.map((x) => x.job.id));
    expect(itemList.some((x) => x.id === newest)).toBe(false);
    expect(itemList.map((x) => x.id)).toEqual([...thirteen].sort(compareHubLatestJobs).slice(1).map((j) => j.id));
  });
});
