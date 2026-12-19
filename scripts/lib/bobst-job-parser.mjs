#!/usr/bin/env node
/**
 * Bobst job parser — Fetcher and job builder.
 *
 * Source: https://careers.bobst.com/en (AEM landing) which embeds the public
 * Umantis (Abacus-Umantis) job board at:
 *   https://jobs.bobst.com/Jobs/All?DesignID=10008&lang=eng
 *
 * The Umantis listing is server-rendered HTML inside an `<iframe>` — selectors
 * are stable and there is no Cloudflare/Akamai protection (verified
 * 2026-05-10). We still drive it through `playwright-runtime.mjs` so we
 * inherit the project-wide retry / timeout / proxy / image-block hooks and
 * stay consistent with other Tier-3 marquee parsers.
 *
 * Pagination: `?tc1152481=p{n}` — 10 entries per page. A short page proves
 * the end. Exact-multiple catalogues end when an out-of-range page redirects
 * to p1; accept that only when the full p1 identity sequence repeats after
 * every preceding page was full. Other repeated or empty pages fail closed.
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllBobstJobs()   — Fetch and parse all jobs
 *   - isBobstJob()          — Match jobs belonging to this company
 *   - isTrustedDomain()     — Validate URLs belong to this company
 *   - slugify() / stripHtml() — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { detectLang, isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { resolveSourceBackedSwissGeography } from './prospector/location-evidence.mjs';
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { extractUmantisDetailContent, parseSwissDate } from './umantis-listing-common.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';

const DETAIL_USER_AGENT = process.env.JOBS_CRAWLER_USER_AGENT
  || 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

/**
 * Fetch the Umantis detail page for one Bobst vacancy and extract description prose.
 *
 * jobs.bobst.com is server-rendered HTML (verified 2026-05-19): the response body
 * contains the full description inside `<h2>` / `<p>` / `<li>` blocks. We reuse
 * the older-UI prose extractor from `umantis-listing-common.mjs` since the
 * customdatablock pattern is not present here. A failed request aborts the
 * snapshot instead of erasing this row's source description.
 */
async function fetchBobstDetail(detailUrl) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(detailUrl, {
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': DETAIL_USER_AGENT,
      },
      signal: controller.signal,
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${detailUrl}`);
    const html = await res.text();
    if (!html) throw new Error(`empty response from ${detailUrl}`);
    return extractUmantisDetailContent(html);
  } finally {
    clearTimeout(timer);
  }
}

/* ── Constants ─────────────────────────────────────────────── */

export const BOBST_KEY = 'bobst';
export const BOBST_COMPANY_NAME = 'Bobst';
export const BOBST_COMPANY_DOMAIN = 'bobst.com';

const CAREER_URL = 'https://careers.bobst.com/en';
// Umantis embed (the AEM page proxies this via iframe).
const UMANTIS_BASE = 'https://jobs.bobst.com';
const UMANTIS_LISTING_URL = `${UMANTIS_BASE}/Jobs/All?message=&DesignID=10008&lang=eng`;
const UMANTIS_TABLE_PARAM = 'tc1152481';

// Each <tr class="tableaslist_contentrow1|2"> is one vacancy. The single <td>
// inside groups several <span class="tableaslist_subtitle"> chunks each
// prefixed with a leading "|" — we tokenize on "|" to extract Type / Term /
// Department / Location, etc.
const ROW_SELECTOR = 'tr.tableaslist_contentrow1, tr.tableaslist_contentrow2';
const TITLE_LINK_SELECTOR = 'a.HSTableLinkSubTitle';

const PAGE_LIMIT = 30; // Hard cap on pagination loops (~300 jobs)
const PAGE_SIZE = 10;
const ACTION_DELAY_MS = 1_500;

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Bobst.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isBobstJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === BOBST_KEY ||
    key.startsWith('bobst') ||
    company.includes('bobst') ||
    url.includes('bobst.com')
  );
}

/**
 * Validate that a URL belongs to Bobst's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'bobst.com' || host.endsWith('.bobst.com');
  } catch {
    return false;
  }
}

/* ── Location ──────────────────────────────────────────────── */

const SWISS_COUNTRY_LABEL_RE = /^(?:switzerland|schweiz|suisse|svizzera|svizra)$/i;

// Bobst Swiss sites whose locality name the federal register shares with
// another canton: `Mex` is a municipality in Vaud AND in Valais, so the
// gazetteer (correctly) refuses to pick one. The Umantis row names the site,
// not the canton; the Bobst plant there is Bobst Mex SA, canton Vaud. This is
// a lookup of the locality the SOURCE published, never a substitute for a
// missing or foreign one.
const BOBST_SWISS_SITE_CANTONS = new Map([['mex', 'VD']]);

/**
 * Swiss geography of a Umantis location cell, or `null`.
 *
 * The board is Bobst's global one: a cell reads `Country (City)` —
 * `Switzerland (Mex)`, `Switzerland (Grenchen)`, but also
 * `Italy (San Giorgio Monferrato)`, `USA (Parsippany)`, `India (Pune)`. The
 * legacy scaffold stamped every cell it could not resolve with the HQ
 * (`|| 'Mex'`, `|| 'VD'`), so 22 foreign vacancies went out as Vaud rows
 * (issue 9842). A foreign country or foreign locality returns `null`; an
 * unclassified cell is not treated as an exclusion by the snapshot builder.
 *
 * @param {string} rawLocation
 * @returns {{ location: string, canton: string } | null}
 */
export function resolveBobstSwissGeography(rawLocation = '') {
  const location = normalizeSpace(rawLocation);
  if (!location) return null;
  const cell = location.match(/^([^()]+?)\s*\(([^()]+)\)$/);
  const country = cell ? normalizeSpace(cell[1]) : '';
  const city = cell ? normalizeSpace(cell[2]) : location;
  if (country && !SWISS_COUNTRY_LABEL_RE.test(country)) return null;
  if (!city || isLocationExplicitlyForeign(city)) return null;
  const siteCanton = BOBST_SWISS_SITE_CANTONS.get(normalize(city));
  if (siteCanton) return { location, canton: siteCanton };
  const geography = resolveSourceBackedSwissGeography(city);
  return geography ? { location, canton: geography.canton } : null;
}

function isBobstLocationExplicitlyForeign(rawLocation = '') {
  const location = normalizeSpace(rawLocation);
  const cell = location.match(/^([^()]+?)\s*\(([^()]+)\)$/);
  return isLocationExplicitlyForeign(cell ? cell[1] : location);
}

/* ── Category Detection ────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(ingegner|engineer|entwickl)/.test(t)) return 'Ingegneria';
  if (/\b(techni|tecnic|mecanic|elektr|install)/.test(t)) return 'Tecnica';
  if (/\b(admin|segret|contab|buchhalt|account)/.test(t)) return 'Amministrazione';
  if (/\b(vendita|sales|verkauf|commerce)/.test(t)) return 'Commerciale';
  if (/\b(logist|magazz|lager|warehouse)/.test(t)) return 'Logistica';
  if (/\b(produz|operat|operator|manufactur)/.test(t)) return 'Produzione';
  if (/\b(qualit|qa|qc|quality)/.test(t)) return 'Qualità';
  if (/\b(it|software|develop|programm)/.test(t)) return 'IT';
  if (/\b(hr|human|risorse|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
  if (/\b(finanz|finance|financ)/.test(t)) return 'Finanza';
  if (/\b(legal|giurid|recht)/.test(t)) return 'Legale';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(text = '') {
  const t = normalize(text);
  if (/\b(part.?time|teilzeit|tempo parziale|temps partiel)/.test(t)) return 'PART_TIME';
  if (/\b(full.?time|vollzeit|tempo pieno|temps plein)/.test(t)) return 'FULL_TIME';
  return 'OTHER';
}

/* ── Umantis URL helpers ───────────────────────────────────── */

/**
 * Build the Umantis pagination URL for page index `n` (1-based).
 *
 * @param {number} n 1-based page number.
 * @returns {string}
 */
function buildPageUrl(n) {
  const url = new URL(UMANTIS_LISTING_URL);
  url.searchParams.set(UMANTIS_TABLE_PARAM, `p${n}`);
  return url.toString();
}

function getUmantisPageValue(url = '') {
  try {
    return new URL(url).searchParams.get(UMANTIS_TABLE_PARAM);
  } catch {
    return null;
  }
}

/**
 * Resolve a Umantis Description href to an absolute URL on jobs.bobst.com.
 *
 * @param {string} href
 * @returns {string}
 */
function resolveApplyUrl(href = '') {
  if (!href) return UMANTIS_LISTING_URL;
  if (/^https?:\/\//i.test(href)) return href;
  try {
    return new URL(href, UMANTIS_BASE).toString();
  } catch {
    return UMANTIS_LISTING_URL;
  }
}

/**
 * Parse the Umantis row's "<td>" cell text (with `|`-separated subtitle spans)
 * into a {location, employmentType, department} bag. Every field is optional.
 *
 * @param {string} cellText The full normalized text of the row's `<td>`.
 * @param {string} title The already-extracted vacancy title (used to strip).
 */
function parseRowMetadata(cellText, title) {
  const out = {
    location: '',
    employmentType: '',
    department: '',
    contractTerm: '',
    postedDate: '',
  };

  if (!cellText) return out;

  // Strip the title chunk to leave the metadata.
  let rest = cellText;
  if (title) {
    const idx = rest.indexOf(title);
    if (idx >= 0) rest = rest.slice(idx + title.length);
  }

  // Posted date — "Online since: dd.mm.yyyy" appears before the title.
  const onlineSince = cellText.match(/Online since:\s*(\d{1,2}\.\d{1,2}\.\d{4})(?=\s|\||$)/i);
  if (onlineSince) out.postedDate = onlineSince[1];

  const segments = rest
    .split('|')
    .map((s) => normalizeSpace(s))
    .filter(Boolean);

  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (lower.startsWith('type:')) {
      out.employmentType = normalizeSpace(seg.slice(5));
    } else if (lower.startsWith('term of employment:')) {
      out.contractTerm = normalizeSpace(seg.slice('term of employment:'.length));
    } else if (lower.startsWith('department:')) {
      out.department = normalizeSpace(seg.slice('department:'.length));
    } else if (lower.startsWith('starting as:')) {
      // ignored, but skip so it does not get classed as a location
    } else if (
      // Location is the only segment with no "key:" prefix and looks like a place.
      !seg.includes(':') &&
      seg.length >= 3 &&
      seg.length <= 80 &&
      !out.location
    ) {
      out.location = seg;
    }
  }
  return out;
}

/**
 * Default Playwright runtime factory — re-exposed so tests can swap it for
 * a stubbed runtime via the `_runtime` option without touching the call site.
 */
async function defaultRuntimeFactory() {
  return import('./ats-clients/playwright-runtime.mjs');
}

/** Pause helper — kept module-local so tests can shorten it via `_sleepMs`. */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Read the Umantis listing rows out of the currently-loaded page.
 *
 * @param {import('playwright').Page} page
 * @returns {Promise<Array<{title:string,href:string,cellText:string}>>}
 */
async function extractRows(page) {
  return page.$$eval(
    ROW_SELECTOR,
    /* eslint-disable-next-line no-undef */
    (rows, opts) => {
      const titleSel = opts.titleLinkSelector;
      return rows.map((row) => {
        const link = row.querySelector(titleSel);
        const title = (link?.textContent || '').trim();
        const href = link?.getAttribute('href') || '';
        const cellText = (row.textContent || '').replace(/\s+/g, ' ').trim();
        return { title, href, cellText };
      });
    },
    { titleLinkSelector: TITLE_LINK_SELECTOR },
  );
}

/**
 * Drive the Umantis paginated listing with Playwright and return raw rows.
 * Listing failures abort so the larger crawler cannot publish a prefix.
 *
 * @param {object} [options]
 * @param {() => Promise<unknown>} [options._runtime] Test seam — replace the
 *   runtime module factory with a stub.
 * @param {number} [options._sleepMs] Test seam — override the inter-action delay.
 * @returns {Promise<Array<{
 *   title: string,
 *   location: string,
 *   url: string,
 *   postedDate: string,
 *   employmentType: string,
 *   department: string,
 *   contractTerm: string,
 * }>>}
 */
async function fetchJobListings(options = {}) {
  const runtimeFactory = options._runtime || defaultRuntimeFactory;
  const sleepMs =
    typeof options._sleepMs === 'number' ? options._sleepMs : ACTION_DELAY_MS;

  let runtime;
  try {
    runtime = await runtimeFactory();
  } catch (err) {
    throw new Error('Bobst could not load the Playwright runtime', { cause: err });
  }

  const {
    createBrowser,
    createPoliteContext,
    fetchWithRateLimit,
    closeAll,
    AntiBotBlockError,
    NavigationTimeout,
    BrowserLaunchError,
  } = runtime;

  console.log(`   Fetching from: ${UMANTIS_LISTING_URL}`);

  let browser = null;
  try {
    browser = await createBrowser();
    const context = await createPoliteContext(browser);

    const seenIds = new Set();
    const out = [];
    let firstPageIds = [];
    let complete = false;

    for (let pageIdx = 1; pageIdx <= PAGE_LIMIT; pageIdx++) {
      const url = buildPageUrl(pageIdx);
      const page = await fetchWithRateLimit(context, url);

      try {
        await page.waitForSelector(ROW_SELECTOR, { timeout: 15_000 });
      } catch (err) {
        await page.close().catch(() => undefined);
        throw new Error(`Bobst Umantis rows did not render on page ${pageIdx}`, { cause: err });
      }

      const resolvedPageUrl = typeof page.url === 'function' ? page.url() : '';
      const rows = await extractRows(page);
      await page.close().catch(() => undefined);

      if (rows.length === 0) throw new Error(`Bobst Umantis page ${pageIdx} contains no recognized vacancy rows`);
      if (rows.length > PAGE_SIZE) throw new Error(`Bobst Umantis page ${pageIdx} exceeded its ${PAGE_SIZE}-row page size`);
      for (const row of rows) {
        if (!row.title || row.title.length < 3 || !row.href) {
          throw new Error(`Bobst Umantis page ${pageIdx} contains a malformed vacancy row`);
        }
      }

      const pageIds = rows.map((row) => {
        const idMatch = row.href.match(/\/Vacancies\/(\d+)\//);
        if (!idMatch) throw new Error(`Bobst Umantis row has no stable numeric vacancy ID: ${row.href}`);
        return idMatch[1];
      });

      if (pageIdx === 1) {
        firstPageIds = pageIds;
      } else {
        const repeatedFirstPage = pageIds.length === firstPageIds.length
          && pageIds.every((id, index) => id === firstPageIds[index]);
        const redirectedToFirstPage = getUmantisPageValue(url) !== 'p1'
          && getUmantisPageValue(resolvedPageUrl) === 'p1';
        const previousPagesWereFull = out.length === (pageIdx - 1) * PAGE_SIZE;
        if (repeatedFirstPage && redirectedToFirstPage && previousPagesWereFull) {
          complete = true;
          break;
        }
        if (pageIds.some((id) => seenIds.has(id))) {
          throw new Error(`Bobst Umantis page ${pageIdx} repeated vacancy identities without a verified p1 redirect`);
        }
      }

      let newRowsThisPage = 0;
      for (const [rowIndex, row] of rows.entries()) {
        const vacancyId = pageIds[rowIndex];
        if (seenIds.has(vacancyId)) throw new Error(`Bobst Umantis pagination repeated vacancy ID ${vacancyId}`);
        seenIds.add(vacancyId);
        newRowsThisPage += 1;

        const meta = parseRowMetadata(row.cellText, row.title);
        out.push({
          title: row.title,
          location: meta.location,
          url: resolveApplyUrl(row.href),
          postedDate: meta.postedDate,
          employmentType: meta.employmentType,
          department: meta.department,
          contractTerm: meta.contractTerm,
        });

      }

      if (newRowsThisPage !== rows.length) throw new Error(`Bobst Umantis page ${pageIdx} did not reconcile all listing rows`);
      if (rows.length < PAGE_SIZE) {
        complete = true;
        break;
      }

      if (sleepMs > 0) await sleep(sleepMs);
    }

    if (!complete) throw new Error(`Bobst Umantis pagination exceeded its ${PAGE_LIMIT}-page safety cap`);

    console.log(`   ✅ Bobst Umantis returned ${out.length} unique vacancies.`);
    return out;
  } catch (err) {
    if (AntiBotBlockError && err instanceof AntiBotBlockError) {
      throw new Error(`Bobst listing was blocked by anti-bot protection (status=${err.status})`, { cause: err });
    }
    if (NavigationTimeout && err instanceof NavigationTimeout) {
      throw new Error(`Bobst listing navigation timed out for ${err.url || UMANTIS_LISTING_URL}`, { cause: err });
    }
    if (BrowserLaunchError && err instanceof BrowserLaunchError) {
      throw new Error('Bobst browser launch failed', { cause: err });
    }
    throw err;
  } finally {
    if (browser) {
      await closeAll(browser);
    }
  }
}

// Internal export for test injection — not part of the public crawler contract.
export const __testables = {
  fetchJobListings,
  resolveApplyUrl,
  buildPageUrl,
  parseRowMetadata,
  resolveBobstSwissGeography,
  UMANTIS_LISTING_URL,
  UMANTIS_BASE,
  ROW_SELECTOR,
  TITLE_LINK_SELECTOR,
};

/**
 * Fetch all Bobst jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 *
 * @param {object} [options]
 * @param {() => Promise<unknown>} [options._runtime] Test seam — Playwright runtime factory.
 * @param {number} [options._sleepMs] Test seam — inter-action delay.
 */
export async function fetchAllBobstJobs(options = {}) {
  console.log(`🔍 Fetching Bobst jobs`);
  console.log(`   Source: ${UMANTIS_LISTING_URL}\n`);

  const listings = await fetchJobListings(options);
  if (!listings || listings.length === 0) {
    throw new Error('Bobst Umantis listing returned no jobs without authoritative empty-state proof');
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  let explicitlyForeignCount = 0;
  for (const listing of listings) {
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) throw new Error(`Bobst listing row ${listing.url || '(unknown)'} has no usable title`);

    const geography = resolveBobstSwissGeography(listing.location);
    if (!geography) {
      if (isBobstLocationExplicitlyForeign(listing.location)) {
        explicitlyForeignCount += 1;
        continue;
      }
      throw new Error(`Bobst Umantis row ${listing.url || '(missing URL)'} has no verifiable Swiss or explicit foreign location: ${listing.location || '(empty)'}.`);
    }
    const { location, canton } = geography;
    const publicUrl = listing.url || UMANTIS_LISTING_URL;

    // Fetch detail page for prose — listing rows ship only metadata.
    // Without this, every Bobst job ends up `ultra_thin` (~30 chars).
    let descriptionText = '';
    if (/\/Vacancies\/\d+\//.test(publicUrl)) {
      descriptionText = await fetchBobstDetail(publicUrl);
      await new Promise((r) => setTimeout(r, 250)); // rate-limit detail fetches
    }
    // Only the source's own text is published (issue 5253). A detail page
    // that was not read or holds no body is not described from the listing
    // row (department, type, term) plus company prose: the job stays out of
    // this run, so the standard pipeline keeps the body stored from the
    // source under its miss grace, and a job never read is not published.
    if (!meetsSourceBodyFloor(descriptionText)) {
      throw new Error(`Bobst Swiss vacancy ${listing.url} has no usable source detail body.`);
    }

    const sourceLang = detectLang(descriptionText, 'en');
    const jobSlug = slugify(`${title} bobst ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `bobst-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: BOBST_COMPANY_NAME,
      companyKey: BOBST_KEY,
      companyDomain: BOBST_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      // Newly-discovered jobs ship with source-locale-only fields. The shared
      // AI-localization step clears this flag when it fills the remaining 3
      // locales; if it can't, `translate-pending.yml` picks it up out-of-band.
      needsRetranslation: true,
      location,
      canton,
      url: publicUrl,
      source: 'Bobst Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: location,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: 'full-time',
      employmentType: detectEmploymentType(listing.employmentType || title),
      experienceLevel: detectExperienceLevel(title),
      sector: 'Industria', // Industrial packaging machinery / printing equipment
      currency: 'CHF',
      featured: false,
      ...sourcePostingDateFields(parseSwissDate(listing.postedDate)),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
      department: listing.department || undefined,
    };

    jobs.push(job);
    await new Promise((r) => setTimeout(r, 100)); // Rate limiting
  }

  console.log(`\n📋 Total Bobst jobs discovered: ${jobs.length}`);
  if (jobs.length === 0 && explicitlyForeignCount === listings.length) {
    return markAuthoritativeEmptySnapshot([], `Bobst completed ${listings.length} global rows and every location explicitly declared a foreign country`);
  }
  return jobs;
}

// Re-export CAREER_URL for the workflow runner banner.
export { CAREER_URL };
