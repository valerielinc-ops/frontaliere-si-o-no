import { ARCOBALENO_ANNUAL_FROM_COMO_CHF, ARCOBALENO_ANNUAL_SOURCE_URL, ARCOBALENO_LUGANO_COMO } from '../../services/arcobalenoFares';
import { formatInteger } from '../../services/seo/simulationFaq';
import { formatUpdatedDate } from '../shared/humanDate';
import {
  comparisonHeading,
  comparisonParagraph,
  renderComparisonSources,
  renderComparisonTable,
  type ComparisonLocale,
  type ComparisonSource,
} from './comparisonTable';

export const TRANSPORT_COMPARISON_PATH = '/vivere-in-ticino/trasporti-frontalieri';

/** Ipotesi del tragitto in auto, scritte accanto alle cifre. */
export const CAR_SCENARIO = { oneWayKm: 30, daysPerMonth: 20, litresPer100Km: 6.5 } as const;

/** Vignetta svizzera: quella 2027 vale dal 1.12.2026 al 31.1.2028 (ch.ch). */
const VIGNETTE_CHF = 40;

export interface CarFuel {
  readonly pricePerLitreEUR: number;
  readonly priceDate: string;
  readonly chfPerEur: number;
  readonly monthlyEUR: number;
  readonly monthlyCHF: number;
  /** Media del giorno in Ticino per il calcolatore della SPA; null se il dataset non la contiene. */
  readonly swiss: null | { readonly pricePerLitreCHF: number; readonly priceDate: string };
}

export interface FuelDataset {
  readonly municipalities?: readonly { readonly municipality: string; readonly italy?: { readonly avgPriceEur?: number } }[];
  readonly sources?: {
    readonly italy?: { readonly priceSnapshotDate?: string };
    readonly exchangeRate?: { readonly chfPerEur?: number };
  };
  readonly national?: {
    readonly source?: { readonly sourceId?: string; readonly observedAt?: string | null };
    readonly stations?: readonly {
      readonly canton?: string | null;
      readonly source?: string;
      readonly observedAt?: string | null;
      readonly sp95PriceChf?: number | null;
      readonly priceStatus?: { readonly sp95?: string };
    }[];
  };
}

/**
 * Media della benzina 95 dei distributori del Ticino nell'ultima acquisizione TCS. Stesso
 * filtro delle pagine carburanti: conta solo il prezzo disponibile letto in quella data.
 */
function ticinoPetrol(dataset: FuelDataset): CarFuel['swiss'] {
  const sourceId = dataset.national?.source?.sourceId;
  const observedAt = dataset.national?.source?.observedAt;
  if (!sourceId || !observedAt) return null;
  const prices: number[] = [];
  for (const station of dataset.national?.stations ?? []) {
    if (station.canton !== 'TI' || station.source !== sourceId || station.observedAt !== observedAt) continue;
    if (station.priceStatus?.sp95 !== 'available' || !station.sp95PriceChf || station.sp95PriceChf <= 0) continue;
    prices.push(station.sp95PriceChf);
  }
  if (prices.length === 0) return null;
  return {
    pricePerLitreCHF: prices.reduce((sum, price) => sum + price, 0) / prices.length,
    priceDate: observedAt.slice(0, 10),
  };
}

/** Benzina di un mese di tragitti dal prezzo medio dei distributori di Como; null se il dataset non lo contiene. */
export function carFuelFromDataset(dataset: FuelDataset): CarFuel | null {
  const pricePerLitreEUR = dataset.municipalities?.find(({ municipality }) => municipality === 'Como')?.italy?.avgPriceEur;
  const priceDate = dataset.sources?.italy?.priceSnapshotDate;
  const chfPerEur = dataset.sources?.exchangeRate?.chfPerEur;
  if (!pricePerLitreEUR || !priceDate || !chfPerEur) return null;
  const litres = (CAR_SCENARIO.oneWayKm * 2 * CAR_SCENARIO.daysPerMonth * CAR_SCENARIO.litresPer100Km) / 100;
  const monthlyEUR = litres * pricePerLitreEUR;
  return { pricePerLitreEUR, priceDate, chfPerEur, monthlyEUR, monthlyCHF: monthlyEUR * chfPerEur, swiss: ticinoPetrol(dataset) };
}

interface Figures {
  readonly monthly: string;
  readonly annual: string;
  readonly annualPerMonth: string;
  readonly priceListDate: string;
  readonly chiasso: string;
  readonly bellinzona: string;
  readonly locarno: string;
  readonly litres: string;
  readonly fuel: null | {
    readonly chf: string;
    readonly eur: string;
    readonly price: string;
    readonly rate: string;
    readonly date: string;
  };
  readonly vignette: string;
}

type FuelVersusAnnualPass = 'lower' | 'similar' | 'higher';

interface Copy {
  readonly heading: string;
  readonly train: (f: Figures) => string;
  readonly car: Record<FuelVersusAnnualPass, (f: Figures, gap: string) => string> & { readonly unknown: string };
  readonly caption: string;
  readonly columns: readonly [string, string, string];
  readonly rows: (f: Figures) => readonly (readonly [string, string, string])[];
  readonly assumptions: (f: Figures) => string;
  readonly sources: readonly ComparisonSource[];
}

const MIMIT = 'https://www.mimit.gov.it/it/open-data/elenco-dataset/carburanti-prezzi-praticati-e-anagrafica-degli-impianti';
const TILO = 'https://www.tilo.ch/';
const km = CAR_SCENARIO.oneWayKm;
const days = CAR_SCENARIO.daysPerMonth;

const COPY: Record<ComparisonLocale, Copy> = {
  it: {
    heading: 'Treno o auto tra Como e Lugano: quanto costa al mese',
    train: (f) => `<strong>In treno spendi CHF ${f.monthly} al mese, oppure CHF ${f.annualPerMonth} con l’abbonamento annuale da CHF ${f.annual}.</strong>`,
    car: {
      lower: (f, gap) => `In auto la sola benzina costa CHF ${f.fuel!.chf} al mese, CHF ${gap} meno dell’abbonamento annuale. L’auto conviene solo se parcheggio, usura, assicurazione e vignetta stanno dentro questa differenza.`,
      similar: (f) => `In auto la sola benzina costa CHF ${f.fuel!.chf} al mese, quasi quanto l’abbonamento annuale. Con parcheggio, usura e vignetta il treno costa meno.`,
      higher: (f, gap) => `In auto la sola benzina costa CHF ${f.fuel!.chf} al mese, CHF ${gap} più dell’abbonamento annuale. Parcheggio, usura e vignetta si aggiungono: il treno costa meno.`,
      unknown: 'Per l’auto parti dal costo della benzina e aggiungi parcheggio, usura, assicurazione e vignetta.',
    },
    caption: `Como–Lugano, ${km} km a tratta e ${days} giorni al mese: treno e auto a confronto`,
    columns: ['Voce', 'Treno', 'Auto'],
    rows: (f) => [
      ['Costo mensile', `CHF ${f.monthly} con l’abbonamento mensile`, f.fuel ? `CHF ${f.fuel.chf} (${f.fuel.eur} €) di sola benzina` : 'Prezzo della benzina non disponibile'],
      ['Costo con abbonamento annuale', `CHF ${f.annual}, cioè CHF ${f.annualPerMonth} al mese`, 'Nessun abbonamento'],
      ['Autostrada svizzera', 'Vignetta non necessaria', `Vignetta CHF ${f.vignette} per anno civile, se usi l’autostrada`],
      ['Parcheggio', 'Costo a parte, se lasci l’auto in stazione', 'Costo a parte: chiedi la tariffa al datore o al Comune'],
      ['Altri costi', 'Tragitto da casa alla stazione', 'Usura, manutenzione, assicurazione e bollo'],
      ['Tempo', 'Diretto: 34 minuti con la RE80, 39–48 con la S10', 'Dipende dalla coda in dogana'],
    ],
    assumptions: (f) =>
      `Abbonamento transfrontaliero Arcobaleno per adulti, 2ª classe, Lugano–Como via Chiasso, listino valido dal ${f.priceListDate}: vale sui mezzi Arcobaleno nelle zone della tratta e sui treni regionali Trenord. Da Como l’abbonamento annuale costa CHF ${f.chiasso} per Chiasso o Mendrisio, CHF ${f.bellinzona} per Bellinzona e CHF ${f.locarno} per Locarno. Auto: ${f.litres} litri ogni 100 km, un’ipotesi da sostituire con il tuo consumo.${f.fuel ? ` Benzina a ${f.fuel.price} € al litro, media dei distributori di Como del ${f.fuel.date}; cambio BCE 1 € = CHF ${f.fuel.rate}.` : ''} Tempi dell’orario 2027 tra Como S. Giovanni e Lugano.`,
    sources: [
      { label: 'Arcobaleno, abbonamento mensile transfrontaliero', url: 'https://arcobaleno.ch/it/home/abbonamenti/abbonamento-mensile-transfrontaliero' },
      { label: 'Arcobaleno, abbonamento annuale transfrontaliero', url: ARCOBALENO_ANNUAL_SOURCE_URL },
      { label: 'TILO, linee', url: TILO },
      { label: 'FFS, orario', url: 'https://www.sbb.ch/it' },
      { label: 'MIMIT, prezzi dei carburanti', url: MIMIT },
      { label: 'ch.ch, vignetta autostradale', url: 'https://www.ch.ch/it/veicoli-e-traffico/automobili-e-altri-veicoli/vignetta-autostradale/' },
    ],
  },
  en: {
    heading: 'Train or car between Como and Lugano: the monthly cost',
    train: (f) => `<strong>By train you pay CHF ${f.monthly} per month, or CHF ${f.annualPerMonth} with the CHF ${f.annual} annual pass.</strong>`,
    car: {
      lower: (f, gap) => `By car, petrol alone costs CHF ${f.fuel!.chf} per month, CHF ${gap} less than the annual pass. The car is cheaper only if parking, wear, insurance and the vignette fit within that difference.`,
      similar: (f) => `By car, petrol alone costs CHF ${f.fuel!.chf} per month, almost as much as the annual pass. Once you add parking, wear and the vignette, the train is cheaper.`,
      higher: (f, gap) => `By car, petrol alone costs CHF ${f.fuel!.chf} per month, CHF ${gap} more than the annual pass. Parking, wear and the vignette come on top, so the train is cheaper.`,
      unknown: 'For the car, start from the cost of petrol and add parking, wear, insurance and the vignette.',
    },
    caption: `Como–Lugano, ${km} km each way and ${days} days per month: train and car compared`,
    columns: ['Item', 'Train', 'Car'],
    rows: (f) => [
      ['Monthly cost', `CHF ${f.monthly} with the monthly pass`, f.fuel ? `CHF ${f.fuel.chf} (€${f.fuel.eur}) for petrol alone` : 'Petrol price not available'],
      ['Cost with an annual pass', `CHF ${f.annual}, or CHF ${f.annualPerMonth} per month`, 'No pass'],
      ['Swiss motorway', 'No vignette needed', `Vignette CHF ${f.vignette} per calendar year, if you use the motorway`],
      ['Parking', 'Separate cost, if you leave the car at the station', 'Separate cost: ask your employer or the municipality for the rate'],
      ['Other costs', 'Travel from home to the station', 'Wear, maintenance, insurance and road tax'],
      ['Time', 'Direct: 34 minutes on the RE80, 39–48 on the S10', 'Depends on the queue at the border'],
    ],
    assumptions: (f) =>
      `Arcobaleno cross-border pass for adults, 2nd class, Lugano–Como via Chiasso, price list valid from ${f.priceListDate}: it covers Arcobaleno services in the zones of the route and Trenord regional trains. From Como, the annual pass costs CHF ${f.chiasso} to Chiasso or Mendrisio, CHF ${f.bellinzona} to Bellinzona and CHF ${f.locarno} to Locarno. Car: ${f.litres} litres per 100 km, an assumption to replace with your own consumption.${f.fuel ? ` Petrol at €${f.fuel.price} per litre, the average of filling stations in Como on ${f.fuel.date}; ECB rate €1 = CHF ${f.fuel.rate}.` : ''} Journey times from the 2027 timetable between Como S. Giovanni and Lugano.`,
    sources: [
      { label: 'Arcobaleno, cross-border monthly travelcard', url: 'https://arcobaleno.ch/en/home/travelcards/cross-border-monthly-travelcard' },
      { label: 'Arcobaleno, cross-border annual travelcard', url: 'https://arcobaleno.ch/en/home/travelcards/cross-border-annual-travelcard' },
      { label: 'TILO, lines (Italian)', url: TILO },
      { label: 'SBB, timetable', url: 'https://www.sbb.ch/en' },
      { label: 'MIMIT, fuel prices (Italian)', url: MIMIT },
      { label: 'ch.ch, motorway vignette', url: 'https://www.ch.ch/en/vehicles-and-traffic/cars-and-other-vehicles/motorway-vignette/' },
    ],
  },
  de: {
    heading: 'Zug oder Auto zwischen Como und Lugano: die Kosten pro Monat',
    train: (f) => `<strong>Mit dem Zug zahlen Sie CHF ${f.monthly} im Monat oder CHF ${f.annualPerMonth} mit dem Jahresabo für CHF ${f.annual}.</strong>`,
    car: {
      lower: (f, gap) => `Mit dem Auto kostet allein das Benzin CHF ${f.fuel!.chf} im Monat, CHF ${gap} weniger als das Jahresabo. Das Auto ist nur günstiger, wenn Parkplatz, Abnützung, Versicherung und Vignette in dieser Differenz Platz haben.`,
      similar: (f) => `Mit dem Auto kostet allein das Benzin CHF ${f.fuel!.chf} im Monat, fast so viel wie das Jahresabo. Mit Parkplatz, Abnützung und Vignette ist der Zug günstiger.`,
      higher: (f, gap) => `Mit dem Auto kostet allein das Benzin CHF ${f.fuel!.chf} im Monat, CHF ${gap} mehr als das Jahresabo. Parkplatz, Abnützung und Vignette kommen dazu: Der Zug ist günstiger.`,
      unknown: 'Beim Auto gehen Sie von den Benzinkosten aus und rechnen Parkplatz, Abnützung, Versicherung und Vignette dazu.',
    },
    caption: `Como–Lugano, ${km} km pro Weg und ${days} Tage im Monat: Zug und Auto im Vergleich`,
    columns: ['Punkt', 'Zug', 'Auto'],
    rows: (f) => [
      ['Kosten pro Monat', `CHF ${f.monthly} mit dem Monatsabo`, f.fuel ? `CHF ${f.fuel.chf} (${f.fuel.eur} €) nur für Benzin` : 'Benzinpreis nicht verfügbar'],
      ['Kosten mit Jahresabo', `CHF ${f.annual}, also CHF ${f.annualPerMonth} im Monat`, 'Kein Abo'],
      ['Schweizer Autobahn', 'Keine Vignette nötig', `Vignette CHF ${f.vignette} pro Kalenderjahr, wenn Sie die Autobahn benützen`],
      ['Parkplatz', 'Separate Kosten, wenn Sie das Auto am Bahnhof abstellen', 'Separate Kosten: Fragen Sie den Arbeitgeber oder die Gemeinde nach dem Tarif'],
      ['Weitere Kosten', 'Weg von zu Hause zum Bahnhof', 'Abnützung, Wartung, Versicherung und Fahrzeugsteuer'],
      ['Zeit', 'Direkt: 34 Minuten mit der RE80, 39–48 mit der S10', 'Hängt vom Stau am Zoll ab'],
    ],
    assumptions: (f) =>
      `Grenzüberschreitendes Arcobaleno-Abo für Erwachsene, 2. Klasse, Lugano–Como über Chiasso, Tarif gültig ab ${f.priceListDate}: Es gilt für Arcobaleno-Verbindungen in den Zonen der Strecke und in den Trenord-Regionalzügen. Ab Como kostet das Jahresabo CHF ${f.chiasso} bis Chiasso oder Mendrisio, CHF ${f.bellinzona} bis Bellinzona und CHF ${f.locarno} bis Locarno. Auto: ${f.litres} Liter auf 100 km, eine Annahme, die Sie durch Ihren Verbrauch ersetzen.${f.fuel ? ` Benzin zu ${f.fuel.price} € pro Liter, Durchschnitt der Tankstellen in Como am ${f.fuel.date}; EZB-Kurs 1 € = CHF ${f.fuel.rate}.` : ''} Fahrzeiten aus dem Fahrplan 2027 zwischen Como S. Giovanni und Lugano.`,
    sources: [
      { label: 'Arcobaleno, grenzüberschreitendes Monatsabo', url: 'https://arcobaleno.ch/de/home/abonnemente/grenzuberschreitendes-monatsabo' },
      { label: 'Arcobaleno, grenzüberschreitendes Jahresabo', url: 'https://arcobaleno.ch/de/home/abonnemente/grenzuberschreitendes-jahresabo' },
      { label: 'TILO, Linien (Italienisch)', url: TILO },
      { label: 'SBB, Fahrplan', url: 'https://www.sbb.ch/de' },
      { label: 'MIMIT, Treibstoffpreise (Italienisch)', url: MIMIT },
      { label: 'ch.ch, Autobahnvignette', url: 'https://www.ch.ch/de/fahrzeuge-und-verkehr/autos-und-andere-fahrzeuge/autobahnvignette/' },
    ],
  },
  fr: {
    heading: 'Train ou voiture entre Côme et Lugano : le coût par mois',
    train: (f) => `<strong>En train, vous payez CHF ${f.monthly} par mois, ou CHF ${f.annualPerMonth} avec l’abonnement annuel à CHF ${f.annual}.</strong>`,
    car: {
      lower: (f, gap) => `En voiture, l’essence seule coûte CHF ${f.fuel!.chf} par mois, CHF ${gap} de moins que l’abonnement annuel. La voiture n’est avantageuse que si le stationnement, l’usure, l’assurance et la vignette tiennent dans cette différence.`,
      similar: (f) => `En voiture, l’essence seule coûte CHF ${f.fuel!.chf} par mois, presque autant que l’abonnement annuel. Avec le stationnement, l’usure et la vignette, le train revient moins cher.`,
      higher: (f, gap) => `En voiture, l’essence seule coûte CHF ${f.fuel!.chf} par mois, CHF ${gap} de plus que l’abonnement annuel. Le stationnement, l’usure et la vignette s’y ajoutent : le train revient moins cher.`,
      unknown: 'Pour la voiture, partez du coût de l’essence et ajoutez le stationnement, l’usure, l’assurance et la vignette.',
    },
    caption: `Côme–Lugano, ${km} km par trajet et ${days} jours par mois : train et voiture comparés`,
    columns: ['Élément', 'Train', 'Voiture'],
    rows: (f) => [
      ['Coût mensuel', `CHF ${f.monthly} avec l’abonnement mensuel`, f.fuel ? `CHF ${f.fuel.chf} (${f.fuel.eur} €) pour l’essence seule` : 'Prix de l’essence non disponible'],
      ['Coût avec un abonnement annuel', `CHF ${f.annual}, soit CHF ${f.annualPerMonth} par mois`, 'Pas d’abonnement'],
      ['Autoroute suisse', 'Vignette pas nécessaire', `Vignette à CHF ${f.vignette} par année civile, si vous prenez l’autoroute`],
      ['Stationnement', 'Coût à part, si vous laissez la voiture à la gare', 'Coût à part : demandez le tarif à l’employeur ou à la commune'],
      ['Autres coûts', 'Trajet du domicile à la gare', 'Usure, entretien, assurance et taxe automobile'],
      ['Durée', 'Direct : 34 minutes avec la RE80, 39 à 48 avec la S10', 'Dépend de l’attente à la douane'],
    ],
    assumptions: (f) =>
      `Abonnement transfrontalier Arcobaleno pour adultes, 2<sup>e</sup> classe, Lugano–Côme via Chiasso, tarif valable dès le ${f.priceListDate} : il couvre les services Arcobaleno dans les zones du trajet et les trains régionaux Trenord. Depuis Côme, l’abonnement annuel coûte CHF ${f.chiasso} pour Chiasso ou Mendrisio, CHF ${f.bellinzona} pour Bellinzone et CHF ${f.locarno} pour Locarno. Voiture : ${f.litres} litres aux 100 km, une hypothèse à remplacer par votre consommation.${f.fuel ? ` Essence à ${f.fuel.price} € le litre, moyenne des stations de Côme le ${f.fuel.date} ; cours BCE 1 € = CHF ${f.fuel.rate}.` : ''} Durées de l’horaire 2027 entre Como S. Giovanni et Lugano.`,
    sources: [
      { label: 'Arcobaleno, abonnement mensuel transfrontalier (en italien)', url: 'https://arcobaleno.ch/it/home/abbonamenti/abbonamento-mensile-transfrontaliero' },
      { label: 'Arcobaleno, abonnement annuel transfrontalier (en italien)', url: ARCOBALENO_ANNUAL_SOURCE_URL },
      { label: 'TILO, lignes (en italien)', url: TILO },
      { label: 'CFF, horaire', url: 'https://www.sbb.ch/fr' },
      { label: 'MIMIT, prix des carburants (en italien)', url: MIMIT },
      { label: 'ch.ch, vignette autoroutière', url: 'https://www.ch.ch/fr/circulation-et-vehicules/comportement-dans-la-circulation-routiere/vignette-autoroutiere/' },
    ],
  },
};

/** Entro il 5% la benzina e l'abbonamento annuale si equivalgono: il verdetto non parla di risparmio. */
export function fuelVersusAnnualPass(monthlyFuelCHF: number): FuelVersusAnnualPass {
  const pass = ARCOBALENO_LUGANO_COMO.annualCHF / 12;
  if (Math.abs(monthlyFuelCHF - pass) <= pass * 0.05) return 'similar';
  return monthlyFuelCHF < pass ? 'lower' : 'higher';
}

/**
 * Blocchi del confronto treno / auto. Funzione pura: la usano la pagina emessa
 * (transportCarFuel.ts legge il dataset) e la SPA (TransportCalculator.tsx).
 */
export function renderTransportComparisonBlocks(locale: ComparisonLocale, fuel: CarFuel | null): string[] {
  const copy = COPY[locale];
  const whole = (value: number): string => formatInteger(value, locale);
  const tag = locale === 'en' ? 'en-GB' : `${locale}-${locale.toUpperCase()}`;
  const decimal = (value: number, digits: number): string =>
    value.toLocaleString(tag, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const { monthlyCHF, annualCHF, validFrom } = ARCOBALENO_LUGANO_COMO;
  const figures: Figures = {
    monthly: whole(monthlyCHF),
    annual: whole(annualCHF),
    annualPerMonth: whole(annualCHF / 12),
    priceListDate: formatUpdatedDate(validFrom, locale),
    chiasso: whole(ARCOBALENO_ANNUAL_FROM_COMO_CHF.chiassoOrMendrisio),
    bellinzona: whole(ARCOBALENO_ANNUAL_FROM_COMO_CHF.bellinzona),
    locarno: whole(ARCOBALENO_ANNUAL_FROM_COMO_CHF.locarno),
    litres: decimal(CAR_SCENARIO.litresPer100Km, 1),
    vignette: whole(VIGNETTE_CHF),
    fuel: fuel && {
      chf: whole(fuel.monthlyCHF),
      eur: whole(fuel.monthlyEUR),
      price: decimal(fuel.pricePerLitreEUR, 3),
      rate: decimal(fuel.chfPerEur, 4),
      date: formatUpdatedDate(fuel.priceDate, locale),
    },
  };
  const gap = fuel ? whole(Math.abs(Math.round(fuel.monthlyCHF) - Math.round(annualCHF / 12))) : '';
  const car = fuel ? copy.car[fuelVersusAnnualPass(fuel.monthlyCHF)](figures, gap) : copy.car.unknown;
  return [
    comparisonHeading(copy.heading),
    comparisonParagraph(`${copy.train(figures)} ${car}`),
    renderComparisonTable({ id: 'transport-comparison', caption: copy.caption, columns: copy.columns, rows: copy.rows(figures) }),
    comparisonParagraph(copy.assumptions(figures)),
    renderComparisonSources(locale, copy.sources),
  ];
}
