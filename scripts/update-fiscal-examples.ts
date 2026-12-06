/**
 * Rigenera `data/fiscal-examples-2026.json`: gli otto esempi «lordo CHF -> netto
 * annuo» calcolati dal motore (`services/fiscalExamples2026.ts`).
 *
 *   npx tsx scripts/update-fiscal-examples.ts
 *
 * Perche' un file e non un import del motore: le FAQ di `services/seo/seo-pages.ts`
 * citano queste cifre e quel modulo e' nel grafo dell'entry, dove il motore (e il suo
 * chunk di tariffe) non deve entrare. Il file e' derivato: `tests/fiscal-examples-pages.test.ts`
 * fallisce se non coincide con il motore, quindi le cifre restano quelle del calcolatore.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FISCAL_EXAMPLES_AGE, FISCAL_EXAMPLES_FX, buildFiscalExamples2026 } from '../services/fiscalExamples2026';

const rows = buildFiscalExamples2026().map((row) => ({
  id: row.id,
  grossCHF: row.grossCHF,
  tariff: row.tariff,
  sourceTaxCHF: Math.round(row.sourceTaxCHF),
  netAnnualCHF: Math.round(row.netAnnualCHF),
  netAnnualEUR: Math.round(row.netAnnualEUR),
}));

const file = resolve(process.cwd(), 'data/fiscal-examples-2026.json');
writeFileSync(file, `${JSON.stringify({ fx: FISCAL_EXAMPLES_FX, age: FISCAL_EXAMPLES_AGE, rows }, null, 2)}\n`);
console.log(`[fiscal-examples] ${rows.length} rows written`);
