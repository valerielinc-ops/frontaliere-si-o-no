import { fetchWithRetry, RETRYABLE_STATUS, transportErrorKind } from './transient-fetch.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { createExtraCaFetch, SECTIGO_DV_R36_INTERMEDIATE_PEM } from './extra-ca-fetch.mjs';
import { truncateSlugAtWordBoundary } from './slug-truncate.mjs';
/**
 * Hilcona AG (Bell Food Group) job parser.
 *
 * Source: https://career.bellfoodgroup.com
 * Strategy: fetch sitemap.job.xml → filter German /de/stelle/ URLs → fetch detail pages.
 *
 * The main listing page (/de/offene-stellen) is JS-rendered with no inline job data,
 * so we rely on the sitemap for discovery and individual job pages for details.
 */
import {
  stripScriptsAndStyles,
  stripHtml as stripHtmlKeepLines,
  normalizeDescriptionSpace,
} from './crawler-template.mjs';
import { extractMetaDescriptionRaw } from './meta-description-extract.mjs';
import { decode as decodeHTML } from 'html-entities';

const SITEMAP_URL = 'https://career.bellfoodgroup.com/sitemap.job.xml';
const CAREERS_BASE = 'https://career.bellfoodgroup.com';
const CAREERS_HOST = new URL(CAREERS_BASE).hostname;
const UA = 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

// career.bellfoodgroup.com serves its leaf certificate without the Sectigo DV
// R36 intermediate, so Node/undici end the handshake with
// UNABLE_TO_VERIFY_LEAF_SIGNATURE ("fetch failed") from every runner while a
// browser reaches the page. The public intermediate is added as trust for this
// host only; verification stays on.
const fetchBellFoodGroup = createExtraCaFetch({ extraCa: [SECTIGO_DV_R36_INTERMEDIATE_PEM] });

export function normalizeHilconaJobUrl(rawUrl = '') {
  try {
    const url = new URL(String(rawUrl || '').trim(), CAREERS_BASE);
    const isJobPath = /^\/de\/stelle\/[^/]+-\d+\/?$/i.test(url.pathname);
    if (url.protocol !== 'https:' || url.origin !== CAREERS_BASE || url.username || url.password || !isJobPath) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

function extractHilconaJobId(rawUrl = '') {
  const safeUrl = normalizeHilconaJobUrl(rawUrl);
  if (!safeUrl) return null;
  return new URL(safeUrl).pathname.match(/\/de\/stelle\/[^/]+-(\d+)\/?$/i)?.[1] || null;
}

// ── shared utilities ──────────────────────────────────────────────────

export function stripHtml(html = '') {
  return decodeHTML(String(html || '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<[^>]+>/g, ' '), { scope: 'strict' })
    .replaceAll('\u00a0', ' ')
    .replace(/\s+/g, ' ').trim();
}

export function slugify(value = '') {
  return truncateSlugAtWordBoundary(String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-'), 180);
}

export function inferEmploymentType(title = '', description = '', percentage = '') {
  const combined = `${title} ${percentage} ${description}`;
  if (/part[- ]?time|teilzeit|tempo parziale|temps partiel/i.test(combined)) return 'PART_TIME';
  const pctMatch = combined.match(/(\d{2,3})\s*[-–]\s*(\d{2,3})\s*%/) || combined.match(/(\d{2,3})\s*%/);
  if (pctMatch) {
    const maxPct = pctMatch[2] ? parseInt(pctMatch[2]) : parseInt(pctMatch[1]);
    if (maxPct < 80) return 'PART_TIME';
  }
  return 'FULL_TIME';
}

// ── sitemap parsing ───────────────────────────────────────────────────

function sitemapEntriesFromXml(xml) {
  if (!xml || typeof xml !== 'string' || !xml.trim()) {
    throw new Error('Hilcona job sitemap response is empty.');
  }

  const urlsetOpen = [...xml.matchAll(/<(?:[\w.-]+:)?urlset\b[^>]*>/gi)];
  const urlsetClose = [...xml.matchAll(/<\/(?:[\w.-]+:)?urlset\s*>/gi)];
  if (urlsetOpen.length !== 1 || urlsetClose.length !== 1 || urlsetClose[0].index < urlsetOpen[0].index) {
    throw new Error('Hilcona job sitemap is incomplete: expected one closed <urlset>.');
  }

  const contentStart = urlsetOpen[0].index + urlsetOpen[0][0].length;
  const content = xml.slice(contentStart, urlsetClose[0].index);
  const urlOpenCount = [...content.matchAll(/<(?:[\w.-]+:)?url\b[^>]*>/gi)].length;
  const urlCloseCount = [...content.matchAll(/<\/(?:[\w.-]+:)?url\s*>/gi)].length;
  const urlNodes = [...content.matchAll(/<(?:[\w.-]+:)?url\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?url\s*>/gi)];
  if (urlOpenCount !== urlCloseCount || urlNodes.length !== urlOpenCount) {
    throw new Error(
      `Hilcona job sitemap is incomplete: ${urlOpenCount} <url> entries opened, `
      + `${urlCloseCount} closed, ${urlNodes.length} complete.`,
    );
  }

  const entries = [];
  for (const [index, node] of urlNodes.entries()) {
    const entry = node[1];
    const locOpenCount = [...entry.matchAll(/<(?:[\w.-]+:)?loc\b[^>]*>/gi)].length;
    const locCloseCount = [...entry.matchAll(/<\/(?:[\w.-]+:)?loc\s*>/gi)].length;
    const locNodes = [...entry.matchAll(/<(?:[\w.-]+:)?loc\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?loc\s*>/gi)];
    if (locOpenCount !== 1 || locCloseCount !== 1 || locNodes.length !== 1 || !locNodes[0][1].trim()) {
      throw new Error(`Hilcona job sitemap entry ${index + 1} has no single complete <loc>.`);
    }
    entries.push(locNodes[0][1].trim());
  }

  const totalLocCount = [...content.matchAll(/<(?:[\w.-]+:)?loc\b[^>]*>/gi)].length;
  const totalLocCloseCount = [...content.matchAll(/<\/(?:[\w.-]+:)?loc\s*>/gi)].length;
  if (totalLocCount !== entries.length || totalLocCloseCount !== entries.length) {
    throw new Error(
      `Hilcona job sitemap has ${totalLocCount} <loc> openings and ${totalLocCloseCount} closings `
      + `for ${entries.length} complete <url> entries.`,
    );
  }
  return entries;
}

function parseHilconaSitemap(xml) {
  const entries = sitemapEntriesFromXml(xml);
  const seen = new Set();
  const jobs = [];
  let otherLocaleCount = 0;
  let offOriginCount = 0;

  for (const [index, rawUrl] of entries.entries()) {
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new Error(`Hilcona job sitemap entry ${index + 1} is not an absolute URL.`);
    }
    if (parsedUrl.hostname !== CAREERS_HOST) {
      // Keep the existing same-origin boundary: off-origin sitemap entries are
      // rejected from publication while valid Bell Food Group entries remain usable.
      offOriginCount += 1;
      continue;
    }
    if (parsedUrl.protocol !== 'https:' || parsedUrl.port || parsedUrl.username || parsedUrl.password) {
      throw new Error(`Hilcona job sitemap entry ${index + 1} uses an unsafe source URL.`);
    }

    const url = normalizeHilconaJobUrl(parsedUrl.href);
    if (!url) {
      const locale = parsedUrl.pathname.match(/^\/([a-z]{2})(?:\/|$)/i)?.[1]?.toLowerCase();
      if (locale && locale !== 'de') {
        // The sitemap includes translated copies; only the German route is a
        // discovery identity, and its translated siblings are an explicit exclusion.
        otherLocaleCount += 1;
        continue;
      }
      throw new Error(`Hilcona job sitemap entry ${index + 1} is an unclassified Bell Food Group URL.`);
    }
    if (seen.has(url)) continue;
    seen.add(url);

    const pathMatch = url.match(/\/de\/stelle\/(.+?)$/);
    const fullSlug = pathMatch?.[1]?.replace(/\/$/, '');
    const idMatch = fullSlug?.match(/-(\d+)$/);
    if (!fullSlug || !idMatch) {
      throw new Error(`Hilcona German job URL has no stable numeric source ID: ${url}`);
    }
    const jobId = idMatch[1];
    const slugPart = fullSlug.slice(0, idMatch.index);
    const title = slugPart
      .replace(/-/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .trim();
    jobs.push({ id: fullSlug, jobId, title, url });
  }

  return { jobs, sourceEntryCount: entries.length, otherLocaleCount, offOriginCount };
}

function describeCauseChain(error) {
  const seen = new Set();
  const parts = [];
  for (let current = error; current && (typeof current === 'object' || typeof current === 'function') && !seen.has(current); current = current.cause) {
    seen.add(current);
    const name = String(current.name || 'Error');
    const code = String(current.code || (Number.isFinite(current.status) ? `HTTP_${current.status}` : ''));
    const message = String(current.message || '').replace(/\s+/g, ' ').slice(0, 240);
    parts.push(`${name}${code ? `(${code})` : ''}${message ? `: ${message}` : ''}`);
  }
  return parts.join(' <- ') || String(error || 'unknown error');
}

function makeHilconaHttpError(url, status) {
  const error = new Error(`HTTP ${status} from ${url}`);
  error.status = status;
  error.retryable = RETRYABLE_STATUS.has(status);
  return error;
}

/**
 * Parse Bell Food Group job sitemap XML.
 * Validates the sitemap structure, then filters translated copies to German
 * (/de/stelle/) URLs so an incomplete response cannot look like a smaller listing.
 * Returns array of { id, jobId, title, url }.
 */
export function parseHilconaSitemapXml(xml) {
  // A null/empty argument is "no input", not a sitemap response: keep the
  // documented [] contract here. The fetch path (fetchHilconaJobUrls) calls
  // parseHilconaSitemap() directly, so an empty HTTP body still fails closed.
  if (!xml || typeof xml !== 'string' || !xml.trim()) return [];
  return parseHilconaSitemap(xml).jobs;
}

// ── detail parsing ────────────────────────────────────────────────────

/** HTML fragment → text with one `• ` line per list item, entities decoded. */
function htmlToLines(html = '') {
  return normalizeDescriptionSpace(stripHtmlKeepLines(html))
    .replace(/•[ \t]*\n+[ \t]*/g, '• ')
    .replace(/\n{2,}(?=• )/g, '\n');
}

function oneLine(html = '') {
  return stripHtml(html).replace(/\s+/g, ' ').trim();
}

/**
 * Label/value facts rendered under the lead: `<div class="font-bold">Pensum</div>
 * <p …>100%</p>` (Vertragsart, Pensum, Arbeitszeitmodell, Stellenantritt, Sprache).
 * Read only between the lead and the benefits section, so no other bold label
 * of the page can leak in.
 */
export function parseHilconaJobFacts(html = '') {
  const page = String(html || '');
  const start = page.search(/<p\s+class="lead">/i);
  if (start < 0) return [];
  const end = page.indexOf('id="benefits"', start);
  const region = page.slice(start, end > start ? end : undefined);
  const facts = [];
  for (const match of region.matchAll(/<div class="font-bold">([^<]+)<\/div>\s*<p[^>]*>([\s\S]*?)<\/p>/gi)) {
    const label = oneLine(match[1]);
    const value = oneLine(match[2]);
    if (label && value) facts.push({ label, value });
  }
  return facts;
}

/**
 * "Das bieten wir" benefit cards: a bold title plus its `textbox-content` text.
 * Every card is in the server HTML; the "Mehr anzeigen" button only toggles
 * the visibility of the second half.
 */
export function parseHilconaBenefits(html = '') {
  const page = String(html || '');
  const start = page.indexOf('id="benefits"');
  if (start < 0) return [];
  const end = page.indexOf('id="task_experience"', start);
  const region = page.slice(start, end > start ? end : undefined);
  const benefits = [];
  for (const match of region.matchAll(/<div class="[^"]*\bfont-bold\b[^"]*">([^<]+)<\/div>\s*<div class="[^"]*\btextbox-content\b[^"]*">([\s\S]*?)<\/div>/gi)) {
    const title = oneLine(match[1]);
    const text = oneLine(match[2]);
    if (title && text) benefits.push({ title, text });
  }
  return benefits;
}

/**
 * Parse a Bell Food Group job detail page.
 * The portal uses a consistent HTML structure with:
 *   - <h1> for job title
 *   - <p class="lead"> for summary/intro
 *   - <meta name="description"> for meta description
 *   - Company name in <p class="... font-bold text-job-theme">
 *   - Address block after company name
 *   - Task/requirement sections under <h3 class="text-job-theme">
 *   - Contract type, pensum, language in labeled fields
 */
export function parseHilconaDetailHtml(html) {
  if (!html || typeof html !== 'string') return null;

  // Title from <h1>
  const h1Match = stripScriptsAndStyles(html).match(/<h1[^>]*>([^<]+)<\/h1>/i);
  const title = h1Match ? stripHtml(h1Match[1]).trim() : '';

  // Lead paragraph (short description)
  const leadMatch = html.match(/<p\s+class="lead">([\s\S]*?)<\/p>/i);
  // Paragraphs between the lead and the facts block carry the application
  // conditions ("nur Bewerber … in der Schweiz arbeitsberechtigt (EU/EFTA)").
  const afterLead = leadMatch ? html.slice(leadMatch.index + leadMatch[0].length) : '';
  const beforeFacts = afterLead.slice(0, Math.max(0, afterLead.search(/<div\b/i)));
  const leadNotes = [...beforeFacts.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => oneLine(m[1])).filter(Boolean);
  const lead = leadMatch ? [oneLine(leadMatch[1]), ...leadNotes].filter(Boolean).join('\n\n') : '';

  // Meta description fallback
  const metaRaw = extractMetaDescriptionRaw(html);
  const metaDesc = metaRaw !== null ? stripHtml(metaRaw).trim() : '';

  // Company name: <p class="mb-0 font-bold text-job-theme">Company Name</p>
  const companyMatch = html.match(/<p[^>]*class="[^"]*font-bold text-job-theme[^"]*"[^>]*>([^<]+)<\/p>/i);
  const company = companyMatch ? stripHtml(companyMatch[1]).trim() : '';

  // Brand logo alt text as secondary company source
  const logoMatch = html.match(/<img[^>]+src="[^"]*brand-logos[^"]*"[^>]*alt="(?:Logo\s+)?([^"]+)"/i);
  const brandName = logoMatch ? stripHtml(logoMatch[1]).trim() : '';

  // Address: the <p class="mb-2 text-job-theme"> following the company name
  const addrMatch = html.match(/<p[^>]*class="[^"]*font-bold text-job-theme[^"]*"[^>]*>[^<]+<\/p>\s*<p[^>]*class="[^"]*mb-2 text-job-theme[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
  const addressRaw = addrMatch ? stripHtml(addrMatch[1]).trim() : '';

  // Contract type: after "Vertragsart" label
  const contractMatch = html.match(/Vertragsart<\/div>\s*<p[^>]*>([^<]+)<\/p>/i);
  const contractType = contractMatch ? stripHtml(contractMatch[1]).trim() : '';

  // Pensum (hours/percentage)
  const pensumMatch = html.match(/Pensum<\/div>\s*<p[^>]*>([\s\S]*?)<\/p>/i);
  const pensum = pensumMatch ? stripHtml(pensumMatch[1]).trim() : '';

  // Language
  const langMatch = html.match(/Sprache<\/div>\s*<p[^>]*>([^<]+)<\/p>/i);
  const language = langMatch ? stripHtml(langMatch[1]).trim() : '';

  // Tasks section: <h3 class="text-job-theme">Deine Aufgaben</h3> followed by content
  const tasksMatch = html.match(/<h3[^>]*>Deine Aufgaben<\/h3>\s*([\s\S]*?)(?:<\/div>)/i);
  const tasksHtml = tasksMatch ? tasksMatch[1] : '';

  // Requirements section: <h3 class="text-job-theme">Das bringst du mit</h3>
  const reqMatch = html.match(/<h3[^>]*>Das bringst du mit<\/h3>\s*([\s\S]*?)(?:<\/div>)/i);
  const reqHtml = reqMatch ? reqMatch[1] : '';

  // The ad is more than lead + tasks + profile (#5253): the job facts under the
  // lead (contract, workload, working-time model, start date, workplace,
  // language) and the "Das bieten wir" benefit cards are part of it — they were
  // dropped, so the published text carried about a third of the vacancy.
  const facts = parseHilconaJobFacts(html);
  const workplace = [company, addressRaw.replace(/\s*\n\s*/g, ', ')].filter(Boolean).join(', ');
  const benefits = parseHilconaBenefits(html);

  const parts = [];
  if (lead) parts.push(lead);
  const factLines = facts.map(({ label, value }) => `• ${label}: ${value}`);
  if (workplace) factLines.push(`• Arbeitsort: ${workplace}`);
  if (factLines.length) parts.push(factLines.join('\n'));
  const tasksText = htmlToLines(tasksHtml);
  if (tasksText) parts.push(`Aufgaben:\n${tasksText}`);
  const reqText = htmlToLines(reqHtml);
  if (reqText) parts.push(`Anforderungen:\n${reqText}`);
  if (benefits.length) {
    parts.push(`Das bieten wir:\n${benefits.map(({ title: name, text }) => `• ${name}: ${text}`).join('\n')}`);
  }

  // Fallback: use meta description if parts are too short
  let description = parts.join('\n\n').trim();
  if (description.length < 30 && metaDesc) description = metaDesc;

  // Extract source-backed geography from the address and the portal's own
  // Google Maps route. The sitemap spans several countries; a four-digit
  // postal code alone is not Swiss evidence (Liechtenstein uses it too).
  let location = '';
  let postalCode = '';
  if (addressRaw) {
    // Address format: "Hauptstrasse 80 5223 Pfaffstätt" or "Landquart"
    const postalCityMatch = addressRaw.match(/(\d{4,5})\s+(\S+(?:\s+\S+)?)/);
    postalCode = postalCityMatch ? postalCityMatch[1] : '';
    location = postalCityMatch ? postalCityMatch[2] : addressRaw.split('\n').pop().trim();
  }
  const mapRouteMatch = html.match(/google\.com\/maps\/dir\/\/([^"']+?)(?:\/@|["'])/i);
  const mapRoute = mapRouteMatch
    ? decodeURIComponent(mapRouteMatch[1]).replace(/\+/g, ' ')
    : '';
  const addressCountry = /\b(?:Schweiz|Switzerland|Suisse|Svizzera)\b/i.test(mapRoute)
    ? 'CH'
    : /\bLiechtenstein\b/i.test(mapRoute)
      ? 'LI'
      : /\bDeutschland\b/i.test(mapRoute)
        ? 'DE'
        : /(?<![\p{L}\p{N}])Österreich(?![\p{L}\p{N}])/iu.test(mapRoute)
          ? 'AT'
          : '';

  if (!description || description.length < 30) return null;

  return {
    title,
    description,
    company: company || brandName || '',
    location,
    postalCode,
    addressCountry,
    contractType,
    pensum,
    language,
  };
}

// ── fetch helpers ─────────────────────────────────────────────────────

/**
 * Fetch all job URLs from the Bell Food Group job sitemap.
 * Returns parsed German job entries.
 */
export async function fetchHilconaJobUrls(timeoutMs = 15000, { fetchImpl = fetchBellFoodGroup } = {}) {
  let xml;
  try {
    // Retry the source over the runner's ordinary egress. Do not route this
    // request through a proxy: a persistent connection failure must remain
    // visible with its original cause rather than being masked by alternate
    // egress. The XML body remains raw for the strict completeness parser.
    xml = await fetchWithRetry(async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(SITEMAP_URL, {
          headers: { 'User-Agent': UA, Accept: 'application/xml, text/xml' },
          signal: controller.signal,
        });
        if (!response.ok) throw makeHilconaHttpError(SITEMAP_URL, response.status);
        return await response.text();
      } finally {
        clearTimeout(timer);
      }
    }, { label: 'Hilcona job sitemap' });
  } catch (err) {
    const kind = transportErrorKind(err);
    console.warn(`⚠️ Failed to fetch Bell Food Group job sitemap [${kind}]: ${describeCauseChain(err)}`);
    // A fetch failure is not an empty listing: let the crawler pipeline
    // classify it (connection-level soft exit or HTTP error) instead of
    // publishing a cause-less no-jobs-parsed abort.
    throw err;
  }

  const listing = parseHilconaSitemap(xml);
  console.log(
    `🧾 Hilcona sitemap complete: ${listing.sourceEntryCount} source entries, `
    + `${listing.jobs.length} unique German jobs, ${listing.otherLocaleCount} translated entries, `
    + `${listing.offOriginCount} off-origin entries rejected.`,
  );
  if (listing.sourceEntryCount === 0) {
    return markAuthoritativeEmptySnapshot([], 'validated Bell Food Group sitemap contains zero source entries');
  }
  return listing.jobs;
}

/**
 * Fetch and parse a single Bell Food Group job detail page.
 */
export async function fetchHilconaDetailPage(url, timeoutMs = 15000, { fetchImpl = fetchBellFoodGroup } = {}) {
  const safeUrl = normalizeHilconaJobUrl(url);
  if (!safeUrl) return null;
  const requestedId = extractHilconaJobId(safeUrl);
  if (!requestedId) throw new Error(`Hilcona detail URL has no stable numeric source ID: ${safeUrl}`);
  try {
    return await fetchWithRetry(async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(safeUrl, {
          headers: { 'User-Agent': UA, Accept: 'text/html' },
          signal: controller.signal,
        });
        if (!res.ok) throw makeHilconaHttpError(safeUrl, res.status);
        const responseUrl = String(res.url || '').trim();
        const responseId = extractHilconaJobId(responseUrl);
        if (!responseId || responseId !== requestedId) {
          throw new Error(
            `Hilcona detail redirect identity mismatch: requested source ID ${requestedId}, `
            + `final URL ${responseUrl || '(missing)'}.`,
          );
        }
        const html = await res.text();
        const detail = parseHilconaDetailHtml(html);
        if (!detail) throw new Error(`Hilcona detail page could not be parsed: ${safeUrl}`);
        return detail;
      } finally {
        clearTimeout(timer);
      }
    }, {
      label: `Hilcona detail ${safeUrl}`,
    });
  } catch (error) {
    const kind = transportErrorKind(error);
    console.warn(`⚠️ Hilcona detail fetch/parse failed [${kind}]: ${describeCauseChain(error)}`);
    throw error;
  }
}
