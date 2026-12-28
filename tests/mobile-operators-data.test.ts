import { describe, expect, it } from 'vitest';

import { MOBILE_OPERATORS, mobilePlansOn, type MobileOperator } from '../data/mobileOperators';
import {
  italianOperatorsInSwitzerland,
  mobilePlanAbroad,
  mobilePlanDate,
  mobilePlanPrice,
  mobilePlanTableHtml,
} from '../build-plugins/shared/mobilePlanTable';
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
    expect(mobilePlanAbroad({ ...plan('Very Mobile'), country: 'CH', roamingInItaly: { included: false, costPerDay: 2 } }, 'de')).toContain('CHF 2.00/Tag');
    expect(mobilePlanAbroad({ ...plan('Iliad'), roamingInSwitzerland: undefined }, 'it')).toBe('non indicato');
    expect(italianOperatorsInSwitzerland()).toHaveLength(6);
  });

  it('stops presenting an offer as current once its last day has passed', () => {
    const wingo = plan('Wingo Europe Go');
    expect(mobilePlanPrice(wingo, 'it', '2027-01-19')).toContain('offerta fino al 19 gennaio 2027');
    const after = mobilePlansOn('2027-01-20').find((operator) => operator.name === wingo.name)!;
    expect(mobilePlanPrice(after, 'it', '2027-01-20')).toBe('CHF 75.00');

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
    for (const [name, label] of [['Wingo Europe Go', 'Wingo Europe Go'], ['Migros Mobile Swiss Travel', 'Migros Mobile Swiss Travel'], ['Swisscom blue M', 'Swisscom blue Mobile M']] as const) {
      const operator = plan(name);
      expect(answers).toMatch(new RegExp(`${label} CHF ${operator.monthlyCost.toFixed(2).replace('.', '\\.')}[^.;]*con ${operator.roamingInItaly!.dataLimit} GB`));
    }
  });
});
