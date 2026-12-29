import { PROFESSION_FACTS, type ProfessionId, type ProfessionLocale } from '../professionLandingsData';
import { DIVISION_LABELS, LSE_WAGES, lseSourceUrl } from './lseWages';

const ALL_SECTORS_LABEL: Record<ProfessionLocale, string> = {
  it: 'tutti i settori',
  en: 'all sectors',
  de: 'alle Branchen',
  fr: 'tous les secteurs',
};

/** A fixed "nel settore X" turned the label of the overall median into "nel settore tutti i settori". */
const SECTOR_PHRASE: Record<ProfessionLocale, { one: (label: string) => string; all: string }> = {
  it: { one: (label) => `nel settore ${label}`, all: 'nell’insieme dei settori' },
  en: { one: (label) => `in the ${label} sector`, all: 'across all sectors' },
  de: { one: (label) => `im Sektor ${label}`, all: 'über alle Branchen' },
  fr: { one: (label) => `dans le secteur ${label}`, all: 'tous secteurs confondus' },
};

export interface ProfessionSalarySource {
  readonly chf: number;
  readonly year: number;
  readonly sectorLabel: string;
  /** The label inside a sentence: "nel settore Sanità", "tous secteurs confondus". */
  readonly sectorPhrase: string;
  readonly division: string | null;
  readonly limited: boolean;
  readonly sourceUrl: string;
}

/**
 * Return the latest published Ticino LSE median for the profession's broad
 * economic sector. It is never a salary estimate for the profession itself.
 */
export function professionSalarySource(locale: ProfessionLocale, id: ProfessionId): ProfessionSalarySource {
  const ticino = LSE_WAGES.regions.ticino;
  const configuredDivision = PROFESSION_FACTS[id].lseDivision;
  const sector = configuredDivision ? ticino.sectors[configuredDivision] : undefined;
  const division = sector && DIVISION_LABELS[configuredDivision] ? configuredDivision : null;
  const labels = division ? DIVISION_LABELS[division] : undefined;

  return {
    chf: sector?.chf ?? ticino.total,
    year: LSE_WAGES.year,
    sectorLabel: labels?.[locale] ?? ALL_SECTORS_LABEL[locale],
    sectorPhrase: labels ? SECTOR_PHRASE[locale].one(labels[locale]) : SECTOR_PHRASE[locale].all,
    division,
    limited: division ? sector?.limited ?? false : false,
    sourceUrl: lseSourceUrl(locale).sectors,
  };
}
