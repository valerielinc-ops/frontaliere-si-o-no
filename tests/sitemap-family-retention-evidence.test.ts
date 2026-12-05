// @vitest-environment node
/**
 * Retention evidence in the sitemap family coverage ratchet (SEO recovery F8b).
 *
 * A family may shrink without a percentage cap when every removed URL has a
 * build receipt proving its page is still served: in dist with the declared
 * hash, `index`, canonical on itself. A family left empty is still a collapse.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildSitemapFamilyRetentionEvidence,
  hasNoindex,
  hasSelfCanonical,
} from '../scripts/ci/build-sitemap-family-bridge-evidence.mjs';
import {
  SITEMAP_FAMILY_RETENTION_EVIDENCE_KIND,
  SITEMAP_FAMILY_RETENTION_REASON,
  evaluateSitemapFamilyCoverage,
} from '../scripts/lib/sitemap-family-coverage.mjs';
import { readSitemapFamilyRetentionEvidence } from '../scripts/ci/publisher-fast-gate.mjs';

const NO_DECLARATIONS = { version: 1, decreases: [] };
const ORIGIN = 'https://frontaliereticino.ch';
const snapshot = (perSitemap: Record<string, string[]>) => ({ version: 3, perSitemap });
const urls = (family: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${ORIGIN}/${family}/${String(i).padStart(4, '0')}/`);

type Overrides = Partial<{ hash: string; robots: string; canonicalSelf: boolean; reason: string; family: string }>;

function evidenceFor(
  family: string,
  removed: string[],
  overrides: Overrides = {},
  header: Record<string, unknown> = {},
) {
  return {
    schemaVersion: 1,
    kind: SITEMAP_FAMILY_RETENTION_EVIDENCE_KIND,
    complete: true,
    entries: removed.map((url) => ({
      family,
      url,
      path: `${new URL(url).pathname.replace(/^\/+|\/+$/gu, '')}/index.html`,
      hash: 'b'.repeat(64),
      robots: 'index',
      canonicalSelf: true,
      reason: SITEMAP_FAMILY_RETENTION_REASON,
      ...overrides,
    })),
    notRetained: [],
    ...header,
  };
}

const eventsBefore = () => snapshot({ 'sitemap-eventi-storici.xml': urls('eventi', 100) });
const eventsAfter = (count: number) => snapshot({ 'sitemap-eventi-storici.xml': urls('eventi', count) });
const removedEvents = (count: number) => urls('eventi', 100).slice(count);

describe('retention evidence in evaluateSitemapFamilyCoverage', () => {
  it('a large decrease with complete evidence for every removed URL passes, in `retained`, with no cap', () => {
    const result = evaluateSitemapFamilyCoverage(
      eventsBefore(), eventsAfter(20), NO_DECLARATIONS, null, evidenceFor('events', removedEvents(20)),
    );
    expect(result.regressions).toEqual([]);
    expect(result.retained).toHaveLength(1);
    expect(result.retained[0]).toMatchObject({ family: 'events', previousCount: 100, currentCount: 20, retainedCount: 80 });
    expect(result.churn).toEqual([]);
    expect(result.allowedDecreases).toEqual([]);
  });

  it('events with evidence pass (the family is not tolerant: it never had a bridge)', () => {
    const result = evaluateSitemapFamilyCoverage(
      eventsBefore(), eventsAfter(96), NO_DECLARATIONS, null, evidenceFor('events', removedEvents(96)),
    );
    expect(result.regressions).toEqual([]);
    expect(result.retained.map((entry: { family: string }) => entry.family)).toEqual(['events']);
  });

  it('a removed URL without an entry makes the whole decrease a regression', () => {
    const removed = removedEvents(90);
    const result = evaluateSitemapFamilyCoverage(
      eventsBefore(), eventsAfter(90), NO_DECLARATIONS, null, evidenceFor('events', removed.slice(1)),
    );
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
    expect(result.retentionEvidenceErrors.join('\n')).toContain('1 removed URL(s) have no retention evidence');
  });

  it.each([
    ['hash that is not a sha-256', { hash: 'not-a-hash' }, 'hash is invalid'],
    ['noindex page', { robots: 'noindex,follow' }, 'is not index'],
    ['canonical elsewhere', { canonicalSelf: false }, 'canonical is not the page itself'],
    ['unknown reason', { reason: 'something-else' }, 'reason is unsupported'],
  ])('a %s fails', (_label, overrides, message) => {
    const result = evaluateSitemapFamilyCoverage(
      eventsBefore(), eventsAfter(90), NO_DECLARATIONS, null, evidenceFor('events', removedEvents(90), overrides as Overrides),
    );
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
    expect(result.retentionEvidenceErrors.join('\n')).toContain(message);
  });

  it('an entry for an URL that was not removed, or for another family, does not cover anything', () => {
    const result = evaluateSitemapFamilyCoverage(
      eventsBefore(), eventsAfter(90), NO_DECLARATIONS, null,
      evidenceFor('profession-cantons', removedEvents(90)),
    );
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
    const stray = evaluateSitemapFamilyCoverage(
      eventsBefore(), eventsAfter(90), NO_DECLARATIONS, null,
      evidenceFor('events', [...removedEvents(90), `${ORIGIN}/eventi/never-listed/`]),
    );
    expect(stray.regressions).toHaveLength(1);
    expect(stray.retentionEvidenceErrors.join('\n')).toContain('not a removed sitemap URL');
  });

  it('a family emptied by the build is a collapse even with complete evidence', () => {
    const result = evaluateSitemapFamilyCoverage(
      eventsBefore(), snapshot({ 'sitemap-eventi-storici.xml': [] }), NO_DECLARATIONS, null,
      evidenceFor('events', removedEvents(0)),
    );
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
    expect(result.regressions[0]).toMatchObject({ family: 'events', currentCount: 0 });
  });

  it.each([
    ['complete: false', { complete: false }],
    ['another schema version', { schemaVersion: 2 }],
    ['another kind', { kind: 'sitemap-family-bridge-evidence' }],
  ])('evidence with %s fails', (_label, header) => {
    const result = evaluateSitemapFamilyCoverage(
      eventsBefore(), eventsAfter(90), NO_DECLARATIONS, null,
      evidenceFor('events', removedEvents(90), {}, header),
    );
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
    expect(result.retentionEvidenceErrors.join('\n')).toContain('missing, incomplete or has an unsupported schema');
  });

  it('no evidence at all: the old contract is untouched (events stay a regression)', () => {
    const result = evaluateSitemapFamilyCoverage(eventsBefore(), eventsAfter(99), NO_DECLARATIONS);
    expect(result.regressions).toHaveLength(1);
    expect(result.retained).toEqual([]);
  });

  it('a family that does not use the low-yield rule cannot use retention evidence', () => {
    const previous = snapshot({ 'sitemap-orphan-landings.xml': urls('orphan', 100) });
    const current = snapshot({ 'sitemap-orphan-landings.xml': urls('orphan', 50) });
    const result = evaluateSitemapFamilyCoverage(
      previous, current, NO_DECLARATIONS, null, evidenceFor('orphan-landings', urls('orphan', 100).slice(50)),
    );
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
  });

  it('the tolerance with a bridge still comes first; an exact declaration still comes last', () => {
    const previous = snapshot({ 'sitemap-profession-cantons.xml': urls('prof', 100) });
    const current = snapshot({ 'sitemap-profession-cantons.xml': urls('prof', 95) });
    const bridge = {
      schemaVersion: 1,
      kind: 'sitemap-family-bridge-evidence',
      complete: true,
      entries: urls('prof', 100).slice(95).map((url) => ({
        family: 'profession-cantons', url, path: 'x/index.html', sha256: 'a'.repeat(64), robots: 'noindex,follow',
      })),
    };
    const viaBridge = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, bridge, null);
    expect(viaBridge.churn).toHaveLength(1);
    expect(viaBridge.retained).toEqual([]);

    const declared = evaluateSitemapFamilyCoverage(
      eventsBefore(), eventsAfter(90),
      { version: 1, decreases: [{ family: 'events', previousCount: 100, currentCount: 90, reason: 'A concrete, explicit and long enough reason for this exact decrease.' }] },
      null, null,
    );
    expect(declared.allowedDecreases).toHaveLength(1);
    expect(declared.retained).toEqual([]);
  });

  it('a tolerant family mixes retained pages and noindex,follow bridges, each URL covered by one of them', () => {
    const all = urls('prof', 100);
    const previous = snapshot({ 'sitemap-profession-cantons.xml': all });
    const current = snapshot({ 'sitemap-profession-cantons.xml': all.slice(0, 40) });
    const retention = evidenceFor('profession-cantons', all.slice(40, 95));
    const bridge = {
      schemaVersion: 1,
      kind: 'sitemap-family-bridge-evidence',
      complete: true,
      entries: all.slice(95).map((url) => ({
        family: 'profession-cantons', url, path: 'x/index.html', sha256: 'a'.repeat(64), robots: 'noindex,follow',
      })),
    };
    const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, bridge, retention);
    expect(result.regressions).toEqual([]);
    expect(result.retained[0]).toMatchObject({ retainedCount: 55, bridgedCount: 5 });
  });
});

describe('readSitemapFamilyRetentionEvidence (the per-locale files are merged like the bridge evidence)', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

  function bundle(files: Record<string, unknown>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retention-bundle-'));
    dirs.push(dir);
    for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
    return dir;
  }

  it('merges the legs, and one incomplete leg makes the merge incomplete', () => {
    const itLeg = evidenceFor('events', [`${ORIGIN}/eventi/a/`], {}, { locale: 'it' });
    const enLeg = evidenceFor('events', [`${ORIGIN}/en/events/b/`], {}, { locale: 'en' });
    const merged = readSitemapFamilyRetentionEvidence(bundle({
      'sitemap-family-retention-evidence.json': itLeg,
      'sitemap-family-retention-evidence-en.json': enLeg,
    }));
    expect(merged.files).toEqual(['sitemap-family-retention-evidence.json', 'sitemap-family-retention-evidence-en.json']);
    expect(merged.evidence?.complete).toBe(true);
    expect(merged.evidence?.entries.map((entry: { url: string }) => entry.url)).toEqual([`${ORIGIN}/en/events/b/`, `${ORIGIN}/eventi/a/`]);
    const broken = readSitemapFamilyRetentionEvidence(bundle({
      'sitemap-family-retention-evidence.json': itLeg,
      'sitemap-family-retention-evidence-en.json': { ...enLeg, complete: false },
    }));
    expect(broken.evidence?.complete).toBe(false);
  });

  it('no file means no evidence (the old contract applies)', () => {
    expect(readSitemapFamilyRetentionEvidence(bundle({}))).toEqual({ evidence: null, files: [] });
  });

  it('a merged bundle with a missing leg cannot cover that locale: its removed URLs stay uncovered', () => {
    const removed = [`${ORIGIN}/eventi/b/`, `${ORIGIN}/en/events/b/`];
    const previous = snapshot({ 'sitemap-eventi-storici.xml': [`${ORIGIN}/eventi/a/`, ...removed] });
    const current = snapshot({ 'sitemap-eventi-storici.xml': [`${ORIGIN}/eventi/a/`] });
    const { evidence } = readSitemapFamilyRetentionEvidence(bundle({
      'sitemap-family-retention-evidence.json': evidenceFor('events', [removed[0]], {}, { locale: 'it' }),
    }));
    const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, null, evidence);
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
  });
});

describe('retention evidence builder', () => {
  const roots: string[] = [];
  afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

  const page = (url: string, extra = '') =>
    `<!doctype html><html><head><meta name="robots" content="index,follow">`
    + `<link rel="canonical" href="${url}">${extra}</head><body>ok</body></html>`;

  function dist(files: Record<string, string>): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retention-evidence-'));
    roots.push(root);
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, contents);
    }
    return root;
  }

  const prev = snapshot({ 'sitemap-eventi-storici.xml': [`${ORIGIN}/eventi/a/`, `${ORIGIN}/eventi/b/`, `${ORIGIN}/eventi/c/`, `${ORIGIN}/eventi/d/`] });
  const curr = snapshot({ 'sitemap-eventi-storici.xml': [`${ORIGIN}/eventi/a/`] });

  it('records path, sha-256 hash, index and canonical self for a page that is still served', () => {
    const html = page(`${ORIGIN}/eventi/b/`);
    const root = dist({
      'eventi/b/index.html': html,
      'eventi/c/index.html': page(`${ORIGIN}/eventi/c`),
      'eventi/d/index.html': page(`${ORIGIN}/eventi/d/`),
    });
    const out = buildSitemapFamilyRetentionEvidence({ previousSnapshot: prev, currentSnapshot: curr, distDir: root });
    expect(out).toMatchObject({ schemaVersion: 1, kind: 'sitemap-family-retention-evidence', complete: true, notRetained: [] });
    expect(out.entries).toHaveLength(3);
    expect(out.entries[0]).toEqual({
      family: 'events',
      url: `${ORIGIN}/eventi/b/`,
      path: 'eventi/b/index.html',
      hash: crypto.createHash('sha256').update(html).digest('hex'),
      robots: 'index',
      canonicalSelf: true,
      reason: 'low-yield-sitemap-left-out',
    });
  });

  it('a missing page, a noindex page and a canonical elsewhere get no entry', () => {
    const root = dist({
      'eventi/c/index.html': page(`${ORIGIN}/eventi/c/`, '<meta name="robots" content="noindex,follow">'),
      'eventi/d/index.html': page(`${ORIGIN}/eventi/altro/`),
    });
    const out = buildSitemapFamilyRetentionEvidence({ previousSnapshot: prev, currentSnapshot: curr, distDir: root });
    expect(out.entries).toEqual([]);
    expect(out.notRetained.map((item: { reason: string }) => item.reason).sort()).toEqual([
      'page canonical is not the page itself',
      'page file is absent from dist',
      'page file is noindex',
    ]);
  });

  it('only the requested locale is read (the en/de/fr legs read their own tar)', () => {
    const p = snapshot({ 'sitemap-eventi-storici.xml': [`${ORIGIN}/eventi/a/`, `${ORIGIN}/en/events/b/`] });
    const c = snapshot({ 'sitemap-eventi-storici.xml': [`${ORIGIN}/eventi/a/`] });
    const root = dist({ 'en/events/b/index.html': page(`${ORIGIN}/en/events/b/`) });
    const en = buildSitemapFamilyRetentionEvidence({ previousSnapshot: p, currentSnapshot: c, distDir: root, locale: 'en' });
    expect(en.entries).toHaveLength(1);
    const italian = buildSitemapFamilyRetentionEvidence({ previousSnapshot: p, currentSnapshot: c, distDir: root, locale: 'it' });
    expect(italian.entries).toEqual([]);
    expect(italian.notRetained).toEqual([]);
  });

  it('a family outside the low-yield rule produces no entry', () => {
    const p = snapshot({ 'sitemap-orphan-landings.xml': [`${ORIGIN}/o/1/`, `${ORIGIN}/o/2/`] });
    const c = snapshot({ 'sitemap-orphan-landings.xml': [`${ORIGIN}/o/1/`] });
    const root = dist({ 'o/2/index.html': page(`${ORIGIN}/o/2/`) });
    const out = buildSitemapFamilyRetentionEvidence({ previousSnapshot: p, currentSnapshot: c, distDir: root });
    expect(out.entries).toEqual([]);
  });

  it('reads robots and canonical quote-balanced, ignoring decoys in comments and scripts', () => {
    expect(hasNoindex('<meta name=robots content="noindex">')).toBe(true);
    expect(hasNoindex('<meta name="robots" content="index,follow">')).toBe(false);
    expect(hasNoindex('<!-- <meta name="robots" content="noindex"> --><meta name="robots" content="index">')).toBe(false);
    expect(hasSelfCanonical(page(`${ORIGIN}/x/`), `${ORIGIN}/x/`)).toBe(true);
    expect(hasSelfCanonical(page(`${ORIGIN}/y/`), `${ORIGIN}/x/`)).toBe(false);
    expect(hasSelfCanonical('<link rel="canonical" href="/x/">', `${ORIGIN}/x/`)).toBe(true);
    expect(hasSelfCanonical('<head></head>', `${ORIGIN}/x/`)).toBe(false);
    expect(hasSelfCanonical(`<link rel="canonical" href="${ORIGIN}/x/"><link rel="canonical" href="${ORIGIN}/y/">`, `${ORIGIN}/x/`)).toBe(false);
  });
});
