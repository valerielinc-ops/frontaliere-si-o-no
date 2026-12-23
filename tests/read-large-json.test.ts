import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { iterateJsonArrayFile, parseLargeJsonArray, readJsonFile } from '../scripts/lib/read-large-json.mjs';
import { readJsonArrayFile } from '../scripts/lib/streaming-json-array.mjs';

describe('large JSON reader', () => {
  it('parses nested records when chunks split strings and objects', () => {
    const chunks = [
      '[{"id":1,"title":"caf',
      'é ","nested":{"ok":true}},',
      '{"id":2,"items":[1,{"value":"x"}]}]',
    ];

    expect(parseLargeJsonArray(chunks)).toEqual([
      { id: 1, title: 'café ', nested: { ok: true } },
      { id: 2, items: [1, { value: 'x' }] },
    ]);
  });

  it('switches to item-wise parsing before the inline threshold', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'read-large-json-'));
    const target = path.join(dir, 'jobs.json');
    const rows = [{ id: 1, title: 'café', description: 'a'.repeat(64) }, { id: 2, description: 'b'.repeat(64) }];

    try {
      fs.writeFileSync(target, JSON.stringify(rows), 'utf8');
      expect(readJsonFile(target, { maxInlineBytes: 1 })).toEqual(rows);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('iterates a large top-level array without retaining the array container', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iterate-large-json-'));
    const target = path.join(dir, 'jobs.json');
    const rows = [{ id: 1, title: 'café' }, { id: 2, nested: { ok: true } }];

    try {
      fs.writeFileSync(target, JSON.stringify(rows), 'utf8');
      // The iterator defaults to the item-wise path even for a small file:
      // callers use it specifically when the complete parsed array must not
      // overlap another build phase's retained corpus.
      expect([...iterateJsonArrayFile(target)]).toEqual(rows);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('iterates a jobs wrapper without retaining the wrapper or jobs array', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iterate-large-json-wrapper-'));
    const target = path.join(dir, 'jobs.json');
    const payload = {
      generatedAt: '2026-11-03T00:00:00.000Z',
      jobs: [{ id: 'x', title: 'café' }, { id: 'y', nested: { ok: true } }],
    };

    try {
      fs.writeFileSync(target, JSON.stringify(payload), 'utf8');
      expect([...iterateJsonArrayFile(target)]).toEqual(payload.jobs);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses a record larger than one read chunk without per-character buffering', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'read-large-json-record-'));
    const target = path.join(dir, 'jobs.json');
    const payload = [{ id: 'large', description: 'x'.repeat(2 * 1024 * 1024) }];

    try {
      fs.writeFileSync(target, JSON.stringify(payload), 'utf8');
      expect(readJsonFile(target, { maxInlineBytes: 1 })).toEqual(payload);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('streams the supported jobs wrapper when it crosses the inline threshold', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'read-large-json-wrapper-'));
    const target = path.join(dir, 'jobs.json');
    const payload = {
      generatedAt: '2026-11-03T00:00:00.000Z',
      jobs: [{ id: 'x', title: 'café', description: 'a'.repeat(64) }],
    };

    try {
      fs.writeFileSync(target, JSON.stringify(payload), 'utf8');
      expect(readJsonFile(target, { maxInlineBytes: 1 })).toEqual(payload);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a large root object instead of silently returning partial data', () => {
    expect(() => parseLargeJsonArray(['{"jobs":[]}'])).toThrow(/top-level array/);
  });

  it.each(['[,{}]', '[{},]', '[{},,{}]', '[{}{}]'])('rejects invalid separators: %s', (input) => {
    expect(() => parseLargeJsonArray([input])).toThrow();
  });
});

// The reader finds the value boundaries on raw bytes, so its one dangerous
// failure is silent: a corrupt or truncated file that yields rows, or a row that
// differs from the one in the file. JSON.parse is the oracle for both.
describe('large JSON reader against JSON.parse', () => {
  let dir = '';
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'read-large-json-diff-'));
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  type Outcome = { value: unknown } | { error: string };
  const attempt = (run: () => unknown): Outcome => {
    try {
      return { value: run() };
    } catch (error) {
      return { error: String(error) };
    }
  };
  const same = (a: unknown, b: unknown) => isDeepStrictEqual(a, b) && JSON.stringify(a) === JSON.stringify(b);
  const isContainer = (value: unknown) => typeof value === 'object' && value !== null;

  /** What JSON.parse makes of the bytes, with broken UTF-8 as an error. */
  const oracle = (bytes: Buffer): Outcome => attempt(() => (
    JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  ));

  /** Reads the bytes from a file, at most `step` bytes per read, so every boundary falls inside a value. */
  const readers = (bytes: Buffer, step: number) => {
    const target = path.join(dir, 'case.json');
    fs.writeFileSync(target, bytes);
    const realRead = fs.readSync.bind(fs) as (...args: unknown[]) => number;
    const spy = vi.spyOn(fs, 'readSync').mockImplementation(((
      fd: number, buffer: Buffer, offset: number, length: number, position: number,
    ) => realRead(fd, buffer, offset, Math.min(length, step), position)) as typeof fs.readSync);
    try {
      return {
        whole: attempt(() => readJsonFile(target, { maxInlineBytes: -1 })),
        rows: attempt(() => [...iterateJsonArrayFile(target, { maxInlineBytes: -1 })]),
      };
    } finally {
      spy.mockRestore();
    }
  };

  /** Returns the reason the readers disagree with JSON.parse, or null. */
  const disagreement = (bytes: Buffer, step: number): string | null => {
    const expected = oracle(bytes);
    const { whole, rows } = readers(bytes, step);
    if ('error' in expected) {
      return 'value' in whole || 'value' in rows ? 'accepted what JSON.parse rejects' : null;
    }
    const root = expected.value as { jobs?: unknown } | unknown[] | null;
    const jobs = Array.isArray(root) ? root : root?.jobs;
    if (!Array.isArray(jobs) || !jobs.every(isContainer)) {
      // Shapes the item-wise reader does not support must fail, not come back empty.
      return 'value' in whole || 'value' in rows ? 'accepted an unsupported shape' : null;
    }
    if (!('value' in whole)) return `rejected a valid document: ${whole.error}`;
    if (!('value' in rows)) return `rejected a valid document: ${rows.error}`;
    if (!same(whole.value, root)) return 'readJsonFile returned a different value';
    if (!same(rows.value, jobs)) return 'iterateJsonArrayFile returned different rows';
    return null;
  };

  const steps = [1, 2, 3, 5, 64, Number.MAX_SAFE_INTEGER];
  const expectAgreement = (bytes: Buffer) => {
    for (const step of steps) expect(disagreement(bytes, step), `step ${step}`).toBeNull();
  };

  it.each([
    ['escapes before a closing quote', String.raw`[{"a":"\\","b":"\\\"","c":"\\\\\"]}","d":"\"[{"}]`],
    ['structural characters inside strings', '[{"a]":"[{\\"}],","b":"}"},{"c":["]","}"]}]'],
    ['multi-byte characters', '[{"é":"però 🇨🇭 日本語 \u2028\u2029\ufeff\u0000"}]'.replace('\u0000', '\\u0000')],
    ['escaped lone surrogates', String.raw`[{"a":"\ud83d","b":"\udc00x","c":"\ud83c\udde8"}]`],
    ['number forms', '[{"a":-0,"b":1e999,"c":1E-7,"d":12345678901234567890,"e":0.1}]'],
    ['duplicate keys', '[{"a":1,"b":2,"a":{"c":3}}]'],
    ['__proto__ keys', '[{"__proto__":{"admin":true},"a":1}]'],
    ['integer-like keys', '[{"b":1,"2":1,"1":1}]'],
    ['every whitespace byte', ' \t\r\n[ \t{ "a" : [ ] }\n,\r[ ]\t] \r\n'],
    ['nested arrays', '[[[],[{}]],{"a":[[[1]]]}]'],
    ['no items', '[]'],
    ['a wrapper', '{"generatedAt":"x","n":-1.5e3,"ok":true,"none":null,"jobs":[{"a":1}],"meta":{"jobs":[1]}}'],
    ['a wrapper with __proto__ and repeated metadata', '{"m":1,"__proto__":{"admin":true},"jobs":[],"m":[2],"3":0}'],
    ['a wrapper with an escaped jobs key', String.raw`{"jo\u0062s":[{"a":1}]}`],
  ])('returns the same value: %s', (_name, text) => {
    const bytes = Buffer.from(text, 'utf8');
    expect(oracle(bytes)).toHaveProperty('value');
    expectAgreement(bytes);
  });

  it.each([
    '', ' ', '[', '[{', '[{}', '[{},', '[{}, ', '[{"a', '[{"a\\', '[{"a":1', '[{"a":"\\"}]',
    '[,{}]', '[{},]', '[{},,{}]', '[{}{}]', '[{} {}]', '[{}]]', '[{}}', '[{]', '[{]}', '[[}]', '[{"a":[}]}]',
    '[{}]x', '[{}][]', '[{}],', '[{}]\u0000', '[{}\u0000]', '[{}\u00a0]', '[{}]\u00a0',
    '\ufeff[{}]', '[\ufeff{}]', '[{}]\ufeff', '[{\ufeff}]',
    '[{"a":01}]', '[{"a":+1}]', '[{"a":1.}]', '[{"a":.5}]', '[{"a":1e}]', '[{"a":NaN}]', '[{"a":- 1}]', '[{"a":0x1}]',
    "[{'a':1}]", '[{a:1}]', '[{"a":1,}]', '[{"a" 1}]', '[{"a":1 "b":2}]', '[{"a":tru}]', '[{"a":undefined}]',
    '[{"a":"\n"}]', '[{"a":"\t"}]', '[{"a":"\\x41"}]', '[{"a":"\\u12g4"}]', '[{"a":"\\ud8"}]',
    '[/**/{}]', '[{}]//', '{"jobs":[{}]', '{"jobs":[{}]}}', '{"jobs":[{}],}', '{"jobs":[{}] "a":1}', '{"jobs":[{}]]',
    '{"a":,"jobs":[]}', '{"a":1"x","jobs":[]}', '{"a":1 2,"jobs":[]}', '{"a":tru,"jobs":[]}', '{a:1,"jobs":[]}',
    '{,"jobs":[]}', '{"jobs"[]}', '{"jobs":[]}[]', '{1:1,"jobs":[]}', '{["jobs"]:[]}',
  ])('rejects what JSON.parse rejects: %j', (text) => {
    const bytes = Buffer.from(text, 'utf8');
    expect(oracle(bytes)).toHaveProperty('error');
    expectAgreement(bytes);
  });

  it.each([
    ['a truncated sequence', [0xc3]],
    ['a stray continuation byte', [0xa9]],
    ['an overlong quote', [0xc0, 0xa2]],
    ['an encoded surrogate', [0xed, 0xa0, 0x80]],
    ['a byte UTF-8 never uses', [0xff]],
  ])('rejects broken UTF-8 instead of replacing it: %s', (_name, broken) => {
    const bytes = Buffer.concat([Buffer.from('[{"a":"x'), Buffer.from(broken), Buffer.from('y"}]')]);
    // The replacement character would make it valid JSON.
    expect(JSON.parse(bytes.toString('utf8'))[0].a).toContain('\ufffd');
    expectAgreement(bytes);
  });

  it.each([
    'null', '1', '"jobs"', '{}', '{"a":1}', '{"jobs":{}}', '{"jobs":null}', '[1]', '[{},null]', '["a"]', '{"jobs":[1]}',
  ])('refuses a valid document that is not a list of records: %s', (text) => {
    const bytes = Buffer.from(text, 'utf8');
    expect(oracle(bytes)).toHaveProperty('value');
    expectAgreement(bytes);
  });

  it('refuses a second jobs key instead of choosing one of the two', () => {
    const { whole, rows } = readers(Buffer.from('{"jobs":[{"a":1}],"jobs":[]}'), 64);
    expect(whole).toHaveProperty('error');
    expect(rows).toHaveProperty('error');
  });

  it('rejects every truncation of a document', () => {
    const text = String.raw`{"at":"é","jobs":[{"a":"\\\"🇨🇭","b":[1,-2.5e3,true]},{"c":{}}],"z":[null]}`;
    const bytes = Buffer.from(text, 'utf8');
    expectAgreement(bytes);
    for (let length = 0; length < bytes.length; length += 1) {
      expect(oracle(bytes.subarray(0, length))).toHaveProperty('error');
      expect(disagreement(bytes.subarray(0, length), 1 + (length % 7)), `length ${length}`).toBeNull();
    }
  });

  it('agrees on random documents and on random damage to them', () => {
    let state = 0x2f6e2b1;
    const random = (limit: number) => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % limit;
    };
    const pick = <T>(values: readonly T[]): T => values[random(values.length)];
    const space = () => (random(4) === 0 ? pick([' ', '\n', '\t', '\r\n', '  ']) : '');
    const pieces = [
      'a', 'Zürich', '🇨🇭', '日', '\ufeff', '\u2028', ' ', '[', ']', '{', '}', ',', ':', '//',
      '\\"', '\\\\', '\\n', '\\/', '\\u0041', '\\ud83d', '\\u0000',
    ];
    const string = () => `"${Array.from({ length: random(6) }, () => pick(pieces)).join('')}"`;
    const key = () => pick(['"a"', '"b"', '"__proto__"', '"jobs"', '"1"', string()]);
    const list = (open: string, close: string, count: number, item: () => string) => (
      `${open}${space()}${Array.from({ length: count }, item).join(`${space()},${space()}`)}${space()}${close}`
    );
    const value = (depth: number): string => {
      const kind = random(depth > 3 ? 4 : 6);
      if (kind === 0) return pick(['0', '-0', '1.5', '1e999', '-2E-3', '9007199254740993']);
      if (kind === 1) return pick(['true', 'false', 'null']);
      if (kind < 4) return string();
      return container(depth, kind === 4);
    };
    const container = (depth: number, object: boolean): string => (object
      ? list('{', '}', random(4), () => `${key()}${space()}:${space()}${value(depth + 1)}`)
      : list('[', ']', random(4), () => value(depth + 1)));
    const records = () => list('[', ']', random(5), () => container(1, random(4) !== 0));
    const document = () => {
      if (random(2) === 0) return `${space()}${records()}${space()}`;
      const fields = Array.from({ length: random(3) }, () => `${pick(['"a"', '"b"', '"__proto__"', '"1"'])}:${value(1)}`);
      fields.splice(random(fields.length + 1), 0, `"jobs"${space()}:${space()}${records()}`);
      return `${space()}{${space()}${fields.join(`${space()},${space()}`)}${space()}}${space()}`;
    };
    const damageBytes = Buffer.from('[]{},:"\\ 0-etn\u0000é', 'utf8');
    const damage = (bytes: Buffer): Buffer => {
      const at = random(bytes.length);
      const end = at + 1 + random(4);
      const kind = random(5);
      if (kind === 0) return bytes.subarray(0, at);
      if (kind === 1) return Buffer.concat([bytes.subarray(0, at), bytes.subarray(end)]);
      if (kind === 2) return Buffer.concat([bytes.subarray(0, end), bytes.subarray(at)]);
      const byte = Buffer.from([random(8) === 0 ? random(256) : pick([...damageBytes])]);
      return Buffer.concat([bytes.subarray(0, at), byte, bytes.subarray(kind === 3 ? at : at + 1)]);
    };

    const failures: string[] = [];
    let rejected = 0;
    for (let round = 0; round < 1500; round += 1) {
      const intact = Buffer.from(document(), 'utf8');
      const damaged = damage(intact);
      if ('error' in oracle(damaged)) rejected += 1;
      for (const bytes of [intact, damaged]) {
        const step = pick(steps);
        const reason = disagreement(bytes, step);
        if (reason) failures.push(`${reason} (step ${step}): ${bytes.toString('latin1')}`);
      }
    }
    expect(failures).toEqual([]);
    // The damage must really produce documents JSON.parse refuses.
    expect(rejected).toBeGreaterThan(500);
  });

  it('closes the file when the consumer stops early or the file is malformed', () => {
    const target = path.join(dir, 'case.json');
    const close = vi.spyOn(fs, 'closeSync');
    try {
      fs.writeFileSync(target, '[{"a":1},{"a":2}]');
      close.mockClear();
      for (const row of iterateJsonArrayFile(target)) {
        expect(row).toEqual({ a: 1 });
        break;
      }
      expect(close).toHaveBeenCalledTimes(1);

      fs.writeFileSync(target, '[{"a":1},{"a":');
      close.mockClear();
      expect(() => [...iterateJsonArrayFile(target)]).toThrow(SyntaxError);
      expect(() => readJsonFile(target, { maxInlineBytes: 1 })).toThrow(SyntaxError);
      expect(close).toHaveBeenCalledTimes(2);
    } finally {
      close.mockRestore();
    }
  });

  it('refuses a record above the item limit', () => {
    const target = path.join(dir, 'case.json');
    fs.writeFileSync(target, JSON.stringify([{ a: 1 }, { a: 'x'.repeat(100) }]));
    expect(() => [...iterateJsonArrayFile(target, { maxItemBytes: 64 })]).toThrow(/exceeds the inline parser limit/);
    expect([...iterateJsonArrayFile(target, { maxItemBytes: 256 })]).toHaveLength(2);
  });

  it('gives cleanup-jobs the same scan, for a top-level array only', () => {
    const target = path.join(dir, 'case.json');
    fs.writeFileSync(target, ' [{"a":"é"},{"b":[1]}]\n');
    expect(readJsonArrayFile(target)).toEqual([{ a: 'é' }, { b: [1] }]);
    expect(readJsonArrayFile(target, { collect: false })).toBe(2);
    for (const text of ['', '{"jobs":[]}', '[{"a":1},', '[{"a":1},]', '[{}]x', '\ufeff[]']) {
      fs.writeFileSync(target, text);
      expect(() => readJsonArrayFile(target, { collect: false }), text).toThrow(SyntaxError);
    }
  });

  it('joins text chunks split inside a surrogate pair and refuses a lone surrogate', () => {
    expect(parseLargeJsonArray(['[{"a":"\ud83c', '\udde8"}', '', ']'])).toEqual([{ a: '\ud83c\udde8' }]);
    expect(() => parseLargeJsonArray(['[{"a":"\ud83c', '"}]'])).toThrow(SyntaxError);
  });
});

// data/jobs.json crossed V8's 512 MB string limit on 2026-11-12. Build and prep
// readers that swallow parse errors can silently emit empty data, so every
// reader of the assembled corpus in these paths goes through readJsonFile.
describe('data/jobs.json readers', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const streamingReaders = [
    'build-plugins/jobBoardSeo.ts',
    'build-plugins/localeJobsSplitPlugin.ts',
    'build-plugins/shared/autoSectorHubPublicationData.ts',
    'build-plugins/staticPagesPlugin.ts',
    'build-plugins/weeklyEmployersPlugin.ts',
    'build-plugins/orphanQueryLandingPlugin.ts',
  ];
  const readers = [
    'build-plugins/jobMarketSnapshotPlugin.ts',
    'build-plugins/jobRecencyPagesPlugin.ts',
    'build-plugins/jobSectorPagesPlugin.ts',
    'build-plugins/jobsSeoPagesPlugin.ts',
    'build-plugins/companyHubBridgePlugin.ts',
    'build-plugins/jobOgImagesPlugin.ts',
    'build-plugins/professionJobsAggregate.ts',
    'build-plugins/relatedSearchClustersPlugin.ts',
    'build-plugins/shared/loadDataJson.ts',
    'build-plugins/shared/reportJobPanel.ts',
    'scripts/build-employer-profiles.mjs',
    'scripts/audit-related-search-candidates.mjs',
    'scripts/migrate-all-known-job-slugs-canton-aware.mjs',
    'scripts/migrate-previous-slug-winners-add-canton.mjs',
    'scripts/migrate-slug-registry-add-canton.mjs',
    'scripts/monitor-sector-coverage.mjs',
    'scripts/refresh-weekly-employers-top-pairs.mjs',
    'scripts/snapshot-jobs-weekly.mjs',
    'scripts/sync-employer-contacts-to-firestore.mjs',
    // deploy prep (deploy 43171223798 died here after the build readers were fixed)
    'scripts/migrate-all-known-job-slugs-canton-aware.mjs',
    'scripts/migrate-slug-registry-add-canton.mjs',
    'scripts/migrate-previous-slug-winners-add-canton.mjs',
    'scripts/refresh-weekly-employers-top-pairs.mjs',
    'scripts/cleanup-jobs.mjs',
    'scripts/ci/prepare-job-og-cache-prewarm.ts',
    'scripts/send-job-alerts.mjs',
    'scripts/build-employer-insights.mjs',
    'scripts/backfill-bullet-normalization.mjs',
    'scripts/backfill-newsletter-job-context.mjs',
    'scripts/cleanup-redundant-previous-slugs.mjs',
    'scripts/discover-sector-hub-candidates.ts',
    'scripts/download-missing-company-logos.mjs',
    'scripts/enrich-compat-orphan-slugs.mjs',
    'scripts/flag-wrong-locale-descriptions.mjs',
    'scripts/generate-job-board-stats.mjs',
    'scripts/generate-health-facilities-jobs.mjs',
    'scripts/localize-vf-existing-jobs.mjs',
    'scripts/publish-jobs-fast.mjs',
    'scripts/profile-cluster-emission.mjs',
    'scripts/re-enrich-jobs.mjs',
    'scripts/re-localize-jobs.mjs',
    'scripts/reconcile-job-slugs.mjs',
    'scripts/repair-job-locales.mjs',
    'scripts/refresh-jobposting-address-cache.mjs',
    'scripts/scatter-jobs-to-slices.mjs',
    'scripts/post-to-telegram.mjs',
    'scripts/schedule-fb-jobs-daily.mjs',
    'scripts/schedule-reddit-jobs-daily.mjs',
    'scripts/validate-jobs-rich-results-sample.mjs',
    'scripts/lib/company-logo-audit.mjs',
    'scripts/lib/crawler-run-jobs.mjs',
    'scripts/lib/llms-txt-generator.mjs',
    'scripts/lib/shared-jobs-crawler.mjs',
    'scripts/lib/social-post-utils.mjs',
    'scripts/relocalize-pending-jobs.mjs',
  ];
  const wholeFileRead = /readFileSync\(\s*(jobsPath|abs|JOBS_PATH|DATA_JOBS|DATA_JOBS_PATH|EXPIRED_JOBS_PATH|np\.resolve\(rootDir, 'data\/jobs\.json'\)|path\.join\(rootDir, 'data\/jobs\.json'\))\s*,\s*'utf-?8'\s*\)/;

  // Deploy 43181176266 died in localeJobsSplitPlugin (`dataJobsPath`), a name
  // the per-file list above did not know. Scan every build plugin instead:
  // any JSON.parse of a whole jobs/expired-jobs file is a build-breaker once
  // the corpus crosses 512 MB, or silently empties pages where errors are caught.
  it('no build plugin parses a whole jobs or expired-jobs file', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(abs);
        else if (/\.(ts|mjs|js)$/.test(entry.name)) {
          const src = fs.readFileSync(abs, 'utf8');
          const rx = /JSON\.parse\(\s*(?:fs\.)?readFileSync\(\s*([^,()]*(?:[Jj]obs(?:Path|File|_PATH|JSON)?|[Ee]xpired[A-Za-z]*Path)[^,()]*|[^()]*'data\/(?:expired-)?jobs\.json'\))\s*,/g;
          for (const m of src.matchAll(rx)) offenders.push(`${path.relative(root, abs)}: ${m[1]}`);
        }
      }
    };
    walk(path.join(root, 'build-plugins'));
    expect(offenders).toEqual([]);
  });

  it('keeps memory-sensitive build readers on the item-wise iterator', () => {
    for (const rel of streamingReaders) {
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      expect(src).toContain('import { iterateJsonArrayFile } from ');
      expect(src).toContain('read-large-json.mjs');
      expect(src).toContain('iterateJsonArrayFile(');
      expect(src).not.toContain('readJsonFile(');
    }
  });

  // These aggregates share one fail-closed reader (readJobsArrayStrict, which
  // goes through readJsonFile and rethrows instead of continuing with 0 jobs).
  it.each([
    'build-plugins/careerJobsAggregate.ts',
    'build-plugins/cityJobsAggregate.ts',
    'build-plugins/nursingJobsAggregate.ts',
    'build-plugins/professionJobsAggregate.ts',
  ])('%s reads the corpus through the fail-closed shared reader', (rel) => {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    expect(src).toContain("from './shared/readJobsDatasetStrict'");
    expect(src).toMatch(/readJobsArrayStrict(?:<[^>]*>)?\(/);
    expect(src).not.toMatch(wholeFileRead);
    expect(src).not.toMatch(/failed to read jobs\.json/);
  });

  it('keeps the iterator streaming by default even below the V8 string limit', () => {
    const src = fs.readFileSync(path.join(root, 'scripts/lib/read-large-json.mjs'), 'utf8');
    expect(src).toContain('{ maxInlineBytes = 0, maxItemBytes = DEFAULT_JSON_STRING_LIMIT }');
  });

  it.each(readers)('%s reads the corpus through readJsonFile', (rel) => {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    expect(src).toMatch(/import \{ readJsonFile \} from ['"](\.\.?\/)+(scripts\/)?(lib\/)?read-large-json\.mjs['"];?/);
    expect(src).toMatch(/readJsonFile\(/);
    expect(src).not.toMatch(wholeFileRead);
  });

  it('keeps git-commit-data job JSON reads on the large-file reader', () => {
    const src = fs.readFileSync(path.join(root, 'scripts/lib/git-commit-data.sh'), 'utf8');
    expect(src).toMatch(/(?:import \{ readJsonFile \} from '\.\/scripts\/lib\/read-large-json\.mjs'|await import\(process\.env\.READ_LARGE_JSON_SCRIPT\))/);
    expect(src).toMatch(/const jobs\s*=\s*readJsonFile\(filePath\)/);
    expect(src).toMatch(/jobs\s*=\s*readJsonFile\(dataJobsPath\)/);
    expect(src).toMatch(/const value\s*=\s*readJsonFile\(file\)/);
  });

  it('keeps dedicated DATA_JOBS readers on the large-file reader', () => {
    const scriptsDir = path.join(root, 'scripts');
    const offenders: string[] = [];
    for (const entry of fs.readdirSync(scriptsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !/^update-.*-jobs\.mjs$/.test(entry.name)) continue;
      const rel = path.join('scripts', entry.name);
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      if (!src.includes('DATA_JOBS')) continue;
      if (!/JSON\.parse\(\s*(?:fs\.)?readFileSync\(\s*DATA_JOBS|readJson\(\s*DATA_JOBS/.test(src)) continue;
      expect(src, rel).toMatch(/import \{ readJsonFile \} from '\.\/lib\/read-large-json\.mjs';/);
      if (/JSON\.parse\(\s*(?:fs\.)?readFileSync\(\s*DATA_JOBS/.test(src)) {
        offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
  });
});
