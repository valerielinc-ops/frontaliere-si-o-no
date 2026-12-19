#!/usr/bin/env node
/**
 * Kantonsspital Aarau (KSA) job parser — Umantis ATS (tenant 122706).
 *
 * Public career page: https://www.ksa.ch/de/kantonsspital-aarau/karriere-bildung
 *   → links to https://recruitingapp-122706.umantis.com/Vacancies/...
 *
 * Listing page (server-rendered, ~10 rows/page with pagination token):
 *   https://recruitingapp-122706.umantis.com/Jobs/All?lang=ger
 *
 * Same Umantis layout as Inselspital (tenant 2624) — element IDs are stable
 * across tenants (1152488 = title+link, 1184128 = department, etc.). We
 * piggy-back on the inselspital parser's regex helpers (rowRegex, element
 * extractors) since they are tenant-agnostic.
 *
 * Rich descriptions — Prospective careercenter join (July 2026):
 *   The Umantis detail page (/Vacancies/{ID}/Description/1) is DEAD for this
 *   tenant: it 302-redirects cross-host to https://www.ksa.ch/offene-stellen
 *   (itself a 404), and the surviving CheckLogin/Application pages carry no
 *   job body. KSA publishes the actual job content on its Prospective.ch
 *   careercenter (medium 1003009, iframed at jobs.ksa.ch):
 *
 *     https://ohws.prospective.ch/public/v1/medium/1003009/jobs?lang=de
 *
 *   Each Prospective listing carries `szas.sza_apply_link` = the Umantis
 *   vacancy ID (verified live: "5564" ↔ /Vacancies/5564/...), plus the full
 *   Aufgaben/Anforderungen/company-profile sections. We keep the Umantis
 *   listing as the source of truth (stable IDs/URLs) and join the Prospective
 *   feed on that key to enrich descriptions. Listings without a Prospective
 *   match (mostly one-day "Berufswahlpraktikum" taster events) keep their
 *   listing teaser only when it is a body (≥ 50 words); a title-only record
 *   is not published (thin content, Non-Negotiable #4).
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllKsaJobs()  — Fetch and parse all jobs across pages
 *   - isKsaJob()         — Match jobs belonging to KSA
 *   - isTrustedDomain()  — Validate URLs belong to KSA / Umantis tenant 122706
 *   - KSA_KEY / _COMPANY_NAME / _COMPANY_DOMAIN constants
 */
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import {
  slugify,
  stripHtml,
  normalizeSpace,
  normalizeDescriptionBullets,
  fetchJson,
} from './crawler-template.mjs';
import { meetsSourceBodyFloor, MIN_SOURCE_BODY_WORDS } from './source-body-floor.mjs';
import { fetchWithRetry, RETRYABLE_STATUS } from './transient-fetch.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const KSA_KEY = 'ksa';
export const KSA_COMPANY_NAME = 'Kantonsspital Aarau (KSA)';
export const KSA_COMPANY_DOMAIN = 'ksa.ch';

const UMANTIS_TENANT = '122706';
const BASE_URL = `https://recruitingapp-${UMANTIS_TENANT}.umantis.com`;
const LISTING_URL = `${BASE_URL}/Jobs/All?lang=ger`;
const PUBLIC_CAREER_URL = 'https://www.ksa.ch/de/kantonsspital-aarau/karriere-bildung/bewerben/offene-stellen';

// Below the shared 50-word floor (source-body-floor.mjs) a text is not a
// vacancy body (Non-Negotiable #4), whether it comes from the careercenter
// join or from the listing teaser.

/**
 * The publishable body of one Umantis vacancy: its careercenter text when it
 * is a body (≥ 50 words), else a listing teaser that is one, else '' (not
 * published). The careercenter text passes the same floor as the teaser: a
 * short or malformed join is thin content too.
 *
 * A vacancy missing from the careercenter has no public body anywhere: its
 * Umantis Description page redirects to a 404 and CheckLogin is an
 * application form. Its record used to be the title alone ("<title> —
 * Kantonsspital Aarau (KSA), Aarau", audit 2026-09-29: thin + a single
 * locale) or a one-line teaser — thin content on an indexable URL
 * (Non-Negotiable #4), the same floor the Coop-family enricher applies.
 *
 * @param {{ snippet?: string }} listing
 * @param {string} [richDesc]  careercenter description joined on the vacancy id
 * @returns {string}
 */
export function resolveKsaVacancyBody(listing = {}, richDesc = '') {
  if (meetsSourceBodyFloor(richDesc)) return richDesc;
  const snippet = normalizeSpace(listing?.snippet || '');
  return meetsSourceBodyFloor(snippet) ? snippet : '';
}

// Hard cap on pagination walk (10 rows/page → 600 vacancies plus a wrap probe).
const MAX_PAGES = 60;
const UMANTIS_LISTING_PAGE_SIZE = 10;

// Prospective.ch careercenter tenant carrying the rich job bodies (the
// Umantis detail page is dead — see file header). Same public API shape as
// prospective-ch-job-parser-common.mjs consumers.
const PROSPECTIVE_MEDIUM_ID = '1003009';
const PROSPECTIVE_API_BASE = `https://ohws.prospective.ch/public/v1/medium/${PROSPECTIVE_MEDIUM_ID}/jobs`;
const PROSPECTIVE_PAGE_SIZE = 100;
// Safety cap: 10 pages × 100 = 1000 vacancies, far above the ~110 real ones.
const PROSPECTIVE_MAX_PAGES = 10;

const USER_AGENT = process.env.JOBS_CRAWLER_USER_AGENT
  || 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function decodeEntities(html = '') {
  return html
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&uuml;/g, 'ü')
    .replace(/&ouml;/g, 'ö')
    .replace(/&auml;/g, 'ä')
    .replace(/&Uuml;/g, 'Ü')
    .replace(/&Ouml;/g, 'Ö')
    .replace(/&Auml;/g, 'Ä')
    .replace(/&eacute;/g, 'é')
    .replace(/&egrave;/g, 'è')
    .replace(/&szlig;/g, 'ß')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—');
}

/* ── Company Matchers ──────────────────────────────────────── */

export function isKsaJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === KSA_KEY ||
    key.startsWith('kantonsspital-aarau') ||
    company.includes('kantonsspital aarau') ||
    company === 'ksa' ||
    url.includes('ksa.ch') ||
    url.includes(`recruitingapp-${UMANTIS_TENANT}.umantis.com`)
  );
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host === 'ksa.ch' || host.endsWith('.ksa.ch')) return true;
    if (host === `recruitingapp-${UMANTIS_TENANT}.umantis.com`) return true;
    return false;
  } catch {
    return false;
  }
}

/* ── Category / experience / employment heuristics (hospital) ─ */

function detectCategory(title = '', department = '') {
  const t = normalize(title);
  const d = normalize(department);
  const signal = `${t} ${d}`;
  if (/\b(pflege|pflegefach|stationsleitung|fage|fachperson gesundheit|spitex)/.test(signal)) return 'Sanità / Ospedali';
  if (/\b(arzt|ärztin|oberarzt|oberärztin|chefarzt|leitend|medizin|chirurg|anästhes|notfall|onkolog|kardiolog|neurolog)/.test(signal)) return 'Sanità / Ospedali';
  if (/\b(ops|operation|lagerung|hebamme)/.test(signal)) return 'Sanità / Ospedali';
  if (/\b(labor|laborant|biomedizin|analyse)/.test(signal)) return 'Sanità / Ospedali';
  if (/\b(apothek|pharma)/.test(signal)) return 'Sanità / Ospedali';
  if (/\b(radiolog|röntgen|mtra|mrt)/.test(signal)) return 'Sanità / Ospedali';
  if (/\b(physiother|ergo|logopäd|rehabilit)/.test(signal)) return 'Sanità / Ospedali';
  if (/\b(praxisassistent|mpa)/.test(signal)) return 'Sanità / Ospedali';
  if (/\b(techni|haustechni|facility|wartung|maintenance|elektr|install)/.test(signal)) return 'Tecnica';
  if (/\b(it|software|develop|programm|system|informatik)/.test(signal)) return 'IT';
  if (/\b(admin|segret|buchhalt|sachbearbeiter|finanzbuchhalt|account|finanz|controll)/.test(signal)) return 'Amministrazione';
  if (/\b(hr|human|personal|talent|recruit)/.test(signal)) return 'Risorse Umane';
  if (/\b(küche|koch|gastro|hauswirtschaft|reinigung|hotellerie)/.test(signal)) return 'Ospitalità';
  if (/\b(logist|magazz|lager|einkauf|transport)/.test(signal)) return 'Logistica';
  if (/\b(market|kommunik)/.test(signal)) return 'Marketing';
  if (/\b(lernend|praktik|ausbildung|apprenti|doktorand)/.test(signal)) return 'Formazione';
  return 'Sanità / Ospedali';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|doktorand)/.test(t)) return 'intern';
  if (/\b(junior|jr|assistent)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|chef|verantwort|leiter|leitend|stationsleitung|oberarzt|oberärztin|chefarzt)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(artText = '', title = '') {
  const t = normalize(artText || title);
  if (/teilzeit/.test(t)) return 'PART_TIME';
  if (/vollzeit/.test(t)) return 'FULL_TIME';
  const pctMatch = normalize(title).match(/(\d{2,3})\s*[-–]\s*(\d{2,3})\s*%/) || normalize(title).match(/(\d{2,3})\s*%/);
  if (pctMatch) {
    const maxPct = pctMatch[2] ? parseInt(pctMatch[2], 10) : parseInt(pctMatch[1], 10);
    return maxPct < 80 ? 'PART_TIME' : 'FULL_TIME';
  }
  return 'OTHER';
}

function extractPensum(title = '') {
  const rangeMatch = title.match(/(\d{2,3})\s*[-–]\s*(\d{2,3})\s*%/);
  if (rangeMatch) return { min: parseInt(rangeMatch[1], 10), max: parseInt(rangeMatch[2], 10) };
  const singleMatch = title.match(/(\d{2,3})\s*%/);
  if (singleMatch) {
    const val = parseInt(singleMatch[1], 10);
    return { min: val, max: val };
  }
  return null;
}

/* ── Listing Page Parser (Umantis layout) ─────────────────── */

export function extractPagingToken(html = '') {
  const m = html.match(
    /data-pagination-next-href="\?tc1152481=p\d+&amp;_search_token1152481=(\d+)/
  );
  if (!m) return null;
  return { searchToken: m[1] };
}

function extractElementText(rowHtml, elementId) {
  const regex = new RegExp(`tableaslist_element_${elementId}"[^>]*>([\\s\\S]*?)(?:<\\/p\\s*>|<\\/h3\\s*>|<\\/li\\s*>)`);
  const match = rowHtml.match(regex);
  if (!match) return '';
  return normalizeSpace(decodeEntities(stripHtml(match[1])));
}

function extractColumnValue(rowHtml, elementId) {
  const regex = new RegExp(`tableaslist_element_${elementId}"[\\s\\S]*?<span\\s+class="column-value"[^>]*>([^<]+)<\\/span>`);
  const match = rowHtml.match(regex);
  if (!match) return '';
  return normalizeSpace(decodeEntities(match[1]));
}

export function parseKsaListingPage(html = '') {
  const results = [];
  const seen = new Set();
  const rowRegex = /<tr\s+class="table-as-list__contentrow[12]"[^>]*>([\s\S]*?)<\/tr>/g;
  let rowMatch;
  while ((rowMatch = rowRegex.exec(html)) !== null) {
    const rowHtml = rowMatch[1];
    // Umantis dropped the standalone `/Description/{n}` detail page for this
    // tenant (now 404s) — the listing's title link now goes straight to
    // `/Application/CheckLogin/{n}` (still 200, shows the job title/intro
    // before the login wall). Match either shape so we don't silently drop
    // every row when the ATS changes its link target again.
    const titleMatch = rowHtml.match(
      /tableaslist_element_1152488[\s\S]*?<a\s[^>]*href="\/Vacancies\/(\d+)\/(?:Description|Application\/CheckLogin)\/\d+[^"]*"[^>]*>([^<]+)<\/a>/
    );
    if (!titleMatch) {
      throw new Error('KSA Umantis vacancy row has no recognized title link');
    }
    const vacancyId = titleMatch[1];
    if (seen.has(vacancyId)) throw new Error(`KSA Umantis page repeats vacancy ${vacancyId}`);
    seen.add(vacancyId);
    const title = normalizeSpace(decodeEntities(titleMatch[2]));
    if (!title || title.length < 3) throw new Error(`KSA Umantis vacancy ${vacancyId} has no usable title`);
    if (/^(initiativbewerbung|spontanbewerbung|blindbewerbung)$/i.test(title.trim())) continue;

    const snippet = extractElementText(rowHtml, '1184115');
    const department = extractColumnValue(rowHtml, '1184128') || extractColumnValue(rowHtml, '1184120');
    const artText = extractColumnValue(rowHtml, '1184117');
    const befristung = extractColumnValue(rowHtml, '1184118');

    results.push({
      vacancyId,
      title,
      snippet: normalizeSpace(snippet),
      artText: normalizeSpace(artText),
      befristung: normalizeSpace(befristung),
      department: normalizeSpace(department),
      // `/Description/1` 404s on this tenant now (see titleMatch comment
      // above) — point both URLs at the confirmed-working CheckLogin page.
      detailUrl: `${BASE_URL}/Vacancies/${vacancyId}/Application/CheckLogin/1`,
      applyUrl: `${BASE_URL}/Vacancies/${vacancyId}/Application/CheckLogin/1`,
    });
  }
  return results;
}

function countKsaUmantisListingRows(html = '') {
  return [...String(html || '').matchAll(/<tr\s+class="table-as-list__contentrow[12]"[^>]*>/g)].length;
}

/* ── Prospective careercenter enrichment ──────────────────── */

/**
 * Build the section-headed plain-text description from one Prospective
 * listing's `szas` bag. Mirrors the shared prospective-ch factory's
 * buildDescription(): intro → Aufgaben → Anforderungen → Wir bieten →
 * company profile. `<ul><li>` markup becomes `• ` bullets via stripHtml, so
 * the result satisfies the parser-quality structured-content check.
 *
 * @param {object} szas  `job.szas` from the Prospective API
 * @returns {string} plain-text description ('' when the bag is empty)
 */
export function buildKsaDetailDescription(szas = {}) {
  const parts = [];
  // The ward/department and the start/contract line are what tells two KSA
  // postings of the same role apart: the two "Fachexpertin / Fachexperte
  // Pflege" vacancies 4369 and 4319 share every other field shown here but
  // are on "Urologie, Hand- und Plastische Chirurgie" vs "Traumatologie und
  // Orthopädie" (audit 2026-09-29 read them as one duplicate listing).
  const subtitle = normalizeSpace(stripHtml(szas.sza_subtitle || ''));
  if (subtitle) parts.push(subtitle);
  const start = normalizeSpace(stripHtml(szas.sza_starting_date || ''));
  if (start) parts.push(`Stellenantritt: ${start}`);
  const intro = normalizeSpace(stripHtml(szas.sza_introduction || ''));
  if (intro) parts.push(intro);
  const tasks = stripHtml(szas.sza_tasks || '');
  if (tasks) parts.push(`Aufgaben:\n${tasks}`);
  const reqs = stripHtml(szas.sza_requirements || '');
  if (reqs) parts.push(`Anforderungen:\n${reqs}`);
  const benefits = stripHtml(szas.sza_benefits || '');
  if (benefits) parts.push(`Wir bieten:\n${benefits}`);
  const profile = stripHtml(szas.sza_company_profil || '');
  if (profile) parts.push(profile);
  return normalizeDescriptionBullets(parts.join('\n\n'));
}

/**
 * Index Prospective listings by their Umantis vacancy ID (`sza_apply_link`,
 * a bare numeric reference on this tenant — verified live July 2026).
 * Entries without a usable numeric key or without any body text are skipped.
 *
 * @param {Array<object>} prospectiveJobs  `jobs` array from the API
 * @returns {Map<string, string>} vacancyId → rich description
 */
export function buildProspectiveDescriptionMap(prospectiveJobs = []) {
  const map = new Map();
  for (const job of Array.isArray(prospectiveJobs) ? prospectiveJobs : []) {
    const applyLink = String(job?.szas?.sza_apply_link || '').trim();
    if (!/^\d+$/.test(applyLink)) continue;
    const description = buildKsaDetailDescription(job?.szas || {});
    if (!description || description.length < 100) continue;
    map.set(applyLink, description);
  }
  return map;
}

/**
 * Fetch every KSA job from the Prospective careercenter API (paginated).
 * Graceful degradation: any HTTP/network/JSON error returns whatever was
 * collected so far (possibly []) — the crawler then falls back to the
 * listing snippet exactly as before the enrichment existed.
 *
 * @returns {Promise<Array<object>>}
 */
async function fetchProspectiveJobs() {
  const all = [];
  const seenIds = new Set();
  let total = null;
  for (let page = 0; page < PROSPECTIVE_MAX_PAGES && (total === null || all.length < total); page++) {
    const offset = page * PROSPECTIVE_PAGE_SIZE;
    const url = `${PROSPECTIVE_API_BASE}?lang=de&offset=${offset}&limit=${PROSPECTIVE_PAGE_SIZE}`;
    // Shared fetchJson (retry on transient network/5xx/invalid-JSON-on-200)
    // instead of a naked single-attempt fetch. The body join is optional to
    // the authoritative Umantis listings, so its caller discards the whole
    // sidecar on any failure rather than consuming a partial prefix.
    const data = await fetchJson(url, { headers: { 'User-Agent': USER_AGENT } });
    if (!Array.isArray(data?.jobs)) {
      throw new Error(`Prospective enrichment returned no jobs array at offset=${offset}`);
    }
    const pageTotal = Number(data?.total);
    if (!Number.isSafeInteger(pageTotal) || pageTotal < 0) {
      throw new Error(`Prospective enrichment returned no finite total at offset=${offset}`);
    }
    if (total !== null && pageTotal !== total) {
      throw new Error(`Prospective enrichment total changed during pagination: ${total} → ${pageTotal}`);
    }
    total = pageTotal;
    const expected = Math.min(PROSPECTIVE_PAGE_SIZE, total - all.length);
    const items = data.jobs;
    if (items.length !== expected) {
      throw new Error(`Prospective enrichment page at offset=${offset} contained ${items.length}/${expected} expected listings`);
    }
    for (const [index, item] of items.entries()) {
      const sourceId = String(item?.id ?? item?.hk_id ?? item?.viewkey ?? item?.links?.directlink ?? '').trim();
      if (!sourceId) throw new Error(`Prospective enrichment row ${index} at offset=${offset} has no stable identity`);
      if (seenIds.has(sourceId)) throw new Error(`Prospective enrichment repeated listing ${sourceId} at offset=${offset}`);
      seenIds.add(sourceId);
    }
    all.push(...items);
    if (all.length === total) return all;
    if (page === PROSPECTIVE_MAX_PAGES - 1) {
      throw new Error(`Prospective enrichment exceeded the ${PROSPECTIVE_MAX_PAGES}-page safety cap with ${all.length}/${total} listings`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  if (total === null || all.length !== total) {
    throw new Error(`Prospective enrichment pagination incomplete: fetched ${all.length}/${total ?? 'unknown'} listings`);
  }
  return all;
}

/* ── HTTP Fetch ───────────────────────────────────────────── */

/**
 * Fetch one Umantis listing page. `cookieJar` is an external `Map` (NOT
 * so the session cookie set on page 1 is resent on page 2+. Manual redirect
 * handling preserves the effective URL and proves whether Umantis returned
 * the documented p1 wrap-around.
 */
async function fetchPage(url, cookieJar) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const maxRedirects = 8;
  return fetchWithRetry(async () => {
    let currentUrl = url;
    let redirected = false;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      try {
        const cookieHeader = cookieJar.size
          ? [...cookieJar.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
          : undefined;
        response = await fetch(currentUrl, {
          headers: {
            'User-Agent': USER_AGENT,
            Accept: 'text/html,application/xhtml+xml',
            'Accept-Language': 'de-CH,de;q=0.9',
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
          signal: controller.signal,
          redirect: 'manual',
        });
      } finally {
        clearTimeout(timer);
      }
      for (const cookie of response.headers.getSetCookie?.() ?? []) {
        const nameValue = cookie.split(';')[0];
        const eqIdx = nameValue.indexOf('=');
        if (eqIdx > 0) cookieJar.set(nameValue.slice(0, eqIdx).trim(), nameValue.slice(eqIdx + 1).trim());
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.arrayBuffer().catch(() => {});
        if (!location) throw new Error(`KSA Umantis redirect from ${currentUrl} omitted Location`);
        currentUrl = new URL(location, currentUrl).toString();
        redirected = true;
        continue;
      }
      if (!response.ok) {
        const err = new Error(`HTTP ${response.status} from ${currentUrl}`);
        err.status = response.status;
        err.retryable = RETRYABLE_STATUS.has(response.status);
        throw err;
      }
      const html = await response.text();
      if (!html) throw new Error(`KSA Umantis page returned an empty body from ${currentUrl}`);
      return { html, url: currentUrl, status: response.status, redirected };
    }
    throw new Error(`Too many redirects (>${maxRedirects}) fetching KSA Umantis page ${url}`);
  }, { label: `KSA Umantis listing ${url}` });
}

function umantisPageNumber(rawUrl) {
  try {
    const url = new URL(rawUrl);
    for (const [key, value] of url.searchParams) {
      if (/^tc\d+$/.test(key)) {
        const match = value.match(/^p(\d+)$/i);
        if (match) return Number(match[1]);
      }
    }
    return null;
  } catch {
    return null;
  }
}

function sameUmantisListingEndpoint(left, right) {
  try {
    const leftUrl = new URL(left);
    const rightUrl = new URL(right);
    return leftUrl.origin === rightUrl.origin && leftUrl.pathname === rightUrl.pathname;
  } catch {
    return false;
  }
}

/* ── Main Fetch Function ──────────────────────────────────── */

export async function fetchAllKsaJobs() {
  console.log(`🏥 Fetching ${KSA_COMPANY_NAME} jobs`);
  console.log(`   Source:        ${LISTING_URL}`);
  console.log(`   Public career: ${PUBLIC_CAREER_URL}\n`);

  // External Map (not a `{value}` box) — the shape fetchHtmlWithCookies's
  // `options.cookieJar` expects so pagination cookies survive across calls.
  const cookieJar = new Map();
  const allListings = [];
  const seenIds = new Set();

  const firstResponse = await fetchPage(LISTING_URL, cookieJar);
  const firstHtml = firstResponse.html;
  const firstSourceRowCount = countKsaUmantisListingRows(firstHtml);
  const firstListings = parseKsaListingPage(firstHtml);
  if (firstListings.length === 0) {
    throw new Error('KSA Umantis page 1 contained no parseable vacancy IDs; listing completeness is unverified');
  }
  const firstPageIds = firstListings.map((listing) => listing.vacancyId);
  const firstPageUrl = firstResponse.url;
  for (const l of firstListings) {
    if (!seenIds.has(l.vacancyId)) {
      seenIds.add(l.vacancyId);
      allListings.push(l);
    }
  }

  const paging = extractPagingToken(firstHtml);
  if (!paging && firstSourceRowCount >= UMANTIS_LISTING_PAGE_SIZE) {
    throw new Error(`KSA Umantis page 1 contained ${firstSourceRowCount} source rows but no next-page token`);
  }
  if (paging?.searchToken) {
    let complete = false;
    for (let pageNum = 2; pageNum <= MAX_PAGES + 1; pageNum++) {
      const pageUrl = `${LISTING_URL}&tc1152481=p${pageNum}&_search_token1152481=${paging.searchToken}`;
      let pageResponse;
      try {
        pageResponse = await fetchPage(pageUrl, cookieJar);
      } catch (err) {
        console.warn(`  ⚠️ Page ${pageNum} fetch failed: ${err?.message}`);
        throw err;
      }
      if (!Number.isInteger(pageResponse.status) || pageResponse.status < 200 || pageResponse.status >= 300) {
        throw new Error(`KSA Umantis page ${pageNum} returned HTTP ${pageResponse.status}`);
      }
      const pageHtml = pageResponse.html;
      const sourceRowCount = countKsaUmantisListingRows(pageHtml);
      const pageListings = parseKsaListingPage(pageHtml);
      if (pageListings.length === 0) {
        throw new Error(`KSA Umantis page ${pageNum} contained no parseable vacancy IDs; pagination completeness is unverified`);
      }
      const pageIds = pageListings.map((listing) => listing.vacancyId);
      if (pageIds.length === firstPageIds.length && pageIds.every((id, index) => id === firstPageIds[index])) {
        const requestedPage = umantisPageNumber(pageUrl);
        const redirectedPage = umantisPageNumber(pageResponse.url);
        if (pageResponse.redirected && requestedPage > 1 && redirectedPage === 1
            && sameUmantisListingEndpoint(pageResponse.url, firstPageUrl)) {
          // Umantis redirects an out-of-range p{N} request back to page 1;
          // require the effective URL as well as the matching IDs as proof.
          complete = true;
          break;
        }
        throw new Error(`KSA Umantis page ${pageNum} repeated page 1 without a verified redirect to p1`);
      }
      const nextPaging = extractPagingToken(pageHtml);
      if (nextPaging && nextPaging.searchToken !== paging.searchToken) {
        throw new Error(`KSA Umantis search token changed on page ${pageNum}`);
      }
      if (!nextPaging && sourceRowCount >= UMANTIS_LISTING_PAGE_SIZE) {
        throw new Error(`KSA Umantis page ${pageNum} contained ${sourceRowCount} source rows but no next-page token`);
      }
      for (const l of pageListings) {
        if (seenIds.has(l.vacancyId)) {
          throw new Error(`KSA Umantis page ${pageNum} repeated vacancy ${l.vacancyId} without the documented page-1 wrap`);
        }
        seenIds.add(l.vacancyId);
        allListings.push(l);
      }
      if (!nextPaging && sourceRowCount < UMANTIS_LISTING_PAGE_SIZE) {
        if (pageNum > MAX_PAGES) {
          throw new Error(`KSA Umantis pagination exceeded the ${MAX_PAGES}-page safety cap`);
        }
        complete = true;
        break;
      }
      if (pageNum === MAX_PAGES + 1) {
        throw new Error(`KSA Umantis pagination exceeded the ${MAX_PAGES}-page safety cap without reaching its documented page-1 wrap`);
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    if (!complete) {
      throw new Error(`KSA Umantis pagination did not prove its end within ${MAX_PAGES} pages`);
    }
  } else if (firstListings.length < UMANTIS_LISTING_PAGE_SIZE) {
    // With ten rows per page, a short first page and no pager is the source's
    // documented one-page result shape; a full page without a token is ambiguous.
    console.log(`  ℹ️ KSA Umantis page 1 is short (${firstListings.length}/${UMANTIS_LISTING_PAGE_SIZE}) and has no next-page token.`);
  }

  if (allListings.length === 0) {
    console.warn('⚠️ No job listings found on the page.');
    return [];
  }

  console.log(`  📋 Listings found: ${allListings.length}\n`);

  // Rich-description join: Umantis vacancy ID → Prospective body (see file
  // header). The body join is optional: on any pagination/fetch error, discard
  // the entire sidecar and retain complete Umantis listings with their snippets.
  console.log(`  📖 Fetching rich bodies from Prospective medium ${PROSPECTIVE_MEDIUM_ID}…`);
  let prospectiveJobs = [];
  try {
    prospectiveJobs = await fetchProspectiveJobs();
  } catch (err) {
    console.warn(`  ⚠️ Prospective enrichment unavailable: ${err?.message || err}. Using Umantis listing snippets.`);
  }
  const descriptionByVacancyId = buildProspectiveDescriptionMap(prospectiveJobs);
  // KSA medium 1003009 start_date matches the linked JobPosting.datePosted.
  // Join by this tenant's explicit Umantis application ID, never by array index.
  const publicationByVacancyId = new Map();
  for (const source of prospectiveJobs) {
    const vacancyId = String(source?.szas?.sza_apply_link || '').trim();
    if (/^\d+$/.test(vacancyId)) publicationByVacancyId.set(vacancyId, sourcePostingDateFields(source?.start_date));
  }
  console.log(`  📖 Prospective bodies indexed: ${descriptionByVacancyId.size} (from ${prospectiveJobs.length} listings)\n`);

  const jobs = [];
  let enriched = 0;
  const withoutBody = [];
  for (const listing of allListings) {
    const title = listing.title;
    const location = 'Aarau';
    const canton = 'AG';

    const richDesc = descriptionByVacancyId.get(listing.vacancyId) || '';
    const descriptionText = resolveKsaVacancyBody(listing, richDesc);
    if (!descriptionText) {
      withoutBody.push(listing.vacancyId);
      continue;
    }
    if (richDesc && descriptionText === richDesc) enriched += 1;

    const sourceLang = 'de';
    const jobSlug = slugify(`${title} ksa ch`);
    const urlHash = createHash('sha1')
      .update(`ksa-vacancy-${listing.vacancyId}`)
      .digest('hex')
      .slice(0, 12);

    const pensum = extractPensum(title);
    const employmentType = detectEmploymentType(listing.artText, title);
    const contract = pensum && pensum.max < 80 ? 'part-time' : 'full-time';

    const job = {
      id: `ksa-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: KSA_COMPANY_NAME,
      companyKey: KSA_KEY,
      companyDomain: KSA_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: listing.detailUrl,
      source: `KSA Dedicated Parser (Umantis tenant ${UMANTIS_TENANT})`,
      sourceLang,
      crawledAt: new Date().toISOString(),

      addressLocality: location,
      addressRegion: canton,
      postalCode: '5001',
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title, listing.department),
      contract,
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Sanità / Ospedali',
      currency: 'CHF',
      featured: false,
      ...(publicationByVacancyId.get(listing.vacancyId) || sourcePostingDateFields('')),
      applyUrl: listing.applyUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    if (listing.department) job.department = listing.department;

    jobs.push(job);
  }

  console.log(`  ✓ Rich descriptions joined: ${enriched}/${jobs.length}`);
  if (withoutBody.length) {
    console.log(`  ⏭️  Skipped ${withoutBody.length} vacancies with no public body (careercenter text and teaser both < ${MIN_SOURCE_BODY_WORDS} words): ${withoutBody.join(', ')}`);
  }
  // A failed or drifted careercenter join is not "these vacancies have no
  // body": refuse to publish a gutted slice instead of dropping the batch.
  if (allListings.length > 0 && withoutBody.length > allListings.length * 0.5) {
    throw new Error(
      `KSA careercenter join covered ${allListings.length - withoutBody.length}/${allListings.length} vacancies; `
      + 'refusing to publish a slice without bodies (Prospective medium unreachable or reshaped?)',
    );
  }
  console.log(`\n📋 Total ${KSA_COMPANY_NAME} jobs discovered: ${jobs.length}`);
  return jobs;
}
