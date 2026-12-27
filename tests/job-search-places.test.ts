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

  it('matches the canton of the job, its town or an employer carrying the name', () => {
    const place = parseQueryPlace('assicurazioni zurigo');
    expect(place?.includes({ canton: 'ZH', location: 'Winterthur' })).toBe(true);
    expect(place?.includes({ canton: 'TI', location: 'Lugano', company: 'Zurigo Assicurazioni' })).toBe(true);
    expect(place?.includes({ canton: 'TI', location: 'Lugano', company: 'Esempio SA' })).toBe(false);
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
