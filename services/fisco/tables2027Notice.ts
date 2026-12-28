import type { TicinoWithholdingTaxYear } from '../ticinoTariffYear';
import {
  WITHHOLDING_2027_COPY,
  withholdingRatesPath,
  type WithholdingTableLocale,
} from './officialWithholdingTaxTables';

const NOTICE = {
  it: {
    effective: 'Dal 1° gennaio 2027 valgono le tabelle 2027.',
    transition: 'Fino al 31 dicembre 2026 il calcolo parte dalle tabelle 2026. Dal 1° gennaio passa automaticamente al 2027.',
  },
  en: {
    effective: 'The 2027 tables apply from 1 January 2027.',
    transition: 'Until 31 December 2026 the calculator starts from the 2026 tables. From 1 January it switches to 2027.',
  },
  de: {
    effective: 'Ab 1. Januar 2027 gelten die Tabellen 2027.',
    transition: 'Bis 31. Dezember 2026 rechnet der Rechner mit den Tabellen 2026. Ab 1. Januar wechselt er automatisch zu 2027.',
  },
  fr: {
    effective: 'Les barèmes 2027 s’appliquent dès le 1er janvier 2027.',
    transition: 'Jusqu’au 31 décembre 2026, le calcul part des barèmes 2026. Dès le 1er janvier, il passe automatiquement à 2027.',
  },
} as const;

export function tables2027Notice(locale: WithholdingTableLocale, calculatorYear?: TicinoWithholdingTaxYear) {
  return {
    effective: NOTICE[locale].effective,
    transition: calculatorYear === 2026 ? NOTICE[locale].transition : undefined,
    href: withholdingRatesPath(2027, locale),
    label: WITHHOLDING_2027_COPY[locale].yearLink[2027],
  };
}
