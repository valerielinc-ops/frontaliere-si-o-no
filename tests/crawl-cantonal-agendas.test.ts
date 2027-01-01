/**
 * Cantonal agenda crawlers added in P9a (fr.ch, nw.ch, ow.ch, stadtluzern.ch)
 * on the shared createAgendaCrawler factory. Pure parsing only — no network.
 * Fixtures under tests/fixtures/events-agendas/ are trimmed real responses
 * captured on 2026-10-05 (the Luzern `<author>` contact is redacted).
 */
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseFribourgEventsFeed, parseFeedDateTime, parseFeedGps, FEED_URL } from '../scripts/crawl-fr-agenda.mjs';
import {
  parseIcmsAnlaesseHtml,
  parseIcmsTermineRss,
  parseIcmsTime,
  parseRssEventDate,
  isValidClockTime,
  failIfSourceUnreachable,
  isPublicMunicipalEvent,
  keepNextOfSeries,
  parseIcmsEventDetail,
  addIcmsEventDetails,
} from '../scripts/lib/icms-agenda.mjs';
import { ICMS_AGENDAS, parserFor, readIdsOfSlice } from '../scripts/crawl-icms-agenda.mjs';
import { EVENT_SOURCES, hasConfidentPrice } from '../scripts/lib/events-utils.mjs';

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, 'fixtures', 'events-agendas', name), 'utf8');

describe('EVENT_SOURCES entries for the cantonal agendas', () => {
  it.each([
    ['fr-agenda', 'FR'],
    ['nw-agenda', 'NW'],
    ['ow-agenda', 'OW'],
    ['lu-stadt-agenda', 'LU'],
    ['chur-agenda', 'GR'],
    ['herisau-agenda', 'AR'],
    ['schwyz-agenda', 'SZ'],
  ])('%s is a canton-scoped source (%s)', (key, canton) => {
    expect(EVENT_SOURCES[key]).toMatchObject({ key, canton });
    expect(EVENT_SOURCES[key].homepage).toMatch(/^https:\/\//);
  });

  it('every iCMS agenda has a matching source entry and parser', () => {
    for (const key of Object.keys(ICMS_AGENDAS)) {
      expect(EVENT_SOURCES[key]?.key).toBe(key);
      expect(typeof parserFor(key)).toBe('function');
    }
    expect(() => parserFor('nope')).toThrow(/unknown iCMS agenda/);
  });

  it('uses the current explicit iCMS route for the Nidwalden agenda', () => {
    expect(ICMS_AGENDAS['nw-agenda'].url).toBe('https://www.nw.ch/index.php/anlaesseaktuelles');
  });

  it('fetches the State of Fribourg events feed', () => {
    expect(FEED_URL).toBe('https://www.fr.ch/evenements/rss.xml');
  });
});

describe('fr.ch events feed', () => {
  const events = parseFribourgEventsFeed(fixture('fr-ch-evenements.xml'));

  it('maps the structured event fields of each item', () => {
    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({
      id: 'fr-agenda:bouger-decouvrir-partager-un-apres-midi-pour-les-60',
      title: 'Bouger, découvrir, partager : un après-midi pour les 60+',
      startDate: '2026-10-10',
      startTime: '13:30',
      endTime: '18:00',
      category: 'Manifestation',
      description: expect.stringContaining('Pro Senectute Fribourg'),
      venue: 'Murten',
      comune: 'Murten',
      comuneMatch: 'exact',
      canton: 'FR',
      url: 'https://www.fr.ch/dsas/ssp/evenements/bouger-decouvrir-partager-un-apres-midi-pour-les-60',
      address: { street: 'Wilerweg 53', postalCode: '3280', locality: 'Murten' },
      geo: { lat: 46.9232041, lng: 7.1240511 },
      organizer: { '@type': 'Organization', name: 'Service de la santé publique' },
    });
  });

  it('keeps a multi-day range and decodes entities in the organizer', () => {
    expect(events[1]).toMatchObject({
      id: 'fr-agenda:corpus-v-le-corps-liquide',
      startDate: '2026-11-27',
      endDate: '2027-02-28',
      startTime: '11:00',
      canton: 'FR',
      comune: 'Fribourg',
    });
    expect(events[1].organizer.name).toBe('Musée d’art et d’histoire MAHF & Espace Jean Tinguely – Niki de Saint Phalle');
  });

  it('skips an item without a usable start date instead of guessing one', () => {
    const xml = `<rss><channel>
      <item><title>Sans date</title><link>https://www.fr.ch/x/evenements/sans-date</link></item>
      <item><title>Date fausse</title><link>https://www.fr.ch/x/evenements/fausse</link><event:startDate>2026-02-31T10:00:00+01:00</event:startDate></item>
      <item><title>Hors domaine</title><link>https://example.org/evenements/x</link><event:startDate>2026-10-10T10:00:00+02:00</event:startDate></item>
    </channel></rss>`;
    expect(parseFribourgEventsFeed(xml)).toEqual([]);
    expect(parseFribourgEventsFeed('not xml <<<')).toEqual([]);
  });

  it('rejects an impossible time instead of publishing it', () => {
    expect(parseFeedDateTime('2026-10-10T25:99:00+02:00')).toBeNull();
    expect(parseFeedDateTime('2026-10-10T23:60:00+02:00')).toBeNull();
    const xml = `<rss><channel><item><title>Ora impossibile</title><link>https://www.fr.ch/x/evenements/ora</link><event:startDate>2026-10-10T24:00:00+02:00</event:startDate></item></channel></rss>`;
    expect(parseFribourgEventsFeed(xml)).toEqual([]);
  });

  it('reads the date in the feed offset, never through UTC', () => {
    expect(parseFeedDateTime('2026-10-10T00:30:00+02:00')).toEqual({ day: '2026-10-10', time: '00:30' });
    expect(parseFeedDateTime('2026-10-10T00:00:00+02:00')).toEqual({ day: '2026-10-10', time: undefined });
    expect(parseFeedDateTime('')).toBeNull();
  });

  it('accepts only a sane coordinate pair', () => {
    expect(parseFeedGps('46.80,7.15')).toEqual({ lat: 46.8, lng: 7.15 });
    expect(parseFeedGps('46.80')).toBeUndefined();
    expect(parseFeedGps('146.80,7.15')).toBeUndefined();
  });
});

describe('iCMS municipal agendas (chur.ch, herisau.ch, gemeindeschwyz.ch)', () => {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const today = day(0);
  const parse = (sourceKey: string, canton: string, rows: Record<string, unknown>[]) => {
    const data = rows.map((row, index) => ({ id: String(index + 1), _datumVon: day(5), ...row }));
    const html = `<div data-entities="${JSON.stringify({ data }).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></div>`;
    return parseIcmsAnlaesseHtml(html, { sourceKey, canton, origin: 'https://www.example.ch', today });
  };

  it.each([
    ['Rickenbach b. Schwyz', 'Schwyz'],
    ['Seewen SZ', 'Schwyz'],
    ['Seewen', 'Schwyz'],
    ['Brunnen', undefined],
  ])('never attributes %s to a namesake in another canton', (locality, comune) => {
    const [event] = parse('schwyz-agenda', 'SZ', [{ name: 'Konzert', _ort: locality }]);
    expect(event.canton).toBe('SZ');
    expect(event.comune).toBe(comune);
  });

  it('files the former municipalities of Chur under Chur', () => {
    const events = parse('chur-agenda', 'GR', ['Chur', 'Haldenstein', 'Maladers', 'Praden', 'Tschiertschen']
      .map((locality) => ({ name: `Fest ${locality}`, _ort: locality })));
    expect(events.map((event) => event.comune)).toEqual(Array(5).fill('Chur'));
    expect(events[0].url).toBe('https://www.example.ch/anlaesseaktuelles/1');
  });

  it('drops the rows that invite nobody and keeps the events that share a word with them', () => {
    for (const title of [
      'Abstimmungen', 'Abstimmung vom 06.06.2027', 'Wahlen (1. Wahlgang) vom 4. April 2027', 'Weihnachtsferien',
      'Gemeindeversammlung vom 7. April 2027', 'Einwohnerratssitzung - Ausfall', 'Altpapier', 'Grüngutsammlung',
      'Die Papier-/Kartonsammlung fällt aus', 'Die Kehrichtabfuhr fällt aus', 'Ersatzabfuhr', 'Christbäume',
      'Recycling Chammerholz geschlossen',
    ]) expect(isPublicMunicipalEvent(title), title).toBe(false);
    for (const title of [
      'Öffentliche Führung "Die Sammlung Ulmberg. Meisterwerke der Moderne"', 'Sportferienkurs Theater in Chur (9-15 Jahre)',
      'Gemeinsam Ferien entdecken am Grosselterntag', 'Ferienabenteuer damals und heute', 'Wahlfeier Regierungsrat',
      'Wochenmarkt', 'Kronen-Pass: Sammeln und Gratis-Eintritt holen',
    ]) expect(isPublicMunicipalEvent(title), title).toBe(true);
  });

  it('drops past rows and keeps an event that is still running', () => {
    const events = parse('schwyz-agenda', 'SZ', [
      { name: 'Vergangen', _datumVon: day(-400) },
      { name: 'Ausstellung', _datumVon: day(-30), _datumBis: day(3) },
    ]);
    expect(events.map((event) => event.title)).toEqual(['Ausstellung']);
  });

  it('publishes only the next date of a series, as a single day, and every date of a short run', () => {
    const row = (title: string, venue: string, offset: number) => ({ title, venue, startDate: day(offset) });
    const weekly = [21, 7, 14, 28].map((offset) => row('SprachTreff', 'Bibliothek', offset));
    const elsewhere = row('SprachTreff', 'Kulturhaus', 9);
    const play = [3, 4, 5].map((offset) => row('Rotkäppchen', 'Theater', offset));
    const kept = keepNextOfSeries([...weekly, elsewhere, ...play]);
    expect(kept.filter((event) => event.title === 'Rotkäppchen')).toHaveLength(3);
    expect(kept.filter((event) => event.title === 'SprachTreff')).toEqual([weekly[1], elsewhere]);
    expect(kept.some((event) => 'endDate' in event || 'recurring' in event)).toBe(false);
  });
});

describe('iCMS event pages', () => {
  const page = (lines: string[], body = '') => `<main><div class="icms-lead-container">${lines.join('<br>')}</div>
    <div class="icms-text-container"><div class="icms-wysiwyg">${body}</div></div>
    <address>Erika Muster, <a href="mailto:erika@example.ch">erika@example.ch</a>, 041 000 00 00</address></main>`;
  const schwyz = page(
    ['Schulhaus Mythen', 'Bergstrasse 7', '6432 Rickenbach b. Schwyz', '14. Jan. 2027, 19.00 Uhr - 21.00 Uhr'],
    'Kurs f&uuml;r alle. Anmeldung: kurs@example.ch oder 041 000 00 00',
  );

  it('reads time, street and postal code, and never the contact', () => {
    expect(parseIcmsEventDetail(schwyz)).toEqual({
      startTime: '19:00', endTime: '21:00', street: 'Bergstrasse 7', postalCode: '6432', locality: 'Rickenbach b. Schwyz',
    });
    const withText = parseIcmsEventDetail(schwyz, { text: true });
    expect(withText?.description).toBe('Kurs für alle. Anmeldung: oder');
    expect(JSON.stringify(withText)).not.toMatch(/Muster|@|041/);
  });

  it('does not take the venue for a street, nor midnight for a time', () => {
    expect(parseIcmsEventDetail(page(['Dorfplatz', '6383 Dallenwil', '3. Apr. 2027, 0.00 Uhr'])))
      .toEqual({ postalCode: '6383', locality: 'Dallenwil' });
    expect(parseIcmsEventDetail('<main>Seite nicht gefunden</main>')).toBeNull();
  });

  it('reads an end hour only when it closes the same day', () => {
    const endOf = (line: string) => parseIcmsEventDetail(page(['Dorfplatz', '6383 Dallenwil', line]))?.endTime;
    expect(endOf('3. Apr. 2027, 9.30 Uhr – 11.00 Uhr')).toBe('11:00');
    expect(endOf('3. Apr. 2027, 19.00 Uhr')).toBeUndefined();
    expect(endOf('3. Apr. 2027, 19.00 Uhr - 1.00 Uhr')).toBeUndefined();
    expect(endOf('3. Apr. 2027, 19.00 Uhr - 4. Apr. 2027, 21.00 Uhr')).toBeUndefined();
  });

  const event = (id: string, startDate: string, extra = {}) => ({
    id, title: id, startDate, url: `https://www.example.ch/${id}`, address: { locality: 'Schwyz' }, ...extra,
  });
  const options = { sourceKey: 'schwyz-agenda', delayMs: 0, today: '2027-01-01' };

  it('reads the nearest unread pages within the limit and carries known facts over', async () => {
    const fetchHtml = vi.fn(async () => schwyz);
    const events = [event('late', '2027-03-01'), event('known', '2027-01-02'), event('near', '2027-01-05', { startTime: '18:00' })];
    const known = {
      ...events[1], startTime: '10:00', endTime: '11:30', address: { street: 'Hauptplatz 1', locality: 'Schwyz' }, sourceDescriptionHash: 'a'.repeat(64),
    };
    const { events: out, readIds } = await addIcmsEventDetails(events, {
      ...options, previousEvents: [known], readIds: ['known', 'gone'], priceReadIds: ['known', 'gone'], fetchHtml, limit: 1,
    });
    expect(fetchHtml.mock.calls).toEqual([['https://www.example.ch/near']]);
    expect(readIds).toEqual(['known', 'near']);
    expect(out[0]).toEqual(events[0]);
    expect(out[1]).toEqual(known);
    expect(out[2]).toMatchObject({ startTime: '18:00', address: { street: 'Bergstrasse 7', postalCode: '6432', locality: 'Schwyz' } });
    // The page ends at 21:00 an event it starts at 19:00, not the listing's 18:00.
    expect(out[2]).not.toHaveProperty('endTime');
  });

  it('reads the price of the «Preis» row, and no other amount of the page', () => {
    const priceOf = (value: string) => parseIcmsEventDetail(
      `${schwyz}<dl><dt>Organisator</dt><dd>Abo CHF 99.00</dd><dt>Preis</dt><dd>${value}</dd><dt>Sonstiges</dt><dd>Parkplatz CHF 2.00</dd></dl>`,
      { sourceKey: 'schwyz-agenda' },
    )?.price;
    const price = { currency: 'CHF', isFree: false, priceSource: 'schwyz-agenda', priceField: 'preis-tariff' };
    expect(priceOf('CHF 28.00')).toEqual({ ...price, amount: 28, priceField: 'preis-exact' });
    expect(priceOf('<div class="icms-wysiwyg">CHF 15.00 / 12.00<br /> Kinder und Jugendliche bis 18 Jahre kostenlos</div>')).toEqual({ ...price, amount: 12 });
    expect(priceOf('CHF 5 / 2.50')).toEqual({ ...price, amount: 2.5 });
    expect(priceOf('<div class="icms-wysiwyg">frei</div>')).toEqual({ ...price, amount: 0, isFree: true });
    for (const unread of ['', 'auf Anfrage', 'CHF 0.00 bis 20.00']) expect(priceOf(unread)).toBeUndefined();
    expect(hasConfidentPrice(priceOf('CHF 28.00'))).toBe(true);
  });

  it('reads once more, after the unread pages, the ones read before the price was, and loses no fact meanwhile', async () => {
    const withPrice = `${schwyz}<dl><dt>Preis</dt><dd>CHF 28.00</dd></dl>`;
    const listed = [event('old1', '2027-01-02'), event('old2', '2027-01-03'), event('new1', '2027-02-01')];
    const facts = { startTime: '19:00', endTime: '21:00', address: { street: 'Bergstrasse 7', postalCode: '6432', locality: 'Schwyz' } };
    let state = { events: listed.slice(0, 2).map((row) => ({ ...row, ...facts })), readIds: ['old1', 'old2'], priceReadIds: [] as string[] };
    const asked: string[] = [];
    for (let run = 0; run < 3; run += 1) {
      state = await addIcmsEventDetails(listed, {
        ...options, ...state, previousEvents: state.events, limit: 2, fetchHtml: async (url: string) => { asked.push(url.split('/').at(-1)!); return withPrice; },
      });
      for (const row of state.events.slice(0, 2)) expect(row).toMatchObject(facts);
    }
    expect(asked).toEqual(['new1', 'old1', 'old2']);
    expect(state.events.map((row: { price?: { amount: number } }) => row.price?.amount)).toEqual([28, 28, 28]);
  });

  it('stops after three unreadable pages in a row and keeps every listing row', async () => {
    const fetchHtml = vi.fn(async () => null);
    const events = [1, 2, 3, 4, 5].map((n) => event(`e${n}`, `2027-01-0${n}`));
    expect(await addIcmsEventDetails(events, { ...options, fetchHtml })).toEqual({ events, readIds: [], priceReadIds: [] });
    expect(fetchHtml).toHaveBeenCalledTimes(3);
  });

  it('reads a page again when the slice that held its facts is gone', async () => {
    const fetchHtml = vi.fn(async () => schwyz);
    const { events: out } = await addIcmsEventDetails([event('a', '2027-01-02')], { ...options, readIds: ['a'], fetchHtml });
    expect(out[0].address?.postalCode).toBe('6432');
  });

  it('trusts the list of read pages only with the slice it was written with', () => {
    const slice = { assembledAt: '2027-01-02T06:00:00.000Z', events: [] };
    expect(readIdsOfSlice({ sliceAssembledAt: slice.assembledAt, readIds: ['a'] }, slice)).toEqual(['a']);
    expect(readIdsOfSlice({ sliceAssembledAt: '2027-01-01T06:00:00.000Z', readIds: ['a'] }, slice)).toEqual([]);
    // Lists saved before this rule carry no slice: every page is read again.
    expect(readIdsOfSlice({ readIds: ['a'] }, slice)).toEqual([]);
    expect(readIdsOfSlice({ readIds: ['a'] }, {})).toEqual([]);
    expect(readIdsOfSlice({ sliceAssembledAt: slice.assembledAt, readIds: ['a'] }, slice, 'priceReadIds')).toEqual([]);
  });
});

describe('iCMS "Anlässe" page (nw.ch / ow.ch)', () => {
  const source = { sourceKey: 'nw-agenda', canton: 'NW', origin: 'https://www.nw.ch' };
  const events = parseIcmsAnlaesseHtml(fixture('nw-anlaesseaktuelles.html'), source);

  it('reads the events table and ignores the other data-entities tables', () => {
    expect(events.map((event) => event.id)).toEqual([
      'nw-agenda:88340', expect.stringMatching(/^nw-agenda:\d+$/), expect.stringMatching(/^nw-agenda:\d+$/), expect.stringMatching(/^nw-agenda:\d+$/),
    ]);
    expect(events[0]).toEqual({
      id: 'nw-agenda:88340',
      title: 'Montags-Jass Stans',
      startDate: '2026-10-05',
      startTime: '13:30',
      venue: 'Pfarreiheim, Stans',
      comune: 'Stans',
      comuneMatch: 'exact',
      canton: 'NW',
      url: 'https://www.nw.ch/anlaesseaktuelles/88340',
      address: { locality: 'Stans' },
      organizer: { '@type': 'Organization', name: 'Frauen Gemeinschaft Stans' },
    });
  });

  it('keeps a multi-day range and strips a postal-code prefix from the locality', () => {
    expect(events[1]).toMatchObject({ startDate: '2026-09-26', endDate: '2026-10-11', comune: 'Emmetten', canton: 'NW' });
    expect(events[2]).toMatchObject({ comune: 'Stans', address: { locality: 'Stans' }, startTime: '17:00' });
  });

  it('keeps the agenda canton when the locality names no comune', () => {
    // "Flüeli Ranft" is a locality of Sachseln (OW), not a municipality name:
    // no comune can be named, so the agenda's own canton stands.
    expect(events[3]).toMatchObject({ canton: 'NW', address: { locality: 'Flüeli Ranft' } });
    expect(events[3].comune).toBeUndefined();
  });

  it('attributes a row to the canton of the comune its locality names', () => {
    const row = { id: '1', name: '<a href="/_rte/anlass/1">Konzert</a>', _datumVon: '2026-10-10', _ort: 'Sachseln' };
    const html = `<div data-entities="${JSON.stringify({ data: [row] }).replace(/"/g, '&quot;')}"></div>`;
    expect(parseIcmsAnlaesseHtml(html, source)[0]).toMatchObject({ comune: 'Sachseln', canton: 'OW' });
  });

  it.each([
    ['nw-agenda', 'NW', 'https://www.nw.ch', 'https://www.nw.ch/anlaesseaktuelles/123'],
    ['ow-agenda', 'OW', 'https://www.ow.ch', 'https://www.ow.ch/anlaesseaktuelles/123'],
  ])('canonicalizes the public iCMS listing route for %s', (sourceKey, canton, origin, expectedUrl) => {
    const row = { id: '123', name: '<a href="/_rte/anlass/123">Evento</a>', _datumVon: '2026-10-10' };
    const html = `<div data-entities="${JSON.stringify({ data: [row] }).replace(/"/g, '&quot;')}"></div>`;
    expect(parseIcmsAnlaesseHtml(html, { sourceKey, canton, origin })[0].url).toBe(expectedUrl);
  });

  it('leaves a non-iCMS listing route unchanged', () => {
    const row = { id: '124', name: '<a href="/agenda/124">Evento</a>', _datumVon: '2026-10-10' };
    const html = `<div data-entities="${JSON.stringify({ data: [row] }).replace(/"/g, '&quot;')}"></div>`;
    expect(parseIcmsAnlaesseHtml(html, source)[0].url).toBe('https://www.nw.ch/agenda/124');
  });

  it('skips a row without a valid start day', () => {
    const rows = [
      { id: '2', name: 'Ohne Datum', _datumVon: '' },
      { id: '3', name: 'Falsches Datum', _datumVon: '2026-13-01' },
      { id: 'x', name: 'Keine ID', _datumVon: '2026-10-10' },
    ];
    const html = `<div data-entities="${JSON.stringify({ data: rows }).replace(/"/g, '&quot;')}"></div>`;
    expect(parseIcmsAnlaesseHtml(html, source)).toEqual([]);
  });

  it('parses the listing time format', () => {
    expect(parseIcmsTime('9.00 Uhr')).toBe('09:00');
    expect(parseIcmsTime('13:30')).toBe('13:30');
    expect(parseIcmsTime('ganztags')).toBeUndefined();
    expect(parseIcmsTime('25.00 Uhr')).toBeUndefined();
  });
});

describe('iCMS events RSS (stadtluzern.ch termine.rss)', () => {
  const events = parseIcmsTermineRss(fixture('stadtluzern-termine.rss'), {
    sourceKey: 'lu-stadt-agenda',
    canton: 'LU',
    origin: 'https://www.stadtluzern.ch',
  });

  it('reads ev:startdate / ev:enddate and never the author contact', () => {
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      id: 'lu-stadt-agenda:6840391',
      title: 'Kunstausstellung Weltformat',
      startDate: '2026-10-03',
      endDate: '2026-10-10',
      canton: 'LU',
      comune: 'Luzern',
      url: 'https://www.stadtluzern.ch/sitzung/6840391',
    });
    expect(events[0].startTime).toBeUndefined();
    expect(events[1]).toMatchObject({ startDate: '2026-10-09', startTime: '12:00', canton: 'LU' });
    expect(events[1]).not.toHaveProperty('imageUrl');
    expect(JSON.stringify(events)).not.toContain('@');
  });

  it('parses the RSS event-module date shapes', () => {
    expect(parseRssEventDate('2026-10-03 ')).toEqual({ day: '2026-10-03', time: undefined });
    expect(parseRssEventDate('2026-10-09 12:00:00')).toEqual({ day: '2026-10-09', time: '12:00' });
    expect(parseRssEventDate('09.10.2026')).toBeNull();
    expect(parseRssEventDate('2026-10-10 25:99:00')).toBeNull();
  });

  it('canonicalizes the public Luzern route', () => {
    const xml = `<rss><channel>
      <item><title>Evento</title><link>https://www.stadtluzern.ch/_rte/anlass/42</link><ev:startdate>2026-10-10</ev:startdate></item>
    </channel></rss>`;
    const events = parseIcmsTermineRss(xml, {
      sourceKey: 'lu-stadt-agenda',
      canton: 'LU',
      origin: 'https://www.stadtluzern.ch',
    });
    expect(events.map((event) => event.url)).toEqual(['https://www.stadtluzern.ch/sitzung/42']);
  });
});

describe('shared guards of the cantonal agenda crawlers', () => {
  it('accepts only a wall-clock time', () => {
    expect(isValidClockTime('00', '00')).toBe(true);
    expect(isValidClockTime('23', '59')).toBe(true);
    expect(isValidClockTime('24', '00')).toBe(false);
    expect(isValidClockTime('12', '60')).toBe(false);
  });

  it('fails the step when the source document could not be fetched', () => {
    const codes: number[] = [];
    const setCode = (code: number) => codes.push(code);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(failIfSourceUnreachable('nw-agenda', { pagesOk: 0, pagesFail: 1, written: false }, setCode)).toBe(true);
    expect(failIfSourceUnreachable('nw-agenda', { pagesOk: 1, pagesFail: 0, written: true }, setCode)).toBe(false);
    expect(codes).toEqual([1]);
    vi.restoreAllMocks();
  });
});
