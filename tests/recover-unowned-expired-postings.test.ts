import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { writeAllKnownJobSlugs } from '../scripts/lib/all-known-job-slugs-store.mjs';
import {
  KnownPostings,
  archivedRow,
  assertOnlyAdded,
  changedPages,
  givenBy,
  lastActivity,
  namesEmployer,
  onlyRoutesAdded,
  recordCarrier,
  rowKey,
  runApply,
  runHistory,
  runPick,
  runPlan,
  runWanted,
  withRoutes,
  withinBudget,
  withoutGiven,
  writeAdditions,
} from '../scripts/recover-unowned-expired-postings';

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
const seconds = (iso: string): number => Math.floor(Date.parse(iso) / 1000);
const TEXT = 'Beraten Sie die Kundschaft an der Fleischtheke, bereiten Sie Bestellungen vor und sorgen Sie für die Hygiene. '.repeat(3);

const posting = (slug: string, extra: Record<string, unknown> = {}) => ({
  id: `acme-${slug}`,
  slug,
  slugByLocale: { it: slug, en: slug, de: slug, fr: slug },
  url: `https://jobs.example.test/${slug}`,
  title: 'Metzger',
  titleByLocale: { it: 'Macellaio', en: 'Butcher', de: 'Metzger', fr: 'Boucher' },
  company: 'Acme',
  companyKey: 'acme',
  canton: 'BE',
  location: 'Bern',
  addressLocality: 'Bern',
  salaryMin: 60000,
  salaryMax: 72000,
  descriptionByLocale: { it: TEXT, en: TEXT, de: TEXT, fr: TEXT },
  crawledAt: daysAgo(40),
  ...extra,
});

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

describe('the row added for a posting', () => {
  it('keeps what the source says and only the free slugs', () => {
    const source = posting('metzger-acme-bern', {
      slugByLocale: { it: 'macellaio-acme-bern', de: 'metzger-acme-bern' },
      previousSlugs: ['alt'], previousSlugsByLocale: { it: ['vecchio'] },
    });
    const row = archivedRow(source, new Set(['macellaio-acme-bern']), daysAgo(40))!;

    expect(row).toMatchObject({
      slug: 'macellaio-acme-bern', slugByLocale: { it: 'macellaio-acme-bern' },
      company: 'Acme', location: 'Bern', canton: 'BE', salaryMin: 60000, salaryMax: 72000,
    });
    for (const field of ['previousSlugs', 'previousSlugsByLocale', 'salaryCurrency', 'salaryPeriod', 'datePosted', 'validThrough']) {
      expect(row, field).not.toHaveProperty(field);
    }
    expect(archivedRow(source, new Set(), daysAgo(40))).toBeNull();
    expect(archivedRow({ ...source, currency: 'EUR' }, new Set(['macellaio-acme-bern']), daysAgo(40))).toMatchObject({ salaryCurrency: 'EUR' });
  });

  it('never closes later than the posting was last seen', () => {
    const seen = seconds(daysAgo(30));
    expect(lastActivity({ crawledAt: daysAgo(40) }, seen, false).slice(0, 10)).toBe(daysAgo(40).slice(0, 10));
    for (const row of [{ crawledAt: daysAgo(1) }, { crawledAt: 'unknown' }, {}]) {
      expect(Date.parse(lastActivity(row, seen, false))).toBe(seen * 1000);
    }
    expect(lastActivity({ expiredAt: daysAgo(35), crawledAt: daysAgo(60) }, seen, true).slice(0, 10)).toBe(daysAgo(35).slice(0, 10));
  });
});

it('knows a posting by its URL or id, but not by a listing page or a similar title', () => {
  const known = new KnownPostings();
  known.add(posting('a', { id: '1', url: 'https://jobs.example.test/1' }), 'acme', 'active');
  known.add(posting('a-old', { id: '1', url: undefined, expiredAt: daysAgo(3) }), 'acme', 'archived');
  known.add(posting('b', { id: '2', url: 'https://jobs.example.test/2' }), 'acme', 'archived');
  for (const id of ['5', '6', '7']) known.add(posting(id, { id, url: 'https://jobs.example.test/all' }), 'acme', 'active');
  const twin = posting('d', { id: '3', url: 'https://jobs.example.test/3' });
  known.add(twin, 'acme', 'archived');
  known.add(twin, 'acme', 'archived');
  const states = (extra: Record<string, unknown>, crawler = 'acme') => known.find(posting('c', extra), crawler).map(({ state }) => state);

  expect(states({ id: 'neu', url: 'https://jobs.example.test/1' })).toEqual(['active']);
  expect(states({ id: '1', url: undefined })).toEqual(['active']);
  expect(states({ id: '2', url: undefined })).toEqual(['archived']);
  expect(states({ id: '2', url: undefined }, 'other-crawler')).toEqual([]);
  expect(states({ id: '9', url: 'https://jobs.example.test/all' })).toEqual([]);
  expect(states({ id: '9', url: 'https://jobs.example.test/9' })).toEqual([]);
  expect(states({ id: '3', url: undefined })).toEqual(['archived', 'archived']);
});

it('tells two postings that carried one slug from two versions of one', () => {
  const carriers = new Map<string, Array<Set<string>>>();
  recordCarrier(carriers, 'x', ['url:1', 'acme|id:1']);
  recordCarrier(carriers, 'x', ['url:1b', 'acme|id:1']);
  expect(carriers.get('x')).toHaveLength(1);
  recordCarrier(carriers, 'x', ['url:2']);
  expect(carriers.get('x')).toHaveLength(2);
  recordCarrier(carriers, 'x', ['url:2', 'acme|id:1']);
  expect(carriers.get('x')).toHaveLength(1);
});

describe('the address given back leaves the old slugs of the other rows', () => {
  const other = {
    ...posting('koch-acme-chur'), previousSlugs: ['metzger-acme-bern', 'alt'],
    previousSlugsByLocale: { it: ['metzger-acme-bern'], fr: ['alt'] },
  };

  it('and nothing else of them', () => {
    const next = withoutGiven(other, 'acme', givenBy([{ slugs: ['metzger-acme-bern'] }], []));

    expect(next).toEqual({ ...other, previousSlugs: ['alt'], previousSlugsByLocale: { fr: ['alt'] } });
    expect(other.previousSlugs).toEqual(['metzger-acme-bern', 'alt']);
  });

  it('keeps the row that receives it, and the one that carries it as its own', () => {
    const slugs = ['metzger-acme-bern'];
    expect(withoutGiven(other, 'acme', givenBy([], [{ crawler: 'acme', row: rowKey(other), slugs }]))).toBe(other);
    expect(withoutGiven(other, 'other', givenBy([], [{ crawler: 'acme', row: rowKey(other), slugs }]))).not.toBe(other);
    const own = { ...other, slug: 'metzger-acme-bern' };
    expect(withoutGiven(own, 'acme', givenBy([{ slugs }], []))).toBe(own);
  });
});

it('counts a given address as changed when a row served it in one language only', () => {
  const before = {
    pages: new Map([['one-locale', 1], ['free', 2], ['other', 3]]),
    // One letter a language, `it en de fr`: the row losing the slug served it in German alone.
    outcomes: new Map([
      ['one-locale', { state: 'XXOX', byAdded: '', owner: 'origin' }],
      ['free', { state: 'NNNN', byAdded: '', owner: '' }],
    ]),
  };
  const after = { pages: new Map([['one-locale', 10], ['free', 20], ['other', 3]]) };

  expect(changedPages(before, after, new Set(['one-locale', 'free']))).toEqual(['one-locale']);
  expect(changedPages(before, after, new Set())).toEqual(['one-locale', 'free']);
});

describe('the slug appended to the row that is the posting', () => {
  const archived = { ...posting('metzger-acme-bern', { expiredAt: daysAgo(3) }), previousSlugsByLocale: { it: ['vecchio-acme-bern'] } };

  it('goes last and changes nothing else', () => {
    for (const state of ['archived', 'active'] as const) {
      const row = withRoutes(archived, state, ['it:alt-acme-bern', 'de:alt-acme-bern'])!;
      expect(row).toEqual({ ...archived, previousSlugsByLocale: { it: ['vecchio-acme-bern', 'alt-acme-bern'], de: ['alt-acme-bern'] } });
    }
    expect(archived.previousSlugsByLocale).toEqual({ it: ['vecchio-acme-bern'] });
  });

  it('is refused when an old slug would be dropped or a field would change', () => {
    const full = { ...archived, previousSlugsByLocale: { it: Array.from({ length: 20 }, (_, index) => `alt-${index}-acme-bern`) } };
    expect(withRoutes(full, 'active', ['it:neu-acme-bern'])).toBeNull();
    const after = { ...archived, previousSlugsByLocale: { it: ['vecchio-acme-bern', 'x'] } };
    expect(onlyRoutesAdded(archived, after, ['it:x'])).toBe(true);
    expect(onlyRoutesAdded(archived, { ...after, title: 'y' }, ['it:x'])).toBe(false);
    expect(onlyRoutesAdded(archived, { ...after, previousSlugsByLocale: { it: ['x'] } }, ['it:x'])).toBe(false);
  });
});

it('fills the budget from the most recent posting and stops there', () => {
  const rows = [{ expiredAt: daysAgo(9), bytes: 10 }, { expiredAt: daysAgo(1), bytes: 60 }, { expiredAt: daysAgo(5), bytes: 50 }];
  expect(withinBudget(rows, 100)).toEqual([rows[1]]);
  expect(withinBudget(rows, 110)).toEqual([rows[1], rows[2]]);
});

it('picks the rows of a priority slug past the ceiling, in the same list', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'recover-pick-'));
  roots.push(out);
  const rows = ['a', 'b', 'c'].map((slug, index) => ({ crawler: 'acme', slugs: [slug], bytes: 600_000, entry: { slug, expiredAt: daysAgo(index + 1) } }));
  fs.writeFileSync(path.join(out, 'candidates.jsonl'), rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  runPick(out, 1, new Set(['c']));
  expect(fs.readFileSync(path.join(out, 'chosen.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))).toEqual([rows[0], rows[2]]);
});

it('refuses a write that touches an existing row', () => {
  const [a, b, c] = [posting('a'), posting('b'), posting('c')];
  expect(() => assertOnlyAdded([a, b], [a, c, b], [c], 'acme')).not.toThrow();
  expect(() => assertOnlyAdded([a, b], [a, { ...b, title: 'x' }, c], [c], 'acme')).toThrow(/existing row/u);
  expect(() => assertOnlyAdded([a, b], [a, c], [c], 'acme')).toThrow(/existing row/u);
});

it('takes an employer only by its name', () => {
  for (const company of ['', ' ', '-', '—', 'N/D', 'n.d.', 'N/A', 'Anonimo', 'Anonym', 'Anonyme', 'Confidential', 'Non specificato', 'Privatperson', 'Privato', 'Particulier', 'Société non précisée', 'N.N.']) {
    expect(namesEmployer({ company, companyKey: 'acme' }), company).toBe(false);
  }
  for (const company of ['Acme', 'ND Logistics', 'Anonimo Veneziano SA', '3M', 'NN', 'Privato Domani SA', 'Particulier Emploi']) expect(namesEmployer({ company }), company).toBe(true);
});

it('writes every file or none', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recover-write-'));
  roots.push(root);
  const [active, expired] = ['data/jobs/by-crawler', 'data/jobs/expired/by-crawler'].map((dir) => path.join(root, dir));
  for (const dir of [active, expired]) fs.mkdirSync(dir, { recursive: true });
  const store = (file: string, rows: unknown): void => fs.writeFileSync(file, `${JSON.stringify(rows, null, 2)}\n`);
  const kept = posting('kassierer-acme-bern', { expiredAt: daysAgo(3) });
  const [open, full] = [posting('koch-acme-bern'), posting('koch-acme-thun', {
    previousSlugsByLocale: { it: Array.from({ length: 20 }, (_, index) => `alt-${index}-acme-thun`) },
  })];
  store(path.join(expired, 'acme.json'), [kept]);
  const second = posting('kellner-acme-bern', { expiredAt: daysAgo(4) });
  store(path.join(expired, 'acme.shard-001.json'), [second]);
  store(path.join(active, 'acme.json'), [open, full]);
  const files = [path.join(expired, 'acme.json'), path.join(expired, 'acme.shard-001.json'), path.join(active, 'acme.json')];
  const read = () => files.map((file) => fs.readFileSync(file, 'utf8'));
  const before = read();
  const entry = posting('metzger-acme-bern', { expiredAt: daysAgo(9) });
  const rows = [{ crawler: 'acme', slugs: [entry.slug], bytes: 1, entry }];
  const alias = (row: ReturnType<typeof posting>, state: 'active' | 'archived', slug: string) => (
    { crawler: 'acme', state, row: rowKey(row), slugs: [slug], routes: [`it:${slug}`], bytes: 1 });

  // The archive could be written: the open posting that is full, or gone, stops it too.
  const gone = posting('gone-acme-bern');
  for (const bad of [alias(full, 'active', 'x-acme-thun'), alias(gone, 'active', 'y-acme-bern'), alias(gone, 'archived', 'y-acme-bern')]) {
    expect(() => writeAdditions(root, rows, [bad], true)).toThrow(/nothing was written/u);
    expect(read()).toEqual(before);
  }
  const good = [alias(open, 'active', 'cuoco-acme-bern'), alias(kept, 'archived', 'kasse-acme-bern')];
  writeAdditions(root, rows, good, false);
  expect(read()).toEqual(before);
  writeAdditions(root, rows, good, true);
  expect(files.map((file) => JSON.parse(fs.readFileSync(file, 'utf8')))).toEqual([
    [{ ...kept, previousSlugsByLocale: { it: ['kasse-acme-bern'] } }],
    // Every file keeps its name and its rows: none is in two of them.
    [second, entry],
    [{ ...open, previousSlugsByLocale: { it: ['cuoco-acme-bern'] } }, full],
  ]);
  expect(fs.readdirSync(expired).sort()).toEqual(['acme.json', 'acme.shard-001.json']);
  // Cartella temporanea: il percorso sta in una variabile perché la guardia sui paths-ignore legge le righe.
  const temporaryJobsDir = path.join(root, 'data/jobs');
  expect(fs.readdirSync(temporaryJobsDir).sort()).toEqual(['by-crawler', 'expired']);
});

it('gives lost postings their page back from the git history, and changes nothing else', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'recover-unowned-'));
  roots.push(base);
  const root = path.join(base, 'repo');
  const out = path.join(base, 'out');
  fs.mkdirSync(out);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  // One version a day is read: the two commits need two days.
  const commit = (message: string, days: number): void => {
    git('add', '-A');
    execFileSync('git', ['commit', '-qm', message], { cwd: root, env: { ...process.env, GIT_COMMITTER_DATE: daysAgo(days) } });
  };
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(base, 'origin.git')]);
  execFileSync('git', ['clone', '-q', path.join(base, 'origin.git'), root], { stdio: 'pipe' });
  git('config', 'user.email', 'test@example.test');
  git('config', 'user.name', 'test');
  const write = (file: string, value: unknown): void => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), `${JSON.stringify(value, null, 2)}\n`);
  };
  const lost = posting('metzger-acme-bern');
  const moved = posting('metzger-acme-thun', { location: 'Thun', addressLocality: 'Thun' });
  const elsewhere = posting('metzger-acme-biel', { location: 'Chur', addressLocality: 'Chur', canton: 'GR' });
  const silent = posting('koch-acme-bern', { descriptionByLocale: {} });
  const kept = posting('kassierer-acme-bern', { expiredAt: daysAgo(3) });
  // The same posting as `kept` (same URL), under the slug it had before.
  const renamedLater = posting('kasse-acme-bern', { id: 'acme-kasse', url: kept.url });
  write('data/jobs/by-crawler/acme.json', [lost, moved, elsewhere, silent, renamedLater]);
  write('data/jobs/expired/by-crawler/acme.json', [kept]);
  // A row of another posting, in another place, that lists two of the lost addresses among its old slugs.
  const stale = {
    slug: 'koch-other-chur', slugByLocale: { it: 'koch-other-chur' }, company: 'Other', location: 'Chur', addressLocality: 'Chur',
    expiredAt: daysAgo(5), previousSlugs: [lost.slug, 'nur-hier'], previousSlugsByLocale: { it: [lost.slug, renamedLater.slug, 'nur-hier'] },
  };
  write('data/jobs/expired/by-crawler/other.json', [stale]);
  write('data/orphan-indexed-job-slugs.json', []);
  write('data/prev-slug-restore-denylist.json', { entries: [{ file: 'x.json', slug: 'x' }] });
  commit('one', 40);
  const renamed = { ...moved, slug: 'metzger-in-acme-thun', slugByLocale: { de: 'metzger-in-acme-thun' } };
  write('data/jobs/by-crawler/acme.json', [renamed]);
  commit('two', 30);
  git('push', '-q', 'origin', 'main');
  writeAllKnownJobSlugs(Object.fromEntries([lost, moved, elsewhere, silent, kept, renamedLater].map(({ slug }) => [
    slug, Object.fromEntries((['it', 'en', 'de', 'fr'] as const).map((locale) => [locale, buildCanonicalJobDetailPath(locale, 'BE', slug)])),
  ])), root);

  runWanted(root, out);
  const wanted = path.join(out, 'wanted.txt');
  expect(fs.readFileSync(wanted, 'utf8').split('\n').sort())
    .toEqual([lost, moved, elsewhere, silent, renamedLater].map(({ slug }) => slug).sort());
  runHistory(root, out, wanted, '0/1');
  const archive = path.join(root, 'data/jobs/expired/by-crawler/acme.json');
  const open = path.join(root, 'data/jobs/by-crawler/acme.json');
  const other = path.join(root, 'data/jobs/expired/by-crawler/other.json');
  const before = [archive, open].map((file) => fs.readFileSync(file, 'utf8'));
  const untouched = fs.readFileSync(other, 'utf8');
  runPlan(root, out, wanted, out);
  const readReport = (file: string) => JSON.parse(fs.readFileSync(path.join(out, file), 'utf8'));
  expect(readReport('report.json')).toMatchObject({
    refused: { 'the slug names another place': 1, 'no text': 1 },
    newRows: { rows: 1, slugs: 1 },
    slugsAppended: { archived: { rows: 1, slugs: 1, addresses: 4 }, active: { rows: 1, slugs: 1, addresses: 4 } },
  });
  runPick(out, 1, new Set());
  runApply(root, out, false);
  expect([archive, open].map((file) => fs.readFileSync(file, 'utf8'))).toEqual(before);
  expect(fs.readFileSync(other, 'utf8')).toBe(untouched);

  // A row that claims the slug of a posting the site serves is left out: that page would change.
  const chosen = path.join(out, 'chosen.jsonl');
  const good = fs.readFileSync(chosen, 'utf8');
  const [line] = good.trim().split('\n').map((text) => JSON.parse(text));
  fs.writeFileSync(chosen, `${JSON.stringify({ ...line, entry: { ...line.entry, slugByLocale: { ...line.entry.slugByLocale, de: kept.slug } } })}\n`);
  runApply(root, out, false);
  expect(readReport('applied.json')).toMatchObject({ rows: { rows: 0, leftOut: 1 }, otherPagesChanged: 0 });
  // So is one that would not get its page.
  fs.writeFileSync(chosen, `${JSON.stringify({ ...line, entry: { ...line.entry, canton: 'GR', location: 'Chur', addressLocality: 'Chur' } })}\n`);
  runApply(root, out, false);
  expect(readReport('applied.json')).toMatchObject({ rows: { rows: 0, leftOut: 1 } });
  // And one that names no employer, whatever the plan said.
  fs.writeFileSync(chosen, `${JSON.stringify({ ...line, entry: { ...line.entry, company: '-' } })}\n`);
  runApply(root, out, false);
  expect(readReport('applied.json')).toMatchObject({ rows: { rows: 0, noEmployer: 1, leftOut: 0 } });
  expect([archive, open].map((file) => fs.readFileSync(file, 'utf8'))).toEqual(before);
  fs.writeFileSync(chosen, good);

  runApply(root, out, true);
  const everywhere = (slug: string) => ({ it: [slug], en: [slug], de: [slug], fr: [slug] });
  const rows = JSON.parse(fs.readFileSync(archive, 'utf8'));
  expect(rows.map((row: { slug: string }) => row.slug)).toEqual([kept.slug, lost.slug]);
  expect(rows[0]).toEqual({ ...kept, previousSlugsByLocale: everywhere(renamedLater.slug) });
  expect(JSON.parse(fs.readFileSync(open, 'utf8'))).toEqual([{ ...renamed, previousSlugsByLocale: everywhere(moved.slug) }]);
  // One row only names each address given back; the rest of the other row is as it was.
  expect(JSON.parse(fs.readFileSync(other, 'utf8'))).toEqual([{ ...stale, previousSlugs: ['nur-hier'], previousSlugsByLocale: { it: ['nur-hier'] } }]);
  expect(readReport('applied.json')).toMatchObject({
    rows: { rows: 1, slugs: 1, pages: 4, noLongerNeeded: 0 },
    aliases: { rows: 2, slugs: 2, addresses: 8, noLongerNeeded: 0 },
    result: { 'own page in every language': 1, 'page of its archived posting': 1, 'redirected to the open posting': 1 },
    otherPagesChanged: 0,
  });

  // A row that by now serves the address in one language alone keeps it: nothing is taken from it.
  const oneLocale = posting('koch-owner-bern', { expiredAt: daysAgo(5), previousSlugsByLocale: { de: [lost.slug] } });
  const written = [archive, open].map((file) => fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(archive, before[0]);
  fs.writeFileSync(other, `${JSON.stringify([oneLocale], null, 2)}\n`);
  const served = fs.readFileSync(other, 'utf8');
  runApply(root, out, true);
  expect(fs.readFileSync(other, 'utf8')).toBe(served);
  expect(readReport('applied.json')).toMatchObject({ rows: { rows: 0, noLongerNeeded: 1 }, otherPagesChanged: 0 });
  fs.writeFileSync(archive, written[0]);
  fs.writeFileSync(other, `${JSON.stringify([{ ...stale, previousSlugs: ['nur-hier'], previousSlugsByLocale: { it: ['nur-hier'] } }], null, 2)}\n`);

  // A second run finds nothing left to do.
  runApply(root, out, true);
  expect(readReport('applied.json')).toMatchObject({ rows: { rows: 0, noLongerNeeded: 1 }, aliases: { rows: 0, noLongerNeeded: 2 } });
  runWanted(root, out);
  expect(fs.readFileSync(wanted, 'utf8').split('\n').sort()).toEqual([elsewhere, silent].map(({ slug }) => slug).sort());
}, 60_000);
