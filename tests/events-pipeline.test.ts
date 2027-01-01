/**
 * Pipeline guard for the per-comune Ticino events feature (issue #2963):
 * crawler parser → comune resolution → dataset shaping → Event JSON-LD.
 *
 * This is the CI gate the crawl-events workflow runs BEFORE committing
 * data/events.json to main, so a malformed agenda parse can never poison the
 * dataset / turn main red (AGENTS.md: data-refresh = same gate as a PR).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  parseDayHtml,
  warnIfLowConfidenceComuneShare,
  mirrorEventImages,
  extractTioPrice,
  extractTioDetailMetadata,
  enrichEventsWithPrice,
  enrichEventsWithTranslations,
} from '../scripts/crawl-tio-agenda.mjs';
import {
  resolveComune,
  slugifyComune,
  slugifyEvent,
  RESERVED_EVENTS_SEGMENT_RE,
  isoFromCompactDate,
  eventStableId,
  upcomingEvents,
  recentlyEndedEvents,
  groupByComune,
  loadCantonComuni,
  OTHER_EVENTS_COMUNE_KEY,
  UNRESOLVED_CANTON_KEY,
} from '../scripts/lib/events-utils.mjs';
import {
  allEndedEvents,
  mergeEventHistory,
  preserveEventHistory,
  publishedEventRoutes,
} from '../scripts/lib/events-retention.mjs';
import { mergeEventsIntoSlice } from '../scripts/lib/crawl-checkpoint.mjs';
import { eventDateIssues, isValidEventIsoDate } from '../scripts/lib/events-date-quality.mjs';
import { assertEventDataGitSize, serializeEventsDataset } from '../scripts/lib/event-data-json.mjs';
import { loadEventsDataset } from '../scripts/lib/events-utils.mjs';
import { mergeRefreshContent } from '../scripts/ci/open-data-refresh-merge.mjs';
import { datasetFilesToPrune, pruneFailedImageRefs } from '../scripts/push-mirrored-event-images-cdn.mjs';
import { eventLd, zurichOffset } from '../build-plugins/eventsSeoPagesPlugin';
import { CANTON_CODES } from '../services/cantonList';
import { SKIP_LIVE_DATA } from './helpers/live-data';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Minimal tio.ch /agenda/day fixture: one date-picker card (must be ignored),
// one region-resolved event (Luganese → Lugano) and one exact-match event
// (venue contains "Bellinzona").
const DAY_HTML = `
<div class="agenda-event">
  <a href="/agenda/day/20260704" class="stretched-link"><div class="card dayCard"><span class="dayText">Saturday</span></div></a>
</div>
<div class="agenda-event">
  <a href="/agenda/day/20260704/62100" class="stretched-link">
    <div class="card mb-3">
      <img src="https://biglietteria.ch/flyer.jpg" class="card-img-top" width="450" height="200">
      <div class="card-body">
        <p class="card-text d-flex justify-content-between"><small class="text-muted">Sabato 04</small> <small class="text-muted">07.30</small></p>
        <p class="card-text d-flex justify-content-between"><small class="text-muted"><span class="category-color background_agenda_arte"></span>Arte</small> <small class="text-muted">Luganese</small></p>
        <h5 class="card-title">Quando delle opere d'arte rimangono solo le foto</h5>
        <p class="card-text description"> Canvetto luganese </p>
      </div>
    </div>
  </a>
</div>
<div class="agenda-event">
  <a href="/agenda/day/20260704/62101" class="stretched-link">
    <div class="card mb-3">
      <div class="card-body">
        <p class="card-text d-flex justify-content-between"><small class="text-muted">Sabato 04</small> <small class="text-muted">20.00</small></p>
        <p class="card-text d-flex justify-content-between"><small class="text-muted"><span class="category-color background_agenda_musica"></span>Musica</small> <small class="text-muted">Bellinzonese</small></p>
        <h5 class="card-title">Concerto sinfonico</h5>
        <p class="card-text description">Teatro Sociale Bellinzona</p>
      </div>
    </div>
  </a>
</div>`;

describe('parseDayHtml (tio.ch agenda card parser)', () => {
  const events = parseDayHtml(DAY_HTML, '20260704');

  it('ignores date-picker cards and keeps only real events', () => {
    expect(events).toHaveLength(2);
    expect(events.every((e: { url: string }) => /\/agenda\/day\/\d+\/\d+/.test(e.url))).toBe(true);
  });

  it('extracts title, date, time, category, venue and image', () => {
    const e = events[0];
    expect(e.title).toBe("Quando delle opere d'arte rimangono solo le foto");
    expect(e.startDate).toBe('2026-07-04');
    expect(e.startTime).toBe('07:30');
    expect(e.category).toBe('arte');
    expect(e.venue).toBe('Canvetto luganese');
    expect(e.imageUrl).toContain('biglietteria.ch');
    expect(e.url).toBe('https://www.tio.ch/agenda/day/20260704/62100');
    expect(e.id).toBe('tio-agenda:62100');
    expect(e.canton).toBe('TI');
  });

  it('resolves comune by region adjective (Luganese → Lugano)', () => {
    expect(events[0].comune).toBe('Lugano');
    expect(events[0].comuneMatch).toBe('region');
  });

  it('resolves comune by exact venue match (Teatro Sociale Bellinzona → Bellinzona)', () => {
    expect(events[1].comune).toBe('Bellinzona');
    expect(events[1].comuneMatch).toBe('exact');
  });
});

describe('mirrorEventImages (issue #3036 item 3 — tio-agenda no-hotlink policy)', () => {
  // No live network / CDN upload in tests: mirrorFn is injected exactly for
  // this, per the task's "do not trigger a live crawl or live CDN upload" rule.
  it('replaces each raw flyer URL with the mirrored site-relative path the mirror function returns', async () => {
    const events = [
      { id: 'tio-agenda:1', imageUrl: 'https://biglietteria.ch/flyer1.jpg' },
      { id: 'tio-agenda:2', imageUrl: 'https://biglietteria.ch/flyer2.jpg' },
    ];
    const fakeMirror = async (url, id) => `/images/events/${id.replace(':', '-')}.jpg`;
    const out = await mirrorEventImages(events, fakeMirror);
    expect(out[0].imageUrl).toBe('/images/events/tio-agenda-1.jpg');
    expect(out[1].imageUrl).toBe('/images/events/tio-agenda-2.jpg');
    // Non-mutating: source array untouched.
    expect(events[0].imageUrl).toBe('https://biglietteria.ch/flyer1.jpg');
  });

  it('drops imageUrl (never falls back to the raw URL) when the event had none to start with', async () => {
    const events = [{ id: 'tio-agenda:3', imageUrl: '' }, { id: 'tio-agenda:4' }];
    const fakeMirror = async (url) => (url ? '/images/events/mirrored.jpg' : null);
    const out = await mirrorEventImages(events, fakeMirror);
    expect(out[0].imageUrl).toBeUndefined();
    expect(out[1].imageUrl).toBeUndefined();
  });

  it('drops imageUrl (never leaves the raw external URL) when mirroring fails', async () => {
    const events = [{ id: 'tio-agenda:5', imageUrl: 'https://biglietteria.ch/flyer5.jpg' }];
    const failingMirror = async () => null;
    const out = await mirrorEventImages(events, failingMirror);
    // undefined, not the raw biglietteria.ch URL — never hotlinked as a fallback.
    expect(out[0].imageUrl).toBeUndefined();
  });
});

describe('events-utils helpers', () => {
  it('resolveComune: exact > region > none', () => {
    expect(resolveComune({ venue: 'Palazzo dei Congressi Lugano', title: '', region: '' }).comune).toBe('Lugano');
    expect(resolveComune({ venue: 'Palazzo dei Congressi Lugano', title: '', region: '' }).method).toBe('exact');
    expect(resolveComune({ venue: '', title: '', region: 'Mendrisiotto' })).toEqual({ comune: 'Mendrisio', method: 'region' });
    expect(resolveComune({ venue: 'Posto ignoto', title: 'Evento', region: 'Boh' })).toEqual({ comune: null, method: null });
  });

  it('resolveComune: longer comune name wins over a shorter substring', () => {
    // "Riva San Vitale" must win over "Riviera" for a Riva San Vitale venue.
    expect(resolveComune({ venue: 'Centro Riva San Vitale', title: '', region: '' }).comune).toBe('Riva San Vitale');
  });

  it('resolveComune: ambiguous multi-candidate match still resolves (longest wins) but warns (#3036 item 4)', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Venue text names two comuni — the card parses fine but which one it
    // "belongs to" is genuinely uncertain; must not fail silently.
    const r = resolveComune({ venue: 'Tour itinerante Lugano e Bellinzona', title: '', region: '' });
    expect(r).toEqual({ comune: 'Bellinzona', method: 'exact' });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toMatch(/uncertain match/);
    expect(warnSpy.mock.calls[0][0]).toMatch(/Lugano/);
    warnSpy.mockRestore();
  });

  it('resolveComune: unambiguous match does not warn', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    resolveComune({ venue: 'Palazzo dei Congressi Lugano', title: '', region: '' });
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('warnIfLowConfidenceComuneShare: warns when region fallback dominates a large-enough sample (#3036 item 4)', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(warnIfLowConfidenceComuneShare({ exact: 3, region: 12 }, 15)).toBe(true);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toMatch(/low-confidence comune attribution/);
    warnSpy.mockRestore();
  });

  it('warnIfLowConfidenceComuneShare: stays silent below the sample floor or the ratio threshold', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // High ratio but too few resolved events to be meaningful.
    expect(warnIfLowConfidenceComuneShare({ exact: 0, region: 5 }, 5)).toBe(false);
    // Enough sample, but region share below the warn threshold.
    expect(warnIfLowConfidenceComuneShare({ exact: 8, region: 4 }, 12)).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('slugifyComune is ascii, lowercase, hyphenated', () => {
    expect(slugifyComune('Riva San Vitale')).toBe('riva-san-vitale');
    expect(slugifyComune("Sant'Antonino")).toBe('santantonino');
    expect(slugifyComune('Bosco/Gurin')).toBe('bosco-gurin');
  });

  /**
   * The events tree mints its overflow ladder as `<bucket-path>page-N/`, and
   * the bucket path of a comune-less bucket is the bare canton base — so a
   * comune (or a dateless event) whose slug normalizes to `page-N` claims the
   * exact URL of ladder page N. The guard lives in the slugifier, so this
   * asserts the SHAPE is unreachable, not that today's dataset happens to
   * avoid it (#7743).
   */
  it('slugifyComune never mints the reserved ladder shape page-N', () => {
    for (const input of ['Page 2', 'Page-3', 'page  10', 'PAGE 07', 'Pàge 2']) {
      expect(slugifyComune(input)).not.toMatch(RESERVED_EVENTS_SEGMENT_RE);
    }
    expect(slugifyComune('Page 2')).toBe('page-2-comune');
    // Only the exact shape is disambiguated: neighbours keep their slug.
    expect(slugifyComune('Page 2 Basso')).toBe('page-2-basso');
    expect(slugifyComune('Pagine')).toBe('pagine');
  });

  it('slugifyEvent never mints the reserved ladder shape, dateless events included', () => {
    // Without a startDate the date part is empty, so the slug IS the title part
    // — the case the old `overflowLadderPath` docblock assumed away.
    expect(slugifyEvent({ title: 'Page 2', startDate: '' })).toBe('page-2-evento');
    expect(slugifyEvent({ title: 'Page 2', startDate: '2026-07-04' })).toBe('page-2-2026-07-04');
  });

  it('isoFromCompactDate + eventStableId', () => {
    expect(isoFromCompactDate('20260704')).toBe('2026-07-04');
    expect(isoFromCompactDate('bad')).toBe('');
    expect(eventStableId('tio-agenda', '62100')).toBe('tio-agenda:62100');
  });

  it('rejects impossible, inverted and implausibly distant event dates', () => {
    expect(isValidEventIsoDate('2024-02-29')).toBe(true);
    expect(isValidEventIsoDate('2026-02-29')).toBe(false);
    expect(isValidEventIsoDate('2026-13-01')).toBe(false);

    expect(eventDateIssues({ startDate: '2926-01-22' })).toContain('start_date_too_far_future');
    expect(eventDateIssues({ startDate: '2999-10-10', endDate: '2999-10-09' })).toContain('end_before_start');
    expect(eventDateIssues({ startDate: '2026-02-29' })).toContain('invalid_start_date');
  });

  it('upcomingEvents prunes past and sorts ascending', () => {
    const sample = [
      { startDate: '2026-07-10', title: 'B', comune: 'Lugano' },
      { startDate: '2020-01-01', title: 'Old', comune: 'Lugano' },
      { startDate: '2026-07-10', title: 'A', comune: 'Locarno' },
    ];
    const out = upcomingEvents(sample, '2026-07-01');
    expect(out.map((e: { title: string }) => e.title)).toEqual(['A', 'B']);
  });

  it('upcomingEvents breaks ties on id so slug-collision suffix is stable across crawl insertion order', () => {
    // Two events with identical title+date: slug base is the same, so the
    // collision suffix (-2) is assigned by iteration order. The id tiebreaker
    // pins which event comes first regardless of dataset insertion order.
    const evA = { id: 'tio-agenda:100', startDate: '2026-08-01', title: 'Sagra', comune: 'Lugano' };
    const evB = { id: 'tio-agenda:200', startDate: '2026-08-01', title: 'Sagra', comune: 'Lugano' };
    // Dataset order A,B → A comes first
    expect(upcomingEvents([evA, evB], '2026-07-01').map((e: { id: string }) => e.id)).toEqual(['tio-agenda:100', 'tio-agenda:200']);
    // Dataset order B,A (future crawl inserts B before A) → still A first (id sort wins)
    expect(upcomingEvents([evB, evA], '2026-07-01').map((e: { id: string }) => e.id)).toEqual(['tio-agenda:100', 'tio-agenda:200']);
  });

  it('recentlyEndedEvents keeps only events ended within the grace window, excludes still-ongoing/future/too-old', () => {
    // F4 (#3646): short noindex,follow bridge window for events that already
    // ended — must never overlap `upcomingEvents`'s set (mutually exclusive
    // by construction: `end < today` vs `end >= today`).
    const events = [
      { id: 'a', startDate: '2026-06-30', endDate: '2026-06-30', title: 'Ended yesterday', comune: 'Lugano' },
      { id: 'b', startDate: '2026-06-20', endDate: '2026-06-20', title: 'Ended 11 days ago', comune: 'Lugano' },
      { id: 'c', startDate: '2026-06-01', endDate: '2026-06-01', title: 'Ended way outside grace window', comune: 'Lugano' },
      { id: 'd', startDate: '2026-07-01', title: 'Still today/ongoing (no endDate)', comune: 'Lugano' },
      { id: 'e', startDate: '2026-06-29', endDate: '2026-07-02', title: 'Multi-day, still ongoing', comune: 'Lugano' },
      { id: 'f', startDate: '2026-07-10', title: 'Future', comune: 'Lugano' },
    ];
    const today = '2026-07-01';
    const past = recentlyEndedEvents(events, today, 14);
    expect(past.map((e: { id: string }) => e.id)).toEqual(['a', 'b']);
    // Complementary partition: no id appears in both sets.
    const upcoming = upcomingEvents(events, today).map((e: { id: string }) => e.id);
    for (const id of past.map((e: { id: string }) => e.id)) {
      expect(upcoming).not.toContain(id);
    }
  });

  it('recentlyEndedEvents sorts most-recently-ended first', () => {
    const events = [
      { id: 'older', startDate: '2026-06-20', endDate: '2026-06-20', title: 'Older', comune: 'Lugano' },
      { id: 'newer', startDate: '2026-06-30', endDate: '2026-06-30', title: 'Newer', comune: 'Lugano' },
    ];
    expect(recentlyEndedEvents(events, '2026-07-01').map((e: { id: string }) => e.id)).toEqual(['newer', 'older']);
  });

  it('allEndedEvents keeps the permanent archive partition, including old events', () => {
    const events = [
      { id: 'old', startDate: '2025-01-01', endDate: '2025-01-01', title: 'Old', comune: 'Lugano' },
      { id: 'recent', startDate: '2026-06-30', endDate: '2026-06-30', title: 'Recent', comune: 'Lugano' },
      { id: 'live', startDate: '2026-07-01', endDate: '2026-07-02', title: 'Live', comune: 'Lugano' },
    ];
    expect(allEndedEvents(events, '2026-07-01').map((e: { id: string }) => e.id)).toEqual(['recent', 'old']);
  });

  it('preserves a published route when an event date changes', () => {
    const previous = {
      id: 'ge-agenda:event',
      title: 'Mostra',
      startDate: '2026-09-26',
      comune: 'Genève',
      canton: 'GE',
    };
    const current = { ...previous, startDate: '2026-09-27' };
    const merged = mergeEventHistory(previous, current);
    expect(merged.previousRoutes).toEqual([
      { canton: 'GE', comune: 'Genève', slug: 'mostra-2026-09-26' },
    ]);
    expect(preserveEventHistory(merged, [previous]).previousRoutes).toHaveLength(1);
  });

  it('persists the resolved historical bucket when an event moves from unresolved/other to a real route', () => {
    const previous = {
      id: 'myswitzerland:unresolved-move',
      title: 'Mostra senza comune',
      startDate: '2026-09-26',
      canton: '',
      comune: '',
    };
    const current = { ...previous, startDate: '2026-09-27', canton: 'TI', comune: 'Lugano' };
    expect(mergeEventHistory(previous, current).previousRoutes?.[0]).toEqual({
      canton: UNRESOLVED_CANTON_KEY,
      comune: OTHER_EVENTS_COMUNE_KEY,
      slug: 'mostra-senza-comune-2026-09-26',
    });
  });

  it('uses the collision-resolved published slug when a sibling event changes date', () => {
    const first = { id: 'guidle:first', title: 'Titolo uguale', startDate: '2026-09-26', canton: 'TI', comune: 'Lugano' };
    const second = { id: 'guidle:second', title: 'Titolo uguale', startDate: '2026-09-26', canton: 'TI', comune: 'Lugano' };
    const priorRoutes = publishedEventRoutes([first, second], '2026-09-26');
    const current = { ...second, startDate: '2026-09-27' };
    const merged = preserveEventHistory(current, [{ ...second, __historySlug: priorRoutes.get(second.id).slug }]);
    expect(priorRoutes.get(second.id).slug).toBe('titolo-uguale-2026-09-26-2');
    expect(merged.previousRoutes?.[0]).toEqual({
      canton: 'TI',
      comune: 'Lugano',
      slug: 'titolo-uguale-2026-09-26-2',
    });
  });

  it('preserves the collision-resolved slug at the source checkpoint boundary', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'events-retention-collision-'));
    const slicePath = path.join(dir, 'source.json');
    const first = { id: 'guidle:first', title: 'Titolo uguale', startDate: '2026-09-26', canton: 'TI', comune: 'Lugano' };
    const second = { id: 'guidle:second', title: 'Titolo uguale', startDate: '2026-09-26', canton: 'TI', comune: 'Lugano' };
    try {
      mergeEventsIntoSlice({
        slicePath,
        sourceKey: 'guidle',
        sourceName: 'Guidle',
        freshEvents: [first, second],
        goneIds: [],
        crawledAt: '2026-09-28T00:00:00.000Z',
      });
      mergeEventsIntoSlice({
        slicePath,
        sourceKey: 'guidle',
        sourceName: 'Guidle',
        freshEvents: [{ ...second, startDate: '2026-09-27' }],
        goneIds: [],
        crawledAt: '2026-09-28T00:00:00.000Z',
      });
      const changed = JSON.parse(readFileSync(slicePath, 'utf8')).events.find((event: { id: string }) => event.id === second.id);
      expect(changed.previousRoutes?.[0]).toMatchObject({
        canton: 'TI',
        comune: 'Lugano',
        slug: 'titolo-uguale-2026-09-26-2',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('retains expired and gone records in an event slice', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'events-retention-'));
    const slicePath = path.join(dir, 'source.json');
    writeFileSync(
      slicePath,
      JSON.stringify({
        schemaVersion: 1,
        sourceKey: 'fixture',
        events: [{ id: 'old', title: 'Old', startDate: '2025-01-01', endDate: '2025-01-01', comune: 'Lugano', canton: 'TI' }],
      }),
    );
    try {
      const total = mergeEventsIntoSlice({
        slicePath,
        sourceKey: 'fixture',
        sourceName: 'Fixture',
        freshEvents: [{ id: 'new', title: 'New', startDate: '2026-10-01', comune: 'Lugano', canton: 'TI' }],
        goneIds: ['old'],
        crawledAt: '2026-09-28T00:00:00.000Z',
      });
      expect(total).toBe(2);
      expect(JSON.parse(readFileSync(slicePath, 'utf8')).events.map((e: { id: string }) => e.id)).toEqual(['old', 'new']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('groupByComune drops events without a comune', () => {
    const g = groupByComune([
      { comune: 'Lugano', title: 'x' },
      { comune: undefined, title: 'y' },
      { comune: 'Lugano', title: 'z' },
    ]);
    expect(g.get('Lugano')).toHaveLength(2);
    expect(g.has('undefined')).toBe(false);
  });

  it('loadCantonComuni returns the 100 Ticino comuni', () => {
    const comuni = loadCantonComuni('TI');
    expect(comuni).toContain('Lugano');
    expect(comuni).toContain('Stabio');
    expect(comuni.length).toBeGreaterThanOrEqual(90);
  });
});

describe('eventLd — schema.org/Event completeness gate', () => {
  function assertEventMarkup(value: ReturnType<typeof eventLd>): asserts value is Record<string, any> {
    if (value === null) throw new Error('Expected an Event JSON-LD object');
  }

  const REQUIRED = (ld: Record<string, any>) => {
    expect(ld['@type']).toBe('Event');
    expect(ld.name).toBeTruthy();
    expect(ld.startDate).toBeTruthy();
    expect(ld.location?.name).toBeTruthy();
    expect(ld.eventStatus).toBe('https://schema.org/EventScheduled');
    expect(ld.eventAttendanceMode).toBe('https://schema.org/OfflineEventAttendanceMode');
    expect(ld.location?.address?.addressLocality).toBeTruthy();
    if (ld.description !== undefined) expect(String(ld.description).length).toBeGreaterThanOrEqual(30);
    expect(ld.image).toMatchObject({
      '@type': 'ImageObject',
      contentUrl: expect.stringContaining('/images/events/catalog/'),
    });
    expect(ld.organizer).toBeUndefined();
    expect(ld.performer?.name).toBeTruthy();
    expect(ld.offers).toBeUndefined();
    expect(ld.isAccessibleForFree).toBeUndefined();
    // When the source provides an end date, its calendar day must not precede
    // the source start day; date-only values intentionally carry no end time.
    if (ld.endDate !== undefined) {
      expect(String(ld.endDate).slice(0, 10) >= String(ld.startDate).slice(0, 10)).toBe(true);
    }
  };

  it('emits every required Event field for a full event', () => {
    const schema = eventLd(
      {
          id: 'tio-agenda:1',
          title: 'Concerto sinfonico',
          startDate: '2026-07-04',
          endDate: '2026-07-04',
          startTime: '20:00',
          category: 'musica',
          venue: 'Teatro Sociale Bellinzona',
          comune: 'Bellinzona',
          canton: 'TI',
          performer: { '@type': 'Person', name: 'Solista di prova' },
          url: 'https://www.tio.ch/agenda/day/20260704/62101',
          sourceKey: 'tio-agenda',
          sourceName: 'Tio.ch Agenda',
      },
      'it',
    );
    assertEventMarkup(schema);
    REQUIRED(schema);
  });

  it('keeps Event JSON-LD factual before its rewrite-cache hit', () => {
    const ld = eventLd(
      {
        id: 'guidle:pending-description',
        title: 'Mostra civica',
        startDate: '2026-10-12',
        sourceDescriptionHash: 'd'.repeat(64),
        canton: 'TI',
        comune: 'Lugano',
        venue: 'Museo civico',
        performer: { '@type': 'Person', name: 'Curatrice di prova' },
        url: 'https://example.test/events/1',
        sourceKey: 'guidle',
        sourceName: 'Guidle',
      },
      'it',
    ) as Record<string, any>;
    expect(String(ld.description)).toContain('Mostra civica');
    expect(String(ld.description).length).toBeGreaterThanOrEqual(30);
    expect(ld.name).toBe('Mostra civica');
    expect(ld.location.address.addressLocality).toBe('Lugano');
  });

  it('prefers a verified source address locality over a regional fallback', () => {
    const ld = eventLd(
      {
        id: 'tio-agenda:62309',
        title: 'E tu chi sei?',
        startDate: '2026-09-24',
        startTime: '18:30',
        venue: 'Tertianum Cornaredo',
        comune: 'Lugano',
        canton: 'TI',
        address: { street: 'Via Chiosso 9', postalCode: '6948', locality: 'Porza' },
        performer: { '@type': 'Person', name: 'Interprete di prova' },
        url: 'https://www.tio.ch/agenda/day/20260924/62309',
        sourceKey: 'tio-agenda',
        sourceName: 'Tio.ch Agenda',
      },
      'it',
    ) as Record<string, any>;
    expect(ld.location.address).toMatchObject({
      streetAddress: 'Via Chiosso 9',
      postalCode: '6948',
      addressLocality: 'Porza',
      addressRegion: 'TI',
    });
  });

  it('single-day timed event with no source end date does not invent an end time', () => {
    const ld = eventLd(
      {
        id: 'tio-agenda:3',
        title: 'Concerto estivo',
        startDate: '2026-07-04',
        startTime: '20:00',
        venue: 'Teatro Sociale',
        comune: 'Bellinzona',
        canton: 'TI',
        performer: { '@type': 'Person', name: 'Orchestra di prova' },
        url: 'https://www.tio.ch/agenda/day/20260704/62103',
        sourceKey: 'tio-agenda',
        sourceName: 'Tio.ch Agenda',
      },
      'it',
    ) as Record<string, any>;
    // July → CEST (+02:00), not the winter +01:00.
    expect(ld.startDate).toBe('2026-07-04T20:00:00+02:00');
    expect(ld.endDate).toBeUndefined();
  });

  it('single-day timed event without an end time carries no end date before its own start', () => {
    const ld = eventLd(
      {
        id: 'tio-agenda:3b',
        title: 'Concerto',
        startDate: '2026-11-15',
        endDate: '2026-11-15',
        startTime: '12:00',
        venue: 'Teatro Sociale',
        comune: 'Bellinzona',
        recurring: false,
        canton: 'TI',
        performer: { '@type': 'Person', name: 'Interprete di prova' },
        url: 'https://www.tio.ch/agenda/day/20261115/62103',
        sourceKey: 'tio-agenda',
        sourceName: 'Tio.ch Agenda',
      },
      'it',
    ) as Record<string, any>;
    expect(ld.startDate).toBe('2026-11-15T12:00:00+01:00');
    // `2026-11-15` alone reads as midnight, twelve hours before the start.
    expect(ld.endDate).toBeUndefined();
  });

  it('multi-day event keeps a distinct later endDate', () => {
    const ld = eventLd(
      {
        id: 'tio-agenda:4',
        title: 'Mostra',
        startDate: '2026-07-04',
        endDate: '2026-07-10',
        startTime: '10:00',
        venue: 'Museo civico',
        comune: 'Lugano',
        canton: 'TI',
        performer: { '@type': 'Person', name: 'Curatrice di prova' },
        url: 'https://www.tio.ch/agenda/day/20260704/62104',
        sourceKey: 'tio-agenda',
        sourceName: 'Tio.ch Agenda',
      },
      'it',
    ) as Record<string, any>;
    expect(ld.endDate).toBe('2026-07-10');
    expect(String(ld.endDate) >= String(ld.startDate)).toBe(true);
  });

  it('zurichOffset stays correct when ICU lacks Europe/Zurich (small-icu build)', () => {
    // Simulate a `small-icu` Node build: constructing a DateTimeFormat for a
    // non-UTC zone throws RangeError. Without the defensive fallback the offset
    // would collapse to a fixed +01:00 and shift summer JSON-LD times by an hour.
    const RealDTF = Intl.DateTimeFormat;
    Intl.DateTimeFormat = function () {
      throw new RangeError('Invalid time zone specified: Europe/Zurich');
    } as unknown as typeof Intl.DateTimeFormat;
    try {
      expect(zurichOffset('2026-07-04')).toBe('+02:00'); // CEST (summer)
      expect(zurichOffset('2026-01-15')).toBe('+01:00'); // CET (winter)
      // DST boundaries: last Sun March (29) → CEST, last Sun October (25) → CET.
      expect(zurichOffset('2026-03-29')).toBe('+02:00');
      expect(zurichOffset('2026-10-25')).toBe('+01:00');
      expect(zurichOffset('2026-03-28')).toBe('+01:00');
    } finally {
      Intl.DateTimeFormat = RealDTF;
    }
  });

  it('winter event uses CET offset (+01:00)', () => {
    const ld = eventLd(
      {
        id: 'tio-agenda:5',
        title: 'Concerto invernale',
        startDate: '2026-01-15',
        startTime: '20:00',
        venue: 'Teatro Sociale',
        comune: 'Bellinzona',
        canton: 'TI',
        performer: { '@type': 'Person', name: 'Interprete di prova' },
        url: 'https://www.tio.ch/agenda/day/20260115/62105',
        sourceKey: 'tio-agenda',
        sourceName: 'Tio.ch Agenda',
      },
      'it',
    ) as Record<string, any>;
    expect(ld.startDate).toBe('2026-01-15T20:00:00+01:00');
  });

  it('omits Event markup when the source has no location details', () => {
    expect(
      eventLd(
        {
          id: 'tio-agenda:2',
          title: 'X',
          startDate: '2026-07-04',
          canton: 'TI',
          url: 'https://www.tio.ch/agenda/day/20260704/62102',
          sourceKey: 'tio-agenda',
          sourceName: 'Tio.ch Agenda',
        },
        'en',
      ),
    ).toBeNull();
  });

  const baseEvent = {
    id: 'tio-agenda:6',
    title: 'Yoga e Pilates',
    startDate: '2026-07-04',
    venue: 'Centro sportivo',
    comune: 'Lugano',
    canton: 'TI',
    performer: { '@type': 'Person', name: 'Insegnante di prova' },
    url: 'https://www.tio.ch/agenda/day/20260704/63071',
    sourceKey: 'tio-agenda',
    sourceName: 'Tio.ch Agenda',
  };

  it('keeps Google Event markup when no source-backed performer is available', () => {
    const schema = eventLd({ ...baseEvent, performer: undefined }, 'it') as Record<string, any>;
    expect(schema['@type']).toBe('Event');
    expect(schema.performer).toBeUndefined();
  });

  // A tio-agenda winner publishes a price only when the assembler gave it a
  // structured MySwitzerland/Guidle tariff of the same event.
  const STRUCTURED = { priceSource: 'myswitzerland', priceField: 'offers.price' };

  it('emits offers with a real price when event.price has a confident amount', () => {
    const ld = eventLd(
      { ...baseEvent, price: { amount: 19, currency: 'CHF', isFree: false, ...STRUCTURED } },
      'it',
      'https://frontaliereticino.ch/eventi/ticino/melide/',
    ) as Record<string, any>;
    expect(ld.offers).toEqual({
      '@type': 'Offer',
      price: 19,
      priceCurrency: 'CHF',
    });
  });

  it('emits source-published optional Offer metadata when the crawler captured it', () => {
    const ld = eventLd({
      ...baseEvent,
      price: {
        amount: 19,
        currency: 'CHF',
        isFree: false,
        availability: 'https://schema.org/InStock',
        validFrom: '2026-06-01T09:00:00+02:00',
        url: 'https://tickets.example.test/event/19',
        ...STRUCTURED,
      },
    }, 'it') as Record<string, any>;
    expect(ld.offers).toEqual({
      '@type': 'Offer',
      price: 19,
      priceCurrency: 'CHF',
      availability: 'https://schema.org/InStock',
      validFrom: '2026-06-01T09:00:00+02:00',
      url: 'https://tickets.example.test/event/19',
    });
  });

  it('emits numeric price 0 and isAccessibleForFree when event.price is confidently free', () => {
    const ld = eventLd({ ...baseEvent, price: { amount: 0, currency: 'CHF', isFree: true, priceSource: 'guidle', priceField: 'isAccessibleForFree' } }, 'it') as Record<string, any>;
    expect(ld.offers?.price).toBe(0);
    expect(ld.isAccessibleForFree).toBe(true);
    expect(ld.offers?.availability).toBeUndefined();
    expect(ld.offers?.validFrom).toBeUndefined();
    expect(ld.offers?.url).toBeUndefined();
  });

  it('omits an Offer when the source price is not machine-parseable', () => {
    // e.g. tio.ch "Prezzo:" label says "su richiesta" / "CHF" with no digits —
    // parsePriceText returns amount: null, isFree: false for this bucket.
    const ld = eventLd({ ...baseEvent, price: { amount: null, currency: 'CHF', isFree: false } }, 'it') as Record<string, any>;
    expect(ld.offers).toBeUndefined();
    expect(ld.isAccessibleForFree).toBeUndefined();
  });

  it('omits an Offer when the detail page has no verifiable amount', () => {
    const ld = eventLd({
      ...baseEvent,
      price: { amount: null, currency: 'CHF', isFree: false },
    }, 'it') as Record<string, any>;
    expect(ld.offers).toBeUndefined();
    expect(ld.isAccessibleForFree).toBeUndefined();
  });
});

const PRICE_LABEL = { priceSource: 'tio-agenda', priceField: 'price-label-exact' };

describe('extractTioPrice + enrichEventsWithPrice (offers/JSON-LD gap, tio.ch "Prezzo:" label)', () => {
  it('parses a real "N CHF" price off a detail page', () => {
    const html = '<div><span><strong>Prezzo:</strong> 19 CHF </span></div>';
    expect(extractTioPrice(html)).toEqual({ amount: 19, currency: 'CHF', isFree: false, ...PRICE_LABEL });
  });

  it('reads the lowest of two prices as a minimum', () => {
    expect(extractTioPrice('<span><strong>Prezzo:</strong> 12/10 CHF </span>'))
      .toEqual({ amount: 10, currency: 'CHF', isFree: false, priceSource: 'tio-agenda', priceField: 'price-label-tariff' });
  });

  it.each([
    ['Presentazione del libro, segue rinfresco. Ingresso libero e gratuito, segue firma copie.', true],
    ['Un incontro per chi vuole riprendere a correre. La partecipazione è gratuita, con prenotazione.', true],
    ['Porte aperte della scuola di ballo e lezione di prova gratuita, tutti i giovedì sera.', false],
    ['Film in lingua originale. Ingresso gratuito per i possessori dell’abbonamento culturale.', false],
    ['Il cineclub dei bambini: CHF 40.- per la stagione, gratuito per gli altri figli. Entrata libera alla prova.', false],
  ])('free admission only when the description says it for everybody: %s', (text, free) => {
    const { price } = extractTioDetailMetadata(`<div class="col-12 col-xl-8"><h1>Serata inventata</h1><p>${text}</p></div>`);
    expect(price).toEqual(free
      ? { amount: 0, currency: 'CHF', isFree: true, priceSource: 'tio-agenda', priceField: 'description-free' }
      : undefined);
  });

  it('returns undefined when the label is present but empty (tio.ch has no price on file)', () => {
    const html = '<span class="d-none"> <strong>Prezzo:</strong></span>';
    expect(extractTioPrice(html)).toBeUndefined();
  });

  it('returns undefined when the label is missing entirely (unexpected page shape)', () => {
    expect(extractTioPrice('<div>no price label here</div>')).toBeUndefined();
    expect(extractTioPrice('')).toBeUndefined();
  });

  it('keeps looking for a confident tariff after an unknown inline value', () => {
    const html = '<p><strong>Prezzo:</strong> Kategorie 1</p><p>Prezzo: CHF 20</p>';
    expect(extractTioPrice(html)).toEqual({ amount: 20, currency: 'CHF', isFree: false, ...PRICE_LABEL });
  });

  it('keeps looking past unknown labelled paragraphs', () => {
    const html = '<p>Prezzo: Kategorie 1</p><p>Prezzo: CHF 20</p>';
    expect(extractTioPrice(html)).toEqual({ amount: 20, currency: 'CHF', isFree: false, ...PRICE_LABEL });
    expect(extractTioPrice('<p>Prezzo: Kategorie 1</p>')).toBeUndefined();
  });

  it('extracts source description, address, venue and explicit free admission', () => {
    const html = '<div class="col-12 col-xl-8"><h1>E tu chi sei?</h1><p>E TU CHI SEI? Uno spettacolo di e con Isabella Giampaolo.</p><p>Con curiosità, empatia e un pizzico di salvifica ironia, lo spettacolo racconta una storia.</p><p>Entrata libera con prenotazione gradita.</p></div><div class="address"><p>Indirizzo</p><p>Tertianum Cornaredo</p><p>Via Chiosso 9</p><p>6948, Porza</p></div>';
    expect(extractTioDetailMetadata(html)).toEqual({
      description: 'E TU CHI SEI? Uno spettacolo di e con Isabella Giampaolo. Con curiosità, empatia e un pizzico di salvifica ironia, lo spettacolo racconta una storia. Entrata libera con prenotazione gradita.',
      address: { street: 'Via Chiosso 9', postalCode: '6948', locality: 'Porza' },
      venue: 'Tertianum Cornaredo',
      price: { amount: 0, currency: 'CHF', isFree: true, priceSource: 'tio-agenda', priceField: 'description-free' },
      performer: { name: 'Isabella Giampaolo', credited: true },
    });
  });

  it('extracts a named performer from the Tio detail title/description', () => {
    const html = '<div class="col-12 col-xl-8"><h1>Serata con Maxi B</h1><p>Musica dal vivo con Maxi B.</p></div>';
    expect(extractTioDetailMetadata(html).performer).toEqual({ name: 'Maxi B' });
  });

  it('does not promote generic detail prose to a Tio performer', () => {
    const html = '<div class="col-12 col-xl-8"><h1>Test</h1><p>Veranstaltung mit Freude.</p></div>';
    expect(extractTioDetailMetadata(html).performer).toBeUndefined();
  });

  it('does not promote ordinary two-token detail prose to a Tio performer', () => {
    const html = '<div class="col-12 col-xl-8"><h1>Test</h1><p>Un evento con Belle Giornate.</p></div>';
    expect(extractTioDetailMetadata(html).performer).toBeUndefined();
  });

  it('keeps an explicitly labelled Tio contributor', () => {
    const html = '<div class="col-12 col-xl-8"><h1>Test</h1><p>Mitwirkende: Freude.</p></div>';
    expect(extractTioDetailMetadata(html).performer).toEqual({ name: 'Freude', credited: true });
  });

  it('enrichEventsWithPrice attaches price from the injected fetch, never mutates the source array', async () => {
    const events = [
      { id: 'tio-agenda:63071', url: 'https://www.tio.ch/agenda/day/20260704/63071' },
      { id: 'tio-agenda:63038', url: 'https://www.tio.ch/agenda/day/20260703/63038' },
    ];
    const fakeFetch = async (url: string) =>
      url.endsWith('63071') ? '<strong>Prezzo:</strong> 19 CHF' : '<span class="d-none"><strong>Prezzo:</strong></span>';
    const out = await enrichEventsWithPrice(events, fakeFetch);
    expect(out[0].price).toEqual({ amount: 19, currency: 'CHF', isFree: false, ...PRICE_LABEL });
    expect(out[0].organizer).toBeUndefined();
    expect(out[0].performer).toBeUndefined();
    expect(out[1].price).toBeUndefined();
    expect(out[1].organizer).toBeUndefined();
    expect(events[0].price).toBeUndefined(); // non-mutating
  });

  it('enrichEventsWithPrice fills detail metadata and corrects a region fallback from the address', async () => {
    const events = [{
      id: 'tio-agenda:62309',
      title: 'E tu chi sei?',
      comune: 'Lugano',
      comuneMatch: 'region',
      url: 'https://www.tio.ch/agenda/day/20260924/62309',
    }];
    const detailHtml = '<div class="col-12 col-xl-8"><h1>E tu chi sei?</h1><p>Uno spettacolo di e con Isabella Giampaolo, con una descrizione abbastanza lunga per il test.</p></div><div class="address"><p>Indirizzo</p><p>Tertianum Cornaredo</p><p>Via Chiosso 9</p><p>6948, Porza</p></div>';
    const out = await enrichEventsWithPrice(events, async () => detailHtml);
    expect(out[0]).toMatchObject({
      description: expect.stringContaining('Uno spettacolo'),
      address: { street: 'Via Chiosso 9', postalCode: '6948', locality: 'Porza' },
      venue: 'Tertianum Cornaredo',
      comune: 'Porza',
      comuneMatch: 'exact',
    });
    expect(events[0].comune).toBe('Lugano');
  });

  it('enrichEventsWithPrice leaves price unset on fetch failure (soft-fail, never fabricates)', async () => {
    const events = [{ id: 'tio-agenda:1', url: 'https://www.tio.ch/agenda/day/20260704/1' }];
    const failingFetch = async () => null;
    const out = await enrichEventsWithPrice(events, failingFetch);
    expect(out[0].price).toBeUndefined();
    expect((out as any).detailFailureIds).toEqual(['tio-agenda:1']);
    expect((out as any).detailAttemptCount).toBe(1);
  });
});

describe('enrichEventsWithTranslations — partial cache re-validation (#3427)', () => {
  const events = [{ title: 'Concerto sinfonico', id: 'tio-agenda:1' }];
  const fakeTranslate = async ({ targetLang }: { targetLang: string }) => `Translated-${targetLang}`;

  it('fills the locales a partial cache entry is missing (the #3427 bug), keeping the cached one', async () => {
    // Pre-existing entry has only 'en' — 'de' and 'fr' are absent (partial).
    const cache: Record<string, Record<string, string>> = { 'concerto sinfonico': { en: 'Old-en' } };
    const translateFn = vi.fn(fakeTranslate);
    const out = await enrichEventsWithTranslations(events, cache, translateFn);
    // Must contain all three locales; the cached `en` is usable text, so it is not asked again.
    expect(out[0].titleByLocale).toMatchObject({ it: 'Concerto sinfonico', en: 'Old-en', de: 'Translated-de', fr: 'Translated-fr' });
    expect(translateFn.mock.calls.map(([args]) => args.targetLang)).toEqual(['de', 'fr']);
    // Cache entry must be updated with the full set.
    expect(Object.keys(cache['concerto sinfonico'])).toHaveLength(3);
  });

  // 2026-09-28: 17 of 237 titles had one or two locales translated and one
  // failing; the entry was never cached, so every run re-paid all three.
  it('caches a partial entry so the next run asks only the locale that failed', async () => {
    const cache: Record<string, Record<string, string | null>> = {};
    const failingEn = vi.fn(async ({ targetLang }: { targetLang: string }) =>
      targetLang === 'en' ? '' : `Translated-${targetLang}`,
    );
    const first = await enrichEventsWithTranslations(events, cache, failingEn);
    expect(first[0].titleByLocale).toEqual({ it: 'Concerto sinfonico', de: 'Translated-de', fr: 'Translated-fr' });
    expect(cache['concerto sinfonico']).toEqual({ de: 'Translated-de', fr: 'Translated-fr' });

    const secondRun = vi.fn(fakeTranslate);
    const second = await enrichEventsWithTranslations(events, cache, secondRun);
    expect(secondRun.mock.calls.map(([args]) => args.targetLang)).toEqual(['en']);
    expect(second[0].titleByLocale).toMatchObject({ en: 'Translated-en', de: 'Translated-de', fr: 'Translated-fr' });
  });

  it('past the deadline keeps the Italian title for uncached locales and still uses the cache', async () => {
    const cache: Record<string, Record<string, string>> = {
      'concerto sinfonico': { en: 'Good-en', de: 'Good-de', fr: 'Good-fr' },
    };
    const mixed = [
      { title: 'Concerto sinfonico', id: 'tio-agenda:1' },
      { title: 'Mercatino di Natale', id: 'tio-agenda:3' },
    ];
    const translateFn = vi.fn(fakeTranslate);
    const out = await enrichEventsWithTranslations(mixed, cache, translateFn, { deadline: Date.now() - 1 });
    expect(translateFn).not.toHaveBeenCalled();
    expect(out[0].titleByLocale?.en).toBe('Good-en');
    expect(out[1].titleByLocale).toBeUndefined();
    expect(cache['mercatino di natale']).toBeUndefined();
  });

  // Review 5344081136: the deadline must stop the NEXT locale of a title whose
  // first call crossed it, not only the next title.
  it('stops before the next locale when a call crosses the deadline', async () => {
    let now = 1_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const cache: Record<string, Record<string, string>> = { 'concerto sinfonico': { en: 'Old-en' } };
      const translateFn = vi.fn(async ({ targetLang }: { targetLang: string }) => {
        now = 5_000; // this call ends past the deadline
        return `Translated-${targetLang}`;
      });
      const out = await enrichEventsWithTranslations(events, cache, translateFn, { deadline: 2_000 });
      expect(translateFn).toHaveBeenCalledTimes(1);
      expect(translateFn.mock.calls[0][0].targetLang).toBe('de');
      expect(out[0].titleByLocale).toEqual({ it: 'Concerto sinfonico', en: 'Old-en', de: 'Translated-de' });
      expect(cache['concerto sinfonico']).toEqual({ en: 'Old-en', de: 'Translated-de' });
    } finally {
      clock.mockRestore();
    }
  });

  it('treats a whitespace-only cached locale as missing, in the output too', async () => {
    const cache: Record<string, Record<string, string>> = {
      'concerto sinfonico': { en: '   ', de: 'Good-de', fr: 'Good-fr' },
    };
    const translateFn = vi.fn(fakeTranslate);
    const deferredOut = await enrichEventsWithTranslations(events, cache, translateFn, { deadline: Date.now() - 1 });
    expect(translateFn).not.toHaveBeenCalled();
    expect(deferredOut[0].titleByLocale).toEqual({ it: 'Concerto sinfonico', de: 'Good-de', fr: 'Good-fr' });

    await enrichEventsWithTranslations(events, cache, translateFn);
    expect(translateFn.mock.calls.map(([args]) => args.targetLang)).toEqual(['en']);
    expect(cache['concerto sinfonico'].en).toBe('Translated-en');
  });

  // #7771: un titolo gia' identico in una lingua (un festival, un toponimo)
  // esce '' dalla cascata dal #7750 in poi. Senza memo di quell'esito l'entry
  // non raggiungeva mai i tre locale, non veniva mai scritta, e questo crawler
  // — che riscrive la slice da zero ogni giorno — ripagava la cascata ogni run.
  it('memoizes a rejected passthrough so the entry is cached and never re-paid', async () => {
    const cache: Record<string, Record<string, string | null>> = {};
    const translateFn = vi.fn(async ({ targetLang }: { targetLang: string }) =>
      targetLang === 'en' ? { text: '', passthrough: true } : `Translated-${targetLang}`,
    );
    const passthroughEvents = [{ title: 'Locarno Film Festival', id: 'tio-agenda:2' }];

    const out = await enrichEventsWithTranslations(passthroughEvents, cache, translateFn);
    // Il marker non e' una traduzione: `en` resta scoperto, legge l'italiano.
    expect(out[0].titleByLocale).toEqual({ it: 'Locarno Film Festival', de: 'Translated-de', fr: 'Translated-fr' });
    expect(cache['locarno film festival']).toEqual({ en: null, de: 'Translated-de', fr: 'Translated-fr' });

    const translateFn2 = vi.fn();
    await enrichEventsWithTranslations(passthroughEvents, cache, translateFn2);
    expect(translateFn2).not.toHaveBeenCalled();
  });

  it('skips re-translation when cache entry is already complete', async () => {
    const cache: Record<string, Record<string, string>> = { 'concerto sinfonico': { en: 'Good-en', de: 'Good-de', fr: 'Good-fr' } };
    const noopTranslate = vi.fn();
    const out = await enrichEventsWithTranslations(events, cache, noopTranslate);
    expect(noopTranslate).not.toHaveBeenCalled();
    expect(out[0].titleByLocale?.en).toBe('Good-en');
  });
});

describe('assembled dataset integrity (data/events.json)', () => {
  // legge il dataset reale data/events.json, riassemblato ogni notte da crawl-events: rosso possibile senza cambi di codice
  it.skipIf(SKIP_LIVE_DATA)('every committed event has the required base shape and ISO dates', () => {
    const file = path.join(REPO_ROOT, 'data', 'events.json');
    if (!existsSync(file)) return; // dataset is CI-generated; absent locally is fine
    const ds = loadEventsDataset(file, { normalizeStartTimes: false });
    expect(Array.isArray(ds.events)).toBe(true);
    for (const e of ds.events) {
      expect(typeof e.id).toBe('string');
      expect(e.id.length).toBeGreaterThan(0);
      expect(typeof e.title).toBe('string');
      expect(e.title.length).toBeGreaterThan(0);
      expect(e.startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (e.endDate) expect(e.endDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      // Nationwide sources (guidle, myswitzerland — #3125) resolve events to
      // any of the 26 cantons, not just TI; assert membership in the same
      // canton list the job board uses instead of the pre-#3125 TI-only check.
      // '' is also valid: myswitzerland.com leaves canton blank when
      // resolveComuneNationwide finds no confident comune match (event shown
      // on the canton hub only — crawl-myswitzerland-events.mjs:370/413/505).
      expect(e.canton === '' || CANTON_CODES.includes(e.canton)).toBe(true);
    }
  });
});

// ── #6163: un upload CDN fallito deve ripulire ANCHE il dataset ─────────────
//
// Ordine di crawl-events.yml: assemble → gate → push CDN → commit. Quando il
// push arriva, l'evento la cui immagine fallisce e' gia' dentro le slice e
// dentro events.json con `imageUrl: "/images/events/<id>.<ext>"`. Potare solo
// il manifest committerebbe quel riferimento verso una chiave CDN che fa 404 —
// e niente lo riparerebbe: le immagini non sono piu' in git, quindi il
// ri-push idempotente del deploy da `public/images/<dir>` non esiste piu', e
// il crawl di domani ri-mirrora l'immagine ma non riscrive un evento gia'
// emesso.
describe('pruneFailedImageRefs (#6163 — dataset e manifest si potano insieme)', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'events-prune-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const write = (name: string, doc: unknown) => {
    const file = path.join(dir, name);
    writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
    return file;
  };

  it('toglie imageUrl solo agli eventi falliti, in ogni file, e lascia il resto intatto', () => {
    const slice = write('tio-agenda.json', {
      sourceKey: 'tio-agenda',
      events: [
        { id: 'tio-agenda:1', title: 'ko', imageUrl: '/images/events/tio-agenda-1.webp' },
        { id: 'tio-agenda:2', title: 'ok', imageUrl: '/images/events/tio-agenda-2.webp' },
        { id: 'tio-agenda:3', title: 'senza immagine' },
      ],
    });
    const dataset = write('events.json', {
      schemaVersion: 1,
      events: [
        { id: 'tio-agenda:1', title: 'ko', imageUrl: '/images/events/tio-agenda-1.webp' },
        { id: 'tio-agenda:2', title: 'ok', imageUrl: '/images/events/tio-agenda-2.webp' },
      ],
    });

    const cleaned = pruneFailedImageRefs(['tio-agenda-1.webp'], [slice, dataset]);

    expect(cleaned.map((c) => c.count)).toEqual([1, 1]);
    for (const file of [slice, dataset]) {
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      expect(doc.events[0]).not.toHaveProperty('imageUrl');
      // L'evento resta pubblicato: perde la foto, non la riga.
      expect(doc.events[0].title).toBe('ko');
      expect(doc.events[1].imageUrl).toBe('/images/events/tio-agenda-2.webp');
    }
    // I campi di testa (sourceKey, schemaVersion) sopravvivono alla riscrittura.
    expect(JSON.parse(readFileSync(slice, 'utf8')).sourceKey).toBe('tio-agenda');
  });

  it('pota anche le parti dell’archivio, dove stanno gli eventi quando events.json è un indice', () => {
    const event = { id: 'tio-agenda:1', title: 'ko', imageUrl: '/images/events/tio-agenda-1.webp' };
    mkdirSync(path.join(dir, 'by-source'));
    mkdirSync(path.join(dir, 'events-parti'));
    const slice = write('by-source/tio-agenda.json', { sourceKey: 'tio-agenda', events: [event] });
    const part = write('events-parti/attuali-tio-agenda.json', { schemaVersion: 1, events: [event] });
    const index = write('events.json', {
      schemaVersion: 1,
      totalEvents: 1,
      parts: [{ path: 'events-parti/attuali-tio-agenda.json', count: 1, order: [0] }],
    });
    const files = datasetFilesToPrune({
      sliceDir: path.join(dir, 'by-source'),
      partsDir: path.join(dir, 'events-parti'),
      datasets: [index],
    });
    expect(files).toEqual([slice, part, index]);

    const cleaned = pruneFailedImageRefs(['tio-agenda-1.webp'], files);

    expect(cleaned.map(({ file }) => file)).toEqual([slice, part]);
    const { imageUrl: _removed, ...withoutImage } = event;
    // Una riga compatta per evento, come la scrive l'assemblaggio.
    expect(readFileSync(part, 'utf8')).toContain(`\n    ${JSON.stringify(withoutImage)}\n`);
    expect(loadEventsDataset(index, { normalizeStartTimes: false }).events).toEqual([withoutImage]);
  });

  it('l’estensione fa parte del confronto: stesso id, estensione diversa, non si tocca', () => {
    // `mirrorEventImage` costruisce nome file e `imageUrl` dallo stesso safeId
    // + estensione, quindi il confronto e' sull'URL finito e non su un id
    // ri-derivato: e' cio' che impedisce di potare l'immagine sbagliata quando
    // un evento e' stato ri-mirrorato in un formato diverso.
    const f = write('events.json', {
      events: [{ id: 'x', imageUrl: '/images/events/foo.jpg' }],
    });
    expect(pruneFailedImageRefs(['foo.webp'], [f])).toEqual([]);
    expect(JSON.parse(readFileSync(f, 'utf8')).events[0].imageUrl).toBe('/images/events/foo.jpg');
  });

  it('un file assente o malformato viene saltato, e gli altri si potano lo stesso', () => {
    // La copia sotto public/ puo' legittimamente non esistere ancora; rifiutare
    // di potare le altre lascerebbe PIU' riferimenti rotti, non meno.
    const broken = path.join(dir, 'malformed.json');
    writeFileSync(broken, 'not json at all');
    const absent = path.join(dir, 'nope.json');
    const good = write('events.json', {
      events: [{ id: 'x', imageUrl: '/images/events/foo.webp' }],
    });

    const cleaned = pruneFailedImageRefs(['foo.webp'], [absent, broken, good]);

    expect(cleaned).toHaveLength(1);
    expect(cleaned[0].file).toBe(good);
    expect(JSON.parse(readFileSync(good, 'utf8')).events[0]).not.toHaveProperty('imageUrl');
    expect(readFileSync(broken, 'utf8')).toBe('not json at all');
  });

  it('non riscrive niente quando non c’e’ niente da potare', () => {
    const f = write('events.json', { events: [{ id: 'x', imageUrl: '/images/events/ok.webp' }] });
    const before = readFileSync(f, 'utf8');
    expect(pruneFailedImageRefs(['altro.webp'], [f])).toEqual([]);
    expect(readFileSync(f, 'utf8')).toBe(before);
  });

  it('serializza gli eventi potati con una riga per evento', () => {
    const f = write('events.json', {
      events: [
        { id: 'a', imageUrl: '/images/events/ko.webp' },
        { id: 'b', imageUrl: '/images/events/ok.webp' },
      ],
    });
    pruneFailedImageRefs(['ko.webp'], [f]);
    const raw = readFileSync(f, 'utf8');
    expect(raw.endsWith('}\n')).toBe(true);
    expect(raw).toBe(
      '{\n  "events": [\n    {"id":"a"},\n    {"id":"b","imageUrl":"/images/events/ok.webp"}\n  ]\n}\n',
    );
  });
});


describe('event data JSON in Git', () => {
  it('preserves metadata and escaped newlines', () => {
    const dataset = { schemaVersion: 1, events: [{ title: 'Città\nEstate' }, { title: 'été' }] };
    const json = serializeEventsDataset(dataset);
    expect(JSON.parse(json)).toEqual(dataset);
    expect(json.split('\n').filter((line) => line.startsWith('    {'))).toHaveLength(2);
  });

  it('keeps merged rewrite entries on individual lines without changing their shape', () => {
    const base = JSON.stringify({ entries: {} });
    const main = JSON.stringify({ entries: { first: { id: 'first' } } });
    const refresh = JSON.stringify({ entries: { second: { id: 'second' } } });
    const json = mergeRefreshContent('data/events-description-rewrites.json', base, main, refresh);
    expect(JSON.parse(json)).toEqual({ entries: { first: { id: 'first' }, second: { id: 'second' } } });
    expect(json.split('\n').filter((line) => line.startsWith('    "'))).toHaveLength(2);
  });

  it('warns at 80 MB and rejects over 95 MB in UTF-8 bytes', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const payload = 'é'.repeat(40_000_000);
      assertEventDataGitSize(payload, 'events.json');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('80000000'));
      expect(() => assertEventDataGitSize(payload + 'é'.repeat(7_500_001), 'events.json')).toThrow('95000002');
    } finally {
      warn.mockRestore();
    }
  });
});
