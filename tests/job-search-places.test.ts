import { describe, expect, it } from 'vitest';
import { areNeighbouringCantons } from '@/services/cantonNeighbors';
import { parseQueryPlace } from '@/services/jobSearchPlaces';

describe('parseQueryPlace', () => {
  it.each([
    ['elettromeccanico zurigo', ['ZH']],
    ['Elektriker Zürich', ['ZH']],
    ['comptable à Genève', ['GE']],
    ['cuoco san gallo', ['SG']],
    ['nurse in basel', ['BL', 'BS']],
    ['infermiere st gallen', ['SG']],
  ])('reads the canton of «%s»', (query, cantons) => {
    expect(parseQueryPlace(query)?.cantons).toEqual(cantons);
  });

  it('leaves the role words apart from the place', () => {
    expect(parseQueryPlace('elettromeccanico a zurigo')).toMatchObject({
      roleTokens: ['elettromeccanic'], placeTokens: ['zurig'],
    });
  });

  it('keeps the whole of a two-word canton name out of the role', () => {
    expect(parseQueryPlace('cuoco san gallo')).toMatchObject({ roleTokens: ['cuoc'], placeTokens: ['san', 'gall'] });
  });

  it.each(['infermiere valle di blenio', 'muratore bernina'])('sees no canton in «%s»', (query) => {
    expect(parseQueryPlace(query)).toBeNull();
  });

  it.each(['elettromeccanico', 'zurigo', 'canton zurigo', ''])('has nothing to say about «%s»', (query) => {
    expect(parseQueryPlace(query)).toBeNull();
  });

  it.each([
    ['contabile bei Zürich', 'Zürich'],
    ['contabile a Zurigo', 'Zurigo'],
    ['contabile nei dintorni di Zurigo', 'Zurigo'],
    ['contabile vicino alla zona di Zurigo', 'Zurigo'],
    ['Buchhalter in der Nähe von Zürich', 'Zürich'],
    ['Buchhalter im Raum um Zürich', 'Zürich'],
    ['Buchhalter an der Grenze zu Zürich', 'Zürich'],
    ['accountant in the area of Zurich', 'Zurich'],
    ['accountant near to Zurich', 'Zurich'],
    ['comptable près de Zurich', 'Zurich'],
    ['comptable dans les environs de Zurich', 'Zurich'],
  ])('never takes a linking word of «%s» as part of the place', (query, town) => {
    const place = parseQueryPlace(query);
    expect(place?.placeTokens).toHaveLength(1);
    expect(place?.includes({ addressLocality: town })).toBe(true);
  });

  it.each([
    'contabile bei Zürich', 'contabile nei dintorni di Zurigo', 'Buchhalter in der Nähe von Zürich',
    'comptable près de Zurich', 'accountant around Zurich',
  ])('keeps the linking words of «%s» out of the role', (query) => {
    expect(parseQueryPlace(query)?.roleTokens).toHaveLength(1);
  });

  it('matches the canton of the job or its town, never the name of the employer', () => {
    const place = parseQueryPlace('contabile Zürich');
    expect(place?.includes({ canton: 'ZH', location: 'Winterthur' })).toBe(true);
    expect(place?.includes({ location: 'Zürich' })).toBe(true);
    expect(place?.includes({ canton: 'BE', location: 'Bern', company: 'Zurich Insurance' } as never)).toBe(false);
  });

  it('knows when the whole query is the name of the employer', () => {
    const company = 'Zurich Insurance';
    expect(parseQueryPlace('zurich insurance')?.namesEmployer({ company })).toBe(true);
    expect(parseQueryPlace('contabile Zürich')?.namesEmployer({ company })).toBe(false);
  });
});

describe('areNeighbouringCantons', () => {
  it('knows the borders, half cantons included', () => {
    expect(areNeighbouringCantons('ZH', 'AG')).toBe(true);
    expect(areNeighbouringCantons('ZH', 'GE')).toBe(false);
    expect(areNeighbouringCantons('BS', 'AG')).toBe(true);
    expect(areNeighbouringCantons('AG', 'BL')).toBe(true);
  });
});
