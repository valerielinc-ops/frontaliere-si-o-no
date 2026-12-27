import { describe, expect, it } from 'vitest';

import { professionSynonymText } from '../services/professionSynonyms';
import { findJobSearchCorrection, isOneTypoAway } from '../services/jobSearchTypo';
import { buildStemmedHaystack, normalizeSearchText, stemSearchToken } from '../services/textUtils';

const titles = ['Elettromeccanico', 'Elettricista di montaggio', 'Infermiera'];
const haystacks = new Map(titles.map((title) => [title, buildStemmedHaystack(`${title} ${professionSynonymText(title)}`)]));
const vocabulary = () => titles.map((title) => `${title} ${professionSynonymText(title)}`);
const matches = (query: string) => {
  const needles = normalizeSearchText(query).split(' ').map(stemSearchToken);
  return titles.filter((title) => needles.every((needle) => haystacks.get(title)!.includes(` ${needle}`)));
};

describe('job search trade synonyms', () => {
  it.each(['Elektromechaniker', 'électromécanicien', 'electromechanic'])('finds the Italian title from %s', (query) => {
    expect(matches(query)).toEqual(['Elettromeccanico']);
  });
});

describe('job search typo tolerance', () => {
  it.each([
    ['elettromecanico', 'elettromeccanico'],
    ['elettricsita', 'elettricista'],
    ['infermeira', 'infermiera'],
  ])('corrects %s', (typed, expected) => {
    expect(findJobSearchCorrection(typed, haystacks, vocabulary)?.get(typed)).toBe(expected);
  });

  it.each([
    ['an exact hit', 'elettricista'],
    ['a short word', 'infrm'],
    ['two typos', 'eletromecanico'],
    ['a word with no neighbour', 'astronauta'],
    ['a correction that still finds nothing', 'elettromecanico infermiera'],
  ])('leaves %s alone', (_case, query) => {
    expect(findJobSearchCorrection(query, haystacks, vocabulary)).toBeNull();
  });

  it('accepts exactly one edit', () => {
    expect(isOneTypoAway('maurer', 'mauer')).toBe(true);
    expect(isOneTypoAway('maurer', 'maurer')).toBe(false);
    expect(isOneTypoAway('maurer', 'mauern')).toBe(false);
  });
});
