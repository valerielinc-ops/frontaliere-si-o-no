import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
 claim,
 hashContent,
 recordFinalOutputManifestFingerprint,
 getDeployManifestHash,
 declareSharedPath,
 reset,
 getCollisions,
 getPathHistory,
 getLatestClaimVersion,
 getCollidingPathHistories,
 getOutputShapeDirCount,
 configureDumpDir,
 pruneDumpToCollidingHashes,
 setModeForTest,
 clearDeclarationsForTest,
 reserveJobAliasRedirectDir,
 reserveRetainedJobBridgeDir,
 claimRetainedJobBridgeOutput,
 hasJobAliasRedirectReservations,
 isJobAliasRedirectPath,
 hasClaimedPath,
 hasClaimedOrReservedPath,
 isRetainedJobBridgeOutputPath,
 getClaimingPlugin,
 WriteCollisionError,
 DistPathCollisionError,
} from '@/build-plugins/sharedWriteRegistry';

describe('sharedWriteRegistry', () => {
 beforeEach(() => {
 reset();
 clearDeclarationsForTest();
 setModeForTest('throw');
 });

 afterEach(() => {
 setModeForTest(null);
 });

 it('gives back every version whole, whatever the number of paths and the build', () => {
 setModeForTest('report');
 for (const build of ['one', 'two']) {
 reset();
 // More paths than two storage blocks hold.
 const paths = Array.from({ length: 40_000 }, (_, i) => `/dist/${build}-${i}/index.html`);
 const contentOf = (i: number): string => `è${build}${i}`;
 paths.forEach((file, i) => claim(file, i % 2 ? 'odd' : 'even', contentOf(i)));
 // Claimed again in reverse: the report must stay in first-claim order.
 for (const i of [39_999, 16_384, 0]) claim(paths[i], 'later', 'other');

 for (const i of [1, 16_383, 16_385, 32_767, 32_768]) {
 expect(getLatestClaimVersion(paths[i])).toEqual({
 plugin: i % 2 ? 'odd' : 'even',
 callSite: `<lazy:${i % 2 ? 'odd' : 'even'}>`,
 contentHash: hashContent(contentOf(i)),
 size: Buffer.byteLength(contentOf(i)),
 timestamp: expect.any(Number),
 });
 }
 expect([...getCollidingPathHistories()].map(([file, versions]) => [file, versions.map((version) => version.contentHash)]))
 .toEqual([0, 16_384, 39_999].map((i) => [paths[i], [hashContent(contentOf(i)), hashContent('other')]]));
 expect(getLatestClaimVersion(paths[0])?.plugin).toBe('later');
 expect(getPathHistory().size).toBe(paths.length);
 }
 });

 it('first claim of a path returns allow-write', () => {
 const out = claim('/dist/foo/index.html', 'pluginA', '<html>a</html>');
 expect(out).toBe('allow-write');
 });

 it('keeps reserved page outputs absent from collectors and resets the reservation per build', () => {
 const pageDir = path.resolve(os.tmpdir(), 'reserved-job-alias-fixture', 'jobs', 'old-route');
 const indexPath = path.join(pageDir, 'index.html');
 const flatPath = `${pageDir}.html`;

 expect(hasJobAliasRedirectReservations()).toBe(false);
 reserveJobAliasRedirectDir(pageDir);
 expect(hasJobAliasRedirectReservations()).toBe(true);
 expect(isJobAliasRedirectPath(indexPath)).toBe(true);
 expect(isJobAliasRedirectPath(flatPath)).toBe(true);
 expect(isJobAliasRedirectPath(path.relative(process.cwd(), indexPath))).toBe(true);
 expect(isJobAliasRedirectPath(
  `${path.dirname(pageDir)}${path.sep}unused${path.sep}..${path.sep}${path.basename(pageDir)}${path.sep}index.html`,
 )).toBe(true);
 expect(hasClaimedPath(indexPath)).toBe(false);
 expect(hasClaimedOrReservedPath(indexPath)).toBe(true);
 expect(getPathHistory().has(indexPath)).toBe(false);
 expect(claim(indexPath, 'compat-page-writer', '<html>fallback</html>')).toBe('skip-write');
 expect(claim(flatPath, 'compat-page-writer', '<html>fallback</html>')).toBe('skip-write');
 expect(getPathHistory().has(flatPath)).toBe(false);

 const genuinelyClaimedPath = path.join(pageDir, 'current-route', 'index.html');
 expect(claim(genuinelyClaimedPath, 'current-page-writer', '<html>current</html>')).toBe('allow-write');
 expect(hasClaimedPath(genuinelyClaimedPath)).toBe(true);
 expect(hasClaimedOrReservedPath(genuinelyClaimedPath)).toBe(true);

 reset();
 expect(hasJobAliasRedirectReservations()).toBe(false);
 expect(isJobAliasRedirectPath(indexPath)).toBe(false);
 expect(claim(indexPath, 'compat-page-writer', '<html>fallback</html>')).toBe('allow-write');
 });

 it('removes compatibility output that finished before the reservation', () => {
 const fixtureRoot = path.resolve(os.tmpdir(), 'claimed-job-alias-fixture');
 const pageDir = path.join(fixtureRoot, 'jobs', 'old-route');
 const indexPath = path.join(pageDir, 'index.html');
 const flatPath = `${pageDir}.html`;
 try {
  fs.mkdirSync(pageDir, { recursive: true });
  fs.writeFileSync(indexPath, '<html>index</html>');
  fs.writeFileSync(flatPath, '<html>flat</html>');
  claim(indexPath, 'earlier-page-writer', '<html>index</html>');
  reserveJobAliasRedirectDir(pageDir);
  expect(fs.existsSync(indexPath)).toBe(false);
  expect(fs.existsSync(flatPath)).toBe(false);
  expect(claim(indexPath, 'later-page-writer', '<html>page</html>')).toBe('skip-write');
 } finally {
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
 }
 });

 it('lets one planned bridge claim its reservation and blocks later output claims', () => {
 const pageDir = path.resolve(os.tmpdir(), 'retained-job-bridge-fixture', 'jobs', 'old-route');
 const indexPath = path.join(pageDir, 'index.html');
 const flatPath = `${pageDir}.html`;
 reserveRetainedJobBridgeDir(pageDir);

 expect(hasClaimedOrReservedPath(indexPath)).toBe(true);
 expect(hasClaimedOrReservedPath(flatPath)).toBe(true);
 expect(claim(indexPath, 'archive-writer', '<html>archive</html>')).toBe('skip-write');
 expect(claimRetainedJobBridgeOutput(
  indexPath,
  'jobsSeoPagesPlugin',
  '<html>retained bridge</html>',
 )).toBe('allow-write');
 expect(claim(flatPath, 'later-plugin', '<html>later flat output</html>')).toBe('skip-write');
 expect(claimRetainedJobBridgeOutput(
  indexPath,
  'jobsSeoPagesPlugin',
  '<html>second bridge attempt</html>',
 )).toBe('skip-write');
 expect(getPathHistory().get(indexPath)).toHaveLength(1);
 });

 it('isRetainedJobBridgeOutputPath is true only for reserved bridge outputs', () => {
 const pageDir = path.resolve(os.tmpdir(), 'retained-bridge-predicate', 'jobs', 'old-route');
 const otherDir = path.resolve(os.tmpdir(), 'retained-bridge-predicate', 'jobs', 'other');
 expect(isRetainedJobBridgeOutputPath(path.join(pageDir, 'index.html'))).toBe(false);
 reserveRetainedJobBridgeDir(pageDir);
 expect(isRetainedJobBridgeOutputPath(path.join(pageDir, 'index.html'))).toBe(true);
 expect(isRetainedJobBridgeOutputPath(`${pageDir}.html`)).toBe(true);
 expect(isRetainedJobBridgeOutputPath(path.join(otherDir, 'index.html'))).toBe(false);
 expect(isRetainedJobBridgeOutputPath(`${otherDir}.html`)).toBe(false);
 // A plain claim by another writer is not a retained bridge.
 const claimed = path.join(otherDir, 'index.html');
 claim(claimed, 'some-writer', '<html>x</html>');
 expect(hasClaimedPath(claimed)).toBe(true);
 expect(isRetainedJobBridgeOutputPath(claimed)).toBe(false);
 expect(getClaimingPlugin(claimed)).toBe('some-writer');
 expect(getClaimingPlugin(path.join(pageDir, 'nope.html'))).toBeUndefined();
 });

 it('a declared winner gets allow-write even over a prior claim; concurrent writers get skip-write', () => {
 const hub = path.resolve(os.tmpdir(), 'recency-decl-fixture', 'en', 'find-jobs-ticino', 'last-3-days');
 const indexPath = path.join(hub, 'index.html');
 const flatPath = `${hub}.html`;
 try {
  declareSharedPath({
   pattern: /recency-decl-fixture\/en\/find-jobs-ticino\/last-3-days(\/index\.html|\.html)$/,
   winner: 'job-recency-pages',
   reason: 'test fixture',
  });
  // A concurrent writer claimed first with different content.
  expect(claim(indexPath, 'other-writer', '<html>other</html>')).toBe('allow-write');
  expect(claim(indexPath, 'job-recency-pages', '<html>recency</html>')).toBe('allow-write');
  expect(getClaimingPlugin(indexPath)).toBe('job-recency-pages');
  // The flat output is claimed by the winner first, then a concurrent writer is suppressed.
  expect(claim(flatPath, 'job-recency-pages', '<html>recency</html>')).toBe('allow-write');
  expect(claim(flatPath, 'other-writer', '<html>other-2</html>')).toBe('skip-write');
  expect(claim(indexPath, 'other-writer', '<html>other-3</html>')).toBe('skip-write');
  expect(getClaimingPlugin(flatPath)).toBe('job-recency-pages');
 } finally {
  clearDeclarationsForTest();
 }
 });

 it('idempotent re-claim with identical content returns skip-write (no error)', () => {
 claim('/dist/foo/index.html', 'pluginA', '<html>a</html>');
 const out = claim('/dist/foo/index.html', 'pluginA', '<html>a</html>');
 expect(out).toBe('skip-write');
 expect(getCollisions()).toHaveLength(0);
 });

 it('idempotent re-claim across plugins with identical content also returns skip-write', () => {
 // If two plugins independently render the exact same bytes for the same
 // path, that's a non-issue — no race possible, no signal worth surfacing.
 claim('/dist/foo/index.html', 'pluginA', '<html>same</html>');
 const out = claim('/dist/foo/index.html', 'pluginB', '<html>same</html>');
 expect(out).toBe('skip-write');
 expect(getCollisions()).toHaveLength(0);
 });

 it('includes an intentional HTML post-process in deploy hashes without adding a collision', () => {
 const filePath = '/dist/foo/index.html';
 const claimed = '<html>base</html>';
 const claimHash = hashContent(claimed);
 claim(filePath, 'page-emitter', claimed);

 recordFinalOutputManifestFingerprint('pixel-transform-v1');
 expect(getDeployManifestHash(filePath, claimHash))
  .toBe(hashContent(`${claimHash}\0pixel-transform-v1`));
 expect(getDeployManifestHash('/dist/assets/app.js', claimHash)).toBe(claimHash);
 expect(getPathHistory().get(filePath)).toHaveLength(1);
 expect(getCollisions()).toHaveLength(0);

 reset();
 expect(getDeployManifestHash(filePath, claimHash)).toBe(claimHash);
 });

 it('throws WriteCollisionError on cross-plugin same-path different-content in throw mode', () => {
 claim('/dist/foo/index.html', 'pluginA', '<html>a</html>');
 expect(() =>
 claim('/dist/foo/index.html', 'pluginB', '<html>b</html>'),
 ).toThrow(WriteCollisionError);
 });

 it('throws on intra-plugin same-path different-content in throw mode', () => {
 // Two call sites within the SAME plugin writing different content to the
 // same path is just as much a bug as cross-plugin — neither caller knows
 // who is canonical.
 claim('/dist/foo/index.html', 'pluginA', '<html>v1</html>');
 expect(() =>
 claim('/dist/foo/index.html', 'pluginA', '<html>v2</html>'),
 ).toThrow(WriteCollisionError);
 });

 it('error message names both plugins, both call sites, and content hashes', () => {
 claim('/dist/foo/index.html', 'pluginA', '<html>a</html>');
 try {
 claim('/dist/foo/index.html', 'pluginB', '<html>b</html>');
 expect.fail('should have thrown');
 } catch (err) {
 expect(err).toBeInstanceOf(WriteCollisionError);
 const msg = String((err as Error).message);
 expect(msg).toContain('/dist/foo/index.html');
 expect(msg).toContain('pluginA');
 expect(msg).toContain('pluginB');
 expect(msg).toContain('Already claimed by');
 expect(msg).toContain('Now attempted by');
 expect(msg).toContain('Content differs');
 expect(msg).toContain('declareSharedPath');
 }
 });

 it('records collision in report mode and lets the build continue', () => {
 setModeForTest('report');
 claim('/dist/foo/index.html', 'pluginA', '<html>a</html>');
 const out = claim('/dist/foo/index.html', 'pluginB', '<html>b</html>');
 expect(out).toBe('allow-write');
 const collisions = getCollisions();
 expect(collisions).toHaveLength(1);
 expect(collisions[0].path).toBe('/dist/foo/index.html');
 expect(collisions[0].first.plugin).toBe('pluginA');
 expect(collisions[0].attempted.plugin).toBe('pluginB');
 });

 it('declareSharedPath: winner can write, loser is silently skipped', () => {
 declareSharedPath({
 pattern: '/dist/foo/index.html',
 winner: 'pluginA',
 reason: 'pluginA owns the canonical content; pluginB writes a placeholder fallback',
 });
 // Winner first
 expect(claim('/dist/foo/index.html', 'pluginA', '<html>canonical</html>')).toBe('allow-write');
 // Loser tries to write different content — skipped, no collision recorded.
 expect(claim('/dist/foo/index.html', 'pluginB', '<html>fallback</html>')).toBe('skip-write');
 expect(getCollisions()).toHaveLength(0);
 });

 it('declareSharedPath: loser-first then winner replaces the claim', () => {
 declareSharedPath({
 pattern: '/dist/foo/index.html',
 winner: 'pluginA',
 reason: '...',
 });
 // Loser first (e.g. lower-priority plugin runs earlier in plugin order)
 expect(claim('/dist/foo/index.html', 'pluginB', '<html>fallback</html>')).toBe('allow-write');
 // Winner then arrives with different content — overwrites.
 expect(claim('/dist/foo/index.html', 'pluginA', '<html>canonical</html>')).toBe('allow-write');
 expect(getCollisions()).toHaveLength(0);
 });

 it('declareSharedPath: regex pattern matches paths in the family', () => {
 declareSharedPath({
 pattern: /^\/dist\/articoli-frontaliere\/[^/]+\/index\.html$/,
 winner: 'articleEmitter',
 reason: 'article HTML is owned by articleEmitter; staticPagesPlugin writes a fallback',
 });
 claim('/dist/articoli-frontaliere/foo/index.html', 'articleEmitter', '<html>article</html>');
 expect(
 claim('/dist/articoli-frontaliere/foo/index.html', 'staticPagesPlugin', '<html>fallback</html>'),
 ).toBe('skip-write');
 expect(getCollisions()).toHaveLength(0);
 });

 it('reset clears claims and collisions but keeps shared-path declarations', () => {
 declareSharedPath({
 pattern: '/dist/foo/index.html',
 winner: 'pluginA',
 reason: '...',
 });
 setModeForTest('report');
 claim('/dist/foo/index.html', 'pluginA', '<html>a</html>');
 claim('/dist/foo/index.html', 'pluginB', '<html>b</html>'); // skipped (decl)

 claim('/dist/bar/index.html', 'pluginA', '<html>a</html>');
 claim('/dist/bar/index.html', 'pluginB', '<html>b</html>'); // collision recorded
 expect(getCollisions()).toHaveLength(1);

 reset();
 expect(getCollisions()).toHaveLength(0);
 // Declaration survived — pluginB still skipped after reset.
 claim('/dist/foo/index.html', 'pluginA', '<html>a</html>');
 expect(claim('/dist/foo/index.html', 'pluginB', '<html>b</html>')).toBe('skip-write');
 });

 it('different paths never collide', () => {
 claim('/dist/foo/index.html', 'pluginA', '<html>a</html>');
 expect(claim('/dist/bar/index.html', 'pluginA', '<html>b</html>')).toBe('allow-write');
 expect(claim('/dist/baz/index.html', 'pluginB', '<html>c</html>')).toBe('allow-write');
 expect(getCollisions()).toHaveLength(0);
 });

 describe('pathHistory: full version capture for end-of-build analysis', () => {
 it('records every distinct content version for a colliding path', () => {
 setModeForTest('report');
 claim('/dist/foo/index.html', 'pluginA', '<html>v1</html>');
 claim('/dist/foo/index.html', 'pluginB', '<html>v2</html>');
 claim('/dist/foo/index.html', 'pluginC', '<html>v3</html>');
 const history = getPathHistory();
 const versions = history.get('/dist/foo/index.html');
 expect(versions).toBeDefined();
 expect(versions).toHaveLength(3);
 expect(versions![0].plugin).toBe('pluginA');
 expect(versions![1].plugin).toBe('pluginB');
 expect(versions![2].plugin).toBe('pluginC');
 // Each version carries size + a non-negative timestamp.
 for (const v of versions!) {
 expect(v.size).toBeGreaterThan(0);
 expect(v.timestamp).toBeGreaterThanOrEqual(0);
 }
 });

 it('idempotent re-claim does NOT append a duplicate version', () => {
 setModeForTest('report');
 claim('/dist/foo/index.html', 'pluginA', '<html>v1</html>');
 claim('/dist/foo/index.html', 'pluginA', '<html>v1</html>'); // same hash
 const versions = getPathHistory().get('/dist/foo/index.html');
 expect(versions).toHaveLength(1);
 });

 it('returning to an EARLIER hash is still idempotent (no new version, no collision)', () => {
 // Plugin emits v1 → v2 → v1 again. The third claim should be skipped
 // because v1's hash is already in the version array. This prevents
 // oscillation loops from inflating the collision count.
 setModeForTest('report');
 claim('/dist/foo/index.html', 'pluginA', '<html>v1</html>');
 claim('/dist/foo/index.html', 'pluginA', '<html>v2</html>');
 const out = claim('/dist/foo/index.html', 'pluginA', '<html>v1</html>');
 expect(out).toBe('skip-write');
 const versions = getPathHistory().get('/dist/foo/index.html');
 expect(versions).toHaveLength(2);
 });

 it('getCollisions derives adjacent-pair records from the version chain', () => {
 setModeForTest('report');
 claim('/dist/foo/index.html', 'pluginA', '<html>v1</html>');
 claim('/dist/foo/index.html', 'pluginB', '<html>v2</html>');
 claim('/dist/foo/index.html', 'pluginC', '<html>v3</html>');
 const records = getCollisions();
 // 3 versions → 2 adjacent collision pairs.
 expect(records).toHaveLength(2);
 expect(records[0].first.plugin).toBe('pluginA');
 expect(records[0].attempted.plugin).toBe('pluginB');
 expect(records[1].first.plugin).toBe('pluginB');
 expect(records[1].attempted.plugin).toBe('pluginC');
 });
 });

 describe('content dump (dump dir + prune)', () => {
 let tmp: string;
 beforeEach(() => {
 tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'write-collisions-test-'));
 configureDumpDir(tmp);
 setModeForTest('report');
 });
 afterEach(() => {
 configureDumpDir(null);
 fs.rmSync(tmp, { recursive: true, force: true });
 });

 it('writes one file per unique content hash to the dump dir', () => {
 claim('/dist/a/index.html', 'pluginA', '<html>v1</html>');
 claim('/dist/b/index.html', 'pluginB', '<html>v1</html>'); // dedup-by-hash → no extra file
 claim('/dist/c/index.html', 'pluginC', '<html>v2</html>');
 const files = fs.readdirSync(tmp).filter((f) => f.endsWith('.html'));
 expect(files).toHaveLength(2);
 });

 it('pruneDumpToCollidingHashes keeps only hashes referenced by paths with versions ≥ 2', () => {
 // Path A: 1 version (no collision) → its hash will be pruned
 claim('/dist/a/index.html', 'pluginA', '<html>solo</html>');
 // Path B: 2 versions (collision) → both hashes retained
 claim('/dist/b/index.html', 'pluginA', '<html>collide-v1</html>');
 claim('/dist/b/index.html', 'pluginB', '<html>collide-v2</html>');

 const before = fs.readdirSync(tmp).filter((f) => f.endsWith('.html'));
 expect(before).toHaveLength(3);

 const { kept, removed } = pruneDumpToCollidingHashes();
 expect(kept).toBe(2);
 expect(removed).toBe(1);

 const after = fs.readdirSync(tmp).filter((f) => f.endsWith('.html'));
 expect(after).toHaveLength(2);
 });

 it('does nothing when dump dir is null (default)', () => {
 configureDumpDir(null);
 claim('/dist/a/index.html', 'pluginA', '<html>v1</html>');
 // No file would be created anyway since dir is null. Verify prune is a no-op too.
 const result = pruneDumpToCollidingHashes();
 expect(result).toEqual({ kept: 0, removed: 0 });
 });
 });

 describe('path-shape guards', () => {
 it('still rejects a file that becomes a directory for absolute and relative claims', () => {
 const root = path.resolve(os.tmpdir(), 'retained-shape-fixture');
 claim(path.join(root, 'guide.pdf'), 'pluginA', 'pdf');
 expect(() => claim(path.join(root, 'guide.pdf', 'index.html'), 'pluginB', 'html')).toThrow();

 reset();
 const relativeFile = path.join('retained-shape-relative', 'guide.pdf');
 claim(relativeFile, 'pluginA', 'pdf');
 expect(() => claim(path.resolve(relativeFile, 'index.html'), 'pluginB', 'html')).toThrow();
 });

 it('still rejects a directory that becomes a file after reset clears the shape index', () => {
 const root = path.resolve(os.tmpdir(), 'retained-shape-dir-fixture');
 claim(path.join(root, 'guide', 'index.html'), 'pluginA', 'html');
 expect(() => claim(path.join(root, 'guide'), 'pluginB', 'file')).toThrow();
 reset();
 expect(claim(path.join(root, 'guide'), 'pluginB', 'file')).toBe('allow-write');
 });

 it('derives index page directories without retaining a second path per page', () => {
 const root = path.resolve(os.tmpdir(), 'retained-shape-index-fixture');
 claim(path.join(root, 'jobs', 'first', 'index.html'), 'pluginA', 'html');
 const storedDirs = getOutputShapeDirCount();
 const secondIndex = path.join(root, 'jobs', 'second', 'index.html');
 claim(secondIndex, 'pluginA', 'html');
 expect(getOutputShapeDirCount()).toBe(storedDirs);

 let error: unknown;
 try {
 claim(path.join(root, 'jobs', 'second'), 'pluginB', 'file');
 } catch (caught) {
 error = caught;
 }
 expect(error).toBeInstanceOf(DistPathCollisionError);
 expect((error as DistPathCollisionError).blockingPath).toBe(secondIndex);
 expect(() => claim(path.join(root, 'jobs'), 'pluginB', 'file')).toThrow(DistPathCollisionError);

 reset();
 const relativeIndex = path.join('retained-shape-relative-index', 'second', 'index.html');
 const resolvedRelativeIndex = path.resolve(relativeIndex);
 claim(relativeIndex, 'pluginA', 'html');
 let relativeError: unknown;
 try {
 claim(path.dirname(resolvedRelativeIndex), 'pluginB', 'file');
 } catch (caught) {
 relativeError = caught;
 }
 expect(relativeError).toBeInstanceOf(DistPathCollisionError);
 expect((relativeError as DistPathCollisionError).blockingPath).toBe(resolvedRelativeIndex);
 });
 });
});
