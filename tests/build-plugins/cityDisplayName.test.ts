import { describe, expect, it } from 'vitest';
import { localizedCityName } from '@/build-plugins/shared/cityDisplayName';
import { cityAtPhrase, cityNamesItsCanton } from '@/build-plugins/shared/cityPhrases';
import { cantonOfPlaceName, officialPlaceName } from '@/build-plugins/shared/swissPlaces';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const names = (slug: string, canton: string) => LOCALES.map((locale) => localizedCityName(slug, canton, locale, 'x'));

describe('localizedCityName', () => {
  it('writes the town as each language does', () => {
    expect(names('zurich', 'ZH')).toEqual(['Zurigo', 'Zurich', 'Zürich', 'Zurich']);
    expect(names('geneve', 'GE')).toEqual(['Ginevra', 'Geneva', 'Genf', 'Genève']);
    expect(names('basel', 'BASILEA')).toEqual(['Basilea', 'Basel', 'Basel', 'Bâle']);
    expect(names('lugano', 'TI')).toEqual(['Lugano', 'Lugano', 'Lugano', 'Lugano']);
  });

  it('gives back the accents that the hub slug lost', () => {
    expect(names('kusnacht', 'ZH')).toEqual(Array(4).fill('Küsnacht'));
    expect(names('delemont', 'JU')).toEqual(Array(4).fill('Delémont'));
  });

  it('keeps the name it was given when the directories do not have the place in that canton', () => {
    expect(localizedCityName('nowhere', 'ZH', 'it', 'Nowhere')).toBe('Nowhere');
    expect(officialPlaceName('lugano', 'ZH')).toBeNull();
  });
});

describe('cityAtPhrase', () => {
  it('uses the preposition of the language', () => {
    expect(LOCALES.map((locale) => cityAtPhrase('Lugano', locale))).toEqual(['a Lugano', 'in Lugano', 'in Lugano', 'à Lugano']);
    expect(cityAtPhrase('Airolo', 'it')).toBe('ad Airolo');
    expect(cityAtPhrase('Le Locle', 'fr')).toBe('au Locle');
    expect(cityAtPhrase('La Chaux-de-Fonds', 'fr')).toBe('à La Chaux-de-Fonds');
  });

  it('knows when the town and the canton share the name', () => {
    expect(cityNamesItsCanton('Zurich', 'Zürich')).toBe(true);
    expect(cityNamesItsCanton('Winterthur', 'Zürich')).toBe(false);
  });
});

describe('cantonOfPlaceName', () => {
  it.each([
    ['Emmenbrücke', 'LU'], ['Fleurier', 'NE'], ['Brunnen', 'SZ'], ['Gampel', 'VS'], ['Trübbach', 'SG'], ['Jona', 'SG'],
  ])('places %s in %s', (name, canton) => {
    expect(cantonOfPlaceName(name)).toBe(canton);
  });

  it('does not choose between cantons, nor invent one', () => {
    expect(cantonOfPlaceName('Buchs')).toBeNull();
    expect(cantonOfPlaceName('Remote')).toBeNull();
    expect(cantonOfPlaceName('')).toBeNull();
  });
});
