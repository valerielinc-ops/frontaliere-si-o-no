// Shadow ledger of the expired sweep (EXPIRED_ARCHIVE_LEDGER=1): the pages must
// stay byte-identical, and the comparison with an earlier build must tell a
// result that could have been read from one that had to be computed again.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import {
  EXPIRED_LEDGER_STATUS as STATUS,
  ExpiredArchiveLedger,
  expiredLedgerComparisonFile,
  expiredLedgerIndex,
  type ExpiredLedgerComparison,
  type ExpiredLedgerLocale,
} from '../build-plugins/shared/expiredArchiveLedger';
import { GSC_DEMAND_MIN_IMPRESSED_PATHS } from '../build-plugins/shared/trafficEvidenceFilter';
import { writeAllKnownJobSlugs } from '../scripts/lib/all-known-job-slugs-store.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const NOW = Date.UTC(2026, 11, 1, 12);
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-ledger-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

type Task = {
  slug: string; record?: string; route?: string; orphan?: unknown; status?: number[]; paths?: Partial<Record<ExpiredLedgerLocale, string>>;
  noindex?: boolean; hreflang?: boolean; titled?: boolean; expiredAt?: string; redirect?: string; sitemap?: number; archive?: number;
};
type Build = { previous?: string; taken?: string[]; active?: string[]; locales?: ExpiredLedgerLocale[]; builtAt?: number; minMatch?: number };

/** One build: `taken` are the paths held when each task starts. */
function build(name: string, tasks: Task[], { previous, taken = [], active = [], locales = ['en'], builtAt = 1_000, minMatch }: Build = {}) {
  const lines: string[] = [];
  const warnings: string[] = [];
  const file = path.join(root, `${name}.jsonl`);
  const ledger = ExpiredArchiveLedger.open({
    file, previousFile: previous, minMatch, ownedLocales: locales, builtAt, log: (line) => lines.push(line), warn: (line) => warnings.push(line),
  })!;
  for (const { slug, record = 'a'.repeat(16), route, orphan, status = [0, STATUS.won, 0, 0], paths, ...rest } of tasks) {
    const named = { en: route ?? `/en/x/${slug}/` };
    const task = ledger.begin({
      slug, pathScoped: false, named, record, orphan,
      isActiveSlug: () => active.includes(slug),
      isTaken: (candidate) => taken.includes(candidate),
    });
    task.status = [...status];
    task.redirects[1] = rest.redirect ?? 0;
    task.sitemap = rest.sitemap ?? 0;
    task.archive = rest.archive ?? 0;
    ledger.finish(task, {
      paths: paths ?? named, noindex: rest.noindex ?? true, hreflang: rest.hreflang ?? false,
      titled: rest.titled ?? true, expiredAt: rest.expiredAt ?? '2026-01-01',
    });
  }
  ledger.close();
  const outcome = expiredLedgerComparisonFile(file);
  const comparison = fs.existsSync(outcome) ? JSON.parse(fs.readFileSync(outcome, 'utf8')) as ExpiredLedgerComparison : null;
  return { file, log: lines.join('\n'), warnings: warnings.join('\n'), comparison };
}

describe('expired archive ledger', () => {
  it('reads back every result when nothing changed', () => {
    const tasks: Task[] = [
      { slug: 'a' }, { slug: 'b', paths: { en: '/en/y/b/' } }, { slug: 'c', orphan: { title: 'x' } }, { slug: 'd', sitemap: 2, archive: 4, redirect: '/en/x/' },
    ];
    const first = build('one', tasks);
    expect(first.comparison).toBeNull();
    const second = build('two', tasks, { previous: first.file });
    expect(second.comparison).toEqual({
      status: 'compared', previousRows: 4, rows: 4, matched: 4, minMatch: 0.95, sameCommon: true, checked: 4, wrong: 0, wrongByCategory: {}, contentCompared: false,
    });
    expect(second.log).toContain('comparison=compared matched=100.00% (at least 95%) reusable=100.00% checked=4 wrong=0 common=same page-text=not-compared');
    expect(second.log).toContain('gone=0 duplicate-keys=0');
    expect(second.warnings).toBe('');
    expect(fs.readFileSync(second.file, 'utf8')).toBe(fs.readFileSync(first.file, 'utf8'));
  });

  it('computes again what is new, changed, indexable, contested or freed', () => {
    const first = build('one', [
      { slug: 'same' }, { slug: 'changed' }, { slug: 'rerouted' }, { slug: 'searched' }, { slug: 'indexable', noindex: false },
      { slug: 'reactivated' }, { slug: 'contested' }, { slug: 'freed', status: [0, STATUS.taken, 0, 0] },
      { slug: 'still-taken', status: [0, STATUS.taken, 0, 0] }, { slug: 'gone' }, { slug: 'closed-again', status: [0, STATUS.active, 0, 0], paths: {} },
    ]);
    const second = build('two', [
      { slug: 'new' }, { slug: 'same' }, { slug: 'changed', record: 'b'.repeat(16) }, { slug: 'rerouted', route: '/en/z/rerouted/' },
      { slug: 'searched', orphan: { clicks: 1 } }, { slug: 'indexable', noindex: false }, { slug: 'reactivated' }, { slug: 'contested' },
      { slug: 'freed' }, { slug: 'still-taken', status: [0, STATUS.taken, 0, 0] }, { slug: 'closed-again' },
    ], { previous: first.file, taken: ['/en/x/contested/', '/en/x/still-taken/'], active: ['reactivated'], minMatch: 0.9 });
    expect(second.log).toContain('reusable=2 own_pages=1');
    expect(second.log).toContain('recomputed: new=1 duplicate=0 record=1 routes=1 orphan=1 indexable=1 contested=2 freed=2');
    expect(second.log).toContain('matched=10 gone=1');
    expect(second.comparison).toMatchObject({ status: 'compared', checked: 2, wrong: 0 });
  });

  it('sees a contest on a path the registry does not name', () => {
    const tasks: Task[] = [{ slug: 'moved', paths: { en: '/en/y/moved/' } }, { slug: 'odd', paths: { en: '/en/y/other-leaf/' } }];
    const first = build('one', tasks);
    const again = (taken: string[]) => build('two', tasks, { previous: first.file, taken }).log;
    expect(again([])).toContain('reusable=2');
    expect(again(['/en/y/moved/', '/en/y/other-leaf/'])).toContain('contested=2');
  });

  it.each<[string, Task]>([
    ['owner', { slug: 'b', status: [0, STATUS.taken, 0, 0] }],
    ['path', { slug: 'b', paths: { en: '/en/y/b/' } }],
    ['noindex', { slug: 'b', noindex: false }],
    ['hreflang', { slug: 'b', hreflang: true }],
    ['title', { slug: 'b', titled: false }],
    ['expiredAt', { slug: 'b', expiredAt: '2026-01-02' }],
    ['redirect', { slug: 'b', redirect: '/en/z/' }],
    ['sitemap', { slug: 'b', sitemap: 2 }],
    ['archive', { slug: 'b', archive: 2 }],
  ])('names %s alone when only that would have been read wrong', (category, changed) => {
    const first = build('one', [{ slug: 'a' }, { slug: 'b' }]);
    const second = build('two', [{ slug: 'a' }, changed], { previous: first.file });
    expect(second.comparison).toMatchObject({ status: 'compared', checked: 2, wrong: 1, wrongByCategory: { [category]: 1 } });
    expect(Object.keys(second.comparison!.wrongByCategory)).toEqual([category]);
    expect(second.warnings).toContain(`${category}=1 (b)`);
  });

  it('never reuses two tasks under one key, and counts them', () => {
    const first = build('one', [{ slug: 'twice' }, { slug: 'twice' }]);
    const second = build('two', [{ slug: 'twice' }], { previous: first.file });
    expect(second.log).toContain('duplicate-keys=1');
    expect(second.log).toContain('duplicate=1');
    expect(second.comparison).toMatchObject({ status: 'empty', checked: 0 });
  });

  it('does not call a comparison without rows a success', () => {
    const first = build('one', [{ slug: 'a' }]);
    for (const [tasks, matched] of [[[{ slug: 'b' }], 0], [[{ slug: 'a', record: 'b'.repeat(16) }], 1], [[], 0]] as Array<[Task[], number]>) {
      const second = build('two', tasks, { previous: first.file });
      expect(second.comparison).toMatchObject({ status: 'empty', matched, checked: 0 });
      expect(second.warnings).toMatch(/::warning::\[expired-ledger\] en: comparison=empty .* checked=0 /);
      expect(second.log).not.toContain('comparison=');
    }
  });

  it('asks an earlier ledger to know enough of the rows', () => {
    const slugs = Array.from({ length: 20 }, (_, index) => ({ slug: `s${index}` }));
    const first = build('one', slugs);
    const grown = (extra: number, minMatch?: number) => build('two', [...slugs, ...Array.from({ length: extra }, (_, index) => ({ slug: `n${index}` }))], { previous: first.file, minMatch });
    // 20 of 21 rows are 95.2%, 20 of 22 are 90.9%.
    expect(grown(1).comparison).toMatchObject({ status: 'compared', rows: 21, matched: 20, sameCommon: false });
    const low = grown(2);
    expect(low.comparison).toMatchObject({ status: 'low-coverage', rows: 22, matched: 20, checked: 20, wrong: 0 });
    expect(low.warnings).toContain('comparison=low-coverage matched=90.91% (at least 95%)');
    expect(grown(2, 0.9).comparison).toMatchObject({ status: 'compared' });
    expect(grown(1, 1).comparison).toMatchObject({ status: 'low-coverage' });
    expect(grown(0, 1).comparison).toMatchObject({ status: 'compared', sameCommon: true });
  });

  it('drops the ledger, not the build, when a task cannot be recorded', () => {
    const warnings: string[] = [];
    const file = path.join(root, 'one.jsonl');
    const ledger = ExpiredArchiveLedger.open({ file, ownedLocales: ['en'], builtAt: 1, warn: (line) => warnings.push(line) })!;
    expect(ledger.attempt(() => { throw new Error('circular'); })).toBeUndefined();
    ledger.close();
    expect(warnings).toEqual(['::warning::[expired-ledger] en: not written: circular']);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('rejects a damaged, foreign, future or missing ledger and says why', () => {
    const { file } = build('one', [{ slug: 'a' }, { slug: 'b' }]);
    const [header, first, second, footer] = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
    const broken = path.join(root, 'broken.jsonl');
    const cases: Array<[string[] | null, Build, RegExp]> = [
      [[header, first, second], {}, /missing footer/],
      [[header, first, footer], {}, /1 rows, footer says 2/],
      [[header, first, second.replace('/b/', '/c/').replace('"b"', '"c"'), footer], {}, /digest mismatch/],
      [[header.replace('"version":2', '"version":1'), first, second, footer], {}, /version 1, expected 2/],
      [[header, first, second, footer.replace('"rows":2', '"rows":2000000000')], {}, /cannot fit/],
      [[header, first, second, footer], { locales: ['de'] }, /written for en, expected de/],
      [[header, first, second, footer], { builtAt: 999 }, /invalid date/],
      [null, {}, /ENOENT/],
    ];
    for (const [lines, options, reason] of cases) {
      fs.rmSync(broken, { force: true });
      if (lines) fs.writeFileSync(broken, `${lines.join('\n')}\n`);
      const next = build('next', [{ slug: 'a' }], { previous: broken, ...options });
      expect(next.comparison).toMatchObject({ status: 'rejected', checked: 0 });
      expect(next.comparison!.reason).toMatch(reason);
      expect(next.warnings).toContain('comparison=rejected');
    }
  });

  it('never fails the build when the ledger cannot be written', () => {
    const warnings: string[] = [];
    fs.writeFileSync(path.join(root, 'file'), '');
    const options = { ownedLocales: ['en'] as ExpiredLedgerLocale[], builtAt: 1, warn: (line: string) => warnings.push(line) };
    expect(ExpiredArchiveLedger.open({ ...options, file: path.join(root, 'file', 'en.jsonl') })).toBeNull();
    const file = path.join(root, 'full.jsonl');
    const ledger = ExpiredArchiveLedger.open({ ...options, file })!;
    // A disk that takes nothing.
    vi.spyOn(fs, 'writeSync').mockReturnValue(0);
    try { ledger.close(); } finally { vi.restoreAllMocks(); }
    expect(warnings).toEqual([expect.stringContaining('not written'), expect.stringContaining('the disk took no bytes')]);
    expect(fs.readdirSync(root)).toEqual(['file']);
  });

  it('refuses a locale it has no column for', () => {
    expect(expiredLedgerIndex('fr')).toBe(3);
    expect(() => expiredLedgerIndex('es')).toThrow(/unknown locale es/);
  });
});

function readTree(dir: string, base = dir, tree: Record<string, string> = {}): Record<string, string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) readTree(file, base, tree);
    else tree[path.relative(base, file)] = fs.readFileSync(file, 'utf8');
  }
  return tree;
}

/** The real jobs SEO plugin over archive records: `aged` closed long ago, `fresh` last week. */
async function sweep({ ledger, previous, locale = 'de', names = ['alfa', 'bravo'], cap = '0' }: { ledger?: boolean; previous?: string; locale?: string; names?: string[]; cap?: string }) {
  const site = fs.mkdtempSync(path.join(root, 'site-'));
  const data = path.join(site, 'data');
  const slices = path.join(data, 'jobs', 'expired', 'by-crawler');
  const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
  const log = vi.spyOn(console, 'log');
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  try {
    fs.mkdirSync(slices, { recursive: true });
    fs.mkdirSync(path.join(site, 'dist'));
    fs.symlinkSync(path.resolve('scripts'), path.join(site, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(site, 'dist', 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    fs.writeFileSync(path.join(data, 'evidence-index.json'), JSON.stringify({
      windowDays: 90,
      gsc: { pages: Object.fromEntries(Array.from({ length: GSC_DEMAND_MIN_IMPRESSED_PATHS }, (_, i) => [`/impressed-${i}/`, 1])) },
    }));
    const byLocale = <T>(value: (loc: string) => T) => Object.fromEntries(LOCALES.map((loc) => [loc, value(loc)]));
    const rows = [...names, 'fresh'].map((name) => ({
      id: `${name}-posting`, url: `https://example.invalid/jobs/${name}`, slug: `it-sachbearbeitung-${name}-bern`,
      title: `Sachbearbeitung ${name}`, slugByLocale: byLocale((loc) => `${loc}-sachbearbeitung-${name}-bern`),
      previousSlugsByLocale: byLocale((loc) => [`${loc}-stelle-${name}-bern`]),
      company: 'Beispiel Verwaltung AG', companyKey: 'beispiel-verwaltung', location: 'Bern', canton: 'BE',
      description: `Die Verwaltung sucht eine erfahrene Fachperson für die Sachbearbeitung im Team ${name}.`,
      sourceIdentity: `url:https://example.invalid/jobs/${name}`, expiredAt: daysAgo(name === 'fresh' ? 5 : 120),
    }));
    fs.writeFileSync(path.join(data, 'jobs.json'), '[]');
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), '[]');
    fs.writeFileSync(path.join(slices, 'example.json'), JSON.stringify(rows));
    writeAllKnownJobSlugs(Object.fromEntries(rows.flatMap((row) => LOCALES.flatMap((loc) => (
      [row.slugByLocale[loc], ...row.previousSlugsByLocale[loc]].map((slug) => [slug, { [loc]: buildCanonicalJobDetailPath(loc, 'BE', slug) }])
    )))), site);
    vi.resetModules();
    vi.stubEnv('BUILD_LOCALE', locale);
    vi.stubEnv('EXPIRED_SLICE_AUGMENT_CAP', cap);
    if (ledger) vi.stubEnv('EXPIRED_ARCHIVE_LEDGER', '1');
    if (previous) vi.stubEnv('EXPIRED_ARCHIVE_LEDGER_PREVIOUS', previous);
    // The jobs plugin waits for these two.
    const { employerProfilePagesPlugin } = await import('../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../build-plugins/jobsSeoPagesPlugin');
    await (employerProfilePagesPlugin(site).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(site).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(site).closeBundle as () => Promise<void>)();
    const file = path.join(site, '.cache', 'expired-ledger', `${locale}.jsonl`);
    const comparisonFile = expiredLedgerComparisonFile(file);
    const comparison = fs.existsSync(comparisonFile) ? JSON.parse(fs.readFileSync(comparisonFile, 'utf8')) as ExpiredLedgerComparison : null;
    const lines = log.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith('[expired-ledger]'));
    return { tree: readTree(path.join(site, 'dist')), file, comparison, lines: lines.join('\n') };
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
}

describe('expired sweep with the shadow ledger', () => {
  it('writes the same pages, agrees across legs and reads back its own results', async () => {
    const off = await sweep({});
    expect(fs.existsSync(off.file)).toBe(false);
    expect(off.lines).toBe('');

    const on = await sweep({ ledger: true });
    expect(Object.keys(on.tree)).toEqual(Object.keys(off.tree));
    for (const [file, bytes] of Object.entries(off.tree)) expect(on.tree[file] === bytes, file).toBe(true);

    const common = (text: string) => text.match(/ common=([0-9a-f]{64})/)?.[1];
    // Rows held in memory instead of on disk give the same digests.
    const italian = await sweep({ ledger: true, locale: 'it', cap: '1000' });
    expect(common(on.lines)).toBeTruthy();
    expect(common(italian.lines)).toBe(common(on.lines));

    const again = await sweep({ ledger: true, previous: on.file });
    expect(again.comparison).toMatchObject({ status: 'compared', previousRows: 24, matched: 24, checked: 16, wrong: 0 });
    // Reading an earlier ledger changes no page either.
    expect(Object.keys(again.tree)).toEqual(Object.keys(off.tree));
    for (const [file, bytes] of Object.entries(off.tree)) expect(again.tree[file] === bytes, file).toBe(true);
    // Two aged postings, four languages, one current and one former slug each.
    // The pages it would have spared are pages of this language, on disk.
    const aged = Object.keys(on.tree).filter((file) => /(alfa|bravo)-bern\/index\.html$/.test(file));
    expect(aged.length).toBeGreaterThan(0);
    expect(again.lines).toContain(`reusable=16 own_pages=${aged.length}`);
    expect(again.lines).toContain('indexable=8');

    const grown = await sweep({ ledger: true, previous: on.file, names: ['alfa', 'bravo', 'delta'] });
    expect(grown.lines).toContain(`reusable=16 own_pages=${aged.length}`);
    expect(grown.lines).toContain('new=8');
    // 24 rows of 32: a ledger of too different a build is no proof.
    expect(grown.comparison).toMatchObject({ status: 'low-coverage', rows: 32, matched: 24, checked: 16, wrong: 0 });
  }, 600_000);
});
