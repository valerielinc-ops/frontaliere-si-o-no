/** Event `<lastmod>`: only a recorded change of what the reader sees. */

import { describe, expect, it } from 'vitest';
import { stampContentChanges } from '../scripts/lib/event-content-changed.mjs';
import { buildHistoricalSitemap } from '../build-plugins/eventsSeoPagesPlugin';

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
});
