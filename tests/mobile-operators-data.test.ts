import { describe, expect, it } from 'vitest';

import { FAQ_vitaQuotidiana } from '../data/faq-hub/category-vita-quotidiana';
import { MOBILE_OPERATORS, MOBILE_OPERATORS_CHECKED_ON, mobilePlansOn, type MobileOperator } from '../data/mobileOperators';
import {
  italianOperatorsInSwitzerland,
  mobilePlanAbroad,
  mobilePlanDate,
  mobilePlanPrice,
  mobilePlanTableHtml,
} from '../build-plugins/shared/mobilePlanTable';
import { FAQ_TRANSLATIONS } from '../services/seo/faq-translations';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const plan = (name: string): MobileOperator => {
  const found = MOBILE_OPERATORS.find((operator) => operator.name === name);
  if (!found) throw new Error(`missing plan ${name}`);
  return found;
};

describe('mobile operator comparison data', () => {
  it('keeps the promised count in the title and description aligned with the data', () => {
    const count = MOBILE_OPERATORS.length;
    const metadata = SEO_PAGES_METADATA.mobile;

    expect(metadata.title).toMatch(new RegExp(`^${count} `));
    expect(metadata.description).toContain(`${count} piani`);
    expect(metadata.ogDescription).toContain(`${count} piani`);
  });

  it('gives every plan an official source URL and a check date', () => {
    expect(MOBILE_OPERATORS).toHaveLength(17);
    for (const operator of MOBILE_OPERATORS) {
      expect(operator.sourceUrl).toMatch(/^https:\/\//);
      expect(operator.checkedOn).toMatch(/^\d{4}-\d{2}(?:-\d{2})?$/);
    }
  });

  it('serves one row per plan in every language, with both countries, date and source', () => {
    for (const locale of LOCALES) {
      const html = mobilePlanTableHtml(locale, '2026-12-28');
      expect(html.match(/<tr>/g)).toHaveLength(MOBILE_OPERATORS.length);
      expect(html.match(/<th /g)).toHaveLength(6);
      for (const operator of MOBILE_OPERATORS) {
        expect(html).toContain(`href="${operator.sourceUrl}"`);
        expect(html).toContain(mobilePlanDate(operator.checkedOn, locale));
      }
    }
  });

  it('says whether data abroad is included or paid, and never turns EU roaming into Swiss data', () => {
    expect(mobilePlanAbroad(plan('Fastweb Mobile'), 'it')).toBe('32 GB inclusi');
    expect(mobilePlanAbroad(plan('Iliad'), 'it')).toBe('5 GB a pagamento a parte (€ 4,99 al mese)');
    expect(mobilePlanAbroad(plan('Very Mobile'), 'it')).toBe('a pagamento a parte: 4,88 €/MB, 0,49 €/min');
    expect(mobilePlanAbroad(plan('Very Mobile'), 'en')).toContain('4.88 €/MB');
    expect(mobilePlanAbroad({ ...plan('Very Mobile'), country: 'CH', roamingInItaly: { included: false, costPerDay: 2, notes: '' } }, 'de')).toContain('CHF 2.00/Tag');
    expect(mobilePlanAbroad({ ...plan('Iliad'), roamingInSwitzerland: undefined }, 'it')).toBe('non indicato');
    expect(italianOperatorsInSwitzerland()).toHaveLength(6);
  });

  it('stops presenting an offer as current once its last day has passed', () => {
    const wingo = plan('Wingo Europe Go');
    expect(mobilePlanPrice(wingo, 'it', '2027-01-19')).toContain('offerta fino al 19 gennaio 2027');
    const after = mobilePlansOn('2027-01-20').find((operator) => operator.name === wingo.name)!;
    expect(mobilePlanPrice(after, 'it', '2027-01-20')).toBe('CHF 75.00');

    const salt = plan('Salt Swiss Max');
    expect(mobilePlanPrice(salt, 'it', '2027-01-04')).toBe('CHF 21.95 (offerta fino al 4 gennaio 2027; poi o fuori offerta CHF 73.95)');
    expect(mobilePlanPrice(salt, 'it', '2027-01-05')).toBe('CHF 73.95');

    const aldi = plan('Aldi Mobile CH Swiss Unlimited Extra');
    expect(mobilePlanPrice(aldi, 'it', '2027-01-01')).toContain('offerta scaduta il 31 dicembre 2026');
  });

  it('leads with the regular price of an ended offer, whoever calls it', () => {
    const ended = { ...plan('Very Mobile'), country: 'CH' as const, monthlyCost: 29.9, regularMonthlyCost: 86, offerEndsOn: '2026-12-27' };
    expect(mobilePlanPrice(ended, 'it', '2026-12-28')).toBe('CHF 86.00');
    expect(mobilePlanPrice(ended, 'it', '2026-12-27')).toMatch(/^CHF 29\.90 \(/);
  });

  it('answers the questions with the numbers of the list', () => {
    const answers = JSON.stringify(SEO_PAGES_METADATA.mobile);
    const euro = (value: number) => value.toFixed(2).replace('.', ',');
    const fastweb = plan('Fastweb Mobile');
    const spusu = plan('Spusu Oltreconfine');
    const iliad = plan('Iliad');
    expect(answers).toContain(`Fastweb Mobile Start include ${fastweb.roamingInSwitzerland!.dataLimit} GB utilizzabili in Svizzera a ${euro(fastweb.monthlyCost)} €`);
    expect(answers).toContain(`spusu Oltreconfine ${spusu.roamingInSwitzerland!.dataLimit} GB a ${euro(spusu.monthlyCost)} €`);
    expect(answers).toContain(`${iliad.roamingInSwitzerland!.dataLimit} GB in Svizzera a ${euro(iliad.roamingInSwitzerland!.monthlyFee!)} €`);
    const ho = plan('ho. Mobile');
    const vodafone = plan('Vodafone');
    const sunrise = plan('Sunrise Swiss Travel+');
    expect(answers).toContain(`ho. Mobile include ${euro(ho.roamingInSwitzerland!.dataLimit as number).replace(/0$/, '')} GB utilizzabili in Svizzera a ${euro(ho.monthlyCost)} €`);
    expect(answers).toContain(`Vodafone Start ${vodafone.roamingInSwitzerland!.dataLimit} GB a ${euro(vodafone.monthlyCost)} €`);
    expect(answers).toContain(`a ${euro(plan('TIM Mobile Digital').roamingInSwitzerland!.monthlyFee!)} € con TIM`);
    expect(answers).toContain(`Sunrise Swiss Travel+ CHF ${sunrise.monthlyCost.toFixed(2)} con ${sunrise.roamingInItaly!.dataLimit} GB`);
    for (const [name, label] of [['Wingo Europe Go', 'Wingo Europe Go'], ['Migros Mobile Swiss Travel', 'Migros Mobile Swiss Travel'], ['Swisscom blue M', 'Swisscom blue Mobile M']] as const) {
      const operator = plan(name);
      expect(answers).toMatch(new RegExp(`${label} CHF ${operator.monthlyCost.toFixed(2).replace('.', '\\.')}[^.;]*con ${operator.roamingInItaly!.dataLimit} GB`));
    }
  });

  it('names as cheapest the plan the list makes cheapest', () => {
    const cheapest = (country: 'IT' | 'CH', minGB: number) => MOBILE_OPERATORS
      .filter((operator) => operator.country === country && (operator.regularMonthlyCost === undefined || operator.name === 'Wingo Europe Go'))
      .filter((operator) => {
        const abroad = country === 'IT' ? operator.roamingInSwitzerland : operator.roamingInItaly;
        return abroad?.included === true && (abroad.dataLimit === 'illimitati' || Number(abroad.dataLimit) >= minGB);
      })
      .sort((a, b) => a.monthlyCost - b.monthlyCost)[0];
    const italian = cheapest('IT', 1);
    const swiss = cheapest('CH', 8);
    const question = 'Qual è il piano mobile più economico con dati oltreconfine?';
    for (const answer of [JSON.stringify(SEO_PAGES_METADATA.mobile), ...(['en', 'de', 'fr'] as const).map((locale) => FAQ_TRANSLATIONS[question][locale].a)]) {
      expect(answer).toMatch(new RegExp(`${italian.name} ?: ?(?:€${italian.monthlyCost}|${String(italian.monthlyCost).replace('.', ',')} €)`));
      expect(answer).toContain(`CHF ${swiss.monthlyCost.toFixed(2)}`);
      expect(answer).toContain(swiss.name);
    }
  });

  it('repeats the same allowances in the FAQ hub, in every language', () => {
    const entry = FAQ_vitaQuotidiana.find((item) => item.id === 'vita-quotidiana-telefono-internet-ticino')!;
    for (const locale of LOCALES) {
      const text = entry.answer[locale];
      const unit = locale === 'fr' ? 'Go' : 'GB';
      for (const name of ['ho. Mobile', 'Vodafone', 'Fastweb Mobile', 'Spusu Oltreconfine'] as const) {
        const gb = String(plan(name).roamingInSwitzerland!.dataLimit);
        expect(text, `${locale} ${name}`).toContain(`(${locale === 'en' ? gb : gb.replace('.', ',')} ${unit}`);
      }
      for (const name of ['Wingo Europe Go', 'Migros Mobile Swiss Travel', 'Sunrise Swiss Travel+'] as const) {
        expect(text).toContain(name);
        expect(text).toContain(`${plan(name).roamingInItaly!.dataLimit} ${unit}`);
      }
      expect(text).not.toMatch(/digitec/i);
    }
  });

  it('dates the comparison with its latest check', () => {
    expect(MOBILE_OPERATORS_CHECKED_ON >= '2027-01-02').toBe(true);
    for (const operator of MOBILE_OPERATORS) expect(operator.checkedOn <= MOBILE_OPERATORS_CHECKED_ON).toBe(true);
  });
});
