/**
 * crawler-retranslation-baseline — a crawler may raise `needsRetranslation`
 * only when the job's source text changed or its translations are incomplete.
 *
 * WHAT WAS MEASURED (2026-09-26, the 24 "Auto-update crawler group" commits
 * between 13:50Z and 15:19Z): 9.223 records went from unflagged to flagged,
 * and on 9.105 of them (98,7%) title, description and source language were
 * byte-identical after whitespace normalisation. On group 03 alone, 401 of the
 * 516 new flags were cleared by the next translate-pending run without a
 * single character of `titleByLocale`/`descriptionByLocale` changing.
 *
 * WHY. The flag has many writers on the crawler path — the localization step
 * with `SKIP_AI_TRANSLATION=1` (the dispatch default of every crawler group)
 * flags every job it force-localizes, `hardenJobLocaleFields` re-runs its
 * wrong-language detectors on stored slots, the slice writer's word-list
 * quality gate — and each re-judges translations that have not changed since
 * the last crawl accepted them. The consumer has ONE arbiter: translate-pending
 * (`reconcileRetranslationState` in relocalize-pending-jobs.mjs) clears the
 * flag from every slice record that passes `isIncomplete()` before it
 * translates anything. So a crawler flag on an unchanged, complete record is
 * erased one run later with no repair, re-raised on the next crawl, and in
 * between it sorts ahead of genuinely untranslated jobs in a queue drained
 * ~900 jobs per run.
 *
 * THE RULE, applied at the crawler slice boundary (writeJobsCrawlerSlice):
 * a flag is kept when the record was already flagged before this run, when it
 * is new, when its source text changed (normalised hash below), or when
 * `isIncomplete()` says there is translation work. It is dropped only when
 * none of these hold — i.e. exactly when translate-pending would clear it
 * unrepaired. A real source change keeps its flag even with complete-looking
 * translations (they translate the OLD text: measured case, a title that
 * became a different role while every locale still held the previous one).
 *
 * THE BASELINE is the slice as it stood when this process first read it —
 * the committed state of the previous run. It must be captured before
 * `seedCrawlerSlicesFromDataJobs` overwrites the slice with the merged
 * working set (after that, "previous" and "current" are the same text and
 * every source change would look unchanged). Both `readExistingCrawlerJobs`
 * (first read of every crawler runner) and the seed record it; first record
 * per key wins, later records are ignored by construction.
 *
 * Dependency-free (node:crypto and the zero-dependency description clean-up
 * only) so dedicated-crawler-common and the assembler can both import it
 * without an import cycle; the completeness verdict is injected by the caller.
 */
import { createHash } from 'node:crypto';
import { cleanCrawlerArtifacts, normalizeDescriptionBullets } from './description-artifacts.mjs';

/** @type {Map<string, Map<string, { flagged: boolean, hash: string }>>} */
const baselines = new Map();

function normalizeSourceText(value) {
  return String(value ?? '')
    .normalize('NFC')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;| /gi, ' ')
    // Markdown/list scaffolding is formatting, not wording.
    .replace(/^[ \t]*(?:#{1,6}|[-*•·]|\d+[.)])[ \t]+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** The clean-up is stable after two passes on every stored description. */
const MAX_CLEAN_UP_PASSES = 5;

/**
 * The description as writeJobsCrawlerSlice stores it: the same two clean-up
 * steps it applies before writing. The baseline is a stored slice, already
 * cleaned; the records judged against it are this run's crawl, not yet
 * cleaned. Hashing them raw made every description the clean-up rewrites
 * — inline bullets split onto their own lines, section headers moved to a line
 * start, a duplicated paragraph dropped — look like a changed source
 * (2026-10-14, Decathlon: 45 of 45 live descriptions hashed differently raw,
 * 0 of 45 after the clean-up; the crawler flagged them and the slice writer
 * kept the flags as "source changed").
 *
 * Repeated until the text stops changing: one pass is not idempotent. On
 * 2026-12-23 a second pass rewrote 583 of 35.035 stored descriptions, so the
 * stored text (cleaned twice here) never hashed like the crawl of the same ad
 * (cleaned once) and its flag came back on every crawl, 235 times in three
 * days on records identical but for their timestamps.
 */
function writtenDescription(value) {
  let text = String(value ?? '');
  for (let pass = 0; pass < MAX_CLEAN_UP_PASSES; pass += 1) {
    const cleaned = normalizeDescriptionBullets(cleanCrawlerArtifacts(text)) || '';
    if (cleaned === text) break;
    text = cleaned;
  }
  return text;
}

/**
 * The description's paragraphs, normalised and sorted: the same paragraphs in
 * a different order are the same source. Staffing agencies serve their
 * paragraphs in a different order on every visit (2026-10-13: 1566 sta.jobs,
 * 773 Stellentreff, 682 Stellenpartner descriptions changed only in order in
 * one crawl wave); an order-sensitive hash re-raised `needsRetranslation` on
 * all of them every crawl. The baseline is recomputed in-process from the
 * stored slice with this same function, so the change raises no flag by
 * itself. A paragraph repeated is the same source too: crawled bodies carry
 * repeated lines that the stored slice no longer has (2026-10-14, Senevita:
 * 198 of 204 live descriptions equal the stored ones as a set of paragraphs,
 * not as a list), and a repeated line is no new wording to translate.
 */
function normalizeSourceParagraphs(value) {
  const paragraphs = String(writtenDescription(value))
    .split(/\n+/)
    .map(normalizeSourceText)
    .filter(Boolean);
  return [...new Set(paragraphs)].sort().join('\n');
}

/**
 * Hash of the text a translation is made FROM: source language, title and
 * description, normalised so a whitespace / markup / case rewrite of the same
 * words hashes identically (the "formal only" class of change).
 */
export function retranslationSourceHash(job) {
  const sourceLang = String(job?.sourceLang || 'it').trim().toLowerCase() || 'it';
  const title = job?.title || job?.titleByLocale?.[sourceLang] || '';
  const description = job?.description || job?.descriptionByLocale?.[sourceLang] || '';
  return createHash('sha256')
    .update(JSON.stringify([sourceLang, normalizeSourceText(title), normalizeSourceParagraphs(description)]))
    .digest('hex');
}

function identityKeys(job) {
  const keys = [];
  const id = String(job?.id || '').trim();
  const url = String(job?.url || '').trim();
  if (id) keys.push(`id:${id}`);
  if (url) keys.push(`url:${url}`);
  return keys;
}

/**
 * Project stored records to what the rule needs. A projection, not the
 * records: later pipeline steps mutate the objects they were read into.
 */
export function snapshotRetranslationBaseline(jobs) {
  const snapshot = new Map();
  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (!job || typeof job !== 'object') continue;
    const entry = { flagged: job.needsRetranslation === true, hash: retranslationSourceHash(job) };
    for (const key of identityKeys(job)) {
      if (!snapshot.has(key)) snapshot.set(key, entry);
    }
  }
  return snapshot;
}

/**
 * Record the pre-run slice of `crawlerKey`. First call per key wins.
 * @returns {boolean} true when this call recorded the baseline
 */
export function recordRetranslationBaseline(crawlerKey, jobs) {
  const key = String(crawlerKey || '').trim();
  if (!key || baselines.has(key)) return false;
  baselines.set(key, snapshotRetranslationBaseline(jobs));
  return true;
}

export function getRetranslationBaseline(crawlerKey) {
  return baselines.get(String(crawlerKey || '').trim()) || null;
}

/**
 * Find the previous-run projection for one job without exposing the identity
 * fallback order to every flag writer. Returns null when the crawler/job was
 * absent from the recorded baseline, so callers can fail closed.
 */
export function getRetranslationBaselineEntry(crawlerKey, job) {
  const baseline = getRetranslationBaseline(crawlerKey);
  if (!baseline) return null;
  return identityKeys(job).map((key) => baseline.get(key)).find(Boolean) || null;
}

/** Test seam: the registry is process-wide by design. */
export function _resetRetranslationBaselines() {
  baselines.clear();
}

/**
 * Drop the `needsRetranslation` flags this run raised on records whose source
 * text is unchanged and whose translations are complete. Mutates `jobs`.
 *
 * @param {object[]} jobs
 * @param {Map|object[]|null} baseline  a snapshot, or the pre-run records
 * @param {{ isIncomplete: (job: object) => boolean }} deps
 */
export function dropSpuriousRetranslationFlags(jobs, baseline, { isIncomplete } = {}) {
  if (typeof isIncomplete !== 'function') {
    throw new TypeError('dropSpuriousRetranslationFlags: isIncomplete is required');
  }
  const snapshot = baseline instanceof Map ? baseline : snapshotRetranslationBaseline(baseline);
  const report = {
    flagged: 0,
    dropped: 0,
    keptNoBaseline: 0,
    keptUnattributed: 0,
    keptAlreadyFlagged: 0,
    keptSourceChanged: 0,
    keptIncomplete: 0,
  };
  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (!job || job.needsRetranslation !== true) continue;
    report.flagged += 1;
    const keys = identityKeys(job);
    if (keys.length === 0) { report.keptUnattributed += 1; continue; }
    const previous = keys.map((key) => snapshot.get(key)).find(Boolean);
    if (!previous) { report.keptNoBaseline += 1; continue; }
    if (previous.flagged) { report.keptAlreadyFlagged += 1; continue; }
    if (previous.hash !== retranslationSourceHash(job)) { report.keptSourceChanged += 1; continue; }
    if (isIncomplete(job)) { report.keptIncomplete += 1; continue; }
    delete job.needsRetranslation;
    report.dropped += 1;
  }
  return report;
}
