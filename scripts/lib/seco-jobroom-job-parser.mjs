#!/usr/bin/env node
/**
 * Ads of job-room.ch, the public employment service (SECO/RAV), published on
 * the site. Unlike every other parser this one is multi-employer: `companyKey`
 * is the crawler and `company` is whoever the ad names.
 *
 * Owner decision, 2026-10-31: these ads are read from the job-room API whatever
 * robots.txt says. The file asks crawlers to stay out of `/job-search/`; the API
 * path is not listed and this crawler never requests that page.
 *
 * @outsourced-ats-confirmed: job-room.ch is the public employment service's own register, the channel the Stellenmeldepflicht mandates; `url` links the ad there, `applyUrl` goes to the employer's channel unless that is a job board, and an ad a dedicated crawler already holds stays out (seco-jobroom-corpus-index.mjs).
 *
 * WHAT STAYS OUT, each with its own counter:
 *   - anything not plainly public, and the RAV exclusivity window: while
 *     `reportingObligation` holds and `reportingObligationEndDate` has not
 *     passed, the ad is reserved to registered job seekers. The public search
 *     did not return one in 4,567 ads (2026-10-31); the rule stands because
 *     publishing one would break the law's five-day head start, and the search
 *     parameter is not ours to trust alone;
 *   - ads with no identifiable employer: `companyAnonymous`, a placeholder such
 *     as "Recruteur anonyme", or a job board named as the company ("Jobup"
 *     heads 131 of the 4,567). `hiringOrganization.name` must name who is
 *     hiring, and a RAV office or a job board is not that;
 *   - bodies under the 50-word floor, measured after the contact data is gone.
 *
 * AGENCIES. `company.surrogate` marks a staffing agency advertising for a client
 * it does not name. The ad is attributed to the agency, the party that actually
 * published it, and `employerDisclosed: false` records that the employer is
 * unknown. A real `employer` in the payload wins over the agency; the public API
 * sent none in this sample, so `company` is what is shown today.
 *
 * CONTACT DATA, by choice. Neither `publicContact` nor the e-mail and phone of
 * `applyChannel` is copied, and addresses, phone numbers and the named contact
 * are taken out of the ad text (1,453 and 1,536 of 4,567 bodies carried them).
 * The visitor reaches the channel through `applyUrl`, or through the job-room
 * page that shows it, so a private person's name adds nothing to our copy.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import CANTON_URL_SLUGS_RAW from '../../data/canton-url-slugs.json' with { type: 'json' };
import {
  normalizeDescriptionSpace,
  normalizeSpace,
  restoreExistingSlugIdentity,
  slugify,
  stripHtml,
} from './crawler-template.mjs';
import { normalizeJobUrl } from './crawler-source-hosts.mjs';
import { detectLanguageWithConfidence } from './detect-language.mjs';
import { functionWordLanguage, functionWordsContradict } from './function-word-language.mjs';
import { PART_TIME_MAX_WORKLOAD } from './employment-workload.mjs';
import { assertExtractionComplete } from './extraction-completeness.mjs';
import {
  isDistinctRouteOwnershipRefusal,
  isUnresolvedRouteOwnershipRefusal,
  transferSlugHistory,
} from './expired-jobs-archive.mjs';
import { setExpiredRouteCanton } from './expired-route-canton.mjs';
import { jobDetailOwnershipRouteClaimsFor } from './published-slug-stability.mjs';
import { identicalAdvertisementKey } from './identical-posting-dedupe.mjs';
import { absoluteJobUrl } from './job-url-host.mjs';
import { isKnownAggregatorDomain } from './known-aggregator-domains.mjs';
import { companyLogoKeyFromEmployer } from './company-logo-key.mjs';
import { isHttpsUrl } from './https-url.mjs';
import { normalizeCompanyName } from './prospector/coverage.mjs';
import { registrableDomain } from './prospector/registrable.mjs';
import { politeFetch } from './prospector/polite-fetch.mjs';
import {
  SECO_SEARCH_WINDOW,
  fetchSecoAdSnapshot,
  probeSecoOnlineSinceCeiling,
  probeSecoSearchWindow,
} from './prospector/sources/seco-jobroom.mjs';
import { buildCorpusIndex, comparableTitle, matchCorpus } from './seco-jobroom-corpus-index.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { hasPublishableTitles } from './translation-publication-hold.mjs';
import { sourcePostingDateCandidatesFields } from './source-posting-date.mjs';
import { canonicalSwissCityName, isKnownSwissMunicipalityInCanton, rescueSwissCityFromText } from './target-swiss-locations.mjs';

import { originalSecoRoleTitles, SECO_JOBROOM_KEY } from './job-title-semantic-repair.mjs';

export { SECO_JOBROOM_KEY };
export const SECO_JOBROOM_COMPANY_NAME = 'SECO Job-Room';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const JOB_ROOM_ORIGIN = 'https://www.job-room.ch';
const JOB_ROOM_SEARCH_URL = `${JOB_ROOM_ORIGIN}/job-search/`;
const JOB_ROOM_DETAIL_PATH = '/api/jobAdvertisements/';
const RECONCILED_SLICES = new WeakSet();

/**
 * Canton scope. The 26 cantons held 75,683 ads on 2026-10-31, 2.5 times the
 * whole corpus: their slice would weigh more than every other crawler together
 * and outrun translate-pending, which already rations the four agency crawlers.
 * The crawl started on the three cantons bordering Italy and widens one group
 * at a time, once translation and publication have absorbed the previous one:
 * NE, JU and FR first, then GE, then VD. `SECO_JOBROOM_CANTONS` overrides the
 * list for a targeted run.
 */
export const DEFAULT_CANTONS = Object.freeze(['TI', 'GR', 'VS', 'NE', 'JU', 'FR', 'GE', 'VD']);
const KNOWN_CANTON_CODES = new Set(
  Object.keys(CANTON_URL_SLUGS_RAW.cantons).flatMap((code) => {
    const members = CANTON_URL_SLUGS_RAW.cantonGroups?.[code]?.members;
    return Array.isArray(members) && members.length > 0 ? members : [code];
  }),
);

const ONLINE_SINCE_DAYS = 30;
const SNAPSHOT_ATTEMPTS = 2;
/** Below this many omitted ads, asking for each one costs less than a wider read. */
const WIDER_EVIDENCE_MIN_OMITTED = 10;
const LANGUAGES = ['it', 'de', 'fr', 'en'];

/** Why an ad stays out. Every read ad ends in exactly one bucket or is published. */
export const EXCLUSION_REASONS = Object.freeze([
  'not-public',
  'rav-exclusive',
  'publication-ended',
  'no-swiss-location',
  'town-read-from-prose',
  'anonymous-employer',
  'job-board-as-employer',
  'missing-title',
  'thin-description',
]);
/**
 * Exclusions proved by what the record says: an ad already published leaves the
 * slice for them. The others can be a field missing from one answer, or end by
 * themselves (the RAV window), so they stay inconclusive.
 */
const RETIRING_EXCLUSIONS = new Set(['town-read-from-prose', 'job-board-as-employer']);
export const DEDUPE_REASONS = Object.freeze(['feed', 'url', 'host', 'reference', 'title']);

const PLACEHOLDER_EMPLOYER_RE = /\b(?:anonym\w*|confidential\w*|confidentiel\w*|vertraulich\w*|riservat\w*|chiffre)\b/iu;
const EMAIL_RE = /[\p{L}\p{N}._%+-]+(?:@|\s?\(at\)\s?|\s?\[at\]\s?)[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu;
// Swiss numbers, with or without the international prefix: +41 91 123 45 67,
// 0041 (0)91 123 45 67, 091 123 45 67, 091/123.45.67.
const PHONE_RE = /(?:(?:\+|00)\s?41[\s().\/-]*(?:\(0\)[\s.\/-]*)?|\b0)\d{2}[\s.\/-]*\d{3}[\s.\/-]*\d{2}[\s.\/-]*\d{2}\b/g;
// A line that introduces a contact: here the surname alone is a person.
const CONTACT_LINE_RE = /\b(?:kontakt\w*|ansprechp\w*|auskunft|auskünfte|contact\w*|contatto|contatti|referente|renseignements?|informazioni)\b/iu;
const SALUTATIONS = 'Frau|Herr|Hr\\.|Fr\\.|Madame|Monsieur|Mme|M\\.|Signora|Signor|Sig\\.ra|Sig\\.|Mrs\\.?|Mr\\.?|Ms\\.?|Dr\\.';
/** A line losing contact data keeps its place only if a sentence survives. */
const MIN_WORDS_IN_SCRUBBED_LINE = 5;

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** @param {Date} now */
function zurichDay(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(now);
}

function isoDay(value) {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value || ''));
  return match ? match[1] : '';
}

/**
 * Remove addresses, numbers and the ad's named contact from its text.
 *
 * Outside a line that introduces a contact the surname alone is not matched:
 * "Koch" and "Weber" are also trades. There it takes the first name or a
 * salutation next to it to prove the words are a person.
 *
 * @param {string} text
 * @param {{ firstName?: string, lastName?: string }|null} [contact]
 * @returns {string}
 */
export function scrubContactData(text, contact = null) {
  const first = normalizeSpace(contact?.firstName || '');
  const last = normalizeSpace(contact?.lastName || '');
  const namePatterns = [];
  if (last) {
    const surname = escapeRegExp(last).replace(/ /g, '\\s+');
    namePatterns.push(`(?:${SALUTATIONS})\\s+(?:${first ? `${escapeRegExp(first).replace(/ /g, '\\s+')}\\s+` : ''})?${surname}`);
    if (first) {
      const given = escapeRegExp(first).replace(/ /g, '\\s+');
      namePatterns.push(`${given}\\s+${surname}`, `${surname}\\s+${given}`);
    }
  }
  const boundedName = (pattern) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, 'giu');
  const nameRe = namePatterns.length ? boundedName(namePatterns.join('|')) : null;
  const surnameRe = last ? boundedName(escapeRegExp(last).replace(/ /g, '\\s+')) : null;

  const lines = [];
  for (const line of String(text || '').split('\n')) {
    let cleaned = line.replace(EMAIL_RE, ' ').replace(PHONE_RE, ' ');
    if (nameRe) cleaned = cleaned.replace(nameRe, ' ');
    if (surnameRe && CONTACT_LINE_RE.test(line)) cleaned = cleaned.replace(surnameRe, ' ');
    if (cleaned === line) { lines.push(line); continue; }
    cleaned = cleaned.replace(/\s+([,;:.])/g, '$1').replace(/([,;:])(?:\s*[,;:])+/g, '$1').replace(/\s{2,}/g, ' ').trim();
    if (cleaned.split(/\s+/).filter((word) => /[\p{L}]{2,}/u.test(word)).length >= MIN_WORDS_IN_SCRUBBED_LINE) {
      lines.push(cleaned.replace(/[,;:]$/, '.'));
    }
  }
  return lines.join('\n');
}

function channelUrls(jobContent) {
  const urls = [];
  for (const raw of [jobContent?.externalUrl, jobContent?.applyChannel?.formUrl]) {
    const url = absoluteJobUrl(raw);
    if (!url) continue;
    try {
      const { protocol, hostname } = new URL(url);
      if ((protocol === 'https:' || protocol === 'http:') && hostname && !urls.includes(url)) urls.push(url);
    } catch { /* a malformed channel is no channel */ }
  }
  return urls;
}

/**
 * The API's company.website is an employer-owned declaration. Keep only its
 * registrable host, and never turn a board/SECO channel into an employer logo
 * source. `companyLogoKey` remains useful when this field is absent.
 */
function verifiedEmployerDomain(jobContent) {
  const raw = absoluteJobUrl(jobContent?.company?.website);
  if (!raw || isKnownAggregatorDomain(raw)) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return registrableDomain(parsed.hostname);
  } catch {
    return '';
  }
}

/** The label a board trades under: `jobup.ch` -> `jobup`, `job-too.ch` -> `job too`. */
function boardLabel(url) {
  try {
    const labels = new URL(url).hostname.replace(/^www\./, '').split('.');
    return normalizeCompanyName(labels[labels.length - 2] || '');
  } catch {
    return '';
  }
}

/**
 * A board names itself as the company of what it re-publishes, on its own
 * domain. Both halves are needed: "Talent AG" is an employer, and an agency
 * posting through jobup.ch keeps its own name.
 */
export function isJobBoardNamedAsEmployer(company, urls) {
  const name = normalizeCompanyName(company);
  return Boolean(name) && urls.some((url) => isKnownAggregatorDomain(url) && boardLabel(url) === name);
}

// Towns job-room reads out of the ad's own words when the employer gives none:
// all eight ads it filed under Termine (6998, Ticino) on 2026-12-30 were German
// ones about «Termine», deadlines, for jobs in Zürich, Schwyz, even Augsburg.
const PROSE_WORD_TOWN_RE = new Map([['Termine', /(?<!\b6998\s)\bTermine\b/u]]);

/**
 * Whether the declared town is only a word of the ad, and the ad names no Swiss
 * town of its own. With one, the assembly places the job there.
 */
function townIsOnlyAWord(city, text) {
  return Boolean(PROSE_WORD_TOWN_RE.get(city)?.test(text))
    && !rescueSwissCityFromText(text, { foreignContext: true });
}

const CITY_COUNTRY_RE = /\s*,\s*(?:Suisse|Schweiz|Svizzera|Switzerland|CH)$/iu;
const CITY_AREA_RE = /\s+(?:Dist\.?|et environs|und Umgebung|e dintorni)$/iu;

/**
 * The town name an employer typed, reduced to the name the visitor and the town
 * pages use: «CHAUX-DE-FONDS», «Neuchâtel, Suisse», «St-Maurice», «Lausanne Dist».
 * A rewrite is accepted only when it is a known place of the advertised canton;
 * anything else (two towns, an unlisted hamlet) stays exactly as published.
 */
export function advertisedCity(rawCity, canton) {
  const raw = normalizeSpace(rawCity);
  const bare = raw
    .replace(/^(?:CH-?)?\d{4}\s+/u, '')
    .replace(CITY_COUNTRY_RE, '')
    .replace(CITY_AREA_RE, '')
    .replace(new RegExp(`\\s+\\(?${canton}\\)?$`, 'u'), '')
    // Post office numbers: «Lausanne 26», «Genève 15 Aéroport».
    .replace(/\s+\d{1,2}(?:\s+\p{L}+)?$/u, '');
  const saint = bare.replace(/(^|[\s-])St[-.]\s?(?=\p{Lu})/gu, '$1Saint-');
  for (const name of [bare, saint, `La ${bare}`, `Le ${bare}`]) {
    if (!isKnownSwissMunicipalityInCanton(name, canton, { allowOfficialLocality: true })) continue;
    // Spelling is the source's; only a shouted or lower-case name is recased.
    return /\p{Lu}{3}/u.test(name) || /^\p{Ll}/u.test(name) ? canonicalSwissCityName(name) : name;
  }
  return raw;
}

function resolveEmployer(advertisement) {
  const jobContent = advertisement.jobContent;
  if (advertisement.publication?.companyAnonymous === true) return null;
  const employer = normalizeSpace(jobContent.employer?.name || '');
  const company = normalizeSpace(jobContent.company?.name || '');
  const name = employer || company;
  if (!name || PLACEHOLDER_EMPLOYER_RE.test(name)) return null;
  return {
    name,
    // True only for an agency that does not name its client.
    undisclosed: !employer && jobContent.company?.surrogate === true,
    address: !employer && jobContent.company?.surrogate !== true ? jobContent.company : null,
  };
}

/**
 * The street of the workplace. The company's address counts only where the ad
 * places the job at that same postal code: a head office elsewhere is not where
 * this vacancy is, and the JobPosting builder has a locality-safe default.
 */
function workplaceStreet(address, postalCode) {
  if (!address?.street || String(address.postalCode || '').trim() !== postalCode) return '';
  return normalizeSpace(`${address.street} ${address.houseNumber || ''}`);
}

function employmentFields(employment = {}) {
  const min = Number(employment.workloadPercentageMin);
  const max = Number(employment.workloadPercentageMax);
  const declared = min > 0 && min <= max && max <= 100;
  const partTime = Number.isFinite(max) && max <= PART_TIME_MAX_WORKLOAD;
  return {
    employmentType: employment.shortEmployment === true ? 'TEMPORARY' : (partTime ? 'PART_TIME' : 'FULL_TIME'),
    contract: partTime ? 'part-time' : 'full-time',
    ...(declared ? { pensumMin: min, pensumMax: max } : {}),
  };
}

function detectCategory(title = '') {
  const t = title.toLowerCase();
  if (/\b(pfleg|infermier|soins|arzt|ärzt|medic|médec|physio|spitex|fage|fa ?ge)/.test(t)) return 'Sanità';
  if (/\b(ingegner|engineer|ingenieur|ingénieur|entwickl)/.test(t)) return 'Ingegneria';
  if (/\b(techni|tecnic|mechanik|mécanic|elektr|électr|install|monteur|sanitär|heizung)/.test(t)) return 'Tecnica';
  if (/\b(admin|segret|sekret|contab|buchhalt|account|kaufm|employé.? de commerce)/.test(t)) return 'Amministrazione';
  if (/\b(vendita|sales|verkauf|vendeu)/.test(t)) return 'Commerciale';
  if (/\b(logist|magazz|lager|warehouse|chauffeur|autista)/.test(t)) return 'Logistica';
  if (/\b(koch|köch|cuisin|cuoco|service|kellner|camerier|hotel|réception|rezeption|gastro)/.test(t)) return 'Ristorazione';
  if (/\b(bau|maurer|maçon|murator|maler|peintre|zimmer|schreiner|polier)/.test(t)) return 'Edilizia';
  if (/\b(software|developer|informati)/.test(t)) return 'IT';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = title.toLowerCase();
  if (/\b(praktik|stagiair|stage|lehrling|apprenti)/.test(t)) return 'intern';
  if (/\b(junior|jr)\b/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|leiter|leitung|direct|dirett|chef|responsab)/.test(t)) return 'senior';
  return 'mid';
}

/**
 * The ad's text in the language it was written in; on a multi-language ad the
 * site's primary locale first.
 */
function pickDescription(jobContent) {
  const descriptions = Array.isArray(jobContent?.jobDescriptions) ? jobContent.jobDescriptions : [];
  return LANGUAGES.map((language) => descriptions.find((entry) => entry?.languageIsoCode === language)).find(Boolean)
    || descriptions[0]
    || null;
}

/**
 * The language an ad is written in. Job-Room files most ads of the French- and
 * Italian-speaking cantons under `de`, so its label is only the last resort.
 *
 * The body decides through its function words. The trigram confidence cannot:
 * it is the lead over the second language, and French with Italian a close
 * second scores 0.30-0.45 on a page-long French body. On 2026-12-29 that kept
 * `de` on 549 of 1,631 ads, whose French text was published on the German page
 * and "translated" into French.
 *
 * A short or bilingual body falls back to the trigrams, which override the
 * label with a clear lead or when the text has no function word of the
 * labelled language.
 *
 * @param {string} title
 * @param {string} description
 * @param {string} [label] `languageIsoCode` of the ad
 * @returns {'it'|'en'|'de'|'fr'}
 */
export function resolveSecoAdLanguage(title, description, label = '') {
  const fromBody = functionWordLanguage(description);
  if (fromBody) return fromBody;
  const declared = LANGUAGES.includes(label) ? label : '';
  const text = normalizeSpace(`${title} ${description}`);
  const { lang, confidence } = detectLanguageWithConfidence(text.slice(0, 1_500), declared || 'de');
  if (!declared || confidence >= 0.45) return lang;
  return functionWordsContradict(text, declared, lang) ? lang : declared;
}

/**
 * Repair the stored ads filed under a language they are not written in, before
 * the merge: it lets fresh text into the source slot only and would keep the
 * mis-keyed copy as a translation forever.
 *
 * The other slots were machine-translated from the wrong language, so a slot
 * survives only when its description really is in its own language; its title
 * follows it. An empty slot is what puts the ad back in the translation queue
 * (`needsTranslation`); `needsRetranslation` is not set here, because it also
 * takes translated pages out of sitemap, hubs and alerts. Slugs are published
 * URLs and stay.
 *
 * @param {object[]} jobs stored jobs (mutated)
 * @returns {object[]} the same array
 */
export function resyncStoredSecoLanguages(jobs) {
  let moved = 0;
  for (const job of jobs) {
    const title = String(job?.title || '').trim();
    const description = String(job?.description || '').trim();
    if (!title || !description || !job.sourceLang) continue;
    const language = resolveSecoAdLanguage(title, description, job.sourceLang);
    if (language === job.sourceLang) continue;
    const kept = LANGUAGES.filter((locale) => locale !== language
      && functionWordLanguage(job.descriptionByLocale?.[locale]) === locale);
    const keep = (byLocale, source) => Object.fromEntries([
      [language, source],
      ...kept.filter((locale) => byLocale?.[locale]).map((locale) => [locale, byLocale[locale]]),
    ]);
    job.titleByLocale = keep(job.titleByLocale, title);
    job.descriptionByLocale = keep(job.descriptionByLocale, description);
    job.sourceLang = language;
    // A past give-up was judged on the wrong language.
    delete job.localeMismatchSuppressed;
    delete job.localeMismatchSuppressedLen;
    delete job.retranslationAttempts;
    moved += 1;
  }
  if (moved) console.log(`  🔁 ${SECO_JOBROOM_KEY}: ${moved} stored ad(s) moved to the language they are written in`);
  return jobs;
}

/**
 * Judge one row. Pure: `now` is the only outside input.
 *
 * @param {any} row  one result of the job-room search
 * @param {Date} now
 * @returns {{ reason: string } | { candidate: { job: object, advertisement: object, urls: string[] } }}
 */
export function classifyAdvertisement(row, now) {
  const advertisement = row?.jobAdvertisement;
  const jobContent = advertisement?.jobContent;
  if (!advertisement?.id || !jobContent) return { reason: 'not-public' };

  const { publication = {} } = advertisement;
  if (advertisement.status !== 'PUBLISHED_PUBLIC' || publication.publicDisplay !== true) {
    return { reason: 'not-public' };
  }
  const today = zurichDay(now);
  if (advertisement.reportingObligation === true) {
    const end = isoDay(advertisement.reportingObligationEndDate);
    // No date means the window cannot be shown to be over.
    if (!end || end >= today) return { reason: 'rav-exclusive' };
  }
  const validThrough = isoDay(publication.endDate);
  if (validThrough && validThrough < today) return { reason: 'publication-ended' };

  const { location = {} } = jobContent;
  const sourceCity = normalizeSpace(location.city || '');
  const canton = normalizeSpace(location.cantonCode || '').toUpperCase();
  if (location.countryIsoCode !== 'CH' || !sourceCity || !canton) return { reason: 'no-swiss-location' };
  const city = advertisedCity(sourceCity, canton);

  const employer = resolveEmployer(advertisement);
  if (!employer) return { reason: 'anonymous-employer' };
  const urls = channelUrls(jobContent);
  if (isJobBoardNamedAsEmployer(employer.name, urls)) return { reason: 'job-board-as-employer' };

  const picked = pickDescription(jobContent);
  const title = normalizeSpace(stripHtml(picked?.title || ''));
  if (title.length < 3) return { reason: 'missing-title' };
  const description = scrubContactData(
    normalizeDescriptionSpace(stripHtml(picked?.description || '')),
    jobContent.publicContact,
  );
  if (!meetsSourceBodyFloor(description)) return { reason: 'thin-description' };
  if (townIsOnlyAWord(sourceCity, description)) return { reason: 'town-read-from-prose' };

  const language = resolveSecoAdLanguage(title, description, picked?.languageIsoCode);
  const id = String(advertisement.id);
  const postalCode = normalizeSpace(location.postalCode || '');
  const url = `${JOB_ROOM_SEARCH_URL}${id}`;
  const slugDisambiguator = id.replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase();
  // From the published spelling: a cleaner town name must not move an indexed page.
  const slug = `${slugify(`${title} ${employer.name} ${sourceCity}`, 80)}-${slugDisambiguator}`;
  const street = workplaceStreet(employer.address, postalCode);
  const validThroughField = validThrough ? { validThrough } : {};
  const companyLogoKey = companyLogoKeyFromEmployer(employer.name);
  const companyDomain = verifiedEmployerDomain(jobContent);
  const applicationUrl = urls.find((candidate) => isHttpsUrl(candidate) && !isKnownAggregatorDomain(candidate)) || url;

  return {
    candidate: {
      advertisement,
      urls,
      job: {
        id: `${SECO_JOBROOM_KEY}-${id}`,
        slug,
        slugByLocale: { [language]: slug },
        slugDisambiguator,
        company: employer.name,
        companyKey: SECO_JOBROOM_KEY,
        ...(companyLogoKey ? { companyLogoKey } : {}),
        ...(companyDomain ? {
          companyDomain,
          companyDomainSource: 'seco-jobroom-api-company-website',
        } : {}),
        employerDisclosed: !employer.undisclosed,
        title,
        titleByLocale: { ...(originalSecoRoleTitles(title) ?? { [language]: title }) },
        description,
        descriptionByLocale: { [language]: description },
        location: city,
        canton,
        url,
        // A job board's page is not the employer's channel: the visitor stays
        // on the public register, which shows every channel of the ad.
        applyUrl: applicationUrl,
        source: SECO_JOBROOM_COMPANY_NAME,
        sourceLang: language,
        crawledAt: now.toISOString(),
        addressLocality: city,
        addressRegion: canton,
        addressCountry: 'CH',
        country: 'CH',
        ...(postalCode ? { postalCode } : {}),
        ...(street ? { streetAddress: street } : {}),
        category: detectCategory(title),
        ...employmentFields(jobContent.employment),
        experienceLevel: detectExperienceLevel(title),
        sector: 'Altro',
        currency: 'CHF',
        featured: false,
        ...sourcePostingDateCandidatesFields([publication.startDate], now),
        ...validThroughField,
        requirements: [],
        requirementsByLocale: { [language]: [] },
      },
    },
  };
}

/**
 * Channel URLs that name one vacancy. A careers landing page is linked by every
 * ad of that advertiser (`l-agence.ch/emplois` by 18, each a different role), so
 * sharing it proves nothing: only a URL one title uses identifies an ad.
 */
function vacancyUrlsOf(candidates) {
  const titlesByUrl = new Map();
  for (const { job, urls } of candidates) {
    for (const url of urls) {
      if (new URL(url).pathname.length <= 1) continue;
      const key = normalizeJobUrl(url);
      if (!titlesByUrl.has(key)) titlesByUrl.set(key, new Set());
      titlesByUrl.get(key).add(comparableTitle(job.title));
    }
  }
  return new Set([...titlesByUrl].filter(([, titles]) => titles.size === 1).map(([url]) => url));
}

function feedIdentityKeys({ job, advertisement, urls }, vacancyUrls) {
  const company = normalizeCompanyName(job.company);
  return [
    advertisement.fingerprint && `fingerprint|${advertisement.fingerprint}`,
    ...urls.map(normalizeJobUrl).filter((url) => vacancyUrls.has(url)).map((url) => `url|${url}`),
    advertisement.externalReference && `reference|${company}|${advertisement.externalReference}`,
    identicalAdvertisementKey(job, [company, job.postalCode, job.location]),
  ].filter(Boolean);
}

/**
 * The publication decision over a full snapshot.
 *
 * Rows are visited by id, not in feed order: which of two copies survives must
 * not flip with every new ad that shifts the date-descending pages.
 *
 * @param {any[]} rows
 * @param {{ corpusIndex: import('./seco-jobroom-corpus-index.mjs').CorpusIndex, now: Date }} opts
 * @returns {{ jobs: object[], stats: { read: number, published: number, deduplicated: Record<string, number>, excluded: Record<string, number> } }}
 */
export function selectPublishableJobs(rows, { corpusIndex, now }) {
  const excluded = Object.fromEntries(EXCLUSION_REASONS.map((reason) => [reason, 0]));
  const deduplicated = Object.fromEntries(DEDUPE_REASONS.map((reason) => [reason, 0]));
  const ordered = [...rows].sort((a, b) => String(a?.jobAdvertisement?.id).localeCompare(String(b?.jobAdvertisement?.id)));
  const candidates = [];
  for (const row of ordered) {
    const verdict = classifyAdvertisement(row, now);
    if (verdict.candidate) candidates.push(verdict.candidate);
    else excluded[verdict.reason] += 1;
  }

  const vacancyUrls = vacancyUrlsOf(candidates);
  const seen = new Set();
  const jobs = [];
  for (const candidate of candidates) {
    const { job, advertisement, urls } = candidate;
    const keys = feedIdentityKeys(candidate, vacancyUrls);
    if (keys.some((key) => seen.has(key))) { deduplicated.feed += 1; continue; }
    for (const key of keys) seen.add(key);
    const match = matchCorpus({
      company: job.company,
      title: job.title,
      postalCode: job.postalCode,
      city: job.location,
      channelUrls: urls,
      externalReference: advertisement.externalReference,
    }, corpusIndex);
    if (match) { deduplicated[match] += 1; continue; }
    jobs.push(job);
  }
  return {
    jobs,
    stats: { read: rows.length, published: jobs.length, deduplicated, excluded },
  };
}

/** @param {ReturnType<typeof selectPublishableJobs>['stats']} stats */
export function formatRunCounters(stats) {
  const sum = (bucket) => Object.values(bucket).reduce((total, count) => total + count, 0);
  const detail = (bucket) => Object.entries(bucket).filter(([, count]) => count > 0)
    .map(([reason, count]) => `${reason}=${count}`).join(' ') || 'nessuno';
  return `[seco-jobroom] letti=${stats.read} pubblicabili=${stats.published} `
    + `deduplicati=${sum(stats.deduplicated)} (${detail(stats.deduplicated)}) `
    + `esclusi=${sum(stats.excluded)} (${detail(stats.excluded)})`;
}

/**
 * Hold a sweep to the source's own total. New ads land while the pages are read
 * and move the total under the sweep, so a gap that the movement itself explains
 * is not a short read; anything larger is.
 */
function verifySnapshot(snapshot) {
  const { firstDeclaredTotal: first, lastDeclaredTotal: last, rows, skippedRows } = snapshot;
  const skip = process.env.JOBS_SECO_JOBROOM_SKIP_COUNT_CHECK === '1';
  // A row with no id or no content counts toward the total but can never be
  // classified: its live ad would be retired as absent.
  const malformedRows = skippedRows + rows.filter((row) => !row?.jobAdvertisement?.jobContent).length;
  if (malformedRows > 0 && !skip) {
    throw new Error(`[${SECO_JOBROOM_KEY}] ${malformedRows} malformed row(s) in the feed: refusing a partial slice.`);
  }
  const extractedCount = rows.length;
  const explainedByDrift = first !== null && last !== null
    && Math.abs(extractedCount - last) <= Math.abs(last - first);
  return assertExtractionComplete({
    label: SECO_JOBROOM_KEY,
    extractedCount,
    declaredTotal: explainedByDrift ? extractedCount : last,
    escapeHatchEnvVar: 'JOBS_SECO_JOBROOM_SKIP_COUNT_CHECK',
    skip,
  });
}

function snapshotFailure(snapshot) {
  const error = new Error(`job-room feed: ${snapshot.outcome} (${snapshot.errorCode}) after ${snapshot.pagesRead} page(s)`);
  // The pipeline keeps the stored slice for a source that is down; a 4xx is the
  // API refusing or changing, which has to surface.
  error.feedEndpointUnavailable = /^(?:network_error|http_0|http_429|http_5\d\d)$/.test(String(snapshot.errorCode));
  return error;
}

async function readCompleteSnapshot(cantons, fetchOptions, { searchWindow = SECO_SEARCH_WINDOW, onlineSince = ONLINE_SINCE_DAYS } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const snapshot = await fetchSecoAdSnapshot({ cantons, onlineSince, searchWindow, ...fetchOptions });
    if (snapshot.outcome !== 'complete') throw snapshotFailure(snapshot);
    try {
      verifySnapshot(snapshot);
      return snapshot;
    } catch (error) {
      if (attempt >= SNAPSHOT_ATTEMPTS) throw error;
      console.warn(`⚠️ ${error.message} — rereading the feed once.`);
    }
  }
}

/**
 * The 30-day search does not cover absences. Only a response for the exact
 * previously published advertisement can confirm a withdrawal.
 */
async function readOmittedAdvertisement(job, { cantons, now, fetchOptions = {}, widerAds = null }) {
  const id = job.url?.startsWith(JOB_ROOM_SEARCH_URL) ? job.url.slice(JOB_ROOM_SEARCH_URL.length) : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;

  // An ad that is still online but older than the published window is in the
  // wider search with its full record: the same record its detail page serves,
  // so it needs no request of its own. Only an ad the wider search does not
  // list (withdrawn, or not public any more) is asked for by ID, since an
  // absence proves nothing.
  const listed = widerAds?.get(id);
  if (listed && listed.id === id) return judgeOmittedAdvertisement(listed, { cantons, now });

  const { fetchImpl, sleepImpl, lookupImpl } = fetchOptions;
  const detailPath = `${JOB_ROOM_DETAIL_PATH}${id}`;
  const response = await politeFetch(`${JOB_ROOM_ORIGIN}/jobadservice${detailPath}`, {
    accept: 'application/json', ignoreRobots: true, maxRedirects: 0, fetchImpl, sleepImpl, lookupImpl,
  });
  let advertisement;
  try { advertisement = JSON.parse(response.body); } catch { return null; }
  if (!advertisement || typeof advertisement !== 'object') return null;

  // A generic 404, proxy response or redirect is not the native ID verdict.
  if (response.status === 404
    && advertisement.type === 'https://job-room.ch/problem/entity-not-found'
    && advertisement.status === 404
    && advertisement.path === detailPath
    && advertisement.aggregateName === 'JobAdvertisement'
    && advertisement.aggregateId === id) return { reason: 'job-room-not-found' };
  if (!response.ok || advertisement.id !== id) return null;

  return judgeOmittedAdvertisement(advertisement, { cantons, now });
}

/**
 * The verdict on one omitted ad from the ad's own record, whichever request
 * delivered it (its detail page or a row of a wider search): withdrawn,
 * ended, no longer public, outside the configured scope, or the job it
 * publishes today. `null` when the record proves nothing.
 */
function judgeOmittedAdvertisement(advertisement, { cantons, now }) {
  const { status, publication } = advertisement;
  if (status === 'ARCHIVED' || status === 'CANCELLED') return { reason: `job-room-${status.toLowerCase()}` };
  if (status === 'PUBLISHED_RESTRICTED' || (status === 'PUBLISHED_PUBLIC' && publication?.publicDisplay === false)) {
    return { reason: 'job-room-no-longer-public' };
  }
  if (status !== 'PUBLISHED_PUBLIC' || publication?.publicDisplay !== true) return null;

  const end = publication.endDate;
  if (end != null && end !== '') {
    const time = Date.parse(`${end}T00:00:00Z`);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== end) return null;
    if (end < zurichDay(now)) return { reason: 'job-room-publication-ended' };
  }
  const canton = advertisement.jobContent?.location?.cantonCode;
  if (!KNOWN_CANTON_CODES.has(canton)) return null;
  if (!cantons.includes(canton)) return { reason: 'canton-out-of-scope' };
  const verdict = classifyAdvertisement({ jobAdvertisement: advertisement }, now);
  if (verdict.candidate) return { job: verdict.candidate.job };
  return RETIRING_EXCLUSIONS.has(verdict.reason) ? { reason: verdict.reason } : null;
}

/**
 * Records of the ads the published window leaves out but the source still
 * lists, by ID, from ONE wider search instead of one request per ad. The wider
 * window is the largest `onlineSince` the API accepts, probed at run time. Any
 * failure leaves the map empty and the caller asks ad by ad, as before.
 */
async function readWiderAdvertisements({ cantons, searchWindow, fetchOptions = {} }) {
  const widerAds = new Map();
  if (!(searchWindow > SECO_SEARCH_WINDOW)) return widerAds;
  try {
    const { onlineSince, outcome } = await probeSecoOnlineSinceCeiling({ cantons, ...fetchOptions });
    if (outcome === 'inconclusive' || onlineSince <= ONLINE_SINCE_DAYS) return widerAds;
    const snapshot = await fetchSecoAdSnapshot({ cantons, onlineSince, searchWindow, ...fetchOptions });
    for (const row of snapshot.rows) {
      const advertisement = row?.jobAdvertisement;
      if (advertisement?.id) widerAds.set(String(advertisement.id), advertisement);
    }
    console.log(`[${SECO_JOBROOM_KEY}] wider search (${onlineSince} days): ${widerAds.size} ads, outcome ${snapshot.outcome}`);
  } catch (error) {
    console.warn(`⚠️ [${SECO_JOBROOM_KEY}] wider search unavailable (${error?.message || error}): omitted ads are asked for one by one.`);
    widerAds.clear();
  }
  return widerAds;
}

async function reconcileSecoOmissions(jobs, existingJobs, options) {
  const selected = new Set(jobs.map((job) => job.url));
  const omitted = existingJobs.filter((job) => !selected.has(job.url));
  if (omitted.length >= WIDER_EVIDENCE_MIN_OMITTED && !options.widerAds) {
    options.widerAds = await readWiderAdvertisements(options);
  }
  const retiredSourceProof = [];
  const reconciliation = { omitted: omitted.length, recovered: 0, retired: {} };
  // Use the shared host throttle. Stop on the first inconclusive detail so an
  // outage does not probe the entire baseline or publish a partial slice.
  for (const previous of omitted) {
    const evidence = await readOmittedAdvertisement(previous, options);
    if (!evidence) {
      const remaining = omitted.length - reconciliation.recovered - retiredSourceProof.length;
      throw new Error(`[${SECO_JOBROOM_KEY}] incomplete omission reconciliation ${JSON.stringify({
        ...reconciliation, unresolved: remaining, preservedSlice: existingJobs.length,
      })}`);
    }
    if (evidence.job) {
      jobs.push(evidence.job);
      reconciliation.recovered++;
    } else {
      const { reason } = evidence;
      retiredSourceProof.push({ job: previous, reason, definitive: true });
      reconciliation.retired[reason] = (reconciliation.retired[reason] || 0) + 1;
    }
  }
  return { reconciliation, retiredSourceProof };
}

export function restoreSecoRecoveryRoutes(job, previous, archived) {
  // The archive or historical route seed must name this exact advertisement.
  // Keep the new source payload, including geography and publication dates.
  if (previous.companyKey !== SECO_JOBROOM_KEY || previous.url !== job.url || previous.id !== job.id) return null;
  if (previous.canton !== job.canton || job.postingDateSource !== 'reported') return null;
  // An archive collision repair can leave a new alias without a default
  // canton. Use the exact historical Italian route to verify its canton, and
  // retain both sets of routes when the manifest had to supply the old canon.
  const priorRoute = previous.slugByLocale?.it || previous.slug;
  const archivedRouteCanton = !archived?.canton ? archived?.previousSlugCantonByLocale?.it?.[priorRoute] : undefined;
  if (archivedRouteCanton && archivedRouteCanton !== previous.canton) return null;
  const [restored] = restoreExistingSlugIdentity([
    { ...previous, slugDisambiguator: job.slugDisambiguator },
  ], [job], { source: 'seco-jobroom-verified-recovery' }).jobs;
  for (const [locale, bySlug] of Object.entries(previous.previousSlugCantonByLocale || {})) {
    if (!bySlug || typeof bySlug !== 'object' || Array.isArray(bySlug)) continue;
    for (const [slug, canton] of Object.entries(bySlug)) {
      if (!restored.previousSlugsByLocale?.[locale]?.includes(slug)) continue;
      const current = restored.previousSlugCantonByLocale?.[locale]?.[slug];
      if (current && String(current).toUpperCase() !== String(canton).toUpperCase()) return null;
      setExpiredRouteCanton(restored, locale, slug, canton);
    }
  }
  const historyOptions = { preserveAllExpiredRoutes: true };
  const sameResolvedRouteClaims = (left, right) => {
    const key = (claim) => `${claim.locale}\u0000${claim.slug}\u0000${claim.path}`;
    const leftClaims = jobDetailOwnershipRouteClaimsFor(left, { expired: true });
    const rightClaims = jobDetailOwnershipRouteClaimsFor(right, { expired: true });
    if (leftClaims.some((claim) => !claim.resolved) || rightClaims.some((claim) => !claim.resolved)) return false;
    const leftKeys = new Set(leftClaims.map(key));
    const rightKeys = new Set(rightClaims.map(key));
    return leftKeys.size === rightKeys.size && [...leftKeys].every((route) => rightKeys.has(route));
  };
  try {
    transferSlugHistory(restored, previous, 'seco-jobroom-verified-recovery', historyOptions);
    if (archived?.slug && !sameResolvedRouteClaims(previous, archived)) {
      // Canton evidence for the original route comes from both the historical
      // slice and the archive map, not the current publication date or address.
      transferSlugHistory(restored, archived, 'seco-jobroom-verified-recovery', historyOptions);
    }
  } catch (error) {
    if (isDistinctRouteOwnershipRefusal(error) || isUnresolvedRouteOwnershipRefusal(error)) return null;
    throw error;
  }
  const sourceLang = job.sourceLang;
  if (archived?.titleByLocale?.[sourceLang] === job.title && job.title) {
    restored.titleByLocale = { ...archived.titleByLocale, ...job.titleByLocale };
  }
  if (archived?.descriptionByLocale?.[sourceLang] === job.description && job.description) {
    restored.descriptionByLocale = { ...archived.descriptionByLocale, ...job.descriptionByLocale };
  }
  return { ...restored, ...(previous.firstSeenAt ? { firstSeenAt: previous.firstSeenAt } : {}) };
}

async function recoverPreviouslyRetiredSecoJobs(jobs, existingJobs, recoveryRows, archiveRows, options) {
  const live = new Set(existingJobs.map((job) => job.url));
  const published = new Map(jobs.map((job, index) => [job.url, index]));
  const exactArchiveRows = new Map();
  for (const archived of archiveRows) {
    if (archived?.companyKey !== SECO_JOBROOM_KEY || typeof archived.sourceIdentity !== 'string'
      || !archived.sourceIdentity.startsWith(`url:${JOB_ROOM_SEARCH_URL}`)) continue;
    const url = archived.sourceIdentity.slice('url:'.length);
    exactArchiveRows.set(url, exactArchiveRows.has(url) ? null : archived);
  }
  const recovery = { alreadyActive: 0, recovered: 0, titlesReady: 0, closed: 0, unresolved: 0 };
  for (const candidate of recoveryRows) {
    if (live.has(candidate.url)) { recovery.alreadyActive++; continue; }
    const index = published.get(candidate.url);
    // A row in the verified public listing already has the source payload.
    const evidence = index === undefined ? await readOmittedAdvertisement(candidate, options) : { job: jobs[index] };
    if (evidence?.reason) { recovery.closed++; continue; }
    const archived = exactArchiveRows.get(candidate.url);
    const exactArchive = archived && (!archived.id || archived.id === candidate.id) ? archived : null;
    const previous = exactArchive?.slug && exactArchive?.canton
      ? { ...exactArchive, url: candidate.url, id: candidate.id }
      : candidate;
    const restored = evidence?.job && restoreSecoRecoveryRoutes(evidence.job, previous, exactArchive);
    if (!restored) { recovery.unresolved++; continue; }
    if (index === undefined) {
      published.set(restored.url, jobs.length);
      jobs.push(restored);
    } else jobs[index] = restored;
    recovery.recovered++;
    if (hasPublishableTitles(restored)) recovery.titlesReady++;
  }
  return recovery;
}

export function validateReconciledSecoSnapshot(jobs) {
  return RECONCILED_SLICES.has(jobs);
}

export function cantonsFromEnv(env = process.env) {
  const configured = String(env.SECO_JOBROOM_CANTONS || '').split(',')
    .map((code) => code.trim().toUpperCase()).filter(Boolean);
  return configured.length ? [...new Set(configured)] : [...DEFAULT_CANTONS];
}

/**
 * The search window this run reads with: an explicit `opts.searchWindow`, else
 * the one the API answers for right now (`probeSecoSearchWindow`), else the
 * legacy 100 rows. `JOBS_SECO_JOBROOM_PROBE_WINDOW=0` or `opts.probeSearchWindow
 * === false` turns the probe off.
 */
async function resolveSearchWindow(cantons, opts) {
  if (Number.isSafeInteger(opts.searchWindow) && opts.searchWindow >= SECO_SEARCH_WINDOW) return opts.searchWindow;
  if (opts.probeSearchWindow === false || process.env.JOBS_SECO_JOBROOM_PROBE_WINDOW === '0') return SECO_SEARCH_WINDOW;
  const probe = await probeSecoSearchWindow({ cantons, onlineSince: ONLINE_SINCE_DAYS, ...opts.fetchOptions });
  console.log(`[${SECO_JOBROOM_KEY}] search window ${probe.window} (${probe.outcome}, ${probe.probes} one-row probes)`);
  return probe.window;
}

/**
 * @param {{ root?: string, cantons?: string[], now?: Date, corpusIndex?: object, searchWindow?: number, probeSearchWindow?: boolean, fetchOptions?: object, existingJobs?: object[], recoveryRows?: object[], archiveRows?: object[] }} [opts]
 */
export async function fetchAllSecoJobroomJobs(opts = {}) {
  const now = opts.now || new Date();
  const cantons = opts.cantons || cantonsFromEnv();
  console.log(`🔍 Fetching job-room ads for ${cantons.join(', ')}`);
  const searchWindow = await resolveSearchWindow(cantons, opts);
  const snapshot = await readCompleteSnapshot(cantons, opts.fetchOptions, { searchWindow });
  const corpusIndex = opts.corpusIndex
    || buildCorpusIndex(opts.root || ROOT, { excludeKey: SECO_JOBROOM_KEY });
  const { jobs, stats } = selectPublishableJobs(snapshot.rows, { corpusIndex, now });
  console.log(formatRunCounters(stats));
  const existingJobs = opts.existingJobs || [];
  const source = { cantons, now, fetchOptions: opts.fetchOptions, searchWindow };
  const { reconciliation, retiredSourceProof } = await reconcileSecoOmissions(jobs, existingJobs, source);
  const recovery = opts.recoveryRows?.length ? await recoverPreviouslyRetiredSecoJobs(jobs, existingJobs, opts.recoveryRows, opts.archiveRows || [], source) : null;
  if (recovery) console.log(`[${SECO_JOBROOM_KEY}] retired ID recovery ${JSON.stringify(recovery)}`);
  RECONCILED_SLICES.add(jobs);
  console.log(`[${SECO_JOBROOM_KEY}] omission reconciliation ${JSON.stringify(reconciliation)}`);
  const discoveredIds = new Set(snapshot.rows.map(({ jobAdvertisement }) => String(jobAdvertisement?.id)));
  for (const job of jobs) discoveredIds.add(job.url.slice(JOB_ROOM_SEARCH_URL.length));
  return { jobs, discoveredCount: discoveredIds.size, fetchOutcome: 'ok', stats, reconciliation, retiredSourceProof, recovery };
}

export function isSecoJobroomJob(job) {
  return job?.companyKey === SECO_JOBROOM_KEY;
}

export function isTrustedDomain(rawUrl = '') {
  try {
    return new URL(rawUrl).hostname.toLowerCase() === 'www.job-room.ch';
  } catch {
    return false;
  }
}
