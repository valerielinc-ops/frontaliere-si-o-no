#!/usr/bin/env node
/**
 * KSML — Kantonaler Stellenmarkt für Lehrerinnen und Lehrer (Kanton Bern) parser.
 *
 * Public portal: https://www.bkd.apps.be.ch/ksml/
 *
 * The Bern education directorate publishes a summary array at ws/stellen
 * and the full posting at ws/stellen/{id}. The Angular detail route is
 * stellen/ad/{id}. Contact blocks are only used to recover street lines.
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllKsmlJobs()   — Fetch and parse all jobs
 *   - isKsmlJob()          — Match jobs belonging to this company
 *   - isTrustedDomain()    — Validate URLs belong to this company
 *   - slugify() / stripHtml() — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { slugify, stripHtml, normalizeSpace, normalizeDescriptionSpace, normalizeDescriptionBullets } from './crawler-template.mjs';
import { appendSlugDisambiguator } from './dedicated-crawler-common.mjs';
import { fetchWithRetry, RETRYABLE_STATUS } from './transient-fetch.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { residentialStoreServes, withResidentialStore } from './residential-store-gate.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const KSML_KEY = 'ksml';
export const KSML_COMPANY_NAME = 'KSML — Kantonaler Stellenmarkt für Lehrerinnen und Lehrer (Kanton Bern)';
export const KSML_COMPANY_DOMAIN = 'www.bkd.apps.be.ch';

const CAREER_URL = `https://${KSML_COMPANY_DOMAIN}/ksml/`;
const API_URL = `${CAREER_URL}ws/stellen`;
const DEFAULT_CANTON = 'BE';
const DEFAULT_ADDRESS_REGION = 'BE';

const USER_AGENT = process.env.JOBS_CRAWLER_USER_AGENT
  || 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function detailUrlFor(stelleId) {
  return `${CAREER_URL}stellen/ad/${stelleId}`;
}

/* ── Company Matchers ──────────────────────────────────────── */

export function isKsmlJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');

  return (
    key === KSML_KEY ||
    key.startsWith('ksml') ||
    company.includes('ksml') ||
    company.includes('kantonaler stellenmarkt') ||
    isTrustedDomain(job?.url)
  );
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
    return url.hostname === 'ksml.apps.be.ch'
      || url.hostname.endsWith('.ksml.apps.be.ch')
      || (url.hostname === KSML_COMPANY_DOMAIN && url.pathname.startsWith('/ksml/'));
  } catch {
    return false;
  }
}

/* ── Source language ──────────────────────────────────────── */

// BKD marks French postings with F and German postings with D.
function sourceLangFromCode(code) {
  return String(code || '').trim().toUpperCase() === 'F' ? 'fr' : 'de';
}

/* ── Category / experience / employment detection ─────────── */

function detectCategory(funktionLabel = '') {
  const t = normalize(funktionLabel);
  if (/schulleitung|f[uü]hrungsfunktion/.test(t)) return 'Istruzione / Direzione scolastica';
  if (/klassenhilfe/.test(t)) return 'Istruzione / Assistenza in classe';
  if (/spez\.?\s*unterricht/.test(t)) return 'Istruzione / Sostegno pedagogico';
  if (/besondere volksschule/.test(t)) return 'Istruzione / Scuola speciale';
  return 'Istruzione / Docenza';
}

function detectExperienceLevel(funktionLabel = '') {
  const t = normalize(funktionLabel);
  if (/schulleitung|f[uü]hrungsfunktion/.test(t)) return 'senior';
  if (/klassenhilfe/.test(t)) return 'junior';
  return 'mid';
}

function detectEmploymentType(arbeitspensumLabel = '') {
  const t = normalize(arbeitspensumLabel);
  if (/vollzeit/.test(t)) return 'FULL_TIME';
  if (/teilzeit/.test(t)) return 'PART_TIME';
  return 'OTHER';
}

/* ── Street-address extraction from the `kontakt` free-text block ──
 * `kontakt` is PII-bearing (named contact person, phone, email) — used only
 * to recover a real street line, never rendered into the public description.
 */
const STREET_LINE_RE = /^([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ.\-' ]{2,40}\s\d{1,4}[a-zA-Z]?)$/;
const STREET_FALSE_POSITIVE_RE = /schulleit|zyklus|klasse\b|abteilung|team\b/i;

function extractStreetFromKontakt(kontakt = '') {
  const lines = String(kontakt || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    if (STREET_FALSE_POSITIVE_RE.test(line)) continue;
    const m = STREET_LINE_RE.exec(line);
    if (m) return normalizeSpace(m[1]);
  }
  return '';
}

/* ── Description builder (never includes `kontakt` — PII) ─────────── */

const SECTION_HEADERS = {
  de: { portrait: 'Porträt', aufgaben: 'Aufgaben', anforderungen: 'Anforderungen', wirBieten: 'Wir bieten' },
  fr: { portrait: 'Portrait', aufgaben: 'Tâches', anforderungen: 'Profil requis', wirBieten: 'Nous offrons' },
};

function buildDescription({ firmenportrait, aufgaben, anforderungen, wirBieten }, lang) {
  const headers = SECTION_HEADERS[lang] || SECTION_HEADERS.de;
  const parts = [];
  if (normalizeSpace(firmenportrait)) parts.push(`${headers.portrait}\n${firmenportrait.trim()}`);
  if (normalizeSpace(aufgaben)) parts.push(`${headers.aufgaben}\n${aufgaben.trim()}`);
  if (normalizeSpace(anforderungen)) parts.push(`${headers.anforderungen}\n${anforderungen.trim()}`);
  if (normalizeSpace(wirBieten)) parts.push(`${headers.wirBieten}\n${wirBieten.trim()}`);
  const raw = parts.join('\n\n');
  return normalizeDescriptionSpace(normalizeDescriptionBullets(raw));
}

/* ── HTTP ─────────────────────────────────────────────────── */

async function fetchStellenJson(url, waitForRequest) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  return fetchWithRetry(async () => {
    // A stored answer (residential page-store) never reaches the portal: it needs no pacing slot.
    if (!(await residentialStoreServes({ url }))) await waitForRequest();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await withResidentialStore(globalThis.fetch)(url, {
        redirect: 'error',
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        signal: controller.signal,
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} from ${url}`);
        err.status = res.status;
        err.retryable = RETRYABLE_STATUS.has(res.status);
        throw err;
      }
      let data;
      try {
        data = await res.json();
      } catch (parseErr) {
        const err = new Error(`Invalid JSON from ${url}: ${parseErr?.message || parseErr}`);
        err.retryable = true;
        err.cause = parseErr;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }, { label: `ksml ${url}` });
}

/* ── Main Fetch Function ──────────────────────────────────── */

/**
 * Fetch all KSML jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllKsmlJobs() {
  console.log(`🎓 Fetching ${KSML_COMPANY_NAME} jobs`);
  console.log(`   Source: ${API_URL}\n`);

  let nextRequestAt = 0;
  async function waitForRequest() {
    const wait = nextRequestAt - performance.now();
    if (wait > 0) await delay(Math.ceil(wait));
    nextRequestAt = performance.now() + 1000;
  }

  const rows = await fetchStellenJson(API_URL, waitForRequest);
  if (!Array.isArray(rows)) throw new Error('Unexpected KSML index shape (not an array)');
  console.log(`  ✓ Total rows: ${rows.length}`);

  const seenIds = new Set();
  for (const row of rows) {
    if (!Number.isSafeInteger(row?.id) || row.id <= 0) throw new Error('Invalid KSML index ID');
    if (seenIds.has(row.id)) throw new Error(`Duplicate KSML index ID ${row.id}`);
    seenIds.add(row.id);
  }

  const jobs = [];
  for (const row of rows) {
    const stelleId = row.id;
    const sb = await fetchStellenJson(`${API_URL}/${stelleId}`, waitForRequest);
    if (sb?.id !== stelleId || sb.publikationsstatus !== 'PUBLISHED' || typeof sb.stellentitel !== 'string') {
      throw new Error(`Inconsistent KSML detail for ${stelleId}`);
    }

    const title = normalizeSpace(stripHtml(sb.stellentitel));
    if (title.length < 3) throw new Error(`Inconsistent KSML detail title for ${stelleId}`);

    const organisation = normalizeSpace(sb.organisation?.name || '') || KSML_COMPANY_NAME;
    const postalCode = normalizeSpace(sb.organisation?.plz || row.plz || '') || '3000';
    const city = normalizeSpace(sb.organisation?.ort || row.ort || '') || 'Bern';
    const sourceLang = sourceLangFromCode(sb.inseratesprache);
    const detailUrl = detailUrlFor(stelleId);
    const streetAddress = extractStreetFromKontakt(sb.kontakt) || city;
    const arbeitspensumLabel = sb.arbeitspensum?.label?.de || '';
    const funktionLabel = sb.funktion?.label?.de || '';
    const employmentType = detectEmploymentType(arbeitspensumLabel);
    const contract = employmentType === 'PART_TIME' ? 'part-time' : 'full-time';

    const description = buildDescription(
      {
        firmenportrait: sb.firmenportrait,
        aufgaben: sb.aufgaben,
        anforderungen: sb.anforderungen,
        wirBieten: sb.wirBieten,
      },
      sourceLang,
    );
    // Only the posting's own text (issue 5253): no "<title> — Stelle bei
    // <Schule>, <Ort> (Kanton Bern). Publiziert auf dem Kantonalen
    // Stellenmarkt …" line (or its French twin) in place of a short body. A
    // body under the common 50-word floor gives no description (the shared
    // pipeline's thin-source path).
    const finalDescription = meetsSourceBodyFloor(description) ? description : '';

    const jobSlug = appendSlugDisambiguator(
      slugify(`${title} ${organisation} ${city}`),
      String(stelleId),
    );
    // Keep the persisted record ID derived from the historical URL.
    const historicalUrl = `https://www.ksml.apps.be.ch/ksml/?q=stellen/ad/${stelleId}`;
    const urlHash = createHash('sha1').update(historicalUrl).digest('hex').slice(0, 12);
    // publishedOn is publication evidence. createdOn and legacy erfassungTs are creation metadata.
    const publication = /^(\d{2})\.(\d{2})\.(\d{4})(?: \d{2}:\d{2})?$/.exec(sb.publishedOn || '');
    const publicationDay = publication ? `${publication[3]}-${publication[2]}-${publication[1]}` : '';

    const job = {
      // ── Required fields ──
      id: `${KSML_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      slugDisambiguator: String(stelleId),
      // The school/authority is the actual hiring organisation. Keep the
      // portal identity in `companyKey`/`source`, but expose the source
      // organisation to SERP metadata and JobPosting structured data.
      company: organisation,
      companyKey: KSML_KEY,
      companyDomain: KSML_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: finalDescription,
      descriptionByLocale: { [sourceLang]: finalDescription },
      location: city,
      canton: DEFAULT_CANTON,
      url: detailUrl,
      source: 'KSML Dedicated Parser (ws/stellen JSON API)',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: city,
      streetAddress,
      postalCode,
      addressRegion: DEFAULT_ADDRESS_REGION,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(funktionLabel),
      contract,
      employmentType,
      experienceLevel: detectExperienceLevel(funktionLabel),
      sector: 'Istruzione / Scuola pubblica',
      currency: 'CHF',
      featured: false,
      ...sourcePostingDateFields(publicationDay),
      applyUrl: detailUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  console.log(`\n📋 Total ${KSML_COMPANY_NAME} jobs discovered: ${jobs.length}`);
  return jobs;
}
