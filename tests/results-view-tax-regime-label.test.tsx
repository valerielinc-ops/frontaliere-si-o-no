/** Il riquadro «Netto busta paga svizzera» dice il regime che il calcolo ha applicato. */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ResultsView } from '@/components/calculator/ResultsView';
import { DEFAULT_INPUTS } from '@/constants';
import { calculateSimulation } from '@/services/calculationService';
import itTexts from '@/services/locales/it-calculator';
import enTexts from '@/services/locales/en-calculator';
import deTexts from '@/services/locales/de-calculator';
import frTexts from '@/services/locales/fr-calculator';

const TEXTS = { it: itTexts, en: enTexts, de: deTexts, fr: frTexts } as unknown as Record<string, Record<string, string>>;
const state = vi.hoisted(() => ({ locale: 'it' }));

vi.mock('@/services/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/i18n')>()),
  useTranslation: () => ({ locale: state.locale, t: (key: string) => TEXTS[state.locale][key] ?? key }),
}));
vi.mock('@/services/NavigationContext', () => ({ useNavigationOptional: () => null }));

afterEach(cleanup);

const LABELS = ['results.exclusiveSwissTax', 'results.concurrentTax', 'results.concurrentTaxConvention'] as const;
const CASES = [
  { worker: 'OLD', zone: 'WITHIN_20KM', label: 'results.exclusiveSwissTax', franchise: false },
  { worker: 'OLD', zone: 'OVER_20KM', label: 'results.concurrentTaxConvention', franchise: true },
  { worker: 'NEW', zone: 'WITHIN_20KM', label: 'results.concurrentTax', franchise: true },
  { worker: 'NEW', zone: 'OVER_20KM', label: 'results.concurrentTaxConvention', franchise: true },
] as const;

describe.each(['it', 'en', 'de', 'fr'])('regime nel riquadro del netto (%s)', (locale) => {
  it.each(CASES)('$worker $zone → $label', ({ worker, zone, label, franchise }) => {
    state.locale = locale;
    const inputs = { ...DEFAULT_INPUTS, annualIncomeCHF: 80_000, frontierWorkerType: worker, distanceZone: zone };
    const { container } = render(<ResultsView inputs={inputs} result={calculateSimulation(inputs)} />);
    const items = Array.from(container.querySelectorAll('li'), (node) => node.textContent!.trim());
    for (const key of LABELS) {
      expect(TEXTS[locale][key], key).toBeTruthy();
      expect(items.includes(TEXTS[locale][key]), key).toBe(key === label);
    }
    expect(items.includes(TEXTS[locale]['results.franchiseApplied'])).toBe(franchise);
  });
});
