import type { Locale } from '../i18n';
import type { Pharmacy } from './types';

const ITALIAN_COMPANY_FORM = String.raw`(?:S\.?\s*A\.?\s*S\.?|S\.?\s*R\.?\s*L\.?|S\.?\s*N\.?\s*C\.?)`;
const TERMINAL_COMPANY_FORM_RE = new RegExp(String.raw`\s+${ITALIAN_COMPANY_FORM}\s*$`, 'i');
const TERMINAL_COMPANY_PARTNERSHIP_RE = new RegExp(String.raw`\s+&\s*C\.?\s*${ITALIAN_COMPANY_FORM}\s*$`, 'i');

function trimDanglingTitleSeparator(value: string): string {
  return value.replace(/[\s,&;:–—-]+$/u, '').trimEnd();
}

/**
 * Keep the public/legal name in the body and schema, but remove only a legal
 * suffix from the SERP title. An ellipsis in the middle of a pharmacy name
 * makes the entity harder to identify in search and in AI answer extraction.
 */
export function pharmacyNameForSeo(name: string): string {
  const clean = String(name || '').replace(/\s+/g, ' ').trim();
  let shortened = clean
    .replace(/\s+DEL\s+DOTT\.?\s+.*$/i, '')
    .replace(/\s+DOTT\.?\s+.*$/i, '');

  // Use only exact terminal legal-form matches; ordinary near-matches remain
  // intact and the common no-suffix path avoids ownership-clause processing.
  let removedCompanySuffix = false;
  const partnership = TERMINAL_COMPANY_PARTNERSHIP_RE.exec(shortened);
  if (partnership) {
    shortened = shortened.slice(0, partnership.index).trimEnd();
    removedCompanySuffix = true;
  }

  const terminalForm = TERMINAL_COMPANY_FORM_RE.exec(shortened);
  if (terminalForm) {
    removedCompanySuffix = true;
    const ownerDelimiterPattern = /\s+della\s+/gi;
    let ownerCompanyForm: RegExpExecArray | null = null;
    let nextOwnerDelimiter = ownerDelimiterPattern.exec(shortened);
    while (nextOwnerDelimiter && nextOwnerDelimiter.index < terminalForm.index) {
      const beforeOwnerName = shortened.slice(0, nextOwnerDelimiter.index);
      const ownerForm = TERMINAL_COMPANY_FORM_RE.exec(beforeOwnerName);
      const ownerName = shortened.slice(nextOwnerDelimiter.index + nextOwnerDelimiter[0].length, terminalForm.index).trim();
      if (ownerForm && ownerName) {
        ownerCompanyForm = ownerForm;
        break;
      }
      nextOwnerDelimiter = ownerDelimiterPattern.exec(shortened);
    }
    if (ownerCompanyForm) {
      shortened = shortened.slice(0, ownerCompanyForm.index).trimEnd();
    } else {
      shortened = shortened.slice(0, terminalForm.index).trimEnd();
    }
  }

  if (removedCompanySuffix) shortened = trimDanglingTitleSeparator(shortened);
  shortened = shortened.trim();
  return shortened || clean;
}

function fitNameWithoutEllipsis(value: string, budget: number): string {
  if (value.length <= budget) return value;
  const words = value.split(/\s+/);
  let candidate = '';
  for (const word of words) {
    const next = candidate ? `${candidate} ${word}` : word;
    if (next.length > budget) break;
    candidate = next;
  }
  // Never split a semantic token to hit the character budget. If no whole
  // token fits, keep the source name intact; otherwise peel a separator that
  // became the final token at the boundary (for example "Farmacia Alfa,").
  const fitted = candidate ? trimDanglingTitleSeparator(candidate) : value;
  return fitted || value;
}

const PHARMACY_TITLE_MAX = 52;
const HOURS_SUFFIX: Record<Locale, string> = {
  it: ': orari',
  en: ': opening hours',
  de: ': Öffnungszeiten',
  fr: ': horaires',
};
const LOWERCASE_NAME_WORDS = new Set(['di', 'del', 'della', 'dei', 'delle', 'al', 'alla', 'e', 'in']);

function pharmacyTitleName(name: string): string {
  const seoName = pharmacyNameForSeo(name);
  if (!seoName.includes(' ') || seoName !== seoName.toUpperCase()) return seoName;
  return seoName.split(' ').map((word, index) => {
    if (/^(?:\p{Lu}\.)+\p{Lu}?$/u.test(word)) return word;
    const lower = word.toLowerCase();
    if (index > 0 && LOWERCASE_NAME_WORDS.has(lower)) return lower;
    // "DR.FABIO" is two words, "DR.SSA" and "DOTT.RI" are one abbreviation.
    return lower.replace(/(^|[^\p{L}])(\p{L}+)/gu, (match, separator, part) =>
      separator === '.' && /^(?:ssa|sse|ri|i)$/.test(part) ? match : separator + part[0].toUpperCase() + part.slice(1));
  }).join(' ');
}

function pharmacyTitleBase(pharmacy: Pharmacy, discriminator: string, locale?: Locale): string {
  const citySuffix = ` — ${pharmacy.city}${discriminator}`;
  const name = pharmacyTitleName(pharmacy.name);
  const suffix = locale && pharmacy.openingHours?.length ? HOURS_SUFFIX[locale] : '';
  if (suffix && name.length + citySuffix.length + suffix.length <= PHARMACY_TITLE_MAX) {
    return `${name}${citySuffix}${suffix}`;
  }
  return `${fitNameWithoutEllipsis(name, Math.max(1, PHARMACY_TITLE_MAX - citySuffix.length))}${citySuffix}`;
}

function pharmacyDiscriminator(pharmacy: Pharmacy, duplicateKeys: ReadonlySet<string>): string {
  if (!duplicateKeys.has(`${pharmacy.name}\u0000${pharmacy.city}`)) return '';
  const compactAddress = pharmacy.address
    .replace(/^(via|viale|piazza|corso|largo|vicolo|strada)\s+/i, '')
    .replace(/[,.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return ` · ${pharmacy.ministryId ? `#${pharmacy.ministryId}` : `${pharmacy.postalCode} ${compactAddress}`}`;
}

const pharmacyTitleCache = new WeakMap<readonly Pharmacy[], Map<Locale | undefined, Map<string, string>>>();

function buildPharmacyTitleMap(pharmacies: readonly Pharmacy[], locale?: Locale): Map<string, string> {
  const catalogueTitles = pharmacyTitleCache.get(pharmacies) ?? new Map();
  const cached = catalogueTitles.get(locale);
  if (cached) return cached;

  const duplicateKeys = new Set(
    pharmacies
      .map((candidate) => `${candidate.name}\u0000${candidate.city}`)
      .filter((key, index, keys) => keys.indexOf(key) !== index),
  );
  const titleGroups = new Map<string, string[]>();
  for (const candidate of pharmacies) {
    const title = pharmacyTitleBase(candidate, pharmacyDiscriminator(candidate, duplicateKeys));
    titleGroups.set(title, [...(titleGroups.get(title) || []), candidate.id]);
  }
  const collisionRanks = new Map<string, number>();
  for (const ids of titleGroups.values()) {
    if (ids.length < 2) continue;
    ids.forEach((id, index) => collisionRanks.set(id, index + 1));
  }

  const titles = new Map<string, string>();
  for (const pharmacy of pharmacies) {
    const rank = collisionRanks.get(pharmacy.id);
    const discriminator = rank
      ? ` · #${rank}`
      : pharmacyDiscriminator(pharmacy, duplicateKeys);
    titles.set(pharmacy.id, pharmacyTitleBase(pharmacy, discriminator, locale));
  }
  catalogueTitles.set(locale, titles);
  pharmacyTitleCache.set(pharmacies, catalogueTitles);
  return titles;
}

export function buildPharmacyTitle(pharmacy: Pharmacy, pharmacies: readonly Pharmacy[], locale: Locale = 'it'): string {
  return buildPharmacyTitleMap(pharmacies, locale).get(pharmacy.id) || pharmacyTitleBase(pharmacy, '', locale);
}

export function buildPharmacyTitleWithoutHours(pharmacy: Pharmacy, pharmacies: readonly Pharmacy[]): string {
  return buildPharmacyTitleMap(pharmacies).get(pharmacy.id) || pharmacyTitleBase(pharmacy, '');
}
