#!/usr/bin/env node
/**
 * Shared factory for Swiss employers using **Refline** as their careers-portal
 * ATS. Refline ships under two host families that share the same on-page HTML
 * layout (server-rendered HTML, no pagination, no JSON feed):
 *
 *   - `https://apply.refline.ch/{TENANT}/…`        (numeric tenant 5-6 digits)
 *   - `https://app.reflinejobs.io/{TENANT}/…`      (lower-numeric tenant, newer SaaS)
 *
 * The listing endpoint exposes three known templates depending on tenant choice:
 *
 *   a) "anchor-list" (Spital Limmattal `486538`, Pigna `1531`):
 *        `<a href=".../{posId}/pub/{rev}/index.html">Title</a>`
 *        Pigna additionally wraps each row in `<div class="listblock listcontent">`
 *        with a `<div class="item workName">Arbeitsort</div>`.
 *
 *   b) "table-row" (Hohenegg `640332`, Caritas Schweiz `126757`):
 *        `<tr><td class="position"><a …>Title</a></td>
 *             <td class="workplace">…</td>
 *             <td class="workload">…</td>
 *             [<td class="entryDate">…</td>] </tr>`
 *        Caritas additionally groups rows under `<div class="searchBox">` per
 *        sub-organisation, using `positions_grouped.html` instead of
 *        `positions.html` / `search.html`.
 *
 *   c) "structured-detail" (Kanton GR `514915`): combines multiple listing
 *        pages (search/apprentice/stage) and uses well-known DOM IDs on the
 *        detail page (`#bDescription`, `#bDuty`, `#bRequirement`). This pattern
 *        is NOT covered by the generic factory — Kanton GR keeps its bespoke
 *        parser.
 *
 * Detail pages: across all tenants the title sits in `<h1>` (often
 * `class="posTitle"`) and the body content lives in `<p>` / `<li>` / `<h3>` /
 * `<h4>` blocks; the factory walks every such block and skips boilerplate noise
 * (cookies, datenschutz, impressum, "bewerbung absenden", refline branding).
 *
 * Tenants currently covered by bespoke wrappers (NOT migrated by this factory
 * — left untouched per task spec):
 *
 *   - Spital Limmattal       (`486538`, apply.refline.ch, anchor-list)
 *   - Caritas Schweiz        (`126757`, apply.refline.ch, grouped-table)
 *   - Privatklinik Hohenegg  (`640332`, apply.refline.ch, table-row)
 *   - Stiftung Pigna         (`1531`,   app.reflinejobs.io, anchor-list + workName)
 *   - Kantonale Verwaltung GR(`514915`, apply.refline.ch, structured-detail)
 *
 * This factory targets the three high-frequency templates (anchor-list,
 * table-row, anchor-list-with-workName). Pass `listingTemplate` to opt into
 * the right parser; or omit it and the factory will autodetect on the first
 * `fetchAllJobs()` call.
 */
import { createHash } from 'node:crypto';
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml, normalizeSpace, normalizeDescriptionSpace, stripScriptsAndStyles } from './crawler-template.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { extractJobPostingNodes } from './jobposting-jsonld.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { recordSpontaneousChannel } from './spontaneous-channels.mjs';
import {
  decodeEntities,
  detectHealthcareCategory,
  detectHealthcareExperienceLevel,
  detectHealthcareEmploymentType,
  fetchHtml,
  htmlToText,
} from './hospital-custom-html-helpers.mjs';

const DETAIL_DELAY_MS = 300;
const REFLINE_EMPTY_RESULT_TEXT_RE = /(?:\b(?:zurzeit|derzeit|aktuell)\s+haben\s+wir\s+keine\s+(?:vakanzen|offenen?\s+stellen)\b|\b(?:there\s+are\s+)?(?:currently\s+)?no\s+(?:open\s+)?(?:jobs?|positions?|vacancies?)\b|\baucun(?:e)?\s+(?:offre|poste|vacance)s?\b|\bnessun[ao]?\s+(?:offert[ae]|posizion[ei]|post[oi])\b|\bnon\s+ci\s+sono\s+(?:posizioni|offerte)\s+aperte\b)/i;

/**
 * A Refline listing can expose a real, source-backed zero in a dedicated
 * no-results container. Keep the proof scoped to that container and to known
 * empty-state wording: a bare parser miss must remain fail-closed.
 */
function reflineEmptyListingEvidence(html = '') {
  const candidateRe = /<([a-z][\w:-]*)\b[^>]*?\sclass\s*=\s*(["'])([^"']*)\2[^>]*>([\s\S]*?)<\/\1>/gi;
  let match;
  while ((match = candidateRe.exec(String(html || ''))) !== null) {
    if (!/(?:^|\s)searchPageNoResult(?:\s|$)/i.test(match[3])) continue;
    const text = normalizeSpace(stripHtml(decodeEntities(match[4])));
    if (!text || !REFLINE_EMPTY_RESULT_TEXT_RE.test(text)) continue;
    return text;
  }
  return null;
}

function normalize(s = '') {
  return String(s || '').trim().toLowerCase();
}

/**
 * Parse a Refline listing page using the "anchor-list" template.
 * Returns: [{ url, posId, rev, title, workplace, workload }, ...]
 *
 * The `workplace` value comes from `<div class="item workName">` (Pigna-style)
 * when present, otherwise an empty string.
 */
export function parseReflineAnchorListing(html = '', { listingHost, tenant, onSpontaneous } = {}) {
  if (!html) return [];
  const out = [];
  const seen = new Set();

  // Detail-link pattern. Refline posIds are alphanumeric (e.g. "0052") on some
  // tenants and purely numeric on others — accept both.
  const linkRe = new RegExp(
    `<a\\s+href="(https?:\\/\\/${listingHost.replace(/\\./g, '\\.')}\\/${tenant}\\/([A-Za-z0-9]+)\\/pub\\/(\\d+)\\/index\\.html)"[^>]*>([\\s\\S]*?)<\\/a>`,
    'gi',
  );

  // Pigna-style: each link sits inside a "listblock listcontent" div, optionally
  // with a workName child. We support both shapes by walking links first, then
  // looking back/forward for an optional workName div within a 600-char window.
  let m;
  while ((m = linkRe.exec(html)) !== null) {
    const url = m[1];
    const posId = m[2];
    const rev = m[3];
    const title = normalizeSpace(stripHtml(decodeEntities(m[4])));
    if (!title || title.length < 3) continue;
    if (seen.has(posId)) continue;
    if (/apply-spontaneous|spontan|spontaneous/.test(url)) {
      // Dropped from the vacancies as before; the caller may keep it as a channel.
      if (typeof onSpontaneous === 'function') onSpontaneous({ url, title });
      continue;
    }
    seen.add(posId);

    // Sniff a nearby workName / workplace hint (Pigna template)
    const winStart = Math.max(0, m.index - 200);
    const winEnd = Math.min(html.length, m.index + m[0].length + 600);
    const win = html.slice(winStart, winEnd);
    const wnMatch = win.match(/<div class="item workName"[^>]*>([\s\S]*?)<\/div>/i);
    const workplace = wnMatch ? normalizeSpace(stripHtml(decodeEntities(wnMatch[1]))) : '';

    out.push({ url, posId, rev, title, workplace, workload: '' });
  }
  return out;
}

/**
 * Parse a Refline listing page using the "table-row" template.
 * Returns: [{ url, posId, rev, title, workplace, workload, entryDate }, ...]
 *
 * Column order/naming is tenant-specific and has drifted beyond the original
 * Hohenegg/Caritas shape (`position`, `workplace`, `workload`, `[entryDate]`
 * in that order), so each `<tr>` is parsed as an order-independent map of
 * `<td class="X">` → text instead of a fixed-sequence regex. Known variants
 * this generalizes over:
 *  - detail URL without trailing `/index.html` (ZKB `792841`: bare
 *    `.../{posId}/pub/{rev}"` anchors that resolve directly, no redirect).
 *  - extra columns anywhere in the row, e.g. ZKB's `operationArea` or
 *    Pfister's `businessUnit` `424626` (department/business-area column,
 *    different class name, same shape) between `position` and `workplace`.
 *  - reordered + renamed columns, e.g. Empa `673276`: `position`,
 *    `workload`, `workplace`, `published` (workload BEFORE workplace, and
 *    the date column is named `published` rather than `entryDate`).
 */
export function parseReflineTableListing(html = '', { listingHost, tenant } = {}) {
  if (!html) return [];
  const out = [];
  const seen = new Set();

  const rowBlockRe = /<tr[^>]*>\s*<td class="position">[\s\S]*?<\/tr>/gi;
  const anchorRe = new RegExp(
    `<a\\s+href="(https?:\\/\\/${listingHost.replace(/\./g, '\\.')}\\/${tenant}\\/([A-Za-z0-9]+)\\/pub\\/(\\d+)(?:\\/index\\.html)?)"[^>]*>([\\s\\S]*?)<\\/a>`,
    'i',
  );
  const cellRe = /<td class="([a-zA-Z]+)"[^>]*>([\s\S]*?)<\/td>/gi;

  let rowMatch;
  while ((rowMatch = rowBlockRe.exec(html)) !== null) {
    const rowHtml = rowMatch[0];
    const a = anchorRe.exec(rowHtml);
    if (!a) continue;
    const url = a[1];
    const posId = a[2];
    const rev = a[3];
    const title = normalizeSpace(stripHtml(decodeEntities(a[4])));
    if (!title || title.length < 3) continue;
    if (seen.has(posId)) continue;
    seen.add(posId);

    const cells = {};
    cellRe.lastIndex = 0;
    let c;
    while ((c = cellRe.exec(rowHtml)) !== null) {
      const key = c[1].toLowerCase();
      if (key === 'position' || key in cells) continue;
      cells[key] = normalizeSpace(stripHtml(decodeEntities(c[2])));
    }

    out.push({
      url,
      posId,
      rev,
      title,
      workplace: cells.workplace || '',
      workload: cells.workload || '',
      entryDate: cells.entrydate || cells.published || '',
    });
  }
  return out;
}

/**
 * Autodetect which listing template a tenant uses, and parse accordingly.
 * If neither template matches, returns an empty array.
 */
export function parseReflineListing(html = '', opts = {}) {
  // Table-row template wins when present (more structured); fall back to anchors.
  const table = parseReflineTableListing(html, opts);
  if (table.length) return table;
  const anchors = parseReflineAnchorListing(html, opts);
  if (anchors.length) return anchors;

  const emptyText = reflineEmptyListingEvidence(html);
  if (!emptyText) return anchors;
  const host = String(opts.listingHost || 'Refline');
  const tenant = String(opts.tenant || '').trim();
  const source = tenant ? `${host}/${tenant}` : host;
  return markAuthoritativeEmptySnapshot(
    anchors,
    `${source} rendered the explicit no-results state: "${emptyText}"`,
  );
}

/**
 * Parse a Refline detail page. Returns { title, description }.
 * Same algorithm across all tenants: extract <h1> title, walk content blocks,
 * skip boilerplate.
 */
/**
 * Extract the job title from a Refline detail page.
 *
 * Shared by every Refline parser (factory + bespoke tenants): the JSON-LD
 * JobPosting `title` is authoritative when present (JSON.parse decodes its
 * escapes); visible headings are the fallback — matched only AFTER stripping
 * `<script>`/`<style>` blocks. Refline embeds a JSON-LD JobPosting whose
 * escaped `description` string starts with a literal `<h1>…ä…</h1>` —
 * on tenants whose template ships NO real <h1> in the body (Spital Limmattal
 * 486538, Caritas 126757, ZKB 792841) a raw-html title regex matches INSIDE
 * the script block and captures JSON-escaped text, leaking literal `\uXXXX`
 * into titles and slugs.
 */
export function extractReflineDetailTitle(html = '') {
  if (!html) return '';
  const jsonLdTitle = normalizeSpace(stripHtml(decodeEntities(
    String(parseReflineJobPostingJsonLd(html)?.title || ''),
  )));
  if (jsonLdTitle) return jsonLdTitle;
  const cleaned = stripScriptsAndStyles(html);
  const titleMatch = cleaned.match(/<h1[^>]*class="[^"]*posTitle[^"]*"[^>]*>([\s\S]*?)<\/h1>/i)
    || cleaned.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)
    || cleaned.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)
    || cleaned.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return titleMatch ? normalizeSpace(stripHtml(decodeEntities(titleMatch[1]))) : '';
}

export function parseReflineDetail(html = '') {
  if (!html) return { title: '', description: '' };

  const title = extractReflineDetailTitle(html);

  const cleaned = stripScriptsAndStyles(html)
    .replace(/<header[\s\S]*?<\/header>/gi, '')
    .replace(/<footer[\s\S]*?<\/footer>/gi, '')
    .replace(/<nav[\s\S]*?<\/nav>/gi, '');

  const parts = [];
  const blockRe = /<(p|li|h3|h4)[^>]*>([\s\S]*?)<\/\1>/gi;
  let bm;
  while ((bm = blockRe.exec(cleaned)) !== null) {
    const tag = bm[1].toLowerCase();
    const text = normalizeDescriptionSpace(stripHtml(decodeEntities(bm[2])));
    if (text.length > 20 && !/cookie|datenschutz|privacy|impressum|bewerbung absenden|reflinejobs|refline\.io/i.test(text)) {
      parts.push(tag === 'li' ? `• ${text}` : text);
    }
  }
  return { title, description: preferRicherReflineBody(html, parts.join('\n')) };
}

/**
 * The richer of a paragraph-scan reading and the page's JobPosting body.
 *
 * The paragraph scan only sees `<p>`/`<li>`/`<h3>`/`<h4>`. The standard
 * Refline template ships the body as bare text inside
 * `<div id="bIntro|bDescription|bDuty|bRequirement|bBenefit" class="smartEditable">`
 * (line breaks as `<br>`), so on those postings the scan returned the four
 * `<h3>` headings and nothing else: below the word floor, every caller then
 * published its invented fallback text instead of the ad (Privatklinik
 * Hohenegg 0057: 591 published chars against a 2,242-char posting; PUK Zürich
 * 2117: 306 against 2,436). The same page always carries the full body in its
 * JobPosting JSON-LD `description`, so the richer of the two readings wins.
 * Shared with the tenant parsers that keep their own scan (Caritas, Pigna,
 * Spital Limmattal), so a posting written in bare text cannot fall back there
 * either.
 *
 * @param {string} html Refline detail page
 * @param {string} scanned the caller's paragraph-scan text
 * @returns {string}
 */
export function preferRicherReflineBody(html = '', scanned = '') {
  const structured = reflineJsonLdDescriptionText(parseReflineJobPostingJsonLd(html));
  return countWords(structured) > countWords(scanned) ? structured : scanned;
}

function countWords(text = '') {
  return String(text || '').split(/\s+/).filter(Boolean).length;
}

/**
 * The JobPosting `description` of a Refline page as plain text: lists keep
 * their `• ` bullets and `<br>`/block ends keep their line breaks. The `<h1>`
 * inside it repeats the vacancy title, which the job already carries.
 */
export function reflineJsonLdDescriptionText(posting) {
  const html = String(posting?.description || '');
  if (!html) return '';
  const lines = htmlToText(html.replace(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi, '\n'))
    .split('\n')
    .map((line) => normalizeDescriptionSpace(line))
    .filter(Boolean);
  return lines.join('\n');
}

/**
 * Extract an embedded schema.org `JobPosting` JSON-LD block from a Refline
 * detail page, when the tenant's template includes one. Several tenants
 * (Sprüngli `116352`, Empa `673276`) emit a full `<script
 * type="application/ld+json">{"@type":"JobPosting", …}</script>` block with
 * authoritative per-job `title`, `datePosted`, `employmentType`,
 * `hiringOrganization.name` and `jobLocation.address` — richer and more
 * reliable than the generic paragraph-scan in `parseReflineDetail()`.
 * Returns `null` when absent or malformed so callers can fall back.
 */
export function parseReflineJobPostingJsonLd(html = '') {
  if (!html) return null;
  // Scan every JSON-LD block: a tenant may ship breadcrumb/Organization
  // blocks ahead of the JobPosting one. The shared traversal also handles
  // graph-wrapped and multi-type records without tenant-specific drift.
  return extractJobPostingNodes(html)[0] || null;
}

/**
 * Extract a Swiss job location from a Refline detail page's JobPosting JSON-LD.
 *
 * Refline anchor listings do not always expose a workplace. When that happens,
 * the detail page can still carry the authoritative per-job `jobLocation`,
 * including the municipality, canton and postal code. Return only locations
 * whose municipality/region resolves to a Swiss canton; otherwise callers must
 * keep their configured safe default.
 */
export function extractReflineJobPostingLocation(html = '') {
  const posting = parseReflineJobPostingJsonLd(html);
  if (!posting) return null;

  const places = Array.isArray(posting.jobLocation)
    ? posting.jobLocation
    : [posting.jobLocation];

  for (const place of places) {
    const addresses = Array.isArray(place?.address) ? place.address : [place?.address];
    for (const address of addresses) {
      if (!address || typeof address !== 'object') continue;
      const city = normalizeSpace(address.addressLocality || '');
      if (!city) continue;
      const region = normalizeSpace(address.addressRegion || '');
      const canton = inferSwissTargetCanton(`${city} ${region}`);
      if (!canton) continue;
      return {
        city,
        canton,
        postal: normalizeSpace(address.postalCode || ''),
      };
    }
  }

  return null;
}

function extractPensum(text = '') {
  const range = text.match(/(\d{2,3})\s*[-–]\s*(\d{2,3})\s*%/);
  if (range) return { min: parseInt(range[1], 10), max: parseInt(range[2], 10) };
  const single = text.match(/(\d{2,3})\s*%/);
  if (single) {
    const v = parseInt(single[1], 10);
    return { min: v, max: v };
  }
  return null;
}

/**
 * Build a Refline parser bundle for one tenant.
 *
 * @param {object} config
 * @param {string} config.reflineTenant         — numeric / short ID
 * @param {string} config.companyKey            — kebab-case key
 * @param {string} config.companyName           — display name
 * @param {string} config.companyDomain         — corporate domain (no scheme, no www)
 * @param {string} config.defaultCanton         — 2-letter canton fallback
 * @param {string} config.defaultCity           — city fallback
 * @param {string} [config.defaultPostalCode=''] — postal fallback (if city is stable)
 * @param {string} [config.publicCareerUrl=''] — public career page (for Referer)
 * @param {string} [config.defaultSourceLang='de']
 * @param {string} [config.listingHost='apply.refline.ch']
 *                                              — pick `app.reflinejobs.io` for
 *                                                lower-numeric SaaS tenants.
 * @param {string} [config.listingPath]         — default `positions.html` on
 *                                                apply.refline.ch and
 *                                                `positions.html?lang=de` on
 *                                                reflinejobs.io. Override when
 *                                                a tenant uses `search.html` or
 *                                                `positions_grouped.html`.
 * @param {string} [config.sector='Sanità / Ospedali']
 * @param {string} [config.sourceLabel]
 * @param {function(object):Promise<?string>} [config.verifyEmptyListing]
 *           — optional tenant proof, receives listingHtml, listingUrl,
 *             existingJobs and timeoutMs. An empty reason preserves the slice.
 * @param {function(string):{ city:string, canton:string, postal:string }} [config.locationHintsFor]
 *           — optional mapper from workplace string → location hints. Default
 *             behaviour: infer canton from workplace text using
 *             inferSwissTargetCanton(); fall back to defaultCity/Canton/Postal.
 */
/**
 * A fragment only the factory's former stand-in description wrote
 * ("<company> bietet eine sinnstiftende Tätigkeit in einem engagierten
 * Team."), for `dropFabricatedDescriptions` on the stored jobs (issue 5253).
 */
export const REFLINE_FABRICATED_DESCRIPTION_RE = / bietet eine sinnstiftende Tätigkeit in einem engagierten Team\.\n• Vielfältige Aus- und Weiterbildungsmöglichkeiten/;

export function createReflineParser(config) {
  const {
    reflineTenant,
    companyKey,
    companyName,
    companyDomain,
    defaultCanton,
    defaultCity,
    defaultPostalCode = '',
    publicCareerUrl = '',
    defaultSourceLang = 'de',
    listingHost = 'apply.refline.ch',
    listingPath,
    sector = 'Sanità / Ospedali',
    sourceLabel,
    locationHintsFor,
    verifyEmptyListing,
    // Legacy Refline crawlers intentionally degrade an unreadable listing to
    // an empty result. New sources can opt into propagating the error so the
    // standard crawler pipeline can classify the failed source explicitly.
    throwOnListingFetchFailure = false,
    // Optional override for the free-text `company` field check inside
    // isCompanyJob(): receives the already-normalized (trimmed+lowercased)
    // company string, returns true/false. Default behaviour (substring of the
    // corporateHost's first label, e.g. "pfister" for "pfister.ch") is kept
    // for every existing tenant when this is omitted. Needed for tenants
    // whose brand token is also a generic Swiss surname shared with unrelated
    // companies (e.g. "Pfister" also matches "Angst+Pfister AG",
    // "Carrosserie Pfister AG", "PFISTERER Holding AG" under a plain
    // substring check) — see pfister-job-parser.mjs.
    companyNameMatch,
  } = config;

  if (!reflineTenant || !companyKey || !companyName || !defaultCanton || !defaultCity) {
    throw new Error('createReflineParser: missing required config (reflineTenant, companyKey, companyName, defaultCanton, defaultCity)');
  }

  const tenantStr = String(reflineTenant);
  const corporateHost = String(companyDomain || '').replace(/^www\./, '').toLowerCase();
  const isReflineJobsIo = listingHost === 'app.reflinejobs.io';
  const defaultPath = listingPath || (isReflineJobsIo ? 'positions.html?lang=de' : 'positions.html');
  const listingUrl = `https://${listingHost}/${tenantStr}/${defaultPath}`;
  const label = sourceLabel || `${companyName} Dedicated Parser (Refline ${tenantStr})`;

  function isCompanyJob(job) {
    const key = normalize(job?.companyKey || '');
    const company = normalize(job?.company || '');
    if (key === companyKey) return true;
    const companyNameMatches = typeof companyNameMatch === 'function'
      ? companyNameMatch(company)
      : Boolean(corporateHost && company.includes(corporateHost.split('.')[0]));
    if (companyNameMatches) return true;
    // Domain/tenant check delegates to isTrustedDomain() (proper hostname
    // parsing) rather than duplicating a plain substring test on the raw URL
    // string — a naive `url.includes(corporateHost)` would also match an
    // unrelated domain that merely ends with "-<corporateHost>" (e.g.
    // "carrosserie-pfister.ch" contains the literal substring "pfister.ch").
    return isTrustedDomain(job?.url || '');
  }

  function isTrustedDomain(rawUrl = '') {
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      if (corporateHost && (host === corporateHost || host.endsWith(`.${corporateHost}`))) return true;
      if ((host === 'apply.refline.ch' || host === 'pub.refline.ch' || host === 'app.reflinejobs.io')
        && rawUrl.includes(`/${tenantStr}/`)) return true;
      return false;
    } catch {
      return false;
    }
  }

  function defaultLocationHints(workplace = '') {
    const wp = String(workplace || '').trim();
    if (!wp) return { city: defaultCity, canton: defaultCanton, postal: defaultPostalCode };
    const cleaned = wp.replace(/^Kanton\s+/i, '').trim();
    const cityPart = cleaned.split(/[-–—,]/)[0].trim();
    const inferred = inferSwissTargetCanton(cityPart) || inferSwissTargetCanton(cleaned);
    if (inferred) return { city: cityPart || defaultCity, canton: inferred, postal: '' };
    return { city: cityPart || defaultCity, canton: defaultCanton, postal: defaultPostalCode };
  }

  const pickHints = typeof locationHintsFor === 'function' ? locationHintsFor : defaultLocationHints;

  async function fetchAllJobs({ existingJobs } = {}) {
    const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
    console.log(`🏥 Fetching ${companyName} jobs`);
    console.log(`   Source: ${listingUrl} (Refline tenant ${tenantStr})\n`);

    let listingHtml;
    try {
      listingHtml = await fetchHtml(listingUrl, { timeoutMs });
    } catch (err) {
      if (throwOnListingFetchFailure) throw err;
      // Preserve the legacy soft-fail behavior for existing sources: returning
      // [] triggers the standard no-jobs-parsed guard and preserves the old
      // slice without treating an unread listing as an authoritative empty
      // source.
      console.warn(`⚠️ Refline listing fetch failed: ${err?.message || err}`);
      return [];
    }

    const listings = parseReflineListing(listingHtml, {
      listingHost,
      tenant: tenantStr,
      onSpontaneous: ({ url, title }) => recordSpontaneousChannel({
        company: companyName,
        companyKey,
        title,
        url,
        canton: defaultCanton,
        location: defaultCity,
        sourceCrawler: companyKey,
      }),
    });
    console.log(`  📋 Found ${listings.length} positions on Refline listing\n`);
    // Preserve a parser-stamped authoritative zero. Returning a fresh `[]`
    // here would discard the source proof and turn an explicit no-results page
    // back into the generic no-jobs-parsed exit-guard path.
    if (!listings.length) {
      if (!verifyEmptyListing) return listings;
      try {
        const evidence = await verifyEmptyListing({ listingHtml, listingUrl, existingJobs, timeoutMs });
        if (evidence) return markAuthoritativeEmptySnapshot([], evidence);
      } catch (err) {
        console.warn(`⚠️ Refline empty listing could not be verified: ${err?.message || err}`);
      }
      return [];
    }

    const jobs = [];
    let withoutBody = 0;

    for (const listing of listings) {
      let detail = { title: '', description: '' };
      const listingWorkplace = String(listing.workplace || '').trim();
      let structuredLocation = null;
      let postingDates = sourcePostingDateFields('');
      try {
        const detailHtml = await fetchHtml(listing.url, { timeoutMs });
        detail = parseReflineDetail(detailHtml);
        // Only the employer's publication field is evidence; entryDate is an employment start.
        postingDates = sourcePostingDateFields(parseReflineJobPostingJsonLd(detailHtml)?.datePosted);
        if (!listingWorkplace) structuredLocation = extractReflineJobPostingLocation(detailHtml);
      } catch (err) {
        console.warn(`  ⚠️ Detail fetch failed for ${listing.title}: ${err?.message || err}`);
      }

      const title = detail.title || listing.title;
      const hints = structuredLocation || pickHints(listingWorkplace);
      const location = hints.city;
      const canton = hints.canton;
      const postalCode = hints.postal || defaultPostalCode;

      // Only the posting's own text is published (issue 5253): a detail page
      // that could not be read, or whose body is under the shared 50-word
      // floor (source-body-floor.mjs), used to go out as "{title} bei
      // {company} in {workplace}." plus three generic benefits the ad never
      // listed. Such a listing is not published any more.
      const description = detail.description || '';
      if (!meetsSourceBodyFloor(description)) {
        console.log(`  ⏭️ no vacancy text on the detail page, not published: ${title.substring(0, 70)} (${listing.posId})`);
        withoutBody += 1;
        await new Promise((r) => setTimeout(r, DETAIL_DELAY_MS));
        continue;
      }

      const haystack = `${title} ${description}`;
      const sourceLang = detectLang(description || title, defaultSourceLang);
      const jobSlug = slugify(`${title} ${companyKey} ${location}`);
      const urlHash = createHash('sha1').update(listing.url).digest('hex').slice(0, 12);

      const workloadHaystack = `${listing.workload || ''} ${title}`;
      const employmentType = detectHealthcareEmploymentType(workloadHaystack) || 'FULL_TIME';
      const pensum = extractPensum(listing.workload || '') || extractPensum(title);

      const job = {
        id: `${companyKey}-${urlHash}`,
        slug: jobSlug,
        slugByLocale: { [sourceLang]: jobSlug },
        company: companyName,
        companyKey,
        companyDomain,
        title,
        titleByLocale: { [sourceLang]: title },
        description,
        descriptionByLocale: { [sourceLang]: description },
        // Newly-discovered jobs ship source-locale only; the AI step clears the
        // flag once it fills the 3 remaining locales, otherwise translate-pending
        // picks them up.
        needsRetranslation: true,
        location,
        canton,
        url: listing.url,
        source: label,
        sourceLang,
        crawledAt: new Date().toISOString(),
        addressLocality: location,
        addressRegion: canton,
        addressCountry: 'CH',
        country: 'CH',
        postalCode,
        category: detectHealthcareCategory(haystack),
        contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
        employmentType,
        experienceLevel: detectHealthcareExperienceLevel(haystack),
        sector,
        currency: 'CHF',
        featured: false,
        ...postingDates,
        applyUrl: listing.url,
        requirements: [],
        requirementsByLocale: { [sourceLang]: [] },
        externalId: String(listing.posId),
      };

      if (pensum) {
        job.pensumMin = pensum.min;
        job.pensumMax = pensum.max;
        job.pensum = pensum.min === pensum.max ? `${pensum.min}%` : `${pensum.min} - ${pensum.max}%`;
      }

      jobs.push(job);
      console.log(`  ✅ ${title.substring(0, 70)} → ${location} (${canton}, ${listing.posId})`);
      await new Promise((r) => setTimeout(r, DETAIL_DELAY_MS));
    }

    if (withoutBody > 0) {
      console.log(`  ⏭️ ${withoutBody} listing(s) without vacancy text on the detail page — not published.`);
    }
    console.log(`\n📋 Total ${companyName} jobs discovered: ${jobs.length}`);
    return jobs;
  }

  return {
    fetchAllJobs,
    isCompanyJob,
    isTrustedDomain,
    listingUrl,
    publicCareerUrl,
    reflineTenant: tenantStr,
    listingHost,
  };
}
