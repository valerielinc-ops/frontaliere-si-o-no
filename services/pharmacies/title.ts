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
    let ownerDelimiterMatch: RegExpExecArray | null = null;
    let nextOwnerDelimiter = ownerDelimiterPattern.exec(shortened);
    while (nextOwnerDelimiter && nextOwnerDelimiter.index < terminalForm.index) {
      ownerDelimiterMatch = nextOwnerDelimiter;
      nextOwnerDelimiter = ownerDelimiterPattern.exec(shortened);
    }
    if (ownerDelimiterMatch) {
      const beforeOwnerName = shortened.slice(0, ownerDelimiterMatch.index);
      const ownerForm = TERMINAL_COMPANY_FORM_RE.exec(beforeOwnerName);
      const ownerName = shortened.slice(ownerDelimiterMatch.index + ownerDelimiterMatch[0].length, terminalForm.index).trim();
      if (ownerForm && ownerName) {
        shortened = beforeOwnerName.slice(0, ownerForm.index).trimEnd();
      } else {
        shortened = shortened.slice(0, terminalForm.index).trimEnd();
      }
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

function pharmacyTitleBase(pharmacy: Pharmacy, discriminator: string): string {
  const citySuffix = ` — ${pharmacy.city}`;
  const nameBudget = Math.max(1, 52 - citySuffix.length - discriminator.length);
  const name = fitNameWithoutEllipsis(pharmacyNameForSeo(pharmacy.name), nameBudget);
  return `${name}${citySuffix}${discriminator}`;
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

const pharmacyTitleCache = new WeakMap<object, Map<string, string>>();

function buildPharmacyTitleMap(pharmacies: readonly Pharmacy[]): Map<string, string> {
  const cached = pharmacyTitleCache.get(pharmacies);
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
    titles.set(pharmacy.id, pharmacyTitleBase(pharmacy, discriminator));
  }
  pharmacyTitleCache.set(pharmacies, titles);
  return titles;
}

/** Build the unique pharmacy title used by both static pages and SPA SEO. */
export function buildPharmacyTitle(pharmacy: Pharmacy, pharmacies: readonly Pharmacy[]): string {
  return buildPharmacyTitleMap(pharmacies).get(pharmacy.id) || pharmacy.name;
}
