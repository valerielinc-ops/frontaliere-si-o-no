#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';

/**
 * Prepara, dentro un checkout del corpus, la consegna atomica dei workflow
 * crawler generati dal sito. Non esegue git o chiamate GitHub: il workflow di
 * trasporto puo' quindi ispezionare e allowlistare il diff reale prima del push.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  createCrawlerGroupIds,
  deriveCrawlerGroupIdsFromContract,
} from '../lib/crawler-generation-group-ids.mjs';
import { canonicalJson } from '../lib/canonical-json-digest.mjs';
import { CORPUS_FULL_NAME } from '../lib/corpus-identity.mjs';
import { WATCHDOG_RUNTIME_PATH, manifestDigest } from './translate-watchdog-pin.mjs';

export const CRAWLER_WORKFLOW_FILES = [
  ...createCrawlerGroupIds(25).map((group) => `crawler-group-${group}.yml`),
  'translate-pending.yml',
];

export function crawlerWorkflowFilesFromContract(contract) {
  return [
    ...deriveCrawlerGroupIdsFromContract(contract).map((group) => `crawler-group-${group}.yml`),
    'translate-pending.yml',
  ];
}

export const CORPUS_CONTRACT_PATH = 'generator/data/crawler-cross-repo-contract.json';
export const CORPUS_MANIFEST_PATH = 'scripts/ci/loop-sync-manifest.json';
export const CORPUS_OBSERVER_FILES = [
  {
    source: 'observers/generator/tests/crawler-cross-repo-artifacts.test.mjs',
    target: 'generator/tests/crawler-cross-repo-artifacts.test.mjs',
  },
  {
    source: 'observers/workflows/crawler-generation-observer-shadow.yml',
    target: '.github/workflows/crawler-generation-observer-shadow.yml',
  },
  {
    source: 'observers/scripts/crawler-generation-observer-selector.mjs',
    target: 'scripts/ci/crawler-generation-observer-selector.mjs',
  },
  {
    source: 'observers/scripts/lib/canonical-json-digest.mjs',
    target: 'scripts/ci/lib/canonical-json-digest.mjs',
  },
  {
    source: 'observers/scripts/lib/crawler-generation-observer-report.mjs',
    target: 'scripts/ci/lib/crawler-generation-observer-report.mjs',
  },
  {
    source: 'observers/scripts/lib/crawler-generation-group-ids.mjs',
    target: 'scripts/ci/lib/crawler-generation-group-ids.mjs',
  },
  {
    source: 'observers/scripts/lib/crawler-generation-token.mjs',
    target: 'scripts/ci/lib/crawler-generation-token.mjs',
  },
  {
    source: 'observers/scripts/lib/github-actions-read-client.mjs',
    target: 'scripts/ci/lib/github-actions-read-client.mjs',
  },
];

const CANONICAL_TRANSPORT_MANIFEST_KEYS = 'baseline,mode,path,sitePath';
const IDENTICAL_CONTRACT_WITH_REASON_KEYS = 'baseline,mode,path,reason,sitePath';
const IDENTICAL_CONTRACT_WITH_REMOTE_DIGEST_KEYS =
  'baseline,mode,path,reason,remoteDigestRequired,sitePath';
const HISTORICAL_ADAPTATION_METADATA_KEYS =
  'adaptationIssue,baseline,mode,path,reason,sitePath';
const ADAPTATION_ISSUE_ONLY_KEYS = 'adaptationIssue,baseline,mode,path,sitePath';
const COUPLING_SNAPSHOT_KEYS = 'baseline,couplingSnapshot,mode,path,sitePath';
const COUPLING_SNAPSHOT_WITH_REASON_KEYS =
  'baseline,couplingSnapshot,mode,path,reason,sitePath';
const COUPLING_SNAPSHOT_WITH_ADAPTATION_ISSUE_KEYS =
  'adaptationIssue,baseline,couplingSnapshot,mode,path,sitePath';
const COUPLING_SNAPSHOT_WITH_HISTORY_KEYS =
  'adaptationIssue,baseline,couplingSnapshot,mode,path,reason,sitePath';
// Adaptation issues recorded before the corpus moved keep the former owner (history,
// never behaviour); new ones name the corpus of `scripts/lib/corpus-identity.json`.
const LEGACY_CORPUS_ISSUE_REPOSITORY = 'nanakokyobashi-rgb/frontaliere-articles';
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&');
const CORPUS_ADAPTATION_ISSUE_RE = new RegExp(
  `^https://github\\.com/(?:${[LEGACY_CORPUS_ISSUE_REPOSITORY, CORPUS_FULL_NAME, 'valerielinc-ops/frontaliere-si-o-no'].map(escapeRegExp).join('|')})/(?:issues|pull)/\\d+/?$`,
  'u',
);
const COUPLING_SNAPSHOT_SITE_PATH =
  '.github/corpus-workflows/observers/generator/tests/crawler-cross-repo-artifacts.test.mjs';

// The corpus-side observer records this derived graph in the shared manifest.
// Keep this exception narrow: transport must remain strict for every other
// mapping so an unrelated corpus change cannot hide in the sync PR.
function hasValidCouplingSnapshot(value) {
  return Array.isArray(value) && value.every((coupling) => (
    coupling && typeof coupling === 'object' && !Array.isArray(coupling)
    && typeof coupling.path === 'string'
    && typeof coupling.mode === 'string'
    && (coupling.unreadable === undefined || typeof coupling.unreadable === 'string')
    && Object.keys(coupling).every((key) => ['path', 'mode', 'unreadable'].includes(key))
  ));
}

function hasValidCouplingSnapshotMetadata(entry) {
  if (entry.sitePath !== COUPLING_SNAPSHOT_SITE_PATH
      || !hasValidCouplingSnapshot(entry.couplingSnapshot)) return false;
  const keys = Object.keys(entry).sort().join(',');
  if (keys === COUPLING_SNAPSHOT_KEYS) return true;
  if (keys === COUPLING_SNAPSHOT_WITH_REASON_KEYS) {
    return typeof entry.reason === 'string';
  }
  if (keys === COUPLING_SNAPSHOT_WITH_ADAPTATION_ISSUE_KEYS) {
    return CORPUS_ADAPTATION_ISSUE_RE.test(entry.adaptationIssue);
  }
  return keys === COUPLING_SNAPSHOT_WITH_HISTORY_KEYS
    && typeof entry.reason === 'string'
    && CORPUS_ADAPTATION_ISSUE_RE.test(entry.adaptationIssue);
}

function hasValidTransportManifestKeys(entry) {
  const keys = Object.keys(entry).sort().join(',');
  if (keys === CANONICAL_TRANSPORT_MANIFEST_KEYS) return true;
  // The corpus can retain the explanatory reason written while this contract
  // was `adapted`, even after the entry converges to `identical`. Keep this
  // compatibility narrow: only the owned contract mapping may carry that
  // historical field; every other identical transport entry remains strict.
  if (entry.sitePath === '.github/corpus-workflows/contract.json'
      && entry.mode === 'identical'
      && keys === IDENTICAL_CONTRACT_WITH_REASON_KEYS
      && typeof entry.reason === 'string') return true;
  // The corpus can additionally require a remote digest check for this
  // contract mapping. Preserve that corpus-side guard while keeping the
  // compatibility scoped to the contract and to the exact boolean metadata.
  if (entry.sitePath === '.github/corpus-workflows/contract.json'
      && entry.mode === 'identical'
      && keys === IDENTICAL_CONTRACT_WITH_REMOTE_DIGEST_KEYS
      && typeof entry.reason === 'string'
      && entry.remoteDigestRequired === true) return true;
  // The corpus records the issue that justified a temporary adaptation. The
  // convergent crawler entries may retain that history when already
  // `identical`; keep the exception scoped to the corpus repository and the
  // explicitly convergent paths below.
  if (CONVERGENT_ADAPTED_TRANSPORT_SITE_PATHS.has(entry.sitePath)
      && entry.mode === 'identical'
      && keys === HISTORICAL_ADAPTATION_METADATA_KEYS
      && typeof entry.reason === 'string'
      && CORPUS_ADAPTATION_ISSUE_RE.test(entry.adaptationIssue)) return true;
  // A corpus-side reconciliation can retain the issue reference after it has
  // dropped the prose reason. Keep that legacy form limited to the two
  // convergent crawler mappings and to a repository-owned issue or PR URL.
  if (CONVERGENT_ADAPTED_TRANSPORT_SITE_PATHS.has(entry.sitePath)
      && entry.mode === 'identical'
      && keys === ADAPTATION_ISSUE_ONLY_KEYS
      && CORPUS_ADAPTATION_ISSUE_RE.test(entry.adaptationIssue)) return true;
  return hasValidCouplingSnapshotMetadata(entry);
}

const LEGACY_OBSERVER_TARGETS = new Set(CORPUS_OBSERVER_FILES.map(({ target }) => target));

// PR #1515 registered two transport entries as `adapted` while the
// corpus-only translation lease removal was being carried. Once the canonical
// site artifact also drops that lease, the next official sync must be able to
// converge them back to `identical` and remove the temporary reason. The
// corpus-only transport regression uses the same convergence path for the
// dedicated observer after its shared-site test was removed.
const CONVERGENT_ADAPTED_TRANSPORT_SITE_PATHS = new Set([
  '.github/corpus-workflows/translate-pending.yml',
  '.github/corpus-workflows/contract.json',
  COUPLING_SNAPSHOT_SITE_PATH,
]);

// A previous transport layout accidentally registered observer files below
// `.github/workflows/observers/`. Those entries are stale duplicates of the
// canonical observer destinations and may be removed during normalization;
// every other duplicate remains fail-closed.
function isLegacyObserverTransportEntry(entry, destination) {
  return LEGACY_OBSERVER_TARGETS.has(destination)
    && typeof entry?.path === 'string'
    && entry.path.startsWith('.github/workflows/observers/');
}

function isConvergentAdaptedTransportEntry(entry, sitePath) {
  if (!CONVERGENT_ADAPTED_TRANSPORT_SITE_PATHS.has(sitePath)
      || entry?.mode !== 'adapted') return false;
  const keys = Object.keys(entry).sort().join(',');
  if (keys === 'baseline,mode,path,reason,sitePath') {
    return typeof entry.reason === 'string';
  }
  if (keys === HISTORICAL_ADAPTATION_METADATA_KEYS) {
    return typeof entry.reason === 'string'
      && CORPUS_ADAPTATION_ISSUE_RE.test(entry.adaptationIssue);
  }
  if (sitePath === COUPLING_SNAPSHOT_SITE_PATH && hasValidCouplingSnapshotMetadata(entry)) {
    return true;
  }
  return keys === ADAPTATION_ISSUE_ONLY_KEYS
    && CORPUS_ADAPTATION_ISSUE_RE.test(entry.adaptationIssue);
}

function sha16(content) {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
}

function readRequired(filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new Error(`required crawler transport input missing: ${filePath}`);
  }
  return fs.readFileSync(filePath);
}

export function expectedCorpusPaths(crawlerWorkflowFiles = CRAWLER_WORKFLOW_FILES) {
  return [
    ...crawlerWorkflowFiles.map((file) => `.github/workflows/${file}`),
    ...CORPUS_OBSERVER_FILES.map((observer) => observer.target),
    CORPUS_CONTRACT_PATH,
    CORPUS_MANIFEST_PATH,
  ];
}

function expectedMappings(crawlerWorkflowFiles = CRAWLER_WORKFLOW_FILES) {
  return new Map([
    ...crawlerWorkflowFiles.map((file) => `.github/corpus-workflows/${file}`),
  ].map((sitePath) => [sitePath, `.github/workflows/${path.basename(sitePath)}`]).concat(
    CORPUS_OBSERVER_FILES.map(({ source, target }) => [
      `.github/corpus-workflows/${source}`,
      target,
    ]), [
    ['.github/corpus-workflows/contract.json', CORPUS_CONTRACT_PATH],
  ]));
}

export const PORTABLE_CORPUS_SITE_PREFIX = '.github/corpus-workflows/';

/**
 * Registro lockstep delle famiglie crawler: i sitePath che il trasporto
 * registra come voci `identical` del loop-sync manifest del corpus. E' la
 * stessa mappa che `prepareCrawlerWorkflowCorpusSync` copia e baselinea, non
 * una lista parallela da tenere allineata a mano.
 */
export function registeredCorpusSitePaths(crawlerWorkflowFiles = CRAWLER_WORKFLOW_FILES) {
  return [...expectedMappings(crawlerWorkflowFiles).keys()].sort();
}

/** Elenca ricorsivamente un albero portabile come sitePath `.github/corpus-workflows/...`. */
export function listPortableTreeSitePaths(dir) {
  const out = [];
  const walk = (current, rel) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(current, entry.name), childRel);
      else out.push(`${PORTABLE_CORPUS_SITE_PREFIX}${childRel}`);
    }
  };
  walk(dir, '');
  return out.sort();
}

/**
 * Differenza fra le famiglie emesse e il registro lockstep. `unregistered` sono
 * file emessi che il trasporto non copierebbe ne' censirebbe (il corpus li
 * scoprirebbe solo dal censimento notturno dei gemelli, #1571 corpus);
 * `unemitted` sono voci registrate senza un file emesso, che farebbero fallire
 * la consegna a meta'.
 */
export function diffEmittedFamiliesAgainstRegistry({ emittedSitePaths, registeredSitePaths } = {}) {
  if (!Array.isArray(registeredSitePaths) || registeredSitePaths.length === 0) {
    throw new Error('crawler lockstep registry missing or empty: cannot prove emitted families are registered');
  }
  if (!Array.isArray(emittedSitePaths)) {
    throw new Error('crawler lockstep check requires the emitted site paths');
  }
  const registered = new Set(registeredSitePaths);
  const emitted = new Set(emittedSitePaths);
  return {
    unregistered: [...emitted].filter((sitePath) => !registered.has(sitePath)).sort(),
    unemitted: [...registered].filter((sitePath) => !emitted.has(sitePath)).sort(),
  };
}

/** Fallisce se una famiglia emessa non ha la sua voce lockstep, o viceversa. */
export function assertEmittedFamiliesRegistered({ emittedSitePaths, registeredSitePaths, origin = 'emitted' } = {}) {
  const { unregistered, unemitted } = diffEmittedFamiliesAgainstRegistry({ emittedSitePaths, registeredSitePaths });
  if (unregistered.length === 0 && unemitted.length === 0) return;
  const lines = [
    ...unregistered.map((sitePath) => `  unregistered ${origin} family: ${sitePath}`),
    ...unemitted.map((sitePath) => `  registered but not ${origin}: ${sitePath}`),
  ];
  throw new Error(
    'crawler family lockstep violated: every file under .github/corpus-workflows/ must be a '
    + 'transport mapping (CRAWLER_WORKFLOW_FILES / CORPUS_OBSERVER_FILES / contract.json) '
    + `in scripts/ci/prepare-crawler-workflow-corpus-sync.mjs\n${lines.join('\n')}`,
  );
}

function contentForSitePath(sitePath, { contractBuffer, payloads, observerPayloads }) {
  if (sitePath.endsWith('/contract.json')) return contractBuffer;
  const observer = CORPUS_OBSERVER_FILES.find(({ source }) =>
    sitePath === `.github/corpus-workflows/${source}`);
  return observer
    ? observerPayloads.get(observer.target)
    : payloads.get(path.basename(sitePath));
}

function normalizeOwnedTransportEntry(entry, destination) {
  const convergentAdapted = isConvergentAdaptedTransportEntry(entry, entry.sitePath);
  const canonicalIdentical = entry.mode === 'identical' && hasValidTransportManifestKeys(entry);
  if (entry.path !== destination || (!canonicalIdentical && !convergentAdapted)) {
    throw new Error(`invalid or duplicate crawler transport mapping: ${entry.sitePath}`);
  }

  const normalized = structuredClone(entry);
  if (convergentAdapted) {
    normalized.mode = 'identical';
    delete normalized.reason;
    delete normalized.adaptationIssue;
  }
  return normalized;
}

function comparableOwnedTransportEntry(entry) {
  const comparable = structuredClone(entry);
  // Baselines are the owned, deliberately mutable part of a transport entry.
  delete comparable.baseline;
  return canonicalJson(comparable);
}

function preserveOwnedTransportMetadata(target, current) {
  if (Object.hasOwn(current, 'couplingSnapshot')) {
    target.couplingSnapshot = structuredClone(current.couplingSnapshot);
  }
  if (current.sitePath !== COUPLING_SNAPSHOT_SITE_PATH) return;
  for (const key of ['reason', 'adaptationIssue']) {
    if (Object.hasOwn(current, key)) target[key] = current[key];
  }
}

/**
 * `files` is a set of mappings even though the manifest stores it as an array.
 * A clean merge or a re-attestation can leave the same owned mapping twice.
 * Collapse only equivalent entries; an unknown field or conflicting mapping
 * remains fail-closed instead of being silently selected.
 */
function normalizeTransportManifestEntries(entries, mappings, { dropLegacy = false } = {}) {
  if (entries === undefined) return [];
  if (!Array.isArray(entries)) throw new Error('crawler loop-sync manifest files must be an array');

  const normalized = [];
  const seen = new Map();
  for (const entry of entries) {
    const destination = mappings.get(entry.sitePath);
    if (!destination) {
      normalized.push(entry);
      continue;
    }
    if (dropLegacy && isLegacyObserverTransportEntry(entry, destination)) continue;

    const candidate = normalizeOwnedTransportEntry(entry, destination);
    const previous = seen.get(candidate.sitePath);
    if (previous) {
      if (comparableOwnedTransportEntry(previous) !== comparableOwnedTransportEntry(candidate)) {
        throw new Error(`conflicting duplicate crawler transport mapping: ${candidate.sitePath}`);
      }
      continue;
    }
    seen.set(candidate.sitePath, candidate);
    normalized.push(candidate);
  }
  return normalized;
}

function compareManifestEntries(left, right) {
  const leftKey = `${String(left?.path ?? '')}\u0000${String(left?.sitePath ?? '')}`;
  const rightKey = `${String(right?.path ?? '')}\u0000${String(right?.sitePath ?? '')}`;
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

/**
 * The manifest's `files` array is a set of path mappings, not an ordered
 * document. A clean merge of a persistent transport branch can interleave a
 * corpus-side entry with the entries already carried by that branch. Compare
 * that set canonically so the guard still rejects content changes while
 * ignoring merge-only ordering and object-key churn.
 */
function canonicalManifestJson(manifest) {
  const comparable = structuredClone(manifest);
  if (Array.isArray(comparable.files)) comparable.files.sort(compareManifestEntries);
  return canonicalJson(comparable);
}

/**
 * Consente rispetto a main soltanto le baseline crawler owned censite sopra.
 * Con `watchdogRuntimeDigest` (il digest del runtime del watchdog translate
 * presente nel checkout) ammette in piu' un solo campo non owned: la
 * `baseline.corpus` della voce `corpus-only` di quel runtime, e solo se vale
 * quel digest — e' il rinfresco del pin che viaggia con `translate-pending.yml`.
 */
export function assertCrawlerManifestDelta({
  baseManifest,
  currentManifest,
  crawlerWorkflowFiles,
  watchdogRuntimeDigest,
} = {}) {
  if (!baseManifest || !currentManifest) throw new Error('baseManifest and currentManifest are required');
  const expected = structuredClone(baseManifest);
  const discoveredWorkflowFiles = crawlerWorkflowFiles ?? [
    ...new Set([
      ...CRAWLER_WORKFLOW_FILES,
      ...(currentManifest.files ?? [])
        .map((entry) => entry.sitePath)
        .filter((sitePath) => /^\.github\/corpus-workflows\/crawler-group-\d{2}\.yml$/u.test(sitePath ?? ''))
        .map((sitePath) => path.basename(sitePath)),
    ]),
  ];
  const mappings = expectedMappings(discoveredWorkflowFiles);
  const normalizedCurrentManifest = structuredClone(currentManifest);
  normalizedCurrentManifest.files = normalizeTransportManifestEntries(
    normalizedCurrentManifest.files,
    mappings,
  );
  expected.files = (expected.files ?? []).filter((entry) => (
    !isLegacyObserverTransportEntry(entry, mappings.get(entry.sitePath))
  ));
  const currentOwned = new Map();
  for (const entry of normalizedCurrentManifest.files ?? []) {
    if (!mappings.has(entry.sitePath)) continue;
    if (currentOwned.has(entry.sitePath)) throw new Error(`duplicate owned crawler manifest entry: ${entry.sitePath}`);
    currentOwned.set(entry.sitePath, entry);
  }
  for (const [sitePath, destination] of mappings) {
    const current = currentOwned.get(sitePath);
    if (!current || current.path !== destination || current.mode !== 'identical' ||
        !hasValidTransportManifestKeys(current)) {
      throw new Error(`owned crawler manifest entry missing or malformed: ${sitePath}`);
    }
    const baseIndex = (expected.files ?? []).findIndex((entry) => entry.sitePath === sitePath);
    if (baseIndex >= 0) {
      if (isConvergentAdaptedTransportEntry(expected.files[baseIndex], sitePath)) {
        expected.files[baseIndex] = structuredClone(current);
      } else {
        expected.files[baseIndex].baseline = structuredClone(current.baseline);
        preserveOwnedTransportMetadata(expected.files[baseIndex], current);
      }
    } else {
      expected.files.push(structuredClone(current));
    }
  }
  if (watchdogRuntimeDigest) {
    const isWatchdogEntry = (entry) => entry.path === WATCHDOG_RUNTIME_PATH
      && entry.mode === 'corpus-only' && entry.baseline?.site === null;
    const baseEntry = (expected.files ?? []).find(isWatchdogEntry);
    const currentEntry = (normalizedCurrentManifest.files ?? []).find(isWatchdogEntry);
    if (baseEntry && currentEntry?.baseline.corpus === watchdogRuntimeDigest) {
      baseEntry.baseline.corpus = watchdogRuntimeDigest;
    }
  }
  // Validate every required current mapping before normalizing the baseline.
  // A historical, non-convergent adapted entry in the baseline must remain
  // visible to the ownership check; normalizing it first would replace the
  // contract error with an unrelated duplicate/mapping error.
  expected.files = normalizeTransportManifestEntries(expected.files, mappings);
  if (canonicalManifestJson(normalizedCurrentManifest) !== canonicalManifestJson(expected)) {
    throw new Error('crawler transport changed loop-sync manifest outside its owned baselines');
  }
}

export function prepareCrawlerWorkflowCorpusSync({ sourceDir, corpusRoot, alignedAt } = {}) {
  if (!sourceDir || !corpusRoot) throw new Error('sourceDir and corpusRoot are required');
  const contractBuffer = readRequired(path.join(sourceDir, 'contract.json'));
  const contract = JSON.parse(contractBuffer.toString('utf8'));
  const crawlerWorkflowFiles = crawlerWorkflowFilesFromContract(contract);
  const contractFiles = (contract.artifacts ?? []).map((artifact) => artifact.file).sort();
  const expectedFiles = [...crawlerWorkflowFiles].sort();
  if (JSON.stringify(contractFiles) !== JSON.stringify(expectedFiles)) {
    throw new Error('crawler transport contract must name exactly the generated executable artifacts');
  }
  if (JSON.stringify(contract.observers ?? []) !== JSON.stringify(
    CORPUS_OBSERVER_FILES.map(({ source, target }) => ({ source, target, sha256: contract.observers?.find((observer) => observer.source === source)?.sha256 })),
  )) {
    throw new Error('crawler transport contract must name exactly the dedicated observers');
  }

  // Leggi e valida tutto PRIMA di scrivere. Un export troncato non puo'
  // cancellare o aggiornare parzialmente il checkout di destinazione.
  const payloads = new Map(crawlerWorkflowFiles.map((file) => [
    file,
    readRequired(path.join(sourceDir, file)),
  ]));
  for (const artifact of contract.artifacts) {
    const content = payloads.get(artifact.file);
    const hash = crypto.createHash('sha256').update(content).digest('hex');
    if (artifact.artifactSha256 !== hash) {
      throw new Error(`${artifact.file}: content does not match transport contract`);
    }
  }
  const observerPayloads = new Map(CORPUS_OBSERVER_FILES.map((observer) => [
    observer.target,
    readRequired(path.join(sourceDir, observer.source)),
  ]));
  for (const observer of contract.observers) {
    const content = observerPayloads.get(observer.target);
    const hash = crypto.createHash('sha256').update(content).digest('hex');
    if (observer.sha256 !== hash) {
      throw new Error(`${observer.source}: content does not match transport contract`);
    }
  }
  // Un file dell'export che nessuna mappa registra non verrebbe ne' copiato ne'
  // baselineato: la consegna resterebbe verde lasciando la famiglia fuori dal
  // lockstep. Fallisci prima di scrivere nel checkout del corpus.
  assertEmittedFamiliesRegistered({
    emittedSitePaths: listPortableTreeSitePaths(sourceDir),
    registeredSitePaths: registeredCorpusSitePaths(crawlerWorkflowFiles),
    origin: 'exported',
  });

  const manifestPath = path.join(corpusRoot, CORPUS_MANIFEST_PATH);
  const manifest = JSON.parse(readRequired(manifestPath).toString('utf8'));
  const mappings = expectedMappings(crawlerWorkflowFiles);
  const observed = new Set();
  const date = alignedAt ?? new Date().toISOString().slice(0, 10);
  const normalizedFiles = [];
  const manifestFiles = normalizeTransportManifestEntries(manifest.files, mappings, { dropLegacy: true });
  for (const entry of manifestFiles) {
    const destination = mappings.get(entry.sitePath);
    if (!destination) {
      normalizedFiles.push(entry);
      continue;
    }
    observed.add(entry.sitePath);
    normalizedFiles.push(entry);
    const content = contentForSitePath(entry.sitePath, { contractBuffer, payloads, observerPayloads });
    const hash = sha16(content);
    const baselineKeys = Object.keys(entry.baseline ?? {}).sort();
    const baselineIsCanonical = baselineKeys.join(',') === 'alignedAt,corpus,site' &&
      /^\d{4}-\d{2}-\d{2}$/.test(entry.baseline.alignedAt ?? '');
    if (entry.baseline?.site !== hash || entry.baseline?.corpus !== hash || !baselineIsCanonical) {
      entry.baseline = { site: hash, corpus: hash, alignedAt: date };
    }
  }
  manifest.files = normalizedFiles;
  const destinations = new Set((manifest.files ?? []).map((entry) => entry.path));
  for (const [sitePath, destination] of mappings) {
    if (observed.has(sitePath)) continue;
    if (destinations.has(destination)) {
      throw new Error(`crawler transport destination already owned by another manifest entry: ${destination}`);
    }
    const content = contentForSitePath(sitePath, { contractBuffer, payloads, observerPayloads });
    const hash = sha16(content);
    manifest.files.push({
      path: destination,
      sitePath,
      mode: 'identical',
      baseline: { site: hash, corpus: hash, alignedAt: date },
    });
    destinations.add(destination);
  }

  for (const [file, content] of payloads) {
    const destination = path.join(corpusRoot, '.github/workflows', file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, content);
  }
  for (const [target, content] of observerPayloads) {
    const destination = path.join(corpusRoot, target);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, content);
  }
  const contractDestination = path.join(corpusRoot, CORPUS_CONTRACT_PATH);
  fs.mkdirSync(path.dirname(contractDestination), { recursive: true });
  fs.writeFileSync(contractDestination, contractBuffer);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { artifacts: payloads.size, observers: observerPayloads.size, paths: expectedCorpusPaths(crawlerWorkflowFiles) };
}

const isMain = process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
if (isMain) {
  const [sourceDir, corpusRoot, watchdogRuntimeFile] = process.argv.slice(2);
  if (sourceDir === '--assert-manifest-delta') {
    const baseManifest = JSON.parse(fs.readFileSync(0, 'utf8'));
    const currentManifest = JSON.parse(readRequired(corpusRoot).toString('utf8'));
    // Terzo argomento facoltativo: il runtime del watchdog translate nel
    // checkout del corpus. Assente dal disco = nessuna deroga.
    const watchdogRuntimeDigest = watchdogRuntimeFile && fs.existsSync(watchdogRuntimeFile)
      ? manifestDigest(fs.readFileSync(watchdogRuntimeFile))
      : undefined;
    assertCrawlerManifestDelta({ baseManifest, currentManifest, watchdogRuntimeDigest });
    console.log('Crawler loop-sync manifest delta is confined to its owned baselines.');
    process.exit(0);
  }
  const result = prepareCrawlerWorkflowCorpusSync({ sourceDir, corpusRoot });
  console.log(`Prepared ${result.artifacts} crawler workflow artifacts, ${result.observers} observers, contract and baselines.`);
}
