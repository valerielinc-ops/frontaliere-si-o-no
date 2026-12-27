/**
 * Testi delle checklist PDF offerte da LeadMagnetCTA, nelle quattro lingue del sito.
 *
 * Prima il PDF usciva solo in italiano, anche dalle pagine en/de/fr, e portava cifre scritte a mano
 * che nessuno aggiornava. Qui le cifre che cambiano ogni anno arrivano dai moduli che già le tengono:
 * tariffe del Ticino, scadenze italiane, parametri previdenziali.
 *
 * Fonti dei testi che non vengono da un modulo:
 *  - permesso G: ALC (RS 0.142.112.681) all. I art. 7; Cantone Ticino, avvertenze sul permesso G;
 *  - scelta fra LAMal e servizio italiano, premi e franchigia per chi abita in Italia: UFSP;
 *  - infortuni: LAINF (RS 832.20) e OAINF art. 13, otto ore alla settimana;
 *  - arrivo in Svizzera: SEM, FAQ sulla libera circolazione; UFSP, obbligo d'assicurazione;
 *    UDSC, masserizie di trasloco; ch.ch, licenza di condurre estera;
 *  - AIRE: legge 470/1988; INPS, totalizzazione dei periodi in Stati UE;
 *  - rendita AVS: promemoria 3.01, stato al 1° gennaio 2026;
 *  - secondo pilastro: LPP (RS 831.40) art. 66; vacanze: CO (RS 220) art. 329a;
 *  - salari: UST, struttura dei salari 2024; Cantone Ticino, salario minimo 2026 e 2027.
 *
 * Caricato solo quando qualcuno scarica il PDF (import dinamico), quindi fuori dal bundle iniziale.
 */
import {
 AVS_FULL_CONTRIBUTION_YEARS,
 AVS_MAX_MONTHLY_CHF,
 AVS_MIN_MONTHLY_CHF,
 LPP_ENTRY_THRESHOLD_CHF,
 PENSION_PARAMETERS_YEAR,
 PILLAR_3A_MAX_WITH_LPP_CHF,
} from '@/services/pensionParameters';
import { ITALIAN_TAX_DEADLINES, currentDeclarationYear, formatDeadline } from '@/services/italianTaxDeadlines';
import { ticinoTariffRateForMonthly, type TicinoWithholdingTaxYear } from '@/services/withholdingTariffTi';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import type { LeadMagnetVariant } from '@/components/shared/LeadMagnetCTA';

export type ChecklistLocale = 'it' | 'en' | 'de' | 'fr';

export interface ChecklistSection {
 heading: string;
 items: string[];
}

export interface Checklist {
 title: string;
 subtitle: string;
 sections: ChecklistSection[];
 nextSteps: string[];
}

/** Redditi mensili mostrati nella tabella dell'imposta alla fonte. */
const RATE_ROWS_CHF = [4000, 5000, 6000, 8000, 10000] as const;

interface ChecklistData {
 declarationYear: number;
 tariffYear: TicinoWithholdingTaxYear;
 deadlines: { cu: string; precompilata: string; saldo: string; modello730: string; redditiPF: string; secondoAcconto: string };
 rates: Array<{ income: string; old: string; next: string }>;
 avsMin: string;
 avsMax: string;
 lppEntry: string;
 pillar3aMax: string;
}

const GROUP_SEPARATOR: Record<ChecklistLocale, string> = { it: "'", en: ',', de: "'", fr: '\u00a0' };

function groupThousands(value: number, locale: ChecklistLocale): string {
 return String(Math.round(value)).replace(/\B(?=(\d{3})+$)/g, GROUP_SEPARATOR[locale]);
}

function percent(fraction: number, locale: ChecklistLocale): string {
 const text = (fraction * 100).toFixed(1);
 return locale === 'en' ? text : text.replace('.', ',');
}

function checklistData(locale: ChecklistLocale, now: Date): ChecklistData {
 const declarationYear = currentDeclarationYear(now);
 const tariffYear = defaultTicinoCalculatorTaxYear(now);
 const dates = ITALIAN_TAX_DEADLINES[declarationYear];
 const date = (iso: string) => formatDeadline(iso, locale);
 return {
  declarationYear,
  tariffYear,
  deadlines: {
   cu: date(dates.cu),
   precompilata: date(dates.precompilata),
   saldo: date(dates.saldo),
   modello730: date(dates.modello730),
   redditiPF: date(dates.redditiPF),
   secondoAcconto: date(dates.secondoAcconto),
  },
  rates: RATE_ROWS_CHF.map((income) => ({
   income: groupThousands(income, locale),
   old: percent(ticinoTariffRateForMonthly('A0', income, tariffYear), locale),
   next: percent(ticinoTariffRateForMonthly('R0', income, tariffYear), locale),
  })),
  avsMin: groupThousands(AVS_MIN_MONTHLY_CHF, locale),
  avsMax: groupThousands(AVS_MAX_MONTHLY_CHF, locale),
  lppEntry: groupThousands(LPP_ENTRY_THRESHOLD_CHF, locale),
  pillar3aMax: groupThousands(PILLAR_3A_MAX_WITH_LPP_CHF, locale),
 };
}

type ChecklistBook = Record<LeadMagnetVariant, Checklist>;

function italian(d: ChecklistData): ChecklistBook {
 const oldWorker = "Vecchio frontaliere: ha lavorato come dipendente in Ticino, nei Grigioni o in Vallese tra il 31 dicembre 2018 e il 17 luglio 2023, abitando in un comune di confine riconosciuto dal Cantone e rientrando di regola ogni giorno. Paga le imposte sullo stipendio solo in Svizzera, senza una data di fine.";
 const newWorker = "Nuovo frontaliere: abita in un comune italiano dell'elenco, rientra di regola ogni giorno e non è un vecchio frontaliere. Paga in Svizzera l'80% dell'imposta alla fonte ordinaria e dichiara lo stesso stipendio in Italia, con 10.000 euro di franchigia e il credito per l'imposta svizzera.";
 const permit = 'Per i cittadini UE/AELS il permesso G vale in tutta la Svizzera, senza limiti di distanza dal confine. Dura cinque anni se il contratto è a tempo indeterminato o supera un anno; altrimenti dura quanto il contratto.';
 const renewal = 'Il rinnovo non è automatico: in Ticino va chiesto almeno 14 giorni prima della scadenza.';
 const health = "Se abiti in Italia hai tre mesi dall'inizio del lavoro per chiedere al Cantone in cui lavori l'esenzione dalla LAMal e restare nel servizio sanitario italiano. Senza domanda vale l'obbligo di assicurarti in Svizzera.";
 const healthFinal = 'La scelta resta valida finché continui a lavorare in Svizzera senza interruzioni.';
 const contributions = "Contributi a carico tuo nel 2026: AVS, AI e IPG 5,3% dello stipendio; assicurazione contro la disoccupazione 1,1% fino a 148'200 franchi l'anno.";
 const telework = "Con il telelavoro dall'Italia sotto il 25% del tempo resti assicurato in Svizzera; tra il 25% e il 49,9% serve il certificato A1 chiesto dal datore di lavoro. Per le imposte dei frontalieri il limite è il 25%.";
 const pillar3a = "Versare nel pilastro 3a non riduce da solo l'imposta alla fonte. In Ticino chi ha almeno il 90% dei redditi imponibile in Svizzera può chiedere online il ricalcolo entro il 31 marzo dell'anno dopo. Il risparmio non è garantito.";
 return {
  tax_checklist: {
   title: `Checklist fiscale per frontalieri ${d.declarationYear}`,
   subtitle: 'Regime, scadenze italiane e documenti',
   sections: [
    { heading: 'Quale regime vale per te', items: [oldWorker, newWorker] },
    { heading: `Scadenze italiane del ${d.declarationYear}`, items: [
     `Certificazione Unica: ${d.deadlines.cu}`,
     `Dichiarazione precompilata online: dal ${d.deadlines.precompilata}`,
     `Saldo e primo acconto IRPEF: ${d.deadlines.saldo}`,
     `Modello 730: ${d.deadlines.modello730}`,
     `Modello Redditi Persone fisiche: ${d.deadlines.redditiPF}`,
     `Secondo acconto IRPEF: ${d.deadlines.secondoAcconto}`,
     "Una proroga può spostare queste date: controlla sul sito dell'Agenzia delle Entrate.",
    ] },
    { heading: 'Documenti da preparare', items: [
     "Certificato di salario svizzero dell'anno, con l'imposta alla fonte trattenuta",
     'Buste paga ed estratti conto con la data in cui hai ricevuto ogni stipendio',
     'Certificazione Unica, se hai avuto anche redditi in Italia',
     'Saldi del conto svizzero, per verificare se va dichiarato',
    ] },
    { heading: 'Come si compila', items: [
     "Modello 730: stipendio svizzero intero nel quadro C con il codice 4, credito per l'imposta svizzera nel rigo G4. I 10.000 euro li toglie chi calcola l'imposta.",
     'Modello Redditi Persone fisiche: stipendio nel quadro RC, credito nel quadro CE.',
     'Cambio: quello del giorno in cui hai ricevuto lo stipendio, o del giorno precedente più vicino. La media del mese vale solo se in quei giorni il cambio non è stato fissato.',
    ] },
   ],
   nextSteps: ['Calcola imposta svizzera e IRPEF con il simulatore', 'Apri la guida alla dichiarazione dei redditi'],
  },
  salary_guide: {
   title: 'Guida allo stipendio del frontaliere',
   subtitle: 'Trattenute, riferimenti e domande prima di firmare',
   sections: [
    { heading: `Imposta alla fonte in Ticino nel ${d.tariffYear}, senza coniuge né figli`, items: [
     ...d.rates.map((r) => `${r.income} franchi al mese: ${r.old}% da vecchio frontaliere, ${r.next}% da nuovo frontaliere`),
     'Il reddito mensile è quello annuo diviso per 12, tredicesima compresa. Con coniuge o figli le aliquote cambiano.',
    ] },
    { heading: 'Le altre trattenute', items: [
     contributions,
     `Secondo pilastro: obbligatorio nel ${PENSION_PARAMETERS_YEAR} sopra ${d.lppEntry} franchi l'anno presso lo stesso datore. Il datore paga almeno la metà dei contributi; la tua quota dipende dalla cassa pensioni e dall'età.`,
    ] },
    { heading: 'Riferimenti in Ticino', items: [
     "Salario minimo cantonale: da 20.00 a 20.50 franchi l'ora nel 2026, da 20.50 a 21.00 nel 2027, secondo il settore.",
     "Salario mediano nel 2024: 5'708 franchi al mese in Ticino, 7'024 in tutta la Svizzera (Ufficio federale di statistica).",
     'La tredicesima spetta se la prevede il contratto o il contratto collettivo: la legge non la impone.',
     'Le vacanze sono almeno quattro settimane l\'anno, cinque fino ai 20 anni.',
    ] },
    { heading: 'Da chiedere prima di firmare', items: [
     'Lo stipendio annuo è diviso in 12 o in 13 mensilità?',
     'Quanto paga il datore per il secondo pilastro?',
     'In caso di malattia, quale parte dello stipendio è coperta e per quanto tempo?',
     "Quanti giorni posso lavorare da casa e chi richiede il certificato A1?",
     telework,
     "Qual è l’orario settimanale e come vengono gestiti gli straordinari?",
    ] },
    { heading: "Dalla data di inizio", items: [
     "Entro il giorno prima dell’inizio: per un impiego presso un datore svizzero di massimo tre mesi per anno civile soggetto a notifica, verifica che il datore abbia notificato l’assunzione. Fonte: SEM, procedura di notifica.",
     "https://www.sem.admin.ch/it/procedura-di-notifica/",
     "Entro 3 mesi dall’inizio del lavoro: se hai diritto di opzione e scegli l’assicurazione italiana, presenta la richiesta di esenzione all’autorità del cantone di lavoro. Fonte: UFSP, Assicurazione malattie dei frontalieri.",
     "https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera/",
    ] },
   ],
   nextSteps: ['Calcola il tuo netto con il simulatore', 'Confronta gli stipendi per professione'],
  },
  relocation: {
   title: "Checklist per trasferirsi dall'Italia alla Svizzera",
   subtitle: 'Permesso, cassa malati, masserizie, auto e patente',
   sections: [
    { heading: 'Permesso e Comune', items: [
     'Se trasferisci la residenza in Svizzera chiedi il permesso B. Con un contratto di almeno un anno o a tempo indeterminato dura cinque anni.',
     "Annuncia l'arrivo al Comune entro 14 giorni e prima di iniziare a lavorare.",
     'Nessuna norma obbliga un frontaliere a trasferirsi: chi abita in Italia e rientra almeno una volta alla settimana tiene il permesso G.',
    ] },
    { heading: 'Cassa malati', items: [
     'Assicurati entro tre mesi da quando prendi domicilio in Svizzera.',
     'Se rispetti il termine sei coperto dal primo giorno, e da quel giorno paghi anche i premi.',
     "Dopo i tre mesi la copertura parte dall'iscrizione e il premio può essere più alto.",
    ] },
    { heading: 'Masserizie, auto e patente', items: [
     'Mobili e oggetti usati da te per almeno sei mesi entrano senza dazio: compila il modulo per le masserizie di trasloco e presentalo alla dogana.',
     "Vale anche per l'auto, se l'hai usata all'estero per almeno sei mesi. Portala a un valico con personale al primo ingresso.",
     'Cambia la patente italiana con quella svizzera entro 12 mesi.',
    ] },
    { heading: 'In Italia', items: ["Iscriviti all'AIRE entro 90 giorni, tramite il consolato."] },
   ],
   nextSteps: ['Simula il netto da residente e da frontaliere', 'Confronta i premi delle casse malati'],
  },
  insurance: {
   title: 'Guida LAMal per frontalieri',
   subtitle: 'La scelta, i premi e la franchigia per chi abita in Italia',
   sections: [
    { heading: 'La scelta', items: [health, healthFinal] },
    { heading: 'Se scegli la LAMal', items: [
     'Puoi farti curare sia in Svizzera sia in Italia, e non solo per le urgenze.',
     'Non paghi il premio del Ticino: ogni cassa malati ne fissa uno per chi abita in Italia.',
     'Nel 2026 un adulto paga tra 279.00 e 487.20 franchi al mese senza infortuni; nel 2027 tra 306.90 e 509.40.',
     "La franchigia è una sola: 300 franchi l'anno per gli adulti. Franchigie più alte e modelli HMO, Telmed o medico di famiglia sono riservati a chi abita in Svizzera.",
    ] },
    { heading: 'Infortuni', items: [
     'Se lavori almeno otto ore alla settimana per lo stesso datore sei già assicurato anche per gli infortuni fuori dal lavoro: puoi togliere quella copertura dalla LAMal.',
    ] },
   ],
   nextSteps: ['Confronta i premi per chi abita in Italia', 'Segna la data in cui scadono i tre mesi'],
  },
  pension: {
   title: 'Guida alla pensione tra Svizzera e Italia',
   subtitle: 'AVS, secondo pilastro, pilastro 3a e INPS',
   sections: [
    { heading: 'AVS', items: [
     'Basta un anno intero di contributi per avere diritto a una rendita.',
     `Rendita completa con ${AVS_FULL_CONTRIBUTION_YEARS} anni di contributi: da ${d.avsMin} a ${d.avsMax} franchi al mese nel ${PENSION_PARAMETERS_YEAR}. Dal 2026 a dicembre si aggiunge una tredicesima mensilità.`,
     'Età di riferimento: 65 anni. Per le donne sale per gradi: 64 anni e 6 mesi per le nate nel 1962, 64 e 9 mesi per le nate nel 1963, 65 anni dalle nate nel 1964.',
    ] },
    { heading: 'Italia e Svizzera insieme', items: [
     'I periodi lavorati nei due Paesi si sommano per raggiungere il diritto alla pensione; ogni Paese paga la parte che gli spetta.',
     "Se abiti in Italia presenti la domanda all'INPS: la procedura parte anche in Svizzera. Fallo tre o quattro mesi prima.",
    ] },
    { heading: 'Secondo pilastro e 3a', items: [
     "Capitale e rendita del secondo pilastro: per chi abita in Italia si applica di norma un'imposta sostitutiva del 5% (legge italiana 413/1991, art. 76).",
     `Pilastro 3a: fino a ${d.pillar3aMax} franchi nel ${PENSION_PARAMETERS_YEAR} per chi ha una cassa pensioni.`,
     pillar3a,
    ] },
   ],
   nextSteps: ['Stima la tua pensione con il pianificatore', 'Chiedi alla cassa AVS un estratto dei contributi'],
  },
  generic: {
   title: 'Guida essenziale per frontalieri',
   subtitle: 'Permesso, imposte, assicurazione malattia e dogana',
   sections: [
    { heading: 'Permesso G', items: [permit, renewal] },
    { heading: 'Imposte e contributi', items: [oldWorker, newWorker, contributions, telework] },
    { heading: 'Assicurazione malattia', items: [health, healthFinal] },
    { heading: 'Dogana', items: [
     "Verso la Svizzera: merce per uso privato fino a 150 franchi a persona al giorno senza IVA. Se superi la cifra, l'IVA si paga su tutto il valore.",
     "Verso l'Italia: per chi è frontaliere o abita entro 15 km dal confine il limite è di 50 euro, con quantità ridotte di alcol e tabacco.",
    ] },
   ],
   nextSteps: ['Calcola il tuo netto con il simulatore', 'Controlla se il tuo comune è nell\'elenco'],
  },
 };
}

function english(d: ChecklistData): ChecklistBook {
 const oldWorker = '"Old" cross-border worker: was employed in Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023 while living in an Italian municipality the canton recognised as a border municipality and, as a rule, returning home every day. Pays tax on the salary only in Switzerland, with no end date.';
 const newWorker = '"New" cross-border worker: lives in a listed Italian municipality, returns home as a rule every day and is not an "old" one. Pays 80% of the ordinary tax at source in Switzerland and declares the same salary in Italy, with a €10,000 allowance and a credit for the Swiss tax.';
 const permit = 'For EU/EFTA citizens the G permit is valid throughout Switzerland, with no limit on distance from the border. It lasts five years if the contract is open-ended or longer than one year; otherwise it lasts as long as the contract.';
 const renewal = 'Renewal is not automatic: in Ticino you must apply at least 14 days before it expires.';
 const health = 'If you live in Italy, you have three months from the start of your job to ask the canton where you work for an exemption from LAMal and stay in the Italian health service. If you do not apply, you must take out insurance in Switzerland.';
 const healthFinal = 'The choice stands for as long as you keep working in Switzerland without a break.';
 const contributions = 'Contributions you pay in 2026: OASI, DI and EO 5.3% of your salary; unemployment insurance 1.1% up to CHF 148,200 a year.';
 const telework = "If you telework from Italy for less than 25% of your time, you stay insured in Switzerland; between 25% and 49.9% you need an A1 certificate requested by your employer. For cross-border workers' taxes the limit is 25%.";
 const pillar3a = 'Paying into pillar 3a does not reduce tax at source by itself. In Ticino, people with at least 90% of their income taxable in Switzerland can ask online for a recalculation by 31 March of the following year. A saving is not guaranteed.';
 return {
  tax_checklist: {
   title: `Tax checklist for cross-border workers ${d.declarationYear}`,
   subtitle: 'Tax status, Italian deadlines and documents',
   sections: [
    { heading: 'Which rules apply to you', items: [oldWorker, newWorker] },
    { heading: `Italian deadlines in ${d.declarationYear}`, items: [
     `Certificazione Unica (income statement): ${d.deadlines.cu}`,
     `Pre-filled return online: from ${d.deadlines.precompilata}`,
     `IRPEF balance and first advance: ${d.deadlines.saldo}`,
     `Form 730: ${d.deadlines.modello730}`,
     `Form Redditi Persone fisiche: ${d.deadlines.redditiPF}`,
     `Second IRPEF advance: ${d.deadlines.secondoAcconto}`,
     'An extension can move these dates: check the Italian tax agency (Agenzia delle Entrate) website.',
    ] },
    { heading: 'Documents to gather', items: [
     'Swiss salary certificate for the year, showing the tax withheld at source',
     'Payslips and bank statements showing the date you received each salary',
     'Certificazione Unica, if you also had income in Italy',
     'Swiss account balances, to check whether the account must be declared',
    ] },
    { heading: 'How to fill it in', items: [
     'Form 730: full Swiss salary in section C with code 4, credit for Swiss tax in line G4. Whoever calculates the tax deducts the €10,000.',
     'Form Redditi Persone fisiche: salary in section RC, credit in section CE.',
     'Exchange rate: the rate of the day you received the salary, or of the closest previous day. The monthly average applies only if no rate was set on those days.',
    ] },
   ],
   nextSteps: ['Work out Swiss tax and IRPEF with the simulator', 'Open the guide to the Italian tax return'],
  },
  salary_guide: {
   title: 'Salary guide for cross-border workers',
   subtitle: 'Deductions, benchmarks and questions before you sign',
   sections: [
    { heading: `Tax at source in Ticino in ${d.tariffYear}, no spouse or children`, items: [
     ...d.rates.map((r) => `CHF ${r.income} a month: ${r.old}% as an "old" cross-border worker, ${r.next}% as a "new" one`),
     'Monthly income is annual income divided by 12, including the 13th salary. Rates change with a spouse or children.',
    ] },
    { heading: 'Other deductions', items: [
     contributions,
     `Second pillar: compulsory in ${PENSION_PARAMETERS_YEAR} above CHF ${d.lppEntry} a year with the same employer. The employer pays at least half of the contributions; your share depends on the pension fund and your age.`,
    ] },
    { heading: 'Benchmarks in Ticino', items: [
     'Cantonal minimum wage: CHF 20.00 to 20.50 an hour in 2026, CHF 20.50 to 21.00 in 2027, depending on the sector.',
     'Median salary in 2024: CHF 5,708 a month in Ticino, CHF 7,024 in Switzerland as a whole (Federal Statistical Office).',
     'A 13th salary is due if your contract or the collective agreement provides for it: the law does not require it.',
     'Holidays are at least four weeks a year, five up to the age of 20.',
    ] },
    { heading: 'Ask before you sign', items: [
     'Is the annual salary paid in 12 or 13 instalments?',
     'How much does the employer pay into the second pillar?',
     'If you fall ill, how much of your salary is covered and for how long?',
     "How many days may I work from home and who requests the A1 certificate?",
     telework,
     "What are the weekly working hours and how is overtime handled?",
    ] },
    { heading: "From your start date", items: [
     "By the day before you start: for a job with a Swiss employer lasting up to three months per calendar year and subject to notification, check that the employer has filed it. Source: SEM, notification procedure.",
     "https://www.sem.admin.ch/en/notification-procedure/",
     "Within 3 months of starting work: if you have the right to choose and opt for Italian health insurance, apply for exemption to the authority in your canton of work. Source: FOPH, health insurance for cross-border workers.",
     "https://www.bag.admin.ch/en/health-insurance-cross-border-commuters-working-in-switzerland/",
    ] },
   ],
   nextSteps: ['Work out your net salary with the simulator', 'Compare salaries by occupation'],
  },
  relocation: {
   title: 'Checklist for moving from Italy to Switzerland',
   subtitle: 'Permit, health insurance, household goods, car and licence',
   sections: [
    { heading: 'Permit and municipality', items: [
     'If you move your residence to Switzerland, you apply for a B permit. With an open-ended contract or one of at least a year, it lasts five years.',
     'Register with the municipality within 14 days of arriving and before you start work.',
     'No rule requires a cross-border worker to move: people who live in Italy and go home at least once a week keep the G permit.',
    ] },
    { heading: 'Health insurance', items: [
     'Take out insurance within three months of becoming resident in Switzerland.',
     'If you meet the deadline you are covered from the first day, and you also pay premiums from that day.',
     'After three months, cover starts when you sign up and the premium can be higher.',
    ] },
    { heading: 'Household goods, car and licence', items: [
     'Furniture and belongings you have used for at least six months enter duty-free: fill in the form for household effects and hand it in at customs.',
     'The same applies to your car if you have used it abroad for at least six months. Bring it to a staffed crossing on first entry.',
     'Exchange your Italian driving licence for a Swiss one within 12 months.',
    ] },
    { heading: 'In Italy', items: ['Register with AIRE within 90 days, through the consulate.'] },
   ],
   nextSteps: ['Simulate your net salary as a resident and as a cross-border worker', 'Compare health insurance premiums'],
  },
  insurance: {
   title: 'LAMal guide for cross-border workers',
   subtitle: 'The choice, premiums and deductible if you live in Italy',
   sections: [
    { heading: 'The choice', items: [health, healthFinal] },
    { heading: 'If you choose LAMal', items: [
     'You can get treatment in both Switzerland and Italy, not only in an emergency.',
     'You do not pay the Ticino premium: each health insurer sets one for people who live in Italy.',
     'In 2026 an adult pays between CHF 279.00 and 487.20 a month without accident cover; in 2027 between CHF 306.90 and 509.40.',
     'There is a single deductible: CHF 300 a year for adults. Higher deductibles and the HMO, Telmed or family doctor models are only for people who live in Switzerland.',
    ] },
    { heading: 'Accidents', items: [
     'If you work at least eight hours a week for the same employer, you are already insured for accidents outside work too: you can leave that cover out of LAMal.',
    ] },
   ],
   nextSteps: ['Compare premiums for people who live in Italy', 'Note the date your three months run out'],
  },
  pension: {
   title: 'Pension guide for Switzerland and Italy',
   subtitle: 'AVS, second pillar, pillar 3a and INPS',
   sections: [
    { heading: 'AVS (Swiss state pension)', items: [
     'One full year of contributions is enough to qualify for a pension.',
     `Full pension with ${AVS_FULL_CONTRIBUTION_YEARS} years of contributions: CHF ${d.avsMin} to ${d.avsMax} a month in ${PENSION_PARAMETERS_YEAR}. Since 2026 a 13th payment is added in December.`,
     'Reference age: 65. For women it rises in steps: 64 and 6 months if born in 1962, 64 and 9 months if born in 1963, 65 if born in 1964 or later.',
    ] },
    { heading: 'Italy and Switzerland together', items: [
     'Periods worked in the two countries are added together to qualify for a pension; each country pays its own share.',
     'If you live in Italy, you apply to INPS and the procedure starts in Switzerland too. Do it three to four months ahead.',
    ] },
    { heading: 'Second pillar and 3a', items: [
     'Second pillar lump sums and pensions: people who live in Italy generally pay a 5% substitute tax (Italian Law 413/1991, art. 76).',
     `Pillar 3a: up to CHF ${d.pillar3aMax} in ${PENSION_PARAMETERS_YEAR} for people with a pension fund.`,
     pillar3a,
    ] },
   ],
   nextSteps: ['Estimate your pension with the planner', 'Ask your AVS compensation office for a statement of contributions'],
  },
  generic: {
   title: 'Essential guide for cross-border workers',
   subtitle: 'Permit, taxes, health insurance and customs',
   sections: [
    { heading: 'G permit', items: [permit, renewal] },
    { heading: 'Taxes and contributions', items: [oldWorker, newWorker, contributions, telework] },
    { heading: 'Health insurance', items: [health, healthFinal] },
    { heading: 'Customs', items: [
     'Into Switzerland: goods for private use worth up to CHF 150 per person per day, without VAT. Above that, VAT is due on the full value.',
     'Into Italy: for cross-border workers and people who live within 15 km of the border the limit is €50, with reduced quantities of alcohol and tobacco.',
    ] },
   ],
   nextSteps: ['Work out your net salary with the simulator', 'Check whether your municipality is on the list'],
  },
 };
}

function german(d: ChecklistData): ChecklistBook {
 const oldWorker = '«Alter» Grenzgänger: war zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 im Tessin, in Graubünden oder im Wallis angestellt, wohnte in einer vom Kanton anerkannten italienischen Grenzgemeinde und kehrte in der Regel täglich nach Hause zurück. Versteuert den Lohn nur in der Schweiz, ohne Enddatum.';
 const newWorker = "«Neuer» Grenzgänger: wohnt in einer italienischen Gemeinde der Liste, kehrt in der Regel täglich zurück und ist kein «alter» Grenzgänger. Zahlt in der Schweiz 80\u00a0% der ordentlichen Quellensteuer und deklariert denselben Lohn in Italien, mit 10'000 Euro Freibetrag und Anrechnung der Schweizer Steuer.";
 const permit = 'Für Staatsangehörige der EU/EFTA gilt der Ausweis G in der ganzen Schweiz, ohne Begrenzung der Entfernung zur Grenze. Er ist fünf Jahre gültig, wenn der Vertrag unbefristet ist oder länger als ein Jahr dauert; sonst gilt er so lange wie der Vertrag.';
 const renewal = 'Die Verlängerung erfolgt nicht automatisch: Im Tessin muss sie mindestens 14 Tage vor Ablauf beantragt werden.';
 const health = 'Wer in Italien wohnt, kann innert drei Monaten nach Stellenantritt beim Arbeitskanton die Befreiung von der KVG-Versicherungspflicht beantragen und im italienischen Gesundheitsdienst bleiben. Ohne Gesuch gilt die Versicherungspflicht in der Schweiz.';
 const healthFinal = 'Die Wahl gilt, solange Sie ohne Unterbruch in der Schweiz arbeiten.';
 const contributions = "Ihre Beiträge 2026: AHV, IV und EO 5,3\u00a0% des Lohns; Arbeitslosenversicherung 1,1\u00a0% bis 148'200 Franken pro Jahr.";
 const telework = 'Bei Homeoffice in Italien unter 25\u00a0% der Arbeitszeit bleiben Sie in der Schweiz versichert; zwischen 25\u00a0% und 49,9\u00a0% braucht es eine A1-Bescheinigung, die der Arbeitgeber beantragt. Für die Steuern der Grenzgänger liegt die Grenze bei 25\u00a0%.';
 const pillar3a = 'Einzahlungen in die Säule 3a senken die Quellensteuer nicht automatisch. Im Tessin kann, wer mindestens 90\u00a0% der Einkünfte in der Schweiz versteuert, bis zum 31. März des Folgejahres online eine Neuberechnung verlangen. Eine Ersparnis ist nicht garantiert.';
 return {
  tax_checklist: {
   title: `Steuer-Checkliste für Grenzgänger ${d.declarationYear}`,
   subtitle: 'Steuerstatus, italienische Fristen und Unterlagen',
   sections: [
    { heading: 'Welche Regel für Sie gilt', items: [oldWorker, newWorker] },
    { heading: `Italienische Fristen ${d.declarationYear}`, items: [
     `Certificazione Unica (Einkommensbescheinigung): ${d.deadlines.cu}`,
     `Vorausgefüllte Erklärung online: ab ${d.deadlines.precompilata}`,
     `IRPEF-Saldo und erste Vorauszahlung: ${d.deadlines.saldo}`,
     `Formular 730: ${d.deadlines.modello730}`,
     `Formular Redditi Persone fisiche: ${d.deadlines.redditiPF}`,
     `Zweite IRPEF-Vorauszahlung: ${d.deadlines.secondoAcconto}`,
     'Eine Fristverlängerung kann diese Daten verschieben: Prüfen Sie die Website der italienischen Steuerbehörde (Agenzia delle Entrate).',
    ] },
    { heading: 'Unterlagen', items: [
     'Schweizer Lohnausweis des Jahres mit der abgezogenen Quellensteuer',
     'Lohnabrechnungen und Kontoauszüge mit dem Datum jedes Lohneingangs',
     'Certificazione Unica, falls Sie auch Einkünfte in Italien hatten',
     'Saldi des Schweizer Kontos, um zu prüfen, ob es zu deklarieren ist',
    ] },
    { heading: 'So füllen Sie sie aus', items: [
     "Formular 730: ganzer Schweizer Lohn in Abschnitt C mit Code 4, Anrechnung der Schweizer Steuer in Zeile G4. Die 10'000 Euro zieht ab, wer die Steuer berechnet.",
     'Formular Redditi Persone fisiche: Lohn in Abschnitt RC, Anrechnung in Abschnitt CE.',
     'Wechselkurs: der Kurs des Tages, an dem Sie den Lohn erhalten haben, oder des nächstliegenden Vortages. Der Monatsdurchschnitt gilt nur, wenn an diesen Tagen kein Kurs festgelegt wurde.',
    ] },
   ],
   nextSteps: ['Schweizer Steuer und IRPEF mit dem Rechner bestimmen', 'Leitfaden zur italienischen Steuererklärung öffnen'],
  },
  salary_guide: {
   title: 'Lohnleitfaden für Grenzgänger',
   subtitle: 'Abzüge, Vergleichswerte und Fragen vor der Unterschrift',
   sections: [
    { heading: `Quellensteuer im Tessin ${d.tariffYear}, ohne Ehepartner und Kinder`, items: [
     ...d.rates.map((r) => `${r.income} Franken pro Monat: ${r.old}\u00a0% als «alter», ${r.next}\u00a0% als «neuer» Grenzgänger`),
     'Das Monatseinkommen ist das Jahreseinkommen geteilt durch 12, einschliesslich 13. Monatslohn. Mit Ehepartner oder Kindern ändern sich die Sätze.',
    ] },
    { heading: 'Weitere Abzüge', items: [
     contributions,
     `Zweite Säule: ${PENSION_PARAMETERS_YEAR} obligatorisch ab mehr als ${d.lppEntry} Franken Jahreslohn beim selben Arbeitgeber. Der Arbeitgeber zahlt mindestens die Hälfte der Beiträge; Ihr Anteil hängt von der Pensionskasse und vom Alter ab.`,
    ] },
    { heading: 'Vergleichswerte im Tessin', items: [
     'Kantonaler Mindestlohn: 20.00 bis 20.50 Franken pro Stunde 2026, 20.50 bis 21.00 Franken 2027, je nach Branche.',
     "Medianlohn 2024: 5'708 Franken pro Monat im Tessin, 7'024 Franken in der ganzen Schweiz (Bundesamt für Statistik).",
     'Ein 13. Monatslohn ist geschuldet, wenn ihn der Vertrag oder der Gesamtarbeitsvertrag vorsieht: Das Gesetz schreibt ihn nicht vor.',
     'Die Ferien betragen mindestens vier Wochen pro Jahr, bis zum 20. Altersjahr fünf.',
    ] },
    { heading: 'Vor der Unterschrift fragen', items: [
     'Wird der Jahreslohn in 12 oder 13 Teilen ausbezahlt?',
     'Wie viel zahlt der Arbeitgeber in die zweite Säule ein?',
     'Welcher Teil des Lohns ist bei Krankheit gedeckt, und wie lange?',
     "An wie vielen Tagen darf ich im Homeoffice arbeiten und wer beantragt die A1-Bescheinigung?",
     telework,
     "Wie viele Stunden arbeite ich pro Woche und wie werden Überstunden geregelt?",
    ] },
    { heading: "Ab Arbeitsbeginn", items: [
     "Bis zum Tag vor Arbeitsbeginn: Bei einer meldepflichtigen Anstellung von höchstens drei Monaten pro Kalenderjahr bei einem Schweizer Arbeitgeber prüfen Sie, ob der Arbeitgeber die Meldung eingereicht hat. Quelle: SEM, Meldeverfahren.",
     "https://www.sem.admin.ch/de/meldeverfahren/",
     "Innerhalb von 3 Monaten ab Arbeitsbeginn: Wenn du das Optionsrecht hast und die italienische Krankenversicherung wählst, beantrage die Befreiung bei der Behörde des Arbeitskantons. Quelle: BAG, Krankenversicherung für Grenzgänger.",
     "https://www.bag.admin.ch/de/krankenversicherung-grenzgaengerinnen-und-grenzgaenger-in-der-schweiz/",
    ] },
   ],
   nextSteps: ['Nettolohn mit dem Rechner bestimmen', 'Löhne nach Beruf vergleichen'],
  },
  relocation: {
   title: 'Checkliste für den Umzug von Italien in die Schweiz',
   subtitle: 'Bewilligung, Krankenkasse, Hausrat, Auto und Führerausweis',
   sections: [
    { heading: 'Bewilligung und Gemeinde', items: [
     'Wer den Wohnsitz in die Schweiz verlegt, beantragt den Ausweis B. Mit einem unbefristeten oder mindestens einjährigen Vertrag gilt er fünf Jahre.',
     'Melden Sie sich innert 14 Tagen nach der Ankunft und vor dem Stellenantritt bei der Gemeinde an.',
     'Keine Vorschrift verpflichtet Grenzgänger zum Umzug: Wer in Italien wohnt und mindestens einmal pro Woche heimkehrt, behält den Ausweis G.',
    ] },
    { heading: 'Krankenkasse', items: [
     'Versichern Sie sich innert drei Monaten nach der Wohnsitznahme in der Schweiz.',
     'Halten Sie die Frist ein, sind Sie ab dem ersten Tag gedeckt und zahlen ab diesem Tag auch die Prämien.',
     'Nach drei Monaten beginnt die Deckung erst mit dem Beitritt, und die Prämie kann höher ausfallen.',
    ] },
    { heading: 'Hausrat, Auto und Führerausweis', items: [
     'Möbel und Gegenstände, die Sie seit mindestens sechs Monaten benutzen, sind zollfrei: Füllen Sie das Formular für Übersiedlungsgut aus und geben Sie es beim Zoll ab.',
     'Das gilt auch für das Auto, wenn Sie es mindestens sechs Monate im Ausland benutzt haben. Fahren Sie bei der ersten Einreise zu einem besetzten Grenzübergang.',
     'Tauschen Sie den italienischen Führerausweis innert 12 Monaten gegen einen schweizerischen um.',
    ] },
    { heading: 'In Italien', items: ['Tragen Sie sich innert 90 Tagen über das Konsulat im AIRE-Register ein.'] },
   ],
   nextSteps: ['Nettolohn als Einwohner und als Grenzgänger simulieren', 'Krankenkassenprämien vergleichen'],
  },
  insurance: {
   title: 'KVG-Leitfaden für Grenzgänger',
   subtitle: 'Wahl, Prämien und Franchise bei Wohnsitz in Italien',
   sections: [
    { heading: 'Die Wahl', items: [health, healthFinal] },
    { heading: 'Wenn Sie die Versicherung nach KVG wählen', items: [
     'Sie können sich in der Schweiz und in Italien behandeln lassen, nicht nur im Notfall.',
     'Sie zahlen nicht die Tessiner Prämie: Jede Krankenkasse legt eine Prämie für Versicherte mit Wohnsitz in Italien fest.',
     'Erwachsene zahlen 2026 ohne Unfalldeckung zwischen 279.00 und 487.20 Franken pro Monat, 2027 zwischen 306.90 und 509.40 Franken.',
     'Es gibt nur eine Franchise: 300 Franken pro Jahr für Erwachsene. Höhere Franchisen sowie HMO-, Telmed- oder Hausarztmodelle sind Personen mit Wohnsitz in der Schweiz vorbehalten.',
    ] },
    { heading: 'Unfälle', items: [
     'Wer mindestens acht Stunden pro Woche beim selben Arbeitgeber arbeitet, ist auch gegen Unfälle in der Freizeit versichert: Diese Deckung können Sie in der Krankenversicherung weglassen.',
    ] },
   ],
   nextSteps: ['Prämien für Personen mit Wohnsitz in Italien vergleichen', 'Ablauf der drei Monate notieren'],
  },
  pension: {
   title: 'Rentenleitfaden Schweiz und Italien',
   subtitle: 'AHV, zweite Säule, Säule 3a und INPS',
   sections: [
    { heading: 'AHV', items: [
     'Ein volles Beitragsjahr genügt für den Anspruch auf eine Rente.',
     `Vollrente mit ${AVS_FULL_CONTRIBUTION_YEARS} Beitragsjahren: ${d.avsMin} bis ${d.avsMax} Franken pro Monat ${PENSION_PARAMETERS_YEAR}. Seit 2026 kommt im Dezember eine 13. Rente dazu.`,
     'Referenzalter: 65 Jahre. Für Frauen steigt es schrittweise: 64 Jahre und 6 Monate mit Jahrgang 1962, 64 Jahre und 9 Monate mit Jahrgang 1963, 65 Jahre ab Jahrgang 1964.',
    ] },
    { heading: 'Italien und Schweiz zusammen', items: [
     'Die Arbeitszeiten in beiden Ländern werden für den Rentenanspruch zusammengezählt; jedes Land zahlt seinen Anteil.',
     'Wer in Italien wohnt, stellt den Antrag beim INPS; das Verfahren beginnt damit auch in der Schweiz. Tun Sie das drei bis vier Monate im Voraus.',
    ] },
    { heading: 'Zweite Säule und 3a', items: [
     'Kapital und Renten der zweiten Säule: Wer in Italien wohnt, zahlt in der Regel eine Ersatzsteuer von 5\u00a0% (italienisches Gesetz 413/1991, Art. 76).',
     `Säule 3a: bis ${d.pillar3aMax} Franken ${PENSION_PARAMETERS_YEAR} für Personen mit Pensionskasse.`,
     pillar3a,
    ] },
   ],
   nextSteps: ['Rente mit dem Planer schätzen', 'Kontoauszug bei der AHV-Ausgleichskasse bestellen'],
  },
  generic: {
   title: 'Kurzleitfaden für Grenzgänger',
   subtitle: 'Bewilligung, Steuern, Krankenversicherung und Zoll',
   sections: [
    { heading: 'Ausweis G', items: [permit, renewal] },
    { heading: 'Steuern und Beiträge', items: [oldWorker, newWorker, contributions, telework] },
    { heading: 'Krankenversicherung', items: [health, healthFinal] },
    { heading: 'Zoll', items: [
     'In die Schweiz: Waren für den privaten Gebrauch bis 150 Franken pro Person und Tag ohne Mehrwertsteuer. Darüber ist sie auf dem ganzen Wert geschuldet.',
     'Nach Italien: Für Grenzgänger und Personen, die innerhalb von 15 km ab der Grenze wohnen, liegt die Grenze bei 50 Euro, mit reduzierten Mengen für Alkohol und Tabak.',
    ] },
   ],
   nextSteps: ['Nettolohn mit dem Rechner bestimmen', 'Prüfen, ob Ihre Gemeinde auf der Liste steht'],
  },
 };
}

function french(d: ChecklistData): ChecklistBook {
 const oldWorker = "« Ancien » frontalier : a été salarié au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, en habitant dans une commune italienne reconnue comme frontalière par le canton et en rentrant en principe chaque jour. Paie l'impôt sur le salaire uniquement en Suisse, sans date de fin.";
 const newWorker = "« Nouveau » frontalier : habite dans une commune italienne de la liste, rentre en principe chaque jour et n'est pas un « ancien » frontalier. Paie en Suisse 80\u00a0% de l'impôt à la source ordinaire et déclare le même salaire en Italie, avec un abattement de 10\u00a0000 euros et un crédit pour l'impôt suisse.";
 const permit = "Pour les ressortissants de l'UE/AELE, le permis G est valable dans toute la Suisse, sans limite de distance par rapport à la frontière. Il dure cinq ans si le contrat est à durée indéterminée ou dépasse un an ; sinon, il dure autant que le contrat.";
 const renewal = "Le renouvellement n'est pas automatique : au Tessin, il faut le demander au moins 14 jours avant l'échéance.";
 const health = "Si vous habitez en Italie, vous avez trois mois dès le début de votre emploi pour demander au canton où vous travaillez l'exemption de la LAMal et rester dans le service de santé italien. Sans demande, l'obligation de s'assurer en Suisse s'applique.";
 const healthFinal = 'Le choix vaut tant que vous travaillez en Suisse sans interruption.';
 const contributions = "Vos cotisations en 2026 : AVS, AI et APG 5,3\u00a0% du salaire ; assurance-chômage 1,1\u00a0% jusqu'à 148\u00a0200 francs par an.";
 const telework = "Si vous télétravaillez depuis l'Italie moins de 25\u00a0% du temps, vous restez assuré en Suisse ; entre 25\u00a0% et 49,9\u00a0%, il faut une attestation A1 demandée par l'employeur. Pour l'impôt des frontaliers, la limite est de 25\u00a0%.";
 const pillar3a = "Verser dans le pilier 3a ne réduit pas à lui seul l'impôt à la source. Au Tessin, si au moins 90\u00a0% de vos revenus sont imposables en Suisse, vous pouvez demander en ligne un nouveau calcul jusqu'au 31 mars de l'année suivante. L'économie n'est pas garantie.";
 return {
  tax_checklist: {
   title: `Checklist fiscale pour frontaliers ${d.declarationYear}`,
   subtitle: 'Régime, échéances italiennes et documents',
   sections: [
    { heading: 'Quel régime vous concerne', items: [oldWorker, newWorker] },
    { heading: `Échéances italiennes en ${d.declarationYear}`, items: [
     `Certificazione Unica (attestation de revenus) : ${d.deadlines.cu}`,
     `Déclaration préremplie en ligne : dès le ${d.deadlines.precompilata}`,
     `Solde et premier acompte IRPEF : ${d.deadlines.saldo}`,
     `Formulaire 730 : ${d.deadlines.modello730}`,
     `Formulaire Redditi Persone fisiche : ${d.deadlines.redditiPF}`,
     `Deuxième acompte IRPEF : ${d.deadlines.secondoAcconto}`,
     "Un report peut déplacer ces dates : vérifiez sur le site du fisc italien (Agenzia delle Entrate).",
    ] },
    { heading: 'Documents à préparer', items: [
     "Certificat de salaire suisse de l'année, avec l'impôt retenu à la source",
     'Fiches de paie et relevés bancaires avec la date de réception de chaque salaire',
     'Certificazione Unica, si vous avez aussi eu des revenus en Italie',
     "Soldes du compte suisse, pour vérifier s'il faut le déclarer",
    ] },
    { heading: 'Comment remplir', items: [
     "Formulaire 730 : salaire suisse entier dans le cadre C avec le code 4, crédit pour l'impôt suisse à la ligne G4. C'est la personne qui calcule l'impôt qui déduit les 10\u00a0000 euros.",
     'Formulaire Redditi Persone fisiche : salaire dans le cadre RC, crédit dans le cadre CE.',
     "Cours de change : celui du jour où vous avez reçu le salaire, ou du jour précédent le plus proche. La moyenne du mois ne sert que si aucun cours n'a été fixé ces jours-là.",
    ] },
   ],
   nextSteps: ["Calculez l'impôt suisse et l'IRPEF avec le simulateur", 'Ouvrez le guide de la déclaration italienne'],
  },
  salary_guide: {
   title: 'Guide du salaire frontalier',
   subtitle: 'Retenues, repères et questions avant de signer',
   sections: [
    { heading: `Impôt à la source au Tessin en ${d.tariffYear}, sans conjoint ni enfants`, items: [
     ...d.rates.map((r) => `${r.income} francs par mois : ${r.old}\u00a0% pour un « ancien » frontalier, ${r.next}\u00a0% pour un « nouveau »`),
     'Le revenu mensuel est le revenu annuel divisé par 12, 13e salaire compris. Avec un conjoint ou des enfants, les taux changent.',
    ] },
    { heading: 'Les autres retenues', items: [
     contributions,
     `Deuxième pilier : obligatoire en ${PENSION_PARAMETERS_YEAR} au-dessus de ${d.lppEntry} francs par an chez le même employeur. L'employeur paie au moins la moitié des cotisations ; votre part dépend de la caisse de pension et de l'âge.`,
    ] },
    { heading: 'Repères au Tessin', items: [
     "Salaire minimum cantonal : de 20.00 à 20.50 francs l'heure en 2026, de 20.50 à 21.00 en 2027, selon la branche.",
     'Salaire médian en 2024 : 5\u00a0708 francs par mois au Tessin, 7\u00a0024 dans toute la Suisse (Office fédéral de la statistique).',
     "Le 13e salaire est dû si le contrat ou la convention collective le prévoit : la loi ne l'impose pas.",
     "Les vacances sont d'au moins quatre semaines par an, cinq jusqu'à 20 ans.",
    ] },
    { heading: 'À demander avant de signer', items: [
     'Le salaire annuel est-il versé en 12 ou en 13 fois ?',
     "Combien l'employeur verse-t-il au deuxième pilier ?",
     'En cas de maladie, quelle part du salaire est couverte et pendant combien de temps ?',
     "Combien de jours puis-je télétravailler et qui demande le certificat A1 ?",
     telework,
     "Quel est l’horaire hebdomadaire et comment les heures supplémentaires sont-elles traitées ?",
    ] },
    { heading: "À partir de la date de début", items: [
     "Au plus tard la veille du début du travail : pour un emploi soumis à déclaration auprès d’un employeur suisse et limité à trois mois par année civile, vérifiez que l’employeur a effectué la déclaration. Source : SEM, procédure d’annonce.",
     "https://www.sem.admin.ch/fr/procedure-d-annonce/",
     "Dans les 3 mois suivant le début du travail : si tu as le droit d’option et choisis l’assurance maladie italienne, demande une exemption à l’autorité du canton de travail. Source : OFSP, assurance maladie des frontaliers.",
     "https://www.bag.admin.ch/fr/assurance-maladie-travailleurs-frontaliers-en-suisse/",
    ] },
   ],
   nextSteps: ['Calculez votre net avec le simulateur', 'Comparez les salaires par métier'],
  },
  relocation: {
   title: "Checklist pour déménager d'Italie en Suisse",
   subtitle: 'Permis, caisse maladie, effets de déménagement, voiture et permis de conduire',
   sections: [
    { heading: 'Permis et commune', items: [
     "Si vous transférez votre domicile en Suisse, vous demandez un permis B. Avec un contrat d'au moins un an ou à durée indéterminée, il dure cinq ans.",
     "Annoncez votre arrivée à la commune dans les 14 jours et avant de commencer à travailler.",
     "Aucune règle n'oblige un frontalier à déménager : si vous habitez en Italie et rentrez au moins une fois par semaine, vous gardez le permis G.",
    ] },
    { heading: 'Caisse maladie', items: [
     'Assurez-vous dans les trois mois qui suivent votre prise de domicile en Suisse.',
     'Si vous respectez le délai, vous êtes couvert dès le premier jour et payez aussi les primes dès ce jour.',
     "Après trois mois, la couverture commence à l'affiliation et la prime peut être plus élevée.",
    ] },
    { heading: 'Effets de déménagement, voiture et permis de conduire', items: [
     'Les meubles et objets que vous utilisez depuis au moins six mois entrent sans droits de douane : remplissez le formulaire pour les effets de déménagement et remettez-le à la douane.',
     "Cela vaut aussi pour la voiture, si vous l'avez utilisée à l'étranger pendant au moins six mois. Présentez-la à un poste occupé lors de la première entrée.",
     'Échangez votre permis de conduire italien contre un permis suisse dans les 12 mois.',
    ] },
    { heading: 'En Italie', items: ["Inscrivez-vous à l'AIRE dans les 90 jours, par l'intermédiaire du consulat."] },
   ],
   nextSteps: ['Simulez votre net comme résident et comme frontalier', 'Comparez les primes des caisses maladie'],
  },
  insurance: {
   title: 'Guide LAMal pour frontaliers',
   subtitle: 'Le choix, les primes et la franchise si vous habitez en Italie',
   sections: [
    { heading: 'Le choix', items: [health, healthFinal] },
    { heading: 'Si vous choisissez la LAMal', items: [
     "Vous pouvez vous faire soigner en Suisse et en Italie, pas seulement en cas d'urgence.",
     'Vous ne payez pas la prime du Tessin : chaque caisse maladie en fixe une pour les personnes domiciliées en Italie.',
     'En 2026, un adulte paie entre 279.00 et 487.20 francs par mois sans couverture accidents ; en 2027, entre 306.90 et 509.40 francs.',
     "Il n'existe qu'une seule franchise : 300 francs par an pour les adultes. Les franchises plus élevées et les modèles HMO, Telmed ou médecin de famille sont réservés aux personnes domiciliées en Suisse.",
    ] },
    { heading: 'Accidents', items: [
     "Si vous travaillez au moins huit heures par semaine pour le même employeur, vous êtes déjà assuré aussi pour les accidents hors du travail : vous pouvez retirer cette couverture de la LAMal.",
    ] },
   ],
   nextSteps: ['Comparez les primes pour les personnes domiciliées en Italie', 'Notez la date de fin des trois mois'],
  },
  pension: {
   title: 'Guide de la retraite entre Suisse et Italie',
   subtitle: 'AVS, deuxième pilier, pilier 3a et INPS',
   sections: [
    { heading: 'AVS', items: [
     'Une année entière de cotisations suffit pour avoir droit à une rente.',
     `Rente complète avec ${AVS_FULL_CONTRIBUTION_YEARS} années de cotisations : de ${d.avsMin} à ${d.avsMax} francs par mois en ${PENSION_PARAMETERS_YEAR}. Depuis 2026, une 13e rente s'ajoute en décembre.`,
     'Âge de référence : 65 ans. Pour les femmes, il augmente par étapes : 64 ans et 6 mois si elles sont nées en 1962, 64 ans et 9 mois en 1963, 65 ans dès 1964.',
    ] },
    { heading: 'Italie et Suisse ensemble', items: [
     "Les périodes travaillées dans les deux pays s'additionnent pour ouvrir le droit à la retraite ; chaque pays paie sa part.",
     "Si vous habitez en Italie, vous déposez la demande à l'INPS et la procédure démarre aussi en Suisse. Faites-le trois à quatre mois à l'avance.",
    ] },
    { heading: 'Deuxième pilier et 3a', items: [
     "Capital et rente du deuxième pilier : pour les personnes domiciliées en Italie, un impôt substitutif de 5\u00a0% s'applique en règle générale (loi italienne 413/1991, art. 76).",
     `Pilier 3a : jusqu'à ${d.pillar3aMax} francs en ${PENSION_PARAMETERS_YEAR} pour les personnes affiliées à une caisse de pension.`,
     pillar3a,
    ] },
   ],
   nextSteps: ['Estimez votre retraite avec le planificateur', "Demandez un extrait de cotisations à la caisse AVS"],
  },
  generic: {
   title: 'Guide essentiel du frontalier',
   subtitle: 'Permis, impôts, assurance maladie et douane',
   sections: [
    { heading: 'Permis G', items: [permit, renewal] },
    { heading: 'Impôts et cotisations', items: [oldWorker, newWorker, contributions, telework] },
    { heading: 'Assurance maladie', items: [health, healthFinal] },
    { heading: 'Douane', items: [
     "Vers la Suisse : marchandises pour usage privé jusqu'à 150 francs par personne et par jour sans TVA. Au-delà, la TVA est due sur la valeur entière.",
     "Vers l'Italie : pour les frontaliers et les personnes qui habitent à moins de 15 km de la frontière, la limite est de 50 euros, avec des quantités réduites d'alcool et de tabac.",
    ] },
   ],
   nextSteps: ['Calculez votre net avec le simulateur', 'Vérifiez si votre commune est dans la liste'],
  },
 };
}

const BOOKS: Record<ChecklistLocale, (data: ChecklistData) => ChecklistBook> = {
 it: italian,
 en: english,
 de: german,
 fr: french,
};

/** Checklist della variante, nella lingua chiesta e con le cifre valide il giorno `now`. */
export function buildChecklist(variant: LeadMagnetVariant, locale: ChecklistLocale, now: Date = new Date()): Checklist {
 return BOOKS[locale](checklistData(locale, now))[variant];
}
