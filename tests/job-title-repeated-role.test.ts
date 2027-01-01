// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { collapseRepeatedRole, stripTitleMarkup } from '../scripts/lib/job-title-normalization.mjs';
import { sanitizeJobTitleField } from '../scripts/assemble-jobs-dataset.mjs';
import { mergePreserveLocaleData } from '../scripts/lib/dedicated-crawler-common.mjs';

describe('stripTitleMarkup', () => {
  it.each([
    ['Infermiere/a 40-100%<br/>Medicina', 'Infermiere/a 40-100% Medicina'],
    ['Addetto/a alle vendite (m/f/d)<BR />TopShop', 'Addetto/a alle vendite (m/f/d) TopShop'],
    ['<strong>Cuoco</strong> 80%', 'Cuoco 80%'],
  ])('«%s» → «%s»', (raw, clean) => {
    expect(stripTitleMarkup(raw)).toBe(clean);
    expect(sanitizeJobTitleField(raw)).toBe(clean);
  });

  it.each(['Ingenieur < 3 Jahre', 'Lohn > 5000', 'Cuoco  80%', 'Bäcker <m/w/d>'])('leaves «%s» as published', (title) => {
    expect(stripTitleMarkup(title)).toBe(title);
  });
});

describe('collapseRepeatedRole', () => {
  it.each([
    ['Seller / Seller TopShop (m/f/d)', 'Verkäuferin / Verkäufer TopShop (w/m/d)', 'Seller TopShop (m/f/d)'],
    ['Vendeur / vendeur (h/f/d)', 'Verkäuferin / Verkäufer (w/m/d)', 'Vendeur (h/f/d)'],
    ['Medical Secretary, Medical Secretary', 'Arztsekretärin, Arztsekretär', 'Medical Secretary'],
    ['Finanzberater oder Finanzberater', 'conseillère financière ou conseiller financier', 'Finanzberater'],
    ['Specialista / Specialista informatica', 'Fachfrau / -mann Informatik', 'Specialista informatica'],
    ['Cuoco / Cuoco', 'Köchin / Koch', 'Cuoco'],
    ['Infirmière / infirmière HF', 'Ausbildung Pflegefachfrau / Pflegefachmann HF', 'Infirmière HF'],
    ['Lehrling Handel / Lehrling Handel Profil E', 'Apprentie employée de commerce / Apprenti employé de commerce voie E', 'Lehrling Handel Profil E'],
    ['Seller / Seller TopShop', 'Venditrice / Venditore TopShop', 'Seller TopShop'],
  ])('«%s» from «%s» → «%s»', (title, source, clean) => {
    expect(collapseRepeatedRole(title, source)).toBe(clean);
    expect(collapseRepeatedRole(clean, source)).toBe(clean);
  });

  it.each([
    ['Medico / medico senior', 'Arzt / Oberarzt'],
    ['Cook / Cook TopShop', 'Küchenchef / Küchenhilfe'],
    ['Consultant / Consultant sales', 'Berater / Beratungsstellenleiter Verkauf'],
    ['Avvocato / Avvocato - protezione giuridica', 'Juriste / Avocat - protection juridique'],
    ['Venditrice / Venditore TopShop', 'Verkäuferin / Verkäufer TopShop'],
    ['Cuoco / Cuocopizzaiolo', 'Köchin / Koch'],
    ['IT / IT Support', 'IT / IT-Support'],
  ])('leaves «%s» from «%s»', (title, source) => {
    expect(collapseRepeatedRole(title, source)).toBe(title);
  });
});

describe('mergePreserveLocaleData with HTML in the source title', () => {
  it('does not read the stored title without tags as a new title', () => {
    const texts = (value: string) => ({ it: `${value} it`, en: `${value} en`, de: value, fr: `${value} fr` });
    const base = {
      id: 'prova-1', url: 'https://example.test/stellen/1', slug: 'pflege-medizin', sourceLang: 'de', company: 'Prato Verde',
      slugByLocale: { it: 'cure-medicina', en: 'care-medicine', de: 'pflege-medizin', fr: 'soins-medecine' },
    };
    const [merged] = mergePreserveLocaleData(
      [{ ...base, title: 'Pflege 80% Medizin', titleByLocale: { it: 'Cure 80% Medicina', en: 'Care 80% Medicine', de: 'Pflege 80% Medizin', fr: 'Soins 80% Médecine' }, descriptionByLocale: texts('Text') }],
      [{ ...base, title: 'Pflege 80%<br/>Medizin', titleByLocale: { de: 'Pflege 80%<br/>Medizin' }, descriptionByLocale: { de: 'Text' } }],
      { retainMissingJobs: false },
    );
    expect(merged.title).toBe('Pflege 80% Medizin');
    expect(merged.titleByLocale).toMatchObject({ de: 'Pflege 80% Medizin', it: 'Cure 80% Medicina' });
    expect(merged.slugByLocale).toMatchObject({ de: 'pflege-medizin', it: 'cure-medicina' });
  });
});
