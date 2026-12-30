#!/usr/bin/env node
/**
 * Public notices in the Ticino official gazette's AI-TI20 personnel rubric.
 * Reads only the public publication-list API. The list payload contains the
 * notice body; detail requests and browser/proxy fallbacks are unnecessary.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  normalizeDescriptionSpace,
  normalizeSpace,
  slugify,
  stripHtml,
} from './crawler-template.mjs';
import { isSliceFile } from './crawler-source-hosts.mjs';
import { removeItalianContactNames } from './public-employer-source.mjs';
import { comparableTitle } from './seco-jobroom-corpus-index.mjs';
import { scrubContactData } from './seco-jobroom-job-parser.mjs';
import { extractDeadline } from './ticino-comuni-notice.mjs';
import { normalizeCompanyName } from './prospector/coverage.mjs';
import { resolveSourceBackedSwissGeography } from './prospector/location-evidence.mjs';
import { sourcePostingDateCandidatesFields } from './source-posting-date.mjs';
import { workloadPercent, PART_TIME_MAX_WORKLOAD } from './employment-workload.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { parseMunicipalDate } from './ticino-comuni-job-parser.mjs';
import { iterateJsonArrayFile } from './read-large-json.mjs';
import { resolveFoglioOfficialApplicationEvidence } from '../../services/foglioOfficialApplicationEvidence.mjs';

export const FOGLIO_UFFICIALE_TI_KEY = 'foglio-ufficiale-ti';
export const FOGLIO_UFFICIALE_TI_NAME = 'Foglio ufficiale del Cantone Ticino';
export const FOGLIO_UFFICIALE_TI_API = 'https://www.amtsblattportal.ch/api/v1/publications';
const PDF_ORIGIN = 'https://www.amtsblattportal.ch/api/v1/publications';
const RUBRIC = 'AI-TI';
const SUB_RUBRIC = 'AI-TI20';
const TENANT = 'kabti';
const PAGE_SIZE = 100;
const REQUEST_TIMEOUT_MS = 20_000;
const DAY_MS = 86_400_000;
const COMPLETE_SNAPSHOTS = new WeakSet();
const SUPPORTED_LANGUAGES = new Set(['it', 'de', 'fr', 'en']);
const APPLICATION_DELIVERY_TYPES = new Set(['writing', 'electronically', 'electronicallyAndWriting']);
const ENTITY_WORD_RE = /\b(?:amministraz\w*|cantone|repubblica|dipartiment\w*|municip\w*|comun[ei]|comunità|città|consiglio|serviz\w*|uffici\w*|istitut\w*|organizzaz\w*|direzion\w*|divisione|sezione|ente|opera|centro|casa|ospedal\w*|azienda|fondaz\w*|associaz\w*|consorz\w*|cooperativa|segreteria|universit\w*|scuol\w*|polizia|tribunal\w*|kanton|gemeinde|schule|universität|verwaltung|dienst|amt|commune|service|office|département|ecole|école|autorité|fondation|établissement)(?![\p{L}\p{N}_])/iu;
const PERSON_PREFIX_RE = /^(?:sig(?:\.|nora?\b|n\.?ra\b)|signor[ae]?\b|herr\b|frau\b|mme\b|madame\b|monsieur\b|mr\.?\b|mrs\.?\b|dr\.?\b)\s+/iu;
const SOURCE_LOCATION_RE = /^(?:luogo(?:\s+di\s+lavoro)?|sede(?:\s+(?:di\s+lavoro|di\s+servizio))?|posto\s+di\s+lavoro|arbeitsort|einsatzort|dienstort|lieu\s+de\s+travail|lieu\s+d['’]affectation)\s*[:\-–]\s*(.+)$/iu;
const ORG_SUBJECT_RE = /\b(?:il|lo|la|l['’]|der|die|das|le|les)\s+((?:repubblica(?:\s+e\s+cantone)?|cantone|consiglio(?:\s+di\s+stato)?|dipartimento|municipio|comune|amministrazione|istituto|scuola|organizzazione|fondazione|associazione|ente|azienda|consorzio|servizio|ufficio|direzione|kanton|gemeinde|verwaltung|dienst|amt|commune|service|office|département|école|fondation|établissement)\b[^,.;:\n]{0,100}?)\s+(?:indice|indicono|bandisce|bandiscono|cerca|cercano|ricerca|recrute|recherchent|cherche|sucht|suchen|stellt\s+ein|engage|assume|assumono|ouvre|apre|mette\s+a\s+concorso)\b/iu;

const MONTHS = new Map([
  ['gennaio', 1], ['januar', 1], ['janvier', 1], ['january', 1],
  ['febbraio', 2], ['februar', 2], ['février', 2], ['fevrier', 2], ['february', 2],
  ['marzo', 3], ['märz', 3], ['marz', 3], ['maerz', 3], ['mars', 3], ['march', 3],
  ['aprile', 4], ['april', 4], ['avril', 4],
  ['maggio', 5], ['mai', 5], ['may', 5],
  ['giugno', 6], ['juni', 6], ['juin', 6], ['june', 6],
  ['luglio', 7], ['juli', 7], ['juillet', 7], ['july', 7],
  ['agosto', 8], ['august', 8], ['août', 8], ['aout', 8],
  ['settembre', 9], ['september', 9], ['septembre', 9],
  ['ottobre', 10], ['oktober', 10], ['octobre', 10], ['october', 10],
  ['novembre', 11], ['november', 11],
  ['dicembre', 12], ['dezember', 12], ['décembre', 12], ['decembre', 12], ['december', 12],
]);

function isoCalendarDay(year, month, day) {
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const parsed = new Date(`${iso}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso : '';
}

function dateFromText(value, publishedIso = '') {
  const text = normalizeSpace(stripHtml(String(value || '')));
  if (!text) return '';
  // No word boundary after the day: the API sends «2026-12-17T00:00:00.000Z», where a «T» follows it.
  const iso = /\b(\d{4})-(\d{2})-(\d{2})(?!\d)/.exec(text);
  if (iso) return isoCalendarDay(iso[1], iso[2], iso[3]);
  const numeric = /\b(\d{1,2})[./](\d{1,2})[./](\d{2,4})\b/.exec(text);
  if (numeric) return parseMunicipalDate(`${numeric[1]}.${numeric[2]}.${numeric[3]}`);

  const normalized = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const months = [...MONTHS.keys()].map((month) => month.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
  const monthPattern = months.join('|');
  const dayFirst = new RegExp(`\\b(\\d{1,2})\\.?\\s+(${monthPattern})(?:\\s+(\\d{4}))?\\b`, 'iu').exec(normalized);
  const monthFirst = new RegExp(`\\b(${monthPattern})\\s+(\\d{1,2})(?:,)?\\s+(\\d{4})\\b`, 'iu').exec(normalized);
  const named = dayFirst || monthFirst;
  if (named) {
    const monthName = dayFirst ? dayFirst[2] : monthFirst[1];
    const month = MONTHS.get(monthName) || MONTHS.get(monthName.normalize('NFC'));
    const day = dayFirst ? dayFirst[1] : monthFirst[2];
    const year = (dayFirst ? dayFirst[3] : monthFirst[3]) || publishedIso.slice(0, 4);
    if (month && year) return isoCalendarDay(year, month, day);
  }
  return '';
}

function deadlineFromNotice(content, body, publicationDate) {
  const direct = dateFromText(content?.deadlineApplicationDocuments, publicationDate);
  if (direct) return direct;
  const combined = `${String(content?.deadlineApplicationDocuments || '')}\n${body}`;
  const extracted = extractDeadline(combined, { publishedIso: publicationDate });
  if (extracted) return extracted;

  const anchors = /(?:termine|scadenza|entro|frist|bewerbung(?:sfrist)?|bis\s+zum|date\s+limite|délai|delai|jusqu['’]au|jusqu['’à])/giu;
  for (const match of combined.matchAll(anchors)) {
    const candidate = dateFromText(combined.slice(match.index + match[0].length, match.index + match[0].length + 180), publicationDate);
    if (candidate && (!publicationDate || candidate >= publicationDate)) return candidate;
  }
  return '';
}

function languageOf(meta) {
  const language = String(meta?.language || '').trim().toLowerCase().slice(0, 2);
  return SUPPORTED_LANGUAGES.has(language) ? language : '';
}

function titleForLanguage(value, language) {
  if (typeof value === 'string') return normalizeSpace(stripHtml(value));
  if (!value || typeof value !== 'object') return '';
  return normalizeSpace(stripHtml(value[language] || value.it || value.de || value.fr || value.en || ''));
}

function roleText(content) {
  return normalizeSpace(stripHtml(String(content?.jobInformation || '')));
}

function isGenericTitle(title) {
  return /^(?:personale|concorso(?:\s+pubblico)?|concorso\s+per\s+l['’]assunzione\s+di\s+personale|assunzione\s+di\s+personale|ricerca\s+di\s+personale|avviso\s+di\s+concorso|bando(?:\s+di\s+concorso)?|personalbedarf|stellenbesetzung|concours|engagement\s+de\s+personnel|recrutement|assunzione\s+personale)$/iu.test(normalizeSpace(title).replace(/,?\s*\d{1,3}\s*(?:[-–]\s*\d{1,3}\s*)?%$/u, ''));
}

/**
 * The role a notice is about. Every title of the rubric opens with «Annuncio di lavoro per l'assunzione di un/a …» and
 * most close with the workload and the town, which the ad already states in their own fields.
 *
 * @param {string} raw      title as published
 * @param {string} location town of the ad, dropped from the end of the title
 */
export function foglioRoleTitle(raw, location = '') {
  const source = normalizeSpace(raw).replace(/\s+,/g, ',');
  let title = source
    .replace(/^annuncio\s+di\s+lavoro\s*(?::|per\b)?\s*/iu, '')
    .replace(/\s*\(concorso\s+n\.?\s*[\d/ ]+\)/iu, '');
  const town = normalizeSpace(location).toLowerCase();
  if (town && title.toLowerCase().endsWith(`, ${town}`)) title = title.slice(0, -town.length - 2);
  title = title
    .replace(/^(?:per\s+)?(?:l['’]\s*)?assunzione\s+di\s+(?=\S)/iu, '')
    .replace(/^(?:per\s+)?la\s+ricerca\s+di\s+/iu, '')
    .replace(/^la\s+nomina\s+e\s+l['’]\s*incarico\s+di\s+/iu, 'nomina e incarico di ')
    .replace(/^un['’]\s*(?=\p{L})|^un(?:[/o]\S*|a)?\s+(?=\p{L})/iu, '')
    .replace(/^(?=(?:il|lo|la|i|gli|le)\s+\p{L})/iu, 'personale per ')
    .trim();
  if (!title) return source;
  return title.charAt(0).toUpperCase() + title.slice(1);
}

/** «… apre il concorso per l'assunzione di: Ergoterapista 50% per la sede …» → the role, when the title names none. */
function roleFromNoticeText(text) {
  const match = /(?:\balla\s+ricerca\s+di|\bassunzione\s+di|\bposizion[ei]\s+come)\s*:?\s+(.{4,110}?)(?=\s+(?:al|per|presso|con|a\s+tempo|da|in)\s|\s*\d{1,3}\s*(?:[-–]\s*\d{1,3}\s*)?%|[.;:]|$)/iu.exec(text);
  return match ? foglioRoleTitle(match[1].replace(/^[\s•\-–]+/u, '')) : '';
}

/** Notices that only point at www.ti.ch/concorsi: the same openings are read there, with their full text. */
function pointsAtCantonalList(content) {
  const advertisement = stripHtml(String(content?.jobAdvertisement || ''));
  return /\bti\.ch\/concorsi\b/iu.test(`${roleText(content)} ${advertisement}`) && !meetsSourceBodyFloor(advertisement);
}

function isPersonLike(line) {
  const value = normalizeSpace(line);
  if (!value) return false;
  if (PERSON_PREFIX_RE.test(value)) return true;
  if (ENTITY_WORD_RE.test(value)) return false;
  const words = value.split(/\s+/);
  return words.length >= 2 && words.length <= 4
    && words.every((word) => /^[\p{Lu}][\p{L}'’.-]*$/u.test(word));
}

function employerFromText(text) {
  const match = ORG_SUBJECT_RE.exec(String(text || ''));
  return match ? normalizeSpace(match[1].replace(/[\s,:;.-]+$/, '')) : '';
}

function employerFromRegistration(content, body, meta) {
  const firstLine = String(content?.registrationOffice || '').split(/\r?\n/).map(normalizeSpace).find(Boolean) || '';
  if (firstLine && !isPersonLike(firstLine)) return firstLine;
  const named = employerFromText(body);
  if (named) return named;
  // The office that filed the notice is the employer when it is a municipality or an institution. The cantonal
  // offices are not: the State Council's secretariat files the notices of third parties.
  const filedBy = normalizeSpace(meta?.registrationOffice?.displayName || '');
  return ENTITY_WORD_RE.test(filedBy) && !/^repubblica\s+e\s+cantone\b/iu.test(filedBy) ? filedBy : '';
}

function contactNameFromRegistration(content) {
  const firstLine = String(content?.registrationOffice || '').split(/\r?\n/).map(normalizeSpace).find(Boolean) || '';
  if (!isPersonLike(firstLine)) return null;
  const name = firstLine.replace(PERSON_PREFIX_RE, '').split(/[;,|/]/, 1)[0].trim();
  const parts = name.split(/\s+/).filter((part) => /^[\p{L}'’.-]+$/u.test(part));
  return parts.length >= 2 ? { firstName: parts[0], lastName: parts[parts.length - 1] } : null;
}

function locationFromContent(content, language, body) {
  const info = content?.informationMunicipality;
  const townValue = typeof info?.town === 'string'
    ? info.town
    : typeof info?.town?.[language] === 'string' ? info.town[language] : '';
  // «Amministrazione cantonale» in the town field is an office: the municipality is in `localization`.
  const town = ENTITY_WORD_RE.test(townValue) ? '' : normalizeSpace(townValue);
  const postalCode = normalizeSpace(info?.swissZipCode ?? '');
  if (town) {
    const raw = `${postalCode ? `${postalCode} ` : ''}${town}`;
    const resolved = resolveSourceBackedSwissGeography({
      location: raw,
      addressLocality: town,
      addressRegion: 'TI',
      addressCountry: 'CH',
      postalCode,
    });
    return resolved ? { location: resolved.location, addressLocality: town, postalCode } : { location: raw, addressLocality: town, postalCode };
  }

  for (const localized of Array.isArray(content?.localization) ? content.localization : []) {
    const reference = localized?.municipalityId?.term;
    const name = typeof reference?.[language] === 'string' ? normalizeSpace(reference[language]) : '';
    if (!name) continue;
    const resolved = resolveSourceBackedSwissGeography({ location: name, addressLocality: name, addressRegion: 'TI', addressCountry: 'CH' });
    if (resolved) return { location: resolved.location, addressLocality: name, postalCode: '' };
  }

  for (const line of String(body || '').split(/\r?\n/)) {
    const match = SOURCE_LOCATION_RE.exec(normalizeSpace(line));
    if (!match) continue;
    const raw = normalizeSpace(match[1]);
    const resolved = resolveSourceBackedSwissGeography({ location: raw, addressRegion: 'TI', addressCountry: 'CH' });
    if (resolved) return { location: resolved.location, addressLocality: resolved.location.split(/[,;/|]/)[0].trim(), postalCode: '' };
  }
  return { location: 'Ticino', addressLocality: '', postalCode: '' };
}

function percentageFields(value) {
  const text = normalizeSpace(value);
  const range = /\b(\d{1,3})\s*%?\s*[-–—]\s*(\d{1,3})\s*%(?!\d)/u.exec(text);
  if (range) return { pensumMin: Math.min(Number(range[1]), Number(range[2])), pensumMax: Math.max(Number(range[1]), Number(range[2])) };
  const single = /\b(\d{1,3})\s*%(?!\d)/u.exec(text);
  if (single) return { pensumMin: Number(single[1]), pensumMax: Number(single[1]) };
  return {};
}

function normalizedPercentage(value) {
  const text = normalizeSpace(value);
  if (/%/.test(text)) return text;
  return /^\d{1,3}(?:\s*[-–—]\s*\d{1,3})?$/.test(text) ? `${text}%` : text;
}

function safeHttpUrl(raw) {
  try {
    const url = new URL(String(raw || '').trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch {
    return '';
  }
}

function noticeBody(content, location, deadline) {
  const parts = [];
  const jobInformation = roleText(content);
  const advertisement = normalizeDescriptionSpace(stripHtml(String(content.jobAdvertisement || '')));
  if (jobInformation && !advertisement.toLowerCase().includes(jobInformation.toLowerCase())) {
    parts.push(jobInformation);
  }
  if (content.jobPercentage && !advertisement.includes(String(content.jobPercentage))) {
    parts.push(String(content.jobPercentage));
  }
  if (location.location && !advertisement.toLowerCase().includes(location.location.toLowerCase())) {
    parts.push(location.location);
  }
  if (deadline && !advertisement.includes(deadline)) parts.push(deadline);
  if (advertisement) parts.push(advertisement);
  return normalizeDescriptionSpace(scrubContactData(parts.join('\n\n'), contactNameFromRegistration(content)));
}

function publicationText(record, language, location, deadline, pdfUrl) {
  const content = record?.content || {};
  const evidenceLine = language === 'de'
    ? `Unterzeichnetes offizielles PDF; massgebend: ${pdfUrl}`
    : language === 'fr'
      ? `PDF officiel signé, faisant foi : ${pdfUrl}`
      : language === 'en'
        ? `Signed official PDF; this document is authoritative: ${pdfUrl}`
        : `PDF ufficiale firmato, che fa fede: ${pdfUrl}`;
  return normalizeDescriptionSpace(`${evidenceLine}\n\n${noticeBody(content, location, deadline)}`);
}

function publishedDay(meta, now) {
  const raw = String(meta?.publicationDate || '').trim();
  const fields = sourcePostingDateCandidatesFields([raw], now);
  return fields.postingDateSource === 'reported' ? fields.postedDate.slice(0, 10) : '';
}

function dayAge(publicationDate, now) {
  if (!publicationDate) return null;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(now);
  return Math.floor((Date.parse(`${today}T00:00:00.000Z`) - Date.parse(`${publicationDate}T00:00:00.000Z`)) / DAY_MS);
}

/** Parse one exact AI-TI20 publication. A null job has a stable exclusion reason. */
export function parseFoglioUfficialeTiPublication(record, { now = new Date() } = {}) {
  const meta = record?.meta || {};
  const content = record?.content || {};
  if (meta.rubric !== RUBRIC || meta.subRubric !== SUB_RUBRIC || meta.publicationState !== 'PUBLISHED') {
    return { job: null, reason: 'out-of-rubric' };
  }
  const id = normalizeSpace(meta.id);
  if (!id) throw new Error('Foglio ufficiale AI-TI20 publication is missing meta.id');
  const sourceLang = languageOf(meta);
  if (!sourceLang) return { job: null, reason: 'unsupported-language' };

  const publicationDate = publishedDay(meta, now);

  if (pointsAtCantonalList(content)) return { job: null, reason: 'listed-on-ti-ch-concorsi' };

  const sourceBody = stripHtml(String(content.jobAdvertisement || ''));
  const location = locationFromContent(content, sourceLang, sourceBody);
  const info = roleText(content);
  const title = [
    foglioRoleTitle(titleForLanguage(meta.title, sourceLang), location.addressLocality),
    roleFromNoticeText(info),
    info,
  ].find((candidate) => candidate && candidate.length <= 220 && !isGenericTitle(candidate));
  if (!title) return { job: null, reason: 'missing-role' };
  const pdfUrl = `${PDF_ORIGIN}/${encodeURIComponent(id)}/pdf`;
  if (!meetsSourceBodyFloor(noticeBody(content, location, ''))) return { job: null, reason: 'thin-source-body' };

  const company = normalizeSpace(employerFromRegistration(content, sourceBody, meta));
  if (!company) return { job: null, reason: 'unclear-employer' };
  const deadline = deadlineFromNotice(content, noticeBody(content, location, ''), publicationDate);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(now);
  if (deadline && deadline < today) return { job: null, reason: 'expired-deadline' };
  if (!deadline) {
    const age = dayAge(publicationDate, now);
    if (age === null) return { job: null, reason: 'missing-publication-date' };
    if (age < 0 || age >= 30) return { job: null, reason: 'no-deadline-over-30-days' };
  }

  const finalDescription = removeItalianContactNames(publicationText(record, sourceLang, location, deadline, pdfUrl));
  if (!meetsSourceBodyFloor(noticeBody(content, location, deadline))) return { job: null, reason: 'thin-source-body' };
  const posted = sourcePostingDateCandidatesFields([String(meta.publicationDate || '')], now);
  const slug = slugify(`${title} ${company} ${location.location}`);
  const percentage = normalizedPercentage(content.jobPercentage);
  const percentValue = workloadPercent(percentage);
  const contract = Number.isFinite(percentValue)
    ? (percentValue < PART_TIME_MAX_WORKLOAD ? 'part-time' : 'full-time')
    : undefined;
  const deliveryType = content.deliveryOfApplication?.selectType;
  const applicationEvidence = resolveFoglioOfficialApplicationEvidence({
    id: `${FOGLIO_UFFICIALE_TI_KEY}-${id}`,
    externalId: id,
    companyKey: FOGLIO_UFFICIALE_TI_KEY,
    url: pdfUrl,
    deadline,
    validThrough: deadline,
    validThroughSource: deadline ? 'source' : undefined,
    officialNoticeApplicationDelivery: deliveryType,
  }, now);
  const sourceApplyUrl = safeHttpUrl(content.url);
  const applyUrl = sourceApplyUrl
    || (applicationEvidence?.kind === 'direct-posting' ? applicationEvidence.targetUrl : '');
  const officialApplicationEvidenceId = !sourceApplyUrl && applicationEvidence?.kind === 'direct-posting'
    ? applicationEvidence.externalId
    : '';
  return {
    job: {
      id: `${FOGLIO_UFFICIALE_TI_KEY}-${id}`,
      externalId: id,
      slug,
      slugByLocale: { [sourceLang]: slug },
      company,
      companyKey: FOGLIO_UFFICIALE_TI_KEY,
      title,
      titleByLocale: { [sourceLang]: title },
      description: finalDescription,
      descriptionByLocale: { [sourceLang]: finalDescription },
      location: location.location,
      canton: 'TI',
      addressRegion: 'TI',
      addressCountry: 'CH',
      ...(location.addressLocality ? { addressLocality: location.addressLocality } : {}),
      ...(location.postalCode ? { postalCode: location.postalCode } : {}),
      ...percentageFields(percentage),
      ...(contract ? { contract, employmentType: contract === 'part-time' ? 'PART_TIME' : 'FULL_TIME' } : {}),
      ...(deadline ? { deadline, validThrough: deadline, validThroughSource: 'source' } : {}),
      url: pdfUrl,
      ...(applyUrl ? { applyUrl } : {}),
      // Same value as `externalId` above: consumers accept the evidence only when the two match.
      ...(officialApplicationEvidenceId ? { officialApplicationEvidenceId } : {}),
      ...(APPLICATION_DELIVERY_TYPES.has(deliveryType) ? { officialNoticeApplicationDelivery: deliveryType } : {}),
      source: `${FOGLIO_UFFICIALE_TI_NAME}; avviso ${normalizeSpace(meta.publicationNumber || id)}; PDF firmato, fa fede`,
      sourceLang,
      ...(posted.postingDateSource === 'reported' ? {
        datePosted: posted.datePosted,
        postedDate: posted.postedDate,
        postingDateSource: posted.postingDateSource,
      } : {}),
      crawledAt: now.toISOString(),
    },
    reason: '',
  };
}

function storedDeadline(job) {
  const explicit = dateFromText(job?.deadline, String(job?.datePosted || job?.postedDate || ''));
  if (explicit) return explicit;
  const body = job?.descriptionByLocale?.[job?.sourceLang] || job?.description || '';
  const fromText = extractDeadline(String(body), { publishedIso: String(job?.datePosted || job?.postedDate || '').slice(0, 10) });
  if (fromText) return fromText;
  return job?.validThroughSource === 'source'
    ? dateFromText(job?.validThrough, String(job?.datePosted || job?.postedDate || ''))
    : '';
}

function duplicateKey(job) {
  const employer = normalizeCompanyName(job?.company || '');
  const role = comparableTitle(job?.title || '');
  const deadline = storedDeadline(job);
  return employer && role && deadline ? `${employer}|${role}|${deadline}` : '';
}

const ROLE_FILLER = new Set(('concorso concorsi generale assunzione personale posizione posizioni presso tempo pieno parziale '
  + 'determinato indeterminato anno scolastico comune comunale citta cantone amministrazione divisione ufficio servizio istituto '
  + 'della dello delle degli dell alla allo alle agli dalla oppure').split(' ').map((word) => word.slice(0, 6)));

/**
 * Word stems of a role, so «Apprendisti impiegati di commercio» and «Apprendista impiegato/a commercio» compare equal,
 * and «Operatore OSA/OSS» equals the role written in full. The town of the ad is not part of its role.
 */
function roleStems(title, town) {
  const townWords = new Set(town.split(' '));
  const words = comparableTitle(title)
    .replace(/\boss\b/g, 'operatore sociosanitario')
    .replace(/\bosa\b/g, 'operatore socioassistenziale')
    .replace(/\bsocio (?=sanitari|assistenzial)/g, 'socio')
    .replace(/\b(?:percentual[ei]|lavorativ[ae]|variabil[ei]|permanente|trice)\b/g, ' ')
    .split(' ');
  return new Set(words
    .filter((word) => word.length >= 4 && !/\d/.test(word) && !townWords.has(word))
    .map((word) => word.slice(0, 6))
    .filter((stem) => !ROLE_FILLER.has(stem)));
}

/** «Città di Locarno - Risorse Umane» and «Comune di Locarno» → `locarno`; «O.T.A.F.» stays comparable with «OTAF». */
function employerStem(company) {
  return normalizeCompanyName(String(company || '')
    .replace(/\b(?:\p{L}\.){3,}/gu, (match) => match.replaceAll('.', ''))
    .replace(/\s+-\s+(?:risorse|divisione|settore|servizio|ufficio|sezione)\b.*$/iu, '')
    .replace(/^(?:citt[àa]|comune|municipio)\s+di\s+/iu, ''));
}

/** Two openings that name no employer are not from the same employer. */
const sameEmployer = (notice, ad) => notice.employer !== '' && notice.employer === ad.employer;

/**
 * The same opening read from the employer's own page: same deadline, most role words in common, and either the same
 * employer or a notice that names the town of the ad. An ad that states no deadline needs the same employer and
 * nearly every role word. When either side names no employer the two stay apart: who offers the job is unknown.
 * The gazette words titles and offices its own way, so an exact comparison never matched. The shared words are weighed
 * against the words of both titles: «Operatore» is not «Operatore socio-sanitario», and a notice for three roles is
 * not the ad for one of them.
 */
function sameOpening(notice, ad) {
  if (!notice.deadline || (ad.deadline && ad.deadline !== notice.deadline)) return false;
  const shared = [...notice.role].filter((stem) => ad.role.has(stem)).length;
  if (shared === 0 || shared / (notice.role.size + ad.role.size - shared) < (ad.deadline ? 0.6 : 0.8)) return false;
  return sameEmployer(notice, ad)
    || (notice.employer !== '' && ad.employer !== '' && ad.deadline !== '' && ad.town.length >= 4
      && ` ${notice.text} `.includes(` ${ad.town} `));
}

/** A notice for several roles is already online when the same employer has an ad for each of them, with that deadline. */
function everyRoleListed(notice, ads) {
  const parts = ads.filter((ad) => notice.deadline && ad.deadline === notice.deadline && sameEmployer(notice, ad)
    && ad.role.size > 0 && [...ad.role].every((stem) => notice.role.has(stem)));
  const covered = new Set(parts.flatMap((ad) => [...ad.role]));
  return parts.length > 1 && covered.size / notice.role.size >= 0.8;
}

function openingOf(job) {
  const town = comparableTitle(String(job?.addressLocality || job?.location || '').replace(/^\d{4}\s+/, ''));
  return {
    deadline: storedDeadline(job),
    role: roleStems(job?.title || '', town),
    employer: employerStem(job?.company),
    town,
    text: comparableTitle(`${job?.title || ''} ${job?.company || ''} ${job?.location || ''}`),
  };
}

/** The open ads of the canton read by the other crawlers. */
function existingOpenings(root) {
  const openings = [];
  const dir = path.join(root, 'data', 'jobs', 'by-crawler');
  if (!fs.existsSync(dir)) throw new Error('Foglio ufficiale duplicate check: crawler slices are missing');
  const files = fs.readdirSync(dir).filter(isSliceFile).sort();
  if (files.length === 0) throw new Error('Foglio ufficiale duplicate check: no crawler slices were readable');
  for (const file of files) {
    if (file.replace(/\.json$/i, '').toLowerCase() === FOGLIO_UFFICIALE_TI_KEY) continue;
    for (const job of iterateJsonArrayFile(path.join(dir, file))) {
      if (job?.canton && job.canton !== 'TI') continue;
      openings.push(openingOf(job));
    }
  }
  return openings;
}

function publicApiUrl(page, size) {
  const url = new URL(FOGLIO_UFFICIALE_TI_API);
  url.searchParams.set('publicationStates', 'PUBLISHED');
  url.searchParams.set('tenant', TENANT);
  url.searchParams.set('subRubrics', SUB_RUBRIC);
  url.searchParams.set('pageRequest.page', String(page));
  url.searchParams.set('pageRequest.size', String(size));
  url.searchParams.set('includeContent', 'true');
  return url;
}

async function readPage(page, size, fetchImpl) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(publicApiUrl(page, size), {
      method: 'GET',
      headers: { 'user-agent': 'data-check/1.0', accept: 'application/json' },
      signal: controller.signal,
      redirect: 'error',
    });
    if (!response?.ok) throw new Error(`Foglio ufficiale API returned HTTP ${response?.status ?? 'unknown'} on page ${page}`);
    const payload = await response.json();
    if (!Array.isArray(payload?.content) || !Number.isSafeInteger(payload?.total)
      || !Number.isSafeInteger(payload?.pageRequest?.page) || !Number.isSafeInteger(payload?.pageRequest?.size)) {
      throw new Error(`Foglio ufficiale API returned an incomplete page ${page}`);
    }
    if (payload.pageRequest.page !== page || payload.pageRequest.size < 1 || payload.pageRequest.size > size) {
      throw new Error(`Foglio ufficiale API returned unexpected pagination metadata on page ${page}`);
    }
    const expected = Math.max(0, Math.min(payload.pageRequest.size, payload.total - page * payload.pageRequest.size));
    if (payload.content.length !== expected) {
      throw new Error(`Foglio ufficiale API page ${page} has ${payload.content.length} of ${expected} expected records`);
    }
    return payload;
  } finally {
    clearTimeout(timeout);
  }
}

/** Fetch and verify every page, parse notices, then exclude open duplicates. */
export async function fetchAllFoglioUfficialeTiJobs({
  root = path.resolve(process.cwd()),
  now = new Date(),
  fetchImpl = fetch,
  pageSize = PAGE_SIZE,
} = {}) {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > PAGE_SIZE) {
    throw new Error(`Foglio ufficiale pageSize must be an integer from 1 to ${PAGE_SIZE}`);
  }
  const first = await readPage(0, pageSize, fetchImpl);
  const pageSizeFromSource = first.pageRequest.size;
  const total = first.total;
  const records = [...first.content];
  const ids = new Set(records.map((record) => String(record?.meta?.id || '')));
  if (ids.has('') || ids.size !== records.length) throw new Error('Foglio ufficiale first page has missing or duplicate publication IDs');
  const pages = Math.ceil(total / pageSizeFromSource);
  if (pages > 1_000) throw new Error(`Foglio ufficiale API declares an unexpected ${pages}-page snapshot`);
  for (let page = 1; page < pages; page += 1) {
    const next = await readPage(page, pageSizeFromSource, fetchImpl);
    if (next.total !== total || next.pageRequest.size !== pageSizeFromSource) {
      throw new Error(`Foglio ufficiale API changed its snapshot while paging at page ${page}`);
    }
    for (const record of next.content) {
      const id = String(record?.meta?.id || '');
      if (!id || ids.has(id)) throw new Error(`Foglio ufficiale API page ${page} has a missing or repeated publication ID`);
      ids.add(id);
      records.push(record);
    }
  }
  if (records.length !== total) throw new Error(`Foglio ufficiale snapshot has ${records.length} of ${total} declared records`);

  const stats = { received: records.length, published: 0, duplicates: 0, excluded: {} };
  const candidates = [];
  for (const record of records) {
    const parsed = parseFoglioUfficialeTiPublication(record, { now });
    if (!parsed.job) {
      stats.excluded[parsed.reason] = (stats.excluded[parsed.reason] || 0) + 1;
      continue;
    }
    candidates.push(parsed.job);
  }
  candidates.sort((a, b) => String(b.datePosted || '').localeCompare(String(a.datePosted || '')) || a.title.localeCompare(b.title, 'it'));
  const needsCorpusLookup = candidates.some((job) => Boolean(duplicateKey(job)));
  const openings = needsCorpusLookup ? existingOpenings(root) : [];
  const seenCurrent = new Set();
  const jobs = [];
  for (const job of candidates) {
    const key = duplicateKey(job);
    const notice = openingOf(job);
    if ((key && seenCurrent.has(key)) || openings.some((ad) => sameOpening(notice, ad))
      || everyRoleListed(notice, openings)) {
      stats.duplicates += 1;
      continue;
    }
    if (key) seenCurrent.add(key);
    jobs.push(job);
  }
  stats.published = jobs.length;
  console.log(`[${FOGLIO_UFFICIALE_TI_KEY}] ${JSON.stringify(stats)}`);
  COMPLETE_SNAPSHOTS.add(jobs);
  return { jobs, discoveredCount: records.length, fetchOutcome: 'ok', stats };
}

export function validateFoglioUfficialeTiSnapshot(jobs) {
  return COMPLETE_SNAPSHOTS.has(jobs);
}

export function isFoglioUfficialeTiJob(job) {
  return job?.companyKey === FOGLIO_UFFICIALE_TI_KEY;
}

export function isTrustedFoglioUfficialeTiDomain(rawUrl = '') {
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'https:' && url.hostname.toLowerCase() === 'www.amtsblattportal.ch';
  } catch {
    return false;
  }
}
