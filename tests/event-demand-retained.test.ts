// @vitest-environment node
/**
 * Hysteresis of the P1 demand gate for upcoming events (owner decision 2026-12-15).
 * The real case: the evidence refresh #21708 took every impression from 8 upcoming
 * events Google already indexed and the gate turned them noindex,follow.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EVENT_DEMAND_RETAINED_PRUNE_DAYS,
  accumulateEventDemandRetained,
  eventDetailSlugDate,
  makeEventDemandGate,
  normalizeEventPath,
  readEventDemandRetained,
  sitemapLocs,
  writeEventDemandRetained,
} from '../scripts/lib/event-demand-retained.mjs';
import { buildGscDemandEvidence } from '../build-plugins/shared/trafficEvidenceFilter';
import { main as accumulateMain, readLiveSitemap } from '../scripts/accumulate-event-demand-retained.mjs';
import { runSeed } from '../scripts/seed-event-demand-retained.mjs';
import caseFixture from './fixtures/event-demand-retained-case-2026-12-15.json';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const EXEMPT = new Set(['TI', 'GR', 'VS']);
const TODAY = '2026-12-15';

function addDays(day: string, delta: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);
}

/** Impressed paths of a healthy evidence index (>= 10 000, else the gate is dormant), none of them an event of the case. */
function evidenceWithoutCaseEvents() {
  const pages: Record<string, number> = {};
  for (let i = 0; i < 10_500; i += 1) pages[`/guide-${i}/`] = 1;
  return buildGscDemandEvidence({ windowDays: 90, gsc: { pages } } as never);
}

// The 8 real events: slug -> canton, grouped from the pinned fixture (4 language paths each).
const CASE_CANTONS: Record<string, string> = {
  'fricktal-tanzt-paartanz-vom-feinsten-2026-09-12': 'AG',
  'schlagernacht-luzern-2027-03-20': 'LU',
  'leichtigkeit-2026-09-12': 'SZ',
  'luca-gygli-observe-2027-01-14': 'SG',
  'to-athena-2027-04-17': 'UR',
  'chilbi-urdorf-2026-10-02': 'ZH',
  'serdar-somuncu-hassias-2026-12-17': 'ZH',
  'timon-krause-happy-2027-10-03': 'ZH',
};
const caseEntries = Object.entries(CASE_CANTONS).map(([slug, canton]) => ({
  canton,
  comune: 'x',
  slug,
  paths: caseFixture.paths.filter((p) => p.includes(`/${slug}/`)),
}));
const pathsOf = (entry: { paths?: string[]; slug: string }) =>
  entry.paths ?? LOCALES.map((l) => `/${l}/eventi/x/${entry.slug}/`);

describe('event details: shape and normalisation', () => {
  it('recognises details of the four languages and rejects hubs and other sections', () => {
    expect(eventDetailSlugDate('/eventi/uri/andermatt/to-athena-2027-04-17/')).toBe('2027-04-17');
    expect(eventDetailSlugDate('https://frontaliereticino.ch/en/events/zurich/zurich/x-2027-01-02')).toBe('2027-01-02');
    expect(eventDetailSlugDate('/de/veranstaltungen/zurich/zurich/x-2027-01-02-2/')).toBe('2027-01-02');
    expect(eventDetailSlugDate('/fr/evenements/vaud/lausanne/x-2027-01-02/')).toBe('2027-01-02');
    expect(eventDetailSlugDate('/eventi/uri/andermatt/')).toBeNull();
    expect(eventDetailSlugDate('/eventi/')).toBeNull();
    expect(eventDetailSlugDate('/lavoro/ticino/x-2027-01-02/')).toBeNull();
    expect(eventDetailSlugDate('/en/eventi/uri/andermatt/x-2027-01-02/')).toBeNull();
    expect(normalizeEventPath('eventi/a/b/c-2027-01-02?x=1')).toBe('/eventi/a/b/c-2027-01-02/');
  });
});

describe('the demand gate with and without the retained set (real case, 8 events)', () => {
  const retained = new Set(caseFixture.paths);
  const gate = (set: Set<string>, demand = evidenceWithoutCaseEvents()) =>
    makeEventDemandGate({ demand, retained: set, exemptCantons: EXEMPT, pathsFor: pathsOf });

  it('fixture sanity: 8 events x 4 languages, all non-exempt cantons, none with an impression in the window', () => {
    expect(caseFixture.paths).toHaveLength(32);
    expect(caseEntries.every((e) => e.paths.length === 4 && !EXEMPT.has(e.canton))).toBe(true);
    const demand = evidenceWithoutCaseEvents();
    expect(demand.active).toBe(true);
    expect(caseEntries.some((e) => demand.hasImpressions(e.paths))).toBe(false);
  });

  it('without the set the 8 events are noindex, as in the incident', () => {
    for (const entry of caseEntries) expect(gate(new Set())(entry, false)).toBe(false);
  });

  it('with the seeded set the 8 events are indexable again', () => {
    for (const entry of caseEntries) expect(gate(retained)(entry, false)).toBe(true);
  });

  it('an upcoming event never seen (no impression, not in the set) stays noindex, as today', () => {
    const unseen = { canton: 'ZH', comune: 'x', slug: 'mai-visto-2027-05-05' };
    expect(gate(retained)(unseen, false)).toBe(false);
  });

  it('a single retained language URL is enough (the four hreflang URLs share one verdict)', () => {
    const [first] = caseEntries;
    expect(gate(new Set([first.paths[2]]))(first, false)).toBe(true);
  });

  it('past events keep the archive rules and exempt cantons stay indexable', () => {
    expect(gate(new Set())({ canton: 'ZH', comune: 'x', slug: 'finito-2026-01-01' }, true)).toBe(true);
    expect(gate(new Set())({ canton: 'ti', comune: 'x', slug: 'lugano-2027-05-05' }, false)).toBe(true);
  });

  it('an impression in the window still qualifies without the set, and dormant evidence keeps everything indexable', () => {
    const pages: Record<string, number> = {};
    for (let i = 0; i < 10_500; i += 1) pages[`/guide-${i}/`] = 1;
    const entry = { canton: 'ZH', comune: 'x', slug: 'con-impressioni-2027-05-05' };
    pages[`/en/eventi/x/${entry.slug}/`] = 2;
    const active = buildGscDemandEvidence({ windowDays: 90, gsc: { pages } } as never);
    expect(gate(new Set(), active)(entry, false)).toBe(true);
    const dormant = buildGscDemandEvidence({ windowDays: 30, gsc: { pages } } as never);
    expect(dormant.active).toBe(false);
    expect(gate(new Set(), dormant)({ canton: 'ZH', comune: 'x', slug: 'qualsiasi-2027-05-05' }, false)).toBe(true);
  });
});

describe('accumulation and pruning', () => {
  const live = (n: number) => Array.from({ length: n }, (_, i) => `https://frontaliereticino.ch/eventi/ticino/lugano/evento-${i}-2027-06-01/`);

  it('adds impressed event details and live sitemap details, ignoring hubs and other sections', () => {
    const { entries, stats } = accumulateEventDemandRetained({
      entries: {},
      impressedPaths: ['/eventi/zurigo/zurich/a-2027-03-01/', '/eventi/zurigo/', '/lavoro/ticino/x-2027-03-01/', '/de/veranstaltungen/zurich/zurich/a-2027-03-01/'],
      livePaths: ['https://frontaliereticino.ch/eventi/', 'https://frontaliereticino.ch/en/events/zurich/zurich/a-2027-03-01/'],
      today: TODAY,
    });
    expect(Object.keys(entries).sort()).toEqual([
      '/de/veranstaltungen/zurich/zurich/a-2027-03-01/',
      '/en/events/zurich/zurich/a-2027-03-01/',
      '/eventi/zurigo/zurich/a-2027-03-01/',
    ]);
    expect(Object.values(entries).every((day) => day === TODAY)).toBe(true);
    expect(stats).toMatchObject({ added: 3, pruned: 0, impressedDetails: 2, liveDetails: 1 });
  });

  it('never removes an entry because its impressions stopped, and never a future one even when idle for years', () => {
    const futureIdle = '/eventi/zurigo/zurich/futuro-2027-09-09/';
    const futureOld = '/eventi/zurigo/zurich/futuro-2027-10-10/';
    const { entries } = accumulateEventDemandRetained({
      entries: { [futureIdle]: addDays(TODAY, -400), [futureOld]: addDays(TODAY, -3) },
      impressedPaths: [],
      livePaths: live(800),
      today: TODAY,
    });
    expect(entries[futureIdle]).toBe(addDays(TODAY, -400));
    expect(entries[futureOld]).toBe(addDays(TODAY, -3));
  });

  it('prunes only entries that are idle AND past beyond the prune window, and only with a usable live sitemap', () => {
    const idlePast = `/eventi/zurigo/zurich/vecchio-${addDays(TODAY, -(EVENT_DEMAND_RETAINED_PRUNE_DAYS + 30))}/`;
    const seenRecentlyPast = `/eventi/zurigo/zurich/lungo-${addDays(TODAY, -(EVENT_DEMAND_RETAINED_PRUNE_DAYS + 30))}/`;
    const idleRecentStart = `/eventi/zurigo/zurich/recente-${addDays(TODAY, -5)}/`;
    const start: Record<string, string> = {
      [idlePast]: addDays(TODAY, -(EVENT_DEMAND_RETAINED_PRUNE_DAYS + 1)),
      [seenRecentlyPast]: addDays(TODAY, -2),
      [idleRecentStart]: addDays(TODAY, -(EVENT_DEMAND_RETAINED_PRUNE_DAYS + 40)),
    };
    const pruned = accumulateEventDemandRetained({ entries: start, livePaths: live(800), today: TODAY });
    expect(pruned.entries[idlePast]).toBeUndefined();
    expect(pruned.entries[seenRecentlyPast]).toBe(addDays(TODAY, -2));
    expect(pruned.entries[idleRecentStart]).toBeDefined();
    expect(pruned.stats.pruned).toBe(1);
    // no live sitemap, or an implausibly small one: nothing is pruned
    expect(accumulateEventDemandRetained({ entries: start, livePaths: null, today: TODAY }).entries[idlePast]).toBeDefined();
    expect(accumulateEventDemandRetained({ entries: start, livePaths: live(10), today: TODAY }).entries[idlePast]).toBeDefined();
  });

  it('an entry that is listed again refreshes its day, so an indexable upcoming event never ages', () => {
    const path = '/eventi/zurigo/zurich/lungo-2026-01-01/';
    const { entries } = accumulateEventDemandRetained({
      entries: { [path]: addDays(TODAY, -300) },
      livePaths: [...live(800), `https://frontaliereticino.ch${path}`],
      today: TODAY,
    });
    expect(entries[path]).toBe(TODAY);
  });
});

describe('refresh granularity', () => {
  it('rewrites an existing day only when it is a week old, so the daily refresh PR stays small', () => {
    const fresh = '/eventi/zurigo/zurich/fresco-2027-03-01/';
    const stale = '/eventi/zurigo/zurich/stantio-2027-03-01/';
    const { entries, stats } = accumulateEventDemandRetained({
      entries: { [fresh]: addDays(TODAY, -3), [stale]: addDays(TODAY, -8) },
      impressedPaths: [fresh, stale],
      today: TODAY,
    });
    expect(entries[fresh]).toBe(addDays(TODAY, -3));
    expect(entries[stale]).toBe(TODAY);
    expect(stats).toMatchObject({ added: 0, refreshed: 1 });
  });
});

describe('live upcoming-event sitemap discovery', () => {
  const origin = 'https://frontaliereticino.ch';
  const sitemapIndex = `${origin}/sitemap.xml`;
  const main = `${origin}/sitemap-eventi.xml`;
  const zurich = `${origin}/sitemap-eventi-zurigo.xml`;
  const zurich2 = `${origin}/sitemap-eventi-zurigo-2.xml`;
  const main2 = `${origin}/sitemap-eventi-2.xml`;
  const archive = `${origin}/sitemap-eventi-storici.xml`;
  const index = (children: string[]) =>
    `<sitemapindex>${children.map((url) => `<sitemap><loc>${url}</loc></sitemap>`).join('')}</sitemapindex>`;
  const urlset = (urls: string[]) =>
    `<urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;
  const eventA = `${origin}/eventi/ticino/lugano/evento-a-2027-03-01/`;
  const eventB = `${origin}/eventi/zurigo/zurich/evento-b-2027-03-01/`;
  const eventC = `${origin}/eventi/zurigo/zurich/evento-c-2027-03-01/`;
  const eventD = `${origin}/eventi/ticino/lugano/evento-d-2027-03-01/`;

  afterEach(() => vi.unstubAllGlobals());

  function mockSitemaps(documents: Record<string, string>) {
    const fetchMock = vi.fn(async (url: string) => documents[url] === undefined
      ? new Response('', { status: 503 })
      : new Response(documents[url]));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('reads the main file and cantonal shards once, including both kinds of continuation', async () => {
    const fetchMock = mockSitemaps({
      [sitemapIndex]: index([main, archive, zurich, zurich2, main2, zurich, `${origin}/sitemap-pages.xml`]),
      [main]: urlset([eventA]),
      [zurich]: urlset([eventB]),
      [zurich2]: urlset([eventB, eventC]),
      [main2]: urlset([eventD]),
    });
    expect(await readLiveSitemap()).toEqual([eventA, eventB, eventC, eventD]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([sitemapIndex, main, zurich, zurich2, main2]);
  });

  it.each([undefined, '<html>maintenance</html>', '<urlset><url><loc>https://example.test/</loc></url>'])(
    'discards the whole live read if a shard is unavailable or incomplete (%s)',
    async (invalid) => {
      mockSitemaps({
        [sitemapIndex]: index([main, zurich]),
        [main]: urlset([eventA]),
        ...(invalid === undefined ? {} : { [zurich]: invalid }),
      });
      expect(await readLiveSitemap()).toBeNull();
    },
  );

  it('keeps the explicit single-sitemap URL override', async () => {
    const fetchMock = mockSitemaps({ [zurich]: urlset([eventB]) });
    expect(await readLiveSitemap({ 'sitemap-url': zurich })).toEqual([eventB]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([zurich]);
  });
});

describe('workflow wiring', () => {
  it('the daily evidence refresh accumulates the set before opening its PR and stages the file, fail-open', () => {
    const workflow = fs.readFileSync(path.resolve(__dirname, '../.github/workflows/build-evidence-and-tune.yml'), 'utf8');
    const build = workflow.indexOf('node scripts/build-evidence-index.mjs');
    const accumulate = workflow.indexOf('node scripts/accumulate-event-demand-retained.mjs');
    const openPr = workflow.indexOf('- name: Open PR with evidence snapshot');
    expect(build).toBeGreaterThan(-1);
    expect(accumulate).toBeGreaterThan(build);
    expect(openPr).toBeGreaterThan(accumulate);
    expect(workflow.slice(workflow.lastIndexOf('- name:', accumulate), accumulate)).toContain('continue-on-error: true');
    expect(workflow).toMatch(/for file in [^\n]*event-demand-retained\.json/u);
  });
});

describe('file format and fail-closed reading', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
  const tmp = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'event-retained-'));
    dirs.push(dir);
    return dir;
  };

  it('round-trips sorted through the atomic writer, in the committed one-entry-per-line shape', () => {
    const file = path.join(tmp(), 'retained.json');
    const entries = { '/eventi/b/c/z-2027-01-02/': TODAY, '/eventi/a/c/y-2027-01-02/': TODAY };
    writeEventDemandRetained(file, entries);
    expect(Object.keys(readEventDemandRetained(file))).toEqual(['/eventi/a/c/y-2027-01-02/', '/eventi/b/c/z-2027-01-02/']);
    expect(fs.readFileSync(file, 'utf8')).toBe(
      `{\n  "version": 1,\n  "entries": {\n    "/eventi/a/c/y-2027-01-02/": "${TODAY}",\n    "/eventi/b/c/z-2027-01-02/": "${TODAY}"\n  }\n}\n`,
    );
    writeEventDemandRetained(file, {});
    expect(fs.readFileSync(file, 'utf8')).toBe('{\n  "version": 1,\n  "entries": {}\n}\n');
  });

  it('an absent file is the empty set, a present but corrupt one is an explicit error', () => {
    const dir = tmp();
    const file = path.join(dir, 'retained.json');
    expect(readEventDemandRetained(file)).toEqual({});
    fs.writeFileSync(file, '{"version": 1, "entries": {"/eventi/a/c/y-2027-01-0');
    expect(() => readEventDemandRetained(file)).toThrow(/not valid JSON/u);
    fs.writeFileSync(file, '');
    expect(() => readEventDemandRetained(file)).toThrow(/not valid JSON/u);
    fs.writeFileSync(file, JSON.stringify({ version: 2, entries: {} }));
    expect(() => readEventDemandRetained(file)).toThrow(/expected shape/u);
    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: ['x'] }));
    expect(() => readEventDemandRetained(file)).toThrow(/expected shape/u);
    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: { '/eventi/a/': TODAY } }));
    expect(() => readEventDemandRetained(file)).toThrow(/malformed entry/u);
    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: { '/eventi/a/c/y-2027-01-02/': 'ieri' } }));
    expect(() => readEventDemandRetained(file)).toThrow(/malformed entry/u);
    fs.rmSync(file);
    fs.mkdirSync(file); // present but not a readable file
    expect(() => readEventDemandRetained(file)).toThrow(/cannot be read/u);
  });

  const previous = { '/eventi/zurigo/zurich/gia-visto-2027-03-01/': '2026-12-01' };
  const sitemapXml = `<urlset>${Array.from({ length: 3 }, (_, i) => `<url><loc>https://frontaliereticino.ch/eventi/ticino/lugano/nuovo-${i}-2027-06-01/</loc></url>`).join('')}</urlset>`;
  const boom = () => { throw new Error('write interrupted'); };

  it('the writer interrupted after the temp file is complete leaves the original bytes and no temp file', () => {
    const dir = tmp();
    const file = path.join(dir, 'retained.json');
    writeEventDemandRetained(file, previous);
    const before = fs.readFileSync(file);
    expect(() => writeEventDemandRetained(file, { ...previous, '/eventi/a/b/c-2027-01-01/': TODAY }, { beforeReplace: boom })).toThrow('write interrupted');
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(readEventDemandRetained(file)).toEqual(previous);
    expect(fs.readdirSync(dir)).toEqual(['retained.json']);
  });

  it('the accumulation writer, interrupted while writing, keeps the previous bytes and paths', async () => {
    const dir = tmp();
    const file = path.join(dir, 'retained.json');
    writeEventDemandRetained(file, previous);
    const before = fs.readFileSync(file);
    const evidence = path.join(dir, 'evidence.json');
    const sitemap = path.join(dir, 'sitemap.xml');
    fs.writeFileSync(evidence, JSON.stringify({ gsc: { pages: { '/eventi/zurigo/zurich/nuovo-2027-04-01/': 3 } } }));
    fs.writeFileSync(sitemap, sitemapXml);
    const args = ['--file', file, '--evidence', evidence, '--sitemap-file', sitemap, '--today', TODAY];
    await accumulateMain(args, { beforeReplace: boom });
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(readEventDemandRetained(file)).toEqual(previous);
    expect(fs.readdirSync(dir).sort()).toEqual(['evidence.json', 'retained.json', 'sitemap.xml']);
    // the same call without the interruption does write
    await accumulateMain(args);
    expect(Object.keys(readEventDemandRetained(file))).toContain('/eventi/zurigo/zurich/nuovo-2027-04-01/');
  });

  it('the accumulation leaves a corrupt existing file untouched instead of replacing it', async () => {
    const dir = tmp();
    const file = path.join(dir, 'retained.json');
    fs.writeFileSync(file, '{"version": 1, "entr');
    const evidence = path.join(dir, 'evidence.json');
    fs.writeFileSync(evidence, JSON.stringify({ gsc: { pages: {} } }));
    await accumulateMain(['--file', file, '--evidence', evidence, '--no-live', '--today', TODAY]);
    expect(fs.readFileSync(file, 'utf8')).toBe('{"version": 1, "entr');
  });

  it('the seed writer, interrupted while writing, keeps the previous bytes and paths', () => {
    const dir = tmp();
    const file = path.join(dir, 'retained.json');
    writeEventDemandRetained(file, previous);
    const before = fs.readFileSync(file);
    const sitemap = path.join(dir, 'sitemap.xml');
    fs.writeFileSync(sitemap, sitemapXml);
    const versions = () => [{ sha: 'a'.repeat(40), day: '2026-12-10', pages: { '/eventi/zurigo/zurich/storico-2027-04-01/': 2 } }];
    const argv = ['--out', file, '--sitemap-file', sitemap, '--today', TODAY];
    expect(() => runSeed(argv, { readVersions: versions, beforeReplace: boom, log: () => {} })).toThrow('write interrupted');
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(readEventDemandRetained(file)).toEqual(previous);
    expect(fs.readdirSync(dir).sort()).toEqual(['retained.json', 'sitemap.xml']);
    const report = runSeed(argv, { readVersions: versions, log: () => {} });
    expect(report).toMatchObject({ evidenceUnion: 1, total: 4 });
  });

  it('the seed refuses to run without a readable live sitemap and leaves an existing output unchanged', () => {
    const dir = tmp();
    const file = path.join(dir, 'retained.json');
    writeEventDemandRetained(file, previous);
    const before = fs.readFileSync(file);
    const versions = () => [{ sha: 'b'.repeat(40), day: '2026-12-10', pages: { '/eventi/zurigo/zurich/storico-2027-04-01/': 2 } }];
    const opts = { readVersions: versions, log: () => {} };
    expect(() => runSeed(['--out', file, '--today', TODAY], opts)).toThrow(/--sitemap-file/u);
    expect(() => runSeed(['--out', file, '--sitemap-file', path.join(dir, 'assente.xml')], opts)).toThrow(/cannot read/u);
    const empty = path.join(dir, 'vuota.xml');
    fs.writeFileSync(empty, '<urlset><url><loc>https://frontaliereticino.ch/eventi/</loc></url></urlset>');
    expect(() => runSeed(['--out', file, '--sitemap-file', empty], opts)).toThrow(/no event detail URL/u);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });

  it('reads <loc> values of a sitemap document', () => {
    expect(sitemapLocs('<urlset><url><loc>https://a/</loc></url><url><loc> https://b/ </loc></url></urlset>')).toEqual(['https://a/', 'https://b/']);
  });
});
