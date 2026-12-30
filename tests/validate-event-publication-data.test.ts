import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readHeadJson, validateEventPublicationData } from '../scripts/ci/validate-event-publication-data.mjs';
import { createPublicEventsDataset } from '../scripts/lib/events-dataset-split.mjs';

const event = {
  id: 'source:1',
  title: 'Evento',
  startDate: '2026-11-15',
};

function validValues(): any {
  const dataset = {
    schemaVersion: 1,
    generatedAt: '2026-11-15T12:00:00.000Z',
    totalEvents: 1,
    events: [event],
  };
  return {
    dataset,
    publicDataset: structuredClone(dataset),
    geocodeCache: { lugano: { lat: 46.0037, lng: 8.9511 }, missing: null },
    translationCache: { evento: { en: 'Event', de: null, fr: 'Événement' } },
    imageManifest: { source_1: 'webp' },
    baselineGeocodeCache: { lugano: { lat: 46.0037, lng: 8.9511 } },
    baselineTranslationCache: { evento: { en: 'Event' } },
  };
}

describe('validate-event-publication-data', () => {
  it('accepts complete twin datasets and governed caches', () => {
    expect(validateEventPublicationData(validValues())).toEqual([]);
  });

  it('rejects malformed or truncated publication data', () => {
    const values = validValues();
    values.dataset.totalEvents = 2;
    values.publicDataset.events[0].title = '';
    values.geocodeCache = {};
    values.translationCache = { evento: { es: 'Evento' } };
    values.imageManifest = { '../unsafe': 'svg' };

    const errors = validateEventPublicationData(values);

    expect(errors).toEqual(expect.arrayContaining([
      expect.stringContaining('totalEvents'),
      expect.stringContaining('title'),
      expect.stringContaining('deve essere una copia esatta'),
      expect.stringContaining('cache troncata'),
      expect.stringContaining('locale non supportata'),
      expect.stringContaining('id immagine non sicuro'),
      expect.stringContaining('estensione immagine non supportata'),
    ]));
  });

  it('rejects a cache that replaces a baseline key without changing its size', () => {
    const values = validValues();
    values.geocodeCache = { replacement: { lat: 46.0037, lng: 8.9511 }, missing: null };
    values.translationCache = { replacement: { en: 'Replacement' } };

    const errors = validateEventPublicationData(values);

    expect(errors).toEqual(expect.arrayContaining([
      expect.stringContaining('geocode-cache.json:$: cache troncata: mancano 1 chiavi presenti su HEAD (lugano)'),
      expect.stringContaining('translation-cache.json:$: cache troncata: mancano 1 chiavi presenti su HEAD (evento)'),
    ]));
  });

  it('returns null only for a missing baseline and propagates an unreadable existing baseline', () => {
    const root = mkdtempSync(join(tmpdir(), 'validate-event-publication-data-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: root });
      execFileSync('git', ['config', 'user.email', 'tests@example.invalid'], { cwd: root });
      execFileSync('git', ['config', 'user.name', 'tests'], { cwd: root });
      mkdirSync(join(root, 'data'), { recursive: true });
      writeFileSync(join(root, 'data', 'cache.json'), '{not-json');
      execFileSync('git', ['add', 'data/cache.json'], { cwd: root });
      execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: root });

      expect(readHeadJson(root, 'data/missing.json')).toBeNull();
      expect(() => readHeadJson(root, 'data/cache.json')).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects duplicate ids and invalid calendar dates', () => {
    const values = validValues();
    values.dataset.events = [event, { ...event, startDate: '2026-02-30' }];
    values.dataset.totalEvents = 2;
    values.publicDataset = structuredClone(values.dataset);

    const errors = validateEventPublicationData(values);

    expect(errors).toEqual(expect.arrayContaining([
      expect.stringContaining('id duplicato'),
      expect.stringContaining('startDate'),
    ]));
  });

  it('rejects a public copy that lost events while the dataset is still one file', () => {
    const values = validValues();
    values.dataset.events.push({ ...event, id: 'source:2' });
    values.dataset.totalEvents = 2;
    expect(validateEventPublicationData(values)).toEqual([
      expect.stringContaining('deve essere identico a data/events.json'),
    ]);
  });

  it('accepts a windowed public projection while retaining the complete internal population', () => {
    const values = validValues();
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const day = (offset: number) => new Date(Date.parse(`${today}T00:00:00.000Z`) + offset * 86_400_000).toISOString().slice(0, 10);
    values.now = now;
    values.dataset.generatedAt = now.toISOString();
    values.dataset.events = [
      { ...event, id: 'source:past-outside', startDate: day(-50), endDate: day(-50) },
      { ...event, id: 'source:past-window', startDate: day(-10), endDate: day(-10) },
      { ...event, id: 'source:long-running', startDate: day(-60), endDate: day(10) },
      { ...event, id: 'source:future-outside', startDate: day(100), endDate: day(100) },
    ];
    values.dataset.totalEvents = values.dataset.events.length;
    values.publicDataset = createPublicEventsDataset(values.dataset, today);
    values.publicWindow = true;

    expect(validateEventPublicationData(values)).toEqual([]);
    expect(values.publicDataset.events.map((row: { id: string }) => row.id)).toEqual([
      'source:past-window',
      'source:long-running',
    ]);
  });

  it('measures the public window on the day the data was assembled, not on the day of the check', () => {
    const values = validValues();
    const now = new Date();
    const day = (offset: number) => new Date(now.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
    // A refresh assembled two days ago and carried into today's run.
    values.now = now;
    values.dataset.generatedAt = new Date(now.getTime() - 2 * 86_400_000).toISOString();
    values.dataset.events = [
      { ...event, id: 'source:first-kept-day', startDate: day(-32), endDate: day(-32) },
      { ...event, id: 'source:last-kept-day', startDate: day(88), endDate: day(88) },
      { ...event, id: 'source:next-day', startDate: day(89), endDate: day(89) },
    ];
    values.dataset.totalEvents = values.dataset.events.length;
    values.publicDataset = createPublicEventsDataset(values.dataset, day(-2));
    values.publicWindow = true;
    expect(values.publicDataset.events).toHaveLength(2);
    expect(validateEventPublicationData(values)).toEqual([]);

    // A projection cut for another day is still rejected, and so is a dataset
    // that does not say when it was assembled.
    values.publicDataset = createPublicEventsDataset(values.dataset, day(0));
    expect(validateEventPublicationData(values)).toEqual([expect.stringContaining('finestra pubblica')]);
    delete values.dataset.generatedAt;
    delete values.publicDataset.generatedAt;
    expect(validateEventPublicationData(values)).toEqual(expect.arrayContaining([expect.stringContaining('obbligatorio')]));
  });

  it('rejects a future generation timestamp', () => {
    const values = validValues();
    values.dataset.generatedAt = '2026-11-16T12:00:00.000Z';
    values.publicDataset.generatedAt = values.dataset.generatedAt;
    values.now = new Date('2026-11-15T12:00:00.000Z');

    expect(validateEventPublicationData(values)).toEqual(expect.arrayContaining([
      expect.stringContaining('timestamp nel futuro'),
    ]));
  });
});
