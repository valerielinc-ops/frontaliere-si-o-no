#!/usr/bin/env node
/**
 * profession-keyword-opportunities.mjs — weekly "professioni da attaccare"
 * gap ranking (#3396). Feeder for generate-keyword-pages-config.mjs (#3393).
 *
 * Demand signals:
 *   A. on-site search — GA4 `search` events (`search_term`), settled
 *      rolling window (default 60 days). Pure intent, unfiltered by Google.
 *      PostHog was the source until decision H9 (2026-10-05, «rimpiazza
 *      PostHog con GA4»): it is under quota by choice, and the GA4 mirror
 *      was already the branch that ran.
 *   B. crawler job titles — data/jobs.json when present, otherwise the
 *      committed data/jobs/by-crawler/*.json shards. Real market supply.
 *   C. (optional, free) GSC impressions/clicks from the committed
 *      data/gsc-orphan-queries.json.
 *
 * Coverage subtracted (a profession we already serve is not a gap):
 *   - PROFESSION_IDS in build-plugins/professionLandingsData.ts
 *   - nursing hubs in build-plugins/nursingLandingsData.ts
 *   - slugs + filterKeywords in data/keyword-pages-config.json
 *
 * Output:
 *   - data/profession-keyword-opportunities.json (committed weekly by
 *     .github/workflows/profession-keyword-opportunities.yml)
 *   - markdown report on stdout (workflow pipes it into the dedup issue)
 *
 * Zero-Claude by contract: GA4 Data API + parsing + regex only (AGENTS.md
 * quota frugality). Deterministic given the same inputs.
 *
 * Usage:
 *   node scripts/profession-keyword-opportunities.mjs [--skip-onsite-search]
 *     [--window-days=60] [--markdown-out=path.md]
 *
 * Auth (signal A only): the GA4 read-only service account
 * (GOOGLE_APPLICATION_CREDENTIALS or FIREBASE_SERVICE_ACCOUNT_JSON).
 * --skip-onsite-search (deprecated alias: --skip-posthog), a missing service
 * account or a GA4 source that is not alive over the window degrade to
 * signals B+C only — reported as disabled, never as zero.
 */

import fs from 'node:fs';
import { readJsonFile } from './lib/read-large-json.mjs';
import { listSliceFileNames } from './lib/crawler-slice-files.mjs';
import path from 'node:path';
import {
  PROFESSION_TAXONOMY,
  DOUBLE_VALIDATED_MIN_ONSITE,
  DOUBLE_VALIDATED_MIN_JOBS,
  SUPPLY_VALIDATED_MIN_JOBS,
  SUPPLY_VALIDATED_MIN_FILTER_JOBS,
  hasPreciseFeedFilter,
  isPromotable,
  classifySearchTerm,
  matchProfession,
  normalizeText,
  stemToken,
} from './lib/profession-taxonomy.mjs';
import {
  keywordLandingPath,
  professionKeywordLandingPath,
} from './lib/keyword-page-paths.mjs';
import { professionPageIdForJob } from './lib/keyword-page-match.mjs';
import { extractTsStringArray } from './lib/ts-array-extract.mjs';
import { checkGa4Liveness, declareNotMeasurable } from './lib/source-liveness.mjs';
import { selectLiveListingInventory } from './lib/active-job-liveness.mjs';
import {
  fetchGa4SearchTerms,
  GA4_READONLY_SCOPE,
  ga4DateRange,
  getServiceAccountToken,
} from './lib/ga4-service-account.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const JOBS_PATH = path.join(ROOT, 'data/jobs.json');
const BY_CRAWLER_DIR = path.join(ROOT, 'data/jobs/by-crawler');
const GSC_PATH = path.join(ROOT, 'data/gsc-orphan-queries.json');
const KEYWORD_CONFIG_PATH = path.join(ROOT, 'data/keyword-pages-config.json');
const PROFESSION_LANDINGS_PATH = path.join(ROOT, 'build-plugins/professionLandingsData.ts');
const NURSING_LANDING_IDS_PATH = path.join(ROOT, 'scripts/lib/nursing-landing-path.mjs');
const OUTPUT_PATH = path.join(ROOT, 'data/profession-keyword-opportunities.json');

// Ranking knobs — documented, deterministic. Double validation (demand AND
// supply) is what makes a landing convert right away, so it dominates the
// sort; the score only orders within the same validation bucket.
// DOUBLE_VALIDATED_MIN_ONSITE / DOUBLE_VALIDATED_MIN_JOBS live in
// lib/profession-taxonomy.mjs (imported above) — shared with
// generate-keyword-pages-config.mjs so the feed's eligibility gate can never
// drift stricter than what this report already calls "✅ doppia validazione".
const JOB_COUNT_SCORE_CAP = 150; // huge generic supply must not drown intent
const MAX_UNMAPPED_REPORTED = 30;

// ── CLI ──────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : dflt;
};
// `--skip-posthog` stays as a deprecated alias for manual invocations.
const SKIP_ONSITE_SEARCH = flag('skip-onsite-search') || flag('skip-posthog');
const WINDOW_DAYS = Math.max(1, Number(opt('window-days', '60')) || 60);
const MARKDOWN_OUT = opt('markdown-out', '');

// ── Signal A: on-site search (GA4 `search`) ──────────────────────────────

export async function fetchGa4ProfessionSearchTerms({
  windowDays = WINDOW_DAYS,
  now = new Date(),
  fetchImpl = fetch,
  getTokenImpl = getServiceAccountToken,
} = {}) {
  const token = getTokenImpl === getServiceAccountToken
    ? await getServiceAccountToken([GA4_READONLY_SCOPE])
    : await getTokenImpl([GA4_READONLY_SCOPE]);
  if (!token) return null;
  const { startDate, endDate } = ga4DateRange(Number(windowDays), 2, now);
  return fetchGa4SearchTerms({ token, startDate, endDate, limit: 1000, fetchImpl });
}

export async function fetchOnsiteSearchTerms({
  skip = SKIP_ONSITE_SEARCH,
  windowDays = WINDOW_DAYS,
  checkLivenessImpl = checkGa4Liveness,
  fetchTermsImpl = fetchGa4ProfessionSearchTerms,
} = {}) {
  if (skip) {
    console.error('[signal A] --skip-onsite-search: on-site search signal disabled');
    return null;
  }
  // Vitality guard (scripts/lib/source-liveness.mjs) on the same settled GA4
  // window the report reads: a dead source returns an empty term list on an
  // HTTP 200, which reads as "no user searched for this profession" — the
  // opposite of the truth, and the workflow then opens a deduped SEO issue
  // built on it. Returning null puts the signal in the same state as
  // --skip-onsite-search: reported as disabled, never as zero.
  const liveness = await checkLivenessImpl({ windowDays });
  if (!liveness?.alive) {
    declareNotMeasurable('profession-keyword-opportunities', liveness);
    return null;
  }
  try {
    const terms = await fetchTermsImpl({ windowDays });
    if (!Array.isArray(terms)) {
      declareNotMeasurable('profession-keyword-opportunities', { ...liveness, alive: false, reason: 'GA4 search report unavailable (no service-account token)' });
      return null;
    }
    return terms;
  } catch (error) {
    declareNotMeasurable('profession-keyword-opportunities', { ...liveness, alive: false, reason: `GA4 search report failed: ${error.message}` });
    return null;
  }
}

// ── Signal B: crawler job titles ─────────────────────────────────────────

function loadJobs() {
  if (fs.existsSync(JOBS_PATH)) {
    try {
      const parsed = readJsonFile(JOBS_PATH);
      const jobs = Array.isArray(parsed) ? parsed : parsed.jobs;
      if (Array.isArray(jobs) && jobs.length > 0) {
        console.error(`[signal B] data/jobs.json: ${jobs.length} jobs`);
        return jobs;
      }
    } catch {
      console.error('[signal B] data/jobs.json unreadable, falling back to by-crawler shards');
    }
  }
  // by-crawler shards are the committed source of truth when the assembled
  // dataset is absent (it is generated in CI, not committed).
  const seen = new Set();
  const jobs = [];
  let shards = 0;
  for (const file of listSliceFileNames(BY_CRAWLER_DIR)) {
    let parsed;
    try {
      const raw = fs.readFileSync(path.join(BY_CRAWLER_DIR, file), 'utf-8');
      if (!raw.trim()) continue;
      parsed = JSON.parse(raw);
    } catch {
      continue; // a single bad shard must not sink the weekly run
    }
    const shardJobs = Array.isArray(parsed) ? parsed : parsed?.jobs;
    if (!Array.isArray(shardJobs)) continue;
    shards++;
    for (const job of shardJobs) {
      if (!job || typeof job.title !== 'string') continue;
      const key = typeof job.url === 'string' && job.url ? job.url : `${file}:${job.title}`;
      if (seen.has(key)) continue;
      seen.add(key);
      jobs.push(job);
    }
  }
  console.error(`[signal B] by-crawler shards: ${jobs.length} jobs from ${shards} shards`);
  return jobs;
}

// ── Signal C: GSC impressions (committed orphan queries) ─────────────────

function loadGscByProfession() {
  const byProfession = new Map();
  if (!fs.existsSync(GSC_PATH)) return byProfession;
  let gscData;
  try {
    gscData = JSON.parse(fs.readFileSync(GSC_PATH, 'utf-8'));
  } catch {
    return byProfession;
  }
  for (const queries of Object.values(gscData)) {
    if (!Array.isArray(queries)) continue;
    for (const q of queries) {
      if (!q || typeof q.query !== 'string' || !q.query.trim()) continue;
      const id = matchProfession(q.query);
      if (!id) continue;
      const agg = byProfession.get(id) || { impressions: 0, clicks: 0 };
      agg.impressions += Number(q.impressions) || 0;
      agg.clicks += Number(q.clicks) || 0;
      byProfession.set(id, agg);
    }
  }
  return byProfession;
}

// ── Coverage ─────────────────────────────────────────────────────────────
//
// extractTsStringArray lives in scripts/lib/ts-array-extract.mjs — shared
// with scripts/mine-search-location-gaps.mjs (issue #4301) so the two
// scripts don't fork the same TS-array-literal regex (AGENTS.md #6).

/**
 * Build the covered-profession set. A taxonomy entry is covered when a
 * dedicated landing (profession/nursing) or an existing keyword page
 * already targets it.
 */
async function buildCoverage() {
  const covered = new Map(); // professionId -> reason

  for (const id of extractTsStringArray(PROFESSION_LANDINGS_PATH, 'PROFESSION_IDS')) {
    const matched = matchProfession(id) || (PROFESSION_TAXONOMY.some((e) => e.id === id) ? id : null);
    if (matched) covered.set(matched, `profession landing /lavoro-ticino-${id}/`);
  }

  // Canton-only professions (#3657): shipped ONLY as per-canton landings
  // (build-plugins/professionCantonLandings.ts), no Ticino-bespoke page, so
  // they never surface via the PROFESSION_IDS loop above. Without this, the
  // weekly report would re-flag them as "opportunities" forever even though
  // they're already live (every non-TI canton × these 5 ids × 4 locales).
  for (const id of extractTsStringArray(PROFESSION_LANDINGS_PATH, 'CANTON_ONLY_PROFESSION_IDS')) {
    const matched = matchProfession(id) || (PROFESSION_TAXONOMY.some((e) => e.id === id) ? id : null);
    if (matched) covered.set(matched, `canton profession landing /lavoro-{canton}-${id}/`);
  }

  const NURSING_TO_PROFESSION = { nurses: 'infermiere', oss: 'oss' }; // healthcare-ticino is a sector hub, not a profession
  // The typed build-plugin wrapper imports this array from the shared JS
  // module; load the canonical export instead of parsing its TS alias wrapper.
  const { NURSING_LANDING_IDS } = await import(NURSING_LANDING_IDS_PATH);
  for (const id of NURSING_LANDING_IDS) {
    const mapped = NURSING_TO_PROFESSION[id];
    if (mapped && !covered.has(mapped)) covered.set(mapped, `nursing landing (${id})`);
  }

  if (fs.existsSync(KEYWORD_CONFIG_PATH)) {
    try {
      const config = JSON.parse(fs.readFileSync(KEYWORD_CONFIG_PATH, 'utf-8'));
      for (const page of config.pages || []) {
        const surface = [page.query || '', ...(page.filterKeywords || [])].join(' ');
        const id = matchProfession(surface);
        // The PATH the plugin serves, never the bare slug. `jobsSeoPagesPlugin`
        // emits keyword landings under `{section}/{searchRoutePrefix}-{slug}/`,
        // so `/${page.slug}/` was a 404 on every one of these rows — a reader
        // who probed it concluded the emission chain was broken while the page
        // was live one directory down.
        if (id && !covered.has(id)) covered.set(id, `keyword page ${keywordLandingPath(page.slug)}`);
      }
    } catch {
      console.error('[coverage] keyword-pages-config.json unreadable — skipping that layer');
    }
  }

  return covered;
}

// ── Main ─────────────────────────────────────────────────────────────────

const onsiteTerms = await fetchOnsiteSearchTerms();
const jobs = selectLiveListingInventory(loadJobs());
const gscByProfession = loadGscByProfession();
const covered = await buildCoverage();

// Aggregate signal A per profession + collect locality/unmapped buckets.
const onsiteByProfession = new Map();
const localityTermCounts = new Map();
const unmappedTermCounts = new Map();
let onsiteEventsTotal = 0;
for (const { term, count } of onsiteTerms || []) {
  onsiteEventsTotal += count;
  const { professionId, isPureLocality } = classifySearchTerm(term);
  if (professionId) {
    onsiteByProfession.set(professionId, (onsiteByProfession.get(professionId) || 0) + count);
  } else if (isPureLocality) {
    const key = normalizeText(term);
    localityTermCounts.set(key, (localityTermCounts.get(key) || 0) + count);
  } else {
    const key = normalizeText(term);
    // 1-4 char fragments are typing noise, not demand.
    if (key.length >= 5) unmappedTermCounts.set(key, (unmappedTermCounts.get(key) || 0) + count);
  }
}

// Aggregate signal B per profession (+ canton split = the locality
// dimension on the supply side, feeds profession × canton pairs).
//
// Counts per profession:
//  - count: loose multi-lingual alias match on the source title — the
//    DEMAND-side market size, used for ranking/score.
//  - feedFilterJobCount (computed in the ranking loop below): the ads the
//    Italian keyword page will ACTUALLY list. A profession-gap page now
//    filters with the taxonomy matcher on each locale's own title
//    (`professionMatch: true`, scripts/lib/keyword-page-match.mjs), and this
//    number comes from the SAME function the page uses, never a second copy
//    of the rule. Before #7915 the page filtered with the single Italian
//    `feedFilter` substring, which missed the German ads ("Kosmetikerin" for
//    estetista: 0 of 18) and swallowed unrelated ones ("sicurezza": 493 for
//    36 security guards), so `isPromotable` rejected rows for a gap the
//    generator itself had created.
//  - literalCount: the old literal `feedFilter` substring count on
//    title/description/company/location/titleByLocale. Informational only
//    (report column), still the listing rule of the pre-#7915 pages.
const jobsByProfession = new Map();
// The landing matcher is single-winner, so all Italian page counts can be
// accumulated while this existing job pass is already in progress. Do not
// call countProfessionPageJobs() once per taxonomy entry: that would traverse
// the complete job corpus K times for K professions.
const professionPageJobCounts = new Map();
const pluginHaystack = (job) => [
  String(job.title || ''),
  String(job.description || ''),
  String(job.company || ''),
  String(job.location || ''),
  ...Object.values(job.titleByLocale || {}),
].join(' ').toLowerCase();
for (const job of jobs) {
  const pageProfessionId = professionPageIdForJob(job, 'it');
  if (pageProfessionId) {
    professionPageJobCounts.set(
      pageProfessionId,
      (professionPageJobCounts.get(pageProfessionId) || 0) + 1,
    );
  }
  const id = matchProfession(job.title);
  const haystack = pluginHaystack(job);
  for (const entry of PROFESSION_TAXONOMY) {
    const loose = entry.id === id;
    const literal = haystack.includes(entry.feedFilter);
    if (!loose && !literal) continue;
    const agg = jobsByProfession.get(entry.id) || { count: 0, literalCount: 0, cantons: new Map() };
    if (loose) {
      agg.count += 1;
      const canton = typeof job.canton === 'string' && job.canton ? job.canton.toUpperCase() : '??';
      agg.cantons.set(canton, (agg.cantons.get(canton) || 0) + 1);
    }
    if (literal) agg.literalCount += 1;
    jobsByProfession.set(entry.id, agg);
  }
}

// Rank: every taxonomy entry with any signal, coverage subtracted.
const scoreOf = (onsite, jobCount, gsc) =>
  onsite * 3 + Math.min(jobCount, JOB_COUNT_SCORE_CAP) + Math.round((gsc?.impressions || 0) / 25);

const opportunities = [];
const coveredRows = [];
for (const entry of PROFESSION_TAXONOMY) {
  const onsite = onsiteByProfession.get(entry.id) || 0;
  const jobAgg = jobsByProfession.get(entry.id);
  const jobCount = jobAgg ? jobAgg.count : 0;
  const feedFilterJobCount = professionPageJobCounts.get(entry.id) || 0;
  const literalFilterJobCount = jobAgg ? jobAgg.literalCount : 0;
  const gsc = gscByProfession.get(entry.id);
  if (onsite === 0 && jobCount === 0 && feedFilterJobCount === 0 && !gsc) continue;
  const row = {
    id: entry.id,
    label: entry.label,
    feedFilter: entry.feedFilter,
    onsiteCount: onsite,
    jobCount,
    // Jobs a fed keyword page would ACTUALLY list in Italian — the page's own
    // matcher (countProfessionPageJobs), not a re-derivation. Gates the feed:
    // below the plugin's ≥3 threshold the page would silently never emit.
    feedFilterJobCount,
    // Informational: what the single `feedFilter` substring would match. Not
    // a gate — profession-gap pages no longer list by it.
    literalFilterJobCount,
    cantons: jobAgg
      ? Object.fromEntries([...jobAgg.cantons.entries()].sort((a, b) => b[1] - a[1]))
      : {},
    gscImpressions: gsc ? gsc.impressions : 0,
    gscClicks: gsc ? gsc.clicks : 0,
    doubleValidated: onsite >= DOUBLE_VALIDATED_MIN_ONSITE
      && jobCount >= DOUBLE_VALIDATED_MIN_JOBS
      && feedFilterJobCount >= DOUBLE_VALIDATED_MIN_JOBS,
    // Supply-side qualification for a profession the site has no page for yet,
    // whose on-site demand reads 0 for that very reason. Four times the
    // double-validated job bar — see profession-taxonomy.mjs.
    supplyValidated: jobCount >= SUPPLY_VALIDATED_MIN_JOBS
      && feedFilterJobCount >= SUPPLY_VALIDATED_MIN_FILTER_JOBS,
    // The literal feedFilter must be no broader than the profession it names,
    // or the page lists jobs that are not the job in its <h1>.
    preciseFilter: hasPreciseFeedFilter(jobCount, feedFilterJobCount),
    score: scoreOf(onsite, jobCount, gsc),
  };
  // Reported, not recomputed downstream: one predicate for the report and the
  // feed, so a row marked promotable here is one the feed actually promotes.
  row.promotable = isPromotable(row);
  if (covered.has(entry.id)) {
    coveredRows.push({ ...row, coveredBy: covered.get(entry.id) });
  } else {
    // The URL the profession-gap feed will give this row at the next
    // `refresh-keyword-config` run — same slugify, same path builder the
    // emitter uses (scripts/lib/keyword-page-paths.mjs). Printed so
    // "Promuovibile ✅" can be VERIFIED with one request instead of inferred
    // from the slug, which is not a path.
    row.plannedPath = row.promotable ? professionKeywordLandingPath(entry.label) : null;
    opportunities.push(row);
  }
}
const byPriority = (a, b) =>
  Number(b.promotable) - Number(a.promotable)
  || Number(b.doubleValidated) - Number(a.doubleValidated)
  || b.score - a.score;
opportunities.sort(byPriority);
coveredRows.sort(byPriority);

const topN = (map, n) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n)
  .map(([term, count]) => ({ term, count }));

const output = {
  generatedAt: new Date().toISOString(),
  windowDays: WINDOW_DAYS,
  signals: {
    onsiteSearch: onsiteTerms ? { uniqueTerms: onsiteTerms.length, totalEvents: onsiteEventsTotal } : null,
    crawlerJobs: jobs.length,
    gscQueriesFile: fs.existsSync(GSC_PATH),
  },
  opportunities,
  covered: coveredRows,
  localityDemand: topN(localityTermCounts, 25),
  unmappedSearchTerms: topN(unmappedTermCounts, MAX_UNMAPPED_REPORTED),
};

// Skip the write when nothing but the timestamp changed, so the weekly
// workflow's `git diff --cached --quiet` guard actually holds and identical
// rankings don't produce a no-op commit on main every Monday.
const stripTimestamp = (obj) => JSON.stringify({ ...obj, generatedAt: null });
let unchanged = false;
if (fs.existsSync(OUTPUT_PATH)) {
  try {
    unchanged = stripTimestamp(JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf-8'))) === stripTimestamp(output);
  } catch { /* unreadable previous file → rewrite */ }
}
if (unchanged) {
  console.error(`${OUTPUT_PATH} unchanged (timestamp-only diff) — not rewritten`);
} else {
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(output, null, 2) + '\n', 'utf-8');
  console.error(`Wrote ${OUTPUT_PATH}: ${opportunities.length} opportunities, ${coveredRows.length} covered`);
}

// ── Markdown report (stdout / --markdown-out) ────────────────────────────

const md = [];
md.push('## Professioni da attaccare — gap ranking settimanale');
md.push('');
md.push(`Finestra: ${WINDOW_DAYS} giorni · on-site search: ${onsiteTerms ? `${onsiteEventsTotal} eventi, ${onsiteTerms.length} termini unici` : '_disattivato_'} · annunci crawler: ${jobs.length}`);
md.push('');
md.push('**Promuovibile ✅** = `refresh-keyword-config` genera la pagina al prossimo giro, senza intervento.');
md.push('');
md.push(`Le pagine keyword vivono sotto \`${keywordLandingPath('<slug>')}\` — lo slug **non è** un path, e provarlo nudo dà 404. La colonna **Pagina** riporta l'URL che verrà creato; nella tabella "Già coperte" la copertura \`keyword page\` è già l'URL live.`);
md.push('');
md.push(`Due qualificazioni, una sola conseguenza. **Domanda**: ≥${DOUBLE_VALIDATED_MIN_ONSITE} ricerche on-site *e* ≥${DOUBLE_VALIDATED_MIN_JOBS} annunci — c'è chi cerca e c'è cosa mostrargli. **Offerta**: ≥${SUPPLY_VALIDATED_MIN_JOBS} annunci *e* ≥${SUPPLY_VALIDATED_MIN_FILTER_JOBS} match filtro — per le professioni che leggono 0 on-site perché il sito non ha ancora una pagina da cui farsi cercare. In entrambi i casi l'elenco della pagina deve restare specifico quanto la professione, o la pagina elencherebbe lavori diversi da quello nel suo H1. **Match filtro** = annunci che la pagina italiana elencherà davvero (stesso matcher della tassonomia che usa la pagina); **Letterali** = annunci che contengono la sottostringa \`feedFilter\`, solo informativo.`);
md.push('');
md.push('| # | Professione | On-site (60g) | Annunci | Match filtro | Letterali | Cantoni top | GSC impr. | Score | Promuovibile | Pagina |');
md.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
opportunities.slice(0, 20).forEach((o, i) => {
  const cantonTop = Object.entries(o.cantons).slice(0, 3).map(([c, n]) => `${c}:${n}`).join(' ') || '—';
  // Say WHY when the answer is no — a bare dash is what made this report
  // something to read rather than something to act on.
  const why = o.promotable
    ? (o.doubleValidated ? '✅ domanda' : '✅ offerta')
    : !o.preciseFilter
      ? `— filtro largo (${o.feedFilterJobCount} in pagina vs ${o.jobCount} professione; ${o.literalFilterJobCount ?? '—'} letterali)`
      : o.jobCount < DOUBLE_VALIDATED_MIN_JOBS
        ? '— nessun annuncio da mostrare'
        : '— sotto entrambe le soglie';
  const page = o.plannedPath ? `\`${o.plannedPath}\`` : '—';
  md.push(`| ${i + 1} | ${o.label} (\`${o.id}\`) | ${o.onsiteCount} | ${o.jobCount} | ${o.feedFilterJobCount} | ${o.literalFilterJobCount ?? '—'} | ${cantonTop} | ${o.gscImpressions} | ${o.score} | ${why} | ${page} |`);
});
if (opportunities.length === 0) md.push('| — | _nessun gap: tutte le professioni con segnale sono già coperte_ | | | | | | | | | |');
md.push('');
md.push(`<details><summary>Già coperte (${coveredRows.length}) — escluse dal ranking</summary>`);
md.push('');
md.push('| Professione | Copertura | On-site | Annunci |');
md.push('| --- | --- | --- | --- |');
coveredRows.forEach((o) => md.push(`| ${o.label} | ${o.coveredBy} | ${o.onsiteCount} | ${o.jobCount} |`));
md.push('');
md.push('</details>');
md.push('');
md.push(`<details><summary>Domanda località (dimensione separata, ${output.localityDemand.length})</summary>`);
md.push('');
output.localityDemand.forEach(({ term, count }) => md.push(`- \`${term}\` — ${count}`));
md.push('');
md.push('</details>');
md.push('');
md.push(`<details><summary>Termini non mappati (candidati tassonomia, top ${output.unmappedSearchTerms.length})</summary>`);
md.push('');
output.unmappedSearchTerms.forEach(({ term, count }) => md.push(`- \`${term}\` — ${count}`));
md.push('');
md.push('</details>');
md.push('');
md.push('_Generato da `scripts/profession-keyword-opportunities.mjs` (zero-Claude, deterministico). Dati: `data/profession-keyword-opportunities.json`._');

const markdown = md.join('\n') + '\n';
if (MARKDOWN_OUT) {
  fs.writeFileSync(MARKDOWN_OUT, markdown, 'utf-8');
  console.error(`Wrote markdown report → ${MARKDOWN_OUT}`);
} else {
  console.log(markdown);
}
