import fs from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { CANTON_DISPLAY } from '@/build-plugins/shared/cantonDisplay';
import { buildJobNursesHubLandingModel } from '@/build-plugins/jobEditorialLanding';
import { CANTON_CODES, cantonSearchTokens, frenchCantonOfPhrase, getCantonLabel, cantonPlacePhrase } from '@/services/cantonList';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const HALF_CANTONS = ['AI', 'AR', 'BL', 'BS'];

describe('canton display names', () => {
  it('spells every canton like the static pages', () => {
    for (const code of [...CANTON_CODES.filter((c) => !HALF_CANTONS.includes(c)), 'BASILEA', 'APPENZELLO']) {
      for (const locale of LOCALES) {
        expect(getCantonLabel(code, locale), `${code} ${locale}`).toBe(CANTON_DISPLAY[code][locale]);
      }
    }
  });

  it('keeps the diacritics the URL slugs have lost', () => {
    const names = (code: string) => LOCALES.map((l) => getCantonLabel(code, l));
    expect(names('ZH')).toEqual(['Zurigo', 'Zürich', 'Zürich', 'Zurich']);
    expect(names('GE')).toEqual(['Ginevra', 'Geneva', 'Genf', 'Genève']);
    expect(names('BASILEA')).toEqual(['Basilea', 'Basel', 'Basel', 'Bâle']);
    expect(names('NE')).toEqual(['Neuchâtel', 'Neuchâtel', 'Neuenburg', 'Neuchâtel']);
    expect(names('SG')).toEqual(['San Gallo', 'St. Gallen', 'St. Gallen', 'Saint-Gall']);
    expect(names('BS')).toEqual(['Basilea Città', 'Basel-Stadt', 'Basel-Stadt', 'Bâle-Ville']);
    expect(getCantonLabel('XX', 'de')).toBe('XX');
  });

  // Search haystacks are not all punctuation-folded: the tokens keep the slug words.
  it('leaves the search tokens as they were', () => {
    expect(cantonSearchTokens('SG')).toBe('san gallo st gallen saint gall');
    expect(cantonSearchTokens('ZH')).toBe('zurigo zurich');
    expect(cantonSearchTokens('GE')).toBe('ginevra geneva genf geneve');
    expect(cantonSearchTokens('XX')).toBe('');
  });
});

describe('French «in the canton of»', () => {
  it('elides before a vowel and contracts the article', () => {
    expect(['Tessin', 'Valais', 'Grisons', 'Vaud'].map(frenchCantonOfPhrase)).toEqual([
      'dans le canton du Tessin', 'dans le canton du Valais', 'dans le canton des Grisons', 'dans le canton de Vaud',
    ]);
    expect(['Argovie', 'Uri', 'Obwald', 'Jura', 'Zurich'].map(frenchCantonOfPhrase)).toEqual([
      "dans le canton d'Argovie", "dans le canton d'Uri", "dans le canton d'Obwald",
      'dans le canton du Jura', 'dans le canton de Zurich',
    ]);
  });

  it('elides on the editorial landings', () => {
    const heading = (canton: string) =>
      buildJobNursesHubLandingModel({ jobs: [], locale: 'fr', canton, localizedSlug: (job) => String(job.slug), baseUrl: 'https://example.test', sectionSlug: 'x', localePrefix: '/fr' }).heading;
    expect(heading('UR')).toBe("Infirmiers et sante dans le canton d'Uri");
    expect(heading('OW')).toBe("Infirmiers et sante dans le canton d'Obwald");
    expect(heading('AG')).toBe("Infirmiers et sante dans le canton d'Argovie");
    expect(heading('ZH')).toBe('Infirmiers et sante dans le canton de Zurich');
  });

  // The job-page copy of the helper is a closure inside the plugin: run its source.
  it('elides on the static job pages and keeps their idioms', () => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    const start = source.indexOf('const frenchCantonPrep =');
    const end = source.indexOf('const germanCantonPrep =', start);
    const js = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const prep = new Function('cantonPlacePhrase', `${js}\nreturn frenchCantonPrep;`)(cantonPlacePhrase) as (name: string) => string;
    expect(['Argovie', 'Uri', 'Tessin', 'Jura', 'Grisons', 'Valais', 'Suisse', 'Berne'].map(prep)).toEqual([
      "dans le canton d'Argovie", "dans le canton d'Uri", 'au Tessin', 'au Jura', 'aux Grisons', 'en Valais',
      'en Suisse', 'dans le canton de Berne',
    ]);
  });
});
