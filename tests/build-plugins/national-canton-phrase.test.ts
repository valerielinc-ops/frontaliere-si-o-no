import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeNationalCantonPhrases } from '../../build-plugins/shared/nationalCantonPhrase';
import { renderExpiredJobFaq, renderExpiredJobFrontalierInfo } from '../../build-plugins/shared/expiredJobFaq';

const PLUGIN = readFileSync(resolve(__dirname, '../../build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');

/** The expired-job sections that name the canton, as the plugin renders them. */
function bodySentences(locale: 'it' | 'en' | 'de' | 'fr', canton: string): string {
  return renderExpiredJobFaq({ locale, canton, lamalHref: '/x/' })
    + renderExpiredJobFrontalierInfo({ locale, location: 'Bern', canton, isTicino: false });
}

describe('expired-job body — national label is not a canton', () => {
  it.each([
    ['it', 'Svizzera', /Cantone? Svizzera/i, 'in Svizzera'],
    ['en', 'Switzerland', /Canton of Switzerland/i, 'in Switzerland'],
    ['de', 'Schweiz', /Kanton Schweiz|\bim Schweiz/i, 'in der Schweiz'],
    ['fr', 'Suisse', /canton (?:du|de) Suisse|\bau Suisse/i, 'en Suisse'],
  ] as const)('%s: no sentence calls Switzerland a canton', (locale, label, forbidden, place) => {
    const raw = bodySentences(locale, label);
    expect(normalizeNationalCantonPhrases(raw, locale, label).toLowerCase()).toContain(place.toLowerCase());
    expect(normalizeNationalCantonPhrases(raw, locale, label)).not.toMatch(forbidden);
  });

  it('keeps the grammar of each language', () => {
    expect(normalizeNationalCantonPhrases('In Canton Svizzera l’imposta. Il Canton Svizzera applica', 'it', 'Svizzera'))
      .toBe('In Svizzera l’imposta. La Svizzera applica');
    expect(normalizeNationalCantonPhrases('Im Kanton Schweiz liegt. Der Kanton Schweiz erhebt', 'de', 'Schweiz'))
      .toBe('In der Schweiz liegt. Die Schweiz erhebt');
    expect(normalizeNationalCantonPhrases('Dans le Canton du Suisse, frontalier au Suisse', 'fr', 'Suisse'))
      .toBe('En Suisse, frontalier en Suisse');
    expect(normalizeNationalCantonPhrases('The Canton of Switzerland applies', 'en', 'Switzerland'))
      .toBe('Switzerland applies');
  });

  it('leaves a real canton untouched', () => {
    const text = 'In the Canton of Zurich, withholding tax';
    expect(normalizeNationalCantonPhrases(text, 'en', 'Zurich')).toBe(text);
  });

  it('the plugin passes the whole expired body through the rewrite', () => {
    expect(PLUGIN).toMatch(/const staticBody = normalizeNationalCantonPhrases\(staticBodyParts\.join/);
  });
});
