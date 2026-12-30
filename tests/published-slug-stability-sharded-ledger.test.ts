// @vitest-environment node
/**
 * The served-URL ledger of published-slug-stability reads the sharded
 * first-seen store (data/url-first-seen/<h>.json). A shard that exists but
 * cannot be read must stop the step: falling back to "never served" would flip
 * every slug of that shard back to a title-derived one in a single deploy
 * (measured 2026-11-13: 3,286 locale slots for the whole ledger).
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createJobBoardDetailPathMatcher,
  parseJobBoardDetailPath,
} from '../scripts/lib/job-board-detail-path-core.mjs';
import { JOB_BOARD_COMPANY_HUB_PATH_RX } from '../scripts/lib/jobBoardCompanyHubPath.mjs';
import { loadServedSlugLedger, normalizeServedPath } from '../scripts/lib/published-slug-stability.mjs';
import {
  urlFirstSeenShardFileName,
  urlFirstSeenShardId,
  writeFirstSeenShards,
} from '../scripts/lib/url-first-seen-store.mjs';

const INDEXED_IT = 'servizio-clienti-transport-specialista-cippa-trasporti-sa-chiasso';
const DETAIL = `/cerca-lavoro-ticino/${INDEXED_IT}`;

const created: string[] = [];
const previousOverride = process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-ledger-shards-'));
  created.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  if (previousOverride === undefined) delete process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
  else process.env.URL_FIRST_SEEN_PATH_OVERRIDE = previousOverride;
});

describe('loadServedSlugLedger over a shard directory', () => {
  it('reads a directory override and returns the job detail routes it holds', () => {
    const dir = path.join(tempDir(), 'url-first-seen');
    writeFirstSeenShards(dir, [[DETAIL, '2026-09-02'], ['/not/a/job/detail', '2026-09-02']]);
    process.env.URL_FIRST_SEEN_PATH_OVERRIDE = dir;
    const ledger = loadServedSlugLedger();
    expect(ledger).not.toBeNull();
    expect(ledger!.get(DETAIL)).toBe('2026-09-02');
    expect(ledger!.has('/not/a/job/detail')).toBe(false);
  });

  it('a page of the previous build that the ledger lacks is served too', () => {
    const data = tempDir();
    const dir = path.join(data, 'url-first-seen');
    writeFirstSeenShards(dir, [['/other', '2026-09-02']]);
    fs.writeFileSync(path.join(data, 'url-first-seen-previous-build.json'), JSON.stringify({ [DETAIL]: '2026-09-03', '/other': '2026-09-03' }));
    process.env.URL_FIRST_SEEN_PATH_OVERRIDE = dir;
    expect(loadServedSlugLedger()!.get(DETAIL)).toBe('2026-09-03');
  });

  it('an unreadable list of the previous build adds nothing', () => {
    const data = tempDir();
    const dir = path.join(data, 'url-first-seen');
    writeFirstSeenShards(dir, [[DETAIL, '2026-09-02']]);
    fs.writeFileSync(path.join(data, 'url-first-seen-previous-build.json'), '{');
    process.env.URL_FIRST_SEEN_PATH_OVERRIDE = dir;
    expect(loadServedSlugLedger()!.get(DETAIL)).toBe('2026-09-02');
  });

  it('the list of the previous build does not hide a broken shard', () => {
    const data = tempDir();
    const dir = path.join(data, 'url-first-seen');
    writeFirstSeenShards(dir, [[DETAIL, '2026-09-02']]);
    fs.writeFileSync(path.join(dir, urlFirstSeenShardFileName(urlFirstSeenShardId(DETAIL))), '{');
    fs.writeFileSync(path.join(data, 'url-first-seen-previous-build.json'), JSON.stringify({ [DETAIL]: '2026-09-03' }));
    process.env.URL_FIRST_SEEN_PATH_OVERRIDE = dir;
    expect(() => loadServedSlugLedger()).toThrow(/unreadable/);
  });

  it('an absent directory is "unknown" (null), as an absent file always was', () => {
    process.env.URL_FIRST_SEEN_PATH_OVERRIDE = path.join(tempDir(), 'missing-dir');
    expect(loadServedSlugLedger()).toBeNull();
  });

  it('returns and caches an empty map when the route core is unavailable', () => {
    const dir = tempDir();
    const ledgerFile = path.join(dir, 'ledger.json');
    const routeCoreBlocker = path.join(dir, 'block-route-core.cjs');
    fs.writeFileSync(ledgerFile, '{}');
    fs.writeFileSync(routeCoreBlocker, `
const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === './job-board-detail-path-core.mjs') {
    const error = new Error('Cannot find module job-board-detail-path-core.mjs');
    error.code = 'ERR_MODULE_NOT_FOUND';
    throw error;
  }
  return originalLoad.call(this, request, parent, isMain);
};
`);
    const moduleUrl = new URL('../scripts/lib/published-slug-stability.mjs', import.meta.url).href;
    const result = spawnSync(process.execPath, [
      '--require', routeCoreBlocker,
      '--input-type=module',
      '--eval',
      `const { loadServedSlugLedger } = await import(${JSON.stringify(moduleUrl)});
const first = loadServedSlugLedger();
const second = loadServedSlugLedger();
if (!(first instanceof Map) || first.size !== 0 || second !== first) process.exit(2);`,
    ], {
      encoding: 'utf8',
      env: { ...process.env, URL_FIRST_SEEN_PATH_OVERRIDE: ledgerFile },
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain('ERR_MODULE_NOT_FOUND');
  });

  it('throws, naming the shard, when ONE shard is unreadable', () => {
    const dir = path.join(tempDir(), 'url-first-seen');
    writeFirstSeenShards(dir, [[DETAIL, '2026-09-02']]);
    const victim = urlFirstSeenShardId(DETAIL);
    fs.writeFileSync(path.join(dir, urlFirstSeenShardFileName(victim)), '{"/half": "2026-0');
    process.env.URL_FIRST_SEEN_PATH_OVERRIDE = dir;
    expect(() => loadServedSlugLedger()).toThrow(
      new RegExp(`present but unreadable.*${victim}\\.json is present but unreadable`),
    );
  });

  it('throws on a half-populated directory instead of reading the missing shard as empty', () => {
    const dir = path.join(tempDir(), 'url-first-seen');
    writeFirstSeenShards(dir, [[DETAIL, '2026-09-02']]);
    fs.unlinkSync(path.join(dir, urlFirstSeenShardFileName('e')));
    process.env.URL_FIRST_SEEN_PATH_OVERRIDE = dir;
    expect(() => loadServedSlugLedger()).toThrow(/shards are missing: e\.json/);
  });

  it('a legacy single-file override keeps working', () => {
    const file = path.join(tempDir(), 'ledger.json');
    fs.writeFileSync(file, JSON.stringify({ [DETAIL]: '2026-09-02' }));
    process.env.URL_FIRST_SEEN_PATH_OVERRIDE = file;
    expect(loadServedSlugLedger()!.get(DETAIL)).toBe('2026-09-02');
  });
});

/**
 * The route filter used to run over the whole ledger at load; it now runs on
 * the path being looked up. This is the eager index as it was, kept as the
 * reference: any path must get the same answer from both.
 */
function eagerIndex(entries: Array<[string, string]>): Map<string, string> {
  const data = (name: string) => JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../data', name), 'utf8'));
  const isDetail = createJobBoardDetailPathMatcher({
    cantonSlugFile: data('canton-url-slugs.json'),
    municipalitiesFile: data('canton-municipalities.json'),
  });
  const index = new Map<string, string>();
  for (const [urlPath, date] of entries) {
    const key = normalizeServedPath(urlPath);
    if (!parseJobBoardDetailPath(key) || JOB_BOARD_COMPANY_HUB_PATH_RX.test(key.toLowerCase()) || !isDetail(key)) continue;
    const prev = index.get(key);
    if (!prev || date < prev) index.set(key, date);
  }
  return index;
}

describe('filtering at lookup answers like filtering the whole ledger', () => {
  const ENTRIES: Array<[string, string]> = [
    // plain details, one per locale, and the same leaf in another section
    ['/cerca-lavoro-ticino/ruolo-inventato-ditta-lugano', '2026-05-01'],
    ['/cerca-lavoro-zurigo/ruolo-inventato-ditta-lugano', '2026-05-02'],
    ['/en/find-jobs-zurich/invented-role-firm-zurich', '2026-05-03'],
    ['/de/jobs-in-zurich/erfundene-stelle-firma-zuerich', '2026-05-04'],
    ['/fr/trouver-emploi-geneve/poste-invente-societe-geneve', '2026-05-05'],
    // collision suffixes stay distinct routes
    ['/cerca-lavoro-ticino/ruolo-inventato-ditta-lugano-2', '2026-05-06'],
    // accents, raw and percent-encoded, are never folded onto the ASCII slug
    ['/cerca-lavoro-ticino/ruolo-societ\u00e0', '2026-05-07'],
    ['/cerca-lavoro-ticino/ruolo-societ%C3%A0', '2026-05-08'],
    ['/cerca-lavoro-ticino/ruolo-societa', '2026-05-09'],
    // case is exact
    ['/cerca-lavoro-ticino/Ruolo-Maiuscolo', '2026-05-10'],
    // one route under several spellings: the earliest date wins, in any order
    ['/cerca-lavoro-ticino/piu-grafie', '2026-05-20'],
    ['/cerca-lavoro-ticino/piu-grafie/', '2026-05-11'],
    ['/cerca-lavoro-ticino/piu-grafie/index.html', '2026-05-30'],
    ['cerca-lavoro-ticino/senza-barra', '2026-05-12'],
    ['/cerca-lavoro-ticino/solo-barra-finale/', '2026-05-13'],
    // city-nested old form, known and unknown city
    ['/cerca-lavoro-ticino/lugano/ruolo-annidato', '2026-05-14'],
    ['/cerca-lavoro-ticino/citta-inesistente/ruolo-annidato', '2026-05-15'],
    // never details: root, section, city hub, company hub, unknown section, article
    ['/', '2026-05-16'],
    ['/cerca-lavoro-ticino', '2026-05-16'],
    ['/cerca-lavoro-ticino/lugano', '2026-05-16'],
    ['/cerca-lavoro-ticino/azienda-ditta-inventata', '2026-05-16'],
    ['/en/find-jobs-zurich/company-invented-firm', '2026-05-16'],
    ['/cerca-lavoro-atlantide/ruolo-inventato', '2026-05-16'],
    ['/articoli/ruolo-inventato-ditta-lugano', '2026-05-16'],
  ];

  it('for every entry, in every spelling, and for paths the ledger does not hold', () => {
    const dir = path.join(tempDir(), 'url-first-seen');
    writeFirstSeenShards(dir, ENTRIES);
    process.env.URL_FIRST_SEEN_PATH_OVERRIDE = dir;
    const ledger = loadServedSlugLedger()!;
    const expected = eagerIndex(ENTRIES);
    const probes = new Set(ENTRIES.flatMap(([raw]) => [
      raw, normalizeServedPath(raw), raw.toLowerCase(), `${raw}/`, `${raw}-3`, raw.normalize('NFD'),
    ]));
    for (const probe of probes) {
      expect(ledger.get(probe), probe).toBe(expected.get(probe));
      expect(ledger.has(probe), probe).toBe(expected.has(probe));
    }
    // the fixture really has both outcomes, and the earliest spelling won
    expect(expected.size).toBe(14);
    expect(ledger.get('/cerca-lavoro-ticino/piu-grafie')).toBe('2026-05-11');
    expect(ledger.get('/cerca-lavoro-ticino/azienda-ditta-inventata')).toBeUndefined();
  });
});

describe('the frozen legacy file next to the shard directory', () => {
  /** The module with its default store (no override) rooted in a temp dir. */
  async function withDefaultStore(root: string) {
    delete process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
    vi.resetModules();
    vi.doMock('../scripts/lib/url-first-seen-store.mjs', async (importActual) => {
      const actual = await importActual<typeof import('../scripts/lib/url-first-seen-store.mjs')>();
      return { ...actual, urlFirstSeenStorePaths: () => actual.urlFirstSeenStorePaths(root) };
    });
    try {
      return await import('../scripts/lib/published-slug-stability.mjs');
    } finally {
      vi.doUnmock('../scripts/lib/url-first-seen-store.mjs');
      vi.resetModules();
    }
  }
  function storeRoot() {
    const root = tempDir();
    fs.mkdirSync(path.join(root, 'data'));
    return { root, dir: path.join(root, 'data/url-first-seen'), legacy: path.join(root, 'data/url-first-seen.json') };
  }

  it('is not parsed when the directory is there', async () => {
    const { root, dir, legacy } = storeRoot();
    writeFirstSeenShards(dir, [[DETAIL, '2026-09-02']]);
    fs.writeFileSync(legacy, '{"/half": "2026-0'); // parsing it would throw
    const { loadServedSlugLedger: load } = await withDefaultStore(root);
    expect(load()!.get(DETAIL)).toBe('2026-09-02');
  });

  it('is still the ledger when there is no directory', async () => {
    const { root, legacy } = storeRoot();
    fs.writeFileSync(legacy, JSON.stringify({ [DETAIL]: '2026-09-02' }));
    const { loadServedSlugLedger: load } = await withDefaultStore(root);
    expect(load()!.get(DETAIL)).toBe('2026-09-02');
  });

  it('does not stand in for a missing shard', async () => {
    const { root, dir, legacy } = storeRoot();
    writeFirstSeenShards(dir, [[DETAIL, '2026-09-02']]);
    fs.unlinkSync(path.join(dir, urlFirstSeenShardFileName(urlFirstSeenShardId(DETAIL))));
    fs.writeFileSync(legacy, JSON.stringify({ [DETAIL]: '2026-09-02' }));
    const { loadServedSlugLedger: load } = await withDefaultStore(root);
    expect(() => load()).toThrow(/shards are missing/);
  });
});
