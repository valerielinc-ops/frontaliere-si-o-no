import { PROFESSION_FACTS, type ProfessionId, type ProfessionLocale } from '../professionLandingsData';
import { DIVISION_LABELS, LSE_WAGES, lseSourceUrl } from './lseWages';

const ALL_SECTORS_LABEL: Record<ProfessionLocale, string> = {
  it: 'tutti i settori',
  en: 'all sectors',
  de: 'alle Branchen',
  fr: 'tous les secteurs',
};

export interface ProfessionSalarySource {
  readonly chf: number;
  readonly year: number;
  readonly sectorLabel: string;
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
    division,
    limited: division ? sector?.limited ?? false : false,
    sourceUrl: lseSourceUrl(locale).sectors,
  };
}
