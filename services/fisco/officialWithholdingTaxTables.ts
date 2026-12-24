import { SLUG_TABLES } from '../routeSlugs.data';

export type WithholdingTableLocale = 'it' | 'en' | 'de' | 'fr';
type WithholdingTableCode = 'A' | 'B' | 'C' | 'H' | 'R' | 'S' | 'T' | 'U' | 'W' | 'X' | 'Y' | 'Z';
type LocalizedText = Readonly<Record<WithholdingTableLocale, string>>;

type OfficialWithholdingTaxTable = {
  readonly code: WithholdingTableCode;
  readonly url: string;
  readonly label: LocalizedText;
  readonly detail: LocalizedText;
};

type OfficialWithholdingTaxTableGroup = {
  readonly id: string;
  readonly label: LocalizedText;
  readonly tables: readonly OfficialWithholdingTaxTable[];
};

export const OFFICIAL_WITHHOLDING_TAX_OVERVIEW_URL =
  'https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte';

export const WITHHOLDING_CODE_GUIDE_SLUGS: LocalizedText = {
  it: 'imposta-alla-fonte-ticino-tabelle-a-b-c-h',
  en: 'withholding-tax-ticino-tables-a-b-c-h',
  de: 'quellensteuer-tessin-tabellen-a-b-c-h',
  fr: 'impot-source-tessin-baremes-a-b-c-h',
};

export function withholdingCodeGuideLink(locale: WithholdingTableLocale) {
  const label = {
    it: 'Come individuare il codice di imposta alla fonte sul cedolino',
    en: 'Identify the withholding tax code on your payslip',
    de: 'Den Quellensteuercode auf der Lohnabrechnung bestimmen',
    fr: 'Identifier le code du barème sur votre fiche de salaire',
  }[locale];
  const prefix = locale === 'it' ? '' : `/${locale}`;
  return { href: `${prefix}/${SLUG_TABLES[locale].guida}/${WITHHOLDING_CODE_GUIDE_SLUGS[locale]}/`, label };
}

const TAXPAYER_PROFILES = {
  withoutHouseholdDependants: {
    it: 'Contribuenti non coniugati che non vivono con figli o persone a carico.',
    en: 'Single, divorced, separated or widowed taxpayers without dependants in their household.',
    de: 'Ledige, geschiedene, getrennt lebende oder verwitwete Steuerpflichtige ohne unterhaltsberechtigte Personen im Haushalt.',
    fr: 'Contribuables célibataires, divorcés, séparés ou veufs sans personne à charge dans le ménage.',
  },
  nonWorkingSpouse: {
    it: 'Contribuenti coniugati con coniuge senza attività lucrativa.',
    en: 'Married taxpayers whose spouse has no gainful employment.',
    de: 'Verheiratete Steuerpflichtige mit nicht erwerbstätigem Ehepartner.',
    fr: 'Contribuables mariés dont le conjoint n’exerce pas d’activité lucrative.',
  },
  workingSpouse: {
    it: 'Contribuenti coniugati con coniuge che svolge attività lucrativa.',
    en: 'Married taxpayers whose spouse is gainfully employed.',
    de: 'Verheiratete Steuerpflichtige mit erwerbstätigem Ehepartner.',
    fr: 'Contribuables mariés dont le conjoint exerce une activité lucrative.',
  },
  supportingHouseholdDependants: {
    it: 'Contribuenti non coniugati che vivono con figli o persone a carico e li sostengono in modo essenziale.',
    en: 'Single, divorced, separated or widowed taxpayers who live with and primarily support their dependants.',
    de: 'Ledige, geschiedene, getrennt lebende oder verwitwete Steuerpflichtige, die mit unterhaltsberechtigten Personen zusammenleben und hauptsächlich für deren Unterhalt aufkommen.',
    fr: 'Contribuables célibataires, divorcés, séparés ou veufs qui vivent avec des personnes à charge et subviennent principalement à leurs besoins.',
  },
} satisfies Record<string, LocalizedText>;

export type WithholdingTableYear = 2026 | 2027;

export function withholdingRatesPath(year: WithholdingTableYear, locale: WithholdingTableLocale): string {
  const slugs = SLUG_TABLES[locale];
  const slug = year === 2027 ? slugs.withholdingRates2027 : slugs.withholdingRates;
  return `${locale === 'it' ? '' : '/' + locale}/${slugs.fisco}/${slug}/`;
}

export const WITHHOLDING_2027_COPY = {
  it: {
    title: 'Tabelle ufficiali imposta alla fonte Ticino 2027',
    description: 'PDF ufficiali Ticino dal 1° gennaio 2027: A/B/C/H, R/S/T/U e nuove tabelle W/X/Y/Z per residenti all’estero fuori dall’accordo.',
    intro: 'I prospetti cantonali si applicano dal 1° gennaio 2027. Verifica il codice sul cedolino e consulta il diagramma del Cantone per il tuo gruppo. Tra i residenti in Italia fuori dall’accordo rientrano anche i lavoratori con rientro settimanale. Le tabelle W, X, Y e Z valgono anche per chi sceglie in Italia l\'imposta sostitutiva del 25%.',
    diagramLabel: 'Prospetto cantonale dei regimi fiscali dal 2027',
    yearLink: { 2026: 'Tabelle imposta alla fonte 2026', 2027: 'Tabelle imposta alla fonte 2027' },
  },
  en: {
    title: 'Official Ticino Withholding Tax Tables 2027',
    description: 'Official Ticino PDFs effective 1 January 2027: A/B/C/H, R/S/T/U and new W/X/Y/Z tables for foreign residents outside the agreement.',
    intro: 'The cantonal tables apply from 1 January 2027. Check the code on your payslip and consult the canton’s chart for your group. Workers who return to Italy weekly also fall outside the agreement. Tables W, X, Y and Z also apply to people who choose the 25% substitute tax in Italy.',
    diagramLabel: 'Cantonal chart of tax regimes from 2027',
    yearLink: { 2026: '2026 withholding tax tables', 2027: '2027 withholding tax tables' },
  },
  de: {
    title: 'Offizielle Quellensteuertabellen Tessin 2027',
    description: 'Amtliche Tessiner PDFs ab 1. Januar 2027: A/B/C/H, R/S/T/U und neue Tabellen W/X/Y/Z für im Ausland Ansässige ausserhalb des Abkommens.',
    intro: 'Die kantonalen Tabellen gelten ab 1. Januar 2027. Prüfen Sie den Code auf Ihrer Lohnabrechnung und sehen Sie das kantonale Schema für Ihre Gruppe ein. Auch Beschäftigte, die wöchentlich nach Italien zurückkehren, fallen ausserhalb des Abkommens. Die Tarife W, X, Y und Z gelten auch für alle, die in Italien die Ersatzsteuer von 25 % wählen.',
    diagramLabel: 'Kantonales Schema der Steuerregelungen ab 2027',
    yearLink: { 2026: 'Quellensteuertabellen 2026', 2027: 'Quellensteuertabellen 2027' },
  },
  fr: {
    title: 'Barèmes officiels impôt à la source Tessin 2027',
    description: 'PDF officiels du Tessin dès le 1er janvier 2027 : A/B/C/H, R/S/T/U et nouveaux barèmes W/X/Y/Z pour les résidents à l’étranger hors accord.',
    intro: 'Les barèmes cantonaux s’appliquent dès le 1er janvier 2027. Vérifiez le code sur votre fiche de salaire et consultez le schéma cantonal de votre groupe. Les personnes qui rentrent en Italie chaque semaine relèvent aussi du régime hors accord. Les barèmes W, X, Y et Z valent aussi pour qui choisit en Italie l\'impôt substitutif de 25 %.',
    diagramLabel: 'Schéma cantonal des régimes fiscaux dès 2027',
    yearLink: { 2026: 'Barèmes de l’impôt à la source 2026', 2027: 'Barèmes de l’impôt à la source 2027' },
  },
} as const;

export const WITHHOLDING_2027_DIAGRAM_URL =
  'https://www4.ti.ch/fileadmin/DFE/DC/DOC-IF/nuovo_accordo/Tipologia_di_lavoratore_frontalieri_ai_sensi_accordo_CH_ITA_01012027.pdf';

export function withholdingOtherYearLink(year: WithholdingTableYear, locale: WithholdingTableLocale) {
  const otherYear = year === 2026 ? 2027 : 2026;
  return { href: withholdingRatesPath(otherYear, locale), label: WITHHOLDING_2027_COPY[locale].yearLink[otherYear] };
}

function officialTable(
  year: WithholdingTableYear,
  code: WithholdingTableCode,
  detail: LocalizedText,
): OfficialWithholdingTaxTable {
  return {
    code,
    url: year === 2026
      ? `https://www4.ti.ch/fileadmin/DFE/DC/DOC-IF/Aliquote_2026/Ticino_tabella_${code}_2026.pdf`
      : `https://www4.ti.ch/fileadmin/DFE/DC/DOC-IF/Aliquote_2027/Tabella_${code}_2027.pdf`,
    label: {
      it: `Tabella ${code} ${year} · PDF ufficiale`,
      en: `Table ${code} ${year} · official PDF`,
      de: `Tabelle ${code} ${year} · offizielles PDF`,
      fr: `Barème ${code} ${year} · PDF officiel`,
    },
    detail,
  };
}

// Published employee tariffs verified against the cantonal index.
// Keep regime assignments with the PDFs so both renderers share the same labels.
const OFFICIAL_WITHHOLDING_TAX_GROUPS_2026 = [
    {
      id: 'ordinary',
      label: {
        it: 'Dimoranti, residenti fiscali all’estero (incluso il rientro settimanale) e vecchi frontalieri fiscali',
        en: 'Residents with a stay permit, foreign tax residents (including weekly commuters) and cross-border workers under the old tax regime',
        de: 'Aufenthalter, im Ausland steuerlich Ansässige (einschließlich Wochenpendler) und Grenzgänger im alten Steuerregime',
        fr: 'Titulaires d’une autorisation de séjour, résidents fiscaux à l’étranger (y compris les frontaliers à retour hebdomadaire) et anciens frontaliers fiscaux',
      },
      tables: [
        officialTable(2026, 'A', TAXPAYER_PROFILES.withoutHouseholdDependants),
        officialTable(2026, 'B', TAXPAYER_PROFILES.nonWorkingSpouse),
        officialTable(2026, 'C', TAXPAYER_PROFILES.workingSpouse),
        officialTable(2026, 'H', TAXPAYER_PROFILES.supportingHouseholdDependants),
      ],
    },
    {
      id: 'new-cross-border',
      label: {
        it: 'Nuovi frontalieri fiscali secondo l’accordo Svizzera–Italia',
        en: 'New cross-border workers under the Switzerland–Italy tax agreement',
        de: 'Neue Grenzgänger nach dem Steuerabkommen Schweiz–Italien',
        fr: 'Nouveaux frontaliers fiscaux selon l’accord Suisse–Italie',
      },
      tables: [
        officialTable(2026, 'R', TAXPAYER_PROFILES.withoutHouseholdDependants),
        officialTable(2026, 'S', TAXPAYER_PROFILES.nonWorkingSpouse),
        officialTable(2026, 'T', TAXPAYER_PROFILES.workingSpouse),
        officialTable(2026, 'U', TAXPAYER_PROFILES.supportingHouseholdDependants),
      ],
    },
 ] as const satisfies readonly OfficialWithholdingTaxTableGroup[];

const OFFICIAL_WITHHOLDING_TAX_GROUPS_BY_YEAR = {
  2026: OFFICIAL_WITHHOLDING_TAX_GROUPS_2026,
  2027: [
    {
      id: 'ordinary',
      label: {
        it: 'Dimoranti soggetti alla fonte e vecchi frontalieri fiscali',
        en: 'Residents subject to withholding tax and cross-border workers under the old tax regime',
        de: 'Quellensteuerpflichtige Aufenthalter und Grenzgänger im alten Steuerregime',
        fr: 'Séjournants imposés à la source et anciens frontaliers fiscaux',
      },
      tables: [
        officialTable(2027, 'A', TAXPAYER_PROFILES.withoutHouseholdDependants),
        officialTable(2027, 'B', TAXPAYER_PROFILES.nonWorkingSpouse),
        officialTable(2027, 'C', TAXPAYER_PROFILES.workingSpouse),
        officialTable(2027, 'H', TAXPAYER_PROFILES.supportingHouseholdDependants),
      ],
    },
    {
      id: 'new-cross-border',
      label: OFFICIAL_WITHHOLDING_TAX_GROUPS_2026[1].label,
      tables: [
        officialTable(2027, 'R', TAXPAYER_PROFILES.withoutHouseholdDependants),
        officialTable(2027, 'S', TAXPAYER_PROFILES.nonWorkingSpouse),
        officialTable(2027, 'T', TAXPAYER_PROFILES.workingSpouse),
        officialTable(2027, 'U', TAXPAYER_PROFILES.supportingHouseholdDependants),
      ],
    },
    {
      id: 'foreign-residents',
      label: {
        it: 'Residenti all’estero fuori dai regimi dei vecchi e nuovi frontalieri fiscali',
        en: 'Residents abroad outside the old and new cross-border tax regimes',
        de: 'Im Ausland Ansässige ausserhalb der alten und neuen Grenzgänger-Steuerregelung',
        fr: 'Résidents à l’étranger hors des régimes des anciens et nouveaux frontaliers fiscaux',
      },
      tables: [
        officialTable(2027, 'W', TAXPAYER_PROFILES.withoutHouseholdDependants),
        officialTable(2027, 'X', TAXPAYER_PROFILES.nonWorkingSpouse),
        officialTable(2027, 'Y', TAXPAYER_PROFILES.workingSpouse),
        officialTable(2027, 'Z', TAXPAYER_PROFILES.supportingHouseholdDependants),
      ],
    },
  ],
} as const satisfies Record<WithholdingTableYear, readonly OfficialWithholdingTaxTableGroup[]>;

export function getOfficialWithholdingTaxTableGroups(year: number): readonly OfficialWithholdingTaxTableGroup[] {
  return OFFICIAL_WITHHOLDING_TAX_GROUPS_BY_YEAR[
    year as keyof typeof OFFICIAL_WITHHOLDING_TAX_GROUPS_BY_YEAR
  ] ?? [];
}
