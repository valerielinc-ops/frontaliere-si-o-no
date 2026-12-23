import { BORDER_MUNICIPALITY_COUNT } from '../borderMunicipalityCount';
import { naspiAmountsText } from '../naspiParameters';

const NASPI_IT = naspiAmountsText('it');
export const NASPI_REFERENCE_WAGE_IT = NASPI_IT.referenceWage;
export const NASPI_MAX_MONTHLY_IT = NASPI_IT.maxMonthly;
export { BORDER_MUNICIPALITY_COUNT };

/**
 * Costanti che i literal `structuredData` di seo-pages.ts possono citare. La SPA
 * le importa; il build invece legge il file come testo, quindi
 * build-plugins/shared/jsToJson.ts le sostituisce da questa stessa tabella.
 */
export const SEO_TEXT_CONSTANTS: Readonly<Record<string, string | number>> = {
  BORDER_MUNICIPALITY_COUNT,
  NASPI_REFERENCE_WAGE_IT,
  NASPI_MAX_MONTHLY_IT,
};
