import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractDateInfo } from '../scripts/crawl-myswitzerland-events.mjs';
import { isPlaceholderStartTime, loadEventsDataset, withKnownStartTime } from '../scripts/lib/events-utils.mjs';

const event = { id: 'myswitzerland:1', sourceKey: 'myswitzerland', title: 'Carnevale Nebiopoli', startDate: '2027-01-20', startTime: '01:00' };

describe('event start times the source never gave', () => {
  it('drops midnight and MySwitzerland midnight-UTC placeholders, keeps real hours', () => {
    expect(isPlaceholderStartTime(event)).toBe(true);
    expect(isPlaceholderStartTime({ ...event, startDate: '2026-08-15', startTime: '02:00' })).toBe(true);
    expect(isPlaceholderStartTime({ ...event, sourceKey: 'guidle', startTime: '00:00' })).toBe(true);
    expect(isPlaceholderStartTime({ ...event, sourceKey: 'guidle' })).toBe(false);
    expect(isPlaceholderStartTime({ ...event, startDate: '2026-08-15', startTime: '01:00' })).toBe(false);
    expect(isPlaceholderStartTime({ ...event, startTime: '20:30' })).toBe(false);
    expect(withKnownStartTime(event)).not.toHaveProperty('startTime');
  });

  it('cleans the committed dataset at load', () => {
    const directory = mkdtempSync(join(tmpdir(), 'events-time-'));
    try {
      const file = join(directory, 'events.json');
      writeFileSync(file, JSON.stringify({ schemaVersion: 1, events: [event] }), 'utf8');
      expect(loadEventsDataset(file).events[0]).not.toHaveProperty('startTime');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('does not turn a date-only MySwitzerland record into a 01:00 start', () => {
    const dateOnly = extractDateInfo({ executionDates: [Date.parse('2027-01-20T00:00:00Z') / 1000] });
    expect(dateOnly?.startDate).toBe('2027-01-20');
    expect(dateOnly).not.toHaveProperty('startTime');
    expect(extractDateInfo({ executionDates: [Date.parse('2027-01-20T19:30:00Z') / 1000] })?.startTime).toBe('20:30');
  });
});

describe('organiser programme on an event page', () => {
  it('carries the programme override onto the record, keyed by event id', async () => {
    const { applyEditorialOverride, loadEditorialOverrides } = await import('../scripts/lib/event-editorial-overrides.mjs');
    const registry = loadEditorialOverrides('data/event-editorial-overrides.json');
    const carnival = applyEditorialOverride({ id: 'myswitzerland:a32899a20a2245c190e67ce0c43994af' }, registry);
    expect(carnival.programmeByLocale.it).toContain('22 gennaio');
    expect(Object.keys(carnival.programmeByLocale)).toEqual(['it', 'en', 'de', 'fr']);
    expect(carnival.programmeSourceUrl).toBe('https://www.nebiopoli.ch/programma');
  });
});
