// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildVersionedBootstrap } from '../../build-plugins/versionedCdnAssetsPlugin';
import {
  BOOTSTRAP_KEY,
  brokenLeafImports,
  commitRelation,
  COMPLETE_MARKER_KEY,
  decideDeployUi,
  FAST_PUBLISHER,
  guardDeployStage,
  HOLD_IN_DOUBT_MS,
  lostPageClasses,
  parseBootstrap,
  previousKeys,
  recordKey,
  resolveRouteChunks,
  stableLeafImports,
  START_MARKER_KEY,
  STYLESHEET_KEY,
  SWAP_KEY,
  SWAP_WAIT_MS,
  swapUi,
} from '../../scripts/ci/ui-release-swap.mjs';

const CDN = 'https://cdn.frontaliereticino.ch';
// main is A, then B, then C.
const [A, B, C] = ['a', 'b', 'c'].map((letter) => letter.repeat(40));
const isAncestor = (base: string, head: string) => base < head;
const DEPLOY_ID = '1798000000000';
const FAST_ID = '1798000600000';

const bootstrap = (id: string, sourceSha = '', publisher = '') =>
  buildVersionedBootstrap(CDN, id, { modules: ['App.js'], routeChunks: ['App.js', 'JobBoard.js'] }, { sourceSha, publisher });
const deployed = (sha = A, id = DEPLOY_ID) => bootstrap(id, sha);
const fast = (sha = B, id = FAST_ID) => bootstrap(id, sha, FAST_PUBLISHER);

/** Bucket in memory with a clock; `onWrite` may fail a PUT or act as the other publisher. */
function world(objects: Record<string, string>, onWrite: (key: string, content: string) => void = () => {}) {
  const bucket = new Map(Object.entries(objects));
  const writes: string[] = [];
  let time = Number(FAST_ID);
  return {
    bucket,
    writes,
    advance: (ms: number) => { time += ms; },
    now: () => time,
    sleep: async (ms: number) => { time += ms; },
    log: () => {},
    store: {
      read: (key: string) => bucket.get(key) ?? '',
      write: (key: string, content: string) => { onWrite(key, content); writes.push(key); bucket.set(key, content); },
      remove: (key: string) => { bucket.delete(key); },
    },
  };
}

const temporary: string[] = [];
afterEach(() => { for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function stage(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ui-swap-test-'));
  temporary.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

const idle = { [START_MARKER_KEY]: '1', [COMPLETE_MARKER_KEY]: '1' };
const record = (leaves: Record<string, string[]> = {}) => JSON.stringify({ leaves });

describe('bootstrap', () => {
  it('reads back what the build wrote', () => {
    expect(parseBootstrap(fast())).toEqual({ releaseId: FAST_ID, sourceSha: B, fast: true, routeChunks: ['App.js', 'JobBoard.js'] });
    expect(parseBootstrap(deployed())).toMatchObject({ releaseId: DEPLOY_ID, sourceSha: A, fast: false });
    expect(parseBootstrap(bootstrap(DEPLOY_ID))).toMatchObject({ sourceSha: null, fast: false });
    expect(parseBootstrap('import "./App.js";')).toBeNull();
    expect(parseBootstrap('')).toBeNull();
  });

  it('adds nothing to a build that does not know its commit', () => {
    expect(bootstrap(DEPLOY_ID)).not.toMatch(/SOURCE_SHA|PUBLISHER/);
  });

  it('takes the route chunks of the live pages, and stops when the build lacks one', () => {
    const hasAsset = (name: string) => name !== 'Gone.js';
    expect(resolveRouteChunks({ live: ['JobBoard.js'], bundle: ['App.js'], hasAsset })).toEqual(['App.js', 'JobBoard.js']);
    expect(() => resolveRouteChunks({ live: ['Gone.js'], bundle: [], hasAsset })).toThrow(/Gone\.js/);
    expect(() => resolveRouteChunks({ live: [], bundle: ['App.js'], hasAsset })).toThrow(/no readable route chunk list/);
    expect(() => resolveRouteChunks({ live: null, bundle: ['App.js'], hasAsset })).toThrow(/no readable route chunk list/);
  });
});

describe('which commit is newer', () => {
  it('separates containing, older and unknown', () => {
    expect(commitRelation(A, B, isAncestor)).toBe('contains');
    expect(commitRelation(A, A, isAncestor)).toBe('contains');
    expect(commitRelation(B, A, isAncestor)).toBe('older');
    expect(commitRelation(A, B, () => false)).toBe('unknown');
    expect(commitRelation(A, B, () => { throw new Error('offline'); })).toBe('unknown');
    expect(commitRelation(null, B, isAncestor)).toBe('unknown');
    expect(commitRelation(A, 'main', isAncestor)).toBe('unknown');
  });

  it('defers to a fast release of unknown order for a day, not forever', () => {
    const live = parseBootstrap(fast());
    const after = (ms: number) => String(Number(FAST_ID) + ms);
    expect(decideDeployUi({ live, relation: 'unknown', buildId: after(HOLD_IN_DOUBT_MS - 1) }).action).toBe('hold');
    expect(decideDeployUi({ live, relation: 'unknown', buildId: after(HOLD_IN_DOUBT_MS) }).action).toBe('publish');
    expect(decideDeployUi({ live, relation: 'older', buildId: after(HOLD_IN_DOUBT_MS) }).action).toBe('hold');
  });
});

describe('the full deploy', () => {
  const own = { 'index-entry.js': deployed(A), 'index.css': 'deploy css', 'registry.js': 'const p=[];export{p as ARTICLES}' };
  const guard = (assetsDir: string, w: ReturnType<typeof world>, fallbackSha?: string) =>
    guardDeployStage({ store: w.store, assetsDir, fallbackSha, isAncestor, now: w.now, sleep: w.sleep, log: w.log });
  const pair = (dir: string) => ['index-entry.js', 'index.css'].map((name) => readFileSync(path.join(dir, name), 'utf8'));
  const liveFast = { [BOOTSTRAP_KEY]: fast(B), [STYLESHEET_KEY]: 'fast css', [recordKey(FAST_ID)]: record({ 'registry.js': ['ARTICLES'] }) };

  it('keeps a newer fast release live, as a pair', async () => {
    const dir = stage(own);
    const w = world(liveFast);
    expect((await guard(dir, w)).action).toBe('hold');
    expect(pair(dir)).toEqual([fast(B), 'fast css']);
    expect(w.writes).toEqual([]);
  });

  it('publishes its own pair in every other case', async () => {
    const cases: Array<[string, Record<string, string>, Record<string, string>]> = [
      ['last full deploy live', own, { [BOOTSTRAP_KEY]: deployed(B), [STYLESHEET_KEY]: 'x' }],
      ['fast release contained', { ...own, 'index-entry.js': deployed(C) }, liveFast],
      ['nothing live', own, {}],
      ['live bootstrap from before this check', own, { [BOOTSTRAP_KEY]: bootstrap(DEPLOY_ID), [STYLESHEET_KEY]: 'x' }],
      ['live stylesheet missing', own, { ...liveFast, [STYLESHEET_KEY]: '' }],
      ['registry without the export the live release imports', { ...own, 'registry.js': 'export default 1;' }, liveFast],
    ];
    for (const [name, files, objects] of cases) {
      const dir = stage(files);
      expect((await guard(dir, world(objects))).action, name).toBe('publish');
      expect(pair(dir), name).toEqual([files['index-entry.js'], 'deploy css']);
    }
  });

  it('leaves its own pair in place when the bucket cannot be read', async () => {
    const dir = stage(own);
    const w = world(liveFast);
    await expect(guard(dir, { ...w, store: { ...w.store, read: () => { throw new Error('timeout'); } } })).rejects.toThrow('timeout');
    await expect(guard(dir, world({ ...liveFast, [recordKey(FAST_ID)]: '' }))).rejects.toThrow();
    expect(pair(dir)).toEqual([own['index-entry.js'], 'deploy css']);
  });

  it('uses the commit of the source run when its payload predates the source line', async () => {
    const dir = stage({ ...own, 'index-entry.js': bootstrap(DEPLOY_ID) });
    expect((await guard(dir, world(liveFast), C)).action).toBe('publish');
    expect((await guard(dir, world(liveFast), A)).action).toBe('hold');
  });

  it('waits for a running swap, ignores one that died, and never waits past the bound', async () => {
    const announced = (age: number) => ({ [SWAP_KEY]: JSON.stringify({ releaseId: FAST_ID, startedAt: Number(FAST_ID) - age }) });
    const running = world({ [BOOTSTRAP_KEY]: deployed(A), ...announced(0) });
    const sleep = async (ms: number) => {
      running.advance(ms);
      if (running.now() - Number(FAST_ID) < 30_000) return;
      for (const [key, value] of Object.entries(liveFast)) running.bucket.set(key, value);
      running.bucket.delete(SWAP_KEY);
    };
    expect((await guard(stage(own), { ...running, sleep })).action).toBe('hold');

    const dead = world({ [BOOTSTRAP_KEY]: deployed(A), ...announced(11 * 60_000) });
    await guard(stage(own), dead);
    expect(dead.now()).toBe(Number(FAST_ID));

    const stuck = world({ [BOOTSTRAP_KEY]: deployed(A), ...announced(0) });
    await guard(stage(own), stuck);
    expect(stuck.now() - Number(FAST_ID)).toBe(SWAP_WAIT_MS);
  });
});

describe('the swap', () => {
  const live = { ...idle, [BOOTSTRAP_KEY]: deployed(A), [STYLESHEET_KEY]: 'old css' };
  const next = { bootstrap: fast(B), stylesheet: 'new css' };
  const swap = (w: ReturnType<typeof world>, extra = {}) =>
    swapUi({ store: w.store, releaseId: FAST_ID, next, check: () => {}, savePrevious: true, now: w.now, sleep: w.sleep, log: w.log, ...extra });

  it('keeps a rollback copy, writes the stylesheet before the bootstrap and withdraws its announcement', async () => {
    const w = world(live);
    await swap(w);
    const saved = previousKeys(FAST_ID);
    expect(w.writes).toEqual([SWAP_KEY, saved.stylesheet, saved.bootstrap, STYLESHEET_KEY, BOOTSTRAP_KEY]);
    expect([w.bucket.get(saved.bootstrap), w.bucket.get(saved.stylesheet)]).toEqual([deployed(A), 'old css']);
    expect([w.bucket.get(BOOTSTRAP_KEY), w.bucket.get(STYLESHEET_KEY)]).toEqual([next.bootstrap, 'new css']);
    expect(w.bucket.has(SWAP_KEY)).toBe(false);
  });

  it('touches nothing while a deploy is publishing, even one that starts after the announcement', async () => {
    const open = { ...live, [START_MARKER_KEY]: '2' };
    const w = world(open);
    await expect(swap(w)).rejects.toThrow(/full deploy is publishing/);
    expect(w.writes).toEqual([SWAP_KEY]);
    expect(Object.fromEntries(w.bucket)).toEqual(open);

    const racing = world(live, (key) => { if (key === SWAP_KEY) racing.bucket.set(START_MARKER_KEY, '2'); });
    await expect(swap(racing)).rejects.toThrow(/full deploy is publishing/);
    expect(racing.bucket.get(BOOTSTRAP_KEY)).toBe(deployed(A));

    await expect(swap(world({ ...live, [START_MARKER_KEY]: '', [COMPLETE_MARKER_KEY]: '' }))).rejects.toThrow(/full deploy is publishing/);
  });

  it('can wait for the deploy to finish, as the rollback does', async () => {
    const w = world({ ...live, [START_MARKER_KEY]: '2' });
    const sleep = async (ms: number) => { w.advance(ms); w.bucket.set(COMPLETE_MARKER_KEY, '2'); };
    await swap(w, { windowWaitMs: 60_000, sleep });
    expect(w.bucket.get(BOOTSTRAP_KEY)).toBe(next.bootstrap);
  });

  it('stops before writing when the live pair is not the expected one', async () => {
    const w = world(live);
    await expect(swap(w, { check: () => { throw new Error('changed'); } })).rejects.toThrow('changed');
    expect(w.writes).toEqual([SWAP_KEY]);
    expect(w.bucket.has(SWAP_KEY)).toBe(false);
  });

  it('puts the previous pair back when a write fails or lands wrong', async () => {
    let failed = false;
    const failing = world(live, (key) => {
      if (key === BOOTSTRAP_KEY && !failed) { failed = true; throw new Error('PUT failed'); }
    });
    await expect(swap(failing)).rejects.toThrow('PUT failed (previous interface restored)');
    expect([failing.bucket.get(BOOTSTRAP_KEY), failing.bucket.get(STYLESHEET_KEY)]).toEqual([deployed(A), 'old css']);
    expect(failing.bucket.has(SWAP_KEY)).toBe(false);
  });

  it('still has time to restore both files when every call takes its maximum', async () => {
    const elapsed = () => w.now() - Number(FAST_ID);
    const w = world(live, (key, content) => {
      if (content === next.stylesheet) w.advance(149_000 - elapsed());
      else if (key.startsWith('assets/')) w.advance(45_000);
    });
    let landedWrong = false;
    const store = {
      ...w.store,
      write: (key: string, content: string) => {
        w.store.write(key, content);
        if (content === next.bootstrap) { landedWrong = true; w.bucket.set(key, 'torn'); }
      },
      read: (key: string) => { if (landedWrong) w.advance(25_000); return w.store.read(key); },
    };
    await expect(swap({ ...w, store })).rejects.toThrow('previous interface restored');
    expect([w.bucket.get(BOOTSTRAP_KEY), w.bucket.get(STYLESHEET_KEY)]).toEqual([deployed(A), 'old css']);
    expect(elapsed()).toBeLessThan(SWAP_WAIT_MS);
  });

  it('starts no write once the deploy may have stopped waiting', async () => {
    const slow = world(live, (key) => { if (key === STYLESHEET_KEY) slow.advance(SWAP_WAIT_MS); });
    await expect(swap(slow)).rejects.toThrow(/NOT restored/);
    expect(slow.writes.filter((key) => key === STYLESHEET_KEY)).toHaveLength(1);
    expect(slow.writes).not.toContain(BOOTSTRAP_KEY);
  });
});

describe('what the live pages and registries still need', () => {
  it('collects the names a release imports from the registries, and finds the ones a deploy drops', () => {
    const leaves = stableLeafImports(new Map([
      ['a.js', 'import { ARTICLES as x } from "../../registry.js";\nimport { t } from "./b.js";'],
      ['b.js', 'import y, { other } from "../../registry.js";\nconst l=()=>import("../../uno.it.js");\nexport { y as t };'],
    ]), FAST_ID);
    expect(leaves).toEqual({ 'registry.js': ['ARTICLES', 'default', 'other'] });
    expect(brokenLeafImports(leaves, stage({ 'registry.js': 'const a=1,b=2;export{a as ARTICLES,b as default}' }))).toEqual(['registry.js#other']);
    expect(brokenLeafImports(leaves, stage({}))).toEqual([]);
  });

  it('names only the dropped classes a page really uses', () => {
    const liveCss = '.flex{display:flex}.md\\:w-1\\/2{width:50%}.\\32xl\\:p-4{padding:1rem}.noise{top:.5em}';
    const pages = ['<div class="flex md:w-1/2 2xl:p-4 unknown">'];
    expect(lostPageClasses({ liveCss, nextCss: '.flex{display:flex}', pages })).toEqual(['2xl:p-4', 'md:w-1/2']);
    expect(lostPageClasses({ liveCss, nextCss: liveCss, pages })).toEqual([]);
    expect(lostPageClasses({ liveCss, nextCss: '.flex{}', pages: ['<p class="flex">'] })).toEqual([]);
  });
});
