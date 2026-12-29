import { describe, expect, it } from 'vitest';
import {
  hasContactDetails,
  hasPerformerEvidence,
  withoutContactPeople,
  withoutUnsupportedPerformers,
} from '../scripts/lib/event-people-evidence.mjs';
import { extractEventPeopleFromText, normalizeEventPeople } from '../scripts/lib/event-metadata.mjs';
import { sanitizeEventForPublication } from '../scripts/lib/event-description-policy.mjs';

const event = (over: Record<string, unknown> = {}) => ({
  id: 'guidle:prova', title: 'Serata delle lanterne', startDate: '2027-01-14', category: 'Event', comune: 'Luzern', ...over,
});

describe('contact details in event people', () => {
  it.each([
    'Kim Beispiel +41 91 000 00 00 kim@example.test',
    'kim.beispiel@example.test',
    'Segreteria 091 000 00 00',
    'Büro 0041 91 000 00 00',
  ])('drops an entry with an email address or a phone number (%s)', (name) => {
    expect(hasContactDetails(name)).toBe(true);
    expect(normalizeEventPeople({ '@type': 'Organization', name }, 'https://example.test')).toBeUndefined();
    const record = event({ organizer: { '@type': 'Organization', name }, performer: [{ name }, { name: 'Coro Ginestra' }] });
    expect(withoutContactPeople(record)).not.toHaveProperty('organizer');
    expect(withoutContactPeople(record).performer).toEqual([{ name: 'Coro Ginestra' }]);
    // Every source slice and the assembled dataset go through this boundary.
    expect(JSON.stringify(sanitizeEventForPublication(record))).not.toContain(name);
  });

  it.each(['Kulturverein 1912', 'Studio 54', 'Loslassen.ch', 'Maroon 5', 'Verein 2000 Watt'])('keeps an organizer name (%s)', (name) => {
    const record = event({ organizer: { '@type': 'Organization', name } });
    expect(withoutContactPeople(record)).toBe(record);
    expect(normalizeEventPeople(record.organizer, 'https://example.test')).toEqual({ '@type': 'Organization', name });
  });
});

describe('performer evidence', () => {
  it.each([
    ['named in the title', 'Lesung mit Nora Quellmann', { name: 'Nora Quellmann' }, {}],
    ['named in a translated title', 'Serata di letture', { name: 'Nora Quellmann' }, { titleByLocale: { de: 'Lesung mit Nora Quellmann' } }],
    ['an ensemble named in the title', 'Concert with the Ginster Orchestra', { '@type': 'PerformingGroup', name: 'Ginster Orchestra' }, {}],
    ['a one-word act that is the music title', 'Quarzo – Tour 2027', { name: 'Quarzo' }, { category: 'Rock generalmente' }],
    ['one of two acts of a music title', 'Quarzo & Brina - Neue Lieder', { name: 'Brina' }, { category: 'Pop generalmente' }],
    ['a typed entry of the source', 'Serata delle lanterne', { '@type': 'Person', name: 'Nora Quellmann' }, {}],
    ['a name the source credits', 'Serata delle lanterne', { name: 'Nora Quellmann', credited: true }, {}],
  ])('keeps %s', (_case, title, performer, over) => {
    const record = event({ title, performer, ...over });
    expect(withoutUnsupportedPerformers(record)).toBe(record);
  });

  it.each([
    ['a common noun from the prose', 'Mal- und Zeichenkurs', 'Künstler', 'Event'],
    ['a common noun that the title contains', 'Winterführung «Berge und Schnee»', 'Schnee', 'Music'],
    ['a person only the biography mentions', 'Klavierabend', 'Nora Quellmann', 'Music'],
    ['a line-up', 'Neujahrskonzert mit Big Band', 'Big Band', 'Music'],
    ['a line-up with the town', 'Quarzo - Luzern Live 2027', 'Luzern Live', 'Pop generalmente'],
    ['the title of a show', 'Nora Quellmann mit «Homo Humus»', 'Homo Humus', 'Cabaret'],
    ['the subject of a homage', 'Hommage an Nora Quellmann', 'Nora Quellmann', 'Exhibition'],
    ['an offer', 'Paul die Laterne - Mit Kundenkarte Rabatt', 'Kundenkarte Rabatt', 'Musical'],
    ['a compound event word', 'Waffen Sammlerbörse Luzern', 'Waffen Sammlerbörse', 'Event'],
    ['a one-word name outside music', 'Schnee – Fotografien', 'Schnee', 'Exhibition'],
  ])('drops %s', (_case, title, name, category) => {
    expect(withoutUnsupportedPerformers(event({ title, category, performer: { name } }))).not.toHaveProperty('performer');
  });

  it('keeps the supported names of a list and the shape of the value', () => {
    const record = event({ title: 'Lesung mit Nora Quellmann', performer: [{ name: 'Publikum' }, { name: 'Nora Quellmann' }] });
    expect(withoutUnsupportedPerformers(record).performer).toEqual([{ name: 'Nora Quellmann' }]);
    expect(hasPerformerEvidence({ name: '' }, record)).toBe(false);
  });

  it('marks as credited only the names a source label introduces', () => {
    expect(extractEventPeopleFromText('Interpreti: Nora Quellmann.', { includePerformer: 'explicit' }).performer)
      .toEqual({ name: 'Nora Quellmann', credited: true });
    // The same words in a sentence stay a guess: the title has to confirm them.
    const guessed = extractEventPeopleFromText('Die Pianistin Nora Quellmann erzählt aus ihrem Leben.', { includePerformer: 'explicit' }).performer;
    for (const entry of [guessed ?? []].flat()) expect(entry).not.toHaveProperty('credited');
  });
});
