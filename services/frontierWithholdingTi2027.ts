import {
  ticinoSourceTaxableIncomeCHF,
  ticinoTariffRate,
  type TicinoMaritalStatus,
} from './withholdingTariffTi';

type ListMembership = 'LISTED' | 'NOT_LISTED' | 'UNKNOWN';
type ReturnPattern = 'DAILY' | 'WEEKLY' | 'UNKNOWN';

export interface TicinoFrontierProfile2027 {
  /** Comune del domicilio principale italiano e riscontro nell'Elenco 1 ufficiale. */
  currentDomicile: { municipality: string; elenco1: ListMembership };
  currentReturn: ReturnPattern;
  currentTitle: 'PERMIT_G' | 'NOTIFICATION_90_DAYS' | 'SWISS_CITIZEN' | 'UNKNOWN';
  /** 'NONE' richiede la verifica dello storico, inclusi altri datori e cantoni. */
  history: { status: 'NONE' | 'UNKNOWN' } | {
    status: 'TRANSITION_PERIOD';
    /** Domicilio al momento dell'attività dipendente verificata tra 31.12.2018 e 17.07.2023. */
    municipality: string;
    elenco1A: ListMembership;
    returnPattern: ReturnPattern;
    qualifyingTitle: 'VERIFIED' | 'UNKNOWN';
    employmentCanton: 'TI' | 'GR' | 'VS' | 'OTHER' | 'UNKNOWN';
  };
  /** Trasferimenti, deroghe e opzione Omnibus vanno verificati individualmente. */
  specialCase: 'NONE' | 'OMNIBUS' | 'EXCEPTION' | 'UNKNOWN';
}

type FrontierClass = 'OLD_FRONTIER' | 'NEW_FRONTIER' | 'FOREIGN_RESIDENT';

export type TicinoFrontierWithholding2027 =
  | { status: 'MANUAL_REVIEW'; year: 2027; reason: 'CLASSIFICATION' | 'SPECIAL_CASE' | 'TARIFF_INPUT' }
  | { status: 'CALCULATED'; year: 2027; classification: FrontierClass; code: string;
      annualTaxableIncomeCHF: number; rate: number; annualWithholdingCHF: number };

function classify(profile: TicinoFrontierProfile2027): FrontierClass | null {
  const { currentDomicile, currentReturn, currentTitle, history } = profile;
  if (!currentDomicile.municipality.trim() || currentDomicile.elenco1 === 'UNKNOWN'
    || currentReturn === 'UNKNOWN' || currentTitle === 'UNKNOWN' || history.status === 'UNKNOWN') {
    return null;
  }

  if (history.status === 'TRANSITION_PERIOD') {
    if (!history.municipality.trim() || history.elenco1A === 'UNKNOWN'
      || history.returnPattern === 'UNKNOWN' || history.qualifyingTitle === 'UNKNOWN'
      || history.employmentCanton === 'UNKNOWN') {
      return null;
    }
    const qualified = history.elenco1A === 'LISTED' && history.returnPattern === 'DAILY'
      && history.employmentCanton !== 'OTHER';
    // Un trasferimento può essere disciplinato da una deroga: richiede verifica.
    if (qualified && history.municipality.trim().toLowerCase() !== currentDomicile.municipality.trim().toLowerCase()) {
      return null;
    }
    if (qualified && currentDomicile.elenco1 === 'LISTED' && currentReturn === 'DAILY') {
      return 'OLD_FRONTIER';
    }
  }

  return currentDomicile.elenco1 === 'LISTED' && currentReturn === 'DAILY'
    ? 'NEW_FRONTIER' : 'FOREIGN_RESIDENT';
}

/**
 * Ritenuta ticinese annualizzata sul mese medio, variante N.
 * Il chiamante fornisce l'appartenenza verificata agli elenchi DFE e il numero
 * di figli rilevante per il codice tariffario.
 * Riferimento: DFE, Tipologia di lavoratori frontalieri, valida dal 01.01.2027.
 */
export function calculateTicinoFrontierWithholding2027(
  profile: TicinoFrontierProfile2027,
  salary: { annualGrossCHF: number; maritalStatus: TicinoMaritalStatus; children: number; spouseWorks: boolean },
): TicinoFrontierWithholding2027 {
  const year = 2027;
  if (profile.specialCase !== 'NONE') {
    return { status: 'MANUAL_REVIEW', year, reason: 'SPECIAL_CASE' };
  }
  const classification = classify(profile);
  if (!classification) return { status: 'MANUAL_REVIEW', year, reason: 'CLASSIFICATION' };

  const { annualGrossCHF, maritalStatus, children, spouseWorks } = salary;
  const maxChildren = classification === 'FOREIGN_RESIDENT' ? 8 : 9;
  if (!Number.isFinite(annualGrossCHF) || annualGrossCHF < 0
    || !Number.isInteger(children) || children < 0 || children > maxChildren) {
    return { status: 'MANUAL_REVIEW', year, reason: 'TARIFF_INPUT' };
  }
  const family = maritalStatus === 'MARRIED' ? (spouseWorks ? 'C' : 'B') : children > 0 ? 'H' : 'A';
  const letters = {
    OLD_FRONTIER: { A: 'A', B: 'B', C: 'C', H: 'H' },
    NEW_FRONTIER: { A: 'R', B: 'S', C: 'T', H: 'U' },
    FOREIGN_RESIDENT: { A: 'W', B: 'X', C: 'Y', H: 'Z' },
  } as const;
  const code = `${letters[classification][family]}${children}`;
  const annualTaxableIncomeCHF = ticinoSourceTaxableIncomeCHF(annualGrossCHF, children);
  const rate = ticinoTariffRate(code, annualTaxableIncomeCHF, year);
  return {
    status: 'CALCULATED', year, classification, code, annualTaxableIncomeCHF, rate,
    annualWithholdingCHF: Math.round(annualTaxableIncomeCHF * rate * 100) / 100,
  };
}
