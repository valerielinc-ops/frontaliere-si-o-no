import { COMPANY_HQ, SWISS_CANTONS } from './crawler-location-config.mjs';
import { escapeRegExpLiteral } from './escape-regexp.mjs';

/**
 * Standing "spontaneous application" entries that ATS feeds list next to real
 * vacancies (`Spontanbewerbung`, `Initiativbewerbung`, `Candidatura spontanea`,
 * `Candidature spontanée`, `Postulation spontanée`, `Spontaneous application`,
 * `Unsolicited application`).
 * They are an application container, not an opening: no role, no workload, no
 * contract, and usually a one-paragraph body. Publishing them creates a false
 * vacancy; treating their short body as a parser failure fails a crawler whose
 * source simply has no open position.
 *
 * Shared by the crawlers that drop these entries before building jobs
 * (jobpublish-ch-common, imad, faulhaber) and by the prospector's publishable
 * title choice (`production-title.mjs`), so the vocabulary is one list.
 */
export const SPONTANEOUS_APPLICATION_PHRASE_RE =
  /\b(?:spontan|initiativ|blind)\s*bewerbung|candidatur[ae]\s+spontan|postulation\s+spontan|(?:spontaneous|unsolicited)\s+application/i;

const TALENT_POOL = /(?:talent(?:\s+|[-–])?pool|talent\s+community|vivier\s+de\s+talents?|bacino\s+di\s+talenti)/;
const LOCATION_NAMES = [
  ...Object.values(SWISS_CANTONS).flatMap(({ names }) => names),
  ...Object.values(COMPANY_HQ).map(({ city }) => city),
];
const locations = [...new Set(LOCATION_NAMES.filter((name) => name && name.split(/\s+/).length <= 2)
  .map((name) => name.toLowerCase()))].map(escapeRegExpLiteral).join('|');

const YEAR = /(?:19|20)\d{2}/;
const GENERIC_APPLICATION = /(?:(?:spontan|initiativ|blind)\s*bewerbung|candidatura\s+spontanea|(?:candidature|postulation)\s+spontan[eé]e|(?:spontaneous|unsolicited|general|open)\s+application)/;
const GENERIC_LABEL = String.raw`(?:(?:for\s+)?future\s+opportunities|opportunit[eé]s\s+futures|${GENERIC_APPLICATION.source})`;
const GENDER_MARKER = /\([mfwdhx](?:\s*[/|*]\s*[mfwdhx]){1,3}\)/;
const TITLE_DELIMITER = /\s*[-–—:|/]\s*/;
const SEPARATOR = String.raw`(?:${TITLE_DELIMITER.source}|\s+)`;
const METADATA = String.raw`(?:${SEPARATOR}(?:${YEAR.source}|${GENERIC_LABEL})|\s*${GENDER_MARKER.source})*`;
const PREFIX = String.raw`(?:${GENERIC_APPLICATION.source}${TITLE_DELIMITER.source})?`;
const TALENT_POOL_TITLE = String.raw`^\s*${PREFIX}${TALENT_POOL.source}${METADATA}(?:${SEPARATOR}(?:${locations})${METADATA})?\s*$`;

// A named role in a pool title cannot be rescued by a trailing spontaneous label.
const STANDALONE_APPLICATION = String.raw`^(?![\s\S]*\b${TALENT_POOL.source}\b)([\s\S]*?)(?:${SPONTANEOUS_APPLICATION_PHRASE_RE.source})`;

export const SPONTANEOUS_APPLICATION_RE = new RegExp(
  `${TALENT_POOL_TITLE}|${STANDALONE_APPLICATION}`,
  'i',
);

const poolTitle = new RegExp(TALENT_POOL_TITLE, 'i');
const companyDelimiters = new RegExp(TITLE_DELIMITER.source, 'g');
const trailingYear = new RegExp(String.raw`\s+${YEAR.source}$`);

function companyWords(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** True when a posting title names a spontaneous-application container. */
export function isSpontaneousApplicationTitle(title = '', { company } = {}) {
  const value = String(title || '');
  if (SPONTANEOUS_APPLICATION_RE.test(value)) return true;
  const employerWords = companyWords(String(company || ''));
  const employer = employerWords.toLowerCase();
  if (!employer) return false;

  for (const separator of value.matchAll(companyDelimiters)) {
    const label = companyWords(value.slice(0, separator.index).trim().replace(trailingYear, ''));
    const prefix = label.toLowerCase();
    if (!prefix || (prefix !== employer && !employer.startsWith(prefix + ' '))) continue;
    const canonicalPrefix = employerWords.slice(0, label.length);
    if (!/(?:^| )\p{L}{3,}(?: |$)/u.test(label) && !/(?:^| )\p{Lu}{2,}(?: |$)/u.test(canonicalPrefix)) continue;
    if (poolTitle.test(value.slice(separator.index + separator[0].length))) return true;
  }
  return false;
}
