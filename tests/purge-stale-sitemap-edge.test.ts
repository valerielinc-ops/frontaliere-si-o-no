import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import YAML from 'yaml';
import {
  collectSitemapManifest,
  purgeBatches,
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

describe('purgeStaleSitemapEdge', () => {
  it('purges only the files whose edge copy differs from the new build', async () => {
    const manifest = {
      files: [entry('/sitemap-jobs-legacy-001.xml', 'new-1'), entry('/sitemap-jobs-legacy-002.xml', 'same-2')],
    };
    const net = fakeNetwork(
      () => ({ '/sitemap-jobs-legacy-001.xml': 'new-1', '/sitemap-jobs-legacy-002.xml': 'same-2' }),
      () => ({ '/sitemap-jobs-legacy-001.xml': 'old-1', '/sitemap-jobs-legacy-002.xml': 'same-2' }),
    );
    const purged: string[][] = [];
    const summary = await purgeStaleSitemapEdge({
      manifest: manifest as never,
      baseUrl: HOST,
      fetchImpl: net.fetchImpl,
      purgeBatch: (urls) => { purged.push(urls); return true; },
      ...silent,
    });
    expect(purged).toEqual([[`${HOST}/sitemap-jobs-legacy-001.xml`]]);
    expect(summary.fresh).toEqual(['/sitemap-jobs-legacy-002.xml']);
  });

  it('does not purge anything while the origin still serves the previous build, then purges once it flips', async () => {
    const manifest = { files: [entry('/sitemap-jobs-legacy-001.xml', 'new')] };
    let now = 0;
    let originNew = false;
    const net = fakeNetwork(
      () => ({ '/sitemap-jobs-legacy-001.xml': originNew ? 'new' : 'old' }),
      () => ({ '/sitemap-jobs-legacy-001.xml': 'old' }),
    );
    const purged: string[][] = [];
    const sleeps: number[] = [];
    const run = (flipAfterSleeps: number) => purgeStaleSitemapEdge({
      manifest: manifest as never,
      baseUrl: HOST,
      fetchImpl: net.fetchImpl,
      purgeBatch: (urls) => { purged.push(urls); return true; },
      now: () => now,
      sleep: async (ms) => { sleeps.push(ms); now += ms; if (sleeps.length >= flipAfterSleeps) originNew = true; },
      originWaitMs: 300_000,
      originPollMs: 30_000,
      ...silent,
    });

    // Pages never catches up inside the window: no purge at all, and the file is named.
    const never = await run(Number.POSITIVE_INFINITY);
    expect(purged).toEqual([]);
    expect(never.originNotLive).toEqual(['/sitemap-jobs-legacy-001.xml']);
    expect(never.purged).toEqual([]);
    // It waited and polled rather than purging straight away.
    expect(sleeps.length).toBeGreaterThan(5);

    // Pages catches up after two polls: now it purges.
    now = 0;
    sleeps.length = 0;
    originNew = false;
    const eventually = await run(2);
    expect(purged).toEqual([[`${HOST}/sitemap-jobs-legacy-001.xml`]]);
    expect(eventually.originNotLive).toEqual([]);
  });

  it('purges a file the edge still answers 404 or 5xx for once the origin serves the build', async () => {
    const manifest = { files: [entry('/sitemap-new-family.xml', 'new'), entry('/sitemap-b.xml', 'new')] };
    const net = fakeNetwork(
      () => ({ '/sitemap-new-family.xml': 'new', '/sitemap-b.xml': 'new' }),
      () => ({ '/sitemap-b.xml': 503 }),
    );
    const purged: string[][] = [];
    const summary = await purgeStaleSitemapEdge({ manifest: manifest as never, baseUrl: HOST, fetchImpl: net.fetchImpl, purgeBatch: (u) => { purged.push(u); return true; }, ...silent });
    expect(purged).toEqual([[`${HOST}/sitemap-new-family.xml`, `${HOST}/sitemap-b.xml`]]);
    expect(summary.edgeErrorStatus).toEqual(['/sitemap-new-family.xml (404)', '/sitemap-b.xml (503)']);
  });

  it('does not purge a file the edge answers 404 for while the origin is not on the build', async () => {
    const manifest = { files: [entry('/sitemap-new-family.xml', 'new')] };
    let now = 0;
    const net = fakeNetwork(() => ({ '/sitemap-new-family.xml': 'old' }), () => ({}));
    const purged: string[][] = [];
    const summary = await purgeStaleSitemapEdge({
      manifest: manifest as never,
      baseUrl: HOST,
      fetchImpl: net.fetchImpl,
      purgeBatch: (u) => { purged.push(u); return true; },
      now: () => now,
      sleep: async (ms) => { now += ms; },
      originWaitMs: 60_000,
      originPollMs: 30_000,
      ...silent,
    });
    expect(purged).toEqual([]);
    expect(summary.originNotLive).toEqual(['/sitemap-new-family.xml']);
    // The edge is never even read for a file the origin has not confirmed.
    expect(net.calls.filter((call) => call.startsWith('edge '))).toEqual([]);
  });

  it('counts and logs an edge network error, and purges the file because the origin is confirmed', async () => {
    const manifest = { files: [entry('/sitemap-a.xml', 'new')] };
    const lines: string[] = [];
    const fetchImpl = (async (input: string | URL) => {
      if (new URL(String(input)).search.startsWith('?v=')) return new Response('new', { status: 200 });
      throw new Error('socket hang up');
    }) as unknown as typeof fetch;
    const purged: string[][] = [];
    const summary = await purgeStaleSitemapEdge({ manifest: manifest as never, baseUrl: HOST, fetchImpl, purgeBatch: (u) => { purged.push(u); return true; }, log: (line: string) => lines.push(line) });
    expect(purged).toEqual([[`${HOST}/sitemap-a.xml`]]);
    expect(summary.edgeErrors).toEqual(['/sitemap-a.xml (socket hang up)']);
    expect(lines.some((line) => line.includes('Sitemap edge unreachable'))).toBe(true);
  });

  it('batches by the Cloudflare cap and caps the run, reporting what it left', async () => {
    const files = Array.from({ length: 70 }, (_, i) => `/sitemap-jobs-legacy-${String(i + 1).padStart(3, '0')}.xml`);
    const manifest = { files: files.map((p) => entry(p, 'new')) };
    const net = fakeNetwork(
      () => Object.fromEntries(files.map((p) => [p, 'new'])),
      () => Object.fromEntries(files.map((p) => [p, 'old'])),
    );
    const batches: string[][] = [];
    const lines: string[] = [];
    const summary = await purgeStaleSitemapEdge({
      manifest: manifest as never,
      baseUrl: HOST,
      fetchImpl: net.fetchImpl,
      purgeBatch: (urls) => { batches.push(urls); return true; },
      maxPurgeUrls: 65,
      log: { log: (line: string) => lines.push(line) },
    });
    expect(batches.map((b) => b.length)).toEqual([30, 30, 5]);
    expect(summary.purged).toHaveLength(65);
    expect(summary.notPurged).toHaveLength(5);
    expect(lines.some((line) => line.includes('Sitemap purge capped'))).toBe(true);
  });

  it('counts a failed batch so the step can surface it', async () => {
    const manifest = { files: [entry('/sitemap-a.xml', 'new')] };
    const net = fakeNetwork(() => ({ '/sitemap-a.xml': 'new' }), () => ({ '/sitemap-a.xml': 'old' }));
    const summary = await purgeStaleSitemapEdge({ manifest: manifest as never, baseUrl: HOST, fetchImpl: net.fetchImpl, purgeBatch: () => false, ...silent });
    expect(summary.failedBatches).toBe(1);
  });

  it('purgeBatches never exceeds the cap and keeps order', () => {
    const urls = Array.from({ length: 61 }, (_, i) => `u${i}`);
    expect(purgeBatches(urls).map((b) => b.length)).toEqual([30, 30, 1]);
    expect(purgeBatches(urls).flat()).toEqual(urls);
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
    expect(step.env.CF_ZONE_ID).toBeTruthy();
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
