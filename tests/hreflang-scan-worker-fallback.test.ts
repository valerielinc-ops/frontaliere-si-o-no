/**
 * The pre-barrier hreflang pass reads dist in worker threads. A worker can die
 * for reasons that have nothing to do with the pages (heap limit, no file
 * descriptors left, exit): the pass must then scan again on one thread and
 * write what a single-threaded run writes, with no page counted twice.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Failure = 'none' | 'exit' | 'heap' | 'throw' | 'start';
const failure = vi.hoisted(() => ({ kind: 'none' as string, afterMessages: 0, messages: 0 }));

vi.mock('node:worker_threads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:worker_threads')>();
  const BROKEN: Record<string, string> = {
    // Allocates until the resourceLimits the pass itself sets stop it.
    heap: "require('node:worker_threads').parentPort.on('message', () => { const kept = []; for (;;) kept.push(new Array(10000).fill(0).map((_, i) => ({ i }))); });",
    throw: "require('node:worker_threads').parentPort.on('message', () => { throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' }); });",
  };
  class FailingWorker extends actual.Worker {
    constructor(file: string | URL, options: import('node:worker_threads').WorkerOptions) {
      if (failure.kind === 'start') throw new Error('worker cannot start');
      const code = BROKEN[failure.kind];
      super(code ?? file, code ? { ...options, eval: true } : options);
    }

    postMessage(value: unknown) {
      failure.messages++;
      if (failure.kind === 'exit' && failure.messages > failure.afterMessages) void this.terminate();
      else super.postMessage(value);
    }
  }
  return { ...actual, default: { ...actual, Worker: FailingWorker }, Worker: FailingWorker };
});

const { runHreflangIndexManifest } = await import('../scripts/ci/hreflang-index-manifest.mjs');

const BASE = 'https://frontaliereticino.ch';
let tmp: string;
let dist: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hreflang-scan-fallback-'));
  dist = path.join(tmp, 'dist');
  for (const section of ['a', 'b', 'c']) {
    for (let i = 0; i < 150; i++) {
      const url = `/${section}/${i}/`;
      const alternates = ['it', 'en', 'de', 'fr', 'x-default']
        .map((l) => `<link rel="alternate" hreflang="${l}" href="${BASE}${l === 'it' || l === 'x-default' ? '' : `/${l}`}${url}">`).join('');
      fs.mkdirSync(path.join(dist, section, String(i)), { recursive: true });
      fs.writeFileSync(path.join(dist, section, String(i), 'index.html'),
        `<html><head><meta name="robots" content="${i % 3 ? 'index' : 'noindex'},follow"><link rel="canonical" href="${BASE}${url}">${alternates}</head></html>`);
    }
  }
});
afterEach(() => {
  failure.kind = 'none';
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function prepass(name: string, scanWorkers: number, kind: Failure = 'none', afterMessages = 0) {
  Object.assign(failure, { kind, afterMessages, messages: 0 });
  const manifestDir = path.join(tmp, name);
  const cache = path.join(manifestDir, 'it.pages.jsonl');
  const warnings: string[] = [];
  const summary = await runHreflangIndexManifest({
    distDir: dist, manifestDir, ownedLocales: ['it'], runId: 'run', dryRun: true, manifestOnly: true, prepassCachePath: cache, scanWorkers,
    log: (line: string) => { if (line.startsWith('::warning title=hreflang scan')) warnings.push(line); },
  });
  const [header, ...records] = fs.readFileSync(cache, 'utf-8').trim().split('\n');
  const { manifestSha256: _hashesGeneratedAt, ...counts } = JSON.parse(header);
  return {
    summary,
    warnings,
    files: fs.readdirSync(manifestDir).sort(),
    manifest: fs.readFileSync(path.join(manifestDir, 'it.json'), 'utf-8').replace(/"generatedAt":\s*"[^"]*"/, ''),
    counts,
    records: records.sort(),
  };
}

describe('hreflang pre-pass when a scan worker fails', () => {
  it('uses the workers when none fails', async () => {
    const scanned = await prepass('ok', 2);
    expect(scanned.warnings).toEqual([]);
    expect(scanned.summary.scanDetail.fallback).toBeNull();
    expect(scanned.summary.phaseMs).not.toHaveProperty('walk');
    expect(scanned.summary.pagesScanned).toBe(450);
  });

  it('keeps the workers on their own heap limit under the NODE_OPTIONS of deploy.yml', () => {
    const child = spawnSync(process.execPath, [
      path.resolve('scripts/ci/hreflang-index-manifest.mjs'), dist, '--manifest-dir', path.join(tmp, 'cli'), '--dry-run', '--manifest-only', '--scan-workers', '2',
    ], { encoding: 'utf-8', env: { ...process.env, BUILD_LOCALE: 'it', NODE_OPTIONS: '--max-old-space-size=6144' } });
    expect(child.status, child.stderr).toBe(0);
    const line = child.stdout.split('\n').find((l) => l.startsWith('[hreflang-index-manifest] {'))!;
    const { scanDetail } = JSON.parse(line.slice(line.indexOf('{')));
    expect(scanDetail.fallback).toBeNull();
    // 256 MB of old space plus the young generation; 6 GB without the reset.
    expect(scanDetail.workerHeapLimitMB).toBeGreaterThan(200);
    expect(scanDetail.workerHeapLimitMB).toBeLessThan(400);
  });

  it.each<[Failure, number, RegExp]>([
    ['exit', 4, /exited with code \d+ during a batch/],
    ['exit', 0, /exited with code \d+ during a batch/],
    ['heap', 0, /memory limit/i],
    ['throw', 0, /EMFILE: too many open files/],
    ['start', 0, /worker cannot start/],
  ])('scans again on one thread after "%s" (messages answered before: %i)', async (kind, afterMessages, reason) => {
    const single = await prepass('single', 0);
    const fallback = await prepass('fallback', 2, kind, afterMessages);

    expect(fallback.warnings).toHaveLength(1);
    expect(fallback.warnings[0]).toMatch(reason);
    expect(fallback.summary.scanDetail.fallback).toMatch(reason);
    expect(fallback.summary.phaseMs).toHaveProperty('walk');
    if (afterMessages > 0) expect(failure.messages).toBeGreaterThan(afterMessages);

    expect(fallback.summary.pagesScanned).toBe(450);
    expect(fallback.summary.pagesByReason).toEqual(single.summary.pagesByReason);
    expect(fallback.manifest).toBe(single.manifest);
    expect(fallback.counts).toEqual(single.counts);
    expect(fallback.records).toEqual(single.records);
    expect(fallback.files).toEqual(['it.json', 'it.pages.jsonl']);
  }, 60_000);
});
