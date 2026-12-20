import fs from 'node:fs';
import np from 'node:path';
import { stripLeadingSectionLabel } from './jobDescription/parser';
import { countHtmlBodyWords } from '../constants';
import {
  isActiveJobLocaleSitemapEligible,
  type ActiveJobSitemapLocale,
} from './activeJobSitemapEligibility';

export type ActiveJobLocaleIndexabilitySignals = {
  hasIndexableRenderedBody: boolean;
  sourceDetailWordCount: number;
};

type JobRecord = Record<string, unknown>;
type CanonicalSection = { id: string; heading: string; paragraphs: string[]; bullets: string[] };

function record(value: unknown): JobRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as JobRecord
    : null;
}

export function normalizeText(value: string): string {
  return String(value || '')
    .replace(/\r/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function splitIntoParagraphs(value: string): string[] {
  const normalized = String(value || '').replace(/[_=~]{3,}/g, '\n\n');
  const viaBreaks = normalized
    .replace(/\r/g, '\n')
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 40);
  if (viaBreaks.length >= 2) return viaBreaks;
  return normalizeText(normalized)
    .split(/(?<=[.!?])\s+/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 40);
}

export function firstItems(value: unknown, max = 8): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => normalizeText(String(item || '')))
    .filter((item) => item.length > 2)
    .slice(0, max);
}

export function cleanItems(value: unknown, max = 10): string[] {
  if (!Array.isArray(value)) return [];
  const expanded: string[] = [];
  for (const entry of value) {
    const clean = normalizeText(String(entry || ''));
    if (!clean || clean.length < 3) continue;
    if (/\.{2,}\s*$/.test(clean)) continue;
    const parts = clean.split(/;\s*[-•]\s+/)
      .map((part) => part.replace(/^[-•]\s*/, '').trim())
      .filter((part) => part.length >= 3);
    expanded.push(...(parts.length > 1 ? parts : [clean]));
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of expanded) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

export function parseCanonicalSections(value: unknown, max = 8): CanonicalSection[] {
  if (!Array.isArray(value)) return [];
  const out: CanonicalSection[] = [];
  for (const entry of value) {
    const item = record(entry);
    if (!item) continue;
    const heading = normalizeText(String(item.heading || ''));
    const paragraphs = cleanItems(item.paragraphs, 8);
    const bullets = cleanItems(item.bullets, 10);
    if (!heading && paragraphs.length === 0 && bullets.length === 0) continue;
    out.push({
      id: normalizeText(String(item.id || 'details')).toLowerCase() || 'details',
      heading: heading || 'Details',
      paragraphs,
      bullets,
    });
    if (out.length >= max) break;
  }
  return out;
}

export function readCanonicalByLocale(
  job: unknown,
  locale: ActiveJobSitemapLocale,
): JobRecord | null {
  const canonicalContent = record(record(job)?.canonicalContent);
  const byLocale = record(canonicalContent?.byLocale);
  return record(byLocale?.[locale]);
}

export function canonicalLocaleHasSignal(canonicalLocale: unknown): boolean {
  const value = record(canonicalLocale);
  if (!value) return false;
  return cleanItems(value.summary, 4).length > 0
    || cleanItems(value.responsibilities, 10).length > 0
    || cleanItems(value.requirements, 12).length > 0
    || cleanItems(value.benefits, 10).length > 0
    || cleanItems(value.process, 8).length > 0
    || parseCanonicalSections(value.sections, 8).length > 0;
}

export function resolveSourceBackedLocaleIndexabilitySignals(
  job: unknown,
  locale: ActiveJobSitemapLocale,
): ActiveJobLocaleIndexabilitySignals {
  const sourceJob = record(job) ?? {};
  const descriptionByLocale = record(sourceJob.descriptionByLocale);
  const localizedDescriptionRaw = stripLeadingSectionLabel(String(
    descriptionByLocale?.[locale] || sourceJob.description || '',
  ));
  if (normalizeText(localizedDescriptionRaw).length > 0) {
    return { hasIndexableRenderedBody: true, sourceDetailWordCount: 0 };
  }

  const requirementsByLocale = record(sourceJob.requirementsByLocale);
  const requirements = firstItems(requirementsByLocale?.[locale] || sourceJob.requirements, 8);
  const canonicalLocaleRaw = readCanonicalByLocale(sourceJob, locale);
  const canonicalLocale = canonicalLocaleHasSignal(canonicalLocaleRaw) ? canonicalLocaleRaw : null;
  const canonicalSections = parseCanonicalSections(canonicalLocale?.sections, 8)
    .filter((section) => !['requirements', 'benefits', 'process'].includes(section.id));
  const sourceDetailText = [
    localizedDescriptionRaw,
    ...splitIntoParagraphs(localizedDescriptionRaw).slice(0, 10),
    ...requirements,
    ...cleanItems(canonicalLocale?.summary, 4),
    ...cleanItems(canonicalLocale?.responsibilities, 10),
    ...cleanItems(canonicalLocale?.requirements, 12),
    ...cleanItems(canonicalLocale?.benefits, 10),
    ...cleanItems(canonicalLocale?.process, 8),
    ...cleanItems(canonicalLocale?.keywords, 8),
    ...canonicalSections.flatMap((section) => [...section.paragraphs, ...section.bullets]),
  ].join(' ');
  return {
    hasIndexableRenderedBody: false,
    sourceDetailWordCount: countHtmlBodyWords(sourceDetailText),
  };
}

export function isActiveJobLocaleAdmitted(
  job: unknown,
  locale: ActiveJobSitemapLocale,
  canonicalUrl: string,
  effectiveCanonicalUrl: string,
): boolean {
  const sourceJob = record(job);
  if (!sourceJob) return false;
  return isActiveJobLocaleSitemapEligible(
    sourceJob,
    locale,
    {
      canonicalUrl,
      effectiveCanonicalUrl,
      ...resolveSourceBackedLocaleIndexabilitySignals(job, locale),
    },
  );
}

/** Read the canonical override map with the same URL validation as jobs SEO. */
export function loadActiveJobCanonicalOverrides(rootDir: string): Record<string, string> {
  try {
    const overridePath = np.resolve(rootDir, 'data/job-canonical-overrides.json');
    const parsed: unknown = JSON.parse(fs.readFileSync(overridePath, 'utf-8'));
    const overrides = record(record(parsed)?.overrides) ?? {};
    const cleaned: Record<string, string> = {};
    for (const [key, value] of Object.entries(overrides)) {
      if (typeof value === 'string' && value.startsWith('http')) cleaned[key] = value;
    }
    return cleaned;
  } catch {
    return {};
  }
}
