import { describe, expect, it } from 'vitest';
import { jobTitleLocaleKey, jobTitleLocaleQualifiers } from '../build-plugins/shared/jobTitleLocaleCollision';
import { composeSerpJobTitle, finalizeJobBoardTitle, TITLE_MAX_CHARS } from '../build-plugins/shared/titleSuffix';
import { buildActiveJobPageInput, buildActiveJobPageReuseInput, computeInputHash } from '../build-plugins/shared/incrementalManifest.mjs';

const locales = ['it', 'en', 'de', 'fr'] as const;
const escapedLength = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').length;

describe('job title collisions across rendered locale variants', () => {
  it('invalidates published and reused HTML when another locale creates a new collision', () => {
    const input = { job: { title: 'Developer', company: 'Example' }, locale: 'en', slug: 'developer-example' };
    const clean = buildActiveJobPageInput(input);
    const qualified = buildActiveJobPageInput({ ...input, titleLocaleQualifier: 'English' });
    for (const project of [(value: unknown) => value, buildActiveJobPageReuseInput]) {
      expect(computeInputHash(project(clean), 'active-job')).not.toBe(computeInputHash(project(qualified), 'active-job'));
    }
  });
  it('qualifies the locales whose headline reads the same', () => {
    const identity = ['Impiegato tecnico amministrativo', 'TPL Trasporti Pubblici Luganesi', ''] as const;
    expect(new Set(locales.map((locale) => jobTitleLocaleKey(...identity, locale, escapedLength))).size).toBe(1);
    expect(jobTitleLocaleQualifiers(...identity, escapedLength)).toEqual({ en: 'English', de: 'Deutsch', fr: 'Français' });
  });

  it.each([
    ['Impiegato tecnico amministrativo', 'TPL Trasporti Pubblici Luganesi', 'Lugano'],
    ['Boutique Assistant Intern', 'Cartier', 'Lugano'],
    ['Apprendistato come impiegata/-o di commercio AFC Banca', 'La Posta Svizzera', 'Lugano'],
    ['Ricerca & sviluppo <sistemi> con responsabilità internazionali', 'A & B', 'Zürich'],
  ])('keeps the four locales unique within the escaped title budget: %s', (title, company, location) => {
    const qualifiers = jobTitleLocaleQualifiers(title, company, location, escapedLength);
    const titles = locales.map((locale) => finalizeJobBoardTitle(composeSerpJobTitle(title, company, location, locale, {
      disambiguator: qualifiers[locale],
      measureLength: escapedLength,
    }), TITLE_MAX_CHARS, escapedLength));
    expect(new Set(titles.map((value) => value.toLowerCase())).size, titles.join('\n')).toBe(4);
    for (const value of titles) expect(escapedLength(value)).toBeLessThanOrEqual(TITLE_MAX_CHARS);
  });

  it.each([
    ['Impiegato tecnico amministrativo', 'TPL Trasporti Pubblici Luganesi', ''],
    ['Developer', 'Example', 'Lugano'],
  ])('answers one locale like the full map, composing only what decides it: %s', (title, company, location) => {
    const all = jobTitleLocaleQualifiers(title, company, location, escapedLength);
    for (const locale of locales) {
      expect(jobTitleLocaleQualifiers(title, company, location, escapedLength, {}, locale)[locale]).toBe(all[locale]);
    }
    let measured = 0;
    jobTitleLocaleQualifiers(title, company, location, (value) => { measured++; return value.length; }, {}, 'it');
    expect(measured).toBe(0);
    // Asked locale by locale with the same record memo, nothing is composed twice.
    const count = (keys: string[]) => {
      let calls = 0;
      const measure = (value: string) => { calls++; return value.length; };
      for (const locale of locales) jobTitleLocaleQualifiers(title, company, location, measure, {}, locale, keys);
      return calls;
    };
    let whole = 0;
    jobTitleLocaleQualifiers(title, company, location, (value) => { whole++; return value.length; });
    expect(count([])).toBe(whole);
  });

  it('leaves genuinely different locale headlines clean and has no shard state', () => {
    const identity = ['Developer', 'Example', 'Lugano'] as const;
    expect(jobTitleLocaleQualifiers(...identity, escapedLength)).toEqual({ de: 'Deutsch' });
    const first = jobTitleLocaleQualifiers(...identity, escapedLength);
    jobTitleLocaleQualifiers('Different role', '', '', escapedLength);
    expect(jobTitleLocaleQualifiers(...identity, escapedLength)).toEqual(first);
    expect(jobTitleLocaleQualifiers(...identity, escapedLength, {
      it: 'Sviluppatore', en: 'Developer', de: 'Entwickler', fr: 'Développeur',
    })).toEqual({});
  });
});
