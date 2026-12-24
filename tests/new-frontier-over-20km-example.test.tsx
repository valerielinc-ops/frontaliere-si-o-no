import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NewFrontierOver20KmHub from '@/components/calculator/NewFrontierOver20KmHub';
import { itReady } from '@/services/i18n';

afterEach(() => {
 cleanup();
 vi.useRealTimers();
});

// L'esempio nel testo e l'etichetta della tariffa escono dallo stesso calcolo delle schede:
// a cavallo di Capodanno (ora svizzera) cambiano insieme.
describe('esempio dei 60\'000 franchi oltre i 20 km', () => {
 it.each([
  ['2026-12-31T22:59:59Z', '2026', "ticinese 2026 (tabella A0) è il 8,4% del lordo, circa 420 CHF al mese"],
  ['2026-12-31T23:00:00Z', '2027', "ticinese 2027 (tabella W0) è il 8,5% del lordo, circa 430 CHF al mese"],
 ])('a %s usa la tariffa %s', async (instant, year, sentence) => {
  vi.setSystemTime(new Date(instant));
  await itReady;
  const text = render(<NewFrontierOver20KmHub />).container.textContent ?? '';
  expect(text).toContain(`Tariffa ticinese ${year}`);
  expect(text).toContain(sentence);
  expect(text).toMatch(/Restano circa \d'\d{3} CHF al mese, prima del saldo IRPEF/);
  expect(text).not.toMatch(/\{\w+\}/);
 });
});
