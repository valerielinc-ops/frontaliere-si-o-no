/**
 * Estimates Swiss import charges for a passenger car.
 *
 * The estimate uses the vehicle value supplied by the caller and optionally
 * known costs up to its destination in Switzerland. It is not a customs ruling.
 */

export const CAR_IMPORT_RATES = {
  customsDuty: 0,
  motorVehicleTax: 0.04,
  importVat: 0.081,
  assessmentProofFeeChf: 20,
} as const;

export interface CarImportCostInput {
  vehicleValueChf: number;
  costsToSwissDestinationChf?: number;
  qualifiesAsMovingEffects?: boolean;
}

export interface CarImportCostEstimate {
  vehicleValueChf: number;
  customsDutyChf: number;
  motorVehicleTaxChf: number;
  assessmentProofFeeChf: number;
  vatBaseChf: number;
  importVatChf: number;
  totalChf: number;
}

function amountChf(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite, non-negative CHF amount`);
  }
  return value;
}

/**
 * Swiss industrial import duties are zero for passenger cars. Ordinary
 * imports still pay the separate 4% motor-vehicle tax and 8.1% import VAT.
 * The VAT base includes the vehicle value, import taxes/fees and costs to the
 * destination. A qualifying household-effects move is exempt from import
 * taxes; the CHF 20 assessment-proof fee remains payable.
 */
export function estimateCarImportCosts({
  vehicleValueChf,
  costsToSwissDestinationChf = 0,
  qualifiesAsMovingEffects = false,
}: CarImportCostInput): CarImportCostEstimate {
  const vehicleValue = amountChf(vehicleValueChf, 'vehicleValueChf');
  const destinationCosts = amountChf(costsToSwissDestinationChf, 'costsToSwissDestinationChf');
  const assessmentProofFeeChf = CAR_IMPORT_RATES.assessmentProofFeeChf;
  const customsDutyChf = CAR_IMPORT_RATES.customsDuty;
  const motorVehicleTaxChf = qualifiesAsMovingEffects
    ? 0
    : Math.round(vehicleValue * CAR_IMPORT_RATES.motorVehicleTax);
  const vatBaseChf = qualifiesAsMovingEffects
    ? 0
    : vehicleValue + destinationCosts + motorVehicleTaxChf + assessmentProofFeeChf;
  const importVatChf = qualifiesAsMovingEffects
    ? 0
    : Math.round(vatBaseChf * CAR_IMPORT_RATES.importVat);

  return {
    vehicleValueChf: vehicleValue,
    customsDutyChf,
    motorVehicleTaxChf,
    assessmentProofFeeChf,
    vatBaseChf,
    importVatChf,
    totalChf: customsDutyChf + motorVehicleTaxChf + importVatChf + assessmentProofFeeChf,
  };
}
