#!/usr/bin/env node
/**
 * UBS job parser — Taleo ATS API (jobs.ubs.com).
 *
 * UBS uses Oracle Taleo for recruitment. The public-facing career portal
 * at jobs.ubs.com exposes an Angular app backed by REST-like AJAX endpoints.
 *
 * Flow:
 *   1. GET the search page to obtain session cookies + CSRF token (RFT)
 *   2. POST /TgNewUI/Search/Ajax/ProcessSortAndShowMoreJobs with `pageNumber`
 *      (1-indexed) for each page of the full tenant result set. The sibling
 *      /TgNewUI/Search/Ajax/MatchedJobs endpoint (used by the site's own UI
 *      only for the very first render) accepts `StartRow`/`EndRow` but the
 *      live tenant silently ignores them and always returns page 1 — using
 *      it for pagination collapsed every "page" onto the same ~8 Swiss jobs
 *      (issue #3259). ProcessSortAndShowMoreJobs is what the site's own
 *      "show more" / page-number UI calls, confirmed against the shipped
 *      Angular bundle (TGNewUI search.min.js, `sortJobs()`).
 *   3. Parse the Jobs.Job[] array from the response
 *
 * Each job in the search results includes: reqid, jobtitle, jobdescription,
 * formtext23 (region), formtext2 (city), department, formtext21 (category),
 * lastupdated, jobreqlanguage, formtext22 (job type).
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllUbsJobs()  — Fetch and parse all jobs
 *   - isUbsJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()  — Validate URLs belong to this company
 *   - slugify() / stripHtml() — Re-exported from crawler-template.mjs
 */
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml, normalizeSpace, normalizeDescriptionSpace } from './crawler-template.mjs';
import { inferAnyCanton, rescueSwissCityFromText } from './target-swiss-locations.mjs';
import { markLocationDerivedFromVacancyText } from './crawler-location-config.mjs';
import { assertJsonListShapeMultiKey } from './assert-json-list-shape.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const UBS_KEY = 'ubs';
export const UBS_COMPANY_NAME = 'UBS';
export const UBS_COMPANY_DOMAIN = 'ubs.com';

/** Taleo search page template — used to bootstrap session + CSRF token per siteId. */
function buildSearchPageUrl(siteId) {
  return `https://jobs.ubs.com/TGnewUI/Search/home/HomeWithPreLoad?partnerid=${PARTNER_ID}&siteid=${siteId}&PageType=searchResults`;
}

function requireTaleoJobList(data, endpoint) {
  if (!Array.isArray(data?.Jobs?.Job)) {
    throw new Error(`Taleo ${endpoint} response omitted the Jobs.Job list`);
  }
}

function parseTaleoTotalCount(rawCount, endpoint) {
  if (rawCount == null || (typeof rawCount === 'string' && !rawCount.trim())) {
    throw new Error(`Taleo ${endpoint} response omitted a valid JobsCount`);
  }
  const totalCount = Number(rawCount);
  if (!Number.isSafeInteger(totalCount) || totalCount < 0) {
    throw new Error(`Taleo ${endpoint} response omitted a valid JobsCount`);
  }
  return totalCount;
}

/** Taleo MatchedJobs endpoint — first-page search only (see ShowMore note below). */
const MATCHED_JOBS_URL = 'https://jobs.ubs.com/TgNewUI/Search/Ajax/MatchedJobs';

/**
 * Taleo pagination endpoint — the site's own "page N" / "show more" UI posts
 * here with a 1-indexed `pageNumber`, NOT to MatchedJobs with StartRow/EndRow
 * (which the live tenant ignores, always returning page 1; issue #3259).
 */
const SHOW_MORE_JOBS_URL = 'https://jobs.ubs.com/TgNewUI/Search/Ajax/ProcessSortAndShowMoreJobs';

/**
 * Taleo job-details endpoint — what the site's own job page posts to
 * (`t.post("/TgNewUI/Search/Ajax/JobDetails", {partnerId, siteId, jobid,
 * configMode, jobSiteId, turnOffHttps})` in TGNewUI search.min.js). The
 * search endpoints only carry the FIRST text section (`jobdescription`, the
 * "Your role" block); team, expertise, program, "About us", "Join us" and
 * the policy statement live in the other `jobDetailTextArea` questions.
 */
const JOB_DETAILS_URL = 'https://jobs.ubs.com/TgNewUI/Search/Ajax/JobDetails';

/** Deterministic sort so page boundaries stay stable across requests. */
const SORT_TYPE = 'LastUpdated';

/** Taleo partner identifier — shared across all UBS Taleo site tenants. */
const PARTNER_ID = '25008';

/**
 * Taleo site identifiers for the UBS Switzerland tenants (issue #3055 item 1):
 *   - 5012: main UBS Switzerland career site
 *   - 5054: apprendistati (apprenticeships)
 *   - 5131: graduati (graduate programs)
 * Each is fetched independently (own session/pagination) and merged.
 */
const SITE_IDS = ['5012', '5054', '5131'];

/**
 * Cathedral CH-wide expansion (2026-05-10):
 * The parser no longer applies a Taleo `formtext2` city facet — instead we
 * fetch ALL Swiss UBS jobs (the Taleo result set is naturally Swiss because
 * jobs.ubs.com siteid 5012 IS UBS Switzerland) and let the downstream
 * `canton-quorum-gate` (BFS-strict + 2-of-3) tag each job's canton. This
 * unlocks per-canton URLs for ZH, GE, BS, BE, … without hard-coding a city
 * list.
 */

/** Taleo language code → ISO 639-1 (52 is the Italian code the tenant's
 * locale table declares; 6 kept for older payloads). */
const TALEO_LANG_MAP = { 1: 'en', 23: 'de', 34: 'fr', 6: 'it', 52: 'it' };

/**
 * Each Taleo board is a group of locale sites: its search lists every Swiss
 * posting, but a posting lives on the site of its own language. Opened
 * through another site the job page renders another language version of the
 * requisition — the French "Spécialiste Crédits" (jobid 350552) came back as
 * the German "Spezialist/in Hypotheken und Grundbuchwesen" through 5012,
 * overlap 0.01 in audit run 36528331656 — and the job-details endpoint
 * returns nothing unless `jobSiteId` names the posting's locale site.
 *
 * Main tenant 5012 (`TGLocales`): 5012 English, 5050 Deutsch, 5049
 * Français, 5048 Italiano. Apprenticeship board 5054: 5054 Deutsch, 5055
 * Français, 5056 Italiano — verified on 2026-09-29 with jobids 348480,
 * 348474 and 348468, which return their body only on these sites. The
 * graduate board 5131 lists English postings only, served by 5131.
 */
const LOCALE_SITE_IDS = {
  5012: { en: '5012', de: '5050', fr: '5049', it: '5048' },
  5054: { de: '5054', fr: '5055', it: '5056' },
};

function detailSiteIdFor(siteId, taleoLang) {
  return LOCALE_SITE_IDS[siteId]?.[taleoLang] || siteId;
}

/** Postal codes for Valais cities */
const VS_POSTAL_CODES = {
 brig: '3900',
 crans: '3963',
 gstaad: '3780',
  martigny: '1920',
  naters: '3904',
  sion: '1950',
  sierre: '3960',
  susten: '3952',
  'susten-leuk': '3952',
  visp: '3930',
  zermatt: '3920',
  monthey: '1870',
  verbier: '1936',
 'saas-fee': '3906',
 leuk: '3952',
};

const SWISS_REGION_PREFIX_RE = /^(schweiz|suisse|svizzera|switzerland)\b/i;
const SWISS_MACRO_REGION_LOCATION = [
 { re: /\bostschweiz\b/i, location: 'Ostschweiz', canton: 'SG' },
 { re: /\bplateau\b/i, location: 'Plateau suisse', canton: 'BE' },
 { re: /\bsuisse\s+romande\b/i, location: 'Suisse romande', canton: 'VD' },
];

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}


/**
 * Extract a named field from the Taleo Questions array.
 * Each job in the Taleo response has a Questions[] array where
 * each entry has { QuestionName, Value }.
 */
function getField(questions = [], name = '') {
  const q = questions.find((q) => q.QuestionName === name);
  return q?.Value || '';
}

/**
 * Build public job detail URL on the Taleo portal.
 */
function buildJobUrl(reqId, siteId = SITE_IDS[0]) {
  return `https://jobs.ubs.com/TGnewUI/Search/Home/HomeWithPreLoad?partnerid=${PARTNER_ID}&siteid=${siteId}&jobid=${encodeURIComponent(reqId)}&PageType=jobdetails`;
}

/**
 * Infer postal code from the small set of Valais city labels used by the
 * source. Unknown city labels intentionally remain without an invented code.
 */
function inferPostalCode(city = '') {
  return VS_POSTAL_CODES[normalize(city)] || '';
}

/**
 * Extract the first/primary city from a potentially multi-city string.
 * e.g. "Brig, Naters, Susten, Susten-Leuk, Visp, Zermatt" → "Brig".
 * Returns '' when the source field is empty (canton-quorum-gate handles
 * blank locations downstream).
 */
function primaryCity(cityStr = '') {
 return normalizeSpace(cityStr.split(',')[0]);
}

function isSwissRegion(region = '') {
 return SWISS_REGION_PREFIX_RE.test(normalizeSpace(region));
}

function fallbackLocationFromRegion(region = '') {
 const clean = normalizeSpace(region);
 for (const entry of SWISS_MACRO_REGION_LOCATION) {
  if (entry.re.test(clean)) return entry.location;
 }
 const parts = clean.split(/\s+-\s+/).map((part) => normalizeSpace(part)).filter(Boolean);
 return parts.length > 1 ? parts.slice(1).join(' - ') : '';
}

function fallbackCantonFromRegion(region = '') {
 const clean = normalizeSpace(region);
 return SWISS_MACRO_REGION_LOCATION.find((entry) => entry.re.test(clean))?.canton || '';
}

/**
 * Infer canton from the city + region string.
 * Taleo formtext23 uses patterns like "Schweiz - Zürich", "Suisse - Genève",
 * "Schweiz - Valais". The shared municipality/alias dataset covers all 26
 * cantons; only the source's broad macro-region labels need the small
 * source-specific fallback map above. Returns '' when undetermined.
 */
function inferCanton(city = '', region = '') {
  return inferAnyCanton(city) || inferAnyCanton(region) || '';
}

function resolveSwissLocation(cityStr = '', region = '') {
 const city = primaryCity(cityStr);
 // A populated region that does NOT look Swiss must never be overridden by a
 // city-name alias match (inferAnyCanton/inferCanton can match a foreign city
 // whose name happens to alias a Swiss canton). A blank region is left
 // unaffected — the Cathedral CH-wide expansion above relies on resolving
 // canton from a bare city when no region string is present at all.
 // See issue #3055 item 2 (sibling of the Galenica fix, item 3).
 const regionLooksForeign = Boolean(region) && !isSwissRegion(region);
 const canton = inferCanton(city, region) || fallbackCantonFromRegion(region);
 if (city && canton) return regionLooksForeign ? null : { city, canton };
 if (city && inferAnyCanton(city)) return regionLooksForeign ? null : { city, canton: inferAnyCanton(city) };
 if (!isSwissRegion(region) && !canton) return null;
 if (!canton) return null;
 return {
  city: city || fallbackLocationFromRegion(region) || 'Svizzera',
  canton,
 };
}

function extractRequestVerificationToken(html = '') {
  const source = String(html || '');
  const inputMatch = source.match(/<input\b[^>]*name=(["'])__RequestVerificationToken\1[^>]*>/i);
  const input = inputMatch?.[0] || '';
  const valueMatch = input.match(/\bvalue=(["'])([^"']+)\1/i);
  if (valueMatch?.[2]) return valueMatch[2];

  const looseMatch = source.match(/__RequestVerificationToken[\s\S]{0,300}?\bvalue=(["'])([^"']+)\1/i);
  return looseMatch?.[2] || '';
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to UBS.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isUbsJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === UBS_KEY ||
    key.startsWith('ubs') ||
    company.includes('ubs') ||
    url.includes('ubs.com')
  );
}

/**
 * Validate that a URL belongs to UBS's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'ubs.com' || host.endsWith('.ubs.com');
  } catch {
    return false;
  }
}

/* ── Category Detection ────────────────────────────────────── */

function detectCategory(categoryStr = '', title = '') {
  const t = normalize(`${categoryStr} ${title}`);
  if (/\b(kundenberatung|client\s*advis|relationship\s*manag|conseil.*client)/.test(t)) return 'Commerciale';
  if (/\b(geschäftsstelle|branch|filial)/.test(t)) return 'Commerciale';
  if (/\b(ingegner|engineer|entwickl)/.test(t)) return 'Ingegneria';
  if (/\b(techni|tecnic|mecanic|elektr|install)/.test(t)) return 'Tecnica';
  if (/\b(admin|segret|contab|buchhalt|account|verwaltung|administrat)/.test(t)) return 'Amministrazione';
  if (/\b(vendita|sales|verkauf|commerce)/.test(t)) return 'Commerciale';
  if (/\b(logist|magazz|lager|warehouse)/.test(t)) return 'Logistica';
  if (/\b(it|software|develop|programm|data|digital)/.test(t)) return 'IT';
  if (/\b(hr|human|risorse|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
  if (/\b(finanz|finance|financ|wealth|asset|invest|trading|portfolio)/.test(t)) return 'Finanza';
  if (/\b(legal|giurid|recht|compliance)/.test(t)) return 'Legale';
  if (/\b(audit|risk|control)/.test(t)) return 'Finanza';
  return 'Finanza'; // Default for a bank
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti|talent\s*program)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab|leiter)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(jobTypeStr = '', title = '') {
  const t = normalize(`${jobTypeStr} ${title}`);
  if (/\b(part.?time|teilzeit|tempo parziale|temps partiel)/.test(t)) return 'PART_TIME';
  if (/\b(full.?time|vollzeit|tempo pieno|temps plein)/.test(t)) return 'FULL_TIME';
  if (/\b(tempor|contract|befristet|cdd)/.test(t)) return 'CONTRACTOR';
  return 'OTHER';
}

/* ── Taleo Session Bootstrap ──────────────────────────────── */

/**
 * Fetch the Taleo search page to obtain session cookies and the
 * CSRF token (__RequestVerificationToken / RFT).
 *
 * Returns { cookies, rft } or throws on failure.
 */
async function bootstrapSession(siteId) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(buildSearchPageUrl(siteId), {
      method: 'GET',
      headers: {
        'User-Agent': process.env.JOBS_CRAWLER_USER_AGENT ||
          'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)',
        Accept: 'text/html',
      },
      redirect: 'follow',
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Failed to load Taleo search page: HTTP ${res.status}`);
    }

    // Extract cookies from response headers
    const setCookieHeaders = res.headers.getSetCookie?.() || [];
    const cookieStr = setCookieHeaders
      .map((h) => h.split(';')[0])
      .join('; ');

    // Extract RFT from HTML
    const html = await res.text();
    const rft = extractRequestVerificationToken(html);
    if (!rft) {
      throw new Error('Could not extract CSRF token (RFT) from Taleo page');
    }

    return { cookies: cookieStr, rft };
  } finally {
    clearTimeout(timer);
  }
}

/* ── API Client ────────────────────────────────────────────── */

/**
 * Call the Taleo MatchedJobs endpoint — the FIRST page of results only.
 *
 * Cathedral CH-wide expansion (2026-05-10): no city facet is applied —
 * the unfiltered result on jobs.ubs.com siteid=5012 is the full Swiss
 * UBS tenant across 26 cantons.
 *
 * NOTE (issue #3259): this endpoint accepts `StartRow`/`EndRow` but the
 * live tenant ignores them and always returns the same first page — it
 * must NOT be used to paginate past page 1. Use searchMoreJobs() (real
 * pagination via ProcessSortAndShowMoreJobs) for subsequent pages.
 *
 * @param {string} cookies - Session cookies from bootstrapSession
 * @param {string} rft - CSRF token from bootstrapSession
 * @returns {Promise<{jobs: object[], totalCount: number}>}
 */
async function searchJobs(cookies, rft, siteId) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const requestBody = {
    PartnerId: PARTNER_ID,
    SiteId: siteId,
    Keyword: '',
    Location: '',
    KeywordCustomSolrFields: '',
    LocationCustomSolrFields: '',
    // No facet filter — fetch the full Swiss tenant result set.
    FacetFilterFields: { Facet: [] },
    TurnOffHttps: false,
    Latitude: 0,
    Longitude: 0,
    PowerSearchOptions: { PowerSearchOption: [] },
    encryptedsessionvalue: '',
    StartRow: 0,
    EndRow: 50,
  };

  try {
    const res = await fetch(MATCHED_JOBS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Accept: 'application/json',
        Cookie: cookies,
        RFT: rft,
        'User-Agent': process.env.JOBS_CRAWLER_USER_AGENT ||
          'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)',
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Taleo MatchedJobs API returned HTTP ${res.status}`);
    }

    const data = await res.json();
    // Taleo MatchedJobs envelope nests the list at `Jobs.Job`; a drift (renamed
    // wrapper, error body, single non-array object) now warns instead of silently
    // yielding []. The `|| []` also returned a truthy non-array as-is — the helper
    // skips that and warns.
    requireTaleoJobList(data, 'MatchedJobs');
    const jobList = assertJsonListShapeMultiKey(data, { keys: ['Jobs.Job'], source: 'ubs' });
    const totalCount = parseTaleoTotalCount(data?.JobsCount, 'MatchedJobs');

    return { jobs: jobList, totalCount };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Call the Taleo ProcessSortAndShowMoreJobs endpoint — real pagination,
 * 1-indexed `pageNumber`. This is what the site's own "show more" / page
 * links call (confirmed against the shipped TGNewUI Angular bundle); unlike
 * MatchedJobs it actually advances through the full result set (#3259).
 *
 * @param {string} cookies - Session cookies from bootstrapSession
 * @param {string} rft - CSRF token from bootstrapSession
 * @param {number} pageNumber - 1-indexed page to fetch (page 1 == first 50)
 * @returns {Promise<{jobs: object[], totalCount: number}>}
 */
async function searchMoreJobs(cookies, rft, pageNumber, siteId) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const requestBody = {
    partnerId: PARTNER_ID,
    siteId,
    keyword: '',
    location: '',
    keywordCustomSolrFields: '',
    locationCustomSolrFields: '',
    facetfilterfields: { Facet: [] },
    linkId: '',
    Latitude: 0,
    Longitude: 0,
    powersearchoptions: { PowerSearchOption: [] },
    SortType: SORT_TYPE,
    pageNumber,
    encryptedSessionValue: '',
  };

  try {
    const res = await fetch(SHOW_MORE_JOBS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Accept: 'application/json',
        Cookie: cookies,
        RFT: rft,
        'User-Agent': process.env.JOBS_CRAWLER_USER_AGENT ||
          'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)',
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Taleo ProcessSortAndShowMoreJobs API returned HTTP ${res.status}`);
    }

    const data = await res.json();
    requireTaleoJobList(data, 'ProcessSortAndShowMoreJobs');
    const jobList = assertJsonListShapeMultiKey(data, { keys: ['Jobs.Job'], source: 'ubs' });
    const totalCount = data?.JobsCount == null || (typeof data.JobsCount === 'string' && !data.JobsCount.trim())
      ? null
      : parseTaleoTotalCount(data.JobsCount, 'ProcessSortAndShowMoreJobs');

    return { jobs: jobList, totalCount };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Compose the full vacancy text from Taleo `JobDetailQuestions`: every
 * `jobDetailTextArea` question with a value, in the order the job page shows
 * them, each under its own heading ("Your role", "Your team", "Your
 * expertise", …). Returns '' when the payload has no such section.
 *
 * @param {Array<{QuestionName?: string, AnswerValue?: string, ClassName?: string|null}>} questions
 * @returns {string}
 */
export function composeTaleoJobDetailDescription(questions = []) {
  if (!Array.isArray(questions)) return '';
  const sections = [];
  for (const q of questions) {
    if (!/\bjobDetailTextArea\b/.test(String(q?.ClassName || ''))) continue;
    const body = normalizeDescriptionSpace(stripHtml(String(q?.AnswerValue || '')));
    if (!body) continue;
    const heading = normalizeSpace(stripHtml(String(q?.QuestionName || '')));
    sections.push(heading ? `${heading}\n${body}` : body);
  }
  return sections.join('\n\n');
}

/**
 * POST the Taleo job-details endpoint within an established site session.
 * `jobSiteId` is the posting's locale site (see `detailSiteIdFor`). A failed
 * request or malformed response aborts the snapshot; a valid empty body is
 * handled by the source-body quality filter.
 */
async function fetchTaleoJobDetailDescription(session, siteId, reqId, jobSiteId = siteId) {
  if (!session || !reqId) throw new Error(`UBS Taleo detail request is missing session or reqid (${reqId || 'unknown'})`);
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(JOB_DETAILS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Accept: 'application/json',
        Cookie: session.cookies,
        RFT: session.rft,
        'User-Agent': process.env.JOBS_CRAWLER_USER_AGENT ||
          'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)',
      },
      body: JSON.stringify({
        partnerId: PARTNER_ID,
        siteId,
        jobid: String(reqId),
        configMode: '',
        jobSiteId,
        turnOffHttps: false,
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Taleo JobDetails API returned HTTP ${res.status} for reqid ${reqId}`);
    const data = await res.json();
    const questions = data?.ServiceResponse?.Jobdetails?.JobDetailQuestions;
    if (!Array.isArray(questions)) throw new Error(`Taleo JobDetails API omitted JobDetailQuestions for reqid ${reqId}`);
    return composeTaleoJobDetailDescription(questions);
  } catch (err) {
    throw new Error(`UBS Taleo detail request failed for reqid ${reqId}`, { cause: err });
  } finally {
    clearTimeout(timer);
  }
}

/* ── Job Builder ──────────────────────────────────────────── */

/**
 * Build a ParsedJob from a Taleo search result entry.
 */
function buildJobFromTaleo(taleoJob, siteId = SITE_IDS[0]) {
  const questions = taleoJob?.Questions || [];

  const reqId = getField(questions, 'reqid');
  const title = normalizeSpace(stripHtml(getField(questions, 'jobtitle')));
  const descriptionHtml = getField(questions, 'jobdescription');
  const region = normalizeSpace(getField(questions, 'formtext23'));
  const cityStr = normalizeSpace(getField(questions, 'formtext2') || '');
  const department = normalizeSpace(getField(questions, 'department'));
  const categoryStr = normalizeSpace(getField(questions, 'formtext21'));
  const jobType = normalizeSpace(getField(questions, 'formtext22'));
  const langCode = getField(questions, 'jobreqlanguage');

  if (!title || title.length < 3) throw new Error(`UBS Taleo requisition ${reqId || '(missing ID)'} has no usable jobtitle`);
  if (!reqId) throw new Error('UBS Taleo search row is missing reqid');

  const descriptionText = normalizeDescriptionSpace(stripHtml(descriptionHtml));
  // This Taleo tenant (siteid 5012) IS UBS Switzerland — a job whose city/
  // region text didn't resolve isn't necessarily foreign. Give it the same
  // second-chance anchor as assemble-jobs-dataset.mjs's canton rescue: a
  // real Swiss city named in the description. If no source-backed city is
  // available, the posting remains unresolved rather than receiving a fixed
  // HQ location.
  // Never rescue a region that explicitly doesn't look Swiss (e.g. "United
  // States - New York") — that's the legit regionLooksForeign guard inside
  // resolveSwissLocation(), not a lack-of-signal case.
  const regionExplicitlyForeign = Boolean(region) && !isSwissRegion(region);
 const resolvedLocation = resolveSwissLocation(cityStr, region) || (regionExplicitlyForeign ? null : (() => {
    const cityFromText = rescueSwissCityFromText(descriptionText);
    return cityFromText
      ? { city: cityFromText, canton: inferAnyCanton(cityFromText), fromVacancyText: true }
      : null;
  })());
  if (!resolvedLocation) return null;
  const { city, canton, fromVacancyText } = resolvedLocation;

  // Detect source language: use Taleo's language code, fallback to content detection
  const taleoLang = TALEO_LANG_MAP[Number(langCode)];
  const detailSiteId = detailSiteIdFor(siteId, taleoLang);
  const publicUrl = buildJobUrl(reqId, detailSiteId);
  const sourceLang = taleoLang || detectLang(descriptionText || title, 'de');

  const jobSlug = slugify(`${title} ubs ${city}`);
  const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

  const job = {
    // ── Required fields ──
    id: `ubs-${urlHash}`,
    slug: jobSlug,
    slugByLocale: { [sourceLang]: jobSlug },
    company: UBS_COMPANY_NAME,
    companyKey: UBS_KEY,
    companyDomain: UBS_COMPANY_DOMAIN,
    title,
    titleByLocale: { [sourceLang]: title },
    // Only the posting's own text (issue 5253): the search-row teaser, or
    // nothing — never a "{title} — UBS" stand-in. fetchAllUbsJobs replaces it
    // with the job-details text and does not publish a posting without one.
    description: descriptionText,
    descriptionByLocale: { [sourceLang]: descriptionText },
    location: city,
    canton,
    url: publicUrl,
    source: 'UBS Dedicated Parser (Taleo API)',
    sourceLang,
    crawledAt: new Date().toISOString(),

    // ── Recommended fields ──
    addressLocality: city,
    addressCountry: 'CH',
    country: 'CH',
    postalCode: inferPostalCode(city),
    category: detectCategory(categoryStr, title),
    contract: 'full-time',
    employmentType: detectEmploymentType(jobType, title),
    experienceLevel: detectExperienceLevel(title),
    sector: 'Finanza / Banca',
    currency: 'CHF',
    featured: false,
    // Taleo exposes lastupdated, which is not evidence of first publication.
    ...sourcePostingDateFields(''),
    applyUrl: publicUrl,
    requirements: [],
    requirementsByLocale: { [sourceLang]: [] },

    // ── Internal metadata ──
    _ubsMeta: {
      reqId,
      detailSiteId,
      department,
      region,
      cities: cityStr,
      categoryRaw: categoryStr,
      jobType,
    },
  };
  return fromVacancyText ? markLocationDerivedFromVacancyText(job) : job;
}

/* ── Main fetch function ──────────────────────────────────── */

/**
 * Fetch all UBS jobs across Switzerland (26 cantons, no city facet).
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * Cathedral CH-wide expansion (2026-05-10): the city facet was removed —
 * we paginate the full tenant result set in 25-row windows. The
 * canton-quorum-gate (BFS-strict + 2-of-3) downstream classifies each
 * job's canton for per-canton URL routing.
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllUbsJobs() {
  console.log(`🔍 Fetching UBS jobs from Taleo API (CH-wide, all 26 cantons)`);
  console.log(`   Site IDs: ${SITE_IDS.join(', ')}\n`);

  // Issue #3055 item 1: the main UBS CH tenant (5012) does not include the
  // apprenticeship (5054) or graduate (5131) job pools — each Taleo siteid is
  // its own independent tenant with its own session/pagination, so we fetch
  // and merge them in a loop rather than a single request.
  const allEntries = []; // { taleoJob, siteId }
  const seenReqIds = new Set();
  const sessions = new Map(); // siteId → { cookies, rft }
  const siteTotals = [];

  for (const siteId of SITE_IDS) {
    console.log(`  🌐 Site ${siteId}: ${buildSearchPageUrl(siteId)}`);

    // Step 1: Bootstrap session (cookies + CSRF token) for this site.
    console.log('  🔐 Bootstrapping Taleo session...');
    let cookies;
    let rft;
    try {
      // eslint-disable-next-line no-await-in-loop
      ({ cookies, rft } = await bootstrapSession(siteId));
    } catch (err) {
      console.warn(`  ⚠️ Site ${siteId} session bootstrap failed: ${err?.message || err}`);
      throw new Error(`UBS Taleo site ${siteId} could not establish a complete search session`, { cause: err });
    }
    sessions.set(siteId, { cookies, rft });
    console.log('  ✅ Session established\n');

    // Step 2: Paginated walk of this site's tenant.
    //
    // MAX_PAGES is a hard cap, not the expected page count — the loop stops
    // as soon as a page comes back short/empty or we've collected >= the
    // API-reported total. 60 pages * 50/page = 3,000 jobs of headroom above
    // the observed ~550-600 global tenant size (main site 5012).
    console.log(`  📄 Searching for jobs on site ${siteId} (paginated)...`);
    const MAX_PAGES = 60;
    const siteEntries = [];
    let total = null;
    let completed = false;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const pageNumber = page + 1; // Taleo pagination is 1-indexed.
      let res;
      try {
        // eslint-disable-next-line no-await-in-loop
        res = page === 0
          ? await searchJobs(cookies, rft, siteId)
          : await searchMoreJobs(cookies, rft, pageNumber, siteId);
      } catch (err) {
        console.warn(`  ⚠️ Site ${siteId} page ${pageNumber} failed: ${err?.message || err}`);
        throw new Error(`UBS Taleo site ${siteId} pagination failed on page ${pageNumber}`, { cause: err });
      }
      const { jobs: pageJobs, totalCount } = res;
      if (page === 0) total = totalCount;
      else if (totalCount !== null && totalCount !== total) {
        throw new Error(`UBS Taleo site ${siteId} total changed from ${total} to ${totalCount}`);
      }
      if (!Array.isArray(pageJobs)) throw new Error(`UBS Taleo site ${siteId} page ${pageNumber} returned no job list`);
      if (pageJobs.length > 50 || siteEntries.length + pageJobs.length > total) {
        throw new Error(`UBS Taleo site ${siteId} page ${pageNumber} exceeded its declared coverage`);
      }
      if (!pageJobs.length) {
        if (siteEntries.length !== total) {
          throw new Error(`UBS Taleo site ${siteId} stopped at ${siteEntries.length}/${total} jobs`);
        }
        completed = true;
        break;
      }
      // Defensive dedup by reqid — guards the merge/diff pipeline against any
      // future recurrence of the page-repeat bug (#3259) silently collapsing
      // distinct jobs downstream instead of surfacing as a shrink-guard trip.
      let newCount = 0;
      for (const taleoJob of pageJobs) {
        const reqId = String(getField(taleoJob?.Questions, 'reqid') || '').trim();
        if (!reqId) throw new Error(`UBS Taleo site ${siteId} page ${pageNumber} contains a job without reqid`);
        const dedupKey = `${siteId}:${reqId}`;
        if (seenReqIds.has(dedupKey)) throw new Error(`UBS Taleo site ${siteId} returned duplicate reqid ${reqId}`);
        seenReqIds.add(dedupKey);
        siteEntries.push({ taleoJob, siteId });
        newCount += 1;
      }
      console.log(`    page ${pageNumber}: +${newCount} (running total ${siteEntries.length}/${total || '?'})`);
      if (siteEntries.length === total) {
        completed = true;
        break;
      }
      if (pageJobs.length < 50) {
        throw new Error(`UBS Taleo site ${siteId} returned a short page at ${siteEntries.length}/${total} jobs`);
      }
      // Polite delay between pages.
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!completed || total === null || siteEntries.length !== total) {
      throw new Error(`UBS Taleo site ${siteId} snapshot incomplete: fetched ${siteEntries.length}/${total ?? 'unknown'} jobs`);
    }
    siteTotals.push(total);
    console.log(`  📋 Site ${siteId} returned ${siteEntries.length} jobs (reported total: ${total})\n`);
    allEntries.push(...siteEntries);
    // Polite delay between site tenants.
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 250));
  }

  if (!allEntries.length) {
    if (siteTotals.length === SITE_IDS.length && siteTotals.every((total) => total === 0)) {
      return markAuthoritativeEmptySnapshot([], `UBS Taleo reported JobsCount=0 for all ${SITE_IDS.length} Swiss search sites`);
    }
    throw new Error('UBS Taleo returned no listings without a verified zero total for every site');
  }

  // Step 3: Build ParsedJob objects, then read each Swiss posting's full
  // text from the job-details endpoint. The search rows only carry "Your
  // role": UBS postings were published at 6-7 % of their source page
  // (audit run 36528331656) and templated programmes collapsed onto the same
  // teaser (duplicate descriptions).
  const jobs = [];
  let withoutBody = 0;
  for (const { taleoJob, siteId } of allEntries) {
    const job = buildJobFromTaleo(taleoJob, siteId);
    if (!job) continue;
    // eslint-disable-next-line no-await-in-loop
    const full = await fetchTaleoJobDetailDescription(
      sessions.get(siteId),
      siteId,
      job._ubsMeta.reqId,
      job._ubsMeta.detailSiteId,
    );
    // Only the whole posting is published (issue 5253): the search row
    // carries only the "Your role" teaser, 6-7 % of the source page, so a
    // posting whose job-details text cannot be read is not published — the
    // teaser alone would be an incomplete vacancy.
    if (!meetsSourceBodyFloor(full)) {
      console.log(`  ⏭️ no job-details text, not published (the search-row teaser alone is incomplete): ${job.title}`);
      withoutBody += 1;
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    job.description = full;
    job.descriptionByLocale = { [job.sourceLang]: full };
    jobs.push(job);
    // Polite delay between detail requests.
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 250));
  }
  if (withoutBody > 0) {
    console.log(`  ⏭️ ${withoutBody} posting(s) without job-details text — not published.`);
  }
  console.log(`\n📋 Total UBS Swiss jobs: ${jobs.length}`);
  return jobs;
}

export const __internals = {
 extractRequestVerificationToken,
 buildJobFromTaleo,
 composeTaleoJobDetailDescription,
 inferCanton,
 isSwissRegion,
 resolveSwissLocation,
 SITE_IDS,
};
