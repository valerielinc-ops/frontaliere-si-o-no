// Archive lane, a day later: postings that closed, opened again, changed or left
// the archive, through all the plugins that follow, in a language other than
// Italian. Short build plus kept pages = complete site of the new data.
import { expect, it } from 'vitest';

import { clean, complete, restOfBuild, rowsOf, shortBuild, union, useLaneRoot, type Sweep } from './helpers/archiveLane';

useLaneRoot();

it('writes the same site with new data, where addresses online are dropped too', async () => {
  const names = ['alfa', 'bravo', 'charlie', 'delta'];
  const reference = await complete({ names, then: restOfBuild });
  // It shows the archived postings, so it depends on who is counted as online.
  expect(reference.tree['de/jobs-im-tessin/alle/index.html']).toContain('/de-sachbearbeitung-alfa-bern/');
  const now: Sweep = { names: [...names, 'echo'], open: ['charlie'], edited: ['bravo'], then: restOfBuild };
  const short = await shortBuild(reference, {}, now);
  clean(union(await complete(now), short, reference).problems);
  expect(rowsOf(short, 'R').join(' ')).toMatch(/-alfa-bern/);
  expect(rowsOf(short, 'R').join(' ')).not.toMatch(/-(bravo|charlie|echo)-bern/);
  expect(rowsOf(short, 'W').join(' ')).toMatch(/-bravo-bern/);
  expect(rowsOf(short, 'D').join(' ')).toMatch(/-charlie-bern/);
}, 300_000);
