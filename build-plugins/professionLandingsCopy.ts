/**
 * Editorial copy for the 10 profession landings × 4 locales (AE-3).
 *
 * Design notes
 * ------------
 * Unlike the 3-page nursingLandingsCopy (hand-written, 1.2k+ words each),
 * AE-3 ships 40 pages — writing 40 unique long-form essays is both
 * wasteful and slower to review. Instead each locale has:
 *
 *   1. A profession-specific "sections" template (SECTION_BLOCKS_<LOC>) that
 *      composes 7 H2 sections from the PROFESSION_FACTS snapshot + a few
 *      profession-specific IT strings (titoloRuolo, descrizioneMestiere,
 *      requisitiChiave). Each page renders 600-750 IT words / 420-520
 *      other locales while staying factually correct.
 *   2. Inline `[fonte: <Authority>](<url>)` citations on every regulated
 *      claim — MEBEKO/SRK for healthcare, SEFRI/SECO/L-GAV for trades,
 *      ESTI for electricians, USTRA for drivers. Sources come from
 *      PROFESSION_FACTS and data/seo/{mebeko,sefri}-equivalence.json.
 *   3. 4 FAQ entries per locale answering the top PAA questions
 *      (requisiti, stipendio, permesso, concorsi, lingue, orari, tasse).
 *
 * FAQ answers are profession-keyed so the FAQ uniqueness gate passes
 * sitewide (no collision with nursing / career / hub FAQs).
 *
 * Source authority: the helper strings below deliberately mirror the
 * phrasing used by MEBEKO, SEFRI and SECO publications so the content
 * stays verifiable by a reader who clicks through to the cited URL.
 */

import type { ProfessionLocale, ProfessionId } from './professionLandingsData';
import type { ProfessionEmployerEvidence } from './professionJobsAggregate';
import { PROFESSION_FACTS } from './professionLandingsData';
import { PROFESSION_FLOOR_GRACE_DAYS } from './shared/professionJobsFloor';
import { professionReferences } from './shared/professionReferences';
import { professionSalarySource } from './shared/professionSalarySource';
import { frenchOf, withEnglishArticle, withoutFinalStop } from './shared/roleGrammar';

/**
 * Build-time "month year" freshness label in the page language (e.g. it:
 * "giugno 2026", en: "June 2026"). Replaces the previously hardcoded
 * "aprile 2026" claim so the copy can never go stale between deploys.
 */
function buildMonthYearLabel(locale: ProfessionLocale): string {
  const intlLocale = { it: 'it-CH', en: 'en-CH', de: 'de-CH', fr: 'fr-CH' }[locale];
  return new Intl.DateTimeFormat(intlLocale, {
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/Zurich',
  }).format(new Date());
}

export interface ProfessionLandingSection {
  title: string;
  paragraphs: string[];
}

export interface ProfessionLandingFaq {
  question: string;
  answer: string;
}

const EMPLOYER_EVIDENCE_COPY = {
  it: {
    active: 'Annunci attivi',
    expired: (days: number) => `Annunci scaduti negli ultimi ${days} giorni`,
    missingCity: 'località non indicata nell’annuncio',
    empty: 'Non risultano nomi verificabili tra gli annunci attivi e i record di archivio disponibili.',
    context: 'I datori e le località mostrate qui provengono dalle schede degli annunci ticinesi; le offerte scadute sono indicate a parte.',
  },
  en: {
    active: 'Active listings',
    expired: (days: number) => `Listings expired in the last ${days} days`,
    missingCity: 'location not stated in the listing',
    empty: 'No employer names could be verified in the active listings or available archive records.',
    context: 'The employers and locations shown here come from Ticino listing records; expired listings are labelled separately.',
  },
  de: {
    active: 'Aktive Anzeigen',
    expired: (days: number) => `In den letzten ${days} Tagen abgelaufene Anzeigen`,
    missingCity: 'Ort in der Anzeige nicht angegeben',
    empty: 'In den aktiven Anzeigen und verfügbaren Archivdaten sind keine Arbeitgebernamen verifizierbar.',
    context: 'Arbeitgeber und Orte stammen aus Tessiner Stellenanzeigen; abgelaufene Anzeigen sind separat gekennzeichnet.',
  },
  fr: {
    active: 'Annonces actives',
    expired: (days: number) => `Annonces expirées au cours des ${days} derniers jours`,
    missingCity: 'lieu non indiqué dans l’annonce',
    empty: 'Aucun employeur n’a pu être vérifié dans les annonces actives ou les archives disponibles.',
    context: 'Les employeurs et les lieux indiqués proviennent d’annonces tessinoises ; les annonces expirées sont signalées à part.',
  },
} satisfies Record<ProfessionLocale, {
  active: string;
  expired: (days: number) => string;
  missingCity: string;
  empty: string;
  context: string;
}>;

export function formatProfessionEmployerEvidence(
  locale: ProfessionLocale,
  evidence: readonly ProfessionEmployerEvidence[],
): string {
  const copy = EMPLOYER_EVIDENCE_COPY[locale];
  if (evidence.length === 0) return copy.empty;
  const render = (row: ProfessionEmployerEvidence) => `${row.name} (${row.city ?? copy.missingCity})`;
  const active = evidence.filter((row) => row.source === 'active').map(render);
  const expired = evidence.filter((row) => row.source === 'recently-expired').map(render);
  return [
    active.length ? `${copy.active}: ${active.join(', ')}.` : '',
    expired.length ? `${copy.expired(PROFESSION_FLOOR_GRACE_DAYS)}: ${expired.join(', ')}.` : '',
  ].filter(Boolean).join(' ');
}

export function professionEmployerEvidenceStatus(
  locale: ProfessionLocale,
  source: ProfessionEmployerEvidence['source'],
): string {
  const copy = EMPLOYER_EVIDENCE_COPY[locale];
  return source === 'active' ? copy.active : copy.expired(PROFESSION_FLOOR_GRACE_DAYS);
}

export function professionEmployerMissingCity(locale: ProfessionLocale): string {
  return EMPLOYER_EVIDENCE_COPY[locale].missingCity;
}

export function professionEmployerEvidenceContext(locale: ProfessionLocale): string {
  return EMPLOYER_EVIDENCE_COPY[locale].context;
}

export interface ProfessionLandingCopy {
  title: string;
  description: string;
  h1: string;
  lede: string;
  /** Template B dense lede: numeric facts in 1 line (used above the fold). */
  denseLede: string;
  salaryMedianChf: number;
  salaryYear: number;
  salarySectorLabel: string;
  salaryLimited: boolean;
  salarySourceUrl: string;
  updatedLabel: string;
  breadcrumbHome: string;
  breadcrumbJobs: string;
  ctaJobs: string;
  ctaSimulator: string;
  relatedLabel: string;
  faqTitle: string;
  sectionHeadings: {
    context: string;
    recognition: string;
    ccl: string;
    salary: string;
    employers: string;
    permits: string;
    application: string;
  };
  tableHeadings: {
    employer: string;
    city: string;
    status: string;
    typicalRoles: string;
    salaryLabel: string;
  };
  employersTableTitle: string;
  /** Framing line under the curated employers table — clarifies it lists
   * historical sector employers, not necessarily companies hiring today. */
  employersTableNote: string;
  sourcesLabel: string;
  // ── Template B labels (mostly static per locale) ─────────────────────────
  eyebrow: string;
  statTileLiveLabel: string;
  statTileSalaryLabel: string;
  statTileFreshLabel: string;
  statSalaryValue: string;
  statFreshValue: string;
  statLiveValue: string;
  primaryCtaLabel: string;
  featuredJobsTitle: string;
  featuredJobsCtaAllLabel: string;
  featuredJobsEmpty: string;
  employerGridTitle: string;
  approfondisciHeading: string;
  formatJobPosted: (daysAgo: number) => string;
  formatJobSalary: (min: number | null, max: number | null) => string;
}

// ─────────────────────────────────────────────────────────────────
// Per-profession keyword strings (one per id, per locale).
// Used to interpolate the H1 / lede / contextual sentences.
// ─────────────────────────────────────────────────────────────────

interface ProfessionStrings {
  /** Nominative noun — "infermiere", "Krankenpfleger", "infirmier". */
  role: string;
  /** Short descriptor for the lede — "il lavoro da infermiere in Ticino". */
  descriptor: string;
  /** Short mestiere summary — 1-2 sentences about the role. */
  roleSummary: string;
  /** Key requisite / formazione string. */
  requisiti: string;
  /** Typical tasks for the employment context. */
  typicalTasks: string;
}

const IT_PROFESSION_STRINGS: Record<ProfessionId, ProfessionStrings> = {
  infermiere: {
    role: 'infermiere',
    descriptor: 'il lavoro da infermiere/a in Ticino',
    roleSummary:
      'Il ruolo di infermiere in Svizzera è strutturato attorno alla formazione Bachelor SUP (HF o universitaria), con autonomia clinica maggiore rispetto all\'Italia e un ricorso diffuso alla cartella clinica elettronica. In Ticino, l\'italiano è la lingua di lavoro.',
    requisiti:
      'Laurea triennale italiana in Infermieristica (L/SNT1), riconoscimento SRK, iscrizione all\'albo cantonale quando richiesta, conoscenza degli standard svizzeri di documentazione clinica.',
    typicalTasks:
      'Assistenza diretta al paziente, somministrazione terapie, gestione accessi venosi, documentazione cartella clinica, collaborazione interdisciplinare, supervisione di studenti e apprendisti in stage.',
  },
  operaio: {
    role: 'operaio',
    descriptor: 'il lavoro da operaio in Ticino',
    roleSummary:
      'Gli operai industriali in Ticino operano prevalentemente in tre comparti: metallurgia (lavorazione metalli, componentistica), chimica (Lonza, Siegfried, Bachem) e alimentare. Non è richiesto alcun titolo specifico.',
    requisiti:
      'Scuola dell\'obbligo + eventuale qualifica professionale IeFP. Nessun riconoscimento SEFRI necessario per l\'assunzione.',
    typicalTasks:
      'Operazioni di linea di produzione, controllo qualità, manutenzione di primo livello, logistica interna, imballaggio, attenzione alle procedure di sicurezza SUVA.',
  },
  impiegato: {
    role: 'impiegato',
    descriptor: 'il lavoro da impiegato/a amministrativo in Ticino',
    roleSummary:
      'Le posizioni da impiegato in Ticino coprono funzioni amministrative, contabili, front-office bancario, commerciale e customer-service. La formazione KV svizzera è lo standard locale, ma il diploma italiano ITC è ampiamente accettato.',
    requisiti:
      'Diploma ITC o ragioneria; lingua italiana madrelingua, tedesco o francese apprezzati; dimestichezza con strumenti informatici (Office, ERP, CRM).',
    typicalTasks:
      'Gestione pratiche, registrazioni contabili, relazione con clienti e fornitori, supporto vendita, reporting, coordinamento appuntamenti, compliance con normative bancarie / assicurative.',
  },
  ingegnere: {
    role: 'ingegnere',
    descriptor: 'il lavoro da ingegnere in Ticino',
    roleSummary:
      'Gli ingegneri in Ticino sono distribuiti fra studi tecnici (Lombardi Group, Pini Swiss), aziende manifatturiere (ABB, AGIE, Hamilton) e fintech (Tether, Lugano crypto-valley). Domanda crescente per ingegneri gestionali, elettronici e informatici.',
    requisiti:
      'Laurea magistrale in ingegneria; inglese tecnico; iscrizione REG (A per ETH/SUP, B per diploma italiano riconosciuto) consigliata per libera professione o firma di progetti edili.',
    typicalTasks:
      'Progettazione, calcolo strutturale, redazione di capitolati, direzione lavori, sviluppo software embedded o enterprise, gestione della sicurezza funzionale, coordinamento di squadre multidisciplinari.',
  },
  educatore: {
    role: 'educatore',
    descriptor: 'il lavoro da educatore sociale in Ticino',
    roleSummary:
      'Gli educatori sociali in Ticino possono lavorare in strutture per minori, comunità, centri diurni e servizi di prossimità. La disciplina del titolo dipende dal tipo di attività e di struttura; anche l’inquadramento contrattuale va verificato sul campo di applicazione del datore.',
    requisiti:
      'Per la candidatura documenta titolo, contenuti della formazione ed esperienza pratica; verifica se la mansione e la struttura richiedono un riconoscimento specifico e quali conoscenze cantonali sono pertinenti.',
    typicalTasks:
      'Accompagnamento educativo individualizzato, redazione di progetti educativi, coordinamento con famiglie e rete sanitaria, gestione di gruppi terapeutici, supporto al reinserimento sociale.',
  },
  autista: {
    role: 'autista',
    descriptor: 'il lavoro da autista professionale in Ticino',
    roleSummary:
      'Le mansioni da autista in Ticino possono riguardare trasporto merci (C/CE), autobus (D), trasporto turistico e navette. Patente, attestato di capacità e contratto collettivo dipendono dalla categoria del veicolo, dal trasporto e dal campo di applicazione del datore.',
    requisiti:
      'Patente valida per la categoria del veicolo; per trasporti di merci C/C1 o di persone D/D1 verifica il certificato di capacità previsto dall’OAut. La conversione della patente si valuta separatamente in base a domicilio, categoria e veicolo.',
    typicalTasks:
      'Consegne quotidiane tra Italia e Svizzera, rispetto dei tempi di guida Regolamento (CE) 561/2006, uso del tachigrafo digitale, carico e scarico merci, manutenzione ordinaria del veicolo.',
  },
  muratore: {
    role: 'muratore',
    descriptor: 'il lavoro da muratore edile in Ticino',
    roleSummary:
      'Il lavoro da muratore edile può rientrare nel campo d’applicazione del CNM dell’edilizia e del genio civile. La copertura dipende dall’attività principale dell’impresa e dal ruolo svolto; il contratto e le eccezioni vanno verificati per il caso concreto.',
    requisiti:
      'Documenta qualifica o esperienza edile, formazione sulla sicurezza e gli eventuali attestati richiesti per attrezzature o mansioni specifiche; verifica separatamente se il ruolo richiede un riconoscimento o un’autorizzazione.',
    typicalTasks:
      'Esecuzione di opere in calcestruzzo armato, muratura portante, intonaci, posa di elementi prefabbricati, gestione del cantiere secondo standard svizzeri, controllo qualità post-getto.',
  },
  cuoco: {
    role: 'cuoco',
    descriptor: 'il lavoro da cuoco in Ticino',
    roleSummary:
      'La ristorazione ticinese comprende alberghi 4-5 stelle (Ascona, Lugano), ristoranti tradizionali, mense ospedaliere e catering aziendale. L-GAV regola salari minimi e orari in tutto il settore.',
    requisiti:
      'Qualifica IeFP alberghiera o diploma IPSSAR, conoscenza HACCP, lingua italiana (tedesco apprezzato in alberghi del Grigioni italiano), esperienza in brigata strutturata.',
    typicalTasks:
      'Preparazione dei piatti secondo il menù, rispetto della catena del freddo, gestione ordini magazzino cucina, formazione di commis e apprendisti, coordinamento con la sala.',
  },
  cameriere: {
    role: 'cameriere',
    descriptor: 'il lavoro da cameriere di sala in Ticino',
    roleSummary:
      'Il servizio di sala in Ticino è coperto dal CCL L-GAV e richiede solo formazione di base. Alta stagionalità estiva (Ascona, Locarno, Lugano) e rotazione costante con contratti flessibili.',
    requisiti:
      'Nessuna qualifica obbligatoria; conoscenza dell\'italiano e preferibilmente del tedesco; abilità comunicative, standing curato, flessibilità oraria su turni spezzati.',
    typicalTasks:
      'Accoglienza cliente, presentazione del menù, gestione ordini, servizio ai tavoli, conoscenza di vini e abbinamenti, chiusura del conto, pulizia della sala e delle attrezzature.',
  },
  elettricista: {
    role: 'elettricista',
    descriptor: 'il lavoro da elettricista installatore in Ticino',
    roleSummary:
      'Nel settore elettrico il requisito dipende dall’attività concreta: alcuni lavori d’installazione e controllo soggetti all’OIBT richiedono una specifica autorizzazione ESTI. Il titolo professionale generico non basta da solo a stabilire quale autorizzazione o riconoscimento serva.',
    requisiti:
      'Documenta formazione ed esperienza elettrotecnica; confronta le mansioni dell’offerta con i requisiti OIBT e verifica con ESTI se occorrono riconoscimento di equivalenza o autorizzazione per quella specifica attività.',
    typicalTasks:
      'Posa di canaline e cavi, realizzazione di quadri elettrici, test di isolamento, diagnostica guasti, messa in servizio di impianti domotici, compilazione della documentazione ESTI.',
  },
  psicologo: {
    role: 'psicologo',
    descriptor: 'il lavoro da psicologo in Ticino',
    roleSummary:
      'In Svizzera il titolo di psicologo è protetto dalla LPPsi e la psicoterapia richiede un perfezionamento riconosciuto più l\'autorizzazione cantonale. In Ticino i principali datori sono l\'Organizzazione Sociopsichiatrica Cantonale, le cliniche private e gli studi associati.',
    requisiti:
      'Laurea magistrale in Psicologia (LM-51), riconoscimento PsyCo (Commissione delle professioni psicologiche, UFSP); per esercitare la psicoterapia servono il titolo federale di perfezionamento e l\'autorizzazione cantonale.',
    typicalTasks:
      'Colloqui clinici, diagnostica e testistica psicologica, psicoterapia sotto supervisione, relazioni per enti e assicurazioni, lavoro in équipe multidisciplinare, progetti di prevenzione.',
  },
  fisioterapista: {
    role: 'fisioterapista',
    descriptor: 'il lavoro da fisioterapista in Ticino',
    roleSummary:
      'La fisioterapia è una professione sanitaria regolamentata dalla LPSan: il diploma italiano va riconosciuto dalla CRS prima dell\'assunzione stabile. La domanda ticinese è trainata da EOC, cliniche riabilitative e studi privati convenzionati.',
    requisiti:
      'Laurea triennale in Fisioterapia (L/SNT2), riconoscimento CRS (Croce Rossa Svizzera), autorizzazione cantonale per l\'esercizio indipendente, registrazione NAREG; il tedesco amplia le opportunità fuori Ticino.',
    typicalTasks:
      'Valutazione funzionale, terapia manuale e strumentale, riabilitazione post-operatoria e sportiva, ginnastica terapeutica di gruppo, documentazione clinica, coordinamento con medici prescrittori.',
  },
  logopedista: {
    role: 'logopedista',
    descriptor: 'il lavoro da logopedista in Ticino',
    roleSummary:
      'In Svizzera la logopedia si esercita in ambito scolastico e clinico; il riconoscimento dei diplomi esteri passa dalla CDPE/EDK. L\'italiano madrelingua è un vantaggio concreto nei servizi scolastici e nei reparti di neuroriabilitazione ticinesi.',
    requisiti:
      'Laurea in Logopedia (L/SNT2), riconoscimento CDPE/EDK del diploma estero, esperienza pediatrica apprezzata per i servizi scolastici, conoscenza dei percorsi cantonali di sostegno.',
    typicalTasks:
      'Valutazione dei disturbi del linguaggio e della deglutizione, terapia individuale a bambini e adulti, consulenza a docenti e famiglie, documentazione, collaborazione con ORL e servizi scolastici.',
  },
  farmacista: {
    role: 'farmacista',
    descriptor: 'il lavoro da farmacista in Ticino',
    roleSummary:
      'Il farmacista è una professione medica universitaria secondo la LPMed: il diploma va riconosciuto dalla MEBEKO. In Ticino si lavora in farmacia pubblica, farmacia ospedaliera EOC e industria; la responsabilità di una farmacia richiede il diploma federale riconosciuto.',
    requisiti:
      'Laurea magistrale in Farmacia o CTF, riconoscimento MEBEKO, iscrizione al registro delle professioni mediche (MedReg); per la gerenza serve inoltre l\'autorizzazione cantonale.',
    typicalTasks:
      'Validazione e dispensazione delle ricette, consulenza al paziente, preparazioni galeniche, gestione di scorte e stupefacenti, vaccinazioni in farmacia, farmacovigilanza.',
  },
  ostetrica: {
    role: 'ostetrica',
    descriptor: 'il lavoro da ostetrica in Ticino',
    roleSummary:
      'L\'ostetricia rientra nella procedura armonizzata della direttiva UE 2005/36/CE: il riconoscimento CRS è tra i più rapidi delle professioni sanitarie. In Ticino i punti nascita EOC concentrano la domanda, con reperibilità e turni notturni retribuiti secondo CCL.',
    requisiti:
      'Laurea in Ostetricia (L/SNT1), riconoscimento CRS con procedura armonizzata UE, registrazione NAREG, autorizzazione cantonale per la libera professione.',
    typicalTasks:
      'Assistenza a gravidanza, parto e puerperio, monitoraggio CTG, sostegno all\'allattamento, corsi preparto, documentazione clinica, reperibilità in sala parto.',
  },
  'assistente-dentale': {
    role: 'assistente dentale',
    descriptor: 'il lavoro da assistente dentale in Ticino',
    roleSummary:
      'La professione non è regolamentata a livello federale: gli studi ticinesi assumono anche con qualifica italiana ASO, mentre il riconoscimento SEFRI del titolo AFC resta facoltativo ma apprezzato. Le raccomandazioni salariali SSO fanno da riferimento di settore.',
    requisiti:
      'Qualifica di assistente alla poltrona (ASO) o equivalente, radioprotezione secondo le norme svizzere per le radiografie endorali, riconoscimento SEFRI facoltativo del titolo.',
    typicalTasks:
      'Assistenza alla poltrona a quattro mani, preparazione e sterilizzazione dello strumentario, radiografie endorali, gestione agenda e richiami, amministrazione e fatturazione, igiene dello studio.',
  },
  'tecnico-radiologia': {
    role: 'tecnico di radiologia medica',
    descriptor: 'il lavoro da tecnico di radiologia (TRM) in Ticino',
    roleSummary:
      'Il TRM è una professione sanitaria regolamentata: il diploma italiano va riconosciuto dalla CRS e la radioprotezione segue l\'ORaP svizzera. EOC e cliniche private ticinesi assumono su convenzionale, TAC, risonanza e radioterapia.',
    requisiti:
      'Laurea in Tecniche di Radiologia Medica per Immagini e Radioterapia (L/SNT3), riconoscimento CRS, formazione in radioprotezione secondo ORaP, registrazione NAREG.',
    typicalTasks:
      'Esami radiologici convenzionali, TAC e risonanza magnetica, trattamenti di radioterapia, gestione delle dosi e radioprotezione del paziente, controllo qualità delle apparecchiature.',
  },
  oss: {
    role: 'operatore socio sanitario',
    descriptor: 'il lavoro da OSS in Ticino',
    roleSummary:
      'L\'equivalente svizzero dell\'OSS è l\'operatore sociosanitario AFC (FaGe nella Svizzera tedesca); il riconoscimento del titolo italiano passa dalla CRS. Case per anziani, EOC e spitex ticinesi assumono con continuità, con salari regolati da CCL EOC e ROCA.',
    requisiti:
      'Qualifica OSS italiana e riconoscimento CRS, il cui esito dipende dal confronto tra le formazioni. Senza riconoscimento si può essere assunti in funzioni ausiliarie, con la relativa retribuzione.',
    typicalTasks:
      'Cure di base e igiene, mobilizzazione, rilevazione dei parametri vitali, supporto nelle attività quotidiane, documentazione delle cure, collaborazione con il personale infermieristico.',
  },
  'ottico-optometrista': {
    role: 'ottico optometrista',
    descriptor: 'il lavoro da ottico e optometrista in Ticino',
    roleSummary:
      'L\'optometrista è professione sanitaria LPSan (riconoscimento CRS), mentre l\'ottico AFC passa dal riconoscimento SEFRI. In Ticino assumono le catene (Fielmann, Visilab, McOptic) e le ottiche indipendenti; la refrazione autonoma richiede il titolo di optometrista riconosciuto.',
    requisiti:
      'Diploma di ottico o laurea in Ottica e Optometria; riconoscimento CRS per l\'optometrista (LPSan) o SEFRI per l\'ottico AFC; italiano indispensabile, tedesco utile nelle catene.',
    typicalTasks:
      'Refrazione ed esame visivo, adattamento di lenti a contatto, consulenza su montature e lenti, vendita assistita, piccole riparazioni e manutenzione, gestione dell\'officina.',
  },
  contabile: {
    role: 'contabile',
    descriptor: 'il lavoro da contabile in Ticino',
    roleSummary:
      'La contabilità non è una professione regolamentata: il diploma italiano di ragioneria o la laurea in economia sono spendibili subito. Fiduciarie, multinazionali e PMI ticinesi cercano profili con IVA svizzera, salari e Swiss GAAP RPC.',
    requisiti:
      'Diploma di ragioneria o laurea in economia; conoscenza di IVA svizzera, certificato di salario e assicurazioni sociali (AVS/LPP); l\'attestato federale di specialista in finanza e contabilità è il titolo di riferimento svizzero.',
    typicalTasks:
      'Contabilità generale e clienti/fornitori, chiusure mensili e annuali, dichiarazioni IVA, gestione salari e assicurazioni sociali, riconciliazioni bancarie, reporting alla direzione.',
  },
  'assistente-sociale': {
    role: 'assistente sociale',
    descriptor: 'il lavoro da assistente sociale in Ticino',
    roleSummary:
      'Il lavoro sociale in Svizzera non è regolamentato a livello federale: il riconoscimento SEFRI del titolo SUP è facoltativo ma spesso richiesto dagli enti pubblici. In Ticino assumono servizi sociali comunali e cantonali, istituti e fondazioni del settore socio-educativo.',
    requisiti:
      'Laurea in Servizio Sociale (L-39/LM-87), riconoscimento SEFRI facoltativo del titolo SUP, conoscenza della LAS e della rete dei servizi ticinesi apprezzata.',
    typicalTasks:
      'Presa a carico di utenti e famiglie, valutazioni sociali, progetti d\'intervento, coordinamento con servizi cantonali e comunali, gestione di curatele, documentazione.',
  },
  macellaio: {
    role: 'macellaio',
    descriptor: 'il lavoro da macellaio in Ticino',
    roleSummary:
      'La grande distribuzione (Coop, Migros) e l\'industria della carne assumono macellai con costanza; il CCL per l\'industria svizzera della carne ha obbligatorietà generale e fissa i minimi salariali. Il riconoscimento SEFRI verso l\'AFC di macellaio-salumiere è facoltativo.',
    requisiti:
      'Qualifica IeFP di settore o esperienza equivalente in macelleria o industria della carne, igiene HACCP secondo la legislazione svizzera sulle derrate alimentari, riconoscimento SEFRI facoltativo.',
    typicalTasks:
      'Disosso e sezionamento, preparazione del banco, produzione di salumeria, confezionamento, rispetto della catena del freddo e HACCP, consulenza alla clientela.',
  },
  saldatore: {
    role: 'saldatore',
    descriptor: 'il lavoro da saldatore in Ticino',
    roleSummary:
      'La saldatura non richiede riconoscimenti di titolo: contano le certificazioni EN ISO 9606 in corso di validità, richieste da officine e carpenterie per ogni procedimento. I salari seguono i CCL dell\'industria MEM e della metalcostruzione.',
    requisiti:
      'Certificazioni di saldatura EN ISO 9606 valide (TIG/MIG/MAG/elettrodo), lettura del disegno tecnico, esperienza su acciaio, inox o alluminio; nessun riconoscimento obbligatorio del titolo.',
    typicalTasks:
      'Saldatura TIG/MIG/MAG su acciaio, inox e alluminio, preparazione dei giunti, controllo qualità visivo e dimensionale, manutenzione degli impianti, lavoro su commessa in officina o in cantiere.',
  },
  architetto: {
    role: 'architetto',
    descriptor: 'il lavoro da architetto in Ticino',
    roleSummary:
      'Per firmare progetti in Ticino serve l\'iscrizione all\'OTIA (o al registro REG A/B): è il passaggio chiave per i frontalieri del settore. Gli studi ticinesi e i general contractor cercano profili con esperienza di direzione lavori e norme SIA.',
    requisiti:
      'Laurea magistrale in Architettura con abilitazione, iscrizione OTIA per l\'esercizio in Ticino o registro REG, conoscenza delle norme SIA e delle procedure edilizie cantonali.',
    typicalTasks:
      'Progettazione preliminare e definitiva, domande di costruzione, direzione lavori, computi e capitolati secondo SIA, coordinamento degli specialisti, rilievi e sopralluoghi.',
  },
};

// Minimal profession strings for non-IT locales — shorter roleSummary/task
// lists keep EN/DE/FR bodies above 420 words after facts + tables are added.
const EN_PROFESSION_STRINGS: Record<ProfessionId, ProfessionStrings> = {
  infermiere: {
    role: 'nurse',
    descriptor: 'nursing work in Ticino',
    roleSummary:
      'Swiss nurses hold a Bachelor HF/SUP degree and enjoy clinical autonomy beyond what most Italian graduates experience. In Ticino the working language is Italian, and EOC plus several private clinics hire Italian graduates regularly.',
    requisiti:
      'Italian bachelor in Nursing (L/SNT1), Swiss Red Cross (SRK) recognition, cantonal register entry when requested by the canton.',
    typicalTasks:
      'Direct patient care, medication administration, IV management, electronic health record documentation, multidisciplinary handovers, supervision of trainees.',
  },
  operaio: {
    role: 'factory worker',
    descriptor: 'production-worker roles in Ticino',
    roleSummary:
      'Industrial workers in Ticino are concentrated in three sectors: metalworking, chemistry (Lonza, Siegfried) and food processing. No specific diploma is mandatory.',
    requisiti:
      'Compulsory schooling plus any IeFP vocational certificate. No SEFRI recognition required for hiring.',
    typicalTasks:
      'Production-line operations, first-level quality checks, basic maintenance, internal logistics, packaging, SUVA safety compliance.',
  },
  impiegato: {
    role: 'office clerk',
    descriptor: 'office clerk roles in Ticino',
    roleSummary:
      'Clerical positions in Ticino cover admin, bookkeeping, bank front office, customer service and sales support. The Swiss KV standard prevails but the Italian ITC diploma is widely accepted.',
    requisiti:
      'Italian ITC or ragioneria diploma; Italian mother-tongue, German/French appreciated; Office, ERP and CRM proficiency.',
    typicalTasks:
      'Administrative workflows, bookkeeping entries, client and supplier relations, sales support, reporting, compliance with banking / insurance rules.',
  },
  ingegnere: {
    role: 'engineer',
    descriptor: 'engineer roles in Ticino',
    roleSummary:
      'Engineers in Ticino split between technical design firms (Lombardi, Pini Swiss), manufacturing (ABB, AGIE, Hamilton) and fintech (Tether, Lugano crypto-valley). Demand is growing for industrial, electronics and software engineers.',
    requisiti:
      'Five-year Italian master in engineering; technical English; REG registration recommended for self-employment or civil-engineering project stamps.',
    typicalTasks:
      'Design work, structural calculations, tender drafting, site supervision, embedded or enterprise software development, functional safety management, multi-disciplinary team coordination.',
  },
  educatore: {
    role: 'social educator',
    descriptor: 'social-educator roles in Ticino',
    roleSummary:
      'Social educators in Ticino may work in youth institutions, communities, day centres and outreach services. Qualification rules depend on the activity and type of institution; contract coverage also depends on the employer’s scope.',
    requisiti:
      'For an application, document your qualification, course content and practical experience. Check whether the specific role and institution require recognition and which cantonal rules apply.',
    typicalTasks:
      'Individual educational mentoring, drafting personalized plans, liaison with families and healthcare network, group facilitation, reintegration support.',
  },
  autista: {
    role: 'driver',
    descriptor: 'professional-driver roles in Ticino',
    roleSummary:
      'Driver roles in Ticino may involve freight (C/CE), buses (D), tourist coaches and shuttles. Licence, capacity certificate and collective-agreement coverage depend on the vehicle category, type of transport and employer scope.',
    requisiti:
      'Hold a valid licence for the vehicle category. For goods transport in C/C1 or passenger transport in D/D1, check the capacity certificate required by OAut. Licence exchange is a separate question based on residence, category and vehicle.',
    typicalTasks:
      'Daily cross-border or domestic deliveries, compliance with Regulation (EC) 561/2006 driving hours, digital tachograph use, loading and unloading, basic vehicle upkeep.',
  },
  muratore: {
    role: 'mason',
    descriptor: 'mason roles in Ticino',
    roleSummary:
      'Masonry work may fall within the scope of the main-construction collective agreement (CNM). Coverage depends on the company’s main activity and the worker’s role; check the agreement and its exceptions for the specific case.',
    requisiti:
      'Document your construction qualification or experience, safety training and any certificates required for specific equipment or duties. Check separately whether the role requires recognition or a permit.',
    typicalTasks:
      'Reinforced concrete works, load-bearing masonry, plastering, prefabricated element placement, Swiss-standard site management, post-pour quality checks.',
  },
  cuoco: {
    role: 'cook',
    descriptor: 'cook roles in Ticino',
    roleSummary:
      'Ticino hospitality spans 4-5-star hotels (Ascona, Lugano), traditional restaurants, hospital catering and corporate canteens. L-GAV regulates minimum wages and hours across the sector.',
    requisiti:
      'Italian IeFP hospitality qualification or IPSSAR diploma, HACCP knowledge, Italian (German welcome for Italian-Grigioni hotels), structured-brigade experience.',
    typicalTasks:
      'Menu preparation, cold-chain compliance, kitchen-stock management, mentoring of commis and apprentices, coordination with the front-of-house team.',
  },
  cameriere: {
    role: 'waiter',
    descriptor: 'waiter roles in Ticino',
    roleSummary:
      'Front-of-house service in Ticino falls under the L-GAV agreement and requires only basic training. Strong summer seasonality in Ascona, Locarno and Lugano generates constant rotation.',
    requisiti:
      'No mandatory qualification; Italian proficiency, German preferred; strong communication, professional presentation, flexibility for split shifts.',
    typicalTasks:
      'Guest reception, menu presentation, order management, table service, wine pairings, bill closing, dining-room and equipment cleaning.',
  },
  elettricista: {
    role: 'electrician',
    descriptor: 'electrician roles in Ticino',
    roleSummary:
      'Electrical-sector requirements depend on the actual task: some installation and inspection work under the OIBT requires a specific ESTI authorisation. The generic job title alone does not determine which authorisation or recognition is needed.',
    requisiti:
      'Document your electrical training and experience; compare the vacancy duties with OIBT requirements and ask ESTI whether equivalence recognition or an authorisation is required for that activity.',
    typicalTasks:
      'Cable-tray and cable laying, switchboard assembly, insulation testing, fault diagnostics, smart-home commissioning, ESTI documentation compilation.',
  },
  psicologo: {
    role: 'psychologist',
    descriptor: 'psychologist roles in Ticino',
    roleSummary:
      'The psychologist title is protected under Swiss PsyA law; psychotherapy additionally requires a recognised postgraduate title plus cantonal authorisation. Main Ticino employers: cantonal psychiatry (OSC), private clinics and group practices.',
    requisiti:
      'Master\'s degree in Psychology, PsyCo recognition (Federal Psychology Professions Commission); psychotherapy practice requires the federal postgraduate title and cantonal licence.',
    typicalTasks:
      'Clinical interviews, psychological assessment and testing, supervised psychotherapy, reports for agencies and insurers, multidisciplinary teamwork, prevention projects.',
  },
  fisioterapista: {
    role: 'physiotherapist',
    descriptor: 'physiotherapist roles in Ticino',
    roleSummary:
      'Physiotherapy is a HealthPA-regulated profession: foreign diplomas need Swiss Red Cross (SRC) recognition before permanent hiring. Demand is driven by EOC hospitals, rehab clinics and private practices.',
    requisiti:
      'Physiotherapy degree, SRC recognition, cantonal authorisation for independent practice, NAREG registration; German widens options outside Ticino.',
    typicalTasks:
      'Functional assessment, manual and instrumental therapy, post-operative and sports rehabilitation, therapeutic group exercise, clinical documentation, coordination with prescribing physicians.',
  },
  logopedista: {
    role: 'speech therapist',
    descriptor: 'speech therapist roles in Ticino',
    roleSummary:
      'Speech therapy is practised in school and clinical settings; foreign diploma recognition goes through the EDK. Native Italian is a real advantage in Ticino school services and neuro-rehabilitation wards.',
    requisiti:
      'Speech therapy degree, EDK recognition of the foreign diploma, paediatric experience valued for school services.',
    typicalTasks:
      'Assessment of language and swallowing disorders, individual therapy for children and adults, counselling for teachers and families, documentation, collaboration with ENT and school services.',
  },
  farmacista: {
    role: 'pharmacist',
    descriptor: 'pharmacist roles in Ticino',
    roleSummary:
      'Pharmacist is a university medical profession under MedPA: diplomas are recognised by MEBEKO. Work spans retail pharmacies, EOC hospital pharmacy and industry; managing a pharmacy requires the recognised federal diploma.',
    requisiti:
      'Master\'s degree in Pharmacy, MEBEKO recognition, MedReg registration; pharmacy management additionally requires cantonal authorisation.',
    typicalTasks:
      'Prescription validation and dispensing, patient counselling, galenic preparations, stock and narcotics management, pharmacy vaccinations, pharmacovigilance.',
  },
  ostetrica: {
    role: 'midwife',
    descriptor: 'midwife roles in Ticino',
    roleSummary:
      'Midwifery falls under the harmonised EU 2005/36/EC procedure: SRC recognition is among the fastest for health professions. EOC birth centres concentrate demand, with on-call duty paid per collective agreement.',
    requisiti:
      'Midwifery degree, SRC recognition via the harmonised EU procedure, NAREG registration, cantonal authorisation for independent practice.',
    typicalTasks:
      'Care through pregnancy, birth and postpartum, CTG monitoring, breastfeeding support, antenatal classes, clinical documentation, delivery-room on-call shifts.',
  },
  'assistente-dentale': {
    role: 'dental assistant',
    descriptor: 'dental assistant roles in Ticino',
    roleSummary:
      'The profession is not federally regulated: Ticino practices also hire with foreign qualifications, while optional SEFRI recognition of the AFC title is appreciated. SSO salary recommendations set the sector benchmark.',
    requisiti:
      'Dental assistant qualification, radiation protection per Swiss rules for intraoral X-rays, optional SEFRI title recognition.',
    typicalTasks:
      'Four-handed chairside assistance, instrument preparation and sterilisation, intraoral X-rays, appointment and recall management, administration and billing, practice hygiene.',
  },
  'tecnico-radiologia': {
    role: 'radiographer',
    descriptor: 'radiographer (TRM) roles in Ticino',
    roleSummary:
      'The radiographer is a regulated health profession: foreign diplomas need SRC recognition and radiation protection follows the Swiss RPO. EOC and private clinics hire across conventional imaging, CT, MRI and radiotherapy.',
    requisiti:
      'Medical radiology technology degree, SRC recognition, radiation-protection training per Swiss RPO, NAREG registration.',
    typicalTasks:
      'Conventional radiology exams, CT and MRI, radiotherapy treatments, dose management and patient radiation protection, equipment quality control.',
  },
  oss: {
    role: 'healthcare assistant',
    descriptor: 'healthcare assistant (FaGe/OSS) roles in Ticino',
    roleSummary:
      'The Swiss equivalent is the healthcare assistant AFC (FaGe): foreign title recognition goes through the SRC. Nursing homes, EOC and Spitex hire steadily, with pay set by EOC and ROCA collective agreements.',
    requisiti:
      'Italian OSS qualification and Swiss Red Cross recognition, whose outcome depends on how the training compares. Without recognition you can be hired as an auxiliary, at auxiliary pay.',
    typicalTasks:
      'Basic care and hygiene, mobilisation, vital-signs monitoring, support with daily activities, care documentation, collaboration with nursing staff.',
  },
  'ottico-optometrista': {
    role: 'optician-optometrist',
    descriptor: 'optician and optometrist roles in Ticino',
    roleSummary:
      'The optometrist is a HealthPA profession (SRC recognition), while the optician AFC goes through SEFRI. Chains (Fielmann, Visilab, McOptic) and independent shops hire; autonomous refraction requires the recognised optometrist title.',
    requisiti:
      'Optician diploma or optometry degree; SRC recognition for optometrists or SEFRI for opticians; Italian essential, German useful in chains.',
    typicalTasks:
      'Refraction and eye exams, contact-lens fitting, frame and lens consulting, assisted sales, small repairs and maintenance, workshop management.',
  },
  contabile: {
    role: 'accountant',
    descriptor: 'accountant roles in Ticino',
    roleSummary:
      'Accounting is not a regulated profession: foreign diplomas are usable immediately. Fiduciaries, multinationals and Ticino SMEs look for Swiss VAT, payroll and Swiss GAAP RPC experience.',
    requisiti:
      'Accounting diploma or economics degree; Swiss VAT, salary certificates and social insurance (AVS/LPP) knowledge; the federal specialist diploma in finance and accounting is the Swiss reference title.',
    typicalTasks:
      'General and AR/AP accounting, monthly and annual closings, VAT returns, payroll and social insurance, bank reconciliations, management reporting.',
  },
  'assistente-sociale': {
    role: 'social worker',
    descriptor: 'social worker roles in Ticino',
    roleSummary:
      'Social work is not federally regulated: optional SEFRI recognition of the UAS title is often requested by public bodies. Municipal and cantonal social services, institutes and foundations hire in Ticino.',
    requisiti:
      'Social work degree, optional SEFRI recognition of the UAS title, knowledge of the Ticino service network valued.',
    typicalTasks:
      'Case management for clients and families, social assessments, intervention plans, coordination with cantonal and municipal services, guardianships, documentation.',
  },
  macellaio: {
    role: 'butcher',
    descriptor: 'butcher roles in Ticino',
    roleSummary:
      'Large retail (Coop, Migros) and the meat industry hire butchers steadily; the Swiss meat-industry collective agreement is generally binding and sets minimum wages. SEFRI recognition toward the butcher AFC is optional.',
    requisiti:
      'Vocational qualification or equivalent butchery/meat-industry experience, HACCP hygiene per Swiss food law, optional SEFRI recognition.',
    typicalTasks:
      'Deboning and cutting, counter preparation, charcuterie production, packaging, cold-chain and HACCP compliance, customer advice.',
  },
  saldatore: {
    role: 'welder',
    descriptor: 'welder roles in Ticino',
    roleSummary:
      'Welding requires no title recognition: valid EN ISO 9606 certifications per process are what workshops and steel-construction firms ask for. Pay follows the MEM-industry and metal-construction collective agreements.',
    requisiti:
      'Valid EN ISO 9606 welding certifications (TIG/MIG/MAG/electrode), technical-drawing literacy, experience on steel, stainless or aluminium.',
    typicalTasks:
      'TIG/MIG/MAG welding on steel, stainless and aluminium, joint preparation, visual and dimensional quality control, plant maintenance, job-order work in workshop or on site.',
  },
  architetto: {
    role: 'architect',
    descriptor: 'architect roles in Ticino',
    roleSummary:
      'Signing projects in Ticino requires OTIA registration (or REG A/B): the key step for cross-border professionals. Ticino firms and general contractors seek site-management experience and SIA standards.',
    requisiti:
      'Master\'s degree in Architecture with professional qualification, OTIA registration for Ticino practice or REG registry, knowledge of SIA standards and cantonal building procedures.',
    typicalTasks:
      'Preliminary and final design, building permit applications, site management, SIA bills of quantities, specialist coordination, surveys and site visits.',
  },
};

const DE_PROFESSION_STRINGS: Record<ProfessionId, ProfessionStrings> = {
  infermiere: {
    role: 'Krankenpfleger/-pflegerin',
    descriptor: 'Pflegeberufe im Tessin',
    roleSummary:
      'Schweizer Pflegefachpersonen verfügen über einen HF- oder SUP-Bachelor und arbeiten mit deutlich mehr klinischer Autonomie als in Italien. Im Tessin ist Italienisch die Arbeitssprache; EOC und mehrere Privatkliniken stellen laufend italienische Absolventen ein.',
    requisiti:
      'Italienisches Bachelor-Diplom in Pflege (L/SNT1), SRK-Anerkennung, kantonale Registereintragung falls verlangt.',
    typicalTasks:
      'Direkte Patientenpflege, Medikamentenabgabe, Venenzugänge, elektronische Dokumentation, interdisziplinäre Übergaben, Begleitung von Praktikanten.',
  },
  operaio: {
    role: 'Industriearbeiter',
    descriptor: 'Produktions-Jobs im Tessin',
    roleSummary:
      'Industriearbeiter im Tessin konzentrieren sich auf Metallverarbeitung, Chemie (Lonza, Siegfried) und Lebensmittel. Ein spezifisches Diplom ist nicht vorgeschrieben.',
    requisiti:
      'Pflichtschulabschluss plus optionale italienische IeFP-Qualifikation. Keine SEFRI-Anerkennung nötig.',
    typicalTasks:
      'Linienarbeit, Erstqualitätsprüfung, Erstwartung, interne Logistik, Verpackung, SUVA-Sicherheitsvorschriften.',
  },
  impiegato: {
    role: 'Sachbearbeiter',
    descriptor: 'Bürotätigkeiten im Tessin',
    roleSummary:
      'Kaufmännische Stellen im Tessin decken Admin, Buchhaltung, Bankfront, Kundenservice und Verkaufsunterstützung ab. Der Schweizer KV-Standard gilt, das italienische ITC-Diplom wird breit akzeptiert.',
    requisiti:
      'Italienisches ITC- oder Ragioneria-Diplom; Italienisch Muttersprache, Deutsch/Französisch willkommen; Office/ERP/CRM-Kenntnisse.',
    typicalTasks:
      'Administrative Prozesse, Buchungen, Kunden- und Lieferantenkontakt, Verkaufssupport, Reporting, Compliance mit Bank- und Versicherungsregeln.',
  },
  ingegnere: {
    role: 'Ingenieur',
    descriptor: 'Ingenieur-Stellen im Tessin',
    roleSummary:
      'Ingenieure im Tessin verteilen sich auf Planungsbüros (Lombardi, Pini Swiss), Industrie (ABB, AGIE, Hamilton) und Fintech (Tether, Lugano Crypto-Valley). Steigende Nachfrage nach Industrie-, Elektronik- und Software-Ingenieuren.',
    requisiti:
      'Italienischer Masterabschluss in Ingenieurwissenschaften; technisches Englisch; REG-Eintrag bei Selbstständigkeit oder Bauprojekt-Unterschrift empfohlen.',
    typicalTasks:
      'Planung, Tragwerksberechnung, Ausschreibungsunterlagen, Bauleitung, Embedded- oder Enterprise-Software, Funktionssicherheit, interdisziplinäre Teamleitung.',
  },
  educatore: {
    role: 'Sozialpädagoge',
    descriptor: 'Sozialpädagogik-Stellen im Tessin',
    roleSummary:
      'Sozialpädagogen im Tessin arbeiten unter anderem in Einrichtungen für Minderjährige, Gemeinschaften, Tagesstätten und aufsuchenden Diensten. Die Anerkennung hängt von Tätigkeit und Einrichtung ab; auch die GAV-Unterstellung richtet sich nach dem Geltungsbereich des Arbeitgebers.',
    requisiti:
      'Für die Bewerbung sollten Abschluss, Ausbildungsinhalte und Praxiserfahrung dokumentiert werden. Prüfen Sie, ob die konkrete Stelle und Einrichtung eine Anerkennung erfordern und welche kantonalen Vorschriften gelten.',
    typicalTasks:
      'Individuelle Begleitung, Erstellung von Förderplänen, Kooperation mit Familien und Gesundheitswesen, Gruppenleitung, Reintegrationsarbeit.',
  },
  autista: {
    role: 'Berufskraftfahrer',
    descriptor: 'Fahrer-Stellen im Tessin',
    roleSummary:
      'Fahrertätigkeiten im Tessin können Güterverkehr (C/CE), Busse (D), Reisecars und Shuttles umfassen. Führerausweis, Fähigkeitsausweis und GAV-Unterstellung hängen von Fahrzeugkategorie, Transportart und Geltungsbereich des Arbeitgebers ab.',
    requisiti:
      'Erforderlich ist ein gültiger Führerausweis für die Fahrzeugkategorie. Für Gütertransporte mit C/C1 und Personentransporte mit D/D1 ist der nach der OAut vorgeschriebene Fähigkeitsausweis zu prüfen. Der Führerausweisumtausch ist davon getrennt und hängt von Wohnsitz, Kategorie und Fahrzeug ab.',
    typicalTasks:
      'Täglicher Transport, Einhalten der Verordnung (EG) 561/2006 Lenkzeiten, digitaler Tachograph, Be- und Entladung, Grundwartung.',
  },
  muratore: {
    role: 'Maurer',
    descriptor: 'Maurer-Stellen im Tessin',
    roleSummary:
      'Maurerarbeiten können in den Geltungsbereich des Landesmantelvertrags (LMV/CNM) fallen. Die Unterstellung hängt von der Haupttätigkeit des Betriebs und der Funktion des Arbeitnehmers ab; Vertrag und Ausnahmen sind im Einzelfall zu prüfen.',
    requisiti:
      'Dokumentieren Sie Bauabschluss oder Berufserfahrung, Sicherheitsschulung und allfällige Nachweise für bestimmte Geräte oder Aufgaben. Prüfen Sie separat, ob die Stelle eine Anerkennung oder Bewilligung verlangt.',
    typicalTasks:
      'Stahlbetonarbeiten, tragendes Mauerwerk, Putz, Einbau von Fertigteilen, Baustellen nach Schweizer Standard, Nachbeton-Qualitätsprüfungen.',
  },
  cuoco: {
    role: 'Koch',
    descriptor: 'Koch-Stellen im Tessin',
    roleSummary:
      'Die Tessiner Gastronomie umfasst 4-5-Sterne-Hotels (Ascona, Lugano), traditionelle Restaurants, Spitalküchen und Betriebsverpflegung. L-GAV regelt Mindestlöhne und Arbeitszeiten.',
    requisiti:
      'Italienische IeFP-Hotelqualifikation oder IPSSAR-Diplom, HACCP-Kenntnisse, Italienisch (Deutsch in Grigioni-Italienisch erwünscht), Erfahrung in strukturierter Brigade.',
    typicalTasks:
      'Menü-Zubereitung, Kühlketten-Einhaltung, Lagerhaltung, Ausbildung von Commis und Lehrlingen, Koordination mit dem Service.',
  },
  cameriere: {
    role: 'Kellner',
    descriptor: 'Kellner-Stellen im Tessin',
    roleSummary:
      'Der Service im Tessin fällt unter den L-GAV und verlangt nur Grundausbildung. Starke Sommer-Saisonalität in Ascona, Locarno und Lugano.',
    requisiti:
      'Keine zwingende Qualifikation; Italienisch, Deutsch von Vorteil; Kommunikationsstärke, gepflegtes Auftreten, flexible Schichten.',
    typicalTasks:
      'Gästeempfang, Menüpräsentation, Bestellaufnahme, Service am Tisch, Weinbegleitung, Abrechnung, Reinigung von Saal und Utensilien.',
  },
  elettricista: {
    role: 'Elektroinstallateur',
    descriptor: 'Elektroinstallateur-Stellen im Tessin',
    roleSummary:
      'Im Elektrobereich hängen die Anforderungen von der konkreten Tätigkeit ab: Für bestimmte Installations- und Kontrollarbeiten nach NIV ist eine ESTI-Bewilligung erforderlich. Die allgemeine Berufsbezeichnung allein zeigt nicht, welche Bewilligung oder Anerkennung nötig ist.',
    requisiti:
      'Dokumentieren Sie Ihre elektrotechnische Ausbildung und Erfahrung; vergleichen Sie die Aufgaben mit den NIV-Anforderungen und klären Sie mit dem ESTI, ob für die Tätigkeit eine Gleichwertigkeitsanerkennung oder Bewilligung erforderlich ist.',
    typicalTasks:
      'Kabelkanal- und Kabelverlegung, Schaltschrankbau, Isolationsprüfung, Fehlerdiagnose, Inbetriebnahme von Smart-Home-Anlagen, ESTI-Dokumentation.',
  },
  psicologo: {
    role: 'Psychologe',
    descriptor: 'Psychologen-Stellen im Tessin',
    roleSummary:
      'Der Psychologentitel ist durch das PsyG geschützt; Psychotherapie erfordert zusätzlich einen anerkannten Weiterbildungstitel und die kantonale Bewilligung. Hauptarbeitgeber im Tessin: kantonale Psychiatrie (OSC), Privatkliniken und Gemeinschaftspraxen.',
    requisiti:
      'Master in Psychologie, PsyKo-Anerkennung (Psychologieberufekommission); für Psychotherapie eidgenössischer Weiterbildungstitel plus kantonale Berufsausübungsbewilligung.',
    typicalTasks:
      'Klinische Gespräche, Diagnostik und Testpsychologie, Psychotherapie unter Supervision, Berichte für Behörden und Versicherer, interdisziplinäre Teamarbeit, Präventionsprojekte.',
  },
  fisioterapista: {
    role: 'Physiotherapeut',
    descriptor: 'Physiotherapeuten-Stellen im Tessin',
    roleSummary:
      'Physiotherapie ist ein GesBG-regulierter Beruf: ausländische Diplome brauchen die SRK-Anerkennung vor der Festanstellung. Die Nachfrage tragen EOC-Spitäler, Reha-Kliniken und Privatpraxen.',
    requisiti:
      'Physiotherapie-Abschluss, SRK-Anerkennung, kantonale Bewilligung für selbständige Tätigkeit, NAREG-Registrierung; Deutsch erweitert die Optionen ausserhalb des Tessins.',
    typicalTasks:
      'Funktionsdiagnostik, manuelle und apparative Therapie, postoperative und Sport-Rehabilitation, therapeutische Gruppengymnastik, klinische Dokumentation, Koordination mit verordnenden Ärzten.',
  },
  logopedista: {
    role: 'Logopäde',
    descriptor: 'Logopäden-Stellen im Tessin',
    roleSummary:
      'Logopädie wird im Schul- und Klinikbereich ausgeübt; die Anerkennung ausländischer Diplome läuft über die EDK. Italienisch als Muttersprache ist in Tessiner Schuldiensten und Neuroreha-Abteilungen ein echter Vorteil.',
    requisiti:
      'Logopädie-Abschluss, EDK-Anerkennung des ausländischen Diploms, pädiatrische Erfahrung für Schuldienste geschätzt.',
    typicalTasks:
      'Abklärung von Sprach- und Schluckstörungen, Einzeltherapie für Kinder und Erwachsene, Beratung von Lehrpersonen und Familien, Dokumentation, Zusammenarbeit mit HNO und Schuldiensten.',
  },
  farmacista: {
    role: 'Apotheker',
    descriptor: 'Apotheker-Stellen im Tessin',
    roleSummary:
      'Apotheker ist ein universitärer Medizinalberuf nach MedBG: Diplome anerkennt die MEBEKO. Gearbeitet wird in öffentlichen Apotheken, der EOC-Spitalpharmazie und der Industrie; die Leitung einer Apotheke erfordert das anerkannte eidgenössische Diplom.',
    requisiti:
      'Master in Pharmazie, MEBEKO-Anerkennung, MedReg-Registrierung; für die Geschäftsführung zusätzlich kantonale Bewilligung.',
    typicalTasks:
      'Rezeptvalidierung und -abgabe, Patientenberatung, galenische Herstellungen, Lager- und Betäubungsmittelverwaltung, Impfungen in der Apotheke, Pharmakovigilanz.',
  },
  ostetrica: {
    role: 'Hebamme',
    descriptor: 'Hebammen-Stellen im Tessin',
    roleSummary:
      'Das Hebammenwesen fällt unter das harmonisierte Verfahren der EU-Richtlinie 2005/36/EG: die SRK-Anerkennung gehört zu den schnellsten der Gesundheitsberufe. Die EOC-Geburtenabteilungen bündeln die Nachfrage, Pikettdienst wird nach GAV vergütet.',
    requisiti:
      'Hebammen-Abschluss, SRK-Anerkennung im harmonisierten EU-Verfahren, NAREG-Registrierung, kantonale Bewilligung für freiberufliche Tätigkeit.',
    typicalTasks:
      'Begleitung von Schwangerschaft, Geburt und Wochenbett, CTG-Überwachung, Stillberatung, Geburtsvorbereitungskurse, klinische Dokumentation, Pikett im Gebärsaal.',
  },
  'assistente-dentale': {
    role: 'Dentalassistent',
    descriptor: 'Dentalassistenz-Stellen im Tessin',
    roleSummary:
      'Der Beruf ist eidgenössisch nicht reglementiert: Tessiner Praxen stellen auch mit ausländischer Qualifikation ein; die freiwillige SEFRI-Anerkennung des EFZ-Titels wird geschätzt. Die SSO-Lohnempfehlungen sind der Branchenmassstab.',
    requisiti:
      'Dentalassistenz-Qualifikation, Strahlenschutz nach Schweizer Vorgaben für intraorale Röntgenaufnahmen, freiwillige SEFRI-Titelanerkennung.',
    typicalTasks:
      'Assistenz am Behandlungsstuhl, Instrumentenaufbereitung und Sterilisation, intraorale Röntgenbilder, Termin- und Recall-Verwaltung, Administration und Abrechnung, Praxishygiene.',
  },
  'tecnico-radiologia': {
    role: 'Radiologiefachmann',
    descriptor: 'Radiologiefach-Stellen (MTR) im Tessin',
    roleSummary:
      'Die Radiologiefachperson ist ein reglementierter Gesundheitsberuf: ausländische Diplome brauchen die SRK-Anerkennung, der Strahlenschutz folgt der StSV. EOC und Privatkliniken stellen für konventionelles Röntgen, CT, MRI und Radiotherapie ein.',
    requisiti:
      'Abschluss in medizinisch-technischer Radiologie, SRK-Anerkennung, Strahlenschutzausbildung nach StSV, NAREG-Registrierung.',
    typicalTasks:
      'Konventionelle Röntgenuntersuchungen, CT und MRI, Radiotherapie-Behandlungen, Dosismanagement und Patientenstrahlenschutz, Qualitätskontrolle der Geräte.',
  },
  oss: {
    role: 'Fachperson Gesundheit',
    descriptor: 'FaGe-Stellen im Tessin',
    roleSummary:
      'Das Schweizer Pendant zum italienischen OSS ist die Fachperson Gesundheit EFZ: die Titelanerkennung läuft über das SRK. Alters- und Pflegeheime, EOC und Spitex stellen laufend ein; die Löhne regeln GAV EOC und ROCA.',
    requisiti:
      'Italienische OSS-Qualifikation und SRK-Anerkennung, deren Ergebnis vom Vergleich der Ausbildungen abhängt. Ohne Anerkennung ist eine Anstellung als Hilfskraft zu deren Lohn möglich.',
    typicalTasks:
      'Grundpflege und Hygiene, Mobilisation, Vitalzeichenkontrolle, Unterstützung im Alltag, Pflegedokumentation, Zusammenarbeit mit dem Pflegefachpersonal.',
  },
  'ottico-optometrista': {
    role: 'Optiker-Optometrist',
    descriptor: 'Optiker- und Optometristen-Stellen im Tessin',
    roleSummary:
      'Der Optometrist ist ein GesBG-Beruf (SRK-Anerkennung), der Optiker EFZ läuft über das SEFRI. Ketten (Fielmann, Visilab, McOptic) und unabhängige Geschäfte stellen ein; selbständige Refraktion erfordert den anerkannten Optometristentitel.',
    requisiti:
      'Optiker-Diplom oder Optometrie-Abschluss; SRK-Anerkennung für Optometristen bzw. SEFRI für Optiker; Italienisch unerlässlich, Deutsch in Ketten von Vorteil.',
    typicalTasks:
      'Refraktion und Sehtests, Kontaktlinsenanpassung, Fassungs- und Glasberatung, begleiteter Verkauf, kleine Reparaturen und Wartung, Werkstattführung.',
  },
  contabile: {
    role: 'Buchhalter',
    descriptor: 'Buchhalter-Stellen im Tessin',
    roleSummary:
      'Buchhaltung ist kein reglementierter Beruf: ausländische Abschlüsse sind sofort einsetzbar. Treuhandbüros, Multis und Tessiner KMU suchen Profile mit Schweizer MWST-, Lohn- und Swiss-GAAP-RPC-Erfahrung.',
    requisiti:
      'Handelsdiplom oder Wirtschaftsstudium; Kenntnisse in Schweizer MWST, Lohnausweis und Sozialversicherungen (AHV/BVG); der eidgenössische Fachausweis Finanz- und Rechnungswesen ist der Referenztitel.',
    typicalTasks:
      'Haupt- und Nebenbuchhaltung, Monats- und Jahresabschlüsse, MWST-Abrechnungen, Lohn- und Sozialversicherungswesen, Bankabstimmungen, Management-Reporting.',
  },
  'assistente-sociale': {
    role: 'Sozialarbeiter',
    descriptor: 'Sozialarbeiter-Stellen im Tessin',
    roleSummary:
      'Soziale Arbeit ist eidgenössisch nicht reglementiert: die freiwillige SEFRI-Anerkennung des FH-Titels verlangen öffentliche Stellen aber oft. Im Tessin stellen kommunale und kantonale Sozialdienste, Institute und Stiftungen ein.',
    requisiti:
      'Abschluss in Sozialer Arbeit, freiwillige SEFRI-Anerkennung des FH-Titels, Kenntnis des Tessiner Dienstleistungsnetzes geschätzt.',
    typicalTasks:
      'Fallführung für Klienten und Familien, Sozialabklärungen, Interventionspläne, Koordination mit kantonalen und kommunalen Diensten, Beistandschaften, Dokumentation.',
  },
  macellaio: {
    role: 'Metzger',
    descriptor: 'Metzger-Stellen im Tessin',
    roleSummary:
      'Grossverteiler (Coop, Migros) und die Fleischindustrie stellen laufend Metzger ein; der GAV der Schweizer Fleischwirtschaft ist allgemeinverbindlich und setzt Mindestlöhne. Die SEFRI-Anerkennung Richtung Fleischfachmann EFZ ist freiwillig.',
    requisiti:
      'Berufsqualifikation oder gleichwertige Erfahrung in Metzgerei/Fleischindustrie, HACCP-Hygiene nach Schweizer Lebensmittelrecht, freiwillige SEFRI-Anerkennung.',
    typicalTasks:
      'Ausbeinen und Zerlegen, Thekenvorbereitung, Charcuterie-Produktion, Verpackung, Kühlketten- und HACCP-Einhaltung, Kundenberatung.',
  },
  saldatore: {
    role: 'Schweisser',
    descriptor: 'Schweisser-Stellen im Tessin',
    roleSummary:
      'Schweissen erfordert keine Titelanerkennung: Werkstätten und Metallbaufirmen verlangen gültige EN-ISO-9606-Zertifikate pro Verfahren. Die Löhne folgen den GAV der MEM-Industrie und des Metallbaus.',
    requisiti:
      'Gültige EN-ISO-9606-Schweisszertifikate (WIG/MIG/MAG/Elektrode), technisches Zeichnungslesen, Erfahrung mit Stahl, Inox oder Aluminium.',
    typicalTasks:
      'WIG/MIG/MAG-Schweissen an Stahl, Inox und Aluminium, Nahtvorbereitung, visuelle und dimensionale Qualitätskontrolle, Anlagenwartung, Auftragsarbeit in Werkstatt oder auf Baustelle.',
  },
  architetto: {
    role: 'Architekt',
    descriptor: 'Architekten-Stellen im Tessin',
    roleSummary:
      'Wer im Tessin Projekte unterzeichnen will, braucht den OTIA-Eintrag (oder REG A/B) — der Schlüsselschritt für Grenzgänger der Branche. Tessiner Büros und Generalunternehmer suchen Bauleitungserfahrung und SIA-Normen-Kenntnis.',
    requisiti:
      'Master in Architektur mit Berufsbefähigung, OTIA-Eintrag für die Tätigkeit im Tessin oder REG-Register, Kenntnis der SIA-Normen und kantonalen Bauverfahren.',
    typicalTasks:
      'Vor- und Bauprojekt, Baugesuche, Bauleitung, Ausmasse und Leistungsverzeichnisse nach SIA, Koordination der Fachplaner, Aufnahmen und Begehungen.',
  },
};

const FR_PROFESSION_STRINGS: Record<ProfessionId, ProfessionStrings> = {
  infermiere: {
    role: 'infirmier/infirmière',
    descriptor: 'les métiers de la santé au Tessin',
    roleSummary:
      'Les infirmier·ères suisses sont titulaires d\'un Bachelor HF/SUP et bénéficient d\'une autonomie clinique supérieure à la norme italienne. Au Tessin la langue de travail est l\'italien; EOC et plusieurs cliniques privées recrutent régulièrement des diplômés italiens.',
    requisiti:
      'Bachelor italien en sciences infirmières (L/SNT1), reconnaissance Croix-Rouge suisse (SRK), inscription au registre cantonal si requise.',
    typicalTasks:
      'Soins directs, administration des traitements, accès veineux, dossier clinique informatisé, transmissions pluridisciplinaires, encadrement des stagiaires.',
  },
  operaio: {
    role: 'ouvrier de production',
    descriptor: 'les emplois d\'ouvrier au Tessin',
    roleSummary:
      'Les ouvriers industriels du Tessin se concentrent sur la métallurgie, la chimie (Lonza, Siegfried) et l\'agroalimentaire. Aucun diplôme spécifique n\'est exigé.',
    requisiti:
      'Scolarité obligatoire plus éventuel certificat IeFP. Aucune reconnaissance SEFRI n\'est nécessaire à l\'embauche.',
    typicalTasks:
      'Opérations en ligne, contrôle qualité de premier niveau, maintenance de base, logistique interne, emballage, respect des consignes SUVA.',
  },
  impiegato: {
    role: 'employé de commerce',
    descriptor: 'les emplois de bureau au Tessin',
    roleSummary:
      'Les postes administratifs au Tessin couvrent la gestion, la comptabilité, la banque front-office, le service client et le support commercial. Le standard KV suisse prévaut, le diplôme italien ITC est largement accepté.',
    requisiti:
      'Diplôme italien ITC ou ragioneria; italien langue maternelle, allemand/français bienvenus; maîtrise Office, ERP, CRM.',
    typicalTasks:
      'Processus administratifs, écritures comptables, relation clients/fournisseurs, support commercial, reporting, conformité bancaire/assurance.',
  },
  ingegnere: {
    role: 'ingénieur',
    descriptor: 'les postes d\'ingénieur au Tessin',
    roleSummary:
      'Les ingénieurs tessinois se répartissent entre bureaux techniques (Lombardi, Pini Swiss), industrie (ABB, AGIE, Hamilton) et fintech (Tether, Lugano crypto-valley). Demande croissante pour les profils industriels, électroniques et logiciels.',
    requisiti:
      'Master italien en ingénierie; anglais technique; inscription REG recommandée pour l\'exercice libéral ou le timbrage de projets de génie civil.',
    typicalTasks:
      'Conception, calculs structurels, cahiers des charges, direction des travaux, développement embarqué ou entreprise, sécurité fonctionnelle, coordination pluridisciplinaire.',
  },
  educatore: {
    role: 'éducateur social',
    descriptor: 'les emplois d\'éducateur social au Tessin',
    roleSummary:
      'Les éducateurs sociaux du Tessin peuvent travailler en institution pour mineurs, en communauté, en centre de jour et dans des services de proximité. Les exigences de reconnaissance dépendent de l’activité et de l’établissement ; le champ de la CCT dépend aussi de l’employeur.',
    requisiti:
      'Pour une candidature, documentez le diplôme, le contenu de la formation et l’expérience pratique. Vérifiez si le poste et l’établissement exigent une reconnaissance et quelles règles cantonales s’appliquent.',
    typicalTasks:
      'Accompagnement éducatif individualisé, rédaction de projets, liaison famille-santé, animation de groupes, soutien à la réinsertion.',
  },
  autista: {
    role: 'chauffeur professionnel',
    descriptor: 'les postes de chauffeur au Tessin',
    roleSummary:
      'Les postes de chauffeur au Tessin peuvent concerner le fret (C/CE), les bus (D), les autocars touristiques et les navettes. Permis, certificat de capacité et champ d’application de la CCT dépendent de la catégorie du véhicule, du transport et de l’employeur.',
    requisiti:
      'Permis valable pour la catégorie du véhicule ; pour le transport de marchandises C/C1 ou de personnes D/D1, vérifiez le certificat de capacité prévu par l’OAut. L’échange du permis est une question distincte, selon le domicile, la catégorie et le véhicule.',
    typicalTasks:
      'Livraisons quotidiennes, respect du Règlement (CE) 561/2006 sur les temps de conduite, tachygraphe numérique, chargement/déchargement, entretien de base.',
  },
  muratore: {
    role: 'maçon',
    descriptor: 'les emplois de maçon au Tessin',
    roleSummary:
      'Les travaux de maçonnerie peuvent relever du champ d’application de la CNM du gros œuvre. La couverture dépend de l’activité principale de l’entreprise et de la fonction du salarié ; le contrat et ses exceptions sont à vérifier pour chaque situation.',
    requisiti:
      'Documentez votre qualification ou expérience dans le bâtiment, la formation à la sécurité et les attestations éventuellement requises pour des tâches ou équipements spécifiques. Vérifiez séparément si le poste exige une reconnaissance ou une autorisation.',
    typicalTasks:
      'Ouvrages en béton armé, maçonnerie porteuse, enduits, pose de préfabriqués, gestion de chantier au standard suisse, contrôles post-coulage.',
  },
  cuoco: {
    role: 'cuisinier',
    descriptor: 'les postes de cuisinier au Tessin',
    roleSummary:
      'L\'hôtellerie tessinoise inclut des établissements 4-5 étoiles (Ascona, Lugano), restaurants traditionnels, cuisines hospitalières et restauration collective. L-GAV encadre salaires minimaux et horaires.',
    requisiti:
      'Qualification italienne IeFP hôtelière ou diplôme IPSSAR, HACCP, italien (allemand apprécié pour les hôtels grisons italophones), expérience en brigade.',
    typicalTasks:
      'Préparation du menu, respect de la chaîne du froid, gestion du stock cuisine, encadrement des commis/apprentis, coordination avec la salle.',
  },
  cameriere: {
    role: 'serveur',
    descriptor: 'les postes de serveur au Tessin',
    roleSummary:
      'Le service en salle au Tessin relève du L-GAV et ne demande qu\'une formation de base. Forte saisonnalité estivale à Ascona, Locarno et Lugano.',
    requisiti:
      'Pas de qualification obligatoire; italien, allemand apprécié; aisance relationnelle, présentation soignée, flexibilité sur horaires coupés.',
    typicalTasks:
      'Accueil client, présentation du menu, prise de commande, service à table, accords mets/vins, clôture du ticket, nettoyage salle et matériel.',
  },
  elettricista: {
    role: 'électricien installateur',
    descriptor: 'les postes d\'électricien au Tessin',
    roleSummary:
      'Dans le domaine électrique, les exigences dépendent de l’activité concrète : certains travaux d’installation et de contrôle soumis à l’OIBT exigent une autorisation spécifique de l’ESTI. Le titre général du poste ne suffit pas à déterminer la reconnaissance ou l’autorisation requise.',
    requisiti:
      'Documentez votre formation et votre expérience en électrotechnique ; comparez les tâches de l’offre aux exigences de l’OIBT et vérifiez auprès de l’ESTI si une reconnaissance d’équivalence ou une autorisation est requise pour cette activité.',
    typicalTasks:
      'Pose de chemins de câbles et câblage, montage d\'armoires, tests d\'isolement, diagnostic de pannes, mise en service domotique, documentation ESTI.',
  },
  psicologo: {
    role: 'psychologue',
    descriptor: 'les postes de psychologue au Tessin',
    roleSummary:
      'Le titre de psychologue est protégé par la LPsy; la psychothérapie exige en plus un titre postgrade reconnu et l\'autorisation cantonale. Principaux employeurs tessinois: psychiatrie cantonale (OSC), cliniques privées et cabinets de groupe.',
    requisiti:
      'Master en psychologie, reconnaissance PsyCo (Commission des professions de la psychologie); pour la psychothérapie, titre postgrade fédéral plus autorisation cantonale de pratiquer.',
    typicalTasks:
      'Entretiens cliniques, bilans et tests psychologiques, psychothérapie sous supervision, rapports pour institutions et assureurs, travail en équipe pluridisciplinaire, projets de prévention.',
  },
  fisioterapista: {
    role: 'physiothérapeute',
    descriptor: 'les postes de physiothérapeute au Tessin',
    roleSummary:
      'La physiothérapie est une profession réglementée par la LPSan: les diplômes étrangers doivent être reconnus par la CRS avant un engagement stable. La demande vient des hôpitaux EOC, des cliniques de réadaptation et des cabinets privés.',
    requisiti:
      'Diplôme de physiothérapie, reconnaissance CRS, autorisation cantonale pour la pratique indépendante, inscription NAREG; l\'allemand élargit les options hors du Tessin.',
    typicalTasks:
      'Bilan fonctionnel, thérapie manuelle et instrumentale, réadaptation post-opératoire et sportive, gymnastique thérapeutique de groupe, documentation clinique, coordination avec les médecins prescripteurs.',
  },
  logopedista: {
    role: 'logopédiste',
    descriptor: 'les postes de logopédiste au Tessin',
    roleSummary:
      'La logopédie s\'exerce en milieu scolaire et clinique; la reconnaissance des diplômes étrangers passe par la CDIP. L\'italien langue maternelle est un vrai atout dans les services scolaires et la neuro-réadaptation tessinoise.',
    requisiti:
      'Diplôme de logopédie, reconnaissance CDIP du diplôme étranger, expérience pédiatrique appréciée pour les services scolaires.',
    typicalTasks:
      'Bilan des troubles du langage et de la déglutition, thérapie individuelle enfants et adultes, conseil aux enseignants et aux familles, documentation, collaboration avec ORL et services scolaires.',
  },
  farmacista: {
    role: 'pharmacien',
    descriptor: 'les postes de pharmacien au Tessin',
    roleSummary:
      'Le pharmacien est une profession médicale universitaire selon la LPMéd: les diplômes sont reconnus par la MEBEKO. On travaille en officine, en pharmacie hospitalière EOC et dans l\'industrie; diriger une pharmacie exige le diplôme fédéral reconnu.',
    requisiti:
      'Master en pharmacie, reconnaissance MEBEKO, inscription MedReg; la gérance exige en outre l\'autorisation cantonale.',
    typicalTasks:
      'Validation et délivrance des ordonnances, conseil au patient, préparations galéniques, gestion des stocks et des stupéfiants, vaccinations en officine, pharmacovigilance.',
  },
  ostetrica: {
    role: 'sage-femme',
    descriptor: 'les postes de sage-femme au Tessin',
    roleSummary:
      'La profession de sage-femme relève de la procédure harmonisée de la directive UE 2005/36/CE: la reconnaissance CRS est parmi les plus rapides des professions de santé. Les maternités EOC concentrent la demande, avec piquets rémunérés selon CCT.',
    requisiti:
      'Diplôme de sage-femme, reconnaissance CRS via la procédure harmonisée UE, inscription NAREG, autorisation cantonale pour la pratique indépendante.',
    typicalTasks:
      'Suivi de la grossesse, de l\'accouchement et du post-partum, monitoring CTG, soutien à l\'allaitement, cours de préparation à la naissance, documentation clinique, piquets en salle d\'accouchement.',
  },
  'assistente-dentale': {
    role: 'assistant dentaire',
    descriptor: 'les postes d\'assistant dentaire au Tessin',
    roleSummary:
      'La profession n\'est pas réglementée au niveau fédéral: les cabinets tessinois engagent aussi avec une qualification étrangère; la reconnaissance SEFRI facultative du titre CFC est appréciée. Les recommandations salariales SSO servent de référence.',
    requisiti:
      'Qualification d\'assistant dentaire, radioprotection selon les règles suisses pour les radiographies intra-orales, reconnaissance SEFRI facultative.',
    typicalTasks:
      'Assistance au fauteuil à quatre mains, préparation et stérilisation des instruments, radiographies intra-orales, gestion de l\'agenda et des rappels, administration et facturation, hygiène du cabinet.',
  },
  'tecnico-radiologia': {
    role: 'technicien en radiologie médicale',
    descriptor: 'les postes de TRM au Tessin',
    roleSummary:
      'Le TRM est une profession de santé réglementée: les diplômes étrangers doivent être reconnus par la CRS et la radioprotection suit l\'ORaP suisse. L\'EOC et les cliniques privées recrutent en radiologie conventionnelle, CT, IRM et radiothérapie.',
    requisiti:
      'Diplôme de technicien en radiologie médicale, reconnaissance CRS, formation en radioprotection selon l\'ORaP, inscription NAREG.',
    typicalTasks:
      'Examens radiologiques conventionnels, CT et IRM, traitements de radiothérapie, gestion des doses et radioprotection du patient, contrôle qualité des équipements.',
  },
  oss: {
    role: 'assistant en soins et santé communautaire',
    descriptor: 'les postes ASSC/OSS au Tessin',
    roleSummary:
      'L\'équivalent suisse de l\'OSS italien est l\'assistant en soins et santé communautaire CFC: la reconnaissance du titre passe par la CRS. EMS, EOC et Spitex recrutent en continu, avec des salaires régis par les CCT EOC et ROCA.',
    requisiti:
      'Qualification OSS italienne et reconnaissance CRS, dont le résultat dépend de la comparaison des formations. Sans reconnaissance, un engagement comme auxiliaire, au salaire correspondant, reste possible.',
    typicalTasks:
      'Soins de base et hygiène, mobilisation, contrôle des signes vitaux, aide aux activités quotidiennes, documentation des soins, collaboration avec le personnel infirmier.',
  },
  'ottico-optometrista': {
    role: 'opticien-optométriste',
    descriptor: 'les postes d\'opticien et optométriste au Tessin',
    roleSummary:
      'L\'optométriste est une profession LPSan (reconnaissance CRS), l\'opticien CFC passe par le SEFRI. Les chaînes (Fielmann, Visilab, McOptic) et les magasins indépendants recrutent; la réfraction autonome exige le titre d\'optométriste reconnu.',
    requisiti:
      'Diplôme d\'opticien ou bachelor en optométrie; reconnaissance CRS pour l\'optométriste ou SEFRI pour l\'opticien; italien indispensable, allemand utile dans les chaînes.',
    typicalTasks:
      'Réfraction et examens de la vue, adaptation de lentilles de contact, conseil montures et verres, vente assistée, petites réparations et entretien, gestion de l\'atelier.',
  },
  contabile: {
    role: 'comptable',
    descriptor: 'les postes de comptable au Tessin',
    roleSummary:
      'La comptabilité n\'est pas une profession réglementée: les diplômes étrangers sont utilisables immédiatement. Fiduciaires, multinationales et PME tessinoises recherchent TVA suisse, salaires et Swiss GAAP RPC.',
    requisiti:
      'Diplôme de comptabilité ou études d\'économie; connaissance de la TVA suisse, du certificat de salaire et des assurances sociales (AVS/LPP); le brevet fédéral de spécialiste en finance et comptabilité est le titre de référence.',
    typicalTasks:
      'Comptabilité générale et auxiliaire, clôtures mensuelles et annuelles, décomptes TVA, salaires et assurances sociales, rapprochements bancaires, reporting à la direction.',
  },
  'assistente-sociale': {
    role: 'assistant social',
    descriptor: 'les postes d\'assistant social au Tessin',
    roleSummary:
      'Le travail social n\'est pas réglementé au niveau fédéral: la reconnaissance SEFRI facultative du titre HES est toutefois souvent demandée par les employeurs publics. Au Tessin recrutent les services sociaux communaux et cantonaux, instituts et fondations.',
    requisiti:
      'Diplôme en travail social, reconnaissance SEFRI facultative du titre HES, connaissance du réseau tessinois appréciée.',
    typicalTasks:
      'Suivi d\'usagers et de familles, évaluations sociales, projets d\'intervention, coordination avec les services cantonaux et communaux, curatelles, documentation.',
  },
  macellaio: {
    role: 'boucher',
    descriptor: 'les postes de boucher au Tessin',
    roleSummary:
      'La grande distribution (Coop, Migros) et l\'industrie de la viande recrutent en continu; la CCT de l\'économie carnée suisse a force obligatoire générale et fixe les minima salariaux. La reconnaissance SEFRI vers le CFC de boucher-charcutier est facultative.',
    requisiti:
      'Qualification professionnelle ou expérience équivalente en boucherie/industrie de la viande, hygiène HACCP selon le droit alimentaire suisse, reconnaissance SEFRI facultative.',
    typicalTasks:
      'Désossage et découpe, préparation du comptoir, production de charcuterie, conditionnement, respect de la chaîne du froid et HACCP, conseil à la clientèle.',
  },
  saldatore: {
    role: 'soudeur',
    descriptor: 'les postes de soudeur au Tessin',
    roleSummary:
      'La soudure n\'exige aucune reconnaissance de titre: comptent les certifications EN ISO 9606 en cours de validité, exigées par ateliers et constructions métalliques pour chaque procédé. Les salaires suivent les CCT de l\'industrie MEM et de la construction métallique.',
    requisiti:
      'Certifications de soudage EN ISO 9606 valides (TIG/MIG/MAG/électrode), lecture de plans, expérience sur acier, inox ou aluminium.',
    typicalTasks:
      'Soudage TIG/MIG/MAG sur acier, inox et aluminium, préparation des joints, contrôle qualité visuel et dimensionnel, entretien des installations, travail à la commande en atelier ou sur chantier.',
  },
  architetto: {
    role: 'architecte',
    descriptor: 'les postes d\'architecte au Tessin',
    roleSummary:
      'Signer des projets au Tessin exige l\'inscription à l\'OTIA (ou au registre REG A/B): l\'étape clé pour les frontaliers du secteur. Les bureaux tessinois et les entreprises générales recherchent l\'expérience de direction de travaux et les normes SIA.',
    requisiti:
      'Master en architecture avec habilitation, inscription OTIA pour exercer au Tessin ou registre REG, connaissance des normes SIA et des procédures cantonales de construction.',
    typicalTasks:
      'Avant-projet et projet définitif, demandes de permis de construire, direction des travaux, métrés et devis selon SIA, coordination des spécialistes, relevés et visites de chantier.',
  },
};

const PROFESSION_STRINGS_BY_LOCALE: Record<ProfessionLocale, Record<ProfessionId, ProfessionStrings>> = {
  it: IT_PROFESSION_STRINGS,
  en: EN_PROFESSION_STRINGS,
  de: DE_PROFESSION_STRINGS,
  fr: FR_PROFESSION_STRINGS,
};

interface ProfessionSpecificRuleCopy {
  recognitionHeading: string;
  recognitionQuestion: string;
  recognitionParagraphs: readonly [string, string, string];
  collectiveAgreementParagraphs: readonly [string, string, string];
}

const SEFRI_REGULATED_PROFESSIONS_LIST: Record<ProfessionLocale, string> = {
  it: 'https://www.sbfi.admin.ch/dam/it/sd-web/nYCQdqjJPbgI/Liste_regl_Berufe_I.pdf',
  en: 'https://www.sbfi.admin.ch/dam/en/sd-web/nYCQdqjJPbgI/Liste_regl_Berufe_E.pdf',
  de: 'https://www.sbfi.admin.ch/dam/de/sd-web/nYCQdqjJPbgI/Liste_regl_Berufe_D.pdf',
  fr: 'https://www.sbfi.admin.ch/dam/fr/sd-web/nYCQdqjJPbgI/Liste_regl_Berufe_F.pdf',
};
const SEFRI_RECOGNITION_FAQ: Record<ProfessionLocale, string> = {
  it: 'https://www.sbfi.admin.ch/it/faq-processo-di-riconoscimento-delle-qualifiche-professionali/',
  en: 'https://www.sbfi.admin.ch/en/faq-recognition-procedure-for-professional-qualifications/',
  de: 'https://www.sbfi.admin.ch/de/faq-anerkennungsverfahren-von-berufsqualifikationen/',
  fr: 'https://www.sbfi.admin.ch/fr/faq-procedure-de-reconnaissance-des-qualifications-professionnelles/',
};
const RECOGNITION_SWISS = {
  it: 'https://www.recognition.swiss/it/',
  en: 'https://www.recognition.swiss/en/',
  de: 'https://www.recognition.swiss/de/',
  fr: 'https://www.recognition.swiss/fr/',
} satisfies Record<ProfessionLocale, string>;
const FEDLEX_OAUT = 'https://www.fedlex.admin.ch/eli/cc/2007/437/it/';
const FEDLEX_OAC = 'https://www.fedlex.admin.ch/eli/cc/1976/2423_2423_2423/it/';
const TICINO_FOREIGN_LICENCE = 'https://www4.ti.ch/di/sc/conducenti/licenza-di-condurre-estera/';
const ESTI_FOREIGN_QUALIFICATIONS = 'https://www.esti.admin.ch/it/temi/riconoscimento-di-qualifiche-professionali-straniere-in-elettrotecnica/';
const FEDLEX_OIBT = 'https://www.fedlex.admin.ch/eli/cc/2002/22/it/';
const SECO_GENERAL_SCOPE_CLAS = 'https://www.seco.admin.ch/it/contratti-collettivi-di-lavoro-confederazione/';
const SECO_PRIVATE_LAW_FAQ: Record<ProfessionLocale, string> = {
  it: 'https://www.seco.admin.ch/it/faq-fonti-del-diritto-del-lavoro-privato/',
  en: 'https://www.seco.admin.ch/it/faq-fonti-del-diritto-del-lavoro-privato/',
  de: 'https://www.seco.admin.ch/de/rechtsquellen-zum-privaten-arbeitsrecht/',
  fr: 'https://www.seco.admin.ch/fr/faq-source-du-droit-prive-du-travail/',
};
const CNM_DECREE = 'https://www.seco.admin.ch/dam/seco/it/dokumente/Arbeit/Personenfreizuegigkeit/Gesamtarbeitsvertr%C3%A4ge%20und%20Normalarbeitsvertr%C3%A4ge/Gesamtarbeitsvertr%C3%A4ge%20Bund/Allgemeinverbindlich%20erkl%C3%A4rte%20Gesamtarbeitsvertr%C3%A4ge/Bauhauptgewerbe/bauhauptgewerbe_beschluss_04_11_2025.pdf.download.pdf/bauhauptgewerbe_beschluss_04_11_2025_it.pdf';

const PROFESSION_SPECIFIC_RULE_COPY: Partial<
  Record<ProfessionId, Record<ProfessionLocale, ProfessionSpecificRuleCopy>>
> = {
  educatore: {
    it: {
      recognitionHeading: 'Riconoscimento in base al ruolo e alla struttura',
      recognitionQuestion: 'Quale riconoscimento può servire a un educatore sociale in Ticino?',
      recognitionParagraphs: [
        `La lista SEFRI distingue il «lavoro sociale», con regolamentazione cantonale eterogenea, dal personale che svolge compiti pedagogici negli istituti per fanciulli, adolescenti e giovani adulti, indicato come regolamentato a livello federale. Perciò la qualifica «educatore sociale» da sola non determina se il riconoscimento è obbligatorio. [Fonte: SEFRI, elenco delle professioni regolamentate, maggio 2025](${SEFRI_REGULATED_PROFESSIONS_LIST.it}).`,
        `Individua mansioni e tipo di struttura: cerca il profilo su [riconoscimento.swiss](${RECOGNITION_SWISS.it}) e verifica con l’autorità indicata se si tratta di lavoro sociale o di attività pedagogica in un istituto per minori. La FAQ SEFRI precisa che una decisione positiva nel settore B per educatore sociale dovrebbe valere anche nel settore A delle istituzioni per bambini e giovani. Per le professioni regolamentate il riconoscimento è richiesto prima dell’esercizio; procedura e documenti dipendono dal profilo. [Fonte: SEFRI — FAQ sul riconoscimento](${SEFRI_RECOGNITION_FAQ.it}).`,
        'Prima di presentare una pratica, chiedi al datore e all’autorità competente in Ticino quale categoria corrisponde alla posizione concreta. La lista SEFRI segnala il perimetro, mentre l’autorità conferma i requisiti applicabili al singolo posto.',
      ],
      collectiveAgreementParagraphs: [
        `Il titolo di educatore sociale non basta per stabilire quale CCL si applichi: il campo può dipendere dal tipo di istituto, dall’attività principale dell’ente e dalla posizione. Non attribuire quindi un unico CCL a tutte le strutture. [Fonte: SECO — CCL dichiarati d’obbligatorietà generale](${SECO_GENERAL_SCOPE_CLAS}).`,
        `Per i rapporti di lavoro privati, la SECO spiega che ogni CCL definisce il proprio campo materiale e personale e si applica ai rapporti che vi rientrano; in un’impresa con attività diverse possono inoltre valere accordi differenti per sezioni separate. [Fonte: SECO — fonti del diritto del lavoro privato](${SECO_PRIVATE_LAW_FAQ.it}).`,
        'Per una posizione concreta controlla il contratto, la natura dell’istituto e il campo d’applicazione dell’accordo; se resta un dubbio, chiedi al datore o alla commissione paritetica competente. La pagina SECO elenca gli accordi federali dichiarati generalmente obbligatori.',
      ],
    },
    en: {
      recognitionHeading: 'Recognition depends on the role and institution',
      recognitionQuestion: 'What recognition may a social educator need in Ticino?',
      recognitionParagraphs: [
        `The SERI list treats social work as subject to heterogeneous cantonal regulation. It separately lists staff performing educational duties in institutions for children, adolescents and young adults as federally regulated. The title “social educator” alone therefore does not establish whether recognition is mandatory. [Source: SERI regulated-professions list, May 2025](${SEFRI_REGULATED_PROFESSIONS_LIST.en}).`,
        `Identify the duties and institution first: search the profile on [recognition.swiss](${RECOGNITION_SWISS.en}) and confirm with the listed authority whether the role is social work or pedagogical work in a youth institution. SERI says a positive decision for field B as a social educator should also be valid for field A, institutions for children and young people. Recognition is required before practising a regulated profession; the procedure and documents depend on the profile. [Source: SERI recognition FAQ](${SEFRI_RECOGNITION_FAQ.en}).`,
        'Before filing an application, ask the employer and the competent Ticino authority which category matches the actual position. The SERI list helps define the scope; the competent authority confirms the requirements for the specific job.',
      ],
      collectiveAgreementParagraphs: [
        `The title “social educator” alone does not determine which collective agreement applies. Coverage can depend on the institution, the employer’s main activity and the position, so one agreement should not be attributed to every setting. [Source: SECO list of generally binding collective agreements](${SECO_GENERAL_SCOPE_CLAS}).`,
        `For private employment, SECO explains that each agreement defines its material and personal scope and applies to employment relationships within that scope. Different agreements may apply to separate business units with different activities. [Source: SECO — private employment-law FAQ (Italian)](${SECO_PRIVATE_LAW_FAQ.en}).`,
        'For a specific vacancy, check the employment contract, the institution’s activity and the agreement’s scope; ask the employer or competent joint commission if anything is unclear. SECO lists federal agreements declared generally binding.',
      ],
    },
    de: {
      recognitionHeading: 'Anerkennung je nach Funktion und Einrichtung',
      recognitionQuestion: 'Welche Anerkennung kann eine Sozialpädagogin oder ein Sozialpädagoge im Tessin benötigen?',
      recognitionParagraphs: [
        `Die SBFI-Liste führt die Soziale Arbeit mit heterogener kantonaler Reglementierung auf. Davon getrennt nennt sie pädagogisches Personal in Einrichtungen für Kinder, Jugendliche und junge Erwachsene als eidgenössisch reglementiert. Die Berufsbezeichnung «Sozialpädagoge» allein zeigt daher nicht, ob eine Anerkennung obligatorisch ist. [Quelle: SBFI-Liste der reglementierten Berufe, Mai 2025](${SEFRI_REGULATED_PROFESSIONS_LIST.de}).`,
        `Klären Sie Aufgaben und Einrichtung: Suchen Sie das Profil auf [recognition.swiss](${RECOGNITION_SWISS.de}) und fragen Sie die angegebene Behörde, ob die Stelle zur Sozialen Arbeit oder zu pädagogischen Aufgaben in einer Jugendeinrichtung gehört. Laut SBFI sollte eine positive Verfügung für Bereich B als Sozialpädagoge auch für Bereich A, Kinder- und Jugendeinrichtungen, gelten. Bei reglementierten Berufen ist die Anerkennung vor der Berufsausübung erforderlich; Ablauf und Unterlagen richten sich nach dem Profil. [Quelle: SBFI-FAQ zur Anerkennung](${SEFRI_RECOGNITION_FAQ.de}).`,
        'Klären Sie vor einem Gesuch mit dem Arbeitgeber und der zuständigen Tessiner Behörde, welche Kategorie auf die konkrete Stelle zutrifft. Die SBFI-Liste zeigt den Rahmen; die Behörde bestätigt die Anforderungen für die einzelne Stelle.',
      ],
      collectiveAgreementParagraphs: [
        `Aus der Berufsbezeichnung Sozialpädagoge lässt sich nicht allein ableiten, welcher GAV gilt. Die Unterstellung kann von der Einrichtung, der Haupttätigkeit des Arbeitgebers und der Stelle abhängen; ein GAV sollte daher nicht pauschal allen Einrichtungen zugeordnet werden. [Quelle: SECO — allgemeinverbindliche Gesamtarbeitsverträge](${SECO_GENERAL_SCOPE_CLAS}).`,
        `Für privatrechtliche Arbeitsverhältnisse erklärt das SECO, dass jeder GAV seinen sachlichen und persönlichen Geltungsbereich festlegt und nur innerhalb dieses Bereichs gilt. Bei getrennten Betriebsteilen mit unterschiedlichen Tätigkeiten können verschiedene GAV gelten. [Quelle: SECO — Rechtsquellen des privaten Arbeitsrechts](${SECO_PRIVATE_LAW_FAQ.de}).`,
        'Prüfen Sie bei einer konkreten Stelle den Arbeitsvertrag, die Tätigkeit der Einrichtung und den Geltungsbereich des GAV. Bei offenen Fragen wenden Sie sich an den Arbeitgeber oder die zuständige paritätische Kommission. SECO führt die eidgenössisch allgemeinverbindlichen GAV auf.',
      ],
    },
    fr: {
      recognitionHeading: 'Reconnaissance selon le poste et l’établissement',
      recognitionQuestion: 'Quelle reconnaissance un éducateur social peut-il devoir obtenir au Tessin ?',
      recognitionParagraphs: [
        `La liste du SEFRI indique que le travail social relève d’une réglementation cantonale hétérogène. Elle distingue le personnel chargé de tâches pédagogiques dans les institutions pour enfants, adolescents et jeunes adultes, classé comme réglementé au niveau fédéral. Le titre « éducateur social » ne permet donc pas, à lui seul, de savoir si la reconnaissance est obligatoire. [Source : liste SEFRI des professions réglementées, mai 2025](${SEFRI_REGULATED_PROFESSIONS_LIST.fr}).`,
        `Identifiez les tâches et l’établissement : recherchez le profil sur [recognition.swiss](${RECOGNITION_SWISS.fr}) et vérifiez auprès de l’autorité indiquée s’il relève du travail social ou de tâches pédagogiques dans une institution pour jeunes. Le SEFRI précise qu’une décision positive pour le domaine B comme éducateur social devrait aussi valoir pour le domaine A des institutions pour enfants et jeunes. La reconnaissance est exigée avant l’exercice d’une profession réglementée ; la procédure et les pièces dépendent du profil. [Source : FAQ du SEFRI sur la reconnaissance](${SEFRI_RECOGNITION_FAQ.fr}).`,
        'Avant de déposer un dossier, demandez à l’employeur et à l’autorité tessinoise compétente quelle catégorie correspond au poste concret. La liste du SEFRI aide à définir le périmètre ; l’autorité confirme les exigences applicables au poste.',
      ],
      collectiveAgreementParagraphs: [
        `Le titre d’éducateur social ne suffit pas à déterminer quelle CCT s’applique. Le champ dépend de l’établissement, de l’activité principale de l’employeur et du poste ; il ne faut donc pas attribuer une CCT unique à tous les contextes. [Source : SECO — CCT déclarées de force obligatoire](${SECO_GENERAL_SCOPE_CLAS}).`,
        `Pour les rapports de travail de droit privé, le SECO précise que chaque CCT définit son champ matériel et personnel et ne s’applique qu’aux rapports qui y entrent. Des accords différents peuvent s’appliquer à des unités séparées exerçant des activités distinctes. [Source : SECO — droit privé du travail](${SECO_PRIVATE_LAW_FAQ.fr}).`,
        'Pour un poste précis, vérifiez le contrat de travail, l’activité de l’établissement et le champ de la CCT ; en cas de doute, adressez-vous à l’employeur ou à la commission paritaire compétente. Le SECO répertorie les CCT fédérales déclarées de force obligatoire.',
      ],
    },
  },
  autista: {
    it: {
      recognitionHeading: 'Patente e certificato di capacità',
      recognitionQuestion: 'Per guidare professionalmente in Ticino servono patente svizzera o CQC?',
      recognitionParagraphs: [
        `Per il trasporto professionale di persone con veicoli D/D1 e di merci con C/C1 l’OAut prevede il certificato di capacità, salve le eccezioni dell’art. 3. L’art. 2 cpv. 3 riguarda chi è domiciliato fuori UE/AELS e lavora per un’impresa svizzera; l’art. 5 richiede il certificato secondo il diritto UE/AELS a chi risiede nell’UE/AELS o lavora per un’impresa lì stabilita. Un residente in Italia ricade nella prima condizione dell’art. 5, non nella regola sul certificato svizzero per residenti fuori UE/AELS. Non è un riconoscimento SEFRI generico del mestiere. [OAut, RS 741.521, testo vigente dal 1° luglio 2022, artt. 2, 3 e 5](${FEDLEX_OAUT}).`,
        `La patente segue regole separate: l’art. 42 cpv. 3bis lett. a OAC riguarda chi risiede in Svizzera da 12 mesi senza aver soggiornato all’estero per più di tre mesi consecutivi; la lett. b, in vigore dal 1° luglio 2025, riguarda in particolare patenti non UE/AELS usate professionalmente su veicoli svizzeri delle categorie C/D e sottocategorie C1/D1 o con permesso TPP. Il Ticino indica inoltre casi specifici per patenti UE/AELS con categorie professionali quando è detenuto o necessario il solo CQC svizzero, oltre a casi particolari. [OAC, RS 741.51, testo vigente dal 1° gennaio 2026, art. 42 cpv. 3bis](${FEDLEX_OAC}); [Sezione della circolazione TI](${TICINO_FOREIGN_LICENCE}).`,
        'Valuta domicilio, Stato che ha rilasciato la patente, categoria, tipo di trasporto e immatricolazione. Chiedi alla Sezione della circolazione ticinese quale attestato o licenza si applica; non dedurre una scadenza dal primo impiego in Svizzera.',
      ],
      collectiveAgreementParagraphs: [
        `Non si può dedurre un CCL valido per tutti gli autisti dal solo titolo: contano l’attività dell’impresa e il campo materiale e personale dell’accordo. [Fonte: SECO](${SECO_GENERAL_SCOPE_CLAS}).`,
        `Per i rapporti di lavoro privati, la SECO precisa che un CCL vincola solo i rapporti compresi nel suo campo; possono applicarsi accordi diversi a settori o unità aziendali distinti. [Fonte: SECO — fonti del diritto del lavoro privato](${SECO_PRIVATE_LAW_FAQ.it}).`,
        'Per l’offerta concreta verifica il settore del datore, le mansioni e il contratto indicato. Consulta l’elenco SECO e chiedi alla commissione paritetica competente se il perimetro non è chiaro.',
      ],
    },
    en: {
      recognitionHeading: 'Driving licence and capacity certificate',
      recognitionQuestion: 'Does professional driving in Ticino require a Swiss licence or CQC?',
      recognitionParagraphs: [
        `For professional passenger transport in D/D1 vehicles and goods transport in C/C1, OAut provides for a capacity certificate, subject to Article 3 exceptions. Article 2(3) concerns drivers who live outside the EU/EFTA and work for a Swiss company; Article 5 requires the certificate under EU/EFTA rules for drivers resident in the EU/EFTA or employed by a company there. A driver resident in Italy falls under Article 5’s residence rule, not the Swiss-certificate rule for residents outside the EU/EFTA. This is separate from general recognition of the occupation by SERI. [OAut, SR 741.521, text in force from 1 July 2022, Articles 2, 3 and 5](${FEDLEX_OAUT}).`,
        `Licence exchange is separate: Article 42(3bis)(a) OAC concerns people resident in Switzerland for 12 months who have not spent more than three consecutive months abroad during that period. Letter (b), in force since 1 July 2025, concerns in particular non-EU/EFTA licences used professionally on Swiss-registered C/D or C1/D1 vehicles, or vehicles requiring a professional passenger-transport permit (TPP). Ticino also lists specific cases for EU/EFTA licences with professional categories when only a Swiss CQC is held or required, as well as other special cases. [OAC, SR 741.51, text in force from 1 January 2026, Article 42(3bis)](${FEDLEX_OAC}); [Ticino road traffic office](${TICINO_FOREIGN_LICENCE}).`,
        'Check residence, licence-issuing country, category, transport type and vehicle registration with the Ticino road traffic office. Do not infer an exchange deadline from the first Swiss job.',
      ],
      collectiveAgreementParagraphs: [
        `A collective agreement cannot be inferred for every driver from the job title. Coverage depends on the company’s activity and the agreement’s material and personal scope. [Source: SECO](${SECO_GENERAL_SCOPE_CLAS}).`,
        `For private employment, SECO says an agreement binds employment relationships within its defined scope; separate sectors or business units may have different agreements. [Source: SECO — private employment-law FAQ (Italian)](${SECO_PRIVATE_LAW_FAQ.en}).`,
        'For a vacancy, check the employer’s sector, duties and stated contract. Consult the SECO list and ask the competent joint commission if the scope is unclear.',
      ],
    },
    de: {
      recognitionHeading: 'Führerausweis und Fähigkeitsausweis',
      recognitionQuestion: 'Braucht man für berufliches Fahren im Tessin einen Schweizer Führerausweis oder CQC?',
      recognitionParagraphs: [
        `Für gewerbliche Personentransporte mit D/D1 und Gütertransporte mit C/C1 sieht die OAut einen Fähigkeitsausweis vor, vorbehaltlich der Ausnahmen nach Artikel 3. Artikel 2 Absatz 3 betrifft Personen mit Wohnsitz ausserhalb EU/EFTA, die bei einem Schweizer Unternehmen arbeiten; Artikel 5 verlangt den Nachweis nach EU/EFTA-Recht von Personen mit Wohnsitz in der EU/EFTA oder Anstellung bei einem dort niedergelassenen Unternehmen. Wer in Italien wohnt, fällt unter die Wohnsitzregel in Artikel 5 und nicht unter die Schweizer-Ausweis-Regel für Personen ausserhalb EU/EFTA. Dies ist keine allgemeine Anerkennung des Berufs durch das SBFI. [OAut, SR 741.521, Fassung seit 1. Juli 2022, Artikel 2, 3 und 5](${FEDLEX_OAUT}).`,
        `Der Führerausweis folgt eigenen Regeln: Artikel 42 Absatz 3bis Buchstabe a VZV betrifft Personen, die seit zwölf Monaten in der Schweiz wohnen und sich während dieser Zeit nicht länger als drei Monate in Folge im Ausland aufgehalten haben. Buchstabe b gilt seit 1. Juli 2025 und betrifft insbesondere Nicht-EU/EFTA-Ausweise für berufliche Fahrten mit in der Schweiz zugelassenen Fahrzeugen der Kategorien C/D und Unterkategorien C1/D1 oder mit einer Bewilligung für berufsmässigen Personentransport (TPP). Das Tessin nennt für EU/EFTA-Ausweise mit Berufskategorien zudem bestimmte Fälle, in denen nur der Schweizer Fähigkeitsausweis gehalten oder benötigt wird, sowie besondere Fälle. [VZV, SR 741.51, Fassung seit 1. Januar 2026, Artikel 42 Absatz 3bis](${FEDLEX_OAC}); [Strassenverkehrsamt Tessin](${TICINO_FOREIGN_LICENCE}).`,
        'Prüfen Sie Wohnsitz, Ausstellerstaat, Kategorie, Transportart und Fahrzeugzulassung beim Tessiner Strassenverkehrsamt. Leiten Sie keine Umtauschfrist aus dem ersten Schweizer Arbeitsverhältnis ab.',
      ],
      collectiveAgreementParagraphs: [
        `Aus der Berufsbezeichnung Fahrer lässt sich kein GAV für alle Stellen ableiten. Entscheidend sind Tätigkeit des Betriebs und sachlicher sowie persönlicher Geltungsbereich. [Quelle: SECO](${SECO_GENERAL_SCOPE_CLAS}).`,
        `Für privatrechtliche Arbeitsverhältnisse bindet laut SECO ein GAV nur innerhalb seines Geltungsbereichs; getrennte Branchen oder Betriebsteile können verschiedenen Verträgen unterstehen. [Quelle: SECO — Rechtsquellen des privaten Arbeitsrechts](${SECO_PRIVATE_LAW_FAQ.de}).`,
        'Prüfen Sie Branche, Aufgaben und genannten Vertrag. Nutzen Sie die SECO-Liste und fragen Sie bei Unklarheit die zuständige paritätische Kommission.',
      ],
    },
    fr: {
      recognitionHeading: 'Permis de conduire et certificat de capacité',
      recognitionQuestion: 'La conduite professionnelle au Tessin exige-t-elle un permis suisse ou une CQC ?',
      recognitionParagraphs: [
        `Pour le transport professionnel de personnes en D/D1 et de marchandises en C/C1, l’OAut prévoit un certificat de capacité, sous réserve des exceptions de l’article 3. L’article 2, alinéa 3, concerne les conducteurs domiciliés hors UE/AELE et employés par une entreprise suisse ; l’article 5 exige le certificat selon le droit UE/AELE pour les personnes domiciliées dans l’UE/AELE ou employées par une entreprise qui y est établie. Une personne domiciliée en Italie relève de la règle de résidence de l’article 5, pas de celle du certificat suisse pour les résidents hors UE/AELE. Il ne s’agit pas d’une reconnaissance générale du métier par le SEFRI. [OAut, RS 741.521, texte en vigueur depuis le 1er juillet 2022, articles 2, 3 et 5](${FEDLEX_OAUT}).`,
        `L’échange du permis est distinct : l’article 42, alinéa 3bis, lettre a, OAC vise les personnes domiciliées en Suisse depuis douze mois qui n’ont pas séjourné plus de trois mois consécutifs à l’étranger durant cette période. La lettre b, en vigueur depuis le 1er juillet 2025, concerne notamment les permis hors UE/AELE utilisés professionnellement sur des véhicules suisses des catégories C/D et sous-catégories C1/D1 ou nécessitant une autorisation de transport professionnel de personnes (TPP). Le Tessin indique aussi des cas précis pour les permis UE/AELE avec catégories professionnelles lorsque seule la CQC suisse est détenue ou nécessaire, ainsi que d’autres cas particuliers. [OAC, RS 741.51, texte en vigueur depuis le 1er janvier 2026, art. 42, al. 3bis](${FEDLEX_OAC}) ; [service tessinois de la circulation](${TICINO_FOREIGN_LICENCE}).`,
        'Vérifiez domicile, pays de délivrance, catégorie, transport et immatriculation auprès du service tessinois de la circulation. Ne déduisez pas de délai d’échange de la date du premier emploi suisse.',
      ],
      collectiveAgreementParagraphs: [
        `Le titre de chauffeur ne permet pas de conclure qu’une CCT s’applique à tous les postes. Le champ dépend de l’activité de l’entreprise et de l’accord. [Source : SECO](${SECO_GENERAL_SCOPE_CLAS}).`,
        `Pour les rapports de travail de droit privé, le SECO précise qu’une CCT ne lie que les rapports compris dans son champ défini ; des secteurs ou unités distincts peuvent relever d’accords différents. [Source : SECO — droit privé du travail](${SECO_PRIVATE_LAW_FAQ.fr}).`,
        'Pour une offre, vérifiez le secteur de l’employeur, les tâches et le contrat indiqué. Consultez la liste du SECO et demandez à la commission paritaire si le champ est incertain.',
      ],
    },
  },
  muratore: {
    it: {
      recognitionHeading: 'Riconoscimento del titolo e permessi specifici',
      recognitionQuestion: 'Serve il riconoscimento SEFRI per lavorare come muratore in Ticino?',
      recognitionParagraphs: [
        `Nell’elenco SEFRI di maggio 2025 non compare una voce generale per il mestiere di muratore. L’elenco include invece attività edilizie specifiche e autorità diverse; l’assenza di una voce generica non risolve i requisiti di ogni mansione o autorizzazione. [Fonte: SEFRI, elenco delle professioni regolamentate, maggio 2025](${SEFRI_REGULATED_PROFESSIONS_LIST.it}).`,
        `Non dedurre quindi un obbligo generale di riconoscimento SEFRI per ogni assunzione da muratore e non presumere che il titolo italiano sia riconosciuto automaticamente. Cerca il profilo su [riconoscimento.swiss](${RECOGNITION_SWISS.it}); per attività specialistiche o autorizzazioni cantonali verifica con l’autorità indicata e con il datore.` ,
        'Documenta qualifica ed esperienza e separa il riconoscimento del titolo dagli attestati di sicurezza o dai permessi richiesti per attrezzature e mansioni specifiche. La procedura si determina in base alle attività effettive del posto.',
      ],
      collectiveAgreementParagraphs: [
        `Il CNM dell’edilizia e del genio civile ha portata nazionale, ma l’obbligatorietà generale vale nel suo campo d’applicazione e prevede eccezioni per alcuni rami nei Cantoni Ginevra e Vaud. [Fonte: SECO, elenco aggiornato](${SECO_GENERAL_SCOPE_CLAS}).`,
        `Il decreto delimita l’applicazione in base all’attività principale dell’impresa e alle categorie di lavoratori comprese; non stabilisce che ogni mansione edilizia ricada sempre nel CNM. [Decreto CNM del 4 novembre 2025](${CNM_DECREE}).`,
        'Per verificare una posizione controlla attività principale del datore, mansioni e campo personale del CNM. In Ticino l’ambito va accertato sul contratto e sul decreto applicabile, senza dedurre “nessuna deroga” dal solo titolo di muratore.',
      ],
    },
    en: {
      recognitionHeading: 'Diploma recognition and task-specific permits',
      recognitionQuestion: 'Does a mason need SERI recognition to work in Ticino?',
      recognitionParagraphs: [
        `The SERI list of May 2025 has no general entry for masonry work. It does list specific construction activities under different authorities; the absence of a general entry does not settle every task or permit requirement. [Source: SERI regulated-professions list, May 2025](${SEFRI_REGULATED_PROFESSIONS_LIST.en}).`,
        `Do not infer a general SERI recognition requirement for every mason job, and do not assume an Italian qualification is automatically recognised. Search the profile on [recognition.swiss](${RECOGNITION_SWISS.en}); for specialist duties or cantonal permits, check with the listed authority and employer.`,
        'Document your qualification and experience separately from safety certificates or permits required for particular equipment and duties. The applicable procedure depends on the actual work in the vacancy.',
      ],
      collectiveAgreementParagraphs: [
        `The main-construction collective agreement (CNM) has nationwide territorial scope, but its generally binding provisions apply within its defined scope and have exceptions for some branches in Geneva and Vaud. [Source: current SECO list](${SECO_GENERAL_SCOPE_CLAS}).`,
        `The decree defines coverage by the company’s main activity and the workers included; it does not say every construction task is always covered. [CNM decree of 4 November 2025](${CNM_DECREE}).`,
        'For a vacancy, check the employer’s main activity, duties and the CNM’s personal scope. Verify the specific contract and decree; the job title “mason” does not establish that there are no exceptions.',
      ],
    },
    de: {
      recognitionHeading: 'Diplomanerkennung und tätigkeitsbezogene Bewilligungen',
      recognitionQuestion: 'Müssen Maurerinnen und Maurer für eine Stelle im Tessin ihr Diplom beim SBFI anerkennen lassen?',
      recognitionParagraphs: [
        `Die SBFI-Liste vom Mai 2025 enthält keinen allgemeinen Eintrag für Maurerarbeiten. Sie führt bestimmte Bautätigkeiten mit unterschiedlichen zuständigen Behörden auf; das Fehlen eines allgemeinen Eintrags klärt nicht jede Aufgabe oder Bewilligung. [Quelle: SBFI-Liste der reglementierten Berufe, Mai 2025](${SEFRI_REGULATED_PROFESSIONS_LIST.de}).`,
        `Leiten Sie daraus keine allgemeine SBFI-Anerkennungspflicht für jede Maurerstelle ab und nehmen Sie keine automatische Anerkennung eines italienischen Abschlusses an. Suchen Sie das Profil auf [recognition.swiss](${RECOGNITION_SWISS.de}); klären Sie Spezialaufgaben oder kantonale Bewilligungen mit der angegebenen Behörde und dem Arbeitgeber.`,
        'Dokumentieren Sie Abschluss und Erfahrung getrennt von Sicherheitsnachweisen oder Bewilligungen für bestimmte Geräte und Aufgaben. Das Verfahren richtet sich nach der konkreten Tätigkeit der Stelle.',
      ],
      collectiveAgreementParagraphs: [
        `Der LMV/CNM des Bauhauptgewerbes gilt territorial in der ganzen Schweiz. Seine allgemeinverbindlichen Bestimmungen gelten jedoch innerhalb des definierten Geltungsbereichs; für einige Branchen in Genf und Waadt bestehen Ausnahmen. [Quelle: aktuelle SECO-Liste](${SECO_GENERAL_SCOPE_CLAS}).`,
        `Das Dekret bestimmt die Unterstellung nach der Haupttätigkeit des Betriebs und den einbezogenen Arbeitnehmern; nicht jede Bautätigkeit fällt automatisch darunter. [CNM-Dekret vom 4. November 2025](${CNM_DECREE}).`,
        'Prüfen Sie bei einer Stelle die Haupttätigkeit des Arbeitgebers, die Aufgaben und den persönlichen Geltungsbereich des LMV. Vertrag und Dekret sind massgeblich; aus der Bezeichnung Maurer folgt nicht «ohne Ausnahmen».',
      ],
    },
    fr: {
      recognitionHeading: 'Reconnaissance du diplôme et autorisations liées aux tâches',
      recognitionQuestion: 'Un maçon doit-il faire reconnaître son diplôme par le SEFRI pour travailler au Tessin ?',
      recognitionParagraphs: [
        `La liste SEFRI de mai 2025 ne contient pas d’entrée générale pour le métier de maçon. Elle répertorie certaines activités de construction relevant d’autorités différentes ; l’absence d’une entrée générale ne tranche pas toutes les tâches ni les autorisations. [Source : liste SEFRI des professions réglementées, mai 2025](${SEFRI_REGULATED_PROFESSIONS_LIST.fr}).`,
        `N’en déduisez pas une obligation générale de reconnaissance SEFRI pour tout poste de maçon et ne supposez pas une reconnaissance automatique du diplôme italien. Recherchez le profil sur [recognition.swiss](${RECOGNITION_SWISS.fr}) ; vérifiez les tâches spécialisées et permis cantonaux auprès de l’autorité indiquée et de l’employeur.`,
        'Documentez la qualification et l’expérience séparément des attestations de sécurité ou permis liés à des équipements et tâches particuliers. La procédure dépend du travail réellement demandé.',
      ],
      collectiveAgreementParagraphs: [
        `La CNM du gros œuvre a une portée territoriale nationale, mais ses dispositions déclarées de force obligatoire s’appliquent dans son champ défini et certaines branches des cantons de Genève et Vaud font exception. [Source : liste SECO actuelle](${SECO_GENERAL_SCOPE_CLAS}).`,
        `Le décret délimite la couverture selon l’activité principale de l’entreprise et les travailleurs concernés ; il ne rend pas chaque tâche de construction automatiquement assujettie. [Décret CNM du 4 novembre 2025](${CNM_DECREE}).`,
        'Pour une offre, vérifiez l’activité principale de l’employeur, les tâches et le champ personnel de la CNM. Consultez le contrat et le décret applicable ; le titre de maçon ne permet pas de conclure à l’absence de toute exception.',
      ],
    },
  },
  elettricista: {
    it: {
      recognitionHeading: 'Riconoscimento e autorizzazioni secondo l’attività',
      recognitionQuestion: 'Quali autorizzazioni servono a un elettricista installatore in Ticino?',
      recognitionParagraphs: [
        `La lista SEFRI indica l’elettricista (controllore, installatore o operaio) sotto l’autorità ESTI. L’OIBT richiede un’autorizzazione per specifici lavori d’installazione; il titolo generico non significa che ogni mansione richieda la stessa autorizzazione. [SEFRI, elenco maggio 2025](${SEFRI_REGULATED_PROFESSIONS_LIST.it}); [OIBT, artt. 6 e 10](${FEDLEX_OIBT}).`,
        `Chi ha una formazione estera e vuole esercitare stabilmente una professione elettrotecnica regolamentata deve chiedere a ESTI il riconoscimento di equivalenza. Per prestazioni temporanee di fornitori UE/AELS è prevista una dichiarazione SEFRI e la verifica delle qualifiche da parte di ESTI. [Fonte: ESTI — qualifiche estere](${ESTI_FOREIGN_QUALIFICATIONS}).`,
        'Prima di presentare la domanda, confronta responsabilità e compiti dell’offerta con il tipo di autorizzazione OIBT. Per il caso individuale, verifica con ESTI se serve il riconoscimento del titolo, una licenza d’installazione o un’autorizzazione limitata.',
      ],
      collectiveAgreementParagraphs: [
        `Il titolo di elettricista non determina da solo quale CCL copra la posizione: occorre verificare attività dell’impresa e campo definito dal contratto. [Fonte: SECO](${SECO_GENERAL_SCOPE_CLAS}).`,
        `Per i rapporti di lavoro privati, un CCL si applica ai rapporti compresi nel suo campo materiale e personale; per attività o unità aziendali distinte possono valere accordi differenti. [Fonte: SECO — fonti del diritto del lavoro privato](${SECO_PRIVATE_LAW_FAQ.it}).`,
        'Controlla nel contratto quale accordo è richiamato e confronta le mansioni con il campo d’applicazione pubblicato. Per dubbi, chiedi al datore o alla commissione paritetica competente.',
      ],
    },
    en: {
      recognitionHeading: 'Recognition and authorisation depend on the task',
      recognitionQuestion: 'Which authorisations may an electrical installer need in Ticino?',
      recognitionParagraphs: [
        `The SERI list places electricians (inspectors, installers or workers) under ESTI. OIBT requires an authorisation for specific installation work; the generic job title does not mean every task needs the same authorisation. [SERI list, May 2025](${SEFRI_REGULATED_PROFESSIONS_LIST.en}); [OIBT, Articles 6 and 10](${FEDLEX_OIBT}).`,
        `A person with foreign training who intends to practise a regulated electrotechnical profession on a permanent basis must apply to ESTI for equivalence recognition. EU/EFTA service providers have a separate SERI declaration procedure, with qualifications checked by ESTI. [Source: ESTI foreign qualifications](${ESTI_FOREIGN_QUALIFICATIONS}).`,
        'Before applying, compare the vacancy’s duties and responsibility with the relevant OIBT authorisation. Ask ESTI whether the specific case requires diploma recognition, an installation licence or a limited authorisation.',
      ],
      collectiveAgreementParagraphs: [
        `The title “electrician” alone does not determine which collective agreement covers a job. Check the company’s activity and the agreement’s defined scope. [Source: SECO](${SECO_GENERAL_SCOPE_CLAS}).`,
        `For private employment, an agreement applies to employment relationships within its material and personal scope; separate activities or business units may have different agreements. [Source: SECO — private employment-law FAQ (Italian)](${SECO_PRIVATE_LAW_FAQ.en}).`,
        'Check which agreement the contract refers to and compare the duties with its published scope. Ask the employer or competent joint commission if needed.',
      ],
    },
    de: {
      recognitionHeading: 'Anerkennung und Bewilligung je nach Tätigkeit',
      recognitionQuestion: 'Welche Bewilligungen braucht ein Elektroinstallateur im Tessin?',
      recognitionParagraphs: [
        `Die SBFI-Liste führt Elektriker (Kontrolleur, Installateur oder Arbeiter) unter der Zuständigkeit des ESTI auf. Die NIV verlangt für bestimmte Installationsarbeiten eine Bewilligung; die allgemeine Berufsbezeichnung bedeutet nicht, dass jede Aufgabe dieselbe Bewilligung erfordert. [SBFI-Liste, Mai 2025](${SEFRI_REGULATED_PROFESSIONS_LIST.de}); [NIV, Artikel 6 und 10](${FEDLEX_OIBT}).`,
        `Wer eine ausländische Ausbildung abgeschlossen hat und dauerhaft einen reglementierten elektrotechnischen Beruf ausüben will, muss beim ESTI die Gleichwertigkeitsanerkennung beantragen. Für vorübergehende Dienstleistungen von EU/EFTA-Anbietern gilt ein separates SBFI-Meldeverfahren mit Qualifikationsprüfung durch das ESTI. [Quelle: ESTI — ausländische Qualifikationen](${ESTI_FOREIGN_QUALIFICATIONS}).`,
        'Vergleichen Sie vor einem Gesuch Aufgaben und Verantwortung der Stelle mit der nötigen NIV-Bewilligung. Klären Sie mit dem ESTI, ob Anerkennung des Abschlusses, Installationsbewilligung oder eine eingeschränkte Bewilligung erforderlich ist.',
      ],
      collectiveAgreementParagraphs: [
        `Aus der Berufsbezeichnung Elektriker lässt sich nicht allein ableiten, welcher GAV gilt. Entscheidend sind die Tätigkeit des Betriebs und der definierte Vertragsgeltungsbereich. [Quelle: SECO](${SECO_GENERAL_SCOPE_CLAS}).`,
        `Für privatrechtliche Arbeitsverhältnisse gilt ein GAV innerhalb seines sachlichen und persönlichen Geltungsbereichs; für getrennte Tätigkeiten oder Betriebsteile können andere Verträge gelten. [Quelle: SECO — Rechtsquellen des privaten Arbeitsrechts](${SECO_PRIVATE_LAW_FAQ.de}).`,
        'Prüfen Sie den im Vertrag genannten GAV und vergleichen Sie die Aufgaben mit dessen veröffentlichtem Geltungsbereich. Fragen Sie bei Bedarf den Arbeitgeber oder die zuständige paritätische Kommission.',
      ],
    },
    fr: {
      recognitionHeading: 'Reconnaissance et autorisations selon l’activité',
      recognitionQuestion: 'Quelles autorisations un électricien installateur peut-il devoir obtenir au Tessin ?',
      recognitionParagraphs: [
        `La liste SEFRI place l’électricien (contrôleur, installateur ou ouvrier) sous l’autorité de l’ESTI. L’OIBT exige une autorisation pour certains travaux d’installation ; le titre général ne signifie pas que chaque tâche requiert la même autorisation. [Liste SEFRI, mai 2025](${SEFRI_REGULATED_PROFESSIONS_LIST.fr}) ; [OIBT, articles 6 et 10](${FEDLEX_OIBT}).`,
        `La personne formée à l’étranger qui veut exercer durablement une profession électrotechnique réglementée doit demander à l’ESTI la reconnaissance d’équivalence. Les prestataires UE/AELE ont une procédure de déclaration SEFRI distincte, avec vérification des qualifications par l’ESTI. [Source : ESTI — qualifications étrangères](${ESTI_FOREIGN_QUALIFICATIONS}).`,
        'Avant une demande, comparez les tâches et responsabilités du poste à l’autorisation OIBT concernée. Vérifiez auprès de l’ESTI si le cas exige la reconnaissance du diplôme, une autorisation d’installation ou une autorisation limitée.',
      ],
      collectiveAgreementParagraphs: [
        `Le titre d’électricien ne permet pas, à lui seul, de déterminer quelle CCT couvre un poste. Vérifiez l’activité de l’entreprise et le champ défini par l’accord. [Source : SECO](${SECO_GENERAL_SCOPE_CLAS}).`,
        `Pour les rapports de travail de droit privé, une CCT s’applique aux rapports compris dans son champ matériel et personnel ; des activités ou unités distinctes peuvent relever d’accords différents. [Source : SECO — droit privé du travail](${SECO_PRIVATE_LAW_FAQ.fr}).`,
        'Vérifiez la CCT mentionnée dans le contrat et comparez les tâches à son champ publié. En cas de doute, demandez à l’employeur ou à la commission paritaire compétente.',
      ],
    },
  },
};

// ─────────────────────────────────────────────────────────────────
// Per-locale shell copy (H1 template, breadcrumbs, labels).
// ─────────────────────────────────────────────────────────────────

interface LocaleShell {
  /**
   * `liveCount` is the live aggregate, already in scope where these are
   * called. It must stay zero-aware: a page with no openings falls back to the
   * countless form rather than advertising "0 offerte" (#5365).
   */
  titleTemplate: (role: string, liveCount: number) => string;
  descriptionTemplate: (role: string, median: number, year: number, liveCount: number) => string;
  h1Template: (role: string) => string;
  ledeTemplate: (strings: ProfessionStrings, median: number, sector: string, year: number, jobs: number) => string;
  updatedLabel: string;
  breadcrumbHome: string;
  breadcrumbJobs: string;
  ctaJobs: string;
  ctaSimulator: string;
  relatedLabel: string;
  faqTitle: string;
  sectionHeadings: ProfessionLandingCopy['sectionHeadings'];
  tableHeadings: ProfessionLandingCopy['tableHeadings'];
  employersTableTitle: string;
  employersTableNote: string;
  sourcesLabel: string;
  // ── Template B additions ───────────────────────────────────────────────
  /** Dense lede that lists 3 numbers (count · CHF · fresh) under the H1. */
  denseLedeTemplate: (parts: {
    role: string;
    live: number;
    fresh30: number;
    median: number;
    sector: string;
    year: number;
  }) => string;
  /** Eyebrow line above the H1 (e.g. "Mestiere · Ticino · 2026"). */
  eyebrow: string;
  statTileLiveLabel: string;
  statTileSalaryLabel: string;
  statTileFreshLabel: string;
  statSalaryValueFmt: (n: number) => string;
  statFreshValueFmt: (n: number) => string;
  primaryCtaLabel: string;
  featuredJobsTitle: string;
  featuredJobsCtaAll: (n: number) => string;
  featuredJobsEmpty: string;
  employerGridTitle: string;
  /** Heading that introduces the long-form prose block at the bottom. */
  approfondisciHeading: string;
  jobPostedLabel: (daysAgo: number) => string;
  jobSalaryFmt: (min: number | null, max: number | null) => string;
}

const IT_SHELL: LocaleShell = {
  // Someone searching "lavoro ticino autista" wants openings, not a guide.
  // The live count says both "there is something here" and "this is current",
  // which is what a guide-shaped title failed to do at position 5,7.
  titleTemplate: (role, liveCount) =>
    `Lavoro da ${role} in Ticino: ${liveCount} ${liveCount === 1 ? 'offerta' : 'offerte'}`,
  // Keep the live count, salary estimate, CCL and Italian-title recognition
  // complete inside the shared 150-character SERP budget.
  descriptionTemplate: (role, median, year, liveCount) =>
    liveCount > 0
      ? `${liveCount} ${liveCount === 1 ? 'offerta' : 'offerte'} per ${role} in Ticino (${buildMonthYearLabel('it')}). Mediana UST ${year}: CHF ${median.toLocaleString('it-CH')}/mese lordo, dato settoriale.`
      : `Per ${role} in Ticino: nessuna offerta. Mediana UST ${year}: CHF ${median.toLocaleString('it-CH')}/mese lordo, dato settoriale.`,
  h1Template: (role) => `Lavoro da ${role} in Ticino: guida per frontalieri`,
  ledeTemplate: (s, median, sector, year, jobs) =>
    jobs > 0
      ? `Stai cercando ${s.descriptor}? ${sector.charAt(0).toUpperCase()}${sector.slice(1)} la mediana lorda mensile standardizzata UST ${year} è CHF ${median.toLocaleString('it-CH')}; non descrive il solo mestiere. ${jobs === 1 ? '1 posizione attiva' : `${jobs} posizioni attive`} di recente. ${s.roleSummary}`
      : `Stai cercando ${s.descriptor}? Non risultano posizioni attive di recente. ${sector.charAt(0).toUpperCase()}${sector.slice(1)} la mediana lorda mensile standardizzata UST ${year} è CHF ${median.toLocaleString('it-CH')}; non è una tariffa del mestiere. ${s.roleSummary}`,
  updatedLabel: 'Aggiornato',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Lavoro Ticino',
  ctaJobs: 'Vedi offerte in Ticino',
  ctaSimulator: 'Calcola il tuo stipendio netto',
  relatedLabel: 'Risorse collegate',
  faqTitle: 'Domande frequenti',
  sectionHeadings: {
    context: 'Il mestiere in Ticino: domanda, lingue, caratteristiche',
    recognition: 'Riconoscimento del titolo italiano',
    ccl: 'CCL e inquadramento contrattuale',
    salary: 'Mediana mensile del settore',
    employers: 'Datori citati negli annunci del Ticino',
    permits: 'Permesso G vs B: cosa scegliere',
    application: 'Come candidarsi con successo',
  },
  tableHeadings: {
    employer: 'Datore di lavoro',
    city: 'Località dell’annuncio',
    status: 'Annuncio',
    typicalRoles: 'Tipologie di ruolo',
    salaryLabel: 'Mediana del settore (CHF lordi/mese)',
  },
  employersTableTitle: 'Datori citati negli annunci del Ticino',
  employersTableNote:
    `Datori e località provengono dallo stesso annuncio. Le offerte scadute negli ultimi ${PROFESSION_FLOOR_GRACE_DAYS} giorni sono indicate separatamente.`,
  sourcesLabel: 'Fonti ufficiali',
  denseLedeTemplate: ({ role, live, fresh30, median, sector, year }) =>
    live > 0
      ? `${live === 1 ? '1 posizione aperta' : `${live} posizioni aperte`} per ${role} in Ticino · ${fresh30} ${fresh30 === 1 ? 'nuova' : 'nuove'} di recente · mediana UST ${year}: CHF ${median.toLocaleString('it-CH')}/mese ${sector}.`
      : `Nessuna posizione aperta al momento per ${role} in Ticino · mediana UST ${year}: CHF ${median.toLocaleString('it-CH')}/mese ${sector}.`,
  eyebrow: 'Mestiere · Ticino',
  statTileLiveLabel: 'Offerte aperte',
  statTileSalaryLabel: 'Mediana settore · UST',
  statTileFreshLabel: 'Nuove (30 gg)',
  statSalaryValueFmt: (n) => `CHF ${n.toLocaleString('it-CH')}/mese`,
  statFreshValueFmt: (n) => `${n} ${n === 1 ? 'nuova' : 'nuove'}`,
  primaryCtaLabel: 'Calcola il tuo netto come frontaliere',
  featuredJobsTitle: 'Offerte di lavoro',
  featuredJobsCtaAll: (n) => (n > 0 ? `Apri la lista completa nel job board →` : 'Vai al job board completo →'),
  featuredJobsEmpty: 'Nessuna offerta indicizzata in questo momento — controlla il job board completo.',
  employerGridTitle: 'Datori citati negli annunci ticinesi',
  approfondisciHeading: 'La professione in Ticino',
  jobPostedLabel: (d) =>
    d <= 0 ? 'Pubblicata oggi' : d === 1 ? 'Pubblicata ieri' : `Pubblicata ${d} giorni fa`,
  jobSalaryFmt: (min, max) => {
    if (min && max) return `CHF ${min.toLocaleString('it-CH')}–${max.toLocaleString('it-CH')}/anno`;
    if (min) return `Da CHF ${min.toLocaleString('it-CH')}/anno`;
    if (max) return `Fino a CHF ${max.toLocaleString('it-CH')}/anno`;
    return '';
  },
};

const EN_SHELL: LocaleShell = {
  titleTemplate: (role, liveCount) =>
    `${role.charAt(0).toUpperCase()}${role.slice(1)} jobs Ticino: ${liveCount} ${liveCount === 1 ? 'opening' : 'openings'}`,
  descriptionTemplate: (role, median, year, liveCount) =>
    liveCount > 0
      ? `${liveCount} ${role} ${liveCount === 1 ? 'job' : 'jobs'} in Ticino (${buildMonthYearLabel('en')}). FSO ${year} sector median: CHF ${median.toLocaleString('en-CH')}/month gross.`
      : `${role} jobs in Ticino: no current openings. FSO ${year} sector median: CHF ${median.toLocaleString('en-CH')}/month gross, not profession-specific.`,
  h1Template: (role) =>
    `${role.charAt(0).toUpperCase()}${role.slice(1)} jobs in Ticino: cross-border guide`,
  ledeTemplate: (s, median, sector, year, jobs) =>
    jobs > 0
      ? `Looking for ${s.descriptor}? The FSO ${year} standardised gross monthly median ${sector} is CHF ${median.toLocaleString('en-CH')}; it does not describe this profession alone. ${jobs === 1 ? '1 recent opening is' : `${jobs} recent openings are`} listed. ${s.roleSummary}`
      : `Looking for ${s.descriptor}? No recent openings are listed at the moment. The FSO ${year} standardised gross monthly median ${sector} is CHF ${median.toLocaleString('en-CH')}; it is not a profession-specific salary. ${s.roleSummary}`,
  updatedLabel: 'Updated',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Ticino jobs',
  ctaJobs: 'See Ticino openings',
  ctaSimulator: 'Compute your net salary',
  relatedLabel: 'Related resources',
  faqTitle: 'Frequently asked questions',
  sectionHeadings: {
    context: 'The role in Ticino: demand, languages, profile',
    recognition: 'Italian diploma recognition',
    ccl: 'Collective agreement and contract framework',
    salary: 'Sector monthly median',
    employers: 'Employers named in Ticino listings',
    permits: 'G-permit vs B-permit',
    application: 'How to apply',
  },
  tableHeadings: {
    employer: 'Employer',
    city: 'Listing location',
    status: 'Listing status',
    typicalRoles: 'Typical roles',
    salaryLabel: 'Sector median (gross CHF/month)',
  },
  employersTableTitle: 'Employers named in Ticino listings',
  employersTableNote:
    `Each employer and location comes from the same listing. Listings expired in the last ${PROFESSION_FLOOR_GRACE_DAYS} days are labelled separately.`,
  sourcesLabel: 'Official sources',
  denseLedeTemplate: ({ role, live, fresh30, median, sector, year }) =>
    live > 0
      ? `${live} open ${role} ${live === 1 ? 'job' : 'jobs'} in Ticino · ${fresh30} recent · FSO ${year} median: CHF ${median.toLocaleString('en-CH')}/month ${sector}.`
      : `No current ${role} openings in Ticino · FSO ${year} median: CHF ${median.toLocaleString('en-CH')}/month ${sector}.`,
  eyebrow: 'Profession · Ticino',
  statTileLiveLabel: 'Open positions',
  statTileSalaryLabel: 'FSO sector median',
  statTileFreshLabel: 'New (30 days)',
  statSalaryValueFmt: (n) => `CHF ${n.toLocaleString('en-CH')}/month`,
  statFreshValueFmt: (n) => `${n} new`,
  primaryCtaLabel: 'Calculate your cross-border net',
  featuredJobsTitle: 'Available openings',
  featuredJobsCtaAll: () => 'Open the full list in the job board →',
  featuredJobsEmpty: 'No indexed openings right now — check the full job board.',
  employerGridTitle: 'Employers named in Ticino listings',
  approfondisciHeading: 'The profession in Ticino',
  jobPostedLabel: (d) =>
    d <= 0 ? 'Posted today' : d === 1 ? 'Posted yesterday' : `Posted ${d} days ago`,
  jobSalaryFmt: (min, max) => {
    if (min && max) return `CHF ${min.toLocaleString('en-CH')}–${max.toLocaleString('en-CH')}/year`;
    if (min) return `From CHF ${min.toLocaleString('en-CH')}/year`;
    if (max) return `Up to CHF ${max.toLocaleString('en-CH')}/year`;
    return '';
  },
};

const DE_SHELL: LocaleShell = {
  titleTemplate: (role, liveCount) =>
    `${role} im Tessin: ${liveCount} ${liveCount === 1 ? 'Stelle' : 'Stellen'}`,
  descriptionTemplate: (role, median, year, liveCount) =>
    liveCount > 0
      ? `${liveCount} ${liveCount === 1 ? 'Stelle' : 'Stellen'} als ${role} im Tessin (${buildMonthYearLabel('de')}). BFS-Sektormedian ${year}: CHF ${median.toLocaleString('de-CH')}/Monat brutto.`
      : `${role} im Tessin: derzeit keine Stellen. BFS-Sektormedian ${year}: CHF ${median.toLocaleString('de-CH')}/Monat brutto, kein Berufssalär.`,
  h1Template: (role) => `${role} im Tessin: Grenzgänger-Leitfaden`,
  ledeTemplate: (s, median, sector, year, jobs) =>
    jobs > 0
      ? `Suchen Sie ${s.descriptor}? Der standardisierte BFS-Bruttomedian ${year} ${sector} beträgt CHF ${median.toLocaleString('de-CH')} pro Monat. Der Wert gilt nicht nur für diesen Beruf. Kürzlich ${jobs === 1 ? 'war 1 passende Stelle' : `waren ${jobs} passende Stellen`} aktiv. ${s.roleSummary}`
      : `Suchen Sie ${s.descriptor}? Zurzeit sind keine passenden Stellen aktiv. Der standardisierte BFS-Bruttomedian ${year} ${sector} beträgt CHF ${median.toLocaleString('de-CH')} pro Monat und ist kein Berufssalär. ${s.roleSummary}`,
  updatedLabel: 'Aktualisiert',
  breadcrumbHome: 'Startseite',
  breadcrumbJobs: 'Tessin-Jobs',
  ctaJobs: 'Stellen im Tessin ansehen',
  ctaSimulator: 'Nettolohn berechnen',
  relatedLabel: 'Verwandte Ressourcen',
  faqTitle: 'Häufig gestellte Fragen',
  sectionHeadings: {
    context: 'Der Beruf im Tessin: Nachfrage, Sprachen, Profil',
    recognition: 'Anerkennung italienischer Diplome',
    ccl: 'Gesamtarbeitsvertrag und Vertragsrahmen',
    salary: 'Monatsmedian des Sektors',
    employers: 'Arbeitgeber in Tessiner Stellenanzeigen',
    permits: 'G-Bewilligung vs B-Bewilligung',
    application: 'So bewerben Sie sich erfolgreich',
  },
  tableHeadings: {
    employer: 'Arbeitgeber',
    city: 'Ort laut Anzeige',
    status: 'Anzeige',
    typicalRoles: 'Typische Rollen',
    salaryLabel: 'Sektormedian (CHF brutto/Monat)',
  },
  employersTableTitle: 'Arbeitgeber in Tessiner Stellenanzeigen',
  employersTableNote:
    `Arbeitgeber und Ort stammen aus derselben Anzeige. Anzeigen, die in den letzten ${PROFESSION_FLOOR_GRACE_DAYS} Tagen abgelaufen sind, sind separat gekennzeichnet.`,
  sourcesLabel: 'Offizielle Quellen',
  denseLedeTemplate: ({ role, live, fresh30, median, sector, year }) =>
    live > 0
      ? `${live === 1 ? '1 offene Stelle' : `${live} offene Stellen`} als ${role} im Tessin · ${fresh30} kürzlich neu · BFS-Median ${year}: CHF ${median.toLocaleString('de-CH')}/Monat ${sector}.`
      : `Zurzeit keine offenen Stellen als ${role} im Tessin · BFS-Median ${year}: CHF ${median.toLocaleString('de-CH')}/Monat ${sector}.`,
  eyebrow: 'Beruf · Tessin',
  statTileLiveLabel: 'Offene Stellen',
  statTileSalaryLabel: 'BFS-Sektormedian',
  statTileFreshLabel: 'Neu (30 Tage)',
  statSalaryValueFmt: (n) => `CHF ${n.toLocaleString('de-CH')}/Monat`,
  statFreshValueFmt: (n) => `${n} neu`,
  primaryCtaLabel: 'Grenzgänger-Nettolohn berechnen',
  featuredJobsTitle: 'Offene Stellen',
  featuredJobsCtaAll: () => 'Vollständige Liste in der Stellenbörse öffnen →',
  featuredJobsEmpty: 'Derzeit keine indexierten Stellen — siehe vollständige Stellenbörse.',
  employerGridTitle: 'Arbeitgeber in Tessiner Stellenanzeigen',
  approfondisciHeading: 'Der Beruf im Tessin',
  jobPostedLabel: (d) =>
    d <= 0 ? 'Heute veröffentlicht' : d === 1 ? 'Gestern veröffentlicht' : `Vor ${d} Tagen veröffentlicht`,
  jobSalaryFmt: (min, max) => {
    if (min && max) return `CHF ${min.toLocaleString('de-CH')}–${max.toLocaleString('de-CH')}/Jahr`;
    if (min) return `Ab CHF ${min.toLocaleString('de-CH')}/Jahr`;
    if (max) return `Bis CHF ${max.toLocaleString('de-CH')}/Jahr`;
    return '';
  },
};

const FR_SHELL: LocaleShell = {
  titleTemplate: (role, liveCount) =>
    `${role.charAt(0).toUpperCase()}${role.slice(1)} au Tessin : ${liveCount} ${liveCount === 1 ? 'offre' : 'offres'}`,
  // French role nouns are long ("assistant en soins et santé communautaire", 41
  // chars): keep the longest one under META_DESCRIPTION_MAX_CHARS.
  descriptionTemplate: (role, median, year, liveCount) =>
    liveCount > 0
      ? `${liveCount} ${liveCount === 1 ? 'offre' : 'offres'} ${frenchOf(role)} au Tessin (${buildMonthYearLabel('fr')}). Médiane OFS du secteur ${year} : CHF ${median.toLocaleString('fr-CH')}/mois brut.`
      : `${role} au Tessin : aucune offre. Médiane OFS du secteur ${year} : CHF ${median.toLocaleString('fr-CH')}/mois brut, pas le salaire du métier.`,
  h1Template: (role) =>
    `${role.charAt(0).toUpperCase()}${role.slice(1)} au Tessin : guide frontalier`,
  ledeTemplate: (s, median, sector, year, jobs) =>
    jobs > 0
      ? `Vous cherchez ${s.descriptor} ? La médiane brute mensuelle standardisée de l’OFS ${year} ${sector} est de CHF ${median.toLocaleString('fr-CH')}. Elle ne décrit pas ce métier seul. ${jobs === 1 ? '1 offre récente est répertoriée' : `${jobs} offres récentes sont répertoriées`}. ${s.roleSummary}`
      : `Vous cherchez ${s.descriptor} ? Aucune offre récente n’est répertoriée pour le moment. La médiane brute mensuelle standardisée de l’OFS ${year} ${sector} est de CHF ${median.toLocaleString('fr-CH')}; ce n’est pas un salaire propre au métier. ${s.roleSummary}`,
  updatedLabel: 'Mis à jour',
  breadcrumbHome: 'Accueil',
  breadcrumbJobs: 'Emploi Tessin',
  ctaJobs: 'Voir les offres tessinoises',
  ctaSimulator: 'Calculer votre salaire net',
  relatedLabel: 'Ressources associées',
  faqTitle: 'Questions fréquentes',
  sectionHeadings: {
    context: 'Le métier au Tessin : demande, langues, profil',
    recognition: 'Reconnaissance du diplôme italien',
    ccl: 'Convention collective et cadre contractuel',
    salary: 'Médiane mensuelle du secteur',
    employers: 'Employeurs cités dans les annonces tessinoises',
    permits: 'Permis G vs permis B',
    application: 'Comment postuler avec succès',
  },
  tableHeadings: {
    employer: 'Employeur',
    city: 'Lieu indiqué dans l’annonce',
    status: 'Annonce',
    typicalRoles: 'Rôles typiques',
    salaryLabel: 'Médiane du secteur (CHF brut/mois)',
  },
  employersTableTitle: 'Employeurs cités dans les annonces tessinoises',
  employersTableNote:
    `Chaque employeur et son lieu proviennent de la même annonce. Les annonces expirées au cours des ${PROFESSION_FLOOR_GRACE_DAYS} derniers jours sont signalées à part.`,
  sourcesLabel: 'Sources officielles',
  denseLedeTemplate: ({ role, live, fresh30, median, sector, year }) =>
    live > 0
      ? `${live} ${live === 1 ? 'offre' : 'offres'} ${frenchOf(role)} au Tessin · ${fresh30} ${fresh30 === 1 ? 'récente' : 'récentes'} · médiane OFS ${year} : CHF ${median.toLocaleString('fr-CH')}/mois ${sector}.`
      : `Aucune offre actuelle ${frenchOf(role)} au Tessin · médiane OFS ${year} : CHF ${median.toLocaleString('fr-CH')}/mois ${sector}.`,
  eyebrow: 'Métier · Tessin',
  statTileLiveLabel: 'Postes ouverts',
  statTileSalaryLabel: 'Médiane sectorielle OFS',
  statTileFreshLabel: 'Nouveaux (30 j)',
  statSalaryValueFmt: (n) => `CHF ${n.toLocaleString('fr-CH')}/mois`,
  statFreshValueFmt: (n) => `${n} ${n === 1 ? 'nouveau' : 'nouveaux'}`,
  primaryCtaLabel: 'Calculer votre net frontalier',
  featuredJobsTitle: 'Offres disponibles',
  featuredJobsCtaAll: () => 'Ouvrir la liste complète dans la bourse →',
  featuredJobsEmpty: 'Aucune offre indexée actuellement — consultez la bourse complète.',
  employerGridTitle: 'Employeurs cités dans les annonces tessinoises',
  approfondisciHeading: 'Le métier au Tessin',
  jobPostedLabel: (d) =>
    d <= 0 ? 'Publié aujourd\'hui' : d === 1 ? 'Publié hier' : `Publié il y a ${d} jours`,
  jobSalaryFmt: (min, max) => {
    if (min && max) return `CHF ${min.toLocaleString('fr-CH')}–${max.toLocaleString('fr-CH')}/an`;
    if (min) return `Dès CHF ${min.toLocaleString('fr-CH')}/an`;
    if (max) return `Jusqu'à CHF ${max.toLocaleString('fr-CH')}/an`;
    return '';
  },
};

const LOCALE_SHELLS: Record<ProfessionLocale, LocaleShell> = {
  it: IT_SHELL,
  en: EN_SHELL,
  de: DE_SHELL,
  fr: FR_SHELL,
};

function salarySourceParagraph(locale: ProfessionLocale, id: ProfessionId): string {
  const salary = professionSalarySource(locale, id);
  const numberFmt = { it: 'it-CH', en: 'en-CH', de: 'de-CH', fr: 'fr-CH' }[locale];
  const amount = salary.chf.toLocaleString(numberFmt);
  const limited = salary.limited
    ? {
        it: 'La fonte segnala affidabilità statistica limitata per questo valore.',
        en: 'The source flags this value as having limited statistical reliability.',
        de: 'Die Quelle kennzeichnet diesen Wert als statistisch nur begrenzt zuverlässig.',
        fr: 'La source signale une fiabilité statistique limitée pour cette valeur.',
      }[locale]
    : '';

  if (locale === 'it') {
    return `Nell’ultima Rilevazione svizzera della struttura dei salari pubblicata dall’UST, la mediana lorda mensile standardizzata ${salary.year} ${salary.sectorPhrase} in Ticino è CHF ${amount}. È un dato statistico generale, non una stima per il mestiere di ${PROFESSION_STRINGS_BY_LOCALE[locale][id].role} né delle offerte attive; la standardizzazione include un dodicesimo della tredicesima. ${limited} [Fonte UST — RSS ${salary.year}](${salary.sourceUrl})`;
  }
  if (locale === 'en') {
    return `In the latest Swiss Earnings Structure Survey published by the FSO, the ${salary.year} standardised gross monthly median ${salary.sectorPhrase} in Ticino is CHF ${amount}. This is a general statistic, not a salary estimate for the ${PROFESSION_STRINGS_BY_LOCALE[locale][id].role} profession or a measure of active listings; standardisation includes one twelfth of the 13th salary. ${limited} [Source: FSO — ESS ${salary.year}](${salary.sourceUrl})`;
  }
  if (locale === 'de') {
    return `In der zuletzt veröffentlichten Schweizerischen Lohnstrukturerhebung des BFS beträgt der standardisierte Bruttomonatsmedian ${salary.year} ${salary.sectorPhrase} im Tessin CHF ${amount}. Das ist ein allgemeiner Wert, keine Lohnschätzung für den Beruf ${PROFESSION_STRINGS_BY_LOCALE[locale][id].role} und keine Messung aktueller Stellenanzeigen; die Standardisierung enthält ein Zwölftel des 13. Monatslohns. ${limited} [Quelle: BFS — LSE ${salary.year}](${salary.sourceUrl})`;
  }
  return `Dans la dernière Enquête suisse sur la structure des salaires publiée par l’OFS, la médiane brute mensuelle standardisée ${salary.year} ${salary.sectorPhrase} au Tessin est de CHF ${amount}. Il s’agit d’une statistique générale, pas d’une estimation du salaire ${frenchOf(PROFESSION_STRINGS_BY_LOCALE[locale][id].role)} ni d’une mesure des offres actives ; la standardisation comprend un douzième du 13e salaire. ${limited} [Source : OFS — ESS ${salary.year}](${salary.sourceUrl})`;
}

function salaryContextParagraphs(locale: ProfessionLocale, strings: ProfessionStrings): [string, string] {
  if (locale === 'it') return [
    'La mediana è lorda e descrive un dipendente a tempo pieno standardizzato. Il netto personale dipende dal contratto, dalle ore lavorate, dai contributi e dalla situazione fiscale; puoi fare una simulazione con il calcolatore stipendio frontaliero.',
    `Per il mestiere di ${strings.role}, confronta le mansioni dell’offerta con quelle tipiche: ${withoutFinalStop(strings.typicalTasks)}. Anche i requisiti distinguono le posizioni dello stesso settore; la mediana non sostituisce la retribuzione del singolo contratto.`,
  ];
  if (locale === 'en') return [
    'The median is gross pay for a standardised full-time position. Personal net pay depends on the contract, working hours, social contributions and tax situation; use the cross-border salary calculator for an individual estimate.',
    `For ${strings.role} jobs, compare a vacancy’s duties with the typical ones: ${withoutFinalStop(strings.typicalTasks)}. Requirements also distinguish jobs in the same sector; the median does not replace the pay in an individual contract.`,
  ];
  if (locale === 'de') return [
    'Der Median ist der Bruttolohn einer standardisierten Vollzeitstelle. Der persönliche Nettolohn hängt vom Vertrag, den Arbeitsstunden, den Sozialabgaben und der Steuersituation ab; für eine individuelle Schätzung dient der Grenzgänger-Lohnrechner.',
    `Beim Beruf ${strings.role} vergleichen Sie die Aufgaben der Stelle mit den typischen: ${withoutFinalStop(strings.typicalTasks)}. Auch die Anforderungen unterscheiden Stellen innerhalb desselben Sektors; der Median ersetzt nicht den Lohn im konkreten Arbeitsvertrag.`,
  ];
  return [
    'La médiane correspond au salaire brut d’un poste standardisé à plein temps. Le net personnel dépend du contrat, des heures travaillées, des cotisations sociales et de la situation fiscale ; utilisez le calculateur de salaire frontalier pour une estimation individuelle.',
    `Pour le métier ${frenchOf(strings.role)}, comparez les tâches de l’offre aux tâches typiques : ${withoutFinalStop(strings.typicalTasks)}. Les exigences distinguent aussi les postes d’un même secteur ; la médiane ne remplace pas la rémunération d’un contrat précis.`,
  ];
}

// ─────────────────────────────────────────────────────────────────
// Section builders — produce 7 H2 paragraphs per locale.
// ─────────────────────────────────────────────────────────────────

function buildSections(
  locale: ProfessionLocale,
  id: ProfessionId,
  employerEvidence: readonly ProfessionEmployerEvidence[] = [],
): ProfessionLandingSection[] {
  const facts = PROFESSION_FACTS[id];
  const strings = PROFESSION_STRINGS_BY_LOCALE[locale][id];
  const shell = LOCALE_SHELLS[locale];
  const [minLead, maxLead] = facts.recognitionLeadTimeMonths;
  const specificRuleCopy = PROFESSION_SPECIFIC_RULE_COPY[id]?.[locale];
  const refs = professionReferences(locale, id);
  const salaryParagraphs = [salarySourceParagraph(locale, id), ...salaryContextParagraphs(locale, strings)];
  const employerSummary = formatProfessionEmployerEvidence(locale, employerEvidence);
  const employerContext = professionEmployerEvidenceContext(locale);

  if (locale === 'it') {
    return [
      {
        title: shell.sectionHeadings.context,
        paragraphs: [
          `${employerContext} ${employerSummary}`,
          `Nel lavoro quotidiano di ${strings.role}, le attività tipiche sono: ${strings.typicalTasks}`,
        ],
      },
      {
        title: specificRuleCopy?.recognitionHeading ?? shell.sectionHeadings.recognition,
        paragraphs: specificRuleCopy ? [...specificRuleCopy.recognitionParagraphs] : [
          facts.regulated
            ? `Il ruolo di ${strings.role} in Svizzera è una professione regolamentata: per essere assunti a tempo pieno o accedere ai concorsi pubblici serve il riconoscimento del titolo italiano. Autorità competente: ${refs.authority}. La procedura è disciplinata dall'Accordo sulla libera circolazione delle persone CH-UE e dura tipicamente ${minLead}–${maxLead} mesi dall'inoltro della pratica completa.`
            : `Il ruolo di ${strings.role} in Svizzera non è una professione regolamentata: non è obbligatorio ottenere il riconoscimento del titolo italiano prima dell'assunzione. ${refs.authority ? `Tuttavia, molti datori di lavoro considerano il riconoscimento facoltativo un segnale positivo per posizioni tecniche o per accedere a concorsi pubblici. Autorità competente: ${refs.authority}.` : 'Contano esperienza, referenze e i certificati chiesti dall’annuncio.'}`,
          `${refs.authority ? 'Prima di presentare la domanda, verifica con l’autorità competente i documenti e le eventuali misure compensative richieste per il tuo titolo. ' : ''}[Fonte ufficiale: ${refs.authoritySource}](${refs.authorityUrl}) — aggiornato ${buildMonthYearLabel('it')}.`,
          facts.regulated
            ? `Se il percorso italiano risulta non pienamente equivalente allo standard svizzero, l'autorità può richiedere misure di compensazione: modulo di adattamento in struttura accreditata (3–12 mesi) oppure esame attitudinale. Molti datori offrono contratti-ponte durante l'iter.`
            : `Il riconoscimento facoltativo è particolarmente utile per chi punta a passare nel tempo dal settore privato al pubblico (concorsi cantonali, amministrazioni comunali) dove può diventare discriminante.`,
        ],
      },
      {
        title: shell.sectionHeadings.ccl,
        paragraphs: specificRuleCopy ? [...specificRuleCopy.collectiveAgreementParagraphs] : [
          `${refs.agreement ? `Il contratto collettivo di riferimento per il mestiere di ${strings.role} in Ticino è: **${refs.agreement}**.` : refs.noAgreement} [Fonte: ${refs.agreementSource}](${refs.agreementUrl}) — consultato ${buildMonthYearLabel('it')}.`,
        ],
      },
      {
        title: shell.sectionHeadings.salary,
        paragraphs: salaryParagraphs,
      },
      {
        title: shell.sectionHeadings.employers,
        paragraphs: [
          employerSummary,
          employerContext,
        ],
      },
      {
        title: shell.sectionHeadings.permits,
        paragraphs: [
          `Per chi lavora come ${strings.role}, il permesso G si applica a chi risiede in Italia e rientra con la frequenza prevista; il permesso B a chi si trasferisce in Svizzera. Verifica condizioni e assicurazione sanitaria con la [SEM](https://www.sem.admin.ch).`,
        ],
      },
      {
        title: shell.sectionHeadings.application,
        paragraphs: [
          `Nel CV da ${strings.role}, documenta i requisiti richiesti: ${strings.requisiti}`,
        ],
      },
    ];
  }

  if (locale === 'en') {
    return [
      {
        title: shell.sectionHeadings.context,
        paragraphs: [
          `${employerContext} ${employerSummary}`,
          `Typical Swiss context: indefinite-term contracts prevail, 1–3-month probation periods (art. 335b CO), minimum 5 weeks of paid leave (6 after age 50 in most CLAs), mandatory social insurance (AVS/AI/IPG, LAINF, LPP) shared between employer and employee.`,
          `Requirements: ${strings.requisiti} Typical tasks: ${strings.typicalTasks}`,
        ],
      },
      {
        title: specificRuleCopy?.recognitionHeading ?? shell.sectionHeadings.recognition,
        paragraphs: specificRuleCopy ? [...specificRuleCopy.recognitionParagraphs] : [
          facts.regulated
            ? `The role of ${strings.role} in Switzerland is a regulated profession. Full-time hiring and public-sector tenders require recognition of the Italian diploma. Competent authority: ${refs.authority}. The procedure derives from the EU-Switzerland Free Movement Agreement and typically takes ${minLead}–${maxLead} months from complete-file submission. [Source: ${refs.authoritySource}](${refs.authorityUrl}).`
            : `The role of ${strings.role} is not regulated in Switzerland: Italian diploma recognition is not mandatory for hiring. ${refs.authority ? `Nevertheless, many employers see optional recognition as a quality signal for technical or public-sector positions. Competent authority: ${refs.authority}.` : 'Experience, references and the certificates named in the listing count.'} [Source: ${refs.authoritySource}](${refs.authorityUrl}).`,
          `Prepare: legalised original diploma (Apostille), official Italian/German/French translation, curriculum with exams and internship hours, good-standing certificate, Swiss-standard CV. File the recognition request before accepting an open-ended contract to avoid delays.`,
          facts.regulated
            ? `If the Italian curriculum is not fully equivalent to Swiss standards, the authority may require compensation measures: an accredited 3–12-month adaptation module or an aptitude test. Several Ticino employers offer bridge contracts during the procedure.`
            : `Optional recognition is especially useful to transition over time from private-sector to public-sector roles (cantonal tenders, municipalities) where it can become decisive.`,
        ],
      },
      {
        title: shell.sectionHeadings.ccl,
        paragraphs: specificRuleCopy ? [...specificRuleCopy.collectiveAgreementParagraphs] : [
          `${refs.agreement ? `Collective agreement for ${strings.role} jobs in Ticino: **${refs.agreement}**. Check minimum pay, 13th salary, holidays, night and holiday supplements, notice periods and sick pay in its text.` : refs.noAgreement} [Source: ${refs.agreementSource}](${refs.agreementUrl}).`,
          `Cross-border G-permit workers are fully covered by the Swiss CLA: wages, holidays, 13th month, shift allowances. Swiss social insurance (AVS, AI, IPG, AD, LAINF, LPP) is withheld at source or paid by the employer, with aggregation under Regulation (EC) 883/2004 [source: INPS — Swiss pensions].`,
          `Watch for derogations by small employers or sectors without a CLA: in that case the individual contract applies within SECO customary wage levels to prevent wage dumping.`,
        ],
      },
      {
        title: shell.sectionHeadings.salary,
        paragraphs: salaryParagraphs,
      },
      {
        title: shell.sectionHeadings.employers,
        paragraphs: [
          employerSummary,
          employerContext,
        ],
      },
      {
        title: shell.sectionHeadings.permits,
        paragraphs: [
          `G permit (cross-border): you stay resident in Italy. The permit requires a return at least once a week; tax status as a cross-border worker under the 2020 agreement requires, in principle, a daily return, with at most 45 days a year without returning for work reasons. Switzerland withholds tax at source; new cross-border workers also declare the income in Italy. You may choose between LAMal and the Italian health service. [source: SEM — Work permits].`,
          `B permit (resident): you live and are taxed in Switzerland and LAMal is compulsory. The occupational pension (LPP) is the same as with a G permit: it depends on your salary, not on the permit.`,
          `The better option depends on where you want to live: compare the net of both cases with the calculator, then rent, health insurance and commuting costs.`,
        ],
      },
      {
        title: shell.sectionHeadings.application,
        paragraphs: [
          `A successful application for ${withEnglishArticle(strings.role)} job in Ticino follows Swiss conventions: Italian-language CV in Swiss-standard format (photo, all diplomas, certified training hours, verifiable references), a targeted one-page cover letter, copies of language certificates.`,
          `Selection usually involves: phone screen (10–15 min), HR interview (45–60 min), technical interview with the hiring manager (60–90 min), a possible practical test (especially for hospital, construction, electro-technical roles). Candidate feedback is typically delivered within 10 business days.`,
          `Realistic timelines from CV submission to signed contract: 4–8 weeks. Launch recognition and permit requests in parallel to avoid blocking the start date.`,
        ],
      },
    ];
  }

  if (locale === 'de') {
    return [
      {
        title: shell.sectionHeadings.context,
        paragraphs: [
          `${employerContext} ${employerSummary}`,
          `Typischer Schweizer Kontext: unbefristete Verträge überwiegen, 1–3 Monate Probezeit (Art. 335b OR), mindestens 5 Wochen Ferien (6 ab 50), obligatorische Sozialversicherungen (AHV/IV/EO, UVG, BVG) mit geteilter Finanzierung.`,
          `Anforderungen: ${strings.requisiti} Typische Aufgaben: ${strings.typicalTasks}`,
        ],
      },
      {
        title: specificRuleCopy?.recognitionHeading ?? shell.sectionHeadings.recognition,
        paragraphs: specificRuleCopy ? [...specificRuleCopy.recognitionParagraphs] : [
          facts.regulated
            ? `Der Beruf ${strings.role} ist in der Schweiz reglementiert. Für eine Vollanstellung oder den Zugang zu öffentlichen Ausschreibungen ist die Anerkennung des italienischen Diploms nötig. Zuständige Behörde: ${refs.authority}. Das Verfahren stützt sich auf das Freizügigkeitsabkommen CH-EU und dauert typischerweise ${minLead}–${maxLead} Monate. [Quelle: ${refs.authoritySource}](${refs.authorityUrl}).`
            : `Der Beruf ${strings.role} ist in der Schweiz nicht reglementiert: eine Anerkennung des italienischen Diploms ist für die Anstellung nicht obligatorisch. ${refs.authority ? `Viele Arbeitgeber schätzen eine freiwillige Anerkennung dennoch als Qualitätssignal. Zuständige Behörde: ${refs.authority}.` : 'Es zählen Erfahrung, Referenzen und die im Inserat verlangten Zertifikate.'} [Quelle: ${refs.authoritySource}](${refs.authorityUrl}).`,
          `Vorzubereiten: legalisiertes Originaldiplom (Apostille), amtliche Übersetzung, Curriculum mit Prüfungs- und Praktikumsstunden, Leumundszeugnis, Swiss-Standard-Lebenslauf. Das Gesuch vor einem unbefristeten Vertrag einreichen, um Verzögerungen zu vermeiden.`,
          facts.regulated
            ? `Ist der italienische Weg nicht vollständig gleichwertig, kann die Behörde Ausgleichsmassnahmen verlangen: akkreditiertes Anpassungsmodul (3–12 Monate) oder Eignungsprüfung. Mehrere Tessiner Arbeitgeber bieten Brückenverträge während des Verfahrens.`
            : `Die freiwillige Anerkennung ist besonders nützlich für den späteren Wechsel von privat zu öffentlich (kantonale Wettbewerbe, Gemeinden), wo sie entscheidend werden kann.`,
        ],
      },
      {
        title: shell.sectionHeadings.ccl,
        paragraphs: specificRuleCopy ? [...specificRuleCopy.collectiveAgreementParagraphs] : [
          `${refs.agreement ? `Gesamtarbeitsvertrag für den Beruf ${strings.role} im Tessin: **${refs.agreement}**. Prüfen Sie darin Mindestlohn, 13. Monatslohn, Ferien, Nacht- und Feiertagszuschläge, Kündigungsfristen und Lohn bei Krankheit.` : refs.noAgreement} [Quelle: ${refs.agreementSource}](${refs.agreementUrl}).`,
          `Grenzgänger mit G-Bewilligung sind voll unter dem Schweizer GAV: Löhne, Ferien, 13., Schichtzulagen. Sozialversicherungen (AHV, IV, EO, ALV, UVG, BVG) werden an der Quelle einbehalten, Zusammenrechnung nach Verordnung (EG) 883/2004 [Quelle: INPS].`,
          `Achtung auf Abweichungen für kleine Arbeitgeber oder nicht abgedeckte Branchen: dann gilt der individuelle Vertrag unter Beachtung der SECO-Vergleichslöhne zur Verhinderung von Lohndumping.`,
        ],
      },
      {
        title: shell.sectionHeadings.salary,
        paragraphs: salaryParagraphs,
      },
      {
        title: shell.sectionHeadings.employers,
        paragraphs: [
          employerSummary,
          employerContext,
        ],
      },
      {
        title: shell.sectionHeadings.permits,
        paragraphs: [
          `G-Bewilligung (Grenzgänger): Der Wohnsitz bleibt in Italien. Die Bewilligung verlangt mindestens die wöchentliche Rückkehr; der steuerliche Grenzgängerstatus nach dem Abkommen von 2020 verlangt grundsätzlich die tägliche Rückkehr, mit höchstens 45 Tagen pro Jahr ohne Rückkehr aus beruflichen Gründen. Die Schweiz erhebt Quellensteuer, neue Grenzgänger deklarieren das Einkommen auch in Italien. Zwischen KVG und italienischem Gesundheitsdienst kann gewählt werden. [Quelle: SEM — Arbeitsbewilligungen].`,
          `B-Bewilligung (Aufenthalt): Wohnsitz und Steuerpflicht in der Schweiz, die KVG-Versicherung ist obligatorisch. Die berufliche Vorsorge (BVG) ist dieselbe wie mit G-Bewilligung: Sie hängt vom Lohn ab, nicht von der Bewilligung.`,
          `Was besser passt, hängt vom gewünschten Wohnort ab: Netto beider Fälle mit dem Rechner vergleichen, dann Miete, Krankenkasse und Arbeitsweg.`,
        ],
      },
      {
        title: shell.sectionHeadings.application,
        paragraphs: [
          `Eine erfolgreiche Bewerbung als ${strings.role} im Tessin folgt Schweizer Konventionen: Lebenslauf auf Italienisch im Swiss-Standard-Format (Foto, alle Diplome, zertifizierte Ausbildungsstunden, prüfbare Referenzen), einseitiges Motivationsschreiben, Sprachzertifikate.`,
          `Auswahlprozess: Telefonscreening (10–15 Min.), HR-Gespräch (45–60 Min.), Fachgespräch mit verantwortlicher Person (60–90 Min.), allfällige praktische Prüfung. Rückmeldung typischerweise innerhalb von 10 Arbeitstagen.`,
          `Realistische Dauer von CV bis unterschriebenem Vertrag: 4–8 Wochen. Anerkennung und Bewilligung parallel beantragen, um das Startdatum nicht zu blockieren.`,
        ],
      },
    ];
  }

  // FR
  return [
    {
      title: shell.sectionHeadings.context,
      paragraphs: [
        `${employerContext} ${employerSummary}`,
        `Contexte suisse typique : contrats à durée indéterminée majoritaires, périodes d'essai de 1 à 3 mois (art. 335b CO), 5 semaines de vacances minimum (6 après 50 ans dans de nombreuses CCT), assurances sociales obligatoires (AVS/AI/APG, LAA, LPP) à charge partagée.`,
        `Exigences : ${strings.requisiti} Tâches typiques : ${strings.typicalTasks}`,
      ],
    },
    {
      title: specificRuleCopy?.recognitionHeading ?? shell.sectionHeadings.recognition,
      paragraphs: specificRuleCopy ? [...specificRuleCopy.recognitionParagraphs] : [
        facts.regulated
          ? `Le métier ${frenchOf(strings.role)} est réglementé en Suisse. Un engagement à temps plein ou l'accès aux concours publics exige la reconnaissance du diplôme italien. Autorité compétente : ${refs.authority}. La procédure découle de l'Accord sur la libre circulation CH-UE et dure typiquement ${minLead}–${maxLead} mois. [Source : ${refs.authoritySource}](${refs.authorityUrl}).`
          : `Le métier ${frenchOf(strings.role)} n'est pas réglementé en Suisse : la reconnaissance du diplôme italien n'est pas obligatoire pour l'embauche. ${refs.authority ? `De nombreux employeurs voient néanmoins la reconnaissance facultative comme un gage de qualité. Autorité compétente : ${refs.authority}.` : 'L’expérience, les références et les certificats demandés dans l’annonce comptent.'} [Source : ${refs.authoritySource}](${refs.authorityUrl}).`,
        `À préparer : diplôme original légalisé (Apostille), traduction officielle italien/allemand/français, curriculum avec heures de stage, certificat de bonne conduite, CV au format suisse. Déposer la demande avant un contrat à durée indéterminée pour éviter les retards.`,
        facts.regulated
          ? `Si le parcours italien n'est pas pleinement équivalent, l'autorité peut exiger des mesures de compensation : module d'adaptation accrédité (3–12 mois) ou examen d'aptitude. Plusieurs employeurs tessinois offrent des contrats-ponts pendant la procédure.`
          : `La reconnaissance facultative est particulièrement utile pour passer au fil du temps du privé au public (concours cantonaux, communes), où elle peut devenir déterminante.`,
      ],
    },
    {
      title: shell.sectionHeadings.ccl,
      paragraphs: specificRuleCopy ? [...specificRuleCopy.collectiveAgreementParagraphs] : [
        `${refs.agreement ? `Convention collective pour le métier ${frenchOf(strings.role)} au Tessin : **${refs.agreement}**. Vérifiez-y le salaire minimum, le 13e salaire, les vacances, les suppléments de nuit et de jours fériés, les délais de congé et le salaire en cas de maladie.` : refs.noAgreement} [Source : ${refs.agreementSource}](${refs.agreementUrl}).`,
        `Les frontaliers avec permis G sont intégralement couverts par la CCT suisse : salaires, vacances, 13e, indemnités de rotation. Les assurances sociales (AVS, AI, APG, AC, LAA, LPP) sont prélevées à la source, avec totalisation selon le Règlement (CE) 883/2004 [source : INPS].`,
        `Attention aux dérogations pour les petits employeurs ou secteurs sans CCT : le contrat individuel s'applique dans le respect des salaires usuels SECO pour éviter le dumping salarial.`,
      ],
    },
    {
      title: shell.sectionHeadings.salary,
      paragraphs: salaryParagraphs,
    },
    {
      title: shell.sectionHeadings.employers,
      paragraphs: [
        employerSummary,
        employerContext,
      ],
    },
    {
      title: shell.sectionHeadings.permits,
      paragraphs: [
          `Permis G (frontalier) : vous restez domicilié en Italie. Le permis exige un retour au moins une fois par semaine; le statut fiscal de frontalier selon l’accord de 2020 suppose en principe un retour quotidien, avec au maximum 45 jours par an sans retour pour des raisons professionnelles. La Suisse prélève l’impôt à la source, les nouveaux frontaliers déclarent aussi le revenu en Italie. Vous pouvez choisir entre LAMal et service de santé italien. [source : SEM].`,
          `Permis B (résident) : résidence et imposition en Suisse, LAMal obligatoire. La prévoyance professionnelle (LPP) est la même qu’avec un permis G : elle dépend du salaire, pas du permis.`,
          `La meilleure option dépend du lieu de vie souhaité : comparez le net des deux cas avec le calculateur, puis le loyer, l’assurance-maladie et les trajets.`,
      ],
    },
    {
      title: shell.sectionHeadings.application,
      paragraphs: [
        `Une candidature réussie comme ${strings.role} au Tessin suit les conventions suisses : CV en italien au format swiss-standard (photo, tous les diplômes, heures de formation certifiées, références vérifiables), lettre de motivation ciblée d'une page, copies des certificats de langue.`,
        `Processus de sélection habituel : entretien téléphonique (10–15 min), entretien RH (45–60 min), entretien technique avec le responsable (60–90 min), test pratique éventuel (hôpital, chantier, électrotechnique). Retour au candidat dans les 10 jours ouvrés.`,
        `Délais réalistes du CV au contrat : 4–8 semaines. Lancer la reconnaissance et la demande de permis en parallèle pour ne pas bloquer la date de début.`,
      ],
    },
  ];
}

// ─────────────────────────────────────────────────────────────────
// Build FAQ — 4 per locale, profession-keyed for uniqueness.
// ─────────────────────────────────────────────────────────────────

function buildFaqs(
  locale: ProfessionLocale,
  id: ProfessionId,
  employerEvidence: readonly ProfessionEmployerEvidence[] = [],
): ProfessionLandingFaq[] {
  const facts = PROFESSION_FACTS[id];
  const strings = PROFESSION_STRINGS_BY_LOCALE[locale][id];
  const specificRuleCopy = PROFESSION_SPECIFIC_RULE_COPY[id]?.[locale];
  const refs = professionReferences(locale, id);
  const [minLead, maxLead] = facts.recognitionLeadTimeMonths;
  const salaryAnswer = salarySourceParagraph(locale, id);
  const employerAnswer = formatProfessionEmployerEvidence(locale, employerEvidence);

  if (locale === 'it') {
    return [
      {
        question: specificRuleCopy?.recognitionQuestion ?? `Serve il riconoscimento del titolo italiano per lavorare come ${strings.role} in Ticino?`,
        answer: specificRuleCopy
          ? specificRuleCopy.recognitionParagraphs.slice(0, 2).join(' ')
          : facts.regulated
          ? `Sì — ${strings.role} è una professione regolamentata. Il riconoscimento è obbligatorio per l'assunzione a tempo pieno o per accedere ai concorsi pubblici. Autorità competente: ${refs.authority}; la procedura dura ${minLead}–${maxLead} mesi. Fonte: ${refs.authorityUrl}.`
          : `No — ${strings.role} non è una professione regolamentata. Puoi essere assunto direttamente con il diploma italiano. ${refs.authority ? `Il riconoscimento resta facoltativo ma utile per i concorsi pubblici. Autorità competente: ${refs.authority}. ` : ''}Fonte: ${refs.authorityUrl}.`,
      },
      {
        question: `Quale mediana salariale riporta l’UST per il settore di ${strings.role} in Ticino?`,
        answer: salaryAnswer,
      },
      {
        question: `Quale CCL si applica al mestiere di ${strings.role} in Ticino?`,
        answer: specificRuleCopy
          ? specificRuleCopy.collectiveAgreementParagraphs[0]
          : `${refs.agreement ? `Contratto collettivo di riferimento: **${refs.agreement}**. Verifica nel testo salario minimo, tredicesima, vacanze, indennità di turno, preavvisi e malattia.` : refs.noAgreement} Fonte: ${refs.agreementUrl}.`,
      },
      {
        question: `Quali sono i principali datori di lavoro in Ticino per il mestiere di ${strings.role}?`,
        answer: employerAnswer,
      },
    ];
  }

  if (locale === 'en') {
    return [
      {
        question: specificRuleCopy?.recognitionQuestion ?? `Do I need Italian diploma recognition to work as ${withEnglishArticle(strings.role)} in Ticino?`,
        answer: specificRuleCopy
          ? specificRuleCopy.recognitionParagraphs.slice(0, 2).join(' ')
          : facts.regulated
          ? `Yes — ${strings.role} is a regulated profession. Recognition is mandatory for full-time employment or public-sector competitions. Competent authority: ${refs.authority}; the procedure takes ${minLead}–${maxLead} months. Source: ${refs.authorityUrl}.`
          : `No — ${strings.role} is not a regulated profession. You can be hired directly with your Italian diploma. ${refs.authority ? `Recognition remains optional but useful for public-sector jobs. Competent authority: ${refs.authority}. ` : ''}Source: ${refs.authorityUrl}.`,
      },
      {
        question: `What sector median does the FSO report for ${strings.role} jobs in Ticino?`,
        answer: salaryAnswer,
      },
      {
        question: `Which collective agreement applies to ${strings.role} jobs in Ticino?`,
        answer: specificRuleCopy
          ? specificRuleCopy.collectiveAgreementParagraphs[0]
          : `${refs.agreement ? `Reference agreement: **${refs.agreement}**. Check minimum pay, 13th salary, holidays, shift supplements, notice periods and sick pay in its text.` : refs.noAgreement} Source: ${refs.agreementUrl}.`,
      },
      {
        question: `Who are the main Ticino employers for ${strings.role} jobs?`,
        answer: employerAnswer,
      },
    ];
  }

  if (locale === 'de') {
    return [
      {
        question: specificRuleCopy?.recognitionQuestion ?? `Brauche ich die italienische Diplom-Anerkennung, um als ${strings.role} im Tessin zu arbeiten?`,
        answer: specificRuleCopy
          ? specificRuleCopy.recognitionParagraphs.slice(0, 2).join(' ')
          : facts.regulated
          ? `Ja — ${strings.role} ist ein reglementierter Beruf. Die Anerkennung ist für eine Vollanstellung oder öffentliche Ausschreibungen obligatorisch. Zuständige Behörde: ${refs.authority}; Dauer ${minLead}–${maxLead} Monate. Quelle: ${refs.authorityUrl}.`
          : `Nein — ${strings.role} ist kein reglementierter Beruf. Sie können direkt mit dem italienischen Diplom angestellt werden. ${refs.authority ? `Die Anerkennung bleibt freiwillig, ist aber für öffentliche Stellen nützlich. Zuständige Behörde: ${refs.authority}. ` : ''}Quelle: ${refs.authorityUrl}.`,
      },
      {
        question: `Welchen Sektormedian nennt das BFS für Stellen als ${strings.role} im Tessin?`,
        answer: salaryAnswer,
      },
      {
        question: `Welcher GAV gilt für den Beruf ${strings.role} im Tessin?`,
        answer: specificRuleCopy
          ? specificRuleCopy.collectiveAgreementParagraphs[0]
          : `${refs.agreement ? `Massgebender Vertrag: **${refs.agreement}**. Prüfen Sie darin Mindestlohn, 13. Monatslohn, Ferien, Schichtzulagen, Kündigungsfristen und Lohn bei Krankheit.` : refs.noAgreement} Quelle: ${refs.agreementUrl}.`,
      },
      {
        question: `Wer sind die wichtigsten Tessiner Arbeitgeber für den Beruf ${strings.role}?`,
        answer: employerAnswer,
      },
    ];
  }

  // FR
  return [
    {
      question: specificRuleCopy?.recognitionQuestion ?? `La reconnaissance du diplôme italien est-elle nécessaire pour travailler comme ${strings.role} au Tessin ?`,
      answer: specificRuleCopy
        ? specificRuleCopy.recognitionParagraphs.slice(0, 2).join(' ')
        : facts.regulated
        ? `Oui — ${strings.role} est une profession réglementée. La reconnaissance est obligatoire pour un engagement à temps plein ou l'accès aux concours publics. Autorité compétente : ${refs.authority} ; durée ${minLead}–${maxLead} mois. Source : ${refs.authorityUrl}.`
        : `Non — ${strings.role} n'est pas une profession réglementée. Vous pouvez être engagé directement avec votre diplôme italien. ${refs.authority ? `La reconnaissance reste facultative mais utile pour les postes publics. Autorité compétente : ${refs.authority}. ` : ''}Source : ${refs.authorityUrl}.`,
    },
    {
      question: `Quelle médiane sectorielle l’OFS publie-t-il pour les postes ${frenchOf(strings.role)} au Tessin ?`,
      answer: salaryAnswer,
    },
    {
      question: `Quelle CCT s'applique au métier ${frenchOf(strings.role)} au Tessin ?`,
      answer: specificRuleCopy
        ? specificRuleCopy.collectiveAgreementParagraphs[0]
        : `${refs.agreement ? `Convention de référence : **${refs.agreement}**. Vérifiez-y le salaire minimum, le 13e salaire, les vacances, les suppléments d’équipe, les délais de congé et le salaire en cas de maladie.` : refs.noAgreement} Source : ${refs.agreementUrl}.`,
    },
    {
      question: `Quels sont les principaux employeurs tessinois pour le métier ${frenchOf(strings.role)} ?`,
      answer: employerAnswer,
    },
  ];
}

// ─────────────────────────────────────────────────────────────────
// Public API — assemble copy for (locale, id).
// ─────────────────────────────────────────────────────────────────

export const PROFESSION_SPARSE_COPY = {
  it: {
    metaTitle: (role: string) => `${role.charAt(0).toUpperCase()}${role.slice(1)} in Ticino: stipendio e requisiti`,
    guideTitle: (role: string, swissJobs: boolean) => `Lavoro come ${role} in Ticino: ${swissJobs ? 'requisiti, stipendio e posti in Svizzera' : 'requisiti e stipendio'}`,
    switzerland: 'Posti in Svizzera fuori dal Ticino',
    graubunden: 'Offerte nei Grigioni',
    otherCantons: 'Offerte negli altri cantoni',
    employers: 'Datori ticinesi che hanno cercato di recente',
  },
  en: {
    metaTitle: (role: string) => `${role.charAt(0).toUpperCase()}${role.slice(1)} in Ticino: pay and requirements`,
    guideTitle: (role: string, swissJobs: boolean) => `${role.charAt(0).toUpperCase()}${role.slice(1)} in Ticino: ${swissJobs ? 'requirements, pay and jobs in Switzerland' : 'job requirements and pay'}`,
    switzerland: 'Jobs in Switzerland outside Ticino',
    graubunden: 'Openings in Graubünden',
    otherCantons: 'Openings in other cantons',
    employers: 'Ticino employers that recruited recently',
  },
  de: {
    metaTitle: (role: string) => `${role} im Tessin: Lohn und Berufszugang`,
    guideTitle: (role: string, swissJobs: boolean) => `${role} im Tessin: ${swissJobs ? 'Voraussetzungen, Lohn und Stellen in der Schweiz' : 'Voraussetzungen und Lohn'}`,
    switzerland: 'Stellen in der Schweiz ausserhalb des Tessins',
    graubunden: 'Offene Stellen in Graubünden',
    otherCantons: 'Offene Stellen in anderen Kantonen',
    employers: 'Tessiner Arbeitgeber, die kürzlich Personal gesucht haben',
  },
  fr: {
    metaTitle: (role: string) => `${role.charAt(0).toUpperCase()}${role.slice(1)} au Tessin : salaire`,
    guideTitle: (role: string, swissJobs: boolean) => `${role.charAt(0).toUpperCase()}${role.slice(1)} au Tessin : ${swissJobs ? 'conditions, salaire et emplois en Suisse' : 'conditions et salaire'}`,
    switzerland: 'Emplois en Suisse hors du Tessin',
    graubunden: 'Offres dans les Grisons',
    otherCantons: 'Offres dans les autres cantons',
    employers: 'Employeurs tessinois qui ont recruté récemment',
  },
};

export interface ProfessionLandingCopySnapshot {
  /** Live aggregate count from professionJobsAggregate (NOT the frozen jobsCount). */
  readonly liveCount: number;
  /** New jobs in the last 30 days, from aggregate. */
  readonly fresh30Count: number;
  readonly hasOutsideTicinoJobs?: boolean;
  readonly employerEvidence?: readonly ProfessionEmployerEvidence[];
}

export function buildProfessionLandingCopy(
  locale: ProfessionLocale,
  id: ProfessionId,
  snapshot: ProfessionLandingCopySnapshot = { liveCount: 0, fresh30Count: 0 },
): ProfessionLandingCopy {
  const shell = LOCALE_SHELLS[locale];
  const employerEvidence = snapshot.employerEvidence ?? [];
  const strings = {
    ...PROFESSION_STRINGS_BY_LOCALE[locale][id],
    roleSummary: `${professionEmployerEvidenceContext(locale)} ${formatProfessionEmployerEvidence(locale, employerEvidence)}`,
  };
  const salary = professionSalarySource(locale, id);

  // Always the live aggregate — NEVER the frozen editorial `facts.jobsCount`.
  // A genuine zero must render as zero (with zero-aware copy below), not as
  // a stale count that promises openings the page doesn't have (#5365).
  const displayCount = snapshot.liveCount;
  const sparseCopy = PROFESSION_SPARSE_COPY[locale];

  return {
    title: displayCount === 0
      ? sparseCopy.metaTitle(strings.role)
      : shell.titleTemplate(strings.role, displayCount),
    description: shell.descriptionTemplate(strings.role, salary.chf, salary.year, displayCount),
    h1: displayCount === 0
      ? sparseCopy.guideTitle(strings.role, snapshot.hasOutsideTicinoJobs ?? false)
      : shell.h1Template(strings.role),
    lede: shell.ledeTemplate(strings, salary.chf, salary.sectorPhrase, salary.year, displayCount),
    denseLede: shell.denseLedeTemplate({
      role: strings.role,
      live: displayCount,
      fresh30: snapshot.fresh30Count,
      median: salary.chf,
      sector: salary.sectorPhrase,
      year: salary.year,
    }),
    salaryMedianChf: salary.chf,
    salaryYear: salary.year,
    salarySectorLabel: salary.sectorLabel,
    salaryLimited: salary.limited,
    salarySourceUrl: salary.sourceUrl,
    updatedLabel: shell.updatedLabel,
    breadcrumbHome: shell.breadcrumbHome,
    breadcrumbJobs: shell.breadcrumbJobs,
    ctaJobs: shell.ctaJobs,
    ctaSimulator: shell.ctaSimulator,
    relatedLabel: shell.relatedLabel,
    faqTitle: shell.faqTitle,
    sectionHeadings: shell.sectionHeadings,
    tableHeadings: shell.tableHeadings,
    employersTableTitle: shell.employersTableTitle,
    employersTableNote: shell.employersTableNote,
    sourcesLabel: shell.sourcesLabel,
    eyebrow: shell.eyebrow,
    statTileLiveLabel: shell.statTileLiveLabel,
    statTileSalaryLabel: shell.statTileSalaryLabel,
    statTileFreshLabel: shell.statTileFreshLabel,
    statLiveValue: displayCount.toLocaleString(
      ({ it: 'it-CH', en: 'en-CH', de: 'de-CH', fr: 'fr-CH' } as const)[locale],
    ),
    statSalaryValue: shell.statSalaryValueFmt(salary.chf),
    statFreshValue: shell.statFreshValueFmt(snapshot.fresh30Count),
    primaryCtaLabel: shell.primaryCtaLabel,
    featuredJobsTitle: shell.featuredJobsTitle,
    featuredJobsCtaAllLabel: shell.featuredJobsCtaAll(displayCount),
    featuredJobsEmpty: shell.featuredJobsEmpty,
    employerGridTitle: shell.employerGridTitle,
    approfondisciHeading: shell.approfondisciHeading,
    formatJobPosted: shell.jobPostedLabel,
    formatJobSalary: shell.jobSalaryFmt,
  };
}

/** Localized role name for compact actions such as the profession alert filter. */
export function buildProfessionRoleLabel(locale: ProfessionLocale, id: ProfessionId): string {
  return PROFESSION_STRINGS_BY_LOCALE[locale][id].role;
}

export function buildProfessionLandingSections(
  locale: ProfessionLocale,
  id: ProfessionId,
  employerEvidence: readonly ProfessionEmployerEvidence[] = [],
): ProfessionLandingSection[] {
  return buildSections(locale, id, employerEvidence);
}

export function buildProfessionLandingFaqs(
  locale: ProfessionLocale,
  id: ProfessionId,
  employerEvidence: readonly ProfessionEmployerEvidence[] = [],
): ProfessionLandingFaq[] {
  return buildFaqs(locale, id, employerEvidence);
}
