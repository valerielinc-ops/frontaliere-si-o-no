// The expired-page sweep reads a disk-backed archive record once per alias, in
// an order that scatters the aliases of one posting. The one-record cache was
// also emptied after every task, so no parse was ever reused: 886,820 parses of
// 65 GB for ~100 thousand records, 10 to 14 minutes per build leg (deploy
// 51454681554). These tests run the real sweep and pin one parse per record and
// a byte-identical output with and without the parsed-record budget.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { GSC_DEMAND_MIN_IMPRESSED_PATHS } from '../build-plugins/shared/trafficEvidenceFilter';
import { JOB_BOARD_NOINDEX_TARGET_MARKER } from '../build-plugins/shared/jobBoardNoindexTargetMarker.mjs';
import { EXPIRED_JOB_EDGE_DATASET_PREFIX } from '../scripts/lib/expired-job-edge-dataset.mjs';
import { writeAllKnownJobSlugs } from '../scripts/lib/all-known-job-slugs-store.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
type Locale = typeof LOCALES[number];
const NOW = Date.UTC(2026, 11, 1, 12);
const daysAgo = (days: number): string => new Date(NOW - days * 86_400_000).toISOString();
const NAMES = ['alfa', 'bravo', 'charlie'];
const ALIASES = 6;
const description = 'Die Verwaltung sucht eine erfahrene Fachperson für die Sachbearbeitung. Das Team arbeitet eng mit der Personalabteilung zusammen und begleitet die Mitarbeitenden im gesamten Ablauf. Die Aufgaben umfassen die Planung, die Bearbeitung von Anfragen, die administrative Unterstützung und die Zusammenarbeit mit verschiedenen internen Stellen.';

/** An archived Bern posting whose aliases sort between those of the others. */
function archivedRow(name: string, expiredAt = daysAgo(10)) {
  const byLocale = <T>(value: (locale: Locale) => T) => Object.fromEntries(LOCALES.map((locale) => [locale, value(locale)]));
  const title = `Sachbearbeitung ${name}`;
  const slugByLocale = byLocale((locale) => `${locale}-sachbearbeitung-${name}-bern`);
  return {
    id: `${name}-posting`, url: `https://example.invalid/jobs/${name}`, slug: slugByLocale.it,
    title, titleByLocale: byLocale(() => title), slugByLocale,
    previousSlugsByLocale: byLocale((locale) => Array.from({ length: ALIASES }, (_, n) => `${locale}-stelle-${n}-${name}-bern`)),
    company: 'Beispiel Verwaltung AG', companyKey: 'beispiel-verwaltung',
    location: 'Bern', canton: 'BE', addressLocality: 'Bern', postalCode: '3011',
    description: `${description} ${name}`, descriptionByLocale: byLocale((locale) => `${description} ${locale} ${name}`),
    requirements: ['Erfahrung in der Verwaltung', 'Deutsch'], sourceIdentity: `url:https://example.invalid/jobs/${name}`,
    expiredAt,
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

function readTree(dir: string, base = dir, tree: Record<string, string> = {}): Record<string, string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) readTree(file, base, tree);
    else tree[path.relative(base, file)] = fs.readFileSync(file, 'utf8');
  }
  return tree;
}

/** Run the jobs SEO plugin over disk-backed records only; `budget` undefined = the default. */
async function sweep(budget?: string, { edgeSections, env = {}, broken, missing }: { edgeSections?: string; env?: Record<string, string>; broken?: string; missing?: string } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-sweep-parse-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  const slices = path.join(data, 'jobs', 'expired', 'by-crawler');
  const log = vi.spyOn(console, 'log');
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  try {
    fs.mkdirSync(slices, { recursive: true });
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    // With `edgeSections`, also '', the rows are old and without traffic: the
    // edge dataset would take them.
    const rows = NAMES.map((name) => archivedRow(name, edgeSections === undefined ? undefined : daysAgo(120)));
    if (edgeSections !== undefined) {
      vi.stubEnv('EXPIRED_JOB_EDGE_SECTIONS', edgeSections);
      fs.writeFileSync(path.join(data, 'evidence-index.json'), JSON.stringify({
        windowDays: 90,
        gsc: { pages: Object.fromEntries(Array.from({ length: GSC_DEMAND_MIN_IMPRESSED_PATHS }, (_, i) => [`/impressed-${i}/`, 1])) },
        expiredJobGa4Traffic: {
          generatedAt: daysAgo(0),
          dateRange: { startDate: daysAgo(90).slice(0, 10), endDate: daysAgo(1).slice(0, 10) },
          pages: {},
          coverage: { complete: true, returnedRows: 0, reportedRows: 0 },
        },
      }));
    }
    fs.writeFileSync(path.join(data, 'jobs.json'), '[]');
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), '[]');
    fs.writeFileSync(path.join(slices, 'example.json'), JSON.stringify(rows));
    if (broken) fs.writeFileSync(path.join(data, broken), '[{"id":');
    if (missing) fs.rmSync(path.join(data, missing), { recursive: true });
    const tracking: Record<string, Partial<Record<Locale, string>>> = {};
    for (const row of rows) for (const locale of LOCALES) for (const slug of [row.slugByLocale[locale], ...row.previousSlugsByLocale[locale]]) {
      tracking[slug] = { [locale]: buildCanonicalJobDetailPath(locale, 'BE', slug) };
    }
    writeAllKnownJobSlugs(tracking, root);
    vi.resetModules();
    vi.stubEnv('BUILD_LOCALE', 'de');
    vi.stubEnv('EXPIRED_SLICE_AUGMENT_CAP', '0');
    if (budget !== undefined) vi.stubEnv('EXPIRED_SWEEP_PARSED_BYTES', budget);
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    if (env.INCREMENTAL_MANIFEST) {
      // The manifest fingerprints the renderer: sources and assets of the repo.
      for (const name of ['build-plugins', 'index.css', 'vite.config.ts']) fs.symlinkSync(path.resolve(name), path.join(root, name));
      fs.mkdirSync(path.join(root, 'public/assets'), { recursive: true });
      for (const name of ['assets/seo-static.css', 'assets/bridge.css', 'assets/logo.svg', 'favicon.ico', 'favicon.svg']) fs.writeFileSync(path.join(root, 'public', name), name);
    }
    const { ExpiredSliceOverflow } = await import('../build-plugins/shared/expiredSliceOverflow');
    // Every alias of a record now gets the same object: a reader that changed
    // it would change the next page, so here it throws instead.
    const get = ExpiredSliceOverflow.prototype.get;
    vi.spyOn(ExpiredSliceOverflow.prototype, 'get').mockImplementation(function (this: InstanceType<typeof ExpiredSliceOverflow>, slug: string) {
      return deepFreeze(get.call(this, slug));
    });
    const { employerProfilePagesPlugin } = await import('../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../build-plugins/jobsSeoPagesPlugin');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
    const profile = log.mock.calls.map(([line]) => String(line)).find((line) => line.startsWith('[profile] expired-sweep '));
    const manifest = path.join(root, '.cache/incremental-manifest/de.jsonl');
    return {
      parses: Number(profile?.match(/ records=(\d+)$/)?.[1]),
      tree: readTree(dist),
      footer: fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8').trimEnd().split('\n').pop()!) : null,
    };
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** With a budget of 0 every address gets its own copy of the record, so nothing is shared between twins. */
function expectSameBytes(after: Record<string, string>, before: Record<string, string>) {
  expect(Object.keys(after)).toEqual(Object.keys(before));
  for (const [file, bytes] of Object.entries(before)) expect(after[file] === bytes, file).toBe(true);
}

describe('expired sweep: disk-backed archive records', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('parses each record once and writes the same bytes as without the budget', async () => {
    const before = await sweep('0');
    const after = await sweep();
    // One main slug and ALIASES old ones per language, for each record.
    expect(before.parses).toBe(NAMES.length * LOCALES.length * (1 + ALIASES));
    expect(after.parses).toBe(NAMES.length);
    for (const name of NAMES) {
      const page = path.join(buildCanonicalJobDetailPath('de', 'BE', `de-stelle-0-${name}-bern`), 'index.html').replace(/^\/+/, '');
      expect(after.tree[page]).toContain(`Sachbearbeitung ${name}`);
    }
    expectSameBytes(after.tree, before.tree);
  }, 600_000);

  it('records pages for the edge dataset only when a section is requested', async () => {
    const manifestOf = (tree: Record<string, string>) => JSON.parse(tree[`${EXPIRED_JOB_EDGE_DATASET_PREFIX.slice(1)}/de/manifest.json`]);
    const requested = await sweep(undefined, { edgeSections: 'berna' });
    expect(manifestOf(requested.tree).activeSections).toEqual(['berna']);
    expect(manifestOf(requested.tree).pageCount).toBeGreaterThan(0);

    const idle = await sweep(undefined, { edgeSections: '' });
    // Still a valid manifest, so the Worker and the upload keep the "off" state.
    expect(manifestOf(idle.tree)).toMatchObject({ pageCount: 0, shardIds: [], availableSections: [], activeSections: [], coverage: { complete: true } });
    for (const name of NAMES) {
      const page = path.join(buildCanonicalJobDetailPath('de', 'BE', `de-stelle-0-${name}-bern`), 'index.html').replace(/^\/+/, '');
      expect(idle.tree[page]).toContain(`Sachbearbeitung ${name}`);
      expect(requested.tree[page]).toBeUndefined();
      expect(idle.tree[page]).toContain('<meta name=robots content=noindex,follow>');
      expect(idle.tree[page].split(JOB_BOARD_NOINDEX_TARGET_MARKER)).toHaveLength(2);
    }
    // Old postings without demand are the bulk of the archive: also there the
    // texts shared by the addresses of one posting change no byte.
    const alone = await sweep('0', { edgeSections: '' });
    expect(alone.parses).toBeGreaterThan(idle.parses);
    expectSameBytes(idle.tree, alone.tree);
  }, 600_000);

  // scripts/ci/shard-retained.mjs lets pages go on this word alone.
  it('tells the publisher how many archive pages it rendered, only when it rendered them all', async () => {
    const env = { INCREMENTAL_MANIFEST: '1' };
    const full = await sweep(undefined, { env });
    const section = buildCanonicalJobDetailPath('de', 'BE', 'x').split('/').filter(Boolean).slice(0, 2).join('/');
    // No job is open here: every page of a posting in dist is an archive page.
    const pages = Object.keys(full.tree).filter((file) => file.startsWith(`${section}/`) && NAMES.some((name) => file.includes(`-${name}-bern/`))).length;
    expect(pages).toBeGreaterThanOrEqual(NAMES.length * (1 + ALIASES));
    expect(full.footer.counts.byKind['expired-soft-landing']).toBe(pages);
    expect(full.footer.archive).toEqual({ rendered: true, pages: { [section]: pages } });

    for (const options of [
      { env: { ...env, BUILD_STOP_AFTER: 'jobs-seo-pages' } },
      // Sampling is permitted only in the benchmark lane, including on main.
      { env: { ...env, JOBS_SEO_SAMPLE: '0.5', BUILD_BENCH: '1' } },
      { env, edgeSections: 'berna' },
      { env, broken: 'jobs/expired/by-crawler/other.json' },
      { env, broken: 'expired-jobs.json' },
      { env, missing: 'jobs/expired/by-crawler' },
      { env, missing: 'jobs/expired/by-crawler/example.json' },
      { env, missing: 'expired-jobs.json' },
    ]) {
      const partial = await sweep(undefined, options);
      expect(partial.footer.counts).toBeDefined();
      expect(partial.footer).not.toHaveProperty('archive');
    }
  }, 600_000);
});
