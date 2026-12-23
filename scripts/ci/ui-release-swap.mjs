/**
 * ui-release-swap.mjs: who may replace the live interface, and how.
 *
 * Two publishers write the pair every page loads, `assets/index-entry.js` (the
 * bootstrap) and `assets/index.css`: the full deploy
 * (scripts/lib/deploy-it-pages-prep.sh) and the fast UI publish
 * (.github/workflows/ui-fast-publish.yml). This module holds the rules that keep
 * one from undoing the other. It does no I/O of its own: `store` is the bucket,
 * so the tests run the whole protocol in memory.
 *
 * ORDER. The bootstrap names the commit it was built from. A publisher may
 * replace it only with a commit that contains the live one.
 *
 * EXCLUSION, without a shared lock. Each side announces itself, then looks for
 * the other, so at least one of the two always sees the other:
 *   - the deploy writes cdn-publish-start-id.txt, then reads SWAP_KEY, and waits
 *     while a swap is running;
 *   - the swap writes SWAP_KEY, then reads the start/complete markers, and
 *     withdraws when they differ (a deploy is publishing).
 * The wait is safe to bound because a swap starts no write after
 * SWAP_RESTORE_DEADLINE_MS, and SWAP_WAIT_MS outlasts the last one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { CDN_ASSETS_BASE, parseModuleLinks } from './cdn-chunk-graph.mjs';

export const FAST_PUBLISHER = 'ui-fast-publish';
export const BOOTSTRAP_KEY = 'assets/index-entry.js';
export const STYLESHEET_KEY = 'assets/index.css';
export const START_MARKER_KEY = 'cdn-publish-start-id.txt';
export const COMPLETE_MARKER_KEY = 'cdn-publish-complete-id.txt';
/** Outside assets/, the only prefix the R2 janitor scans. */
const STATE_PREFIX = 'ui-fast-publish';
export const SWAP_KEY = `${STATE_PREFIX}/swap.json`;
export const recordKey = (releaseId) => `${STATE_PREFIX}/releases/${releaseId}.json`;
export const previousKeys = (releaseId) => ({
  bootstrap: `${STATE_PREFIX}/previous/${releaseId}/index-entry.js`,
  stylesheet: `${STATE_PREFIX}/previous/${releaseId}/index.css`,
});

/** One PUT of the swap may take this long (enforced by the store). */
export const SWAP_PUT_TIMEOUT_MS = 45_000;
const SWAP_WRITE_DEADLINE_MS = 150_000;
/**
 * The slowest failing swap starts restoring at 245 s (last PUT started at 150,
 * then two reads of 25), so its second PUT starts by 290 and ends by 335.
 */
const SWAP_RESTORE_DEADLINE_MS = 300_000;
export const SWAP_WAIT_MS = 360_000;
/** An announcement older than this belongs to a run that died. */
const SWAP_STALE_MS = 600_000;
/** How long a deploy defers to a fast release whose order it cannot establish. */
export const HOLD_IN_DOUBT_MS = 24 * 60 * 60_000;

const SHA_RX = /^[0-9a-f]{40}$/;

/** Fields of a bootstrap written by buildVersionedBootstrap; null when it is not one. */
export function parseBootstrap(source) {
  const text = String(source ?? '');
  const releaseId = /^const FRONTALIERE_RELEASE_ID="(\d{1,20})";$/m.exec(text)?.[1];
  if (!releaseId || !text.includes('FRONTALIERE_VERSIONED_CDN_BOOTSTRAP')) return null;
  let routeChunks = null;
  try {
    const parsed = JSON.parse(/^const FRONTALIERE_ROUTE_CHUNKS=(\[.*\]);$/m.exec(text)?.[1] ?? 'null');
    if (Array.isArray(parsed) && parsed.every((name) => typeof name === 'string')) routeChunks = parsed;
  } catch { /* routeChunks stays null: the caller decides */ }
  return {
    releaseId,
    sourceSha: /^ \* FRONTALIERE_SOURCE_SHA: ([0-9a-f]{40})$/m.exec(text)?.[1] ?? null,
    fast: new RegExp(`^ \\* FRONTALIERE_PUBLISHER: ${FAST_PUBLISHER}$`, 'm').test(text),
    routeChunks,
  };
}

/**
 * Route chunks the new bootstrap may preload. Pages name them in a meta tag, and
 * those pages come from the full deploy, so its list (in the live bootstrap) is
 * the right one. A name the new build does not have means the pages and the
 * build disagree: that change needs the full deploy.
 */
export function resolveRouteChunks({ live, bundle, hasAsset }) {
  if (!live?.length) throw new Error('the live bootstrap has no readable route chunk list');
  const chunks = [...new Set([...live, ...bundle])].sort();
  const missing = chunks.filter((name) => !hasAsset(name));
  if (missing.length) {
    throw new Error(`route chunk(s) named by the live pages are not in this build: ${missing.join(', ')}. Use the full deploy`);
  }
  return chunks;
}

/**
 * 'contains' when `head` contains `base`, 'older' when `head` is a strict
 * ancestor of `base`, 'unknown' when neither can be shown. `isAncestor(a, b)` may throw.
 */
export function commitRelation(base, head, isAncestor) {
  if (!SHA_RX.test(base ?? '') || !SHA_RX.test(head ?? '')) return 'unknown';
  if (base === head) return 'contains';
  try {
    if (isAncestor(base, head)) return 'contains';
    return isAncestor(head, base) ? 'older' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * What the full deploy does with its own bootstrap and stylesheet.
 *
 * No fast release live: publish, exactly as before fast releases existed.
 * Order unknown: hold, because the live pair is known to work, but only for a
 * day. After that the deploy is certainly newer, and a rewritten history or a
 * git outage must not freeze the interface.
 */
export function decideDeployUi({ live, relation, buildId }) {
  if (!live?.fast) return { action: 'publish', reason: 'no fast UI release is live' };
  if (relation === 'contains') return { action: 'publish', reason: `this build contains the live release ${live.releaseId}` };
  if (relation === 'older') return { action: 'hold', reason: `this build is older than the live release ${live.releaseId}` };
  return Number(buildId) - Number(live.releaseId) < HOLD_IN_DOUBT_MS
    ? { action: 'hold', reason: `cannot tell whether this build contains the live release ${live.releaseId}` }
    : { action: 'publish', reason: `the live release ${live.releaseId} is more than a day older than this build` };
}

/** Names a release imports from the article registries, which a deploy overwrites in place. */
export function stableLeafImports(sources, releaseId) {
  const leaves = {};
  for (const [name, source] of sources) {
    if (!/\.m?js$/.test(name)) continue;
    const { imports } = parseModuleLinks(source, new URL(`releases/${releaseId}/${name}`, CDN_ASSETS_BASE).href);
    for (const { url, names } of imports) {
      const leaf = url.slice(CDN_ASSETS_BASE.length);
      if (leaf.includes('/') || !names.length) continue;
      leaves[leaf] = [...new Set([...(leaves[leaf] ?? []), ...names])].sort();
    }
  }
  return leaves;
}

/** Imports of `leaves` that the copies in `assetsDir` do not export. Files absent there are not overwritten. */
export function brokenLeafImports(leaves, assetsDir) {
  return Object.entries(leaves).flatMap(([leaf, names]) => {
    const file = path.join(assetsDir, leaf);
    if (!fs.existsSync(file)) return [];
    const { exports, exportAll } = parseModuleLinks(fs.readFileSync(file, 'utf8'), new URL(leaf, CDN_ASSETS_BASE).href);
    return exportAll.length ? [] : names.filter((name) => !exports.includes(name)).map((name) => `${leaf}#${name}`);
  });
}

async function waitForSwap({ store, now, sleep, log }) {
  const deadline = now() + SWAP_WAIT_MS;
  for (;;) {
    const raw = store.read(SWAP_KEY).trim();
    if (!raw) return;
    let startedAt = NaN;
    try { startedAt = Number(JSON.parse(raw).startedAt); } catch { /* a torn announcement still deserves the wait */ }
    if (now() - startedAt > SWAP_STALE_MS) return;
    if (now() >= deadline) return;
    log('a fast UI swap is running: waiting for it to finish');
    await sleep(10_000);
  }
}

/**
 * Run by the full deploy after its start marker, before any asset upload. When a
 * newer fast release is live, the live pair replaces the one in the stage: the
 * rest of the publish then finds nothing to change, and the purge ledger records
 * the bytes that are really served.
 *
 * Every failure ends in 'publish'. The deploy's own pair is complete and works
 * with the assets uploaded next to it, so the worst case is an older interface
 * until the next publish, never a missing one.
 */
export async function guardDeployStage({ store, assetsDir, fallbackSha, isAncestor, now, sleep, log }) {
  const bootstrapFile = path.join(assetsDir, 'index-entry.js');
  const stylesheetFile = path.join(assetsDir, 'index.css');
  const own = fs.existsSync(bootstrapFile) && fs.existsSync(stylesheetFile)
    ? parseBootstrap(fs.readFileSync(bootstrapFile, 'utf8')) : null;
  if (!own) return { action: 'publish', reason: 'the stage has no versioned bootstrap' };
  await waitForSwap({ store, now, sleep, log });
  const liveBootstrap = store.read(BOOTSTRAP_KEY);
  const live = parseBootstrap(liveBootstrap);
  const relation = live?.fast ? commitRelation(live.sourceSha, own.sourceSha ?? fallbackSha, isAncestor) : null;
  const decision = decideDeployUi({ live, relation, buildId: own.releaseId });
  if (decision.action === 'publish') return decision;

  const stylesheet = store.read(STYLESHEET_KEY);
  if (!stylesheet) return { action: 'publish', reason: 'the live stylesheet is empty' };
  const { leaves } = JSON.parse(store.read(recordKey(live.releaseId)));
  const broken = brokenLeafImports(leaves, assetsDir);
  if (broken.length) {
    return { action: 'publish', reason: `the live release ${live.releaseId} would not link with this deploy's article registries (${broken.join(', ')})` };
  }
  for (const [file, content] of [[stylesheetFile, stylesheet], [bootstrapFile, liveBootstrap]]) {
    fs.writeFileSync(`${file}.live`, content);
    fs.renameSync(`${file}.live`, file);
  }
  return decision;
}

/**
 * Replace the live pair. `check(live)` throws when the pair about to be replaced
 * is not the expected one. The stylesheet goes first, as in the full deploy. On
 * any failure after the first write the previous pair is put back.
 */
export async function swapUi({ store, releaseId, next, check, savePrevious = false, windowWaitMs = 0, now, sleep, log }) {
  const windowDeadline = now() + windowWaitMs;
  let startedAt;
  for (;;) {
    startedAt = now();
    store.write(SWAP_KEY, JSON.stringify({ releaseId, startedAt }));
    let open = true;
    try {
      const start = store.read(START_MARKER_KEY).trim();
      open = !start || start !== store.read(COMPLETE_MARKER_KEY).trim();
    } finally {
      if (open) store.remove(SWAP_KEY);
    }
    if (!open) break;
    if (now() >= windowDeadline) throw new Error('a full deploy is publishing to the CDN (or died while publishing): nothing was changed');
    log('a full deploy is publishing to the CDN: waiting for it to finish');
    await sleep(30_000);
  }

  let previous = null;
  const put = (key, content, deadline) => {
    if (now() - startedAt > deadline) throw new Error(`no time left to write ${key} safely`);
    store.write(key, content);
  };
  try {
    const live = { bootstrap: store.read(BOOTSTRAP_KEY), stylesheet: store.read(STYLESHEET_KEY) };
    if (!live.bootstrap || !live.stylesheet) throw new Error('could not read the live bootstrap and stylesheet');
    check(live);
    if (savePrevious) {
      const keys = previousKeys(releaseId);
      put(keys.stylesheet, live.stylesheet, SWAP_WRITE_DEADLINE_MS);
      put(keys.bootstrap, live.bootstrap, SWAP_WRITE_DEADLINE_MS);
      if (store.read(keys.bootstrap) !== live.bootstrap || store.read(keys.stylesheet) !== live.stylesheet) {
        throw new Error('the rollback copy does not match the live pair');
      }
    }
    previous = live;
    put(STYLESHEET_KEY, next.stylesheet, SWAP_WRITE_DEADLINE_MS);
    put(BOOTSTRAP_KEY, next.bootstrap, SWAP_WRITE_DEADLINE_MS);
    if (store.read(STYLESHEET_KEY) !== next.stylesheet || store.read(BOOTSTRAP_KEY) !== next.bootstrap) {
      throw new Error('the bucket does not hold the pair that was written');
    }
  } catch (error) {
    if (previous) {
      try {
        put(BOOTSTRAP_KEY, previous.bootstrap, SWAP_RESTORE_DEADLINE_MS);
        put(STYLESHEET_KEY, previous.stylesheet, SWAP_RESTORE_DEADLINE_MS);
        error.message += ' (previous interface restored)';
      } catch (restoreError) {
        error.message += ` (the previous interface was NOT restored: ${restoreError.message})`;
      }
    }
    throw error;
  } finally {
    try {
      store.remove(SWAP_KEY);
    } catch (error) {
      log(`could not remove ${SWAP_KEY}: the next deploy ignores it after 10 minutes (${error.message})`);
    }
  }
}

/** Class names with a rule in `css`. Fractions like `.5em` also match, harmlessly: no element carries them. */
function cssClasses(css) {
  const names = new Set();
  for (const [, raw] of css.matchAll(/\.((?:\\[0-9a-fA-F]{1,6} ?|\\.|[\w-])+)/g)) {
    names.add(raw.replace(/\\(?:([0-9a-fA-F]{1,6}) ?|(.))/g, (_all, hex, char) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : char)));
  }
  return names;
}

/**
 * Classes used by published pages that would lose their rule. The pages stay
 * those of the last full deploy, while the new stylesheet only has the classes
 * found in the new sources.
 */
export function lostPageClasses({ liveCss, nextCss, pages }) {
  const next = cssClasses(nextCss);
  const dropped = new Set([...cssClasses(liveCss)].filter((name) => !next.has(name)));
  const lost = new Set();
  for (const html of pages) {
    for (const [, value] of html.matchAll(/\sclass="([^"]*)"/g)) {
      for (const name of value.replaceAll('&gt;', '>').replaceAll('&lt;', '<').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&').split(/\s+/)) {
        if (dropped.has(name)) lost.add(name);
      }
    }
  }
  return [...lost].sort();
}
