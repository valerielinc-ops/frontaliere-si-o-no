#!/usr/bin/env node
/**
 * Swiss Medical Network per-clinic parser factory.
 *
 * Every clinic consumes the same twice-verified, unfiltered public board.
 * Clinic ownership comes from the exact source-owned `.hospital` card label;
 * shared network labels may use city only after that label matches. Every
 * selected card must link to a complete public JobPosting detail before the
 * factory returns any rows. The robots-disallowed ATS API and `clinic=`
 * filters are never requested.
 */
import { createHash } from 'node:crypto';
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { detectLang } from './dedicated-crawler-common.mjs';
import { normalizeAnyCantonCode } from './crawler-location-config.mjs';
import { inferAnyCanton } from './target-swiss-locations.mjs';
import { slugify } from './swiss-medical-network-job-parser.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import {
  fetchCompleteSwissMedicalNetworkBoardCensus,
  fetchSwissMedicalNetworkPublicDetails,
  normalizeSwissMedicalNetworkIdentity,
  SWISS_MEDICAL_NETWORK_BOARD_URL,
  SwissMedicalNetworkPublicDetailError,
} from './swiss-medical-network-public-board.mjs';

function normalize(value = '') {
  return normalizeSwissMedicalNetworkIdentity(value);
}

/**
 * Normalise a clinic/hospital label for comparison: lowercase, strip
 * diacritics, collapse punctuation/whitespace runs to single spaces.
 * "Clinique Générale-Beaulieu" → "clinique generale beaulieu".
 */
export function normalizeClinicLabel(value = '') {
  return normalizeSwissMedicalNetworkIdentity(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Read the exact hospital ownership label from an official public board card.
 * No title, city, shared tenant URL, or similarly named clinic is an owner.
 *
 * @param {Object} posting  Parsed official board card.
 * @returns {string[]}
 */
export function extractPostingDepartmentLabels(posting = {}) {
  const label = normalizeClinicLabel(posting?.hospital);
  return label ? [label] : [];
}

/**
 * Classify a run that matched zero postings.
 *
 * The absence of the configured department label from the ACTIVE postings
 * payload is not evidence of a rename: a clinic with no current openings looks
 * exactly the same. Only the tenant department directory separates the two —
 * a renamed department disappears from it (or is archived), a merely idle one
 * is still listed. Guessing from the postings alone is what made the factory
 * shout "likely ATS label drift — update departmentLabels" at clinics whose
 * board was simply empty (issue #7320).
 *
 * The payload evidence has two different scopes, because the two checks do
 * NOT have the same semantics. `targets` (own + city-scoped) is what
 * attribution used on the payload, but city-scoped evidence is valid only from
 * the clinic's home city. The directory comparison instead takes ONLY the
 * clinic's own labels: city-scoped labels are network brands (e.g. "Réseau de
 * l'Arc") that stay listed in the tenant directory whatever happens to the
 * clinic, so feeding them to the directory check would answer "still listed"
 * for a clinic that was genuinely renamed — i.e. permanently disable drift
 * detection for every city-scoped clinic.
 *
 * @param {Object} input
 * @param {Iterable<string>} input.targets          Configured labels, normalised.
 * @param {Iterable<string>|null} [input.directoryTargets]
 *                                                  Labels owned by the clinic,
 *                                                  normalised, to compare against
 *                                                  the directory. Defaults to
 *                                                  `targets`.
 * @param {Iterable<string>|null} [input.cityScopedTargets]
 *                                                  Network-wide labels whose
 *                                                  payload evidence is valid only
 *                                                  when seen in the home city.
 * @param {Set<string>} input.seenLabels            Labels seen in the payload, normalised.
 * @param {Set<string>} [input.seenHomeCityLabels]  Labels seen on postings in
 *                                                  the clinic's home city.
 * @param {Set<string>|null} input.directoryLabels  Non-archived tenant departments,
 *                                                  normalised; `null` when the
 *                                                  directory could not be read.
 * @returns {'matched'|'empty-board'|'label-drift'|'unverified'}
 */
export function classifyZeroMatchRun({
  targets = [],
  directoryTargets = null,
  cityScopedTargets = null,
  seenLabels = new Set(),
  seenHomeCityLabels = new Set(),
  directoryLabels = null,
} = {}) {
  const configured = [...targets].filter(Boolean);
  const owned = [...(directoryTargets ?? targets)].filter(Boolean);
  const cityScoped = cityScopedTargets === null
    ? configured.filter((target) => !owned.includes(target))
    : [...cityScopedTargets].filter(Boolean);
  const homeCitySeen = seenHomeCityLabels ?? new Set();
  const payloadMatched = owned.some((target) => seenLabels.has(target))
    || cityScoped.some((target) => homeCitySeen.has(target));
  if (payloadMatched) return 'matched';
  // An EMPTY directory is a non-observation, not evidence of a rename:
  // `fetchListPage` warns and returns `[]` on an unexpected envelope instead of
  // throwing (`assert-json-list-shape.mjs`), so a degraded fetch and a truly
  // empty tenant directory are indistinguishable here. Calling it `label-drift`
  // would resurrect the exact false warning this classifier exists to kill.
  if (!directoryLabels || directoryLabels.size === 0) return 'unverified';
  if (owned.length === 0) return 'unverified';
  const directoryHasTarget = (target) => {
    const normalizedOwnedTarget = normalizeClinicLabel(target);
    if (!normalizedOwnedTarget) return false;
    return [...directoryLabels].some((directoryLabel) => {
      const normalizedDirectoryLabel = normalizeClinicLabel(directoryLabel);
      return normalizedDirectoryLabel === normalizedOwnedTarget
        || normalizedDirectoryLabel.startsWith(`${normalizedOwnedTarget} `);
    });
  };
  return owned.some(directoryHasTarget) ? 'empty-board' : 'label-drift';
}

/**
 * Map a `classifyZeroMatchRun` verdict to the summary slice's
 * `lastFetchOutcome` (issue #7897).
 *
 * This is the one place in the fleet that already KNOWS why a run came out
 * empty — the tenant directory call has just separated a renamed department
 * from a merely idle one — and until now that knowledge died in a
 * `console.warn` while check-crawler-health waited three consecutive empty runs
 * to announce "N consecutive runs returned 0 jobs", a symptom with no cause
 * attached. Reporting it lets the monitor name the cause on the FIRST run.
 *
 * `unverified` maps to `null`, i.e. the field is omitted: the directory was
 * unreachable, so the run separated nothing and has nothing to assert. "No
 * verdict" is a different claim from `ok`, and collapsing the two would
 * resurrect the same guess-from-absence that #7320 exists to kill — here in
 * the direction of declaring a drifted parser healthy.
 *
 * @param {'matched'|'empty-board'|'label-drift'|'unverified'} verdict
 * @returns {'ok'|'selector_miss'|null}
 */
export function fetchOutcomeForZeroMatch(verdict) {
  // The fetch succeeded and the parser matched nothing it used to match.
  if (verdict === 'label-drift') return 'selector_miss';
  // Fetch and parse both worked; the board is simply empty.
  if (verdict === 'matched' || verdict === 'empty-board') return 'ok';
  return null;
}

/**
 * Keep fetch metadata beside, rather than on, the jobs array. Array helpers
 * return a new array and do not preserve custom properties, so the structured
 * result is the stable transport boundary for `lastFetchOutcome` (issue #8069).
 */
export function buildSmnClinicFetchResult(jobs, fetchOutcome = null) {
  return { jobs, fetchOutcome };
}

/**
 * Legacy directory label suggestion helper retained for historical diagnostics.
 *
 * @param {Iterable<string>} targets                 Configured labels, normalised.
 * @param {Array<{ label: string }>} departments     Label candidates.
 * @returns {string[]} Raw directory labels.
 */
export function suggestDirectoryLabels(targets, departments = []) {
  const words = new Set();
  for (const target of targets) {
    for (const word of String(target || '').split(' ')) {
      if (word.length >= 4) words.add(word);
    }
  }
  if (words.size === 0) return [];
  return departments
    .filter(({ label }) => normalizeClinicLabel(label).split(' ').some((word) => words.has(word)))
    .map(({ label }) => label);
}

/**
 * Description fields of one public JobPosting detail: its own text, whatever
 * its length, in the slot of its own language (clinic default when the text
 * does not tell).
 *
 * The factory used to DISCARD a posting text under 30 words and publish a
 * paragraph of its own instead ("Posizione aperta: <title> presso <clinic> …",
 * "Poste ouvert: … chez …", "Offene Stelle: … bei …" + "Swiss Medical Network
 * è il principale gruppo sanitario privato in Svizzera …"), so that a short or
 * missing posting "passed the thin-content gate". A short posting now keeps
 * its own text; one without text gets no description and takes the pipeline's
 * thin-source path.
 *
 * @param {object} posting  Public JobPosting detail
 * @param {{ title?: string, defaultSourceLang?: string }} [options]
 */
export function buildSmnClinicDescriptionFields(posting, { title = '', defaultSourceLang = 'de' } = {}) {
  const description = String(posting?.description || '').trim();
  const sourceLang = detectLang(description || title, defaultSourceLang);
  return { description, descriptionByLocale: { [sourceLang]: description }, sourceLang };
}

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(arzt|ärztin|oberarzt|chefarzt|médecin|physician|doctor)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(pflege|infermier|nurse|fage|fachperson gesundheit)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(chirurg|surgeon|operation|ops)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(physiother|ergother|logopäd|fisioterap)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(psycholog|psychiatr)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(labor|radiolog|röntgen|mtra|mtra hf)/.test(t)) return 'Sanità / Ospedali';
  if (/\b(haustechni|facility|wartung|maintenance|techni)/.test(t)) return 'Tecnica';
  if (/\b(it|software|informatik)/.test(t)) return 'IT';
  if (/\b(admin|sekret|buchhalt|sachbearbeit)/.test(t)) return 'Amministrazione';
  if (/\b(hr|personal|recruit)/.test(t)) return 'Risorse Umane';
  if (/\b(küche|koch|gastro|hauswirtschaft|reinigung)/.test(t)) return 'Ospitalità';
  if (/\b(lernende|lehrstelle|praktik|apprenti|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ]))/.test(t)) return 'Formazione';
  return 'Sanità / Ospedali';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(lernende|lehrstelle|praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprenti)/.test(t)) return 'intern';
  if (/\b(senior|lead|head|chefarzt|leitend|verantwort|leiter|oberarzt|oberärztin)/.test(t)) return 'senior';
  if (/\b(junior|jr|assistent|assistenz)/.test(t)) return 'junior';
  return 'mid';
}

/**
 * Build a parser bundle for one SMN clinic.
 *
 * @param {Object} config
 * @param {string} config.companyKey
 * @param {string} config.companyName              Public-facing clinic name
 * @param {string} config.clinicCode               Stable clinic code used in diagnostics.
 * @param {string} config.companyDomain            usually 'swissmedical.net'
 * @param {string} config.defaultCanton            ISO canton code
 * @param {string} config.defaultCity
 * @param {string} [config.defaultSourceLang='de']
 * @param {string[]} [config.departmentLabels]     Exact public hospital labels owned by
 *                                                 this clinic (default: `[companyName]`)
 * @param {string[]} [config.cityScopedDepartmentLabels]
 *                                                 Network-wide department labels (e.g.
 *                                                 "Réseau de l'Arc") attributed to this
 *                                                 clinic ONLY when the posting's city is
 *                                                 `defaultCity`
 */
export function createSmnClinicParser(config) {
  const {
    companyKey,
    companyName,
    clinicCode,
    companyDomain = 'swissmedical.net',
    defaultCanton,
    defaultCity,
    defaultSourceLang = 'de',
    departmentLabels = [],
    cityScopedDepartmentLabels = [],
  } = config;

  if (!companyKey || !companyName || !clinicCode || !defaultCanton) {
    throw new Error('createSmnClinicParser: missing required config (companyKey/companyName/clinicCode/defaultCanton)');
  }

  const LISTING_URL = SWISS_MEDICAL_NETWORK_BOARD_URL;
  const corporateHost = String(companyDomain || '').replace(/^www\./, '').toLowerCase();

  const departmentTargets = new Set(
    (departmentLabels.length > 0 ? departmentLabels : [companyName])
      .map(normalizeClinicLabel)
      .filter(Boolean),
  );
  const cityScopedTargets = new Set(
    cityScopedDepartmentLabels.map(normalizeClinicLabel).filter(Boolean),
  );
  const homeCity = normalizeClinicLabel(defaultCity);

  /**
   * True only when the official card's hospital label names this clinic.
   */
  let scannedPostings = 0;

  function matchesClinicPosting(posting) {
    scannedPostings += 1;
    const labels = extractPostingDepartmentLabels(posting);
    const location = typeof posting?.location === 'string' ? posting.location : posting?.location?.city;
    const postingCity = normalizeClinicLabel(location);
    if (labels.some((label) => departmentTargets.has(label))) return true;
    if (cityScopedTargets.size > 0 && homeCity) {
      if (postingCity === homeCity && labels.some((label) => cityScopedTargets.has(label))) {
        return true;
      }
    }
    return false;
  }

  function isCompanyJob(job) {
    const key = normalize(job?.companyKey || '');
    const expectedKey = normalize(companyKey);
    const company = normalizeClinicLabel(job?.company || '');
    const expectedCompany = normalizeClinicLabel(companyName);
    if (key && key !== expectedKey) return false;
    if (company && company !== expectedCompany) return false;
    return key === expectedKey || company === expectedCompany;
  }

  function isTrustedDomain(rawUrl = '') {
    try {
      const url = new URL(rawUrl);
      if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
      const host = url.hostname.toLowerCase();
      return host === corporateHost
        || (corporateHost !== '' && host.endsWith(`.${corporateHost}`))
        || host === 'jobs.smartrecruiters.com';
    } catch {
      return false;
    }
  }

  async function fetchAllJobs() {
    console.log(`🏥 Fetching ${companyName} jobs from the complete public Swiss Medical Network board census`);
    console.log(`   Source: ${LISTING_URL}; ownership from exact card .hospital labels`);
    if (cityScopedTargets.size > 0) {
      console.log(`   City-scoped departments (${defaultCity} only): [${[...cityScopedTargets].join(', ')}]`);
    }
    console.log();

    const jobs = [];
    // Per-run fetch verdict surfaced to the pipeline (#7897).
    let fetchOutcome = null;
    let detailHits = 0;
    scannedPostings = 0;

    const census = await fetchCompleteSwissMedicalNetworkBoardCensus();
    const matchedCards = census.cards.filter(matchesClinicPosting);
    scannedPostings = census.cards.length;
    console.log(`  📋 Complete board: ${census.total} cards / ${census.pageCount} pages; ${matchedCards.length} exact ${companyName} hospital-label match(es)`);

    const { values, locationExclusions, vacancyExclusions, excludedVacancyUrls } = await fetchSwissMedicalNetworkPublicDetails(matchedCards, companyKey);
    for (const detail of values) {
      const publication = sourcePostingDateFields(detail.datePosted);
      if (publication.postingDateSource !== 'reported') {
        throw new SwissMedicalNetworkPublicDetailError(
          'invalid-date-posted',
          `Official public detail ${detail.id} has no valid employer-reported datePosted`,
        );
      }
      const title = detail.title;
      const city = detail.addressLocality;
      const canton = detail.resolvedCanton || normalizeAnyCantonCode(detail.addressRegion)
        || (normalizeClinicLabel(city) === homeCity ? normalizeAnyCantonCode(defaultCanton) : '')
        || inferAnyCanton(city)
        || '';
      const { description, descriptionByLocale, sourceLang } = buildSmnClinicDescriptionFields(detail, { title, defaultSourceLang });
      detailHits += 1;
      const url = detail.publicUrl;
      const jobSlug = slugify(`${title}-${companyKey}`);
      const urlHash = createHash('sha1').update(url).digest('hex').slice(0, 12);

      jobs.push({
        id: `${companyKey}-${urlHash}`,
        slug: jobSlug,
        slugByLocale: { [sourceLang]: jobSlug },
        company: companyName,
        companyKey,
        companyDomain,
        hiringOrganizationName: detail.hiringOrganizationName,
        title,
        titleByLocale: { [sourceLang]: title },
        description,
        descriptionByLocale,
        needsRetranslation: true,
        location: city,
        canton,
        url,
        applyUrl: url,
        source: `${companyName} Dedicated Parser (SMN public board ${clinicCode})`,
        sourceLang,
        crawledAt: new Date().toISOString(),
        addressLocality: city,
        addressRegion: canton || detail.addressRegion,
        addressCountry: 'CH',
        country: 'CH',
        postalCode: detail.postalCode,
        streetAddress: detail.streetAddress,
        category: detectCategory(title),
        employmentType: detail.employmentType,
        experienceLevel: detectExperienceLevel(title),
        sector: 'Sanità / Ospedali',
        currency: 'CHF',
        featured: false,
        ...publication,
        requirements: [],
        requirementsByLocale: { [sourceLang]: [] },
      });
    }

    if (jobs.length === 0) {
      markAuthoritativeEmptySnapshot(
        jobs,
        `Two complete identical unfiltered Swiss Medical Network board censuses (${census.total} unique cards, ${census.pageCount} sequential pages) contained no exact source-owned .hospital label for ${companyName}.`,
      );
      fetchOutcome = 'ok';
    }
    if (jobs.length > 0) fetchOutcome = 'ok';

    console.log(`\n📋 Total ${companyName} jobs discovered: ${jobs.length} (${detailHits}/${jobs.length} with rich detail content)`);
    // Keep the verdict outside the array: a consumer can filter/map/spread
    // `result.jobs` without losing the value that reaches the summary slice.
    const result = buildSmnClinicFetchResult(jobs, fetchOutcome);
    return vacancyExclusions?.count ? { ...result, locationExclusions, vacancyExclusions, excludedVacancyUrls } : result;
  }

  return { fetchAllJobs, isCompanyJob, isTrustedDomain, LISTING_URL, matchesClinicPosting };
}
