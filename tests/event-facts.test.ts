import { describe, expect, it } from 'vitest';
import {
  buildEventFactIndex,
  countEventFacts,
  eventFacts,
  renderEventFacts,
  type EventFactEvent,
} from '../build-plugins/shared/eventFacts';

const event = (overrides: Partial<EventFactEvent> = {}): EventFactEvent => ({
  id: 'event-current',
  title: 'Annual Garden Fair',
  startDate: '2027-05-01',
  endDate: '2027-05-02',
  canton: 'TI',
  comune: 'Lugano',
  venue: 'Synthetic Hall',
  organizer: { name: 'Local Association' },
  ...overrides,
});

const href = ({ id }: Pick<EventFactEvent, 'id'>) => `/eventi/${id}/`;

describe('event facts', () => {
  it('renders structured facts in all four locales without empty or malformed sentences', () => {
    const current = event();
    const index = buildEventFactIndex([
      current,
      event({ id: 'event-next', startDate: '2027-06-01', endDate: undefined }),
      event({ id: 'event-same-day', title: 'Community Music Session', startDate: current.startDate, endDate: undefined }),
    ], [event({ id: 'event-past', startDate: '2026-05-01', endDate: undefined })]);
    const expected = {
      it: 'Dura 2 giorni',
      en: 'It runs for 2 days',
      de: 'Sie dauert 2 Tage',
      fr: 'Il dure 2 jours',
    } as const;

    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const facts = eventFacts(current, index, { locale, detailHref: href });
      const html = renderEventFacts(facts, locale, 'Lugano');
      const text = html.replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim();
      expect(text).toContain(expected[locale]);
      expect(text).toContain('Lugano');
      expect(text).not.toMatch(/\b(?:undefined|null)\b/iu);
      expect(text).not.toMatch(/ {2}/u);
      expect(text).not.toMatch(/[.!?]{2}/u);
    }
  });

  it('does not describe recurring multi-date events as having a duration', () => {
    const current = event({ recurring: true });
    const index = buildEventFactIndex([current], []);
    const facts = eventFacts(current, index);
    expect(facts.some((fact) => fact.key === 'ricorrente')).toBe(true);
    expect(facts.some((fact) => fact.key === 'durata')).toBe(false);
  });

  it('does not add a same-day claim for a single event', () => {
    const current = event({ endDate: undefined });
    const index = buildEventFactIndex([current], []);
    expect(eventFacts(current, index).some((fact) => fact.key === 'stesso-giorno')).toBe(false);
  });

  it('does not match a one-word title across dates without a shared organizer or venue', () => {
    const current = event({ title: 'Meeting', organizer: undefined, venue: undefined });
    const another = event({ id: 'event-meeting-next', title: 'Meeting', startDate: '2027-06-01', endDate: undefined, organizer: undefined, venue: undefined });
    const index = buildEventFactIndex([current, another], []);
    expect(eventFacts(current, index).some((fact) => fact.key === 'altre-date')).toBe(false);

    const sharedOrganizerIndex = buildEventFactIndex([
      { ...current, organizer: { name: 'Town Association' } },
      { ...another, organizer: { name: 'Town Association' } },
    ], []);
    expect(eventFacts(current, sharedOrganizerIndex).some((fact) => fact.key === 'altre-date')).toBe(true);
  });

  it('respects the event-people filter and omits unrecognized job-city links', () => {
    const filtered = event({ id: 'event-filtered', organizer: { name: 'Guidle' }, canton: 'ZZ', comune: 'Unknown Place' });
    const index = buildEventFactIndex([filtered], [], () => undefined);
    const facts = eventFacts(filtered, index, { locale: 'it', detailHref: href });
    expect(facts.some((fact) => fact.key === 'organizzatore')).toBe(false);
    expect(facts.some((fact) => fact.key === 'lavoro')).toBe(false);
  });

  it('counts five existing visible facts once without adding duplicate rows', () => {
    const current = event({
      startDate: '2027-05-01',
      endDate: undefined,
      startTime: '19:30',
      category: 'musica',
      canton: 'ZZ',
      comune: 'Lugano',
      venue: 'Teatro Sociale',
      address: { street: 'Via Roma 4', locality: 'Lugano' },
      organizer: undefined,
    });
    const index = buildEventFactIndex([current], []);

    expect(eventFacts(current, index)).toHaveLength(0);
    expect(countEventFacts(current, index, { meaningfulCategory: true })).toBe(5);
  });

  it('does not count a date-only time, same-as-locality venue, or generic category', () => {
    const current = event({
      endDate: undefined,
      startTime: '2027-05-01',
      category: 'Altri eventi',
      comune: 'Lugano',
      placeName: '',
      venue: 'Lugano',
      address: { street: undefined, locality: '' },
      organizer: undefined,
      canton: 'ZZ',
    });
    const index = buildEventFactIndex([current], []);

    expect(countEventFacts(current, index, { meaningfulCategory: false })).toBe(1);
  });

  it('counts at most twelve facts and exposes a stable 5-fact threshold', () => {
    const current = event();
    const index = buildEventFactIndex([
      current,
      ...Array.from({ length: 7 }, (_, position) => event({ id: `event-next-${position}`, startDate: `2027-06-${String(position + 1).padStart(2, '0')}`, endDate: undefined })),
      ...Array.from({ length: 5 }, (_, position) => event({ id: `event-same-${position}`, title: `Other Gathering ${position}`, startDate: current.startDate, endDate: undefined })),
    ], [event({ id: 'event-previous', startDate: '2026-05-01', endDate: undefined })]);
    const facts = eventFacts(current, index);
    expect(countEventFacts(current, index)).toBeGreaterThanOrEqual(5);
    expect(countEventFacts(current, index)).toBeLessThanOrEqual(12);
    expect(facts.length).toBeLessThanOrEqual(12);
    expect(facts.filter((fact) => fact.key === 'altre-date')).toHaveLength(5);
    expect(facts.filter((fact) => fact.key === 'stesso-giorno')).toHaveLength(3);
  });
});
