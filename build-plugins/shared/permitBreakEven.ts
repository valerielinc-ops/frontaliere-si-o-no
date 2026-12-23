/**
 * Permesso G / permesso B a parità di lordo: netti e punto di pareggio dal motore.
 *
 * Il pareggio NON è una soglia unica: cambia con il premio di cassa malati, la
 * famiglia e la distanza dal confine. Qui si calcola come intervallo, mai a mano.
 */
import { DEFAULT_INPUTS } from '../../constants';
import { calculateSimulation } from '../../services/calculationService';
import { FISCAL_EXAMPLES_AGE, FISCAL_EXAMPLES_FX } from '../../services/fiscalExamples2026';
import { formatInteger } from '../../services/seo/simulationFaq';

export type PermitLocale = 'it' | 'en' | 'de' | 'fr';
export type PermitZone = 'WITHIN_20KM' | 'OVER_20KM';

/**
 * Premi LAMal mensili più basso e più alto in Ticino nel 2026 (UFSP, tutte le
 * regioni e i modelli). Adulti da 26 anni con franchigia 300, figli con franchigia 0.
 * Chi lavora è già assicurato contro gli infortuni dal datore; il coniuge senza
 * lavoro e i figli no. Fonte: data/health-premiums.json del 20.12.2026.
 */
export const TICINO_PREMIUMS_2026 = {
  employee: { low: 512.1, high: 768.7 },
  adultNotEmployed: { low: 539, high: 826.5 },
  child: { low: 118.6, high: 223.7 },
} as const;

type Household = 'single' | 'family-one-income' | 'family-two-incomes';
type Bound = 'low' | 'high';

const HOUSEHOLD_INPUTS = {
  single: { maritalStatus: 'SINGLE', children: 0, spouseWorks: false },
  'family-one-income': { maritalStatus: 'MARRIED', children: 2, spouseWorks: false },
  'family-two-incomes': { maritalStatus: 'MARRIED', children: 2, spouseWorks: true },
} as const;

export function annualPremiumCHF(household: Household, bound: Bound): number {
  const { employee, adultNotEmployed, child } = TICINO_PREMIUMS_2026;
  if (household === 'single') return employee[bound] * 12;
  const spouse = household === 'family-two-incomes' ? employee : adultNotEmployed;
  return (employee[bound] + spouse[bound] + 2 * child[bound]) * 12;
}

/** Netti annui prima della cassa malati: nuovo frontaliere, 30 anni, tariffa 2026. */
export function permitNets(grossCHF: number, zone: PermitZone, household: Household = 'single'): { g: number; b: number } {
  const result = calculateSimulation({
    ...DEFAULT_INPUTS,
    ...HOUSEHOLD_INPUTS[household],
    annualIncomeCHF: grossCHF,
    healthInsuranceCHF: 0,
    age: FISCAL_EXAMPLES_AGE,
    frontierWorkerType: 'NEW',
    distanceZone: zone,
    customExchangeRate: FISCAL_EXAMPLES_FX,
    ticinoWithholdingTaxYear: 2026,
    expensesCH: [],
    expensesIT: [],
  });
  return { g: result.itResident.netIncomeAnnual, b: result.chResident.netIncomeAnnual };
}

/** Lordo da cui B, pagata la cassa malati, lascia quanto G (arrotondato a 500 CHF). */
export function breakEvenGrossCHF(zone: PermitZone, household: Household, bound: Bound): number {
  const premium = annualPremiumCHF(household, bound);
  const advantage = (gross: number): number => {
    const { g, b } = permitNets(gross, zone, household);
    return b - premium - g;
  };
  let low = 30_000;
  let high = 200_000;
  if (advantage(low) >= 0 || advantage(high) <= 0) throw new Error(`pareggio G/B fuori intervallo: ${zone} ${household} ${bound}`);
  while (high - low > 50) {
    const middle = (low + high) / 2;
    if (advantage(middle) < 0) low = middle;
    else high = middle;
  }
  return Math.round(high / 500) * 500;
}

const PERMIT_CASES_CHF = [50_000, 60_000, 80_000, 100_000] as const;
const round100 = (value: number): number => Math.round(value / 100) * 100;

export interface PermitCase {
  readonly gross: number;
  readonly g: number;
  /** Netto B dopo il premio più alto e dopo il più basso. */
  readonly bLow: number;
  readonly bHigh: number;
  /** Differenze fra le cifre arrotondate, così la riga torna a chi la ricalcola. */
  readonly gapLow: number;
  readonly gapHigh: number;
}

function permitCases(zone: PermitZone): PermitCase[] {
  return PERMIT_CASES_CHF.map((gross) => {
    const nets = permitNets(gross, zone);
    const g = round100(nets.g);
    const bLow = round100(nets.b - annualPremiumCHF('single', 'high'));
    const bHigh = round100(nets.b - annualPremiumCHF('single', 'low'));
    return { gross, g, bLow, bHigh, gapLow: bLow - g, gapHigh: bHigh - g };
  });
}

export interface PermitBreakEven {
  readonly cases: readonly PermitCase[];
  readonly single: { readonly low: number; readonly high: number };
  /** Dal caso più favorevole a B (un reddito, premi bassi) al meno favorevole (due redditi, premi alti). */
  readonly family: { readonly low: number; readonly high: number };
}

function permitBreakEven(zone: PermitZone): PermitBreakEven {
  return {
    cases: permitCases(zone),
    single: { low: breakEvenGrossCHF(zone, 'single', 'low'), high: breakEvenGrossCHF(zone, 'single', 'high') },
    family: {
      low: breakEvenGrossCHF(zone, 'family-one-income', 'low'),
      high: breakEvenGrossCHF(zone, 'family-two-incomes', 'high'),
    },
  };
}

export const PERMIT_BREAK_EVEN: Record<PermitZone, PermitBreakEven> = {
  WITHIN_20KM: permitBreakEven('WITHIN_20KM'),
  OVER_20KM: permitBreakEven('OVER_20KM'),
};

export interface PermitTextFigures {
  readonly single: string;
  /** Lo stesso intervallo in forma breve, per il riquadro. */
  readonly singleTile: string;
  readonly family: string;
  /** Vantaggio di B nel caso CHF 80.000, premi inclusi. */
  readonly gap80: string;
  readonly premium: string;
  readonly premiumYear: string;
  readonly fx: string;
}

interface PermitText {
  readonly range: (low: string, high: string) => string;
  readonly caption: Record<PermitZone, string>;
  readonly headers: readonly [string, string, string, string];
  readonly footnote: (f: PermitTextFigures) => string;
  readonly advice: Record<PermitZone, (f: PermitTextFigures) => string>;
  readonly salaryAnswer: (f: PermitTextFigures) => string;
  readonly offerAnswer: (f: PermitTextFigures) => string;
}

const TEXT: Record<PermitLocale, PermitText> = {
  it: {
    range: (low, high) => `da ${low} a ${high}`,
    caption: {
      WITHIN_20KM: 'Quattro casi 2026, netto annuo: G entro 20 km e B dopo la cassa malati (single, 30 anni, nuovo frontaliere)',
      OVER_20KM: 'Quattro casi 2026, netto annuo: G oltre 20 km e B dopo la cassa malati (single, 30 anni, nuovo frontaliere)',
    },
    headers: ['Lordo annuo', 'Permesso G', 'Permesso B dopo LAMal', 'Differenza a favore di B'],
    footnote: (f) => `Calcolato dal simulatore: imposta alla fonte del Ticino 2026, cambio 1 CHF = ${f.fx} €. LAMal ${f.premium} CHF al mese, premio più basso e più alto in Ticino per adulti con franchigia 300 (UFSP 2026). G coperto dal SSN. Affitto e trasporti sono esclusi.`,
    advice: {
      WITHIN_20KM: (f) => `Non c'è una soglia unica. Per un nuovo frontaliere single i due netti si pareggiano con un lordo ${f.single}, secondo il premio LAMal; con coniuge e 2 figli ${f.family}. Sottrai poi la differenza di affitto. Il vecchio frontaliere paga già le imposte solo in Svizzera: con il G resta sempre avanti.`,
      OVER_20KM: (f) => `Non c'è una soglia unica. Per un nuovo frontaliere single oltre 20 km i due netti si pareggiano con un lordo ${f.single}, secondo il premio LAMal; con coniuge e 2 figli ${f.family}. Sottrai poi la differenza di affitto prima di decidere.`,
    },
    salaryAnswer: (f) => `Dipende da premio LAMal, famiglia e affitto. Pagata la cassa malati, un nuovo frontaliere single va in pari con un lordo ${f.single}. Con coniuge e 2 figli il pareggio va ${f.family}, secondo i premi e se lavora anche il coniuge (le sue imposte non sono contate). L'affitto svizzero sposta il pareggio più in alto.`,
    offerAnswer: (f) => `Con il permesso G il netto oltre 20 km cambia poco rispetto a entro 20 km: il credito d'imposta compensa quasi tutto. Se invece ti trasferisci, da single il permesso B pareggia con un lordo ${f.single}, dopo la cassa malati, prima dell'affitto. Usa il simulatore per il tuo caso.`,
  },
  en: {
    range: (low, high) => `${low} to ${high}`,
    caption: {
      WITHIN_20KM: 'Four 2026 cases, annual net: G within 20 km and B after health insurance (single, aged 30, new cross-border worker)',
      OVER_20KM: 'Four 2026 cases, annual net: G beyond 20 km and B after health insurance (single, aged 30, new cross-border worker)',
    },
    headers: ['Annual gross', 'Permit G', 'Permit B after LAMal', 'Difference in favour of B'],
    footnote: (f) => `Calculated by the simulator: Ticino tax at source 2026, exchange rate CHF 1 = €${f.fx}. LAMal CHF ${f.premium} per month, the lowest and highest premium in Ticino for adults with a 300 deductible (FOPH 2026). G covered by the Italian SSN. Rent and transport are excluded.`,
    advice: {
      WITHIN_20KM: (f) => `There is no single threshold. For a single new cross-border worker, the two net figures match at ${f.single} gross, depending on the LAMal premium; with a spouse and 2 children, at ${f.family}. Then subtract the difference in rent. “Old” cross-border workers are already taxed only in Switzerland, so they always keep more with a G permit.`,
      OVER_20KM: (f) => `There is no single threshold. For a single new cross-border worker beyond 20 km, the two net figures match at ${f.single} gross, depending on the LAMal premium; with a spouse and 2 children, at ${f.family}. Then subtract the difference in rent before deciding.`,
    },
    salaryAnswer: (f) => `It depends on the LAMal premium, family and rent. After health insurance, a single new cross-border worker breaks even at ${f.single} gross. With a spouse and 2 children, break-even is ${f.family}, depending on premiums and on whether the spouse also works (their own tax is not counted). Swiss rent pushes break-even higher.`,
    offerAnswer: (f) => `With a G permit, net pay beyond 20 km is close to net pay within 20 km, because the tax credit offsets almost everything. If you move instead, a single person with a B permit breaks even at ${f.single} gross after health insurance, before rent. Use the simulator for your own case.`,
  },
  de: {
    range: (low, high) => `${low} bis ${high}`,
    caption: {
      WITHIN_20KM: 'Vier Fälle 2026, Jahresnetto: G bis 20 km und B nach Krankenkasse (ledig, 30 Jahre, neuer Grenzgänger)',
      OVER_20KM: 'Vier Fälle 2026, Jahresnetto: G über 20 km und B nach Krankenkasse (ledig, 30 Jahre, neuer Grenzgänger)',
    },
    headers: ['Jahresbrutto', 'Bewilligung G', 'Bewilligung B nach KVG-Prämie', 'Differenz zugunsten B'],
    footnote: (f) => `Vom Simulator berechnet: Tessiner Quellensteuer 2026, Wechselkurs 1 CHF = ${f.fx} €. KVG-Prämie CHF ${f.premium} im Monat, tiefste und höchste Prämie im Tessin für Erwachsene mit Franchise 300 (BAG 2026). G ist über den italienischen SSN versichert. Miete und Fahrkosten sind nicht enthalten.`,
    advice: {
      WITHIN_20KM: (f) => `Es gibt keine feste Schwelle. Für ledige neue Grenzgänger sind beide Nettobeträge bei ${f.single} brutto gleich, je nach KVG-Prämie; mit Ehepartner und 2 Kindern bei ${f.family}. Ziehen Sie danach den Mietunterschied ab. Alte Grenzgänger zahlen schon heute nur in der Schweiz Steuern: Mit G bleibt ihnen immer mehr.`,
      OVER_20KM: (f) => `Es gibt keine feste Schwelle. Für ledige neue Grenzgänger über 20 km sind beide Nettobeträge bei ${f.single} brutto gleich, je nach KVG-Prämie; mit Ehepartner und 2 Kindern bei ${f.family}. Ziehen Sie danach den Mietunterschied ab, bevor Sie entscheiden.`,
    },
    salaryAnswer: (f) => `Das hängt von KVG-Prämie, Familie und Miete ab. Nach der Krankenkasse sind ledige neue Grenzgänger bei ${f.single} brutto gleichauf. Mit Ehepartner und 2 Kindern liegt der Punkt bei ${f.family}, je nach Prämien und je nachdem, ob auch der Ehepartner arbeitet (dessen Steuern sind nicht eingerechnet). Die Schweizer Miete verschiebt den Punkt nach oben.`,
    offerAnswer: (f) => `Mit der Bewilligung G ist das Netto über 20 km fast gleich wie bis 20 km, weil die Steueranrechnung fast alles ausgleicht. Bei einem Umzug ist die Bewilligung B für Ledige nach der Krankenkasse bei ${f.single} brutto gleichauf, vor der Miete. Rechnen Sie Ihren Fall im Simulator.`,
  },
  fr: {
    range: (low, high) => `de ${low} à ${high}`,
    caption: {
      WITHIN_20KM: 'Quatre cas 2026, net annuel : G jusqu’à 20 km et B après l’assurance maladie (célibataire, 30 ans, nouveau frontalier)',
      OVER_20KM: 'Quatre cas 2026, net annuel : G au-delà de 20 km et B après l’assurance maladie (célibataire, 30 ans, nouveau frontalier)',
    },
    headers: ['Brut annuel', 'Permis G', 'Permis B après LAMal', 'Différence en faveur de B'],
    footnote: (f) => `Calculé par le simulateur : impôt à la source du Tessin 2026, change 1 CHF = ${f.fx} €. LAMal ${f.premium} CHF par mois, prime la plus basse et la plus haute au Tessin pour un adulte avec franchise 300 (OFSP 2026). G couvert par le SSN italien. Loyer et transports exclus.`,
    advice: {
      WITHIN_20KM: (f) => `Il n’y a pas de seuil unique. Pour un nouveau frontalier célibataire, les deux nets s’égalisent avec un brut ${f.single}, selon la prime LAMal ; avec conjoint et 2 enfants, ${f.family}. Déduisez ensuite l’écart de loyer. L’ancien frontalier n’est déjà imposé qu’en Suisse : le permis G lui laisse toujours davantage.`,
      OVER_20KM: (f) => `Il n’y a pas de seuil unique. Pour un nouveau frontalier célibataire au-delà de 20 km, les deux nets s’égalisent avec un brut ${f.single}, selon la prime LAMal ; avec conjoint et 2 enfants, ${f.family}. Déduisez ensuite l’écart de loyer avant de décider.`,
    },
    salaryAnswer: (f) => `Cela dépend de la prime LAMal, de la famille et du loyer. Après l’assurance maladie, un nouveau frontalier célibataire arrive à l’équilibre avec un brut ${f.single}. Avec conjoint et 2 enfants, l’équilibre va ${f.family}, selon les primes et selon que le conjoint travaille ou non (ses impôts ne sont pas comptés). Le loyer suisse relève ce point d’équilibre.`,
    offerAnswer: (f) => `Avec le permis G, le net au-delà de 20 km reste proche du net jusqu’à 20 km, car le crédit d’impôt compense presque tout. Si vous déménagez, le permis B arrive à l’équilibre pour un célibataire avec un brut ${f.single} après l’assurance maladie, avant le loyer. Utilisez le simulateur pour votre cas.`,
  },
};

function figures(locale: PermitLocale, zone: PermitZone): PermitTextFigures {
  const { range } = TEXT[locale];
  const n = (value: number): string => formatInteger(value, locale);
  const { cases, single, family } = PERMIT_BREAK_EVEN[zone];
  const case80 = cases.find(({ gross }) => gross === 80_000);
  if (!case80) throw new Error('permitBreakEven: manca il caso CHF 80.000');
  return {
    single: range(`CHF ${n(single.low)}`, n(single.high)),
    singleTile: `CHF ${n(single.low)}–${n(single.high)}`,
    family: range(`CHF ${n(family.low)}`, n(family.high)),
    gap80: `${signed(case80.gapLow, locale)}–${n(case80.gapHigh)}`,
    premium: range(n(TICINO_PREMIUMS_2026.employee.low), n(TICINO_PREMIUMS_2026.employee.high)),
    premiumYear: range(n(annualPremiumCHF('single', 'low')), n(annualPremiumCHF('single', 'high'))),
    fx: locale === 'en' ? String(FISCAL_EXAMPLES_FX) : String(FISCAL_EXAMPLES_FX).replace('.', ','),
  };
}

const signed = (value: number, locale: PermitLocale): string =>
  `${value === 0 ? '' : value < 0 ? '−' : '+'}CHF ${formatInteger(Math.abs(value), locale)}`;

export interface PermitBreakEvenCopy extends PermitTextFigures {
  readonly advice: string;
  readonly salaryAnswer: string;
  readonly offerAnswer: string;
  readonly table: {
    readonly caption: string;
    readonly headers: readonly string[];
    readonly rows: readonly { readonly cells: readonly string[] }[];
    readonly footnote: string;
  };
}

/** Testi e tabella G / B con le cifre del motore, per una lingua e una zona. */
export function permitBreakEvenCopy(locale: PermitLocale, zone: PermitZone): PermitBreakEvenCopy {
  const text = TEXT[locale];
  const f = figures(locale, zone);
  const n = (value: number): string => formatInteger(value, locale);
  return {
    ...f,
    advice: text.advice[zone](f),
    salaryAnswer: text.salaryAnswer(f),
    offerAnswer: text.offerAnswer(f),
    table: {
      caption: text.caption[zone],
      headers: text.headers,
      rows: PERMIT_BREAK_EVEN[zone].cases.map((row) => ({
        cells: [
          `CHF ${n(row.gross)}`,
          `~CHF ${n(row.g)}`,
          `~CHF ${n(row.bLow)}–${n(row.bHigh)}`,
          text.range(signed(row.gapLow, locale), signed(row.gapHigh, locale)),
        ],
      })),
      footnote: text.footnote(f),
    },
  };
}
