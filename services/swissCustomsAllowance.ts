/**
 * Franchigia svizzera per la merce a uso privato: 150 franchi a persona al
 * giorno dal 1.1.2025 (prima 300). Oltre, l'IVA si paga su tutto il valore.
 * Fonte: Ordinanza DFF, RS 641.204, art. 1 e 2
 * https://www.fedlex.admin.ch/eli/cc/2014/221/it
 */
export const SWISS_CUSTOMS_ALLOWANCE_CHF = 150;

/** Vero se una spesa in euro supera la franchigia di una persona. `eurPerChf` = euro per un franco. */
export function exceedsSwissCustomsAllowance(totalEur: number, eurPerChf: number): boolean {
  if (!(eurPerChf > 0)) return false;
  return totalEur / eurPerChf > SWISS_CUSTOMS_ALLOWANCE_CHF;
}
