/** Event `<lastmod>`: only a recorded change of what the reader sees. */

import { describe, expect, it } from 'vitest';
import { stampContentChanges } from '../scripts/lib/event-content-changed.mjs';
import { buildHistoricalSitemap, eventPageChangedAt } from '../build-plugins/eventsSeoPagesPlugin';

const event = { id: 'a', title: 'Sagra', startDate: '2026-10-03', comune: 'Lugano', canton: 'TI' };

describe('stampContentChanges', () => {
  it('stamps a new event and a changed one, and keeps the earlier stamp of an unchanged one', () => {
    const [fresh] = stampContentChanges([{ ...event, id: 'b' }], [event], '2026-12-23');
    expect(fresh.contentChangedAt).toBe('2026-12-23');
    const [moved] = stampContentChanges([{ ...event, startDate: '2026-10-04' }], [{ ...event, contentChangedAt: '2026-11-01' }], '2026-12-23');
    expect(moved.contentChangedAt).toBe('2026-12-23');
    const [same] = stampContentChanges([event], [{ ...event, contentChangedAt: '2026-11-01' }], '2026-12-23');
    expect(same.contentChangedAt).toBe('2026-11-01');
  });

  it('stamps an event whose real dates or end time the source now states', () => {
    for (const news of [{ endTime: '22:00' }, { occurrenceDates: ['2027-01-09', '2027-01-16'] }]) {
      const [enriched] = stampContentChanges([{ ...event, ...news }], [event], '2026-12-23');
      expect(enriched.contentChangedAt).toBe('2026-12-23');
    }
  });

  it('does not take a passing day for a change of a repeated event', () => {
    const weekly = Array.from({ length: 12 }, (_, week) => new Date(Date.UTC(2026, 9, 3 + week * 7)).toISOString().slice(0, 10));
    const stamp = (before: string[] | undefined, after: string[] | undefined, today: string) => stampContentChanges(
      [{ ...event, occurrenceDates: after }],
      [{ ...event, occurrenceDates: before, contentChangedAt: '2026-09-01' }],
      today,
    )[0].contentChangedAt;

    // 3 October is over: a short list loses it, a full one also gains the next day.
    expect(stamp(weekly.slice(0, 3), weekly.slice(1, 3), '2026-10-04')).toBe('2026-09-01');
    expect(stamp(weekly.slice(0, 10), weekly.slice(1, 11), '2026-10-04')).toBe('2026-09-01');
    expect(stamp(weekly.slice(0, 1), undefined, '2026-10-04')).toBe('2026-09-01');
    // A day cancelled, moved or added by the source is a change.
    expect(stamp(weekly.slice(0, 3), [weekly[2]], '2026-10-04')).toBe('2026-10-04');
    expect(stamp(weekly.slice(0, 10), [...weekly.slice(1, 9), '2026-12-06'], '2026-10-04')).toBe('2026-10-04');
    expect(stamp(weekly.slice(0, 3), weekly.slice(1, 4), '2026-10-04')).toBe('2026-10-04');
    expect(stamp(weekly.slice(0, 10), weekly.slice(10), '2026-12-10')).toBe('2026-12-10');
  });

  it('invents no date for an event published before the stamp, nor on an empty dataset', () => {
    const [known] = stampContentChanges([{ ...event, crawledAt: '2026-12-23T10:00:00Z' }], [{ ...event, crawledAt: '2026-12-22T10:00:00Z' }], '2026-12-23');
    expect(known).not.toHaveProperty('contentChangedAt');
    expect(stampContentChanges([event], [], '2026-12-23')[0]).not.toHaveProperty('contentChangedAt');
  });
});

describe('event sitemap lastmod', () => {
  const entry = { canton: 'TI', comune: 'lugano', slug: 'sagra-2026-10-03' };

  it('is the recorded change on each of the four urls', () => {
    const xml = buildHistoricalSitemap([{ ...entry, event: { startDate: '2026-10-03', contentChangedAt: '2026-11-01' } }]);
    expect(xml.match(/<lastmod>2026-11-01<\/lastmod>/g)).toHaveLength(4);
  });

  it('stays absent without one, whatever the event date', () => {
    expect(buildHistoricalSitemap([{ ...entry, event: { startDate: '2026-10-03' } }])).not.toContain('<lastmod>');
  });

  it('is the day the Event markup came back, only for repeated events still to come', () => {
    const page = { ...event, url: 'https://example.com/sagra', sourceKey: 'tio-agenda', sourceName: 'Tio.ch Agenda' };
    const changedAt = (over: object) => eventPageChangedAt({ ...page, ...over } as never, false, '2027-01-02');

    const series = { recurring: true, sourceKey: 'guidle', startDate: '2027-01-05', endDate: '2027-02-05' };

    expect(changedAt(series)).toBe('2026-12-31');
    // Without a real date, or a place, it has no markup: nothing changed.
    expect(changedAt({ ...series, sourceKey: 'myswitzerland' })).toBeUndefined();
    expect(changedAt({ ...series, comune: undefined })).toBeUndefined();
    // A single date still to come never lost it.
    expect(changedAt({ startDate: '2027-01-05' })).toBeUndefined();
    // An ended event got it back, but its page keeps the date it had.
    expect(changedAt({})).toBeUndefined();
    expect(changedAt({ contentChangedAt: '2026-11-01' })).toBe('2026-11-01');
    expect(changedAt({ recurring: true, startDate: '2026-12-01', endDate: '2026-12-03', occurrenceDates: ['2026-12-01', '2026-12-02', '2026-12-03'] })).toBeUndefined();
    // A later recorded change wins.
    expect(changedAt({ ...series, contentChangedAt: '2027-01-01' })).toBe('2027-01-01');
  });
});
