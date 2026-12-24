import type { CarFuel } from '@/build-plugins/comparisons/transportComparison';

/**
 * Benzina di un mese di tragitti per il confronto treno / auto della SPA. La build
 * riscrive questo modulo con le cifre lette da `data/fuel-prices.json`
 * (`build-plugins/comparisons/transportCarFuel.ts`): il dataset pesa oltre 7 MB e non
 * si scarica. Il valore qui sotto resta solo nei test, dove il testo dice che il
 * prezzo non è disponibile.
 */
const carFuel: CarFuel | null = null;

export default carFuel;
