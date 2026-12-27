// Archive lane, on the plugins that run after the jobs one and see a dist
// without the kept pages: short build plus kept pages = complete site.
// The Italian site, whose full list has a second page that only the kept ones
// fill; see expired-archive-new-data.test.ts for another language.
import { expect, it } from 'vitest';

import { JOBS_PAGE_SIZE } from '../build-plugins/seoHubsData';
import { clean, complete, restOfBuild, rowsOf, shortBuild, union, useLaneRoot, type Sweep } from './helpers/archiveLane';

useLaneRoot();

it('writes the same site whether the archive pages are in dist or only online', async () => {
  // Two addresses per posting in the list.
  const names = Array.from({ length: JOBS_PAGE_SIZE / 2 + 2 }, (_, index) => `n${index}`);
  const site: Sweep = { locale: 'it', names, open: ['aperta'], then: restOfBuild };
  const reference = await complete(site);
  expect(reference.tree).toHaveProperty(['cerca-lavoro-ticino/tutti/page-2/index.html']);
  expect(reference.tree['cerca-lavoro-ticino/index.html']).toContain('/cerca-lavoro-ticino/tutti/page-2/');
  const short = await shortBuild(reference, {}, site);
  expect(rowsOf(short, 'R').length).toBeGreaterThan(JOBS_PAGE_SIZE);
  clean(union(reference, short, reference, true).problems);
}, 300_000);
