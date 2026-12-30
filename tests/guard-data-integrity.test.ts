import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CRAWLER_GRACE_PERIOD_MAX_MISSES } from '../scripts/lib/crawler-grace-policy.mjs';

// Regression cover for #5524 (item 1): before the CLI guard, this module ran
// `main()` at import time (`process.exit(2)` with no argv, or a real `git`
// spawn otherwise) — importing it in a test executed it. No test could exist
// for the script that decides whether a data-truncation revert fires.

const execFileSync = vi.fn();
vi.mock('node:child_process', () => {
  const mock = { execFileSync: (...args: unknown[]) => execFileSync(...args) };
  return { ...mock, default: mock };
});

const gitCalls = () => execFileSync.mock.calls.map((c) => c[1] as string[]);

const isoDateFromToday = (offsetDays: number) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
};

const dateOffset = (dateValue: string, offsetDays: number) => {
  const date = new Date(`${dateValue}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
};

function safeRewriteShards(date: string) {
  const previousShard = JSON.stringify({ entries: [{
    date,
    totalJobs: 10,
    added: 1,
    updated: 2,
    removed: 0,
    addedKeys: ['url:added'],
    updatedKeys: [],
    removedKeys: [],
    companyStats: [{
      key: 'company',
      name: 'Company',
      addedKeys: ['url:added'],
      updatedKeys: [],
      removedKeys: [],
      updatedCount: 2,
    }],
    locationStats: [{
      key: 'location',
      name: 'Location',
      addedKeys: [],
      updatedKeys: [],
      removedKeys: [],
      updatedCount: 2,
    }],
    titleStats: [{
      key: 'raw-title',
      name: 'Raw title',
      addedKeys: [],
      updatedKeys: [],
      removedKeys: [],
    }],
  }] });
  const nextShard = JSON.stringify({ entries: [{
    date,
    totalJobs: 10,
    added: 1,
    updated: 2,
    removed: 0,
    addedKeys: ['url:added'],
    updatedKeys: [],
    removedKeys: [],
    companyStats: [{
      key: 'company',
      name: 'Company',
      addedKeys: ['url:added'],
      updatedKeys: [],
      removedKeys: [],
      updatedCount: 2,
    }],
    locationStats: [{
      key: 'location',
      name: 'Location',
      addedKeys: [],
      updatedKeys: [],
      removedKeys: [],
      updatedCount: 2,
    }],
    titleStats: [{
      key: 'titolo-italiano',
      name: 'Titolo italiano',
      addedKeys: [],
      updatedKeys: [],
      removedKeys: [],
    }],
  }] });
  return { previousShard, nextShard };
}

function ageCompactionShards(date: string) {
  const previous = {
    date,
    totalJobs: 10,
    added: 1,
    updated: 2,
    removed: 0,
    addedKeys: ['url:added'],
    updatedKeys: ['url:updated-1', 'url:updated-2'],
    removedKeys: [],
    companyStats: [{
      key: 'company',
      name: 'Company',
      addedKeys: ['url:added'],
      updatedKeys: ['url:updated-1', 'url:updated-2'],
      removedKeys: [],
      updatedCount: 2,
    }],
    locationStats: [{ key: 'location', name: 'Location', addedKeys: [] }],
    titleStats: [{ key: 'title', name: 'Title', addedKeys: [] }],
    sourceVersion: 'preserve-this-field',
  };
  const next = {
    ...previous,
    addedKeys: [],
    updatedKeys: [],
    removedKeys: [],
    companyStats: [],
    locationStats: [],
    titleStats: [],
  };
  return {
    previousShard: JSON.stringify({ entries: [previous] }),
    nextShard: JSON.stringify({ entries: [next] }),
  };
}

function historyManifest(currentDate: string, shardDate: string) {
  return JSON.stringify({
    version: 2,
    format: 'daily-entry-shards',
    days: [shardDate, currentDate].sort(),
  });
}

beforeEach(() => {
  execFileSync.mockReset();
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('guard-data-integrity — import-time safety', () => {
  it('importing the module does not spawn git or exit the process', async () => {
    await import('../scripts/ci/guard-data-integrity.mjs');
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it('exports a callable main() distinct from the CLI entrypoint', async () => {
    const mod = await import('../scripts/ci/guard-data-integrity.mjs');
    expect(typeof mod.main).toBe('function');
  });
});

describe('guard-data-integrity — main() detects a catastrophic shrink', () => {
  const BEFORE = 'aaa0000';
  const AFTER = 'bbb1111';
  const BIG_FILE = 'data/seo-404-compat-paths.json';

  beforeEach(() => {
    process.argv[2] = BEFORE;
    process.argv[3] = AFTER;
  });

  afterEach(() => {
    process.argv.length = 2;
  });

  it('flags a >70% shrink on a >1MB file as a violation', async () => {
    execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'merge-base') return '';
      if (args[0] === 'diff') return `${BIG_FILE}\n`;
      if (args[0] === 'cat-file') {
        const ref = args[2].split(':')[0];
        return ref === BEFORE ? '2000000' : '100000'; // 95% shrink
      }
      return '';
    });
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const { main } = await import('../scripts/ci/guard-data-integrity.mjs');
    main();

    const written = writeSpy.mock.calls.map((c) => c[0]).join('');
    const violations = JSON.parse(written);
    expect(violations).toHaveLength(1);
    expect(violations[0].file).toBe(BIG_FILE);
    writeSpy.mockRestore();
  });

  it('ignores a shrink under the byte floor (not an accumulator)', async () => {
    execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'merge-base') return '';
      if (args[0] === 'diff') return 'data/small.json\n';
      if (args[0] === 'cat-file') {
        const ref = args[2].split(':')[0];
        return ref === BEFORE ? '500000' : '1000'; // big % shrink, but small file
      }
      return '';
    });
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const { main } = await import('../scripts/ci/guard-data-integrity.mjs');
    main();

    const written = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(written)).toEqual([]);
    writeSpy.mockRestore();
  });

  it('ignores a proven-safe historical job-stats locale rewrite', async () => {
    const historicalDate = isoDateFromToday(-2);
    const jobStatsFile = `data/jobs-stats-history/${historicalDate}.json`;
    const { previousShard, nextShard } = safeRewriteShards(historicalDate);

    process.argv[2] = BEFORE;
    process.argv[3] = AFTER;
    execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'merge-base') return '';
      if (args[0] === 'diff') return `${jobStatsFile}\n`;
      if (args[0] === 'cat-file' && args[1] === '-s') {
        const ref = args[2].split(':')[0];
        return ref === BEFORE ? '8451534' : '2086213';
      }
      if (args[0] === 'cat-file' && args[1] === 'blob') {
        const ref = args[2].split(':')[0];
        return ref === BEFORE ? previousShard : nextShard;
      }
      return '';
    });
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const { main } = await import('../scripts/ci/guard-data-integrity.mjs');
    main();

    const written = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(written)).toEqual([]);
    writeSpy.mockRestore();
  });

  it('ignores an exact age compaction only when the after-ref manifest proves the cutoff', async () => {
    const currentDate = isoDateFromToday(0);
    const historicalDate = dateOffset(currentDate, -31);
    const jobStatsFile = `data/jobs-stats-history/${historicalDate}.json`;
    const { previousShard, nextShard } = ageCompactionShards(historicalDate);

    execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'merge-base') return '';
      if (args[0] === 'diff') return `${jobStatsFile}\n`;
      if (args[0] === 'cat-file' && args[1] === '-s') {
        const ref = args[2].split(':')[0];
        return ref === BEFORE ? '2779208' : '306';
      }
      if (args[0] === 'cat-file' && args[1] === 'blob') {
        const [ref, file] = args[2].split(':');
        if (file === jobStatsFile) return ref === BEFORE ? previousShard : nextShard;
        if (file === 'data/jobs-stats-history/manifest.json' && ref === AFTER) {
          return historyManifest(currentDate, historicalDate);
        }
      }
      return '';
    });
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const { main } = await import('../scripts/ci/guard-data-integrity.mjs');
    main();

    const written = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(written)).toEqual([]);
    writeSpy.mockRestore();
  });

  it.each([
    ['a date inside the 30-day window', (date: string) => historyManifest(dateOffset(date, 29), date)],
    ['a future manifest date', (date: string) => historyManifest(dateOffset(date, 33), date)],
    ['a missing manifest', () => null],
    ['a malformed manifest', () => '{"format":"daily-entry-shards","days":["bad-date"]}'],
  ])('keeps the shrink violation for %s', async (_label, manifestFor) => {
    const today = isoDateFromToday(0);
    const historicalDate = dateOffset(today, -31);
    const jobStatsFile = `data/jobs-stats-history/${historicalDate}.json`;
    const { previousShard, nextShard } = ageCompactionShards(historicalDate);
    const manifest = manifestFor(historicalDate);

    execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'merge-base') return '';
      if (args[0] === 'diff') return `${jobStatsFile}\n`;
      if (args[0] === 'cat-file' && args[1] === '-s') {
        const ref = args[2].split(':')[0];
        return ref === BEFORE ? '2779208' : '306';
      }
      if (args[0] === 'cat-file' && args[1] === 'blob') {
        const [ref, file] = args[2].split(':');
        if (file === jobStatsFile) return ref === BEFORE ? previousShard : nextShard;
        if (file === 'data/jobs-stats-history/manifest.json' && ref === AFTER) {
          if (manifest === null) throw new Error('manifest unavailable');
          return manifest;
        }
      }
      return '';
    });
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const { main } = await import('../scripts/ci/guard-data-integrity.mjs');
    main();

    const written = writeSpy.mock.calls.map((c) => c[0]).join('');
    const violations = JSON.parse(written);
    expect(violations).toHaveLength(1);
    expect(violations[0].file).toBe(jobStatsFile);
    writeSpy.mockRestore();
  });

  it('flags a proven-safe-looking rewrite of the current job-stats shard', async () => {
    const currentDate = isoDateFromToday(0);
    const jobStatsFile = `data/jobs-stats-history/${currentDate}.json`;
    const { previousShard, nextShard } = safeRewriteShards(currentDate);

    execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'merge-base') return '';
      if (args[0] === 'diff') return `${jobStatsFile}\n`;
      if (args[0] === 'cat-file' && args[1] === '-s') {
        const ref = args[2].split(':')[0];
        return ref === BEFORE ? '8451534' : '2086213';
      }
      if (args[0] === 'cat-file' && args[1] === 'blob') {
        const ref = args[2].split(':')[0];
        return ref === BEFORE ? previousShard : nextShard;
      }
      return '';
    });
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const { main } = await import('../scripts/ci/guard-data-integrity.mjs');
    main();

    const written = writeSpy.mock.calls.map((c) => c[0]).join('');
    const violations = JSON.parse(written);
    expect(violations).toHaveLength(1);
    expect(violations[0].file).toBe(jobStatsFile);
    writeSpy.mockRestore();
  });

  it('ignores the proven Swiss Re foreign-listing prune', async () => {
    const swissReFile = 'data/jobs/by-crawler/swiss-re.json';
    const previous = JSON.stringify([
      { url: 'https://jobs.swissre.com/bratislava', companyKey: 'swiss-re', location: 'Bratislava, SK' },
      { url: 'https://jobs.swissre.com/mexico-city', companyKey: 'swiss-re', location: 'Mexico City, MX' },
      {
        url: 'https://jobs.swissre.com/legacy-zurich',
        companyKey: 'swiss-re',
        location: 'Zürich',
        crawlerMissStreak: CRAWLER_GRACE_PERIOD_MAX_MISSES,
      },
    ]);
    const next = JSON.stringify([
      { url: 'https://jobs.swissre.com/zurich', companyKey: 'swiss-re', location: 'Zurich, CH' },
    ]);

    execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'merge-base') return '';
      if (args[0] === 'diff') return `${swissReFile}\n`;
      if (args[0] === 'cat-file' && args[1] === '-s') {
        const ref = args[2].split(':')[0];
        return ref === BEFORE ? '2000000' : '100000';
      }
      if (args[0] === 'cat-file' && args[1] === 'blob') {
        const ref = args[2].split(':')[0];
        return ref === BEFORE ? previous : next;
      }
      return '';
    });
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const { main } = await import('../scripts/ci/guard-data-integrity.mjs');
    main();

    const written = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(written)).toEqual([]);
    writeSpy.mockRestore();
  });

  it('ignores the proven Bühler source-geography prune', async () => {
    const buehlerFile = 'data/jobs/by-crawler/buehler.json';
    const legacySource = 'Bühler Group Dedicated Parser (Prospective medium 1008005)';
    const previous = JSON.stringify([
      {
        url: 'https://jobs.buhlergroup.com/foreign',
        companyKey: 'buehler',
        source: legacySource,
        location: 'Plymouth',
        canton: 'SG',
        addressRegion: 'SG',
        country: 'CH',
        addressCountry: 'CH',
        crawlerMissStreak: CRAWLER_GRACE_PERIOD_MAX_MISSES,
      },
      {
        url: 'https://jobs.buhlergroup.com/legacy-uzwil',
        companyKey: 'buehler',
        source: legacySource,
        location: 'Uzwil',
        canton: 'SG',
        addressRegion: 'SG',
        country: 'CH',
        addressCountry: 'CH',
        crawlerMissStreak: CRAWLER_GRACE_PERIOD_MAX_MISSES,
      },
      {
        url: 'https://jobs.buhlergroup.com/uzwil',
        companyKey: 'buehler',
        source: legacySource,
        location: 'Uzwil',
        canton: 'SG',
        addressRegion: 'SG',
        country: 'CH',
        addressCountry: 'CH',
      },
    ]);
    const next = JSON.stringify([{
      url: 'https://jobs.buhlergroup.com/uzwil',
      companyKey: 'buehler',
      source: legacySource,
      location: 'Uzwil',
      canton: 'SG',
      addressRegion: 'SG',
      country: 'CH',
      addressCountry: 'CH',
    }]);

    execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'merge-base') return '';
      if (args[0] === 'diff') return `${buehlerFile}\n`;
      if (args[0] === 'cat-file' && args[1] === '-s') {
        const ref = args[2].split(':')[0];
        return ref === BEFORE ? '2000000' : '100000';
      }
      if (args[0] === 'cat-file' && args[1] === 'blob') {
        const ref = args[2].split(':')[0];
        return ref === BEFORE ? previous : next;
      }
      return '';
    });
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const { main } = await import('../scripts/ci/guard-data-integrity.mjs');
    main();

    const written = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(written)).toEqual([]);
    writeSpy.mockRestore();
  });

  it('does not exempt an unsafe Swiss Re slice shrink', async () => {
    const swissReFile = 'data/jobs/by-crawler/swiss-re.json';
    const previous = JSON.stringify([
      { url: 'https://jobs.swissre.com/zurich-1', companyKey: 'swiss-re', location: 'Zurich, CH' },
      { url: 'https://jobs.swissre.com/zurich-2', companyKey: 'swiss-re', location: 'Zurich, CH' },
    ]);
    const next = JSON.stringify([
      { url: 'https://jobs.swissre.com/zurich-1', companyKey: 'swiss-re', location: 'Zurich, CH' },
    ]);

    execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'merge-base') return '';
      if (args[0] === 'diff') return `${swissReFile}\n`;
      if (args[0] === 'cat-file' && args[1] === '-s') {
        const ref = args[2].split(':')[0];
        return ref === BEFORE ? '2000000' : '100000';
      }
      if (args[0] === 'cat-file' && args[1] === 'blob') {
        const ref = args[2].split(':')[0];
        return ref === BEFORE ? previous : next;
      }
      return '';
    });
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const { main } = await import('../scripts/ci/guard-data-integrity.mjs');
    main();

    const written = writeSpy.mock.calls.map((c) => c[0]).join('');
    const violations = JSON.parse(written);
    expect(violations).toHaveLength(1);
    expect(violations[0].file).toBe(swissReFile);
    writeSpy.mockRestore();
  });
  describe('the events dataset, an index and its parts (2026-12-30)', () => {
    const INDEX = 'data/events.json';
    const rows = (source: string, count: number) => Array.from({ length: count }, (_, n) => ({ id: `${source}:${n}`, title: 'x'.repeat(1_000) }));
    const part = (events: unknown[]) => JSON.stringify({ schemaVersion: 1, events });
    const whole = (events: unknown[]) => ({ [INDEX]: part(events) });
    const split = (parts: Record<string, unknown[]>) => ({
      [INDEX]: JSON.stringify({
        schemaVersion: 1,
        totalEvents: Object.values(parts).flat().length,
        parts: Object.entries(parts).map(([name, events]) => ({ path: `events-parti/${name}.json`, count: events.length })),
      }),
      ...Object.fromEntries(Object.entries(parts).map(([name, events]) => [`data/events-parti/${name}.json`, part(events)])),
    });

    async function runGuard(before: Record<string, string>, after: Record<string, string>) {
      const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((file) => before[file] !== after[file]);
      execFileSync.mockImplementation((_cmd: string, args: string[]) => {
        if (args[0] === 'diff') return `${changed.join('\n')}\n`;
        if (args[0] !== 'cat-file') return '';
        const [ref, file] = args[2].split(':');
        const text = (ref === BEFORE ? before : after)[file];
        if (text === undefined) throw new Error('missing blob');
        return args[1] === '-s' ? String(Buffer.byteLength(text)) : text;
      });
      const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const { main } = await import('../scripts/ci/guard-data-integrity.mjs');
      main();
      const written = writeSpy.mock.calls.map((c) => c[0]).join('');
      writeSpy.mockRestore();
      return JSON.parse(written) as Array<{ file: string; reason?: string }>;
    }

    const all = rows('fonte', 3_000);

    it('accepts the split of the single file: the index shrinks, no event is lost', async () => {
      expect(await runGuard(whole(all), split({ 'archivio-2026': all.slice(0, 2_000), 'attuali-fonte': all.slice(2_000) }))).toEqual([]);
    });

    it('accepts events that move from a source to the archive', async () => {
      const before = split({ 'archivio-2026': all.slice(0, 1_000), 'attuali-fonte': all.slice(1_000) });
      const after = split({ 'archivio-2026': all.slice(0, 2_900), 'attuali-fonte': all.slice(2_900) });
      expect(await runGuard(before, after)).toEqual([]);
    });

    it('flags a dataset emptied behind an index too small for the byte floor', async () => {
      const violations = await runGuard(split({ 'attuali-fonte': all }), whole([]));
      expect(violations.map((v) => v.file)).toEqual([INDEX]);
    });

    it('flags the index deleted by a push, not the one a push creates', async () => {
      const before = split({ 'attuali-fonte': all });
      const { [INDEX]: _index, ...orphanParts } = before;
      expect((await runGuard(before, orphanParts)).map((v) => [v.file, v.reason])).toEqual([[INDEX, 'the events index was deleted']]);
      expect(await runGuard({}, before)).toEqual([]);
    });

    it('flags once, on the index, parts that no longer hold the events of the index', async () => {
      const before = split({ 'archivio-2026': all.slice(0, 1_000), 'attuali-fonte': all.slice(1_000) });
      const missing = Object.fromEntries(Object.entries(before).filter(([file]) => !file.includes('archivio')));
      const short = { ...before, 'data/events-parti/attuali-fonte.json': part(all.slice(1_000, 1_100)) };
      expect((await runGuard(before, missing)).map((v) => [v.file, v.reason])).toEqual([[INDEX, 'events-parti/archivio-2026.json is missing']]);
      expect((await runGuard(before, short)).map((v) => [v.file, v.reason])).toEqual([
        [INDEX, 'events-parti/attuali-fonte.json holds 100 events, the index says 2000'],
      ]);
      const fake = { ...before, 'data/events-parti/attuali-fonte.json': JSON.stringify({ events: 'x'.repeat(2_000) }) };
      expect((await runGuard(before, fake)).map((v) => [v.file, v.reason])).toEqual([
        [INDEX, 'events-parti/attuali-fonte.json holds no events array'],
      ]);
      // Same total and same counts, but one part is read twice and the other never.
      const even = split({ 'archivio-2026': all.slice(0, 1_500), 'attuali-fonte': all.slice(1_500) });
      const repeated = { ...even, [INDEX]: even[INDEX].replace('archivio-2026', 'attuali-fonte') };
      expect((await runGuard(even, repeated)).map((v) => [v.file, v.reason])).toEqual([
        [INDEX, 'the events index lists events-parti/attuali-fonte.json twice'],
      ]);
      const unnamed = { ...even, [INDEX]: even[INDEX].replace('"path":"events-parti/archivio-2026.json",', '') };
      expect((await runGuard(even, unnamed)).map((v) => v.reason)).toEqual(['the events index lists a part without path']);
      const ordered = (positions: number[]) => {
        const files = split({ 'archivio-2026': all.slice(0, 2), 'attuali-fonte': all.slice(2, 4) });
        const index = JSON.parse(files[INDEX]);
        index.parts.forEach((entry: { order?: number[] }, n: number) => { entry.order = positions.slice(n * 2, n * 2 + 2); });
        return { ...files, [INDEX]: JSON.stringify(index) };
      };
      expect(await runGuard(ordered([0, 1, 2, 3]), ordered([3, 1, 2, 0]))).toEqual([]);
      expect((await runGuard(ordered([0, 1, 2, 3]), ordered([0, 1, 1, 3]))).map((v) => v.reason)).toEqual([
        'the events index gives two events the same position',
      ]);
      // The push that repairs such a dataset is not a violation.
      expect(await runGuard(missing, before)).toEqual([]);
    });
  });

  describe('housekeeping archive move into the paired expired slice (#9876)', () => {
    const ACTIVE = 'data/jobs/by-crawler/convit-holding.json';
    const EXPIRED = 'data/jobs/expired/by-crawler/convit-holding.json';
    const job = (n: number) => ({
      url: `https://www.careers-page.com/convit-holding-gmbh/job/${n}`,
      slug: `consulente-${n}-convit-lugano`,
      sourceIdentity: `url:https://www.careers-page.com/convit-holding-gmbh/job/${n}`,
    });
    const archived = (n: number, extra: Record<string, unknown> = {}) => ({
      slug: `consulente-${n}-convit-lugano`,
      expiredAt: '2026-09-28T11:25:24.215Z',
      ...extra,
    });
    const previous = JSON.stringify({ crawlerKey: 'convit-holding', jobs: [job(1), job(2), job(3), job(4)] });
    const next = JSON.stringify({ crawlerKey: 'convit-holding', jobs: [job(1)] });

    function runGuard(expiredAfter: string | null, nextRaw: string = next) {
      execFileSync.mockImplementation((_cmd: string, args: string[]) => {
        if (args[0] === 'merge-base') return '';
        if (args[0] === 'diff') return `${ACTIVE}\n`;
        if (args[0] === 'cat-file' && args[1] === '-s') {
          const ref = args[2].split(':')[0];
          return ref === BEFORE ? '1620353' : '191884';
        }
        if (args[0] === 'cat-file' && args[1] === 'blob') {
          const [ref, file] = args[2].split(':');
          if (file === EXPIRED) {
            if (ref !== AFTER || expiredAfter === null) throw new Error('missing blob');
            return expiredAfter;
          }
          return ref === BEFORE ? previous : nextRaw;
        }
        return '';
      });
      const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      return import('../scripts/ci/guard-data-integrity.mjs').then(({ main }) => {
        main();
        const written = writeSpy.mock.calls.map((c) => c[0]).join('');
        writeSpy.mockRestore();
        return JSON.parse(written) as Array<{ file: string }>;
      });
    }

    it('accepts the shrink when every removed job is archived in the same push', async () => {
      const expired = JSON.stringify([
        archived(2),
        // slug displaced by the 3-way merge: still found through previousSlugs
        archived(9, { slug: 'other-slug', previousSlugs: ['consulente-3-convit-lugano'] }),
        // no slug match: found through the source identity
        archived(8, { slug: 'renamed', sourceIdentity: 'url:https://www.careers-page.com/convit-holding-gmbh/job/4' }),
      ]);
      expect(await runGuard(expired)).toEqual([]);
    });

    it('still flags the shrink when one removed job is missing from the archive', async () => {
      const violations = await runGuard(JSON.stringify([archived(2), archived(3)]));
      expect(violations.map((v) => v.file)).toEqual([ACTIVE]);
    });

    it('does not count archive entries without a valid expiredAt', async () => {
      const expired = JSON.stringify([archived(2), archived(3), archived(4, { expiredAt: 'not-a-date' })]);
      expect((await runGuard(expired)).map((v) => v.file)).toEqual([ACTIVE]);
    });

    it('stays closed when the paired expired slice is absent or not an archive', async () => {
      expect((await runGuard(null)).map((v) => v.file)).toEqual([ACTIVE]);
      expect((await runGuard('{"jobs":[]}')).map((v) => v.file)).toEqual([ACTIVE]);
    });

    it('reads the paired archive across its shards (scripts/lib/expired-slice-store.mjs)', async () => {
      // The monolith stopped growing past the shard target: jobs 3 and 4 were
      // archived into `<key>.shard-001.json` by the same push.
      const SHARD = 'data/jobs/expired/by-crawler/convit-holding.shard-001.json';
      const run = (shardRaw: string) => {
        execFileSync.mockImplementation((_cmd: string, args: string[]) => {
          if (args[0] === 'merge-base') return '';
          if (args[0] === 'diff') return `${ACTIVE}\n`;
          if (args[0] === 'ls-tree') {
            return 'convit-holding.json\nconvit-holding.shard-001.json\nconvit-holding-x.json\nother.json\n';
          }
          if (args[0] === 'cat-file' && args[1] === '-s') {
            const ref = args[2].split(':')[0];
            return ref === BEFORE ? '1620353' : '191884';
          }
          if (args[0] === 'cat-file' && args[1] === 'blob') {
            const [ref, file] = args[2].split(':');
            if (file === EXPIRED) return JSON.stringify([archived(2)]);
            if (file === SHARD) return shardRaw;
            if (file.startsWith('data/jobs/expired/')) throw new Error(`unexpected archive read ${file}`);
            return ref === BEFORE ? previous : next;
          }
          return '';
        });
        const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        return import('../scripts/ci/guard-data-integrity.mjs').then(({ main }) => {
          main();
          const written = writeSpy.mock.calls.map((c) => c[0]).join('');
          writeSpy.mockRestore();
          return JSON.parse(written) as Array<{ file: string }>;
        });
      };
      expect(await run(JSON.stringify([archived(3), archived(4)]))).toEqual([]);
      // A removed job archived nowhere still fails, shards or not.
      expect((await run(JSON.stringify([archived(3)]))).map((v) => v.file)).toEqual([ACTIVE]);
    });

    describe('when the same push also publishes new jobs (crawler run, convit-holding 2026-09-27)', () => {
      // A crawler archives its dead postings and writes the new ones in the
      // same commit: the next slice is no longer a subset of the previous one.
      const withNewJobs = JSON.stringify({ crawlerKey: 'convit-holding', jobs: [job(1), job(10), job(11)] });
      const fullArchive = JSON.stringify([archived(2), archived(3), archived(4)]);

      it('accepts the shrink when every removed job is archived', async () => {
        expect(await runGuard(fullArchive, withNewJobs)).toEqual([]);
      });

      it('still flags it when one removed job is missing from the archive', async () => {
        const violations = await runGuard(JSON.stringify([archived(2), archived(3)]), withNewJobs);
        expect(violations.map((v) => v.file)).toEqual([ACTIVE]);
      });

      it('still flags it when the next slice repeats an identity', async () => {
        const duplicated = JSON.stringify({ crawlerKey: 'convit-holding', jobs: [job(1), job(10), job(10)] });
        expect((await runGuard(fullArchive, duplicated)).map((v) => v.file)).toEqual([ACTIVE]);
      });
    });
  });
});
