import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  assertHealthPremiumYoyScale,
  assessYoyScale,
  healthPremiumYoyProblems,
} from '../scripts/lib/health-premium-yoy-scale.mjs';
import { computeTriYearDelta, computeYoyDelta } from '../build-plugins/healthPremiumsData';
import {
  generateHealthPremiumsPages,
  loadItalianPremiums,
  type HealthPremiumsDataset,
} from '../build-plugins/healthPremiumsLandingPlugin';
import { computePremiumLevers } from '../build-plugins/shared/healthPremiumGuides';
import { OFFICIAL_MEAN_PREMIUM_CHANGE_PCT, officialMeanNote } from '../build-plugins/shared/officialPremiumChange';

const ROOT = new URL('..', import.meta.url).pathname;
const snapshot = (year: number) =>
  JSON.parse(readFileSync(`${ROOT}data/health-premiums/${year}.json`, 'utf8')) as HealthPremiumsDataset;
const visible = (html: string) => html
  .replace(/<style[\s\S]*?<\/style>/g, ' ')
  .replace(/&#39;|&#x27;/g, "'");

/** Snapshot finto: dieci casse, premi dei minorenni moltiplicati per `factor`. */
function fixture(year: number, factors: number[]): HealthPremiumsDataset {
  return {
    year,
    insurers: factors.map((_, i) => ({ id: String(i + 1), name: `Cassa ${i + 1}` })),
    premiums: {
      6900: {
        canton: 'TI',
        insurers: Object.fromEntries(factors.map((factor, i) => [String(i + 1), {
          standard: 600,
          byAgeClass: {
            KIN: { standard: 140 * factor },
            JUG: { standard: 420 },
            ERW: { standard: 600 },
          },
        }])),
      },
    },
  } as unknown as HealthPremiumsDataset;
}

describe('scala delle variazioni annue dei premi', () => {
  it('scarta lo sconto dal terzo figlio confrontato con la tariffa ordinaria', () => {
    // Mediana e quota di casse anomale del caso reale (Ticino 2025→2026: +41,54%).
    expect(assessYoyScale([38, 41, 42, 45, 40]).outOfScale).toBe(true);
    // Zugo: la mediana da sola sembrava plausibile, ma un quarto delle casse no.
    expect(assessYoyScale([-9, -8, 10, 13.8, 14, 60, 90, 125]).outOfScale).toBe(true);
  });

  it('ammette i cali reali e una singola cassa che cambia tariffa', () => {
    expect(assessYoyScale([-11.8, -10, -12, -9]).outOfScale).toBe(false);
    expect(assessYoyScale([4, 5, 4, 45]).outOfScale).toBe(false);
    expect(assessYoyScale([])).toMatchObject({ outOfScale: false, medianPct: null });
  });

  it('non pubblica la variazione dei minorenni quando i due anni misurano tariffe diverse', () => {
    const current = fixture(2026, Array(10).fill(1));
    const thirdChild = fixture(2025, Array(10).fill(0.7));
    const ordinary = fixture(2025, Array(10).fill(0.95));

    expect(computeYoyDelta({ current, prior: thirdChild, cantonBagCode: 'TI' })?.byBracket['0-18'] ?? null).toBeNull();
    expect(computeYoyDelta({ current, prior: ordinary, cantonBagCode: 'TI' })!.byBracket['0-18']!.medianPct).toBeCloseTo(5.26, 1);
    expect(computeTriYearDelta({
      current, prior: ordinary, oldest: { ...thirdChild, year: 2024 }, cantonBagCode: 'TI',
    })?.byBracket['0-18'] ?? null).toBeNull();

    expect(healthPremiumYoyProblems(current, thirdChild).join()).toContain('TI KIN 2025→2026');
    expect(() => assertHealthPremiumYoyScale(current, thirdChild)).toThrow(/out of scale/);
    expect(() => assertHealthPremiumYoyScale(current, ordinary)).not.toThrow();
  });

  it('rifiuta due snapshot che non sono di anni consecutivi', () => {
    expect(healthPremiumYoyProblems(fixture(2026, [1]), fixture(2024, [1]))).toHaveLength(1);
  });

  it('serie e riquadro annuo dichiarano la stessa variazione', () => {
    const current = fixture(2026, [1, 1, 1, 1.02]);
    // Una cassa cara esce dal mercato: la mediana di gruppo cambia, le casse rimaste no.
    const prior = fixture(2025, [0.95, 0.95, 0.95, 0.97, 2]);
    const oldest = { ...fixture(2024, [0.9, 0.9, 0.9, 0.92, 1.9]) };
    const yoy = computeYoyDelta({ current, prior, cantonBagCode: 'TI' })!.byBracket['0-18']!;
    const trend = computeTriYearDelta({ current, prior, oldest, cantonBagCode: 'TI' })!.byBracket['0-18']!;
    expect(trend.yoyPct.at(-1)).toBeCloseTo(yoy.medianPct, 1);
  });
});

describe('dati pubblicati', () => {
  const [d2024, d2025, d2026] = [2024, 2025, 2026].map(snapshot);

  it('le tariffe di tutti i cantoni sono confrontabili da un anno all’altro', () => {
    expect(healthPremiumYoyProblems(d2025, d2024)).toEqual([]);
    expect(healthPremiumYoyProblems(d2026, d2025)).toEqual([]);
  });

  it('i minorenni ticinesi crescono del 7,4%, non del 41,5%', () => {
    // UFSP, comunicato del 23.9.2025: minorenni +4,9% in Svizzera, Ticino +7,1% su tutte le fasce.
    const delta = computeYoyDelta({ current: d2026, prior: d2025, cantonBagCode: 'TI' })!;
    expect(delta.byBracket['0-18']!.medianPct).toBeGreaterThan(5);
    expect(delta.byBracket['0-18']!.medianPct).toBeLessThan(10);
  });

  it('i tre anni misurano la tariffa del primo figlio', () => {
    // Aquilana in Ticino, 2025: K1 140.90, K3 70.50. Lo snapshot riportava 70.50.
    for (const [dataset, firstChild] of [[d2024, 119.3], [d2025, 140.9], [d2026, 149.3]] as const) {
      const id = dataset.insurers.find((insurer) => insurer.name === 'Aquilana')!.id;
      const shown = Object.values(dataset.premiums)
        .filter((block) => block.canton === 'TI')
        .map((block) => block.insurers[id]?.byAgeClass?.KIN?.standard);
      expect(shown).toContain(firstChild);
    }
  });

  it('in ogni cantone la mediana dei bambini va nella direzione della media ufficiale', () => {
    // Mediana fra le casse e media degli assicurati non coincidono: lo scarto piu'
    // ampio e' Zugo (−8,4 contro −12,9). Con il terzo figlio era di 34 punti.
    for (const [canton, official] of Object.entries(OFFICIAL_MEAN_PREMIUM_CHANGE_PCT[2026].KIN!)) {
      const median = computeYoyDelta({ current: d2026, prior: d2025, cantonBagCode: canton })!.byBracket['0-18']!.medianPct!;
      expect(Math.sign(median), canton).toBe(Math.sign(official));
      expect(Math.abs(median - official), canton).toBeLessThan(5);
    }
    expect(Object.keys(OFFICIAL_MEAN_PREMIUM_CHANGE_PCT[2026].KIN!)).toHaveLength(26);
    expect(Object.keys(OFFICIAL_MEAN_PREMIUM_CHANGE_PCT[2027].KIN!)).toHaveLength(26);
  });

  it('accanto alla mediana la pagina dice che l’UFSP pubblica la media', () => {
    expect(officialMeanNote('it', 2026, 'TI', 'KIN')).toContain('+7,7 %');
    expect(officialMeanNote('en', 2026, 'ZG', 'KIN')).toContain('−12.9%');
    // Senza la cifra ufficiale non si inventa: resta solo la spiegazione.
    expect(officialMeanNote('de', 2026, 'ZH', 'ERW')).not.toMatch(/\d/);
    expect(officialMeanNote('fr', 2031, 'TI', 'KIN')).not.toMatch(/\d/);
  });

  it('nessuna pagina dice che chi abita in Italia paga il premio cantonale', () => {
    const { pages } = generateHealthPremiumsPages({
      dataset: d2026,
      priorDataset: d2025,
      oldestDataset: d2024,
      italianPremiums: loadItalianPremiums(ROOT, 2026),
      today: new Date(),
    });
    const entries = Object.entries(pages);
    expect(entries.length).toBeGreaterThan(700);
    const falseClaims = [
      /come un residente svizzero/i,
      /same premium as a Swiss resident/i,
      /dieselbe Prämie wie ein Schweizer Einwohner/i,
      /comme un résident suisse/i,
    ];
    const correctClaim: Array<[RegExp, RegExp]> = [
      [/^\/premi-cassa-malati\/ticino\/bambini-0-18\/$/, /premio che la cassa fissa per chi abita in Italia/],
      [/^\/en\/health-insurance-premiums\/ticino\/children-0-18\/$/, /premium (?:the|their|its|each) (?:insurer|fund)[^.]*(?:Italy)/i],
      [/^\/de\/krankenkassenpraemien\/tessin\/kinder-0-18\/$/, /Italien/],
      [/^\/fr\/primes-assurance-maladie\/tessin\/enfants-0-18\/$/, /Italie/],
    ];
    for (const [path, html] of entries) {
      const text = visible(html);
      for (const claim of falseClaims) expect(text, `${path} ${claim}`).not.toMatch(claim);
    }
    for (const [pathPattern, claim] of correctClaim) {
      const found = entries.find(([path]) => pathPattern.test(path));
      expect(found, String(pathPattern)).toBeDefined();
      expect(visible(found![1]), found![0]).toMatch(claim);
    }
    // Contributo sanitario: al 23.12.2026 non risulta attuato dalle Regioni e la manovra non e' legge.
    for (const [path, claim] of [
      ['/premi-cassa-malati/', 'importo fisso, deciso dalla Regione tra 30 e 150 euro al mese'],
      ['/en/health-insurance-premiums/', 'set by the region at between €30 and €150 a month'],
      ['/de/krankenkassenpraemien/', 'zwischen 30 und 150 Euro pro Monat festlegt'],
      ['/fr/primes-assurance-maladie/', 'décidé par la région entre 30 et 150 euros par mois'],
    ]) expect(visible(pages[path]), path).toContain(claim);
    // Un aumento a doppia cifra dei minorenni era il sintomo del confronto sbagliato.
    for (const [path, html] of entries.filter(([p]) => p.endsWith('/bambini-0-18/'))) {
      const shown = [...visible(html).matchAll(/([+−-])(\d{1,3}),(\d{2}) ?%/g)].map((m) => Number(`${m[2]}.${m[3]}`));
      expect(Math.max(0, ...shown), path).toBeLessThan(30);
    }
  }, 60_000);

  it('le leve di risparmio vengono dalle tariffe della cassa, cantone per cantone', () => {
    const levers = computePremiumLevers((d2026 as { quotes?: never }).quotes, 'TI', 'ERW')!;
    expect(levers).not.toBeNull();
    expect(levers.regions).toBe(2);
    expect(levers.deductibleSaving).toBeGreaterThan(80);
    expect(levers.deductibleSaving).toBeLessThan(160);
    expect(computePremiumLevers(undefined, 'TI', 'ERW')).toBeNull();
  });
});
