import React, { lazy } from 'react';
import {
  clearAssetCaches,
  createPageReloadGuard,
  consumeReloadBudget,
  hasReloadBudget,
  isChunkLoadError,
  isModuleParseError,
} from '@/services/resilientImport';

/**
 * Retry wrapper for React.lazy dynamic imports.
 * When a chunk fails to load (e.g., deploy replaced hashed chunks while user
 * had old entry module cached), this utility:
 * 1. Clears CacheStorage and the browser HTTP cache
 * 2. Retries the import twice (immediate + 2s delay)
 * 3. If retries fail, reloads the page to fetch the new entry module
 *    (which references new chunk hashes that exist on the server)
 * 4. Draws from the SAME shared per-signature reload budget as
 *    resilientImport.ts/recoverFromStaleChunk (consumeReloadBudget, keyed on the
 *    failing chunk's error message) — previously this used its own standalone
 *    `_chunkRetry` one-shot flag, which meant the FIRST chunk-load failure in a
 *    session permanently blocked recovery for every OTHER, unrelated chunk that
 *    went stale later (same exhaustion bug as the flat `_swReloadCount` counter
 *    this shares a fix with — see resilientImport.ts).
 *
 * The reload is the key fix: retrying the same dead URL can't work after a
 * deploy because the old chunk hash no longer exists. Only a full page reload
 * gets the new index.html → new App-*.js → new chunk references.
 */
/**
 * The SECOND stale-deploy failure mode (resilientImport.ts header, "mode 2"):
 * `import()` RESOLVES, but with something React.lazy cannot use — `undefined`
 * (Rollup's generated namespace export missing from an out-of-band-published
 * chunk, #4881) or a namespace whose expected member is gone, which the
 * `.then(m => ({ default: m.X }))` call sites in App.tsx turn into
 * `{ default: undefined }`.
 *
 * This wrapper never rejected for that case, so the unusable value flowed
 * straight into React.lazy, which read `.default` off it and threw
 * `TypeError: Cannot read properties of undefined (reading 'default')` from
 * inside the render — past every recovery path here, and past
 * isVersionSkewError, straight to the top-level ErrorBoundary as a blank page
 * (issue #5533; 20 users in one report window). resilientImport() has guarded
 * exactly this since #4881; the guard was simply never mirrored into the
 * React.lazy wrapper next to it.
 *
 * Normalising it to a ChunkLoadError here — BEFORE React sees the value — puts
 * it back on the existing clear-caches → retry → budgeted-reload path, i.e.
 * turns a permanent white screen into the same invisible recovery an outright
 * chunk 404 already gets.
 */
function guardResolvedModule<T>(mod: { default: T } | null | undefined): { default: T } {
 if (mod == null || (mod as { default?: T }).default == null) {
 const stale = new Error(
 'Failed to fetch dynamically imported module (stale chunk: resolved module has no default export)',
 );
 stale.name = 'ChunkLoadError';
 throw stale;
 }
 return mod;
}

export function lazyRetry<T extends React.ComponentType<any>>(
 factory: () => Promise<{ default: T }>,
): React.LazyExoticComponent<T> {
 // Every attempt below goes through the guard, so a retry that resolves to the
 // same unusable value counts as a failure instead of silently "succeeding".
 const load = (): Promise<{ default: T }> => factory().then(guardResolvedModule);

 return lazy(() => {
 const navigation = createPageReloadGuard();
 return load().then((result) => {
  navigation.cancel();
  return result;
 }).catch((err: Error) => {
 // FETCH-failure signature only (chunk 404 / SPA-fallback HTML / parse).
 // A LINK-TIME version-skew SyntaxError ("does not provide an export
 // named ...", issue #3097) is a DIFFERENT class: the chunk fetched fine
 // but a cached importer links a missing export. Not matched here because
 // retrying re-links the same stale cached dependency. It rethrows to the
 // ErrorBoundary, whose isVersionSkewError -> recoverFromStaleChunk does the
 // correct clear-caches + single shared-guard reload.
 //
 // Uses the shared isChunkLoadError predicate (resilientImport.ts) instead of
 // a hand-copied substring list — this file used to carry its own literal
 // copy that could drift from resilientImport.ts's (issue #3216 item 1;
 // AGENTS.md §Non-Negotiables #6).
 //
 // A PARSE-time SyntaxError is folded in here too (issue #5531): the chunk URL
 // answered, but with bytes that are not JavaScript — an HTML 404/SPA-fallback
 // document parsed as a module, whose giveaway is a CONTENT word from this
 // site's own pages surfacing as a bare identifier ("Unexpected identifier
 // 'diploma'"). Unlike the LINK-time skew SyntaxError above, retrying after a
 // cache bust is productive, because the bad bytes live in the HTTP/CacheStorage
 // layer. isModuleParseError excludes the link-time wordings precisely so this
 // widening cannot steal the no-retry path that class needs.
 const isChunkError = isChunkLoadError(err) || isModuleParseError(err);

 if (!isChunkError) {
  navigation.cancel();
  throw err;
 }

 const trackRetry = (outcome: 'success' | 'failure', msg: string) => {
 import('@/services/analytics').then(m => m.Analytics.trackChunkRetry({
 outcome,
 errorMessage: msg,
 pagePath: window.location.pathname + window.location.search,
 })).catch(() => {});
 };

 // Retry 1: clear caches and retry immediately
 return clearAssetCaches(err)
 .then(() => load())
 .then(result => { navigation.cancel(); trackRetry('success', err?.message || ''); return result; })
 .catch(() =>
 // Retry 2: wait 2s for CDN propagation, then retry
 new Promise<{ default: T }>((resolve, reject) => {
 setTimeout(() => {
 load()
 .then(result => { navigation.cancel(); trackRetry('success', err?.message || ''); resolve(result); })
 .catch(() => {
 // All retries failed — the old chunk hash is gone.
 trackRetry('failure', err?.message || 'unknown');
 // Only spend the shared budget after the navigation settle window and just
 // before an actual reload. A cancelled navigation must leave recovery budget
 // available for a later, genuinely stale chunk.
 const signature = err?.message || 'chunk_load';
 const trackForceReload = (blocked: boolean) => {
  import('@/services/analytics').then(m => m.Analytics.trackForceReload({
   source: 'lazyRetry',
   reason: 'chunk_retries_exhausted',
   pagePath: window.location.pathname + window.location.search,
   blocked,
  })).catch(() => {});
 };
 if (!hasReloadBudget(signature)) {
  trackForceReload(true);
  navigation.cancel();
  reject(err);
  return;
 }
 void clearAssetCaches(err).then(async () => {
  const outcome = await navigation.reloadIfCurrent(() => consumeReloadBudget(signature));
  if (outcome === 'cancelled') return;
  trackForceReload(outcome === 'blocked');
 }).catch(() => navigation.cancel());
 // Reject to satisfy the type, though reload will prevent this from running
 reject(err);
 });
 }, 2000);
 })
 );
 });
 });
}
