// @vitest-environment node
/**
 * Facts the event sources state and the crawlers used to drop: the days of a
 * repeated event, the hour it ends, the ticket link, the town and the clean
 * name of the organizer. Each stays absent when the source does not say it.
 * Names and towns are invented.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assemble, attachPlaceNames, dedupeFuzzy, pickRichestEvent } from '../scripts/assemble-events-dataset.mjs';
import { cleanOrganizerName, extractEventPeopleFromText, withCleanOrganizer } from '../scripts/lib/event-metadata.mjs';
import {
  eventTicketUrl,
  MAX_OCCURRENCE_DATES,
  occurrenceDatesOf,
  scheduleDaysOf,
  sharedEndTime,
  sourceDayTime,
  upcomingOccurrenceDates,
  withCurrentSchedule,
  withSharedScheduleFacts,
} from '../scripts/lib/event-occurrences.mjs';
import { townNamedBySource } from '../scripts/lib/event-place-name.mjs';
import { keepStableStart } from '../scripts/lib/events-retention.mjs';
import { loadEventsDataset } from '../scripts/lib/events-utils.mjs';

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const at = (day: string, start?: string, end?: string, endDay = day) => ({
  start: { day, ...(start ? { time: start } : {}) },
  end: { day: endDay, ...(end ? { time: end } : {}) },
});

describe('occurrence days', () => {
  it('keeps the days to come in order, once each and at most ten', () => {
    const days = [inDays(9), inDays(2), inDays(-1), inDays(2), 'no date', '2027-02-30'];
    expect(upcomingOccurrenceDates(days, inDays(0))).toEqual([inDays(2), inDays(9)]);
    const daily = Array.from({ length: 25 }, (_, index) => inDays(index));
    expect(upcomingOccurrenceDates(daily, inDays(0))).toEqual(daily.slice(0, MAX_OCCURRENCE_DATES));
    expect(upcomingOccurrenceDates([inDays(-3)], inDays(0))).toBeUndefined();
  });

  it('gives no days for one occurrence, nor when one covers several days', () => {
    expect(occurrenceDatesOf([at(inDays(3))], inDays(0))).toBeUndefined();
    expect(occurrenceDatesOf([at(inDays(3), '10:00', '11:00'), at(inDays(3), '15:00', '16:00')], inDays(0))).toBeUndefined();
    expect(occurrenceDatesOf([at(inDays(3)), at(inDays(5), '10:00', '17:00', inDays(9))], inDays(0))).toBeUndefined();
    // A concert that ends after midnight still takes place on the day it starts.
    expect(occurrenceDatesOf([at(inDays(5), '21:00', '01:00', inDays(6)), at(inDays(3), '21:00')], inDays(0)))
      .toEqual([inDays(3), inDays(5)]);
  });

  it('forgets the days that are over and the ones outside the event', () => {
    const event = { startDate: inDays(-5), endDate: inDays(6), occurrenceDates: [inDays(-5), inDays(1), inDays(6), inDays(8)] };
    expect(withCurrentSchedule(event, inDays(0)).occurrenceDates).toEqual([inDays(1), inDays(6)]);
    expect(withCurrentSchedule({ ...event, endDate: inDays(-1) }, inDays(0))).not.toHaveProperty('occurrenceDates');
    expect(withCurrentSchedule({ startDate: inDays(1), endDate: inDays(1), occurrenceDates: [inDays(1)] }, inDays(0)))
      .not.toHaveProperty('occurrenceDates');
    const plain = { startDate: inDays(1), startTime: '20:00' };
    expect(withCurrentSchedule(plain, inDays(0))).toBe(plain);
  });
});

describe('end hour', () => {
  it('says "every day" only when the source lists each day of the range', () => {
    const range = { startDate: inDays(-3), endDate: inDays(4) };
    const all = Array.from({ length: 8 }, (_, index) => at(inDays(index - 3), '10:00', '17:00'));
    expect(scheduleDaysOf(all, range, inDays(0))).toEqual({ everyDay: true });
    // One closing day: the list of the days to come takes its place.
    const closed = all.filter(({ start }) => start.day !== inDays(2));
    expect(scheduleDaysOf(closed, range, inDays(0))).toEqual({
      occurrenceDates: [inDays(0), inDays(1), inDays(3), inDays(4)],
    });
    // Days already over that the page no longer lists are not proven.
    const toCome = all.filter(({ start }) => start.day >= inDays(0));
    expect(scheduleDaysOf(toCome, range, inDays(0))).not.toHaveProperty('everyDay');
    // A range alone lists no day.
    expect(scheduleDaysOf([{ start: { day: inDays(-3) }, end: { day: inDays(4) } }], range, inDays(0))).toEqual({});
    expect(scheduleDaysOf([], range, inDays(0))).toEqual({});
  });

  it('keeps "every day" from the older start only when an earlier reading proved the days before', () => {
    const row = { id: 'guidle:AAAAAAA', sourceKey: 'guidle', recurring: true, endDate: inDays(14) };
    const read = { ...row, startDate: inDays(0), everyDay: true };
    const proven = keepStableStart({ ...row, startDate: inDays(-6), everyDay: true }, read);
    expect(proven).toMatchObject({ startDate: inDays(-6), everyDay: true });
    expect(proven).not.toHaveProperty('occurrenceDates');
    const unknown = keepStableStart({ ...row, startDate: inDays(-6) }, read);
    expect(unknown).not.toHaveProperty('everyDay');
    expect(unknown.occurrenceDates).toEqual(Array.from({ length: 10 }, (_, index) => inDays(index)));
    const nowClosed = { ...row, startDate: inDays(0), occurrenceDates: [inDays(0), inDays(2)] };
    expect(keepStableStart({ ...row, startDate: inDays(-6), everyDay: true }, nowClosed)).not.toHaveProperty('everyDay');
  });

  it('drops "every day" from an ended event and never keeps both forms', () => {
    const event = { startDate: inDays(-5), endDate: inDays(6), everyDay: true, occurrenceDates: [inDays(1)] };
    expect(withCurrentSchedule(event, inDays(0))).toEqual({ startDate: inDays(-5), endDate: inDays(6), everyDay: true });
    expect(withCurrentSchedule({ ...event, endDate: inDays(-1) }, inDays(0))).toEqual({ startDate: inDays(-5), endDate: inDays(-1) });
  });

  it('reads a local value as written and converts one with an offset', () => {
    expect(sourceDayTime('2027-02-19T19:00')).toEqual({ day: '2027-02-19', time: '19:00' });
    expect(sourceDayTime('2027-02-19T19:00:00Z')).toEqual({ day: '2027-02-19', time: '20:00' });
    expect(sourceDayTime('2027-02-19')).toEqual({ day: '2027-02-19' });
    expect(sourceDayTime('2027-02-30T19:00')).toBeNull();
    expect(sourceDayTime('2027-02-19T25:00')).toBeNull();
  });

  it('needs one same hour in every occurrence, after a known start', () => {
    const day = inDays(4);
    expect(sharedEndTime([at(day, '20:00', '22:30'), at(inDays(5), '19:00', '22:30')])).toBe('22:30');
    expect(sharedEndTime([at(day, '20:00', '22:30'), at(inDays(5), '20:00', '23:00')])).toBeUndefined();
    expect(sharedEndTime([at(day, '20:00', '22:30'), at(inDays(5), '20:00')])).toBeUndefined();
    expect(sharedEndTime([at(day, '20:00', '01:00', inDays(5))])).toBe('01:00');
    for (const [start, end] of [['20:00', '20:00'], ['20:00', '19:00'], ['20:00', '23:59'], ['00:00', '18:00'], [undefined, '18:00']]) {
      expect(sharedEndTime([at(day, start, end)])).toBeUndefined();
    }
  });

  it('leaves the record with the start hour it belongs to', () => {
    expect(withCurrentSchedule({ startDate: inDays(1), startTime: '20:00', endTime: '22:00' }).endTime).toBe('22:00');
    expect(withCurrentSchedule({ startDate: inDays(1), endTime: '22:00' })).not.toHaveProperty('endTime');
  });
});

describe('ticket link', () => {
  const page = 'https://agenda.example/it/eventi/serata_1';
  it.each([
    ['https://tickets.example/event/12?lang=it', 'https://tickets.example/event/12?lang=it'],
    ['https://tickets.example/#/event/12', 'https://tickets.example/#/event/12'],
    ['https://tickets.example/', undefined],
    [`${page}/#prevendita`, undefined],
    ['/biglietti/12', undefined],
    ['mailto:cassa@example.org', undefined],
    ['https://tickets.example/?contact=cassa@example.org', undefined],
    ['', undefined],
    [undefined, undefined],
  ])('%s → %s', (value, expected) => {
    expect(eventTicketUrl(value, page)).toBe(expected);
  });
});

describe('town named by the source', () => {
  const postalCodes = { 9998: ['TI', 'Valfinta'], 9997: ['VS', 'Roccaprova'] };
  const guidle = (segment: string, canton: string) => ({
    sourceKey: 'guidle', canton, url: `https://www.guidle.com/it/concerti/${segment}/serata-a-valfinta_AAAAAAA`,
  });

  it('reads the place of the listing, only inside the canton of the event', () => {
    expect(townNamedBySource({ sourceKey: 'myswitzerland', canton: 'TI', venue: 'Valfinta TI' }, postalCodes)).toBe('Valfinta');
    expect(townNamedBySource({ sourceKey: 'myswitzerland', canton: 'VS', venue: 'Valfinta' }, postalCodes)).toBeUndefined();
    expect(townNamedBySource({ sourceKey: 'myswitzerland', canton: '', venue: 'Valfinta' }, postalCodes)).toBeUndefined();
    expect(townNamedBySource({ sourceKey: 'myswitzerland', canton: 'TI', venue: 'Teatro di Valfinta' }, postalCodes)).toBeUndefined();
    expect(townNamedBySource(guidle('musica/valfinta-ti', 'TI'), postalCodes)).toBe('Valfinta');
    // The title names Valfinta too, but a title is not a place.
    expect(townNamedBySource(guidle('musica/altrove', 'TI'), postalCodes)).toBeUndefined();
    // The official list writes the town in its own language and with the canton.
    expect(townNamedBySource({ sourceKey: 'myswitzerland', canton: 'SO', venue: 'Soletta' }, postalCodes)).toBe('Solothurn');
  });

  it('fills placeName and never the comune, after the postal code', () => {
    const events: Record<string, unknown>[] = [
      { sourceKey: 'myswitzerland', canton: 'TI', venue: 'Valfinta' },
      { sourceKey: 'myswitzerland', canton: 'VS', venue: 'Valfinta', address: { postalCode: '9997' } },
      { sourceKey: 'myswitzerland', canton: 'TI', venue: 'Valfinta', comune: 'Lugano' },
    ];
    attachPlaceNames(events, postalCodes);
    expect(events.map((event) => event.placeName)).toEqual(['Valfinta', 'Roccaprova', undefined]);
    expect(events.map((event) => event.comune)).toEqual([undefined, undefined, 'Lugano']);
  });
});

describe('organizer named by the source', () => {
  const organizer = (text: string) => (
    extractEventPeopleFromText(text, { includePerformer: false }) as { organizer?: { name: string } }
  ).organizer?.name;

  it('stops at the end of the line', () => {
    expect(organizer('<b>Presented by Musterkonzerte</b><br><br><b>NORA</b><br>Tour<br>Türöffnung: 19:00 Uhr')).toBe('Musterkonzerte');
    expect(organizer('<p>Veranstalter:</p><p>Turnverein Beispiel</p><p>Kasse 19 Uhr</p>')).toBe('Turnverein Beispiel');
    expect(organizer('<p>Presented by <a href="https://brand.example"><img src="x.png"></a></p><p>Notizie dal sito</p>')).toBeUndefined();
  });

  it('prefers the label to the brand that presents the evening', () => {
    expect(organizer('Presented by Marchio Beispiel<br>Veranstalter: Musterkonzerte AG<br>Links:')).toBe('Musterkonzerte AG');
  });

  it.each([
    ['Serata organizzata dalla Società Filarmonica di Valfinta in piazza.', 'Società Filarmonica di Valfinta'],
    ["Festa organizzata dall'Associazione Amici del Lago", 'Associazione Amici del Lago'],
    ['Das Fest wird organisiert vom Verein für Kultur Musterdorf im Saal.', 'Verein für Kultur Musterdorf'],
    ['Soirée organisée par la Société des Amis de Vallombre, entrée libre', 'Société des Amis de Vallombre'],
    ['Das Fest wird organisiert vom Team.', undefined],
    ['Attività organizzata dal gruppo di quartiere', undefined],
  ])('reads "%s"', (text, expected) => {
    expect(organizer(text)).toBe(expected);
  });

  it.each([
    ['Guidle', undefined],
    ['MySwitzerland', undefined],
    ['Modifications pour le site', undefined],
    ['MusterkonzerteNORATour 2027Türöffnung: 19:00 UhrBeginn: 20:00 UhrEnde: ca', undefined],
    ['Nora Quellmann im bezaubernden Rahmen des', undefined],
    ['Herr Max Beispiel', undefined],
    ['Festival AssociationNote: This text was translated by machine', 'Festival Association'],
    ['Verein Beispiel Links:www.example.org', 'Verein Beispiel'],
    ['Beispiel Sports statt', 'Beispiel Sports'],
    ['Hockey Club Beispiel.Rich prizes to be won', 'Hockey Club Beispiel'],
    ['Museum St. Beispiel', 'Museum St. Beispiel'],
    ['beispiel.GRuppe', 'beispiel.GRuppe'],
    ['Herrliberger Musikverein', 'Herrliberger Musikverein'],
    ['Comune di Valfinta', 'Comune di Valfinta'],
  ])('cleans the published name "%s"', (name, expected) => {
    expect(cleanOrganizerName(name)).toBe(expected);
  });

  it('never publishes the contact block of a MySwitzerland page as the organizer', () => {
    const page = 'https://www.myswitzerland.com/it-ch/eventi/serata';
    const event = { sourceKey: 'myswitzerland', url: page, organizer: { '@type': 'Organization', name: 'Nora Quellmann', url: page } };
    expect(withCleanOrganizer(event)).not.toHaveProperty('organizer');
    const named = { ...event, organizer: { ...event.organizer, name: 'Verein Beispiel', url: 'https://verein.example' } };
    expect(withCleanOrganizer(named).organizer).toEqual(named.organizer);
  });

  it('changes nothing in a record whose organizer is already clean', () => {
    const event = { id: 'x', organizer: [{ '@type': 'Organization', name: 'Comune di Valfinta' }, { name: 'Guidle' }] };
    expect(withCleanOrganizer(event).organizer).toEqual([event.organizer[0]]);
    expect(withCleanOrganizer({ id: 'x', organizer: { name: 'Guidle' } })).toEqual({ id: 'x' });
  });
});

describe('the facts reach the published dataset', () => {
  const base = {
    title: 'Serata delle lanterne', startDate: inDays(3), endDate: inDays(12), startTime: '20:00', recurring: true,
    comune: 'Lugano', canton: 'TI', venue: 'Sala inventata', geo: { lat: 46.0037, lng: 8.9511 },
  };
  const guidle = { ...base, id: 'guidle:AAAAAAA', sourceKey: 'guidle', sourceName: 'Guidle', url: 'https://www.guidle.com/it/eventi/musica/lugano/serata_AAAAAAA' };
  const tio = { ...base, id: 'tio-agenda:7', sourceKey: 'tio-agenda', sourceName: 'Tio.ch Agenda', url: 'https://www.tio.ch/agenda/7' };
  const facts = { occurrenceDates: [inDays(3), inDays(12)], endTime: '22:00', ticketUrl: 'https://tickets.example/event/7' };

  it('gives the kept duplicate the facts of the other one, for the same schedule only', () => {
    expect(pickRichestEvent([{ ...guidle, ...facts }, { ...tio, category: 'musica', description: 'x', imageUrl: 'y' }])).toMatchObject(facts);
    const donor = { ...guidle, ...facts };
    const otherHour = { ...tio, startTime: '18:00' };
    expect(withSharedScheduleFacts(otherHour, [otherHour, donor])).toEqual({
      ...otherHour, occurrenceDates: facts.occurrenceDates, ticketUrl: facts.ticketUrl,
    });
    const otherEnd = { ...tio, endDate: inDays(4) };
    expect(withSharedScheduleFacts(otherEnd, [otherEnd, donor])).toBe(otherEnd);
  });

  it('takes "every day" from the other copy, unless the kept one already lists its days', () => {
    const donor = { ...guidle, everyDay: true };
    expect(withSharedScheduleFacts(tio, [tio, donor])).toEqual({ ...tio, everyDay: true });
    const listed = { ...tio, occurrenceDates: facts.occurrenceDates };
    expect(withSharedScheduleFacts(listed, [listed, donor])).toBe(listed);
  });

  it('still joins two copies of one listing when only one was read with the new facts', () => {
    const { geo: _geo, ...listing } = { ...guidle, sourceDescriptionHash: 'c'.repeat(64) };
    const { events } = dedupeFuzzy([{ ...listing, ...facts }, { ...listing, id: 'guidle:BBBBBBB', url: `${guidle.url}B` }]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject(facts);
  });

  it('survives merge, archive and public copy, and forgets the days that are over', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assemble-schedule-'));
    try {
      const sliceDir = path.join(root, 'data', 'events', 'by-source');
      fs.mkdirSync(sliceDir, { recursive: true });
      const running = {
        ...guidle, ...facts, id: 'guidle:CCCCCCC', title: 'Rassegna delle lanterne', startDate: inDays(-9),
        occurrenceDates: [inDays(-9), inDays(-2), inDays(5)], organizer: { '@type': 'Organization', name: 'Guidle' },
      };
      const daily = { ...guidle, id: 'guidle:DDDDDDD', title: 'Mostra dei lampioni', startDate: inDays(-9), everyDay: true };
      fs.writeFileSync(path.join(sliceDir, 'guidle.json'), JSON.stringify({
        schemaVersion: 1, sourceKey: 'guidle', assembledAt: new Date().toISOString(), events: [{ ...guidle, ...facts }, running, daily],
      }));
      const datasetPath = path.join(root, 'data', 'events.json');
      const { publicPath } = assemble({ sliceDir, datasetPath });
      const archive = loadEventsDataset(datasetPath).events;
      const published = JSON.parse(fs.readFileSync(publicPath, 'utf8')).events;
      for (const events of [archive, published]) {
        const byId = new Map(events.map((event: { id: string }) => [event.id, event]));
        expect(byId.get('guidle:AAAAAAA')).toMatchObject({ ...facts, startDate: base.startDate, endDate: base.endDate, recurring: true });
        expect(byId.get('guidle:CCCCCCC')).toMatchObject({ startDate: inDays(-9), occurrenceDates: [inDays(5)] });
        expect(byId.get('guidle:CCCCCCC')).not.toHaveProperty('organizer');
        expect(byId.get('guidle:DDDDDDD')).toMatchObject({ startDate: inDays(-9), everyDay: true });
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
