/**
 * Title, description and H1 of the static EN/DE/FR pages that have only an
 * Italian SEO entry. Build-time only: it reads the locale files, which the SPA
 * loads one language at a time.
 *
 * - tool and service pages: title and H1 from toolLocaleSeo.ts (shared with the
 *   SPA head), description from the section's own locale key;
 * - guides, landings and salary scenarios, which no SPA section describes: copy
 *   written here, by Italian source path.
 */

import deCore from '../../services/locales/de-core';
import enCore from '../../services/locales/en-core';
import frCore from '../../services/locales/fr-core';
import { SEO_SECTION_DESCRIPTION_KEY_MAP } from '../../services/seoSectionDescriptionKeys';
import {
  resolveToolLocaleSeo,
  TOOL_LOCALE_SEO_SOURCE_PATHS,
  toolSectionForSourcePath,
  type ToolSeoLocale,
} from './toolLocaleSeo';

export interface StaticLocaleSeo {
  /** Title without the brand suffix; callers apply buildTitleWithBrand. */
  title: string;
  description: string;
  h1: string;
}

type LocalizedSeo = Record<ToolSeoLocale, StaticLocaleSeo>;

const CORE: Record<ToolSeoLocale, Record<string, string>> = { en: enCore, de: deCore, fr: frCore };

const LANDING_LOCALE_SEO: Record<string, LocalizedSeo> = {
  '/compara-servizi/': {
    en: {
      title: 'Compare Services for Cross-Border Workers',
      h1: 'Compare exchange, banks, insurance and phone plans',
      description: 'Compare currency exchange, bank accounts, health insurance, phone plans and groceries if you work in Switzerland and live in Italy.',
    },
    de: {
      title: 'Vergleiche für Grenzgänger: Kurs, Bank, Krankenkasse',
      h1: 'Wechselkurs, Banken, Versicherung und Handy vergleichen',
      description: 'Wechselkurs, Bankkonten, Krankenversicherung, Handyabos und Einkauf vergleichen, wenn Sie in der Schweiz arbeiten und in Italien wohnen.',
    },
    fr: {
      title: 'Comparateurs pour frontaliers : change, banques, santé',
      h1: 'Comparer change, banques, assurance et mobile',
      description: "Comparez change, comptes bancaires, assurance maladie, forfaits mobiles et courses si vous travaillez en Suisse et vivez en Italie.",
    },
  },
  '/guida-frontaliere/guida-completa-lavoro-frontaliere-svizzera-2026/': {
    en: {
      title: 'Cross-Border Work in Switzerland: G Permit, Tax, Pay',
      h1: 'Complete guide to cross-border work in Switzerland in 2026',
      description: 'Guide to cross-border work between Italy and Switzerland: G permit, tax agreement, net pay, AVS and LPP, health insurance and tax returns.',
    },
    de: {
      title: 'Als Grenzgänger in der Schweiz: Bewilligung, Steuern',
      h1: 'Grenzgänger in der Schweiz 2026: der vollständige Leitfaden',
      description: 'Leitfaden zur Grenzgängerarbeit zwischen Italien und der Schweiz: Bewilligung G, Steuerabkommen, Nettolohn, AHV, BVG und Krankenkasse.',
    },
    fr: {
      title: 'Travail frontalier en Suisse : permis G, impôts, net',
      h1: 'Guide complet du travail frontalier en Suisse en 2026',
      description: "Guide du travail frontalier entre l'Italie et la Suisse : permis G, accord fiscal, salaire net, AVS et LPP, assurance maladie, déclaration.",
    },
  },
  '/guida-frontaliere/lamal-frontalieri/': {
    en: {
      title: 'LAMal for Cross-Border Workers: Premiums and Opt-Out',
      h1: 'LAMal or Italian SSN: premiums and right of option',
      description: 'LAMal for cross-border workers living in Italy: premiums, the right of option, the three-month deadline and the comparison with the Italian SSN.',
    },
    de: {
      title: 'KVG für Grenzgänger: Prämien und Optionsrecht',
      h1: 'KVG oder italienischer SSN: Prämien und Optionsrecht',
      description: 'Krankenversicherung für Grenzgänger mit Wohnsitz in Italien: KVG-Prämien, Optionsrecht, Frist von drei Monaten und Vergleich mit dem SSN.',
    },
    fr: {
      title: "LAMal des frontaliers : primes et droit d'option",
      h1: "LAMal ou SSN italien : primes et droit d'option",
      description: "LAMal pour les frontaliers résidant en Italie : primes, droit d'option, délai de trois mois et comparaison avec le SSN italien.",
    },
  },
  '/guida-tassazione-frontalieri-2026/': {
    en: {
      title: 'Cross-Border Worker Taxation: Switzerland and Italy',
      h1: 'How cross-border workers are taxed in 2026',
      description: 'How cross-border workers are taxed between Switzerland and Italy: the 2020 agreement, double taxation, Ticino rates, G and B permits.',
    },
    de: {
      title: 'Besteuerung der Grenzgänger: Schweiz und Italien',
      h1: 'So werden Grenzgänger 2026 besteuert',
      description: 'So werden Grenzgänger zwischen der Schweiz und Italien besteuert: Abkommen von 2020, Doppelbesteuerung, Tessiner Tarife, Bewilligung G und B.',
    },
    fr: {
      title: 'Imposition des frontaliers : Suisse et Italie',
      h1: 'Comment sont imposés les frontaliers en 2026',
      description: "L'imposition des frontaliers entre la Suisse et l'Italie : accord de 2020, double imposition, barèmes du Tessin, permis G et B.",
    },
  },
  '/tasse-e-pensione/nuova-legge-frontalieri-2026/': {
    en: {
      title: 'New Tax Agreement for Cross-Border Workers: Changes',
      h1: 'The new cross-border tax agreement explained',
      description: 'Tax rules for cross-border workers under the 2020 Italy–Switzerland agreement: who is new or old, worked examples and a checklist.',
    },
    de: {
      title: 'Neues Grenzgängerabkommen: was sich ändert',
      h1: 'Das neue Steuerabkommen für Grenzgänger erklärt',
      description: 'Steuerregeln für Grenzgänger nach dem Abkommen Italien–Schweiz von 2020: wer als neu oder alt gilt, Rechenbeispiele und Checkliste.',
    },
    fr: {
      title: 'Nouvel accord fiscal des frontaliers : ce qui change',
      h1: 'Le nouvel accord fiscal des frontaliers expliqué',
      description: "Règles fiscales des frontaliers selon l'accord Italie-Suisse de 2020 : qui est nouveau ou ancien, exemples chiffrés et liste de contrôle.",
    },
  },
  '/tasse-e-pensione/tasse-svizzere-frontalieri/': {
    en: {
      title: 'Swiss Taxes for Cross-Border Workers: Rates and Credit',
      h1: 'Swiss taxes 2026: withholding rates and tax credit',
      description: 'How Swiss withholding tax works for Italian cross-border workers: Ticino rates, the 2020 agreement, double taxation and the tax credit.',
    },
    de: {
      title: 'Schweizer Steuern für Grenzgänger: Tarife, Anrechnung',
      h1: 'Schweizer Steuern 2026: Quellensteuer und Anrechnung',
      description: 'So funktioniert die Schweizer Quellensteuer für italienische Grenzgänger: Tessiner Tarife, Abkommen von 2020 und Steueranrechnung.',
    },
    fr: {
      title: 'Impôts suisses des frontaliers : barèmes et crédit',
      h1: "Impôts suisses 2026 : barèmes à la source et crédit d'impôt",
      description: "L'impôt à la source suisse pour les frontaliers italiens : barèmes du Tessin, accord de 2020, double imposition et crédit d'impôt.",
    },
  },
  '/vita-in-ticino/oss-svizzera/': {
    en: {
      title: 'Healthcare Assistant (OSS) in Switzerland: Pay, Diploma',
      h1: 'Working in Ticino in 2026 as a healthcare assistant (OSS/ASSC)',
      description: 'OSS in Switzerland: the equivalent ASSC profession, salaries in Ticino, SRK diploma recognition, employers that hire and training.',
    },
    de: {
      title: 'OSS in der Schweiz: Lohn, Diplom und Stellen',
      h1: 'Als OSS (FaGe/ASSC) 2026 im Tessin arbeiten',
      description: 'Als OSS in der Schweiz arbeiten: der entsprechende Beruf FaGe (ASSC), Löhne im Tessin, SRK-Anerkennung, Arbeitgeber und Ausbildung.',
    },
    fr: {
      title: 'OSS en Suisse : salaires, diplôme et emplois',
      h1: 'Travailler comme OSS (ASSC) au Tessin en 2026',
      description: 'Travailler comme OSS en Suisse : le métier équivalent ASSC, les salaires au Tessin, la reconnaissance CRS, les employeurs et la formation.',
    },
  },
  '/vita-in-ticino/lavoro-a-lugano/': {
    en: {
      title: 'Working in Lugano: Jobs, Salaries and Commute',
      h1: 'Working in Lugano in 2026 as a cross-border worker',
      description: 'Work in Lugano for cross-border workers: the main sectors, median pay, companies that hire, permits and how to get there from Italy.',
    },
    de: {
      title: 'Arbeiten in Lugano: Stellen, Löhne und Anfahrt',
      h1: 'Arbeiten in Lugano 2026 als Grenzgänger',
      description: 'Arbeiten in Lugano als Grenzgänger: wichtigste Branchen, Medianlöhne, Firmen, die einstellen, Bewilligungen und Anfahrt aus Italien.',
    },
    fr: {
      title: 'Travailler à Lugano : emplois, salaires et trajet',
      h1: 'Travailler à Lugano en 2026 comme frontalier',
      description: "Travailler à Lugano comme frontalier : principaux secteurs, salaires médians, entreprises qui recrutent, permis et trajet depuis l'Italie.",
    },
  },
  // The year is the subject of this page, not a date to refresh.
  '/vita-in-ticino/ponti-2026-ticino/': {
    en: {
      title: 'Long Weekends 2026 in Ticino: Holiday Calendar',
      h1: 'Public holidays and long weekends 2026 in Ticino',
      description: 'The 15 public holidays of 2026 in Ticino, the long weekends you get with a few days of leave and the differences with the Italian calendar.',
    },
    de: {
      title: 'Brückentage 2026 im Tessin: Feiertagskalender',
      h1: 'Feiertage und Brückentage 2026 im Tessin',
      description: 'Die 15 Feiertage 2026 im Tessin, die langen Wochenenden mit wenigen Ferientagen und die Unterschiede zum italienischen Kalender.',
    },
    fr: {
      title: 'Ponts 2026 au Tessin : calendrier des jours fériés',
      h1: 'Jours fériés et ponts 2026 au Tessin',
      description: 'Les 15 jours fériés de 2026 au Tessin, les longs week-ends avec quelques jours de congé et les différences avec le calendrier italien.',
    },
  },
  '/statistiche/stipendi-svizzera-vs-italia/': {
    en: {
      title: 'Salaries in Switzerland vs Italy: What You Take Home',
      h1: 'Swiss and Italian salaries: the 2026 comparison',
      description: 'How to compare take-home pay and cost of living between Switzerland and Italy: taxes, contributions and Eurostat price levels.',
    },
    de: {
      title: 'Löhne in der Schweiz und in Italien: was netto bleibt',
      h1: 'Schweizer und italienische Löhne: Vergleich 2026',
      description: 'So vergleichen Sie Nettolohn und Lebenshaltungskosten zwischen der Schweiz und Italien: Steuern, Abzüge und Preisniveau laut Eurostat.',
    },
    fr: {
      title: 'Salaires en Suisse et en Italie : ce qui reste en net',
      h1: 'Salaires suisses et italiens : la comparaison 2026',
      description: "Comment comparer salaire net et coût de la vie entre la Suisse et l'Italie : impôts, cotisations et niveaux de prix Eurostat.",
    },
  },
  '/calcola-stipendio/nuovi-frontalieri-oltre-20-km/': {
    en: {
      title: 'Cross-Border Tax Over 20 km from the Border',
      h1: 'Living over 20 km from the border: which taxes apply',
      description: "What changes when your municipality is not on the agreement's list: Ticino withholding tax, Italian IRPEF, tax credit and net pay.",
    },
    de: {
      title: 'Über 20 km von der Grenze: Steuern für Grenzgänger',
      h1: 'Wohnort über 20 km von der Grenze: welche Steuern gelten',
      description: 'Was gilt, wenn Ihre Gemeinde nicht auf der Liste des Abkommens steht: Tessiner Quellensteuer, IRPEF, Steueranrechnung und Nettolohn.',
    },
    fr: {
      title: 'À plus de 20 km de la frontière : quels impôts',
      h1: 'Habiter à plus de 20 km de la frontière : les impôts dus',
      description: "Ce qui change si votre commune ne figure pas sur la liste de l'accord : impôt à la source du Tessin, IRPEF, crédit d'impôt et salaire net.",
    },
  },
  '/calcola-stipendio/lavoro-stagionale-vs-annuale-naspi-frontalieri/': {
    en: {
      title: 'Seasonal vs Full-Year Work with NASpI: Net Pay',
      h1: 'Seasonal or full-year work: what you earn with NASpI',
      description: "Compare a new cross-border worker's yearly net pay: 12 months of work or a seasonal job with NASpI, with or without a pension fund.",
    },
    de: {
      title: 'Saison- oder Jahresstelle mit NASpI: Nettolohn',
      h1: 'Saison- oder Jahresstelle: was mit NASpI netto bleibt',
      description: 'Jahresnetto eines neuen Grenzgängers im Vergleich: 12 Monate Arbeit oder Saisonstelle mit NASpI, mit oder ohne Pensionsfonds.',
    },
    fr: {
      title: 'Travail saisonnier ou annuel avec NASpI : le net',
      h1: 'Saisonnier ou annuel : ce que vous gagnez avec la NASpI',
      description: "Comparez le net annuel d'un nouveau frontalier : 12 mois de travail ou un emploi saisonnier avec NASpI, avec ou sans fonds de pension.",
    },
  },
};

type SalaryScenario = 'sposato-2-figli' | 'nuovo-frontaliere-2026' | 'vecchio-frontaliere' | 'residenza-oltre-20km' | 'residenza-entro-20km';

/** `[title tail, how the H1 and the description name the person]`. */
const SALARY_SCENARIO_COPY: Record<SalaryScenario, Record<ToolSeoLocale, readonly [string, string]>> = {
  'sposato-2-figli': {
    en: ['Married, 2 Children', 'married with two children'],
    de: ['verheiratet, 2 Kinder', 'verheiratet mit zwei Kindern'],
    fr: ['marié, 2 enfants', 'marié avec deux enfants'],
  },
  'nuovo-frontaliere-2026': {
    en: ['New Cross-Border Worker', 'as a new cross-border worker'],
    de: ['neuer Grenzgänger', 'als neuer Grenzgänger'],
    fr: ['nouveau frontalier', 'comme nouveau frontalier'],
  },
  'vecchio-frontaliere': {
    en: ['Old Cross-Border Worker', 'as an old cross-border worker'],
    de: ['alter Grenzgänger', 'als alter Grenzgänger'],
    fr: ['ancien frontalier', 'comme ancien frontalier'],
  },
  'residenza-oltre-20km': {
    en: ['Over 20 km from Border', 'living over 20 km from the border'],
    de: ['über 20 km von der Grenze', 'mit Wohnort über 20 km von der Grenze'],
    fr: ['à plus de 20 km', 'habitant à plus de 20 km de la frontière'],
  },
  'residenza-entro-20km': {
    en: ['Within 20 km of Border', 'living within 20 km of the border'],
    de: ['bis 20 km von der Grenze', 'mit Wohnort bis 20 km von der Grenze'],
    fr: ['à moins de 20 km', 'habitant à moins de 20 km de la frontière'],
  },
};

const SALARY_SCENARIO_PATH = new RegExp(
  `^/calcola-stipendio/stipendio-netto-(\\d+)-chf-(${Object.keys(SALARY_SCENARIO_COPY).join('|')})/$`,
);

function salaryScenarioSeo(sourcePath: string, locale: ToolSeoLocale): StaticLocaleSeo | null {
  const match = SALARY_SCENARIO_PATH.exec(sourcePath);
  if (!match) return null;
  const amount = `CHF ${match[1].replace(/\B(?=(\d{3})+$)/g, locale === 'en' ? ',' : "'")}`;
  const [tail, person] = SALARY_SCENARIO_COPY[match[2] as SalaryScenario][locale];
  return {
    en: {
      title: `Net Salary on ${amount}: ${tail}`,
      h1: `${amount} gross in Ticino: net pay ${person}`,
      description: `Net pay on ${amount} a year in Ticino ${person}: social contributions, withholding tax, IRPEF and the amount in euros.`,
    },
    de: {
      title: `Nettolohn bei ${amount}: ${tail}`,
      h1: `${amount} brutto im Tessin: Nettolohn ${person}`,
      description: `Nettolohn bei ${amount} im Jahr im Tessin ${person}: Sozialabzüge, Quellensteuer, italienische IRPEF und Betrag in Euro.`,
    },
    fr: {
      title: `Salaire net sur ${amount} : ${tail}`,
      h1: `${amount} bruts au Tessin : salaire net ${person}`,
      description: `Salaire net sur ${amount} par an au Tessin ${person} : cotisations, impôt à la source, IRPEF et montant en euros.`,
    },
  }[locale];
}

export function resolveStaticLocaleSeo(italianPath: string, locale: string): StaticLocaleSeo | null {
  if (locale !== 'en' && locale !== 'de' && locale !== 'fr') return null;
  const sourcePath = `${italianPath.replace(/\/+$/, '')}/`;
  const landing = LANDING_LOCALE_SEO[sourcePath]?.[locale] ?? salaryScenarioSeo(sourcePath, locale);
  if (landing) return landing;

  const section = toolSectionForSourcePath(sourcePath);
  const tool = section && resolveToolLocaleSeo(section, locale);
  if (!section || !tool) return null;
  const description = tool.description ?? CORE[locale][SEO_SECTION_DESCRIPTION_KEY_MAP[section]];
  return description ? { title: tool.title, h1: tool.h1, description } : null;
}

export const STATIC_LOCALE_SEO_SOURCE_PATHS: readonly string[] = Object.freeze([
  ...TOOL_LOCALE_SEO_SOURCE_PATHS,
  ...Object.keys(LANDING_LOCALE_SEO),
]);
