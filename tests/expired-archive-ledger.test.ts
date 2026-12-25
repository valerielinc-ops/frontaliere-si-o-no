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
  ExpiredLedgerIndex,
  type ExpiredLedgerLocale,
} from '../build-plugins/shared/expiredArchiveLedger';
import { GSC_DEMAND_MIN_IMPRESSED_PATHS } from '../build-plugins/shared/trafficEvidenceFilter';
import { writeAllKnownJobSlugs } from '../scripts/lib/all-known-job-slugs-store.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const NOW = Date.UTC(2026, 11, 1, 12);
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-ledger-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

type Task = { slug: string; record?: string; noindex?: boolean; status?: number[]; paths?: Partial<Record<ExpiredLedgerLocale, string>>; orphan?: unknown };

/** One build: `taken` are the paths held when each task starts. */
function build(name: string, tasks: Task[], { previous, taken = [], active = [] }: { previous?: string; taken?: string[]; active?: string[] } = {}) {
  const lines: string[] = [];
  const file = path.join(root, `${name}.jsonl`);
  const ledger = new ExpiredArchiveLedger({ file, previousFile: previous, ownedLocales: ['en'], builtAt: 1_000, log: (line) => lines.push(line) });
  for (const { slug, record = 'a'.repeat(16), noindex = true, status = [0, STATUS.won, 0, 0], paths, orphan } of tasks) {
    const named = { en: `/en/x/${slug}/` };
    const task = ledger.begin({
      slug, pathScoped: false, named, record, orphan,
      isActiveSlug: () => active.includes(slug),
      isTaken: (candidate) => taken.includes(candidate),
    });
    task.status = [...status];
    ledger.finish(task, { paths: paths ?? named, noindex, hreflang: false, titled: true, expiredAt: '2026-01-01' });
  }
  ledger.close();
  return { file, log: lines.join('\n') };
}

describe('expired archive ledger', () => {
  it('reads back every result when nothing changed', () => {
    const tasks: Task[] = [{ slug: 'a' }, { slug: 'b', paths: { en: '/en/y/b/' } }, { slug: 'c', orphan: { title: 'x' } }];
    const first = build('one', tasks);
    const second = build('two', tasks, { previous: first.file });
    expect(second.log).toContain('reusable=3 own_pages=3');
    expect(second.log).toContain('wrong among reusable=0: none');
    expect(second.log).toContain('gone=0');
    expect(fs.readFileSync(second.file, 'utf8')).toBe(fs.readFileSync(first.file, 'utf8'));
  });

  it('computes again what is new, changed, indexable, contested or freed', () => {
    const first = build('one', [
      { slug: 'same' }, { slug: 'changed' }, { slug: 'indexable', noindex: false }, { slug: 'reactivated' }, { slug: 'contested' },
      { slug: 'freed', status: [0, STATUS.taken, 0, 0] }, { slug: 'still-taken', status: [0, STATUS.taken, 0, 0] }, { slug: 'gone' },
      { slug: 'closed-again', status: [0, STATUS.active, 0, 0], paths: {} },
    ]);
    const second = build('two', [
      { slug: 'new' }, { slug: 'same' }, { slug: 'changed', record: 'b'.repeat(16) }, { slug: 'indexable', noindex: false }, { slug: 'reactivated' },
      { slug: 'contested' }, { slug: 'freed' }, { slug: 'still-taken', status: [0, STATUS.taken, 0, 0] }, { slug: 'closed-again' },
    ], { previous: first.file, taken: ['/en/x/contested/', '/en/x/still-taken/'], active: ['reactivated'] });
    expect(second.log).toContain('reusable=2 own_pages=1');
    expect(second.log).toContain('recomputed: new=1 record=1 routes=0 orphan=0 indexable=1 contested=2 freed=2');
    expect(second.log).toContain('gone=1');
    expect(second.log).toContain('wrong among reusable=0: none');
  });

  it('sees a contest on a path the registry does not name', () => {
    const paths = { en: '/en/y/moved/' };
    const first = build('one', [{ slug: 'moved', paths }, { slug: 'odd', paths: { en: '/en/y/other-leaf/' } }]);
    const again = (taken: string[]) => build('two', [{ slug: 'moved', paths }, { slug: 'odd', paths: { en: '/en/y/other-leaf/' } }], { previous: first.file, taken }).log;
    expect(again([])).toContain('reusable=2');
    expect(again(['/en/y/moved/', '/en/y/other-leaf/'])).toContain('contested=2');
  });

  it('names the category of a result that would have been read wrong', () => {
    const first = build('one', [{ slug: 'a' }, { slug: 'b' }]);
    const second = build('two', [{ slug: 'a', noindex: false }, { slug: 'b', status: [0, STATUS.taken, 0, 0] }], { previous: first.file });
    expect(second.log).toMatch(/wrong among reusable=2: .*noindex=1 \(a\)/);
    expect(second.log).toContain('owner=1 (b)');
  });

  it('never reuses two tasks under one key', () => {
    const first = build('one', [{ slug: 'twice' }, { slug: 'twice' }]);
    expect(build('two', [{ slug: 'twice' }], { previous: first.file }).log).toContain('reusable=0');
  });

  it('ignores a truncated, foreign or missing ledger', () => {
    const { file } = build('one', [{ slug: 'a' }, { slug: 'b' }]);
    const [header, first, second, footer] = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
    for (const lines of [[header, first, second], [header, first, footer], [header.replace('"version":1', '"version":0'), first, second, footer]]) {
      const broken = path.join(root, 'broken.jsonl');
      fs.writeFileSync(broken, `${lines.join('\n')}\n`);
      expect(() => ExpiredLedgerIndex.load(broken)).toThrow();
      expect(build('next', [{ slug: 'a' }], { previous: broken }).log).toContain('previous ledger ignored');
    }
    expect(build('next', [{ slug: 'a' }], { previous: path.join(root, 'absent.jsonl') }).log).toContain('previous ledger ignored');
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
    const lines = log.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith('[expired-ledger]'));
    return { tree: readTree(path.join(site, 'dist')), file, lines: lines.join('\n') };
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
    expect(again.lines).toContain('wrong among reusable=0: none');
    // Two aged postings, four languages, one current and one former slug each.
    // The pages it would have spared are pages of this language, on disk.
    const aged = Object.keys(on.tree).filter((file) => /(alfa|bravo)-bern\/index\.html$/.test(file));
    expect(aged.length).toBeGreaterThan(0);
    expect(again.lines).toContain(`reusable=16 own_pages=${aged.length}`);
    expect(again.lines).toContain('indexable=8');

    const grown = await sweep({ ledger: true, previous: on.file, names: ['alfa', 'bravo', 'delta'] });
    expect(grown.lines).toContain(`reusable=16 own_pages=${aged.length}`);
    expect(grown.lines).toContain('new=8');
    expect(grown.lines).toContain('wrong among reusable=0: none');
  }, 600_000);
});
