/**
 * translation-publication-hold — soglia di ammissione dei job di agenzia.
 *
 * DECISIONE DEL PROPRIETARIO (2026-10-03): «Soglia di ammissione: ammetto job
 * di agenzia solo finché c'è capacità di traduzione: quelli in eccesso restano
 * fuori finché non sono tradotti.» Quattro crawler di agenzia (fachkraft, sta,
 * stellentreff, stellenpartner) portavano da soli ~6.200 job di origine tedesca
 * con il titolo copiato in it/en/fr: più di quanti translate-pending ne
 * traduca, e la maggioranza degli slot titolo non tradotti del ratchet
 * `tests/job-locale-consistency.test.ts`.
 *
 * `seco-jobroom` (2026-10-31) entra nella stessa soglia per la stessa ragione:
 * ~2.300 job di una sola volta, di cui due terzi di origine tedesca.
 *
 * CONTRATTO. Un job di uno di questi crawler che ARRIVA con un titolo non
 * tradotto resta nello slice (quindi nella coda di translate-pending, che legge
 * gli slice) ma non entra nella pubblicazione: niente pagina, sitemap, hub,
 * conteggi, feed, alert. Appena tutti i suoi titoli sono tradotti viene
 * pubblicato come un job nuovo. Nessun job esce per sempre per questo motivo e
 * nessuna traduzione va persa: il job non lascia mai lo slice.
 *
 * STATO. Il crawler (writeJobsCrawlerSlice) timbra `translationHoldSince` sui
 * soli job NUOVI che arrivano non tradotti. Un job che c'era già (pubblicato dal
 * codice di prima, oppure già rilasciato) non viene mai trattenuto: toglierlo
 * dalla pubblicazione renderebbe 404 (o soft landing) un URL già servito.
 * Questa è anche la regola di transizione: gli slice scritti prima di questo
 * cambio non hanno timbri, quindi tutto ciò che è già online resta online.
 *
 * Il timbro da solo non trattiene: trattiene `timbro && titoli non tradotti`,
 * valutato al momento della lettura (assemblaggio, mining degli slug, archivio
 * degli scaduti). Così un job tradotto da translate-pending viene pubblicato al
 * deploy successivo anche prima che qualcuno tolga il timbro, e il rilascio
 * (`releaseTranslatedHolds`, chiamato da translate-pending e dal crawler) serve
 * a renderlo definitivo e a dargli l'orologio di novità `translationHoldReleasedAt`.
 *
 * «TITOLO TRADOTTO» riusa i predicati condivisi, non ne inventa uno:
 * `hasUsableTitle` (translation-quality.mjs, soglia del validatore di deploy),
 * `isTitleSourceCopy` e `titleContainsLlmReasoning` (job-locale-core.mjs, gli
 * stessi con cui `scripts/fix-untranslated-titles.mjs` mette in coda i titoli).
 * Deliberatamente NON `titleLooksUntranslated()` intero: i suoi segnali lessicali
 * (residui composti, parole funzione) non hanno un traduttore che li chiuda per
 * certo — la valvola di resa `localeMismatchSuppressed` toglie il job dalla coda
 * di Argos e di 2b — e un job trattenuto per un residuo potrebbe restare fuori
 * per sempre. Ogni condizione qui sotto invece è nella coda di un traduttore che
 * non si arrende: copia/ragionamento LLM in fix-untranslated-titles (fasi 2a.2 e
 * 2d, ogni run), slot mancante via `needsRetranslation` dell'assemblatore (2b).
 *
 * TITOLO GIÀ NELLA LINGUA DELLO SLOT. «Key Account Manager» in un annuncio
 * francese è già il titolo inglese: il traduttore lo restituisce identico e la
 * copia non si chiude mai (51 job fermi il 2026-12-30, il più vecchio da 55
 * giorni). Il rilascio riceve perciò `isTitleInLocale`, il rilevatore di lingua
 * dei titoli: con quella prova la copia vale come tradotta. Lo passa solo
 * `scripts/release-translation-holds.mjs`, perché il rilevatore ha una
 * dipendenza npm che questo modulo non può importare; all'arrivo il job resta
 * trattenuto fino al primo giro di translate-pending.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_JOB_LOCALES,
  isTitleSourceCopy,
  titleContainsLlmReasoning,
} from './job-locale-core.mjs';
// Keep this reader dependency-free: the social confirmation workflow loads it
// without npm install, so the full locale utility (which uses html-entities)
// must not enter its import closure.
import { jobTitleSourceLang } from './job-title-source-locale.mjs';
import { hasUsableTitle } from './translation-quality.mjs';
import { buildStableJobIdentity } from './job-identity.mjs';
import { previousRunSliceJobs } from './crawler-previous-run-slice.mjs';

/**
 * I crawler di agenzia ammessi solo a traduzione avvenuta. Un'unica lista:
 * chiave del crawler = `companyKey` dei suoi job = nome dello slice.
 */
export const TRANSLATION_HOLD_CRAWLER_KEYS = Object.freeze([
  'fachkraft',
  'seco-jobroom',
  'sta',
  'stellenpartner',
  'stellentreff',
]);
const HOLD_KEY_SET = new Set(TRANSLATION_HOLD_CRAWLER_KEYS);

/** ISO del primo crawl in cui il job è arrivato non tradotto. */
export const TRANSLATION_HOLD_FIELD = 'translationHoldSince';
/** ISO del rilascio: l'orologio di novità del job una volta pubblicato. */
export const TRANSLATION_HOLD_RELEASED_FIELD = 'translationHoldReleasedAt';

/**
 * translate-pending deve vedere anche i job trattenuti in data/jobs.json: la
 * fase 2b (relocalize-pending-jobs.mjs) e i marcatori leggono quel file, non
 * gli slice. Con questa variabile a '1' l'assemblatore li include; il default
 * (deploy, test, alert) li esclude.
 */
export const INCLUDE_TRANSLATION_HELD_ENV = 'JOBS_INCLUDE_TRANSLATION_HELD';

export function includeTranslationHeldFromEnv(env = process.env) {
  return String(env?.[INCLUDE_TRANSLATION_HELD_ENV] || '') === '1';
}

function normalizeKey(value) {
  return String(value || '').trim().toLowerCase();
}

export function isTranslationHoldCrawlerKey(crawlerKey) {
  return HOLD_KEY_SET.has(normalizeKey(crawlerKey));
}

export function isTranslationGatedJob(job) {
  return HOLD_KEY_SET.has(normalizeKey(job?.companyKey));
}

/**
 * Locale il cui titolo non è ancora pubblicabile: slot assente o troppo corto,
 * copia del titolo sorgente, oppure ragionamento di un LLM al posto del titolo.
 *
 * @param {object} job
 * @param {{ isTitleInLocale?: (title: string, locale: string) => boolean }} [opts]
 *   prova che il titolo è già scritto nella lingua dello slot: una copia del
 *   titolo sorgente con questa prova non è in attesa di nessuna traduzione
 * @returns {string[]}
 */
export function untranslatedTitleLocales(job, { isTitleInLocale = () => false } = {}) {
  const titles = job?.titleByLocale && typeof job.titleByLocale === 'object' ? job.titleByLocale : {};
  const sourceLang = jobTitleSourceLang(job);
  const crawledTitle = String(job?.title || '').trim();
  const sourceTitle = String(titles[sourceLang] || crawledTitle).trim();
  const pending = [];
  for (const locale of DEFAULT_JOB_LOCALES) {
    const title = String(titles[locale] || '').trim();
    if (locale === sourceLang) {
      if (!hasUsableTitle(title || crawledTitle)) pending.push(locale);
      continue;
    }
    if (
      !hasUsableTitle(title)
      || titleContainsLlmReasoning(title)
      || ((isTitleSourceCopy(title, sourceTitle) || isTitleSourceCopy(title, crawledTitle))
        && !isTitleInLocale(title, locale))
    ) {
      pending.push(locale);
    }
  }
  return pending;
}

export function hasPublishableTitles(job, opts) {
  return untranslatedTitleLocales(job, opts).length === 0;
}

/**
 * Il job è fuori dalla pubblicazione in questo momento?
 *
 * @param {object} job
 * @returns {boolean}
 */
// This is an independent admission requirement and translation cannot release it.
export function isEmployerAttributionHeld(job) {
  return job?.employerAttributionHold === true;
}

export function isWorkplaceVerificationHeld(job) {
  const hold = job?.workplaceVerificationHold;
  return job?.companyKey === 'medimeo' && hold?.kind === 'medimeo-source-workplace-unresolved';
}

export function canPublishIgnoringTranslationHold(job) {
  return !isEmployerAttributionHeld(job) && !isWorkplaceVerificationHeld(job);
}

export function isHeldFromPublication(job) {
  return !canPublishIgnoringTranslationHold(job) || isHeldForTranslation(job);
}

function isHeldForTranslation(job) {
  return isTranslationGatedJob(job)
    && Boolean(job?.[TRANSLATION_HOLD_FIELD])
    && !hasPublishableTitles(job);
}

/**
 * @param {object[]} jobs
 * @returns {{ published: object[], held: object[] }}
 */
export function partitionHeldFromPublication(jobs) {
  const published = [];
  const held = [];
  for (const job of Array.isArray(jobs) ? jobs : []) {
    (isHeldFromPublication(job) ? held : published).push(job);
  }
  return { published, held };
}

/** Il solo filtro che i lettori diretti degli slice devono applicare. */
export function excludeHeldFromPublication(jobs) {
  return (Array.isArray(jobs) ? jobs : []).filter((job) => !isHeldFromPublication(job));
}

function release(job, nowIso) {
  delete job[TRANSLATION_HOLD_FIELD];
  if (!job[TRANSLATION_HOLD_RELEASED_FIELD]) job[TRANSLATION_HOLD_RELEASED_FIELD] = nowIso;
}

/**
 * Rilascia i job trattenuti i cui titoli sono ormai tutti tradotti: toglie il
 * timbro (l'ammissione diventa definitiva) e fissa l'orologio di novità.
 * Muta i job in place.
 *
 * @param {object[]} jobs
 * @param {{ now?: string, isTitleInLocale?: (title: string, locale: string) => boolean }} [opts]
 * @returns {number} job rilasciati
 */
export function releaseTranslatedHolds(jobs, { now = new Date().toISOString(), isTitleInLocale } = {}) {
  let released = 0;
  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (!job || !job[TRANSLATION_HOLD_FIELD] || !isTranslationGatedJob(job)) continue;
    if (!hasPublishableTitles(job, { isTitleInLocale })) continue;
    release(job, now);
    released++;
  }
  return released;
}

function lookupKeys(job) {
  const keys = new Set();
  const add = (value) => {
    const key = String(value || '').trim();
    if (key) keys.add(key);
  };
  add(buildStableJobIdentity(job));
  const url = String(job?.url || '').trim();
  if (url) add(`url-raw:${url}`);
  const id = String(job?.id || '').trim();
  if (id) add(`id-raw:${id}`);
  const slug = String(job?.slug || '').trim().toLowerCase();
  if (slug) add(`slug-raw:${slug}`);
  for (const value of Object.values(job?.slugByLocale || {})) {
    const s = String(value || '').trim().toLowerCase();
    if (s) add(`slug-raw:${s}`);
  }
  return keys;
}

/**
 * Indice multi-chiave dei job di uno slice, per ritrovare la versione
 * precedente di un job (stessa ricerca di applyTranslationHold).
 *
 * @param {object[]} jobs
 * @returns {Map<string, object>}
 */
export function indexTranslationHoldPriors(jobs) {
  const priorByKey = new Map();
  for (const prior of Array.isArray(jobs) ? jobs : []) {
    if (!prior || typeof prior !== 'object') continue;
    for (const key of lookupKeys(prior)) {
      if (!priorByKey.has(key)) priorByKey.set(key, prior);
    }
  }
  return priorByKey;
}

/**
 * @param {object} job
 * @param {Map<string, object>} priorByKey
 * @returns {object|null}
 */
export function findTranslationHoldPrior(job, priorByKey) {
  if (!job || typeof job !== 'object' || !(priorByKey instanceof Map)) return null;
  for (const key of lookupKeys(job)) {
    const prior = priorByKey.get(key);
    if (prior) return prior;
  }
  return null;
}

/**
 * Il job non è ancora ammesso in modo definitivo: porta il timbro (trattenuto,
 * oppure tradotto ma non ancora rilasciato), la sua versione nello slice su
 * disco lo porta, oppure è un arrivo nuovo con il titolo non tradotto, che
 * writeJobsCrawlerSlice timbrerà. Il registro immutabile degli slug registra
 * solo i job ammessi: un URL mai servito non deve entrarci, perché da lì
 * mine-all-job-slugs lo trasformerebbe in un soft landing anche dopo che il
 * job ha lasciato lo slice.
 *
 * @param {object} job
 * @param {Map<string, object>} priorByKey  indice dello slice del run precedente
 * @returns {boolean}
 */
export function isAwaitingAdmission(job, priorByKey) {
  if (!isTranslationGatedJob(job)) return false;
  if (job?.[TRANSLATION_HOLD_FIELD]) return true;
  const prior = findTranslationHoldPrior(job, priorByKey);
  if (prior) return Boolean(prior[TRANSLATION_HOLD_FIELD]);
  return !hasPublishableTitles(job);
}

const DEFAULT_SLICES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'data',
  'jobs',
  'by-crawler',
);

/**
 * Indice dei job degli slice di agenzia: l'autorità sull'ammissione, perché è
 * lì che writeJobsCrawlerSlice scrive il timbro. Conta lo slice del run
 * precedente (crawler-previous-run-slice.mjs): nel percorso dei runner
 * dedicati il seed ha già sostituito il file su disco con il working set di
 * questo run, dove ogni arrivo nuovo sembrerebbe già ammesso. Senza quel
 * record si legge il file. Uno slice assente o illeggibile conta come vuoto
 * (ogni arrivo non tradotto è in attesa).
 *
 * @param {{ slicesDir?: string, keys?: string[] }} [opts]
 * @returns {Map<string, object>}
 */
export function loadTranslationHoldPriorIndex({
  slicesDir = DEFAULT_SLICES_DIR,
  keys = TRANSLATION_HOLD_CRAWLER_KEYS,
} = {}) {
  const jobs = [];
  for (const key of keys) {
    if (!isTranslationHoldCrawlerKey(key)) continue;
    const slicePath = path.join(slicesDir, `${normalizeKey(key)}.json`);
    const previousRun = previousRunSliceJobs(slicePath);
    if (previousRun) {
      jobs.push(...previousRun);
      continue;
    }
    try {
      const data = JSON.parse(fs.readFileSync(slicePath, 'utf8'));
      const sliceJobs = Array.isArray(data) ? data : data?.jobs;
      if (Array.isArray(sliceJobs)) jobs.push(...sliceJobs);
    } catch { /* slice assente: nessun job ammesso da ritrovare */ }
  }
  return indexTranslationHoldPriors(jobs);
}

/**
 * isAwaitingAdmission con l'indice caricato al primo job di agenzia che ne ha
 * bisogno: un merge senza job di agenzia non legge nessuno slice.
 *
 * @param {{ slicesDir?: string }} [opts]
 * @returns {(job: object) => boolean}
 */
export function createAwaitingAdmissionCheck({ slicesDir } = {}) {
  const indexes = new Map();
  return (job) => {
    if (isEmployerAttributionHeld(job)) return true;
    if (!isTranslationGatedJob(job)) return false;
    if (job?.[TRANSLATION_HOLD_FIELD]) return true;
    const key = normalizeKey(job.companyKey);
    if (!indexes.has(key)) {
      indexes.set(key, loadTranslationHoldPriorIndex({ ...(slicesDir ? { slicesDir } : {}), keys: [key] }));
    }
    return isAwaitingAdmission(job, indexes.get(key));
  };
}

/**
 * I job che il prossimo deploy pubblicherà, per i riepiloghi del crawler
 * («URL pubblicati», «Offerte pubblicate»): un job in attesa di ammissione con
 * un titolo non tradotto resterà fuori dalla pubblicazione, quindi non è
 * un'offerta pubblicata. Stesso giudizio di writeJobsCrawlerSlice, prima che
 * timbri lo slice.
 *
 * @param {object[]} jobs
 * @param {{ slicesDir?: string }} [opts]
 * @returns {object[]}
 */
export function publishedOnNextDeploy(jobs, { slicesDir } = {}) {
  const awaiting = createAwaitingAdmissionCheck(slicesDir ? { slicesDir } : {});
  return (Array.isArray(jobs) ? jobs : []).filter(
    (job) => !isEmployerAttributionHeld(job) && !(awaiting(job) && !hasPublishableTitles(job)),
  );
}

/**
 * Timbra lo stato di ammissione al momento in cui il crawler scrive lo slice.
 *
 * - job già presente nello slice del run precedente e non trattenuto
 *   (pubblicato prima di questo cambio o già rilasciato): resta ammesso, anche
 *   se oggi il titolo è tornato una copia. Ritirare un URL già servito non è
 *   mai accettabile.
 * - job già trattenuto: resta trattenuto (stesso timbro) finché la copia che
 *   sta per essere scritta ha i titoli tradotti, poi viene rilasciato. Una
 *   copia precedente tradotta non basta: se il nuovo titolo è tornato una
 *   copia, è quello che il deploy pubblicherebbe.
 * - job nuovo: trattenuto se arriva con un titolo non tradotto.
 *
 * La ricerca del job precedente usa più chiavi (identità stabile, url, id,
 * slug): nel dubbio il job è considerato già visto, cioè ammesso. È il lato
 * sicuro: un falso «già visto» pubblica un job non tradotto, un falso «nuovo»
 * ritirerebbe un URL pubblico.
 *
 * Per un crawler che non è (più) nella lista i timbri vengono tolti, così una
 * chiave reinserita in futuro non può ritirare job pubblicati nel frattempo.
 *
 * @param {string} crawlerKey
 * @param {object[]} nextJobs   job che stanno per essere scritti (mutati)
 * @param {object[]} existingJobs job dello slice del run precedente
 * @param {{ now?: string }} [opts]
 * @returns {{ gated: boolean, held: number, newlyHeld: number, released: number, admittedOnArrival: number }}
 */
export function applyTranslationHold(crawlerKey, nextJobs, existingJobs, { now = new Date().toISOString() } = {}) {
  const stats = { gated: false, held: 0, newlyHeld: 0, released: 0, admittedOnArrival: 0 };
  const jobs = Array.isArray(nextJobs) ? nextJobs : [];
  if (!isTranslationHoldCrawlerKey(crawlerKey)) {
    for (const job of jobs) {
      if (job && job[TRANSLATION_HOLD_FIELD]) delete job[TRANSLATION_HOLD_FIELD];
    }
    return stats;
  }
  stats.gated = true;
  const priorByKey = indexTranslationHoldPriors(existingJobs);
  for (const job of jobs) {
    if (!job || typeof job !== 'object') continue;
    const prior = findTranslationHoldPrior(job, priorByKey);
    if (prior?.[TRANSLATION_HOLD_RELEASED_FIELD] && !job[TRANSLATION_HOLD_RELEASED_FIELD]) {
      job[TRANSLATION_HOLD_RELEASED_FIELD] = prior[TRANSLATION_HOLD_RELEASED_FIELD];
    }
    if (prior && !prior[TRANSLATION_HOLD_FIELD]) {
      // Già ammesso: un URL pubblico non torna mai indietro.
      delete job[TRANSLATION_HOLD_FIELD];
      continue;
    }
    if (prior) {
      // Only the copy being written decides: it is what the next deploy would
      // publish. A translated older copy whose re-crawl regressed (the agency
      // edited the title) stays held until the new title is translated.
      if (hasPublishableTitles(job)) {
        job[TRANSLATION_HOLD_FIELD] = prior[TRANSLATION_HOLD_FIELD];
        release(job, now);
        stats.released++;
      } else {
        job[TRANSLATION_HOLD_FIELD] = prior[TRANSLATION_HOLD_FIELD];
        stats.held++;
      }
      continue;
    }
    if (hasPublishableTitles(job)) {
      delete job[TRANSLATION_HOLD_FIELD];
      stats.admittedOnArrival++;
      continue;
    }
    if (!job[TRANSLATION_HOLD_FIELD]) {
      job[TRANSLATION_HOLD_FIELD] = now;
      stats.newlyHeld++;
    }
    stats.held++;
  }
  return stats;
}

/**
 * Conteggio osservabile della coda di ammissione: quanti job sono fuori dalla
 * pubblicazione in attesa di traduzione, per crawler, e da quanto aspetta il
 * più vecchio. Misura la capacità di traduzione contro l'afflusso.
 *
 * @param {object[]} jobs
 * @param {{ nowMs?: number }} [opts]
 * @returns {{ held: number, byCrawler: Record<string, number>, oldestHeldSince: string|null, oldestHeldDays: number|null }}
 */
export function summarizeTranslationHold(jobs, { nowMs = Date.now() } = {}) {
  const byCrawler = {};
  let held = 0;
  let oldestMs = null;
  let oldestHeldSince = null;
  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (!isHeldForTranslation(job)) continue;
    held++;
    const key = normalizeKey(job.companyKey);
    byCrawler[key] = (byCrawler[key] || 0) + 1;
    const since = Date.parse(String(job[TRANSLATION_HOLD_FIELD] || ''));
    if (Number.isFinite(since) && (oldestMs === null || since < oldestMs)) {
      oldestMs = since;
      oldestHeldSince = new Date(since).toISOString();
    }
  }
  const oldestHeldDays = oldestMs === null ? null : Math.max(0, Math.floor((nowMs - oldestMs) / 86_400_000));
  return { held, byCrawler, oldestHeldSince, oldestHeldDays };
}

export function formatTranslationHoldSummary(summary) {
  const parts = Object.entries(summary?.byCrawler || {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, count]) => `${key}×${count}`);
  const oldest = summary?.oldestHeldSince
    ? `, il più vecchio dal ${summary.oldestHeldSince.slice(0, 10)} (${summary.oldestHeldDays}g)`
    : '';
  return `⏸️  Soglia di ammissione agenzie: ${summary?.held || 0} job fuori dalla pubblicazione in attesa di traduzione del titolo`
    + (parts.length > 0 ? ` (${parts.join(', ')}${oldest})` : '');
}

/**
 * Orologio di novità per gli alert: per un job rilasciato il momento in cui è
 * diventato pubblico, non quello in cui il crawler l'ha visto per la prima volta.
 *
 * @param {object} job
 * @returns {number} epoch ms del rilascio, 0 se il job non è mai stato trattenuto
 */
export function translationHoldReleasedMs(job) {
  const ms = Date.parse(String(job?.[TRANSLATION_HOLD_RELEASED_FIELD] || ''));
  return Number.isFinite(ms) ? ms : 0;
}
