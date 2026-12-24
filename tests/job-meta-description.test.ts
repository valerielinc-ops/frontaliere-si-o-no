import { describe, expect, it } from 'vitest';
import { buildJobMetaDescription } from '../build-plugins/shared/jobMetaDescription';
import {
 META_DESCRIPTION_MAX_CHARS,
 META_DESCRIPTION_MIN_CHARS,
} from '../build-plugins/shared/titleSuffix';

describe('buildJobMetaDescription', () => {
 it('keeps source context inside the 120–150 character contract', () => {
  for (const locale of ['it', 'en', 'de', 'fr'] as const) {
   const description = buildJobMetaDescription({
    locale,
    title: locale === 'it' ? 'Tecnico' : locale === 'en' ? 'Technician' : locale === 'de' ? 'Techniker' : 'Technicien',
    company: 'Acme SA',
    location: 'Lugano',
    cleanDescription: 'Descrizione breve ma utile con sede, requisiti e candidatura online.',
   });
   expect(description.length, locale).toBeGreaterThanOrEqual(META_DESCRIPTION_MIN_CHARS);
   expect(description.length, locale).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
   expect(description).toContain('Descrizione breve ma utile');
  }
 });

 it('adds localized context when the source record is genuinely short', () => {
  for (const locale of ['it', 'en', 'de', 'fr'] as const) {
   const description = buildJobMetaDescription({
    locale,
    title: 'Role',
    company: 'A',
    location: 'B',
   });
   expect(description.length, locale).toBeGreaterThanOrEqual(META_DESCRIPTION_MIN_CHARS);
   expect(description.length, locale).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
  }
 });

 it('leaves out what does not fit instead of cutting it', () => {
  const description = buildJobMetaDescription({
   locale: 'en',
   title: 'Senior technician',
   company: 'A &amp; B',
   location: 'Lugano',
   cleanDescription: `${'x'.repeat(100)} &amp;quality overflow`,
  });

  expect(description).not.toContain('&amp');
  expect(description).toContain('A & B in Lugano.');
  expect(description.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
 });

 it('decodes every source fragment exactly once and never re-decodes a decoded description', () => {
  // `&amp;eacute;` is the source spelling of the literal text "&eacute;":
  // one decode yields "&eacute;", a second one would wrongly yield "é".
  const description = buildJobMetaDescription({
   locale: 'en',
   title: 'Analyst &amp;eacute; Lead',
   company: 'H&ocirc;pital',
   location: 'Citt&agrave;',
   decodedDescription: 'Capacità für 𝐀 &eacute; and R&D',
  });

  expect(description).toContain('Analyst &eacute; Lead at Hôpital in Città. Capacità für 𝐀 &eacute; and R&D');
  expect(description).not.toContain('é');
 expect(buildJobMetaDescription({
   locale: 'en', title: 'Analyst', company: 'Acme', location: 'Lugano',
   cleanDescription: 'Source &amp;eacute; text',
  })).toContain('Source &eacute; text');
 });

 it('opens without the codes of the employer, and with the employer when the title says nothing', () => {
  const opening = (title: string) => buildJobMetaDescription({ locale: 'de', title, company: 'Alfa AG', location: 'Zug' });
  expect(opening('Produktionsleiter (SR-ECO-LO-2026-250-LD)')).toMatch(/^Produktionsleiter bei Alfa AG in Zug\./);
  expect(opening('(m/w/d)')).toMatch(/^Alfa AG in Zug\./);
 });

 it('keeps localized metadata in the shared 120–150 contract with entity-heavy input', () => {
  for (const locale of ['it', 'en', 'de', 'fr'] as const) {
   const description = buildJobMetaDescription({
    locale,
    title: 'Tecnico &amp; analista',
    company: 'Rossi &amp; Figli',
    location: 'Lugano &amp; Mendrisio',
    cleanDescription: 'Descrizione completa con requisiti, sede, contratto e candidatura diretta sul sito ufficiale.',
   });
   expect(description.length, locale).toBeGreaterThanOrEqual(META_DESCRIPTION_MIN_CHARS);
   expect(description.length, locale).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
   expect(description).not.toContain('&amp;amp;');
  }
 });

 it('is made of whole sentences only, however long the role, the employer and the text', () => {
  const text = 'La persona segue ca. 40 pazienti con il Dott. Rossi e il gruppo di cura. Offriamo formazione continua. '
   + 'Il contratto prevede turni diurni e notturni, con cinque settimane di vacanza e rimborso delle spese di viaggio.';
  const roles = ['Cuoco', 'Infermiera/e diplomata/o HF/FH per turno notturno fisso nella riabilitazione precoce (f/m/a) 80 - 100 %',
   'Collaboratrice o collaboratore scientifico per la valutazione e il coordinamento dei progetti di ricerca internazionali in ambito sanitario'];
  for (const locale of ['it', 'en', 'de', 'fr'] as const) {
   for (const title of roles) {
    for (const company of ['', 'Rega', 'Fondazione per la cura e il sostegno delle persone anziane del distretto di Bellinzona e Valli SA']) {
     for (const salaryMin of [undefined, 70400]) {
      const description = buildJobMetaDescription({ locale, title, company, location: 'Lugano', cleanDescription: text, salaryMin });
      const label = `${locale} ${description}`;
      expect(description.length, label).toBeGreaterThanOrEqual(META_DESCRIPTION_MIN_CHARS);
      expect(description.length, label).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
      expect(description, label).not.toContain('…');
      expect(description, label).toMatch(/\.$/);
      expect(description, label).toContain('Lugano');
      expect(description, label).not.toMatch(/\b(?:ca|Dott)\.(?! 40| Rossi)/);
     }
    }
   }
  }
 });

 it('says what tells the job from its twins, once', () => {
  const build = (distinction: string) => buildJobMetaDescription({ locale: 'it', title: 'Cuoco', company: 'Rega', location: 'Lugano', distinction });
  expect(build('12 dic 2026')).toMatch(/^Cuoco presso Rega a Lugano · 12 dic 2026\. /);
  expect(build('Rega')).toMatch(/^Cuoco presso Rega a Lugano\. /);
 });

 it('says that estimated pay is an estimate, and only then', () => {
  const words = { it: '(stima)', en: '(est.)', de: '(Schätzung)', fr: '(est.)' } as const;
  const companies = ['Rega', 'Fondazione per la cura e il sostegno delle persone anziane del distretto di Bellinzona'];
  for (const locale of ['it', 'en', 'de', 'fr'] as const) {
   for (const company of companies) {
    const input = { locale, title: 'Cuoco', company, location: 'Lugano', salaryMin: 60000, salaryMax: 80000 };
    const estimated = buildJobMetaDescription({ ...input, salarySource: 'estimated' });
    expect(estimated, locale).toContain('CHF');
    expect(estimated, locale).toContain(words[locale]);
    expect(estimated.length, estimated).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
    for (const salarySource of ['reported', undefined]) {
     expect(buildJobMetaDescription({ ...input, salarySource }), locale).not.toContain(words[locale]);
    }
   }
  }
 });
});
