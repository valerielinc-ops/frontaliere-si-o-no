/**
 * Per-event detail pages (#3125 F1): stable event slug, localized canonical
 * paths, Event JSON-LD that points to OUR page (source as sameAs), an indexable
 * detail page with complete structured data + breadcrumb + ≥ MIN_INDEXABLE_WORDS,
 * and the router recognising the 2-segment detail URL.
 */
import { describe, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadEventsDataset, slugifyEvent, slugifyLegacyEvent, disambiguateEventSlug, EVENTS_INDEX_PATH, OTHER_EVENTS_COMUNE_KEY, UNRESOLVED_CANTON_KEY, RESERVED_EVENTS_SEGMENT_RE, EVENT_SLUG_MAX_LENGTH } from '../scripts/lib/events-utils.mjs';
import {
  renderEventsIndexPage,
  eventDetailLd,
  eventLd,
  cleanEventText,
  pathForEventDetail,
  renderEventDetailPage,
  relatedEvents,
  buildEventDetailTitleDisambiguators,
  renderHubPage,
  renderComunePage,
  renderDigestPage,
  renderOtherEventsPage,
  renderOverflowLadderPage,
  renderHistoricalEventsArchivePage,
  historicalEventsArchivePath,
  buildHistoricalSitemap,
  patchHistoricalEventsArchiveLink,
  buildSitemap,
  DIGESTS,
  assignEventSlugs,
  changedEventSlugMigrations,
  historicalEventSlugMigrations,
  eventSlugRedirectKey,
  reserveLiveSiblingSlugs,
  renderEventSlugRedirectPage,
  pruneStaleEventSlugRedirects,
  categoryLabel,
  hasMeaningfulDetailCategoryInEveryLocale,
  normalizeCategoryKey,
  materializeEventImageLibrary,
} from '../build-plugins/eventsSeoPagesPlugin';
import { sanitizeSitemapHreflangReciprocity } from '../build-plugins/sitemapAliasPlugin';
import { countHtmlBodyWords, MIN_INDEXABLE_WORDS } from '../build-plugins/constants';
import { stableTitleToken } from '../build-plugins/shared/titleSuffix';
import { buildEventFactIndex, eventFacts } from '../build-plugins/shared/eventFacts';
import { buildSwissStopIndex } from '../build-plugins/shared/eventArrival';
import { parsePath } from '../services/router';
import { AD_SLOTS } from '../services/adsenseSlots';
import { withoutPlaceholderEventPeople } from '../scripts/lib/event-metadata.mjs';
import { buildMinimalRewriteDescriptions, isMinimalRewriteDescription } from '../scripts/lib/event-description-fallback.mjs';
import { validateEventStructuredData } from '../scripts/lib/event-structured-data-validation.mjs';
import { extractVisibleText } from '../scripts/audit-text-html-ratio.mjs';
import { attachPlaceNames, retainPublishedPastEvents } from '../scripts/assemble-events-dataset.mjs';
import { EVENT_ARCHIVE_NOINDEX_TARGET_MARKER } from '../build-plugins/shared/eventArchiveNoindexTargetMarker.mjs';
import { EVENT_DETAIL_NOINDEX_TARGET_MARKER } from '../build-plugins/shared/eventDetailNoindexTargetMarker.mjs';

const EVENT = {
  id: 'tio-agenda:42',
  title: 'Concerto sinfonico al LAC',
  startDate: '2026-07-04',
  endDate: '2026-07-04',
  startTime: '20:00',
  category: 'musica',
  region: 'Luganese',
  venue: 'LAC Lugano Arte e Cultura',
  comune: 'Lugano',
  canton: 'TI',
  sourceDescriptionHash: 'c'.repeat(64),
  url: 'https://www.tio.ch/agenda/day/20260704/42',
  sourceKey: 'tio-agenda',
  sourceName: 'Tio.ch Agenda',
  performer: { '@type': 'Person', name: 'Artista di prova' },
};

describe('slugifyEvent', () => {
  it('builds a stable title-date slug', () => {
    expect(slugifyEvent(EVENT)).toBe('concerto-sinfonico-al-lac-2026-07-04');
  });
  it('is deterministic and diacritic-free', () => {
    const a = slugifyEvent({ title: 'Festa d’Estate à Lugano', startDate: '2026-08-01' });
    expect(a).toBe(slugifyEvent({ title: 'Festa d’Estate à Lugano', startDate: '2026-08-01' }));
    expect(a).toMatch(/^[a-z0-9-]+$/);
    expect(a).toContain('2026-08-01');
  });
});

describe('pathForEventDetail', () => {
  it('uses the localized base segment for each locale', () => {
    const slug = slugifyEvent(EVENT);
    expect(pathForEventDetail('it', 'Lugano', slug)).toBe(`/eventi/ticino/lugano/${slug}/`);
    expect(pathForEventDetail('en', 'Lugano', slug)).toBe(`/en/events/ticino/lugano/${slug}/`);
    expect(pathForEventDetail('de', 'Lugano', slug)).toBe(`/de/veranstaltungen/tessin/lugano/${slug}/`);
    expect(pathForEventDetail('fr', 'Lugano', slug)).toBe(`/fr/evenements/tessin/lugano/${slug}/`);
  });
});

describe('event overflow ladder SEO metadata', () => {
  it('keeps the ladder H1 distinct from its page title', () => {
    const events = Array.from({ length: 52 }, (_, index) => ({
      ...EVENT,
      id: `tio-agenda:ladder-${index}`,
      title: `${EVENT.title} ${index}`,
    }));
    const page = renderOverflowLadderPage({
      locale: 'it',
      canton: 'TI',
      comune: 'Lugano',
      events: events as never,
      cap: 1,
      page: 2,
      dateStamp: '2026-09-14',
      distDir: '',
      detailHref: (event) => `/event/${event.id}`,
    });
    const title = page.html.match(/<title>([^<]*)<\/title>/)?.[1] || '';
    const h1 = page.html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1] || '';
    expect(h1).toContain('(guida frontaliere)');
    expect(h1).not.toBe(title);
  });

  it('places one in-feed ad after twelve rows on an indexable overflow page', () => {
    const events = Array.from({ length: 314 }, (_, index) => ({
      ...EVENT,
      id: `tio-agenda:overflow-ad-${index}`,
      title: `Overflow event ${index} with verified venue and public schedule`,
    }));
    const page = renderOverflowLadderPage({
      locale: 'it',
      canton: 'TI',
      comune: 'Lugano',
      events: events as never,
      cap: 0,
      page: 2,
      dateStamp: '2026-09-14',
      distDir: '',
      detailHref: (event) => `/event/${event.id}`,
    });
    expect(page.html.match(/data-ad-placement=(?:"events-list-infeed"|events-list-infeed)/g)).toHaveLength(1);
    expect(page.html.indexOf('data-ad-placement=')).toBeLessThan(page.html.indexOf('Overflow event 312'));
  });
});

// Issue #3742: myswitzerland ships English schema.org-derived categories
// ("Event", "Music", "Sports", "Theater", "Food", "Exhibition", "Festival")
// and guidle ships free-text German/Italian sub-genres ("Rock generalmente",
// "Teatro: improvisazione", …) — neither matches the IT taxonomy keys, so
// both used to fall through to a raw, wrong-language passthrough. Verified
// live: 667/1084 (61.5%) events landed in the generic bucket, most literally
// showing the English word "Event" on every locale.
describe('normalizeCategoryKey', () => {
  it('is a no-op for an already-valid taxonomy key (tio-agenda categories)', () => {
    for (const key of ['arte', 'musica', 'teatro', 'cinema', 'feste', 'musei', 'conferenze', 'sport', 'appuntamenti', 'sociale', 'altro']) {
      expect(normalizeCategoryKey(key)).toBe(key);
    }
  });

  it('maps every myswitzerland humanizeCategory() output seen live', () => {
    expect(normalizeCategoryKey('Event')).toBe('altro'); // 778/1006 (77%) — the highest-impact case
    expect(normalizeCategoryKey('Music')).toBe('musica');
    expect(normalizeCategoryKey('Sports')).toBe('sport');
    expect(normalizeCategoryKey('Theater')).toBe('teatro');
    expect(normalizeCategoryKey('Food')).toBe('feste');
    expect(normalizeCategoryKey('Exhibition')).toBe('musei');
    expect(normalizeCategoryKey('Festival')).toBe('feste');
  });

  it('maps guidle free-text sub-genres seen live', () => {
    expect(normalizeCategoryKey('Rock generalmente')).toBe('musica');
    expect(normalizeCategoryKey('Pop generalmente')).toBe('musica');
    expect(normalizeCategoryKey('Teatro: improvisazione')).toBe('teatro');
    expect(normalizeCategoryKey('Sperimentale')).toBe('musica');
    expect(normalizeCategoryKey('Ambient / Electronica')).toBe('musica');
    expect(normalizeCategoryKey('Barocco')).toBe('musica');
    expect(normalizeCategoryKey("L'arte in generale")).toBe('arte');
    expect(normalizeCategoryKey('Festival del teatro')).toBe('teatro');
    expect(normalizeCategoryKey('Commedia')).toBe('teatro');
    expect(normalizeCategoryKey('Musical')).toBe('teatro'); // overlaps "music" but must resolve to teatro
    expect(normalizeCategoryKey('Film festival')).toBe('cinema');
    expect(normalizeCategoryKey('Escursionismo')).toBe('sport');
  });

  it('leaves genuinely ambiguous long-tail categories unmapped (caller falls back to raw passthrough)', () => {
    expect(normalizeCategoryKey('Contemplazione / Meditazione')).toBeUndefined();
    expect(normalizeCategoryKey('Danza libera')).toBeUndefined();
    expect(normalizeCategoryKey('Assistanza nella vita quotidiana')).toBeUndefined();
  });

  it('returns undefined for missing/blank input', () => {
    expect(normalizeCategoryKey(undefined)).toBeUndefined();
    expect(normalizeCategoryKey('')).toBeUndefined();
    expect(normalizeCategoryKey('   ')).toBeUndefined();
  });
});

describe('categoryLabel', () => {
  it('renders the correct per-locale label for a normalized myswitzerland/guidle category', () => {
    expect(categoryLabel('Event', 'it')).toBe('Eventi');
    expect(categoryLabel('Event', 'en')).toBe('Events');
    expect(categoryLabel('Music', 'it')).toBe('Musica');
    expect(categoryLabel('Music', 'de')).toBe('Musik');
    expect(categoryLabel('Rock generalmente', 'fr')).toBe('Musique');
    expect(categoryLabel('Teatro: improvisazione', 'en')).toBe('Theatre');
  });

  it('maps the source sub-genres on cards in the page language', () => {
    expect(categoryLabel('Altri musica', 'en')).toBe('Music');
    expect(categoryLabel('Blues', 'fr')).toBe('Musique');
    expect(categoryLabel('Magia', 'de')).toBe('Theater');
    expect(categoryLabel('Danza libera', 'en')).toBe('Happenings');
    expect(categoryLabel('Balade – Excursion', 'it')).toBe('Sport');
    expect(categoryLabel('Bicicletta da corso', 'de')).toBe('Sport');
    expect(categoryLabel('Conférence (yc. Workshop, séminaire, forum, colloque...)', 'de')).toBe('Vorträge');
    expect(categoryLabel('Comunione', 'fr')).toBe('Social');
  });

  it('never prints a raw source label, whatever the category', () => {
    for (const raw of ['Altri eventi', 'Contemplazione / Meditazione', 'Piaggere nel neve', 'terza']) {
      expect(['it', 'en', 'de', 'fr'].map((locale) => categoryLabel(raw, locale as 'it'))).toEqual([
        'Eventi', 'Events', 'Anlässe', 'Événements',
      ]);
    }
  });

  it('keeps the card-only rules out of the facts counted for a detail page', () => {
    expect(hasMeaningfulDetailCategoryInEveryLocale('Magia')).toBe(false);
    expect(hasMeaningfulDetailCategoryInEveryLocale('Altri musica')).toBe(true);
  });

  it('falls back to the "altro" label for missing/blank category, in every locale', () => {
    expect(categoryLabel(undefined, 'it')).toBe('Eventi');
    expect(categoryLabel(undefined, 'en')).toBe('Events');
  });
});

describe('eventLd canonical', () => {
  it('points url at OUR page and keeps the source as sameAs when a canonical is given', () => {
    const canonical = 'https://frontaliereticino.ch/eventi/ticino/lugano/x/';
    const ld = eventLd(EVENT as never, 'it', canonical) as Record<string, unknown>;
    expect(ld.url).toBe(canonical);
    expect(ld.sameAs).toEqual([EVENT.url]);
  });
  it('falls back to the source url on aggregate pages (no canonical)', () => {
    const ld = eventLd(EVENT as never, 'it') as Record<string, unknown>;
    expect(ld.url).toBe(EVENT.url);
    expect(ld.sameAs).toBeUndefined();
  });
  it('normalizes expired event source URLs in sameAs attribution', () => {
    const canonical = 'https://frontaliereticino.ch/eventi/nidvaldo/wolfenschiessen/alplerchilbi-2026-10-25/';
    const staleEvents = [
      { sourceKey: 'ge-agenda', id: 'cafe-quartier-initiation-gout-pain-pain-artisanal-industriel-differences', rawUrl: 'https://www.geneve.ch/agenda/cafe-quartier-initiation-gout-pain-pain-artisanal-industriel-differences', homepage: 'https://www.geneve.ch/agenda' },
      { sourceKey: 'guidle', id: 'don-toliver-nitrous-octane-world-tour-leg-2_A2e1GAw', rawUrl: 'https://www.guidle.com/it/veranstaltungen/musik/zuerich/don-toliver-nitrous-octane-world-tour-leg-2_A2e1GAw', homepage: 'https://www.guidle.com/de' },
      { sourceKey: 'nw-agenda', id: '94120', rawUrl: 'https://www.nw.ch/anlaesseaktuelles/94120', homepage: 'https://www.nw.ch/' },
      { sourceKey: 'nw-agenda', id: '94123', rawUrl: 'https://www.nw.ch/anlaesseaktuelles/94123', homepage: 'https://www.nw.ch/' },
    ] as const;

    for (const { sourceKey, id, rawUrl, homepage } of staleEvents) {
      const stale = { ...EVENT, id: `${sourceKey}:${id}`, sourceKey, url: rawUrl };
      const ld = eventLd(stale as never, 'it', canonical) as Record<string, any>;
      expect(ld.sameAs).toEqual([homepage]);
      expect(ld.url).toBe(canonical);
    }
  });
  it('declares the schema.org context so Google recognizes the Event block', () => {
    const ld = eventLd(EVENT as never, 'it') as Record<string, unknown>;
    expect(ld['@context']).toBe('https://schema.org');
    expect(ld['@type']).toBe('Event');
  });

  it('fills location.name from the resolved municipality when the source has no venue', () => {
    const withoutVenue = { ...EVENT, venue: '', comune: 'Genève', canton: 'GE' };
    const ld = eventLd(withoutVenue as never, 'fr') as Record<string, any>;
    expect(ld.location.name).toBe('Genève');
    expect(ld.location.address.addressLocality).toBe('Genève');
  });

  it('omits Event markup when there is no source-backed physical location', () => {
    const withoutLocation = { ...EVENT, venue: '  ', comune: '', canton: '' };
    expect(eventLd(withoutLocation as never, 'it')).toBeNull();
  });
});

describe('eventDetailLd: the dates an event page marks up', () => {
  const DAY = 86_400_000;
  const today = new Date().toISOString().slice(0, 10);
  const day = (offset: number) => new Date(Date.parse(`${today}T12:00:00Z`) + offset * DAY).toISOString().slice(0, 10);
  const url = 'https://frontaliereticino.ch/eventi/ticino/lugano/x/';
  const nodes = (over: object, todayIso = today) =>
    eventDetailLd({ ...EVENT, startDate: day(7), endDate: day(7), ...over } as never, 'it', url, todayIso) as Record<string, any>[];

  it('gives an ended event the same rule as one still to come', () => {
    const ended = { startDate: day(-7), endDate: day(-7), performer: undefined };
    const [schema, ...others] = nodes(ended);
    expect(others).toEqual([]);
    expect(schema.name).toBe(EVENT.title);
    expect(String(schema.startDate)).toMatch(new RegExp(`^${day(-7)}T20:00:00\\+0[12]:00$`));
    expect(schema.location.address).toMatchObject({ addressLocality: 'Lugano', addressRegion: 'TI', addressCountry: 'CH' });
    for (const field of ['performer', 'organizer', 'offers', 'endDate']) expect(schema).not.toHaveProperty(field);
    expect(validateEventStructuredData(schema, url)).toEqual([]);

    // A missing required fact still takes the markup away.
    expect(nodes({ ...ended, comune: '', placeName: '', venue: '' })).toEqual([]);
    expect(nodes({ ...ended, comune: '', placeName: '' })).toEqual([]);
    expect(nodes({ ...ended, title: ' ' })).toEqual([]);
  });

  it('does not bring back guessed people, countries, prices or ticket states on ended events', () => {
    const [schema] = nodes({
      startDate: day(-7), endDate: day(-7), canton: '', comune: 'Bregenz', venue: 'Festspielhaus',
      performer: { '@type': 'Organization', name: 'Festspielhaus' },
      organizer: { '@type': 'Organization', name: 'Tio.ch Agenda' },
      price: { amount: 0, currency: 'CHF', isFree: false, availability: 'https://schema.org/InStock' },
    });
    for (const field of ['performer', 'organizer', 'offers', 'isAccessibleForFree']) expect(schema).not.toHaveProperty(field);
    expect(schema.location.address).not.toHaveProperty('addressCountry');

    const price = { amount: 25, currency: 'CHF', isFree: false, availability: 'https://schema.org/InStock',
      priceSource: 'guidle', priceField: 'offers.price', url: 'https://tickets.example.test/x' };
    const sold = (offset: number) => nodes({ sourceKey: 'guidle', startDate: day(offset), endDate: day(offset), price })[0].offers;
    expect(sold(7)).toMatchObject({ price: 25, availability: 'https://schema.org/InStock' });
    expect(sold(-7)).toMatchObject({ price: 25, url: price.url });
    expect(sold(-7)).not.toHaveProperty('availability');
  });

  it('marks up separate dates one by one, only those to come, at most ten', () => {
    const weekly = Array.from({ length: 16 }, (_, week) => day((week - 2) * 7));
    const list = nodes({ recurring: true, startDate: weekly[0], endDate: weekly.at(-1), occurrenceDates: weekly });
    expect(list.map((schema) => schema.startDate)).toEqual(weekly.slice(2, 12));
    for (const schema of list) {
      expect(schema.endDate).toBe(schema.startDate);
      expect(schema.url).toBe(url);
      expect(validateEventStructuredData(schema, url)).toEqual([]);
    }
    // What is the same on every date and is not an Event field of Google's is stated once.
    expect(list[0].sameAs).toEqual([EVENT.url]);
    expect(list.slice(1).some((schema) => 'sameAs' in schema || 'geo' in schema.location)).toBe(false);
    expect(new Set(list.map((schema) => schema.location.address.addressLocality))).toEqual(new Set(['Lugano']));
    expect(list[0].image).toMatchObject({ '@type': 'ImageObject', license: expect.stringMatching(/^https:/) });
    expect(new Set(list.slice(1).map((schema) => schema.image))).toEqual(new Set([list[0].image.contentUrl]));
    // The only known time is the one of the first date.
    const upcoming = nodes({ recurring: true, startDate: day(7), endDate: day(21), endTime: '22:30', occurrenceDates: [day(7), day(21)] });
    expect(upcoming).toHaveLength(2);
    expect(upcoming[0].startDate).toContain(`${day(7)}T20:00:00`);
    expect(upcoming[0].endDate).toContain(`${day(7)}T22:30:00`);
    expect(upcoming[1]).toMatchObject({ startDate: day(21), endDate: day(21) });
  });

  it('describes a run of consecutive days as one Event, ended or not', () => {
    const run = (from: number) => {
      const days = [0, 1, 2, 3].map((offset) => day(from + offset));
      return nodes({ recurring: true, startDate: days[0], endDate: days[3], occurrenceDates: days });
    };
    expect(run(-1)).toEqual([expect.objectContaining({ startDate: day(-1), endDate: day(2) })]);
    expect(run(-9)).toEqual([expect.objectContaining({ startDate: day(-9), endDate: day(-6) })]);
    // The listed days do not reach the declared end: they are not the whole run.
    const partial = [day(1), day(2), day(3)];
    expect(nodes({ recurring: true, startDate: day(1), endDate: day(30), occurrenceDates: partial })
      .map((schema) => String(schema.startDate).slice(0, 10))).toEqual(partial);
    // Only the days left are listed: nothing says the ones before took place too.
    expect(nodes({ recurring: true, startDate: day(-20), endDate: day(3), occurrenceDates: partial })
      .map((schema) => schema.startDate)).toEqual(partial);
  });

  it('without the real dates marks up only a first date known to be one, and still to come', () => {
    const series = { recurring: true, startDate: day(7), endDate: day(60) };
    for (const sourceKey of ['guidle', 'openagenda']) {
      const [first, ...others] = nodes({ ...series, sourceKey });
      expect(others).toEqual([]);
      expect(first.startDate).toContain(`${day(7)}T20:00:00`);
      expect(first).not.toHaveProperty('endDate');
      expect(nodes({ ...series, sourceKey, startDate: day(-1) })).toEqual([]);
    }
    // Its start can be the opening of a window, not a day the event takes place.
    expect(nodes({ ...series, sourceKey: 'myswitzerland' })).toEqual([]);
    expect(nodes({ ...series, sourceKey: 'myswitzerland', occurrenceDates: ['presto', '2027-02-30'] })).toEqual([]);
  });

  it('marks up a series the source states on every day as one event, already open or not', () => {
    for (const startDate of [day(-20), day(3)]) {
      const block = nodes({ recurring: true, sourceKey: 'myswitzerland', everyDay: true, startDate, endDate: day(9), startTime: undefined });
      expect(block).toHaveLength(1);
      expect(block[0]).toMatchObject({ startDate, endDate: day(9) });
    }
    expect(nodes({ recurring: true, sourceKey: 'myswitzerland', everyDay: false, startDate: day(-20), endDate: day(9) })).toEqual([]);
  });

  it('ends at the stated time with the right offset, after midnight and on the night the clocks change', () => {
    const range = (over: object) => { const [schema] = nodes(over, '2026-01-01'); return [schema.startDate, schema.endDate]; };
    expect(range({ startDate: '2027-01-15', endDate: '2027-01-16', endTime: '01:30' }))
      .toEqual(['2027-01-15T20:00:00+01:00', '2027-01-16T01:30:00+01:00']);
    // Clocks move at 02:00 on 28 March 2027 and at 03:00 on 31 October 2027.
    expect(range({ startDate: '2027-03-27', endDate: '2027-03-28', endTime: '01:30' })[1]).toBe('2027-03-28T01:30:00+01:00');
    expect(range({ startDate: '2027-03-27', endDate: '2027-03-28', endTime: '04:00' })[1]).toBe('2027-03-28T04:00:00+02:00');
    expect(range({ startDate: '2027-10-30', endDate: '2027-10-31', endTime: '01:30' })[1]).toBe('2027-10-31T01:30:00+02:00');
    // No end time, or one that cannot be: the end stays unknown, never guessed.
    expect(range({ startDate: '2027-01-15', endDate: '2027-01-15' })[1]).toBeUndefined();
    expect(range({ startDate: '2027-01-15', endDate: '2027-01-15', endTime: '19:00' })[1]).toBeUndefined();
    expect(range({ startDate: '2027-01-15', endDate: '2027-01-15', endTime: '25:00' })[1]).toBeUndefined();
  });

  it('uses the ticket page only as the address of a certain price', () => {
    const ticketUrl = 'https://tickets.example.test/x';
    const price = { amount: 25, currency: 'CHF', isFree: false, priceSource: 'guidle', priceField: 'offers.price' };
    const offers = (over: object) => nodes({ sourceKey: 'guidle', ...over })[0].offers;
    expect(offers({ ticketUrl })).toBeUndefined();
    expect(offers({ ticketUrl, price: { amount: null, currency: 'CHF', isFree: false } })).toBeUndefined();
    expect(offers({ ticketUrl, price })).toMatchObject({ price: 25, url: ticketUrl });
    expect(offers({ ticketUrl, price: { ...price, url: 'https://source.example.test/y' } }).url).toBe('https://source.example.test/y');
    expect(offers({ ticketUrl: 'javascript:alert(1)', price })).not.toHaveProperty('url');
  });

  it('shows on the page the separate dates it marks up', () => {
    const occurrenceDates = [day(7), day(14), day(28)];
    const event = { ...EVENT, recurring: true, startDate: day(7), endDate: day(28), occurrenceDates };
    const render = (locale: 'it' | 'de', over = {}) => renderEventDetailPage({
      locale, event: { ...event, ...over } as never, comune: 'Lugano', eventSlug: 'x', sameComuneEvents: [],
      dateStamp: today, distDir: os.tmpdir(), detailHref: () => null,
    }).html;
    const block = [...render('it').matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
      .map((match) => JSON.parse(match[1]!)).find(Array.isArray) as Record<string, any>[];
    expect(block.map((schema) => String(schema.startDate).slice(0, 10))).toEqual(occurrenceDates);
    expect(block.every((schema) => schema['@type'] === 'Event' && schema['@context'] === 'https://schema.org')).toBe(true);
    expect(render('it')).toContain('Prossime date');
    expect(render('de')).toContain('Nächste Termine');
    expect(render('it', { recurring: false, occurrenceDates: undefined })).not.toContain('Prossime date');
  });

  it('marks up only as many dates as the text of the page can carry, and lists them all', () => {
    const occurrenceDates = Array.from({ length: 10 }, (_, week) => day(7 + week * 7));
    const event = { ...EVENT, recurring: true, startDate: occurrenceDates[0], endDate: occurrenceDates[9], occurrenceDates };
    const neighbours = Array.from({ length: 11 }, (_, index) => ({
      ...EVENT, id: `tio-agenda:n${index}`, title: `Visita guidata numero ${index} nel centro storico`, startDate: day(3 + index), endDate: day(3 + index),
    }));
    const render = (sameComuneEvents: object[]) => renderEventDetailPage({
      locale: 'it', event: event as never, comune: 'Lugano', eventSlug: 'x', sameComuneEvents: sameComuneEvents as never,
      dateStamp: today, distDir: os.tmpdir(), detailHref: () => '/eventi/ticino/lugano/y/',
    }).html;
    const marked = (html: string) => [...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
      .flatMap((match) => JSON.parse(match[1]!)).filter((schema) => schema['@type'] === 'Event')
      .map((schema) => String(schema.startDate).slice(0, 10));
    const share = (html: string) => Buffer.byteLength(extractVisibleText(html)) / Buffer.byteLength(html);

    const alone = render([]);
    const dates = marked(alone);
    expect(dates.length).toBeGreaterThan(0);
    expect(dates.length).toBeLessThan(10);
    // The first ones stay, in order.
    expect(dates).toEqual(occurrenceDates.slice(0, dates.length));
    expect(share(alone)).toBeGreaterThan(0.1);
    const list = (html: string) => html.match(/Prossime date[\s\S]*?<\/dd>/)?.[0].split(' · ').length;
    expect(list(alone)).toBe(10);

    const full = render(neighbours);
    expect(marked(full).length).toBeGreaterThan(dates.length);
    expect(share(full)).toBeGreaterThan(0.1);
  });
});

describe('eventLd source attribution (#3125)', () => {
  it('does not substitute the event catalog for a missing organizer', () => {
    const guidleEvent = { ...EVENT, id: 'guidle:abc', sourceKey: 'guidle', sourceName: 'Guidle' };
    const ld = eventLd(guidleEvent as never, 'it') as Record<string, any>;
    expect(ld.organizer).toBeUndefined();
    expect(ld.performer.name).toBe('Artista di prova');
  });

  it('emits named organizer/performer metadata when the crawler supplies it', () => {
    const withPeople = {
      ...EVENT,
      organizer: { '@type': 'Organization', name: 'Organizzatore ufficiale', url: 'https://example.com/organizer' },
      performer: [{ '@type': 'Person', name: 'Artista principale' }],
    };
    const ld = eventLd(withPeople as never, 'it') as Record<string, any>;
    expect(ld.organizer).toEqual(withPeople.organizer);
    expect(ld.performer).toEqual(withPeople.performer);
  });

  it('keeps Event markup when the source has no verified performer', () => {
    const description = 'Il trio con la cantante albanese-svizzera Elina Duni, il chitarrista britannico Rob Luft e il flicornista svizzero Matthieu Michel è noto per il suo dialogo fluido tra jazz, folk e chanson. Incontra il Vision String Quartet di Berlino.';
    const sourceEvent = {
      ...EVENT,
      id: 'tio-agenda:63833',
      title: 'JazzAscona meets classicAscona',
      description,
      performer: { '@type': 'Organization', name: 'Teatro del Gatto' },
      venue: 'Teatro del Gatto',
      url: 'https://www.tio.ch/agenda/day/20260928/63833',
    };
    const sourceSchema = eventLd(sourceEvent as never, 'it') as Record<string, any>;
    expect(sourceSchema['@type']).toBe('Event');
    expect(sourceSchema.performer).toBeUndefined();

    const unknown = eventLd({
      ...EVENT,
      title: 'Zytturm Konzert',
      category: 'Konzert',
      description: 'Ein toller Abend mit Musik.',
      performer: undefined,
    } as never, 'it') as Record<string, any>;
    expect(unknown['@type']).toBe('Event');
    expect(unknown.performer).toBeUndefined();
  });

  it('does not use the event page as an organizer homepage', () => {
    const withOrganizer = {
      ...EVENT,
      organizer: { '@type': 'Organization', name: 'Vokalensemble VIVAT' },
    };
    const ld = eventLd(withOrganizer as never, 'it') as Record<string, any>;
    expect(ld.organizer).toEqual({
      '@type': 'Organization',
      name: 'Vokalensemble VIVAT',
    });
  });

  it('uses a validated rewrite in Event JSON-LD when the locale is available', () => {
    const withDescription = {
      ...EVENT,
      sourceDescriptionHash: 'a'.repeat(64),
      descriptionRewriteValidated: true,
      description: 'L’appuntamento propone musica sinfonica al LAC. La serata si svolge a Lugano.',
      descriptionByLocale: {
        it: 'L’appuntamento propone musica sinfonica al LAC. La serata si svolge a Lugano.',
      },
    };
    const ld = eventLd(withDescription as never, 'it') as Record<string, any>;
    expect(ld.description).toBe(withDescription.description);
  });

  it('suppresses a stale published rewrite when its price is not source-backed', () => {
    const stale = {
      ...EVENT,
      price: { amount: 10, currency: 'CHF', isFree: false },
      descriptionRewriteValidated: true,
      description: 'L’ingresso costa 10 CHF. La visita si svolge a Lugano.',
      descriptionByLocale: {
        it: 'L’ingresso costa 10 CHF. La visita si svolge a Lugano.',
      },
    };
    const ld = eventLd(stale as never, 'it') as Record<string, any>;
    expect(ld.description).not.toContain('10 CHF');

    const tempDistDir = mkdtempSync(path.join(os.tmpdir(), 'events-stale-description-'));
    try {
      const page = renderEventDetailPage({
        locale: 'it',
        event: stale as never,
        comune: 'Lugano',
        eventSlug: slugifyEvent(stale),
        sameComuneEvents: [stale] as never,
        dateStamp: '2026-06-30',
        distDir: tempDistDir,
        detailHref: (() => null) as never,
      });
      expect(page.html).not.toContain('10 CHF');
    } finally {
      rmSync(tempDistDir, { recursive: true, force: true });
    }
  });

  it('uses factual JSON-LD when a legacy cache miss carries a short description', () => {
    const withShortDescription = {
      ...EVENT,
      id: 'myswitzerland:short-legacy',
      description: 'Short.',
      descriptionByLocale: { it: 'Short.' },
    };
    const ld = eventLd(withShortDescription as never, 'it') as Record<string, any>;
    expect(ld.description).not.toBe('Short.');
    expect(String(ld.description)).toContain('Concerto sinfonico al LAC');
    expect(String(ld.description).length).toBeGreaterThanOrEqual(30);
  });

  it('emits location.geo when the event has coordinates', () => {
    const withGeo = { ...EVENT, geo: { lat: 46.005, lng: 8.951 } };
    const ld = eventLd(withGeo as never, 'it') as Record<string, any>;
    expect(ld.location.geo).toEqual({ '@type': 'GeoCoordinates', latitude: 46.005, longitude: 8.951 });
  });

  it('emits address.streetAddress/postalCode when known', () => {
    const withAddress = { ...EVENT, address: { street: 'Piazza Bernardino Luini 6', postalCode: '6900' } };
    const ld = eventLd(withAddress as never, 'it') as Record<string, any>;
    expect(ld.location.address.streetAddress).toBe('Piazza Bernardino Luini 6');
    expect(ld.location.address.postalCode).toBe('6900');
  });

  it('omits offers when the source provides no confident price', () => {
    const ld = eventLd(EVENT as never, 'it') as Record<string, any>;
    expect(ld.offers).toBeUndefined();
    expect(ld.isAccessibleForFree).toBeUndefined();
  });

  it('keeps addresses out of performer and organizer', () => {
    const ld = eventLd({
      ...EVENT,
      venue: 'Fiescheralp 4',
      performer: { '@type': 'Person', name: 'Artista di prova' },
      organizer: { '@type': 'Organization', name: 'Schweizer Skischule Fiesch Fiescheralp 4', url: 'https://example.com/e' },
    } as never, 'it') as Record<string, any>;
    expect(ld.performer.name).toBe('Artista di prova');
    expect(ld.organizer).toEqual({ '@type': 'Organization', name: 'Schweizer Skischule Fiesch', url: 'https://example.com/e' });
  });

  it('omits an unverified performer while keeping the required Event data', () => {
    const schema = eventLd({
      ...EVENT,
      venue: 'Fiescheralp 4',
      performer: { '@type': 'Organization', name: 'Fiescheralp 4' },
    } as never, 'it') as Record<string, any>;
    expect(schema['@type']).toBe('Event');
    expect(schema.performer).toBeUndefined();
  });

  it('keeps a named act that only looks like an address, and a venue organizing its own show', () => {
    const ld = eventLd({
      ...EVENT,
      venue: 'Teatro Sociale',
      performer: { '@type': 'Organization', name: 'Maroon 5' },
      organizer: { '@type': 'Organization', name: 'Teatro Sociale', url: 'https://example.com/t' },
    } as never, 'it') as Record<string, any>;
    expect(ld.performer.name).toBe('Maroon 5');
    expect(ld.organizer.name).toBe('Teatro Sociale');
  });

  it('omits schema for a multi-occurrence event schedule', () => {
    const ld = eventLd({
      ...EVENT,
      startDate: '2026-12-30',
      startTime: '16:30',
      endDate: '2027-02-24',
      recurring: true,
    } as never, 'it');
    expect(ld).toBeNull();
  });

  it('omits EventSeries for multiple occurrences on one date', () => {
    const ld = eventLd({
      ...EVENT,
      startDate: '2026-12-30',
      startTime: '16:30',
      endDate: '2026-12-30',
      recurring: true,
    } as never, 'it');
    expect(ld).toBeNull();
  });

  it('omits Google Event markup for recurring listings rather than using EventSeries', () => {
    expect(eventLd({ ...EVENT, recurring: true } as never, 'it')).toBeNull();
  });

  it('leaves a continuous multi-day event as one Event', () => {
    const ld = eventLd({ ...EVENT, startDate: '2026-12-01', endDate: '2026-12-05' } as never, 'it') as Record<string, any>;
    expect(ld.endDate).toBe('2026-12-05');
    expect(ld.eventSchedule).toBeUndefined();
  });

  it('emits verified price fields for a free event', () => {
    const freeEvent = { ...EVENT, price: { amount: null, currency: 'CHF', isFree: true, priceSource: 'guidle', priceField: 'isAccessibleForFree' } };
    const ld = eventLd(freeEvent as never, 'it') as Record<string, any>;
    expect(ld.offers).toMatchObject({
      '@type': 'Offer',
      price: 0,
      priceCurrency: 'CHF',
    });
    expect(ld.isAccessibleForFree).toBe(true);
    expect(ld.offers.availability).toBeUndefined();
    expect(ld.offers.validFrom).toBeUndefined();
    expect(ld.offers.url).toBeUndefined();
  });

  it('emits verified price fields for a paid event', () => {
    const paidEvent = { ...EVENT, price: { amount: 25, currency: 'CHF', isFree: false, priceSource: 'myswitzerland', priceField: 'offers.price' } };
    const ld = eventLd(paidEvent as never, 'it') as Record<string, any>;
    expect(ld.offers.price).toBe(25);
    expect(ld.offers.priceCurrency).toBe('CHF');
    expect(ld.offers.availability).toBeUndefined();
    expect(ld.offers.validFrom).toBeUndefined();
    expect(ld.offers.url).toBeUndefined();
  });

  it('emits an ImageObject only for the allowlisted open-licence source', () => {
    const withImage = {
      ...EVENT,
      sourceKey: 'openagenda',
      sourceName: 'OpenAgenda',
      imageUrl: '/images/events/openagenda-abc.jpg',
      imageCredit: 'OpenAgenda',
      imageLicense: 'Licence Ouverte 2.0',
      imageLicenseUrl: 'https://doc.openagenda.com/fr/article/conditions-generales-dutilisation-xq325m/',
    };
    const ld = eventLd(withImage as never, 'it') as Record<string, any>;
    expect(ld.image['@type']).toBe('ImageObject');
    expect(ld.image.contentUrl).toBe('https://frontaliereticino.ch/images/events/openagenda-abc.jpg');
    expect(ld.image.url).toBe('https://frontaliereticino.ch/images/events/openagenda-abc.jpg');
    expect(ld.image.creditText).toBe('OpenAgenda');
    // The image is admitted only with per-image evidence; structured data
    // points to OpenAgenda's terms, never to a fictitious site-owned licence.
    expect(ld.image.license).toBe('https://doc.openagenda.com/fr/article/conditions-generales-dutilisation-xq325m/');
    expect(ld.image.acquireLicensePage).toBe('https://doc.openagenda.com/fr/article/conditions-generales-dutilisation-xq325m/');
    expect(ld.image.creator).toEqual({ '@type': 'Organization', name: 'OpenAgenda' });
    expect(ld.image.copyrightNotice).toBeTruthy();
  });

  it('uses the category catalog image when the event has no event-specific image', () => {
    const withoutImage = eventLd(EVENT as never, 'it') as Record<string, any>;
    expect(withoutImage.image.contentUrl).toBe('https://frontaliereticino.ch/images/events/catalog/musica.svg');
  });

  it('never hotlinks a raw non-mirrored third-party image URL', () => {
    // Defense-in-depth: every crawler is contracted to only ever store a
    // mirrored `/images/events/...` path (or leave imageUrl unset), but a
    // stale pre-mirroring dataset snapshot could still carry a raw URL. That
    // must NEVER be embedded (hotlinked) into production JSON-LD; the
    // deterministic category image remains the safe fallback.
    const hotlinked = { ...EVENT, imageUrl: 'https://biglietteria.ch/files/flyer.jpg' };
    const ld = eventLd(hotlinked as never, 'it') as Record<string, any>;
    expect(ld.image.contentUrl).toBe('https://frontaliereticino.ch/images/events/catalog/musica.svg');
  });

  it('falls back to the catalog image for a stale mirrored URL from a removed source', () => {
    const stale = { ...EVENT, sourceKey: 'myswitzerland', imageUrl: '/images/events/myswitzerland-old.webp' };
    const ld = eventLd(stale as never, 'it') as Record<string, any>;
    expect(ld.image.contentUrl).toBe('https://frontaliereticino.ch/images/events/catalog/musica.svg');
  });
});

describe('renderEventDetailPage', () => {
  const distDir = mkdtempSync(path.join(os.tmpdir(), 'events-detail-'));
  const detailHref = (e: { id: string }) =>
    e.id === EVENT.id ? null : pathForEventDetail('it', 'Lugano', 'altro');
  const other = { ...EVENT, id: 'tio-agenda:43', title: 'Mostra fotografica', startTime: undefined };
  const page = renderEventDetailPage({
    locale: 'it',
    event: EVENT as never,
    comune: 'Lugano',
    eventSlug: slugifyEvent(EVENT),
    sameComuneEvents: [EVENT, other] as never,
    dateStamp: '2026-06-30',
    distDir,
    detailHref: detailHref as never,
  });

  it('emits validator-clean future Event JSON-LD in four locales with only proven countries', () => {
    const titles = {
      it: 'Evento pubblico sintetico',
      en: 'Synthetic public event',
      de: 'Synthetische öffentliche Veranstaltung',
      fr: 'Événement public synthétique',
    } as const;
    const cases = [
      { id: 'ch', locality: 'Lugano', comune: 'Lugano', placeName: 'Lugano', canton: 'TI', country: 'CH' },
      { id: 'li', locality: '', comune: '', placeName: 'Vaduz', canton: '', country: 'LI' },
      { id: 'unknown', locality: 'Singen', comune: 'Singen', placeName: 'Singen', canton: '', country: undefined },
      { id: 'at', locality: 'Bregenz', comune: 'Bregenz', placeName: 'Bregenz', canton: '', country: undefined },
    ] as const;

    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      for (const countryCase of cases) {
        const event = {
          ...EVENT,
          id: `e7:${countryCase.id}:${locale}`,
          title: 'Synthetic public event',
          titleByLocale: titles,
          startDate: '2027-01-15',
          endDate: '2027-01-15',
          startTime: undefined,
          venue: 'Synthetic Hall',
          comune: countryCase.comune,
          placeName: countryCase.placeName,
          canton: countryCase.canton,
          address: { street: 'Synthetic Avenue 1', locality: countryCase.locality },
          performer: undefined,
          organizer: undefined,
          price: undefined,
        };
        const rendered = renderEventDetailPage({
          locale,
          event: event as never,
          comune: countryCase.placeName,
          eventSlug: slugifyEvent(event),
          sameComuneEvents: [event] as never,
          dateStamp: '2026-12-28',
          distDir,
          detailHref: (() => null) as never,
        });
        const eventSchema = [...rendered.html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
          .map((match) => JSON.parse(match[1]!) as Record<string, any>)
          .find((schema) => schema['@type'] === 'Event');

        expect(eventSchema).toBeDefined();
        expect(eventSchema?.name).toBe(titles[locale]);
        expect(eventSchema?.performer).toBeUndefined();
        expect(eventSchema?.organizer).toBeUndefined();
        expect(eventSchema?.offers).toBeUndefined();
        expect(eventSchema?.location.address.addressCountry).toBe(countryCase.country);
        expect(validateEventStructuredData(eventSchema, rendered.urlPath, { allowUnknownAddressCountry: true })).toEqual([]);
      }
    }
  });

  it('removes the E5 source-free filler from human copy and uses factual JSON-LD instead', () => {
    const fallback = buildMinimalRewriteDescriptions({ facts: { venue: 'Synthetic Hall', comune: 'Lugano' } });
    expect(fallback).toBeTruthy();
    const titles = {
      it: 'Evento pubblico sintetico',
      en: 'Synthetic public event',
      de: 'Synthetische öffentliche Veranstaltung',
      fr: 'Événement public synthétique',
    } as const;

    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const event = {
        ...EVENT,
        id: `e7:filler:${locale}`,
        title: 'Synthetic public event',
        titleByLocale: titles,
        startDate: '2027-01-15',
        endDate: '2027-01-15',
        venue: 'Synthetic Hall',
        comune: 'Lugano',
        address: { street: 'Synthetic Avenue 1', locality: 'Lugano' },
        description: fallback![locale],
        descriptionByLocale: fallback,
        descriptionRewriteValidated: true,
        descriptionNamesVerified: true,
      };
      const rendered = renderEventDetailPage({
        locale,
        event: event as never,
        comune: 'Lugano',
        eventSlug: slugifyEvent(event),
        sameComuneEvents: [event] as never,
        dateStamp: '2026-12-28',
        distDir,
        detailHref: (() => null) as never,
      });
      const eventSchema = [...rendered.html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
        .map((match) => JSON.parse(match[1]!) as Record<string, any>)
        .find((schema) => schema['@type'] === 'Event');

      expect(rendered.html).not.toContain(fallback![locale]);
      expect(eventSchema).toBeDefined();
      expect(isMinimalRewriteDescription(String(eventSchema?.description))).toBe(false);
      expect(eventSchema?.description).not.toBe(fallback![locale]);
      expect(eventSchema?.description).toContain(titles[locale]);
      expect(validateEventStructuredData(eventSchema, rendered.urlPath, { allowUnknownAddressCountry: true })).toEqual([]);
    }
  });

  it.each([
    'TEST - Synthetic probe',
    'test - prova',
    'Test - Mixed case probe',
    'Test Event',
    'Test Veranstaltung',
    'Sera privata (intern)',
  ])(
    'keeps the page but omits Event JSON-LD for non-public title %s',
    (title) => {
      const startDate = '2027-01-15';
      const event = { ...EVENT, id: `e7:non-public:${title}`, title, startDate, endDate: startDate };
      const rendered = renderEventDetailPage({
        locale: 'it',
        event: event as never,
        comune: 'Lugano',
        eventSlug: slugifyEvent(event),
        sameComuneEvents: [event] as never,
        dateStamp: '2026-12-28',
        distDir,
        detailHref: (() => null) as never,
      });

      expect(rendered.urlPath.endsWith('/')).toBe(true);
      expect(rendered.html).toContain('"@type":"BreadcrumbList"');
      expect(rendered.html).not.toContain('"@type":"Event"');
    },
  );

  it('declares demand-gated upcoming details without changing their content or ad policy', () => {
    const demandGated = renderEventDetailPage({
      locale: 'it',
      event: EVENT as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(EVENT),
      sameComuneEvents: [EVENT, other] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: detailHref as never,
      demandIndexable: false,
    });

    expect(demandGated.wordCount).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
    expect(demandGated.html).toContain('noindex,follow');
    expect(demandGated.html).toContain(EVENT_DETAIL_NOINDEX_TARGET_MARKER);
    expect(demandGated.html).toMatch(/data-ad-placement=["']?event-detail-inline["']?/);
  });

  it('keeps event-detail titles and headings concise while retaining the place and date', () => {
    const longEvent = {
      ...EVENT,
      title: 'Sing & Jam Session Zusammen Singen und Musizieren für alle Generationen',
      startDate: '2026-10-18',
      comune: 'Lugano',
    };
    const rendered = renderEventDetailPage({
      locale: 'it',
      event: longEvent as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(longEvent),
      sameComuneEvents: [longEvent] as never,
      dateStamp: '2026-10-17',
      distDir,
      detailHref: (() => null) as never,
    });
    const titleTag = /<title>([^<]*)<\/title>/.exec(rendered.html)?.[1] ?? '';
    const h1Html = /<h1[^>]*>(.*?)<\/h1>/.exec(rendered.html)?.[1] ?? '';
    const h1 = h1Html.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');

    expect(titleTag.length).toBeGreaterThan(0);
    expect(titleTag.length).toBeLessThanOrEqual(60);
    expect(titleTag).toContain('Lugano');
    expect(h1.length).toBeLessThanOrEqual(70);
    expect(h1).toContain('Lugano');
    expect(h1).toContain('2026-10-18');
  });

  it('preserves a trailing language qualifier when truncating event titles', () => {
    const title = 'Les secrets du monde fongique : à la découverte des champignons du Jardin Botanique de Genève';
    const variants = [
      { ...EVENT, id: 'myswitzerland:fungi-fr', title, startDate: '2026-10-21', comune: 'Genève' },
      { ...EVENT, id: 'myswitzerland:fungi-en', title: `${title} - En anglais`, startDate: '2026-10-21', comune: 'Genève' },
    ];
    const pages = variants.map((event) => renderEventDetailPage({
      locale: 'it',
      event: event as never,
      comune: 'Genève',
      eventSlug: slugifyEvent(event),
      sameComuneEvents: [event] as never,
      dateStamp: '2026-10-20',
      distDir,
      detailHref: (() => null) as never,
    }));
    const titles = pages.map((page) => /<title>([^<]*)<\/title>/.exec(page.html)?.[1] ?? '');
    const headings = pages.map((page) => /<h1[^>]*>(.*?)<\/h1>/.exec(page.html)?.[1] ?? '');

    expect(titles[0]).not.toBe(titles[1]);
    expect(headings[0]).not.toBe(headings[1]);
    expect(titles[1]).toContain('En anglais');
    expect(headings[1]).toContain('En anglais');
    expect(titles[0].length).toBeLessThanOrEqual(60);
    expect(titles[1].length).toBeLessThanOrEqual(60);
    expect(headings[0].length).toBeLessThanOrEqual(70);
    expect(headings[1].length).toBeLessThanOrEqual(70);
  });

  it('disambiguates capped titles that would otherwise collapse distinct events', () => {
    const events = [
      {
        ...EVENT,
        id: 'ge-agenda:escape-parc',
        title: 'Escape Game en extérieur dans le parc des Bastions',
        startDate: '2026-10-21',
        endDate: '2026-10-25',
        comune: 'Genève',
        canton: 'GE',
      },
      {
        ...EVENT,
        id: 'ge-agenda:escape-ville',
        title: 'Escape Game en plein air dans la Vieille Ville',
        startDate: '2026-10-21',
        endDate: '2026-10-25',
        comune: 'Genève',
        canton: 'GE',
      },
      {
        ...EVENT,
        id: 'ge-agenda:histoires',
        title: 'Histoires gravées dans la pierre',
        startDate: '2026-10-22',
        comune: 'Genève',
        canton: 'GE',
      },
      {
        ...EVENT,
        id: 'ge-agenda:histoires-complet',
        title: 'Histoires gravées dans la pierre * COMPLET *',
        startDate: '2026-10-22',
        comune: 'Genève',
        canton: 'GE',
      },
    ];
    const disambiguators = buildEventDetailTitleDisambiguators(events as never);
    const titles = events.map((event) => {
      const rendered = renderEventDetailPage({
        locale: 'it',
        event: event as never,
        comune: 'Genève',
        eventSlug: slugifyEvent(event),
        sameComuneEvents: events as never,
        dateStamp: '2026-10-23',
        distDir,
        detailHref: (() => null) as never,
        metaTitleDisambiguator: disambiguators.get(`it|${event.id}`),
      });
      return /<title>([^<]*)<\/title>/.exec(rendered.html)?.[1] ?? '';
    });

    expect(new Set(titles).size).toBe(titles.length);
    expect(titles.every((title) => title.length <= 60)).toBe(true);
    expect(titles.some((title) => title.includes('Bastions'))).toBe(true);
    expect(titles.some((title) => title.includes('COMPLET'))).toBe(true);
  });

  it('disambiguates shell-normalized title collisions across different events and locales', () => {
    const sharedTitle = 'International cultural festival with a long headline';
    const comune = 'Comune dei Grigioni con nome molto lungo';
    const events = [
      {
        ...EVENT,
        id: 'myswitzerland:cross-locale-it',
        title: 'Italian fallback title',
        titleByLocale: { it: sharedTitle, en: 'Different English title' },
        startDate: '2026-10-21',
        comune,
        canton: 'GR',
      },
      {
        ...EVENT,
        id: 'myswitzerland:cross-locale-en',
        title: 'English fallback title',
        titleByLocale: { it: 'Different Italian title', en: sharedTitle },
        startDate: '2026-10-21',
        comune,
        canton: 'GR',
      },
    ];
    const disambiguators = buildEventDetailTitleDisambiguators(events as never);
    const titles = [
      { event: events[0], locale: 'it' as const },
      { event: events[1], locale: 'en' as const },
    ].map(({ event, locale }) => {
      const rendered = renderEventDetailPage({
        locale,
        event: event as never,
        comune,
        eventSlug: slugifyEvent(event),
        sameComuneEvents: events as never,
        dateStamp: '2026-10-23',
        distDir,
        detailHref: (() => null) as never,
        metaTitleDisambiguator: disambiguators.get(`${locale}|${event.id}`),
      });
      return /<title>([^<]*)<\/title>/.exec(rendered.html)?.[1] ?? '';
    });

    expect(titles[0]).not.toBe(titles[1]);
    expect(titles.every((title) => title.length <= 60)).toBe(true);
  });

  it('probes a deterministic ordinal when both disambiguator candidates are claimed', () => {
    const collisionTitle = 'Night';
    // These two route ids intentionally share the deterministic 32-bit token
    // so the test exercises the residual ordinal path with distinct records.
    const firstId = 'ge-agenda:hc-3acdac2a';
    const events = [
      {
        ...EVENT,
        id: 'ge-agenda:ordinal-claims-human',
        title: collisionTitle,
        startDate: '2026-10-21',
        endDate: '2026-10-21',
        venue: 'Hall',
        comune: 'Genève',
        canton: 'GE',
      },
      {
        ...EVENT,
        id: 'ge-agenda:hc-a262df6c',
        title: collisionTitle,
        startDate: '2026-10-21',
        endDate: '2026-10-21',
        venue: 'Hall',
        comune: 'Genève',
        canton: 'GE',
      },
      {
        ...EVENT,
        id: firstId,
        title: collisionTitle,
        startDate: '2026-10-21',
        endDate: '2026-10-21',
        venue: 'Hall',
        comune: 'Genève',
        canton: 'GE',
      },
    ];
    const disambiguators = buildEventDetailTitleDisambiguators(events as never);

    expect(disambiguators.get(`it|${firstId}`)).toBe(`rif. ${stableTitleToken(firstId)}-2`);

    const titles = events.map((event) => {
      const rendered = renderEventDetailPage({
        locale: 'it',
        event: event as never,
        comune: 'Genève',
        eventSlug: slugifyEvent(event),
        sameComuneEvents: events as never,
        dateStamp: '2026-10-23',
        distDir,
        detailHref: (() => null) as never,
        metaTitleDisambiguator: disambiguators.get(`it|${event.id}`),
      });
      return /<title>([^<]*)<\/title>/.exec(rendered.html)?.[1] ?? '';
    });

    expect(new Set(titles).size).toBe(titles.length);
  });

  it('uses a source-provided multi-day range in metadata, FAQ and valid Event markup', () => {
    const multiDayEvent = {
      ...EVENT,
      id: 'myswitzerland:14afb8e8eff74937bc703ae26d632bdb',
      title: 'Fiera di San Martino',
      startDate: '2026-11-11',
      endDate: '2026-11-15',
      startTime: undefined,
      category: 'Event',
      venue: 'San Martino',
      comune: 'Mendrisio',
      canton: 'TI',
      sourceKey: 'myswitzerland',
      sourceName: 'MySwitzerland',
      url: 'https://www.myswitzerland.com/it-ch/scoprire-la-svizzera/manifestazioni/fiera-di-san-martino/',
    };
    const rendered = renderEventDetailPage({
      locale: 'it',
      event: multiDayEvent as never,
      comune: 'Mendrisio',
      eventSlug: slugifyEvent(multiDayEvent),
      sameComuneEvents: [multiDayEvent] as never,
      dateStamp: '2026-10-14',
      distDir,
      detailHref: (() => null) as never,
    });
    const canonicalUrl = 'https://frontaliereticino.ch' + rendered.urlPath;
    const schemas = [...rendered.html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
      .map((match) => JSON.parse(match[1]!) as Record<string, any>);
    const eventSchema = schemas.find((schema) => schema['@type'] === 'Event');
    const faqSchema = schemas.find((schema) => schema['@type'] === 'FAQPage');
    const title = rendered.html.match(/<title>([^<]*)<\/title>/)?.[1] || '';
    const descriptionTag = rendered.html.match(/<meta[^>]*name=description[^>]*>/)?.[0] || '';

    expect(rendered.urlPath).toBe('/eventi/ticino/mendrisio/fiera-di-san-martino-2026-11-11/');
    expect(title).toContain('11–15 nov 2026');
    expect(descriptionTag).toContain('15 nov 2026');
    expect(rendered.html).toContain('href="' + canonicalUrl + '"');
    expect(eventSchema).toBeDefined();
    expect(eventSchema?.startDate).toBe('2026-11-11');
    expect(eventSchema?.endDate).toBe('2026-11-15');
    expect(validateEventStructuredData(eventSchema, canonicalUrl, { allowUnknownAddressCountry: true })).toEqual([]);
    expect(rendered.html).toContain('"@type":"Event"');
    expect(String(faqSchema?.mainEntity?.[0]?.acceptedAnswer?.text)).toContain('15 nov 2026');
  });

  it('emits at the canonical per-event path', () => {
    expect(page.urlPath).toBe(`/eventi/ticino/lugano/${slugifyEvent(EVENT)}/`);
  });
  it('is indexable (rich enough body, ≥ MIN_INDEXABLE_WORDS)', () => {
    expect(page.wordCount).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
    expect(page.html).toContain('robots');
    expect(page.html).toContain('max-image-preview:large');
    expect(page.html).not.toContain('noindex');
  });
  it('publishes an Event with Google-required facts while preserving canonical, breadcrumb and FAQ', () => {
    // (HTML is minified — JSON-LD has no spaces after colons)
    expect(page.html).toContain('Concerto sinfonico al LAC');
    expect(page.html).toContain('"@type":"Event"');
    expect(page.html).toContain(`href="https://frontaliereticino.ch/eventi/ticino/lugano/${slugifyEvent(EVENT)}/"`);
    expect(page.html).toContain('"@type":"BreadcrumbList"');
    expect(page.html).toContain('"@type":"FAQPage"');
  });
  it('keeps the detail page factual and indexable while the rewrite is pending', () => {
    expect(page.html).toContain('"@type":"Event"');
    const eventSchema = eventLd(EVENT as never, 'it') as Record<string, unknown>;
    expect(String(eventSchema.description)).toContain('Concerto sinfonico al LAC');
    expect(String(eventSchema.description).length).toBeGreaterThanOrEqual(30);
    expect(page.html).toContain("Per date e dettagli aggiornati, consulta il sito ufficiale dell'evento.");
    expect(page.html).toContain('LAC Lugano Arte e Cultura');
    expect(page.html).not.toContain('Descrizione reale raccolta dal crawler');
  });
  it('cleans escaped rewrite HTML in visible copy and Event JSON-LD', () => {
    const markedUpEvent = {
      ...EVENT,
      id: 'myswitzerland:queen',
      title: 'The Music of QUEEN - Live',
      description: '&lt;b&gt;L’exposition présente un programme musical. La séance se déroule à Bâle.&lt;/b&gt;',
      descriptionRewriteValidated: true,
      descriptionByLocale: {
        fr: '&lt;b&gt;L’exposition présente un programme musical. La séance se déroule à Bâle.&lt;/b&gt;',
      },
    };
    const markedUpPage = renderEventDetailPage({
      locale: 'fr',
      event: markedUpEvent as never,
      comune: 'Basel',
      eventSlug: slugifyEvent(markedUpEvent),
      sameComuneEvents: [markedUpEvent] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    expect(cleanEventText('<p><b>Queen &amp; Friends</b><br>Live</p>')).toBe('Queen & Friends Live');
    expect(cleanEventText('Un &eacute;vénement &NotEqualTilde;')).toBe('Un événement ≂̸');
    expect(cleanEventText('Treffpunkt: Mehrzweckplatz Zwischenb&auml;chen')).toBe('Treffpunkt: Mehrzweckplatz Zwischenbächen');
    expect(cleanEventText('&amp;auml;')).toBe('ä');
    expect(cleanEventText('_Fonte: Ticinonline, 24 febbraio 2026_')).toBe('Fonte: Ticinonline, 24 febbraio 2026');
    expect(cleanEventText('*Huitante-Six*')).toBe('Huitante-Six');
    expect(cleanEventText('# Concert annuel 2027 ### Concert annuel avant')).toBe('Concert annuel 2027 Concert annuel avant');
    expect(markedUpPage.html).toContain('L’exposition présente un programme musical. La séance se déroule à Bâle.');
    expect(markedUpPage.html).not.toContain('&lt;b&gt;');
    expect(markedUpPage.html).not.toContain('<b>');
    expect(markedUpPage.html).toContain('"@type":"Event"');
    const candidate = eventLd(markedUpEvent as never, 'fr') as Record<string, unknown>;
    expect(String(candidate.description)).toContain('L’exposition présente un programme musical. La séance se déroule à Bâle.');
  });
  it('falls back from corrupt venue fields and cleans event markup in visible copy and schema', () => {
    const corruptEvent = {
      ...EVENT,
      id: 'myswitzerland:glarona-corrupt',
      title: '*Alpine Gouache*',
      venue: 'Bergrestaurant Ch�mistube',
      address: { street: 'Grotzenb�el', locality: 'Braunwald', postalCode: '8784' },
      description: '## *Mostra alpina*',
    };
    const corruptPage = renderEventDetailPage({
      locale: 'it',
      event: corruptEvent as never,
      comune: 'Glarus Süd',
      eventSlug: slugifyEvent(corruptEvent),
      sameComuneEvents: [corruptEvent] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    const schema = eventLd(corruptEvent as never, 'it') as Record<string, any>;
    expect(corruptPage.html).toContain('Braunwald');
    expect(corruptPage.html).toContain('Alpine Gouache');
    expect(corruptPage.html).not.toContain('Ch�mistube');
    expect(corruptPage.html).not.toContain('Grotzenb�el');
    expect(corruptPage.html).not.toContain('*Alpine Gouache*');
    expect(corruptPage.html).toContain('"@type":"Event"');
    expect(schema.location.name).toBe('Braunwald');
    expect(schema.location.address.streetAddress).toBeUndefined();
    expect(schema.location.address.addressLocality).toBe('Braunwald');
  });
  it('uses the art-directed hero and one contextual AdSense slot on indexable details', () => {
    expect(page.html).toContain('ev-hero-backdrop');
    expect(page.html).toContain('style="background-image:url(');
    expect(page.html).not.toMatch(/ev-hero-backdrop[^>]*\bsrc=/);
    expect(page.html).toContain('ev-hero-surface');
    expect(page.html).toContain('prefers-reduced-motion:reduce');
    expect(page.html.match(new RegExp(`data-ad-slot=["']?${AD_SLOTS.ARTICLE_INLINE_MOBILE.slot}`, 'g'))).toHaveLength(1);
    expect(page.html.match(new RegExp(`data-ad-slot=["']?${AD_SLOTS.SSG_END_MULTIPLEX.slot}`, 'g'))).toHaveLength(1);
    expect(page.html).toContain('data-events-page=event_detail');
    expect(page.html).toContain('data-events-lifecycle=active');
  });

  it('renders a generated library image with localized disclosure and provider terms', () => {
    const generatedEvent = {
      ...EVENT,
      id: 'event-library:music',
      imageUrl: '/images/events/library/event-musica-ticino-confine-primavera-estate.webp',
      imageAssetId: 'event-musica-ticino-confine-primavera-estate',
      imageAssetSha256: 'b'.repeat(64),
      imageLicense: 'generated-provider',
      imageLicenseUrl: 'https://openai.com/policies/terms-of-use/',
      imageCredit: 'frontaliereticino.ch',
      imageProvider: 'openai-codex',
    };
    const generatedPage = renderEventDetailPage({
      locale: 'it',
      event: generatedEvent as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(generatedEvent),
      sameComuneEvents: [generatedEvent] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    expect(generatedPage.html).toContain('/images/events/library/event-musica-ticino-confine-primavera-estate.webp');
    expect(generatedPage.html).toContain('Immagine illustrativa generata con IA');
    expect(generatedPage.html).toContain('https://openai.com/policies/terms-of-use/');
    expect(generatedPage.html).toContain('"@type":"Event"');
    const eventSchema = [...generatedPage.html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
      .map((match) => JSON.parse(match[1]!) as Record<string, any>)
      .find((schema) => schema['@type'] === 'Event');
    expect(eventSchema?.image?.license).toBe('https://openai.com/policies/terms-of-use/');
    expect(generatedPage.html).toContain('property=og:image:type content=image/jpeg');
  });

  it('renders a licensed library photo credit and its exact ImageObject licence fields', () => {
    const photoEvent = {
      ...EVENT,
      id: 'event-library:photo',
      imageUrl: '/images/events/library/event-lago-laghi-primavera-v02.webp',
      imageAssetId: 'event-lago-laghi-primavera-v02',
      imageLicense: 'CC BY-SA 4.0',
      imageLicenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
      imageCredit: 'Ada Wikimedia · CC BY-SA 4.0',
      imageProvider: 'wikimedia',
      imageAuthor: { name: 'Ada Wikimedia', url: 'https://commons.wikimedia.org/wiki/User:Ada' },
      imageSourcePageUrl: 'https://commons.wikimedia.org/wiki/File:Lago.jpg',
      imageCopyrightNotice: '© Ada Wikimedia',
      imageAcquireLicensePage: 'https://commons.wikimedia.org/wiki/File:Lago.jpg',
      imageModifications: ['cropped', 'resized', 'converted-to-webp'],
    };
    const ld = eventLd(photoEvent as never, 'it') as Record<string, any>;
    expect(ld.image.creditText).toBe(`${photoEvent.imageCredit} · cropped, resized and converted to WebP`);
    expect(ld.image.license).toBe('https://creativecommons.org/licenses/by-sa/4.0/');
    expect(ld.image.copyrightNotice).toBe(photoEvent.imageCopyrightNotice);
    expect(ld.image.acquireLicensePage).toBe(photoEvent.imageAcquireLicensePage);
    expect(ld.image.creator).toMatchObject({ '@type': 'Person', name: 'Ada Wikimedia' });
    const photoPage = renderEventDetailPage({
      locale: 'it',
      event: photoEvent as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(photoEvent),
      sameComuneEvents: [photoEvent] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    expect(photoPage.html).toMatch(/data-event-image-credit(?:="|=)licensed/);
    expect(photoPage.html).toContain('Ada Wikimedia');
    expect(photoPage.html).toContain('https://creativecommons.org/licenses/by-sa/4.0/');
    expect(photoPage.html).toContain('ritagliata, ridimensionata e convertita in WebP');
    expect(photoPage.html).not.toContain('Immagine illustrativa generata con IA');
  });

  it('uses a German single-event title and a concrete search description', () => {
    const germanPage = renderEventDetailPage({
      locale: 'de',
      event: EVENT as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(EVENT),
      sameComuneEvents: [EVENT] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    const title = germanPage.html.match(/<title>([^<]*)<\/title>/)?.[1] || '';
    const description = germanPage.html.match(/<meta name=description content="([^"]*)">/)?.[1] || '';
    expect(title).toContain('Veranstaltung');
    expect(title).not.toContain('Veranstaltungen');
    expect(description).toContain('Aktuelle Termine und Details stehen auf der offiziellen Veranstaltungsseite.');
  });

  it('adds one reserved in-feed slot after the first 12 cards on an indexable list', () => {
    const events = Array.from({ length: 13 }, (_, index) => ({
      ...EVENT,
      id: `tio-agenda:list-${index}`,
      title: `Evento in lista ${index}`,
      startDate: `2026-07-${String(index + 1).padStart(2, '0')}`,
    }));
    const listPage = renderComunePage({
      locale: 'it',
      canton: 'TI',
      comune: 'Lugano',
      events: events as never,
      dateStamp: '2026-06-30',
      weekendDays: new Set<string>(),
      distDir,
    });
    expect(listPage.html).toContain('data-ad-placement=events-list-infeed');
    expect(listPage.html.match(new RegExp(`data-ad-slot=${AD_SLOTS.EVENTS_LIST_INFEED.slot}`, 'g'))).toHaveLength(1);
    expect(listPage.html).not.toContain('EVENTS_LIST_INFEED');
    expect(listPage.html).toContain('data-events-page=events_comune');
  });
  it('uses the existing catalog placeholder for a stale MySwitzerland thumbnail', () => {
    const myswitzerlandEvent = {
      ...EVENT,
      id: 'myswitzerland:queen-basel',
      title: 'The Music of QUEEN - Live',
      sourceKey: 'myswitzerland',
      sourceName: 'MySwitzerland',
      imageUrl: '/images/events/myswitzerland-queen-basel.webp',
      venue: 'Musical Theater Basel',
      comune: 'Basel',
      canton: 'BS',
      startDate: '2026-09-19',
      endDate: '2026-09-19',
    };
    const myswitzerlandPage = renderEventDetailPage({
      locale: 'fr',
      event: myswitzerlandEvent as never,
      comune: 'Basel',
      eventSlug: slugifyEvent(myswitzerlandEvent),
      sameComuneEvents: [myswitzerlandEvent] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    expect(myswitzerlandPage.html).toContain('data-hero-mode=image');
    expect(myswitzerlandPage.html).toContain('/images/events/catalog/');
    expect(myswitzerlandPage.html).not.toContain('/images/events/myswitzerland-queen-basel.webp');

    const guidlePage = renderEventDetailPage({
      locale: 'it',
      event: { ...EVENT, sourceKey: 'guidle', sourceName: 'Guidle', imageUrl: '/images/events/guidle-abc.jpg' } as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(EVENT),
      sameComuneEvents: [EVENT] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    expect(guidlePage.html).toContain('data-hero-mode=image');
    expect(guidlePage.html).toContain('/images/events/catalog/');
    expect(guidlePage.html).not.toContain('/images/events/guidle-abc.jpg');
  });
  it('keeps historical detail pages indexable with their true past Event JSON-LD', () => {
    const pastEvent = { ...EVENT, startDate: '2026-05-04', endDate: '2026-05-04' };
    const pastPage = renderEventDetailPage({
      locale: 'it',
      event: pastEvent as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(pastEvent),
      sameComuneEvents: [pastEvent] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
      isPast: true,
    });
    expect(pastPage.html).toContain('index, follow');
    expect(pastPage.html).not.toContain('noindex');
    const schemas = [...pastPage.html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
      .map((match) => JSON.parse(match[1]!) as Record<string, any>);
    const eventSchema = schemas.find((schema) => schema['@type'] === 'Event')!;
    expect(eventSchema.startDate).toBe('2026-05-04T20:00:00+02:00');
    // The source states no end time: a date-only end would read as midnight, before the start.
    expect(eventSchema.endDate).toBeUndefined();
    expect(eventSchema.eventStatus).toBe('https://schema.org/EventScheduled');
    // What the source does not say stays unsaid on an ended event too.
    expect(eventSchema.organizer).toBeUndefined();
    expect(eventSchema.offers).toBeUndefined();
    expect(pastPage.html).toContain('"@type":"BreadcrumbList"');
    expect(pastPage.html).toContain('data-events-lifecycle=past');
    expect(pastPage.html).toContain('<strong>Evento concluso.</strong>');
    expect(pastPage.html).toMatch(new RegExp(`data-ad-slot=["']?${AD_SLOTS.ARTICLE_INLINE_MOBILE.slot}`));
    expect(pastPage.html).toMatch(new RegExp(`data-ad-slot=["']?${AD_SLOTS.SSG_END_MULTIPLEX.slot}`));
  });
  it('shows the ended notice in all four locales, linking to events still to come', () => {
    const pastEvent = { ...EVENT, startDate: '2026-05-04', endDate: '2026-05-04' };
    const render = (locale: 'it' | 'en' | 'de' | 'fr', sameComuneEvents: unknown[]) => renderEventDetailPage({
      locale,
      event: pastEvent as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(pastEvent),
      sameComuneEvents: sameComuneEvents as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
      isPast: true,
    }).html;
    const labels = { it: 'Evento concluso.', en: 'Event ended.', de: 'Veranstaltung beendet.', fr: 'Événement terminé.' };
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const html = render(locale, []);
      expect(html).toContain(`<strong>${labels[locale]}</strong>`);
      // No upcoming event in the comune: the link goes to the national index.
      const notice = html.slice(html.indexOf('<strong>' + labels[locale]));
      expect(notice.slice(0, notice.indexOf('</p>'))).toMatch(new RegExp(`href="?${EVENTS_INDEX_PATH[locale].replace(/\/$/, '')}/["> ]`));
      expect(html).not.toContain('noindex');
    }
    const withLive = render('it', [{ ...EVENT, id: 'tio-agenda:next' }]);
    const notice = withLive.slice(withLive.indexOf('<strong>Evento concluso.'));
    expect(notice.slice(0, notice.indexOf('</p>'))).toMatch(/href="?\/eventi\/ticino\/lugano\/["> ]/);
  });

  it('links the verified event source as a follow official-site CTA and lists other events in the comune', () => {
    expect(page.html).toContain(EVENT.url);
    expect(page.html).toMatch(/rel=(?:"noopener"|noopener)/);
    expect(page.html).not.toMatch(/rel="nofollow noopener"/);
    expect(page.html).toContain('name=twitter:card content=summary_large_image');
    expect(page.html).toContain('Mostra fotografica'); // the other comune event
  });
  it('emits hreflang for all four locales', () => {
    for (const seg of ['/eventi/ticino/lugano/', '/en/events/ticino/lugano/', '/de/veranstaltungen/tessin/lugano/', '/fr/evenements/tessin/lugano/']) {
      expect(page.html).toContain(seg);
    }
  });

  it('distinguishes same-titled event dates in the title and visible H1', () => {
    const laterEvent = { ...EVENT, id: 'tio-agenda:later', startDate: '2026-07-11', endDate: '2026-07-11' };
    const firstPage = renderEventDetailPage({
      locale: 'it',
      event: EVENT as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(EVENT),
      sameComuneEvents: [EVENT] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    const laterPage = renderEventDetailPage({
      locale: 'it',
      event: laterEvent as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(laterEvent),
      sameComuneEvents: [laterEvent] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    const firstTitle = firstPage.html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
    const laterTitle = laterPage.html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
    const firstH1 = firstPage.html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1] ?? '';
    const laterH1 = laterPage.html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1] ?? '';
    expect(firstTitle).not.toBe(laterTitle);
    expect(firstH1).not.toBe(laterH1);
    expect(firstTitle).toContain('2026-07-04');
    expect(laterTitle).toContain('2026-07-11');
    expect(firstH1).toContain('2026-07-04');
    expect(laterH1).toContain('2026-07-11');
  });

  it('truncates an overlong crawled event title (word-aware) so <title> stays within the 60-char event cap, keeping the comune suffix', () => {
    const longTitle =
      'Concerto sinfonico straordinario di beneficenza con orchestra e coro per la giornata mondiale della musica al LAC';
    const longEvent = { ...EVENT, id: 'tio-agenda:99', title: longTitle };
    const longPage = renderEventDetailPage({
      locale: 'it',
      event: longEvent as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(longEvent),
      sameComuneEvents: [longEvent] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    const titleTag = /<title>([^<]*)<\/title>/.exec(longPage.html)?.[1] ?? '';
    expect(titleTag.length).toBeLessThanOrEqual(60);
    expect(titleTag).toContain('…');
    expect(titleTag).toContain('Lugano (Ticino) | Eventi');
    // Never a naive hard cut mid-word or a dangling separator before the ellipsis.
    expect(titleTag).not.toMatch(/[\s—–\-·|,;:&(]…/);
  });

  it('budgets/truncates the crawled title on the ESCAPED length so an `&`/`<`/`>`/`"` cannot push it past the 60-char event cap', () => {
    // The raw title plus its place/date suffix exceeds the event cap; the `&`
    // expands to `&amp;` on escape, which is what both `htmlTemplate.ts`
    // (`<title>${esc(title)}</title>`) and `audit-title-length.mjs` (raw
    // HTML source) actually measure. The emitted title must stay in budget
    // after that expansion.
    const ampTitle = 'Rock & Blues Night Festival Estivo 2026';
    expect(ampTitle.length).toBe(39);
    const ampEvent = { ...EVENT, id: 'tio-agenda:100', title: ampTitle };
    const ampPage = renderEventDetailPage({
      locale: 'it',
      event: ampEvent as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(ampEvent),
      sameComuneEvents: [ampEvent] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    const titleTag = /<title>([^<]*)<\/title>/.exec(ampPage.html)?.[1] ?? '';
    expect(titleTag.length).toBeLessThanOrEqual(60);
    expect(titleTag).toContain('Lugano (Ticino) | Eventi');
    expect(titleTag).not.toMatch(/[\s—–\-·|,;:&(]…/);
  });

  it('clamps the truncation budget to a positive floor so a comune suffix long enough to overflow the cap alone cannot make the headline collapse to an empty/blank <title> (#3589 item 2, contract updated by #3799)', () => {
    // Synthetic long comune name pushes the FULL suffix well past
    // TITLE_MAX_CHARS on its own. Pre-#3799 the oversized suffix was kept
    // verbatim (title clamped to a bounded "…" but the total silently blew
    // the cap); now the suffix cascade drops the region/brand boilerplate,
    // keeps the comune (the never-dropped local-SEO token) and the cap
    // ALWAYS holds.
    const longComune = 'Castel San Pietro Sopra La Montagna Bellissima Ticinese';
    const longComunePage = renderEventDetailPage({
      locale: 'it',
      event: EVENT as never,
      comune: longComune,
      eventSlug: slugifyEvent(EVENT),
      sameComuneEvents: [EVENT] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    const titleTag = /<title>([^<]*)<\/title>/.exec(longComunePage.html)?.[1] ?? '';
    expect(titleTag.length).toBeGreaterThan(0);
    expect(titleTag.length).toBeLessThanOrEqual(60);
    expect(titleTag).toContain('…');
    expect(titleTag).not.toContain(EVENT.title);
    // Comune preserved; region/brand boilerplate sacrificed under pressure.
    expect(titleTag).toContain(`— ${longComune}`);
    expect(titleTag).not.toContain('(Ticino)');
  });

  it('keeps <title> within the 60-char event cap on the degenerate comune-less "other events" bucket', () => {
    // `renderEventDetailPage` maps `comune === OTHER_EVENTS_COMUNE_KEY` to
    // `displayComune = cantonDisplayLabel(canton, locale)`, so the suffix
    // doubles the canton name: ` — Appenzell Rhodes-Extérieures (Appenzell
    // Rhodes-Extérieures) | Événements`. Pre-#3799 the budget clamped to 1
    // and the emitted <title> was `'…' + suffix` — up to 76 chars. The
    // suffix cascade must degrade (drop the region parenthetical) instead.
    for (const [locale, canton] of [['fr', 'AI'], ['fr', 'AR'], ['de', 'AR'], ['de', 'AI']] as const) {
      const bucketEvent = { ...EVENT, id: `guidle:${canton}-${locale}`, canton, comune: undefined };
      const page = renderEventDetailPage({
        locale,
        event: bucketEvent as never,
        comune: OTHER_EVENTS_COMUNE_KEY,
        eventSlug: slugifyEvent(bucketEvent),
        sameComuneEvents: [bucketEvent] as never,
        dateStamp: '2026-06-30',
        distDir,
        detailHref: (() => null) as never,
      });
      const titleTag = /<title>([^<]*)<\/title>/.exec(page.html)?.[1] ?? '';
      expect(titleTag.length).toBeGreaterThan(0);
      expect(titleTag.length).toBeLessThanOrEqual(60);
      // The place label (canton display name) is the local-SEO token and
      // must survive the degradation.
      expect(titleTag).toContain('Appenzell');
    }
  });

  it('degrades the suffix instead of the event title when the full suffix leaves a near-zero budget, so the title never collapses to a bare "…" stub (#3799 minimum-budget guard)', () => {
    // fr/AI + "Schlatt-Haslen" leaves only 5 chars for the event title under
    // the full suffix (worst real-gazetteer case) — pre-#3799 the <title>
    // opened with a meaningless 5-char stub. With the min-budget guard the
    // region parenthetical is dropped and a meaningful fragment (≥ 12 chars)
    // of the event title survives.
    const aiEvent = { ...EVENT, id: 'guidle:ai-schlatt', canton: 'AI', comune: 'Schlatt-Haslen' };
    const page = renderEventDetailPage({
      locale: 'fr',
      event: aiEvent as never,
      comune: 'Schlatt-Haslen',
      eventSlug: slugifyEvent(aiEvent),
      sameComuneEvents: [aiEvent] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    const titleTag = /<title>([^<]*)<\/title>/.exec(page.html)?.[1] ?? '';
    expect(titleTag.length).toBeLessThanOrEqual(60);
    expect(titleTag).toContain(EVENT.title); // 25 chars — fits once the region is dropped
    expect(titleTag).toContain('— Schlatt-Haslen');
  });

  it('keeps <title> within the 60-char event cap for a non-TI canton with a long display name', () => {
    // The old `detailCopyFor.metaTitle` substituted the real canton name
    // into the string `eventDetailMetaTitle` had ALREADY budgeted/truncated
    // assuming the short "Ticino"/"Tessin" placeholder — with no re-check.
    // fr/AR ("Appenzell Rhodes-Extérieures", 28 chars vs "Tessin"'s 6) is
    // the worst observed case, pushing the pre-fix <title> ~20 chars over
    // budget for every event in that canton, nationwide.
    const arEvent = { ...EVENT, id: 'guidle:ar1', canton: 'AR', comune: 'Herisau' };
    const page = renderEventDetailPage({
      locale: 'fr',
      event: arEvent as never,
      comune: 'Herisau',
      eventSlug: slugifyEvent(arEvent),
      sameComuneEvents: [arEvent] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    const titleTag = /<title>([^<]*)<\/title>/.exec(page.html)?.[1] ?? '';
    expect(titleTag.length).toBeGreaterThan(0);
    expect(titleTag.length).toBeLessThanOrEqual(60);
    expect(titleTag).toContain('Appenzell Rhodes-Extérieures');
  });
});

describe('buildSitemap locale coverage', () => {
  it('lists a detail in all four locales, each with the reciprocal group', () => {
    const xml = buildSitemap([], [{ canton: 'TI', comune: 'Lugano', slug: 'evento-futuro' }]);
    const group = [
      'https://frontaliereticino.ch/eventi/ticino/lugano/evento-futuro/',
      'https://frontaliereticino.ch/en/events/ticino/lugano/evento-futuro/',
      'https://frontaliereticino.ch/de/veranstaltungen/tessin/lugano/evento-futuro/',
      'https://frontaliereticino.ch/fr/evenements/tessin/lugano/evento-futuro/',
    ];

    for (const url of group) expect(xml).toContain(`<loc>${url}</loc>`);
    expect(xml).not.toContain('/archivio/');
    // Without a <loc> per alternate the reciprocity sanitizer strips the group.
    const sanitized = sanitizeSitemapHreflangReciprocity([{ file: 'sitemap-eventi.xml', xml }]);
    expect(sanitized.has('sitemap-eventi.xml')).toBe(false);
  });

  // P1 noindex plan (paginationIndexPolicy, 2026-10-24): only page 1 of the
  // archive is advertised; page 2+ stays reachable through its pager.
  it('includes page 1 of the historical archive with localized alternates, never page 2+', () => {
    const xml = buildHistoricalSitemap([], 2);

    expect(xml).toContain('<loc>https://frontaliereticino.ch/eventi/ticino/archivio/</loc>');
    expect(xml).toContain('<loc>https://frontaliereticino.ch/en/events/ticino/archive/</loc>');
    expect(xml).toContain('hreflang="en" href="https://frontaliereticino.ch/en/events/ticino/archive/"');
    expect(xml).toContain('hreflang="de" href="https://frontaliereticino.ch/de/veranstaltungen/tessin/archiv/"');
    expect(xml).toContain('hreflang="fr" href="https://frontaliereticino.ch/fr/evenements/tessin/archives/"');
    expect(xml).not.toContain('/archivio/page-2/');
    expect(xml).not.toContain('/archive/page-2/');
  });

  it('keeps archived details in the historical sitemap with all four locale locs', () => {
    const xml = buildHistoricalSitemap([{ canton: 'TI', comune: 'Lugano', slug: 'evento-passato' }], 1);
    for (const url of [
      'https://frontaliereticino.ch/eventi/ticino/lugano/evento-passato/',
      'https://frontaliereticino.ch/en/events/ticino/lugano/evento-passato/',
      'https://frontaliereticino.ch/de/veranstaltungen/tessin/lugano/evento-passato/',
      'https://frontaliereticino.ch/fr/evenements/tessin/lugano/evento-passato/',
    ]) expect(xml).toContain(`<loc>${url}</loc>`);
  });
});

describe('historical event archive reachability', () => {
  it('lists each historical detail from an indexable, paginated archive page', () => {
    const entries = Array.from({ length: 101 }, (_, index) => ({
      event: { ...EVENT, id: `historical:${index}`, title: `Evento passato ${index}` } as never,
      canton: 'TI',
      comune: 'Lugano',
      slug: `evento-passato-${index}`,
    }));
    const first = renderHistoricalEventsArchivePage({
      locale: 'it',
      entries,
      page: 1,
      pageCount: 2,
      distDir: '/tmp/frontaliere-historical-events-archive-test',
    });
    const second = renderHistoricalEventsArchivePage({
      locale: 'it',
      entries,
      page: 2,
      pageCount: 2,
      distDir: '/tmp/frontaliere-historical-events-archive-test',
    });

    expect(first.urlPath).toBe('/eventi/ticino/archivio/');
    expect(first.wordCount).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
    expect(first.html).toContain('"@type":"BreadcrumbList"');
    expect(first.html).toContain('href="/eventi/ticino/lugano/evento-passato-0/"');
    expect(first.html).not.toContain('href="/eventi/ticino/lugano/evento-passato-100/"');
    expect(first.html).toContain(`href="${historicalEventsArchivePath('it', 2)}"`);
    expect(second.urlPath).toBe(historicalEventsArchivePath('it', 2));
    expect(second.wordCount).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
    expect(second.html).toContain('"@type":"BreadcrumbList"');
    expect(second.html).toContain('href="/eventi/ticino/lugano/evento-passato-100/"');
    expect(second.html).not.toContain('href="/eventi/ticino/lugano/evento-passato-0/"');
  });

  it('emits an ItemList whose event URL matches the rendered archive detail link', () => {
    const page = renderHistoricalEventsArchivePage({
      locale: 'it',
      entries: [{
        event: { ...EVENT, id: 'historical:item-list', title: 'Evento passato' } as never,
        canton: 'TI',
        comune: 'Lugano',
        slug: 'evento-passato',
      }],
      page: 1,
      pageCount: 1,
      distDir: path.join(os.tmpdir(), 'frontaliere-historical-events-archive-item-list-test'),
    });

    const itemList = [...page.html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((match) => JSON.parse(match[1]) as { '@type'?: string; itemListElement?: Array<{ item?: string }> })
      .find((script) => script['@type'] === 'ItemList');

    expect(itemList?.itemListElement).toEqual([{
      '@type': 'ListItem',
      position: 1,
      name: 'Evento passato',
      item: 'https://frontaliereticino.ch/eventi/ticino/lugano/evento-passato/',
    }]);
    expect(page.html).toContain('href="/eventi/ticino/lugano/evento-passato/"');
  });

  it('keeps every localized archive page indexable and self-canonical', () => {
    const entries = [{
      event: { ...EVENT, id: 'historical:localized', title: 'Evento passato' } as never,
      canton: 'TI',
      comune: 'Lugano',
      slug: 'evento-passato',
    }];

    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const page = renderHistoricalEventsArchivePage({
        locale,
        entries,
        page: 1,
        pageCount: 1,
        distDir: path.join(os.tmpdir(), 'frontaliere-historical-events-archive-test'),
      });
      expect(page.wordCount, locale).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
      const canonicalTag = page.html.match(/<link\b[^>]*\brel=(?:"canonical"|canonical)[^>]*>/)?.[0];
      const canonicalUrlMatch = canonicalTag?.match(/\bhref=(?:"([^"]+)"|'([^']+)'|([^\s>]+))/);
      const canonicalUrl = canonicalUrlMatch?.[1] ?? canonicalUrlMatch?.[2] ?? canonicalUrlMatch?.[3];
      expect(canonicalUrl, locale).toBe(`https://frontaliereticino.ch${historicalEventsArchivePath(locale)}`);
    }
  });

  it('declares the municipal archive noindex with the shared marker, and only there', () => {
    const entries = [{
      event: { ...EVENT, id: 'historical:municipal', title: 'Evento passato' } as never,
      canton: 'TI',
      comune: 'Lugano',
      slug: 'evento-passato',
    }];
    const distDir = path.join(os.tmpdir(), 'frontaliere-historical-events-archive-test');
    const municipal = renderHistoricalEventsArchivePage({ locale: 'de', entries, page: 1, pageCount: 1, distDir, municipality: { canton: 'TI', comune: 'Lugano' } });
    expect(municipal.html).toMatch(/noindex,follow/);
    expect(municipal.html).toContain(EVENT_ARCHIVE_NOINDEX_TARGET_MARKER);
    const national = renderHistoricalEventsArchivePage({ locale: 'de', entries, page: 1, pageCount: 1, distDir });
    expect(national.html).not.toContain(EVENT_ARCHIVE_NOINDEX_TARGET_MARKER);
  });

  it('patches an inbound archive link idempotently and removes it when no archive remains', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'events-history-archive-link-'));
    try {
      const hubPath = path.join(root, 'vivere-in-ticino', 'index.html');
      mkdirSync(path.dirname(hubPath), { recursive: true });
      writeFileSync(hubPath, '<html><body><main><p>Hub</p></main></body></html>');

      expect(patchHistoricalEventsArchiveLink(root, 'vivere-in-ticino/index.html', 'it', '/eventi/ticino/archivio/')).toBe(true);
      expect(patchHistoricalEventsArchiveLink(root, 'vivere-in-ticino/index.html', 'it', '/eventi/ticino/archivio/')).toBe(true);
      const withArchive = readFileSync(hubPath, 'utf8');
      expect(withArchive.match(/data-events-history-archive-link="1"/g)).toHaveLength(1);
      expect(withArchive).toContain('href="/eventi/ticino/archivio/"');

      expect(patchHistoricalEventsArchiveLink(root, 'vivere-in-ticino/index.html', 'it', null)).toBe(true);
      expect(readFileSync(hubPath, 'utf8')).not.toContain('data-events-history-archive-link="1"');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('router recognises per-event detail URLs (staticOverlay)', () => {
  for (const url of [
    '/eventi/ticino/lugano/concerto-sinfonico-al-lac-2026-07-04/',
    '/en/events/ticino/lugano/concerto-sinfonico-al-lac-2026-07-04/',
    '/de/veranstaltungen/tessin/lugano/x-2026-07-04/',
    '/fr/evenements/tessin/lugano/x-2026-07-04/',
    '/eventi/ticino/archivio/',
    '/en/events/ticino/archive/page-2/',
    '/de/veranstaltungen/tessin/archiv/page-2/',
    '/fr/evenements/tessin/archives/page-2/',
  ]) {
    it(`maps ${url} to the vita/places static overlay`, () => {
      const parsed = parsePath(url);
      expect(parsed?.route?.staticOverlay).toBe(true);
      expect(parsed?.route?.activeTab).toBe('vita');
    });
  }
  it('still maps the 1-segment comune page', () => {
    const parsed = parsePath('/eventi/ticino/lugano/');
    expect(parsed?.route?.staticOverlay).toBe(true);
  });

  // Canton rollout (#3125): the matcher must recognise ANY canton's URL
  // slug from data/canton-url-slugs.json, not just the legacy hardcoded
  // ticino/tessin literal — proves the generalization is real, not a
  // same-behavior refactor.
  for (const url of [
    '/eventi/zurigo/',
    '/eventi/zurigo/zurigo/',
    '/en/events/zurich/zurich/',
    '/de/veranstaltungen/zurich/zurich/',
    '/fr/evenements/zurich/zurich/',
  ]) {
    it(`recognises a non-Ticino canton hub/comune page: ${url}`, () => {
      const parsed = parsePath(url);
      expect(parsed?.route?.staticOverlay).toBe(true);
      expect(parsed?.route?.activeTab).toBe('vita');
    });
  }

  it('rejects a first segment that is not a known canton slug (falls through, no false match)', () => {
    const parsed = parsePath('/eventi/not-a-real-canton/');
    expect(parsed?.route?.staticOverlay).not.toBe(true);
  });
});

// #3125 Task C: price / address / map / recurring / rewritten description rendered
// VISIBLY in the detail page body, not only inside the Event JSON-LD.
describe('renderEventDetailPage nationwide fields (#3125 Task C)', () => {
  const distDir = mkdtempSync(path.join(os.tmpdir(), 'events-detail-fields-'));
  const richEvent = {
    ...EVENT,
    id: 'guidle:rich',
    sourceDescriptionHash: 'b'.repeat(64),
    descriptionRewriteValidated: true,
    description: 'L’evento propone un programma musicale. La serata si svolge al LAC.',
    descriptionByLocale: {
      it: 'L’evento propone un programma musicale. La serata si svolge al LAC.',
    },
    price: { amount: 25, currency: 'CHF', isFree: false, priceSource: 'guidle', priceField: 'offers.price' },
    address: { street: 'Piazza Bernardino Luini 6', postalCode: '6900' },
    geo: { lat: 46.005, lng: 8.951 },
    recurring: true,
  };
  const page = renderEventDetailPage({
    locale: 'it',
    event: richEvent as never,
    comune: 'Lugano',
    eventSlug: slugifyEvent(richEvent),
    sameComuneEvents: [richEvent] as never,
    dateStamp: '2026-06-30',
    distDir,
    detailHref: (() => null) as never,
  });

  it('renders a price line (paid event)', () => {
    expect(page.html).toContain('Prezzo');
    expect(page.html).toContain('CHF 25');
  });

  it('renders the address (street + postal code)', () => {
    expect(page.html).toContain('Indirizzo');
    expect(page.html).toContain('Piazza Bernardino Luini 6');
    expect(page.html).toContain('6900');
  });

  it('renders a plain OpenStreetMap link (no Google Maps, no tracker script), accessible', () => {
    // esc() HTML-escapes the "&" in the href attribute (&amp;).
    expect(page.html).toContain('openstreetmap.org/?mlat=46.005&amp;mlon=8.951');
    expect(page.html).toMatch(/rel=(?:"noopener"|noopener)/);
    expect(page.html).not.toMatch(/google\.com\/maps/i);
    // Accessible name on the map link (not just an icon).
    expect(page.html).toMatch(/aria-label="Apri [^"]+ su OpenStreetMap"/);
  });

  it('embeds a plain OpenStreetMap iframe when the event has coordinates (no API key, no Google Maps)', () => {
    expect(page.html).toMatch(/<iframe[^>]+src="[^"]*openstreetmap\.org\/export\/embed\.html[^"]*"/);
    expect(page.html).not.toMatch(/google\.com\/maps/i);
  });

  it('renders the recurring badge when event.recurring is true', () => {
    expect(page.html).toContain('Evento ricorrente');
  });

  it('renders the validated rewrite once in the hero, alongside the factual paragraph', () => {
    expect(page.html).toContain('L’evento propone un programma musicale. La serata si svolge al LAC.');
    expect(page.html.match(/L’evento propone un programma musicale\. La serata si svolge al LAC\./gu)).toHaveLength(1);
    // The factual dc.about(...) paragraph is still present (never removed).
    expect(page.html).toContain('è un evento di tipo');
  });

  it('renders "Gratis" for a free event', () => {
    const freeEvent = { ...EVENT, id: 'guidle:free', price: { amount: null, currency: 'CHF', isFree: true, priceSource: 'guidle', priceField: 'isAccessibleForFree' } };
    const freePage = renderEventDetailPage({
      locale: 'it',
      event: freeEvent as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(freeEvent),
      sameComuneEvents: [freeEvent] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    expect(freePage.html).toContain('Gratis');
  });

  it('omits price/address/recurring markup entirely when the fields are unknown (TI regression guard)', () => {
    expect(page.wordCount).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
    const baselinePage = renderEventDetailPage({
      locale: 'it',
      event: EVENT as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(EVENT),
      sameComuneEvents: [EVENT] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    expect(baselinePage.html).not.toContain('Evento ricorrente');
    expect(baselinePage.html).not.toContain('Indirizzo');
    // No coordinates on the baseline event → no fabricated map embed.
    expect(baselinePage.html).not.toMatch(/<iframe/i);
  });
});

// #3125 Task B: multi-source attribution — the footer must list every DISTINCT
// source actually present among the events shown on that page, not a single
// hardcoded SOURCE.
describe('multi-source attribution (#3125 Task B)', () => {
  const distDir = mkdtempSync(path.join(os.tmpdir(), 'events-sources-'));
  const tioEvent = { ...EVENT, id: 'tio-agenda:1', sourceKey: 'tio-agenda' };
  const guidleEvent = { ...EVENT, id: 'guidle:1', comune: 'Lugano', sourceKey: 'guidle', sourceName: 'Guidle' };
  const myswEvent = { ...EVENT, id: 'myswitzerland:1', comune: 'Lugano', sourceKey: 'myswitzerland', sourceName: 'MySwitzerland' };
  const mixed = [tioEvent, guidleEvent, myswEvent];
  const byComune = new Map([['Lugano', mixed]]);

  it('hub page lists every distinct source among the shown events, each linking to its own homepage', () => {
    const page = renderHubPage({
      locale: 'it',
      canton: 'TI',
      events: mixed as never,
      byComune: byComune as never,
      dateStamp: '2026-06-30',
      weekendDays: new Set(),
      distDir,
    });
    expect(page.html).toContain('https://www.tio.ch/agenda');
    expect(page.html).toContain('https://www.guidle.com');
    expect(page.html).toContain('https://www.myswitzerland.com');
    expect(page.html).toMatch(/rel=(?:"noopener"|noopener)/);
  });

  it('comune page lists every distinct source among the shown events', () => {
    const page = renderComunePage({
      locale: 'it',
      canton: 'TI',
      comune: 'Lugano',
      events: mixed as never,
      dateStamp: '2026-06-30',
      weekendDays: new Set(),
      distDir,
    });
    expect(page.html).toContain('https://www.tio.ch/agenda');
    expect(page.html).toContain('https://www.guidle.com');
    expect(page.html).toContain('https://www.myswitzerland.com');
  });

  it('digest page lists every distinct source among the shown events', () => {
    const def = DIGESTS.find((d) => d.key === 'weekend')!;
    const page = renderDigestPage({
      def,
      locale: 'it',
      canton: 'TI',
      events: mixed as never,
      dateStamp: '2026-06-30',
      distDir,
    });
    expect(page.html).toContain('https://www.tio.ch/agenda');
    expect(page.html).toContain('https://www.guidle.com');
    expect(page.html).toContain('https://www.myswitzerland.com');
  });

  it('a single-source (TI-only) page still links only that one source, unchanged from before', () => {
    const page = renderComunePage({
      locale: 'it',
      canton: 'TI',
      comune: 'Lugano',
      events: [tioEvent] as never,
      dateStamp: '2026-06-30',
      weekendDays: new Set(),
      distDir,
    });
    expect(page.html).toContain('https://www.tio.ch/agenda');
    expect(page.html).not.toContain('guidle.com');
    expect(page.html).not.toContain('myswitzerland.com');
  });
});

// #3125 Task A: hub/comune pages generalize to any canton, matching TI richness
// (breadcrumbs, JSON-LD ItemList, stats) with the correct per-canton base path.
describe('renderHubPage / renderComunePage generalize to a non-TI canton (#3125 Task A)', () => {
  const distDir = mkdtempSync(path.join(os.tmpdir(), 'events-canton-'));
  const zhEvent = { ...EVENT, id: 'guidle:zh1', canton: 'ZH', comune: 'Zürich', sourceKey: 'guidle', sourceName: 'Guidle' };
  const byComune = new Map([['Zürich', [zhEvent]]]);

  it('hub page uses the per-canton base path and canton-agnostic copy (no literal "Ticino")', () => {
    const page = renderHubPage({
      locale: 'it',
      canton: 'ZH',
      events: [zhEvent] as never,
      byComune: byComune as never,
      dateStamp: '2026-06-30',
      weekendDays: new Set(),
      distDir,
    });
    expect(page.urlPath).toBe('/eventi/zurigo/');
    expect(page.html).toContain('"@type":"ItemList"');
    expect(page.html).toContain('"@type":"BreadcrumbList"');
    expect(page.html).toContain('Zurigo');
    // The COPY-owned strings (lede/header/methodology) must be substituted to
    // the canton, not the literal TI phrase. (The sitewide "Esplora anche"
    // crosslinks block still legitimately points at Ticino-specific site
    // sections like job search — that's a separate, out-of-scope feature, so
    // we don't assert "Ticino" is absent from the WHOLE page, only from the
    // hub's own lede/header text.)
    expect(page.html).toContain('Eventi nel Canton Zurigo, comune per comune');
    expect(page.html).not.toMatch(/agenda di Ticino|in tutto il Ticino/);
  });

  it('comune page under the ZH hub uses the canton-scoped path', () => {
    const page = renderComunePage({
      locale: 'it',
      canton: 'ZH',
      comune: 'Zürich',
      events: [zhEvent] as never,
      dateStamp: '2026-06-30',
      weekendDays: new Set(),
      distDir,
    });
    expect(page.urlPath).toBe('/eventi/zurigo/zurich/');
    expect(page.html).toContain('Zürich e nella sua regione');
    expect(page.html).not.toMatch(/del Ticino\b/);
  });

  it('detail page under a ZH comune resolves to the ZH-scoped canonical path', () => {
    const page = renderEventDetailPage({
      locale: 'it',
      event: zhEvent as never,
      comune: 'Zürich',
      eventSlug: slugifyEvent(zhEvent),
      sameComuneEvents: [zhEvent] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    expect(page.urlPath).toBe(`/eventi/zurigo/zurich/${slugifyEvent(zhEvent)}/`);
    expect(page.html).toContain('a Zürich.');
    expect(page.html).not.toContain('a Zürich, a Zurigo');
    expect(page.html).not.toMatch(/, in Ticino\./);
  });

  it('TI hub/comune pages stay byte-identical to the literal COPY (regression guard)', () => {
    const tiPage = renderComunePage({
      locale: 'it',
      canton: 'TI',
      comune: 'Lugano',
      events: [EVENT] as never,
      dateStamp: '2026-06-30',
      weekendDays: new Set(),
      distDir,
    });
    expect(tiPage.urlPath).toBe('/eventi/ticino/lugano/');
    expect(tiPage.html).toContain('in Ticino');
  });

  it('hub-page <title> stays within the 66-char cap for a long-name canton in every locale (regression: issue #3772 recurrence — validate-dist still failing on `eventi` after PR #3786)', () => {
    // AR ("Appenzell Rhodes-Extérieures" in fr, 28 chars) is the worst case
    // vs. the short "Ticino"/"Tessin" (6 chars) the old code budgeted for.
    const arEvent = { ...EVENT, id: 'guidle:ar-hub', canton: 'AR', comune: 'Herisau' };
    const arByComune = new Map([['Herisau', [arEvent]]]);
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const page = renderHubPage({
        locale,
        canton: 'AR',
        events: [arEvent] as never,
        byComune: arByComune as never,
        dateStamp: '2026-06-30',
        weekendDays: new Set(),
        distDir,
      });
      const titleTag = /<title>([^<]*)<\/title>/.exec(page.html)?.[1] ?? '';
      expect(titleTag.length).toBeGreaterThan(0);
      expect(titleTag.length).toBeLessThanOrEqual(66);
    }
  });
});

describe('digest-page <title> budget for a long-name canton (regression: issue #3772 recurrence)', () => {
  const distDir = mkdtempSync(path.join(os.tmpdir(), 'events-digest-title-'));
  // Saturday 2026-07-04 falls inside both the weekend window and the
  // this-week window when todayIso is 2026-07-01 (Wednesday).
  const arEvent = { ...EVENT, id: 'guidle:ar-digest', canton: 'AR', comune: 'Herisau', startDate: '2026-07-04' };
  const weekendDef = DIGESTS.find((d) => d.key === 'weekend')!;
  const weekDef = DIGESTS.find((d) => d.key === 'week')!;

  it('keeps both the weekend and this-week digest <title> within the 66-char cap, distinct from each other, for every locale', () => {
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const weekendPage = renderDigestPage({
        def: weekendDef,
        locale,
        canton: 'AR',
        events: [arEvent] as never,
        dateStamp: '2026-07-01',
        distDir,
      });
      const weekPage = renderDigestPage({
        def: weekDef,
        locale,
        canton: 'AR',
        events: [arEvent] as never,
        dateStamp: '2026-07-01',
        distDir,
      });
      const weekendTitle = /<title>([^<]*)<\/title>/.exec(weekendPage.html)?.[1] ?? '';
      const weekTitle = /<title>([^<]*)<\/title>/.exec(weekPage.html)?.[1] ?? '';
      expect(weekendTitle.length).toBeGreaterThan(0);
      expect(weekendTitle.length).toBeLessThanOrEqual(66);
      expect(weekTitle.length).toBeGreaterThan(0);
      expect(weekTitle.length).toBeLessThanOrEqual(66);
      expect(weekendTitle).not.toBe(weekTitle);
    }
  });
});

// #3141 item 2: the tio-agenda MVP source never crawls a real per-event
// description, so the "about" paragraph is templated boilerplate shared by
// every event in the same comune+category — a near-duplicate/thin-content
// risk that grows with event volume per comune. `venue` is present on ~98%
// of live events and highly distinct even within one comune, so folding it
// into the sentence gives each page a real, data-backed differentiator.
describe('renderEventDetailPage about-paragraph venue differentiation (#3141 item 2)', () => {
  const distDir = mkdtempSync(path.join(os.tmpdir(), 'events-detail-venue-'));

  it('includes the venue in the about paragraph when present', () => {
    const page = renderEventDetailPage({
      locale: 'it',
      event: EVENT as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(EVENT),
      sameComuneEvents: [EVENT] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    expect(page.html).toContain('è un evento di tipo');
    expect(page.html).toContain('LAC Lugano Arte e Cultura');
  });

  it('produces a different about paragraph for two otherwise-identical events at different venues (collision case)', () => {
    const eventA = { ...EVENT, id: 'tio-agenda:100', venue: 'Teatro Cittadella' };
    const eventB = { ...EVENT, id: 'tio-agenda:200', venue: 'Piazza Riforma' };
    const pageA = renderEventDetailPage({
      locale: 'it',
      event: eventA as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(eventA),
      sameComuneEvents: [eventA] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    const pageB = renderEventDetailPage({
      locale: 'it',
      event: eventB as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(eventB),
      sameComuneEvents: [eventB] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    expect(pageA.html).toContain('Teatro Cittadella');
    expect(pageB.html).toContain('Piazza Riforma');
    expect(pageA.html).not.toContain('Piazza Riforma');
    expect(pageB.html).not.toContain('Teatro Cittadella');
  });

  it('falls back gracefully (no dangling separator) when venue is missing', () => {
    const noVenueEvent = { ...EVENT, venue: undefined };
    const page = renderEventDetailPage({
      locale: 'it',
      event: noVenueEvent as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(noVenueEvent),
      sameComuneEvents: [noVenueEvent] as never,
      dateStamp: '2026-06-30',
      distDir,
      detailHref: (() => null) as never,
    });
    expect(page.html).toContain('a Lugano, in Ticino');
    expect(page.html).not.toContain('a Lugano – ');
    expect(page.wordCount).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
  });
});

// #3508: aggregate ItemList markup quality — no expired events marked
// EventScheduled, no fabricated Ticino address on canton-less nationwide
// events. All dates are anchored to the injected dateStamp (deterministic,
// no wall-clock dependency).
describe('events schema data quality (#3508)', () => {
  const distDir = mkdtempSync(path.join(os.tmpdir(), 'events-3508-'));

  it('omits Event markup when a crawled venue has no locality or address details', () => {
    const glarus = {
      ...EVENT,
      id: 'myswitzerland:9',
      canton: '',
      comune: null,
      region: null,
      venue: 'Niederurnen',
      sourceKey: 'myswitzerland',
      sourceName: 'MySwitzerland',
      geo: { lat: 47.125875, lng: 9.058327 },
    };
    expect(eventLd(glarus as never, 'it')).toBeNull();
  });

  it('eventLd keeps comune + canton for canton-resolved events', () => {
    const ld = eventLd(EVENT as never, 'it') as { location: { address: Record<string, unknown> } };
    expect(ld.location.address.addressLocality).toBe('Lugano');
    expect(ld.location.address.addressRegion).toBe('TI');
  });

  it('hub ItemList markup excludes events whose startDate is already past, page HTML keeps them', () => {
    const dateStamp = '2026-06-30';
    const stale = { ...EVENT, id: 'myswitzerland:10', title: 'Chilbi Vecchia', startDate: '2025-09-06', endDate: '2026-09-06' };
    const fresh = { ...EVENT, id: 'tio-agenda:11', title: 'Concerto Futuro', startDate: '2026-07-02', endDate: '2026-07-02' };
    const events = [stale, fresh];
    const page = renderHubPage({
      locale: 'it',
      canton: 'TI',
      events: events as never,
      byComune: new Map([['Lugano', events]]) as never,
      dateStamp,
      weekendDays: new Set<string>(),
      distDir,
    });
    const itemLists = [...page.html.matchAll(/<script type="application\/ld\+json">(\{"@context":"https:\/\/schema\.org","@type":"ItemList".*?\})<\/script>/g)];
    expect(itemLists.length).toBeGreaterThan(0);
    const parsed = JSON.parse(itemLists[0][1]) as { itemListElement: Array<{ item: string; name: string }> };
    const names = parsed.itemListElement.map((li) => li.name);
    expect(names).toContain('Concerto Futuro');
    expect(names).not.toContain('Chilbi Vecchia');
    expect(parsed.itemListElement.every((li) => typeof li.item === 'string')).toBe(true);
    expect(page.html).not.toContain('"@type":"Event"');
    // Markup-only filter: the stale event must still be visible in the HTML list.
    expect(page.html).toContain('Chilbi Vecchia');
  });

  it('prioritizes eligible events into the visible slice when stale rows lead the source list', () => {
    const dateStamp = '2026-06-30';
    const stale = Array.from({ length: 100 }, (_, index) => ({
      ...EVENT,
      id: `myswitzerland:stale-${index}`,
      title: `Serie già iniziata ${index}`,
      startDate: '2025-01-01',
      endDate: '2026-12-31',
    }));
    const fresh = { ...EVENT, id: 'tio-agenda:fresh-tail', title: 'Evento futuro in coda', startDate: '2026-07-02', endDate: '2026-07-02' };
    const events = [...stale, fresh];
    const page = renderHubPage({
      locale: 'it',
      canton: 'TI',
      events: events as never,
      byComune: new Map([['Lugano', events]]) as never,
      dateStamp,
      weekendDays: new Set<string>(),
      distDir,
    });
    const itemLists = [...page.html.matchAll(/<script type="application\/ld\+json">(\{"@context":"https:\/\/schema\.org","@type":"ItemList".*?\})<\/script>/g)];
    const parsed = JSON.parse(itemLists[0][1]) as { numberOfItems: number; itemListElement: Array<{ item: string; name: string }> };
    expect(parsed.numberOfItems).toBe(events.length);
    expect(parsed.itemListElement.map((li) => li.name)).toContain('Evento futuro in coda');
    expect(parsed.itemListElement.every((li) => typeof li.item === 'string')).toBe(true);
    expect(page.html).toContain('Evento futuro in coda');
  });

  // Regression guard: the Bern canton hub's ItemList JSON-LD mirrored all 100
  // visible cards' worth of nested Event entries. The fix caps
  // JSON-LD entries independently of the visible card list (EVENT_JSONLD_ITEM_CAP
  // in eventsSeoPagesPlugin.ts), so every event still gets a real crawlable
  // <a href> card (audit:max-bfs-depth reachability untouched) while the
  // invisible structured-data tail shrinks.
  it('caps ItemList JSON-LD entries well below the visible card count on a large hub', () => {
    const dateStamp = '2026-06-30';
    const events = Array.from({ length: 120 }, (_, i) => ({
      ...EVENT,
      id: `myswitzerland:${i}`,
      title: `Evento Berna ${i}`,
      startDate: `2026-07-${String((i % 27) + 1).padStart(2, '0')}`,
      endDate: `2026-07-${String((i % 27) + 1).padStart(2, '0')}`,
    })).sort((a, b) => a.startDate.localeCompare(b.startDate));
    const page = renderHubPage({
      locale: 'it',
      canton: 'BE',
      events: events as never,
      byComune: new Map([['Bern', events]]) as never,
      dateStamp,
      weekendDays: new Set<string>(),
      distDir,
    });
    const itemLists = [...page.html.matchAll(/<script type="application\/ld\+json">(\{"@context":"https:\/\/schema\.org","@type":"ItemList".*?\})<\/script>/g)];
    const parsed = JSON.parse(itemLists[0][1]) as { itemListElement: unknown[] };
    expect(parsed.itemListElement.length).toBeLessThanOrEqual(50);
    // Visible cards stay uncapped by this change — every event keeps its own
    // crawlable link (audit:max-bfs-depth reachability, PR #4611 fix #3645).
    expect(page.html).toContain('Evento Berna 99');
  });
});

describe('assignEventSlugs (issue #3700 — past-bridge slug collision)', () => {
  it('registers past canonical paths before emitting live slug bridges', () => {
    const source = readFileSync(path.join(__dirname, '../build-plugins/eventsSeoPagesPlugin.ts'), 'utf8');
    const liveBridgeIndex = source.indexOf('for (const migration of liveSlugMigrations)');
    const pastPassIndex = source.indexOf('for (const [canton, events] of pastEventsByCanton)');
    expect(liveBridgeIndex).toBeGreaterThanOrEqual(0);
    expect(pastPassIndex).toBeGreaterThanOrEqual(0);
    expect(liveBridgeIndex).toBeGreaterThan(pastPassIndex);
  });

  it('deduplicates bridge writes by locale and source path, not redirect target', () => {
    const fromPath = '/eventi/ticino/lugano/old-slug/';
    const keys = ['/eventi/ticino/lugano/live-slug/', '/eventi/ticino/lugano/past-slug/']
      .map(() => eventSlugRedirectKey('it', fromPath));

    expect(new Set(keys)).toHaveLength(1);
    expect(eventSlugRedirectKey('en', fromPath)).not.toBe(keys[0]);
  });

  it('assigns the bare slugifyEvent() base when there is no collision', () => {
    const list = [{ ...EVENT, id: 'a', title: 'Sagra', startDate: '2026-08-01' }];
    const slugs = assignEventSlugs(list as never);
    expect(slugs.get('a')).toBe('sagra-2026-08-01');
  });

  it('same title+date collision within the list gets a stable -2 suffix, id order breaks the tie', () => {
    const evA = { ...EVENT, id: 'tio-agenda:100', title: 'Sagra', startDate: '2026-08-01' };
    const evB = { ...EVENT, id: 'tio-agenda:200', title: 'Sagra', startDate: '2026-08-01' };
    // Feed both orders — callers (upcomingEvents/allEndedEvents) already
    // sort ties on id, so assignEventSlugs itself must not depend on the
    // caller's insertion order beyond what it's given; here we assert the
    // *given* order determines the suffix (matches how the caller's
    // pre-sorted list drives it).
    const forward = assignEventSlugs([evA, evB] as never);
    expect(forward.get('tio-agenda:100')).toBe('sagra-2026-08-01');
    expect(forward.get('tio-agenda:200')).toBe('sagra-2026-08-01-2');
  });

  it('keeps the finished tie-breaker inside the slug budget', () => {
    const longTitle = 'Una manifestazione straordinaria con un programma molto ricco e dettagliato';
    const events = [{ ...EVENT, id: 'tio-agenda:long-a', title: longTitle, startDate: '' }, { ...EVENT, id: 'tio-agenda:long-b', title: longTitle, startDate: '' }];
    const slugs = assignEventSlugs(events as never);
    expect(slugs.get('tio-agenda:long-b')!.length).toBeLessThanOrEqual(EVENT_SLUG_MAX_LENGTH);
    expect(new Set(slugs.values()).size).toBe(2);
  });

  it('keeps a primary slug within the budget after appending its date', () => {
    const event = {
      ...EVENT,
      id: 'tio-agenda:long-primary',
      title: 'Una manifestazione straordinaria con un programma molto ricco e dettagliato',
      startDate: '2026-08-01',
    };
    const slug = assignEventSlugs([event] as never).get(event.id)!;
    expect(slug.length).toBeLessThanOrEqual(EVENT_SLUG_MAX_LENGTH);
  });

  it('keeps the pre-budget slug available so long-title migrations emit a bridge', () => {
    const event = {
      ...EVENT,
      id: 'tio-agenda:long-legacy',
      title: 'Una manifestazione straordinaria con un programma molto ricco e dettagliato',
      startDate: '2026-08-01',
    };
    const current = assignEventSlugs([event] as never).get(event.id)!;
    expect(slugifyLegacyEvent(event).length).toBeGreaterThan(current.length);
    expect(slugifyLegacyEvent(event)).toContain('2026-08-01');
  });

  it('uses the pre-budget slug as the source of a long-title migration', () => {
    const event = {
      ...EVENT,
      id: 'tio-agenda:long-legacy-migration',
      title: 'Una manifestazione straordinaria con un programma molto ricco e dettagliato',
      startDate: '2026-08-01',
    };
    const assigned = assignEventSlugs([event] as never);
    const migrations = changedEventSlugMigrations([event] as never, 'TI', 'Lugano', assigned);
    expect(migrations).toHaveLength(1);
    expect(migrations[0].fromSlug).toBe(slugifyLegacyEvent(event));
    expect(migrations[0].toSlug).toBe(assigned.get(event.id));
  });

  it('bridges a persisted route after an event date changes', () => {
    const event = {
      ...EVENT,
      id: 'ge-agenda:date-shift',
      title: 'Florian Luthi. Fantômes Météores',
      startDate: '2026-09-27',
      canton: 'GE',
      comune: 'Genève',
      previousRoutes: [{ canton: 'GE', comune: 'Genève', slug: 'florian-luthi-fantomes-meteores-2026-09-26' }],
    };
    const assigned = assignEventSlugs([event] as never);
    const migrations = historicalEventSlugMigrations([event] as never, 'GE', 'Genève', assigned);
    expect(migrations).toEqual([
      {
        canton: 'GE',
        comune: 'Genève',
        eventId: event.id,
        fromSlug: 'florian-luthi-fantomes-meteores-2026-09-26',
        toSlug: 'florian-luthi-fantomes-meteores-2026-09-27',
        fromCanton: 'GE',
        fromComune: 'Genève',
      },
    ]);
  });

  it('uses the persisted unresolved/other bucket for a bare historical route', () => {
    const event = {
      ...EVENT,
      id: 'myswitzerland:bucket-shift',
      title: 'Mostra senza bucket',
      startDate: '2026-09-27',
      canton: 'TI',
      comune: 'Lugano',
      previousRoutes: [{ slug: 'mostra-senza-bucket-2026-09-26' }],
    };
    const assigned = assignEventSlugs([event] as never);
    const migrations = historicalEventSlugMigrations([event] as never, 'TI', 'Lugano', assigned);
    expect(migrations[0]).toMatchObject({
      fromCanton: UNRESOLVED_CANTON_KEY,
      fromComune: OTHER_EVENTS_COMUNE_KEY,
      fromSlug: 'mostra-senza-bucket-2026-09-26',
    });
  });

  it('keeps the pre-budget tie-breaker inside the published slug budget', () => {
    const title = 'Una manifestazione straordinaria con un programma molto ricco e dettagliato';
    const events = [
      { ...EVENT, id: 'tio-agenda:long-legacy-a', title, startDate: '2026-08-01' },
      { ...EVENT, id: 'tio-agenda:long-legacy-b', title, startDate: '2026-08-01' },
    ];
    const assigned = assignEventSlugs(events as never);
    const migrations = changedEventSlugMigrations(events as never, 'TI', 'Lugano', assigned);
    const legacyBase = slugifyLegacyEvent(events[0]);
    expect(migrations[1].fromSlug).toBe(disambiguateEventSlug(legacyBase, 2));
    expect(migrations[1].fromSlug.length).toBeLessThanOrEqual(EVENT_SLUG_MAX_LENGTH);
  });

  it('skips a legacy tie bridge whose truncated candidate is another event bare slug', () => {
    const title = 'Una manifestazione straordinaria con un programma molto ricco e dettagliato';
    const first = { ...EVENT, id: 'tio-agenda:legacy-collision-a', title, startDate: '' };
    const duplicate = { ...EVENT, id: 'tio-agenda:legacy-collision-b', title, startDate: '' };
    const legacyBase = slugifyLegacyEvent(first);
    const collidingLegacySlug = disambiguateEventSlug(legacyBase, 2);
    const colliding = {
      ...EVENT,
      id: 'tio-agenda:legacy-collision-c',
      title: collidingLegacySlug.replace(/-/g, ' '),
      startDate: '',
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const events = [first, duplicate, colliding];
      const assigned = assignEventSlugs(events as never);
      const migrations = changedEventSlugMigrations(events as never, 'TI', 'Lugano', assigned);
      expect(migrations.find((migration) => migration.eventId === duplicate.id)).toBeUndefined();
      expect(migrations.find((migration) => migration.fromSlug === collidingLegacySlug)?.eventId).toBe(colliding.id);
      expect(migrations.some((migration) => migration.eventId === duplicate.id && migration.fromSlug === collidingLegacySlug)).toBe(false);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('the -N tie-breaker never lands on the reserved page-N ladder shape (issue #7743)', () => {
    // A dateless event titled `Page` mints base `page`, which is correctly NOT
    // reserved. Without the reservation on the tie-breaker the second sibling
    // would take `page-2` = overflowLadderPath(locale, canton, comune, 2).
    const evA = { ...EVENT, id: 'tio-agenda:400', title: 'Page', startDate: '' };
    const evB = { ...EVENT, id: 'tio-agenda:401', title: 'Page', startDate: '' };
    const evC = { ...EVENT, id: 'tio-agenda:402', title: 'Page', startDate: '' };
    const slugs = assignEventSlugs([evA, evB, evC] as never);
    expect(slugs.get('tio-agenda:400')).toBe('page');
    for (const id of ['tio-agenda:400', 'tio-agenda:401', 'tio-agenda:402']) {
      expect(slugs.get(id)).not.toMatch(RESERVED_EVENTS_SEGMENT_RE);
    }
    expect(new Set(slugs.values()).size).toBe(3);
  });

  it('reservedBaseSlugs forces the decorated suffix even with zero in-list collisions (the actual #3700 gap)', () => {
    // The past-bridge loop calls assignEventSlugs(pastList, reservedBaseSlugs)
    // where reservedBaseSlugs is seeded from the STILL-LIVE siblings in the
    // same comune. A still-live multi-day event (later endDate, so it never
    // entered the past list at all) must not have its bare/indexed slug
    // silently reused by a same-title+date event that just became past.
    const pastEvent = { ...EVENT, id: 'tio-agenda:300', title: 'Mercatino di Natale', startDate: '2026-12-01' };
    const liveSiblingBase = 'mercatino-di-natale-2026-12-01'; // slugifyEvent() of the still-live sibling
    const slugs = assignEventSlugs([pastEvent] as never, new Set([liveSiblingBase]));
    expect(slugs.get('tio-agenda:300')).not.toBe(liveSiblingBase);
    expect(slugs.get('tio-agenda:300')).toBe('mercatino-di-natale-2026-12-01-2');
  });

  it('reservedBaseSlugs does not affect events whose base slug does not collide', () => {
    const pastEvent = { ...EVENT, id: 'tio-agenda:400', title: 'Concerto', startDate: '2026-05-01' };
    const slugs = assignEventSlugs([pastEvent] as never, new Set(['some-other-event-2026-01-01']));
    expect(slugs.get('tio-agenda:400')).toBe('concerto-2026-05-01');
  });

  it('normalizes a persisted reserved page-N slug before seeding the used namespace', () => {
    const event = { ...EVENT, id: 'tio-agenda:page-two', title: 'Page 2', startDate: '' };
    const slugs = assignEventSlugs([event] as never, new Set(['page-2']));
    expect(slugs.get(event.id)).toBe('page-2-evento-2');
  });

  it('semina la stessa forma riservata anche per il namespace legacy', () => {
    const event = { ...EVENT, id: 'tio-agenda:legacy-page-two', title: 'Page 2', startDate: '' };
    const reserved = new Set(['page-2']);
    const assigned = assignEventSlugs([event] as never, reserved);
    expect(changedEventSlugMigrations([event] as never, 'TI', 'Lugano', assigned, reserved)).toEqual([]);
  });

  it('keeps the old published tie slug indexable through a canonical bridge without meta-refresh', () => {
    const html = renderEventSlugRedirectPage('it', '/eventi/ticino/lugano/nuovo-slug/');
    const main = html.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? '';
    expect(html).not.toContain('noindex');
    expect(html).toContain('max-image-preview:large');
    expect(countHtmlBodyWords(main)).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
    expect(html).toContain('<link rel="canonical" href="https://frontaliereticino.ch/eventi/ticino/lugano/nuovo-slug/">');
    expect(html).toContain('<meta property="og:type" content="website">');
    expect(html).toContain('<meta property="og:url" content="https://frontaliereticino.ch/eventi/ticino/lugano/nuovo-slug/">');
    expect(html).toMatch(/<meta property="og:title" content="Pagina evento aggiornata/);
    expect(html).toMatch(/<meta property="og:description" content="L’indirizzo di questo evento è cambiato/);
    expect(html).not.toContain('http-equiv="refresh"');
  });

  it('does not emit meta-refresh in any localized event bridge', () => {
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const html = renderEventSlugRedirectPage(locale, '/eventi/ticino/lugano/nuovo-slug/');
      expect(html, locale).not.toContain('http-equiv="refresh"');
      expect(html, locale).not.toContain('noindex');
      expect(html, locale).toContain('<link rel="canonical" href="https://frontaliereticino.ch/eventi/ticino/lugano/nuovo-slug/">');
    }
  });

  it('disambiguates historical bridge titles without changing the recovery heading', () => {
    const first = renderEventSlugRedirectPage(
      'it',
      '/eventi/ticino/lugano/canonico/',
      undefined,
      '/eventi/argovia/baden/vecchio-primo/',
    );
    const second = renderEventSlugRedirectPage(
      'it',
      '/eventi/ticino/lugano/canonico/',
      undefined,
      '/eventi/argovia/baden/vecchio-secondo/',
    );
    const title = (html: string) => html.match(/<title>([^<]+)<\/title>/i)?.[1];
    expect(title(first)).toBeDefined();
    expect(title(first)).not.toBe(title(second));
    expect(first).toContain('<h1>Pagina evento aggiornata | Frontaliere Ticino</h1>');
    expect(second).toContain('<h1>Pagina evento aggiornata | Frontaliere Ticino</h1>');
  });

  it('escapes event facts once in every Open Graph attribute', () => {
    const html = renderEventSlugRedirectPage('it', '/eventi/ticino/lugano/nuovo-slug/', {
      title: 'Evento "speciale" & prova',
      startDate: '2026-07-04',
      venue: 'LAC "Sala"',
      comune: 'Lugano',
      sourceName: 'Fonte & partner',
    });
    const ogTitle = html.match(/<meta property="og:title"[^>]*>/g) ?? [];
    const ogDescription = html.match(/<meta property="og:description"[^>]*>/g) ?? [];

    expect(ogTitle).toHaveLength(1);
    expect(ogDescription).toHaveLength(1);
    expect(ogDescription[0]).toContain('Evento &quot;speciale&quot; &amp; prova');
    expect(ogDescription[0]).toContain('LAC &quot;Sala&quot;');
    expect(ogDescription[0]).toContain('Fonte &amp; partner');
    expect(ogDescription[0]).not.toContain('content="LAC "Sala"');
  });

  it('renders all four verified Lüsslingen source-migration bridges to the refreshed owner', () => {
    const seed = JSON.parse(readFileSync(new URL('../data/events-recovery-archive.json', import.meta.url), 'utf8'));
    const prior = seed.events.find((event: { id: string }) => event.id === 'guidle:An77Y4G');
    expect(prior).toBeDefined();
    const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    const [event] = retainPublishedPastEvents([{ ...prior, startDate: day(1), endDate: day(2), previousRoutes: [] }], [prior], day(0));
    const assigned = assignEventSlugs([event] as never);
    const migration = historicalEventSlugMigrations([event] as never, 'SO', event.comune, assigned)
      .find((route) => route.fromSlug === prior.previousRoutes[0].slug)!;
    expect(migration.eventId).toBe('guidle:An77Y4G');
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const target = pathForEventDetail(locale, event.comune, migration.toSlug, migration.canton);
      const previous = pathForEventDetail(locale, migration.fromComune!, migration.fromSlug, migration.fromCanton!);
      if (locale === 'it') expect(previous).toBe('/eventi/soletta/lusslingen-nennigkofen/kulturkommision-lusslingen-nennigkofen-prasentiert-das-2026-07-10/');
      const html = renderEventSlugRedirectPage(locale, target, event);
      expect(html, locale).toContain(`<link rel="canonical" href="https://frontaliereticino.ch${target}">`);
      expect(html, locale).not.toContain('noindex');
      expect(html, locale).toContain('Pfarrschüür Lüsslingen');
      expect(countHtmlBodyWords(html.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? ''), locale).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
    }
  });

  it('canonicalizes the recovered Geneva cycling tour to its verified 11 July 2026 date', () => {
    const eventId = 'ge-agenda:tournee-estivale-communes-samedis-velo-11-juillet';
    // Il lettore comune riunisce le parti quando `events.json` è un indice.
    const readEvents = (file: string) =>
      loadEventsDataset(path.join(__dirname, '../data', file), { normalizeStartTimes: false }).events;
    const current = readEvents('events.json').find((event: { id: string }) => event.id === eventId);
    const archived = readEvents('events-recovery-archive.json').find((event: { id: string }) => event.id === eventId);
    expect(current).toBeDefined();
    expect(archived).toBeDefined();
    for (const event of [current, archived]) {
      expect(event).toMatchObject({ startDate: '2026-07-11', endDate: '2026-07-11' });
    }

    const assigned = assignEventSlugs([current] as never);
    const migration = historicalEventSlugMigrations([current] as never, 'GE', 'Lancy', assigned)
      .find((route) => route.fromSlug === 'tournee-estivale-des-communes-samedis-du-velo-11-juillet-2027-07-04');
    expect(migration).toMatchObject({ fromCanton: 'GE', fromComune: 'Genève' });
    expect(migration?.toSlug).toMatch(/-2026-07-11$/);
    const target = pathForEventDetail('fr', 'Lancy', migration!.toSlug, 'GE');
    const bridge = renderEventSlugRedirectPage('fr', target, current);
    expect(bridge).toContain('Date : 2026-07-11');
  });

  it('keeps every localized old-event bridge above the indexable content floor', () => {
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const html = renderEventSlugRedirectPage(locale, '/eventi/ticino/lugano/nuovo-slug/');
      const main = html.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? '';
      expect(html, locale).not.toContain('noindex');
      expect(countHtmlBodyWords(main), locale).toBeGreaterThanOrEqual(MIN_INDEXABLE_WORDS);
    }
  });

  it('includes the recovered event facts when the migration has the source record', () => {
    const html = renderEventSlugRedirectPage('de', '/de/veranstaltungen/tessin/lugano/neu/', {
      title: 'Sommerkonzert im LAC',
      startDate: '2026-07-04',
      venue: 'LAC Lugano Arte e Cultura',
      comune: 'Lugano',
      sourceName: 'Tio.ch Agenda',
    });
    expect(html).toContain('Sommerkonzert im LAC');
    expect(html).toContain('LAC Lugano Arte e Cultura');
    expect(html).toContain('Tio.ch Agenda');
  });
});

describe('pruneStaleEventSlugRedirects', () => {
  it('non rimuove i bridge storici non più presenti nel crawl corrente', () => {
    const distDir = mkdtempSync(path.join(os.tmpdir(), 'events-redirect-prune-'));
    const staleIndex = path.join(distDir, 'eventi/ticino/lugano/vecchio/index.html');
    const staleFlat = path.join(distDir, 'eventi/ticino/lugano/vecchio.html');
    const currentIndex = path.join(distDir, 'eventi/ticino/lugano/corrente/index.html');
    const currentFlat = path.join(distDir, 'eventi/ticino/lugano/corrente.html');
    const thinPage = path.join(distDir, 'eventi/ticino/lugano/sottile/index.html');
    const bridge = renderEventSlugRedirectPage('it', '/eventi/ticino/lugano/corrente/');
    mkdirSync(path.dirname(staleIndex), { recursive: true });
    mkdirSync(path.dirname(currentIndex), { recursive: true });
    mkdirSync(path.dirname(thinPage), { recursive: true });
    writeFileSync(staleIndex, bridge);
    writeFileSync(staleFlat, bridge);
    writeFileSync(currentIndex, bridge);
    writeFileSync(currentFlat, bridge);
    writeFileSync(thinPage, '<meta name="robots" content="noindex,follow">');

    const removed = pruneStaleEventSlugRedirects(distDir, [currentIndex, currentFlat]);
    expect(removed).toHaveLength(0);
    expect(existsSync(staleIndex)).toBe(true);
    expect(existsSync(staleFlat)).toBe(true);
    expect(existsSync(currentIndex)).toBe(true);
    expect(existsSync(currentFlat)).toBe(true);
    expect(existsSync(thinPage)).toBe(true);
  });
});

describe('reserveLiveSiblingSlugs (issue #3715 — reviewer-found collision)', () => {
  it('reserves the ACTUAL assigned slug for each live sibling, not the collapsed raw base', () => {
    // Two still-live events sharing title+date in the same comune: assignEventSlugs
    // gives them 'base' and 'base-2'. Reserving raw slugifyEvent() bases would
    // collapse both to the same 'base' string, leaving the second sibling's real
    // URL ('base-2') completely unprotected against a same-title+date past-bridge
    // page landing on it.
    const liveA = { ...EVENT, id: 'tio-agenda:500', title: 'Mercato di Natale', startDate: '2026-12-05' };
    const liveB = { ...EVENT, id: 'tio-agenda:600', title: 'Mercato di Natale', startDate: '2026-12-05' };
    const slugs = assignEventSlugs([liveA, liveB] as never);
    expect(slugs.get('tio-agenda:500')).toBe('mercato-di-natale-2026-12-05');
    expect(slugs.get('tio-agenda:600')).toBe('mercato-di-natale-2026-12-05-2');

    // `reserveLiveSiblingSlugs` reads from the real `detailSlugs` shape
    // (Map<string, { canton, comune, slug }>), not the bare slug-string map
    // `assignEventSlugs` returns.
    const detailSlugs = new Map(
      [liveA, liveB].map((ev) => [ev.id, { canton: 'TI', comune: 'Lugano', slug: slugs.get(ev.id)! }]),
    );
    const reserved = reserveLiveSiblingSlugs([liveA, liveB] as never, detailSlugs);
    expect(reserved.has('mercato-di-natale-2026-12-05')).toBe(true);
    expect(reserved.has('mercato-di-natale-2026-12-05-2')).toBe(true);
    expect(reserved.size).toBe(2);
  });

  it('a past-bridge event colliding with the SECOND live sibling still gets pushed to a free slug', () => {
    const liveA = { ...EVENT, id: 'tio-agenda:500', title: 'Mercato di Natale', startDate: '2026-12-05' };
    const liveB = { ...EVENT, id: 'tio-agenda:600', title: 'Mercato di Natale', startDate: '2026-12-05' };
    const slugs = assignEventSlugs([liveA, liveB] as never);
    const detailSlugs = new Map(
      [liveA, liveB].map((ev) => [ev.id, { canton: 'TI', comune: 'Lugano', slug: slugs.get(ev.id)! }]),
    );
    const reserved = reserveLiveSiblingSlugs([liveA, liveB] as never, detailSlugs);

    const pastEvent = { ...EVENT, id: 'tio-agenda:700', title: 'Mercato di Natale', startDate: '2026-12-05' };
    const pastSlugs = assignEventSlugs([pastEvent] as never, reserved);
    // Must land on a third slug — neither live sibling's real URL is reused.
    expect(pastSlugs.get('tio-agenda:700')).toBe('mercato-di-natale-2026-12-05-3');
  });
});

describe('other-events-page <title> budget for a long-name canton (regression: issue #3772 recurrence)', () => {
  it('keeps <title> within the 66-char cap for a long-name canton in every locale', () => {
    const distDir = mkdtempSync(path.join(os.tmpdir(), 'events-other-title-'));
    // de/AR ("Appenzell Ausserrhoden") was the confirmed overflow instance
    // (67 chars) for otherEventsCopyFor.metaTitle before this fix.
    const arEvent = { ...EVENT, id: 'guidle:ar-other', canton: 'AR', comune: 'Herisau' };
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const page = renderOtherEventsPage({
        locale,
        canton: 'AR',
        events: [arEvent] as never,
        dateStamp: '2026-06-30',
        weekendDays: new Set(),
        distDir,
      });
      const titleTag = /<title>([^<]*)<\/title>/.exec(page.html)?.[1] ?? '';
      expect(titleTag.length).toBeGreaterThan(0);
      expect(titleTag.length).toBeLessThanOrEqual(66);
    }
  });
});


describe('event navigation uses localized destinations', () => {
  it.each([
    ['en', '/en/cross-border-articles/', '/en/calculate-salary/'],
    ['de', '/de/grenzgaenger-artikel/', '/de/gehalt-berechnen/'],
    ['fr', '/fr/articles-frontalier/', '/fr/calculer-salaire/'],
  ] as const)('renders valid article and calculator links in %s', (locale, blog, calculator) => {
    const { html } = renderEventsIndexPage({
      locale, cantonStats: [], events: [], dateStamp: new Date().toISOString().slice(0, 10),
      weekendDays: new Set(), distDir: os.tmpdir(),
    });
    expect(html).toContain(`href="${blog}"`);
    expect(html).toContain(`href="${calculator}"`);
    expect(html).not.toContain(`href="/${locale}/articoli-frontaliere/"`);
    expect(html).not.toContain(`href="/${locale}/calcola-stipendio/"`);
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('links the %s events index to its sibling locale indexes', (locale) => {
    const { html } = renderEventsIndexPage({
      locale, cantonStats: [], events: [], dateStamp: new Date().toISOString().slice(0, 10),
      weekendDays: new Set(), distDir: os.tmpdir(),
    });
    for (const target of ['it', 'en', 'de', 'fr'] as const) {
      if (target === locale) continue;
      expect(html).toContain(`href="${EVENTS_INDEX_PATH[target]}/"`);
    }
  });
});

describe('event Facebook OG previews', () => {
  const webpSha256 = 'a'.repeat(64);
  const publishedImageEvent = {
    ...EVENT,
    id: 'event-library:facebook-preview',
    title: 'Concerto d’estate a Lugano',
    titleByLocale: { en: 'Summer concert in Lugano' },
    startDate: '2026-07-04',
    imageUrl: '/images/events/library/event-musica-ticino-confine-primavera-estate.webp',
    imageAssetId: 'event-musica-ticino-confine-primavera-estate',
    imageAssetSha256: webpSha256,
    imageLicense: 'generated-provider',
    imageLicenseUrl: 'https://openai.com/policies/terms-of-use/',
    imageCredit: 'frontaliereticino.ch',
    imageProvider: 'openai-codex',
  };
  const expectedJpeg = `https://cdn.frontaliereticino.ch/images/events/library/event-musica-ticino-confine-primavera-estate-${webpSha256}.jpg`;

  function metaContent(html: string, name: string): string | undefined {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const tag = html.match(new RegExp(`<meta\\b(?=[^>]*\\b(?:property|name)=(?:"${escapedName}"|'${escapedName}'|${escapedName}(?=\\s|>)))[^>]*>`))?.[0];
    const content = tag?.match(/\bcontent=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/);
    return content?.[1] ?? content?.[2] ?? content?.[3];
  }

  function expectFacebookJpegPreview(html: string, alt: string) {
    expect(metaContent(html, 'og:image')).toBe(expectedJpeg);
    expect(metaContent(html, 'og:image:width')).toBe('1200');
    expect(metaContent(html, 'og:image:height')).toBe('675');
    expect(metaContent(html, 'og:image:type')).toBe('image/jpeg');
    expect(metaContent(html, 'og:image:alt')).toBe(alt);
    expect(metaContent(html, 'twitter:image')).toBe(expectedJpeg);
    expect(metaContent(html, 'og:image')).not.toBe('https://frontaliereticino.ch/og-image.png');
  }

  it('uses a validated visible event image across the event listing page families', () => {
    const events = [publishedImageEvent] as never[];
    const distDir = os.tmpdir();
    const detailHref = (event: { id: string }) => `/event/${event.id}/`;
    const byComune = new Map([['Lugano', events]]);
    const pages = [
      renderHubPage({ locale: 'en', canton: 'TI', events, byComune: byComune as never, dateStamp: '2026-06-30', weekendDays: new Set(), distDir, detailHref }),
      renderEventsIndexPage({ locale: 'en', cantonStats: [{ canton: 'TI', eventCount: 1, comuneCount: 1 }], events, dateStamp: '2026-06-30', weekendDays: new Set(), distDir, detailHref }),
      renderComunePage({ locale: 'en', canton: 'TI', comune: 'Lugano', events, dateStamp: '2026-06-30', weekendDays: new Set(), distDir, detailHref }),
      renderOtherEventsPage({ locale: 'en', canton: 'TI', events, dateStamp: '2026-06-30', weekendDays: new Set(), distDir, detailHref }),
      renderOverflowLadderPage({ locale: 'en', canton: 'TI', comune: 'Lugano', events: [...events, { ...publishedImageEvent, id: 'event-library:facebook-preview-2' }] as never, cap: 0, page: 1, dateStamp: '2026-06-30', distDir, detailHref }),
      renderDigestPage({ def: DIGESTS.find((digest) => digest.key === 'weekend')!, locale: 'en', canton: 'TI', events, dateStamp: '2026-06-30', distDir, detailHref }),
      renderHistoricalEventsArchivePage({ locale: 'en', entries: [{ event: publishedImageEvent, canton: 'TI', comune: 'Lugano', slug: 'concerto-estate' }], page: 1, pageCount: 1, distDir }),
    ];

    for (const page of pages) {
      expectFacebookJpegPreview(page.html, 'Summer concert in Lugano — Illustrative image generated with AI');
      expect(page.html).toMatch(/"@type":"BreadcrumbList","itemListElement":\[\{"@type":"ListItem","position":1,"name":"[^"]+","item":"https:\/\/frontaliereticino\.ch\/en\/"\}/);
    }
  });

  it('uses the same Facebook-safe preview on event detail pages', () => {
    const page = renderEventDetailPage({
      locale: 'en',
      event: publishedImageEvent as never,
      comune: 'Lugano',
      eventSlug: slugifyEvent(publishedImageEvent),
      sameComuneEvents: [publishedImageEvent] as never,
      dateStamp: '2026-06-30',
      distDir: os.tmpdir(),
      detailHref: (() => null) as never,
    });

    expectFacebookJpegPreview(page.html, 'Summer concert in Lugano — Illustrative image generated with AI');
    expect(page.html).toContain('"position":1,"name":"Home","item":"https://frontaliereticino.ch/en/"');
  });

  it('binds assigned event previews to the selected registry WebP SHA-256', () => {
    const registry = JSON.parse(readFileSync(path.join(__dirname, '__fixtures__/license-audit/event-image-library.json'), 'utf8'));
    const [event] = materializeEventImageLibrary([{
      id: 'tio-agenda:sha-binding',
      title: 'Proiezione locale di prova',
      category: 'cinema',
      startDate: '2026-10-07',
      region: 'Luganese',
      venue: 'Sala di prova',
      comune: 'Lugano',
      canton: 'TI',
      url: 'https://example.org/event/',
      sourceKey: 'tio-agenda',
      sourceName: 'Agenda di prova',
      imageAssetSha256: 'f'.repeat(64),
    } as never], registry);
    const asset = registry.assets[0];
    const page = renderDigestPage({
      def: DIGESTS.find((digest) => digest.key === 'weekend')!,
      locale: 'it',
      canton: 'TI',
      events: [event] as never,
      dateStamp: '2026-06-30',
      distDir: os.tmpdir(),
    });

    expect(event.imageAssetId).toBe(asset.assetId);
    expect(event.imageAssetSha256).toBe(asset.sha256);
    expect(metaContent(page.html, 'og:image')).toBe(
      `https://cdn.frontaliereticino.ch/images/events/library/${asset.assetId}-${asset.sha256}.jpg`,
    );
  });

  it('never turns untrusted or mismatched image URLs into an OG preview', () => {
    const untrusted = {
      ...EVENT,
      imageUrl: 'https://tickets.example/flyer.webp',
      imageAssetId: 'event-musica-ticino-confine-primavera-estate',
      imageLicense: 'generated-provider',
      imageLicenseUrl: 'https://openai.com/policies/terms-of-use/',
      imageCredit: 'frontaliereticino.ch',
      imageProvider: 'openai-codex',
    };
    const mismatched = { ...publishedImageEvent, imageUrl: '/images/events/library/other-asset.webp' };
    const traversed = {
      ...publishedImageEvent,
      imageAssetId: '../../og-image.png',
      imageUrl: '/images/events/library/../../og-image.png.webp',
    };
    const page = renderDigestPage({
      def: DIGESTS.find((digest) => digest.key === 'weekend')!,
      locale: 'it',
      canton: 'TI',
      events: [untrusted, mismatched, traversed] as never,
      dateStamp: '2026-06-30',
      distDir: os.tmpdir(),
    });

    expect(page.html).not.toContain('tickets.example/flyer.webp');
    expect(page.html).not.toContain('/images/events/library/other-asset.jpg');
    expect(page.html).not.toContain('/images/events/library/../../og-image.png.jpg');
    expect(metaContent(page.html, 'og:image')).toBe('https://frontaliereticino.ch/og-image.png');
  });

  it('does not emit a preview if the source WebP SHA-256 is missing or malformed', () => {
    const staleHash = { ...publishedImageEvent, imageAssetSha256: 'f'.repeat(63) };
    const page = renderDigestPage({
      def: DIGESTS.find((digest) => digest.key === 'weekend')!,
      locale: 'it',
      canton: 'TI',
      events: [staleHash] as never,
      dateStamp: '2026-06-30',
      distDir: os.tmpdir(),
    });

    expect(metaContent(page.html, 'og:image')).toBe('https://frontaliereticino.ch/og-image.png');
  });
});

describe('event detail links and locality presentation', () => {
  it('walks forward, wraps once, and uses the first block for past pages', () => {
    const events = Array.from({ length: 13 }, (_, index) => ({ ...EVENT, id: String(index) }));
    const ids = (position: number) => relatedEvents(events, position).map((event) => event.id);
    expect(ids(6)).toEqual(['7', '8', '9', '10', '11', '12', '0', '1', '2', '3']);
    expect(ids(12)).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
    expect(ids(-1)).toEqual(ids(12));
    expect(relatedEvents(events.slice(0, 1), 0)).toEqual([]);
  });

  it('uses the postcode only when compatible and leaves the address and comune untouched', () => {
    const address = { street: 'Rue de Lausanne', postalCode: '1950' };
    const events = [{ canton: 'VS', address }, { canton: 'VD', address }, { address }];
    attachPlaceNames(events, { 1950: ['VS', 'Sion'] });
    expect(events).toEqual([{ canton: 'VS', address, placeName: 'Sion' }, { canton: 'VD', address }, { address, placeName: 'Sion' }]);
  });

  it('removes placeholder people while preserving real performers and address', () => {
    const address = { locality: 'Urdorf', postalCode: '8902' };
    const performer = { '@type': 'MusicGroup', name: 'Maroon 5' };
    const result = withoutPlaceholderEventPeople({
      address, comune: 'Urdorf',
      organizer: { '@type': 'Organization', name: 'Ticketcorner' },
      performer: [{ '@type': 'Person', name: 'Urdorf' }, performer],
    }, { label: 'guidle' }, ['Zurich']);
    expect(result).toEqual({ address, comune: 'Urdorf', performer: [performer] });
  });

  it('does not take the agenda we read for the host of its events', () => {
    const organized = (name: string, label: string) => withoutPlaceholderEventPeople({
      organizer: { '@type': 'Organization', name },
    }, { label }).organizer?.name;

    expect(organized('Tio.ch Agenda', 'Tio.ch Agenda')).toBeUndefined();
    expect(organized('Stadt Prova — Termine', 'Stadt Prova — Termine')).toBeUndefined();
    // A festival that publishes its own programme is its host.
    expect(organized('Festival di Prova', 'Festival di Prova — Settimane Musicali')).toBe('Festival di Prova');
  });

  it('shows a recovered locality and year without changing the route or map query', () => {
    const event = { ...EVENT, canton: 'VS', comune: undefined, geo: undefined, venue: 'Salle, Sion', category: 'Event',
      address: { street: 'Rue de Lausanne', postalCode: '1950' } };
    const render = (placeName?: string) => renderEventDetailPage({
      locale: 'fr', event: { ...event, placeName }, comune: OTHER_EVENTS_COMUNE_KEY, eventSlug: slugifyEvent(event),
      sameComuneEvents: [], dateStamp: '2026-06-30', distDir: os.tmpdir(), detailHref: () => null,
    });
    const before = render();
    const after = render('Sion');
    expect(after.urlPath).toBe(before.urlPath);
    const query = /openstreetmap\.org\/search\?query=[^"]+/;
    expect(after.html.match(query)?.[0]).toBe(before.html.match(query)?.[0]);
    expect(after.html).toContain('Salle, Sion, Valais');
    expect(after.html).not.toContain('Salle, Sion, Sion');
    expect(after.html).toContain('à Sion, en Valais');
    expect(after.html).not.toContain('à Valais');
    expect(after.html).toContain('4 juillet 2026');
    expect(after.html).not.toContain('de type Événements');
    expect(after.html).toContain('Tous les événements en Valais');
  });
});

describe('E5 event detail facts', () => {
  const distDir = mkdtempSync(path.join(os.tmpdir(), 'events-e5-facts-'));

  it('hides the source-free filler and renders factual detail once', () => {
    const fallback = buildMinimalRewriteDescriptions({ facts: { venue: 'Synthetic Hall', comune: 'Lugano' } });
    expect(fallback).toBeTruthy();
    const event = {
      ...EVENT,
      id: 'e5:filler-detail',
      title: 'Synthetic Community Fair',
      startDate: '2027-04-01',
      endDate: '2027-04-02',
      canton: 'TI',
      comune: 'Lugano',
      venue: 'Synthetic Hall',
      address: { street: 'Via Example 3', postalCode: '6900', locality: 'Lugano' },
      description: fallback!.it,
      descriptionByLocale: fallback!,
      descriptionRewriteValidated: true,
      descriptionNamesVerified: true,
      organizer: { name: 'Local Association' },
    };
    const index = buildEventFactIndex([event as never], []);
    const page = renderEventDetailPage({
      locale: 'it',
      event: event as never,
      eventFactIndex: index,
      comune: 'Lugano',
      eventSlug: 'synthetic-community-fair',
      sameComuneEvents: [event as never],
      dateStamp: '2026-12-28',
      distDir,
      detailHref: (() => null) as never,
    });
    const schema = eventLd(event as never, 'it');

    expect(page.html).not.toContain('La registrazione descrive un evento');
    expect(page.html).toContain('data-event-facts');
    expect(page.html).toContain('Synthetic Hall, Via Example 3, 6900 Lugano');
    expect(JSON.stringify(schema)).not.toContain('La registrazione descrive un evento');
  });

  it('tells how to get there among the practical information, only when the stops are given', () => {
    const event = { ...EVENT, id: 'e6:arrival', geo: { lat: 46.0028, lng: 8.9465 }, address: { street: 'Via Example 3', locality: 'Lugano' } };
    const render = (swissStops?: ReturnType<typeof buildSwissStopIndex>) => renderEventDetailPage({
      locale: 'it',
      event: event as never,
      swissStops,
      comune: 'Lugano',
      eventSlug: 'synthetic-arrival',
      sameComuneEvents: [event as never],
      dateStamp: '2026-12-28',
      distDir,
      detailHref: (() => null) as never,
    }).html;
    const practical = render(buildSwissStopIndex([['Lugano, Prova', 46.0037, 8.9465]])).split('Informazioni pratiche</h2>')[1].split('</section>')[0];

    expect(practical).toContain('Fermata più vicina: Lugano, Prova, a circa 100 metri');
    expect(practical).toContain('Valico più vicino fra quelli che seguiamo:');
    expect(render()).not.toContain('Fermata più vicina');
  });

  it('keeps a page indexable when its fact section has only two supported facts', () => {
    const event = {
      ...EVENT,
      id: 'e5:two-facts',
      title: 'Synthetic Community Fair',
      startDate: '2027-04-01',
      endDate: '2027-04-02',
      canton: 'FR',
      comune: 'Unrecognized Synthetic Locality',
      venue: 'Synthetic Hall',
      organizer: { name: 'Local Association' },
      recurring: false,
      description: undefined,
      descriptionByLocale: undefined,
      descriptionRewriteValidated: false,
    };
    const index = buildEventFactIndex([event as never], []);
    const page = renderEventDetailPage({
      locale: 'it',
      event: event as never,
      eventFactIndex: index,
      comune: 'Unrecognized Synthetic Locality',
      eventSlug: 'synthetic-community-fair',
      sameComuneEvents: [event as never],
      dateStamp: '2026-12-28',
      distDir,
      detailHref: (() => null) as never,
    });

    expect(eventFacts(event as never, index)).toHaveLength(2);
    expect(page.html).toContain('index, follow');
  });
});
