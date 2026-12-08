#!/usr/bin/env node
/**
 * Kantonsspital Baden (KSB) job parser — Workday ATS.
 *
 * Tenant host: kantonsspitalbaden.wd3.myworkdayjobs.com
 * Site path:   ksb-careers (public, no `/en/` prefix needed at base level —
 *              the Workday client's `buildWorkdayApiBase` handles `/wday/cxs/`).
 *
 * Workday discovery (curl):
 *   curl https://kantonsspitalbaden.wd3.myworkdayjobs.com/de-DE/ksb-careers
 *
 * Public landing: https://www.ksb.ch/jobs-karriere/jobs (Next.js shell that
 *   pulls from Workday under the hood and surfaces the apply link to
 *   `kantonsspitalbaden.wd3.myworkdayjobs.com/ksb-careers/...`).
 *
 * KSB HQ: Im Ergel 1, 5404 Baden, AG.
 *
 * Workday returns `locationsCountry` facets; KSB only operates in
 * Switzerland so we leave the location filter empty (every posting is CH).
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllKsbJobs() — Fetch and parse all jobs
 *   - isKsbJob()        — Match jobs belonging to this company
 *   - isTrustedDomain() — Validate URLs belong to KSB / Workday tenant
 *   - KSB_KEY / _COMPANY_NAME / _COMPANY_DOMAIN constants
 */
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import {
  buildWorkdayApiBase,
  createWorkdayBrowserJsonFallback,
  fetchWorkdayJobs,
  fetchWorkdayJobDetailParts,
  fetchWorkdaySidebarText,
  workdayPostingDateFields,
  extractWorkdayJobIdentity,
  WorkdayAuthError,
} from './ats-clients/workday-client.mjs';
import { fetchWorkdayPrimarySwissLocation, fetchWorkdaySwissCanton } from './workday-swiss-job-parser-common.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const KSB_KEY = 'ksb';
export const KSB_COMPANY_NAME = 'Kantonsspital Baden (KSB)';
export const KSB_COMPANY_DOMAIN = 'ksb.ch';

const WORKDAY_TENANT_HOST = 'kantonsspitalbaden.wd3.myworkdayjobs.com';
const WORKDAY_SITE_PATH = 'ksb-careers';
const WORKDAY_API_BASE = buildWorkdayApiBase(WORKDAY_TENANT_HOST, WORKDAY_SITE_PATH);
const WORKDAY_PUBLIC_BASE = `https://${WORKDAY_TENANT_HOST}/de-DE/${WORKDAY_SITE_PATH}`;

const CAREER_URL = WORKDAY_PUBLIC_BASE;

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

export function isKsbJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === KSB_KEY ||
    key.startsWith('kantonsspital-baden') ||
    company.includes('kantonsspital baden') ||
    company === 'ksb' ||
    url.includes('ksb.ch') ||
    url.includes('kantonsspitalbaden.wd3.myworkdayjobs.com')
  );
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'ksb.ch' ||
      host.endsWith('.ksb.ch') ||
      host === WORKDAY_TENANT_HOST ||
      host.endsWith('.myworkdayjobs.com')
    );
  } catch {
    return false;
  }
}

/* ── Category / experience / employment heuristics ─────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(pflege|pflegefach|stationsleitung|fage|fachperson gesundheit|spitex|hebamme|nachtwache)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(arzt|ärztin|oberarzt|chefarzt|leitend|medizin|chirurg|anästhes|notfall|onkolog|kardiolog|neurolog)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(ops|operation|lagerung)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(labor|laborant|biomedizin|analyse)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(apothek|pharma)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(radiolog|röntgen|mtra|mrt)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(physiother|ergo|logopäd|rehabilit)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(praxisassistent|mpa)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(techni|haustechni|facility|wartung|maintenance)/.test(t)) return 'Tecnica';
  if (/\b(it|software|develop|programm|system|informatik)/.test(t)) return 'IT';
  if (/\b(admin|segret|buchhalt|sachbearbeiter|account|finanz|controll)/.test(t)) return 'Amministrazione';
  if (/\b(hr|human|personal|talent|recruit)/.test(t)) return 'Risorse Umane';
  if (/\b(küche|koch|gastro|hauswirtschaft|reinigung|hotellerie|haus.?dienst)/.test(t)) return 'Ospitalità';
  if (/\b(logist|magazz|lager|einkauf|transport)/.test(t)) return 'Logistica';
  if (/\b(market|kommunik)/.test(t)) return 'Marketing';
  if (/\b(lernend|praktik|ausbildung|apprenti|doktorand)/.test(t)) return 'Formazione';
  return 'Sanità / Ospedali';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti|doktorand|phd)/.test(t)) return 'intern';
  if (/\b(junior|jr|assistent)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab|leiter|leitend|stationsleitung|oberarzt|chefarzt|executive)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(text = '') {
  const t = normalize(text);
  if (/\b(part.?time|teilzeit|tempo parziale|temps partiel)/.test(t)) return 'PART_TIME';
  if (/\b(full.?time|vollzeit|tempo pieno|temps plein)/.test(t)) return 'FULL_TIME';
  return 'OTHER';
}

/* ── Workday fetcher ───────────────────────────────────────── */

async function fetchJobListings(browserFallback) {
  const out = [];
  try {
    for await (const posting of fetchWorkdayJobs(WORKDAY_API_BASE, {
      // KSB only operates in Switzerland — no location filter needed.
      maxPages: 100000,
      publicUrl: WORKDAY_PUBLIC_BASE,
      ...(browserFallback ? { browserFallback } : {}),
    })) {
      const id = extractWorkdayJobIdentity(posting, {
        apiBase: WORKDAY_API_BASE,
        publicBase: WORKDAY_PUBLIC_BASE,
        company: KSB_COMPANY_NAME,
      });
      out.push({
        title: id.title,
        location: id.location,
        url: id.applyUrl,
        ...workdayPostingDateFields(posting),
        externalPath: id.externalPath,
        jobReqId: id.jobReqId,
        timeType: posting.timeType || '',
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

export async function fetchAllKsbJobs() {
  console.log(`🏥 Fetching ${KSB_COMPANY_NAME} jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  // KSB's public Workday page is German. If the direct CXS POST is blocked at
  // the transport boundary, the browser must bootstrap on that same locale so
  // the tenant supplies the cookies/config needed by the JSON request.
  const browserSession = createWorkdayBrowserJsonFallback(WORKDAY_API_BASE, {
    publicUrl: WORKDAY_PUBLIC_BASE,
  });
  try {
    const listings = await fetchJobListings(browserSession.request);
    if (!listings || listings.length === 0) {
      console.warn('⚠️ No job listings returned.');
      return [];
    }

    console.log(`  📋 Listings found: ${listings.length}`);

    // KSB's career site shows an "About us" sidebar next to every posting, and
    // Workday folds it into each posting's JSON-LD description. The CXS job
    // payload never carries it, so KSB's short postings (a two-line
    // "Spontanbewerbung", a 445-character OP-technician apprenticeship) were
    // published at 13-35 % of what the source page states (audit run
    // 36528331656). Read it once per run and append it to each posting body.
    const aboutText = await fetchWorkdaySidebarText(WORKDAY_API_BASE, stripHtml, {
      browserFallback: browserSession.request,
    });

  const jobs = [];
  let withoutBody = 0;
  for (const listing of listings) {
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) continue;

    // `listing.location` is '' for an "N Locations" roll-up: only the req's own
    // primary workplace (Baden, Muri, ...) may place it, never the Baden main
    // site (issue 9842: no HQ fallback on unknown geography).
    const location = normalizeSpace(listing.location || '')
      || await fetchWorkdayPrimarySwissLocation(WORKDAY_API_BASE, listing.externalPath, {
        browserFallback: browserSession.request,
      });
    const canton = location ? await fetchWorkdaySwissCanton(WORKDAY_API_BASE, listing.externalPath, location, {
      browserFallback: browserSession.request,
    }) : '';
    if (!canton) {
      console.log(`  ⏭️  Skipped location without a Swiss canton: ${listing.location || '(roll-up without Swiss primary)'} — ${title}`);
      continue;
    }
    const publicUrl = listing.url || CAREER_URL;

    // Workday listing endpoint NEVER returns the job body — see workday-client.mjs.
    // One detail request: the body, and the `timeType` the CXS listing row
    // never carries.
    const detailParts = await fetchWorkdayJobDetailParts(
      WORKDAY_API_BASE,
      listing.externalPath,
      stripHtml,
      { browserFallback: browserSession.request, throwOnError: true },
    );
    if (detailParts.retired) {
      console.log(`  ⏭️  Workday detail returned 404/410, not published: ${title}`);
      continue;
    }
    const { text: detailDescription, info: detailInfo } = detailParts;
    const employmentType = detectEmploymentType(listing.timeType || detailInfo.timeType || title);
    await new Promise((r) => setTimeout(r, 400));

    // Only the posting's own text is published (issue 5253). A req whose
    // detail has no body used to go out as a synthetic "Key details" stub
    // (location, employer, "apply on the portal"); it is not published any
    // more.
    if (!meetsSourceBodyFloor(detailDescription)) {
      console.log(`  ⏭️  No vacancy text in the Workday detail, not published: ${title}`);
      withoutBody += 1;
      continue;
    }
    const bodyText = detailDescription;
    const descriptionText = aboutText ? `${bodyText}\n\n${aboutText}` : bodyText;

    // Language of the POSTING, not of the site-level sidebar: the "About us"
    // block is English on a German-language site and would otherwise outvote
    // a two-line German body.
    const sourceLang = detectLang(bodyText || title, 'de');
    const jobSlug = slugify(`${title} ${KSB_KEY} ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      id: `${KSB_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: KSB_COMPANY_NAME,
      companyKey: KSB_KEY,
      companyDomain: KSB_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      // Newly-discovered jobs ship with source-locale-only fields. The shared
      // AI-localization step clears this flag when it fills the remaining 3
      // locales; if it can't, `translate-pending.yml` picks the job up.
      needsRetranslation: true,
      location,
      canton,
      url: publicUrl,
      source: `${KSB_COMPANY_NAME} Dedicated Parser (Workday)`,
      sourceLang,
      crawledAt: new Date().toISOString(),

      addressLocality: location,
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      postalCode: '5404',
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Sanità / Ospedali',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates(listing, workdayPostingDateFields({ jobPostingInfo: detailInfo })),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  if (withoutBody > 0) {
    console.log(`  ⏭️  ${withoutBody} req(s) without vacancy text in the Workday detail — not published.`);
  }
  console.log(`\n📋 Total ${KSB_COMPANY_NAME} jobs discovered: ${jobs.length}`);
  return jobs;
  } finally {
    await browserSession.close();
  }
}
