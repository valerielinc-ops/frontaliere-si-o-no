// Runtime-neutral schema shared by the Worker and the publisher.
import { SECTION_TREE_FANOUT_SECTIONS } from './ticino-tree-bucket.js';

export const SECTION_TREE_LAYOUT_REGISTRY_KEY = 'edge/section-tree-layout.json';
export const SECTION_TREE_LAYOUT_CDN_BASE = 'https://cdn.frontaliereticino.ch';
export const SECTION_TREE_LAYOUT_REGISTRY_URL = new URL(
  SECTION_TREE_LAYOUT_REGISTRY_KEY,
  `${SECTION_TREE_LAYOUT_CDN_BASE}/`,
).toString();
// How long a Worker isolate reuses one read of the registry, and how long the
// Cloudflare edge reuses the object that read received.
export const SECTION_TREE_LAYOUT_CACHE_TTL_MS = 5 * 60 * 1000;
export const SECTION_TREE_LAYOUT_EDGE_TTL_SECONDS = 60;
// After a section is registered, an isolate may go on denying the promotion
// until its copy expires, and answers 404 for a page that exists only in `_tree`.
// No publisher may move a section to `_tree` before this much time has passed
// since its registration: one isolate TTL, the edge TTL twice (two cache tiers)
// and a minute for the write itself and for clock differences.
export const SECTION_TREE_LAYOUT_SETTLE_MS = SECTION_TREE_LAYOUT_CACHE_TTL_MS
  + 2 * SECTION_TREE_LAYOUT_EDGE_TTL_SECONDS * 1000
  + 60 * 1000;
const SECTION_NAME_RE = /^[a-z][a-z0-9-]*$/u;
const LOCALES = new Set(['it', 'en', 'de', 'fr']);

export function emptySectionTreeLayoutRegistry() {
  return { version: 1, sections: {} };
}

export function parseSectionTreeLayoutRegistry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.version !== 1 || !value.sections || typeof value.sections !== 'object'
    || Array.isArray(value.sections)) {
    throw new Error('invalid section tree layout registry envelope');
  }

  const sections = {};
  for (const [section, entry] of Object.entries(value.sections)) {
    const timestamp = typeof entry?.since === 'string' ? Date.parse(entry.since) : Number.NaN;
    if (!SECTION_NAME_RE.test(section) || !entry || typeof entry !== 'object' || Array.isArray(entry)
      || entry.layout !== 'hash-v1' || typeof entry.since !== 'string'
      || Number.isNaN(timestamp) || new Date(timestamp).toISOString() !== entry.since
      || !entry.reason || typeof entry.reason !== 'object'
      || Array.isArray(entry.reason) || !LOCALES.has(entry.reason.locale)
      || typeof entry.reason.pct !== 'number' || !Number.isFinite(entry.reason.pct) || entry.reason.pct < 0) {
      throw new Error(`invalid section tree layout entry: ${section}`);
    }
    sections[section] = {
      layout: 'hash-v1',
      since: entry.since,
      reason: { locale: entry.reason.locale, pct: entry.reason.pct },
    };
  }

  return { version: 1, sections };
}

export function sectionTreeLayoutSections(registry) {
  return [...new Set([
    ...SECTION_TREE_FANOUT_SECTIONS,
    ...Object.keys(parseSectionTreeLayoutRegistry(registry).sections),
  ])].sort();
}
