import { mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPublicEventsDataset, EVENTS_PART_MAX_BYTES, splitEventsDataset, writeEventsDatasetParts } from '../scripts/lib/events-dataset-split.mjs';
import { loadEventsDataset } from '../scripts/lib/events-utils.mjs';

const roots: string[] = [];

function fixtureRoot() {
  const root = mkdtempSync(path.join(tmpdir(), 'events-dataset-split-'));
  roots.push(root);
  return root;
}

function day(offset: number, todayIso = new Date().toISOString().slice(0, 10)) {
  return new Date(Date.parse(`${todayIso}T00:00:00.000Z`) + offset * 86_400_000).toISOString().slice(0, 10);
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('events dataset split writer', () => {
  it('writes source/year groups and reads back every event in the original global order', () => {
    const root = fixtureRoot();
    const todayIso = new Date().toISOString().slice(0, 10);
    const events = [
      { id: 'guidle:ended', sourceKey: 'guidle', startDate: day(-45, todayIso), endDate: day(-45, todayIso), title: 'Archivio' },
      { id: 'tio-agenda:current', sourceKey: 'tio-agenda', startDate: day(2, todayIso), title: 'Attuale' },
      { id: 'guidle:ongoing', sourceKey: 'guidle', startDate: day(-60, todayIso), endDate: day(5, todayIso), title: 'Prolungato' },
      { id: 'myswitzerland:future', sourceKey: 'myswitzerland', startDate: day(90, todayIso), title: 'Futuro' },
    ];
    const dataset = { schemaVersion: 1, generatedAt: `${todayIso}T00:00:00.000Z`, totalEvents: events.length, events };
    const datasetPath = path.join(root, 'data', 'events.json');
    const { index, files } = writeEventsDatasetParts(datasetPath, dataset, { todayIso });

    expect(index.parts.map((part) => part.path)).toContain(`events-parti/archivio-${day(-45, todayIso).slice(0, 4)}.json`);
    expect(index.parts.map((part) => part.path)).toContain('events-parti/attuali-guidle.json');
    expect(loadEventsDataset(datasetPath, { normalizeStartTimes: false }).events).toEqual(events);

    const storedIds = files.flatMap((part) => JSON.parse(readFileSync(path.join(root, 'data', part.path), 'utf8')).events.map((event: { id: string }) => event.id));
    expect(storedIds.slice().sort()).toEqual(events.map((event) => event.id).sort());
    expect(new Set(storedIds).size).toBe(events.length);
  });

  it('keeps an event that started earlier but ends within the window in current and public data', () => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const ongoing = { id: 'guidle:ongoing', sourceKey: 'guidle', startDate: day(-60, todayIso), endDate: day(5, todayIso) };
    const dataset = { schemaVersion: 1, generatedAt: `${todayIso}T00:00:00.000Z`, events: [ongoing] };
    const { index } = splitEventsDataset(dataset, { todayIso });

    expect(index.parts).toEqual([
      expect.objectContaining({ path: 'events-parti/attuali-guidle.json', count: 1 }),
    ]);
    expect(createPublicEventsDataset(dataset, todayIso).events).toEqual([ongoing]);
  });

  it('fails closed when an indexed event part is missing', () => {
    const root = fixtureRoot();
    const todayIso = new Date().toISOString().slice(0, 10);
    const datasetPath = path.join(root, 'data', 'events.json');
    const result = writeEventsDatasetParts(datasetPath, {
      schemaVersion: 1,
      generatedAt: `${todayIso}T00:00:00.000Z`,
      events: [{ id: 'guidle:one', sourceKey: 'guidle', startDate: day(1, todayIso) }],
    }, { todayIso });
    const part = path.join(path.dirname(datasetPath), result.files[0].path);
    unlinkSync(part);

    expect(() => loadEventsDataset(datasetPath, { normalizeStartTimes: false })).toThrow(/Missing events part/u);
  });

  it('starts a numbered part when one current-source group exceeds 40 MB', () => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const payload = 'x'.repeat(20_100_000);
    const result = splitEventsDataset({
      schemaVersion: 1,
      generatedAt: `${todayIso}T00:00:00.000Z`,
      events: [
        { id: 'guidle:one', sourceKey: 'guidle', startDate: day(1, todayIso), description: payload },
        { id: 'guidle:two', sourceKey: 'guidle', startDate: day(2, todayIso), description: payload },
      ],
    }, { todayIso });

    expect(result.files.map((part) => part.path)).toEqual([
      'events-parti/attuali-guidle.json',
      'events-parti/attuali-guidle-2.json',
    ]);
    expect(result.files.every((part) => part.bytes <= EVENTS_PART_MAX_BYTES)).toBe(true);
    expect(result.files.every((part) => part.bytes === Buffer.byteLength(part.serialized, 'utf8'))).toBe(true);
  });
});

describe('public events window', () => {
  it('keeps the last 30 days and next 90, including events that span the boundary', () => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const events = [
      { id: 'guidle:old', startDate: day(-45, todayIso), endDate: day(-45, todayIso) },
      { id: 'guidle:recent', startDate: day(-10, todayIso), endDate: day(-10, todayIso) },
      { id: 'guidle:ongoing', startDate: day(-60, todayIso), endDate: day(5, todayIso) },
      { id: 'guidle:future', startDate: day(90, todayIso) },
      { id: 'guidle:too-far', startDate: day(100, todayIso) },
    ];
    const publicDataset = createPublicEventsDataset({ schemaVersion: 1, generatedAt: `${todayIso}T00:00:00.000Z`, events }, todayIso);

    expect(publicDataset.events.map((event) => event.id)).toEqual([
      'guidle:recent',
      'guidle:ongoing',
      'guidle:future',
    ]);
    expect(publicDataset.totalEvents).toBe(3);
    expect(publicDataset).not.toHaveProperty('parts');
  });
});
