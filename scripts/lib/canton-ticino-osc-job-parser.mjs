#!/usr/bin/env node
/**
 * Canton Ticino — Organizzazione Sociopsichiatrica Cantonale (OSC)
 * and other Dipartimento della Sanità e della Socialità (DSS) postings
 * published on the official cantonal jobportal `concorsi.ti.ch`.
 *
 * The OSC operates the Clinica psichiatrica cantonale (CPC, Mendrisio) and
 * regional outpatient psychiatric services across Ticino. These jobs are
 * NOT discoverable via dedicated parsers (no standalone career page) — they
 * flow through the cantonal `Foglio Ufficiale` aggregator (rexx-systems CMS).
 *
 * Source:
 *   Listing: https://www.concorsi.ti.ch/
 *   Detail : https://www.concorsi.ti.ch/offerte-d'impieghi.html?yid={N}&sid={sid}
 *
 * Workflow:
 *  1. Fetch the listing index (~18 active concorsi).
 *  2. Extract `yid` ids + anchor text (title preview).
 *  3. For each yid, fetch the detail page.
 *  4. Filter to entries where:
 *       - body contains "Dipartimento della sanità e della socialità", OR
 *       - title/body references OSC, Mendrisio, CPC, sociopsichiatric*, EOC,
 *         ente ospedaliero, Clinica psichiatrica cantonale.
 *  5. Skip "Candidature spontanee" (non-job placeholder).
 *  6. Build description from the h2 sections (Compiti, Requisiti, Osservazioni,
 *     Condizioni di presentazione, Condizioni d'impiego, Scadenza).
 *
 * Stable id = yid (cantonal record id, stable for the lifetime of the concorso).
 *
 * Note: jobs are sub-allocated to the right canton (TI) but the location text
 * always reads "Mendrisio" for OSC; some DSS jobs may sit in Bellinzona/Lugano.
 */
import { createHash } from 'node:crypto';
import { extractJobPostingLd } from './jsonld-jobposting.mjs';
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify } from './crawler-template.mjs';
import {
  fetchHtml,
  decodeEntities,
  normalizeSpace,
  htmlToText,
  detectHealthcareCategory,
  detectHealthcareExperienceLevel,
  detectHealthcareEmploymentType,
} from './hospital-custom-html-helpers.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { createVacancyLocationBatch, resolveVacancyCanton } from './vacancy-canton.mjs';
import { isCantonTicinoOscPosting } from './crawler-company-ownership.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import {
  fetchTichDetailViaMorss,
  fetchTichPortalListingViaMorss,
} from './tich-morss-transport.mjs';
import {
  SOURCE_URL as OFFICIAL_LISTING_URL,
  OFFICIAL_LISTING_URLS,
  fetchTichOfficialListingViaTranslate,
  isTichOfficialListingHtml,
  isTichDiscoveryTransportFailure,
  createTichDiscoveryUnavailableError,
  parseConcorsiHtml,
} from '../scrape-concorsi-ti.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const CANTON_TICINO_OSC_KEY = 'canton-ticino-osc';
export const CANTON_TICINO_OSC_COMPANY_NAME =
  'Organizzazione Sociopsichiatrica Cantonale (OSC) — Cantone Ticino';
export const CANTON_TICINO_OSC_COMPANY_DOMAIN = 'concorsi.ti.ch';

const LISTING_URL = 'https://www.concorsi.ti.ch/';
const BASE_URL = 'https://www.concorsi.ti.ch';
const OFFICIAL_DETAIL_PATH = "/offerte-d'impieghi.html";

// Drop these entirely (placeholders / cross-dept).
const SKIP_TITLE_RE = /Candidatur[ae]\s+spontane|spontanbewerb/i;

/* ── Company matchers ──────────────────────────────────────── */

export function isCantonTicinoOscJob(job) {
  return isCantonTicinoOscPosting(job);
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'concorsi.ti.ch' || host.endsWith('.concorsi.ti.ch')
      || host === 'www.concorsi.ti.ch';
  } catch {
    return false;
  }
}

/* ── Helpers ───────────────────────────────────────────────── */

/**
 * Try to derive the city from the title/body text. Defaults to Mendrisio
 * (OSC headquarters / Clinica Psichiatrica Cantonale).
 */
function inferLocation(haystack) {
  const t = String(haystack || '');
  const cities = [
    ['Mendrisio', '6850'],
    ['Casvegno', '6850'],   // CPC campus inside Mendrisio
    ['Cademario', '6936'],  // OSC clinic
    ['Lugano', '6900'],
    ['Bellinzona', '6500'],
    ['Locarno', '6600'],
    ['Chiasso', '6830'],
    ['Coldrerio', '6877'],
  ];
  for (const [city, postal] of cities) {
    if (new RegExp(`\\b${city}\\b`, 'i').test(t)) return { city, postal };
  }
  return { city: 'Mendrisio', postal: '6850' };
}

/* ── Listing parser ────────────────────────────────────────── */

/**
 * Parse the index page; return [{ yid, anchorText }].
 */
export function parseConcorsiListingIndex(html = '') {
  const out = [];
  const seen = new Set();
  // Anchor:  <a href="https://www.concorsi.ti.ch/offerte-d'impieghi.html?yid=4091&amp;sid=…">title</a>
  const linkRe = /<a[^>]+href="([^"]*offerte-d[^"]*\?yid=(\d+)[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = linkRe.exec(html)) !== null) {
    const yid = m[2];
    if (seen.has(yid)) continue;
    seen.add(yid);
    const anchorText = normalizeSpace(
      decodeEntities(String(m[3]).replace(/<[^>]+>/g, '')),
    );
    out.push({ yid, anchorText });
  }
  return out;
}

/**
 * Parse the official Canton Ticino listing used when the Rexx portal cannot
 * be reached. Reuse the shared official-page parser, then validate the
 * consumer URL again at this boundary: only the canonical detail host/path
 * and a numeric yid are safe to hand to the OSC detail fetcher.
 */
export function parseOfficialConcorsiListing(html = '') {
  if (!isTichOfficialListingHtml(html)) return [];

  const out = [];
  const seen = new Set();
  for (const row of parseConcorsiHtml(html)) {
    if (!row?.title || typeof row.url !== 'string') continue;

    let detailUrl;
    try {
      detailUrl = new URL(row.url);
    } catch {
      continue;
    }

    let detailPath;
    try {
      detailPath = decodeURIComponent(detailUrl.pathname);
    } catch {
      continue;
    }
    if (
      detailUrl.protocol !== 'https:'
      || detailUrl.hostname !== 'www.concorsi.ti.ch'
      || detailPath !== OFFICIAL_DETAIL_PATH
    ) continue;

    const yid = detailUrl.searchParams.get('yid');
    if (!/^\d+$/.test(yid || '') || seen.has(yid)) continue;
    seen.add(yid);
    out.push({ yid, anchorText: normalizeSpace(row.title) });
  }
  return out;
}

export async function discoverCantonTicinoOscCandidates({
  timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000,
  fetchSourceHtml = fetchHtml,
  fetchTranslatedListing = fetchTichOfficialListingViaTranslate,
  fetchMorssListing = fetchTichPortalListingViaMorss,
} = {}) {
  let candidates = [];
  let indexError;
  const discoveryFailure = { transport: false, fatal: false };
  try {
    const indexHtml = await fetchSourceHtml(LISTING_URL, { timeoutMs });
    candidates = parseConcorsiListingIndex(indexHtml);
  } catch (err) {
    indexError = err;
    if (isTichDiscoveryTransportFailure(err)) discoveryFailure.transport = true;
    else discoveryFailure.fatal = true;
    console.warn(`  ⚠️  ${LISTING_URL} unavailable: ${err?.message || err}`);
  }

  if (candidates.length === 0) {
    let officialError;
    for (const officialUrl of OFFICIAL_LISTING_URLS) {
      if (candidates.length > 0) break;
      try {
        const officialHtml = await fetchSourceHtml(officialUrl, { timeoutMs });
        candidates = parseOfficialConcorsiListing(officialHtml);
        if (candidates.length === 0) {
          throw new Error('Official Canton Ticino listing response was not a verified non-empty listing');
        }
        console.warn(
          `  ↪️  Using official Canton Ticino listing fallback: ${officialUrl}`,
        );
      } catch (err) {
        officialError = err;
        if (isTichDiscoveryTransportFailure(err)) discoveryFailure.transport = true;
        else discoveryFailure.fatal = true;
        console.warn(`  ⚠️  ${officialUrl} unavailable: ${err?.message || err}`);
      }
    }

    if (candidates.length === 0) {
      const translatedHtml = await fetchTranslatedListing(OFFICIAL_LISTING_URL, {
        timeoutMs,
        onExhausted: ({ transport, fatal } = {}) => {
          if (transport) discoveryFailure.transport = true;
          if (fatal) discoveryFailure.fatal = true;
        },
      });
      if (translatedHtml) {
        candidates = parseOfficialConcorsiListing(translatedHtml);
        if (candidates.length > 0) {
          console.warn(
            `  ↪️  Using official Canton Ticino listing via Google Translate fallback: ${OFFICIAL_LISTING_URL}`,
          );
        }
      }
    }

    if (candidates.length === 0) {
      const morssHtml = await fetchMorssListing(LISTING_URL, {
        timeoutMs: Math.max(timeoutMs, 30_000),
      });
      if (morssHtml) {
        candidates = parseConcorsiListingIndex(morssHtml);
        if (candidates.length > 0) {
          console.warn(`  ↪️  Using Canton Ticino listing via Morss fallback: ${LISTING_URL}`);
          return { candidates, preferMorss: true };
        }
      }

      const message = indexError
        ? `Failed to fetch concorsi.ti.ch index and official Canton Ticino listing: ${indexError?.message || indexError}; ${officialError?.message || officialError}`
        : `Failed to parse or fetch official Canton Ticino listing: ${officialError?.message || officialError}`;
      if (discoveryFailure.transport && !discoveryFailure.fatal) {
        throw createTichDiscoveryUnavailableError(message, officialError || indexError);
      }
      throw new Error(message, { cause: officialError || indexError });
    }
  }

  return { candidates, preferMorss: false };
}

export async function fetchCantonTicinoOscDetail(
  detailUrl,
  {
    timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000,
    preferMorss = false,
    fetchSourceHtml = fetchHtml,
    fetchMorssDetail = fetchTichDetailViaMorss,
  } = {},
) {
  if (preferMorss) {
    const morssHtml = await fetchMorssDetail(detailUrl, {
      timeoutMs: Math.max(timeoutMs, 30_000),
    });
    if (morssHtml) return morssHtml;
  }

  try {
    return await fetchSourceHtml(detailUrl, { timeoutMs });
  } catch (error) {
    if (!preferMorss) {
      const morssHtml = await fetchMorssDetail(detailUrl, {
        timeoutMs: Math.max(timeoutMs, 30_000),
      });
      if (morssHtml) return morssHtml;
    }
    throw error;
  }
}

/* ── Detail parser ─────────────────────────────────────────── */

/**
 * Extract structured fields from a detail page.
 */
export function parseConcorsiDetail(html = '') {
  // h2 blocks in document order:
  //   [0] = Dipartimento della sanità e della socialità (or other dept name)
  //   [1] = concorso #/yy (e.g. 23/26)
  //   [2] = full title (long sentence)
  //   [3+] = Compiti, Requisiti, Osservazioni, Condizioni di presentazione,
  //          Condizioni d'impiego, Scadenza
  const heads = [];
  const headRe = /<h2[^>]*>([\s\S]*?)<\/h2>/gi;
  let hm;
  while ((hm = headRe.exec(html)) !== null) {
    const txt = normalizeSpace(
      decodeEntities(String(hm[1]).replace(/<[^>]+>/g, '')),
    );
    if (!txt || txt === '&nbsp;') continue;
    heads.push({ text: txt, start: hm.index, end: headRe.lastIndex });
  }
  if (heads.length === 0) return null;

  // Department = first heading that mentions "Dipartimento" OR first heading
  // (some non-DSS jobs use just the office name, e.g. "Controllo cantonale
  // delle finanze").
  let dept = '';
  let titleIdx = -1;
  for (let i = 0; i < heads.length; i += 1) {
    if (/^\d+\/\d+/.test(heads[i].text)) {
      titleIdx = i + 1; // title is the next non-empty h2
      if (i > 0) dept = heads[i - 1].text;
      break;
    }
  }
  if (titleIdx < 0 || titleIdx >= heads.length) return null;

  const title = heads[titleIdx].text;
  if (!title || title.length < 10) return null;

  // Body sections: everything from title.end to the next h2 (Compiti / etc),
  // and concatenate Compiti…Scadenza for the description.
  const sectionStart = heads[titleIdx].end;
  const sectionEnd = html.search(/<\/?(footer|nav|aside)/i);
  const bodyHtml = html.slice(sectionStart, sectionEnd > sectionStart ? sectionEnd : undefined);
  // Compiti/Requisiti are <ul><li> lists on the source page; htmlToText flattens
  // </li> to a bare newline, dropping the bullet so the description reads as flat
  // prose (fails the parser-quality structured-content check). Inject a newline +
  // bullet at each list item — same idiom as rexx-systems-job-parser-common.mjs —
  // so the bullet lands at line start even for a single-item list right after
  // inline text (a bare `<li>•` would depend on a preceding block close).
  const bulletedBodyHtml = bodyHtml.replace(/<li[^>]*>/gi, '\n• ');
  let text = htmlToText(bulletedBodyHtml);

  // sectionEnd only cuts on footer|nav|aside, so the inline navigation anchors
  // ("Indietro", "candidatura online »") leak into the description tail and end
  // up in the indexed JobPosting. Strip that trailing chrome cluster.
  text = text.replace(/\s*\bIndietro\b[\s·|]*candidatura\s+online\s*»?\s*$/i, '').trim();

  return { dept, title, text };
}

/* ── Main fetch ────────────────────────────────────────────── */

export async function fetchAllCantonTicinoOscJobs() {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;
  const requestDelayMs = Number(process.env.JOBS_CRAWLER_DELAY_MS) || 350;

  console.log(`🏥 Fetching ${CANTON_TICINO_OSC_COMPANY_NAME} jobs`);
  console.log(`   Source: ${LISTING_URL} (TI cantonal jobportal — filtered to DSS / OSC)\n`);

  const { candidates, preferMorss } = await discoverCantonTicinoOscCandidates({ timeoutMs });

  console.log(`  📋 Found ${candidates.length} active concorsi on index\n`);
  if (candidates.length === 0) return [];

  const locations = createVacancyLocationBatch('canton-ticino-osc');
  const jobs = [];

  for (const cand of candidates) {
    if (SKIP_TITLE_RE.test(cand.anchorText)) {
      console.log(`  ⏭  yid=${cand.yid} skipped (spontaneous): ${cand.anchorText.slice(0, 60)}`);
      continue;
    }

    const detailUrl = `${BASE_URL}/offerte-d'impieghi.html?yid=${cand.yid}`;
    let detailHtml;
    try {
      detailHtml = await fetchCantonTicinoOscDetail(detailUrl, { timeoutMs, preferMorss });
    } catch (err) {
      console.warn(`  ⚠️  yid=${cand.yid} detail fetch failed: ${err?.message || err}`);
      if (requestDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, requestDelayMs));
      }
      continue;
    }

    const detail = parseConcorsiDetail(detailHtml);
    if (!detail) {
      console.warn(`  ⚠️  yid=${cand.yid} no structured detail`);
      if (requestDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, requestDelayMs));
      }
      continue;
    }

    // Exact OSC ownership: generic DSS/health vacancies remain with the
    // cantonal-administration crawler even though they share this board.
    const haystack = `${detail.dept} ${detail.title} ${detail.text}`;
    if (!isCantonTicinoOscPosting(detail)) {
      console.log(`  ⏭  yid=${cand.yid} skipped (not OSC: ${detail.dept || 'no dept'})`);
      if (requestDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, requestDelayMs));
      }
      continue;
    }

    const title = detail.title;
    const loc = inferLocation(`${title} ${detail.text}`);
    // Only the bando's own text (issue 5253): no title/OSC/portal paragraphs
    // in place of a thin body nor appended to one under 100 words; a body
    // under the common 50-word floor gives no description (the shared
    // pipeline's thin-source path).
    const description = meetsSourceBodyFloor(detail.text) ? detail.text : '';

    const sourceLang = 'it';
    const jobSlug = slugify(`${title} ${CANTON_TICINO_OSC_KEY} ${loc.city}`);
    const urlHash = createHash('sha1').update(`${detailUrl}|${cand.yid}`).digest('hex').slice(0, 12);
    const employmentType = detectHealthcareEmploymentType(haystack);

    const canton = locations.resolve(cand.yid, () => resolveVacancyCanton(loc.city, {
      fallbackCanton: 'TI',
      inferCanton: inferSwissTargetCanton,
    }));
    if (canton === undefined) continue;

    jobs.push({
      id: `${CANTON_TICINO_OSC_KEY}-${cand.yid}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: CANTON_TICINO_OSC_COMPANY_NAME,
      companyKey: CANTON_TICINO_OSC_KEY,
      companyDomain: CANTON_TICINO_OSC_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      needsRetranslation: true,
      location: loc.city,
      canton,
      url: detailUrl,
      source: 'Canton Ticino OSC Dedicated Parser (rexx-systems jobportal, DSS filter)',
      sourceLang,
      crawledAt: new Date().toISOString(),

      addressLocality: loc.city,
      addressRegion: 'TI',
      addressCountry: 'CH',
      country: 'CH',
      postalCode: loc.postal,
      category: detectHealthcareCategory(haystack),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectHealthcareExperienceLevel(haystack),
      sector: 'Sanità / Ospedali',
      currency: 'CHF',
      featured: false,
      ...sourcePostingDateFields(extractJobPostingLd(detailHtml)?.datePosted),
      applyUrl: detailUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    });

    console.log(`  ✅ yid=${cand.yid} ${title.substring(0, 75)} → ${loc.city}`);

    // Polite pacing — cantonal site is small.
    if (requestDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, requestDelayMs));
    }
  }

  // Reconcile sourceLang via detectLang (Italian is canonical for TI canton).
  for (const j of jobs) {
    const detected = detectLang(j.description || j.title, 'it');
    if (detected !== j.sourceLang) {
      j.sourceLang = detected;
      j.titleByLocale = { [detected]: j.title };
      j.descriptionByLocale = { [detected]: j.description };
      j.slugByLocale = { [detected]: j.slug };
      j.requirementsByLocale = { [detected]: [] };
    }
  }

  console.log(`\n📋 Total ${CANTON_TICINO_OSC_COMPANY_NAME} jobs discovered: ${jobs.length}`);
  return locations.finish(jobs);
}
