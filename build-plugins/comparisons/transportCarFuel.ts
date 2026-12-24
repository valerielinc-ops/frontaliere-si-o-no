import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { isComparisonPath, type ComparisonLocale } from './comparisonTable';
import {
  carFuelFromDataset,
  renderTransportComparisonBlocks,
  TRANSPORT_COMPARISON_PATH,
  type CarFuel,
  type FuelDataset,
} from './transportComparison';

/**
 * Benzina del confronto treno / auto letta da `data/fuel-prices.json`, per la pagina
 * emessa e per la SPA. Il dataset pesa oltre 7 MB: il browser riceve solo queste
 * cinque cifre, che la build scrive al posto di `services/transportCarFuel.ts`. Così la
 * SPA mostra il prezzo della pagina servita e non un secondo prezzo.
 */
export const TRANSPORT_CAR_FUEL_MODULE = 'services/transportCarFuel.ts';

export function readCarFuel(rootDir: string): CarFuel | null {
  try {
    return carFuelFromDataset(JSON.parse(fs.readFileSync(path.join(rootDir, 'data', 'fuel-prices.json'), 'utf8')) as FuelDataset);
  } catch (error) {
    // La pagina resta valida senza la benzina: il testo lo dice, nessun prezzo sostitutivo.
    console.warn('[transport-comparison] confronto treno/auto senza prezzo della benzina:', error);
    return null;
  }
}

/** Confronto treno / auto in testa alla guida ai trasporti; null sulle altre pagine. */
export function renderTransportComparison(italianPath: string, locale: ComparisonLocale, rootDir: string): string[] | null {
  if (!isComparisonPath(italianPath, TRANSPORT_COMPARISON_PATH)) return null;
  return renderTransportComparisonBlocks(locale, readCarFuel(rootDir));
}

export function transportCarFuelPlugin(rootDir: string): Plugin {
  return {
    name: 'transport-car-fuel',
    enforce: 'pre',
    load: (id) => (id.split('?')[0].endsWith(`/${TRANSPORT_CAR_FUEL_MODULE}`)
      ? `export default ${JSON.stringify(readCarFuel(rootDir))};\n`
      : null),
  };
}
