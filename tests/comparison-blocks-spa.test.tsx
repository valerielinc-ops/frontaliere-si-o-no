/**
 * I confronti (permesso G/B, disoccupazione, treno/auto, cambio) stanno a schermo una volta
 * sola: nel testo della pagina servita per chi arriva da fuori, disegnati dalla SPA con
 * gli stessi verdetti e le stesse tabelle dopo una navigazione interna.
 */
import React, { Suspense } from 'react';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { StaticPageBody, StaticPageFrameProvider } from '@/components/shared/StaticPageFrame';
import FrontierGuide from '@/components/guide/FrontierGuide';
import PermitCompare from '@/components/guide/PermitCompare';
import TransportCalculator from '@/components/vita/TransportCalculator';
import CurrencyExchange from '@/components/comparators/CurrencyExchange';
import { SECTION_EDITORIAL } from '@/build-plugins/editorialContent';
import { EXCHANGE_COMPARISON_PATH, EXCHANGE_COMPARISON_TABLE_ID } from '@/build-plugins/comparisons/exchangeComparison';
import { renderPermitComparison, PERMIT_COMPARISON_PATH } from '@/build-plugins/comparisons/permitComparison';
import { renderTransportComparison } from '@/build-plugins/comparisons/transportCarFuel';
import { TRANSPORT_COMPARISON_PATH } from '@/build-plugins/comparisons/transportComparison';
import { renderUnemploymentComparison, UNEMPLOYMENT_COMPARISON_PATH } from '@/build-plugins/comparisons/unemploymentComparison';
import { NASPI_2026 } from '@/services/calculationService';
import type { StaticPageFrame } from '@/services/staticPageFrame';
import { emitStaticPages } from './utils/emitStaticPages';

type Locale = 'it' | 'en' | 'de' | 'fr';
const LOCALES: readonly Locale[] = ['it', 'en', 'de', 'fr'];

const DATASET = vi.hoisted(() => ({
  municipalities: [{ municipality: 'Como', italy: { avgPriceEur: 1.9 } }],
  sources: { italy: { priceSnapshotDate: '2026-01-15' }, exchangeRate: { chfPerEur: 0.93 } },
}));
const state = vi.hoisted(() => ({ locale: 'it' }));

vi.mock('@/services/transportCarFuel', async () => {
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
  {
    name: 'commissioni sul cambio',
    tableId: EXCHANGE_COMPARISON_TABLE_ID,
    element: <CurrencyExchange />,
    served: (locale: Locale) => SECTION_EDITORIAL[EXCHANGE_COMPARISON_PATH][locale],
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

  /** Pagina aperta da fuori: `StaticPageBody` conserva il testo servito sotto lo strumento. */
  const openServedPage = (html: string) => {
    state.locale = 'it';
    const copy = document.createElement('article');
    copy.innerHTML = html;
    const body = { nodes: [copy], className: '' };
    const frame: StaticPageFrame = { kind: 'tool', paths: [], heading: null, view: null, body, bodyAfterView: body };
    return render(
      <StaticPageFrameProvider value={frame}>
        <Suspense fallback={<p id="in-attesa" />}>{element}<StaticPageBody /></Suspense>
      </StaticPageFrameProvider>,
    );
  };

  it('pagina servita con la tabella: la SPA non la ripete', async () => {
    const { container } = openServedPage(served('it').join(''));
    await waitFor(() => expect(container.querySelector('[data-static-page="body"]')).not.toBeNull());
    expect(container.querySelector('#in-attesa')).toBeNull();
    expect(container.querySelectorAll(`#${tableId}`)).toHaveLength(1);
    expect(container.querySelector(`#${tableId}`)!.closest('[data-static-page="body"]')).not.toBeNull();
  });

  it('pagina servita da una copia senza la tabella: la disegna la SPA', async () => {
    const { container } = openServedPage('<p>testo</p>');
    await waitFor(() => expect(container.querySelectorAll(`#${tableId}`)).toHaveLength(1));
  });
});

describe('tabella del cambio: stesso testo prima e dopo l’avvio dell’app', () => {
  const ROUTES: Record<Locale, string> = {
    it: '/compara-servizi/cambio-franco-euro/',
    en: '/en/service-comparison/chf-eur-exchange-rate/',
    de: '/de/service-vergleich/chf-eur-wechselkurs/',
    fr: '/fr/comparaison-services/taux-change-chf-eur/',
  };
  const tableCells = (root: ParentNode) =>
    Array.from(root.querySelectorAll(`#${EXCHANGE_COMPARISON_TABLE_ID} :is(caption, th, td)`), (cell) => cell.textContent);

  it('la pagina costruita e la SPA mostrano le stesse celle nelle quattro lingue', async () => {
    const pages = await emitStaticPages(ROUTES.it, Object.values(ROUTES));
    for (const locale of LOCALES) {
      state.locale = locale;
      const built = tableCells(new DOMParser().parseFromString(pages[ROUTES[locale]], 'text/html'));
      const { container } = render(<Suspense fallback={null}><CurrencyExchange /></Suspense>);
      await waitFor(() => expect(tableCells(container), locale).not.toHaveLength(0));
      expect(built, locale).toHaveLength(22); // contratto: didascalia, 3 intestazioni, 6 righe da 3 celle
      expect(tableCells(container), locale).toEqual(built);
      cleanup();
    }
  }, 120_000);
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
