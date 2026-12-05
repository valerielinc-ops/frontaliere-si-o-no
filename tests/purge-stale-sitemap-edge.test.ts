import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import YAML from 'yaml';
import {
  collectSitemapManifest,
  changedSitemapFiles,
  nextPreviousManifest,
  purgeStaleSitemapEdge,
  readManifest,
} from '../scripts/ci/purge-stale-sitemap-edge.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const HOST = 'https://frontaliereticino.ch';
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const urlset = (...locs: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${locs
    .map((loc) => `<url><loc>${HOST}/${loc}</loc></url>`)
    .join('\n')}\n</urlset>\n`;
const index = (...locs: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${locs
    .map((loc) => `<sitemap><loc>${loc.startsWith('http') ? loc : `${HOST}${loc}`}</loc><lastmod>2026-12-05</lastmod></sitemap>`)
    .join('\n')}\n</sitemapindex>\n`;

function makeDist(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitemap-edge-'));
  tempDirs.push(dir);
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return dir;
}

describe('collectSitemapManifest: the list comes from the sitemap index', () => {
  const dist = () => makeDist({
    'sitemap.xml': index(
      '/sitemap-pages.xml',
      '/sitemap-jobs.xml',
      '/sitemap-jobs-legacy-001.xml',
      '/sitemap-jobs-legacy-002.xml',
      '/sitemap-jobs-expired-001.xml',
      '/sitemap-jobs-ticino-de-001.xml',
      '/sitemap-new-jobs.xml',
      '/sitemap-cantons.xml',
      '/sitemap-archivio-index.xml',
      '/sitemap-listed-but-edge-owned.xml',
      'https://example.com/sitemap-foreign.xml',
    ),
    // A sub-index naming two files, one of a family no code has ever heard of.
    'sitemap-archivio-index.xml': index('/sitemap-archivio-scaduti-001.xml', '/sitemap-famiglia-nuova-001.xml'),
    'robots.txt': `User-agent: *\nSitemap: ${HOST}/sitemap.xml\nSitemap: ${HOST}/sitemap-eventi-storici.xml\n`,
    'sitemap-pages.xml': urlset('a'),
    'sitemap-jobs.xml': urlset('b'),
    'sitemap-jobs-legacy-001.xml': urlset('c'),
    'sitemap-jobs-legacy-002.xml': urlset('d'),
    'sitemap-jobs-expired-001.xml': urlset('e'),
    'sitemap-jobs-ticino-de-001.xml': urlset('f'),
    'sitemap-new-jobs.xml': urlset('g'),
    'sitemap-cantons.xml': index(),
    'sitemap-archivio-scaduti-001.xml': urlset('h'),
    'sitemap-famiglia-nuova-001.xml': urlset('i'),
    'sitemap-eventi-storici.xml': urlset('j'),
    // In dist/ but listed by nobody: not part of the contract.
    'sitemap-orphan.xml': urlset('k'),
  });

  it('covers continuations, sub-index children and robots.txt sitemaps, including a never-seen family', () => {
    const manifest = collectSitemapManifest({ distDir: dist() });
    expect(manifest.files.map((f) => f.path)).toEqual([
      '/sitemap-archivio-index.xml',
      '/sitemap-archivio-scaduti-001.xml',
      '/sitemap-eventi-storici.xml',
      '/sitemap-famiglia-nuova-001.xml',
      '/sitemap-jobs-expired-001.xml',
      '/sitemap-jobs-legacy-001.xml',
      '/sitemap-jobs-legacy-002.xml',
      '/sitemap-pages.xml',
      '/sitemap.xml',
    ]);
    expect(manifest.files.find((f) => f.path === '/sitemap-jobs-legacy-001.xml')?.sha256).toBe(sha(urlset('c')));
  });

  it('leaves the files another publisher owns out, with the reason', () => {
    const manifest = collectSitemapManifest({ distDir: dist() });
    expect(manifest.skipped.map((s) => s.path)).toEqual([
      '/sitemap-cantons.xml',
      '/sitemap-jobs-ticino-de-001.xml',
      '/sitemap-jobs.xml',
      '/sitemap-new-jobs.xml',
    ]);
    expect(manifest.skipped.find((s) => s.path === '/sitemap-jobs.xml')?.reason).toMatch(/r2-edge-pushed/);
    expect(manifest.skipped.find((s) => s.path === '/sitemap-cantons.xml')?.reason).toMatch(/corpus/);
  });

  it('reports what the index names but dist does not hold, and ignores foreign hosts', () => {
    const manifest = collectSitemapManifest({ distDir: dist() });
    expect(manifest.missing).toEqual(['/sitemap-listed-but-edge-owned.xml']);
    expect(manifest.external).toEqual(['https://example.com/sitemap-foreign.xml']);
    expect(manifest.files.map((f) => f.path)).not.toContain('/sitemap-orphan.xml');
  });

  it('a file that is not a valid manifest entry is dropped on read', () => {
    const dir = makeDist({ 'm.json': JSON.stringify({ version: 1, files: [{ path: '/ok.xml', sha256: 'a'.repeat(64) }, { path: 'no-slash', sha256: 'a'.repeat(64) }, { path: '/bad.xml', sha256: 'xyz' }] }) });
    expect(readManifest(path.join(dir, 'm.json'))?.files.map((f) => f.path)).toEqual(['/ok.xml']);
    expect(readManifest(path.join(dir, 'missing.json'))).toBeNull();
    fs.writeFileSync(path.join(dir, 'old.json'), JSON.stringify({ version: 0, files: [] }));
    expect(readManifest(path.join(dir, 'old.json'))).toBeNull();
  });
});

type Served = Record<string, string | number>;

/** A fake network: `origin` answers `?v=` reads, `edge` answers the canonical URL. */
function fakeNetwork(origin: () => Served, edge: () => Served) {
  const calls: string[] = [];
  const fetchImpl = async (input: string | URL) => {
    const url = new URL(String(input));
    calls.push(url.search ? `origin ${url.pathname}` : `edge ${url.pathname}`);
    const table = url.search.startsWith('?v=') ? origin() : edge();
    const value = table[url.pathname];
    if (typeof value === 'number') return new Response(null, { status: value });
    if (value === undefined) return new Response('not found', { status: 404 });
    return new Response(value, { status: 200 });
  };
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

const silent = { log: () => undefined };
const entry = (p: string, body: string) => ({ path: p, sha256: sha(body), bytes: body.length });

describe('purgeStaleSitemapEdge: the manifest sha decides, not the runner edge copy', () => {
  const old = (p: string) => entry(p, 'old');
  const run = (opts: Record<string, unknown>) => {
    const purged: string[][] = [];
    const lines: string[] = [];
    const promise = purgeStaleSitemapEdge({
      baseUrl: HOST,
      purgeBatch: (urls: string[]) => { purged.push(urls); return true; },
      log: (line: string) => lines.push(line),
      ...opts,
    } as never);
    return { purged, lines, promise };
  };

  it('purges a file whose sha changed even when the runner edge already serves the new bytes', async () => {
    const manifest = { files: [entry('/sitemap-a.xml', 'new')] };
    const net = fakeNetwork(() => ({ '/sitemap-a.xml': 'new' }), () => ({ '/sitemap-a.xml': 'new' }));
    const r = run({ manifest, previousManifest: { files: [old('/sitemap-a.xml')] }, fetchImpl: net.fetchImpl });
    const summary = await r.promise;
    expect(r.purged).toEqual([[`${HOST}/sitemap-a.xml`]]);
    expect(summary.runnerEdgeStale).toEqual([]);
  });

  it('does not purge a file whose sha is unchanged, even when the runner sees an old edge copy', async () => {
    const manifest = { files: [entry('/sitemap-a.xml', 'same'), entry('/sitemap-b.xml', 'new')] };
    const net = fakeNetwork(
      () => ({ '/sitemap-a.xml': 'same', '/sitemap-b.xml': 'new' }),
      () => ({ '/sitemap-a.xml': 'ancient', '/sitemap-b.xml': 'old' }),
    );
    const r = run({ manifest, previousManifest: { files: [entry('/sitemap-a.xml', 'same'), old('/sitemap-b.xml')] }, fetchImpl: net.fetchImpl });
    const summary = await r.promise;
    expect(r.purged).toEqual([[`${HOST}/sitemap-b.xml`]]);
    expect(summary.unchanged).toEqual(['/sitemap-a.xml']);
    expect(net.calls).not.toContain('origin /sitemap-a.xml');
    expect(net.calls).not.toContain('edge /sitemap-a.xml');
  });

  it('purges a file the previous manifest does not list', async () => {
    const manifest = { files: [entry('/sitemap-new-family.xml', 'new')] };
    const net = fakeNetwork(() => ({ '/sitemap-new-family.xml': 'new' }), () => ({ '/sitemap-new-family.xml': 404 }));
    const r = run({ manifest, previousManifest: { files: [old('/sitemap-a.xml')] }, fetchImpl: net.fetchImpl });
    await r.promise;
    expect(r.purged).toEqual([[`${HOST}/sitemap-new-family.xml`]]);
  });

  it('purges every file when the previous manifest is absent, in blocks of 30, and logs the contract line', async () => {
    const files = Array.from({ length: 91 }, (_, i) => `/sitemap-${String(i + 1).padStart(3, '0')}.xml`);
    const manifest = { files: files.map((p) => entry(p, 'new')) };
    const net = fakeNetwork(() => Object.fromEntries(files.map((p) => [p, 'new'])), () => Object.fromEntries(files.map((p) => [p, 'new'])));
    const r = run({ manifest, previousManifest: null, fetchImpl: net.fetchImpl });
    const summary = await r.promise;
    expect(r.purged.map((b) => b.length)).toEqual([30, 30, 30, 1]);
    expect(r.purged.flat()).toEqual(files.map((p) => `${HOST}${p}`));
    expect(summary.previousAvailable).toBe(false);
    expect(r.lines).toContain('purge-stale-sitemap-edge: changed=91 unchanged=0 purged=91 in 4 block(s)');
  });

  it('logs changed / unchanged / purged / blocks', async () => {
    const manifest = { files: [entry('/sitemap-a.xml', 'new'), entry('/sitemap-b.xml', 'same')] };
    const net = fakeNetwork(() => ({ '/sitemap-a.xml': 'new' }), () => ({}));
    const r = run({ manifest, previousManifest: { files: [old('/sitemap-a.xml'), entry('/sitemap-b.xml', 'same')] }, fetchImpl: net.fetchImpl });
    await r.promise;
    expect(r.lines).toContain('purge-stale-sitemap-edge: changed=1 unchanged=1 purged=1 in 1 block(s)');
  });

  it('does not purge anything while the origin still serves the previous build, then purges once it flips', async () => {
    const manifest = { files: [entry('/sitemap-jobs-legacy-001.xml', 'new')] };
    let now = 0;
    let originNew = false;
    const net = fakeNetwork(
      () => ({ '/sitemap-jobs-legacy-001.xml': originNew ? 'new' : 'old' }),
      () => ({ '/sitemap-jobs-legacy-001.xml': 'old' }),
    );
    const sleeps: number[] = [];
    const go = (flipAfterSleeps: number) => run({
      manifest,
      previousManifest: { files: [old('/sitemap-jobs-legacy-001.xml')] },
      fetchImpl: net.fetchImpl,
      now: () => now,
      sleep: async (ms: number) => { sleeps.push(ms); now += ms; if (sleeps.length >= flipAfterSleeps) originNew = true; },
      originWaitMs: 300_000,
      originPollMs: 30_000,
    });

    const never = go(Number.POSITIVE_INFINITY);
    const neverSummary = await never.promise;
    expect(never.purged).toEqual([]);
    expect(neverSummary.originNotLive).toEqual(['/sitemap-jobs-legacy-001.xml']);
    expect(neverSummary.unresolved).toEqual(['/sitemap-jobs-legacy-001.xml']);
    expect(sleeps.length).toBeGreaterThan(5);

    now = 0;
    sleeps.length = 0;
    originNew = false;
    const eventually = go(2);
    const summary = await eventually.promise;
    expect(eventually.purged).toEqual([[`${HOST}/sitemap-jobs-legacy-001.xml`]]);
    expect(summary.originNotLive).toEqual([]);
  });

  it('counts an edge network error as diagnostic and still purges the confirmed file', async () => {
    const manifest = { files: [entry('/sitemap-a.xml', 'new')] };
    const fetchImpl = (async (input: string | URL) => {
      if (new URL(String(input)).search.startsWith('?v=')) return new Response('new', { status: 200 });
      throw new Error('socket hang up');
    }) as unknown as typeof fetch;
    const r = run({ manifest, previousManifest: null, fetchImpl });
    const summary = await r.promise;
    expect(r.purged).toEqual([[`${HOST}/sitemap-a.xml`]]);
    expect(summary.edgeErrors).toEqual(['/sitemap-a.xml (socket hang up)']);
  });

  it('caps the run and reports what it left as unresolved', async () => {
    const files = Array.from({ length: 70 }, (_, i) => `/sitemap-jobs-legacy-${String(i + 1).padStart(3, '0')}.xml`);
    const manifest = { files: files.map((p) => entry(p, 'new')) };
    const net = fakeNetwork(() => Object.fromEntries(files.map((p) => [p, 'new'])), () => ({}));
    const r = run({ manifest, previousManifest: null, fetchImpl: net.fetchImpl, maxPurgeUrls: 65 });
    const summary = await r.promise;
    expect(r.purged.map((b) => b.length)).toEqual([30, 30, 5]);
    expect(summary.purged).toHaveLength(65);
    expect(summary.notPurged).toHaveLength(5);
    expect(summary.unresolved).toEqual(files.slice(65));
    expect(r.lines.some((line) => line.includes('Sitemap purge capped'))).toBe(true);
  });

  it('counts a failed block and keeps its files unresolved', async () => {
    const manifest = { files: [entry('/sitemap-a.xml', 'new')] };
    const net = fakeNetwork(() => ({ '/sitemap-a.xml': 'new' }), () => ({}));
    const r = run({ manifest, previousManifest: null, fetchImpl: net.fetchImpl, purgeBatch: () => false });
    const summary = await r.promise;
    expect(summary.failedBatches).toBe(1);
    expect(summary.purged).toEqual([]);
    expect(summary.unresolved).toEqual(['/sitemap-a.xml']);
  });
});

describe('baseline invalidated before the purge (A -> B with a failed save -> A)', () => {
  it('purges A again, because the marker, not the stale A record, is the baseline', async () => {
    const A = entry('/sitemap-a.xml', 'bytes-A');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitemap-marker-'));
    tempDirs.push(dir);
    // What the workflow writes and saves before the purge of B; B's final save then fails.
    const markerFile = path.join(dir, 'sitemap-edge-manifest.json');
    fs.writeFileSync(markerFile, '{"version":1,"invalidatedBy":"1-1","files":[]}\n');
    const previousManifest = readManifest(markerFile);
    expect(previousManifest).not.toBeNull();
    // Publish A again; the edge still holds B's bytes.
    const net = fakeNetwork(() => ({ '/sitemap-a.xml': 'bytes-A' }), () => ({ '/sitemap-a.xml': 'bytes-B' }));
    const purged: string[][] = [];
    const summary = await purgeStaleSitemapEdge({
      manifest: { files: [A] } as never,
      previousManifest,
      baseUrl: HOST,
      fetchImpl: net.fetchImpl,
      purgeBatch: (urls) => { purged.push(urls); return true; },
      log: () => undefined,
    });
    expect(purged).toEqual([[`${HOST}/sitemap-a.xml`]]);
    expect(summary.unchanged).toEqual([]);
  });
});

describe('previous-manifest bookkeeping', () => {
  const m = (...e: Array<[string, string]>) => ({ files: e.map(([p, b]) => entry(p, b)) });

  it('changedSitemapFiles compares shas and treats a missing previous manifest as all changed', () => {
    const current = m(['/a.xml', 'x'], ['/b.xml', 'y']);
    expect(changedSitemapFiles(current, m(['/a.xml', 'x'], ['/b.xml', 'old'])).changed.map((e: any) => e.path)).toEqual(['/b.xml']);
    expect(changedSitemapFiles(current, null).changed).toHaveLength(2);
  });

  it('nextPreviousManifest sends an unpurged file back to its previous entry, or drops it', () => {
    const current = m(['/a.xml', 'new'], ['/b.xml', 'new'], ['/c.xml', 'new']);
    const previous = m(['/a.xml', 'old']);
    const next = nextPreviousManifest({ manifest: current as never, previousManifest: previous as never, unresolved: ['/a.xml', '/b.xml'] });
    expect(next.files.map((e: any) => [e.path, e.sha256])).toEqual([['/a.xml', sha('old')], ['/c.xml', sha('new')]]);
  });
});

describe('workflow wiring', () => {
  const read = (file: string) => YAML.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')) as any;
  const stepNames = (steps: any[]) => steps.map((s) => String(s.name ?? ''));

  it('post-deploy-validate-live purges after the propagation gate, fail-open, from the manifest', () => {
    const steps = read('.github/workflows/post-deploy-validate-live.yml').jobs['validate-live'].steps as any[];
    const names = stepNames(steps);
    const step = steps.find((s) => s.name === 'Purge stale sitemap files at the edge (changed continuations only)');
    expect(step).toBeTruthy();
    expect(step.if).toBe("steps.propagation.outcome == 'success'");
    expect(step['continue-on-error']).toBe(true);
    expect(step.run).toContain('scripts/ci/purge-stale-sitemap-edge.mjs --purge');
    expect(step.run).toContain('/tmp/sitemaps-bundle/sitemap-edge-manifest.json');
    expect(step.run).toContain('--previous-manifest=/tmp/sitemap-edge-previous/sitemap-edge-manifest.json');
    expect(step.run).toContain('--record-out=/tmp/sitemap-edge-next/sitemap-edge-manifest.json');
    expect(step.env.CF_ZONE_ID).toBeTruthy();
    const invalidate = steps.find((s) => s.name === 'Invalidate the sitemap edge baseline before the purge');
    const marker = steps.find((s) => s.name === 'Save the invalid-baseline marker');
    expect(invalidate.run).toContain('"files":[]');
    expect(marker.uses).toMatch(/^actions\/cache\/save@/);
    expect(marker.key ?? marker.with.key).toContain('-0-pending');
    expect(names.indexOf(marker.name)).toBeLessThan(names.indexOf(step.name));
    expect(step.env.MARKER_SAVED).toContain('steps.sitemap-edge-marker.outcome');
    expect(step.run).toContain('rm -rf /tmp/sitemap-edge-previous');
    const restore = steps.find((s) => s.name === 'Restore previous sitemap edge manifest');
    const save = steps.find((s) => s.name === 'Save sitemap edge manifest for the next publish');
    expect(restore.uses).toMatch(/^actions\/cache\/restore@/);
    expect(restore['continue-on-error']).toBe(true);
    expect(names.indexOf(restore.name)).toBeLessThan(names.indexOf(step.name));
    expect(save.uses).toMatch(/^actions\/cache\/save@/);
    expect(save.with.key).toMatch(/-1$/);
    expect(save.if).toContain("steps.sitemap-edge-purge.outcome == 'success'");
    expect(names.indexOf(save.name)).toBeGreaterThan(names.indexOf(step.name));
    expect(names.indexOf(step.name)).toBeGreaterThan(names.indexOf('Wait for Pages propagation (our build-id or newer must be live)'));
    expect(names.indexOf(step.name)).toBeGreaterThan(names.indexOf('Load RC secrets (PageSpeed API key)'));
    expect(names.indexOf(step.name)).toBeGreaterThan(names.indexOf('Download sitemaps bundle (for build-id.txt)'));
  });

  it('the IT finalizer writes the manifest into the sitemaps bundle before it is uploaded', () => {
    const steps = read('.github/workflows/deploy-publish.yml').jobs['finalize-it-publish'].steps as any[];
    const names = stepNames(steps);
    const step = steps.find((s) => s.name === 'Write sitemap edge manifest (Pages-served sitemap files listed by the index)');
    expect(step).toBeTruthy();
    expect(step['continue-on-error']).toBe(true);
    expect(step.run).toContain('scripts/ci/purge-stale-sitemap-edge.mjs --write-manifest');
    expect(step.run).toContain('--dist=dist');
    expect(step.run).toContain('/tmp/sitemaps-bundle/sitemap-edge-manifest.json');
    expect(names.indexOf(step.name)).toBeGreaterThan(names.indexOf('Deploy prep (IT → Pages + CDN)'));
    expect(names.indexOf(step.name)).toBeLessThan(names.indexOf('Upload sitemaps bundle artifact'));
  });
});
