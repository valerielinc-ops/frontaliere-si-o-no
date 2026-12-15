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
  buildSitemapFamilyBridgeEvidence,
  buildSitemapFamilyRetentionEvidence,
  hasNoindex,
  hasSelfCanonical,
} from '../scripts/ci/build-sitemap-family-bridge-evidence.mjs';
import {
  SITEMAP_FAMILY_RETENTION_EVIDENCE_KIND,
  SITEMAP_DEMAND_NOINDEX_DECISION_REASON,
  SITEMAP_DEMAND_NOINDEX_RECEIPT_FAMILIES,
  SITEMAP_FAMILY_DEMAND_NOINDEX_REASON,
  SITEMAP_FAMILY_NOINDEX_HUB_REASON,
  SITEMAP_FAMILY_RETENTION_REASON,
  SITEMAP_NOINDEX_HUB_RECEIPT_FAMILIES,
  SITEMAP_LEFT_OUT_RECEIPT_KIND,
  evaluateSitemapFamilyCoverage,
  loadSitemapLeftOutReceipts,
  sitemapLeftOutReceiptName,
  sitemapUrlLocale,
} from '../scripts/lib/sitemap-family-coverage.mjs';
import { readSitemapFamilyRetentionEvidence } from '../scripts/ci/publisher-fast-gate.mjs';
import {
  createLowYieldSitemapRule,
  type LowYieldSitemapEvidence,
} from '../build-plugins/shared/lowYieldSitemapPolicy';
import { writeLowYieldLeftOutReceipts } from '../build-plugins/shared/lowYieldLeftOutReceipt';
import { writeDemandNoindexReceipts } from '../build-plugins/eventsSeoPagesPlugin';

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

/** In-memory left-out receipts, as loadSitemapLeftOutReceipts returns them: family -> locale -> URLs. */
function leftOutOf(family: string, urlsLeftOut: string[]): Map<string, Map<string, Set<string>>> {
  const byLocale = new Map<string, Set<string>>(['it', 'en', 'de', 'fr'].map((locale) => [locale, new Set<string>()]));
  for (const url of urlsLeftOut) byLocale.get(sitemapUrlLocale(url))!.add(url);
  return new Map([[family, byLocale]]);
}

const eventsBefore = () => snapshot({ 'sitemap-eventi-storici.xml': urls('eventi', 100) });
const eventsAfter = (count: number) => snapshot({ 'sitemap-eventi-storici.xml': urls('eventi', count) });
const removedEvents = (count: number) => urls('eventi', 100).slice(count);

describe('retention evidence in evaluateSitemapFamilyCoverage', () => {
  it('a large decrease with complete evidence for every removed URL passes, in `retained`, with no cap', () => {
    const result = evaluateSitemapFamilyCoverage(
      eventsBefore(), eventsAfter(20), NO_DECLARATIONS, null, evidenceFor('events', removedEvents(20)),
      leftOutOf('events', removedEvents(20)),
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
      leftOutOf('events', removedEvents(96)),
    );
    expect(result.regressions).toEqual([]);
    expect(result.retained.map((entry: { family: string }) => entry.family)).toEqual(['events']);
  });

  it('a removed URL without an entry makes the whole decrease a regression', () => {
    const removed = removedEvents(90);
    const result = evaluateSitemapFamilyCoverage(
      eventsBefore(), eventsAfter(90), NO_DECLARATIONS, null, evidenceFor('events', removed.slice(1)),
      leftOutOf('events', removed),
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
    const result = evaluateSitemapFamilyCoverage(
      previous, current, NO_DECLARATIONS, bridge, retention, leftOutOf('profession-cantons', all.slice(40, 95)),
    );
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

  /** The receipt the plugin writes: the URLs the rule decided `left-out`, per family and language. */
  function receipts(spec: Record<string, string[]>, family = 'events'): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'left-out-receipts-'));
    roots.push(root);
    for (const locale of ['it', 'en', 'de', 'fr']) {
      fs.writeFileSync(path.join(root, sitemapLeftOutReceiptName(family, locale)), JSON.stringify({
        schemaVersion: 1, kind: SITEMAP_LEFT_OUT_RECEIPT_KIND, complete: true, family, locale, urls: spec[locale] ?? [],
      }));
    }
    return root;
  }
  const itAll = [`${ORIGIN}/eventi/b/`, `${ORIGIN}/eventi/c/`, `${ORIGIN}/eventi/d/`];

  const prev = snapshot({ 'sitemap-eventi-storici.xml': [`${ORIGIN}/eventi/a/`, `${ORIGIN}/eventi/b/`, `${ORIGIN}/eventi/c/`, `${ORIGIN}/eventi/d/`] });
  const curr = snapshot({ 'sitemap-eventi-storici.xml': [`${ORIGIN}/eventi/a/`] });

  it('records path, sha-256 hash, index and canonical self for a page that is still served', () => {
    const html = page(`${ORIGIN}/eventi/b/`);
    const root = dist({
      'eventi/b/index.html': html,
      'eventi/c/index.html': page(`${ORIGIN}/eventi/c`),
      'eventi/d/index.html': page(`${ORIGIN}/eventi/d/`),
    });
    const out = buildSitemapFamilyRetentionEvidence({ previousSnapshot: prev, currentSnapshot: curr, distDir: root, leftOutDir: receipts({ it: itAll }) });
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
    const out = buildSitemapFamilyRetentionEvidence({ previousSnapshot: prev, currentSnapshot: curr, distDir: root, leftOutDir: receipts({ it: itAll }) });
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
    const leftOutDir = receipts({ en: [`${ORIGIN}/en/events/b/`] });
    const en = buildSitemapFamilyRetentionEvidence({ previousSnapshot: p, currentSnapshot: c, distDir: root, locale: 'en', leftOutDir });
    expect(en.entries).toHaveLength(1);
    const italian = buildSitemapFamilyRetentionEvidence({ previousSnapshot: p, currentSnapshot: c, distDir: root, locale: 'it', leftOutDir });
    expect(italian.entries).toEqual([]);
    expect(italian.notRetained).toEqual([]);
  });

  it('a family outside the low-yield rule produces no entry', () => {
    const p = snapshot({ 'sitemap-orphan-landings.xml': [`${ORIGIN}/o/1/`, `${ORIGIN}/o/2/`] });
    const c = snapshot({ 'sitemap-orphan-landings.xml': [`${ORIGIN}/o/1/`] });
    const root = dist({ 'o/2/index.html': page(`${ORIGIN}/o/2/`) });
    const out = buildSitemapFamilyRetentionEvidence({ previousSnapshot: p, currentSnapshot: c, distDir: root, leftOutDir: receipts({ it: [`${ORIGIN}/o/2/`] }, 'orphan-landings') });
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

describe('retention evidence is bound to the low-yield decision', () => {
  const roots: string[] = [];
  afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
  const NOW = Date.parse('2026-12-05T00:00:00Z');
  const daysAgo = (n: number) => NOW - n * 86_400_000;

  const page = (url: string) =>
    `<!doctype html><html><head><meta name="robots" content="index,follow"><link rel="canonical" href="${url}"></head><body>ok</body></html>`;

  /** Run the REAL rule, write the REAL receipts, build the evidence, ask the gate. */
  function scenario(opts: { impressed: string[]; firstSeenDaysAgo: Record<string, number>; before: string[]; after: string[]; family?: string; sitemap?: string }) {
    const family = opts.family ?? 'events';
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bound-retention-'));
    roots.push(root);
    const dist = path.join(root, 'dist');
    for (const url of opts.before) {
      const file = path.join(dist, new URL(url).pathname.replace(/^\/+/, ''), 'index.html');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, page(url));
    }
    const evidence: LowYieldSitemapEvidence = {
      demand: { active: true, hasImpressions: (paths) => paths.some((p) => opts.impressed.includes(p)) },
      firstSeenMs: (p) => (opts.firstSeenDaysAgo[p] === undefined ? undefined : daysAgo(opts.firstSeenDaysAgo[p])),
      nowMs: NOW,
    };
    const rule = createLowYieldSitemapRule('eventi-storici', evidence);
    const kept = opts.before.filter((url) => rule.keeps([new URL(url).pathname]));
    writeLowYieldLeftOutReceipts({ distDir: dist, family, leftOutPaths: rule.leftOutPaths });
    // `after` is what the sitemap really lists: normally `kept`, but a bug can drop more.
    const sitemap = opts.sitemap ?? (family === 'events' ? 'sitemap-eventi-storici.xml' : 'sitemap-profession-cantons.xml');
    const previous = snapshot({ [sitemap]: opts.before });
    const current = snapshot({ [sitemap]: opts.after });
    const retention = buildSitemapFamilyRetentionEvidence({
      previousSnapshot: previous, currentSnapshot: current, distDir: dist, leftOutDir: path.join(dist, 'assets'),
    });
    // The gate loads the receipts with the SAME function the builder used.
    const leftOut = loadSitemapLeftOutReceipts(path.join(dist, 'assets'));
    return { kept, retention, result: evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, null, retention, leftOut) };
  }

  const urlOf = (slug: string) => `${ORIGIN}/eventi/${slug}/`;
  const before = ['keep-1', 'impressed', 'old-1', 'old-2'].map(urlOf);

  it('a removed URL the rule LEFT OUT, with an intact indexable page, is accepted', () => {
    const { kept, result, retention } = scenario({
      impressed: ['/eventi/keep-1/'],
      firstSeenDaysAgo: { '/eventi/keep-1/': 400, '/eventi/impressed/': 400, '/eventi/old-1/': 400, '/eventi/old-2/': 400 },
      before,
      after: [urlOf('keep-1')],
      // the sitemap as the rule wrote it is kept only: nothing else
    });
    // keep-1 has an impression; impressed has none in this scenario, so only keep-1 stays
    expect(kept).toEqual([urlOf('keep-1')]);
    expect(retention.entries.map((entry: { url: string }) => entry.url)).toEqual([urlOf('impressed'), urlOf('old-1'), urlOf('old-2')]);
    expect(result.regressions).toEqual([]);
    expect(result.retained).toHaveLength(1);
  });

  it('a removed URL WITH a Search Console impression, page intact and indexable, is REFUSED', () => {
    // The rule kept 'impressed' (impression) and a bug dropped it from the sitemap anyway.
    const { kept, result, retention } = scenario({
      impressed: ['/eventi/impressed/'],
      firstSeenDaysAgo: { '/eventi/keep-1/': 400, '/eventi/impressed/': 400, '/eventi/old-1/': 400, '/eventi/old-2/': 400 },
      before,
      after: [urlOf('keep-1')],
    });
    expect(kept).toContain(urlOf('impressed'));
    // no entry for it, although its page is in dist, index, canonical on itself
    expect(retention.entries.map((entry: { url: string }) => entry.url)).not.toContain(urlOf('impressed'));
    expect(retention.notRetained).toContainEqual({
      family: 'events', url: urlOf('impressed'), reason: 'the low-yield rule did not leave this URL out',
    });
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
    expect(result.retentionEvidenceErrors.join('\n')).toContain('no retention evidence');
  });

  it('a fresh URL dropped by a bug is refused too (kept by the 30-day window)', () => {
    const { result } = scenario({
      impressed: [],
      firstSeenDaysAgo: { '/eventi/keep-1/': 400, '/eventi/impressed/': 5, '/eventi/old-1/': 400, '/eventi/old-2/': 400 },
      before,
      after: [urlOf('keep-1')],
    });
    expect(result.regressions).toHaveLength(1);
  });

  it('no receipt at all (artifact missing) refuses everything: fail closed', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bound-retention-'));
    roots.push(root);
    for (const url of before) {
      const file = path.join(root, new URL(url).pathname.replace(/^\/+/, ''), 'index.html');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, page(url));
    }
    const previous = snapshot({ 'sitemap-eventi-storici.xml': before });
    const current = snapshot({ 'sitemap-eventi-storici.xml': [urlOf('keep-1')] });
    const none = buildSitemapFamilyRetentionEvidence({ previousSnapshot: previous, currentSnapshot: current, distDir: root });
    expect(none.entries).toEqual([]);
    expect(none.notRetained.every((item: { reason: string }) => item.reason.startsWith('no left-out receipt'))).toBe(true);
    expect(evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, null, none).regressions).toHaveLength(1);
    // a receipt of another schema or family is no receipt either
    fs.mkdirSync(path.join(root, 'rc'));
    fs.writeFileSync(path.join(root, 'rc', sitemapLeftOutReceiptName('events', 'it')), JSON.stringify({
      schemaVersion: 2, kind: SITEMAP_LEFT_OUT_RECEIPT_KIND, complete: true, family: 'events', locale: 'it', urls: before,
    }));
    const wrong = buildSitemapFamilyRetentionEvidence({ previousSnapshot: previous, currentSnapshot: current, distDir: root, leftOutDir: path.join(root, 'rc') });
    expect(wrong.entries).toEqual([]);
  });

  it('profession-cantons: same binding, a low-yield URL passes and an impressed one fails', () => {
    const prof = (slug: string) => `${ORIGIN}/lavoro-zurigo-${slug}/`;
    const profBefore = ['a', 'b', 'c'].map(prof);
    const old = { '/lavoro-zurigo-a/': 400, '/lavoro-zurigo-b/': 400, '/lavoro-zurigo-c/': 400 };
    const ok = scenario({ impressed: [], firstSeenDaysAgo: old, before: profBefore, after: [prof('a')], family: 'profession-cantons' });
    // all three are left out by the rule; the sitemap still lists a, so b and c are the removed URLs
    expect(ok.retention.entries.map((entry: { url: string }) => entry.url)).toEqual([prof('b'), prof('c')]);
    expect(ok.result.regressions).toEqual([]);
    expect(ok.result.retained).toHaveLength(1);
    // the same receipts cannot excuse an emptied family
    const emptied = scenario({ impressed: [], firstSeenDaysAgo: old, before: profBefore, after: [], family: 'profession-cantons' });
    expect(emptied.result.retained).toEqual([]);
    expect(emptied.result.regressions).toHaveLength(1);
    const kept = scenario({ impressed: ['/lavoro-zurigo-a/'], firstSeenDaysAgo: old, before: profBefore, after: [prof('a')], family: 'profession-cantons' });
    expect(kept.retention.entries.map((entry: { url: string }) => entry.url)).toEqual([prof('b'), prof('c')]);
    expect(kept.result.retained).toHaveLength(1);
    const buggy = scenario({ impressed: ['/lavoro-zurigo-b/'], firstSeenDaysAgo: old, before: profBefore, after: [prof('a')], family: 'profession-cantons' });
    expect(buggy.result.retained).toEqual([]);
    expect(buggy.result.regressions).toHaveLength(1);
  });

  it('the rule records the current path of every left-out URL, and only those', () => {
    const rule = createLowYieldSitemapRule('x', {
      demand: { active: true, hasImpressions: (paths) => paths.includes('/seen/') },
      firstSeenMs: (p) => (p === '/fresh/' ? daysAgo(2) : daysAgo(400)),
      nowMs: NOW,
    });
    expect(rule.keeps(['/seen/'])).toBe(true);
    expect(rule.keeps(['/fresh/'])).toBe(true);
    expect(rule.keeps(['/gone-1/', '/legacy/'])).toBe(false);
    expect(rule.keeps(['/gone-2/'])).toBe(false);
    expect(rule.leftOutPaths).toEqual(['/gone-1/', '/gone-2/']);
  });

  it('the receipt writer always writes all four languages, one URL list each', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-writer-'));
    roots.push(root);
    expect(writeLowYieldLeftOutReceipts({ distDir: root, family: 'events', leftOutPaths: ['/eventi/a/', '/en/events/b/', '/de/x/'] })).toBe(3);
    const read = (locale: string) => JSON.parse(fs.readFileSync(path.join(root, 'assets', sitemapLeftOutReceiptName('events', locale)), 'utf8'));
    expect(read('it').urls).toEqual([`${ORIGIN}/eventi/a/`]);
    expect(read('en').urls).toEqual([`${ORIGIN}/en/events/b/`]);
    expect(read('de').urls).toEqual([`${ORIGIN}/de/x/`]);
    expect(read('fr')).toMatchObject({ kind: 'sitemap-left-out-receipt', complete: true, family: 'events', locale: 'fr', urls: [] });
  });
});

describe('the validator checks every retention entry against the left-out receipts', () => {
  // These tests feed the VALIDATOR directly (no builder), the way a different or
  // faulty evidence producer would: every entry below is perfectly valid on its
  // own (index, canonical on itself, hash, the constant reason).
  const before = ['impressed', 'old-1', 'old-2', 'keep'].map((slug) => `${ORIGIN}/eventi/${slug}/`);
  const after = [`${ORIGIN}/eventi/keep/`];
  const previous = () => snapshot({ 'sitemap-eventi-storici.xml': before });
  const current = () => snapshot({ 'sitemap-eventi-storici.xml': after });
  const removed = before.slice(0, 3);
  const entries = () => evidenceFor('events', removed);

  it('a removed URL with an entry but NOT in the receipt (the rule kept it: it has impressions) is refused', () => {
    // receipt: only old-1 and old-2 were decided left-out; `impressed` was kept by its impression
    const receipts = leftOutOf('events', removed.slice(1));
    const result = evaluateSitemapFamilyCoverage(previous(), current(), NO_DECLARATIONS, null, entries(), receipts);
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
    expect(result.retentionEvidenceErrors.join('\n')).toContain('not backed by the left-out receipt');
    expect(result.retentionEvidenceErrors.join('\n')).toContain(`${ORIGIN}/eventi/impressed/`);
  });

  it('a removed low-yield URL with an entry AND in the receipt is accepted', () => {
    const receipts = leftOutOf('events', removed);
    const result = evaluateSitemapFamilyCoverage(previous(), current(), NO_DECLARATIONS, null, entries(), receipts);
    expect(result.regressions).toEqual([]);
    expect(result.retained).toHaveLength(1);
    expect(result.retained[0]).toMatchObject({ retainedCount: 3 });
  });

  it('no receipts at all (null, empty, or the family missing) refuses the decrease', () => {
    for (const receipts of [null, undefined, new Map(), new Map([['events', new Map()]]), leftOutOf('profession-cantons', removed)]) {
      const result = evaluateSitemapFamilyCoverage(previous(), current(), NO_DECLARATIONS, null, entries(), receipts as never);
      expect(result.retained).toEqual([]);
      expect(result.regressions).toHaveLength(1);
      expect(result.retentionEvidenceErrors.join('\n')).toContain('for lack of a valid receipt');
    }
  });

  it('the receipt of the URL\'s own language is the one that counts', () => {
    const enBefore = [`${ORIGIN}/en/events/a/`, `${ORIGIN}/en/events/b/`, `${ORIGIN}/en/events/keep/`];
    const prev = snapshot({ 'sitemap-eventi-storici.xml': enBefore });
    const cur = snapshot({ 'sitemap-eventi-storici.xml': [enBefore[2]] });
    const ev = evidenceFor('events', enBefore.slice(0, 2));
    // the Italian receipt lists them, the English one does not
    const wrongLocale = new Map([['events', new Map([['it', new Set(enBefore.slice(0, 2))], ['en', new Set<string>()]])]]);
    expect(evaluateSitemapFamilyCoverage(prev, cur, NO_DECLARATIONS, null, ev, wrongLocale as never).regressions).toHaveLength(1);
    const right = new Map([['events', new Map([['en', new Set(enBefore.slice(0, 2))]])]]);
    expect(evaluateSitemapFamilyCoverage(prev, cur, NO_DECLARATIONS, null, ev, right as never).regressions).toEqual([]);
  });

  it('a receipt with the wrong schema, family or language is not loaded, so it covers nothing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-loader-'));
    try {
      const write = (family: string, locale: string, body: Record<string, unknown>) => fs.writeFileSync(
        path.join(dir, sitemapLeftOutReceiptName(family, locale)),
        JSON.stringify({ schemaVersion: 1, kind: SITEMAP_LEFT_OUT_RECEIPT_KIND, complete: true, family, locale, urls: removed, ...body }),
      );
      write('events', 'it', {});                                       // valid
      write('events', 'en', { schemaVersion: 2 });                     // wrong schema
      write('events', 'de', { family: 'profession-cantons' });         // wrong family inside the file
      write('events', 'fr', { locale: 'it' });                         // wrong language inside the file
      write('profession-cantons', 'it', { complete: false });          // incomplete
      write('profession-cantons', 'en', { kind: 'something-else' });   // wrong kind
      fs.writeFileSync(path.join(dir, sitemapLeftOutReceiptName('profession-cantons', 'de')), '{not json');
      const loaded = loadSitemapLeftOutReceipts(dir);
      expect([...loaded.get('events')!.keys()]).toEqual(['it']);
      expect([...loaded.get('profession-cantons')!.keys()]).toEqual([]);
      expect(loaded.get('events')!.get('it')!.size).toBe(3);
      // an absent directory loads nothing, and never throws
      expect(loadSitemapLeftOutReceipts(path.join(dir, 'nope')).get('events')!.size).toBe(0);
      expect(loadSitemapLeftOutReceipts(undefined).size).toBe(0);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('the builder and the gate load the receipts with the same function', () => {
    const builder = fs.readFileSync(path.resolve(__dirname, '../scripts/ci/build-sitemap-family-bridge-evidence.mjs'), 'utf8');
    const gate = fs.readFileSync(path.resolve(__dirname, '../scripts/ci/publisher-fast-gate.mjs'), 'utf8');
    expect(builder).toContain('loadSitemapLeftOutReceipts(leftOutDir)');
    expect(gate).toContain("loadSitemapLeftOutReceipts(args['left-out-dir'] ?? args['sitemaps-dir'])");
    // neither reads the receipt files itself: no second parser to diverge from the first
    for (const source of [builder, gate]) expect(source).not.toMatch(/SITEMAP_LEFT_OUT_RECEIPT_(KIND|VERSION)/u);
  });
});

describe('fuel-italian-stations: bridges (price lost) and low-yield retention in the same decrease (F8c)', () => {
  const roots: string[] = [];
  afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
  const NOW = Date.parse('2026-12-05T00:00:00Z');
  const daysAgo = (n: number) => NOW - n * 86_400_000;
  const FAMILY = 'fuel-italian-stations';
  const SITEMAP = 'sitemap-fuel-italian-stations.xml';
  const stationPath = (i: number) => `/prezzi-benzina/italia/como/stazioni/stazione-${String(i).padStart(3, '0')}/`;
  const stationUrl = (i: number) => `${ORIGIN}${stationPath(i)}`;
  const pageHtml = (url: string, robots: string) =>
    `<!doctype html><html><head><meta name="robots" content="${robots}"><link rel="canonical" href="${url}"></head><body>ok</body></html>`;
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

  /**
   * 200 stations listed before. Stations in `bridged` lost their price: a
   * noindex,follow bridge in dist that the rule never sees. The rule decides on
   * `ruleSees` (impression on `impressed`, otherwise old: left out) and writes the
   * real receipts. The sitemap after is what the rule listed, minus `dropped`
   * (a bug that removes a URL the rule kept).
   */
  function build(opts: { bridged: number[]; ruleSees: number[]; impressed: number[]; dropped?: number[] }) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fuel-mixed-'));
    roots.push(root);
    const dist = path.join(root, 'dist');
    const all = range(0, 200);
    for (const i of all) {
      const file = path.join(dist, stationPath(i).replace(/^\/+/, ''), 'index.html');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, pageHtml(stationUrl(i), opts.bridged.includes(i) ? 'noindex,follow' : 'index,follow'));
    }
    const impressedPaths = opts.impressed.map(stationPath);
    const rule = createLowYieldSitemapRule(FAMILY, {
      demand: { active: true, hasImpressions: (paths) => paths.some((p) => impressedPaths.includes(p)) },
      firstSeenMs: () => daysAgo(120),
      nowMs: NOW,
    });
    const listedByRule = opts.ruleSees.filter((i) => rule.keeps([stationPath(i)]));
    writeLowYieldLeftOutReceipts({ distDir: dist, family: FAMILY, leftOutPaths: rule.leftOutPaths });
    const previous = snapshot({ [SITEMAP]: all.map(stationUrl) });
    const current = snapshot({ [SITEMAP]: listedByRule.filter((i) => !(opts.dropped ?? []).includes(i)).map(stationUrl) });
    const leftOutDir = path.join(dist, 'assets');
    const retention = buildSitemapFamilyRetentionEvidence({ previousSnapshot: previous, currentSnapshot: current, distDir: dist, leftOutDir });
    const bridge = buildSitemapFamilyBridgeEvidence({ previousSnapshot: previous, currentSnapshot: current, distDir: dist, leftOutDir });
    const leftOut = loadSitemapLeftOutReceipts(leftOutDir);
    return { rule, retention, bridge, result: evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, bridge, retention, leftOut) };
  }

  it('(c) a mixed decrease passes: 160 URLs left out by the rule plus 20 bridges, each covered once', () => {
    // stations 0-19 stay (impression), 20-179 are left out, 180-199 are bridges
    const { result, retention, bridge, rule } = build({
      bridged: range(180, 200),
      ruleSees: range(0, 180),
      impressed: range(0, 20),
    });
    expect(rule.leftOut).toBe(160);
    // 160 retention entries, none for a bridge (it is noindex, and the rule never decided on it)
    expect(retention.entries).toHaveLength(160);
    expect(retention.entries.map((entry: { url: string }) => entry.url)).not.toContain(stationUrl(185));
    // the bridge builder leaves the 160 index pages to the retention receipt instead of
    // reporting them as missing bridges, so its receipt stays complete and the 20 bridges count
    expect(bridge.complete).toBe(true);
    expect(bridge.missing).toEqual([]);
    expect(bridge.retainedByRule).toHaveLength(160);
    expect(bridge.entries).toHaveLength(20);
    expect(result.regressions).toEqual([]);
    expect(result.churn).toEqual([]);
    expect(result.retained).toHaveLength(1);
    expect(result.retained[0]).toMatchObject({
      family: FAMILY, previousCount: 200, currentCount: 20, retainedCount: 160, bridgedCount: 20,
    });
    // every removed URL is counted exactly once
    expect(result.retained[0].retainedCount + result.retained[0].bridgedCount).toBe(200 - 20);
  });

  it('(c) a URL with both a retention entry and a bridge entry counts once, as retained', () => {
    const previous = snapshot({ [SITEMAP]: range(0, 200).map(stationUrl) });
    const current = snapshot({ [SITEMAP]: range(0, 20).map(stationUrl) });
    // hand-built: bridge entries for stations 20-199, including the 160 the rule left out
    const everyBridge = {
      schemaVersion: 1, kind: 'sitemap-family-bridge-evidence', complete: true,
      entries: range(20, 200).map((i) => ({ family: FAMILY, url: stationUrl(i), path: 'x/index.html', sha256: 'a'.repeat(64), robots: 'noindex,follow' })),
    };
    const leftOutUrls = range(20, 180).map(stationUrl);
    const result = evaluateSitemapFamilyCoverage(
      previous, current, NO_DECLARATIONS, everyBridge, evidenceFor(FAMILY, leftOutUrls), leftOutOf(FAMILY, leftOutUrls),
    );
    expect(result.regressions).toEqual([]);
    expect(result.retained[0]).toMatchObject({ retainedCount: 160, bridgedCount: 20 });
  });

  it('(c) a left-out URL whose page IS a bridge is covered by the bridge only, never by both', () => {
    // station 30 sits in the receipt (rule decision) but its page is a bridge in dist
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fuel-bridge-and-receipt-'));
    roots.push(root);
    const dist = path.join(root, 'dist');
    const file = path.join(dist, stationPath(30).replace(/^\/+/, ''), 'index.html');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, pageHtml(stationUrl(30), 'noindex,follow'));
    writeLowYieldLeftOutReceipts({ distDir: dist, family: FAMILY, leftOutPaths: [stationPath(30)] });
    const previous = snapshot({ [SITEMAP]: [stationUrl(30), stationUrl(31)] });
    const current = snapshot({ [SITEMAP]: [stationUrl(31)] });
    const leftOutDir = path.join(dist, 'assets');
    const bridge = buildSitemapFamilyBridgeEvidence({ previousSnapshot: previous, currentSnapshot: current, distDir: dist, leftOutDir });
    const retention = buildSitemapFamilyRetentionEvidence({ previousSnapshot: previous, currentSnapshot: current, distDir: dist, leftOutDir });
    expect(bridge.entries.map((entry: { url: string }) => entry.url)).toEqual([stationUrl(30)]);
    expect(retention.entries).toEqual([]);
    expect(retention.notRetained).toEqual([{ family: FAMILY, url: stationUrl(30), reason: 'page file is noindex' }]);
  });

  it('(c) bridges alone inside the 10% bound keep the old path (churn); retention alone has no bound', () => {
    const bridgesOnly = build({ bridged: range(190, 200), ruleSees: range(0, 190), impressed: range(0, 190) });
    expect(bridgesOnly.result.regressions).toEqual([]);
    expect(bridgesOnly.result.churn).toHaveLength(1);
    expect(bridgesOnly.result.retained).toEqual([]);
    const retentionOnly = build({ bridged: [], ruleSees: range(0, 200), impressed: range(0, 5) });
    expect(retentionOnly.result.regressions).toEqual([]);
    expect(retentionOnly.result.retained[0]).toMatchObject({ retainedCount: 195, bridgedCount: 0 });
  });

  it('(c) the bridges of a mixed decrease stay bounded by 10% of the previous count', () => {
    // 60 bridges (30%) beside the pages the rule left out: the bridge share is above the bound
    const { result } = build({ bridged: range(140, 200), ruleSees: range(0, 140), impressed: range(0, 20) });
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
    expect(result.retentionEvidenceErrors.join('\n')).toContain('covered only by a noindex,follow bridge, above the 10% bound');
  });

  it('(d) a removed URL covered by neither a bridge nor the receipt is refused', () => {
    // station 5 has an impression, the rule KEPT it, and a bug dropped it from the sitemap:
    // its page is an intact index page, but it is not in the receipt and is not a bridge
    const { result, retention, bridge } = build({
      bridged: range(180, 200),
      ruleSees: range(0, 180),
      impressed: range(0, 20),
      dropped: [5],
    });
    expect(retention.entries.map((entry: { url: string }) => entry.url)).not.toContain(stationUrl(5));
    expect(retention.notRetained).toContainEqual({
      family: FAMILY, url: stationUrl(5), reason: 'the low-yield rule did not leave this URL out',
    });
    // the bridge builder does not excuse it either: it is not in the receipt, so it is `missing`
    expect(bridge.missing).toContainEqual({ family: FAMILY, url: stationUrl(5), reason: 'bridge file is not noindex,follow' });
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
    // an incomplete bridge receipt covers nothing, so the 20 bridges are uncovered with it: 21 in all
    expect(result.retentionEvidenceErrors.join('\n')).toContain('21 removed URL(s) have no retention evidence');
    expect(result.retentionEvidenceErrors.join('\n')).toContain(stationUrl(5));
  });

  it('(d) no receipt at all (artifact missing) refuses the retained share: the bridges alone do not cover it', () => {
    const previous = snapshot({ [SITEMAP]: range(0, 200).map(stationUrl) });
    const current = snapshot({ [SITEMAP]: range(0, 20).map(stationUrl) });
    const result = evaluateSitemapFamilyCoverage(
      previous, current, NO_DECLARATIONS, null, evidenceFor(FAMILY, range(20, 200).map(stationUrl)), null,
    );
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
    expect(result.retentionEvidenceErrors.join('\n')).toContain('for lack of a valid receipt');
  });

  it('the family is a retention family: its receipts load', () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'fuel-receipt-family-'));
    roots.push(dist);
    writeLowYieldLeftOutReceipts({ distDir: dist, family: FAMILY, leftOutPaths: [stationPath(1)] });
    expect([...loadSitemapLeftOutReceipts(path.join(dist, 'assets')).get(FAMILY)!.get('it')!]).toEqual([stationUrl(1)]);
  });
});

describe('event hubs that turn noindex,follow (K10-B)', () => {
  const roots: string[] = [];
  afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

  const HUB_FAMILY = SITEMAP_NOINDEX_HUB_RECEIPT_FAMILIES.events;
  const SITEMAP = 'sitemap-eventi.xml';
  // Invented fixtures: a comune hub per language, plus one event detail page.
  const hubPaths = { it: '/eventi/ticino/borgo-finto/', en: '/en/events/ticino/borgo-finto/', de: '/de/veranstaltungen/tessin/borgo-finto/', fr: '/fr/evenements/tessin/borgo-finto/' };
  const hubUrls = Object.values(hubPaths).map((p) => `${ORIGIN}${p}`);
  const detailUrl = `${ORIGIN}/eventi/ticino/borgo-finto/festa-inventata/`;
  const keep = `${ORIGIN}/eventi/ticino/citta-finta/`;
  const hubHtml = (url: string, robots = 'noindex,follow', canonical = url) =>
    `<!doctype html><html><head><meta name="robots" content="${robots}"><link rel="canonical" href="${canonical}"></head><body>hub</body></html>`;

  function distWith(files: Record<string, string>): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-retention-'));
    roots.push(root);
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(root, name, 'index.html');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, contents);
    }
    return root;
  }
  const route = (url: string) => new URL(url).pathname.replace(/^\/+|\/+$/gu, '');

  /** The plugin's own writer, for the hub receipt (and the low-yield one when given). */
  function writeReceipts(root: string, hubs: string[], lowYield: string[] = []) {
    writeLowYieldLeftOutReceipts({ distDir: root, family: HUB_FAMILY, leftOutPaths: hubs.map((u) => new URL(u).pathname) });
    writeLowYieldLeftOutReceipts({ distDir: root, family: 'events', leftOutPaths: lowYield.map((u) => new URL(u).pathname) });
    return path.join(root, 'assets');
  }

  function run(root: string, removed: string[]) {
    const previous = snapshot({ [SITEMAP]: [keep, ...removed] });
    const current = snapshot({ [SITEMAP]: [keep] });
    const leftOutDir = path.join(root, 'assets');
    const retention = buildSitemapFamilyRetentionEvidence({ previousSnapshot: previous, currentSnapshot: current, distDir: root, leftOutDir });
    const leftOut = loadSitemapLeftOutReceipts(leftOutDir);
    return { retention, result: evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, null, retention, leftOut) };
  }

  it('a hub that lost its last event gets a receipt entry in every language and the gate covers it (notRetained = 0)', () => {
    const root = distWith({ ...Object.fromEntries(hubUrls.map((u) => [route(u), hubHtml(u)])) });
    writeReceipts(root, hubUrls);
    const { retention, result } = run(root, hubUrls);
    expect(retention.notRetained).toEqual([]);
    expect(retention.entries).toHaveLength(4);
    expect(retention.entries[0]).toMatchObject({
      family: 'events', robots: 'noindex,follow', canonicalSelf: true, reason: SITEMAP_FAMILY_NOINDEX_HUB_REASON,
    });
    expect(retention.entries[0].hash).toBe(crypto.createHash('sha256').update(hubHtml(retention.entries[0].url)).digest('hex'));
    expect(result.regressions).toEqual([]);
    expect(result.retained).toHaveLength(1);
    expect(result.retained[0]).toMatchObject({ family: 'events', retainedCount: 4 });
  });

  it('the plugin writes the hub receipt with the same schema, folder and four languages', () => {
    const root = distWith({});
    writeReceipts(root, hubUrls);
    expect(sitemapLeftOutReceiptName(HUB_FAMILY, 'de')).toBe('sitemap-left-out-events-noindex-hubs-de.json');
    const receipt = JSON.parse(fs.readFileSync(path.join(root, 'assets', sitemapLeftOutReceiptName(HUB_FAMILY, 'de')), 'utf8'));
    expect(receipt).toEqual({
      schemaVersion: 1, kind: SITEMAP_LEFT_OUT_RECEIPT_KIND, complete: true, family: HUB_FAMILY, locale: 'de', urls: [`${ORIGIN}${hubPaths.de}`],
    });
    expect([...loadSitemapLeftOutReceipts(path.join(root, 'assets')).get(HUB_FAMILY)!.get('fr')!]).toEqual([`${ORIGIN}${hubPaths.fr}`]);
  });

  it('an event detail removed without a receipt stays notRetained, next to the covered hubs', () => {
    const root = distWith({
      ...Object.fromEntries(hubUrls.map((u) => [route(u), hubHtml(u)])),
      [route(detailUrl)]: hubHtml(detailUrl, 'index,follow'),
    });
    writeReceipts(root, hubUrls);
    const { retention, result } = run(root, [...hubUrls, detailUrl]);
    expect(retention.entries).toHaveLength(4);
    expect(retention.notRetained).toEqual([
      { family: 'events', url: detailUrl, reason: 'the low-yield rule did not leave this URL out' },
    ]);
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
    expect(result.retentionEvidenceErrors.join('\n')).toContain(`1 removed URL(s) have no retention evidence (first 1: ${detailUrl})`);
  });

  it('a noindex,follow detail page is not covered by the hub receipt either', () => {
    // Even if the hub receipt wrongly listed it, the entry would be backed by the hub family only;
    // the plugin never lists details there, and with no listing the builder refuses it.
    const root = distWith({ [route(detailUrl)]: hubHtml(detailUrl) });
    writeReceipts(root, []);
    const { retention, result } = run(root, [detailUrl]);
    expect(retention.entries).toEqual([]);
    expect(retention.notRetained).toHaveLength(1);
    expect(result.regressions).toHaveLength(1);
  });

  it('a hub in the receipt whose page is indexable or absent gets no hub entry', () => {
    const [it, en, de, fr] = hubUrls;
    const root = distWith({
      [route(it)]: hubHtml(it, 'index,follow'),
      [route(de)]: hubHtml(de, 'noindex,follow', `${ORIGIN}/de/altro/`),
    });
    writeReceipts(root, hubUrls);
    const { retention, result } = run(root, hubUrls);
    expect(retention.entries).toEqual([]);
    expect(retention.notRetained.map((n: { url: string }) => n.url).sort()).toEqual([...hubUrls].sort());
    expect(retention.notRetained.find((n: { url: string }) => n.url === de)?.reason).toBe('page canonical is not the page itself');
    expect(retention.notRetained.find((n: { url: string }) => n.url === en)?.reason).toBe('the low-yield rule did not leave this URL out');
    expect(fr).toBeDefined();
    expect(result.regressions).toHaveLength(1);
  });

  it('the validator refuses a hub entry the hub receipt does not back, and a hub reason on the wrong robots', () => {
    const entries = hubUrls.map((url) => ({
      family: 'events', url, path: `${route(url)}/index.html`, hash: 'c'.repeat(64),
      robots: 'noindex,follow', canonicalSelf: true, reason: SITEMAP_FAMILY_NOINDEX_HUB_REASON,
    }));
    const evidence = { schemaVersion: 1, kind: SITEMAP_FAMILY_RETENTION_EVIDENCE_KIND, complete: true, entries, notRetained: [] };
    const previous = snapshot({ [SITEMAP]: [keep, ...hubUrls] });
    const current = snapshot({ [SITEMAP]: [keep] });
    // the low-yield receipt lists them, but only the hub receipt may back a hub entry
    const lowYieldOnly = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, null, evidence, leftOutOf('events', hubUrls));
    expect(lowYieldOnly.regressions).toHaveLength(1);
    expect(lowYieldOnly.retentionEvidenceErrors.join('\n')).toContain('not backed by the left-out receipt');
    const backed = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, null, evidence, leftOutOf(HUB_FAMILY, hubUrls));
    expect(backed.regressions).toEqual([]);
    const wrong = evaluateSitemapFamilyCoverage(
      previous, current, NO_DECLARATIONS, null,
      { ...evidence, entries: entries.map((entry) => ({ ...entry, robots: 'index' })) }, leftOutOf(HUB_FAMILY, hubUrls),
    );
    expect(wrong.regressions).toHaveLength(1);
    expect(wrong.retentionEvidenceErrors.join('\n')).toContain('of a hub is not noindex,follow');
  });

  it('the hub reason is reserved for events: another family cannot use it', () => {
    const urls2 = [`${ORIGIN}/lavoro/a/`, `${ORIGIN}/lavoro/b/`];
    const evidence = {
      schemaVersion: 1, kind: SITEMAP_FAMILY_RETENTION_EVIDENCE_KIND, complete: true, notRetained: [],
      entries: urls2.map((url) => ({
        family: 'profession-cantons', url, path: `${route(url)}/index.html`, hash: 'c'.repeat(64),
        robots: 'noindex,follow', canonicalSelf: true, reason: SITEMAP_FAMILY_NOINDEX_HUB_REASON,
      })),
    };
    const previous = snapshot({ 'sitemap-profession-cantons.xml': [`${ORIGIN}/lavoro/keep/`, ...urls2] });
    const current = snapshot({ 'sitemap-profession-cantons.xml': [`${ORIGIN}/lavoro/keep/`] });
    const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, null, evidence, leftOutOf('profession-cantons', urls2));
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
  });
});

describe('upcoming event details the P1 demand gate set noindex,follow (EV)', () => {
  const roots: string[] = [];
  afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

  const DEMAND_FAMILY = SITEMAP_DEMAND_NOINDEX_RECEIPT_FAMILIES.events;
  const SITEMAP = 'sitemap-eventi.xml';
  // Invented fixtures: one gated event in the four languages, plus unrelated URLs.
  const gatedPaths = {
    it: '/eventi/zurigo/borgo-finto/serata-inventata-2027-03-20/',
    en: '/en/events/zurich/borgo-finto/serata-inventata-2027-03-20/',
    de: '/de/veranstaltungen/zurich/borgo-finto/serata-inventata-2027-03-20/',
    fr: '/fr/evenements/zurich/borgo-finto/serata-inventata-2027-03-20/',
  };
  const gated = Object.values(gatedPaths).map((p) => `${ORIGIN}${p}`);
  const keep = `${ORIGIN}/eventi/ticino/citta-finta/festa-inventata-2027-01-01/`;
  const route = (url: string) => new URL(url).pathname.replace(/^\/+|\/+$/gu, '');
  const html = (url: string, robots = 'noindex,follow', canonical = url) =>
    `<!doctype html><html><head><meta name="robots" content="${robots}"><link rel="canonical" href="${canonical}"></head><body>x</body></html>`;

  function distWith(files: Record<string, string>): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'demand-retention-'));
    roots.push(root);
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(root, name, 'index.html');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, contents);
    }
    return root;
  }

  /** The receipt as the plugin writes it: paths with their decisions. */
  function writeDemandReceipt(
    root: string,
    listed: string[],
    decision: Record<string, string | number> = { reason: SITEMAP_DEMAND_NOINDEX_DECISION_REASON, impressions: 0, windowDays: 90 },
  ) {
    const paths = listed.map((u) => new URL(u).pathname);
    writeLowYieldLeftOutReceipts({
      distDir: root, family: DEMAND_FAMILY, leftOutPaths: paths, decisions: new Map(paths.map((p) => [p, decision])),
    });
    writeLowYieldLeftOutReceipts({ distDir: root, family: 'events', leftOutPaths: [] });
    writeLowYieldLeftOutReceipts({ distDir: root, family: SITEMAP_NOINDEX_HUB_RECEIPT_FAMILIES.events, leftOutPaths: [] });
  }

  function run(root: string, removed: string[]) {
    const previous = snapshot({ [SITEMAP]: [keep, ...removed] });
    const current = snapshot({ [SITEMAP]: [keep] });
    const leftOutDir = path.join(root, 'assets');
    const retention = buildSitemapFamilyRetentionEvidence({ previousSnapshot: previous, currentSnapshot: current, distDir: root, leftOutDir });
    const leftOut = loadSitemapLeftOutReceipts(leftOutDir);
    return { retention, result: evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, null, retention, leftOut) };
  }

  it('a demand-gated detail with receipt and a conforming noindex,follow page is accepted in all four languages', () => {
    const root = distWith(Object.fromEntries(gated.map((u) => [route(u), html(u)])));
    writeDemandReceipt(root, gated);
    const { retention, result } = run(root, gated);
    expect(retention.notRetained).toEqual([]);
    expect(retention.entries).toHaveLength(4);
    expect(retention.entries[0]).toMatchObject({
      family: 'events', robots: 'noindex,follow', canonicalSelf: true, reason: SITEMAP_FAMILY_DEMAND_NOINDEX_REASON,
    });
    expect(retention.entries[0].hash).toBe(crypto.createHash('sha256').update(html(retention.entries[0].url)).digest('hex'));
    expect(result.regressions).toEqual([]);
    expect(result.retained[0]).toMatchObject({ family: 'events', retainedCount: 4 });
  });

  it('without the demand receipt the same removal is refused and stays a regression', () => {
    const root = distWith(Object.fromEntries(gated.map((u) => [route(u), html(u)])));
    writeDemandReceipt(root, []);
    const { retention, result } = run(root, gated);
    expect(retention.entries).toEqual([]);
    expect(retention.notRetained).toHaveLength(4);
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
    expect(result.retentionEvidenceErrors.join('\n')).toContain('4 removed URL(s) have no retention evidence');
  });

  it('with the receipt but an index page, a different canonical or an absent file the URL is refused', () => {
    const [it, en, de, fr] = gated;
    const root = distWith({
      [route(it)]: html(it, 'index,follow'),
      [route(en)]: html(en, 'noindex,follow', `${ORIGIN}/en/events/altro/`),
      [route(de)]: html(de),
    });
    writeDemandReceipt(root, gated);
    const { retention, result } = run(root, gated);
    expect(retention.entries.map((e: { url: string }) => e.url)).toEqual([de]);
    const reason = (u: string) => retention.notRetained.find((n: { url: string }) => n.url === u)?.reason;
    expect(reason(it)).toBe('demand-gated page is not noindex,follow');
    expect(reason(en)).toBe('page canonical is not the page itself');
    expect(reason(fr)).toBe('page file is absent from dist');
    expect(result.regressions).toHaveLength(1);
  });

  it('a receipt without the gate decision (or with impressions read) covers nothing', () => {
    const root = distWith(Object.fromEntries(gated.map((u) => [route(u), html(u)])));
    writeDemandReceipt(root, gated, { reason: 'something-else', impressions: 0, windowDays: 90 });
    expect(run(root, gated).retention.entries).toEqual([]);
    const root2 = distWith(Object.fromEntries(gated.map((u) => [route(u), html(u)])));
    writeDemandReceipt(root2, gated, { reason: SITEMAP_DEMAND_NOINDEX_DECISION_REASON, impressions: 3, windowDays: 90 });
    expect(run(root2, gated).retention.entries).toEqual([]);
  });

  it('a removed URL that is not an event keeps failing, even with a conforming noindex page', () => {
    const lavoro = [`${ORIGIN}/lavoro/a/`, `${ORIGIN}/lavoro/b/`];
    const root = distWith(Object.fromEntries(lavoro.map((u) => [route(u), html(u)])));
    writeDemandReceipt(root, lavoro);
    const previous = snapshot({ 'sitemap-profession-cantons.xml': [`${ORIGIN}/lavoro/keep/`, ...lavoro] });
    const current = snapshot({ 'sitemap-profession-cantons.xml': [`${ORIGIN}/lavoro/keep/`] });
    const leftOutDir = path.join(root, 'assets');
    const retention = buildSitemapFamilyRetentionEvidence({ previousSnapshot: previous, currentSnapshot: current, distDir: root, leftOutDir });
    expect(retention.entries).toEqual([]);
    const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, null, retention, loadSitemapLeftOutReceipts(leftOutDir));
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
  });

  it('an event URL the gate did not decide on (a thin or hub page) is not covered even with noindex,follow', () => {
    const other = `${ORIGIN}/eventi/zurigo/borgo-finto/pagina-sottile-2027-02-02/`;
    const root = distWith({ ...Object.fromEntries(gated.map((u) => [route(u), html(u)])), [route(other)]: html(other) });
    writeDemandReceipt(root, gated);
    const { retention, result } = run(root, [...gated, other]);
    expect(retention.entries).toHaveLength(4);
    expect(retention.notRetained).toEqual([
      { family: 'events', url: other, reason: 'the low-yield rule did not leave this URL out' },
    ]);
    expect(result.regressions).toHaveLength(1);
  });

  it('the validator refuses a demand entry the demand receipt does not back, and one on the wrong robots', () => {
    const entries = gated.map((url) => ({
      family: 'events', url, path: `${route(url)}/index.html`, hash: 'c'.repeat(64),
      robots: 'noindex,follow', canonicalSelf: true, reason: SITEMAP_FAMILY_DEMAND_NOINDEX_REASON,
    }));
    const evidence = { schemaVersion: 1, kind: SITEMAP_FAMILY_RETENTION_EVIDENCE_KIND, complete: true, entries, notRetained: [] };
    const previous = snapshot({ [SITEMAP]: [keep, ...gated] });
    const current = snapshot({ [SITEMAP]: [keep] });
    for (const wrongFamily of ['events', SITEMAP_NOINDEX_HUB_RECEIPT_FAMILIES.events]) {
      const refused = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, null, evidence, leftOutOf(wrongFamily, gated));
      expect(refused.regressions).toHaveLength(1);
      expect(refused.retentionEvidenceErrors.join('\n')).toContain('not backed by the left-out receipt');
    }
    expect(evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, null, evidence, leftOutOf(DEMAND_FAMILY, gated)).regressions).toEqual([]);
    const wrong = evaluateSitemapFamilyCoverage(
      previous, current, NO_DECLARATIONS, null,
      { ...evidence, entries: entries.map((entry) => ({ ...entry, robots: 'index' })) }, leftOutOf(DEMAND_FAMILY, gated),
    );
    expect(wrong.regressions).toHaveLength(1);
    expect(wrong.retentionEvidenceErrors.join('\n')).toContain('of a demand-gated detail is not noindex,follow');
  });

  it('the demand reason is reserved for events: another family cannot use it', () => {
    const urls2 = [`${ORIGIN}/lavoro/a/`, `${ORIGIN}/lavoro/b/`];
    const evidence = {
      schemaVersion: 1, kind: SITEMAP_FAMILY_RETENTION_EVIDENCE_KIND, complete: true, notRetained: [],
      entries: urls2.map((url) => ({
        family: 'profession-cantons', url, path: `${route(url)}/index.html`, hash: 'c'.repeat(64),
        robots: 'noindex,follow', canonicalSelf: true, reason: SITEMAP_FAMILY_DEMAND_NOINDEX_REASON,
      })),
    };
    const previous = snapshot({ 'sitemap-profession-cantons.xml': [`${ORIGIN}/lavoro/keep/`, ...urls2] });
    const current = snapshot({ 'sitemap-profession-cantons.xml': [`${ORIGIN}/lavoro/keep/`] });
    const result = evaluateSitemapFamilyCoverage(previous, current, NO_DECLARATIONS, null, evidence, leftOutOf('profession-cantons', urls2));
    expect(result.retained).toEqual([]);
    expect(result.regressions).toHaveLength(1);
  });

  it('the plugin writes the receipt only for details the gate refused, in four languages, with the decision', () => {
    const root = distWith({});
    const entries = [
      { canton: 'ZH', comune: 'zurich', slug: 'gated-2027-03-20' },
      { canton: 'TI', comune: 'lugano', slug: 'exempt-2027-03-21' },
    ];
    const count = writeDemandNoindexReceipts(root, entries, (entry) => entry.canton === 'TI');
    expect(count).toBe(4);
    expect(sitemapLeftOutReceiptName(DEMAND_FAMILY, 'de')).toBe('sitemap-left-out-events-demand-noindex-de.json');
    const de = JSON.parse(fs.readFileSync(path.join(root, 'assets', sitemapLeftOutReceiptName(DEMAND_FAMILY, 'de')), 'utf8'));
    expect(de).toMatchObject({ schemaVersion: 1, kind: SITEMAP_LEFT_OUT_RECEIPT_KIND, complete: true, family: DEMAND_FAMILY, locale: 'de' });
    expect(de.urls).toHaveLength(1);
    expect(de.urls[0]).toContain('gated-2027-03-20');
    expect(de.decisions[de.urls[0]]).toEqual({ reason: SITEMAP_DEMAND_NOINDEX_DECISION_REASON, impressions: 0, windowDays: 90 });
    // all gates open -> an empty, complete receipt in every language (a real statement)
    const root2 = distWith({});
    expect(writeDemandNoindexReceipts(root2, entries, () => true)).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(root2, 'assets', sitemapLeftOutReceiptName(DEMAND_FAMILY, 'fr')), 'utf8'))).toMatchObject({ complete: true, urls: [], decisions: {} });
  });
});
