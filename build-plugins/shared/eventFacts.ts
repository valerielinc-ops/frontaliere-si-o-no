import { resolveCantonGroup } from '../../services/cantonList';
import { cityHubLinkText, cityHubPath, resolveJobCityHub, type JobCityHub } from './jobExploreLinks';
import { cityAtPhrase } from './cityPhrases';
import { escHtml } from './htmlEscape';
import { cleanEventText, OTHER_EVENTS_COMUNE_KEY } from '../../scripts/lib/events-utils.mjs';

export type EventFactsLocale = 'it' | 'en' | 'de' | 'fr';
export type EventFactKey = 'durata' | 'ricorrente' | 'altre-date' | 'stesso-giorno' | 'anni-passati' | 'organizzatore' | 'lavoro';

export interface EventFactEvent {
  id: string;
  title: string;
  titleByLocale?: Partial<Record<EventFactsLocale, string>>;
  startDate: string;
  endDate?: string;
  startTime?: string;
  recurring?: boolean;
  category?: string;
  canton?: string;
  comune?: string;
  placeName?: string;
  venue?: string;
  address?: { street?: string; postalCode?: string; locality?: string };
  organizer?: unknown;
}

export type EventFactValue =
  | { kind: 'range'; startDate: string; endDate: string; days: number }
  | { kind: 'date'; date: string }
  | { kind: 'event'; title: string; titleByLocale?: Partial<Record<EventFactsLocale, string>>; date: string }
  | { kind: 'text'; text: string }
  | { kind: 'job'; canton: string; slug: string; display: string };

export interface EventFact {
  key: EventFactKey;
  value: EventFactValue;
  link?: string;
}

interface IndexedEvent {
  id: string;
  title: string;
  titleByLocale?: Partial<Record<EventFactsLocale, string>>;
  startDate: string;
  endDate?: string;
  recurring?: boolean;
  canton?: string;
  comune?: string;
  placeName?: string;
  venue?: string;
  address?: { locality?: string };
  organizer?: unknown;
  organizerName?: string;
  jobCity?: JobCityHub;
  titleKey: string;
  groupKey: string;
  organizerKeys: ReadonlySet<string>;
  venueKey: string;
};

export interface EventFactIndex {
  byId: ReadonlyMap<string, IndexedEvent>;
  byComuneDay: ReadonlyMap<string, readonly IndexedEvent[]>;
  futureByTitleComune: ReadonlyMap<string, readonly IndexedEvent[]>;
  pastByTitleComune: ReadonlyMap<string, readonly IndexedEvent[]>;
}

export interface EventFactOptions {
  locale?: EventFactsLocale;
  detailHref?: (event: Pick<EventFactEvent, 'id'>) => string | null | undefined;
}

export interface EventFactCountOptions {
  /** True only when the E4 detail renderer shows a real category in every locale. */
  meaningfulCategory?: boolean;
  /** Cached generated-row count for the build's existing one-pass index loop. */
  generatedFactCount?: number;
}

const LOCALE_TAG: Record<EventFactsLocale, string> = {
  it: 'it-CH',
  en: 'en-GB',
  de: 'de-CH',
  fr: 'fr-CH',
};

const DATE_FORMATTERS = new Map<EventFactsLocale, Intl.DateTimeFormat>();

function normalizedText(value: unknown): string {
  return typeof value === 'string'
    ? value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('und').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    : '';
}

function validDate(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? undefined : value;
}

function dateOrdinal(value: string): number | undefined {
  const day = validDate(value);
  if (!day) return undefined;
  return Math.floor(Date.parse(`${day}T12:00:00Z`) / 86_400_000);
}

function personNames(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : [value];
  const names = new Set<string>();
  for (const entry of entries) {
    const name = typeof entry === 'string' ? entry : entry && typeof entry === 'object' ? (entry as { name?: unknown }).name : undefined;
    if (typeof name !== 'string') continue;
    const display = name.replace(/\s+/gu, ' ').trim();
    const key = normalizedText(display);
    if (display && key) names.add(key);
  }
  return [...names];
}

function firstPersonDisplayName(value: unknown): string | undefined {
  const entries = Array.isArray(value) ? value : [value];
  const seen = new Set<string>();
  for (const entry of entries) {
    const name = typeof entry === 'string' ? entry : entry && typeof entry === 'object' ? (entry as { name?: unknown }).name : undefined;
    if (typeof name !== 'string') continue;
    const display = name.replace(/\s+/gu, ' ').trim();
    const key = normalizedText(display);
    if (display && key && !seen.has(key)) return display;
    if (key) seen.add(key);
  }
  return undefined;
}

function groupKey(event: EventFactEvent): string {
  const canton = event.canton ? resolveCantonGroup(event.canton) : '';
  const comune = normalizedText(event.comune || event.address?.locality || event.placeName);
  return comune ? `${canton}\u0000${comune}` : '';
}

function indexEvent(event: EventFactEvent, organizer = event.organizer): IndexedEvent | undefined {
  const startDate = validDate(event.startDate);
  const titleKey = normalizedText(event.title);
  const comune = event.comune || event.address?.locality || event.placeName;
  const canton = event.canton ? resolveCantonGroup(event.canton) : '';
  const jobCity = comune && canton ? resolveJobCityHub(canton, { location: comune }) : undefined;
  const group = groupKey(event);
  if (!startDate || !titleKey || !group || !event.id) return undefined;
  return {
    id: event.id,
    title: event.title,
    titleByLocale: event.titleByLocale,
    startDate,
    endDate: validDate(event.endDate),
    recurring: event.recurring,
    canton: event.canton,
    comune: event.comune,
    placeName: event.placeName,
    venue: event.venue,
    address: event.address,
    organizer,
    organizerName: firstPersonDisplayName(organizer),
    jobCity,
    titleKey,
    groupKey: group,
    organizerKeys: new Set(personNames(organizer)),
    venueKey: normalizedText(event.venue),
  };
}

function push<K>(map: Map<K, IndexedEvent[]>, key: K, event: IndexedEvent): void {
  const list = map.get(key) ?? [];
  list.push(event);
  map.set(key, list);
}

function sortedLists<K>(map: Map<K, IndexedEvent[]>): Map<K, readonly IndexedEvent[]> {
  for (const list of map.values()) list.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id));
  return map;
}

/** Build the three lookup maps once; values retain only references to their event records. */
export function buildEventFactIndex(
  futuri: readonly EventFactEvent[],
  passati: readonly EventFactEvent[],
  organizerFor?: (event: EventFactEvent) => unknown,
): EventFactIndex {
  const byId = new Map<string, IndexedEvent>();
  const byComuneDay = new Map<string, IndexedEvent[]>();
  const futureByTitleComune = new Map<string, IndexedEvent[]>();
  const pastByTitleComune = new Map<string, IndexedEvent[]>();

  const add = (event: EventFactEvent, isFuture: boolean): void => {
    // `null` records an intentional filter result: passing `undefined` to the
    // defaulted parameter below would fall back to the raw source organizer.
    const organizer = organizerFor ? organizerFor(event) ?? null : event.organizer;
    const indexed = indexEvent(event, organizer);
    if (!indexed) return;
    byId.set(indexed.id, indexed);
    push(byComuneDay, `${indexed.groupKey}\u0000${indexed.startDate}`, indexed);
    push(isFuture ? futureByTitleComune : pastByTitleComune, `${indexed.groupKey}\u0000${indexed.titleKey}`, indexed);
  };

  for (const event of futuri) add(event, true);
  for (const event of passati) add(event, false);

  return {
    byId,
    byComuneDay: sortedLists(byComuneDay),
    futureByTitleComune: sortedLists(futureByTitleComune),
    pastByTitleComune: sortedLists(pastByTitleComune),
  };
}

function sameGenericEvent(current: IndexedEvent, candidate: IndexedEvent): boolean {
  const tokenCount = current.titleKey.split(' ').filter(Boolean).length;
  if (tokenCount > 1) return true;
  if (current.venueKey && current.venueKey === candidate.venueKey) return true;
  return [...current.organizerKeys].some((name) => candidate.organizerKeys.has(name));
}

function safeInternalHref(value: string | null | undefined): string | undefined {
  return value?.startsWith('/') && !value.startsWith('//') ? value : undefined;
}

function hrefFor(event: IndexedEvent, options: EventFactOptions): string | undefined {
  return options.detailHref ? safeInternalHref(options.detailHref(event)) : undefined;
}

function durationValue(event: IndexedEvent): Extract<EventFactValue, { kind: 'range' }> | undefined {
  if (!event.endDate || event.endDate === event.startDate) return undefined;
  const start = dateOrdinal(event.startDate);
  const end = dateOrdinal(event.endDate);
  if (start === undefined || end === undefined || end <= start) return undefined;
  return { kind: 'range', startDate: event.startDate, endDate: event.endDate, days: end - start + 1 };
}

/** Facts come only from the event's structured fields and the prebuilt same-place indexes. */
export function eventFacts(event: EventFactEvent, index: EventFactIndex, options: EventFactOptions = {}): EventFact[] {
  const current = index.byId.get(event.id) ?? indexEvent(event);
  if (!current) return [];
  const locale = options.locale ?? 'it';
  const facts: EventFact[] = [];
  const duration = durationValue(current);
  if (duration && current.recurring) facts.push({ key: 'ricorrente', value: duration });
  else if (duration) facts.push({ key: 'durata', value: duration });

  if (current.groupKey && current.titleKey) {
    const sameTitle = index.futureByTitleComune.get(`${current.groupKey}\u0000${current.titleKey}`) ?? [];
    const dates = new Set<string>();
    for (const candidate of sameTitle) {
      if (dates.size >= 5) break;
      if (candidate.id === current.id || candidate.startDate === current.startDate || !sameGenericEvent(current, candidate)) continue;
      if (dates.has(candidate.startDate)) continue;
      dates.add(candidate.startDate);
      facts.push({ key: 'altre-date', value: { kind: 'date', date: candidate.startDate }, link: hrefFor(candidate, options) });
    }

    const sameDay = index.byComuneDay.get(`${current.groupKey}\u0000${current.startDate}`) ?? [];
    let sameDayFacts = 0;
    for (const candidate of sameDay) {
      if (sameDayFacts >= 3) break;
      if (candidate.id === current.id) continue;
      if (!candidate.title.trim()) continue;
      facts.push({ key: 'stesso-giorno', value: { kind: 'event', title: candidate.title, titleByLocale: candidate.titleByLocale, date: candidate.startDate }, link: hrefFor(candidate, options) });
      sameDayFacts += 1;
    }

    const currentYear = Number(current.startDate.slice(0, 4));
    const previous = (index.pastByTitleComune.get(`${current.groupKey}\u0000${current.titleKey}`) ?? [])
      .filter((candidate) => Number(candidate.startDate.slice(0, 4)) < currentYear && sameGenericEvent(current, candidate))
      .at(-1);
    if (previous) facts.push({ key: 'anni-passati', value: { kind: 'date', date: previous.startDate } });
  }

  const organizer = current.organizerName;
  if (organizer) facts.push({ key: 'organizzatore', value: { kind: 'text', text: organizer } });

  if (current.jobCity) {
    facts.push({
      key: 'lavoro',
      value: { kind: 'job', canton: current.jobCity.canton, slug: current.jobCity.slug, display: current.jobCity.display },
      link: cityHubPath(locale, current.jobCity),
    });
  }
  return facts;
}

function renderableFactText(value: unknown): string {
  const text = cleanEventText(value);
  return text.includes('\uFFFD') ? '' : text;
}

function hasExplicitTime(value: unknown): boolean {
  const text = renderableFactText(value);
  // `startTime` is a separate source field, but require a clock token so a
  // date accidentally copied into it cannot count as a fact.
  return /(?:^|[^\d])(?:[01]?\d|2[0-3])[:.][0-5]\d(?=$|[^\d])/u.test(text);
}

function existingVisibleFactCount(event: EventFactEvent, options: EventFactCountOptions): number {
  const commune = event.comune === OTHER_EVENTS_COMUNE_KEY ? '' : renderableFactText(event.comune);
  const placeName = renderableFactText(event.placeName);
  const addressLocality = renderableFactText(event.address?.locality);
  const locality = commune || placeName || addressLocality;
  const venue = renderableFactText(event.venue);
  const venueLocality = addressLocality || commune || placeName;
  const distinctVenue = venue && normalizedText(venue) !== normalizedText(venueLocality);
  return [
    hasExplicitTime(event.startTime),
    !!renderableFactText(event.address?.street),
    !!distinctVenue,
    !!locality,
    options.meaningfulCategory === true,
  ].filter(Boolean).length;
}

export function countEventFacts(
  event: EventFactEvent,
  index: EventFactIndex,
  options: EventFactCountOptions = {},
): number {
  const generatedFactCount = Number.isInteger(options.generatedFactCount) && options.generatedFactCount! >= 0
    ? options.generatedFactCount!
    : eventFacts(event, index).length;
  return Math.min(12, generatedFactCount + existingVisibleFactCount(event, options));
}

function formatDate(value: string, locale: EventFactsLocale): string {
  const date = validDate(value);
  if (!date) return '';
  let formatter = DATE_FORMATTERS.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(LOCALE_TAG[locale], {
      day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
    });
    DATE_FORMATTERS.set(locale, formatter);
  }
  return formatter.format(new Date(`${date}T12:00:00Z`));
}

function plainValue(fact: EventFact, locale: EventFactsLocale): string {
  if (fact.value.kind === 'range') {
    const start = formatDate(fact.value.startDate, locale);
    const end = formatDate(fact.value.endDate, locale);
    if (fact.key === 'ricorrente') {
      return ({
        it: `Si ripete in più date fra il ${start} e il ${end}.`,
        en: `It is repeated on several dates between ${start} and ${end}.`,
        de: `Sie findet an mehreren Terminen zwischen dem ${start} und dem ${end} statt.`,
        fr: `Il a lieu à plusieurs dates entre le ${start} et le ${end}.`,
      })[locale];
    }
    return ({
      it: `Dura ${fact.value.days} giorni, dal ${start} al ${end}.`,
      en: `It runs for ${fact.value.days} days, from ${start} to ${end}.`,
      de: `Sie dauert ${fact.value.days} Tage, vom ${start} bis zum ${end}.`,
      fr: `Il dure ${fact.value.days} jours, du ${start} au ${end}.`,
    })[locale];
  }
  if (fact.value.kind === 'date') {
    const date = formatDate(fact.value.date, locale);
    return ({
      'altre-date': ({ it: `Altre date: ${date}.`, en: `Other dates: ${date}.`, de: `Weitere Termine: ${date}.`, fr: `Autres dates : ${date}.` }),
      'anni-passati': ({ it: `Nel nostro archivio risulta anche il ${date}.`, en: `Our archive also lists it on ${date}.`, de: `In unserem Archiv steht sie auch am ${date}.`, fr: `Notre archive l’indique aussi le ${date}.` }),
      durata: ({ it: '', en: '', de: '', fr: '' }), ricorrente: ({ it: '', en: '', de: '', fr: '' }),
      'stesso-giorno': ({ it: '', en: '', de: '', fr: '' }), organizzatore: ({ it: '', en: '', de: '', fr: '' }), lavoro: ({ it: '', en: '', de: '', fr: '' }),
    })[fact.key][locale];
  }
  if (fact.value.kind === 'event') {
    const title = (fact.value.titleByLocale?.[locale] || fact.value.title).replace(/\s+/gu, ' ').trim().replace(/[.!?]+$/u, '');
    return ({
      it: `Lo stesso giorno: ${title}.`,
      en: `On the same day: ${title}`,
      de: `Am selben Tag: ${title}.`,
      fr: `Le même jour : ${title}.`,
    })[locale];
  }
  if (fact.value.kind === 'job') {
    return cityHubLinkText(locale, { canton: fact.value.canton, slug: fact.value.slug, display: fact.value.display });
  }
  const text = fact.value.text.replace(/\s+/gu, ' ').trim().replace(/[.!?]+$/u, '');
  if (fact.key === 'organizzatore') {
    return ({ it: `Organizza ${text}.`, en: `Organised by ${text}.`, de: `Organisiert von ${text}.`, fr: `Organisé par ${text}.` })[locale];
  }
  return text;
}

function factHtml(fact: EventFact, locale: EventFactsLocale): string {
  const sentence = plainValue(fact, locale);
  if (fact.key === 'lavoro' && fact.link) {
    const label = escHtml(sentence);
    return `<a class="ev-lnk" href="${escHtml(fact.link)}">${label}</a>`;
  }
  return escHtml(sentence);
}

/** Render all supported fact rows; a missing field never produces an empty sentence. */
export function renderEventFacts(facts: readonly EventFact[], locale: EventFactsLocale, comune = ''): string {
  if (!facts.length) return '';
  const title = ({ it: 'L’evento in breve', en: 'The event at a glance', de: 'Die Veranstaltung in Kürze', fr: 'L’événement en bref' })[locale];
  const groups = new Map<EventFactKey, EventFact[]>();
  for (const fact of facts) {
    const list = groups.get(fact.key) ?? [];
    list.push(fact);
    groups.set(fact.key, list);
  }
  const lines: string[] = [];
  for (const key of ['durata', 'ricorrente'] as const) {
    for (const fact of groups.get(key) ?? []) lines.push(factHtml(fact, locale));
  }
  const otherDates = groups.get('altre-date') ?? [];
  if (otherDates.length) {
    const dates = otherDates.flatMap((fact) => fact.value.kind === 'date' ? [
      fact.link
        ? `<a class="ev-lnk" href="${escHtml(fact.link)}">${escHtml(formatDate(fact.value.date, locale))}</a>`
        : escHtml(formatDate(fact.value.date, locale)),
    ] : []);
    if (dates.length) lines.push(({ it: `Altre date: ${dates.join(', ')}.`, en: `Other dates: ${dates.join(', ')}.`, de: `Weitere Termine: ${dates.join(', ')}.`, fr: `Autres dates : ${dates.join(', ')}.` })[locale]);
  }
  const sameDay = groups.get('stesso-giorno') ?? [];
  if (sameDay.length) {
    const titles = sameDay.flatMap((fact) => fact.value.kind === 'event' ? [
      fact.link
        ? `<a class="ev-lnk" href="${escHtml(fact.link)}">${escHtml((fact.value.titleByLocale?.[locale] || fact.value.title).replace(/\s+/gu, ' ').trim().replace(/[.!?]+$/u, ''))}</a>`
        : escHtml((fact.value.titleByLocale?.[locale] || fact.value.title).replace(/\s+/gu, ' ').trim().replace(/[.!?]+$/u, '')),
    ] : []);
    const place = comune ? cityAtPhrase(comune, locale) : '';
    if (titles.length) lines.push(({
      it: `Lo stesso giorno${place ? ` ${escHtml(place)}` : ''}: ${titles.join(', ')}.`,
      en: `On the same day${place ? ` ${escHtml(place)}` : ''}: ${titles.join(', ')}.`,
      de: `Am selben Tag${place ? ` ${escHtml(place)}` : ''}: ${titles.join(', ')}.`,
      fr: `Le même jour${place ? ` ${escHtml(place)}` : ''} : ${titles.join(', ')}.`,
    })[locale]);
  }
  for (const key of ['anni-passati', 'organizzatore', 'lavoro'] as const) {
    for (const fact of groups.get(key) ?? []) lines.push(factHtml(fact, locale));
  }
  const validLines = lines.filter((line) => line && !/\b(?:undefined|null)\b/iu.test(line));
  return validLines.length
    ? `<section class="ev-copy" data-event-facts><h3 class="ev-h3">${escHtml(title)}</h3>${validLines.map((line) => `<p class="ev-p">${line}</p>`).join('')}</section>`
    : '';
}

export function buildEventFactMetaDescription(input: {
  locale: EventFactsLocale;
  title: string;
  startDate: string;
  endDate?: string;
  comune?: string;
  place: string;
  description?: string;
  fallback?: string;
}, facts: readonly EventFact[]): string {
  const date = formatDate(input.startDate, input.locale);
  const endDate = validDate(input.endDate);
  const dateText = endDate && endDate !== input.startDate
    ? ({ it: `dal ${date} al ${formatDate(endDate, input.locale)}`, en: `from ${date} to ${formatDate(endDate, input.locale)}`, de: `vom ${date} bis ${formatDate(endDate, input.locale)}`, fr: `du ${date} au ${formatDate(endDate, input.locale)}` })[input.locale]
    : date;
  const cleanPlace = input.place.replace(/\s+/gu, ' ').trim();
  const cleanComune = input.comune?.replace(/\s+/gu, ' ').trim() || cleanPlace;
  const cleanTitle = input.title.replace(/\s+/gu, ' ').trim();
  const firstFact = facts.find((fact) => ['durata', 'ricorrente', 'altre-date', 'organizzatore'].includes(fact.key));
  const description = input.description?.replace(/\s+/gu, ' ').trim();
  const firstSentence = description?.match(/^(.+?[.!?])(?:\s|$)/u)?.[1] || description || '';
  const factText = firstFact ? plainValue(firstFact, input.locale) : '';
  let candidate = firstSentence
    ? `${firstSentence} ${dateText}${cleanComune ? `, ${cleanComune}` : ''}.`
    : `${cleanTitle}${dateText ? `, ${dateText}` : ''}${cleanPlace ? `, ${cleanPlace}` : ''}.${factText ? ` ${factText}` : ''}`;
  if (candidate.length < 50 && factText && !candidate.includes(factText)) candidate += ` ${factText}`;
  if (candidate.length < 50 && input.fallback) candidate += ` ${input.fallback.replace(/\s+/gu, ' ').trim()}`;
  candidate = candidate.replace(/\s+/gu, ' ').trim();
  if (candidate.length > 160) {
    candidate = candidate.slice(0, 160).replace(/\s+\S*$/u, '').trim();
  }
  return candidate;
}
