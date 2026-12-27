import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { rankSearchEntries, type RankableEntry } from '../components/shared/siteSearchRanking';
import { trustPageSearchEntries } from '../components/shared/siteSearchTrustPages';

const contact: RankableEntry = {
  id: 'contact', title: 'Contattaci', description: 'Scrivici: siamo qui', section: 'Contattaci', keywords: ['contattaci'],
};
const digest: RankableEntry = {
  id: 'weekly-digest', title: 'Digest settimanale', description: 'Ogni lunedì', section: 'Digest', keywords: ['newsletter', 'digest'],
};

describe('ricerca interna: chi c’è dietro il sito', () => {
  it.each([
    ['it', 'chi siamo'],
    ['en', 'about us'],
    ['de', 'über uns'],
    ['fr', 'qui sommes nous'],
  ] as const)('%s: «%s» trova la pagina Chi siamo per prima', (locale, query) => {
    const results = rankSearchEntries([contact, ...trustPageSearchEntries(locale)], query);
    expect(results[0]?.id).toBe('chi-siamo');
  });

  it('la ricerca dell’intestazione elenca quelle pagine e non la pagina di conferma email', () => {
    const source = readFileSync('components/shared/SiteSearch.tsx', 'utf8');
    expect(source).toContain('...trustPageSearchEntries(locale)');
    expect(source).not.toContain("id: 'email-confirmed'");
  });
});

describe('ricerca interna: parole composte', () => {
  it('«lettera di motivazione» non propone le newsletter', () => {
    expect(rankSearchEntries([digest], 'lettera di motivazione')).toEqual([]);
  });

  it('il composto tedesco si trova ancora dalla sua seconda parte', () => {
    const entry: RankableEntry = { id: 'q', title: 'Quellensteuer', description: '', section: '', keywords: [] };
    expect(rankSearchEntries([entry], 'Steuer').map((result) => result.id)).toEqual(['q']);
  });
});
