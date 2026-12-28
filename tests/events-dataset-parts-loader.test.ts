import { linkSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadEventsDataset } from '../scripts/lib/events-utils.mjs';

const roots: string[] = [];

function makeRoot() {
  const root = mkdtempSync(path.join(tmpdir(), 'events-parts-loader-'));
  roots.push(root);
  return root;
}

function writeJson(root: string, relativePath: string, value: unknown) {
  const file = path.join(root, relativePath);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value)}\n`, 'utf8');
  return file;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('loadEventsDataset parts compatibility', () => {
  it('keeps a missing monolithic input optional for fixture roots', () => {
    expect(loadEventsDataset(makeRoot())).toEqual({ schemaVersion: 1, generatedAt: null, events: [] });
  });

  it('reads monolithic datasets from file paths and preserves metadata and order', () => {
    const root = makeRoot();
    const file = writeJson(root, 'data/events.json', {
      schemaVersion: 1,
      generatedAt: '2026-12-28T00:00:00.000Z',
      totalEvents: 2,
      events: [{ id: 'first' }, { id: 'second' }],
    });

    expect(loadEventsDataset(file, { normalizeStartTimes: false })).toEqual({
      schemaVersion: 1,
      generatedAt: '2026-12-28T00:00:00.000Z',
      totalEvents: 2,
      events: [{ id: 'first' }, { id: 'second' }],
    });
  });

  it('expands ordered parts into the same complete dataset shape', () => {
    const root = makeRoot();
    writeJson(root, 'data/events-parti/part-001.json', {
      schemaVersion: 1,
      events: [{ id: 'first' }],
    });
    writeJson(root, 'data/events-parti/part-002.json', {
      schemaVersion: 1,
      events: [{ id: 'second' }],
    });
    writeJson(root, 'data/events.json', {
      schemaVersion: 1,
      generatedAt: '2026-12-28T00:00:00.000Z',
      totalEvents: 2,
      parts: [
        { path: 'events-parti/part-002.json', count: 1 },
        { path: 'events-parti/part-001.json', count: 1 },
      ],
    });

    const expected = {
      schemaVersion: 1,
      generatedAt: '2026-12-28T00:00:00.000Z',
      totalEvents: 2,
      events: [{ id: 'second' }, { id: 'first' }],
    };
    expect(loadEventsDataset(root)).toEqual(expected);
    expect(loadEventsDataset(path.join(root, 'data/events.json'))).toEqual(expected);
  });

  it('fails when a referenced part is missing or its declared count differs', () => {
    const root = makeRoot();
    writeJson(root, 'data/events.json', {
      totalEvents: 1,
      parts: [{ path: 'events-parti/missing.json', count: 1 }],
    });
    expect(() => loadEventsDataset(root)).toThrow(/Missing events part/u);

    writeJson(root, 'data/events-parti/part.json', { schemaVersion: 1, events: [{ id: 'event' }] });
    writeJson(root, 'data/events.json', {
      totalEvents: 2,
      parts: [{ path: 'events-parti/part.json', count: 2 }],
    });
    expect(() => loadEventsDataset(root)).toThrow(/count 2 does not match events.length 1/u);
  });

  it('fails on unsafe paths and malformed part JSON', () => {
    const root = makeRoot();
    const datasetPath = path.join(root, 'data/events.json');
    mkdirSync(path.dirname(datasetPath), { recursive: true });
    writeFileSync(datasetPath, 'null\n', 'utf8');
    expect(() => loadEventsDataset(root)).toThrow(/expected a JSON object/u);

    writeJson(root, 'data/events.json', {
      totalEvents: 0,
      parts: [{ path: 'events-parti/../outside.json', count: 0 }],
    });
    expect(() => loadEventsDataset(root)).toThrow(/must stay under data\/events-parti/u);

    const partFile = path.join(root, 'data/events-parti/broken.json');
    mkdirSync(path.dirname(partFile), { recursive: true });
    writeFileSync(partFile, '{bad json', 'utf8');
    writeJson(root, 'data/events.json', {
      totalEvents: 0,
      parts: [{ path: 'events-parti/broken.json', count: 0 }],
    });
    expect(() => loadEventsDataset(root)).toThrow(/Invalid events part JSON/u);

    writeJson(root, 'data/events-parti/part.json', { schemaVersion: 1, events: [{ id: 'event' }] });
    const aliasPath = path.join(root, 'data/events-parti/alias.json');
    linkSync(path.join(root, 'data/events-parti/part.json'), aliasPath);
    symlinkSync('part.json', path.join(root, 'data/events-parti/symlink.json'));
    writeJson(root, 'data/events.json', {
      totalEvents: 2,
      parts: [
        { path: 'events-parti/part.json', count: 1 },
        { path: 'events-parti/alias.json', count: 1 },
      ],
    });
    expect(() => loadEventsDataset(root)).toThrow(/Duplicate physical events part/u);
    writeJson(root, 'data/events.json', {
      totalEvents: 1,
      parts: [{ path: 'events-parti/symlink.json', count: 1 }],
    });
    expect(() => loadEventsDataset(root)).toThrow(/must not contain symlinks/u);
  });
});
