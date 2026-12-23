import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeNationalCantonPhrases } from '../../build-plugins/shared/nationalCantonPhrase';
import { capitalizeFirst, cantonPlacePhrase } from '../../services/cantonList';

const PLUGIN = readFileSync(resolve(__dirname, '../../build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');

/** The canton sentences of the expired-job body, taken from the plugin source with the national label filled in. */
function bodySentences(locale: 'it' | 'en' | 'de' | 'fr', label: string): string {
  const start = PLUGIN.indexOf('const getExpiredFaqHtml = (');
  const end = PLUGIN.indexOf('expiredFaqCache.set(key, html);', start);
  const branches = PLUGIN.slice(start, end).split(/\} else(?: if)?/);
  const branch = branches[{ it: 0, en: 1, de: 2, fr: 3 }[locale]];
  const place = cantonPlacePhrase(label, locale);
  return branch
    .split(`\${capitalizeFirst(cantonPlacePhrase(escDisplayCantonArg, '${locale}'))}`).join(capitalizeFirst(place))
    .split(`\${cantonPlacePhrase(escDisplayCantonArg, '${locale}')}`).join(place)
    .split('${escDisplayCantonArg}').join(label);
}

describe('expired-job body — national label is not a canton', () => {
  it.each([
    ['it', 'Svizzera', /Cantone? Svizzera/i, 'in Svizzera'],
    ['en', 'Switzerland', /Canton of Switzerland/i, 'in Switzerland'],
    ['de', 'Schweiz', /Kanton Schweiz|\bim Schweiz/i, 'in der Schweiz'],
    ['fr', 'Suisse', /canton (?:du|de) Suisse|\bau Suisse/i, 'en Suisse'],
  ] as const)('%s: no sentence calls Switzerland a canton', (locale, label, forbidden, place) => {
    const raw = bodySentences(locale, label);
    expect(raw).not.toMatch(/\$\{[^}]*escDisplayCantonArg/);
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
