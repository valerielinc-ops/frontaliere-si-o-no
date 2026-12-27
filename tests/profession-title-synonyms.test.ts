/**
 * The synonyms a job title adds to its search text come from whole words.
 * With the typing prefix of the query matcher, «account» read as «accountant»
 * listed account managers under «contabile».
 */
import { describe, expect, it } from 'vitest';
import { expandKeywordsWithSynonyms, professionSynonymText } from '../services/professionSynonymsCore.mjs';

describe('professionSynonymText', () => {
  it.each([
    'Key Account Manager 80-100%',
    'Console Commerciale / Account commerciale',
    'Merchandising Manager per i conti strategici',
    'Social Media Manager',
    'Cancelliera',
  ])('adds no accounting or unrelated synonym to «%s»', (title) => {
    expect(professionSynonymText(title)).not.toMatch(/contabil|accountant|cameriere|medico/);
  });

  it.each([
    ['Contabile 100%', 'accountant'],
    ['Accountant', 'contabile'],
    ['Addetta alle vendite in Alimentari', 'verkaufer'],
    ['Addetto alla reception', 'rezeptionist'],
    ['Addetto/a cassa e servizio clienti', 'caissier'],
    ['Installatore/trice elettrico/a CFC', 'elektriker'],
    ['Installatore impianti sanitari', 'plombier'],
  ])('keeps the synonyms of «%s»', (title, alias) => {
    expect(professionSynonymText(title)).toContain(alias);
  });

  it('keeps the typing prefix for what the reader types', () => {
    expect(expandKeywordsWithSynonyms(['contabil'])).toContain('accountant');
  });
});
