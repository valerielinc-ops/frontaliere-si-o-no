/**
 * Words of the weekly and monthly job-market reports, in four languages.
 *
 * Everything that quotes a number takes it from a `MarketPeriod`, whose type has
 * no numbers when a period was not measured: the sentence for that case says the
 * figure is missing, so no locale can print a zero in its place.
 */
import {
  G_PERMIT_FACTS,
  G_PERMIT_SOURCE,
} from '../../services/crossBorderEmploymentFacts';
import type { JobMarketSnapshotLocale } from '../jobMarketSnapshotData';
import type { MarketPeriod } from './ticinoMarketHistory';

export interface PeriodName {
  /** "nella settimana 43 del 2026", "nel mese di marzo 2026" */
  readonly inPeriod: string;
  /** "Per la settimana 43 del 2026", "Per marzo 2026" */
  readonly forPeriod: string;
  /** Weekly counts rarely fall on the first and last day of a month: the reader is told which ones were used. */
  readonly isMonth?: boolean;
}

export interface PeriodCopy {
  /** First sentences of the page and meta description: 120-150 characters. */
  readonly summary: string;
  readonly tagline: string;
  /** What the numbers do and do not say about this period. */
  readonly notes: ReadonlyArray<string>;
}

type Dates = (isoDay: string) => string;

/** Thousands with the Swiss apostrophe: 1'263. */
export function formatCount(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

const signed = (n: number): string => `${n > 0 ? '+' : n < 0 ? '−' : ''}${formatCount(Math.abs(n))}`;

export function nameWeek(locale: JobMarketSnapshotLocale, week: number, year: number): PeriodName {
  switch (locale) {
    case 'en': return { inPeriod: `in week ${week} of ${year}`, forPeriod: `For week ${week} of ${year}` };
    case 'de': return { inPeriod: `in der Kalenderwoche ${week}/${year}`, forPeriod: `Für die Kalenderwoche ${week}/${year}` };
    case 'fr': return { inPeriod: `pendant la semaine ${week} de ${year}`, forPeriod: `Pour la semaine ${week} de ${year}` };
    default: return { inPeriod: `nella settimana ${week} del ${year}`, forPeriod: `Per la settimana ${week} del ${year}` };
  }
}

/** The month as it is written ("März", "août"): the slug tables hold "maerz" and "aout". */
export function nameMonth(locale: JobMarketSnapshotLocale, firstDay: Date): PeriodName {
  const month = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(firstDay);
  const year = firstDay.getUTCFullYear();
  switch (locale) {
    case 'en': return { inPeriod: `in ${month} ${year}`, forPeriod: `For ${month} ${year}`, isMonth: true };
    case 'de': return { inPeriod: `im ${month} ${year}`, forPeriod: `Für ${month} ${year}`, isMonth: true };
    case 'fr': return { inPeriod: `en ${month} ${year}`, forPeriod: `Pour ${month} ${year}`, isMonth: true };
    default: return { inPeriod: `nel mese di ${month} ${year}`, forPeriod: `Per ${month} ${year}`, isMonth: true };
  }
}

interface PeriodWords {
  measured: (p: Extract<MarketPeriod, { status: 'measured' }>, date: Dates) => { summary: string; tagline: string };
  level: (p: Extract<MarketPeriod, { status: 'level' }>, name: PeriodName, date: Dates) => { summary: string; tagline: string };
  missing: (name: PeriodName) => { summary: string; tagline: string };
  /** The dates that open and close the count of a month. */
  monthWindow: (name: PeriodName, from: string, to: string) => string;
  balance: (start: number, end: number) => string;
  readings: (n: number) => string;
  concentrated: (employer: string, net: string) => string;
  singleReading: string;
  sourcesChanged: string;
  firstReading: (date: string) => string;
  otherPeriods: string;
}

const WORDS: Record<JobMarketSnapshotLocale, PeriodWords> = {
  it: {
    measured: (p, date) => ({
      summary: `Dal ${date(p.from)} al ${date(p.takenOn)} abbiamo contato in Ticino ${formatCount(p.newJobs)} annunci nuovi e ${formatCount(p.closedJobs)} chiusi. Alla fine erano attivi ${formatCount(p.active)} annunci di ${formatCount(p.employers)} aziende.`,
      tagline: `${formatCount(p.newJobs)} annunci nuovi e ${formatCount(p.closedJobs)} chiusi in Ticino, ${formatCount(p.active)} attivi alla fine.`,
    }),
    level: (p, name, date) => ({
      summary: `Il ${date(p.takenOn)} in Ticino erano attivi ${formatCount(p.active)} annunci di lavoro di ${formatCount(p.employers)} aziende. I nuovi e i chiusi ${name.inPeriod} non sono misurati.`,
      tagline: `${formatCount(p.active)} annunci attivi in Ticino il ${date(p.takenOn)}. Nuovi e chiusi non misurati.`,
    }),
    missing: (name) => ({
      summary: `${name.forPeriod} non abbiamo rilevazioni degli annunci di lavoro in Ticino: quanti fossero nuovi, chiusi o attivi non lo sappiamo.`,
      tagline: 'Per questo periodo il dato manca. Sotto trovi le ultime rilevazioni.',
    }),
    monthWindow: (name, from, to) => `${name.forPeriod} confrontiamo le due rilevazioni settimanali più vicine all'inizio e alla fine del mese: quella del ${from} e quella del ${to}.`,
    balance: (start, end) => end === start
      ? `All'inizio e alla fine gli annunci attivi erano gli stessi, ${formatCount(end)}.`
      : `All'inizio gli annunci attivi erano ${formatCount(start)}, alla fine ${formatCount(end)}: ${formatCount(Math.abs(end - start))} in ${end > start ? 'più' : 'meno'}.`,
    readings: (n) => `Il confronto usa ${n} rilevazioni. Un annuncio nato e sparito fra una rilevazione e l'altra non è contato.`,
    concentrated: (employer, net) => `Una sola azienda pesa molto su questo saldo: ${employer}, ${net} annunci. Può dipendere da come pubblica gli annunci o da come leggiamo il suo sito, non per forza dal mercato.`,
    singleReading: "Per contare gli annunci nuovi e quelli chiusi servono due rilevazioni, una all'inizio e una alla fine del periodo. Qui ne manca una, quindi non diamo un numero.",
    sourcesChanged: "Fra l'inizio e la fine del periodo è cambiato l'insieme delle fonti che seguiamo. Il confronto direbbe com'è cambiata la nostra raccolta, non il mercato: per questo non diamo il numero di annunci nuovi e chiusi.",
    firstReading: (date) => `Le nostre rilevazioni settimanali iniziano il ${date}.`,
    otherPeriods: 'I periodi misurati sono nell\'archivio del report, mese per mese e settimana per settimana.',
  },
  en: {
    measured: (p, date) => ({
      summary: `From ${date(p.from)} to ${date(p.takenOn)} we counted ${formatCount(p.newJobs)} new job ads in Ticino and ${formatCount(p.closedJobs)} closed. At the end ${formatCount(p.active)} ads from ${formatCount(p.employers)} employers were online.`,
      tagline: `${formatCount(p.newJobs)} new job ads and ${formatCount(p.closedJobs)} closed in Ticino, ${formatCount(p.active)} online at the end.`,
    }),
    level: (p, name, date) => ({
      summary: `On ${date(p.takenOn)}, ${formatCount(p.active)} job ads from ${formatCount(p.employers)} employers were online in the canton of Ticino. New and closed ads ${name.inPeriod} were not measured.`,
      tagline: `${formatCount(p.active)} job ads online in Ticino on ${date(p.takenOn)}. New and closed ads not measured.`,
    }),
    missing: (name) => ({
      summary: `${name.forPeriod} we have no count of job ads in Ticino: how many were new, closed or online is not known. The figure is missing, it is not zero.`,
      tagline: 'The figure for this period is missing. The latest counts are below.',
    }),
    monthWindow: (name, from, to) => `${name.forPeriod} we compare the two weekly counts closest to the start and the end of the month: those of ${from} and ${to}.`,
    balance: (start, end) => end === start
      ? `The number of ads online was the same at the start and at the end, ${formatCount(end)}.`
      : `There were ${formatCount(start)} ads online at the start and ${formatCount(end)} at the end: ${formatCount(Math.abs(end - start))} ${end > start ? 'more' : 'fewer'}.`,
    readings: (n) => `The comparison uses ${n} counts. An ad that appeared and disappeared between two of them is not included.`,
    concentrated: (employer, net) => `One employer weighs heavily on this balance: ${employer}, ${net} ads. The cause may be the way it publishes its ads or the way we read its website, not necessarily the market.`,
    singleReading: 'Counting new and closed ads takes two counts, one at the start and one at the end of the period. One of them is missing here, so we give no figure.',
    sourcesChanged: 'The set of sources we follow changed between the start and the end of the period. A comparison would show how our collection changed, not the market, so we give no figure for new and closed ads.',
    firstReading: (date) => `Our weekly counts start on ${date}.`,
    otherPeriods: 'The periods we did measure are in the report archive, month by month and week by week.',
  },
  de: {
    measured: (p, date) => ({
      summary: `Vom ${date(p.from)} bis zum ${date(p.takenOn)} im Tessin: ${formatCount(p.newJobs)} neue Stelleninserate, ${formatCount(p.closedJobs)} geschlossene. Am Ende waren ${formatCount(p.active)} Inserate von ${formatCount(p.employers)} Arbeitgebern aktiv.`,
      tagline: `${formatCount(p.newJobs)} neue und ${formatCount(p.closedJobs)} geschlossene Inserate im Tessin, ${formatCount(p.active)} am Ende aktiv.`,
    }),
    level: (p, name, date) => ({
      summary: `Am ${date(p.takenOn)} waren im Tessin ${formatCount(p.active)} Stelleninserate von ${formatCount(p.employers)} Arbeitgebern aktiv. Neue und geschlossene ${name.inPeriod} sind nicht gemessen.`,
      tagline: `${formatCount(p.active)} aktive Inserate im Tessin am ${date(p.takenOn)}. Neue und geschlossene nicht gemessen.`,
    }),
    missing: (name) => ({
      summary: `${name.forPeriod} haben wir keine Zählung der Stelleninserate im Tessin: Wie viele neu, geschlossen oder aktiv waren, wissen wir nicht.`,
      tagline: 'Für diesen Zeitraum fehlt der Wert. Die letzten Zählungen stehen weiter unten.',
    }),
    monthWindow: (name, from, to) => `${name.forPeriod} vergleichen wir die beiden wöchentlichen Zählungen, die dem Monatsanfang und dem Monatsende am nächsten liegen: jene vom ${from} und jene vom ${to}.`,
    balance: (start, end) => end === start
      ? `Am Anfang und am Ende waren gleich viele Inserate aktiv, nämlich ${formatCount(end)}.`
      : `Am Anfang waren ${formatCount(start)} Inserate aktiv, am Ende ${formatCount(end)}: ${formatCount(Math.abs(end - start))} ${end > start ? 'mehr' : 'weniger'}.`,
    readings: (n) => `Der Vergleich stützt sich auf ${n} Zählungen. Ein Inserat, das zwischen zwei Zählungen erschien und wieder verschwand, ist nicht enthalten.`,
    concentrated: (employer, net) => `Ein einzelner Arbeitgeber prägt diesen Saldo stark: ${employer}, ${net} Inserate. Das kann daran liegen, wie er seine Inserate veröffentlicht oder wie wir seine Website lesen, nicht unbedingt am Markt.`,
    singleReading: 'Um neue und geschlossene Inserate zu zählen, braucht es zwei Zählungen, eine am Anfang und eine am Ende des Zeitraums. Hier fehlt eine davon, deshalb nennen wir keine Zahl.',
    sourcesChanged: 'Zwischen Anfang und Ende des Zeitraums haben sich die Quellen geändert, die wir verfolgen. Ein Vergleich würde zeigen, wie sich unsere Erfassung verändert hat, nicht der Markt. Deshalb nennen wir keine Zahl für neue und geschlossene Inserate.',
    firstReading: (date) => `Unsere wöchentlichen Zählungen beginnen am ${date}.`,
    otherPeriods: 'Die gemessenen Zeiträume stehen im Archiv des Berichts, nach Monaten und Wochen geordnet.',
  },
  fr: {
    measured: (p, date) => ({
      summary: `Du ${date(p.from)} au ${date(p.takenOn)}, ${formatCount(p.newJobs)} nouvelles offres d'emploi au Tessin et ${formatCount(p.closedJobs)} fermées. À la fin, ${formatCount(p.active)} offres de ${formatCount(p.employers)} employeurs étaient en ligne.`,
      tagline: `${formatCount(p.newJobs)} nouvelles offres et ${formatCount(p.closedJobs)} fermées au Tessin, ${formatCount(p.active)} en ligne à la fin.`,
    }),
    level: (p, name, date) => ({
      summary: `Au ${date(p.takenOn)}, ${formatCount(p.active)} offres d'emploi de ${formatCount(p.employers)} employeurs étaient en ligne au Tessin. Nouvelles et fermées non mesurées ${name.inPeriod}.`,
      tagline: `${formatCount(p.active)} offres en ligne au Tessin le ${date(p.takenOn)}. Nouvelles et fermées non mesurées.`,
    }),
    missing: (name) => ({
      summary: `${name.forPeriod}, nous n'avons aucun relevé des offres d'emploi au Tessin : on ne sait pas combien étaient nouvelles, fermées ou en ligne.`,
      tagline: 'Pour cette période, la donnée manque. Les derniers relevés sont plus bas.',
    }),
    monthWindow: (name, from, to) => `${name.forPeriod}, nous comparons les deux relevés hebdomadaires les plus proches du début et de la fin du mois : celui du ${from} et celui du ${to}.`,
    balance: (start, end) => end === start
      ? `Le nombre d'offres en ligne était le même au début et à la fin : ${formatCount(end)}.`
      : `Il y avait ${formatCount(start)} offres en ligne au début et ${formatCount(end)} à la fin : ${formatCount(Math.abs(end - start))} de ${end > start ? 'plus' : 'moins'}.`,
    readings: (n) => `La comparaison utilise ${n} relevés. Une offre apparue puis disparue entre deux relevés n'est pas comptée.`,
    concentrated: (employer, net) => `Un seul employeur pèse beaucoup sur ce solde : ${employer}, ${net} offres. Cela peut venir de sa façon de publier ses offres ou de la façon dont nous lisons son site, pas forcément du marché.`,
    singleReading: 'Pour compter les offres nouvelles et fermées, il faut deux relevés, un au début et un à la fin de la période. Il en manque un ici, nous ne donnons donc pas de chiffre.',
    sourcesChanged: "Entre le début et la fin de la période, l'ensemble des sources que nous suivons a changé. La comparaison montrerait l'évolution de notre collecte, pas celle du marché : nous ne donnons donc pas le nombre d'offres nouvelles et fermées.",
    firstReading: (date) => `Nos relevés hebdomadaires commencent le ${date}.`,
    otherPeriods: 'Les périodes mesurées se trouvent dans les archives du rapport, mois par mois et semaine par semaine.',
  },
};

export function periodCopy(
  locale: JobMarketSnapshotLocale,
  period: MarketPeriod,
  name: PeriodName,
  date: Dates,
  /** Day of our first reading, when the period ends before it. */
  firstReadingOn: string | null,
): PeriodCopy {
  const words = WORDS[locale];
  if (period.status === 'measured') {
    return {
      ...words.measured(period, date),
      notes: [
        ...(name.isMonth ? [words.monthWindow(name, date(period.from), date(period.takenOn))] : []),
        words.balance(period.activeStart, period.active),
        ...(period.readings > 2 || dayGap(period.from, period.takenOn) > 10 ? [words.readings(period.readings)] : []),
        ...(period.concentratedIn
          ? [words.concentrated(period.concentratedIn.employer, signed(period.concentratedIn.net))]
          : []),
      ],
    };
  }
  if (period.status === 'level') {
    return {
      ...words.level(period, name, date),
      notes: [period.reason === 'sources-changed' ? words.sourcesChanged : words.singleReading, words.otherPeriods],
    };
  }
  return {
    ...words.missing(name),
    notes: [
      ...(firstReadingOn ? [words.firstReading(date(firstReadingOn))] : []),
      words.otherPeriods,
    ],
  };
}

const dayGap = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / 86_400_000;

// ── Text shared by every report page ───────────────────────────

export interface ReportCopy {
  readonly statActiveJobs: string;
  readonly statMedianSalary: string;
  readonly newSuffix: string;
  readonly activeSuffix: string;
  readonly notMeasured: string;
  readonly noReading: string;
  readonly rolesHeading: string;
  readonly employersHeading: string;
  readonly citiesHeading: string;
  readonly trendHeading: string;
  readonly trendCaption: (from: string, to: string) => string;
  readonly trendBreak: (date: string) => string;
  readonly readingHeading: string;
  readonly reading: ReadonlyArray<string>;
  readonly officialStatistics: { readonly before: string; readonly link: string; readonly after: string };
  readonly frontalierHeading: string;
  readonly permitSourceLabel: string;
  readonly frontalier: { readonly before: string; readonly link: string; readonly after: string };
  readonly exchange: string;
  readonly methodology: string;
  readonly medianMethod: string;
  readonly faq: ReadonlyArray<{ readonly q: string; readonly a: string }>;
}

/** USTAT, "Lavoro e reddito": the official labour figures of the canton. */
export const OFFICIAL_STATISTICS_URL =
  'https://www3.ti.ch/DFE/DR/USTAT/index.php?fuseaction=temi.dati&proID=28';

export const NET_SALARY_PATH: Record<JobMarketSnapshotLocale, string> = {
  it: '/calcola-stipendio/',
  en: '/en/calculate-salary/',
  de: '/de/gehalt-berechnen/',
  fr: '/fr/calculer-salaire/',
};

export const PERMIT_FACT = G_PERMIT_FACTS;
export const PERMIT_SOURCE = G_PERMIT_SOURCE;

export const REPORT_COPY: Record<JobMarketSnapshotLocale, ReportCopy> = {
  it: {
    statActiveJobs: 'Annunci attivi',
    statMedianSalary: 'Stipendio mediano stimato',
    newSuffix: 'annunci nuovi',
    activeSuffix: 'annunci attivi',
    notMeasured: 'annunci nuovi non misurati',
    noReading: 'nessuna rilevazione',
    rolesHeading: 'Ruoli con più annunci',
    employersHeading: 'Datori di lavoro con più annunci',
    citiesHeading: 'Annunci nelle città principali',
    trendHeading: 'Andamento degli annunci attivi',
    trendCaption: (from, to) => `Annunci attivi in Ticino a ogni rilevazione settimanale, dal ${from} al ${to}.`,
    trendBreak: (date) => `Il ${date} è cambiato l'insieme delle fonti che seguiamo: il salto di quel giorno viene da lì, non dal mercato.`,
    readingHeading: 'Come leggere questi numeri',
    reading: [
      "Un annuncio è nuovo se lo troviamo in una rilevazione e all'inizio del periodo non c'era. È chiuso se alla fine non c'è più. Un annuncio chiuso può essere un posto assegnato, ma anche un annuncio ritirato o scaduto: da fuori non si distingue.",
      'Seguiamo i siti dei datori di lavoro e i portali che pubblicano annunci in Ticino, non tutto il mercato. I posti trovati per conoscenza o con una candidatura spontanea qui non compaiono. Una settimana da sola dice poco: feste, vacanze e una grande campagna di assunzioni bastano a spostare il saldo. Guarda più settimane di fila.',
    ],
    officialStatistics: {
      before: 'Questi conteggi non sono una statistica ufficiale. Per l\'occupazione e i salari del Cantone fanno testo i dati dell\'',
      link: 'Ufficio di statistica (USTAT)',
      after: '.',
    },
    frontalierHeading: "Dall'annuncio al contratto: cosa conta per un frontaliere",
    permitSourceLabel: 'Fonte: Ufficio della migrazione del Canton Ticino',
    frontalier: {
      before: 'Gli stipendi svizzeri sono scritti al lordo. Il netto dipende da imposta alla fonte, contributi, cassa malati e, per i nuovi frontalieri, anche dalle imposte italiane. Prima di confrontare due offerte ',
      link: 'calcola il netto con i tuoi dati',
      after: '.',
    },
    exchange: 'Pesa anche il cambio: se il franco si muove di 5 centesimi, lo stesso stipendio in franchi vale in euro circa il 5% in più o in meno.',
    methodology: "Contiamo gli annunci una volta alla settimana, di solito il lunedì, e teniamo quelli con sede di lavoro in Ticino. I numeri di un periodo nascono dal confronto fra la rilevazione d'inizio e quella di fine: le date sono scritte in cima alla pagina. Quando manca una delle due, o quando cambiano le fonti che seguiamo, lo diciamo e non pubblichiamo il saldo. Fino al 31 agosto 2026 una parte degli annunci senza luogo finiva per errore a Lugano: li abbiamo tolti dai periodi passati.",
    medianMethod: "Lo stipendio mediano riguarda gli annunci attivi oggi e comprende le nostre stime, perché la maggior parte degli annunci non indica lo stipendio.",
    faq: [
      {
        q: 'Quanto spesso viene aggiornato il report?',
        a: 'Contiamo gli annunci una volta alla settimana, di solito il lunedì. Il report di una settimana esce quando la settimana è finita.',
      },
      {
        q: 'Da dove arrivano i dati?',
        a: 'Dai siti dei datori di lavoro, dai portali che pubblicano annunci in Ticino e, da novembre 2026, anche da Job-Room, il portale degli uffici regionali di collocamento. Quando riconosciamo un doppione lo contiamo una volta sola.',
      },
      {
        q: 'Perché per alcuni periodi mancano i numeri?',
        a: 'Perché non abbiamo due rilevazioni confrontabili, una all\'inizio e una alla fine. In quel caso scriviamo che il dato manca: zero vorrebbe dire un\'altra cosa.',
      },
    ],
  },
  en: {
    statActiveJobs: 'Ads online',
    statMedianSalary: 'Estimated median salary',
    newSuffix: 'new ads',
    activeSuffix: 'ads online',
    notMeasured: 'new ads not measured',
    noReading: 'no count',
    rolesHeading: 'Roles with the most ads',
    employersHeading: 'Employers with the most ads',
    citiesHeading: 'Ads in the main towns',
    trendHeading: 'Trend of the ads online',
    trendCaption: (from, to) => `Job ads online in Ticino at each weekly count, from ${from} to ${to}.`,
    trendBreak: (date) => `On ${date} the set of sources we follow changed: the jump on that day comes from there, not from the market.`,
    readingHeading: 'How to read these numbers',
    reading: [
      'An ad is new if we find it in a count and it was not there at the start of the period. It is closed if it is gone at the end. A closed ad may be a position that was filled, but also an ad that was withdrawn or expired: from the outside there is no way to tell.',
      'We follow employers\' websites and the portals that publish ads in Ticino, not the whole market. Jobs found through contacts or an unsolicited application do not appear here. A single week says little: public holidays, vacations or one large hiring campaign are enough to move the balance. Look at several weeks in a row.',
    ],
    officialStatistics: {
      before: 'These counts are not official statistics. For employment and wages in the canton, refer to the ',
      link: 'cantonal statistics office (USTAT, in Italian)',
      after: '.',
    },
    frontalierHeading: 'From the ad to the contract: what matters to a cross-border worker',
    permitSourceLabel: 'Source: migration office of the Canton of Ticino, in Italian',
    frontalier: {
      before: 'Swiss salaries are stated gross. The net depends on withholding tax, social contributions, health insurance and, for new cross-border workers, Italian taxes too. Before you compare two offers, ',
      link: 'work out the net with your own details',
      after: '.',
    },
    exchange: 'The exchange rate matters as well: if the franc moves by 5 cents, the same salary in francs is worth about 5% more or less in euros.',
    methodology: 'We count the ads once a week, usually on Monday, and keep those with a workplace in Ticino. The figures for a period come from comparing the count at the start with the one at the end: the dates are at the top of the page. When one of the two is missing, or when the sources we follow change, we say so and publish no balance. Until 31 August 2026 some ads without a place were wrongly assigned to Lugano: we have taken them out of the past periods.',
    medianMethod: 'The median salary refers to the ads online today and includes our estimates, because most ads do not state a salary.',
    faq: [
      {
        q: 'How often is the report updated?',
        a: 'We count the ads once a week, usually on Monday. The report for a week comes out when the week is over.',
      },
      {
        q: 'Where does the data come from?',
        a: 'From employers\' websites, from the portals that publish ads in Ticino and, since November 2026, also from Job-Room, the portal of the regional employment centres. When we recognise a duplicate we count it once.',
      },
      {
        q: 'Why are the figures missing for some periods?',
        a: 'Because we do not have two comparable counts, one at the start and one at the end. In that case we write that the figure is missing: zero would mean something else.',
      },
    ],
  },
  de: {
    statActiveJobs: 'Aktive Inserate',
    statMedianSalary: 'Geschätzter Medianlohn',
    newSuffix: 'neue Inserate',
    activeSuffix: 'aktive Inserate',
    notMeasured: 'neue Inserate nicht gemessen',
    noReading: 'keine Zählung',
    rolesHeading: 'Berufe mit den meisten Inseraten',
    employersHeading: 'Arbeitgeber mit den meisten Inseraten',
    citiesHeading: 'Inserate in den wichtigsten Orten',
    trendHeading: 'Verlauf der aktiven Inserate',
    trendCaption: (from, to) => `Aktive Stelleninserate im Tessin bei jeder wöchentlichen Zählung, vom ${from} bis zum ${to}.`,
    trendBreak: (date) => `Am ${date} haben sich die Quellen geändert, die wir verfolgen: Der Sprung an diesem Tag kommt daher, nicht vom Markt.`,
    readingHeading: 'So liest man diese Zahlen',
    reading: [
      'Ein Inserat gilt als neu, wenn wir es in einer Zählung finden und es am Anfang des Zeitraums noch nicht da war. Es gilt als geschlossen, wenn es am Ende fehlt. Ein geschlossenes Inserat kann eine besetzte Stelle sein, aber auch ein zurückgezogenes oder abgelaufenes: Von aussen lässt sich das nicht unterscheiden.',
      'Wir verfolgen die Websites der Arbeitgeber und die Portale, die Inserate im Tessin veröffentlichen, nicht den ganzen Markt. Stellen, die über Bekannte oder eine Spontanbewerbung vergeben werden, erscheinen hier nicht. Eine einzelne Woche sagt wenig aus: Feiertage, Ferien oder eine grosse Einstellungskampagne genügen, um den Saldo zu verschieben. Vergleichen Sie mehrere Wochen hintereinander.',
    ],
    officialStatistics: {
      before: 'Diese Zählungen sind keine amtliche Statistik. Für Beschäftigung und Löhne im Kanton gelten die Daten des ',
      link: 'kantonalen Statistikamts (USTAT, italienisch)',
      after: '.',
    },
    frontalierHeading: 'Vom Inserat zum Vertrag: was für Grenzgänger zählt',
    permitSourceLabel: 'Quelle: Migrationsamt des Kantons Tessin, italienisch',
    frontalier: {
      before: 'Schweizer Löhne werden brutto angegeben. Das Netto hängt von Quellensteuer, Sozialabgaben, Krankenkasse und bei neuen Grenzgängern auch von den italienischen Steuern ab. Bevor Sie zwei Angebote vergleichen, ',
      link: 'berechnen Sie das Netto mit Ihren Angaben',
      after: '.',
    },
    exchange: 'Auch der Wechselkurs zählt: Bewegt sich der Franken um 5 Rappen, ist derselbe Lohn in Euro rund 5% mehr oder weniger wert.',
    methodology: 'Wir zählen die Inserate einmal pro Woche, meist am Montag, und behalten jene mit Arbeitsort im Tessin. Die Zahlen eines Zeitraums ergeben sich aus dem Vergleich der Zählung am Anfang mit jener am Ende: Die Daten stehen oben auf der Seite. Fehlt eine der beiden oder ändern sich unsere Quellen, sagen wir das und veröffentlichen keinen Saldo. Bis zum 31. August 2026 wurde ein Teil der Inserate ohne Ortsangabe irrtümlich Lugano zugeordnet: Wir haben sie aus den vergangenen Zeiträumen entfernt.',
    medianMethod: 'Der Medianlohn betrifft die heute aktiven Inserate und enthält unsere Schätzungen, weil die meisten Inserate keinen Lohn nennen.',
    faq: [
      {
        q: 'Wie oft wird der Bericht aktualisiert?',
        a: 'Wir zählen die Inserate einmal pro Woche, meist am Montag. Der Bericht zu einer Woche erscheint, wenn die Woche zu Ende ist.',
      },
      {
        q: 'Woher stammen die Daten?',
        a: 'Von den Websites der Arbeitgeber, von den Portalen, die Inserate im Tessin veröffentlichen, und seit November 2026 auch von Job-Room, dem Portal der regionalen Arbeitsvermittlungszentren. Erkennen wir ein Doppel, zählen wir es nur einmal.',
      },
      {
        q: 'Warum fehlen für manche Zeiträume die Zahlen?',
        a: 'Weil uns zwei vergleichbare Zählungen fehlen, eine am Anfang und eine am Ende. Dann schreiben wir, dass der Wert fehlt: Null würde etwas anderes bedeuten.',
      },
    ],
  },
  fr: {
    statActiveJobs: 'Offres en ligne',
    statMedianSalary: 'Salaire médian estimé',
    newSuffix: 'nouvelles offres',
    activeSuffix: 'offres en ligne',
    notMeasured: 'nouvelles offres non mesurées',
    noReading: 'aucun relevé',
    rolesHeading: "Métiers avec le plus d'offres",
    employersHeading: "Employeurs avec le plus d'offres",
    citiesHeading: 'Offres dans les principales villes',
    trendHeading: 'Évolution des offres en ligne',
    trendCaption: (from, to) => `Offres d'emploi en ligne au Tessin à chaque relevé hebdomadaire, du ${from} au ${to}.`,
    trendBreak: (date) => `Le ${date}, l'ensemble des sources que nous suivons a changé : le saut de ce jour vient de là, pas du marché.`,
    readingHeading: 'Comment lire ces chiffres',
    reading: [
      "Une offre est nouvelle si nous la trouvons dans un relevé et qu'elle n'y était pas au début de la période. Elle est fermée si elle a disparu à la fin. Une offre fermée peut être un poste pourvu, mais aussi une annonce retirée ou expirée : de l'extérieur, rien ne permet de le savoir.",
      "Nous suivons les sites des employeurs et les portails qui publient des offres au Tessin, pas l'ensemble du marché. Les postes trouvés par relations ou par candidature spontanée n'apparaissent pas ici. Une seule semaine dit peu de chose : des jours fériés, des vacances ou une grande campagne de recrutement suffisent à déplacer le solde. Regardez plusieurs semaines de suite.",
    ],
    officialStatistics: {
      before: "Ces relevés ne sont pas une statistique officielle. Pour l'emploi et les salaires du canton, consultez les données de l'",
      link: 'office cantonal de statistique (USTAT, en italien)',
      after: '.',
    },
    frontalierHeading: "De l'annonce au contrat : ce qui compte pour un frontalier",
    permitSourceLabel: 'Source : office des migrations du canton du Tessin, en italien',
    frontalier: {
      before: "Les salaires suisses sont indiqués en brut. Le net dépend de l'impôt à la source, des cotisations sociales, de l'assurance maladie et, pour les nouveaux frontaliers, des impôts italiens. Avant de comparer deux offres, ",
      link: 'calculez le net avec vos données',
      after: '.',
    },
    exchange: 'Le taux de change compte aussi : si le franc bouge de 5 centimes, le même salaire en francs vaut environ 5 % de plus ou de moins en euros.',
    methodology: "Nous comptons les offres une fois par semaine, en général le lundi, et gardons celles dont le lieu de travail est au Tessin. Les chiffres d'une période viennent de la comparaison entre le relevé du début et celui de la fin : les dates figurent en haut de la page. Quand l'un des deux manque, ou quand les sources que nous suivons changent, nous le disons et ne publions pas de solde. Jusqu'au 31 août 2026, une partie des offres sans lieu était attribuée par erreur à Lugano : nous les avons retirées des périodes passées.",
    medianMethod: "Le salaire médian porte sur les offres en ligne aujourd'hui et comprend nos estimations, car la plupart des annonces n'indiquent pas de salaire.",
    faq: [
      {
        q: 'À quelle fréquence le rapport est-il mis à jour ?',
        a: "Nous comptons les offres une fois par semaine, en général le lundi. Le rapport d'une semaine paraît quand la semaine est terminée.",
      },
      {
        q: "D'où viennent les données ?",
        a: "Des sites des employeurs, des portails qui publient des offres au Tessin et, depuis novembre 2026, aussi de Job-Room, le portail des offices régionaux de placement. Quand nous reconnaissons un doublon, nous ne le comptons qu'une fois.",
      },
      {
        q: 'Pourquoi les chiffres manquent-ils pour certaines périodes ?',
        a: "Parce que nous n'avons pas deux relevés comparables, un au début et un à la fin. Dans ce cas, nous écrivons que la donnée manque : zéro voudrait dire autre chose.",
      },
    ],
  },
};
