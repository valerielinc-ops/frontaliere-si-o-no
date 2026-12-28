/**
 * Per-station SEO page redesign — regression tests for the 2026-05-18 layout.
 *
 * We test the public surface (`generateFuelStationPages`) with a minimal
 * synthetic dataset, then assert the emitted HTML carries every above-the-fold
 * affordance the redesign introduces. This keeps the tests resilient to
 * helper-function refactors as long as the rendered output remains correct.
 */

import { describe, expect, it } from 'vitest';
import { buildFuelIndexPaginationPath, generateFuelIndexPages } from '../build-plugins/fuelStationIndexPages';
import { generateFuelStationPages } from '../build-plugins/fuelDailyPagesPlugin';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import { buildStationSlug as _buildStationSlugJsRaw } from '../scripts/lib/fuel-station-slug.mjs';
import { buildStationSlug as buildStationSlugTs } from '../build-plugins/fuelDailyData';
import { htmlAttr } from './utils/htmlAttr';

// `.mjs` has no `.d.ts` companion, so TS infers strict-required object props.
// At runtime the JS twin accepts undefined/null/missing fields exactly like
// the TS version — wrap it in a typed pass-through so the parity test can
// share a single fixture type with the TS function.
const buildStationSlugJs: typeof buildStationSlugTs = (opts) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (_buildStationSlugJsRaw as unknown as (o: unknown) => string)(opts as any);

const TODAY = new Date('2026-05-18T06:00:00Z');

interface SyntheticStation {
  id: string;
  brand: string;
  name: string;
  address: string;
  sp95PriceChf: number;
  dieselPriceChf?: number;
  lat?: number;
  lng?: number;
  updatedAt?: string;
}

function buildDataset(stations: SyntheticStation[]) {
  return {
    generatedAt: TODAY.toISOString(),
    municipalities: [
      {
        municipality: 'Como',
        province: 'CO',
        swiss: {
          nearbyStations: stations,
        },
      },
    ],
  };
}

/** Three Chiasso stations spanning cheaper/median/premium so we get rank + delta variance. */
const STATIONS: SyntheticStation[] = [
  {
    id: '1',
    brand: 'Migrol',
    name: 'Migrol Chiasso',
    address: 'Via Cantonale 5, 6830 Chiasso',
    sp95PriceChf: 1.85,
    dieselPriceChf: 1.95,
    lat: 45.836,
    lng: 9.033,
    updatedAt: '2026-05-18',
  },
  {
    id: '2',
    brand: 'Silo',
    name: 'Silo Via Emilio Bossi',
    address: 'Via Emilio Bossi 19, 6830 Chiasso',
    sp95PriceChf: 1.9,
    dieselPriceChf: 2.0,
    lat: 45.8349,
    lng: 9.0311,
    updatedAt: '2026-05-18',
  },
  {
    id: '3',
    brand: 'Esso',
    name: 'Esso Chiasso',
    address: 'Via Vela 10, 6830 Chiasso',
    sp95PriceChf: 1.95,
    dieselPriceChf: 2.1,
    lat: 45.838,
    lng: 9.029,
    updatedAt: '2026-05-18',
  },
];

function render() {
  return generateFuelStationPages({
    dataset: buildDataset(STATIONS),
    today: TODAY,
    history: [],
    // Pass rootDir so resolveBrandLogoUrl can find public/images/brands/{slug}.svg
    rootDir: process.cwd(),
  });
}

function indexOfMatch(html: string, pattern: RegExp): number {
  return html.search(pattern);
}

describe('Per-station page redesign — hero', () => {
  it('emits an above-the-fold hero card with brand name, price, and CHF/Diesel currency label', () => {
    const pages = render();
    const path = '/prezzi-diesel/chiasso/stazioni/migrol-via-cantonale/';
    expect(pages[path]).toBeDefined();
    const html = pages[path];
    expect(html).toMatch(htmlAttr('aria-label', 'Migrol Chiasso'));
    // Class-extract migration (2026-05-20): the hero-price font-size:clamp(...) rule
    // moved from inline `style=` to a content-hashed class in seo-static.css. The
    // assertion accepts EITHER the legacy inline form or the new `class="s-..."` form.
    expect(html).toMatch(/(font-size:clamp\(2\.2rem,6vw,3rem\);font-weight:800|class=["']?s-[A-Za-z0-9_-]+["']?)[^>]*>1,950</);
    expect(html).toContain('CHF/litro · Diesel');
  });

  it('places the rank chip BEFORE long editorial prose (mobile-first ordering)', () => {
    const pages = render();
    const html = pages['/prezzi-diesel/chiasso/stazioni/silo-via-emilio-bossi/'];
    // Hero card aria-label format is "{brand} {city}"
    const idxHero = indexOfMatch(html, htmlAttr('aria-label', 'Silo Chiasso'));
    const idxAdvice = html.indexOf('data-station-advice');
    const idxLocation = indexOfMatch(html, htmlAttr('aria-labelledby', 'stationLocation'));
    const idxReview = indexOfMatch(html, htmlAttr('aria-labelledby', 'stationReview'));
    expect(idxHero).toBeGreaterThan(0);
    expect(idxAdvice).toBeGreaterThan(idxHero);
    expect(idxLocation).toBeGreaterThan(idxAdvice);
    expect(idxReview).toBeGreaterThan(idxLocation);
  });

  it('renders the rank chip with a link back to the zone classifica', () => {
    const pages = render();
    const html = pages['/prezzi-diesel/chiasso/stazioni/migrol-via-cantonale/'];
    // Rank chip: <a href=".../prezzi-diesel/chiasso/oggi/" ...>…1° su 3 a Chiasso…</a>
    // The href appears MANY times in the page (breadcrumbs, related, back-link),
    // so we match the rank-text specifically and check it sits inside an <a> with
    // the classifica href anywhere within the surrounding ~600 chars.
    expect(html).toContain('1° su 3 a Chiasso');
    const rankIdx = html.indexOf('1° su 3 a Chiasso');
    // ~800 chars to clear the inline lucide SVG markup between href and rank label.
    const window = html.slice(Math.max(0, rankIdx - 1200), rankIdx);
    expect(window).toMatch(htmlAttr('href', 'https://frontaliereticino.ch/prezzi-diesel/chiasso/oggi/'));
  });

  it('uses lucide SVG icons (no emoji) for trophy/map-pin/navigation/bar-chart in the hero', () => {
    const pages = render();
    const html = pages['/prezzi-diesel/chiasso/stazioni/migrol-via-cantonale/'];
    // Lucide trophy SVG signature path
    expect(html).toContain('<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/>');
    // Lucide navigation/triangle polygon
    expect(html).toContain('<polygon points="3 11 22 2 13 21 11 13 3 11"/>');
    // Lucide bar-chart-3 signature
    expect(html).toContain('<path d="M3 3v18h18"/>');
    // No raw emoji should remain in the hero area
    const heroChunk = html.slice(indexOfMatch(html, htmlAttr('aria-label', 'Migrol Chiasso')), html.indexOf('data-station-advice'));
    expect(heroChunk).not.toMatch(/🏆|📍|🚗|📊|📌|🧭/);
  });
});

describe('Per-station page redesign — brand logo', () => {
  it('uses /images/brands/{slug}.svg when a real logo exists for the brand', () => {
    const pages = render();
    const html = pages['/prezzi-diesel/chiasso/stazioni/migrol-via-cantonale/'];
    expect(html).toMatch(htmlAttr('src', '/images/brands/migrol.svg'));
    expect(html).toMatch(htmlAttr('alt', 'Migrol'));
  });

  it('falls back to a monogram chip when no brand SVG is on disk (Silo)', () => {
    const pages = render();
    const html = pages['/prezzi-diesel/chiasso/stazioni/silo-via-emilio-bossi/'];
    // Silo has no logo file — monogram chip with first letter "S"
    expect(html).not.toMatch(htmlAttr('src', '/images/brands/silo.svg'));
    expect(html).toMatch(/border-radius:14px;background:var\(--color-accent-subtle\)[^>]*flex-shrink:0">S</);
  });
});

describe('Per-station page redesign — advice banner', () => {
  it('renders a SUCCESS-tone advice when the station beats the zone average', () => {
    const pages = render();
    // Migrol diesel 1.95 vs zone avg ((1.95+2.0+2.1)/3) = 2.017 → -0.067 → success
    const html = pages['/prezzi-diesel/chiasso/stazioni/migrol-via-cantonale/'];
    expect(html).toContain('data-station-advice');
    expect(html).toMatch(/data-station-advice[^>]*background:var\(--color-success-subtle\)/);
    expect(html).toMatch(/Buona scelta/);
    // No double "CHF CHF"
    expect(html).not.toMatch(/CHF CHF\/litro/);
  });

  it('renders a DANGER-tone advice when the station is more expensive than the zone average', () => {
    const pages = render();
    // Esso diesel 2.10 vs avg 2.017 → +0.083 → danger
    const html = pages['/prezzi-diesel/chiasso/stazioni/esso-via-vela/'];
    expect(html).toMatch(/data-station-advice[^>]*background:var\(--color-danger-subtle\)/);
    expect(html).toMatch(/Attenzione/);
  });
});

describe('Per-station page redesign — location card', () => {
  it('embeds a lazy OpenStreetMap iframe with bbox + marker derived from the station coords', () => {
    const pages = render();
    const html = pages['/prezzi-diesel/chiasso/stazioni/migrol-via-cantonale/'];
    expect(html).toContain('<iframe');
    expect(html).toMatch(htmlAttr('loading', 'lazy'));
    expect(html).toContain('openstreetmap.org/export/embed.html');
    expect(html).toMatch(/marker=45\.836000%2C9\.033000/);
    expect(html).toMatch(/bbox=9\.02700%2C45\.83000%2C9\.03900%2C45\.84200/);
  });

  it('renders Google Maps + Waze action links with the canonical URL schemes', () => {
    const pages = render();
    const html = pages['/prezzi-diesel/chiasso/stazioni/migrol-via-cantonale/'];
    expect(html).toContain('https://www.google.com/maps/search/?api=1&amp;query=45.836000,9.033000');
    expect(html).toContain('https://www.waze.com/ul?ll=45.836000%2C9.033000&amp;navigate=yes');
  });

  it('uses a responsive 2-col grid (auto-fit minmax 320px) so desktop gets map | info side-by-side', () => {
    const pages = render();
    const html = pages['/prezzi-diesel/chiasso/stazioni/migrol-via-cantonale/'];
    // Old behavior used `minmax(0,1fr)` (always 1 col); new behavior uses
    // `repeat(auto-fit, minmax(320px, 1fr))` so containers >640px wrap to 2.
    //
    // Class-extract migration (2026-05-20): the grid rule moved from inline
    // style to a content-hashed class in public/assets/seo-static.css. The
    // assertion now checks that EITHER the legacy inline declaration is
    // present in HTML, OR the corresponding class (whose CSS rule contains
    // the same declaration) is referenced — verified against the source CSS.
    const cssRules = require('node:fs').readFileSync(
      require('node:path').resolve(__dirname, '..', 'public', 'assets', 'seo-static.css'),
      'utf-8',
    );
    const inlineHit = html.includes('grid-template-columns:repeat(auto-fit,minmax(320px,1fr))');
    if (inlineHit) {
      expect(inlineHit).toBe(true);
    } else {
      // Extract referenced s-* classes from html, then verify at least one
      // of them resolves to the expected grid rule in seo-static.css.
      const classMatches = [...html.matchAll(/\bclass=(?:"(?:[^"]* )?(s-[A-Za-z0-9_-]+)"|'(?:[^']* )?(s-[A-Za-z0-9_-]+)'|(s-[A-Za-z0-9_-]+))/g)]
        .map((m) => m[1] || m[2] || m[3]);
      const targetClass = classMatches.find((c) => {
        const rule = new RegExp(`\\.${c}\\s*\\{[^}]*grid-template-columns:repeat\\(auto-fit,minmax\\(320px,1fr\\)\\)`, 'm');
        return rule.test(cssRules);
      });
      expect(targetClass, 'no extracted class matched the 320px auto-fit grid rule').toBeDefined();
    }
    // The page-level critical CSS legitimately reserves a single-column grid
    // for `main.seo-static-content` (first-paint CLS handoff fix,
    // SEO_STATIC_GRID_RESERVE_CSS in build-plugins/shared/criticalCss.ts) — an
    // unrelated element. Strip that rule before asserting the LOCATION CARD did
    // not regress to the old always-1-col `minmax(0,1fr)` grid, so the card
    // guard does not collide with the page-shell reservation.
    const htmlSansStaticMainGrid = html.replace(/main\.seo-static-content\s*\{[^}]*\}/g, '');
    expect(htmlSansStaticMainGrid).not.toContain('grid-template-columns:minmax(0,1fr)');
  });

  it('flags external links with aria-label, ↗ marker, and an OSM fallback text link', () => {
    const pages = render();
    const html = pages['/prezzi-diesel/chiasso/stazioni/migrol-via-cantonale/'];
    // aria-label includes the "(apre in una nuova scheda)" suffix
    expect(html).toMatch(htmlAttr('aria-label', 'Apri in Google Maps (apre in una nuova scheda)'));
    expect(html).toMatch(htmlAttr('aria-label', 'Apri in Waze (apre in una nuova scheda)'));
    expect(html).toMatch(htmlAttr('aria-label', 'Apri su OpenStreetMap (apre in una nuova scheda)'));
    // Visible ↗ marker (decorative, aria-hidden) appears next to each external CTA
    expect(html).toMatch(/aria-hidden=["']?true["']?[^>]*>↗/);
    // OSM text fallback link points to the full openstreetmap.org marker URL
    expect(html).toMatch(htmlAttr('href', 'https://www.openstreetmap.org/?mlat=45.836000&amp;mlon=9.033000#map=17/45.836000/9.033000'));
  });

  it('omits the location card entirely when the station has no lat/lng', () => {
    const noGeo: SyntheticStation = {
      ...STATIONS[0],
      id: '999',
      address: 'Via Test 1, 6830 Chiasso',
      brand: 'TestBrand',
      name: 'TestBrand Test',
      lat: undefined,
      lng: undefined,
    };
    const pages = generateFuelStationPages({
      dataset: buildDataset([...STATIONS, noGeo]),
      today: TODAY,
      history: [],
    });
    const html = pages['/prezzi-diesel/chiasso/stazioni/testbrand-via-test/'];
    expect(html).toBeDefined();
    expect(html).not.toMatch(htmlAttr('aria-labelledby', 'stationLocation'));
    expect(html).not.toContain('openstreetmap.org/export');
  });
});

describe('Per-station page redesign — history chart', () => {
  it('omits the chart card when no history snapshots are provided', () => {
    const pages = generateFuelStationPages({
      dataset: buildDataset(STATIONS),
      today: TODAY,
      history: [],
    });
    const html = pages['/prezzi-diesel/chiasso/stazioni/migrol-via-cantonale/'];
    expect(html).not.toMatch(htmlAttr('aria-labelledby', 'stationHistory'));
  });

  it('falls back to the zone chart with disclaimer when station-level history is sparse', () => {
    // 3 snapshots, zone averages only (no `stations` field) → zone fallback.
    const history = [
      { date: '2026-05-15', zones: { chiasso: { diesel: 2.05, benzina: 1.88 }, mendrisio: {}, lugano: {}, bellinzona: {}, locarno: {} } } as never,
      { date: '2026-05-16', zones: { chiasso: { diesel: 2.04, benzina: 1.88 }, mendrisio: {}, lugano: {}, bellinzona: {}, locarno: {} } } as never,
      { date: '2026-05-17', zones: { chiasso: { diesel: 2.03, benzina: 1.88 }, mendrisio: {}, lugano: {}, bellinzona: {}, locarno: {} } } as never,
    ];
    const pages = generateFuelStationPages({
      dataset: buildDataset(STATIONS),
      today: TODAY,
      history,
    });
    const html = pages['/prezzi-diesel/chiasso/stazioni/migrol-via-cantonale/'];
    expect(html).toMatch(htmlAttr('aria-labelledby', 'stationHistory'));
    expect(html).toContain('Andamento prezzo nella zona Chiasso');
    expect(html).toMatch(/non ancora disponibile/);
  });

  it('renders the per-station chart when ≥3 snapshots carry station-level prices', () => {
    const slug = 'migrol-via-cantonale';
    const history = [
      { date: '2026-05-15', zones: { chiasso: { diesel: 2.05 }, mendrisio: {}, lugano: {}, bellinzona: {}, locarno: {} }, stations: { [slug]: { diesel: 1.92, benzina: 1.83 } } } as never,
      { date: '2026-05-16', zones: { chiasso: { diesel: 2.04 }, mendrisio: {}, lugano: {}, bellinzona: {}, locarno: {} }, stations: { [slug]: { diesel: 1.94, benzina: 1.84 } } } as never,
      { date: '2026-05-17', zones: { chiasso: { diesel: 2.03 }, mendrisio: {}, lugano: {}, bellinzona: {}, locarno: {} }, stations: { [slug]: { diesel: 1.95, benzina: 1.85 } } } as never,
    ];
    const pages = generateFuelStationPages({
      dataset: buildDataset(STATIONS),
      today: TODAY,
      history,
    });
    const html = pages[`/prezzi-diesel/chiasso/stazioni/${slug}/`];
    expect(html).toContain('Andamento prezzo di Migrol');
    expect(html).not.toContain('Pagina generata · 18 maggio 2026');
    expect(html).not.toMatch(/non ancora disponibile/);
  });

  it('does not append the page generation time under the chart card', () => {
    const history = [
      { date: '2026-05-15', zones: { chiasso: { diesel: 2.05 }, mendrisio: {}, lugano: {}, bellinzona: {}, locarno: {} } } as never,
      { date: '2026-05-16', zones: { chiasso: { diesel: 2.04 }, mendrisio: {}, lugano: {}, bellinzona: {}, locarno: {} } } as never,
      { date: '2026-05-17', zones: { chiasso: { diesel: 2.03 }, mendrisio: {}, lugano: {}, bellinzona: {}, locarno: {} } } as never,
    ];
    const pages = generateFuelStationPages({
      dataset: buildDataset(STATIONS),
      today: TODAY,
      history,
    });
    const html = pages['/prezzi-diesel/chiasso/stazioni/migrol-via-cantonale/'];
    expect(html).not.toContain('Pagina generata · 18 maggio 2026');
    expect(html).not.toContain('Ultimo aggiornamento: 2026-05-18');
  });
});

describe('Per-station slug parity — TS plugin vs JS snapshot writer', () => {
  // Two implementations exist (TS in build-plugins, JS in scripts/lib) because
  // .mjs scripts cannot import .ts files. They MUST agree byte-for-byte or
  // snapshots and renderer-side lookups will drift and silently fall back to
  // the zone chart for every page.
  const FIXTURES: Array<{ brand?: string | null; name?: string | null; address?: string | null }> = [
    { brand: 'Migrol', name: 'Migrol Chiasso', address: 'Via Cantonale 5, 6830 Chiasso' },
    { brand: 'Coop Pronto', name: 'Coop Pronto', address: 'Viale Cassarate 17A, 6900 Lugano' },
    { brand: 'BP', name: 'BP', address: 'Via del Breggia 1, 6830 Chiasso' },
    { brand: 'UNDEFINED', name: 'Silo Via Emilio Bossi', address: 'Via Emilio Bossi 19, 6830 Chiasso' },
    { brand: '', name: 'Esso Mendrisio', address: 'Strada Cantonale 3' },
    { brand: 'Eni', name: '', address: "Via D'Annunzio 4, 6900 Lugano" },
    { brand: 'Tamoil', name: 'Tamoil 24h', address: 'Via Passeggiata 2' },
    { brand: null, name: null, address: null },
  ];

  it.each(FIXTURES)('produces identical slugs for %o', (fx) => {
    const ts = buildStationSlugTs(fx);
    const js = buildStationSlugJs(fx);
    expect(js).toBe(ts);
  });
});

describe('National Swiss fuel index', () => {
  it('puts TI and its municipality groups first without dropping stations', () => {
    const station = (canton: string | null, name: string, address: string) => ({
      canton, name, address, brand: '',
    });
    const stations = [
      station('ZH', 'Zurich row', '8000 Zürich'),
      station('AG', 'Aargau row', '5000 Aarau'),
      station('TI', 'Chiasso row', '6830 Chiasso'),
      station('TI', 'Mendrisio row', '6850 Mendrisio'),
      station('TI', 'Lugano row', '6900 Lugano'),
      station('TI', 'Locarno row', '6600 Locarno'),
      station('TI', 'Bellinzona row', '6500 Bellinzona'),
      station('TI', 'Unknown Ticino row', ''),
      station('GR', 'Moesano row', '6535 Roveredo'),
      station(null, 'Unresolved canton row', ''),
    ];
    const pages = generateFuelIndexPages({
      today: TODAY,
      swissStations: [],
      italianStations: [],
      swissNationalSnapshot: {
        scope: 'national',
        provider: 'Fixture',
        coverageType: 'provider-snapshot',
        inventoryCompleteness: 'not-verified',
        stations,
      },
    });
    for (const fuel of ['benzina', 'diesel'] as const) {
      const html = pages[buildFuelIndexPaginationPath('it', fuel, 'swissStations', 1)];
      const headings = [...html.matchAll(/<h3[^>]*id=(?:"|')?zone-(canton-[a-z-]+)/g)].map((match) => match[1]);
      expect(headings).toEqual([
        'canton-ti-mendrisiotto', 'canton-ti-luganese', 'canton-ti-locarnese',
        'canton-ti-bellinzonese', 'canton-ti-other', 'canton-ag', 'canton-gr',
        'canton-zh', 'canton-unresolved',
      ]);
      for (const { name } of stations) expect(html.split(`>${name}</strong>`)).toHaveLength(2);
      expect(html).toContain('Altre stazioni ticinesi');
    }
  });
});
