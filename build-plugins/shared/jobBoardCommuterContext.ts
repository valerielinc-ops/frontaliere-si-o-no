/**
 * jobBoardCommuterContext.ts
 *
 * Why this exists
 * ---------------
 * The Apr 2026 audit caught 824 job-board pages at <10 % visible-text/HTML
 * ratio. The root cause is that the city landings, sector×location landings,
 * type×location landings, today editorial pages, and category-listing pages
 * all share the same heavy SPA-style markup (~95-138 KB) wrapping ~4 KB of
 * actual prose. Semrush flags any page below the 10 % threshold.
 *
 * The fix (CLAUDE.md non-negotiable rule "Never accept thin content"):
 * append a substantial commuter-context prose block — methodology, city- /
 * sector- / type-specific frontaliere context, scenario walk-through, and
 * a 4-FAQ block — at the bottom of every heavy template.
 *
 * The prose uses the city, sector or job type to frame practical checks.
 * It covers listing sources, permits, tax, commuting costs and the site's
 * calculators without assigning travel times or salaries to individual cities.
 */

import {
  renderCantonSeoProse,
  type CantonSeoSlot,
} from './cantonSeoProse';

export type CommuterLocale = 'it' | 'en' | 'de' | 'fr';

const TICINO_COMMUTER_CITIES = ['lugano', 'mendrisio', 'chiasso', 'bellinzona', 'locarno', 'stabio'];

function escAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface CommuterCopy {
  /** Heading for the methodology section. */
  methodologyH: string;
  /** Heading for the commuter section. */
  commuterH: string;
  /** Heading for the salary section. */
  salaryH: string;
  /** Heading for the FAQ section. */
  faqH: string;
  /** Heading for the cross-link / next-step section. */
  ctaH: string;
  /** Methodology paragraph (no city). */
  methodology: string;
  /** "Example" / "Esempio" label for scenario callout. */
  exampleLabel: string;
}

const COPY: Record<CommuterLocale, CommuterCopy> = {
  it: {
    methodologyH: 'Come raccogliamo le offerte',
    commuterH: 'Vivere in Italia e lavorare in Ticino: la geografia del frontalierato',
    salaryH: 'Stipendio lordo CHF: come arrivare al netto reale',
    faqH: 'Domande frequenti dei lettori frontalieri',
    ctaH: 'Strumenti collegati per i frontalieri',
    exampleLabel: 'Esempio',
    methodology: 'Raccogliamo le offerte dai siti e dalle pagine carriera dei datori di lavoro, da Job-Room della SECO e dal portale dei concorsi del Cantone Ticino. Prima di candidarti, controlla nella fonte il luogo effettivo di lavoro, la scadenza e i documenti richiesti. Se trovi offerte simili, confronta il nome del datore, il titolo e il riferimento della posizione.',
  },
  en: {
    methodologyH: 'How we collect listings',
    commuterH: 'Living in Italy and working in Ticino: the cross-border geography',
    salaryH: 'CHF gross salary: how to land at real take-home',
    faqH: 'Frequent questions from cross-border readers',
    ctaH: 'Related tools for cross-border workers',
    exampleLabel: 'Example',
    methodology: 'We collect listings from employer websites and careers pages, SECO’s Job-Room and the Canton of Ticino’s public vacancies portal. Before applying, check the source for the actual workplace, deadline and documents required. If you find similar listings, compare the employer name, job title and vacancy reference.',
  },
  de: {
    methodologyH: 'Wie wir Stellen sammeln',
    commuterH: 'In Italien wohnen und im Tessin arbeiten: die Grenzgänger-Geografie',
    salaryH: 'CHF-Bruttolohn: so landen Sie beim echten Netto',
    faqH: 'Häufige Fragen unserer Grenzgänger-Leser',
    ctaH: 'Verwandte Tools für Grenzgänger',
    exampleLabel: 'Beispiel',
    methodology: 'Wir sammeln Stellen von Websites und Karriereseiten der Arbeitgeber, von Job-Room des SECO und vom Stellenportal des Kantons Tessin. Prüfen Sie vor der Bewerbung in der Quelle den tatsächlichen Arbeitsort, die Frist und die verlangten Unterlagen. Vergleichen Sie bei ähnlichen Inseraten Arbeitgeber, Stellenbezeichnung und Referenznummer.',
  },
  fr: {
    methodologyH: 'Comment nous collectons les offres',
    commuterH: 'Vivre en Italie et travailler au Tessin : la géographie du frontalier',
    salaryH: 'Salaire brut CHF : comment arriver au net réel',
    faqH: 'Questions fréquentes de nos lecteurs frontaliers',
    ctaH: 'Outils associés pour frontaliers',
    exampleLabel: 'Exemple',
    methodology: 'Nous recueillons les offres sur les sites et les pages carrières des employeurs, sur Job-Room du SECO et sur le portail des postes mis au concours par le canton du Tessin. Avant de postuler, vérifiez à la source le lieu de travail, le délai et les pièces demandées. Si des offres se ressemblent, comparez l’employeur, l’intitulé et la référence du poste.',
  },
};

// Per-locale net-salary calculator landing — single source in the LEAF
// module ./calcHref (re-exported here so host plugins keep their import
// path). It moved out of this file because importing it from
// cantonSeoProse.ts created a circular import (this module imports
// renderCantonSeoProse) that froze `CALC_HREF` to undefined at module init
// and crashed the full build (deploy run 27401576244). See calcHref.ts.
export { CALC_HREF } from './calcHref';
import { cantonAtPhrase, frenchTheCanton } from '../../services/cantonList';
import { CALC_HREF } from './calcHref';
import { G_PERMIT_APPLICATION_TICINO } from '../../services/crossBorderEmploymentFacts';
// FX_HREF / HEALTH_HREF come from the shared comparatorHref SSOT (canonical,
// curl-verified-200). Local copies had drifted to a dead orphan scheme (#1997).
import { FX_HREF, HEALTH_HREF } from './comparatorHref';

function buildMethodology(locale: CommuterLocale, includeTicinoPortal: boolean): string {
  if (includeTicinoPortal) return COPY[locale].methodology;
  if (locale === 'it') return 'Raccogliamo le offerte dai siti e dalle pagine carriera dei datori di lavoro in diversi cantoni e da Job-Room della SECO. Prima di candidarti, controlla nella fonte il luogo di lavoro, la scadenza e i documenti richiesti.';
  if (locale === 'en') return 'We collect vacancies from employer websites and careers pages across several cantons and from SECO’s Job-Room. Before applying, check the source for the workplace, deadline and documents required.';
  if (locale === 'de') return 'Wir sammeln Stellen von Websites und Karriereseiten der Arbeitgeber in mehreren Kantonen und von Job-Room des SECO. Prüfen Sie vor der Bewerbung in der Quelle den Arbeitsort, die Frist und die verlangten Unterlagen.';
  return 'Nous recueillons les offres sur les sites et les pages carrières des employeurs de plusieurs cantons et sur Job-Room du SECO. Avant de postuler, vérifiez à la source le lieu de travail, le délai et les pièces demandées.';
}

/** Same rule in every canton: https://www.sem.admin.ch/it/permesso-g-ue-aels-per-frontalieri, read on 2026-12-29. */
const EU_G_PERMIT_DURATION: Record<CommuterLocale, string> = {
  it: 'Per i cittadini UE/AELS il permesso dura cinque anni con un contratto a tempo indeterminato o superiore a un anno, altrimenti quanto il contratto.',
  en: 'For EU/EFTA citizens the permit lasts five years with an open-ended contract or one longer than a year, otherwise as long as the contract.',
  de: 'Die Bewilligung für EU/EFTA-Staatsangehörige gilt fünf Jahre bei unbefristetem oder über einjährigem Vertrag, sonst für die Vertragsdauer.',
  fr: 'Pour les ressortissants UE/AELE, le permis dure cinq ans avec un contrat à durée indéterminée ou de plus d’un an, sinon autant que le contrat.',
};

function buildCommuterParagraph(locale: CommuterLocale, location: string, knownCity: boolean, cantonDisplay?: string | null): string {
  const loc = location;
  const display = (cantonDisplay || '').trim();
  const isTicino = /^(ticino|tessin)$/i.test(display);
  if (display && !isTicino) {
    if (locale === 'it') return `Chi abita in Italia e rientra almeno una volta a settimana può chiedere il permesso G per lavorare a ${loc}. Per i cittadini UE/AELS può applicarsi la procedura di notifica per i contratti brevi. Se serve il permesso, dopo la firma del contratto il datore presenta la domanda all'Ufficio della migrazione del Cantone ${display}. Procedura e tempi dipendono dal cantone, dalla categoria del richiedente e dalla documentazione. ${EU_G_PERMIT_DURATION.it} Verifica le condizioni presso la <a href="https://www.sem.admin.ch/it/permesso-g-ue-aels-per-frontalieri">Segreteria di Stato della migrazione</a>. Il rinnovo non è automatico: va chiesto prima della scadenza.`;
    if (locale === 'en') return `If you live in Italy and go home at least once a week, you can apply for a G permit to work in ${loc}. For EU/EFTA citizens, short contracts may use the notification procedure. If a permit is required, the employer files the application after the contract is signed with the migration office of the Canton of ${display}. Procedure and timing depend on the canton, applicant category and supporting documents. ${EU_G_PERMIT_DURATION.en} Check the <a href="https://www.sem.admin.ch/en/g-eu-efta-permit-cross-border-commuters">State Secretariat for Migration</a> for the requirements. Renewal is not automatic: you must apply before it expires.`;
    if (locale === 'de') return `Wer in Italien wohnt und mindestens einmal pro Woche heimkehrt, kann für eine Stelle in ${loc} eine G-Bewilligung beantragen. Für EU/EFTA-Staatsangehörige kann bei kurzen Verträgen das Meldeverfahren gelten. Ist eine Bewilligung erforderlich, reicht der Arbeitgeber nach der Vertragsunterzeichnung das Gesuch beim Migrationsamt des Kantons ${display} ein. Verfahren und Dauer hängen vom Kanton, der Kategorie der antragstellenden Person und den Unterlagen ab. ${EU_G_PERMIT_DURATION.de} Prüfen Sie die Voraussetzungen beim <a href="https://www.sem.admin.ch/de/ausweis-g-eu-efta-grenzgaengerbewilligung">Staatssekretariat für Migration</a>. Die Verlängerung erfolgt nicht automatisch: Sie muss vor Ablauf beantragt werden.`;
    return `Si vous habitez en Italie et rentrez au moins une fois par semaine, vous pouvez demander un permis G pour travailler à ${loc}. Pour les ressortissants UE/AELE, les contrats courts peuvent relever de la procédure d’annonce. Si un permis est nécessaire, l’employeur dépose la demande après la signature du contrat auprès de l'office des migrations ${cantonAtPhrase(display, 'fr')}. La procédure et les délais dépendent du canton, de la catégorie du demandeur et des documents fournis. ${EU_G_PERMIT_DURATION.fr} Vérifiez les conditions auprès du <a href="https://www.sem.admin.ch/fr/permis-g-ue-aele-autorisation-frontaliere">Secrétariat d’État aux migrations</a>. Le renouvellement n'est pas automatique : il faut le demander avant l'échéance.`;
  }
  if (!knownCity) return buildOmitCommuteParagraph(locale, location, display || location);

  const commute: Record<CommuterLocale, string> = {
    it: `Per un posto a ${escAttr(loc)}, chiedi l’indirizzo preciso prima di confrontare auto e mezzi pubblici. Controlla il percorso agli orari dei turni, compresi l’ultimo tratto a piedi e le possibilità di rientro. Se vai in auto, verifica parcheggio e valico lungo l’itinerario effettivo.`,
    en: `For a job in ${escAttr(loc)}, ask for the exact address before comparing driving and public transport. Check the route at shift times, including the final walk and how you would get home. If you drive, check parking and the crossing on the route you would use.`,
    de: `Fragen Sie bei einer Stelle in ${escAttr(loc)} nach der genauen Adresse, bevor Sie Auto und ÖV vergleichen. Prüfen Sie den Weg zu den Schichtzeiten, auch den letzten Fussweg und die Rückfahrt. Wenn Sie fahren, prüfen Sie Parkmöglichkeiten und Grenzübergang auf Ihrer tatsächlichen Route.`,
    fr: `Pour un poste à ${escAttr(loc)}, demandez l’adresse exacte avant de comparer la voiture et les transports publics. Vérifiez le trajet aux horaires de travail, y compris le dernier tronçon à pied et les possibilités de retour. En voiture, vérifiez le stationnement et le passage à la frontière sur votre itinéraire.`,
  };
  return `${commute[locale]} ${buildOmitCommuteParagraph(locale, 'Ticino')}`;
}

/** Canton-wide listing context: permit rules and tax status are distinct. */
function buildOmitCommuteParagraph(locale: CommuterLocale, location: string, cantonDisplay = location): string {
  const isTicino = /^(ticino|tessin)$/i.test(cantonDisplay.trim());
  const country = { it: 'Svizzera', en: 'Switzerland', de: 'Schweiz', fr: 'Suisse' };
  const scope = escAttr(CH_REGION_NAMES.has(location.trim()) ? country[locale] : TI_REGION_NAMES.has(location.trim()) && locale === 'de' ? 'Tessin' : location.trim());
  const application = {
    it: 'Per i contratti brevi UE/AELS può bastare la notifica. Se serve il permesso, segui la procedura cantonale.',
    en: 'Short EU/EFTA contracts may qualify for notification. If you need a permit, follow the cantonal procedure.',
    de: 'Für kurze Verträge von EU/EFTA-Angehörigen kann die Meldung genügen. Falls eine Bewilligung nötig ist, gilt das kantonale Verfahren.',
    fr: 'Pour les contrats courts UE/AELE, une annonce peut suffire. Si un permis est requis, suivez la procédure cantonale.',
  }[locale];
  const ticinoApplication = isTicino
    ? ` ${escAttr(G_PERMIT_APPLICATION_TICINO[locale])} <a href="https://www4.ti.ch/di/spop/stranieri/richiesta-nuovo-g/">SPOP Ticino</a>.`
    : '';
  if (locale === 'it') return `Le offerte riguardano ${scope}. Il permesso G consente di lavorare sul territorio svizzero mantenendo la residenza principale all’estero e rientrando almeno settimanalmente. La fascia dei 20 km è un requisito fiscale dell’accordo, non una condizione generale del permesso G UE/AELS. ${isTicino ? 'In Ticino rilascio e rinnovo per cittadini UE/AELS maggiorenni costano CHF 75; altre categorie e pratiche hanno tariffe diverse.' : 'Costi e procedura dipendono dal cantone e dalla categoria del richiedente.'} ${EU_G_PERMIT_DURATION.it} ${application}${ticinoApplication}`;
  if (locale === 'en') return `These listings concern ${scope}. A G permit covers work in Switzerland while keeping a main residence abroad and returning at least weekly. The 20 km border zone is a treaty tax condition, not a general EU/EFTA G-permit requirement. ${isTicino ? 'In Ticino, issuance and renewal for adult EU/EFTA nationals cost CHF 75; other categories and procedures have different fees.' : 'Fees and procedures depend on the canton and applicant category.'} ${EU_G_PERMIT_DURATION.en} ${application}${ticinoApplication}`;
  if (locale === 'de') return `Die Angebote betreffen ${scope}. Die G-Bewilligung ermöglicht Arbeit in der Schweiz bei Hauptwohnsitz im Ausland und mindestens wöchentlicher Rückkehr. Die 20-km-Grenzzone ist eine steuerliche Abkommensbedingung, keine allgemeine Voraussetzung der G-Bewilligung EU/EFTA. ${isTicino ? 'Im Tessin kosten Erteilung und Verlängerung für volljährige EU/EFTA-Angehörige CHF 75; andere Kategorien und Verfahren haben andere Gebühren.' : 'Gebühren und Verfahren hängen vom Kanton und der Kategorie ab.'} ${EU_G_PERMIT_DURATION.de} ${application}${ticinoApplication}`;
  return `Les offres concernent ${scope}. Le permis G permet de travailler en Suisse avec résidence principale à l’étranger et retour au moins hebdomadaire. La zone de 20 km est une condition fiscale de l’accord, non une condition générale du permis G UE/AELE. ${isTicino ? 'Au Tessin, délivrance et renouvellement pour majeurs UE/AELE coûtent CHF 75; les autres catégories et démarches ont des tarifs différents.' : 'Les frais et les démarches dépendent du canton et de la catégorie.'} ${EU_G_PERMIT_DURATION.fr} ${application}${ticinoApplication}`;
}

function buildSalaryParagraph(locale: CommuterLocale): string {
  const source = 'https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf';
  const copy: Record<CommuterLocale, string> = {
    it: 'Quando un annuncio indica una retribuzione, verifica importo lordo, periodo, percentuale di impiego e numero di mensilità. Il netto dipende dalle tariffe cantonali, dai contributi previdenziali e dalla situazione personale. Per i nuovi frontalieri che soddisfano le condizioni dell’accordo Italia-Svizzera, la Svizzera applica l’80% dell’imposta alla fonte ordinaria; questa percentuale non è un limite al credito d’imposta italiano. La sola data di assunzione non determina il regime: contano anche residenza, luogo di lavoro e rientro quotidiano in linea di principio. Il regime transitorio richiede di verificare l’attività frontaliera qualificata tra il 31 dicembre 2018 e il 17 luglio 2023. Fuori dalle condizioni dell’accordo occorre verificare il trattamento applicabile. Inserisci i dati dell’offerta nel calcolatore per una stima e valuta separatamente i costi effettivi del tragitto. Fonte ufficiale:',
    en: 'When a listing states pay, check the gross amount, pay period, workload and number of salary payments. Take-home pay depends on cantonal rates, pension contributions and personal circumstances. For new cross-border workers meeting the Italy–Switzerland agreement conditions, Switzerland applies 80% of ordinary withholding tax; this percentage is not a cap on the Italian tax credit. The hiring date alone does not determine the regime: residence, workplace and daily return in principle also matter. The transitional regime requires checking qualifying frontier work between 31 December 2018 and 17 July 2023. Outside the agreement conditions, the applicable treatment must be checked separately. Enter the offer details in the calculator for an estimate and assess actual commuting costs separately. Official source:',
    de: 'Wenn ein Inserat einen Lohn nennt, prüfen Sie Bruttobetrag, Bezugszeitraum, Arbeitspensum und Anzahl der Monatslöhne. Das Netto hängt von kantonalen Tarifen, Vorsorgebeiträgen und persönlichen Umständen ab. Für neue Grenzgänger, die die Bedingungen des Abkommens Italien–Schweiz erfüllen, erhebt die Schweiz 80% der ordentlichen Quellensteuer; dieser Prozentsatz begrenzt nicht die italienische Steueranrechnung. Das Anstellungsdatum allein bestimmt das Regime nicht: Wohnsitz, Arbeitsort und grundsätzlich tägliche Rückkehr sind ebenfalls relevant. Für die Übergangsregelung ist eine qualifizierte Grenzgängertätigkeit zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 zu prüfen. Ausserhalb der Abkommensbedingungen ist die anwendbare Behandlung gesondert zu prüfen. Geben Sie die Angebotsdaten für eine Schätzung im Rechner ein und berücksichtigen Sie die tatsächlichen Pendelkosten separat. Offizielle Quelle:',
    fr: 'Lorsqu’une offre indique un salaire, vérifiez le montant brut, la période, le taux d’activité et le nombre de mensualités. Le net dépend des barèmes cantonaux, des cotisations de prévoyance et de la situation personnelle. Pour les nouveaux frontaliers remplissant les conditions de l’accord Italie–Suisse, la Suisse applique 80% de l’impôt à la source ordinaire ; ce pourcentage ne plafonne pas le crédit d’impôt italien. La date d’embauche seule ne détermine pas le régime : résidence, lieu de travail et retour quotidien en principe comptent aussi. Le régime transitoire exige de vérifier une activité frontalière qualifiée entre le 31 décembre 2018 et le 17 juillet 2023. Hors des conditions de l’accord, le traitement applicable doit être vérifié séparément. Saisissez les données de l’offre dans le calculateur pour une estimation et évaluez séparément les frais réels du trajet. Source officielle:',
  };
  return `${escAttr(copy[locale])} <a href="${source}">ESTV / AFC</a>`;
}

function buildScenarioCallout(locale: CommuterLocale): string {
  const copy: Record<CommuterLocale, string> = {
    it: 'Se confronti un’offerta mensile con una annuale, chiedi a entrambi i datori il lordo annuo fisso e i giorni di presenza in sede. Usa il calcolatore per stimare il netto, poi confronta separatamente il costo effettivo di ogni tragitto. Se cambi franchi in euro per le spese in Italia, considera anche il tasso e le commissioni della conversione.',
    en: 'If you are comparing a monthly offer with an annual one, ask both employers for fixed annual gross pay and the days you would work on site. Estimate take-home pay with the calculator, then compare actual travel costs separately. If you convert francs to euros for expenses in Italy, include the exchange rate and any conversion fees.',
    de: 'Wenn Sie ein Monatsangebot mit einem Jahresangebot vergleichen, fragen Sie beide Arbeitgeber nach dem festen Jahresbrutto und den Präsenztagen. Schätzen Sie das Netto mit dem Rechner und vergleichen Sie die tatsächlichen Fahrtkosten separat. Wenn Sie Franken für Ausgaben in Italien in Euro wechseln, berücksichtigen Sie Wechselkurs und Gebühren.',
    fr: 'Pour comparer un salaire mensuel et un salaire annuel, demandez aux deux employeurs le brut annuel fixe et les jours de présence. Estimez le net avec le calculateur, puis comparez séparément les frais de trajet réels. Si vous changez des francs en euros pour vos dépenses en Italie, tenez compte du taux de change et des frais.',
  };
  return `<strong>${COPY[locale].exampleLabel}</strong> ${copy[locale]}`;
}

// Region-scoped `location` values (whole canton / all of Switzerland).
// Canton-scoped callers either pass `cantonDisplay === location` or one of
// these literals; city pages always pass a municipality name. Used to pick
// the correct locative preposition in the FAQ ("in Ticino", not "a Ticino").
const CH_REGION_NAMES = new Set(['Svizzera', 'Switzerland', 'Schweiz', 'Suisse']);
const TI_REGION_NAMES = new Set(['Ticino', 'Tessin']);

function isSwitzerlandLocation(location: string): boolean {
  return CH_REGION_NAMES.has(location.trim());
}

function isRegionLocation(location: string, cantonDisplay?: string | null): boolean {
  const loc = (location || '').trim();
  if (!loc) return false;
  if (CH_REGION_NAMES.has(loc) || TI_REGION_NAMES.has(loc)) return true;
  return !!cantonDisplay && cantonDisplay.trim() === loc;
}

function buildFaq(locale: CommuterLocale, location: string, sectorOrType: string | null, regionScope: boolean, nationalScope = false): Array<{ q: string; a: string }> {
  const safeSector = sectorOrType || (locale === 'it' ? 'questo settore' : locale === 'en' ? 'this sector' : locale === 'de' ? 'diesem Sektor' : 'ce secteur');
  if (locale === 'it') {
    return [
      {
        q: `Quanti giorni a settimana posso lavorare da remoto restando frontaliere?`,
        a: `Per i frontalieri fiscali Italia–Svizzera, fino al 25% del tempo di lavoro da casa mantiene il trattamento fiscale previsto dall’accordo. La previdenza segue regole distinte: tra il 25% e il 49,9% la copertura svizzera può continuare se si applica la deroga multilaterale e il datore richiede il certificato A1. Concorda quota e adempimenti con HR. <a href="https://www.sif.admin.ch/it/newnsb/KIyFJwwqspqaOcHDaT7u0">Regole fiscali</a>; <a href="https://www.bsv.admin.ch/it/telelavoro">assicurazioni sociali</a>.`,
      },
      {
        q: nationalScope ? 'La zona di frontiera è uguale in tutta la Svizzera?' : `Per ${location} esiste una zona di frontiera diversa rispetto al resto della Svizzera?`,
        a: nationalScope
          ? `No: il regime della zona di frontiera non si applica in modo identico a tutti i cantoni. Per le posizioni in Ticino, il Nuovo Accordo Italia-Svizzera 2024 riguarda i comuni italiani entro 20 km dal confine svizzero; per gli altri cantoni vanno verificate le regole fiscali e contributive del rapporto specifico. Chiedi al datore di lavoro quale regime si applica prima di firmare.`
          : `No: la "zona di frontiera" del Nuovo Accordo Italia-Svizzera 2024 è la stessa per tutto il Cantone Ticino — i comuni italiani entro 20 km dal confine svizzero. Quello che cambia da Lugano a Bellinzona è il tempo di percorrenza, non il regime fiscale. La residenza italiana resta nello stesso comune anche se cambi azienda da una città ticinese all\'altra.`,
      },
      {
        q: `I titoli di studio italiani sono riconosciuti ${sectorOrType ? `nel settore ${sectorOrType}` : `per ${safeSector}`} ${nationalScope ? 'in Svizzera' : `${regionScope ? 'in' : 'a'} ${location}`}?`,
        a: `Per le professioni non regolamentate il riconoscimento formale non è un requisito per candidarsi. Per le professioni regolamentate verifica l’autorità competente: non tutte le pratiche fanno capo alla SEFRI. Cerca il titolo professionale su <a href="https://www.recognition.swiss/en">recognition.swiss</a> e segui le indicazioni per documenti e procedura. I tempi dipendono dalla pratica completa e dall’autorità; non esiste una durata garantita comune a tutte le professioni.`,
      },
      {
        q: `Quanto incide davvero il pendolarismo sul reddito mensile?`,
        a: `Calcola i chilometri effettivi di andata e ritorno e i giorni di presenza al mese. Per l’auto considera consumo, prezzo del carburante, parcheggio, pedaggi, manutenzione e quota dei costi fissi. Per il treno verifica il prezzo dell’abbonamento sul percorso e gli eventuali trasferimenti. Confronta le alternative usando gli stessi giorni di lavoro, includendo tempo di viaggio e compatibilità con i turni. Il costo del tragitto riduce il budget disponibile; una deduzione fiscale non è automatica.`,
      },
    ];
  }
  if (locale === 'en') {
    return [
      {
        q: `How many days a week can I work remotely while keeping cross-border status?`,
        a: `For Italy–Switzerland tax frontier workers, home working up to 25% of working time preserves the agreement’s tax treatment. Social insurance has separate rules: between 25% and 49.9%, Swiss coverage may continue under the multilateral exemption if its conditions are met and the employer requests an A1 certificate. Agree the share and formalities with HR. <a href="https://www.sif.admin.ch/it/newnsb/KIyFJwwqspqaOcHDaT7u0">Tax rules</a>; <a href="https://www.bsv.admin.ch/it/telelavoro">social insurance</a>.`,
      },
      {
        q: nationalScope ? 'Is the border zone the same across Switzerland?' : `Does ${location} have a different border zone than the rest of Switzerland?`,
        a: nationalScope
          ? `No: the border-zone regime does not apply identically in every canton. For roles in Ticino, the 2024 Italy-Switzerland agreement concerns Italian municipalities within 20 km of the Swiss border; for other cantons, verify the tax and social-security rules for the specific employment. Ask the employer which regime applies before signing.`
          : `No: the "border zone" of the 2024 Italy-Switzerland agreement is the same across the Canton of Ticino — Italian municipalities within 20 km of the Swiss border. What changes between Lugano and Bellinzona is the commute time, not the tax regime. Your Italian residence stays in the same municipality even if you switch employers between Ticino cities.`,
      },
      {
        q: `Are Italian qualifications recognised for ${safeSector} in ${location}?`,
        a: `For non-regulated professions, formal recognition is not a prerequisite for applying. For regulated professions, identify the competent body: SERI does not handle every application. Search for the occupation on <a href="https://www.recognition.swiss/en">recognition.swiss</a> and follow the document and procedure requirements. Processing time depends on the complete application and responsible body; there is no guaranteed duration shared by every profession.`,
      },
      {
        q: `How much does the commute actually cost on a monthly basis?`,
        a: `Calculate the actual return distance and monthly days on site. For a car, include fuel consumption and price, parking, tolls, maintenance and a share of fixed costs. For rail, check the pass price for the route and any connecting journeys. Compare options using the same working days, including travel time and compatibility with shifts. Commuting costs reduce your available budget; a tax deduction is not automatic.`,
      },
    ];
  }
  if (locale === 'de') {
    return [
      {
        q: `Wie viele Tage pro Woche kann ich als Grenzgänger im Homeoffice arbeiten?`,
        a: `Für steuerliche Grenzgänger zwischen Italien und der Schweiz bleibt die Besteuerung nach dem Abkommen bei bis zu 25% Homeoffice erhalten. Für Sozialversicherungen gelten andere Regeln: Bei 25% bis 49,9% kann die Schweizer Versicherung unter den Voraussetzungen der multilateralen Ausnahme weitergelten; der Arbeitgeber muss eine A1-Bescheinigung beantragen. Anteil und Formalitäten mit HR klären. <a href="https://www.sif.admin.ch/it/newnsb/KIyFJwwqspqaOcHDaT7u0">Steuerregeln</a>; <a href="https://www.bsv.admin.ch/it/telelavoro">Sozialversicherungen</a>.`,
      },
      {
        q: nationalScope ? 'Gilt die Grenzzone in der ganzen Schweiz gleich?' : `Hat ${location} eine andere Grenzzone als der Rest der Schweiz?`,
        a: nationalScope
          ? `Nein: das Grenzzonen-Regime gilt nicht in jedem Kanton gleich. Für Stellen im Tessin betrifft das Steuerabkommen 2024 italienische Gemeinden innerhalb von 20 km zur Schweizer Grenze; für andere Kantone müssen die Steuer- und Sozialversicherungsregeln des konkreten Arbeitsverhältnisses geprüft werden. Klären Sie vor Vertragsabschluss mit dem Arbeitgeber, welches Regime gilt.`
          : `Nein: die "Grenzzone" des Steuerabkommens 2024 ist im gesamten Kanton Tessin identisch — italienische Gemeinden innerhalb von 20 km zur Schweizer Grenze. Was sich zwischen Lugano und Bellinzona unterscheidet, ist die Pendelzeit, nicht das Steuerregime. Der italienische Wohnsitz bleibt in derselben Gemeinde, auch wenn Sie den Arbeitgeber zwischen Tessiner Städten wechseln.`,
      },
      {
        q: `Werden italienische Qualifikationen für ${safeSector} ${nationalScope ? 'in der Schweiz' : `in ${location}`} anerkannt?`,
        a: `Für nicht reglementierte Berufe ist eine formelle Anerkennung keine Voraussetzung für eine Bewerbung. Bei reglementierten Berufen ist die zuständige Stelle zu prüfen: Nicht alle Gesuche bearbeitet das SBFI. Suchen Sie den Beruf auf <a href="https://www.recognition.swiss/en">recognition.swiss</a> und beachten Sie die Vorgaben zu Unterlagen und Verfahren. Die Bearbeitungszeit hängt vom vollständigen Gesuch und der zuständigen Stelle ab; eine einheitliche garantierte Frist gibt es nicht.`,
      },
      {
        q: `Wie stark belastet das Pendeln das monatliche Einkommen tatsächlich?`,
        a: `Berechnen Sie die tatsächliche Hin- und Rückfahrstrecke und die monatlichen Präsenztage. Beim Auto zählen Verbrauch, Treibstoffpreis, Parken, Maut, Wartung und anteilige Fixkosten. Bei der Bahn prüfen Sie den Abonnementpreis für die Strecke und mögliche Anschlussfahrten. Vergleichen Sie die Optionen anhand derselben Arbeitstage und berücksichtigen Sie Reisezeit und Schichten. Pendelkosten mindern das verfügbare Budget; ein Steuerabzug ist nicht automatisch gegeben.`,
      },
    ];
  }
  return [
    {
      q: `Combien de jours par semaine puis-je télétravailler en gardant le statut de frontalier ?`,
      a: `Pour les frontaliers fiscaux Italie–Suisse, le télétravail à domicile jusqu’à 25% du temps de travail préserve le traitement fiscal de l’accord. Les assurances sociales suivent des règles distinctes : entre 25% et 49,9%, la couverture suisse peut continuer si les conditions de la dérogation multilatérale sont remplies et si l’employeur demande une attestation A1. Convenir de la part et des formalités avec les RH. <a href="https://www.sif.admin.ch/it/newnsb/KIyFJwwqspqaOcHDaT7u0">Règles fiscales</a>; <a href="https://www.bsv.admin.ch/it/telelavoro">assurances sociales</a>.`,
    },
    {
      q: nationalScope ? 'La zone frontalière est-elle identique dans toute la Suisse ?' : `${location} a-t-il une zone frontalière différente du reste de la Suisse ?`,
      a: nationalScope
        ? `Non : le régime de la zone frontalière ne s\'applique pas de la même façon dans tous les cantons. Pour les postes au Tessin, l\'accord fiscal 2024 concerne les communes italiennes dans les 20 km de la frontière suisse ; pour les autres cantons, il faut vérifier les règles fiscales et sociales de l\'emploi concerné. Demandez à l\'employeur quel régime s\'applique avant de signer.`
        : `Non : la "zone frontalière" de l\'accord 2024 est identique dans tout le canton du Tessin — les communes italiennes dans les 20 km de la frontière suisse. Ce qui change entre Lugano et Bellinzone est le temps de trajet, pas le régime fiscal. Votre résidence italienne reste dans la même commune même si vous changez d\'employeur entre les villes tessinoises.`,
    },
    {
      q: `Les qualifications italiennes sont-elles reconnues ${sectorOrType ? `pour le secteur ${sectorOrType}` : `pour ${safeSector}`} ${regionScope ? (CH_REGION_NAMES.has(location.trim()) ? `en ${location}` : `dans ${frenchTheCanton(location)}`) : `à ${location}`} ?`,
      a: `Pour les professions non réglementées, la reconnaissance formelle n’est pas un préalable à une candidature. Pour les professions réglementées, identifiez l’organisme compétent : le SEFRI ne traite pas toutes les demandes. Recherchez la profession sur <a href="https://www.recognition.swiss/en">recognition.swiss</a> et suivez les exigences documentaires et procédurales. Les délais dépendent du dossier complet et de l’organisme ; aucune durée garantie ne vaut pour toutes les professions.`,
    },
    {
      q: `Combien coûte vraiment le trajet sur une base mensuelle ?`,
      a: `Calculez la distance réelle aller-retour et les jours de présence mensuels. Pour la voiture, comptez consommation, prix du carburant, stationnement, péages, entretien et part des frais fixes. Pour le train, vérifiez le prix de l’abonnement du parcours et des correspondances. Comparez les options sur les mêmes jours de travail, en tenant compte du temps de trajet et des horaires. Le trajet réduit votre budget disponible ; une déduction fiscale n’est pas automatique.`,
    },
  ];
}

const AGREEMENT_CANTON_DISPLAYS: Record<'VS' | 'GR', Record<CommuterLocale, string>> = {
  VS: { it: 'Vallese', en: 'Valais', de: 'Wallis', fr: 'Valais' },
  GR: { it: 'Grigioni', en: 'Graubünden', de: 'Graubünden', fr: 'Grisons' },
};

function agreementCantonCode(cantonDisplay?: string | null): 'VS' | 'GR' | null {
  const display = (cantonDisplay || '').trim();
  if (!display) return null;
  for (const code of ['VS', 'GR'] as const) {
    if (Object.values(AGREEMENT_CANTON_DISPLAYS[code]).includes(display)) return code;
  }
  return null;
}

function buildCantonAwareFaq(
  locale: CommuterLocale,
  location: string,
  sectorOrType: string | null,
  regionScope: boolean,
  nationalScope: boolean,
  cantonDisplay?: string | null,
): Array<{ q: string; a: string }> {
  const display = (cantonDisplay || '').trim();
  const isOtherCanton = !!display && !/^(ticino|tessin)$/i.test(display);
  const agreementCode = agreementCantonCode(display);
  const faq = buildFaq(locale, location, sectorOrType, regionScope, nationalScope || (isOtherCanton && !agreementCode));
  if (!agreementCode) return faq;

  const cantonPhrase = cantonAtPhrase(AGREEMENT_CANTON_DISPLAYS[agreementCode][locale], locale);
  faq[1].a = locale === 'it'
    ? `No: il Nuovo Accordo Italia-Svizzera 2024 riguarda i comuni italiani entro 20 km dal confine svizzero. Per le posizioni ${cantonPhrase}, verifica con il datore di lavoro le condizioni fiscali e contributive applicabili al rapporto specifico.`
    : locale === 'en'
    ? `No: the 2024 Italy-Switzerland agreement concerns Italian municipalities within 20 km of the Swiss border. For positions ${cantonPhrase}, confirm the applicable tax and social-security conditions for the specific employment with the employer.`
    : locale === 'de'
    ? `Nein: Das Abkommen Italien–Schweiz 2024 betrifft italienische Gemeinden innerhalb von 20 km zur Schweizer Grenze. Klären Sie für Stellen ${cantonPhrase} mit dem Arbeitgeber die für das konkrete Arbeitsverhältnis geltenden Steuer- und Sozialversicherungsbedingungen.`
    : `Non : l'accord Italie–Suisse de 2024 concerne les communes italiennes situées à moins de 20 km de la frontière suisse. Pour les postes ${cantonPhrase}, vérifiez avec l'employeur les conditions fiscales et sociales applicables à l'emploi concerné.`;
  return faq;
}

function buildCrossLinks(locale: CommuterLocale): string {
  const calc = `<a class="s-U9K6Vf" href="${CALC_HREF[locale]}">`;
  const fx = `<a class="s-U9K6Vf" href="${FX_HREF[locale]}">`;
  const health = `<a class="s-U9K6Vf" href="${HEALTH_HREF[locale]}">`;
  if (locale === 'it') {
    return `Tre strumenti gratuiti per chiudere il cerchio prima di candidarti: ${calc}calcolatore stipendio netto frontaliere</a> con i due regimi fiscali (vecchio + nuovo accordo 2024); ${fx}comparatore cambio CHF/EUR</a> con i tassi di banche italiane, cambia-valute svizzeri e Wise/Revolut; ${health}comparatore casse malati LAMal</a> con i premi per chi abita in Italia e per chi abita in Svizzera.`;
  }
  if (locale === 'en') {
    return `Three free tools to close the loop before applying: ${calc}cross-border net salary calculator</a> with both tax regimes (old + 2024 new agreement); ${fx}CHF/EUR exchange comparator</a> with rates from Italian banks, Swiss bureaus de change and Wise/Revolut; ${health}LAMal health-insurance comparator</a> with premiums for people who live in Italy and for people who live in Switzerland.`;
  }
  if (locale === 'de') {
    return `Drei kostenlose Tools zum Abschluss vor der Bewerbung: ${calc}Netto-Grenzgänger-Lohnrechner</a> mit beiden Steuerregimen (altes + neues Abkommen 2024); ${fx}CHF/EUR-Wechselkurs-Vergleich</a> mit den Kursen italienischer Banken, Schweizer Wechselstuben und Wise/Revolut; ${health}LAMal-Krankenkassen-Vergleich</a> mit den Prämien für Personen mit Wohnsitz in Italien und in der Schweiz.`;
  }
  return `Trois outils gratuits pour boucler la boucle avant de postuler : ${calc}calculateur de salaire net frontalier</a> avec les deux régimes fiscaux (ancien + nouvel accord 2024) ; ${fx}comparateur de change CHF/EUR</a> avec les taux des banques italiennes, bureaux de change suisses et Wise/Revolut ; ${health}comparateur des caisses maladie LAMal</a> avec les primes pour les personnes domiciliées en Italie et en Suisse.`;
}

export interface JobBoardCommuterContextOpts {
  locale: CommuterLocale;
  /** City name in display form (e.g. "Lugano"). Used for commute paragraph + scenario. */
  location: string;
  /** Optional sector / contract-type label (e.g. "sanità", "part-time"). */
  sectorOrType?: string | null;
  /** When true, omits the commute table (used for non-city pages like "today"). */
  omitCommute?: boolean;
  /**
   * Optional canton display name (e.g. 'Zurigo', 'Vallese', 'Argovia'). When
   * provided AND the canton is NOT Ticino, the helper appends a second
   * canton-aware prose block via `renderCantonSeoProse`, lifting the visible
   * text by ~5 KB on the heavy non-TI editorial host pages (find-jobs-{canton}/
   * today, /nurses, /clinics, /part-time) that otherwise tripped Semrush's
   * 10 % text-to-HTML threshold. For TI the legacy commuter block is enough
   * and adding the canton block would shift TI HTML — non-TI only.
   */
  cantonDisplay?: string | null;
  /**
   * Editorial slot label, used to pick the right canton-prose flavour. Only
   * read when `cantonDisplay` is set. Defaults to `'canton-hub'` for safety.
   */
  cantonSlot?: CantonSeoSlot | null;
  /**
   * Optional entity name (city display for `city-landing`, company name for
   * `company-landing`). When set, the canton prose helper substitutes the
   * entity into its intro + FAQ wording, making per-page strings unique and
   * avoiding cross-page boilerplate duplication. Only read when
   * `cantonDisplay` is set AND `cantonSlot` is an entity-aware slot.
   */
  cantonEntityName?: string | null;
}

// Memo cache for the appended canton-prose block. Each non-TI editorial page
// re-emits the same (canton × locale × slot × entity) combination identically,
// so caching avoids ~400 redundant string builds across the build. Key fields
// are the only inputs that drive the helper output.
const cantonProseCache = new Map<string, string>();

function getCantonProseBlock(
  locale: CommuterLocale,
  cantonDisplay: string,
  slot: CantonSeoSlot,
  entityName: string | null,
): string {
  const entityKey = entityName ? entityName.trim() : '';
  // Company/city pages carry a per-page entity in their fourth FAQ and intro.
  // Do not retain those large, entity-specific blocks for the whole build:
  // the number of company×city combinations is data-driven and therefore not
  // a safe memoization cardinality. The low-cardinality no-entity variants
  // remain cached below.
  if (entityKey) {
    return renderCantonSeoProse({
      locale,
      cantonDisplay,
      slot,
      entityName: entityKey,
      countHint: null,
      ctaHref: null,
      ctaLabel: null,
    });
  }
  const key = `${locale}::${cantonDisplay}::${slot}::${entityKey}`;
  const cached = cantonProseCache.get(key);
  if (cached !== undefined) return cached;
  const html = renderCantonSeoProse({
    locale,
    cantonDisplay,
    slot,
    entityName: entityKey || null,
    countHint: null,
    ctaHref: null,
    ctaLabel: null,
  });
  cantonProseCache.set(key, html);
  return html;
}

/**
 * Render a substantial (5-7 KB) page-relevant prose section with:
 *  - methodology paragraph
 *  - commuter / city-context paragraph (city-specific TILO + crossing data)
 *  - salary breakdown paragraph (TI source-tax, AVS, LPP, new agreement)
 *  - scenario callout (numerical example tied to the city)
 *  - 4-FAQ block (telework, border zone, qualification recognition, commute cost)
 *  - cross-link CTA paragraph (calculator, FX, health insurance)
 *
 * The function is pure; given the same locale + location + sector, it returns
 * the same HTML. It uses semantic colour tokens from index.css so the prose
 * works in light + dark mode without `dark:` class prefixes (CLAUDE.md rule).
 */
// Memo cache for the low-cardinality opts tuple. Entity-aware company/city
// contexts are deliberately rendered per call: their canton prose contains
// the page's entity name, so retaining one full multi-KB HTML string per
// data-driven page would make the cache cardinality grow with the corpus.
// The hard cap remains a fail-loud guardrail for the genuinely bounded
// shared variants.
const COMMUTER_CONTEXT_CACHE = new Map<string, string>();
const COMMUTER_CONTEXT_CACHE_MAX = 30000;

function isEntitySpecificCantonContext(opts: JobBoardCommuterContextOpts): boolean {
  const entityAwareSlot = opts.cantonSlot === 'company-landing' || opts.cantonSlot === 'city-landing';
  return Boolean(opts.cantonEntityName?.trim() && entityAwareSlot);
}

function commuterContextCacheKey(opts: JobBoardCommuterContextOpts): string {
  // Stable concatenation in field order — cheaper than JSON.stringify on a
  // hot path that runs ~52k times per build. Null/undefined → empty string.
  return (
    opts.locale + '\x00' +
    opts.location + '\x00' +
    (opts.sectorOrType ?? '') + '\x00' +
    (opts.omitCommute ? '1' : '0') + '\x00' +
    (opts.cantonDisplay ?? '') + '\x00' +
    (opts.cantonSlot ?? '')
  );
}

export function renderJobBoardCommuterContext(
  opts: JobBoardCommuterContextOpts,
): string {
  const entitySpecific = isEntitySpecificCantonContext(opts);
  const cacheKey = commuterContextCacheKey(opts);
  if (!entitySpecific) {
    const cached = COMMUTER_CONTEXT_CACHE.get(cacheKey);
    if (cached !== undefined) return cached;
    if (COMMUTER_CONTEXT_CACHE.size >= COMMUTER_CONTEXT_CACHE_MAX) {
      throw new Error(
        `renderJobBoardCommuterContext memo cache exceeded maxSize=${COMMUTER_CONTEXT_CACHE_MAX}. ` +
        `Last key: ${JSON.stringify(opts)}. ` +
        `Either raise the cap (if cardinality is genuinely bounded) or remove the offending ` +
        `per-page parameter from opts so the cache key space stays bounded.`,
      );
    }
  }

  const {
    locale,
    location,
    sectorOrType = null,
    omitCommute = false,
    cantonDisplay = null,
    cantonSlot = null,
    cantonEntityName = null,
  } = opts;
  const knownCity = !omitCommute && isKnownTicinoCommuterCity(location);
  const copy = COPY[locale];
  const nationalScope = isSwitzerlandLocation(location);
  const isTicinoCanton = /^(ticino|tessin)$/i.test((cantonDisplay || '').trim());
  const otherCantonPhrase = cantonDisplay && !isTicinoCanton ? cantonAtPhrase(cantonDisplay.trim(), locale) : null;
  const commuterH = otherCantonPhrase
    ? locale === 'it'
      ? `Vivere in Italia e lavorare ${otherCantonPhrase}: la geografia del frontalierato`
      : locale === 'en'
      ? `Living in Italy and working ${otherCantonPhrase}: the cross-border geography`
      : locale === 'de'
      ? `In Italien wohnen und ${otherCantonPhrase} arbeiten: die Grenzgänger-Geografie`
      : `Vivre en Italie et travailler ${otherCantonPhrase} : la géographie du frontalier`
    : nationalScope
    ? locale === 'it'
      ? 'Vivere in Italia e lavorare in Svizzera: orientarsi tra i cantoni'
      : locale === 'en'
      ? 'Living in Italy and working in Switzerland: navigating the cantons'
      : locale === 'de'
      ? 'In Italien wohnen und in der Schweiz arbeiten: Orientierung zwischen den Kantonen'
      : 'Vivre en Italie et travailler en Suisse : comprendre les cantons'
    : copy.commuterH;
  const salaryH = nationalScope
    ? locale === 'it'
      ? 'Stipendio lordo CHF: come stimare il netto tra i cantoni'
      : locale === 'en'
      ? 'CHF gross salary: estimating take-home across cantons'
      : locale === 'de'
      ? 'CHF-Bruttolohn: das Netto je nach Kanton einschätzen'
      : 'Salaire brut CHF : estimer le net selon le canton'
    : copy.salaryH;

  const commuterParagraph = omitCommute
    ? buildOmitCommuteParagraph(locale, location, cantonDisplay?.trim() || location)
    : buildCommuterParagraph(locale, location, knownCity, cantonDisplay);
  const salaryParagraph = buildSalaryParagraph(locale);
  const scenarioCallout = buildScenarioCallout(locale);
  const faq = buildCantonAwareFaq(locale, location, sectorOrType, isRegionLocation(location, cantonDisplay), nationalScope, cantonDisplay);
  const crossLinks = buildCrossLinks(locale);

  const faqHtml = faq
    .map(
      (f) =>
        `<details class="s-TdgkK3"><summary class="s-HBR0NM">${escAttr(f.q)}</summary><p class="s-bOIp6r">${f.a}</p></details>`,
    )
    .join('');

  // Optional canton-aware prose appended for non-TI editorial pages and for
  // entity-aware company/city pages. It adds ~5 KB of canton-specific
  // intro/methodology/permit/FAQ/links so heavy non-TI host pages clear the
  // 10 % Semrush text/HTML gate. TI keeps byte-identical output for the
  // legacy no-entity path.
  let cantonBlock = '';
  if (cantonDisplay && cantonDisplay.trim()) {
    const displayLower = cantonDisplay.trim().toLowerCase();
    const isTicino = displayLower === 'ticino' || displayLower === 'tessin';
    // Keep the legacy Ticino output unchanged unless the caller supplies an
    // entity-aware context. Those pages need the entity-specific prose too,
    // otherwise their names are absent and the context cannot be safely
    // shared with another company/city page.
    if (!isTicino || entitySpecific) {
      const slot: CantonSeoSlot = cantonSlot || 'canton-hub';
      cantonBlock = getCantonProseBlock(
        locale,
        cantonDisplay.trim(),
        slot,
        cantonEntityName,
      );
    }
  }

  const html = `<section class="job-board-commuter-context s-A_RnbE">
  <h2 class="s-1kjxOy">${escAttr(copy.methodologyH)}</h2>
  <p class="s-clIDbe">${buildMethodology(locale, !nationalScope && (!cantonDisplay?.trim() || isTicinoCanton))}</p>
  <h2 class="s-1kjxOy">${escAttr(commuterH)}</h2>
  <p class="s-clIDbe">${commuterParagraph}</p>
  <h2 class="s-1kjxOy">${escAttr(salaryH)}</h2>
  <p class="s-clIDbe">${salaryParagraph}</p>
  <p class="s--0PHnG">${scenarioCallout}</p>
  <h2 class="s-1kjxOy">${escAttr(copy.faqH)}</h2>
  ${faqHtml}
  <h2 class="s-WaVHtT">${escAttr(copy.ctaH)}</h2>
  <p class="s-clIDbe">${crossLinks}</p>
${cantonBlock}
</section>`;
  if (!entitySpecific) COMMUTER_CONTEXT_CACHE.set(cacheKey, html);
  return html;
}

/**
 * Public lookup: does the helper recognise this location as a Ticino city
 * with city-specific commute guidance? Used by callers that want to choose between the
 * city-aware path (`location: <City>`) and the general-Ticino fallback
 * (`location: 'Ticino', omitCommute: true`).
 */
export function isKnownTicinoCommuterCity(location: string): boolean {
  const key = location.toLowerCase().normalize('NFKD').replace(/[^a-z]/g, '');
  return TICINO_COMMUTER_CITIES.some((city) => key.includes(city));
}

/**
 * Per-query opening paragraph for free-text search / keyword / combo job
 * landings (`/cerca-lavoro-ticino/ricerca-{slug}/` and equivalents in EN,
 * DE, FR). The paragraph references the actual user query verbatim so
 * each emitted page has a unique top section, avoiding the template-wide
 * duplication penalty Google applies to thin search-results pages.
 *
 * The helper is pure; identical inputs always produce identical output
 * (no Date.now, no Math.random) so determinism tests in the gate suite
 * still pass.
 *
 * @param locale     Output locale.
 * @param query      Display form of the user query (e.g. "Educatori Vallese",
 *                   "Chur", "Lugano stage", "medico"). Whatever the page
 *                   heading shows the user.
 * @param matchCount Number of jobs surfaced for this query in the locale.
 * @param companies  Up to 3-5 unique company names visible on the page.
 * @param locations  Up to 3-5 unique location names visible on the page.
 */
/**
 * Geographic scope of the cluster the intro describes. `ticino` keeps the
 * original canton-scoped wording; `svizzera` switches to nation-wide wording
 * for the Switzerland-aggregate cluster pages (canonical `/cerca-lavoro-
 * svizzera/…`) whose job set spans every canton — saying "in Ticino" there
 * contradicted the listings (jobs in Bern, Zürich, Vaud, …).
 */
export type SearchQueryScope = 'ticino' | 'svizzera';

export function renderSearchQueryIntro(
  locale: CommuterLocale,
  query: string,
  matchCount: number,
  companies: string[],
  locations: string[],
  scope: SearchQueryScope = 'ticino',
): string {
  const q = (query || '').trim();
  const safeQ = q.length > 0 ? q : (locale === 'it' ? 'questa ricerca' : locale === 'en' ? 'this search' : locale === 'de' ? 'diese Suche' : 'cette recherche');
  const topCompanies = companies.slice(0, 4).map((c) => escAttr(c)).join(', ');
  const topLocations = locations.slice(0, 4).map((l) => escAttr(l)).join(', ');
  const hasCompanies = topCompanies.length > 0;
  const hasLocations = topLocations.length > 0;

  // Pick three rotating angles using a stable hash of the query so each
  // query gets a slightly different framing. No randomness — pure function.
  const angle = stableHash(`${q}|${locale}`) % 3;

  if (locale === 'it') {
    const regIn = scope === 'svizzera' ? 'in Svizzera' : 'in Ticino';
    const intro = angle === 0
      ? `Questa pagina raccoglie le offerte attive ${regIn} legate alla ricerca <strong>"${escAttr(safeQ)}"</strong>: i ${matchCount} annunci qui sotto sono filtrati dal nostro indice di posizioni aperte e ordinati per data di pubblicazione, dalla più recente alla più vecchia.`
      : angle === 1
      ? `Stai cercando <strong>"${escAttr(safeQ)}"</strong> ${regIn}. Abbiamo indicizzato ${matchCount} posizioni aperte che corrispondono a questa query, raccolte anche dai siti e dalle pagine carriera dei datori di lavoro.`
      : `Le ${matchCount} offerte raggruppate in questa pagina rispondono alla ricerca <strong>"${escAttr(safeQ)}"</strong>: verifica nella fonte indicata le istruzioni e la scadenza prima di candidarti.`;
    const context = `${hasCompanies ? `Tra i datori di lavoro che assumono per "${escAttr(safeQ)}" trovi ${topCompanies}. ` : ''}${hasLocations ? `Le località ricorrenti negli annunci sono ${topLocations}: tieni conto di tempi di pendolarismo e tipologia di valico (Brogeda, Stabio, Ponte Tresa) prima di scegliere un\'opportunità rispetto a un\'altra. ` : ''}${buildOmitCommuteParagraph(locale, scope === 'ticino' ? 'Ticino' : 'Svizzera')}`;
    const valueProp = `Prima di candidarti, verifica la fonte e il luogo di lavoro. Per confrontare il lordo in CHF con una stima del netto per la tua situazione, apri il calcolatore Frontaliere Ticino.`;
    return `<p class="s-clIDbe">${intro}</p>\n<p class="s-clIDbe">${context}</p>\n<p class="s-clIDbe">${valueProp}</p>`;
  }
  if (locale === 'en') {
    const openings = scope === 'svizzera' ? 'openings across Switzerland' : 'Ticino openings';
    const regIn = scope === 'svizzera' ? 'across Switzerland' : 'in Ticino';
    const intro = angle === 0
      ? `This page lists active ${openings} tied to the search <strong>"${escAttr(safeQ)}"</strong>: the ${matchCount} listings below are filtered from our open-position index and sorted from newest to oldest.`
      : angle === 1
      ? `You are looking for <strong>"${escAttr(safeQ)}"</strong> ${regIn}. We indexed ${matchCount} active positions matching this query, collected from sources including employer websites and careers pages.`
      : `The ${matchCount} listings grouped on this page answer the search <strong>"${escAttr(safeQ)}"</strong>: check application instructions and deadlines at the listed source.`;
    const context = `${hasCompanies ? `Employers hiring for "${escAttr(safeQ)}" include ${topCompanies}. ` : ''}${hasLocations ? `Recurring locations are ${topLocations}: factor in commute time and crossing type (Brogeda, Stabio, Ponte Tresa) before picking one opportunity over another. ` : ''}${buildOmitCommuteParagraph(locale, scope === 'ticino' ? 'Ticino' : 'Svizzera')}`;
    const valueProp = `Before applying, check the source and workplace. To compare gross pay in CHF with an estimate of your take-home pay, use the Frontaliere Ticino calculator.`;
    return `<p class="s-clIDbe">${intro}</p>\n<p class="s-clIDbe">${context}</p>\n<p class="s-clIDbe">${valueProp}</p>`;
  }
  if (locale === 'de') {
    const regIn = scope === 'svizzera' ? 'in der Schweiz' : 'im Tessin';
    const intro = angle === 0
      ? `Diese Seite sammelt aktive Stellen ${regIn} zur Suche <strong>"${escAttr(safeQ)}"</strong>: die ${matchCount} Anzeigen unten stammen aus unserem Index offener Positionen, sortiert nach Veröffentlichungsdatum von neu nach alt.`
      : angle === 1
      ? `Sie suchen <strong>"${escAttr(safeQ)}"</strong> ${regIn}. Wir haben ${matchCount} aktive Stellen indexiert, die auf diese Anfrage passen — unter anderem auf Websites und Karriereseiten der Arbeitgeber gefunden.`
      : `Die ${matchCount} Inserate auf dieser Seite beantworten die Suche <strong>"${escAttr(safeQ)}"</strong>: prüfen Sie in der angegebenen Quelle die Hinweise und Fristen zur Bewerbung.`;
    const context = `${hasCompanies ? `Zu den Arbeitgebern, die für "${escAttr(safeQ)}" rekrutieren, gehören ${topCompanies}. ` : ''}${hasLocations ? `Häufige Standorte sind ${topLocations}: Pendelzeit und Grenzübergang (Brogeda, Stabio, Ponte Tresa) sollten in die Wahl einer Stelle gegenüber einer anderen einfliessen. ` : ''}${buildOmitCommuteParagraph(locale, scope === 'ticino' ? 'Ticino' : 'Svizzera')}`;
    const valueProp = `Prüfen Sie vor der Bewerbung die Quelle und den Arbeitsort. Für einen Vergleich des Bruttolohns in CHF mit einer persönlichen Netto-Schätzung nutzen Sie den Rechner von Frontaliere Ticino.`;
    return `<p class="s-clIDbe">${intro}</p>\n<p class="s-clIDbe">${context}</p>\n<p class="s-clIDbe">${valueProp}</p>`;
  }
  const regIn = scope === 'svizzera' ? 'en Suisse' : 'au Tessin';
  const intro = angle === 0
    ? `Cette page rassemble les offres actives ${regIn} liées à la recherche <strong>"${escAttr(safeQ)}"</strong> : les ${matchCount} annonces ci-dessous sont filtrées depuis notre index de postes ouverts et triées par date de publication, des plus récentes aux plus anciennes.`
    : angle === 1
    ? `Vous cherchez <strong>"${escAttr(safeQ)}"</strong> ${regIn}. Nous avons indexé ${matchCount} postes actifs correspondant à cette requête, recueillis notamment sur les sites et les pages carrières des employeurs.`
    : `Les ${matchCount} annonces regroupées sur cette page répondent à la recherche <strong>"${escAttr(safeQ)}"</strong> : vérifiez à la source les consignes et le délai de candidature.`;
  const context = `${hasCompanies ? `Les employeurs qui recrutent pour "${escAttr(safeQ)}" incluent ${topCompanies}. ` : ''}${hasLocations ? `Les localités récurrentes sont ${topLocations} : prenez en compte le temps de trajet et le type de passage frontalier (Brogeda, Stabio, Ponte Tresa) avant de choisir une opportunité plutôt qu\'une autre. ` : ''}${buildOmitCommuteParagraph(locale, scope === 'ticino' ? 'Ticino' : 'Svizzera')}`;
  const valueProp = `Avant de postuler, vérifiez la source et le lieu de travail. Pour comparer le brut en CHF à une estimation du net dans votre situation, utilisez le calculateur Frontaliere Ticino.`;
  return `<p class="s-clIDbe">${intro}</p>\n<p class="s-clIDbe">${context}</p>\n<p class="s-clIDbe">${valueProp}</p>`;
}

/**
 * Stable, fast non-cryptographic hash. Used to vary the opening-angle
 * choice across queries without introducing nondeterminism. djb2.
 */
function stableHash(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h) ^ s.charCodeAt(i);
  return Math.abs(h | 0);
}

/**
 * Generate FAQPage JSON-LD for the same FAQ block emitted by
 * `renderJobBoardCommuterContext`.
 *
 * Surfaces 4 Q&A pairs to Google's FAQ rich result.
 *
 * Callers that also emit AI-enriched FAQs on the same page MUST instead use
 * `buildJobBoardCommuterFaqItems` and merge the entries into a single
 * `FAQPage`; multiple `FAQPage` blocks on one page are flagged by GSC as
 * "Campo duplicato 'FAQPage'".
 */
export function buildJobBoardCommuterFaqLd(opts: JobBoardCommuterContextOpts): string {
  const { locale } = opts;
  const items = buildJobBoardCommuterFaqItems(opts);
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: items,
  });
}

/**
 * Return the `mainEntity` array (Question + Answer Schema.org objects) for
 * the commuter-context FAQ block. Use this when the host page emits another
 * source of FAQs (e.g. AI enrichment) and needs to merge them into a single
 * `FAQPage` JSON-LD script to avoid GSC duplicate-FAQPage warnings.
 *
 * Memoised by (locale | location | sectorOrType). Pure function of the
 * 3-tuple — same cardinality as renderJobBoardCommuterContext (≈ 7-10k
 * unique keys across cathedral cantons × cities × sectors). Called ~102k
 * times from relatedSearchClustersPlugin + tens of thousands more from
 * jobsSeoPagesPlugin editorial emitters. Cap 30000 matches the sibling
 * renderJobBoardCommuterContext cache (fail-loud on cardinality blowup,
 * not a silent leak). Per-entry footprint ≈ 4 × ~200 B = ~1 KB so peak
 * heap headroom is ~30 MB — well under the CI 7 GB ceiling. The returned
 * array is reused (not deep-cloned) — callers MUST treat the result as
 * immutable. Today the only consumers are `JSON.stringify(...)` so the
 * shared-reference is safe.
 */
type FaqItem = {
  '@type': 'Question';
  name: string;
  acceptedAnswer: { '@type': 'Answer'; text: string };
};
const FAQ_ITEMS_CACHE = new Map<string, ReadonlyArray<FaqItem>>();
const FAQ_ITEMS_CACHE_MAX = 30000;

function faqItemsCacheKey(opts: JobBoardCommuterContextOpts): string {
  // The region flag is derived from (location, cantonDisplay) and changes the
  // emitted question wording, so it must be part of the key.
  return `${opts.locale}\x00${opts.location}\x00${opts.sectorOrType ?? ''}\x00${isRegionLocation(opts.location, opts.cantonDisplay) ? '1' : '0'}\x00${opts.cantonDisplay ?? ''}`;
}

export function buildJobBoardCommuterFaqItems(opts: JobBoardCommuterContextOpts): ReadonlyArray<FaqItem> {
  const cacheKey = faqItemsCacheKey(opts);
  const cached = FAQ_ITEMS_CACHE.get(cacheKey);
  if (cached !== undefined) return cached;
  if (FAQ_ITEMS_CACHE.size >= FAQ_ITEMS_CACHE_MAX) {
    throw new Error(
      `buildJobBoardCommuterFaqItems memo cache exceeded maxSize=${FAQ_ITEMS_CACHE_MAX}. ` +
      `Last key: ${JSON.stringify({ locale: opts.locale, location: opts.location, sectorOrType: opts.sectorOrType ?? null })}. ` +
      `Either raise the cap (if cardinality is genuinely bounded) or remove the offending ` +
      `per-page parameter from opts so the cache key space stays bounded.`,
    );
  }

  const { locale, location, sectorOrType = null } = opts;
  const faq = buildCantonAwareFaq(locale, location, sectorOrType, isRegionLocation(location, opts.cantonDisplay), isSwitzerlandLocation(location), opts.cantonDisplay);
  const items: ReadonlyArray<FaqItem> = faq
    .filter((f) => f.q && f.q.trim() && f.a && f.a.trim())
    .map((f) => ({
      '@type': 'Question' as const,
      name: f.q.trim(),
      acceptedAnswer: {
        '@type': 'Answer' as const,
        text: f.a.replace(/<[^>]+>/g, '').trim(),
      },
    }));
  FAQ_ITEMS_CACHE.set(cacheKey, items);
  return items;
}
