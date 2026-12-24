import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import deCalculator from '../services/locales/de-calculator';
import deFisco from '../services/locales/de-fisco';
import deGuide from '../services/locales/de-guide';
import deFaq from '../services/locales/de-ns-faq';
import dePayslip from '../services/locales/de-ns-payslip';
import deStats from '../services/locales/de-stats';
import enCalculator from '../services/locales/en-calculator';
import enFisco from '../services/locales/en-fisco';
import enGuide from '../services/locales/en-guide';
import enFaq from '../services/locales/en-ns-faq';
import enPayslip from '../services/locales/en-ns-payslip';
import enStats from '../services/locales/en-stats';
import frCalculator from '../services/locales/fr-calculator';
import frFisco from '../services/locales/fr-fisco';
import frGuide from '../services/locales/fr-guide';
import frFaq from '../services/locales/fr-ns-faq';
import frPayslip from '../services/locales/fr-ns-payslip';
import frStats from '../services/locales/fr-stats';
import itCalculator from '../services/locales/it-calculator';
import itFisco from '../services/locales/it-fisco';
import itGuide from '../services/locales/it-guide';
import itFaq from '../services/locales/it-ns-faq';
import itPayslip from '../services/locales/it-ns-payslip';
import itStats from '../services/locales/it-stats';

/**
 * The texts that only the app shows (they are not in the static HTML) used to
 * contradict the corrected pages on the same facts. Rules and sources: the
 * Italy-Switzerland Agreement of 23.12.2020, FTA FAQ on cross-border workers,
 * FOPH (health insurance of cross-border workers), canton Ticino (permits).
 */
const COPY: Record<string, Record<string, string>> = {
  it: { ...itCalculator, ...itFisco, ...itGuide, ...itFaq, ...itPayslip, ...itStats },
  en: { ...enCalculator, ...enFisco, ...enGuide, ...enFaq, ...enPayslip, ...enStats },
  de: { ...deCalculator, ...deFisco, ...deGuide, ...deFaq, ...dePayslip, ...deStats },
  fr: { ...frCalculator, ...frFisco, ...frGuide, ...frFaq, ...frPayslip, ...frStats },
};
const LOCALES = ['it', 'en', 'de', 'fr'] as const;

const ONLY_SWITZERLAND = /solo in Svizzera|only in Switzerland|nur in der Schweiz|uniquement en Suisse/;
const NOT_AUTOMATIC = /non è automatico|not automatic|nicht automatisch|n'est pas automatique/;
const CHF_300 = /300 (?:franchi|Franken|francs)|CHF 300/;

/** What each text must say, whatever the wording around it. */
const MUST_SAY: ReadonlyArray<{ keys: string[]; says: RegExp[] }> = [
  // Old cross-border workers: a window of dates, and no end date.
  {
    keys: ['permits.g.oldDefinition', 'payslip.faq.q2.a', 'fisco.landing.intro.p2'],
    says: [/31\.? (?:dicembre|December|Dezember|décembre) 2018/, /17\.? (?:luglio|July|Juli|juillet) 2023/],
  },
  { keys: ['fisco.landing.intro.p2', 'permits.g.taxImplications', 'permits.g.oldRegime'], says: [ONLY_SWITZERLAND] },
  { keys: ['fisco.landing.intro.p2', 'permits.g.newRegime', 'payslip.howto.step3.text'], says: [/80 ?%/] },
  // The G permit never renews itself.
  { keys: ['permits.g.renewal', 'permits.b.directAnswer', 'quiz.q.permits_01.explanation'], says: [NOT_AUTOMATIC] },
  // People who live in Italy: one deductible, one model, their own premium.
  { keys: ['faq.questions.health.a3', 'glossary.terms.franchigia_assicurativa.desc'], says: [CHF_300] },
  { keys: ['faq.questions.health.a6'], says: [/306\.90/, /509\.40/] },
  // The two groups are taxed with different tables, at different rates.
  { keys: ['calc.faq.a3', 'firstday.tax_sub1'], says: [/A, B, C [a-zà-ü]+ H/, /R, S, T [a-zà-ü]+ U/] },
  { keys: ['calc.faq.a3'], says: [/8[.,]4 ?%/, /6[.,]7 ?%/] },
  // IRPEF brackets in force for 2026 (art. 11 TUIR): 23% up to 28,000, 33% up to 50,000, 43% above.
  { keys: ['faq.questions.taxes.a8'], says: [/23 ?%/, /33 ?%/, /43 ?%/] },
];

/** Claims that were on the site and are false. */
const NEVER_SAY: ReadonlyArray<{ claim: RegExp; why: string }> = [
  {
    claim: /(?:vecchi\w* frontalier\w*|old cross-border|alte[rn]? Grenzgänger|anciens? frontaliers?)[^.]*(?:fino al|until|bis|jusqu'au) 31\.? (?:dicembre|December|Dezember|décembre) 2033/i,
    why: 'the old regime has no end date: 2033 only ends the compensation between the two States',
  },
  { claim: /70 ?%[^.]*(?:Svizzera|Switzerland|Schweiz|Suisse)/, why: 'new workers pay 80% in Switzerland; no rule mentions 70%' },
  { claim: /450[-–]550/, why: 'the Ticino premium is not the premium of people who live in Italy' },
  {
    claim: /cambiare lavoro liberamente|change jobs freely|Stellenwechsel in den ersten|changer d'emploi librement/i,
    why: 'changing employer is free, it only has to be announced',
  },
  { claim: /retribuzione convenzionale|conventional (?:salary|wage)|salaire conventionnel/i, why: 'NASpI is based on the Swiss salary (INPS)' },
  { claim: /senza interruzion[ei] in un cantone|without interruption in a border|ohne Unterbrechung in einem Grenz|sans interruption dans un canton/i, why: 'a break does not end the old status' },
  { claim: /cambio medio (?:annu|INPS)|annual average exchange|taux de change moyen/i, why: 'the exchange rate is that of the day of payment' },
  {
    // A label may still say «20 km», next to the list that decides.
    claim: /^(?!.*(?:elenc|\blist|liste\b|in parte|partly|teilweise|en partie)).*\b20[ -]?km/i,
    why: 'the official list decides, not the distance',
  },
];

const show = (text: string) => text.replace(/\s+/g, ' ').slice(0, 160);

describe.each(LOCALES)('fiscal facts in the app copy (%s)', (locale) => {
  const copy = COPY[locale];

  it.each(MUST_SAY.flatMap(({ keys, says }) => keys.map((key) => ({ key, says }))))('$key states the rule', ({ key, says }) => {
    expect(copy[key], key).toBeTruthy();
    for (const pattern of says) expect(copy[key]).toMatch(pattern);
  });

  it('repeats none of the false claims', () => {
    const found = Object.entries(copy).flatMap(([key, text]) =>
      NEVER_SAY.filter(({ claim }) => claim.test(text)).map(({ why }) => `${key}: «${show(text)}» — ${why}`),
    );
    expect(found).toEqual([]);
  });
});

describe('municipalities in the guide', () => {
  const source = readFileSync(resolve(__dirname, '../components/guide/FrontierGuide.tsx'), 'utf8');

  it('never derives the tax status of a worker from the distance to the border', () => {
    expect(source).not.toMatch(/getAgreementType|distanceKm\s*<=?\s*20/);
    // The field with the wrong status is gone: nothing may still read it.
    expect(source).not.toMatch(/municipality\.type\b/);
    expect(source).toContain("t('guide.listed')");
  });
});

describe('tables that quote a source', () => {
  it('names the source in the language of the page', () => {
    const source = readFileSync(resolve(__dirname, '../components/shared/AiExtractableTable.tsx'), 'utf8');
    expect(source).not.toMatch(/Fonte:/);
    expect(source).toContain("t('dataFreshness.source')");
  });
});
