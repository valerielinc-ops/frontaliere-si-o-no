/**
 * Testi esplicativi delle pagine premi LAMal (hub nazionale, hub cantonali,
 * fasce d'età), con le cifre calcolate dal dataset invece che scritte a mano.
 *
 * Perché esiste: le stesse affermazioni erano ripetute in quattro lingue
 * dentro `healthPremiumsLandingPlugin.ts` e diverse erano false per chi legge
 * il sito, cioè per chi abita in Italia e lavora in Svizzera («paga il premio
 * pieno come un residente svizzero», «usa il comparatore per il cantone di
 * lavoro», «confronta tre modelli e due franchigie»), oppure smentite dai dati
 * ufficiali pubblicati nella stessa pagina («il Ticino ha una sola regione di
 * premio», «la franchigia massima taglia il 7-14 %»). Qui ogni numero arriva da
 * `computePremiumLevers` o dallo snapshot dei premi UE, e ogni regola dalle
 * fonti elencate in `HEALTH_PREMIUM_GUIDE_SOURCES`.
 *
 * Regole verificate sulle fonti ufficiali:
 * - premio del Paese di domicilio per chi abita in UE/AELS: UFSP, «Assicurazione
 *   malattie: premi e riduzione dei premi UE/AELS/UK»;
 * - tre mesi, domanda formale, autorità del Cantone di lavoro, sentenza sul
 *   tacito esercizio: UFSP, «Lavoratori frontalieri in Svizzera»;
 * - quando si può scegliere di nuovo e quando no: Istituzione comune LAMal,
 *   opuscolo «Diritto d'opzione per frontalieri» (solo come fonte: la domanda
 *   si presenta all'autorità del Cantone di lavoro);
 * - familiari a carico e ufficio competente in Ticino: Cantone Ticino, Istituto
 *   delle assicurazioni sociali, Ufficio dei contributi;
 * - disdetta al 30 novembre o, con franchigia ordinaria e modello standard, al
 *   31 marzo per il 30 giugno: UFSP / Priminfo, «Cambio di cassa malati».
 */
import type { HealthPremiumLocale, HealthPremiumRiskClass } from './healthPremiumsPaths';

export const HEALTH_PREMIUM_GUIDE_SOURCES = {
  residencePremium: 'https://www.bag.admin.ch/it/assicurazione-malattie-premi-e-riduzione-dei-premi-ueaelsuk',
  crossBorder: 'https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera',
  choiceLeaflet: 'https://www.kvg.org/wp-content/uploads/2024_it_diritto-dopzione-per-frontalieri.pdf',
  switching: 'https://www.priminfo.admin.ch/it/zahlen-und-fakten/wechsel',
} as const;

// ── Leve calcolate dai premi pubblicati ────────────────────────

type AlternativeModel = 'hausarzt' | 'telmed' | 'hmo';
const ALTERNATIVE_MODELS: readonly AlternativeModel[] = ['hausarzt', 'telmed', 'hmo'];

/** quotes[cantone][regione][cassa][classe].withoutAccident[franchigia][modello] */
export type PremiumQuotes = Record<string, Record<string, Record<string, Partial<Record<
  HealthPremiumRiskClass,
  { withoutAccident?: Record<string, Partial<Record<string, number>>> }
>>>>>;

export interface PremiumLevers {
  /** Numero di regioni di premio con tariffe pubblicate. */
  regions: number;
  /** CHF/mese fra la regione con la mediana più alta e quella più bassa. */
  regionGap: number | null;
  /** Sconto mediano (%) sul modello standard della stessa cassa e regione. */
  modelReductionPct: Partial<Record<AlternativeModel, number>>;
  /** CHF/mese in meno (mediana) passando dalla franchigia ordinaria alla massima. */
  deductibleSaving: number | null;
}

const ORDINARY_DEDUCTIBLE: Record<HealthPremiumRiskClass, string> = { KIN: '0', JUG: '300', ERW: '300' };
const MAXIMUM_DEDUCTIBLE: Record<HealthPremiumRiskClass, string> = { KIN: '600', JUG: '2500', ERW: '2500' };

function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Leve di prezzo di un cantone (o di tutta la Svizzera con `cantonCode`
 * `null`) per una classe d'età. Ritorna `null` se il dataset non porta le
 * quotazioni per franchigia e modello: in quel caso i testi omettono la cifra,
 * non la inventano.
 */
export function computePremiumLevers(
  quotes: PremiumQuotes | undefined,
  cantonCode: string | null,
  riskClass: HealthPremiumRiskClass,
): PremiumLevers | null {
  if (!quotes) return null;
  const cantons = cantonCode === null ? Object.values(quotes) : quotes[cantonCode] ? [quotes[cantonCode]] : [];
  const ordinary = ORDINARY_DEDUCTIBLE[riskClass];
  const maximum = MAXIMUM_DEDUCTIBLE[riskClass];
  const savings: number[] = [];
  const reductions: Record<AlternativeModel, number[]> = { hausarzt: [], telmed: [], hmo: [] };
  const regionMedians: number[] = [];
  let regions = 0;

  for (const canton of cantons) {
    for (const insurers of Object.values(canton)) {
      const standards: number[] = [];
      for (const profile of Object.values(insurers)) {
        const byDeductible = profile?.[riskClass]?.withoutAccident;
        const standard = byDeductible?.[ordinary]?.standard;
        if (!positive(standard)) continue;
        standards.push(standard);
        const lowest = byDeductible?.[maximum]?.standard;
        if (positive(lowest)) savings.push(standard - lowest);
        for (const model of ALTERNATIVE_MODELS) {
          const price = byDeductible?.[ordinary]?.[model];
          if (positive(price)) reductions[model].push((1 - price / standard) * 100);
        }
      }
      const regionMedian = medianOf(standards);
      if (regionMedian === null) continue;
      regions += 1;
      regionMedians.push(regionMedian);
    }
  }
  if (regions === 0) return null;

  const modelReductionPct: PremiumLevers['modelReductionPct'] = {};
  for (const model of ALTERNATIVE_MODELS) {
    const value = medianOf(reductions[model]);
    if (value !== null) modelReductionPct[model] = value;
  }
  return {
    regions,
    regionGap: cantonCode !== null && regionMedians.length > 1
      ? Math.max(...regionMedians) - Math.min(...regionMedians)
      : null,
    modelReductionPct,
    deductibleSaving: medianOf(savings),
  };
}

/**
 * Spesa sanitaria annua sotto la quale la franchigia da 2'500 CHF costa meno di
 * quella da 300: con 300 si pagano 300 CHF più il 10 % dell'eccedenza, con
 * 2'500 l'intera spesa. Oltre i 2'500 CHF la formula non vale e si tace.
 */
export function deductibleBreakEven(monthlySaving: number): number | null {
  const cost = 300 + (monthlySaving * 12) / 0.9;
  return cost > 300 && cost <= 2500 ? Math.round(cost / 10) * 10 : null;
}

// ── Testi ──────────────────────────────────────────────────────

export interface ItalyPremiumRange {
  year: number;
  /** Cifre già formattate nella lingua della pagina (CHF/mese, senza infortuni). */
  min: string;
  max: string;
}

export interface CantonGuideInput {
  canton: string;
  year: number;
  median: string;
  /** Differenza fra cassa più cara e più economica, formattata; `null` se unica. */
  gap: string | null;
  levers: PremiumLevers | null;
  fmt: (value: number) => string;
}

export interface NamedPremium {
  name: string;
  median: string;
}

export interface RootGuideInput {
  year: number;
  /** Cantoni dal più economico al più caro (mediana adulti). */
  ranking: NamedPremium[];
  levers: PremiumLevers | null;
  italy: ItalyPremiumRange | null;
  fmt: (value: number) => string;
}

export interface LeafGuideInput {
  canton: string;
  age: string;
  riskClass: HealthPremiumRiskClass;
  year: number;
  median: string;
  min: string;
  max: string;
  levers: PremiumLevers | null;
  italy: ItalyPremiumRange | null;
  fmt: (value: number) => string;
}

export interface GuideText {
  title: string;
  body: string;
}

export interface GuideBlock {
  title: string;
  intro: string;
  bullets: ReadonlyArray<{ heading: string; body: string }>;
}

export interface GuideFaqItem {
  q: string;
  a: string;
}

export interface HealthPremiumGuideCopy {
  cantonContext: (input: CantonGuideInput) => GuideText;
  cantonLevers: (input: CantonGuideInput) => GuideBlock;
  cantonFrontalier: (input: { canton: string }) => GuideBlock;
  cantonFaq: (input: CantonGuideInput) => GuideFaqItem[];
  rootMethodology: (input: RootGuideInput) => GuideText;
  rootLevers: (input: RootGuideInput) => GuideBlock;
  rootFrontalier: (input: RootGuideInput) => GuideBlock;
  rootFaq: (input: RootGuideInput) => GuideFaqItem[];
  leafFaq: (input: LeafGuideInput) => GuideFaqItem[];
  sourcesLabel: string;
}

const pct = (value: number): string => String(Math.round(value));

/** «du Tessin», «des Grisons», «d’Uri», «de Zurich». */
export function frenchCanton(name: string): string {
  const contracted: Record<string, string> = { Tessin: 'du ', Valais: 'du ', Jura: 'du ', Grisons: 'des ' };
  if (contracted[name]) return `canton ${contracted[name]}${name}`;
  return /^[AEIOUÉ]/.test(name) ? `canton d’${name}` : `canton de ${name}`;
}

/** «a, b e c» nella lingua della pagina. */
function joinList(items: string[], conjunction: string): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} ${conjunction} ${items[items.length - 1]}`;
}

const MODEL_NAMES: Record<HealthPremiumLocale, Record<AlternativeModel, string>> = {
  it: { hausarzt: 'medico di famiglia', telmed: 'telemedicina', hmo: 'HMO' },
  en: { hausarzt: 'family doctor', telmed: 'telemedicine', hmo: 'HMO' },
  de: { hausarzt: 'Hausarzt', telmed: 'Telmed', hmo: 'HMO' },
  fr: { hausarzt: 'médecin de famille', telmed: 'télémédecine', hmo: 'HMO' },
};

function modelList(levers: PremiumLevers | null, locale: HealthPremiumLocale, conjunction: string): string {
  if (!levers) return '';
  const spacing = locale === 'en' ? '' : ' ';
  const parts = ALTERNATIVE_MODELS
    .filter((model) => levers.modelReductionPct[model] !== undefined)
    .map((model) => {
      const value = `${pct(levers.modelReductionPct[model]!)}${spacing}%`;
      return `${MODEL_NAMES[locale][model]} (${value})`;
    });
  return joinList(parts, conjunction);
}

const it: HealthPremiumGuideCopy = {
  cantonContext: ({ canton, year, median, gap, levers, fmt }) => {
    const region = !levers ? '' : levers.regions > 1 && levers.regionGap !== null
      ? ` (qui ce ne sono ${levers.regions}, e fra la più cara e la più economica ci sono ${fmt(levers.regionGap)} CHF al mese)`
      : ' (qui ce n’è una sola)';
    const spread = gap ? ` A parità di profilo, fra la cassa più cara e la più economica ci sono ${gap} CHF al mese.` : '';
    const models = modelList(levers, 'it', 'e');
    return {
      title: 'Cosa significa questo dato per te',
      body: `La mediana fra le casse di ${median} CHF al mese nel Canton ${canton} è il prezzo ${year} del modello standard, con libera scelta del medico, per un adulto dai 26 anni che abita nel cantone, con franchigia di 300 CHF e senza copertura infortuni. Quanto paghi davvero dipende da quattro cose: la regione di premio del tuo comune${region}, il modello assicurativo, la franchigia annua e la cassa.${spread}${models ? ` Rispetto al modello standard della stessa cassa, lo sconto mediano dipende dal modello: ${models}.` : ''} Se abiti in Italia e lavori nel Canton ${canton}, questi importi non sono i tuoi: chi resta assicurato in Svizzera paga il premio che la cassa fissa per chi abita in Italia, uguale in qualunque cantone lavori. La tabella serve quindi a chi abita qui o sta per trasferirsi; il comparatore permette di impostare la residenza in Italia o in Svizzera e di vedere i premi giusti per il tuo caso.`,
    };
  },
  cantonLevers: ({ canton, median, gap, levers, fmt }) => {
    const breakEven = levers?.deductibleSaving ? deductibleBreakEven(levers.deductibleSaving) : null;
    const models = modelList(levers, 'it', 'e');
    return {
      title: 'Quattro leve per ridurre il premio, se abiti in questo cantone',
      intro: `La mediana di ${median} CHF al mese nel Canton ${canton} corrisponde al modello standard con franchigia di 300 CHF, cioè alla combinazione più cara. Le prestazioni di base sono le stesse con ogni cassa: cambiano il prezzo e le regole per accedere al medico. Le quattro leve qui sotto valgono per chi ha il domicilio in Svizzera; chi abita in Italia può scegliere soltanto la cassa.`,
      bullets: [
        {
          heading: 'Cassa malati',
          body: `${gap ? `Per lo stesso profilo la differenza fra la cassa più cara e la più economica arriva a ${gap} CHF al mese. ` : ''}La disdetta deve arrivare alla cassa entro il 30 novembre per cambiare dal 1° gennaio. Con franchigia ordinaria e modello standard puoi cambiare anche a metà anno, con disdetta entro il 31 marzo per il 30 giugno.`,
        },
        {
          heading: 'Modello assicurativo',
          body: `${models ? `Sconto mediano sul modello standard della stessa cassa: ${models}. ` : ''}In cambio accetti un primo contatto obbligato, per esempio il medico scelto, il consulto telefonico o il centro HMO, prima di andare da uno specialista. Le eccezioni, come le urgenze, sono scritte nelle condizioni della cassa.`,
        },
        {
          heading: 'Franchigia annua',
          body: `Gli adulti possono scegliere fra 300, 500, 1.000, 1.500, 2.000 e 2.500 CHF. ${levers?.deductibleSaving ? `Passare da 300 a 2.500 CHF abbassa il premio di ${fmt(levers.deductibleSaving)} CHF al mese (mediana fra le casse). ` : ''}${breakEven ? `Conviene se in un anno spendi per cure meno di circa ${breakEven} CHF; sopra quella cifra costa meno la franchigia ordinaria.` : 'Conviene a chi ha poche spese mediche; con cure regolari costa meno la franchigia ordinaria.'}`,
        },
        {
          heading: 'Regione di premio',
          body: `${levers && levers.regions > 1 && levers.regionGap !== null ? `Nel Canton ${canton} le regioni di premio sono ${levers.regions}: fra le loro mediane ci sono ${fmt(levers.regionGap)} CHF al mese di differenza. ` : levers ? `Il Canton ${canton} ha una sola regione di premio, quindi il comune non cambia il prezzo. ` : ''}Conta il comune di domicilio, non quello di lavoro: la regione di ogni comune si controlla su Priminfo, il calcolatore dell’UFSP.`,
        },
      ],
    };
  },
  cantonFrontalier: ({ canton }) => ({
    title: 'Abiti in Italia e lavori in questo cantone: cosa fare nei primi tre mesi',
    intro: `Con un lavoro nel Canton ${canton} hai tre mesi dall’inizio dell’attività per scegliere fra l’assicurazione svizzera (LAMal) e il Servizio sanitario nazionale italiano: è il diritto di opzione. La scelta vale per tutta la durata dell’attività ininterrotta da frontaliere, quindi va preparata prima della scadenza.`,
    bullets: [
      {
        heading: 'Se scegli il SSN',
        body: 'Serve una domanda formale di esenzione all’autorità competente del cantone di lavoro, con la prova della copertura in Italia. L’iscrizione all’ASL da sola non basta: il Tribunale federale ha stabilito che l’opzione tacita non è valida. In Ticino se ne occupa l’Istituto delle assicurazioni sociali, Ufficio dei contributi, a Bellinzona; per gli altri cantoni l’UFSP pubblica l’elenco degli uffici.',
      },
      {
        heading: 'Se scegli la LAMal',
        body: 'Ti affili entro tre mesi a una cassa che propone l’assicurazione per chi abita in Italia: non tutte lo fanno. Il premio è quello fissato per l’Italia, non quello del cantone di lavoro, e valgono solo il modello standard e la franchigia ordinaria. La cassa ti dà il modulo S1 da registrare all’ASL, così puoi farti curare anche in Italia.',
      },
      {
        heading: 'Se non fai nulla',
        body: 'Passati i tre mesi l’obbligo di assicurarsi resta in Svizzera. Un’affiliazione tardiva senza giustificazione può comportare un supplemento di premio.',
      },
      {
        heading: 'Coniuge e figli a carico',
        body: 'Se lavora un solo genitore, tutta la famiglia segue la sua scelta: tutti nel SSN, oppure tutti presso la stessa cassa svizzera, ognuno con il proprio premio. Se l’altro genitore lavora in Italia, i figli restano assicurati in Italia.',
      },
      {
        heading: 'Quando si può scegliere di nuovo',
        body: 'Chi è assicurato con la LAMal può chiedere l’esenzione entro tre mesi da un matrimonio o dalla nascita di un figlio. Cambiare datore di lavoro o cantone, oppure un aumento del premio, non riapre la scelta.',
      },
    ],
  }),
  cantonFaq: ({ canton, year, median, gap, levers, fmt }) => [
    {
      q: `Quanto costa la cassa malati nel Canton ${canton} nel ${year}?`,
      a: `Il premio mediano per un adulto che abita nel Canton ${canton} è di ${median} CHF al mese nel ${year}, con franchigia di 300 CHF e senza infortuni. È la mediana fra le casse, non pesata sul numero di assicurati.${gap ? ` Fra la cassa più cara e la più economica ci sono ${gap} CHF al mese.` : ''} Apri la tua fascia d’età per vedere tutte le casse.`,
    },
    {
      q: 'Le regioni di premio fanno differenza?',
      a: levers && levers.regions > 1 && levers.regionGap !== null
        ? `Sì. Il Canton ${canton} ha ${levers.regions} regioni di premio e fra la mediana più alta e la più bassa ci sono ${fmt(levers.regionGap)} CHF al mese. Conta il comune in cui abiti.`
        : levers
          ? `Nel Canton ${canton} no: c’è una sola regione di premio. Altri cantoni ne hanno due o tre, con prezzi diversi secondo il comune di domicilio.`
          : 'Nei cantoni divisi in più regioni sì: il premio dipende dal comune di domicilio. Su Priminfo trovi la regione di ogni comune.',
    },
    {
      q: `Abito in Italia e lavoro nel Canton ${canton}: pago questo premio?`,
      a: 'No. Chi abita in Italia e resta assicurato con la LAMal paga il premio fissato dalla cassa per chi abita in Italia, uguale in ogni cantone di lavoro. In alternativa può chiedere l’esenzione entro tre mesi e restare nel SSN.',
    },
  ],
  rootMethodology: ({ year, ranking }) => {
    const cheapest = ranking[0];
    const dearest = ranking[ranking.length - 1];
    return {
      title: 'Come confrontare i premi tra cantoni',
      body: `Ogni cassa calcola le proprie tariffe per cantone, regione di premio, classe d’età, franchigia e modello, e l’Ufficio federale della sanità pubblica (UFSP) le esamina e le approva ogni autunno.${cheapest && dearest && cheapest.name !== dearest.name ? ` Nel ${year} la mediana per un adulto va dai ${cheapest.median} CHF al mese di ${cheapest.name} ai ${dearest.median} CHF di ${dearest.name}.` : ''} Quando confronti due cantoni guarda tre cose: il numero di regioni di premio, perché in diversi cantoni il prezzo cambia da un comune all’altro; il prezzo della stessa cassa nei due cantoni, perché la mediana riassume il mercato ma non è un preventivo; i modelli alternativi disponibili dove andrai ad abitare. Il confronto serve a chi abita in Svizzera o sta per trasferirsi, perché il premio cantonale segue il domicilio e non il posto di lavoro. Chi abita in Italia e resta assicurato con la LAMal paga un premio fissato per l’Italia, lo stesso in qualunque cantone lavori. Le pagine cantonali qui sotto danno mediana, minimo, massimo e classifica completa delle casse per ogni fascia d’età, con i dati ufficiali UFSP.`,
    };
  },
  rootLevers: ({ year, levers, fmt }) => {
    const breakEven = levers?.deductibleSaving ? deductibleBreakEven(levers.deductibleSaving) : null;
    const reduction = (model: AlternativeModel) => levers?.modelReductionPct[model] !== undefined
      ? `Sconto mediano sul modello standard: ${pct(levers.modelReductionPct[model]!)} % nel ${year}. ` : '';
    return {
      title: 'Modelli LAMal, franchigie e leve di risparmio',
      intro: 'La mediana che pubblichiamo per ogni cantone si riferisce al modello standard con la franchigia più bassa, cioè alla combinazione più cara. Chi abita in Svizzera può scegliere un modello alternativo e una franchigia più alta: le prestazioni di base restano le stesse, cambiano il premio e il modo di accedere alle cure. Chi abita in Italia non può farlo: per i residenti all’estero esistono solo il modello standard e la franchigia ordinaria.',
      bullets: [
        { heading: 'Medico di famiglia', body: `${reduction('hausarzt')}Scegli un medico di riferimento e passi sempre prima da lui: è lui a indirizzarti allo specialista. Ha senso se hai già un medico di fiducia vicino a casa.` },
        { heading: 'Telemedicina', body: `${reduction('telmed')}Prima di prendere appuntamento chiami il servizio di consulto medico della cassa, che ti dice se andare dal medico, in farmacia o curarti a casa.` },
        { heading: 'HMO', body: `${reduction('hmo')}Ti rivolgi a un centro medico convenzionato con la cassa. È utile dove il centro è vicino, di solito nelle città.` },
        { heading: 'Franchigia annua', body: `Gli adulti scelgono fra 300, 500, 1.000, 1.500, 2.000 e 2.500 CHF; per bambini e ragazzi la franchigia parte da 0 e arriva a 600 CHF. ${levers?.deductibleSaving ? `Per un adulto passare da 300 a 2.500 CHF vale ${fmt(levers.deductibleSaving)} CHF al mese in meno (mediana svizzera). ` : ''}${breakEven ? `Il punto di pareggio è intorno ai ${breakEven} CHF di spese mediche all’anno: sotto conviene la franchigia alta, sopra quella ordinaria.` : ''}` },
        { heading: 'Aliquota percentuale del 10 %', body: 'Superata la franchigia paghi il 10 % dei costi fino a 700 CHF all’anno, 350 CHF per i minorenni. Con la franchigia di 300 CHF un adulto spende quindi al massimo 1.000 CHF all’anno per le cure coperte, oltre al premio e al contributo ospedaliero.' },
      ],
    };
  },
  rootFrontalier: ({ italy }) => ({
    title: 'Frontalieri: LAMal o SSN? Come funziona la scelta',
    intro: 'Chi abita in Italia e lavora in Svizzera deve assicurarsi in Svizzera, ma può chiedere l’esenzione e restare nel Servizio sanitario nazionale: è il diritto di opzione previsto dagli accordi con l’Unione europea. La scelta si fa entro tre mesi e vale finché l’attività da frontaliere continua senza interruzioni. Questi sono i punti che la decidono.',
    bullets: [
      { heading: 'Il premio che pagheresti', body: `Con la LAMal non paghi la mediana del cantone dove lavori, ma il premio che ogni cassa fissa per chi abita in Italia.${italy ? ` Nel ${italy.year}, per un adulto dai 26 anni senza copertura infortuni, va da ${italy.min} a ${italy.max} CHF al mese secondo la cassa.` : ''} Ogni familiare assicurato paga il proprio premio.` },
      { heading: 'Il contributo al SSN', body: 'Al 23 dicembre 2026 il contributo sanitario introdotto dal 2024 non risulta ancora attuato dalle Regioni, secondo un documento della Camera dei deputati del 20 dicembre. La manovra 2027, approvata dalla Camera il 22 dicembre e non ancora legge, prevede un importo fisso deciso dalla Regione tra 30 e 150 euro al mese e, per i familiari a carico, fino a 50 euro al mese. Riguarda i vecchi frontalieri che hanno scelto il servizio sanitario italiano, i frontalieri che scelgono l’imposta sostitutiva italiana pari al 25% di quella svizzera e chi risiede in Italia, lavora e soggiorna in Svizzera e usa il servizio sanitario italiano. Non riguarda gli altri nuovi frontalieri che rientrano ogni giorno.' },
      { heading: 'Dove ti curi', body: 'Con la LAMal puoi farti curare in Svizzera e, registrando il modulo S1 all’ASL, anche in Italia. Con il SSN ti curi in Italia; durante un soggiorno temporaneo in Svizzera la tessera TEAM copre le cure necessarie, non quelle programmate.' },
      { heading: 'Modello e franchigia', body: 'Per chi abita in Italia valgono solo il modello standard e la franchigia ordinaria: 300 CHF per gli adulti, nessuna per i minorenni. Medico di famiglia, HMO, telemedicina e franchigie più alte sono riservati a chi abita in Svizzera.' },
      { heading: 'Scadenze e ripensamenti', body: 'La domanda di esenzione va presentata al cantone di lavoro entro tre mesi dall’inizio dell’attività. Chi ha scelto la LAMal può chiedere l’esenzione anche entro tre mesi da un matrimonio o da una nascita; cambiare datore di lavoro, cantone o stipendio non riapre la scelta. Chi invece ha ottenuto l’esenzione non può più annullarla finché lavora senza interruzioni.' },
    ],
  }),
  rootFaq: ({ year, ranking }) => {
    const low = ranking.slice(0, 3).map((entry) => `${entry.name} (${entry.median} CHF)`);
    const high = ranking.slice(-3).reverse().map((entry) => `${entry.name} (${entry.median} CHF)`);
    return [
      { q: 'Come sono stabiliti i premi LAMal?', a: `Ogni cassa calcola le proprie tariffe e le sottopone all’Ufficio federale della sanità pubblica, che le esamina, le approva e le pubblica a fine settembre. Per il ${year} gli assicurati dovevano ricevere la comunicazione della cassa entro il 31 ottobre ${year - 1} e potevano disdire entro il 30 novembre.` },
      { q: 'Quali cantoni hanno i premi più bassi?', a: ranking.length >= 6
        ? `Nel ${year} le mediane più basse per gli adulti sono quelle di ${joinList(low, 'e')}; le più alte quelle di ${joinList(high, 'e')}. In diversi cantoni il prezzo cambia anche secondo la regione di premio.`
        : 'La classifica qui sopra ordina i cantoni per premio mediano. In diversi cantoni il prezzo cambia anche secondo la regione di premio.' },
      { q: 'Posso cambiare cassa durante l’anno?', a: 'Sì, se hai la franchigia ordinaria e il modello standard: la disdetta deve arrivare entro il 31 marzo e il cambio vale dal 1° luglio. Con una franchigia più alta o un modello alternativo si cambia solo dal 1° gennaio, con disdetta entro il 30 novembre.' },
    ];
  },
  leafFaq: ({ canton, age, riskClass, year, median, min, max, levers, italy, fmt }) => {
    const models = modelList(levers, 'it', 'e');
    const minor = riskClass === 'KIN';
    return [
      { q: `Quanto costa la cassa malati nel Canton ${canton} per la fascia ${age}?`, a: `Nel ${year} il premio mediano è di ${median} CHF al mese per chi abita nel cantone, ${minor ? 'senza franchigia' : 'con franchigia di 300 CHF'} e senza copertura infortuni. Fra le casse si va da ${min} a ${max} CHF. Sono premi del modello standard: con medico di famiglia, telemedicina o HMO si paga meno.` },
      { q: 'Quale cassa malati è più economica?', a: `Nel ${year} il premio più basso per questa fascia è di ${min} CHF al mese. La cassa più economica può cambiare ogni anno: la tabella qui sopra le mette in ordine di prezzo.` },
      { q: 'Come risparmio sul premio?', a: `Se abiti in Svizzera puoi cambiare cassa, modello e franchigia.${models ? ` Sconto mediano per questa fascia sul modello standard della stessa cassa: ${models}.` : ''}${levers?.deductibleSaving ? ` ${minor ? 'La franchigia di 600 CHF al posto di quella a zero' : 'La franchigia di 2.500 CHF al posto di quella di 300'} vale ${fmt(levers.deductibleSaving)} CHF al mese in meno, ma aumenta quanto paghi di tasca tua quando ti curi.` : ''} La disdetta per cambiare cassa dal 1° gennaio deve arrivare entro il 30 novembre.` },
      { q: 'I frontalieri pagano questo premio?', a: `No, se abitano in Italia. Chi resta assicurato con la LAMal paga il premio che la cassa fissa per chi abita in Italia, non quello del cantone di lavoro.${italy ? ` Per questa fascia d’età nel ${italy.year} va da ${italy.min} a ${italy.max} CHF al mese, senza infortuni.` : ''} In alternativa si può chiedere l’esenzione al cantone di lavoro entro tre mesi dall’inizio dell’attività e restare nel SSN.` },
      { q: 'Il premio cambia con l’età?', a: 'Dai 26 anni in su il premio di base è lo stesso per tutti gli adulti assicurati con la stessa cassa, regione e modello. Bambini e ragazzi fino a 18 anni e giovani adulti da 19 a 25 anni hanno premi più bassi. Nelle assicurazioni complementari, invece, il prezzo può dipendere dall’età.' },
    ];
  },
  sourcesLabel: 'Fonti',
};

const en: HealthPremiumGuideCopy = {
  cantonContext: ({ canton, year, median, gap, levers, fmt }) => {
    const region = !levers ? '' : levers.regions > 1 && levers.regionGap !== null
      ? ` (there are ${levers.regions} here, with CHF ${fmt(levers.regionGap)} a month between the dearest and the cheapest)`
      : ' (there is only one here)';
    const models = modelList(levers, 'en', 'and');
    return {
      title: 'What this number means for you',
      body: `The CHF ${median} monthly median across funds in ${canton} is the ${year} price of the standard model, with free choice of doctor, for an adult aged 26 or over who lives in the canton, with the CHF 300 deductible and no accident cover. What you actually pay depends on four things: the premium region of your municipality${region}, the insurance model, the annual deductible and the fund.${gap ? ` For the same profile, the dearest and the cheapest fund are CHF ${gap} a month apart.` : ''}${models ? ` Compared with the same fund’s standard model, the median discount depends on the model: ${models}.` : ''} If you live in Italy and work in ${canton}, these are not your figures: people who stay insured in Switzerland pay the premium their fund sets for residents of Italy, which is the same whichever canton they work in. The table is therefore for people who live here or are about to move; in the comparator you can set Italy or Switzerland as your place of residence and see the premiums that apply to you.`,
    };
  },
  cantonLevers: ({ canton, median, gap, levers, fmt }) => {
    const breakEven = levers?.deductibleSaving ? deductibleBreakEven(levers.deductibleSaving) : null;
    const models = modelList(levers, 'en', 'and');
    return {
      title: 'Four ways to lower the premium if you live in this canton',
      intro: `The CHF ${median} monthly median in ${canton} is for the standard model with the CHF 300 deductible, which is the most expensive combination. Basic benefits are identical with every fund: what changes is the price and how you get to see a doctor. The four levers below apply to people who live in Switzerland; residents of Italy can only choose the fund.`,
      bullets: [
        { heading: 'Health fund', body: `${gap ? `For the same profile the gap between the dearest and the cheapest fund is up to CHF ${gap} a month. ` : ''}Your notice must reach the fund by 30 November to switch from 1 January. With the ordinary deductible and the standard model you can also switch mid-year, giving notice by 31 March for 30 June.` },
        { heading: 'Insurance model', body: `${models ? `Median discount on the same fund’s standard model: ${models}. ` : ''}In return you agree to a fixed first point of contact, such as your chosen doctor, a telephone consultation or the HMO centre, before seeing a specialist. Exceptions such as emergencies are set out in the fund’s terms.` },
        { heading: 'Annual deductible', body: `Adults can choose CHF 300, 500, 1,000, 1,500, 2,000 or 2,500. ${levers?.deductibleSaving ? `Going from CHF 300 to CHF 2,500 lowers the premium by CHF ${fmt(levers.deductibleSaving)} a month (median across funds). ` : ''}${breakEven ? `It pays off if your healthcare costs less than about CHF ${breakEven} a year; above that the ordinary deductible is cheaper.` : 'It pays off for people with few medical bills; with regular care the ordinary deductible is cheaper.'}` },
        { heading: 'Premium region', body: `${levers && levers.regions > 1 && levers.regionGap !== null ? `${canton} has ${levers.regions} premium regions, with CHF ${fmt(levers.regionGap)} a month between their medians. ` : levers ? `${canton} has a single premium region, so the municipality does not change the price. ` : ''}What counts is where you live, not where you work: you can look up the region of each municipality on Priminfo, the FOPH calculator.` },
      ],
    };
  },
  cantonFrontalier: ({ canton }) => ({
    title: 'Living in Italy and working in this canton: what to do in the first three months',
    intro: `With a job in ${canton} you have three months from the start of work to choose between Swiss insurance (LAMal) and the Italian national health service (SSN): this is the right of option. The choice applies for as long as you work as a cross-border commuter without interruption, so prepare it before the deadline.`,
    bullets: [
      { heading: 'If you choose the SSN', body: 'You need to file a formal exemption request with the competent authority in your canton of work, with proof of cover in Italy. Registering with the ASL alone is not enough: the Federal Supreme Court has ruled that a tacit option is not valid. In Ticino the office is the Istituto delle assicurazioni sociali, Ufficio dei contributi, in Bellinzona; for the other cantons the FOPH publishes the list of offices.' },
      { heading: 'If you choose LAMal', body: 'You join, within three months, a fund that offers insurance to residents of Italy: not all of them do. The premium is the one set for Italy, not the one of the canton where you work, and only the standard model with the ordinary deductible is available. The fund gives you form S1 to register with your ASL, so you can also be treated in Italy.' },
      { heading: 'If you do nothing', body: 'After three months the obligation to insure stays in Switzerland. Joining late without a valid reason can lead to a premium surcharge.' },
      { heading: 'Dependent spouse and children', body: 'If only one parent works, the whole family follows that parent’s choice: everyone in the SSN, or everyone with the same Swiss fund, each with their own premium. If the other parent works in Italy, the children stay insured in Italy.' },
      { heading: 'When you can choose again', body: 'People insured under LAMal can request the exemption within three months of a marriage or the birth of a child. A new employer, a new canton of work or a higher premium does not reopen the choice.' },
    ],
  }),
  cantonFaq: ({ canton, year, median, gap, levers, fmt }) => [
    { q: `How much does health insurance cost in ${canton} in ${year}?`, a: `The median premium for an adult living in ${canton} is CHF ${median} a month in ${year}, with the CHF 300 deductible and no accident cover. It is the median across funds, not weighted by number of insured people.${gap ? ` The dearest and the cheapest fund are CHF ${gap} a month apart.` : ''} Open your age bracket to see every fund.` },
    { q: 'Do premium regions make a difference?', a: levers && levers.regions > 1 && levers.regionGap !== null
      ? `Yes. ${canton} has ${levers.regions} premium regions, and the highest and lowest regional medians are CHF ${fmt(levers.regionGap)} a month apart. What counts is the municipality you live in.`
      : levers
        ? `Not in ${canton}: there is a single premium region. Other cantons have two or three, with prices that depend on the municipality of residence.`
        : 'Yes, in cantons split into several regions: the premium depends on the municipality of residence. Priminfo lists the region of every municipality.' },
    { q: `I live in Italy and work in ${canton}: do I pay this premium?`, a: 'No. Residents of Italy who stay insured under LAMal pay the premium their fund sets for Italy, whichever canton they work in. Alternatively they can request an exemption within three months and stay in the SSN.' },
  ],
  rootMethodology: ({ year, ranking }) => {
    const cheapest = ranking[0];
    const dearest = ranking[ranking.length - 1];
    return {
      title: 'How to compare premiums between cantons',
      body: `Each fund calculates its own tariffs by canton, premium region, age class, deductible and model, and the Federal Office of Public Health (FOPH) reviews and approves them every autumn.${cheapest && dearest && cheapest.name !== dearest.name ? ` In ${year} the adult median ranges from CHF ${cheapest.median} a month in ${cheapest.name} to CHF ${dearest.median} in ${dearest.name}.` : ''} When you compare two cantons, look at three things: the number of premium regions, because in several cantons the price changes from one municipality to the next; the price of the same fund in both cantons, because the median sums up the market but is not a quote; and the alternative models available where you are going to live. The comparison is for people who live in Switzerland or are about to move, because the cantonal premium follows your home, not your workplace. Residents of Italy who stay insured under LAMal pay a premium set for Italy, the same whichever canton they work in. The cantonal pages below give the median, minimum, maximum and full fund ranking for every age bracket, based on official FOPH data.`,
    };
  },
  rootLevers: ({ year, levers, fmt }) => {
    const breakEven = levers?.deductibleSaving ? deductibleBreakEven(levers.deductibleSaving) : null;
    const reduction = (model: AlternativeModel) => levers?.modelReductionPct[model] !== undefined
      ? `Median discount on the standard model: ${pct(levers.modelReductionPct[model]!)}% in ${year}. ` : '';
    return {
      title: 'LAMal models, deductibles and ways to save',
      intro: 'The median we publish for each canton is for the standard model with the lowest deductible, which is the most expensive combination. People who live in Switzerland can pick an alternative model and a higher deductible: basic benefits stay the same, while the premium and the way you access care change. Residents of Italy cannot: abroad only the standard model with the ordinary deductible exists.',
      bullets: [
        { heading: 'Family doctor', body: `${reduction('hausarzt')}You choose a reference doctor and always go to that doctor first, who then refers you to a specialist. It makes sense if you already have a doctor you trust near home.` },
        { heading: 'Telemedicine', body: `${reduction('telmed')}Before booking an appointment you call the fund’s medical advice line, which tells you whether to see a doctor, go to a pharmacy or treat yourself at home.` },
        { heading: 'HMO', body: `${reduction('hmo')}You go to a medical centre that has an agreement with the fund. It is useful where the centre is close by, usually in cities.` },
        { heading: 'Annual deductible', body: `Adults choose between CHF 300, 500, 1,000, 1,500, 2,000 and 2,500; for children and teenagers the deductible starts at 0 and goes up to CHF 600. ${levers?.deductibleSaving ? `For an adult, going from CHF 300 to CHF 2,500 is worth CHF ${fmt(levers.deductibleSaving)} a month (Swiss median). ` : ''}${breakEven ? `The break-even point is around CHF ${breakEven} of medical bills a year: below it the high deductible is cheaper, above it the ordinary one.` : ''}` },
        { heading: '10% co-payment', body: 'Once you have used up the deductible you pay 10% of the costs, up to CHF 700 a year, or CHF 350 for minors. With the CHF 300 deductible an adult therefore pays at most CHF 1,000 a year for covered care, on top of the premium and the hospital contribution.' },
      ],
    };
  },
  rootFrontalier: ({ italy }) => ({
    title: 'Cross-border workers: LAMal or SSN? How the choice works',
    intro: 'People who live in Italy and work in Switzerland must insure themselves in Switzerland, but they can request an exemption and stay in the Italian national health service: this is the right of option under the agreements with the European Union. The choice has to be made within three months and applies for as long as cross-border work continues without interruption. These are the points that decide it.',
    bullets: [
      { heading: 'The premium you would pay', body: `Under LAMal you do not pay the median of the canton where you work, but the premium each fund sets for residents of Italy.${italy ? ` In ${italy.year}, for an adult aged 26 or over without accident cover, it ranges from CHF ${italy.min} to CHF ${italy.max} a month depending on the fund.` : ''} Every insured family member pays their own premium.` },
      { heading: 'The SSN contribution', body: 'As of 23 December 2026, the Italian regions had not yet implemented the health contribution introduced in 2024, according to a Chamber of Deputies document of 20 December. The 2027 budget, passed by the Chamber on 22 December and not yet law, provides for a fixed amount set by the region of between €30 and €150 a month and, for dependent family members, up to €50 a month. It concerns old cross-border workers who chose the Italian health service, cross-border workers who opt for the Italian substitute tax equal to 25% of the Swiss tax, and residents of Italy who work and stay in Switzerland and use the Italian health service. It does not concern other new cross-border workers who return home every day.' },
      { heading: 'Where you get treated', body: 'Under LAMal you can be treated in Switzerland and, by registering form S1 with your ASL, in Italy as well. Under the SSN you are treated in Italy; during a temporary stay in Switzerland the EHIC card covers necessary care, not planned treatment.' },
      { heading: 'Model and deductible', body: 'Residents of Italy only have the standard model and the ordinary deductible: CHF 300 for adults, none for minors. Family-doctor, HMO and telemedicine models and higher deductibles are reserved for people who live in Switzerland.' },
      { heading: 'Deadlines and second thoughts', body: 'The exemption request goes to the canton of work within three months of starting. People who chose LAMal can also request it within three months of a marriage or a birth; a new employer, canton or salary does not reopen the choice. An exemption that has been granted cannot be undone while you keep working without interruption.' },
    ],
  }),
  rootFaq: ({ year, ranking }) => {
    const low = ranking.slice(0, 3).map((entry) => `${entry.name} (CHF ${entry.median})`);
    const high = ranking.slice(-3).reverse().map((entry) => `${entry.name} (CHF ${entry.median})`);
    return [
      { q: 'How are LAMal premiums set?', a: `Each fund calculates its tariffs and submits them to the Federal Office of Public Health, which reviews, approves and publishes them in late September. For ${year}, policyholders had to receive their fund’s notice by 31 October ${year - 1} and could cancel by 30 November.` },
      { q: 'Which cantons have the lowest premiums?', a: ranking.length >= 6
        ? `In ${year} the lowest adult medians are in ${joinList(low, 'and')}; the highest are in ${joinList(high, 'and')}. In several cantons the price also depends on the premium region.`
        : 'The table above ranks cantons by median premium. In several cantons the price also depends on the premium region.' },
      { q: 'Can I switch fund during the year?', a: 'Yes, if you have the ordinary deductible and the standard model: your notice must arrive by 31 March and the switch takes effect on 1 July. With a higher deductible or an alternative model you can only switch from 1 January, giving notice by 30 November.' },
    ];
  },
  leafFaq: ({ canton, age, riskClass, year, median, min, max, levers, italy, fmt }) => {
    const models = modelList(levers, 'en', 'and');
    const minor = riskClass === 'KIN';
    return [
      { q: `How much does health insurance cost in ${canton} for ${age}?`, a: `In ${year} the median premium is CHF ${median} a month for people living in the canton, ${minor ? 'with no deductible' : 'with the CHF 300 deductible'} and no accident cover. Funds range from CHF ${min} to CHF ${max}. These are standard-model premiums: family-doctor, telemedicine and HMO models cost less.` },
      { q: 'Which health fund is cheapest?', a: `In ${year} the lowest premium for this bracket is CHF ${min} a month. The cheapest fund can change every year: the table above lists them by price.` },
      { q: 'How can I save on my premium?', a: `If you live in Switzerland you can change fund, model and deductible.${models ? ` Median discount for this bracket on the same fund’s standard model: ${models}.` : ''}${levers?.deductibleSaving ? ` ${minor ? 'A CHF 600 deductible instead of none' : 'A CHF 2,500 deductible instead of CHF 300'} is worth CHF ${fmt(levers.deductibleSaving)} a month, but you pay more out of pocket when you need care.` : ''} To switch fund from 1 January your notice must arrive by 30 November.` },
      { q: 'Do cross-border workers pay this premium?', a: `Not if they live in Italy. Those who stay insured under LAMal pay the premium their fund sets for residents of Italy, not the one of the canton where they work.${italy ? ` For this age bracket in ${italy.year} it ranges from CHF ${italy.min} to CHF ${italy.max} a month, without accident cover.` : ''} Alternatively they can request an exemption from the canton of work within three months of starting and stay in the SSN.` },
      { q: 'Does the premium change with age?', a: 'From age 26 the basic premium is the same for all adults with the same fund, region and model. Children and teenagers up to 18 and young adults aged 19 to 25 pay less. In supplementary insurance, by contrast, the price can depend on age.' },
    ];
  },
  sourcesLabel: 'Sources',
};

const de: HealthPremiumGuideCopy = {
  cantonContext: ({ canton, year, median, gap, levers, fmt }) => {
    const region = !levers ? '' : levers.regions > 1 && levers.regionGap !== null
      ? ` (hier gibt es ${levers.regions}, zwischen der teuersten und der günstigsten liegen ${fmt(levers.regionGap)} CHF pro Monat)`
      : ' (hier gibt es nur eine)';
    const models = modelList(levers, 'de', 'und');
    return {
      title: 'Was diese Zahl für Sie bedeutet',
      body: `Der Median aller Kassen von ${median} CHF pro Monat im Kanton ${canton} ist der Preis ${year} des Standardmodells mit freier Arztwahl für Erwachsene ab 26 Jahren, die im Kanton wohnen, mit Franchise 300 CHF und ohne Unfalldeckung. Was Sie tatsächlich zahlen, hängt von vier Dingen ab: der Prämienregion Ihrer Gemeinde${region}, dem Versicherungsmodell, der Jahresfranchise und der Krankenkasse.${gap ? ` Beim gleichen Profil liegen zwischen der teuersten und der günstigsten Kasse ${gap} CHF pro Monat.` : ''}${models ? ` Gegenüber dem Standardmodell derselben Kasse beträgt der mittlere Rabatt je nach Modell: ${models}.` : ''} Wenn Sie in Italien wohnen und im Kanton ${canton} arbeiten, gelten diese Beträge nicht für Sie: Wer in der Schweiz versichert bleibt, zahlt die Prämie, die die Kasse für Personen mit Wohnsitz in Italien festlegt, unabhängig vom Arbeitskanton. Die Tabelle richtet sich also an Personen, die hier wohnen oder bald umziehen; im Vergleich können Sie den Wohnsitz Italien oder Schweiz wählen und sehen die Prämien, die für Sie gelten.`,
    };
  },
  cantonLevers: ({ canton, median, gap, levers, fmt }) => {
    const breakEven = levers?.deductibleSaving ? deductibleBreakEven(levers.deductibleSaving) : null;
    const models = modelList(levers, 'de', 'und');
    return {
      title: 'Vier Hebel für eine tiefere Prämie, wenn Sie in diesem Kanton wohnen',
      intro: `Der Median von ${median} CHF pro Monat im Kanton ${canton} gilt für das Standardmodell mit Franchise 300 CHF, also für die teuerste Kombination. Die Grundleistungen sind bei jeder Kasse gleich: Es ändern sich der Preis und der Weg zum Arzt. Die vier Hebel gelten für Personen mit Wohnsitz in der Schweiz; wer in Italien wohnt, kann nur die Kasse wählen.`,
      bullets: [
        { heading: 'Krankenkasse', body: `${gap ? `Beim gleichen Profil beträgt der Unterschied zwischen der teuersten und der günstigsten Kasse bis zu ${gap} CHF pro Monat. ` : ''}Die Kündigung muss bis am 30. November bei der Kasse eintreffen, damit der Wechsel ab 1. Januar gilt. Mit ordentlicher Franchise und Standardmodell ist auch ein Wechsel per 30. Juni möglich, mit Kündigung bis am 31. März.` },
        { heading: 'Versicherungsmodell', body: `${models ? `Medianrabatt gegenüber dem Standardmodell derselben Kasse: ${models}. ` : ''}Dafür akzeptieren Sie eine feste erste Anlaufstelle, zum Beispiel die gewählte Hausarztpraxis, eine telefonische Beratung oder das HMO-Zentrum, bevor Sie eine Fachärztin oder einen Facharzt aufsuchen. Ausnahmen wie Notfälle stehen in den Bedingungen der Kasse.` },
        { heading: 'Jahresfranchise', body: `Erwachsene wählen zwischen 300, 500, 1'000, 1'500, 2'000 und 2'500 CHF. ${levers?.deductibleSaving ? `Der Schritt von 300 auf 2'500 CHF senkt die Prämie um ${fmt(levers.deductibleSaving)} CHF pro Monat (Median der Kassen). ` : ''}${breakEven ? `Das lohnt sich, wenn Ihre Behandlungen weniger als rund ${breakEven} CHF pro Jahr kosten; darüber ist die ordentliche Franchise günstiger.` : 'Das lohnt sich bei wenigen Arztkosten; bei regelmässigen Behandlungen ist die ordentliche Franchise günstiger.'}` },
        { heading: 'Prämienregion', body: `${levers && levers.regions > 1 && levers.regionGap !== null ? `Der Kanton ${canton} hat ${levers.regions} Prämienregionen; zwischen ihren Medianen liegen ${fmt(levers.regionGap)} CHF pro Monat. ` : levers ? `Der Kanton ${canton} hat nur eine Prämienregion, die Gemeinde ändert den Preis also nicht. ` : ''}Es zählt die Wohngemeinde, nicht der Arbeitsort: Die Region jeder Gemeinde finden Sie auf Priminfo, dem Prämienrechner des BAG.` },
      ],
    };
  },
  cantonFrontalier: ({ canton }) => ({
    title: 'Wohnsitz in Italien, Arbeit in diesem Kanton: was in den ersten drei Monaten zu tun ist',
    intro: `Mit einer Stelle im Kanton ${canton} haben Sie ab Arbeitsbeginn drei Monate Zeit, zwischen der Schweizer Krankenversicherung (KVG) und dem italienischen Gesundheitsdienst (SSN) zu wählen: Das ist das Optionsrecht. Die Wahl gilt, solange Sie ohne Unterbruch als Grenzgängerin oder Grenzgänger arbeiten, und will deshalb vor Ablauf der Frist vorbereitet sein.`,
    bullets: [
      { heading: 'Wenn Sie den SSN wählen', body: 'Nötig ist ein formelles Gesuch um Befreiung bei der zuständigen Behörde des Arbeitskantons, mit einem Nachweis der Deckung in Italien. Die Anmeldung bei der ASL allein genügt nicht: Das Bundesgericht hat entschieden, dass eine stillschweigende Option nicht gültig ist. Im Tessin ist das Istituto delle assicurazioni sociali, Ufficio dei contributi, in Bellinzona zuständig; für die übrigen Kantone veröffentlicht das BAG die Liste der Stellen.' },
      { heading: 'Wenn Sie das KVG wählen', body: 'Sie treten innerhalb von drei Monaten einer Kasse bei, die Personen mit Wohnsitz in Italien versichert: Das tun nicht alle. Es gilt die Prämie für Italien, nicht jene des Arbeitskantons, und nur das Standardmodell mit ordentlicher Franchise. Die Kasse stellt das Formular S1 aus, das Sie bei der ASL registrieren, damit Sie sich auch in Italien behandeln lassen können.' },
      { heading: 'Wenn Sie nichts tun', body: 'Nach drei Monaten bleibt die Versicherungspflicht in der Schweiz bestehen. Ein verspäteter Beitritt ohne entschuldbaren Grund kann einen Prämienzuschlag zur Folge haben.' },
      { heading: 'Ehepartner und Kinder', body: 'Arbeitet nur ein Elternteil, folgt die ganze Familie dieser Wahl: alle im SSN oder alle bei derselben Schweizer Kasse, jede Person mit eigener Prämie. Arbeitet der andere Elternteil in Italien, bleiben die Kinder in Italien versichert.' },
      { heading: 'Wann Sie neu wählen können', body: 'Wer nach KVG versichert ist, kann innerhalb von drei Monaten nach einer Heirat oder der Geburt eines Kindes die Befreiung beantragen. Ein neuer Arbeitgeber, ein anderer Arbeitskanton oder eine höhere Prämie eröffnen die Wahl nicht neu.' },
    ],
  }),
  cantonFaq: ({ canton, year, median, gap, levers, fmt }) => [
    { q: `Was kostet die Krankenkasse im Kanton ${canton} ${year}?`, a: `Die Medianprämie für Erwachsene mit Wohnsitz im Kanton ${canton} beträgt ${year} ${median} CHF pro Monat, mit Franchise 300 CHF und ohne Unfall. Es ist der Median der Kassen, nicht nach Zahl der Versicherten gewichtet.${gap ? ` Zwischen der teuersten und der günstigsten Kasse liegen ${gap} CHF pro Monat.` : ''} Öffnen Sie Ihre Altersgruppe für alle Kassen.` },
    { q: 'Spielen Prämienregionen eine Rolle?', a: levers && levers.regions > 1 && levers.regionGap !== null
      ? `Ja. Der Kanton ${canton} hat ${levers.regions} Prämienregionen, zwischen dem höchsten und dem tiefsten Median liegen ${fmt(levers.regionGap)} CHF pro Monat. Es zählt die Wohngemeinde.`
      : levers
        ? `Im Kanton ${canton} nicht: Es gibt nur eine Prämienregion. Andere Kantone haben zwei oder drei, mit unterschiedlichen Preisen je nach Wohngemeinde.`
        : 'In Kantonen mit mehreren Regionen ja: Die Prämie hängt von der Wohngemeinde ab. Priminfo nennt die Region jeder Gemeinde.' },
    { q: `Ich wohne in Italien und arbeite im Kanton ${canton}: Zahle ich diese Prämie?`, a: 'Nein. Wer in Italien wohnt und nach KVG versichert bleibt, zahlt die Prämie, die die Kasse für Italien festlegt, unabhängig vom Arbeitskanton. Alternativ kann innerhalb von drei Monaten die Befreiung beantragt werden, um im SSN zu bleiben.' },
  ],
  rootMethodology: ({ year, ranking }) => {
    const cheapest = ranking[0];
    const dearest = ranking[ranking.length - 1];
    return {
      title: 'Wie man Prämien zwischen Kantonen vergleicht',
      body: `Jede Kasse berechnet ihre Tarife nach Kanton, Prämienregion, Altersklasse, Franchise und Modell, und das Bundesamt für Gesundheit (BAG) prüft und genehmigt sie jeden Herbst.${cheapest && dearest && cheapest.name !== dearest.name ? ` ${year} reicht der Median für Erwachsene von ${cheapest.median} CHF pro Monat (${cheapest.name}) bis ${dearest.median} CHF (${dearest.name}).` : ''} Achten Sie beim Vergleich zweier Kantone auf drei Dinge: die Zahl der Prämienregionen, weil sich der Preis in mehreren Kantonen von Gemeinde zu Gemeinde ändert; den Preis derselben Kasse in beiden Kantonen, weil der Median den Markt zusammenfasst, aber keine Offerte ist; und die alternativen Modelle am künftigen Wohnort. Der Vergleich richtet sich an Personen, die in der Schweiz wohnen oder bald umziehen, denn die kantonale Prämie folgt dem Wohnsitz und nicht dem Arbeitsort. Wer in Italien wohnt und nach KVG versichert bleibt, zahlt eine für Italien festgelegte Prämie, unabhängig vom Arbeitskanton. Die Kantonsseiten unten zeigen Median, Minimum, Maximum und das vollständige Kassen-Ranking für jede Altersgruppe, mit offiziellen Daten des BAG.`,
    };
  },
  rootLevers: ({ year, levers, fmt }) => {
    const breakEven = levers?.deductibleSaving ? deductibleBreakEven(levers.deductibleSaving) : null;
    const reduction = (model: AlternativeModel) => levers?.modelReductionPct[model] !== undefined
      ? `Medianrabatt gegenüber dem Standardmodell: ${pct(levers.modelReductionPct[model]!)} % (${year}). ` : '';
    return {
      title: 'KVG-Modelle, Franchisen und Sparhebel',
      intro: 'Der Median, den wir pro Kanton veröffentlichen, gilt für das Standardmodell mit der tiefsten Franchise, also für die teuerste Kombination. Wer in der Schweiz wohnt, kann ein alternatives Modell und eine höhere Franchise wählen: Die Grundleistungen bleiben gleich, es ändern sich die Prämie und der Zugang zur Behandlung. Wer in Italien wohnt, kann das nicht: Im Ausland gibt es nur das Standardmodell mit ordentlicher Franchise.',
      bullets: [
        { heading: 'Hausarztmodell', body: `${reduction('hausarzt')}Sie wählen eine Hausarztpraxis und gehen immer zuerst dorthin; von dort werden Sie an Fachärztinnen und Fachärzte überwiesen. Sinnvoll, wenn Sie in Wohnortnähe bereits eine Praxis Ihres Vertrauens haben.` },
        { heading: 'Telmed', body: `${reduction('telmed')}Bevor Sie einen Termin vereinbaren, rufen Sie die medizinische Beratung der Kasse an. Sie sagt Ihnen, ob Sie in die Praxis, in die Apotheke oder zu Hause bleiben sollen.` },
        { heading: 'HMO', body: `${reduction('hmo')}Sie wenden sich an ein Gesundheitszentrum, das mit der Kasse zusammenarbeitet. Praktisch, wenn das Zentrum in der Nähe liegt, meist in Städten.` },
        { heading: 'Jahresfranchise', body: `Erwachsene wählen zwischen 300, 500, 1'000, 1'500, 2'000 und 2'500 CHF; für Kinder und Jugendliche beginnt die Franchise bei 0 und reicht bis 600 CHF. ${levers?.deductibleSaving ? `Für Erwachsene bringt der Schritt von 300 auf 2'500 CHF ${fmt(levers.deductibleSaving)} CHF pro Monat (Schweizer Median). ` : ''}${breakEven ? `Die Schwelle liegt bei rund ${breakEven} CHF Behandlungskosten pro Jahr: darunter lohnt sich die hohe, darüber die ordentliche Franchise.` : ''}` },
        { heading: 'Selbstbehalt von 10 %', body: 'Ist die Franchise aufgebraucht, zahlen Sie 10 % der Kosten bis höchstens 700 CHF pro Jahr, bei Minderjährigen 350 CHF. Mit der Franchise von 300 CHF zahlen Erwachsene für gedeckte Behandlungen also höchstens 1\'000 CHF pro Jahr, zusätzlich zur Prämie und zum Spitalbeitrag.' },
      ],
    };
  },
  rootFrontalier: ({ italy }) => ({
    title: 'Grenzgänger: KVG oder SSN? So funktioniert die Wahl',
    intro: 'Wer in Italien wohnt und in der Schweiz arbeitet, muss sich in der Schweiz versichern, kann aber die Befreiung beantragen und im italienischen Gesundheitsdienst bleiben: Das ist das Optionsrecht aus den Abkommen mit der Europäischen Union. Die Wahl ist innerhalb von drei Monaten zu treffen und gilt, solange die Grenzgängertätigkeit ohne Unterbruch dauert. Diese Punkte sind entscheidend.',
    bullets: [
      { heading: 'Die Prämie, die Sie zahlen würden', body: `Nach KVG zahlen Sie nicht den Median des Arbeitskantons, sondern die Prämie, die jede Kasse für Personen mit Wohnsitz in Italien festlegt.${italy ? ` ${italy.year} liegt sie für Erwachsene ab 26 Jahren ohne Unfalldeckung je nach Kasse zwischen ${italy.min} und ${italy.max} CHF pro Monat.` : ''} Jedes versicherte Familienmitglied zahlt eine eigene Prämie.` },
      { heading: 'Der Beitrag an den SSN', body: 'Stand 23. Dezember 2026 haben die italienischen Regionen den 2024 eingeführten Gesundheitsbeitrag laut einem Dokument der Abgeordnetenkammer vom 20. Dezember noch nicht umgesetzt. Das Haushaltsgesetz 2027, das die Abgeordnetenkammer am 22. Dezember angenommen hat und das noch nicht in Kraft ist, sieht einen von der Region festgelegten Fixbetrag zwischen 30 und 150 Euro pro Monat vor, für unterhaltsberechtigte Angehörige bis zu 50 Euro pro Monat. Betroffen sind alte Grenzgänger, die sich für den italienischen Gesundheitsdienst entschieden haben, Grenzgänger, die die italienische Ersatzsteuer in Höhe von 25 % der Schweizer Steuer wählen, und Personen mit Wohnsitz in Italien, die in der Schweiz arbeiten und sich dort aufhalten und den italienischen Gesundheitsdienst nutzen. Die übrigen neuen Grenzgänger, die täglich zurückkehren, sind nicht betroffen.' },
      { heading: 'Wo Sie sich behandeln lassen', body: 'Nach KVG können Sie sich in der Schweiz und, mit dem bei der ASL registrierten Formular S1, auch in Italien behandeln lassen. Mit dem SSN werden Sie in Italien behandelt; bei einem vorübergehenden Aufenthalt in der Schweiz deckt die EHIC notwendige, aber keine geplanten Behandlungen.' },
      { heading: 'Modell und Franchise', body: 'Für Personen mit Wohnsitz in Italien gelten nur das Standardmodell und die ordentliche Franchise: 300 CHF für Erwachsene, keine für Minderjährige. Hausarzt-, HMO- und Telmed-Modelle sowie höhere Franchisen sind Personen mit Wohnsitz in der Schweiz vorbehalten.' },
      { heading: 'Fristen und Meinungsänderungen', body: 'Das Gesuch um Befreiung geht innerhalb von drei Monaten nach Arbeitsbeginn an den Arbeitskanton. Wer das KVG gewählt hat, kann die Befreiung auch innerhalb von drei Monaten nach einer Heirat oder Geburt beantragen; ein neuer Arbeitgeber, Kanton oder Lohn eröffnet die Wahl nicht neu. Eine erteilte Befreiung lässt sich nicht rückgängig machen, solange Sie ohne Unterbruch arbeiten.' },
    ],
  }),
  rootFaq: ({ year, ranking }) => {
    const low = ranking.slice(0, 3).map((entry) => `${entry.name} (${entry.median} CHF)`);
    const high = ranking.slice(-3).reverse().map((entry) => `${entry.name} (${entry.median} CHF)`);
    return [
      { q: 'Wie werden KVG-Prämien festgelegt?', a: `Jede Kasse berechnet ihre Tarife und reicht sie beim Bundesamt für Gesundheit ein, das sie prüft, genehmigt und Ende September veröffentlicht. Für ${year} musste die Mitteilung der Kasse bis am 31. Oktober ${year - 1} eintreffen, kündigen konnte man bis am 30. November.` },
      { q: 'Welche Kantone haben die tiefsten Prämien?', a: ranking.length >= 6
        ? `${year} sind die Medianprämien für Erwachsene am tiefsten in ${joinList(low, 'und')}; am höchsten sind sie in ${joinList(high, 'und')}. In mehreren Kantonen hängt der Preis auch von der Prämienregion ab.`
        : 'Die Tabelle oben ordnet die Kantone nach Medianprämie. In mehreren Kantonen hängt der Preis auch von der Prämienregion ab.' },
      { q: 'Kann ich die Kasse unterjährig wechseln?', a: 'Ja, mit ordentlicher Franchise und Standardmodell: Die Kündigung muss bis am 31. März eintreffen, der Wechsel gilt ab 1. Juli. Mit höherer Franchise oder alternativem Modell ist der Wechsel nur per 1. Januar möglich, mit Kündigung bis am 30. November.' },
    ];
  },
  leafFaq: ({ canton, age, riskClass, year, median, min, max, levers, italy, fmt }) => {
    const models = modelList(levers, 'de', 'und');
    const minor = riskClass === 'KIN';
    return [
      { q: `Was kostet die Krankenkasse im Kanton ${canton} für ${age}?`, a: `${year} beträgt die Medianprämie für Personen mit Wohnsitz im Kanton ${median} CHF pro Monat, ${minor ? 'ohne Franchise' : 'mit Franchise 300 CHF'} und ohne Unfalldeckung. Die Kassen liegen zwischen ${min} und ${max} CHF. Es sind Prämien des Standardmodells: Hausarzt-, Telmed- und HMO-Modelle kosten weniger.` },
      { q: 'Welche Krankenkasse ist am günstigsten?', a: `${year} liegt die tiefste Prämie für diese Gruppe bei ${min} CHF pro Monat. Die günstigste Kasse kann jedes Jahr wechseln: Die Tabelle oben ordnet sie nach Preis.` },
      { q: 'Wie kann ich Prämie sparen?', a: `Wenn Sie in der Schweiz wohnen, können Sie Kasse, Modell und Franchise wechseln.${models ? ` Medianrabatt für diese Gruppe gegenüber dem Standardmodell derselben Kasse: ${models}.` : ''}${levers?.deductibleSaving ? ` ${minor ? 'Eine Franchise von 600 CHF statt null' : 'Eine Franchise von 2\'500 statt 300 CHF'} bringt ${fmt(levers.deductibleSaving)} CHF pro Monat, dafür zahlen Sie bei Behandlungen mehr selbst.` : ''} Für einen Wechsel ab 1. Januar muss die Kündigung bis am 30. November eintreffen.` },
      { q: 'Zahlen Grenzgänger diese Prämie?', a: `Nicht, wenn sie in Italien wohnen. Wer nach KVG versichert bleibt, zahlt die Prämie, die die Kasse für Personen mit Wohnsitz in Italien festlegt, nicht jene des Arbeitskantons.${italy ? ` Für diese Altersgruppe liegt sie ${italy.year} zwischen ${italy.min} und ${italy.max} CHF pro Monat, ohne Unfall.` : ''} Alternativ kann innerhalb von drei Monaten nach Arbeitsbeginn beim Arbeitskanton die Befreiung beantragt werden, um im SSN zu bleiben.` },
      { q: 'Ändert sich die Prämie mit dem Alter?', a: 'Ab 26 Jahren ist die Grundprämie für alle Erwachsenen mit derselben Kasse, Region und demselben Modell gleich. Kinder und Jugendliche bis 18 Jahre und junge Erwachsene von 19 bis 25 Jahren zahlen weniger. Bei Zusatzversicherungen kann der Preis dagegen vom Alter abhängen.' },
    ];
  },
  sourcesLabel: 'Quellen',
};

const fr: HealthPremiumGuideCopy = {
  cantonContext: ({ canton, year, median, gap, levers, fmt }) => {
    const region = !levers ? '' : levers.regions > 1 && levers.regionGap !== null
      ? ` (il y en a ${levers.regions} ici, avec ${fmt(levers.regionGap)} CHF par mois entre la plus chère et la moins chère)`
      : ' (il n’y en a qu’une ici)';
    const models = modelList(levers, 'fr', 'et');
    return {
      title: 'Ce que ce chiffre signifie pour vous',
      body: `La médiane des caisses, ${median} CHF par mois dans le ${frenchCanton(canton)}, est le prix ${year} du modèle standard, avec libre choix du médecin, pour un adulte dès 26 ans domicilié dans le canton, avec une franchise de 300 CHF et sans couverture accident. Ce que vous payez vraiment dépend de quatre éléments : la région de prime de votre commune${region}, le modèle d’assurance, la franchise annuelle et la caisse.${gap ? ` À profil égal, ${gap} CHF par mois séparent la caisse la plus chère de la moins chère.` : ''}${models ? ` Par rapport au modèle standard de la même caisse, le rabais médian dépend du modèle : ${models}.` : ''} Si vous habitez en Italie et travaillez dans le ${frenchCanton(canton)}, ces montants ne sont pas les vôtres : les personnes qui restent assurées en Suisse paient la prime que la caisse fixe pour les habitants de l’Italie, identique quel que soit le canton de travail. Le tableau s’adresse donc à ceux qui habitent ici ou vont s’y installer ; dans le comparateur, vous pouvez indiquer l’Italie ou la Suisse comme domicile et voir les primes qui vous concernent.`,
    };
  },
  cantonLevers: ({ canton, median, gap, levers, fmt }) => {
    const breakEven = levers?.deductibleSaving ? deductibleBreakEven(levers.deductibleSaving) : null;
    const models = modelList(levers, 'fr', 'et');
    return {
      title: 'Quatre leviers pour réduire la prime si vous habitez dans ce canton',
      intro: `La médiane de ${median} CHF par mois dans le ${frenchCanton(canton)} correspond au modèle standard avec une franchise de 300 CHF, soit la combinaison la plus chère. Les prestations de base sont les mêmes dans toutes les caisses : seuls changent le prix et l’accès au médecin. Les quatre leviers ci-dessous valent pour les personnes domiciliées en Suisse ; celles qui habitent en Italie ne peuvent choisir que la caisse.`,
      bullets: [
        { heading: 'Caisse maladie', body: `${gap ? `À profil égal, l’écart entre la caisse la plus chère et la moins chère atteint ${gap} CHF par mois. ` : ''}La résiliation doit parvenir à la caisse au plus tard le 30 novembre pour changer au 1er janvier. Avec la franchise ordinaire et le modèle standard, on peut aussi changer en milieu d’année, avec une résiliation d’ici le 31 mars pour le 30 juin.` },
        { heading: 'Modèle d’assurance', body: `${models ? `Rabais médian par rapport au modèle standard de la même caisse : ${models}. ` : ''}En contrepartie, vous acceptez un premier contact imposé, par exemple le médecin choisi, la consultation téléphonique ou le centre HMO, avant de voir un spécialiste. Les exceptions, comme les urgences, figurent dans les conditions de la caisse.` },
        { heading: 'Franchise annuelle', body: `Les adultes choisissent entre 300, 500, 1 000, 1 500, 2 000 et 2 500 CHF. ${levers?.deductibleSaving ? `Passer de 300 à 2 500 CHF réduit la prime de ${fmt(levers.deductibleSaving)} CHF par mois (médiane des caisses). ` : ''}${breakEven ? `C’est avantageux si vos soins coûtent moins d’environ ${breakEven} CHF par an ; au-delà, la franchise ordinaire revient moins cher.` : 'C’est avantageux pour qui a peu de frais médicaux ; avec des soins réguliers, la franchise ordinaire revient moins cher.'}` },
        { heading: 'Région de prime', body: `${levers && levers.regions > 1 && levers.regionGap !== null ? `Le ${frenchCanton(canton)} compte ${levers.regions} régions de prime : ${fmt(levers.regionGap)} CHF par mois séparent leurs médianes. ` : levers ? `Le ${frenchCanton(canton)} n’a qu’une région de prime, la commune ne change donc pas le prix. ` : ''}C’est la commune de domicile qui compte, pas le lieu de travail : la région de chaque commune se vérifie sur Priminfo, le calculateur de l’OFSP.` },
      ],
    };
  },
  cantonFrontalier: ({ canton }) => ({
    title: 'Habiter en Italie et travailler dans ce canton : que faire les trois premiers mois',
    intro: `Avec un emploi dans le ${frenchCanton(canton)}, vous avez trois mois dès le début de l’activité pour choisir entre l’assurance suisse (LAMal) et le service national de santé italien (SSN) : c’est le droit d’option. Le choix vaut pour toute la durée de l’activité frontalière ininterrompue, il se prépare donc avant l’échéance.`,
    bullets: [
      { heading: 'Si vous choisissez le SSN', body: 'Il faut déposer une demande formelle d’exemption auprès de l’autorité compétente du canton de travail, avec la preuve de la couverture en Italie. L’inscription à l’ASL ne suffit pas : le Tribunal fédéral a jugé qu’une option tacite n’est pas valable. Au Tessin, l’office compétent est l’Istituto delle assicurazioni sociali, Ufficio dei contributi, à Bellinzone ; pour les autres cantons, l’OFSP publie la liste des autorités.' },
      { heading: 'Si vous choisissez la LAMal', body: 'Vous vous affiliez dans les trois mois à une caisse qui assure les habitants de l’Italie : toutes ne le font pas. La prime est celle fixée pour l’Italie, pas celle du canton de travail, et seuls le modèle standard et la franchise ordinaire existent. La caisse vous remet le formulaire S1 à enregistrer auprès de l’ASL, ce qui vous permet aussi de vous faire soigner en Italie.' },
      { heading: 'Si vous ne faites rien', body: 'Passé les trois mois, l’obligation de s’assurer reste en Suisse. Une affiliation tardive sans motif excusable peut entraîner un supplément de prime.' },
      { heading: 'Conjoint et enfants à charge', body: 'Si un seul parent travaille, toute la famille suit son choix : tous au SSN, ou tous dans la même caisse suisse, chacun avec sa propre prime. Si l’autre parent travaille en Italie, les enfants restent assurés en Italie.' },
      { heading: 'Quand le choix se rouvre', body: 'Les personnes assurées selon la LAMal peuvent demander l’exemption dans les trois mois suivant un mariage ou la naissance d’un enfant. Changer d’employeur ou de canton, ou une hausse de prime, ne rouvre pas le choix.' },
    ],
  }),
  cantonFaq: ({ canton, year, median, gap, levers, fmt }) => [
    { q: `Combien coûte l’assurance maladie dans le ${frenchCanton(canton)} en ${year} ?`, a: `La prime médiane d’un adulte domicilié dans le ${frenchCanton(canton)} est de ${median} CHF par mois en ${year}, avec une franchise de 300 CHF et sans accident. C’est la médiane des caisses, non pondérée par le nombre d’assurés.${gap ? ` ${gap} CHF par mois séparent la caisse la plus chère de la moins chère.` : ''} Ouvrez votre tranche d’âge pour voir toutes les caisses.` },
    { q: 'Les régions de prime font-elles une différence ?', a: levers && levers.regions > 1 && levers.regionGap !== null
      ? `Oui. Le ${frenchCanton(canton)} compte ${levers.regions} régions de prime et ${fmt(levers.regionGap)} CHF par mois séparent la médiane la plus haute de la plus basse. C’est la commune de domicile qui compte.`
      : levers
        ? `Pas dans le ${frenchCanton(canton)} : il n’y a qu’une région de prime. D’autres cantons en ont deux ou trois, avec des prix qui dépendent de la commune de domicile.`
        : 'Oui, dans les cantons divisés en plusieurs régions : la prime dépend de la commune de domicile. Priminfo indique la région de chaque commune.' },
    { q: `J’habite en Italie et je travaille dans le ${frenchCanton(canton)} : est-ce que je paie cette prime ?`, a: 'Non. Les habitants de l’Italie qui restent assurés selon la LAMal paient la prime que la caisse fixe pour l’Italie, quel que soit le canton de travail. Ils peuvent aussi demander l’exemption dans les trois mois et rester au SSN.' },
  ],
  rootMethodology: ({ year, ranking }) => {
    const cheapest = ranking[0];
    const dearest = ranking[ranking.length - 1];
    return {
      title: 'Comment comparer les primes entre cantons',
      body: `Chaque caisse calcule ses tarifs par canton, région de prime, classe d’âge, franchise et modèle, et l’Office fédéral de la santé publique (OFSP) les examine et les approuve chaque automne.${cheapest && dearest && cheapest.name !== dearest.name ? ` En ${year}, la médiane pour un adulte va de ${cheapest.median} CHF par mois (${cheapest.name}) à ${dearest.median} CHF (${dearest.name}).` : ''} Pour comparer deux cantons, regardez trois choses : le nombre de régions de prime, car dans plusieurs cantons le prix change d’une commune à l’autre ; le prix de la même caisse dans les deux cantons, car la médiane résume le marché mais n’est pas un devis ; les modèles alternatifs disponibles là où vous allez habiter. La comparaison s’adresse à ceux qui habitent en Suisse ou vont s’y installer, parce que la prime cantonale suit le domicile et non le lieu de travail. Les habitants de l’Italie qui restent assurés selon la LAMal paient une prime fixée pour l’Italie, la même quel que soit le canton de travail. Les pages cantonales ci-dessous donnent la médiane, le minimum, le maximum et le classement complet des caisses pour chaque tranche d’âge, avec les données officielles de l’OFSP.`,
    };
  },
  rootLevers: ({ year, levers, fmt }) => {
    const breakEven = levers?.deductibleSaving ? deductibleBreakEven(levers.deductibleSaving) : null;
    const reduction = (model: AlternativeModel) => levers?.modelReductionPct[model] !== undefined
      ? `Rabais médian par rapport au modèle standard : ${pct(levers.modelReductionPct[model]!)} % en ${year}. ` : '';
    return {
      title: 'Modèles LAMal, franchises et leviers d’économie',
      intro: 'La médiane que nous publions pour chaque canton concerne le modèle standard avec la franchise la plus basse, soit la combinaison la plus chère. Les personnes domiciliées en Suisse peuvent choisir un modèle alternatif et une franchise plus élevée : les prestations de base restent les mêmes, seuls changent la prime et l’accès aux soins. Les habitants de l’Italie ne le peuvent pas : à l’étranger, seuls existent le modèle standard et la franchise ordinaire.',
      bullets: [
        { heading: 'Médecin de famille', body: `${reduction('hausarzt')}Vous choisissez un médecin de référence et passez toujours d’abord par lui : c’est lui qui vous adresse au spécialiste. Intéressant si vous avez déjà un médecin de confiance près de chez vous.` },
        { heading: 'Télémédecine', body: `${reduction('telmed')}Avant de prendre rendez-vous, vous appelez le service de conseil médical de la caisse, qui vous indique s’il faut aller chez le médecin, à la pharmacie ou vous soigner à la maison.` },
        { heading: 'HMO', body: `${reduction('hmo')}Vous vous adressez à un centre médical lié à la caisse par une convention. Pratique quand le centre est proche, en général en ville.` },
        { heading: 'Franchise annuelle', body: `Les adultes choisissent entre 300, 500, 1 000, 1 500, 2 000 et 2 500 CHF ; pour les enfants et les adolescents, la franchise va de 0 à 600 CHF. ${levers?.deductibleSaving ? `Pour un adulte, passer de 300 à 2 500 CHF représente ${fmt(levers.deductibleSaving)} CHF de moins par mois (médiane suisse). ` : ''}${breakEven ? `Le seuil se situe autour de ${breakEven} CHF de frais médicaux par an : en dessous, la franchise élevée est avantageuse, au-dessus, c’est l’ordinaire.` : ''}` },
        { heading: 'Quote-part de 10 %', body: 'Une fois la franchise épuisée, vous payez 10 % des coûts jusqu’à 700 CHF par an, 350 CHF pour les mineurs. Avec la franchise de 300 CHF, un adulte paie donc au maximum 1 000 CHF par an pour les soins couverts, en plus de la prime et de la contribution hospitalière.' },
      ],
    };
  },
  rootFrontalier: ({ italy }) => ({
    title: 'Frontaliers : LAMal ou SSN ? Comment fonctionne le choix',
    intro: 'Les personnes qui habitent en Italie et travaillent en Suisse doivent s’assurer en Suisse, mais elles peuvent demander l’exemption et rester au service national de santé italien : c’est le droit d’option prévu par les accords avec l’Union européenne. Le choix se fait dans les trois mois et vaut tant que l’activité frontalière se poursuit sans interruption. Voici les points décisifs.',
    bullets: [
      { heading: 'La prime que vous paieriez', body: `Avec la LAMal, vous ne payez pas la médiane du canton où vous travaillez, mais la prime que chaque caisse fixe pour les habitants de l’Italie.${italy ? ` En ${italy.year}, pour un adulte dès 26 ans sans couverture accident, elle va de ${italy.min} à ${italy.max} CHF par mois selon la caisse.` : ''} Chaque membre de la famille assuré paie sa propre prime.` },
      { heading: 'La contribution au SSN', body: 'Au 23 décembre 2026, les régions italiennes n’avaient pas encore mis en œuvre la contribution santé introduite en 2024, selon un document de la Chambre des députés du 20 décembre. Le budget 2027, adopté par la Chambre le 22 décembre et pas encore en vigueur, prévoit un montant fixe décidé par la région, entre 30 et 150 euros par mois, et, pour les membres de la famille à charge, jusqu’à 50 euros par mois. La contribution concerne les anciens frontaliers qui ont choisi le service de santé italien, les frontaliers qui optent pour l’impôt substitutif italien égal à 25 % de l’impôt suisse, ainsi que les personnes domiciliées en Italie qui travaillent et séjournent en Suisse et utilisent le service de santé italien. Elle ne concerne pas les autres nouveaux frontaliers qui rentrent chaque jour.' },
      { heading: 'Où vous vous faites soigner', body: 'Avec la LAMal, vous pouvez vous faire soigner en Suisse et, en enregistrant le formulaire S1 auprès de l’ASL, aussi en Italie. Avec le SSN, vous êtes soigné en Italie ; pendant un séjour temporaire en Suisse, la carte CEAM couvre les soins nécessaires, pas les soins programmés.' },
      { heading: 'Modèle et franchise', body: 'Pour les habitants de l’Italie, seuls valent le modèle standard et la franchise ordinaire : 300 CHF pour les adultes, aucune pour les mineurs. Médecin de famille, HMO, télémédecine et franchises plus élevées sont réservés aux personnes domiciliées en Suisse.' },
      { heading: 'Délais et changement d’avis', body: 'La demande d’exemption est à déposer auprès du canton de travail dans les trois mois suivant le début de l’activité. Qui a choisi la LAMal peut aussi demander l’exemption dans les trois mois suivant un mariage ou une naissance ; un nouvel employeur, un autre canton ou un autre salaire ne rouvrent pas le choix. Une exemption accordée ne peut plus être annulée tant que l’activité se poursuit sans interruption.' },
    ],
  }),
  rootFaq: ({ year, ranking }) => {
    const low = ranking.slice(0, 3).map((entry) => `${entry.name} (${entry.median} CHF)`);
    const high = ranking.slice(-3).reverse().map((entry) => `${entry.name} (${entry.median} CHF)`);
    return [
      { q: 'Comment les primes LAMal sont-elles fixées ?', a: `Chaque caisse calcule ses tarifs et les soumet à l’Office fédéral de la santé publique, qui les examine, les approuve et les publie fin septembre. Pour ${year}, les assurés devaient recevoir la communication de leur caisse au plus tard le 31 octobre ${year - 1} et pouvaient résilier jusqu’au 30 novembre.` },
      { q: 'Quels cantons ont les primes les plus basses ?', a: ranking.length >= 6
        ? `En ${year}, les médianes les plus basses pour les adultes sont celles des cantons suivants : ${joinList(low, 'et')} ; les plus élevées : ${joinList(high, 'et')}. Dans plusieurs cantons, le prix dépend aussi de la région de prime.`
        : 'Le tableau ci-dessus classe les cantons par prime médiane. Dans plusieurs cantons, le prix dépend aussi de la région de prime.' },
      { q: 'Puis-je changer de caisse en cours d’année ?', a: 'Oui, avec la franchise ordinaire et le modèle standard : la résiliation doit arriver au plus tard le 31 mars et le changement prend effet le 1er juillet. Avec une franchise plus élevée ou un modèle alternatif, on ne change qu’au 1er janvier, avec une résiliation d’ici le 30 novembre.' },
    ];
  },
  leafFaq: ({ canton, age, riskClass, year, median, min, max, levers, italy, fmt }) => {
    const models = modelList(levers, 'fr', 'et');
    const minor = riskClass === 'KIN';
    return [
      { q: `Combien coûte l’assurance maladie dans le ${frenchCanton(canton)} pour ${age} ?`, a: `En ${year}, la prime médiane est de ${median} CHF par mois pour les personnes domiciliées dans le canton, ${minor ? 'sans franchise' : 'avec une franchise de 300 CHF'} et sans couverture accident. Selon la caisse, elle va de ${min} à ${max} CHF. Il s’agit du modèle standard : médecin de famille, télémédecine et HMO coûtent moins cher.` },
      { q: 'Quelle caisse maladie est la moins chère ?', a: `En ${year}, la prime la plus basse pour cette tranche est de ${min} CHF par mois. La caisse la moins chère peut changer chaque année : le tableau ci-dessus les classe par prix.` },
      { q: 'Comment économiser sur la prime ?', a: `Si vous habitez en Suisse, vous pouvez changer de caisse, de modèle et de franchise.${models ? ` Rabais médian pour cette tranche par rapport au modèle standard de la même caisse : ${models}.` : ''}${levers?.deductibleSaving ? ` ${minor ? 'Une franchise de 600 CHF au lieu de zéro' : 'Une franchise de 2 500 CHF au lieu de 300'} représente ${fmt(levers.deductibleSaving)} CHF de moins par mois, mais augmente ce que vous payez vous-même en cas de soins.` : ''} Pour changer de caisse au 1er janvier, la résiliation doit arriver au plus tard le 30 novembre.` },
      { q: 'Les frontaliers paient-ils cette prime ?', a: `Non, s’ils habitent en Italie. Ceux qui restent assurés selon la LAMal paient la prime que la caisse fixe pour les habitants de l’Italie, pas celle du canton de travail.${italy ? ` Pour cette tranche d’âge, elle va en ${italy.year} de ${italy.min} à ${italy.max} CHF par mois, sans accident.` : ''} Ils peuvent aussi demander l’exemption au canton de travail dans les trois mois suivant le début de l’activité et rester au SSN.` },
      { q: 'La prime change-t-elle avec l’âge ?', a: 'Dès 26 ans, la prime de base est la même pour tous les adultes assurés auprès de la même caisse, dans la même région et le même modèle. Les enfants et adolescents jusqu’à 18 ans et les jeunes adultes de 19 à 25 ans paient moins. Dans les assurances complémentaires, en revanche, le prix peut dépendre de l’âge.' },
    ];
  },
  sourcesLabel: 'Sources',
};

export const HEALTH_PREMIUM_GUIDE_COPY: Record<HealthPremiumLocale, HealthPremiumGuideCopy> = { it, en, de, fr };

// ── Riquadro «Consiglio» e riga di classifica ──────────────────

export type PremiumTier = 'cheap' | 'mid' | 'expensive';

export interface HealthPremiumAdviceCopy {
  eyebrow: string;
  /** Posizione del cantone (1 = più economico) e distanza fra le casse. */
  head: (input: { canton: string; tier: PremiumTier; position: number; total: number; gap: string | null }) => string;
  /** Variazione sull'anno precedente del dataset, mai un anno scritto a mano. */
  yoy: (input: { delta: string; priorYear: number; stable: boolean }) => string;
  rankingLine: (canton: string, position: number, total: number) => string;
}

export const HEALTH_PREMIUM_ADVICE_COPY: Record<HealthPremiumLocale, HealthPremiumAdviceCopy> = {
  it: {
    eyebrow: 'Consiglio',
    head: ({ canton, tier, position, total, gap }) => {
      const label = { cheap: 'fra i più economici', mid: 'nella fascia centrale', expensive: 'fra i più cari' }[tier];
      return `${canton} è ${position}° su ${total} cantoni per premio mediano: ${label}.${gap ? ` Per lo stesso profilo, fra la cassa più cara e la più economica ci sono CHF ${gap} al mese.` : ''}`;
    },
    yoy: ({ delta, priorYear, stable }) => stable
      ? `Rispetto al ${priorYear} i premi sono quasi fermi (${delta}).`
      : `Rispetto al ${priorYear} la variazione mediana è del ${delta}.`,
    rankingLine: (canton, position, total) =>
      `${canton} è ${position}° su ${total} cantoni, dal più economico al più caro: ${position - 1} ${position === 2 ? 'costa' : 'costano'} meno, ${total - position} ${total - position === 1 ? 'costa' : 'costano'} di più.`,
  },
  en: {
    eyebrow: 'Recommendation',
    head: ({ canton, tier, position, total, gap }) => {
      const label = { cheap: 'among the cheapest', mid: 'in the middle tier', expensive: 'among the most expensive' }[tier];
      return `${canton} ranks ${position} of ${total} cantons by median premium: ${label}.${gap ? ` For the same profile, the dearest and the cheapest fund are CHF ${gap} a month apart.` : ''}`;
    },
    yoy: ({ delta, priorYear, stable }) => stable
      ? `Premiums are almost unchanged from ${priorYear} (${delta}).`
      : `The median change from ${priorYear} is ${delta}.`,
    rankingLine: (canton, position, total) =>
      `${canton} ranks ${position} of ${total} cantons, from cheapest to dearest: ${position - 1} ${position === 2 ? 'costs' : 'cost'} less, ${total - position} ${total - position === 1 ? 'costs' : 'cost'} more.`,
  },
  de: {
    eyebrow: 'Empfehlung',
    head: ({ canton, tier, position, total, gap }) => {
      const label = { cheap: 'einer der günstigsten', mid: 'im Mittelfeld', expensive: 'einer der teuersten' }[tier];
      return `${canton} liegt nach Medianprämie auf Platz ${position} von ${total} Kantonen: ${label}.${gap ? ` Beim gleichen Profil liegen zwischen der teuersten und der günstigsten Kasse CHF ${gap} pro Monat.` : ''}`;
    },
    yoy: ({ delta, priorYear, stable }) => stable
      ? `Gegenüber ${priorYear} sind die Prämien fast unverändert (${delta}).`
      : `Gegenüber ${priorYear} beträgt die Medianveränderung ${delta}.`,
    rankingLine: (canton, position, total) =>
      `${canton}: Platz ${position} von ${total} Kantonen, vom günstigsten zum teuersten. Günstiger: ${position - 1}, teurer: ${total - position}.`,
  },
  fr: {
    eyebrow: 'Conseil',
    head: ({ canton, tier, position, total, gap }) => {
      const label = { cheap: 'parmi les moins chers', mid: 'au milieu du classement', expensive: 'parmi les plus chers' }[tier];
      return `${canton} : ${position === 1 ? '1er' : `${position}e`} sur ${total} cantons selon la prime médiane, ${label}.${gap ? ` À profil égal, CHF ${gap} par mois séparent la caisse la plus chère de la moins chère.` : ''}`;
    },
    yoy: ({ delta, priorYear, stable }) => stable
      ? `Par rapport à ${priorYear}, les primes sont presque stables (${delta}).`
      : `Par rapport à ${priorYear}, la variation médiane est de ${delta}.`,
    rankingLine: (canton, position, total) =>
      `${canton} : ${position === 1 ? '1er' : `${position}e`} sur ${total} cantons, du moins cher au plus cher. ${position - 1} ${position === 2 ? 'coûte' : 'coûtent'} moins, ${total - position} ${total - position === 1 ? 'coûte' : 'coûtent'} plus.`,
  },
};
