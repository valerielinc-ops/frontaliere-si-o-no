#!/usr/bin/env node
/**
 * Shared factory for Swiss employers using the **rexx systems** ATS
 * (rexx-systems.com GmbH, Hamburg DE — widely used by Swiss hospitals,
 * public administrations and mid-sized companies).
 *
 * Multi-tenant SaaS — each employer gets its own subdomain. Common shapes:
 *   - jobs.{slug}.ch / stellen.{slug}.ch
 *   - {slug}.recruiting.rexx-recruitment.com
 *
 * The public listing endpoint is always `/stellenangebote.html` (or `/`
 * which redirects there) and serves a fully server-rendered HTML page.
 *
 * Page anatomy
 * ────────────
 *   <div class="joboffer_container" onclick="window.location.href='{detailUrl}'">
 *     <div class="joboffer_title_text joboffer_box">
 *       <a target="_self" href="{detailUrl}">{TITLE}</a>
 *     </div>
 *     <!-- optional commented-out informations block with location -->
 *   </div>
 *
 * Detail-page anatomy (varies by tenant, but always headline-driven):
 *   <h1>{title}</h1>
 *   <h2>Ihre Aufgaben / Ihre Herausforderung / Aufgabengebiet</h2> {content}
 *   <h2>Ihr Profil / Anforderungen / Was Sie mitbringen</h2>      {content}
 *   <h2>Unser Angebot / Wir bieten</h2>                            {content}
 *   <h2>Interessiert?</h2>                                          {contact}
 *
 * The detail URL slug follows the pattern `/{Job-Slug}-de-j{NUMERIC_ID}.html`,
 * which we use as the stable job identifier.
 *
 * Known tenants in this codebase:
 *   - zgks      (Zuger Kantonsspital)
 *   - spital-schwyz
 *   - ksuri     (Kantonsspital Uri, served on stellen.ksuri.ch)
 */
import { settleVacancyLocations, VacancyLocationError } from './vacancy-location-exclusion.mjs';
import { createHash } from 'node:crypto';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify } from './crawler-template.mjs';
import { inferAnyCanton, inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { fetchWithRetry, RETRYABLE_STATUS } from './transient-fetch.mjs';
import {
  createSpecUrlPolicy,
  fetchFollowingValidatedRedirects,
} from './prospector/public-fetch-policy.mjs';
import {
  extractDetailFields as readRexxStructuredDetail,
  isSufficientVacancyDescription as hasPublishableRexxBody,
  jsonLdBlocks as readRexxStructuredBlocks,
} from './prospector/extract.mjs';
import { evaluateSourceBackedSwissGeography } from './prospector/location-evidence.mjs';
import { createSourceRecordQuarantine } from './source-record-quarantine.mjs';

const USER_AGENT = process.env.JOBS_CRAWLER_USER_AGENT
  || 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  uuml: 'ü', ouml: 'ö', auml: 'ä', Uuml: 'Ü', Ouml: 'Ö', Auml: 'Ä',
  szlig: 'ß', eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë',
  agrave: 'à', acirc: 'â', ccedil: 'ç', oelig: 'œ',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—',
  laquo: '«', raquo: '»', middot: '·', hellip: '…',
  // Extended Latin and punctuation entities observed on employer ATS pages.
  Aacute: 'Á', Acirc: 'Â', Agrave: 'À', Atilde: 'Ã', Aring: 'Å',
  aacute: 'á', acirc: 'â', atilde: 'ã', aring: 'å',
  AE: 'Æ', ae: 'æ', Ccedil: 'Ç',
  Eacute: 'É', Ecirc: 'Ê', Egrave: 'È', Euml: 'Ë',
  Iacute: 'Í', Icirc: 'Î', Igrave: 'Ì', Iuml: 'Ï',
  iacute: 'í', icirc: 'î', igrave: 'ì', iuml: 'ï',
  Ntilde: 'Ñ', ntilde: 'ñ', Oacute: 'Ó', Ocirc: 'Ô', Ograve: 'Ò',
  Oslash: 'Ø', Otilde: 'Õ', oacute: 'ó', ocirc: 'ô', ograve: 'ò',
  oslash: 'ø', otilde: 'õ', Uacute: 'Ú', Ucirc: 'Û', Ugrave: 'Ù',
  uacute: 'ú', ucirc: 'û', ugrave: 'ù', Yacute: 'Ý', yacute: 'ý',
  Yuml: 'Ÿ', yuml: 'ÿ', OElig: 'Œ',
  scaron: 'š', Scaron: 'Š', ccaron: 'č', Ccaron: 'Č', zcaron: 'ž', Zcaron: 'Ž',
  ncaron: 'ň', Ncaron: 'Ň', thinsp: ' ',
  bull: '•', dagger: '†', Dagger: '‡', permil: '‰', prime: '′', Prime: '″',
  euro: '€', deg: '°', sup2: '²', sup3: '³', frac12: '½', frac14: '¼', frac34: '¾',
};

function decodeEntities(s = '') {
  return String(s || '')
    .replace(/&([a-zA-Z]+);/g, (m, name) => Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : m)
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

// Title identity is compared through `normalizeTitleIdentity`: the rendered
// side has already been through `normalizeSpace`, while the structured side
// (JSON-LD) is raw. Collapsing internal runs keeps that comparison symmetric.
// Key comparisons deliberately use `normalizeKey` below and remain strict. A
// source that writes `Köchin  / Koch` with a double space in its JSON-LD title
// used to miss its own `<h1>`, leaving the posting unmatched and the vacancy
// with no address evidence at all (#7461).
function normalizeKey(s = '') {
  return String(s || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function normalizeTitleIdentity(s = '') {
  return normalizeSpace(s).toLowerCase();
}

async function fetchHtml(url, validateUrl) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  return fetchWithRetry(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFollowingValidatedRedirects(url, {
        validateUrl,
        requestOptions: {
          headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': USER_AGENT },
          signal: controller.signal,
          ...(validateUrl?.dispatcher ? { dispatcher: validateUrl.dispatcher } : {}),
        },
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} from ${url}`);
        err.status = res.status;
        err.retryable = RETRYABLE_STATUS.has(res.status);
        throw err;
      }
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }, { label: `rexx-systems ${url}` });
}

/* ── Listing extractor ───────────────────────────────────── */

/**
 * Extract jobs from a rexx-systems `/stellenangebote.html` page.
 *
 * @param {string} html
 * @returns {Array<{ id:string, title:string, detailUrl:string }>}
 */
export function parseRexxListing(html = '') {
  const out = [];
  const seen = new Set();
  // Some tenants use <div class="joboffer_container">, others <article class="joboffer_container">.
  // We just need the onclick href + the inner anchor text.
  const rx = /<(?:div|article)[^>]*class="joboffer_container"[^>]*onclick="window\.location\.href='([^']+)'"[^>]*>([\s\S]*?<a[^>]+href="[^"]+"[^>]*>[^<]+<\/a>)/g;
  let m;
  while ((m = rx.exec(html))) {
    const detailUrl = m[1];
    const inner = m[2];
    const linkMatch = inner.match(/<a[^>]+href="[^"]+"[^>]*>([^<]+)<\/a>/);
    if (!linkMatch) continue;
    const title = normalizeSpace(decodeEntities(linkMatch[1]));
    if (!title || title.length < 3) continue;
    // Extract numeric job id from `…-j{NUMBER}.html`
    const idMatch = detailUrl.match(/-j(\d+)\.html?$/i);
    if (!idMatch) continue;
    const id = idMatch[1];
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, title, detailUrl });
  }
  return out;
}

function parseRexxListingStartOffsets(html = '', listingUrl = '') {
  const offsets = new Set();
  let listing;
  try {
    listing = new URL(listingUrl);
  } catch {
    throw new Error('fetchRexxListingEntries: invalid listingUrl');
  }
  const linkRe = /<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>/gi;
  let match;
  while ((match = linkRe.exec(String(html || ''))) !== null) {
    const href = match[2].replace(/&amp;/gi, '&');
    try {
      const candidate = new URL(href, listingUrl);
      const sameListingPath = candidate.pathname === listing.pathname
        || (listing.pathname === '/' && candidate.pathname === '/stellenangebote.html');
      if (candidate.origin !== listing.origin || !sameListingPath) continue;
      const rawStart = candidate.searchParams.get('start');
      if (!rawStart || !/^\d+$/.test(rawStart)) continue;
      const start = Number(rawStart);
      if (Number.isSafeInteger(start) && start > 0) offsets.add(start);
    } catch {
      // Malformed or unrelated links cannot prove another listing page.
    }
  }
  return [...offsets].sort((a, b) => a - b);
}

/** Fetch each same-tenant listing page the source itself advertises. */
export async function fetchRexxListingEntries({
  listingUrl,
  fetchPage,
  pageSize,
  label = 'rexx systems',
  maxPages = 20,
} = {}) {
  if (!listingUrl || typeof fetchPage !== 'function') {
    throw new Error('fetchRexxListingEntries: listingUrl and fetchPage are required');
  }
  if (pageSize !== undefined && (!Number.isInteger(pageSize) || pageSize < 1)) {
    throw new Error('fetchRexxListingEntries: pageSize must be a positive integer');
  }

  const pending = [0];
  const queued = new Set([0]);
  const requested = new Set();
  const seenIds = new Set();
  const entries = [];

  while (pending.length) {
    const start = pending.shift();
    if (requested.has(start)) continue;
    if (requested.size >= maxPages) {
      throw new Error(`${label} listing pagination exceeded ${maxPages} pages.`);
    }
    requested.add(start);

    const pageUrl = new URL(listingUrl);
    if (start > 0) pageUrl.searchParams.set('start', String(start));
    const html = await fetchPage(pageUrl.toString());
    const pageEntries = parseRexxListing(html);
    const linkedStarts = parseRexxListingStartOffsets(html, listingUrl);
    if (start > 0 && !pageEntries.length) {
      throw new Error(`${label} pagination advertised start=${start}, but that page contained no positions.`);
    }

    let added = 0;
    for (const entry of pageEntries) {
      if (seenIds.has(entry.id)) continue;
      seenIds.add(entry.id);
      entries.push(entry);
      added += 1;
    }
    if (pageEntries.length && !added) {
      throw new Error(`${label} pagination start=${start} repeated only previously observed positions.`);
    }

    const futureStarts = new Set([
      ...linkedStarts.filter((offset) => offset > start),
      ...pending.filter((offset) => offset > start),
    ]);
    if (pageSize && pageEntries.length >= pageSize && !futureStarts.size) {
      throw new Error(`${label} listing start=${start} is full but exposes no next page.`);
    }
    for (const offset of linkedStarts) {
      if (offset <= start || queued.has(offset)) continue;
      queued.add(offset);
      pending.push(offset);
    }
    console.log(`   📄 ${label} listing start=${start}: +${added} positions (total: ${entries.length})`);
  }

  return entries;
}

/* ── Detail extractor ────────────────────────────────────── */

// Headlines that introduce real job content (German). Order matters: we
// concatenate sections in source order, but only between these markers.
const CONTENT_HEADLINE_RX = /^(Ihre\s+Aufgaben|Ihre\s+Herausforderung|Aufgabengebiet|Aufgaben|Ihre\s+Tätigkeit|Tätigkeitsbeschreibung|Ihr\s+Profil|Ihr\s+\s*Profil|Anforderungen|Was\s+Sie\s+mitbringen|Ihre\s+Qualifikation|Unser\s+Angebot|Wir\s+bieten|Wir\s+bieten\s+Ihnen|Das\s+bieten\s+wir|Interessiert|Ihr\s+Kontakt|Ihre\s+Bewerbung|Über\s+uns|Deine\s+Aufgaben|Dein\s+Profil|Deine\s+Perspektiven|Deine\s+Herausforderung|Deine\s+Qualifikation|Deine\s+Tätigkeit|Wir\s+freuen\s+uns)\b/i;

// Headlines that signal the END of the job content (cookie consent etc.).
const STOP_HEADLINE_RX = /^(Notwendige\s+Cookies|Webstatistik|Soziale\s+Netzwerke|Cookie|Datenschutz|Impressum|Newsletter)\b/i;

function stripHtmlInline(raw = '') {
  return String(raw || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/li>/gi, '')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ');
}

function isRexxJobPosting(node) {
  const types = Array.isArray(node?.['@type']) ? node['@type'] : [node?.['@type']];
  return types.some((type) => normalizeKey(type) === 'jobposting');
}

function canonicalRexxUrl(value = '') {
  try {
    const url = new URL(value);
    url.hash = '';
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return url.toString();
  } catch {
    return '';
  }
}

function readRexxStructuredPosting(html, title, pageUrl) {
  const postings = readRexxStructuredBlocks(html).filter(isRexxJobPosting);
  const pageIdentity = canonicalRexxUrl(pageUrl);
  const postingsWithIdentity = postings.filter((posting) => canonicalRexxUrl(posting?.url || posting?.sameAs || ''));
  if (postingsWithIdentity.length > 0) {
    const identityMatches = postingsWithIdentity.filter((posting) => {
      const postingIdentity = canonicalRexxUrl(posting?.url || posting?.sameAs || '');
      return Boolean(pageIdentity && postingIdentity === pageIdentity);
    });
    if (identityMatches.length === 1) return identityMatches[0];
  }
  const candidates = postings.filter((posting) => {
    const postingIdentity = canonicalRexxUrl(posting?.url || posting?.sameAs || '');
    if (postingIdentity) return false;
    const titleMatches = title
      && normalizeTitleIdentity(decodeEntities(posting?.title || posting?.name || '')) === normalizeTitleIdentity(title);
    return titleMatches;
  });
  return candidates.length === 1 ? candidates[0] : null;
}

function readRexxStructuredDescription(posting) {
  const raw = posting?.description;
  if (typeof raw !== 'string') return '';
  return normalizeSpace(decodeEntities(stripHtmlInline(raw))).replace(/\s*•\s*/g, '\n• ');
}

/**
 * Extract title + description sections from a rexx-systems detail page.
 *
 * @param {string} html
 * @param {string} [pageUrl]
 * @returns {{
 *   title:string,
 *   description:string,
 *   sourceAddresses:Array<Object>,
 *   authoritativeLocationConflict:boolean,
 *   postedDate:string,
 *   datePosted:string,
 *   postingDateSource:string,
 *   employmentType:string,
 * }}
 */
export function extractRexxDetail(html = '', pageUrl = '') {
  if (!html || typeof html !== 'string') {
    return {
      title: '',
      description: '',
      sourceAddresses: [],
      authoritativeLocationConflict: false,
      ...mergeSourcePostingDates({}, {}),
      employmentType: '',
    };
  }

  // Strip noisy regions
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<nav[\s\S]*?<\/nav>/gi, '')
    .replace(/<header[\s\S]*?<\/header>/gi, '')
    .replace(/<footer[\s\S]*?<\/footer>/gi, '');

  // Title = <h1>
  const titleMatch = cleaned.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = titleMatch ? normalizeSpace(decodeEntities(stripHtmlInline(titleMatch[1]))) : '';
  const structuredPosting = readRexxStructuredPosting(html, title, pageUrl);
  const structured = structuredPosting
    ? readRexxStructuredDetail(html, pageUrl)
    : {
        title: '',
        description: '',
        locationCandidates: [],
        authoritativeLocationConflict: false,
        ...mergeSourcePostingDates({}, {}),
        employmentType: '',
      };
  const authoritativeTitle = title || normalizeSpace(decodeEntities(structuredPosting?.title || ''));

  // Walk all <h2>/<h3> headers in order; capture text between consecutive ones.
  const headers = [...cleaned.matchAll(/<h([23])[^>]*>([\s\S]*?)<\/h[23]>/gi)];
  const parts = [];
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i];
    const label = normalizeSpace(decodeEntities(stripHtmlInline(h[2])));
    if (STOP_HEADLINE_RX.test(label)) break;
    if (!CONTENT_HEADLINE_RX.test(label)) continue;
    const start = h.index + h[0].length;
    const end = i + 1 < headers.length ? headers[i + 1].index : cleaned.length;
    const inner = cleaned.slice(start, end);
    const text = normalizeSpace(decodeEntities(stripHtmlInline(inner))).replace(/\s*•\s*/g, '\n• ');
    if (!text) continue;
    parts.push(`${label}:\n${text}`);
  }

  const structuredDescription = readRexxStructuredDescription(structuredPosting);
  const headedDescription = parts.join('\n\n');
  const genericDescription = normalizeSpace(decodeEntities(structured.description || ''));
  const description = hasPublishableRexxBody(structuredDescription)
    ? structuredDescription
    : (hasPublishableRexxBody(headedDescription) ? headedDescription : genericDescription);

  return {
    title: authoritativeTitle,
    description,
    sourceAddresses: structured.locationCandidates || [],
    authoritativeLocationConflict: Boolean(structured.authoritativeLocationConflict),
    ...mergeSourcePostingDates({}, structured),
    employmentType: structured.employmentType || '',
  };
}

/* ── Classifiers ─────────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalizeTitleIdentity(title);
  if (/\b(pflege|pflegefach|stationsleitung|fage|spitex|nachtwache|geburts|hebamme)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(arzt|ärztin|oberarzt|chefarzt|leitend|medizin|chirurg|anästhes|onkolog|kardiolog|neurolog|pädiatr|gynäk|psychi|geriatr)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(labor|laborant|biomedizin|radiolog|röntgen|mtra|mrt|physiother|ergo|logopäd|rehabilit|apothek|pharma)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(praxisassistent|mpa|mfa)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(techni|haustechni|facility|wartung)/.test(t)) return 'Tecnica';
  if (/\b(it|software|develop|programm|system|informatik)/.test(t)) return 'IT';
  if (/\b(admin|sekret|buchhalt|sachbearbeiter|finanz|controll|account)/.test(t)) return 'Amministrazione';
  if (/\b(hr|human|personal|talent|recruit)/.test(t)) return 'Risorse Umane';
  if (/\b(küche|koch|gastro|hauswirtschaft|reinigung|hotellerie)/.test(t)) return 'Ospitalità';
  if (/\b(logist|magazz|lager|einkauf|transport)/.test(t)) return 'Logistica';
  if (/\b(lernend|praktik|ausbildung|apprenti)/.test(t)) return 'Formazione';
  return 'Sanità / Ospedali';
}

function detectExperienceLevel(title = '') {
  const t = normalizeTitleIdentity(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|lehrling|lernend|apprenti|unterassistent)/.test(t)) return 'intern';
  if (/\b(junior|jr|assistent)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|chef|verantwort|leiter|leitend|stationsleitung|oberarzt|chefarzt)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(title = '') {
  const t = normalizeTitleIdentity(title);
  const pct = t.match(/(\d{2,3})\s*[-–]\s*(\d{2,3})\s*%/) || t.match(/(\d{2,3})\s*%/);
  if (pct) {
    const maxPct = pct[2] ? parseInt(pct[2], 10) : parseInt(pct[1], 10);
    return maxPct < 80 ? 'PART_TIME' : 'FULL_TIME';
  }
  if (/teilzeit/.test(t)) return 'PART_TIME';
  if (/vollzeit/.test(t)) return 'FULL_TIME';
  return 'OTHER';
}

/* ── Factory ─────────────────────────────────────────────── */

/**
 * Create a rexx-systems parser for one hospital / employer.
 *
 * @param {Object} config
 * @param {string} config.companyKey
 * @param {string} config.companyName
 * @param {string} config.companyDomain        Corporate domain (e.g. `zgks.ch`).
 * @param {string} config.atsHost              Listing host (e.g. `jobs.zgks.ch`).
 * @param {string} [config.listingPath='/stellenangebote.html']
 * @param {string} config.defaultCanton        ISO canton (e.g. `ZG`).
 * @param {string} config.defaultCity
 * @param {string} config.defaultPostalCode
 * @param {string} [config.publicCareerUrl]    Corporate career landing URL.
 * @param {string} [config.defaultSourceLang='de']
 * @param {(description: string) => string} [config.readWorkplaceLocality] Extract an explicit locality from this tenant's vacancy text.
 */
export function createRexxSystemsParser(config) {
  const {
    companyKey,
    companyName,
    companyDomain,
    atsHost,
    listingPath = '/stellenangebote.html',
    defaultCanton,
    defaultCity,
    defaultPostalCode,
    publicCareerUrl,
    defaultSourceLang = 'de',
    readWorkplaceLocality,
  } = config;

  if (!companyKey || !companyName || !atsHost || !defaultCanton) {
    throw new Error('createRexxSystemsParser: missing required config');
  }

  const LISTING_URL = `https://${atsHost}${listingPath}`;
  const corporateHost = String(companyDomain || '').replace(/^www\./, '').toLowerCase();
  const atsHostLower = String(atsHost).toLowerCase();
  const sourceUrlPolicy = createSpecUrlPolicy({ seedUrls: [LISTING_URL] });

  /**
   * Distinguish an explicit foreign workplace from absent or unverifiable
   * location evidence. The caller handles conflicting evidence separately.
   *
   * @param {any} detail
   * @returns {{
   *   workplace: { location: string, canton: string, postalCode: string, streetAddress: string }|null,
   *   provenExclusion: boolean,
   * }}
   */
  function resolveRexxWorkplace(detail) {
    const unresolved = { workplace: null, provenExclusion: false };
    const excluded = { workplace: null, provenExclusion: true };
    const candidates = [...detail.sourceAddresses];
    const textLocality = candidates.length ? '' : readWorkplaceLocality?.(detail.description);
    if (textLocality) candidates.push({ addressLocality: textLocality });
    const isEmployerLabel = (candidate) => {
      const locality = normalizeSpace(candidate?.addressLocality || candidate?.location || '');
      const localityKey = normalizeKey(locality);
      const companyKeyNormalized = normalizeKey(companyName);
      return localityKey === companyKeyNormalized
        || companyKeyNormalized.includes(localityKey)
        || localityKey.includes(companyKeyNormalized);
    };
    const distinctCandidates = candidates.filter((candidate) => {
      const locality = normalizeSpace(candidate?.addressLocality || candidate?.location || '');
      return locality && !isEmployerLabel(candidate);
    });
    if (distinctCandidates.length) {
      const decision = evaluateSourceBackedSwissGeography(distinctCandidates);
      if (!decision.geography) return decision.explicitlyForeign ? excluded : unresolved;
      const locality = normalizeSpace(
        decision.candidate?.addressLocality || decision.geography.location || '',
      );
      return {
        workplace: {
          location: locality,
          canton: decision.geography.canton,
          postalCode: normalizeSpace(decision.candidate?.postalCode || ''),
          streetAddress: normalizeSpace(decision.candidate?.streetAddress || ''),
        },
        provenExclusion: false,
      };
    }

    const employerCandidate = candidates.find(isEmployerLabel);
    if (!employerCandidate) return unresolved;
    const candidatePostalCode = normalizeSpace(employerCandidate?.postalCode || '');
    const region = normalizeSpace(employerCandidate?.addressRegion || '');
    const country = normalizeSpace(employerCandidate?.addressCountry || employerCandidate?.country || '');
    if (country && !/^(?:ch|che|switzerland|schweiz|suisse|svizzera)$/i.test(country)) return excluded;
    const postalCorroborates = Boolean(
      candidatePostalCode && defaultPostalCode && candidatePostalCode === defaultPostalCode,
    );
    const regionCorroborates = Boolean(region && inferAnyCanton(region) === defaultCanton);
    if (!postalCorroborates && !regionCorroborates) return unresolved;
    const decision = evaluateSourceBackedSwissGeography([{
      ...employerCandidate,
      location: [defaultCity, region].filter(Boolean).join(', '),
      addressLocality: defaultCity,
    }]);
    if (!decision.geography || decision.geography.canton !== defaultCanton) {
      return decision.explicitlyForeign ? excluded : unresolved;
    }
    return {
      workplace: {
        location: defaultCity,
        canton: defaultCanton,
        postalCode: candidatePostalCode,
        streetAddress: normalizeSpace(employerCandidate?.streetAddress || ''),
      },
      provenExclusion: false,
    };
  }

  function isCompanyJob(job) {
    const key = normalizeKey(job?.companyKey || '');
    const url = normalizeKey(job?.url || '');
    if (key === companyKey) return true;
    if (corporateHost && url.includes(corporateHost)) return true;
    if (url.includes(atsHostLower)) return true;
    return false;
  }

  function isTrustedDomain(rawUrl = '') {
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      if (corporateHost && (host === corporateHost || host.endsWith(`.${corporateHost}`))) return true;
      if (host === atsHostLower) return true;
      return false;
    } catch {
      return false;
    }
  }

  async function fetchAllJobs() {
    console.log(`🏥 Fetching ${companyName} jobs`);
    console.log(`   Listing: ${LISTING_URL} (rexx systems)`);
    if (publicCareerUrl) console.log(`   Public:  ${publicCareerUrl}`);
    console.log();

    const entries = await fetchRexxListingEntries({
      listingUrl: LISTING_URL,
      fetchPage: (url) => fetchHtml(url, sourceUrlPolicy),
      label: companyName,
    });
    console.log(`  ✓ ${entries.length} jobs in listing`);
    if (!entries.length) return [];

    const settled = [];
    let detailHits = 0;
    // A record the source proves is not at the configured workplace is an
    // exclusion of THAT record, not of the batch: quarantine it and keep the
    // rest (#7459). The gates below that mean "the run never observed this
    // record" stay atomic — see `source-record-quarantine.mjs`.
    const quarantine = createSourceRecordQuarantine({ label: companyName, total: entries.length });

    for (const entry of entries) {
      let detailDescription = '';
      let detailTitle = '';
      let detail;
      try {
        const detailHtml = await fetchHtml(entry.detailUrl, sourceUrlPolicy);
        detail = extractRexxDetail(detailHtml, entry.detailUrl);
        detailDescription = detail.description;
        detailTitle = detail.title;
      } catch (err) {
        // fetch-failure-empty-ok: per-entry detail fetch shared by every rexx tenant: the batch stays atomic fail-closed instead of turning one delisted detail into a Crawler Failure
        console.log(`     ⚠ detail fetch failed for j${entry.id}: ${err.message}`);
        return [];
      } finally {
        await new Promise((r) => setTimeout(r, 200));
      }

      if (!hasPublishableRexxBody(detailDescription)) {
        console.log(`     ⚠ detail content rejected for j${entry.id}: missing or thin source description`);
        return [];
      }
      if (detailDescription) detailHits++;

      const title = detailTitle || entry.title;
      const description = detailDescription;
      const sourceLang = detectLang(description || title, defaultSourceLang);
      quarantine.observe();
      if (detail.authoritativeLocationConflict) {
        throw new Error(`${companyKey}: detail location evidence conflicts for vacancy j${entry.id}`);
      }
      const { workplace: resolvedWorkplace, provenExclusion } = resolveRexxWorkplace(detail);
      if (!resolvedWorkplace) {
        if (!provenExclusion) {
          const code = detail.sourceAddresses.length ? 'unverifiable' : 'missing';
          settled.push({ status: 'rejected', reason: new VacancyLocationError(`j${entry.id}`, code) });
          continue;
        }
        quarantine.reject(`j${entry.id}`, 'detail location rejected: source places this vacancy outside the configured workplace');
        settled.push({ status: 'fulfilled', value: null });
        continue;
      }
      const jobSlug = slugify(`${title} ${companyKey} ${defaultCity}`);
      const urlHash = createHash('sha1').update(entry.detailUrl).digest('hex').slice(0, 12);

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
        // Newly-discovered jobs ship with source-locale-only fields. The shared
        // AI-localization step clears this flag when it fills the other 3
        // locales; if it can't, `translate-pending.yml` picks them up.
        needsRetranslation: true,
        location: defaultCity,
        canton: inferSwissTargetCanton(defaultCity) || defaultCanton,
        ...{
          location: resolvedWorkplace.location,
          canton: resolvedWorkplace.canton,
        },
        url: entry.detailUrl,
        source: `${companyName} Dedicated Parser (rexx systems ${atsHostLower})`,
        sourceLang,
        crawledAt: new Date().toISOString(),

        addressLocality: defaultCity,
        addressRegion: defaultCanton,
        addressCountry: 'CH',
        country: 'CH',
        postalCode: defaultPostalCode,
        ...{
          addressLocality: resolvedWorkplace.location,
          addressRegion: resolvedWorkplace.canton,
          postalCode: resolvedWorkplace.postalCode,
          ...(resolvedWorkplace.streetAddress ? { streetAddress: resolvedWorkplace.streetAddress } : {}),
        },
        category: detectCategory(title),
        contract: 'full-time',
        employmentType: detectEmploymentType(title),
        ...(detail.employmentType ? { employmentType: detail.employmentType } : {}),
        experienceLevel: detectExperienceLevel(title),
        sector: 'Sanità / Ospedali',
        currency: 'CHF',
        featured: false,
        ...mergeSourcePostingDates({}, detail),
        applyUrl: entry.detailUrl,
        requirements: [],
        requirementsByLocale: { [sourceLang]: [] },
      };
      settled.push({ status: 'fulfilled', value: job });
    }

    const { values, locationExclusions } = settleVacancyLocations(companyKey, settled);
    const jobs = values.filter(Boolean);
    console.log(`\n📋 Total ${companyName} jobs discovered: ${jobs.length} (${detailHits}/${entries.length} with rich detail content)`);
    const publishable = quarantine.settle(jobs);
    if (publishable.length && locationExclusions.count) publishable.locationExclusions = locationExclusions;
    return publishable;
  }

  return { fetchAllJobs, isCompanyJob, isTrustedDomain };
}
