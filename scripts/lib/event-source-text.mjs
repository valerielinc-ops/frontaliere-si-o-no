import {
  applyDescriptionRewrite,
  isValidRewriteCacheEntry,
  rewriteCacheKey,
  sourceDescriptionHash,
} from './event-description-policy.mjs';
import { isMinimalRewriteDescription } from './event-description-fallback.mjs';

const MAX_SOURCE_DESCRIPTION_CHARS = 4000;
const EMAIL_PATTERN = /\b[A-Z0-9.!#$%&'*+/=?^_{|}~-]+@[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)+/giu;
const INTERNATIONAL_PHONE_PATTERN = /(?:\+|00)\s*\d{1,3}(?:[\s()./-]*\d){7,12}/gu;
const SWISS_PHONE_PATTERN = /\b0\d{2}[\s()./-]?\d{3}[\s./-]?\d{2}[\s./-]?\d{2}\b/gu;
const SENTENCE_END_PATTERN = /[.!?…](?:["'”’»)]*)?(?=\s|$)/gu;

function text(value) {
  return typeof value === 'string' ? value : '';
}

function normalizedLength(source) {
  const byLocale = source?.descriptionByLocale;
  const values = byLocale && typeof byLocale === 'object'
    ? Object.values(byLocale).filter((value) => typeof value === 'string' && value.trim())
    : [];
  const fallback = text(source?.description).trim();
  if (fallback && !values.some((value) => value.trim() === fallback)) values.push(fallback);
  return values.reduce((total, value) => total + value.trim().length, 0);
}

function cleanLongDescription(value) {
  const withoutContacts = text(value)
    .replace(EMAIL_PATTERN, ' ')
    .replace(INTERNATIONAL_PHONE_PATTERN, ' ')
    .replace(SWISS_PHONE_PATTERN, ' ')
    .replace(/\s+([,.;!?])/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim();
  if (withoutContacts.length <= MAX_SOURCE_DESCRIPTION_CHARS) return withoutContacts;

  const prefix = withoutContacts.slice(0, MAX_SOURCE_DESCRIPTION_CHARS);
  const boundaries = [...prefix.matchAll(SENTENCE_END_PATTERN)];
  const lastBoundary = boundaries.at(-1);
  if (!lastBoundary) return '';
  return withoutContacts.slice(0, lastBoundary.index + lastBoundary[0].length).trimEnd();
}

function cleanLongSource(long) {
  if (!long || typeof long !== 'object') return {};
  const description = cleanLongDescription(long.description);
  const descriptionByLocale = Object.fromEntries(
    Object.entries(long.descriptionByLocale || {})
      .map(([locale, value]) => [locale, cleanLongDescription(value)])
      .filter(([, value]) => value),
  );
  return {
    ...(description ? { description } : {}),
    ...(Object.keys(descriptionByLocale).length ? { descriptionByLocale } : {}),
  };
}

function hasGoodShortRewrite(id, short, cache, eventContext) {
  const sourceEvent = {
    ...(eventContext && typeof eventContext === 'object' ? eventContext : {}),
    id,
    ...short,
  };
  const sourceHash = sourceDescriptionHash(sourceEvent);
  if (!sourceHash) return false;

  const entries = cache?.entries || cache;
  const entry = entries?.[rewriteCacheKey(id, sourceHash)];
  if (!isValidRewriteCacheEntry(entry, { id, sourceHash })) return false;

  const applied = applyDescriptionRewrite(sourceEvent, cache);
  if (applied?.descriptionRewriteValidated !== true) return false;
  const rewrittenTexts = [applied.description, ...Object.values(applied.descriptionByLocale || {})]
    .filter((value) => typeof value === 'string' && value.trim());
  return rewrittenTexts.length > 0 && rewrittenTexts.every((value) => !isMinimalRewriteDescription(value));
}

export function pickSourceText({ id, short, long, cache, event }) {
  const safeShort = short && typeof short === 'object' ? { ...short } : {};
  const safeLong = cleanLongSource(long);
  if (hasGoodShortRewrite(id, safeShort, cache, event) || normalizedLength(safeLong) <= normalizedLength(safeShort)) {
    return safeShort;
  }
  return safeLong;
}
