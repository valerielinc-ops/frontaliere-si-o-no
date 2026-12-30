/**
 * Localized SERP metadata for the evergreen Guide pages.
 *
 * The static emitter and the SPA used to have two different fallbacks for
 * these routes: the emitter title-cased the translated slug, while the SPA
 * used a short navigation label. Both shapes dropped the page intent (and the
 * EN unemployment/car pages even shipped the slug-derived title in static
 * HTML). Keep the copy in one leaf module so the two renderers cannot drift.
 */

import { BORDER_MUNICIPALITY_COUNT } from '../../services/borderMunicipalityCount';

export type GuideSeoLocale = 'en' | 'de' | 'fr';

export type GuideSeoSection =
  | 'guide'
  | 'firstDay'
  | 'permits'
  | 'border'
  | 'unemployment'
  | 'carTransfer'
  | 'car-cost'
  | 'permit-compare'
  | 'border-map'
  | 'tassa-salute-frontalieri'
  | 'municipalities';

export interface GuideLocaleSeo {
  title: string;
  description: string;
  /** Heading of the page, when it differs from the title. */
  h1?: string;
}

const GUIDE_LOCALE_SEO: Record<GuideSeoLocale, Record<GuideSeoSection, GuideLocaleSeo>> = {
  en: {
    municipalities: {
      title: `${BORDER_MUNICIPALITY_COUNT} Italian Border Municipalities: Map and List`,
      description: `The ${BORDER_MUNICIPALITY_COUNT} Italian municipalities on the official border list, wholly or partly within 20 km of Switzerland: distance and nearest crossing.`,
    },
    'tassa-salute-frontalieri': {
      title: 'Italy’s Health Contribution for Cross-Border Workers',
      description: 'Italy’s health contribution for cross-border workers: from 2027 a fixed €30 to €150 a month set by the region. Who pays, who does not and from when.',
    },
    guide: {
      title: 'Complete Cross-Border Guide',
      description: 'Complete guide for cross-border workers: everything you need to know to work in Switzerland from Italy in 2027.',
    },
    firstDay: {
      title: 'First Day as Cross-border Worker Guide',
      description: 'First-day guide for new cross-border workers: a checklist of every step, from the G permit and AIRE registration to opening your Swiss bank account.',
    },
    permits: {
      title: 'Work Permits in Switzerland',
      description: 'Swiss work permits guide for cross-border workers: G permit, B permit, requirements, procedures and practical differences.',
    },
    border: {
      title: 'Chiasso Border Traffic & Wait Times',
      description: 'Chiasso border traffic: latest waits at Brogeda A2, Chiasso Strada and Ponte Chiasso, BAZG webcams and other Ticino crossings.',
    },
    unemployment: {
      title: 'Unemployment: Switzerland and Italy',
      description: 'Unemployment for cross-border workers in Switzerland: when the PD U1 form is needed, claiming Italian NASpI, 2026 amounts and next steps.',
    },
    carTransfer: {
      title: 'Transfer Your Car to Switzerland',
      description: 'Complete guide: customs, registration, Swiss plates, driving license exchange, and insurance',
    },
    'car-cost': {
      title: 'Car Cost Calculator',
      description: 'Compare annual car ownership costs between Italy and Switzerland: insurance, road tax, fuel, maintenance, customs clearance and plates.',
    },
    'permit-compare': {
      title: 'Permit G vs Permit B',
      description: 'Detailed comparison between living in Italy (Permit G) and moving to Switzerland (Permit B). Tax analysis, cost of living and quality of life.',
    },
    'border-map': {
      title: 'Italy-Switzerland Border Map',
      description: 'Interactive Italy-Switzerland border map: 9 Ticino crossings (Chiasso, Brogeda, Gaggiolo, Ponte Tresa) with latest waits and webcams.',
    },
  },
  de: {
    municipalities: {
      title: `${BORDER_MUNICIPALITY_COUNT} italienische Grenzgemeinden: Karte und Liste`,
      description: `Die ${BORDER_MUNICIPALITY_COUNT} italienischen Gemeinden der offiziellen Liste, ganz oder teilweise bis 20 km ab der Schweizer Grenze: Distanz und nächster Übergang.`,
    },
    'tassa-salute-frontalieri': {
      title: 'Italienische Gesundheitsabgabe für Grenzgänger',
      description: 'Italienische Gesundheitsabgabe für Grenzgänger: ab 2027 fest 30 bis 150 Euro im Monat, von der Region bestimmt. Wer zahlt und ab wann.',
    },
    guide: {
      title: 'Vollständiger Grenzgänger-Leitfaden',
      description: 'Kompletter Leitfaden für Grenzgänger: alles Wissenswerte zum Arbeiten in der Schweiz aus Italien im Jahr 2027.',
    },
    firstDay: {
      title: 'Leitfaden Erster Tag als Grenzgänger',
      description: 'Erster Tag als Grenzgänger: Checkliste zu G-Bewilligung, AIRE-Anmeldung und Schweizer Bankkonto.',
    },
    permits: {
      title: 'Arbeitsbewilligungen in der Schweiz',
      description: 'Arbeitsbewilligungen Schweiz für Grenzgänger: G-Bewilligung, B-Bewilligung, Anforderungen und praktische Unterschiede.',
    },
    border: {
      title: 'Grenzverkehr Chiasso & Wartezeiten',
      description: 'Verkehr am Zoll Chiasso: letzte Wartezeiten an Brogeda A2, Chiasso Strada und Ponte Chiasso, BAZG-Webcams und alternative Grenzübergänge im Tessin.',
    },
    unemployment: {
      title: 'Arbeitslosigkeit: Schweiz und Italien',
      description: 'Arbeitslosigkeit in der Schweiz für Grenzgänger: PD U1, NASpI in Italien, Beträge 2026 und nächste Schritte.',
    },
    carTransfer: {
      title: 'Auto in die Schweiz überführen',
      description: 'Komplette Anleitung: Zoll, Immatrikulation, Schweizer Kennzeichen, Führerscheinumtausch und Versicherung',
    },
    'car-cost': {
      title: 'Autokosten-Rechner',
      description: 'Vergleichen Sie Autokosten in Italien und der Schweiz: Versicherung, Steuer, Kraftstoff, Wartung, Verzollung und Kennzeichen.',
    },
    'permit-compare': {
      title: 'Bewilligung G vs B',
      description: 'Vergleich zwischen Leben in Italien (Bewilligung G) und Umzug in die Schweiz (Bewilligung B): Steuern, Lebenshaltungskosten und Lebensqualität.',
    },
    'border-map': {
      title: 'Grenzkarte Italien-Schweiz',
      description: 'Grenzkarte Italien-Schweiz mit 9 Tessiner Übergängen, letzten Wartezeiten und Webcams: Chiasso, Brogeda, Gaggiolo und Ponte Tresa.',
    },
  },
  fr: {
    municipalities: {
      title: `${BORDER_MUNICIPALITY_COUNT} communes frontalières italiennes : la liste`,
      description: `Les ${BORDER_MUNICIPALITY_COUNT} communes italiennes de la liste officielle, en tout ou partie à 20 km au plus de la Suisse : distance et douane la plus proche.`,
    },
    'tassa-salute-frontalieri': {
      title: 'Contribution santé italienne des frontaliers',
      description: 'Contribution santé italienne des frontaliers : dès 2027 un montant fixe de 30 à 150 euros par mois, décidé par la région. Qui paie et dès quand.',
    },
    guide: {
      title: 'Guide complet du frontalier',
      description: 'Guide complet pour frontaliers : tout ce qu\'il faut savoir pour travailler en Suisse depuis l\'Italie en 2027.',
    },
    firstDay: {
      title: 'Guide Premier Jour de Frontalier',
      description: 'Checklist du premier jour de frontalier : permis G, inscription AIRE et compte bancaire suisse.',
    },
    permits: {
      title: 'Permis de Travail en Suisse',
      description: 'Guide des permis de travail suisses pour frontaliers : permis G, permis B, exigences, procédures et différences pratiques.',
    },
    border: {
      title: 'Trafic frontière Chiasso & temps d’attente',
      description: 'Trafic à Chiasso : dernières attentes à Brogeda A2, Chiasso Strada et Ponte Chiasso, webcams BAZG et autres passages du Tessin.',
    },
    unemployment: {
      title: 'Chômage : Suisse et Italie',
      description: 'Chômage frontalier en Suisse : PD U1, NASpI en Italie, montants 2026 et démarches après licenciement.',
    },
    carTransfer: {
      title: 'Transférer sa voiture en Suisse',
      description: 'Guide complet : douane, immatriculation, plaques suisses, échange de permis et assurance',
    },
    'car-cost': {
      title: 'Calculateur Coût Auto',
      description: 'Comparez les coûts annuels de possession automobile entre l\'Italie et la Suisse : assurance, taxe, carburant, entretien, dédouanement et plaques.',
    },
    'permit-compare': {
      title: 'Permis G vs Permis B',
      description: 'Comparaison détaillée entre vivre en Italie (Permis G) et s\'installer en Suisse (Permis B). Analyse fiscale, coût de la vie et qualité de vie.',
    },
    'border-map': {
      title: 'Carte frontière Italie-Suisse',
      description: 'Carte de la frontière Italie-Suisse : 9 passages tessinois, dernières attentes et webcams à Chiasso, Brogeda, Gaggiolo et Ponte Tresa.',
    },
  },
};

/**
 * Headings of the pages. Where the H1 repeated the title word for word the
 * static page told them apart with a label («(cross-border guide)»).
 */
const GUIDE_LOCALE_H1: Partial<Record<GuideSeoSection, Record<GuideSeoLocale, string>>> = {
  guide: {
    en: 'Working in Switzerland and living in Italy: the guide',
    de: 'In der Schweiz arbeiten, in Italien wohnen: der Leitfaden',
    fr: 'Travailler en Suisse et vivre en Italie : le guide',
  },
  firstDay: {
    en: 'Your first day as a cross-border worker in 2026',
    de: 'Der erste Arbeitstag als Grenzgänger 2026',
    fr: 'Votre premier jour de frontalier en 2026',
  },
  permits: {
    en: 'Swiss work permits for cross-border workers',
    de: 'Schweizer Arbeitsbewilligungen für Grenzgänger',
    fr: 'Les permis de travail suisses pour les frontaliers',
  },
  unemployment: {
    en: 'Unemployment benefit for cross-border workers in 2026',
    de: 'Arbeitslosengeld für Grenzgänger 2026',
    fr: 'Le chômage des frontaliers en 2026',
  },
  carTransfer: {
    en: 'How to bring your car to Switzerland in 2026',
    de: 'So melden Sie Ihr Auto 2026 in die Schweiz um',
    fr: 'Comment transférer sa voiture en Suisse en 2026',
  },
  'car-cost': {
    en: 'What commuting by car costs in 2026',
    de: 'Was das Pendeln mit dem Auto 2026 kostet',
    fr: 'Ce que coûte le trajet en voiture en 2026',
  },
  'permit-compare': {
    en: 'G or B permit: the differences',
    de: 'Bewilligung G oder B: die Unterschiede',
    fr: 'Permis G ou B : les différences',
  },
  'border-map': {
    en: 'The Italian-Swiss border on a map',
    de: 'Die Grenze zwischen Italien und der Schweiz auf der Karte',
    fr: "La frontière entre l'Italie et la Suisse sur la carte",
  },
  municipalities: {
    en: 'Italian border municipalities: the full list',
    de: 'Die italienischen Grenzgemeinden: vollständige Liste',
    fr: 'La liste des communes italiennes de frontière',
  },
};

const GUIDE_SOURCE_PATH_TO_SECTION: Record<string, GuideSeoSection> = {
  '/guida-frontaliere/': 'guide',
  '/guida-frontaliere/primo-giorno-lavoro/': 'firstDay',
  '/guida-frontaliere/permessi-di-lavoro/': 'permits',
  '/guida-frontaliere/tempi-attesa-dogana/': 'border',
  '/guida-frontaliere/disoccupazione-transfrontaliera/': 'unemployment',
  '/guida-frontaliere/trasferire-auto-svizzera/': 'carTransfer',
  '/guida-frontaliere/costo-auto-pendolare/': 'car-cost',
  '/guida-frontaliere/confronta-permesso-g-vs-b/': 'permit-compare',
  '/guida-frontaliere/mappa-confine/': 'border-map',
  '/guida-frontaliere/tassa-salute-frontalieri/': 'tassa-salute-frontalieri',
  '/vivere-in-ticino/comuni-di-frontiera/': 'municipalities',
};

export function resolveGuideLocaleSeo(section: string, locale: string): GuideLocaleSeo | null {
  if (locale !== 'en' && locale !== 'de' && locale !== 'fr') return null;
  const seo = GUIDE_LOCALE_SEO[locale][section as GuideSeoSection];
  return seo ? { h1: GUIDE_LOCALE_H1[section as GuideSeoSection]?.[locale], ...seo } : null;
}

export function resolveGuideLocaleSeoByPath(sourcePath: string, locale: string): GuideLocaleSeo | null {
  const normalizedPath = sourcePath === '/' ? '/' : `${sourcePath.replace(/\/+$/, '')}/`;
  const section = GUIDE_SOURCE_PATH_TO_SECTION[normalizedPath];
  return section ? resolveGuideLocaleSeo(section, locale) : null;
}

export const GUIDE_LOCALE_SEO_SOURCE_PATHS = Object.freeze(Object.keys(GUIDE_SOURCE_PATH_TO_SECTION));
