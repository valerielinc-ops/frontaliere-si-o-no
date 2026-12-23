import { describe, it, expect } from 'vitest';
import { locTokenHit } from '../services/locToken.mjs';

describe('locTokenHit — whole-token geo match (#2630)', () => {
  it('does not match a substring city collision', () => {
    expect(locTokenHit('bernex geneva ge', 'bern')).toBe(false);
    expect(locTokenHit('bernasconi lugano', 'bern')).toBe(false);
  });

  it('matches a delimited whole token', () => {
    expect(locTokenHit('bern be switzerland', 'bern')).toBe(true);
    expect(locTokenHit('lugano-paradiso ti', 'lugano')).toBe(true);
    expect(locTokenHit('6900 lugano, ti', 'lugano')).toBe(true);
  });

  it('matches a multi-word phrase as a token sequence', () => {
    expect(locTokenHit('san gallo sg', 'san gallo')).toBe(true);
    expect(locTokenHit('gallo di san pietro', 'san gallo')).toBe(false);
  });

  it('is unicode-boundary aware', () => {
    expect(locTokenHit('zürich zh', 'zürich')).toBe(true);
  });

  it('empty needle never matches', () => {
    expect(locTokenHit('lugano', '')).toBe(false);
  });

  // #2727 item 2: align .mjs accent-folding + whitespace normalization with the
  // .ts isLocationMatch path so the two funnels stop drifting.
  it('folds diacritics on both needle and haystack', () => {
    expect(locTokenHit('zurich zh', 'zürich')).toBe(true);
    expect(locTokenHit('zürich zh', 'zurich')).toBe(true);
    expect(locTokenHit('geneve ge', 'genève')).toBe(true);
    expect(locTokenHit('genève ge', 'geneve')).toBe(true);
  });

  it('matches the multilingual GR city names used by alerts and crawlers', () => {
    expect(locTokenHit('Chur GR', 'Coira')).toBe(true);
    expect(locTokenHit('Coire GR', 'Chur')).toBe(true);
    expect(locTokenHit('Cuira GR', 'Coira')).toBe(true);
    expect(locTokenHit('Churwalden GR', 'Coira')).toBe(false);
  });

  it('collapses whitespace and hyphens in the needle', () => {
    expect(locTokenHit('san gallo sg', 'san-gallo')).toBe(true);
    expect(locTokenHit('san gallo sg', 'san  gallo')).toBe(true);
    expect(locTokenHit('san gallo sg', ' san gallo ')).toBe(true);
  });

  it('still rejects substring collisions after normalization', () => {
    expect(locTokenHit('bernex geneve ge', 'bern')).toBe(false);
    expect(locTokenHit('zurichsee zh', 'zurich')).toBe(false);
  });
});


describe('legacy canton labels retain geographic scope', () => {
  it.each(['Canton Ticino', 'Cantone Ticino', 'Canton Tessin', 'Kanton Tessin'])('recognizes %s as the existing Ticino alias', (location) => {
    expect(locTokenHit('Bellinzona TI', location)).toBe(true);
    expect(locTokenHit('Chur GR', location)).toBe(false);
  });

  it.each(['Lugano, Ticino', 'Lugano (TI)', 'Mendrisio, Tessin'])('keeps the city constraint in %s', (location) => {
    const city = location.startsWith('Lugano') ? 'Lugano' : 'Mendrisio';
    expect(locTokenHit(`${city} TI`, location)).toBe(true);
    expect(locTokenHit('Bellinzona TI', location)).toBe(false);
  });

  it.each(['Coira, Ticino', 'Chur, TI', 'Unknown, Ticino', 'Lugano, Unknown', 'Lugano/Mendrisio, Ticino'])('keeps unknown or conflicting compound %s fail-closed', (location) => {
    expect(locTokenHit('Bellinzona TI', location)).toBe(false);
    expect(locTokenHit('Lugano TI', location)).toBe(false);
  });
});


describe('city labels compose every declared Ticino canton alias', () => {
  it.each(['Canton Ticino', 'Cantone Ticino', 'Canton Tessin', 'Kanton Tessin'])('preserves the city with the prefixed suffix %s', (canton) => {
    expect(locTokenHit('Lugano TI', `Lugano, ${canton}`)).toBe(true);
    expect(locTokenHit('Bellinzona TI', `Lugano, ${canton}`)).toBe(false);
    expect(locTokenHit('Lugano TI', `Chur, ${canton}`)).toBe(false);
    expect(locTokenHit('Lugano TI', `Unknown, ${canton}`)).toBe(false);
  });
});


describe('Swiss town names are one place in the four site languages', () => {
  it.each([
    ['Zurigo', 'Zürich ZH'],
    ['Berna', 'Bern BE'],
    ['Basilea', 'Basel BS'],
    ['Ginevra', 'Genève GE'],
    ['Lausanne', 'Losanna VD'],
    ['Lucerna', 'Luzern LU'],
    ['San Gallo', 'St. Gallen SG'],
    ['st-gallen', 'Sankt Gallen SG'],
    ['Friburgo', 'Fribourg FR'],
    ['Neuchâtel', 'Neuenburg NE'],
    ['Sciaffusa', 'Schaffhausen SH'],
    ['Soletta', 'Solothurn SO'],
    ['Zugo', 'Zug ZG'],
    ['Sion', 'Sitten VS'],
    ['Bienne', 'Biel/Bienne BE'],
  ])('%s finds "%s"', (needle, haystack) => {
    expect(locTokenHit(haystack, needle)).toBe(true);
  });

  it('keeps whole-token boundaries', () => {
    expect(locTokenHit('Bernex GE', 'Berna')).toBe(false);
    expect(locTokenHit('Zurichsee ZH', 'Zurigo')).toBe(false);
    expect(locTokenHit('Zugerberg ZG', 'Zugo')).toBe(false);
    expect(locTokenHit('Sionne VS', 'Sion')).toBe(false);
  });
});
