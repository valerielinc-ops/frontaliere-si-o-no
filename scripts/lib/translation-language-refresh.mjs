/**
 * «Translate this slot again» for a published text in the wrong language that
 * the completeness predicate cannot see.
 *
 * Kept apart from translation-incomplete.mjs on purpose: `needsRetranslation`
 * takes a job out of the sitemap, the sector hubs and the job alerts, and these
 * pages are live and indexed. Nothing is flagged and nothing is unpublished:
 * the free local translation queue derives the slots from the stored text,
 * behind every new ad, and the published text stays until a checked
 * translation replaces it.
 */
import { randomUUID } from 'node:crypto';
import { functionWordLanguage } from './function-word-language.mjs';
import { normalizeJobLocale, sourceLocaleTextForTranslation } from './job-locale-utils.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'];

/**
 * The language of the crawled description, which overrules a `sourceLang` that
 * says otherwise (a SECO ad filed `fr` with an Italian body).
 */
export function writtenSourceLang(job) {
  return functionWordLanguage(job?.description) || normalizeJobLocale(job?.sourceLang) || 'it';
}

/**
 * @param {object} job
 * @returns {{ locale: string, field: 'description', sourceLang: string }[]}
 */
export function languageRefreshSlots(job) {
  if (!job || job.localeMismatchSuppressed) return [];
  const sourceLang = writtenSourceLang(job);
  const wrong = LOCALES.filter((locale) => {
    if (locale === sourceLang) return false;
    const found = functionWordLanguage(job.descriptionByLocale?.[locale]);
    return found !== '' && found !== locale;
  });
  if (wrong.length === 0) return [];
  // A bilingual or unreadable source is not one to translate from.
  const source = sourceLocaleTextForTranslation({ ...job, sourceLang }, 'description');
  if (functionWordLanguage(source) !== sourceLang) return [];
  return wrong.map((locale) => ({ locale, field: 'description', sourceLang }));
}

function slotKey(jobId, field, locale) {
  return JSON.stringify([jobId, field, locale]);
}

/**
 * Follow the first complete scan in the persisted negative cache. Membership
 * and baseline counts stay fixed while worker responses and writes accumulate.
 * The language verdict is measured at scan time, before this pass's writes.
 */
export function trackLanguageRefreshCohort(saved) {
  let state = saved?.version === 1 && saved.baselines ? saved : null;
  let baselineId = state && Object.keys(state.baselines).sort()[0];
  let changed = false;
  const jobs = new Map();
  const observed = new Map();
  const seen = new Set();
  const duplicate = new Set();

  function index() {
    for (const slot of Object.values(state.baselines[baselineId].slots)) {
      if (!jobs.has(slot.jobId)) jobs.set(slot.jobId, []);
      jobs.get(slot.jobId).push(slot);
    }
  }
  if (baselineId) index();

  return {
    get state() { return baselineId ? state : null; },
    consumeChanges() {
      const pending = changed;
      changed = false;
      return pending;
    },
    start(candidates, createdAt, runId) {
      if (baselineId || !candidates.length) return;
      const slots = {};
      for (const { job, slots: candidateSlots } of candidates) {
        if (typeof job.id !== 'string' || !job.id || duplicate.has(job.id)) continue;
        for (const { field, locale } of candidateSlots) {
          slots[slotKey(job.id, field, locale)] = { jobId: job.id, field, locale };
        }
      }
      if (!Object.keys(slots).length) return;
      // Concurrent first scans are independent baselines. The Git JSON merge
      // retains both object keys, and later readers elect the earliest one.
      // Per-slot progress is keyed too, so concurrent updates merge by slot.
      baselineId = `${createdAt}/${runId ?? 'local'}/${randomUUID()}`;
      state = {
        version: 1,
        baselines: { [baselineId]: { createdAt, runId: runId ?? null, slots } },
        progress: {},
      };
      changed = true;
      index();
      for (const slot of Object.values(slots)) observed.set(slot, 'wrong');
    },
    observe(job) {
      const id = job?.id;
      if (!id || (baselineId && !jobs.has(id))) return;
      if (seen.has(id)) duplicate.add(id);
      seen.add(id);
      for (const slot of jobs.get(id) ?? []) {
        const language = functionWordLanguage(job.descriptionByLocale?.[slot.locale]);
        const verdict = !language || duplicate.has(id) ? 'unknown' : language === slot.locale ? 'correct' : 'wrong';
        observed.set(slot, verdict);
      }
    },
    mark({ job, field, locale }, kind) {
      if (!baselineId || duplicate.has(job?.id)) return;
      const key = slotKey(job?.id, field, locale);
      if (!state.baselines[baselineId].slots[key]) return;
      const progress = ((state.progress ??= {})[baselineId] ??= {});
      const slotProgress = (progress[key] ??= {});
      if (slotProgress[kind]) return;
      slotProgress[kind] = true;
      changed = true;
    },
    report(completeScan) {
      const { createdAt, runId, slots } = state.baselines[baselineId];
      const progress = state.progress?.[baselineId] ?? {};
      const locales = Object.fromEntries(LOCALES.map((locale) => [locale, {
        candidates: 0, attempted: 0, accepted: 0, wrong: 0, correct: 0, missing: 0, unknown: 0,
      }]));
      for (const [key, slot] of Object.entries(slots)) {
        const counts = locales[slot.locale];
        counts.candidates++;
        if (progress[key]?.attempted) counts.attempted++;
        if (progress[key]?.accepted) counts.accepted++;
        counts[observed.get(slot) ?? (completeScan ? 'missing' : 'unknown')]++;
      }
      return { baselineId, createdAt, runId, completeScan, locales };
    },
  };
}
