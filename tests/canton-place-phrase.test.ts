/**
 * «In <canton>» in titles, descriptions and hub copy (SEO plan A3-07):
 * «canton de Uri», «in Ginevra», «en Schaffhouse», «in Schweiz» were published.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { cantonAtPhrase, cantonPlacePhrase, frenchCantonNoun } from '../services/cantonList';
import { buildCantonLandingTitle, buildEmployerHubTitle } from '../services/seo/job-board-titles';
import { buildCantonHubMeta } from '../services/seo/meta-descriptions';
import { getCantonI18nParams } from '../services/i18n';

describe('cantonPlacePhrase', () => {
  it.each([
    ['Ginevra', 'it', 'a Ginevra'],
    ['San Gallo', 'it', 'a San Gallo'],
    ['Ticino', 'it', 'in Ticino'],
    ['Grigioni', 'it', 'nei Grigioni'],
    ['Uri', 'fr', "dans le canton d'Uri"],
    ['Argovie', 'fr', "dans le canton d'Argovie"],
    ['Appenzell', 'fr', "dans le canton d'Appenzell"],
    ['Schaffhouse', 'fr', 'dans le canton de Schaffhouse'],
    ['Schweiz', 'de', 'in der Schweiz'],
    ['Geneva', 'en', 'in Geneva'],
  ] as const)('%s (%s) → %s', (name, locale, expected) => {
    expect(cantonPlacePhrase(name, locale)).toBe(expected);
  });

  it('keeps «à» for the cantons named like a town', () => {
    expect(cantonAtPhrase('Genève', 'fr')).toBe('à Genève');
    expect(cantonAtPhrase('Vaud', 'fr')).toBe('dans le canton de Vaud');
    expect(cantonAtPhrase('Tessin', 'fr')).toBe('au Tessin');
    expect(cantonAtPhrase('Ginevra', 'it')).toBe('a Ginevra');
  });

  it('gives the French noun for «le …» and «du …»', () => {
    expect(frenchCantonNoun('Argovie')).toBe("canton d'Argovie");
    expect(frenchCantonNoun('Tessin')).toBe('canton du Tessin');
    expect(frenchCantonNoun('Grisons')).toBe('canton des Grisons');
  });
});

describe('canton hub title and description', () => {
  const description = (locale: 'it' | 'de' | 'fr', cantonDisplay: string, isAggregate = false) =>
    buildCantonHubMeta({ locale, cantonDisplay, count: 420, isAggregate });

  it('uses the preposition of the name', () => {
    expect(description('it', 'Ginevra')).toContain('Cerca lavoro a Ginevra');
    expect(description('de', 'Schweiz', true)).toContain('in der Schweiz');
    expect(description('fr', 'Schaffhouse')).not.toContain('en Schaffhouse');
    expect(description('fr', 'Schaffhouse')).toContain('à Schaffhouse');
    expect(description('fr', 'Argovie')).toContain("dans le canton d'Argovie");
  });

  it('elides before a vowel in the French title', () => {
    expect(buildCantonLandingTitle({ locale: 'fr', cantonDisplay: 'Uri', count: 95, year: 2026 })).toContain("d'Uri");
  });
});

describe('breadcrumb home of the job pages', () => {
  it('never declares the Italian root as the parent of a localized page', () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), 'build-plugins/jobsSeoPagesPlugin.ts'), 'utf-8');
    expect(source).not.toMatch(/name: 'Frontaliere Ticino', (?:item|href): (?:`\$\{BASE_URL\}\/`|BASE_URL \+ '\/')/);
  });
});

describe('the canton phrase the app interpolates after JavaScript', () => {
  it('uses the same Italian forms as the static pages', () => {
    expect(getCantonI18nParams('GE').cantonPrep).toBe('a Ginevra');
    expect(getCantonI18nParams('GR').cantonPrep).toBe('nei Grigioni');
    expect(getCantonI18nParams('TI').cantonPrep).toBe('in Ticino');
  });
});

describe('the German forms and the editorial hub template', () => {
  it('takes «im» for Aargau and Thurgau and «in der» for Waadt', () => {
    expect(cantonPlacePhrase('Aargau', 'de')).toBe('im Aargau');
    expect(cantonPlacePhrase('Thurgau', 'de')).toBe('im Thurgau');
    expect(cantonPlacePhrase('Waadt', 'de')).toBe('in der Waadt');
  });

  it('never writes a bare Italian «in» before a canton name', () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), 'build-plugins/jobEditorialLanding.ts'), 'utf-8');
    expect(source).not.toContain('in ${cd.it}');
    expect(source).not.toMatch(/it: `[^`]* in \$\{cd\}`/);
  });
});

describe('the title of the Ticino employer hub', () => {
  const regions = { it: 'in Ticino', en: 'in Ticino', de: 'im Tessin', fr: 'au Tessin' } as const;

  it.each(Object.entries(regions))('names the canton, not Switzerland (%s)', (locale, region) => {
    const args = { locale: locale as keyof typeof regions, companyDisplay: 'EOC', count: 12, year: 2027 };
    const title = buildEmployerHubTitle({ ...args, region });
    expect(title).toContain(`EOC ${region} 2027`);
    expect(title).not.toMatch(/Svizzera|Switzerland|Schweiz|Suisse/);
    // Without a region the unscoped title is unchanged.
    expect(buildEmployerHubTitle(args)).toMatch(/Svizzera|Switzerland|Schweiz|Suisse/);
  });

  it('is what the build passes for that hub', () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), 'build-plugins/jobsSeoPagesPlugin.ts'), 'utf-8');
    expect(source).toContain("region: cantonPlacePhrase(getCantonDisplayLabel('TI', locale), locale)");
  });
});
