#!/usr/bin/env node
/**
 * CHUV (Centre Hospitalier Universitaire Vaudois) job parser.
 *
 * The CHUV career portal runs on Hireserve ATS at recrutement.chuv.ch.
 * The home page (https://www.chuv.ch/fr/chuv-home/professionnels/emplois)
 * redirects/links to the Hireserve portal which exposes a public JSON
 * feed without authentication — no browser automation needed.
 *
 * API endpoint:
 *   GET /utf8/ic_job_feeds.feed_engine
 *     ?p_web_site_id=5352
 *     &p_published_to=WWW
 *     &p_language=DEFAULT
 *     &p_direct=Y
 *     &p_format=MOBILE
 *
 * Returns: { jobs: [{ id, title, refno, weblink, status, publication, org,
 *                     locations[], classifications{ class_14042 (Département),
 *                     class_14054 (Type de contrat), class_14093 (Catégorie),
 *                     class_14094 (Lieu), class_14052 (Taux d'activité) }, ... }] }
 *
 * Detail page: weblink (e.g. /vacancy/{slug}-{id}.html) — HTML, source-lang FR.
 *
 * Sources:
 *   - https://www.chuv.ch/fr/chuv-home/professionnels/emplois
 *   - https://recrutement.chuv.ch/home.html
 */
import { createHash } from 'node:crypto';
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { detectLang } from './dedicated-crawler-common.mjs';
import { assertJsonListShape } from './assert-json-list-shape.mjs';
import { slugify, stripHtml, normalizeSpace } from './crawler-template.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { createVacancyLocationBatch, resolveVacancyCanton } from './vacancy-canton.mjs';
import { meetsSourceBodyFloor, sourceBodyWordCount } from './source-body-floor.mjs';
import { htmlToText } from './hospital-custom-html-helpers.mjs';
import { readClosedElement } from './html-balanced-element.mjs';
import { stripPersonalJobContacts } from './strip-contact-pii.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const CHUV_KEY = 'chuv';
export const CHUV_COMPANY_NAME = 'CHUV';
export const CHUV_COMPANY_DOMAIN = 'chuv.ch';

const PORTAL_BASE = 'https://recrutement.chuv.ch';
const FEED_URL =
  `${PORTAL_BASE}/utf8/ic_job_feeds.feed_engine` +
  `?p_web_site_id=5352&p_published_to=WWW&p_language=DEFAULT&p_direct=Y&p_format=MOBILE`;
const CAREER_URL = 'https://www.chuv.ch/fr/chuv-home/professionnels/emplois';

const USER_AGENT = 'FrontaliereTicino-JobCrawler/2.0 (+https://frontaliereticino.ch)';
// Workspace crawler policy: at most one request per second per host.
const REQUEST_DELAY_MS = 1000;
const CHUV_ACCESS_BLOCKED = 'CHUV_ACCESS_BLOCKED';
const ACCESS_CHALLENGE_RX = /(?:cf-chl-|challenge-platform|cf-turnstile|checking your browser|verify you are (?:a )?human|robot check|unusual traffic|access denied)/i;
/*
 * Contacts in a vacancy. The pages close with a block of named people («Contact
 * pour informations sur la fonction : …»), each with a phone or a mailbox, next
 * to the recruitment unit, which is an office and stays. The text is read one
 * sentence at a time: the published body has no paragraphs left. An address that
 * was already replaced («… dans l’annonce d’origine») still follows a name.
 */
const CONTACT_DETAIL_RX = /(?:\+41|0041|(?<!\d)0)[\s./()-]*(?:0\))?[\s./()-]*\d{2}[\s./()-]*\d{3}[\s./()-]*\d{2}[\s./()-]*\d{2}(?!\d)|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+\.[\p{L}\p{N}.-]+|dans\s+l[’']annonce\s+d[’']origine/u;
const CONTACT_LABEL_RX = /^(?:contact\s+(?:pour\s+(?:informations?|renseignements?)|person\b)|(?:informations?|renseignements?)\s+sur\s+(?:la\s+|le\s+|l['’])?(?:fonction|poste|proc[eé]dure|stage)[^.]{0,80}:|personnes?\s+(?:de\s+)?contact|votre\s+contact|(?:contact|kontakt(?:person)?|ansprechperson|t[eé]l(?:[eé]phone)?|courriel|e[- ]?mail|fax|phone)\s*[:：])/iu;
const RECRUITMENT_OFFICE_RX = /unit[eé]\s+(?:de\s+|du\s+)?recrutement|recruitment\s+(?:team|unit|office)|(?<![\p{L}\p{N}._-])(?:e\.)?recrutement@/iu;
/** Where a sentence starts, but not after «M.», «Prof.» or an initial. */
const SENTENCE_START_RX = /(?<=[.!?;)])(?<!(?<!\p{L})(?:MM?|Mmes?|Mlle|Mr|Mrs|Ms|Drs?|Dre|Dresse|Profs?|PD|\p{Lu})\.)\s+(?=[\p{Lu}«])/u;
/** Sentences the portal puts around the names, written without a full stop before them. */
const CONTACT_BLOCK_START_RX = /\s+(?=(?:Contact\s+(?:pour\s|person\s|et\s+envoi)|Renseignements\s+sur\s|Pour\s+tout\s+renseignement|Dans\s+la\s+mesure\s+où|Dans\s+le\s+cadre\s+du\s+processus|En\s+cas\s+de\s+difficulté|Si\s+pour\s+des\s+raisons|Le\s+CHUV\s+applique|INFORMATIONS\s+IMPORTANTES|Secrétariat\s+(?:du|de\s+la)\s|Site\s+internet\s*:|All\s+of\s+our\s+applications\s))/u;
const SECTION_TITLE_RX = /^(Contact\s+et\s+envoi\s+de\s+candidature)\s+(?=\S)/u;

/* ── Postal code map for CHUV locations (mostly VD) ────────── */

const CHUV_POSTAL_CODES = {
  lausanne: '1011',                  // CHUV main site
  prilly: '1008',                    // site de Cery
  'prilly-malley': '1008',
  epalinges: '1066',
  bussigny: '1030',
  'chavannes-pres-renens': '1022',
  'le-mont-sur-lausanne': '1052',
  morges: '1110',
  nyon: '1260',
  prangins: '1197',
  gland: '1196',
  rennaz: '1847',
  villeneuve: '1844',
  orbe: '1350',
  pompaples: '1318',
  'yverdon-les-bains': '1400',
  'montagny-pres-yverdon': '1442',
  payerne: '1530',
  palezieux: '1607',
  lonay: '1027',
  gimel: '1188',
  // Non-VD locations (CHUV affiliate / partner roles occasionally listed)
  geneve: '1204',
  bellinzone: '6500',
  sion: '1950',
};

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function citySlug(city = '') {
  return normalize(city)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function postalCodeFor(city = '') {
  return CHUV_POSTAL_CODES[citySlug(city)] || '1011'; // default to CHUV HQ
}

/**
 * Pull the first classification value matching one of the given class IDs.
 * CHUV's feed groups taxonomy under classifications.class_<id>.values[].class_val.
 */
function pickClassValue(classifications = {}, classKey = '') {
  const cls = classifications?.[classKey];
  const values = cls?.values || [];
  if (!values.length) return '';
  return normalizeSpace(values[0]?.class_val || '');
}

/* ── Company Matchers ──────────────────────────────────────── */

export function isChuvJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === CHUV_KEY ||
    company === 'chuv' ||
    company.includes('centre hospitalier universitaire vaudois') ||
    url.includes('recrutement.chuv.ch') ||
    url.includes('chuv.ch/fr/chuv-home/professionnels/emplois')
  );
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'chuv.ch' || host.endsWith('.chuv.ch');
  } catch {
    return false;
  }
}

/* ── Category / Contract / Level Detection ─────────────────── */

/**
 * Map CHUV "Catégorie professionnelle" (class_14093) to our category buckets.
 * Falls back to title-based detection when the classification is empty.
 */
function detectCategory(title = '', professionalCategory = '') {
  const cat = normalize(professionalCategory);
  if (cat.includes('soin')) return 'Sanità';
  if (cat.includes('medecin') || cat.includes('médecin')) return 'Sanità';
  if (cat.includes('medico-techn') || cat.includes('médico-techn')) return 'Sanità';
  if (cat.includes('psychosocial')) return 'Sanità';
  if (cat.includes('recherche')) return 'Ricerca';
  if (cat.includes('administration')) return 'Amministrazione';
  if (cat.includes('technique') || cat.includes('logistique')) return 'Tecnica';
  if (cat.includes('stagiaire') || cat.includes('apprenti')) return 'Stage/Apprendistato';
  if (cat.includes('benevol') || cat.includes('bénévol')) return 'Volontariato';

  // Fallback: title-based heuristic (FR/IT/DE/EN)
  const t = normalize(title);
  if (/\b(infirm|soign|aide.?soign|sage.?femme|asa|assc)/.test(t)) return 'Sanità';
  if (/\b(medecin|médecin|chef.?de.?clinique|cdc|assistant-?e?\s+medecin)/.test(t)) return 'Sanità';
  if (/\b(technicien|techniker|technic)/.test(t)) return 'Tecnica';
  if (/\b(admin|secretair|secrétair|comptab|gestionn)/.test(t)) return 'Amministrazione';
  if (/\b(chercheur|recherche|doctora|post.?doc|phd)/.test(t)) return 'Ricerca';
  if (/\b(stagiair|apprenti|étudiant|etudiant)/.test(t)) return 'Stage/Apprendistato';
  if (/\b(it|informatique|développeur|developpeur|developer|software)/.test(t)) return 'IT';
  return 'Sanità'; // CHUV is a hospital — sane default
}

/**
 * Map CHUV "Type de contrat" (class_14054) → our contract enum.
 * Possible values: CDI, CDD, CDM, Bénévole.
 */
function detectContract(contractType = '') {
  const c = normalize(contractType);
  if (c.includes('cdi')) return 'permanent';
  if (c.includes('cdd')) return 'fixed-term';
  if (c.includes('cdm')) return 'fixed-term'; // CDM = mission contract
  if (c.includes('benevol') || c.includes('bénévol')) return 'volunteer';
  return 'permanent';
}

/**
 * Map CHUV "Taux d'activité" (class_14052) → schema.org employmentType.
 * Common values: "Temps plein", "Temps partiel", "80% - 100%".
 */
function detectEmploymentType(activityRate = '', title = '') {
  const r = normalize(activityRate);
  const t = normalize(title);
  if (r.includes('plein') || /100\s*%/.test(r)) return 'FULL_TIME';
  if (r.includes('partiel')) return 'PART_TIME';
  if (/\b(stagiair|apprenti|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ]))/.test(t)) return 'INTERN';
  // Range like "80% - 100%": treat as full when upper bound >= 90, else part
  const m = r.match(/(\d{1,3})\s*%\s*[-–]\s*(\d{1,3})\s*%/);
  if (m) {
    const upper = parseInt(m[2], 10);
    return upper >= 90 ? 'FULL_TIME' : 'PART_TIME';
  }
  return 'FULL_TIME';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(stagiair|apprenti|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|étudiant|etudiant|lehrling)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|chef|responsable|directeur|directrice|cadre|head|lead)/.test(t)) return 'senior';
  return 'mid';
}

/* ── Fetch + Parse ─────────────────────────────────────────── */

async function fetchFeed() {
  const res = await fetch(FEED_URL, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      'Accept-Language': 'fr-CH,fr;q=0.9',
    },
  });
  if (!res.ok) {
    throw new Error(`CHUV feed HTTP ${res.status} from ${FEED_URL}`);
  }
  const data = await res.json();
  return assertJsonListShape(data, { key: 'jobs', source: 'chuv' });
}

/**
 * Vacancy text of a Hireserve detail page: the public job-description sections
 * without its title, personal contact details, classification table (department
 * code, level, reference — the labels are served as mis-declared Latin-1) and
 * trailing share links.
 *
 * The parser used to look for `<main>` or a `.vacancy` wrapper, which these
 * pages do not have, so it converted the WHOLE page (menus, login, the
 * application modal) and the 8000-character cap was the only bound on that
 * sweep (issue 5253).
 */
export function extractChuvDetailDescription(html = '') {
  const block = readClosedElement(html, 'class="job_description"');
  if (!block) return '';
  const body = block
    .replace(/<h1\b[\s\S]*?<\/h1>/gi, ' ')
    .replace(/<div[^>]*\bclass="job_classifications"[\s\S]*?(?=<h2\b)/i, ' ')
    .replace(/<div[^>]*\bclass="[^"]*\bbottomlinks\b[\s\S]*$/i, ' ');
  return normalizeSpace(stripPersonalJobContacts(stripChuvContacts(htmlToText(body)), 'fr'));
}

/** Drops the sentences that name a person to call or write to; the recruitment unit stays. */
export function stripChuvContacts(text = '') {
  return String(text || '').split('\n').map((rawLine) => {
    const line = rawLine.trim();
    if (!CONTACT_DETAIL_RX.test(line) && !CONTACT_LABEL_RX.test(line)) return rawLine;
    return line
      .split(CONTACT_BLOCK_START_RX)
      .flatMap((block) => block.replace(SECTION_TITLE_RX, '$1\n').split('\n'))
      .flatMap((block) => block.split(SENTENCE_START_RX))
      .filter((sentence) => RECRUITMENT_OFFICE_RX.test(sentence)
        || !(CONTACT_DETAIL_RX.test(sentence) || CONTACT_LABEL_RX.test(sentence)))
      .join(' ');
  }).join('\n');
}

/**
 * Cleans the stored vacancies: the merge carries their other languages into
 * every later run. A copy of the French text is cleaned like it; a translation
 * made from a text with names is dropped and made again from the clean one.
 */
export function stripStoredChuvContacts(jobs) {
  for (const job of jobs) {
    const source = job?.descriptionByLocale?.[job.sourceLang] || job?.description;
    if (typeof source !== 'string') continue;
    const clean = stripChuvContacts(source);
    if (clean === source) continue;
    if (typeof job.description === 'string') job.description = stripChuvContacts(job.description);
    for (const [locale, text] of Object.entries(job.descriptionByLocale || {})) {
      if (locale === job.sourceLang || text === source) job.descriptionByLocale[locale] = clean;
      else delete job.descriptionByLocale[locale];
    }
  }
  return jobs;
}

/**
 * Fetch the detail HTML for a single vacancy and return a plain-text description.
 * Empty string on failure: the caller does not publish a job without a body.
 */
async function fetchJobDetail(weblink = '') {
  if (!weblink) return '';
  try {
    const res = await fetch(weblink, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'fr-CH,fr;q=0.9',
      },
    });
    if (res.status === 403 || res.status === 429) {
      const error = new Error(`CHUV detail request stopped after HTTP ${res.status}`);
      error.code = CHUV_ACCESS_BLOCKED;
      throw error;
    }
    if (!res.ok) return '';
    const html = await res.text();
    if (ACCESS_CHALLENGE_RX.test(html)) {
      const error = new Error('CHUV detail request stopped after an anti-robot challenge');
      error.code = CHUV_ACCESS_BLOCKED;
      throw error;
    }
    return extractChuvDetailDescription(html);
  } catch (error) {
    if (error?.code === CHUV_ACCESS_BLOCKED) throw error;
    return '';
  }
}

/**
 * Fetch all CHUV jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllChuvJobs() {
  console.log(`🔍 Fetching CHUV jobs`);
  console.log(`   Source: ${FEED_URL}\n`);

  const listings = await fetchFeed();
  if (!listings.length) {
    console.warn('⚠️ No CHUV job listings returned by the feed.');
    return [];
  }
  console.log(`  📋 Listings found: ${listings.length}`);

  const locations = createVacancyLocationBatch('chuv');
  const jobs = [];
  let withoutBody = 0;
  for (const listing of listings) {
    const status = normalize(listing?.status || '');
    if (status && status !== 'open' && status !== 'live') continue;
    if (listing?.display_in_list && listing.display_in_list !== 'Y') continue;

    const title = normalizeSpace(listing?.title || '');
    if (!title || title.length < 3) continue;

    const classifications = listing?.classifications || {};
    const department = pickClassValue(classifications, 'class_14042');
    const contractType = pickClassValue(classifications, 'class_14054');
    const professionalCategory = pickClassValue(classifications, 'class_14093');
    const lieu = pickClassValue(classifications, 'class_14094');
    const activityRate = pickClassValue(classifications, 'class_14052');

    // Resolve location: prefer Hireserve location array → fallback to "Lieu" classification
    const apiLocation = (listing?.locations || []).find((l) => l?.city)?.city || '';
    const location = normalizeSpace(apiLocation || lieu || 'Lausanne');
    const canton = locations.resolve(listing.id || listing.weblink, () => resolveVacancyCanton(location, {
      fallbackCanton: 'VD',
      inferCanton: inferSwissTargetCanton,
    }));
    if (canton === undefined) continue;
    const postalCode = postalCodeFor(location);

    const publicUrl = listing?.weblink && /^https?:\/\//.test(listing.weblink)
      ? listing.weblink
      : `${PORTAL_BASE}/vacancy/${listing?.id || ''}`;

    // Defer detail fetch — keeps initial run cheap; allow opt-out via env.
    let descriptionText = '';
    if (process.env.CHUV_SKIP_DETAILS !== '1') {
      descriptionText = await fetchJobDetail(publicUrl);
      await new Promise((r) => setTimeout(r, REQUEST_DELAY_MS));
    }
    // Only the source's own text is published (issue 5253). A vacancy page
    // that was not read (or skipped via CHUV_SKIP_DETAILS) is not described
    // from the feed classifications: the job stays out of this run, so the
    // standard pipeline keeps the body stored from the source under its miss
    // grace, and a job never read is not published.
    if (!meetsSourceBodyFloor(descriptionText)) {
      withoutBody += 1;
      console.log(`  ⏭️ ${title}: no source body (${sourceBodyWordCount(descriptionText)} words) — not published in this run`);
      continue;
    }

    const sourceLang = detectLang(descriptionText, 'fr');
    const jobSlug = slugify(`${title} chuv ${listing?.id || ''}`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const published = listing?.publication?.internet?.publish_date;
    // Hireserve's midnight date-only field matches the visible publication day.
    // Other unzoned times have no established timezone; do not invent one.
    const publicationDay = typeof published === 'string'
      ? published.replace(/^(\d{4}-\d{2}-\d{2}) 00:00:00$/, '$1')
      : '';
    const publication = sourcePostingDateFields(publicationDay);

    const job = {
      // ── Required fields ──
      id: `chuv-${listing?.id || urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: CHUV_COMPANY_NAME,
      companyKey: CHUV_KEY,
      companyDomain: CHUV_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'CHUV Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: location,
      postalCode,
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title, professionalCategory),
      contract: detectContract(contractType),
      employmentType: detectEmploymentType(activityRate, title),
      experienceLevel: detectExperienceLevel(title),
      sector: 'healthcare',
      currency: 'CHF',
      featured: false,
      ...publication,
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },

      // ── CHUV-specific metadata (preserved for downstream consumers) ──
      department: department || undefined,
      referenceCode: listing?.refno || undefined,
    };

    jobs.push(job);
  }

  console.log(`\n📋 Total CHUV jobs discovered: ${jobs.length}`);
  if (withoutBody > 0) console.log(`   Without a source body: ${withoutBody}/${listings.length}`);
  return locations.finish(jobs);
}

// Re-export for runner ergonomics
export { CAREER_URL, FEED_URL, slugify, stripHtml };
