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
  // Cifre senza fonte o superate: salario minimo ticinese, nidi, scuole private, posti auto.
  ['build-plugins/editorialContent.ts', /19[.,]75|1[.,]500.2[.,]500 ?(CHF|EUR)?\/M|15[., ]000.{1,8}35[., ]000|2[., ]500 (posti|spaces|Stell|places)/],
  ['build-plugins/staticPagesPlugin.ts', /80% delle assunzioni|1500.2500 CHF|1\.500-2\.200|15\.000 a 35\.000/],
  ['components/pages/SubscribePage.tsx', /migliaia di siti|thousands of sites|Tausende von Websites|milliers de sites/],
  // Tabella B è di chi è sposato con un solo reddito; gli assegni familiari contano per l'imposta.
  ['services/seo/seo-pages.ts', /B per single con figli|non soggetti a trattenute sociali e imposta alla fonte|circa 1 punto percentuale/],
  ['services/seo/faq-translations.ts', /B for singles with children|B fuer Alleinstehende mit|B pour les celibataires avec|not subject to social deductions and withholding tax|1-2 percentage points|1-2 Prozentpunkte|1 à 2 points/],
  // I 10.000 € sono una franchigia, non una deduzione.
  ['build-plugins/editorialContent.ts', /deduzione (italiana )?di 10\.000|Abzug von 10\.000|déduction de 10 000|€10,000 deduction/],
  ['services/seo/seo-pages.ts', /[Dd]eduzione (italiana )?(fino a |di )10\.000|La deduzione si applica al reddito qualificato/],
  // Il cambio del sito è di mercato (TwelveData), non della Banca nazionale.
  ['build-plugins/shared/salaryLandingShell.ts', /tasso BNS|SNB rate|SNB-Kurs|taux BNS|CHF\/EUR BNS/],
  ['build-plugins/staticPagesPlugin.ts', /Banca Nazionale Svizzera \(BNS\)|CET dalla BNS/],
  ['build-plugins/frSalaireNetLandingPlugin.ts', /officiel BNS/],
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

// L'Accordo è del 23.12.2020 (in vigore dal 2023, applicato dal 2024): né il 2024 né
// il 2026 sono il suo nome. «Nel 2026», «applicato dal 2024» restano corretti.
const YEAR_AS_AGREEMENT_NAME = new RegExp([
  '[Aa]ccordo(?: fiscale)?(?: frontalieri)? 202[3-6]\\b',
  '[Aa]bkommens? 202[3-6]\\b',
  '[Aa]ccord(?: fiscal)?(?: frontaliers)? 202[3-6]\\b',
  '[Aa]ccordo(?: fiscale)? (?:del )?(?:22|23)/12/2023',
  '\\b202[3-6] (?:[Nn]ew )?(?:[Cc]ross-[Bb]order (?:[Ww]orker |tax )?|[Bb]ilateral tax |[Ff]iscal |tax )?[Aa]greement\\b',
  '[Aa]greement(?: in)? 202[3-6]\\b',
  '(?:agreement|Abkommen|Accord|accord)[^.]{0,25}(?:of|vom|du) 23\\.? (?:December|Dezember|d[eé]cembre) 2023',
].join('|'));

describe('testi statici: l’Accordo non prende il nome di un anno sbagliato', () => {
  it.each([
    'build-plugins/editorialContent.ts',
    'build-plugins/staticPagesPlugin.ts',
    'build-plugins/sectionPagesPlugin.ts',
    'build-plugins/faqHubPlugin.ts',
    'build-plugins/salaryHubArticles.ts',
    'data/faq-hub/category-fisco.ts',
    'services/seo/faq-translations.ts',
    'services/seo/seo-pages.ts',
    'services/seo/seo-landing.ts',
  ])('%s', (rel) => {
    // Restano fuori le parole che la gente cerca (keywords) e i titoli degli
    // articoli del blog elencati così come sono pubblicati.
    const text = read(rel)
      .split('\n')
      .filter((line) => !/^\s*"?keywords"?\s*:|"@type": "ListItem"/.test(line))
      .join('\n');
    expect(text.match(new RegExp(YEAR_AS_AGREEMENT_NAME, 'g')) ?? []).toEqual([]);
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

  it('il salario minimo ticinese scritto nei testi è quello dei dati ufficiali, per i due anni', () => {
    const { cantons } = JSON.parse(read('data/seo/swiss-minimum-wage.json')) as {
      cantons: Array<{ id: string; hourlyMin: number; hourlyMax: number; previous: { hourlyMin: number; hourlyMax: number } }>;
    };
    const ti = cantons.find((canton) => canton.id === 'ti')!;
    const bounds = [ti.previous.hourlyMin, ti.previous.hourlyMax, ti.hourlyMin, ti.hourlyMax].map((value) => value.toFixed(2));
    const texts = ['it', 'en', 'de', 'fr'].map((locale) =>
      /'contracts\.keyDifferences\.ch5': '((?:[^'\\]|\\.)*)'/.exec(read(`services/locales/${locale}-core.ts`))![1]);
    const editorial = read('build-plugins/editorialContent.ts');
    for (const pattern of [/minimum wage provisions \(([^)]*)\)/, /Mindestlohnbestimmungen \(([^)]*)\)/, /salaire minimum \(([^)]*)\)/]) {
      texts.push(pattern.exec(editorial)![1]);
    }
    for (const text of texts) expect(text.match(/\d{2}\.\d{2}/g), text).toEqual(bounds);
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
