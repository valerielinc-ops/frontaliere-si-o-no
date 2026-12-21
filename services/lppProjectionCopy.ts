import { LPP_MIN_INTEREST_RATE, PENSION_PARAMETERS_YEAR } from '@/services/pensionParameters';

export interface LppProjectionCopyInputs {
  lppInterestRate: number;
}

export interface LppProjectionRateCopyParams {
  rate: string;
  minimumRate: string;
  year: number;
}

export function formatLppProjectionRateCopyParams(
  inputs: LppProjectionCopyInputs,
  locale: string,
): LppProjectionRateCopyParams {
  const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });

  return {
    rate: formatter.format(inputs.lppInterestRate),
    minimumRate: formatter.format(LPP_MIN_INTEREST_RATE * 100),
    year: PENSION_PARAMETERS_YEAR,
  };
}
