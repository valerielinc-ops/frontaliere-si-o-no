import { defaultTicinoCalculatorTaxYear, type TicinoWithholdingTaxYear } from '../../services/ticinoTariffYear';

/**
 * Anno della tariffa ticinese per le pagine di stipendio generate: la data si legge
 * una volta sola, cosi' una build a cavallo della mezzanotte non mescola due tariffe.
 * Testi e calcoli usano questa costante; le pagine dichiarate 2026 passano 2026.
 */
export const BUILD_TARIFF_YEAR: TicinoWithholdingTaxYear = defaultTicinoCalculatorTaxYear();
