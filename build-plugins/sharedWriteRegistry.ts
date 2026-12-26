/**
 * Shared write registry — deterministic single-owner-per-path enforcement.
 *
 * Why this exists
 * ---------------
 * Across the build, ~13 plugins all emit HTML under `dist/cerca-lavoro-ticino/`
 * (and several other shared trees) via `WriteCollector`. Each `WriteCollector`
 * eventually calls `fs.promises.writeFile` in parallel batches via `Promise.all`.
 * If two write sites — within the same plugin OR across two different plugins —
 * target the same `filePath` with non-identical content, the OS resolves the
 * race non-deterministically and the "winner" flips between builds. This was
 * the root cause of the 2026-04-30 incident where per-slug SEO pages
 * intermittently shipped without the SPA bundle script.
 *
 * Invariant enforced by this module
 * ---------------------------------
 *   For every `filePath` written to `dist/`, exactly ONE call site is the
 *   canonical owner of that path's content.
 *
 * `claim(path, plugin, content)` is the single entry point. Three outcomes:
 *
 *   1. **First claim** — registers the call site, returns `'allow-write'`.
 *
 *   2. **Idempotent re-claim** — same path, content hash identical to the
 *      previous claim. Returns `'skip-write'` (no-op write avoided). Safe and
 *      common: a per-slug loop that hits the same slug twice with the exact
 *      same rendered HTML is harmless and shouldn't fail the build.
 *
 *   3. **Collision** — same path, content hash DIFFERS. This is a bug
 *      (intra- or inter-plugin). Two outcomes depending on
 *      `WRITE_COLLISION_MODE`:
 *        - `throw` (target final state): raises `WriteCollisionError`,
 *          failing the build with both call sites + content hashes.
 *        - `report` (current default during migration): records the
 *          collision in a list for end-of-build summary, lets the build
 *          continue with last-writer-wins semantics. Used in PR1 to
 *          surface ALL existing collisions in one CI run.
 *
 *   Bypass for legitimate cross-plugin sharing: `declareSharedPath()` lets
 *   the project explicitly opt one plugin in as the canonical winner for a
 *   given path / pattern, with a documented reason. Any non-winner write to
 *   a declared shared path is silently skipped, never collides.
 *
 * Watch-mode safety
 * -----------------
 * `reset()` clears the in-flight claim map between builds. Vite's watch mode
 * keeps modules loaded across rebuilds, so without reset every save would
 * collide with the previous build's claims. Wired by
 * `writeRegistryLifecyclePlugin` (registered in vite.config.ts) which calls
 * reset at `buildStart` and prints the collision summary at the post-build
 * boundary.
 *
 * NOT THREAD-SAFE: this is a single-process build invariant. Worker threads
 * (e.g. postWalkCoordinator's per-file workers) operate on existing files
 * via direct `fs.writeFile`, not via WriteCollector — they bypass this
 * registry by design (post-processing existing claimed paths).
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** Filesystem errors that mean an optional HTML probe has no readable page. */
export function isMissingOrNotDirectoryError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** Raised before a file/directory path collision can reach the filesystem. */
export class DistPathCollisionError extends Error {
  readonly blockingPath: string;
  readonly attemptedPath: string;

  constructor(blockingPath: string, attemptedPath: string, reason: string) {
    super(
      `[dist-path-collision] ${reason}: ${attemptedPath} conflicts with ${blockingPath}`,
    );
    this.name = 'DistPathCollisionError';
    this.blockingPath = blockingPath;
    this.attemptedPath = attemptedPath;
  }
}

/**
 * Detects a file emitted at an ancestor path of another emitted file.
 *
 * The check is intentionally string-only and batch-scoped: it runs before any
 * mkdir/write call, so a malformed batch fails without touching the output.
 * Exact duplicate paths are valid and are handled by WriteCollector's
 * last-write-wins semantics.
 */
export function assertNoFileDirectoryPathCollisions(paths: readonly string[]): void {
  const normalized = new Set(paths.map((filePath) => path.resolve(filePath)));

  for (const attemptedPath of normalized) {
    let blockingPath = path.dirname(attemptedPath);
    while (blockingPath !== attemptedPath) {
      if (normalized.has(blockingPath)) {
        throw new DistPathCollisionError(
          blockingPath,
          attemptedPath,
          'un file è previsto anche come directory',
        );
      }
      const parent = path.dirname(blockingPath);
      if (parent === blockingPath) break;
      blockingPath = parent;
    }
  }
}

/**
 * Fail early when an output file is blocked by an existing directory or file
 * ancestor. A missing target is valid: its parent will be created by the
 * writer. ENOTDIR here is the on-disk form of the same collision invariant.
 */
export function assertDistFilePathAvailable(filePath: string): void {
  const resolved = path.resolve(filePath);
  try {
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) {
      throw new DistPathCollisionError(
        resolved,
        resolved,
        'il percorso di output esiste già come directory',
      );
    }
  } catch (error) {
    if (error instanceof DistPathCollisionError) throw error;
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return;
    if (code === 'ENOTDIR') {
      throw new DistPathCollisionError(
        resolved,
        resolved,
        'un antenato del percorso di output è un file',
      );
    }
    throw error;
  }
}

export type CollisionMode = 'report' | 'throw';

/**
 * One version of a write attempt for a given path. The registry accumulates
 * an array of these per path so end-of-build analysis can compare ALL the
 * variants ever proposed for that path (not just the last winner) and decide
 * which plugin should be the canonical owner.
 */
export interface ClaimVersion {
  readonly plugin: string;
  readonly callSite: string;
  readonly contentHash: string;
  /** Content length in bytes (UTF-8). Cheap signal of "richness". */
  readonly size: number;
  /** ms since the registry was last reset; useful for ordering across plugins. */
  readonly timestamp: number;
}

/**
 * @deprecated Kept for backward compatibility with existing tests. Prefer
 * {@link ClaimVersion} via {@link getPathHistory}. The legacy `Claim` shape
 * intentionally omits `size` and `timestamp` so older consumers don't see
 * fields they don't expect.
 */
interface Claim {
  readonly plugin: string;
  readonly callSite: string;
  readonly contentHash: string;
}

export interface CollisionRecord {
  readonly path: string;
  readonly first: Claim;
  readonly attempted: Claim;
}

export interface SharedPathDeclaration {
  /**
   * Either an exact path string (compared with strict equality) or a RegExp
   * tested against the path. Use a RegExp when the shared ownership covers
   * a family of paths under a slug pattern.
   */
  readonly pattern: string | RegExp;
  /**
   * Plugin name (matches the `pluginName` passed to `WriteCollector`) that
   * is allowed to write the canonical content. All other plugins' writes
   * to matching paths are silently skipped.
   */
  readonly winner: string;
  /**
   * Free-form rationale, kept in the source so future readers understand why
   * cross-plugin sharing was permitted instead of refactored away.
   */
  readonly reason: string;
}

/**
 * First version of every claimed path, in columns.
 *
 * The build keeps one per output page until it ends (1.59 M in the IT leg). As
 * an object holding a 40-character hash each took about 120 B more than a row
 * here, on the heap that the expired sweep already fills. The whole SHA-1
 * stays: it goes into the deploy manifest and decides collisions, so a shorter
 * one would change the first and could hide the second.
 */
const CLAIM_BLOCK_ROWS = 1 << 14;
const HASH_BYTES = 20;

class FirstClaimStore {
  private blocks: Array<{ hashes: Buffer; sizes: Float64Array; timestamps: Float64Array; plugins: Uint32Array }> = [];
  private pluginNames: string[] = [];
  private pluginIds = new Map<string, number>();
  private rows = 0;

  /** Store one version and return its row. */
  add(plugin: string, contentHash: string, size: number, timestamp: number): number {
    const row = this.rows;
    const at = row % CLAIM_BLOCK_ROWS;
    if (at === 0) {
      this.blocks.push({
        hashes: Buffer.alloc(CLAIM_BLOCK_ROWS * HASH_BYTES),
        sizes: new Float64Array(CLAIM_BLOCK_ROWS),
        timestamps: new Float64Array(CLAIM_BLOCK_ROWS),
        plugins: new Uint32Array(CLAIM_BLOCK_ROWS),
      });
    }
    const block = this.blocks[this.blocks.length - 1];
    let pluginId = this.pluginIds.get(plugin);
    if (pluginId === undefined) {
      pluginId = this.pluginNames.length;
      this.pluginNames.push(plugin);
      this.pluginIds.set(plugin, pluginId);
    }
    block.hashes.write(contentHash, at * HASH_BYTES, HASH_BYTES, 'hex');
    block.sizes[at] = size;
    block.timestamps[at] = timestamp;
    block.plugins[at] = pluginId;
    this.rows += 1;
    return row;
  }

  contentHash(row: number): string {
    const start = (row % CLAIM_BLOCK_ROWS) * HASH_BYTES;
    return this.blockOf(row).hashes.toString('hex', start, start + HASH_BYTES);
  }

  version(row: number): ClaimVersion {
    const block = this.blockOf(row);
    const at = row % CLAIM_BLOCK_ROWS;
    const plugin = this.pluginNames[block.plugins[at]];
    return {
      plugin,
      callSite: lazyCallSite(plugin),
      contentHash: this.contentHash(row),
      size: block.sizes[at],
      timestamp: block.timestamps[at],
    };
  }

  clear(): void {
    this.blocks = [];
    this.pluginNames = [];
    this.pluginIds.clear();
    this.rows = 0;
  }

  private blockOf(row: number) {
    return this.blocks[Math.floor(row / CLAIM_BLOCK_ROWS)];
  }
}

/**
 * Module-scope state. Cleared per-build by {@link reset}.
 * `pathHistory` maps a claimed path to its row in `firstClaims`; the few paths
 * claimed again with other content keep those later versions in `laterClaims`.
 * End-of-build analysis walks the multi-version histories to find collisions.
 */
const pathHistory = new Map<string, number>();
const firstClaims = new FirstClaimStore();
const laterClaims = new Map<string, ClaimVersion[]>();
// A job alias redirect is deliberately an origin 404 so the locale-router
// Worker can issue the permanent redirect. Reserve its page output without
// claiming HTML content: collector and direct compatibility writers must not
// refill the path after jobsSeoPagesPlugin has classified it.
const jobAliasRedirectDirs = new Set<string>();
const jobAliasRedirectOutputPaths = new Set<string>();
// Retained active-job bridges are reserved before archive/self-heal writers
// run. Their planned bridge writer gets one explicit claim per output; every
// ordinary claim remains blocked even when collision mode is `report`.
const retainedJobBridgeOutputPaths = new Set<string>();
const retainedJobBridgeOutputClaims = new Set<string>();
const retainedJobBridgeOutputPermits = new Set<string>();
// Archive pages this build left to the copy already published: absent from
// dist, but their address is taken. A later writer that filled one would
// replace the page online with a poorer one.
const archivedPageOutputPaths = new Set<string>();
/** Deterministic post-process fingerprint applied to claimed HTML in deploy manifests. */
let finalOutputManifestFingerprint: string | null = null;
/**
 * Path-shape index for the collector's streaming writes. `pathHistory` keeps
 * content versions, while this index answers the cheaper structural question:
 * has a claimed file already made this path a directory, or vice versa?
 */
const claimedOutputDescendants = new Map<string, string>();
const DIRECTORY_INDEX_BASENAME = 'index.html';
const DIRECTORY_INDEX_SUFFIX = `${path.sep}${DIRECTORY_INDEX_BASENAME}`;
/**
 * Keep a concrete descendant path for each ancestor so path-shape errors can
 * identify the blocking file. For `<dir>/index.html`, the direct parent is
 * omitted: `claimedDirectoryIndex()` reconstructs that path from `pathHistory`
 * when needed, without retaining a second full path per page.
 */
// Build emitters normally pass canonical absolute paths. Keep only normalized
// aliases for the uncommon relative or non-normalized claim.
const claimedOutputPathAliases = new Set<string>();
const sharedPathDeclarations: SharedPathDeclaration[] = [];
let buildGeneration = 0;

/**
 * `path.resolve()` allocates a fresh string even when the caller already
 * supplied an absolute, normalized path. Retain the caller's string in that
 * common case so the shape index does not pin a duplicate for every output.
 */
function resolveRetainedPath(filePath: string): string {
  const resolved = path.resolve(filePath);
  return resolved === filePath ? filePath : resolved;
}

function claimedDirectoryIndex(dirPath: string): string | undefined {
  const indexPath = dirPath.endsWith(path.sep)
    ? `${dirPath}${DIRECTORY_INDEX_BASENAME}`
    : `${dirPath}${DIRECTORY_INDEX_SUFFIX}`;
  return pathHistory.has(indexPath) || claimedOutputPathAliases.has(indexPath)
    ? indexPath
    : undefined;
}

function versionsOf(filePath: string, firstRow: number): readonly ClaimVersion[] {
  return [firstClaims.version(firstRow), ...(laterClaims.get(filePath) ?? [])];
}

function* pathHistoryEntries(): Generator<[string, readonly ClaimVersion[]]> {
  for (const [filePath, firstRow] of pathHistory) {
    yield [filePath, versionsOf(filePath, firstRow)] as [string, readonly ClaimVersion[]];
  }
}

const pathHistoryView: ReadonlyMap<string, readonly ClaimVersion[]> = {
  get size() {
    return pathHistory.size;
  },
  get(filePath) {
    const firstRow = pathHistory.get(filePath);
    return firstRow === undefined ? undefined : versionsOf(filePath, firstRow);
  },
  has(filePath) {
    return pathHistory.has(filePath);
  },
  entries: pathHistoryEntries,
  keys() {
    return pathHistory.keys();
  },
  *values() {
    for (const [, versions] of pathHistoryEntries()) yield versions;
  },
  forEach(callbackfn, thisArg) {
    for (const [filePath, history] of pathHistoryEntries()) {
      callbackfn.call(thisArg, history, filePath, pathHistoryView);
    }
  },
  [Symbol.iterator]: pathHistoryEntries,
};

function assertOutputPathShapeAvailable(filePath: string): void {
  const resolved = resolveRetainedPath(filePath);
  let ancestor = path.dirname(resolved);
  while (ancestor !== resolved) {
    if (pathHistory.has(ancestor) || claimedOutputPathAliases.has(ancestor)) {
      throw new DistPathCollisionError(
        ancestor,
        resolved,
        'un file già emesso dovrebbe diventare una directory',
      );
    }
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }

  const descendant = claimedOutputDescendants.get(resolved) ?? claimedDirectoryIndex(resolved);
  if (descendant !== undefined) {
    throw new DistPathCollisionError(
      descendant,
      resolved,
      'un percorso già emesso dovrebbe diventare un file',
    );
  }
}

function rememberOutputPathShape(filePath: string): void {
  const resolved = resolveRetainedPath(filePath);
  if (resolved !== filePath) claimedOutputPathAliases.add(resolved);
  if (pathHistory.has(filePath)) return;

  let ancestor = path.dirname(resolved);
  // The directory for the common `<page>/index.html` output is recoverable
  // from the already retained pathHistory key. Do not keep a second full path
  // value in claimedOutputDescendants for every page directory.
  if (resolved.endsWith(DIRECTORY_INDEX_SUFFIX)) ancestor = path.dirname(ancestor);
  while (ancestor !== resolved) {
    if (!claimedOutputDescendants.has(ancestor)) {
      claimedOutputDescendants.set(ancestor, resolved);
    }
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
}

/**
 * Set of content hashes already dumped to disk. Each unique hash is written
 * at most once (the dump dir is content-addressed: filename = `${hash}.html`).
 */
const dumpedHashes = new Set<string>();

/** One retained lazy diagnostic placeholder per plugin name. */
const lazyCallSiteByPlugin = new Map<string, string>();

function lazyCallSite(plugin: string): string {
  let callSite = lazyCallSiteByPlugin.get(plugin);
  if (callSite === undefined) {
    callSite = `<lazy:${plugin}>`;
    lazyCallSiteByPlugin.set(plugin, callSite);
  }
  return callSite;
}

/**
 * Optional directory where every claim()'d content is dumped to disk for
 * end-of-build analysis. When `null`, no dump is performed (the default
 * for unit tests and ad-hoc runs). CI sets it via {@link configureDumpDir}
 * to enable post-mortem inspection of every version that ever competed for
 * a colliding path.
 */
let dumpContentDir: string | null = null;
let dumpDirMkdirDone = false;

/** Reference clock for {@link ClaimVersion.timestamp}. Reset by {@link reset}. */
let buildStartMs = Date.now();

/** Cache the mode so tests can override safely between calls to {@link setModeForTest}. */
let modeOverride: CollisionMode | null = null;

function currentMode(): CollisionMode {
  if (modeOverride !== null) return modeOverride;
  const env = (process.env.WRITE_COLLISION_MODE || '').toLowerCase();
  return env === 'throw' ? 'throw' : 'report';
}

export function hashContent(content: string): string {
  return createHash('sha1').update(content).digest('hex');
}

/**
 * Record an intentional build-wide HTML post-process for deploy-file-delta.
 * The fingerprint is combined with each claimed HTML hash when the manifest is
 * emitted; no per-page hash map or extra collision claim is needed.
 */
export function recordFinalOutputManifestFingerprint(fingerprint: string): void {
  finalOutputManifestFingerprint = fingerprint;
}

/** Stable deploy-manifest change detector that includes a registered HTML transform. */
export function getDeployManifestHash(filePath: string, claimedHash: string): string {
  if (!finalOutputManifestFingerprint || path.extname(filePath).toLowerCase() !== '.html') {
    return claimedHash;
  }
  return hashContent(`${claimedHash}\0${finalOutputManifestFingerprint}`);
}

/**
 * Format an Error stack into the first frame that names the actual plugin
 * call site (skipping this module, batchWrite, node internals, node_modules).
 * Only invoked from the collision branch in `claim()` — common-path claims use
 * a `<lazy:${plugin}>` placeholder, while the conflicting attempt keeps the
 * concrete caller frame needed for the diagnostic.
 */
function extractCallSiteFromError(err: Error): string {
  const stack = String(err.stack || '');
  if (!stack) return 'unknown';
  const lines = stack.split('\n').slice(1);
  for (const raw of lines) {
    const line = raw.trim().replace(/^at\s+/, '');
    if (!line) continue;
    if (line.includes('sharedWriteRegistry')) continue;
    if (line.includes('batchWrite')) continue;
    if (line.startsWith('node:')) continue;
    if (line.includes('node_modules')) continue;
    return line;
  }
  return 'unknown';
}

function findSharedPathDeclaration(claimPath: string): SharedPathDeclaration | undefined {
  for (const decl of sharedPathDeclarations) {
    if (typeof decl.pattern === 'string') {
      if (decl.pattern === claimPath) return decl;
    } else if (decl.pattern.test(claimPath)) {
      return decl;
    }
  }
  return undefined;
}

/**
 * Write the given content to `${dumpContentDir}/${contentHash}.html` if dumping
 * is enabled and we haven't already dumped this hash. Content-addressed naming
 * deduplicates automatically across plugins/paths.
 *
 * Failure modes are silent (mkdir + writeFile may fail in sandboxed
 * environments); the registry is a diagnostic tool and shouldn't crash the
 * build over a dump failure. The build's primary I/O is unaffected.
 */
function maybeDumpContent(contentHash: string, content: string): void {
  if (!dumpContentDir) return;
  if (dumpedHashes.has(contentHash)) return;
  try {
    if (!dumpDirMkdirDone) {
      fs.mkdirSync(dumpContentDir, { recursive: true });
      dumpDirMkdirDone = true;
    }
    fs.writeFileSync(path.join(dumpContentDir, `${contentHash}.html`), content, 'utf-8');
    dumpedHashes.add(contentHash);
  } catch {
    // swallow — diagnostic only
  }
}

export class WriteCollisionError extends Error {
  readonly record: CollisionRecord;
  constructor(record: CollisionRecord) {
    super(formatCollisionMessage(record));
    this.name = 'WriteCollisionError';
    this.record = record;
  }
}

function formatCollisionMessage(record: CollisionRecord): string {
  const firstHash = record.first.contentHash.slice(0, 8);
  const attemptedHash = record.attempted.contentHash.slice(0, 8);
  return [
    `Write collision at ${record.path}`,
    `  Already claimed by: ${record.first.plugin} (${record.first.callSite})`,
    `  Now attempted by:   ${record.attempted.plugin} (${record.attempted.callSite})`,
    `  Content differs (hash ${firstHash} vs ${attemptedHash}).`,
    '',
    'Choose one:',
    '  1. Refactor so only one of the two writes — usually the right answer.',
    '  2. If both must coexist, call sharedWriteRegistry.declareSharedPath({',
    `       pattern: '${record.path}',`,
    `       winner: '${record.attempted.plugin}',  // or '${record.first.plugin}'`,
    `       reason: '...explain why both plugins legitimately target this path...',`,
    '     }) at module load time so the registry knows who wins.',
  ].join('\n');
}

export type ClaimOutcome = 'allow-write' | 'skip-write';

/** Reserve the directory and flat-file output for a page that must stay absent. */
export function reserveJobAliasRedirectDir(directoryPath: string): void {
  const directory = resolveRetainedPath(directoryPath);
  if (jobAliasRedirectDirs.has(directory)) return;

  const indexPath = path.join(directory, DIRECTORY_INDEX_BASENAME);
  const flatPath = `${directory}.html`;
  // Other closeBundle hooks can start before jobsSeoPages has enough input to
  // classify this URL. Remove any already completed compatibility output;
  // queued WriteCollector output is filtered again at flush time below.
  for (const [isFlatPath, outputPath] of [[false, indexPath], [true, flatPath]] as const) {
    try {
      const stat = fs.statSync(outputPath);
      if (!stat.isFile()) {
        throw new Error('[job-alias-redirect-reservation] output is not a file');
      }
      fs.unlinkSync(outputPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
      // Some removable aliases have a safe directory/index target but an
      // unaddressable optional flat sibling. ENAMETOOLONG means that sibling
      // cannot exist on this filesystem; still reserve its lexical path below.
      if (code !== 'ENOENT' && !(isFlatPath && code === 'ENAMETOOLONG')) throw error;
    }
  }
  jobAliasRedirectDirs.add(directory);
  jobAliasRedirectOutputPaths.add(indexPath);
  jobAliasRedirectOutputPaths.add(flatPath);
}

/** Reserve both static representations for a planned retained bridge. */
export function reserveRetainedJobBridgeDir(directoryPath: string): void {
  const directory = resolveRetainedPath(directoryPath);
  retainedJobBridgeOutputPaths.add(path.join(directory, DIRECTORY_INDEX_BASENAME));
  retainedJobBridgeOutputPaths.add(`${directory}.html`);
}

/** Hold the `<dir>/index.html` of an archive page that stays published as it is. */
export function reserveArchivedPageOutput(indexPath: string): void {
  if (pathHistory.has(indexPath)) throw new Error(`archive page already written by this build: ${indexPath}`);
  archivedPageOutputPaths.add(indexPath);
}

/** True for the index file of an archive page this build left out of dist. */
export function isArchivedPageOutput(filePath: string): boolean {
  return archivedPageOutputPaths.size > 0 && archivedPageOutputPaths.has(filePath);
}

function isReservedJobAliasOutputPath(filePath: string): boolean {
  if (jobAliasRedirectOutputPaths.has(filePath) || jobAliasRedirectDirs.has(filePath)) return true;
  if (filePath.endsWith(DIRECTORY_INDEX_SUFFIX)) {
    return jobAliasRedirectDirs.has(filePath.slice(0, -DIRECTORY_INDEX_SUFFIX.length));
  }
  if (filePath.endsWith('.html')) {
    return jobAliasRedirectDirs.has(filePath.slice(0, -'.html'.length));
  }
  return false;
}

function hasNonCanonicalPathSegments(filePath: string): boolean {
  const separator = path.sep;
  return filePath.includes(`${separator}.${separator}`)
    || filePath.includes(`${separator}..${separator}`)
    || filePath.includes(`${separator}${separator}`)
    || filePath.endsWith(`${separator}.`)
    || filePath.endsWith(`${separator}..`);
}

/** True for either static representation of a reserved page. */
export function isJobAliasRedirectPath(filePath: string): boolean {
  if (jobAliasRedirectDirs.size === 0) return false;
  if (isReservedJobAliasOutputPath(filePath)) return true;
  if (path.isAbsolute(filePath) && !hasNonCanonicalPathSegments(filePath)) return false;
  return isReservedJobAliasOutputPath(resolveRetainedPath(filePath));
}

/** Iterate reserved page directories without copying the build-scoped set. */
export function getJobAliasRedirectDirs(): IterableIterator<string> {
  return jobAliasRedirectDirs.values();
}

/** Avoid filtering collector batches until at least one page path is reserved. */
export function hasJobAliasRedirectReservations(): boolean {
  return jobAliasRedirectDirs.size > 0;
}

/**
 * Register or check a write attempt against the shared invariant.
 *
 * @returns `'allow-write'` when the caller may proceed to write the file;
 *          `'skip-write'` when the registry already has equivalent or winning
 *          content for this path and the caller should NOT write.
 *
 * @throws {WriteCollisionError} when {@link currentMode} is `'throw'` and the
 *         claim would conflict with an existing non-shared claim.
 */
export function claim(claimPath: string, plugin: string, content: string): ClaimOutcome {
  if (isJobAliasRedirectPath(claimPath)) return 'skip-write';
  const retainedBridgePath = resolveRetainedPath(claimPath);
  if (
    retainedJobBridgeOutputPaths.has(retainedBridgePath)
    && !retainedJobBridgeOutputPermits.has(retainedBridgePath)
  ) return 'skip-write';
  // WriteCollector calls claim() before queuing or auto-flushing the path.
  // Keep this structural guard beside the single registration point so a
  // second auto-flush cannot turn an earlier file into a directory silently.
  assertOutputPathShapeAvailable(claimPath);
  rememberOutputPathShape(claimPath);

  const contentHash = hashContent(content);
  const firstRow = pathHistory.get(claimPath);
  // Avoid retaining a stack frame for every ordinary claim. The concrete
  // caller is still captured on the collision branch below, where the
  // diagnostic needs it.
  const size = (): number => Buffer.byteLength(content, 'utf-8');
  const timestamp = (): number => Date.now() - buildStartMs;
  const recordLaterVersion = (): void => {
    const version = { plugin, callSite: lazyCallSite(plugin), contentHash, size: size(), timestamp: timestamp() };
    const later = laterClaims.get(claimPath);
    if (later) later.push(version);
    else laterClaims.set(claimPath, [version]);
  };

  if (firstRow === undefined) {
    pathHistory.set(claimPath, firstClaims.add(plugin, contentHash, size(), timestamp()));
    maybeDumpContent(contentHash, content);
    return 'allow-write';
  }

  // Idempotent: this exact content has already been written for this path
  // (by ANY plugin, at ANY prior time). Common, harmless, and silent.
  // We accept "saw this content before" rather than "matches the latest"
  // because plugin loops sometimes oscillate between equivalent renders.
  if (firstClaims.contentHash(firstRow) === contentHash) return 'skip-write';
  if (laterClaims.get(claimPath)?.some((version) => version.contentHash === contentHash)) return 'skip-write';

  // Declared shared path: the named winner appends a new version (and overwrites
  // on disk via last-writer-wins); everyone else stays out (skip-write).
  const decl = findSharedPathDeclaration(claimPath);
  if (decl) {
    if (decl.winner === plugin) {
      recordLaterVersion();
      maybeDumpContent(contentHash, content);
      return 'allow-write';
    }
    return 'skip-write';
  }

  // Real collision: a new content for an already-claimed path with no shared
  // declaration. Record the new version so end-of-build analysis can compare
  // it against prior versions; whether the build aborts depends on mode.
  if (currentMode() === 'throw') {
    const previous = laterClaims.get(claimPath)?.at(-1) ?? firstClaims.version(firstRow);
    const record: CollisionRecord = {
      path: claimPath,
      first: { plugin: previous.plugin, callSite: previous.callSite, contentHash: previous.contentHash },
      attempted: { plugin, callSite: extractCallSiteFromError(new Error()), contentHash },
    };
    throw new WriteCollisionError(record);
  }

  // report mode: append the new version, dump its content for analysis,
  // and let the parallel flush race normally (last-writer-wins on disk).
  // We surface every collision at end-of-build, not just the first.
  recordLaterVersion();
  maybeDumpContent(contentHash, content);
  return 'allow-write';
}

/** Claim one reserved retained-bridge output for its planned SEO bridge writer. */
export function claimRetainedJobBridgeOutput(
  claimPath: string,
  plugin: string,
  content: string,
): ClaimOutcome {
  const retainedBridgePath = resolveRetainedPath(claimPath);
  if (plugin !== 'jobsSeoPagesPlugin' || !retainedJobBridgeOutputPaths.has(retainedBridgePath)) {
    throw new Error(`[retained-job-bridge] unreserved output claim (plugin=${plugin} path=${claimPath})`);
  }
  if (retainedJobBridgeOutputClaims.has(retainedBridgePath)) return 'skip-write';

  retainedJobBridgeOutputClaims.add(retainedBridgePath);
  retainedJobBridgeOutputPermits.add(retainedBridgePath);
  try {
    return claim(claimPath, plugin, content);
  } catch (error) {
    retainedJobBridgeOutputClaims.delete(retainedBridgePath);
    throw error;
  } finally {
    retainedJobBridgeOutputPermits.delete(retainedBridgePath);
  }
}

/**
 * Declare that a path (or family of paths) is legitimately written by multiple
 * plugins, and that one of them wins. Loser plugins' writes are silently
 * skipped instead of colliding.
 *
 * Call this at module-load time of a plugin (top-level export) so the
 * declaration is registered before any `claim()` call. Declarations survive
 * {@link reset} (they're configuration, not state).
 *
 * Idempotent: re-declaring the same `(pattern, winner)` pair is a no-op so
 * vite-watch-mode rebuilds don't accumulate duplicate declarations across
 * the lifetime of the dev server. The reason field is allowed to differ
 * across re-declarations (the latest one wins for the human-readable field).
 */
export function declareSharedPath(decl: SharedPathDeclaration): void {
  for (const existing of sharedPathDeclarations) {
    const samePattern =
      typeof existing.pattern === 'string' && typeof decl.pattern === 'string'
        ? existing.pattern === decl.pattern
        : typeof existing.pattern !== 'string' && typeof decl.pattern !== 'string'
          ? existing.pattern.source === decl.pattern.source &&
            existing.pattern.flags === decl.pattern.flags
          : false;
    if (samePattern && existing.winner === decl.winner) return;
  }
  sharedPathDeclarations.push(decl);
}

/**
 * Clear all claim history and dump dedup state for a fresh build. Does NOT
 * clear shared-path declarations or the configured dump directory — those are
 * configuration, not state. Called by `writeRegistryLifecyclePlugin` at
 * `buildStart` so watch-mode rebuilds don't carry stale claims.
 */
export function reset(): void {
  pathHistory.clear();
  firstClaims.clear();
  laterClaims.clear();
  jobAliasRedirectDirs.clear();
  jobAliasRedirectOutputPaths.clear();
  retainedJobBridgeOutputPaths.clear();
  retainedJobBridgeOutputClaims.clear();
  retainedJobBridgeOutputPermits.clear();
  archivedPageOutputPaths.clear();
  finalOutputManifestFingerprint = null;
  claimedOutputDescendants.clear();
  claimedOutputPathAliases.clear();
  dumpedHashes.clear();
  dumpDirMkdirDone = false;
  buildStartMs = Date.now();
  buildGeneration += 1;
}

/** Monotonic build token for consumers that retain derived per-build state. */
export function getBuildGeneration(): number {
  return buildGeneration;
}

/**
 * Read-only view of every path's full version history. Paths with
 * `versions.length === 1` had no collision; paths with `>= 2` had collisions
 * (one record per adjacent pair). End-of-build analysis (analyze-write-
 * collisions.mjs) iterates this map.
 */
export function getPathHistory(): ReadonlyMap<string, readonly ClaimVersion[]> {
  return pathHistoryView;
}

/** Check whether a path has an actual claim in this build's write history. */
export function hasClaimedPath(filePath: string): boolean {
  return pathHistory.has(filePath);
}

/** True when the path is reserved for a retained active-job bridge. */
export function isRetainedJobBridgeOutputPath(filePath: string): boolean {
  return retainedJobBridgeOutputPaths.has(resolveRetainedPath(filePath));
}

/** Plugin that most recently claimed a path in this build (diagnostics only). */
export function getClaimingPlugin(filePath: string): string | undefined {
  return getLatestClaimVersion(filePath)?.plugin;
}

/** Check whether a path is claimed or reserved against a future write. */
export function hasClaimedOrReservedPath(filePath: string): boolean {
  return pathHistory.has(filePath)
    || isArchivedPageOutput(filePath)
    || isJobAliasRedirectPath(filePath)
    || retainedJobBridgeOutputPaths.has(resolveRetainedPath(filePath));
}

/** Number of distinct claimed output paths. */
export function getClaimedPathCount(): number {
  return pathHistory.size;
}

/** Iterate claimed paths without copying the registry's keys. */
export function getClaimedPaths(): IterableIterator<string> {
  return pathHistory.keys();
}

/** Latest version for one path without allocating a compatibility history array. */
export function getLatestClaimVersion(filePath: string): ClaimVersion | undefined {
  const firstRow = pathHistory.get(filePath);
  if (firstRow === undefined) return undefined;
  return laterClaims.get(filePath)?.at(-1) ?? firstClaims.version(firstRow);
}

/** Iterate only the paths with multiple recorded versions. */
export function* getCollidingPathHistories(): Generator<[string, readonly ClaimVersion[]]> {
  if (laterClaims.size === 0) return;
  // In claim order, which is the order of the collision report.
  for (const [filePath, firstRow] of pathHistory) {
    if (laterClaims.has(filePath)) yield [filePath, versionsOf(filePath, firstRow)];
  }
}

/** Read-only count for the retained path-shape index. */
export function getOutputShapeDirCount(): number {
  return claimedOutputDescendants.size;
}

/**
 * Read-only view of collisions accumulated since the last {@link reset},
 * derived from {@link pathHistory}. Each adjacent pair of versions for a
 * path is one collision record.
 *
 * Paths covered by a {@link declareSharedPath} declaration are EXCLUDED
 * from the result: their multi-version history is intentional, not a
 * collision. Kept for backward compatibility with the legacy console-summary
 * code path; new analysis should walk {@link getCollidingPathHistories} directly and
 * apply its own filtering.
 */
export function getCollisions(): readonly CollisionRecord[] {
  const records: CollisionRecord[] = [];
  for (const [claimPath, versions] of getCollidingPathHistories()) {
    if (findSharedPathDeclaration(claimPath)) continue;
    for (let i = 1; i < versions.length; i += 1) {
      const prev = versions[i - 1];
      const curr = versions[i];
      records.push({
        path: claimPath,
        first: { plugin: prev.plugin, callSite: prev.callSite, contentHash: prev.contentHash },
        attempted: { plugin: curr.plugin, callSite: curr.callSite, contentHash: curr.contentHash },
      });
    }
  }
  return records;
}

/** Read-only view of shared-path declarations active in the current process. */
export function getSharedPathDeclarations(): readonly SharedPathDeclaration[] {
  return sharedPathDeclarations;
}

/**
 * Configure where each unique-by-hash content gets dumped to disk during
 * `claim()`. Pass `null` to disable dumping (the default — keeps unit tests
 * and ad-hoc local builds from creating extra files). The lifecycle plugin
 * sets this from `WRITE_COLLISION_DUMP=1` + the project's dist directory.
 */
export function configureDumpDir(dir: string | null): void {
  dumpContentDir = dir;
  dumpDirMkdirDone = false;
}

/** Inspect the dump directory currently configured. Returns `null` when disabled. */
export function getDumpDir(): string | null {
  return dumpContentDir;
}

/**
 * Walk the dump directory and delete every `<hash>.html` file whose hash is
 * NOT referenced by a colliding path. After a typical build, this prunes
 * the dump from "every unique-by-hash content seen during the build"
 * (potentially gigabytes) down to "only the content of paths that actually
 * collided" (typically tens of MB). The lifecycle plugin invokes this after
 * writing the JSON report.
 */
export function pruneDumpToCollidingHashes(): { kept: number; removed: number } {
  if (!dumpContentDir) return { kept: 0, removed: 0 };

  const keepHashes = new Set<string>();
  for (const [, versions] of getCollidingPathHistories()) {
    for (const v of versions) keepHashes.add(v.contentHash);
  }

  let kept = 0;
  let removed = 0;
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dumpContentDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { kept: 0, removed: 0 };
    throw err;
  }

  for (const entry of entries) {
    if (!entry.endsWith('.html')) continue;
    const hash = entry.slice(0, -'.html'.length);
    if (keepHashes.has(hash)) {
      kept += 1;
    } else {
      try {
        fs.unlinkSync(path.join(dumpContentDir, entry));
        removed += 1;
      } catch {
        // ignore — diagnostic only
      }
    }
  }

  return { kept, removed };
}

/** Test-only override for {@link currentMode}. Pass `null` to revert to env. */
export function setModeForTest(mode: CollisionMode | null): void {
  modeOverride = mode;
}

/** Test-only: reset declarations as well. Production code must not call this. */
export function clearDeclarationsForTest(): void {
  sharedPathDeclarations.length = 0;
}
