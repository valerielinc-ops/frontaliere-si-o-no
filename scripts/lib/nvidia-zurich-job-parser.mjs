#!/usr/bin/env node
/**
 * NVIDIA (ufficio Zurich) job parser — Workday ATS.
 *
 * Tenant host: nvidia.wd5.myworkdayjobs.com
 * Site path:   NVIDIAExternalCareerSite
 * Career URL:  https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite
 *
 * NVIDIA's global Workday tenant lists ~2000 open roles worldwide. Its only
 * Swiss office is Zurich (R&D hub). We filter with the tenant's
 * `locationHierarchy1` facet for "Switzerland"
 * (id `2fcb99c455831013ea52e9ef1a0032ba`, verified live: 36/2000 postings) —
 * this tenant has no `locationCountry`/`locationHierarchy2`-per-city facet,
 * only the country-level rollup.
 *
 * NVIDIA posts most reqs to MANY countries simultaneously (a single req is
 * often listed as e.g. "Germany, Remote" primary + ["UK, Remote",
 * "Switzerland, Remote"] additional locations). The listing endpoint's
 * `locationsText` only ever says "N Locations" for these — the real
 * location list lives on the detail endpoint (`jobPostingInfo.location` +
 * `.additionalLocations`), which we already fetch for the description body.
 * The primary detail location is authoritative for publication; an additional
 * location cannot turn a foreign-primary requisition into a Zurich job.
 * The published municipality is the one the primary names ("Switzerland,
 * Zurich" → Zürich / ZH). A primary that names no municipality — "Switzerland,
 * Remote", a country plus a work mode — is skipped: it used to be stamped
 * Zürich / ZH too, a place the source does not name (issue 9839).
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllNvidiaZurichJobs() — Fetch and parse all Swiss jobs
 *   - isNvidiaZurichJob()        — Match jobs belonging to this company
 *   - isTrustedDomain()          — Validate URLs belong to NVIDIA / Workday tenant
 *   - NVIDIA_ZURICH_KEY / _COMPANY_NAME / _COMPANY_DOMAIN constants
 */
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang, isLocationExplicitlyForeign } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import {
  buildWorkdayApiBase,
  createWorkdayRequestContext,
  fetchWorkdayJobs,
  fetchWorkdayJobDescriptionText,
  fetchWorkdayJobDetail,
  workdayPostingDateFields,
  extractWorkdayJobIdentity,
  WorkdayAuthError,
  getWorkdayLocationCandidates,
} from './ats-clients/workday-client.mjs';
import {
  isSwissLocationText,
  swissCityFromLocationField,
  swissMunicipalityCantons,
} from './target-swiss-locations.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const NVIDIA_ZURICH_KEY = 'nvidia-zurich';
export const NVIDIA_ZURICH_COMPANY_NAME = 'NVIDIA (ufficio Zurich)';
export const NVIDIA_ZURICH_COMPANY_DOMAIN = 'nvidia.com';

const WORKDAY_TENANT_HOST = 'nvidia.wd5.myworkdayjobs.com';
const WORKDAY_SITE_PATH = 'NVIDIAExternalCareerSite';
const WORKDAY_API_BASE = buildWorkdayApiBase(WORKDAY_TENANT_HOST, WORKDAY_SITE_PATH);
const WORKDAY_PUBLIC_BASE = `https://${WORKDAY_TENANT_HOST}/en-US/${WORKDAY_SITE_PATH}`;

const CAREER_URL = `https://${WORKDAY_TENANT_HOST}/${WORKDAY_SITE_PATH}`;

// `locationHierarchy1` facet value for "Switzerland" on the NVIDIA tenant —
// verified live via POST {API_BASE}/jobs with searchText:'' and inspecting
// the returned `facets[].values` (this tenant has no `locationCountry`
// facet, unlike most Workday tenants).
const SWITZERLAND_FACET_ID = '2fcb99c455831013ea52e9ef1a0032ba';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function isSwissLocationCandidate(locationText) {
  const text = String(locationText || '');
  // Workday sometimes joins the country code to a canton/postal suffix
  // (`CH-ZH`, `CHE-8002`). Tokenize on the hyphen too, but do not treat an
  // arbitrary internal code such as `CH-WID` as a country signal: only the
  // observed canton/postal shapes are accepted in the hyphenated branch.
  const tokens = text.split(/[\s,;|/-]+/);
  const hasStandaloneSwissCountryCode = tokens.some((token) =>
    /^(?:ch|che|756)$/i.test(token)
    && new RegExp(`(?:^|[\\s,;|/])${token}(?=$|[\\s,;|/])`, 'i').test(text),
  );
  const hasHyphenatedSwissCountryCode = /\b(?:ch-[a-z]{2}|che-\d{4})\b/i.test(text);
  return /\b(?:switzerland|schweiz|suisse|svizzera)\b/i.test(text)
    || hasStandaloneSwissCountryCode
    || hasHyphenatedSwissCountryCode
    || isSwissLocationText(text);
}

export function hasNvidiaSwissLocation(info = {}, listingLocation = '') {
  return getWorkdayLocationCandidates(info, listingLocation).some(isSwissLocationCandidate);
}

/**
 * Whether the req's OWN primary workplace is Swiss.
 *
 * `hasNvidiaSwissLocation` answers a different question — «does this req touch
 * Switzerland ANYWHERE», over the union of `location` + `additionalLocations` +
 * `jobRequisitionLocation` + the listing summary (see
 * `getWorkdayLocationCandidates`). That union is the right predicate for the
 * facet, and its tests pin it deliberately: a Berlin req that also lists
 * «Zurich, Switzerland» among its additional locations IS Switzerland-tagged.
 * It is the wrong predicate for deciding what to PUBLISH, because NVIDIA lists
 * most reqs against several countries at once: the union is true while the
 * workplace is in Germany, Poland or the UK, and the record still went out
 * stamped `Zürich / ZH / CH`.
 *
 * Measured 2026-09-19 on the published slice `data/jobs/by-crawler/nvidia-zurich.json`
 * (35 records, 1 distinct location — `Zürich` — for all of them): 21 of the 35
 * carried a NON-Swiss primary location in their own Workday path — 5
 * France-Remote, 4 Poland-Remote, 3 Germany-Munich, 2 Germany-Berlin, 2
 * UK-Remote, 2 UK-Cambridge, 1 each Italy-Remote, Spain-Remote and
 * Germany-Remote. Only 10 were Switzerland-Zurich and 4 Switzerland-Remote.
 * Those 21 are what `audit-parser-quality.mjs --strict --check-source-details`
 * reports as «2/2 authoritative source location mismatches» on run
 * 35405505394, and they are foreign vacancies served to a Swiss cross-border
 * audience as Zürich jobs.
 *
 * Only the req's own primary location licenses that stamp. Fail-closed: a req
 * whose primary location is unreadable is skipped rather than defaulted to the
 * hub city — the same rule the shared Workday factory already applies («keep
 * raw empty so the guard drops it», `workday-swiss-job-parser-common.mjs`).
 */
export function hasNvidiaSwissPrimaryLocation(info = {}) {
  return resolveNvidiaPrimarySwissLocation(info) !== null;
}

/**
 * The municipality and canton a req may be PUBLISHED under, or `null`.
 *
 * A Swiss primary is necessary but not sufficient: the record needs a
 * municipality the primary itself names. `Switzerland, Remote` is Swiss and
 * names none, and it used to go out as `Zürich / ZH` because every accepted
 * req got the hub city (issue 9839; on 2026-09-25 the published slice carried
 * 8 such records and the live board 7 such reqs, 3 of them with `Switzerland,
 * Zurich` as an ADDITIONAL location — which, as for a foreign primary, does
 * not license the stamp). Unknown geography stays fail-closed: no hub-city
 * default. A remote record without a municipality is not an option either,
 * because every JobPosting the site emits carries an `addressLocality`
 * (`build-plugins/shared/jobPostingSchema.ts`, `resolveAddress`), which would
 * be filled from a fallback address. A municipality shared by several cantons
 * is ambiguous without a canton in the source, and is skipped too.
 */
export function resolveNvidiaPrimarySwissLocation(info = {}) {
  const primary = getWorkdayLocationCandidates({ location: info?.location }, '')[0] || '';
  if (!primary || isLocationExplicitlyForeign(primary) || !isSwissLocationCandidate(primary)) return null;
  const city = swissCityFromLocationField(primary);
  const cantons = city ? swissMunicipalityCantons(city) : [];
  return cantons.length === 1 ? { city, canton: cantons[0] } : null;
}

/* ── Company Matchers ──────────────────────────────────────── */

export function isNvidiaZurichJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === NVIDIA_ZURICH_KEY ||
    key.startsWith('nvidia-zurich') ||
    company.includes('nvidia') ||
    url.includes('nvidia.com') ||
    url.includes(WORKDAY_TENANT_HOST)
  );
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'nvidia.com' ||
      host.endsWith('.nvidia.com') ||
      host === WORKDAY_TENANT_HOST ||
      host.endsWith('.myworkdayjobs.com')
    );
  } catch {
    return false;
  }
}

/* ── Category / experience / employment heuristics ──────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(sales|account|business\s*develop|territory)/.test(t)) return 'Vendite';
  if (/\b(market|brand|communit|content)/.test(t)) return 'Marketing';
  if (/\b(hr|human|talent|recruit|people)/.test(t)) return 'Risorse Umane';
  if (/\b(finance|account|controller|tax|treasur)/.test(t)) return 'Finanza';
  if (/\b(legal|counsel|attorney|compliance)/.test(t)) return 'Legale';
  if (/\b(supply|logist|procurement|purchas)/.test(t)) return 'Logistica';
  if (/\b(program\s*manag|project\s*manag|product\s*manag)/.test(t)) return 'Gestione Progetti';
  if (/\b(research|scientist|phd)/.test(t)) return 'Ricerca';
  if (/\b(engineer|developer|architect|software|compiler|kubernetes|devops|it\b|cloud|network|system)/.test(t)) return 'Ingegneria';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|internship|new\s*college\s*grad|university|graduate)/.test(t)) return 'intern';
  if (/\b(junior|jr\.?|entry)/.test(t)) return 'junior';
  if (/\b(senior|sr\.?|principal|staff|lead|head|director|manager|chief)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(timeType = '') {
  const t = normalize(timeType);
  if (/part.?time/.test(t)) return 'PART_TIME';
  if (/full.?time/.test(t)) return 'FULL_TIME';
  return 'FULL_TIME';
}

/* ── Workday fetcher ──────────────────────────────────────────
 * NVIDIA lists most reqs against several countries at once. We filter the
 * listing to the Switzerland facet, then confirm on the detail payload
 * (already fetched for the description) that "Switzerland" genuinely
 * appears in `location`/`additionalLocations` before keeping the job.
 */
async function fetchJobListings(requestContext) {
  const out = [];
  try {
    for await (const posting of fetchWorkdayJobs(WORKDAY_API_BASE, {
      requestContext,
      appliedFacets: { locationHierarchy1: [SWITZERLAND_FACET_ID] },
      maxPages: 100000,
    })) {
      const id = extractWorkdayJobIdentity(posting, {
        apiBase: WORKDAY_API_BASE,
        publicBase: WORKDAY_PUBLIC_BASE,
        company: NVIDIA_ZURICH_COMPANY_NAME,
      });
      out.push({
        title: id.title,
        url: id.applyUrl,
        ...workdayPostingDateFields(posting),
        externalPath: id.externalPath,
        jobReqId: id.jobReqId,
      });
    }
  } catch (err) {
    if (err instanceof WorkdayAuthError) {
      console.error(`❌ Workday anti-bot block: ${err.message}`);
      return [];
    }
    throw err;
  }
  return out;
}

/**
 * Fetch all NVIDIA (ufficio Zurich) jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 */
async function fetchAllNvidiaZurichJobsWithContext(requestContext) {
  console.log(`🔍 Fetching ${NVIDIA_ZURICH_COMPANY_NAME} jobs`);
  console.log(`   Source: ${CAREER_URL}`);
  console.log(`   Workday: ${WORKDAY_API_BASE}\n`);

  const listings = await fetchJobListings(requestContext);
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No Swiss (Zurich) job listings returned from Workday API.');
    return [];
  }

  console.log(`  📋 Switzerland-tagged listings found: ${listings.length}`);

  const jobs = [];
  let withoutBody = 0;
  for (const listing of listings) {
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) continue;

    // Detail payload carries the real location list — the listing endpoint
    // only reports "N Locations" for these multi-country reqs.
    const detail = await fetchWorkdayJobDetail(WORKDAY_API_BASE, listing.externalPath, { requestContext });
    const info = detail?.jobPostingInfo || {};
    // The req's OWN primary workplace, not the union of every country it is
    // cross-posted to — see hasNvidiaSwissPrimaryLocation for the measurement.
    // The description rescue that used to sit here was removed with it: NVIDIA
    // names Zurich in the boilerplate of reqs worked anywhere, so «a Swiss city
    // appears in the description» corroborated nothing about the workplace.
    const primaryLocation = resolveNvidiaPrimarySwissLocation(info);
    if (!primaryLocation) {
      // Facet match without a Swiss municipality in the PRIMARY location on
      // detail (foreign primary, or `Switzerland, Remote`) — skip rather than
      // publish a place the source does not name.
      const primaryText = getWorkdayLocationCandidates({ location: info?.location }, '')[0] || 'none';
      console.log(`  ⏭️  Skipped (primary location names no Swiss municipality: ${primaryText}): ${title}`);
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }

    const location = primaryLocation.city;
    const canton = primaryLocation.canton;
    const publicUrl = listing.url || CAREER_URL;

    const html = String(info.jobDescription || '').trim();
    const detailDescription = html
      ? stripHtml(html).replace(/[ \t]+/g, ' ').replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
      : await fetchWorkdayJobDescriptionText(WORKDAY_API_BASE, listing.externalPath, stripHtml, { requestContext });
    await new Promise((r) => setTimeout(r, 400));

    // Only the posting's own text is published (issue 5253): a req whose
    // Workday detail has no body used to go out as a synthetic "Key details"
    // stub (location, employer, "apply on the portal"); it is not published
    // any more.
    if (!meetsSourceBodyFloor(detailDescription)) {
      console.log(`  ⏭️  No vacancy text in the Workday detail, not published: ${title}`);
      withoutBody += 1;
      continue;
    }
    const descriptionText = detailDescription;

    const sourceLang = detectLang(descriptionText || title, 'en');
    const jobSlug = slugify(`${title} ${NVIDIA_ZURICH_KEY} ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      id: `${NVIDIA_ZURICH_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: NVIDIA_ZURICH_COMPANY_NAME,
      companyKey: NVIDIA_ZURICH_KEY,
      companyDomain: NVIDIA_ZURICH_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      // Newly-discovered jobs ship with source-locale-only fields. The shared
      // AI-localization step clears this flag when it fills the remaining 3
      // locales; if it can't, translate-pending.yml picks the job up.
      needsRetranslation: true,
      location,
      canton,
      url: publicUrl,
      source: `${NVIDIA_ZURICH_COMPANY_NAME} Dedicated Parser (Workday)`,
      sourceLang,
      crawledAt: new Date().toISOString(),

      addressLocality: location,
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: 'full-time',
      employmentType: detectEmploymentType(info.timeType || ''),
      experienceLevel: detectExperienceLevel(title),
      sector: 'Tecnologia / Semiconduttori',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates(listing, workdayPostingDateFields({ jobPostingInfo: info })),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    if (listing.jobReqId) job.jobReqId = listing.jobReqId;

    jobs.push(job);
  }

  if (withoutBody > 0) {
    console.log(`  ⏭️  ${withoutBody} req(s) without vacancy text in the Workday detail — not published.`);
  }
  console.log(`\n📋 Total ${NVIDIA_ZURICH_COMPANY_NAME} jobs discovered: ${jobs.length}`);
  return jobs;
}

export async function fetchAllNvidiaZurichJobs() {
  const requestContext = createWorkdayRequestContext(WORKDAY_API_BASE);
  try {
    return await fetchAllNvidiaZurichJobsWithContext(requestContext);
  } finally {
    await requestContext.close();
  }
}
