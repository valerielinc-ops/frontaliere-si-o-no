import { LPP_MIN_INTEREST_RATE, LPP_MIN_INTEREST_RATE_EFFECTIVE_YEAR } from '@/services/pensionParameters';

export interface LppProjectionRateCopyParams {
  rate: string;
  minimumRate: string;
  effectiveYear: number;
}

export function formatLppProjectionRateCopyParams(
  selectedRatePercent: number,
  locale: string,
): LppProjectionRateCopyParams {
  const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });

  return {
    rate: formatter.format(selectedRatePercent),
    minimumRate: formatter.format(LPP_MIN_INTEREST_RATE * 100),
    effectiveYear: LPP_MIN_INTEREST_RATE_EFFECTIVE_YEAR,
  };
}
