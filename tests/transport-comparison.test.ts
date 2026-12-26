import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { build as viteBuild } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import {
  carFuelFromDataset,
  fuelVersusAnnualPass,
  renderTransportComparisonBlocks,
} from '../build-plugins/comparisons/transportComparison';
import {
  readCarFuel,
  renderTransportComparison,
  TRANSPORT_CAR_FUEL_MODULE,
  transportCarFuelPlugin,
} from '../build-plugins/comparisons/transportCarFuel';
import { ARCOBALENO_LUGANO_COMO } from '../services/arcobalenoFares';
import { formatInteger } from '../services/seo/simulationFaq';
import { emitStaticPages } from './utils/emitStaticPages';

const PATH = '/vivere-in-ticino/trasporti-frontalieri/';
const ROUTES = {
  it: PATH,
  en: '/en/living-in-ticino/cross-border-transport/',
  de: '/de/leben-im-tessin/grenzpendler-verkehr/',
  fr: '/fr/vivre-au-tessin/transports-frontaliers/',
} as const;
const LOCALES = ['it', 'en', 'de', 'fr'] as const;

const dataset = (avgPriceEur: number) => ({
  municipalities: [{ municipality: 'Como', italy: { avgPriceEur } }],
  sources: { italy: { priceSnapshotDate: '2026-12-21' }, exchangeRate: { chfPerEur: 0.9277 } },
});

describe('confronto treno / auto Como–Lugano', () => {
  it('fissa le cifre lette sul listino Arcobaleno del 13.12.2026', () => {
    expect(ARCOBALENO_LUGANO_COMO).toEqual({ validFrom: '2026-12-13', monthlyCHF: 177, annualCHF: 1677 });
  });

  it('calcola la benzina di 20 giorni: 1.200 km, 78 litri', () => {
    const fuel = carFuelFromDataset(dataset(2))!;
    expect(fuel.monthlyEUR).toBeCloseTo(156, 6);
    expect(fuel.monthlyCHF).toBeCloseTo(156 * 0.9277, 6);
  });

  it('non sostituisce un prezzo mancante', () => {
    expect(carFuelFromDataset({})).toBeNull();
    expect(carFuelFromDataset({ ...dataset(2), sources: {} })).toBeNull();
    for (const locale of LOCALES) {
      const text = renderTransportComparisonBlocks(locale, null).join('');
      expect(text).toContain('id="transport-comparison"');
      expect(text).not.toMatch(/undefined|NaN|null/);
    }
  });

  it('il verdetto segue il prezzo della benzina', () => {
    const pass = ARCOBALENO_LUGANO_COMO.annualCHF / 12;
    expect(fuelVersusAnnualPass(pass * 0.9)).toBe('lower');
    expect(fuelVersusAnnualPass(pass * 1.04)).toBe('similar');
    expect(fuelVersusAnnualPass(pass * 1.1)).toBe('higher');
    const verdict = (price: number) => renderTransportComparisonBlocks('it', carFuelFromDataset(dataset(price)))[1];
    expect(verdict(1.5)).toContain('L’auto conviene solo se');
    expect(verdict(1.95)).toContain('quasi quanto l’abbonamento annuale');
    expect(verdict(2.4)).toContain('più dell’abbonamento annuale');
  });

  it('la pagina emessa cita listino, prezzo e data del dataset nelle quattro lingue', async () => {
    const source = JSON.parse(readFileSync('data/fuel-prices.json', 'utf8'));
    const fuel = carFuelFromDataset(source)!;
    const pages = await emitStaticPages(PATH, Object.values(ROUTES), ['data/fuel-prices.json']);
    for (const locale of LOCALES) {
      const html = pages[ROUTES[locale]];
      const blocks = renderTransportComparison(PATH, locale, process.cwd())!;
      for (const block of blocks.slice(1, 4)) expect(html, locale).toContain(block);
      expect(html.match(/<table\b/g), locale).toHaveLength(1);
      expect(blocks[1]).toContain(`CHF ${formatInteger(ARCOBALENO_LUGANO_COMO.monthlyCHF, locale)}`);
      expect(blocks[2]).toContain(`CHF ${formatInteger(ARCOBALENO_LUGANO_COMO.annualCHF, locale)}`);
      expect(blocks[2]).toContain(`CHF ${formatInteger(fuel.monthlyCHF, locale)}`);
      expect(blocks[3]).toContain(String(Number(fuel.priceDate.slice(0, 4))));
      // Vecchie cifre senza fonte, in contraddizione con il listino.
      expect(html, locale).not.toMatch(/150-280|300-500|1\.450|3\.995|4\.500-6\.000/);
    }
  });

  it('i moduli dei confronti usati dal browser non portano con sé Node', async () => {
    const bundle = await build({
      stdin: {
        contents: ['permitComparison', 'unemploymentComparison', 'transportComparison']
          .map((name) => `export * from './build-plugins/comparisons/${name}';`).join('\n'),
        resolveDir: process.cwd(),
      },
      alias: { '@': process.cwd() },
      bundle: true, write: false, metafile: true, platform: 'browser', format: 'esm', logLevel: 'silent',
    });
    expect(Object.keys(bundle.metafile.inputs).filter((file) => /^node:|fuel-prices/.test(file))).toEqual([]);
  });
});

describe('prezzo della benzina per la SPA', () => {
  /** Una build vera di Vite sul modulo del sito: prova che il plugin lo sostituisce. */
  async function builtModule(rootDir: string): Promise<string> {
    const result = await viteBuild({
      configFile: false,
      logLevel: 'silent',
      root: path.resolve(import.meta.dirname, '..'),
      publicDir: false,
      plugins: [transportCarFuelPlugin(rootDir)],
      build: { write: false, minify: false, lib: { entry: TRANSPORT_CAR_FUEL_MODULE, formats: ['es'] } },
    });
    return ([result].flat()[0] as { output: { code: string }[] }).output[0].code;
  }

  it('la build scrive nel modulo le cifre della pagina servita', async () => {
    const rootDir = mkdtempSync(path.join(tmpdir(), 'transport-fuel-'));
    try {
      mkdirSync(path.join(rootDir, 'data'));
      writeFileSync(path.join(rootDir, 'data', 'fuel-prices.json'), JSON.stringify(dataset(1.9)));
      const fuel = readCarFuel(rootDir);
      expect(fuel).not.toBeNull();
      const { default: built } = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(await builtModule(rootDir))}`);
      expect(built).toEqual(fuel);
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('senza dataset il modulo vale null e la build prosegue', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { load } = transportCarFuelPlugin(path.join(tmpdir(), 'cartella-che-non-esiste')) as unknown as { load: (id: string) => string | null };
    expect(load(`/repo/${TRANSPORT_CAR_FUEL_MODULE}`)).toBe('export default null;\n');
    expect(load('/repo/services/altro.ts')).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe('benzina in Ticino per il calcolatore', () => {
  const observedAt = '2026-12-26T13:38:26.957Z';
  const station = (extra: Record<string, unknown>) =>
    ({ canton: 'TI', source: 'tcs', observedAt, sp95PriceChf: 1.7, priceStatus: { sp95: 'available' }, ...extra });

  it('media solo i prezzi disponibili del Ticino letti nell’ultima acquisizione', () => {
    const fuel = carFuelFromDataset({
      ...dataset(2),
      national: {
        source: { sourceId: 'tcs', observedAt },
        stations: [
          station({ sp95PriceChf: 1.6 }),
          station({ sp95PriceChf: 1.8 }),
          station({ canton: 'ZH', sp95PriceChf: 9 }),
          station({ observedAt: '2026-12-01T00:00:00Z', sp95PriceChf: 9 }),
          station({ priceStatus: { sp95: 'unavailable' }, sp95PriceChf: 9 }),
          station({ sp95PriceChf: null }),
        ],
      },
    })!;
    expect(fuel.swiss!.pricePerLitreCHF).toBeCloseTo(1.7, 6);
    expect(fuel.swiss!.priceDate).toBe('2026-12-26');
  });

  it('senza campione svizzero lascia il campo vuoto e il confronto resta', () => {
    expect(carFuelFromDataset(dataset(2))!.swiss).toBeNull();
  });
});
