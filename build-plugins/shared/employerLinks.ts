/**
 * Shared employer-link helpers for weekly-employers and job-market-snapshot
 * build plugins.
 *
 * `slugifyEmployer` mirrors the `slugifyCompanyBuild` algorithm used in
 * jobsSeoPagesPlugin so the resulting slug matches the keys stored in
 * the canonical slug registry (which records `azienda-{slug}` entries
 * written at build time by jobsSeoPagesPlugin).
 *
 * `employerCanonicalHref` checks whether a slug is present in the supplied
 * knownSlugs registry (built from the registry above) and returns the
 * canonical company-hub URL when found.
 *
 * `loadKnownCompanySlugs` reads the canonical slug registry (sharded under
 * `data/all-known-job-slugs/`, #4248) via `readAllKnownJobSlugs` and extracts
 * the set of company slugs (keys prefixed with `azienda-`).
 */

import fs from 'node:fs';
import { buildEmployerProfilePath, canonicalCompanyProfileSlug } from './companyProfileSlug.mjs';
import np from 'node:path';
import { readAllKnownJobSlugs } from '../../scripts/lib/all-known-job-slugs-store.mjs';

/**
 * Convert an employer name to the slug used by jobsSeoPagesPlugin when it
 * generates `/cerca-lavoro-ticino/azienda-{slug}/` pages.
 *
 * Algorithm (identical to `slugifyCompanyBuild` in jobsSeoPagesPlugin.ts):
 *   1. Lowercase
 *   2. NFD-normalise and strip combining accents (U+0300–U+036F)
 *   3. Replace any run of non-alphanumeric characters with a single dash
 *   4. Strip leading/trailing dashes
 */
export function slugifyEmployer(name: string): string {
  return String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Return the canonical `/cerca-lavoro-ticino/azienda-{slug}/` href when the
 * slug derived from `name` is present in `knownSlugs`, or `null` otherwise.
 */
export function employerCanonicalHref(
  name: string,
  knownSlugs: ReadonlySet<string>,
): string | null {
  const slug = slugifyEmployer(name);
  if (!slug) return null;
  return knownSlugs.has(slug) ? `/cerca-lavoro-ticino/azienda-${slug}/` : null;
}

/**
 * Load the set of canonical company slugs that have deployed
 * `/cerca-lavoro-ticino/azienda-{slug}/` pages.
 *
 * Primary source: `data/known-company-slugs.json` — a JSON array written by
 * `jobsSeoPagesPlugin` during company landing page emission (authoritative,
 * lists all ~227 deployed companies).
 *
 * Fallback: the canonical slug registry (sharded under
 * `data/all-known-job-slugs/` since #4248) — legacy tracking data that only
 * records bridge pages for old job slugs (keys prefixed `azienda-`). This
 * path is taken on the very first build after a fresh clone, before
 * `known-company-slugs.json` has been generated.
 *
 * Returns an empty Set when both files are missing or malformed.
 */
export function loadKnownCompanySlugs(rootDir: string): Set<string> {
  // Primary source: data/known-company-slugs.json (written by jobsSeoPagesPlugin
  // during company landing page emission — lists actual deployed companies)
  const primary = np.resolve(rootDir, 'data/known-company-slugs.json');
  try {
    const arr: string[] = JSON.parse(fs.readFileSync(primary, 'utf-8'));
    if (Array.isArray(arr) && arr.length > 0) return new Set(arr);
  } catch { /* fall through */ }
  // Fallback: legacy tracking file (only catches bridge pages). This path
  // runs when the primary file hasn't been generated yet (first build).
  try {
    const data: Record<string, unknown> = readAllKnownJobSlugs(rootDir);
    const slugs = new Set<string>();
    for (const key of Object.keys(data)) {
      if (key.startsWith('azienda-')) slugs.add(key.slice('azienda-'.length));
    }
    return slugs;
  } catch { return new Set(); }
}

/**
 * Load the canonical slugs for the evergreen `/aziende/<slug>/` surface.
 *
 * `known-company-slugs.json` belongs to the legacy company-hub surface and
 * therefore cannot prove that an evergreen employer profile was emitted.
 * Primary source during a build: `dist/data/employer-job-counts.json`, written
 * by `employerProfilePagesPlugin` after reconciling `data/employer-profiles.json`
 * with the live corpus (both full profiles and below-floor bridges).
 * Fallback: the committed `data/employer-profiles.json` snapshot when `dist/`
 * has not been generated yet.
 */
export function loadKnownEmployerProfileSlugs(rootDir: string): Set<string> {
  const slugs = new Set<string>();
  const emittedCountsPath = np.resolve(rootDir, 'dist/data/employer-job-counts.json');
  try {
    const counts = JSON.parse(fs.readFileSync(emittedCountsPath, 'utf-8')) as Record<string, unknown>;
    if (counts && typeof counts === 'object') {
      for (const key of Object.keys(counts)) {
        const slug = String(key || '').trim();
        if (slug) slugs.add(slug);
      }
    }
  } catch { /* fall through to committed dataset */ }

  const datasetPath = np.resolve(rootDir, 'data/employer-profiles.json');
  try {
    const dataset = JSON.parse(fs.readFileSync(datasetPath, 'utf-8')) as {
      profiles?: Array<{ slug?: unknown }>;
      belowFloor?: Array<{ slug?: unknown }>;
    };
    for (const record of [...(dataset.profiles || []), ...(dataset.belowFloor || [])]) {
      const slug = String(record?.slug || '').trim();
      if (slug) slugs.add(slug);
    }
  } catch { /* ignore */ }
  return slugs;
}

/** Return a locale-specific employer profile only when the profile is known. */
export function employerProfileHref(
  name: string,
  locale: 'it' | 'en' | 'de' | 'fr',
  knownSlugs?: ReadonlySet<string>,
): string | undefined {
  const slug = canonicalCompanyProfileSlug(name);
  return knownSlugs?.has(slug) ? buildEmployerProfilePath(locale, slug) : undefined;
}
