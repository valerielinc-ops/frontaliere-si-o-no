/**
 * Localized SERP metadata for the Tax & Pension family and the salary
 * calculator that feeds it.
 *
 * The Italian SEO registry is the source of the localized routes, but the
 * static emitter receives the Italian source path while rendering each
 * translated URL. Without an explicit family map those variants fall through
 * to the slug-derived title and generic description. Keep this copy in a
 * leaf module shared by the SSG and the SPA so the two heads cannot drift.
 */

import { WITHHOLDING_2027_COPY } from '../../services/fisco/officialWithholdingTaxTables';
import { PENSION_PARAMETERS_YEAR } from '../../services/pensionParameters';

export type FiscoSeoLocale = 'en' | 'de' | 'fr';

export type FiscoSeoSection =
  | 'calcolatore'
  | 'fisco'
  | 'tax-return'
  | 'tax-return-italia'
  | 'tax-return-svizzera'
  | 'calendar'
  | 'holidays'
  | 'ristorni'
  | 'pension'
  | 'pillar3'
  | 'quiz'
  | 'taxCredit'
  | 'withholdingRates'
  | 'withholdingRates2027'
  | 'newFrontierTaxSim';

export interface FiscoLocaleSeo {
  /** Title without the brand suffix; callers apply buildTitleWithBrand. */
  title: string;
  description: string;
  /** Heading of the page, when it differs from the title. */
  h1?: string;
}

const FISCO_LOCALE_SEO: Record<FiscoSeoLocale, Record<FiscoSeoSection, FiscoLocaleSeo>> = {
  en: {
    // The year is added by the callers (`withHeadlineYear`). The headings are the
    // ones the SPA shows (`seoContent.calculatorIndex.title`).
    calcolatore: {
      title: 'Net Salary Calculator Switzerland',
      description: 'Estimate your cross-border net pay in Switzerland: tax at source, AVS, LPP and Italian tax. The 10,000-euro exemption has legal requirements.',
      h1: 'Net salary simulator for cross-border workers',
    },
    withholdingRates2027: WITHHOLDING_2027_COPY.en,
    fisco: {
      title: 'Taxes & Pension for Cross-Border Workers',
      description: 'Tax section for cross-border workers: withholding tax, IRPEF, the agreement applied since 2024, tax simulator and pension planning.',
    },
    'tax-return': {
      title: 'Tax Return Guide',
      description: 'Tax return guide for cross-border workers: IRPEF, tax credit, Form CE and filing deadlines.',
    },
    'tax-return-italia': {
      title: 'Italian Tax Return',
      description: 'Italian tax return for cross-border workers: Form 730, Redditi PF, the 10,000-euro exemption, foreign tax credit and filing deadlines.',
    },
    'tax-return-svizzera': {
      title: 'Swiss Tax Return Guide',
      description: 'Tax at source for cross-border workers: who can ask for a recalculation in Ticino by 31 March, which payments count and when it is really worth it.',
    },
    calendar: {
      title: 'Tax Deadline Calendar 2026 and 2027',
      description: 'Cross-border workers\' tax deadlines for 2026 and 2027: tax at source, IRPEF, Form 730 and Redditi, AVS. With required documents and late penalties.',
    },
    holidays: {
      title: 'Ticino Public Holidays 2026',
      description: 'Ticino public holidays 2026: official and optional dates, bridge days, Easter, Ascension, Corpus Christi; Italy comparison for cross-border workers.',
    },
    ristorni: {
      title: 'Swiss Tax Rebates for Italy',
      description: 'How the compensation (ristorni) paid to Italy works: 40% of the tax of old cross-border workers up to tax year 2033, with an estimate.',
    },
    pension: {
      title: 'Cross-Border Pension Planner',
      description: 'AVS/LPP pension simulator for cross-border workers: calculate your Swiss pension, INPS coordination and retirement strategies.',
    },
    pillar3: {
      title: '3rd Pillar Simulator',
      description: `Pillar 3a for cross-border workers: ${PENSION_PARAMETERS_YEAR} limits, when payments can be deducted (not automatically) and retirement savings.`,
    },
    quiz: {
      title: 'Cross-Border Tax Quiz',
      description: 'Weekly Switzerland-Italy tax quiz: test your knowledge of taxes, deductions, permits and cross-border worker rules.',
    },
    taxCredit: {
      title: 'Tax Credit for Double Taxation',
      description: 'Calculate your tax credit to avoid Switzerland-Italy double taxation and understand foreign-tax relief for your cross-border return.',
    },
    withholdingRates: {
      title: 'Official Ticino Withholding Tax Tables 2026',
      description: 'Official Ticino withholding tax PDFs for 2026: A/B/C/H and R/S/T/U for new cross-border workers. Simulator examples are estimates.',
    },
    newFrontierTaxSim: {
      title: 'Tax Simulation for New Cross-Border Workers',
      description: 'Calculate Ticino withholding tax, Italian IRPEF with the EUR 10,000 allowance, tax credit and net salary for new cross-border workers.',
    },
  },
  de: {
    calcolatore: {
      title: 'Nettolohn berechnen Schweiz',
      description: 'Nettolohn als Grenzgänger berechnen: Quellensteuer, AHV, BVG und italienische Steuern. Der Freibetrag von 10.000 Euro hat Voraussetzungen.',
      h1: 'Nettolohn-Simulator für Grenzgänger',
    },
    withholdingRates2027: WITHHOLDING_2027_COPY.de,
    fisco: {
      title: 'Steuern & Vorsorge für Grenzgänger',
      description: 'Steuerbereich für Grenzgänger: Quellensteuer, IRPEF, das seit 2024 angewendete Abkommen, Steuerrechner und Vorsorgeplanung.',
    },
    'tax-return': {
      title: 'Leitfaden zur Steuererklärung',
      description: 'Steuererklärung für Grenzgänger: IRPEF, Steuergutschrift, Formulare und Fristen.',
    },
    'tax-return-italia': {
      title: 'Steuererklärung in Italien',
      description: 'Italienische Steuererklärung für Grenzgänger: Formular 730, Redditi PF, 10.000-Euro-Freibetrag, ausländische Steuern und Fristen.',
    },
    'tax-return-svizzera': {
      title: 'Schweizer Steuererklärung',
      description: 'Quellensteuer der Grenzgänger: wer im Tessin bis zum 31. März eine Neuberechnung verlangen kann, welche Einzahlungen zählen und wann es sich lohnt.',
    },
    calendar: {
      title: 'Steuerterminkalender 2026 und 2027',
      description: 'Steuertermine der Grenzgänger 2026 und 2027: Quellensteuer, IRPEF, Formular 730 und Redditi, AHV. Mit nötigen Dokumenten und Strafen bei Verspätung.',
    },
    holidays: {
      title: 'Feiertage Tessin 2026',
      description: 'Feiertage im Kanton Tessin für Grenzgänger: offizielle und fakultative Feiertage, Brückentage und Vergleich mit Italien.',
    },
    ristorni: {
      title: 'Steuerrückerstattungen für Italien',
      description: 'So funktioniert der Ausgleich (Ristorni) an Italien: 40 % der Steuer alter Grenzgänger bis zum Steuerjahr 2033, mit Schätzung.',
    },
    pension: {
      title: 'Grenzgänger-Rentenplaner',
      description: 'AHV/BVG-Rentenrechner für Grenzgänger: Berechnen Sie Ihre Schweizer Rente, INPS-Koordination und Vorsorgestrategien.',
    },
    pillar3: {
      title: 'Simulator für die 3. Säule',
      description: `Säule 3a für Grenzgänger: Grenzen ${PENSION_PARAMETERS_YEAR}, wann ein Abzug möglich ist (nicht automatisch) und Vorsorgesparen.`,
    },
    quiz: {
      title: 'Steuerquiz für Grenzgänger',
      description: 'Wöchentliches Quiz zur grenzüberschreitenden Besteuerung Schweiz-Italien: teste dein Wissen über Steuern, Abzüge, Bewilligungen und Grenzgängerregeln.',
    },
    taxCredit: {
      title: 'Steuergutschrift bei Doppelbesteuerung',
      description: 'Berechnen Sie die Steuergutschrift zur Vermeidung der Schweiz-Italien-Doppelbesteuerung und verstehen Sie die Entlastung für Ihre Steuererklärung.',
    },
    withholdingRates: {
      title: 'Quellensteuer Tessin 2026',
      description: 'Offizielle Tessiner Quellensteuer-PDFs 2026: A/B/C/H und R/S/T/U für neue Grenzgänger. Die Rechnerbeispiele sind Schätzungen.',
    },
    newFrontierTaxSim: {
      title: 'Steuerberechnung für neue Grenzgänger',
      description: 'Tessiner Quellensteuer, italienische IRPEF mit EUR 10.000 Freibetrag, Steuergutschrift und Nettolohn für neue Grenzgänger berechnen.',
    },
  },
  fr: {
    calcolatore: {
      title: 'Calcul du salaire net en Suisse',
      description: "Estimez votre salaire net de frontalier : impôt à la source, AVS, LPP et impôt italien. La franchise de 10 000 euros dépend des conditions légales.",
      h1: 'Simulateur de salaire net pour frontaliers',
    },
    withholdingRates2027: WITHHOLDING_2027_COPY.fr,
    fisco: {
      title: 'Impôts & Prévoyance pour Frontaliers',
      description: "Section fiscale pour frontaliers : impôt à la source, IRPEF, l'accord appliqué depuis 2024, simulateur et planification retraite.",
    },
    'tax-return': {
      title: 'Guide de la déclaration fiscale',
      description: "Guide déclaration d'impôts pour frontaliers : IRPEF, crédit d'impôt, formulaires et échéances fiscales.",
    },
    'tax-return-italia': {
      title: 'Déclaration de revenus en Italie',
      description: "Déclaration de revenus en Italie pour frontaliers : modèle 730 et Redditi PF, franchise de 10 000 euros, crédit d'impôt et échéances fiscales.",
    },
    'tax-return-svizzera': {
      title: 'Déclaration fiscale suisse',
      description: "Impôt à la source des frontaliers : qui peut demander un nouveau calcul au Tessin d'ici le 31 mars, quels versements comptent et quand c'est utile.",
    },
    calendar: {
      title: 'Échéances fiscales 2026 et 2027',
      description: 'Échéances fiscales des frontaliers en 2026 et 2027 : impôt à la source, IRPEF, modèle 730 et Redditi, AVS. Documents requis et pénalités de retard.',
    },
    holidays: {
      title: 'Jours fériés du Tessin 2026',
      description: 'Jours fériés du Tessin 2026 pour frontaliers : jours officiels et facultatifs, ponts, Pâques et comparaison avec les jours fériés italiens.',
    },
    ristorni: {
      title: 'Rétrocessions fiscales aux communes',
      description: "La compensation (ristorni) versée à l'Italie : 40 % de l'impôt des anciens frontaliers jusqu'à l'année fiscale 2033, avec estimation.",
    },
    pension: {
      title: 'Planificateur de Retraite Frontalier',
      description: 'Simulateur retraite AVS/LPP pour frontaliers : calculez votre rente suisse, coordination INPS et stratégies de prévoyance.',
    },
    pillar3: {
      title: 'Simulateur du 3e pilier',
      description: `3e pilier pour frontaliers : limites ${PENSION_PARAMETERS_YEAR}, quand un versement est déductible (pas automatiquement) et épargne retraite.`,
    },
    quiz: {
      title: 'Quiz fiscal pour frontaliers',
      description: 'Quiz hebdomadaire sur la fiscalité Suisse-Italie : testez vos connaissances sur impôts, déductions, permis et règles des frontaliers.',
    },
    taxCredit: {
      title: "Crédit d'impôt pour double imposition",
      description: "Calculez le crédit d'impôt pour éviter la double imposition Suisse-Italie et comprendre l'allègement de votre déclaration fiscale.",
    },
    withholdingRates: {
      title: 'Barèmes officiels impôt à la source Tessin 2026',
      description: 'PDF officiels 2026 des barèmes tessinois A/B/C/H et R/S/T/U pour les nouveaux frontaliers. Les exemples du simulateur sont des estimations.',
    },
    newFrontierTaxSim: {
      title: 'Simulation fiscale pour nouveaux frontaliers',
      description: "Impôt à la source du Tessin, IRPEF avec franchise de 10 000 EUR, crédit d'impôt et salaire net des nouveaux frontaliers.",
    },
  },
};

/**
 * Headings of the pages. Where the H1 repeated the title word for word the
 * static page told them apart with a label («(cross-border guide)»).
 * The yearly pages write «2026» where the sentence wants the year: `withHeadlineYear`
 * turns it into the current one, and appends it only where it is missing.
 */
const FISCO_LOCALE_H1: Partial<Record<FiscoSeoSection, Record<FiscoSeoLocale, string>>> = {
  fisco: {
    en: 'Cross-border workers: tax and pension in 2026',
    de: 'Grenzgänger: Steuern und Vorsorge 2026',
    fr: 'Frontaliers : impôts et prévoyance en 2026',
  },
  'tax-return': {
    en: 'How to file your tax return as a cross-border worker',
    de: 'Steuererklärung als Grenzgänger: so geht es',
    fr: 'Comment faire sa déclaration quand on est frontalier',
  },
  'tax-return-italia': {
    en: 'Filing your tax return in Italy as a cross-border worker',
    de: 'Die italienische Steuererklärung für Grenzgänger',
    fr: 'La déclaration italienne des frontaliers',
  },
  'tax-return-svizzera': {
    en: 'Filing a tax return in Switzerland as a cross-border worker',
    de: 'Die Schweizer Steuererklärung für Grenzgänger',
    fr: 'La déclaration suisse des frontaliers',
  },
  calendar: {
    en: 'Tax deadlines 2026 and 2027 for cross-border workers',
    de: 'Steuertermine 2026 und 2027 für Grenzgänger',
    fr: 'Les échéances fiscales 2026 et 2027 des frontaliers',
  },
  holidays: {
    en: 'Public holidays in Ticino',
    de: 'Feiertage im Kanton Tessin',
    fr: 'Les jours fériés au Tessin',
  },
  ristorni: {
    en: 'Cross-border tax transfers to Italian municipalities in 2026',
    de: 'Steuerausgleich 2026 an italienische Grenzgemeinden',
    fr: 'Ristournes fiscales 2026 aux communes italiennes de frontière',
  },
  pension: {
    en: 'Plan your pension as a cross-border worker',
    de: 'Altersvorsorge für Grenzgänger planen',
    fr: 'Préparer sa retraite de frontalier',
  },
  pillar3: {
    en: 'Third pillar: simulate savings and tax effect',
    de: 'Dritte Säule: Sparen und Steuereffekt simulieren',
    fr: "Troisième pilier : simuler l'épargne et l'effet fiscal",
  },
  quiz: {
    en: 'Quiz on the 2026 tax rules for cross-border workers',
    de: 'Quiz zu den Steuerregeln 2026 für Grenzgänger',
    fr: 'Quiz sur les règles fiscales 2026 des frontaliers',
  },
  taxCredit: {
    en: 'Tax credit calculator 2026 for cross-border workers',
    de: 'Steueranrechnung 2026 für Grenzgänger berechnen',
    fr: "Calculateur 2026 du crédit d'impôt des frontaliers",
  },
  withholdingRates: {
    en: 'Withholding tax in Ticino: official 2026 tables',
    de: 'Quellensteuer im Tessin: offizielle Tabellen 2026',
    fr: 'Impôt à la source au Tessin : barèmes officiels 2026',
  },
  withholdingRates2027: {
    en: 'Withholding tax in Ticino: official 2027 tables',
    de: 'Quellensteuer im Tessin: offizielle Tabellen 2027',
    fr: 'Impôt à la source au Tessin : barèmes officiels 2027',
  },
  newFrontierTaxSim: {
    en: 'Tax and net pay in 2026 for new cross-border workers',
    de: 'Steuern und Nettolohn 2026 für neue Grenzgänger',
    fr: 'Impôts et salaire net 2026 des nouveaux frontaliers',
  },
};

const FISCO_SOURCE_PATH_TO_SECTION: Record<string, FiscoSeoSection> = {
  '/calcola-stipendio/': 'calcolatore',
  '/tasse-e-pensione/': 'fisco',
  '/tasse-e-pensione/dichiarazione-redditi/': 'tax-return',
  '/tasse-e-pensione/dichiarazione-redditi-italia/': 'tax-return-italia',
  '/tasse-e-pensione/dichiarazione-redditi-svizzera/': 'tax-return-svizzera',
  '/tasse-e-pensione/scadenze-fiscali/': 'calendar',
  '/tasse-e-pensione/festivita-ticino/': 'holidays',
  '/tasse-e-pensione/ristorni-fiscali/': 'ristorni',
  '/tasse-e-pensione/calcola-previdenza/': 'pension',
  '/tasse-e-pensione/simula-terzo-pilastro/': 'pillar3',
  '/tasse-e-pensione/quiz-fiscale/': 'quiz',
  '/tasse-e-pensione/credito-imposta/': 'taxCredit',
  '/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2027/': 'withholdingRates2027',
  '/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2026/': 'withholdingRates',
  '/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/': 'newFrontierTaxSim',
};

export function resolveFiscoLocaleSeo(section: string, locale: string): FiscoLocaleSeo | null {
  if (locale !== 'en' && locale !== 'de' && locale !== 'fr') return null;
  const seo = FISCO_LOCALE_SEO[locale][section as FiscoSeoSection];
  return seo ? { h1: FISCO_LOCALE_H1[section as FiscoSeoSection]?.[locale], ...seo } : null;
}

export function resolveFiscoLocaleSeoByPath(sourcePath: string, locale: string): FiscoLocaleSeo | null {
  const normalizedPath = sourcePath === '/' ? '/' : `${sourcePath.replace(/\/+$/, '')}/`;
  const section = FISCO_SOURCE_PATH_TO_SECTION[normalizedPath];
  return section ? resolveFiscoLocaleSeo(section, locale) : null;
}

export const FISCO_LOCALE_SEO_SOURCE_PATHS = Object.freeze(Object.keys(FISCO_SOURCE_PATH_TO_SECTION));
