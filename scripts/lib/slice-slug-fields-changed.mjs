import { resolveJobDiffKey } from './job-match-key.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'];
const clean = (value) => String(value ?? '').trim();

/**
 * True when locale hardening REPLACED an active slug of any record: the master
 * `slug` or a `slugByLocale` slot that held a value before and holds another
 * one now. Compared against the slice as read.
 *
 * Deliberately not counted: a slot that was empty and got filled. A slice kept
 * in git leaves an untranslated locale slot empty ("to translate"); the
 * build-time dataset fills it, and persisting that fill here would publish a
 * source-derived slug for a locale nobody translated. Also not counted: other
 * field changes, which keep the "write only on removal" contract of
 * cleanup-jobs slice mode.
 */
export function sliceSlugFieldsChanged(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after)) return false;
  // A different record count is not a slug repair; the removal paths own it.
  if (before.length !== after.length) return false;
  for (let i = 0; i < before.length; i++) {
    if (resolveJobDiffKey(before[i]) !== resolveJobDiffKey(after[i])) continue;
    const oldMaster = clean(before[i]?.slug);
    if (oldMaster && oldMaster !== clean(after[i]?.slug)) return true;
    for (const locale of LOCALES) {
      const oldSlug = clean(before[i]?.slugByLocale?.[locale]);
      if (oldSlug && oldSlug !== clean(after[i]?.slugByLocale?.[locale])) return true;
    }
  }
  return false;
}
