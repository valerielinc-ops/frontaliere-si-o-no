/**
 * Editorial copy for the 3 nursing / healthcare SEO landings × 4 locales.
 *
 * Italian is primary and the longest version (hand-written). EN/DE/FR are
 * condensed but complete (no placeholder, no "coming soon" copy). Every paragraph is an original summary of publicly
 * available sources:
 *   - CCL ROCA 903004 and CCL private hospitals 903009 (service-cct.ch)
 *   - EOC ROC renewal 2026-2029 (eoc.ch)
 *   - Swiss Red Cross: recognition of foreign health diplomas (redcross.ch)
 *   - LPP (SR 831.40), ArG (SR 822.11), UVV (SR 832.202) on Fedlex
 *   - BSV 2027 social-insurance amounts, BAG 2027 premiums
 *   - Obsan, national forecast of nursing staff 2024-2034
 *
 * Amounts come from ./nursingPayFigures, which names document, page and date
 * of each one: none is typed into a sentence here.
 */

import type { NursingLocale, NursingLandingId } from './nursingLandingsData';
import {
  AUXILIARY_TO_OSS_GAP,
  CLINICS,
  LPP_THRESHOLD,
  NET_EXAMPLES,
  ROCA,
  TICINO_PREMIUM_2027,
  formatChf,
} from './nursingPayFigures';

export interface NursingLandingSection {
  title: string;
  paragraphs: string[];
}

export interface NursingLandingFaq {
  question: string;
  answer: string;
}

export interface NursingLandingCopy {
  title: string;
  description: string;
  h1: string;
  lede: string;
  updatedLabel: string;
  breadcrumbHome: string;
  breadcrumbJobs: string;
  ctaJobs: string;
  ctaSimulator: string;
  relatedLabel: string;
  faqTitle: string;
  sections: NursingLandingSection[];
  faqs: NursingLandingFaq[];
}

// ─────────────────────────────────────────────────────────────────
// Template B per-locale shell (2026-05 redesign).
//
// The template B layout uses a 1-line dense lede + 3 stat tiles + a primary
// CTA above the fold, and pushes the editorial prose below an "Approfondisci"
// divider. The labels below are reused across all 3 nursing IDs for a given
// locale (only the numbers/values change per snapshot).
// ─────────────────────────────────────────────────────────────────

export interface NursingLandingShell {
  eyebrow: string;
  /** Pre-rendered dense-lede sentence template. */
  denseLedeTemplate: (parts: { live: number; fresh30: number; median: number | null }) => string;
  statTileLiveLabel: string;
  statTileSalaryLabel: string;
  statTileFreshLabel: string;
  statSalaryValueFmt: (n: number | null) => string;
  statFreshValueFmt: (n: number) => string;
  statLiveValueFmt: (n: number) => string;
  primaryCtaLabel: string;
  featuredJobsTitle: string;
  featuredJobsCtaAll: (n: number) => string;
  featuredJobsEmpty: string;
  employerGridTitle: string;
  approfondisciHeading: string;
  jobPostedLabel: (daysAgo: number) => string;
  jobSalaryFmt: (min: number | null, max: number | null) => string;
}

const IT_SHELL: NursingLandingShell = {
  eyebrow: 'Sanità · Ticino · 2026',
  denseLedeTemplate: ({ live, fresh30, median }) => {
    const livePart = `${live.toLocaleString('it-CH')} posizioni sanitarie indicizzate in Ticino`;
    const freshPart = `${fresh30} nuove negli ultimi 30 giorni`;
    const medianPart = median
      ? `mediana delle fasce dichiarate CHF ${median.toLocaleString('it-CH')} lordi all'anno`
      : 'campione salariale insufficiente';
    return `${livePart} · ${freshPart} · ${medianPart}.`;
  },
  statTileLiveLabel: 'Offerte aperte',
  statTileSalaryLabel: 'Mediana delle fasce dichiarate',
  statTileFreshLabel: 'Nuove (30 gg)',
  statSalaryValueFmt: (n) => (n ? `CHF ${n.toLocaleString('it-CH')}/anno` : 'Campione insufficiente'),
  statFreshValueFmt: (n) => `${n} nuove`,
  statLiveValueFmt: (n) => n.toLocaleString('it-CH'),
  primaryCtaLabel: 'Calcola il tuo netto come frontaliere',
  featuredJobsTitle: 'Offerte in evidenza',
  featuredJobsCtaAll: (n) =>
    n > 0 ? `Vedi tutte le ${n.toLocaleString('it-CH')} offerte →` : 'Vedi tutte le offerte →',
  featuredJobsEmpty: 'Nessuna offerta sanitaria indicizzata in questo momento — controlla il job board completo.',
  employerGridTitle: 'Chi assume in Ticino',
  approfondisciHeading: 'Approfondisci',
  jobPostedLabel: (d) =>
    d <= 0 ? 'Pubblicata oggi' : d === 1 ? 'Pubblicata ieri' : `Pubblicata ${d} giorni fa`,
  jobSalaryFmt: (min, max) => {
    if (min && max) return `CHF ${min.toLocaleString('it-CH')}–${max.toLocaleString('it-CH')}/anno`;
    if (min) return `Da CHF ${min.toLocaleString('it-CH')}/anno`;
    if (max) return `Fino a CHF ${max.toLocaleString('it-CH')}/anno`;
    return '';
  },
};

const EN_SHELL: NursingLandingShell = {
  eyebrow: 'Healthcare · Ticino · 2026',
  denseLedeTemplate: ({ live, fresh30, median }) => {
    const livePart = `${live.toLocaleString('en-CH')} healthcare openings indexed in Ticino`;
    const freshPart = `${fresh30} new in the last 30 days`;
    const medianPart = median
      ? `median reported range CHF ${median.toLocaleString('en-CH')} gross per year`
      : 'insufficient salary sample';
    return `${livePart} · ${freshPart} · ${medianPart}.`;
  },
  statTileLiveLabel: 'Open positions',
  statTileSalaryLabel: 'Median of reported ranges',
  statTileFreshLabel: 'New (30 days)',
  statSalaryValueFmt: (n) => (n ? `CHF ${n.toLocaleString('en-CH')}/year` : 'Insufficient sample'),
  statFreshValueFmt: (n) => `${n} new`,
  statLiveValueFmt: (n) => n.toLocaleString('en-CH'),
  primaryCtaLabel: 'Calculate your cross-border net salary',
  featuredJobsTitle: 'Featured openings',
  featuredJobsCtaAll: (n) =>
    n > 0 ? `See all ${n.toLocaleString('en-CH')} openings →` : 'See all openings →',
  featuredJobsEmpty: 'No indexed healthcare openings right now — check the full job board.',
  employerGridTitle: 'Who is hiring in Ticino',
  approfondisciHeading: 'Learn more',
  jobPostedLabel: (d) =>
    d <= 0 ? 'Posted today' : d === 1 ? 'Posted yesterday' : `Posted ${d} days ago`,
  jobSalaryFmt: (min, max) => {
    if (min && max) return `CHF ${min.toLocaleString('en-CH')}–${max.toLocaleString('en-CH')}/year`;
    if (min) return `From CHF ${min.toLocaleString('en-CH')}/year`;
    if (max) return `Up to CHF ${max.toLocaleString('en-CH')}/year`;
    return '';
  },
};

const DE_SHELL: NursingLandingShell = {
  eyebrow: 'Gesundheit · Tessin · 2026',
  denseLedeTemplate: ({ live, fresh30, median }) => {
    const livePart = `${live.toLocaleString('de-CH')} Gesundheitsstellen im Tessin indexiert`;
    const freshPart = `${fresh30} neu in den letzten 30 Tagen`;
    const medianPart = median
      ? `Median gemeldeter Lohnspannen CHF ${median.toLocaleString('de-CH')} brutto pro Jahr`
      : 'Unzureichende Lohnstichprobe';
    return `${livePart} · ${freshPart} · ${medianPart}.`;
  },
  statTileLiveLabel: 'Offene Stellen',
  statTileSalaryLabel: 'Median gemeldeter Lohnspannen',
  statTileFreshLabel: 'Neu (30 Tage)',
  statSalaryValueFmt: (n) => (n ? `CHF ${n.toLocaleString('de-CH')}/Jahr` : 'Unzureichende Stichprobe'),
  statFreshValueFmt: (n) => `${n} neu`,
  statLiveValueFmt: (n) => n.toLocaleString('de-CH'),
  primaryCtaLabel: 'Grenzgänger-Nettolohn berechnen',
  featuredJobsTitle: 'Empfohlene Stellen',
  featuredJobsCtaAll: (n) =>
    n > 0 ? `Alle ${n.toLocaleString('de-CH')} Stellen ansehen →` : 'Alle Stellen ansehen →',
  featuredJobsEmpty: 'Derzeit keine indexierten Gesundheitsstellen — siehe vollständige Stellenbörse.',
  employerGridTitle: 'Wer im Tessin einstellt',
  approfondisciHeading: 'Mehr erfahren',
  jobPostedLabel: (d) =>
    d <= 0 ? 'Heute veröffentlicht' : d === 1 ? 'Gestern veröffentlicht' : `Vor ${d} Tagen veröffentlicht`,
  jobSalaryFmt: (min, max) => {
    if (min && max) return `CHF ${min.toLocaleString('de-CH')}–${max.toLocaleString('de-CH')}/Jahr`;
    if (min) return `Ab CHF ${min.toLocaleString('de-CH')}/Jahr`;
    if (max) return `Bis CHF ${max.toLocaleString('de-CH')}/Jahr`;
    return '';
  },
};

const FR_SHELL: NursingLandingShell = {
  eyebrow: 'Santé · Tessin · 2026',
  denseLedeTemplate: ({ live, fresh30, median }) => {
    const livePart = `${live.toLocaleString('fr-CH')} postes santé indexés au Tessin`;
    const freshPart = `${fresh30} nouveaux ces 30 derniers jours`;
    const medianPart = median
      ? `médiane des fourchettes déclarées CHF ${median.toLocaleString('fr-CH')} brut par an`
      : 'Échantillon salarial insuffisant';
    return `${livePart} · ${freshPart} · ${medianPart}.`;
  },
  statTileLiveLabel: 'Postes ouverts',
  statTileSalaryLabel: 'Médiane des fourchettes déclarées',
  statTileFreshLabel: 'Nouveaux (30 j)',
  statSalaryValueFmt: (n) => (n ? `CHF ${n.toLocaleString('fr-CH')}/an` : 'Échantillon insuffisant'),
  statFreshValueFmt: (n) => `${n} nouveaux`,
  statLiveValueFmt: (n) => n.toLocaleString('fr-CH'),
  primaryCtaLabel: 'Calculer votre net frontalier',
  featuredJobsTitle: 'Offres mises en avant',
  featuredJobsCtaAll: (n) =>
    n > 0 ? `Voir les ${n.toLocaleString('fr-CH')} offres →` : 'Voir toutes les offres →',
  featuredJobsEmpty: 'Aucune offre santé indexée actuellement — consultez la bourse complète.',
  employerGridTitle: 'Qui recrute au Tessin',
  approfondisciHeading: 'Pour aller plus loin',
  jobPostedLabel: (d) =>
    d <= 0 ? "Publié aujourd'hui" : d === 1 ? 'Publié hier' : `Publié il y a ${d} jours`,
  jobSalaryFmt: (min, max) => {
    if (min && max) return `CHF ${min.toLocaleString('fr-CH')}–${max.toLocaleString('fr-CH')}/an`;
    if (min) return `Dès CHF ${min.toLocaleString('fr-CH')}/an`;
    if (max) return `Jusqu'à CHF ${max.toLocaleString('fr-CH')}/an`;
    return '';
  },
};

export const NURSING_LANDING_SHELLS: Record<NursingLocale, NursingLandingShell> = {
  it: IT_SHELL,
  en: EN_SHELL,
  de: DE_SHELL,
  fr: FR_SHELL,
};

/**
 * Snapshot inputs the plugin passes when rendering the page. Only counts +
 * median are needed — featured jobs are kept on the snapshot object itself.
 */
export interface NursingLandingCopySnapshot {
  liveCount: number;
  fresh30Count: number;
  medianSalaryChf: number | null;
}

/**
 * Composite copy view used by the plugin renderer. Combines the editorial
 * copy (above) with the template B shell (this block) so the plugin can
 * read every label off a single object.
 */
export interface NursingLandingComposedCopy extends NursingLandingCopy {
  shell: NursingLandingShell;
  denseLede: string;
  statLiveValue: string;
  statSalaryValue: string;
  statFreshValue: string;
  featuredJobsCtaAllLabel: string;
}

/**
 * Build the composed copy for one nursing landing × locale, with the
 * snapshot numbers already interpolated into the dense lede + stat tiles.
 */
export function buildNursingLandingCopy(
  locale: NursingLocale,
  id: NursingLandingId,
  snapshot: NursingLandingCopySnapshot = { liveCount: 0, fresh30Count: 0, medianSalaryChf: null },
): NursingLandingComposedCopy {
  const base = NURSING_LANDING_COPY[locale][id];
  const shell = NURSING_LANDING_SHELLS[locale];
  return {
    ...base,
    shell,
    denseLede: shell.denseLedeTemplate({
      live: snapshot.liveCount,
      fresh30: snapshot.fresh30Count,
      median: snapshot.medianSalaryChf,
    }),
    statLiveValue: shell.statLiveValueFmt(snapshot.liveCount),
    statSalaryValue: shell.statSalaryValueFmt(snapshot.medianSalaryChf),
    statFreshValue: shell.statFreshValueFmt(snapshot.fresh30Count),
    featuredJobsCtaAllLabel: shell.featuredJobsCtaAll(snapshot.liveCount),
  };
}

// ─────────────────────────────────────────────────────────────────
// IT — canonical
// ─────────────────────────────────────────────────────────────────

const IT_NURSES: NursingLandingCopy = {
  title: 'Lavoro infermiere in Svizzera 2026: stipendi, CCL, concorsi | Frontaliere Ticino',
  description:
    'Lavoro da infermiere in Svizzera per frontalieri e residenti: contratti collettivi ticinesi, stipendi dalle scale ufficiali, riconoscimento CRS del titolo italiano, permesso G e B, concorsi EOC e cliniche private. Aggiornato 2026.',
  h1: 'Lavoro infermiere in Svizzera: guida 2026 per frontalieri',
  lede: 'In Ticino gli infermieri lavorano negli ospedali dell’EOC, nelle cliniche private, nelle case per anziani e nei servizi di cura a domicilio. Questa guida spiega quali contratti si applicano, quanto prevedono le scale salariali pubblicate, come far riconoscere il titolo italiano alla Croce Rossa Svizzera e che cosa cambia tra permesso G e permesso B.',
  updatedLabel: 'Aggiornato',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Lavoro Ticino',
  ctaJobs: 'Vedi offerte infermieri in Ticino',
  ctaSimulator: 'Calcola il tuo stipendio netto',
  relatedLabel: 'Risorse collegate',
  faqTitle: 'Domande frequenti',
  sections: [
    {
      title: 'Il contesto: un fabbisogno di personale che cresce',
      paragraphs: [
        'La carenza di personale infermieristico è un tema aperto in tutta la Svizzera. L’Osservatorio svizzero della salute (Obsan) stima, nel rapporto del 2026, che per coprire il fabbisogno fino al 2034 le istituzioni sanitarie dovrebbero assumere ogni anno tra 4.400 e 6.000 nuovi infermieri, e che la formazione svizzera da sola non basti a coprirlo.',
        'Per questo ospedali, cliniche e case per anziani ticinesi assumono anche candidati con diploma italiano. In Ticino la lingua di lavoro è l’italiano, e i frontalieri con permesso G hanno le stesse condizioni contrattuali dei colleghi residenti.',
      ],
    },
    {
      title: 'Contratti collettivi: quale si applica al tuo datore di lavoro',
      paragraphs: [
        'Negli ospedali pubblici vale il Regolamento organico (ROC) dell’Ente Ospedaliero Cantonale, il contratto collettivo concordato con i sindacati e rinnovato per il quadriennio 2026-2029, con indennità più alte per i turni notturni e festivi rispetto alla versione precedente.',
        'Nelle cliniche private si applica il contratto collettivo per il personale degli istituti ospedalieri privati del Cantone Ticino; nelle case per anziani che vi aderiscono il CCL ROCA. I servizi di cura a domicilio hanno condizioni proprie. Il contratto che conta è quello del tuo datore di lavoro: il nome va indicato nella lettera di assunzione.',
        'Nel CCL ROCA e in quello delle cliniche private la settimana è di 40 ore, c’è la tredicesima e le vacanze base sono 4 settimane: diventano 5 dai 40 anni (o dopo alcuni anni di servizio) e 6 dai 50. I turni serali, di notte e nei festivi hanno indennità orarie in franchi; tra le 23 e le 6 si aggiunge di regola un compenso in tempo del 10% (nelle case per anziani chi fa poche notti riceve invece un supplemento salariale del 25%).',
      ],
    },
    {
      title: 'Stipendi infermieri in Ticino: le scale salariali pubblicate',
      paragraphs: [
        'Gli importi sono in CHF lordi annui, tredicesima compresa, per un impiego al 100%. Sono i gradini delle scale contrattuali: il tuo stipendio dipende dalla funzione, dal titolo riconosciuto e dagli anni di esperienza che il datore di lavoro computa.',
        `Case per anziani (CCL ROCA, scala valida dal 2025): infermiere in cure generali nelle classi da 23 a 25, da ${formatChf(ROCA.nurse.min, 'it')} CHF al primo gradino fino a ${formatChf(ROCA.nurse.max, 'it')} CHF al massimo della classe 25. Cliniche private (scala del contratto collettivo, stipendi 2023): infermiera diplomata SSS o SUP nei reparti di cura, classe 12A, da ${formatChf(CLINICS.nurse.min, 'it')} a ${formatChf(CLINICS.nurse.max, 'it')} CHF.`,
        `Chi ha un diploma estero ancora in attesa di riconoscimento, in una casa per anziani ROCA, è inquadrato nella classe 21, da ${formatChf(ROCA.pendingNurse.min, 'it')} CHF. Le funzioni di responsabilità stanno più in alto: l’infermiere responsabile di un settore di cura arriva, nelle classi 27-29, da ${formatChf(ROCA.wardLead.min, 'it')} a ${formatChf(ROCA.wardLead.max, 'it')} CHF. L’EOC ha una propria scala nel ROC: chiedi la classe prevista per il posto a cui ti candidi.`,
      ],
    },
    {
      title: 'Riconoscimento del titolo italiano: la procedura CRS',
      paragraphs: [
        'L’infermiere è una professione sanitaria regolamentata: per esercitarla serve il riconoscimento del diploma, rilasciato dalla Croce Rossa Svizzera (CRS) per conto della Confederazione.',
        'Il primo passo è il PreCheck online, obbligatorio e gratuito, con risposta entro quattro settimane. Poi si invia la domanda con i documenti richiesti, tra cui un certificato di onorabilità professionale rilasciato da non più di tre mesi; serve anche la conoscenza dell’italiano, del tedesco o del francese a livello B2, certificata. La prima decisione arriva entro quattro mesi dal dossier completo e pagato.',
        'Il costo è di 550 franchi se il tuo diploma di infermiere è elencato nell’allegato V della direttiva europea 2005/36/CE; negli altri casi 930 franchi senza misure di compensazione e 1.000 franchi con. Se la CRS rileva differenze di formazione può chiedere misure di compensazione, che allungano i tempi e si pagano a parte. Per l’iscrizione nel registro nazionale delle professioni sanitarie possono aggiungersi 130 franchi.',
      ],
    },
    {
      title: 'Permesso G o permesso B: che cosa cambia per un infermiere',
      paragraphs: [
        'Con il permesso G resti residente in Italia e rientri almeno una volta alla settimana. La Svizzera trattiene l’imposta alla fonte. Chi è un nuovo frontaliere secondo l’accordo fiscale del 23 dicembre 2020, applicato dal 2024, e abita entro 20 km dal confine dichiara il reddito anche in Italia e detrae le imposte pagate in Svizzera; chi rientra nel regime transitorio paga le imposte solo in Svizzera. Chi abita oltre 20 km dal confine è fuori dall’Accordo e non è un «nuovo frontaliere»: anche in quel caso il reddito si dichiara in Italia, con il credito per le imposte svizzere. Con il permesso B vivi in Svizzera e, se sposti davvero la residenza fiscale, sei tassato lì. Il rientro settimanale è la condizione del permesso; per lo statuto fiscale di frontaliere dell’accordo del 2020 serve invece, in linea di principio, il rientro quotidiano, con al massimo 45 giorni l’anno senza rientro per motivi professionali.',
        `La previdenza non dipende dal permesso. Il secondo pilastro (LPP) è obbligatorio per i dipendenti con un salario annuo presso lo stesso datore di lavoro superiore a ${formatChf(LPP_THRESHOLD.y2026, 'it')} CHF nel 2026 (${formatChf(LPP_THRESHOLD.y2027, 'it')} CHF dal 2027), con permesso G come con permesso B, e il datore di lavoro versa almeno la metà dei contributi.`,
        `Sulla cassa malati invece c’è una differenza: con il permesso B la LAMal è obbligatoria, mentre il frontaliere residente in Italia può scegliere tra LAMal e Servizio sanitario nazionale, entro tre mesi dall’inizio del lavoro. A ${formatChf(NET_EXAMPLES.nurse.gross, 'it')} CHF lordi il calcolatore del sito (35 anni, single, senza figli, tariffe 2026) stima un netto annuo di circa ${formatChf(NET_EXAMPLES.nurse.within20km, 'it')} CHF per un nuovo frontaliere entro 20 km, circa ${formatChf(NET_EXAMPLES.nurse.over20km, 'it')} per chi abita oltre 20 km, fuori dall’Accordo, e circa ${formatChf(NET_EXAMPLES.nurse.resident, 'it')} per un residente con permesso B che paga 350 CHF al mese di cassa malati. Il confronto non include affitto e costo della vita, più alti in Svizzera, né la cassa malati del frontaliere.`,
      ],
    },
    {
      title: 'Dove candidarsi in Ticino',
      paragraphs: [
        'Ente Ospedaliero Cantonale (EOC): è la rete ospedaliera pubblica, con gli ospedali regionali di Bellinzona e Valli, Locarno, Lugano e Mendrisio e gli istituti cantonali. I posti vacanti si trovano sul sito eoc.ch.',
        'Cliniche private: tra le altre la Clinica Luganese Moncucco a Lugano, la Clinica Sant’Anna a Sorengo, la Clinica Ars Medica a Gravesano e la Clinica Hildebrand a Brissago, specializzata in riabilitazione.',
        'Case per anziani e cure a domicilio: gli enti comunali e le fondazioni che gestiscono le case per anziani (a Lugano il LIS, Lugano Istituti Sociali) e i servizi di assistenza e cura a domicilio di interesse pubblico, come SCuDo, ALVAD, ABAD, ACD Mendrisiotto, MAGGIO e Spitex Tre Valli.',
      ],
    },
    {
      title: 'Come preparare la candidatura',
      paragraphs: [
        'Leggi nel bando il titolo richiesto, il grado di occupazione, la lingua e il contratto applicato. Prepara un curriculum chiaro in italiano con diplomi, stage ed esperienze datate, gli attestati di lavoro e la prova che la procedura CRS è avviata o conclusa.',
        'Chiedi per iscritto la classe e il gradino proposti: nel CCL ROCA, per esempio, l’esperienza nella stessa funzione conta per intero, quella parzialmente analoga solo in parte e quella senza relazione non conta. Il nostro job board raccoglie gli annunci sanitari pubblicati dai datori di lavoro e puoi attivare un avviso per non perdere le scadenze.',
      ],
    },
    {
      title: 'Differenze con l’Italia: orari, costi, organizzazione',
      paragraphs: [
        'Nei contratti ticinesi citati la settimana lavorativa è di 40 ore, con turni programmati e pause regolate dalla legge sul lavoro. I contributi sociali, la cassa malati e il regime fiscale funzionano in modo diverso dall’Italia: confronta sempre il netto, non il lordo.',
        'Metti nel conto anche il tragitto: il traffico ai valichi di Chiasso, Stabio-Gaggiolo e Ponte Tresa nelle ore di punta incide sui turni, soprattutto per chi inizia presto la mattina.',
      ],
    },
  ],
  faqs: [
    {
      question: 'Posso lavorare da infermiera in Svizzera con il diploma italiano?',
      answer:
        'Sì, dopo il riconoscimento della Croce Rossa Svizzera (CRS). Si parte dal PreCheck online gratuito (risposta entro quattro settimane) e dalla domanda completa la prima decisione arriva entro quattro mesi. Se la CRS chiede misure di compensazione i tempi si allungano.',
    },
    {
      question: 'Quanto guadagna un infermiere in Ticino nel 2026?',
      answer:
        `Secondo le scale pubblicate, al 100% e con la tredicesima: nelle case per anziani (CCL ROCA) da ${formatChf(ROCA.nurse.min, 'it')} a ${formatChf(ROCA.nurse.max, 'it')} CHF lordi all’anno; nelle cliniche private (classe 12A, stipendi 2023) da ${formatChf(CLINICS.nurse.min, 'it')} a ${formatChf(CLINICS.nurse.max, 'it')} CHF. L’EOC applica la propria scala.`,
    },
    {
      question: 'Meglio permesso G o permesso B per un infermiere italiano?',
      answer:
        'Dipende dal progetto di vita. A parità di lordo il calcolatore stima un netto più alto per chi risiede in Svizzera, prima di affitto e costo della vita. Il secondo pilastro è lo stesso con entrambi i permessi; cambiano residenza, tasse e scelta della cassa malati.',
    },
    {
      question: 'Il secondo pilastro vale anche con il permesso G?',
      answer:
        `Sì. La LPP è obbligatoria per tutti i dipendenti con un salario annuo presso lo stesso datore di lavoro oltre ${formatChf(LPP_THRESHOLD.y2026, 'it')} CHF nel 2026 (${formatChf(LPP_THRESHOLD.y2027, 'it')} CHF dal 2027), anche frontalieri. Il permesso B non serve per averla.`,
    },
    {
      question: 'Posso lavorare come infermiera senza parlare tedesco?',
      answer:
        'In Ticino la lingua di lavoro è l’italiano e la CRS accetta un certificato B2 di italiano. Nella Svizzera tedesca o francese servono invece il tedesco o il francese.',
    },
    {
      question: 'Come presento la candidatura all’EOC?',
      answer:
        'Dal sito eoc.ch, rispondendo a un posto pubblicato. Nel bando trovi i documenti richiesti: di solito curriculum, lettera di motivazione, diplomi, attestati di lavoro e, per il diploma italiano, il riconoscimento CRS o la prova che è in corso.',
    },
    {
      question: 'Ci sono indennità per i turni di notte?',
      answer:
        'Sì. Il CCL ROCA riconosce 6,60 CHF l’ora nelle fasce 21-23 e 6-7, 5,60 CHF l’ora nei fine settimana e nei festivi e, tra le 23 e le 6, un compenso in tempo del 10% (chi fa al massimo 24 notti l’anno ha invece un supplemento del 25%). Le cliniche private pagano 3 CHF l’ora di notte più il 10% in tempo e 9 CHF l’ora nei festivi.',
    },
    {
      question: 'Quanto costa il riconoscimento CRS?',
      answer:
        '550 franchi se il diploma di infermiere è nell’allegato V della direttiva 2005/36/CE, altrimenti 930 franchi senza misure di compensazione o 1.000 franchi con. A parte, 130 franchi per il registro nazionale delle professioni sanitarie e il costo delle eventuali misure.',
    },
  ],
};

const IT_OSS: NursingLandingCopy = {
  title: 'Lavoro OSS in Svizzera 2026: stipendi, CCL, corsi e concorsi | Frontaliere Ticino',
  description:
    'Lavoro da OSS (operatore sociosanitario) in Svizzera per frontalieri: stipendi dalle scale ufficiali ticinesi, riconoscimento CRS del titolo italiano, differenze tra OSS, OSA e ausiliario di cura, turni e dove candidarsi.',
  h1: 'Lavoro OSS in Svizzera: guida 2026 per operatori socio sanitari',
  lede: 'In Ticino gli OSS e le figure vicine lavorano nelle case per anziani, negli ospedali, nelle cliniche e nei servizi di cura a domicilio. Questa guida spiega a quale profilo svizzero corrisponde la tua formazione, quanto prevedono le scale salariali pubblicate, quali regole valgono per turni e vacanze e come funziona il riconoscimento del titolo italiano.',
  updatedLabel: 'Aggiornato',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Lavoro Ticino',
  ctaJobs: 'Offerte OSS in case anziani',
  ctaSimulator: 'Calcola il tuo stipendio netto',
  relatedLabel: 'Risorse collegate',
  faqTitle: 'Domande frequenti',
  sections: [
    {
      title: 'Le figure svizzere vicine all’OSS italiano',
      paragraphs: [
        'In Svizzera ci sono più profili che coprono mansioni simili. L’operatore sociosanitario AFC (FaGe nella Svizzera tedesca) e l’operatore socioassistenziale AFC si formano con un apprendistato di tre anni; l’addetto alle cure sociosanitarie CFP ha una formazione di due anni; l’ausiliario di cura frequenta un corso breve di circa 120 ore, come quello proposto dalla Croce Rossa.',
        'Il nome italiano OSS non corrisponde automaticamente a uno di questi profili: dipende dal confronto tra la tua formazione e quella svizzera. Il profilo con cui vieni assunto decide mansioni, classe salariale e possibilità di avanzamento, quindi chiedi al datore di lavoro di indicarlo nel contratto.',
        'Si lavora nelle case per anziani (a Lugano quelle del LIS, Lugano Istituti Sociali), nei servizi di assistenza e cura a domicilio di interesse pubblico (SCuDo, ALVAD, ABAD, ACD Mendrisiotto, MAGGIO, Spitex Tre Valli), negli ospedali dell’EOC e nelle cliniche private.',
      ],
    },
    {
      title: 'Contratti collettivi: ROCA, cliniche private ed EOC',
      paragraphs: [
        'Per le case per anziani che vi aderiscono il riferimento è il CCL ROCA, firmato dai datori di lavoro con i sindacati OCST, SIT e VPOD. Le cliniche private hanno il contratto collettivo degli istituti ospedalieri privati del Cantone Ticino e l’EOC il proprio Regolamento organico (ROC), rinnovato per il 2026-2029.',
        'I servizi di cura a domicilio hanno condizioni proprie. Un singolo contratto “CCL OSS” valido per tutti non esiste: chiedi quale si applica e in quale classe salariale vieni inquadrato.',
      ],
    },
    {
      title: 'Stipendi OSS in Ticino: le scale salariali pubblicate',
      paragraphs: [
        'Importi in CHF lordi annui, tredicesima compresa, al 100%. Sono i gradini delle scale contrattuali, non offerte garantite.',
        `Case per anziani (CCL ROCA, scala valida dal 2025): operatore sociosanitario nelle classi da 19 a 22, da ${formatChf(ROCA.oss.min, 'it')} CHF al primo gradino a ${formatChf(ROCA.oss.max, 'it')} CHF al massimo della classe 22; assistente di cura in classe 18, da ${formatChf(ROCA.careAssistant.min, 'it')} a ${formatChf(ROCA.careAssistant.max, 'it')} CHF; ausiliario di cura non diplomato, con corso di 120 ore, nelle classi 15-16, da ${formatChf(ROCA.auxiliary.min, 'it')} a ${formatChf(ROCA.auxiliary.max, 'it')} CHF.`,
        `Cliniche private (scala del contratto collettivo, stipendi 2023): operatore sociosanitario AFC nei reparti di cura, classe 9A, da ${formatChf(CLINICS.oss.min, 'it')} a ${formatChf(CLINICS.oss.max, 'it')} CHF; assistente di cura, classe 6A, da ${formatChf(CLINICS.careAssistant.min, 'it')} a ${formatChf(CLINICS.careAssistant.max, 'it')} CHF. L’EOC ha una propria scala.`,
      ],
    },
    {
      title: 'Riconoscimento del titolo italiano: la Croce Rossa Svizzera',
      paragraphs: [
        'La Croce Rossa Svizzera (CRS) riconosce anche i diplomi di operatore sociosanitario. Si parte dal PreCheck online, obbligatorio e gratuito, con risposta entro quattro settimane; dopo la domanda completa la prima decisione arriva entro quattro mesi. Serve il certificato linguistico B2 in italiano, tedesco o francese.',
        'La CRS confronta durata, contenuti e pratica della tua formazione con quella svizzera: l’esito dipende dal singolo dossier e può essere un riconoscimento, la richiesta di misure di compensazione o un rifiuto. Il costo è di 930 franchi senza misure di compensazione e di 1.000 franchi con, più l’eventuale registrazione.',
        'Senza riconoscimento puoi essere assunto in una funzione ausiliaria, con la retribuzione prevista per quella funzione (nel CCL ROCA l’ausiliario non diplomato ha il corso di 120 ore). Chiedi subito al datore di lavoro se e quando il contratto verrà adeguato dopo la decisione della CRS.',
      ],
    },
    {
      title: 'Che differenza c’è tra OSS, OSA e ausiliario di cura',
      paragraphs: [
        'Le mansioni precise cambiano tra reparti e datori di lavoro. In generale l’operatore sociosanitario unisce cure di base, rilevazione dei parametri e alcuni atti tecnico-sanitari; l’operatore socioassistenziale è più orientato all’accompagnamento nella vita quotidiana; l’addetto CFP e l’ausiliario lavorano con meno autonomia e sotto la guida del personale diplomato.',
        `La differenza si vede in busta paga: nel CCL ROCA tra il primo gradino dell’ausiliario non diplomato e quello dell’operatore sociosanitario ci sono quasi ${formatChf(AUXILIARY_TO_OSS_GAP, 'it')} CHF all’anno.`,
      ],
    },
    {
      title: 'Dove candidarsi: case per anziani e cure a domicilio',
      paragraphs: [
        'Tra le case per anziani che aderiscono al CCL ROCA ci sono per esempio Casa Belsoggiorno ad Ascona, Casa San Giorgio a Brissago, le case di riposo Don Guanella, Casa Petronilla a Biasca e l’Ente Case Anziani del Mendrisiotto. A Lugano le residenze comunali sono gestite dal LIS.',
        'Per le cure a domicilio ogni comune ha il proprio servizio di interesse pubblico: sul sito sacd-ti.ch trovi quello che copre il tuo comprensorio. EOC e cliniche private pubblicano i posti sui rispettivi siti, e il nostro job board raccoglie gli annunci aperti.',
      ],
    },
    {
      title: 'Orari, turni, vacanze e malattia',
      paragraphs: [
        'Nel CCL ROCA la settimana è di 40 ore in media su sei mesi. Le vacanze sono 4 settimane, 5 dai 40 anni o dall’undicesimo anno di servizio, 6 dai 50. I turni di notte e nei festivi hanno indennità orarie (6,60 CHF nelle fasce 21-23 e 6-7, 5,60 CHF nei fine settimana e festivi) e un compenso in tempo per la notte fonda. Le ore straordinarie vanno recuperate entro sei mesi, poi vengono pagate; la maggiorazione è del 25% di giorno e del 50% di notte o nei giorni di libero programmato.',
        'In caso di malattia lo stipendio intero è garantito per un periodo iniziale che dipende dall’anzianità (due settimane nei primi tre mesi, poi un mese), e in seguito il 90% fino al 720° giorno. La legge sul lavoro fissa le pause minime (15 minuti oltre 5 ore e mezzo, 30 minuti oltre 7, un’ora oltre 9) e almeno 11 ore di riposo tra due giornate.',
      ],
    },
    {
      title: 'Permesso G, fiscalità e netto per un OSS',
      paragraphs: [
        `A ${formatChf(NET_EXAMPLES.oss.gross, 'it')} CHF lordi il calcolatore del sito (35 anni, single, senza figli, tariffe 2026) stima un netto annuo di circa ${formatChf(NET_EXAMPLES.oss.within20km, 'it')} CHF per un nuovo frontaliere entro 20 km e circa ${formatChf(NET_EXAMPLES.oss.over20km, 'it')} per chi abita oltre 20 km dal confine, che è fuori dall’Accordo del 2020 e non è un «nuovo frontaliere». Un residente con permesso B che paga 350 CHF al mese di cassa malati arriva a circa ${formatChf(NET_EXAMPLES.oss.resident, 'it')} CHF, prima di affitto e costo della vita svizzero.`,
        `Il secondo pilastro (LPP) non dipende dal permesso: è obbligatorio sopra ${formatChf(LPP_THRESHOLD.y2026, 'it')} CHF di salario annuo presso lo stesso datore nel 2026 (${formatChf(LPP_THRESHOLD.y2027, 'it')} CHF dal 2027), anche con permesso G. Con il permesso B la cassa malati LAMal è obbligatoria; in Ticino il premio medio di un adulto nel 2027 è di ${formatChf(TICINO_PREMIUM_2027, 'it')} CHF al mese secondo l’UFSP (media che già comprende franchigie opzionali e modelli alternativi). Il frontaliere residente in Italia sceglie invece tra LAMal e Servizio sanitario nazionale.`,
      ],
    },
  ],
  faqs: [
    {
      question: 'Il mio attestato OSS italiano vale in Svizzera?',
      answer:
        'Non automaticamente. La Croce Rossa Svizzera (CRS) confronta la tua formazione con quella svizzera dopo un PreCheck gratuito: l’esito può essere il riconoscimento, misure di compensazione o un rifiuto.',
    },
    {
      question: 'Quanto guadagna un OSS in Ticino nel 2026?',
      answer:
        `Nelle case per anziani (CCL ROCA) l’operatore sociosanitario va da ${formatChf(ROCA.oss.min, 'it')} a ${formatChf(ROCA.oss.max, 'it')} CHF lordi all’anno, tredicesima compresa. Nelle cliniche private (classe 9A, stipendi 2023) da ${formatChf(CLINICS.oss.min, 'it')} a ${formatChf(CLINICS.oss.max, 'it')} CHF. L’ausiliario di cura non diplomato parte da ${formatChf(ROCA.auxiliary.min, 'it')} CHF.`,
    },
    {
      question: 'Posso lavorare come OSS da frontaliere con permesso G?',
      answer:
        'Sì. Rientri in Italia almeno una volta alla settimana e hai il contratto e le assicurazioni sociali svizzere: AVS, AI, indennità di perdita di guadagno, disoccupazione, assicurazione infortuni e LPP sopra la soglia d’entrata. Da almeno 8 ore alla settimana presso lo stesso datore sono coperti anche gli infortuni non professionali. Il rientro settimanale è la condizione del permesso; per lo statuto fiscale di frontaliere dell’accordo del 2020 serve invece, in linea di principio, il rientro quotidiano, con al massimo 45 giorni l’anno senza rientro per motivi professionali.',
    },
    {
      question: 'Qual è la differenza fra OSS, OSA e ausiliario di cura?',
      answer:
        'Operatore sociosanitario AFC e operatore socioassistenziale AFC hanno tre anni di apprendistato, il primo più orientato alle cure, il secondo all’accompagnamento. L’addetto CFP ha due anni di formazione, l’ausiliario di cura un corso breve di circa 120 ore.',
    },
    {
      question: 'Posso iniziare come ausiliario mentre aspetto il riconoscimento?',
      answer:
        'Sì, se il datore di lavoro ti assume in quella funzione, con lo stipendio della funzione ausiliaria. Fatti scrivere se e da quando verrai riclassificato dopo la decisione della CRS: non avviene per forza in automatico.',
    },
    {
      question: 'Il CCL prevede indennità per i turni?',
      answer:
        'Sì, ma in franchi e non in percentuale: nel CCL ROCA 6,60 CHF l’ora nelle fasce 21-23 e 6-7, 5,60 CHF l’ora nei fine settimana e festivi e un compenso in tempo del 10% tra le 23 e le 6 per chi fa almeno 25 notti l’anno (sotto, un supplemento del 25%).',
    },
    {
      question: 'È meglio il servizio a domicilio o la casa per anziani?',
      answer:
        'Il domicilio significa spostamenti tra gli utenti e più autonomia; la casa per anziani un solo luogo e turni che coprono anche la notte. Confronta contratto applicato, classe salariale, orari e distanza dal valico.',
    },
  ],
};

const IT_HEALTHCARE_TICINO: NursingLandingCopy = {
  title: 'Lavoro sanitario in Ticino 2026: ospedali, cliniche, case anziani | Frontaliere Ticino',
  description:
    'Il lavoro sanitario in Ticino: EOC, cliniche private, case per anziani e cure a domicilio. Contratti collettivi, stipendi dalle scale pubblicate, riconoscimento dei titoli italiani e come candidarsi.',
  h1: 'Lavoro sanitario in Ticino: hub 2026 degli ospedali e delle cliniche',
  lede: 'Questa pagina raccoglie in un solo posto chi assume nella sanità ticinese, quali contratti si applicano, quanto prevedono le scale salariali pubblicate e quale autorità riconosce il titolo italiano di infermieri, OSS, terapisti, tecnici e medici.',
  updatedLabel: 'Aggiornato',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Lavoro Ticino',
  ctaJobs: 'Tutte le offerte sanitarie in Ticino',
  ctaSimulator: 'Calcola il tuo stipendio netto',
  relatedLabel: 'Risorse collegate',
  faqTitle: 'Domande frequenti',
  sections: [
    {
      title: 'La mappa del settore: chi assume in Ticino',
      paragraphs: [
        'I datori di lavoro principali sono quattro gruppi: l’Ente Ospedaliero Cantonale (EOC), le cliniche private, le case per anziani e i servizi di assistenza e cura a domicilio. L’EOC riunisce gli ospedali regionali di Bellinzona e Valli, Locarno, Lugano e Mendrisio e gli istituti cantonali.',
        'Tra le cliniche private ci sono la Clinica Luganese Moncucco, la Clinica Sant’Anna di Sorengo, la Clinica Ars Medica di Gravesano e la Clinica Hildebrand di Brissago. Le case per anziani sono gestite da comuni, consorzi e fondazioni, a Lugano dal LIS (Lugano Istituti Sociali). Le cure a domicilio di interesse pubblico sono affidate a servizi come SCuDo, ALVAD, ABAD, ACD Mendrisiotto, MAGGIO e Spitex Tre Valli.',
      ],
    },
    {
      title: 'Quali profili cercano',
      paragraphs: [
        'Infermieri e operatori sociosanitari sono le figure più numerose negli annunci delle case per anziani e dei reparti. Ci sono poi medici assistenti e specialisti, fisioterapisti, ergoterapisti, logopedisti, tecnici di radiologia medica, assistenti di studio medico, levatrici e psicologi. Per sapere che cosa è aperto oggi guarda gli annunci: la domanda cambia da un mese all’altro.',
        'Ci sono anche posti non sanitari negli stessi enti: economia domestica, cucina, amministrazione, manutenzione e portineria.',
      ],
    },
    {
      title: 'Stipendi nella sanità ticinese: le scale pubblicate',
      paragraphs: [
        `CHF lordi annui, tredicesima compresa, al 100%. Cliniche private (scala del contratto collettivo, stipendi 2023): infermiere diplomato e levatrice nei reparti di cura ${formatChf(CLINICS.nurse.min, 'it')}-${formatChf(CLINICS.nurse.max, 'it')}; operatore sociosanitario ${formatChf(CLINICS.oss.min, 'it')}-${formatChf(CLINICS.oss.max, 'it')}; fisioterapista e tecnico di radiologia ${formatChf(CLINICS.therapist.min, 'it')}-${formatChf(CLINICS.therapist.max, 'it')}.`,
        `Case per anziani (CCL ROCA, scala valida dal 2025): infermiere in cure generali ${formatChf(ROCA.nurse.min, 'it')}-${formatChf(ROCA.nurse.max, 'it')}; operatore sociosanitario ${formatChf(ROCA.oss.min, 'it')}-${formatChf(ROCA.oss.max, 'it')}; fisioterapista ${formatChf(ROCA.physio.min, 'it')}-${formatChf(ROCA.physio.max, 'it')}. Per i medici e per il personale dell’EOC valgono contratti e scale propri.`,
      ],
    },
    {
      title: 'Contratti in vigore: come orientarsi',
      paragraphs: [
        'Per l’EOC vale il Regolamento organico (ROC), rinnovato per il 2026-2029; i medici assistenti e i capiclinica hanno un contratto a parte, con orario di 46 ore dal 2025. Le cliniche private hanno il contratto collettivo degli istituti ospedalieri privati, le case per anziani che vi aderiscono il CCL ROCA, i servizi a domicilio condizioni proprie.',
        'In ogni caso si applicano anche le regole della legge federale sul lavoro su pause, riposo giornaliero e durata massima della settimana. Nel ROCA e nelle cliniche private la settimana ordinaria è di 40 ore.',
      ],
    },
    {
      title: 'Concorsi e candidature',
      paragraphs: [
        'EOC, cliniche, case per anziani e servizi a domicilio pubblicano i posti sui propri siti e nei bandi di concorso: scadenze e documenti richiesti cambiano da bando a bando, quindi leggili fino in fondo. Le candidature sono aperte anche a chi avrà il permesso G, salvo requisiti indicati nel bando.',
        'Prepara curriculum, diplomi, attestati di lavoro e lo stato del riconoscimento. Senza il riconoscimento non si esercitano le professioni regolamentate, quindi conviene avviarlo prima di candidarsi.',
      ],
    },
    {
      title: 'Riconoscimento dei titoli italiani: chi decide',
      paragraphs: [
        'Infermieri, levatrici, fisioterapisti, ergoterapisti, dietisti, tecnici di radiologia medica e operatori sociosanitari: Croce Rossa Svizzera (CRS), dopo il PreCheck gratuito. Medici, dentisti, farmacisti: Commissione delle professioni mediche (MEBEKO) dell’Ufficio federale della sanità pubblica.',
        'Logopedisti: Conferenza dei direttori cantonali della pubblica educazione. Psicologi e psicoterapeuti: Commissione delle professioni psicologiche (PsiCo). Controlla sempre l’autorità competente per il tuo titolo su recognition.swiss.',
      ],
    },
    {
      title: 'Turni, riposo e indennità',
      paragraphs: [
        'La legge sul lavoro fissa per tutti le pause minime (15 minuti oltre cinque ore e mezzo, 30 minuti oltre sette, un’ora oltre nove) e almeno 11 ore di riposo consecutive tra due giornate. I contratti collettivi aggiungono indennità e compensi propri.',
        'Nelle case per anziani del CCL ROCA la sera tra le 21 e le 23 e il mattino tra le 6 e le 7 valgono 6,60 CHF l’ora, i fine settimana e i festivi 5,60 CHF l’ora; tra le 23 e le 6 si aggiunge di regola un compenso in tempo del 10%. Nelle cliniche private le indennità sono di 3 CHF l’ora di notte, con il 10% in tempo, e di 9 CHF l’ora nei festivi. Confronta questi importi con il numero di notti e di fine settimana previsti dal tuo reparto.',
      ],
    },
    {
      title: 'Permesso G: tasse, previdenza e cassa malati',
      paragraphs: [
        'Chi lavora con permesso G resta residente in Italia e rientra almeno una volta alla settimana. La Svizzera trattiene l’imposta alla fonte; la tassazione in Italia dipende dall’accordo fiscale del 23 dicembre 2020 e dalla distanza dal confine, quindi due colleghi con lo stesso lordo possono avere netti diversi. Il rientro settimanale è la condizione del permesso; per lo statuto fiscale di frontaliere dell’accordo del 2020 serve invece, in linea di principio, il rientro quotidiano, con al massimo 45 giorni l’anno senza rientro per motivi professionali.',
        `Il secondo pilastro (LPP) è obbligatorio per i dipendenti sopra ${formatChf(LPP_THRESHOLD.y2026, 'it')} CHF di salario annuo presso lo stesso datore nel 2026 (${formatChf(LPP_THRESHOLD.y2027, 'it')} CHF dal 2027), con permesso G come con permesso B. Per la cassa malati il frontaliere residente in Italia sceglie, entro tre mesi dall’inizio del lavoro, tra LAMal e Servizio sanitario nazionale: la scelta di regola non si può cambiare finché dura l’attività.`,
        'Prima di firmare, simula il netto con il calcolatore del sito inserendo lordo, comune di residenza, stato civile e figli, e confronta il risultato con il costo del tragitto quotidiano.',
      ],
    },
    {
      title: 'Vantaggi e punti da controllare',
      paragraphs: [
        'I vantaggi principali sono scale salariali pubblicate, contratti collettivi e l’italiano come lingua di lavoro. La vicinanza alla Lombardia rende possibile il lavoro frontaliero.',
        'Da controllare prima di accettare: il netto dopo le imposte nei due Paesi, la scelta tra LAMal e Servizio sanitario nazionale, il costo degli affitti se pensi di trasferirti, i turni e il tempo di attraversamento dei valichi di Chiasso, Stabio-Gaggiolo e Ponte Tresa.',
      ],
    },
  ],
  faqs: [
    {
      question: 'Qual è il principale datore di lavoro sanitario in Ticino?',
      answer:
        'L’Ente Ospedaliero Cantonale (EOC), la rete degli ospedali pubblici con sedi a Bellinzona e nelle Valli, Locarno, Lugano e Mendrisio.',
    },
    {
      question: 'Posso lavorare come medico italiano in Ticino?',
      answer:
        'Sì, dopo il riconoscimento del diploma da parte della MEBEKO; per esercitare sotto la propria responsabilità serve anche l’autorizzazione cantonale.',
    },
    {
      question: 'Le cliniche private pagano più dell’EOC?',
      answer:
        'Non si può dire in generale: ogni contratto ha classi e gradini propri. Confronta la classe proposta, gli anni di esperienza computati, le indennità e le vacanze.',
    },
    {
      question: 'Che cosa serve oltre al diploma?',
      answer:
        'Per le professioni regolamentate il riconoscimento svizzero del titolo e, per la CRS, un certificato linguistico B2 in italiano, tedesco o francese.',
    },
    {
      question: 'Devo parlare tedesco o francese per il Ticino?',
      answer:
        'No, in Ticino la lingua di lavoro è l’italiano.',
    },
    {
      question: 'Posso lavorare da frontaliere in una struttura sanitaria ticinese?',
      answer:
        'Sì, con il permesso G, rientrando in Italia almeno una volta alla settimana. La domanda del permesso passa dal datore di lavoro e dall’Ufficio della migrazione del Cantone. Il rientro settimanale è la condizione del permesso; per lo statuto fiscale di frontaliere dell’accordo del 2020 serve invece, in linea di principio, il rientro quotidiano, con al massimo 45 giorni l’anno senza rientro per motivi professionali.',
    },
  ],
};

// ─────────────────────────────────────────────────────────────────
// EN — condensed
// ─────────────────────────────────────────────────────────────────

const EN_NURSES: NursingLandingCopy = {
  title: 'Nursing Jobs in Switzerland 2026: Salary, CCL, Permits | Frontaliere Ticino',
  description:
    'Cross-border guide to nursing jobs in Switzerland: Ticino collective agreements, salaries from the published scales, Swiss Red Cross recognition of the Italian diploma, G and B permits.',
  h1: 'Nursing jobs in Switzerland: 2026 cross-border guide',
  lede:
    'In Ticino nurses work in the public EOC hospitals, private clinics, nursing homes and home-care services. This guide covers the collective agreements, the published pay scales, recognition of an Italian diploma by the Swiss Red Cross and what changes between the G and B permit.',
  updatedLabel: 'Updated',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Ticino jobs',
  ctaJobs: 'See Ticino nursing openings',
  ctaSimulator: 'Calculate your net salary',
  relatedLabel: 'Related resources',
  faqTitle: 'Frequently asked questions',
  sections: [
    {
      title: 'A growing need for nursing staff',
      paragraphs: [
        'The Swiss Health Observatory (Obsan) estimated in 2026 that health institutions would need to hire between 4,400 and 6,000 nurses every year up to 2034, and that Swiss training alone will not cover that need.',
        'Ticino employers therefore also hire candidates with an Italian diploma. The working language is Italian, and G-permit holders work under the same contract terms as resident colleagues.',
      ],
    },
    {
      title: 'Which collective agreement applies',
      paragraphs: [
        'Public hospitals follow the EOC staff regulation (ROC), renewed for 2026-2029 with higher night and holiday allowances. Private clinics have the agreement for private hospital institutions in Ticino, and participating nursing homes the ROCA agreement. Home-care services have their own terms.',
        'ROCA and the private-clinic agreement provide a 40-hour week, a 13th salary and 4 weeks of holiday, rising to 5 from age 40 (or after some years of service) and 6 from age 50. Evening, night and holiday shifts carry hourly allowances in francs; between 23:00 and 06:00 a 10% time credit usually applies.',
      ],
    },
    {
      title: 'Published nurse salary scales in Ticino',
      paragraphs: [
        `Gross CHF per year including the 13th salary, full time. Nursing homes (ROCA, scale valid from 2025): general-care nurse, classes 23 to 25, from ${formatChf(ROCA.nurse.min, 'en')} to ${formatChf(ROCA.nurse.max, 'en')}. Private clinics (collective agreement scale, 2023 salaries): HF or SUP nurse on care wards, class 12A, from ${formatChf(CLINICS.nurse.min, 'en')} to ${formatChf(CLINICS.nurse.max, 'en')}.`,
        `In a ROCA nursing home a nurse whose foreign diploma is still awaiting recognition is placed in class 21, from CHF ${formatChf(ROCA.pendingNurse.min, 'en')}. EOC applies its own scale, so ask which class the post carries. The nurse in charge of a care unit reaches, in classes 27 to 29, CHF ${formatChf(ROCA.wardLead.min, 'en')} to ${formatChf(ROCA.wardLead.max, 'en')}.`,
      ],
    },
    {
      title: 'Diploma recognition: Swiss Red Cross',
      paragraphs: [
        'Nursing is a regulated health profession and foreign diplomas are recognised by the Swiss Red Cross (SRK) on behalf of the Confederation. You start with the free, mandatory online PreCheck (answer within four weeks), then send the application with a certificate of good standing no older than three months and a B2 certificate in Italian, German or French. The first decision follows within four months of a complete, paid file.',
        'The fee is CHF 550 if your nursing diploma is listed in Annex V of EU Directive 2005/36/EC, otherwise CHF 930 without compensation measures and CHF 1,000 with them. Registration in the national health professions register may add CHF 130.',
      ],
    },
    {
      title: 'G or B permit',
      paragraphs: [
        'With a G permit you stay resident in Italy and return at least once a week. Switzerland withholds tax at source. A new cross-border worker under the tax agreement of 23 December 2020, applied from 2024, living within 20 km of the border also declares the income in Italy and credits the Swiss tax; those in the transitional regime pay tax in Switzerland only. Anyone living more than 20 km from the border is outside the agreement and is not a “new cross-border worker”: that income is also declared in Italy, with a credit for the Swiss tax. With a B permit you live in Switzerland. Weekly return is the condition of the permit; tax status as a cross-border worker under the 2020 agreement requires, in principle, a daily return, with at most 45 days a year without returning for work reasons.',
        `The occupational pension (LPP) does not depend on the permit: it is compulsory above an annual salary of CHF ${formatChf(LPP_THRESHOLD.y2026, 'en')} from one employer in 2026 (CHF ${formatChf(LPP_THRESHOLD.y2027, 'en')} from 2027), for G and B holders alike. Health insurance does differ: LAMal is compulsory with a B permit, while a G-permit holder living in Italy may choose between LAMal and the Italian health service within three months of starting work.`,
        `On CHF ${formatChf(NET_EXAMPLES.nurse.gross, 'en')} gross the calculator on this site (age 35, single, no children, 2026 tariffs) estimates a yearly net of about CHF ${formatChf(NET_EXAMPLES.nurse.within20km, 'en')} for a new cross-border worker within 20 km, CHF ${formatChf(NET_EXAMPLES.nurse.over20km, 'en')} beyond 20 km (outside the agreement) and CHF ${formatChf(NET_EXAMPLES.nurse.resident, 'en')} for a B-permit resident paying CHF 350 a month for health insurance, before rent and living costs.`,
      ],
    },
    {
      title: 'Where and how to apply',
      paragraphs: [
        'EOC runs the regional hospitals of Bellinzona and Valli, Locarno, Lugano and Mendrisio and publishes vacancies on eoc.ch. Private clinics include Clinica Luganese Moncucco, Clinica Sant’Anna in Sorengo, Ars Medica in Gravesano and Clinica Hildebrand in Brissago. Nursing homes (in Lugano run by LIS, Lugano Istituti Sociali) and public-interest home-care services such as SCuDo, ALVAD and ABAD also hire.',
        'Prepare an Italian-language CV with dated experience, diplomas, references and the status of your SRK file, and ask in writing for the salary class and step offered.',
      ],
    },
  ],
  faqs: [
    {
      question: 'Can I work as a nurse in Switzerland with an Italian degree?',
      answer:
        'Yes, after recognition by the Swiss Red Cross (SRK): free PreCheck within four weeks, then a first decision within four months of a complete application. Compensation measures, if required, take longer.',
    },
    {
      question: 'How much does a nurse earn in Ticino in 2026?',
      answer:
        `Published scales, full time with 13th salary: ROCA nursing homes CHF ${formatChf(ROCA.nurse.min, 'en')} to ${formatChf(ROCA.nurse.max, 'en')}; private clinics (class 12A, 2023 salaries) CHF ${formatChf(CLINICS.nurse.min, 'en')} to ${formatChf(CLINICS.nurse.max, 'en')}. EOC has its own scale.`,
    },
    {
      question: 'Is the G or B permit better for a nurse?',
      answer:
        'It depends on your life plan. On the same gross, the calculator estimates a higher net for a Swiss resident before rent and living costs. The second pillar is the same with both permits.',
    },
    {
      question: 'Do G-permit nurses get the Swiss second pillar?',
      answer:
        `Yes. LPP is compulsory for every employee whose annual salary from one employer is above CHF ${formatChf(LPP_THRESHOLD.y2026, 'en')} in 2026, CHF ${formatChf(LPP_THRESHOLD.y2027, 'en')} from 2027, cross-border workers included.`,
    },
    {
      question: 'Do I need German or French to work in Ticino?',
      answer:
        'No, Italian is the working language, and the SRK accepts a B2 certificate in Italian.',
    },
    {
      question: 'How do I apply to EOC?',
      answer:
        'Through eoc.ch, for a published vacancy. The notice lists the documents required, usually CV, cover letter, diplomas, references and proof of SRK recognition or of a pending application.',
    },
    {
      question: 'Are night shifts paid extra?',
      answer:
        'Yes. ROCA pays CHF 6.60 per hour from 21:00 to 23:00 and 06:00 to 07:00, CHF 5.60 per hour at weekends and holidays, and between 23:00 and 06:00 a 10% time credit (a 25% salary supplement for those doing 24 nights or fewer a year).',
    },
    {
      question: 'What does SRK recognition cost?',
      answer:
        'CHF 550 for a nursing diploma listed under Directive 2005/36/EC; otherwise CHF 930 without compensation measures or CHF 1,000 with them, plus possibly CHF 130 for the register.',
    },
  ],
};

const EN_OSS: NursingLandingCopy = {
  title: 'Healthcare Assistant Jobs in Switzerland 2026: OSS-AFC Guide | Frontaliere Ticino',
  description:
    'Cross-border guide to healthcare assistant (OSS) jobs in Switzerland: published Ticino pay scales, Swiss Red Cross recognition of the Italian certificate, shifts and employers.',
  h1: 'Healthcare assistant jobs in Switzerland: 2026 cross-border guide',
  lede:
    'In Ticino healthcare assistants work in nursing homes, hospitals, clinics and home-care services. This guide explains which Swiss profile matches your training, what the published pay scales say and how recognition of an Italian certificate works.',
  updatedLabel: 'Updated',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Ticino jobs',
  ctaJobs: 'Elderly-care openings',
  ctaSimulator: 'Calculate your net salary',
  relatedLabel: 'Related resources',
  faqTitle: 'Frequently asked questions',
  sections: [
    {
      title: 'The Swiss profiles close to the Italian OSS',
      paragraphs: [
        'The healthcare assistant AFC (FaGe) and the social care assistant AFC are three-year apprenticeships; the CFP care assistant is a two-year training; the auxiliary takes a short course of about 120 hours, such as the Red Cross one. The Italian OSS does not map automatically to any of them: it depends on how your training compares.',
        'The profile written in your contract decides tasks and salary class. Employers include nursing homes, public-interest home-care services (SCuDo, ALVAD, ABAD and others), EOC hospitals and private clinics.',
      ],
    },
    {
      title: 'Published salary scales',
      paragraphs: [
        `Gross CHF per year including the 13th salary, full time. ROCA nursing homes (scale valid from 2025): healthcare assistant, classes 19 to 22, from ${formatChf(ROCA.oss.min, 'en')} to ${formatChf(ROCA.oss.max, 'en')}; care assistant, class 18, from ${formatChf(ROCA.careAssistant.min, 'en')} to ${formatChf(ROCA.careAssistant.max, 'en')}; untrained auxiliary with the 120-hour course, classes 15 and 16, from ${formatChf(ROCA.auxiliary.min, 'en')} to ${formatChf(ROCA.auxiliary.max, 'en')}.`,
        `Private clinics (2023 salaries): healthcare assistant AFC on care wards, class 9A, from ${formatChf(CLINICS.oss.min, 'en')} to ${formatChf(CLINICS.oss.max, 'en')}; care assistant, class 6A, from ${formatChf(CLINICS.careAssistant.min, 'en')} to ${formatChf(CLINICS.careAssistant.max, 'en')}. EOC has its own scale. Under ROCA the first step of a healthcare assistant is almost CHF ${formatChf(AUXILIARY_TO_OSS_GAP, 'en')} a year above that of an untrained auxiliary.`,
      ],
    },
    {
      title: 'Recognition by the Swiss Red Cross',
      paragraphs: [
        'The Swiss Red Cross (SRK) also handles healthcare assistant diplomas: free mandatory PreCheck (four weeks), then a first decision within four months of a complete application, with a B2 language certificate. The outcome depends on your file: recognition, compensation measures or refusal. The fee is CHF 930 without compensation measures and CHF 1,000 with them.',
        'Without recognition you can be hired in an auxiliary role at that role’s pay. Ask whether and when the contract will change after the decision.',
      ],
    },
    {
      title: 'Hours, shifts, holidays and sick pay',
      paragraphs: [
        'ROCA sets a 40-hour week averaged over six months, 4 weeks of holiday (5 from age 40 or the eleventh year of service, 6 from 50), CHF 6.60 per hour for evening and early shifts, CHF 5.60 at weekends and holidays and a time credit for deep-night work. Sick pay is full for an initial period that depends on length of service, then 90% up to day 720.',
        'Swiss labour law requires breaks of 15 minutes over 5.5 hours, 30 minutes over 7 and one hour over 9, and at least 11 hours of daily rest.',
      ],
    },
    {
      title: 'Net salary, pension and health insurance',
      paragraphs: [
        `On CHF ${formatChf(NET_EXAMPLES.oss.gross, 'en')} gross the site calculator (age 35, single, no children, 2026 tariffs) estimates about CHF ${formatChf(NET_EXAMPLES.oss.within20km, 'en')} net a year for a new cross-border worker within 20 km, CHF ${formatChf(NET_EXAMPLES.oss.over20km, 'en')} beyond 20 km (outside the agreement, so not a “new cross-border worker”) and CHF ${formatChf(NET_EXAMPLES.oss.resident, 'en')} for a B-permit resident paying CHF 350 a month for health insurance, before rent and living costs.`,
        `LPP is compulsory above CHF ${formatChf(LPP_THRESHOLD.y2026, 'en')} a year from one employer in 2026 (CHF ${formatChf(LPP_THRESHOLD.y2027, 'en')} from 2027) with either permit. LAMal is compulsory with a B permit: the FOPH average adult premium in Ticino for 2027 is CHF ${formatChf(TICINO_PREMIUM_2027, 'en')} a month (an average that already includes optional deductibles and models). Cross-border residents of Italy choose between LAMal and the Italian health service.`,
      ],
    },
    {
      title: 'How to apply',
      paragraphs: [
        'Nursing homes, home-care services, hospitals and clinics publish vacancies on their own sites, and our job board collects the open adverts. Read the notice for the required qualification, workload, shifts and collective agreement. Send a CV in Italian with dated experience, your certificate, work references and the status of your Red Cross file, and ask in writing for the salary class and step.',
      ],
    },
  ],
  faqs: [
    {
      question: 'Is my Italian OSS certificate valid in Switzerland?',
      answer:
        'Not automatically. The Swiss Red Cross compares it with the Swiss training after a free PreCheck; the result can be recognition, compensation measures or refusal.',
    },
    {
      question: 'How much does an OSS earn in Ticino in 2026?',
      answer:
        `ROCA nursing homes: CHF ${formatChf(ROCA.oss.min, 'en')} to ${formatChf(ROCA.oss.max, 'en')} a year for a healthcare assistant. Private clinics (class 9A, 2023 salaries): CHF ${formatChf(CLINICS.oss.min, 'en')} to ${formatChf(CLINICS.oss.max, 'en')}. Untrained auxiliaries start at CHF ${formatChf(ROCA.auxiliary.min, 'en')}.`,
    },
    {
      question: 'Can I work as OSS with a G permit?',
      answer:
        'Yes, returning to Italy at least once a week, with Swiss contract and social insurance (AHV, disability, income compensation, unemployment, accident and pension above the threshold). From 8 hours a week with one employer you are also insured against non-work accidents. Weekly return is the condition of the permit; tax status as a cross-border worker under the 2020 agreement requires, in principle, a daily return, with at most 45 days a year without returning for work reasons.',
    },
    {
      question: 'What is the difference between OSS, OSA and auxiliary?',
      answer:
        'The healthcare assistant and social care assistant AFC are three-year apprenticeships, the first oriented to care, the second to daily support. The CFP training lasts two years, the auxiliary course about 120 hours.',
    },
    {
      question: 'Can I start as an auxiliary while waiting for recognition?',
      answer:
        'Yes, if the employer hires you in that role, at auxiliary pay. Get the reclassification terms in writing: it is not necessarily automatic.',
    },
    {
      question: 'Are shifts paid extra?',
      answer:
        'Yes, in francs rather than percentages: under ROCA CHF 6.60 per hour from 21:00 to 23:00 and 06:00 to 07:00, CHF 5.60 at weekends and holidays, and a 10% time credit between 23:00 and 06:00 from 25 nights a year (below that, a 25% supplement).',
    },
  ],
};

const EN_HEALTHCARE_TICINO: NursingLandingCopy = {
  title: 'Healthcare Jobs in Ticino 2026: Hospitals, Clinics, Nursing Homes | Frontaliere Ticino',
  description:
    'Healthcare jobs in Ticino: EOC hospitals, private clinics, nursing homes and home care. Collective agreements, published pay scales and recognition of Italian diplomas.',
  h1: 'Healthcare jobs in Ticino: 2026 hospitals and clinics hub',
  lede:
    'Who hires in Ticino healthcare, which collective agreements apply, what the published pay scales say and which authority recognises Italian diplomas.',
  updatedLabel: 'Updated',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Ticino jobs',
  ctaJobs: 'All Ticino healthcare openings',
  ctaSimulator: 'Calculate your net salary',
  relatedLabel: 'Related resources',
  faqTitle: 'Frequently asked questions',
  sections: [
    {
      title: 'Sector map',
      paragraphs: [
        'The main employers are the public hospital group EOC (regional hospitals of Bellinzona and Valli, Locarno, Lugano and Mendrisio plus cantonal institutes), private clinics (Moncucco, Sant’Anna, Ars Medica, Hildebrand), nursing homes run by municipalities, consortia and foundations (in Lugano by LIS) and public-interest home-care services (SCuDo, ALVAD, ABAD, ACD Mendrisiotto, MAGGIO, Spitex Tre Valli).',
      ],
    },
    {
      title: 'Roles advertised',
      paragraphs: [
        'Nurses and healthcare assistants, assistant and specialist physicians, physiotherapists, occupational and speech therapists, radiology technicians, medical practice assistants, midwives and psychologists. The same employers also hire for kitchens, housekeeping, administration and maintenance.',
      ],
    },
    {
      title: 'Published salary scales (CHF gross per year, 13 salaries)',
      paragraphs: [
        `Private clinics (2023 salaries): nurse and midwife on care wards ${formatChf(CLINICS.nurse.min, 'en')}-${formatChf(CLINICS.nurse.max, 'en')}; healthcare assistant ${formatChf(CLINICS.oss.min, 'en')}-${formatChf(CLINICS.oss.max, 'en')}; physiotherapist and radiology technician ${formatChf(CLINICS.therapist.min, 'en')}-${formatChf(CLINICS.therapist.max, 'en')}.`,
        `ROCA nursing homes (scale valid from 2025): general-care nurse ${formatChf(ROCA.nurse.min, 'en')}-${formatChf(ROCA.nurse.max, 'en')}; healthcare assistant ${formatChf(ROCA.oss.min, 'en')}-${formatChf(ROCA.oss.max, 'en')}; physiotherapist ${formatChf(ROCA.physio.min, 'en')}-${formatChf(ROCA.physio.max, 'en')}. Physicians and EOC staff have their own contracts and scales.`,
      ],
    },
    {
      title: 'Agreements in force',
      paragraphs: [
        'EOC staff regulation (ROC), renewed for 2026-2029; separate contracts for assistant and chief-clinic doctors (46-hour week since 2025); the private hospital institutions agreement; ROCA for participating nursing homes. Federal labour law sets breaks, daily rest and maximum weekly hours.',
      ],
    },
    {
      title: 'Vacancies and applications',
      paragraphs: [
        'EOC, clinics, nursing homes and home-care services publish posts on their own sites and in public competition notices. Deadlines and documents differ from notice to notice, so read each one to the end. G-permit applicants can apply unless the notice says otherwise.',
      ],
    },
    {
      title: 'Who recognises Italian diplomas',
      paragraphs: [
        'Nurses, midwives, physiotherapists, occupational therapists, dietitians, radiology technicians and healthcare assistants: Swiss Red Cross. Physicians, dentists and pharmacists: the Medical Professions Commission (MEBEKO) of the Federal Office of Public Health.',
        'Speech therapists: the Conference of Cantonal Ministers of Education. Psychologists and psychotherapists: the Psychology Professions Commission (PsyCo). Check the competent authority on recognition.swiss.',
      ],
    },
    {
      title: 'Before you accept',
      paragraphs: [
        'Start recognition early, since regulated professions cannot be practised without it. Compare net pay after tax in both countries, the choice between LAMal and the Italian health service, rent if you plan to move, shift patterns and crossing times at Chiasso, Stabio-Gaggiolo and Ponte Tresa.',
        `The occupational pension (LPP) is compulsory above an annual salary from one employer of CHF ${formatChf(LPP_THRESHOLD.y2026, 'en')} in 2026 (CHF ${formatChf(LPP_THRESHOLD.y2027, 'en')} from 2027), with a G permit as with a B permit.`,
      ],
    },
  ],
  faqs: [
    {
      question: 'Which is the largest healthcare employer in Ticino?',
      answer:
        'Ente Ospedaliero Cantonale (EOC), the public hospital network with sites in Bellinzona and Valli, Locarno, Lugano and Mendrisio.',
    },
    {
      question: 'Can I work in Ticino as an Italian physician?',
      answer:
        'Yes, after MEBEKO recognition of the diploma; practising under your own responsibility also needs a cantonal licence.',
    },
    {
      question: 'Do private clinics pay more than EOC?',
      answer:
        'There is no general answer: each agreement has its own classes and steps. Compare the class offered, the experience counted, allowances and holidays.',
    },
    {
      question: 'What do I need besides the diploma?',
      answer:
        'Swiss recognition for regulated professions and, for the Red Cross, a B2 certificate in Italian, German or French.',
    },
    {
      question: 'Do I need German or French for Ticino?',
      answer:
        'No, Italian is the working language.',
    },
    {
      question: 'Can I work as a cross-border worker in a Ticino healthcare facility?',
      answer:
        'Yes with a G permit, returning to Italy at least once a week. The employer and the cantonal migration office handle the permit application. Weekly return is the condition of the permit; tax status as a cross-border worker under the 2020 agreement requires, in principle, a daily return, with at most 45 days a year without returning for work reasons.',
    },
  ],
};

// ─────────────────────────────────────────────────────────────────
// DE — condensed
// ─────────────────────────────────────────────────────────────────

const DE_NURSES: NursingLandingCopy = {
  title: 'Pflegejobs in der Schweiz 2026: Gehalt, GAV, Bewilligungen | Frontaliere Ticino',
  description:
    'Leitfaden für Pflegekräfte aus dem Grenzgebiet: GAV im Tessin, Löhne nach den veröffentlichten Skalen, SRK-Anerkennung italienischer Diplome, G- und B-Bewilligung.',
  h1: 'Pflegejobs in der Schweiz: Leitfaden 2026 für Grenzgänger',
  lede:
    'Im Tessin arbeiten Pflegefachpersonen in den öffentlichen EOC-Spitälern, in Privatkliniken, Pflegeheimen und bei der Spitex. Hier stehen die Gesamtarbeitsverträge, die veröffentlichten Lohnskalen, die SRK-Anerkennung und die Unterschiede zwischen G- und B-Bewilligung.',
  updatedLabel: 'Aktualisiert',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Tessin-Stellen',
  ctaJobs: 'Pflegestellen im Tessin',
  ctaSimulator: 'Nettogehalt berechnen',
  relatedLabel: 'Verwandte Ressourcen',
  faqTitle: 'Häufige Fragen',
  sections: [
    {
      title: 'Wachsender Bedarf an Pflegepersonal',
      paragraphs: [
        'Das Schweizerische Gesundheitsobservatorium (Obsan) schätzt in seinem Bericht von 2026, dass die Gesundheitsinstitutionen bis 2034 jedes Jahr zwischen 4400 und 6000 Pflegefachpersonen neu einstellen müssten und die Ausbildung in der Schweiz diesen Bedarf allein nicht deckt.',
        'Tessiner Arbeitgeber stellen deshalb auch Personen mit italienischem Diplom ein. Arbeitssprache ist Italienisch, und mit G-Bewilligung gelten dieselben Vertragsbedingungen wie für Ansässige.',
      ],
    },
    {
      title: 'Welcher Gesamtarbeitsvertrag gilt',
      paragraphs: [
        'In den öffentlichen Spitälern gilt das Personalreglement des EOC (ROC), für 2026-2029 erneuert und mit höheren Nacht- und Feiertagszulagen. Die Privatkliniken haben den GAV der privaten Spitalinstitute im Tessin, die angeschlossenen Pflegeheime den GAV ROCA.',
        'ROCA und der Klinik-GAV sehen eine 40-Stunden-Woche, einen 13. Monatslohn und 4 Wochen Ferien vor, 5 ab 40 Jahren (oder nach einigen Dienstjahren) und 6 ab 50. Abend-, Nacht- und Feiertagsdienste werden mit Stundenzulagen in Franken abgegolten; zwischen 23 und 6 Uhr kommt in der Regel eine Zeitgutschrift von 10% dazu.',
      ],
    },
    {
      title: 'Veröffentlichte Lohnskalen (CHF brutto pro Jahr, 13 Monatslöhne)',
      paragraphs: [
        `Pflegeheime (ROCA, Skala ab 2025): Pflegefachperson allgemeine Pflege, Klassen 23 bis 25, von ${formatChf(ROCA.nurse.min, 'de')} bis ${formatChf(ROCA.nurse.max, 'de')}. Privatkliniken (Skala des GAV, Löhne 2023): Pflegefachperson HF oder FH auf Bettenstationen, Klasse 12A, von ${formatChf(CLINICS.nurse.min, 'de')} bis ${formatChf(CLINICS.nurse.max, 'de')}.`,
        `Wessen ausländisches Diplom noch nicht anerkannt ist, wird im ROCA-Heim in Klasse 21 eingestuft, ab ${formatChf(ROCA.pendingNurse.min, 'de')} CHF. Das EOC wendet eine eigene Skala an. Die Leitung eines Pflegebereichs erreicht in den Klassen 27 bis 29 ${formatChf(ROCA.wardLead.min, 'de')} bis ${formatChf(ROCA.wardLead.max, 'de')} CHF.`,
      ],
    },
    {
      title: 'Anerkennung durch das SRK',
      paragraphs: [
        'Pflege ist ein reglementierter Gesundheitsberuf; ausländische Diplome anerkennt das Schweizerische Rote Kreuz (SRK) im Auftrag des Bundes. Zuerst kommt der kostenlose, obligatorische PreCheck (Antwort innert vier Wochen), dann das Gesuch mit höchstens drei Monate alter Unbedenklichkeitsbescheinigung und einem B2-Zertifikat in Deutsch, Französisch oder Italienisch. Der erste Entscheid folgt innert vier Monaten nach vollständigem, bezahltem Gesuch.',
        'Die Gebühr beträgt 550 CHF, wenn das Pflegediplom in Anhang V der Richtlinie 2005/36/EG aufgeführt ist, sonst 930 CHF ohne und 1000 CHF mit Ausgleichsmassnahmen. Für das Gesundheitsberuferegister können 130 CHF dazukommen.',
      ],
    },
    {
      title: 'G- oder B-Bewilligung?',
      paragraphs: [
        'Mit der G-Bewilligung bleibt der Wohnsitz in Italien und man kehrt mindestens wöchentlich zurück. Die Schweiz erhebt Quellensteuer. Neue Grenzgänger nach dem Steuerabkommen vom 23. Dezember 2020, angewendet ab 2024, mit Wohnsitz innerhalb von 20 km zur Grenze deklarieren das Einkommen auch in Italien und rechnen die Schweizer Steuer an; wer unter die Übergangsregelung fällt, zahlt nur in der Schweiz Steuern. Wer mehr als 20 km von der Grenze wohnt, fällt nicht unter das Abkommen und ist kein «neuer Grenzgänger»: Auch dann wird das Einkommen in Italien deklariert, mit Anrechnung der Schweizer Steuer. Die wöchentliche Rückkehr ist die Bedingung der Bewilligung; für den steuerlichen Grenzgängerstatus nach dem Abkommen von 2020 ist grundsätzlich die tägliche Rückkehr nötig, mit höchstens 45 Tagen pro Jahr ohne Rückkehr aus beruflichen Gründen.',
        `Die berufliche Vorsorge (BVG) hängt nicht von der Bewilligung ab: obligatorisch ab einem Jahreslohn beim selben Arbeitgeber über ${formatChf(LPP_THRESHOLD.y2026, 'de')} CHF im Jahr 2026 (${formatChf(LPP_THRESHOLD.y2027, 'de')} CHF ab 2027), mit G wie mit B. Anders bei der Krankenversicherung: mit B ist die KVG-Versicherung obligatorisch, wer mit G in Italien wohnt, kann innert drei Monaten ab Arbeitsbeginn zwischen KVG und italienischem Gesundheitsdienst wählen.`,
        `Bei ${formatChf(NET_EXAMPLES.nurse.gross, 'de')} CHF brutto schätzt der Rechner dieser Website (35 Jahre, ledig, keine Kinder, Tarife 2026) netto rund ${formatChf(NET_EXAMPLES.nurse.within20km, 'de')} CHF pro Jahr für neue Grenzgänger innerhalb von 20 km, ${formatChf(NET_EXAMPLES.nurse.over20km, 'de')} CHF ausserhalb (nicht vom Abkommen erfasst) und ${formatChf(NET_EXAMPLES.nurse.resident, 'de')} CHF mit B-Bewilligung bei 350 CHF Krankenkassenprämie pro Monat, ohne Miete und Lebenshaltungskosten.`,
      ],
    },
    {
      title: 'Wo und wie bewerben',
      paragraphs: [
        'Das EOC führt die Regionalspitäler Bellinzona und Täler, Locarno, Lugano und Mendrisio und schreibt Stellen auf eoc.ch aus. Privatkliniken: Clinica Luganese Moncucco, Clinica Sant’Anna in Sorengo, Ars Medica in Gravesano, Clinica Hildebrand in Brissago. Auch Pflegeheime (in Lugano des LIS) und Spitex-Dienste wie SCuDo, ALVAD und ABAD stellen ein. Lebenslauf auf Italienisch mit Diplomen, Arbeitszeugnissen und Stand des SRK-Verfahrens; Lohnklasse und Stufe schriftlich erfragen.',
      ],
    },
  ],
  faqs: [
    {
      question: 'Kann ich als italienische Pflegefachperson in der Schweiz arbeiten?',
      answer:
        'Ja, nach Anerkennung durch das SRK: PreCheck innert vier Wochen, erster Entscheid innert vier Monaten nach vollständigem Gesuch. Ausgleichsmassnahmen verlängern das Verfahren.',
    },
    {
      question: 'Wie viel verdient eine Pflegefachperson im Tessin 2026?',
      answer:
        `Veröffentlichte Skalen mit 13. Monatslohn: ROCA-Pflegeheime ${formatChf(ROCA.nurse.min, 'de')} bis ${formatChf(ROCA.nurse.max, 'de')} CHF, Privatkliniken (Klasse 12A, Löhne 2023) ${formatChf(CLINICS.nurse.min, 'de')} bis ${formatChf(CLINICS.nurse.max, 'de')} CHF. Das EOC hat eine eigene Skala.`,
    },
    {
      question: 'G oder B für die Pflege?',
      answer:
        'Das hängt von der Lebensplanung ab. Bei gleichem Bruttolohn schätzt der Rechner für Ansässige ein höheres Netto, vor Miete und Lebenshaltung. Die berufliche Vorsorge ist in beiden Fällen dieselbe.',
    },
    {
      question: 'Gilt die 2. Säule auch mit G-Bewilligung?',
      answer:
        `Ja. Das BVG ist für alle Angestellten obligatorisch, deren Jahreslohn beim selben Arbeitgeber über der Eintrittsschwelle liegt (${formatChf(LPP_THRESHOLD.y2026, 'de')} CHF 2026, ${formatChf(LPP_THRESHOLD.y2027, 'de')} CHF ab 2027), auch für Grenzgänger.`,
    },
    {
      question: 'Brauche ich Deutsch oder Französisch?',
      answer:
        'Im Tessin nicht: Arbeitssprache ist Italienisch, und das SRK akzeptiert ein B2-Zertifikat in Italienisch.',
    },
    {
      question: 'Wie bewerbe ich mich beim EOC?',
      answer:
        'Über eoc.ch auf eine ausgeschriebene Stelle, mit den in der Ausschreibung verlangten Unterlagen, darunter Diplome und Anerkennung oder Nachweis des laufenden Verfahrens.',
    },
    {
      question: 'Gibt es Nachtzulagen?',
      answer:
        'Ja. ROCA zahlt 6,60 CHF pro Stunde von 21 bis 23 und 6 bis 7 Uhr, 5,60 CHF an Wochenenden und Feiertagen und zwischen 23 und 6 Uhr eine Zeitgutschrift von 10% (bei höchstens 24 Nächten im Jahr stattdessen 25% Lohnzuschlag).',
    },
    {
      question: 'Was kostet die SRK-Anerkennung?',
      answer:
        '550 CHF für ein Pflegediplom nach Richtlinie 2005/36/EG, sonst 930 CHF ohne oder 1000 CHF mit Ausgleichsmassnahmen, dazu allenfalls 130 CHF für das Register.',
    },
  ],
};

const DE_OSS: NursingLandingCopy = {
  title: 'Pflegehilfe-Jobs in der Schweiz 2026: FaGe-Leitfaden | Frontaliere Ticino',
  description:
    'Leitfaden für OSS/FaGe-Stellen im Tessin: veröffentlichte Lohnskalen, SRK-Anerkennung italienischer Abschlüsse, Dienste und Arbeitgeber.',
  h1: 'Pflegehilfe-Jobs in der Schweiz: Leitfaden 2026',
  lede:
    'Im Tessin arbeiten Pflege- und Betreuungspersonen in Pflegeheimen, Spitälern, Kliniken und bei der Spitex. Welches Schweizer Profil zur eigenen Ausbildung passt, was die Lohnskalen vorsehen und wie die Anerkennung abläuft.',
  updatedLabel: 'Aktualisiert',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Tessin-Stellen',
  ctaJobs: 'Altersheim-Stellen',
  ctaSimulator: 'Nettogehalt berechnen',
  relatedLabel: 'Verwandte Ressourcen',
  faqTitle: 'Häufige Fragen',
  sections: [
    {
      title: 'Schweizer Profile neben dem italienischen OSS',
      paragraphs: [
        'Fachperson Gesundheit EFZ (FaGe) und Fachperson Betreuung EFZ sind dreijährige Lehren, Assistent/in Gesundheit und Soziales EBA dauert zwei Jahre, Pflegehelfer/innen absolvieren einen Kurs von rund 120 Stunden, etwa beim Roten Kreuz. Der italienische OSS entspricht keinem Profil automatisch: es zählt der Vergleich der Ausbildungen.',
        'Das im Vertrag genannte Profil bestimmt Aufgaben und Lohnklasse. Arbeitgeber sind Pflegeheime, gemeinnützige Spitex-Dienste (SCuDo, ALVAD, ABAD und weitere), EOC-Spitäler und Privatkliniken.',
      ],
    },
    {
      title: 'Veröffentlichte Lohnskalen (CHF brutto pro Jahr, 13 Monatslöhne)',
      paragraphs: [
        `ROCA-Pflegeheime (Skala ab 2025): FaGe, Klassen 19 bis 22, von ${formatChf(ROCA.oss.min, 'de')} bis ${formatChf(ROCA.oss.max, 'de')}; Pflegeassistenz, Klasse 18, von ${formatChf(ROCA.careAssistant.min, 'de')} bis ${formatChf(ROCA.careAssistant.max, 'de')}; nicht diplomierte Pflegehilfe mit 120-Stunden-Kurs, Klassen 15 und 16, von ${formatChf(ROCA.auxiliary.min, 'de')} bis ${formatChf(ROCA.auxiliary.max, 'de')}.`,
        `Privatkliniken (Löhne 2023): FaGe auf Bettenstationen, Klasse 9A, von ${formatChf(CLINICS.oss.min, 'de')} bis ${formatChf(CLINICS.oss.max, 'de')}; Pflegeassistenz, Klasse 6A, von ${formatChf(CLINICS.careAssistant.min, 'de')} bis ${formatChf(CLINICS.careAssistant.max, 'de')}. Das EOC hat eine eigene Skala. Im ROCA liegt die erste Stufe einer FaGe fast ${formatChf(AUXILIARY_TO_OSS_GAP, 'de')} CHF pro Jahr über jener einer nicht diplomierten Pflegehilfe.`,
      ],
    },
    {
      title: 'Anerkennung durch das SRK',
      paragraphs: [
        'Das Schweizerische Rote Kreuz (SRK) prüft auch Diplome als Fachperson Gesundheit: kostenloser PreCheck (vier Wochen), dann erster Entscheid innert vier Monaten nach vollständigem Gesuch, mit B2-Sprachzertifikat. Je nach Dossier folgen Anerkennung, Ausgleichsmassnahmen oder Ablehnung. Gebühr: 930 CHF ohne und 1000 CHF mit Ausgleichsmassnahmen.',
        'Ohne Anerkennung ist eine Anstellung in einer Hilfsfunktion zu deren Lohn möglich. Vorher klären, ob und wann der Vertrag nach dem Entscheid angepasst wird.',
      ],
    },
    {
      title: 'Arbeitszeit, Ferien und Krankheit',
      paragraphs: [
        'ROCA: 40-Stunden-Woche im Sechsmonatsmittel, 4 Wochen Ferien (5 ab 40 Jahren oder ab dem 11. Dienstjahr, 6 ab 50), 6,60 CHF pro Stunde am späten Abend und frühen Morgen, 5,60 CHF an Wochenenden und Feiertagen, Zeitgutschrift für die Nacht. Bei Krankheit voller Lohn für eine vom Dienstalter abhängige Anfangszeit, danach 90% bis zum 720. Tag.',
        'Das Arbeitsgesetz verlangt Pausen von 15 Minuten ab mehr als 5½ Stunden, 30 Minuten ab 7, eine Stunde ab 9, und mindestens 11 Stunden tägliche Ruhezeit.',
      ],
    },
    {
      title: 'Nettolohn, Vorsorge und Krankenkasse',
      paragraphs: [
        `Bei ${formatChf(NET_EXAMPLES.oss.gross, 'de')} CHF brutto schätzt der Rechner (35 Jahre, ledig, keine Kinder, Tarife 2026) netto rund ${formatChf(NET_EXAMPLES.oss.within20km, 'de')} CHF für neue Grenzgänger innerhalb von 20 km, ${formatChf(NET_EXAMPLES.oss.over20km, 'de')} CHF ausserhalb (nicht vom Abkommen erfasst, also keine «neuen Grenzgänger») und ${formatChf(NET_EXAMPLES.oss.resident, 'de')} CHF mit B-Bewilligung bei 350 CHF Prämie pro Monat, ohne Miete und Lebenshaltung.`,
        `Das BVG ist mit beiden Bewilligungen ab ${formatChf(LPP_THRESHOLD.y2026, 'de')} CHF Jahreslohn beim selben Arbeitgeber 2026 (${formatChf(LPP_THRESHOLD.y2027, 'de')} CHF ab 2027) obligatorisch. Mit B besteht KVG-Pflicht: Die mittlere Erwachsenenprämie im Tessin beträgt 2027 laut BAG ${formatChf(TICINO_PREMIUM_2027, 'de')} CHF pro Monat (Mittelwert inklusive Wahlfranchisen und Versicherungsmodelle). Grenzgänger mit Wohnsitz in Italien wählen zwischen KVG und italienischem Gesundheitsdienst.`,
      ],
    },
    {
      title: 'So bewerben Sie sich',
      paragraphs: [
        'Pflegeheime, Spitex-Dienste, Spitäler und Kliniken schreiben Stellen auf ihren Websites aus, und unsere Jobbörse sammelt die offenen Inserate. In der Ausschreibung auf verlangten Abschluss, Pensum, Dienste und Gesamtarbeitsvertrag achten. Lebenslauf auf Italienisch mit datierter Erfahrung, Abschluss, Arbeitszeugnissen und Stand des SRK-Verfahrens einreichen; Lohnklasse und Stufe schriftlich erfragen.',
      ],
    },
  ],
  faqs: [
    {
      question: 'Gilt mein italienisches OSS-Zertifikat in der Schweiz?',
      answer:
        'Nicht automatisch. Das SRK vergleicht die Ausbildung nach einem kostenlosen PreCheck; möglich sind Anerkennung, Ausgleichsmassnahmen oder Ablehnung.',
    },
    {
      question: 'Wie viel verdient eine FaGe im Tessin 2026?',
      answer:
        `ROCA-Pflegeheime: ${formatChf(ROCA.oss.min, 'de')} bis ${formatChf(ROCA.oss.max, 'de')} CHF im Jahr. Privatkliniken (Klasse 9A, Löhne 2023): ${formatChf(CLINICS.oss.min, 'de')} bis ${formatChf(CLINICS.oss.max, 'de')} CHF. Nicht diplomierte Pflegehilfen ab ${formatChf(ROCA.auxiliary.min, 'de')} CHF.`,
    },
    {
      question: 'Kann ich mit G-Bewilligung in der Pflege arbeiten?',
      answer:
        'Ja, mit wöchentlicher Rückkehr nach Italien, Schweizer Vertrag und Sozialversicherungen (AHV, IV, EO, ALV, Unfall, BVG ab der Schwelle). Ab 8 Wochenstunden beim selben Arbeitgeber sind auch Nichtberufsunfälle versichert. Die wöchentliche Rückkehr ist die Bedingung der Bewilligung; für den steuerlichen Grenzgängerstatus nach dem Abkommen von 2020 ist grundsätzlich die tägliche Rückkehr nötig, mit höchstens 45 Tagen pro Jahr ohne Rückkehr aus beruflichen Gründen.',
    },
    {
      question: 'Unterschied OSS, FaBe und Pflegehelfer?',
      answer:
        'FaGe und FaBe sind dreijährige Lehren, die erste pflege-, die zweite betreuungsorientiert. Die EBA-Ausbildung dauert zwei Jahre, der Pflegehelferkurs rund 120 Stunden.',
    },
    {
      question: 'Als Pflegehelfer starten, während die Anerkennung läuft?',
      answer:
        'Ja, wenn der Arbeitgeber in dieser Funktion anstellt, zum Lohn der Funktion. Die Umstufung schriftlich festhalten: sie erfolgt nicht zwingend automatisch.',
    },
    {
      question: 'Gibt es Schichtzulagen?',
      answer:
        'Ja, in Franken statt Prozenten: nach ROCA 6,60 CHF pro Stunde von 21 bis 23 und 6 bis 7 Uhr, 5,60 CHF an Wochenenden und Feiertagen und ab 25 Nächten im Jahr 10% Zeitgutschrift zwischen 23 und 6 Uhr (darunter 25% Zuschlag).',
    },
  ],
};

const DE_HEALTHCARE_TICINO: NursingLandingCopy = {
  title: 'Gesundheitsjobs im Tessin 2026: Spitäler, Kliniken, Altersheime | Frontaliere Ticino',
  description:
    'Gesundheitsjobs im Tessin: EOC, Privatkliniken, Pflegeheime und Spitex. Gesamtarbeitsverträge, veröffentlichte Lohnskalen, Anerkennung italienischer Diplome.',
  h1: 'Gesundheitsjobs im Tessin: Hub 2026 der Spitäler und Kliniken',
  lede:
    'Wer im Tessiner Gesundheitswesen einstellt, welche Verträge gelten, was die veröffentlichten Lohnskalen vorsehen und wer italienische Diplome anerkennt.',
  updatedLabel: 'Aktualisiert',
  breadcrumbHome: 'Home',
  breadcrumbJobs: 'Tessin-Stellen',
  ctaJobs: 'Alle Tessin-Gesundheitsstellen',
  ctaSimulator: 'Nettogehalt berechnen',
  relatedLabel: 'Verwandte Ressourcen',
  faqTitle: 'Häufige Fragen',
  sections: [
    {
      title: 'Sektor-Landkarte',
      paragraphs: [
        'Die wichtigsten Arbeitgeber sind der öffentliche Spitalverbund EOC (Regionalspitäler Bellinzona und Täler, Locarno, Lugano, Mendrisio und kantonale Institute), Privatkliniken (Moncucco, Sant’Anna, Ars Medica, Hildebrand), Pflegeheime von Gemeinden, Zweckverbänden und Stiftungen (in Lugano das LIS) und gemeinnützige Spitex-Dienste (SCuDo, ALVAD, ABAD, ACD Mendrisiotto, MAGGIO, Spitex Tre Valli).',
      ],
    },
    {
      title: 'Ausgeschriebene Berufe',
      paragraphs: [
        'Pflegefachpersonen und FaGe, Assistenz- und Fachärzte, Physio-, Ergo- und Logopädie, Radiologiefachpersonen, medizinische Praxisassistenz, Hebammen und Psychologie. Dieselben Arbeitgeber suchen auch Personal für Küche, Hauswirtschaft, Verwaltung und Unterhalt.',
      ],
    },
    {
      title: 'Veröffentlichte Lohnskalen (CHF brutto pro Jahr, 13 Monatslöhne)',
      paragraphs: [
        `Privatkliniken (Löhne 2023): Pflegefachperson und Hebamme auf Bettenstationen ${formatChf(CLINICS.nurse.min, 'de')}-${formatChf(CLINICS.nurse.max, 'de')}; FaGe ${formatChf(CLINICS.oss.min, 'de')}-${formatChf(CLINICS.oss.max, 'de')}; Physiotherapie und Radiologiefachperson ${formatChf(CLINICS.therapist.min, 'de')}-${formatChf(CLINICS.therapist.max, 'de')}.`,
        `ROCA-Pflegeheime (Skala ab 2025): Pflegefachperson ${formatChf(ROCA.nurse.min, 'de')}-${formatChf(ROCA.nurse.max, 'de')}; FaGe ${formatChf(ROCA.oss.min, 'de')}-${formatChf(ROCA.oss.max, 'de')}; Physiotherapie ${formatChf(ROCA.physio.min, 'de')}-${formatChf(ROCA.physio.max, 'de')}. Für die Ärzteschaft und das EOC gelten eigene Verträge und Skalen.`,
      ],
    },
    {
      title: 'Geltende Verträge',
      paragraphs: [
        'Personalreglement des EOC (ROC), erneuert für 2026-2029; eigene Verträge für Assistenz- und Oberärzte (46-Stunden-Woche seit 2025); GAV der privaten Spitalinstitute; ROCA für angeschlossene Pflegeheime. Das Arbeitsgesetz regelt Pausen, Ruhezeit und Höchstarbeitszeit.',
      ],
    },
    {
      title: 'Stellen und Bewerbung',
      paragraphs: [
        'EOC, Kliniken, Pflegeheime und Spitex-Dienste schreiben Stellen auf ihren Websites und in öffentlichen Wettbewerben aus. Fristen und Unterlagen unterscheiden sich von Ausschreibung zu Ausschreibung, deshalb jede vollständig lesen. Auch mit G-Bewilligung kann man sich bewerben, sofern die Ausschreibung nichts anderes verlangt.',
      ],
    },
    {
      title: 'Wer italienische Diplome anerkennt',
      paragraphs: [
        'Pflege, Hebammen, Physiotherapie, Ergotherapie, Ernährungsberatung, Radiologie und Fachperson Gesundheit: Schweizerisches Rotes Kreuz. Ärzte, Zahnärzte, Apotheker: Medizinalberufekommission (MEBEKO) des BAG.',
        'Logopädie: Konferenz der kantonalen Erziehungsdirektoren. Psychologie und Psychotherapie: Psychologieberufekommission (PsyKo). Zuständige Stelle auf recognition.swiss prüfen.',
      ],
    },
    {
      title: 'Vor der Zusage',
      paragraphs: [
        'Anerkennung früh starten, denn reglementierte Berufe dürfen ohne sie nicht ausgeübt werden. Netto nach Steuern in beiden Ländern, Wahl zwischen KVG und italienischem Gesundheitsdienst, Miete bei einem Umzug, Dienstplan und Grenzzeiten in Chiasso, Stabio-Gaggiolo und Ponte Tresa vergleichen.',
        `Die berufliche Vorsorge (BVG) ist ab einem Jahreslohn beim selben Arbeitgeber über ${formatChf(LPP_THRESHOLD.y2026, 'de')} CHF im Jahr 2026 (${formatChf(LPP_THRESHOLD.y2027, 'de')} CHF ab 2027) obligatorisch, mit G- wie mit B-Bewilligung.`,
      ],
    },
  ],
  faqs: [
    {
      question: 'Wer ist der grösste Gesundheitsarbeitgeber im Tessin?',
      answer:
        'Das Ente Ospedaliero Cantonale (EOC), das öffentliche Spitalnetz mit Standorten in Bellinzona und den Tälern, Locarno, Lugano und Mendrisio.',
    },
    {
      question: 'Als italienischer Arzt im Tessin arbeiten?',
      answer:
        'Ja, nach Anerkennung des Diploms durch die MEBEKO; für die Tätigkeit in eigener Verantwortung braucht es zusätzlich die kantonale Bewilligung.',
    },
    {
      question: 'Zahlen Privatkliniken mehr als das EOC?',
      answer:
        'Allgemein lässt sich das nicht sagen: jeder Vertrag hat eigene Klassen und Stufen. Angebotene Klasse, angerechnete Erfahrung, Zulagen und Ferien vergleichen.',
    },
    {
      question: 'Was braucht es neben dem Diplom?',
      answer:
        'Für reglementierte Berufe die Schweizer Anerkennung und beim SRK ein B2-Zertifikat in Italienisch, Deutsch oder Französisch.',
    },
    {
      question: 'Brauche ich Deutsch oder Französisch?',
      answer:
        'Nein, im Tessin ist Italienisch die Arbeitssprache.',
    },
    {
      question: 'Als Grenzgänger in einer Tessiner Gesundheitseinrichtung arbeiten?',
      answer:
        'Ja mit G-Bewilligung und wöchentlicher Rückkehr nach Italien. Das Gesuch läuft über den Arbeitgeber und das kantonale Migrationsamt. Die wöchentliche Rückkehr ist die Bedingung der Bewilligung; für den steuerlichen Grenzgängerstatus nach dem Abkommen von 2020 ist grundsätzlich die tägliche Rückkehr nötig, mit höchstens 45 Tagen pro Jahr ohne Rückkehr aus beruflichen Gründen.',
    },
  ],
};

// ─────────────────────────────────────────────────────────────────
// FR — condensed
// ─────────────────────────────────────────────────────────────────

const FR_NURSES: NursingLandingCopy = {
  title: 'Emplois infirmiers en Suisse 2026: salaire, CCT, permis | Frontaliere Ticino',
  description:
    'Guide pour infirmiers frontaliers: conventions collectives du Tessin, salaires des grilles publiées, reconnaissance CRS du diplôme italien, permis G et B.',
  h1: 'Emplois infirmiers en Suisse: guide frontalier 2026',
  lede:
    'Au Tessin les infirmiers travaillent dans les hôpitaux publics de l’EOC, les cliniques privées, les EMS et les soins à domicile. Ce guide présente les conventions collectives, les grilles salariales publiées, la reconnaissance du diplôme italien par la Croix-Rouge suisse et les différences entre permis G et B.',
  updatedLabel: 'Mis à jour',
  breadcrumbHome: 'Accueil',
  breadcrumbJobs: 'Emplois Tessin',
  ctaJobs: 'Voir les postes infirmiers au Tessin',
  ctaSimulator: 'Calculer votre salaire net',
  relatedLabel: 'Ressources liées',
  faqTitle: 'Questions fréquentes',
  sections: [
    {
      title: 'Un besoin de personnel infirmier en hausse',
      paragraphs: [
        'L’Observatoire suisse de la santé (Obsan) estime, dans son rapport de 2026, que les institutions de santé devraient engager chaque année entre 4\u00A0400 et 6\u00A0000 infirmiers jusqu’en 2034, et que la formation suisse ne suffira pas à elle seule.',
        'Les employeurs tessinois engagent donc aussi des titulaires d’un diplôme italien. La langue de travail est l’italien et les titulaires d’un permis G ont les mêmes conditions contractuelles que les résidents.',
      ],
    },
    {
      title: 'Quelle convention collective s’applique',
      paragraphs: [
        'Les hôpitaux publics appliquent le règlement du personnel de l’EOC (ROC), renouvelé pour 2026-2029 avec des indemnités de nuit et de fête renforcées. Les cliniques privées appliquent la convention des établissements hospitaliers privés du Tessin, les EMS adhérents la convention ROCA.',
        'La ROCA et la convention des cliniques prévoient 40 heures par semaine, un 13e salaire et 4 semaines de vacances, 5 dès 40 ans (ou après quelques années de service) et 6 dès 50 ans. Les services du soir, de nuit et de fête donnent droit à des indemnités horaires en francs; entre 23 h et 6 h s’ajoute en règle générale une compensation en temps de 10%.',
      ],
    },
    {
      title: 'Grilles salariales publiées (CHF brut par an, 13 salaires)',
      paragraphs: [
        `EMS (ROCA, grille valable dès 2025): infirmier en soins généraux, classes 23 à 25, de ${formatChf(ROCA.nurse.min, 'fr')} à ${formatChf(ROCA.nurse.max, 'fr')}. Cliniques privées (grille de la convention, salaires 2023): infirmier ES ou HES dans les services de soins, classe 12A, de ${formatChf(CLINICS.nurse.min, 'fr')} à ${formatChf(CLINICS.nurse.max, 'fr')}.`,
        `En EMS ROCA, un diplôme étranger en attente de reconnaissance est classé en classe 21, dès ${formatChf(ROCA.pendingNurse.min, 'fr')} CHF. L’EOC applique sa propre grille. L’infirmier responsable d’un secteur de soins atteint, dans les classes 27 à 29, de ${formatChf(ROCA.wardLead.min, 'fr')} à ${formatChf(ROCA.wardLead.max, 'fr')} CHF.`,
      ],
    },
    {
      title: 'Reconnaissance par la Croix-Rouge suisse',
      paragraphs: [
        'La profession infirmière est réglementée; la Croix-Rouge suisse (CRS) reconnaît les diplômes étrangers sur mandat de la Confédération. On commence par le PreCheck en ligne, obligatoire et gratuit (réponse en quatre semaines), puis la demande avec une attestation de bonne réputation professionnelle de moins de trois mois et un certificat B2 en italien, allemand ou français. La première décision suit dans les quatre mois après un dossier complet et payé.',
        'L’émolument est de 550 CHF si le diplôme figure à l’annexe V de la directive 2005/36/CE, sinon 930 CHF sans mesures de compensation et 1\u00A0000 CHF avec. L’inscription au registre des professions de la santé peut ajouter 130 CHF.',
      ],
    },
    {
      title: 'Permis G ou B?',
      paragraphs: [
        'Avec le permis G on reste domicilié en Italie et l’on rentre au moins une fois par semaine. La Suisse prélève l’impôt à la source. Le nouveau frontalier au sens de l’accord fiscal du 23 décembre 2020, appliqué dès 2024, qui habite à moins de 20 km de la frontière déclare aussi le revenu en Italie et impute l’impôt suisse; au régime transitoire, l’impôt n’est payé qu’en Suisse. La personne habitant à plus de 20 km de la frontière est hors de l’accord et n’est pas un «nouveau frontalier»: son revenu se déclare aussi en Italie, avec imputation de l’impôt suisse. Le retour hebdomadaire est la condition du permis; le statut fiscal de frontalier selon l’accord de 2020 suppose en principe un retour quotidien, avec au maximum 45 jours par an sans retour pour des raisons professionnelles.',
        `La prévoyance professionnelle (LPP) ne dépend pas du permis: elle est obligatoire au-delà d’un salaire annuel chez le même employeur de ${formatChf(LPP_THRESHOLD.y2026, 'fr')} CHF en 2026 (${formatChf(LPP_THRESHOLD.y2027, 'fr')} CHF dès 2027), avec G comme avec B. Pour l’assurance-maladie, en revanche: LAMal obligatoire avec le permis B; le frontalier G domicilié en Italie choisit dans les trois mois entre LAMal et service de santé italien.`,
        `Pour ${formatChf(NET_EXAMPLES.nurse.gross, 'fr')} CHF bruts, le calculateur du site (35 ans, célibataire, sans enfant, barèmes 2026) estime un net annuel d’environ ${formatChf(NET_EXAMPLES.nurse.within20km, 'fr')} CHF pour un nouveau frontalier à moins de 20 km, ${formatChf(NET_EXAMPLES.nurse.over20km, 'fr')} CHF au-delà (hors accord) et ${formatChf(NET_EXAMPLES.nurse.resident, 'fr')} CHF avec un permis B et 350 CHF de prime-maladie par mois, avant loyer et coût de la vie.`,
      ],
    },
    {
      title: 'Où et comment postuler',
      paragraphs: [
        'L’EOC exploite les hôpitaux régionaux de Bellinzone et vallées, Locarno, Lugano et Mendrisio et publie les postes sur eoc.ch. Cliniques privées: Clinica Luganese Moncucco, Clinica Sant’Anna à Sorengo, Ars Medica à Gravesano, Clinica Hildebrand à Brissago. Les EMS (à Lugano ceux du LIS) et les services à domicile comme SCuDo, ALVAD et ABAD recrutent aussi. Préparez un CV en italien avec diplômes, certificats de travail et état du dossier CRS, et demandez par écrit la classe et l’échelon.',
      ],
    },
  ],
  faqs: [
    {
      question: 'Puis-je travailler comme infirmier italien en Suisse?',
      answer:
        'Oui, après reconnaissance par la CRS: PreCheck en quatre semaines, première décision dans les quatre mois après un dossier complet. Des mesures de compensation allongent la procédure.',
    },
    {
      question: 'Quel salaire infirmier au Tessin en 2026?',
      answer:
        `Grilles publiées avec 13e salaire: EMS ROCA de ${formatChf(ROCA.nurse.min, 'fr')} à ${formatChf(ROCA.nurse.max, 'fr')} CHF, cliniques privées (classe 12A, salaires 2023) de ${formatChf(CLINICS.nurse.min, 'fr')} à ${formatChf(CLINICS.nurse.max, 'fr')} CHF. L’EOC a sa propre grille.`,
    },
    {
      question: 'Permis G ou B pour infirmier?',
      answer:
        'Cela dépend du projet de vie. À brut égal, le calculateur estime un net plus élevé pour un résident, avant loyer et coût de la vie. La prévoyance professionnelle est la même.',
    },
    {
      question: 'Le 2e pilier vaut-il avec un permis G?',
      answer:
        `Oui. La LPP est obligatoire pour tout salarié dont le salaire annuel chez le même employeur dépasse le seuil d’entrée (${formatChf(LPP_THRESHOLD.y2026, 'fr')} CHF en 2026, ${formatChf(LPP_THRESHOLD.y2027, 'fr')} CHF dès 2027), frontaliers compris.`,
    },
    {
      question: 'Dois-je parler allemand ou français?',
      answer:
        'Pas au Tessin: la langue de travail est l’italien et la CRS accepte un certificat B2 d’italien.',
    },
    {
      question: 'Comment postuler chez EOC?',
      answer:
        'Sur eoc.ch, pour un poste publié, avec les documents demandés, dont les diplômes et la reconnaissance ou la preuve que la procédure est en cours.',
    },
    {
      question: 'Majorations pour les gardes?',
      answer:
        'Oui. La ROCA verse 6,60 CHF l’heure de 21 h à 23 h et de 6 h à 7 h, 5,60 CHF les week-ends et jours fériés et, entre 23 h et 6 h, une compensation en temps de 10% (supplément de salaire de 25% jusqu’à 24 nuits par an).',
    },
    {
      question: 'Combien coûte la reconnaissance CRS?',
      answer:
        '550 CHF pour un diplôme infirmier relevant de la directive 2005/36/CE, sinon 930 CHF sans ou 1\u00A0000 CHF avec mesures de compensation, plus éventuellement 130 CHF pour le registre.',
    },
  ],
};

const FR_OSS: NursingLandingCopy = {
  title: 'Emplois aide-soignant en Suisse 2026: guide ASSC | Frontaliere Ticino',
  description:
    'Guide frontalier pour les postes d’aide-soignant (ASSC / OSS) au Tessin: grilles salariales publiées, reconnaissance CRS du diplôme italien, horaires et employeurs.',
  h1: 'Emplois aide-soignant en Suisse: guide 2026',
  lede:
    'Au Tessin les aides-soignants travaillent en EMS, à l’hôpital, en clinique et dans les soins à domicile. Quel profil suisse correspond à votre formation, ce que prévoient les grilles salariales et comment se passe la reconnaissance.',
  updatedLabel: 'Mis à jour',
  breadcrumbHome: 'Accueil',
  breadcrumbJobs: 'Emplois Tessin',
  ctaJobs: 'Postes en EMS',
  ctaSimulator: 'Calculer votre salaire net',
  relatedLabel: 'Ressources liées',
  faqTitle: 'Questions fréquentes',
  sections: [
    {
      title: 'Les profils suisses proches de l’OSS italien',
      paragraphs: [
        'L’assistant en soins et santé communautaire CFC (ASSC) et l’assistant socio-éducatif CFC se forment par un apprentissage de trois ans; l’aide en soins et accompagnement AFP en deux ans; l’auxiliaire de santé suit un cours d’environ 120 heures, comme celui de la Croix-Rouge. L’OSS italien ne correspond automatiquement à aucun d’eux: la comparaison des formations décide.',
        'Le profil inscrit au contrat fixe les tâches et la classe salariale. Employeurs: EMS, services à domicile d’intérêt public (SCuDo, ALVAD, ABAD et d’autres), hôpitaux de l’EOC et cliniques privées.',
      ],
    },
    {
      title: 'Grilles salariales publiées (CHF brut par an, 13 salaires)',
      paragraphs: [
        `EMS ROCA (grille valable dès 2025): ASSC, classes 19 à 22, de ${formatChf(ROCA.oss.min, 'fr')} à ${formatChf(ROCA.oss.max, 'fr')}; aide en soins, classe 18, de ${formatChf(ROCA.careAssistant.min, 'fr')} à ${formatChf(ROCA.careAssistant.max, 'fr')}; auxiliaire non diplômé avec cours de 120 heures, classes 15 et 16, de ${formatChf(ROCA.auxiliary.min, 'fr')} à ${formatChf(ROCA.auxiliary.max, 'fr')}.`,
        `Cliniques privées (salaires 2023): ASSC dans les services de soins, classe 9A, de ${formatChf(CLINICS.oss.min, 'fr')} à ${formatChf(CLINICS.oss.max, 'fr')}; aide en soins, classe 6A, de ${formatChf(CLINICS.careAssistant.min, 'fr')} à ${formatChf(CLINICS.careAssistant.max, 'fr')}. L’EOC a sa propre grille. Selon la ROCA, le premier échelon d’un ASSC dépasse de près de ${formatChf(AUXILIARY_TO_OSS_GAP, 'fr')} CHF par an celui d’un auxiliaire non diplômé.`,
      ],
    },
    {
      title: 'Reconnaissance par la Croix-Rouge suisse',
      paragraphs: [
        'La Croix-Rouge suisse (CRS) examine aussi les diplômes d’assistant en soins: PreCheck gratuit (quatre semaines), puis première décision dans les quatre mois après un dossier complet, avec un certificat de langue B2. Selon le dossier: reconnaissance, mesures de compensation ou refus. Émolument: 930 CHF sans mesures et 1\u00A0000 CHF avec.',
        'Sans reconnaissance, un engagement dans une fonction d’auxiliaire, au salaire de cette fonction, reste possible. Demandez si et quand le contrat sera adapté après la décision.',
      ],
    },
    {
      title: 'Horaires, vacances et maladie',
      paragraphs: [
        'ROCA: 40 heures par semaine en moyenne sur six mois, 4 semaines de vacances (5 dès 40 ans ou dès la onzième année de service, 6 dès 50 ans), 6,60 CHF l’heure en soirée et tôt le matin, 5,60 CHF les week-ends et jours fériés, compensation en temps pour la nuit. En cas de maladie, salaire entier pendant une période initiale selon l’ancienneté, puis 90% jusqu’au 720e jour.',
        'La loi sur le travail impose des pauses de 15 minutes au-delà de 5 heures et demie, 30 minutes au-delà de 7, une heure au-delà de 9, et au moins 11 heures de repos quotidien.',
      ],
    },
    {
      title: 'Salaire net, prévoyance et assurance-maladie',
      paragraphs: [
        `Pour ${formatChf(NET_EXAMPLES.oss.gross, 'fr')} CHF bruts, le calculateur (35 ans, célibataire, sans enfant, barèmes 2026) estime environ ${formatChf(NET_EXAMPLES.oss.within20km, 'fr')} CHF nets par an pour un nouveau frontalier à moins de 20 km, ${formatChf(NET_EXAMPLES.oss.over20km, 'fr')} CHF au-delà (hors accord, donc pas un «nouveau frontalier») et ${formatChf(NET_EXAMPLES.oss.resident, 'fr')} CHF avec un permis B et 350 CHF de prime par mois, avant loyer et coût de la vie.`,
        `La LPP est obligatoire avec les deux permis au-delà de ${formatChf(LPP_THRESHOLD.y2026, 'fr')} CHF de salaire annuel chez le même employeur en 2026 (${formatChf(LPP_THRESHOLD.y2027, 'fr')} CHF dès 2027). Avec le permis B la LAMal est obligatoire: la prime moyenne adulte au Tessin est de ${formatChf(TICINO_PREMIUM_2027, 'fr')} CHF par mois en 2027 selon l’OFSP (moyenne qui comprend déjà les franchises à option et les modèles). Le frontalier domicilié en Italie choisit entre LAMal et service de santé italien.`,
      ],
    },
    {
      title: 'Comment postuler',
      paragraphs: [
        'EMS, services à domicile, hôpitaux et cliniques publient les postes sur leurs sites, et notre job board rassemble les annonces ouvertes. Vérifiez dans l’annonce le diplôme demandé, le taux d’activité, les horaires et la convention. Envoyez un CV en italien avec expériences datées, diplôme, certificats de travail et état du dossier CRS, et demandez par écrit la classe et l’échelon.',
      ],
    },
  ],
  faqs: [
    {
      question: 'Mon certificat OSS italien est-il valable en Suisse?',
      answer:
        'Pas automatiquement. La CRS compare la formation après un PreCheck gratuit; résultat possible: reconnaissance, mesures de compensation ou refus.',
    },
    {
      question: 'Quel salaire ASSC au Tessin en 2026?',
      answer:
        `EMS ROCA: de ${formatChf(ROCA.oss.min, 'fr')} à ${formatChf(ROCA.oss.max, 'fr')} CHF par an. Cliniques privées (classe 9A, salaires 2023): de ${formatChf(CLINICS.oss.min, 'fr')} à ${formatChf(CLINICS.oss.max, 'fr')} CHF. Auxiliaire non diplômé dès ${formatChf(ROCA.auxiliary.min, 'fr')} CHF.`,
    },
    {
      question: 'ASSC avec permis G possible?',
      answer:
        'Oui, avec retour au moins hebdomadaire en Italie, contrat et assurances sociales suisses (AVS, AI, APG, chômage, accidents, LPP au-dessus du seuil). Dès 8 heures par semaine chez le même employeur, les accidents non professionnels sont aussi assurés. Le retour hebdomadaire est la condition du permis; le statut fiscal de frontalier selon l’accord de 2020 suppose en principe un retour quotidien, avec au maximum 45 jours par an sans retour pour des raisons professionnelles.',
    },
    {
      question: 'Quelle différence entre ASSC, ASE et auxiliaire?',
      answer:
        'ASSC et ASE sont des apprentissages de trois ans, le premier tourné vers les soins, le second vers l’accompagnement. La formation AFP dure deux ans, le cours d’auxiliaire environ 120 heures.',
    },
    {
      question: 'Commencer comme auxiliaire en attendant la reconnaissance?',
      answer:
        'Oui, si l’employeur engage dans cette fonction, au salaire d’auxiliaire. Faites écrire les conditions du reclassement: il n’est pas forcément automatique.',
    },
    {
      question: 'Les services de nuit sont-ils indemnisés?',
      answer:
        'Oui, en francs et non en pourcentage: selon la ROCA 6,60 CHF l’heure de 21 h à 23 h et de 6 h à 7 h, 5,60 CHF les week-ends et jours fériés, et 10% en temps entre 23 h et 6 h dès 25 nuits par an (en dessous, supplément de 25%).',
    },
  ],
};

const FR_HEALTHCARE_TICINO: NursingLandingCopy = {
  title: 'Emplois santé au Tessin 2026: hôpitaux, cliniques, EMS | Frontaliere Ticino',
  description:
    'Emplois de santé au Tessin: EOC, cliniques privées, EMS et soins à domicile. Conventions collectives, grilles salariales publiées, reconnaissance des diplômes italiens.',
  h1: 'Emplois santé au Tessin: hub 2026 des hôpitaux et cliniques',
  lede:
    'Qui recrute dans la santé au Tessin, quelles conventions s’appliquent, ce que prévoient les grilles salariales publiées et qui reconnaît les diplômes italiens.',
  updatedLabel: 'Mis à jour',
  breadcrumbHome: 'Accueil',
  breadcrumbJobs: 'Emplois Tessin',
  ctaJobs: 'Toutes les offres santé Tessin',
  ctaSimulator: 'Calculer votre salaire net',
  relatedLabel: 'Ressources liées',
  faqTitle: 'Questions fréquentes',
  sections: [
    {
      title: 'Carte du secteur',
      paragraphs: [
        'Les principaux employeurs sont le réseau hospitalier public EOC (hôpitaux régionaux de Bellinzone et vallées, Locarno, Lugano, Mendrisio et instituts cantonaux), les cliniques privées (Moncucco, Sant’Anna, Ars Medica, Hildebrand), les EMS de communes, consortiums et fondations (à Lugano le LIS) et les services à domicile d’intérêt public (SCuDo, ALVAD, ABAD, ACD Mendrisiotto, MAGGIO, Spitex Tre Valli).',
      ],
    },
    {
      title: 'Métiers recherchés',
      paragraphs: [
        'Infirmiers et ASSC, médecins assistants et spécialistes, physiothérapeutes, ergothérapeutes, logopédistes, techniciens en radiologie, assistants médicaux, sages-femmes et psychologues. Les mêmes employeurs recrutent aussi en cuisine, intendance, administration et maintenance.',
      ],
    },
    {
      title: 'Grilles salariales publiées (CHF brut par an, 13 salaires)',
      paragraphs: [
        `Cliniques privées (salaires 2023): infirmier et sage-femme dans les services de soins ${formatChf(CLINICS.nurse.min, 'fr')}-${formatChf(CLINICS.nurse.max, 'fr')}; ASSC ${formatChf(CLINICS.oss.min, 'fr')}-${formatChf(CLINICS.oss.max, 'fr')}; physiothérapeute et technicien en radiologie ${formatChf(CLINICS.therapist.min, 'fr')}-${formatChf(CLINICS.therapist.max, 'fr')}.`,
        `EMS ROCA (grille valable dès 2025): infirmier ${formatChf(ROCA.nurse.min, 'fr')}-${formatChf(ROCA.nurse.max, 'fr')}; ASSC ${formatChf(ROCA.oss.min, 'fr')}-${formatChf(ROCA.oss.max, 'fr')}; physiothérapeute ${formatChf(ROCA.physio.min, 'fr')}-${formatChf(ROCA.physio.max, 'fr')}. Les médecins et le personnel de l’EOC ont leurs propres contrats et grilles.`,
      ],
    },
    {
      title: 'Conventions en vigueur',
      paragraphs: [
        'Règlement du personnel de l’EOC (ROC), renouvelé pour 2026-2029; contrats distincts pour les médecins assistants et chefs de clinique (semaine de 46 heures depuis 2025); convention des établissements hospitaliers privés; ROCA pour les EMS adhérents. La loi sur le travail fixe pauses, repos et durée maximale.',
      ],
    },
    {
      title: 'Postes et candidatures',
      paragraphs: [
        'L’EOC, les cliniques, les EMS et les services à domicile publient les postes sur leurs sites et par avis de concours. Délais et documents changent d’un avis à l’autre: lisez chacun jusqu’au bout. Les titulaires d’un permis G peuvent postuler, sauf indication contraire de l’avis.',
      ],
    },
    {
      title: 'Qui reconnaît les diplômes italiens',
      paragraphs: [
        'Infirmiers, sages-femmes, physiothérapeutes, ergothérapeutes, diététiciens, techniciens en radiologie et assistants en soins: Croix-Rouge suisse. Médecins, dentistes, pharmaciens: Commission des professions médicales (MEBEKO) de l’OFSP.',
        'Logopédistes: Conférence des directeurs cantonaux de l’instruction publique. Psychologues et psychothérapeutes: Commission des professions de la psychologie (PsyCo). Vérifiez l’autorité compétente sur recognition.swiss.',
      ],
    },
    {
      title: 'Avant d’accepter',
      paragraphs: [
        'Lancez tôt la reconnaissance: sans elle, les professions réglementées ne peuvent être exercées. Comparez le net après impôts dans les deux pays, le choix entre LAMal et service de santé italien, le loyer en cas de déménagement, les horaires et le passage des frontières à Chiasso, Stabio-Gaggiolo et Ponte Tresa.',
        `La prévoyance professionnelle (LPP) est obligatoire au-delà d’un salaire annuel chez le même employeur de ${formatChf(LPP_THRESHOLD.y2026, 'fr')} CHF en 2026 (${formatChf(LPP_THRESHOLD.y2027, 'fr')} CHF dès 2027), avec un permis G comme avec un permis B.`,
      ],
    },
  ],
  faqs: [
    {
      question: 'Quel est le plus grand employeur santé du Tessin?',
      answer:
        'L’Ente Ospedaliero Cantonale (EOC), réseau des hôpitaux publics avec des sites à Bellinzone et dans les vallées, Locarno, Lugano et Mendrisio.',
    },
    {
      question: 'Puis-je travailler comme médecin italien au Tessin?',
      answer:
        'Oui, après reconnaissance du diplôme par la MEBEKO; pour exercer sous sa propre responsabilité il faut aussi l’autorisation cantonale.',
    },
    {
      question: 'Les cliniques privées paient-elles plus que l’EOC?',
      answer:
        'On ne peut pas le dire en général: chaque convention a ses classes et échelons. Comparez la classe proposée, l’expérience retenue, les indemnités et les vacances.',
    },
    {
      question: 'Que faut-il en plus du diplôme?',
      answer:
        'La reconnaissance suisse pour les professions réglementées et, pour la CRS, un certificat B2 en italien, allemand ou français.',
    },
    {
      question: 'Dois-je parler allemand ou français?',
      answer:
        'Non, au Tessin la langue de travail est l’italien.',
    },
    {
      question: 'Travailler comme frontalier dans une structure de santé du Tessin?',
      answer:
        'Oui avec le permis G, avec retour au moins hebdomadaire en Italie. La demande passe par l’employeur et l’office cantonal des migrations. Le retour hebdomadaire est la condition du permis; le statut fiscal de frontalier selon l’accord de 2020 suppose en principe un retour quotidien, avec au maximum 45 jours par an sans retour pour des raisons professionnelles.',
    },
  ],
};

// ─────────────────────────────────────────────────────────────────
// Export matrix
// ─────────────────────────────────────────────────────────────────

export const NURSING_LANDING_COPY: Record<
  NursingLocale,
  Record<NursingLandingId, NursingLandingCopy>
> = {
  it: {
    nurses: IT_NURSES,
    oss: IT_OSS,
    'healthcare-ticino': IT_HEALTHCARE_TICINO,
  },
  en: {
    nurses: EN_NURSES,
    oss: EN_OSS,
    'healthcare-ticino': EN_HEALTHCARE_TICINO,
  },
  de: {
    nurses: DE_NURSES,
    oss: DE_OSS,
    'healthcare-ticino': DE_HEALTHCARE_TICINO,
  },
  fr: {
    nurses: FR_NURSES,
    oss: FR_OSS,
    'healthcare-ticino': FR_HEALTHCARE_TICINO,
  },
};
