// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildBridgeThinHtml } from '../build-plugins/shared/bridgeThinShell';
import { WriteCollector } from '../build-plugins/batchWrite';
import { minifyHtml } from '../build-plugins/shared/htmlMinify';
import {
  hasCollectorWrittenHtml,
  readCachedOrEmittedHtml,
  releaseDiskBackedHtmlCache,
  releaseFlushedHtmlCacheChunk,
} from '../build-plugins/shared/jobsSeoHtmlCache';
import {
  buildSoftLandingThinHtml,
} from '../build-plugins/shared/softLandingThinShell';
import { getPathHistory, reset as resetWriteRegistry } from '../build-plugins/sharedWriteRegistry';

const ACTIVE_PAGE = `<!DOCTYPE html>
<html lang="it">
<head>
 <meta charset="utf-8">
 <link rel="canonical" href="https://frontaliereticino.ch/cerca-lavoro-ticino/canonical-job/">
 <script type="application/ld+json">{"@type":"JobPosting","hiringOrganization":{"name":"EOC"},"jobLocation":{"address":{"addressLocality":"Bellinzona"}}}</script>
</head>
<body>
 <main class="seo-static-content static-job-page">
  <article class="ft-static-article"><h1>Infermiere — EOC</h1><p>Contenuto attivo della fixture.</p></article>
 </main>
</body>
</html>`;

const STALE_ACTIVE_PAGE = ACTIVE_PAGE.replace('Contenuto attivo della fixture.', 'Contenuto stale della build precedente.');

const SOFT_LANDING_PAGE = `<!DOCTYPE html>
<html lang="it">
<head>
 <meta charset="utf-8">
 <link rel="canonical" href="https://frontaliereticino.ch/cerca-lavoro-ticino/expired-job/">
 <script type="application/ld+json">{"@type":"JobPosting","title":"Infermiere","hiringOrganization":{"name":"EOC"},"jobLocation":{"address":{"addressLocality":"Bellinzona"}}}</script>
</head>
<body>
 <main class="seo-static-content static-job-page">
  <article class="ft-static-article"><h1>Offerta non più disponibile</h1><p>Dettagli dell'annuncio archiviato.</p><section><h2>Posizioni simili</h2></section></article>
 </main>
</body>
</html>`;

const bridgeScript = (targetSlug: string) =>
  `<script>window.__BRIDGE_TARGET_SLUG__=${JSON.stringify(targetSlug)};</script>`;

function fullBridgeHtml(source: string, targetSlug: string): string {
  return source.replace('</head>', ` ${bridgeScript(targetSlug)}\n </head>`);
}

function writeCanonicalPage(source: string): { distDir: string; relativePath: string } {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-seo-memory-streaming-'));
  const relativePath = 'it/cerca-lavoro-ticino/canonical-job';
  const filePath = path.join(distDir, relativePath, 'index.html');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, minifyHtml(source), 'utf8');
  return { distDir, relativePath };
}

let tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
  tempDirs = [];
  resetWriteRegistry();
});

describe('jobsSeoPages disk-backed HTML retention', () => {
  it('preserves active full and thin bridge bytes after rereading the canonical page', () => {
    const fixture = writeCanonicalPage(ACTIVE_PAGE);
    tempDirs.push(fixture.distDir);
    const loaded = readCachedOrEmittedHtml(
      new Map(),
      'it:canonical-job',
      fixture.distDir,
      fixture.relativePath,
    );
    expect(loaded).toBeDefined();

    const beforeFull = minifyHtml(fullBridgeHtml(ACTIVE_PAGE, 'canonical-job'));
    const afterFull = minifyHtml(fullBridgeHtml(loaded!, 'canonical-job'));
    expect(afterFull).toBe(beforeFull);

    const beforeThin = minifyHtml(buildBridgeThinHtml(ACTIVE_PAGE, 'canonical-job', 'it'));
    const afterThin = minifyHtml(buildBridgeThinHtml(loaded!, 'canonical-job', 'it'));
    expect(afterThin).toBe(beforeThin);
  });

  it('preserves expired soft-landing bridge bytes after chunk release', () => {
    const softLanding = buildSoftLandingThinHtml(SOFT_LANDING_PAGE, 'it');
    const fixture = writeCanonicalPage(softLanding);
    tempDirs.push(fixture.distDir);
    const loaded = readCachedOrEmittedHtml(
      new Map(),
      'it:expired-job',
      fixture.distDir,
      fixture.relativePath,
    );
    expect(loaded).toBeDefined();

    const before = minifyHtml(fullBridgeHtml(softLanding, 'expired-job'));
    const after = minifyHtml(fullBridgeHtml(loaded!, 'expired-job'));
    expect(after).toBe(before);
  });

  it('releases only disk-backed cache entries and keeps fallback cardinality observable', () => {
    const cache = new Map([
      ['it:disk-a', '<html>a</html>'],
      ['it:disk-b', '<html>b</html>'],
      ['it:fallback', '<html>fallback</html>'],
    ]);
    const diskBacked = new Set(['it:disk-a', 'it:disk-b']);

    expect(releaseDiskBackedHtmlCache(cache, diskBacked)).toBe(2);
    expect(cache.size).toBe(1);
    expect(cache.has('it:fallback')).toBe(true);
    expect(diskBacked.size).toBe(0);
    expect(releaseDiskBackedHtmlCache(cache, diskBacked)).toBe(0);
  });

  it('keeps a stale dist file as a fallback until this collector writes the path', async () => {
    const fixture = writeCanonicalPage(STALE_ACTIVE_PAGE);
    tempDirs.push(fixture.distDir);
    const indexFile = path.join(fixture.distDir, fixture.relativePath, 'index.html');
    const cacheKey = 'it:canonical-job';
    const cacheHtml = ACTIVE_PAGE;
    const cache = new Map([[cacheKey, cacheHtml]]);
    const collector = new WriteCollector({ pluginName: 'jobsSeoPagesPlugin' });
    const collectorWrittenKeys = () => hasCollectorWrittenHtml(
      fixture.distDir,
      fixture.relativePath,
      (filePath) => getPathHistory().has(filePath),
    ) ? new Set([cacheKey]) : new Set<string>();

    expect(hasCollectorWrittenHtml(
      fixture.distDir,
      fixture.relativePath,
      (filePath) => getPathHistory().has(filePath),
    )).toBe(false);
    expect(releaseDiskBackedHtmlCache(cache, collectorWrittenKeys())).toBe(0);
    const fallbackHtml = readCachedOrEmittedHtml(
      cache,
      cacheKey,
      fixture.distDir,
      fixture.relativePath,
    );
    expect(fallbackHtml).toBe(cacheHtml);
    expect(fallbackHtml).not.toContain('Contenuto stale');

    collector.add(indexFile, minifyHtml(cacheHtml));
    await collector.flush();

    expect(hasCollectorWrittenHtml(
      fixture.distDir,
      fixture.relativePath,
      (filePath) => getPathHistory().has(filePath),
    )).toBe(true);
    collector.forgetWrittenPaths();
    expect(hasCollectorWrittenHtml(
      fixture.distDir,
      fixture.relativePath,
      (filePath) => getPathHistory().has(filePath),
    )).toBe(true);
    expect(releaseDiskBackedHtmlCache(cache, collectorWrittenKeys())).toBe(1);
    const diskHtml = readCachedOrEmittedHtml(
      cache,
      cacheKey,
      fixture.distDir,
      fixture.relativePath,
    );
    expect(diskHtml).toBe(minifyHtml(cacheHtml));
    expect(
      minifyHtml(fullBridgeHtml(diskHtml!, 'canonical-job')),
    ).toBe(minifyHtml(fullBridgeHtml(cacheHtml, 'canonical-job')));
  });

  it('releases an active chunk after flushing it and keeps unwritten paths as fallback', async () => {
    const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-seo-memory-streaming-'));
    tempDirs.push(distDir);
    const collector = new WriteCollector({ pluginName: 'jobsSeoPagesPlugin' });
    const written = ['cerca-lavoro-ticino/job-a', 'cerca-lavoro-ticino/job-b'];
    const cache = new Map<string, string>();
    const pendingPaths = new Map<string, string>();
    for (const relativePath of written) {
      const html = ACTIVE_PAGE.replace('canonical-job', relativePath.split('/')[1]);
      collector.add(path.join(distDir, relativePath, 'index.html'), minifyHtml(html));
      cache.set(`it:/${relativePath}/`, html);
      pendingPaths.set(`it:/${relativePath}/`, relativePath);
    }
    // A path the collector never wrote (collision loser, filtered locale).
    cache.set('it:/cerca-lavoro-ticino/job-collision/', ACTIVE_PAGE);
    pendingPaths.set('it:/cerca-lavoro-ticino/job-collision/', 'cerca-lavoro-ticino/job-collision');
    const isWritten = (relativePath: string) =>
      hasCollectorWrittenHtml(distDir, relativePath, (filePath) => getPathHistory().has(filePath));

    // Claims are recorded when add() is called, but nothing is on disk before
    // the chunk boundary flushes the collector.
    expect(written.some((relativePath) => fs.existsSync(path.join(distDir, relativePath, 'index.html')))).toBe(false);

    const released = await releaseFlushedHtmlCacheChunk(
      cache,
      pendingPaths,
      () => collector.flush(),
      isWritten,
    );

    expect(released).toBe(2);
    expect(pendingPaths.size).toBe(0);
    expect([...cache.keys()]).toEqual(['it:/cerca-lavoro-ticino/job-collision/']);
    for (const relativePath of written) {
      const key = `it:/${relativePath}/`;
      expect(readCachedOrEmittedHtml(cache, key, distDir, relativePath)).toBe(
        minifyHtml(ACTIVE_PAGE.replace('canonical-job', relativePath.split('/')[1])),
      );
    }
    // An empty chunk still flushes: the loop's final boundary drains the
    // bridges queued after the last cached page.
    const tail = path.join(distDir, 'cerca-lavoro-ticino/job-a.html');
    collector.add(tail, '<html>flat</html>');
    expect(await releaseFlushedHtmlCacheChunk(cache, pendingPaths, () => collector.flush(), isWritten)).toBe(0);
    expect(fs.readFileSync(tail, 'utf8')).toBe('<html>flat</html>');
  });

  it('keeps retained active HTML bounded while preserving every emitted byte', async () => {
    const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-seo-memory-streaming-'));
    tempDirs.push(distDir);
    const collector = new WriteCollector({ pluginName: 'jobsSeoPagesPlugin' });
    const cache = new Map<string, string>();
    const pendingPaths = new Map<string, string>();
    const chunkSize = 512;
    const pageCount = chunkSize * 3 + 17;
    let peakCacheEntries = 0;

    const isWritten = (relativePath: string) =>
      hasCollectorWrittenHtml(
        distDir,
        relativePath,
        (filePath) => getPathHistory().has(filePath),
      );

    for (let index = 0; index < pageCount; index += 1) {
      const slug = `stream-job-${index}`;
      const relativePath = `cerca-lavoro-ticino/${slug}`;
      const html = minifyHtml(ACTIVE_PAGE.replaceAll('canonical-job', slug));
      const key = `it:/${relativePath}/`;
      collector.add(path.join(distDir, relativePath, 'index.html'), html);
      cache.set(key, html);
      pendingPaths.set(key, relativePath);
      peakCacheEntries = Math.max(peakCacheEntries, cache.size);

      if (pendingPaths.size >= chunkSize) {
        await releaseFlushedHtmlCacheChunk(
          cache,
          pendingPaths,
          () => collector.flush(),
          isWritten,
        );
        collector.forgetWrittenPaths();
      }
    }
    await releaseFlushedHtmlCacheChunk(
      cache,
      pendingPaths,
      () => collector.flush(),
      isWritten,
    );
    collector.forgetWrittenPaths();

    expect(peakCacheEntries).toBeLessThanOrEqual(chunkSize);
    expect(cache.size).toBe(0);
    expect(pendingPaths.size).toBe(0);
    for (let index = 0; index < pageCount; index += 1) {
      const slug = `stream-job-${index}`;
      const relativePath = `cerca-lavoro-ticino/${slug}`;
      expect(fs.readFileSync(path.join(distDir, relativePath, 'index.html'), 'utf8'))
        .toBe(minifyHtml(ACTIVE_PAGE.replaceAll('canonical-job', slug)));
    }
  });

  it('bounds jobs-SEO pending writes at the phase threshold and preserves bytes', async () => {
    const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-seo-memory-streaming-'));
    tempDirs.push(distDir);
    const threshold = 128;
    const collector = new WriteCollector({
      pluginName: 'jobsSeoPagesPlugin',
      autoFlushThreshold: threshold,
    });
    const pageCount = threshold * 3 + 17;
    let peakPending = 0;

    for (let index = 0; index < pageCount; index += 1) {
      const relativePath = `cerca-lavoro-ticino/phase-bound-${index}/index.html`;
      const html = `<html><body>phase-bound-${index}</body></html>`;
      collector.add(path.join(distDir, relativePath), html);
      peakPending = Math.max(peakPending, collector.count);
      if ((index + 1) % threshold === 0) await collector.awaitDrainSlot(2);
    }
    await collector.flush();

    expect(peakPending).toBeLessThanOrEqual(threshold);
    for (let index = 0; index < pageCount; index += 1) {
      const relativePath = `cerca-lavoro-ticino/phase-bound-${index}/index.html`;
      expect(fs.readFileSync(path.join(distDir, relativePath), 'utf8'))
        .toBe(`<html><body>phase-bound-${index}</body></html>`);
    }
  });

  it('pins the retained-set markers and bounded expired cache cardinalities', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'build-plugins/jobsSeoPagesPlugin.ts'),
      'utf8',
    );
    expect(source).toContain("logJobsSeoMem('after-active-pages'");
    expect(source).toContain("import { iterateJsonArrayFile } from '../scripts/lib/read-large-json.mjs';");
    expect(source).toMatch(/selectNormalizedActiveJobDetailRows\(\s*iterateJsonArrayFile\(jobsPath\)\s*\)/);
    expect(source).not.toContain('readJsonFile(jobsPath)');
    expect(source).toContain('activeHtmlSource: \'disk\'');
    expect(source).toContain('const EXPIRED_HTML_CACHE_CHUNK_SIZE = 512');
    expect(source).toContain('const ACTIVE_HTML_CACHE_CHUNK_SIZE = 512');
    expect(source).toContain('const claimedTitlesByLocale: Record<\'it\' | \'en\' | \'de\' | \'fr\', CompactStringHashSet>');
    expect(source).toContain('const claimedJobPaths = new CompactLocalePathClaims();');
    expect(source).toContain('claimedJobPaths.claim(localePathClaimKey(relPath));');
    expect(source).toContain("const JOBS_SEO_HTML_GC_INTERVAL_MB = process.env.JOBS_SEO_HTML_GC_INTERVAL_MB === '512'");
    expect(source).toContain(': 1024;');
    expect(source).toContain('autoFlushThreshold: HUB_PAGE_WRITE_FLUSH_THRESHOLD,');
    expect(source).toContain('jobsSeoHtmlGcRuns,');
    expect(source).toContain('const flushHubPageWritesIfNeeded = async (): Promise<void> => {');
    expect(source).toContain('  maybeForceJobsSeoHtmlGc();\n };');
    expect(source).toContain(
      'if (activeHtmlPaths.size >= ACTIVE_HTML_CACHE_CHUNK_SIZE) await releaseActiveHtmlCacheChunk();',
    );
    expect(source).toContain('activeHtmlCachePeakEntries,');
    expect(source).toContain('expiredCacheEntries: expiredSoftLandingCache.size');
    expect(source).toContain('expiredHtmlCachePeakEntries');
  });

  it('extends and releases the historical native-route index without a duplicate map', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'build-plugins/jobsSeoPagesPlugin.ts'),
      'utf8',
    );
    expect(source).toContain('appendNativeJobPrefixIndex(\n   nativeJobPrefixByLocaleAndSlug');
    expect(source).not.toContain('const expiredNativeIndex = buildNativeJobPrefixIndex(');
    expect(source).not.toContain('new Set(index.keys())');
    expect(source).toContain('activeRouteOwners.get(slug)');
    const lastOwnershipCheck = source.lastIndexOf(
      'legacyTiPathRecoveredByWorker(locale, slug, relPath)',
    );
    const release = source.indexOf('nativeJobPrefixByLocaleAndSlug.clear()', lastOwnershipCheck);
    expect(lastOwnershipCheck).toBeGreaterThan(-1);
    expect(release).toBeGreaterThan(lastOwnershipCheck);
    expect(source.indexOf('legacyTiPathRecoveredByWorker(', release)).toBe(-1);
  });

  it('emits previous-slug pages only for keepBridge paths and streams their HTML', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'build-plugins/jobsSeoPagesPlugin.ts'),
      'utf8',
    );
    const activeStart = source.indexOf("logJobsSeoMem('after-active-pages'");
    const companyStart = source.indexOf('/* ── Company landing pages', activeStart);
    const activeRelease = source.slice(activeStart, companyStart);
    expect(activeRelease).toContain('titleCollisionByLocale[locale].clear()');
    expect(activeRelease).toContain("logJobsSeoMem('after-active-title-collision-clear'");

    const phaseStart = source.indexOf('/* ── Retained full-content pages for previousSlugs');
    const loopStart = source.indexOf('let bridgeCount = 0;', phaseStart);
    const phaseEnd = source.indexOf("logJobsSeoMem('after-previous-slug-bridges'", loopStart);
    const phaseMarkerEnd = source.indexOf('});', phaseEnd);
    const bridgeLoop = source.slice(loopStart, phaseEnd);
    const phaseMarker = source.slice(phaseEnd, phaseMarkerEnd);
    expect(phaseStart).toBeGreaterThan(-1);
    expect(loopStart).toBeGreaterThan(phaseStart);
    expect(phaseEnd).toBeGreaterThan(loopStart);
    expect(bridgeLoop).not.toContain('bridgeFlatHtml');
    expect(bridgeLoop).toContain('bridgeIndexHtml = cachedHtml;');
    expect(bridgeLoop).toContain('const previousSlugBridge: JobCanonBridgePath = {');
    expect(bridgeLoop).toContain('if (isNativeWinner && isRetainedActiveBridgePath(previousSlugBridge)) {');
    expect(bridgeLoop).toContain('ensureRetainedActiveBridgeMetadata(');
    expect(bridgeLoop).toContain('const PREVIOUS_SLUG_BRIDGE_YIELD_INTERVAL = 32;');
    expect(bridgeLoop.match(/if \(shouldYieldPreviousSlugBridgeWrites\(\)\) await yieldPreviousSlugBridgeWrites\(\);/g)).toHaveLength(2);
    const drainIndex = bridgeLoop.indexOf('await collector.awaitDrainSlot(2);');
    const gcIndex = bridgeLoop.indexOf('maybeForceJobsSeoHtmlGc();', drainIndex);
    expect(drainIndex).toBeGreaterThan(-1);
    expect(gcIndex).toBeGreaterThan(drainIndex);
    expect(phaseMarker).toContain('previousSlugPeriodicYieldCount,');
    expect(phaseMarker).toContain('jobsSeoHtmlGcRuns,');
    expect(phaseMarker).toContain('removableFullContentBridgeCount:');
    expect(phaseMarker).toContain('previousSlugBridgeHeapPeakMb:');

    const outputFlush = source.indexOf('const written = await collector.flush();');
    const outputGateEnd = source.indexOf('const skipped = collector.skippedByHash;', outputFlush);
    const outputGate = source.slice(outputFlush, outputGateEnd);
    expect(outputGate).toContain('assertBridgePathDistCoverage(');
    expect(outputGate).toContain('getJobAliasRedirectDirs()');
    expect(outputGate).toContain('hasNoindexRobotsMeta(html)');
    expect(outputGate).toContain('window.__BRIDGE_TARGET_SLUG__=');
    expect(outputGate).toContain('hasExactCanonicalHref(html, targetPath)');
  });

  it('runs the last-resort GC and a sampled milestone inside the expired sweep', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'build-plugins/jobsSeoPagesPlugin.ts'),
      'utf8',
    );
    const sweepStart = source.indexOf('const logExpiredSweepProgress =');
    const sweepEnd = source.indexOf("logJobsSeoMem('after-expired-cache-population'");
    expect(sweepStart).toBeGreaterThan(-1);
    expect(sweepEnd).toBeGreaterThan(sweepStart);
    const sweep = source.slice(sweepStart, sweepEnd);
    // Chunk boundary: release the HTML chunk, then the 1 GB-gated GC.
    const drain = sweep.indexOf('await collector.awaitDrainSlot(2);');
    const chunkRelease = sweep.indexOf('if (chunkComplete) await releaseExpiredHtmlCacheChunk();');
    const chunkGc = sweep.indexOf('maybeForceJobsSeoHtmlGc();', chunkRelease);
    expect(drain).toBeGreaterThan(-1);
    expect(chunkRelease).toBeGreaterThan(drain);
    expect(chunkGc).toBeGreaterThan(chunkRelease);
    expect(sweep).toContain("logBuildMem('jobsSeoPages: expired-sweep-progress'");
    // The marker must not walk the million-row registry at each of its 50 lines.
    expect(sweep.match(/jobsSeoMemDetails\(details, \{ countTracking: false \}\)/g)).toHaveLength(2);
    expect(source).toContain('const EXPIRED_MEM_MILESTONE_EVERY_CHUNKS = 64;');
    // The final partial chunk gets the same treatment before the marker.
    const finalReleaseStart = sweep.lastIndexOf('await releaseExpiredHtmlCacheChunk();');
    const finalRelease = sweep.slice(finalReleaseStart);
    const finalGc = finalRelease.indexOf('maybeForceJobsSeoHtmlGc();');
    const retainedEntries = finalRelease.indexOf('jobsSeoMemContext.sitemap.expiredEntries');
    expect(finalReleaseStart).toBeGreaterThan(-1);
    expect(finalGc).toBeGreaterThan(-1);
    expect(retainedEntries).toBeGreaterThan(finalGc);
  });

  it('logs five timed sweep phases and pre-drain queue peaks in bounded windows', () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), 'build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');
    const detailsStart = source.indexOf('const expiredSweepTimingDetails =');
    const drainStart = source.indexOf('const drainExpiredSweepSlot =', detailsStart);
    const checkpoint = source.slice(detailsStart, drainStart);
    for (const phase of ['overflow', 'claims', 'render', 'writer', 'gc']) {
      expect(checkpoint).toContain(`${phase}Ms: Math.round(expiredSweepTiming.${phase}Ms)`);
      expect(checkpoint).toContain(`${phase}Count: expiredSweepTiming.${phase}Count`);
    }
    expect(checkpoint).toContain('overflowCacheMissCount:');
    expect(checkpoint).toContain('overflowDiskReadCount:');
    expect(checkpoint).toContain('...expiredSweepTimingDetails(),');
    expect(checkpoint).toContain('expiredSweepTiming = newExpiredSweepTiming();');
    expect(checkpoint).toContain('{ forceGc: false }');
    const beforeDrain = source.slice(drainStart, source.indexOf('await collector.awaitDrainSlot(2);', drainStart));
    expect(beforeDrain).toContain('collector.count');
    expect(beforeDrain).toContain('collector.pendingFlushCount');
    expect(beforeDrain).toContain('expiredHtmlCacheOnDisk.size');
  });

  it('streams the multi-million-path compat accumulator during the expired setup', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'build-plugins/jobsSeoPagesPlugin.ts'),
      'utf8',
    );
    expect(source).toContain("import { iterateCompatPaths } from '../scripts/lib/compat-paths-store.mjs';");
    expect(source).toContain('for (const p of iterateCompatPaths(rootDir))');
    expect(source).not.toContain('readCompatPaths(rootDir).paths');
  });
});
