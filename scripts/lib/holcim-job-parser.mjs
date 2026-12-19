#!/usr/bin/env node
/**
 * Holcim Group job parser — Fetcher and job builder.
 *
 * Source: https://careers.holcimgroup.com/search/
 *
 * ISSUE #3797 FALSE-NEGATIVE FIX: the previous parser pointed the shared
 * `successfactors-client.mjs` at `career2.successfactors.eu/career?company=
 * holcimgrou` — the classic SAP UI5 "Recruiting Marketing" search widget.
 * That page's listing index is populated by an `AjaxService`/`ASProxy` call
 * gated behind a per-session CSRF-style token (`_s.crb`, tied to the page's
 * own `jsessionid`) — genuinely not fetchable without executing the page's
 * JS, which is exactly why the shared client's `html-career` branch bails
 * out with "listing index requires Playwright" and the crawler always
 * returned 0 jobs.
 *
 * However, Holcim's OWN public-facing career site (`careers.holcimgroup.com`)
 * is a DIFFERENT, newer SAP SuccessFactors "Career Site Builder" tenant that
 * (unlike Oerlikon's CSB tenant) still fully server-renders its search
 * results — `careers.holcimgroup.com/search/?locationsearch=Switzerland`
 * returns "Showing 1 to 25 of 34 Jobs" directly in the raw HTML (34 exactly
 * matches the evidence), no Playwright needed at all. The `locationsearch`
 * query param does a genuine server-side filter (confirmed: unfiltered
 * `/search/` reports 410 jobs; `Switzerland`-filtered reports 34).
 *
 * Listing markup is a newer "tile" skin of the Jobs2Web family: each job is
 * rendered 3x (desktop/tablet/mobile responsive variants), so results must
 * be de-duplicated by URL. Location lives in a single field per tile
 * (labelled "Other Locations" in the DOM, but it is in fact the job's own
 * location — this tenant has no separate primary-location field):
 *   <a class="jobTitle-link" href="/job/{slug}/">​{title}</a>
 *   ...-multilocation-value">{City}[, {Canton}], {CountryCode}, {Postal}</div>
 * Pagination via `&startrow=N` (25 rows/page), same as Benteler/Constellium.
 *
 * Detail pages carry schema.org microdata (`itemprop="streetAddress"
 * content="{City}, CH, {Postal}"`, `itemprop="datePosted"`) plus a
 * `<span class="jobdescription">...</span>` description block. The block is
 * extracted by scanning to its own balanced closing `</span>` — the earlier
 * "slice up to `<p id="job-location">`" pattern (borrowed from Benteler/
 * Constellium) broke silently when this tenant reordered its detail template
 * so that the `job-location` marker now renders BEFORE the description span:
 * `descEnd > descStart` failed on every job and the crawler shipped 28/31
 * thin stub descriptions (issue #3836).
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllHolcimJobs()  — Fetch and parse all jobs
 *   - isHolcimJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { successFactorsPostingDateFields } from './ats-clients/successfactors-client.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml, fetchHtml } from './crawler-template.mjs';
import { inferAnyCanton, normalizeCantonCode } from './target-swiss-locations.mjs';
import { isSuccessFactorsWidgetText, sanitizeSuccessFactorsField } from './successfactors-jobs2web-widget-guard.mjs';
import { isAuthoritativeEmptySnapshot, markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const HOLCIM_KEY = 'holcim';
export const HOLCIM_COMPANY_NAME = 'Holcim Group';
export const HOLCIM_COMPANY_DOMAIN = 'holcim.com';

const CAREER_HOST = 'careers.holcimgroup.com';
const CAREER_URL = `https://${CAREER_HOST}/search/?locationsearch=Switzerland&locale=en_US`;
const PAGE_SIZE = 25;
const MAX_PAGES = 20; // safety cap (500 rows) — real board is ~34 CH jobs

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Holcim Group.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isHolcimJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === HOLCIM_KEY ||
    key.startsWith('holcim') ||
    company.includes('holcim') ||
    url.includes('holcim.com') ||
    url.includes('holcimgroup.com')
  );
}

/**
 * Validate that a URL belongs to Holcim Group's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'holcim.com' ||
      host.endsWith('.holcim.com') ||
      host === 'careers.holcimgroup.com' ||
      host.endsWith('.holcimgroup.com')
    );
  } catch {
    return false;
  }
}

/**
 * Parse the "{City}[, {Canton}], {CountryCode}, {Postal}" location string
 * this tenant returns (e.g. "Zug, CH, 6300" or "Oberdorf, NW, CH, 6370").
 * Country-code-first, same collision-safe pattern used for Benteler/
 * Constellium: canton codes are NOT globally unique (e.g. Swiss "NW" =
 * Nidwalden vs. German "NW" = Nordrhein-Westfalen), so only trust an
 * explicit trailing country token, never a bare canton-looking token alone.
 */
function parseHolcimLocation(raw = '') {
  // Strip soft hyphens (U+00AD) — seen glued onto a postal code in at
  // least one real listing ("Zurich, CH, CH-­8050"), which otherwise
  // breaks a naive "is the last token purely numeric" postal-code check.
  const cleaned = String(raw || '').replace(/­/g, '');
  const parts = cleaned.split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return { city: '', canton: '', country: '' };
  const city = parts[0];
  const tail = parts.slice(1);
  const last = tail[tail.length - 1] || '';

  // Country: look for an exact "CH" token anywhere after the city (position
  // varies: "City, CH, Postal" vs "City, Canton, CH, Postal"), plus a guard
  // for the postal-token-absorbed-country case above ("CH-8050").
  const country = tail.some((p) => /^CH$/i.test(p)) || /^CH-/i.test(last) ? 'CH' : '';

  // Canton: only trust a genuine 2-letter Swiss canton CODE (never a full
  // canton NAME like "St. Gallen" or a misspelled one like "Shaffhausen" —
  // both seen on this tenant — and never the "CH" token itself). Anything
  // else is left for inferAnyCanton(city) to resolve by city name.
  const middle = tail.slice(0, -1);
  // Validate against the real 26-canton registry — a well-formed-but-wrong
  // 2-letter token in the address must not be trusted verbatim (AGENTS.md #6
  // sibling class shared with ghol/stadler-rail/spitex-ch/breitling).
  const explicitCanton = middle.map((p) => normalizeCantonCode(p)).find(Boolean) || '';

  return { city, canton: explicitCanton, country };
}

/**
 * Read the vacancy location from the detail page's own location token.
 *
 * The search board can expose a different location for a multi-site vacancy
 * between refreshes. The detail template has a narrower, vacancy-scoped
 * `#job-location .jobGeoLocation` field, so it is the authoritative value
 * when it is present. Generic `.location`/footer text is deliberately ignored.
 * Distinct values are retained so callers can fail closed on an ambiguous
 * detail page instead of choosing the first match.
 *
 * @param {string} html
 * @returns {string[]}
 */
export function extractJobLocationTexts(html = '') {
  const values = [];
  const seen = new Set();
  const locationScopeRx = /<p\b(?=[^>]*\bid\s*=\s*["']job-location["'])[^>]*>([\s\S]*?)<\/p\s*>/gi;
  let scopeMatch;
  while ((scopeMatch = locationScopeRx.exec(String(html || ''))) !== null) {
    const scope = scopeMatch[1] || '';
    const geoRx = /<span\b([^>]*)>([\s\S]*?)<\/span\s*>/gi;
    let geoMatch;
    while ((geoMatch = geoRx.exec(scope)) !== null) {
      const classValue = /\bclass\s*=\s*["']([^"']*)["']/i.exec(geoMatch[1] || '')?.[1] || '';
      if (!classValue.split(/\s+/).some((token) => token.toLowerCase() === 'jobgeolocation')) continue;
      const value = normalizeSpace(stripHtml(geoMatch[2] || ''));
      if (!value || seen.has(value)) continue;
      seen.add(value);
      values.push(value);
    }
  }
  return values;
}

/**
 * Resolve Holcim's publication location without a generic-city fallback.
 * A single detail-page value wins over the volatile search-card value. More
 * than one distinct detail value is ambiguous and must remain unresolved.
 */
export function resolveHolcimLocation(listingLocationText = '', detailLocationTexts = []) {
  const detailValues = [...new Set(
    (Array.isArray(detailLocationTexts) ? detailLocationTexts : [])
      .map((value) => normalizeSpace(value))
      .filter(Boolean),
  )];
  if (detailValues.length > 1) {
    return { city: '', canton: '', country: '', source: 'ambiguous-detail' };
  }
  if (detailValues.length === 1) {
    const detail = parseHolcimLocation(detailValues[0]);
    if (detail.city) return { ...detail, source: 'detail' };
  }
  const listing = parseHolcimLocation(listingLocationText);
  if (listing.city) return { ...listing, source: 'listing' };
  return { city: '', canton: '', country: '', source: 'unknown' };
}

/* ── Category Detection ────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(ingegner|engineer|entwickl)/.test(t)) return 'Ingegneria';
  if (/\b(techni|tecnic|mecanic|elektr|install|installateur)/.test(t)) return 'Tecnica';
  if (/\b(admin|segret|contab|buchhalt|account)/.test(t)) return 'Amministrazione';
  if (/\b(vendita|sales|verkauf|commerce)/.test(t)) return 'Commerciale';
  if (/\b(logist|magazz|lager|warehouse|chauffeur|lastwagenführer|matros)/.test(t)) return 'Logistica';
  if (/\b(produz|operat|operator|manufactur|baumaschin|betriebsstoff)/.test(t)) return 'Produzione';
  if (/\b(qualit|qa|qc|quality)/.test(t)) return 'Qualità';
  if (/\b(it|software|develop|programm)/.test(t)) return 'IT';
  if (/\b(hr|human|risorse|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
  if (/\b(finanz|finance|financ|debitoren|cash)/.test(t)) return 'Finanza';
  if (/\b(legal|giurid|recht)/.test(t)) return 'Legale';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab|manager)/.test(t)) return 'senior';
  return 'mid';
}

/**
 * Holcim titles commonly carry a workload-percentage suffix
 * (e.g. "80-100%", "60-70%") rather than a plain part-time/full-time label.
 */
function detectEmploymentType(title = '') {
  const pctMatch = title.match(/\((\d{1,3})\s*(?:-\s*(\d{1,3})\s*)?%\)|(\d{1,3})\s*(?:-\s*(\d{1,3})\s*)?%/);
  if (pctMatch) {
    const nums = [pctMatch[1], pctMatch[2], pctMatch[3], pctMatch[4]].filter(Boolean).map(Number);
    if (nums.length && Math.max(...nums) < 100) return 'PART_TIME';
    if (nums.length) return 'FULL_TIME';
  }
  const t = normalize(title);
  if (/\b(part.?time|teilzeit|tempo parziale|temps partiel)/.test(t)) return 'PART_TIME';
  if (/\b(full.?time|vollzeit|tempo pieno|temps plein)/.test(t)) return 'FULL_TIME';
  return 'OTHER';
}

/* ── Fetch + Parse (Jobs2Web "tile" search + detail pages) ───── */

/**
 * Parse one search-results page: extract unique job tiles (each tile is
 * rendered 3x for responsive breakpoints, so de-dupe by href) plus the
 * "Showing X to Y of Z Jobs" total for pagination bookkeeping.
 */
export function parseSearchPage(html = '') {
  // Collect every tile-link occurrence (each job tile is rendered up to 3x
  // for responsive breakpoints) and every location block WITH their byte
  // offsets, then attribute by DOCUMENT POSITION: a tile's location is the
  // first "-multilocation-value" block that appears after that tile and
  // before the next tile. This makes no assumption about a fixed/uniform
  // render ratio between location blocks and tiles (the previous
  // `locs[i * floor(locs/rows)]` indexing silently misattributed every
  // location as soon as one job rendered a different number of location
  // blocks — e.g. a genuinely multi-location posting).
  const tileHits = [];
  const tileRx = /class="jobTitle-link[^"]*"[^>]*href="([^"]+)"[^>]*>\s*([^<]*?)\s*</g;
  let m;
  while ((m = tileRx.exec(html)) !== null) {
    tileHits.push({ href: m[1], title: normalizeSpace(m[2]), index: m.index });
  }

  const locHits = [];
  const locRx = /-multilocation-value">([^<]*)/g;
  let lm;
  while ((lm = locRx.exec(html)) !== null) {
    locHits.push({ text: normalizeSpace(lm[1]), index: lm.index });
  }

  const rows = [];
  const byHref = new Map();
  let locPtr = 0;
  for (let t = 0; t < tileHits.length; t += 1) {
    const tile = tileHits[t];
    const nextTileIndex = t + 1 < tileHits.length ? tileHits[t + 1].index : Infinity;
    // Advance to the first location block at/after this tile...
    while (locPtr < locHits.length && locHits[locPtr].index < tile.index) locPtr += 1;
    // ...and only claim it if it belongs to THIS tile (before the next one).
    const locationText = (locPtr < locHits.length && locHits[locPtr].index < nextTileIndex)
      ? locHits[locPtr].text
      : '';

    const existing = byHref.get(tile.href);
    if (existing) {
      // Duplicate responsive copy of an already-seen tile: use it only to
      // backfill a location the first copy was missing.
      if (!existing.locationText && locationText) existing.locationText = locationText;
      continue;
    }
    const row = { href: tile.href, title: tile.title, locationText };
    byHref.set(tile.href, row);
    rows.push(row);
  }

  const rowsWithoutLocation = rows.filter((r) => !r.locationText).length;
  if (rows.length > 0 && rowsWithoutLocation > 0) {
    console.warn(`⚠️ Holcim search page: ${rowsWithoutLocation}/${rows.length} job tiles have no adjacent location block — page markup may have drifted.`);
  }

  const totalMatch = html.match(/Showing\s+\d+\s+to\s+\d+\s+of\s+(\d+)\s+Jobs/i);
  const total = totalMatch ? Number(totalMatch[1]) : null;

  return { rows, total };
}

/**
 * Fetch every page of the Switzerland-filtered search results.
 */
async function listSwissJobs() {
  const allRows = [];
  const seenHrefs = new Set();
  let expectedTotal = null;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const startrow = page * PAGE_SIZE;
    const pageUrl = startrow === 0 ? CAREER_URL : `${CAREER_URL}&startrow=${startrow}`;
    let html;
    try {
      html = await fetchHtml(pageUrl, { timeoutMs: 20000 });
    } catch (err) {
      console.warn(`⚠️ Failed to fetch Holcim search page at page=${page}: ${err.message}`);
      // A transport/server failure is not an empty listing. Let the standard
      // crawler pipeline preserve the previous slice and record the real
      // connection-level/HTTP failure instead of publishing no-jobs-parsed.
      throw err;
    }
    const { rows, total } = parseSearchPage(html);
    if (total === null) {
      throw new Error(`Holcim Jobs2Web listing at startrow=${startrow} has no source-declared total`);
    }
    if (expectedTotal !== null && expectedTotal !== total) {
      throw new Error(`Holcim Jobs2Web total changed between pages (${expectedTotal} → ${total})`);
    }
    expectedTotal = total;
    if (page === 0 && total === 0 && rows.length === 0) {
      return markAuthoritativeEmptySnapshot([], 'Holcim Jobs2Web search page declares zero results');
    }
    if (rows.length === 0) {
      throw new Error(`Holcim Jobs2Web returned an unverified empty page at startrow=${startrow} after ${allRows.length} of ${expectedTotal} rows`);
    }
    for (const row of rows) {
      if (seenHrefs.has(row.href)) {
        throw new Error(`Holcim Jobs2Web repeated listing URL ${row.href} before completing pagination`);
      }
      seenHrefs.add(row.href);
    }
    allRows.push(...rows);
    if (allRows.length > expectedTotal) {
      throw new Error(`Holcim Jobs2Web returned ${allRows.length} rows, above its declared total ${expectedTotal}`);
    }
    if (allRows.length === expectedTotal) break;
    if (rows.length < PAGE_SIZE) {
      throw new Error(`Holcim Jobs2Web ended after ${allRows.length} of ${expectedTotal} declared rows`);
    }
    if (page === MAX_PAGES - 1) {
      throw new Error(`Holcim Jobs2Web pagination safety cap reached after ${MAX_PAGES} pages with ${allRows.length} of ${expectedTotal} rows`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  console.log(`  🎯 Swiss-filtered jobs found: ${allRows.length}`);
  return allRows;
}

/**
 * Extract the `<span class="jobdescription">...</span>` block by scanning
 * for its own balanced closing `</span>`.
 *
 * ISSUE #3836: the previous implementation sliced from the span's start up
 * to the `<p id="job-location"` marker, assuming the marker always FOLLOWS
 * the description (the Benteler/Constellium layout). This tenant's detail
 * template now renders the job-location paragraph BEFORE the description
 * span, so `descEnd > descStart` was false on every job and the extraction
 * silently returned '' — every description fell back to the thin
 * "{title} — Holcim Group a {city}." stub. Scanning to the span's own
 * balanced close is order-independent and survives either layout.
 *
 * Exported for tests.
 */
export function extractJobDescriptionHtml(html = '') {
  const startMarker = '<span class="jobdescription">';
  const start = html.indexOf(startMarker);
  if (start === -1) return '';
  const from = start + startMarker.length;

  // Balanced scan: the description body may itself contain nested <span>s
  // (inline styling), so count opens/closes until this span's own close.
  const tokenRx = /<span\b[^>]*>|<\/span\s*>/gi;
  tokenRx.lastIndex = from;
  let depth = 1;
  let tok;
  while ((tok = tokenRx.exec(html)) !== null) {
    depth += tok[0][1] === '/' ? -1 : 1;
    if (depth === 0) return html.slice(from, tok.index);
  }

  // Unbalanced markup — fall back to the legacy end marker when it appears
  // AFTER the span (old layout), else take a bounded slice.
  const legacyEnd = html.indexOf('<p id="job-location"', from);
  return html.slice(from, legacyEnd !== -1 ? legacyEnd : from + 20000);
}

/**
 * Fetch and parse a job detail page for its description + posted date.
 */
async function fetchJobDetail(detailUrl) {
  let html;
  try {
    html = await fetchHtml(detailUrl, { timeoutMs: 20000 });
  } catch (err) {
    console.warn(`⚠️ Detail fetch failed for ${detailUrl}: ${err.message}`);
    return null;
  }

  const descriptionHtml = extractJobDescriptionHtml(html);
  if (!descriptionHtml) {
    console.warn(`⚠️ No jobdescription block found on ${detailUrl} — detail markup may have drifted.`);
  }

  const dateM = html.match(/itemprop="datePosted"\s+content="([^"]+)"/);
  return {
    descriptionHtml,
    locationTexts: extractJobLocationTexts(html),
    ...successFactorsPostingDateFields(dateM?.[1] || ''),
  };
}

/**
 * Fetch all Holcim Group jobs (Switzerland-filtered via the search page's
 * own `locationsearch` server-side filter).
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllHolcimJobs() {
  console.log(`🔍 Fetching ${HOLCIM_COMPANY_NAME} jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await listSwissJobs();
  if (isAuthoritativeEmptySnapshot(listings)) return listings;
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No Holcim Group job listings found.');
    return [];
  }

  const jobs = [];
  for (const listing of listings) {
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) continue;
    // A row whose anchor text IS the j2w page chrome (cookie-consent widget,
    // keyword-search box, job-alert box) is not a posting — discard the row
    // rather than clean the text, since a cleaned-out title would ship the
    // consent widget's body under a blank/undefined heading (#3797 sibling).
    if (isSuccessFactorsWidgetText(title)) continue;

    const publicUrl = new URL(listing.href, `https://${CAREER_HOST}/`).toString();
    console.log(`  📄 Fetching detail: ${title}`);
    const detail = await fetchJobDetail(publicUrl);

    // Server-side `locationsearch=Switzerland` already filters the board, so
    // the listing is a valid fallback when the detail page has no scoped
    // location. When the detail exposes one, resolveHolcimLocation() uses it
    // instead: the same URL has been served with different search-card
    // locations across refreshes, while the detail field is vacancy-scoped.
    const resolvedLocation = resolveHolcimLocation(
      listing.locationText || '',
      detail?.locationTexts || [],
    );
    if (!resolvedLocation.city) {
      throw new Error(
        `Holcim vacancy has no unambiguous source location: ${publicUrl}`,
      );
    }
    const location = resolvedLocation.city;
    const canton = resolvedLocation.canton || inferAnyCanton(location);
    if (!canton) {
      throw new Error(
        `Holcim vacancy location has no resolvable Swiss canton: ${location} (${publicUrl})`,
      );
    }
    // Detail page can carry the same j2w widget chrome as a description block
    // (e.g. the consent manager's body text) — strip it to '' so the
    // brand-blurb fallback below kicks in instead of shipping widget copy.
    const descriptionText = detail ? sanitizeSuccessFactorsField(stripHtml(detail.descriptionHtml || '')) : '';
    const description = descriptionText || `${title} — ${HOLCIM_COMPANY_NAME} a ${location}.`;

    const sourceLang = detectLang(descriptionText || title, 'de');
    const jobSlug = slugify(`${title} holcim ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
    const employmentType = detectEmploymentType(title);

    const job = {
      // ── Required fields ──
      id: `holcim-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: HOLCIM_COMPANY_NAME,
      companyKey: HOLCIM_KEY,
      companyDomain: HOLCIM_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      location,
      canton,
      url: publicUrl,
      source: 'Holcim Group Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: location,
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Materiali da costruzione / Cemento',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates({}, detail || {}),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
    await new Promise((r) => setTimeout(r, 300)); // Rate limiting
  }

  console.log(`\n📋 Total ${HOLCIM_COMPANY_NAME} jobs discovered: ${jobs.length}`);
  return jobs;
}
