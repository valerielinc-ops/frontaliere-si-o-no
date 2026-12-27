import { LPP_ENTRY_THRESHOLD_CHF, PENSION_PARAMETERS_YEAR } from '../services/pensionParameters';
/**
 * Every large CHF amount printed on the nursing / OSS / healthcare landings,
 * with the document, page and date it comes from. The copy interpolates these
 * values: a new amount is added here with its source, never typed into a
 * sentence (tests/nursing-landings-facts.test.ts enforces both).
 */

export type PayLocale = 'it' | 'en' | 'de' | 'fr';

export const PAY_SOURCES = {
  roca: {
    title: 'CCL ROCA, «Scala stipendi valida dal 1° gennaio 2025», Commissione paritetica case per anziani',
    url: 'https://www.gav-service.ch/contract/downloadfile?documentid=59670',
    date: '2024-12-20',
  },
  clinics: {
    title: 'CCL istituti ospedalieri privati TI, «Classificazioni e stipendi dal 1° gennaio 2023»',
    url: 'https://www.gav-service.ch/contract/downloadfile?documentid=55062',
    date: '2023-01-10',
  },
  lpp: {
    title: 'Consiglio federale, importi 2027 di AVS, previdenza professionale e pilastro 3a',
    url: 'https://www.admin.ch/de/newnsb/BqB41FVYi5FB',
    date: '2026-10-02',
  },
  premium: {
    title: 'UFSP, premi medi cantonali mensili 2026/2027, adulti da 26 anni',
    url: 'https://www.bag.admin.ch/dam/it/sd-web/J6IJ1GWn3TP9/kantonale%20monatliche%20mittlere%20Pr%C3%A4mie%20pro%20Altersklasse_PG2027.pdf',
    date: '2026-09-14',
  },
} as const;

export interface PayFigure {
  readonly chf: number;
  readonly source: keyof typeof PAY_SOURCES;
  /** Page of the PDF; absent for web pages. */
  readonly page?: number;
  /** Class and step, or the line of the document. */
  readonly ref: string;
}

const roca = (chf: number, page: number, ref: string): PayFigure => ({ chf, source: 'roca', page, ref });
const clinics = (chf: number, page: number, ref: string): PayFigure => ({ chf, source: 'clinics', page, ref });

/** Care homes under the CCL ROCA: annual salary, 13th month included. */
export const ROCA = {
  auxiliary: { min: roca(48_391, 1, 'classe 15, minimo'), max: roca(60_769, 1, 'classe 16, 10° aumento') },
  careAssistant: { min: roca(56_668, 1, 'classe 18, minimo'), max: roca(66_836, 1, 'classe 18, 10° aumento') },
  oss: { min: roca(59_198, 1, 'classe 19, minimo'), max: roca(80_686, 1, 'classe 22, 10° aumento') },
  pendingNurse: { min: roca(61_610, 1, 'classe 21, minimo') },
  nurse: { min: roca(66_841, 1, 'classe 23, minimo'), max: roca(93_503, 2, 'classe 25, 10° aumento') },
  physio: { min: roca(71_540, 2, 'classe 24, minimo'), max: roca(93_503, 2, 'classe 25, 10° aumento') },
  wardLead: { min: roca(80_321, 2, 'classe 27, minimo'), max: roca(109_795, 2, 'classe 29, 12° aumento') },
} as const;

/** Private hospitals: 2023 table, 13th month included, rounded to the franc. */
export const CLINICS = {
  nurse: { min: clinics(65_115, 4, 'classe 12A, aumento 1'), max: clinics(91_683, 4, 'classe 12A, aumento 15') },
  oss: { min: clinics(52_963, 6, 'classe 9A, aumento 1'), max: clinics(76_361, 6, 'classe 9A, aumento 15') },
  careAssistant: { min: clinics(55_539, 8, 'classe 6A, aumento 1'), max: clinics(65_501, 8, 'classe 6A, aumento 15') },
  therapist: { min: clinics(62_999, 5, 'classe 11, aumento 1'), max: clinics(86_518, 5, 'classe 11, aumento 15') },
} as const;

/** LPP entry threshold, annual salary from one employer. */
export const LPP_THRESHOLD: PayFigure = {
  chf: LPP_ENTRY_THRESHOLD_CHF,
  source: 'lpp',
  ref: `soglia d’entrata ${PENSION_PARAMETERS_YEAR}`,
};

/** Average adult premium in Ticino 2027, deductibles and models included. */
export const TICINO_PREMIUM_2027: PayFigure = { chf: 603.6, source: 'premium', page: 1, ref: 'TI, adulti, 2027' };

/**
 * Worked net-salary examples from services/calculationService.ts (2026 tariffs,
 * age 35, single, no children, CHF 350 health premium for the resident),
 * rounded to the hundred. The test recomputes them.
 */
export const NET_EXAMPLES = {
  nurse: { gross: 85_000, within20km: 51_100, over20km: 50_600, resident: 61_100 },
  oss: { gross: 60_000, within20km: 39_800, over20km: 39_500, resident: 44_300 },
} as const;

/** Gap between the first ROCA step of an auxiliary and of an OSS, to the thousand. */
export const AUXILIARY_TO_OSS_GAP = Math.round((ROCA.oss.min.chf - ROCA.auxiliary.min.chf) / 1000) * 1000;

const THOUSANDS: Record<PayLocale, string> = { it: '.', de: '.', en: ',', fr: '\u00A0' };

export function formatChf(value: number | PayFigure, locale: PayLocale): string {
  const chf = typeof value === 'number' ? value : value.chf;
  const [units, cents] = (Number.isInteger(chf) ? String(chf) : chf.toFixed(2)).split('.');
  const grouped = units.replace(/\B(?=(\d{3})+(?!\d))/g, THOUSANDS[locale]);
  return cents ? `${grouped}${locale === 'en' ? '.' : ','}${cents}` : grouped;
}
