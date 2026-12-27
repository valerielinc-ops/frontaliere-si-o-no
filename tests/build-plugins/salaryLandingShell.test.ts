import { describe, it, expect, vi } from 'vitest';

// I netti di riferimento usano sia le tariffe sia i parametri previdenziali 2026.
vi.mock('../../services/pensionYear.mjs', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../services/pensionYear.mjs')>();
  return {
    ...original,
    pensionEditionForDate: (editions: Parameters<typeof original.pensionEditionForDate>[0]) =>
      original.pensionEditionForDate(editions, new Date('2026-01-01T00:00:00Z')),
  };
});

// Il tasso vero cambia ogni giorno con lo snapshot: le cifre esatte di questo
// file si verificano su un tasso fissato.
vi.mock('../../data/exchange-rate-snapshot.json', () => ({ currentRate: 1.096, rateDate: '2026-10-30' }));

import {
  buildSalaryLandingBody,
  _internal,
  type SalaryLocale,
} from '../../build-plugins/shared/salaryLandingShell';
import {
  annualPremiumCHF,
  PERMIT_BREAK_EVEN,
  permitBreakEvenCopy,
  permitNets,
} from '../../build-plugins/shared/permitBreakEven';
import { DEFAULT_INPUTS } from '../../constants';
import { calculateSimulation } from '../../services/calculationService';

vi.mock('@/build-plugins/shared/buildTariffYear', () => ({ BUILD_TARIFF_YEAR: 2026 }));

describe('salaryLandingShell · resolver', () => {
  it('matches every IT hub path emitted under /calcola-stipendio/* (per sitemap-pages.xml)', () => {
    const cases: Array<{ path: string; eyebrowSubstr: string }> = [
      { path: '/calcola-stipendio/nuovi-frontalieri-oltre-20-km', eyebrowSubstr: 'Oltre 20 km' },
      { path: '/calcola-stipendio/simula-busta-paga', eyebrowSubstr: 'Busta paga' },
      { path: '/calcola-stipendio/cosa-cambia-se', eyebrowSubstr: 'What-if' },
      { path: '/calcola-stipendio/confronta-retribuzione-ral', eyebrowSubstr: 'Da RAL' },
      { path: '/calcola-stipendio/quanto-guadagneresti-in-svizzera', eyebrowSubstr: 'Quiz' },
      { path: '/calcola-stipendio/simula-cambio-residenza', eyebrowSubstr: 'Simulatore residenza' },
      { path: '/calcola-stipendio/stima-bonus-frontaliere', eyebrowSubstr: 'Bonus' },
      { path: '/calcola-stipendio/verifica-congedo-parentale', eyebrowSubstr: 'Congedo parentale' },
    ];
    for (const c of cases) {
      const r = _internal.resolveScenarioData(c.path);
      expect(r.locale).toBe('it');
      expect(r.data.eyebrow).toContain(c.eyebrowSubstr);
    }
  });

  it('parses salary-tier paths with all variants (IT) and 4-locale prefixes', () => {
    const cases: Array<{ path: string; ral: number; variant: string; locale: SalaryLocale }> = [
      { path: '/calcola-stipendio/stipendio-netto-60000-chf', ral: 60, variant: 'base', locale: 'it' },
      { path: '/calcola-stipendio/stipendio-netto-80000-chf-nuovo-frontaliere-2026', ral: 80, variant: 'new', locale: 'it' },
      { path: '/calcola-stipendio/stipendio-netto-100000-chf-vecchio-frontaliere', ral: 100, variant: 'old', locale: 'it' },
      { path: '/calcola-stipendio/stipendio-netto-60000-chf-sposato-2-figli', ral: 60, variant: 'married', locale: 'it' },
      { path: '/calcola-stipendio/stipendio-netto-80000-chf-residenza-entro-20km', ral: 80, variant: 'within20', locale: 'it' },
      { path: '/calcola-stipendio/stipendio-netto-100000-chf-residenza-oltre-20km', ral: 100, variant: 'over20', locale: 'it' },
      { path: '/en/calculate-salary/net-salary-80000-chf-married-2-children', ral: 80, variant: 'married', locale: 'en' },
      { path: '/de/gehalt-berechnen/nettogehalt-100000-chf-wohnsitz-bis-20km', ral: 100, variant: 'within20', locale: 'de' },
      { path: '/fr/calculer-salaire/salaire-net-60000-chf-ancien-frontalier', ral: 60, variant: 'old', locale: 'fr' },
    ];
    for (const c of cases) {
      const parsed = _internal.parseSalaryTierPath(c.path);
      expect(parsed).not.toBeNull();
      expect(parsed!.ral).toBe(c.ral);
      expect(parsed!.variant).toBe(c.variant);
      expect(parsed!.locale).toBe(c.locale);
    }
  });

  it('resolves all 4 net-comparison scenarios in IT (canonical paths)', () => {
    const cases: Array<{ path: string; eyebrowSubstr: string; columns: number; tiles: number }> = [
      { path: '/calcola-stipendio/confronto-netto-2025-2026-entro-20km', eyebrowSubstr: 'Entro 20 km', columns: 3, tiles: 3 },
      { path: '/calcola-stipendio/confronto-netto-2025-2026-oltre-20km', eyebrowSubstr: 'Oltre 20 km', columns: 2, tiles: 3 },
      { path: '/calcola-stipendio/confronto-permesso-g-vs-b-entro-20km', eyebrowSubstr: 'Permesso G vs B', columns: 5, tiles: 4 },
      { path: '/calcola-stipendio/confronto-permesso-g-vs-b-oltre-20km', eyebrowSubstr: 'Permesso G vs B', columns: 5, tiles: 4 },
    ];
    for (const c of cases) {
      const r = _internal.resolveScenarioData(c.path);
      expect(r.locale).toBe('it');
      expect(r.data.eyebrow).toContain(c.eyebrowSubstr);
      expect(r.data.table?.headers.length).toBe(c.columns);
      expect(r.data.tiles.length).toBe(c.tiles);
      // cron-count-ok: tre FAQ scritte a mano per pagina, non un conteggio dallo snapshot del cambio.
      expect(r.data.faqs?.length).toBe(3);
    }
  });

  // Regression guard for the 2026-05-19 bug: parseNetComparisonPath
  // previously returned null for every non-IT variant, dropping all 12
  // EN/DE/FR scenario URLs into the generic default branch. The sitemap
  // declares hreflang alternates in all 4 locales and dist/ emits HTML
  // for each — the resolver must keep all 16 mappings in sync with
  // services/router.ts REVERSE_SALARY_SUBTAB_BY_LOCALE.
  it('resolves all 4 net-comparison scenarios across EN, DE, FR', () => {
    const cases: Array<{ path: string; locale: SalaryLocale; columns: number; tiles: number }> = [
      // confronto-netto-2025-2026-entro-20km
      { path: '/en/calculate-salary/net-comparison-2025-2026-within-20km', locale: 'en', columns: 3, tiles: 3 },
      { path: '/de/gehalt-berechnen/nettovergleich-2025-2026-bis-20km', locale: 'de', columns: 3, tiles: 3 },
      { path: '/fr/calculer-salaire/comparaison-net-2025-2026-moins-20km', locale: 'fr', columns: 3, tiles: 3 },
      // confronto-netto-2025-2026-oltre-20km
      { path: '/en/calculate-salary/net-comparison-2025-2026-over-20km', locale: 'en', columns: 2, tiles: 3 },
      { path: '/de/gehalt-berechnen/nettovergleich-2025-2026-ueber-20km', locale: 'de', columns: 2, tiles: 3 },
      { path: '/fr/calculer-salaire/comparaison-net-2025-2026-plus-20km', locale: 'fr', columns: 2, tiles: 3 },
      // confronto-permesso-g-vs-b-entro-20km
      { path: '/en/calculate-salary/permit-g-vs-b-comparison-within-20km', locale: 'en', columns: 5, tiles: 4 },
      { path: '/de/gehalt-berechnen/vergleich-bewilligung-g-vs-b-bis-20km', locale: 'de', columns: 5, tiles: 4 },
      { path: '/fr/calculer-salaire/comparaison-permis-g-vs-b-moins-20km', locale: 'fr', columns: 5, tiles: 4 },
      // confronto-permesso-g-vs-b-oltre-20km
      { path: '/en/calculate-salary/permit-g-vs-b-comparison-over-20km', locale: 'en', columns: 5, tiles: 4 },
      { path: '/de/gehalt-berechnen/vergleich-bewilligung-g-vs-b-ueber-20km', locale: 'de', columns: 5, tiles: 4 },
      { path: '/fr/calculer-salaire/comparaison-permis-g-vs-b-plus-20km', locale: 'fr', columns: 5, tiles: 4 },
    ];
    for (const c of cases) {
      const r = _internal.resolveScenarioData(c.path);
      expect(r.locale, `wrong locale for ${c.path}`).toBe(c.locale);
      // Rule comparisons use 3 columns within the zone and 2 outside it;
      // G/B comparisons use 5 numeric columns: SSN and LAMal for G, LAMal for B. Never use the generic default, which would
      // catch unknown paths under /{locale}/{salary-hub}/anything.
      expect(r.data.table?.headers.length, `missing comparison table for ${c.path}`).toBe(c.columns);
      expect(r.data.tiles.length, `wrong tile count for ${c.path}`).toBe(c.tiles);
      // cron-count-ok: tre FAQ scritte a mano per pagina, non un conteggio dallo snapshot del cambio.
      expect(r.data.faqs?.length, `wrong FAQ count for ${c.path}`).toBe(3);
    }
  });

  it('LAMal/SSN FAQ of the permit G vs B landing cites the federal source and the three-month deadline', () => {
    const cases: Array<{ path: string; locale: SalaryLocale; deadline: RegExp }> = [
      { path: '/calcola-stipendio/confronto-permesso-g-vs-b-entro-20km', locale: 'it', deadline: /tre mesi/ },
      { path: '/en/calculate-salary/permit-g-vs-b-comparison-within-20km', locale: 'en', deadline: /three months/ },
      { path: '/de/gehalt-berechnen/vergleich-bewilligung-g-vs-b-bis-20km', locale: 'de', deadline: /drei Monaten/ },
      { path: '/fr/calculer-salaire/comparaison-permis-g-vs-b-moins-20km', locale: 'fr', deadline: /trois mois/ },
    ];
    for (const c of cases) {
      const r = _internal.resolveScenarioData(c.path);
      expect(r.locale, `wrong locale for ${c.path}`).toBe(c.locale);
      const healthFaqs = (r.data.faqs ?? []).filter((faq) => /LAMal/.test(faq.q) && /\bSSN\b/.test(faq.q));
      expect(healthFaqs.length, `no LAMal/SSN FAQ on ${c.path}`).toBeGreaterThan(0);
      for (const faq of healthFaqs) {
        expect(faq.a, `federal source missing on ${c.path}`).toContain('bag.admin.ch');
        expect(faq.a, `three-month deadline missing on ${c.path}`).toMatch(c.deadline);
      }
    }
  });

  it('falls back to a localised generic default for unknown calcola-stipendio paths', () => {
    const r = _internal.resolveScenarioData('/calcola-stipendio/nonexistent');
    expect(r.locale).toBe('it');
    expect(r.data.tiles.length).toBeGreaterThan(0);
    expect(r.data.ctaPrimary.href).toMatch(/calcola-stipendio/);
  });

  it('honours locale prefix detection in the default branch', () => {
    const cases: Array<{ path: string; locale: SalaryLocale; ctaHref: string }> = [
      { path: '/calcola-stipendio/anything', locale: 'it', ctaHref: '/calcola-stipendio/' },
      { path: '/en/calculate-salary/anything', locale: 'en', ctaHref: '/en/calculate-salary/' },
      { path: '/de/gehalt-berechnen/anything', locale: 'de', ctaHref: '/de/gehalt-berechnen/' },
      { path: '/fr/calculer-salaire/anything', locale: 'fr', ctaHref: '/fr/calculer-salaire/' },
    ];
    for (const c of cases) {
      const r = _internal.resolveScenarioData(c.path);
      expect(r.locale).toBe(c.locale);
      expect(r.data.ctaPrimary.href).toBe(c.ctaHref);
    }
  });
});

describe('salaryLandingShell · buildSalaryLandingBody', () => {
  it('emits breadcrumb + eyebrow + H1 + lede + tiles + advice + CTA + table + FAQ + prose', () => {
    const html = buildSalaryLandingBody({
      canonicalPath: '/calcola-stipendio/nuovi-frontalieri-oltre-20-km',
      h1Text: 'Calcolo Tasse Frontalieri Oltre 20 km',
      seoDesc: 'desc',
      editorialHtml: '<p>extra prose</p>',
      navHtml: '<a href="/">Home</a>',
    });
    expect(html).toContain('aria-label="breadcrumb"');
    expect(html).toContain('Fuori dall’Accordo del 2020');
    expect(html).toContain('Calcolo Tasse Frontalieri Oltre 20 km');
    expect(html).toContain('oltre 20 km dal confine');
    expect(html).toContain('Imposta alla fonte CH');
    expect(html).toContain('Consiglio');
    expect(html).toContain('Calcola il tuo netto');
    expect(html).toContain('min-height:44px');
    expect(html).toContain('<table');
    expect(html).toContain('<details');
    expect(html).toContain('Domande frequenti');
    expect(html).toContain('extra prose');
  });

  it('generates no-premium RAL rows with locale formatting and emphasizes CHF 80k', () => {
    const localeTags = ['it-IT', 'en-US', 'de-DE', 'fr-FR'] as const;
    const salaries = [60000, 80000, 100000, 120000] as const;
    const round100 = (value: number) => Math.round(value / 100) * 100;

    for (const tag of localeTags) {
      const expected = salaries.map((ral) => {
        const result = calculateSimulation({
          ...DEFAULT_INPUTS,
          annualIncomeCHF: ral,
          healthInsuranceCHF: 0,
          expensesIT: [],
          expensesCH: [],
        });
        const net = result.itResident.netIncomeAnnual;
        const format = (value: number) => {
          const rounded = round100(value);
          const absolute = Math.abs(rounded);
          if (absolute >= 1000 && absolute < 10000) {
            const separator = new Intl.NumberFormat(tag)
              .formatToParts(10_000)
              .find((part) => part.type === 'group')?.value;
            if (separator) {
              const digits = String(absolute);
              return `${rounded < 0 ? '-' : ''}${digits.slice(0, -3)}${separator}${digits.slice(-3)}`;
            }
          }
          return rounded.toLocaleString(tag);
        };
        return {
          cells: [
            format(ral),
            `~CHF ${format(net / 12)}`,
            `~CHF ${format(net)}`,
            `~EUR ${format(net * result.exchangeRate)}`,
          ],
          ...(ral === 80000 ? { emphasized: true as const } : {}),
        };
      });

      expect(_internal.ralNetRows(tag)).toEqual(expected);
      expect(_internal.ralNetRows(tag).map((row) => row.emphasized ?? false)).toEqual([
        false, true, false, false,
      ]);
    }

    expect(_internal.ralNetRows('it-IT')[1].cells).toEqual([
      '80.000', '~CHF 4.100', '~CHF 49.200', '~EUR 53.900',
    ]);
    expect(_internal.ralNetRows('en-US')[1].cells).toEqual([
      '80,000', '~CHF 4,100', '~CHF 49,200', '~EUR 53,900',
    ]);
    expect(_internal.ralNetRows('de-DE')[1].cells).toEqual([
      '80.000', '~CHF 4.100', '~CHF 49.200', '~EUR 53.900',
    ]);
    expect(_internal.ralNetRows('fr-FR')[1].cells).toEqual([
      '80\u202f000', '~CHF 4\u202f100', '~CHF 49\u202f200', '~EUR 53\u202f900',
    ]);
  });

  it('uses semantic OKLCH tokens, never hardcoded hex colors', () => {
    const html = buildSalaryLandingBody({
      canonicalPath: '/calcola-stipendio/simula-busta-paga',
      h1Text: 'Simula busta paga',
      seoDesc: '',
      editorialHtml: '',
      navHtml: '',
    });
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(html).toContain('var(--color-');
  });

  it('generates a coherent salary-tier table with deterministic numbers (IT)', () => {
    const html = buildSalaryLandingBody({
      canonicalPath: '/calcola-stipendio/stipendio-netto-80000-chf',
      h1Text: 'Stipendio netto 80.000 CHF',
      seoDesc: '',
      editorialHtml: '',
      navHtml: '',
    });
    expect(html).toMatch(/80['. \s]?000/);
    // Net is derived from calculateSimulation (single base variant, WITHIN_20KM, tariff
    // R0 of the official AFC TI 2026 file, LPP on the coordinated salary): CHF 49'175 net /
    // EUR 53'896 at FX 1.096. Re-derived independently from the raw AFC file: source tax
    // 80'000 x 8.90% = 7'120 (monthly 6'666.67 falls in the 8.90% row of R0N), social
    // 8'193.90 (LPP 3.5% x (80'000 - 26'460)), IRPEF residual EUR 17'001 after the
    // proportional Swiss credit.
    expect(html).toMatch(/49['. \s]?175/);
    expect(html).toMatch(/53['. \s]?896/);
  });

  it('shipsh bespoke data for the 4 new orphan hubs', () => {
    for (const slug of ['simula-cambio-residenza', 'stima-bonus-frontaliere', 'verifica-congedo-parentale', 'quanto-guadagneresti-in-svizzera']) {
      const html = buildSalaryLandingBody({
        canonicalPath: `/calcola-stipendio/${slug}`,
        h1Text: slug,
        seoDesc: '',
        editorialHtml: '',
        navHtml: '',
      });
      expect(html).toContain('aria-label="breadcrumb"');
      // Class-extract migration (2026-05-20): inline `style="..."` for the
      // hero clamp font + the 180px auto-fit grid moved to content-hashed
      // classes in public/assets/seo-static.css. Both the CSS rule body and
      // the live rendered class reference are checked so a future hash
      // churn does not silently mask a style removal.
      const cssRules = require('node:fs').readFileSync(
        require('node:path').resolve(__dirname, '..', '..', 'public', 'assets', 'seo-static.css'),
        'utf-8',
      );
      const classMatches = new Set([...html.matchAll(/class="(?:[^"]* )?(s-[A-Za-z0-9_-]+)/g)].map(m => m[1]));
      const hasRule = (snippet: string) => {
        if (html.includes(snippet)) return true;
        return [...classMatches].some((c) => {
          const escapedSnippet = snippet.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const rule = new RegExp(`\\.${c}\\s*\\{[^}]*${escapedSnippet}`);
          return rule.test(cssRules);
        });
      };
      expect(hasRule('clamp(1.8rem'), 'clamp(1.8rem) rule missing from inline html and extracted classes').toBe(true);
      expect(hasRule('minmax(180px,1fr)'), 'minmax(180px,1fr) rule missing from inline html and extracted classes').toBe(true);
      expect(html).toContain('<table');
      expect(html).toContain('<details');
    }
  });
});

describe('salaryLandingShell · salary-tier variants derive from calculateSimulation', () => {
  const VARIANTS = ['base', 'new', 'old', 'married', 'within20', 'over20'] as const;

  it('decomposition reconciles (net == gross - social - source - italian) and uses the real FX rate 1.096', () => {
    for (const ral of [60000, 80000, 100000, 120000]) {
      for (const variant of VARIANTS) {
        const d = _internal.tierDecomposition(ral, variant);
        // Real exchange rate, not the old fabricated 1.05.
        expect(d.fx).toBeCloseTo(1.096, 3);
        // The CHF decomposition reconciles exactly (rounding tolerance ±2 CHF).
        expect(Math.abs(d.gross - d.social - d.source - d.italian - d.net)).toBeLessThanOrEqual(2);
        // `married` (2 children) is the only variant whose gross exceeds the RAL
        // by the CH family allowance (CHF 2.580/child: 215 CHF/month, IAS Ticino); all others gross == RAL.
        if (variant === 'married') {
          expect(d.allowance).toBe(5160);
          expect(d.gross).toBe(ral + 5160);
        } else {
          expect(d.allowance).toBe(0);
          expect(d.gross).toBe(ral);
        }
        // `old` (Swiss-exclusive regime) has no residual Italian IRPEF.
        if (variant === 'old') expect(d.italian).toBe(0);
      }
    }
  });

  it('does NOT use the removed fabricated flat deltas (within20:+1500 / over20:-1500 / married:+2800 / old:+1200)', () => {
    // Old heuristic net for RAL 80k: gross - 15% social - 12%-of-remainder source.
    const ral = 80000;
    const heurSocial = Math.round(ral * 0.15);
    const heurSource = Math.round((ral - heurSocial) * 0.12);
    const heurBaseNet = ral - heurSocial - heurSource;
    const fabricated: Record<string, number> = {
      old: heurBaseNet + 1200,
      married: heurBaseNet + 2800,
      within20: heurBaseNet + 1500,
      over20: heurBaseNet - 1500,
    };
    for (const [variant, fab] of Object.entries(fabricated)) {
      const d = _internal.tierDecomposition(ral, variant as typeof VARIANTS[number]);
      // The real calc must diverge from the fabricated heuristic by a meaningful
      // margin (the worst offender, `married`, was ~16% too high).
      expect(Math.abs(d.net - fab)).toBeGreaterThan(300);
    }
  });

  it('old net (no IT IRPEF) exceeds new net at the same RAL, married reflects allowance + Table C', () => {
    const ral = 80000;
    const newNet = _internal.tierDecomposition(ral, 'new').net;
    const oldNet = _internal.tierDecomposition(ral, 'old').net;
    const marriedNet = _internal.tierDecomposition(ral, 'married').net;
    expect(oldNet).toBeGreaterThan(newNet); // grandfathered keeps more
    // Spot-check the exact calculator-derived figures (guards against drift).
    // Independently re-derived from the raw AFC TI 2026 file (python, no repo code):
    // old = 80'000 - 8'193.90 social - 8'960 (A0N: 11.20%) = 62'846.
    expect(oldNet).toBe(62846);
    // married (2 children, both working) = tariff T2N on 80'000 + 5'160 allowances,
    // allowances excluded from IRPEF, no child deduction (minors): 54'550.
    expect(marriedNet).toBe(54550);
  });

  it('table caption is variant-aware (no "single A0" on old/married pages)', () => {
    const old = _internal.buildSalaryTierData({ ral: 80, variant: 'old' }, 'it');
    const married = _internal.buildSalaryTierData({ ral: 80, variant: 'married' }, 'it');
    const base = _internal.buildSalaryTierData({ ral: 80, variant: 'base' }, 'it');
    expect(base.table.caption).toContain('single A0');
    expect(old.table.caption).toContain('Vecchio frontaliere');
    expect(old.table.caption).not.toContain('single A0');
    expect(married.table.caption).toContain('Sposato 2 figli');
    expect(married.table.caption).not.toContain('single A0');
    // Married gross row owns the family-allowance label and a gross > RAL.
    expect(married.table.rows[0].cells[0]).toContain('assegni familiari');
  });

  it('over-20km hub table delta equals the difference of the two rounded cells (no visible arithmetic contradiction)', () => {
    for (const row of _internal.OVER20_ROWS) {
      expect(row.delta).toBe(row.over - row.within);
    }
  });
});

describe('salaryLandingShell · permesso G vs B dal motore', () => {
  const PAGES = [
    { zone: 'WITHIN_20KM', locale: 'it', path: '/calcola-stipendio/confronto-permesso-g-vs-b-entro-20km' },
    { zone: 'WITHIN_20KM', locale: 'en', path: '/en/calculate-salary/permit-g-vs-b-comparison-within-20km' },
    { zone: 'WITHIN_20KM', locale: 'de', path: '/de/gehalt-berechnen/vergleich-bewilligung-g-vs-b-bis-20km' },
    { zone: 'WITHIN_20KM', locale: 'fr', path: '/fr/calculer-salaire/comparaison-permis-g-vs-b-moins-20km' },
    { zone: 'OVER_20KM', locale: 'it', path: '/calcola-stipendio/confronto-permesso-g-vs-b-oltre-20km' },
    { zone: 'OVER_20KM', locale: 'en', path: '/en/calculate-salary/permit-g-vs-b-comparison-over-20km' },
    { zone: 'OVER_20KM', locale: 'de', path: '/de/gehalt-berechnen/vergleich-bewilligung-g-vs-b-ueber-20km' },
    { zone: 'OVER_20KM', locale: 'fr', path: '/fr/calculer-salaire/comparaison-permis-g-vs-b-plus-20km' },
    { zone: 'WITHIN_20KM', locale: 'it', path: '/calcola-stipendio/simula-cambio-residenza' },
  ] as const;

  it('al pareggio i due netti coincidono, pagata la cassa malati', () => {
    for (const zone of ['WITHIN_20KM', 'OVER_20KM'] as const) {
      const { single, family } = PERMIT_BREAK_EVEN[zone];
      for (const [household, bound, gross] of [
        ['single', 'low', single.low],
        ['single', 'high', single.high],
        ['family-one-income', 'low', family.low],
        ['family-two-incomes', 'high', family.high],
      ] as const) {
        const { g, b } = permitNets(gross, zone, household);
        // L'arrotondamento a 500 CHF di lordo sposta la differenza di poche decine di franchi.
        expect(Math.abs(b - annualPremiumCHF(household, bound) - g), `${zone} ${household} ${bound}`).toBeLessThan(120);
      }
      expect(single.low).toBeLessThan(single.high);
      expect(family.low).toBeGreaterThan(single.high);
    }
  });

  it('per il vecchio frontaliere entro 20 km il netto G resta sopra il B dopo la cassa malati', () => {
    for (const annualIncomeCHF of [50000, 80000, 120000]) {
      const old = calculateSimulation({
        ...DEFAULT_INPUTS, annualIncomeCHF, healthInsuranceCHF: 0, expensesIT: [], expensesCH: [],
        frontierWorkerType: 'OLD', distanceZone: 'WITHIN_20KM',
      });
      expect(old.itResident.netIncomeAnnual).toBeGreaterThan(old.chResident.netIncomeAnnual - annualPremiumCHF('single', 'low'));
    }
  });

  it.each(PAGES)('$path mostra pareggio e casi calcolati, nessuna soglia', ({ zone, locale, path }) => {
    const { data } = _internal.resolveScenarioData(path);
    const copy = permitBreakEvenCopy(locale, zone);
    expect(data.table).toEqual(copy.table);
    expect(data.table!.rows.some((row) => row.emphasized)).toBe(false);
    expect(data.tiles.map((tile) => tile.value)).toContain(copy.singleTile);
    expect(data.advice).toContain(copy.advice);
    const visible = JSON.stringify(data);
    expect(visible).not.toMatch(/80k|60k|3-7k|80[.,  ]000\+|3[.,  ]000\/(?:anno|year|Jahr|an)|quasi sempre|almost always|fast immer|presque toujours|undefined|NaN/);
  });

  it('le pagine G / B non legano il permesso a una distanza e il 730 usa il rigo G4 (S6, D2 e D22)', () => {
    for (const { path } of PAGES.filter(({ path }) => !path.includes('cambio-residenza'))) {
      const { data } = _internal.resolveScenarioData(path);
      const visible = JSON.stringify({ ...data, ctaPrimary: data.ctaPrimary.label, ctaSecondary: data.ctaSecondary?.label });
      expect(visible, path).not.toMatch(/20\s?km/i);
    }
    for (const path of [
      '/calcola-stipendio/confronto-netto-2025-2026-entro-20km',
      '/en/calculate-salary/net-comparison-2025-2026-within-20km',
      '/de/gehalt-berechnen/nettovergleich-2025-2026-bis-20km',
      '/fr/calculer-salaire/comparaison-net-2025-2026-moins-20km',
    ]) {
      const answer = _internal.resolveScenarioData(path).data.faqs!.map((faq) => faq.a).find((a) => a.includes('730'));
      expect(answer, path).toMatch(/G4/);
      expect(answer, path).toMatch(/Redditi Persone fisiche/);
    }
  });

  it('la differenza di ogni riga torna con le cifre mostrate', () => {
    for (const { cases } of Object.values(PERMIT_BREAK_EVEN)) {
      for (const row of cases) {
        expect(row.gapLow).toBe(row.bLow - row.g);
        expect(row.gapHigh).toBe(row.bHigh - row.g);
      }
    }
  });

  it("l'offerta oltre 20 km non cita più una soglia di CHF 90.000", () => {
    for (const [locale, path] of [
      ['it', '/calcola-stipendio/confronto-netto-2025-2026-oltre-20km'],
      ['en', '/en/calculate-salary/net-comparison-2025-2026-over-20km'],
      ['de', '/de/gehalt-berechnen/nettovergleich-2025-2026-ueber-20km'],
      ['fr', '/fr/calculer-salaire/comparaison-net-2025-2026-plus-20km'],
    ] as const) {
      const { data } = _internal.resolveScenarioData(path);
      expect(data.faqs!.map((faq) => faq.a), path).toContain(permitBreakEvenCopy(locale, 'OVER_20KM').offerAnswer);
    }
  });
});
