/**
 * What the crawlers of public administrations share when the employer's own
 * portal is read directly: paced requests, the workplace the ad names (the
 * seat of the administration only when it names none), the stated workload,
 * the publication date and deadline, and the job record.
 *
 * Failure contract: a page that cannot be read throws, so the standard
 * pipeline keeps the stored jobs. Only a vacancy page the source itself
 * answers 404/410 for is left out of the run.
 */
import { slugify } from './crawler-template.mjs';
import { appendSlugDisambiguator, detectLang } from './dedicated-crawler-common.mjs';
import { decodeEntities, detectHealthcareExperienceLevel, htmlToText } from './hospital-custom-html-helpers.mjs';
import { isPlaceholderStreetAddress } from './jobposting-field-provenance.mjs';
import { jsonLdBlocks } from './prospector/extract.mjs';
import { evaluateSourceBackedSwissGeography } from './prospector/location-evidence.mjs';
import { politeFetch } from './prospector/polite-fetch.mjs';
import { createSpecUrlPolicy } from './prospector/public-fetch-policy.mjs';
import { sourcePostingDateFields } from './source-posting-date.mjs';
import {
  inferAnyCanton, normalizeSwissCantonCode, swissCityFromLocationField, swissMunicipalityCantons,
} from './target-swiss-locations.mjs';
import { resolveVacancyCanton } from './vacancy-canton.mjs';
import { settleVacancyLocations, VacancyLocationError } from './vacancy-location-exclusion.mjs';

export const PUBLIC_SECTOR = 'Amministrazione Pubblica';
const DEFAULT_DELAY_MS = 1500;

/* ── Requests ──────────────────────────────────────────────── */

export function createPublicReader({ origins, delayMs = DEFAULT_DELAY_MS, fetchImpl } = {}) {
  const policy = createSpecUrlPolicy({ seedUrls: origins });
  return {
    async read(url, { captureHeaders } = {}) {
      const result = await politeFetch(url, {
        hostDelayMs: delayMs, urlPolicy: policy, dispatcher: policy.dispatcher,
        retries: 2, timeoutMs: 45_000, captureHeaders, ...(fetchImpl ? { fetchImpl } : {}),
      });
      if (result.ok) return result;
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
    const range = /(\d{1,3})\s*%?\s*(?:[-–—]|bis|à)\s*(\d{1,3})\s*%/i.exec(value);
    const single = range ? null : /(\d{1,3})\s*%/.exec(value);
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

/* ── Workplace ─────────────────────────────────────────────── */

// Labels that name no place: the administration's seat is then the answer.
const NOT_A_PLACE_RE = /^(?:diverse|verschiedene|mehrere|div\.)(?!\p{L})|^(?:ganze[rnms]?\s+)?kanton(?!\p{L})|(?<!\p{L})(?:ganzer\s+kanton|kantonsweit|home[\s-]?office)(?!\p{L})/iu;
const PLACE_LABEL_RE = /(?:Arbeitsort|Dienstort|Einsatzort|Stellenort|Lieu de travail)\s*(?:ist|est|:)\s*:?\s*((?:\d{4}\s+)?\p{Lu}[^\n.;:()]{2,60})/u;

/** A place the ad's own text labels as the workplace, '' when it has no such line. */
export function workplaceFromText(text = '') {
  return PLACE_LABEL_RE.exec(String(text))?.[1]?.trim() || '';
}

function cantonsOf(name) {
  return swissMunicipalityCantons(name, { includeOfficialLocalities: true });
}

/** The postcode picks between the cantons of a locality that spans several. */
function cantonOfPostcode(name, postalCode) {
  try {
    return resolveVacancyCanton(name, { postalCode, inferCanton: () => '', fallbackCanton: '' });
  } catch {
    return '';
  }
}

function resolvePart(part, { region, employerCanton, postalCode }) {
  let name = part.replace(/^\d{4}\s+/, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
  const marker = /\s+([A-Z]{2})$/.exec(name);
  if (marker && normalizeSwissCantonCode(marker[1])) name = name.slice(0, marker.index);
  name = name.replace(/\s+\d{1,2}$/, '');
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
  if (!cantons.length) return null;
  // «Biel» is BE although the only municipality record of that name is in VS:
  // the canton the source states, or the employer's own, can name the other one.
  const inferred = inferAnyCanton(name);
  const stated = [marker && normalizeSwissCantonCode(marker[1]), region]
    .find((code) => code && (cantons.includes(code) || code === inferred));
  const canton = (cantons.length > 1 && postalCode && cantonOfPostcode(name, postalCode))
    || stated
    || (inferred === employerCanton && inferred)
    || (cantons.length === 1 ? cantons[0] : cantons.includes(employerCanton) && employerCanton);
  return canton ? { locality: name, canton } : null;
}

/**
 * One place as the ad writes it. `none`: it names no place. `unresolved`: it
 * names one we cannot put in a canton, which is never replaced by the seat.
 */
export function resolvePublicWorkplace(place = {}, { canton: employerCanton } = {}) {
  const raw = cleanText(place.locality ?? place.addressLocality ?? '');
  if (!raw || NOT_A_PLACE_RE.test(raw)) return { kind: 'none' };
  const { explicitlyForeign } = evaluateSourceBackedSwissGeography([
    { location: raw, addressCountry: place.addressCountry },
  ]);
  if (explicitlyForeign) return { kind: 'foreign' };
  const postalTown = /(?:^|[,;]\s*)\d{4}\s+([^,;/]+)/.exec(raw)?.[1];
  const parts = [postalTown, ...raw.split(/\s*(?:\/|,|;|\||\+|&|\s(?:und|et|sowie|oder|ou)\s)\s*/)]
    .filter((part) => part && !NOT_A_PLACE_RE.test(part));
  const postalCode = /^\d{4}$/.test(String(place.postalCode ?? '').trim()) ? String(place.postalCode).trim() : '';
  const hints = { region: normalizeSwissCantonCode(place.addressRegion), employerCanton, postalCode };
  for (const part of parts) {
    const resolved = resolvePart(part.trim(), hints);
    if (!resolved) continue;
    const street = cleanText(place.streetAddress ?? '').replace(/[,;\s]+$/, '');
    return {
      kind: 'ad', ...resolved, postalCode,
      streetAddress: street && !NOT_A_PLACE_RE.test(street) && !isPlaceholderStreetAddress(street) ? street : '',
    };
  }
  return { kind: 'unresolved' };
}

/**
 * Where the vacancy is: the ad's structured data, then what its text labels as
 * the workplace, and the employer's seat only when neither names a place.
 */
function settleWorkplace(employer, { id, places = [], description = '' }) {
  const labelled = workplaceFromText(description);
  let unresolved = '';
  for (const place of places) {
    const resolved = resolvePublicWorkplace(place, employer);
    if (resolved.kind === 'ad' || resolved.kind === 'foreign') return resolved;
    if (resolved.kind === 'unresolved') unresolved ||= place.locality ?? place.addressLocality;
  }
  if (labelled) {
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
  const description = String(vacancy.description || '').trim();
  if (!title || !description) throw new Error(`${employer.key}: vacancy ${vacancy.id} has no title or body`);
  const workplace = settleWorkplace(employer, { id: vacancy.id, places: vacancy.places, description });
  if (workplace.kind === 'foreign') return null;
  const pensum = statedPensum(vacancy.workload, title);
  const temporary = /(?<!un)befristet|mutterschaftsvertretung|(?<!in)détermin|temporaire/i.test(`${vacancy.term || ''} ${title}`);
  const partTime = pensum.pensumMax < 90;
  const employmentType = partTime ? 'PART_TIME' : pensum.pensumMax ? 'FULL_TIME' : vacancy.employmentType || 'OTHER';
  const sourceLang = detectLang(description, 'de');
  const slug = slugify(`${title} ${employer.key} ${workplace.locality}`);
  const validThrough = isoSourceDate(vacancy.validThrough);
  return {
    id: `${employer.key}-${vacancy.id}`,
    externalId: String(vacancy.id),
    slug,
    slugByLocale: { [sourceLang]: slug },
    company: employer.name,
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
    contract: temporary ? 'temporary' : partTime ? 'part-time' : 'full-time',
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
  const slugs = new Set();
  const jobs = values.filter(Boolean).map(({ locationOrigin, ...job }) => {
    locationSources[locationOrigin] += 1;
    if (slugs.has(job.slug)) {
      job.slug = appendSlugDisambiguator(job.slug, slugify(job.externalId).slice(-12));
      job.slugByLocale = { [job.sourceLang]: job.slug };
    }
    slugs.add(job.slug);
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
