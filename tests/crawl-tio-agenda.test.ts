import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  extractTioDetailMetadata,
  enrichEventsWithPrice,
  resolveTioDates,
  scanTioDays,
  shouldRefreshTioDetail,
  selectTioDetailUpserts,
  mergeTioEventsById,
  parseTioEventIds,
  selectTioEventsByIds,
} from '../scripts/crawl-tio-agenda.mjs';
import { eventRouteForHistory } from '../scripts/lib/events-retention.mjs';
import { mergeEventsIntoSlice } from '../scripts/lib/crawl-checkpoint.mjs';

describe('Tio targeted event refresh', () => {
  it('parses and deduplicates numeric event IDs', () => {
    expect(parseTioEventIds(['--ids', '63833, 63834,63833'])).toEqual(['63833', '63834']);
    expect(parseTioEventIds(['--days', '21'])).toEqual([]);
  });

  it('rejects malformed IDs and conflicting day-window arguments', () => {
    expect(() => parseTioEventIds(['--ids', ''])).toThrow(/numeric Tio event IDs/);
    expect(() => parseTioEventIds(['--ids', '63833,not-a-number'])).toThrow(/numeric Tio event IDs/);
    expect(() => parseTioEventIds(['--ids', '63833', '--days', '21'])).toThrow(/cannot be combined/);
  });

  it('selects only existing events and fails for IDs absent from the source slice', () => {
    const sourceEvents = [
      { id: 'tio-agenda:63833', title: 'JazzAscona meets classicAscona' },
      { id: 'tio-agenda:63834', title: 'Another event' },
    ];
    expect(selectTioEventsByIds(sourceEvents, ['63833'])).toEqual([sourceEvents[0]]);
    expect(selectTioEventsByIds(sourceEvents, ['63834', '63833'])).toEqual(sourceEvents);
    expect(() => selectTioEventsByIds(sourceEvents, ['99999'])).toThrow(/not found in the existing source slice/);
  });

  it('updates selected records in place and preserves other source-slice rows', () => {
    const sourceEvents = [
      { id: 'tio-agenda:63833', title: 'First event', startDate: '2026-11-03', comune: 'Bellinzona', canton: 'TI' },
      { id: 'tio-agenda:63834', title: 'Unrelated event', startDate: '2026-11-04', comune: 'Lugano', canton: 'TI' },
    ];
    const update = mergeTioEventsById(sourceEvents, [
      { ...sourceEvents[0], title: 'Updated first event', crawledAt: '2026-11-02T12:00:00.000Z' },
    ]);

    expect(update.events.map((event) => event.id)).toEqual(sourceEvents.map((event) => event.id));
    expect(update.events[0].title).toBe('Updated first event');
    expect(update.events[1]).toEqual(sourceEvents[1]);

    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'tio-targeted-refresh-'));
    const slicePath = path.join(tempDir, 'tio-agenda.json');
    try {
      writeFileSync(slicePath, JSON.stringify({
        schemaVersion: 1,
        sourceKey: 'tio-agenda',
        sourceName: 'Tio.ch Agenda',
        canton: 'TI',
        assembledAt: '2026-11-01T12:00:00.000Z',
        events: sourceEvents,
      }));
      mergeEventsIntoSlice({
        slicePath,
        sourceKey: 'tio-agenda',
        sourceName: 'Tio.ch Agenda',
        canton: 'TI',
        freshEvents: update.changedEvents,
        goneIds: [],
        crawledAt: '2026-11-02T12:00:00.000Z',
        detailAttemptCount: 1,
      });

      const written = JSON.parse(readFileSync(slicePath, 'utf8'));
      expect(written.events.map((event) => event.id)).toEqual(sourceEvents.map((event) => event.id));
      expect(written.events[0].title).toBe('Updated first event');
      expect(written.events[1]).toEqual(sourceEvents[1]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('keeps crawledAt for unchanged targets and refreshes it when source data changes', () => {
    const previous = {
      id: 'tio-agenda:63833',
      title: 'JazzAscona meets classicAscona',
      performer: { name: 'Elina Duni' },
      crawledAt: '2026-11-01T12:00:00.000Z',
    };
    const unchanged = mergeTioEventsById([previous], [{
      ...previous,
      crawledAt: '2026-11-02T12:00:00.000Z',
    }]);
    expect(unchanged.events[0].crawledAt).toBe(previous.crawledAt);
    expect(unchanged.changedEvents).toEqual([]);

    const changed = mergeTioEventsById([previous], [{
      ...previous,
      performer: [{ name: 'Elina Duni' }, { name: 'Rob Luft' }],
      crawledAt: '2026-11-02T12:00:00.000Z',
    }]);
    expect(changed.changedEvents).toHaveLength(1);
    expect(changed.changedEvents[0].crawledAt).toBe('2026-11-02T12:00:00.000Z');
  });

  it('extracts source-listed JazzAscona performers from a detail description', () => {
    const html = `
      <main>
        <h1>JazzAscona meets classicAscona</h1>
        <p>Una serata di incontri oltre i confini di genere musicale promette JazzAscona meets classicAscona. Il trio con la cantante albanese-svizzera Elina Duni, il chitarrista britannico Rob Luft e il flicornista svizzero Matthieu Michel è noto per il suo dialogo fluido tra jazz, folk e chanson. Incontra il Vision String Quartet di Berlino, che spesso suona a memoria e in piedi, creando una presenza scenica intensa, quasi da pop band.</p>
      </main>
    `;
    expect(extractTioDetailMetadata(html)).toEqual({
      description: 'Una serata di incontri oltre i confini di genere musicale promette JazzAscona meets classicAscona. Il trio con la cantante albanese-svizzera Elina Duni, il chitarrista britannico Rob Luft e il flicornista svizzero Matthieu Michel è noto per il suo dialogo fluido tra jazz, folk e chanson. Incontra il Vision String Quartet di Berlino, che spesso suona a memoria e in piedi, creando una presenza scenica intensa, quasi da pop band.',
      performer: [
        { name: 'Elina Duni' },
        { name: 'Rob Luft' },
        { name: 'Matthieu Michel' },
        { '@type': 'PerformingGroup', name: 'Vision String Quartet' },
      ],
    });
  });
});

describe('Tio schedule and scan', () => {
  const panel = (dates: string) => `<div class="info"><p><strong>Info Evento</strong></p><p>Per tutti</p><p>${dates}<br> dalle 20.30</p></div>`;
  const range = panel('da Sabato 30 Maggio 2026 <br> a Mercoledì 30 Dicembre 2026');
  const event = { id: 'tio-agenda:123', title: 'Mostra di prova', comune: 'Lugano', canton: 'TI', url: 'https://www.tio.ch/agenda/day/20261227/123', startDate: '2026-12-27' };

  it('reads both schedules from the Info Evento panel and rejects invalid dates', () => {
    expect(extractTioDetailMetadata(range)).toEqual({ scheduleStart: '2026-05-30', scheduleEnd: '2026-12-30' });
    expect(extractTioDetailMetadata(panel('Venerdì 15 Gennaio 2027'))).toEqual({ scheduleStart: '2027-01-15', scheduleEnd: '2027-01-15' });
    expect(extractTioDetailMetadata(panel('Lunedì 31 Febbraio 2027'))).toEqual({});
  });

  it('keeps the same route on successive scans and honors an authoritative reschedule', async () => {
    const outputs = [];
    for (const day of ['2026-12-27', '2026-12-28', '2026-12-29']) {
      const result = await enrichEventsWithPrice([{ ...event, startDate: day, crawledAt: day }], async () => range);
      expect(result[0]).toMatchObject({ startDate: '2026-05-30', endDate: '2026-12-30' });
      expect(result.detailAttemptCount).toBe(1);
      expect(result[0].recurring).toBeUndefined();
      outputs.push(eventRouteForHistory(result[0]));
    }
    expect(outputs[0]).toMatchObject({ slug: expect.stringContaining('2026-05-30') });
    expect(outputs[1]).toEqual(outputs[0]);
    expect(outputs[2]).toEqual(outputs[0]);
    const changed = await enrichEventsWithPrice([event], async () => panel('Venerdì 15 Gennaio 2027'), new Map([[event.id, event]]));
    expect(changed[0]).toMatchObject({ startDate: '2027-01-15', endDate: '2027-01-15' });
  });

  it('uses only non-stale archive dates when the panel cannot be read', () => {
    const observed = { ...event, endDate: '2026-12-29' };
    const old = { ...event, startDate: '2026-12-15', endDate: '2026-12-26' };
    expect(resolveTioDates(observed, {}, old, '2026-12-27')).toEqual({ startDate: '2026-12-15', endDate: '2026-12-29' });
    expect(resolveTioDates(observed, {}, { ...old, endDate: '2026-12-25' }, '2026-12-27')).toEqual({});
    expect(resolveTioDates(observed, extractTioDetailMetadata(range), { ...old, endDate: '2027-01-02' }, '2026-12-31'))
      .toEqual({ startDate: '2026-05-30', endDate: '2026-12-30' });
  });

  it('stops at the 60th day when days 31–60 are empty and does not request day 61', async () => {
    const requestedDays: string[] = [];
    const result = await scanTioDays(new Date('2026-12-27T00:00:00Z'), undefined, async (url) => {
      const date = new URL(url).pathname.split('/').at(-1)!;
      requestedDays.push(date);
      const eventId = new Map([['20270125', '123'], ['20270225', '456']]).get(date);
      return eventId
        ? `<div class="agenda-event"><a href="/agenda/day/${date}/${eventId}"><span class="card-title">Mostra di prova</span></a></div>`
        : '<main></main>';
    });
    expect(requestedDays).toHaveLength(60);
    expect(requestedDays.at(-1)).toBe('20270224');
    expect(requestedDays).not.toContain('20270225');
    expect(result.events.map(({ id }) => id)).toEqual(['tio-agenda:123']);
  });

  it('keeps a maximum horizon of 180 days when the empty-day stop never applies', async () => {
    const result = await scanTioDays(new Date('2026-12-27'), undefined, async () => null);
    expect(result.pagesFail).toBe(180);
  });

  it('refreshes a detail daily or weekly according to its known start date', () => {
    const previous = { ...event, startDate: '2027-02-25', crawledAt: '2026-12-26T08:00:00Z' };
    expect(shouldRefreshTioDetail(event, previous, '2026-12-27T08:00:00Z')).toBe(false);
    expect(shouldRefreshTioDetail(event, previous, '2027-01-02T08:00:00Z')).toBe(true);
    expect(shouldRefreshTioDetail(event, { ...previous, startDate: '2027-01-17' }, '2026-12-27T08:00:00Z')).toBe(true);
  });

  it('selects only a due event for detail upsert even when a skipped event has new listing dates', async () => {
    const crawledAt = '2026-12-27T08:00:00Z';
    const previous = { ...event, startDate: '2027-02-25', crawledAt: '2026-12-26T08:00:00Z' };
    const skipped = { ...previous, startDate: '2027-02-26' };
    const due = { ...event, id: 'tio-agenda:456' };
    const archive = new Map([[previous.id, previous]]);
    const detailUpserts = selectTioDetailUpserts([due, skipped], archive, crawledAt);
    const requestedUrls: string[] = [];
    const detailRows = await enrichEventsWithPrice(detailUpserts, async (url: string) => {
      requestedUrls.push(url);
      return range;
    }, archive);
    expect(requestedUrls).toEqual([due.url]);
    expect(detailRows.map(({ id }) => id)).toEqual([due.id]);
    expect(Reflect.get(detailRows, 'detailAttemptCount')).toBe(1);
  });
});
