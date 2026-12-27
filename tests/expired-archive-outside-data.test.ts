// Archive lane, a day later: what a kept page takes from outside its record.
// Its suggested jobs may be the ones of yesterday; robots, structured data, ads
// and the pages behind its links may not (union check of archive-page-facts).
import { expect, it } from 'vitest';

import { clean, complete, rowsOf, shortBuild, union, useLaneRoot, type Built, type Sweep } from './helpers/archiveLane';

useLaneRoot();

const pageOf = (built: Built, leaf: string) => Object.keys(built.tree).find((file) => file.startsWith('de/') && file.endsWith(`/${leaf}/index.html`))!;
const addressOf = (file: string) => `/${file.replace(/index\.html$/, '')}`;

it('renders again a page whose searches or visits changed, in any language', async () => {
  const names = ['alfa', 'bravo', 'charlie', 'delta'];
  const site: Sweep = { names, open: ['omega', 'psi'], shared: ['alfa'] };
  const plain = await complete(site);
  const [alias, bravo, charlie, delta] = ['it-sachbearbeitung-alfa-bern', ...['bravo', 'charlie', 'delta'].map((name) => `de-sachbearbeitung-${name}-bern`)].map((leaf) => pageOf(plain, leaf));
  const reference = await complete({ ...site, visited: [addressOf(charlie)] });
  // The Italian page of alfa belongs to another row: this one only names it.
  const now: Sweep = { ...site, names: [...names, 'omega'], closed: ['omega'], open: ['psi'], visited: [addressOf(bravo)], impressed: ['/cerca-lavoro-berna/it-sachbearbeitung-alfa-bern/'] };
  const today = await complete(now);
  expect(reference.tree[alias]).toMatch(/content="noindex/);
  expect(today.tree[alias]).not.toMatch(/content="noindex/);
  // A page with visits has more text and loads the ads sooner.
  expect([reference, today].map(({ tree }) => [bravo, charlie].map((page) => tree[page].includes('Informationen für Grenzgänger')))).toEqual([[false, true], [true, false]]);

  const short = await shortBuild(reference, {}, now);
  const { problems, counts } = union(today, short, reference);
  clean(problems);
  expect(short.archive).toMatch(/ demand=[1-9]\d* traffic=2 link=0 /);
  // Omega closed: still a page, so the others may go on suggesting it.
  expect(rowsOf(short, 'R')).toContain(delta);
  expect(reference.tree[delta]).toContain('/de-sachbearbeitung-omega-bern/');
  expect(today.tree[delta]).not.toContain('/de-sachbearbeitung-omega-bern/');
  expect(counts.keptWithOtherText).toBeGreaterThan(0);
}, 900_000);

it.each<[string, Sweep]>([
  ['is gone', { open: ['psi'] }],
  ['is only a hop to a new one', { open: ['omega', 'psi'], moved: ['omega'] }],
])('renders again the pages that link a job whose address %s', async (_, change) => {
  const reference = await complete({ open: ['omega', 'psi'] });
  const alfa = pageOf(reference, 'de-sachbearbeitung-alfa-bern');
  expect(reference.tree[alfa]).toContain('/de-sachbearbeitung-omega-bern/');
  const today = await complete(change);
  const short = await shortBuild(reference, {}, change);
  clean(union(today, short, reference).problems);
  expect(rowsOf(short, 'W')).toContain(alfa);
  expect(short.tree[alfa]).not.toContain('/de-sachbearbeitung-omega-bern/');
  expect(short.archive).toMatch(/ link=[1-9]/);
}, 900_000);
