import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadEventDescriptionRewriteCache } from '../scripts/lib/event-description-policy.mjs';
import { writeEventDescriptionRewriteCache } from '../scripts/lib/event-description-cache-parts.mjs';

const roots: string[] = [];

function fixtureRoot() {
  const root = mkdtempSync(path.join(tmpdir(), 'event-description-cache-parts-'));
  roots.push(root);
  return root;
}

function day(offset: number, todayIso = new Date().toISOString().slice(0, 10)) {
  return new Date(Date.parse(`${todayIso}T00:00:00.000Z`) + offset * 86_400_000).toISOString().slice(0, 10);
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('event description rewrite archive parts', () => {
  it('moves ended-event entries and rejection memory to yearly files and reloads them', () => {
    const root = fixtureRoot();
    const todayIso = new Date().toISOString().slice(0, 10);
    const dataDir = path.join(root, 'data');
    const cachePath = path.join(dataDir, 'events-description-rewrites.json');
    const events = [
      { id: 'guidle:past', sourceKey: 'guidle', startDate: day(-60, todayIso), endDate: day(-45, todayIso) },
      { id: 'guidle:current', sourceKey: 'guidle', startDate: day(10, todayIso) },
    ];
    const cache = {
      schemaVersion: 2,
      generatedAt: `${todayIso}T00:00:00.000Z`,
      entries: {
        'guidle:past::hash': { id: 'guidle:past', description: 'storico' },
        'guidle:current::hash': { id: 'guidle:current', description: 'attuale' },
      },
      rejections: {
        'guidle:past::rejected': { id: 'guidle:past', rejectedRuns: 1 },
        'guidle:current::rejected': { id: 'guidle:current', rejectedRuns: 2 },
      },
    };

    const result = writeEventDescriptionRewriteCache(cachePath, cache, events, { todayIso });
    const index = JSON.parse(readFileSync(cachePath, 'utf8'));
    const year = day(-45, todayIso).slice(0, 4);

    expect(result.changed).toBe(true);
    expect(index.entries).toEqual({ 'guidle:current::hash': { id: 'guidle:current', description: 'attuale' } });
    expect(index.rejections).toEqual({ 'guidle:current::rejected': { id: 'guidle:current', rejectedRuns: 2 } });
    expect(index.parts).toEqual([{ path: `events-riscritture-archivio/${year}.json` }]);
    expect(loadEventDescriptionRewriteCache(cachePath)).toMatchObject(cache);
    expect(writeEventDescriptionRewriteCache(cachePath, cache, events, { todayIso }).changed).toBe(false);
  });

  it('fails closed when an indexed rewrite archive is missing', () => {
    const root = fixtureRoot();
    const todayIso = new Date().toISOString().slice(0, 10);
    const cachePath = path.join(root, 'data', 'events-description-rewrites.json');
    const events = [{ id: 'guidle:past', startDate: day(-60, todayIso), endDate: day(-45, todayIso) }];
    const cache = { schemaVersion: 2, entries: { 'past::hash': { id: 'guidle:past' } }, rejections: {} };
    const written = writeEventDescriptionRewriteCache(cachePath, cache, events, { todayIso });
    unlinkSync(path.join(path.dirname(cachePath), written.files[0].path));

    expect(() => loadEventDescriptionRewriteCache(cachePath)).toThrow(/Missing event rewrite archive part/u);
  });

  it('resolves a duplicate left at the root after a concurrent archive move', () => {
    const root = fixtureRoot();
    const todayIso = new Date().toISOString().slice(0, 10);
    const cachePath = path.join(root, 'data', 'events-description-rewrites.json');
    const events = [{ id: 'guidle:past', startDate: day(-60, todayIso), endDate: day(-45, todayIso) }];
    const key = 'guidle:past::hash';
    const written = writeEventDescriptionRewriteCache(cachePath, {
      schemaVersion: 2,
      entries: { [key]: { id: 'guidle:past', rewrittenAt: '2026-10-01T00:00:00.000Z', description: 'archivio' } },
      rejections: { [key]: { id: 'guidle:past', rejectedRuns: 1, lastAttemptAt: '2026-10-01T00:00:00.000Z' } },
    }, events, { todayIso });
    const index = JSON.parse(readFileSync(cachePath, 'utf8'));
    index.entries[key] = { id: 'guidle:past', rewrittenAt: '2026-10-02T00:00:00.000Z', description: 'corrente' };
    index.rejections[key] = { id: 'guidle:past', rejectedRuns: 2, lastAttemptAt: '2026-10-02T00:00:00.000Z' };
    writeFileSync(cachePath, `${JSON.stringify(index)}\n`);

    expect(written.files).toHaveLength(1);
    expect(loadEventDescriptionRewriteCache(cachePath).entries[key]?.description).toBe('corrente');
    expect(loadEventDescriptionRewriteCache(cachePath).rejections[key]?.rejectedRuns).toBe(2);
  });
});
