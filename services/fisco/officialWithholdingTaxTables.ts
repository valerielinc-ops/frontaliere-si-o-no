import { SLUG_TABLES } from '../routeSlugs.data';

export type WithholdingTableLocale = 'it' | 'en' | 'de' | 'fr';
type WithholdingTableCode = 'A' | 'B' | 'C' | 'H' | 'R' | 'S' | 'T' | 'U';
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

function officialTable2026(
  code: WithholdingTableCode,
  detail: LocalizedText,
): OfficialWithholdingTaxTable {
  return {
    code,
    url: `https://www4.ti.ch/fileadmin/DFE/DC/DOC-IF/Aliquote_2026/Ticino_tabella_${code}_2026.pdf`,
    label: {
      it: `Tabella ${code} 2026 · PDF ufficiale`,
      en: `Table ${code} 2026 · official PDF`,
      de: `Tabelle ${code} 2026 · offizielles PDF`,
      fr: `Barème ${code} 2026 · PDF officiel`,
    },
    detail,
  };
}

// Published employee tariffs verified against the cantonal index.
// Keep regime assignments with the PDFs so both renderers share the same labels.
const OFFICIAL_WITHHOLDING_TAX_GROUPS_BY_YEAR = {
  2026: [
    {
      id: 'ordinary',
      label: {
        it: 'Dimoranti, residenti fiscali all’estero (incluso il rientro settimanale) e vecchi frontalieri fiscali',
        en: 'Residents with a stay permit, foreign tax residents (including weekly commuters) and cross-border workers under the old tax regime',
        de: 'Aufenthalter, im Ausland steuerlich Ansässige (einschließlich Wochenpendler) und Grenzgänger im alten Steuerregime',
        fr: 'Titulaires d’une autorisation de séjour, résidents fiscaux à l’étranger (y compris les frontaliers à retour hebdomadaire) et anciens frontaliers fiscaux',
      },
      tables: [
        officialTable2026('A', TAXPAYER_PROFILES.withoutHouseholdDependants),
        officialTable2026('B', TAXPAYER_PROFILES.nonWorkingSpouse),
        officialTable2026('C', TAXPAYER_PROFILES.workingSpouse),
        officialTable2026('H', TAXPAYER_PROFILES.supportingHouseholdDependants),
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
        officialTable2026('R', TAXPAYER_PROFILES.withoutHouseholdDependants),
        officialTable2026('S', TAXPAYER_PROFILES.nonWorkingSpouse),
        officialTable2026('T', TAXPAYER_PROFILES.workingSpouse),
        officialTable2026('U', TAXPAYER_PROFILES.supportingHouseholdDependants),
      ],
    },
  ],
} as const satisfies Record<number, readonly OfficialWithholdingTaxTableGroup[]>;

export function getOfficialWithholdingTaxTableGroups(year: number): readonly OfficialWithholdingTaxTableGroup[] {
  return OFFICIAL_WITHHOLDING_TAX_GROUPS_BY_YEAR[
    year as keyof typeof OFFICIAL_WITHHOLDING_TAX_GROUPS_BY_YEAR
  ] ?? [];
}
