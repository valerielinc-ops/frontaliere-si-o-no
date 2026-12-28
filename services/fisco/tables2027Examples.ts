import type { TicinoWithholdingTaxYear } from '../ticinoTariffYear';
import { ticinoTariffRateForMonthly } from '../withholdingTariffTi';
import {
  getOfficialWithholdingTaxTableGroups,
  type WithholdingTableLocale,
} from './officialWithholdingTaxTables';

export function formatWithholdingExampleRate(
  locale: WithholdingTableLocale,
  code: 'A0' | 'R0' | 'S2',
  monthly: number,
  year: TicinoWithholdingTaxYear,
) {
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(ticinoTariffRateForMonthly(code, monthly, year));
}

export function homepageTax2027Copy(locale: WithholdingTableLocale) {
  const r27 = formatWithholdingExampleRate(locale, 'R0', 6000, 2027);
  const r26 = formatWithholdingExampleRate(locale, 'R0', 6000, 2026);
  const a27 = formatWithholdingExampleRate(locale, 'A0', 6000, 2027);
  const a26 = formatWithholdingExampleRate(locale, 'A0', 6000, 2026);
  return {
    it: {
      title: 'Simulazione tasse nuovi frontalieri 2027',
      example: `Esempio per una persona sola senza figli con 6.000 CHF lordi al mese per 12 mesi. Un nuovo frontaliere paga alla fonte il ${r27} (nel 2026 il ${r26}), un vecchio frontaliere il ${a27} (nel 2026 il ${a26}).`,
      simulation: 'Simulazione tasse nuovi frontalieri',
    },
    en: {
      title: 'Tax simulation for new cross-border workers 2027',
      example: `Example for a single worker without children earning CHF 6,000 gross a month over 12 months. A new cross-border worker pays ${r27} at source (${r26} in 2026), an existing one ${a27} (${a26} in 2026).`,
      simulation: 'Tax simulation for new cross-border workers',
    },
    de: {
      title: 'Steuersimulation für neue Grenzgänger 2027',
      example: `Beispiel für eine ledige Person ohne Kinder mit CHF 6’000 brutto im Monat bei 12 Monatslöhnen. Neue Grenzgänger zahlen ${r27} Quellensteuer (2026: ${r26}), bisherige ${a27} (2026: ${a26}).`,
      simulation: 'Steuersimulation für neue Grenzgänger',
    },
    fr: {
      title: 'Simulation d’impôt pour les nouveaux frontaliers 2027',
      example: `Exemple pour une personne seule sans enfant qui gagne 6 000 CHF brut par mois sur 12 mois. Un nouveau frontalier paie ${r27} à la source (${r26} en 2026), un ancien ${a27} (${a26} en 2026).`,
      simulation: 'Simulation d’impôt pour les nouveaux frontaliers',
    },
  }[locale];
}

const S_2027 = getOfficialWithholdingTaxTableGroups(2027)
  .flatMap(group => group.tables)
  .find(table => table.code === 'S')!;

export function s2WithholdingComparison(locale: WithholdingTableLocale) {
  const copy = {
    it: {
      title: 'Come cambia la ritenuta con la tariffa S2',
      profile: 'Aliquote ticinesi per nuovi frontalieri coniugati, con coniuge senza attività lucrativa e due figli a carico. Gli esempi usano 12 mensilità.',
      gross: 'Lordo mensile in CHF',
    },
    en: {
      title: 'How withholding changes under tariff S2',
      profile: 'Ticino rates for married new cross-border workers whose spouse does not work and who have two dependent children. The examples use 12 monthly salaries.',
      gross: 'Monthly gross pay in CHF',
    },
    de: {
      title: 'So ändert sich die Quellensteuer im Tarif S2',
      profile: 'Tessiner Tarife für verheiratete neue Grenzgänger mit nicht erwerbstätigem Ehepartner und zwei unterhaltsberechtigten Kindern. Die Beispiele gehen von 12 Monatslöhnen aus.',
      gross: 'Monatsbrutto in CHF',
    },
    fr: {
      title: 'Comment évolue la retenue au barème S2',
      profile: 'Taux tessinois pour les nouveaux frontaliers mariés dont le conjoint n’exerce pas d’activité lucrative et qui ont deux enfants à charge. Les exemples reposent sur 12 mensualités.',
      gross: 'Brut mensuel en CHF',
    },
  }[locale];
  const monthlyFormat = new Intl.NumberFormat(locale);

  return {
    ...copy,
    source: { url: S_2027.url, label: S_2027.label[locale] },
    rows: [5000, 6000, 8000].map(monthly => ({
      monthly,
      gross: monthlyFormat.format(monthly),
      rate2026: formatWithholdingExampleRate(locale, 'S2', monthly, 2026),
      rate2027: formatWithholdingExampleRate(locale, 'S2', monthly, 2027),
    })),
  };
}
