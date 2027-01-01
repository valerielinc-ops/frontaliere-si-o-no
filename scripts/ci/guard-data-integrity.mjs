import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * guard-data-integrity.mjs — catch-all contro il troncamento catastrofico dei
 * file-dati accumulatori committati su main (zero-Claude, deterministico).
 *
 * Perché (incidente 2026-06-04): `discover-404s.yml` (github-actions[bot]) ha
 * committato DIRETTAMENTE su main una versione di `data/seo-404-compat-paths.json`
 * troncata 657594→0 (read fallback `{paths:[]}` → sovrascrive l'accumulatore con
 * vuoto). I 43 workflow che committano dati su main NON passano da PR → nessun
 * vitest/review li gata → la regressione è andata live silenziosamente fino a
 * rompere il 404→301 resolver. Serve un guard UNICO post-push, byte-size based
 * (universale: array E object-map), che copra tutti i writer presenti e futuri.
 *
 * Cosa fa: confronta la size di ogni file-dati cambiato tra il commit PRIMA del
 * push (`beforeSha`) e DOPO (`afterSha`). Se un file GRANDE (> MIN_BYTES) si
 * restringe oltre SHRINK_PCT → è un troncamento catastrofico. Emette la lista
 * delle violazioni come JSON su stdout (il workflow le auto-reverta + apre issue).
 *
 * Il confronto può coprire più push: quando main si muove in fretta le
 * esecuzioni in coda vengono annullate, e `beforeSha` è l'ultimo commit
 * controllato davvero (scripts/ci/resolve-guard-baseline.mjs). Ogni file si
 * confronta allora con tutte le versioni intermedie, dalla più recente: la
 * prima rispetto a cui `afterSha` è un crollo è l'ultimo contenuto buono.
 *
 * Uso: node scripts/ci/guard-data-integrity.mjs [--fail-closed] <beforeSha> <afterSha>
 * Output stdout: JSON array di { file, prevBytes, newBytes, shrinkPct }, più
 * { restoreRef, culprit } quando l'ultimo contenuto buono è dentro l'intervallo
 * o il push colpevole non è l'ultimo.
 * Exit: 0 nel post-push detector; con --fail-closed rifiuta anche diff o prove
 * semantiche non verificabili per gli shard storici job-stats.
 *
 * Soglie volutamente conservative per non sbagliare su prune legittimi:
 * solo file già grandi (>1MB) e crolli forti (>70%) — un prune reale taglia
 * raramente l'80% di un accumulatore da centinaia di migliaia di righe.
 */
import { execFileSync } from 'node:child_process';
import {
  ACCUMULATOR_MAX_SHRINK_PCT,
  ACCUMULATOR_SANITY_FLOOR_BYTES,
  accumulatorShrinkPct,
  isCatastrophicAccumulatorShrink,
} from '../lib/accumulator-byte-floor-guard.mjs';
import {
  JOB_STATS_HISTORY_MANIFEST_FILE,
  isJobStatsHistoryDailyShardPath,
  jobStatsHistoryManifestCurrentDate,
  isSafeJobStatsHistoryShardRewrite,
} from '../lib/job-stats-history-store.mjs';
import {
  isProvenArchiveMovePrune,
  isSafeSourceGeographyPrune,
  pairedExpiredSlicePath,
} from '../lib/crawler-slice-integrity.mjs';
import { expiredSliceKeyOf, expiredSliceNamesForKey } from '../lib/expired-slice-names.mjs';
import { EVENTS_DATASET_FILE, EVENTS_PARTS_DIR, measureEventsDataset } from '../lib/events-dataset-split.mjs';

// Path-glob dei file-dati protetti. I file che cambiano size legittimamente
// (snapshot rigenerati, cache volatili) restano coperti: la soglia size+pct li
// salva dai falsi positivi. L'unica eccezione semantica è uno shard storico
// job-stats: viene ammesso solo dopo la stessa prova di contatori, campi,
// cutoff e snapshot usata dal writer.
const DATA_PREFIXES = ['data/', 'public/data/'];

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

/** Byte-size di un blob a un dato ref, o null se il path non esiste lì. */
function sizeAt(ref, file) {
  try {
    // `git cat-file -s ref:path` = size del blob senza materializzarlo (veloce).
    const out = execFileSync('git', ['cat-file', '-s', `${ref}:${file}`], {
      encoding: 'utf8',
    }).trim();
    const n = parseInt(out, 10);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null; // path assente a quel ref (file nuovo / cancellato)
  }
}

function blobAt(ref, file) {
  try {
    return execFileSync('git', ['cat-file', 'blob', `${ref}:${file}`], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

function currentZurichDate() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Zurich',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function isSafeJobStatsHistoryRewriteAtRefs(beforeSha, afterSha, file, currentDate, compactionCurrentDate) {
  if (!isJobStatsHistoryDailyShardPath(file)) return false;
  const shardName = String(file).replace(/\\/g, '/').split('/').at(-1) || '';
  const shardDate = shardName.slice(0, -'.json'.length);
  if (shardDate >= currentDate) return false;
  const previousRaw = blobAt(beforeSha, file);
  const nextRaw = blobAt(afterSha, file);
  return previousRaw !== null
    && nextRaw !== null
    && isSafeJobStatsHistoryShardRewrite(previousRaw, nextRaw, {
      // Full age compaction is allowed only when the after-ref manifest
      // attests the same run date used by the producer. Locale-only rewrites
      // retain their existing proof when older manifests are unavailable.
      currentDate: compactionCurrentDate,
    });
}

function isSafeCrawlerSliceRewriteAtRefs(beforeSha, afterSha, file) {
  const expiredFile = pairedExpiredSlicePath(file);
  if (!expiredFile) return false;
  const previousRaw = blobAt(beforeSha, file);
  const nextRaw = blobAt(afterSha, file);
  if (previousRaw === null || nextRaw === null) return false;
  if (
    /^data\/jobs\/by-crawler\/(?:swiss-re|buehler)\.json$/u.test(file)
    && isSafeSourceGeographyPrune(file, previousRaw, nextRaw)
  ) return true;
  // Housekeeping archives removed jobs into the paired expired slice of the
  // same push. Its URL proof stays in the writer's runner, but the move itself
  // is visible here: reverting only the active half re-creates duplicates
  // that break assembly (#9876). Anything not archived stays a violation.
  const expiredAfterRaw = expiredArchiveRawAt(afterSha, expiredFile);
  return expiredAfterRaw !== null
    && isProvenArchiveMovePrune(file, previousRaw, nextRaw, expiredAfterRaw);
}

/**
 * The paired archive at `ref` as ONE JSON array: the monolith plus every
 * `<key>.shard-NNN.json` (scripts/lib/expired-slice-store.mjs). A crawler
 * whose monolith stopped growing archives its removals into the open shard,
 * so the monolith alone would not prove the move.
 */
function expiredArchiveRawAt(ref, expiredFile) {
  const dir = expiredFile.slice(0, expiredFile.lastIndexOf('/'));
  const key = expiredSliceKeyOf(expiredFile);
  let names = [];
  try {
    names = git(['ls-tree', '--name-only', `${ref}:${dir}`]).split('\n').filter(Boolean);
  } catch {
    return blobAt(ref, expiredFile);
  }
  const files = expiredSliceNamesForKey(names, key);
  // No shard listed: the paired monolith alone, exactly as before the store.
  if (files.length <= 1) return blobAt(ref, expiredFile);
  const rows = [];
  for (const name of files) {
    const raw = blobAt(ref, `${dir}/${name}`);
    if (raw === null) return null;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    if (!Array.isArray(parsed)) return null;
    rows.push(...parsed);
  }
  return JSON.stringify(rows);
}

/** Indice degli eventi e parti nominate dall'indice, o null se a quel ref non c'è. */
function eventsDatasetAt(ref) {
  const raw = blobAt(ref, EVENTS_DATASET_FILE);
  return raw === null ? null : measureEventsDataset(raw, (part) => blobAt(ref, `data/${part}`));
}

/**
 * data/events.json e le sue parti sono UN dataset: il singolo file cala senza
 * perdere niente quando il dataset si divide (2026-12-30, 67 MB -> 0,6 MB: il
 * guard ha annullato la divisione) o quando gli eventi finiti passano
 * dall'agenda di una fonte all'archivio. Ripristinare una parte sola, poi,
 * lascia l'indice con un conteggio sbagliato e nessuno legge più gli eventi.
 * Qui contano il totale e il fatto che il dataset si legga ancora; la
 * violazione è sempre sull'indice, e il restore riporta anche le parti.
 */
function eventsDatasetViolation(beforeSha, afterSha) {
  const previous = eventsDatasetAt(beforeSha);
  const next = eventsDatasetAt(afterSha);
  if (previous === null) return null; // creato da questo push
  if (next === null) {
    return { file: EVENTS_DATASET_FILE, prevBytes: previous.bytes, newBytes: 0, shrinkPct: 100, reason: 'the events index was deleted' };
  }
  const truncated = isCatastrophicAccumulatorShrink(previous.bytes, next.bytes);
  // Un dataset già rotto prima del push non è colpa del push: ripristinarlo
  // non lo aggiusterebbe.
  const broken = previous.broken === null ? next.broken : null;
  if (!truncated && broken === null) return null;
  return {
    file: EVENTS_DATASET_FILE,
    prevBytes: previous.bytes,
    newBytes: next.bytes,
    shrinkPct: Math.round(accumulatorShrinkPct(previous.bytes, next.bytes) * 10) / 10,
    ...(broken === null ? {} : { reason: broken }),
  };
}

/**
 * Commit di main nell'intervallo coi file di dati che toccano, dal più recente.
 * Se la storia non si legge resta il solo confronto con `beforeSha`.
 */
function dataCommitsInRange(beforeSha, afterSha) {
  try {
    const log = String(git([
      // --no-renames: riconoscere le rinomine scaricherebbe i blob uno per uno.
      'log', '--first-parent', '--diff-merges=first-parent', '--no-renames', '--format=%x00%H', '--name-only',
      `${beforeSha}..${afterSha}`, '--',
      ...DATA_PREFIXES.map((prefix) => prefix.slice(0, -1)),
    ]) ?? '');
    return log.split('\0').slice(1).map((entry) => {
      const [sha, ...files] = entry.split('\n').map((line) => line.trim()).filter(Boolean);
      return { sha, files: new Set(files) };
    });
  } catch (error) {
    process.stderr.write(`::warning::guard-data-integrity: versioni intermedie non leggibili, confronto solo con la base: ${String(error).slice(0, 160)}\n`);
    return [];
  }
}

/**
 * Versioni con cui confrontare `afterSha`, dalla più recente, ciascuna col
 * push che l'ha sostituita. Il commit più recente che tocca il file dà il
 * contenuto di `afterSha`, quindi non è una versione precedente.
 */
function earlierVersions(beforeSha, afterSha, commits) {
  return [...commits.slice(1), beforeSha].map((ref, index) => ({
    ref,
    origin: {
      ...(ref === beforeSha ? {} : { restoreRef: ref }),
      ...(commits[index] && commits[index] !== afterSha ? { culprit: commits[index] } : {}),
    },
  }));
}

const isEventsDatasetFile = (file) => file === EVENTS_DATASET_FILE || file.startsWith(`${EVENTS_PARTS_DIR}/`);

export function main() {
  const args = process.argv.slice(2);
  const failClosed = args.includes('--fail-closed');
  const [beforeSha, afterSha] = args.filter((arg) => arg !== '--fail-closed');
  if (!beforeSha || !afterSha) {
    console.error('usage: guard-data-integrity.mjs [--fail-closed] <beforeSha> <afterSha>');
    process.exit(2);
  }
  // Push su branch nuovo / primo commit: before = 000…0 → niente baseline, skip.
  if (/^0+$/.test(beforeSha)) {
    console.log('[]');
    return;
  }

  // Force-push / orphan BEFORE guard: se BEFORE non è antenato di AFTER
  // (force-push o merge-queue con history riscritta), git diff fallirebbe →
  // il catch restituirebbe [] silenziosamente → guard cieco senza segnale.
  // Emettiamo ::warning:: esplicito invece (visibile nei log Actions).
  try {
    git(['merge-base', '--is-ancestor', beforeSha, afterSha]);
  } catch {
    if (failClosed) {
      process.stderr.write(
        `guard-data-integrity: cannot prove ${beforeSha.slice(0, 8)} is an ancestor of ${afterSha.slice(0, 8)}; refusing candidate.\n`,
      );
      process.exitCode = 1;
      return;
    }
    process.stderr.write(
      `::warning::guard-data-integrity: BEFORE ${beforeSha.slice(0, 8)} non è antenato di AFTER — force-push / orphan rilevato, diff saltato, guard cieco su questo push.\n`
    );
    console.log('[]');
    return;
  }

  // File cambiati nel range, ristretti ai prefissi dati.
  let changed = [];
  try {
    changed = git(['diff', '--name-only', beforeSha, afterSha])
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((f) => DATA_PREFIXES.some((p) => f.startsWith(p)));
  } catch (e) {
    if (failClosed) {
      process.stderr.write(`guard-data-integrity: cannot inspect candidate diff: ${String(e).slice(0, 160)}\n`);
      process.exitCode = 1;
      return;
    }
    console.error(`diff fallito: ${String(e).slice(0, 160)}`);
    console.log('[]');
    return;
  }

  const manifestRaw = blobAt(afterSha, JOB_STATS_HISTORY_MANIFEST_FILE);
  const compactionCurrentDate = manifestRaw === null
    ? ''
    : jobStatsHistoryManifestCurrentDate(manifestRaw, { notAfterDate: currentZurichDate() });
  const currentDate = compactionCurrentDate || new Date().toISOString().slice(0, 10);
  const violations = [];
  // --fail-closed giudica un candidato intero, non una serie di push.
  const commits = failClosed ? [] : dataCommitsInRange(beforeSha, afterSha);
  const versionsOf = (touches) => earlierVersions(beforeSha, afterSha, commits.filter(touches).map(({ sha }) => sha));
  if (changed.some(isEventsDatasetFile)) {
    for (const { ref, origin } of versionsOf(({ files }) => [...files].some(isEventsDatasetFile))) {
      const violation = eventsDatasetViolation(ref, afterSha);
      if (!violation) continue;
      violations.push({ ...violation, ...origin });
      break;
    }
    changed = changed.filter((file) => !isEventsDatasetFile(file));
  }
  for (const file of changed) {
    const prevBytes = sizeAt(beforeSha, file);
    const newBytes = sizeAt(afterSha, file);
    const shardName = String(file).replace(/\\/g, '/').split('/').at(-1) || '';
    const shardDate = shardName.slice(0, -'.json'.length);
    const isHistoricalJobStatsShard = isJobStatsHistoryDailyShardPath(file)
      && shardDate < currentDate
      && newBytes != null;
    const isSafeJobStatsHistoryRewriteSince = (ref) => isHistoricalJobStatsShard
      && isSafeJobStatsHistoryRewriteAtRefs(ref, afterSha, file, currentDate, compactionCurrentDate);
    if (failClosed && isHistoricalJobStatsShard && prevBytes != null && !isSafeJobStatsHistoryRewriteSince(beforeSha)) {
      violations.push({
        file,
        prevBytes,
        newBytes,
        reason: 'historical job stats shard rewrite did not preserve its semantic proof',
      });
      continue;
    }
    if (newBytes == null) continue; // cancellato: non è un troncamento
    for (const { ref, origin } of versionsOf(({ files }) => files.has(file))) {
      const versionBytes = ref === beforeSha ? prevBytes : sizeAt(ref, file);
      if (versionBytes == null) continue; // non esisteva ancora
      if (!isCatastrophicAccumulatorShrink(versionBytes, newBytes, {
        floorBytes: ACCUMULATOR_SANITY_FLOOR_BYTES,
        maxShrinkPct: ACCUMULATOR_MAX_SHRINK_PCT,
      })) continue;
      // The writer intentionally re-keys historical titles or age-compacts
      // expired verbose fields only after proving the relevant invariants.
      // Keep the generic byte guard fail-closed for every other data path.
      if (isSafeJobStatsHistoryRewriteSince(ref)) continue;
      // A source-geography migration can legitimately remove legacy foreign
      // jobs after the filter is applied, and housekeeping can archive dead
      // listings into the paired expired slice. Both proofs are exact and
      // closed-world; all other slice shrinks remain errors.
      if (isSafeCrawlerSliceRewriteAtRefs(ref, afterSha, file)) continue;
      const shrinkPct = accumulatorShrinkPct(versionBytes, newBytes);
      violations.push({
        file,
        prevBytes: versionBytes,
        newBytes,
        shrinkPct: Math.round(shrinkPct * 10) / 10,
        ...origin,
      });
      break;
    }
  }

  process.stdout.write(JSON.stringify(violations));
}

// Esegui solo come CLI (non quando importato dai test → evita di lanciare git).
if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main();
}
