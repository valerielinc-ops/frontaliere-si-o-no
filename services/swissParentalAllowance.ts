/**
 * Swiss maternity allowance and allowance for the other parent (EO/IPG/APG).
 *
 * The allowance is paid per calendar day, not per working day: 80% of the
 * average monthly income divided by 30, for 98 days (mother) or 14 days (other
 * parent). Source: information centre AHV/IV, leaflets 6.02 and 6.04.
 */
export type ParentalLeaveType = 'maternity' | 'paternity';

export const ALLOWANCE_RATE = 0.8;
export const ALLOWANCE_DAILY_MAX_CHF = 220;
export const ALLOWANCE_DAYS: Record<ParentalLeaveType, number> = { maternity: 98, paternity: 14 };

export interface SwissParentalAllowance {
  days: number;
  dailyAllowance: number;
  totalAllowance: number;
  /** Gross salary for the same calendar days, less the allowance. */
  gapVsSalary: number;
}

export function swissParentalAllowance(grossMonthlyCHF: number, type: ParentalLeaveType): SwissParentalAllowance {
  const days = ALLOWANCE_DAYS[type];
  const dailySalary = Math.max(0, grossMonthlyCHF) / 30;
  const dailyAllowance = Math.min(dailySalary * ALLOWANCE_RATE, ALLOWANCE_DAILY_MAX_CHF);
  const totalAllowance = dailyAllowance * days;
  return { days, dailyAllowance, totalAllowance, gapVsSalary: dailySalary * days - totalAllowance };
}
