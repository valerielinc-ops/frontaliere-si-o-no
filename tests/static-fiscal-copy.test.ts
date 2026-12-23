import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import { HOWTO_TRANSLATIONS } from '@/services/seo/howto-translations';
import { withholdingRateExamplesIt } from '../build-plugins/staticPagesPlugin';
import { ticinoTariffRateForMonthly } from '@/services/withholdingTariffTi';
import { findFiscalFactIssues } from '../scripts/ci/lib/fiscalFactRules.mjs';

// Cifre attese scritte per la tariffa 2026: la build dei test resta su quell'anno.
vi.mock('@/build-plugins/shared/buildTariffYear', () => ({ BUILD_TARIFF_YEAR: 2026 }));

const read = (rel: string) => readFileSync(rel, 'utf8');

/** Frasi pubblicate fino al 23.12.2026 e smentite dalle fonti, per superficie. */
const REMOVED: Array<[string, RegExp]> = [
  // Il permesso G non dipende dalla distanza e non si rinnova ogni anno (ALC, all. I art. 7).
  ['build-plugins/shared/companyHubFrontalierContext.ts', /entro 20 km dal confine|within 20 km of the border|20-km-Grenzzone|zone frontaère/],
  ['build-plugins/shared/jobBoardCommuterContext.ts', /rinnovata annualmente|renewed yearly|jährliche Verlängerung|renouvellement annuel/],
  // Il premio di chi abita in Italia non dipende dal comune o dal cantone di lavoro (UFSP).
  ['build-plugins/shared/jobBoardCommuterContext.ts', /comune ticinese di lavoro|Ticino work municipality|Tessiner Arbeitsgemeinde|commune tessinoise de travail/],
  // Tra il 25% e il 49,9% si resta in Svizzera con l'A1: non «si sposta» la previdenza.
  ['build-plugins/shared/jobPostingFaq.ts', /spostare la base previdenziale|shift your social-security base|Sozialversicherungsbasis|base de sécurité sociale peut basculer/],
  // Benefit dati per garantiti: la tredicesima non è imposta dalla legge.
  ['build-plugins/shared/companyHubFrontalierContext.ts', /13ª mensilità garantita|guaranteed 13th|garantierten 13\. Monatslohn|13e mois garanti/],
  ['services/seo/howto-translations.ts', /TDR|Credit Suisse|1 percentage point|1 Prozentpunkt|1 point de pourcentage/],
  ['services/seo/glossaryTermDefinitions.ts', /carico del salario coordinato|contribuzione sanitaria italiana/],
  ['build-plugins/staticPagesPlugin.ts', /fino al 24% per i redditi|post-17 luglio 2023|circa il 5-7 %|opzione e CMB|appartenenza religiosa|esperienza di migliaia/],
  ['build-plugins/editorialContent.ts', /celibi con figli|children, and religious affiliation|Kinderzahl und Konfession|enfants et de l\\'appartenance religieuse|experience of thousands|Erfahrung Tausender|expérience de milliers/],
];

describe('testi statici: le frasi smentite non tornano', () => {
  it.each(REMOVED)('%s non contiene %s', (rel, pattern) => {
    expect(read(rel)).not.toMatch(pattern);
  });

  it.each([
    'build-plugins/shared/companyHubFrontalierContext.ts',
    'build-plugins/shared/jobBoardCommuterContext.ts',
    'build-plugins/shared/jobPostingFaq.ts',
    'services/seo/glossaryTermDefinitions.ts',
    'components/shared/leadMagnetChecklists.ts',
  ])('%s passa le regole fiscali condivise', (rel) => {
    expect(findFiscalFactIssues(read(rel))).toEqual([]);
  });
});

describe('testi statici: la regola giusta c’è in ogni lingua', () => {
  it('l’annuncio con telelavoro dice i due limiti: 25% e 49,9%', () => {
    const faq = read('build-plugins/shared/jobPostingFaq.ts');
    for (const limit of ['tra il 25% e il 49,9%', 'between 25 % and 49.9 %', 'zwischen 25 % und 49,9 %', 'entre 25 % et 49,9 %']) {
      expect(faq).toContain(limit);
    }
  });

  it('il permesso G dura cinque anni con un contratto lungo', () => {
    const commuter = read('build-plugins/shared/jobBoardCommuterContext.ts');
    for (const text of ['dura cinque anni', 'lasts five years', 'gilt fünf Jahre', 'dure cinq ans']) expect(commuter).toContain(text);
  });

  it('gli esempi di aliquota della guida vengono dalla tariffa', () => {
    const text = withholdingRateExamplesIt();
    for (const [code, monthly] of [['A0', 4000], ['A0', 10000], ['R0', 4000], ['R0', 10000]] as const) {
      expect(text).toContain(`${(ticinoTariffRateForMonthly(code, monthly) * 100).toFixed(1).replace('.', ',')}%`);
    }
  });

  it('ogni HowTo tradotto ha gli stessi passi dell’italiano', () => {
    const pages = read('services/seo/seo-pages.ts');
    for (const [name, locales] of Object.entries(HOWTO_TRANSLATIONS)) {
      const at = pages.indexOf(`"name": "${name}"`);
      if (at < 0) continue;
      const block = pages.slice(at, pages.indexOf('schema.org', at) < 0 ? undefined : pages.indexOf('schema.org', at));
      const steps = block.match(/HowToStep"/g)?.length ?? 0;
      for (const locale of ['en', 'de', 'fr'] as const) expect(locales[locale].steps.length, `${name} ${locale}`).toBe(steps);
    }
  });
});
