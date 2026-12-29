import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  loadRelatedSearchClusterSummary,
  mergeRelatedSearchSummaryPartials,
  parseSummaryScope,
  relatedSearchJobInventoryDigest,
} from '../build-plugins/relatedSearchClustersPlugin';

/**
 * Il summary parallelo (un processo per locale) deve ricomporsi byte per byte
 * come quello sequenziale: stesso ordine delle `entries` e degli `skippedKeys`
 * (ordine dei candidati), stesse chiavi.
 */
describe('mergeRelatedSearchSummaryPartials', () => {
  const entry = (key: string, n: number) => ({ key, keyword: `kw-${key}`, city: n % 2 ? 'Lugano' : null, matchingJobCount: n, floorFillJobCount: n, legacyCantonGroup: 'TI' });
  // candidati nell'ordine globale: it::a, en::a, it::b, de::a, en::b, fr::a, it::c
  const keys = ['it::a', 'en::a', 'it::b', 'de::a', 'en::b', 'fr::a', 'it::c'];
  const skip = new Set(['it::b', 'de::a']);

  const sequential = {
    version: 3 as const,
    candidateCount: keys.length,
    jobCount: 99,
    jobInventoryDigest: 'test-inventory',
    entries: keys.filter((k) => !skip.has(k)).map((k, i) => entry(k, i)),
    skippedKeys: keys.filter((k) => skip.has(k)),
  };
  const index = (k: string) => keys.indexOf(k);
  const partialFor = (locale: string) => ({
    version: 3 as const,
    candidateCount: keys.length,
    jobCount: 99,
    jobInventoryDigest: 'test-inventory',
    entries: sequential.entries.filter((e) => e.key.startsWith(`${locale}::`)).map((e) => ({ index: index(e.key), entry: e })),
    skipped: sequential.skippedKeys.filter((k) => k.startsWith(`${locale}::`)).map((k) => ({ index: index(k), key: k })),
  });

  it('recomposes the sequential file in any child completion order', () => {
    const forward = mergeRelatedSearchSummaryPartials(['it', 'en', 'de', 'fr'].map(partialFor));
    const reversed = mergeRelatedSearchSummaryPartials(['fr', 'de', 'en', 'it'].map(partialFor));
    expect(JSON.stringify(forward)).toBe(JSON.stringify(sequential));
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(sequential));
  });

  it('rejects missing, duplicated and out-of-range candidate indices', () => {
    const full = ['it', 'en', 'de', 'fr'].map(partialFor);
    expect(JSON.stringify(mergeRelatedSearchSummaryPartials(full))).toBe(JSON.stringify(sequential));
    // indice mancante (un candidato non coperto)
    const missing = full.map((p) => ({ ...p, entries: p.entries.slice(1) }));
    expect(() => mergeRelatedSearchSummaryPartials(missing)).toThrow(/cover/);
    // indice duplicato
    const dup = full.map((p, i) => (i === 0 ? { ...p, entries: [...p.entries, p.entries[0]] } : p));
    expect(() => mergeRelatedSearchSummaryPartials(dup)).toThrow(/more than once/);
    // indice fuori intervallo
    const out = full.map((p, i) => (i === 0 ? { ...p, entries: [{ ...p.entries[0], index: 99 }, ...p.entries.slice(1)] } : p));
    expect(() => mergeRelatedSearchSummaryPartials(out)).toThrow(/out of range/);
  });

  it('refuses partials computed on different inputs', () => {
    const a = partialFor('it');
    const b = { ...partialFor('en'), jobCount: 100 };
    expect(() => mergeRelatedSearchSummaryPartials([a, b])).toThrow(/different inputs/);
    expect(() => mergeRelatedSearchSummaryPartials([a, { ...partialFor('en'), jobInventoryDigest: 'different' }]))
      .toThrow(/different inputs/);
    expect(() => mergeRelatedSearchSummaryPartials([])).toThrow();
  });
});

describe('parseSummaryScope', () => {
  it('accepts supported locales, treats empty as unscoped and rejects anything else', () => {
    expect(parseSummaryScope(undefined)).toBeNull();
    expect(parseSummaryScope('')).toBeNull();
    expect([...(parseSummaryScope('de, it') as Set<string>)].sort()).toEqual(['de', 'it']);
    expect(() => parseSummaryScope('xx')).toThrow(/unsupported/);
    expect(() => parseSummaryScope('it,xx')).toThrow(/unsupported/);
  });
});

describe('serialized summary inventory binding', () => {
  const candidate = { locale: 'en' as const, slug: 'search-radiology-specialist-in-breast-imaging', jobCount: 1, editorialCollision: null };
  const jobs = [{ id: 'a', title: 'Radiology specialist' }, { id: 'b', title: 'Doctor' }];
  const entry = {
    key: 'en::search-radiology-specialist-in-breast-imaging', keyword: 'Radiology specialist', city: null,
    matchingJobCount: 1, floorFillJobCount: 0, floorFillMatchIndexes: [0], legacyCantonGroup: 'TI',
  };
  const summary = {
    version: 3, candidateCount: 1, jobCount: jobs.length,
    jobInventoryDigest: relatedSearchJobInventoryDigest(jobs), entries: [entry], skippedKeys: [],
  };

  function load(value: unknown, inventory = jobs, candidates = [candidate]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'related-search-summary-'));
    try {
      fs.mkdirSync(path.join(root, 'data'));
      fs.writeFileSync(path.join(root, 'data', 'related-search-clusters-summary.json'), JSON.stringify(value));
      return loadRelatedSearchClusterSummary(root, candidates, inventory);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  it('falls back to exact matching for reordered or changed jobs at the same count', () => {
    expect(load(summary)?.get(entry.key)).toEqual(entry);
    expect(load(summary, [...jobs].reverse())).toBeNull();
    expect(load(summary, [{ ...jobs[0], title: 'Unrelated role' }, jobs[1]])).toBeNull();
    expect(load({ ...summary, version: 2 })).toBeNull();
  });

  it('rejects truthy malformed indexes on any entry', () => {
    const unrelated = { ...candidate, slug: 'search-doctor' };
    const malformed = { ...entry, floorFillMatchIndexes: '0' };
    expect(load({ ...summary, entries: [{ ...malformed, key: 'en::search-doctor' }] }, jobs, [unrelated])).toBeNull();
    expect(load({ ...summary, entries: [{ ...malformed, matchingJobCount: 5 }] })).toBeNull();
    expect(load({ ...summary, entries: [malformed] })).toBeNull();
  });
});
