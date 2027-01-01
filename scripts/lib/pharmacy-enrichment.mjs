/**
 * Optional pharmacy-facts enrichment.
 *
 * The official catalogue remains the identity source. This module only reads
 * explicitly allow-listed public pages and authorised provider APIs, and
 * stores every accepted first-party fact with field-level provenance. For
 * Google Places it retains only the stable place ID after a transient identity
 * match, because the provider's caching policy does not permit persisting the
 * returned place content. It never scrapes a Google/Facebook search-result
 * page and never republishes reviews or ratings.
 */

import { JSDOM } from 'jsdom';
import {
  MAX_GOOGLE_PLACES_MONTHLY_REQUESTS,
  safeHttpsUrl,
  validatePharmacyEnrichmentConfig,
  validatePharmacyEnrichmentSnapshot,
} from './pharmacy-enrichment-validation.mjs';
import {
  googlePlacesMonthKey,
  googlePlacesProviderUsage,
  googlePlacesMonthlyLimit,
  isGooglePlacesStopStatus,
  reserveGooglePlacesRequest,
} from './google-places-budget.mjs';

export { validatePharmacyEnrichmentConfig, validatePharmacyEnrichmentSnapshot };

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const ITALIAN_DAYS = ['lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica'];
const ENGLISH_DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const ITALIAN_MONTHS = new Map([
  ['gennaio', 1], ['febbraio', 2], ['marzo', 3], ['aprile', 4],
  ['maggio', 5], ['giugno', 6], ['luglio', 7], ['agosto', 8],
  ['settembre', 9], ['ottobre', 10], ['novembre', 11], ['dicembre', 12],
]);
const SOURCE_RANK = Object.freeze({
  official: 60,
  association: 50,
  pharmacy: 45,
  verified_partner: 40,
  google_business_profile: 30,
  facebook: 25,
  directory: 10,
});

function providerUsageFor(previous, checkedAt) {
  // A malformed or already-exhausted ledger fails closed: it can never
  // authorize a request above the hard monthly ceiling.
  return googlePlacesProviderUsage(previous, checkedAt, MAX_GOOGLE_PLACES_MONTHLY_REQUESTS);
}

function googleMonthlyLimit(provider) {
  return Math.min(
    googlePlacesMonthlyLimit(provider?.monthlyRequestLimit, MAX_GOOGLE_PLACES_MONTHLY_REQUESTS),
    MAX_GOOGLE_PLACES_MONTHLY_REQUESTS,
  );
}

function text(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function normalize(value) {
  return text(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function normalizedTokens(value) {
  return new Set(normalize(value)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 2 && !['farmacia', 'farmacie', 'dott', 'dr', 'del', 'dei', 'della', 'sas', 'srl'].includes(token)));
}

function legalEntityKey(name) {
  return normalize(name)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\b(?:dott|dr) +/g, '')
    .replace(/\bsocieta a responsabilita limitata\b/g, 'srl')
    .replace(/\bsocieta in accomandita semplice\b/g, 'sas')
    .replace(/\bsocieta in nome collettivo\b/g, 'snc')
    .replace(/\bsocieta per azioni\b/g, 'spa')
    .replace(/\b(?:s a s|s r l|s n c|s p a)(?= |$)/g, (form) => form.replaceAll(' ', ''));
}

function sameLegalEntity(left, right) {
  const key = legalEntityKey(left);
  return Boolean(key && key === legalEntityKey(right));
}

const VAT_PATTERN = /\b(?:p\.?\s*iva|partita\s+iva|vat)\s*[:#-]?\s*((?:\d[ ./-]*){10}\d)(?!\d)/gi;

const LEGAL_FORM = /\b(?:srls?|sas|snc|spa|sapa|scarl|sagl|sarl|sa|ag|gmbh|ltd|llc|inc)\b/;
// Righe di recapito o di registro che possono stare fra il nome della società e la sua partita IVA.
const ENTITY_DETAIL_ROW = /^(?:sede(?: legale| operativa)?|indirizzo|via|viale|piazza|piazzale|corso|largo|strada|vicolo|contrada|cap|c\.?\s*f\b|codice fiscale|(?:n\.?\s*)?rea|telefono|tel|e-?mail|pec|\d)/;

function isEntityDetailRow(value) {
  const row = normalize(value).replace(/^[^a-z0-9]+/, '');
  return !row || (ENTITY_DETAIL_ROW.test(row) && !LEGAL_FORM.test(legalEntityKey(row)));
}

/** Testo del contenuto diviso nelle righe che la pagina mostra. */
function blockRows(content) {
  const rows = [];
  const walk = (node, owner) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        const last = rows.at(-1);
        if (last?.owner === owner) last.value += child.textContent;
        else if (text(child.textContent)) rows.push({ owner, value: child.textContent });
      } else if (child.nodeType === 1) {
        if (child.tagName === 'BR') owner = {};
        else if (/^(?:A|ABBR|B|EM|I|SMALL|SPAN|STRONG)$/.test(child.tagName)) walk(child, owner);
        else { walk(child, child); owner = {}; }
      }
    }
  };
  walk(content, content);
  return rows.map(({ owner, value }) => ({ heading: owner?.tagName === 'H1', value: text(value) }));
}

/**
 * Le partite IVA che la pagina attribuisce alla società del titolo: la riga
 * che contiene il numero nomina quella società, oppure dal titolo la separano
 * soltanto recapiti e dati di registro. Un altro nome in mezzo ferma la lettura.
 */
function vatNumbersOfHeading(content, headingName) {
  const rows = blockRows(content);
  const headingIndex = rows.findIndex((row) => row.heading && sameLegalEntity(row.value, headingName));
  const numbers = new Set();
  rows.forEach((row, index) => {
    for (const match of row.value.matchAll(VAT_PATTERN)) {
      const parts = row.value.slice(0, match.index).split(/[,;|–—]| - /).filter((part) => /[a-z0-9]/i.test(part));
      // Il nome della società può contenere virgole: vale il gruppo iniziale che lo ricompone.
      const nameEnd = parts.findIndex((_part, last) => sameLegalEntity(parts.slice(0, last + 1).join(' '), headingName));
      if (!parts.slice(nameEnd + 1).every(isEntityDetailRow)) continue;
      const followsHeading = headingIndex >= 0 && index > headingIndex
        && rows.slice(headingIndex + 1, index).every((between) => isEntityDetailRow(between.value));
      if (nameEnd >= 0 || followsHeading) numbers.add(vatNumber(match[1]));
    }
  });
  return numbers;
}

function digits(value) {
  return text(value).replace(/\D/g, '');
}

function vatNumber(value) {
  const candidate = digits(value);
  return /^\d{11}$/.test(candidate) ? candidate : undefined;
}

function normaliseTime(hour, minute) {
  const h = Number(hour);
  const m = Number(minute);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 24 || m < 0 || m > 59) return undefined;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function parseTime(value) {
  const match = text(value).match(/^(\d{1,2})[.:](\d{2})$/);
  return match ? normaliseTime(match[1], match[2]) : undefined;
}

function parseIntervalList(value) {
  return [...text(value).matchAll(/(\d{1,2})[.:](\d{2})\s*[-–—]\s*(\d{1,2})[.:](\d{2})/g)]
    .map((match) => ({ opens: normaliseTime(match[1], match[2]), closes: normaliseTime(match[3], match[4]) }))
    .filter((entry) => entry.opens && entry.closes);
}

function dayIndex(value, names) {
  const needle = normalize(value);
  return names.findIndex((day) => normalize(day) === needle);
}

function parseDayRange(value, names) {
  const raw = normalize(value).replace(/\./g, '');
  const range = raw.match(/^(?:da\s+)?([^\s,;-]+)\s+(?:a|al|ad|-)\s+([^\s,;-]+)$/i);
  if (range) {
    const from = dayIndex(range[1], names);
    const to = dayIndex(range[2], names);
    if (from >= 0 && to >= from) return DAYS.slice(from, to + 1);
  }
  const single = dayIndex(raw, names);
  return single >= 0 ? [DAYS[single]] : [];
}

export function parseItalianHours(value) {
  const raw = text(value);
  const result = [];
  // Handles the common municipal wording: "da lunedì a sabato: 8.30-20.00".
  const dayExpression = raw.match(/(?:da\s+)?(lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica)(?:\s+(?:a|al|ad|-)\s+(lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica))?\s*:?\s*([^;]+)/i);
  if (dayExpression) {
    const dayText = dayExpression[2] ? `${dayExpression[1]} a ${dayExpression[2]}` : dayExpression[1];
    const days = parseDayRange(dayText, ITALIAN_DAYS);
    for (const interval of parseIntervalList(dayExpression[3])) {
      for (const day of days) result.push({ dayOfWeek: day, opens: interval.opens, closes: interval.closes });
    }
  }

  // Also accept line-oriented English/Italian schedules when a source lists
  // each weekday separately instead of using a range.
  for (const names of [ITALIAN_DAYS, ENGLISH_DAYS]) {
    const pattern = new RegExp(`(?:^|[;|])\\s*(lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\\s*:?\\s*([^;|]+)`, 'ig');
    for (const match of raw.matchAll(pattern)) {
      const days = parseDayRange(match[1], names);
      for (const interval of parseIntervalList(match[2])) {
        for (const day of days) result.push({ dayOfWeek: day, opens: interval.opens, closes: interval.closes });
      }
    }
  }

  // Preserve an explicitly published closed day instead of silently making
  // the schedule look incomplete. The renderer and JSON-LD both know how to
  // distinguish this marker from an opening interval.
  const closedPattern = /\b(lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:\s+(?:a|al|ad|-)\s+(lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica|monday|tuesday|wednesday|thursday|friday|saturday|sunday))?\s*:?\s*(?:chius[oa]|closed)\b/gi;
  for (const match of raw.matchAll(closedPattern)) {
    const names = ITALIAN_DAYS.some((day) => normalize(day) === normalize(match[1])) ? ITALIAN_DAYS : ENGLISH_DAYS;
    const dayText = match[2] ? `${match[1]} a ${match[2]}` : match[1];
    for (const day of parseDayRange(dayText, names)) result.push({ dayOfWeek: day, opens: '', closes: '', isClosed: true });
  }
  return dedupeHours(result);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pdfIdentityMatches(pharmacy, bodyText) {
  const body = normalize(bodyText);
  const city = normalize(pharmacy.city);
  const number = (String(pharmacy.address || '').match(/\b\d+[a-z]?\b/i) || [])[0];
  const streetTokens = [...normalizedTokens(pharmacy.address)]
    .filter((token) => !/^(via|viale|piazza|corso|largo|strada|vicolo|contrada)$/.test(token));
  const nameTokens = [...normalizedTokens(pharmacy.name)].filter((token) => token !== city);
  return Boolean(
    city
    && body.includes(city)
    && number
    && body.includes(normalize(number))
    && streetTokens.some((token) => body.includes(token))
    && nameTokens.some((token) => body.includes(token)),
  );
}

function pdfSourceUpdatedAt(pdfText) {
  const match = normalize(pdfText).match(/\b(?:ed|edizione|aggiornato)\.?\s+(gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)\s+(\d{4})\b/i);
  if (!match) return undefined;
  const month = ITALIAN_MONTHS.get(match[1].toLowerCase());
  const year = Number(match[2]);
  return month && Number.isInteger(year) ? `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01T00:00:00.000Z` : undefined;
}

function pdfPhoneCandidate(pdfText, pharmacy) {
  const normalizedPdf = normalize(pdfText);
  const currentPhone = digits(pharmacy.phone);
  const streetToken = [...normalizedTokens(pharmacy.address)]
    .filter((token) => !/^(via|viale|piazza|corso|largo|strada|vicolo|contrada)$/.test(token))
    .sort((left, right) => right.length - left.length)[0];
  const nameToken = [...normalizedTokens(pharmacy.name)]
    .filter((token) => token !== normalize(pharmacy.city))
    .sort((left, right) => right.length - left.length)[0];
  const number = (String(pharmacy.address || '').match(/\b\d+[a-z]?\b/i) || [])[0];
  const rowAnchor = nameToken && streetToken && number
    ? new RegExp(`${escapeRegExp(nameToken)}[\\s\\S]{0,260}${escapeRegExp(streetToken)}[^0-9]{0,20}${escapeRegExp(number)}`, 'i')
    : null;
  const streetAnchor = streetToken && number
    ? new RegExp(`${escapeRegExp(streetToken)}[^0-9]{0,20}${escapeRegExp(number)}`, 'i')
    : null;
  const anchor = rowAnchor || streetAnchor;
  const anchorIndex = anchor ? normalizedPdf.search(anchor) : -1;
  const context = anchorIndex >= 0 ? normalizedPdf.slice(anchorIndex, anchorIndex + 180) : normalizedPdf;
  const candidates = [...context.matchAll(/(?:\+39[\s./-]*)?0(?:[\s./-]*\d){7,10}/g)]
    .map((match) => ({ raw: text(match[0]), value: digits(match[0]) }))
    .filter((candidate) => candidate.value.length >= 8 && candidate.value.length <= 12);
  const selected = candidates.find((candidate) => currentPhone && candidate.value === currentPhone) || candidates[0];
  return selected?.raw;
}

function pdfVatNumberCandidate(pdfText, pharmacy) {
  const candidates = new Map();
  const rows = String(pdfText).split(/[;\f]/);
  for (const row of rows) {
    let previousVatEnd = 0;
    for (const match of row.matchAll(VAT_PATTERN)) {
      const context = row.slice(Math.max(previousVatEnd, match.index - 720), match.index);
      previousVatEnd = match.index + match[0].length;
      const lines = context.split(/\r?\n/).map(text).filter(Boolean);
      const addressLine = lines.at(-1) || '';
      const streetIndex = addressLine.search(/\b(?:via|viale|piazza|corso|largo|strada|vicolo|contrada)\b/i);
      if (streetIndex < 0) continue;
      // Il civico deve appartenere al blocco subito prima della partita IVA.
      const entity = streetIndex === 0 ? lines.at(-2) : addressLine.slice(0, streetIndex);
      if (!sameLegalEntity(entity, pharmacy.name)) continue;
      const location = addressLine.slice(streetIndex);
      if (/\b(?:farmacia|farmacie|pharmacie|apotheke)\b/i.test(location)) continue;
      if (identityMatches(pharmacy, location, false)) candidates.set(vatNumber(match[1]), text(entity));
    }
  }
  if (candidates.size !== 1) return {};
  const [[value, legalEntityName]] = candidates;
  return { value, legalEntityName };
}

/** Extract only allow-listed facts from an official PDF row/list. */
export function extractPdfFacts(pdfText, pharmacy, source) {
  const sourceUpdatedAt = pdfSourceUpdatedAt(pdfText);
  if (!pdfIdentityMatches(pharmacy, pdfText)) return { facts: {}, sourceUpdatedAt, matched: false };
  const facts = {};
  if (new Set(source.fields || []).has('phone')) {
    const phone = pdfPhoneCandidate(pdfText, pharmacy);
    if (phone) facts.phone = phone;
  }
  const vat = source.fields?.includes('vatNumber') ? pdfVatNumberCandidate(pdfText, pharmacy) : {};
  if (vat.value) facts.vatNumber = vat.value;
  return { facts, sourceUpdatedAt, matched: true, legalEntityName: vat.legalEntityName };
}

/** Convert PDF bytes to text without persisting the source document. */
export async function extractPharmacyPdfText(bytes) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const data = bytes instanceof ArrayBuffer
    ? new Uint8Array(bytes)
    : ArrayBuffer.isView(bytes)
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : null;
  if (!data) throw new TypeError('pharmacy PDF source must be an ArrayBuffer or typed array');
  const pdf = await getDocumentProxy(data);
  try {
    const extracted = await extractText(pdf, { mergePages: false });
    return Array.isArray(extracted?.text) ? extracted.text.join('\n') : text(extracted?.text);
  } finally {
    try {
      await pdf.destroy();
    } catch {
      /* noop */
    }
  }
}

function dedupeHours(hours) {
  const seen = new Set();
  return hours.filter((hour) => {
    const key = `${hour.dayOfWeek}|${hour.opens}|${hour.closes}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function sourceMeta(source, checkedAt, fields, sourceUpdatedAt) {
  return {
    url: source.url,
    label: source.label,
    sourceType: source.sourceType,
    checkedAt,
    fields: [...new Set(fields)],
    ...(source.placeId ? { placeId: source.placeId } : {}),
    status: 'verified',
    ...(sourceUpdatedAt ? { sourceUpdatedAt } : {}),
  };
}

function sourceField(source, checkedAt) {
  return {
    url: source.url,
    sourceType: source.sourceType,
    checkedAt,
  };
}

function sourceRank(sourceType) {
  return SOURCE_RANK[sourceType] || 0;
}

function hasFieldValue(value) {
  return Array.isArray(value) ? value.length > 0 : typeof value === 'string' && value.trim().length > 0;
}

function setFact(record, field, value, source, checkedAt) {
  if (!hasFieldValue(value)) return false;
  const currentSource = record.fieldSources?.[field];
  if (currentSource && sourceRank(source.sourceType) < sourceRank(currentSource.sourceType)) return false;
  if (currentSource && sourceRank(source.sourceType) === sourceRank(currentSource.sourceType) && currentSource.url !== source.url) return false;
  record[field] = Array.isArray(value) ? value : text(value);
  record.fieldSources ||= {};
  record.fieldSources[field] = sourceField(source, checkedAt);
  return true;
}

function addExternalSource(record, source, checkedAt, fields, sourceUpdatedAt) {
  const googlePlaceIdentity = source.sourceType === 'google_business_profile' && source.placeId;
  if (!fields.length && !googlePlaceIdentity) return;
  record.externalSources ||= [];
  const next = sourceMeta(source, checkedAt, fields, sourceUpdatedAt);
  const key = `${next.sourceType}|${next.url}`;
  record.externalSources = [
    ...record.externalSources.filter((candidate) => `${candidate.sourceType}|${candidate.url}` !== key),
    next,
  ];
}

function sanitizePublicFacebookFacts(value) {
  const facts = value && typeof value === 'object' ? value : {};
  const sanitized = {};
  const phone = text(facts.phone);
  if (digits(phone).length >= 8 && digits(phone).length <= 15) sanitized.phone = phone;
  const email = text(facts.contactEmail);
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) sanitized.contactEmail = email;
  const website = safeHttpsUrl(facts.website);
  if (website) sanitized.website = website;
  if (Array.isArray(facts.openingHours)) {
    const openingHours = facts.openingHours.flatMap((hour) => {
      if (!hour || !DAYS.includes(hour.dayOfWeek)) return [];
      if (hour.isClosed === true) return [{ dayOfWeek: hour.dayOfWeek, opens: '', closes: '', isClosed: true }];
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(hour.opens || '')) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(hour.closes || ''))) return [];
      return [{ dayOfWeek: hour.dayOfWeek, opens: hour.opens, closes: hour.closes }];
    });
    if (openingHours.length) sanitized.openingHours = openingHours;
  }
  return sanitized;
}

function identityMatches(pharmacy, bodyText, requireName = true) {
  const body = normalize(bodyText);
  const city = normalize(pharmacy.city);
  const address = normalize(pharmacy.address);
  const streetName = address.replace(/\b\d+[a-z]?\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const number = (address.match(/\b\d+[a-z]?\b/i) || [])[0];
  if (!city || !body.includes(city)) return false;
  const streetTokens = [...normalizedTokens(streetName)]
    .filter((token) => !['via', 'viale', 'piazza', 'corso', 'largo', 'strada', 'vicolo', 'contrada'].includes(token))
    .filter((token) => token !== city && token.length >= 4);
  const numberPattern = number
    ? new RegExp(`(?:^|[^0-9])${escapeRegExp(number)}(?=$|[^0-9])`, 'i')
    : null;
  const civicNumberNear = (anchorIndex) => {
    if (!numberPattern || anchorIndex < 0) return !numberPattern;
    const windowStart = Math.max(0, anchorIndex - 24);
    const windowEnd = Math.min(body.length, anchorIndex + streetName.length + 96);
    return numberPattern.test(body.slice(windowStart, windowEnd));
  };
  const fullStreetIndex = streetName ? body.indexOf(streetName) : -1;
  const fullStreetMatch = !streetName || (fullStreetIndex >= 0 && civicNumberNear(fullStreetIndex));
  // Public registries may omit a middle street-name component (for example
  // "Via Matteotti" versus the catalogue's "Via Giacomo Matteotti"). Keep a
  // full normalized street-name + nearby civic-number match as the default;
  // the abbreviated fallback still requires a non-city street token beside a
  // street label and the same civic number.
  const abbreviatedStreetMatch = streetTokens.some((token) => {
    const tokenIndex = body.indexOf(token);
    if (tokenIndex < 0 || !civicNumberNear(tokenIndex)) return false;
    const prefix = body.slice(Math.max(0, tokenIndex - 80), tokenIndex);
    return /\b(?:via|viale|piazza|corso|largo|strada|vicolo|contrada)\b/i.test(prefix);
  });
  const streetMatch = fullStreetMatch || abbreviatedStreetMatch;
  if (!streetMatch) return false;
  if (!requireName) return Boolean(number && streetName);
  const tokens = [...normalizedTokens(pharmacy.name)];
  return tokens.length === 0 || tokens.some((token) => body.includes(token));
}

function parseSourceModifiedAt(document) {
  const value = document.querySelector('meta[property="article:modified_time"], meta[name="last-modified"]')?.getAttribute('content');
  const timestamp = value ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
}

const PHONE_PRIMARY_MARKER_RE = /\b(?:phone|telephone|telefono|telefon(?:nummer)?|tel)\b/i;
const PHONE_SECONDARY_MARKER_RE = /\b(?:mobile|mobil(?:e|telefon(?:nummer)?)?|cell(?:ular|ulare)?|handy|portable|whatsapp|fax)\b/i;
const SECONDARY_PHONE_PHRASE_RE = /\b(?:phone|telephone|telefono|telefon(?:nummer)?|tel)\s+(?:mobile|mobil(?:e|telefon(?:nummer)?)?|cell(?:ular|ulare)?|handy|portable)\b|\b(?:mobile|mobil(?:e|telefon(?:nummer)?)?|cell(?:ular|ulare)?|handy|portable)\s+(?:phone|telephone|telefono|telefon(?:nummer)?|tel)\b/i;
const LOCAL_PHONE_CONTACT_OWNERSHIP_RESET = Symbol('local phone contact ownership reset');

function phoneContactKind(context) {
  const label = normalize(context);
  const hasPrimaryMarker = PHONE_PRIMARY_MARKER_RE.test(label);
  const hasSecondaryMarker = PHONE_SECONDARY_MARKER_RE.test(label);
  if (hasPrimaryMarker && hasSecondaryMarker) {
    return SECONDARY_PHONE_PHRASE_RE.test(label) ? 'secondary' : 'ambiguous';
  }
  if (hasSecondaryMarker) return 'secondary';
  if (hasPrimaryMarker) return 'primary';
  return 'unknown';
}

function combinePhoneContactKinds(...kinds) {
  const knownKinds = kinds.filter((kind) => kind && kind !== 'unknown');
  if (knownKinds.includes('ambiguous')) return 'ambiguous';
  const uniqueKinds = [...new Set(knownKinds)];
  if (uniqueKinds.length > 1) return 'ambiguous';
  return uniqueKinds[0] || 'unknown';
}

function tablePhoneContactKind(link, localKind = 'unknown') {
  const cell = link.closest('td,th');
  const row = cell?.closest('tr');
  if (!cell || !row) return undefined;
  if (cell.tagName.toLowerCase() === 'th') {
    return combinePhoneContactKinds(localKind, phoneContactKind(cell.textContent));
  }

  const dataCells = [...row.cells];
  const columnIndex = dataCells.indexOf(cell);
  if (columnIndex < 0 || dataCells.some((candidate) => candidate.colSpan !== 1 || candidate.rowSpan !== 1)) return 'ambiguous';
  const rowHeaders = dataCells.filter((candidate) => candidate.tagName.toLowerCase() === 'th'
    && candidate !== cell
    && (!candidate.scope || candidate.scope.toLowerCase() === 'row'));
  if (rowHeaders.length > 1) return 'ambiguous';
  const rowHeader = rowHeaders[0];
  const rowHeaderKind = rowHeader ? phoneContactKind(rowHeader.textContent) : undefined;
  const table = row.closest('table');
  const headerSections = [...(table?.children || [])]
    .filter((candidate) => candidate.tagName.toLowerCase() === 'thead');
  if (headerSections.length > 1) return 'ambiguous';
  const headerRows = headerSections.length ? [...headerSections[0].rows] : [];

  if (!headerRows?.length) {
    if (rowHeaderKind && rowHeaderKind !== 'unknown'
      && localKind !== 'unknown' && rowHeaderKind !== localKind) return 'ambiguous';
    return combinePhoneContactKinds(localKind, rowHeaderKind);
  }

  const rowHeaderIndex = rowHeader ? dataCells.indexOf(rowHeader) : -1;
  const columnHeaderKinds = [];
  for (const headerRow of headerRows) {
    const headerCells = [...headerRow.cells];
    // Physical indices are safe only when every header row has a proven cell
    // for every data column. A row-header stub must occupy the same index.
    if (headerCells.length !== dataCells.length
      || headerCells.some((candidate) => candidate.tagName.toLowerCase() !== 'th'
        || candidate.colSpan !== 1 || candidate.rowSpan !== 1)) return 'ambiguous';
    if (rowHeaderIndex >= 0) {
      const rowHeaderStub = headerCells[rowHeaderIndex];
      if (!rowHeaderStub || phoneContactKind(rowHeaderStub.textContent) !== 'unknown'
        || (rowHeaderStub.scope && rowHeaderStub.scope.toLowerCase() !== 'col')) return 'ambiguous';
    }
    const header = headerCells[columnIndex];
    if (!header || (header.scope && header.scope.toLowerCase() !== 'col')) return 'ambiguous';
    columnHeaderKinds.push(phoneContactKind(header.textContent));
  }
  const columnHeaderKind = combinePhoneContactKinds(...columnHeaderKinds);
  if (rowHeaderKind && rowHeaderKind !== 'unknown'
    && localKind !== 'unknown' && rowHeaderKind !== localKind) return 'ambiguous';
  if (rowHeaderKind && rowHeaderKind !== 'unknown' && columnHeaderKind !== 'unknown'
    && rowHeaderKind !== columnHeaderKind) return 'ambiguous';
  if (localKind !== 'unknown' && columnHeaderKind !== 'unknown' && localKind !== columnHeaderKind) {
    // A generic "Telefono" column can contain a specifically labelled mobile
    // number. A mobile column contradicting a local phone label is ambiguous.
    if (columnHeaderKind !== 'primary' || localKind !== 'secondary') return 'ambiguous';
  }
  const effectiveColumnKind = localKind === 'secondary' && columnHeaderKind === 'primary'
    ? 'unknown'
    : columnHeaderKind;
  return combinePhoneContactKinds(localKind, rowHeaderKind, effectiveColumnKind);
}

function localPhoneContactKind(link) {
  const container = link.closest('li,dd') || link.parentElement;
  if (!container) return undefined;
  const labelNodes = [...container.querySelectorAll('h1,h2,h3,h4,h5,h6,label,strong,span,dt,th')]
    .map((node) => ({ node, kind: phoneContactKind(node.textContent) }))
    .filter((entry) => entry.kind !== 'unknown');
  const precedingLabelNodes = labelNodes.filter(({ node }) => Boolean(node.compareDocumentPosition(link) & 4));
  const previousTelLink = [...container.querySelectorAll('a[href^="tel:"]')]
    .filter((candidate) => candidate !== link && Boolean(candidate.compareDocumentPosition(link) & 4))
    .at(-1);
  const ownedLabelNodes = previousTelLink
    ? precedingLabelNodes.filter(({ node }) => {
      const relation = previousTelLink.compareDocumentPosition(node);
      return !previousTelLink.contains(node) && Boolean(relation & 4);
    })
    : precedingLabelNodes;
  if (ownedLabelNodes.length) return combinePhoneContactKinds(...ownedLabelNodes.map((entry) => entry.kind));
  // Do not let extractHtmlFacts' container-text fallback reuse a label that
  // belonged to an earlier tel link in this same item. Keep this separate from
  // conflicting label content: an explicit current-link label can still own it.
  if (previousTelLink) return LOCAL_PHONE_CONTACT_OWNERSHIP_RESET;
  if (labelNodes.length === 1) return labelNodes[0].kind;
  if (labelNodes.length > 1) return 'ambiguous';

  let previous = link.previousElementSibling;
  while (previous) {
    const kind = phoneContactKind(previous.textContent);
    if (kind !== 'unknown') return kind;
    previous = previous.previousElementSibling;
  }
  return phoneContactKind(container.textContent);
}

function definitionListPhoneContactKind(link) {
  const definition = link.closest('dd');
  const list = definition?.closest('dl');
  if (!definition || !list) return undefined;

  const items = [];
  const collectItems = (parent) => {
    for (const child of parent.children) {
      const tagName = child.tagName.toLowerCase();
      if (tagName === 'dl') continue;
      if ((tagName === 'dt' || tagName === 'dd') && child.closest('dl') === list) {
        items.push(child);
      } else {
        collectItems(child);
      }
    }
  };
  collectItems(list);
  const definitionIndex = items.indexOf(definition);
  if (definitionIndex < 0) return 'ambiguous';
  const lastTermIndex = items.slice(0, definitionIndex)
    .map((child, index) => (child.tagName.toLowerCase() === 'dt' ? index : -1))
    .filter((index) => index >= 0)
    .at(-1);
  if (lastTermIndex === undefined) return undefined;
  const previousDefinitionIndex = items.slice(0, lastTermIndex)
    .map((child, index) => (child.tagName.toLowerCase() === 'dd' ? index : -1))
    .filter((index) => index >= 0)
    .at(-1) ?? -1;
  const termKinds = items.slice(previousDefinitionIndex + 1, definitionIndex)
    .filter((child) => child.tagName.toLowerCase() === 'dt')
    .map((term) => phoneContactKind(term.textContent));
  return combinePhoneContactKinds(...termKinds);
}

function ariaLabelledByPhoneContactKind(link) {
  if (!link.hasAttribute('aria-labelledby')) return undefined;
  const ids = String(link.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean);
  if (!ids.length) return 'ambiguous';

  const elementsById = new Map();
  for (const element of link.ownerDocument.querySelectorAll('[id]')) {
    const id = element.getAttribute('id');
    const matches = elementsById.get(id) || [];
    matches.push(element);
    elementsById.set(id, matches);
  }
  const kinds = [];
  for (const id of ids) {
    const matches = elementsById.get(id);
    // ARIA IDREF ownership is usable only when the reference resolves to one
    // concrete element in this document; broken or duplicate ids fail closed.
    if (matches?.length !== 1) return 'ambiguous';
    kinds.push(phoneContactKind(matches[0].textContent));
  }
  return combinePhoneContactKinds(...kinds);
}

function phoneContactKindForLink(link) {
  const accessibleLabel = phoneContactKind(link.getAttribute('aria-label'));
  const accessibleLabelledBy = ariaLabelledByPhoneContactKind(link);
  const localEvidence = localPhoneContactKind(link);
  const ownershipReset = localEvidence === LOCAL_PHONE_CONTACT_OWNERSHIP_RESET;
  const localKind = ownershipReset ? 'unknown' : localEvidence;
  const definitionKind = definitionListPhoneContactKind(link);
  const labelKind = combinePhoneContactKinds(accessibleLabel, accessibleLabelledBy, localKind, definitionKind);

  // Keep row ownership in agreement with a specific label inside its cell;
  // local Mobile can refine a generic Telefono column, but contradictory row
  // labels or a non-generic column marker fail closed.
  const tableKind = tablePhoneContactKind(link, labelKind);
  const resolvedKind = tableKind === undefined ? labelKind : tableKind;
  return ownershipReset && resolvedKind === 'unknown' ? 'ambiguous' : resolvedKind;
}

function selectPublicPhone(telLinks, currentPhone) {
  const primary = telLinks.filter((entry) => entry.contactKind === 'primary');
  const onlyExplicitlyClassified = telLinks.every((entry) => (
    entry.contactKind === 'primary' || entry.contactKind === 'secondary'
  ));
  const existingMatch = currentPhone
    ? primary.filter((entry) => digits(entry.value) === currentPhone)
    : [];
  if (onlyExplicitlyClassified && existingMatch.length === 1) return existingMatch[0];
  if (onlyExplicitlyClassified && primary.length === 1) return primary[0];
  if (telLinks.length === 1 && telLinks[0].contactKind === 'unknown') return telLinks[0];
  return undefined;
}

// A first-party contact paragraph can use plain text and <br> as row
// boundaries. Only recover a labelled phone followed by a separate WhatsApp row.
function hasSeparatePharmacyPhoneLine(link) {
  const paragraph = link.parentElement;
  if (paragraph?.tagName !== 'P' || link.hasAttribute('aria-label') || link.hasAttribute('aria-labelledby')
    || link.closest('li,dd,td,th')
    || [...paragraph.children].some((child) => !['A', 'BR'].includes(child.tagName))) return false;

  const phoneLabel = link.previousSibling;
  const separator = link.nextSibling;
  const whatsappLabel = separator?.nextSibling;
  const whatsappLink = whatsappLabel?.nextSibling;
  return phoneLabel?.nodeType === 3
    && /^(?:tel\.?|telefono)\s*:?$/i.test(text(phoneLabel.textContent))
    && (!phoneLabel.previousSibling || phoneLabel.previousSibling.nodeName === 'BR')
    && separator?.nodeName === 'BR'
    && whatsappLabel?.nodeType === 3 && /^whatsapp\s*:?$/i.test(text(whatsappLabel.textContent))
    && whatsappLink?.nodeName === 'A'
    && /^https:\/\/wa\.me\/\d+\/?$/i.test(whatsappLink.getAttribute('href') || '')
    && (!whatsappLink.nextSibling || (whatsappLink.nextSibling.nodeType === 3
      && !text(whatsappLink.nextSibling.textContent) && !whatsappLink.nextSibling.nextSibling));
}

function extractHtmlFacts(html, pharmacy, source) {
  const dom = new JSDOM(String(html || ''));
  const document = dom.window.document;
  const bodyText = text(document.body?.textContent);
  if (!identityMatches(pharmacy, bodyText)) return { facts: {}, sourceUpdatedAt: parseSourceModifiedAt(document), matched: false };

  const wanted = new Set(source.fields || []);
  const facts = {};
  const phoneLinks = [...document.querySelectorAll('a[href^="tel:"]')];
  const telLinks = phoneLinks
    .map((link) => {
      const label = text(link.textContent);
      const contactText = text((link.closest('li') || link.parentElement)?.textContent)
        .replace(label, ' ');
      const contactKind = phoneContactKindForLink(link);
      const separatePhoneLine = source.sourceType === 'pharmacy' && wanted.has('phone')
        && phoneLinks.length === 1 && contactKind === 'ambiguous' && hasSeparatePharmacyPhoneLine(link);
      return {
        value: link.getAttribute('href')?.replace(/^tel:/i, '').trim(),
        label,
        contactKind: separatePhoneLine ? 'primary' : contactKind === 'unknown' ? phoneContactKind(contactText) : contactKind,
      };
    })
    .filter((entry) => digits(entry.value).length >= 8);
  const currentPhone = digits(pharmacy.phone);
  const phone = selectPublicPhone(telLinks, currentPhone);
  if (wanted.has('phone') && phone) {
    const label = phone.label && digits(phone.label) === digits(phone.value)
      && /^[+()\d\s./-]+$/.test(phone.label)
      ? phone.label
      : '';
    const value = label || (digits(phone.value) === currentPhone && pharmacy.phone ? pharmacy.phone : text(phone.value));
    if (value) facts.phone = value;
  }

  const email = [...document.querySelectorAll('a[href^="mailto:"]')]
    .map((link) => link.getAttribute('href')?.replace(/^mailto:/i, '').split('?')[0].trim())
    .find((value) => value && !/pec|privacy|noreply/i.test(value));
  if (wanted.has('contactEmail') && email) facts.contactEmail = email;

  let legalEntityName;
  if (wanted.has('vatNumber')) {
    // Altri titoli della pagina (un invito a iscriversi) non identificano la società.
    const headings = [...document.querySelectorAll('h1')]
      .filter((heading) => sameLegalEntity(heading.textContent, pharmacy.name));
    if (headings.length === 1) {
      // La partita IVA del gestore del sito può comparire nel piè di pagina.
      const content = (headings[0].closest('main,article') || document.body).cloneNode(true);
      content.querySelectorAll('footer,nav,aside,script,style,template').forEach((node) => node.remove());
      const values = vatNumbersOfHeading(content, headings[0].textContent);
      if (values.size === 1) {
        legalEntityName = text(headings[0].textContent);
        [facts.vatNumber] = values;
      }
    }
  }

  if (wanted.has('openingHours')) {
    const heading = [...document.querySelectorAll('h1,h2,h3,h4,strong')]
      .find((node) => /orari|orario|opening hours|hours/i.test(text(node.textContent)));
    const container = heading?.closest('section,article') || heading?.parentElement;
    const scheduleText = text(container?.textContent || bodyText);
    facts.openingHours = parseItalianHours(scheduleText);
    if (!facts.openingHours.length && scheduleText !== bodyText) facts.openingHours = parseItalianHours(bodyText);
  }

  if (wanted.has('services')) {
    const serviceText = normalize(bodyText);
    const services = [];
    if (/consegna\s+(?:a\s+domicilio|domiciliare)/i.test(serviceText)) services.push('Consegna a domicilio');
    if (/accessibile\s+in\s+sedia\s+a\s+rotelle|ingresso\s+accessibile/i.test(serviceText)) services.push('Accesso senza barriere');
    if (services.length) facts.services = services;
  }

  return { facts, sourceUpdatedAt: parseSourceModifiedAt(document), matched: true, legalEntityName };
}

function scoreGooglePlace(pharmacy, place) {
  const haystack = normalize(`${place?.displayName?.text || ''} ${place?.formattedAddress || ''}`);
  const nameOverlap = [...normalizedTokens(pharmacy.name)].filter((token) => haystack.includes(token)).length;
  const cityMatch = haystack.includes(normalize(pharmacy.city));
  const street = normalize(pharmacy.address).replace(/\b\d+[a-z]?\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const number = (pharmacy.address.match(/\b\d+[a-z]?\b/i) || [])[0];
  const streetMatch = street && haystack.includes(street);
  const numberMatch = number && haystack.includes(number);
  // City + street is not enough to identify a branch: require both a
  // meaningful name token and the catalogue's civic number before retaining
  // Google's stable place ID. This fails closed for same-street candidates.
  if (nameOverlap === 0 || !numberMatch) return 0;
  return nameOverlap * 3 + (cityMatch ? 4 : 0) + (streetMatch ? 4 : 0) + 3;
}

function facebookHours(hours) {
  if (!hours || typeof hours !== 'object') return [];
  const result = [];
  const keys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  keys.forEach((key, index) => {
    const opens = parseTime(hours[`${key}_1_open`]);
    const closes = parseTime(hours[`${key}_1_close`]);
    if (opens && closes) result.push({ dayOfWeek: DAYS[index], opens, closes });
  });
  return result;
}

function parseFacebookPage(pharmacy, page) {
  const body = normalize(`${page?.name || ''} ${page?.location?.city || ''} ${page?.location?.street || ''}`);
  const nameOverlap = [...normalizedTokens(pharmacy.name)].filter((token) => body.includes(token)).length;
  if (!body.includes(normalize(pharmacy.city)) || nameOverlap === 0) return {};
  const facts = {};
  if (page.phone) facts.phone = page.phone;
  const website = safeHttpsUrl(page.website);
  if (website) facts.website = website;
  const email = Array.isArray(page.emails) ? page.emails.find((value) => /@/.test(value)) : undefined;
  if (email) facts.contactEmail = email;
  const openingHours = facebookHours(page.hours);
  if (openingHours.length) facts.openingHours = openingHours;
  return facts;
}

function cloneRecord(record) {
  if (!record || typeof record !== 'object') return { checkedAt: '' };
  return JSON.parse(JSON.stringify(record));
}

function idsForProvider(provider, allIds) {
  const configured = Array.isArray(provider?.pharmacyIds) ? provider.pharmacyIds : [];
  return configured.length ? configured.filter((id) => allIds.has(id)) : [];
}

function providerSourceIsFresh(record, sourceType, checkedAt, maxAgeDays) {
  if (!Number.isFinite(Number(maxAgeDays)) || Number(maxAgeDays) <= 0) return false;
  const source = (record?.externalSources || []).find((candidate) => candidate.sourceType === sourceType);
  const sourceCheckedAt = Date.parse(source?.checkedAt || '');
  const current = Date.parse(checkedAt);
  return Number.isFinite(sourceCheckedAt)
    && Number.isFinite(current)
    && current >= sourceCheckedAt
    && current - sourceCheckedAt < Number(maxAgeDays) * 86_400_000;
}

function withdrawVat(record, pharmacy, warnings, reason, source) {
  if (!record) return;
  const selected = record.fieldSources?.vatNumber;
  const isSource = (candidate) => !source
    || (candidate?.url === source.url && candidate?.sourceType === source.sourceType);
  const hadFact = record.vatNumber && isSource(selected);
  if (hadFact) {
    delete record.vatNumber;
    delete record.fieldSources?.vatNumber;
    warnings.push(`${pharmacy.id}: partita IVA ritirata (${reason})`);
  }
  if (record.externalSources) {
    record.externalSources = record.externalSources.flatMap((candidate) => {
      if (!isSource(candidate) || !candidate.fields.includes('vatNumber')) return [candidate];
      const fields = candidate.fields.filter((field) => field !== 'vatNumber');
      return fields.length || candidate.placeId ? [{ ...candidate, fields }] : [];
    });
  }
}

function applyParsedSource(record, pharmacy, source, parsed, checkedAt, warnings) {
  if (!parsed.facts.vatNumber) {
    withdrawVat(record, pharmacy, warnings, `soggetto giuridico non confermato da ${source.id}`, source);
  }
  if (!parsed.matched) return;
  const fields = (source.fields || []).filter((field) => hasFieldValue(parsed.facts[field]));
  for (const field of fields) {
    if (setFact(record, field, parsed.facts[field], source, checkedAt) && field === 'vatNumber') {
      record.fieldSources.vatNumber.legalEntityName = parsed.legalEntityName;
    }
  }
  addExternalSource(record, source, checkedAt, fields, parsed.sourceUpdatedAt);
}

async function enrichHtmlSource(record, pharmacy, source, checkedAt, fetchDocument, warnings) {
  try {
    const html = await fetchDocument(source.url);
    const parsed = extractHtmlFacts(html, pharmacy, source);
    applyParsedSource(record, pharmacy, source, parsed, checkedAt, warnings);
    if (!parsed.matched) warnings.push(`${source.id}: page did not match ${pharmacy.id}; no facts published`);
  } catch (error) {
    warnings.push(`${source.id}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function enrichPdfSource(record, pharmacy, source, checkedAt, fetchPdfText, warnings) {
  try {
    const pdfText = await fetchPdfText(source.url);
    const parsed = extractPdfFacts(pdfText, pharmacy, source);
    applyParsedSource(record, pharmacy, source, parsed, checkedAt, warnings);
    if (!parsed.matched) warnings.push(`${source.id}: PDF did not match ${pharmacy.id}; no facts published`);
  } catch (error) {
    warnings.push(`${source.id}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function enrichGoogleProvider(records, pharmacies, provider, {
  checkedAt, fetchJson, apiKey, warnings, providerUsage, googleReservationMonth, now,
}) {
  const ids = idsForProvider(provider, new Set(pharmacies.map((pharmacy) => pharmacy.id)));
  if (!ids.length) return;
  if (!apiKey) {
    warnings.push('googlePlaces: skipped because GOOGLE_MAPS_API_KEY is not configured');
    return;
  }
  // Google Maps Platform permits retaining the stable place ID, but not
  // pre-fetching/caching the returned place content. Display name and address
  // are requested transiently only to prove the match before storing the ID.
  const fieldMask = 'places.id,places.displayName,places.formattedAddress';
  const monthlyLimit = googleMonthlyLimit(provider);
  const month = googlePlacesMonthKey(checkedAt);
  for (const pharmacy of pharmacies.filter((candidate) => ids.includes(candidate.id))) {
    if (providerSourceIsFresh(records[pharmacy.id], 'google_business_profile', checkedAt, provider.maxAgeDays)) continue;
    if (providerUsage.month !== month || googleReservationMonth !== month || googlePlacesMonthKey(now()) !== month) {
      warnings.push('googlePlaces: reservation does not match the current Pacific billing month; remaining pharmacies were skipped');
      return;
    }
    if (!reserveGooglePlacesRequest(providerUsage, monthlyLimit)) {
      warnings.push(`googlePlaces: monthly request limit reached (${monthlyLimit}); remaining pharmacies were skipped`);
      return;
    }
    try {
      const payload = await fetchJson('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask': fieldMask,
        },
        body: JSON.stringify({
          textQuery: `${pharmacy.name}, ${pharmacy.address}, ${pharmacy.city}, Italy`,
          languageCode: 'it',
          regionCode: 'IT',
          includedType: 'pharmacy',
          strictTypeFiltering: true,
        }),
      });
      const places = Array.isArray(payload?.places) ? payload.places : [];
      const best = places
        .map((place) => ({ place, score: scoreGooglePlace(pharmacy, place) }))
        .sort((left, right) => right.score - left.score)[0];
      if (!best || best.score < 7) {
        warnings.push(`googlePlaces:${pharmacy.id}: no sufficiently certain place match`);
        continue;
      }
      const placeId = text(best.place.id);
      if (!placeId) {
        warnings.push(`googlePlaces:${pharmacy.id}: matched place has no stable place ID`);
        continue;
      }
      const source = {
        id: `google-places:${pharmacy.id}`,
        url: 'https://www.google.com/maps',
        label: 'Google Maps',
        sourceType: 'google_business_profile',
        fields: [],
        placeId,
      };
      records[pharmacy.id].googlePlaceId = placeId;
      addExternalSource(records[pharmacy.id], source, checkedAt, []);
    } catch (error) {
      const status = Number(error?.status ?? error?.response?.status);
      if (isGooglePlacesStopStatus(status)) {
        // A credential/project restriction is deterministic for the whole
        // run. Stop before burning the remaining free-tier budget against the
        // same invalid key, quota response, or rate limit; the owner can
        // repair the restriction without a code-side rotation. There is no
        // retry path for any of these statuses.
        warnings.push(status === 429
          ? 'googlePlaces: disabled for this run after HTTP 429; rate limit/quota response is not retried'
          : `googlePlaces: disabled for this run after HTTP ${status}; API key/project restriction requires owner action`);
        return;
      }
      warnings.push(`googlePlaces:${pharmacy.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function enrichFacebookProvider(records, pharmacies, provider, checkedAt, fetchJson, pageId, accessToken, warnings) {
  const ids = idsForProvider(provider, new Set(pharmacies.map((pharmacy) => pharmacy.id)));
  if (!ids.length) return;
  if (!pageId || !accessToken) {
    warnings.push('facebook: skipped because PHARMACY_FACEBOOK_PAGE_ID or PHARMACY_FACEBOOK_PAGE_ACCESS_TOKEN is not configured');
    return;
  }
  for (const pharmacy of pharmacies.filter((candidate) => ids.includes(candidate.id))) {
    if (providerSourceIsFresh(records[pharmacy.id], 'facebook', checkedAt, provider.maxAgeDays)) continue;
    try {
      const page = await fetchJson(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}?fields=name,link,phone,website,emails,hours,location`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const facts = parseFacebookPage(pharmacy, page);
      const url = safeHttpsUrl(page?.link);
      if (!url || !Object.keys(facts).length) {
        warnings.push(`facebook:${pharmacy.id}: page did not match or exposed no reusable facts`);
        continue;
      }
      const source = {
        id: `facebook:${pharmacy.id}`,
        url,
        label: 'Facebook',
        sourceType: 'facebook',
        fields: ['phone', 'website', 'openingHours', 'contactEmail'],
      };
      const observedFields = source.fields.filter((field) => hasFieldValue(facts[field]));
      for (const field of observedFields) setFact(records[pharmacy.id], field, facts[field], source, checkedAt);
      // Preserve the matched Page as corroborating provenance even when the
      // official catalogue/municipal source remains the selected fact source.
      addExternalSource(records[pharmacy.id], source, checkedAt, observedFields);
    } catch (error) {
      warnings.push(`facebook:${pharmacy.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/**
 * Apply facts collected by the unauthenticated public-page discovery job.
 * The discovery report is deliberately a separate input so that a search
 * result can never become a site fact by itself: only a candidate with a
 * strict identity match and an HTTPS Facebook page URL is accepted here.
 */
export function applyPublicFacebookDiscovery(records, pharmacies, discovery, checkedAt, warnings = []) {
  const byId = new Map((pharmacies || []).map((pharmacy) => [pharmacy.id, pharmacy]));
  const allowedFields = ['phone', 'website', 'openingHours', 'contactEmail'];
  for (const candidate of discovery?.candidates || []) {
    if (candidate?.status !== 'candidate_publicly_verified') continue;
    const pharmacy = byId.get(candidate.pharmacyId);
    const verified = candidate.verified;
    const url = safeHttpsUrl(verified?.pageUrl);
    let host = '';
    try { host = url ? new URL(url).hostname.toLowerCase() : ''; } catch { /* validated below */ }
    if (!pharmacy || !verified?.matched || !url || !/(^|\.)facebook\.com$/.test(host)) {
      warnings.push(`facebook-public:${candidate?.pharmacyId || '<unknown>'}: invalid verified candidate; no facts published`);
      continue;
    }
    const facts = sanitizePublicFacebookFacts(verified.facts);
    const fields = allowedFields.filter((field) => hasFieldValue(facts[field]));
    if (!fields.length) continue;
    records[pharmacy.id] ||= { checkedAt };
    const source = {
      id: `facebook-public:${pharmacy.id}`,
      url,
      label: 'Facebook — pagina pubblica',
      sourceType: 'facebook',
      fields,
    };
    for (const field of fields) setFact(records[pharmacy.id], field, facts[field], source, checkedAt);
    addExternalSource(records[pharmacy.id], source, checkedAt, fields);
  }
}

export async function enrichPharmacyRecords(
  pharmacies,
  config,
  {
    previous = { records: {} },
    checkedAt = new Date().toISOString(),
    fetchDocument,
    fetchPdfText,
    fetchJson,
    googleApiKey,
    googleReservationMonth = googlePlacesMonthKey(checkedAt),
    now = Date.now,
    facebookPageId,
    facebookAccessToken,
    facebookPublicDiscovery,
  } = {},
) {
  const catalogueIds = new Set((pharmacies || []).map((pharmacy) => pharmacy.id));
  const records = Object.fromEntries(
    Object.entries(previous?.records || {})
      .filter(([id]) => catalogueIds.has(id))
      .map(([id, record]) => [id, cloneRecord(record)]),
  );
  const warnings = [];
  const providerUsage = providerUsageFor(previous, checkedAt);
  const configuredIds = new Set([
    ...(config?.sources || []).map((source) => source.pharmacyId),
    ...(config?.providers?.googlePlaces?.pharmacyIds || []),
    ...(config?.providers?.facebook?.pharmacyIds || []),
  ]);
  for (const pharmacy of pharmacies || []) {
    const record = records[pharmacy.id];
    if (!sameLegalEntity(record?.fieldSources?.vatNumber?.legalEntityName, pharmacy.name)) {
      withdrawVat(record, pharmacy, warnings, 'soggetto giuridico diverso o privo di riscontro nello snapshot');
    }
    if (!configuredIds.has(pharmacy.id)) continue;
    if (!records[pharmacy.id]) records[pharmacy.id] = { checkedAt };
    records[pharmacy.id].checkedAt = checkedAt;
  }
  for (const source of config?.sources || []) {
    if (source.status !== 'active') continue;
    const pharmacy = pharmacies.find((candidate) => candidate.id === source.pharmacyId);
    if (!pharmacy) {
      warnings.push(`${source.id}: pharmacyId ${source.pharmacyId} is not in the catalogue`);
      continue;
    }
    if ((source.kind || 'html') === 'pdf') {
      if (typeof fetchPdfText !== 'function') {
        warnings.push(`${source.id}: PDF source skipped because fetchPdfText is not configured`);
        continue;
      }
      await enrichPdfSource(records[pharmacy.id], pharmacy, source, checkedAt, fetchPdfText, warnings);
    } else if (typeof fetchDocument === 'function') {
      await enrichHtmlSource(records[pharmacy.id], pharmacy, source, checkedAt, fetchDocument, warnings);
    }
  }
  if (config?.providers?.googlePlaces?.enabled && typeof fetchJson === 'function') {
    await enrichGoogleProvider(records, pharmacies, config.providers.googlePlaces, {
      checkedAt, fetchJson, apiKey: googleApiKey, warnings, providerUsage, googleReservationMonth, now,
    });
  }
  if (config?.providers?.facebook?.enabled && typeof fetchJson === 'function') {
    await enrichFacebookProvider(records, pharmacies, config.providers.facebook, checkedAt, fetchJson, facebookPageId, facebookAccessToken, warnings);
  }
  applyPublicFacebookDiscovery(records, pharmacies, facebookPublicDiscovery, checkedAt, warnings);
  return { records, warnings, providerUsage };
}

export function buildPharmacyEnrichmentSnapshot(previous, result, generatedAt = new Date().toISOString()) {
  return {
    schemaVersion: 1,
    generatedAt,
    records: result?.records || previous?.records || {},
    warnings: result?.warnings || [],
    ...(result?.providerUsage || previous?.providerUsage
      ? { providerUsage: result?.providerUsage || previous?.providerUsage }
      : {}),
  };
}
