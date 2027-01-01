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

const scanStart = new Date('2026-12-27T00:00:00Z');
const compactDayAt = (dayNumber: number) => new Date(
  scanStart.getTime() + (dayNumber - 1) * 86400000,
).toISOString().slice(0, 10).replace(/-/g, '');
const dayUrlAt = (dayNumber: number) => `https://www.tio.ch/agenda/day/${compactDayAt(dayNumber)}`;
const emptyAgendaFixture = readFileSync(
  new URL('./fixtures/tio-agenda-empty-day.html', import.meta.url),
  'utf8',
);
const emptyAgendaDayAt = (dayNumber: number) => emptyAgendaFixture
  .replaceAll('{{PREVIOUS}}', compactDayAt(dayNumber - 1))
  .replaceAll('{{CURRENT}}', compactDayAt(dayNumber))
  .replaceAll('{{NEXT}}', compactDayAt(dayNumber + 1));
const zeroCardAgendaDayAt = (dayNumber: number) => emptyAgendaDayAt(dayNumber)
  .replace(/<div class="agenda-event">[\s\S]*?<\/div>\s*/g, '');
const dayEvent = (dayNumber: number, id: number) => zeroCardAgendaDayAt(dayNumber).replace(
  '    </div>\n  </body>',
  `      <div class="agenda-event"><a href="/agenda/day/${compactDayAt(dayNumber)}/${id}">`
    + `<span class="card-title">Evento di prova ${id}</span></a></div>\n    </div>\n  </body>`,
);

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

// 180 day pages through the real DOM parser take about 15 s on a busy runner.
const LONG_SCAN_TIMEOUT_MS = 60_000;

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

  it('reads day 61 after the 60-day minimum and stops after 30 later empty pages', async () => {
    const requestedUrls: string[] = [];
    const result = await scanTioDays(scanStart, 180, async (url) => {
      requestedUrls.push(url);
      const dayNumber = requestedUrls.length;
      if (dayNumber === 30 || dayNumber === 61) return dayEvent(dayNumber, dayNumber);
      return emptyAgendaDayAt(dayNumber);
    });

    expect(requestedUrls).toHaveLength(91);
    expect(requestedUrls[60]).toBe(dayUrlAt(61));
    expect(result.pagesOk).toBe(91);
    expect(result.pagesFail).toBe(0);
    expect(result.pagesUnknown).toBe(0);
    expect(result.events.map(({ startDate }) => startDate)).toEqual([
      `${compactDayAt(30).slice(0, 4)}-${compactDayAt(30).slice(4, 6)}-${compactDayAt(30).slice(6)}`,
      `${compactDayAt(61).slice(0, 4)}-${compactDayAt(61).slice(4, 6)}-${compactDayAt(61).slice(6)}`,
    ]);
  });

  it('counts a zero-card agenda as empty when both observed day markers match', async () => {
    const requestedUrls: string[] = [];
    const result = await scanTioDays(scanStart, 180, async (url) => {
      requestedUrls.push(url);
      return zeroCardAgendaDayAt(requestedUrls.length);
    });

    expect(requestedUrls).toHaveLength(90);
    expect(result.pagesOk).toBe(90);
    expect(result.pagesFail).toBe(0);
    expect(result.pagesUnknown).toBe(0);
    expect(result.events).toEqual([]);
  });

  it('keeps a zero-card agenda unknown when its day markers are absent or wrong', async () => {
    const invalidMarker = [
      (html: string, dayNumber: number) => html.replaceAll(
        `https://www.tio.ch/agenda/day/${compactDayAt(dayNumber)}`,
        `https://www.tio.ch/agenda/day/${compactDayAt(dayNumber + 1)}`,
      ),
      (html: string, _dayNumber: number) => html
        .replace(/<link rel="canonical"[^>]*\/>\s*/, '')
        .replace(/<meta property="og:url"[^>]*\/>\s*/, ''),
    ];

    for (const removeOrChangeMarker of invalidMarker) {
      const requestedUrls: string[] = [];
      const result = await scanTioDays(scanStart, 180, async (url) => {
        requestedUrls.push(url);
        const dayNumber = requestedUrls.length;
        const html = zeroCardAgendaDayAt(dayNumber);
        return dayNumber === 75 ? removeOrChangeMarker(html, dayNumber) : html;
      });

      expect(requestedUrls).toHaveLength(105);
      expect(result.pagesOk).toBe(105);
      expect(result.pagesFail).toBe(0);
      expect(result.pagesUnknown).toBe(1);
      expect(result.events).toEqual([]);
    }
  });

  it('does not trust a page that mixes parsed and unparsed event cards', async () => {
    const requestedUrls: string[] = [];
    const result = await scanTioDays(scanStart, 180, async (url) => {
      requestedUrls.push(url);
      const dayNumber = requestedUrls.length;
      if (dayNumber === 75) {
        const malformed = `<div class="agenda-event"><a href="/agenda/day/${compactDayAt(dayNumber)}/999"></a></div>`;
        return dayEvent(dayNumber, dayNumber).replace(
          '    </div>\n  </body>',
          `      ${malformed}\n    </div>\n  </body>`,
        );
      }
      if (dayNumber === 100) return dayEvent(dayNumber, dayNumber);
      return emptyAgendaDayAt(dayNumber);
    });

    expect(requestedUrls).toHaveLength(130);
    expect(result.pagesOk).toBe(130);
    expect(result.pagesFail).toBe(0);
    expect(result.pagesUnknown).toBe(1);
    expect(result.events.map(({ id }) => id)).toEqual(['tio-agenda:100']);
  });

  it('honors a requested horizon shorter than the 60-day cutoff minimum', async () => {
    const requestedUrls: string[] = [];
    const result = await scanTioDays(scanStart, 59, async (url) => {
      requestedUrls.push(url);
      return zeroCardAgendaDayAt(requestedUrls.length);
    });

    expect(requestedUrls).toHaveLength(59);
    expect(result.pagesOk).toBe(59);
    expect(result.pagesUnknown).toBe(0);
  });

  it('does not count failed day pages as empty when deciding the cutoff', async () => {
    const requestedUrls: string[] = [];
    const result = await scanTioDays(scanStart, 180, async (url) => {
      requestedUrls.push(url);
      const dayNumber = requestedUrls.length;
      if (dayNumber === 75) return null;
      if (dayNumber === 100) return dayEvent(dayNumber, dayNumber);
      return emptyAgendaDayAt(dayNumber);
    });

    expect(requestedUrls).toHaveLength(130);
    expect(result.pagesOk).toBe(129);
    expect(result.pagesFail).toBe(1);
    expect(result.pagesUnknown).toBe(0);
    expect(result.events).toMatchObject([{
      id: 'tio-agenda:100',
      startDate: `${compactDayAt(100).slice(0, 4)}-${compactDayAt(100).slice(4, 6)}-${compactDayAt(100).slice(6)}`,
    }]);
  });

  it('does not treat maintenance or an unparsed event card as a confirmed empty day', async () => {
    const unknownPage = (dayNumber: number, kind: 'maintenance' | 'unparsed-card') => {
      if (kind === 'maintenance') {
        return '<html><head><title>Manutenzione</title></head><body></body></html>';
      }
      const compact = compactDayAt(dayNumber);
      return emptyAgendaDayAt(dayNumber)
        .replace(`href="/agenda/day/${compact}"`, `href="/agenda/day/${compact}/999"`)
        .replace('>Requested day</a>', '></a>');
    };

    for (const kind of ['maintenance', 'unparsed-card'] as const) {
      const requestedUrls: string[] = [];
      const result = await scanTioDays(scanStart, 180, async (url) => {
        requestedUrls.push(url);
        const dayNumber = requestedUrls.length;
        if (dayNumber === 75) return unknownPage(dayNumber, kind);
        if (dayNumber === 100) return dayEvent(dayNumber, dayNumber);
        return emptyAgendaDayAt(dayNumber);
      });

      expect(requestedUrls).toHaveLength(130);
      expect(result.pagesOk).toBe(130);
      expect(result.pagesFail).toBe(0);
      expect(result.pagesUnknown).toBe(1);
      expect(result.events).toMatchObject([{
        id: 'tio-agenda:100',
        startDate: `${compactDayAt(100).slice(0, 4)}-${compactDayAt(100).slice(4, 6)}-${compactDayAt(100).slice(6)}`,
      }]);
    }
  });

  it('does not complete rate-limited days and starts a retry from day one', async () => {
    for (const status of [403, 429]) {
      const failedAttemptUrls: string[] = [];
      await expect(scanTioDays(scanStart, 180, async (url) => {
        failedAttemptUrls.push(url);
        if (failedAttemptUrls.length === 75) {
          throw new Error(`Tio denied the crawl (HTTP ${status})`);
        }
        return emptyAgendaDayAt(failedAttemptUrls.length);
      })).rejects.toThrow(`HTTP ${status}`);
      expect(failedAttemptUrls).toHaveLength(75);

      const retryUrls: string[] = [];
      const retry = await scanTioDays(scanStart, 180, async (url) => {
        retryUrls.push(url);
        return emptyAgendaDayAt(retryUrls.length);
      });
      expect(retryUrls[0]).toBe(dayUrlAt(1));
      expect(retryUrls).toHaveLength(90);
      expect(retry.pagesOk).toBe(90);
      expect(retry.pagesFail).toBe(0);
      expect(retry.pagesUnknown).toBe(0);
    }
  }, LONG_SCAN_TIMEOUT_MS);

  it('caps a requested horizon at 180 days', async () => {
    const requestedUrls: string[] = [];
    const result = await scanTioDays(scanStart, 181, async (url) => {
      requestedUrls.push(url);
      return dayEvent(requestedUrls.length, requestedUrls.length);
    });

    expect(requestedUrls).toHaveLength(180);
    expect(requestedUrls.at(-1)).toBe(dayUrlAt(180));
    expect(result.pagesOk).toBe(180);
    expect(result.pagesFail).toBe(0);
    expect(result.events).toHaveLength(180);
  }, LONG_SCAN_TIMEOUT_MS);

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
    expect(selectTioDetailUpserts([skipped], archive, crawledAt)).toEqual([]);
    const detailUpserts = selectTioDetailUpserts([due, skipped], archive, crawledAt);
    const requestedUrls: string[] = [];
    const detailRows = await enrichEventsWithPrice(detailUpserts, async (url: string) => {
      requestedUrls.push(url);
      return range;
    }, archive);
    expect(requestedUrls).toEqual([due.url]);
    expect(detailRows.map(({ id }) => id)).toEqual([due.id]);
    expect(Reflect.get(detailRows, 'detailAttemptCount')).toBe(1);

    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'tio-skipped-detail-'));
    const slicePath = path.join(tempDir, 'tio-agenda.json');
    try {
      writeFileSync(slicePath, JSON.stringify({
        schemaVersion: 1,
        sourceKey: 'tio-agenda',
        sourceName: 'Tio.ch Agenda',
        canton: 'TI',
        assembledAt: previous.crawledAt,
        events: [previous],
      }));
      mergeEventsIntoSlice({
        slicePath,
        sourceKey: 'tio-agenda',
        sourceName: 'Tio.ch Agenda',
        canton: 'TI',
        freshEvents: detailRows,
        goneIds: [],
        crawledAt,
        detailFailureIds: Reflect.get(detailRows, 'detailFailureIds') || [],
        detailAttemptCount: Reflect.get(detailRows, 'detailAttemptCount'),
      });

      const written = JSON.parse(readFileSync(slicePath, 'utf8'));
      const skippedRow = written.events.find(({ id }) => id === previous.id);
      expect(skippedRow).toMatchObject({
        startDate: previous.startDate,
        crawledAt: previous.crawledAt,
      });
      expect(eventRouteForHistory(skippedRow)).toEqual(eventRouteForHistory(previous));
      expect(written.events.map(({ id }) => id)).toEqual([previous.id, due.id]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
