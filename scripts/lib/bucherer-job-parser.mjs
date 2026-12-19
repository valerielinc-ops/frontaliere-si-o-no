#!/usr/bin/env node
/**
 * Bucherer job parser — Ceridian Dayforce HCM "CandidatePortal" ATS.
 *
 * Source: https://www.bucherer.com/en/career (redirects into the Dayforce
 * candidate portal) → https://jobs.dayforcehcm.com/en-GB/bucherer/CANDIDATEPORTAL
 *
 * Bucherer AG (founded 1888, HQ Langensandstrasse 27, 6005 Luzern) is
 * Switzerland's leading luxury watch & jewelry retailer (official partner
 * of Rolex, Patek Philippe, Cartier, …) and also runs its own watchmaking
 * manufacture, Carl F. Bucherer. It publishes postings across many Swiss
 * boutique locations (Luzern, Zürich, Genève, Basel, Bern, Lugano, …), not
 * just the Lucerne HQ — canton must be resolved per-posting.
 *
 * The Dayforce candidate-portal backend (`POST
 * https://jobs.dayforcehcm.com/api/geo/bucherer/jobposting/search`) is
 * behind Cloudflare Bot Management: plain curl / manually-constructed
 * `fetch()` calls — even replayed from inside an already-navigated,
 * CF-cleared Playwright page — get a hard 403. The portal's own bundled JS
 * fires the same request organically on page load and it succeeds, so this
 * parser drives a real headless browser to the listing page and captures
 * that response via a `context.on('response', …)` listener instead of ever
 * constructing the request itself. Individual job-detail pages
 * (`/jobs/{id}`) are NOT CF-gated and embed a `__NEXT_DATA__` JSON blob, but
 * the search response already carries the full HTML description, address,
 * and posting dates needed here, so no per-job detail fetch is required.
 *
 * Dayforce scopes every posting to the culture(s) the recruiter published it
 * in: the search XHR carries a `cultureCode` and only returns that culture's
 * postings. Since 2026-09 Bucherer publishes in `de-DE` (German-speaking
 * boutiques) and `fr-FR` (Romandie) only, while `en-GB` — the only culture
 * this parser used to load — answers `maxCount: 0` (#9649). The parser
 * therefore walks every culture in BUCHERER_CULTURES, merges the postings by
 * id and links each one to its own culture's detail page
 * (`/{culture}/bucherer/CANDIDATEPORTAL/jobs/{id}`; the same id under another
 * culture is a 404).
 *
 * Exports the 4 functions expected by the crawler template:
 *   - fetchAllBuchererJobs() — Fetch and parse all Swiss jobs
 *   - isBuchererJob()        — Match jobs belonging to this company
 *   - isTrustedDomain()      — Validate URLs belong to this company/ATS
 *   - slugify() / stripHtml() — Re-exported from crawler-template.mjs
 */
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang, isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { isAuthoritativeEmptySnapshot, markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { parseNonNegativeSourceCount } from './source-count.mjs';
import { inferAnyCanton, normalizeCantonCode } from './target-swiss-locations.mjs';
import { isChCountry } from './ch-country-guard.mjs';
import {
  createBrowser,
  createPoliteContext,
  fetchWithRateLimit,
  closeAll,
} from './ats-clients/playwright-runtime.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const BUCHERER_KEY = 'bucherer';
export const BUCHERER_COMPANY_NAME = 'Bucherer';
export const BUCHERER_COMPANY_DOMAIN = 'bucherer.com';

const ATS_HOST = 'dayforcehcm.com';
const PORTAL_ORIGIN = 'https://jobs.dayforcehcm.com';
const SEARCH_API_PATH = '/jobposting/search';
const MAX_PAGES = 20;

/**
 * Dayforce cultures to crawl, in priority order: a posting published in more
 * than one culture keeps the first culture's text and URL. `de-DE`/`fr-FR`
 * carry the live postings; `it-IT`/`en-GB` are crawled so a Ticino or English
 * posting is not missed (`de-CH`/`fr-CH`/`it-CH` are 404 on this portal).
 */
export const BUCHERER_CULTURES = ['de-DE', 'fr-FR', 'it-IT', 'en-GB'];
const DEFAULT_CULTURE = BUCHERER_CULTURES[0];

export function buchererListingUrl(culture = DEFAULT_CULTURE) {
  return `${PORTAL_ORIGIN}/${culture}/bucherer/CANDIDATEPORTAL`;
}

export function buchererJobUrl(jobPostingId, culture = DEFAULT_CULTURE) {
  return `${buchererListingUrl(culture)}/jobs/${jobPostingId}`;
}

// Cloudflare on jobs.dayforcehcm.com blocks the shared bot UA; a plain
// desktop Safari UA (same fix used by the Richemont Playwright parser)
// clears the challenge.
const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

/* ── HQ fallback (Langensandstrasse 27, 6005 Luzern, LU) ─────── */

const HQ = {
  postalCode: '6005',
  streetAddress: 'Langensandstrasse 27',
};

const SECTOR = 'Lusso / Orologeria e Gioielleria';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Bucherer.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isBuchererJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === BUCHERER_KEY ||
    key.startsWith('bucherer') ||
    company.includes('bucherer') ||
    url.includes('bucherer.com') ||
    /dayforcehcm\.com\/[a-z]{2}-[a-z]{2}\/bucherer\b/.test(url)
  );
}

/**
 * Validate that a URL belongs to Bucherer's domain OR the Dayforce ATS host
 * that actually serves the postings.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host === BUCHERER_COMPANY_DOMAIN || host.endsWith(`.${BUCHERER_COMPANY_DOMAIN}`)) return true;
    if (host === ATS_HOST || host.endsWith(`.${ATS_HOST}`)) return true;
    return false;
  } catch {
    return false;
  }
}

/* ── Category Detection ────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(orolog|watchmak|uhrmach|horlog)/.test(t)) return 'Orologeria';
  if (/\b(gioiell|jewel|schmuck|bijout)/.test(t)) return 'Gioielleria';
  if (/\b(vendita|sales|verkauf|commerce|consulen|berater|conseil)/.test(t)) return 'Vendita';
  if (/\b(admin|segret|contab|buchhalt|account)/.test(t)) return 'Amministrazione';
  if (/\b(logist|magazz|lager|warehouse)/.test(t)) return 'Logistica';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
  if (/\b(finanz|finance|financ)/.test(t)) return 'Finanza';
  if (/\b(hr|human|risorse|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(it|software|develop|programm|digital)/.test(t)) return 'IT';
  if (/\b(legal|giurid|recht)/.test(t)) return 'Legale';
  if (/\b(store\s*manager|filialleit|responsab.*negozio|direttor.*negozio)/.test(t)) return 'Management';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab|manager)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(text = '') {
  const t = normalize(text);
  if (/\b(part.?time|teilzeit|tempo parziale|temps partiel)/.test(t)) return 'PART_TIME';
  if (/\b(full.?time|vollzeit|tempo pieno|temps plein)/.test(t)) return 'FULL_TIME';
  return 'OTHER';
}

/* ── Address parsing ───────────────────────────────────────── */

// Dayforce `formattedAddress` looks like "Langensandstrasse 27, 6005 Luzern,
// Switzerland" (street present) or "6300 Zug, Switzerland" (no street).
const ADDRESS_WITH_STREET_RE = /^(.+?),\s*(\d{4})\s+([^,]+),\s*Switzerland\s*$/i;
const ADDRESS_NO_STREET_RE = /^(\d{4})\s+([^,]+),\s*Switzerland\s*$/i;

function parseFormattedAddress(formattedAddress = '') {
  const text = normalizeSpace(formattedAddress);
  if (!text) return { street: '', postalCode: '', city: '' };

  const withStreet = text.match(ADDRESS_WITH_STREET_RE);
  if (withStreet) {
    return { street: withStreet[1].trim(), postalCode: withStreet[2], city: withStreet[3].trim() };
  }

  const noStreet = text.match(ADDRESS_NO_STREET_RE);
  if (noStreet) {
    return { street: '', postalCode: noStreet[1], city: noStreet[2].trim() };
  }

  return { street: '', postalCode: '', city: '' };
}

/**
 * Pick the city / postal code / street / region from the source's Dayforce
 * location. The caller may fill the HQ street and postal code only when the
 * resolved source city is Luzern.
 */
function resolveAddress(rawLoc = {}) {
  const parsed = parseFormattedAddress(rawLoc.formattedAddress || '');
  const city = (rawLoc.cityName || parsed.city || '').trim();
  const postalCode = (rawLoc.postalCode || parsed.postalCode || '').trim();
  const streetAddress = (rawLoc.addressLine1 || parsed.street || '').trim();
  const region = (rawLoc.stateName || '').trim();

  return { city, postalCode, streetAddress, region };
}

/* ── Description: the posting text only ──────────────────────────── */

/**
 * The Dayforce text of the posting (issue 5253). Under 50 words it used to
 * be REPLACED by "Bucherer cerca un/una <title> per la sede di <location>."
 * and five sentences about Bucherer written by the parser. Now a text under
 * the shared 50-word floor is not published: the posting gets no description
 * and takes the thin-source path (quarantine).
 */
function resolveDescription(rawHtml) {
  const text = stripHtml(rawHtml || '').trim();
  return meetsSourceBodyFloor(text) ? text : '';
}

/* ── Fetch (Playwright, Cloudflare-gated) ─────────────────────── */

/**
 * Merge the captured `jobposting/search` responses of every culture into one
 * posting list. Pure (no network), exported for tests.
 *
 * Each captured entry is `{ cultureCode, body }`. Postings are tagged with
 * `_cultureCode` so parsePostings() can link the detail page that actually
 * exists; the same id seen under a later culture is dropped (first culture
 * in BUCHERER_CULTURES order wins).
 */
export function mergeCulturePostings(captured = []) {
  const order = (c) => {
    const i = BUCHERER_CULTURES.indexOf(c);
    return i === -1 ? BUCHERER_CULTURES.length : i;
  };
  const sorted = [...captured].sort((a, b) => order(a?.cultureCode) - order(b?.cultureCode));
  const seenIds = new Set();
  const postings = [];
  for (const entry of sorted) {
    const cultureCode = entry?.cultureCode || DEFAULT_CULTURE;
    for (const posting of entry?.body?.jobPostings || []) {
      const id = String(posting?.jobPostingId || posting?.jobReqId || '');
      if (!id) throw new Error(`Bucherer Workday ${cultureCode} listing contains a posting without jobPostingId/jobReqId.`);
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      postings.push({ ...posting, _cultureCode: cultureCode });
    }
  }
  return postings;
}

function cultureOfSearchRequest(request) {
  try {
    const body = request.postDataJSON();
    if (body && typeof body.cultureCode === 'string' && body.cultureCode) return body.cultureCode;
  } catch {
    /* no / non-JSON post body */
  }
  return null;
}

function nonNegativeInteger(value) {
  return parseNonNegativeSourceCount(value);
}

function postingIdentity(posting) {
  const value = posting?.jobPostingId ?? posting?.jobReqId;
  const identity = String(value ?? '').trim();
  return identity || null;
}

function hasContiguousCoverage(intervals, declaredTotal) {
  if (declaredTotal === 0) return true;

  let coveredThrough = 0;
  const orderedIntervals = [...intervals].sort(([a], [b]) => a - b);
  for (const [start, end] of orderedIntervals) {
    if (start > coveredThrough) return false;
    coveredThrough = Math.max(coveredThrough, end);
    if (coveredThrough >= declaredTotal) return true;
  }
  return false;
}

/**
 * Check that the organic Dayforce search responses cover every requested
 * culture and every source-declared result. A valid response for one culture
 * is not evidence that another culture was observed: Dayforce scopes the
 * listing by culture, so publishing the union of an incomplete set can retire
 * live jobs from the missing culture.
 *
 * @param {Array<{cultureCode?: string, body?: object}>} captured
 * @param {string[]} cultures
 * @returns {{complete: boolean, allEmpty: boolean, missingCultures: string[], incompleteCultures: string[], observedPostings: number}}
 */
export function assessCultureCoverage(captured = [], cultures = BUCHERER_CULTURES) {
  const stats = new Map(
    cultures.map((culture) => [culture, {
      responses: 0,
      invalid: false,
      declaredTotals: [],
      intervals: [],
      postingIds: new Set(),
      postingCount: 0,
    }]),
  );

  for (const entry of Array.isArray(captured) ? captured : []) {
    const culture = entry?.cultureCode;
    const state = stats.get(culture);
    if (!state) continue;

    state.responses += 1;
    const body = entry?.body;
    const postings = body?.jobPostings;
    const declaredTotal = nonNegativeInteger(body?.maxCount);
    const offset = nonNegativeInteger(body?.offset);
    if (!Array.isArray(postings) || declaredTotal === null) {
      state.invalid = true;
      continue;
    }

    state.declaredTotals.push(declaredTotal);
    state.postingCount += postings.length;
    for (const posting of postings) {
      const identity = postingIdentity(posting);
      if (identity) state.postingIds.add(identity);
    }

    const responseEnd = offset === null ? null : offset + postings.length;
    if (
      offset === null
      || !Number.isSafeInteger(responseEnd)
      || responseEnd > declaredTotal
    ) {
      state.invalid = true;
    } else {
      state.intervals.push([offset, responseEnd]);
    }
  }

  const missingCultures = [];
  const incompleteCultures = [];
  let allEmpty = true;
  let observedPostings = 0;

  for (const culture of cultures) {
    const state = stats.get(culture);
    if (!state || state.responses === 0) {
      missingCultures.push(culture);
      allEmpty = false;
      continue;
    }

    const declaredTotal = state.declaredTotals.length > 0
      ? Math.max(...state.declaredTotals)
      : null;
    observedPostings += state.postingIds.size;
    if (declaredTotal !== 0 || state.postingIds.size !== 0 || state.postingCount !== 0) {
      allEmpty = false;
    }

    if (
      state.invalid
      || declaredTotal === null
      || !hasContiguousCoverage(state.intervals, declaredTotal)
      || state.postingIds.size !== declaredTotal
    ) {
      incompleteCultures.push(culture);
    }
  }

  return {
    complete: missingCultures.length === 0 && incompleteCultures.length === 0,
    allEmpty: missingCultures.length === 0 && incompleteCultures.length === 0 && allEmpty,
    missingCultures,
    incompleteCultures,
    observedPostings,
  };
}

/**
 * For each culture in BUCHERER_CULTURES, navigate to the Dayforce
 * candidate-portal listing page and capture the organic `jobposting/search`
 * XHR response(s) it fires (never replayed manually — see module docblock).
 * Defensively paginates via the Ant Design "next page" control, capped at
 * MAX_PAGES per culture.
 */
async function discoverAllJobPostings() {
  let browser;
  const captured = [];
  const pendingResponses = new Set();

  try {
    browser = await createBrowser({ userAgent: BROWSER_UA });
    const context = await createPoliteContext(browser, { userAgent: BROWSER_UA });

    context.on('response', (resp) => {
      const url = resp.url();
      if (!url.includes(SEARCH_API_PATH)) return;
      if (resp.status() !== 200) return;
      const cultureCode = cultureOfSearchRequest(resp.request());
      if (!BUCHERER_CULTURES.includes(cultureCode)) return;
      const pending = resp
        .json()
        .then((body) => {
          if (body) captured.push({ cultureCode, body });
        })
        .catch(() => {
          /* not JSON / unrelated response — ignore */
        })
        .finally(() => pendingResponses.delete(pending));
      pendingResponses.add(pending);
    });

    const settleResponses = async () => {
      if (pendingResponses.size > 0) await Promise.all([...pendingResponses]);
    };

    for (const culture of BUCHERER_CULTURES) {
      const page = await fetchWithRateLimit(context, buchererListingUrl(culture), { minDelayMs: 3000 });

      // Dismiss cookie-consent banner if present — it intercepts pointer
      // events on the search results / pagination controls below.
      try {
        const acceptBtn = page.locator('button:has-text("Accept"), button:has-text("Akzeptieren"), button:has-text("Accepter")').first();
        if (await acceptBtn.isVisible({ timeout: 5000 })) {
          await acceptBtn.click({ timeout: 5000, force: true });
        }
      } catch {
        /* no consent banner shown — nothing to dismiss */
      }

      // The listing page auto-fires the search XHR on load; wait for the
      // organic response rather than constructing the API call ourselves.
      await page.waitForTimeout(8000);
      await settleResponses();

      for (let pageNum = 1; pageNum < MAX_PAGES; pageNum += 1) {
        const nextBtn = page.locator('.ant-pagination-next:not(.ant-pagination-disabled)').first();
        const hasNext = await nextBtn.count().catch(() => 0);
        if (!hasNext) break;

        const beforeCount = captured.filter((entry) => entry.cultureCode === culture).length;
        await nextBtn.click({ timeout: 5000, force: true }).catch(() => {});
        await page.waitForTimeout(4000);
        await settleResponses();
        const cultureResponses = captured.filter((entry) => entry.cultureCode === culture);
        if (cultureResponses.length === beforeCount) break; // no new response fired
        const last = cultureResponses.at(-1);
        if (!last?.body?.jobPostings?.length) break;
      }

      const got = captured
        .filter((c) => c.cultureCode === culture)
        .reduce((n, c) => n + (c.body?.jobPostings?.length || 0), 0);
      console.log(`  🌐 ${culture}: ${got} posting(s)`);

      await page.close().catch(() => {});
    }
  } finally {
    await closeAll(browser);
  }

  await Promise.all([...pendingResponses]);
  const coverage = assessCultureCoverage(captured);
  return {
    postings: mergeCulturePostings(captured),
    coverage,
  };
}

function attachFetchMetadata(jobs, metadata) {
  for (const [key, value] of Object.entries(metadata)) {
    Object.defineProperty(jobs, key, {
      value,
      enumerable: false,
      configurable: true,
    });
  }
  return jobs;
}

/**
 * Convert raw Dayforce `jobPostings[]` entries (as captured from the
 * organic `jobposting/search` response) into ParsedJob objects. Pure
 * function — no network/Playwright involved — so it can be unit-tested
 * with fixture postings without spinning up a browser.
 *
 * Filters out: postings with no usable title, postings whose only
 * location(s) are outside Switzerland (foreign-office filtering), and
 * duplicate public URLs.
 */
export function parsePostings(postings = []) {
  const jobs = [];
  const seenUrls = new Set();
  let explicitlyForeignCount = 0;
  for (const posting of postings) {
    const title = normalizeSpace(posting.jobTitle || '');
    const locations = Array.isArray(posting.postingLocations) ? posting.postingLocations : [];
    const swissLocations = locations.filter((location) => (
      isChCountry(location.isoCountryCode || location.countryCode || location.country || '')
    ));
    if (swissLocations.length === 0) {
      const allCountriesExplicitlyForeign = locations.length > 0
        && locations.every((location) => {
          const country = location.isoCountryCode || location.countryCode || location.country || '';
          return typeof country === 'string' && country.trim() && isLocationExplicitlyForeign(country);
        });
      if (allCountriesExplicitlyForeign) {
        explicitlyForeignCount += 1;
        continue;
      }
      throw new Error(`Bucherer Dayforce requisition ${posting.jobPostingId || posting.jobReqId || '(missing ID)'} has no classifiable Swiss/foreign location.`);
    }
    if (!title || title.length < 3) {
      throw new Error(`Bucherer Dayforce Swiss requisition ${posting.jobPostingId || posting.jobReqId || '(missing ID)'} has no usable title.`);
    }

    const resolvedLocation = swissLocations
      .map((rawLoc) => ({ rawLoc, address: resolveAddress(rawLoc) }))
      .find(({ address }) => Boolean(address.city));
    if (!resolvedLocation) {
      throw new Error(`Bucherer Dayforce Swiss requisition ${posting.jobPostingId || posting.jobReqId || '(missing ID)'} has no concrete Swiss city.`);
    }
    const { rawLoc, address } = resolvedLocation;
    const { city, postalCode, streetAddress, region } = address;
    const location = normalizeSpace(city);
    const canton = normalizeCantonCode(String(rawLoc.stateCode || '').replace(/^CH-/i, ''))
      || inferAnyCanton(location)
      || inferAnyCanton(`${location} ${region}`);
    if (!canton) {
      throw new Error(`Bucherer Dayforce Swiss requisition ${posting.jobPostingId || posting.jobReqId || '(missing ID)'} has no inferable canton for ${location}.`);
    }

    const culture = posting._cultureCode || DEFAULT_CULTURE;
    const jobPostingId = String(posting.jobPostingId || posting.jobReqId || '');
    const publicUrl = jobPostingId
      ? buchererJobUrl(jobPostingId, culture)
      : buchererListingUrl(culture);
    if (!jobPostingId) throw new Error(`Bucherer Dayforce Swiss requisition "${title}" has no stable jobPostingId/jobReqId.`);
    if (seenUrls.has(publicUrl)) throw new Error(`Bucherer Dayforce repeated requisition URL ${publicUrl}.`);
    seenUrls.add(publicUrl);

    const description = resolveDescription(posting.jobDescription);
    const sourceLang = detectLang(description, culture.slice(0, 2).toLowerCase());
    const jobSlug = slugify(`${title} bucherer ${location}`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
    const employmentType = detectEmploymentType(`${posting.typeOfEmployment?.label || ''} ${title}`);
    // Dayforce Posting Start Date is candidate availability, distinct from Job Start Date.
    const postingDates = sourcePostingDateFields(posting.postingStartTimestampUTC);

    const job = {
      // ── Required fields ──
      id: `${BUCHERER_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: BUCHERER_COMPANY_NAME,
      companyKey: BUCHERER_KEY,
      companyDomain: BUCHERER_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: description ? { [sourceLang]: description } : {},
      location,
      canton,
      url: publicUrl,
      source: 'Bucherer Dedicated Parser (Dayforce CandidatePortal)',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields (structured-data completeness, Non-Negotiable #3) ──
      addressLocality: city || location,
      addressRegion: region || canton,
      streetAddress: streetAddress || (/luzern|lucerne/i.test(location) ? HQ.streetAddress : ''),
      postalCode: postalCode || (/luzern|lucerne/i.test(location) ? HQ.postalCode : ''),
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: SECTOR,
      currency: 'CHF',
      featured: false,
      ...postingDates,
      applyUrl: publicUrl,
      jobReqId: posting.jobReqId || jobPostingId || null,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  if (jobs.length === 0 && postings.length > 0 && explicitlyForeignCount === postings.length) {
    return markAuthoritativeEmptySnapshot([], `Bucherer completed ${postings.length} postings and all locations explicitly declared non-CH countries`);
  }
  if (jobs.length === 0) throw new Error('Bucherer Dayforce returned no Swiss jobs without explicit foreign-only evidence.');
  return jobs;
}

/**
 * Fetch all Bucherer jobs (Switzerland only, all cantons).
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllBuchererJobs() {
  console.log(`🔍 Fetching ${BUCHERER_COMPANY_NAME} jobs`);
  console.log(`   Source: ${buchererListingUrl()} (cultures: ${BUCHERER_CULTURES.join(', ')})\n`);

  let snapshot;
  try {
    snapshot = await discoverAllJobPostings();
  } catch (err) {
    console.warn(`⚠️ Bucherer Dayforce fetch failed: ${err?.message || err}`);
    throw err;
  }

  const { postings, coverage } = snapshot;
  if (!coverage.complete) {
    const missing = coverage.missingCultures.length > 0
      ? `missing response: ${coverage.missingCultures.join(', ')}`
      : 'all cultures responded incompletely';
    console.warn(
      `⚠️ Bucherer Dayforce snapshot incomplete (${missing}); keeping the previous slice.`,
    );
    return attachFetchMetadata([], {
      discoveredCount: coverage.observedPostings,
      fetchOutcome: 'selector_miss',
    });
  }

  if (!postings || postings.length === 0) {
    if (coverage.allEmpty) {
      return markAuthoritativeEmptySnapshot(
        [],
        `Dayforce search returned maxCount=0 for every culture (${BUCHERER_CULTURES.join(', ')})`,
      );
    }
    console.warn('⚠️ No job listings returned.');
    return attachFetchMetadata([], {
      discoveredCount: 0,
      fetchOutcome: 'filtered_empty',
    });
  }

  console.log(`  📋 Listings found: ${postings.length}`);

  const jobs = parsePostings(postings);
  if (isAuthoritativeEmptySnapshot(jobs)) return jobs;

  console.log(`\n📋 Total ${BUCHERER_COMPANY_NAME} jobs discovered: ${jobs.length}`);
  return attachFetchMetadata(jobs, { discoveredCount: postings.length });
}
