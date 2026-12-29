import { describe, expect, it } from 'vitest';
import { extractEventOfferMetadata, extractEventPeopleFromTitle, fillEventPeopleDefaults, normalizeEventPeople, withoutAddressPeople } from '../scripts/lib/event-metadata.mjs';

describe('event people metadata', () => {
  it('does not invent the catalog as organizer or use its homepage for a missing host', () => {
    const event = fillEventPeopleDefaults({
      id: 'myswitzerland:event-1',
      url: 'https://events.example.test/event-1',
    }, { label: 'MySwitzerland', homepage: 'https://www.myswitzerland.com/' });
    expect(event.organizer).toBeUndefined();
    expect(event.performer).toBeUndefined();
  });

  it('keeps an event page separate from a named organizer homepage', () => {
    expect(normalizeEventPeople({ '@type': 'Organization', name: 'Museo civico' }, 'https://events.example.test/event-1'))
      .toEqual({ '@type': 'Organization', name: 'Museo civico' });
  });

  it('drops a legacy event-page URL from a named organizer', () => {
    expect(normalizeEventPeople({
      '@type': 'Organization',
      name: 'Museo civico',
      url: 'https://events.example.test/event-1/?campaign=agenda',
    }, 'https://events.example.test/event-1/', 'https://events.example.test/event-1/'))
      .toEqual({ '@type': 'Organization', name: 'Museo civico' });
  });

  it('strips an address suffix despite accent, abbreviation, hyphen, and French article differences', () => {
    const cleaned = withoutAddressPeople({
      venue: 'Musée national suisse',
      address: { street: 'Av. Général Guiguer 3', locality: 'Prangins' },
      organizer: { '@type': 'Organization', name: 'Château de Prangins Avenue du Général-Guiguer 3' },
      performer: { '@type': 'Organization', name: 'Musée national suisse' },
    });
    expect(cleaned.organizer).toEqual({ '@type': 'Organization', name: 'Château de Prangins' });
    expect(cleaned.performer).toBeUndefined();
  });
});

describe('event Offer metadata', () => {
  it('normalizes every supported Schema.org ticket availability state', () => {
    const states = [
      'BackOrder', 'Discontinued', 'InStock', 'InStoreOnly', 'LimitedAvailability', 'MadeToOrder',
      'OnlineOnly', 'OutOfStock', 'PreOrder', 'PreSale', 'Reserved', 'SoldOut',
    ];
    for (const availability of states) {
      expect(extractEventOfferMetadata({
        '@type': 'Offer', price: 25, priceCurrency: 'CHF', availability,
      }, 'https://events.example.test/event/')).toMatchObject({
        availability: `https://schema.org/${availability}`,
      });
    }
  });

  it('drops unknown availability URLs instead of publishing invalid schema values', () => {
    expect(extractEventOfferMetadata({
      '@type': 'Offer', price: 25, priceCurrency: 'CHF', availability: 'https://example.test/InStock',
    }, 'https://events.example.test/event/')).toBeUndefined();
  });

  it('normalizes validFrom offsets and drops impossible source dates', () => {
    expect(extractEventOfferMetadata({
      '@type': 'Offer', price: 25, priceCurrency: 'CHF', validFrom: '2026-10-16T20:15:00+0200',
    }, 'https://events.example.test/event/')).toMatchObject({
      validFrom: '2026-10-16T20:15:00+02:00',
    });
    expect(extractEventOfferMetadata({
      '@type': 'Offer', price: 25, priceCurrency: 'CHF', validFrom: '2026-02-31T20:15:00+0100',
    }, 'https://events.example.test/event/')).toBeUndefined();
  });
});

describe('performer names in an event title', () => {
  const names = (title: string, category = 'Jazz') => [extractEventPeopleFromTitle(title, { category }).performer ?? []].flat()
    .map((entry: { name: string }) => entry.name);

  it.each([
    ['a suspended hyphen', 'Ginsterauer Lach- & Singgesellschaft - Rückblick', ['Ginsterauer Lach- & Singgesellschaft']],
    ['a tempo marking', 'Trio con Brio Ginsterau', ['Trio con Brio Ginsterau']],
    ['an initial', 'Lesung mit Nora B. Quellmann', ['Nora B. Quellmann']],
    ['the billing of a main act', 'Wohnzimmerkonzert mit Mainact The Quarzo Duo', ['The Quarzo Duo']],
    ['the billing of a guest', 'Lea Brina - Solo in Concert with Special Guest Nora Quellmann', ['Nora Quellmann']],
    ['a subtitle after a dash', 'Quarzo Boys - & Afterparty', ['Quarzo Boys']],
    ['a subtitle after an attached dash', 'Lea Brina- Neue Lieder', ['Lea Brina']],
    ['a preposition that introduces the guest', 'Trio con Nora Quellmann', ['Nora Quellmann']],
  ])('reads the whole name with %s', (_case, title, expected) => {
    expect(names(title)).toEqual(expected);
  });

  it.each([
    'Tentett live - In Kooperation mit Jazzclub Ginsterau',
    'Soirée en collaboration avec Ecole Genêt',
    'Serata in collaborazione con Scuola Ginestra',
    'Evening in collaboration with Gorse School',
    'Sing- und Tanzlager',
  ])('does not name a partner or a compound word (%s)', (title) => {
    expect(names(title)).toEqual([]);
  });
});
