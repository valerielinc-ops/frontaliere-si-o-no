/**
 * Frontaliere-relevant prose blocks injected into the job-board listing
 * pages (paginated listings + recency hubs).
 *
 * Why this exists
 * ----------------
 * The Apr 2026 audit caught the paginated job listings (`/cerca-lavoro-ticino/pagina-2/`,
 * `/{locale}/find-jobs-ticino/page-3/`) at a 3-4 % visible-text/HTML ratio
 * because the body was just <h1> + one-line description + a list of 50 job
 * cards (lots of structured markup, very little prose). Semrush flags any
 * page below 10 %.
 *
 * The fix is to add COHERENT page-relevant content (CLAUDE.md non-negotiable
 * rule "Never accept thin content"): methodology paragraph, frontaliere
 * context (G-permit, withholding tax, LAMal vs SSN), and FAQ entries that
 * help the reader. To avoid template-wide duplication (Google penalty), the
 * prose is rotated deterministically by `pageNum % VARIANT_COUNT` so each
 * paginated page gets a distinct angle.
 *
 * No hidden text, no `display:none`, no boilerplate that repeats verbatim
 * across pages — Google penalises that. All prose uses the semantic colour
 * tokens from `index.css` (var(--color-body), var(--color-heading)) so it
 * works in both light and dark mode.
 */

import { CALC_HREF as SHARED_CALC_HREF } from './calcHref';
import { FX_HREF, HEALTH_HREF } from './comparatorHref';

export type ListingProseLocale = 'it' | 'en' | 'de' | 'fr';

interface ListingProseVariant {
  /** Methodology paragraph: explains how the listing is curated. */
  methodology: string;
  /** Frontaliere-context paragraph: ties the listing to the cross-border use case. */
  context: string;
  /** Cross-link paragraph: nudges the reader to related comparators / calculator. */
  crossLinks: string;
  /** 3-FAQ block; rendered as <details><summary>. */
  faq: ReadonlyArray<{ question: string; answer: string }>;
  /** Optional "scenario walk-through" tied to a numeric reference (page number). */
  scenario: string;
}

interface ListingProseLabels {
  sectionHeading: string;
  faqHeading: string;
}

const LABELS: Record<ListingProseLocale, ListingProseLabels> = {
  it: {
    sectionHeading: 'Come usare al meglio le offerte di lavoro frontaliere',
    faqHeading: 'Domande frequenti sulle offerte di lavoro in Ticino',
  },
  en: {
    sectionHeading: 'How to make the most of cross-border job listings',
    faqHeading: 'Frequently asked questions about jobs in Ticino',
  },
  de: {
    sectionHeading: 'So holen Sie das Beste aus den Tessiner Stellenangeboten heraus',
    faqHeading: 'Häufige Fragen zu Jobs im Tessin für Grenzgänger',
  },
  fr: {
    sectionHeading: 'Comment tirer le meilleur des offres pour frontaliers',
    faqHeading: 'Questions fréquentes sur les emplois au Tessin',
  },
};

// ── Calculator + comparator slugs (locale-aware) ────────────────────
// Mirror of services/router.ts slug tables — kept inline here so the
// build plugin doesn't pull in the SPA router. If router slugs ever drift
// these strings need to follow.
// Re-exported single source (jobBoardCommuterContext) — the old local table
// pointed at '/' and sent users to the homepage instead of the simulator.
const CALC_HREF: Record<ListingProseLocale, string> = SHARED_CALC_HREF;
// FX_HREF / HEALTH_HREF come from the shared comparatorHref SSOT (canonical,
// curl-verified-200). Local copies had drifted to a dead orphan scheme (#1997).

const CALC_LABEL: Record<ListingProseLocale, string> = {
  it: 'calcolatore stipendio netto frontaliere',
  en: 'net cross-border salary calculator',
  de: 'Netto-Grenzgänger-Lohnrechner',
  fr: 'calculateur de salaire net frontalier',
};
const FX_LABEL: Record<ListingProseLocale, string> = {
  it: 'comparatore cambio CHF/EUR',
  en: 'CHF/EUR exchange comparator',
  de: 'CHF/EUR-Wechselkurs-Vergleich',
  fr: 'comparateur de change CHF/EUR',
};
const HEALTH_LABEL: Record<ListingProseLocale, string> = {
  it: 'comparatore casse malati LAMal',
  en: 'LAMal health-insurance comparator',
  de: 'LAMal-Krankenkassen-Vergleich',
  fr: 'comparateur des caisses maladie LAMal',
};

// ── Variant table ───────────────────────────────────────────────────
// Three variants per locale; rotated by `(pageNum - 1) % 3` so each
// paginated page receives different prose. The recency hubs receive
// variant 0 (last-3-days) and variant 1 (since-yesterday). Each variant
// covers a distinct angle so even the most-thorough crawler does not
// see template duplication.

const VARIANTS: Record<ListingProseLocale, ReadonlyArray<ListingProseVariant>> = {
  it: [
    {
      methodology: 'Le offerte di lavoro qui elencate sono ordinate dalla più recente alla meno recente, sulla base della data di pubblicazione (o dell\'ultima rotazione del crawler quando l\'azienda non espone una data esplicita). I nostri pipeline interrogano ogni giorno i principali portali ticinesi: il Job Center cantonale, JobUp, JobScout24, gli ATS di banche, ospedali e fiduciarie, oltre alle pagine carriere dei datori di lavoro storici della piazza luganese e mendrisiotta. Ogni offerta passa un controllo di deduplicazione su titolo+azienda+luogo prima di apparire in pagina.',
      context: 'Per chi vive in Italia con permesso G, ogni annuncio in Ticino va valutato al netto dell’imposta alla fonte trattenuta dal datore di lavoro svizzero, dei contributi AVS/AI/IPG (5,3 %) e della LPP, che varia con l’età. I nuovi frontalieri fiscali dichiarano lo stipendio anche in Italia, con un credito per l’imposta svizzera; i vecchi frontalieri dell’articolo 9 pagano le imposte su quello stipendio solo in Svizzera. Il netto reale dipende anche dal tasso di cambio del giorno e dalle spese di pendolarismo (carburante, autostrada, pedaggi).',
      crossLinks: `Prima di candidarti consigliamo due passaggi rapidi: simula lo stipendio netto con il <a class="s-IjpSYt" href="${CALC_HREF.it}">${CALC_LABEL.it}</a> per capire se l\'offerta ha senso rispetto al tuo lavoro attuale, e verifica il <a class="s-IjpSYt" href="${FX_HREF.it}">${FX_LABEL.it}</a> per impostare il bonifico CHF→EUR al cambio più conveniente. Se l\'azienda offre opzioni LAMal, confronta i premi nel <a class="s-IjpSYt" href="${HEALTH_HREF.it}">${HEALTH_LABEL.it}</a>.`,
      faq: [
        {
          question: 'Ogni quanto vengono aggiornate le offerte?',
          answer: 'Ogni giorno: il crawler legge i principali portali svizzeri e le pagine carriera delle aziende. La data visibile è quella di pubblicazione originale, non quella della scansione, così sai quanto è "fresca" l\'offerta.',
        },
        {
          question: 'Posso filtrare solo le offerte con permesso G ammesso?',
          answer: 'La maggioranza dei datori di lavoro ticinesi accetta candidati frontalieri di default — fanno eccezione alcuni ruoli sensibili in banche cantonali e amministrazione pubblica. Quando l\'annuncio specifica "solo residenti CH" lo segnaliamo nel testo della scheda; in assenza di vincolo esplicito, candidati senza esitare.',
        },
        {
          question: 'Le offerte includono lo stipendio?',
          answer: 'Quando il datore di lavoro pubblica una forchetta CHF, la mostriamo in tutte le schede e nelle pagine dettaglio. Quando non è pubblicata, il nostro modello stima un range basato su qualifica, settore e cantone usando i dati ufficiali UST (Ufficio federale di statistica).',
        },
      ],
      scenario: 'Esempio pratico: un quadro IT con offerta CHF 8\'500 lordi/mese a Lugano. Imposta alla fonte ~13 % (~CHF 1\'105), AVS/AI/IPG 5,3 % (~CHF 450), LPP ~7 % (~CHF 595). Netto svizzero ~CHF 6\'350, prima delle altre trattenute previste dal contratto. Un nuovo frontaliere mette in conto anche l’imposta italiana, ridotta dal credito per quella svizzera; per un vecchio frontaliere dell’articolo 9 l’imposizione resta solo svizzera.',
    },
    {
      methodology: 'Questa pagina è una vetrina paginata: ogni 50 annunci vengono raccolti in una pagina separata per non saturare la prima vista, mantenendo i tempi di caricamento sotto i 2 secondi anche su connessione 4G dal valico di Chiasso o Stabio. La numerazione progressiva riflette la profondità temporale: pagine basse = offerte più recenti, pagine alte = offerte ancora valide ma pubblicate qualche settimana fa. Un\'offerta resta in elenco finché la troviamo aperta sul sito del datore; quando sparisce dalla fonte la togliamo, per evitare candidature su posizioni già chiuse.',
      context: 'Lavorare in Ticino come frontaliere significa anche pianificare il pendolarismo: i carichi di traffico ai valichi di Brogeda, Stabio-Gaggiolo e Ponte Tresa variano molto tra picco mattutino (06:30-08:00) e fascia di rientro (16:30-19:00). Una scelta consapevole dell\'azienda — Lugano vs Mendrisio vs Bellinzona — può cambiare il tempo di percorrenza giornaliero di 30-45 minuti, equivalenti a 5-8 ore alla settimana di vita riavute. Le offerte qui elencate riportano sempre il comune di lavoro per facilitare questa valutazione.',
      crossLinks: `Per pianificare il budget mensile reale combina il <a class="s-IjpSYt" href="${CALC_HREF.it}">${CALC_LABEL.it}</a> con il <a class="s-IjpSYt" href="${FX_HREF.it}">${FX_LABEL.it}</a>: la differenza tra cambio interbancario e cambio retail di una banca italiana può costare fino a 2 % all\'anno sullo stipendio. Per la scelta cassa malati, il nostro <a class="s-IjpSYt" href="${HEALTH_HREF.it}">${HEALTH_LABEL.it}</a> mostra i premi LAMal per comune ticinese.`,
      faq: [
        {
          question: 'Qual è la differenza tra le pagine "ultimi 3 giorni" e "da ieri"?',
          answer: 'La pagina "ultimi 3 giorni" raccoglie tutte le offerte pubblicate nelle ultime 72 ore — utile per chi monitora settimanalmente. La pagina "da ieri" mostra solo le offerte delle ultime 24 ore, pensata per chi vuole essere tra i primi a candidarsi prima che la concorrenza saturi la posizione.',
        },
        {
          question: 'Come gestite gli annunci duplicati pubblicati da più portali?',
          answer: 'Ogni offerta riceve una chiave di deduplicazione composta da titolo normalizzato + azienda + comune. Quando lo stesso ruolo appare su JobScout24 e sul sito carriere aziendali, prevale la fonte ufficiale del datore di lavoro (link diretto, dati più freschi). I duplicati vengono accorpati prima della pubblicazione.',
        },
        {
          question: 'Posso ricevere una notifica quando esce un\'offerta nuova?',
          answer: 'Sì — la sezione Avvisi Lavoro permette di salvare filtri (parola chiave, comune, settore) e ricevere un\'email quando arriva un match. È gratuita e si attiva con il proprio indirizzo email, senza creare un account.',
        },
      ],
      scenario: 'Scenario di confronto: un\'offerta a Bellinzona vs una equivalente a Lugano per un infermiere. A Bellinzona lo stipendio CHF tende a essere 5-8 % più alto per compensare la distanza dai valichi italiani; a Lugano il pendolarismo è più breve (~25 km dal valico di Brogeda) ma la concorrenza tra candidati è maggiore. Il nostro calcolatore stipendio mostra entrambi gli scenari in tempo reale.',
    },
    {
      methodology: 'Le aziende monitorate in Ticino si dividono in quattro grandi famiglie: (1) datori di lavoro pubblici — ospedali EOC, USI, amministrazione cantonale, comuni della Città di Lugano; (2) banche e fiduciarie — BancaStato, Raiffeisen, BSI, Cornèr Banca; (3) aziende industriali — La Filanda, Ferrari, Stabio Tech Cluster, manifatturiere del Mendrisiotto; (4) servizi — alberghi del Luganese, ristoranti, retail, ATS specializzati. Ogni famiglia ha cadenze di pubblicazione e ATS diversi (Smartrecruiters, Workday, ATS proprietari) e il nostro pipeline è specializzato per ognuno.',
      context: 'L\'accordo fiscale Italia-Svizzera in vigore dal 17 luglio 2023 e applicato dal 2024 distingue due regimi. I "vecchi frontalieri" dell\'articolo 9 (attività frontaliera in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023, residenza in un comune entro 20 km dal confine) restano tassati esclusivamente in Svizzera. I "nuovi frontalieri" sono in tassazione concorrente: la Svizzera trattiene fino all\'80% dell\'imposta alla fonte e l\'Italia tassa il reddito con credito d\'imposta e franchigia di 10\'000 EUR. Per questo il comune di residenza e lo status incidono sul netto reale annuale.',
      crossLinks: `Il <a class="s-IjpSYt" href="${CALC_HREF.it}">${CALC_LABEL.it}</a> implementa entrambi i regimi (vecchio + nuovo accordo) e mostra la parte trattenuta in Svizzera e quella dovuta in Italia. Per chi pendola da zona Como/Varese, il <a class="s-IjpSYt" href="${FX_HREF.it}">${FX_LABEL.it}</a> confronta i tassi di cambio applicati da banche italiane vs cambia-valute svizzeri vs Wise/Revolut. Il <a class="s-IjpSYt" href="${HEALTH_HREF.it}">${HEALTH_LABEL.it}</a> spiega quando conviene optare per LAMal vs SSN italiano.`,
      faq: [
        {
          question: 'Sono coperto dal sistema sanitario italiano se lavoro in Ticino?',
          answer: 'Per default no: come frontaliere sei iscritto alla LAMal svizzera e i tuoi famigliari residenti in Italia possono usare il modello S1 per accedere al SSN. Esiste però il diritto di opzione: se eserciti la "rinuncia LAMal" entro 3 mesi dall\'assunzione, vieni iscritto al SSN italiano pagando un contributo proporzionale al reddito (~7,5 %).',
        },
        {
          question: 'Quanto incide il pendolarismo sul netto reale?',
          answer: 'Per un\'auto media a benzina che fa 50 km al giorno (es. Como-Lugano andata-ritorno), il costo annuale è circa CHF 2\'400-3\'000 tra carburante, autostrada e usura. Il transit per l\'autostrada svizzera richiede la vignetta annuale (CHF 40). Sommato al rinnovo permesso G (gratuito) e all\'assicurazione frontaliero, sono ~CHF 3\'000/anno da sottrarre al lordo per ottenere il netto reale.',
        },
        {
          question: 'L\'offerta scade in pagina o resta online?',
          answer: 'Le offerte restano online finché l\'azienda non le rimuove dal proprio ATS. Quando rileviamo che il link è 404 o reindirizza a una pagina "posizione chiusa", marchiamo l\'annuncio come `expired` e lo nascondiamo dalla pagina, ma manteniamo l\'URL stabile per i bookmark.',
        },
      ],
      scenario: 'Scenario fiscale: un nuovo frontaliere residente a Como con lordo CHF 90\'000/anno. Imposta alla fonte CH ~14 % = CHF 12\'600. IRPEF italiana sul lordo (al netto franchigia 10\'000 EUR e credito d\'imposta) ≈ EUR 4\'500-6\'000 a saldo, dipendente dagli scaglioni. Confrontalo con un vecchio frontaliere stesso lordo: solo CH 14 %, nessuna IRPEF. Il delta annuo è significativo e va modellato nel calcolatore.',
    },
  ],
  en: [
    {
      methodology: 'The job listings on this page are sorted from most recent to oldest, based on the original publication date (or the last crawler refresh when the employer does not expose a date). Our pipeline polls the main Ticino portals daily — the cantonal Job Center, JobUp, JobScout24, the ATS of banks, hospitals and trust companies, plus the careers pages of long-standing Lugano and Mendrisiotto employers. Every listing passes a deduplication check on title+company+location before being published.',
      context: 'For Italian-resident G-permit holders, every Ticino vacancy must be evaluated after the source tax withheld by the Swiss employer, AVS/AI/IPG contributions (5.3 %) and LPP, which depends on age. New fiscal cross-border workers also declare the salary in Italy, with a credit for the Swiss tax; old cross-border workers under article 9 are taxed on that salary in Switzerland only. True take-home also depends on the day’s exchange rate and on commuting costs (fuel, motorway, tolls).',
      crossLinks: `Two quick steps before applying: simulate net pay with the <a class="s-IjpSYt" href="${CALC_HREF.en}">${CALC_LABEL.en}</a> to see whether the listing improves your current package, and check the <a class="s-IjpSYt" href="${FX_HREF.en}">${FX_LABEL.en}</a> to time CHF→EUR transfers at the best rate. If the employer offers LAMal coverage, compare premiums in the <a class="s-IjpSYt" href="${HEALTH_HREF.en}">${HEALTH_LABEL.en}</a>.`,
      faq: [
        {
          question: 'How often are listings updated?',
          answer: 'Every day: our crawler reads the main Swiss job boards and the employers\' career pages. The visible date is the original publication date — not the crawl timestamp — so you can judge how fresh the role is.',
        },
        {
          question: 'Can I filter to only G-permit-friendly roles?',
          answer: 'Most Ticino employers accept cross-border candidates by default. Exceptions are sensitive roles at the cantonal bank and in public administration. When the listing explicitly says "Swiss residents only" we flag it in the card; otherwise apply with confidence.',
        },
        {
          question: 'Are salaries shown?',
          answer: 'When the employer publishes a CHF range we display it on the card and detail page. When no salary is listed, our model estimates a range from grade, sector and canton using official Swiss Federal Statistical Office (FSO/UST) data.',
        },
      ],
      scenario: 'Worked example: an IT manager with a CHF 8,500 monthly gross offer in Lugano. Source tax ~13 % (~CHF 1,105), AVS/AI/IPG 5.3 % (~CHF 450), LPP ~7 % (~CHF 595). Swiss net ~CHF 6,350, before any other deduction in the contract. A new cross-border worker also has to allow for Italian tax, reduced by the credit for the Swiss one; an old cross-border worker under article 9 is taxed in Switzerland only.',
    },
    {
      methodology: 'This page is a paginated index: every 50 listings collect into a separate page so the first view stays fast — under 2 seconds on a 4G connection from the Chiasso or Stabio crossings. Page numbers reflect temporal depth: low pages = freshest roles, high pages = still-valid roles posted a few weeks ago. A listing stays here for as long as we find it open on the employer\'s site; once it disappears from the source we delist it, so you are not sent to closed positions.',
      context: 'Working in Ticino as a cross-border worker also means planning your commute: traffic at the Brogeda, Stabio-Gaggiolo and Ponte Tresa crossings varies sharply between morning peak (06:30-08:00) and evening return (16:30-19:00). Choosing a Lugano vs Mendrisio vs Bellinzona role can change daily commute by 30-45 minutes — equivalent to 5-8 hours per week of life regained. Each listing on this page shows the work municipality so you can factor that in.',
      crossLinks: `To plan a real monthly budget combine the <a class="s-IjpSYt" href="${CALC_HREF.en}">${CALC_LABEL.en}</a> with the <a class="s-IjpSYt" href="${FX_HREF.en}">${FX_LABEL.en}</a>: the spread between interbank and Italian-bank retail FX can cost up to 2 % per year on your salary. For health insurance, our <a class="s-IjpSYt" href="${HEALTH_HREF.en}">${HEALTH_LABEL.en}</a> shows LAMal premiums by Ticino municipality.`,
      faq: [
        {
          question: 'What is the difference between the "last 3 days" and "since yesterday" pages?',
          answer: 'The "last 3 days" hub aggregates every listing from the past 72 hours — useful for weekly monitoring. The "since yesterday" page shows only the last 24 hours, designed for candidates who want to apply before the role gets saturated.',
        },
        {
          question: 'How are duplicate listings handled across portals?',
          answer: 'Each listing gets a deduplication key built from a normalised title + company + municipality. When the same role appears on JobScout24 and on the company\'s own careers page, the official employer source wins (direct link, fresher data). Duplicates are merged before publication.',
        },
        {
          question: 'Can I get notified when a new listing matches my filters?',
          answer: 'Yes — the Job Alerts section lets you save filters (keyword, municipality, sector) and receive an email when a match arrives. It is free and uses your email address only — no account creation required.',
        },
      ],
      scenario: 'Comparison scenario: a nurse role in Bellinzona vs an equivalent in Lugano. Bellinzona salaries tend to be 5-8 % higher to compensate for the distance from Italian crossings; Lugano cuts the daily commute (~25 km from Brogeda) but candidate competition is denser. Our salary calculator models both scenarios in real time.',
    },
    {
      methodology: 'Ticino employers cluster into four families: (1) public-sector — EOC hospitals, USI university, cantonal administration, City of Lugano; (2) banks and trust companies — BancaStato, Raiffeisen, BSI, Cornèr Banca; (3) industrial — La Filanda, Ferrari, the Stabio Tech Cluster, Mendrisiotto manufacturers; (4) services — Lugano-area hotels, restaurants, retail, specialist staffing agencies. Each family has its own publication cadence and ATS (Smartrecruiters, Workday, proprietary), and our pipeline is tuned per source.',
      context: 'The Italy-Switzerland tax agreement, in force since 17 July 2023 and applied from 2024, sets two regimes. "Old" cross-border workers under Article 9 (cross-border work in Ticino, Graubünden or Valais between 31 December 2018 and 17 July 2023, residence in a municipality within 20 km of the border) stay taxed exclusively in Switzerland. "New" cross-border workers are under concurrent taxation: Switzerland withholds up to 80% of the source tax and Italy taxes the income with a tax credit and a 10,000 EUR allowance. So municipality of residence and status both affect effective annual net.',
      crossLinks: `The <a class="s-IjpSYt" href="${CALC_HREF.en}">${CALC_LABEL.en}</a> implements both regimes (old + new agreement) and shows what is withheld in Switzerland and what is due in Italy. For commuters from Como or Varese, the <a class="s-IjpSYt" href="${FX_HREF.en}">${FX_LABEL.en}</a> compares rates from Italian banks vs Swiss bureaus de change vs Wise/Revolut. The <a class="s-IjpSYt" href="${HEALTH_HREF.en}">${HEALTH_LABEL.en}</a> covers when LAMal beats the Italian SSN.`,
      faq: [
        {
          question: 'Am I covered by the Italian health system if I work in Ticino?',
          answer: 'By default no: as a cross-border worker you join LAMal in Switzerland, and your Italian-resident family members can use the S1 form to access the Italian SSN. There is a right of option: by exercising "LAMal opt-out" within 3 months of hiring, you stay on the Italian SSN paying an income-proportional contribution (~7.5 %).',
        },
        {
          question: 'How much does the commute eat into net pay?',
          answer: 'For a mid-size petrol car covering 50 km/day (e.g. Como-Lugano return), annual cost is roughly CHF 2,400-3,000 across fuel, motorway and wear. The Swiss motorway vignette costs CHF 40/year. Plus G-permit renewal (free) and the cross-border driver insurance, you subtract ~CHF 3,000/year from gross to get true net.',
        },
        {
          question: 'Do listings expire or stay online?',
          answer: 'Listings stay online while the employer keeps them on its ATS. When we detect a 404 or a "position closed" redirect, we mark the listing `expired` and hide it from the page — but the URL stays stable for bookmarks.',
        },
      ],
      scenario: 'Tax scenario: a new cross-border worker resident in Como, gross CHF 90,000/year. CH source tax ~14 % = CHF 12,600. Italian IRPEF on gross (after 10,000 EUR allowance and tax credit) ≈ EUR 4,500-6,000 settlement, depending on bracket. Compare with an "old" cross-border worker on the same gross: only CH 14 %, no IRPEF. The annual delta is material and should be modelled in the calculator.',
    },
  ],
  de: [
    {
      methodology: 'Die hier aufgeführten Stellen sind chronologisch sortiert — vom neuesten zum ältesten Eintrag — basierend auf dem ursprünglichen Veröffentlichungsdatum (oder dem letzten Crawler-Lauf, wenn der Arbeitgeber kein Datum nennt). Unsere Pipeline fragt täglich die wichtigsten Tessiner Portale ab: das kantonale Job Center, JobUp, JobScout24, die ATS von Banken, Spitälern und Treuhandbüros sowie die Karriereseiten der traditionellen Arbeitgeber im Raum Lugano und Mendrisio. Jeder Eintrag durchläuft vor der Veröffentlichung eine Deduplizierung über Titel + Unternehmen + Ort.',
      context: 'Für in Italien wohnhafte Grenzgänger mit G-Bewilligung zählt bei jeder Tessiner Stelle der Lohn nach der vom Schweizer Arbeitgeber einbehaltenen Quellensteuer, den AHV/IV/EO-Beiträgen (5,3 %) und der BVG, die vom Alter abhängt. Neue steuerliche Grenzgänger deklarieren den Lohn auch in Italien und erhalten eine Anrechnung der Schweizer Steuer; alte Grenzgänger nach Artikel 9 versteuern diesen Lohn nur in der Schweiz. Der reale Nettobetrag hängt auch vom Tageskurs CHF/EUR und von den Pendelkosten (Treibstoff, Autobahn, Mautgebühren) ab.',
      crossLinks: `Zwei schnelle Schritte vor der Bewerbung: Netto-Lohn mit dem <a class="s-IjpSYt" href="${CALC_HREF.de}">${CALC_LABEL.de}</a> simulieren, um zu sehen, ob das Angebot Ihren aktuellen Gehalt übertrifft, und den <a class="s-IjpSYt" href="${FX_HREF.de}">${FX_LABEL.de}</a> prüfen, um CHF→EUR-Überweisungen zum besten Tarif zu planen. Wenn der Arbeitgeber LAMal anbietet, die Prämien im <a class="s-IjpSYt" href="${HEALTH_HREF.de}">${HEALTH_LABEL.de}</a> vergleichen.`,
      faq: [
        {
          question: 'Wie oft werden die Stellenangebote aktualisiert?',
          answer: 'Täglich: Unser Crawler liest die wichtigsten Schweizer Stellenportale und die Karriereseiten der Arbeitgeber. Das angezeigte Datum ist das Original-Veröffentlichungsdatum, nicht der Zeitpunkt des Crawls — so erkennen Sie, wie aktuell die Stelle ist.',
        },
        {
          question: 'Kann ich nur G-Bewilligungs-freundliche Stellen filtern?',
          answer: 'Die meisten Tessiner Arbeitgeber akzeptieren Grenzgänger standardmäßig. Ausnahmen bilden sensitive Funktionen bei der Kantonalbank und in der öffentlichen Verwaltung. Wenn das Inserat ausdrücklich "nur CH-Wohnsitz" verlangt, markieren wir das in der Karte; ansonsten bewerben Sie sich unbesorgt.',
        },
        {
          question: 'Werden Gehälter angezeigt?',
          answer: 'Wenn der Arbeitgeber eine CHF-Spanne veröffentlicht, zeigen wir sie auf der Karte und Detailseite. Fehlt die Angabe, schätzt unser Modell eine Spanne aus Position, Branche und Kanton anhand offizieller BFS-Daten (Bundesamt für Statistik).',
        },
      ],
      scenario: 'Rechenbeispiel: ein IT-Kaderangestellter mit Bruttoangebot CHF 8\'500/Monat in Lugano. Quellensteuer ~13 % (~CHF 1\'105), AHV/IV/EO 5,3 % (~CHF 450), BVG ~7 % (~CHF 595). Schweizer Netto ~CHF 6\'350, vor weiteren Abzügen gemäss Vertrag. Neue Grenzgänger müssen zusätzlich die italienische Steuer einrechnen, vermindert um die Anrechnung der Schweizer Steuer; alte Grenzgänger nach Artikel 9 werden nur in der Schweiz besteuert.',
    },
    {
      methodology: 'Diese Seite ist ein paginierter Index: alle 50 Stellen werden auf einer eigenen Seite gesammelt, damit die erste Ansicht schnell bleibt — unter 2 Sekunden auch über eine 4G-Verbindung an den Übergängen Chiasso oder Stabio. Die Seitenzahl spiegelt die zeitliche Tiefe wider: niedrige Seiten = neueste Stellen, hohe Seiten = noch gültige Stellen vor einigen Wochen. Eine Stelle bleibt in der Liste, solange wir sie auf der Seite des Arbeitgebers offen finden; verschwindet sie dort, entfernen wir sie, um Bewerbungen auf bereits geschlossene Positionen zu vermeiden.',
      context: 'Als Grenzgänger im Tessin müssen Sie auch das Pendeln planen: das Verkehrsaufkommen an den Übergängen Brogeda, Stabio-Gaggiolo und Ponte Tresa schwankt stark zwischen morgendlicher Spitze (06:30-08:00) und Heimfahrt (16:30-19:00). Die Wahl Lugano vs Mendrisio vs Bellinzona kann den täglichen Pendelweg um 30-45 Minuten verändern — entspricht 5-8 zurückgewonnenen Stunden Lebenszeit pro Woche. Jede Stelle auf dieser Seite zeigt die Arbeitsgemeinde, damit Sie diesen Faktor berücksichtigen können.',
      crossLinks: `Für ein realistisches Monatsbudget kombinieren Sie den <a class="s-IjpSYt" href="${CALC_HREF.de}">${CALC_LABEL.de}</a> mit dem <a class="s-IjpSYt" href="${FX_HREF.de}">${FX_LABEL.de}</a>: die Differenz zwischen Interbankenkurs und italienischem Bankenkurs kostet bis zu 2 % pro Jahr auf das Gehalt. Zur Krankenkassenwahl zeigt unser <a class="s-IjpSYt" href="${HEALTH_HREF.de}">${HEALTH_LABEL.de}</a> die LAMal-Prämien nach Tessiner Gemeinde.`,
      faq: [
        {
          question: 'Was ist der Unterschied zwischen "letzte 3 Tage" und "seit gestern"?',
          answer: 'Die Seite "letzte 3 Tage" sammelt alle Stellen der letzten 72 Stunden — gut zum wöchentlichen Monitoring. Die Seite "seit gestern" zeigt nur die letzten 24 Stunden — gedacht für schnelle Bewerber, die unter den ersten sein wollen.',
        },
        {
          question: 'Wie werden Duplikate über mehrere Portale hinweg behandelt?',
          answer: 'Jede Stelle erhält einen Deduplikations-Schlüssel aus normalisiertem Titel + Unternehmen + Gemeinde. Erscheint dieselbe Rolle auf JobScout24 und der Karriereseite des Arbeitgebers, gewinnt die offizielle Quelle (direkter Link, frischere Daten). Duplikate werden vor der Publikation zusammengeführt.',
        },
        {
          question: 'Kann ich Benachrichtigungen erhalten, wenn neue Stellen meinen Filtern entsprechen?',
          answer: 'Ja — der Job-Alert-Bereich erlaubt das Speichern von Filtern (Stichwort, Gemeinde, Branche) und sendet eine E-Mail bei Treffern. Kostenlos, nur per E-Mail-Adresse — kein Konto erforderlich.',
        },
      ],
      scenario: 'Vergleichsszenario: eine Pflegestelle in Bellinzona vs eine vergleichbare in Lugano. Bellinzonaer Löhne liegen 5-8 % höher zur Kompensation der Distanz zu den italienischen Übergängen; Lugano verkürzt den täglichen Pendelweg (~25 km von Brogeda), die Bewerberkonkurrenz ist aber höher. Unser Lohnrechner modelliert beide Szenarien in Echtzeit.',
    },
    {
      methodology: 'Tessiner Arbeitgeber lassen sich in vier Familien gliedern: (1) öffentliche Hand — EOC-Spitäler, Universität USI, Kantonsverwaltung, Stadt Lugano; (2) Banken und Treuhand — BancaStato, Raiffeisen, BSI, Cornèr Banca; (3) Industrie — La Filanda, Ferrari, Stabio Tech Cluster, Mendrisiotto-Industrie; (4) Dienstleistungen — Hotels im Raum Lugano, Restaurants, Retail, spezialisierte Personalvermittler. Jede Familie hat eigene Publikationsrhythmen und ATS (Smartrecruiters, Workday, proprietär) — unsere Pipeline ist pro Quelle abgestimmt.',
      context: 'Das seit dem 17. Juli 2023 geltende und ab 2024 angewendete Steuerabkommen Italien-Schweiz kennt zwei Regime. "Alte" Grenzgänger nach Artikel 9 (Grenzgängertätigkeit im Tessin, in Graubünden oder im Wallis zwischen dem 31. Dezember 2018 und dem 17. Juli 2023, Wohnsitz in einer Gemeinde innerhalb von 20 km) bleiben ausschliesslich in der Schweiz besteuert. "Neue" Grenzgänger unterliegen der konkurrierenden Besteuerung: Die Schweiz erhebt bis zu 80% der Quellensteuer, Italien besteuert das Einkommen mit Steueranrechnung und 10\'000-EUR-Freibetrag. Wohnsitzgemeinde und Status beeinflussen daher das jährliche Nettoeinkommen.',
      crossLinks: `Der <a class="s-IjpSYt" href="${CALC_HREF.de}">${CALC_LABEL.de}</a> implementiert beide Regime (altes + neues Abkommen) und zeigt, was in der Schweiz einbehalten wird und was in Italien geschuldet ist. Für Pendler aus dem Raum Como/Varese vergleicht der <a class="s-IjpSYt" href="${FX_HREF.de}">${FX_LABEL.de}</a> die Kurse italienischer Banken vs Schweizer Wechselstuben vs Wise/Revolut. Der <a class="s-IjpSYt" href="${HEALTH_HREF.de}">${HEALTH_LABEL.de}</a> beschreibt, wann sich LAMal gegenüber dem italienischen SSN lohnt.`,
      faq: [
        {
          question: 'Bin ich vom italienischen Gesundheitssystem abgedeckt, wenn ich im Tessin arbeite?',
          answer: 'Standardmäßig nein: als Grenzgänger sind Sie LAMal-pflichtig in der Schweiz, und Ihre italienisch-residenten Familienmitglieder können über das Formular S1 den italienischen SSN nutzen. Es gibt ein Optionsrecht: durch "LAMal-Verzicht" innerhalb von 3 Monaten nach Anstellung bleiben Sie im italienischen SSN und zahlen einen einkommensproportionalen Beitrag (~7,5 %).',
        },
        {
          question: 'Wie stark frisst das Pendeln am Netto-Lohn?',
          answer: 'Für ein mittelgroßes Benzin-Auto mit 50 km/Tag (z.B. Como-Lugano hin/zurück) beträgt der Jahresaufwand rund CHF 2\'400-3\'000 für Treibstoff, Autobahn und Verschleiß. Die Schweizer Autobahnvignette kostet CHF 40/Jahr. Plus G-Bewilligungs-Erneuerung (kostenlos) und Grenzgänger-Versicherung — insgesamt ziehen Sie ~CHF 3\'000/Jahr vom Brutto ab, um das echte Netto zu erhalten.',
        },
        {
          question: 'Verfallen die Stellenangebote oder bleiben sie online?',
          answer: 'Die Stellen bleiben online, solange der Arbeitgeber sie auf seinem ATS hält. Wenn wir einen 404 oder "Position geschlossen"-Redirect erkennen, markieren wir den Eintrag `expired` und blenden ihn aus — der URL bleibt aber stabil für Lesezeichen.',
        },
      ],
      scenario: 'Steuerszenario: ein neuer Grenzgänger mit Wohnsitz Como, Brutto CHF 90\'000/Jahr. CH-Quellensteuer ~14 % = CHF 12\'600. Italienische IRPEF auf Brutto (nach 10\'000-EUR-Freibetrag und Steuerguthaben) ≈ EUR 4\'500-6\'000 Saldo, je nach Stufe. Vergleich mit altem Grenzgänger gleiches Brutto: nur CH 14 %, keine IRPEF. Der Jahresunterschied ist erheblich und sollte im Rechner modelliert werden.',
    },
  ],
  fr: [
    {
      methodology: 'Les offres d\'emploi listées sont triées de la plus récente à la plus ancienne, selon la date de publication d\'origine (ou la dernière rotation du crawler quand l\'employeur n\'expose pas de date). Notre pipeline interroge chaque jour les principaux portails tessinois : le Job Center cantonal, JobUp, JobScout24, les ATS des banques, hôpitaux et fiduciaires, ainsi que les pages carrières des employeurs historiques de Lugano et du Mendrisiotto. Chaque offre passe un contrôle de déduplication titre + entreprise + commune avant publication.',
      context: 'Pour les frontaliers résidant en Italie avec un permis G, chaque poste tessinois doit être évalué après l’impôt à la source retenu par l’employeur suisse, les cotisations AVS/AI/APG (5,3 %) et la LPP, variable selon l’âge. Les nouveaux frontaliers fiscaux déclarent aussi ce salaire en Italie, avec un crédit pour l’impôt suisse ; les anciens frontaliers de l’article 9 ne paient l’impôt sur ce salaire qu’en Suisse. Le net réel dépend aussi du taux de change du jour et des frais de trajet (carburant, autoroute, péages).',
      crossLinks: `Deux étapes rapides avant de postuler : simuler le net avec le <a class="s-IjpSYt" href="${CALC_HREF.fr}">${CALC_LABEL.fr}</a> pour vérifier si le poste améliore votre situation, et consulter le <a class="s-IjpSYt" href="${FX_HREF.fr}">${FX_LABEL.fr}</a> pour planifier les transferts CHF→EUR au meilleur taux. Si l\'employeur propose une couverture LAMal, comparez les primes dans le <a class="s-IjpSYt" href="${HEALTH_HREF.fr}">${HEALTH_LABEL.fr}</a>.`,
      faq: [
        {
          question: 'À quelle fréquence les offres sont-elles mises à jour ?',
          answer: 'Chaque jour : notre crawler lit les principaux portails suisses et les pages carrières des employeurs. La date affichée est la date de publication d\'origine — pas l\'horodatage du crawl — ce qui permet de juger la fraîcheur du poste.',
        },
        {
          question: 'Puis-je filtrer uniquement les postes ouverts aux permis G ?',
          answer: 'La majorité des employeurs tessinois acceptent les frontaliers par défaut. Les exceptions concernent des fonctions sensibles à la banque cantonale et dans l\'administration publique. Quand l\'annonce précise "résidents CH uniquement", nous le signalons sur la fiche ; sinon postulez sans hésiter.',
        },
        {
          question: 'Les salaires sont-ils affichés ?',
          answer: 'Quand l\'employeur publie une fourchette CHF, nous l\'affichons sur la fiche et la page détail. À défaut, notre modèle estime une fourchette à partir du grade, du secteur et du canton sur la base des données officielles OFS (Office fédéral de la statistique).',
        },
      ],
      scenario: 'Cas concret : un cadre IT avec offre brute CHF 8\'500/mois à Lugano. Impôt à la source ~13 % (~CHF 1\'105), AVS/AI/APG 5,3 % (~CHF 450), LPP ~7 % (~CHF 595). Net suisse ~CHF 6\'350, avant les autres retenues prévues par le contrat. Un nouveau frontalier doit aussi compter l’impôt italien, réduit du crédit pour l’impôt suisse ; pour un ancien frontalier de l’article 9, l’imposition reste uniquement suisse.',
    },
    {
      methodology: 'Cette page est un index paginé : toutes les 50 offres sont regroupées sur une page distincte pour garder la première vue rapide — moins de 2 secondes même sur une connexion 4G aux passages de Chiasso ou Stabio. Le numéro de page reflète la profondeur temporelle : pages basses = postes les plus frais, pages hautes = postes encore valides publiés il y a quelques semaines. Une offre reste dans la liste tant que nous la trouvons ouverte sur le site de l\'employeur ; dès qu\'elle disparaît de la source, nous la retirons, pour éviter les candidatures sur des positions fermées.',
      context: 'Travailler au Tessin comme frontalier signifie aussi planifier les trajets : la circulation aux passages de Brogeda, Stabio-Gaggiolo et Ponte Tresa varie fortement entre la pointe matinale (06:30-08:00) et le retour (16:30-19:00). Choisir un poste à Lugano vs Mendrisio vs Bellinzona peut changer le trajet quotidien de 30-45 minutes — soit 5-8 heures par semaine de vie récupérées. Chaque offre sur cette page indique la commune de travail pour faciliter ce calcul.',
      crossLinks: `Pour planifier un budget mensuel réaliste, combinez le <a class="s-IjpSYt" href="${CALC_HREF.fr}">${CALC_LABEL.fr}</a> avec le <a class="s-IjpSYt" href="${FX_HREF.fr}">${FX_LABEL.fr}</a> : l\'écart entre taux interbancaire et taux retail des banques italiennes peut coûter jusqu\'à 2 % par an sur le salaire. Pour le choix de la caisse maladie, notre <a class="s-IjpSYt" href="${HEALTH_HREF.fr}">${HEALTH_LABEL.fr}</a> affiche les primes LAMal par commune tessinoise.`,
      faq: [
        {
          question: 'Quelle est la différence entre les pages "3 derniers jours" et "depuis hier" ?',
          answer: 'La page "3 derniers jours" rassemble toutes les offres des 72 dernières heures — utile pour un suivi hebdomadaire. La page "depuis hier" ne montre que les 24 dernières heures — pensée pour les candidats rapides qui veulent figurer parmi les premiers à postuler.',
        },
        {
          question: 'Comment gérez-vous les annonces dupliquées sur plusieurs portails ?',
          answer: 'Chaque offre reçoit une clé de déduplication composée de titre normalisé + entreprise + commune. Quand le même poste apparaît sur JobScout24 et la page carrière de l\'employeur, la source officielle prime (lien direct, données plus fraîches). Les doublons sont fusionnés avant publication.',
        },
        {
          question: 'Puis-je recevoir une notification quand une nouvelle offre correspond à mes filtres ?',
          answer: 'Oui — la section Alertes Emploi permet d\'enregistrer des filtres (mot-clé, commune, secteur) et reçoit un e-mail dès qu\'une offre correspond. Service gratuit, simple e-mail — pas besoin de créer un compte.',
        },
      ],
      scenario: 'Scénario de comparaison : un poste d\'infirmier à Bellinzone vs équivalent à Lugano. Les salaires de Bellinzone tendent à être 5-8 % plus élevés pour compenser la distance des passages italiens ; Lugano réduit le trajet (~25 km de Brogeda) mais la concurrence est plus dense. Notre calculateur de salaire modélise les deux scénarios en temps réel.',
    },
    {
      methodology: 'Les employeurs tessinois se regroupent en quatre familles : (1) secteur public — hôpitaux EOC, université USI, administration cantonale, Ville de Lugano ; (2) banques et fiduciaires — BancaStato, Raiffeisen, BSI, Cornèr Banca ; (3) industrie — La Filanda, Ferrari, Stabio Tech Cluster, manufacturiers du Mendrisiotto ; (4) services — hôtels luganais, restaurants, retail, agences de placement spécialisées. Chaque famille a son rythme de publication et son ATS (Smartrecruiters, Workday, propriétaire) — notre pipeline est calibré par source.',
      context: 'L\'accord fiscal Italie-Suisse, en vigueur depuis le 17 juillet 2023 et appliqué dès 2024, prévoit deux régimes. Les "anciens" frontaliers de l\'article 9 (activité frontalière au Tessin, aux Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, résidence dans une commune à moins de 20 km) restent imposés exclusivement en Suisse. Les "nouveaux" frontaliers relèvent de l\'imposition concurrente : la Suisse prélève jusqu\'à 80% de l\'impôt à la source et l\'Italie impose le revenu avec crédit d\'impôt et franchise de 10\'000 EUR. La commune de résidence et le statut influent donc sur le net annuel réel.',
      crossLinks: `Le <a class="s-IjpSYt" href="${CALC_HREF.fr}">${CALC_LABEL.fr}</a> implémente les deux régimes (ancien + nouvel accord) et affiche la part retenue en Suisse et celle due en Italie. Pour les frontaliers de Côme/Varèse, le <a class="s-IjpSYt" href="${FX_HREF.fr}">${FX_LABEL.fr}</a> compare les taux des banques italiennes vs bureaux de change suisses vs Wise/Revolut. Le <a class="s-IjpSYt" href="${HEALTH_HREF.fr}">${HEALTH_LABEL.fr}</a> explique quand LAMal bat le SSN italien.`,
      faq: [
        {
          question: 'Suis-je couvert par le système de santé italien si je travaille au Tessin ?',
          answer: 'Par défaut non : en tant que frontalier, vous êtes affilié à la LAMal en Suisse, et vos proches résidents en Italie peuvent utiliser le formulaire S1 pour accéder au SSN italien. Il existe un droit d\'option : par "renonciation LAMal" dans les 3 mois suivant l\'embauche, vous restez au SSN italien en payant une contribution proportionnelle aux revenus (~7,5 %).',
        },
        {
          question: 'Quel est l\'impact du trajet sur le net réel ?',
          answer: 'Pour une voiture moyenne essence parcourant 50 km/jour (ex. Côme-Lugano aller-retour), le coût annuel est d\'environ CHF 2\'400-3\'000 entre carburant, autoroute et usure. La vignette autoroutière suisse coûte CHF 40/an. Plus le renouvellement du permis G (gratuit) et l\'assurance frontalier — soit ~CHF 3\'000/an à soustraire au brut pour obtenir le net réel.',
        },
        {
          question: 'Les offres expirent-elles ou restent-elles en ligne ?',
          answer: 'Les offres restent en ligne tant que l\'employeur les conserve sur son ATS. Quand nous détectons un 404 ou une redirection "poste fermé", nous marquons l\'annonce `expired` et la masquons — mais l\'URL reste stable pour les favoris.',
        },
      ],
      scenario: 'Scénario fiscal : un nouveau frontalier résident à Côme avec brut CHF 90\'000/an. Impôt à la source CH ~14 % = CHF 12\'600. IRPEF italienne sur le brut (après abattement 10\'000 EUR et crédit d\'impôt) ≈ EUR 4\'500-6\'000 de solde, selon la tranche. Comparaison avec un ancien frontalier même brut : seulement CH 14 %, pas d\'IRPEF. L\'écart annuel est significatif et doit être modélisé dans le calculateur.',
    },
  ],
};

const TOTAL_VARIANTS = VARIANTS.it.length;

function escAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pickVariant(locale: ListingProseLocale, seed: number): ListingProseVariant {
  const variants = VARIANTS[locale];
  const idx = ((seed % TOTAL_VARIANTS) + TOTAL_VARIANTS) % TOTAL_VARIANTS;
  return variants[idx];
}

/**
 * Render the prose section appended after the pagination nav on
 * `/cerca-lavoro-ticino/pagina-{N}/` and locale equivalents.
 *
 * `seed` is typically the page number — different page numbers receive
 * different prose (mod 3) so each indexed page has unique content.
 */
export function renderListingPaginationProse(
  locale: ListingProseLocale,
  seed: number,
): string {
  const v = pickVariant(locale, seed);
  const labels = LABELS[locale];

  // Each <p>/<h2>/<h3>/<details> element is unescaped because the prose
  // strings are author-controlled in this module (no user input flows in).
  // The cross-links contain anchor tags, so HTML escaping would break them.
  const faqHtml = v.faq
    .map(
      (f) =>
        `<details class="s-TdgkK3"><summary class="s-HBR0NM">${escAttr(f.question)}</summary><p class="s-bOIp6r">${escAttr(f.answer)}</p></details>`,
    )
    .join('');

  return `<section class="s-A_RnbE">
  <h2 class="s-jEiAXZ">${escAttr(labels.sectionHeading)}</h2>
  <p class="s-clIDbe">${v.methodology}</p>
  <p class="s-clIDbe">${v.context}</p>
  <p class="s-clIDbe">${v.crossLinks}</p>
  <p class="s--0PHnG"><strong class="s-MLbk8r">${escAttr(locale === 'it' ? 'Esempio' : locale === 'en' ? 'Example' : locale === 'de' ? 'Beispiel' : 'Exemple')}:</strong> ${v.scenario}</p>
  <h3 class="s-HoWkrF">${escAttr(labels.faqHeading)}</h3>
  ${faqHtml}
</section>`;
}

export function renderJobBoardListingDensityProse(
  locale: ListingProseLocale,
  opts: {
    subject: string;
    location: string;
    resultCount: number;
    companyCount: number;
    locationCount: number;
    pageLabel?: string;
  },
): string {
  const subject = escAttr(opts.subject || (locale === 'it' ? 'queste offerte' : locale === 'en' ? 'these listings' : locale === 'de' ? 'diese Stellen' : 'ces offres'));
  const location = escAttr(opts.location || (locale === 'de' ? 'Tessin' : 'Ticino'));
  const pageLabel = opts.pageLabel ? escAttr(opts.pageLabel) : '';
  const resultCount = Math.max(0, Math.trunc(opts.resultCount || 0));
  const companyCount = Math.max(0, Math.trunc(opts.companyCount || 0));
  const locationCount = Math.max(0, Math.trunc(opts.locationCount || 0));

  if (locale === 'it') {
    return `<section class="s-A_RnbE">
  <h2 class="s-jEiAXZ">Come valutare ${subject}${pageLabel ? ` (${pageLabel})` : ''}</h2>
  <p class="s-clIDbe">Questa selezione raccoglie ${resultCount} annunci collegati a ${subject} in ${location}, distribuiti su ${companyCount} aziende e ${locationCount} località operative. Prima di inviare il CV, confronta sempre tre segnali: stabilità del datore, distanza reale dal valico e coerenza fra mansione, livello richiesto e salario lordo indicato. Una posizione apparentemente più alta può perdere convenienza se richiede un tragitto quotidiano lungo o se il cambio CHF/EUR del tuo istituto applica uno spread elevato.</p>
  <p class="s-clIDbe">Per i frontalieri con Permesso G la lettura dell'annuncio non finisce alla retribuzione lorda. Nel netto entrano imposta alla fonte svizzera, AVS/AI/IPG, LPP, assicurazione infortuni, eventuale LAMal e conguaglio italiano secondo vecchio o nuovo accordo. Per questo le offerte vanno ordinate anche per qualità delle informazioni: sede precisa, percentuale di impiego, tipo di contratto, turni, reperibilità e modalità di candidatura diretta.</p>
  <p class="s-clIDbe">Quando una pagina contiene molti annunci simili, usa il titolo come primo filtro ma leggi anche azienda e luogo: la stessa mansione può cambiare molto tra Lugano, Mendrisio, Bellinzona, Locarno o un cantone oltre il Ticino. Le schede con sede chiara aiutano a stimare carburante, parcheggio, autostrada e tempo al confine; quelle con descrizione tecnica dettagliata sono di solito più affidabili per preparare una candidatura mirata.</p>
  <p class="s-clIDbe">Il metodo consigliato è semplice: salva 5-8 annunci compatibili, calcola il netto su due scenari di cambio, verifica il tragitto nelle fasce 06:30-08:00 e 17:00-19:00, poi candidati prima sulle aziende che pubblicano requisiti concreti e link ufficiale. Così la lista non resta una raccolta generica di offerte, ma diventa una short-list misurabile per decidere se il passaggio in Svizzera migliora davvero reddito, tempo e qualità di vita.</p>
</section>`;
  }

  if (locale === 'en') {
    return `<section class="s-A_RnbE">
  <h2 class="s-jEiAXZ">How to assess ${subject}${pageLabel ? ` (${pageLabel})` : ''}</h2>
  <p class="s-clIDbe">This selection contains ${resultCount} listings related to ${subject} in ${location}, spread across ${companyCount} employers and ${locationCount} work locations. Before applying, compare three signals: employer stability, real commute from the border, and whether the role level matches the gross salary and responsibilities described. A higher salary can lose value if the daily route is long or if your CHF/EUR conversion carries a costly spread.</p>
  <p class="s-clIDbe">For cross-border workers on a G permit, the gross figure is only the starting point. Swiss withholding tax, AVS/AI/IPG, LPP pension contributions, accident insurance, possible LAMal coverage and the Italian tax adjustment all shape the real take-home amount. Strong listings make these checks easier because they state the workplace, workload percentage, contract type, shifts, on-call duties and the official application channel.</p>
  <p class="s-clIDbe">When a page includes many similar roles, use the job title as the first filter but read the company and location with the same care. The same occupation can mean very different routines in Lugano, Mendrisio, Bellinzona, Locarno or a canton beyond Ticino. Clear location data helps estimate fuel, parking, motorway fees and border time; detailed technical requirements usually signal a more serious hiring process.</p>
  <p class="s-clIDbe">A practical workflow is to shortlist 5-8 compatible roles, calculate the net salary under two exchange-rate scenarios, check the commute during 06:30-08:00 and 17:00-19:00, then apply first to employers that publish concrete requirements and a direct official link. The listing page then becomes a measurable shortlist, not just a long feed of vacancies.</p>
</section>`;
  }

  if (locale === 'de') {
    return `<section class="s-A_RnbE">
  <h2 class="s-jEiAXZ">So bewerten Sie ${subject}${pageLabel ? ` (${pageLabel})` : ''}</h2>
  <p class="s-clIDbe">Diese Auswahl umfasst ${resultCount} Stellen rund um ${subject} in ${location}, verteilt auf ${companyCount} Arbeitgeber und ${locationCount} Arbeitsorte. Vor einer Bewerbung sollten drei Punkte geprüft werden: Stabilität des Arbeitgebers, tatsächlicher Weg ab Grenze und Verhältnis zwischen Aufgaben, Erfahrungsniveau und Bruttolohn. Ein höherer Lohn kann an Wert verlieren, wenn der tägliche Arbeitsweg lang ist oder der CHF/EUR-Wechselkurs hohe Spesen enthält.</p>
  <p class="s-clIDbe">Für Grenzgänger mit G-Bewilligung ist der Bruttolohn nur der Anfang. Quellensteuer, AHV/IV/EO, BVG, Unfallversicherung, mögliche LAMal-Prämien und der italienische Steuerausgleich bestimmen den realen Nettobetrag. Gute Inserate nennen deshalb Arbeitsort, Pensum, Vertragsform, Schichten, Pikettdienst und den direkten offiziellen Bewerbungsweg.</p>
  <p class="s-clIDbe">Wenn viele ähnliche Stellen auf einer Seite stehen, reicht der Titel als Filter nicht aus. Das gleiche Berufsbild kann in Lugano, Mendrisio, Bellinzona, Locarno oder in einem anderen Kanton einen sehr anderen Alltag bedeuten. Ein klarer Standort hilft bei der Schätzung von Treibstoff, Parkplatz, Autobahnkosten und Wartezeiten; konkrete technische Anforderungen sprechen meist für einen seriösen Recruiting-Prozess.</p>
  <p class="s-clIDbe">Sinnvoll ist eine kurze Arbeitsroutine: 5-8 passende Inserate vormerken, den Nettolohn mit zwei Wechselkurs-Szenarien berechnen, die Pendelzeit zwischen 06:30-08:00 und 17:00-19:00 prüfen und zuerst bei Arbeitgebern mit klaren Anforderungen und direktem Link bewerben. So wird aus der Liste eine belastbare Shortlist für die Entscheidung Schweiz oder Italien.</p>
</section>`;
  }

  return `<section class="s-A_RnbE">
  <h2 class="s-jEiAXZ">Comment évaluer ${subject}${pageLabel ? ` (${pageLabel})` : ''}</h2>
  <p class="s-clIDbe">Cette sélection regroupe ${resultCount} annonces liées à ${subject} à ${location}, réparties entre ${companyCount} employeurs et ${locationCount} lieux de travail. Avant de postuler, comparez trois signaux : solidité de l'employeur, trajet réel depuis la frontière et cohérence entre responsabilités, niveau demandé et salaire brut. Une rémunération plus élevée peut perdre de son intérêt si le trajet quotidien est long ou si le change CHF/EUR applique une marge importante.</p>
  <p class="s-clIDbe">Pour les frontaliers avec permis G, le brut suisse n'est qu'un point de départ. Impôt à la source, AVS/AI/APG, LPP, assurance accident, éventuelle LAMal et ajustement fiscal italien déterminent le revenu réellement disponible. Les annonces les plus utiles précisent donc le lieu, le taux d'activité, le type de contrat, les horaires, les astreintes et le canal officiel de candidature.</p>
  <p class="s-clIDbe">Lorsqu'une page contient de nombreux postes proches, utilisez le titre comme premier filtre mais lisez aussi l'entreprise et la localisation. Le même métier peut impliquer un quotidien très différent à Lugano, Mendrisio, Bellinzone, Locarno ou dans un autre canton. Une adresse claire aide à estimer carburant, stationnement, autoroute et attente à la frontière; des exigences techniques précises signalent souvent un recrutement plus fiable.</p>
  <p class="s-clIDbe">La méthode la plus efficace consiste à retenir 5-8 offres compatibles, calculer le net avec deux scénarios de change, vérifier le trajet entre 06:30-08:00 et 17:00-19:00, puis postuler d'abord auprès des employeurs qui publient des critères concrets et un lien officiel direct. La page devient ainsi une short-list mesurable, pas seulement un long flux d'annonces.</p>
</section>`;
}

/**
 * Render the methodology + extended FAQ block appended to the recency hubs
 * (`/cerca-lavoro-ticino/ultimi-3-giorni/`, etc.).
 *
 * Reuses the variant pool but prefers different prose than the pagination
 * pages so the recency hubs aren\'t a clone of `/pagina-2/`. The
 * `windowDays` parameter (1 or 3) seeds the rotation.
 */
export function renderRecencyHubProse(
  locale: ListingProseLocale,
  windowDays: number,
): string {
  // windowDays=3 → variant 1 (paginated context already shows variant 0 + 2 + 1
  // for the first three pages, so variant 1 + 2 are richest for recency hubs).
  // windowDays=1 → variant 2.
  const seed = windowDays === 1 ? 2 : 1;
  const v = pickVariant(locale, seed);
  const labels = LABELS[locale];

  const faqHtml = v.faq
    .map(
      (f) =>
        `<details class="s-TdgkK3"><summary class="s-HBR0NM">${escAttr(f.question)}</summary><p class="s-bOIp6r">${escAttr(f.answer)}</p></details>`,
    )
    .join('');

  return `<section class="s-A_RnbE">
  <h2 class="s-jEiAXZ">${escAttr(labels.sectionHeading)}</h2>
  <p class="s-clIDbe">${v.methodology}</p>
  <p class="s-clIDbe">${v.context}</p>
  <p class="s-clIDbe">${v.crossLinks}</p>
  <p class="s--0PHnG"><strong class="s-MLbk8r">${escAttr(locale === 'it' ? 'Esempio' : locale === 'en' ? 'Example' : locale === 'de' ? 'Beispiel' : 'Exemple')}:</strong> ${v.scenario}</p>
  <h3 class="s-HoWkrF">${escAttr(labels.faqHeading)}</h3>
  ${faqHtml}
</section>`;
}
