export type WithholdingTableLocale = 'it' | 'en' | 'de' | 'fr';
export type WithholdingTableCode = 'A' | 'B' | 'C' | 'H';

export type OfficialWithholdingTaxTable = {
  readonly year: number;
  readonly code: WithholdingTableCode;
  readonly url: string;
  readonly label: Readonly<Record<WithholdingTableLocale, string>>;
  readonly detail: Readonly<Record<WithholdingTableLocale, string>>;
};

export const OFFICIAL_WITHHOLDING_TAX_OVERVIEW_URL =
  'https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte';

// Published PDF links verified on the Canton Ticino's 2026 withholding-tax
// tables page. Add a year only after its official table links are published.
export const OFFICIAL_WITHHOLDING_TAX_TABLES_BY_YEAR = {
  2026: [
    {
      year: 2026,
      code: 'A',
      url: 'https://www4.ti.ch/fileadmin/DFE/DC/DOC-IF/Aliquote_2026/Ticino_tabella_A_2026.pdf',
      label: {
        it: 'Tabella A 2026 · PDF ufficiale',
        en: 'Table A 2026 · official PDF',
        de: 'Tabelle A 2026 · offizielles PDF',
        fr: 'Barème A 2026 · PDF officiel',
      },
      detail: {
        it: 'Contribuenti non coniugati che non vivono con figli o persone a carico.',
        en: 'Single, divorced, separated or widowed taxpayers without dependants in their household.',
        de: 'Ledige, geschiedene, getrennt lebende oder verwitwete Steuerpflichtige ohne unterhaltsberechtigte Personen im Haushalt.',
        fr: 'Contribuables célibataires, divorcés, séparés ou veufs sans personne à charge dans le ménage.',
      },
    },
    {
      year: 2026,
      code: 'B',
      url: 'https://www4.ti.ch/fileadmin/DFE/DC/DOC-IF/Aliquote_2026/Ticino_tabella_B_2026.pdf',
      label: {
        it: 'Tabella B 2026 · PDF ufficiale',
        en: 'Table B 2026 · official PDF',
        de: 'Tabelle B 2026 · offizielles PDF',
        fr: 'Barème B 2026 · PDF officiel',
      },
      detail: {
        it: 'Contribuenti coniugati con coniuge senza attività lucrativa.',
        en: 'Married taxpayers whose spouse has no gainful employment.',
        de: 'Verheiratete Steuerpflichtige mit nicht erwerbstätigem Ehepartner.',
        fr: 'Contribuables mariés dont le conjoint n’exerce pas d’activité lucrative.',
      },
    },
    {
      year: 2026,
      code: 'C',
      url: 'https://www4.ti.ch/fileadmin/DFE/DC/DOC-IF/Aliquote_2026/Ticino_tabella_C_2026.pdf',
      label: {
        it: 'Tabella C 2026 · PDF ufficiale',
        en: 'Table C 2026 · official PDF',
        de: 'Tabelle C 2026 · offizielles PDF',
        fr: 'Barème C 2026 · PDF officiel',
      },
      detail: {
        it: 'Contribuenti coniugati con coniuge che svolge attività lucrativa.',
        en: 'Married taxpayers whose spouse is gainfully employed.',
        de: 'Verheiratete Steuerpflichtige mit erwerbstätigem Ehepartner.',
        fr: 'Contribuables mariés dont le conjoint exerce une activité lucrative.',
      },
    },
    {
      year: 2026,
      code: 'H',
      url: 'https://www4.ti.ch/fileadmin/DFE/DC/DOC-IF/Aliquote_2026/Ticino_tabella_H_2026.pdf',
      label: {
        it: 'Tabella H 2026 · PDF ufficiale',
        en: 'Table H 2026 · official PDF',
        de: 'Tabelle H 2026 · offizielles PDF',
        fr: 'Barème H 2026 · PDF officiel',
      },
      detail: {
        it: 'Contribuenti non coniugati che sostengono in modo essenziale figli o persone a carico.',
        en: 'Single, divorced, separated or widowed taxpayers who primarily support dependants.',
        de: 'Ledige, geschiedene, getrennt lebende oder verwitwete Steuerpflichtige, die abhängige Personen hauptsächlich unterstützen.',
        fr: 'Contribuables célibataires, divorcés, séparés ou veufs qui subviennent principalement aux besoins de personnes à charge.',
      },
    },
  ],
} as const satisfies Record<number, readonly OfficialWithholdingTaxTable[]>;

export function getOfficialWithholdingTaxTables(year: number): readonly OfficialWithholdingTaxTable[] {
  return OFFICIAL_WITHHOLDING_TAX_TABLES_BY_YEAR[
    year as keyof typeof OFFICIAL_WITHHOLDING_TAX_TABLES_BY_YEAR
  ] ?? [];
}
