import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCursor, saveCursor, mergeEventsIntoSlice, loadGenericCursor, saveGenericCursor } from '../scripts/lib/crawl-checkpoint.mjs';

describe('loadCursor / saveCursor', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crawl-checkpoint-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns 0 when no checkpoint file exists yet', () => {
    expect(loadCursor('guidle', dir)).toBe(0);
  });

  it('persists and reloads the cursor', () => {
    saveCursor('guidle', 42, '2026-07-02T00:00:00.000Z', dir);
    expect(loadCursor('guidle', dir)).toBe(42);
  });

  it('keys checkpoints independently per source', () => {
    saveCursor('guidle', 10, '2026-07-02T00:00:00.000Z', dir);
    saveCursor('myswitzerland', 20, '2026-07-02T00:00:00.000Z', dir);
    expect(loadCursor('guidle', dir)).toBe(10);
    expect(loadCursor('myswitzerland', dir)).toBe(20);
  });

  it('falls back to 0 for a malformed checkpoint file', () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'guidle.json'), 'not json', 'utf-8');
    expect(loadCursor('guidle', dir)).toBe(0);
  });

  it('falls back to 0 for a negative or non-integer nextIndex', () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'guidle.json'), JSON.stringify({ nextIndex: -1 }), 'utf-8');
    expect(loadCursor('guidle', dir)).toBe(0);
  });
});

describe('loadGenericCursor / saveGenericCursor', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crawl-checkpoint-generic-'));
    file = path.join(dir, 'nested', 'commoncrawl-cursor.json');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns the fallback when no cursor file exists yet', () => {
    const fallback = { collection: null, nextPage: 0, sweptPages: [] };
    expect(loadGenericCursor(file, fallback)).toEqual(fallback);
  });

  it('persists and reloads an arbitrary cursor shape, creating missing dirs', () => {
    const cursor = { collection: 'CC-MAIN-2026-30', nextPage: 4, sweptPages: [0, 1, 2, 3] };
    saveGenericCursor(file, cursor);
    expect(loadGenericCursor(file, null)).toEqual(cursor);
  });

  it('falls back for a malformed cursor file instead of throwing', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'not json', 'utf-8');
    const fallback = { collection: null, nextPage: 0, sweptPages: [] };
    expect(loadGenericCursor(file, fallback)).toEqual(fallback);
  });
});

describe('mergeEventsIntoSlice', () => {
  let dir: string;
  let slicePath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crawl-checkpoint-slice-'));
    slicePath = path.join(dir, 'guidle.json');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('leaves a skipped Tio detail and its route history intact', () => {
    const skipped = {
      id: 'tio-agenda:123', title: 'Mostra', startDate: '2027-02-01', endDate: '2027-02-11',
      canton: 'TI', comune: 'Lugano', crawledAt: '2026-12-27T10:00:00Z',
      previousRoutes: [{ canton: 'ticino', comune: 'lugano', slug: 'mostra-2027-02-02' }],
    };
    const base = {
      slicePath, sourceKey: 'tio-agenda', sourceName: 'Tio', goneIds: [],
      crawledAt: '2026-12-27T10:00:00Z',
    };
    mergeEventsIntoSlice({ ...base, freshEvents: [skipped] });
    mergeEventsIntoSlice({
      ...base,
      crawledAt: '2026-12-28T10:00:00Z',
      freshEvents: [{ id: 'tio-agenda:456', title: 'Concerto', startDate: '2026-12-28' }],
      detailAttemptCount: 1,
    });
    const written = JSON.parse(fs.readFileSync(slicePath, 'utf-8'));
    expect(written.events.find((event: { id: string }) => event.id === skipped.id)).toEqual(skipped);
  });

  it('writes a new slice when none exists yet', () => {
    const total = mergeEventsIntoSlice({
      slicePath,
      sourceKey: 'guidle',
      sourceName: 'Guidle',
      freshEvents: [{ id: 'guidle:a', startDate: '2099-01-01' }],
      goneIds: [],
      crawledAt: '2026-07-02T00:00:00.000Z',
    });
    expect(total).toBe(1);
    const written = JSON.parse(fs.readFileSync(slicePath, 'utf-8'));
    expect(written.events).toHaveLength(1);
    expect(written.sourceKey).toBe('guidle');
  });

  it('upserts fresh events into an existing slice without dropping untouched ones', () => {
    mergeEventsIntoSlice({
      slicePath,
      sourceKey: 'guidle',
      sourceName: 'Guidle',
      freshEvents: [
        { id: 'guidle:a', title: 'old title', startDate: '2099-01-01' },
        { id: 'guidle:b', startDate: '2099-01-01' },
      ],
      goneIds: [],
      crawledAt: '2026-07-02T00:00:00.000Z',
    });

    const total = mergeEventsIntoSlice({
      slicePath,
      sourceKey: 'guidle',
      sourceName: 'Guidle',
      freshEvents: [{ id: 'guidle:a', title: 'new title', startDate: '2099-01-01' }],
      goneIds: [],
      crawledAt: '2026-07-03T00:00:00.000Z',
    });

    expect(total).toBe(2);
    const written = JSON.parse(fs.readFileSync(slicePath, 'utf-8'));
    const byId = Object.fromEntries(written.events.map((e: any) => [e.id, e]));
    expect(byId['guidle:a'].title).toBe('new title'); // updated
    expect(byId['guidle:b']).toBeDefined(); // survived, untouched this run
  });

  it('retains ids explicitly marked gone for the permanent SEO archive', () => {
    mergeEventsIntoSlice({
      slicePath,
      sourceKey: 'guidle',
      sourceName: 'Guidle',
      freshEvents: [{ id: 'guidle:a', startDate: '2099-01-01' }],
      goneIds: [],
      crawledAt: '2026-07-02T00:00:00.000Z',
    });

    const total = mergeEventsIntoSlice({
      slicePath,
      sourceKey: 'guidle',
      sourceName: 'Guidle',
      freshEvents: [],
      goneIds: ['guidle:a'],
      crawledAt: '2026-07-03T00:00:00.000Z',
    });

    expect(total).toBe(1);
  });

  it('retains events whose last relevant date has already passed', () => {
    mergeEventsIntoSlice({
      slicePath,
      sourceKey: 'guidle',
      sourceName: 'Guidle',
      freshEvents: [
        { id: 'guidle:past', startDate: '2020-01-01' },
        { id: 'guidle:future', startDate: '2099-01-01' },
        { id: 'guidle:ongoing', startDate: '2020-01-01', endDate: '2099-01-01' },
      ],
      goneIds: [],
      crawledAt: '2026-07-02T00:00:00.000Z',
    });

    const written = JSON.parse(fs.readFileSync(slicePath, 'utf-8'));
    const ids = written.events.map((e: any) => e.id);
    expect(ids).toContain('guidle:future');
    expect(ids).toContain('guidle:ongoing');
    expect(ids).toContain('guidle:past');
  });

  it('recovers from a corrupt existing slice by starting fresh instead of crashing', () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(slicePath, 'not json', 'utf-8');

    const total = mergeEventsIntoSlice({
      slicePath,
      sourceKey: 'guidle',
      sourceName: 'Guidle',
      freshEvents: [{ id: 'guidle:a', startDate: '2099-01-01' }],
      goneIds: [],
      crawledAt: '2026-07-02T00:00:00.000Z',
    });

    expect(total).toBe(1);
  });

  it('reuses an exact previous event row for a bounded detail failure', () => {
    const previousEvents = Array.from({ length: 20 }, (_, index) => ({
      id: `guidle:${index}`,
      title: `Previous ${index}`,
      startDate: '2099-01-01',
    }));
    mergeEventsIntoSlice({
      slicePath,
      sourceKey: 'guidle',
      sourceName: 'Guidle',
      freshEvents: previousEvents,
      goneIds: [],
      crawledAt: '2026-07-02T00:00:00.000Z',
    });

    const freshEvents = previousEvents.map((event) => ({
      ...event,
      title: `Fresh ${event.id}`,
    }));
    const total = mergeEventsIntoSlice({
      slicePath,
      sourceKey: 'guidle',
      sourceName: 'Guidle',
      freshEvents,
      goneIds: [],
      crawledAt: '2026-07-03T00:00:00.000Z',
      detailFailureIds: ['guidle:3'],
      detailAttemptCount: 20,
    });

    expect(total).toBe(20);
    const written = JSON.parse(fs.readFileSync(slicePath, 'utf-8'));
    const failed = written.events.find((event: any) => event.id === 'guidle:3');
    const fresh = written.events.find((event: any) => event.id === 'guidle:4');
    expect(failed.title).toBe('Previous 3');
    expect(fresh.title).toBe('Fresh guidle:4');
  });

  it('rejects an event slice when detail failures exceed the shared bound', () => {
    const previousEvents = Array.from({ length: 20 }, (_, index) => ({
      id: `guidle:${index}`,
      title: `Previous ${index}`,
      startDate: '2099-01-01',
    }));
    mergeEventsIntoSlice({
      slicePath,
      sourceKey: 'guidle',
      sourceName: 'Guidle',
      freshEvents: previousEvents,
      goneIds: [],
      crawledAt: '2026-07-02T00:00:00.000Z',
    });

    expect(() => mergeEventsIntoSlice({
      slicePath,
      sourceKey: 'guidle',
      sourceName: 'Guidle',
      freshEvents: previousEvents,
      goneIds: [],
      crawledAt: '2026-07-03T00:00:00.000Z',
      detailFailureIds: ['guidle:0', 'guidle:1', 'guidle:2', 'guidle:3'],
      detailAttemptCount: 20,
    })).toThrow(/detail failure\/reuse policy rejected 4\/20/);
  });

  it('publishes fresh GE listing rows when optional detail enrichment exceeds the bound', () => {
    const previousEvents = Array.from({ length: 20 }, (_, index) => ({
      id: `ge-agenda:${index}`,
      title: `Previous ${index}`,
      startDate: '2099-01-01',
    }));
    mergeEventsIntoSlice({
      slicePath: path.join(dir, 'ge-agenda.json'),
      sourceKey: 'ge-agenda',
      sourceName: 'Ville de Genève Agenda',
      canton: 'GE',
      freshEvents: previousEvents,
      goneIds: [],
      crawledAt: '2026-07-02T00:00:00.000Z',
    });

    const freshEvents = previousEvents.map((event) => ({
      ...event,
      title: `Fresh ${event.id}`,
    }));
    const failed = ['ge-agenda:0', 'ge-agenda:1', 'ge-agenda:2', 'ge-agenda:3'];
    mergeEventsIntoSlice({
      slicePath: path.join(dir, 'ge-agenda.json'),
      sourceKey: 'ge-agenda',
      sourceName: 'Ville de Genève Agenda',
      canton: 'GE',
      freshEvents,
      goneIds: [],
      crawledAt: '2026-07-03T00:00:00.000Z',
      detailFailureIds: failed,
      detailAttemptCount: 20,
      detailFailureStrategy: 'source-backed-listing',
    });

    const written = JSON.parse(fs.readFileSync(path.join(dir, 'ge-agenda.json'), 'utf-8'));
    const failedRow = written.events.find((event: any) => event.id === failed[0]);
    expect(failedRow.title).toBe('Fresh ge-agenda:0');
    expect(failedRow.startDate).toBe('2099-01-01');
  });

  it('does not allow the GE listing fallback for another source', () => {
    expect(() => mergeEventsIntoSlice({
      slicePath,
      sourceKey: 'guidle',
      sourceName: 'Guidle',
      freshEvents: [{ id: 'guidle:0', title: 'Fresh', startDate: '2099-01-01' }],
      goneIds: [],
      crawledAt: '2026-07-03T00:00:00.000Z',
      detailFailureIds: ['guidle:0'],
      detailAttemptCount: 1,
      detailFailureStrategy: 'source-backed-listing',
    })).toThrow(/detail failure\/reuse policy rejected 1\/1/);
  });
});
