/**
 * Permesso G / permesso B a parità di lordo: netti e punto di pareggio dal motore.
 *
 * Il pareggio NON è una soglia unica: cambia con il premio di cassa malati, la
 * famiglia e il comune di residenza (nell'elenco dell'Accordo o no). Qui si calcola
 * come intervallo, mai a mano.
 */
import { DEFAULT_INPUTS } from '../../constants';
import { calculateSimulation } from '../../services/calculationService';
import { FISCAL_EXAMPLES_AGE, FISCAL_EXAMPLES_FX } from '../../services/fiscalExamples2026';
import { formatInteger } from '../../services/seo/simulationFaq';
import { BUILD_TARIFF_YEAR } from './buildTariffYear';

export type PermitLocale = 'it' | 'en' | 'de' | 'fr';
export type PermitZone = 'WITHIN_20KM' | 'OVER_20KM';

type PermitYear = 2026 | 2027;

/**
 * Premi LAMal mensili per anno, UFSP, adulti da 26 anni con franchigia 300.
 *
 * `ticino`: chi ABITA in Ticino, cioè il costo del permesso B, dal più basso (modello
 * con telemedicina) al più alto (modello standard), tutte le regioni; figli con
 * franchigia 0. Chi lavora è già assicurato contro gli infortuni dal datore; il
 * coniuge senza lavoro e i figli no. Fonte: data/health-premiums/<anno>.json.
 *
 * `italy`: chi abita in Italia e da frontaliere (permesso G) ha scelto la LAMal, senza
 * infortuni, nessun modello alternativo. Fonte: data/health-premiums-eu/<anno>.json.
 */
export const PERMIT_PREMIUMS = {
  2026: {
    ticino: {
      employee: { low: 512.1, high: 768.7 },
      adultNotEmployed: { low: 539, high: 826.5 },
      child: { low: 118.6, high: 223.7 },
    },
    italy: { low: 279, high: 487.2 },
  },
  2027: {
    ticino: {
      employee: { low: 540.7, high: 802.7 },
      adultNotEmployed: { low: 569.2, high: 858.9 },
      child: { low: 125.3, high: 250.5 },
    },
    italy: { low: 306.9, high: 509.4 },
  },
} as const;

/**
 * Anno di premi, tariffa e testi, che cambiano insieme. I premi 2027 valgono dalle 00:00
 * UTC del 1° gennaio, un'ora dopo la tariffa: in quell'ora la pagina resta tutta 2026.
 */
export const permitYear = (now: number = Date.now(), tariffYear: number = BUILD_TARIFF_YEAR): PermitYear =>
  tariffYear >= 2027 && now >= Date.UTC(2027, 0, 1) ? 2027 : 2026;

export const PERMIT_YEAR: PermitYear = permitYear();
const { ticino: TICINO_PREMIUMS, italy: ITALY_RESIDENT_PREMIUMS } = PERMIT_PREMIUMS[PERMIT_YEAR];

/** Come si cura il frontaliere: nel servizio sanitario italiano (nessun premio) o con la LAMal. */
export type PermitGHealth = 'ssn' | 'lamal';

type Household = 'single' | 'family-one-income' | 'family-two-incomes';
type Bound = 'low' | 'high';

const HOUSEHOLD_INPUTS = {
  single: { maritalStatus: 'SINGLE', children: 0, spouseWorks: false },
  'family-one-income': { maritalStatus: 'MARRIED', children: 2, spouseWorks: false },
  'family-two-incomes': { maritalStatus: 'MARRIED', children: 2, spouseWorks: true },
} as const;

export function annualPremiumCHF(household: Household, bound: Bound): number {
  const { employee, adultNotEmployed, child } = TICINO_PREMIUMS;
  if (household === 'single') return employee[bound] * 12;
  const spouse = household === 'family-two-incomes' ? employee : adultNotEmployed;
  return (employee[bound] + spouse[bound] + 2 * child[bound]) * 12;
}

/** Netti annui prima della cassa malati: nuovo frontaliere, 30 anni, tariffa di PERMIT_YEAR. */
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
    ticinoWithholdingTaxYear: PERMIT_YEAR,
    expensesCH: [],
    expensesIT: [],
  });
  return { g: result.itResident.netIncomeAnnual, b: result.chResident.netIncomeAnnual };
}

/**
 * Lordo da cui B, pagata la LAMal del Ticino, lascia quanto G (arrotondato a 500 CHF).
 * Con `lamal` anche G paga il suo premio, più basso contro più basso e più alto contro
 * più alto; vale solo per il single, perché il coniuge non segue la scelta di chi lavora.
 */
export function breakEvenGrossCHF(zone: PermitZone, household: Household, bound: Bound, gHealth: PermitGHealth = 'ssn'): number {
  if (gHealth === 'lamal' && household !== 'single') throw new Error('pareggio G/B con LAMal: calcolato solo per il single');
  const premium = annualPremiumCHF(household, bound) - (gHealth === 'lamal' ? ITALY_RESIDENT_PREMIUMS[bound] * 12 : 0);
  const advantage = (gross: number): number => {
    const { g, b } = permitNets(gross, zone, household);
    return b - premium - g;
  };
  let low = 30_000;
  let high = 200_000;
  if (advantage(low) >= 0 || advantage(high) <= 0) throw new Error(`pareggio G/B fuori intervallo: ${zone} ${household} ${bound} ${gHealth}`);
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
  /** Netto G di chi resta nel servizio sanitario italiano. */
  readonly g: number;
  /** Netto G dopo il premio più alto e più basso per chi abita in Italia. */
  readonly gLamalLow: number;
  readonly gLamalHigh: number;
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
    const gLamalLow = round100(nets.g - ITALY_RESIDENT_PREMIUMS.high * 12);
    const gLamalHigh = round100(nets.g - ITALY_RESIDENT_PREMIUMS.low * 12);
    return { gross, g, gLamalLow, gLamalHigh, bLow, bHigh, gapLow: bLow - g, gapHigh: bHigh - g };
  });
}

export interface PermitBreakEven {
  readonly cases: readonly PermitCase[];
  readonly single: { readonly low: number; readonly high: number };
  /** Single che da frontaliere paga la LAMal per residenti in Italia. */
  readonly singleLamal: { readonly low: number; readonly high: number };
  /** Dal caso più favorevole a B (un reddito, premi bassi) al meno favorevole (due redditi, premi alti). */
  readonly family: { readonly low: number; readonly high: number };
}

function permitBreakEven(zone: PermitZone): PermitBreakEven {
  return {
    cases: permitCases(zone),
    single: { low: breakEvenGrossCHF(zone, 'single', 'low'), high: breakEvenGrossCHF(zone, 'single', 'high') },
    singleLamal: {
      low: breakEvenGrossCHF(zone, 'single', 'low', 'lamal'),
      high: breakEvenGrossCHF(zone, 'single', 'high', 'lamal'),
    },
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
  /** Pareggio del single che da frontaliere paga la LAMal. */
  readonly singleLamal: string;
  /** Vantaggio di B nel caso CHF 80.000, premi inclusi. */
  readonly gap80: string;
  /** Premio mensile di chi abita in Ticino (permesso B). */
  readonly premium: string;
  /** Premio mensile di chi abita in Italia e ha scelto la LAMal (permesso G). */
  readonly premiumItaly: string;
  readonly premiumYear: string;
  /** `premium` in forma breve, per il riquadro. */
  readonly premiumTile: string;
  readonly fx: string;
}

interface PermitText {
  readonly range: (low: string, high: string) => string;
  readonly caption: Record<PermitZone, string>;
  readonly headers: readonly [string, string, string, string, string];
  readonly footnote: (f: PermitTextFigures) => string;
  readonly advice: Record<PermitZone, (f: PermitTextFigures) => string>;
  readonly salaryAnswer: (f: PermitTextFigures) => string;
  readonly offerAnswer: (f: PermitTextFigures) => string;
}

const TEXT: Record<PermitLocale, PermitText> = {
  it: {
    range: (low, high) => `da ${low} a ${high}`,
    caption: {
      WITHIN_20KM: `Quattro casi ${PERMIT_YEAR}, netto annuo dopo la cassa malati: G in un comune dell’elenco e B (single, 30 anni, nuovo frontaliere)`,
      OVER_20KM: `Quattro casi ${PERMIT_YEAR}, netto annuo dopo la cassa malati: G in un comune fuori dall’elenco e B (single, 30 anni)`,
    },
    headers: ['Lordo annuo', 'G con SSN', 'G con LAMal', 'B con LAMal del Ticino', 'Differenza B − G con SSN'],
    footnote: (f) => `Calcolato dal simulatore: imposta alla fonte del Ticino ${PERMIT_YEAR}, cambio fisso degli esempi 1 CHF = ${f.fx} €. Permesso B: LAMal di chi abita in Ticino, ${f.premium} CHF al mese per un adulto con franchigia 300, dal modello con telemedicina allo standard. G con SSN: nessun premio. G con LAMal: ${f.premiumItaly} CHF al mese per chi abita in Italia, franchigia unica 300. Premi UFSP ${PERMIT_YEAR}, senza infortuni; con la LAMal il pareggio confronta il più basso con il più basso e il più alto con il più alto. Affitto e trasporti sono esclusi.`,
    advice: {
      WITHIN_20KM: (f) => `Non c'è una soglia unica. Per un nuovo frontaliere single che resta nel SSN i due netti si pareggiano con un lordo ${f.single}, secondo il premio LAMal del Ticino; con coniuge e 2 figli ${f.family}. Se da frontaliere hai scelto la LAMal, il pareggio di un single scende: ${f.singleLamal}. Sottrai poi la differenza di affitto. Il vecchio frontaliere che abita in un comune dell’elenco paga già le imposte solo in Svizzera: con il G gli resta sempre di più.`,
      OVER_20KM: (f) => `Non c'è una soglia unica. Se abiti in un comune fuori dall’elenco e resti nel SSN, da single i due netti si pareggiano con un lordo ${f.single}, secondo il premio LAMal del Ticino; con coniuge e 2 figli ${f.family}. Se da frontaliere hai scelto la LAMal, il pareggio di un single scende: ${f.singleLamal}. Sottrai poi la differenza di affitto prima di decidere.`,
    },
    salaryAnswer: (f) => `Dipende da cassa malati, famiglia e affitto. Pagata la LAMal del Ticino, il permesso B pareggia per un single con un lordo ${f.single}, se da frontaliere restava nel SSN; ${f.singleLamal}, se da frontaliere pagava la LAMal. Con coniuge e 2 figli nel SSN il pareggio va ${f.family}, secondo i premi e se lavora anche il coniuge (le sue imposte non sono contate). L'affitto svizzero sposta il pareggio più in alto.`,
    offerAnswer: (f) => `Con il permesso G il netto cambia poco se il tuo comune non è nell’elenco: il credito d'imposta compensa quasi tutto. Se invece ti trasferisci, da single il permesso B pareggia con un lordo ${f.single}, pagata la LAMal del Ticino e prima dell'affitto, rispetto a un frontaliere nel SSN. Usa il simulatore per il tuo caso.`,
  },
  en: {
    range: (low, high) => `${low} to ${high}`,
    caption: {
      WITHIN_20KM: `Four ${PERMIT_YEAR} cases, annual net after health insurance: G in a listed municipality and B (single, aged 30, new cross-border worker)`,
      OVER_20KM: `Four ${PERMIT_YEAR} cases, annual net after health insurance: G outside the listed municipalities and B (single, aged 30)`,
    },
    headers: ['Annual gross', 'G with Italian SSN', 'G with LAMal', 'B with Ticino LAMal', 'Difference B − G with SSN'],
    footnote: (f) => `Calculated by the simulator: Ticino tax at source ${PERMIT_YEAR}, fixed example rate CHF 1 = €${f.fx}. Permit B: LAMal for people living in Ticino, CHF ${f.premium} per month for an adult with a 300 deductible, from the telemedicine model to the standard model. G with the Italian SSN: no premium. G with LAMal: CHF ${f.premiumItaly} per month for people living in Italy, single deductible of 300. FOPH premiums ${PERMIT_YEAR}, without accident cover; the LAMal break-even compares lowest with lowest and highest with highest. Rent and transport are excluded.`,
    advice: {
      WITHIN_20KM: (f) => `There is no single threshold. For a single new cross-border worker who stays in the Italian SSN, the two net figures match at ${f.single} gross, depending on the Ticino LAMal premium; with a spouse and 2 children, at ${f.family}. If you chose LAMal as a cross-border worker, break-even for a single person falls to ${f.singleLamal}. Then subtract the difference in rent. “Old” cross-border workers living in a listed municipality are already taxed only in Switzerland, so they always keep more with a G permit.`,
      OVER_20KM: (f) => `There is no single threshold. If you live outside the listed municipalities and stay in the Italian SSN, the two net figures match for a single person at ${f.single} gross, depending on the Ticino LAMal premium; with a spouse and 2 children, at ${f.family}. If you chose LAMal as a cross-border worker, break-even for a single person falls to ${f.singleLamal}. Then subtract the difference in rent before deciding.`,
    },
    salaryAnswer: (f) => `It depends on health cover, family and rent. After the Ticino LAMal premium, a B permit breaks even for a single person at ${f.single} gross compared with a G permit under the Italian SSN, or at ${f.singleLamal} compared with a G permit under LAMal. With a spouse and 2 children in the SSN, break-even is ${f.family}, depending on premiums and on whether the spouse also works (their own tax is not counted). Swiss rent pushes break-even higher.`,
    offerAnswer: (f) => `With a G permit, net pay changes little if your municipality is not on the list, because the tax credit offsets almost everything. If you move instead, a single person with a B permit breaks even at ${f.single} gross after the Ticino LAMal premium and before rent, compared with a cross-border worker in the Italian SSN. Use the simulator for your own case.`,
  },
  de: {
    range: (low, high) => `${low} bis ${high}`,
    caption: {
      WITHIN_20KM: `Vier Fälle ${PERMIT_YEAR}, Jahresnetto nach Krankenkasse: G in einer Gemeinde der Liste und B (ledig, 30 Jahre, neuer Grenzgänger)`,
      OVER_20KM: `Vier Fälle ${PERMIT_YEAR}, Jahresnetto nach Krankenkasse: G ausserhalb der Gemeinden der Liste und B (ledig, 30 Jahre)`,
    },
    headers: ['Jahresbrutto', 'G mit SSN', 'G mit KVG', 'B mit Tessiner KVG-Prämie', 'Differenz B − G mit SSN'],
    footnote: (f) => `Vom Simulator berechnet: Tessiner Quellensteuer ${PERMIT_YEAR}, fester Beispielkurs 1 CHF = ${f.fx} €. Bewilligung B: KVG-Prämie für Wohnsitz im Tessin, CHF ${f.premium} im Monat für Erwachsene mit Franchise 300, vom Telemedizin- bis zum Standardmodell. G mit dem italienischen SSN: keine Prämie. G mit KVG: CHF ${f.premiumItaly} im Monat für Wohnsitz in Italien, einzige Franchise 300. BAG-Prämien ${PERMIT_YEAR}, ohne Unfalldeckung; mit der KVG vergleicht der Gleichstand die tiefste mit der tiefsten und die höchste mit der höchsten Prämie. Miete und Fahrkosten sind nicht enthalten.`,
    advice: {
      WITHIN_20KM: (f) => `Es gibt keine feste Schwelle. Für ledige neue Grenzgänger, die im italienischen SSN bleiben, sind beide Nettobeträge bei ${f.single} brutto gleich, je nach Tessiner KVG-Prämie; mit Ehepartner und 2 Kindern bei ${f.family}. Wer als Grenzgänger die KVG gewählt hat, ist als ledige Person schon bei ${f.singleLamal} gleichauf. Ziehen Sie danach den Mietunterschied ab. Alte Grenzgänger, die in einer Gemeinde der Liste wohnen, zahlen schon heute nur in der Schweiz Steuern: Mit G bleibt ihnen immer mehr.`,
      OVER_20KM: (f) => `Es gibt keine feste Schwelle. Wer ausserhalb der Gemeinden der Liste wohnt und im italienischen SSN bleibt, ist als ledige Person bei ${f.single} brutto gleichauf, je nach Tessiner KVG-Prämie; mit Ehepartner und 2 Kindern bei ${f.family}. Wer als Grenzgänger die KVG gewählt hat, ist als ledige Person schon bei ${f.singleLamal} gleichauf. Ziehen Sie danach den Mietunterschied ab, bevor Sie entscheiden.`,
    },
    salaryAnswer: (f) => `Das hängt von Krankenversicherung, Familie und Miete ab. Nach der Tessiner KVG-Prämie ist die Bewilligung B für Ledige bei ${f.single} brutto gleichauf mit G im italienischen SSN und bei ${f.singleLamal} mit G in der KVG. Mit Ehepartner und 2 Kindern im SSN liegt der Punkt bei ${f.family}, je nach Prämien und je nachdem, ob auch der Ehepartner arbeitet (dessen Steuern sind nicht eingerechnet). Die Schweizer Miete verschiebt den Punkt nach oben.`,
    offerAnswer: (f) => `Mit der Bewilligung G ändert sich das Netto wenig, wenn Ihre Gemeinde nicht auf der Liste steht, weil die Steueranrechnung fast alles ausgleicht. Bei einem Umzug ist die Bewilligung B für Ledige bei ${f.single} brutto gleichauf, nach der Tessiner KVG-Prämie und vor der Miete, verglichen mit Grenzgängern im italienischen SSN. Rechnen Sie Ihren Fall im Simulator.`,
  },
  fr: {
    range: (low, high) => `de ${low} à ${high}`,
    caption: {
      WITHIN_20KM: `Quatre cas ${PERMIT_YEAR}, net annuel après l’assurance maladie : G dans une commune de la liste et B (célibataire, 30 ans, nouveau frontalier)`,
      OVER_20KM: `Quatre cas ${PERMIT_YEAR}, net annuel après l’assurance maladie : G hors des communes de la liste et B (célibataire, 30 ans)`,
    },
    headers: ['Brut annuel', 'G avec le SSN', 'G avec la LAMal', 'B avec la LAMal du Tessin', 'Différence B − G avec le SSN'],
    footnote: (f) => `Calculé par le simulateur : impôt à la source du Tessin ${PERMIT_YEAR}, change fixe des exemples 1 CHF = ${f.fx} €. Permis B : LAMal des personnes domiciliées au Tessin, ${f.premium} CHF par mois pour un adulte avec franchise 300, du modèle avec télémédecine au modèle standard. G avec le SSN italien : aucune prime. G avec la LAMal : ${f.premiumItaly} CHF par mois pour les personnes domiciliées en Italie, franchise unique de 300. Primes OFSP ${PERMIT_YEAR}, sans couverture accidents ; avec la LAMal, l’équilibre compare la plus basse à la plus basse et la plus haute à la plus haute. Loyer et transports exclus.`,
    advice: {
      WITHIN_20KM: (f) => `Il n’y a pas de seuil unique. Pour un nouveau frontalier célibataire qui reste au SSN italien, les deux nets s’égalisent avec un brut ${f.single}, selon la prime LAMal du Tessin ; avec conjoint et 2 enfants, ${f.family}. Si vous avez choisi la LAMal comme frontalier, l’équilibre d’un célibataire descend : ${f.singleLamal}. Déduisez ensuite l’écart de loyer. L’ancien frontalier qui habite dans une commune de la liste n’est déjà imposé qu’en Suisse : le permis G lui laisse toujours davantage.`,
      OVER_20KM: (f) => `Il n’y a pas de seuil unique. Si vous habitez hors des communes de la liste et restez au SSN italien, les deux nets s’égalisent pour un célibataire avec un brut ${f.single}, selon la prime LAMal du Tessin ; avec conjoint et 2 enfants, ${f.family}. Si vous avez choisi la LAMal comme frontalier, l’équilibre d’un célibataire descend : ${f.singleLamal}. Déduisez ensuite l’écart de loyer avant de décider.`,
    },
    salaryAnswer: (f) => `Cela dépend de l’assurance maladie, de la famille et du loyer. Après la prime LAMal du Tessin, le permis B arrive à l’équilibre pour un célibataire avec un brut ${f.single} face à un permis G au SSN italien, ou ${f.singleLamal} face à un permis G avec la LAMal. Avec conjoint et 2 enfants au SSN, l’équilibre va ${f.family}, selon les primes et selon que le conjoint travaille ou non (ses impôts ne sont pas comptés). Le loyer suisse relève ce point d’équilibre.`,
    offerAnswer: (f) => `Avec le permis G, le net change peu si votre commune n’est pas dans la liste, car le crédit d’impôt compense presque tout. Si vous déménagez, le permis B arrive à l’équilibre pour un célibataire avec un brut ${f.single}, après la prime LAMal du Tessin et avant le loyer, par rapport à un frontalier au SSN italien. Utilisez le simulateur pour votre cas.`,
  },
};

function figures(locale: PermitLocale, zone: PermitZone): PermitTextFigures {
  const { range } = TEXT[locale];
  const n = (value: number): string => formatInteger(value, locale);
  const { cases, single, singleLamal, family } = PERMIT_BREAK_EVEN[zone];
  const case80 = cases.find(({ gross }) => gross === 80_000);
  if (!case80) throw new Error('permitBreakEven: manca il caso CHF 80.000');
  return {
    single: range(`CHF ${n(single.low)}`, n(single.high)),
    singleTile: `CHF ${n(single.low)}–${n(single.high)}`,
    singleLamal: range(`CHF ${n(singleLamal.low)}`, n(singleLamal.high)),
    family: range(`CHF ${n(family.low)}`, n(family.high)),
    gap80: range(signed(case80.gapLow, locale), signed(case80.gapHigh, locale)),
    premium: range(n(TICINO_PREMIUMS.employee.low), n(TICINO_PREMIUMS.employee.high)),
    premiumItaly: range(cents(ITALY_RESIDENT_PREMIUMS.low, locale), cents(ITALY_RESIDENT_PREMIUMS.high, locale)),
    premiumTile: `${n(TICINO_PREMIUMS.employee.low)}-${n(TICINO_PREMIUMS.employee.high)}`,
    premiumYear: range(n(annualPremiumCHF('single', 'low')), n(annualPremiumCHF('single', 'high'))),
    fx: locale === 'en' ? String(FISCAL_EXAMPLES_FX) : String(FISCAL_EXAMPLES_FX).replace('.', ','),
  };
}

const cents = (value: number, locale: PermitLocale): string =>
  value.toFixed(2).replace('.', locale === 'it' || locale === 'fr' ? ',' : '.');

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
          `~CHF ${n(row.gLamalLow)}–${n(row.gLamalHigh)}`,
          `~CHF ${n(row.bLow)}–${n(row.bHigh)}`,
          text.range(signed(row.gapLow, locale), signed(row.gapHigh, locale)),
        ],
      })),
      footnote: text.footnote(f),
    },
  };
}
