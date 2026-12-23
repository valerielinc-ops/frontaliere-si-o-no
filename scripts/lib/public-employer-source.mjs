/**
 * What the crawlers of public administrations share when the employer's own
 * portal is read directly: paced requests, the workplace the ad names (the
 * seat of the administration only when it names none), the stated workload,
 * the publication date and deadline, the removal of contact persons, and the
 * job record.
 *
 * Failure contract: a page that cannot be read throws, so the standard
 * pipeline keeps the stored jobs. Only a vacancy page the source itself
 * answers 404/410 for is left out of the run.
 */
import { createHash } from 'node:crypto';
import POSTAL_DATA from '../../data/swiss-locality-postal-codes.json' with { type: 'json' };
import { slugify } from './crawler-template.mjs';
import { appendSlugDisambiguator, detectLang } from './dedicated-crawler-common.mjs';
import { decodeEntities, detectHealthcareExperienceLevel, htmlToText } from './hospital-custom-html-helpers.mjs';
import { isPlaceholderStreetAddress } from './jobposting-field-provenance.mjs';
import { jsonLdBlocks } from './prospector/extract.mjs';
import { evaluateSourceBackedSwissGeography } from './prospector/location-evidence.mjs';
import { politeFetch } from './prospector/polite-fetch.mjs';
import { createSpecUrlPolicy, resolveProspectorFetch } from './prospector/public-fetch-policy.mjs';
import { isStoreFronted, markStoreFronted } from './residential-store-gate.mjs';
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { stripContactPII } from './strip-contact-pii.mjs';
import { resolveSwissPostalCodeCanton, resolveSwissPostalCodePlace } from './swiss-locality-directory.mjs';
import {
  inferAnyCanton, normalizeSwissCantonCode, normalizeSwissTargetLocationText,
  swissCityFromLocationField, swissMunicipalityCantons,
} from './target-swiss-locations.mjs';
import { settleVacancyLocations, VacancyLocationError } from './vacancy-location-exclusion.mjs';

export const PUBLIC_SECTOR = 'Amministrazione Pubblica';
const DEFAULT_DELAY_MS = 1500;

/* ── Requests ──────────────────────────────────────────────── */

export function createPublicReader({ origins, delayMs = DEFAULT_DELAY_MS, fetchImpl, lookupImpl } = {}) {
  const policy = createSpecUrlPolicy({ seedUrls: origins }, { lookupImpl });
  return {
    async read(url, { captureHeaders, captureBytes } = {}) {
      let bytes;
      let transport = fetchImpl;
      if (captureBytes) {
        // A PDF does not survive being read as text: keep the answer's bytes.
        const send = resolveProspectorFetch(fetchImpl);
        transport = async (target, init) => {
          const response = await send(target, init);
          if (response.ok) bytes = await response.clone().arrayBuffer();
          return response;
        };
        if (isStoreFronted(send)) markStoreFronted(transport);
      }
      const result = await politeFetch(url, {
        hostDelayMs: delayMs, urlPolicy: policy, dispatcher: policy.dispatcher,
        retries: 2, timeoutMs: 45_000, captureHeaders, ...(transport ? { fetchImpl: transport } : {}),
      });
      if (result.ok) return captureBytes ? { ...result, bytes } : result;
      // «fetch failed» is what the pipeline reads as a connection-level failure.
      const reason = result.status ? `Source page unavailable (${result.status})` : 'fetch failed';
      throw Object.assign(new Error(`${reason}: ${url} ${result.error || ''}`.trim()), {
        status: result.status || undefined,
      });
    },
    close: () => policy.dispatcher.close(),
  };
}

/** Run `work` with an injected reader (tests) or with a paced one of our own. */
export async function withPublicReader(options, readerConfig, work) {
  if (options?.read) return work(options.read);
  const reader = createPublicReader({ ...readerConfig, fetchImpl: options?.fetchImpl ?? readerConfig.fetchImpl });
  try {
    return await work(reader.read);
  } finally {
    await reader.close();
  }
}

/* ── Field readers ─────────────────────────────────────────── */

export function cleanText(value = '') {
  return decodeEntities(decodeEntities(String(value ?? '')).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** `YYYY-MM-DD` from an ISO or a Swiss `dd.mm.yyyy` date, '' for anything else. */
export function isoSourceDate(raw) {
  const value = String(raw ?? '').trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(value);
  const swiss = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
  const [year, month, day] = iso ? iso.slice(1) : swiss ? [swiss[3], swiss[2], swiss[1]] : [];
  if (!year) return '';
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return date.getUTCMonth() === Number(month) - 1 ? date.toISOString().slice(0, 10) : '';
}

/**
 * The workload the source states, from the first text that carries one. Only
 * pass the title and the source's own workload field: a percentage in the body
 * of an ad is as often a pension share as a workload.
 */
export function statedPensum(...texts) {
  for (const text of texts) {
    const value = String(text ?? '');
    // The lookbehinds keep the tail of a year or of «1'000» from being read.
    const range = /(?<!\d)(?<!\d[.,'’])(\d{1,3})\s*%?\s*(?:[-–—]|bis|à)\s*(\d{1,3})\s*%/i.exec(value);
    const single = range ? null : /(?<!\d)(?<!\d[.,'’])(\d{1,3})\s*%/.exec(value);
    // Some ads write the range downwards («100 - 80 %»).
    const [min, max] = [Number(range?.[1] ?? single?.[1]), Number(range?.[2] ?? single?.[1])].sort((a, b) => a - b);
    if (min >= 1 && max <= 100) {
      return { pensumMin: min, pensumMax: max, pensum: min === max ? `${max}%` : `${min} - ${max}%` };
    }
  }
  return {};
}

/** The page's `JobPosting` block in the shape a parser hands on, or `null`. */
export function readJobPosting(html = '') {
  const nodes = jsonLdBlocks(html).flatMap((block) => [block, ...(block?.['@graph'] || [])].flat());
  const posting = nodes.find((node) => [node?.['@type']].flat().includes('JobPosting'));
  if (!posting) return null;
  return {
    title: cleanText(posting.title),
    // Some portals escape the markup itself, so decode before reading it.
    description: htmlToText(decodeEntities(String(posting.description || ''))),
    places: [posting.jobLocation].flat().map((place) => place?.address).filter(Boolean),
    datePosted: String(posting.datePosted || ''),
    validThrough: String(posting.validThrough || ''),
    employmentType: [posting.employmentType].flat().find((type) => typeof type === 'string') || '',
  };
}

/* ── Contact persons ───────────────────────────────────────── */

const PHONE_RE = /(?:(?:\+|00)41[\s./-]*(?:\(0\)[\s./-]*)?|\b0)\d{2}[\s./-]*\d{3}[\s./-]*\d{2}[\s./-]*\d{2}(?!\d)/;
// «vorname.nachname@»; the office mailboxes an application goes to are not a person.
const PERSONAL_EMAIL_RE = /(?<![\w.+-])(?!(?:jobs?|bewerbung\p{L}*|hr|personal\p{L}*|recruiting|rekrutierung|info|kontakt|karriere|office|admin)[._-])\p{L}[\p{L}'’]*(?:[._-]\p{L}[\p{L}'’]*)+@[\w.-]+\.\p{L}{2,}/iu;
// Words that only introduce a number or an address: without them nothing is left.
const CONTACT_LABEL_RE = /(?<!\p{L})(?:tel|telefon|tél|téléphone|mobile?|natel|direkt|t|m|d|e-?mail|mail|kontakt|unter|oder|ou|per|via)(?!\p{L})/giu;
const CONTACT_CUE_RE = /Fragen|Auskunft|Auskünfte|Kontakt|renseignement|question/i;
const FULL_NAME_RE = /\p{Lu}\p{Ll}+\s+\p{Lu}\p{Ll}+/u;
const NAME_LINE_RE = /^(?:(?:Herr|Frau|Dr\.|Prof\.|M\.|Mme|Monsieur|Madame)\s+)*\p{Lu}[\p{L}'’-]+(?:\s+(?:von|van|de|del|da|di|le))?(?:\s+\p{Lu}[\p{L}'’-]+){1,2}(?:\s*,[^.!?:]*)?$/u;
// A number or address that opens its line: the signature under a name.
const OPENS_WITH_CONTACT_RE = new RegExp(`^(?:(?:tel|telefon|tél|mobile?|natel|direkt|t|m|d|e-?mail|mail)(?!\\p{L})[\\s.:]*)?(?:${PHONE_RE.source}|${PERSONAL_EMAIL_RE.source})`, 'iu');
// «Beide sind unter … erreichbar»: the persons are named one sentence earlier.
const BACK_REFERENCE_RE = /^(?:Er|Sie|Beide|Diese[rs]?)(?!\p{L})[^.!?]*erreich/u;
// A sentence ends here, except after an abbreviation or in a date («1. März»).
// It also ends after a bare web address followed by a capital.
const SENTENCE_BREAK_RE = /(?<=[.!?])(?<!(?<!\p{L})(?:Stv|Stellv|abw|Dr|Prof|Hr|Fr|Tel|tél|Nr|St|lic|iur|phil|dipl|med|Mme|M|bzw|ca|inkl|z|B)\.)(?!(?<=\b\d{1,2}\.)\s+(?:Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)(?!\p{L}))\s+(?=["«(•]?\p{Lu})|(?<=(?:https?:\/\/|www\.)\S*[\p{L}\d/])\s+(?=\p{Lu})/u;

const carriesContact = (text) => PHONE_RE.test(text) || PERSONAL_EMAIL_RE.test(text);

const isContactOnly = (text) => !/\p{L}/u.test(text
  .replace(new RegExp(PHONE_RE, 'g'), ' ')
  .replace(new RegExp(PERSONAL_EMAIL_RE, 'giu'), ' ')
  .replace(CONTACT_LABEL_RE, ' '));

/** Drop what introduced a bare number: a name (and role) line, or the sentence asking to get in touch. */
function dropIntroduction(kept) {
  const isName = (unit) => unit && unit.text.length <= 80 && NAME_LINE_RE.test(unit.text);
  if (isName(kept.at(-2))) kept.splice(-2);
  else if (isName(kept.at(-1)) || (kept.length && CONTACT_CUE_RE.test(kept.at(-1).text) && FULL_NAME_RE.test(kept.at(-1).text))) kept.pop();
}

/**
 * The ad without its contact persons: every sentence carrying a phone number or
 * a personal e-mail address goes, with the name that introduces it. The job
 * text around it stays as it was.
 */
export function removeContactPersons(description = '') {
  const lines = String(description).split('\n');
  let out = String(description);
  if (lines.some(carriesContact)) {
    const sentences = lines.map((line) => line.trim().split(SENTENCE_BREAK_RE).filter(Boolean));
    const kept = [];
    let afterContact = false;
    sentences.forEach((texts, index) => {
      for (const text of texts) {
        const contact = carriesContact(text);
        if (contact && !afterContact && (isContactOnly(text) || OPENS_WITH_CONTACT_RE.test(text) || BACK_REFERENCE_RE.test(text))) {
          dropIntroduction(kept);
        }
        if (!contact) kept.push({ index, text });
        afterContact = contact;
      }
    });
    out = lines.map((line, index) => {
      const left = kept.filter((unit) => unit.index === index).map((unit) => unit.text);
      // A line that lost nothing stays exactly as written.
      if (left.length === sentences[index].length) return line;
      return left.length ? left.join(' ') : null;
    }).filter((line) => line !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  // The shared helper writes Italian over «Name (Tel…)», and «(Telearbeit)» or
  // «(Telefon, Schalter)» match that too: only lines holding a number go through it.
  return out.split('\n')
    .map((line) => (PHONE_RE.test(line) || /\(\s*tel(?:\.|efon(?!\p{L}))[^)]*\d/iu.test(line) ? stripContactPII(line) : line))
    .join('\n');
}

/* ── Workplace ─────────────────────────────────────────────── */

// Labels that name no place: the administration's seat is then the answer.
const NOT_A_PLACE_RE = /^(?:diverse|verschiedene|mehrere|div\.)(?!\p{L})|^(?:ganze[rnms]?\s+)?kanton(?!\p{L})|(?<!\p{L})(?:ganzer\s+kanton|kantonsweit|home[\s-]?office)(?!\p{L})/iu;
const PLACE_LABEL_RE = /(?:(?:Arbeitsort|Dienstort|Einsatzort|Stellenort|Lieu de travail)\s*(?:ist|est|befindet sich|liegt|:)\s*:?\s*(?:(?:in|à)\s+)?|Arbeitsplatz(?:\s+(?:ist|befindet sich|liegt)\s+in|\s+in|\s*:)\s+)((?:\d{4}\s+)?\p{Lu}(?:St\.|\([A-Z]{2}\)|[^\n.;:()]){1,60})/gu;

/** The places the ad's own text labels as the workplace. */
function workplacesFromText(text = '') {
  return [...String(text).matchAll(PLACE_LABEL_RE)].map((match) => match[1].trim());
}

function cantonsOf(name) {
  return swissMunicipalityCantons(name, { includeOfficialLocalities: true });
}

const localityKey = (name) => normalizeSwissTargetLocationText(name)
  .replace(/\b(?:sankt|saint)\b/g, 'st').replace(/\bbei\b/g, 'b');

/** Canton of a locality name and postcode the official directory lists as a pair. */
function cantonOfPair(name, postalCode) {
  const key = localityKey(name);
  if (!Object.hasOwn(POSTAL_DATA.crossCantonLocalities, key)) return '';
  return POSTAL_DATA.crossCantonLocalities[key].byPostalCode[postalCode]?.canton || '';
}

/** Canton of a postcode, '' when the directory does not place it in one. */
const cantonOfPostcode = (postalCode) => (
  resolveSwissPostalCodePlace(postalCode)?.canton || resolveSwissPostalCodeCanton(postalCode)
);

/**
 * One name among those a place string carries. `null`: not a name we know.
 * `conflict`: its postcode or canton sign contradicts it.
 */
function resolvePart(part, { region, employerCanton, postalCode }) {
  const cap = postalCode || /^(\d{4})\s+/.exec(part)?.[1] || '';
  let name = part.replace(/^\d{4}\s+/, '').replace(/\s*\([^)]*\)\s*$/, '');
  let marker = '';
  const suffix = /\s+([A-Z]{2})$/.exec(name);
  if (suffix && normalizeSwissCantonCode(suffix[1])) {
    marker = normalizeSwissCantonCode(suffix[1]);
    name = name.slice(0, suffix.index);
  }
  name = name.replace(/\s+\d{1,2}$/, '').trim();
  let cantons = cantonsOf(name);
  if (!cantons.length) {
    // District or street forms («Bern-Bümpliz»): the municipality inside them.
    const found = swissCityFromLocationField(name);
    cantons = found ? cantonsOf(found) : [];
    if (cantons.length) name = found;
  }
  if (!cantons.length && name.includes('-')) {
    // The same in French («Berne-Bümpliz»).
    const head = name.split('-')[0];
    cantons = cantonsOf(head);
    if (cantons.length) name = head;
  }
  const paired = cap && cantonOfPair(name, cap);
  if (paired) return { locality: name, canton: paired };
  if (!cantons.length) return null;
  const inferred = inferAnyCanton(name);
  const fits = (code) => cantons.includes(code) || code === inferred;
  const byPostcode = cap && cantonOfPostcode(cap);
  if (byPostcode) {
    // «Stein» with 8260 is Stein am Rhein: the postcode's own name can carry ours.
    const official = localityKey(resolveSwissPostalCodePlace(cap)?.locality || '');
    return fits(byPostcode) || official.startsWith(`${localityKey(name)} `)
      ? { locality: name, canton: byPostcode }
      : { conflict: true };
  }
  if (marker && !fits(marker)) return { conflict: true };
  const stated = [marker, region].find((code) => code && fits(code));
  // The only municipality record named «Biel» is the village in VS.
  const namesake = /^biel$/i.test(name) ? 'BE' : '';
  const canton = stated
    || namesake
    || (inferred === employerCanton && inferred)
    || (cantons.length === 1 ? cantons[0] : cantons.includes(employerCanton) && employerCanton);
  return canton ? { locality: name, canton } : null;
}

/**
 * One place as the ad writes it. `none`: it names no place. `unresolved`: it
 * names one we cannot put in a canton, which is never replaced by the seat.
 * Among several names, the one in the employer's canton, else the first.
 */
export function resolvePublicWorkplace(place = {}, { canton: employerCanton } = {}) {
  // «Oberdorf (SO)» is a canton sign, which the foreign check would read as a country code.
  const raw = cleanText(place.locality ?? place.addressLocality ?? '')
    .replace(/\s*\(([A-Z]{2})\)/g, (match, code) => (normalizeSwissCantonCode(code) ? ` ${code}` : match));
  if (!raw || NOT_A_PLACE_RE.test(raw)) return { kind: 'none' };
  const { explicitlyForeign } = evaluateSourceBackedSwissGeography([
    { location: raw, addressCountry: place.addressCountry },
  ]);
  if (explicitlyForeign) return { kind: 'foreign' };
  const postalTown = /(?:^|[,;]\s*)(\d{4}\s+[^,;/]+)/.exec(raw)?.[1];
  const parts = [postalTown, ...raw.split(/\s*(?:\/|,|;|\||\+|&|\s(?:und|et|sowie|oder|ou)\s)\s*/)]
    .filter((part) => part && !NOT_A_PLACE_RE.test(part))
    .map((part) => part.trim());
  const postalCode = /^\d{4}$/.test(String(place.postalCode ?? '').trim()) ? String(place.postalCode).trim() : '';
  const hints = { region: normalizeSwissCantonCode(place.addressRegion), employerCanton, postalCode };
  const outcomes = parts.map((part) => resolvePart(part, hints)).filter(Boolean);
  const named = outcomes.filter((outcome) => !outcome.conflict);
  let resolved = named.find((outcome) => outcome.canton === employerCanton) || named[0];
  if (!resolved && !outcomes.length && postalCode && parts.length) {
    // A name the directory does not know: the postcode alone places the ad.
    const canton = cantonOfPostcode(postalCode);
    if (canton) resolved = { locality: resolveSwissPostalCodePlace(postalCode)?.locality || parts[0], canton };
  }
  if (!resolved) return { kind: 'unresolved' };
  const street = cleanText(place.streetAddress ?? '').replace(/[,;\s]+$/, '');
  return {
    kind: 'ad', ...resolved, postalCode,
    streetAddress: street && !NOT_A_PLACE_RE.test(street) && !isPlaceholderStreetAddress(street) ? street : '',
  };
}

/**
 * Where the vacancy is: the ad's structured data, then what the portal's list
 * prints, then what the ad's text labels as the workplace, and the employer's
 * seat only when none of them names a place.
 */
function settleWorkplace(employer, { id, places = [], listed = '', description = '' }) {
  let unresolved = '';
  for (const group of [places, listed ? [{ locality: listed }] : []]) {
    const outcomes = group.map((place) => resolvePublicWorkplace(place, employer));
    const named = outcomes.filter((outcome) => outcome.kind === 'ad');
    const chosen = named.find((outcome) => outcome.canton === employer.canton)
      || named[0]
      || outcomes.find((outcome) => outcome.kind === 'foreign');
    if (chosen) return chosen;
    const index = outcomes.findIndex((outcome) => outcome.kind === 'unresolved');
    if (index >= 0) unresolved ||= group[index].locality ?? group[index].addressLocality;
  }
  for (const labelled of workplacesFromText(description)) {
    const resolved = resolvePublicWorkplace({ locality: labelled }, employer);
    // A labelled line that runs on into prose proves nothing: only a resolved place counts.
    if (resolved.kind === 'ad') return resolved;
  }
  if (unresolved) throw new VacancyLocationError(id, 'unverifiable', { sourceLocation: unresolved });
  return {
    kind: 'fallback', locality: employer.city, canton: employer.canton,
    postalCode: employer.postalCode, streetAddress: employer.streetAddress || '',
  };
}

/* ── Job record ────────────────────────────────────────────── */

/**
 * The job of one vacancy, or `null` when the ad places it abroad. `vacancy`
 * carries what the source says; nothing here is invented beyond the seat
 * fallback described above.
 */
export function buildPublicVacancy(employer, vacancy) {
  const title = cleanText(vacancy.title);
  const description = removeContactPersons(String(vacancy.description || '').trim());
  if (!title || !description) throw new Error(`${employer.key}: vacancy ${vacancy.id} has no title or body`);
  const workplace = settleWorkplace(employer, {
    id: vacancy.id, places: vacancy.places, listed: vacancy.listed, description,
  });
  if (workplace.kind === 'foreign') return null;
  const pensum = statedPensum(vacancy.workload, title);
  const temporary = /(?<!un)befristet|mutterschaftsvertretung|(?<!in)détermin|temporaire/i.test(`${vacancy.term || ''} ${title}`);
  // Without a stated workload nobody said full-time: «OTHER» records that.
  const declared = /full|vollzeit/i.test(vacancy.employmentType || '') ? '' : vacancy.employmentType;
  const employmentType = pensum.pensumMax
    ? (pensum.pensumMax < 90 ? 'PART_TIME' : 'FULL_TIME')
    : declared || 'OTHER';
  const partTime = employmentType === 'PART_TIME';
  const sourceLang = detectLang(description, 'de');
  // Every slug carries the vacancy's own suffix, so it does not depend on which
  // other ads are listed or in what order.
  const slugDisambiguator = createHash('sha1').update(`${employer.key}-${vacancy.id}`).digest('hex').slice(0, 8);
  const slug = appendSlugDisambiguator(slugify(`${title} ${employer.key} ${workplace.locality}`), slugDisambiguator);
  const validThrough = isoSourceDate(vacancy.validThrough);
  return {
    id: `${employer.key}-${vacancy.id}`,
    externalId: String(vacancy.id),
    slug,
    slugByLocale: { [sourceLang]: slug },
    slugDisambiguator,
    company: vacancy.company || employer.name,
    companyKey: employer.key,
    companyDomain: employer.domain,
    source: `${employer.name} (${employer.portal})`,
    sourceLang,
    crawledAt: vacancy.crawledAt || new Date().toISOString(),
    title,
    titleByLocale: { [sourceLang]: title },
    description,
    descriptionByLocale: { [sourceLang]: description },
    needsRetranslation: true,
    url: vacancy.url,
    applyUrl: vacancy.url,
    location: workplace.locality,
    canton: workplace.canton,
    addressLocality: workplace.locality,
    addressRegion: workplace.canton,
    addressCountry: 'CH',
    country: 'CH',
    postalCode: workplace.postalCode || '',
    ...(workplace.streetAddress ? { streetAddress: workplace.streetAddress } : {}),
    ...pensum,
    employmentType,
    contract: temporary ? 'temporary' : partTime ? 'part-time' : pensum.pensumMax ? 'full-time' : 'other',
    category: PUBLIC_SECTOR,
    sector: PUBLIC_SECTOR,
    experienceLevel: detectHealthcareExperienceLevel(title),
    currency: 'CHF',
    featured: false,
    ...sourcePostingDateFields(isoSourceDate(vacancy.datePosted)),
    ...(validThrough ? { validThrough } : {}),
    requirements: [],
    requirementsByLocale: { [sourceLang]: [] },
    // Read by `collectPublicVacancies` for the run's report, then removed.
    locationOrigin: workplace.kind,
  };
}

/**
 * Read every listed vacancy, one at a time. The returned array carries
 * `discoveredCount`, `locationSources` (ad / fallback) and the exclusions.
 */
export async function collectPublicVacancies(employer, entries, readVacancy) {
  const settled = [];
  for (const entry of entries) {
    try {
      settled.push({ status: 'fulfilled', value: await readVacancy(entry) });
    } catch (error) {
      if (error?.status === 404 || error?.status === 410) {
        console.warn(`  ⚠️ ${employer.key}: vacancy page gone (${error.status}), not published: ${entry.url}`);
        continue;
      }
      if (!(error instanceof VacancyLocationError)) throw error;
      settled.push({ status: 'rejected', reason: error });
    }
  }
  // Nothing listed or every page gone: no proof of an empty board, so the
  // pipeline keeps the stored jobs.
  if (!settled.length) return Object.assign([], { discoveredCount: entries.length });
  const { values, locationExclusions } = settleVacancyLocations(employer.key, settled);
  const locationSources = { ad: 0, fallback: 0 };
  const jobs = values.filter(Boolean).map(({ locationOrigin, ...job }) => {
    locationSources[locationOrigin] += 1;
    return job;
  });
  console.log(`📋 ${employer.name}: ${jobs.length}/${entries.length} vacancies; workplace from the ad ${locationSources.ad}, from the seat ${locationSources.fallback}`);
  return Object.assign(jobs, {
    discoveredCount: entries.length,
    locationSources,
    ...(locationExclusions.count ? { locationExclusions } : {}),
  });
}

/** A listing that declares more vacancies than were read is incomplete: fail, keep the stored jobs. */
export function assertListingComplete(employer, entries, declared) {
  if (Number.isFinite(declared) && entries.length < declared) {
    throw new Error(`${employer.key}: listing incomplete, ${entries.length} of ${declared} declared vacancies read`);
  }
}

/** `urlPrefixes` narrows the hosts an employer shares with others (Refline, Solique). */
export function publicEmployerMatchers(employer) {
  const prefixes = employer.urlPrefixes || employer.origins.map((origin) => `${origin}/`);
  return {
    isCompanyJob: (job) => job?.companyKey === employer.key,
    isTrustedDomain: (rawUrl = '') => prefixes.some((prefix) => String(rawUrl).startsWith(prefix)),
  };
}
