#!/usr/bin/env node
/**
 * Stadt Zürich (City of Zürich municipal administration) job parser —
 * Fetcher and job builder.
 *
 * Source: https://jobs.stadt-zuerich.ch/search/
 *
 * The city's career portal runs on a legacy SAP SuccessFactors "jobs2web"
 * (Career Site Builder) tenant — `ssoCompanyId: 'STZH'`, `ssoUrl:
 * career2.successfactors.eu` — but on a branded host/path shape
 * (`jobs.stadt-zuerich.ch/job/{slug}/{id}/`) that the shared
 * `ats-clients/successfactors-client.mjs` detector does not recognise
 * (it only matches `/Switzerland|Schweiz|Suisse|Svizzera/job/` and a
 * handful of known hosts). Rather than widen that shared detector for a
 * one-off host pattern, this parser fetches directly — same posture as
 * `kanton-gr-job-parser.mjs` (Refline) and `heineken-ch-job-parser.mjs`
 * (post-migration Drupal): standalone fetch + regex, no ATS client.
 *
 * Listing behaviour:
 *   - `search/?q=&sortColumn=referencedate&sortDirection=desc&startrow={N}`
 *     is server-rendered HTML — 25 `<li class="job-tile job-id-{id}">`
 *     tiles per page, no JS required. Tile fields: job title (`.jobTitle-link`,
 *     href `/job/{slug}/{id}/`), Departement (`customfield1`), Dienstabteilung
 *     (`customfield2`), Referenz-Nr. (`adcode`).
 *   - Detail pages (`/job/{slug}/{id}/`) render the SAME three fields plus a
 *     `schema.org/JobPosting` microdata stub, but the actual description body
 *     (`.jobdescription`) is injected client-side (SPA hydration) and is
 *     absent from the server HTML. The vacancy text normally comes from the
 *     city's official ad page with the same Referenz-Nr. (see
 *     OFFICIAL_HOST below). If that legacy index is unavailable, the parser
 *     first reads the server-rendered SuccessFactors detail for the same
 *     Referenz-Nr., then falls back to the current branded detail pages with
 *     the shared Playwright runtime. A tile without a source-backed body is
 *     still not published (issue 5253).
 *
 * Structured-data safe defaults (Non-Negotiable #3 — source has none of
 * these per-job): every job gets the Stadthaus Zürich civic address
 * (Stadthausquai 17, 8001 Zürich, ZH) as `streetAddress`/`postalCode`/
 * `addressLocality`, and `employmentType` heuristically parsed from a
 * workload percentage in the title when present (e.g. "60 - 80%"),
 * else `'OTHER'` (never dropped, never blank).
 *
 * Cross-crawler dedup: the portal aggregates postings from several city
 * entities that ALREADY have their own dedicated crawlers pulling from
 * their own career sites (Stadtspital Zürich, Psychiatrische
 * Universitätsklinik Zürich, Spitex Zürich, Suchtfachstelle Zürich). Jobs
 * whose Dienstabteilung/Departement matches those entities are filtered
 * out here to avoid the same posting being ingested twice under two
 * different `company` values.
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllStadtZuerichJobs()  — Fetch and parse all jobs
 *   - isStadtZuerichJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { sourcePostingDateFields, mergeSourcePostingDates } from './source-posting-date.mjs';
import { extractJobPostingsLd } from './jsonld-jobposting.mjs';
import { createHash } from 'node:crypto';
import { slugify, stripHtml, normalizeSpace, normalizeDescriptionSpace, normalizeDescriptionBullets } from './crawler-template.mjs';
import { isSuccessFactorsWidgetText } from './successfactors-jobs2web-widget-guard.mjs';
import { dropIdenticalPostings } from './identical-posting-dedupe.mjs';
import { MIN_SOURCE_BODY_WORDS, meetsSourceBodyFloor } from './source-body-floor.mjs';
import { createCrawlerFetchReceipt, finalizeCrawlerFetchReceipt } from './crawler-fetch-receipt.mjs';
import { withResidentialStore } from './residential-store-gate.mjs';
import { NETWORK_REFUSAL_RE } from './crawler-egress-suspects.mjs';
import { parseCsbDetailPage } from './successfactors-shared-job-parser-common.mjs';
import { fetchSuccessFactorsJobs } from './ats-clients/successfactors-client.mjs';
import { readAttr, scanMarkupStartTags } from './html-attr.mjs';
import {
  closeAll,
  createBrowser,
  createPoliteContext,
  fetchWithRateLimit,
} from './ats-clients/playwright-runtime.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const STADT_ZUERICH_KEY = 'stadt-zuerich';
export const STADT_ZUERICH_COMPANY_NAME = 'Stadt Zürich';
export const STADT_ZUERICH_COMPANY_DOMAIN = 'stadt-zuerich.ch';

const ATS_HOST = 'jobs.stadt-zuerich.ch';
const SEARCH_BASE = `https://${ATS_HOST}/search/`;
const PAGE_SIZE = 25;
const MAX_PAGES = 30; // safety cap (~750 jobs) — real volume is ~500

// Civic HQ — Stadthaus Zürich (verified 2026-07-03), used as the safe
// default address for every job (source exposes no per-job address).
const HQ = {
  streetAddress: 'Stadthausquai 17',
  city: 'Zürich',
  canton: 'ZH',
  postalCode: '8001',
  addressRegion: 'ZH',
};

const SECTOR = 'Amministrazione Pubblica';

// The vacancy text is NOT on the jobs2web page: its `.jobdescription` holds
// only the title, even after client-side rendering (verified 2026-09-29 with
// a headless browser). The city publishes each ad on its own portal
// ("Arbeiten für Zürich", www.stadt-zuerich.ch), one page per posting,
// carrying the same Referenz-Nr. as the jobs2web tile's `adcode`. The
// portal's own search component lists every page in one JSON call. The index
// is a convenience, not the identity source. During the 2026 migration the
// old index and `/job-detailseite.{ref}.html` routes were retired; the current
// official portal exposes the same ads below `/jobs/de/{unit}-{ref}.html`.
const OFFICIAL_HOST = 'https://www.stadt-zuerich.ch';
const OFFICIAL_JOBSEARCH_URL = `${OFFICIAL_HOST}/stzh/jobsearch`;
const OFFICIAL_JOBSEARCH_COMPONENT =
  '/content/web/de/politik-und-verwaltung/arbeiten-bei-der-stadt/jobs/jcr:content/mainparsys/jobsearch';
const OFFICIAL_JOBSEARCH_LIMIT = 2000;
const OFFICIAL_JOB_DETAIL_PATH =
  '/de/politik-und-verwaltung/arbeiten-bei-der-stadt/jobs/job-detailseite.';
const CURRENT_OFFICIAL_JOBPORTAL_URL = `${OFFICIAL_HOST}/jobportal`;
const CURRENT_OFFICIAL_INDEX_WAIT_MS = 15_000;
// The JSON the search form of `/jobportal` loads: every vacancy of the city in one answer.
const CURRENT_OFFICIAL_SEARCH_URL = `${OFFICIAL_HOST}/stzh/search`;
const CURRENT_OFFICIAL_SEARCH_COMPONENT =
  '/content/web/de/politik-und-verwaltung/arbeiten-bei-der-stadt/jobs/jcr:content/mainparsys/search_copy_copy_cop';
// A Swiss phone number: the recruiter contact block of each ad.
const CONTACT_PHONE_RE = /(?:\+41|\b0)\s?\d{2}\s?\d{3}\s?\d{2}\s?\d{2}\b/;

// Dienstabteilung/Departement substrings already covered by their own
// dedicated crawler pulling from a DIFFERENT source site — exclude here so
// the same posting is never ingested twice under two `company` values.
const EXCLUDED_UNIT_SUBSTRINGS = [
  'stadtspital',
  'psychiatrische universitätsklinik',
  'puk zürich',
  'spitex zürich',
  'suchtfachstelle zürich',
];

const USER_AGENT = process.env.JOBS_CRAWLER_USER_AGENT
  || 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

const CURRENT_PORTAL_ORIGIN = `https://${ATS_HOST}`;
const CURRENT_DETAIL_SELECTORS = [
  '[data-careersite-propertyid="description"]',
  '[itemprop="description"]',
  '.jobdescription',
].join(', ');
const CURRENT_DETAIL_WAIT_MS = 10_000;
const CURRENT_DETAIL_MIN_DELAY_MS = 500;
const CURRENT_DETAIL_ATTEMPT_LIMIT = 24;

function greatestCommonDivisor(first, second) {
  while (second !== 0) [first, second] = [second, first % second];
  return first;
}

// Change the starting point on every recorded attempt. A coprime stride keeps
// starts diverse even when the transport breaker stops a run before its cap.
function rotateDetailWindow(entries, slot) {
  if (slot === null || entries.length < 2) return entries;
  let stride = Math.min(CURRENT_DETAIL_ATTEMPT_LIMIT, entries.length - 1);
  while (greatestCommonDivisor(stride, entries.length) !== 1) stride -= 1;
  const offset = ((slot % entries.length) * stride) % entries.length;
  return [...entries.slice(offset), ...entries.slice(0, offset)];
}

function logDetailCoverage(stage, wanted, matched, attempts, failureClass, diagnostics = {}) {
  console.log(JSON.stringify({
    event: 'zurich-detail-coverage', stage, wanted, matched, attempts, failureClass, ...diagnostics,
  }));
}

function requestFailure(error) {
  const status = Number(error?.status || error?.statusCode || /^HTTP (\d{3})\b/u.exec(String(error?.message ?? ''))?.[1]);
  if (Number.isInteger(status) && status >= 100 && status <= 599) return { kind: 'http-status', status };
  const code = error?.cause?.code ?? error?.code;
  const message = String(error?.cause?.message ?? error?.message ?? '');
  if (error instanceof SyntaxError) return { kind: 'invalid-json' };
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError' || code === 'ETIMEDOUT'
    || code === 'UND_ERR_CONNECT_TIMEOUT' || /\bERR_(?:CONNECTION_)?TIMED_OUT\b/u.test(message)) return { kind: 'timeout' };
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || /\bERR_NAME_NOT_RESOLVED\b/u.test(message)) return { kind: 'dns' };
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || /\bERR_CONNECTION_(?:REFUSED|RESET)\b/u.test(message)) return { kind: 'connection' };
  return { kind: 'request-failed' };
}

// The launcher still reads these bounded signals from the member's log.
function transportSignals(error, failure) {
  const refusal = NETWORK_REFUSAL_RE.exec(String(error?.message ?? ''))?.[0];
  return [
    ...(refusal && refusal.length <= 40 ? [refusal] : []),
    ...(failure.status ? [`HTTP ${failure.status}`] : []),
  ];
}

function detailDiagnostics() {
  const rejections = {};
  const signals = new Set();
  let failureClass = 'none';
  return {
    stopReason: 'candidates-exhausted',
    reject(reason) {
      failureClass = reason;
      rejections[reason] = (rejections[reason] ?? 0) + 1;
    },
    requestFailed(error) {
      const failure = requestFailure(error);
      this.reject(failure.status === 404 ? 'not-found' : failure.kind);
      for (const signal of transportSignals(error, failure)) signals.add(signal);
    },
    report(stage, wanted, matched, attempts, extra = {}) {
      logDetailCoverage(stage, wanted, matched, attempts, failureClass, {
        stopReason: this.stopReason, rejections, transportSignals: [...signals], ...extra,
      });
    },
  };
}

function logIndexUnavailable(stage, wanted, error) {
  const indexFailure = requestFailure(error);
  logDetailCoverage(stage, wanted, 0, 0, 'index-unavailable', {
    indexAttempts: 1, indexFailure, transportSignals: transportSignals(error, indexFailure),
  });
  return indexFailure.kind;
}
const SUCCESSFACTORS_CAREER_ORIGIN = 'https://career2.successfactors.eu';
const SUCCESSFACTORS_COMPANY = 'STZH';
const SUCCESSFACTORS_JOB_PIPELINE = 'eGovSTZH/de/stzh/jobs';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Stadt Zürich (the municipal administration —
 * NOT the Zurich Insurance Group, which has its own unrelated
 * `update-zurich-jobs.mjs` crawler).
 */
export function isStadtZuerichJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === STADT_ZUERICH_KEY ||
    key.startsWith('stadt-zuerich') ||
    company === 'stadt zürich' ||
    url.includes(ATS_HOST)
  );
}

/**
 * Validate that a URL belongs to Stadt Zürich's domains.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === ATS_HOST ||
      host === 'stadt-zuerich.ch' ||
      host.endsWith('.stadt-zuerich.ch')
    );
  } catch {
    return false;
  }
}

function isExcludedUnit(department = '', unit = '') {
  const hay = `${normalize(department)} ${normalize(unit)}`;
  return EXCLUDED_UNIT_SUBSTRINGS.some((needle) => hay.includes(needle));
}

/* ── Category Detection ───────────────────────────────────── */

function detectCategory(title = '', department = '', unit = '') {
  const t = normalize(title);
  const d = `${normalize(department)} ${normalize(unit)}`;

  if (/\b(lehrer|lehrperson|lernend|schul|kindergarten|hort|lehrstelle|schnupperlehre|heilpädagog)/.test(t) || d.includes('schulbehörde') || d.includes('schul')) return 'Formazione';
  if (/\b(polizei|feuerwehr|rettung|sicherheit)/.test(t) || d.includes('stadtpolizei') || d.includes('schutz & rettung')) return 'Sicurezza';
  if (/\b(pflege|fachperson gesundheit|fage|betreu|sanitä|dentalassist|arzt|ärztin|therap)/.test(t)) return 'Infermieristica';
  if (/\b(sozial|agog)/.test(t) || d.includes('soziale')) return 'Sociale';
  if (/\b(ingenieur|bauleit|tiefbau|hochbau|geomat|vermessung|strassen)/.test(t) || d.includes('tiefbau') || d.includes('städtebau')) return 'Ingegneria';
  if (/\b(it[- ]|software|informatik|develop|system|cyber|power platform|applikation)/.test(t) || d.includes('organisation und informatik')) return 'IT';
  if (/\b(jurist|recht|anwält|anwalt)/.test(t)) return 'Legale';
  if (/\b(finanz|controll|steuer|buchhalt)/.test(t) || d.includes('finanzverwaltung')) return 'Finanza';
  if (/\b(hr[- ]|personal)/.test(t) || d.includes('human resources')) return 'Risorse Umane';
  if (/\b(kultur|museum|bibliothek)/.test(t) || d.includes('kultur')) return 'Cultura';
  if (/\b(sport)/.test(t) || d.includes('sportamt')) return 'Sport';
  if (/\b(elektr|wasserversorg|entsorg|recycling|energie)/.test(t) || d.includes('elektrizitätswerk') || d.includes('entsorgung') || d.includes('wasserversorgung')) return 'Ambiente / Energia';
  if (/\b(verkehrsbetrieb|chauffeur|fahrer|tram|bus)/.test(t) || d.includes('verkehrsbetriebe')) return 'Trasporti';
  if (/\b(garten|greenkeeper|natur|grün)/.test(t) || d.includes('grün stadt')) return 'Ambiente / Energia';
  if (/\b(admin|sachbearbeit|sekretär|assistent|mitarbeit)/.test(t)) return 'Amministrazione';
  return 'Amministrazione Pubblica';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti|lehrstelle|schnupperlehre|aspirant)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab|leiter|kommandant|bereichsleiter)/.test(t)) return 'senior';
  return 'mid';
}

/**
 * Parse a workload percentage out of the title (e.g. "60 - 80%", "100 %",
 * "50% bis 90%") and map it to a coarse `employmentType`. Titles with no
 * parseable percentage keep the safe default `'OTHER'` (Non-Negotiable #3 —
 * never drop the field, never fabricate a specific number).
 */
function detectEmploymentType(title = '') {
  const matches = [...String(title || '').matchAll(/(\d{2,3})\s*%/g)].map((m) => Number(m[1]));
  if (!matches.length) return 'OTHER';
  const max = Math.max(...matches);
  if (max >= 90) return 'FULL_TIME';
  return 'PART_TIME';
}

/* ── HTML Fetching ─────────────────────────────────────────── */

async function fetchPage(url) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await withResidentialStore(globalThis.fetch)(url, {
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': USER_AGENT,
        'Accept-Language': 'de-CH,de;q=0.9',
      },
    });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} from ${url}`), { status: res.status });
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/* ── Silent source ────────────────────────────────────────── */

// Consecutive silences before a source that has not answered once is left
// alone: a timeout, a network error or a 5xx. Any other response is an answer,
// with or without the vacancy text.
const UNREACHABLE_LIMIT = 5;

/**
 * One request per reference against a source that is down took 368 × 20 s and
 * the run ended on the watchdog. The loop stops only while nothing has ever
 * come back; after one answer every reference is read as before.
 */
function silentSourceBreaker(label) {
  let answered = false;
  let silences = 0;
  return {
    answered() { answered = true; },
    /** @returns {boolean} true when the loop should stop */
    failed(err) {
      // The HTTP status, where a response arrived: on the error itself
      // (SuccessFactors, browser) or in the message of `fetchPage`.
      const status = Number(err?.status || /^HTTP (\d{3}) /.exec(String(err?.message || ''))?.[1] || 0);
      if (status > 0 && status < 500) {
        answered = true;
        return false;
      }
      silences += 1;
      if (answered || silences < UNREACHABLE_LIMIT) return false;
      console.warn(`  🛑 ${label}: no response to the first ${silences} requests, the other references are skipped`);
      return true;
    },
  };
}

/* ── HTML Parsing — Listing Page ──────────────────────────────
 *
 * Tile structure (one `<li>` per job, repeated 3x for desktop/tablet/mobile
 * breakpoints — we only need the first, most complete occurrence):
 *
 *   <li class="job-tile job-id-{id} ..." data-url="/job/{slug}/{id}/" ...>
 *     ...
 *     <a class="jobTitle-link ..." href="/job/{slug}/{id}/">{title}</a>
 *     ...
 *     <div id="job-{id}-desktop-section-customfield1-value">{Departement}</div>
 *     <div id="job-{id}-desktop-section-customfield2-value">{Dienstabteilung}</div>
 *     <div id="job-{id}-desktop-section-adcode-value">{Referenz-Nr.}</div>
 *   </li>
 *
 * Exported (single source of truth for the tile regexes): the same portal
 * hosts the Stadtspital Zürich postings, and
 * `stadtspital-zuerich-job-parser.mjs` reuses this function on its
 * facet-filtered listing pages instead of duplicating the regexes.
 */
export function parseListingTiles(html = '') {
  const rows = [];
  const seen = new Set();
  const tileSplits = String(html || '').split('<li class="job-tile job-id-');

  for (let i = 1; i < tileSplits.length; i++) {
    const tile = tileSplits[i];
    const idMatch = tile.match(/^(\d+)/);
    const jobId = idMatch ? idMatch[1] : '';
    if (!jobId || seen.has(jobId)) continue;

    const urlMatch = tile.match(/data-url="([^"]+)"/);
    const titleMatch = tile.match(/jobTitle-link[^>]*>\s*([\s\S]*?)\s*<\/a>/);
    const deptMatch = tile.match(/customfield1-value">([^<]*)/);
    const unitMatch = tile.match(/customfield2-value">([^<]*)/);
    const refMatch = tile.match(/adcode-value">([^<]*)/);

    const title = titleMatch ? normalizeSpace(stripHtml(titleMatch[1])) : '';
    if (!title || title.length < 3 || !urlMatch) continue;
    // The jobTitle-link anchor is sometimes the SF j2w cookie-consent or
    // search widget rather than an actual posting — not a job, discard.
    if (isSuccessFactorsWidgetText(title)) continue;

    seen.add(jobId);
    rows.push({
      jobId,
      path: urlMatch[1],
      title,
      department: deptMatch ? normalizeSpace(deptMatch[1]) : '',
      unit: unitMatch ? normalizeSpace(unitMatch[1]) : '',
      ref: refMatch ? normalizeSpace(refMatch[1]) : '',
    });
  }

  return rows;
}

function zuerichListingResultCount(html, offset) {
  const labels = [...String(html).matchAll(/<span\b[^>]*\sid=["']tile-search-results-label["'][^>]*>([\s\S]*?)<\/span>/gi)];
  if (labels.length !== 1) return null;
  const label = normalizeSpace(stripHtml(labels[0][1]));
  const match = /^Es werden (\d+) bis \d+ von (\d+) Stellen angezeigt$/u.exec(label);
  if (!match || Number(match[1]) !== offset + 1) return null;
  const total = Number(match[2]);
  return Number.isSafeInteger(total) ? total : null;
}

/* ── Official ad pages ("Arbeiten für Zürich") ─────────────── */

function officialBlockText(blockHtml = '') {
  return normalizeDescriptionSpace(stripHtml(String(blockHtml)
    .replace(/<a\b[^>]*href="tel:[^"]*"[^>]*>[\s\S]*?<\/a>/gi, '')));
}

function extractReferenceNumber(html = '') {
  const renderedText = normalizeSpace(stripHtml(html));
  return (renderedText.match(/Referenz-Nr\.?\s*:?\s*(\d{3,})/i) || [])[1] || '';
}

/**
 * Parse one official ad page (`/…/jobs/job-detailseite.{id}.html`): the
 * Referenz-Nr. and the vacancy body — every `<stzh-richtext>` section of the
 * page content in order (intro, Aufgaben, Profil, Wir bieten, Über uns),
 * headings on their own line and list items as bullets. The "Interessiert?"
 * contact block (recruiter names and direct phone numbers) is left out, as
 * is page chrome outside the sections.
 *
 * @param {string} html
 * @returns {{ ref: string, description: string } | null}
 */
export function parseOfficialAdPage(html = '') {
  if (!html || typeof html !== 'string') return null;
  const content = (html.match(/<stzh-pagecontent\b[\s\S]*?<\/stzh-pagecontent>/i) || [html])[0];
  const ref = extractReferenceNumber(content);
  const sections = [];
  const re = /<stzh-richtext\b[^>]*>([\s\S]*?)<\/stzh-richtext>/gi;
  let m;
  while ((m = re.exec(content)) !== null) {
    if (CONTACT_PHONE_RE.test(stripHtml(m[1]))) continue;
    const text = officialBlockText(m[1]);
    if (text) sections.push(text);
  }
  const description = normalizeDescriptionBullets(sections.join('\n\n'));
  if (!ref || !description) return null;
  return { ref, description };
}

/**
 * Parse the current official ad markup (`/jobs/de/{unit}-{ref}.html`). The
 * current template no longer uses `<stzh-richtext>`; its vacancy sections
 * are ordinary headings and lists inside the page's main content. Keep the
 * section allow-list narrow so navigation, recruiter contacts and footer
 * copy cannot become indexed vacancy text.
 *
 * @param {string} html
 * @returns {{ ref: string, description: string } | null}
 */
export function parseCurrentOfficialAdPage(html = '') {
  if (!html || typeof html !== 'string') return null;
  const content = (html.match(/<main\b[\s\S]*?<\/main>/i)
    || html.match(/<article\b[\s\S]*?<\/article>/i)
    || [html])[0];
  const ref = extractReferenceNumber(content);
  const headings = [];
  const headingRe = /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi;
  let match;
  while ((match = headingRe.exec(content)) !== null) {
    const heading = normalizeSpace(stripHtml(match[1])).replace(/\s+/g, ' ');
    if (heading) headings.push({ heading, start: match.index, end: headingRe.lastIndex });
  }

  const sections = [];
  for (let index = 0; index < headings.length; index += 1) {
    const current = headings[index];
    if (!/^(Aufgaben|Profil|Wir bieten|Über uns)$/iu.test(current.heading)) continue;
    const next = headings[index + 1];
    const block = content.slice(current.end, next?.start ?? content.length);
    const text = normalizeDescriptionBullets(officialBlockText(block));
    if (text) sections.push(`${current.heading}\n${text}`);
  }

  const description = normalizeDescriptionBullets(sections.join('\n\n'));
  if (!ref || !description) return null;
  return { ref, description };
}

/**
 * Extract current official detail links and bind them to their explicit
 * Referenz-Nr. The unit slug is opaque and must be discovered from the
 * official index; deriving it from a tile's department would be an unsafe
 * first-match fallback.
 *
 * @param {string} html
 * @param {Set<string>} wantedRefs
 * @returns {Map<string, string>}
 */
export function parseCurrentOfficialJobLinks(html = '', wantedRefs = new Set()) {
  return currentOfficialJobLinks(
    [...String(html || '').matchAll(/<a\b[^>]*>/gi)].map((match) => htmlAttribute(match[0], 'href').replace(/&amp;/gi, '&')),
    wantedRefs,
  );
}

/** Referenz-Nr. → canonical `/jobs/de/{unit}-{ref}.html` URL (no query), first link of a reference wins. */
function currentOfficialJobLinks(hrefs, wantedRefs) {
  const byRef = new Map();
  const officialHostname = new URL(OFFICIAL_HOST).hostname;
  for (const href of hrefs) {
    if (!href) continue;
    let url;
    try {
      url = new URL(href, OFFICIAL_HOST);
    } catch {
      continue;
    }
    if (url.hostname !== officialHostname) continue;
    const pathMatch = url.pathname.match(/^\/jobs\/de\/[^/]+-(\d+)\.html$/i);
    if (!pathMatch) continue;
    const ref = pathMatch[1];
    if (wantedRefs.size && !wantedRefs.has(ref)) continue;
    url.hash = '';
    url.search = '';
    if (!byRef.has(ref)) byRef.set(ref, url.href);
  }
  return byRef;
}

/** Only a unique posting explicitly identifying this fetched ad may date it. */
function officialAdPublication(html, pageUrl) {
  const canonical = (value) => {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
      const url = new URL(value, pageUrl);
      if (!['https:', 'http:'].includes(url.protocol)) return null;
      url.hash = '';
      return url.href.replace(/\/$/, '');
    } catch { return null; }
  };
  const expected = canonical(pageUrl);
  const matching = extractJobPostingsLd(html).filter((posting) => {
    const urls = [posting.url, ...(Array.isArray(posting.sameAs) ? posting.sameAs : [posting.sameAs])]
      .filter((value) => value !== undefined && value !== null);
    return urls.length > 0 && urls.every((value) => canonical(value) === expected);
  });
  return sourcePostingDateFields(matching.length === 1 ? matching[0].datePosted : '');
}

function currentPortalDetailUrl(row) {
  const rawPath = String(row?.path || '');
  if (!rawPath) return '';
  try {
    const url = new URL(rawPath, CURRENT_PORTAL_ORIGIN);
    if (url.origin !== CURRENT_PORTAL_ORIGIN) return '';
    if (!/^\/job\/[^/]+\/\d+\/?$/.test(url.pathname)) return '';
    return url.href;
  } catch {
    return '';
  }
}

/** Only the same exact ATS URL and requisition can reuse an old source body. */
export function planZuerichDetailRows(rows, existingJobs) {
  const refOf = (value) => /^\d+$/.test(String(value ?? '')) ? String(value) : '';
  const active = rows.map((row) => ({ row, ref: refOf(row.ref), url: currentPortalDetailUrl(row) }));
  const existingByUrl = Map.groupBy(existingJobs, (job) => job.url);
  const existingByRef = Map.groupBy(existingJobs, (job) => refOf(job.referenceNumber));
  const listingByUrl = Map.groupBy(active, (entry) => entry.url);
  const listingByRef = Map.groupBy(active, (entry) => entry.ref);
  const verifiedPriorRefs = new Set();
  const safeRows = [];
  for (const { row, ref, url } of active) {
    if (!ref || !url || url !== `${CURRENT_PORTAL_ORIGIN}${row.path}`
      || listingByRef.get(ref).length !== 1 || listingByUrl.get(url).length !== 1) continue;
    const previousUrl = existingByUrl.get(url) || [];
    const previousRef = existingByRef.get(ref) || [];
    const prior = previousUrl.length === 1 && previousRef.length === 1 && previousUrl[0] === previousRef[0]
      ? previousUrl[0] : null;
    if (!prior && (previousUrl.length > 0 || previousRef.length > 0)) continue;
    if (prior?.sourceLang === 'de' && meetsSourceBodyFloor(prior.descriptionByLocale?.de || prior.description)) {
      verifiedPriorRefs.add(ref);
    }
    safeRows.push(row);
  }
  return { safeRows, verifiedPriorRefs };
}

function currentPortalDetailIdentity(rawUrl = '') {
  const markupDecodedUrl = String(rawUrl || '').replace(/&amp;/gi, '&');
  try {
    const url = new URL(markupDecodedUrl, CURRENT_PORTAL_ORIGIN);
    if (url.origin !== CURRENT_PORTAL_ORIGIN) return null;
    const match = url.pathname.match(/^\/job\/[^/]+\/(\d+)\/?$/);
    if (!match) return null;
    return { jobId: match[1] };
  } catch {
    return null;
  }
}

function htmlAttribute(markup, name) {
  const match = String(markup || '').match(new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    'i',
  ));
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? '';
}

function currentPortalCanonicalUrls(html = '') {
  const urls = [];
  for (const match of String(html || '').matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    const rel = htmlAttribute(tag, 'rel').toLowerCase().split(/\s+/).filter(Boolean);
    if (rel.includes('canonical')) {
      const href = htmlAttribute(tag, 'href');
      if (href) urls.push(href);
    }
  }
  for (const { raw: tag } of scanMarkupStartTags(html, 'meta')) {
    const property = (readAttr(tag, 'property') || readAttr(tag, 'name')).toLowerCase();
    if (property === 'og:url') {
      const content = readAttr(tag, 'content');
      if (content) urls.push(content);
    }
  }
  return urls;
}

function currentPortalReferences(html = '') {
  const text = normalizeSpace(stripHtml(String(html || '')));
  const refs = new Set();
  const pattern = /\bReferenz(?:\s*[-‐‑‒–—]\s*|\s+)Nr\.?\s*:?\s*([A-Za-z0-9][A-Za-z0-9_-]{0,63})\b/giu;
  for (const match of text.matchAll(pattern)) refs.add(String(match[1]).toLowerCase());
  return refs;
}

function currentPortalDetailMatches(row, payload, requestedUrl) {
  const expectedUrl = currentPortalDetailIdentity(requestedUrl);
  if (!expectedUrl) return false;

  const urls = [
    ...currentPortalCanonicalUrls(payload?.html || ''),
    payload?.url,
    payload?.finalUrl,
  ].filter((value) => typeof value === 'string' && value.trim());
  let urlMatched = false;
  for (const rawUrl of urls) {
    const identity = currentPortalDetailIdentity(rawUrl);
    if (!identity || identity.jobId !== expectedUrl.jobId) return false;
    urlMatched = true;
  }

  const references = currentPortalReferences(payload?.html || '');
  if (references.size > 1) return false;
  const expectedRef = String(row?.ref || '').trim().toLowerCase();
  const referenceMatched = references.size === 1 && references.has(expectedRef);
  if (references.size === 1 && !referenceMatched) return false;

  // The fallback may expose either the official reference or the current
  // portal's canonical detail URL. If both are present, both must agree.
  return referenceMatched || urlMatched;
}

/**
 * Pick the source-backed body from a hydrated current-portal detail page.
 * The shared CSB parser handles the normal property/microdata shapes; the
 * rendered selector is a narrow fallback for the current branded skin, whose
 * body is present in the DOM after hydration but not in the server markup.
 */
function parseCurrentPortalDetail({ html = '', descriptionHtml = '' } = {}) {
  const parsed = parseCsbDetailPage(html);
  const sharedDescription = parsed?.descriptionText || '';
  if (meetsSourceBodyFloor(sharedDescription)) return sharedDescription;

  const renderedDescription = normalizeDescriptionBullets(stripHtml(descriptionHtml));
  return meetsSourceBodyFloor(renderedDescription) ? renderedDescription : '';
}

async function readRenderedCurrentPortalDescription(page) {
  try {
    return await page.evaluate(({ selector, minWords }) => {
      const candidates = [...document.querySelectorAll(selector)]
        .map((node) => {
          const text = (node.textContent || '').trim();
          const wordCount = text.split(/\s+/)
            .filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
          return { html: node.innerHTML || '', wordCount };
        })
        .filter((candidate) => candidate.html && candidate.wordCount >= minWords)
        .sort((left, right) => right.wordCount - left.wordCount || right.html.length - left.html.length);
      return candidates[0]?.html || '';
    }, { selector: CURRENT_DETAIL_SELECTORS, minWords: MIN_SOURCE_BODY_WORDS });
  } catch {
    return '';
  }
}

async function fetchCurrentPortalDetailWithBrowser(context, url, delayMs) {
  let page;
  try {
    page = await fetchWithRateLimit(context, url, {
      minDelayMs: Math.max(delayMs, CURRENT_DETAIL_MIN_DELAY_MS),
    });
    await page.waitForFunction(
      ({ selector, minWords }) => [...document.querySelectorAll(selector)].some((node) => {
        const words = String(node.textContent || '')
          .trim()
          .split(/\s+/)
          .filter((token) => /[\p{L}\p{N}]/u.test(token));
        return words.length >= minWords;
      }),
      { selector: CURRENT_DETAIL_SELECTORS, minWords: MIN_SOURCE_BODY_WORDS },
      { timeout: CURRENT_DETAIL_WAIT_MS },
    ).catch(() => {
      // `page.content()` below still captures a server-rendered CSB body if a
      // tenant changes the selector without changing the detail contract.
    });
    const status = await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.responseStatus || 0)
      .catch(() => 0);
    if (status >= 500) throw Object.assign(new Error(`HTTP ${status} from ${url}`), { status });
    return {
      url: page.url(),
      html: await page.content(),
      descriptionHtml: await readRenderedCurrentPortalDescription(page),
    };
  } finally {
    if (page) await page.close().catch(() => {});
  }
}

/**
 * Read current jobs2web detail pages when the retired official-ad index is
 * unavailable. The fallback is deliberately fail-closed: a page contributes
 * only its own hydrated body and the caller still applies the 50-word source
 * floor; if every requested page is empty, the whole crawler fails rather
 * than publishing an empty or synthetic snapshot.
 *
 * @param {Set<string>} wantedRefs
 * @param {number} delayMs
 * @param {Array<{ ref?: string, path?: string }>} detailRows
 * @param {{ publicationByRef?: Map<string, ReturnType<typeof sourcePostingDateFields>>, fetchCurrentDetailPage?: (url: string, row: object) => Promise<string|{url?: string, finalUrl?: string, html?: string, descriptionHtml?: string}> }} options
 * @returns {Promise<Map<string, string>>}
 */
async function fetchCurrentPortalAdTexts(wantedRefs, delayMs, detailRows, {
  publicationByRef,
  fetchCurrentDetailPage,
  allowPartial = false,
  detailWindowSlot = null,
} = {}) {
  const rowsByRef = new Map();
  for (const row of Array.isArray(detailRows) ? detailRows : []) {
    const ref = String(row?.ref || '');
    if (!ref || (wantedRefs.size && !wantedRefs.has(ref))) continue;
    const url = currentPortalDetailUrl(row);
    if (url && !rowsByRef.has(ref)) rowsByRef.set(ref, { row, url });
  }

  if (rowsByRef.size === 0) {
    throw new Error('Stadt Zürich current job portal detail fallback has no safe detail URLs: no posting has its vacancy text');
  }

  const byRef = new Map();
  let attempts = 0;
  const diagnostics = detailDiagnostics();
  let browser;
  let context;
  try {
    if (!fetchCurrentDetailPage) {
      browser = await createBrowser({ userAgent: USER_AGENT });
      context = await createPoliteContext(browser, { userAgent: USER_AGENT });
    }

    console.log(`  🌐 Current portal detail fallback: ${rowsByRef.size} page(s)`);
    const breaker = silentSourceBreaker('Current portal detail pages');
    for (const [ref, { row, url }] of rotateDetailWindow([...rowsByRef], detailWindowSlot)) {
      if (attempts >= CURRENT_DETAIL_ATTEMPT_LIMIT) {
        diagnostics.stopReason = 'attempt-budget';
        if (allowPartial) break;
        throw Object.assign(new Error('Stadt Zürich rendered detail attempt budget exhausted'), {
          code: 'ZURICH_DETAIL_BUDGET',
        });
      }
      attempts += 1;
      try {
        const fetched = fetchCurrentDetailPage
          ? await fetchCurrentDetailPage(url, row)
          : await fetchCurrentPortalDetailWithBrowser(context, url, delayMs);
        const payload = typeof fetched === 'string' ? { html: fetched } : (fetched || {});
        breaker.answered();
        const description = parseCurrentPortalDetail(payload);
        if (!description) {
          diagnostics.reject('below-floor');
          continue;
        }
        if (!currentPortalDetailMatches(row, payload, url)) {
          diagnostics.reject('identity-mismatch');
          continue;
        }
        byRef.set(ref, description);
        publicationByRef?.set(ref, officialAdPublication(payload.html || '', url));
      } catch (err) {
        diagnostics.requestFailed(err);
        // fetch-failure-status: a silent source is recorded separately from request failures
        if (breaker.failed(err)) { diagnostics.stopReason = 'silent-source'; break; }
      }
    }
  } finally {
    diagnostics.report('rendered-ats', wantedRefs.size, byRef.size, attempts);
    await closeAll(browser);
  }

  if (byRef.size === 0 && !allowPartial) {
    throw new Error('Stadt Zürich current job portal detail fallback yielded no vacancy text: all requested pages were empty or below the source floor');
  }
  return byRef;
}

function successFactorsDetailUrl(ref) {
  const url = new URL('/career', SUCCESSFACTORS_CAREER_ORIGIN);
  url.searchParams.set('company', SUCCESSFACTORS_COMPANY);
  url.searchParams.set('career_ns', 'job_application');
  url.searchParams.set('career_job_req_id', String(ref));
  url.searchParams.set('jobPipeline', SUCCESSFACTORS_JOB_PIPELINE);
  return url.href;
}

/**
 * Read the current source of truth behind the branded jobs2web detail page.
 * The vanity `/job/{slug}/{id}/` route exposes the title and application
 * chrome but no vacancy body; its CTA carries the same Referenz-Nr. into the
 * server-rendered SuccessFactors career page. Keep the reference check here
 * so a redirect or stale requisition cannot attribute a neighbouring body's
 * text to the listing row.
 */
async function fetchSuccessFactorsAdTextsByReference(wantedRefs, delayMs, publicationByRef) {
  const byRef = new Map();
  const refs = [...wantedRefs].filter((ref) => /^\d+$/.test(String(ref)));

  let attempts = 0;
  const diagnostics = detailDiagnostics();
  const breaker = silentSourceBreaker('SuccessFactors career detail');
  for (const ref of refs) {
    if (attempts >= CURRENT_DETAIL_ATTEMPT_LIMIT) {
      diagnostics.stopReason = 'attempt-budget';
      break;
    }
    attempts += 1;
    const pageUrl = successFactorsDetailUrl(ref);
    try {
      let yielded = false;
      for await (const posting of fetchSuccessFactorsJobs(pageUrl, {
        company: STADT_ZUERICH_COMPANY_NAME,
        tenant: SUCCESSFACTORS_COMPANY,
        userAgent: USER_AGENT,
        minDelayMs: 0,
        lang: 'de_DE',
      })) {
        yielded = true;
        const actualRef = String(posting?.jobReqId || '');
        if (actualRef !== String(ref)) {
          diagnostics.reject('identity-mismatch');
          break;
        }
        const description = normalizeDescriptionBullets(stripHtml(posting?.descriptionHtml || ''));
        if (meetsSourceBodyFloor(description)) {
          byRef.set(String(ref), description);
          const publication = sourcePostingDateFields(posting?.datePosted || posting?.postedDate || '');
          if (publication.postedDate) publicationByRef?.set(String(ref), publication);
        } else {
          diagnostics.reject('below-floor');
        }
        break;
      }
      if (!yielded) diagnostics.reject('no-posting');
      breaker.answered();
    } catch (err) {
      diagnostics.requestFailed(err);
      // fetch-failure-status: a silent source is recorded separately from request failures
      if (breaker.failed(err)) { diagnostics.stopReason = 'silent-source'; break; }
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  diagnostics.report('successfactors-direct', wantedRefs.size, byRef.size, attempts);
  return { texts: byRef, budgetExhausted: diagnostics.stopReason === 'attempt-budget' };
}

async function readCurrentOfficialIndexHtml(wantedRefs, delayMs, fetchCurrentOfficialIndexPage) {
  if (fetchCurrentOfficialIndexPage) {
    return String(await fetchCurrentOfficialIndexPage([...wantedRefs]) || '');
  }

  let browser;
  let page;
  try {
    browser = await createBrowser({ userAgent: USER_AGENT });
    const context = await createPoliteContext(browser, { userAgent: USER_AGENT });
    page = await fetchWithRateLimit(context, CURRENT_OFFICIAL_JOBPORTAL_URL, {
      minDelayMs: Math.max(delayMs, CURRENT_DETAIL_MIN_DELAY_MS),
    });
    // `/jobportal` is a search form, not a static listing. Submit its empty
    // search once so the current result cards (and their opaque unit slugs)
    // are rendered before we inspect the links.
    const searchControls = page.locator('button, input[type="submit"], a');
    for (let index = 0; index < await searchControls.count(); index += 1) {
      const control = searchControls.nth(index);
      const label = await control.evaluate((node) => (
        node.textContent || node.getAttribute('value') || ''
      ).trim()).catch(() => '');
      if (!/^suche$/i.test(label) || !(await control.isVisible().catch(() => false))) continue;
      await control.click().catch(() => null);
      break;
    }
    await page.waitForFunction(() => [...document.querySelectorAll('a[href]')].some((anchor) => {
      try {
        return /^\/jobs\/de\/[^/]+-\d+\.html$/i.test(new URL(anchor.href, window.location.href).pathname);
      } catch {
        return false;
      }
    }), {}, { timeout: CURRENT_OFFICIAL_INDEX_WAIT_MS }).catch(() => {
      // The page content is still inspected below. A future template may
      // render links server-side or expose them only after a search action.
    });

    // The official portal may initially render only a page of cards. Expand
    // the bounded "more jobs" control while it adds new current-detail
    // links; never fabricate a unit slug from the jobs2web tile.
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const currentHtml = await page.content();
      const links = parseCurrentOfficialJobLinks(currentHtml, wantedRefs);
      if ([...wantedRefs].every((ref) => links.has(ref))) break;
      const more = page.locator('button, a')
        .filter({ hasText: /mehr anzeigen|weitere stellen|mehr stellen/i })
        .first();
      if (!(await more.isVisible().catch(() => false))) break;
      const before = await page.locator('a[href*="/jobs/de/"]').count().catch(() => 0);
      await more.click().catch(() => null);
      await page.waitForFunction((count) => document.querySelectorAll('a[href*="/jobs/de/"]').length > count, before, { timeout: 5_000 }).catch(() => {});
    }
    return await page.content();
  } finally {
    if (page) await page.close().catch(() => {});
    await closeAll(browser);
  }
}

/**
 * Read current official detail pages discovered from the migrated jobportal.
 * Each page is accepted only when its embedded Referenz-Nr. equals the
 * jobs2web tile reference, and only the source-backed section body is kept.
 */
async function fetchCurrentOfficialAdTexts(wantedRefs, delayMs, publicationByRef, {
  fetchCurrentOfficialIndexPage,
  attemptedOfficialDetails,
  listedOfficialRefs,
} = {}) {
  if (!wantedRefs.size) return new Map();

  let indexHtml;
  try {
    indexHtml = await readCurrentOfficialIndexHtml(
      wantedRefs,
      delayMs,
      fetchCurrentOfficialIndexPage,
    );
  } catch (err) {
    logIndexUnavailable('rendered-official-index', wantedRefs.size, err);
    return new Map();
  }

  const links = parseCurrentOfficialJobLinks(indexHtml, wantedRefs);
  if (links.size === 0) {
    logDetailCoverage('rendered-official-index', wantedRefs.size, 0, 0, 'no-matching-refs', { indexAttempts: 1 });
    return new Map();
  }
  for (const ref of links.keys()) listedOfficialRefs.add(ref);
  return readCurrentOfficialAdPages(links, delayMs, publicationByRef, attemptedOfficialDetails, 'rendered-official-index', wantedRefs.size);
}

async function readCurrentOfficialAdPages(links, delayMs, publicationByRef, attemptedDetails, stage, wanted) {
  console.log(`  📰 Current official ad pages listed: ${links.size}`);

  const byRef = new Map();
  let attempts = 0;
  const diagnostics = detailDiagnostics();
  const breaker = silentSourceBreaker('Current official ad pages');
  for (const [ref, pageUrl] of links) {
    const attemptKey = JSON.stringify([ref, pageUrl]);
    if (attemptedDetails.has(attemptKey)) continue;
    attemptedDetails.add(attemptKey);
    attempts += 1;
    try {
      const html = await fetchPage(pageUrl);
      breaker.answered();
      const parsed = parseCurrentOfficialAdPage(html) || parseOfficialAdPage(html);
      if (!parsed || parsed.ref !== ref) {
        diagnostics.reject(parsed ? 'identity-mismatch' : 'missing-valid-body');
      } else {
        byRef.set(ref, parsed.description);
        publicationByRef?.set(ref, officialAdPublication(html, pageUrl));
      }
    } catch (err) {
      diagnostics.requestFailed(err);
      // fetch-failure-status: a silent source is recorded separately from request failures
      if (breaker.failed(err)) { diagnostics.stopReason = 'silent-source'; break; }
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  diagnostics.report(stage, wanted, byRef.size, attempts, { indexAttempts: 1 });
  return byRef;
}

/**
 * The same ad pages as {@link fetchCurrentOfficialAdTexts}, with the index read over plain HTTP: the JSON behind
 * the `/jobportal` search form (one answer, every vacancy of the city) instead of a rendered page. No browser, so
 * every request can also be served by a residential page-store.
 *
 * @param {Set<string>} wantedRefs Referenz-Nr. of the tiles to fill
 * @param {number} delayMs pause between two ad pages
 * @param {{ publicationByRef?: Map<string, ReturnType<typeof sourcePostingDateFields>> }} [options]
 * @returns {Promise<{ listed: Set<string>, texts: Map<string, string> } | null>} `listed` = the wanted references the
 *   index carries; null when the index is unavailable, lists none of them or no listed page yields a text
 */
export async function fetchCurrentIndexAdTexts(wantedRefs, delayMs, { publicationByRef, attemptedOfficialDetails = new Set(), listedOfficialRefs = new Set() } = {}) {
  if (!wantedRefs.size) return null;
  let results;
  try {
    const params = new URLSearchParams({
      q: '',
      lang: 'de',
      compResource: CURRENT_OFFICIAL_SEARCH_COMPONENT,
      variant: 'default',
      offset: '0',
      limit: String(OFFICIAL_JOBSEARCH_LIMIT),
    });
    results = JSON.parse(await fetchPage(`${CURRENT_OFFICIAL_SEARCH_URL}?${params}`))?.results;
  } catch (err) {
    logIndexUnavailable('current-json-index', wantedRefs.size, err);
    return null;
  }
  const links = currentOfficialJobLinks((Array.isArray(results) ? results : []).map((row) => String(row?.href || '')), wantedRefs);
  if (links.size === 0) {
    logDetailCoverage('current-json-index', wantedRefs.size, 0, 0, Array.isArray(results) ? 'no-matching-refs' : 'invalid-index', { indexAttempts: 1 });
    console.warn('  ⚠️ Current official search index lists none of the wanted references.');
    return null;
  }
  for (const ref of links.keys()) listedOfficialRefs.add(ref);
  const texts = await readCurrentOfficialAdPages(links, delayMs, publicationByRef, attemptedOfficialDetails, 'current-json-index', wantedRefs.size);
  return texts.size > 0 ? { listed: new Set(links.keys()), texts } : null;
}

/**
 * Referenz-Nr. → full vacancy text, read from the city's official ad pages.
 * The city crawler starts with the current JSON index. When that source yields
 * no text, use the legacy portal index, then reference-bound current sources
 * (the migrated official jobportal and SuccessFactors), the retired
 * deterministic official detail URL, and finally the hydrated jobs2web detail
 * page. Each fallback is tied to the tile's exact reference or validated
 * detail URL, so a portal migration cannot empty the board or attribute a
 * neighbouring page to a tile.
 *
 * Exported for `stadtspital-zuerich-job-parser.mjs`, whose tiles live on the
 * same portal: `unit` keeps only the ad pages whose Dienstabteilung (the
 * index entry's first meta value) matches, so that crawler reads its own
 * ~90 pages instead of the whole city index.
 *
 * @param {Set<string>} wantedRefs Referenz-Nr. of the tiles to fill
 * @param {number} delayMs pause between two ad pages
 * @param {{ unit?: RegExp, publicationByRef?: Map<string, ReturnType<typeof sourcePostingDateFields>>, detailRows?: Array<{ ref?: string, path?: string }>, fetchCurrentDetailPage?: (url: string, row: object) => Promise<string|{url?: string, finalUrl?: string, html?: string, descriptionHtml?: string}>, fetchCurrentOfficialIndexPage?: (wantedRefs: string[]) => Promise<string>, preferCurrentIndex?: boolean }} [options]
 * @returns {Promise<Map<string, string>>}
 */
export async function fetchOfficialAdTexts(wantedRefs, delayMs, {
  unit,
  publicationByRef,
  detailRows,
  fetchCurrentDetailPage,
  fetchCurrentOfficialIndexPage,
  preferCurrentIndex = false,
  attemptedOfficialDetails = new Set(),
  listedOfficialRefs = new Set(),
  verifiedPriorRefs = null,
  detailAttemptSequence = 0,
} = {}) {
  const detailWindowSlot = verifiedPriorRefs ? detailAttemptSequence : null;
  const rotateRefs = (refs) => new Set(rotateDetailWindow([...refs], detailWindowSlot));
  const byRef = new Map();
  const mergeByRef = (source) => {
    for (const [ref, description] of source) {
      const key = String(ref);
      if (!byRef.has(key)) byRef.set(key, description);
    }
  };
  const missingRefs = () => new Set(
    [...wantedRefs]
      .map((ref) => String(ref))
      .filter((ref) => !byRef.has(ref)),
  );
  const missingFallbackRefs = () => new Set(
    [...missingRefs()].filter((ref) => !verifiedPriorRefs?.has(ref)),
  );
  const recoverReferenceBoundFallbacks = async ({ includeSuccessFactors = true } = {}) => {
    let refsToFill = missingFallbackRefs();
    if (verifiedPriorRefs && refsToFill.size === 0) return byRef;
    let successFactorsBudgetExhausted = false;
    if (includeSuccessFactors) {
      const successFactors = await fetchSuccessFactorsAdTextsByReference(rotateRefs(refsToFill), delayMs, publicationByRef);
      mergeByRef(successFactors.texts);
      successFactorsBudgetExhausted = successFactors.budgetExhausted;
      refsToFill = missingFallbackRefs();
    }
    if (wantedRefs.size > 0 && refsToFill.size === 0) return byRef;

    const currentOfficial = await fetchCurrentOfficialAdTexts(
      refsToFill,
      delayMs,
      publicationByRef,
      { fetchCurrentOfficialIndexPage, attemptedOfficialDetails, listedOfficialRefs },
    );
    mergeByRef(currentOfficial);
    refsToFill = missingFallbackRefs();
    if (wantedRefs.size > 0 && refsToFill.size === 0) return byRef;

    const direct = await fetchOfficialAdTextsByReference(
      rotateRefs(refsToFill), delayMs, publicationByRef, verifiedPriorRefs ? CURRENT_DETAIL_ATTEMPT_LIMIT : Infinity,
    );
    mergeByRef(direct);
    refsToFill = missingFallbackRefs();
    if (wantedRefs.size > 0 && refsToFill.size === 0) return byRef;

    if (Array.isArray(detailRows) && detailRows.length > 0) {
      console.warn('  ⚠️ Official reference pages unavailable; using current portal detail pages.');
      try {
        const current = await fetchCurrentPortalAdTexts(
          wantedRefs.size > 0 ? refsToFill : wantedRefs,
          delayMs,
          detailRows,
          { publicationByRef, fetchCurrentDetailPage, allowPartial: Boolean(verifiedPriorRefs), detailWindowSlot },
        );
        mergeByRef(current);
      } catch (err) {
        if (err?.code === 'ZURICH_DETAIL_BUDGET' || byRef.size === 0) throw err;
        console.warn(`  ⚠️ Current portal detail fallback yielded no additional vacancy text — ${err?.message || err}`);
      }
    }

    if (!verifiedPriorRefs && successFactorsBudgetExhausted && byRef.size > 0 && missingRefs().size > 0) {
      throw Object.assign(new Error(
        'Stadt Zürich SuccessFactors attempt budget exhausted with unresolved vacancy text',
      ), { code: 'ZURICH_DETAIL_BUDGET' });
    }

    return byRef.size > 0 || verifiedPriorRefs ? byRef : null;
  };
  if (preferCurrentIndex) {
    const current = await fetchCurrentIndexAdTexts(wantedRefs, delayMs, { publicationByRef, attemptedOfficialDetails, listedOfficialRefs });
    if (current) {
      mergeByRef(current.texts);
      if (missingRefs().size === 0) return byRef;
      return await recoverReferenceBoundFallbacks() ?? byRef;
    }
  }

  let index;
  try {
    const params = new URLSearchParams({
      q: '',
      lang: 'de',
      compResource: OFFICIAL_JOBSEARCH_COMPONENT,
      variant: 'default',
      offset: '0',
      limit: String(OFFICIAL_JOBSEARCH_LIMIT),
    });
    index = JSON.parse(await fetchPage(`${OFFICIAL_JOBSEARCH_URL}?${params}`));
  } catch (err) {
    const failure = logIndexUnavailable('legacy-json-index', wantedRefs.size, err);
    const recovered = await recoverReferenceBoundFallbacks();
    if (recovered) return recovered;
    throw new Error(`Stadt Zürich official ad index unavailable (${failure}): no posting has its vacancy text`);
  }
  const hrefs = [...new Set((Array.isArray(index?.results) ? index.results : [])
    .filter((r) => !unit || unit.test(String(Array.isArray(r?.meta) ? r.meta[0] || '' : '')))
    .map((r) => String(r?.href || ''))
    .filter((href) => /\/job-detailseite\.\d+\.html$/.test(href)))];
  if (hrefs.length === 0) {
    logDetailCoverage('legacy-json-index', wantedRefs.size, 0, 0, Array.isArray(index?.results) ? 'no-matching-refs' : 'invalid-index', { indexAttempts: 1 });
    if (Array.isArray(detailRows) && detailRows.length > 0) {
      const recovered = await recoverReferenceBoundFallbacks();
      if (recovered) return recovered;
      throw new Error('Stadt Zürich official ad index returned no usable pages: no posting has its vacancy text');
    }
  }
  console.log(`  📰 Official ad pages listed: ${hrefs.length}`);
  let attempts = 0;
  const diagnostics = detailDiagnostics();
  const breaker = silentSourceBreaker('Official ad pages');
  for (const href of hrefs) {
    if (wantedRefs.size && [...wantedRefs].every((ref) => byRef.has(ref))) break;
    attempts += 1;
    try {
      const html = await fetchPage(`${OFFICIAL_HOST}${href}`);
      breaker.answered();
      const parsed = parseOfficialAdPage(html);
      if (!parsed) diagnostics.reject('missing-valid-body');
      else if (!byRef.has(parsed.ref)) {
        byRef.set(parsed.ref, parsed.description);
        publicationByRef?.set(parsed.ref, officialAdPublication(html, `${OFFICIAL_HOST}${href}`));
      }
    } catch (err) {
      diagnostics.requestFailed(err);
      // fetch-failure-status: a silent source is recorded separately from request failures
      if (breaker.failed(err)) { diagnostics.stopReason = 'silent-source'; break; }
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }

  if (hrefs.length > 0) {
    diagnostics.report('legacy-json-index', wantedRefs.size, byRef.size, attempts, { indexAttempts: 1 });
  }

  // A partial legacy index can remain usable during a portal migration. Keep
  // explicit legacy matches and continue the reference-bound fallback chain
  // for every wanted reference it did not identify.
  if (byRef.size > 0 && missingRefs().size > 0) {
    const recovered = await recoverReferenceBoundFallbacks({ includeSuccessFactors: false });
    if (recovered) return recovered;
  }

  // A stale legacy index can still return links while every old detail page
  // is gone. Only then use the complete reference-bound fallback chain.
  if (byRef.size === 0) {
    const recovered = await recoverReferenceBoundFallbacks();
    if (recovered) return recovered;
  }
  return byRef;
}

async function fetchOfficialAdTextsByReference(wantedRefs, delayMs, publicationByRef, attemptLimit = Infinity) {
  const byRef = new Map();
  const refs = [...wantedRefs].filter((ref) => /^\d+$/.test(String(ref)));
  let attempts = 0;
  const diagnostics = detailDiagnostics();
  const breaker = silentSourceBreaker('Official ad pages by reference');
  for (const ref of refs) {
    if (wantedRefs.size && [...wantedRefs].every((wantedRef) => byRef.has(String(wantedRef)))) break;
    if (attempts >= attemptLimit) { diagnostics.stopReason = 'attempt-budget'; break; }
    attempts += 1;
    const pageUrl = `${OFFICIAL_HOST}${OFFICIAL_JOB_DETAIL_PATH}${encodeURIComponent(ref)}.html`;
    try {
      const html = await fetchPage(pageUrl);
      breaker.answered();
      const parsed = parseOfficialAdPage(html);
      if (!parsed || parsed.ref !== String(ref)) {
        diagnostics.reject(parsed ? 'identity-mismatch' : 'missing-valid-body');
      } else {
        byRef.set(parsed.ref, parsed.description);
        publicationByRef?.set(parsed.ref, officialAdPublication(html, pageUrl));
      }
    } catch (err) {
      diagnostics.requestFailed(err);
      // fetch-failure-status: a silent source is recorded separately from request failures
      if (breaker.failed(err)) { diagnostics.stopReason = 'silent-source'; break; }
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }
  diagnostics.report('legacy-detail-by-reference', wantedRefs.size, byRef.size, attempts);
  return byRef;
}

/* ── Main Fetch Function ──────────────────────────────────── */

/**
 * Fetch all Stadt Zürich jobs from the public jobs2web listing.
 * Returns an array of ParsedJob objects (source-locale only, German).
 */
export async function fetchAllStadtZuerichJobs({
  fetchCurrentDetailPage, fetchCurrentOfficialIndexPage, requireListedOfficialDetails = false,
  allowPartialDetails = false, existingJobs = [], detailAttemptSequence = 0,
} = {}) {
  console.log('🔍 Fetching Stadt Zürich (municipal administration) jobs');
  console.log(`   Source: ${SEARCH_BASE}\n`);

  const allRows = [];
  const seenIds = new Set();
  let listingComplete = true;
  let listingTotal = null;
  const delayMs = Number(process.env.JOBS_CRAWLER_DELAY_MS) || 400;

  for (let page = 0; page < MAX_PAGES; page++) {
    const startrow = page * PAGE_SIZE;
    const url = `${SEARCH_BASE}?q=&sortColumn=referencedate&sortDirection=desc&startrow=${startrow}`;
    let html;
    try {
      html = await fetchPage(url);
    } catch (err) {
      console.warn(`  ⚠️ Failed to fetch listing page ${page} (startrow=${startrow}): ${err.message}`);
      throw err;
    }
    const parsedRows = parseListingTiles(html);
    const rows = parsedRows.filter((r) => !seenIds.has(r.jobId));
    if (allowPartialDetails) {
      const pageTotal = zuerichListingResultCount(html, startrow);
      if (pageTotal === null || (listingTotal !== null && listingTotal !== pageTotal)
        || rows.length !== Math.min(PAGE_SIZE, Math.max(0, pageTotal - startrow))) listingComplete = false;
      listingTotal ??= pageTotal;
    }
    console.log(`  📄 Page ${page} (startrow=${startrow}): ${rows.length} new job(s)`);
    if (rows.length === 0) break;
    for (const r of rows) {
      seenIds.add(r.jobId);
      allRows.push(r);
    }
    if (allowPartialDetails && listingComplete && startrow + rows.length === listingTotal) break;
    if (rows.length < PAGE_SIZE) break;
    if (page < MAX_PAGES - 1) await new Promise((r) => setTimeout(r, delayMs));
  }
  if (allowPartialDetails && allRows.length !== listingTotal) listingComplete = false;

  if (allRows.length === 0) {
    console.warn('⚠️ No job listings found.');
    return [];
  }

  console.log(`\n  📋 Total unique listings discovered: ${allRows.length}`);

  // Filter out entities that already have their OWN dedicated crawler
  // pulling from a different source site (avoid double-ingesting the
  // same posting under two different `company` values).
  const excluded = allRows.filter((r) => isExcludedUnit(r.department, r.unit));
  const inScope = allRows.filter((r) => !isExcludedUnit(r.department, r.unit));
  const { safeRows: rows, verifiedPriorRefs } = allowPartialDetails
    ? planZuerichDetailRows(inScope, existingJobs)
    : { safeRows: inScope, verifiedPriorRefs: null };
  if (excluded.length > 0) {
    console.log(`  🧹 Excluded ${excluded.length} job(s) already covered by a sibling dedicated crawler (e.g. Stadtspital Zürich).`);
  }

  const sourceLang = 'de';
  const jobs = [];
  const publicationByRef = new Map();
  const wantedRefs = new Set(rows.map((row) => String(row.ref || '')).filter(Boolean));
  const listedOfficialRefs = new Set();
  const officialTexts = allowPartialDetails && rows.length === 0 ? new Map() : await fetchOfficialAdTexts(
    wantedRefs,
    Math.min(delayMs, 300),
    {
      publicationByRef,
      detailRows: rows,
      preferCurrentIndex: true,
      listedOfficialRefs,
      fetchCurrentDetailPage,
      fetchCurrentOfficialIndexPage,
      verifiedPriorRefs,
      detailAttemptSequence,
    },
  );
  if (requireListedOfficialDetails) {
    const unresolved = [...listedOfficialRefs].filter((ref) => !meetsSourceBodyFloor(officialTexts.get(ref)));
    if (unresolved.length > 0 && !allowPartialDetails) {
      throw new Error(`Stadt Zürich detail snapshot incomplete: ${unresolved.length}/${listedOfficialRefs.size} listed official references unresolved`);
    }
  }
  let withoutText = 0;

  for (const row of rows) {
    const title = row.title;
    const publicUrl = `https://${ATS_HOST}${row.path}`;
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
    // Include the stable reference number in the slug seed — city-admin
    // postings frequently repeat the exact same title across departments
    // (e.g. "Sozialarbeiter*in Erwachsenenprofil" x5 distinct postings), and
    // without a disambiguator the assemble step's slug-collision guard would
    // silently drop all but one of them.
    const jobSlug = slugify(`${title} stadt-zuerich zurigo ${row.ref || row.jobId}`);
    // The official ad text of this Referenz-Nr. is the vacancy text. The
    // tile summary that used to stand in for it made distinct postings with
    // the same title and unit identical (19/430 duplicate descriptions) and
    // carried no tasks/profile/offer (audit run 36528331656); a tile the
    // portal does not publish is not published here either (issue 5253).
    const officialText = row.ref ? officialTexts.get(String(row.ref)) : '';
    if (!officialText || !meetsSourceBodyFloor(officialText)) {
      withoutText += 1;
      continue;
    }
    const descriptionText = officialText;
    const employmentType = detectEmploymentType(title);
    const expLevel = detectExperienceLevel(title);

    const job = {
      // -- Required fields --
      id: `stadt-zuerich-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: STADT_ZUERICH_COMPANY_NAME,
      companyKey: STADT_ZUERICH_KEY,
      companyDomain: STADT_ZUERICH_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location: HQ.city,
      canton: HQ.canton,
      url: publicUrl,
      source: 'Stadt Zürich Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // -- Recommended / structured-data safe defaults (Non-Negotiable #3) --
      streetAddress: HQ.streetAddress,
      addressLocality: HQ.city,
      postalCode: HQ.postalCode,
      addressRegion: HQ.addressRegion,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title, row.department, row.unit),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: expLevel,
      sector: SECTOR,
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates({}, publicationByRef.get(String(row.ref)) || {}),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    if (row.department) job.department = row.department;
    if (row.unit) job.unit = row.unit;
    if (row.ref) job.referenceNumber = row.ref;

    jobs.push(job);
    console.log(`  ✅ ${title.substring(0, 55)} — ${row.department || 'N/A'} / ${row.unit || 'N/A'}`);
  }

  if (withoutText > 0) {
    console.log(`  ⏭️ ${withoutText} tile(s) whose Referenz-Nr. has no official ad page — not published.`);
  }
  // The same ad re-posted under a second Referenz-Nr. (same title, service
  // and official text: Gastro-Allrounder*in 51367/51788, Heizwerkführer*in
  // 50406/51591 on 2026-09-29) is one vacancy: one page.
  const { jobs: unique, dropped } = dropIdenticalPostings(jobs);
  if (dropped.length > 0) {
    console.log(`  🧹 Dropped ${dropped.length} double publication(s) (same title, service and official text under another Referenz-Nr.).`);
  }
  console.log(`\n📋 Total Stadt Zürich jobs discovered: ${unique.length} (all with the official ad text)`);
  if (allowPartialDetails && (!listingComplete || rows.length !== inScope.length || withoutText > 0)) {
    const fetchOutcome = 'source_extraction_failed';
    const receipt = createCrawlerFetchReceipt({ companyKey: STADT_ZUERICH_KEY, seedUrls: [SEARCH_BASE] });
    receipt.listingCompletion = listingComplete ? 'complete' : 'incomplete';
    return Object.assign(unique, {
      fetchOutcome,
      discoveredCount: allRows.length,
      incompleteDetailSnapshot: true,
      listedVacancyUrls: rows.map(currentPortalDetailUrl),
      fetchReceipt: finalizeCrawlerFetchReceipt(receipt, {
        fetchOutcome,
        fetchDetail: `Verified ${jobs.length}/${inScope.length} detail bodies, ${withoutText} without fresh text, ${inScope.length - rows.length} identity conflicts`,
      }, null, 'detail'),
    });
  }
  return unique;
}

/** Resume the bounded walk using the previous summary from this crawler. */
export async function fetchStadtZuerichJobsForRun({ previousReceipt, ...options } = {}) {
  const previous = previousReceipt?.specKey === STADT_ZUERICH_KEY
    ? previousReceipt.detailAttemptSequence : undefined;
  const detailAttemptSequence = Number.isSafeInteger(previous) && previous >= 0
    && previous < Number.MAX_SAFE_INTEGER ? previous + 1 : 0;
  const recordAttempt = (receipt) => ({
    ...(receipt ?? createCrawlerFetchReceipt({ companyKey: STADT_ZUERICH_KEY, seedUrls: [SEARCH_BASE] })),
    detailAttemptSequence,
  });
  try {
    const jobs = await fetchAllStadtZuerichJobs({
      ...options, requireListedOfficialDetails: true, allowPartialDetails: true, detailAttemptSequence,
    });
    return Object.assign(jobs, { fetchReceipt: recordAttempt(jobs.fetchReceipt) });
  } catch (error) {
    throw Object.assign(error, { specFetchReceipt: recordAttempt(error.specFetchReceipt) });
  }
}

export { slugify, stripHtml };
