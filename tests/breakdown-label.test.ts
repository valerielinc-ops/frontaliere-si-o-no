import { describe, expect, it } from 'vitest';

import { formatBreakdownKey } from '../components/calculator/breakdownLabel';
import { DEFAULT_INPUTS } from '../constants';
import { calculateSimulation } from '../services/calculationService';
import de from '../services/locales/de-calculator';
import en from '../services/locales/en-calculator';
import fr from '../services/locales/fr-calculator';
import it_ from '../services/locales/it-calculator';

const LOCALES: Record<string, Record<string, string>> = { it: it_, en, de, fr };
const translator = (locale: string) => (key: string) => LOCALES[locale][key] ?? key;

describe('voci del dettaglio di calcolo', () => {
  it.each([
    ['it', 'Fonte CH (Tabella R0)'],
    ['en', 'Source CH (Table R0)'],
    ['de', 'Quellensteuer CH (Tabelle R0)'],
    ['fr', 'Source CH (Tableau R0)'],
  ])('%s: il codice della tariffa e una tabella, non un’aliquota', (locale, expected) => {
    expect(formatBreakdownKey('calc.sourceCHPartial|R0', translator(locale))).toBe(expected);
  });

  it.each(Object.keys(LOCALES))('%s: nessuna voce del motore mostra un codice come percentuale', (locale) => {
    const t = translator(locale);
    for (const frontierWorkerType of ['NEW', 'OLD'] as const) {
      for (const distanceZone of ['WITHIN_20KM', 'OVER_20KM'] as const) {
        const { chResident, itResident } = calculateSimulation({ ...DEFAULT_INPUTS, frontierWorkerType, distanceZone, enableOldFrontierHealthTax: true });
        for (const { label, description } of [...chResident.breakdown, ...itResident.breakdown]) {
          for (const text of [formatBreakdownKey(label, t), formatBreakdownKey(description ?? '', t)]) {
            expect(text).not.toMatch(/[A-Z]\d%/);
            expect(text).not.toContain('calc.');
          }
        }
      }
    }
  });

  it('l’importo mensile del contributo SSN e in euro, e l’aliquota resta un’aliquota', () => {
    const t = translator('it');
    expect(formatBreakdownKey('calc.ssnHealthTaxDesc|58', t)).toBe('Contributo SSN simulato: €58/mese');
    expect(formatBreakdownKey('calc.ssnHealthTaxNote|58|3', t)).toBe('Tassa Salute SSN: €58/mese (3%)');
    expect(formatBreakdownKey('calc.netIncomeDescCH|12.5|C', t)).toBe('Residente Ticinese. Aliquota stimata: 12.5%. Tabella: C.');
  });
});
