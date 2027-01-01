import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DIGESTS, renderDigestPage, renderEventDetailPage } from '@/build-plugins/eventsSeoPagesPlugin';
import { eventFixturesSummary, renderEventFixtures } from '@/build-plugins/shared/eventFixtures';
import { assemble } from '@/scripts/assemble-events-dataset.mjs';
import { collectSportFixtures, seenInCatalog } from '@/scripts/crawl-guidle-sport.mjs';
import { stampContentChanges } from '@/scripts/lib/event-content-changed.mjs';
import { createPublicEventsDataset } from '@/scripts/lib/events-dataset-split.mjs';
import { EVENT_SOURCES, slugifyEvent } from '@/scripts/lib/events-utils.mjs';
import {
  fixtureFromPage,
  guidleSportListing,
  mergeSportDays,
  parseFixtureTitle,
  placeOfFixture,
  planSportVisits,
} from '@/scripts/lib/guidle-sport.mjs';
import { SPORTS, withoutSportsDays } from '@/scripts/lib/sports-days.mjs';

const dayOffset = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const TODAY = dayOffset(0);
const MATCH_DAY = dayOffset(20);
const CRAWLED_AT = new Date().toISOString();
const RUN = { sourceName: 'Guidle', crawledAt: CRAWLED_AT };
const POSTAL_CODES = { 3818: ['BE', 'Grindelwald'], 6616: ['TI', 'Losone'], 6612: ['TI', 'Ascona'] } as Record<string, [string, string]>;
const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const LOSONE = { venue: 'Palestra Livio Vacchini', canton: 'TI', comune: 'Losone', address: { street: 'Via Arbigo 15', postalCode: '6616', locality: 'Losone' } };

const pagePath = (code: string, slug = 'unihockey-junioren', town = 'losone', section = 'sportkalender') => `/${section}/${town}/${slug}_${code}`;
const match = (code: string, time: string | undefined, home: string, away: string, over: Record<string, unknown> = {}) => ({
  sport: 'unihockey', date: MATCH_DAY, place: LOSONE,
  match: { code, url: `https://www.guidle.com/de${pagePath(code)}`, ...(time ? { time } : {}), league: 'Junioren D Regional', home, away },
  ...over,
});
/** What the reader of a match page gives for one language. */
const page = (title: string, over: Record<string, unknown> = {}) => ({
  title, startDate: MATCH_DAY, endDate: MATCH_DAY, startTime: '14:35', category: 'Sportkalender', venue: 'Palestra Livio Vacchini',
  address: { street: 'Via Arbigo 15', postalCode: '6616', locality: 'Losone' }, addressLocality: 'Losone', cantonHint: 'TI', canton: 'TI', ...over,
});

describe('titles of the sports calendar', () => {
  it.each([
    ['Unihockey Junioren D Regional: UHC Ascona — Regazzi Verbano UH Gordola II', { sport: 'unihockey', league: 'Junioren D Regional', home: 'UHC Ascona', away: 'Regazzi Verbano UH Gordola II' }],
    ['Hockey su ghiaccio 4L: SC Jungfrau Lauterbrunnen-W. — EHC Längenbühl', { sport: 'hockey-ghiaccio', league: '4L', home: 'SC Jungfrau Lauterbrunnen-W.', away: 'EHC Längenbühl' }],
    ['Basketball H3L: TV Muttenz Basket 1 H3L — BC Pratteln 1 H3L', { sport: 'basket', league: 'H3L', home: 'TV Muttenz Basket 1', away: 'BC Pratteln 1' }],
    ['Wasserball U10 - Fun League: SC Zug U10 — SC St. Gallen U10', { sport: 'pallanuoto', league: 'U10 - Fun League', home: 'SC Zug U10', away: 'SC St. Gallen U10' }],
    ['Ice Hockey: EHC Arosa — HC Blenio', { sport: 'hockey-ghiaccio', home: 'EHC Arosa', away: 'HC Blenio' }],
  ])('%s', (title, expected) => {
    expect(parseFixtureTitle(title)).toEqual(expected);
  });

  it.each(['Basketballfest: Spiel — Spass', 'Schach Liga A: Bern — Thun', 'Unihockey Junioren D Regional', 'Unihockey Turnier: Finaltag'])('leaves out %s', (title) => {
    expect(parseFixtureTitle(title)).toBeNull();
  });

  it('recognises the sports sections in the four languages and nothing else', () => {
    expect(guidleSportListing(pagePath('a'))).toEqual({ sport: 'unihockey', locale: 'de' });
    expect(guidleSportListing(pagePath('a', 'hockey-sur-glace-2l', 'begnins', 'calendrier-sportif'))).toEqual({ sport: 'hockey-ghiaccio', locale: 'fr' });
    expect(guidleSportListing(pagePath('a', 'ice-hockey-4l', 'grindelwald', 'sports-calendar'))).toEqual({ sport: 'hockey-ghiaccio', locale: 'en' });
    expect(guidleSportListing('/veranstaltungen/losone/unihockey-turnier_a')).toBeNull();
    expect(guidleSportListing(pagePath('a', 'schach-liga-a'))).toBeNull();
  });
});

describe('place of a match', () => {
  it('reads the town in the name of the hall when the page has none, never in the teams', () => {
    expect(placeOfFixture(
      { venue: 'Sportzentrum Grindelwald, 3818 Grindelwald BE', addressLocality: 'Schweiz (Ortsangabe folgt)', geo: { lat: 46.818188, lng: 8.227512 } },
      pagePath('a', 'hockey-su-ghiaccio-4l-sc-jungfrau-lauterbrunnen', 'schweiz-ortsangabe-folgt'),
      POSTAL_CODES,
    )).toEqual({ venue: 'Sportzentrum Grindelwald', canton: 'BE', comune: 'Grindelwald', address: { postalCode: '3818', locality: 'Grindelwald' } });
  });

  it('takes the town of the address and keeps the point of the hall', () => {
    const geo = { lat: 46.168, lng: 8.76 };
    expect(placeOfFixture({ venue: 'Palestra Livio Vacchini', address: LOSONE.address, addressLocality: 'Losone', cantonHint: 'TI', geo }, pagePath('a'), POSTAL_CODES))
      .toEqual({ ...LOSONE, geo });
  });

  it('leaves out a hall abroad, which the source puts in the middle of Switzerland', () => {
    expect(placeOfFixture({ venue: 'Seehallenbad Bregenz', addressLocality: 'Schweiz (Ortsangabe folgt)', geo: { lat: 46.818188, lng: 8.227512 } }, pagePath('a', 'wasserball-u10', 'schweiz-ortsangabe-folgt'), POSTAL_CODES)).toBeNull();
  });

  it('leaves out a match without a hall', () => {
    expect(placeOfFixture({ address: LOSONE.address, addressLocality: 'Losone', cantonHint: 'TI' }, pagePath('a'), POSTAL_CODES)).toBeNull();
  });
});

describe('a page of the calendar', () => {
  const read = (over: Record<string, unknown>, title = 'Unihockey Junioren D Regional: UHC Ascona — Regazzi Verbano') => {
    const { cantonHint, addressLocality, ...event } = page(title, over) as Record<string, any>;
    return fixtureFromPage({ code: 'a', url: 'https://www.guidle.com/de/x_a', mapped: { event, cantonHint, addressLocality }, pathSuffix: pagePath('a'), postalCodes: POSTAL_CODES });
  };

  it('becomes a match with its day, hour, teams and hall', () => {
    expect(read({})).toEqual({
      sport: 'unihockey', date: MATCH_DAY, place: LOSONE,
      match: { code: 'a', url: 'https://www.guidle.com/de/x_a', time: '14:35', league: 'Junioren D Regional', home: 'UHC Ascona', away: 'Regazzi Verbano' },
    });
  });

  it('does not publish midnight as an hour: the source writes it when the hour is not set', () => {
    expect(read({ startTime: '00:00' })?.match).not.toHaveProperty('time');
  });

  it('is left out without teams or without a day', () => {
    expect(read({}, 'Unihockey Finaltag')).toBeNull();
    expect(read({ startDate: undefined })).toBeNull();
  });
});

describe('sports days', () => {
  const first = match('a', '14:35', 'UHC Ascona', 'Regazzi Verbano');
  const second = match('b', '09:00', 'UH Eagles Sementina', 'UHC Ascona');
  const [day] = mergeSportDays([], { fixtures: [first, second] }, RUN);

  it('puts the matches of a sport in a hall on a day in one event, in order of hour', () => {
    expect(day).toMatchObject({
      id: `guidle-sport:${MATCH_DAY}-unihockey-palestra-livio-vacchini-losone`,
      title: 'Unihockey: Palestra Livio Vacchini',
      titleByLocale: { it: 'Unihockey: Palestra Livio Vacchini', en: 'Floorball: Palestra Livio Vacchini', de: 'Unihockey: Palestra Livio Vacchini', fr: 'Unihockey : Palestra Livio Vacchini' },
      startDate: MATCH_DAY, endDate: MATCH_DAY, startTime: '09:00', category: 'Sport', comune: 'Losone', canton: 'TI',
      sourceKey: 'guidle-sport', url: second.match.url,
    });
    expect(day.fixtures.map((entry: { code: string }) => entry.code)).toEqual(['b', 'a']);
  });

  it('keeps hall, sport and day apart', () => {
    const days = mergeSportDays([], {
      fixtures: [first, { ...second, sport: 'basket' }, { ...match('c', '10:00', 'A', 'B'), place: { ...LOSONE, venue: 'Scuola media' } }, { ...match('d', '10:00', 'A', 'B'), date: dayOffset(21) }],
    }, RUN);
    expect(new Set(days.map((row) => row.id)).size).toBe(4);
  });

  it('adds a match read later without changing the address of the day', () => {
    const [grown] = mergeSportDays([day], { fixtures: [match('c', '08:00', 'UHC Lugano', 'UHC Ascona')] }, RUN);
    expect(grown.id).toBe(day.id);
    expect(slugifyEvent(grown)).toBe(slugifyEvent(day));
    expect(grown.fixtures).toHaveLength(3);
    expect(grown.startTime).toBe('08:00');
  });

  it('moves a postponed match to its new day', () => {
    const moved = { ...second, date: dayOffset(27) };
    const rows = mergeSportDays([day], { fixtures: [moved] }, RUN);
    const byDate = Object.fromEntries(rows.map((row) => [row.startDate, row]));
    expect(byDate[MATCH_DAY]).toMatchObject({ id: day.id, startTime: '14:35', url: first.match.url });
    expect(byDate[MATCH_DAY].fixtures.map((entry: { code: string }) => entry.code)).toEqual(['a']);
    expect(byDate[dayOffset(27)].fixtures.map((entry: { code: string }) => entry.code)).toEqual(['b']);
  });

  it('keeps the page of a day left without matches, as cancelled, and takes the mark off if one comes back', () => {
    const [empty] = mergeSportDays([day], { fixtures: [], goneCodes: ['a', 'b'] }, RUN);
    expect(empty).toMatchObject({ id: day.id, fixtures: [], eventStatus: 'cancelled' });
    const [back] = mergeSportDays([empty], { fixtures: [first] }, RUN);
    expect(back).not.toHaveProperty('eventStatus');
    expect(back.fixtures).toHaveLength(1);
  });

  it('dates the change of a day whose matches changed', () => {
    const before = [{ ...day, contentChangedAt: dayOffset(-9) }];
    const [same] = stampContentChanges([{ ...day, crawledAt: dayOffset(1) }], before, TODAY);
    const [grown] = stampContentChanges(mergeSportDays([day], { fixtures: [match('c', '20:00', 'A', 'B')] }, RUN), before, TODAY);
    expect(same.contentChangedAt).toBe(dayOffset(-9));
    expect(grown.contentChangedAt).toBe(TODAY);
  });
});

describe('order of the reading', () => {
  const entry = (code: string, town: string, lastmod: string) => ({ code, locale: 'de', pathSuffix: pagePath(code, 'unihockey-junioren', town), lastmod });
  const [day] = mergeSportDays([], { fixtures: [match('a', '14:35', 'UHC Ascona', 'Regazzi Verbano')] }, RUN);

  it('reads the changed matches first, then Ticino, then the rest from the latest change', () => {
    const catalog = [entry('old', 'bern', '2026-06-01'), entry('new', 'bern', '2026-12-01'), entry('ti', 'losone', '2026-05-01'), entry('a', 'losone', '2026-12-30'), entry('read', 'bern', '2026-12-02')];
    const plan = planSportVisits(catalog, [day], { a: '2026-11-01', read: '2026-12-02' }, TODAY);
    expect(plan.map((item) => item.code)).toEqual(['a', 'ti', 'new', 'old']);
  });

  it('asks the page of a match that left the sitemap, unless it is already played', () => {
    expect(planSportVisits([], [day], { a: '2026-11-01' }, TODAY)).toMatchObject([{ code: 'a', locale: 'de', pathSuffix: pagePath('a') }]);
    expect(planSportVisits([], [day], { a: '2026-11-01' }, dayOffset(40))).toEqual([]);
    expect(planSportVisits([entry('a', 'losone', '2026-12-30')], [day], {}, dayOffset(40))).toEqual([]);
  });

  it('leaves the other listings of the portal to the events crawler', () => {
    expect(planSportVisits([{ code: 'x', locale: 'de', pathSuffix: '/veranstaltungen/losone/konzert_x', lastmod: null }], [], {}, TODAY)).toEqual([]);
  });
});

describe('a run over the match pages', () => {
  const entry = (code: string) => ({ code, locale: 'de', pathSuffix: pagePath(code), lastmod: '2026-12-30' });
  const reader = (pages: Record<string, unknown>) => vi.fn(async (pathSuffix: string) => {
    const answer = pages[pathSuffix.split('_').at(-1) as string];
    if (answer instanceof Error) throw answer;
    return typeof answer === 'number' ? { status: answer, undated: false, data: null } : { status: 200, undated: false, data: answer };
  });
  const run = (plan: unknown[], fetchLocale: unknown, over: Record<string, unknown> = {}) => collectSportFixtures({
    plan, rows: [], seen: {}, fetchLocale, postalCodes: POSTAL_CODES, today: TODAY, ...over,
  } as never);

  it('reads each match once and remembers the played ones too', async () => {
    const fetchLocale = reader({
      a: page('Unihockey Junioren D Regional: UHC Ascona — Regazzi Verbano'),
      b: page('Unihockey Junioren D Regional: UHC Lugano — UHC Ascona', { startDate: dayOffset(-3), endDate: dayOffset(-3) }),
    });
    const batch = await run([entry('a'), entry('b')], fetchLocale);
    expect(fetchLocale).toHaveBeenCalledTimes(2);
    expect(batch).toMatchObject({ visited: 2, ended: 1, failures: 0, blocked: false, seen: { a: '2026-12-30', b: '2026-12-30' } });
    expect(batch.fixtures.map((fixture: { match: { code: string } }) => fixture.match.code)).toEqual(['a']);
  });

  it('asks again on the next run a page that did not answer', async () => {
    const batch = await run([entry('a')], reader({ a: 503 }));
    expect(batch).toMatchObject({ visited: 1, failures: 1, seen: {} });
  });

  it('withdraws a published match only when its page is gone in every language', async () => {
    const rows = mergeSportDays([], { fixtures: [match('a', '14:35', 'UHC Ascona', 'Regazzi Verbano')] }, RUN);
    const fetchLocale = reader({ a: 404 });
    const batch = await run([entry('a')], fetchLocale, { rows });
    expect(fetchLocale).toHaveBeenCalledTimes(4);
    expect(batch.goneCodes).toEqual(['a']);
  });

  it('stops at the first refusal and keeps what it has read', async () => {
    const refusal = Object.assign(new Error('guidle answered 403'), { name: 'GuidleBlockedResponseError' });
    const fetchLocale = reader({ a: page('Unihockey Junioren D Regional: UHC Ascona — Regazzi Verbano'), b: refusal, c: page('x') });
    const batch = await run([entry('a'), entry('b'), entry('c')], fetchLocale);
    expect(batch).toMatchObject({ blocked: true, visited: 1, seen: { a: '2026-12-30' } });
    expect(batch.fixtures).toHaveLength(1);
    expect(fetchLocale).toHaveBeenCalledTimes(2);
  });

  it('stops at the limit and at the time budget', async () => {
    const pages = { a: page('Unihockey Junioren D Regional: UHC Ascona — Regazzi Verbano'), b: page('Unihockey Junioren D Regional: A — B') };
    expect(await run([entry('a'), entry('b')], reader(pages), { limit: 1 })).toMatchObject({ visited: 1, timeBudgetReached: false });
    expect(await run([entry('a')], reader(pages), { deadline: Date.now() - 1 })).toMatchObject({ visited: 0, timeBudgetReached: true });
  });

  it('refreshes the published matches of a slice at its ceiling and leaves the new ones in the queue', async () => {
    const rows = mergeSportDays([], { fixtures: [match('a', '14:35', 'UHC Ascona', 'Regazzi Verbano')] }, RUN);
    const plan = planSportVisits([entry('b'), entry('a')], rows, { a: '2026-11-01' }, TODAY);
    const fetchLocale = reader({
      a: page('Unihockey Junioren D Regional: UHC Ascona — Regazzi Verbano', { startTime: '17:00' }),
      b: page('Unihockey Junioren D Regional: UHC Lugano — UHC Ascona'),
    });
    const batch = await run(plan, fetchLocale, { rows, newLimit: 0 });
    expect(batch).toMatchObject({ visited: 1, seen: { a: '2026-12-30' } });
    expect(mergeSportDays(rows, batch, RUN)[0].fixtures).toMatchObject([{ code: 'a', time: '17:00' }]);
    expect(await run(plan, fetchLocale, { rows, newLimit: 1 })).toMatchObject({ visited: 2 });
  });

  it('forgets the pages the source no longer lists', () => {
    expect(seenInCatalog({ a: '1', b: '2' }, [{ code: 'b' }])).toEqual({ b: '2' });
  });
});

describe('sports days on the site', () => {
  const days = mergeSportDays([], {
    fixtures: [match('a', '14:35', 'UHC Ascona', 'Regazzi Verbano <II>'), match('b', undefined, 'UH Eagles Sementina', 'UHC St. Gallen')],
  }, RUN);
  let root: string;
  let event: any;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'guidle-sport-'));
    const sliceDir = path.join(root, 'data', 'events', 'by-source');
    const datasetPath = path.join(root, 'data', 'events.json');
    fs.mkdirSync(sliceDir, { recursive: true });
    fs.writeFileSync(datasetPath, JSON.stringify({ schemaVersion: 1, generatedAt: CRAWLED_AT, events: [] }));
    fs.writeFileSync(path.join(sliceDir, 'guidle-sport.json'), JSON.stringify({ source: 'guidle-sport', assembledAt: CRAWLED_AT, events: days }));
    ({ events: [event] } = assemble({ sliceDir, datasetPath }) as { events: any[] });
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('has a source of its own with the name of the portal', () => {
    expect(EVENT_SOURCES['guidle-sport']).toMatchObject({ key: 'guidle-sport', label: 'Guidle' });
  });

  it('reaches the dataset with its matches and its four titles', () => {
    expect(event.fixtures).toEqual(days[0].fixtures);
    expect(event.titleByLocale).toEqual(days[0].titleByLocale);
    expect(event.comune).toBe('Losone');
  });

  it('stays out of the public copy and of the selections that pick a few events', () => {
    const concert = { ...event, id: 'guidle:x', title: 'Concerto', fixtures: undefined };
    expect(withoutSportsDays([event, concert])).toEqual([concert]);
    expect(createPublicEventsDataset({ generatedAt: CRAWLED_AT, events: [event, concert] }, TODAY).events.map((item: { id: string }) => item.id)).toEqual(['guidle:x']);
  });

  it.each(LOCALES)('shows the list of the matches on the page (%s)', (locale) => {
    const { html, wordCount } = renderEventDetailPage({
      locale, event, comune: 'Losone', eventSlug: slugifyEvent(event), sameComuneEvents: [], dateStamp: TODAY, distDir: '', detailHref: () => null,
    } as never);
    const list = /<section[^>]*data-event-fixtures>.*?<\/section>/su.exec(html)?.[0] ?? '';
    expect(list.match(/<li/g)).toHaveLength(2);
    expect(list).toContain('14:35 · Junioren D Regional');
    expect(list).toContain('UHC Ascona – Regazzi Verbano &lt;II&gt;');
    expect(list).toContain('UH Eagles Sementina – UHC St. Gallen');
    expect(list).toContain('href="https://www.guidle.com/de/sportkalender/losone/unihockey-junioren_a?utm_source=frontaliereticino');
    const description = /<meta[^>]*name="?description"?[^>]*content="([^"]+)"/u.exec(html)?.[1] ?? '';
    expect(description).toContain(`. ${SPORTS.unihockey[locale]}, 2 ${{ it: 'partite:', en: 'matches:', de: 'Spiele:', fr: 'matchs :' }[locale]} 14:35 UHC Ascona`);
    expect(wordCount).toBeGreaterThan(50);
  });

  it('comes after the other events in a list of cards', () => {
    const concert = { ...event, id: 'guidle:x', title: 'Concerto serale', titleByLocale: undefined, fixtures: undefined, sport: undefined, startDate: dayOffset(21), endDate: dayOffset(21) };
    const { html } = renderDigestPage({ def: DIGESTS[0], locale: 'it', canton: 'TI', events: [event, concert], dateStamp: TODAY, distDir: '' } as never);
    const cards = html.slice(html.indexOf('ev-grid'));
    expect(cards.indexOf('Concerto serale')).toBeGreaterThan(0);
    expect(cards.indexOf('Concerto serale')).toBeLessThan(cards.indexOf('Unihockey: Palestra Livio Vacchini'));
    expect(cards).toContain('Unihockey, 2 partite: 14:35 UHC Ascona');
  });

  it('adds nothing to any other event, nor to a day without matches', () => {
    expect(renderEventFixtures({}, 'it', String)).toBe('');
    expect(eventFixturesSummary({}, 'it')).toBe('');
    expect(renderEventFixtures({ sport: 'unihockey', fixtures: [] }, 'it', String)).toBe('');
    expect(eventFixturesSummary({ sport: 'unihockey', fixtures: [] }, 'it')).toBe('');
  });

  it('counts one match in the singular', () => {
    const [single] = mergeSportDays([], { fixtures: [match('a', '14:35', 'UHC Ascona', 'Regazzi Verbano')] }, RUN);
    expect(LOCALES.map((locale) => eventFixturesSummary(single, locale))).toEqual([
      'Unihockey, 1 partita: 14:35 UHC Ascona – Regazzi Verbano',
      'Floorball, 1 match: 14:35 UHC Ascona – Regazzi Verbano',
      'Unihockey, 1 Spiel: 14:35 UHC Ascona – Regazzi Verbano',
      'Unihockey, 1 match : 14:35 UHC Ascona – Regazzi Verbano',
    ]);
  });
});
