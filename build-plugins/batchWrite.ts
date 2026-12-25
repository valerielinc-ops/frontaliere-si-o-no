/**
 * Batch file writer for build plugins.
 * Collects file writes in memory and flushes them in parallel batches,
 * dramatically faster than sequential writeFileSync for 1000+ files.
 *
 * Supports optional content-hash manifest: when enabled, files whose
 * content hasn't changed since the last build are skipped entirely.
 *
 * Streaming behavior (added 2026-04 to fix OOM at 11.6 GB / 12 GB heap):
 * - add() returns synchronously; crossing the threshold queues a background
 *   flush, which starts after the next path-shape check (or explicit drain).
 * - With ~30 KB content average, peak in-memory pending writes are
 *   bounded at ~150 MB regardless of total page volume (was 6.6 GB
 *   for 220k pages × 30 KB before this change).
 * - flush() awaits all outstanding background flushes plus drains
 *   any remaining writes.
 * - Errors raised during a background flush are stored on the
 *   collector and re-thrown by the next flush() call (never silently
 *   swallowed).
 */
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { getManifest } from './contentHash';
import {
 assertNoFileDirectoryPathCollisions,
 claim,
 claimRetainedJobBridgeOutput,
 hasJobAliasRedirectReservations,
 isJobAliasRedirectPath,
 type ClaimOutcome,
} from './sharedWriteRegistry';
import { ServiceThread } from './shared/serviceThread';
import { shouldEmitPath, EMIT_ALL_LOCALES } from './shared/localeEmitFilter';
import {
 preservePostWalkDerivedOutput,
 type PostWalkDerivedKind,
} from './shared/postWalkDerivedDigest';

export interface PendingWrite {
 filePath: string;
 content: string;
}

/** Ensures parent directories exist (sync, cached) */
const ensuredDirs = new Set<string>();
// Many SEO emitters write millions of one-page directories during a single
// build. Retaining every dirname here duplicated the path registry and grew
// with the corpus even though most page directories are never revisited.
// Keep a small LRU for the repeated section/shared directories instead.
const MAX_ENSURED_DIR_CACHE_ENTRIES = 16_384;
function ensureDir(dir: string) {
 if (ensuredDirs.has(dir)) {
  ensuredDirs.delete(dir);
  ensuredDirs.add(dir);
  return;
 }
 fs.mkdirSync(dir, { recursive: true });
 if (ensuredDirs.size >= MAX_ENSURED_DIR_CACHE_ENTRIES) {
  const oldest = ensuredDirs.values().next().value;
  if (oldest !== undefined) ensuredDirs.delete(oldest);
 }
 ensuredDirs.add(dir);
}

type WriteScheduler = (write: PendingWrite) => Promise<void>;

/**
 * Keep batch preparation inside the Promise returned by the ordered flush.
 * Directory creation and path-shape checks are synchronous, but a background
 * flush must report those failures through its existing `_firstError` path
 * instead of throwing before `startBackgroundFlush()` can register the
 * promise and release later path chains.
 */
async function prepareWriteBatchAsync(batch: PendingWrite[]): Promise<void> {
 await Promise.resolve();
 prepareWriteBatch(batch);
}

function prepareWriteBatch(writes: PendingWrite[]): void {
 // Check the whole batch before creating directories. This catches a file
 // emitted together with a nested `file/index.html` in milliseconds, instead
 // of letting mkdir/write fail after a long build or in an unrelated probe.
 assertNoFileDirectoryPathCollisions(writes.map((write) => write.filePath));

 // Pre-create all unique directories first (sync, very fast)
 const dirs = new Set<string>();
 for (const w of writes) dirs.add(path.dirname(w.filePath));
 for (const d of dirs) ensureDir(d);
}

async function removeReservedAliasOutputs(writes: readonly PendingWrite[]): Promise<number> {
 if (!hasJobAliasRedirectReservations()) return 0;
 const reservedWrites = writes.filter((write) => isJobAliasRedirectPath(write.filePath));
 await Promise.all(reservedWrites.map(async ({ filePath }) => {
  try {
   await fs.promises.unlink(filePath);
  } catch (error) {
   if ((error as NodeJS.ErrnoException | null | undefined)?.code !== 'ENOENT') throw error;
  }
 }));
 return reservedWrites.length;
}

/**
 * Flush an array of pending writes in parallel batches.
 * @param writes - Array of { filePath, content } objects
 * @param concurrency - Number of files written in parallel per batch.
 * @param scheduleWrite - Per-file scheduler used by the collector ordering path.
 *
 * Default 500: tuned for ubuntu-latest CI runners (SSD-backed, ulimit -n
 * default 65535). Local benchmark on ~175K files saw ~30 % flush-time
 * reduction going 200→500 without measurable contention. Stay below
 * ~1024 to remain compatible with conservative ulimits (e.g. macOS
 * launchd default 256/1024).
 */
async function flushWritesWithScheduler(
 writes: PendingWrite[],
 concurrency: number,
 scheduleWrite: WriteScheduler,
): Promise<number> {
 const allowedWrites = hasJobAliasRedirectReservations()
  ? writes.filter((write) => !isJobAliasRedirectPath(write.filePath))
  : writes;
 if (allowedWrites.length === 0) return 0;
 prepareWriteBatch(allowedWrites);

 // Write files in parallel batches
 let written = 0;
 for (let i = 0; i < allowedWrites.length; i += concurrency) {
 const batch = allowedWrites.slice(i, i + concurrency);
 await Promise.all(batch.map(scheduleWrite));
 const removed = await removeReservedAliasOutputs(batch);
 written += hasJobAliasRedirectReservations() ? batch.length - removed : batch.length;
 }
 return written;
}

export function flushWrites(writes: PendingWrite[], concurrency = 500): Promise<number> {
 return flushWritesWithScheduler(
  writes,
  concurrency,
  (write) => fs.promises.writeFile(write.filePath, write.content, 'utf-8'),
 );
}

/**
 * Default threshold above which add() queues a background flush.
 *
 * History:
 *   - 5000 (initial): ~150 MB peak at 30 KB avg, fine for historical mix.
 *   - 500 (2026-05-07 attempt): tried to bound peak heap before scaling
 *     to 50k cluster pages. Made jobsSeoPagesPlugin's 60k soft-landing
 *     emit 10× SLOWER (~21 min vs ~2 min) and OOM'd the runner — the
 *     finer batches multiplied flushWrites() Promise.all overhead and
 *     packed _pendingFlushes with hundreds of in-flight closure-held
 *     batches faster than libuv could drain them.
 *   - 5000 (revert): back to the proven default. Real fix for memory
 *     pressure during 50k-page emits is per-plugin streaming or
 *     applyBackpressure(), not a smaller buffer.
 */
const DEFAULT_AUTO_FLUSH_THRESHOLD = 5000;

/**
 * Module-level cumulative counter of intra-plugin Map.set overwrites across
 * EVERY WriteCollector instance for the current build. Reset by
 * {@link _resetGlobalIntraPluginOverwriteCounter} (called from
 * writeRegistryResetPlugin's buildStart hook).
 *
 * Why module-level: each plugin's closeBundle creates its own WriteCollector,
 * so per-instance counters don't sum across plugins. The collision report
 * needs the total to surface "X attempts → Y unique writes hit disk (Z
 * deduped via Map)" — without this counter the report only shows attempts.
 */
let globalIntraPluginOverwrites = 0;

/** Read by writeRegistryReportPlugin's closeBundle to enrich the summary. */
export function getGlobalIntraPluginOverwrites(): number {
  return globalIntraPluginOverwrites;
}

/** Read-only diagnostic count for the process-wide directory cache. */
export function getEnsuredDirsSize(): number {
  return ensuredDirs.size;
}

/** Called by writeRegistryResetPlugin's buildStart to clear stale state. */
export function _resetGlobalIntraPluginOverwriteCounter(): void {
  globalIntraPluginOverwrites = 0;
}

export interface WriteCollectorOptions {
 /** When true, add() skips files that already exist on disk. */
 skipExisting?: boolean;
 /** Used by the content-hash manifest to compute relative paths. */
 distDir?: string;
 /** Per-batch parallelism for {@link flushWrites}. Default 500. */
 concurrency?: number;
 /**
  * Pending-write count above which add() spawns a background flush.
  * Default 5000 → ~150 MB peak at 30 KB avg.
  * Set to Infinity to opt out of streaming (legacy buffer-everything mode).
  */
 autoFlushThreshold?: number;
 /**
  * Plugin name used for cross-plugin write collision detection via the
  * shared write registry. Defaults to `'unknown'` for backward compatibility,
  * but every caller SHOULD pass its own plugin name so collision messages
  * can name both writers. See `sharedWriteRegistry.ts` for the invariant.
 */
 pluginName?: string;
 /** Current derived-output scope, when this collector emits one. */
 postWalkDerivedKind?: PostWalkDerivedKind | null;
 /**
  * Create directories and write files on a thread of this collector instead of
  * the caller's: for collectors with hundreds of thousands of files. The page
  * leaves the caller's heap as soon as its batch is sent. `close()` ends it.
  */
 writerThread?: boolean;
}

/**
 * Collector class for building up writes and flushing at once.
 * Plugins can push writes as they generate HTML, then flush at the end.
 *
 * When a ContentHashManifest is active (initialized via initManifest()),
 * files whose content hash matches the previous build are automatically skipped.
 *
 * Streaming behavior:
 * - add() returns synchronously; auto-flush queues when pending crosses 5000
 *   and starts after the next path-shape check or explicit drain
 * - peak in-memory pending writes ≤ 5000 entries × ~30 KB = ~150 MB
 * - flush() awaits all outstanding background flushes
 * - errors during background flush are stored and re-thrown by flush()
 */
export class WriteCollector {
 // Map<filePath → PendingWrite>. Last add() per filePath wins, eliminating
 // intra-plugin write races deterministically (Phase 4 case 4): when two
 // emit categories within the same plugin target the same path (e.g.
 // jobsSeoPagesPlugin's legacy-redirect emits a stub at line 2293, then a
 // richer cross-locale-active-bridge emits at the same path at line 7420),
 // the array-based collector flushed both via Promise.all and the OS
 // resolved the race non-deterministically. With Map dedup, only ONE
 // write reaches the disk per path: the LAST `add()` call. The plugin's
 // emit code order then determines the winner — and in jobsSeoPagesPlugin
 // the order is intentional (canonical first, then bridges by content
 // richness, with stub-style emits late) so the rich bridge wins.
 //
 // For cross-plugin races (different plugins, different collectors,
 // same path), the existing sharedWriteRegistry + declareSharedPath
 // covers the case. Map dedup here is purely intra-plugin.
 private writes: Map<string, PendingWrite> = new Map();
 private skipExisting: boolean;
 private _skippedByHash = 0;
 private _skippedByCollision = 0;
 private _skippedByLocale = 0;
 private _overwrittenInPlugin = 0;
 private _distDir: string;
 private _pluginName: string;
 private _postWalkDerivedKind: PostWalkDerivedKind | null | undefined;
 // Set so completed flushes can self-remove via the `.finally` callback —
 // keeps the bookkeeping bounded by ACTUAL in-flight count instead of
 // accumulating closures of resolved promises.
 private _pendingFlushes: Set<Promise<number>> = new Set();
 // Keep the newest auto-flush batch in a short transaction window. This lets
 // consecutive synchronous add() calls validate their path shape together
 // before the first batch reaches the filesystem.
 private _deferredFlush: PendingWrite[] | null = null;
 private _autoFlushScheduled = false;
 private _firstError: Error | null = null;
 // Ordina solo le riscritture dello stesso path: batch diversi e path
 // indipendenti restano concorrenti, mentre due add() dello stesso path
 // rispettano l'ordine di emissione. `WRITE_COLLECTOR_CHAIN=0` (solo banco,
 // A/B del costo) ripristina il percorso senza ordinamento.
 private _pathFlushChains: Map<string, Promise<void>> = new Map();
 private readonly _orderOverlappingPaths = process.env.WRITE_COLLECTOR_CHAIN !== '0';
 private _writtenPaths = new Set<string>();
 private readonly _concurrency: number;
 private readonly _autoFlushThreshold: number;
 private readonly _writerThread: ServiceThread<PendingWrite[], number> | null;

 constructor(opts?: WriteCollectorOptions) {
 this.skipExisting = opts?.skipExisting ?? false;
 this._distDir = opts?.distDir ?? '';
 this._concurrency = opts?.concurrency ?? 500;
 this._autoFlushThreshold = opts?.autoFlushThreshold ?? DEFAULT_AUTO_FLUSH_THRESHOLD;
 this._pluginName = opts?.pluginName ?? 'unknown';
 this._postWalkDerivedKind = opts?.postWalkDerivedKind;
 this._writerThread = opts?.writerThread
  ? new ServiceThread('fileWriterWorker', new Worker(new URL('./fileWriterWorker.mjs', import.meta.url)))
  : null;
 }

 /**
  * Hand a batch to the writer thread. The thread writes in the order of the
  * requests, and a batch is sent before the next one can be: two add() of the
  * same path reach the disk in the order they were made, without a chain.
  */
 private async writeOnThread(thread: ServiceThread<PendingWrite[], number>, batch: PendingWrite[]): Promise<number> {
  const allowed = hasJobAliasRedirectReservations()
   ? batch.filter((write) => !isJobAliasRedirectPath(write.filePath))
   : batch;
  if (allowed.length === 0) return 0;
  assertNoFileDirectoryPathCollisions(allowed.map((write) => write.filePath));
  const sent = thread.request(allowed);
  // The message is a copy. The batch stays for its paths, not for its pages.
  for (const write of allowed) write.content = '';
  const written = await sent;
  // A path reserved while its batch was on the way must not stay on disk.
  return written - await removeReservedAliasOutputs(allowed);
 }

 private writeBatch(batch: PendingWrite[], concurrency: number): Promise<number> {
  if (this._writerThread) return this.writeOnThread(this._writerThread, batch);
  return this._orderOverlappingPaths
   ? this.flushOrderedWrites(batch, concurrency)
   : flushWrites(batch, concurrency);
 }

 /** Write what is queued and end the writer thread. Nothing can be added after. */
 async close(): Promise<number> {
  try {
   return await this.flush();
  } finally {
   await this._writerThread?.close();
  }
 }

 private async flushOrderedWrites(batch: PendingWrite[], concurrency: number): Promise<number> {
  const allowedBatch = hasJobAliasRedirectReservations()
   ? batch.filter((write) => !isJobAliasRedirectPath(write.filePath))
   : batch;
  if (allowedBatch.length === 0) return 0;
  await prepareWriteBatchAsync(allowedBatch);
  const readyBatch = hasJobAliasRedirectReservations()
   ? allowedBatch.filter((write) => !isJobAliasRedirectPath(write.filePath))
   : allowedBatch;
  if (readyBatch.length === 0) return 0;
  const scheduled = readyBatch.map((write) => {
   const previous = this._pathFlushChains.get(write.filePath) ?? Promise.resolve();
   let start!: () => void;
   let cancel!: (reason: unknown) => void;
   let started = false;
   let didWrite = false;
   let resolveCurrent!: () => void;
   let rejectCurrent!: (reason: unknown) => void;
   const current = new Promise<void>((resolve, reject) => {
    resolveCurrent = resolve;
    rejectCurrent = reject;
   });
   start = () => {
    if (started) return;
    started = true;
    previous
      .then(async () => {
       if (hasJobAliasRedirectReservations() && isJobAliasRedirectPath(write.filePath)) return;
       await fs.promises.writeFile(write.filePath, write.content, 'utf-8');
       didWrite = true;
      })
      .then(resolveCurrent, rejectCurrent);
   };
   cancel = (reason) => {
    if (started) return;
    started = true;
    rejectCurrent(reason);
   };
   this._pathFlushChains.set(write.filePath, current);
   void current.then(
   () => {
    if (this._pathFlushChains.get(write.filePath) === current) {
     this._pathFlushChains.delete(write.filePath);
    }
   },
   () => {
    if (this._pathFlushChains.get(write.filePath) === current) {
     this._pathFlushChains.delete(write.filePath);
    }
   },
   );
   return { promise: current, start, cancel, write, didWrite: () => didWrite };
  });

  return (async () => {
   let written = 0;
   try {
    for (let i = 0; i < scheduled.length; i += concurrency) {
     const chunk = scheduled.slice(i, i + concurrency);
     for (const item of chunk) item.start();
     await Promise.all(chunk.map((item) => item.promise));
     await removeReservedAliasOutputs(chunk.map((item) => item.write));
     written += hasJobAliasRedirectReservations()
      ? chunk.filter((item) => item.didWrite() && !isJobAliasRedirectPath(item.write.filePath)).length
      : chunk.filter((item) => item.didWrite()).length;
    }
   } catch (error) {
    for (const item of scheduled) item.cancel(error);
    throw error;
   }
   return written;
  })();
 }

 private startBackgroundFlush(batch: PendingWrite[]): void {
 if (batch.length === 0) return;
 let flushPromise: Promise<number>;
 // eslint-disable-next-line prefer-const
 flushPromise = this.writeBatch(batch, this._concurrency).then((written) => {
  this.markWritten(batch);
  return written;
 }).catch((err: unknown) => {
  if (!this._firstError) {
  this._firstError = err instanceof Error ? err : new Error(String(err));
  }
  return 0;
 }).finally(() => {
  this._pendingFlushes.delete(flushPromise);
 });
 this._pendingFlushes.add(flushPromise);
 // `flushPromise` non rigetta mai (il catch sopra la risolve a 0).
 }

 private releaseDeferredFlush(): void {
 const batch = this._deferredFlush;
 this._deferredFlush = null;
 this.startBackgroundFlush(batch ?? []);
 }

 private scheduleAutoFlush(): void {
 const batch = Array.from(this.writes.values());

 // Validate each complete batch once before moving it into the deferred
 // transaction window. Per-path cross-batch checks are already performed by
 // claim(), which keeps the hot add() path O(directory depth) instead of
 // rebuilding this whole batch on every add().
 try {
  assertNoFileDirectoryPathCollisions(batch.map((write) => write.filePath));
 } catch (error) {
  this.abortPendingWrites();
  throw error;
 }
 this.writes = new Map();

 // A second threshold crossing commits the previous batch only after this
 // add() has passed the collector-level path-shape check below. The newest
 // batch gets the same transaction window in turn.
 this.releaseDeferredFlush();
 this._deferredFlush = batch;
 if (this._autoFlushScheduled) return;
 this._autoFlushScheduled = true;
 queueMicrotask(() => {
  this._autoFlushScheduled = false;
  this.releaseDeferredFlush();
 });
 }

 private abortPendingWrites(): void {
 this.writes = new Map();
 this._deferredFlush = null;
 this._autoFlushScheduled = false;
 }

 /** Queue a file write. Skips files unchanged since last build (via content hash manifest). */
 add(filePath: string, content: string) {
  this.addWithClaim(filePath, content, claim);
 }

 /** Queue the single planned write for a reserved retained active-job bridge output. */
 addRetainedJobBridgeOutput(filePath: string, content: string) {
  this.addWithClaim(filePath, content, claimRetainedJobBridgeOutput);
 }

 private addWithClaim(
  filePath: string,
  content: string,
  claimOutput: typeof claim,
 ) {
 // Per-locale shard build (BUILD_LOCALE): drop writes that belong to a
 // locale this shard isn't responsible for. This gates the COLLECTOR writes
 // only (the ~1M-page bulk) — direct fs.writeFileSync emitters in other
 // plugins are NOT covered here and are cleaned up by the post-build prune
 // (scripts/ci/prune-locale-shard.mjs). No-op (short-circuits) when the
 // filter is inactive — the default build emits all four locales, so this is
 // byte-for-byte identical to before. Locale is derived from the
 // dist-relative path prefix (/en /de /fr → that locale, else it).
 if (!EMIT_ALL_LOCALES && !shouldEmitPath(filePath, this._distDir)) {
 this._skippedByLocale++;
 return;
 }
 // Cross-plugin/intra-plugin write collision check runs BEFORE any
 // physical-write short-circuit below (skipExisting, content-hash manifest).
 // Those short-circuits decide whether bytes hit disk, not whether the path
 // was logically claimed — running claim() after them left pathHistory
 // empty for a manifest-skipped (unchanged-content) path, so a later rogue
 // write to that same path in the same build was treated as a first claim
 // instead of a collision (zero report, zero throw). claim() throws
 // WriteCollisionError in `throw` mode and returns 'skip-write' for
 // idempotent re-claims (identical content) or declared-shared losers.
 let outcome: ClaimOutcome;
 try {
  // claim() registers the path shape before this collector can queue or
  // release it. The deferred transaction window keeps the previous batch
  // unwritten until the next synchronous claim has passed this guard.
  outcome = claimOutput(filePath, this._pluginName, content);
 } catch (error) {
  // A structural collision aborts the not-yet-started batches as one unit;
  // otherwise a later flush would still materialize a partial dist tree.
  this.abortPendingWrites();
  throw error;
 }
 if (preservePostWalkDerivedOutput(
  this._distDir,
  filePath,
  content,
  this._postWalkDerivedKind,
 )) {
 // The derived file on disk is the post-walk representation, while the
 // content-hash manifest tracks the upstream bytes passed to add(). Keep its
 // current projection populated even though no upstream write is queued.
 const manifest = getManifest();
 if (manifest && this._distDir) {
  manifest.shouldWrite(path.relative(this._distDir, filePath), content);
 }
 return;
 }
 if (outcome === 'skip-write') {
 this._skippedByCollision++;
 return;
 }
 if (this.skipExisting && fs.existsSync(filePath)) return;
 // Check content hash manifest — skip writing if content is identical to last build
 const manifest = getManifest();
 if (manifest && this._distDir) {
 const rel = path.relative(this._distDir, filePath);
 const fileExists = fs.existsSync(filePath);
 if (fileExists && !manifest.shouldWrite(rel, content)) {
 this._skippedByHash++;
 return;
 }
 if (!fileExists) {
  manifest.shouldWrite(rel, content);
 }
 }
 // Map.set semantics: if this filePath was already queued by an earlier
 // add() in the same build, this call REPLACES the queued content. The
 // earlier write is silently discarded — the disk only ever sees ONE
 // version of any path within a single plugin's flush. Track overwrite
 // count for diagnostics.
 if (this.writes.has(filePath)) {
 this._overwrittenInPlugin += 1;
 globalIntraPluginOverwrites += 1;
 }
 this.writes.set(filePath, { filePath, content });

 // Auto-flush in background once we cross the threshold. Keep one batch in a
 // microtask-sized transaction window so consecutive synchronous add() calls
 // can reject a path collision before any earlier batch is written.
 if (this.writes.size >= this._autoFlushThreshold) {
 this.scheduleAutoFlush();
 }
 }

 /**
  * Async backpressure for hot emit loops: returns once the number of
  * in-flight background flushes drops below `maxInflight`. Without this
  * a caller adding ~60k entries faster than the disk can drain (e.g.
  * jobsSeoPagesPlugin's expired-soft-landing emit) accumulates 10+
  * in-flight `flushWrites` calls, each holding a 5000-entry `batch`
  * closure → peak heap blew past the 12 GB cap on the GHA runner and
  * Node aborted with `Ineffective mark-compacts near heap limit`
  * (run 26488854594, exit 134).
  *
  * Call between emit phases — at the bottom of each tight loop, OR
  * after each major emit category. Drains synchronously to libuv's
  * writer pool before returning.
  *
  * Default maxInflight=2 → peak in-memory = (1 active map + 2 in-flight)
  * × autoFlushThreshold × ~30 KB ≈ 450 MB at 5000-entry batches; well
  * under the 12 GB heap cap.
  */
 async awaitDrainSlot(maxInflight = 2): Promise<void> {
 this._autoFlushScheduled = false;
 this.releaseDeferredFlush();
 while (this._pendingFlushes.size > maxInflight) {
 // Promise.race returns when ANY pending flush resolves; the `.finally`
 // on each flushPromise removes it from the Set so the next loop check
 // sees the reduced count.
 await Promise.race(this._pendingFlushes);
 }
 }

 /** Queue both a directory index.html and a flat .html file for the same content */
 addWithFlat(dirPath: string, slug: string, content: string) {
 // /dir/slug/index.html
 const indexPath = path.join(dirPath, slug, 'index.html');
 // /dir/slug.html
 const flatPath = path.join(dirPath, `${slug}.html`);
 this.add(indexPath, content);
 this.add(flatPath, content);
 }

 /** Pending in-memory writes not yet flushed (legacy semantic — same as before). */
 get count() { return this.writes.size + (this._deferredFlush?.length ?? 0); }
 get pendingFlushCount() { return this._pendingFlushes.size; }
 get skippedByHash() { return this._skippedByHash; }
 /** Number of add() calls dropped because the path's locale is not in the
  * active BUILD_LOCALE shard set. Always 0 in the default (all-locale) build. */
 get skippedByLocale() { return this._skippedByLocale; }
 /** Number of add() calls skipped because the path was already claimed
  * (idempotent re-write or declared-shared loser). */
 get skippedByCollision() { return this._skippedByCollision; }
 /** Number of add() calls that overwrote a previously queued same-path
  * write within this collector. Diagnostic only — counts intra-plugin
  * last-add-wins resolutions. */
 get overwrittenInPlugin() { return this._overwrittenInPlugin; }

 /** True only for paths successfully written by this collector in this build. */
 hasWritten(filePath: string): boolean {
  return this._writtenPaths.has(filePath);
 }

 get writtenPathCount(): number {
  return this._writtenPaths.size;
 }

 /**
  * Release write acknowledgements after a caller has checked the paths it
  * needs for a completed streaming-cache chunk. The collector can write
  * millions of files, while those consumers only need the recent chunk.
  */
 forgetWrittenPaths(): void {
  this._writtenPaths.clear();
 }

 private markWritten(writes: PendingWrite[]): void {
  if (!hasJobAliasRedirectReservations()) {
   for (const write of writes) this._writtenPaths.add(write.filePath);
   return;
  }
  for (const write of writes) {
   if (!isJobAliasRedirectPath(write.filePath)) this._writtenPaths.add(write.filePath);
  }
 }

 /**
  * Flush all queued writes in parallel batches (see {@link flushWrites}).
  * Awaits any background flushes spawned by auto-flush, drains remaining
  * writes, and re-throws the first error captured during a background flush.
  */
 async flush(concurrency = 500): Promise<number> {
 // The explicit flush is the transaction boundary for the last deferred
 // auto-flush batch. The queued microtask will observe an empty slot.
 this._autoFlushScheduled = false;
 this.releaseDeferredFlush();
 // Drain any writes still in the in-memory buffer.
 const remaining = Array.from(this.writes.values());
 this.writes = new Map();
 if (remaining.length > 0) {
 let drainPromise: Promise<number>;
 // eslint-disable-next-line prefer-const
 drainPromise = this.writeBatch(remaining, concurrency).then((written) => {
  this.markWritten(remaining);
  return written;
 }).finally(() => {
 this._pendingFlushes.delete(drainPromise);
 });
 this._pendingFlushes.add(drainPromise);
 }

 // Await all outstanding flushes (background + final drain).
 const results = await Promise.all(this._pendingFlushes);
 this._pendingFlushes.clear();

 // Surface any error captured during a background flush.
 if (this._firstError) {
 const err = this._firstError;
 this._firstError = null;
 throw err;
 }

 // Sum total bytes written across background + final drain.
 return results.reduce(
 (sum, n) => sum + (typeof n === 'number' ? n : 0),
 0,
 );
 }
}
