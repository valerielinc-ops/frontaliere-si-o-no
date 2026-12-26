#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadManifest } from './incremental-manifest-report.mjs';
import { ARCHIVE_KIND, CARRIED_OID_DIGITS, entryFiles, findLostEntries, loadRetainedList, readFastPages, renderedArchive, treeFiles } from './shard-retained.mjs';
import { collectSourceModuleFiles } from '../../build-plugins/shared/incrementalHtmlReuse.mjs';
import {
  LEGACY_OPTIONAL_KINDS,
  MANIFEST_FORMAT,
  MANIFEST_VERSION,
  PAGE_KINDS,
} from '../../build-plugins/shared/incrementalManifest.mjs';

const SECTION_SHARD_SLUGS = JSON.parse(
  fs.readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../lib/section-shard-slugs.json'),
    'utf8',
  ),
);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// An entry's `hash` covers the page INPUT, not the code that renders it. A
// renderer change with unchanged input (#9788: the OFFERWALL snippet in
// build-plugins/constants.ts) re-rendered every IT job page, but deploy run
// 36112880009 kept the bytes already in the ticino-it shard for all 277'952
// files whose input hash had not moved. So the snapshot also records, per
// kind, the render identity under which EVERY entry of that kind in the
// published tree was last evaluated (`renderFingerprint`). When it differs
// from the current build's, is missing, or the kind metadata moved, every
// entry of the kind is planned as changed; shard_delta_apply_source_tree still
// compares blob ids, so only the files whose bytes really differ are written.
//
// The jobs SEO kinds carry the build-time emitter fingerprint (render source
// graph, render flags, static-shell assets). The other kinds come from
// renderers the build does not fingerprint: their identity is the source graph
// of those renderers, hashed from this checkout (the build and the shard push
// run in the same job), plus the jobs fingerprint, which carries the
// build-time flags and assets shared by every SEO page. Full-content 404
// bridges copy a job or cluster page byte for byte while keying their input on
// that page's manifest hash, so they depend on both renderers. A kind with
// neither source of identity has no fingerprint and is always re-evaluated.
export const RENDERER_ENTRIES_BY_KIND = Object.freeze({
  'related-search-cluster': Object.freeze(['build-plugins/relatedSearchClustersPlugin.ts']),
  'related-search-sitemap': Object.freeze(['build-plugins/relatedSearchClustersPlugin.ts']),
  'cf-hot-404-bridge': Object.freeze([
    'build-plugins/cfHot404BridgePlugin.ts',
    'build-plugins/relatedSearchClustersPlugin.ts',
  ]),
});

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function sourceGraphHash(rootDir, entryFiles) {
  if (!entryFiles.every((file) => fs.existsSync(path.join(rootDir, file)))) return null;
  const records = collectSourceModuleFiles(rootDir, entryFiles).map((file) => ({
    path: file,
    hash: sha256(fs.readFileSync(path.join(rootDir, file))),
  }));
  return sha256(JSON.stringify(records));
}

/**
 * Per-kind render identity of the current build. Missing build-time
 * fingerprint or renderer source ⇒ no entry for the kind ⇒ always re-evaluated.
 */
export function renderFingerprints(manifest, rootDir = REPO_ROOT) {
  const emitter = manifest.data.jobsSeoEmitterFingerprint;
  const fingerprints = {};
  if (!emitter) return fingerprints;
  const graphHashes = new Map();
  for (const kind of PAGE_KINDS) {
    if (emitter[kind]) {
      fingerprints[kind] = emitter[kind];
      continue;
    }
    const entryFiles = RENDERER_ENTRIES_BY_KIND[kind];
    if (!entryFiles) continue;
    const key = entryFiles.join('\n');
    if (!graphHashes.has(key)) graphHashes.set(key, sourceGraphHash(rootDir, entryFiles));
    const sourceGraph = graphHashes.get(key);
    if (!sourceGraph) continue;
    fingerprints[kind] = sha256(JSON.stringify({ kind, sourceGraph, jobsSeoEmitterFingerprint: emitter }));
  }
  return fingerprints;
}

// Only the snapshot footer written by this tool vouches for the published
// bytes. Its `jobsSeoEmitterFingerprint` does not: it is the fingerprint of the
// build that wrote the snapshot, and before `renderFingerprint` existed that
// build kept older bytes for every page whose input hash had not moved. A
// malformed value vouches for nothing, as if absent.
function publishedRenderFingerprint(manifest) {
  const value = manifest.footer?.renderFingerprint;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([kind, fingerprint]) => (
    PAGE_KINDS.includes(kind) && typeof fingerprint === 'string' && fingerprint.length > 0
  )));
}

/** Kinds whose published entries must all be re-evaluated against the payload. */
export function staleRenderKinds(previous, current, currentFingerprints) {
  const published = publishedRenderFingerprint(previous);
  return new Set(PAGE_KINDS.filter((kind) => {
    const before = previous.data.kinds[kind];
    const after = current.data.kinds[kind];
    return !currentFingerprints[kind]
      || published[kind] !== currentFingerprints[kind]
      || before?.templateVersion !== after?.templateVersion
      || before?.sourceVersion !== after?.sourceVersion;
  }));
}

function parseArgs(argv) {
  const args = {};
  for (const arg of argv) {
    if (arg.startsWith('--current=')) args.current = arg.slice('--current='.length);
    else if (arg.startsWith('--previous=')) args.previous = arg.slice('--previous='.length);
    else if (arg.startsWith('--scope=')) args.scope = arg.slice('--scope='.length);
    else if (arg.startsWith('--source-root=')) args.sourceRoot = arg.slice('--source-root='.length);
    else if (arg.startsWith('--out=')) args.out = arg.slice('--out='.length);
    else if (arg.startsWith('--full-rewrite-threshold=')) args.fullRewriteThreshold = arg.slice('--full-rewrite-threshold='.length);
    else if (arg.startsWith('--stage=')) args.stage = arg.slice('--stage='.length);
    else if (arg.startsWith('--fast-pages=')) args.fastPages = arg.slice('--fast-pages='.length);
    else if (arg.startsWith('--archive-changed=')) args.archiveChanged = arg.slice('--archive-changed='.length);
    else if (arg === '--snapshot-only') args.snapshotOnly = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
  }
  return args;
}

function usage() {
  return [
    'Uso: node scripts/ci/shard-manifest-delta.mjs --current=... --previous=... --scope=... --source-root=... --out=...',
    '     aggiungi --full-rewrite-threshold=0.9 per abilitare il fast path quasi totale',
    '     node scripts/ci/shard-manifest-delta.mjs --current=... --scope=... --source-root=... --out=... --snapshot-only',
  ].join('\n');
}

function normalizeScope(scope) {
  return String(scope || '').replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
}

function isSafeManifestPath(pagePath) {
  const segments = pagePath.split('/');
  return pagePath === pagePath.replaceAll('\\', '/')
    && !pagePath.startsWith('/')
    && !pagePath.includes('\0')
    && !segments.includes('..')
    && segments.every((segment, index) => segment.length > 0 || index === segments.length - 1);
}

function sectionScopesForLocale(scope) {
  // The non-IT locale dist is stripped after each section shard is pushed;
  // its build manifest is intentionally the pre-strip corpus.
  if (!['en', 'de', 'fr'].includes(scope)) return [];
  return Object.values(SECTION_SHARD_SLUGS)
    .filter((section) => section && typeof section === 'object')
    .map((section) => section[scope])
    .filter(Boolean)
    .map((slug) => `${scope}/${slug}`);
}

function inScope(pagePath, scope, excludedScopes) {
  if (scope && pagePath !== scope && !pagePath.startsWith(`${scope}/`)) return false;
  return !excludedScopes.some((excludedScope) => (
    pagePath === excludedScope || pagePath.startsWith(`${excludedScope}/`)
  ));
}

function validateManifest(manifest, label) {
  const kinds = manifest?.data?.kinds;
  const countsByKind = manifest?.data?.counts?.byKind;
  if (!manifest?.data || !kinds || !countsByKind || !PAGE_KINDS.every((kind) => {
    if (kind in kinds) return true;
    if (Object.prototype.hasOwnProperty.call(countsByKind, kind)) {
      return countsByKind[kind] === 0;
    }
    return LEGACY_OPTIONAL_KINDS.has(kind);
  })) {
    throw new Error(`${label}: manifest kind metadata non valida`);
  }
  for (const entry of manifest.entries.values()) {
    if (!isSafeManifestPath(entry.path)) {
      throw new Error(`${label}: path non sicuro ${entry.path}`);
    }
    if (!/^[0-9a-f]{64}$/i.test(entry.inputHash)) {
      throw new Error(`${label}: hash non valido per ${entry.path}`);
    }
    if (entry.reuseHash !== undefined && !/^[0-9a-f]{64}$/i.test(entry.reuseHash)) {
      throw new Error(`${label}: reuseHash non valido per ${entry.path}`);
    }
    const metadata = manifest.data.kinds[entry.kind];
    if (!metadata || metadata.state !== 'live') {
      throw new Error(`${label}: entry non-live ${entry.path}`);
    }
  }
}

function selectEntries(manifest, scope) {
  const excludedScopes = sectionScopesForLocale(scope);
  return new Map([...manifest.entries].filter(([pagePath]) => (
    inScope(pagePath, scope, excludedScopes)
  )));
}

function assertPayload(entries, sourceRoot, payloadPaths) {
  for (const entry of entries.values()) {
    const base = entry.path.replace(/\/+$/, '');
    const candidates = [
      path.join(sourceRoot, entry.path),
      path.join(sourceRoot, base, 'index.html'),
      path.join(sourceRoot, `${base}.html`),
    ].map((candidate) => path.relative(sourceRoot, candidate).split(path.sep).join('/'));
    if (!candidates.some((candidate) => payloadPaths.has(candidate))) {
      throw new Error(`payload mancante per ${entry.path}`);
    }
  }
}

function listPayloadFiles(root) {
  const files = [];
  const pending = [{ absolute: root, relative: '' }];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current.absolute, { withFileTypes: true })) {
      const childRelative = current.relative ? path.join(current.relative, entry.name) : entry.name;
      const childAbsolute = path.join(current.absolute, entry.name);
      if (entry.isDirectory()) {
        pending.push({ absolute: childAbsolute, relative: childRelative });
      } else if (entry.isFile()) {
        files.push(childRelative.split(path.sep).join('/'));
      } else {
        throw new Error('payload non-regular: ' + childRelative);
      }
    }
  }
  return files.sort();
}

function relativeManifestPath(pagePath, scope) {
  const normalized = pagePath.replace(/\/+$/, '');
  if (!scope) return normalized;
  const prefix = `${scope}/`;
  if (normalized === scope) return '';
  if (!normalized.startsWith(prefix)) {
    throw new Error(`path ${pagePath} fuori scope ${scope}`);
  }
  return normalized.slice(prefix.length);
}

function isCoveredByManifest(relativePath, manifestBases) {
  if (manifestBases.has(relativePath)) return true;
  if (relativePath === 'index.html' && manifestBases.has('')) return true;
  if (relativePath.endsWith('/index.html')
      && manifestBases.has(relativePath.slice(0, -'/index.html'.length))) {
    return true;
  }
  if (relativePath.endsWith('.html') && manifestBases.has(relativePath.slice(0, -'.html'.length))) {
    return true;
  }
  return false;
}

function writePathList(outputFile, paths) {
  fs.writeFileSync(outputFile, paths.length ? `${paths.join('\0')}\0` : '');
}

/**
 * Published entries whose page this build declared retained instead of
 * rendering it. They stay in the snapshot, so the next build does not take
 * their absence for a removal. Throws when a retained path is published as
 * something else than an archive page: keeping it would leave, say, an open
 * job on the address of a closed one. `published`: files online and their blob
 * ids; the next publication checks that nobody changed the page meanwhile.
 */
function carriedEntries(previousEntries, currentEntries, retained, scope, published) {
  const carried = new Map();
  for (const [pagePath, entry] of previousEntries) {
    if (currentEntries.has(pagePath)) continue;
    const kept = entryFiles(relativeManifestPath(pagePath, scope)).find((file) => retained.has(file));
    if (!kept) continue;
    if (entry.kind !== ARCHIVE_KIND) throw new Error(`pagina conservata pubblicata come ${entry.kind}: ${pagePath}`);
    if (!published.has(kept)) throw new Error(`pagina conservata assente dal pubblicato: ${pagePath}`);
    carried.set(pagePath, { ...entry, carried: published.get(kept).slice(0, CARRIED_OID_DIGITS) });
  }
  return carried;
}

function writeSnapshot(manifest, entries, outputFile, renderFingerprint, carriedKinds = {}) {
  const byKind = Object.fromEntries(PAGE_KINDS.map((kind) => [kind, []]));
  for (const entry of entries.values()) byKind[entry.kind].push(entry);
  const lines = [JSON.stringify({
    type: 'header',
    manifestVersion: MANIFEST_VERSION,
    format: MANIFEST_FORMAT,
    locale: manifest.data.locale,
  })];
  for (const kind of PAGE_KINDS) {
    const kindEntries = byKind[kind].sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
    if (kindEntries.length === 0) continue;
    const metadata = manifest.data.kinds[kind] ?? carriedKinds[kind];
    lines.push(JSON.stringify({ type: 'kind', kind, ...metadata }));
    for (const entry of kindEntries) {
      lines.push(JSON.stringify({
        path: entry.path,
        hash: entry.inputHash,
        ...(entry.reuseHash !== undefined ? { reuseHash: entry.reuseHash } : {}),
        ...(entry.carried ? { carried: entry.carried } : {}),
      }));
    }
  }
  const counts = {
    total: entries.size,
    byKind: Object.fromEntries(PAGE_KINDS.map((kind) => [kind, byKind[kind].length])),
  };
  const footer = { type: 'footer', counts };
  if (manifest.data.jobsSeoEmitterFingerprint) {
    footer.jobsSeoEmitterFingerprint = manifest.data.jobsSeoEmitterFingerprint;
  }
  // Written by both the full and the delta publication: after either, every
  // entry of a fingerprinted kind holds bytes rendered under that fingerprint.
  if (Object.keys(renderFingerprint).length > 0) footer.renderFingerprint = renderFingerprint;
  lines.push(JSON.stringify(footer));
  fs.writeFileSync(outputFile, `${lines.join('\n')}\n`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.current || args.scope === undefined || !args.sourceRoot || !args.out) {
    if (args.help) {
      console.log(usage());
      return;
    }
    throw new Error(usage());
  }
  if (!args.snapshotOnly && !args.previous) throw new Error(usage());

  const scope = normalizeScope(args.scope);
  let fullRewriteThreshold = null;
  if (args.fullRewriteThreshold !== undefined) {
    fullRewriteThreshold = Number(args.fullRewriteThreshold);
    if (!Number.isFinite(fullRewriteThreshold) || fullRewriteThreshold <= 0 || fullRewriteThreshold > 1) {
      throw new Error('full rewrite threshold must be greater than 0 and at most 1');
    }
  }
  const current = await loadManifest(args.current);
  validateManifest(current, 'current');
  if (current.data.locale.length === 0) throw new Error('current: locale vuota');
  const currentEntries = selectEntries(current, scope);
  const payloadRoot = path.join(args.sourceRoot, scope);
  let payloadRootStat;
  try {
    payloadRootStat = fs.statSync(payloadRoot);
  } catch {
    throw new Error(`payload root mancante per ${scope || '/'}`);
  }
  if (!payloadRootStat.isDirectory()) {
    throw new Error(`payload root mancante per ${scope || '/'}`);
  }
  const payloadFiles = listPayloadFiles(payloadRoot);
  const payloadPaths = new Set(payloadFiles.map((relativePath) => (
    scope ? `${scope}/${relativePath}` : relativePath
  )));
  assertPayload(currentEntries, args.sourceRoot, payloadPaths);

  // Set by push-section-shard.sh when the build left archive pages out of this
  // shard. A page that is in the payload anyway wins over its retained line.
  const retainedList = process.env.SHARD_RETAINED_LIST
    ? loadRetainedList(process.env.SHARD_RETAINED_LIST, { locale: current.data.locale, scope })
    : null;
  if (retainedList) {
    const payload = new Set(payloadFiles);
    for (const file of retainedList.R) if (payload.has(file)) retainedList.R.delete(file);
  }

  const currentRenderFingerprint = renderFingerprints(current);
  let previousEntries = new Map();
  let changed = [...currentEntries.keys()].sort();
  let removed = [];
  // Pages whose own data moved, without the ones planned only because the
  // renderer changed. Decides whether writing every blob up front pays off.
  let dataChangedCount = 0;
  const renderStale = {};
  let carried = new Map();
  let carriedKinds = {};
  let published = null;
  if (!args.snapshotOnly) {
    const previous = await loadManifest(args.previous);
    validateManifest(previous, 'previous');
    if (previous.data.locale !== current.data.locale) {
      throw new Error(`locale precedente ${previous.data.locale} diversa da corrente ${current.data.locale}`);
    }
    previousEntries = selectEntries(previous, scope);
    const staleKinds = staleRenderKinds(previous, current, currentRenderFingerprint);
    for (const entry of currentEntries.values()) {
      if (staleKinds.has(entry.kind)) renderStale[entry.kind] = (renderStale[entry.kind] || 0) + 1;
    }
    const fast = readFastPages(args.fastPages);
    const dataChanged = (pagePath, currentEntry) => {
      const previousEntry = previousEntries.get(pagePath);
      return !previousEntry
        // Online is the fast lane's file, not the one the entry describes.
        || (fast.size > 0 && entryFiles(relativeManifestPath(pagePath, scope)).some((file) => fast.has(file)))
        || previousEntry.inputHash !== currentEntry.inputHash
        || previousEntry.kind !== currentEntry.kind;
    };
    changed = [];
    for (const [pagePath, currentEntry] of currentEntries) {
      const moved = dataChanged(pagePath, currentEntry);
      if (moved) dataChangedCount += 1;
      if (moved || staleKinds.has(currentEntry.kind)) changed.push(pagePath);
    }
    changed.sort();
    if (retainedList) {
      if (retainedList.R.size > 0) {
        if (!args.stage) throw new Error('le pagine conservate richiedono --stage');
        published = treeFiles(args.stage, 'HEAD', scope);
        carried = carriedEntries(previousEntries, currentEntries, retainedList.R, scope, published);
      }
      carriedKinds = previous.data.kinds;
      // The carried pages keep the bytes of an earlier renderer: the snapshot
      // must not vouch for them under the current one.
      for (const { kind } of carried.values()) if (staleKinds.has(kind)) delete currentRenderFingerprint[kind];
    }
    removed = [...previousEntries.keys()]
      .filter((pagePath) => !currentEntries.has(pagePath) && !carried.has(pagePath)).sort();
    // Kept by an earlier publication, and now neither rendered, kept nor dropped
    // on purpose. The full overlay the publisher tries next stops on it too.
    const { losses: lost } = findLostEntries({
      entries: removed.map((pagePath) => previousEntries.get(pagePath)).filter((entry) => entry.carried
        && !entryFiles(relativeManifestPath(entry.path, scope)).some((file) => retainedList?.D.has(file))),
      scope, payload: new Set(payloadFiles), list: null,
    });
    if (lost.length > 0 && !renderedArchive(current, scope)) throw new Error(`${lost.length} pagine conservate sparite senza dichiarazione, per esempio ${lost[0][0]}`);
  }

  fs.mkdirSync(args.out, { recursive: true });
  const currentBases = new Set([...currentEntries.keys()].map((pagePath) => relativeManifestPath(pagePath, scope)));
  const changedBases = new Set(changed.map((pagePath) => relativeManifestPath(pagePath, scope)));
  const rewriteRatio = !args.snapshotOnly && currentEntries.size + removed.length > 0
    ? (changed.length + removed.length) / (currentEntries.size + removed.length)
    : 0;
  const fullRewrite = fullRewriteThreshold !== null && rewriteRatio >= fullRewriteThreshold;
  // Writing every blob in the first hash pass only pays when the data says the
  // bytes moved. A renderer change alone usually leaves them identical
  // (33,347 different files out of 1,972,669 in publish run 50791949841).
  const writeAll = fullRewrite
    && (dataChangedCount + removed.length) / (currentEntries.size + removed.length) >= fullRewriteThreshold;
  const changedFiles = [];
  const manifestCoveredFiles = [];
  const unmanifestedFiles = [];
  const unchangedFiles = [];
  let manifestCoveredCount = 0;
  let unmanifestedCount = 0;
  let unchangedCount = 0;
  if (fullRewrite) {
    for (const relativePath of payloadFiles) {
      if (isCoveredByManifest(relativePath, currentBases)) {
        changedFiles.push(relativePath);
        manifestCoveredFiles.push(relativePath);
        manifestCoveredCount += 1;
        if (!isCoveredByManifest(relativePath, changedBases)) unchangedCount += 1;
      } else {
        unmanifestedFiles.push(relativePath);
        unmanifestedCount += 1;
      }
    }
  } else {
    for (const relativePath of payloadFiles) {
      const current = isCoveredByManifest(relativePath, currentBases);
      const changed = isCoveredByManifest(relativePath, changedBases);
      if (changed) changedFiles.push(relativePath);
      if (current) {
        manifestCoveredFiles.push(relativePath);
        manifestCoveredCount += 1;
        if (!changed) {
          unchangedFiles.push(relativePath);
          unchangedCount += 1;
        }
      } else {
        unmanifestedFiles.push(relativePath);
        unmanifestedCount += 1;
      }
    }
  }
  writeSnapshot(
    current,
    carried.size > 0 ? new Map([...currentEntries, ...carried]) : currentEntries,
    path.join(args.out, 'snapshot.jsonl'),
    currentRenderFingerprint,
    carriedKinds,
  );
  fs.writeFileSync(path.join(args.out, 'carried.txt'), `${carried.size}\n`);
  const fastKept = [...readFastPages(args.fastPages)].filter((file) => retainedList?.R.has(file));
  fs.writeFileSync(path.join(args.out, 'fast-kept.txt'), fastKept.map((file) => `${file}\n`).join(''));
  if (retainedList) {
    // Archive pages online that the ledger of the last complete build does not
    // describe any more. The next plan has them rendered; so does a page the
    // fast lane wrote, whatever this build made of it, and a page to keep that
    // an earlier publication had removed.
    const changedNow = new Set(changedFiles);
    const gone = published ? [...retainedList.R].filter((file) => !published.has(file)) : [];
    fs.writeFileSync(path.join(args.out, 'archive-changed.txt'), [...new Set([
      ...readFastPages(args.archiveChanged), ...readFastPages(args.fastPages), ...retainedList.D, ...gone,
      ...[...retainedList.W].filter((file) => changedNow.has(file)),
    ])].sort().map((file) => `${file}\n`).join(''));
    writePathList(path.join(args.out, 'kept-files.txt'), [...payloadFiles, ...retainedList.R].sort());
    console.log(`manifest delta: retained files=${retainedList.R.size} carried entries=${carried.size}`);
  }
  writePathList(path.join(args.out, 'changed.txt'), changed);
  writePathList(path.join(args.out, 'removed.txt'), removed);
  writePathList(path.join(args.out, 'payload-files.txt'), payloadFiles);
  writePathList(path.join(args.out, 'changed-files.txt'), changedFiles);
  writePathList(path.join(args.out, 'manifest-covered-files.txt'), manifestCoveredFiles);
  writePathList(path.join(args.out, 'unmanifested-files.txt'), unmanifestedFiles);
  writePathList(path.join(args.out, 'unchanged-files.txt'), unchangedFiles);
  fs.writeFileSync(path.join(args.out, 'full-rewrite.txt'), `${fullRewrite ? '1' : '0'}\n`);
  fs.writeFileSync(path.join(args.out, 'write-all.txt'), `${writeAll ? '1' : '0'}\n`);
  fs.writeFileSync(path.join(args.out, 'summary.json'), `${JSON.stringify({
    mode: fullRewrite ? 'full-rewrite' : args.snapshotOnly ? 'snapshot' : 'delta',
    fullRewrite,
    writeAll,
    dataChanged: dataChangedCount,
    rewriteRatio,
    locale: current.data.locale,
    scope,
    current: currentEntries.size,
    previous: previousEntries.size,
    changed: changed.length,
    removed: removed.length,
    unchanged: unchangedCount,
    unmanifested: unmanifestedCount,
    manifestCovered: manifestCoveredCount,
    renderStale,
  })}\n`);
  const renderStaleLog = args.snapshotOnly
    ? ''
    : ` render-stale=${Object.entries(renderStale).map(([kind, count]) => `${kind}:${count}`).join(',') || 'none'}`;
  console.log(`manifest delta: mode=${args.snapshotOnly ? 'snapshot' : fullRewrite ? 'full-rewrite' : 'delta'} scope=${scope || '/'} current=${currentEntries.size} previous=${previousEntries.size} changed=${changed.length} unchanged=${unchangedCount} unmanifested=${unmanifestedCount} removed=${removed.length}${fullRewrite ? ` rewrite-ratio=${rewriteRatio.toFixed(3)} data-changed=${dataChangedCount} write-all=${writeAll ? 1 : 0}` : ''}${renderStaleLog}`);
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((error) => {
    console.error(`shard-manifest-delta: ${error?.message || error}`);
    process.exitCode = 1;
  });
}
