import { currentPensionContent } from '../services/pensionParameters';
/**
 * Editorial copy for the 4 career landings × 4 locales.
 *
 * Every rule stated here was read on its official source on 2026-12-29: LC/AVG
 * and its ordinance and fee tariff, CCL Prestito di personale, LORD and the EOC
 * law, SEM and SPOP, CO, LL, UFSP, INPS, Fondo di garanzia LPP. Durations,
 * percentages or shares without a public source stay out: when nobody publishes
 * a figure, the page says so. Numbers that change every year (minimum wages of
 * temporary work) are not quoted.
 *
 * The page lists the agencies found in the open listings, never a list of the
 * licensed ones: that is the SECO register, linked in the sources. The concorsi
 * list is a snapshot; concorsi.ti.ch is authoritative for the canton.
 */

import type { CareerLocale, CareerLandingId } from './careerLandingsData';
import { SECTION_LEGACY_TI_PATH } from './shared/cantonSection';

export interface CareerLandingSection {
  title: string;
  paragraphs: string[];
}

export interface CareerLandingFaq {
  question: string;
  answer: string;
}

export interface CareerLandingCopy {
  title: string;
  description: string;
  h1: string;
  /** Long-form intro paragraph — pushed below the divider under template B. */
  lede: string;
  updatedLabel: string;
  breadcrumbHome: string;
  breadcrumbJobs: string;
  ctaJobs: string;
  ctaSimulator: string;
  relatedLabel: string;
  faqTitle: string;
  sourcesLabel: string;
  /** Inline bullet list of authoritative sources, rendered under the copy. */
  sources: Array<{ label: string; href: string }>;
  sections: CareerLandingSection[];
  faqs: CareerLandingFaq[];
}

/**
 * Template B labels — shared across all 4 career landings in a given locale.
 * Per-id divergence (e.g. "Concorsi aperti" vs "Agenzie SECO") is handled by
 * the `buildCareerTemplateBCopy` helper that splices a per-id label set on
 * top of the locale shell.
 */
export interface CareerTemplateBShell {
  eyebrow: string;
  updatedLabel: string;
  approfondisciHeading: string;
  featuredJobsTitle: string;
  featuredJobsEmpty: string;
  /** Builds the "see all N openings" CTA when featured.length > 0. */
  featuredJobsCtaAll: (n: number) => string;
  employerGridTitle: string;
  jobPostedLabel: (daysAgo: number) => string;
  jobSalaryFmt: (min: number | null, max: number | null) => string;
  /** "Nessuna offerta indicizzata" — used when featured + jobs are 0. */
  noSalaryLabel: string;
}

/**
 * Per-id template-B copy. `denseLede` is the 1-line tagline (≤120 chars),
 * `statTile*` are the 3 stat-tile triplets the renderer feeds into
 * `renderStatGrid`. `primaryCtaLabel` + `primaryCtaHref` describe the killer
 * CTA above the fold; the renderer wraps them in `CTA_PRIMARY_STYLE`.
 *
 * Tiles are `null` when the underlying data is not meaningful for the id
 * (e.g. stage doesn't ship an employer grid; agenzie doesn't ship featured
 * jobs; contratti doesn't ship either).
 */
export interface CareerTemplateBCopy {
  /** Per-id eyebrow (overrides shell when set, defaults to shell). */
  eyebrow: string;
  /** ≤120-char tagline shown directly under the H1. */
  denseLede: string;
  /** 3 stat tiles — labels are static copy, values come from the snapshot. */
  statTile1: { label: string; valueFromCount: (count: number) => string; tone: 'success' | 'accent' | 'warning' | 'danger' | 'neutral' };
  statTile2: { label: string; value: string | ((snapshot: { medianSalary: number | null; liveCount: number }) => string); tone: 'success' | 'accent' | 'warning' | 'danger' | 'neutral' };
  statTile3: { label: string; valueFromFresh: (fresh: number) => string; tone: 'success' | 'accent' | 'warning' | 'danger' | 'neutral' };
  /** Primary CTA copy — links to the calculator or job-board. */
  primaryCtaLabel: string;
  /** Path-relative href for the primary CTA. */
  primaryCtaHref: string;
  /** When false the renderer skips the featured-jobs section entirely. */
  showFeaturedJobs: boolean;
  /** When false the renderer skips the employer grid; some pages show curated copy instead. */
  showEmployerGrid: boolean;
  /** Optional editorial replacement when the employer grid is suppressed (stage / contratti). */
  employerGridReplacement?: string;
  /** Section title for the featured jobs (defaults to shell). */
  featuredJobsTitle?: string;
  /** Optional one-line subtitle under the featured-jobs title. Not rendered when empty. */
  featuredJobsSubtitle?: string;
  /** Section title for the employer grid (defaults to shell). */
  employerGridTitle?: string;
}

// ─────────────────────────────────────────────────────────────────
// IT — canonical (≥800 words per page)
// ─────────────────────────────────────────────────────────────────

const IT_AGENZIE: CareerLandingCopy = {
  title: 'Agenzie del lavoro a Lugano: guida SECO',
  description:
    "Agenzie del lavoro a Lugano e in Ticino: annunci aperti, autorizzazione da verificare, contenuto del contratto e costi vietati.",
  h1: 'Agenzie del lavoro a Lugano: guida per frontalieri',
  lede: "Prima di firmare con un’agenzia controlla due cose: che sia autorizzata e che cosa c’è scritto nel contratto. Questa guida spiega come si legge il registro della SECO, quali costi un’agenzia può chiederti e quali no, e che cosa cambia se lavori con il permesso G.",
  updatedLabel: 'Aggiornato',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Lavoro Ticino',
  ctaJobs: 'Vedi offerte di lavoro a Lugano',
  ctaSimulator: 'Calcola il tuo stipendio netto',
  relatedLabel: 'Risorse collegate',
  faqTitle: 'Domande frequenti',
  sourcesLabel: 'Fonti',
  sources: [
    {
      label:
        'SECO — registro delle agenzie di collocamento e prestito di personale autorizzate',
      href: 'https://www.vzavg1.admin.ch/vzavg-verzeichnis-frontend/',
    },
    {
      label: 'SECO — Collocamento privato e prestito di personale',
      href: 'https://www.seco.admin.ch/it/collocamento-privato-e-fornitura-di-personale-a-prestito',
    },
    {
      label:
        'Legge federale sul collocamento (LC) — Confederazione Svizzera',
      href: 'https://www.fedlex.admin.ch/eli/cc/1991/392_392_392/it',
    },
  ],
  sections: [
    {
      title: "Come riconoscere un’agenzia autorizzata",
      paragraphs: [
        "Un’agenzia può fare due cose diverse. Con il collocamento ti presenta a un’azienda, che ti assume direttamente. Con il prestito di personale, cioè il lavoro temporaneo, il contratto lo firmi con l’agenzia, che ti manda a lavorare da un’azienda cliente. Per tutte e due serve un’autorizzazione cantonale, che vale in tutta la Svizzera.",
        "Quando l’attività riguarda l’estero serve anche l’autorizzazione federale della SECO. È il caso del frontaliere al primo impiego in Svizzera: nel registro cerca un’impresa con attività «transfrontaliera». Un’agenzia con sede in Italia non può invece prestare personale ad aziende in Svizzera.",
        "Il registro pubblico della SECO si cerca per nome, località o regione. Dice se l’impresa è autorizzata per il collocamento, per il prestito di personale o per entrambi. Non mostra le autorizzazioni revocate: se un’agenzia non compare, chiedile copia dell’autorizzazione prima di firmare.",
      ],
    },
    {
      title: "Quali agenzie cercano personale in Ticino",
      paragraphs: [
        "L’elenco qui sopra viene dagli annunci che le agenzie pubblicano a proprio nome per posti in Ticino. Il numero accanto a ogni nome è quello degli annunci aperti. Non è la lista di tutte le agenzie autorizzate: per quella c’è il registro della SECO.",
        "Puoi iscriverti a più agenzie. Confronta paga oraria, durata della missione e termini di disdetta, e segnati a quali aziende ognuna ha mandato il tuo curriculum: così eviti due candidature per lo stesso posto.",
      ],
    },
    {
      title: "Che cosa deve esserci nel contratto di lavoro temporaneo",
      paragraphs: [
        "Il contratto va scritto e, salvo urgenze, firmato prima di iniziare. Deve indicare il tipo di lavoro, il luogo e la data d’inizio, la durata o il termine di disdetta, l’orario, il salario con spese e trattenute, le regole per straordinari, malattia, maternità, infortunio e vacanze, e le date di pagamento.",
        "Per il lavoro temporaneo vale in tutta la Svizzera il contratto collettivo di lavoro (CCL) del prestito di personale. Prevede la tredicesima, 42 ore a settimana, un supplemento del 25 % dalla 45ª ora settimanale e 20 giorni di vacanza l’anno (8,33 % sulla paga oraria), che diventano 25 (10,6 %) fino ai 20 anni e dai 50. I salari minimi cambiano ogni anno e secondo la regione: controlla la tabella in vigore.",
        "Con un impiego a tempo indeterminato la disdetta è di due giorni lavorativi nei primi tre mesi, di sette giorni dal quarto al sesto mese e di un mese dal settimo.",
      ],
    },
    {
      title: "Permesso G e lavoro temporaneo",
      paragraphs: [
        "Per impieghi fino a tre mesi in un anno civile basta la notifica online: la fa il datore di lavoro, cioè l’agenzia, al più tardi il giorno prima dell’inizio. Oltre i tre mesi serve il permesso G. Dura quanto il contratto, oppure cinque anni se il contratto è a tempo indeterminato o supera un anno.",
        "Sullo stipendio si trattiene l’imposta alla fonte svizzera. I nuovi frontalieri pagano in Svizzera l’80 % dell’imposta ordinaria e dichiarano lo stipendio anche in Italia, con il credito per l’imposta svizzera. Entro tre mesi dall’inizio scegli l’assicurazione malattia: quella svizzera, oppure l’esenzione da chiedere al Cantone per restare nel servizio sanitario italiano.",
        "Il secondo pilastro è obbligatorio sopra {pension.lppEntry.dot} CHF l’anno (valore {pension.year.plain}). Con missioni brevi chiedi all’agenzia da quando ti assicura, e se vacanze e tredicesima sono già comprese nella paga oraria: due offerte con la stessa cifra possono valere importi diversi.",
      ],
    },
    {
      title: "Errori da evitare",
      paragraphs: [
        "Pagare quello che non è dovuto. Nel lavoro temporaneo l’agenzia non può chiederti soldi né trattenere una parte del salario. Nel collocamento può chiedere una tassa d’iscrizione di 45 franchi al massimo e, solo se firmi un contratto, una provvigione fino al 5 % del primo salario annuo lordo.",
        "Firmare senza controllare l’autorizzazione. Con un’agenzia non autorizzata il contratto di lavoro temporaneo è nullo. Il lavoro fatto va pagato lo stesso, ma potresti doverlo far valere tu.",
        "Accettare una parte del salario in nero. Il lavoro nero è vietato e su quella parte non risultano contributi per la pensione e per la disoccupazione.",
      ],
    },
  ],
  faqs: [
    {
      question: "Dove trovo l’elenco ufficiale delle agenzie del lavoro autorizzate a Lugano?",
      answer:
        "Nel registro pubblico della SECO (vzavg1.admin.ch/vzavg-verzeichnis-frontend/), cercando per località o regione. Per ogni impresa dice se è autorizzata per il collocamento, per il prestito di personale o per entrambi, e se può lavorare anche con l’estero.",
    },
    {
      question: "Posso iscrivermi a più agenzie contemporaneamente come frontaliere?",
      answer:
        "Sì. Tieni però nota delle aziende a cui ognuna manda il tuo curriculum, per non essere proposto due volte per lo stesso posto.",
    },
    {
      question: "L’agenzia può trattenermi parte dello stipendio come commissione?",
      answer:
        "Nel lavoro temporaneo no: un accordo che ti chiede soldi o trattenute sul salario è nullo. Se invece l’agenzia ti fa assumere direttamente da un’azienda, può chiederti fino a 45 franchi d’iscrizione e, a contratto firmato, fino al 5 % del primo salario annuo lordo.",
    },
  ],
};

const IT_CONCORSI: CareerLandingCopy = {
  // The page ranks for "concorsi lugano" (720/mo) and lives at
  // /concorsi-pubblici-lugano/, but the title said only "Ticino" — the search
  // term itself never appeared in the SERP result. "Lugano" leads; "Ticino"
  // stays because the listing really is canton-wide, so this is a widening of
  // the promise, not a narrowing of it.
  // 43 chars, so the " | Frontaliere Ticino" suffix (21) lands at 64 — inside
  // TITLE_MAX_CHARS (66) with headroom rather than exactly on the boundary.
  title: 'Concorsi pubblici a Lugano e in Ticino',
  // Front-loaded and kept under 150 so clampMetaDescription never truncates
  // it: the old 243-char string was cut at the prior 160-char cap with an ellipsis, which threw
  // away the source, the frontalieri angle and the application procedure —
  // everything after "stage cantonali." never reached a SERP snippet.
  description:
    'Concorsi pubblici aperti a Lugano e in Ticino: bandi di Città, EOC, OSC e amministrazione cantonale. Requisiti per frontalieri e scadenze.',
  h1: 'Concorsi pubblici aperti in Ticino: guida',
  lede: "Questa guida raccoglie i concorsi pubblici aperti in Ticino, con ente, scadenza e link al bando originale. Spiega anche quando può candidarsi un frontaliere e che cosa controllare nel bando.",
  updatedLabel: 'Aggiornato',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Lavoro Ticino',
  ctaJobs: 'Vedi tutte le offerte lavoro in Ticino',
  ctaSimulator: 'Calcola il tuo stipendio',
  relatedLabel: 'Risorse collegate',
  faqTitle: 'Domande frequenti',
  sourcesLabel: 'Fonti',
  sources: [
    {
      label:
        'Amministrazione cantonale — Concorsi generali (www4.ti.ch/index.php?id=147427)',
      href: 'https://www4.ti.ch/index.php?id=147427',
    },
    {
      label: 'Portale concorsi.ti.ch — schede di dettaglio dei bandi',
      href: 'https://www.concorsi.ti.ch/',
    },
    {
      label:
        'Sezione risorse umane — come candidarsi (www4.ti.ch/index.php?id=131450)',
      href: 'https://www4.ti.ch/index.php?id=131450',
    },
  ],
  sections: [
    {
      title: "Come funziona un concorso pubblico cantonale",
      paragraphs: [
        "I concorsi dell’Amministrazione cantonale sono pubblicati su concorsi.ti.ch, ognuno con un numero di riferimento (per esempio «23/26»), i requisiti, il grado di occupazione, la classe salariale e la scadenza. La legge chiede che il bando resti pubblicato almeno 15 giorni, 8 nei casi urgenti: il tempo per preparare la candidatura può essere poco.",
        "Ospedali, comuni, scuole universitarie e altri enti hanno procedure proprie. L’Ente Ospedaliero Cantonale (EOC), per esempio, pubblica le offerte e riceve le candidature sul proprio sito. I documenti richiesti sono elencati in ogni bando: di solito lettera, curriculum, diplomi e certificati di lavoro.",
      ],
    },
    {
      title: 'Come aggiorniamo l\'elenco dei concorsi aperti',
      paragraphs: [
        'La tabella in alto è costruita dagli annunci che rileviamo ogni giorno sui portali degli enti pubblici (Cantone, OSC, EOC, Comuni, SUPSI, USI e altri). Un annuncio esce dall\'elenco dei bandi aperti e dal conteggio quando la scadenza è passata, quando la fonte lo ritira o dopo 7 giorni senza verifica. Se la fonte non è leggibile, resta in un elenco a parte, con la data dell\'ultima rilevazione, per al massimo 30 giorni.',
        'Le scadenze possono cambiare e non tutti gli enti le indicano in modo leggibile: verifica sempre il bando originale prima di candidarti. L\'elenco non è completo: per i concorsi del Cantone fa fede il portale concorsi.ti.ch.',
      ],
    },
    {
      title: "Requisiti per i frontalieri italiani",
      paragraphs: [
        "Un cittadino italiano può candidarsi quando il bando non chiede la cittadinanza svizzera o il domicilio in Svizzera o nel Cantone. La cittadinanza svizzera è obbligatoria per le funzioni legate all’esercizio del potere pubblico, e per la nomina il Consiglio di Stato può chiedere il domicilio. Lo dice il bando: leggilo prima di preparare i documenti.",
        "A parità di requisiti l’EOC dà la precedenza a chi risiede in Ticino o in Svizzera, e la stessa preferenza vale per il personale ausiliario dello Stato. Non è un’esclusione, ma conta sapere che c’è.",
        "Per le professioni regolamentate, come quelle sanitarie, serve il riconoscimento del titolo italiano. Su recognition.swiss trovi l’ente giusto per la tua professione. Se il bando chiede una lingua nazionale oltre all’italiano, indica il livello e, se lo hai, il certificato.",
      ],
    },
    {
      title: 'Stipendi nell\'Amministrazione cantonale ticinese',
      paragraphs: [
        'L\'Amministrazione cantonale applica la Legge sugli stipendi degli impiegati dello Stato e dei docenti. La scala valida dal 1° gennaio 2026 ha 20 classi, ognuna con 24 aumenti: al 100% e con 13 mensilità va da CHF 41.834 lordi l\'anno (classe 1 senza aumenti) a CHF 228.534 (classe 20 al massimo). La classe 5, per esempio, va da CHF 63.297 a CHF 99.178. La classe di ogni funzione è fissata dal regolamento sulle funzioni e le classificazioni: fa fede quella indicata nel bando (fonte: Sezione delle risorse umane del Cantone Ticino, scala stipendi 2026).',
        "Il calcolatore del sito ti dà il netto partendo dal lordo della classe indicata nel bando. Per un frontaliere il netto dipende anche dal comune in cui abita e da quando ha iniziato a lavorare in Svizzera, perché da questo dipendono le imposte.",
      ],
    },
    {
      title: "Come preparare la candidatura",
      paragraphs: [
        "Gli enti non pubblicano un tempo medio tra la scadenza e l’assunzione. Se hai già un lavoro, controlla nel bando la data d’inizio prevista e confrontala con il tuo termine di disdetta.",
        "Leggi prima i requisiti obbligatori e poi quelli preferenziali, e rispondi a ognuno nella lettera. Nel curriculum descrivi che cosa facevi, non solo il titolo del posto. Allega tutti i documenti richiesti e invia qualche giorno prima della scadenza: una candidatura incompleta o in ritardo può essere scartata.",
      ],
    },
  ],
  faqs: [
    {
      question: "I concorsi pubblici ticinesi sono aperti ai frontalieri italiani?",
      answer:
        "Sì, se il bando non chiede la cittadinanza svizzera o il domicilio in Svizzera o nel Cantone. La cittadinanza è obbligatoria per le funzioni legate al potere pubblico. All’EOC, a parità di requisiti, hanno la precedenza le persone residenti.",
    },
    {
      question: "Dove trovo l’elenco aggiornato dei concorsi aperti?",
      answer:
        "Per il Cantone su concorsi.ti.ch. L’EOC, i comuni, la SUPSI e l’USI pubblicano le offerte sui propri siti. La tabella di questa pagina raccoglie gli annunci che troviamo ogni giorno su questi portali: prima di candidarti apri sempre il bando originale.",
    },
    {
      question: "Quanto dura un concorso, dalla candidatura all’assunzione?",
      answer:
        "Gli enti non pubblicano un tempo. L’unico termine fissato dalla legge cantonale riguarda la pubblicazione del bando: almeno 15 giorni, 8 nei casi urgenti. Se la data d’inizio non è scritta, chiedila al contatto indicato nel bando.",
    },
  ],
};

const IT_STAGE: CareerLandingCopy = {
  title: 'Stage a Lugano: guida per frontalieri',
  description:
    "Stage a Lugano: offerte aperte, quando basta la notifica online e quando serve il permesso G, paga, contributi e imposte per chi abita in Italia.",
  h1: 'Stage a Lugano: guida per frontalieri e studenti italiani',
  lede: "Uno stage a Lugano segue le regole del lavoro svizzero: contano la durata, la paga scritta nel contratto e dove abiti. Questa guida spiega quando basta la notifica online e quando serve il permesso G, che cosa si trattiene dalla paga e dove cercare i posti aperti.",
  updatedLabel: 'Aggiornato',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Lavoro Ticino',
  ctaJobs: 'Vedi offerte di stage a Lugano',
  ctaSimulator: 'Simula il netto dallo stage',
  relatedLabel: 'Risorse collegate',
  faqTitle: 'Domande frequenti',
  sourcesLabel: 'Fonti',
  sources: [
    {
      label: 'Cantone Ticino — concorsi e candidature spontanee per stage',
      href: 'https://www.concorsi.ti.ch/',
    },
    {
      label: 'SEM — procedura di notifica per impieghi fino a tre mesi',
      href: 'https://www.sem.admin.ch/it/procedura-di-notifica',
    },
    {
      label: 'Cantone Ticino — linee guida sugli stage e il salario minimo',
      href: 'https://www4.ti.ch/fileadmin/DFE/DE-USML/commissione/Linee_guida_stage.pdf',
    },
  ],
  sections: [
    {
      title: "Quanto si guadagna in stage a Lugano",
      paragraphs: [
        "La paga di uno stage cambia molto da un datore all’altro e non esiste una statistica pubblica per settore: vale l’importo scritto nel bando o nel contratto. Se nel ramo c’è un contratto collettivo, controlla se fissa un minimo anche per gli stagisti.",
        "In Ticino il salario minimo cantonale non si applica a chi è in stage o in formazione solo se la formazione porta a un certificato ufficiale riconosciuto. Il Cantone ha pubblicato delle linee guida con i criteri che distinguono uno stage vero da un normale posto di lavoro.",
        "Uno stage non pagato fuori da un percorso di studi va guardato con attenzione. Per il Codice delle obbligazioni, se fai un lavoro che di solito si paga, il contratto di lavoro esiste anche senza firma e il salario è dovuto. Chiedi sempre un accordo scritto con durata, compiti, paga e nome di chi ti segue.",
      ],
    },
    {
      title: "Permesso G o notifica: che cosa serve",
      paragraphs: [
        "Per uno stage retribuito fino a tre mesi in un anno civile basta la notifica online, che il datore di lavoro fa al più tardi il giorno prima dell’inizio. Oltre i tre mesi serve il permesso G, che dura quanto il contratto o cinque anni se il contratto supera un anno. Devi abitare in uno Stato UE/AELS e rientrare almeno una volta a settimana.",
        "Dalla paga si trattengono AVS/AI/IPG (5,3 %), assicurazione contro la disoccupazione (1,1 %) e, se lavori almeno otto ore a settimana per lo stesso datore, l’assicurazione per gli infortuni fuori dal lavoro. Il secondo pilastro è obbligatorio solo sopra {pension.lppEntry.dot} CHF l’anno (valore {pension.year.plain}): molti stage restano sotto.",
      ],
    },
    {
      title: "Dove trovare stage aperti a Lugano",
      paragraphs: [
        "Qui sopra trovi gli stage che rileviamo a Lugano e dintorni. Il Cantone pubblica ogni anno un bando per candidature spontanee a stage durante e dopo gli studi universitari: cercalo su concorsi.ti.ch.",
        "USI e SUPSI hanno servizi per la carriera e molti corsi prevedono un tirocinio: se studi lì, comincia da loro. Se studi in Italia, chiedi all’ufficio tirocini della tua università se ha una convenzione con l’azienda e quale copertura assicurativa vale in Svizzera.",
      ],
    },
    {
      title: "Dopo lo stage",
      paragraphs: [
        "Nessuna fonte pubblica dice quanti stage diventano un’assunzione. Chiedilo al colloquio: quanti stagisti hanno avuto l’anno scorso e quanti sono rimasti. A metà percorso chiedi se è previsto un posto, così hai tempo per cercare altrove.",
        "Se passi a un contratto di lavoro cambiano la durata del permesso e la paga, e può scattare il secondo pilastro. Le regole fiscali invece restano quelle dei frontalieri: i nuovi pagano in Svizzera l’80 % dell’imposta ordinaria e dichiarano il reddito anche in Italia.",
      ],
    },
    {
      title: "Come preparare la candidatura",
      paragraphs: [
        "Le date delle selezioni le decide ogni azienda: controlla la pagina «lavora con noi» e chiedi quando si aprono le candidature per il periodo che ti interessa.",
        "Nella lettera scrivi in poche righe che cosa studi, che cosa sai già fare e perché quell’azienda. Indica le date in cui sei disponibile e se lo stage è richiesto dal piano di studi. Allega il curriculum, l’elenco degli esami e i certificati di lingua che hai.",
        "Al colloquio prepara un esempio concreto di qualcosa che hai fatto, anche un progetto universitario, e due domande sui compiti dello stage.",
      ],
    },
  ],
  faqs: [
    {
      question: "Quanto dura uno stage a Lugano?",
      answer:
        "Lo decide il datore di lavoro ed è scritto nel contratto. La durata conta anche per i documenti: fino a tre mesi in un anno civile basta la notifica online, oltre serve il permesso G.",
    },
    {
      question: "Posso fare uno stage in Svizzera come studente italiano non laureato?",
      answer:
        "Sì, se l’azienda ti accetta e, per un tirocinio previsto dal corso, se l’università è d’accordo. Per uno stage retribuito fino a tre mesi il datore di lavoro fa la notifica online; oltre serve il permesso G.",
    },
    {
      question: "Lo stage a Lugano è tassato in Italia o in Svizzera?",
      answer:
        "Di regola la Svizzera trattiene l’imposta alla fonte sulla paga. Se sei un nuovo frontaliere la dichiari anche in Italia, con il credito per l’imposta svizzera. Per uno stage breve o senza rientri regolari chiedi a un commercialista o a un patronato.",
    },
  ],
};

const IT_CONTRATTI: CareerLandingCopy = {
  title: 'Contratti lavoro frontalieri: guida CCL',
  description:
    "Contratto di lavoro svizzero per frontalieri: prova, disdetta, vacanze, straordinari, malattia, secondo pilastro, contratto collettivo e imposte.",
  h1: 'Contratti di lavoro per frontalieri: guida al CCL e all\'accordo fiscale',
  lede: "Prima di firmare un contratto svizzero conviene sapere che cosa fissa la legge, che cosa aggiunge il contratto collettivo del settore e che cosa puoi trattare tu. Questa guida mette in fila le clausole da leggere e le regole che valgono per chi abita in Italia.",
  updatedLabel: 'Aggiornato',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Lavoro Ticino',
  ctaJobs: 'Offerte di lavoro per frontalieri',
  ctaSimulator: 'Calcola il netto con il nuovo accordo',
  relatedLabel: 'Risorse collegate',
  faqTitle: 'Domande frequenti',
  sourcesLabel: 'Fonti',
  sources: [
 // locale-segment-ok: official external SECO source used across locales
    { label: 'SECO — PD U1', href: 'https://www.arbeit.swiss/it/persone-in-cerca-dimpiego/prestazioni-dellassicurazione' },
    {
      label:
        'Accordo Italia-Svizzera sui frontalieri del 23 dicembre 2020 (AFC)',
      href: 'https://www.estv.admin.ch/it',
    },
    {
      label:
        'Codice delle obbligazioni (CO) — Titolo decimo: Contratto di lavoro',
      href: 'https://www.fedlex.admin.ch/eli/cc/27/317_321_377/it',
    },
    {
      label: 'SECO — contratti collettivi di obbligatorietà generale, Confederazione',
      href: 'https://www.seco.admin.ch/it/contratti-collettivi-di-lavoro-confederazione',
    },
    {
      label: 'SECO — contratti collettivi di obbligatorietà generale, Ticino',
      href: 'https://www.seco.admin.ch/it/contratti-collettivi-di-lavoro-ticino',
    },
    {
      label: 'UFSP — assicurazione malattia dei frontalieri',
      href: 'https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera',
    },
    {
      label:
        'Ufficio Popolazione Ticino — Permesso G per frontalieri',
      href: 'https://www4.ti.ch/di/spop/stranieri/dettaglio-permesso-g/',
    },
  ],
  sections: [
    {
      title: "Il contratto collettivo: quando vale per te",
      paragraphs: [
        "Il contratto collettivo di lavoro (CCL) è un accordo tra datori di lavoro e sindacati che fissa le condizioni minime di un settore: salari, orario, vacanze, supplementi, disdetta. Quando è dichiarato di obbligatorietà generale vale per tutte le aziende e i lavoratori del settore, frontalieri compresi, anche se il contratto non lo nomina.",
        "Il tuo contratto può essere più favorevole del CCL, non meno favorevole. Hanno contratti collettivi, per esempio, il prestito di personale, l’edilizia, gli alberghi e ristoranti e l’industria metalmeccanica; ospedali e cliniche hanno spesso accordi propri, validi per chi li ha firmati.",
        "Gli elenchi aggiornati dei CCL obbligatori, federali e ticinesi, sono sul sito della SECO. Dove non c’è un CCL valgono il Codice delle obbligazioni, la legge sul lavoro e, in Ticino, il salario minimo cantonale.",
      ],
    },
    {
      title: "Le imposte: che cosa cambia tra vecchi e nuovi frontalieri",
      paragraphs: [
        "L’accordo tra Italia e Svizzera del 23 dicembre 2020 si applica dal 1° gennaio 2024. I «vecchi frontalieri» hanno lavorato come frontalieri in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023 e abitano in un comune entro 20 km dal confine: sul salario pagano le imposte solo in Svizzera.",
        "I «nuovi frontalieri» pagano in Svizzera l’80 % dell’imposta alla fonte ordinaria e dichiarano lo stipendio anche in Italia, dove si scala l’imposta svizzera entro i limiti del credito d’imposta. A parità di lordo il loro netto è di solito più basso.",
        "La differenza dipende da stipendio, famiglia e comune di residenza, quindi una percentuale unica non esiste. Inserisci i tuoi dati nel calcolatore prima di rispondere a un’offerta e confronta il netto, non il lordo.",
      ],
    },
    {
      title: "Clausole da controllare prima di firmare",
      paragraphs: [
        "Paga e orario: (1) salario lordo annuo, mensile o orario e numero di mensilità, perché la tredicesima è dovuta solo se la prevedono il contratto o il CCL; (2) percentuale di impiego e ore a settimana, con un massimo di legge di 45 o 50 ore secondo l’attività; (3) straordinari: per il Codice delle obbligazioni si pagano con un supplemento del 25 % o si recuperano, salvo un diverso accordo scritto.",
        "Prova e disdetta: (4) il primo mese è di prova e può arrivare a tre se è scritto, con sette giorni di disdetta; (5) dopo la prova la disdetta segue l’anzianità, per legge 1 mese nel primo anno di servizio, 2 dal secondo al nono, 3 dal decimo, sempre per la fine di un mese; contratto e CCL possono fissare termini diversi.",
        "Assenze: (6) almeno quattro settimane di vacanza l’anno, cinque fino ai 20 anni compiuti; (7) in caso di malattia il datore paga il salario per un tempo limitato, almeno tre settimane nel primo anno. Molti contratti prevedono al suo posto un’assicurazione d’indennità giornaliera: guarda la percentuale, la durata e da quale giorno paga.",
        "Clausole che restano dopo: (8) il divieto di concorrenza vale solo se è scritto e se hai avuto accesso a clienti o segreti; deve essere limitato e di regola non supera tre anni; (9) se il datore ti paga un corso, leggi quanto dovresti restituire e fino a quando; (10) il secondo pilastro è obbligatorio sopra {pension.lppEntry.dot} CHF l’anno: chiedi quanto versa il datore, perché può pagare più della metà.",
      ],
    },
    {
      title: "Assicurazione malattia, disoccupazione e pensione",
      paragraphs: [
        "Entro tre mesi dall’inizio del lavoro scegli l’assicurazione malattia. Se vuoi restare nel servizio sanitario italiano devi chiedere l’esenzione al Cantone in cui lavori: in Ticino all’Istituto delle assicurazioni sociali. Il modulo S1 serve nel caso opposto, cioè a chi si assicura in Svizzera e abita in Italia.",
        "Se perdi il lavoro, l’indennità di disoccupazione si chiede in Italia all’INPS. Si calcola sulla retribuzione svizzera, entro il massimale della NASpI. Il PD U1 certifica i periodi assicurativi e lavorativi svizzeri e lo rilascia una cassa di disoccupazione svizzera: non trasferisce i contributi. Il PD U2 riguarda invece l’esportazione di prestazioni durante la ricerca di lavoro all’estero, una procedura distinta.",
        "Quando lasci la Svizzera per l’Italia, la parte obbligatoria del secondo pilastro resta su un conto o una polizza di libero passaggio finché in Italia sei assicurato per obbligo. La parte sovraobbligatoria si può incassare.",
      ],
    },
    {
      title: "Errori frequenti quando si tratta",
      paragraphs: [
        "Guardare solo il lordo. Con lo stesso lordo un vecchio e un nuovo frontaliere prendono netti diversi, e contano anche le mensilità, le ore e quanto il datore versa per il secondo pilastro.",
        "Firmare un divieto di concorrenza senza leggerlo. Un giudice può ridurre un divieto eccessivo, ma è meglio chiedere prima di limitarne durata, zona e attività. Se il datore ti licenzia senza un motivo dato da te, il divieto cade.",
        "Accontentarsi delle promesse a voce. Bonus, aumento dopo la prova, giorni di lavoro da casa e corsi pagati vanno scritti nel contratto o in un allegato.",
      ],
    },
  ],
  faqs: [
    {
      question: "Sono un nuovo frontaliere: posso scegliere di essere tassato solo in Svizzera?",
      answer:
        "No. L’imposizione solo in Svizzera vale per chi ha lavorato come frontaliere in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023 e abita in un comune entro 20 km dal confine. Per i nuovi la Svizzera trattiene l’80 % dell’imposta alla fonte ordinaria e l’Italia tassa il reddito con il credito d’imposta.",
    },
    {
      question: "Il mio contratto svizzero non menziona il CCL: come faccio a sapere se ne ho uno?",
      answer:
        "Un CCL di obbligatorietà generale vale anche se il contratto non lo cita. Cerca il tuo settore negli elenchi della SECO, uno federale e uno per il Ticino, oppure chiedilo per iscritto al datore di lavoro o a un sindacato.",
    },
    {
      question: "Se mi licenziano ho diritto alla NASpI italiana anche se lavoravo in Svizzera?",
      answer:
        "Sì, se rispetti i requisiti: chi abita in Italia chiede l’indennità all’INPS, che la calcola sulla retribuzione svizzera entro il massimale. Il documento U1, che attesta i periodi di lavoro, lo rilascia una cassa di disoccupazione svizzera.",
    },
  ],
};

const IT_COPY: Record<CareerLandingId, CareerLandingCopy> = {
  'agenzie-lavoro-lugano': IT_AGENZIE,
  'concorsi-pubblici-lugano': IT_CONCORSI,
  'stage-lugano': IT_STAGE,
  'contratti-lavoro-frontalieri': IT_CONTRATTI,
};

// ─────────────────────────────────────────────────────────────────
// EN / DE / FR — condensed variants
// Each covers the same IT structure: context, who is concerned, key data,
// sources cited. No placeholder / "coming soon" strings.
// ─────────────────────────────────────────────────────────────────

function condenseFor(
  locale: 'en' | 'de' | 'fr',
  id: CareerLandingId,
): CareerLandingCopy {
  const base = IT_COPY[id];
  const L = LOCALE_STRINGS[locale];

  // Title / description are fully localised per-landing below.
  const meta = META_BY_LOCALE_AND_ID[locale][id];

  // Build 4 condensed sections per page, each with 2 paragraphs, which
  // clears 400 words comfortably when combined with the lede (~50w).
  const sections = CONDENSED_SECTIONS[locale][id];
  const faqs = CONDENSED_FAQS[locale][id];

  return {
    title: meta.title,
    description: meta.description,
    h1: meta.h1,
    lede: meta.lede,
    updatedLabel: L.updatedLabel,
    breadcrumbHome: L.breadcrumbHome,
    breadcrumbJobs: L.breadcrumbJobs,
    ctaJobs: L.ctaJobs,
    ctaSimulator: L.ctaSimulator,
    relatedLabel: L.relatedLabel,
    faqTitle: L.faqTitle,
    sourcesLabel: L.sourcesLabel,
    sources: base.sources, // citations are source URLs — keep the same links
    sections,
    faqs,
  };
}

const LOCALE_STRINGS = {
  en: {
    updatedLabel: 'Updated',
    breadcrumbHome: 'Home',
    breadcrumbJobs: 'Ticino jobs',
    ctaJobs: 'See all Ticino job openings',
    ctaSimulator: 'Calculate your net salary',
    relatedLabel: 'Related resources',
    faqTitle: 'Frequently asked questions',
    sourcesLabel: 'Sources',
  },
  de: {
    updatedLabel: 'Aktualisiert',
    breadcrumbHome: 'Startseite',
    breadcrumbJobs: 'Tessin-Jobs',
    ctaJobs: 'Alle Tessin-Stellenangebote',
    ctaSimulator: 'Nettolohn berechnen',
    relatedLabel: 'Verwandte Ressourcen',
    faqTitle: 'Häufige Fragen',
    sourcesLabel: 'Quellen',
  },
  fr: {
    updatedLabel: 'Mis à jour',
    breadcrumbHome: 'Accueil',
    breadcrumbJobs: 'Emplois Tessin',
    ctaJobs: 'Voir toutes les offres au Tessin',
    ctaSimulator: 'Calculer votre salaire net',
    relatedLabel: 'Ressources liées',
    faqTitle: 'Questions fréquentes',
    sourcesLabel: 'Sources',
  },
} as const;

const META_BY_LOCALE_AND_ID: Record<
  'en' | 'de' | 'fr',
  Record<
    CareerLandingId,
    { title: string; description: string; h1: string; lede: string }
  >
> = {
  en: {
    'agenzie-lavoro-lugano': {
      title: 'Staffing agencies in Lugano: SECO guide',
      description:
        "Staffing agencies in Lugano and Ticino: open listings, how to check the licence, what the contract must contain and which fees are not allowed.",
      h1: 'Staffing agencies in Lugano: a cross-border worker guide',
      lede: "Before you sign with an agency, check two things: that it is licensed and what the contract says. This guide explains how to read the SECO register, which fees an agency may and may not charge you, and what changes if you work with a G permit.",
    },
    'concorsi-pubblici-lugano': {
      title: 'Public-sector jobs in Ticino: guide',
      description:
        'Open public-sector jobs in Lugano and Canton Ticino: nurses, administrative staff, assistant doctors, interns. Requirements and deadlines.',
      h1: 'Open public-sector jobs in Ticino: guide',
      lede: "This guide lists the open public-sector notices in Ticino, with employer, deadline and a link to the original notice. It also explains when a cross-border worker can apply and what to check in the notice.",
    },
    'stage-lugano': {
      title: 'Internships in Lugano: guide',
      description:
        "Internships in Lugano: open positions, when the online notification is enough and when you need a G permit, pay, contributions and tax.",
      h1: 'Internships in Lugano: a guide for Italian students',
      lede: "An internship in Lugano follows Swiss employment rules: what counts is its length, the pay written in the contract and where you live. This guide explains when the online notification is enough and when you need a G permit, what is deducted from your pay and where to find open positions.",
    },
    'contratti-lavoro-frontalieri': {
      title: 'Cross-border contracts: CCL & tax guide',
      description:
        "Swiss employment contracts for cross-border workers: trial period, notice, holidays, overtime, sickness, second pillar, collective agreements and tax.",
      h1: 'Cross-border employment contracts: guide to collective agreements and the tax treaty',
      lede: "Before you sign a Swiss contract, it helps to know what the law sets, what the sector’s collective agreement adds and what you can negotiate yourself. This guide goes through the clauses to read and the rules that apply if you live in Italy.",
    },
  },
  de: {
    'agenzie-lavoro-lugano': {
      title: 'Personalvermittlung Lugano: SECO',
      description:
        "Personalvermittler in Lugano und im Tessin: offene Anzeigen, Bewilligung prüfen, was im Vertrag stehen muss und welche Gebühren nicht erlaubt sind.",
      h1: 'Personalvermittler in Lugano: Grenzgänger-Leitfaden',
      lede: "Bevor Sie bei einer Agentur unterschreiben, prüfen Sie zwei Dinge: ob sie bewilligt ist und was im Vertrag steht. Dieser Leitfaden erklärt, wie man das SECO-Verzeichnis liest, welche Gebühren eine Agentur verlangen darf und was mit einer G-Bewilligung anders ist.",
    },
    'concorsi-pubblici-lugano': {
      title: 'Öffentliche Stellen Tessin: Leitfaden',
      description:
        'Offene öffentliche Stellen in Lugano und im Kanton Tessin: Pflege, Verwaltung, Assistenzärzte, Praktika. Anforderungen und Bewerbungsfristen.',
      h1: 'Offene öffentliche Stellen im Tessin: Leitfaden',
      lede: "Dieser Leitfaden sammelt die offenen öffentlichen Ausschreibungen im Tessin mit Arbeitgeber, Frist und Link zur Originalausschreibung. Er erklärt auch, wann sich Grenzgänger bewerben können und worauf Sie in der Ausschreibung achten.",
    },
    'stage-lugano': {
      title: 'Praktikum in Lugano: Leitfaden',
      description:
        "Praktikum in Lugano: offene Stellen, wann die Online-Meldung genügt und wann es die G-Bewilligung braucht, Lohn, Abzüge und Steuern.",
      h1: 'Praktikum in Lugano: Leitfaden für italienische Studierende',
      lede: "Für ein Praktikum in Lugano gelten die Schweizer Arbeitsregeln: Es zählen die Dauer, der Lohn im Vertrag und Ihr Wohnort. Dieser Leitfaden erklärt, wann die Online-Meldung genügt und wann es die G-Bewilligung braucht, was vom Lohn abgezogen wird und wo offene Stellen zu finden sind.",
    },
    'contratti-lavoro-frontalieri': {
      title: 'Grenzgänger-Verträge: GAV & Steuern',
      description:
        "Schweizer Arbeitsvertrag für Grenzgänger: Probezeit, Kündigung, Ferien, Überstunden, Krankheit, zweite Säule, GAV und Steuern.",
      h1: 'Grenzgänger-Arbeitsverträge: Leitfaden zu GAV und Steuerabkommen',
      lede: "Vor der Unterschrift lohnt es sich zu wissen, was das Gesetz festlegt, was der Gesamtarbeitsvertrag (GAV) der Branche ergänzt und was Sie selbst aushandeln können. Dieser Leitfaden geht die wichtigen Klauseln durch und erklärt die Regeln für Personen mit Wohnsitz in Italien.",
    },
  },
  fr: {
    'agenzie-lavoro-lugano': {
      title: "Agences d'intérim à Lugano: guide SECO",
      description:
        "Agences d’intérim et de placement à Lugano et au Tessin : annonces ouvertes, autorisation à vérifier, contenu du contrat et frais interdits.",
      h1: "Agences d'intérim à Lugano: guide pour frontaliers",
      lede: "Avant de signer avec une agence, vérifiez deux choses : qu’elle est autorisée et ce que dit le contrat. Ce guide explique comment lire le registre du SECO, quels frais une agence peut demander ou non, et ce qui change avec un permis G.",
    },
    'concorsi-pubblici-lugano': {
      title: 'Concours publics Tessin: guide',
      description:
        "Postes publics ouverts à Lugano et au Canton Tessin : infirmiers, administratifs, médecins assistants, stages. Conditions et délais.",
      h1: 'Concours publics ouverts au Tessin: guide',
      lede: "Ce guide réunit les concours publics ouverts au Tessin, avec l’employeur, l’échéance et le lien vers l’avis original. Il explique aussi quand un frontalier peut postuler et ce qu’il faut vérifier dans l’avis.",
    },
    'stage-lugano': {
      title: 'Stages à Lugano: guide frontaliers',
      description:
        "Stages à Lugano : offres ouvertes, quand l’annonce en ligne suffit et quand il faut le permis G, salaire, cotisations et impôts.",
      h1: 'Stages à Lugano: guide pour étudiants italiens frontaliers',
      lede: "Un stage à Lugano suit les règles suisses du travail : ce qui compte, c’est sa durée, le salaire inscrit dans le contrat et votre lieu de résidence. Ce guide explique quand l’annonce en ligne suffit et quand il faut le permis G, ce qui est retenu sur le salaire et où chercher les offres ouvertes.",
    },
    'contratti-lavoro-frontalieri': {
      title: 'Contrats travail frontaliers: guide CCT',
      description:
        "Contrat de travail suisse pour frontaliers : essai, congé, vacances, heures supplémentaires, maladie, deuxième pilier, CCT et impôts.",
      h1: 'Contrats de travail frontaliers: guide aux CCT et à l\'accord fiscal',
      lede: "Avant de signer un contrat suisse, il est utile de savoir ce que fixe la loi, ce qu’ajoute la convention collective (CCT) de la branche et ce que vous pouvez négocier. Ce guide passe en revue les clauses à lire et les règles qui valent pour les personnes domiciliées en Italie.",
    },
  },
};

// Condensed 4-section bodies per locale × id. Each section ≈60-80 words.
const CONDENSED_SECTIONS: Record<
  'en' | 'de' | 'fr',
  Record<CareerLandingId, CareerLandingSection[]>
> = {
  en: {
    'agenzie-lavoro-lugano': [
      {
        title: "How to recognise a licensed agency",
        paragraphs: [
          "An agency can do two different things. In placement it introduces you to a company that hires you directly. In staff leasing, that is temporary work, you sign with the agency, which sends you to work at a client company. Both need a cantonal licence, valid throughout Switzerland. Activity involving other countries also needs a federal licence from SECO: this covers a cross-border worker’s first job in Switzerland. An agency based in Italy cannot lease staff to companies in Switzerland.",
          "SECO’s public register can be searched by name, town or region. It says whether a company is licensed for placement, for staff leasing or for both, and whether it may work across the border. It does not show withdrawn licences: if an agency is missing, ask for a copy of its licence before you sign.",
        ],
      },
      {
        title: "Which agencies are hiring in Ticino",
        paragraphs: [
          "The list above comes from the listings agencies publish under their own name for jobs in Ticino. The number next to each name is its open listings. It is not a list of every licensed agency: for that, use the SECO register.",
          "You can register with several agencies. Compare hourly pay, length of the assignment and notice periods, and note which companies each one has sent your CV to, so that you are not put forward twice for the same job.",
        ],
      },
      {
        title: "What a temporary work contract must contain",
        paragraphs: [
          "The contract must be in writing and, except in urgent cases, signed before you start. It states the type of work, the place and start date, the duration or notice period, the hours, the pay with expenses and deductions, the rules for overtime, sickness, maternity, accident and holidays, and the payment dates.",
          "Temporary work is covered throughout Switzerland by the collective agreement for staff leasing. It provides for a 13th salary, a 42-hour week, a 25 % supplement from the 45th hour of the week and 20 days of holiday a year (8.33 % on hourly pay), or 25 days (10.6 %) up to age 20 and from age 50. Minimum wages change every year and by region: check the current table. For open-ended assignments the notice period is two working days in the first three months, seven days from the fourth to the sixth month and one month from the seventh.",
        ],
      },
      {
        title: "G permit and mistakes to avoid",
        paragraphs: [
          "For jobs of up to three months in a calendar year the online notification is enough: the employer, meaning the agency, files it no later than the day before you start. Beyond three months you need a G permit. Swiss tax is withheld from your pay, and within three months of starting you choose your health insurance: the Swiss one, or an exemption requested from the canton so that you stay in the Italian health service.",
          "Do not pay what is not due. In temporary work the agency may not ask you for money or keep part of your pay. In placement it may charge a registration fee of up to CHF 45 and, only if you sign a contract, a commission of up to 5 % of the first gross annual salary. Refuse any pay off the books: undeclared work is illegal and that part shows no pension or unemployment contributions.",
        ],
      },
    ],
    'concorsi-pubblici-lugano': [
      {
        title: "How a cantonal competition works",
        paragraphs: [
          "Vacancies in the cantonal administration are published on concorsi.ti.ch, each with a reference number (for example “23/26”), the requirements, the workload, the salary class and the deadline. By law a notice stays online for at least 15 days, or 8 in urgent cases, so there may be little time to prepare your application.",
          "Hospitals, municipalities, universities and other bodies have their own procedures. The public hospital group EOC, for instance, publishes its jobs and receives applications on its own website. Each notice lists the documents required: usually a letter, a CV, diplomas and work references.",
        ],
      },
      {
        title: 'How the list of open competitions is updated',
        paragraphs: [
          'The table above is built from the listings we read every day on the portals of public bodies (Canton, OSC, EOC, municipalities, SUPSI, USI and others). A listing leaves the open list and the count when its deadline has passed, when the source withdraws it or after 7 days without verification. If the source cannot be read, it stays in a separate list, with the date it was last seen, for at most 30 days.',
          'Deadlines can change and not every body states them in a readable way: always check the original notice before applying. The list is not exhaustive: for cantonal competitions the concorsi.ti.ch portal is authoritative.',
        ],
      },
      {
        title: "Requirements for Italian cross-border workers",
        paragraphs: [
          "An Italian citizen can apply when the notice does not ask for Swiss citizenship or for residence in Switzerland or in the canton. Swiss citizenship is mandatory for positions that involve exercising public authority, and the cantonal government may require residence for a permanent appointment. The notice says so: read it before you prepare your documents.",
          "With equal qualifications, EOC gives priority to people who live in Ticino or Switzerland, and the same preference applies to auxiliary staff of the canton. Regulated professions, such as those in healthcare, need the Italian qualification to be recognised: recognition.swiss shows the right body for each one.",
        ],
      },
      {
        title: 'Salaries in the cantonal administration',
        paragraphs: [
          'The cantonal administration applies the law on the salaries of State employees and teachers. The scale valid from 1 January 2026 has 20 classes, each with 24 increments: at 100% and over 13 monthly payments it runs from CHF 41,834 gross a year (class 1, no increments) to CHF 228,534 (class 20 at the top). Class 5, for example, runs from CHF 63,297 to CHF 99,178. The class of each position is set by the regulation on functions and classifications: the one stated in the job notice applies (source: Canton Ticino human resources section, 2026 salary scale).',
          "Our salary calculator gives you the net from the gross of the class stated in the notice. For a cross-border worker the net also depends on the municipality you live in and on when you started working in Switzerland, because these decide how you are taxed.",
        ],
      },
    ],
    'stage-lugano': [
      {
        title: "How much you earn on a Lugano internship",
        paragraphs: [
          "Internship pay differs widely from one employer to another and there is no public statistic by sector: the amount written in the notice or contract applies. If the sector has a collective agreement, check whether it sets a minimum for interns too. In Ticino, interns and trainees are exempt from the cantonal minimum wage only if the training leads to an officially recognised certificate.",
          "Look carefully at an unpaid internship outside a course of study. Under the Code of Obligations, if you do work that is normally paid, an employment contract exists even without a signature and the wage is due. Always ask for a written agreement with the length, the tasks, the pay and the name of the person supervising you.",
        ],
      },
      {
        title: "G permit or notification: which one you need",
        paragraphs: [
          "For a paid internship of up to three months in a calendar year the online notification is enough; the employer files it no later than the day before you start. Beyond three months you need a G permit, valid for the length of the contract, or five years if the contract is longer than one year. You must live in an EU/EFTA country and return home at least once a week.",
          "Deductions from pay are AVS/AI/IPG (5.3 %), unemployment insurance (1.1 %) and, if you work at least eight hours a week for the same employer, insurance for accidents outside work. The second pillar is mandatory only above CHF {pension.lppEntry.comma} a year, so many internships stay below it.",
        ],
      },
      {
        title: "Where to find open internships",
        paragraphs: [
          "Above you find the internships we collect in and around Lugano. Every year the canton publishes a notice for spontaneous applications to internships during and after university studies: look for it on concorsi.ti.ch.",
          "USI and SUPSI have career services, and many of their courses include a placement: if you study there, start with them. If you study in Italy, ask your university’s placement office whether it has an agreement with the company and which insurance covers you in Switzerland.",
        ],
      },
      {
        title: "After the internship",
        paragraphs: [
          "No public source says how many internships turn into a job. Ask at the interview: how many interns did they have last year, and how many stayed? Halfway through, ask whether a position is planned, so that you have time to look elsewhere.",
          "If you move on to an employment contract, the permit’s validity and your pay change, and the second pillar may start. The tax rules stay those for cross-border workers: new ones pay 80 % of the ordinary tax in Switzerland and also declare the income in Italy.",
        ],
      },
    ],
    'contratti-lavoro-frontalieri': [
      {
        title: "Collective agreements: when they apply to you",
        paragraphs: [
          "A collective agreement (CCL in Italian) is signed by employers and unions and sets a sector’s minimum conditions: pay, hours, holidays, supplements, notice. Once declared generally binding, it applies to every company and worker in the sector, cross-border workers included, even if your contract does not mention it. Your contract may be more favourable, not less.",
          "Staff leasing, construction, hotels and restaurants and the metal industry have collective agreements, for example; hospitals and clinics often have their own, valid for those that signed them. SECO keeps the current lists, one federal and one for Ticino. Where there is no agreement, the Code of Obligations, the Labour Act and, in Ticino, the cantonal minimum wage apply.",
        ],
      },
      {
        title: "Tax: old and new cross-border workers",
        paragraphs: [
          "The Italy–Switzerland agreement of 23 December 2020 has applied since 1 January 2024. “Old” cross-border workers worked as such in Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023 and live in a municipality within 20 km of the border: they pay tax on their salary only in Switzerland. “New” ones pay 80 % of the ordinary source tax in Switzerland and also declare the salary in Italy, with a credit for the Swiss tax.",
          "On the same gross, the net of a new cross-border worker is usually lower. The gap depends on salary, family and municipality, so there is no single percentage. Enter your own figures in the calculator before you answer an offer.",
        ],
      },
      {
        title: "Clauses to check before you sign",
        paragraphs: [
          "Pay and hours: gross salary and number of monthly payments (a 13th is due only if the contract or the collective agreement provides for it), workload, weekly hours (the legal maximum is 45 or 50, depending on the job) and overtime, which is paid with a 25 % supplement or taken as time off unless agreed otherwise in writing. The first month is a trial period, extendable to three in writing, with seven days’ notice. After that the legal notice is one month in the first year of service, two from the second to the ninth and three from the tenth.",
          "You have at least four weeks of holiday a year, five up to age 20. If you are ill, the employer pays your salary for a limited time, at least three weeks in the first year; many contracts replace this with daily sickness insurance, so check the percentage, the duration and the first day covered. A non-compete clause is valid only in writing and if you had access to clients or secrets, and as a rule for no more than three years. If the employer pays for a course, read how much you would have to pay back and until when.",
        ],
      },
      {
        title: "Health insurance, unemployment and pension",
        paragraphs: [
          "Within three months of starting you choose your health insurance. To stay in the Italian health service you must request an exemption from the canton where you work. The S1 form is for the opposite case: people insured in Switzerland who live in Italy. If you lose your job you claim unemployment benefit in Italy from INPS, which calculates it on your Swiss pay up to the NASpI ceiling; a Swiss unemployment fund issues the U1 document.",
          "The second pillar is mandatory above CHF {pension.lppEntry.comma} a year: ask how much the employer pays, because it can be more than half. When you leave Switzerland for Italy, the mandatory part stays in a vested benefits account for as long as you are compulsorily insured in Italy; the extra-mandatory part can be paid out.",
        ],
      },
    ],
  },
  de: {
    'agenzie-lavoro-lugano': [
      {
        title: "Eine bewilligte Agentur erkennen",
        paragraphs: [
          "Eine Agentur kann zwei verschiedene Dinge tun. Bei der Arbeitsvermittlung stellt sie Sie einer Firma vor, die Sie direkt anstellt. Beim Personalverleih, also bei der Temporärarbeit, schliessen Sie den Vertrag mit der Agentur, die Sie bei einem Kunden einsetzt. Beides braucht eine kantonale Bewilligung, die in der ganzen Schweiz gilt. Für Tätigkeiten mit dem Ausland braucht es zusätzlich eine Bewilligung des SECO: Das betrifft die erste Stelle eines Grenzgängers in der Schweiz. Eine Agentur mit Sitz in Italien darf kein Personal an Firmen in der Schweiz verleihen.",
          "Das öffentliche Verzeichnis des SECO lässt sich nach Name, Ort oder Region durchsuchen. Es zeigt, ob eine Firma für die Vermittlung, den Verleih oder beides bewilligt ist und ob sie auch grenzüberschreitend arbeiten darf. Entzogene Bewilligungen zeigt es nicht: Fehlt eine Agentur, verlangen Sie vor der Unterschrift eine Kopie der Bewilligung.",
        ],
      },
      {
        title: "Welche Agenturen im Tessin Personal suchen",
        paragraphs: [
          "Die Liste oben stammt aus den Anzeigen, die Agenturen unter eigenem Namen für Stellen im Tessin veröffentlichen. Die Zahl neben dem Namen ist die Zahl der offenen Anzeigen. Es ist keine Liste aller bewilligten Agenturen: Dafür gibt es das Verzeichnis des SECO.",
          "Sie können sich bei mehreren Agenturen melden. Vergleichen Sie Stundenlohn, Einsatzdauer und Kündigungsfristen, und notieren Sie, an welche Firmen jede Agentur Ihren Lebenslauf geschickt hat. So werden Sie nicht zweimal für dieselbe Stelle vorgeschlagen.",
        ],
      },
      {
        title: "Was im Temporärvertrag stehen muss",
        paragraphs: [
          "Der Vertrag ist schriftlich und wird, ausser in dringenden Fällen, vor dem Arbeitsbeginn unterschrieben. Er nennt die Art der Arbeit, Ort und Beginn, Dauer oder Kündigungsfrist, Arbeitszeit, Lohn mit Spesen und Abzügen, die Regeln für Überstunden, Krankheit, Mutterschaft, Unfall und Ferien sowie die Zahlungstermine.",
          "Für die Temporärarbeit gilt in der ganzen Schweiz der Gesamtarbeitsvertrag (GAV) Personalverleih. Er sieht einen 13. Monatslohn, 42 Stunden pro Woche, einen Zuschlag von 25 % ab der 45. Wochenstunde und 20 Ferientage pro Jahr vor (8,33 % auf dem Stundenlohn), bis zum Alter von 20 und ab 50 Jahren 25 Tage (10,6 %). Die Mindestlöhne ändern sich jedes Jahr und je nach Region: Massgebend ist die geltende Tabelle. Bei unbefristeten Einsätzen beträgt die Kündigungsfrist in den ersten drei Monaten zwei Arbeitstage, vom vierten bis zum sechsten Monat sieben Tage und ab dem siebten einen Monat.",
        ],
      },
      {
        title: "G-Bewilligung und Fehler, die Sie vermeiden",
        paragraphs: [
          "Für Einsätze bis drei Monate pro Kalenderjahr genügt die Online-Meldung: Der Arbeitgeber, also die Agentur, erledigt sie spätestens am Tag vor dem Beginn. Darüber hinaus brauchen Sie die G-Bewilligung. Vom Lohn wird die Schweizer Quellensteuer abgezogen. Innert drei Monaten nach Arbeitsbeginn wählen Sie die Krankenversicherung: die schweizerische oder eine Befreiung, die Sie beim Kanton beantragen, um im italienischen Gesundheitsdienst zu bleiben.",
          "Zahlen Sie nichts, was nicht geschuldet ist. Bei Temporärarbeit darf die Agentur weder Geld verlangen noch einen Teil des Lohns behalten. Bei der Vermittlung darf sie höchstens 45 Franken Einschreibegebühr und, nur wenn ein Vertrag zustande kommt, bis zu 5 % des ersten Bruttojahreslohns verlangen. Lehnen Sie Lohn ohne Abrechnung ab: Schwarzarbeit ist verboten, und für diesen Teil sind keine Beiträge an AHV und Arbeitslosenversicherung ausgewiesen.",
        ],
      },
    ],
    'concorsi-pubblici-lugano': [
      {
        title: "So funktioniert eine kantonale Ausschreibung",
        paragraphs: [
          "Die Stellen der Kantonsverwaltung stehen auf concorsi.ti.ch, jeweils mit einer Nummer (zum Beispiel «23/26»), den Anforderungen, dem Pensum, der Lohnklasse und der Frist. Von Gesetzes wegen bleibt eine Ausschreibung mindestens 15 Tage online, in dringenden Fällen 8: Für die Bewerbung kann wenig Zeit bleiben.",
          "Spitäler, Gemeinden, Hochschulen und andere Stellen haben eigene Verfahren. Der Spitalverbund EOC zum Beispiel veröffentlicht seine Stellen auf der eigenen Website und nimmt dort die Bewerbungen entgegen. Jede Ausschreibung nennt die nötigen Unterlagen: meist Brief, Lebenslauf, Diplome und Arbeitszeugnisse.",
        ],
      },
      {
        title: 'So wird die Liste der offenen Concorsi aktualisiert',
        paragraphs: [
          'Die Tabelle oben entsteht aus den Stellen, die wir täglich auf den Portalen öffentlicher Arbeitgeber erfassen (Kanton, OSC, EOC, Gemeinden, SUPSI, USI und weitere). Eine Stelle verschwindet aus der Liste der offenen Ausschreibungen und aus der Zählung, wenn die Frist abgelaufen ist, die Quelle sie zurückzieht oder sie 7 Tage lang nicht bestätigt wurde. Ist die Quelle nicht lesbar, bleibt sie mit dem Datum der letzten Erfassung höchstens 30 Tage in einer separaten Liste.',
          'Fristen können sich ändern, und nicht jede Stelle nennt sie lesbar: Bitte vor der Bewerbung immer die Originalausschreibung prüfen. Die Liste ist nicht vollständig: Für kantonale Concorsi ist das Portal concorsi.ti.ch massgebend.',
        ],
      },
      {
        title: "Voraussetzungen für italienische Grenzgänger",
        paragraphs: [
          "Italienische Staatsangehörige können sich bewerben, wenn die Ausschreibung weder das Schweizer Bürgerrecht noch einen Wohnsitz in der Schweiz oder im Kanton verlangt. Das Bürgerrecht ist für Aufgaben mit hoheitlicher Gewalt vorgeschrieben, und für die feste Wahl kann der Staatsrat den Wohnsitz verlangen. Das steht in der Ausschreibung: Lesen Sie sie, bevor Sie die Unterlagen vorbereiten.",
          "Bei gleicher Eignung gibt das EOC Personen mit Wohnsitz im Tessin oder in der Schweiz den Vorrang; das Gleiche gilt beim Hilfspersonal des Kantons. Für reglementierte Berufe, etwa im Gesundheitswesen, muss der italienische Abschluss anerkannt werden: recognition.swiss zeigt die zuständige Stelle.",
        ],
      },
      {
        title: 'Gehälter in der Kantonsverwaltung',
        paragraphs: [
          'Die Kantonsverwaltung wendet das Gesetz über die Löhne der Staatsangestellten und Lehrpersonen an. Die ab 1. Januar 2026 gültige Skala hat 20 Klassen mit je 24 Erhöhungen: bei 100% und 13 Monatslöhnen reicht sie von CHF 41.834 brutto im Jahr (Klasse 1 ohne Erhöhungen) bis CHF 228.534 (Klasse 20, Maximum). Klasse 5 zum Beispiel reicht von CHF 63.297 bis CHF 99.178. Die Klasse jeder Funktion legt das Reglement über Funktionen und Einreihungen fest: massgebend ist die in der Ausschreibung genannte (Quelle: Personalabteilung des Kantons Tessin, Lohnskala 2026).',
          "Unser Lohnrechner zeigt den Nettolohn ausgehend vom Bruttolohn der Klasse in der Ausschreibung. Bei Grenzgängern hängt der Nettolohn auch von der Wohngemeinde und vom Beginn der Arbeit in der Schweiz ab, weil danach die Steuern berechnet werden.",
        ],
      },
    ],
    'stage-lugano': [
      {
        title: "Wie viel man im Praktikum in Lugano verdient",
        paragraphs: [
          "Der Praktikumslohn ist je nach Arbeitgeber sehr verschieden, und es gibt keine öffentliche Statistik nach Branche: Es gilt der Betrag in der Ausschreibung oder im Vertrag. Hat die Branche einen GAV, prüfen Sie, ob er auch für Praktika einen Mindestlohn festlegt. Im Tessin sind Praktika und Ausbildungen nur dann vom kantonalen Mindestlohn ausgenommen, wenn die Ausbildung zu einem offiziell anerkannten Abschluss führt.",
          "Prüfen Sie ein unbezahltes Praktikum ausserhalb eines Studiums genau. Nach dem Obligationenrecht besteht auch ohne Unterschrift ein Arbeitsvertrag, wenn Sie eine Arbeit leisten, die üblicherweise bezahlt wird, und der Lohn ist geschuldet. Verlangen Sie immer eine schriftliche Vereinbarung mit Dauer, Aufgaben, Lohn und dem Namen der Betreuungsperson.",
        ],
      },
      {
        title: "G-Bewilligung oder Meldung: was es braucht",
        paragraphs: [
          "Für ein bezahltes Praktikum bis drei Monate pro Kalenderjahr genügt die Online-Meldung, die der Arbeitgeber spätestens am Tag vor dem Beginn erledigt. Darüber hinaus braucht es die G-Bewilligung. Sie gilt so lange wie der Vertrag, bei einem Vertrag von mehr als einem Jahr fünf Jahre. Sie müssen in einem EU/EFTA-Staat wohnen und mindestens einmal pro Woche heimkehren.",
          "Vom Lohn abgezogen werden AHV/IV/EO (5,3 %), Arbeitslosenversicherung (1,1 %) und ab acht Wochenstunden beim selben Arbeitgeber die Versicherung für Nichtberufsunfälle. Die zweite Säule ist erst ab {pension.lppEntry.dot} CHF im Jahr obligatorisch, viele Praktika bleiben darunter.",
        ],
      },
      {
        title: "Wo Sie offene Praktika finden",
        paragraphs: [
          "Oben stehen die Praktika, die wir in Lugano und Umgebung erfassen. Der Kanton veröffentlicht jedes Jahr eine Ausschreibung für Spontanbewerbungen für Praktika während und nach dem Studium: Suchen Sie sie auf concorsi.ti.ch.",
          "USI und SUPSI haben Karrieredienste, und viele Studiengänge enthalten ein Praktikum: Wer dort studiert, beginnt am besten da. Wer in Italien studiert, fragt das Praktikumsbüro der Universität, ob es eine Vereinbarung mit der Firma gibt und welche Versicherung in der Schweiz gilt.",
        ],
      },
      {
        title: "Nach dem Praktikum",
        paragraphs: [
          "Keine öffentliche Quelle nennt, wie viele Praktika zu einer Anstellung führen. Fragen Sie im Gespräch, wie viele Praktikanten die Firma letztes Jahr hatte und wie viele geblieben sind. Erkundigen Sie sich nach der Hälfte, ob eine Stelle geplant ist, damit Zeit für die Suche bleibt.",
          "Mit einem Arbeitsvertrag ändern sich die Gültigkeit der Bewilligung und der Lohn, und die zweite Säule kann dazukommen. Die Steuerregeln für Grenzgänger bleiben gleich: Neue Grenzgänger zahlen in der Schweiz 80 % der ordentlichen Steuer und deklarieren den Lohn auch in Italien.",
        ],
      },
    ],
    'contratti-lavoro-frontalieri': [
      {
        title: "Gesamtarbeitsverträge: wann sie für Sie gelten",
        paragraphs: [
          "Ein GAV wird zwischen Arbeitgebern und Gewerkschaften geschlossen und legt die Mindestbedingungen einer Branche fest: Lohn, Arbeitszeit, Ferien, Zuschläge, Kündigung. Ist er allgemeinverbindlich erklärt, gilt er für alle Betriebe und Angestellten der Branche, auch für Grenzgänger und auch dann, wenn Ihr Vertrag ihn nicht erwähnt. Ihr Vertrag darf günstiger sein, aber nicht schlechter.",
          "Gesamtarbeitsverträge haben zum Beispiel der Personalverleih, das Baugewerbe, Hotels und Restaurants und die Metallindustrie; Spitäler und Kliniken haben oft eigene, die für die Unterzeichner gelten. Die aktuellen Listen führt das SECO, eine für den Bund und eine für das Tessin. Ohne GAV gelten das Obligationenrecht, das Arbeitsgesetz und im Tessin der kantonale Mindestlohn.",
        ],
      },
      {
        title: "Steuern: alte und neue Grenzgänger",
        paragraphs: [
          "Das Abkommen zwischen Italien und der Schweiz vom 23. Dezember 2020 wird seit dem 1. Januar 2024 angewendet. «Alte» Grenzgänger haben zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 als solche im Tessin, in Graubünden oder im Wallis gearbeitet und wohnen in einer Gemeinde im Umkreis von 20 km zur Grenze: Sie versteuern den Lohn nur in der Schweiz. «Neue» zahlen in der Schweiz 80 % der ordentlichen Quellensteuer und deklarieren den Lohn auch in Italien, wo die Schweizer Steuer angerechnet wird.",
          "Beim gleichen Bruttolohn bleibt neuen Grenzgängern meist weniger netto. Der Unterschied hängt von Lohn, Familie und Wohngemeinde ab, eine einheitliche Prozentzahl gibt es nicht. Geben Sie Ihre Daten in den Rechner ein, bevor Sie auf ein Angebot antworten.",
        ],
      },
      {
        title: "Klauseln, die Sie vor der Unterschrift prüfen",
        paragraphs: [
          "Lohn und Arbeitszeit: Bruttolohn und Zahl der Monatslöhne (ein 13. ist nur geschuldet, wenn Vertrag oder GAV ihn vorsehen), Pensum, Wochenstunden (gesetzlich höchstens 45 oder 50, je nach Tätigkeit) und Überstunden, die mit 25 % Zuschlag bezahlt oder mit Freizeit ausgeglichen werden, wenn schriftlich nichts anderes vereinbart ist. Der erste Monat ist Probezeit, schriftlich verlängerbar auf drei, mit sieben Tagen Kündigungsfrist. Danach beträgt die gesetzliche Frist im ersten Dienstjahr einen Monat, im zweiten bis neunten zwei und ab dem zehnten drei Monate.",
          "Sie haben mindestens vier Wochen Ferien im Jahr, bis zum vollendeten 20. Altersjahr fünf. Bei Krankheit zahlt der Arbeitgeber den Lohn für beschränkte Zeit, im ersten Dienstjahr mindestens drei Wochen; viele Verträge ersetzen das durch eine Krankentaggeldversicherung: Prüfen Sie Prozentsatz, Dauer und Beginn. Ein Konkurrenzverbot gilt nur schriftlich und nur, wenn Sie Einblick in Kundenkreis oder Geheimnisse hatten, in der Regel höchstens drei Jahre. Zahlt der Arbeitgeber eine Weiterbildung, lesen Sie, wie viel und bis wann Sie zurückzahlen müssten.",
        ],
      },
      {
        title: "Krankenversicherung, Arbeitslosigkeit und Vorsorge",
        paragraphs: [
          "Innert drei Monaten nach Arbeitsbeginn wählen Sie die Krankenversicherung. Wer im italienischen Gesundheitsdienst bleiben will, beantragt die Befreiung beim Kanton, in dem er arbeitet. Das Formular S1 ist für den umgekehrten Fall: für Personen, die in der Schweiz versichert sind und in Italien wohnen. Bei Arbeitslosigkeit beantragen Sie die Entschädigung in Italien beim INPS, das sie auf dem Schweizer Lohn bis zur Höchstgrenze der NASpI berechnet; das Dokument U1 stellt eine Schweizer Arbeitslosenkasse aus.",
          "Die zweite Säule ist ab {pension.lppEntry.dot} CHF im Jahr obligatorisch: Fragen Sie, wie viel der Arbeitgeber zahlt, denn es kann mehr als die Hälfte sein. Wenn Sie die Schweiz Richtung Italien verlassen, bleibt der obligatorische Teil auf einem Freizügigkeitskonto, solange Sie in Italien obligatorisch versichert sind; der überobligatorische Teil kann bar bezogen werden.",
        ],
      },
    ],
  },
  fr: {
    'agenzie-lavoro-lugano': [
      {
        title: "Reconnaître une agence autorisée",
        paragraphs: [
          "Une agence peut faire deux choses différentes. En placement, elle vous présente à une entreprise qui vous engage directement. En location de services, c’est-à-dire en travail temporaire, vous signez avec l’agence, qui vous envoie travailler chez un client. Les deux exigent une autorisation cantonale, valable dans toute la Suisse. Une activité en lien avec l’étranger demande aussi l’autorisation fédérale du SECO : c’est le cas du premier emploi d’un frontalier en Suisse. Une agence établie en Italie ne peut pas louer du personnel à des entreprises en Suisse.",
          "Le registre public du SECO se consulte par nom, localité ou région. Il indique si l’entreprise est autorisée pour le placement, pour la location de services ou pour les deux, et si elle peut travailler avec l’étranger. Il ne montre pas les autorisations retirées : si une agence n’y figure pas, demandez une copie de son autorisation avant de signer.",
        ],
      },
      {
        title: "Quelles agences recrutent au Tessin",
        paragraphs: [
          "La liste ci-dessus vient des annonces que les agences publient sous leur propre nom pour des postes au Tessin. Le nombre à côté de chaque nom est celui des annonces ouvertes. Ce n’est pas la liste de toutes les agences autorisées : pour cela, il y a le registre du SECO.",
          "Vous pouvez vous inscrire dans plusieurs agences. Comparez le salaire horaire, la durée de la mission et les délais de congé, et notez à quelles entreprises chacune a envoyé votre CV, pour ne pas être proposé deux fois au même poste.",
        ],
      },
      {
        title: "Ce que doit contenir un contrat temporaire",
        paragraphs: [
          "Le contrat est écrit et, sauf urgence, signé avant de commencer. Il indique le type de travail, le lieu et la date de début, la durée ou le délai de congé, l’horaire, le salaire avec les frais et les déductions, les règles pour les heures supplémentaires, la maladie, la maternité, l’accident et les vacances, ainsi que les dates de paiement.",
          "Dans toute la Suisse, le travail temporaire est couvert par la convention collective (CCT) de la location de services. Elle prévoit un 13e salaire, 42 heures par semaine, un supplément de 25 % dès la 45e heure hebdomadaire et 20 jours de vacances par an (8,33 % sur le salaire horaire), ou 25 jours (10,6 %) jusqu’à 20 ans et dès 50 ans. Les salaires minimaux changent chaque année et selon la région : consultez le barème en vigueur. Pour une mission à durée indéterminée, le délai de congé est de deux jours ouvrables pendant les trois premiers mois, de sept jours du quatrième au sixième mois et d’un mois dès le septième.",
        ],
      },
      {
        title: "Permis G et erreurs à éviter",
        paragraphs: [
          "Pour un emploi de trois mois au maximum par année civile, l’annonce en ligne suffit : l’employeur, donc l’agence, la fait au plus tard la veille du début. Au-delà, il faut le permis G. L’impôt suisse à la source est retenu sur le salaire. Dans les trois mois qui suivent le début du travail, vous choisissez votre assurance maladie : la suisse, ou une exemption à demander au canton pour rester dans le service de santé italien.",
          "Ne payez pas ce qui n’est pas dû. En travail temporaire, l’agence ne peut ni vous demander de l’argent ni garder une partie du salaire. En placement, elle peut demander une taxe d’inscription de 45 francs au maximum et, seulement si un contrat est signé, une commission allant jusqu’à 5 % du premier salaire annuel brut. Refusez tout salaire non déclaré : le travail au noir est interdit et, pour cette part, aucune cotisation à l’AVS et au chômage n’apparaît.",
        ],
      },
    ],
    'concorsi-pubblici-lugano': [
      {
        title: "Comment fonctionne un concours cantonal",
        paragraphs: [
          "Les postes de l’administration cantonale sont publiés sur concorsi.ti.ch, chacun avec un numéro de référence (par exemple « 23/26 »), les conditions, le taux d’occupation, la classe salariale et l’échéance. La loi demande que l’avis reste en ligne au moins 15 jours, 8 en cas d’urgence : le temps pour préparer le dossier peut être court.",
          "Hôpitaux, communes, hautes écoles et autres employeurs ont leurs propres procédures. Le groupe hospitalier public EOC, par exemple, publie ses offres et reçoit les candidatures sur son propre site. Chaque avis indique les documents demandés : en général une lettre, un CV, les diplômes et les certificats de travail.",
        ],
      },
      {
        title: 'Comment la liste des concours ouverts est mise à jour',
        paragraphs: [
          "Le tableau ci-dessus est construit à partir des annonces que nous relevons chaque jour sur les portails des employeurs publics (Canton, OSC, EOC, communes, SUPSI, USI et autres). Une annonce quitte la liste des avis ouverts et le décompte lorsque son échéance est passée, lorsque la source la retire ou après 7 jours sans vérification. Si la source est illisible, elle reste dans une liste à part, avec la date du dernier relevé, pendant 30 jours au maximum.",
          "Les échéances peuvent changer et tous les employeurs ne les indiquent pas de façon lisible : vérifiez toujours l'avis original avant de postuler. La liste n'est pas exhaustive : pour les concours cantonaux, le portail concorsi.ti.ch fait foi.",
        ],
      },
      {
        title: "Conditions pour les frontaliers italiens",
        paragraphs: [
          "Un citoyen italien peut postuler lorsque l’avis ne demande ni la nationalité suisse ni un domicile en Suisse ou dans le canton. La nationalité suisse est obligatoire pour les fonctions liées à l’exercice de la puissance publique, et le Conseil d’État peut exiger le domicile pour une nomination. L’avis le précise : lisez-le avant de préparer vos documents.",
          "À compétences égales, l’EOC donne la priorité aux personnes domiciliées au Tessin ou en Suisse ; la même préférence vaut pour le personnel auxiliaire du canton. Les professions réglementées, comme celles de la santé, exigent la reconnaissance du diplôme italien : recognition.swiss indique l’organisme compétent.",
        ],
      },
      {
        title: "Salaires à l'administration cantonale",
        paragraphs: [
          "L'administration cantonale applique la loi sur les traitements des employés de l'État et des enseignants. La grille valable dès le 1er janvier 2026 compte 20 classes de 24 augmentations chacune : à 100% et sur 13 mensualités, elle va de CHF 41 834 bruts par an (classe 1 sans augmentation) à CHF 228 534 (classe 20 au maximum). La classe 5, par exemple, va de CHF 63 297 à CHF 99 178. La classe de chaque fonction est fixée par le règlement sur les fonctions et les classifications : celle indiquée dans l'avis de concours fait foi (source : section des ressources humaines du canton du Tessin, grille 2026).",
          "Notre calculateur donne le net à partir du brut de la classe indiquée dans l’avis. Pour un frontalier, le net dépend aussi de la commune où il habite et de la date à laquelle il a commencé à travailler en Suisse, car ces éléments déterminent les impôts.",
        ],
      },
    ],
    'stage-lugano': [
      {
        title: "Combien on gagne en stage à Lugano",
        paragraphs: [
          "Le salaire d’un stage varie beaucoup d’un employeur à l’autre et il n’existe pas de statistique publique par branche : c’est le montant inscrit dans l’annonce ou le contrat qui vaut. Si la branche a une CCT, vérifiez si elle fixe un minimum pour les stagiaires. Au Tessin, les personnes en stage ou en formation n’échappent au salaire minimum cantonal que si la formation mène à un certificat officiel reconnu.",
          "Examinez avec attention un stage non payé hors d’un cursus. Selon le Code des obligations, si vous faites un travail qui se paie d’habitude, le contrat de travail existe même sans signature et le salaire est dû. Demandez toujours un accord écrit avec la durée, les tâches, le salaire et le nom de la personne qui vous encadre.",
        ],
      },
      {
        title: "Permis G ou annonce : ce qu’il faut",
        paragraphs: [
          "Pour un stage payé de trois mois au maximum par année civile, l’annonce en ligne suffit ; l’employeur la fait au plus tard la veille du début. Au-delà, il faut le permis G. Il vaut aussi longtemps que le contrat, ou cinq ans si le contrat dépasse un an. Il faut habiter dans un État UE/AELE et rentrer au moins une fois par semaine.",
          "Sont retenus sur le salaire l’AVS/AI/APG (5,3 %), l’assurance-chômage (1,1 %) et, dès huit heures par semaine chez le même employeur, l’assurance pour les accidents non professionnels. Le deuxième pilier n’est obligatoire qu’au-dessus de {pension.lppEntry.dot} CHF par an : beaucoup de stages restent en dessous.",
        ],
      },
      {
        title: "Où trouver les stages ouverts",
        paragraphs: [
          "Vous trouvez plus haut les stages que nous relevons à Lugano et dans les environs. Le canton publie chaque année un avis pour les candidatures spontanées à des stages pendant et après les études universitaires : cherchez-le sur concorsi.ti.ch.",
          "L’USI et la SUPSI ont des services carrière et beaucoup de leurs cursus prévoient un stage : si vous y étudiez, commencez par là. Si vous étudiez en Italie, demandez au bureau des stages de votre université s’il existe une convention avec l’entreprise et quelle assurance vous couvre en Suisse.",
        ],
      },
      {
        title: "Après le stage",
        paragraphs: [
          "Aucune source publique ne dit combien de stages mènent à un engagement. Posez la question à l’entretien : combien de stagiaires l’an dernier, et combien sont restés ? À mi-parcours, demandez si un poste est prévu, pour avoir le temps de chercher ailleurs.",
          "Avec un contrat de travail, la durée du permis et le salaire changent, et le deuxième pilier peut s’ajouter. Les règles fiscales restent celles des frontaliers : les nouveaux paient en Suisse 80 % de l’impôt ordinaire et déclarent aussi le revenu en Italie.",
        ],
      },
    ],
    'contratti-lavoro-frontalieri': [
      {
        title: "Conventions collectives : quand elles s’appliquent",
        paragraphs: [
          "Une convention collective de travail (CCT) est conclue entre employeurs et syndicats et fixe les conditions minimales d’une branche : salaires, horaire, vacances, suppléments, congé. Déclarée de force obligatoire, elle vaut pour toutes les entreprises et tous les salariés de la branche, frontaliers compris, même si votre contrat n’en parle pas. Votre contrat peut être plus favorable, pas moins.",
          "La location de services, la construction, l’hôtellerie-restauration et l’industrie des machines ont par exemple une CCT ; hôpitaux et cliniques ont souvent la leur, valable pour ceux qui l’ont signée. Le SECO tient les listes à jour, une fédérale et une pour le Tessin. Sans CCT, ce sont le Code des obligations, la loi sur le travail et, au Tessin, le salaire minimum cantonal qui s’appliquent.",
        ],
      },
      {
        title: "Impôts : anciens et nouveaux frontaliers",
        paragraphs: [
          "L’accord entre l’Italie et la Suisse du 23 décembre 2020 s’applique depuis le 1er janvier 2024. Les « anciens » frontaliers ont travaillé comme tels au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023 et habitent une commune à moins de 20 km de la frontière : ils ne paient l’impôt sur le salaire qu’en Suisse. Les « nouveaux » paient en Suisse 80 % de l’impôt à la source ordinaire et déclarent aussi le salaire en Italie, avec un crédit pour l’impôt suisse.",
          "À salaire brut égal, le net d’un nouveau frontalier est en général plus bas. L’écart dépend du salaire, de la famille et de la commune : il n’existe pas de pourcentage unique. Saisissez vos données dans le calculateur avant de répondre à une offre.",
        ],
      },
      {
        title: "Clauses à vérifier avant de signer",
        paragraphs: [
          "Salaire et horaire : salaire brut et nombre de mensualités (le 13e n’est dû que si le contrat ou la CCT le prévoit), taux d’occupation, heures par semaine (45 ou 50 au maximum selon l’activité) et heures supplémentaires, payées avec un supplément de 25 % ou compensées en congé, sauf autre accord écrit. Le premier mois est un temps d’essai, que l’on peut porter à trois par écrit, avec un délai de congé de sept jours. Ensuite, le délai légal est d’un mois la première année de service, de deux mois de la deuxième à la neuvième et de trois mois dès la dixième.",
          "Vous avez droit à au moins quatre semaines de vacances par an, cinq jusqu’à 20 ans révolus. En cas de maladie, l’employeur paie le salaire pour un temps limité, au moins trois semaines la première année ; beaucoup de contrats le remplacent par une assurance d’indemnités journalières : vérifiez le pourcentage, la durée et le premier jour couvert. Une clause de non-concurrence ne vaut que par écrit et si vous avez eu accès à la clientèle ou à des secrets, en règle générale trois ans au maximum. Si l’employeur paie une formation, lisez combien vous devriez rembourser et jusqu’à quand.",
        ],
      },
      {
        title: "Assurance maladie, chômage et prévoyance",
        paragraphs: [
          "Dans les trois mois qui suivent le début du travail, vous choisissez votre assurance maladie. Pour rester dans le service de santé italien, il faut demander une exemption au canton où vous travaillez. Le formulaire S1 sert dans le cas inverse : aux personnes assurées en Suisse qui habitent en Italie. Si vous perdez votre emploi, vous demandez l’indemnité de chômage en Italie, à l’INPS, qui la calcule sur le salaire suisse dans la limite du plafond de la NASpI ; une caisse de chômage suisse délivre le document U1.",
          "Le deuxième pilier est obligatoire au-dessus de {pension.lppEntry.dot} CHF par an : demandez combien verse l’employeur, car cela peut dépasser la moitié. Quand vous quittez la Suisse pour l’Italie, la part obligatoire reste sur un compte de libre passage tant que vous êtes assuré à titre obligatoire en Italie ; la part surobligatoire peut être versée.",
        ],
      },
    ],
  },
};

// Condensed FAQs per locale × id (3 Q&A each, ≈60-80 words total).
const CONDENSED_FAQS: Record<
  'en' | 'de' | 'fr',
  Record<CareerLandingId, CareerLandingFaq[]>
> = {
  en: {
    'agenzie-lavoro-lugano': [
      {
        question: "Where do I find the official list of licensed staffing agencies in Lugano?",
        answer:
          "In SECO’s public register (vzavg1.admin.ch/vzavg-verzeichnis-frontend/), by town or region. For each company it says whether it is licensed for placement, for staff leasing or for both, and whether it may also work across the border.",
      },
      {
        question: "Can I register with several staffing agencies at once?",
        answer:
          "Yes. Keep a note of the companies each one sends your CV to, so that you are not put forward twice for the same job.",
      },
      {
        question: "Can the agency keep a share of my salary as commission?",
        answer:
          "Not in temporary work: any agreement asking you for money or deductions from pay is void. If the agency gets you hired directly by a company, it may charge up to CHF 45 for registration and, once the contract is signed, up to 5 % of the first gross annual salary.",
      },
    ],
    'concorsi-pubblici-lugano': [
      {
        question: "Are Ticino public-sector competitions open to Italian cross-border workers?",
        answer:
          "Yes, if the notice does not ask for Swiss citizenship or for residence in Switzerland or in the canton. Citizenship is mandatory for positions involving public authority. At EOC, with equal qualifications, residents have priority.",
      },
      {
        question: "Where is the always-up-to-date list of open competitions?",
        answer:
          "For the canton, on concorsi.ti.ch. EOC, the municipalities, SUPSI and USI publish their jobs on their own websites. The table on this page collects the listings we find on these portals every day: always open the original notice before applying.",
      },
      {
        question: "How long does the application-to-hiring process take?",
        answer:
          "Public bodies do not publish a time. The only period set by cantonal law concerns the notice itself: at least 15 days online, 8 in urgent cases. If no start date is given, ask the contact named in the notice.",
      },
    ],
    'stage-lugano': [
      {
        question: "How long does a typical Lugano internship last?",
        answer:
          "The employer decides, and it is written in the contract. The length also decides the paperwork: up to three months in a calendar year the online notification is enough, beyond that you need a G permit.",
      },
      {
        question: "Can I intern in Switzerland as an Italian undergraduate?",
        answer:
          "Yes, if the company accepts you and, for a placement that is part of your course, if the university agrees. For a paid internship of up to three months the employer files the online notification; beyond that you need a G permit.",
      },
      {
        question: "Is my Lugano internship stipend taxed in Italy or Switzerland?",
        answer:
          "As a rule Switzerland withholds tax from the pay. New cross-border workers also declare it in Italy, with a credit for the Swiss tax. For a short internship, or one without regular returns home, ask a tax adviser.",
      },
    ],
    'contratti-lavoro-frontalieri': [
      {
        question: "I'm a new cross-border worker: can I opt for exclusive Swiss taxation?",
        answer:
          "No. Taxation only in Switzerland is for people who worked as cross-border workers in Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023 and live in a municipality within 20 km of the border. For new ones Switzerland withholds 80 % of the ordinary source tax and Italy taxes the income with a credit.",
      },
      {
        question: "My Swiss contract does not mention a CCL — do I have one?",
        answer:
          "A generally binding agreement applies even if the contract does not mention it. Look for your sector in SECO’s lists, one federal and one for Ticino, or ask the employer or a union in writing.",
      },
      {
        question: "If I am laid off, do I qualify for Italian NASpI on Swiss salaries?",
        answer:
          "Yes, if you meet the requirements: residents of Italy claim from INPS, which calculates the benefit on the Swiss pay up to the ceiling. The U1 document, which certifies your periods of work, is issued by a Swiss unemployment fund.",
      },
    ],
  },
  de: {
    'agenzie-lavoro-lugano': [
      {
        question: "Wo finde ich das offizielle Verzeichnis der bewilligten Agenturen in Lugano?",
        answer:
          "Im öffentlichen Verzeichnis des SECO (vzavg1.admin.ch/vzavg-verzeichnis-frontend/), nach Ort oder Region. Es zeigt für jede Firma, ob sie für die Vermittlung, den Verleih oder beides bewilligt ist und ob sie auch grenzüberschreitend arbeiten darf.",
      },
      {
        question: "Kann ich mich bei mehreren Agenturen gleichzeitig melden?",
        answer:
          "Ja. Notieren Sie, an welche Firmen jede Agentur Ihren Lebenslauf schickt, damit Sie nicht zweimal für dieselbe Stelle vorgeschlagen werden.",
      },
      {
        question: "Darf die Agentur einen Teil meines Lohns als Provision behalten?",
        answer:
          "Bei Temporärarbeit nein: Abmachungen, die Geld oder Lohnabzüge verlangen, sind nichtig. Vermittelt die Agentur Sie an eine Firma, die Sie direkt anstellt, darf sie höchstens 45 Franken Einschreibegebühr und nach Vertragsabschluss bis zu 5 % des ersten Bruttojahreslohns verlangen.",
      },
    ],
    'concorsi-pubblici-lugano': [
      {
        question: "Sind die öffentlichen Stellen im Tessin für italienische Grenzgänger offen?",
        answer:
          "Ja, wenn die Ausschreibung weder das Schweizer Bürgerrecht noch einen Wohnsitz in der Schweiz oder im Kanton verlangt. Das Bürgerrecht ist für Aufgaben mit hoheitlicher Gewalt vorgeschrieben. Beim EOC haben bei gleicher Eignung Ansässige den Vorrang.",
      },
      {
        question: "Wo finde ich die aktuelle Liste der offenen Stellen?",
        answer:
          "Für den Kanton auf concorsi.ti.ch. EOC, Gemeinden, SUPSI und USI veröffentlichen ihre Stellen auf der eigenen Website. Die Tabelle auf dieser Seite sammelt die Anzeigen, die wir dort täglich finden: Öffnen Sie vor der Bewerbung immer die Originalausschreibung.",
      },
      {
        question: "Wie lange dauert es von der Bewerbung bis zur Anstellung?",
        answer:
          "Die Arbeitgeber veröffentlichen keine Dauer. Das kantonale Gesetz regelt nur, wie lange eine Ausschreibung online bleibt: mindestens 15 Tage, in dringenden Fällen 8. Fehlt das Datum des Stellenantritts, fragen Sie die angegebene Kontaktperson.",
      },
    ],
    'stage-lugano': [
      {
        question: "Wie lange dauert ein Praktikum in Lugano?",
        answer:
          "Das legt der Arbeitgeber fest, und es steht im Vertrag. Von der Dauer hängen auch die Formalitäten ab: Bis drei Monate pro Kalenderjahr genügt die Online-Meldung, darüber braucht es die G-Bewilligung.",
      },
      {
        question: "Kann ich als italienische Studentin oder italienischer Student ohne Abschluss ein Praktikum in der Schweiz machen?",
        answer:
          "Ja, wenn die Firma Sie nimmt und bei einem Pflichtpraktikum die Universität einverstanden ist. Für ein bezahltes Praktikum bis drei Monate erledigt der Arbeitgeber die Online-Meldung, darüber braucht es die G-Bewilligung.",
      },
      {
        question: "Wird das Praktikum in Lugano in Italien oder in der Schweiz besteuert?",
        answer:
          "In der Regel zieht die Schweiz vom Lohn die Quellensteuer ab. Neue Grenzgänger deklarieren ihn auch in Italien und erhalten die Schweizer Steuer angerechnet. Bei einem kurzen Praktikum oder ohne regelmässige Heimkehr fragen Sie eine Steuerberatung.",
      },
    ],
    'contratti-lavoro-frontalieri': [
      {
        question: "Ich bin neuer Grenzgänger: Kann ich mich nur in der Schweiz besteuern lassen?",
        answer:
          "Nein. Das gilt nur für Personen, die zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 als Grenzgänger im Tessin, in Graubünden oder im Wallis gearbeitet haben und im Umkreis von 20 km zur Grenze wohnen. Bei neuen behält die Schweiz 80 % der ordentlichen Quellensteuer ein, und Italien besteuert den Lohn mit Anrechnung.",
      },
      {
        question: "Mein Schweizer Vertrag erwähnt keinen GAV: Habe ich trotzdem einen?",
        answer:
          "Ein allgemeinverbindlicher GAV gilt auch, wenn der Vertrag ihn nicht nennt. Suchen Sie Ihre Branche in den Listen des SECO, eine für den Bund und eine für das Tessin, oder fragen Sie den Arbeitgeber oder eine Gewerkschaft schriftlich.",
      },
      {
        question: "Habe ich nach einer Kündigung Anspruch auf die italienische NASpI?",
        answer:
          "Ja, wenn Sie die Voraussetzungen erfüllen: Wer in Italien wohnt, beantragt sie beim INPS, das sie auf dem Schweizer Lohn bis zur Höchstgrenze berechnet. Das Dokument U1, das die Beschäftigungszeiten bescheinigt, stellt eine Schweizer Arbeitslosenkasse aus.",
      },
    ],
  },
  fr: {
    'agenzie-lavoro-lugano': [
      {
        question: "Où trouver la liste officielle des agences autorisées à Lugano ?",
        answer:
          "Dans le registre public du SECO (vzavg1.admin.ch/vzavg-verzeichnis-frontend/), par localité ou région. Il indique pour chaque entreprise si elle est autorisée pour le placement, pour la location de services ou pour les deux, et si elle peut travailler avec l’étranger.",
      },
      {
        question: "Puis-je m’inscrire dans plusieurs agences en même temps ?",
        answer:
          "Oui. Notez à quelles entreprises chacune envoie votre CV, pour ne pas être proposé deux fois au même poste.",
      },
      {
        question: "L’agence peut-elle garder une partie de mon salaire comme commission ?",
        answer:
          "Pas en travail temporaire : un accord qui demande de l’argent ou des retenues sur le salaire est nul. Si l’agence vous fait engager directement par une entreprise, elle peut demander jusqu’à 45 francs d’inscription et, une fois le contrat signé, jusqu’à 5 % du premier salaire annuel brut.",
      },
    ],
    'concorsi-pubblici-lugano': [
      {
        question: "Les concours publics tessinois sont-ils ouverts aux frontaliers italiens ?",
        answer:
          "Oui, si l’avis ne demande ni la nationalité suisse ni un domicile en Suisse ou dans le canton. La nationalité est obligatoire pour les fonctions liées à la puissance publique. À l’EOC, à compétences égales, les personnes domiciliées ont la priorité.",
      },
      {
        question: "Où trouver la liste à jour des concours ouverts ?",
        answer:
          "Pour le canton, sur concorsi.ti.ch. L’EOC, les communes, la SUPSI et l’USI publient leurs offres sur leur propre site. Le tableau de cette page réunit les annonces que nous y trouvons chaque jour : ouvrez toujours l’avis original avant de postuler.",
      },
      {
        question: "Combien de temps dure un concours, de la candidature à l’engagement ?",
        answer:
          "Les employeurs ne publient pas de durée. La loi cantonale fixe seulement la durée de publication de l’avis : au moins 15 jours, 8 en cas d’urgence. Si la date de début n’est pas indiquée, demandez-la à la personne de contact.",
      },
    ],
    'stage-lugano': [
      {
        question: "Combien de temps dure un stage à Lugano ?",
        answer:
          "C’est l’employeur qui le décide et c’est écrit dans le contrat. La durée compte aussi pour les formalités : jusqu’à trois mois par année civile, l’annonce en ligne suffit ; au-delà, il faut le permis G.",
      },
      {
        question: "Puis-je faire un stage en Suisse comme étudiant italien sans diplôme ?",
        answer:
          "Oui, si l’entreprise vous accepte et, pour un stage prévu par le cursus, si l’université est d’accord. Pour un stage payé de trois mois au maximum, l’employeur fait l’annonce en ligne ; au-delà, il faut le permis G.",
      },
      {
        question: "Le stage à Lugano est-il imposé en Italie ou en Suisse ?",
        answer:
          "En règle générale, la Suisse retient l’impôt à la source sur le salaire. Les nouveaux frontaliers le déclarent aussi en Italie, avec un crédit pour l’impôt suisse. Pour un stage court ou sans retours réguliers, demandez conseil à un fiscaliste.",
      },
    ],
    'contratti-lavoro-frontalieri': [
      {
        question: "Je suis un nouveau frontalier : puis-je choisir d’être imposé seulement en Suisse ?",
        answer:
          "Non. Cela vaut pour les personnes qui ont travaillé comme frontaliers au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023 et qui habitent à moins de 20 km de la frontière. Pour les nouveaux, la Suisse retient 80 % de l’impôt à la source ordinaire et l’Italie impose le revenu avec un crédit d’impôt.",
      },
      {
        question: "Mon contrat suisse ne mentionne pas de CCT : en ai-je une ?",
        answer:
          "Une CCT de force obligatoire s’applique même si le contrat ne la cite pas. Cherchez votre branche dans les listes du SECO, une fédérale et une pour le Tessin, ou posez la question par écrit à l’employeur ou à un syndicat.",
      },
      {
        question: "En cas de licenciement, ai-je droit à la NASpI italienne ?",
        answer:
          "Oui, si vous remplissez les conditions : les personnes domiciliées en Italie la demandent à l’INPS, qui la calcule sur le salaire suisse dans la limite du plafond. Le document U1, qui atteste les périodes de travail, est délivré par une caisse de chômage suisse.",
      },
    ],
  },
};

// ─────────────────────────────────────────────────────────────────
// Exported map: locale × id → CareerLandingCopy
// ─────────────────────────────────────────────────────────────────

export const CAREER_LANDING_COPY: Record<
  CareerLocale,
  Record<CareerLandingId, CareerLandingCopy>
> = currentPensionContent({
  it: IT_COPY,
  en: {
    'agenzie-lavoro-lugano': condenseFor('en', 'agenzie-lavoro-lugano'),
    'concorsi-pubblici-lugano': condenseFor('en', 'concorsi-pubblici-lugano'),
    'stage-lugano': condenseFor('en', 'stage-lugano'),
    'contratti-lavoro-frontalieri': condenseFor('en', 'contratti-lavoro-frontalieri'),
  },
  de: {
    'agenzie-lavoro-lugano': condenseFor('de', 'agenzie-lavoro-lugano'),
    'concorsi-pubblici-lugano': condenseFor('de', 'concorsi-pubblici-lugano'),
    'stage-lugano': condenseFor('de', 'stage-lugano'),
    'contratti-lavoro-frontalieri': condenseFor('de', 'contratti-lavoro-frontalieri'),
  },
  fr: {
    'agenzie-lavoro-lugano': condenseFor('fr', 'agenzie-lavoro-lugano'),
    'concorsi-pubblici-lugano': condenseFor('fr', 'concorsi-pubblici-lugano'),
    'stage-lugano': condenseFor('fr', 'stage-lugano'),
    'contratti-lavoro-frontalieri': condenseFor('fr', 'contratti-lavoro-frontalieri'),
  },
});

// ─────────────────────────────────────────────────────────────────
// Template B — per-locale shell + per-id copy.
// ─────────────────────────────────────────────────────────────────

const TEMPLATE_B_SHELL: Record<CareerLocale, CareerTemplateBShell> = {
  it: {
    eyebrow: 'Lavoro · Lugano',
    updatedLabel: 'Aggiornato',
    approfondisciHeading: 'Approfondisci',
    featuredJobsTitle: 'Offerte in evidenza',
    featuredJobsEmpty:
      'Nessuna offerta indicizzata in questo momento — controlla il job board completo.',
    featuredJobsCtaAll: (n) => (n > 0 ? (n === 1 ? 'Vedi l’offerta →' : `Vedi tutte le ${n} offerte →`) : 'Vai al job board completo →'),
    employerGridTitle: 'Chi assume',
    jobPostedLabel: (d) =>
      d <= 0 ? 'Pubblicata oggi' : d === 1 ? 'Pubblicata ieri' : `Pubblicata ${d} giorni fa`,
    jobSalaryFmt: (min, max) => {
      if (min && max) return `CHF ${min.toLocaleString('it-CH')}–${max.toLocaleString('it-CH')}/anno`;
      if (min) return `Da CHF ${min.toLocaleString('it-CH')}/anno`;
      if (max) return `Fino a CHF ${max.toLocaleString('it-CH')}/anno`;
      return '';
    },
    noSalaryLabel: 'salario non dichiarato',
  },
  en: {
    eyebrow: 'Jobs · Lugano',
    updatedLabel: 'Updated',
    approfondisciHeading: 'Read more',
    featuredJobsTitle: 'Featured openings',
    featuredJobsEmpty: 'No indexed openings right now — check the full job board.',
    featuredJobsCtaAll: (n) => (n > 0 ? (n === 1 ? 'See the opening →' : `See all ${n} openings →`) : 'Browse the full job board →'),
    employerGridTitle: 'Who is hiring',
    jobPostedLabel: (d) =>
      d <= 0 ? 'Posted today' : d === 1 ? 'Posted yesterday' : `Posted ${d} days ago`,
    jobSalaryFmt: (min, max) => {
      if (min && max) return `CHF ${min.toLocaleString('en-CH')}–${max.toLocaleString('en-CH')}/year`;
      if (min) return `From CHF ${min.toLocaleString('en-CH')}/year`;
      if (max) return `Up to CHF ${max.toLocaleString('en-CH')}/year`;
      return '';
    },
    noSalaryLabel: 'salary not disclosed',
  },
  de: {
    eyebrow: 'Jobs · Lugano',
    updatedLabel: 'Aktualisiert',
    approfondisciHeading: 'Mehr erfahren',
    featuredJobsTitle: 'Empfohlene Stellen',
    featuredJobsEmpty: 'Derzeit keine indexierten Stellen — siehe vollständige Stellenbörse.',
    featuredJobsCtaAll: (n) => (n > 0 ? (n === 1 ? 'Die Stelle ansehen →' : `Alle ${n} Stellen ansehen →`) : 'Zur vollständigen Stellenbörse →'),
    employerGridTitle: 'Wer einstellt',
    jobPostedLabel: (d) =>
      d <= 0 ? 'Heute veröffentlicht' : d === 1 ? 'Gestern veröffentlicht' : `Vor ${d} Tagen veröffentlicht`,
    jobSalaryFmt: (min, max) => {
      if (min && max) return `CHF ${min.toLocaleString('de-CH')}–${max.toLocaleString('de-CH')}/Jahr`;
      if (min) return `Ab CHF ${min.toLocaleString('de-CH')}/Jahr`;
      if (max) return `Bis CHF ${max.toLocaleString('de-CH')}/Jahr`;
      return '';
    },
    noSalaryLabel: 'Lohn nicht angegeben',
  },
  fr: {
    eyebrow: 'Emploi · Lugano',
    updatedLabel: 'Mis à jour',
    approfondisciHeading: 'Pour aller plus loin',
    featuredJobsTitle: 'Offres mises en avant',
    featuredJobsEmpty: 'Aucune offre indexée actuellement — consultez la bourse complète.',
    featuredJobsCtaAll: (n) => (n > 0 ? (n === 1 ? 'Voir l’offre →' : `Voir les ${n} offres →`) : 'Voir la bourse complète →'),
    employerGridTitle: 'Qui recrute',
    jobPostedLabel: (d) =>
      d <= 0 ? "Publié aujourd'hui" : d === 1 ? 'Publié hier' : `Publié il y a ${d} jours`,
    jobSalaryFmt: (min, max) => {
      if (min && max) return `CHF ${min.toLocaleString('fr-CH')}–${max.toLocaleString('fr-CH')}/an`;
      if (min) return `Dès CHF ${min.toLocaleString('fr-CH')}/an`;
      if (max) return `Jusqu'à CHF ${max.toLocaleString('fr-CH')}/an`;
      return '';
    },
    noSalaryLabel: 'salaire non communiqué',
  },
};

// Salary-calculator URL per locale (template-B primary CTA target — pages
// without a calculator hook (agenzie) fall back to the job-board).
const CALCULATOR_URL: Record<CareerLocale, string> = {
  it: '/calcola-stipendio/',
  en: '/en/calculate-salary/',
  de: '/de/gehalt-berechnen/',
  fr: '/fr/calculer-salaire/',
};

const JOB_BOARD_URL: Record<CareerLocale, string> = SECTION_LEGACY_TI_PATH;

function fmtIntLocale(n: number, locale: CareerLocale): string {
  const tag = { it: 'it-CH', en: 'en-CH', de: 'de-CH', fr: 'fr-CH' }[locale];
  return n.toLocaleString(tag);
}

function fmtChfLocale(n: number, locale: CareerLocale): string {
  return `CHF ${fmtIntLocale(n, locale)}`;
}

// ── Per-id × per-locale dense lede ───────────────────────────────────────────

interface DenseLedeInputs {
  liveCount: number;
  fresh30Count: number;
  medianSalary: number | null;
  agencyCount: number;
  concorsiCount: number;
}

const DENSE_LEDE: Record<CareerLandingId, Record<CareerLocale, (i: DenseLedeInputs) => string>> = {
  'agenzie-lavoro-lugano': {
    it: (i) =>
      `${fmtIntLocale(i.agencyCount, 'it')} annunci di agenzie aperti in Ticino · che cosa controllare prima di firmare.`,
    en: (i) =>
      `${fmtIntLocale(i.agencyCount, 'en')} open agency listings in Ticino · what to check before you sign.`,
    de: (i) =>
      `${fmtIntLocale(i.agencyCount, 'de')} offene Anzeigen von Agenturen im Tessin · was vor der Unterschrift zu prüfen ist.`,
    fr: (i) =>
      `${fmtIntLocale(i.agencyCount, 'fr')} annonces d’agences ouvertes au Tessin · que vérifier avant de signer.`,
  },
  'concorsi-pubblici-lugano': {
    it: (i) =>
      `${i.concorsiCount} concorsi pubblici aperti in Ticino · ${i.fresh30Count} nuove offerte pubbliche negli ultimi 30 giorni · stipendi cantonali su tabella ufficiale.`,
    en: (i) =>
      `${i.concorsiCount} open public-sector competitions in Ticino · ${i.fresh30Count} new public jobs in the last 30 days · cantonal pay scale.`,
    de: (i) =>
      `${i.concorsiCount} offene öffentliche Wettbewerbe im Tessin · ${i.fresh30Count} neue öffentliche Stellen in 30 Tagen · kantonaler Lohnraster.`,
    fr: (i) =>
      `${i.concorsiCount} concours publics ouverts au Tessin · ${i.fresh30Count} nouveaux postes publics ces 30 derniers jours · grille salariale cantonale.`,
  },
  'stage-lugano': {
    it: (i) =>
      `${i.liveCount} stage attivi a Lugano · ${i.fresh30Count} nuovi negli ultimi 30 giorni · permesso, paga e imposte per chi abita in Italia.`,
    en: (i) =>
      `${i.liveCount} active internships in Lugano · ${i.fresh30Count} new in the last 30 days · permit, pay and tax if you live in Italy.`,
    de: (i) =>
      `${i.liveCount} aktive Praktika in Lugano · ${i.fresh30Count} neu in 30 Tagen · Bewilligung, Lohn und Steuern bei Wohnsitz in Italien.`,
    fr: (i) =>
      `${i.liveCount} stages actifs à Lugano · ${i.fresh30Count} nouveaux ces 30 derniers jours · permis, salaire et impôts si vous habitez en Italie.`,
  },
  'contratti-lavoro-frontalieri': {
    it: (i) =>
      `${fmtIntLocale(i.liveCount, 'it')} offerte aperte in Ticino · ${i.fresh30Count} nuove in 30 giorni · mediana delle fasce dichiarate CHF ${i.medianSalary ? fmtIntLocale(i.medianSalary, 'it') : '—'}/anno.`,
    en: (i) =>
      `${fmtIntLocale(i.liveCount, 'en')} open jobs in Ticino · ${i.fresh30Count} new in 30 days · median reported range CHF ${i.medianSalary ? fmtIntLocale(i.medianSalary, 'en') : '—'}/year.`,
    de: (i) =>
      `${fmtIntLocale(i.liveCount, 'de')} offene Stellen im Tessin · ${i.fresh30Count} neu in 30 Tagen · Median gemeldeter Lohnspannen CHF ${i.medianSalary ? fmtIntLocale(i.medianSalary, 'de') : '—'}/Jahr.`,
    fr: (i) =>
      `${fmtIntLocale(i.liveCount, 'fr')} offres ouvertes au Tessin · ${i.fresh30Count} nouveaux en 30 jours · médiane des fourchettes déclarées CHF ${i.medianSalary ? fmtIntLocale(i.medianSalary, 'fr') : '—'}/an.`,
  },
};

// ── Per-id × per-locale stat-tile + CTA copy ────────────────────────────────

interface CareerStatLabels {
  tile1Label: string;
  tile2Label: string;
  tile3Label: string;
  primaryCtaLabel: string;
  employerGridTitle?: string;
  featuredJobsTitle?: string;
  featuredJobsSubtitle?: string;
  employerGridReplacement?: string;
}

const STAT_LABELS: Record<CareerLandingId, Record<CareerLocale, CareerStatLabels>> = {
  'agenzie-lavoro-lugano': {
    it: {
      tile1Label: "Annunci di agenzie in Ticino",
      tile2Label: "Autorizzazione cantonale",
      tile3Label: "Nuovi negli ultimi 30 gg",
      primaryCtaLabel: "Calcola il netto",
      employerGridTitle: "Agenzie con annunci aperti in Ticino",
      featuredJobsTitle: "Annunci recenti di agenzie",
      featuredJobsSubtitle:
        "In questi annunci chi cerca personale è un’agenzia: chiedi se il contratto lo firmi con lei o con l’azienda.",
    },
    en: {
      tile1Label: "Agency listings in Ticino",
      tile2Label: "Cantonal licence",
      tile3Label: "New in last 30 days",
      primaryCtaLabel: "Calculate your net pay",
      employerGridTitle: "Agencies with open listings in Ticino",
      featuredJobsTitle: "Recent agency listings",
      featuredJobsSubtitle:
        "An agency published these listings: ask whether you sign the contract with it or with the company.",
    },
    de: {
      tile1Label: "Anzeigen von Agenturen im Tessin",
      tile2Label: "Kantonale Bewilligung",
      tile3Label: "Neu in 30 Tagen",
      primaryCtaLabel: "Nettolohn berechnen",
      employerGridTitle: "Agenturen mit offenen Anzeigen im Tessin",
      featuredJobsTitle: "Neue Anzeigen von Agenturen",
      featuredJobsSubtitle:
        "Diese Anzeigen stammen von Agenturen: Fragen Sie, ob Sie den Vertrag mit der Agentur oder mit der Firma schliessen.",
    },
    fr: {
      tile1Label: "Annonces d’agences au Tessin",
      tile2Label: "Autorisation cantonale",
      tile3Label: "Nouveaux en 30 j",
      primaryCtaLabel: "Calculer le net",
      employerGridTitle: "Agences avec des annonces ouvertes au Tessin",
      featuredJobsTitle: "Annonces récentes d’agences",
      featuredJobsSubtitle:
        "Ces annonces viennent d’agences : demandez si vous signez le contrat avec elle ou avec l’entreprise.",
    },
  },
  'concorsi-pubblici-lugano': {
    it: {
      tile1Label: 'Concorsi aperti (TI)',
      tile2Label: 'Offerte settore pubblico',
      tile3Label: 'Nuovi negli ultimi 30 gg',
      primaryCtaLabel: 'Calcola il netto cantonale',
      employerGridTitle: 'Principali enti pubblici che assumono',
      featuredJobsTitle: 'Offerte settore pubblico Lugano',
    },
    en: {
      tile1Label: 'Open competitions (TI)',
      tile2Label: 'Public-sector openings',
      tile3Label: 'New in last 30 days',
      primaryCtaLabel: 'Calculate cantonal net salary',
      employerGridTitle: 'Main public employers',
      featuredJobsTitle: 'Public-sector openings — Lugano',
    },
    de: {
      tile1Label: 'Offene Wettbewerbe (TI)',
      tile2Label: 'Stellen öffentl. Sektor',
      tile3Label: 'Neu in 30 Tagen',
      primaryCtaLabel: 'Kantonalen Nettolohn berechnen',
      employerGridTitle: 'Wichtigste öffentliche Arbeitgeber',
      featuredJobsTitle: 'Öffentliche Stellen — Lugano',
    },
    fr: {
      tile1Label: 'Concours ouverts (TI)',
      tile2Label: 'Offres secteur public',
      tile3Label: 'Nouveaux en 30 j',
      primaryCtaLabel: 'Calculer le net cantonal',
      employerGridTitle: 'Principaux employeurs publics',
      featuredJobsTitle: 'Offres secteur public — Lugano',
    },
  },
  'stage-lugano': {
    it: {
      tile1Label: 'Stage attivi a Lugano',
      tile2Label: 'Mediana delle fasce dichiarate',
      tile3Label: 'Nuovi negli ultimi 30 gg',
      primaryCtaLabel: 'Calcola netto da stagista frontaliere',
      featuredJobsTitle: 'Stage in evidenza a Lugano',
      employerGridReplacement:
        "Per uno stage retribuito fino a tre mesi in un anno civile basta la notifica online del datore di lavoro; oltre serve il permesso G, che dura quanto il contratto o cinque anni se il contratto supera un anno. Prima di iniziare fatti mettere per iscritto durata, compiti, paga e chi ti segue.",
    },
    en: {
      tile1Label: 'Active internships in Lugano',
      tile2Label: 'Median of reported ranges',
      tile3Label: 'New in last 30 days',
      primaryCtaLabel: 'Calculate cross-border intern net pay',
      featuredJobsTitle: 'Featured internships — Lugano',
      employerGridReplacement:
        "For a paid internship of up to three months in a calendar year the employer’s online notification is enough; beyond that you need a G permit, valid for the length of the contract, or five years if the contract is longer than one year. Before you start, get the length, tasks, pay and supervisor in writing.",
    },
    de: {
      tile1Label: 'Aktive Praktika in Lugano',
      tile2Label: 'Median gemeldeter Lohnspannen',
      tile3Label: 'Neu in 30 Tagen',
      primaryCtaLabel: 'Grenzgänger-Praktikum-Nettolohn berechnen',
      featuredJobsTitle: 'Empfohlene Praktika — Lugano',
      employerGridReplacement:
        "Für ein bezahltes Praktikum bis drei Monate pro Kalenderjahr genügt die Online-Meldung des Arbeitgebers; darüber hinaus braucht es die G-Bewilligung, die so lange wie der Vertrag gilt, bei mehr als einem Jahr fünf Jahre. Lassen Sie sich vor dem Beginn Dauer, Aufgaben, Lohn und Betreuung schriftlich geben.",
    },
    fr: {
      tile1Label: 'Stages actifs à Lugano',
      tile2Label: 'Médiane des fourchettes déclarées',
      tile3Label: 'Nouveaux en 30 j',
      primaryCtaLabel: 'Calculer net stagiaire frontalier',
      featuredJobsTitle: 'Stages mis en avant — Lugano',
      employerGridReplacement:
        "Pour un stage payé de trois mois au maximum par année civile, l’annonce en ligne de l’employeur suffit ; au-delà, il faut le permis G, valable aussi longtemps que le contrat, ou cinq ans si le contrat dépasse un an. Avant de commencer, faites mettre par écrit la durée, les tâches, le salaire et la personne qui vous encadre.",
    },
  },
  'contratti-lavoro-frontalieri': {
    it: {
      tile1Label: "Offerte aperte in Ticino",
      tile2Label: 'Mediana delle fasce dichiarate',
      tile3Label: 'Nuove negli ultimi 30 gg',
      primaryCtaLabel: 'Simula il tuo netto frontaliere',
      employerGridReplacement:
        "Il contratto segue il diritto svizzero. Per legge il primo mese è di prova (fino a tre se è scritto), le vacanze sono almeno quattro settimane l’anno (cinque fino ai 20 anni) e la disdetta è di uno, due o tre mesi secondo l’anzianità. Se il tuo settore ha un contratto collettivo obbligatorio, valgono anche le sue regole.",
    },
    en: {
      tile1Label: "Open jobs in Ticino",
      tile2Label: 'Median of reported ranges',
      tile3Label: 'New in last 30 days',
      primaryCtaLabel: 'Simulate your cross-border net',
      employerGridReplacement:
        "The contract follows Swiss law. By law the first month is a trial period (up to three if agreed in writing), holidays are at least four weeks a year (five up to age 20) and notice is one, two or three months depending on length of service. If your sector has a generally binding collective agreement, its rules apply too.",
    },
    de: {
      tile1Label: "Offene Stellen im Tessin",
      tile2Label: 'Median gemeldeter Lohnspannen',
      tile3Label: 'Neu in 30 Tagen',
      primaryCtaLabel: 'Grenzgänger-Nettolohn simulieren',
      employerGridReplacement:
        "Der Vertrag folgt dem Schweizer Recht. Von Gesetzes wegen ist der erste Monat Probezeit (schriftlich bis zu drei), die Ferien betragen mindestens vier Wochen im Jahr (fünf bis zum vollendeten 20. Altersjahr) und die Kündigungsfrist je nach Dienstjahren einen, zwei oder drei Monate. Hat Ihre Branche einen allgemeinverbindlichen GAV, gelten auch dessen Regeln.",
    },
    fr: {
      tile1Label: "Offres ouvertes au Tessin",
      tile2Label: 'Médiane des fourchettes déclarées',
      tile3Label: 'Nouveaux en 30 j',
      primaryCtaLabel: 'Simuler votre net frontalier',
      employerGridReplacement:
        "Le contrat suit le droit suisse. La loi prévoit un premier mois d’essai (jusqu’à trois par écrit), au moins quatre semaines de vacances par an (cinq jusqu’à 20 ans révolus) et un délai de congé d’un, deux ou trois mois selon l’ancienneté. Si votre branche a une CCT de force obligatoire, ses règles s’appliquent aussi.",
    },
  },
};

// ── Public API: build per-(locale, id) template B copy ──────────────────────

export interface CareerTemplateBSnapshotInputs {
  /** Live count from aggregateCareerLandings (jobs or curated registry). */
  liveCount: number;
  /** Jobs first-seen/posted in the last 30 days. */
  fresh30Count: number;
  /** Median annual gross CHF salary — null when the topic doesn't ship one. */
  medianSalary: number | null;
  /** Listing counts of the agencies and concorsi pages, for the headline tile. */
  agencyCount: number;
  concorsiCount: number;
}

export function buildCareerTemplateBCopy(
  locale: CareerLocale,
  id: CareerLandingId,
  snapshot: CareerTemplateBSnapshotInputs,
): CareerTemplateBCopy {
  const shell = TEMPLATE_B_SHELL[locale];
  const labels = STAT_LABELS[id][locale];
  const denseLede = DENSE_LEDE[id][locale](snapshot);

  // Per-id stat-tile composition: each id binds the 3 tiles to the snapshot
  // fields that make sense for the topic.
  if (id === 'agenzie-lavoro-lugano') {
    return {
      eyebrow: shell.eyebrow,
      denseLede,
      statTile1: {
        label: labels.tile1Label,
        valueFromCount: (c) => fmtIntLocale(c, locale),
        tone: 'accent',
      },
      statTile2: {
        label: labels.tile2Label,
        value: { it: 'Obbligatoria', en: 'Mandatory', de: 'Pflicht', fr: 'Obligatoire' }[locale],
        tone: 'warning',
      },
      statTile3: {
        label: labels.tile3Label,
        valueFromFresh: (f) => `+${fmtIntLocale(f, locale)}`,
        tone: 'success',
      },
      primaryCtaLabel: labels.primaryCtaLabel,
      primaryCtaHref: CALCULATOR_URL[locale],
      showFeaturedJobs: true,
      showEmployerGrid: true,
      featuredJobsTitle: labels.featuredJobsTitle,
      featuredJobsSubtitle: labels.featuredJobsSubtitle,
      employerGridTitle: labels.employerGridTitle,
    };
  }

  if (id === 'concorsi-pubblici-lugano') {
    return {
      eyebrow: shell.eyebrow,
      denseLede,
      statTile1: {
        label: labels.tile1Label,
        valueFromCount: (c) => fmtIntLocale(c, locale),
        tone: 'accent',
      },
      statTile2: {
        label: labels.tile2Label,
        value: (snap) => fmtIntLocale(snap.liveCount, locale),
        tone: 'success',
      },
      statTile3: {
        label: labels.tile3Label,
        valueFromFresh: (f) => `+${fmtIntLocale(f, locale)}`,
        tone: 'warning',
      },
      primaryCtaLabel: labels.primaryCtaLabel,
      primaryCtaHref: CALCULATOR_URL[locale],
      showFeaturedJobs: true,
      showEmployerGrid: true,
      featuredJobsTitle: labels.featuredJobsTitle,
      employerGridTitle: labels.employerGridTitle,
    };
  }

  if (id === 'stage-lugano') {
    const indemnitaLabel: Record<CareerLocale, string> = {
      it: 'Campione salariale insufficiente',
      en: 'Insufficient salary sample',
      de: 'Unzureichende Lohnstichprobe',
      fr: 'Échantillon salarial insuffisant',
    };
    return {
      eyebrow: shell.eyebrow,
      denseLede,
      statTile1: {
        label: labels.tile1Label,
        valueFromCount: (c) => fmtIntLocale(c, locale),
        tone: 'accent',
      },
      statTile2: {
        label: labels.tile2Label,
        value: (snap) =>
          snap.medianSalary && snap.medianSalary > 0
            ? `${fmtChfLocale(snap.medianSalary, locale)}/${{ it: 'anno', en: 'year', de: 'Jahr', fr: 'an' }[locale]}`
            : indemnitaLabel[locale],
        tone: 'warning',
      },
      statTile3: {
        label: labels.tile3Label,
        valueFromFresh: (f) => `+${fmtIntLocale(f, locale)}`,
        tone: 'success',
      },
      primaryCtaLabel: labels.primaryCtaLabel,
      primaryCtaHref: CALCULATOR_URL[locale],
      showFeaturedJobs: true,
      showEmployerGrid: false,
      employerGridReplacement: labels.employerGridReplacement,
      featuredJobsTitle: labels.featuredJobsTitle,
    };
  }

  // contratti-lavoro-frontalieri (editorial)
  return {
    eyebrow: shell.eyebrow,
    denseLede,
    statTile1: {
      label: labels.tile1Label,
      valueFromCount: (c) => fmtIntLocale(c, locale),
      tone: 'accent',
    },
    statTile2: {
      label: labels.tile2Label,
      value: (snap) =>
        snap.medianSalary && snap.medianSalary > 0
          ? `${fmtChfLocale(snap.medianSalary, locale)}/${{ it: 'anno', en: 'year', de: 'Jahr', fr: 'an' }[locale]}`
          : '—',
      tone: 'success',
    },
    statTile3: {
      label: labels.tile3Label,
      valueFromFresh: (f) => `+${fmtIntLocale(f, locale)}`,
      tone: 'warning',
    },
    primaryCtaLabel: labels.primaryCtaLabel,
    primaryCtaHref: CALCULATOR_URL[locale],
    showFeaturedJobs: false,
    showEmployerGrid: false,
    employerGridReplacement: labels.employerGridReplacement,
  };
}

export function getCareerTemplateBShell(locale: CareerLocale): CareerTemplateBShell {
  return TEMPLATE_B_SHELL[locale];
}

export function getCareerJobBoardUrl(locale: CareerLocale): string {
  return JOB_BOARD_URL[locale];
}

export function getCareerCalculatorUrl(locale: CareerLocale): string {
  return CALCULATOR_URL[locale];
}
