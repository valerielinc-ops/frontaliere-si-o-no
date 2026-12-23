/**
 * React sostituisce l'HTML servito: i tre confronti (permesso G/B, disoccupazione,
 * treno/auto) devono restare a schermo con gli stessi verdetti e le stesse tabelle.
 */
import React, { Suspense } from 'react';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import FrontierGuide from '@/components/guide/FrontierGuide';
import PermitCompare from '@/components/guide/PermitCompare';
import TransportCalculator from '@/components/vita/TransportCalculator';
import { renderPermitComparison, PERMIT_COMPARISON_PATH } from '@/build-plugins/comparisons/permitComparison';
import { readCarFuel, renderTransportComparison, TRANSPORT_CAR_FUEL_ID, transportCarFuelPlugin } from '@/build-plugins/comparisons/transportCarFuel';
import { TRANSPORT_COMPARISON_PATH } from '@/build-plugins/comparisons/transportComparison';
import { renderUnemploymentComparison, UNEMPLOYMENT_COMPARISON_PATH } from '@/build-plugins/comparisons/unemploymentComparison';
import { NASPI_2026 } from '@/services/calculationService';

type Locale = 'it' | 'en' | 'de' | 'fr';
const LOCALES: readonly Locale[] = ['it', 'en', 'de', 'fr'];

const DATASET = vi.hoisted(() => ({
  municipalities: [{ municipality: 'Como', italy: { avgPriceEur: 1.9 } }],
  sources: { italy: { priceSnapshotDate: '2026-01-15' }, exchangeRate: { chfPerEur: 0.93 } },
}));
const state = vi.hoisted(() => ({ locale: 'it' }));

vi.mock('virtual:transport-car-fuel', async () => {
  const { carFuelFromDataset } = await import('@/build-plugins/comparisons/transportComparison');
  return { default: carFuelFromDataset(DATASET) };
});
vi.mock('@/services/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/i18n')>()),
  useTranslation: () => ({ locale: state.locale, t: (key: string) => key }),
}));

/** Un dataset vero su disco: la pagina servita e il modulo della SPA partono da qui. */
function withDataset<T>(use: (rootDir: string) => T): T {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'transport-fuel-'));
  try {
    mkdirSync(path.join(rootDir, 'data'));
    writeFileSync(path.join(rootDir, 'data', 'fuel-prices.json'), JSON.stringify(DATASET));
    return use(rootDir);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
}

const CASES = [
  {
    name: 'permesso G / B',
    tableId: 'permit-net-comparison',
    element: <PermitCompare />,
    served: (locale: Locale) => renderPermitComparison(PERMIT_COMPARISON_PATH, locale)!,
  },
  {
    name: 'NASpI / cassa svizzera',
    tableId: 'unemployment-comparison',
    element: <FrontierGuide activeSection="unemployment" />,
    served: (locale: Locale) => renderUnemploymentComparison(UNEMPLOYMENT_COMPARISON_PATH, locale)!,
  },
  {
    name: 'treno / auto',
    tableId: 'transport-comparison',
    element: <TransportCalculator />,
    served: (locale: Locale) => withDataset((rootDir) => renderTransportComparison(TRANSPORT_COMPARISON_PATH, locale, rootDir)!),
  },
];

afterEach(cleanup);

describe.each(CASES)('confronto nella SPA: $name', ({ tableId, element, served }) => {
  it.each(LOCALES)('%s: stessi blocchi della pagina servita', async (locale) => {
    state.locale = locale;
    const { container } = render(<Suspense fallback={null}>{element}</Suspense>);
    await waitFor(() => expect(container.querySelector(`#${tableId}`)).not.toBeNull());
    const expected = document.createElement('div');
    expected.innerHTML = served(locale).join('');
    const shown = container.querySelector(`#${tableId}`)!.closest('[role="region"]')!.parentElement!;
    expect(shown.innerHTML).toBe(expected.innerHTML);
    expect(container.querySelectorAll(`#${tableId}`)).toHaveLength(1);
  });
});

describe('prezzo della benzina per la SPA', () => {
  it('il modulo della build contiene le cifre della pagina servita', () => {
    withDataset((rootDir) => {
      const plugin = transportCarFuelPlugin(rootDir) as unknown as {
        resolveId: (id: string) => string | null;
        load: (id: string) => string | null;
      };
      const code = plugin.load(plugin.resolveId(TRANSPORT_CAR_FUEL_ID)!)!;
      expect(JSON.parse(code.replace(/^export default |;\n$/g, ''))).toEqual(readCarFuel(rootDir));
      expect(readCarFuel(rootDir)).not.toBeNull();
      expect(plugin.resolveId('altro')).toBeNull();
      expect(plugin.load('altro')).toBeNull();
    });
  });

  it('senza dataset il modulo vale null e la build prosegue', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const plugin = transportCarFuelPlugin(path.join(tmpdir(), 'cartella-che-non-esiste')) as unknown as { load: (id: string) => string | null };
    expect(plugin.load(`\0${TRANSPORT_CAR_FUEL_ID}`)).toBe('export default null;\n');
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe('i testi accanto alla tabella non la contraddicono', () => {
  it.each(LOCALES)('%s: 13 settimane per la NASpI e nessuna forchetta di premi LAMal superata', async (locale) => {
    const guide = Object.values(await import(`../services/locales/${locale}-guide.ts`))[0] as Record<string, string>;
    expect(guide['guide.unemployment.it.who2']).toContain(String(NASPI_2026.MIN_WEEKS_REQUIRED));
    expect(served13(locale)).toContain(` ${NASPI_2026.MIN_WEEKS_REQUIRED} `);
    expect(guide['guide.permitCompare.intro.p1']).not.toMatch(/\b200\b.*\b600\b/);
    expect(Object.keys(guide).filter((key) => key.startsWith('guide.unemployment.comparison.'))).toEqual([]);
  });
});

function served13(locale: Locale): string {
  return renderUnemploymentComparison(UNEMPLOYMENT_COMPARISON_PATH, locale)![2].replace(/[‑ ]/g, ' ');
}
