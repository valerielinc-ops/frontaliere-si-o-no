import { describe, expect, it } from 'vitest';
import { frenchOf, withEnglishArticle, withoutFinalStop } from '../../build-plugins/shared/roleGrammar';
import {
  buildProfessionLandingCopy,
  buildProfessionLandingFaqs,
  buildProfessionLandingSections,
} from '../../build-plugins/professionLandingsCopy';
import { PROFESSION_FACTS, type ProfessionId, type ProfessionLocale } from '../../build-plugins/professionLandingsData';

const LOCALES: readonly ProfessionLocale[] = ['it', 'en', 'de', 'fr'];
const IDS = Object.keys(PROFESSION_FACTS) as ProfessionId[];

function pageText(locale: ProfessionLocale, id: ProfessionId, liveCount: number): string {
  const copy = buildProfessionLandingCopy(locale, id, { liveCount, fresh30Count: liveCount });
  return JSON.stringify([
    copy,
    buildProfessionLandingSections(locale, id),
    buildProfessionLandingFaqs(locale, id),
  ]);
}

describe('grammar helpers for profession names', () => {
  it('elides the French "de" before a vowel', () => {
    expect(frenchOf('serveur')).toBe('de serveur');
    expect(frenchOf('infirmier/infirmière')).toBe('d’infirmier/infirmière');
    expect(frenchOf('éducateur social')).toBe('d’éducateur social');
    expect(frenchOf('horloger')).toBe('d’horloger');
    expect(frenchOf('habilleur')).toBe('d’habilleur');
    expect(frenchOf('harpiste')).toBe('de harpiste');
  });

  it('picks the English article', () => {
    expect(withEnglishArticle('nurse')).toBe('a nurse');
    expect(withEnglishArticle('electrician')).toBe('an electrician');
    expect(withEnglishArticle('hourly worker')).toBe('an hourly worker');
    expect(withEnglishArticle('university lecturer')).toBe('a university lecturer');
  });

  it('drops only the final full stop', () => {
    expect(withoutFinalStop('Uno. Due.')).toBe('Uno. Due');
    expect(withoutFinalStop('Uno')).toBe('Uno');
    expect(withoutFinalStop('Uno…')).toBe('Uno');
  });
});

describe('profession landings read well for every profession', () => {
  it.each(LOCALES)('%s: no broken punctuation, elision or article', (locale) => {
    for (const id of IDS) {
      const text = pageText(locale, id, 12);
      expect(text, `${locale}/${id}`).not.toMatch(/[a-zà-ÿ)]\.\s?;|[a-zà-ÿ)]\.\.(?!\.)/);
      expect(text, `${locale}/${id}`).not.toMatch(/\bde (?:infirmier|ouvrier|employé|ingénieur|éducateur|électricien|assistant|opticien|architecte)/);
      expect(text, `${locale}/${id}`).not.toMatch(/\bas a [aeiou]/i);
      expect(text, `${locale}/${id}`).not.toMatch(/settore tutti|the all sectors|for all sectors sector|Sektor alle|secteur tous/i);
    }
  });

  it.each([
    ['it', /\b1 (?:offerte|posizioni|nuove)\b/],
    ['en', /\b1 (?:openings|recent openings|[a-z -]+ jobs)\b/],
    ['de', /\b1 (?:Stellen|offene Stellen|passende Stellen)\b/],
    ['fr', /\b1 (?:offres|nouveaux)\b|\b1 récentes\b/],
  ] as const)('%s: one opening is singular', (locale, plural) => {
    for (const id of IDS) expect(pageText(locale, id, 1), `${locale}/${id}`).not.toMatch(plural);
  });

  it('never prints the internal label for "no authority" or "no agreement"', () => {
    for (const locale of LOCALES) {
      for (const id of IDS) {
        const text = pageText(locale, id, 12);
        expect(text, `${locale}/${id}`).not.toMatch(/Nessun[ao] \(|non regolament[a-z]+[;)]|sitewide|\(facoltativo\)|Nessun CCL/);
        expect(text, `${locale}/${id}`).not.toMatch(/: null[;).]|\(null\)|\*\*null/);
        expect(text, `${locale}/${id}`).not.toMatch(/\)\)/);
        if (locale !== 'it') expect(text, `${locale}/${id}`).not.toMatch(/Croce Rossa|SEFRI \(Segreteria|obbligatori/);
      }
    }
  });

  it('names the statistics office in the page language', () => {
    for (const id of IDS) {
      for (const locale of ['en', 'de', 'fr'] as const) {
        expect(pageText(locale, id, 12), `${locale}/${id}`).not.toMatch(/\bUST\b/);
      }
    }
  });
});
