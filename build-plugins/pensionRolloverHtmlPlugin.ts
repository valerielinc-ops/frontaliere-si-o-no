/**
 * index.html porta nel JSON-LD del glossario la rendita AVS massima del 2026:
 * dal 1° gennaio 2027 il build (e il dev server) scrive quella nuova. La pagina
 * costruita fa poi da modello alle pagine statiche.
 */
import type { Plugin } from 'vite';
import { PENSION_AMOUNTS, groupThousands } from '../services/pensionAmounts.mjs';
import { rolloverPensionCopy } from '../services/pensionRollover.mjs';

export const INDEX_HTML_2027: ReadonlyArray<readonly [string, string]> = [
  ['pensione massima CHF 2.520/mese', `pensione massima CHF ${groupThousands(PENSION_AMOUNTS[2027].avsMax)}/mese`],
];

export function pensionRolloverHtmlPlugin(): Plugin {
  return {
    name: 'pension-rollover-html',
    transformIndexHtml: (html) => rolloverPensionCopy(html, INDEX_HTML_2027),
  };
}
