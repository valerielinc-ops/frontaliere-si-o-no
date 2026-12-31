import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCursor, saveCursor, mergeEventsIntoSlice, loadGenericCursor, saveGenericCursor } from '../scripts/lib/crawl-checkpoint.mjs';
import { allEndedEvents, eventRouteForHistory, keepStableStart, preserveEventHistory, publishedEventRoutes } from '../scripts/lib/events-retention.mjs';
import { upcomingEvents } from '../scripts/lib/events-utils.mjs';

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

describe('keepStableStart', () => {
  it('keeps the old start and time for a continuous multi-day event, while taking the new end', () => {
    const previous = {
      id: 'guidle:continuous',
      startDate: '2027-01-01',
      endDate: '2027-01-05',
      startTime: '09:30',
    };
    const incoming = {
      id: 'guidle:continuous',
      startDate: '2027-01-06',
      endDate: '2027-01-12',
      startTime: '20:00',
    };

    expect(keepStableStart(previous, incoming)).toEqual({
      ...incoming,
      startDate: '2027-01-01',
      startTime: '09:30',
    });
    expect(previous.startDate).toBe('2027-01-01');
    expect(incoming.startDate).toBe('2027-01-06');
  });

  it('keeps a recurring start when the new row is the first one marked recurring', () => {
    expect(keepStableStart(
      { id: 'myswitzerland:recurring', startDate: '2027-02-01', startTime: '10:00' },
      { id: 'myswitzerland:recurring', startDate: '2027-02-02', recurring: true, startTime: '11:00' },
    )).toEqual({
      id: 'myswitzerland:recurring', startDate: '2027-02-01', recurring: true, startTime: '10:00',
    });
  });

  it('drops the end hour that belonged to another start hour', () => {
    const previous = { id: 'guidle:hours', startDate: '2027-02-01', endDate: '2027-02-20', recurring: true, startTime: '10:00' };
    const incoming = { ...previous, startDate: '2027-02-03', startTime: '14:00', endTime: '16:00' };
    expect(keepStableStart(previous, incoming)).not.toHaveProperty('endTime');
    expect(keepStableStart(previous, { ...incoming, startTime: '10:00' })).toMatchObject({ startTime: '10:00', endTime: '16:00' });
  });

  it('uses the new row when any continuity condition is missing', () => {
    const previous = { id: 'guidle:bounded', startDate: '2027-03-01', endDate: '2027-03-05' };
    const differentId = { id: 'guidle:other', startDate: '2027-03-02', endDate: '2027-03-06' };
    const earlierOldStart = { ...previous, startDate: '2027-03-07', endDate: '2027-03-12' };
    const singleDay = { ...previous, endDate: undefined };
    const tooFar = { ...previous, endDate: '2027-03-04' };
    const invalidOldEnd = { ...previous, endDate: 'not-a-date' };

    expect(keepStableStart(previous, differentId)).toBe(differentId);
    const earlierIncoming = { id: previous.id, startDate: '2027-03-02', endDate: '2027-03-06' };
    expect(keepStableStart(earlierOldStart, earlierIncoming)).toBe(earlierIncoming);
    const singleDayIncoming = { id: previous.id, startDate: '2027-03-02' };
    expect(keepStableStart(singleDay, singleDayIncoming)).toBe(singleDayIncoming);
    const tooFarIncoming = { id: previous.id, startDate: '2027-03-06' };
    expect(keepStableStart(tooFar, tooFarIncoming)).toBe(tooFarIncoming);
    const invalidIncoming = { id: previous.id, startDate: '2027-03-02' };
    expect(keepStableStart(invalidOldEnd, invalidIncoming)).toBe(invalidIncoming);
  });

  it('uses the new date when the same identifier returns for the following year', () => {
    const previous = {
      id: 'guidle:annual-edition', startDate: '2026-06-01', endDate: '2026-06-07', recurring: true,
    };
    const nextEdition = {
      id: previous.id, startDate: '2027-06-01', endDate: '2027-06-07', recurring: true,
    };

    expect(keepStableStart(previous, nextEdition)).toBe(nextEdition);
  });

  it('does not attach a new time to an old date when the previous row had no time', () => {
    expect(keepStableStart(
      { id: 'guidle:no-time', startDate: '2027-04-01', endDate: '2027-04-05' },
      { id: 'guidle:no-time', startDate: '2027-04-02', endDate: '2027-04-06', startTime: '18:30' },
    )).toEqual({ id: 'guidle:no-time', startDate: '2027-04-01', endDate: '2027-04-06' });
  });

  it('preserves source times with an unpadded hour', () => {
    expect(keepStableStart(
      { id: 'guidle:unpadded-time', startDate: '2027-05-01', endDate: '2027-05-05', startTime: '9:00' },
      { id: 'guidle:unpadded-time', startDate: '2027-05-02', endDate: '2027-05-06', startTime: '20:00' },
    )).toMatchObject({ startDate: '2027-05-01', startTime: '9:00' });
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

  it('keeps the route stable while extending an event out of the archive', () => {
    const previous = {
      id: 'guidle:extended', title: 'Mostra estesa', startDate: '2027-01-01', endDate: '2027-01-05',
      startTime: '09:30', canton: 'TI', comune: 'Lugano', sourceKey: 'guidle',
    };
    mergeEventsIntoSlice({
      slicePath, sourceKey: 'guidle', sourceName: 'Guidle', freshEvents: [previous], goneIds: [],
      crawledAt: '2027-01-08T10:00:00Z',
    });

    mergeEventsIntoSlice({
      slicePath, sourceKey: 'guidle', sourceName: 'Guidle', goneIds: [],
      crawledAt: '2027-01-08T11:00:00Z',
      freshEvents: [{ ...previous, startDate: '2027-01-06', endDate: '2027-01-12', startTime: '20:00' }],
    });

    const written = JSON.parse(fs.readFileSync(slicePath, 'utf-8'));
    const merged = written.events[0];
    expect(merged).toMatchObject({ startDate: '2027-01-01', endDate: '2027-01-12', startTime: '09:30' });
    expect(eventRouteForHistory(merged).slug).toBe('mostra-estesa-2027-01-01');
    expect(merged.previousRoutes).toBeUndefined();
    expect(upcomingEvents(written.events, '2027-01-08')).toEqual([merged]);
    expect(allEndedEvents(written.events, '2027-01-08')).toEqual([]);
    expect(publishedEventRoutes(written.events, '2027-01-08').get(merged.id)?.slug)
      .toBe('mostra-estesa-2027-01-01');
  });

  it('uses the new date and records the old route when a one-day event moves', () => {
    const previous = {
      id: 'guidle:moved', title: 'Concerto spostato', startDate: '2027-02-01',
      canton: 'TI', comune: 'Lugano', sourceKey: 'guidle',
    };
    mergeEventsIntoSlice({
      slicePath, sourceKey: 'guidle', sourceName: 'Guidle', freshEvents: [previous], goneIds: [],
      crawledAt: '2027-01-20T10:00:00Z',
    });
    mergeEventsIntoSlice({
      slicePath, sourceKey: 'guidle', sourceName: 'Guidle', goneIds: [],
      crawledAt: '2027-01-21T10:00:00Z',
      freshEvents: [{ ...previous, startDate: '2027-02-02' }],
    });

    const merged = JSON.parse(fs.readFileSync(slicePath, 'utf-8')).events[0];
    expect(merged.startDate).toBe('2027-02-02');
    expect(merged.previousRoutes).toEqual([
      { canton: 'TI', comune: 'Lugano', slug: 'concerto-spostato-2027-02-01' },
    ]);
    expect(eventRouteForHistory(merged).slug).toBe('concerto-spostato-2027-02-02');
  });

  it('does not record an unchanged collision-resolved route as previous', () => {
    const shared = {
      title: 'Evento con titolo ripetuto', startDate: '2027-05-01', endDate: '2027-05-02',
      canton: 'TI', comune: 'Lugano', sourceKey: 'guidle',
    };
    const rows = [
      { ...shared, id: 'guidle:collision-a' },
      { ...shared, id: 'guidle:collision-b' },
    ];
    mergeEventsIntoSlice({
      slicePath, sourceKey: 'guidle', sourceName: 'Guidle', freshEvents: rows, goneIds: [],
      crawledAt: '2027-04-20T10:00:00Z',
    });
    mergeEventsIntoSlice({
      slicePath, sourceKey: 'guidle', sourceName: 'Guidle', freshEvents: rows, goneIds: [],
      crawledAt: '2027-04-21T10:00:00Z',
    });

    const written = JSON.parse(fs.readFileSync(slicePath, 'utf-8'));
    const collision = written.events.find((event: { id: string }) => event.id === 'guidle:collision-b');
    expect(publishedEventRoutes(written.events, '2027-04-21').get(collision.id)?.slug)
      .toBe('evento-con-titolo-ripetuto-2027-05-01-2');
    expect(collision.previousRoutes).toBeUndefined();

    const publishedRoute = publishedEventRoutes(written.events, '2027-04-21').get(collision.id)!;
    const priorWithPublishedRoute = {
      ...collision,
      __historySlug: publishedRoute.slug,
      __historyCanton: publishedRoute.canton,
      __historyComune: publishedRoute.comune,
    };
    expect(preserveEventHistory({ ...collision }, [priorWithPublishedRoute], publishedRoute).previousRoutes)
      .toBeUndefined();
    const movedEvent = { ...collision, startDate: '2027-05-03' };
    const moved = preserveEventHistory(movedEvent, [priorWithPublishedRoute], eventRouteForHistory(movedEvent));
    expect(moved.previousRoutes).toEqual([
      { canton: 'TI', comune: 'Lugano', slug: 'evento-con-titolo-ripetuto-2027-05-01-2' },
    ]);
  });

  it('records a collision-resolved route only when a sibling move changes the assigned URL', () => {
    const shared = {
      title: 'Due edizioni vicine', startDate: '2027-06-01', canton: 'TI', comune: 'Lugano', sourceKey: 'guidle',
    };
    const oneDay = { ...shared, id: 'guidle:edition-a' };
    const multiDay = { ...shared, id: 'guidle:edition-b', endDate: '2027-06-02' };
    mergeEventsIntoSlice({
      slicePath, sourceKey: 'guidle', sourceName: 'Guidle', freshEvents: [oneDay, multiDay], goneIds: [],
      crawledAt: '2027-05-20T10:00:00Z',
    });
    mergeEventsIntoSlice({
      slicePath, sourceKey: 'guidle', sourceName: 'Guidle', goneIds: [],
      crawledAt: '2027-05-21T10:00:00Z',
      freshEvents: [{ ...oneDay, startDate: '2027-06-03' }, multiDay],
    });

    const written = JSON.parse(fs.readFileSync(slicePath, 'utf-8'));
    const movedSibling = written.events.find((event: { id: string }) => event.id === multiDay.id);
    expect(publishedEventRoutes(written.events, '2027-05-21').get(movedSibling.id)?.slug)
      .toBe('due-edizioni-vicine-2027-06-01');
    expect(movedSibling.previousRoutes).toEqual([
      { canton: 'TI', comune: 'Lugano', slug: 'due-edizioni-vicine-2027-06-01-2' },
    ]);
  });

  it('keeps MySwitzerland start dates unchanged when the fresh Algolia dates match', () => {
    const previous = {
      id: 'myswitzerland:stable', title: 'Mostra svizzera', startDate: '2027-03-01', endDate: '2027-03-05',
      startTime: '10:00', sourceKey: 'myswitzerland', canton: 'BE', comune: 'Berna',
      previousRoutes: [{ canton: 'BE', comune: 'Berna', slug: 'mostra-precedente-2027-02-20' }],
    };
    mergeEventsIntoSlice({
      slicePath, sourceKey: 'myswitzerland', sourceName: 'MySwitzerland', freshEvents: [previous], goneIds: [],
      crawledAt: '2027-02-25T10:00:00Z',
    });
    mergeEventsIntoSlice({
      slicePath, sourceKey: 'myswitzerland', sourceName: 'MySwitzerland', goneIds: [],
      crawledAt: '2027-02-26T10:00:00Z',
      freshEvents: [{ ...previous, endDate: '2027-03-07' }],
    });

    const merged = JSON.parse(fs.readFileSync(slicePath, 'utf-8')).events[0];
    expect(merged).toMatchObject({ startDate: '2027-03-01', endDate: '2027-03-07', startTime: '10:00' });
    expect(merged.previousRoutes).toEqual(previous.previousRoutes);
    expect(eventRouteForHistory(merged).slug).toBe('mostra-svizzera-2027-03-01');
  });

  it('uses the explicit Tio schedule date instead of keeping a prior date', () => {
    const previous = {
      id: 'tio-agenda:scheduled', title: 'Fiera in programma', startDate: '2027-04-01', endDate: '2027-04-10',
      canton: 'TI', comune: 'Bellinzona', sourceKey: 'tio-agenda',
    };
    mergeEventsIntoSlice({
      slicePath, sourceKey: 'tio-agenda', sourceName: 'Tio', freshEvents: [previous], goneIds: [],
      crawledAt: '2027-03-20T10:00:00Z',
    });
    mergeEventsIntoSlice({
      slicePath, sourceKey: 'tio-agenda', sourceName: 'Tio', goneIds: [],
      crawledAt: '2027-03-21T10:00:00Z',
      freshEvents: [{ ...previous, startDate: '2027-04-05', endDate: '2027-04-12' }],
    });

    const merged = JSON.parse(fs.readFileSync(slicePath, 'utf-8')).events[0];
    expect(merged.startDate).toBe('2027-04-05');
    expect(merged.previousRoutes).toEqual([
      { canton: 'TI', comune: 'Bellinzona', slug: 'fiera-in-programma-2027-04-01' },
    ]);
    expect(eventRouteForHistory(merged).slug).toBe('fiera-in-programma-2027-04-05');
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
