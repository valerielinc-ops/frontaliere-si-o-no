import { existsSync, readFileSync } from 'node:fs';
import { normalizeEventPeople } from './event-metadata.mjs';

/**
 * Apply a reviewed, source-specific editorial correction to an event.
 *
 * Crawlers remain lossless: the source record is preserved, while this small
 * public registry records corrections supplied by an organiser or artist.
 * Overrides are keyed by the stable event id and are re-applied on every
 * assembly, so the next crawl cannot silently undo a correction.
 */
export function applyEditorialOverride(event, registry = {}) {
  if (!event || typeof event !== 'object' || !event.id) return event;
  const override = registry?.overrides?.[event.id];
  if (!override || typeof override !== 'object') return event;

  const next = { ...event };
  const performer = normalizeEventPeople(override.performer, event.url, event.url);
  if (performer) next.performer = performer;
  if (typeof override.category === 'string' && override.category.trim()) {
    next.category = override.category.trim();
  }
  if (typeof override.musicStyle === 'string' && override.musicStyle.trim()) {
    next.musicStyle = override.musicStyle.trim();
  }
  // Reviewed copy corrects a text that is already published. An event still
  // waiting for its rewrite stays factual-only: a localized text without a
  // default description would fail the publication gate for every event.
  const hasPublishedCopy = Boolean(event.description)
    || Object.keys(event.descriptionByLocale || {}).length > 0;
  if (hasPublishedCopy) {
    const reviewedDefault = typeof override.description === 'string' ? override.description.trim() : '';
    const reviewedByLocale = Object.fromEntries(
      Object.entries(override.descriptionByLocale || {})
        .filter(([, value]) => typeof value === 'string' && value.trim())
        .map(([locale, value]) => [locale, value.trim()]),
    );
    if (Object.keys(reviewedByLocale).length) {
      next.descriptionByLocale = { ...(event.descriptionByLocale || {}), ...reviewedByLocale };
    }
    // `description` is the Italian text: correcting only the localized one
    // would leave the withdrawn wording in the default field.
    const description = reviewedDefault || reviewedByLocale.it;
    if (description) next.description = description;
    if (description || Object.keys(reviewedByLocale).length) {
      // The marker certifies the exact cached rewrite, which this copy replaces.
      delete next.descriptionNamesVerified;
    }
  }
  // A programme read from the organiser: shown in the page header, where a
  // crawled or AI-rewritten description cannot replace it.
  if (override.programmeByLocale && typeof override.programmeByLocale === 'object') {
    next.programmeByLocale = override.programmeByLocale;
    next.programmeSourceUrl = override.programmeSourceUrl;
  }
  return next;
}

export function loadEditorialOverrides(filePath) {
  if (!filePath || !existsSync(filePath)) return { schemaVersion: 1, overrides: {} };
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && parsed.overrides && typeof parsed.overrides === 'object'
      ? parsed
      : { schemaVersion: 1, overrides: {} };
  } catch {
    return { schemaVersion: 1, overrides: {} };
  }
}
