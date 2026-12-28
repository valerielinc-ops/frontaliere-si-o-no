import { currentPensionContent } from '../pensionParameters';
// Core page SEO metadata (lazy-loaded chunk)
// This file is code-split from seoService.ts to reduce initial bundle size.
// ~90 entries for main pages (calculator, comparators, guide, stats, etc.)
// Claim original-publication and Dataset publication/update dates are omitted
// when unverified. Review/article publication and temporalCoverage are separate facts.
//
// BUILD PLUGINS: vite.config.ts staticPagesPlugin and llmsTxtPlugin regex-parse
// this file at build time. Keep the same format as other seo-*.ts entries.

import { FISCAL_PARAMS_UPDATED_AT } from '../contentDates';
import type { SEOMetadata } from '../seoService';
import { EXCHANGE_METADATA } from './exchangeMetadata.mjs';
import { EXCHANGE_RATE_DATE, EXCHANGE_RATE_EUR } from './exchangeRateMeta';
import { authorSeoPageEntries } from './authorProfileMetadata';
import { BORDER_MUNICIPALITY_COUNT, NASPI_MAX_MONTHLY_IT, NASPI_REFERENCE_WAGE_IT } from './seoTextConstants';
import { withCurrentCopyrightNotice } from './copyright';

const BASE_URL = 'https://frontaliereticino.ch';

/**
 * SpeakableSpecification for section landings and content pages.
 * Voice assistants and AI readers use this to identify key passages
 * for spoken answers and cited snippets.
 */
const SPEAKABLE_SECTION = {
 "@type": "SpeakableSpecification",
 "cssSelector": ["h1", "[data-speakable]", "article p:first-of-type"]
} as const;

const HOWTO_CALCULATOR = {
 "@context": "https://schema.org",
 "@type": "HowTo",
 "name": "Come calcolare lo stipendio netto da frontaliere Svizzera-Italia",
 "description": "Guida passo-passo per calcolare il tuo stipendio netto come lavoratore frontaliere usando il simulatore fiscale gratuito di Frontaliere Ticino.",
 "totalTime": "PT1M",
 "step": [
 { "@type": "HowToStep", "position": 1, "name": "Inserisci il salario lordo annuo", "text": "Inserisci il tuo salario lordo annuo in CHF nel campo dedicato.", "url": `${BASE_URL}/calcola-stipendio/` },
 { "@type": "HowToStep", "position": 2, "name": "Seleziona stato civile e figli", "text": "Scegli stato civile (celibe o nubile, coniugato, genitore solo) e numero di figli. Da questi dati dipende la tabella d'imposta: A, B, C o H per i vecchi frontalieri, R, S, T o U per i nuovi.", "url": `${BASE_URL}/calcola-stipendio/` },
 { "@type": "HowToStep", "position": 3, "name": "Scegli vecchio o nuovo frontaliere", "text": "Indica lo status fiscale verificato: attività qualificante come frontaliere tra il 31 dicembre 2018 e il 17 luglio 2023, Comune nell’elenco ufficiale e rientro in principio quotidiano. La data dell’ultimo contratto da sola non basta.", "url": `${BASE_URL}/calcola-stipendio/` },
 { "@type": "HowToStep", "position": 4, "name": "Analizza i risultati", "text": "Visualizza il dettaglio di imposta alla fonte, contributi sociali (AVS, AC, LAA, LPP), eventuale IRPEF italiana e stipendio netto mensile in CHF e EUR.", "url": `${BASE_URL}/calcola-stipendio/` }
 ]
 };

const SEO_PAGES_METADATA: Record<string, SEOMetadata> = {
 'direct-employers': {
  title: 'Pubblica gratis un’offerta di lavoro | Frontaliere Ticino',
  description: 'Piccole aziende e negozi pubblicano gratis un’offerta di lavoro in Ticino: accedi con Google, LinkedIn o email. Resta online finché non la togli.',
  keywords: 'pubblicare offerta lavoro ticino gratis, offerta lavoro negozio ticino, datore lavoro ticino, candidatura frontaliere',
  ogTitle: 'Pubblica gratis un’offerta di lavoro',
  ogDescription: 'Un modulo gratuito per i piccoli datori in Ticino: accedi, descrivi il posto e indica il link per candidarsi.',
  canonicalPath: '/pubblica-offerta-gratuita/',
  structuredData: {
   "@context": "https://schema.org",
   "@type": "WebPage",
   "name": "Pubblica gratis un’offerta di lavoro",
   "url": `${BASE_URL}/pubblica-offerta-gratuita/`,
   "description": "Modulo gratuito per pubblicare un’offerta di lavoro in Ticino su Frontaliere Ticino.",
   "inLanguage": "it",
   "isPartOf": { "@id": `${BASE_URL}/#website` },
   "publisher": { "@id": `${BASE_URL}/#organization` }
  }
 },
 'permanent-employers': {
  title: 'Aziende aperte a candidature spontanee | Frontaliere Ticino',
  description: 'Elenco pubblico di aziende individuate dal prospector perché raccolgono candidature spontanee. I segnali dei candidati sono secondari e non sono posti di lavoro aperti.',
  keywords: 'aziende candidature spontanee ticino, candidatura spontanea frontalieri, aziende svizzera italiana',
  ogTitle: 'Aziende aperte a candidature spontanee',
  ogDescription: 'Datori individuati dal prospector per le candidature spontanee. I segnali dei candidati sono secondari; questa pagina non annuncia posti aperti.',
  canonicalPath: '/aziende-candidature-spontanee/',
  structuredData: {
   "@context": "https://schema.org",
   "@type": "WebPage",
   "name": "Aziende aperte a candidature spontanee",
   "url": `${BASE_URL}/aziende-candidature-spontanee/`,
   "description": "Elenco di aziende individuate dal prospector per le candidature spontanee. Non è un elenco di posti aperti.",
   "inLanguage": "it",
   "isPartOf": { "@id": `${BASE_URL}/#website` },
   "publisher": { "@id": `${BASE_URL}/#organization` }
  }
 },
 'direct-employers-en': {
  title: 'Post a free job offer | Frontaliere Ticino',
  description: 'Small businesses and shops can post a Ticino job for free: sign in with Google, LinkedIn or email. The ad stays online until you remove it.',
  keywords: 'post free job Ticino, small employer Ticino, free job ad Ticino, cross-border worker jobs',
  ogTitle: 'Post a free job offer',
  ogDescription: 'A free form for small employers in Ticino: sign in, describe the job and add the application link.',
  canonicalPath: '/en/post-free-job/',
  structuredData: { "@context": "https://schema.org", "@type": "WebPage", "name": "Post a free job offer", "url": `${BASE_URL}/en/post-free-job/`, "description": "Free form to post a job in Ticino on Frontaliere Ticino.", "inLanguage": "en", "isPartOf": { "@id": `${BASE_URL}/#website` }, "publisher": { "@id": `${BASE_URL}/#organization` } }
 },
 'direct-employers-de': {
  title: 'Kostenloses Stellenangebot veröffentlichen | Frontaliere Ticino',
  description: 'Kleine Betriebe und Geschäfte veröffentlichen Stellen im Tessin kostenlos: Anmeldung mit Google, LinkedIn oder E-Mail. Online, bis Sie das Inserat entfernen.',
  keywords: 'kostenlose Stelle Tessin veröffentlichen, kleine Arbeitgeber Tessin, Stelle gratis inserieren, Jobs Grenzgänger',
  ogTitle: 'Kostenloses Stellenangebot veröffentlichen',
  ogDescription: 'Kostenloses Formular für kleine Arbeitgeber im Tessin: anmelden, Stelle beschreiben, Bewerbungslink angeben.',
  canonicalPath: '/de/kostenlose-stelle-veroeffentlichen/',
  structuredData: { "@context": "https://schema.org", "@type": "WebPage", "name": "Kostenloses Stellenangebot veröffentlichen", "url": `${BASE_URL}/de/kostenlose-stelle-veroeffentlichen/`, "description": "Kostenloses Formular zum Veröffentlichen einer Stelle im Tessin auf Frontaliere Ticino.", "inLanguage": "de", "isPartOf": { "@id": `${BASE_URL}/#website` }, "publisher": { "@id": `${BASE_URL}/#organization` } }
 },
 'direct-employers-fr': {
  title: 'Publier gratuitement une offre d’emploi | Frontaliere Ticino',
  description: 'Petites entreprises et commerces : publiez gratuitement une offre au Tessin. Connexion Google, LinkedIn ou e-mail. En ligne jusqu’à ce que vous la retiriez.',
  keywords: 'publier offre emploi gratuite Tessin, petit employeur Tessin, annonce gratuite Tessin, emploi frontalier',
  ogTitle: 'Publier gratuitement une offre d’emploi',
  ogDescription: 'Un formulaire gratuit pour les petits employeurs au Tessin : connectez-vous, décrivez le poste et indiquez le lien de candidature.',
  canonicalPath: '/fr/publier-offre-gratuite/',
  structuredData: { "@context": "https://schema.org", "@type": "WebPage", "name": "Publier gratuitement une offre d’emploi", "url": `${BASE_URL}/fr/publier-offre-gratuite/`, "description": "Formulaire gratuit pour publier une offre d’emploi au Tessin sur Frontaliere Ticino.", "inLanguage": "fr", "isPartOf": { "@id": `${BASE_URL}/#website` }, "publisher": { "@id": `${BASE_URL}/#organization` } }
 },
 'permanent-employers-en': {
  title: 'Employers open to spontaneous applications | Frontaliere Ticino',
  description: 'A public list of employers found by the prospector because they collect spontaneous applications. Candidate signals are secondary, and these are not open job positions.',
  keywords: 'Ticino employers spontaneous applications, cross-border job applications, Swiss employers',
  ogTitle: 'Employers open to spontaneous applications',
  ogDescription: 'Employers found by the prospector for spontaneous applications. Candidate signals are secondary; this page does not advertise open positions.',
  canonicalPath: '/en/employers-open-applications/',
  structuredData: { "@context": "https://schema.org", "@type": "WebPage", "name": "Employers open to spontaneous applications", "url": `${BASE_URL}/en/employers-open-applications/`, "description": "A list of employers found by the prospector for spontaneous applications. It is not a list of open positions.", "inLanguage": "en", "isPartOf": { "@id": `${BASE_URL}/#website` }, "publisher": { "@id": `${BASE_URL}/#organization` } }
 },
 'permanent-employers-de': {
  title: 'Unternehmen für Spontanbewerbungen | Frontaliere Ticino',
  description: 'Eine öffentliche Liste von Unternehmen, die Spontanbewerbungen prüfen können, von Kandidaten gemeldet und vom Team geprüft. Es handelt sich nicht um offene Stellen.',
  keywords: 'Unternehmen Tessin Spontanbewerbung, Grenzgänger Bewerbung, Schweizer Arbeitgeber',
  ogTitle: 'Unternehmen für Spontanbewerbungen',
  ogDescription: 'Vom Prospector für Spontanbewerbungen gefundene Arbeitgeber. Meldungen von Kandidaten sind zweitrangig; diese Seite enthält keine offenen Stellen.',
  canonicalPath: '/de/unternehmen-spontanbewerbung/',
  structuredData: { "@context": "https://schema.org", "@type": "WebPage", "name": "Unternehmen für Spontanbewerbungen", "url": `${BASE_URL}/de/unternehmen-spontanbewerbung/`, "description": "Liste von Unternehmen, die der Prospector für Spontanbewerbungen gefunden hat. Keine Liste offener Stellen.", "inLanguage": "de", "isPartOf": { "@id": `${BASE_URL}/#website` }, "publisher": { "@id": `${BASE_URL}/#organization` } }
 },
 'permanent-employers-fr': {
  title: 'Entreprises ouvertes aux candidatures spontanées | Frontaliere Ticino',
  description: 'Une liste publique d’entreprises pouvant examiner des candidatures spontanées, signalées par des candidats et vérifiées par l’équipe. Ce ne sont pas des postes ouverts.',
  keywords: 'entreprises Tessin candidatures spontanées, candidature frontalier, employeurs suisses',
  ogTitle: 'Entreprises ouvertes aux candidatures spontanées',
  ogDescription: 'Des employeurs trouvés par le prospector pour les candidatures spontanées. Les signalements des candidats sont secondaires ; cette page n’annonce pas de postes ouverts.',
  canonicalPath: '/fr/entreprises-candidatures-spontanees/',
  structuredData: { "@context": "https://schema.org", "@type": "WebPage", "name": "Entreprises ouvertes aux candidatures spontanées", "url": `${BASE_URL}/fr/entreprises-candidatures-spontanees/`, "description": "Liste d’entreprises trouvées par le prospector pour les candidatures spontanées. Ce n’est pas une liste de postes ouverts.", "inLanguage": "fr", "isPartOf": { "@id": `${BASE_URL}/#website` }, "publisher": { "@id": `${BASE_URL}/#organization` } }
 },
 calculator: {
    title: 'Frontalieri Svizzera 2026: calcolo netto',
 description: 'Frontalieri in Svizzera 2026: calcola il netto, confronta permessi G/B, guida fiscale Nuovo Accordo, LAMal, dogana. Simulatore ufficiale per nuovi e vecchi frontalieri.',
 keywords: 'frontalieri svizzera, frontalieri ticino, simulazione tasse nuovi frontalieri, vecchi frontalieri calcolo, calcolo tasse frontalieri, simulazione netto frontalieri, imposta alla fonte ticino, stipendio frontaliere svizzera, calcolo tasse frontalieri oltre 20 km, nuovo accordo frontalieri',
    ogTitle: 'Frontalieri Svizzera 2026: calcolo netto',
 ogDescription: 'La risorsa di riferimento per frontalieri in Svizzera: calcolo stipendio netto 2026, Nuovo Accordo fiscale, confronto permesso G/B, LAMal, dogana, oltre 700 articoli.',
 canonicalPath: '/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebSite",
 "@id": `${BASE_URL}/#website`,
 "name": "Frontaliere Ticino",
 "url": `${BASE_URL}/`,
 "description": "Strumento completo per frontalieri Svizzera-Italia: simulatore fiscale, pensione, guida e comparatori servizi",
 "inLanguage": ["it", "en", "de", "fr"],
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Simulatore Fiscale Frontalieri",
 "url": `${BASE_URL}/`,
 "description": "Stima imposte e netto dei lavoratori tra Svizzera e Italia secondo l'accordo fiscale del 2020, le regole transitorie e la situazione personale.",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": {
 "@type": "Offer",
 "price": "0",
 "priceCurrency": "CHF"
 },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
  {
  "@context": "https://schema.org",
  "@type": "Organization",
  "@id": "https://frontaliereticino.ch/#organization",
  "additionalType": "https://schema.org/NewsMediaOrganization",
  "name": "Frontaliere Ticino",
  "url": "https://frontaliereticino.ch/",
  "sameAs": [
   "https://www.facebook.com/frontaliereticino/",
   "https://www.linkedin.com/company/frontaliere-ticino/",
   "https://www.instagram.com/frontaliereticino/",
   "https://www.tiktok.com/@frontaliereticino",
   "https://www.threads.com/@frontaliereticino",
   "https://www.youtube.com/@frontaliereticino"
  ],
  "logo": {
   "@type": "ImageObject",
   "contentUrl": "https://frontaliereticino.ch/icons/icon-512x512.png",
   "url": "https://frontaliereticino.ch/icons/icon-512x512.png",
   "acquireLicensePage": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini",
   "copyrightNotice": "© 2024–2026 Frontaliere Ticino. Tutti i diritti riservati.",
   "license": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini",
   "creator": {
    "@type": "Organization",
    "@id": "https://frontaliereticino.ch/#organization",
    "name": "Frontaliere Ticino",
    "url": "https://frontaliereticino.ch/"
   },
   "creditText": "Frontaliere Ticino",
   "width": 512,
   "height": 512
  },
  "foundingDate": "2024",
  "contactPoint": {
   "@type": "ContactPoint",
   "contactType": "customer support",
   "url": "https://frontaliereticino.ch/contattaci/",
   "availableLanguage": [
    "Italian",
    "English",
    "German",
    "French"
   ]
  },
  "areaServed": [
   {
    "@type": "Country",
    "name": "Switzerland"
   },
   {
    "@type": "Country",
    "name": "Italy"
   }
  ],
  "correctionsPolicy": "https://frontaliereticino.ch/correzioni/",
  "ethicsPolicy": "https://frontaliereticino.ch/chi-siamo/#standard-giornalistici",
  "ownershipFundingInfo": "https://frontaliereticino.ch/chi-siamo/#finanziamento",
  "masthead": "https://frontaliereticino.ch/chi-siamo/#team",
  "verificationFactCheckingPolicy": "https://frontaliereticino.ch/metodologia/#fact-checking",
  "publishingPrinciples": "https://frontaliereticino.ch/metodologia/",
  "actionableFeedbackPolicy": "https://frontaliereticino.ch/contattaci/",
  "description": "La risorsa più completa per i lavoratori frontalieri tra Italia e Svizzera: simulatore fiscale, pensione, assicurazione sanitaria, cambio valuta e guide pratiche.",
  "knowsAbout": [
 "Cross-border worker taxation",
 "Swiss withholding tax",
 "Italian IRPEF",
 "LAMal health insurance",
 "Swiss pension system AVS LPP",
 "CHF EUR exchange rates",
 "Permit G Permit B",
 "Canton Ticino employment"
 ]
 },
{
  "@context": "https://schema.org",
  "@type": "FAQPage",
  "name": "Domande frequenti sui frontalieri tra Italia e Svizzera",
  "url": `${BASE_URL}/`,
  "inLanguage": "it",
  "mainEntity": [
   { "@type": "Question", "name": "Chi è frontaliere ai fini fiscali del nuovo accordo?", "acceptedAnswer": { "@type": "Answer", "text": "La definizione fiscale richiede residenza fiscale in un comune dell’elenco bilaterale entro 20 km dal confine, lavoro in Ticino, Grigioni o Vallese e rientro in linea di principio quotidiano. Per motivi professionali sono ammesse fino a 45 giornate senza rientro per anno civile. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
   { "@type": "Question", "name": "Chi può rientrare nel regime transitorio dei vecchi frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Rientra nel regime chi soddisfaceva la definizione fiscale di frontaliere e lavorava in Ticino, Grigioni o Vallese il 17 luglio 2023 oppure nel periodo dal 31 dicembre 2018 al 17 luglio 2023. L’ESTV precisa che non è previsto un periodo minimo di occupazione, ma devono sussistere le condizioni fiscali applicabili. Ai fini fiscali il rientro è in linea di principio quotidiano; il permesso G UE/AELS richiede invece il rientro almeno settimanale. Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’imposta alla fonte ordinaria e l’Italia riconosce il credito per l’imposta svizzera secondo le regole applicabili. Fonte: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
   { "@type": "Question", "name": "La data dell’ultimo contratto decide se sono vecchio o nuovo frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "No. La classificazione dipende dal possesso dei requisiti fiscali e dall’attività qualificante nel periodo previsto dall’accordo, non dalla sola data del contratto attuale. Verifica la storia lavorativa e le condizioni con l’autorità fiscale competente. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
   { "@type": "Question", "name": "Cambiare datore di lavoro fa perdere automaticamente il regime transitorio?", "acceptedAnswer": { "@type": "Answer", "text": "No, il cambio di datore non determina da solo la perdita del regime. L’ESTV chiarisce che può contare un periodo qualificante anche se non coincide con l’ultimo impiego; restano da verificare i requisiti fiscali e la documentazione del caso. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
   { "@type": "Question", "name": "Come pagano le imposte i nuovi frontalieri fiscali?", "acceptedAnswer": { "@type": "Answer", "text": "Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’aliquota ordinaria dell’imposta alla fonte. L’Italia assoggetta il reddito alle proprie regole e riconosce un credito per le imposte svizzere pagate, secondo le condizioni applicabili. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
   { "@type": "Question", "name": "L’80% è una ripartizione delle imposte tra Svizzera e Italia?", "acceptedAnswer": { "@type": "Answer", "text": "No. L’80% indica la quota dell’aliquota ordinaria svizzera applicata alla ritenuta dei nuovi frontalieri fiscali; non descrive una divisione del reddito o del gettito tra i due Paesi. L’Italia applica le proprie regole e riconosce il credito per l’imposta svizzera. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
   { "@type": "Question", "name": "Che cosa significa la franchigia di 10.000 euro per i frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "L’articolo 4 della legge italiana n. 83/2023 prevede, ai fini dell’imposizione italiana, una franchigia di 10.000 euro sui redditi da lavoro dipendente prodotti in Svizzera dai lavoratori frontalieri che rientrano nella definizione legale. Verifica requisiti e modalità di dichiarazione per la tua situazione: non è un rimborso automatico né una riduzione dell’imposta svizzera. Fonte Normattiva: https://www.normattiva.it/atto/caricaDettaglioAtto?atto.articolo.numero=4&atto.codiceRedazionale=23G00087&atto.dataPubblicazioneGazzetta=2023-06-30&bloccoAggiornamentoBreadCrumb=true&classica=true&dataVigenza=09%2F09%2F2026&generaTabId=true&tipoDettaglio=singolavigenza&title=lbl.dettaglioAtto" } },
   { "@type": "Question", "name": "Come si evita la doppia imposizione per i nuovi frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "L’Italia riconosce un credito per le imposte pagate in Svizzera sul reddito interessato. Il credito si determina secondo le regole fiscali italiane applicabili al caso concreto; non va confuso con un rimborso automatico dell’imposta svizzera. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
   { "@type": "Question", "name": "Il 2033 è la scadenza del regime dei vecchi frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "No. Il 2033 è l’ultimo anno fiscale per la compensazione finanziaria del 40% che i Cantoni svizzeri interessati versano all’Italia. Il documento ESTV non indica quella data come scadenza automatica dello status fiscale individuale. Fonte: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
   { "@type": "Question", "name": "La fascia dei 20 km si misura dalla mia abitazione?", "acceptedAnswer": { "@type": "Answer", "text": "Ai fini dell’accordo conta la residenza fiscale in un comune incluso nell’elenco bilaterale ufficiale dei comuni della zona di 20 km, non una misura dal singolo indirizzo. La presenza nell’elenco, da sola, non basta: devono essere soddisfatte anche le altre condizioni fiscali. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
   { "@type": "Question", "name": "Il permesso G e lo status fiscale di frontaliere sono la stessa cosa?", "acceptedAnswer": { "@type": "Answer", "text": "No. Per i cittadini UE/AELS il permesso G riguarda residenza all’estero, lavoro in Svizzera e rientro almeno settimanale; non prevede una zona di frontiera. La definizione fiscale dell’accordo Italia–Svizzera ha requisiti distinti, tra cui comune nell’elenco dei 20 km e rientro in linea di principio quotidiano. Fonti: https://www.sem.admin.ch/sem/it/home/themen/aufenthalt/eu_efta/ausweis_g_eu_efta.html https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
   { "@type": "Question", "name": "Quanti giorni posso non rientrare in Italia per lavoro?", "acceptedAnswer": { "@type": "Answer", "text": "Per la definizione fiscale dell’accordo è ammesso non rientrare ogni giorno per motivi professionali fino a 45 giorni per anno civile. Se il limite è superato, secondo l’ESTV si perde lo status di frontaliere ai sensi dell’accordo per quell’anno. Fonte: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
   { "@type": "Question", "name": "Come si esercita il diritto di opzione tra LAMal e copertura italiana?", "acceptedAnswer": { "@type": "Answer", "text": "Il diritto di opzione dipende da cittadinanza, residenza e situazione assicurativa. I frontalieri UE/AELS/UK con permesso G sono soggetti all’obbligo assicurativo svizzero dall’inizio del contratto; chi può assicurarsi nel Paese di residenza deve presentare una domanda formale di esenzione all’autorità del Cantone di lavoro entro tre mesi. L’esercizio tacito non è valido. Fonte UFSP/BAG: https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera" } },
   { "@type": "Question", "name": "Dove verifico l’imposta alla fonte applicabile al mio caso?", "acceptedAnswer": { "@type": "Answer", "text": "Consulta le tabelle ufficiali dell’anno fiscale e del Cantone di lavoro. In Ticino le tariffe dipendono dalla categoria applicabile e dai dati personali; per lo status previsto dall’accordo verifica anche i requisiti fiscali. Il simulatore offre una stima e non sostituisce la decisione dell’autorità. Fonte Canton Ticino: https://www4.ti.ch/index.php?id=64917" } }
  ]
 }
 ]
 },

 petition: {
 title: 'Petizione dosso Stabio-Gaggiolo: chiediamo una soluzione sicura',
 description: 'Segnalazioni di code dopo il valico di Gaggiolo: chiediamo dati, valutazione tecnica e rimozione o abbassamento del dosso se sicuro.',
 keywords: 'petizione dosso Stabio Gaggiolo, traffico frontalieri, code dogana Gaggiolo, via Gaggiolo, traffico Stabio',
 ogTitle: 'Petizione per il dosso alla dogana di Stabio',
 ogDescription: 'Chiediamo una verifica tecnica e una soluzione che riduca le code senza compromettere la sicurezza.',
 h1: 'Petizione per una dogana di Stabio più scorrevole',
 canonicalPath: '/petizione-dosso-stabio/',
 structuredData: {
  "@context": "https://schema.org",
  "@type": "WebPage",
  "name": "Petizione per il dosso alla dogana di Stabio-Gaggiolo",
  "url": `${BASE_URL}/petizione-dosso-stabio/`,
  "description": "Segnalazioni di code dopo il valico di Gaggiolo: chiediamo dati, valutazione tecnica e rimozione o abbassamento del dosso se sicuro.",
  "inLanguage": "it",
  "isPartOf": { "@id": `${BASE_URL}/#website` },
  "publisher": { "@id": `${BASE_URL}/#organization` }
 }
 },

 petitionEn: {
 title: 'Stabio-Gaggiolo speed-bump petition: we ask for a safe solution',
 description: 'Reports of queues after the Gaggiolo crossing: we ask for data, a technical review and removal or lowering of the bump if safe.',
 keywords: 'Stabio Gaggiolo speed bump petition, cross-border traffic, Gaggiolo customs queues, Stabio traffic',
 ogTitle: 'Petition about the speed bump at Stabio customs',
 ogDescription: 'We ask for a technical review and a solution that reduces queues without compromising safety.',
 h1: 'A smoother Stabio customs crossing: sign the petition',
 canonicalPath: '/en/stabio-speed-bump-petition/',
 structuredData: {
  "@context": "https://schema.org",
  "@type": "WebPage",
  "name": "Petition about the Stabio-Gaggiolo speed bump",
  "url": `${BASE_URL}/en/stabio-speed-bump-petition/`,
  "description": "Reports of queues after the Gaggiolo crossing: we ask for data, a technical review and removal or lowering of the bump if safe.",
  "inLanguage": "en",
  "isPartOf": { "@id": `${BASE_URL}/#website` },
  "publisher": { "@id": `${BASE_URL}/#organization` }
 }
 },

 petitionDe: {
 title: 'Petition zur Schwelle Stabio-Gaggiolo: Wir fordern eine sichere Lösung',
 description: 'Meldungen über Staus nach dem Grenzübergang Gaggiolo: Wir fordern Daten, eine technische Prüfung und eine Entfernung oder Absenkung, falls sicher.',
 keywords: 'Petition Schwelle Stabio Gaggiolo, Grenzverkehr, Stau Zoll Gaggiolo, Verkehr Stabio',
 ogTitle: 'Petition zur Verkehrsschwelle am Zoll Stabio',
 ogDescription: 'Wir fordern eine technische Prüfung und eine Lösung, die Staus verringert, ohne die Sicherheit zu beeinträchtigen.',
 h1: 'Ein fliessenderer Grenzübergang Stabio: Petition unterschreiben',
 canonicalPath: '/de/petition-geschwindigkeitsrampe-stabio/',
 structuredData: {
  "@context": "https://schema.org",
  "@type": "WebPage",
  "name": "Petition zur Schwelle am Grenzübergang Stabio-Gaggiolo",
  "url": `${BASE_URL}/de/petition-geschwindigkeitsrampe-stabio/`,
  "description": "Meldungen über Staus nach dem Grenzübergang Gaggiolo: Wir fordern Daten, eine technische Prüfung und eine Entfernung oder Absenkung, falls sicher.",
  "inLanguage": "de",
  "isPartOf": { "@id": `${BASE_URL}/#website` },
  "publisher": { "@id": `${BASE_URL}/#organization` }
 }
 },

 petitionFr: {
 title: 'Pétition dos-d’âne Stabio-Gaggiolo : pour une solution sûre',
 description: 'Signalements de files après le passage de Gaggiolo : nous demandons des données, une expertise technique et le retrait ou l’abaissement si possible.',
 keywords: 'pétition dos-d’âne Stabio Gaggiolo, trafic frontalier, files douane Gaggiolo, trafic Stabio',
 ogTitle: 'Pétition sur le dos-d’âne à la douane de Stabio',
 ogDescription: 'Nous demandons une expertise technique et une solution qui réduise les files sans compromettre la sécurité.',
 h1: 'Un passage de Stabio plus fluide : signez la pétition',
 canonicalPath: '/fr/petition-dos-d-ane-stabio/',
 structuredData: {
  "@context": "https://schema.org",
  "@type": "WebPage",
  "name": "Pétition sur le dos-d’âne du passage Stabio-Gaggiolo",
  "url": `${BASE_URL}/fr/petition-dos-d-ane-stabio/`,
  "description": "Signalements de files après le passage de Gaggiolo : nous demandons des données, une expertise technique et le retrait ou l’abaissement si possible.",
  "inLanguage": "fr",
  "isPartOf": { "@id": `${BASE_URL}/#website` },
  "publisher": { "@id": `${BASE_URL}/#organization` }
 }
 },

 // ─── SEO landings: salary presets (long-tail) ─────────────,

 'glossario-impostaAllaFonte': {
 title: 'Imposta alla fonte | Glossario Frontalieri',
 description: 'Definizione di imposta alla fonte (Ticino) per frontalieri: come funziona, cosa incide sul netto e come leggerla in busta paga.',
 keywords: 'imposta alla fonte ticino, franchigia frontalieri, tabella imposta alla fonte, netto frontalieri',
 ogTitle: 'Imposta alla fonte — Glossario Frontalieri',
 ogDescription: 'Cos\'è l\'imposta alla fonte in Ticino e perché conta per lo stipendio netto dei frontalieri.',
 canonicalPath: '/glossario-frontaliere/imposta-alla-fonte/',
 structuredData: [
 {
 '@context': 'https://schema.org',
 '@type': 'DefinedTerm',
 name: 'Imposta alla fonte',
 description: 'Imposta alla fonte (Quellensteuer): trattenuta fiscale mensile applicata dal datore di lavoro svizzero direttamente sullo stipendio lordo dei frontalieri, con aliquote 2026 progressive da circa 0% a oltre il 24% secondo la tabella A, B, C o H.',
 url: `${BASE_URL}/glossario-frontaliere/imposta-alla-fonte/`,
 inDefinedTermSet: { '@type': 'DefinedTermSet', name: 'Glossario Frontalieri', url: `${BASE_URL}/glossario-frontaliere/` },
 },
 {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: [
 { '@type': 'Question', name: "Cos'è l'imposta alla fonte per i frontalieri in Ticino?", acceptedAnswer: { '@type': 'Answer', text: "L'imposta alla fonte (Quellensteuer) è la trattenuta fiscale che il datore di lavoro svizzero preleva ogni mese direttamente dallo stipendio lordo del frontaliere e versa al Canton Ticino. Sostituisce la dichiarazione dei redditi cantonale per chi non è residente e copre imposte federali, cantonali e comunali. Per il 2026, con il nuovo accordo Italia-Svizzera, i nuovi frontalieri pagano l'80% dell'aliquota ordinaria (riduzione del 20%)." } },
 { '@type': 'Question', name: "Come si calcola l'imposta alla fonte in Canton Ticino?", acceptedAnswer: { '@type': 'Answer', text: "La tariffa dipende dalla categoria applicabile, dal reddito e dai dati personali. Consulta la tabella ufficiale cantonale dell'anno corrente; non attribuire una riduzione fissa in punti percentuali per figlio." } },
 { '@type': 'Question', name: "Qual è la differenza tra imposta alla fonte e IRPEF per un frontaliere?", acceptedAnswer: { '@type': 'Answer', text: "L’imposta alla fonte svizzera è trattenuta dal datore sul salario; l’IRPEF è l’imposta italiana sul reddito. I nuovi frontalieri fiscali sono soggetti a entrambe, con credito italiano per le imposte svizzere. Sul salario coperto dall’articolo 9, i vecchi frontalieri qualificati sono invece tassati esclusivamente in Svizzera. La sola data dell’ultimo contratto non distingue i due regimi. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { '@type': 'Question', name: "Le tabelle dell'imposta alla fonte cambiano ogni anno?", acceptedAnswer: { '@type': 'Answer', text: "Per ogni anno fiscale va consultato il tariffario cantonale applicabile alla propria situazione. Per i nuovi frontalieri fiscali si applica l’80% dell’imposta alla fonte ordinaria: è una riduzione del 20%, non dell’80%. Verifica sul cedolino che il datore abbia usato la tariffa corretta per status e situazione familiare. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { '@type': 'Question', name: "Posso chiedere un rimborso dell'imposta alla fonte?", acceptedAnswer: { '@type': 'Answer', text: "Una trattenuta errata va distinta dalla richiesta di deduzioni aggiuntive: verifica conteggio e termini di correzione con datore e autorità cantonale. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { '@type': 'Question', name: "Qual è il regime dell'accordo fiscale Italia-Svizzera applicato dal 2024?", acceptedAnswer: { '@type': 'Answer', text: "Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’aliquota ordinaria dell’imposta alla fonte; l’Italia tassa il reddito concedendo il credito per l’imposta svizzera. L’80% non è una ripartizione del gettito tra i due Paesi. I vecchi frontalieri che soddisfano l’articolo 9 mantengono la tassazione esclusiva svizzera sul salario interessato. Il regime non termina automaticamente nel 2033 o nel 2034: il 2033 è l’ultimo anno fiscale dei ristorni svizzeri all’Italia. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } }
 ],
 speakable: SPEAKABLE_SECTION,
 }
 ],
 },

 'glossario-irpef': {
 title: 'IRPEF | Glossario Frontalieri',
 description: 'Definizione di IRPEF per frontalieri: base imponibile, scaglioni, addizionali e credito d\'imposta nel contesto Svizzera–Italia.',
 keywords: 'irpef frontalieri, scaglioni irpef 2026, addizionale regionale comunale, credito imposta',
 ogTitle: 'IRPEF — Glossario Frontalieri',
 ogDescription: 'Cos\'è l\'IRPEF e come si applica ai frontalieri con il nuovo accordo.',
 canonicalPath: '/glossario-frontaliere/irpef/',
 structuredData: [
 { '@context': 'https://schema.org', '@type': 'DefinedTerm', name: 'IRPEF', description: 'IRPEF: imposta sul reddito delle persone fisiche in Italia. Per i frontalieri 2026, scaglioni dal 23% al 43% con franchigia di €10.000.', url: `${BASE_URL}/glossario-frontaliere/irpef/`, inDefinedTermSet: { '@type': 'DefinedTermSet', name: 'Glossario Frontalieri', url: `${BASE_URL}/glossario-frontaliere/` } },
 {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: [
 { '@type': 'Question', name: "Cos'è l'IRPEF e perché riguarda anche i frontalieri?", acceptedAnswer: { '@type': 'Answer', text: "L’IRPEF è l’imposta italiana sul reddito delle persone fisiche. Riguarda il salario svizzero dei nuovi frontalieri fiscali perché l’accordo prevede imposizione italiana con credito per l’imposta svizzera. Il salario dei vecchi frontalieri qualificati dall’articolo 9 resta invece soggetto alla sola imposizione svizzera. Non basta una data di assunzione per stabilire il regime. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { '@type': 'Question', name: "Quali sono gli scaglioni IRPEF 2026 per un frontaliere?", acceptedAnswer: { '@type': 'Answer', text: "Nel 2026 gli scaglioni IRPEF italiani sono: 23% fino a €28.000, 33% tra €28.000 e €50.000, 43% oltre €50.000. A questi si sommano addizionale regionale (1,23%–3,33%) e comunale (0–0,9%). Per i nuovi frontalieri, i primi €10.000 di reddito svizzero convertito in EUR sono esenti grazie alla franchigia." } },
 { '@type': 'Question', name: "Come si dichiara il reddito svizzero nel 730 o nel Redditi PF?", acceptedAnswer: { '@type': 'Answer', text: "Nel modello 730 un nuovo frontaliere indica lo stipendio svizzero nel quadro C con il codice 4, per intero: i 10.000 euro di franchigia li toglie chi calcola l'imposta. Il credito per l'imposta svizzera va nel quadro G, rigo G4. Il quadro CE serve solo a chi usa il modello Redditi Persone fisiche. Chi sceglie l'imposta sostitutiva italiana pari al 25% di quella svizzera, possibile solo in alcuni comuni, compila invece il rigo M38. In Ticino chi sceglie questa opzione paga il 100% dell'imposta alla fonte, non l'80%: su 100 franchi di imposta ordinaria, 100 in Ticino e 25 in Italia. Istruzioni: https://www.agenziaentrate.gov.it/portale/documents/d/guest/730_-istruzioni_2026" } },
 { '@type': 'Question', name: "Come funziona il credito d'imposta per la doppia tassazione?", acceptedAnswer: { '@type': 'Answer', text: "Il credito d'imposta permette di detrarre dall'IRPEF italiana le imposte già pagate in Svizzera sullo stesso reddito. Il credito è limitato alla quota di IRPEF proporzionalmente riferita al reddito estero. In pratica si paga la differenza tra IRPEF italiana teorica e imposta alla fonte svizzera effettivamente versata, evitando la doppia imposizione come previsto dalla Convenzione contro le doppie imposizioni." } },
 { '@type': 'Question', name: "Cos'è l'acconto IRPEF e devo pagarlo anche come frontaliere?", acceptedAnswer: { '@type': 'Answer', text: "Sì. L'acconto IRPEF è un anticipo sulle tasse dell'anno in corso, pari al 100% dell'imposta dell'anno precedente (se superiore a €51,65), diviso in due rate: 40% a giugno e 60% a novembre. I nuovi frontalieri sono soggetti all'acconto a partire dal secondo anno di dichiarazione. Se non si paga, si applicano sanzioni e interessi." } },
 { '@type': 'Question', name: "Il vecchio frontaliere paga IRPEF sul reddito svizzero?", acceptedAnswer: { '@type': 'Answer', text: "I vecchi frontalieri qualificati non pagano IRPEF italiana sul salario svizzero coperto dall’articolo 9; altri redditi e obblighi di monitoraggio vanno valutati separatamente. I nuovi frontalieri fiscali dichiarano il reddito anche in Italia con credito per l’imposta svizzera. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } }
 ],
 speakable: SPEAKABLE_SECTION,
 }
 ],
 },

 'glossario-franchigia': {
 title: 'Franchigia | Glossario Frontalieri',
 description: 'Definizione di franchigia (es. 10.000€ per nuovi frontalieri): come influisce su imponibile, IRPEF e tasse complessive.',
 keywords: 'franchigia 10000 nuovi frontalieri, imponibile irpef, accordo frontalieri 2020',
 ogTitle: 'Franchigia — Glossario Frontalieri',
 ogDescription: 'Cos\'è la franchigia e come influisce sulle tasse dei frontalieri.',
 canonicalPath: '/glossario-frontaliere/franchigia/',
 structuredData: [
 { '@context': 'https://schema.org', '@type': 'DefinedTerm', name: 'Franchigia', description: "Franchigia italiana fino a 10.000 € per redditi di lavoro dipendente qualificati, se ricorrono i requisiti dell'articolo 4 della legge 83/2023.", url: `${BASE_URL}/glossario-frontaliere/franchigia/`, inDefinedTermSet: { '@type': 'DefinedTermSet', name: 'Glossario Frontalieri', url: `${BASE_URL}/glossario-frontaliere/` } },
 {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: [
 { '@type': 'Question', name: "Cos'è la franchigia di €10.000 per i nuovi frontalieri?", acceptedAnswer: { '@type': 'Answer', text: "L'articolo 4 della legge 83/2023 fissa a 10.000 € la soglia esclusa dall'imposizione per redditi di lavoro dipendente qualificati, se ricorrono i requisiti previsti; non è una franchigia determinata dalla sola data di assunzione. Fonte: https://documenti.camera.it/leg19/dossier/testi/FI0093.htm" } },
 { '@type': 'Question', name: "Chi può usufruire della franchigia €10.000?", acceptedAnswer: { '@type': 'Answer', text: "La franchigia di 10.000 euro riguarda i redditi di lavoro dipendente prestato continuativamente e come oggetto esclusivo del rapporto in zone di frontiera o paesi limitrofi da residenti italiani, alle condizioni dell’articolo 4 della legge 83/2023. Non è limitata ai soli comuni entro 20 km. I vecchi frontalieri qualificati non ne hanno bisogno per il salario già esente da imposizione italiana ai sensi dell’articolo 9. https://documenti.camera.it/leg19/dossier/testi/FI0093.htm" } },
 { '@type': 'Question', name: "Come si applica in pratica la franchigia in dichiarazione?", acceptedAnswer: { '@type': 'Answer', text: "L'applicazione in dichiarazione dipende dalla categoria di reddito e dai requisiti previsti dall'articolo 4 della legge 83/2023. Verifica il quadro e le modalità con le istruzioni dell'Agenzia delle Entrate o con un professionista." } },
 { '@type': 'Question', name: "La franchigia vale anche per la tredicesima e i bonus?", acceptedAnswer: { '@type': 'Answer', text: "La franchigia si applica al reddito qualificato secondo la legge italiana; per includere tredicesima, bonus o altre voci occorre verificare come rientrano nel reddito di lavoro dipendente e nell'imponibile dichiarato." } },
 { '@type': 'Question', name: "Se vivo oltre 20 km dal confine posso usare la franchigia?", acceptedAnswer: { '@type': 'Answer', text: "La distanza oltre i 20 km non esclude da sola la franchigia. L’articolo 4 della legge 83/2023 riguarda il lavoro dipendente prestato continuativamente e come oggetto esclusivo in zone di frontiera o Paesi limitrofi da residenti italiani. Verifica queste condizioni: sono distinte dalla definizione fiscale dell’accordo frontalieri. https://documenti.camera.it/leg19/dossier/testi/FI0093.htm" } },
 { '@type': 'Question', name: "La franchigia verrà mantenuta anche negli anni successivi?", acceptedAnswer: { '@type': 'Answer', text: "La franchigia di 10.000 € deriva dall'articolo 4 della legge italiana 83/2023, non dall'accordo bilaterale in sé. Verifica l'ambito di applicazione e l'importo vigente con le istruzioni fiscali italiane." } }
 ],
 speakable: SPEAKABLE_SECTION,
 }
 ],
 },

 'glossario-ristorni': {
 title: 'Ristorni | Glossario Frontalieri',
 description: 'Definizione di ristorni fiscali: cosa sono, come funzionano tra Svizzera e comuni italiani di confine e perché sono rilevanti nel dibattito 2026.',
 keywords: 'ristorni frontalieri, comuni confine ticino, tassa salute ristorni',
 ogTitle: 'Ristorni — Glossario Frontalieri',
 ogDescription: 'Cosa sono i ristorni fiscali e perché contano per i frontalieri.',
 canonicalPath: '/glossario-frontaliere/ristorni/',
 structuredData: [
 { '@context': 'https://schema.org', '@type': 'DefinedTerm', name: 'Ristorni fiscali', description: 'Ristorni fiscali: compensazione del 40% dell\'imposta lorda dei frontalieri dell\'art. 9, versata dai Cantoni all\'Italia fino all\'anno fiscale 2033.', url: `${BASE_URL}/glossario-frontaliere/ristorni/`, inDefinedTermSet: { '@type': 'DefinedTermSet', name: 'Glossario Frontalieri', url: `${BASE_URL}/glossario-frontaliere/` } },
 {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: [
 { '@type': 'Question', name: "Cosa sono i ristorni fiscali per i frontalieri?", acceptedAnswer: { '@type': 'Answer', text: "I ristorni fiscali sono somme che i Cantoni Grigioni, Ticino e Vallese versano all'Italia a beneficio dei Comuni di frontiera. L'Accordo 2020 prevede il 40% dell'imposta lorda dei frontalieri dell'art. 9, fino all'anno fiscale 2033. Il pagamento avviene su un conto di Tesoreria intestato al MEF e le autorità italiane trasferiscono le somme ai Comuni." } },
 { '@type': 'Question', name: "Chi riceve i ristorni: i frontalieri o i comuni?", acceptedAnswer: { '@type': 'Answer', text: "I comuni italiani di frontiera, non i singoli frontalieri. Il comune usa i ristorni per finanziare infrastrutture e servizi locali (scuole, strade, trasporti, servizi sociali). Il frontaliere non riceve denaro direttamente, ma beneficia indirettamente attraverso migliori servizi nel proprio comune di residenza. Alcuni comuni hanno azzerato l'addizionale IRPEF grazie ai ristorni." } },
 { '@type': 'Question', name: "I ristorni cambiano con l’accordo fiscale Italia-Svizzera del 2020?", acceptedAnswer: { '@type': 'Answer', text: "L’articolo 9 prevede una compensazione all’Italia pari al 40% del gettito sui vecchi frontalieri fino all’anno fiscale 2033, senza riduzione graduale della percentuale. Dopo tale anno la Svizzera conserva il gettito. Questo non fa passare automaticamente i vecchi frontalieri al regime concorrente. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { '@type': 'Question', name: "Quali comuni italiani ricevono i ristorni?", acceptedAnswer: { '@type': 'Answer', text: "I Cantoni Ticino, Grigioni e Vallese versano all'Italia il 40% dell'imposta dei vecchi frontalieri, fino all'anno fiscale 2033. Le autorità italiane trasferiscono poi le somme ai comuni di confine. Non è un rimborso per chi lavora." } },
 { '@type': 'Question', name: "Quanto valgono complessivamente i ristorni annui?", acceptedAnswer: { '@type': 'Answer', text: "L'Accordo fissa una percentuale, non un importo: il 40% dell'imposta lorda dei frontalieri dell'art. 9, fino all'anno fiscale 2033. Le somme dipendono dal gettito dei Cantoni. Lo Stato italiano garantisce inoltre ai Comuni di frontiera 89 milioni di euro l'anno (L. 83/2023 art. 10)." } },
 { '@type': 'Question', name: "I ristorni riguardano anche i nuovi frontalieri?", acceptedAnswer: { '@type': 'Answer', text: "No. Per i nuovi frontalieri la Svizzera applica l'80% dell'imposta alla fonte ordinaria e non è prevista alcuna compensazione: l'Italia tassa il reddito con credito per l'imposta svizzera." } }
 ],
 speakable: SPEAKABLE_SECTION,
 }
 ],
 },

 'glossario-lamal': {
 title: 'LAMal | Glossario Frontalieri',
 description: 'Definizione di LAMal: assicurazione sanitaria obbligatoria svizzera, premi, franchigie e modelli per frontalieri.',
 keywords: 'lamal frontalieri, cassa malati ticino, franchigia assicurazione svizzera',
 ogTitle: 'LAMal — Glossario Frontalieri',
 ogDescription: 'Cos\'è LAMal e come scegliere franchigia e modello assicurativo.',
 canonicalPath: '/glossario-frontaliere/lamal/',
 structuredData: [
 { '@context': 'https://schema.org', '@type': 'DefinedTerm', name: 'LAMal', description: 'LAMal: assicurazione malattia obbligatoria svizzera. Copre cure mediche, ospedaliere e farmaci. Per residenti in Italia si applicano premi per Paese di domicilio, modello standard e franchigia ordinaria.', url: `${BASE_URL}/glossario-frontaliere/lamal/`, inDefinedTermSet: { '@type': 'DefinedTermSet', name: 'Glossario Frontalieri', url: `${BASE_URL}/glossario-frontaliere/` } },
 {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: [
 { '@type': 'Question', name: "Cos'è la LAMal e perché riguarda i frontalieri?", acceptedAnswer: { '@type': 'Answer', text: "LAMal (Loi fédérale sur l'Assurance Maladie) è l'assicurazione sanitaria obbligatoria svizzera. Copre cure mediche, ospedaliere e farmaci. I frontalieri con permesso G devono assicurarsi entro 3 mesi dall'inizio del lavoro in Svizzera: possono scegliere LAMal svizzera oppure esercitare il diritto di opzione (opting-out) per il Servizio Sanitario Nazionale italiano." } },
 { '@type': 'Question', name: "Quanto costa la LAMal per un frontaliere in Ticino nel 2027?", acceptedAnswer: { '@type': 'Answer', text: "Per i frontalieri residenti in Italia valgono i premi LAMal del Paese di domicilio, non quelli del Cantone di lavoro. La tabella ufficiale UFSP 2027 per l’Italia riporta 14 assicuratori e premi distinti per età e infortuni. Per adulti da 26 anni, senza infortuni, dal 1° gennaio 2027 i premi mensili vanno da CHF 306.90 a CHF 509.40 (nel 2026: da CHF 279 a CHF 487.20); la franchigia ordinaria è CHF 300 (CHF 0 per bambini). Non si possono scegliere franchigie opzionali o modelli HMO/Telmed. Fonte: https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf (2027), https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf (2026)" } },
 { '@type': 'Question', name: "Cos'è il diritto di opzione e quando conviene?", acceptedAnswer: { '@type': 'Answer', text: "I cittadini UE residenti in Italia che hanno diritto di opzione possono chiedere l’esenzione dalla LAMal all’autorità competente del Cantone di lavoro entro tre mesi dall’inizio dell’attività. La domanda deve essere formale: la sola iscrizione al SSN non basta. La scelta non si modifica liberamente. Per chi era assicurato LAMal, la nascita di un figlio può consentire un nuovo esercizio entro tre mesi, secondo la situazione familiare: verificare prima con il Cantone e l’ASL. Fonte: UFSP, https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera" } },
 { '@type': 'Question', name: "Come si sceglie la franchigia LAMal più conveniente?", acceptedAnswer: { '@type': 'Answer', text: "La scelta dipende dal Paese di residenza. Per chi risiede in Italia la franchigia LAMal è quella ordinaria: CHF 300 per adulti e giovani adulti, CHF 0 per bambini. Non sono disponibili franchigie opzionali né modelli HMO o Telmed. Chi risiede in Svizzera può invece confrontare le franchigie opzionali offerte, considerando insieme premio e spese sanitarie a proprio carico. Fonte: https://www.bag.admin.ch/it/assicurazione-malattie-forme-particolari-dassicurazione" } },
 { '@type': 'Question', name: "Qual è la differenza tra LAMal e LAMal complementare?", acceptedAnswer: { '@type': 'Answer', text: "La LAMal di base (obbligatoria) copre cure ambulatoriali, ospedaliere in reparto comune cantonale, farmaci LS e maternità. La LAMal complementare (LCA, facoltativa) aggiunge reparto semi-privato o privato in ospedale, medicine alternative, occhiali, dentista. I premi complementari variano da CHF 30 a CHF 400/mese e richiedono questionario sanitario di adesione." } },
 { '@type': 'Question', name: "Posso cambiare cassa malati LAMal ogni anno?", acceptedAnswer: { '@type': 'Answer', text: "Sì. La LAMal di base si può disdire entro il 30 novembre per cambiare cassa dal 1° gennaio successivo. La disdetta va inviata con raccomandata. Il cambio non comporta esami sanitari (franchise dei premi) perché la LAMal di base è obbligatoria e non discriminante. La LAMal complementare invece può rifiutare l'adesione in base allo stato di salute." } }
 ],
 speakable: SPEAKABLE_SECTION,
 },
 ],
 },

 'glossario-cmu': {
 title: 'CMU | Glossario Frontalieri',
 description: 'Definizione di CMU (assicurazione sanitaria francese) nel contesto dei frontalieri: differenze rispetto a LAMal e SSN.',
 keywords: 'cmu frontalieri, lamal vs cmu, assicurazione sanitaria frontalieri',
 ogTitle: 'CMU — Glossario Frontalieri',
 ogDescription: 'Cos\'è la CMU e in cosa differisce da LAMal per i frontalieri.',
 canonicalPath: '/glossario-frontaliere/cmu/',
 structuredData: [
 { '@context': 'https://schema.org', '@type': 'DefinedTerm', name: 'CMU', description: 'CMU (Couverture Maladie Universelle): assicurazione sanitaria pubblica francese, alternativa a LAMal per frontalieri in Francia.', url: `${BASE_URL}/glossario-frontaliere/cmu/`, inDefinedTermSet: { '@type': 'DefinedTermSet', name: 'Glossario Frontalieri', url: `${BASE_URL}/glossario-frontaliere/` } },
 {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: [
 { '@type': 'Question', name: "Cos'è la CMU e quando si applica ai frontalieri?", acceptedAnswer: { '@type': 'Answer', text: "La CMU (Couverture Maladie Universelle, oggi PUMa — Protection Universelle Maladie) è il sistema sanitario pubblico francese. Si applica ai frontalieri residenti in Francia che lavorano in Svizzera e scelgono il diritto di opzione: invece di pagare la LAMal svizzera si iscrivono al sistema francese e versano ogni anno all’Urssaf l’8% dei propri redditi di due anni prima, oltre una franchigia pari al 25% del massimale annuo della sicurezza sociale francese (12.015 euro nel 2026, 12.225 euro annunciati per il 2027)." } },
 { '@type': 'Question', name: "La CMU riguarda anche i frontalieri italiani?", acceptedAnswer: { '@type': 'Answer', text: "No. La CMU è esclusivamente francese. I frontalieri italiani residenti in Italia hanno un'alternativa differente: il diritto di opzione verso il SSN (Servizio Sanitario Nazionale) italiano. La differenza con la Francia è che in Italia il SSN è finanziato tramite fiscalità generale e non richiede un contributo aggiuntivo dedicato." } },
 { '@type': 'Question', name: "Meglio LAMal o SSN per un frontaliere italiano?", acceptedAnswer: { '@type': 'Answer', text: "Il diritto di opzione dipende da cittadinanza e domicilio. Chi ne beneficia e sceglie il SSN deve chiedere formalmente l’esenzione alla competente autorità del Cantone di lavoro entro tre mesi dall’inizio del contratto; la sola iscrizione al SSN non basta. La scelta non si modifica liberamente: eventuali nuovi eventi vanno verificati con il Cantone. Durante un soggiorno temporaneo in Svizzera, chi ha diritto a usare la TEAM può ricevere cure medicalmente necessarie nel sistema pubblico, tenendo conto della natura delle cure e della durata del soggiorno, alle condizioni e ai costi previsti per gli assicurati locali. Non si tratta soltanto di emergenze e non è garantita la gratuità. La TEAM non copre viaggi effettuati per ricevere cure programmate, cure private o rimpatrio; le cure programmate e la copertura nel Paese di residenza seguono procedure distinte da verificare prima con ASL e assicuratore. L’ammissibilità dipende anche da affiliazione e cittadinanza: non basta presumere che ogni tessera sia utilizzabile in Svizzera. Gli assicurati LAMal domiciliati in Italia ricevono dalla cassa malati il modulo S1, da registrare presso l’istituzione sanitaria competente in Italia, per accedere alle prestazioni secondo le regole del Paese di domicilio. https://employment-social-affairs.ec.europa.eu/policies-and-activities/moving-working-europe/eu-social-security-coordination/european-health-insurance-card_en" } },
 { '@type': 'Question', name: "Come si attiva il diritto di opzione verso il SSN?", acceptedAnswer: { '@type': 'Answer', text: "I cittadini UE residenti in Italia che hanno diritto di opzione possono chiedere l’esenzione dalla LAMal all’autorità competente del Cantone di lavoro entro tre mesi dall’inizio dell’attività. La domanda deve essere formale: la sola iscrizione al SSN non basta. La scelta non si modifica liberamente. Per chi era assicurato LAMal, la nascita di un figlio può consentire un nuovo esercizio entro tre mesi, secondo la situazione familiare: verificare prima con il Cantone e l’ASL. Fonte: UFSP, https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera" } },
 { '@type': 'Question', name: "Se scelgo il SSN posso farmi curare in Svizzera?", acceptedAnswer: { '@type': 'Answer', text: "Durante un soggiorno temporaneo in Svizzera, chi ha diritto a usare la TEAM può ricevere cure medicalmente necessarie nel sistema pubblico, tenendo conto della natura delle cure e della durata del soggiorno, alle condizioni e ai costi previsti per gli assicurati locali. Non si tratta soltanto di emergenze e non è garantita la gratuità. La TEAM non copre viaggi effettuati per ricevere cure programmate, cure private o rimpatrio; le cure programmate e la copertura nel Paese di residenza seguono procedure distinte da verificare prima con ASL e assicuratore. L’ammissibilità dipende anche da affiliazione e cittadinanza: non basta presumere che ogni tessera sia utilizzabile in Svizzera. https://employment-social-affairs.ec.europa.eu/policies-and-activities/moving-working-europe/eu-social-security-coordination/european-health-insurance-card_en" } },
 { '@type': 'Question', name: "Cosa succede se non scelgo entro 3 mesi?", acceptedAnswer: { '@type': 'Answer', text: "Se il frontaliere non esercita il diritto di opzione entro 3 mesi dall'inizio del lavoro, viene iscritto d'ufficio alla LAMal svizzera con una cassa malati a sorte scelta dal Cantone. La scelta LAMal di default può essere costosa: è fortemente consigliato confrontare le casse e scegliere attivamente prima della scadenza dei 3 mesi." } }
 ],
 speakable: SPEAKABLE_SECTION,
 }
 ],
 },

 'glossario-permessoG': {
 title: 'Permesso G | Glossario Frontalieri',
 description: 'Definizione di permesso G: requisiti, diritti, tassazione e differenze rispetto al permesso B per frontalieri.',
 keywords: 'permesso g frontalieri, permesso g vs b, tasse permesso g',
 ogTitle: 'Permesso G — Glossario Frontalieri',
 ogDescription: 'Cos\'è il permesso G e cosa cambia rispetto al permesso B.',
 canonicalPath: '/glossario-frontaliere/permesso-g/',
 structuredData: [
 { '@context': 'https://schema.org', '@type': 'DefinedTerm', name: 'Permesso G', description: 'Permesso G: autorizzazione di lavoro per chi risiede in uno Stato UE/AELS e rientra almeno una volta a settimana. Validità 5 anni con contratto superiore a un anno.', url: `${BASE_URL}/glossario-frontaliere/permesso-g/`, inDefinedTermSet: { '@type': 'DefinedTermSet', name: 'Glossario Frontalieri', url: `${BASE_URL}/glossario-frontaliere/` } },
 {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: [
 { '@type': 'Question', name: 'Quali sono i requisiti per ottenere il permesso G?', acceptedAnswer: { '@type': 'Answer', text: "Per ottenere il permesso G devi avere cittadinanza UE/AELS, un contratto di lavoro con un datore svizzero e residenza in uno Stato UE/AELS: le zone di frontiera non valgono più per i cittadini UE/AELS. È obbligatorio rientrare a casa almeno una volta a settimana. La domanda la fa il datore di lavoro tramite l'ufficio migrazione cantonale (in Ticino, la Sezione Popolazione). Il permesso G vale 5 anni con contratto a tempo indeterminato o superiore a un anno; con contratto da 3 mesi a un anno vale per la durata del contratto; sotto i 3 mesi basta la notifica online." } },
 { '@type': 'Question', name: 'Quali documenti servono per la domanda del permesso G?', acceptedAnswer: { '@type': 'Answer', text: "In Ticino la domanda si presenta online sul portale SPOP prima di iniziare il lavoro, con il contratto e la copia del documento d'identità certificata dalla Gendarmeria. Il rilascio costa CHF 75 per gli adulti UE/AELS e CHF 40 per i minorenni (tariffario SPOP); negli altri cantoni consulta l'ufficio cantonale." } },
 { '@type': 'Question', name: 'Il permesso G permette di vivere in Svizzera?', acceptedAnswer: { '@type': 'Answer', text: "No: il permesso G autorizza solo a lavorare in Svizzera mantenendo la residenza in uno Stato UE/AELS, con rientro settimanale obbligatorio. Per vivere in Svizzera serve il permesso B (dimora annuale) o C (stabilimento), che comportano residenza fiscale svizzera e tassazione ordinaria invece di tassazione concorrente. Il permesso G decade se sposti la residenza in Svizzera o se smetti di rientrare settimanalmente nel paese d'origine." } },
 { '@type': 'Question', name: 'Cosa succede al permesso G in caso di licenziamento o disoccupazione?', acceptedAnswer: { '@type': 'Answer', text: "In caso di cessazione del rapporto di lavoro, il permesso G perde validità entro pochi mesi (solitamente 3-6 a seconda del cantone e della durata del rapporto pregresso). Il frontaliere può iscriversi alla disoccupazione svizzera (cassa di compensazione AC) solo se si è trasferito in Svizzera; altrimenti fa domanda di NASpI in Italia, dove gli anni di contribuzione AC svizzera vengono totalizzati grazie agli accordi bilaterali UE-CH." } },
 ],
 },
 ],
 },

 'glossario-permessoB': {
 title: 'Permesso B | Glossario Frontalieri',
 description: 'Definizione di permesso B: requisiti, residenza, impatto fiscale e differenze rispetto al permesso G.',
 keywords: 'permesso b frontalieri, residenza svizzera, permesso b vs g',
 ogTitle: 'Permesso B — Glossario Frontalieri',
 ogDescription: 'Cos\'è il permesso B e quando conviene rispetto al permesso G.',
 canonicalPath: '/glossario-frontaliere/permesso-b/',
 structuredData: [
 { '@context': 'https://schema.org', '@type': 'DefinedTerm', name: 'Permesso B', description: 'Permesso B: autorizzazione di dimora in Svizzera per cittadini UE/AELS. Consente residenza e lavoro in Svizzera, validità 5 anni.', url: `${BASE_URL}/glossario-frontaliere/permesso-b/`, inDefinedTermSet: { '@type': 'DefinedTermSet', name: 'Glossario Frontalieri', url: `${BASE_URL}/glossario-frontaliere/` } },
 {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: [
 { '@type': 'Question', name: 'Qual è la differenza fiscale tra permesso B e permesso G?', acceptedAnswer: { '@type': 'Answer', text: "I permessi descrivono la situazione di soggiorno e non determinano da soli la residenza fiscale o il regime applicabile. Il trattamento dipende dalle regole nazionali, dalle convenzioni fiscali e, per i frontalieri, dai requisiti dell’accordo Italia–Svizzera. Verifica il tuo caso nelle FAQ ufficiali AFC: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { '@type': 'Question', name: 'Chi può richiedere il permesso B in Svizzera?', acceptedAnswer: { '@type': 'Answer', text: "Possono richiedere il permesso B i cittadini UE/AELS con contratto di lavoro svizzero di durata superiore a 12 mesi, o chi dimostra mezzi sufficienti di sostentamento e copertura sanitaria. La durata iniziale è di 5 anni, rinnovabile. Dopo 5 anni di residenza continuativa si può chiedere il permesso C (stabilimento). È necessario trasferire la residenza anagrafica in Svizzera, iscriversi al comune e sottoscrivere LAMal obbligatoria entro 3 mesi dall'arrivo." } },
 { '@type': 'Question', name: 'Conviene passare da permesso G a permesso B?', acceptedAnswer: { '@type': 'Answer', text: "Non esiste una soglia salariale valida per tutti. Il permesso descrive la situazione di soggiorno e non determina da solo la residenza fiscale o il regime applicabile. Confronta imposte, reddito netto, abitazione, copertura sanitaria, trasporti e famiglia usando dati personali aggiornati; verifica lo status nelle FAQ ufficiali dell’AFC: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { '@type': 'Question', name: 'Il permesso B comporta la perdita dei diritti pensionistici italiani?', acceptedAnswer: { '@type': 'Answer', text: "I contributi versati in Italia e in Svizzera seguono le regole di coordinamento previdenziale applicabili. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU: non presumere che i versamenti al pilastro 3a riducano automaticamente l’imposta alla fonte. Verifica il trattamento fiscale e previdenziale del tuo caso con le autorità competenti." } },
 ],
 },
 ],
 },

 'glossario-avs': {
 title: 'AVS | Glossario Frontalieri',
 description: 'Definizione di AVS (1° pilastro): contributi, prestazioni e impatto sul netto dei frontalieri.',
 keywords: 'avs svizzera, contributi avs, pensione frontalieri',
 ogTitle: 'AVS — Glossario Frontalieri',
 ogDescription: 'Cos\'è AVS e come incide su busta paga e pensione.',
 canonicalPath: '/glossario-frontaliere/avs/',
 structuredData: [
 { '@context': 'https://schema.org', '@type': 'DefinedTerm', name: 'AVS', description: 'AVS (Assicurazione Vecchiaia e Superstiti): primo pilastro previdenziale svizzero. Contributo del 5,3% sullo stipendio dei frontalieri.', url: `${BASE_URL}/glossario-frontaliere/avs/`, inDefinedTermSet: { '@type': 'DefinedTermSet', name: 'Glossario Frontalieri', url: `${BASE_URL}/glossario-frontaliere/` } },
 {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: [
 { '@type': 'Question', name: "Cos'è l'AVS e chi è tenuto a versare i contributi?", acceptedAnswer: { '@type': 'Answer', text: "L'AVS (Assicurazione Vecchiaia e Superstiti) è il primo pilastro del sistema pensionistico svizzero. Tutti i lavoratori dipendenti in Svizzera, compresi i frontalieri, versano il 5,3% del salario lordo; il datore di lavoro contribuisce con un altro 5,3%. Il prelievo è obbligatorio e compare automaticamente in busta paga sotto la voce AVS/AI/IPG (5,3% = 4,35% AVS + 0,7% AI + 0,25% IPG)." } },
 { '@type': 'Question', name: "Quando ho diritto alla pensione AVS?", acceptedAnswer: { '@type': 'Answer', text: "L'età ordinaria di pensionamento AVS è 65 anni per gli uomini e, dal 2028, 65 anni anche per le donne (aumento graduale da 64). La rendita piena (scala 44) richiede 44 anni contributivi. Ogni anno mancante riduce la rendita di 1/44. Nel {pension.year.plain}: rendita minima CHF {pension.avsMin.dot}/mese, rendita massima CHF {pension.avsMax.dot}/mese per una persona; da dicembre 2026 si aggiunge ogni anno una tredicesima rendita. Le due rendite di una coppia sposata non superano insieme il 150% della massima: CHF {pension.avsCouple.dot}/mese." } },
 { '@type': 'Question', name: "Posso cumulare AVS e pensione INPS italiana?", acceptedAnswer: { '@type': 'Answer', text: "Sì, grazie alla totalizzazione prevista dall'Accordo CH-UE. I periodi contributivi svizzeri e italiani si sommano per raggiungere il diritto minimo a pensione in entrambi i Paesi. Ogni Stato paga però la propria quota in proporzione (pro-rata) agli anni di contribuzione effettivi. Non si ottiene quindi doppia pensione piena: si riceve la quota svizzera per gli anni AVS e la quota italiana per gli anni INPS." } },
 { '@type': 'Question', name: "Cosa succede all'AVS se torno a lavorare in Italia?", acceptedAnswer: { '@type': 'Answer', text: "I contributi AVS versati restano accreditati a vita sul conto individuale AVS svizzero. Al compimento dei 65 anni si percepisce la pensione pro-rata direttamente in Italia tramite bonifico dalla Cassa di Compensazione. Non è possibile riscuotere l'AVS in anticipo come capitale (a differenza del 2° pilastro LPP): l'AVS si riceve solo sotto forma di rendita mensile." } },
 { '@type': 'Question', name: "Come verifico i miei contributi AVS maturati?", acceptedAnswer: { '@type': 'Answer', text: "Si richiede l'estratto conto individuale (ECI) gratuito alla Cassa Cantonale di Compensazione del cantone dove si lavora (per il Ticino: IAS Ticino). È disponibile online sul portale AHV-eco.ch con autenticazione SwissID. L'estratto mostra i contributi anno per anno: è fondamentale controllarlo ogni 5 anni per individuare buchi contributivi prima che diventino irreversibili dopo 5 anni di prescrizione." } },
 { '@type': 'Question', name: "Come influisce l'AVS sul netto in busta paga?", acceptedAnswer: { '@type': 'Answer', text: "L'AVS riduce il netto del 5,3% sul lordo lavoratore. Su CHF 80.000 lordi annui equivale a circa CHF 4.240/anno (CHF 353/mese) di contributi personali. Si aggiungono AC (1,1%), infortuni, indennità malattia e LPP (accrediti dal 7% al 18% del salario coordinato, a carico del lavoratore al massimo la metà): nelle stime del calcolatore i contributi del lavoratore vanno da circa il 9% al 14% del lordo tra 30 e 55 anni, prima dell'imposta alla fonte." } }
 ]
 }
 ],
 },

 'glossario-lpp': {
 title: 'LPP | Glossario Frontalieri',
 description: 'Definizione di LPP (2° pilastro): aliquote per età, contributi e impatto sul netto dei frontalieri.',
 keywords: 'lpp svizzera, secondo pilastro, contributi lpp per età',
 ogTitle: 'LPP — Glossario Frontalieri',
 ogDescription: 'Cos\'è LPP e come influisce su netto e pensione.',
 canonicalPath: '/glossario-frontaliere/lpp/',
 structuredData: [
 { '@context': 'https://schema.org', '@type': 'DefinedTerm', name: 'LPP', description: 'LPP (Previdenza Professionale): secondo pilastro pensionistico svizzero. Contributi crescenti per età, dal 7% al 18% del salario coordinato.', url: `${BASE_URL}/glossario-frontaliere/lpp/`, inDefinedTermSet: { '@type': 'DefinedTermSet', name: 'Glossario Frontalieri', url: `${BASE_URL}/glossario-frontaliere/` } },
 {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: [
 { '@type': 'Question', name: "Cos'è il 2° pilastro LPP e chi deve aderirvi?", acceptedAnswer: { '@type': 'Answer', text: "La LPP (Previdenza Professionale Obbligatoria) è il 2° pilastro svizzero: un fondo pensione aziendale obbligatorio per tutti i dipendenti con salario AVS superiore a CHF {pension.lppEntry.dot} annui nel {pension.year.plain}. Ogni azienda aderisce a una cassa pensione che accumula contributi mensili in un conto individuale e li restituisce al pensionamento come rendita vitalizia o capitale. I frontalieri sono inclusi automaticamente." } },
 { '@type': 'Question', name: "Quanto si contribuisce alla LPP ogni mese?", acceptedAnswer: { '@type': 'Answer', text: "I contributi LPP minimi per legge variano per età, applicati sul salario coordinato (lordo meno deduzione di coordinamento di CHF {pension.lppDeduction.dot} nel {pension.year.plain}): 7% dai 25–34 anni, 10% dai 35–44, 15% dai 45–54, 18% dai 55–65. Il contributo è metà lavoratore e metà datore. Molte casse pensione (piani sovraobbligatori) prevedono percentuali più alte, quindi il contributo reale può arrivare al 20–25%." } },
 { '@type': 'Question', name: "Posso riscuotere il 2° pilastro se rientro in Italia?", acceptedAnswer: { '@type': 'Answer', text: "In parte. Lasciando definitivamente la Svizzera per un Paese UE/AELS (come l'Italia), si può riscuotere solo la parte sovraobbligatoria come capitale. La parte obbligatoria resta su un conto di libero passaggio fino all'età pensionabile, salvo eccezioni (avvio attività indipendente non lavoratore dipendente, acquisto prima casa). Nel Liechtenstein o in altri cantoni il prelievo è possibile: pianificare il domicilio della cassa aiuta ad ottimizzare la tassazione." } },
 { '@type': 'Question', name: "Come viene tassato il riscatto del 2° pilastro?", acceptedAnswer: { '@type': 'Answer', text: "Il capitale LPP prelevato in Svizzera è tassato con aliquota agevolata separata (tra 4% e 12% a seconda del cantone e dell'importo). Se il frontaliere si è trasferito in Italia prima del riscatto, in Italia il capitale è soggetto a tassazione IRPEF sulla parte redditi (non su contributi personali già tassati). La pianificazione cantonale del domicilio della cassa (es. Schwyz, Zugo) può ridurre sensibilmente l'imposizione svizzera." } },
 { '@type': 'Question', name: "Cos'è il riscatto volontario LPP ed è deducibile?", acceptedAnswer: { '@type': 'Answer', text: "È un versamento alla cassa pensione per colmare lacune previdenziali, secondo le condizioni della cassa. Non garantisce un rimborso dell’imposta alla fonte. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { '@type': 'Question', name: "Quanto vale in media il 2° pilastro accumulato a fine carriera?", acceptedAnswer: { '@type': 'Answer', text: "Dipende da stipendio, anni di contribuzione e rendimenti della cassa. Esempio: un frontaliere con CHF 80.000 lordi annui per 35 anni accumula tipicamente tra CHF 400.000 e CHF 700.000, che generano una rendita mensile di CHF 2.000–3.500 (aliquota di conversione 6–6,8%). Il 2° pilastro è quindi la componente più rilevante della pensione svizzera per profili di reddito medio-alto." } }
 ]
 }
 ],
 },

 'glossario-terzoPilastro': {
 title: 'Terzo Pilastro | Glossario Frontalieri',
 description: '3° pilastro (3a/3b): la previdenza complementare in Svizzera. Con l’imposta alla fonte la deduzione 3a non è automatica.',
 keywords: 'terzo pilastro 3a, pilastro 3a imposta alla fonte, previdenza svizzera',
 ogTitle: 'Terzo Pilastro — Glossario Frontalieri',
 ogDescription: 'Cos\'è il terzo pilastro e quando il versamento 3a si può dedurre: con l\'imposta alla fonte non è automatico.',
 canonicalPath: '/glossario-frontaliere/terzo-pilastro/',
 structuredData: [
 { '@context': 'https://schema.org', '@type': 'DefinedTerm', name: 'Terzo Pilastro', description: 'Terzo pilastro (3a/3b): previdenza privata svizzera con vantaggi fiscali. La deducibilità dipende dallo status fiscale: non è automatica per i frontalieri fiscali dell’accordo Italia–Svizzera.', url: `${BASE_URL}/glossario-frontaliere/terzo-pilastro/`, inDefinedTermSet: { '@type': 'DefinedTermSet', name: 'Glossario Frontalieri', url: `${BASE_URL}/glossario-frontaliere/` } },
 {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: [
 { '@type': 'Question', name: "Cos'è il 3° pilastro e in cosa si differenzia dal 2°?", acceptedAnswer: { '@type': 'Answer', text: "Il secondo pilastro è previdenza professionale; il terzo è previdenza individuale volontaria. Il 3a è vincolato, mentre il 3b è previdenza libera. I vantaggi fiscali dipendono dalla situazione personale. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { '@type': 'Question', name: "Un frontaliere può aprire un 3° pilastro svizzero?", acceptedAnswer: { '@type': 'Answer', text: "L’accesso al 3a va verificato con l’istituto previdenziale in base all’attività e all’assicurazione sociale. Aprire un conto non significa poter dedurre fiscalmente i versamenti. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { '@type': 'Question', name: "Quanto fa risparmiare il 3° pilastro in tasse?", acceptedAnswer: { '@type': 'Answer', text: "Non esiste un risparmio fiscale automatico o uguale per tutti. Prima di stimarlo occorre verificare se i versamenti sono deducibili nel proprio regime fiscale. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { '@type': 'Question', name: "Come si riscuote il 3a al pensionamento?", acceptedAnswer: { '@type': 'Answer', text: "Il 3a può essere prelevato come capitale al massimo 5 anni prima dell'età AVS (quindi dai 60 anni) e obbligatoriamente all'età ordinaria. Il capitale è tassato in Svizzera con aliquota agevolata separata (2–10% a seconda del cantone). Prelievi anticipati sono ammessi per: acquisto prima casa, avvio attività indipendente, partenza definitiva dalla Svizzera (per un Paese UE solo la parte sovraobbligatoria)." } },
 { '@type': 'Question', name: "Meglio 3° pilastro svizzero o piano pensione italiano?", acceptedAnswer: { '@type': 'Answer', text: "Non c’è una scelta migliore per tutti: confronta accesso, costi, vincoli di prelievo e fiscalità dei versamenti e delle prestazioni nei due Paesi. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { '@type': 'Question', name: "Cosa succede al 3° pilastro se rientro in Italia?", acceptedAnswer: { '@type': 'Answer', text: "Il conto 3a resta in Svizzera fino al pensionamento o fino al riscatto anticipato per partenza definitiva. Al rientro definitivo in Italia si può richiedere il prelievo totale del capitale con tassazione svizzera separata agevolata. In Italia il capitale è soggetto a tassazione solo sulla parte di rendimenti maturati (non su capitale versato), con regime convenzionale previsto dalla Convenzione contro la doppia imposizione." } }
 ]
 }
 ],
 },

 'glossario-tassoCambio': {
 title: 'Tasso di Cambio | Glossario Frontalieri',
 description: 'Definizione di tasso di cambio CHF/EUR: come incide su netto in EUR, tasse italiane e trasferimenti Svizzera–Italia.',
 keywords: 'tasso di cambio chf eur, cambio valuta frontalieri, conversione chf eur',
 ogTitle: 'Tasso di cambio — Glossario Frontalieri',
 ogDescription: 'Cos\'è il tasso di cambio e perché conta per frontalieri e trasferimenti.',
 canonicalPath: '/glossario-frontaliere/tasso-di-cambio/',
 structuredData: [
 { '@context': 'https://schema.org', '@type': 'DefinedTerm', name: 'Tasso di cambio CHF/EUR', description: 'Tasso di cambio CHF/EUR: rapporto franco svizzero-euro, fondamentale per calcolare netto in euro e tasse italiane dei frontalieri.', url: `${BASE_URL}/glossario-frontaliere/tasso-di-cambio/`, inDefinedTermSet: { '@type': 'DefinedTermSet', name: 'Glossario Frontalieri', url: `${BASE_URL}/glossario-frontaliere/` } },
 {
 '@context': 'https://schema.org',
 '@type': 'FAQPage',
 mainEntity: [
 { '@type': 'Question', name: "Cos'è il tasso di cambio CHF/EUR per un frontaliere?", acceptedAnswer: { '@type': 'Answer', text: "Il tasso di cambio CHF/EUR è il rapporto tra franco svizzero ed euro. Indica quanti euro corrispondono a 1 franco (o viceversa). Per un frontaliere è cruciale: determina quanto vale in euro lo stipendio ricevuto in CHF, quanto si pagano le tasse italiane convertendo il reddito svizzero, e quanto costa convertire ogni mese gli stipendi in euro per le spese in Italia. Oscillazioni dell'1% su uno stipendio di CHF 5.000 valgono €50 al mese." } },
 { '@type': 'Question', name: "Quale tasso di cambio si usa in dichiarazione dei redditi italiana?", acceptedAnswer: { '@type': 'Answer', text: "Per dichiarare in Italia uno stipendio in franchi si usa il cambio del giorno in cui lo hai ricevuto, o del giorno precedente più vicino. Solo se in quei giorni il cambio non è stato fissato si usa la media del mese. Fonte: istruzioni del 730/2026, https://www.agenziaentrate.gov.it/portale/documents/d/guest/730_-istruzioni_2026" } },
 { '@type': 'Question', name: "Conviene cambiare CHF in EUR con la banca o con Wise?", acceptedAnswer: { '@type': 'Answer', text: "Dipende dal margine applicato al cambio e dalle commissioni fisse. Su CHF 5.000 al mese, ogni punto percentuale di differenza vale CHF 50 al mese, CHF 600 l'anno. Confronta il tasso offerto con quello interbancario dello stesso momento e somma le commissioni. Molti frontalieri tengono un conto in CHF in Svizzera e uno in EUR in Italia." } },
 { '@type': 'Question', name: "Come proteggersi dal rischio di cambio CHF/EUR?", acceptedAnswer: { '@type': 'Answer', text: "Le strategie principali: 1) Mantenere un conto CHF svizzero e convertire solo il necessario ogni mese; 2) Diversificare negli strumenti a cambio forward (Wise, Interactive Brokers) per bloccare un tasso; 3) Tenere un cuscinetto di liquidità CHF per evitare conversioni forzate in periodi di franco debole; 4) Considerare il franco come valuta di riserva (storicamente rifugio), quindi meno volatile in valore reale." } },
 { '@type': 'Question', name: "Il cambio CHF/EUR influisce sul mutuo in Italia?", acceptedAnswer: { '@type': 'Answer', text: "Sì, indirettamente. Le banche italiane valutano il reddito svizzero convertendolo in EUR al cambio attuale per calcolare la capacità di rimborso. Cambi sfavorevoli possono ridurre la somma concessa. Per mitigare, alcune banche accettano la media dei 12 cambi mensili ufficiali. Inoltre, chi ha un mutuo in euro paga con stipendio in franchi: un franco forte riduce la rata in termini relativi; un franco debole la aumenta." } },
 { '@type': 'Question', name: "Il tasso di cambio è rimasto stabile negli ultimi anni?", acceptedAnswer: { '@type': 'Answer', text: "No. Il CHF/EUR ha oscillato sensibilmente: da 1,20 (2011–2014, con floor BNS), a parità a 1:1 nel 2022, fino a circa 1,05–1,11 euro per franco nel 2025–2026 secondo i tassi di riferimento BCE (franco forte). Ogni 5% di movimento equivale a circa €200–300/mese di variazione per un frontaliere medio. Monitorare il cambio è importante per pianificare risparmi, trasferimenti e momento ottimale per grandi conversioni CHF→EUR." } }
 ]
 }
 ],
 },

 comparatori: {
 title: 'Comparatori Servizi CH-IT | Frontaliere Ticino',
 description: 'I frontalieri risparmiano 100–300 CHF/mese scegliendo bene: cambio valuta (Wise batte le banche del 2%), mobili con roaming da 19 €/mese. 8 confronti.',
 keywords: 'cambio chf eur, cambio valuta svizzera, wise revolut confronto, operatori mobili svizzera, roaming svizzera italia, trasporti frontalieri, assicurazione sanitaria ticino, banche svizzera italia, traffico valichi doganali',
 ogTitle: 'Comparatori Servizi Frontalieri',
 ogDescription: 'Risparmia 100–300 CHF/mese sui servizi da frontaliere: cambio valuta, operatori mobili con roaming CH-IT, trasporti, assicurazioni sanitarie e conti bancari a confronto.',
 canonicalPath: '/compara-servizi/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "CollectionPage",
 "name": "Comparatori Servizi Frontalieri",
 "url": `${BASE_URL}/compara-servizi/`,
 "description": "Strumenti di confronto per servizi essenziali per lavoratori frontalieri",
 "inLanguage": "it",
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "ItemList",
 "name": "Strumenti di confronto frontalieri",
 "numberOfItems": 8,
 "itemListElement": [
 { "@type": "ListItem", "position": 1, "name": "Cambio Valuta CHF/EUR", "url": `${BASE_URL}/compara-servizi/cambio-franco-euro/` },
 { "@type": "ListItem", "position": 2, "name": "Operatori Mobili", "url": `${BASE_URL}/compara-servizi/confronta-operatori-mobili/` },
 { "@type": "ListItem", "position": 3, "name": "Assicurazioni Sanitarie LAMal", "url": `${BASE_URL}/compara-servizi/confronta-casse-malati/` },
 { "@type": "ListItem", "position": 4, "name": "Confronto Banche CH-IT", "url": `${BASE_URL}/compara-servizi/confronta-banche/` },
 { "@type": "ListItem", "position": 5, "name": "Spesa Transfrontaliera", "url": `${BASE_URL}/compara-servizi/confronta-prezzi-spesa/` },
 { "@type": "ListItem", "position": 6, "name": "Costo della Vita", "url": `${BASE_URL}/compara-servizi/costo-della-vita/` },
 { "@type": "ListItem", "position": 7, "name": "Confronto Offerte Lavoro", "url": `${BASE_URL}/compara-servizi/confronta-offerte-lavoro/` },
 { "@type": "ListItem", "position": 8, "name": "Bonus Ristrutturazione", "url": `${BASE_URL}/compara-servizi/calcola-bonus-ristrutturazione/` }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Quali servizi possono confrontare i frontalieri su questo sito?", "acceptedAnswer": { "@type": "Answer", "text": "È possibile confrontare: tassi di cambio CHF/EUR (6 provider), operatori mobili con roaming Italia, assicurazioni sanitarie LAMal (14 casse malati), banche svizzere e italiane, prezzi della spesa transfrontaliera, costo della vita CH vs IT, e offerte di lavoro in Ticino." } },
 { "@type": "Question", "name": "Quanto si risparmia confrontando i servizi per frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Il risparmio dipende da quanto cambi, da quanto usi il telefono oltre confine e dall'assicurazione sanitaria che scegli: non esiste una cifra valida per tutti. Confronta con i comparatori del sito il costo totale di un anno con quello che paghi oggi." } },
 { "@type": "Question", "name": "I comparatori sono gratuiti?", "acceptedAnswer": { "@type": "Answer", "text": "Sì, tutti i comparatori e gli strumenti di Frontaliere Ticino sono completamente gratuiti, senza registrazione richiesta. Il sito funziona anche offline come Progressive Web App." } },
 { "@type": "Question", "name": "Come vengono aggiornati i dati dei comparatori?", "acceptedAnswer": { "@type": "Answer", "text": "I tassi di cambio sono aggiornati in tempo reale tramite API. I premi assicurativi e i costi dei servizi vengono aggiornati mensilmente o quando le tariffe cambiano. Le offerte di lavoro sono aggiornate quotidianamente dai siti delle aziende." } }
 ]
 }
 ]
 },

 // ─── Section landing pages ──────────────────────────────────,

 calcolatore: {
 // A.3 — primary target keyword "calcolo stipendio netto svizzera" (vol 390).
 // See docs/seo-semrush-growth-plan.md Task A.3.
 title: 'Calcolo stipendio netto Svizzera 2026',
 h1: 'Simulatore stipendio netto per frontalieri 2026',
 description: 'Calcola lo stipendio netto da frontaliere: imposta alla fonte, AVS e LPP. La franchigia italiana di 10.000 € dipende dai requisiti di legge.',
 keywords: 'calcolo stipendio netto svizzera, calcolo stipendio frontaliere, simulatore stipendio netto, busta paga frontaliere, confronto ral svizzera italia, calcolatore imposte alla fonte 2026, etax ticino 2026, imposta alla fonte ticino, bonus frontaliere, congedo parentale frontaliere, permesso g vs b',
 ogTitle: 'Calcolo stipendio netto Svizzera 2026',
 ogDescription: 'Simula il reddito netto con imposta alla fonte, contributi e imposte italiane. La franchigia di 10.000 € dipende dai requisiti di legge.',
 canonicalPath: '/calcola-stipendio/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Calcolo Stipendio Netto Svizzera — Simulatore Frontalieri",
 "url": `${BASE_URL}/calcola-stipendio/`,
 "description": "Simulatore per stimare stipendio netto e imposte in Svizzera e Italia; il risultato dipende dal regime fiscale applicabile, dalle aliquote e dai dati personali.",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "isAccessibleForFree": true,
 },
 {
 "@context": "https://schema.org",
 "@type": "CollectionPage",
 "name": "Calcolatore Stipendio Frontaliere",
 "url": `${BASE_URL}/calcola-stipendio/`,
 "description": "Raccolta strumenti di calcolo per lavoratori frontalieri Svizzera-Italia",
 "inLanguage": "it",
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "ItemList",
 "name": "Strumenti di calcolo frontalieri",
 "numberOfItems": 8,
 "itemListElement": [
 { "@type": "ListItem", "position": 1, "name": "Confronto RAL CH-IT", "url": `${BASE_URL}/calcola-stipendio/confronta-retribuzione-ral/` },
 { "@type": "ListItem", "position": 2, "name": "Simula Busta Paga", "url": `${BASE_URL}/calcola-stipendio/simula-busta-paga/` },
 { "@type": "ListItem", "position": 3, "name": "Stima Bonus", "url": `${BASE_URL}/calcola-stipendio/stima-bonus-frontaliere/` },
 { "@type": "ListItem", "position": 4, "name": "Congedo Parentale", "url": `${BASE_URL}/calcola-stipendio/verifica-congedo-parentale/` },
 { "@type": "ListItem", "position": 5, "name": "Permesso G vs B", "url": `${BASE_URL}/guida-frontaliere/confronta-permesso-g-vs-b/` },
 { "@type": "ListItem", "position": 6, "name": "What-If Simulator", "url": `${BASE_URL}/calcola-stipendio/cosa-cambia-se/` },
 { "@type": "ListItem", "position": 7, "name": "Cambio Residenza", "url": `${BASE_URL}/calcola-stipendio/simula-cambio-residenza/` },
 { "@type": "ListItem", "position": 8, "name": "Quanto Guadagneresti", "url": `${BASE_URL}/calcola-stipendio/quanto-guadagneresti-in-svizzera/` }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Come funziona il calcolatore stipendio per frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Inserisci il tuo stipendio lordo annuo in CHF, stato civile, numero di figli, comune di residenza e tipo di frontaliere (nuovo o vecchio). Il simulatore calcola automaticamente contributi svizzeri (AVS, LPP, AC), imposta alla fonte ticinese, IRPEF italiana con franchigia, e mostra il netto mensile in CHF e EUR." } },
 { "@type": "Question", "name": "Quale tariffa usa il calcolatore?", "acceptedAnswer": { "@type": "Answer", "text": "Fino al 31 dicembre 2026 il calcolatore usa la tariffa ticinese 2026 dell'imposta alla fonte; dal 1° gennaio 2027 passa da solo a quella 2027. I contributi (AVS 5.3%, LPP per fascia d'età) e gli scaglioni IRPEF usati sono quelli pubblicati per il 2026; il cambio CHF/EUR è aggiornato di frequente. Il nuovo accordo fiscale (franchigia €10.000 per nuovi frontalieri) è pienamente integrato. Nel pannello «Stima dell’imposta alla fonte in Ticino» puoi scegliere tu l'anno fiscale, 2026 o 2027, con la tariffa ufficiale." } },
 { "@type": "Question", "name": "Qual è la differenza tra gli strumenti disponibili?", "acceptedAnswer": { "@type": "Answer", "text": "Il simulatore principale calcola il netto da un lordo. 'Confronto RAL' paragona stipendi CH e IT. 'Busta Paga' simula una busta paga completa. 'What-If' mostra l'impatto di scenari alternativi (figli, cambio residenza, promozione). 'Permesso G vs B' confronta costi e benefici tra commuting e residenza." } },
 { "@type": "Question", "name": "Il simulatore funziona anche per i vecchi frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Sì. Selezionando il regime dei vecchi frontalieri, il simulatore applica l’imposta svizzera senza IRPEF italiana sul salario coperto dall’articolo 9. Verifica di soddisfare i requisiti prima di scegliere il regime; non è una scelta libera fra due opzioni fiscali. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { "@type": "Question", "name": "Conviene davvero fare il frontaliere nel 2026?", "acceptedAnswer": { "@type": "Answer", "text": "Per la maggior parte dei profili sì: con CHF 60.000 lordi un nuovo frontaliere single entro 20 km netta circa 3.600 € al mese (12 mensilità, stima 2026). La convenienza dipende da stato civile, numero di figli, comune di residenza (addizionali IRPEF), distanza dal confine e costo dei trasporti. Usa il nostro simulatore 'What-If' per confrontare il tuo caso specifico con il reddito italiano attuale prima di decidere." } },
 { "@type": "Question", "name": "Quanto si risparmia vivendo in Italia e lavorando in Svizzera?", "acceptedAnswer": { "@type": "Answer", "text": "Sul solo netto dipende dal lordo. Con i parametri predefiniti 2026 del calcolatore (1 CHF = 1,08 €, single senza figli, 30 anni, cassa malati del residente CHF 582,30 al mese, media UFSP di un adulto in Ticino), a CHF 40.000 lordi l'anno il nuovo frontaliere trattiene circa CHF 4.100 in più di un residente in Svizzera, a CHF 60.000 circa CHF 2.000 in meno e a CHF 80.000 circa CHF 6.500 in meno. Il vantaggio di abitare in Italia viene da affitto e spesa, che il calcolatore non include: confronta i tuoi costi reali e aggiungi trasporto e assicurazione sanitaria." } },
 { "@type": "Question", "name": "Come confrontare due offerte di lavoro CH con stipendi diversi?", "acceptedAnswer": { "@type": "Answer", "text": "Non confrontare solo il lordo: usa il simulatore 'Confronto RAL CH-IT' inserendo entrambi i lordi, lo stesso stato civile/figli e il comune di residenza. Confronta poi netto mensile in EUR, tredicesima (non è obbligatoria per legge: dipende dal contratto o dal CCL), contributi LPP (7–18% in base all'età), partecipazione LAMal del datore (se presente), e benefit (mensa, buoni pasto, auto aziendale). Una differenza di CHF 500 lordi può diventare solo 250–300 € netti." } }
 ]
 }
  ,
 HOWTO_CALCULATOR
 ]
 },

 guide: {
 title: 'Guida frontaliere Svizzera 2027: permesso G, tasse e dogana',
 h1: 'Frontalieri Svizzera — guida completa 2027 a permesso G, tasse, dogana e primo giorno',
 description: 'Guida frontalieri Svizzera 2027: permesso G, tasse, LAMal, dogana, auto e primo giorno. Requisiti, costi e strumenti pratici.',
 keywords: 'frontalieri svizzera, guida frontaliere svizzera, permesso g come ottenerlo, nuovo accordo frontalieri, primo giorno frontaliere, dogana svizzera tempi, trasferire auto svizzera, disoccupazione frontaliere, comuni di frontiera svizzera, lamal frontalieri',
 ogTitle: 'Guida frontaliere Svizzera 2027 — permesso G, tasse e dogana',
 ogDescription: 'Guida frontalieri Svizzera 2027: permesso G, tasse, LAMal, dogana e auto. Requisiti, costi e checklist pratiche per iniziare.',
 canonicalPath: '/guida-frontaliere/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "CollectionPage",
 "name": "Guida Frontaliere Svizzera-Italia",
 "url": `${BASE_URL}/guida-frontaliere/`,
 "description": "Guida completa per lavoratori frontalieri tra Svizzera e Italia",
 "inLanguage": "it",
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "ItemList",
 "name": "Guide per frontalieri",
 "numberOfItems": 9,
 "itemListElement": [
 { "@type": "ListItem", "position": 1, "name": "Permessi di Lavoro G e B", "url": `${BASE_URL}/guida-frontaliere/permessi-di-lavoro/` },
 { "@type": "ListItem", "position": 2, "name": "Tempi Attesa Dogana", "url": `${BASE_URL}/traffico-dogane/` },
 { "@type": "ListItem", "position": 3, "name": "Primo Giorno di Lavoro", "url": `${BASE_URL}/guida-frontaliere/primo-giorno-lavoro/` },
 { "@type": "ListItem", "position": 4, "name": "Tassa salute frontalieri", "url": `${BASE_URL}/guida-frontaliere/tassa-salute-frontalieri/` },
 { "@type": "ListItem", "position": 5, "name": "LAMal Frontalieri — Guida Pillar", "url": `${BASE_URL}/guida-frontaliere/lamal-frontalieri/` },
 { "@type": "ListItem", "position": 6, "name": "Trasferire Auto in Svizzera", "url": `${BASE_URL}/guida-frontaliere/trasferire-auto-svizzera/` },
 { "@type": "ListItem", "position": 7, "name": "Disoccupazione Transfrontaliera", "url": `${BASE_URL}/guida-frontaliere/disoccupazione-transfrontaliera/` },
 { "@type": "ListItem", "position": 8, "name": "Mappa Comuni di Frontiera", "url": `${BASE_URL}/guida-frontaliere/mappa-confine/` },
 { "@type": "ListItem", "position": 9, "name": "Costo Auto Pendolare", "url": `${BASE_URL}/guida-frontaliere/costo-auto-pendolare/` }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Cos'è un frontaliere e chi può diventarlo?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il permesso G riguarda il lavoro in Svizzera con residenza principale all’estero e rientro almeno settimanale. La definizione fiscale dell’accordo è distinta: richiede un comune nella fascia di confine, attività nella regione prevista e rientro in linea di principio quotidiano. Il solo permesso non determina il regime fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Quali sono i vantaggi di lavorare come frontaliere in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "I vantaggi principali sono: salari lordi più alti che in Italia (in Ticino la mediana a tempo pieno è CHF 5.708 al mese, rilevazione UST 2024 della struttura dei salari, settore privato e pubblico), contributi previdenziali robusti (AVS + LPP + pillar 3a), copertura sanitaria LAMal eccellente, e possibilità di vivere in Italia con costi di vita inferiori."
 }
 },
 {
 "@type": "Question",
 "name": "Come funziona la dogana svizzera per i frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "I frontalieri attraversano i valichi doganali con il permesso G. Le attese cambiano da un valico all'altro e da un'ora all'altra, soprattutto quando i pendolari entrano in Ticino al mattino e rientrano nel tardo pomeriggio: prima di partire guarda l'ultima attesa misurata nella pagina del valico. I valichi principali sono Chiasso, Ponte Chiasso, Brogeda, Gaggiolo e Stabio."
 }
 },
 {
 "@type": "Question",
 "name": "Quanto guadagna in media un frontaliere in Ticino?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Dipende da settore, ruolo ed esperienza: le statistiche ufficiali sui salari sono pubblicate dall'USTAT. Per il netto, secondo il calcolatore (1 CHF = 1,08 €) un nuovo frontaliere single senza figli entro 20 km, a 30 anni, con CHF 60.000 lordi l'anno porta a casa circa CHF 40.100 (circa CHF 3.300 al mese) e con CHF 80.000 circa CHF 49.300 (circa CHF 4.100 al mese), dopo contributi, imposta alla fonte e IRPEF."
 }
 },
 {
 "@type": "Question",
 "name": "Il frontaliere ha diritto alla disoccupazione se perde il lavoro?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì, il frontaliere licenziato ha diritto alla NASpI italiana. I contributi versati in Svizzera vengono totalizzati tramite il formulario PD U1, da richiedere alla cassa disoccupazione svizzera. La NASpI può durare fino a 24 mesi."
 }
 },
 {
 "@type": "Question",
 "name": "Come diventare frontaliere in Svizzera passo per passo?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per diventare frontaliere serve: (1) cittadinanza UE/EFTA e residenza in uno Stato UE/EFTA; (2) un contratto di lavoro con un datore svizzero; (3) richiesta del permesso G all'Ufficio della migrazione del cantone di lavoro, allegando contratto e documento d'identità. Con contratto superiore a un anno il permesso G vale 5 anni e si rinnova. Prima del primo giorno: apri conto svizzero, scegli tra LAMal e SSN entro 3 mesi, e iscrizione AIRE se cambi residenza."
 }
 },
 {
 "@type": "Question",
 "name": "Quali documenti servono per il permesso G?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per la domanda in Ticino segui la procedura SPOP e prepara i documenti richiesti, compresa la copia del documento d’identità certificata secondo le istruzioni cantonali. Presenta la richiesta prima di iniziare l’attività. Il requisito fiscale dei 20 km non è una condizione generale del permesso G UE/AELS. Rilascio e rinnovo per maggiorenni UE/AELS: CHF 75; altre categorie e pratiche hanno tariffe diverse. https://www4.ti.ch/di/spop/stranieri/richiesta-nuovo-g/"
 }
 },
 {
 "@type": "Question",
 "name": "Chi è il frontaliere secondo la legge svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il permesso G riguarda il lavoro in Svizzera con residenza principale all’estero e rientro almeno settimanale. La definizione fiscale dell’accordo è distinta: richiede un comune nella fascia di confine, attività nella regione prevista e rientro in linea di principio quotidiano. Il solo permesso non determina il regime fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 }
 ]
 }
 ]
 },

 fisco: {
 title: 'Calcolatore Imposte alla Fonte 2026 | Frontalieri',
 description: "Calcolatore delle imposte alla fonte in Ticino: verifica la tariffa applicabile, lo status fiscale, l'eventuale IRPEF italiana e il credito d'imposta.",
 keywords: 'tasse frontalieri 2026, calcolatore imposte alla fonte 2026, etax ticino 2026, dichiarazione redditi frontaliere, ristorni fiscali ticino, pensione frontaliere avs lpp, terzo pilastro 3a frontaliere, scadenze fiscali frontaliere, imposta alla fonte ticino, calcolo stipendio netto svizzera',
 ogTitle: 'Calcolatore Imposte alla Fonte 2026 | Frontaliere Ticino',
 ogDescription: "Calcola una stima delle imposte alla fonte in Ticino e del trattamento italiano, tenendo conto dello status fiscale e dei requisiti applicabili.",
 canonicalPath: '/tasse-e-pensione/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "CollectionPage",
 "name": "Fisco e Previdenza Frontalieri",
 "url": `${BASE_URL}/tasse-e-pensione/`,
 "description": "Strumenti e guide su fisco e previdenza per frontalieri Svizzera-Italia",
 "inLanguage": "it",
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "ItemList",
 "name": "Strumenti fiscali e previdenziali",
 "numberOfItems": 8,
 "itemListElement": [
 { "@type": "ListItem", "position": 1, "name": "Dichiarazione Redditi", "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi/` },
 { "@type": "ListItem", "position": 2, "name": "Ristorni Fiscali", "url": `${BASE_URL}/tasse-e-pensione/ristorni-fiscali/` },
 { "@type": "ListItem", "position": 3, "name": "Calendario Scadenze", "url": `${BASE_URL}/tasse-e-pensione/scadenze-fiscali/` },
 { "@type": "ListItem", "position": 4, "name": "Pianificatore Pensione AVS/LPP", "url": `${BASE_URL}/tasse-e-pensione/calcola-previdenza/` },
 { "@type": "ListItem", "position": 5, "name": "Simulatore Terzo Pilastro 3a", "url": `${BASE_URL}/tasse-e-pensione/simula-terzo-pilastro/` },
 { "@type": "ListItem", "position": 6, "name": "Quiz Fiscale", "url": `${BASE_URL}/tasse-e-pensione/quiz-fiscale/` },
 { "@type": "ListItem", "position": 7, "name": "Festività Ticino", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/` },
 { "@type": "ListItem", "position": 8, "name": "Credito d'Imposta", "url": `${BASE_URL}/tasse-e-pensione/credito-imposta/` }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Come funziona la tassazione dei frontalieri secondo il loro status fiscale?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’aliquota ordinaria dell’imposta alla fonte; l’Italia tassa il reddito concedendo il credito per l’imposta svizzera. L’80% non è una ripartizione del gettito tra i due Paesi. I vecchi frontalieri che soddisfano l’articolo 9 mantengono la tassazione esclusiva svizzera sul salario interessato. Il regime non termina automaticamente nel 2033 o nel 2034: il 2033 è l’ultimo anno fiscale dei ristorni svizzeri all’Italia. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Quanto paga di tasse un frontaliere in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "L'aliquota alla fonte dipende dalla tabella applicabile, dal reddito e dai dati personali. Usa il tariffario ufficiale dell'anno corrente e non affidarti a percentuali o esempi generici."
 }
 },
 {
 "@type": "Question",
 "name": "Il frontaliere deve pagare l'IRPEF in Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Solo i nuovi frontalieri che soddisfano la definizione fiscale dell'accordo sono tassati in Italia con credito per l'imposta svizzera. Il regime transitorio dell'articolo 9 si applica a chi ne soddisfa i requisiti; la data di assunzione da sola non decide."
 }
 },
 {
 "@type": "Question",
 "name": "Cos'è il terzo pilastro 3a e conviene al frontaliere?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il 3a è previdenza individuale vincolata. La convenienza dipende da accesso, costi, vincoli e trattamento fiscale, non da un rimborso garantito. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Come si calcola la pensione di un frontaliere?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "La pensione del frontaliere ha 3 componenti: AVS svizzera (1° pilastro, max CHF {pension.avsMax.dot}/mese nel {pension.year.plain} con 44 anni di contributi), LPP (2° pilastro, dipende dai contributi accumulati), e INPS italiana (per anni lavorati in Italia). I contributi si totalizzano grazie all'accordo bilaterale CH-UE."
 }
 },
 {
 "@type": "Question",
 "name": "Frontaliere: quanto paga di tasse totali tra Svizzera e Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Non esiste una percentuale totale valida per ogni stipendio: contano status fiscale, reddito e situazione familiare. I nuovi frontalieri fiscali pagano in Svizzera l’80% dell’aliquota ordinaria e sono tassati in Italia con credito per l’imposta svizzera. I vecchi qualificati ai sensi dell’articolo 9 conservano l’imposizione esclusiva svizzera sul salario interessato. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Come si compila il modello 730 da frontaliere?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Nel modello 730 un nuovo frontaliere indica lo stipendio svizzero nel quadro C con il codice 4, per intero: i 10.000 euro di franchigia li toglie chi calcola l'imposta. Il credito per l'imposta svizzera va nel quadro G, rigo G4. Il quadro CE serve solo a chi usa il modello Redditi Persone fisiche. Chi sceglie l'imposta sostitutiva italiana pari al 25% di quella svizzera, possibile solo in alcuni comuni, compila invece il rigo M38. In Ticino chi sceglie questa opzione paga il 100% dell'imposta alla fonte, non l'80%: su 100 franchi di imposta ordinaria, 100 in Ticino e 25 in Italia. Il termine del 730/2026 era il 30 settembre 2026. Istruzioni: https://www.agenziaentrate.gov.it/portale/documents/d/guest/730_-istruzioni_2026"
 }
 },
 {
 "@type": "Question",
 "name": "Cosa succede se non dichiaro il reddito svizzero in Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Se non presenti la dichiarazione, la sanzione è del 120% dell'imposta dovuta in Italia, con un minimo di 250 euro, più gli interessi. Se la presenti ma lasci fuori lo stipendio svizzero, è del 70% della maggiore imposta. Una dichiarazione presentata entro 90 giorni dalla scadenza è ancora valida, e le sanzioni scendono se rimedi prima di un controllo. Se l'imposta evasa supera 50.000 euro, non presentare la dichiarazione può essere un reato. Chi deve segnalare conti esteri nel quadro RW e non lo fa paga dal 3% al 15% degli importi non dichiarati; di regola il frontaliere non deve segnalare il conto che ha nel Paese in cui lavora. Un vecchio frontaliere non dichiara lo stipendio svizzero in Italia. Fonti: D.Lgs. 471/1997, art. 1; D.L. 167/1990, art. 5; D.Lgs. 74/2000, art. 5. Dal 2027 queste regole stanno nel D.Lgs. 173/2024."
 }
 }
 ]
 }
 ]
 },

 withholdingRates2027: {
 title: 'Tabelle ufficiali imposta alla fonte Ticino 2027',
 h1: 'Aliquote alla fonte in Ticino dal 2027',
 description: 'PDF ufficiali Ticino dal 1° gennaio 2027: A/B/C/H, R/S/T/U e nuove tabelle W/X/Y/Z per residenti all’estero fuori dall’accordo.',
 keywords: 'tabelle imposta alla fonte ticino 2027, aliquote frontalieri ticino 2027, W X Y Z, tariffe R S T U',
 ogTitle: 'Tabelle ufficiali imposta alla fonte Ticino 2027',
 ogDescription: 'PDF ufficiali Ticino dal 1° gennaio 2027: A/B/C/H, R/S/T/U e nuove tabelle W/X/Y/Z per residenti all’estero fuori dall’accordo.',
 canonicalPath: '/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2027/',
 },

 withholdingRates: {
 title: 'Tabelle ufficiali imposta alla fonte Ticino 2026',
 h1: 'Tabelle ufficiali imposta alla fonte Ticino 2026',
 description: 'PDF ufficiali dell’imposta alla fonte Ticino 2026: A/B/C/H e R/S/T/U per i nuovi frontalieri. Gli esempi del simulatore sono stime.',
 keywords: 'tabelle imposta alla fonte 2026 ticino, tabella imposta alla fonte ticino 2026, tariffe ufficiali A B C H ticino, tariffe R S T U nuovi frontalieri, quellensteuer ticino 2026, imposta alla fonte frontalieri ticino',
 ogTitle: 'Tabelle ufficiali imposta alla fonte Ticino 2026',
 ogDescription: 'PDF ufficiali dell’imposta alla fonte Ticino 2026: A/B/C/H e R/S/T/U per i nuovi frontalieri. Gli esempi del simulatore sono stime.',
 canonicalPath: '/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2026/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Tabelle ufficiali imposta alla fonte Ticino 2026",
 "url": `${BASE_URL}/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2026/`,
 "description": "PDF ufficiali 2026 del Canton Ticino per i dipendenti assoggettati all’imposta alla fonte, inclusi i nuovi frontalieri fiscali, con esempi indicativi del simulatore.",
 "inLanguage": "it"
 },
 {
 "@context": "https://schema.org",
 "@type": "ItemList",
 "name": "Strumenti collegati imposta alla fonte Ticino 2026",
 "numberOfItems": 4,
 "itemListElement": [
 { "@type": "ListItem", "position": 1, "name": "Simulatore netto frontalieri", "url": `${BASE_URL}/` },
 { "@type": "ListItem", "position": 2, "name": "Simula busta paga", "url": `${BASE_URL}/calcola-stipendio/simula-busta-paga/` },
 { "@type": "ListItem", "position": 3, "name": "Credito d'imposta", "url": `${BASE_URL}/tasse-e-pensione/credito-imposta/` },
 { "@type": "ListItem", "position": 4, "name": "Dichiarazione fiscale svizzera", "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi-svizzera/` }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Qual è la differenza tra tabella A, B, C e H?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "La tabella A si usa di norma per persone sole senza figli. La B per coniugati con un solo reddito. La C per coniugati con due redditi. La H per genitori soli con figli a carico."
 }
 },
 {
 "@type": "Question",
 "name": "La tabella dipende dal Comune italiano di residenza?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il Comune di residenza può contribuire a determinare lo status di frontaliere fiscale. All’interno del gruppo applicabile, il codice dipende dalla situazione familiare."
 }
 },
 {
 "@type": "Question",
 "name": "Perché la percentuale in busta paga può differire dal simulatore?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Le cause più comuni sono tabella errata, figli non registrati, tredicesima, bonus, periodo di paga o differenze tra lordo annuo e lordo mensile usato dal payroll."
 }
 }
 ]
 }
 ]
 },

 newFrontierTaxSim: {
 // SEO target: query "simulazione tasse nuovi frontalieri" (rank ~2.9, CTR
 // 29.7%). Title leads with the exact phrase + year + value-prop. H1 set
 // explicitly so it differs from <title> (Semrush W3) while still carrying
 // the verbatim query.
 title: 'Simulazione tasse nuovi frontalieri 2026: calcolo netto',
 h1: 'Simulazione tasse nuovi frontalieri 2026 — Accordo Italia-Svizzera',
 description: 'Simulazione tasse nuovi frontalieri 2026: imposta alla fonte Ticino, IRPEF con franchigia €10.000 e credito d\'imposta. Simulatore gratuito, no registrazione.',
 keywords: 'simulazione tasse nuovi frontalieri, calcolo tasse nuovi frontalieri 2026, imposta alla fonte nuovi frontalieri, IRPEF frontalieri franchigia 10000, nuovo accordo frontalieri tasse, doppia imposizione nuovi frontalieri, differenza vecchi nuovi frontalieri tasse, franchigia nuovi frontalieri',
 ogTitle: 'Simulazione tasse nuovi frontalieri 2026 — Calcolo netto',
 ogDescription: 'Simulazione tasse nuovi frontalieri 2026: imposta alla fonte CH + IRPEF Italia con franchigia €10.000 e credito d\'imposta. Calcolo gratuito, risultato in EUR.',
 canonicalPath: '/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "CreativeWork",
 "name": "Modello di stima fiscale per i nuovi frontalieri",
 "url": `${BASE_URL}/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/`,
 "description": "Modello di stima del simulatore per i nuovi frontalieri, basato sui parametri dell’imposta alla fonte, dell’IRPEF e del credito d’imposta.",
 "dateModified": FISCAL_PARAMS_UPDATED_AT,
 "provider": {
 "@type": "Organization",
 "name": "Frontaliere Ticino",
 "url": BASE_URL
 }
 },
 {
 "@context": "https://schema.org",
 "@type": "HowTo",
 "name": "Come simulare le tasse come nuovo frontaliere",
 "description": "Guida al calcolo delle tasse per i nuovi frontalieri fiscali: imposta svizzera, IRPEF italiana e credito d’imposta nel simulatore gratuito di Frontaliere Ticino.",
 "totalTime": "PT2M",
 "step": [
 { "@type": "HowToStep", "position": 1, "name": "Inserisci lo stipendio lordo annuo in CHF", "text": "Inserisci il tuo stipendio lordo annuo in franchi svizzeri. Il simulatore lo userà per calcolare contributi sociali (AVS 5,3%, LPP, AC 1,1%) e imposta alla fonte.", "url": `${BASE_URL}/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/` },
 { "@type": "HowToStep", "position": 2, "name": "Seleziona stato civile e numero di figli", "text": "Scegli stato civile (celibe/nubile, coniugato, genitore solo) e indica i figli a carico. Questi dati determinano la tariffa d'imposta alla fonte (R, S, T o U per i nuovi frontalieri con comune entro i 20 km; A, B, C, H per i vecchi frontalieri; oltre 20 km W, X, Y, Z dal 2027) e le detrazioni IRPEF.", "url": `${BASE_URL}/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/` },
 { "@type": "HowToStep", "position": 3, "name": "Scegli il tipo di frontaliere e la zona di residenza", "text": "Indica se sei un nuovo o un vecchio frontaliere e se risiedi entro o oltre i 20 km; la percentuale di addizionale IRPEF si può modificare. Per il regime dell'accordo contano anche l'inclusione del comune nell'elenco ufficiale, il lavoro nei Cantoni previsti e il rientro abituale; la distanza da sola non determina l'aliquota.", "url": `${BASE_URL}/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/` },
 { "@type": "HowToStep", "position": 4, "name": "Leggi il risultato: netto mensile in EUR", "text": "Il simulatore stima imposta alla fonte, imposta italiana e credito quando applicabili. Il trattamento dipende dallo status fiscale e dai requisiti della legge italiana per l'eventuale franchigia di 10.000 €; verifica i risultati con le autorità competenti.", "url": `${BASE_URL}/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/` }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Come vengono tassati i nuovi frontalieri dal 2024?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Dal 2024 i nuovi frontalieri fiscali ammessi dall’accordo pagano l’80% dell’ordinaria imposta alla fonte svizzera e l’imposta italiana con credito per quella svizzera. Sono nuovi coloro che soddisfano la definizione fiscale ma non beneficiano dell’articolo 9 per attività qualificante tra il 31 dicembre 2018 e il 17 luglio 2023. La franchigia italiana di €10.000 richiede separatamente i requisiti della normativa italiana. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Cos'è la franchigia di €10.000 per i nuovi frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "L'articolo 4 della legge 83/2023 fissa a 10.000 € la soglia esclusa dall'imposizione per redditi di lavoro dipendente qualificati, se ricorrono i requisiti previsti; non è una franchigia determinata dalla sola data di assunzione. Fonte: https://documenti.camera.it/leg19/dossier/testi/FI0093.htm"
 }
 },
 {
 "@type": "Question",
 "name": "Come funziona il credito d'imposta per evitare la doppia tassazione?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "L'imposta pagata in Svizzera si scala dall'IRPEF con il credito d'imposta. Nel modello 730 il credito va nel quadro G, rigo G4; nel modello Redditi Persone fisiche va nel quadro CE. Il credito non può superare la quota di IRPEF relativa al reddito svizzero."
 }
 },
 {
 "@type": "Question",
 "name": "Come calcolo lo stipendio netto come nuovo frontaliere?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Usa il simulatore gratuito: inserisci lo stipendio lordo annuo in CHF, stato civile, figli, tipo di frontaliere e zona di residenza. Il calcolatore applica automaticamente contributi svizzeri (AVS, LPP, AC), imposta alla fonte del Ticino dalla tariffa ufficiale in vigore (R, S, T, U per i nuovi frontalieri), IRPEF con franchigia e credito d'imposta, mostrando il netto mensile in EUR."
 }
 },
 {
 "@type": "Question",
 "name": "Quali sono i passaggi per calcolare le tasse dei nuovi frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il calcolo segue tre fasi: prima si sottraggono i contributi sociali svizzeri (AVS 5,3%, AC 1,1%, LPP in base all'età), poi si legge l'imposta alla fonte nella tariffa ufficiale del Ticino in vigore (R, S, T o U per i nuovi frontalieri, che include già il tetto dell'80% dell'aliquota ordinaria), infine si calcola l'IRPEF italiana sul reddito convertito in EUR meno la franchigia di €10.000, detraendo il credito d'imposta per le tasse già versate in Svizzera."
 }
 },
 {
 "@type": "Question",
 "name": "Differenza tra vecchi e nuovi frontalieri per le tasse?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per i vecchi frontalieri qualificati dall’articolo 9 il salario coperto dal regime è imponibile soltanto in Svizzera. Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’imposta alla fonte ordinaria e l’Italia tassa il reddito con credito per l’imposta svizzera. L’attività qualificante tra il 31 dicembre 2018 e il 17 luglio 2023, la residenza e il rientro distinguono gli status: la differenza netta va simulata sul caso concreto. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 { "@type": "Question", "name": "Esempio: quanto resta di 60.000 e 80.000 CHF lordi come nuovo frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "Un nuovo frontaliere single con comune entro i 20 km (30 anni, nessun figlio, nessun premio sanitario, cambio illustrativo fisso 1,0841) con 60.000 CHF lordi ne trattiene circa 40.062 netti all'anno (43.432 euro) e con 80.000 CHF lordi circa 49.289 (53.434 euro). Un coniugato con un solo reddito e due figli, con 80.000 CHF lordi, ne trattiene circa 55.809 (60.502 euro). Sono stime del calcolatore con le regole 2026, con LPP sul salario coordinato (minimo legale); la tabella con tutti gli otto profili è su questa pagina." } },
 { "@type": "Question", "name": "Quali tariffe R, S, T e U dell'imposta alla fonte si applicano ai nuovi frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Per i nuovi frontalieri con comune entro i 20 km la tariffa ufficiale del Ticino usa i codici R (persona sola senza figli), S (coniugato con un solo reddito), T (coniugato con due redditi) e U (persona sola con figli); la cifra dopo la lettera è il numero di figli, per esempio R0, S2, T2, U1. Queste tariffe includono già il tetto dell'80% dell'accordo: non si applica nessun ulteriore sconto. Nel 2026 gli altri casi (vecchi frontalieri, residenti, oltre i 20 km) usano A, B, C e H. Dal 1° gennaio 2027 in Ticino chi abita all'estero e non rientra nell'Accordo (comune fuori elenco o rientro settimanale) e chi sceglie in Italia l'imposta sostitutiva del 25% usano le tabelle W, X, Y e Z, senza deduzione cantonale per i figli. Esempi del calcolatore con la tariffa 2026: 80.000 CHF lordi, single (R0): 7.120 CHF di imposta alla fonte; coniugato con un reddito e due figli (S2): 1.448 CHF; genitore solo con un figlio e 60.000 CHF lordi (U1): 1.314 CHF. Fonte: https://www.estv.admin.ch/de/quellensteuertarife-import-in-lohnbuchhaltungssysteme" } },
 { "@type": "Question", "name": "Gli assegni familiari si tassano per un nuovo frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "In Svizzera sì, in Italia no. Gli assegni familiari ticinesi (215 CHF al mese per figlio, 268 in formazione; il simulatore usa 2.580 CHF all'anno per figlio) sono soggetti all'imposta alla fonte svizzera e quindi entrano nella base della tariffa: con due figli, 80.000 CHF lordi diventano una base di 85.160 CHF. Per i frontalieri non sono reddito IRPEF italiano (L. 83/2023, art. 6). Fonti: https://sozialversicherungen.admin.ch/it/d/6423/download e https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2023-06-13;83" } },
 { "@type": "Question", "name": "Cosa cambia nel 2027 per la tassazione dei nuovi frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Dal 1° gennaio 2027 si applica il nuovo testo unico italiano delle imposte sui redditi (D.Lgs. 117/2026, art. 377); la franchigia di 10.000 € passa all'art. 217. Una proposta della legge di bilancio (A.C. 3174-bis, art. 9) porterebbe il secondo scaglione IRPEF al 33% fino a 55.000 € e una tassa salute fissa di 30-150 € al mese: sono proposte, non legge. La tariffa ticinese 2027 dell'imposta alla fonte è pubblicata (AFC, 10 dicembre 2026). Il simulatore usa la tariffa dell'anno scritto accanto al risultato. Dal 2027 in Ticino i nuovi frontalieri perdono la deduzione cantonale per i figli; i vecchi la mantengono. Contributi e scaglioni IRPEF del simulatore sono quelli del 2026. Fonti: https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2026-06-19;117 e https://documenti.camera.it/leg19/dossier/Pdf/ID0016vol1.pdf" } },
 { "@type": "Question", "name": "Cos'è l'imposta sostitutiva al 25% per i frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "L'art. 221 del nuovo testo unico (D.Lgs. 117/2026, applicabile dal 2027) codifica l'opzione introdotta dall'art. 6 del D.L. 113/2024 (convertito dalla L. 143/2024), che vale dal periodo d'imposta 2024. I residenti nei comuni elencati nell'Allegato H (per le province di Brescia e Sondrio, nell'Allegato I, con lavoro in Ticino o Vallese) possono optare per un'imposta sostitutiva di IRPEF e addizionali pari al 25% delle imposte svizzere, se sono frontalieri ai sensi dell'Accordo del 2020, se il 17 luglio 2023 lavoravano in Svizzera (Grigioni, Ticino o Vallese, per un datore svizzero) oppure lo avevano fatto tra il 31 dicembre 2018 e quella data, e se i redditi sono tassati in Svizzera. Chi ha smesso di lavorare in Svizzera prima del 31 dicembre 2018 non rientra. Le imposte svizzere sugli stessi redditi non si detraggono. In Ticino chi sceglie questa opzione paga il 100% dell'imposta alla fonte, non l'80%: su 100 franchi di imposta ordinaria, 100 in Ticino e 25 in Italia. Il simulatore non la modella: verifica comune e requisiti prima di farci affidamento. Fonte: https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2026-06-19;117" } }
 ]
 }
 ]
 },

 vita: {
 title: 'Vita in Ticino per Frontalieri | Trasporti, Casa, Servizi',
 description: "Vivere in Ticino: casa, trasporti, servizi e confronto dei costi con l’Italia. Consulta fonti ufficiali e valuta le spese in base alla tua situazione.",
 keywords: 'vivere in ticino frontaliere, trasporti frontalieri svizzera, aziende ticino lavoro, scuole svizzera italiana, asili nido ticino, comuni frontiera svizzera italia, vivere svizzera vs italia',
 ogTitle: 'Vita in Ticino per Frontalieri 2026 | Guida Pratica',
 ogDescription: "Guida pratica alla vita in Ticino: abitazione, servizi e spostamenti. I costi dipendono da comune, nucleo familiare e situazione personale.",
 canonicalPath: '/vivere-in-ticino/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "CollectionPage",
 "name": "Vita in Ticino per Frontalieri",
 "url": `${BASE_URL}/vivere-in-ticino/`,
 "description": "Guide e strumenti sulla vita quotidiana in Ticino per lavoratori frontalieri",
 "inLanguage": "it",
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "ItemList",
 "name": "Guide vita in Ticino",
 "numberOfItems": 8,
 "itemListElement": [
 { "@type": "ListItem", "position": 1, "name": "Trasporti Frontalieri", "url": `${BASE_URL}/vivere-in-ticino/trasporti-frontalieri/` },
 { "@type": "ListItem", "position": 2, "name": "Vivere in Svizzera", "url": `${BASE_URL}/vivere-in-ticino/vivere-in-svizzera/` },
 { "@type": "ListItem", "position": 3, "name": "Vivere in Italia", "url": `${BASE_URL}/vivere-in-ticino/vivere-in-italia/` },
 { "@type": "ListItem", "position": 4, "name": "Aziende Svizzera Italiana", "url": `${BASE_URL}/vivere-in-ticino/aziende-svizzera-italiana/` },
 { "@type": "ListItem", "position": 5, "name": "Scuole Svizzera Italiana", "url": `${BASE_URL}/vivere-in-ticino/scuole-svizzera-italiana/` },
 { "@type": "ListItem", "position": 6, "name": "Attrazioni Ticino", "url": `${BASE_URL}/vivere-in-ticino/attrazioni-svizzera-italiana/` },
 { "@type": "ListItem", "position": 7, "name": "Confronta Asili Nido", "url": `${BASE_URL}/vivere-in-ticino/confronta-asili-nido/` },
 { "@type": "ListItem", "position": 8, "name": "Comuni di Frontiera", "url": `${BASE_URL}/vivere-in-ticino/comuni-di-frontiera/` }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Conviene vivere in Svizzera o in Italia come frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "La scelta dipende da reddito e regime fiscale applicabile, comune, abitazione, copertura sanitaria, famiglia e tragitto. G e B descrivono situazioni di residenza diverse e non determinano da soli un risparmio o il trattamento fiscale. L’accordo Italia–Svizzera sui frontalieri è entrato in vigore il 17 luglio 2023 e distingue nuove categorie dal regime transitorio; verifica i requisiti nelle FAQ ufficiali dell’AFC: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { "@type": "Question", "name": "Quali sono i migliori comuni italiani per frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "I comuni più scelti dai frontalieri sono quelli entro 20 km dal confine svizzero nelle province di Como, Varese e Verbano-Cusio-Ossola. Comuni come Cantù, Olgiate Comasco, Luino, Lavena Ponte Tresa e Ponte Tresa offrono buoni collegamenti, costi contenuti e servizi per famiglie. La classifica varia in base al valico di riferimento e al luogo di lavoro in Ticino." } },
 { "@type": "Question", "name": "Quanto costa il pendolarismo da frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "Dipende da percorso, mezzo e parcheggio. In auto somma il carburante per i chilometri di andata e ritorno nei giorni lavorati, l'usura, il parcheggio e, se usi l'autostrada svizzera, il contrassegno (CHF 40 l'anno). Con i mezzi pubblici confronta l'abbonamento transfrontaliero sul tuo tragitto. Ai tempi di viaggio va aggiunta l'attesa al valico, che cambia da un'ora all'altra." } },
 { "@type": "Question", "name": "Come funziona l'assicurazione sanitaria per i frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Il diritto di opzione dipende da cittadinanza e domicilio. Chi ne beneficia e sceglie il SSN deve chiedere formalmente l’esenzione alla competente autorità del Cantone di lavoro entro tre mesi dall’inizio del contratto; la sola iscrizione al SSN non basta. La scelta non si modifica liberamente: eventuali nuovi eventi vanno verificati con il Cantone. Il SSN è finanziato dalla fiscalità e da trasferimenti pubblici: non è un premio assicurativo confrontabile con “contributi INPS inferiori”. Ticket ed eventuali contributi sanitari dipendono dal regime applicabile, da verificare con l’ASL. Durante un soggiorno temporaneo in Svizzera, chi ha diritto a usare la TEAM può ricevere cure medicalmente necessarie nel sistema pubblico, tenendo conto della natura delle cure e della durata del soggiorno, alle condizioni e ai costi previsti per gli assicurati locali. Non si tratta soltanto di emergenze e non è garantita la gratuità. La TEAM non copre viaggi effettuati per ricevere cure programmate, cure private o rimpatrio; le cure programmate e la copertura nel Paese di residenza seguono procedure distinte da verificare prima con ASL e assicuratore. L’ammissibilità dipende anche da affiliazione e cittadinanza: non basta presumere che ogni tessera sia utilizzabile in Svizzera. https://employment-social-affairs.ec.europa.eu/policies-and-activities/moving-working-europe/eu-social-security-coordination/european-health-insurance-card_en" } }
 ]
 }
 ]
 },
 exchange: {
 title: EXCHANGE_METADATA.it.title,
 h1: EXCHANGE_METADATA.it.title,
 description: EXCHANGE_METADATA.it.description,
 keywords: "cambio franco euro, conversione chf eur, tasso di riferimento franco euro, storico chf eur, commissioni cambio valuta",
 ogTitle: EXCHANGE_METADATA.it.title,
 ogDescription: EXCHANGE_METADATA.it.description,
 canonicalPath: '/compara-servizi/cambio-franco-euro/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Comparatore Cambio Franco Euro",
 "url": `${BASE_URL}/compara-servizi/cambio-franco-euro/`,
 "description": "Converti franchi svizzeri in euro al tasso di riferimento con fonte e data. Consulta lo storico e stima il risultato con una commissione in CHF o EUR.",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "ExchangeRateSpecification",
 "name": "Franco svizzero (CHF) — Euro (EUR) cambio di riferimento",
 "currency": "CHF",
 "currentExchangeRate": {
 "@type": "UnitPriceSpecification",
 "price": EXCHANGE_RATE_EUR,
 "priceCurrency": "EUR",
 "validFrom": EXCHANGE_RATE_DATE,
 "referenceQuantity": {
 "@type": "QuantitativeValue",
 "value": "1",
 "unitCode": "CHF"
 }
 }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Come si calcola il controvalore di riferimento?", "acceptedAnswer": { "@type": "Answer", "text": "Moltiplica l’importo in CHF per il tasso espresso in EUR per 1 CHF. La pagina mostra data e fonte dello snapshot." } },
 { "@type": "Question", "name": "Come si calcola la stima dopo la commissione?", "acceptedAnswer": { "@type": "Answer", "text": "Se la commissione è in CHF, sottraila prima della conversione. Se è in EUR, sottraila dal controvalore già convertito. Il calcolo usa il costo che inserisci." } },
 { "@type": "Question", "name": "Come confronto due preventivi di cambio?", "acceptedAnswer": { "@type": "Answer", "text": "Richiedi preventivi per lo stesso importo, metodo di pagamento e modalità di accredito. Confronta gli euro accreditati e verifica eventuali costi esterni e validità." } },
 { "@type": "Question", "name": "Che cosa mostra lo storico del cambio?", "acceptedAnswer": { "@type": "Answer", "text": "Lo storico documenta i tassi di riferimento rilevati nel periodo selezionato. Per conoscere l’importo effettivo di un trasferimento, verifica il preventivo prima di confermare." } }
 ]
 }
 ]
 },

 mobile: {
 title: 'Operatori Mobili Svizzera e Italia | Frontaliere Ticino',
 description: 'Confronta 17 operatori mobili IT+CH per frontalieri: Vodafone, Fastweb, ho. Mobile con Roam-Like-Home CH, Spusu, Wingo, Sunrise, Yallo. Costi reali maggio 2026.',
 keywords: 'operatori mobili svizzera italia frontalieri, roaming svizzera, vodafone roam like home svizzera, fastweb mobile svizzera, spusu oltreconfine, ho mobile svizzera, swisscom salt sunrise yallo wingo, m-budget digitec connect, opzione svizzera tim windtre',
 ogTitle: 'Operatori Mobili IT+CH per Frontalieri | Confronto 2026',
 ogDescription: '📱 Confronta 17 operatori mobili IT+CH con roaming Italia↔Svizzera. Vodafone e Fastweb includono 32 GB CH, Spusu 10 GB CH a 9.98€/mese. Trova il piano migliore per frontalieri.',
 canonicalPath: '/compara-servizi/confronta-operatori-mobili/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Confronto Operatori Mobili per Frontalieri",
 "url": `${BASE_URL}/compara-servizi/confronta-operatori-mobili/`,
 "description": "Confronto costi mensili di 17 operatori mobili italiani e svizzeri (8 IT + 9 CH) con roaming Italia↔Svizzera per frontalieri",
 "applicationCategory": "UtilitiesApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Quale operatore italiano include il roaming in Svizzera per frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Dal settembre 2025 Vodafone Italia (32 GB CH inclusi nel piano Start a 9.95€), Fastweb Mobile (32 GB CH a 9.95€) e ho. Mobile (Roam-Like-Home CH dall'8 settembre 2025) applicano le condizioni nazionali anche in Svizzera. Spusu Oltreconfine include 10 GB CH dedicati + 2000 min verso numeri CH a 9.98€/mese." } },
 { "@type": "Question", "name": "Quanto costa un abbonamento mobile in Svizzera per frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "I piani CH per frontalieri partono da CHF 25/mese (Digitec Connect, 1 GB UE) e CHF 27.95/mese (Wingo Europe Go, 8 GB UE) fino a CHF 81.80/mese (Swisscom blue M, 40 GB UE). Un buon compromesso si trova attorno a CHF 29.90/mese con Yallo Europe o Sunrise Swiss Travel+ (illim 8 paesi UE inclusa IT)." } },
 { "@type": "Question", "name": "Posso usare una SIM italiana in Svizzera come frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "Sì, e dal settembre 2025 Vodafone, Fastweb e ho. Mobile non applicano più costi extra in Svizzera. Resta valido il limite di uso prevalente all'estero (oltre 4 mesi) oltre il quale l'operatore può applicare sovrapprezzi. Per uso prevalente in CH conviene un operatore svizzero." } },
 { "@type": "Question", "name": "Qual è il piano mobile più economico con roaming per frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Lato Italia il più economico è Spusu Oltreconfine a 9.98€/mese con 10 GB CH dedicati + 2000 min verso CH, seguito da Vodafone Start e Fastweb Mobile Start a 9.95€ con 32 GB CH inclusi. Lato Svizzera il più economico con roaming UE è Digitec Connect a CHF 25/mese (1 GB UE) o Wingo Europe Go a CHF 27.95/mese (8 GB UE)." } }
 ]
 }
 ]
 },

 transport: {
 title: 'Trasporti frontalieri Ticino: treno o auto Como-Lugano',
 description: 'Treno o auto tra Como e Lugano: abbonamento Arcobaleno e benzina a confronto su 20 giorni al mese, con listino, vignetta e costi da aggiungere.',
 keywords: 'costi trasporto frontalieri, calcolo costi auto, abbonamento treno svizzera, trenitalia frontalieri, ffs ticino, pedaggi autostrada, costo benzina diesel, usura auto, trasporti pubblici frontalieri',
 ogTitle: 'Calcolo Costi Trasporto Frontalieri | Auto vs Treno',
 ogDescription: '🚗 Calcola i costi reali di trasporto per frontalieri. Confronta auto, treno e bus per trovare la soluzione più conveniente!',
 canonicalPath: '/vivere-in-ticino/trasporti-frontalieri/',
 h1: 'Trasporti frontalieri Ticino: treno, auto e abbonamenti',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Calcolatore Costi Trasporto Frontalieri",
 "url": `${BASE_URL}/vivere-in-ticino/trasporti-frontalieri/`,
 "description": "Calcola e confronta i costi reali di trasporto per frontalieri: auto, treno e bus",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 }
 },

 health: {
 title: 'Premi LAMal per frontalieri in Ticino | Casse malati',
 description: 'Confronta i premi LAMal ufficiali per residenti in Italia o Svizzera per anno, età e copertura infortuni. Vedi premi mensili e annui.',
 keywords: 'premi lamal frontaliere, casse malati frontaliere ticino, assicurazione sanitaria ticino, premi assicurazione frontalieri, helsana css confronto, swica visana sanitas, franchigia assicurazione svizzera, cassa malati frontalieri, premi lamal ticino',
 ogTitle: 'Premi LAMal per frontalieri in Ticino | Casse malati',
 ogDescription: 'Confronta i premi LAMal ufficiali per residenti in Italia o Svizzera per anno, età e copertura infortuni. Vedi premi mensili e annui.',
 canonicalPath: '/compara-servizi/confronta-casse-malati/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Comparatore Assicurazioni Sanitarie LAMal",
 "url": `${BASE_URL}/compara-servizi/confronta-casse-malati/`,
 "description": "Confronta i premi LAMal secondo il Paese di domicilio, la fascia d’età e la copertura infortuni",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "I frontalieri devono avere l'assicurazione sanitaria svizzera?", "acceptedAnswer": { "@type": "Answer", "text": "Sì, i frontalieri hanno l'obbligo di assicurazione sanitaria LAMal in Svizzera entro 3 mesi dall'inizio del lavoro. In alternativa, possono esercitare il diritto di opzione per restare coperti dal SSN italiano." } },
 { "@type": "Question", "name": "Quanto costa l'assicurazione LAMal per un frontaliere in Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "Per i frontalieri residenti in Italia valgono i premi LAMal del Paese di domicilio, non quelli del Cantone di lavoro. Consulta la tabella dei premi UFSP per l’Italia con anno e copertura infortuni. La franchigia ordinaria è CHF 300 per gli adulti e CHF 0 per i bambini. Le franchigie opzionali e i modelli HMO e Telmed non si applicano a queste tariffe." } },
 { "@type": "Question", "name": "Qual è la cassa malati più economica per frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Dipende da età e copertura infortuni. Le prestazioni dell’assicurazione di base sono stabilite dalla legge e non cambiano da una cassa all’altra: per i residenti in Italia confronta nel comparatore il premio di ciascun assicuratore nell’anno in corso." } },
 { "@type": "Question", "name": "Cos'è il diritto di opzione per l'assicurazione sanitaria dei frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "I cittadini UE residenti in Italia che hanno diritto di opzione possono chiedere l’esenzione dalla LAMal all’autorità competente del Cantone di lavoro entro tre mesi dall’inizio dell’attività. La domanda deve essere formale: la sola iscrizione al SSN non basta. La scelta non si modifica liberamente. Per chi era assicurato LAMal, la nascita di un figlio può consentire un nuovo esercizio entro tre mesi, secondo la situazione familiare: verificare prima con il Cantone e l’ASL. Fonte: UFSP, https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera" } },
 { "@type": "Question", "name": "Cosa copre l'assicurazione LAMal per frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "La LAMal copre cure mediche, ospedaliere e farmaceutiche in Svizzera. Chi è assicurato in Svizzera e risiede in Italia usa il modulo S1, rilasciato dalla cassa malati, per registrarsi presso l’istituzione italiana e accedere alle cure secondo le regole del Paese di domicilio. La TEAM riguarda le prestazioni necessarie durante soggiorni temporanei in altri Paesi UE o AELS o nel Regno Unito. Fonte UFSP: https://www.bag.admin.ch/it/assicurazione-malattie-partecipazione-ai-costi-degli-assicurati-in-svizzera" } },
 { "@type": "Question", "name": "La LAMal è davvero obbligatoria per tutti i frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "I cittadini UE residenti in Italia che hanno diritto di opzione possono chiedere l’esenzione dalla LAMal all’autorità competente del Cantone di lavoro entro tre mesi dall’inizio dell’attività. La domanda deve essere formale: la sola iscrizione al SSN non basta. La scelta non si modifica liberamente. Per chi era assicurato LAMal, la nascita di un figlio può consentire un nuovo esercizio entro tre mesi, secondo la situazione familiare: verificare prima con il Cantone e l’ASL. Fonte: UFSP, https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera" } },
 { "@type": "Question", "name": "Come cambiare cassa malati frontaliere senza penali?", "acceptedAnswer": { "@type": "Answer", "text": "Dopo la notifica dei nuovi premi, la disdetta deve arrivare all’assicuratore entro il 30 novembre per cambiare dal 1° gennaio. Con la franchigia ordinaria, quella dei residenti in Italia, si può cambiare assicuratore anche dal 1° luglio con disdetta entro il 31 marzo. Fa stato la data di ricezione, non il timbro postale. Fonte UFSP: https://www.bag.admin.ch/dam/it/sd-web/UaUqe-X7nP5h/wechsel-in-der-okp-erklaerung-begriffe-2025.pdf#page=2" } },
 { "@type": "Question", "name": "LAMal o SSN: cosa conviene per la famiglia del frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "L’opzione e la copertura dei familiari dipendono dalla situazione. Per chi ha diritto all’opzione, verifica l’esenzione e la copertura con il Cantone di lavoro e l’ASL. Usa i premi LAMal per ciascuna fascia d’età e confrontali con eventuali costi applicabili al nucleo." } }
 ]
 }
 ]
 },

 banks: {
 title: 'Confronto banche per frontalieri Svizzera–Italia',
 description: 'Confronta canoni, supplementi di residenza, carte, prelievi, bonifici e cambio CHF/EUR per chi lavora in Svizzera e vive in Italia.',
 keywords: 'confronto banche frontalieri, conto corrente Ticino, canone banca Svizzera Italia, supplemento residenza estera, bonifico e cambio CHF EUR',
 ogTitle: 'Confronto banche per frontalieri Svizzera–Italia',
 ogDescription: 'Confronta canoni, supplementi di residenza, carte, prelievi, bonifici e cambio CHF/EUR per chi lavora in Svizzera e vive in Italia.',
 canonicalPath: '/compara-servizi/confronta-banche/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Confronto banche per frontalieri Svizzera–Italia",
 "url": `${BASE_URL}/compara-servizi/confronta-banche/`,
 "description": "Confronta canoni, supplementi di residenza, carte, prelievi, bonifici e cambio CHF/EUR per chi lavora in Svizzera e vive in Italia.",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 }
 },

 pension: {
 title: 'Pensione Frontalieri AVS e LPP | Calcolo Previdenza CH-IT',
 description: 'Un frontaliere versa il 5,3% in AVS e 3,5–9% in LPP. Con 30 anni di contributi la rendita AVS è al massimo {pension.avsMax30Years.dot} CHF/mese. Calcola la pensione CH-IT.',
 keywords: 'pensione frontalieri, calcolo lpp, avs svizzera, inps italia, secondo pilastro svizzera, contributi pensionistici, totalizzazione pensione, età pensionabile svizzera, previdenza frontalieri, cassa pensione ticino',
 ogTitle: 'Pensione Frontalieri AVS e LPP | Calcolo Previdenza CH-IT',
 ogDescription: 'Pensione frontalieri: AVS (5,3% del lordo) + LPP (3,5–9%) + INPS italiano. Con 30 anni di contributi la rendita AVS è al massimo {pension.avsMax30Years.dot} CHF/mese. Calcola la tua previdenza combinata CH-IT.',
 canonicalPath: '/tasse-e-pensione/calcola-previdenza/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Pianificatore Pensione Frontalieri",
 "url": `${BASE_URL}/tasse-e-pensione/calcola-previdenza/`,
 "description": "Strumento per calcolare e pianificare la pensione dei lavoratori frontalieri tra Svizzera e Italia",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Come si calcola la pensione AVS per un frontaliere?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "La rendita AVS dipende dagli anni di contribuzione e dal reddito medio. Con 44 anni di contributi (scala 44) si ottiene la rendita completa: minima CHF {pension.avsMin.dot}/mese, massima CHF {pension.avsMax.dot}/mese nel {pension.year.plain}, più la tredicesima rendita da dicembre 2026. Ogni anno mancante riduce la rendita di 1/44. Anche pochi anni di contributi AVS generano un diritto pensionistico grazie alla totalizzazione con i periodi INPS."
 }
 },
 {
 "@type": "Question",
 "name": "Posso riscuotere il secondo pilastro LPP quando lascio la Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "I frontalieri UE possono riscuotere la parte sovraobbligatoria del 2° pilastro al momento della partenza. La parte obbligatoria resta in un conto di libero passaggio fino all'età pensionabile, salvo eccezioni (avvio attività indipendente, acquisto casa principale). Prima del prelievo è fondamentale valutare la tassazione nel cantone di residenza della cassa pensione, che varia sensibilmente."
 }
 },
 {
 "@type": "Question",
 "name": "Come funziona la totalizzazione dei contributi Svizzera-Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Grazie agli accordi bilaterali, i periodi contributivi in Svizzera e in Italia si sommano per raggiungere il diritto alla pensione in ciascun Paese. Ogni Stato paga la propria quota (pro-rata) in base agli anni effettivi di contribuzione."
 }
 },
 {
 "@type": "Question",
 "name": "A che età va in pensione un frontaliere svizzero?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "L'età pensionabile AVS in Svizzera è 65 anni per gli uomini e 65 anni per le donne (dal 2028, con aumento graduale da 64). È possibile anticipare la rendita AVS di massimo 2 anni con una riduzione del 6.8% annuo, o posticiparla fino a 5 anni con un aumento."
 }
 },
 {
 "@type": "Question",
 "name": "Quanto contribuisce il datore di lavoro svizzero alla pensione LPP?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il datore paga almeno il 50% dei contributi LPP. Le aliquote crescono con l'età: 7% (25-34 anni), 10% (35-44), 15% (45-54), 18% (55-65) del salario assicurato. Molte aziende versano più del minimo legale."
 }
 }
 ]
 }
 ]
 },

 stats: {
 title: 'Statistiche Frontalieri e Lavoro Ticino | Frontaliere Ticino',
 description: 'Circa 79.000 frontalieri in Ticino (USTAT 2026) e 4.000+ offerte attive. Statistiche aggiornate: aziende, località, settori in crescita e trend giornalieri.',
 keywords: 'statistiche frontalieri, lavoro ticino, offerte lavoro ticino, aziende che assumono ticino, trend offerte lavoro, bfs frontalieri, annunci lavoro svizzera italiana, statistiche lavoro ticino 2026',
 ogTitle: 'Statistiche Frontalieri e Lavoro Ticino | BFS e Job Board',
 ogDescription: 'Circa 79.000 frontalieri in Ticino (USTAT 2026) e 4.000+ offerte lavoro attive. Statistiche aggiornate: aziende che assumono, località, settori in crescita e trend giornalieri.',
 canonicalPath: '/statistiche/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Statistiche frontalieri e osservatorio lavoro Ticino 2026",
 "url": `${BASE_URL}/statistiche/`,
 "description": "Dati statistici sui frontalieri e osservatorio del job board Ticino con aziende, località e trend delle offerte",
 "inLanguage": "it",
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "Dataset",
 "name": "Statistiche frontalieri e osservatorio offerte lavoro Ticino 2026",
 "description": "Dati statistici sui frontalieri svizzeri-italiani e osservatorio del job board Ticino: numero permessi G, aziende attive, localities, trend offerte e statistiche BFS 2026.",
 "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" },
 "license": `${BASE_URL}/termini-di-servizio/#licenza-dati`,
 "isBasedOn": [{ "@type": "CreativeWork", "name": "Grenzgängerstatistik (UST/BFS)", "url": "https://statistik.admin.ch/de/daten-statistiken-verstehen/erhebungen/ggs" }, { "@type": "CreativeWork", "name": "Ufficio di statistica del Cantone Ticino (USTAT)", "url": "https://www4.ti.ch/dfe/dr/ustat/" }],
 "temporalCoverage": "2024/2026",
 "variableMeasured": [
 { "@type": "PropertyValue", "name": "Numero frontalieri (USTAT, I trimestre 2026)", "value": "78561" },
 { "@type": "PropertyValue", "name": "Offerte lavoro attive", "value": "Aggiornate quotidianamente" },
 { "@type": "PropertyValue", "name": "Aziende attive", "value": "100+ aziende ticinesi" },
 { "@type": "PropertyValue", "name": "Trend offerte", "value": "Variazione giornaliera annunci" }
 ],
 "distribution": [{ "@type": "DataDownload", "encodingFormat": "text/html", "contentUrl": `${BASE_URL}/statistiche/` }]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
  { "@type": "Question", "name": "Quanti frontalieri lavorano in Canton Ticino nel 2026?", "acceptedAnswer": { "@type": "Answer", "text": "Circa 79.000 lavoratori frontalieri pendolano quotidianamente dall'Italia al Canton Ticino (USTAT, I trimestre 2026). I frontalieri rappresentano circa il 32% della forza lavoro cantonale." } },
 { "@type": "Question", "name": "Quali settori offrono più lavoro in Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "I settori con più offerte attive nel job board sono: IT e sviluppo software, ingegneria meccanica ed elettrotecnica, sanità e pharma, finanza e banking, e costruzioni. Il settore IT ha visto la crescita maggiore negli ultimi 12 mesi." } },
 { "@type": "Question", "name": "Come vengono calcolate le statistiche degli stipendi?", "acceptedAnswer": { "@type": "Answer", "text": "Le statistiche salariali combinano i dati ufficiali BFS (Indagine svizzera sulla struttura dei salari) con i salary range pubblicati negli annunci del job board. Le mediane e i range sono calcolati per settore, ruolo e livello di esperienza." } },
 { "@type": "Question", "name": "Con quale frequenza vengono aggiornati i dati?", "acceptedAnswer": { "@type": "Answer", "text": "L'osservatorio del job board viene aggiornato una volta al giorno con i nuovi annunci. I dati BFS sui frontalieri vengono aggiornati trimestralmente. I prezzi benzina sono aggiornati ogni ora. Il tasso di disoccupazione SECO è aggiornato mensilmente." } }
 ]
 }
 ]
 },

 feedback: {
 title: 'Aiutaci a Migliorare | Segnalazioni e Suggerimenti',
 description: 'Hai trovato un errore o vuoi proporre una nuova funzionalità? Apri una segnalazione su GitHub e aiutaci a migliorare il simulatore fiscale per frontalieri.',
 keywords: 'segnalazione bug frontalieri, suggerimenti simulatore, feedback frontalieri, migliorare simulatore tasse',
 ogTitle: 'Aiutaci a Migliorare | Frontaliere Ticino',
 ogDescription: '🐛 Segnala un problema o suggerisci una funzionalità per il simulatore fiscale frontalieri CH-IT. Contribuisci al miglioramento!',
 canonicalPath: '/supporto/',
 // SearchAtlas "missing schema markup" (2026-06-15): the support/feedback page
 // is a contact surface, so ContactPage (below) is the correct type, not a
 // generic WebPage. NOTE: comments must stay OUTSIDE the structuredData literal
 // — staticPagesPlugin's jsToJson text-parser does not strip `//` comments, so
 // an inline comment makes JSON.parse throw and the whole SD block is silently
 // dropped (regression that stripped this page's schema entirely).
 structuredData: {
 "@context": "https://schema.org",
 "@type": "ContactPage",
 "name": "Aiutaci a Migliorare - Segnalazioni e Suggerimenti",
 "url": `${BASE_URL}/supporto/`,
 "description": "Segnala bug e suggerisci funzionalità per il simulatore fiscale frontalieri Svizzera-Italia su GitHub",
 "inLanguage": "it"
 }
 },

 // New sections,

 whatif: {
 title: 'Simulatore What-If Frontalieri | Scenari Cosa Cambia Se...',
 description: 'Scopri come cambiano le tue tasse da frontaliere con scenari what-if: figlio in arrivo, cambio stipendio, stato civile, zona di residenza. Simulazione.',
 keywords: 'what if frontalieri, simulatore scenari, cosa cambia se figlio, aumento stipendio frontaliere, detrazioni figli frontaliere, cambio stato civile tasse',
 ogTitle: 'Simulatore What-If | Scenari Fiscali per Frontalieri',
 ogDescription: '🔮 Scopri come cambiano le tue tasse con scenari what-if: figlio, stipendio, residenza. Simulazione in tempo reale!',
 canonicalPath: '/calcola-stipendio/cosa-cambia-se/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Simulatore What-If Frontalieri",
 "url": `${BASE_URL}/calcola-stipendio/cosa-cambia-se/`,
 "description": "Simulazione scenari fiscali per frontalieri: come cambiano le tasse con figlio, stipendio diverso, stato civile",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Come funziona il simulatore What-If per frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Inserisci il tuo scenario attuale (stipendio, stato civile, figli, residenza) e poi modifica una o più variabili per vedere in tempo reale come cambia il tuo netto. Ad esempio: cosa succede se arriva un figlio? Se cambi residenza? Se lo stipendio aumenta del 10%?" } },
 { "@type": "Question", "name": "Quali scenari posso simulare?", "acceptedAnswer": { "@type": "Answer", "text": "Puoi simulare: nascita di un figlio (impatto su detrazioni e assegni), cambio stato civile (matrimonio/divorzio), aumento o diminuzione stipendio, cambio zona di residenza (entro/oltre 20 km dal confine), passaggio da vecchio a nuovo frontaliere, e variazione del tasso di cambio CHF/EUR." } },
 { "@type": "Question", "name": "La simulazione What-If è affidabile?", "acceptedAnswer": { "@type": "Answer", "text": "La simulazione utilizza le stesse tabelle fiscali del calcolatore principale: aliquote dell'imposta alla fonte ticinese in vigore, scaglioni IRPEF, contributi AVS/LPP/AC. I risultati sono stime orientative, non consulenza fiscale professionale." } }
 ]
 }
 ]
 },

 jobs: {
 title: 'Confronta Offerte Lavoro Svizzera 2026 | Netto Reale',
 description: 'Confronta fino a 4 offerte di lavoro in Svizzera: calcolo netto reale considerando tasse, costi trasporto, tempo viaggio, home office e benefit. Scopri.',
 keywords: 'confronto offerte lavoro svizzera, stipendio netto reale frontaliere, calcolo netto lavoro ticino, costi pendolarismo frontaliere, home office frontaliere, benefit lavoro svizzera',
 ogTitle: 'Confronto Offerte Lavoro Svizzera 2026 | Netto Reale Frontalieri',
 ogDescription: '💼 Confronta offerte di lavoro in Svizzera con calcolo netto reale: tasse, trasporto, tempo e benefit inclusi.',
 canonicalPath: '/compara-servizi/confronta-offerte-lavoro/',
 h1: 'Confronta offerte di lavoro in Svizzera per frontalieri 2026 — netto reale CHF/EUR',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Confronto Offerte Lavoro Svizzera",
 "url": `${BASE_URL}/compara-servizi/confronta-offerte-lavoro/`,
 "description": "Confronta fino a 4 offerte di lavoro in Svizzera con calcolo netto reale: tasse, trasporto, benefit",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 }
 },

 calendar: {
 title: 'Scadenze Fiscali Frontalieri 2026 e 2027 | Canton Ticino',
 description: 'Scadenze fiscali frontalieri 2026 e 2027: tasse canton Ticino, imposta alla fonte, IRPEF, 730, Modello Redditi, AVS. Date, documenti e sanzioni.',
 keywords: 'scadenze fiscali frontalieri 2026, scadenze fiscali frontalieri 2027, calendario tasse frontaliere, 730 frontalieri, modello redditi frontaliere, quadro rw svizzera, imposta alla fonte scadenza, irpef frontalieri',
 ogTitle: 'Scadenze Tasse Frontalieri 2026 e 2027 | Ticino e Italia',
 ogDescription: '📅 Scadenze tasse frontaliero canton Ticino 2026 e 2027: IRPEF, 730, imposta alla fonte, AVS. Date e documenti necessari.',
 canonicalPath: '/tasse-e-pensione/scadenze-fiscali/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Calendario Scadenze Fiscali 2026 e 2027 per Frontalieri CH-IT",
 "url": `${BASE_URL}/tasse-e-pensione/scadenze-fiscali/`,
 "description": "Scadenze fiscali 2026 e 2027 per frontalieri: IRPEF, 730, imposta alla fonte e AVS, con i documenti necessari",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "datePublished": "2026-01-01T00:00:00+01:00",
 "dateModified": "2026-01-01T00:00:00+01:00"
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Quando scade la dichiarazione dei redditi per frontalieri in Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il modello 730 si invia entro il 30 settembre. Il modello Redditi Persone fisiche scade per legge il 31 ottobre: nel 2026 e nel 2027 non è un giorno lavorativo, quindi il termine è il 2 novembre. Il saldo IRPEF e il primo acconto si pagano entro il 30 giugno. Le istruzioni 2027 dell'Agenzia delle Entrate e le proroghe possono ancora spostare le date."
 }
 },
 {
 "@type": "Question",
 "name": "Entro quando va richiesta la rettifica TDR in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "In Ticino la correzione dell'imposta alla fonte si chiede online entro il 31 marzo dell'anno dopo: per il 2026, entro il 31 marzo 2027. I frontalieri dell'Accordo possono chiederla anche per i versamenti al pilastro 3a e i riscatti del secondo pilastro, se almeno il 90% dei loro redditi è imponibile in Svizzera. Il risparmio non è garantito: l'aliquota si calcola su tutti i redditi, anche italiani. Fonte: https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/richiesta-di-correzione-dellimposizione-alla-fonte"
 }
 },
 {
 "@type": "Question",
 "name": "Cosa succede se non dichiaro il reddito svizzero in Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Se non presenti la dichiarazione, la sanzione è del 120% dell'imposta dovuta in Italia, con un minimo di 250 euro, più gli interessi. Se la presenti ma lasci fuori lo stipendio svizzero, è del 70% della maggiore imposta. Una dichiarazione presentata entro 90 giorni dalla scadenza è ancora valida, e le sanzioni scendono se rimedi prima di un controllo. Se l'imposta evasa supera 50.000 euro, non presentare la dichiarazione può essere un reato. Chi deve segnalare conti esteri nel quadro RW e non lo fa paga dal 3% al 15% degli importi non dichiarati; di regola il frontaliere non deve segnalare il conto che ha nel Paese in cui lavora. Un vecchio frontaliere non dichiara lo stipendio svizzero in Italia. Fonti: D.Lgs. 471/1997, art. 1; D.L. 167/1990, art. 5; D.Lgs. 74/2000, art. 5. Dal 2027 queste regole stanno nel D.Lgs. 173/2024."
 }
 },
 {
 "@type": "Question",
 "name": "Quando viene emesso il certificato di salario svizzero?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il datore di lavoro svizzero rilascia il certificato di salario (Lohnausweis) dopo la fine dell'anno. Riporta lo stipendio lordo, i contributi e l'imposta alla fonte trattenuta: serve per la dichiarazione dei redditi in Italia e, in Ticino, per chiedere la correzione dell'imposta alla fonte."
 }
 },
 {
 "@type": "Question",
 "name": "Quali sono le scadenze per il versamento dell'acconto IRPEF?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il primo acconto IRPEF (40%) si paga entro il 30 giugno, il secondo (60%) entro il 30 novembre: vale per il 2026 e per il 2027. Se l'acconto è inferiore a 257,52 euro si paga in una sola volta a novembre. Una proroga può spostare le date."
 }
 }
 ]
 }
 ]
 },

 permits: {
 title: 'Permesso G Svizzera 2027: Requisiti, Costi e Durata 5 Anni',
 h1: 'Permesso G e permessi di lavoro in Svizzera',
 description: 'Permesso G 2027 per frontalieri: residenza all’estero, contratto svizzero e rientro almeno settimanale. Requisiti e costi a confronto con B, C e L.',
 keywords: 'permesso g svizzera, permesso b svizzera, permesso c svizzera, permesso l svizzera, permesso frontaliere requisiti, permesso dimora svizzera, documenti permesso lavoro svizzera',
 ogTitle: 'Permessi Lavoro Svizzera | Guida G, B, C, L per Frontalieri',
 ogDescription: 'Permesso G: residenza principale all’estero, contratto CH e rientro almeno settimanale. Permesso B: dimora in Svizzera. Confronta G, B, C e L con requisiti, documenti e costi aggiornati 2027.',
 canonicalPath: '/guida-frontaliere/permessi-di-lavoro/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Permesso G Svizzera 2027: Requisiti, Costi e Durata 5 Anni",
 "url": `${BASE_URL}/guida-frontaliere/permessi-di-lavoro/`,
 "description": "Guida completa ai permessi di lavoro in Svizzera: G (frontalieri), B (dimora), C (domicilio), L (breve durata)",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "datePublished": "2026-01-01T00:00:00+01:00",
 "dateModified": "2026-12-23T00:00:00+01:00"
 },
 {
 "@context": "https://schema.org",
 "@type": "HowTo",
 "name": "Come richiedere il permesso G per frontalieri in Svizzera",
 "url": `${BASE_URL}/guida-frontaliere/permessi-di-lavoro/`,
 "description": "Guida passo-passo per ottenere il permesso di lavoro G come frontaliere in Svizzera: requisiti, domanda, costi e rinnovo",
 "totalTime": "P30D",
 "step": [
 {
 "@type": "HowToStep",
 "position": 1,
 "name": "Trova un datore di lavoro svizzero",
 "text": "Ottieni un contratto di lavoro con un datore con sede in Svizzera: è il requisito di base per richiedere il permesso G."
 },
 {
 "@type": "HowToStep",
 "position": 2,
 "name": "Verifica il requisito di residenza",
 "text": "Per il G UE/AELS verifica il domicilio nell’UE/AELS e il rientro almeno settimanale. Le zone di frontiera per questa autorizzazione sono abolite; non confondere il requisito con la definizione fiscale dell’accordo."
 },
 {
 "@type": "HowToStep",
 "position": 3,
 "name": "Il datore presenta la domanda",
 "text": "Il datore di lavoro svizzero inoltra la domanda di permesso G all'Ufficio della migrazione del cantone in cui si trova la sede di lavoro."
 },
 {
 "@type": "HowToStep",
 "position": 4,
 "name": "Ricevi il permesso G",
 "text": "Una volta approvata la domanda ricevi il permesso G: in Ticino costa CHF 75 per gli adulti UE/AELS (CHF 40 per i minorenni) e vale 5 anni con contratto a tempo indeterminato o superiore a un anno, altrimenti per la durata del contratto.",
 "url": `${BASE_URL}/guida-frontaliere/primo-giorno-lavoro/`
 },
 {
 "@type": "HowToStep",
 "position": 5,
 "name": "Rinnova alla scadenza",
 "text": "Verifica la scadenza del permesso e presenta la richiesta di rinnovo secondo la procedura del cantone competente, documentando il rapporto di lavoro. La prosecuzione del contratto non sostituisce gli adempimenti richiesti."
 }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Quali sono i requisiti per ottenere il permesso G frontaliere?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il permesso G UE/AELS riguarda chi risiede nell’UE/AELS, lavora in Svizzera e torna al domicilio estero almeno ogni settimana. Le zone di frontiera per questa autorizzazione sono abolite: il requisito fiscale dei 20 km è distinto. https://www.sem.admin.ch/sem/it/home/themen/aufenthalt/eu_efta/ausweis_g_eu_efta.html"
 }
 },
 {
 "@type": "Question",
 "name": "Quanto dura il permesso G e come si rinnova?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per cittadini UE/AELS, il G vale cinque anni con contratto indeterminato o superiore a un anno; per contratti inferiori a un anno la validità segue il contratto. Le attività fino a tre mesi per anno civile seguono la procedura di notifica. Il rinnovo richiede la procedura cantonale e la verifica delle condizioni. https://www.sem.admin.ch/sem/it/home/themen/aufenthalt/eu_efta/ausweis_g_eu_efta.html"
 }
 },
 {
 "@type": "Question",
 "name": "Qual è la differenza tra permesso G e permesso B?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il permesso G prevede domicilio all’estero e rientro almeno settimanale; il B è un permesso di dimora in Svizzera. Il titolo di soggiorno non determina da solo le imposte: per il G occorre distinguere vecchi frontalieri fiscalmente qualificati, nuovi e lavoratori fuori dai requisiti dell’accordo. Confronta residenza effettiva, reddito e costi familiari senza una soglia salariale universale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Un frontaliere con permesso G può cambiare lavoro liberamente?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì, con il permesso G un cittadino UE può cambiare datore di lavoro liberamente. Il nuovo datore deve però segnalare l'assunzione all'Ufficio della migrazione, che aggiornerà il permesso."
 }
 },
 {
 "@type": "Question",
 "name": "Quanto costa il permesso G frontaliere?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "In Ticino il rilascio e il rinnovo del G UE/AELS costano CHF 75 per un adulto e CHF 40 per un minorenne. Cambi di impiego, altre pratiche e cittadini di altri Stati hanno tariffe distinte: consulta la tabella SPOP. https://www4.ti.ch/di/spop/stranieri/richiesta-nuovo-g/"
 }
 }
 ]
 }
 ]
 },

 pillar3: {
 title: '3° pilastro {pension.year.plain}: limite CHF {pension.pillar3a.dot} e simulatore',
 description: '3° pilastro {pension.year.plain}: versamento massimo 3a di CHF {pension.pillar3a.dot} con il secondo pilastro e proiezione del capitale. Per i frontalieri la deduzione non è automatica.',
 keywords: 'terzo pilastro svizzera, pilastro 3a calcolo, pilastro 3b, risparmio fiscale svizzera, previdenza privata svizzera, ricalcolo imposta alla fonte pilastro 3a, investimento pilastro svizzera',
 ogTitle: 'Simulatore 3° Pilastro | Risparmio Fiscale Svizzera',
 ogDescription: '💰 3° pilastro: limiti {pension.year.plain}, proiezione del capitale e confronto 3a vs 3b. Per i frontalieri la deduzione non è automatica: in Ticino serve il ricalcolo, con almeno il 90% dei redditi imponibile in Svizzera.',
 canonicalPath: '/tasse-e-pensione/simula-terzo-pilastro/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Simulatore 3° Pilastro Svizzera",
 "url": `${BASE_URL}/tasse-e-pensione/simula-terzo-pilastro/`,
 "description": "Simula la crescita del 3° pilastro svizzero (3a e 3b) con proiezione a lungo termine; la deduzione non è automatica",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Qual è il limite massimo di versamento nel pilastro 3a nel {pension.year.plain}?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Nel {pension.year.plain} il limite annuo è di CHF {pension.pillar3a.dot} con il secondo pilastro e, senza il secondo pilastro, del 20% del reddito da attività lucrativa fino a CHF {pension.pillar3aWithoutLpp.dot}. Il limite di versamento non garantisce un beneficio fiscale. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Un frontaliere con permesso G può aprire un pilastro 3a?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "L’accesso al 3a va verificato con l’istituto previdenziale in base all’attività e all’assicurazione sociale. Aprire un conto non significa poter dedurre fiscalmente i versamenti. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Qual è la differenza tra pilastro 3a e 3b?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il 3a è previdenza vincolata; il 3b è previdenza libera. Confronta vincoli, costi e condizioni del prodotto; la deduzione fiscale del 3a non è automatica per ogni frontaliere. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Quanto si risparmia di tasse con il pilastro 3a?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Non esiste un risparmio fiscale automatico o uguale per tutti. Prima di stimarlo occorre verificare se i versamenti sono deducibili nel proprio regime fiscale. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Come viene tassato il prelievo del pilastro 3a?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Al prelievo il capitale 3a è tassato in Svizzera a parte dagli altri redditi, con aliquote che, per chi abita in Italia, dipendono dal Cantone in cui ha sede la fondazione 3a. Il trattamento fiscale italiano va verificato prima di prelevare. Il versamento non riduce da solo l’imposta alla fonte: in Ticino si può chiedere il ricalcolo entro il 31 marzo dell’anno dopo, se almeno il 90% dei redditi è imponibile in Svizzera. Fonte: https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/richiesta-di-correzione-dellimposizione-alla-fonte"
 }
 }
 ]
 }
 ]
 },

 newsletter: {
 title: 'Newsletter Frontalieri',
 description: 'Iscriviti alla newsletter settimanale per frontalieri: cambio CHF/EUR, traffico ai valichi, novità fiscali e consigli per risparmiare. Gratuita e senza spam.',
 keywords: 'newsletter frontalieri, cambio chf eur settimanale, aggiornamenti frontalieri, email frontalieri svizzera, traffico valichi email, novità tasse frontalieri',
 ogTitle: 'Newsletter Frontalieri | Aggiornamenti Settimanali Gratuiti',
 ogDescription: '📬 Iscriviti alla newsletter per frontalieri: cambio CHF/EUR, traffico ai valichi e novità fiscali ogni settimana!',
 canonicalPath: '/newsletter/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Newsletter Frontalieri",
 "url": `${BASE_URL}/newsletter/`,
 "description": "Newsletter settimanale per frontalieri con cambio CHF/EUR, traffico valichi e novità fiscali",
 "inLanguage": "it"
 }
 },

 shopping: {
 title: 'Prezzi Supermercato Svizzera vs Italia | Mappa e Confronto',
 description: 'Confronta i prezzi della spesa tra Migros, Coop, Aldi in Svizzera e Esselunga, Lidl, Eurospin in Italia. Mappa interattiva di 40+ supermercati di frontiera.',
 keywords: 'prezzi supermercato svizzera vs italia, migros prezzi, coop svizzera caro, spesa frontiera ticino, supermercati confine svizzera italia, esselunga como prezzi, lidl italia vs lidl svizzera, denner prezzi, shopping transfrontaliero, aldi svizzera prezzi, eurospin como, risparmio spesa frontaliere, limite doganale CHF 150, indice convenienza zona confine',
 ogTitle: 'Prezzi Supermercato Svizzera vs Italia | Mappa e Confronto',
 ogDescription: '🛒 Mappa 40+ supermercati di frontiera + confronto prezzi 25 prodotti CH vs IT. Indice di convenienza per zona.',
 canonicalPath: '/compara-servizi/confronta-prezzi-spesa/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Confronto Prezzi Supermercato Svizzera-Italia",
 "url": `${BASE_URL}/compara-servizi/confronta-prezzi-spesa/`,
 "description": "Mappa interattiva di 40+ supermercati di frontiera con confronto prezzi di 25 prodotti e indice di convenienza per zona",
 "applicationCategory": "ShoppingApplication",
 "operatingSystem": "Web Browser",
 "offers": {
 "@type": "Offer",
 "price": "0",
 "priceCurrency": "CHF"
 },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Quanto si risparmia facendo la spesa in Italia?",
 "acceptedAnswer": { "@type": "Answer", "text": "Nell’indice Eurostat 2024 dei livelli dei prezzi (media UE=100), alimentari e bevande analcoliche sono a 159,6 in Svizzera e 100,8 in Italia. È un confronto nazionale, non dei supermercati di confine, e non dice quanto risparmia una famiglia. Fonte: https://ec.europa.eu/eurostat/databrowser/view/prc_ppp_ind_1/default/table" }
 },
 {
 "@type": "Question",
 "name": "Quali sono i limiti doganali per la spesa in Italia?",
 "acceptedAnswer": { "@type": "Answer", "text": "Per riportare in Svizzera la spesa fatta in Italia: la franchigia è di 150 franchi a persona al giorno e vale anche per i bambini. Se il totale supera 150 franchi, l'IVA svizzera si paga su tutto il valore: 2,6% per gli alimenti, 8,1% per il resto. Ci sono anche limiti di quantità a persona: 1 kg di carne, 1 kg o litro di burro e panna, 5 litri di bevande fino a 18% vol e 1 litro oltre 18% vol. Oltre queste quantità si paga il dazio." }
 },
 {
 "@type": "Question",
 "name": "Qual è il supermercato più economico vicino al confine?",
 "acceptedAnswer": { "@type": "Answer", "text": "Eurospin e Lidl Italia offrono generalmente i prezzi più bassi per prodotti di marca propria. Per prodotti di marca, Esselunga e Carrefour hanno spesso promozioni competitive. Lato svizzero, Aldi e Denner sono le opzioni più convenienti." }
 },
 {
 "@type": "Question",
 "name": "Conviene fare benzina in Italia o in Svizzera?",
 "acceptedAnswer": { "@type": "Answer", "text": "I prezzi cambiano spesso, e anche il cambio: confronta quelli del giorno (in Italia sull'Osservaprezzi carburanti del Ministero delle imprese e del made in Italy, in Svizzera sui prezzi pubblicati dal TCS) e considera i chilometri di deviazione." }
 },
 {
 "@type": "Question",
 "name": "Quali prodotti conviene comprare in Svizzera?",
 "acceptedAnswer": { "@type": "Answer", "text": "Elettronica, abbigliamento tecnico e alcuni prodotti farmaceutici possono essere più convenienti in Svizzera grazie all'IVA più bassa (8.1% vs 22% in Italia). Anche Nespresso e cioccolato svizzero costano meno acquistati direttamente in Svizzera." }
 }
 ]
 }
 ]
 },

 'cost-of-living': {
 title: "Costo della vita Svizzera-Italia: prezzi e dati Eurostat",
 description: "Confronta i livelli nazionali dei prezzi e valuta alloggio, trasporti e copertura sanitaria sulla base della tua situazione. Dati ufficiali e strumenti per frontalieri.",
 keywords: 'costo vita svizzera vs italia, costo vita svizzera italia, costo vita lugano, costo vita como, affitto ticino prezzi, costo vita mendrisio chiasso, confronto prezzi svizzera italia, vivere in svizzera costi, costo vita frontiera, costo vita lugano vs como',
 ogTitle: "Costo della vita Svizzera-Italia: dati e confronto",
 ogDescription: "Dati Eurostat sul livello nazionale dei prezzi e strumenti per confrontare le spese effettive del tuo nucleo.",
 canonicalPath: '/compara-servizi/costo-della-vita/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Confronto Costo della Vita Svizzera-Italia",
 "url": `${BASE_URL}/compara-servizi/costo-della-vita/`,
 "description": "Confronto interattivo del costo della vita tra città di frontiera svizzere e italiane",
 "abstract": "Nell’indice Eurostat 2025 dei livelli dei prezzi per i consumi delle famiglie (media UE=100), la Svizzera è circa 171 e l’Italia circa 100. È un confronto nazionale basato sulle parità di potere d’acquisto: non confronta gli affitti di singole città e non stima il budget di una famiglia o il risparmio di un frontaliere. Per una decisione personale confronta alloggio, spese, imposte, assicurazione sanitaria e pendolarismo con dati aggiornati.",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": {
 "@type": "Offer",
 "price": "0",
 "priceCurrency": "CHF"
 },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [{"@type":"Question","name":"Quanto sono più alti i prezzi in Svizzera rispetto all’Italia?","acceptedAnswer":{"@type":"Answer","text":"Nell’indice Eurostat 2025 dei livelli dei prezzi per i consumi delle famiglie (media UE=100), la Svizzera è circa 171 e l’Italia circa 100. È un indice nazionale basato sulle parità di potere d’acquisto, non un confronto degli affitti di Lugano e Como né una stima del budget di una famiglia. Fonte: https://ec.europa.eu/eurostat/databrowser/view/tec00120/default/table?lang=en"}},{"@type":"Question","name":"Conviene vivere in Italia e lavorare in Svizzera?","acceptedAnswer":{"@type":"Answer","text":"Dipende dalla situazione personale: reddito e regime fiscale, comune e costo dell’alloggio, assicurazione sanitaria, spostamenti e composizione familiare. Non esiste una percentuale di risparmio valida per tutti. Confronta le spese effettive e verifica il trattamento fiscale applicabile prima di decidere."}},{"@type":"Question","name":"Quali città vicino al confine hanno il costo della vita più basso?","acceptedAnswer":{"@type":"Answer","text":"Non c’è una graduatoria unica valida per ogni famiglia. Canoni e spese dipendono dal quartiere, dalla dimensione dell’alloggio, dal periodo e dai collegamenti con il luogo di lavoro. Confronta annunci aggiornati e costi di trasporto per i comuni che stai valutando."}},{"@type":"Question","name":"Quanto costa vivere a Lugano o a Como?","acceptedAnswer":{"@type":"Answer","text":"Il costo dipende da alloggio, nucleo familiare, assicurazione sanitaria e abitudini. L’indice Eurostat confronta i livelli nazionali dei prezzi, ma non fornisce un budget mensile né prezzi degli affitti per singola città. Usa valori aggiornati e confronta voci equivalenti."}},{"@type":"Question","name":"Come confronto un affitto a Chiasso o Mendrisio?","acceptedAnswer":{"@type":"Answer","text":"Confronta annunci disponibili nello stesso periodo per alloggi di metratura e condizioni simili, includendo spese accessorie, deposito e distanza dal lavoro. I prezzi cambiano nel tempo e tra quartieri; verifica le condizioni indicate nell’annuncio e nel contratto."}},{"@type":"Question","name":"Quanto si spende per la spesa alimentare in Ticino?","acceptedAnswer":{"@type":"Answer","text":"La spesa effettiva varia per dimensione del nucleo, prodotti acquistati, negozio e abitudini. L’indice Eurostat è un confronto nazionale dei livelli dei prezzi e non determina quanto spende una singola famiglia. Per un confronto utile registra un paniere equivalente e verifica i prezzi correnti."}},{"@type":"Question","name":"Il permesso G garantisce un risparmio rispetto al permesso B?","acceptedAnswer":{"@type":"Answer","text":"No. Il permesso descrive la situazione di soggiorno, ma il risultato dipende anche da regime fiscale, reddito, comune, abitazione, copertura sanitaria e pendolarismo. Per le regole fiscali consulta le FAQ ufficiali dell’AFC: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"}},{"@type":"Question","name":"Perché i prezzi sono più alti in Svizzera?","acceptedAnswer":{"@type":"Answer","text":"L’indice Eurostat descrive i livelli nazionali dei prezzi relativi ai consumi delle famiglie, ma da solo non dimostra le cause delle differenze e non vale per ogni prodotto o servizio. Per analizzare una voce specifica occorre usare dati aggiornati e fonti riferite a quella categoria."}}],
 "speakable": SPEAKABLE_SECTION
 }
 ]
 },
 livingCH: {
 title: 'Vivere in Svizzera | Guida Completa e Residenti',
 description: 'Tutto su vivere in Svizzera: costo della vita, affitti Canton Ticino, sistema sanitario LAMal, scuole, trasporti, tasse e burocrazia. Guida pratica per.',
 keywords: 'vivere in svizzera, trasferirsi in svizzera, affitti ticino, costo vita svizzera, lamal assicurazione, scuole svizzera, sistema sanitario svizzera, burocrazia svizzera, residenza svizzera',
 ogTitle: 'Vivere in Svizzera | Guida Completa per Frontalieri',
 ogDescription: '🇨🇭 Guida completa su vivere in Svizzera: affitti, sanità, scuole, trasporti e burocrazia nel Canton Ticino.',
 canonicalPath: '/vivere-in-ticino/vivere-in-svizzera/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Vivere in Svizzera: Guida Completa per Frontalieri e Residenti",
 "url": `${BASE_URL}/vivere-in-ticino/vivere-in-svizzera/`,
 "description": "Tutto su vivere in Svizzera: costo della vita, affitti, sanità LAMal, scuole e burocrazia nel Canton Ticino",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "datePublished": "2026-01-01T00:00:00+01:00",
 "dateModified": "2026-01-01T00:00:00+01:00"
 }
 },

 livingIT: {
 title: 'Vivere in Italia come Frontaliere | Frontaliere Ticino',
 description: 'Vantaggi e svantaggi di vivere in Italia lavorando in Svizzera: costi più bassi, detrazioni fiscali, sanità SSN, scuole italiane, qualità della vita nelle.',
 keywords: 'vivere in italia frontaliere, residenza italia vantaggi, como varese frontalieri, costi vivere italia, detrazioni frontalieri italia, sanità ssn frontalieri, province frontiera',
 ogTitle: 'Vivere in Italia come Frontaliere | Vantaggi e Svantaggi',
 ogDescription: '🇮🇹 Pro e contro di vivere in Italia lavorando in Svizzera: costi, detrazioni, sanità e qualità della vita.',
 canonicalPath: '/vivere-in-ticino/vivere-in-italia/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Vivere in Italia come Frontaliere: Vantaggi e Svantaggi",
 "url": `${BASE_URL}/vivere-in-ticino/vivere-in-italia/`,
 "description": "Pro e contro di vivere in Italia lavorando in Svizzera: costi, detrazioni, sanità SSN nelle province di frontiera",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "datePublished": "2026-01-01T00:00:00+01:00",
 "dateModified": "2026-01-01T00:00:00+01:00"
 }
 },

 border: {
 title: 'Traffico Dogana Chiasso 2027: Attese a Brogeda e Webcam',
 description: 'Traffico dogana Chiasso 2027: ultima attesa rilevata a Brogeda A2, Chiasso Strada e Ponte Chiasso, webcam BAZG, valichi Gaggiolo e Ponte Tresa.',
 keywords: 'traffico dogana chiasso brogeda, tempi di attesa dogana chiasso, coda dogana chiasso, valichi frontiera svizzera italia, dogana chiasso, tempi attesa dogana, ponte tresa orari, gaggiolo brogeda, stabio valico, percorsi alternativi frontiera, coda brogeda',
 ogTitle: 'Traffico Dogana Chiasso Brogeda | Tempi di Attesa e Code',
 ogDescription: 'Traffico dogana Chiasso e Brogeda: ultima attesa rilevata, webcam e valichi alternativi per evitare le code.',
 canonicalPath: '/traffico-dogane/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Valichi di Frontiera Svizzera-Italia: Orari, Traffico e Percorsi",
 "url": `${BASE_URL}/traffico-dogane/`,
 "description": "Guida completa ai valichi doganali CH-IT: Chiasso, Ponte Tresa, Gaggiolo, Brogeda, Stabio con orari e percorsi alternativi",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "dateModified": "2026-10-03"
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Quali sono gli orari di apertura dei valichi di frontiera Svizzera-Italia?", "acceptedAnswer": { "@type": "Answer", "text": "Brogeda Autostrada (Chiasso) è presidiata dal lunedì alla domenica, 24 ore su 24, per il traffico turistico. Gli orari di sdoganamento delle merci e degli altri uffici vanno verificati separatamente nel repertorio UDSC: non esiste un orario 6–22 valido per tutti i valichi minori. https://dst.bazg.admin.ch/dst/print?id=386&lang=4" } },
 { "@type": "Question", "name": "Qual è il valico meno trafficato tra Svizzera e Italia?", "acceptedAnswer": { "@type": "Answer", "text": "Non esiste un valico sempre meno trafficato. Confronta le osservazioni aggiornate nella tua direzione con il tempo aggiuntivo necessario per raggiungere un’alternativa e verifica gli orari del servizio doganale." } },
 { "@type": "Question", "name": "A che ora c'è più traffico alla dogana di Chiasso?", "acceptedAnswer": { "@type": "Answer", "text": "Le ore di punta sono 7:00-8:30 (ingresso in Svizzera) e 17:00-18:30 (rientro in Italia). Il lunedì e il venerdì sono i giorni più trafficati." } },
 { "@type": "Question", "name": "Come evitare le code alla frontiera Svizzera-Italia?", "acceptedAnswer": { "@type": "Answer", "text": "Controlla traffico e orari prima di partire, confronta percorsi alternativi e valuta il treno quando adatto al tragitto. Viaggiare in treno non esclude eventuali controlli doganali; evita di interpretarlo come una garanzia di assenza di controlli." } },
 { "@type": "Question", "name": "Traffico dogana Chiasso Brogeda: quanto si attende in media oggi?", "acceptedAnswer": { "@type": "Answer", "text": "Il tempo di attesa di oggi dipende dall’ora, dalla direzione e dagli eventi in corso. Consulta la pagina traffico dogane e controlla l’orario dell’ultima osservazione: un dato scaduto non descrive la coda attuale. Una media storica non può sostituire una misura aggiornata." } },
 { "@type": "Question", "name": "Brogeda vs Ponte Chiasso vs Chiasso Strada: quale conviene nel 2027?", "acceptedAnswer": { "@type": "Answer", "text": "Confronta il percorso completo, le condizioni del traffico e il tipo di veicolo. Brogeda Autostrada, a Chiasso, è presidiata 24 ore su 24 per il traffico turistico. Per gli altri uffici e per lo sdoganamento commerciale verifica gli orari del servizio specifico nel repertorio UDSC; non si può garantire un risparmio fisso di minuti. https://dst.bazg.admin.ch/dst/print?id=386&lang=4" } },
 { "@type": "Question", "name": "Come vedo il traffico dogana Chiasso in tempo reale?", "acceptedAnswer": { "@type": "Answer", "text": "Apri la pagina traffico dogane e leggi fonte, direzione e orario dell’osservazione. Le stime di flusso e le webcam non sono la stessa misura: verifica la freschezza di ciascun dato. Gli orari degli uffici UDSC descrivono i servizi disponibili, non la lunghezza della coda." } }
 ]
 }
 ]
 },

 'car-cost': {
 title: 'Costo Auto Pendolare Frontaliere Ticino 2026 | Tabelle',
 description: 'Calcola i costi del pendolarismo da frontaliere: benzina, autostrada, usura auto, parcheggio, treno e bus transfrontalieri. Confronta le opzioni.',
 keywords: 'costi pendolarismo frontaliere, spese viaggio frontaliere, benzina frontaliere, autostrada svizzera costi, parcheggio dogana, treno frontalieri, bus transfrontaliero',
 ogTitle: 'Costi Pendolarismo Frontaliere | Calcolo Spese Viaggio',
 ogDescription: '🚗 Calcola quanto spendi di pendolarismo: auto, treno, bus. Confronta le opzioni per risparmiare!',
 canonicalPath: '/guida-frontaliere/costo-auto-pendolare/',
 h1: 'Costo auto pendolare frontaliere Ticino 2026 — casi studio, tabelle km/CHF, treno',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Calcolatore Costi Pendolarismo Frontaliere",
 "url": `${BASE_URL}/guida-frontaliere/costo-auto-pendolare/`,
 "description": "Calcola costi reali del pendolarismo frontaliere: benzina, autostrada, usura auto, abbonamenti treno e bus",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 }
 },

 companies: {
 title: 'Aziende che Assumono in Ticino 2026: Lista Settori',
 h1: 'Aziende che assumono in Ticino 2026 — settori e stipendi',
 description: 'Aziende che assumono in Ticino 2026: lista per settore (banche, farmaceutico, industria, ICT) con sede Lugano/Mendrisio/Chiasso e stipendi medi frontalieri.',
 keywords: 'aziende che assumono in ticino, nomi ditte in svizzera che assumono, aziende canton ticino, aziende ticino lavoro, aziende che assumono svizzera italiana, settori lavoro ticino, opportunità lavoro frontalieri, carriere svizzera, stipendi ticino, lista aziende ticino',
 ogTitle: 'Aziende che Assumono in Ticino 2026 | Lista per Settore',
 ogDescription: '🏢 Aziende che assumono in Ticino nel 2026: lista per settore e città, sedi Lugano/Mendrisio/Chiasso e stipendi medi frontalieri.',
 canonicalPath: '/vivere-in-ticino/aziende-svizzera-italiana/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "CollectionPage",
 "name": "Aziende che Assumono in Ticino",
 "url": `${BASE_URL}/vivere-in-ticino/aziende-svizzera-italiana/`,
 "description": "Principali aziende che assumono frontalieri nel Canton Ticino: settori tecnologia, finanza, farmaceutico, industria e servizi",
 "inLanguage": "it"
 },
 {
 "@context": "https://schema.org",
 "@type": "ItemList",
 "name": "Aziende principali in Ticino",
 "itemListElement": [
 {
 "@type": "ListItem",
 "position": 1,
 "item": { "@type": "Organization", "name": "UBS", "url": "https://www.ubs.com" }
 },
 {
 "@type": "ListItem",
 "position": 2,
 "item": { "@type": "Organization", "name": "Banca dello Stato del Canton Ticino", "url": "https://www.bancastato.ch" }
 },
 {
 "@type": "ListItem",
 "position": 3,
 "item": { "@type": "Organization", "name": "VF International", "url": "https://www.vfc.com" }
 },
 {
 "@type": "ListItem",
 "position": 4,
 "item": { "@type": "Organization", "name": "Helsinn", "url": "https://www.helsinn.com" }
 },
 {
 "@type": "ListItem",
 "position": 5,
 "item": { "@type": "Organization", "name": "IBSA Institut Biochimique", "url": "https://www.ibsa.ch" }
 }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Quali sono i nomi delle ditte in Svizzera che assumono frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Nel 2026 le principali ditte in Svizzera italiana che assumono frontalieri sono concentrate in 5 settori: banche-finanza (UBS, BancaStato, Raiffeisen Svizzera italiana, EFG), farmaceutico/biotech (Helsinn a Lugano, IBSA a Lamone, Cosmo Pharmaceuticals a Lainate-Mendrisio, Cerbios-Pharma a Barbengo), industria medtech (Medacta International a Castel San Pietro, Dätwyler a Schattdorf-Altdorf con stabilimento in Ticino), ICT e servizi (PostFinance, SUPSI, Swisscom business, Rhenus logistica a Stabio), retail-lusso (VF International a Stabio, Gucci Logistica a Cadempino). Per l'elenco completo ufficiale delle aziende autorizzate ad assumere frontalieri consulta [SECO — Registro aziende prestatrici](https://www.sem.admin.ch/sem/it/home/themen/arbeit.html)." } },
 { "@type": "Question", "name": "Aziende in Canton Ticino: quante sono e dove cercarle nel 2026?", "acceptedAnswer": { "@type": "Answer", "text": "Nel Canton Ticino sono registrate circa 36.700 aziende attive (fonte: [USTAT — Censimento aziende 2024](https://www3.ti.ch/DFE/DR/USTAT/index.php?fuseaction=temi.dati&proID=28)), di cui oltre 5.300 con almeno 10 dipendenti. Il 52% ha sede nel Distretto di Lugano, il 22% nel Mendrisiotto, l'11% nel Luganese-Malcantone e il 15% nel Bellinzonese-Locarnese. Per cercarle: Registro di Commercio (zefix.ch) per dati ufficiali, Orell-Füssli per bilanci, Moneyhouse per network aziendali, SUPSI Alumni per contatti diretti. Le offerte di lavoro aziendali sono raccolte su JobUp, JobScout24 e sul nostro aggregatore [Frontaliere Ticino — Job Board](/cerca-lavoro-ticino). I frontalieri italiani (circa 79.000 secondo USTAT) rappresentano circa il 32% della forza lavoro ticinese." } },
 { "@type": "Question", "name": "Come candidarsi alle aziende svizzero-italiane che assumono frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Per candidarsi efficacemente alle aziende svizzero-italiane nel 2026 servono 4 documenti: CV in formato Europass o svizzero (1-2 pagine, foto-tessera, dettaglio scolastico EFZ/maturità, lingue con livello CEFR), lettera di motivazione personalizzata per la ditta, copia del permesso G in corso di validità (o dichiarazione di richiesta), casellario giudiziale italiano tradotto. I canali principali: pagine carriere corporate (UBS Careers, Medacta Careers, Helsinn Careers), LinkedIn con filtro 'Canton Ticino', JobUp/JobScout24, agenzie interinali SECO-autorizzate (Adecco, Manpower, Randstad, Kelly Services). Per i lavoratori OSS/infermieri la candidatura passa per MEBEKO con riconoscimento titolo. Tempo medio di selezione: 3-6 settimane. Fonte: [SECO — Orientamento al mercato del lavoro](https://www.sem.admin.ch/sem/it/home/themen/arbeit.html)." } }
 ]
 }
 ]
 },

 // Il conteggio nei quattro meta resta letterale, perché i parser di build leggono questi
 // campi come testo; tests/border-municipality-count.test.ts lo confronta col dataset.
 municipalities: {
 title: '518 Comuni di Frontiera Svizzera 2027 | Mappa Interattiva',
 description: 'I 518 comuni italiani dell’elenco ufficiale, con territorio in tutto o in parte entro 20 km dal confine svizzero. Mappa con distanze e addizionale IRPEF.',
 keywords: 'comuni di frontiera, elenco comuni frontalieri svizzera 2027, comuni frontalieri svizzera mappa, comuni 20 km confine svizzera, comuni como varese frontiera, distanza valichi frontiera, mappa comuni frontiera',
 ogTitle: '518 Comuni di Frontiera Svizzera — Mappa e Distanze',
 ogDescription: 'Mappa interattiva dei 518 comuni italiani di frontiera dell’elenco ufficiale. Distanze dai valichi, addizionale IRPEF e trasporti per frontalieri.',
 canonicalPath: '/vivere-in-ticino/comuni-di-frontiera/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Mappa Comuni di Frontiera Italia-Svizzera",
 "url": `${BASE_URL}/vivere-in-ticino/comuni-di-frontiera/`,
 "description": "Mappa interattiva dei comuni italiani di frontiera con distanze dai valichi e informazioni utili",
 "applicationCategory": "UtilitiesApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "CollectionPage",
 "name": "Comuni Italiani di Frontiera",
 "url": `${BASE_URL}/vivere-in-ticino/comuni-di-frontiera/`,
 "description": "Elenco dei comuni italiani della fascia di frontiera con la Svizzera",
 "inLanguage": "it"
 },
 {
 "@context": "https://schema.org",
 "@type": "ItemList",
 "name": "Comuni Italiani di Frontiera",
 "description": "Comuni italiani dell’elenco ufficiale dei comuni di frontiera: territorio in tutto o in parte entro 20 km dal confine con Ticino, Grigioni o Vallese",
 "numberOfItems": BORDER_MUNICIPALITY_COUNT,
 "itemListElement": [
 { "@type": "ListItem", "position": 1, "item": { "@type": "City", "name": "Como", "containedInPlace": { "@type": "AdministrativeArea", "name": "Como" } } },
 { "@type": "ListItem", "position": 2, "item": { "@type": "City", "name": "Varese", "containedInPlace": { "@type": "AdministrativeArea", "name": "Varese" } } },
 { "@type": "ListItem", "position": 3, "item": { "@type": "City", "name": "Gallarate", "containedInPlace": { "@type": "AdministrativeArea", "name": "Varese" } } },
 { "@type": "ListItem", "position": 4, "item": { "@type": "City", "name": "Cantù", "containedInPlace": { "@type": "AdministrativeArea", "name": "Como" } } },
 { "@type": "ListItem", "position": 5, "item": { "@type": "City", "name": "Saronno", "containedInPlace": { "@type": "AdministrativeArea", "name": "Varese" } } }
 ]
 }
 ]
 },

 places: {
 title: 'Attrazioni Ticino 2026 | Cosa Visitare in Svizzera Italiana',
 h1: 'Attrazioni in Ticino e Svizzera italiana 2026 — laghi, montagne, castelli UNESCO e grotti',
 description: 'Guida ai posti più belli del Canton Ticino: montagne, laghi, città, cultura, attività per famiglie e shopping. Consigli per frontalieri che vivono e.',
 keywords: 'posti da visitare ticino, cosa fare ticino, lugano attrazioni, monte san salvatore, lago lugano, bellinzona castelli unesco, foxtown mendrisio, swissminiatur, locarno film festival, grotti ticinesi',
 ogTitle: 'Posti da Visitare in Ticino | Natura, Cultura e Famiglia',
 ogDescription: '🏔️ Scopri i posti più belli del Canton Ticino: montagne, laghi, città, eventi e attività per famiglie. Guida per frontalieri!',
 canonicalPath: '/vivere-in-ticino/attrazioni-svizzera-italiana/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Posti da Visitare in Ticino: Natura, Cultura e Attività",
 "url": `${BASE_URL}/vivere-in-ticino/attrazioni-svizzera-italiana/`,
 "description": "Guida ai posti più belli del Canton Ticino: montagne, laghi, città, cultura e attività per famiglie",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "datePublished": "2026-01-01T00:00:00+01:00",
 "dateModified": "2026-01-01T00:00:00+01:00"
 }
 },

 schools: {
 title: 'Scuole in Ticino | Nido, Infanzia, Elementare, Media, Liceo',
 description: 'Guida alle scuole del Canton Ticino per frontalieri: nido, infanzia, elementare, media, liceo. Costi, orari e vicinanza ai valichi.',
 keywords: 'scuole ticino frontalieri, nido svizzera costi, scuola infanzia ticino, scuola elementare ticino, scuola media mendrisio, liceo lugano, scuole vicino frontiera, costi scuola svizzera, asilo ticino',
 ogTitle: 'Scuole in Ticino per Frontalieri | Guida Completa per Età',
 ogDescription: '🎓 Guida alle scuole del Canton Ticino per frontalieri: tipi per età, costi, orari e scuole vicine ai valichi di frontiera.',
 canonicalPath: '/vivere-in-ticino/scuole-svizzera-italiana/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Scuole in Ticino per Frontalieri: dalla Materna al Liceo",
 "url": `${BASE_URL}/vivere-in-ticino/scuole-svizzera-italiana/`,
 "description": "Guida completa alle scuole del Canton Ticino per frontalieri: nido, infanzia, elementare, media, liceo con costi e orari",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "datePublished": "2026-01-01T00:00:00+01:00",
 "dateModified": "2026-01-01T00:00:00+01:00"
 },
 {
 "@context": "https://schema.org",
 "@type": "ItemList",
 "name": "Scuole in Ticino per Frontalieri",
 "description": "Elenco completo delle scuole nel Canton Ticino: nidi, scuole dell'infanzia, elementari, medie e superiori",
 "numberOfItems": 63,
 "itemListElement": [
 { "@type": "ListItem", "position": 1, "item": { "@type": "EducationalOrganization", "name": "Nido comunale di Chiasso", "address": { "@type": "PostalAddress", "streetAddress": "Via Bossi 2a", "addressLocality": "Chiasso", "postalCode": "6830", "addressCountry": "CH" }, "telephone": "+41 91 695 06 80" } },
 { "@type": "ListItem", "position": 2, "item": { "@type": "EducationalOrganization", "name": "Nido L'Aquilone", "address": { "@type": "PostalAddress", "streetAddress": "Via Penate 4", "addressLocality": "Mendrisio", "postalCode": "6850", "addressCountry": "CH" }, "telephone": "+41 91 646 43 21", "url": "https://www.nido-aquilone.ch" } },
 { "@type": "ListItem", "position": 3, "item": { "@type": "EducationalOrganization", "name": "Nido Il Girotondo", "address": { "@type": "PostalAddress", "streetAddress": "Via Nassa 21", "addressLocality": "Lugano", "postalCode": "6900", "addressCountry": "CH" }, "telephone": "+41 91 923 56 78", "url": "https://www.ilgirotondo.ch" } },
 { "@type": "ListItem", "position": 4, "item": { "@type": "EducationalOrganization", "name": "Scuola dell'infanzia Lugano Centro", "address": { "@type": "PostalAddress", "streetAddress": "Via Canova", "addressLocality": "Lugano", "postalCode": "6900", "addressCountry": "CH" } } },
 { "@type": "ListItem", "position": 5, "item": { "@type": "EducationalOrganization", "name": "International School of Ticino", "address": { "@type": "PostalAddress", "streetAddress": "Via Ponteggia 23", "addressLocality": "Cadempino", "postalCode": "6814", "addressCountry": "CH" }, "telephone": "+41 91 971 29 65", "url": "https://www.isticino.com", "description": "Curriculum internazionale IB, inglese/italiano" } },
 { "@type": "ListItem", "position": 6, "item": { "@type": "EducationalOrganization", "name": "TASIS - The American School in Switzerland", "address": { "@type": "PostalAddress", "streetAddress": "Via Collina d'Oro 15", "addressLocality": "Montagnola", "postalCode": "6926", "addressCountry": "CH" }, "telephone": "+41 91 960 51 51", "url": "https://www.tasis.ch", "description": "Scuola americana, boarding school dal 1956" } },
 { "@type": "ListItem", "position": 7, "item": { "@type": "EducationalOrganization", "name": "Scuola media Chiasso", "address": { "@type": "PostalAddress", "streetAddress": "Via Livio 4", "addressLocality": "Chiasso", "postalCode": "6830", "addressCountry": "CH" }, "telephone": "+41 91 816 41 11" } },
 { "@type": "ListItem", "position": 8, "item": { "@type": "EducationalOrganization", "name": "Scuola media Lugano 1 (Besso)", "address": { "@type": "PostalAddress", "streetAddress": "Via Besso 10", "addressLocality": "Lugano", "postalCode": "6900", "addressCountry": "CH" }, "telephone": "+41 91 816 41 81", "description": "Una delle scuole medie più grandi del cantone" } },
 { "@type": "ListItem", "position": 9, "item": { "@type": "EducationalOrganization", "name": "Liceo cantonale di Lugano 1", "address": { "@type": "PostalAddress", "streetAddress": "Viale Carlo Cattaneo 4", "addressLocality": "Lugano", "postalCode": "6900", "addressCountry": "CH" }, "telephone": "+41 91 815 31 11", "url": "https://www.liceolugano.ch", "description": "Il più antico liceo del Ticino, fondato nel 1852" } },
 { "@type": "ListItem", "position": 10, "item": { "@type": "EducationalOrganization", "name": "Liceo cantonale di Mendrisio", "address": { "@type": "PostalAddress", "streetAddress": "Via dei Fichi", "addressLocality": "Mendrisio", "postalCode": "6850", "addressCountry": "CH" }, "telephone": "+41 91 816 58 11", "url": "https://www.liceomendrisio.ch" } },
 { "@type": "ListItem", "position": 11, "item": { "@type": "EducationalOrganization", "name": "Liceo cantonale di Bellinzona", "address": { "@type": "PostalAddress", "streetAddress": "Viale Franscini 31", "addressLocality": "Bellinzona", "postalCode": "6500", "addressCountry": "CH" }, "telephone": "+41 91 814 18 11", "url": "https://www.liceobellinzona.ch" } },
 { "@type": "ListItem", "position": 12, "item": { "@type": "EducationalOrganization", "name": "Scuola cantonale di commercio (SCC)", "address": { "@type": "PostalAddress", "streetAddress": "Viale Franscini 32", "addressLocality": "Bellinzona", "postalCode": "6500", "addressCountry": "CH" }, "telephone": "+41 91 814 01 11", "url": "https://www.scc.ti.ch", "description": "Formazione commerciale AFC + maturità professionale" } },
 { "@type": "ListItem", "position": 13, "item": { "@type": "EducationalOrganization", "name": "Centro professionale tecnico (CPT) Lugano-Trevano", "address": { "@type": "PostalAddress", "streetAddress": "Via Trevano", "addressLocality": "Canobbio", "postalCode": "6952", "addressCountry": "CH" }, "telephone": "+41 91 815 10 51", "url": "https://www.cpttrevano.ti.ch", "description": "Formazione tecnica: informatica, elettronica, meccanica" } }
 ]
 }
 ]
 },

 unemployment: {
 title: 'Disoccupazione frontalieri 2026: NASpI o cassa svizzera',
 description: 'Disoccupazione frontalieri: chi paga e quanto. NASpI dopo il licenziamento, cassa svizzera per il lavoro ridotto, importi 2026, durata e PD U1.',
 keywords: 'disoccupazione frontalieri, naspi frontalieri svizzera, disoccupazione svizzera ALV, PD U1 formulario, indennità disoccupazione frontaliere, naspi italia procedura, assicurazione disoccupazione svizzera, URC ticino, cassa disoccupazione',
 ogTitle: 'Disoccupazione Frontalieri Svizzera: NASpI e PD U1',
 ogDescription: 'Licenziamento in Svizzera? PD U1, NASpI Italia, importi e passaggi pratici per i frontalieri.',
 canonicalPath: '/guida-frontaliere/disoccupazione-transfrontaliera/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Disoccupazione Frontalieri: NASpI Italia e AD Svizzera",
 "url": `${BASE_URL}/guida-frontaliere/disoccupazione-transfrontaliera/`,
 "description": "Guida completa alla disoccupazione per frontalieri: NASpI, AD/ALV, formulario PD U1, importi e procedure passo per passo",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "datePublished": "2026-01-01T00:00:00+01:00",
 "dateModified": "2026-12-28T00:00:00+01:00"
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Un frontaliere licenziato in Svizzera prende la disoccupazione in Italia o in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il frontaliere con permesso G che perde il lavoro in Svizzera riceve la disoccupazione in Italia (NASpI), non in Svizzera. Il regolamento UE 883/2004 prevede che i lavoratori frontalieri in disoccupazione totale siano a carico del Paese di residenza. La domanda va presentata all'INPS entro 68 giorni dalla cessazione, allegando il formulario PD U1."
 }
 },
 {
 "@type": "Question",
 "name": "Cos'è il formulario PD U1 e come si ottiene?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il PD U1 è il formulario europeo che certifica i periodi di assicurazione e contribuzione in Svizzera. Si richiede per iscritto a una cassa di disoccupazione svizzera e si allega alla domanda di NASpI. Se manca, l'INPS chiede i dati direttamente all'istituzione svizzera."
 }
 },
 {
 "@type": "Question",
 "name": "Quanto prende di NASpI un frontaliere?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": `La NASpI è pari al 75% dello stipendio medio mensile fino a €${NASPI_REFERENCE_WAGE_IT}, più il 25% della parte eccedente. Si riduce del 3% al mese dal 6° mese (8° mese per over-55). Lo stipendio svizzero viene convertito in EUR con il cambio ufficiale INPS. L'importo massimo nel 2026 è €${NASPI_MAX_MONTHLY_IT} al mese (INPS, circolare 4/2026).`
 }
 },
 {
 "@type": "Question",
 "name": "Per quanti mesi si prende la NASpI dopo lavoro in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "La durata della NASpI è pari alla metà delle settimane contributive negli ultimi 4 anni. Con 4 anni pieni di lavoro in Svizzera si ottengono fino a 24 mesi di NASpI. I contributi svizzeri vengono totalizzati tramite il formulario PD U1."
 }
 },
 {
 "@type": "Question",
 "name": "Il frontaliere in NASpI può lavorare part-time in Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì, è possibile cumulare NASpI con lavoro part-time se il reddito annuo non supera €8.500. L'importo NASpI viene ridotto dell'80% del reddito da lavoro. Bisogna comunicare l'inizio dell'attività all'INPS entro 30 giorni."
 }
 },
 {
 "@type": "Question",
 "name": "Se ho lavorato in Svizzera, risulto disoccupato in Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì: un frontaliere residente in Italia che ha lavorato in Svizzera e perde il lavoro risulta disoccupato in Italia secondo il Regolamento UE 883/2004. L'indennità di disoccupazione si richiede all'INPS (NASpI) entro 68 giorni dal licenziamento, presentando il formulario europeo PD U1 rilasciato dalla cassa svizzera (URC o Caisse de Chômage) che certifica i periodi assicurativi in Svizzera. L'iscrizione al Centro per l'Impiego italiano è obbligatoria entro 15 giorni. La disoccupazione svizzera (AD/ALV) non è dovuta perché il Paese competente è quello di residenza: provincie di Como, Varese, Lecco, Sondrio e VCO per i frontalieri fiscali ticinesi." }
 },
 {
 "@type": "Question",
 "name": "Disoccupazione Svizzera per frontalieri: importi e durata 2026?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": `Nel 2026 la disoccupazione Svizzera per frontalieri totali si paga in Italia come NASpI: 75% dello stipendio medio mensile fino a €${NASPI_REFERENCE_WAGE_IT} + 25% dell'eccedenza, con tetto mensile di €${NASPI_MAX_MONTHLY_IT} lordi (INPS, circolare 4/2026). La durata è pari alla metà delle settimane di contribuzione negli ultimi 4 anni (fino a 24 mesi con PD U1). Il frontaliere in disoccupazione parziale (es. riduzione orario concordata col datore CH) riceve invece l'indennità svizzera per lavoro ridotto, pari all'80% del guadagno perso, per 12 mesi in ogni termine quadro di due anni, portati a 24 fino al 31 gennaio 2027 (fonte: SECO, LADI art. 31 e seguenti). La residenza fiscale italiana non cambia la durata.` }
 },
 {
 "@type": "Question",
 "name": "Quali documenti servono per la disoccupazione frontalieri Svizzera-Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per aprire la disoccupazione da lavoro in Svizzera servono: 1) lettera di licenziamento o disdetta datata dal datore svizzero; 2) certificato di salario annuo (Lohnausweis) degli ultimi 12 mesi; 3) formulario PD U1 rilasciato dalla cassa di disoccupazione svizzera competente (URC Ticino: Bellinzona, Lugano, Locarno, Mendrisio); 4) permesso G in corso di validità o scaduto; 5) documento d'identità; 6) IBAN italiano; 7) codice fiscale. La domanda NASpI si presenta online tramite portale INPS o patronato (CAF, ACLI, INCA). Tempo medio di prima erogazione: 45-60 giorni." }
 }
 ]
 }
 ]
 },

 // Deliberately Ticino-only, unlike the canton/country-agnostic data/borderCrossings.ts
 // pipeline (#4541/#4543): this is a single hand-authored editorial page (dates, holiday
 // names, legal basis all hardcoded for Canton Ticino), not a generated per-canton dataset.
 // Generalizing it would mean authoring a full holiday calendar + legal-basis research for
 // every canton, a separate content project, not a mechanical refactor of this schema block.
 holidays: {
 title: 'Festività Ticino 2026: Calendario e Ponti Ufficiali',
 description: 'Festività Ticino 2026: calendario ufficiale dei 15 giorni festivi, ponti utili, lavoro festivo e confronto Italia-Svizzera per frontalieri.',
 keywords: 'festività ticino, festività ticino 2026, giorni festivi ticino 2026, festivi ticino 2026, feste ticino 2026, calendario festività ticino 2026, calendario ufficiale giorni festivi ticino, festività canton ticino, giorni festivi canton ticino, festività cantonali ticino, ponti ticino 2026, ferie svizzera frontalieri, festività svizzere 2026, giorni festivi svizzera italia confronto, 1 agosto ticino 2026, pasqua ticino 2026, natale ticino 2026, assunzione ticino festivo',
 ogTitle: 'Festività Ticino 2026: Calendario e Ponti Ufficiali',
 ogDescription: '15 giorni festivi in Ticino, ponti utili, lavoro festivo e differenze con il calendario italiano.',
 h1: 'Festività Ticino 2026: il calendario ufficiale completo del Canton Ticino',
 canonicalPath: '/tasse-e-pensione/festivita-ticino/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Festività Ticino 2026: Calendario Completo dei Giorni Festivi del Canton Ticino",
 "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/`,
 "abstract": "Il Canton Ticino riconosce 15 giorni festivi ufficiali, fissati dalla Legge concernente i giorni festivi ufficiali del 15 dicembre 2009: tra questi San Giuseppe (19 marzo), mentre il Venerdì Santo non è un festivo ufficiale. I frontalieri seguono il calendario svizzero (lex loci laboris), non quello italiano.",
 "description": "Festività Ticino 2026: tutti i 15 giorni festivi ufficiali del Canton Ticino con date, giorno della settimana, ponti, differenze con il resto della Svizzera e impatto sulla busta paga del frontaliere",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "datePublished": "2026-01-01T00:00:00+01:00",
 "dateModified": "2026-01-01T00:00:00+01:00",
 "keywords": "festività ticino 2026, giorni festivi ticino, calendario ticino 2026",
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "ItemList",
 "name": "Giorni Festivi Canton Ticino 2026",
 "description": "Elenco completo dei 15 giorni festivi riconosciuti nel Canton Ticino nel 2026",
 "itemListOrder": "https://schema.org/ItemListOrderAscending",
 "numberOfItems": 15,
 "itemListElement": [
 {"@type": "ListItem", "position": 1, "item": {"@type": "Schedule", "name": "Capodanno", "startDate": "2026-01-01", "endDate": "2026-01-01", "description": "Capodanno — giovedì 1 gennaio 2026. Giorno festivo ufficiale in Ticino e in Italia.", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#1`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 2, "item": {"@type": "Schedule", "name": "Epifania", "startDate": "2026-01-06", "endDate": "2026-01-06", "description": "Epifania — martedì 6 gennaio 2026. Giorno festivo ufficiale in Ticino, riconosciuto anche in Italia.", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#2`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 3, "item": {"@type": "Schedule", "name": "San Giuseppe", "startDate": "2026-03-19", "endDate": "2026-03-19", "description": "San Giuseppe — giovedì 19 marzo 2026. Giorno festivo ufficiale in Ticino, lavorativo in Italia.", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#3`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 4, "item": {"@type": "Schedule", "name": "Lunedì dell'Angelo (Pasquetta)", "startDate": "2026-04-06", "endDate": "2026-04-06", "description": "Lunedì dell'Angelo (Pasquetta) — lunedì 6 aprile 2026. Festivo in Ticino e in Italia; il Venerdì Santo (3 aprile) in Ticino non è un festivo ufficiale.", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#4`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 5, "item": {"@type": "Schedule", "name": "Festa del Lavoro", "startDate": "2026-05-01", "endDate": "2026-05-01", "description": "Festa del Lavoro — venerdì 1 maggio 2026. Giorno festivo ufficiale in Ticino e in Italia.", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#5`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 6, "item": {"@type": "Schedule", "name": "Ascensione", "startDate": "2026-05-14", "endDate": "2026-05-14", "description": "Ascensione — giovedì 14 maggio 2026. Festivo in Ticino, lavorativo in Italia; cade sempre di giovedì (ponte).", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#6`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 7, "item": {"@type": "Schedule", "name": "Lunedì di Pentecoste", "startDate": "2026-05-25", "endDate": "2026-05-25", "description": "Lunedì di Pentecoste — lunedì 25 maggio 2026. Festivo in Ticino, lavorativo in Italia.", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#7`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 8, "item": {"@type": "Schedule", "name": "Corpus Domini", "startDate": "2026-06-04", "endDate": "2026-06-04", "description": "Corpus Domini — giovedì 4 giugno 2026. Festivo in Ticino, lavorativo in Italia; cade sempre di giovedì (ponte).", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#8`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 9, "item": {"@type": "Schedule", "name": "SS. Pietro e Paolo", "startDate": "2026-06-29", "endDate": "2026-06-29", "description": "SS. Pietro e Paolo — lunedì 29 giugno 2026. Festivo in Ticino, lavorativo in Italia.", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#9`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 10, "item": {"@type": "Schedule", "name": "Festa Nazionale Svizzera", "startDate": "2026-08-01", "endDate": "2026-08-01", "description": "Festa Nazionale Svizzera — sabato 1 agosto 2026. Unico festivo fissato dalla legge federale; nel 2026 cade di sabato: la legge non prevede un giorno sostitutivo.", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#10`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 11, "item": {"@type": "Schedule", "name": "Assunzione di Maria", "startDate": "2026-08-15", "endDate": "2026-08-15", "description": "Assunzione di Maria (Ferragosto) — sabato 15 agosto 2026. Festivo in Ticino e in Italia, cade di sabato.", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#11`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 12, "item": {"@type": "Schedule", "name": "Ognissanti", "startDate": "2026-11-01", "endDate": "2026-11-01", "description": "Ognissanti — domenica 1 novembre 2026. Festivo in Ticino e in Italia, cade di domenica.", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#12`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 13, "item": {"@type": "Schedule", "name": "Immacolata Concezione", "startDate": "2026-12-08", "endDate": "2026-12-08", "description": "Immacolata Concezione — martedì 8 dicembre 2026. Festivo in Ticino e in Italia.", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#13`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 14, "item": {"@type": "Schedule", "name": "Natale", "startDate": "2026-12-25", "endDate": "2026-12-25", "description": "Natale — venerdì 25 dicembre 2026. Festivo in Ticino e in Italia.", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#14`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 15, "item": {"@type": "Schedule", "name": "Santo Stefano", "startDate": "2026-12-26", "endDate": "2026-12-26", "description": "Santo Stefano — sabato 26 dicembre 2026. Festivo in Ticino e in Italia, cade di sabato.", "url": `${BASE_URL}/tasse-e-pensione/festivita-ticino/#15`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}}
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Quanti giorni festivi ci sono in Canton Ticino nel 2026?", "acceptedAnswer": { "@type": "Answer", "text": "Il Canton Ticino ha 15 giorni festivi ufficiali (legge del 15 dicembre 2009, RL 843.200): Capodanno, Epifania, San Giuseppe, Lunedì di Pasqua, Primo maggio, Ascensione, Lunedì di Pentecoste, Corpus Domini, SS. Pietro e Paolo, 1° agosto, Assunzione, Ognissanti, Immacolata, Natale e Santo Stefano. Il Venerdì Santo non è un festivo ufficiale." } },
 { "@type": "Question", "name": "Il 1° agosto 2026 è festivo in Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "Sì. Il 1° agosto è festivo in tutta la Svizzera e per legge federale è pagato (Costituzione federale, art. 110 cpv. 3). Nel 2026 cade di sabato: la legge non dà diritto a un giorno libero sostitutivo." } },
 { "@type": "Question", "name": "Cosa succede se un festivo cade di sabato o domenica in Svizzera?", "acceptedAnswer": { "@type": "Answer", "text": "La legge non dà diritto a un giorno libero sostitutivo: se il contratto collettivo o individuale ne prevede uno, vale quello. Nel 2026 quattro festivi ticinesi cadono nel fine settimana: 1° agosto, 15 agosto e 26 dicembre di sabato, 1° novembre di domenica." } },
 { "@type": "Question", "name": "In che cosa il calendario festivo del Ticino è diverso dagli altri cantoni?", "acceptedAnswer": { "@type": "Answer", "text": "Ogni cantone stabilisce i propri giorni festivi; di federale c'è il 1° agosto. Il Ticino ne ha 15 ed è, alla pari con Svitto, il cantone che ne ha di più. Se cambi cantone di lavoro, controlla il calendario del nuovo cantone." } },
 { "@type": "Question", "name": "Le festività italiane (25 aprile, 2 giugno) valgono per il frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "No. Chi lavora in Ticino segue il calendario del luogo di lavoro. Il 25 aprile, il 2 giugno e il santo patrono italiano non sono festivi in Ticino: per non andare al lavoro servono ferie o un permesso concordato con il datore di lavoro." } },
 { "@type": "Question", "name": "Come viene pagato il frontaliere nei giorni festivi in Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "Per legge è pagato solo il 1° agosto; per gli altri festivi conta il contratto (individuale, collettivo o normale). La legge sul lavoro parifica alla domenica il 1° agosto e al massimo altri otto festivi scelti dal Cantone (art. 20a): in quei giorni il lavoro domenicale temporaneo dà diritto a un supplemento del 50% (art. 19). Altre maggiorazioni le decide il contratto collettivo." } },
 { "@type": "Question", "name": "Quali sono i ponti migliori per frontalieri nel 2026?", "acceptedAnswer": { "@type": "Answer", "text": "Con un giorno di ferie si ottengono quattro giorni di fila per San Giuseppe (giovedì 19 marzo), Ascensione (giovedì 14 maggio), Corpus Domini (giovedì 4 giugno) e Immacolata (martedì 8 dicembre). Senza ferie ci sono i fine settimana lunghi di Pasqua (4-6 aprile) e di SS. Pietro e Paolo (27-29 giugno)." } },
 { "@type": "Question", "name": "Quanti giorni di ferie ha un frontaliere in Svizzera?", "acceptedAnswer": { "@type": "Answer", "text": "Il minimo legale è di quattro settimane all'anno, cinque fino ai 20 anni compiuti (art. 329a del Codice delle obbligazioni). Il contratto collettivo o individuale può prevederne di più." } },
 { "@type": "Question", "name": "Qual è la festa del Canton Ticino più sentita?", "acceptedAnswer": { "@type": "Answer", "text": "Non esiste una classifica ufficiale. Il 1° agosto, Festa nazionale, è l'unico festivo comune a tutta la Svizzera; il calendario ticinese comprende anche ricorrenze religiose come l'Epifania, San Giuseppe, il Corpus Domini e l'Assunzione." } },
 { "@type": "Question", "name": "Quali sono i prossimi festivi in Ticino 2026?", "acceptedAnswer": { "@type": "Answer", "text": "Nella seconda parte del 2026 i festivi sono SS. Pietro e Paolo (lunedì 29 giugno), 1° agosto (sabato), Assunzione (sabato 15 agosto), Ognissanti (domenica 1° novembre), Immacolata (martedì 8 dicembre), Natale (venerdì 25 dicembre) e Santo Stefano (sabato 26 dicembre). Per il 2027 vedi la pagina dei giorni festivi in Ticino." } },
 { "@type": "Question", "name": "I festivi in Ticino sono uguali a quelli della Svizzera italiana?", "acceptedAnswer": { "@type": "Answer", "text": "Non necessariamente. L'elenco di questa pagina è quello della legge del Canton Ticino. Le valli italofone dei Grigioni si trovano in un altro cantone: per loro valgono le regole grigionesi, da verificare presso il comune in cui si lavora." } }
 ],
 "speakable": SPEAKABLE_SECTION
 },
 ]
 },

 holidaysDe: {
 title: 'Feiertage Tessin 2026: Offizieller Kalender Kanton Tessin',
 description: 'Feiertage Tessin 2026: offizieller Kalender der 15 Feiertage, beste Brückentage, GAV-Zuschläge und Vergleich Italien vs. Schweiz für Grenzgänger.',
 keywords: 'feiertage tessin, feiertage tessin 2026, kantonale feiertage tessin, feiertage kanton tessin 2026, kalender feiertage tessin, schweizer feiertage 2026, brückentage tessin 2026, 1 august tessin, ostern tessin 2026, weihnachten tessin 2026, mariä himmelfahrt tessin',
 ogTitle: 'Feiertage Tessin 2026: Offizieller Kalender und Brückentage für Grenzgänger',
 ogDescription: 'Offizieller Kalender der Tessiner Feiertage 2026: 15 Feiertage, Brückentage, GAV-Zuschläge bei Feiertagsarbeit und Auswirkungen auf den 13. Monatslohn der Grenzgänger.',
 h1: 'Feiertage Tessin 2026: der vollständige offizielle Kalender des Kantons Tessin',
 canonicalPath: '/de/steuern-und-vorsorge/tessin-feiertage/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Feiertage Tessin 2026: Vollständiger Kalender der Feiertage des Kantons Tessin",
 "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/`,
 "abstract": "Der Kanton Tessin anerkennt 15 offizielle Feiertage, festgelegt im kantonalen Gesetz über die offiziellen Feiertage vom 15. Dezember 2009: darunter der Josefstag (19. März), während der Karfreitag ein Arbeitstag ist. Grenzgänger folgen dem Schweizer Kalender (lex loci laboris), nicht dem italienischen.",
 "description": "Feiertage Tessin 2026: alle 15 offiziellen Feiertage des Kantons Tessin mit Datum, Wochentag, Brückentagen, Unterschieden zur übrigen Schweiz und Auswirkungen auf den Lohn des Grenzgängers",
 "inLanguage": "de",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "datePublished": "2026-01-01T00:00:00+01:00",
 "dateModified": "2026-01-01T00:00:00+01:00",
 "keywords": "feiertage tessin 2026, feiertage kanton tessin, kalender tessin 2026",
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "ItemList",
 "name": "Feiertage Kanton Tessin 2026",
 "description": "Vollständige Liste der 15 offiziellen Feiertage im Kanton Tessin im Jahr 2026",
 "itemListOrder": "https://schema.org/ItemListOrderAscending",
 "numberOfItems": 15,
 "itemListElement": [
 {"@type": "ListItem", "position": 1, "item": {"@type": "Schedule", "name": "Neujahr", "startDate": "2026-01-01", "endDate": "2026-01-01", "description": "Neujahr — Donnerstag, 1. Januar 2026. Offizieller Feiertag im Tessin und in Italien.", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#1`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 2, "item": {"@type": "Schedule", "name": "Dreikönigstag", "startDate": "2026-01-06", "endDate": "2026-01-06", "description": "Dreikönigstag — Dienstag, 6. Januar 2026. Offizieller Tessiner Feiertag, in Italien ebenfalls anerkannt.", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#2`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 3, "item": {"@type": "Schedule", "name": "Josefstag", "startDate": "2026-03-19", "endDate": "2026-03-19", "description": "Josefstag — Donnerstag, 19. März 2026. Offizieller Tessiner Feiertag, in Italien Arbeitstag.", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#3`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 4, "item": {"@type": "Schedule", "name": "Ostermontag", "startDate": "2026-04-06", "endDate": "2026-04-06", "description": "Ostermontag — Montag, 6. April 2026. Feiertag im Tessin und in Italien; der Karfreitag (3. April) ist im Tessin ein Arbeitstag.", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#4`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 5, "item": {"@type": "Schedule", "name": "Tag der Arbeit", "startDate": "2026-05-01", "endDate": "2026-05-01", "description": "Tag der Arbeit — Freitag, 1. Mai 2026. Offizieller Feiertag im Tessin und in Italien.", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#5`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 6, "item": {"@type": "Schedule", "name": "Auffahrt", "startDate": "2026-05-14", "endDate": "2026-05-14", "description": "Auffahrt — Donnerstag, 14. Mai 2026. Feiertag im Tessin, Arbeitstag in Italien; fällt immer auf einen Donnerstag (Brückentag).", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#6`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 7, "item": {"@type": "Schedule", "name": "Pfingstmontag", "startDate": "2026-05-25", "endDate": "2026-05-25", "description": "Pfingstmontag — Montag, 25. Mai 2026. Feiertag im Tessin, Arbeitstag in Italien.", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#7`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 8, "item": {"@type": "Schedule", "name": "Fronleichnam", "startDate": "2026-06-04", "endDate": "2026-06-04", "description": "Fronleichnam — Donnerstag, 4. Juni 2026. Feiertag im Tessin, Arbeitstag in Italien; fällt immer auf einen Donnerstag (Brückentag).", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#8`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 9, "item": {"@type": "Schedule", "name": "Peter und Paul", "startDate": "2026-06-29", "endDate": "2026-06-29", "description": "Peter und Paul — Montag, 29. Juni 2026. Feiertag im Tessin, Arbeitstag in Italien.", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#9`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 10, "item": {"@type": "Schedule", "name": "Schweizer Bundesfeier", "startDate": "2026-08-01", "endDate": "2026-08-01", "description": "Schweizer Bundesfeier — Samstag, 1. August 2026. Einziger bundesrechtlich festgelegter Feiertag; 2026 ein Samstag: kein Nachholtag.", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#10`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 11, "item": {"@type": "Schedule", "name": "Mariä Himmelfahrt", "startDate": "2026-08-15", "endDate": "2026-08-15", "description": "Mariä Himmelfahrt (Ferragosto) — Samstag, 15. August 2026. Feiertag im Tessin und in Italien, fällt auf einen Samstag.", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#11`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 12, "item": {"@type": "Schedule", "name": "Allerheiligen", "startDate": "2026-11-01", "endDate": "2026-11-01", "description": "Allerheiligen — Sonntag, 1. November 2026. Feiertag im Tessin und in Italien, fällt auf einen Sonntag.", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#12`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 13, "item": {"@type": "Schedule", "name": "Mariä Empfängnis", "startDate": "2026-12-08", "endDate": "2026-12-08", "description": "Mariä Empfängnis — Dienstag, 8. Dezember 2026. Feiertag im Tessin und in Italien.", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#13`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 14, "item": {"@type": "Schedule", "name": "Weihnachten", "startDate": "2026-12-25", "endDate": "2026-12-25", "description": "Weihnachten — Freitag, 25. Dezember 2026. Feiertag im Tessin und in Italien.", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#14`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}},
 {"@type": "ListItem", "position": 15, "item": {"@type": "Schedule", "name": "Stephanstag", "startDate": "2026-12-26", "endDate": "2026-12-26", "description": "Stephanstag — Samstag, 26. Dezember 2026. Feiertag im Tessin und in Italien, fällt auf einen Samstag.", "url": `${BASE_URL}/de/steuern-und-vorsorge/tessin-feiertage/#15`, "repeatFrequency": "P1Y", "repeatCount": 1, "scheduleTimezone": "Europe/Zurich"}}
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "inLanguage": "de",
 "mainEntity": [
 { "@type": "Question", "name": "Wie viele Feiertage gibt es im Kanton Tessin im Jahr 2026?", "acceptedAnswer": { "@type": "Answer", "text": "Der Kanton Tessin hat 15 offizielle Feiertage (Gesetz vom 15. Dezember 2009, RL 843.200): Neujahr, Dreikönigstag, Josefstag, Ostermontag, 1. Mai, Auffahrt, Pfingstmontag, Fronleichnam, Peter und Paul, 1. August, Mariä Himmelfahrt, Allerheiligen, Mariä Empfängnis, Weihnachten und Stephanstag. Der Karfreitag ist kein offizieller Feiertag." } },
 { "@type": "Question", "name": "Ist der 1. August 2026 ein Feiertag im Tessin?", "acceptedAnswer": { "@type": "Answer", "text": "Ja. Der 1. August ist in der ganzen Schweiz Feiertag und von Bundesrechts wegen bezahlt (Bundesverfassung, Art. 110 Abs. 3). 2026 fällt er auf einen Samstag: Das Gesetz gibt keinen Anspruch auf einen Ersatztag." } },
 { "@type": "Question", "name": "Was passiert, wenn ein Feiertag in der Schweiz auf einen Samstag oder Sonntag fällt?", "acceptedAnswer": { "@type": "Answer", "text": "Das Gesetz gibt keinen Anspruch auf einen Ersatztag: Sieht der Gesamt- oder Einzelarbeitsvertrag einen vor, gilt der Vertrag. 2026 fallen vier Tessiner Feiertage auf ein Wochenende: 1. August, 15. August und 26. Dezember auf Samstag, 1. November auf Sonntag." } },
 { "@type": "Question", "name": "Worin unterscheidet sich der Tessiner Feiertagskalender von dem anderer Kantone?", "acceptedAnswer": { "@type": "Answer", "text": "Jeder Kanton legt seine Feiertage selbst fest; bundesweit gilt der 1. August. Das Tessin hat 15 und damit zusammen mit Schwyz die meisten aller Kantone. Wer den Arbeitskanton wechselt, prüft den Kalender des neuen Kantons." } },
 { "@type": "Question", "name": "Gelten italienische Feiertage (25. April, 2. Juni) auch für Grenzgänger?", "acceptedAnswer": { "@type": "Answer", "text": "Nein. Wer im Tessin arbeitet, richtet sich nach dem Kalender des Arbeitsorts. Der 25. April, der 2. Juni und italienische Patronatsfeste sind im Tessin keine Feiertage: Dafür braucht es Ferien oder eine mit dem Arbeitgeber vereinbarte Freistellung." } },
 { "@type": "Question", "name": "Wie wird ein Grenzgänger im Tessin an Feiertagen bezahlt?", "acceptedAnswer": { "@type": "Answer", "text": "Von Gesetzes wegen bezahlt ist nur der 1. August; bei den übrigen Feiertagen gilt der Vertrag (Einzel-, Gesamt- oder Normalarbeitsvertrag). Das Arbeitsgesetz stellt den 1. August und höchstens acht weitere vom Kanton bestimmte Feiertage den Sonntagen gleich (Art. 20a): An diesen Tagen ist für vorübergehende Sonntagsarbeit ein Zuschlag von 50 % geschuldet (Art. 19). Weitere Zuschläge regelt der Gesamtarbeitsvertrag." } },
 { "@type": "Question", "name": "Was sind die besten Brückentage für Grenzgänger 2026?", "acceptedAnswer": { "@type": "Answer", "text": "Mit einem Ferientag ergeben sich vier freie Tage am Stück: Josefstag (Donnerstag, 19. März), Auffahrt (Donnerstag, 14. Mai), Fronleichnam (Donnerstag, 4. Juni) und Mariä Empfängnis (Dienstag, 8. Dezember). Ohne Ferien gibt es lange Wochenenden an Ostern (4. bis 6. April) und um Peter und Paul (27. bis 29. Juni)." } },
 { "@type": "Question", "name": "Wie viele Ferientage hat ein Grenzgänger in der Schweiz?", "acceptedAnswer": { "@type": "Answer", "text": "Der gesetzliche Mindestanspruch beträgt vier Wochen pro Jahr, bis zum vollendeten 20. Altersjahr fünf Wochen (Art. 329a OR). Gesamt- oder Einzelarbeitsverträge können mehr vorsehen." } },
 { "@type": "Question", "name": "Welcher ist der bedeutendste Feiertag im Kanton Tessin?", "acceptedAnswer": { "@type": "Answer", "text": "Eine offizielle Rangliste gibt es nicht. Der 1. August, der Nationalfeiertag, gilt in der ganzen Schweiz; der Tessiner Kalender enthält zudem kirchliche Feste wie Dreikönig, Josefstag, Fronleichnam und Mariä Himmelfahrt." } },
 { "@type": "Question", "name": "Welche sind die nächsten Feiertage im Tessin 2026?", "acceptedAnswer": { "@type": "Answer", "text": "In der zweiten Jahreshälfte 2026 liegen Peter und Paul (Montag, 29. Juni), 1. August (Samstag), Mariä Himmelfahrt (Samstag, 15. August), Allerheiligen (Sonntag, 1. November), Mariä Empfängnis (Dienstag, 8. Dezember), Weihnachten (Freitag, 25. Dezember) und Stephanstag (Samstag, 26. Dezember). Für 2027 siehe die Seite zu den Feiertagen im Tessin." } },
 { "@type": "Question", "name": "Sind die Feiertage im Tessin gleich wie in der italienischen Schweiz?", "acceptedAnswer": { "@type": "Answer", "text": "Nicht unbedingt. Die Liste auf dieser Seite stammt aus dem Gesetz des Kantons Tessin. Die italienischsprachigen Täler Graubündens gehören zu einem anderen Kanton: Dort gelten die Bündner Regeln, die man bei der Gemeinde des Arbeitsorts prüfen sollte." } }
 ],
 "speakable": SPEAKABLE_SECTION
 },
 ]
 },

 ral: {
 title: 'Confronto RAL Netta Svizzera vs Italia | Frontaliere 2026',
 description: 'Calcolo stipendio netto frontaliere: confronta la RAL in Svizzera e Italia. Imposta alla fonte, IRPEF, contributi AVS e INPS a confronto. Simulazione 2026.',
 keywords: 'ral netta italia svizzera, confronto stipendio netto, busta paga frontaliere, imposta alla fonte ticino, irpef vs imposta fonte, stipendio netto svizzera',
 ogTitle: 'Stipendio Frontaliere Svizzera vs Italia | RAL Netta',
 ogDescription: '💰 Stipendio frontaliere Svizzera vs Italia: confronta netto a parità di RAL. Imposta alla fonte, IRPEF e contributi.',
 canonicalPath: '/calcola-stipendio/confronta-retribuzione-ral/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Calcolatore RAL Netta Italia vs Svizzera",
 "url": `${BASE_URL}/calcola-stipendio/confronta-retribuzione-ral/`,
 "description": "Confronta lo stipendio netto a parità di RAL tra Italia e Svizzera: IRPEF, INPS, imposta alla fonte, contributi sociali svizzeri",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Qual è la differenza tra RAL italiana e salario lordo svizzero?", "acceptedAnswer": { "@type": "Answer", "text": "La RAL italiana (Retribuzione Annua Lorda) è il totale lordo prima di tasse e contributi sociali dipendente. In Svizzera, il concetto equivalente è il salario lordo annuo (Bruttolohn), ma la composizione cambia: l'INPS (9,19% dipendente) è sostituito da AVS (5,3%), AC (1,1%) e LPP (variabile per età), e l'imposta alla fonte si preleva in busta paga; il nuovo frontaliere paga poi anche l'IRPEF con credito per l'imposta svizzera. A parità di importo il netto cambia quindi con il regime fiscale: confronta i netti col calcolatore, non i lordi." } },
 { "@type": "Question", "name": "Come si confronta il netto tra Italia e Svizzera?", "acceptedAnswer": { "@type": "Answer", "text": "Il confronto corretto considera: 1) RAL in valuta locale (EUR in Italia, CHF in Svizzera), 2) Contributi sociali obbligatori, 3) Imposte (IRPEF+addizionali in Italia; in Svizzera l'imposta alla fonte e, per il nuovo frontaliere, anche l'IRPEF italiana), 4) Costo vita. Secondo il calcolatore (1 CHF = 1,08 €), con CHF 70.000 lordi l'anno un frontaliere single a 30 anni ha circa CHF 3.700 netti al mese se nuovo e circa CHF 4.700 se vecchio. Il netto di un'offerta italiana va preso dalla sua busta paga; contano anche affitto, trasporti e assicurazione." } },
 { "@type": "Question", "name": "Per un nuovo frontaliere, il confronto cambia?", "acceptedAnswer": { "@type": "Answer", "text": "Sì. Per confrontare stipendi italiani e svizzeri devi includere, oltre a contributi e imposta svizzera, l’imposta italiana con credito per le imposte svizzere. Per un nuovo frontaliere fiscale la trattenuta svizzera è l’80% dell’ordinaria. Franchigia, detrazioni, cambio e costi di viaggio incidono sul netto: non si può dedurre un vantaggio percentuale fisso dal solo status. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { "@type": "Question", "name": "Il 13° stipendio è incluso nella RAL?", "acceptedAnswer": { "@type": "Answer", "text": "In Italia sì: la RAL di norma include 13esima (e 14esima dove prevista dal CCNL). In Svizzera la tredicesima non è obbligatoria per legge ma è tipicamente contrattuale: il contratto può indicare 12 mensilità più tredicesima (total package) oppure 13 mensilità esplicite. Verificare sempre il contratto e il CCL di settore: con CHF 5.000 lordi al mese, la tredicesima vale CHF 5.000 l'anno." } },
 { "@type": "Question", "name": "Come incide il comune di residenza italiana sul confronto?", "acceptedAnswer": { "@type": "Answer", "text": "Per i nuovi frontalieri, il comune italiano di residenza determina l'addizionale comunale IRPEF (0–0,9%) e indirettamente altre imposte locali (IMU, TARI, TASI). Un frontaliere residente a Como (addizionale 0,8%) paga centinaia di euro in più rispetto a un residente in un comune con addizionale azzerata grazie ai ristorni. Il simulatore include i dati dei principali comuni di frontiera per un confronto preciso." } },
 { "@type": "Question", "name": "Come si usa il confronto RAL per una trattativa salariale?", "acceptedAnswer": { "@type": "Answer", "text": "Simula il netto mensile in euro con il tuo lordo attuale e quello proposto dal datore svizzero. Aggiungi costi extra del frontalierato: LAMal o SSN, trasporti casa-lavoro, carburante, tempo pendolarismo. Chiedi incrementi di RAL svizzera che coprano almeno 120% del differenziale (sicurezza margine). Il confronto preciso evita decisioni emotive: molti pensano di guadagnare il doppio, ma il vantaggio reale netto è spesso del 30–60%." } }
 ]
 }
 ]
 },

 'parental-leave': {
 title: 'Congedo Maternità e Paternità Frontalieri',
 description: 'Calcolatore congedo maternità e paternità per frontalieri: IPG svizzera (14 settimane, 80%) vs INPS italiana (5 mesi, 80%). Importi, durata, documenti.',
 keywords: 'congedo maternità frontalieri, congedo paternità svizzera, IPG svizzera, maternità INPS frontaliere, indennità maternità svizzera italia, congedo parentale frontaliere',
 ogTitle: 'Congedo Maternità/Paternità per Frontalieri',
 ogDescription: '👶 Calcola il congedo maternità e paternità per frontalieri: confronto IPG Svizzera vs INPS Italia, importi e documenti.',
 canonicalPath: '/calcola-stipendio/verifica-congedo-parentale/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Calcolatore Congedo Genitoriale Frontalieri",
 "url": `${BASE_URL}/calcola-stipendio/verifica-congedo-parentale/`,
 "description": "Calcola congedo maternità e paternità per frontalieri: IPG svizzera vs INPS italiana, importi e documenti",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Quale congedo maternità spetta a una frontaliera in Svizzera?", "acceptedAnswer": { "@type": "Answer", "text": "La frontaliera con contratto svizzero ha diritto all'IPG (Indennità Perdita Guadagno) federale: 14 settimane di maternità all'80% dello stipendio (max CHF 220/giorno, circa CHF 6.600/mese). Parte dal giorno del parto. Alcuni CCL ticinesi migliorano la copertura al 100% delle prime settimane. Il congedo può essere prolungato solo con accordo aziendale non retribuito." } },
 { "@type": "Question", "name": "La frontaliera riceve anche qualcosa dall'INPS italiano?", "acceptedAnswer": { "@type": "Answer", "text": "No per il congedo obbligatorio di maternità: vige la lex loci laboris, quindi si applica il sistema svizzero. L'INPS italiano interviene solo se la frontaliera è disoccupata (al momento del parto) oppure a fine congedo svizzero nel periodo di congedo parentale facoltativo. Alcune mamme possono cumulare indennità miste se lavorano part-time anche in Italia: serve verifica con patronato." } },
 { "@type": "Question", "name": "Quanto dura il congedo di paternità in Svizzera per frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Dal 2021 il padre frontaliere ha diritto a 2 settimane (10 giorni lavorativi) di congedo di paternità all'80% del salario tramite IPG federale, da fruire entro 6 mesi dalla nascita. Il congedo è molto più breve di quello italiano (10 giorni svizzeri vs 10 giorni italiani + congedo parentale di 6 mesi facoltativo al 30%). Alcuni CCL migliorano a 3–4 settimane." } },
 { "@type": "Question", "name": "Posso estendere il congedo con la normativa italiana?", "acceptedAnswer": { "@type": "Answer", "text": "Il congedo parentale italiano (fino a 10 mesi cumulabili tra i genitori, indennità INPS al 30% per primi 6 mesi, facoltativo) non si applica ai frontalieri perché in regime di lex loci laboris. Alcune aziende svizzere concedono però congedo parentale aziendale non retribuito fino a 12 mesi. La scelta tra rientrare a lavoro e prolungare in aspettativa è una decisione individuale economica." } },
 { "@type": "Question", "name": "Come si calcola l'indennità IPG per la maternità?", "acceptedAnswer": { "@type": "Answer", "text": "L'IPG svizzera è l'80% del salario AVS medio degli ultimi mesi prima del parto, con massimo CHF 220/giorno (quindi massimo CHF 6.600/mese lordi). Il calcolo considera tutti i contributi AVS degli ultimi 12 mesi divisi per il numero di giorni lavorati. L'indennità è soggetta a imposta alla fonte come lo stipendio normale. Non ci sono contributi LPP sull'indennità (interruzione del 2° pilastro per il periodo)." } },
 { "@type": "Question", "name": "Perdo il posto di lavoro se prendo il congedo maternità svizzero?", "acceptedAnswer": { "@type": "Answer", "text": "No. Il Codice delle Obbligazioni svizzero (art. 336c) proibisce il licenziamento durante la gravidanza e nelle 16 settimane successive al parto. Un licenziamento comunicato in questo periodo è nullo. Il rapporto di lavoro e il contratto continuano regolarmente. Anzi, al rientro il datore deve offrire mansioni compatibili con il ruolo precedente. Tutela simile ma non identica a quella italiana." } }
 ]
 }
 ]
 },

 'border-map': {
 title: 'Mappa Confine Svizzera-Italia 2027: Valichi e Webcam',
 description: 'Mappa interattiva confine Svizzera-Italia: valichi del Ticino, ultima attesa rilevata, webcam e comuni italiani entro 20 km.',
 keywords: 'mappa valichi ticino, mappa dogane svizzera italia, valichi confine ticino, chiasso brogeda mappa, gaggiolo ponte tresa mappa, webcam valichi confine, tempi attesa dogane ticino, comuni frontiera svizzera, mappa comuni frontalieri, addizionale irpef comuni confine, dove vivere frontaliere, comuni como varese frontalieri, affitti comuni frontiera',
 ogTitle: 'Mappa Confine Svizzera-Italia 2027: Valichi e Webcam',
 ogDescription: 'Mappa interattiva del confine Svizzera-Italia: valichi, ultima attesa rilevata, webcam e comuni di frontiera.',
 canonicalPath: '/guida-frontaliere/mappa-confine/',
 h1: 'Mappa confine Svizzera-Italia 2027 — valichi, comuni entro 20 km e tempi di attesa',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Mappa Valichi e Comuni di Frontiera Italia-Svizzera",
 "url": `${BASE_URL}/guida-frontaliere/mappa-confine/`,
 "description": "Mappa interattiva dei valichi di confine Ticino-Italia con tempi di attesa, webcam live, orari, e comuni di frontiera con addizionali IRPEF",
 "abstract": "La mappa confine Svizzera-Italia mostra 9 valichi doganali del Ticino (Chiasso-Brogeda A2, Chiasso Centro, Gaggiolo, Ponte Tresa, Bizzarone-Novazzano, Luino-Fornasette, Zenna-Dirinella, Chiasso Strada, Maslianico-Roggiana) con tempi d'attesa in tempo reale, webcam, orari e la lista dei comuni italiani entro 20 km di fascia di confine con le rispettive addizionali IRPEF.",
 "applicationCategory": "UtilitiesApplication",
 "operatingSystem": "Web",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Quanti valichi di confine ci sono tra Ticino e Italia?", "acceptedAnswer": { "@type": "Answer", "text": "Il Ticino ha 9 valichi stradali principali verso l'Italia: Chiasso-Brogeda A2 (autostradale, il più trafficato), Chiasso Centro (Ponte Chiasso, SS35), Chiasso-Strada (alternativa a Brogeda), Gaggiolo/Cantello-Stabio (SS344), Ponte Tresa (SS233), Bizzarone-Novazzano, Luino-Fornasette, Zenna-Dirinella (Lago Maggiore), Maslianico-Roggiana. Tutti sono aperti 24 ore su 24, e il traffico dei pendolari si concentra al mattino verso il Ticino e nel tardo pomeriggio verso l'Italia." } },
 { "@type": "Question", "name": "Qual è la fascia di 20 km per il nuovo accordo frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Il requisito riguarda il Comune di residenza fiscale incluso nell’elenco ufficiale concordato dai due Stati, non la distanza della singola casa dal confine. La residenza nella fascia non basta: servono attività in Ticino, Grigioni o Vallese e rientro in linea di principio quotidiano. La distinzione vecchi/nuovi dipende inoltre dall’attività qualificante nel periodo 31 dicembre 2018–17 luglio 2023. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { "@type": "Question", "name": "Quali valichi hanno meno coda al mattino?", "acceptedAnswer": { "@type": "Answer", "text": "Non c'è un valico sempre più veloce: dipende dal giorno e dall'ora. Nella pagina di ogni valico trovi l'ultima attesa misurata con la sua ora e, quando le misure bastano, l'attesa tipica al mattino: confronta due o tre valichi prima di partire. Zenna-Dirinella (Locarnese), Luino-Fornasette (Malcantone) e Bizzarone-Novazzano (Mendrisiotto) possono essere un'alternativa a Brogeda e a Chiasso Centro, se il percorso non si allunga troppo." } },
 { "@type": "Question", "name": "Come funzionano le addizionali IRPEF nei comuni di frontiera?", "acceptedAnswer": { "@type": "Answer", "text": "Ogni Comune delibera la propria addizionale IRPEF, di regola fino allo 0,8% (D.Lgs. 360/1998); alcuni non la applicano. Controlla l'aliquota del tuo Comune sul portale del Dipartimento delle Finanze. Su un imponibile di €50.000, una differenza di 0,8 punti vale €400 l'anno." } },
 { "@type": "Question", "name": "Le webcam dei valichi sono in diretta?", "acceptedAnswer": { "@type": "Answer", "text": "Sono immagini pubbliche aggiornate di continuo dal gestore della webcam, per esempio il Canton Ticino per Chiasso, Brogeda e Gaggiolo. Il ritmo lo decide il gestore: guarda l'ora stampata sull'immagine, quando c'è. Non tutti i valichi hanno una webcam: per gli altri trovi l'ultima attesa misurata sul traffico stradale, con l'ora della misura." } },
 { "@type": "Question", "name": "Dove trovo una mappa del confine Italia-Svizzera aggiornata 2027?", "acceptedAnswer": { "@type": "Answer", "text": `La mappa del confine Italia-Svizzera 2027 di frontaliereticino.ch è aggiornata ogni settimana: incorpora i 9 valichi autorizzati del Canton Ticino (Chiasso-Brogeda A2, Chiasso Centro, Chiasso Strada, Gaggiolo-Stabio, Ponte Tresa, Bizzarone-Novazzano, Luino-Fornasette, Zenna-Dirinella, Maslianico-Roggiana) con coordinate geografiche, ultima attesa misurata e webcam pubbliche dove disponibili. Copre anche i ${BORDER_MUNICIPALITY_COUNT} comuni italiani dell'elenco ufficiale, quelli con territorio in tutto o in parte entro 20 km dal confine: risiedere in uno di essi è uno dei requisiti per lo status di frontaliere fiscale secondo il Nuovo Accordo, in vigore dal 17 luglio 2023.` } },
 { "@type": "Question", "name": "Quali sono i valichi della mappa confine tra Lugano e l'Italia?", "acceptedAnswer": { "@type": "Answer", "text": "Tra Lugano (centro urbano principale del Ticino) e il confine italiano la mappa mostra 5 valichi principali ordinati per distanza: Ponte Tresa (15 km, Malcantone), Gaggiolo-Stabio (18 km, Mendrisiotto nord), Bizzarone-Novazzano (20 km, Mendrisiotto), Chiasso Strada/Chiasso Centro (25 km, Mendrisiotto sud), Brogeda A2 autostradale (27 km). Le distanze sono indicative: per il tempo di viaggio contano il traffico sull'A2 e l'attesa al valico in quel momento. Chiasso-Brogeda è il principale valico autostradale tra Ticino e Lombardia." } },
 { "@type": "Question", "name": "La mappa confine Svizzera-Italia mostra anche le dogane secondarie?", "acceptedAnswer": { "@type": "Answer", "text": "Sì. La nostra mappa confine Svizzera-Italia distingue i 4 valichi principali aperti 24/7 (Chiasso-Brogeda A2, Chiasso Strada, Gaggiolo, Ponte Tresa) dalle 5 dogane secondarie con orari ridotti (Bizzarone-Novazzano 06:00-23:00, Luino-Fornasette 06:00-21:00, Zenna-Dirinella 06:00-22:00, Maslianico-Roggiana 05:00-23:00, Chiasso Centro 05:00-01:00). Per ogni valico indichiamo orari, stato attuale (aperto/chiuso/coda), tipologia di merci ammesse e restrizioni (es. Pizzamiglio/Maslianico non ammette camion > 3,5 t). Dati ufficiali UDSC/BAZG aggiornati mensilmente." } }
 ],
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Mappa confine Svizzera-Italia 2027 — valichi, comuni entro 20 km e tempi di attesa",
 "url": `${BASE_URL}/guida-frontaliere/mappa-confine/`,
 "abstract": "La mappa confine Svizzera-Italia è lo strumento di riferimento per frontalieri: 9 valichi ticinesi, comuni italiani entro 20 km, addizionali IRPEF e ristorni fiscali in un unico colpo d'occhio.",
 "description": "Mappa interattiva dei valichi Ticino-Italia (Chiasso-Brogeda, Chiasso Centro, Gaggiolo, Ponte Tresa, Bizzarone, Luino, Zenna, Maslianico, Chiasso Strada) con tempi d'attesa, webcam, orari, e lista dei comuni di frontiera con le addizionali IRPEF 2026.",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "datePublished": "2026-01-01T00:00:00+01:00",
 "dateModified": "2026-12-23T00:00:00+01:00",
 "keywords": "mappa confine italia svizzera, valichi ticino, comuni frontalieri 20 km, addizionali irpef frontiera",
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "Place",
 "name": "Valico di Chiasso-Brogeda (A2)",
 "alternateName": ["Brogeda", "Chiasso Autostrada", "Brogeda Merci"],
 "description": "Principale valico autostradale A2 tra Como (Italia) e Ticino (Svizzera). Apertura 24h, dogana presente, copertura BAZG. Ultima attesa misurata nella pagina del valico.",
 "geo": { "@type": "GeoCoordinates", "latitude": 45.8409, "longitude": 9.0376 },
 "address": { "@type": "PostalAddress", "addressLocality": "Chiasso", "addressRegion": "TI", "postalCode": "6830", "addressCountry": "CH" },
 "openingHoursSpecification": { "@type": "OpeningHoursSpecification", "opens": "00:00", "closes": "23:59", "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"] },
 "url": `${BASE_URL}/traffico-dogane/chiasso-brogeda/oggi/`
 },
 {
 "@context": "https://schema.org",
 "@type": "Place",
 "name": "Valico di Chiasso Centro (Ponte Chiasso)",
 "alternateName": ["Ponte Chiasso", "Chiasso Strada"],
 "description": "Valico stradale SS35 Como-Chiasso, 24h con dogana. Ultima attesa misurata nella pagina del valico. Alternativa vicina: Brogeda, sull'autostrada.",
 "geo": { "@type": "GeoCoordinates", "latitude": 45.8326, "longitude": 9.0340 },
 "address": { "@type": "PostalAddress", "addressLocality": "Chiasso", "addressRegion": "TI", "postalCode": "6830", "addressCountry": "CH" },
 "openingHoursSpecification": { "@type": "OpeningHoursSpecification", "opens": "00:00", "closes": "23:59", "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"] },
 "url": `${BASE_URL}/traffico-dogane/chiasso-centro/oggi/`
 },
 {
 "@context": "https://schema.org",
 "@type": "Place",
 "name": "Valico di Gaggiolo (Cantello-Stabio)",
 "alternateName": ["Gaggiolo", "Stabio Confine", "Cantello-Stabio"],
 "description": "Valico stradale SS344 Varese-Mendrisio, 24h con dogana. Traffico alto, seconda via d'accesso più importante al Mendrisiotto. Ultima attesa misurata nella pagina del valico.",
 "geo": { "@type": "GeoCoordinates", "latitude": 45.8411, "longitude": 8.9134 },
 "address": { "@type": "PostalAddress", "addressLocality": "Stabio", "addressRegion": "TI", "postalCode": "6855", "addressCountry": "CH" },
 "openingHoursSpecification": { "@type": "OpeningHoursSpecification", "opens": "00:00", "closes": "23:59", "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"] },
 "url": `${BASE_URL}/traffico-dogane/gaggiolo/oggi/`
 },
 {
 "@context": "https://schema.org",
 "@type": "Place",
 "name": "Valico di Ponte Tresa",
 "alternateName": ["Ponte Tresa", "Lavena Ponte Tresa"],
 "description": "Valico stradale SS233 tra Lavena Ponte Tresa (Varese) e Ponte Tresa (Ticino), aperto 24h. Accesso a Luganese ovest e Malcantone. Ultima attesa misurata nella pagina del valico.",
 "geo": { "@type": "GeoCoordinates", "latitude": 45.9670, "longitude": 8.8589 },
 "address": { "@type": "PostalAddress", "addressLocality": "Ponte Tresa", "addressRegion": "TI", "postalCode": "6988", "addressCountry": "CH" },
 "openingHoursSpecification": { "@type": "OpeningHoursSpecification", "opens": "00:00", "closes": "23:59", "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"] },
 "url": `${BASE_URL}/traffico-dogane/ponte-tresa/oggi/`
 },
 {
 "@context": "https://schema.org",
 "@type": "Place",
 "name": "Valico di Chiasso-Strada",
 "alternateName": ["Chiasso Strada", "Strada Regina Brogeda"],
 "description": "Valico stradale parallelo all'autostrada Brogeda, 24h senza dogana permanente. Utile come alternativa quando Brogeda A2 è congestionato. Ultima attesa misurata nella pagina del valico.",
 "geo": { "@type": "GeoCoordinates", "latitude": 45.8361, "longitude": 9.0300 },
 "address": { "@type": "PostalAddress", "addressLocality": "Chiasso", "addressRegion": "TI", "postalCode": "6830", "addressCountry": "CH" },
 "openingHoursSpecification": { "@type": "OpeningHoursSpecification", "opens": "00:00", "closes": "23:59", "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"] },
 "url": `${BASE_URL}/traffico-dogane/chiasso-strada/oggi/`
 },
 {
 "@context": "https://schema.org",
 "@type": "Place",
 "name": "Valico di Bizzarone-Novazzano",
 "alternateName": ["Bizzarone", "Novazzano"],
 "description": "Valico stradale tra Bizzarone (Como) e Novazzano (Ticino), 24h. Alternativa locale a Brogeda per accedere al Mendrisiotto. Ultima attesa misurata nella pagina del valico.",
 "geo": { "@type": "GeoCoordinates", "latitude": 45.8523, "longitude": 8.9748 },
 "address": { "@type": "PostalAddress", "addressLocality": "Novazzano", "addressRegion": "TI", "postalCode": "6883", "addressCountry": "CH" },
 "openingHoursSpecification": { "@type": "OpeningHoursSpecification", "opens": "00:00", "closes": "23:59", "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"] },
 "url": `${BASE_URL}/traffico-dogane/bizzarone-novazzano/oggi/`
 },
 {
 "@context": "https://schema.org",
 "@type": "Place",
 "name": "Valico di Luino-Fornasette",
 "alternateName": ["Luino", "Fornasette"],
 "description": "Valico stradale tra Luino (Varese) e Fornasette (Malcantone), aperto 24h. Accesso al Luganese nord-ovest e Valle del Vedeggio. Ultima attesa misurata nella pagina del valico.",
 "geo": { "@type": "GeoCoordinates", "latitude": 45.9931, "longitude": 8.7878 },
 "address": { "@type": "PostalAddress", "addressLocality": "Fornasette", "addressRegion": "TI", "postalCode": "6989", "addressCountry": "CH" },
 "openingHoursSpecification": { "@type": "OpeningHoursSpecification", "opens": "00:00", "closes": "23:59", "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"] },
 "url": `${BASE_URL}/traffico-dogane/luino-fornasette/oggi/`
 },
 {
 "@context": "https://schema.org",
 "@type": "Place",
 "name": "Valico di Zenna-Dirinella",
 "alternateName": ["Zenna", "Dirinella"],
 "description": "Valico stradale sul Lago Maggiore tra Zenna (Varese) e Dirinella (Gambarogno), aperto 24h. Accesso al Locarnese da sud. Ultima attesa misurata nella pagina del valico.",
 "geo": { "@type": "GeoCoordinates", "latitude": 46.1040, "longitude": 8.7579 },
 "address": { "@type": "PostalAddress", "addressLocality": "Dirinella", "addressRegion": "TI", "postalCode": "6573", "addressCountry": "CH" },
 "openingHoursSpecification": { "@type": "OpeningHoursSpecification", "opens": "00:00", "closes": "23:59", "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"] },
 "url": `${BASE_URL}/traffico-dogane/zenna-dirinella/oggi/`
 }
 ]
 },

 morning: {
 title: 'Buongiorno Frontaliere | Frontaliere Ticino',
 description: 'Dashboard mattutino per frontalieri: meteo in tempo reale Lugano/Como, traffico ai valichi di frontiera, tasso di cambio CHF-EUR aggiornato e previsioni 3.',
 keywords: 'meteo frontaliere, traffico valichi mattino, cambio chf eur oggi, previsioni meteo lugano como, buongiorno frontaliere, tempo reale frontiera, dashboard pendolare',
 ogTitle: 'Buongiorno Frontaliere | Meteo + Traffico + Cambio',
 ogDescription: '☀️ Dashboard mattutino per frontalieri: meteo Lugano/Como, traffico valichi e cambio CHF-EUR in tempo reale.',
 canonicalPath: '/buongiorno-frontaliere/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Buongiorno Frontaliere - Dashboard Mattutino",
 "url": `${BASE_URL}/buongiorno-frontaliere/`,
 "description": "Dashboard mattutino per frontalieri con meteo, traffico valichi e tasso di cambio CHF-EUR in tempo reale",
 "applicationCategory": "UtilitiesApplication",
 "operatingSystem": "Web Browser",
 "offers": {
 "@type": "Offer",
 "price": "0",
 "priceCurrency": "CHF"
 },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Previsioni Meteo Lugano e Como per Frontalieri",
 "url": `${BASE_URL}/buongiorno-frontaliere/`,
 "description": "Previsioni meteo in tempo reale per Lugano (CH) e Como (IT): temperatura, umidità, vento, alba e tramonto",
 "inLanguage": "it",
 "about": [
 {
 "@type": "City",
 "name": "Lugano",
 "containedInPlace": { "@type": "Country", "name": "Switzerland" }
 },
 {
 "@type": "City",
 "name": "Como",
 "containedInPlace": { "@type": "Country", "name": "Italy" }
 }
 ],
 "mainEntity": {
 "@type": "ItemList",
 "name": "Servizi Dashboard Mattutino",
 "itemListElement": [
 {
 "@type": "ListItem",
 "position": 1,
 "name": "Meteo in tempo reale Lugano e Como",
 "description": "Temperatura, condizioni meteo, umidità, vento, alba e tramonto per entrambe le città"
 },
 {
 "@type": "ListItem",
 "position": 2,
 "name": "Traffico valichi di frontiera",
 "description": "Stato in tempo reale dei principali valichi doganali Italia-Svizzera con tempi di attesa"
 },
 {
 "@type": "ListItem",
 "position": 3,
 "name": "Tasso di cambio CHF-EUR",
 "description": "Tasso di cambio franco svizzero / euro aggiornato in tempo reale"
 }
 ]
 }
 }
 ]
 },

 carTransfer: {
 title: 'Importare Auto in Svizzera 2026: Dogana, Targhe e Costi',
 description: 'Importare un\'auto in Svizzera 2026: dogana BAZG, collaudo MFK, targhe, patente e RC. Passaggi e costi reali.',
 keywords: 'trasferire auto svizzera, immatricolare auto ticino, targhe svizzere, cambio patente svizzera, dogana veicolo, MFK collaudo, assicurazione auto svizzera, PRA radiazione',
 ogTitle: 'Importare Auto in Svizzera | Guida Completa',
 ogDescription: 'Come importare l\'auto in Svizzera: dogana, targhe, patente, assicurazione RC e costi.',
 canonicalPath: '/guida-frontaliere/trasferire-auto-svizzera/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "HowTo",
 "name": "Come trasferire l'auto dall'Italia alla Svizzera",
 "url": `${BASE_URL}/guida-frontaliere/trasferire-auto-svizzera/`,
 "description": "Guida passo-passo per importare e immatricolare un veicolo italiano in Svizzera",
 "totalTime": "PT30M",
 "step": [
 { "@type": "HowToStep", "name": "Assicurazione svizzera", "text": "Stipulare un'assicurazione RC con una compagnia svizzera" },
 { "@type": "HowToStep", "name": "Sdoganamento", "text": "Dichiarare il veicolo al primo passaggio del confine, a un ufficio doganale svizzero presidiato; come masserizia di trasloco si usa il modulo 18.44" },
 { "@type": "HowToStep", "name": "Collaudo MFK", "text": "Superare il controllo tecnico svizzero presso la Sezione della Circolazione" },
 { "@type": "HowToStep", "name": "Immatricolazione", "text": "Richiedere le targhe svizzere cantonali" },
 { "@type": "HowToStep", "name": "Cambio patente", "text": "Convertire la patente italiana in patente svizzera entro 12 mesi" }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Quanto costa sdoganare un'auto in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Dal 1° gennaio 2024 il dazio doganale svizzero sulle auto è zero, indipendentemente dall'origine. Nell'importazione ordinaria si applicano l'imposta sugli autoveicoli del 4% sul valore e l'IVA all'importazione dell'8.1%, calcolata includendo imposte, tasse e spese fino alla destinazione svizzera. Il rilascio della prova d'imposizione (mod. 13.20A) costa CHF 20. Non esiste un totale unico: valore accertato e costi accessori variano. Se trasferisci il domicilio in Svizzera, un'auto usata personalmente per almeno sei mesi prima del trasloco e che continui a usare dopo l'importazione può beneficiare della franchigia per masserizie di trasloco. Un veicolo utilizzato da meno di sei mesi non ne ha diritto; verifica requisiti e documenti con l'UDSC."
 }
 },
 {
 "@type": "Question",
 "name": "Un frontaliere con permesso G può guidare con la patente italiana in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì, il frontaliere con permesso G può guidare con la patente italiana in Svizzera senza limiti di tempo, purché mantenga la residenza in Italia. Solo chi trasferisce la residenza in Svizzera (permesso B) deve convertire la patente entro 12 mesi."
 }
 },
 {
 "@type": "Question",
 "name": "Posso guidare un'auto con targa italiana in Svizzera per andare al lavoro?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì, il frontaliere residente in Italia può usare l'auto con targa italiana per il tragitto casa-lavoro in Svizzera. Non è necessario sdoganare il veicolo. L'auto deve però avere assicurazione RC valida anche in Svizzera (carta verde)."
 }
 },
 {
 "@type": "Question",
 "name": "Cos'è il collaudo MFK e quanto costa?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "L'MFK (Motorfahrzeugkontrolle) è il controllo tecnico obbligatorio svizzero, equivalente alla revisione italiana: verifica freni, luci, emissioni, pneumatici e sicurezza. In Ticino la tassa d'esame per un'automobile è di CHF 80, più un supplemento da CHF 20 a 500 per i veicoli importati. Fonte: regolamento cantonale 760.510, stato agosto 2026."
 }
 },
 {
 "@type": "Question",
 "name": "Quanto costa l'assicurazione auto in Svizzera rispetto all'Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il premio della RC dipende da veicolo, età, cantone, sinistri e franchigia: non c'è una cifra valida per tutti, confronta più preventivi. Il bonus-malus italiano non passa in automatico: alcune compagnie tengono conto dell'attestato di rischio, chiedilo alla tua assicurazione italiana."
 }
 }
 ]
 }
 ]
 },

 residency: {
 title: 'Trasferirsi in Svizzera: Simulatore Costi vs Italia 2026',
 description: 'Simula il costo del cambio residenza tra Italia e Svizzera. Confronto affitto, spesa, assicurazione, costi una tantum e break-even point per frontalieri.',
 keywords: 'cambio residenza frontaliere, trasferimento italia svizzera costi, vivere in svizzera costi, traslocare ticino, permesso B svizzera costi, break-even residenza',
 ogTitle: 'Simulatore Cambio Residenza Italia ↔ Svizzera',
 ogDescription: '🏠 Simula costi e risparmi del cambio residenza tra Italia e Svizzera: affitti, spese, break-even point.',
 canonicalPath: '/calcola-stipendio/simula-cambio-residenza/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Simulatore Cambio Residenza Italia-Svizzera",
 "url": `${BASE_URL}/calcola-stipendio/simula-cambio-residenza/`,
 "description": "Simula il costo del cambio residenza tra Italia e Svizzera: confronto costi mensili, costi una tantum, break-even",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 }
 },

 salaryQuiz: {
 title: 'Quiz: Quanto Guadagneresti in Svizzera? | Stipendio 2026',
 description: 'Quiz interattivo per scoprire quanto guadagneresti come frontaliere in Svizzera: stima stipendio netto in base a professione, esperienza e settore. Gratis.',
 keywords: 'quiz stipendio svizzera, quanto guadagnerei in svizzera, stipendio frontaliere per professione, stima stipendio ticino, lavoro svizzera stipendio netto, quanto si guadagna in svizzera',
 ogTitle: 'Quiz Stipendio Svizzera | Quanto Guadagneresti?',
 ogDescription: '🎯 Quiz interattivo: scopri quanto guadagneresti come frontaliere in Svizzera in base alla tua professione e esperienza.',
 canonicalPath: '/calcola-stipendio/quanto-guadagneresti-in-svizzera/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Quiz Stipendio Frontaliere Svizzera",
 "url": `${BASE_URL}/calcola-stipendio/quanto-guadagneresti-in-svizzera/`,
 "description": "Quiz interattivo per stimare lo stipendio netto come frontaliere in Svizzera",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 }
 },

 payslip: {
 title: 'Calcolo Imposta alla Fonte 2026 | Busta Paga Frontaliere',
 description: 'Calcolatore imposta alla fonte 2026: busta paga frontaliere Svizzera con lordo, deduzioni AVS, AC, LPP e netto. Simulazione cedolino eTax per permesso G Ticino.',
 keywords: 'simulazione tasse nuovi frontalieri, busta paga svizzera, cedolino svizzera frontaliere, calcolo stipendio netto svizzera, deduzioni AVS AC LPP, imposta alla fonte calcolo, stipendio frontaliere dettaglio, calcolatore imposte alla fonte 2026, etax ticino, calcolo imposta fonte ticino, nuovo accordo frontalieri, calcolo tasse frontalieri oltre 20 km',
 ogTitle: 'Calcolatore Imposta alla Fonte 2026 | Busta Paga Frontaliere',
 ogDescription: '📄 Calcolo imposta alla fonte 2026: busta paga frontaliere Svizzera con deduzioni AVS, LPP e netto in dettaglio.',
 canonicalPath: '/calcola-stipendio/simula-busta-paga/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Simulatore Busta Paga Svizzera",
 "url": `${BASE_URL}/calcola-stipendio/simula-busta-paga/`,
 "description": "Simula la busta paga svizzera con deduzioni AVS, AC, LAA, LPP e imposta alla fonte per frontalieri",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "HowTo",
 "name": "Come simulare la busta paga del nuovo frontaliere Svizzera-Italia",
 "url": `${BASE_URL}/calcola-stipendio/simula-busta-paga/`,
 "description": "Guida passo-passo per simulare la busta paga del nuovo frontaliere Svizzera-Italia 2026 con imposta alla fonte Ticino, deduzioni AVS/LPP e confronto netto CH vs IT.",
 "totalTime": "PT3M",
 "step": [
 {
 "@type": "HowToStep",
 "position": 1,
 "name": "Inserisci lo stipendio lordo annuale in CHF",
 "text": "Digita lo stipendio lordo annuale in franchi svizzeri (CHF) così come appare sul contratto di lavoro. Il simulatore calcola automaticamente il lordo mensile dividendo per 13 (tredicesima inclusa)."
 },
 {
 "@type": "HowToStep",
 "position": 2,
 "name": "Indica età, stato civile e figli a carico",
 "text": "Seleziona età (determina l'aliquota LPP), stato civile e numero di figli a carico. Stato civile e figli decidono la tabella d'imposta, quindi l'aliquota."
 },
 {
 "@type": "HowToStep",
 "position": 3,
 "name": "Indica dove abiti",
 "text": "Indica se il tuo comune è nell'elenco ufficiale dei comuni di confine. Un nuovo frontaliere che abita in un comune dell'elenco e rientra di regola ogni giorno paga l'80% dell'imposta alla fonte ordinaria svizzera. La distanza da sola non decide l'aliquota."
 },
 {
 "@type": "HowToStep",
 "position": 4,
 "name": "Verifica le deduzioni sociali svizzere",
 "text": "Controlla il dettaglio delle trattenute obbligatorie: AVS/AI/IPG (5,3%), AD disoccupazione (1,1%), AINF infortuni non professionali, IJM malattia e LPP (2° pilastro, aliquota per fascia d'età 25-65 anni).",
 "url": `${BASE_URL}/guida-frontaliere/contributi-sociali/`
 },
 {
 "@type": "HowToStep",
 "position": 5,
 "name": "Visualizza la simulazione dell'imposta alla fonte",
 "text": "Consulta l'imposta alla fonte calcolata sulle tabelle ticinesi in vigore (R, S, T o U per i nuovi frontalieri), con la percentuale e l'importo mensile in CHF."
 },
 {
 "@type": "HowToStep",
 "position": 6,
 "name": "Confronta il netto CHF con il netto in euro in Italia",
 "text": "Confronta il netto svizzero con quello italiano considerando IRPEF e credito d'imposta: questa è la cifra che effettivamente resta al nuovo frontaliere nel 2026.",
 "url": `${BASE_URL}/`
 },
 {
 "@type": "HowToStep",
 "position": 7,
 "name": "Esporta il cedolino in PDF",
 "text": "Scarica il riepilogo della simulazione in PDF con tutte le trattenute AVS, AD, AINF, IJM, LPP e imposta alla fonte: utile per confrontarlo con la busta paga reale ricevuta dal datore di lavoro."
 }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Che cos'è l’accordo Italia-Svizzera del 2020 sui frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "È l’accordo fiscale Italia-Svizzera firmato nel 2020, entrato in vigore il 17 luglio 2023 e applicabile dal 1° gennaio 2024. Distingue i vecchi frontalieri qualificati dall’articolo 9, tassati solo in Svizzera sul salario interessato, dai nuovi frontalieri fiscali: per questi ultimi imposta svizzera all’80% dell’ordinaria e imposizione italiana con credito. La sola data di assunzione non determina lo status. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Quando si è considerati 'nuovo frontaliere'?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "È nuovo frontaliere fiscale chi soddisfa la definizione dell’accordo ma non rientra nell’articolo 9. Per lo status di vecchio conta l’attività fiscalmente qualificata in Ticino, Grigioni o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023, non la sola data di firma del contratto. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Come si calcola l'imposta alla fonte in Ticino nel 2026?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "L'imposta alla fonte in Ticino è applicata dal datore di lavoro secondo il barème cantonale: A (celibe/nubile senza figli), B (coniugato/a unico reddito), C (coniugato/a doppio reddito) e H (famiglia monoparentale). L'aliquota dipende dal reddito mensile lordo: nel 2026, senza figli e in tabella A, è del 3,8% con 3.000 franchi al mese, dell'8,4% con 5.000 e del 19,1% con 15.000. I figli riducono l'imposta in misura diversa secondo il salario e la tabella."
 }
 },
 {
 "@type": "Question",
 "name": "Cosa cambia se vivo oltre 20 km dal confine svizzero?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Risiedere fuori dai comuni dell’elenco dei 20 km esclude la definizione fiscale dell’accordo frontalieri, ma non il permesso G UE/AELS. La franchigia italiana di €10.000 ha condizioni proprie per lavoro dipendente continuativo ed esclusivo all’estero in zone di frontiera o Paesi limitrofi: non è esclusa dal solo superamento dei 20 km. https://documenti.camera.it/leg19/dossier/testi/FI0093.htm"
 }
 },
 {
 "@type": "Question",
 "name": "I contributi AVS e LPP sono deducibili in Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "La legge italiana 83/2023 (art. 5) rende deducibili i contributi di prepensionamento di categoria pagati in Svizzera. Per AVS e secondo pilastro non basta che siano trattenuti o deducibili in Svizzera: porta il certificato di salario (Lohnausweis) al CAF o al commercialista e chiedi come indicarli nella tua dichiarazione. I versamenti al pilastro 3a sono volontari e vanno valutati a parte."
 }
 },
 {
 "@type": "Question",
 "name": "Posso usare il simulatore anche se ho il Permesso B?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il simulatore di busta paga calcola le trattenute sociali (AVS, AD, AINF, IJM, LPP) e l'imposta alla fonte ticinese: sono le stesse voci presenti sul cedolino di un residente con permesso B che lavora in Ticino. Tuttavia, con permesso B non si applica il regime speciale del frontaliere (credito d'imposta italiano): il netto CHF è il tuo vero netto. Per un confronto fiscale G vs B usa il comparatore dedicato."
 }
 },
 {
 "@type": "Question",
 "name": "L'imposta alla fonte è definitiva o posso recuperare qualcosa con la TDR?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Non confondere la correzione di una trattenuta errata con una tassazione ordinaria che consenta ulteriori deduzioni. Chiedi al Cantone quale procedura si applica al tuo caso. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Il simulatore include la tredicesima e gli assegni familiari?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Lo stipendio lordo annuale inserito comprende già la tredicesima (si divide per 13 per il lordo mensile). Gli assegni familiari non sono inclusi: in Ticino, nel 2026, sono 215 franchi al mese per figlio e 268 per un figlio in formazione. Non pagano i contributi sociali, ma contano per l'imposta alla fonte."
 }
 }
 ]
 }
 ]
 },

 'permit-compare': {
 title: 'Permesso G o B nel 2026: netto a confronto in tre casi',
 description: 'Permesso G o B: netto 2026 a parità di lordo, in un comune dell’elenco o fuori. Confronto fiscale, con affitto e cassa malati da aggiungere.',
 keywords: 'permesso G vs B, confronto permesso frontaliere dimora, tasse permesso G, tasse permesso B svizzera, conviene trasferirsi svizzera, frontaliere vs residente',
 ogTitle: 'Confronto Permesso G vs B Costo Vita | Conviene Trasferirsi?',
 ogDescription: '⚖️ Confronto permesso G vs B costo vita: tasse, contributi e spese. Conviene vivere in Svizzera o pendolare?',
 canonicalPath: '/guida-frontaliere/confronta-permesso-g-vs-b/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Confronto Permesso G vs B",
 "url": `${BASE_URL}/guida-frontaliere/confronta-permesso-g-vs-b/`,
 "description": "Confronto fiscale tra permesso G (frontaliere) e permesso B (dimora): netto a parità di lordo",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web Browser",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Conviene di più il permesso G o il permesso B in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Non esiste una soglia di stipendio che renda G o B più conveniente per tutti. G e B descrivono situazioni di residenza diverse; il risultato dipende da reddito, regime fiscale applicabile, famiglia, alloggio, copertura sanitaria e spostamenti. Confronta i costi effettivi del tuo caso e verifica il trattamento fiscale con le autorità competenti."
 }
 },
 {
 "@type": "Question",
 "name": "Un frontaliere con permesso G paga le tasse in Italia e in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il permesso G da solo non determina il regime fiscale. I nuovi frontalieri che soddisfano l’accordo pagano l’80% dell’imposta alla fonte ordinaria svizzera e le imposte italiane con credito per quelle svizzere. Per i vecchi frontalieri qualificati dall’articolo 9, il salario interessato resta imponibile soltanto in Svizzera: il 2033 chiude la compensazione tra Stati, non questo trattamento. Altri redditi e obblighi dichiarativi vanno valutati separatamente. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Quanto si risparmia sull'affitto vivendo in Italia con permesso G?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Non è possibile indicare un risparmio generale senza confrontare alloggi equivalenti e disponibili nello stesso periodo. Canone, spese accessorie e trasporto variano per comune e quartiere. Usa annunci aggiornati per entrambe le località e considera tragitto e frequenza del pendolarismo; il confronto del costo della vita non sostituisce una verifica degli affitti correnti."
 }
 },
 {
 "@type": "Question",
 "name": "Posso passare da permesso G a permesso B e viceversa?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì. Per passare da G a B basta trasferire la residenza in Svizzera e richiedere il permesso B. Per il contrario, ci si cancella dal comune svizzero e si ripristina la residenza in Italia. Attenzione: il cambio ha conseguenze fiscali significative (anno di transizione tassato pro-rata)."
 }
 },
 {
 "@type": "Question",
 "name": "Il permesso B dà diritto alla pensione svizzera piena?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Entrambi i permessi (G e B) danno diritto ai contributi AVS e LPP. La differenza è che con il permesso B si possono versare contributi AVS facoltativi aggiuntivi e si ha accesso completo al sistema previdenziale svizzero. La pensione AVS piena richiede 44 anni di contributi indipendentemente dal tipo di permesso."
 }
 }
 ]
 }
 ]
 },

 firstDay: {
 title: 'Primo Giorno da Frontaliere 2026: Checklist Permesso G e AIRE',
 description: 'Primo giorno da frontaliere 2026: checklist passo passo con permesso G, conto bancario svizzero e assicurazione LAMal.',
 keywords: 'primo giorno frontaliere, checklist frontaliere, guida frontaliere passo passo, permesso G procedura, AIRE iscrizione, conto bancario svizzero, assicurazione LAMal',
 ogTitle: 'Primo Giorno da Frontaliere | Checklist Interattiva',
 ogDescription: '🚀 Checklist gamificata per il primo giorno da frontaliere: tutti i passaggi da seguire passo per passo.',
 canonicalPath: '/guida-frontaliere/primo-giorno-lavoro/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "HowTo",
 "name": "Primo Giorno da Frontaliere: Guida Completa",
 "url": `${BASE_URL}/guida-frontaliere/primo-giorno-lavoro/`,
 "description": "Checklist completa per il primo giorno da frontaliere: permesso G, AIRE, banca, assicurazione, trasporti",
 "totalTime": "P30D",
 "step": [
 {
 "@type": "HowToStep",
 "position": 1,
 "name": "Richiedere il Permesso G",
 "text": "Richiedi il permesso di lavoro G presso il Cantone Ticino. Servono contratto di lavoro e documento d'identità valido; in Ticino la copia va certificata dalla Gendarmeria. Per i cittadini UE/AELS non c'è più una zona di frontiera.",
 "url": `${BASE_URL}/guida-frontaliere/permessi-di-lavoro/`
 },
 {
 "@type": "HowToStep",
 "position": 2,
 "name": "Iscriversi all'AIRE",
 "text": "Se ti trasferisci in Svizzera, iscriviti all'AIRE (Anagrafe Italiani Residenti all'Estero) presso il consolato italiano competente entro 90 giorni."
 },
 {
 "@type": "HowToStep",
 "position": 3,
 "name": "Aprire un Conto Bancario Svizzero",
 "text": "Apri un conto corrente in Svizzera (per esempio PostFinance, Raiffeisen o UBS) per ricevere lo stipendio in CHF.",
 "url": `${BASE_URL}/compara-servizi/confronta-banche/`
 },
 {
 "@type": "HowToStep",
 "position": 4,
 "name": "Scegliere l'Assicurazione Sanitaria",
 "text": "Hai tre mesi dall'inizio del lavoro per chiedere al Cantone in cui lavori l'esenzione dalla LAMal e restare nel servizio sanitario italiano. Se scegli la LAMal, confronta i premi per chi abita in Italia.",
 "url": `${BASE_URL}/compara-servizi/confronta-casse-malati/`
 },
 {
 "@type": "HowToStep",
 "position": 5,
 "name": "Organizzare il Trasporto Quotidiano",
 "text": "Pianifica il tragitto casa-lavoro: auto, treno TILO, bus, o combinazione. Controlla i tempi ai valichi e calcola i costi di pendolarismo.",
 "url": `${BASE_URL}/guida-frontaliere/costo-auto-pendolare/`
 },
 {
 "@type": "HowToStep",
 "position": 6,
 "name": "Comprendere il Regime Fiscale",
 "text": "Tutti pagano l'imposta alla fonte in Svizzera. I nuovi frontalieri dichiarano lo stipendio anche in Italia, con 10.000 euro di franchigia e il credito per l'imposta svizzera. I vecchi frontalieri sono tassati solo in Svizzera.",
 "url": `${BASE_URL}/calcola-stipendio/`
 }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Quali documenti servono per il primo giorno di lavoro in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per il primo giorno servono: carta d'identità o passaporto valido, permesso G (o ricevuta della richiesta), contratto di lavoro firmato, coordinate bancarie svizzere (IBAN), attestato di assicurazione sanitaria (LAMal o SSN), e codice fiscale italiano."
 }
 },
 {
 "@type": "Question",
 "name": "Quanto tempo ci vuole per ottenere il permesso G?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per cittadini UE il permesso G viene rilasciato in 5-10 giorni lavorativi dalla richiesta del datore di lavoro. Si può iniziare a lavorare con la ricevuta della richiesta. Il permesso fisico (formato tessera) arriva per posta in 2-4 settimane."
 }
 },
 {
 "@type": "Question",
 "name": "Devo aprire un conto bancario svizzero per lo stipendio?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì, la maggior parte dei datori di lavoro svizzeri richiede un conto in Svizzera per l'accredito dello stipendio in CHF. Tra le banche usate dai frontalieri ci sono PostFinance, Raiffeisen e le banche cantonali. Le spese di tenuta conto per chi risiede all'estero cambiano da banca a banca: confrontale prima di aprirlo. Servono permesso G, contratto di lavoro e documento d'identità."
 }
 },
 {
 "@type": "Question",
 "name": "Meglio scegliere LAMal svizzera o SSN italiano come assicurazione?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il diritto di opzione dipende da cittadinanza e domicilio. Chi ne beneficia e sceglie il SSN deve chiedere formalmente l’esenzione alla competente autorità del Cantone di lavoro entro tre mesi dall’inizio del contratto; la sola iscrizione al SSN non basta. La scelta non si modifica liberamente: eventuali nuovi eventi vanno verificati con il Cantone. Durante un soggiorno temporaneo in Svizzera, chi ha diritto a usare la TEAM può ricevere cure medicalmente necessarie nel sistema pubblico, tenendo conto della natura delle cure e della durata del soggiorno, alle condizioni e ai costi previsti per gli assicurati locali. Non si tratta soltanto di emergenze e non è garantita la gratuità. La TEAM non copre viaggi effettuati per ricevere cure programmate, cure private o rimpatrio; le cure programmate e la copertura nel Paese di residenza seguono procedure distinte da verificare prima con ASL e assicuratore. L’ammissibilità dipende anche da affiliazione e cittadinanza: non basta presumere che ogni tessera sia utilizzabile in Svizzera. Gli assicurati LAMal domiciliati in Italia ricevono dalla cassa malati il modulo S1, da registrare presso l’istituzione sanitaria competente in Italia, per accedere alle prestazioni secondo le regole del Paese di domicilio. https://employment-social-affairs.ec.europa.eu/policies-and-activities/moving-working-europe/eu-social-security-coordination/european-health-insurance-card_en"
 }
 },
 {
 "@type": "Question",
 "name": "Il frontaliere deve iscriversi all'AIRE?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "No, il frontaliere con permesso G che mantiene la residenza in Italia non deve iscriversi all'AIRE. L'iscrizione è obbligatoria solo per chi trasferisce la residenza in Svizzera (permesso B). Il frontaliere rimane residente fiscale in Italia."
 }
 }
 ]
 }
 ]
 },

 forum: {
 title: 'Community Frontalieri | Domande e Risposte tra Frontalieri',
 description: 'Forum della community dei frontalieri: fai domande su tasse, permessi, assicurazioni, pensione, trasporti. Risposte da altri frontalieri con esperienza diretta.',
 keywords: 'forum frontalieri, domande frontaliere, community frontalieri, Q&A frontaliere, aiuto frontalieri Svizzera Italia',
 ogTitle: 'Community Frontalieri - Domande e Risposte',
 ogDescription: '💬 Fai domande e rispondi ad altri frontalieri su tasse, permessi, assicurazioni e molto altro.',
 canonicalPath: '/community/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Community Frontalieri",
 "url": `${BASE_URL}/community/`,
 "description": "Forum della community dei frontalieri: domande e risposte su tasse, permessi, assicurazioni",
 "inLanguage": "it",
 "about": {
 "@type": "Thing",
 "name": "Forum Frontalieri Svizzera-Italia"
 }
 }
 },

 dashboard: {
 title: 'Dashboard Personale | Profilo e Permesso del Frontaliere',
 description: 'Area personale del frontaliere: salva profilo e scadenza del permesso, stima il netto, segui candidature e offerte salvate, esporta i tuoi dati.',
 keywords: 'dashboard frontaliere, storico simulazioni, confronto simulazioni fiscali, report PDF frontaliere, salva simulazione frontaliere',
 ogTitle: 'Dashboard Personale Frontaliere',
 ogDescription: '📊 Profilo, scadenza del permesso, stima del netto, candidature e offerte salvate: la tua area personale da frontaliere.',
 canonicalPath: '/profilo/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Dashboard Personale Frontaliere",
 "url": `${BASE_URL}/profilo/`,
 "description": "Area personale del frontaliere: profilo, scadenza del permesso, stima del netto, candidature e offerte di lavoro salvate, esportazione dei dati",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 }
 },

 quiz: {
 title: 'Quiz Fiscale Frontalieri 2026 | Testa le Conoscenze',
 h1: 'Quiz fiscale frontalieri 2026 — tasse CH-IT con risposte spiegate',
 description: 'Quiz settimanale sulla fiscalità transfrontaliera Svizzera-Italia. Verifica le tue conoscenze su tasse, deduzioni, permessi e normative per frontalieri.',
 keywords: 'quiz frontalieri, test fiscale, quiz tasse svizzera, quiz permesso G, frontalieri ticino quiz, test conoscenze frontaliere',
 ogTitle: 'Quiz Fiscale Frontalieri | Testa le Tue Conoscenze',
 ogDescription: 'Quiz settimanale sulla fiscalità transfrontaliera! Verifica le tue conoscenze su tasse, deduzioni e permessi per frontalieri in Ticino.',
 canonicalPath: '/tasse-e-pensione/quiz-fiscale/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Quiz",
 "name": "Quiz Settimanale Frontalieri",
 "url": `${BASE_URL}/tasse-e-pensione/quiz-fiscale/`,
 "description": "Quiz interattivo settimanale sulla fiscalità e normative per lavoratori frontalieri Svizzera-Italia",
 "educationalLevel": "intermediate",
 "about": {
 "@type": "Thing",
 "name": "Fiscalità Frontalieri Svizzera-Italia"
 },
 "provider": {
 "@type": "Organization",
 "name": "Frontaliere Ticino"
 }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Come funziona il quiz fiscale settimanale per frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Ogni settimana il quiz seleziona 5 domande a scelta multipla da un pool su fiscalità svizzera e italiana, contributi AVS/LPP, assicurazione LAMal e permessi di lavoro G/B. Ogni risposta include una spiegazione dettagliata del meccanismo, così il quiz funziona sia da verifica che da strumento di apprendimento."
 }
 },
 {
 "@type": "Question",
 "name": "Qual è l'aliquota AVS a carico del lavoratore frontaliere in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "L'aliquota AVS (1° pilastro) a carico del lavoratore è del 5,3% dello stipendio lordo. Il datore di lavoro versa un importo identico, per un contributo complessivo del 10,6%."
 }
 },
 {
 "@type": "Question",
 "name": "Quanti pilastri ha il sistema previdenziale svizzero e cosa coprono?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il sistema svizzero si basa su 3 pilastri: AVS/AI (1° pilastro, previdenza statale obbligatoria), LPP (2° pilastro, previdenza professionale tramite il datore di lavoro) e il risparmio individuale volontario (3° pilastro, 3a/3b)."
 }
 },
 {
 "@type": "Question",
 "name": "I frontalieri possono scegliere tra LAMal svizzera e SSN italiano?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì: entro 3 mesi dall'inizio del rapporto di lavoro i frontalieri esercitano il diritto di opzione tra la LAMal svizzera e il Servizio Sanitario Nazionale italiano. La scelta non può essere modificata liberamente: il Cantone di lavoro verifica le condizioni per un nuovo esercizio."
 }
 },
 {
 "@type": "Question",
 "name": "Ogni quanto va rinnovato il permesso G per frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per cittadini UE/AELS con contratto indeterminato o superiore a un anno il permesso G dura normalmente cinque anni; per contratti più brevi la validità segue la durata. Verifica la scadenza e segui la procedura cantonale di rinnovo: il rapporto di lavoro in corso non elimina gli adempimenti richiesti. https://www.sem.admin.ch/sem/it/home/themen/aufenthalt/eu_efta/ausweis_g_eu_efta.html"
 }
 }
 ]
 }
 ]
 },

 taxCredit: {
 title: 'Credito d\'Imposta Frontalieri 2026: Calcolo Doppia Imposizione',
 description: 'Credito d\'imposta frontalieri 2026: calcola quanto recuperi dalle imposte italiane per evitare la doppia tassazione Svizzera-Italia. Simulatore gratuito.',
 keywords: 'credito imposta frontalieri, doppia imposizione svizzera italia, imposta alla fonte credito, IRPEF frontaliere, tasse frontaliere 2026',
 ogTitle: 'Credito d\'Imposta Doppia Imposizione | Frontaliere Ticino',
 ogDescription: 'Calcola il credito d\'imposta per evitare la doppia tassazione come frontaliere. Scopri quanto risparmi con il nostro calcolatore gratuito.',
 canonicalPath: '/tasse-e-pensione/credito-imposta/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Calcolatore Credito d'Imposta Frontalieri",
 "url": `${BASE_URL}/tasse-e-pensione/credito-imposta/`,
 "description": "Calcola il credito d'imposta per evitare la doppia tassazione Svizzera-Italia per lavoratori frontalieri",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Come funziona il credito d'imposta per frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "L'imposta pagata in Svizzera si scala dall'IRPEF con il credito d'imposta. Nel modello 730 il credito va nel quadro G, rigo G4; nel modello Redditi Persone fisiche va nel quadro CE. Il credito non può superare la quota di IRPEF relativa al reddito svizzero. Conserva il certificato di salario svizzero: prova l'imposta trattenuta."
 }
 },
 {
 "@type": "Question",
 "name": "Qual è la differenza tra credito d'imposta per vecchi e nuovi frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sul salario svizzero coperto dall’articolo 9, il vecchio frontaliere qualificato non deve IRPEF italiana e quindi non usa il credito per quel reddito. Ciò non elimina eventuali obblighi italiani per altri redditi o monitoraggio. Il nuovo frontaliere fiscale dichiara il reddito in Italia e può scomputare l’imposta svizzera nei limiti del credito spettante; l’80% riguarda l’imposta alla fonte ordinaria svizzera, non un limite generale al credito italiano. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "In quale quadro della dichiarazione si indica il credito d'imposta?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Dipende dal modello. Nel modello 730 il credito va nel quadro G, rigo G4; nel modello Redditi Persone fisiche va nel quadro CE. Chi sceglie l'imposta sostitutiva italiana pari al 25% di quella svizzera, possibile solo in alcuni comuni, compila invece il rigo M38. In Ticino chi sceglie questa opzione paga il 100% dell'imposta alla fonte, non l'80%: su 100 franchi di imposta ordinaria, 100 in Ticino e 25 in Italia."
 }
 },
 {
 "@type": "Question",
 "name": "Il credito d'imposta può superare l'IRPEF dovuta?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "No, il credito d'imposta non può eccedere la quota di IRPEF proporzionale al reddito estero. Se l'imposta svizzera è superiore alla quota IRPEF, la differenza non è rimborsabile ma può essere riportata nelle 8 dichiarazioni successive."
 }
 },
 {
 "@type": "Question",
 "name": "Devo convertire l'imposta svizzera da CHF a EUR?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì. L'imposta alla fonte si converte con lo stesso cambio dello stipendio a cui si riferisce: quello del giorno in cui lo hai ricevuto, o del giorno precedente più vicino. La media del mese vale solo se in quei giorni il cambio non è stato fissato. Fonte: istruzioni del 730/2026, https://www.agenziaentrate.gov.it/portale/documents/d/guest/730_-istruzioni_2026"
 }
 }
 ]
 }
 ]
 },

 jobboard: {
 title: 'Offerte di lavoro in Ticino | Aggiornate ogni giorno',
 description: 'Cerca offerte di lavoro in Ticino per frontalieri: filtra per città, settore e contratto, confronta le posizioni e candidati direttamente alle aziende.',
 keywords: 'offerte di lavoro ticino, lavoro ticino, offerte lavoro ticino, cerco lavoro ticino, lavoro in svizzera per italiani, posti vacanti ticino, offerte di lavoro frontalieri svizzera, lavoro frontaliere ticino 2026, impiego ticino, lavoro lugano, lavoro mendrisio, offerte lavoro ticino oggi, posti di lavoro ticino, lavoro ticino offerte, offerte di lavoro lugano, lavoro in ticino, offerte di lavoro ticino negli ultimi 3 giorni, lavoro ticino da ieri, lavoro ticino negli ultimi 3 giorni, case anziani ticino offerte di lavoro',
 ogTitle: 'Offerte di lavoro in Ticino | Aggiornate ogni giorno',
 ogDescription: 'Offerte di lavoro in Ticino per frontalieri: filtra per città, settore e contratto e candidati direttamente alle aziende.',
 canonicalPath: '/cerca-lavoro-ticino/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "CollectionPage",
 "name": "Offerte di Lavoro in Ticino",
 "url": `${BASE_URL}/cerca-lavoro-ticino/`,
 "description": "Bacheca lavoro con offerte aggiornate per frontalieri in Ticino. Posizioni in diversi settori: tecnologia, finanza, farmaceutica, sanit\u00e0, industria.",
 "abstract": "La bacheca raccoglie offerte di lavoro delle aziende ticinesi con un conteggio aggiornato degli annunci attivi nelle città principali (Lugano, Mendrisio, Bellinzona, Locarno, Chiasso) e nei settori chiave per frontalieri: farmaceutica, finanza, IT, sanità, logistica e industria.",
 "inLanguage": "it",
 "speakable": SPEAKABLE_SECTION,
 "about": {
 "@type": "Thing",
 "name": "Offerte di Lavoro Ticino"
 },
 "provider": {
 "@type": "Organization",
 "name": "Frontaliere Ticino",
 "url": BASE_URL
 },
 "mainEntity": {
 "@type": "ItemList",
 "name": "Offerte di Lavoro in Canton Ticino",
 "description": "Elenco aggiornato di offerte di lavoro in Canton Ticino per frontalieri italiani",
 "itemListOrder": "https://schema.org/ItemListOrderDescending",
 "itemListElement": [
 { "@type": "ListItem", "position": 1, "name": "Lavoro Lugano", "url": `${BASE_URL}/cerca-lavoro-ticino/ricerca-lugano/` },
 { "@type": "ListItem", "position": 2, "name": "Lavoro Mendrisio", "url": `${BASE_URL}/cerca-lavoro-ticino/ricerca-mendrisio/` },
 { "@type": "ListItem", "position": 3, "name": "Lavoro Bellinzona", "url": `${BASE_URL}/cerca-lavoro-ticino/ricerca-bellinzona/` },
 { "@type": "ListItem", "position": 4, "name": "Lavoro Locarno", "url": `${BASE_URL}/cerca-lavoro-ticino/ricerca-locarno/` },
 { "@type": "ListItem", "position": 5, "name": "Lavoro Chiasso", "url": `${BASE_URL}/cerca-lavoro-ticino/ricerca-chiasso/` }
 ]
 }
 },
 {
 "@context": "https://schema.org",
 "@type": "WebSite",
 "@id": `${BASE_URL}/cerca-lavoro-ticino/#website`,
 "name": "Offerte di Lavoro Ticino \u2014 Frontaliere Ticino",
 "url": `${BASE_URL}/cerca-lavoro-ticino/`,
 "potentialAction": {
 "@type": "SearchAction",
 "target": {
 "@type": "EntryPoint",
 "urlTemplate": `${BASE_URL}/cerca-lavoro-ticino?q={search_term_string}`
 },
 "query-input": "required name=search_term_string"
 }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Come trovare offerte di lavoro in Ticino per frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Su Frontaliere Ticino puoi consultare offerte aggiornate quotidianamente da oltre 100 aziende ticinesi. Filtra per settore (banche, tech, farmaceutica, sanità), località (Lugano, Mendrisio, Bellinzona) e tipo di contratto. Ogni offerta include stima salariale e link diretto per candidarti." } },
 { "@type": "Question", "name": "Quali sono i settori con più offerte di lavoro in Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "I settori con più offerte per frontalieri in Ticino sono: farmaceutica e life science, servizi finanziari e bancari, tecnologia e IT, sanità e ospedaliero, logistica e trasporti, industria e manifattura. Le aziende farmaceutiche nel Mendrisiotto offrono le posizioni meglio retribuite." } },
 { "@type": "Question", "name": "Serve il permesso G per lavorare in Ticino come frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "Il permesso G riguarda il lavoro in Svizzera con residenza principale all’estero e rientro almeno settimanale. La definizione fiscale dell’accordo è distinta: richiede un comune nella fascia di confine, attività nella regione prevista e rientro in linea di principio quotidiano. Il solo permesso non determina il regime fiscale. https://www4.ti.ch/di/spop/stranieri/richiesta-nuovo-g/" } },
 { "@type": "Question", "name": "Quanto guadagna un frontaliere in Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "La retribuzione dipende da professione, esperienza, contratto, percentuale d'impiego e luogo di lavoro. Confronta offerte o statistiche ufficiali per ruolo e anno omogenei; il simulatore stima il netto usando i dati personali." } },
 { "@type": "Question", "name": "Quante offerte di lavoro ci sono in Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "Il numero di offerte attive in Canton Ticino è indicato nella pagina e viene aggiornato dal catalogo degli annunci. Le posizioni coprono Lugano, Mendrisio, Bellinzona, Locarno e Chiasso, con annunci in tutti i settori principali: farmaceutica, finanza, IT, sanità, logistica e industria." } },
 { "@type": "Question", "name": "Quali sono le offerte di lavoro più richieste in Ticino nel 2026?", "acceptedAnswer": { "@type": "Answer", "text": "Nel 2026 i profili più richiesti in Ticino sono: sviluppatori software e specialisti IT, infermieri e operatori sociosanitari (OSS), tecnici di laboratorio farmaceutico, contabili e analisti finanziari, e ingegneri meccanici. Le posizioni nel settore pharma e life science offrono le retribuzioni più alte, seguite da finanza e tecnologia." } },
 { "@type": "Question", "name": "Come candidarsi per offerte di lavoro in Ticino come frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "Cerca tra le offerte filtrando per settore, località o tipo di contratto. Ogni annuncio include un link diretto alla candidatura ufficiale sul sito dell'azienda. Non serve creare un account: selezioni l'offerta, clicchi 'Candidati' e vieni reindirizzato alla pagina HR dell'azienda. Il tuo datore di lavoro avvierà la pratica per il permesso G." } },
 { "@type": "Question", "name": "Ci sono posti vacanti in Ticino per italiani?", "acceptedAnswer": { "@type": "Answer", "text": "Sì, in Ticino ci sono centinaia di posti vacanti accessibili a cittadini italiani grazie al permesso G per frontalieri. Settori con più offerte: farmaceutica (Mendrisiotto), finanza (Lugano), IT e sanità. Frontaliere Ticino pubblica quotidianamente i posti vacanti da oltre 100 aziende ticinesi con link diretto alla candidatura." } },
 { "@type": "Question", "name": "Dove cercare lavoro a Lugano?", "acceptedAnswer": { "@type": "Answer", "text": "Lugano è il polo economico del Ticino con la più alta concentrazione di offerte. I principali datori di lavoro a Lugano includono banche (BSI, BancaStato, EFG), società IT, studi legali e aziende di consulenza. Su Frontaliere Ticino puoi filtrare le offerte per località Lugano e candidarti direttamente sul sito aziendale." } },
 { "@type": "Question", "name": "Come trovare offerte di lavoro in Svizzera per italiani?", "acceptedAnswer": { "@type": "Answer", "text": "Il Canton Ticino è la destinazione principale per italiani che cercano lavoro in Svizzera, grazie alla lingua italiana e alla vicinanza geografica. Su Frontaliere Ticino trovi le offerte attive delle aziende ticinesi, con il conteggio aggiornato nella pagina. Puoi cercare per settore, località e tipo di contratto. Ogni annuncio include stipendio stimato e link diretto per candidarti." } }
 ],
 "speakable": SPEAKABLE_SECTION
 }
 ]
 },

 applicationConcierge: {
 title: 'Automatizza la ricerca di lavoro in Svizzera',
 h1: 'Automatizza la tua ricerca di lavoro in Svizzera',
 description: 'Automatizza la ricerca di lavoro in Svizzera: troviamo ruoli adatti e prepariamo candidature su misura. Può aumentare le probabilità di ottenere un colloquio.',
 keywords: 'automatizza ricerca lavoro Svizzera, automazione ricerca lavoro, candidature su misura, candidatura automatica, trovare lavoro in Svizzera, colloquio di lavoro',
 ogTitle: 'Automatizza la ricerca di lavoro in Svizzera',
 ogDescription: 'Troviamo ruoli adatti e prepariamo candidature su misura. Una candidatura mirata può aumentare le probabilità di ottenere un colloquio.',
 canonicalPath: '/automatizza-ricerca-lavoro-svizzera/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Service",
 "name": "Automatizzazione della ricerca di lavoro in Svizzera",
 "serviceType": "Servizio di candidatura assistita",
 "url": `${BASE_URL}/automatizza-ricerca-lavoro-svizzera/`,
 "description": "Per 30 giorni cerchiamo posizioni compatibili con il profilo e prepariamo candidature su misura. Una candidatura mirata può aumentare le probabilità di ottenere un colloquio, senza garantire risposte o assunzioni.",
 "provider": { "@type": "Organization", "name": "Frontaliere Ticino", "url": BASE_URL },
 "areaServed": { "@type": "Country", "name": "Switzerland" },
 "offers": { "@type": "Offer", "price": "39.99", "priceCurrency": "EUR", "url": `${BASE_URL}/automatizza-ricerca-lavoro-svizzera/` },
 "inLanguage": "it"
 }
 },

 applicationConciergeEn: {
 title: 'Automate Your Job Search in Switzerland | Frontaliere Ticino',
 h1: 'Automate your job search in Switzerland',
 description: 'Automate your job search in Switzerland: we find suitable roles and prepare tailored applications. This can improve your chances of reaching an interview.',
 keywords: 'automate job search Switzerland, automated job search, tailored applications, automatic job applications, find a job in Switzerland, job interview',
 ogTitle: 'Automate your job search in Switzerland',
 ogDescription: 'We find suitable roles and prepare tailored applications. A targeted application can improve your chances of reaching an interview.',
 canonicalPath: '/en/automate-job-search-switzerland/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Service",
 "name": "Automated job search in Switzerland",
 "serviceType": "Assisted job application service",
 "url": `${BASE_URL}/en/automate-job-search-switzerland/`,
 "description": "For 30 days we find positions that match your profile and prepare tailored applications. A targeted application can improve your chances of reaching an interview, without guaranteeing replies or hiring.",
 "provider": { "@type": "Organization", "name": "Frontaliere Ticino", "url": BASE_URL },
 "areaServed": { "@type": "Country", "name": "Switzerland" },
 "offers": { "@type": "Offer", "price": "39.99", "priceCurrency": "EUR", "url": `${BASE_URL}/en/automate-job-search-switzerland/` },
 "inLanguage": "en"
 }
 },

 applicationConciergeDe: {
 title: 'Automatisiere deine Jobsuche in der Schweiz',
 h1: 'Automatisiere deine Jobsuche in der Schweiz',
 description: 'Automatisiere deine Jobsuche in der Schweiz: Wir finden passende Jobs und erstellen gezielte Bewerbungen. Das kann die Chancen auf ein Vorstellungsgespräch erhöhen.',
 keywords: 'Jobsuche Schweiz automatisieren, automatisierte Jobsuche, Bewerbung nach Mass, automatische Bewerbung, Arbeit in der Schweiz finden, Vorstellungsgespräch',
 ogTitle: 'Automatisiere deine Jobsuche in der Schweiz',
 ogDescription: 'Wir finden passende Stellen und erstellen Bewerbungen nach Mass. Eine gezielte Bewerbung kann deine Chancen auf ein Vorstellungsgespräch verbessern.',
 canonicalPath: '/de/arbeitssuche-schweiz-automatisieren/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Service",
 "name": "Automatisierte Jobsuche in der Schweiz",
 "serviceType": "Unterstützung bei Bewerbungen",
 "url": `${BASE_URL}/de/arbeitssuche-schweiz-automatisieren/`,
 "description": "30 Tage lang finden wir passende Stellen und erstellen Bewerbungen nach Mass. Eine gezielte Bewerbung kann die Chancen auf ein Vorstellungsgespräch verbessern, ohne Antworten oder eine Anstellung zu garantieren.",
 "provider": { "@type": "Organization", "name": "Frontaliere Ticino", "url": BASE_URL },
 "areaServed": { "@type": "Country", "name": "Switzerland" },
 "offers": { "@type": "Offer", "price": "39.99", "priceCurrency": "EUR", "url": `${BASE_URL}/de/arbeitssuche-schweiz-automatisieren/` },
 "inLanguage": "de"
 }
 },

 applicationConciergeFr: {
 title: 'Automatisez votre recherche d’emploi en Suisse',
 h1: 'Automatisez votre recherche d’emploi en Suisse',
 description: 'Automatisez votre recherche d’emploi en Suisse : nous trouvons des postes adaptés et préparons des candidatures ciblées. Cela peut aider à obtenir un entretien.',
 keywords: 'automatiser recherche emploi Suisse, recherche emploi automatisée, candidature sur mesure, candidature automatique, trouver travail Suisse, entretien emploi',
 ogTitle: 'Automatisez votre recherche d’emploi en Suisse',
 ogDescription: 'Nous trouvons des postes adaptés et préparons des candidatures sur mesure. Une candidature ciblée peut augmenter vos chances d’obtenir un entretien.',
 canonicalPath: '/fr/automatiser-recherche-emploi-suisse/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Service",
 "name": "Recherche d’emploi automatisée en Suisse",
 "serviceType": "Service d’accompagnement aux candidatures",
 "url": `${BASE_URL}/fr/automatiser-recherche-emploi-suisse/`,
 "description": "Pendant 30 jours, nous trouvons des postes adaptés à votre profil et préparons des candidatures sur mesure. Une candidature ciblée peut augmenter vos chances d’obtenir un entretien, sans garantir de réponse ni d’embauche.",
 "provider": { "@type": "Organization", "name": "Frontaliere Ticino", "url": BASE_URL },
 "areaServed": { "@type": "Country", "name": "Switzerland" },
 "offers": { "@type": "Offer", "price": "39.99", "priceCurrency": "EUR", "url": `${BASE_URL}/fr/automatiser-recherche-emploi-suisse/` },
 "inLanguage": "fr"
 }
 },

 // «Incolla link»: no structured data on purpose. The page sells a service for postings of other sites, which
 // are never ours to describe as JobPosting. Title and description are the same strings the page sets at runtime
 // (jobBoard.pasteLink.seo* in the core locales), so the crawled head and the hydrated head agree.
 pasteLinkApplication: {
 title: 'Candidati con un link a un annuncio in Svizzera',
 h1: 'Candidati a un annuncio con un link',
 description: 'Incolla il link di un annuncio di lavoro in Svizzera: lo leggiamo, ti mostriamo i dati e, se vuoi, prepariamo la candidatura per 3,99 €.',
 keywords: 'candidarsi con un link, annuncio di lavoro Svizzera, candidatura assistita, candidatura da link',
 ogTitle: 'Candidati a un annuncio con un link',
 ogDescription: 'Incolla il link, controlla i dati dell’annuncio e fai preparare la candidatura per 3,99 €.',
 canonicalPath: '/candidati-con-un-link/',
 },

 pasteLinkApplicationEn: {
 title: 'Apply to a Swiss job with a link | Frontaliere Ticino',
 h1: 'Apply to a job with a link',
 description: 'Paste the link of a job posting in Switzerland: we read it, show you the details and, if you want, prepare the application for €3.99.',
 keywords: 'apply with a link, job posting Switzerland, assisted application, application from a link',
 ogTitle: 'Apply to a job with a link',
 ogDescription: 'Paste the link, check the posting details and have the application prepared for €3.99.',
 canonicalPath: '/en/apply-with-a-link/',
 },

 pasteLinkApplicationDe: {
 title: 'Mit einem Link auf eine Stelle in der Schweiz bewerben',
 h1: 'Mit einem Link bewerben',
 description: 'Füge den Link einer Stellenanzeige in der Schweiz ein: Wir lesen sie, zeigen dir die Daten und bereiten auf Wunsch die Bewerbung für 3,99 € vor.',
 keywords: 'mit Link bewerben, Stellenanzeige Schweiz, unterstützte Bewerbung, Bewerbung per Link',
 ogTitle: 'Mit einem Link bewerben',
 ogDescription: 'Link einfügen, Daten der Anzeige prüfen und die Bewerbung für 3,99 € vorbereiten lassen.',
 canonicalPath: '/de/mit-link-bewerben/',
 },

 pasteLinkApplicationFr: {
 title: 'Postuler avec un lien à une offre en Suisse',
 h1: 'Postuler avec un lien',
 description: 'Colle le lien d’une offre d’emploi en Suisse : nous la lisons, te montrons les données et, si tu veux, préparons la candidature pour 3,99 €.',
 keywords: 'postuler avec un lien, offre d’emploi Suisse, candidature assistée, candidature depuis un lien',
 ogTitle: 'Postuler avec un lien',
 ogDescription: 'Colle le lien, vérifie les données de l’offre et fais préparer la candidature pour 3,99 €.',
 canonicalPath: '/fr/postuler-avec-un-lien/',
 },

 // ─── Glossario SEO ──────────────────────────────────────────────────────,

 glossario: {
 title: 'Glossario frontaliere: 52 termini',
 h1: 'Glossario frontaliere Svizzera-Italia 2026 — 52 termini fiscali, previdenziali e sanitari spiegati',
 description: 'Glossario completo per frontalieri: 52 termini fiscali, previdenziali, assicurativi e legali spiegati in modo semplice. AVS, LPP, LAMal, imposta alla.',
 keywords: 'glossario frontaliere, termini fiscali svizzera, avs significato, lpp secondo pilastro, lamal frontaliere, imposta alla fonte spiegazione, irpef frontaliere, glossario lavoro svizzera',
 ogTitle: 'Glossario Frontaliere | 52 Termini Spiegati',
 ogDescription: 'Tutti i termini che un frontaliere deve conoscere: glossario completo con spiegazioni semplici di AVS, LPP, LAMal, imposta alla fonte, IRPEF e altro.',
 canonicalPath: '/glossario-frontaliere/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "DefinedTermSet",
 "name": "Glossario Frontaliere Svizzera-Italia",
 "url": `${BASE_URL}/glossario-frontaliere/`,
 "description": "Raccolta di 52 termini fiscali, previdenziali, assicurativi e legali per lavoratori frontalieri",
 "speakable": SPEAKABLE_SECTION
 }
 },

 dialetto: {
 title: 'Parole in Dialetto Ticinese | 64 Espressioni e Vocabolario',
 description: 'Parole in dialetto ticinese: 64 espressioni, vocabolario, proverbi e modi di dire. Saluti, cibo, lavoro e natura — il vocabolario essenziale per capire il Ticino.',
 keywords: 'parole in dialetto ticinese, dialetto ticinese, espressioni ticinesi, vocabolario ticinese, proverbi ticino, lingua ticinese frontalieri, bundi ciau, polenta ticinese, grotto ticino, dialetto lombardo svizzera, modi di dire ticinesi',
 ogTitle: 'Parole in Dialetto Ticinese | Espressioni e Vocabolario',
 ogDescription: 'Parole ed espressioni in dialetto ticinese: 64 vocaboli, saluti, proverbi e modi di dire. Il vocabolario del Ticino spiegato ai frontalieri.',
 canonicalPath: '/dialetto-ticinese/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "CollectionPage",
 "name": "Dialetto Ticinese — Espressioni e Proverbi",
 "url": `${BASE_URL}/dialetto-ticinese/`,
 "description": "Raccolta di 64 espressioni, proverbi e parole del dialetto ticinese per lavoratori frontalieri",
 "inLanguage": "it"
 }
 },

 faq: {
 title: 'Domande Frequenti Frontalieri | FAQ Tasse e Lavoro CH-IT',
 description: 'Le 30 domande più frequenti sui frontalieri Svizzera-Italia: tasse, permessi, assicurazione LAMal, pensione AVS/LPP, comuni entro 20 km e nuovo accordo fiscale.',
 keywords: 'domande frequenti frontalieri, faq frontaliere svizzera, tasse frontalieri domande, permesso g domande, lamal frontaliere faq, pensione frontaliere domande, nuovo accordo frontalieri faq',
 ogTitle: 'FAQ Frontalieri 2026 | 30 Domande e Risposte',
 ogDescription: 'Le 30 domande più frequenti sui frontalieri Svizzera-Italia: tasse, permessi, LAMal, pensione e nuovo accordo fiscale.',
 canonicalPath: '/domande-frequenti-frontalieri/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "name": "Domande Frequenti Frontalieri Svizzera-Italia",
 "url": `${BASE_URL}/domande-frequenti-frontalieri/`,
 "description": "Le 30 domande più frequenti su tasse, permessi, assicurazione e pensione per lavoratori frontalieri.",
 "inLanguage": "it",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Che differenza c'è tra permesso G e permesso B per un frontaliere?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il permesso G è per lavoratori che risiedono in un Paese UE/AELS e lavorano in Svizzera, tornando al domicilio almeno una volta a settimana. Il permesso B è per chi si trasferisce a vivere in Svizzera. Con il G si pagano le tasse tramite imposta alla fonte in Svizzera e si dichiara in Italia; con il B si è fiscalmente residenti in Svizzera."
 }
 },
 {
 "@type": "Question",
 "name": "Come funziona l’accordo fiscale Italia-Svizzera per i frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’aliquota ordinaria dell’imposta alla fonte; l’Italia tassa il reddito concedendo il credito per l’imposta svizzera. L’80% non è una ripartizione del gettito tra i due Paesi. I vecchi frontalieri che soddisfano l’articolo 9 mantengono la tassazione esclusiva svizzera sul salario interessato. Il regime non termina automaticamente nel 2033 o nel 2034: il 2033 è l’ultimo anno fiscale dei ristorni svizzeri all’Italia. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Devo pagare le tasse in Italia se lavoro in Svizzera come frontaliere?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì, se sei un nuovo frontaliere (dal 2024) devi dichiarare i redditi anche in Italia. Esiste una franchigia di 10.000 EUR: sotto questa soglia non paghi IRPEF aggiuntiva. Sopra, l'imposta italiana viene calcolata con credito per quanto già versato in Svizzera."
 }
 },
 {
 "@type": "Question",
 "name": "Cos'è la LAMal e come funziona per i frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per i residenti in Italia assicurati LAMal si applicano premi del Paese di domicilio, modello standard e franchigia ordinaria; HMO, Telmed e franchigie opzionali non sono disponibili. Il diritto di opzione dipende da cittadinanza e domicilio. Chi ne beneficia e sceglie il SSN deve chiedere formalmente l’esenzione alla competente autorità del Cantone di lavoro entro tre mesi dall’inizio del contratto; la sola iscrizione al SSN non basta. La scelta non si modifica liberamente: eventuali nuovi eventi vanno verificati con il Cantone. Gli assicurati LAMal domiciliati in Italia ricevono dalla cassa malati il modulo S1, da registrare presso l’istituzione sanitaria competente in Italia, per accedere alle prestazioni secondo le regole del Paese di domicilio. https://www.bag.admin.ch/it/cure-allestero-per-gli-assicurati-che-vivono-allestero"
 }
 },
 {
 "@type": "Question",
 "name": "Come si calcola la pensione di un frontaliere svizzero?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "La pensione si compone di tre pilastri: AVS (1° pilastro, pensione statale), LPP (2° pilastro, previdenza professionale) e Pilastro 3a (risparmio volontario con vantaggi fiscali). I contributi AVS e LPP vengono trattenuti in busta paga. Al pensionamento si può richiedere la rendita o il capitale del 2° pilastro."
 }
 }
 ]
 }
 },

 // ─── Sitemap navigational page ──────────────────────────────────────,

 sitemap: {
 title: 'Mappa del Sito | Frontaliere Ticino',
 description: 'Mappa del sito Frontaliere Ticino: tutti gli strumenti, calcolatori, guide e risorse per lavoratori frontalieri Svizzera-Italia organizzati per categoria.',
 keywords: 'mappa del sito frontaliere ticino, strumenti frontalieri svizzera, calcolatori frontaliere, guide frontaliere italia svizzera',
 ogTitle: 'Mappa del Sito | Frontaliere Ticino',
 ogDescription: 'Tutti gli strumenti e risorse per frontalieri Svizzera-Italia in un\'unica pagina.',
 canonicalPath: '/mappa-del-sito/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "CollectionPage",
 "name": "Mappa del Sito — Frontaliere Ticino",
 "url": `${BASE_URL}/mappa-del-sito/`,
 "description": "Indice completo di tutti gli strumenti, calcolatori, guide e risorse per lavoratori frontalieri Svizzera-Italia.",
 "inLanguage": "it",
 },
 },

 // ─── Contracts / CCNL Guide ──────────────────────────────────────,

 contracts: {
 title: 'Contratti Lavoro Svizzera — CCNL e CCL Ticino',
 description: 'Confronto completo dei contratti collettivi svizzeri e italiani per frontalieri: edilizia, metalmeccanica, commercio, ristorazione, sanità. Ore, ferie.',
 keywords: 'contratto lavoro svizzera, CCNL ticino, CCL svizzera, diritti lavoratore frontaliere, ore lavoro svizzera, ferie svizzera, tredicesima svizzera, contratti collettivi ticino, GAV tessin',
 ogTitle: 'Contratti Lavoro Svizzera — CCNL e CCL Ticino',
 ogDescription: 'Confronto completo dei contratti collettivi svizzeri e italiani: ore, ferie, tredicesima, preavviso per 5 settori chiave.',
 canonicalPath: '/contratti-lavoro-svizzera/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Confronto Contratti Collettivi Svizzera vs Italia",
 "url": `${BASE_URL}/contratti-lavoro-svizzera/`,
 "description": "Database interattivo dei contratti collettivi ticinesi (edilizia, metalmeccanica, commercio, ristorazione, sanità) con confronto CCNL italiano.",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "All",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 },

 // ─── TFR / Liquidazione Frontaliere Calculator ──────────────────────────,

 'tfr-calculator': {
 title: 'TFR e Liquidazione Frontaliere — Svizzera vs Italia',
 description: 'Calcolatore TFR per frontalieri: in Svizzera il TFR non esiste. Confronto 2° pilastro LPP vs TFR italiano su N anni. Simulazione contributi, rivalutazione, FAQ.',
 keywords: 'TFR frontaliere svizzera, liquidazione frontaliere, buonuscita frontaliere, 2 pilastro svizzera, LPP frontaliere, TFR italia vs svizzera, previdenza professionale frontaliere, cassa pensione frontaliere, trattamento fine rapporto svizzera',
 ogTitle: 'TFR e Liquidazione Frontaliere — Svizzera vs Italia',
 ogDescription: 'In Svizzera il TFR non esiste! Confronta il 2° pilastro (LPP) con il TFR italiano. Simulazione su N anni per frontalieri.',
 canonicalPath: '/tfr-liquidazione-frontaliere/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Calcolatore TFR vs LPP per Frontalieri",
 "url": `${BASE_URL}/tfr-liquidazione-frontaliere/`,
 "description": "Simulatore TFR italiano vs 2° pilastro svizzero (LPP/BVG) per lavoratori frontalieri. Confronto su N anni di contributi.",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "All",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Perdo il TFR lavorando in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "No, in Svizzera il TFR non esiste. Al suo posto c'è il 2° pilastro (LPP/BVG), un meccanismo di previdenza professionale obbligatorio."
 }
 },
 {
 "@type": "Question",
 "name": "Posso recuperare il 2° pilastro se torno in Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì. Lasciando definitivamente la Svizzera, si può richiedere la liquidazione della parte obbligatoria del 2° pilastro."
 }
 },
 {
 "@type": "Question",
 "name": "Il 2° pilastro svizzero è più conveniente del TFR italiano?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Dipende dallo stipendio, dall'età e dalla durata del rapporto. Per stipendi medio-alti e lunghe carriere in Svizzera, il 2° pilastro accumula importi superiori al TFR italiano."
 }
 }
 ]
 }
 ],
 },

 // ─── Permit Quiz (B vs G) ─────────────────────────────────────────────,

 'permit-quiz': {
 title: 'Quiz Permesso B o G — Quale Scegliere? | Frontaliere',
 description: 'Quiz interattivo per frontalieri: rispondi a 8 domande sulla tua situazione e scopri se è meglio il Permesso B (residenza) o G (frontaliere) per lavorare.',
 keywords: 'meglio permesso b o g, quiz permesso svizzera, permesso b o g frontaliere, scelta permesso svizzera, permesso b vantaggi, permesso g vantaggi, confronto permesso b g, permesso lavoro svizzera frontaliere',
 ogTitle: 'Quiz: Meglio Permesso B o G? Scoprilo in 2 Minuti',
 ogDescription: 'Rispondi a 8 domande e scopri quale permesso svizzero è più adatto alla tua situazione: Permesso B (residenza) o G (frontaliere).',
 canonicalPath: '/quiz-permesso-b-o-g/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Quiz Permesso B o G per Frontalieri",
 "url": `${BASE_URL}/quiz-permesso-b-o-g/`,
 "description": "Quiz interattivo per scegliere tra Permesso B (residenza) e Permesso G (frontaliere) in Svizzera. 8 domande personalizzate.",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "All",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Qual è la differenza tra Permesso B e Permesso G?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il Permesso B è per chi risiede in Svizzera, il Permesso G è per i frontalieri che vivono in Italia e lavorano in Svizzera tornando al domicilio almeno una volta a settimana."
 }
 },
 {
 "@type": "Question",
 "name": "Conviene di più il Permesso B o G per le tasse?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Dipende dallo stipendio, dalla situazione familiare e dal comune di residenza. Per stipendi alti, il Permesso B può offrire aliquote più basse grazie alla tassazione ordinaria."
 }
 }
 ]
 }
 ],
 },

 // ─── Frontaliere Readiness Wizard ─────────────────────────────────────,

 'frontaliere-wizard': {
 title: 'Sei pronto a diventare frontaliere? Test in 2 minuti',
 description: 'Test di prontezza per aspiranti frontalieri: 7 domande su confine, permesso G, lavoro, famiglia e lingua, poi un piano personalizzato con i passi da fare.',
 keywords: 'diventare frontaliere, come diventare frontaliere svizzera, test frontaliere, sei pronto frontaliere, piano frontaliere, iniziare a lavorare in svizzera, primi passi frontaliere, guida nuovo frontaliere',
 ogTitle: 'Sei Pronto a Diventare Frontaliere? Scoprilo in 2 Minuti',
 ogDescription: 'Rispondi a 7 domande e ricevi il tuo punteggio di prontezza + un piano personalizzato con i passi da fare per iniziare a lavorare in Svizzera.',
 canonicalPath: '/sei-pronto-a-diventare-frontaliere/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Sei Pronto a Diventare Frontaliere?",
 "url": `${BASE_URL}/sei-pronto-a-diventare-frontaliere/`,
 "description": "Wizard di qualificazione per aspiranti frontalieri: 7 domande, punteggio di prontezza e piano d'azione personalizzato con link a guide, comparatori e calcolatori.",
 "applicationCategory": "BusinessApplication",
 "operatingSystem": "All",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Come faccio a sapere se sono pronto a diventare frontaliere?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Rispondi alle 7 domande del wizard su distanza dal confine, permesso G, situazione lavorativa, famiglia, settore, lingua e preparazione finanziaria: otterrai un punteggio di prontezza e un piano personalizzato con i passi concreti da seguire."
 }
 },
 {
 "@type": "Question",
 "name": "Quali sono i primi passi per lavorare in Svizzera come frontaliere?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "In genere: verificare il tipo di permesso (B o G), trovare un lavoro in Svizzera, calcolare lo stipendio netto, aprire un conto in CHF, scegliere l'assicurazione malattia e organizzare il tragitto ai valichi di frontiera. Il wizard ordina questi passi in base alla tua situazione."
 }
 }
 ]
 }
 ],
 },

 // ─── Tredicesima / Quattordicesima Calculator ────────────────────────,

 'tredicesima': {
 title: 'Calcolo Tredicesima Frontaliere — Svizzera vs Italia',
 description: 'Calcolatore tredicesima e quattordicesima per frontalieri: calcola la tua mensilità extra con confronto 13° stipendio svizzero vs tredicesima italiana.',
 keywords: 'calcolo tredicesima frontaliere, tredicesima svizzera, 13 stipendio svizzera, quattordicesima frontaliere, mensilità extra frontaliere, 13esima svizzera frontaliere, tredicesima italia vs svizzera',
 ogTitle: 'Calcolatore Tredicesima e Quattordicesima per Frontalieri',
 ogDescription: 'Calcola la tua tredicesima e quattordicesima mensilità come frontaliere. Confronto 13° stipendio svizzero vs tredicesima italiana.',
 canonicalPath: '/calcolo-tredicesima-frontaliere/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Calcolatore Tredicesima per Frontalieri",
 "url": `${BASE_URL}/calcolo-tredicesima-frontaliere/`,
 "description": "Calcola tredicesima e quattordicesima mensilità per lavoratori frontalieri. Confronto 13° stipendio svizzero vs tredicesima italiana con pro-rata.",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "All",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "La tredicesima è obbligatoria per i frontalieri in Svizzera?", "acceptedAnswer": { "@type": "Answer", "text": "La tredicesima non è obbligatoria per legge in Svizzera, ma è ampiamente diffusa nei CCL (contratti collettivi di lavoro) e nei contratti individuali del Canton Ticino. Molti settori la prevedono contrattualmente: banche, assicurazioni, pubblica amministrazione e molte aziende del settore industriale. Verifica sempre il tuo contratto: se è prevista, viene versata tipicamente a dicembre insieme allo stipendio del mese o come mensilità separata." } },
 { "@type": "Question", "name": "Come si calcola la tredicesima del frontaliere assunto a metà anno?", "acceptedAnswer": { "@type": "Answer", "text": "La tredicesima si calcola in pro-rata sui mesi effettivamente lavorati nell'anno: salario mensile lordo diviso 12, moltiplicato per i mesi di servizio. Un frontaliere assunto il 1° giugno con CHF 6.000 lordi/mese riceverà 7/12 di una mensilità come tredicesima, cioè CHF 3.500 lordi. Anche la tredicesima è soggetta a imposta alla fonte, contributi AVS/AI/IPG (5,3%), AC (1,1%) e LPP se sopra la soglia contributiva LPP." } },
 { "@type": "Question", "name": "Esiste la quattordicesima per i frontalieri in Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "La quattordicesima è rara in Svizzera ma esiste in alcuni settori e aziende come bonus di produzione o come mensilità contrattuale. Più comune è il bonus a discrezione del datore di lavoro, legato ai risultati aziendali o individuali, che può equivalere a una mensilità supplementare. A differenza dell'Italia dove quattordicesima e premi sono più diffusi, in Svizzera i bonus sono volatili e non garantiti, quindi non vanno considerati reddito fisso nel calcolo della busta paga." } },
 { "@type": "Question", "name": "La tredicesima svizzera va dichiarata in Italia dal nuovo frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "Sì: la tredicesima è parte integrante del reddito da lavoro dipendente e va inclusa nel totale annuo dichiarato nel Modello Redditi PF (quadro RC). Per i nuovi frontalieri nel regime concorrente, rientra nel reddito imponibile IRPEF, al netto della franchigia di €10.000 e del credito d'imposta per le tasse pagate in Svizzera. Il Lohnausweis emesso dal datore di lavoro riporta già l'importo annuo complessivo inclusivo di tredicesima e bonus." } },
 ]
 }
 ],
 },

 // ─── Weekly Digest ───────────────────────────────────────────────────,

 'weekly-digest': {
 title: 'Digest Settimanale Frontaliere | Frontaliere Ticino',
 description: 'Ricevi ogni lunedì il digest settimanale per frontalieri: tasso di cambio CHF/EUR aggiornato, articoli selezionati, strumento della settimana e offerte di.',
 keywords: 'digest settimanale frontaliere, newsletter frontalieri, tasso cambio settimanale, news frontaliere ticino, offerte lavoro ticino, aggiornamenti frontalieri',
 ogTitle: 'Digest Settimanale per Frontalieri',
 ogDescription: 'Ogni lunedì: tasso CHF/EUR, articoli, strumento della settimana e offerte di lavoro in Ticino per frontalieri.',
 canonicalPath: '/digest-settimanale/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Digest Settimanale Frontaliere",
 "url": `${BASE_URL}/digest-settimanale/`,
 "description": "Digest settimanale con informazioni essenziali per lavoratori frontalieri: tasso di cambio, articoli, strumenti e offerte di lavoro.",
 "inLanguage": "it",
 }
 ],
 },

 // ─── Tool of the Week ────────────────────────────────────────────────,

 'tool-of-week': {
 title: 'Strumento della Settimana per Frontalieri',
 description: 'Scopri lo strumento della settimana: ogni settimana mettiamo in evidenza un calcolatore o comparatore diverso per frontalieri. Condividi sui social!',
 keywords: 'strumento settimana frontaliere, calcolatori frontalieri, comparatori frontalieri, tools frontaliere ticino, strumenti gratuiti frontalieri',
 ogTitle: 'Strumento della Settimana | Frontaliere Ticino',
 ogDescription: 'Ogni settimana uno strumento diverso in evidenza per frontalieri: calcolatori, comparatori e simulatori gratuiti.',
 canonicalPath: '/strumento-della-settimana/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Strumento della Settimana per Frontalieri",
 "url": `${BASE_URL}/strumento-della-settimana/`,
 "description": "Ogni settimana uno strumento diverso per frontalieri: calcolatori stipendio, comparatori assicurazione, simulatori pensione e altro.",
 "inLanguage": "it",
 }
 ],
 },

 // ─── Comparatori missing entries ──────────────────────────────────────────,

 'tax-return': {
 title: 'Dichiarazione Redditi Frontalieri 2026 | Italia e Svizzera',
 description: 'Dichiarazione redditi frontalieri 2026: Italia (730, Redditi PF, credito d\'imposta) e Svizzera (imposta alla fonte, rettifica, TDR). Guida con scadenze.',
 keywords: 'dichiarazione redditi frontaliere, 730 frontaliere, credito imposta svizzera, rigo G4 730, redditi svizzeri italia, modello unico frontaliere, scadenze fiscali frontaliere, imposta alla fonte, rettifica quellensteuer, TDR frontaliere',
 ogTitle: 'Dichiarazione Redditi Frontalieri 2026 | Italia e Svizzera',
 ogDescription: 'Dichiarazione redditi frontalieri 2026: guida Italia (730, rigo G4) e Svizzera (imposta alla fonte, correzione). Passo passo con scadenze.',
 canonicalPath: '/tasse-e-pensione/dichiarazione-redditi/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "HowTo",
 "name": "Compilare la Dichiarazione dei Redditi da Frontaliere",
 "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi/`,
 "description": "Guida passo passo alla dichiarazione dei redditi per lavoratori frontalieri Svizzera-Italia: documenti, deduzioni, scadenze e FAQ.",
 "totalTime": "PT2H",
 "estimatedCost": {
 "@type": "MonetaryAmount",
 "currency": "EUR",
 "value": "0"
 },
 "step": [
 {
 "@type": "HowToStep",
 "position": 1,
 "name": "Panoramica e regime fiscale",
 "text": "Verifica il regime in base all'accordo Italia-Svizzera del 2020 e ai requisiti transitori dell'articolo 9. La sola data di assunzione non basta. Per l'eventuale franchigia italiana di 10.000 € controlla i requisiti dell'articolo 4 della legge 83/2023.",
 "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi/`
 },
 {
 "@type": "HowToStep",
 "position": 2,
 "name": "Raccolta documenti",
 "text": "Raccogli tutti i documenti necessari: Lohnausweis (certificato di salario), attestato LPP, attestato pillar 3a, ricevute spese mediche, abbonamento trasporti, attestato assicurazione sanitaria, CU.",
 "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi/`
 },
 {
 "@type": "HowToStep",
 "position": 3,
 "name": "Calcolo deduzioni",
 "text": "Distingui la dichiarazione italiana dalla procedura svizzera. Verifica le deduzioni ammesse per il tuo status e i documenti richiesti; i frontalieri fiscali dell’accordo non accedono automaticamente alla TOU per dedurre il 3a.",
 "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi/`
 },
 {
 "@type": "HowToStep",
 "position": 4,
 "name": "Scadenze fiscali 2026",
 "text": "Le scadenze del 2026: Certificazione Unica entro il 16 marzo, precompilata online dal 30 aprile, modello 730 entro il 30 settembre, modello Redditi Persone fisiche entro il 2 novembre, secondo acconto IRPEF entro il 30 novembre.",
 "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi/`
 },
 {
 "@type": "HowToStep",
 "position": 5,
 "name": "Compilazione e invio",
 "text": "Nel modello 730 indica lo stipendio nel quadro C con il codice 4 e il credito per l'imposta svizzera nel rigo G4. Nel modello Redditi Persone fisiche usa i quadri RC e CE. Se la giacenza media dei conti svizzeri presso lo stesso intermediario supera 5.000 euro, compila anche il quadro RW (quadro W nel 730) per l'IVAFE.",
 "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi/`
 }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Devo dichiarare il reddito svizzero in Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Un nuovo frontaliere sì. Nel modello 730 indica lo stipendio svizzero per intero nel quadro C con il codice 4 e il credito per l'imposta svizzera nel quadro G, rigo G4. Nel modello Redditi Persone fisiche usa invece i quadri RC e CE. Un vecchio frontaliere non dichiara in Italia lo stipendio tassato solo in Svizzera, ma deve dichiarare gli altri redditi."
 }
 },
 {
 "@type": "Question",
 "name": "Posso usare il 730 o devo fare il Modello Redditi PF?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "La sola assenza di un sostituto d’imposta italiano non esclude il modello 730: esiste il 730 senza sostituto. La scelta fra 730 e Redditi PF dipende dai redditi da dichiarare e dai requisiti previsti dalle istruzioni dell’anno. Verifica la tua posizione e il trattamento del reddito svizzero prima di scegliere il modello. https://infoprecompilata.agenziaentrate.gov.it/portale/invia"
 }
 },
 {
 "@type": "Question",
 "name": "Come funziona il credito d'imposta per le tasse pagate in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "L'imposta alla fonte pagata in CH si detrae dall'IRPEF italiana, evitando la doppia imposizione."
 }
 },
 {
 "@type": "Question",
 "name": "Cos'è la franchigia di €10.000?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "La legge italiana prevede una franchigia di 10.000 € per redditi di lavoro dipendente qualificati, se ricorrono i requisiti dell'articolo 4 della legge 83/2023; non è un'esenzione automatica per chiunque sia assunto dopo il 2023."
 }
 },
 {
 "@type": "Question",
 "name": "Devo dichiarare il conto bancario svizzero?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Di regola no: chi lavora in modo continuativo in zona di frontiera non deve segnalare i conti e gli investimenti che ha nel Paese in cui lavora. Secondo le istruzioni dell'Agenzia delle Entrate, l'esonero vale solo se hai lavorato lì per la maggior parte dell'anno e se, entro sei mesi dalla fine del lavoro, non hai più quelle attività all'estero: altrimenti dichiari tutto l'anno. Per il conto dove ricevi lo stipendio, e solo per quelle somme, la legge lo estende al coniuge e ai familiari di primo grado del titolare, come genitori e figli, se sono cointestatari o hanno una procura o una delega. Il quadro RW (quadro W nel 730) serve comunque per l'IVAFE: 34,20 euro l'anno per conto, se la giacenza media presso lo stesso intermediario supera 5.000 euro. Fonti: D.L. 78/2010, art. 38, commi 13 e 13.1; istruzioni Redditi Persone fisiche 2026, quadro RW. Dal 2027 l'esonero sta nell'art. 60 del testo unico approvato con D.Lgs. 141/2026."
 }
 }
 ]
 }
 ]
 },

 'tax-return-italia': {
 title: 'Dichiarazione Redditi Italia Frontalieri | 730 e Redditi PF',
 description: 'Dichiarazione redditi Italia frontalieri 2026: Modello 730, Redditi PF, IRPEF con franchigia €10.000, credito d\'imposta nel rigo G4 o nel quadro CE.',
 keywords: 'dichiarazione redditi frontaliere italia, 730 frontaliere, redditi PF frontaliere, credito imposta svizzera, quadro CE, quadro RW, IRPEF frontaliere, franchigia 10000, scadenze fiscali italia 2026',
 ogTitle: 'Dichiarazione Redditi Italia Frontalieri | 730 e Redditi PF',
 ogDescription: 'Guida alla dichiarazione dei redditi in Italia per frontalieri: 730, Redditi PF, IRPEF, credito d\'imposta e scadenze 2026.',
 canonicalPath: '/tasse-e-pensione/dichiarazione-redditi-italia/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "HowTo",
 "name": "Compilare la Dichiarazione dei Redditi in Italia da Frontaliere",
 "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi-italia/`,
 "description": "Guida alla dichiarazione dei redditi italiana per frontalieri: documenti, deduzioni IRPEF, credito d'imposta e scadenze 2026.",
 "totalTime": "PT2H",
 "estimatedCost": { "@type": "MonetaryAmount", "currency": "EUR", "value": "0" },
 "step": [
 { "@type": "HowToStep", "position": 1, "name": "Verifica regime fiscale", "text": "Controlla il regime transitorio previsto dall'articolo 9 dell'accordo del 2020 e, separatamente, l'eventuale franchigia italiana di 10.000 € prevista dall'articolo 4 della legge 83/2023. La data di assunzione da sola non determina il regime.", "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi-italia/` },
 { "@type": "HowToStep", "position": 2, "name": "Raccogli documenti", "text": "Lohnausweis, CU, attestato LPP, ricevute spese mediche e trasporti.", "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi-italia/` },
 { "@type": "HowToStep", "position": 3, "name": "Calcola deduzioni", "text": "Verifica con le istruzioni del modello italiano quali contributi e spese sono deducibili o detraibili. Non trasferire nella dichiarazione italiana i limiti di deduzione svizzeri.", "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi-italia/` },
 { "@type": "HowToStep", "position": 4, "name": "Compila e invia", "text": "Nel modello 730 usa il quadro C e il rigo G4; nel modello Redditi Persone fisiche i quadri RC e CE. Se la giacenza media dei conti svizzeri presso lo stesso intermediario supera 5.000 euro, compila anche il quadro RW (quadro W nel 730) per l'IVAFE. Nel 2026 il 730 scadeva il 30 settembre, il modello Redditi il 2 novembre.", "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi-italia/` }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Il frontaliere deve fare il 730 o il Modello Redditi PF?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "La sola assenza di un sostituto d’imposta italiano non esclude il modello 730: esiste il 730 senza sostituto. La scelta fra 730 e Redditi PF dipende dai redditi da dichiarare e dai requisiti previsti dalle istruzioni dell’anno. Verifica la tua posizione e il trattamento del reddito svizzero prima di scegliere il modello. https://infoprecompilata.agenziaentrate.gov.it/portale/invia"
 }
 },
 {
 "@type": "Question",
 "name": "Cos'è la franchigia di €10.000 per i nuovi frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "L'articolo 4 della legge 83/2023 fissa a 10.000 € la soglia esclusa dall'imposizione per redditi di lavoro dipendente qualificati, se ricorrono i requisiti previsti; non è una franchigia determinata dalla sola data di assunzione. Fonte: https://documenti.camera.it/leg19/dossier/testi/FI0093.htm"
 }
 },
 {
 "@type": "Question",
 "name": "Come si compila il quadro RW per il conto svizzero?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Prima verifica se ti serve: di regola chi lavora in modo continuativo in zona di frontiera non deve segnalare il conto che ha nel Paese in cui lavora, e compila il quadro solo se deve pagare l'IVAFE. Per il conto svizzero si indicano, tra l'altro, il codice 1 (conti correnti), il codice Stato 071, la quota di possesso, la giacenza media dell'anno come valore finale e i giorni di possesso. L'IVAFE è di 34,20 euro l'anno per conto, in proporzione alla quota e ai giorni, se la giacenza media presso lo stesso intermediario supera 5.000 euro. Nel 730 si usa il quadro W. Fonte: istruzioni Redditi Persone fisiche 2026, https://www.agenziaentrate.gov.it/portale/documents/d/guest/pf2_istruzioni_2026"
 }
 },
 {
 "@type": "Question",
 "name": "Come funziona il credito d'imposta nel quadro CE?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il quadro CE serve a chi usa il modello Redditi Persone fisiche; nel modello 730 il credito per l'imposta svizzera va nel quadro G, rigo G4. Il credito riduce l'IRPEF, ma non può superare la quota di IRPEF relativa al reddito svizzero. La parte che non riesci a usare si può riportare nelle otto dichiarazioni successive."
 }
 },
 {
 "@type": "Question",
 "name": "Quale tasso di cambio uso per convertire lo stipendio CHF in EUR?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per dichiarare in Italia uno stipendio in franchi si usa il cambio del giorno in cui lo hai ricevuto, o del giorno precedente più vicino. Solo se in quei giorni il cambio non è stato fissato si usa la media del mese. Fonte: istruzioni del 730/2026, https://www.agenziaentrate.gov.it/portale/documents/d/guest/730_-istruzioni_2026"
 }
 }
 ]
 }
 ]
 },

 'tax-return-svizzera': {
 title: 'Imposta alla Fonte Svizzera 2026: Rettifiche e Procedure',
 description: 'Imposta alla fonte svizzera per frontalieri: distinguere errori di trattenuta, rettifiche e condizioni di accesso alla tassazione ordinaria.',
 keywords: 'dichiarazione fiscale svizzera frontaliere, imposta alla fonte ticino, TDR frontaliere, rettifica quellensteuer, deduzioni cantonali ticino, pillar 3a, LPP',
 ogTitle: 'Dichiarazione Fiscale Svizzera Frontalieri',
 ogDescription: 'Guida alle procedure fiscali svizzere: imposta alla fonte, rettifiche e distinzione dalla tassazione ordinaria ulteriore.',
 canonicalPath: '/tasse-e-pensione/dichiarazione-redditi-svizzera/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "HowTo",
 "name": "Dichiarazione Fiscale in Svizzera per Frontalieri",
 "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi-svizzera/`,
 "description": "Come verificare la trattenuta svizzera e individuare la procedura applicabile al proprio status fiscale.",
 "totalTime": "PT1H30M",
 "estimatedCost": { "@type": "MonetaryAmount", "currency": "CHF", "value": "0" },
 "step": [
 { "@type": "HowToStep", "position": 1, "name": "Verifica imposta alla fonte", "text": "Confronta la percentuale applicata dal datore di lavoro con le tabelle del Canton Ticino: A, B, C o H per i vecchi frontalieri, R, S, T o U per i nuovi.", "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi-svizzera/` },
 { "@type": "HowToStep", "position": 2, "name": "Verifica la procedura applicabile", "text": "Distingui una trattenuta errata dalla tassazione ordinaria ulteriore. La FAQ 5.3 AFC esclude la TOU per i frontalieri fiscali dell’accordo Italia–Svizzera.", "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi-svizzera/` },
 { "@type": "HowToStep", "position": 3, "name": "Deduzioni cantonali", "text": "Per le categorie fuori dall’accordo verifica con l’autorità fiscale l’eventuale accesso alla procedura ordinaria e alle deduzioni. Non presumere che il permesso G dia accesso alla TOU.", "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi-svizzera/` },
 { "@type": "HowToStep", "position": 4, "name": "Presenta la richiesta e attendi la decisione", "text": "Segui la procedura e i termini indicati dall’autorità cantonale per il tuo caso. La presentazione della domanda non garantisce un rimborso.", "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi-svizzera/` }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Cos'è la TDR per frontalieri svizzeri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Non confondere la correzione di una trattenuta errata con una tassazione ordinaria che consenta ulteriori deduzioni. Chiedi al Cantone quale procedura si applica al tuo caso. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Entro quando si presenta la TDR?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Verifica con l’autorità cantonale il termine della procedura effettivamente applicabile: una correzione della trattenuta non equivale a una richiesta di TOU. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Quali deduzioni posso richiedere con la TDR?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Non esiste un elenco di deduzioni aggiuntive applicabile a tutti i frontalieri. Occorre distinguere la dichiarazione italiana, il regime svizzero e la correzione di errori nella trattenuta. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Come viene calcolato il rimborso della rettifica?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "L'ufficio cantonale ricalcola l'imposta alla fonte con i dati corretti. Se chiedi di considerare i versamenti al pilastro 3a o i riscatti del secondo pilastro, l'aliquota si calcola su tutti i tuoi redditi, anche italiani: il risparmio non è garantito. Fonte: https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/richiesta-di-correzione-dellimposizione-alla-fonte"
 }
 },
 {
 "@type": "Question",
 "name": "Il frontaliere con permesso G deve fare la dichiarazione ordinaria in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il permesso G non determina da solo la procedura fiscale. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU; superare CHF 120.000 non comporta automaticamente questa procedura. Per categorie diverse verifica gli obblighi con l’autorità cantonale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 }
 ]
 }
 ]
 },

 nursery: {
 title: 'Asili Nido in Ticino per Frontalieri | Rette e Orari',
 description: 'Dieci asili nido ticinesi campione con fasce di retta, orari e liste d’attesa indicativi, e una stima del costo in base al tuo stipendio.',
 keywords: 'asili nido ticino, costi asilo svizzera, asili frontalieri, custodia bambini ticino, confronto asili nido ticino',
 ogTitle: 'Asili Nido in Ticino | Confronto per Frontalieri',
 ogDescription: '👶 Fasce di retta, orari e liste d’attesa indicativi di 10 asili nido ticinesi campione.',
 canonicalPath: '/vivere-in-ticino/confronta-asili-nido/',
 h1: 'Confronta asili nido in Ticino — rette, orari e liste d\'attesa',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Confronto Asili Nido in Ticino",
 "url": `${BASE_URL}/vivere-in-ticino/confronta-asili-nido/`,
 "description": "Confronto di un campione di asili nido del Canton Ticino per famiglie di frontalieri",
 "applicationCategory": "LifestyleApplication",
 "operatingSystem": "Web",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 },
 {
 "@context": "https://schema.org",
 "@type": "ItemList",
 "name": "Asili Nido nel Canton Ticino",
 "description": "Campione di asili nido nel Canton Ticino con fasce di retta indicative",
 "numberOfItems": 10,
 "itemListElement": [
 { "@type": "ListItem", "position": 1, "item": { "@type": "ChildCare", "name": "Nido Comunale Lugano", "address": { "@type": "PostalAddress", "addressLocality": "Lugano", "addressRegion": "Ticino", "addressCountry": "CH" }, "priceRange": "CHF 400-2200/mese" } },
 { "@type": "ListItem", "position": 2, "item": { "@type": "ChildCare", "name": "Nido Comunale Bellinzona", "address": { "@type": "PostalAddress", "addressLocality": "Bellinzona", "addressRegion": "Ticino", "addressCountry": "CH" }, "priceRange": "CHF 350-2000/mese" } },
 { "@type": "ListItem", "position": 3, "item": { "@type": "ChildCare", "name": "Nido Comunale Locarno", "address": { "@type": "PostalAddress", "addressLocality": "Locarno", "addressRegion": "Ticino", "addressCountry": "CH" }, "priceRange": "CHF 380-2100/mese" } },
 { "@type": "ListItem", "position": 4, "item": { "@type": "ChildCare", "name": "Nido Comunale Mendrisio", "address": { "@type": "PostalAddress", "addressLocality": "Mendrisio", "addressRegion": "Ticino", "addressCountry": "CH" }, "priceRange": "CHF 350-1900/mese" } },
 { "@type": "ListItem", "position": 5, "item": { "@type": "ChildCare", "name": "Nido Comunale Chiasso", "address": { "@type": "PostalAddress", "addressLocality": "Chiasso", "addressRegion": "Ticino", "addressCountry": "CH" }, "priceRange": "CHF 300-1800/mese" } },
 { "@type": "ListItem", "position": 6, "item": { "@type": "ChildCare", "name": "Asilo Nido Piccoli Passi", "address": { "@type": "PostalAddress", "addressLocality": "Lugano", "addressRegion": "Ticino", "addressCountry": "CH" }, "priceRange": "CHF 1800-2800/mese" } },
 { "@type": "ListItem", "position": 7, "item": { "@type": "ChildCare", "name": "Centro Infanzia Girotondo", "address": { "@type": "PostalAddress", "addressLocality": "Manno", "addressRegion": "Ticino", "addressCountry": "CH" }, "priceRange": "CHF 1600-2500/mese" } },
 { "@type": "ListItem", "position": 8, "item": { "@type": "ChildCare", "name": "Nido Aziendale USI/SUPSI", "address": { "@type": "PostalAddress", "addressLocality": "Lugano", "addressRegion": "Ticino", "addressCountry": "CH" }, "priceRange": "CHF 800-1800/mese" } },
 { "@type": "ListItem", "position": 9, "item": { "@type": "ChildCare", "name": "Micro-nido Il Sole", "address": { "@type": "PostalAddress", "addressLocality": "Bellinzona", "addressRegion": "Ticino", "addressCountry": "CH" }, "priceRange": "CHF 1500-2300/mese" } },
 { "@type": "ListItem", "position": 10, "item": { "@type": "ChildCare", "name": "Nido Familiare Le Stelle", "address": { "@type": "PostalAddress", "addressLocality": "Locarno", "addressRegion": "Ticino", "addressCountry": "CH" }, "priceRange": "CHF 1400-2200/mese" } }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Quanto costa un asilo nido in Ticino rispetto all'Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "In Ticino la retta dipende dalla struttura e dal reddito familiare; in Italia quella dei nidi comunali dipende dall'ISEE e dal Comune, quella dei privati dalla struttura. Non esiste una media attendibile valida per tutti: chiedi il tariffario ai nidi che ti interessano e confronta la retta mensile a parità di orario."
 }
 },
 {
 "@type": "Question",
 "name": "Le famiglie di frontalieri hanno diritto a sussidi in Ticino?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "I Comuni ticinesi applicano tariffe ridotte solo ai residenti in Svizzera. I figli di frontalieri residenti in Italia pagano normalmente la tariffa piena. Alcuni nidi aziendali (USI/SUPSI, ospedali, banche) e cooperative offrono posti riservati o convenzioni con sconti per dipendenti frontalieri: conviene sempre verificare con l'ufficio HR del datore di lavoro svizzero."
 }
 },
 {
 "@type": "Question",
 "name": "Posso detrarre fiscalmente le spese del nido in Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì. In Italia il frontaliere residente può detrarre le spese per asili nido pubblici o privati fino a un massimo di 632 euro per figlio (detrazione al 19%). Esiste inoltre il Bonus Asilo Nido INPS fino a 3'000 euro annui a seconda dell'ISEE. Le spese per un nido svizzero non sono detraibili in Italia, ma possono essere deducibili in Svizzera per i frontalieri soggetti a tassazione ordinaria (ex-Permesso B o nuovi frontalieri con redditi extra)."
 }
 },
 {
 "@type": "Question",
 "name": "Come si entra in un nido comunale ticinese?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "L'iscrizione va presentata direttamente al servizio infanzia del Comune (Lugano, Bellinzona, Locarno, Mendrisio, Chiasso): si compila la graduatoria, si documentano reddito e situazione lavorativa, si attende la conferma di posto. La priorità va ai residenti in Ticino; gli esterni vengono ammessi solo se restano posti liberi. Le liste d'attesa più lunghe sono a Lugano e Mendrisio, dove i tempi possono superare i 6-12 mesi."
 }
 },
 {
 "@type": "Question",
 "name": "Conviene mandare il bambino al nido in Italia o in Ticino?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Dipende dalla retta, dalla flessibilità e dai tempi di percorrenza. Il nido in Italia permette di lasciare il bambino vicino a casa e ai nonni, ma richiede un secondo spostamento al mattino; il nido aziendale in Ticino lo tiene vicino al posto di lavoro. Confronta le rette effettive, gli orari di apertura e il tempo di viaggio."
 }
 }
 ]
 }
 ]
 },

 bonus: {
 title: 'Calcolo Bonus e Tredicesima Frontalieri | Tassazione CH-IT',
 description: 'Calcola la tassazione del bonus e della tredicesima per frontalieri: come viene tassato in Svizzera e dichiarato in Italia. Simulazione con imposta alla.',
 keywords: 'bonus frontaliere, tredicesima frontaliere, tassazione bonus svizzera, gratifica frontaliere, bonus natale frontaliere, tasse bonus ticino',
 ogTitle: 'Calcolo Bonus e Tredicesima Frontalieri',
 ogDescription: '💰 Calcola la tassazione netta del bonus e della tredicesima per frontalieri Svizzera-Italia.',
 canonicalPath: '/calcola-stipendio/stima-bonus-frontaliere/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Calcolatore Bonus Frontalieri",
 "url": `${BASE_URL}/calcola-stipendio/stima-bonus-frontaliere/`,
 "description": "Calcola la tassazione di bonus e tredicesima per lavoratori frontalieri",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 }
 },

 renovation: {
 title: 'Bonus Ristrutturazione Casa | Detrazioni Frontalieri Italia',
 description: 'Guida ai bonus ristrutturazione casa per frontalieri residenti in Italia: superbonus, ecobonus, bonus mobili, bonus facciate. Calcola subito le detrazioni.',
 keywords: 'bonus ristrutturazione frontaliere, detrazioni casa frontaliere, superbonus frontaliere, ecobonus italia, bonus mobili, ristrutturazione casa italia',
 ogTitle: 'Bonus Ristrutturazione Casa per Frontalieri',
 ogDescription: '🏗️ Calcola le detrazioni per ristrutturazione casa disponibili per frontalieri residenti in Italia.',
 canonicalPath: '/compara-servizi/calcola-bonus-ristrutturazione/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Calcolatore Bonus Ristrutturazione",
 "url": `${BASE_URL}/compara-servizi/calcola-bonus-ristrutturazione/`,
 "description": "Calcola le detrazioni per ristrutturazione casa disponibili per frontalieri residenti in Italia",
 "applicationCategory": "FinanceApplication",
 "operatingSystem": "Web",
 "offers": { "@type": "Offer", "price": "0", "priceCurrency": "CHF" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 }
 },

 // ─── Stats sub-tabs ───────────────────────────────────────────────────────,

 salaryCompare: {
 title: 'Stipendi Frontalieri Svizzera | 60 Professioni × 15 Settori',
 description: 'Stipendio medio frontaliere Svizzera 2026: confronta 60 professioni in 15 settori con range min-max. IT, finanza, pharma, ingegneria, sanità. Lordi, netti.',
 keywords: 'stipendio medio svizzera per settore, stipendi ticino 2026, salario informatica svizzera, confronto stipendi frontaliere, stipendio svizzera italia, salario settore ticino, stipendio frontaliere 2026, range salariale svizzera, professioni svizzera stipendi, sondaggio stipendi frontalieri',
 ogTitle: 'Stipendi Frontalieri Svizzera | 60 Professioni × 15 Settori',
 ogDescription: 'Confronta stipendi di 60 professioni in 15 settori tra Svizzera e Italia. Range salariali, netti e parità potere d\'acquisto 2026.',
 canonicalPath: '/statistiche/confronta-stipendi/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Dataset",
 "name": "Confronto Stipendi Frontalieri Svizzera-Italia 2026",
 "url": `${BASE_URL}/statistiche/confronta-stipendi/`,
 "description": "Database salariale con 60 professioni in 15 settori: range min-mediano-max per livello junior, mid e senior. Dati Svizzera (CHF) e Italia (EUR) per lavoratori frontalieri.",
 "license": `${BASE_URL}/termini-di-servizio/#licenza-dati`,
 "isBasedOn": [{ "@type": "CreativeWork", "name": "Ufficio di statistica del Cantone Ticino (USTAT), struttura dei salari", "url": "https://www4.ti.ch/dfe/dr/ustat/" }, { "@type": "CreativeWork", "name": "Ufficio federale di statistica (UST/BFS)", "url": "https://www.bfs.admin.ch/bfs/en/home/statistics/work-income.html" }, { "@type": "CreativeWork", "name": "INPS", "url": "https://www.inps.it/" }, { "@type": "CreativeWork", "name": "ISTAT", "url": "https://www.istat.it/" }],
 "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" },
 "temporalCoverage": "2023/2026",
 "variableMeasured": [
 { "@type": "PropertyValue", "name": "Stipendio mediano", "value": "CHF per settore e livello" },
 { "@type": "PropertyValue", "name": "Settore economico", "value": "15 settori" },
 { "@type": "PropertyValue", "name": "Livello esperienza", "value": "Junior, Mid, Senior" },
 { "@type": "PropertyValue", "name": "Range salariale", "value": "Min-Mediano-Max in CHF e EUR" }
 ],
 "distribution": [{ "@type": "DataDownload", "encodingFormat": "text/html", "contentUrl": `${BASE_URL}/statistiche/confronta-stipendi/` }]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Quali sono gli stipendi medi in Ticino nel 2026?", "acceptedAnswer": { "@type": "Answer", "text": "La rilevazione più recente dell'Ufficio federale di statistica è del 2024: in Ticino la mediana lorda a tempo pieno è di CHF 5.708 al mese, tredicesima compresa per un dodicesimo (settore privato e pubblico). Per funzione va da CHF 5.254 senza funzione di quadro a CHF 9.132 per i quadri superiori e medi; per settore, tra quelli che seguiamo, da CHF 4.020 nell'elettronica, ottica e orologi a CHF 8.565 in banche e servizi finanziari." } },
 { "@type": "Question", "name": "Quanto guadagna un informatico frontaliere in Svizzera?", "acceptedAnswer": { "@type": "Answer", "text": "La rilevazione UST non pubblica una mediana per la sola professione di sviluppatore né per anni di esperienza. Per i servizi informatici in Ticino la mediana lorda 2024 a tempo pieno è di CHF 7.083 al mese, tredicesima compresa per un dodicesimo: comprende ruoli e livelli diversi." } },
 { "@type": "Question", "name": "Conviene fare il frontaliere dal punto di vista economico?", "acceptedAnswer": { "@type": "Answer", "text": "Nella maggior parte dei settori, il frontaliere guadagna dal 100% al 200% in più rispetto all'Italia, anche considerando i costi di trasporto. Con la PPP, il vantaggio si riduce al 30-80%." } },
 { "@type": "Question", "name": "Come vengono tassati gli stipendi dei frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Il permesso G non determina da solo il regime fiscale. I nuovi frontalieri che soddisfano la definizione dell'accordo pagano in Svizzera l'80% dell'aliquota ordinaria alla fonte e sono tassati in Italia con credito per l'imposta svizzera; gli altri casi seguono le regole pertinenti." } },
 { "@type": "Question", "name": "Quali settori pagano di più in Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "Nella rilevazione UST 2024, tra i settori che seguiamo le mediane lorde mensili a tempo pieno più alte in Ticino sono: banche e servizi finanziari CHF 8.565, istruzione CHF 8.368 (valore con affidabilità statistica limitata), assicurazioni CHF 7.582, amministrazione pubblica CHF 7.234 e servizi informatici CHF 7.083." } }
 ]
 }
 ]
 },

 livability: {
 title: 'Migliori Comuni di Frontiera 2026 | Classifica Qualità',
 description: 'Classifica dei migliori comuni italiani di frontiera dove vivere come frontaliere: qualità della vita, distanza dalla dogana, servizi, costi, trasporti e.',
 keywords: 'migliori comuni frontiera, comuni frontalieri classifica, vivere como varese, qualità vita frontaliere, comuni vicino svizzera, dove vivere frontaliere',
 ogTitle: 'Migliori Comuni di Frontiera | Classifica 2026',
 ogDescription: '🏡 Classifica dei migliori comuni italiani di frontiera: qualità della vita, distanza dogana e servizi.',
 canonicalPath: '/statistiche/migliori-comuni-frontiera/',
 h1: 'Migliori comuni di frontiera per frontalieri 2026 — classifica qualità e metodologia',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Dataset",
 "name": "Classifica Migliori Comuni di Frontiera 2026",
 "url": `${BASE_URL}/statistiche/migliori-comuni-frontiera/`,
 "description": "Classifica dei migliori comuni italiani di frontiera per qualità della vita, servizi e distanza dalla dogana",
 "license": `${BASE_URL}/termini-di-servizio/#licenza-dati`,
 "isBasedOn": [{ "@type": "CreativeWork", "name": "ISTAT", "url": "https://www.istat.it/" }, { "@type": "CreativeWork", "name": "Dipartimento delle finanze (MEF)", "url": "https://www.finanze.gov.it/" }],
 "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" },
 "temporalCoverage": "2024/2026",
 "variableMeasured": [
 { "@type": "PropertyValue", "name": "Qualità della vita", "value": "Indice composito per comune" },
 { "@type": "PropertyValue", "name": "Distanza dalla dogana", "value": "km dal valico più vicino" },
 { "@type": "PropertyValue", "name": "Costo della vita", "value": "Indice relativo affitti e servizi" },
 { "@type": "PropertyValue", "name": "Servizi disponibili", "value": "Scuole, trasporti, sanità" }
 ],
 "distribution": [{ "@type": "DataDownload", "encodingFormat": "text/html", "contentUrl": `${BASE_URL}/statistiche/migliori-comuni-frontiera/` }]
 }
 },

 jobsObservatory: {
 title: 'Osservatorio stipendi e lavori piu cercati in Ticino',
 description: 'Offerte attive in Ticino per ruolo, azienda e località. L’osservatorio distingue gli stipendi dichiarati negli annunci dalle stime del portale.',
 keywords: 'stipendi ticino, lavori piu cercati ticino, aziende che assumono ticino, offerte lavoro ticino oggi, osservatorio lavoro ticino, stipendi frontalieri ticino',
 ogTitle: 'Osservatorio stipendi e lavori in Ticino',
 ogDescription: 'Dati giornalieri su stipendi osservati negli annunci, ruoli piu pubblicati, aziende che assumono e localita piu attive nel mercato del lavoro ticinese.',
 canonicalPath: '/statistiche/osservatorio-stipendi-lavori-ticino/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Dataset",
 "name": "Osservatorio stipendi e lavori in Ticino",
 "url": `${BASE_URL}/statistiche/osservatorio-stipendi-lavori-ticino/`,
 "description": "Osservatorio giornaliero del job board Frontaliere Ticino con trend annunci, aziende attive, localita piu dinamiche e salary range osservati nelle offerte.",
 "license": "https://creativecommons.org/licenses/by/4.0/",
 "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" },
 "temporalCoverage": "2024/2026",
 "variableMeasured": [
 { "@type": "PropertyValue", "name": "Numero annunci attivi", "value": "Conteggio offerte per azienda e località" },
 { "@type": "PropertyValue", "name": "Range salariale", "value": "CHF lordi annui osservati negli annunci" },
 { "@type": "PropertyValue", "name": "Distribuzione settoriale", "value": "Ruoli più richiesti per settore" },
 { "@type": "PropertyValue", "name": "Tendenze località", "value": "Comuni più attivi per volume annunci" }
 ],
 "distribution": [{ "@type": "DataDownload", "encodingFormat": "application/json", "contentUrl": `${BASE_URL}/data/jobs-stats.json` }]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Come vengono calcolati i ruoli piu richiesti in Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "La pagina usa il volume di annunci attivi e pubblicati nel job board Frontaliere Ticino per mostrare ruoli, aziende e localita piu dinamici." } },
 { "@type": "Question", "name": "Gli stipendi mostrati sono netti o lordi?", "acceptedAnswer": { "@type": "Answer", "text": "Gli importi sono in CHF lordi annui. Gli stipendi dichiarati negli annunci sono distinti dalle stime del portale." } },
 { "@type": "Question", "name": "Con quale frequenza viene aggiornato l osservatorio?", "acceptedAnswer": { "@type": "Answer", "text": "L osservatorio viene aggiornato ogni giorno quando il job board viene rigenerato con i nuovi annunci, le rimozioni e gli aggiornamenti." } }
 ]
 }
 ]
 },

 trafficHistory: {
 title: 'Storico Traffico Dogane Svizzera-Italia | Dati e Tendenze',
 description: 'Attese ai valichi tra Svizzera e Italia per giorno della settimana e ora svizzera: medie delle misure, valico per valico, per scegliere quando partire.',
 keywords: 'storico traffico dogane, traffico valichi svizzera italia, storico code frontiera, tendenze traffico chiasso, traffico gaggiolo stabio, dati traffico frontaliere, orari migliori frontiera',
 ogTitle: 'Storico Traffico Dogane | Dati e Tendenze Frontiera CH-IT',
 ogDescription: '📈 Storico traffico ai valichi Svizzera-Italia: grafici, tendenze e confronto tra dogane per pianificare gli spostamenti.',
 canonicalPath: '/statistiche/storico-traffico-dogane/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Dataset",
 "name": "Storico Traffico Dogane Svizzera-Italia",
 "url": `${BASE_URL}/statistiche/storico-traffico-dogane/`,
 "description": "Attese medie misurate ai valichi di frontiera tra Svizzera e Italia, per giorno della settimana e ora svizzera",
 "license": `${BASE_URL}/termini-di-servizio/#licenza-dati`,
 "isBasedOn": [{ "@type": "CreativeWork", "name": "TomTom", "url": "https://www.tomtom.com/" }, { "@type": "CreativeWork", "name": "HERE", "url": "https://www.here.com/" }, { "@type": "CreativeWork", "name": "Mapbox", "url": "https://www.mapbox.com/" }],
 "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" },
 "temporalCoverage": "2026/2026",
 "variableMeasured": [
 { "@type": "PropertyValue", "name": "Attesa media", "value": "Minuti in più rispetto alla strada libera, per valico" },
 { "@type": "PropertyValue", "name": "Giorno e ora", "value": "Media per giorno della settimana e ora svizzera" }
 ],
 "distribution": [{ "@type": "DataDownload", "encodingFormat": "text/html", "contentUrl": `${BASE_URL}/statistiche/storico-traffico-dogane/` }]
 }
 },

 unemploymentStats: {
 title: 'Disoccupazione Svizzera — Tasso SECO | Frontaliere Ticino',
 description: 'Tasso di disoccupazione Svizzera SECO: trend mensile 10 anni, media annuale, minimo e massimo storico. Dati aggiornati mensilmente da arbeit.swiss per.',
 keywords: 'disoccupazione svizzera, tasso disoccupazione SECO, arbeitslosenquote schweiz, unemployment rate switzerland, mercato lavoro svizzero, frontalieri, arbeit.swiss',
 ogTitle: 'Disoccupazione Svizzera — Tasso SECO 10 Anni',
 ogDescription: 'Trend mensile della disoccupazione svizzera dal 2016: grafici interattivi, KPI e confronto annuale. Fonte SECO.',
 canonicalPath: '/statistiche/disoccupazione-svizzera/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Dataset",
 "name": "Tasso di Disoccupazione Svizzera",
 "url": `${BASE_URL}/statistiche/disoccupazione-svizzera/`,
 "description": "Serie storica mensile del tasso di disoccupazione registrata in Svizzera (SECO) dal 2016",
 "license": "https://www.arbeit.swiss/it/avvertenze-giuridiche",
 "creator": { "@type": "Organization", "name": "Segreteria di Stato dell'economia (SECO)", "url": "https://www.arbeit.swiss/" },
 "isBasedOn": { "@type": "CreativeWork", "name": "Statistiche del mercato del lavoro della SECO", "url": "https://www.seco.admin.ch" },
 "temporalCoverage": "2016/2026",
 "variableMeasured": [
 { "@type": "PropertyValue", "name": "Tasso di disoccupazione", "value": "Percentuale mensile registrata SECO" },
 { "@type": "PropertyValue", "name": "Media annuale", "value": "Tasso medio per anno solare" },
 { "@type": "PropertyValue", "name": "Minimo storico", "value": "Valore più basso nel periodo" },
 { "@type": "PropertyValue", "name": "Massimo storico", "value": "Valore più alto nel periodo" }
 ],
 "distribution": [{ "@type": "DataDownload", "encodingFormat": "application/json", "contentUrl": `${BASE_URL}/data/switzerland-unemployment-rate.json` }]
 }
 },

 mortgageComparison: {
 title: 'Confronto Mutui Italia vs Svizzera | Frontaliere Ticino',
 description: 'Simula e confronta mutuo italiano vs ipoteca svizzera: rata mensile, interessi totali, vantaggi fiscali. Include Tragbarkeit, equity 20%, detraibilità.',
 keywords: 'mutuo frontaliere, mutuo svizzera tasso, mutuo casa frontaliere italia svizzera, confronto mutui, ipoteca svizzera, Tragbarkeit, rata mutuo, tasso ipotecario, SARON, Euribor',
 ogTitle: 'Confronto Mutui Italia vs Svizzera — Simulatore',
 ogDescription: '🏠 Confronta rata mensile, interessi e detrazioni fiscali di un mutuo italiano vs ipoteca svizzera. Simulatore per frontalieri.',
 canonicalPath: '/statistiche/confronto-mutui/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Confronto Mutui Italia vs Svizzera",
 "url": `${BASE_URL}/statistiche/confronto-mutui/`,
 "description": "Pagina di confronto tra mutui italiani e ipoteche svizzere per frontalieri: rata mensile, interessi totali, vantaggi fiscali, Tragbarkeit",
 "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" }
 }
 },

 fuelPrices: {
 title: 'Prezzi Benzina Italia-Svizzera | Frontaliere Ticino',
 description: 'Confronto prezzi benzina tra comuni di confine italiani e stazioni svizzere vicine: dati ufficiali Italia, confronto IT-CH, ranking e risparmio stimato su.',
 keywords: 'prezzi benzina italia svizzera, dove conviene fare benzina ticino, prezzo benzina como svizzera, prezzo benzina varese ticino, carburanti confine, confronto benzina italia svizzera, mrprezzi confine',
 ogTitle: 'Prezzi Benzina Italia-Svizzera | Dove Conviene Oggi',
 ogDescription: 'Confronta i prezzi benzina nei comuni di confine italiani con le stazioni svizzere vicine e scopri dove conviene fare rifornimento oggi.',
 canonicalPath: '/statistiche/prezzi-benzina-confine/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Dataset",
 "name": "Prezzi benzina al confine Italia-Svizzera",
 "url": `${BASE_URL}/statistiche/prezzi-benzina-confine/`,
 "description": "Dataset comparativo dei prezzi benzina tra comuni di confine italiani e stazioni svizzere dell'area di frontiera.",
 "license": `${BASE_URL}/termini-di-servizio/#licenza-dati`,
 "isBasedOn": [{ "@type": "CreativeWork", "name": "MIMIT Open Data", "url": "https://www.mimit.gov.it/it/open-data" }, { "@type": "CreativeWork", "name": "TCS Benzinpreis", "url": "https://benzin.tcs.ch/" }],
 "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" },
 "temporalCoverage": "2024/2026",
 "variableMeasured": [
 { "@type": "PropertyValue", "name": "Prezzo benzina Italia", "value": "EUR/litro per comune di confine" },
 { "@type": "PropertyValue", "name": "Prezzo benzina Svizzera", "value": "CHF/litro stazioni vicine" },
 { "@type": "PropertyValue", "name": "Differenza prezzo", "value": "Risparmio percentuale IT vs CH" },
 { "@type": "PropertyValue", "name": "Ranking stazioni", "value": "Classifica per prezzo più conveniente" }
 ],
 "distribution": [{ "@type": "DataDownload", "encodingFormat": "application/json", "contentUrl": `${BASE_URL}/api/fuel-prices/` }]
 }
 },

 healthPremiums: {
 title: 'Premi Malattia per Comune | Confronto Cantonale Svizzera',
 description: 'Confronta i premi della cassa malati per comune svizzero: differenze cantonali, evoluzione storica e risparmio potenziale cambiando comune di residenza.',
 keywords: 'premi malattia svizzera comune, cassa malati confronto comune, premi LAMal 2025, differenze cantonali cassa malati, assicurazione malattia svizzera frontalieri, premi malattia ticino',
 ogTitle: 'Premi Malattia per Comune | Frontaliere Ticino',
 ogDescription: 'Scopri come variano i premi della cassa malati tra comuni svizzeri e quanto potresti risparmiare cambiando comune di residenza.',
 canonicalPath: '/statistiche/premi-malattia-comuni/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Dataset",
 "name": "Premi cassa malati per comune svizzero",
 "url": `${BASE_URL}/statistiche/premi-malattia-comuni/`,
 "description": "Dataset dei premi LAMal per comune e cantone svizzero, con evoluzione storica e confronto tra fasce d'età.",
 "license": "https://opendata.swiss/terms-of-use",
 "creator": { "@type": "Organization", "name": "Ufficio federale della sanità pubblica (UFSP)", "url": "https://www.priminfo.admin.ch/" },
 "temporalCoverage": "2024/2026",
 "variableMeasured": [
 { "@type": "PropertyValue", "name": "Premio mensile LAMal", "value": "CHF/mese per comune e fascia d'età" },
 { "@type": "PropertyValue", "name": "Differenza cantonale", "value": "Variazione premio tra cantoni" },
 { "@type": "PropertyValue", "name": "Evoluzione storica", "value": "Trend premi negli ultimi anni" },
 { "@type": "PropertyValue", "name": "Risparmio potenziale", "value": "Differenza cambiando comune di residenza" }
 ],
 "distribution": [{ "@type": "DataDownload", "encodingFormat": "application/json", "contentUrl": `${BASE_URL}/data/health-premiums.json` }]
 }
 ]
 },

 ristorni: {
 title: 'Ristorni Fiscali Frontalieri 2026: Importo e Novità',
 description: 'Ristorni dei frontalieri: il Ticino versa 50’221’177 franchi per l’anno fiscale 2025. Chi paga il 40%, chi lo riceve e l’intesa del 18 dicembre 2026.',
 keywords: 'ristorni fiscali frontalieri, compensi fiscali svizzera italia, ristorni comuni italiani, ristorni como varese, ristorni frontalieri importo',
 ogTitle: 'Ristorni Fiscali Frontalieri 2026: Importo e Novità',
 ogDescription: 'Il Ticino versa 50’221’177 franchi per l’anno fiscale 2025. Chi paga il 40%, chi lo riceve e l’intesa del 18 dicembre 2026.',
 canonicalPath: '/tasse-e-pensione/ristorni-fiscali/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Dataset",
 "name": "Ristorni fiscali del Cantone Ticino, anno fiscale 2025",
 "url": `${BASE_URL}/tasse-e-pensione/ristorni-fiscali/`,
 "description": "Importo dei ristorni che il Cantone Ticino versa per l'anno fiscale 2025, comunicato dalla Regione Lombardia il 18 dicembre 2026.",
 "license": `${BASE_URL}/termini-di-servizio/#licenza-dati`,
 "isBasedOn": [{ "@type": "CreativeWork", "name": "Regione Lombardia: intesa con il Ticino sui ristorni dei frontalieri", "url": "https://www.lombardianotizie.online/ristorni-frontalieri-lombardia-ticino/" }],
 "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" },
 "temporalCoverage": "2025/2025",
 "variableMeasured": [
 { "@type": "PropertyValue", "name": "Importo dei ristorni", "value": 50221177, "unitText": "CHF" }
 ],
 "distribution": [{ "@type": "DataDownload", "encodingFormat": "text/html", "contentUrl": `${BASE_URL}/tasse-e-pensione/ristorni-fiscali/` }]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Quanto versa il Ticino di ristorni?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "50'221'177 franchi per l'anno fiscale 2025. Il Cantone li aveva sospesi in via cautelativa e li versa dopo la lettera d'intenti firmata con la Regione Lombardia il 18 dicembre 2026."
 }
 },
 {
 "@type": "Question",
 "name": "Cosa sono i ristorni fiscali per frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "I ristorni fiscali sono la compensazione che i Cantoni Grigioni, Ticino e Vallese versano all'Italia, pari al 40% dell'imposta lorda dei frontalieri dell'art. 9, fino all'anno fiscale 2033. Le autorità italiane trasferiscono poi le somme ai Comuni."
 }
 },
 {
 "@type": "Question",
 "name": "Chi riceve i ristorni fiscali?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "I Cantoni Ticino, Grigioni e Vallese versano all'Italia il 40% dell'imposta dei vecchi frontalieri, fino all'anno fiscale 2033. Le autorità italiane trasferiscono poi le somme ai comuni di confine. Non è un rimborso per chi lavora."
 }
 },
 {
 "@type": "Question",
 "name": "Quanto vale un ristorno fiscale per comune?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "L'importo varia da comune a comune e dipende dall'imposta dei frontalieri dell'art. 9 e dalla ripartizione italiana. L'Accordo fissa la percentuale del 40%, non un importo per comune."
 }
 },
 {
 "@type": "Question",
 "name": "I ristorni continueranno con l’accordo fiscale Italia-Svizzera del 2020?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’aliquota ordinaria dell’imposta alla fonte; l’Italia tassa il reddito concedendo il credito per l’imposta svizzera. L’80% non è una ripartizione del gettito tra i due Paesi. I vecchi frontalieri che soddisfano l’articolo 9 mantengono la tassazione esclusiva svizzera sul salario interessato. Il regime non termina automaticamente nel 2033 o nel 2034: il 2033 è l’ultimo anno fiscale dei ristorni svizzeri all’Italia. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 }
 ]
 }
 ]
 },

 // ─── Standalone pages ─────────────────────────────────────────────────────,

 contact: {
 title: 'Contattaci | Frontaliere Ticino',
 description: 'Contatta il team di Frontaliere Ticino: segnalazioni, suggerimenti, collaborazioni. Rispondiamo a domande su tasse frontalieri, simulatore fiscale e strumenti.',
 keywords: 'contatti frontaliere, assistenza frontaliere, contattaci frontaliere, supporto simulatore fiscale, segnalazione frontaliere',
 ogTitle: 'Contattaci | Frontaliere Ticino',
 ogDescription: '✉️ Contatta il team di Frontaliere Ticino per domande, suggerimenti o collaborazioni.',
 canonicalPath: '/contattaci/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "ContactPage",
 "name": "Contatti Frontaliere Ticino",
 "url": `${BASE_URL}/contattaci/`,
 "description": "Pagina contatti per il servizio Frontaliere Ticino"
 }
 },

 'for-employers': {
 title: 'Pubblica offerte di lavoro per frontalieri',
 description: 'Raggiungi i frontalieri che cercano lavoro in Ticino: pubblica un’offerta con pagina SEO dedicata, presenza su Google for Jobs e promozione newsletter.',
 keywords: 'pubblicare offerte lavoro ticino, assumere frontalieri, annunci lavoro ticino, recruiting frontalieri, pubblica offerta ticino',
 ogTitle: 'Pubblica offerte di lavoro per frontalieri',
 ogDescription: 'Raggiungi i candidati Italia–Ticino con un annuncio gratuito o sponsorizzato.',
 h1: 'Raggiungi i frontalieri che cercano lavoro in Ticino',
 canonicalPath: '/per-le-aziende/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Service",
 "name": "Pubblicazione offerte di lavoro per frontalieri",
 "url": `${BASE_URL}/per-le-aziende/`,
 "description": "Servizio per pubblicare offerte di lavoro e raggiungere candidati frontalieri tra Italia e Ticino.",
 "provider": { "@type": "Organization", "name": "Frontaliere Ticino", "url": `${BASE_URL}/` },
 "areaServed": "CH-TI"
 }
 },

 'for-employers-en': {
 title: 'Post jobs for cross-border workers | Frontaliere Ticino',
 description: 'Reach cross-border workers looking for jobs in Ticino: publish a listing with a dedicated SEO page, Google for Jobs presence and newsletter promotion.',
 keywords: 'post jobs Ticino, hire cross-border workers, Ticino job ads, cross-border recruitment',
 ogTitle: 'Post jobs for cross-border workers',
 ogDescription: 'Reach Italy–Ticino candidates with a free or sponsored job listing.',
 h1: 'Reach the cross-border workers looking for jobs in Ticino',
 canonicalPath: '/en/for-employers/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Service",
 "name": "Job advertising for cross-border workers",
 "url": `${BASE_URL}/en/for-employers/`,
 "description": "A service for publishing job listings and reaching cross-border candidates between Italy and Ticino.",
 "provider": { "@type": "Organization", "name": "Frontaliere Ticino", "url": `${BASE_URL}/en/` },
 "areaServed": "CH-TI"
 }
 },

 'for-employers-de': {
 title: 'Stellen für Grenzgänger ausschreiben | Frontaliere Ticino',
 description: 'Erreichen Sie Grenzgänger auf Jobsuche im Tessin: Schalten Sie eine Anzeige mit eigener SEO-Seite, Google-for-Jobs-Präsenz und Newsletter-Promotion.',
 keywords: 'Stellen ausschreiben Tessin, Grenzgänger einstellen, Stellenanzeigen Tessin, Recruiting Grenzgänger',
 ogTitle: 'Stellen für Grenzgänger ausschreiben',
 ogDescription: 'Erreichen Sie Kandidaten zwischen Italien und dem Tessin mit einer kostenlosen oder gesponserten Anzeige.',
 h1: 'Erreichen Sie die Grenzgänger, die im Tessin Arbeit suchen',
 canonicalPath: '/de/fuer-unternehmen/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Service",
 "name": "Stellenanzeigen für Grenzgänger",
 "url": `${BASE_URL}/de/fuer-unternehmen/`,
 "description": "Service zum Veröffentlichen von Stellenanzeigen für Grenzgänger zwischen Italien und dem Tessin.",
 "provider": { "@type": "Organization", "name": "Frontaliere Ticino", "url": `${BASE_URL}/de/` },
 "areaServed": "CH-TI"
 }
 },

 'for-employers-fr': {
 title: 'Publiez des offres pour les frontaliers | Frontaliere Ticino',
 description: 'Touchez les frontaliers à la recherche d’un emploi au Tessin : publiez une annonce avec page SEO dédiée, présence Google for Jobs et promotion newsletter.',
 keywords: 'publier offre emploi Tessin, recruter frontaliers, annonces emploi Tessin, recrutement frontalier',
 ogTitle: 'Publiez des offres pour les frontaliers',
 ogDescription: 'Touchez les candidats Italie–Tessin avec une annonce gratuite ou sponsorisée.',
 h1: 'Touchez les frontaliers à la recherche d’un emploi au Tessin',
 canonicalPath: '/fr/pour-les-entreprises/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Service",
 "name": "Publication d’offres pour les frontaliers",
 "url": `${BASE_URL}/fr/pour-les-entreprises/`,
 "description": "Service pour publier des offres d’emploi et toucher les candidats frontaliers entre l’Italie et le Tessin.",
 "provider": { "@type": "Organization", "name": "Frontaliere Ticino", "url": `${BASE_URL}/fr/` },
 "areaServed": "CH-TI"
 }
 },

 consulting: {
 title: 'Consulenza Fiscale Frontalieri | Tasse CH-IT 2026',
 description: 'Consulenza fiscale per frontalieri: ottimizzazione tasse Svizzera-Italia, dichiarazione redditi, scelta regime fiscale accordo fiscale Italia-Svizzera del 2020.',
 keywords: 'consulenza fiscale frontalieri, consulenza frontaliere, consulente fiscale frontaliere, ottimizzazione fiscale svizzera italia, dichiarazione redditi frontaliere, consulenza fiscale frontalieri svizzera',
 ogTitle: 'Consulenza Fiscale per Frontalieri Svizzera',
 ogDescription: '🎯 Consulenza fiscale per frontalieri Svizzera-Italia: temi su tasse, dichiarazione dei redditi e pianificazione. Prenota una sessione informativa.',
 canonicalPath: '/consulenza/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "Service",
 "name": "Consulenza Fiscale Frontalieri",
 "url": `${BASE_URL}/consulenza/`,
 "description": "Servizio informativo e sessioni di confronto su temi fiscali per lavoratori frontalieri Svizzera-Italia",
 "serviceType": "Consulenza Fiscale"
 }
 },

 partners: {
 title: 'Servizi Partner | Professionisti per Frontalieri',
 description: 'Servizi partner selezionati per frontalieri: commercialisti, consulenti fiscali, assicuratori, agenzie immobiliari, servizi bancari specializzati per.',
 keywords: 'servizi frontalieri, commercialista frontaliere, consulente frontaliere, assicurazione frontaliere, partner frontalieri',
 ogTitle: 'Servizi Partner per Frontalieri',
 ogDescription: '🤝 Professionisti selezionati per frontalieri: commercialisti, assicuratori, consulenti fiscali e servizi bancari.',
 canonicalPath: '/servizi-partner/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "CollectionPage",
 "name": "Servizi Partner per Frontalieri",
 "url": `${BASE_URL}/servizi-partner/`,
 "description": "Raccolta di servizi professionali selezionati per lavoratori frontalieri",
 "inLanguage": "it"
 }
 },

 gamification: {
 title: 'Gamification | Livelli e Obiettivi Frontalieri',
 description: 'Sistema di gamification per frontalieri: guadagna punti XP esplorando il simulatore fiscale, completa obiettivi, sblocca livelli. Impara divertendoti sulle.',
 keywords: 'gamification frontaliere, obiettivi frontaliere, livelli frontaliere, punti XP frontaliere, impara tasse giocando',
 ogTitle: 'Gamification | Livelli e Obiettivi',
 ogDescription: '🏆 Guadagna XP e sblocca livelli esplorando gli strumenti per frontalieri!',
 canonicalPath: '/gamificazione/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Gamification Frontaliere",
 "url": `${BASE_URL}/gamificazione/`,
 "description": "Sistema di gamification con livelli, obiettivi e punti XP per frontalieri",
 "inLanguage": "it"
 }
 },

 privacy: {
 title: 'Informativa Privacy Frontalieri 2026 | Frontaliere Ticino',
 description: 'Informativa sulla privacy di Frontaliere Ticino: trattamento dati personali, cookie, analytics, diritti degli utenti. Conforme GDPR e LPD svizzera.',
 keywords: 'privacy frontaliere, GDPR frontaliere, cookie policy, trattamento dati personali, informativa privacy',
 ogTitle: 'Informativa Privacy Frontalieri 2026 | Frontaliere Ticino',
 ogDescription: '🔒 Informativa sulla privacy: come trattiamo i tuoi dati. Conforme GDPR e LPD.',
 canonicalPath: '/privacy/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Informativa Privacy",
 "url": `${BASE_URL}/privacy/`,
 "description": "Informativa sulla privacy di Frontaliere Ticino",
 "inLanguage": "it"
 }
 },

 terms: {
 title: 'Termini di Servizio | Frontaliere Ticino',
 description: 'Termini e condizioni di utilizzo di Frontaliere Ticino: disclaimer, responsabilità, proprietà intellettuale e regole di utilizzo.',
 keywords: 'termini di servizio frontaliere, condizioni uso, disclaimer frontaliere ticino, termini e condizioni',
 ogTitle: 'Termini di Servizio | Frontaliere Ticino',
 ogDescription: 'Termini e condizioni di utilizzo della piattaforma Frontaliere Ticino.',
 canonicalPath: '/termini-di-servizio/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Termini di Servizio",
 "url": `${BASE_URL}/termini-di-servizio/`,
 "description": "Termini e condizioni di utilizzo di Frontaliere Ticino",
 "inLanguage": "it"
 }
 },

 'email-confirmed': {
 title: 'Benvenuto Frontaliere! | Frontaliere Ticino',
 description: 'Iscrizione confermata! Sei ufficialmente un frontaliere informato. Scopri i nostri strumenti: calcola stipendio, cerca lavoro in Ticino e leggi le guide.',
 keywords: 'benvenuto frontaliere, iscrizione newsletter, conferma email frontaliere, strumenti frontalieri, calcola stipendio svizzera',
 ogTitle: 'Benvenuto, Frontaliere! | Frontaliere Ticino',
 ogDescription: '🎉 La tua email è confermata! Esplora stipendio netto, offerte di lavoro in Ticino e guide pratiche per frontalieri.',
 canonicalPath: '/benvenuto-frontaliere/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Benvenuto Frontaliere",
 "url": "https://frontaliereticino.ch/benvenuto-frontaliere/",
 "description": "Pagina di benvenuto per i nuovi iscritti alla newsletter di Frontaliere Ticino",
 "inLanguage": "it"
 }
 },

 'data-deletion': {
 title: 'Eliminazione Dati | Frontaliere Ticino',
 description: 'Richiedi l\'eliminazione dei tuoi dati personali dal servizio Frontaliere Ticino. Procedura conforme al GDPR e alla LPD svizzera.',
 keywords: 'eliminazione dati, cancellazione dati personali, GDPR diritto oblio, richiesta eliminazione, cancella account frontaliere',
 ogTitle: 'Eliminazione Dati | Frontaliere Ticino',
 ogDescription: '🗑️ Richiedi l\'eliminazione dei tuoi dati personali. Procedura conforme GDPR.',
 canonicalPath: '/eliminazione-dati/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Eliminazione Dati Personali",
 "url": `${BASE_URL}/eliminazione-dati/`,
 "description": "Procedura per richiedere l'eliminazione dei dati personali",
 "inLanguage": "it"
 }
 },

 'api-status': {
 title: 'Stato API | Frontaliere Ticino',
 description: 'Stato in tempo reale dei servizi API utilizzati da Frontaliere Ticino: cambio valuta, traffico valichi, Firebase, reCAPTCHA. Verifica la disponibilità dei.',
 keywords: 'stato api frontaliere, servizi api, status page frontaliere, disponibilità servizi, uptime frontaliere',
 ogTitle: 'Stato API | Frontaliere Ticino',
 ogDescription: '🔧 Stato in tempo reale dei servizi API: cambio valuta, traffico, Firebase e reCAPTCHA.',
 canonicalPath: '/stato-api/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Stato dei Servizi API",
 "url": `${BASE_URL}/stato-api/`,
 "description": "Stato in tempo reale dei servizi API utilizzati da Frontaliere Ticino",
 "inLanguage": "it",
 "about": {
 "@type": "WebAPI",
 "name": "API Frontaliere Ticino",
 "documentation": `${BASE_URL}/stato-api/`
 }
 }
 },

 // ─── Blog / Articoli ─────────────────────────────────────────────────────,

 blog: {
 title: 'Articoli Frontaliere 2027 | Guide Pratiche Svizzera-Italia',
 description: 'Articoli e guide per frontalieri: stipendio netto, accordo fiscale, LAMal o SSN, terzo pilastro 3a, comuni di confine e costo della vita.',
 keywords: 'articoli frontalieri, guida frontaliere 2027, blog frontaliere svizzera italia, stipendio netto svizzera, nuovo accordo fiscale, lamal cmi frontaliere, terzo pilastro frontaliere',
 ogTitle: 'Articoli Frontaliere 2027 | Guide Pratiche',
 ogDescription: 'Articoli aggiornati per frontalieri: stipendio netto, tasse, assicurazioni, pensione e vita pratica per chi lavora in Svizzera.',
 canonicalPath: '/articoli-frontaliere/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "CollectionPage",
 "name": "Articoli per Frontalieri",
 "url": `${BASE_URL}/articoli-frontaliere/`,
 "description": "Raccolta di articoli e guide pratiche per lavoratori frontalieri Svizzera-Italia",
 "inLanguage": "it",
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "ItemList",
 "name": "Articoli Frontaliere",
 "numberOfItems": 3642,
 "itemListElement": [
 { "@type": "ListItem", "position": 1, "name": "Stipendio netto frontaliere 2026", "url": `${BASE_URL}/articoli-frontaliere/stipendio-netto-frontaliere-2026/` },
 { "@type": "ListItem", "position": 2, "name": "Nuovo Accordo Fiscale 2024", "url": `${BASE_URL}/articoli-frontaliere/nuovo-accordo-fiscale-2024/` },
 { "@type": "ListItem", "position": 3, "name": "LAMal vs CMI: quale scegliere", "url": `${BASE_URL}/articoli-frontaliere/lamal-vs-cmi-frontaliere/` },
 { "@type": "ListItem", "position": 4, "name": "Primo giorno da frontaliere", "url": `${BASE_URL}/articoli-frontaliere/primo-giorno-lavoro-svizzera/` },
 { "@type": "ListItem", "position": 5, "name": "Tredicesima netta frontaliere", "url": `${BASE_URL}/articoli-frontaliere/tredicesima-netta-frontaliere/` },
 { "@type": "ListItem", "position": 6, "name": "Terzo pilastro 3a frontaliere", "url": `${BASE_URL}/articoli-frontaliere/terzo-pilastro-3a-frontaliere/` },
 { "@type": "ListItem", "position": 7, "name": "Migliori comuni per frontalieri", "url": `${BASE_URL}/articoli-frontaliere/migliori-comuni-frontalieri/` },
 { "@type": "ListItem", "position": 8, "name": "Costo vita Ticino vs Lombardia", "url": `${BASE_URL}/articoli-frontaliere/costo-vita-ticino-vs-lombardia/` },
 { "@type": "ListItem", "position": 9, "name": "Tassa salute e tensioni Ticino", "url": `${BASE_URL}/articoli-frontaliere/tassa-salute-aumentano-tensioni-ticino/` },
 { "@type": "ListItem", "position": 10, "name": "Comprare casa in Italia dal Ticino", "url": `${BASE_URL}/articoli-frontaliere/comprare-casa-italia-confine-ticino/` },
 { "@type": "ListItem", "position": 11, "name": "Franco forte: impatto sullo stipendio", "url": `${BASE_URL}/articoli-frontaliere/franco-forte-effetti-stipendio-frontalieri/` },
 { "@type": "ListItem", "position": 12, "name": "CU 2026: novità per i frontalieri", "url": `${BASE_URL}/articoli-frontaliere/cu-2026-scadenze-telelavoro-frontalieri/` },
 { "@type": "ListItem", "position": 13, "name": "Telelavoro Italia-Svizzera ratificato", "url": `${BASE_URL}/articoli-frontaliere/telelavoro-italia-svizzera-ratifica/` },
 { "@type": "ListItem", "position": 14, "name": "Accordo telelavoro: ratifica definitiva", "url": `${BASE_URL}/articoli-frontaliere/telelavoro-frontalieri-accordo-italia-svizzera-ratifica-definitiva/` },
 { "@type": "ListItem", "position": 15, "name": "Stop ristorni per tassa salute", "url": `${BASE_URL}/articoli-frontaliere/tassa-salute-ticino-chiede-stop-ristorni-italia/` },
 { "@type": "ListItem", "position": 16, "name": "Regole telelavoro e CU frontalieri", "url": `${BASE_URL}/articoli-frontaliere/frontalieri-cu-2026-telelavoro-45-giorni-regole-definitive/` },
 { "@type": "ListItem", "position": 17, "name": "Smood chiude in Ticino", "url": `${BASE_URL}/articoli-frontaliere/smood-chiude-attivita-ticino-impatto-lavoro-frontalieri/` },
 { "@type": "ListItem", "position": 18, "name": "Disoccupazione Svizzera gennaio 2026", "url": `${BASE_URL}/articoli-frontaliere/disoccupazione-svizzera-gennaio-2026-dati-ticino-frontalieri/` },
 { "@type": "ListItem", "position": 19, "name": "Riscaldamento casa Ticino: nuove norme", "url": `${BASE_URL}/articoli-frontaliere/riscaldamento-casa-ticino-norme-energetiche-risparmio/` },
 { "@type": "ListItem", "position": 20, "name": "Sostituzione caldaia Ticino 2026", "url": `${BASE_URL}/articoli-frontaliere/sostituzione-caldaia-ticino-norme-2026-risparmio/` },
 { "@type": "ListItem", "position": 21, "name": "Mostra Hic Sunt Leones: confini Svizzera", "url": `${BASE_URL}/articoli-frontaliere/mostra-hic-sunt-leones-confini-svizzera-frontalieri/` },
 { "@type": "ListItem", "position": 22, "name": "Carnevale 2026 Lugano: laboratori bambini", "url": `${BASE_URL}/articoli-frontaliere/carnevale-2026-lugano-laboratori-creativi-figli-frontalieri/` },
 { "@type": "ListItem", "position": 23, "name": "Arte e anima del Ticino: mostra al LAC", "url": `${BASE_URL}/articoli-frontaliere/mostra-arte-ticino-sentimento-osservazione-lac-lugano/` },
 { "@type": "ListItem", "position": 24, "name": "Arca Russa a Chiasso: cultura per frontalieri", "url": `${BASE_URL}/articoli-frontaliere/arca-russa-chiasso-evento-culturale-frontalieri/` },
 { "@type": "ListItem", "position": 25, "name": "Mostra RSI: storia del Ticino", "url": `${BASE_URL}/articoli-frontaliere/mostra-rsi-storia-ticino-frontalieri/` },
 { "@type": "ListItem", "position": 26, "name": "Vacanze Carnevale: laboratori bambini Lugano", "url": `${BASE_URL}/articoli-frontaliere/vacanze-carnevale-bambini-ticino-laboratori-museo-erba-lugano/` },
 { "@type": "ListItem", "position": 27, "name": "Mostra 'TRA-S-PARENZE' di Daniela Rebuzzi a Cas...", "url": `${BASE_URL}/articoli-frontaliere/mostra-daniela-rebuzzi-caslano-arte-ticino/` },
 { "@type": "ListItem", "position": 28, "name": "Corpi in Prestito: Mostra d'Arte a Serocca d'Agno", "url": `${BASE_URL}/articoli-frontaliere/mostra-arte-corpi-in-prestito-agno-ticino/` },
 { "@type": "ListItem", "position": 29, "name": "La storia del Ticino in mostra: l'archivio RSI ...", "url": `${BASE_URL}/articoli-frontaliere/rsi-mostra-storia-svizzera-italiana-foto-archivio-airolo/` },
 { "@type": "ListItem", "position": 30, "name": "Began with Rauschenberg Exhibition in Bruzella", "url": `${BASE_URL}/articoli-frontaliere/mostra-rauschenberg-bruzella-mendrisiotto-arte-gratuita-frontalieri/` },
 { "@type": "ListItem", "position": 31, "name": "Collettiva Nakba a Giubiasco", "url": `${BASE_URL}/articoli-frontaliere/mostra-nakba-giubiasco-riflessione-culturale-ticino/` },
 { "@type": "ListItem", "position": 32, "name": "Conference on Fabrizio De André's 'Anime salve'...", "url": `${BASE_URL}/articoli-frontaliere/de-andre-a-locarno-conferenza-anime-salve-per-frontalieri/` },
 { "@type": "ListItem", "position": 33, "name": "Mostra 'Sentimento e osservazione' al MASI Lugano", "url": `${BASE_URL}/articoli-frontaliere/masi-lugano-mostra-sentimento-osservazione-identita-ticino/` },
 { "@type": "ListItem", "position": 34, "name": "RSI's \"Una Storia\": Ticino's history in 60 year...", "url": `${BASE_URL}/articoli-frontaliere/rsi-mostra-una-storia-ticino-archivio-fotografico-airolo/` },
 { "@type": "ListItem", "position": 35, "name": "Carnevale Chièscia Bòsc 2026 in Valle di Blenio", "url": `${BASE_URL}/articoli-frontaliere/carnevale-chiescia-bosc-2026-ludiano-valle-blenio/` },
 { "@type": "ListItem", "position": 36, "name": "Federal Tribunal Overturns Ticino's B Permit De...", "url": `${BASE_URL}/articoli-frontaliere/permesso-b-integrazione-tribunale-federale-ticino/` },
 { "@type": "ListItem", "position": 37, "name": "Imposizione Individuale e l'Impatto sul Lavoro ...", "url": `${BASE_URL}/articoli-frontaliere/tassazione-individuale-svizzera-impatto-lavoro-ticino-frontalieri/` },
 { "@type": "ListItem", "position": 38, "name": "Ristorni Frontalieri al Centro dello Scontro tr...", "url": `${BASE_URL}/articoli-frontaliere/ristorni-frontalieri-scontro-ticino-berna-tassa-salute/` },
 { "@type": "ListItem", "position": 39, "name": "Rent vs. Commute Time: The Frontalieri Dilemma", "url": `${BASE_URL}/articoli-frontaliere/pendolarismo-affitto-tempo-dilemma-frontalieri-ticino/` },
 { "@type": "ListItem", "position": 40, "name": "Ticino Center-Right Demands Suspension of Cross...", "url": `${BASE_URL}/articoli-frontaliere/centrodestra-ticino-stop-ristorni-frontalieri-tassa-salute/` },
 { "@type": "ListItem", "position": 41, "name": "Frontalieri in Ticino in Calo a Fine 2025", "url": `${BASE_URL}/articoli-frontaliere/frontalieri-ticino-dati-calo-fine-2025/` },
 { "@type": "ListItem", "position": 42, "name": "Irregular Entries in Chiasso Decline", "url": `${BASE_URL}/articoli-frontaliere/calo-entrate-irregolari-migranti-chiasso-ticino/` },
 { "@type": "ListItem", "position": 43, "name": "The Debate on Cross-Border Workers and Salaries...", "url": `${BASE_URL}/articoli-frontaliere/frontalieri-stipendi-ticino-polemica-crescente/` },
 { "@type": "ListItem", "position": 44, "name": "Ticino-Lombardy Clash Over Cross-Border Worker ...", "url": `${BASE_URL}/articoli-frontaliere/ristorni-frontalieri-scontro-ticino-lombardia-tassa-salute/` },
 { "@type": "ListItem", "position": 45, "name": "Financing the 13th AVS pension: VAT and salary ...", "url": `${BASE_URL}/articoli-frontaliere/tredicesima-avs-aumento-iva-contributi-salariali-frontaliere/` },
 { "@type": "ListItem", "position": 46, "name": "Financing the 13th AVS Pension: Contributions a...", "url": `${BASE_URL}/articoli-frontaliere/tredicesima-avs-finanziamento-misto-contributi-iva/` },
 { "@type": "ListItem", "position": 47, "name": "Finanziamento 13esima AVS: Aumento Contributi e...", "url": `${BASE_URL}/articoli-frontaliere/tredicesima-avs-finanziamento-scontro-iva-contributi/` },
 { "@type": "ListItem", "position": 48, "name": "Ticino Businesses Alarmed by Potential Tax Retu...", "url": `${BASE_URL}/articoli-frontaliere/blocco-ristorni-imprese-ticino-allarme-calo-frontalieri/` },
 { "@type": "ListItem", "position": 49, "name": "Undeclared Cash Seized at Swiss-Italian Border", "url": `${BASE_URL}/articoli-frontaliere/denaro-non-dichiarato-dogana-cosa-rischi-frontaliere/` },
 { "@type": "ListItem", "position": 50, "name": "The Frontier Worker and Salary Debate in Ticino", "url": `${BASE_URL}/articoli-frontaliere/frontalieri-salari-dibattito-ticino-il-cane-che-si-morde-la-coda/` },
 { "@type": "ListItem", "position": 51, "name": "Finanziamento 13esima AVS: Scontro tra Aumento ...", "url": `${BASE_URL}/articoli-frontaliere/tredicesima-avs-finanziamento-misto-stipendio-iva/` },
 { "@type": "ListItem", "position": 52, "name": "Ticino Parties Demand Suspension of Tax Restitu...", "url": `${BASE_URL}/articoli-frontaliere/tassa-salute-partiti-ticino-chiedono-stop-ristorni/` },
 { "@type": "ListItem", "position": 53, "name": "Ticino Politics Demands Suspension of Tax Resti...", "url": `${BASE_URL}/articoli-frontaliere/stop-ristorni-tassa-salute-mozione-politica-ticino/` },
 { "@type": "ListItem", "position": 54, "name": "Conti Federali Svizzeri e Prospettive Fiscali", "url": `${BASE_URL}/articoli-frontaliere/conti-federali-2025-aumento-iva-impatto-frontalieri-ticino/` },
 { "@type": "ListItem", "position": 55, "name": "Finanziamento 13esima AVS: Impatto su Stipendi ...", "url": `${BASE_URL}/articoli-frontaliere/tredicesima-avs-finanziamento-impatto-stipendio-frontalieri-ticino/` },
 { "@type": "ListItem", "position": 56, "name": "Tensioni sui ristorni tra Ticino e Lombardia", "url": `${BASE_URL}/articoli-frontaliere/ristorni-frontalieri-reazione-lombardia-tassa-salute/` },
 { "@type": "ListItem", "position": 57, "name": "Allarme truffa del falso bancario in Ticino", "url": `${BASE_URL}/articoli-frontaliere/truffa-falso-bancario-ticino-allarme-polizia/` },
 { "@type": "ListItem", "position": 58, "name": "Swiss Government Analyzes Impact of Proposed 10...", "url": `${BASE_URL}/articoli-frontaliere/dazi-usa-10-percento-conseguenze-economia-ticino/` },
 { "@type": "ListItem", "position": 59, "name": "Collaborazione Varini-Hildebrand: otto persone ...", "url": `${BASE_URL}/articoli-frontaliere/sanita-ticino-accordo-varini-hildebrand-8-posti-a-rischio/` },
 { "@type": "ListItem", "position": 60, "name": "Fictitious Part-Time Contracts in Ticino: An Ar...", "url": `${BASE_URL}/articoli-frontaliere/dumping-salariale-ticino-architetti-part-time-fittizi/` },
 { "@type": "ListItem", "position": 61, "name": "Finanziamento 13esima AVS: Aumento Contributi d...", "url": `${BASE_URL}/articoli-frontaliere/tredicesima-avs-finanziamento-aumento-contributi-2026/` },
 { "@type": "ListItem", "position": 62, "name": "Finanziamento 13a AVS: Rischio Aumento Contribu...", "url": `${BASE_URL}/articoli-frontaliere/tredicesima-avs-finanziamento-impatto-stipendio-frontalieri/` },
 { "@type": "ListItem", "position": 63, "name": "Swiss Police Data Sharing Reform", "url": `${BASE_URL}/articoli-frontaliere/scambio-dati-polizia-svizzera-impatto-ticino/` },
 { "@type": "ListItem", "position": 64, "name": "Financing the 13th AVS Pension: A Mix of Salary...", "url": `${BASE_URL}/articoli-frontaliere/tredicesima-avs-finanziamento-misto-stipendi-iva/` },
 { "@type": "ListItem", "position": 65, "name": "The misleading narrative of the decline in cros...", "url": `${BASE_URL}/articoli-frontaliere/frontalieri-ticino-calo-dati-settori-qualificati/` },
 { "@type": "ListItem", "position": 66, "name": "Financing the 13th AVS pension: salary contribu...", "url": `${BASE_URL}/articoli-frontaliere/tredicesima-avs-finanziamento-aumento-contributi-iva-impatto-stipendio/` },
 { "@type": "ListItem", "position": 67, "name": "Permesso S e Salari Bassi in Svizzera", "url": `${BASE_URL}/articoli-frontaliere/permesso-s-stipendi-bassi-impatto-lavoro-ticino/` },
 { "@type": "ListItem", "position": 68, "name": "Lombardy Reacts to Ticino's Tax Return Block Mo...", "url": `${BASE_URL}/articoli-frontaliere/ristorni-frontalieri-reazione-lombardia-mozione-ticino/` },
 { "@type": "ListItem", "position": 69, "name": "Finanziamento 13esima AVS: Scontro su Aumento C...", "url": `${BASE_URL}/articoli-frontaliere/tredicesima-avs-finanziamento-contributi-iva-impatto-frontalieri/` },
 { "@type": "ListItem", "position": 70, "name": "Water Tariff Increase in Mendrisiotto Mitigated", "url": `${BASE_URL}/articoli-frontaliere/costo-acqua-mendrisiotto-aumento-tariffe-2026/` },
 { "@type": "ListItem", "position": 71, "name": "Rafforzata la cooperazione giudiziaria tra Sviz...", "url": `${BASE_URL}/articoli-frontaliere/cooperazione-giudiziaria-svizzera-italia-impatto-frontalieri-ticino/` },
 { "@type": "ListItem", "position": 72, "name": "Licenziamenti nel settore sanitario del Locarnese", "url": `${BASE_URL}/articoli-frontaliere/sanita-locarnese-collaborazione-varini-hildebrand-licenziamenti/` },
 { "@type": "ListItem", "position": 73, "name": "Aumento Legionellosi in Ticino", "url": `${BASE_URL}/articoli-frontaliere/legionellosi-ticino-tasso-piu-alto-svizzera/` },
 { "@type": "ListItem", "position": 74, "name": "Prezzi Dinamici: Rivoluzione o Trappola per i F...", "url": `${BASE_URL}/articoli-frontaliere/prezzi-dinamici-ticino-rivoluzione-o-trappola-per-frontalieri/` },
 { "@type": "ListItem", "position": 75, "name": "Lugano's Protest Management Sparks Controversy", "url": `${BASE_URL}/articoli-frontaliere/lugano-manifestazioni-polemica-regole-uguali-per-tutti/` },
 { "@type": "ListItem", "position": 76, "name": "Map of Municipal IRPEF Surcharges for Cross-Bor...", "url": `${BASE_URL}/articoli-frontaliere/mappa-addizionale-irpef-comuni-confine-frontalieri-tasse/` },
 { "@type": "ListItem", "position": 77, "name": "Mappa dell'Addizionale Comunale IRPEF per i Lav...", "url": `${BASE_URL}/articoli-frontaliere/addizionale-irpef-comuni-confine-mappa-tasse-frontalieri-2026/` },
 { "@type": "ListItem", "position": 78, "name": "Guida ai Congedi Parentali per Frontalieri in T...", "url": `${BASE_URL}/articoli-frontaliere/maternita-paternita-frontaliere-svizzera-italia-guida-2026/` },
 { "@type": "ListItem", "position": 79, "name": "Swiss Payslip Deductions for Cross-Border Worke...", "url": `${BASE_URL}/articoli-frontaliere/guida-contributi-sociali-svizzeri-busta-paga-frontaliere/` },
 { "@type": "ListItem", "position": 80, "name": "Costo della Vita a Lugano per Frontalieri 2026", "url": `${BASE_URL}/articoli-frontaliere/quanto-costa-vivere-a-lugano-da-frontaliere-analisi-costi-2026/` },
 { "@type": "ListItem", "position": 81, "name": "Permesso G Frontalieri: Vantaggi e Svantaggi 2026", "url": `${BASE_URL}/articoli-frontaliere/permesso-g-vantaggi-svantaggi-frontalieri-ticino-2026/` },
 { "@type": "ListItem", "position": 82, "name": "Guida al Calcolo della Pensione per Frontalieri...", "url": `${BASE_URL}/articoli-frontaliere/calcolo-pensione-frontaliere-avs-inps-guida-completa/` },
 { "@type": "ListItem", "position": 83, "name": "Nuovo Accordo Fiscale 2026: Simulazione Pratica...", "url": `${BASE_URL}/articoli-frontaliere/frontaliere-nuovo-accordo-fiscale-2026-simulazione/` },
 { "@type": "ListItem", "position": 84, "name": "LAMal or CMI for cross-border workers in 2026: ...", "url": `${BASE_URL}/articoli-frontaliere/lamal-o-cmi-frontaliere-quale-conviene-2026/` },
 { "@type": "ListItem", "position": 85, "name": "Credito d'imposta per frontalieri: come evitare...", "url": `${BASE_URL}/articoli-frontaliere/frontaliere-doppia-imposizione-credito-imposta-come-funziona/` },
 { "@type": "ListItem", "position": 86, "name": "Il costo reale dell'auto per il pendolare front...", "url": `${BASE_URL}/articoli-frontaliere/costo-auto-pendolare-frontaliere-ticino-2026/` },
 { "@type": "ListItem", "position": 87, "name": "Guida al Congedo Parentale per Frontalieri 2026", "url": `${BASE_URL}/articoli-frontaliere/congedo-parentale-frontaliere-svizzera-italia-guida-2026/` },
 { "@type": "ListItem", "position": 88, "name": "Costo Auto Pendolare Frontaliere Ticino 2026", "url": `${BASE_URL}/articoli-frontaliere/costo-auto-frontaliere-ticino-guida-completa-2026/` },
 { "@type": "ListItem", "position": 89, "name": "Guida alla Dichiarazione dei Redditi 2026 per F...", "url": `${BASE_URL}/articoli-frontaliere/guida-dichiarazione-redditi-730-frontalieri-ticino/` },
 { "@type": "ListItem", "position": 90, "name": "Documents for Cross-Border Workers in Switzerland", "url": `${BASE_URL}/articoli-frontaliere/documenti-necessari-lavoro-svizzera-frontaliere-ticino/` },
 { "@type": "ListItem", "position": 91, "name": "Guida ai costi 2026 degli asili nido in Ticino ...", "url": `${BASE_URL}/articoli-frontaliere/asilo-nido-svizzera-frontaliere-ticino-costi-guida/` },
 { "@type": "ListItem", "position": 92, "name": "Locarno Reaches 20% Secondary Home Limit, Halti...", "url": `${BASE_URL}/articoli-frontaliere/locarno-stop-nuove-residenze-secondarie-quota-20/` },
 { "@type": "ListItem", "position": 93, "name": "Swiss Cost of Living Report: Where to Live Cheaper", "url": `${BASE_URL}/articoli-frontaliere/costo-vita-svizzera-classifica-comuni-ticino/` },
 { "@type": "ListItem", "position": 94, "name": "Audit Federale Rivela Lacune nella Sicurezza su...", "url": `${BASE_URL}/articoli-frontaliere/sicurezza-lavoro-svizzera-audit-federale-falle-conflitti-suva/` },
 { "@type": "ListItem", "position": 95, "name": "The Cost of Living Across Swiss Municipalities", "url": `${BASE_URL}/articoli-frontaliere/costo-vita-svizzera-classifica-comuni-cari-economici/` },
 { "@type": "ListItem", "position": 96, "name": "Underpaid Architects in Mendrisio: Unpaid Overt...", "url": `${BASE_URL}/articoli-frontaliere/architetti-sottopagati-ticino-mendrisio-testimonianza/` },
 { "@type": "ListItem", "position": 97, "name": "Calo Frontalieri in Ticino: colpa dell'economia...", "url": `${BASE_URL}/articoli-frontaliere/calo-frontalieri-ticino-economia-non-tassa-salute/` },
 { "@type": "ListItem", "position": 98, "name": "Italian High Court Recognizes Maternity Benefit...", "url": `${BASE_URL}/articoli-frontaliere/maternita-frontaliere-cassazione-riconosce-indennita-inps/` },
 { "@type": "ListItem", "position": 99, "name": "Galenica closes Bichsel subsidiary, 170 jobs at...", "url": `${BASE_URL}/articoli-frontaliere/galenica-chiude-bichsel-170-posti-a-rischio-impatto-ticino/` },
 { "@type": "ListItem", "position": 100, "name": "New 15% US Tariffs: Analyzing the Impact on Tic...", "url": `${BASE_URL}/articoli-frontaliere/dazi-trump-usa-impatto-export-ticino-lavoro/` }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Ogni quanto vengono aggiornati gli articoli per frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "La redazione pubblica nuovi approfondimenti più volte alla settimana e mantiene costantemente aggiornati i contenuti evergreen sulla fiscalità, la LAMal, l'AVS e il nuovo accordo sul telelavoro. Ogni articolo riporta la data di ultima revisione nella parte alta della pagina."
 }
 },
 {
 "@type": "Question",
 "name": "Gli articoli coprono anche le novità del nuovo accordo fiscale applicato dal 2024?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì: tassazione concorrente, Comuni ammessi, status dei vecchi frontalieri, ristorni e telelavoro. Il telelavoro fiscale a domicilio fino al 25% segue una disciplina distinta dai 45 mancati rientri annui per motivi professionali: questi ultimi non sono un contingente di giorni di lavoro da remoto. https://www.bsv.admin.ch/it/newnsb/KIyFJwwqspqaOcHDaT7u0 https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Posso usare gli articoli per confrontare Permesso G e Permesso B?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Certo. Oltre al calcolatore dedicato, pubblichiamo articoli che analizzano pro e contro del trasferimento in Svizzera: costo della vita, LAMal, AVS/LPP, cassa pensioni, ricongiungimento familiare e impatto fiscale per coppie con redditi misti italo-svizzeri."
 }
 },
 {
 "@type": "Question",
 "name": "Dove trovo le statistiche aggiornate su stipendi e mercato del lavoro frontaliero?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Gli articoli rimandano alle pagine 'Statistiche' che aggregano i dati USTAT, SECO, INPS e Banca d'Italia: frontalieri attivi per settore, salari mediani, tempi di attesa ai valichi, tasso di cambio CHF/EUR storico e andamento delle offerte di lavoro settimanali."
 }
 },
 {
 "@type": "Question",
 "name": "Gli articoli sostituiscono una consulenza professionale?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "No. I contenuti sono redatti con cura e citano sempre le fonti ufficiali (AFC, AFD, INPS, BAG, DSS), ma non sostituiscono il parere di un commercialista, di un patronato o di un broker LAMal. Per decisioni patrimoniali importanti consigliamo sempre una consulenza dedicata."
 }
 }
 ]
 }
 ]
 },
 'blog-borse-in-rosso-prezzo-petrolio-ticino': {
 title: 'Borse in rosso e prezzo del petrolio in rialzo: cosa',
 description: 'Scopri come l\'aumento del prezzo del petrolio influisce sui frontalieri e sulla vita economica in Ticino. Dati aggiornati 2026 per frontalieri in Ticino.',
 keywords: 'frontalieri, ticino, svizzera, italia, borse, rosso, prezzo, petrolio',
 ogTitle: 'Borse in rosso e aumento prezzi petrolio | Frontaliere',
 ogDescription: 'Analisi dell\'impatto dell\'aumento del prezzo del petrolio sui frontalieri in Ticino.',
 canonicalPath: '/articoli-frontaliere/borse-in-rosso-prezzo-petrolio-ticino/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Economia - Borse in rosso e prezzo del petrolio in rialzo",
 "description": "Scopri come l'aumento del prezzo del petrolio influisce sui frontalieri e sulla vita economica in Ticino. Dati aggiornati 2026 per frontalieri in Ticino.",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/borse-in-rosso-prezzo-petrolio-ticino.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista di Lugano con lago e montagne circostanti."
 },
 "datePublished": "2026-03-03T14:39:51+00:00",
 "dateModified": "2026-03-03T14:39:51+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/borse-in-rosso-prezzo-petrolio-ticino/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-frontaliers-sabotage-varese-successo': {
 title: 'Frontaliers Sabotage conquista Varese: sold out al MIV',
 description: 'La prima italiana di Frontaliers Sabotage al cinema MIV di Varese registra un sold out. Successo per la saga dei frontalieri anche in Italia. Dati aggiornati',
 keywords: 'frontalieri, ticino, svizzera, italia, frontaliers, sabotage, conquista, varese',
 ogTitle: 'Frontaliers Sabotage: un successo oltre confine',
 ogDescription: 'La saga dei frontalieri conquista anche Varese. Scopri di più sul successo di Frontaliers Sabotage',
 canonicalPath: '/articoli-frontaliere/frontaliers-sabotage-varese-successo/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Frontaliers Sabotage conquista Varese: sold out al MIV",
 "description": "La prima italiana di Frontaliers Sabotage al cinema MIV di Varese registra un sold out. Successo per la saga dei frontalieri anche in Italia. Dati aggiornati",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/frontaliers-sabotage-varese-successo.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Panorama di Lugano al tramonto sul lago"
 },
 "datePublished": "2026-03-04T07:43:28+00:00",
 "dateModified": "2026-03-04T07:43:28+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/frontaliers-sabotage-varese-successo/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-disoccupazione-svizzera-2026': {
 title: 'Disoccupazione in Svizzera: crescita e cause nel 2026',
 description: 'Nel 2026, la disoccupazione in Svizzera cresce più che nell\'UE, con il settore bancario in difficoltà. Dati aggiornati 2026 per frontalieri in Ticino.',
 keywords: 'frontalieri, ticino, svizzera, italia, disoccupazione, crescita, cause, cresce',
 ogTitle: 'Disoccupazione in Svizzera: crescita e cause nel 2026',
 ogDescription: 'Nel 2026, la disoccupazione in Svizzera cresce più che nell\'UE, con il settore bancario in difficoltà.',
 canonicalPath: '/articoli-frontaliere/disoccupazione-svizzera-2026/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Disoccupazione in Svizzera: crescita e cause nel 2026",
 "description": "Nel 2026, la disoccupazione in Svizzera cresce più che nell'UE, con il settore bancario in difficoltà. Dati aggiornati 2026 per frontalieri in Ticino.",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/disoccupazione-svizzera-2026.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista di Bellinzona con i suoi castelli storici e la vita cittadina."
 },
 "datePublished": "2026-03-04T08:11:51+00:00",
 "dateModified": "2026-03-04T08:11:51+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/disoccupazione-svizzera-2026/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-infermieri-svizzera-frontalieri-ticino': {
 title: 'La Svizzera cerca infermieri: 137mila annunci per',
 description: 'La Svizzera cerca infermieri: 137mila annunci per frontalieri. Scopri le opportunità e le sfide per il Ticino e per i frontalieri che lavorano nel settore',
 keywords: 'frontalieri, ticino, svizzera, italia, cerca, infermieri, 137mila, annunci',
 ogTitle: 'Infermieri frontalieri: la sfida del Ticino',
 ogDescription: 'La Svizzera cerca infermieri frontalieri. Scopri le implicazioni per il Ticino e le opportunità per i lavoratori frontalieri nel settore sanitario.',
 canonicalPath: '/articoli-frontaliere/infermieri-svizzera-frontalieri-ticino/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "La carenza di infermieri in Svizzera e le sue implicazioni per il Ticino",
 "description": "La Svizzera cerca infermieri: 137mila annunci per frontalieri. Scopri le opportunità e le sfide per il Ticino e per i frontalieri che lavorano nel settore",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/infermieri-svizzera-frontalieri-ticino.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Infermieri al lavoro in un ospedale del Ticino"
 },
 "datePublished": "2026-03-04T10:17:08+00:00",
 "dateModified": "2026-03-04T10:17:08+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/infermieri-svizzera-frontalieri-ticino/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-successo-farmaceutica-ticino': {
 title: 'Farmaceutica: successo globale, preoccupazioni svizzere',
 description: 'Scopri come Roche e Novartis hanno registrato risultati record e cosa significa per la Svizzera e i frontalieri in Ticino. Dati aggiornati 2026 per frontalieri',
 keywords: 'frontalieri, ticino, svizzera, italia, farmaceutica, successo, globale, preoccupazioni',
 ogTitle: 'Successo farmaceutica in Svizzera: cosa significa per i',
 ogDescription: 'Le due principali aziende farmaceutiche svizzere, Roche e Novartis, registrano risultati record. Scopri le implicazioni per la Svizzera e i frontalieri in',
 canonicalPath: '/articoli-frontaliere/successo-farmaceutica-ticino/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Farmaceutica: successi e sfide per la Svizzera",
 "description": "Scopri come Roche e Novartis hanno registrato risultati record e cosa significa per la Svizzera e i frontalieri in Ticino. Dati aggiornati 2026 per frontalieri",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/successo-farmaceutica-ticino.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Panorama di Lugano con vista sul lago"
 },
 "datePublished": "2026-03-04T12:09:08+00:00",
 "dateModified": "2026-03-04T12:09:08+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/successo-farmaceutica-ticino/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-utile-bns-2025-ticino': {
 title: 'Utile della BNS a 26,1 miliardi di franchi: Impatti sul',
 description: 'La BNS chiude il 2025 con un utile di 26,1 miliardi, impatti significativi per il Ticino. Dati aggiornati 2026 per frontalieri in Ticino.',
 keywords: 'frontalieri, ticino, svizzera, italia, utile, miliardi, franchi, impatti',
 ogTitle: 'Utile della BNS a 26,1 miliardi di franchi',
 ogDescription: 'Impatto positivo per il Canton Ticino e i frontalieri dopo l\'utile della BNS nel 2025.',
 canonicalPath: '/articoli-frontaliere/utile-bns-2025-ticino/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Utile della BNS a 26,1 miliardi di franchi",
 "description": "La BNS chiude il 2025 con un utile di 26,1 miliardi, impatti significativi per il Ticino. Dati aggiornati 2026 per frontalieri in Ticino.",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/utile-bns-2025-ticino.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista panoramica di Bellinzona con i suoi castelli storici."
 },
 "datePublished": "2026-03-04T14:22:12+00:00",
 "dateModified": "2026-03-04T14:22:12+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/utile-bns-2025-ticino/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-banche-ticino-disoccupazione': {
 title: 'Le banche svizzere assumono meno, la disoccupazione cresce',
 description: 'Scopri come il calo degli annunci di lavoro nelle banche svizzere e l\'aumento della disoccupazione potrebbero influire sui frontalieri in Ticino.',
 keywords: 'frontalieri, ticino, svizzera, italia, banche, svizzere, assumono, meno',
 ogTitle: 'Il mercato del lavoro bancario in Svizzera in declino',
 ogDescription: 'Le banche svizzere pubblicano meno annunci di lavoro, mentre la disoccupazione nel settore aumenta. Cosa significa per i frontalieri in Ticino?',
 canonicalPath: '/articoli-frontaliere/banche-ticino-disoccupazione/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Le banche svizzere assumono meno, cresce la disoccupazione",
 "description": "Scopri come il calo degli annunci di lavoro nelle banche svizzere e l'aumento della disoccupazione potrebbero influire sui frontalieri in Ticino.",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/banche-ticino-disoccupazione.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Panorama di Lugano con grafico in calo"
 },
 "datePublished": "2026-03-04T17:38:10+00:00",
 "dateModified": "2026-03-04T17:38:10+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/banche-ticino-disoccupazione/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-medio-vedeggio-gruppo-lavoro-aggregazione': {
 title: 'Medio Vedeggio: nasce il gruppo di lavoro per',
 description: 'Bedano, Cadempino, Gravesano e Lamone creano un gruppo di lavoro per uno studio aggregativo con conclusione prevista entro il 2028. Dati aggiornati 2026 per',
 keywords: 'frontalieri, ticino, svizzera, italia, medio, vedeggio, nasce, gruppo',
 ogTitle: 'Medio Vedeggio, nasce il gruppo di lavoro per l’aggregazione',
 ogDescription: 'Quattro comuni ticinesi avviano uno studio per la fusione entro il 2028, rafforzando la Valle del Vedeggio nel contesto cantonale.',
 canonicalPath: '/articoli-frontaliere/medio-vedeggio-gruppo-lavoro-aggregazione/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Medio Vedeggio, nasce il gruppo di lavoro per l’aggregazione",
 "description": "Bedano, Cadempino, Gravesano e Lamone creano un gruppo di lavoro per uno studio aggregativo con conclusione prevista entro il 2028. Dati aggiornati 2026 per",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/medio-vedeggio-gruppo-lavoro-aggregazione.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista panoramica del Medio Vedeggio con i comuni di Bedano, Cadempino, Gravesano e Lamone in Ticino"
 },
 "datePublished": "2026-03-04T20:08:46+00:00",
 "dateModified": "2026-03-04T20:08:46+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/medio-vedeggio-gruppo-lavoro-aggregazione/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-lugano-airport-fondi-salvati-2026': {
 title: 'Lugano Airport è salvo: il Nazionale boccia il taglio dei',
 description: 'Il Consiglio Nazionale respinge il taglio dei contributi federali a Lugano Airport, garantendo sicurezza e sviluppo nel Ticino e per i frontalieri.',
 keywords: 'frontalieri, ticino, svizzera, italia, lugano, airport, salvo, nazionale',
 ogTitle: 'Lugano Airport salva i fondi federali 2026',
 ogDescription: 'Il Consiglio Nazionale boccia il taglio dei fondi per Lugano Airport, assicurando investimenti e sicurezza per il Cantone Ticino e i frontalieri.',
 canonicalPath: '/articoli-frontaliere/lugano-airport-fondi-salvati-2026/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Lugano Airport è salvo: il Nazionale boccia il taglio dei fondi",
 "description": "Il Consiglio Nazionale respinge il taglio dei contributi federali a Lugano Airport, garantendo sicurezza e sviluppo nel Ticino e per i frontalieri.",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/lugano-airport-fondi-salvati-2026.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista panoramica dell'aeroporto di Lugano con il lago e la città sullo sfondo in Ticino."
 },
 "datePublished": "2026-03-04T21:05:31+00:00",
 "dateModified": "2026-03-04T21:05:31+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/lugano-airport-fondi-salvati-2026/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-made-in-italy-doganali-ticino-2026': {
 title: 'Made in Italy: revisione norme doganali e impatto sul',
 description: 'Il Comitato delle Regioni spinge per una nuova normativa doganale per tutelare il Made in Italy. Impatti e opportunità per Ticino e frontalieri nel 2026.',
 keywords: 'frontalieri, ticino, svizzera, italia, made, italy, revisione, norme',
 ogTitle: 'Made in Italy: revisione doganale e impatti su Ticino 2026',
 ogDescription: 'Scopri come la revisione delle norme doganali UE sul Made in Italy interessa il Canton Ticino e i frontalieri nel 2026.',
 canonicalPath: '/articoli-frontaliere/made-in-italy-doganali-ticino-2026/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Made in Italy, il Comitato delle Regioni accoglie la richiesta di Anci e",
 "description": "Il Comitato delle Regioni spinge per una nuova normativa doganale per tutelare il Made in Italy. Impatti e opportunità per Ticino e frontalieri nel 2026.",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/made-in-italy-doganali-ticino-2026.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista panoramica di Lugano con lago e montagne sullo sfondo in una giornata limpida di primavera"
 },
 "datePublished": "2026-03-04T23:07:46+00:00",
 "dateModified": "2026-03-04T23:07:46+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/made-in-italy-doganali-ticino-2026/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-mercato-lavoro-ticino-q4-2025': {
 title: 'Mercato del lavoro Ticino: dati e trend primo trimestre 2026',
 description: 'Scopri i dati e le analisi sul mercato del lavoro in Ticino nel primo trimestre 2026, con focus su frontalieri e trend occupazionali (dati USTAT Q1 2026).',
 keywords: 'frontalieri, ticino, svizzera, italia, mercato, lavoro, dati, trend',
 ogTitle: 'Mercato lavoro Ticino Q1 2026 | Frontaliere Ticino',
 ogDescription: 'Analisi dettagliata sul mercato del lavoro ticinese nel Q1 2026, sulla base dei dati USTAT, con dati su frontalieri, salari e permessi di lavoro.',
 canonicalPath: '/articoli-frontaliere/mercato-lavoro-ticino-q4-2025/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Notiziario statistico Ustat: Il mercato del lavoro, Ticino, primo trimestre 2026",
 "description": "Scopri i dati e le analisi sul mercato del lavoro in Ticino nel primo trimestre 2026, con focus su frontalieri e trend occupazionali (dati USTAT Q1 2026).",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/mercato-lavoro-ticino-q4-2025.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista panoramica di Lugano con lavoratori frontalieri che attraversano un ponte, simbolo dell’economia ticinese"
 },
 "datePublished": "2026-03-05T05:06:52+00:00",
 "dateModified": "2026-03-05T05:06:52+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/mercato-lavoro-ticino-q4-2025/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-dichiarazione-imposta-digitale-ticino-26': {
 title: 'Dichiarazione d’imposta sempre più digitale in Ticino nel',
 description: 'Scopri come la dichiarazione d’imposta 2025 in Ticino diventa sempre più digitale con oltre 100\'000 utenti online e nuove funzionalità per i frontalieri.',
 keywords: 'frontalieri, ticino, svizzera, italia, dichiarazione, imposta, sempre, digitale',
 ogTitle: 'Dichiarazione d’imposta digitale in Ticino oltre 100\'000',
 ogDescription: 'Dal 2026 la dichiarazione imposta ticinese è sempre più digitale con nuove opportunità online per frontalieri e residenti al confine.',
 canonicalPath: '/articoli-frontaliere/dichiarazione-imposta-digitale-ticino-26/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Dichiarazione d’imposta sempre più digitale",
 "description": "Scopri come la dichiarazione d’imposta 2025 in Ticino diventa sempre più digitale con oltre 100'000 utenti online e nuove funzionalità per i frontalieri.",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/dichiarazione-imposta-digitale-ticino-26.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista panoramica di Lugano con il lago e le montagne sullo sfondo in Ticino"
 },
 "datePublished": "2026-03-05T08:01:20+00:00",
 "dateModified": "2026-03-05T08:01:20+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/dichiarazione-imposta-digitale-ticino-26/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-tilo-25-milioni-passeggeri-2025': {
 title: 'TILO sfonda quota 25 milioni di passeggeri nel 2025',
 description: 'TILO raggiunge 25 milioni di passeggeri nel 2025, con crescita del 50% dal 2019 e record a Lugano e Milano Centrale. Dati aggiornati 2026 per frontalieri in',
 keywords: 'frontalieri, ticino, svizzera, italia, tilo, sfonda, quota, milioni',
 ogTitle: 'TILO supera 25 milioni di passeggeri nel 2025',
 ogDescription: 'La rete ferroviaria TILO registra un aumento del 50% dei passeggeri dal 2019, confermando il ruolo chiave per il Canton Ticino e i lavoratori frontalieri.',
 canonicalPath: '/articoli-frontaliere/tilo-25-milioni-passeggeri-2025/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "FerroviaRaggiunti i 25 milioni di passeggeri per TILO nel 2025",
 "description": "TILO raggiunge 25 milioni di passeggeri nel 2025, con crescita del 50% dal 2019 e record a Lugano e Milano Centrale. Dati aggiornati 2026 per frontalieri in",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/tilo-25-milioni-passeggeri-2025.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Stazione di Lugano affollata con passeggeri TILO nel 2025, vista urbana del Canton Ticino"
 },
 "datePublished": "2026-03-05T10:11:48+00:00",
 "dateModified": "2026-03-05T10:11:48+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/tilo-25-milioni-passeggeri-2025/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-tassa-salute-lombardia-rinvio': {
 title: 'Tassa salute, la Lombardia rinvia: cosa significa per i',
 description: 'La Lombardia rinvia l\'applicazione della tassa sulla salute. Scopri cosa significa per i frontalieri che lavorano in Lombardia e vivono in Ticino.',
 keywords: 'frontalieri, ticino, svizzera, italia, tassa, salute, lombardia, rinvia',
 ogTitle: 'Tassa salute: la Lombardia rinvia, cosa cambia per i',
 ogDescription: 'Scopri come la decisione della Lombardia sulla tassa salute impatta sui frontalieri che lavorano nella regione e vivono in Ticino.',
 canonicalPath: '/articoli-frontaliere/tassa-salute-lombardia-rinvio/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Tassa salute Lombardia: la decisione che cambia tutto per i frontalieri",
 "description": "La Lombardia rinvia l'applicazione della tassa sulla salute. Scopri cosa significa per i frontalieri che lavorano in Lombardia e vivono in Ticino.",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/tassa-salute-lombardia-rinvio.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Frontalieri che si recano al lavoro a Locarno"
 },
 "datePublished": "2026-03-05T12:12:19+00:00",
 "dateModified": "2026-03-05T12:12:19+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/tassa-salute-lombardia-rinvio/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-tilo-record-passeggeri-2025': {
 title: 'TILO raggiunge i 25 milioni di passeggeri nel 2025',
 description: 'TILO raggiunge un nuovo record con 25 milioni di passeggeri nel 2025. Scopri l\'incremento del traffico ferroviario in Ticino. Dati aggiornati 2026.',
 keywords: 'frontalieri, ticino, svizzera, italia, tilo, raggiunge, milioni, passeggeri',
 ogTitle: 'TILO: 25 milioni di passeggeri nel 2025',
 ogDescription: 'La società ferroviaria TILO raggiunge un nuovo record con 25 milioni di passeggeri nel 2025. L\'incremento è del 3,7% rispetto al 2024.',
 canonicalPath: '/articoli-frontaliere/tilo-record-passeggeri-2025/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "TILO raggiunge i 25 milioni di passeggeri nel 2025",
 "description": "TILO raggiunge un nuovo record con 25 milioni di passeggeri nel 2025. Scopri di più sull'incremento del traffico ferroviario in Ticino. Dati aggiornati 2026 per",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/tilo-record-passeggeri-2025.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Panoramica di Lugano con stazione ferroviaria"
 },
 "datePublished": "2026-03-05T14:46:54+00:00",
 "dateModified": "2026-03-05T14:46:54+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/tilo-record-passeggeri-2025/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-trasporti-lombardia-ticino-record-tilo': {
 title: 'Trasporti Lombardia-Ticino: Tilo batte record con 25',
 description: 'I treni Tilo hanno trasportato 25 milioni di passeggeri tra Ticino e Lombardia nel 2025, con un aumento del 3,7%. Scopri i vantaggi per frontalieri.',
 keywords: 'frontalieri, ticino, svizzera, italia, trasporti, lombardia-ticino, tilo, batte',
 ogTitle: 'Tilo: record di passeggeri tra Lombardia e Ticino',
 ogDescription: 'I treni Tilo hanno trasportato 25 milioni di passeggeri tra Ticino e Lombardia nel 2025, con un aumento del 3,7% rispetto all\'anno precedente. Scopri di più su',
 canonicalPath: '/articoli-frontaliere/trasporti-lombardia-ticino-record-tilo/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Tilo: record di passeggeri tra Lombardia e Ticino",
 "description": "I treni Tilo hanno trasportato 25 milioni di passeggeri tra Ticino e Lombardia nel 2025, con un aumento del 3,7% rispetto all'anno precedente. Scopri i vantaggi",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/trasporti-lombardia-ticino-record-tilo.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Treno Tilo in viaggio verso il Canton Ticino."
 },
 "datePublished": "2026-03-05T21:55:24+00:00",
 "dateModified": "2026-03-05T21:55:24+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/trasporti-lombardia-ticino-record-tilo/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-confusione-tassa-salute-frontalieri': {
 title: 'Tassa Salute: Confusione tra Politica e Realtà',
 description: 'Le recenti dichiarazioni politiche sulla tassa salute creano incertezza tra i frontalieri e gli operatori del settore. Analisi delle posizioni e delle normative',
 keywords: 'frontalieri, ticino, svizzera, italia, tassa, salute, confusione, politica',
 ogTitle: 'Tassa Salute: Confusione tra Politica e Realtà',
 ogDescription: 'Le recenti dichiarazioni politiche sulla tassa salute creano incertezza tra i frontalieri e gli operatori del settore. Analisi delle posizioni e delle normative',
 canonicalPath: '/articoli-frontaliere/confusione-tassa-salute-frontalieri/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Tassa Salute: Confusione tra Politica e Realtà",
 "description": "Le recenti dichiarazioni politiche sulla tassa salute creano incertezza tra i frontalieri e gli operatori del settore. Analisi delle posizioni e delle normative",
 "image": {
 "@type": "ImageObject", "acquireLicensePage": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "copyrightNotice": "© 2024–2026 Frontaliere Ticino. Tutti i diritti riservati.", "license": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" }, "creditText": "Frontaliere Ticino", "url": `${BASE_URL}/images/blog/cassa-malati-tassa-salute.webp`,
 "width": 1200,
 "height": 675,
 "caption": "Vista del valico di Brogeda tra Ticino e Italia con traffico e paesaggi naturali"
 },
 "datePublished": "2026-03-06T00:03:53+00:00",
 "dateModified": "2026-03-06T00:03:53+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/confusione-tassa-salute-frontalieri/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-carburante-ticino-costo-aumenti': {
 title: 'Il costo del carburante in Ticino si impenna: un problema',
 description: 'Aumenti fino a 14 centesimi su diesel e benzina in Ticino, riflesso della crisi energetica mondiale. La politica e il mercato influiscono sui prezzi locali.',
 keywords: 'frontalieri, ticino, svizzera, italia, costo, carburante, impenna, problema',
 ogTitle: 'Il costo del carburante in Ticino si impenna: un problema',
 ogDescription: 'Aumenti fino a 14 centesimi su diesel e benzina in Ticino, riflesso della crisi energetica mondiale. La politica e il mercato influiscono sui prezzi locali.',
 canonicalPath: '/articoli-frontaliere/carburante-ticino-costo-aumenti/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Il costo del carburante in Ticino si impenna: un problema",
 "description": "Aumenti fino a 14 centesimi su diesel e benzina in Ticino, riflesso della crisi energetica mondiale. La politica e il mercato influiscono sui prezzi locali.",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/carburante-ticino-costo-aumenti.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Stazione di rifornimento a Lugano, auto in attesa di carburante, paesaggio Ticino."
 },
 "datePublished": "2026-03-06T10:00:10+00:00",
 "dateModified": "2026-03-06T10:00:10+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/carburante-ticino-costo-aumenti/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-cpi-caso-hospita-rivalutazione-periti': {
 title: 'CPI e Caso Hospita: richiesta di rivalutazione dei periti',
 description: 'La Commissione parlamentare d’inchiesta del Canton Ticino chiede una revisione della nomina dei periti nel caso Hospita, evidenziando possibili conflitti di int',
 keywords: 'frontalieri, ticino, svizzera, italia, caso, hospita, richiesta, rivalutazione',
 ogTitle: 'CPI e Caso Hospita: richiesta di rivalutazione dei periti',
 ogDescription: 'La Commissione parlamentare d’inchiesta del Canton Ticino chiede una revisione della nomina dei periti nel caso Hospita, evidenziando possibili conflitti di int',
 canonicalPath: '/articoli-frontaliere/cpi-caso-hospita-rivalutazione-periti/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "CPI e Caso Hospita: richiesta di rivalutazione dei periti",
 "description": "La Commissione parlamentare d’inchiesta del Canton Ticino chiede una revisione della nomina dei periti nel caso Hospita, evidenziando possibili conflitti di int",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/cpi-caso-hospita-rivalutazione-periti.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Paesaggio montano nel Ticino con valico e strada, scenario realistico"
 },
 "datePublished": "2026-03-06T11:19:03+00:00",
 "dateModified": "2026-03-06T11:19:03+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/cpi-caso-hospita-rivalutazione-periti/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-casellario-giudiziale-ue-ticino': {
 title: 'Canton Grigioni: Impossibile richiedere il casellario',
 description: 'Il Canton Grigioni chiarisce che non è possibile richiedere il casellario giudiziale per cittadini UE, sollevando interrogativi sulla sicurezza.',
 keywords: 'frontalieri, ticino, svizzera, italia, canton, grigioni, impossibile, richiedere',
 ogTitle: 'Canton Grigioni: Impossibile richiedere il casellario giu',
 ogDescription: 'Il Canton Grigioni chiarisce che non è possibile richiedere sistematicamente il casellario giudiziale per cittadini dell\'UE, sollevando interrogativi sulla sicu',
 canonicalPath: '/articoli-frontaliere/casellario-giudiziale-ue-ticino/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Canton Grigioni: Impossibile richiedere il casellario giu",
 "description": "Il Canton Grigioni chiarisce che non è possibile richiedere sistematicamente il casellario giudiziale per cittadini dell'UE, sollevando interrogativi sulla sicu",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/casellario-giudiziale-ue-ticino.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista storica di Bellinzona, Ticino con architettura affascinante al tramonto."
 },
 "datePublished": "2026-03-06T14:11:24+00:00",
 "dateModified": "2026-03-06T14:11:24+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/casellario-giudiziale-ue-ticino/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-salario-minimo-per-il-controprogetto-la-strada-e-in-discesa': {
 title: 'Salario minimo: il controprogetto è in discesa',
 description: 'Il Canton Ticino è vicino a un\'intesa sul salario minimo sociale, con una proposta che potrebbe essere discussa in Gran Consiglio ad aprile. L\'accordo prevede',
 keywords: 'frontalieri, ticino, svizzera, italia, salario, minimo, controprogetto, discesa',
 ogTitle: 'Salario minimo: il Canton Ticino verso un accordo',
 ogDescription: 'Il Canton Ticino è vicino a un\'intesa sul salario minimo sociale, con una proposta che potrebbe essere discussa in Gran Consiglio ad aprile. L\'accordo prevede',
 canonicalPath: '/articoli-frontaliere/salario-minimo-per-il-controprogetto-la-strada-e-in-discesa/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Salario minimo: il Canton Ticino verso un accordo",
 "description": "Il Canton Ticino è vicino a un'intesa sul salario minimo sociale, con una proposta che potrebbe essere discussa in Gran Consiglio ad aprile. L'accordo prevede",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/salario-minimo-per-il-controprogetto-la-strada-e-in-discesa.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Panoramica di Lugano, con il lago e gli edifici moderni."
 },
 "datePublished": "2026-03-06T16:10:57+00:00",
 "dateModified": "2026-03-06T16:10:57+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/salario-minimo-per-il-controprogetto-la-strada-e-in-discesa/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-tassa-salute-lombardia-frontalieri': {
 title: 'Tassa sulla salute: Lombardia non applicherà il',
 description: 'Scopri le ultime notizie sulla tassa sulla salute e l\'impatto per i frontalieri in Lombardia e Ticino. Dati aggiornati 2026 per frontalieri in Ticino.',
 keywords: 'frontalieri, ticino, svizzera, italia, tassa, sulla, salute, lombardia',
 ogTitle: 'Tassa sulla salute: Lombardia non applicherà il contributo?',
 ogDescription: 'Giacomo Zamperini chiarisce che se altre regioni non applicano la tassa sulla salute, la Lombardia seguirà lo stesso esempio.',
 canonicalPath: '/articoli-frontaliere/tassa-salute-lombardia-frontalieri/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Tassa sulla salute: Lombardia non applicherà il contributo?",
 "description": "Scopri le ultime notizie sulla tassa sulla salute e l'impatto per i frontalieri in Lombardia e Ticino. Dati aggiornati 2026 per frontalieri in Ticino.",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/tassa-salute-lombardia-frontalieri.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista panoramica del Lago di Lugano con montagne sullo sfondo."
 },
 "datePublished": "2026-03-06T18:10:25+00:00",
 "dateModified": "2026-03-06T18:10:25+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/tassa-salute-lombardia-frontalieri/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-franco-forte-problemi-economici': {
 title: 'Il franco forte: opportunità e sfide per il Ticino',
 description: 'L\'attuale forza del franco svizzero solleva interrogativi sull\'economia ticinese e il futuro dei frontalieri. Dati aggiornati 2026 per frontalieri in Ticino.',
 keywords: 'frontalieri, ticino, svizzera, italia, franco, forte, opportunità, sfide',
 ogTitle: 'Il franco forte: opportunità e sfide per il Ticino',
 ogDescription: 'L\'attuale forza del franco svizzero solleva interrogativi sull\'economia ticinese e il futuro dei frontalieri.',
 canonicalPath: '/articoli-frontaliere/franco-forte-problemi-economici/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Il franco forte: opportunità e sfide per il Ticino",
 "description": "L'attuale forza del franco svizzero solleva interrogativi sull'economia ticinese e il futuro dei frontalieri. Dati aggiornati 2026 per frontalieri in Ticino.",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/franco-forte-problemi-economici.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista panoramica di Bellinzona con i suoi castelli storici."
 },
 "datePublished": "2026-03-06T20:06:08+00:00",
 "dateModified": "2026-03-06T20:06:08+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/franco-forte-problemi-economici/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-carburante-prezzo-salito-opportunismo': {
 title: 'Aumento dei Prezzi della Benzina in Ticino: Opportunismo?',
 description: 'L\'aumento dei prezzi della benzina in Ticino è legato a dinamiche di mercato e opportunismo aziendale. Scopri di più. Dati aggiornati 2026 per frontalieri in',
 keywords: 'frontalieri, ticino, svizzera, italia, aumento, prezzi, benzina, opportunismo',
 ogTitle: 'Aumento Prezzo Benzina in Ticino',
 ogDescription: 'Scopri le cause dell\'aumento dei prezzi della benzina in Ticino e le implicazioni per i frontalieri.',
 canonicalPath: '/articoli-frontaliere/carburante-prezzo-salito-opportunismo/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Aumento dei Prezzi della Benzina in Ticino: Opportunismo?",
 "description": "L'aumento dei prezzi della benzina in Ticino è legato a dinamiche di mercato e opportunismo aziendale. Scopri di più. Dati aggiornati 2026 per frontalieri in",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/carburante-prezzo-salito-opportunismo.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista del Lago di Lugano con montagne circostanti, rappresentante l'influenza svizzera e italiana."
 },
 "datePublished": "2026-03-06T21:06:25+00:00",
 "dateModified": "2026-03-06T21:06:25+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/carburante-prezzo-salito-opportunismo/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-frontalieri-tassa-salute-teatro': {
 title: 'Frontalieri e tassa salute: cancellatela e basta',
 description: 'La Lombardia frena sulla tassa salute per i frontalieri, con riflessi sulla gestione politica e sociale del confine. Dati aggiornati 2026 per frontalieri in',
 keywords: 'frontalieri, ticino, svizzera, italia, tassa, salute, cancellatela, basta',
 ogTitle: 'Frontalieri e tassa salute: cancellatela e basta',
 ogDescription: 'La Lombardia frena sulla tassa salute per i frontalieri, con riflessi sulla gestione politica e sociale del confine.',
 canonicalPath: '/articoli-frontaliere/frontalieri-tassa-salute-teatro/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Frontalieri e tassa salute: cancellatela e basta",
 "description": "La Lombardia frena sulla tassa salute per i frontalieri, con riflessi sulla gestione politica e sociale del confine. Dati aggiornati 2026 per frontalieri in",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/frontalieri-tassa-salute-teatro.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista panoramica di Lugano con lago e montagne."
 },
 "datePublished": "2026-03-06T22:04:08+00:00",
 "dateModified": "2026-03-06T22:04:08+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/frontalieri-tassa-salute-teatro/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-disoccupazione-stabile-svizzera-2026': {
 title: 'Disoccupazione stabile al 3,2% in Svizzera: i dati di',
 description: 'La disoccupazione in Svizzera rimane al 3,2%. Scopri i dati e le implicazioni per il Canton Ticino. Dati aggiornati 2026 per frontalieri in Ticino.',
 keywords: 'frontalieri, ticino, svizzera, italia, disoccupazione, stabile, dati, febbraio',
 ogTitle: 'Disoccupazione stabile al 3,2% in Svizzera',
 ogDescription: 'Il mercato del lavoro in Svizzera e Ticino: tassi di disoccupazione e indennità.',
 canonicalPath: '/articoli-frontaliere/disoccupazione-stabile-svizzera-2026/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Disoccupazione stabile al 3,2% in Svizzera",
 "description": "La disoccupazione in Svizzera rimane al 3,2%. Scopri i dati e le implicazioni per il Canton Ticino. Dati aggiornati 2026 per frontalieri in Ticino.",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/disoccupazione-stabile-svizzera-2026.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista panoramica di Lugano con montagne sullo sfondo."
 },
 "datePublished": "2026-03-06T23:12:41+00:00",
 "dateModified": "2026-03-06T23:12:41+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/disoccupazione-stabile-svizzera-2026/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-dazi-usa-rimborsi-ritardi': {
 title: 'Dazi USA: Rimborsi in Ritardo, Cosa Succede ai',
 description: 'L\'agenzia della Dogana americana sta lavorando a un sistema di rimborsi per i dazi illegali, ma i frontalieri potrebbero dover attendere fino a un mese. Scopri',
 keywords: 'frontalieri, ticino, svizzera, italia, dazi, rimborsi, ritardo, cosa',
 ogTitle: 'Dazi USA: Rimborsi in Ritardo per i Frontalieri',
 ogDescription: 'L\'agenzia della Dogana americana sta lavorando a un sistema di rimborsi per i dazi illegali, ma i frontalieri potrebbero dover attendere fino a un mese. Scopri',
 canonicalPath: '/articoli-frontaliere/dazi-usa-rimborsi-ritardi/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Dazi USA: Rimborsi in Ritardo per i Frontalieri",
 "description": "L'agenzia della Dogana americana sta lavorando a un sistema di rimborsi per i dazi illegali, ma i frontalieri potrebbero dover attendere fino a un mese. Scopri",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/dazi-usa-rimborsi-ritardi.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Acquirenti soddisfatti escono da Foxtown, il famoso outlet di Mendrisio, con i loro acquisti."
 },
 "datePublished": "2026-03-06T23:56:51+00:00",
 "dateModified": "2026-03-06T23:56:51+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/dazi-usa-rimborsi-ritardi/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-votazioni-8-marzo-iniziativa-ssr-aperto': {
 title: 'Votazioni del 8 marzo: l’incerto sull’Iniziativa SSR in',
 description: 'Il 8 marzo i cittadini svizzeri si pronunceranno su quattro temi cruciali, con l’Iniziativa SSR ancora in bilico tra sì e no. Analisi e dettagli pratici per i f',
 keywords: 'frontalieri, ticino, svizzera, italia, votazioni, marzo, incerto, sull',
 ogTitle: 'Votazioni del 8 marzo: l’incerto sull’Iniziativa SSR in T',
 ogDescription: 'Il 8 marzo i cittadini svizzeri si pronunceranno su quattro temi cruciali, con l’Iniziativa SSR ancora in bilico tra sì e no. Analisi e dettagli pratici per i f',
 canonicalPath: '/articoli-frontaliere/votazioni-8-marzo-iniziativa-ssr-aperto/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Votazioni del 8 marzo: l’incerto sull’Iniziativa SSR in T",
 "description": "Il 8 marzo i cittadini svizzeri si pronunceranno su quattro temi cruciali, con l’Iniziativa SSR ancora in bilico tra sì e no. Analisi e dettagli pratici per i f",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/votazioni-8-marzo-iniziativa-ssr-aperto.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Valico di Gaggiolo in Ticino con vista sul confine italo-svizzero durante le votazioni del 8 marzo."
 },
 "datePublished": "2026-03-07T04:47:30+00:00",
 "dateModified": "2026-03-07T04:47:30+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/votazioni-8-marzo-iniziativa-ssr-aperto/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-ticino-spitex-contributo-pressione': {
 title: 'Ticino Spitex: Nuove tariffe e pressione sul settore',
 description: 'Dal 2026 nuove tariffe per le cure a domicilio in Ticino, con contributi utenti. Crescita volumi e sfide di sostenibilità per Cantone e Comuni. Dati aggiornati',
 keywords: 'frontalieri, ticino, svizzera, italia, spitex, nuove, tariffe, pressione',
 ogTitle: 'Ticino Spitex: Tariffe e Pressioni sul Settore',
 ogDescription: 'Dal 2026 nuove tariffe per le cure a domicilio in Ticino con contributi degli utenti. Crescita rapida del settore mette sotto pressione Cantone e Comuni.',
 canonicalPath: '/articoli-frontaliere/ticino-spitex-contributo-pressione/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Chiedi info su tariffe e contributi Spitex",
 "description": "Dal 2026 nuove tariffe per le cure a domicilio in Ticino, con contributi utenti. Crescita volumi e sfide di sostenibilità per Cantone e Comuni. Dati aggiornati",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/ticino-spitex-contributo-pressione.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Valico di Gaggiolo in Ticino con vista su Lugano e il Lago Maggiore"
 },
 "datePublished": "2026-03-07T06:05:59+00:00",
 "dateModified": "2026-03-07T06:05:59+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/ticino-spitex-contributo-pressione/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-stalking-swiss-2026-ticino': {
 title: 'Dal 2026: lo stalking diventa reato in Svizzera e Ticino',
 description: 'Dal 2026, la Svizzera ha inserito lo stalking tra i reati punibili penalmente. Un cambiamento che interessa anche il Canton Ticino e i frontalieri, con implicaz',
 keywords: 'frontalieri, ticino, svizzera, italia, stalking, diventa, reato, inserito',
 ogTitle: 'Dal 2026: lo stalking diventa reato in Svizzera e Ticino',
 ogDescription: 'Dal 2026, la Svizzera ha inserito lo stalking tra i reati punibili penalmente. Un cambiamento che interessa anche il Canton Ticino e i frontalieri, con implicaz',
 canonicalPath: '/articoli-frontaliere/stalking-swiss-2026-ticino/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Dal 2026: lo stalking diventa reato in Svizzera e Ticino",
 "description": "Dal 2026, la Svizzera ha inserito lo stalking tra i reati punibili penalmente. Un cambiamento che interessa anche il Canton Ticino e i frontalieri, con implicaz",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/stalking-swiss-2026-ticino.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Valico frontaliero in Ticino con controlli di sicurezza, scena realistica"
 },
 "datePublished": "2026-03-07T07:52:55+00:00",
 "dateModified": "2026-03-07T07:52:55+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/stalking-swiss-2026-ticino/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-pirati-strada-ticino-italiani-2026': {
 title: 'Ticino: Due automobilisti italiani tra i pirati della',
 description: 'Polizia cantonale di Ticino ferma due automobilisti italiani per violazioni gravi, tra cui velocità oltre il doppio dei limiti, in controlli tra gennaio e febbr',
 keywords: 'frontalieri, ticino, svizzera, italia, automobilisti, italiani, pirati, strada',
 ogTitle: 'Ticino: Due automobilisti italiani tra i pirati della str',
 ogDescription: 'Polizia cantonale di Ticino ferma due automobilisti italiani per violazioni gravi, tra cui velocità oltre il doppio dei limiti, in controlli tra gennaio e febbr',
 canonicalPath: '/articoli-frontaliere/pirati-strada-ticino-italiani-2026/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Ticino: Due automobilisti italiani tra i pirati della str",
 "description": "Polizia cantonale di Ticino ferma due automobilisti italiani per violazioni gravi, tra cui velocità oltre il doppio dei limiti, in controlli tra gennaio e febbr",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/pirati-strada-ticino-italiani-2026.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Auto in transito sul valico di Gaggiolo, confine tra Italia e Svizzera, con paesaggio ticinese sullo sfondo"
 },
 "datePublished": "2026-03-07T09:01:01+00:00",
 "dateModified": "2026-03-07T09:01:01+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/pirati-strada-ticino-italiani-2026/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-comuni-locarno-futuro-aggregazione': {
 title: 'Sette Comuni del Locarnese sul Futuro: Aggregazione o',
 description: 'Un laboratorio coinvolge Locarno, Losone, Minusio e altri per discutere sulla collaborazione regionale. La sfida: mantenere il benessere o restare indipendenti.',
 keywords: 'frontalieri, ticino, svizzera, italia, sette, comuni, locarnese, futuro',
 ogTitle: 'Sette Comuni del Locarnese sul Futuro: Aggregazione o Aut',
 ogDescription: 'Un laboratorio coinvolge Locarno, Losone, Minusio e altri per discutere sulla collaborazione regionale. La sfida: mantenere il benessere o restare indipendenti.',
 canonicalPath: '/articoli-frontaliere/comuni-locarno-futuro-aggregazione/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Sette Comuni del Locarnese sul Futuro: Aggregazione o Aut",
 "description": "Un laboratorio coinvolge Locarno, Losone, Minusio e altri per discutere sulla collaborazione regionale. La sfida: mantenere il benessere o restare indipendenti.",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/comuni-locarno-futuro-aggregazione.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Panorama di Locarno con Lago Maggiore e montagne, scena fotorealistica DSLR."
 },
 "datePublished": "2026-03-07T09:56:44+00:00",
 "dateModified": "2026-03-07T09:56:44+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/comuni-locarno-futuro-aggregazione/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-costi-cure-domicilio-ticino-2026': {
 title: 'Ticino: dal 2026 si pagherà per le cure a domicilio',
 description: 'Dal 1° aprile 2026 in Ticino entra in vigore la partecipazione ai costi per le cure a domicilio, con un contributo massimo di 15 franchi al giorno.',
 keywords: 'frontalieri, ticino, svizzera, italia, pagherà, cure, domicilio, aprile',
 ogTitle: 'Ticino: dal 2026 si pagherà per le cure a domicilio',
 ogDescription: 'Dal 1° aprile 2026 in Ticino entra in vigore la partecipazione ai costi per le cure a domicilio, con un contributo massimo di 15 franchi al giorno.',
 canonicalPath: '/articoli-frontaliere/costi-cure-domicilio-ticino-2026/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Ticino: dal 2026 si pagherà per le cure a domicilio",
 "description": "Dal 1° aprile 2026 in Ticino entra in vigore la partecipazione ai costi per le cure a domicilio, con un contributo massimo di 15 franchi al giorno.",
 "image": {
 "@type": "ImageObject", "acquireLicensePage": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "copyrightNotice": "© 2024–2026 Frontaliere Ticino. Tutti i diritti riservati.", "license": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" }, "creditText": "Frontaliere Ticino", "url": `${BASE_URL}/images/blog/costi-cure-domicilio-ticino-2026.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Infermiere che assiste una persona anziana a domicilio a Lugano, Ticino"
 },
 "datePublished": "2026-03-07T10:53:30+00:00",
 "dateModified": "2026-03-07T10:53:30+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/costi-cure-domicilio-ticino-2026/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-lugano-park-ride-bus-sovvenzioni-2026': {
 title: 'Lugano: Park and Ride poco usati, bus sovvenzionati in',
 description: 'Nel 2024 Lugano ha speso 1,2 milioni in sovvenzioni per abbonamenti bus, mentre i park and ride registrano scarsa frequentazione e alti costi. Dati aggiornati',
 keywords: 'frontalieri, ticino, svizzera, italia, lugano, park, ride, poco',
 ogTitle: 'Lugano: Park and Ride poco usati, bus sovvenzionati in cr',
 ogDescription: 'Nel 2024 Lugano ha speso 1,2 milioni in sovvenzioni per abbonamenti bus, mentre i park and ride registrano scarsa frequentazione e alti costi.',
 canonicalPath: '/articoli-frontaliere/lugano-park-ride-bus-sovvenzioni-2026/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Lugano: Park and Ride poco usati, bus sovvenzionati in cr",
 "description": "Nel 2024 Lugano ha speso 1,2 milioni in sovvenzioni per abbonamenti bus, mentre i park and ride registrano scarsa frequentazione e alti costi. Dati aggiornati",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/lugano-park-ride-bus-sovvenzioni-2026.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista urbana di Lugano con autobus e parcheggio park and ride poco utilizzato"
 },
 "datePublished": "2026-03-07T11:41:11+00:00",
 "dateModified": "2026-03-07T11:41:11+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/lugano-park-ride-bus-sovvenzioni-2026/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-crisi-turismo-golfo-persico': {
 title: 'Crisi in Medio Oriente: Impatto sul Turismo Svizzero',
 description: 'La crisi nel Golfo Persico modifica le rotte turistiche svizzere, con voli sospesi e carburante alle stelle. Scopri l\'impatto economico. Dati aggiornati 2026',
 keywords: 'frontalieri, ticino, svizzera, italia, crisi, medio, oriente, impatto',
 ogTitle: 'Crisi Medio Oriente: Impatto sul Turismo Svizzero',
 ogDescription: 'La crisi nel Golfo Persico sta modificando le rotte turistiche svizzere. Voli sospesi e carburante alle stelle: scopri l\'impatto economico.',
 canonicalPath: '/articoli-frontaliere/crisi-turismo-golfo-persico/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Crisi Medio Oriente: Impatto sul Turismo Svizzero",
 "description": "La crisi nel Golfo Persico modifica le rotte turistiche svizzere, con voli sospesi e carburante alle stelle. Scopri l'impatto economico. Dati aggiornati 2026",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/crisi-turismo-golfo-persico.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista panoramica del Lago di Lugano durante il tramonto, con riflessi sull'acqua."
 },
 "datePublished": "2026-03-07T13:54:36+00:00",
 "dateModified": "2026-03-07T13:54:36+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/crisi-turismo-golfo-persico/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-turisti-ticinesi-bloccati-medio-oriente': {
 title: 'Turisti ticinesi bloccati in Medio Oriente: «Soli e senza',
 description: 'Circa 400 turisti svizzeri rimangono bloccati in Medio Oriente senza comunicazioni ufficiali. Scopri di più su questa emergenza. Dati aggiornati 2026 per',
 keywords: 'frontalieri, ticino, svizzera, italia, turisti, ticinesi, bloccati, medio',
 ogTitle: 'Turisti ticinesi bloccati in Medio Oriente',
 ogDescription: 'Circa 400 turisti svizzeri rimangono bloccati in Medio Oriente senza comunicazioni ufficiali. Scopri di più su questa emergenza.',
 canonicalPath: '/articoli-frontaliere/turisti-ticinesi-bloccati-medio-oriente/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Turisti ticinesi bloccati in Medio Oriente: «Soli e senza risposte»",
 "description": "Circa 400 turisti svizzeri rimangono bloccati in Medio Oriente senza comunicazioni ufficiali. Scopri di più su questa emergenza. Dati aggiornati 2026 per",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/turisti-ticinesi-bloccati-medio-oriente.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Turisti svizzeri in attesa di informazioni in un valico di frontiera."
 },
 "datePublished": "2026-03-07T14:54:22+00:00",
 "dateModified": "2026-03-07T14:54:22+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/turisti-ticinesi-bloccati-medio-oriente/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-svizzeri-bloccati-medio-oriente': {
 title: '5.200 svizzeri bloccati in Medio Oriente',
 description: 'La guerra in Medio Oriente ha bloccato 5.200 cittadini svizzeri. Swiss ha organizzato un volo speciale per il rimpatrio. Dati aggiornati 2026 per frontalieri in',
 keywords: 'frontalieri, ticino, svizzera, italia, svizzeri, bloccati, medio, oriente',
 ogTitle: 'Svizzeri bloccati in Medio Oriente',
 ogDescription: 'La guerra in Medio Oriente ha bloccato 5.200 cittadini svizzeri. Swiss ha organizzato un volo speciale per il rimpatrio.',
 canonicalPath: '/articoli-frontaliere/svizzeri-bloccati-medio-oriente/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Svizzeri bloccati in Medio Oriente",
 "description": "La guerra in Medio Oriente ha bloccato 5.200 cittadini svizzeri. Swiss ha organizzato un volo speciale per il rimpatrio. Dati aggiornati 2026 per frontalieri in",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/svizzeri-bloccati-medio-oriente.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Volo di rimpatrio da Mascate, Oman, verso Zurigo, Svizzera."
 },
 "datePublished": "2026-03-07T15:51:15+00:00",
 "dateModified": "2026-03-07T15:51:15+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/svizzeri-bloccati-medio-oriente/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-ticino-prevenzione-incendi-scuole-2026': {
 title: 'Ticino rafforza la sicurezza nelle scuole dopo',
 description: 'Il DECS lavora su misure antincendio nelle scuole ticinesi dopo Crans-Montana. Consigli pratici e aggiornamenti. Dati aggiornati 2026 per frontalieri in Ticino.',
 keywords: 'frontalieri, ticino, svizzera, italia, rafforza, sicurezza, nelle, scuole',
 ogTitle: 'Ticino rafforza sicurezza scuole | Frontaliere Ticino',
 ogDescription: 'Il DECS lavora su misure antincendio nelle scuole ticinesi dopo Crans-Montana. Consigli pratici e aggiornamenti.',
 canonicalPath: '/articoli-frontaliere/ticino-prevenzione-incendi-scuole-2026/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Ticino rafforza la sicurezza nelle scuole dopo Crans-Montana",
 "description": "Il DECS lavora su misure antincendio nelle scuole ticinesi dopo Crans-Montana. Consigli pratici e aggiornamenti. Dati aggiornati 2026 per frontalieri in Ticino.",
 "image": {
 "@type": "ImageObject", "url": `${BASE_URL}/images/blog/ticino-prevenzione-incendi-scuole-2026.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Scuole di Ticino con segni di sicurezza antincendio. Vista aerea con montagne in sfondo."
 },
 "datePublished": "2026-03-07T17:00:20+00:00",
 "dateModified": "2026-03-07T17:00:20+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/ticino-prevenzione-incendi-scuole-2026/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-varese-india-export-2026': {
 title: 'Varese: Export India Cresce del 46% | Frontaliere',
 description: 'Le esportazioni della provincia varesina verso l’India sono aumentate del 46,2% nel 2025, superando i 129 milioni di euro. Dati aggiornati 2026 per frontalieri',
 keywords: 'frontalieri, ticino, svizzera, italia, varese, punta, oriente, export',
 ogTitle: 'Varese: Export India Cresce del 46% | Frontaliere',
 ogDescription: 'Le esportazioni della provincia varesina verso l’India sono aumentate del 46,2% nel 2025, superando i 129 milioni di euro.',
 canonicalPath: '/articoli-frontaliere/varese-india-export-2026/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Varese punta a Oriente: l’export verso l’India cresce del 46%",
 "description": "Le esportazioni della provincia varesina verso l’India sono aumentate del 46,2% nel 2025, superando i 129 milioni di euro. Dati aggiornati 2026 per frontalieri",
 "image": {
 "@type": "ImageObject", "acquireLicensePage": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "copyrightNotice": "© 2024–2026 Frontaliere Ticino. Tutti i diritti riservati.", "license": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" }, "creditText": "Frontaliere Ticino", "url": `${BASE_URL}/images/blog/varese-india-export-2026.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Impresa varesina che esporta macchinari e prodotti chimici in India. Vista panoramica dal Lago di Lugano."
 },
 "datePublished": "2026-03-07T17:48:07+00:00",
 "dateModified": "2026-03-07T17:48:07+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/varese-india-export-2026/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-autotrasporto-rincari-confine-2026': {
 title: 'Rincari carburante: rischio fermo autotrasportatori al',
 description: 'Aumenti di carburante segnalati a marzo 2026: +0,30 €/l in 3 giorni. CNA Fita parla di speculazione e chiede credito d\'imposta. Impatti su Brogeda e Chiasso.',
 keywords: 'frontalieri, ticino, svizzera, italia, rincari, carburante, rischio, fermo',
 ogTitle: 'Rincari carburante e rischio fermo autotrasportatori al',
 ogDescription: 'CNA Fita denuncia speculazione: aumento 0,30 €/l in 3 giorni; per 100.000 km/anno aggravio >13.000 euro. Misure richieste al Governo.',
 canonicalPath: '/articoli-frontaliere/autotrasporto-rincari-confine-2026/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Economia - Carburanti: allarme autotrasportatori, CNA Fita parla di",
 "description": "Aumenti di carburante segnalati a marzo 2026: +0,30 €/l in 3 giorni. CNA Fita parla di speculazione e chiede credito d'imposta. Impatti su Brogeda e Chiasso.",
 "image": {
 "@type": "ImageObject", "acquireLicensePage": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "copyrightNotice": "© 2024–2026 Frontaliere Ticino. Tutti i diritti riservati.", "license": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" }, "creditText": "Frontaliere Ticino", "url": `${BASE_URL}/images/blog/autotrasporto-rincari-confine-2026.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Camion parcheggiato vicino al valico di Chiasso con vista sul paesaggio del Ticino al tramonto"
 },
 "datePublished": "2026-03-08T10:57:24+00:00",
 "dateModified": "2026-03-08T10:57:24+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/autotrasporto-rincari-confine-2026/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-carburanti-rincari-confine-ticino': {
 title: 'Rincaro carburanti: che impatto sui frontalieri ticinesi',
 description: 'Benzina oltre 1,8 €/l in alcune regioni italiane: impatto sui frontalieri Ticino-Lombardia e consigli pratici per risparmiare. Dati aggiornati 2026 per',
 keywords: 'frontalieri, ticino, svizzera, italia, rincaro, carburanti, impatto, ticinesi',
 ogTitle: 'Rincaro carburanti: impatto sui frontalieri ticinesi',
 ogDescription: 'Prezzi in Italia in rialzo (benzina >1,8 €/l); cosa cambia per chi lavora tra Canton Ticino e Lombardia e come ridurre i costi.',
 canonicalPath: '/articoli-frontaliere/carburanti-rincari-confine-ticino/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Carburanti, l'ondata di rincari continua: schizzano i prezzi per benzina",
 "description": "Benzina oltre 1,8 €/l in alcune regioni italiane: impatto sui frontalieri Ticino-Lombardia e consigli pratici per risparmiare. Dati aggiornati 2026 per",
 "image": {
 "@type": "ImageObject", "acquireLicensePage": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "copyrightNotice": "© 2024–2026 Frontaliere Ticino. Tutti i diritti riservati.", "license": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" }, "creditText": "Frontaliere Ticino", "url": `${BASE_URL}/images/blog/carburanti-rincari-confine-ticino.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Stazione di servizio al confine Ticino-Lombardia con auto in attesa e cartelloni prezzi al mattino"
 },
 "datePublished": "2026-03-08T11:45:19+00:00",
 "dateModified": "2026-03-08T11:45:19+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/carburanti-rincari-confine-ticino/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-votazioni-imposizione-ticino-2026': {
 title: 'Voti 8 marzo: No al taglio canone, Sì all\'imposizione | Frontaliere Ticino',
 description: 'Primi spogli dell\'8 marzo: Ticino orientato verso il No all\'iniziativa \'200 franchi bastano\' e un possibile Sì per l\'imposizione individuale; analisi e',
 keywords: 'frontalieri, ticino, svizzera, italia, voti, marzo, taglio, canone',
 ogTitle: 'Voti 8 marzo: No canone e Sì all\'imposizione individuale',
 ogDescription: 'Primi risultati del voto del 8 marzo 2026: tendenze su canone, imposizione individuale, contante e Fondo clima. Impatti per il Ticino e per i frontalieri.',
 canonicalPath: '/articoli-frontaliere/votazioni-imposizione-ticino-2026/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Un chiaro No ai '200 franchi bastano', si profila un Sì per",
 "description": "Primi spogli dell'8 marzo: Ticino orientato verso il No all'iniziativa '200 franchi bastano' e un possibile Sì per l'imposizione individuale; analisi e",
 "image": {
 "@type": "ImageObject", "acquireLicensePage": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "copyrightNotice": "© 2024–2026 Frontaliere Ticino. Tutti i diritti riservati.", "license": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" }, "creditText": "Frontaliere Ticino", "url": `${BASE_URL}/images/blog/votazioni-imposizione-ticino-2026.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Elettori davanti a un seggio a Bellinzona con bandiere svizzere e scatole per le schede, luce invernale naturale."
 },
 "datePublished": "2026-03-08T13:59:41+00:00",
 "dateModified": "2026-03-08T13:59:41+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/votazioni-imposizione-ticino-2026/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-imposizione-individuale-ticino-2026': {
 title: 'Svizzera: tassazione individuale, cosa cambia per il',
 description: 'La Svizzera approva la tassazione individuale (08.03.2026). Cosa cambia per frontalieri e Comuni in Ticino: deduzioni figli, dichiarazioni, passi pratici.',
 keywords: 'frontalieri, ticino, svizzera, italia, tassazione, individuale, cosa, cambia',
 ogTitle: 'Tassazione individuale: impatto Ticino',
 ogDescription: 'Il voto del 08.03.2026 introduce l\'imposizione individuale: guida per frontalieri, Comuni e datori di lavoro in Ticino.',
 canonicalPath: '/articoli-frontaliere/imposizione-individuale-ticino-2026/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Svizzera: svolta fiscale con l'imposizione individuale, effetti per il",
 "description": "La Svizzera approva la tassazione individuale (08.03.2026). Cosa cambia per frontalieri e Comuni in Ticino: deduzioni figli, dichiarazioni, passi pratici.",
 "image": {
 "@type": "ImageObject", "acquireLicensePage": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "copyrightNotice": "© 2024–2026 Frontaliere Ticino. Tutti i diritti riservati.", "license": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" }, "creditText": "Frontaliere Ticino", "url": `${BASE_URL}/images/blog/imposizione-individuale-ticino-2026.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Veduta fotorealistica di Lugano con pendolare sul lungolago e skyline al mattino"
 },
 "datePublished": "2026-03-08T15:03:13+00:00",
 "dateModified": "2026-03-08T15:03:13+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/imposizione-individuale-ticino-2026/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 'blog-no-iniziativa-antidumping-ticino': {
 title: 'Ticino: No all\'iniziativa antidumping, soddisfazione per | Frontaliere Ticino',
 description: 'Il Consiglio di Stato del Ticino approva il rifiuto dell\'iniziativa antidumping e della riduzione del canone SSR. Dati aggiornati 2026 per frontalieri in',
 keywords: 'frontalieri, ticino, svizzera, italia, iniziativa, antidumping, soddisfazione, consiglio',
 ogTitle: 'No all\'iniziativa antidumping | Frontaliere Ticino',
 ogDescription: 'Il Consiglio di Stato del Ticino si soddisfa per il rifiuto dell\'iniziativa antidumping e per il canone SSR.',
 canonicalPath: '/articoli-frontaliere/no-iniziativa-antidumping-ticino/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Ticino: No all'iniziativa antidumping e al canone a 200",
 "description": "Il Consiglio di Stato del Ticino approva il rifiuto dell'iniziativa antidumping e della riduzione del canone SSR. Dati aggiornati 2026 per frontalieri in",
 "image": {
 "@type": "ImageObject", "acquireLicensePage": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "copyrightNotice": "© 2024–2026 Frontaliere Ticino. Tutti i diritti riservati.", "license": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" }, "creditText": "Frontaliere Ticino", "url": `${BASE_URL}/images/blog/no-iniziativa-antidumping-ticino.webp`,
 "width": 1344,
 "height": 756,
 "caption": "Vista panoramica di Lugano con lago e montagne."
 },
 "datePublished": "2026-03-08T15:50:38+00:00",
 "dateModified": "2026-03-08T15:50:38+00:00",
 "inLanguage": "it",
 "author": {"@id": "https://frontaliereticino.ch/#organization"},
 "publisher": {"@id": "https://frontaliereticino.ch/#organization"},
 "mainEntityOfPage": `${BASE_URL}/articoli-frontaliere/no-iniziativa-antidumping-ticino/`,
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true
 }
 },

 guidaCompleta: {
 title: 'Lavoro frontaliere Svizzera 2026: permesso G, tasse e netto',
 description: 'Guida lavoro frontaliere Svizzera-Italia 2026: permesso G, Nuovo Accordo, netto, AVS/LPP, LAMal e dichiarazione dei redditi.',
 keywords: 'lavoro frontaliere svizzera 2026, guida completa frontaliere, permesso G svizzera, nuovo accordo frontalieri, imposta alla fonte ticino, frontaliere italia svizzera, lavorare in svizzera dall italia, tassazione frontalieri 2026, assicurazione LAMal frontalieri, pendolare svizzera italia',
 ogTitle: 'Guida Completa al Lavoro Frontaliere in Svizzera 2026',
 ogDescription: 'La guida definitiva per frontalieri Svizzera-Italia: permessi, tasse, previdenza, sanità, trasporti e dichiarazione dei redditi. Aggiornata 2026.',
 canonicalPath: '/guida-frontaliere/guida-completa-lavoro-frontaliere-svizzera-2026/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Lavoro Frontaliere Svizzera 2026: Permesso G, Tasse e Stipendio Netto",
 "description": "La guida definitiva per lavoratori frontalieri Italia-Svizzera: permesso G, regime fiscale nuovo accordo, contributi sociali AVS/LPP, assicurazione LAMal, pendolarismo e dichiarazione dei redditi.",
 "url": `${BASE_URL}/guida-frontaliere/guida-completa-lavoro-frontaliere-svizzera-2026/`,
 "datePublished": "2026-03-31T08:00:00+02:00",
 "dateModified": "2026-03-31T08:00:00+02:00",
 "inLanguage": "it",
 "author": { "@id": "https://frontaliereticino.ch/#organization" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "mainEntityOfPage": `${BASE_URL}/guida-frontaliere/guida-completa-lavoro-frontaliere-svizzera-2026/`,
 "image": {
 "@type": "ImageObject", "acquireLicensePage": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "copyrightNotice": "© 2024–2026 Frontaliere Ticino. Tutti i diritti riservati.", "license": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" }, "creditText": "Frontaliere Ticino", "url": `${BASE_URL}/og-guida-frontaliere.png`,
 "width": 1200,
 "height": 630
 },
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true,
 "wordCount": 3500,
 "about": [
 { "@type": "Thing", "name": "Lavoro frontaliere", "sameAs": "https://it.wikipedia.org/wiki/Lavoratore_frontaliero" },
 { "@type": "Thing", "name": "Canton Ticino", "sameAs": "https://it.wikipedia.org/wiki/Canton_Ticino" },
 { "@type": "Thing", "name": "Imposta alla fonte", "sameAs": "https://it.wikipedia.org/wiki/Imposta_alla_fonte" }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Quali sono i requisiti del permesso G per i frontalieri UE/AELS?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per lavorare come frontaliere in Svizzera serve: cittadinanza UE/AELS, residenza in uno Stato UE/AELS, un contratto di lavoro con datore svizzero e il permesso G rilasciato dal Cantone. Il permesso G vale 5 anni con contratto a tempo indeterminato o superiore a un anno."
 }
 },
 {
 "@type": "Question",
 "name": "Come funziona la tassazione dei frontalieri con l’accordo fiscale Italia-Svizzera del 2020?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’aliquota ordinaria dell’imposta alla fonte; l’Italia tassa il reddito concedendo il credito per l’imposta svizzera. L’80% non è una ripartizione del gettito tra i due Paesi. I vecchi frontalieri che soddisfano l’articolo 9 mantengono la tassazione esclusiva svizzera sul salario interessato. Il regime non termina automaticamente nel 2033 o nel 2034: il 2033 è l’ultimo anno fiscale dei ristorni svizzeri all’Italia. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Quanto costa l'assicurazione sanitaria LAMal per i frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per i frontalieri residenti in Italia valgono i premi LAMal del Paese di domicilio, non quelli del Cantone di lavoro. La tabella ufficiale UFSP 2027 per l’Italia riporta 14 assicuratori e premi distinti per età e infortuni. Per adulti da 26 anni, senza infortuni, dal 1° gennaio 2027 i premi mensili vanno da CHF 306.90 a CHF 509.40 (nel 2026: da CHF 279 a CHF 487.20); la franchigia ordinaria è CHF 300 (CHF 0 per bambini). Non si possono scegliere franchigie opzionali o modelli HMO/Telmed. Fonte: https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf (2027), https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf (2026)"
 }
 },
 {
 "@type": "Question",
 "name": "I frontalieri devono fare la dichiarazione dei redditi in Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per i nuovi frontalieri fiscali il salario svizzero è imponibile anche in Italia, con credito per le imposte svizzere. I vecchi qualificati dall’articolo 9 sono esenti sul salario coperto dal regime, ma possono avere obblighi italiani per altri redditi o monitoraggio. Lo status dipende dai requisiti fiscali e dall’attività qualificante tra il 31 dicembre 2018 e il 17 luglio 2023, non soltanto dall’ultima assunzione. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Quanti frontalieri lavorano in Canton Ticino e quanto guadagnano?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Circa 79.000 frontalieri pendolano quotidianamente dall'Italia al Canton Ticino (USTAT, I trimestre 2026), rappresentando circa il 32% della forza lavoro cantonale. In Ticino la mediana lorda a tempo pieno è di CHF 5.708 al mese (UST, struttura dei salari 2024, settore privato e pubblico, tutti i lavoratori e non solo i frontalieri). I settori principali sono manifattura, costruzioni, finanza, sanità, ospitalità e IT. Negli ultimi due anni il numero è in lieve calo (-0,5% su base annua nel I trimestre 2026, USTAT)."
 }
 }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "HowTo",
 "name": "Come diventare frontaliere: guida passo-passo",
 "description": "Tutti i passaggi necessari per iniziare a lavorare come frontaliere in Svizzera dall'Italia, dal contratto al primo stipendio.",
 "totalTime": "P60D",
 "step": [
 {
 "@type": "HowToStep",
 "position": 1,
 "name": "Trovare un lavoro in Svizzera",
 "text": "Cerca offerte di lavoro in Canton Ticino su portali specializzati (jobs.ch, jobscout24.ch, LinkedIn). Il Ticino offre circa 79.000 posizioni frontaliere nei settori manifattura, finanza, IT, sanita e costruzioni.",
 "url": `${BASE_URL}/cerca-lavoro-ticino/`
 },
 {
 "@type": "HowToStep",
 "position": 2,
 "name": "Firmare il contratto di lavoro",
 "text": "Firma il contratto con il datore di lavoro svizzero. Verifica che includa: salario lordo annuo, percentuale di impiego, data di inizio, contributi LPP e assicurazioni. Il datore avvia la richiesta del permesso G."
 },
 {
 "@type": "HowToStep",
 "position": 3,
 "name": "Ottenere il permesso G",
 "text": "Il datore di lavoro richiede il permesso G presso l'ufficio della migrazione cantonale. Per cittadini UE il rilascio avviene in 5-10 giorni lavorativi. Si puo iniziare a lavorare con la ricevuta della richiesta.",
 "url": `${BASE_URL}/guida-frontaliere/permessi-di-lavoro/`
 },
 {
 "@type": "HowToStep",
 "position": 4,
 "name": "Scegliere l'assicurazione sanitaria",
 "text": "Entro 3 mesi dall'inizio del lavoro, scegli tra LAMal svizzera (UFSP 2027 per residenti in Italia: 306.90-509.40 CHF/mese per adulti da 26 anni, senza infortuni) e SSN italiano. La scelta non si modifica liberamente; verifica eventuali nuovi eventi con il Cantone di lavoro. Confronta i premi su frontaliereticino.ch.",
 "url": `${BASE_URL}/compara-servizi/confronta-casse-malati/`
 },
 {
 "@type": "HowToStep",
 "position": 5,
 "name": "Aprire un conto bancario svizzero",
 "text": "Apri un conto in Svizzera (PostFinance, Raiffeisen, UBS) per ricevere lo stipendio in CHF. Servono permesso G, contratto di lavoro e documento d'identita.",
 "url": `${BASE_URL}/compara-servizi/confronta-banche/`
 },
 {
 "@type": "HowToStep",
 "position": 6,
 "name": "Organizzare il pendolarismo",
 "text": "Pianifica il tragitto casa-lavoro: auto (costo medio 300-500 EUR/mese), treno TILO, o combinazione. Verifica i tempi ai valichi di confine nelle ore di punta (6:30-8:30 e 17:00-18:30).",
 "url": `${BASE_URL}/guida-frontaliere/costo-auto-pendolare/`
 },
 {
 "@type": "HowToStep",
 "position": 7,
 "name": "Comprendere il regime fiscale",
 "text": "Informati sul regime fiscale applicabile: vecchio o nuovo accordo, imposta alla fonte svizzera, eventuale IRPEF italiana, franchigia 10.000 EUR e credito d'imposta. Usa il simulatore gratuito per calcolare il tuo netto.",
 "url": `${BASE_URL}/calcola-stipendio/`
 },
 {
 "@type": "HowToStep",
 "position": 8,
 "name": "Presentare la dichiarazione dei redditi",
 "text": "Verifica gli obblighi e le scadenze italiane per il tuo status. In Svizzera distingui un errore di trattenuta dalla TOU, esclusa per i frontalieri fiscali dell’accordo Italia–Svizzera.",
 "url": `${BASE_URL}/tasse-e-pensione/dichiarazione-redditi/`
 }
 ]
 }
 ]
 },

 'tassazione-hub': {
 title: 'Tassazione Frontalieri Svizzera 2026: Guida Completa',
 description: 'Tassazione frontalieri Italia-Svizzera 2026: nuovo accordo, doppia imposizione, aliquote Ticino, deduzioni, permesso G/B e dichiarazione redditi.',
 keywords: 'tassazione svizzera, tassazione frontalieri svizzera, doppia tassazione svizzera, permesso g, nuovo accordo frontalieri, tassazione nuovi frontalieri 2023, aliquote imposta alla fonte ticino 2026, franchigia 10000 euro frontalieri, credito imposta frontalieri, irpef frontalieri',
 ogTitle: 'Tassazione Frontalieri Svizzera 2026 — Guida Completa',
 ogDescription: 'Tutto sulla tassazione dei frontalieri nel 2026: nuovo accordo Italia-Svizzera, doppia imposizione, permesso G vs B, aliquote Ticino, deduzioni fiscali e dichiarazione redditi.',
 canonicalPath: '/guida-tassazione-frontalieri-2026/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Tassazione Frontalieri Svizzera 2026: Guida Completa",
 "description": "Guida esaustiva alla tassazione dei frontalieri Italia-Svizzera nel 2026: Nuovo Accordo del 17 luglio 2023, doppia imposizione, confronto permesso G vs B, aliquote d'imposta alla fonte Ticino, deduzioni fiscali, casi particolari e dichiarazione dei redditi.",
 "url": `${BASE_URL}/guida-tassazione-frontalieri-2026/`,
 "datePublished": "2026-04-22T08:00:00+02:00",
 "dateModified": "2026-04-22T08:00:00+02:00",
 "inLanguage": "it",
 "author": { "@id": "https://frontaliereticino.ch/#organization" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "mainEntityOfPage": `${BASE_URL}/guida-tassazione-frontalieri-2026/`,
 "image": {
 "@type": "ImageObject", "acquireLicensePage": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "copyrightNotice": "© 2024–2026 Frontaliere Ticino. Tutti i diritti riservati.", "license": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini", "creator": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino", "url": "https://frontaliereticino.ch/" }, "creditText": "Frontaliere Ticino", "url": `${BASE_URL}/og-guida-frontaliere.png`,
 "width": 1200,
 "height": 630
 },
 "speakable": { "@type": "SpeakableSpecification", "cssSelector": ["article h1", "article h2", "article p"] },
 "isAccessibleForFree": true,
 "wordCount": 2800,
 "about": [
 { "@type": "Thing", "name": "Tassazione frontalieri", "sameAs": "https://it.wikipedia.org/wiki/Lavoratore_frontaliero" },
 { "@type": "Thing", "name": "Imposta alla fonte", "sameAs": "https://it.wikipedia.org/wiki/Imposta_alla_fonte" },
 { "@type": "Thing", "name": "Doppia imposizione", "sameAs": "https://it.wikipedia.org/wiki/Doppia_imposizione" },
 { "@type": "Thing", "name": "Canton Ticino", "sameAs": "https://it.wikipedia.org/wiki/Canton_Ticino" }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Qual è la differenza fiscale tra vecchi e nuovi frontalieri secondo l’accordo del 2020?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’aliquota ordinaria dell’imposta alla fonte; l’Italia tassa il reddito concedendo il credito per l’imposta svizzera. L’80% non è una ripartizione del gettito tra i due Paesi. I vecchi frontalieri che soddisfano l’articolo 9 mantengono la tassazione esclusiva svizzera sul salario interessato. Il regime non termina automaticamente nel 2033 o nel 2034: il 2033 è l’ultimo anno fiscale dei ristorni svizzeri all’Italia. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Come si evita la doppia imposizione fiscale Italia-Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "La doppia imposizione è evitata grazie all'Accordo CH-IT del 23 dicembre 2020 (RS 0.642.045.43), che stabilisce la tassazione concorrente per i nuovi frontalieri: il reddito svizzero viene tassato in entrambi i paesi, ma l'Italia concede un credito d'imposta pari alle imposte versate in Svizzera, fino a concorrenza dell'IRPEF dovuta sulla quota di reddito estero. Inoltre, i primi 10.000 EUR di reddito svizzero sono esenti da IRPEF (franchigia)."
 }
 },
 {
 "@type": "Question",
 "name": "Quali sono le aliquote dell'imposta alla fonte in Canton Ticino nel 2026?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Le tariffe dipendono dalla categoria applicabile e dalla situazione personale. I nuovi frontalieri fiscali qualificati utilizzano le tariffe previste per il regime ordinario con l'aliquota dell'80%; il regime transitorio ha tabelle distinte. Consulta il tariffario ufficiale dell'anno."
 }
 },
 {
 "@type": "Question",
 "name": "Quale permesso conviene: G o B per motivi fiscali?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il permesso G prevede domicilio all’estero e rientro almeno settimanale; il B è un permesso di dimora in Svizzera. Il titolo di soggiorno non determina da solo le imposte: per il G occorre distinguere vecchi frontalieri fiscalmente qualificati, nuovi e lavoratori fuori dai requisiti dell’accordo. Confronta residenza effettiva, reddito e costi familiari senza una soglia salariale universale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Quali deduzioni fiscali possono richiedere i frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Non esiste un elenco di deduzioni aggiuntive applicabile a tutti i frontalieri. Occorre distinguere la dichiarazione italiana, il regime svizzero e la correzione di errori nella trattenuta. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Come si calcola il credito d'imposta per le tasse pagate in Svizzera?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il credito è il minore tra l'imposta svizzera pagata in via definitiva e la quota di IRPEF relativa al reddito svizzero. La franchigia di 10.000 euro (art. 4 della legge 83/2023) si toglie dal reddito prima del calcolo. Nel modello 730 il credito va nel quadro G, rigo G4; nel modello Redditi Persone fisiche va nel quadro CE."
 }
 },
 {
 "@type": "Question",
 "name": "Quali sono i casi particolari: telelavoro, lavoro in più cantoni, pensionati?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il telelavoro è regolato dal Protocollo di modifica firmato il 30 maggio e il 6 giugno 2024, in vigore dal 9 febbraio 2026 e applicabile dal 1° gennaio 2024: fino al 25% dell'attività dal domicilio in Italia senza perdita dello statuto di frontaliere. Lavoro in più cantoni: la tassazione segue il luogo di svolgimento prevalente dell'attività. Pensionati frontalieri: le rendite AVS/AI e LPP sono tassate in Italia (con convenzione contro doppia imposizione). Oltre il 25% di telelavoro le conseguenze non sono disciplinate dal Protocollo e vanno verificate caso per caso."
 }
 },
 {
 "@type": "Question",
 "name": "Quali sono gli errori fiscali più comuni dei frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Confondere permesso e status fiscale, applicare automaticamente franchigie o deduzioni e presumere un rimborso svizzero può produrre conteggi errati. Verifica separatamente gli obblighi nei due Paesi e conserva certificato di salario e attestazioni delle imposte. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Come si compila la dichiarazione dei redditi per frontalieri nel 2026?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Parti dal certificato di salario e dalle attestazioni dell’imposta svizzera, poi verifica regime, reddito imponibile, franchigia e credito d’imposta secondo le istruzioni italiane dell’anno. Non presumere che una ricevuta TOU sia un documento richiesto a ogni frontaliere. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Come funziona il regime dei vecchi frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’aliquota ordinaria dell’imposta alla fonte; l’Italia tassa il reddito concedendo il credito per l’imposta svizzera. L’80% non è una ripartizione del gettito tra i due Paesi. I vecchi frontalieri che soddisfano l’articolo 9 mantengono la tassazione esclusiva svizzera sul salario interessato. Il regime non termina automaticamente nel 2033 o nel 2034: il 2033 è l’ultimo anno fiscale dei ristorni svizzeri all’Italia. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "Quali regole fiscali si applicano dal 2024 con l’accordo del 2020?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’aliquota ordinaria dell’imposta alla fonte; l’Italia tassa il reddito concedendo il credito per l’imposta svizzera. L’80% non è una ripartizione del gettito tra i due Paesi. I vecchi frontalieri che soddisfano l’articolo 9 mantengono la tassazione esclusiva svizzera sul salario interessato. Il regime non termina automaticamente nel 2033 o nel 2034: il 2033 è l’ultimo anno fiscale dei ristorni svizzeri all’Italia. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf"
 }
 }
 ]
 },
 {
 "@context": "https://schema.org",
 "@type": "BreadcrumbList",
 "itemListElement": [
 {
 "@type": "ListItem",
 "position": 1,
 "name": "Home",
 "item": `${BASE_URL}/`
 },
 {
 "@type": "ListItem",
 "position": 2,
 "name": "Tassazione Frontalieri 2026",
 "item": `${BASE_URL}/guida-tassazione-frontalieri-2026/`
 }
 ]
 }
 ]
 },

 'sindacati': {
 title: 'Sindacati Frontalieri Svizzera: Costi, Sedi e Tutele',
 description: 'UNIA, Syndicom, SEV, OCST: sindacati per frontalieri in Ticino. Costi, sedi, servizi legali, CCL e assistenza su licenziamento, busta paga e controversie.',
 keywords: 'sindacati frontalieri, unia ticino, ocst, syndicom, sev, sindacato svizzero, contratto collettivo, ccl, diritti lavoratori frontalieri, assistenza legale',
 ogTitle: 'Sindacati per Frontalieri in Ticino — Guida Completa',
 ogDescription: 'UNIA, Syndicom, SEV, OCST: costi, sedi e servizi per frontalieri. Consulenza legale, contratti collettivi e tutela dei diritti.',
 canonicalPath: '/sindacati-frontalieri/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "CollectionPage",
 "name": "Sindacati per Frontalieri in Svizzera",
 "url": `${BASE_URL}/sindacati-frontalieri/`,
 "description": "Guida ai principali sindacati svizzeri per lavoratori frontalieri: UNIA, Syndicom, SEV, OCST. Costi, servizi e contatti Ticino.",
 "inLanguage": "it",
 "mainEntity": {
 "@type": "ItemList",
 "numberOfItems": 4,
 "itemListElement": [
 { "@type": "ListItem", "position": 1, "name": "UNIA — Sindacato svizzero", "url": "https://www.unia.ch/it" },
 { "@type": "ListItem", "position": 2, "name": "Syndicom — Media e comunicazione", "url": "https://syndicom.ch/it" },
 { "@type": "ListItem", "position": 3, "name": "SEV — Sindacato del personale dei trasporti", "url": "https://sev-online.ch/it" },
 { "@type": "ListItem", "position": 4, "name": "OCST — Organizzazione Cristiano-Sociale Ticinese", "url": "https://www.ocst.com" }
 ]
 }
 }
 ],
 },

 'chi-siamo': {
 title: 'Chi Siamo — Frontaliere Ticino: la Guida dei Frontalieri',
 description: 'Scopri chi siamo: Frontaliere Ticino è la piattaforma informativa di riferimento per i lavoratori frontalieri italiani in Svizzera. Tassazione, permessi.',
 keywords: 'frontaliere ticino, chi siamo, piattaforma frontalieri, lavoratori transfrontalieri svizzera italia',
 ogTitle: 'Chi Siamo — Frontaliere Ticino: La Guida per i Lavoratori Frontalieri',
 ogDescription: 'Piattaforma informativa per frontalieri italiani in Svizzera: tassazione, permessi, lavoro, sanità e aggiornamenti normativi.',
 canonicalPath: '/chi-siamo/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "AboutPage",
 "name": "Chi Siamo — Frontaliere Ticino",
 "url": `${BASE_URL}/chi-siamo/`,
 "mainEntity": { "@id": `${BASE_URL}/#organization` },
 "description": "Piattaforma informativa per frontalieri italiani in Svizzera",
 "inLanguage": "it"
 },
  {
  "@context": "https://schema.org",
  "@type": "Person",
  "@id": `${BASE_URL}/chi-siamo/#responsabile`,
  "name": "Valerie Linc",
  "jobTitle": "CEO",
  "sameAs": ["https://www.linkedin.com/in/valerie-linc-543715174/"],
  "worksFor": { "@id": `${BASE_URL}/#organization` }
  },
  {
  "@context": "https://schema.org",
  "@type": "Organization",
  "@id": "https://frontaliereticino.ch/#organization",
  "additionalType": "https://schema.org/NewsMediaOrganization",
  "name": "Frontaliere Ticino",
  "url": "https://frontaliereticino.ch/",
  "sameAs": [
   "https://www.facebook.com/frontaliereticino/",
   "https://www.linkedin.com/company/frontaliere-ticino/",
   "https://www.instagram.com/frontaliereticino/",
   "https://www.tiktok.com/@frontaliereticino",
   "https://www.threads.com/@frontaliereticino",
   "https://www.youtube.com/@frontaliereticino"
  ],
  "logo": {
   "@type": "ImageObject",
   "contentUrl": "https://frontaliereticino.ch/icons/icon-512x512.png",
   "url": "https://frontaliereticino.ch/icons/icon-512x512.png",
   "acquireLicensePage": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini",
   "copyrightNotice": "© 2024–2026 Frontaliere Ticino. Tutti i diritti riservati.",
   "license": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini",
   "creator": {
    "@type": "Organization",
    "@id": "https://frontaliereticino.ch/#organization",
    "name": "Frontaliere Ticino",
    "url": "https://frontaliereticino.ch/"
   },
   "creditText": "Frontaliere Ticino",
   "width": 512,
   "height": 512
  },
  "foundingDate": "2024",
  "contactPoint": {
   "@type": "ContactPoint",
   "contactType": "customer support",
   "url": "https://frontaliereticino.ch/contattaci/",
   "availableLanguage": [
    "Italian",
    "English",
    "German",
    "French"
   ]
  },
  "areaServed": [
   {
    "@type": "Country",
    "name": "Switzerland"
   },
   {
    "@type": "Country",
    "name": "Italy"
   }
  ],
  "correctionsPolicy": "https://frontaliereticino.ch/correzioni/",
  "ethicsPolicy": "https://frontaliereticino.ch/chi-siamo/#standard-giornalistici",
  "ownershipFundingInfo": "https://frontaliereticino.ch/chi-siamo/#finanziamento",
  "masthead": "https://frontaliereticino.ch/chi-siamo/#team",
  "verificationFactCheckingPolicy": "https://frontaliereticino.ch/metodologia/#fact-checking",
  "publishingPrinciples": "https://frontaliereticino.ch/metodologia/",
  "actionableFeedbackPolicy": "https://frontaliereticino.ch/contattaci/",
  "description": "Guida completa per i lavoratori frontalieri in Svizzera: simulatore fiscale, pensione, assicurazione sanitaria, cambio valuta e offerte di lavoro.",
  "knowsAbout": [
 "Fiscalità frontalieri Svizzera-Italia",
 "Nuovo accordo fiscale Italia-Svizzera",
 "Previdenza sociale AVS/LPP",
 "Assicurazione malattia LAMal/CMB",
 "Permesso G e permesso B",
 "Mercato del lavoro Ticino"
 ]
 }
 ],
 },

 'correzioni': {
 title: 'Correzioni — Politica di rettifica e registro pubblico',
 description: 'Come segnalare un errore a Frontaliere Ticino e consultare le rettifiche presenti nel registro pubblico.',
 keywords: 'correzioni frontaliere ticino, errata corrige, rettifica articolo, policy correzione, trasparenza editoriale',
 ogTitle: 'Correzioni — Politica di rettifica e registro pubblico',
 ogDescription: 'Come segnalare un errore e consultare le rettifiche presenti nel registro pubblico.',
 canonicalPath: '/correzioni/',
 // Italian metadata is parsed from this registry. Non-Italian static pages
 // and the React page use buildCorrezioniSeo(locale), sharing localized copy.
 // This literal omits lastReviewed; the builder adds only a recorded log date.
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Correzioni — Frontaliere Ticino",
 "url": `${BASE_URL}/correzioni/`,
 "description": "Politica di correzione pubblica e registro cronologico delle rettifiche pubblicate da Frontaliere Ticino.",
 "inLanguage": "it",
 "isPartOf": { "@id": `${BASE_URL}/#website` },
 "publisher": { "@id": `${BASE_URL}/#organization` },
 "about": {
 "@type": "CreativeWork",
 "name": "Editorial corrections policy"
 }
 }
 ],
 },

 'metodologia': {
 title: 'Metodologia editoriale — Come scriviamo gli articoli',
 description: "Come Frontaliere Ticino usa fonti, generazione assistita da IA e controlli automatici. Limiti della revisione, aggiornamenti e segnalazioni di errori.",
 keywords: 'metodologia editoriale, intelligenza artificiale giornalismo, frontaliere ticino, fonti primarie, fact checking, politica correzioni, trasparenza editoriale',
 ogTitle: 'Metodologia editoriale — Come scriviamo gli articoli | Frontaliere Ticino',
 ogDescription: 'Come Frontaliere Ticino usa fonti, generazione assistita da IA e controlli automatici. Limiti della revisione, aggiornamenti e segnalazioni di errori.',
 canonicalPath: '/metodologia/',
 // SearchAtlas "missing schema markup" (2026-06-15): this editorial-process
 // page is an About page (mirrors the /about/ alias which already uses
 // AboutPage), so AboutPage (below) is the correct type, not a generic WebPage.
 // NOTE: comments must stay OUTSIDE the structuredData literal — jsToJson does
 // not strip `//`, so an inline comment makes JSON.parse throw and the SD is
 // silently dropped.
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "AboutPage",
 "name": "Metodologia editoriale — Come scriviamo gli articoli",
 "url": `${BASE_URL}/metodologia/`,
 "description": "Come Frontaliere Ticino usa fonti, generazione assistita da IA e controlli automatici. Limiti della revisione, aggiornamenti e segnalazioni di errori.",
 "lastReviewed": "2026-10-03T00:00:00+02:00",
 "inLanguage": "it",
 "isPartOf": { "@id": `${BASE_URL}/#website` },
 "about": {
 "@type": "CreativeWork",
 "name": "Editorial methodology and AI-assistance disclosure"
 },
 "publisher": { "@id": `${BASE_URL}/#organization` }
 }
 ],
 },

 // ─── English E-E-A-T alias pages ─────────────────────────────────────────
 // Root-level English paths so SEO crawlers (squirrelscan, Bing) find
 // About / Contact / Privacy pages using English URL heuristics.
 // NOTE: the blank line below is REQUIRED — staticPagesPlugin's seoMap
 // parser regex only matches entries preceded by a blank line (consumes
 // \n\n as the 2-char whitespace prefix it needs to anchor on).

 'about': {
 title: 'About Us — Frontaliere Ticino: Cross-Border Workers Guide',
 description: 'Frontaliere Ticino is the leading platform for Italian cross-border workers in Switzerland. Tax simulation, permits, health insurance, pension planning.',
 keywords: 'frontaliere ticino, about us, cross-border workers platform, swiss italian workers',
 ogTitle: 'About Us — Frontaliere Ticino: Cross-Border Workers Guide',
 ogDescription: 'The leading platform for Italian cross-border workers in Switzerland: tax simulation, permits, job board, and more.',
 canonicalPath: '/about/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "AboutPage",
 "name": "About Us — Frontaliere Ticino",
 "url": `${BASE_URL}/about/`,
 "mainEntity": { "@id": `${BASE_URL}/#organization` },
 "description": "Frontaliere Ticino is the leading platform for Italian cross-border workers in Switzerland",
 "inLanguage": "en"
 },
    {
  "@context": "https://schema.org",
  "@type": "Organization",
  "@id": "https://frontaliereticino.ch/#organization",
  "additionalType": "https://schema.org/NewsMediaOrganization",
  "name": "Frontaliere Ticino",
  "url": "https://frontaliereticino.ch/",
  "sameAs": [
   "https://www.facebook.com/frontaliereticino/",
   "https://www.linkedin.com/company/frontaliere-ticino/",
   "https://www.instagram.com/frontaliereticino/",
   "https://www.tiktok.com/@frontaliereticino",
   "https://www.threads.com/@frontaliereticino",
   "https://www.youtube.com/@frontaliereticino"
  ],
  "logo": {
   "@type": "ImageObject",
   "contentUrl": "https://frontaliereticino.ch/icons/icon-512x512.png",
   "url": "https://frontaliereticino.ch/icons/icon-512x512.png",
   "acquireLicensePage": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini",
   "copyrightNotice": "© 2024–2026 Frontaliere Ticino. Tutti i diritti riservati.",
   "license": "https://frontaliereticino.ch/termini-di-servizio/#licenza-immagini",
   "creator": {
    "@type": "Organization",
    "@id": "https://frontaliereticino.ch/#organization",
    "name": "Frontaliere Ticino",
    "url": "https://frontaliereticino.ch/"
   },
   "creditText": "Frontaliere Ticino",
   "width": 512,
   "height": 512
  },
  "foundingDate": "2024",
  "contactPoint": {
   "@type": "ContactPoint",
   "contactType": "customer support",
   "url": "https://frontaliereticino.ch/contattaci/",
   "availableLanguage": [
    "Italian",
    "English",
    "German",
    "French"
   ]
  },
  "areaServed": [
   {
    "@type": "Country",
    "name": "Switzerland"
   },
   {
    "@type": "Country",
    "name": "Italy"
   }
  ],
  "correctionsPolicy": "https://frontaliereticino.ch/correzioni/",
  "ethicsPolicy": "https://frontaliereticino.ch/chi-siamo/#standard-giornalistici",
  "ownershipFundingInfo": "https://frontaliereticino.ch/chi-siamo/#finanziamento",
  "masthead": "https://frontaliereticino.ch/chi-siamo/#team",
  "verificationFactCheckingPolicy": "https://frontaliereticino.ch/metodologia/#fact-checking",
  "publishingPrinciples": "https://frontaliereticino.ch/metodologia/",
  "actionableFeedbackPolicy": "https://frontaliereticino.ch/contattaci/",
  "description": "The comprehensive guide for cross-border workers in Switzerland: tax simulator, pension planning, health insurance, currency exchange, and job board."
 }
 ],
 },

 'contact-alias': {
 title: 'Contact Us | Frontaliere Ticino',
 description: 'Contact the Frontaliere Ticino team: suggestions, bug reports, collaborations. We answer questions about taxes, fiscal simulation, and cross-border tools.',
 keywords: 'contact frontaliere, support frontaliere, cross-border workers support, frontaliere ticino contact',
 ogTitle: 'Contact Us | Frontaliere Ticino',
 ogDescription: '✉️ Contact the Frontaliere Ticino team for questions, suggestions, or collaborations.',
 canonicalPath: '/contact/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "ContactPage",
 "name": "Contact Frontaliere Ticino",
 "url": `${BASE_URL}/contact/`,
 "description": "Contact page for Frontaliere Ticino cross-border workers platform",
 "inLanguage": "en"
 },
 },

 'privacy-policy-alias': {
 title: 'Privacy Policy | Frontaliere Ticino',
 description: 'Privacy policy of Frontaliere Ticino: personal data processing, cookies, analytics, user rights. Compliant with GDPR and Swiss DPA.',
 keywords: 'privacy policy frontaliere, GDPR frontaliere, cookie policy, data processing, privacy information',
 ogTitle: 'Privacy Policy | Frontaliere Ticino',
 ogDescription: '🔒 Privacy policy: how we process your data. Compliant with GDPR and Swiss DPA.',
 canonicalPath: '/privacy-policy/',
 structuredData: {
 "@context": "https://schema.org",
 "@type": "WebPage",
 "name": "Privacy Policy — Frontaliere Ticino",
 "url": `${BASE_URL}/privacy-policy/`,
 "description": "Privacy policy of Frontaliere Ticino",
 "inLanguage": "en"
 },
 },

 // ───────────────────────────────────────────────────────────────
 // Workstream C — Nuove landing pages SEO (SemRush growth plan)
 // ───────────────────────────────────────────────────────────────

 'tassa-salute-frontalieri': {
 title: 'Tassa salute frontalieri 2027: chi paga, quanto e da quando',
 h1: 'Tassa salute frontalieri: decreto, regioni e proposta 2027',
 description: 'Tassa salute frontalieri: chi la paga, quanto è (3–6% del salario netto; con la manovra 2027 da 30 a 150 euro al mese) e da quando si versa.',
 keywords: 'tassa salute frontalieri, contributo sanitario SSN, vecchi frontalieri, salario netto, quota regionale',
 ogTitle: 'Tassa salute frontalieri 2027: chi paga, quanto e da quando',
 ogDescription: 'Il decreto sul contributo SSN, l’attuazione regionale e le modifiche proposte nel bilancio 2027.',
 canonicalPath: '/guida-frontaliere/tassa-salute-frontalieri/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Tassa salute frontalieri: decreto, regioni e proposta 2027",
 "description": "Contributo SSN previsto dal decreto 14 novembre 2025, competenze regionali e modifiche proposte nel bilancio 2027.",
 "author": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "datePublished": "2026-04-22",
 "dateModified": "2026-12-28",
 "inLanguage": "it",
 "mainEntityOfPage": `${BASE_URL}/guida-frontaliere/tassa-salute-frontalieri/`,
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Cos'è la tassa salute per i frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il contributo al SSN è previsto dalla legge italiana 213/2023, articolo 1, commi 237–239, e dal decreto 14 novembre 2025. Riguarda le categorie previste dalla legge, compresi i vecchi frontalieri dell'articolo 9 che hanno esercitato l'opzione per l'assistenza italiana, e i familiari a carico. Non è un'imposta svizzera sui soli nuovi frontalieri."
 }
 },
 {
 "@type": "Question",
 "name": "Quanto è la tassa salute frontalieri nel 2026?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Al 24 dicembre 2026 il contributo sanitario introdotto dal 2024 non risulta ancora attuato dalle Regioni, secondo un dossier della Camera dei deputati del 21 dicembre. Il 18 dicembre la Regione Lombardia ha comunicato che il Ministero dell'Economia esclude l'applicazione retroattiva. Oggi la legge indica il 3–6% del salario netto svizzero, con limiti di 30–200 euro al mese. La manovra 2027, approvata dalla Camera il 22 dicembre e non ancora legge, prevede un importo fisso deciso dalla Regione tra 30 e 150 euro al mese e, per i familiari a carico, fino a 50 euro al mese. Riguarda i vecchi frontalieri che hanno scelto il servizio sanitario italiano, chi risiede in Italia, lavora e soggiorna in Svizzera e usa il servizio sanitario italiano, e chi sceglie l'imposta sostitutiva italiana pari al 25% di quella svizzera (possibile solo nei comuni elencati dalla legge, a chi ha lavorato nei Cantoni Grigioni, Ticino o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023). Non pagano i nuovi frontalieri che rientrano ogni giorno, cioè chi ha iniziato dopo il 17 luglio 2023, né i vecchi frontalieri che non hanno fatto nessuna di queste scelte."
 }
 },
 {
 "@type": "Question",
 "name": "I vecchi frontalieri devono pagare la tassa salute?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "I vecchi frontalieri non sono esclusi in blocco: pagano se hanno scelto il servizio sanitario italiano, perché la legge richiama i frontalieri dell'articolo 9, paragrafo 1, che hanno esercitato il diritto d'opzione per il SSN. Pagano anche se scelgono l'imposta sostitutiva. Chi non ha fatto né l'una né l'altra scelta non è tra chi deve il contributo; il solo permesso G o la data di assunzione non bastano a stabilirlo."
 }
 },
 {
 "@type": "Question",
 "name": "Chi incassa materialmente la tassa salute frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il decreto 14 novembre 2025 prevede un versamento annuale degli interessati direttamente alla Regione o alla Provincia autonoma di Bolzano tramite gli strumenti di pagamento dell'articolo 5 del Codice dell'amministrazione digitale. Non prevede una trattenuta del datore svizzero o un trasferimento tramite la Confederazione."
 }
 },
 {
 "@type": "Question",
 "name": "La tassa salute è detraibile in dichiarazione dei redditi?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Non va inserito automaticamente nel credito per le imposte pagate in Svizzera: si tratta di un contributo al servizio sanitario italiano. Prima di indicarlo in dichiarazione verifica le istruzioni fiscali applicabili al tuo caso con il CAF o un professionista, conservando ricevute e avviso dell'ente competente."
 }
 },
 {
 "@type": "Question",
 "name": "Tassa salute e LAMal sono la stessa cosa?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "No. La LAMal riguarda l'assicurazione malattie svizzera; il contributo sanitario italiano dipende dalle categorie e dalle condizioni stabilite dalla legge. I nuovi frontalieri che rientrano ogni giorno non sono tra chi deve il contributo."
 }
 }
 ]
 }
 ]
 },

 'lamal-frontalieri': {
 title: 'LAMal Frontalieri 2027: Premi, Costi e Diritto d\'Opzione',
 h1: 'LAMal frontalieri 2027 — diritto d\'opzione, premi, casse malati, come scegliere',
 description: 'LAMal frontalieri 2027: premi, costo mensile e diritto d\'opzione tra assicurazione svizzera e SSN. Confronto casse malati e scadenze.',
 keywords: 'lamal frontalieri, assicurazione malattia frontalieri, casse malati frontalieri, diritto di opzione lamal, premi lamal ticino, franchigia lamal, SSN o lamal frontalieri',
 ogTitle: 'LAMal Frontalieri 2027 — Premi e Diritto d\'Opzione',
 ogDescription: 'LAMal frontalieri 2027: premi, diritto d\'opzione e confronto con il SSN italiano.',
 canonicalPath: '/guida-frontaliere/lamal-frontalieri/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "LAMal frontalieri 2027: diritto d'opzione, premi, casse malati",
 "description": "Guida pillar completa alla LAMal (Legge federale sull'assicurazione malattia) per frontalieri: come funziona il diritto d'opzione tra LAMal e SSN, premi 2027 delle casse malati per chi abita in Italia, franchigie, rimborsi e scadenze.",
 "author": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "datePublished": "2026-04-22",
 "dateModified": "2026-12-24",
 "inLanguage": "it",
 "mainEntityOfPage": `${BASE_URL}/guida-frontaliere/lamal-frontalieri/`,
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Cos'è la LAMal e come si applica ai frontalieri?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "La LAMal (Legge federale sull'assicurazione malattia, entrata in vigore nel 1996) è l'assicurazione sanitaria obbligatoria svizzera. I frontalieri hanno il diritto d'opzione: possono scegliere entro tre mesi dall'inizio del rapporto di lavoro se aderire alla LAMal svizzera o rimanere coperti dal Servizio Sanitario Nazionale italiano. La scelta non può essere modificata liberamente; verifica eventuali nuovi eventi con il Cantone di lavoro. Per scegliere il SSN occorre una domanda formale di esenzione all’autorità competente del Cantone di lavoro."
 }
 },
 {
 "@type": "Question",
 "name": "Quanto costa la LAMal a un frontaliere nel 2027?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Per i frontalieri residenti in Italia valgono i premi LAMal del Paese di domicilio, non quelli del Cantone di lavoro. La tabella ufficiale UFSP 2027 per l’Italia riporta 14 assicuratori e premi distinti per età e infortuni. Per adulti da 26 anni, senza infortuni, dal 1° gennaio 2027 i premi mensili vanno da CHF 306.90 a CHF 509.40 (nel 2026: da CHF 279 a CHF 487.20); la franchigia ordinaria è CHF 300 (CHF 0 per bambini). Non si possono scegliere franchigie opzionali o modelli HMO/Telmed. Fonte: https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf (2027), https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf (2026)"
 }
 },
 {
 "@type": "Question",
 "name": "Meglio scegliere LAMal o SSN italiano come frontaliere?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Il diritto di opzione dipende da cittadinanza e domicilio. Chi ne beneficia e sceglie il SSN deve chiedere formalmente l’esenzione alla competente autorità del Cantone di lavoro entro tre mesi dall’inizio del contratto; la sola iscrizione al SSN non basta. La scelta non si modifica liberamente: eventuali nuovi eventi vanno verificati con il Cantone. Durante un soggiorno temporaneo in Svizzera, chi ha diritto a usare la TEAM può ricevere cure medicalmente necessarie nel sistema pubblico, tenendo conto della natura delle cure e della durata del soggiorno, alle condizioni e ai costi previsti per gli assicurati locali. Non si tratta soltanto di emergenze e non è garantita la gratuità. La TEAM non copre viaggi effettuati per ricevere cure programmate, cure private o rimpatrio; le cure programmate e la copertura nel Paese di residenza seguono procedure distinte da verificare prima con ASL e assicuratore. L’ammissibilità dipende anche da affiliazione e cittadinanza: non basta presumere che ogni tessera sia utilizzabile in Svizzera. Gli assicurati LAMal domiciliati in Italia ricevono dalla cassa malati il modulo S1, da registrare presso l’istituzione sanitaria competente in Italia, per accedere alle prestazioni secondo le regole del Paese di domicilio. https://employment-social-affairs.ec.europa.eu/policies-and-activities/moving-working-europe/eu-social-security-coordination/european-health-insurance-card_en"
 }
 },
 {
 "@type": "Question",
 "name": "Si può cambiare cassa malati dopo aver scelto la LAMal?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Sì. La disdetta deve arrivare alla cassa entro il 30 novembre per cambiare dal 1° gennaio, oppure entro il 31 marzo per cambiare dal 1° luglio. Conta la data di ricezione, non il timbro postale. La copertura di base è uguale in tutte le casse: cambia il premio. La cassa non può rifiutarti per motivi di salute. Tornare al servizio sanitario italiano è un'altra cosa: la scelta fatta all'inizio non si riapre perché cambia il premio."
 }
 },
 {
 "@type": "Question",
 "name": "I familiari del frontaliere sono coperti dalla LAMal?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Dipende da chi lavora in famiglia. Se lavora un solo genitore, tutta la famiglia segue la sua scelta: con la LAMal sono assicurati presso la stessa cassa, ognuno con il proprio premio; con il SSN restano tutti nel SSN. Se l'altro genitore lavora o riceve una rendita in Italia, i figli restano assicurati in Italia e in LAMal va solo il frontaliere che la sceglie. Se entrambi lavorano in Svizzera, ciascuno sceglie per sé; se scelgono sistemi diversi, decidono insieme dove assicurare tutti i figli. Nel 2027, per chi abita in Italia e con copertura infortuni, i premi vanno da CHF 330.00 a 534.80 al mese per un adulto e da CHF 75.90 a 219.00 per un bambino. Fonte: UFSP, https://www.bag.admin.ch/dam/it/sd-web/VCH9YS6wMStK/angehoerige-von-grenzgaenger-aus-italien-mit-arbeitsort-ch.pdf"
 }
 },
 {
 "@type": "Question",
 "name": "La LAMal è detraibile dalle tasse italiane?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Le istruzioni del modello 730/2026 non elencano i premi della LAMal tra le spese da detrarre, e l'Accordo sui frontalieri non prevede la deduzione di 3.000 euro l'anno che si legge spesso. Un vecchio frontaliere non dichiara in Italia lo stipendio tassato solo in Svizzera, quindi per lui la domanda non si pone. Nei casi particolari chiedi a un CAF. Fonte: https://www.agenziaentrate.gov.it/portale/documents/d/guest/730_-istruzioni_2026"
 }
 }
 ]
 }
 ]
 },

 'outlet-fox-town-mendrisio': {
 title: 'Fox Town Outlet Mendrisio — Orari 2027, Sconti, Come Arrivare',
 h1: 'Fox Town Mendrisio — l\'outlet della Svizzera italiana: orari 2027, marchi e sconti',
 description: 'Guida Fox Town Mendrisio: orari, oltre 160 marchi di lusso, sconti 30-70%, come arrivare da Como e Varese, parcheggio gratuito, ristoranti e cashback frontalieri.',
 keywords: 'fox town mendrisio, outlet svizzera, outlet mendrisio, outlet ticino, fox town orari, fox town marchi, outlet lusso svizzera, outlet vicino confine italiano, outlet fox town sconti',
 ogTitle: 'Fox Town Mendrisio — Outlet Svizzera di Lusso, Orari 2027',
 ogDescription: '🛍️ Oltre 160 marchi di lusso scontati 30-70% a soli 3 km dal confine italiano. Orari, parcheggio, ristoranti e consigli per risparmiare a Fox Town Mendrisio.',
 canonicalPath: '/vita-in-ticino/outlet-svizzera-fox-town-mendrisio/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "ShoppingCenter",
 "name": "Fox Town Factory Stores Mendrisio",
 "url": `${BASE_URL}/vita-in-ticino/outlet-svizzera-fox-town-mendrisio/`,
 "description": "Outlet di lusso nel Canton Ticino con oltre 160 marchi scontati del 30-70% tutto l'anno. A 3 km dalla dogana italiana di Chiasso.",
 "address": {
 "@type": "PostalAddress",
 "streetAddress": "Via Angelo Maspoli 18",
 "addressLocality": "Mendrisio",
 "addressRegion": "Ticino",
 "postalCode": "6850",
 "addressCountry": "CH"
 },
 "geo": {
 "@type": "GeoCoordinates",
 "latitude": 45.866,
 "longitude": 8.981
 },
 "openingHoursSpecification": [
 {
 "@type": "OpeningHoursSpecification",
 "dayOfWeek": ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
 "opens": "11:00",
 "closes": "19:00"
 }
 ],
 "priceRange": "€€-€€€€",
 "publicAccess": true,
 "smokingAllowed": false,
 "currenciesAccepted": "CHF, EUR",
 "paymentAccepted": "Cash, Credit Card"
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 {
 "@type": "Question",
 "name": "Quali sono gli orari di Fox Town Mendrisio nel 2027?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Fox Town Mendrisio è aperto tutti i giorni, domeniche comprese, dalle 11:00 alle 19:00; il 24 e il 31 dicembre chiude alle 17:00. Chiude cinque giorni all'anno: nel 2027 il 1° gennaio, la domenica di Pasqua (28 marzo), il 1° agosto, il 25 e il 26 dicembre. Verifica sempre sul sito ufficiale prima della visita."
 }
 },
 {
 "@type": "Question",
 "name": "Quanti marchi ci sono a Fox Town e che sconti si trovano?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Fox Town ospita oltre 160 boutique di marchi internazionali di fascia alta e di lusso: Gucci, Prada, Burberry, Armani, Dolce & Gabbana, Bottega Veneta, Moncler, Tod's, Versace, Balenciaga, Valentino, Fendi, Salvatore Ferragamo, Saint Laurent e molti altri. Gli sconti permanenti vanno dal 30% al 70% sul prezzo di listino, con punte fino al 90% durante i saldi di gennaio e luglio e sulle collezioni di due stagioni precedenti."
 }
 },
 {
 "@type": "Question",
 "name": "Come arrivare a Fox Town Mendrisio dall'Italia?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Fox Town si trova in Via Angelo Maspoli 18, 6850 Mendrisio, a soli 3 km dal valico doganale di Chiasso-Brogeda (uscita autostrada A2 Svizzera — corrispondente alla A9 italiana). Da Como il tragitto è di circa 25 km (30 minuti); da Milano Centrale circa 60 km (50 minuti in autostrada). Il parcheggio è gratuito con oltre 2.500 posti auto. In treno: stazione Mendrisio San Martino (linea TILO) a 800 metri, collegata con navetta gratuita."
 }
 },
 {
 "@type": "Question",
 "name": "Serve la carta di credito o si paga in euro a Fox Town?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Tutti i negozi accettano euro (EUR) oltre ai franchi svizzeri (CHF). Il tasso di cambio applicato dai negozi è generalmente meno favorevole di quello di mercato, quindi conviene pagare in CHF se si dispone di un conto svizzero o di una carta multivaluta (Revolut, Wise, N26). Tutte le carte di credito principali (Visa, Mastercard, Amex) sono accettate. Chi non abita in Svizzera può chiedere al banco Tax Refund il rimborso dell'IVA svizzera (aliquota 8,1%) per acquisti oltre CHF 300; il servizio trattiene una commissione."
 }
 },
 {
 "@type": "Question",
 "name": "I frontalieri hanno sconti particolari a Fox Town?",
 "acceptedAnswer": {
 "@type": "Answer",
 "text": "Fox Town non offre uno sconto dedicato ai frontalieri ma esiste la Fox Town Privilege Card (gratuita, richiedibile online e all'info point) che dà diritto a sconti aggiuntivi del 5-10% in boutique selezionate, promozioni riservate via email e accesso alla lounge con WiFi e bevande gratuite. I pagamenti con carte di credito svizzere beneficiano in modo indiretto del tasso CHF-EUR e del cashback delle carte. Alcuni marchi (soprattutto orologi e gioielli) applicano uno sconto IVA immediato ai residenti in Italia."
 }
 }
 ]
 }
 ]
 },

 'ponti-2026-ticino': {
 title: 'Ponti 2026 Ticino: Calendario Festivi e Chiusure Frontiera',
 h1: 'Ponti 2026 in Ticino — calendario completo festività, long weekend e chiusure dogana',
 description: 'Calendario ponti 2026 in Ticino per frontalieri: date ufficiali festività svizzere e italiane, long weekend, ferie scolastiche, giorni di chiusura dogana e pagamento.',
 keywords: 'ponti 2026 ticino, festività 2026 ticino, calendario frontalieri 2026, ponti svizzera 2026, giorni rossi ticino, long weekend 2026, vacanze frontalieri 2026',
 ogTitle: 'Ponti 2026 Ticino — Calendario Festività + Chiusure Frontiera',
 ogDescription: '📅 Calendario ponti 2026 per frontalieri: festività svizzere e italiane, long weekend, chiusure dogana e info utili per pianificare ferie e rientri.',
 canonicalPath: '/vita-in-ticino/ponti-2026-ticino/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Ponti 2026 Ticino: calendario festività e long weekend per frontalieri",
 "description": "Calendario ufficiale dei ponti 2026 in Ticino con date di festività svizzere e italiane, long weekend, informazioni su chiusure dogana e pagamento stipendi per i frontalieri.",
 "author": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "datePublished": "2026-04-22",
 "dateModified": "2026-04-22",
 "inLanguage": "it",
 "mainEntityOfPage": `${BASE_URL}/vita-in-ticino/ponti-2026-ticino/`,
 "speakable": SPEAKABLE_SECTION
 }
 ]
 },

 'vacanze-scolastiche-ticino-2026': {
 title: 'Calendario scolastico Ticino 2026/27: vacanze 2027 DECS',
 h1: 'Vacanze scolastiche Ticino 2026-2027 — calendario ufficiale DECS, ferie, carnevale, estate',
 description: 'Vacanze scolastiche Ticino 2026/27 (DECS): Natale 24.12–6.1, Carnevale 6–14 febbraio 2027, Pasqua 26.3–4.4.2027, fine scuola mercoledì 16 giugno 2027.',
 keywords: 'calendario scolastico ticino 2026, calendario scolastico ticino 2026/27, calendario scolastico ticino 2027, vacanze scolastiche ticino 2026, vacanze scolastiche ticino 2027, fine scuola ticino 2026, DECS ticino, carnevale ticino 2027, estate scuole ticino, vacanze pasqua ticino',
 ogTitle: 'Calendario scolastico Ticino 2026/27: vacanze 2027 DECS',
 ogDescription: 'Date ufficiali DECS: inizio e fine scuola, vacanze di Carnevale, Pasqua, estate, autunno e Natale per famiglie frontaliere.',
 canonicalPath: '/vita-in-ticino/vacanze-scolastiche-ticino-2026/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Vacanze scolastiche Ticino 2026-2027: calendario DECS ufficiale",
 "description": "Calendario ufficiale delle vacanze scolastiche in Canton Ticino per l'anno 2026-2027 pubblicato dal DECS: carnevale, Pasqua, estate, autunno, Natale.",
 "author": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "datePublished": "2026-04-22",
 "dateModified": "2026-04-22",
 "inLanguage": "it",
 "mainEntityOfPage": `${BASE_URL}/vita-in-ticino/vacanze-scolastiche-ticino-2026/`,
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Quando inizia la scuola in Ticino nel 2026?", "acceptedAnswer": { "@type": "Answer", "text": "Per l'anno scolastico 2026-2027 le lezioni in tutte le scuole del Canton Ticino iniziano lunedì 31 agosto 2026, secondo il calendario ufficiale DECS. Fanno eccezione alcune scuole professionali con calendari specifici." } },
 { "@type": "Question", "name": "Quando finisce la scuola in Ticino nel 2027?", "acceptedAnswer": { "@type": "Answer", "text": "L'anno scolastico 2026-2027 termina mercoledì 16 giugno 2027 per tutte le scuole dell'obbligo del Canton Ticino. Le vacanze estive iniziano quindi da giovedì 17 giugno 2027." } },
 { "@type": "Question", "name": "Quali sono le vacanze di Carnevale in Ticino nel 2027?", "acceptedAnswer": { "@type": "Answer", "text": "Le vacanze di Carnevale 2027 in Ticino vanno da sabato 6 febbraio a domenica 14 febbraio 2027 (una settimana), secondo il calendario DECS." } },
 { "@type": "Question", "name": "Quando sono le vacanze di Pasqua 2027 per le scuole ticinesi?", "acceptedAnswer": { "@type": "Answer", "text": "Le vacanze di Pasqua 2027 nelle scuole del Canton Ticino vanno da venerdì 26 marzo a domenica 4 aprile 2027. La domenica di Pasqua cade il 28 marzo 2027." } },
 { "@type": "Question", "name": "Quando sono le vacanze di Natale e autunnali in Ticino 2026-2027?", "acceptedAnswer": { "@type": "Answer", "text": "Le vacanze autunnali vanno da sabato 31 ottobre a domenica 8 novembre 2026; le vacanze di Natale da giovedì 24 dicembre 2026 a mercoledì 6 gennaio 2027. Tutte le date sono stabilite dal DECS del Canton Ticino." } },
 { "@type": "Question", "name": "Il calendario scolastico ticinese è uguale a quello italiano?", "acceptedAnswer": { "@type": "Answer", "text": "No. Le scuole italiane di confine (Como, Varese, Valtellina) seguono un calendario diverso, con inizio a metà settembre, vacanze estive più lunghe e nessuna vacanza autunnale. I genitori frontalieri con figli nei due sistemi devono incrociare le date per trovare finestre di ferie comuni." } }
 ]
 }
 ]
 },

 schoolHolidays2026En: {
 title: 'Ticino school calendar 2026/27: holidays and DECS dates',
 h1: 'Ticino school holidays 2026/27 — official DECS calendar',
 description: 'Ticino school holidays 2026/27 (DECS): Christmas 24.12–6.1, Carnival 6–14 February 2027, Easter 26.3–4.4.2027, last day of school Wednesday 16 June 2027.',
 keywords: 'ticino school calendar 2026/27, ticino school holidays 2026, ticino school holidays 2027, DECS school calendar, carnival holidays ticino 2027, easter holidays ticino 2027, cross-border families ticino',
 ogTitle: 'Ticino school calendar 2026/27: holidays and DECS dates',
 ogDescription: 'Official DECS dates for Canton Ticino schools: first and last day, autumn, Christmas, Carnival and Easter holidays for cross-border families.',
 canonicalPath: '/en/living-in-ticino/school-holidays-ticino-2026/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": 'Ticino school holidays 2026/27: official DECS calendar',
 "description": 'Official 2026/27 school holiday calendar for Canton Ticino published by the DECS: autumn, Christmas, Carnival, Easter and summer.',
 "author": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "dateModified": "2026-10-24",
 "inLanguage": "en",
 "isBasedOn": "https://www4.ti.ch/fileadmin/DECS/calendario_scolastico/Calendario_scolastico_2026_2027.pdf",
 "mainEntityOfPage": `${BASE_URL}/en/living-in-ticino/school-holidays-ticino-2026/`,
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "inLanguage": "en",
 "mainEntity": [
 { "@type": "Question", "name": 'When does school start in Ticino in 2026?', "acceptedAnswer": { "@type": "Answer", "text": 'In the 2026/27 school year lessons in all Canton Ticino schools start on Monday 31 August 2026, according to the official DECS calendar.' } },
 { "@type": "Question", "name": 'When does school end in Ticino in 2027?', "acceptedAnswer": { "@type": "Answer", "text": 'The 2026/27 school year ends on Wednesday 16 June 2027; summer holidays start on Thursday 17 June 2027.' } },
 { "@type": "Question", "name": 'When are the 2027 Carnival holidays in Ticino?', "acceptedAnswer": { "@type": "Answer", "text": 'Carnival holidays run from Saturday 6 to Sunday 14 February 2027; Easter holidays from Friday 26 March to Sunday 4 April 2027.' } }
 ]
 }
 ]
 },
 schoolHolidays2026De: {
 title: 'Schulkalender Tessin 2026/27: Schulferien und DECS-Daten',
 h1: 'Schulferien Tessin 2026/27 — offizieller DECS-Kalender',
 description: 'Schulferien Tessin 2026/27 (DECS): Weihnachten 24.12.–6.1., Fasnacht 6.–14. Februar 2027, Ostern 26.3.–4.4.2027, letzter Schultag Mittwoch, 16. Juni 2027.',
 keywords: 'Schulkalender Tessin 2026/27, Schulferien Tessin 2026, Schulferien Tessin 2027, DECS Schulkalender, Fasnachtsferien Tessin 2027, Osterferien Tessin 2027, Grenzgänger Familien Tessin',
 ogTitle: 'Schulkalender Tessin 2026/27: Schulferien und DECS-Daten',
 ogDescription: 'Offizielle DECS-Daten für die Schulen im Kanton Tessin: Schulbeginn, Schulende, Herbst-, Weihnachts-, Fasnachts- und Osterferien für Grenzgängerfamilien.',
 canonicalPath: '/de/leben-im-tessin/schulferien-tessin-2026/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": 'Schulferien Tessin 2026/27: offizieller DECS-Kalender',
 "description": 'Offizieller Schulferienkalender 2026/27 des Kantons Tessin, veröffentlicht vom DECS: Herbst, Weihnachten, Fasnacht, Ostern und Sommer.',
 "author": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "dateModified": "2026-10-24",
 "inLanguage": "de",
 "isBasedOn": "https://www4.ti.ch/fileadmin/DECS/calendario_scolastico/Calendario_scolastico_2026_2027.pdf",
 "mainEntityOfPage": `${BASE_URL}/de/leben-im-tessin/schulferien-tessin-2026/`,
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "inLanguage": "de",
 "mainEntity": [
 { "@type": "Question", "name": 'Wann beginnt die Schule im Tessin 2026?', "acceptedAnswer": { "@type": "Answer", "text": 'Im Schuljahr 2026/27 beginnt der Unterricht an allen Schulen des Kantons Tessin am Montag, 31. August 2026, gemäss offiziellem DECS-Kalender.' } },
 { "@type": "Question", "name": 'Wann endet die Schule im Tessin 2027?', "acceptedAnswer": { "@type": "Answer", "text": 'Das Schuljahr 2026/27 endet am Mittwoch, 16. Juni 2027; die Sommerferien beginnen am Donnerstag, 17. Juni 2027.' } },
 { "@type": "Question", "name": 'Wann sind die Fasnachtsferien 2027 im Tessin?', "acceptedAnswer": { "@type": "Answer", "text": 'Die Fasnachtsferien dauern von Samstag, 6. bis Sonntag, 14. Februar 2027; die Osterferien von Freitag, 26. März bis Sonntag, 4. April 2027.' } }
 ]
 }
 ]
 },
 schoolHolidays2026Fr: {
 title: 'Calendrier scolaire Tessin 2026/27 : vacances et dates DECS',
 h1: 'Vacances scolaires Tessin 2026/27 — calendrier officiel du DECS',
 description: 'Vacances scolaires Tessin 2026/27 (DECS) : Noël 24.12–6.1, Carnaval 6–14 février 2027, Pâques 26.3–4.4.2027, dernier jour d’école mercredi 16 juin 2027.',
 keywords: 'calendrier scolaire Tessin 2026/27, vacances scolaires Tessin 2026, vacances scolaires Tessin 2027, calendrier scolaire DECS, vacances de Carnaval Tessin 2027, vacances de Pâques Tessin 2027, familles frontalières Tessin',
 ogTitle: 'Calendrier scolaire Tessin 2026/27 : vacances et dates DECS',
 ogDescription: 'Dates officielles du DECS pour les écoles du Canton du Tessin : rentrée, fin d’année, vacances d’automne, de Noël, de Carnaval et de Pâques pour les familles frontalières.',
 canonicalPath: '/fr/vivre-au-tessin/vacances-scolaires-tessin-2026/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": 'Vacances scolaires Tessin 2026/27 : calendrier officiel du DECS',
 "description": 'Calendrier officiel des vacances scolaires 2026/27 du Canton du Tessin publié par le DECS : automne, Noël, Carnaval, Pâques et été.',
 "author": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "dateModified": "2026-10-24",
 "inLanguage": "fr",
 "isBasedOn": "https://www4.ti.ch/fileadmin/DECS/calendario_scolastico/Calendario_scolastico_2026_2027.pdf",
 "mainEntityOfPage": `${BASE_URL}/fr/vivre-au-tessin/vacances-scolaires-tessin-2026/`,
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "inLanguage": "fr",
 "mainEntity": [
 { "@type": "Question", "name": 'Quand commence l’école au Tessin en 2026 ?', "acceptedAnswer": { "@type": "Answer", "text": 'Pour l’année scolaire 2026/27, les cours commencent le lundi 31 août 2026 dans toutes les écoles du Canton du Tessin, selon le calendrier officiel du DECS.' } },
 { "@type": "Question", "name": 'Quand finit l’école au Tessin en 2027 ?', "acceptedAnswer": { "@type": "Answer", "text": 'L’année scolaire 2026/27 se termine le mercredi 16 juin 2027 ; les vacances d’été commencent le jeudi 17 juin 2027.' } },
 { "@type": "Question", "name": 'Quand sont les vacances de Carnaval 2027 au Tessin ?', "acceptedAnswer": { "@type": "Answer", "text": 'Les vacances de Carnaval vont du samedi 6 au dimanche 14 février 2027 ; celles de Pâques du vendredi 26 mars au dimanche 4 avril 2027.' } }
 ]
 }
 ]
 },
 // ── Sprint 2 pillar pages ─────────────────────────────────────
 pillarTasseSvizzere: {
 title: 'Tasse svizzere frontalieri 2026: aliquote e credito',
 description: 'Tasse svizzere frontalieri 2026: imposta alla fonte Ticino, aliquote del Nuovo Accordo, doppia imposizione e credito d\'imposta, con esempi pratici e FAQ.',
 keywords: 'tasse svizzere, tasse frontalieri, imposta alla fonte ticino, accordo fiscale Italia-Svizzera del 2020, doppia imposizione italia svizzera, dichiarazione redditi frontaliere, credito imposta frontaliere',
 ogTitle: 'Tasse Svizzere per Frontalieri 2026 — Guida Completa',
 ogDescription: 'Imposta alla fonte Ticino, Accordo fiscale Italia-Svizzera del 2020, doppia imposizione e credito d\'imposta: tutto quello che serve a un frontaliere italiano per capire le tasse svizzere.',
 canonicalPath: '/tasse-e-pensione/tasse-svizzere-frontalieri/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Tasse Svizzere Frontalieri 2026: Aliquote e Credito d'Imposta",
 "description": "Guida completa alle tasse svizzere per frontalieri italiani: imposta alla fonte, Accordo fiscale Italia-Svizzera del 2020, dichiarazione in Italia, credito d'imposta.",
 "author": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "datePublished": "2026-04-23",
 "dateModified": "2026-04-23",
 "inLanguage": "it",
 "mainEntityOfPage": `${BASE_URL}/tasse-e-pensione/tasse-svizzere-frontalieri/`,
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Da cosa dipendono le tasse dei frontalieri in Svizzera?", "acceptedAnswer": { "@type": "Answer", "text": "L’imposta dipende dalla tariffa cantonale, dal reddito e dalla situazione familiare. Per i nuovi frontalieri fiscali si applica l’80% dell’ordinaria imposta alla fonte svizzera, a cui si affianca l’imposta italiana con credito. I vecchi qualificati dall’articolo 9 restano tassati solo in Svizzera sul salario interessato. Usa il tariffario dell’anno e il tuo status documentato, non una percentuale media generalizzata. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { "@type": "Question", "name": "Qual è la differenza fra nuovi e vecchi frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’aliquota ordinaria dell’imposta alla fonte; l’Italia tassa il reddito concedendo il credito per l’imposta svizzera. L’80% non è una ripartizione del gettito tra i due Paesi. I vecchi frontalieri che soddisfano l’articolo 9 mantengono la tassazione esclusiva svizzera sul salario interessato. Il regime non termina automaticamente nel 2033 o nel 2034: il 2033 è l’ultimo anno fiscale dei ristorni svizzeri all’Italia. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { "@type": "Question", "name": "Cos'è il credito d'imposta per frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "Il credito d'imposta evita che un nuovo frontaliere paghi due volte sullo stesso stipendio: dall'IRPEF si scala l'imposta alla fonte già pagata in Svizzera. Nel modello 730 il credito va nel quadro G, rigo G4; nel modello Redditi Persone fisiche va nel quadro CE. Conserva il certificato di salario svizzero: prova l'imposta trattenuta." } },
 { "@type": "Question", "name": "Le tasse svizzere sono più basse di quelle italiane?", "acceptedAnswer": { "@type": "Answer", "text": "Il confronto dipende da reddito, situazione personale, contributi, regime fiscale e deduzioni riconosciute nei due Paesi. Per un nuovo frontaliere qualificato va considerata anche l'imposta italiana e il credito per quella svizzera; confronta il netto del tuo caso." } },
 { "@type": "Question", "name": "Come si calcola l'imposta alla fonte in Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "L'imposta alla fonte è una ritenuta mensile applicata dal datore di lavoro svizzero con le tabelle del Canton Ticino. Per i vecchi frontalieri: A (celibe o nubile), B (sposato, un solo reddito), C (sposato, due redditi) e H (genitore solo). Per i nuovi: R, S, T e U, pari all'80%. L'aliquota è progressiva e dipende dal reddito lordo mensile e dal numero di figli a carico." } },
 { "@type": "Question", "name": "Devo presentare la dichiarazione dei redditi in Italia da frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "I vecchi frontalieri qualificati non pagano IRPEF italiana sul salario svizzero coperto dall’articolo 9; altri redditi e obblighi di monitoraggio vanno valutati separatamente. I nuovi frontalieri fiscali dichiarano il reddito anche in Italia con credito per l’imposta svizzera. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { "@type": "Question", "name": "Cosa succede al regime fiscale se cambio datore di lavoro in Svizzera?", "acceptedAnswer": { "@type": "Answer", "text": "Il cambio di datore non comporta automaticamente la perdita del regime dei vecchi frontalieri. Contano la precedente attività come frontaliere fiscale nel periodo 31 dicembre 2018–17 luglio 2023 e il rispetto delle condizioni applicabili. Verifica con il nuovo datore la documentazione per la tariffa corretta. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { "@type": "Question", "name": "Come si recupera l'imposta alla fonte pagata in eccesso in Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "Occorre distinguere un errore nella trattenuta dalla tassazione ordinaria ulteriore (TOU). Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 dell’AFC esclude la TOU: superare CHF 120.000 non dà automaticamente accesso a questa procedura. Per una trattenuta errata verifica il conteggio con il datore e la procedura e i termini con l’autorità fiscale cantonale; non esiste un rimborso fisso garantito. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } }
 ]
 }
 ]
 },

 pillarLavoroLugano: {
 title: 'Lavoro a Lugano per Frontalieri 2026 — Offerte e Stipendi',
 description: 'Lavoro a Lugano per frontalieri: settori che assumono (banche, sanità, logistica), stipendi medi CHF, aziende principali, come arrivare da Como e Varese.',
 keywords: 'lavoro lugano, lavoro frontalieri lugano, offerte lavoro lugano, stipendi lugano, aziende lugano, lavoro banca lugano, lavoro logistica lugano, lavoro sanità lugano',
 ogTitle: 'Lavoro a Lugano per Frontalieri — Offerte, Stipendi, Aziende',
 ogDescription: 'Cerchi lavoro a Lugano come frontaliere? Settori, stipendi medi, top aziende, come arrivare dai valichi e tutte le posizioni aperte della settimana.',
 canonicalPath: '/vita-in-ticino/lavoro-a-lugano/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Lavoro a Lugano per Frontalieri 2026 — Offerte, Stipendi e Settori",
 "description": "Guida completa al mercato del lavoro di Lugano per frontalieri italiani: settori che assumono, stipendi medi, aziende principali, logistica del pendolarismo.",
 "author": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "datePublished": "2026-04-23",
 "dateModified": "2026-04-23",
 "inLanguage": "it",
 "mainEntityOfPage": `${BASE_URL}/vita-in-ticino/lavoro-a-lugano/`,
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Quali settori assumono di più a Lugano?", "acceptedAnswer": { "@type": "Answer", "text": "A Lugano i settori più attivi sono: banche e finanza (UBS, BancaStato, EFG), sanità pubblica e privata (Ente Ospedaliero Cantonale, Clinica Moncucco, Clinica Sant'Anna), logistica e trasporti (Rhenus, DHL, Planzer), retail di lusso (via Nassa), ICT, studi di commercialisti e avvocati internazionali." } },
 { "@type": "Question", "name": "Qual è lo stipendio medio a Lugano per un frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "Non esiste una media unica per Lugano che descriva tutti i frontalieri. Lo stipendio dipende da ruolo, esperienza, orario e contratto; confronta offerte attuali o dati statistici con lo stesso perimetro e calcola il netto con i tuoi dati." } },
 { "@type": "Question", "name": "Come arrivare a Lugano da Como o Varese?", "acceptedAnswer": { "@type": "Answer", "text": "I valichi principali per Lugano sono Chiasso-Brogeda (15 minuti dal centro), Gaggiolo (18 minuti) e Stabio (20 minuti). In treno TiLo copre Como-Lugano in 35 minuti e Varese-Lugano in 55 minuti. In auto, negli orari di punta, meglio partire prima delle 6:30 dal confine per evitare code al valico." } },
 { "@type": "Question", "name": "Servono il permesso G e la patente italiana per lavorare a Lugano?", "acceptedAnswer": { "@type": "Answer", "text": "Sì, per lavorare come frontaliere a Lugano serve il permesso G rilasciato dal datore di lavoro svizzero tramite l'Ufficio della migrazione. La patente italiana è valida per guidare l'auto immatricolata in Italia fino al confine; se si guida un'auto svizzera aziendale serve la patente per targhe svizzere." } },
 { "@type": "Question", "name": "Quante aziende assumono a Lugano ogni settimana?", "acceptedAnswer": { "@type": "Answer", "text": "Il mercato del lavoro di Lugano pubblica mediamente 80-120 nuove posizioni a settimana aperte a frontalieri italiani. La job board di Frontaliere Ticino aggiorna settimanalmente l'elenco delle aziende che assumono con link diretto alle candidature. Le posizioni vanno da junior a management, con concentrazione in banking, healthcare e ICT." } },
 { "@type": "Question", "name": "Quali sono le migliori zone di Lugano dove lavorare da frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "Il centro (Piazza Riforma, Via Nassa, Quartiere di Besso) concentra banche e studi professionali ed è ben servito dal treno TiLo e dal Park&Ride. Il distretto di Cornaredo-Trevano ospita cliniche private, SUPSI e ICT; Pregassona e Viganello sono ideali per sanità pubblica (EOC Civico). La zona industriale di Manno-Bioggio è hub logistico/manifatturiero con ampi parcheggi aziendali, ma meno collegata ai valichi di Chiasso." } },
 { "@type": "Question", "name": "Serve il tedesco o il francese per lavorare a Lugano?", "acceptedAnswer": { "@type": "Answer", "text": "No, a Lugano l'italiano è lingua ufficiale del Cantone Ticino e copre oltre il 90% delle posizioni aperte ai frontalieri. L'inglese è richiesto nella finanza internazionale, nell'ICT e in alcune multinazionali farmaceutiche. Il tedesco è un plus per banche federali (UBS, ZKB) e per chi vuole crescere verso la Svizzera interna; il francese è raramente richiesto a Lugano tranne che in ruoli federali e nelle assicurazioni pan-svizzere." } },
 { "@type": "Question", "name": "Si può lavorare in smart working a Lugano come frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "Sì, ma con limiti. Il Protocollo che modifica l'Accordo del 2020, firmato nel 2024 e applicabile dal 1° gennaio 2024, consente fino al 25% di telelavoro dall'Italia senza compromettere lo status fiscale di frontaliere. Oltre il 25% si perde la qualifica di frontaliere con conseguenze su imposta alla fonte, ristorni e residenza fiscale. I datori svizzeri a Lugano spesso offrono 1 giorno di smart working a settimana, compatibile con il limite del 25%." } }
 ]
 }
 ]
 },

 pillarNuovaLegge2026: {
 title: 'Regime fiscale frontalieri 2026: cosa cambia e impatti',
 description: "Regime fiscale frontalieri nel 2026 secondo l'accordo Italia-Svizzera del 2020, requisiti dei regimi nuovo e transitorio, imposizione e credito d'imposta.",
 keywords: 'regime fiscale frontalieri nel 2026, nuovo accordo frontalieri, accordo italia svizzera 2020, tasse frontalieri 2026, nuovi frontalieri 2023, vecchi frontalieri, franchigia 10000',
 ogTitle: "Regime fiscale frontalieri nel 2026 — Guida all'accordo Italia-Svizzera",
 ogDescription: 'Accordo fiscale Italia-Svizzera del 2020: regole applicate nel 2026, chi è nuovo e chi è vecchio frontaliere, tabelle IRPEF, impatto sul netto mensile.',
 canonicalPath: '/tasse-e-pensione/nuova-legge-frontalieri-2026/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "NewsArticle",
 "headline": "Regime fiscale frontalieri nel 2026 — Cosa Cambia nel Nuovo Accordo",
 "description": "Analisi completa del regime fiscale dei frontalieri nel 2026: regime nuovi vs vecchi, franchigia €10.000, credito d'imposta, impatti sullo stipendio netto.",
 "author": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "datePublished": "2026-04-23",
 "dateModified": "2026-04-23",
 "inLanguage": "it",
 "mainEntityOfPage": `${BASE_URL}/tasse-e-pensione/nuova-legge-frontalieri-2026/`,
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Cosa cambia con il regime fiscale dei frontalieri nel 2026?", "acceptedAnswer": { "@type": "Answer", "text": "Per i nuovi frontalieri fiscali la Svizzera applica l’80% dell’aliquota ordinaria dell’imposta alla fonte; l’Italia tassa il reddito concedendo il credito per l’imposta svizzera. L’80% non è una ripartizione del gettito tra i due Paesi. I vecchi frontalieri che soddisfano l’articolo 9 mantengono la tassazione esclusiva svizzera sul salario interessato. Il regime non termina automaticamente nel 2033 o nel 2034: il 2033 è l’ultimo anno fiscale dei ristorni svizzeri all’Italia. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { "@type": "Question", "name": "Chi è considerato nuovo frontaliere secondo il Nuovo Accordo?", "acceptedAnswer": { "@type": "Answer", "text": "È nuovo frontaliere fiscale chi soddisfa la definizione dell’accordo ma non può beneficiare dell’articolo 9 per attività qualificante nel periodo 31 dicembre 2018–17 luglio 2023. La definizione richiede residenza in un comune dell’elenco ufficiale entro 20 km, lavoro in Ticino, Grigioni o Vallese e rientro in linea di principio quotidiano. Il solo cambio di datore non determina il regime. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { "@type": "Question", "name": "La franchigia di €10.000 è cumulabile con altre deduzioni?", "acceptedAnswer": { "@type": "Answer", "text": "Sì. I 10.000 euro si tolgono dal reddito prima di calcolare l'IRPEF; le altre deduzioni, le detrazioni e il credito per l'imposta svizzera si applicano a parte. Nel modello 730 indichi lo stipendio intero nel quadro C: la franchigia la toglie chi calcola l'imposta." } },
 { "@type": "Question", "name": "Quanto pagherò in più rispetto al vecchio regime?", "acceptedAnswer": { "@type": "Answer", "text": "L'imposta italiana residua dipende dal reddito complessivo, dalle deduzioni e detrazioni spettanti, dalle addizionali e dal credito per l'imposta svizzera. Usa dati personali aggiornati e non un importo standard." } },
 { "@type": "Question", "name": "Cosa succede ai vecchi frontalieri dopo il 2033?", "acceptedAnswer": { "@type": "Answer", "text": "I vecchi frontalieri che soddisfano l’articolo 9 mantengono la tassazione esclusiva svizzera sul salario interessato. Il regime non termina automaticamente nel 2033 o nel 2034: il 2033 è l’ultimo anno fiscale dei ristorni svizzeri all’Italia. Fonte ESTV: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { "@type": "Question", "name": "La nuova legge si applica anche a chi lavora fuori Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "L'accordo del 2020 si applica, per la Svizzera, ai frontalieri che soddisfano i requisiti nei Cantoni Ticino, Grigioni e Vallese. Per i nuovi frontalieri qualificati si applicano imposta svizzera alla fonte e imposizione italiana con credito; verifica separatamente la deduzione italiana e le condizioni individuali." } },
 { "@type": "Question", "name": "Cambia qualcosa per la tredicesima e i bonus dei nuovi frontalieri?", "acceptedAnswer": { "@type": "Answer", "text": "No, la tredicesima e i bonus di risultato sono tassati come il resto del reddito lordo svizzero: imposta alla fonte al momento del pagamento e inclusi nella base IRPEF italiana del nuovo frontaliere. La franchigia di 10.000 euro si applica al reddito complessivo annuo (stipendio + tredicesima + bonus) e non può essere frazionata per singola voce. Nella dichiarazione 730/Redditi va indicato l'importo lordo totale percepito nell'anno." } },
 { "@type": "Question", "name": "I contributi LPP del 2° pilastro sono deducibili in Italia?", "acceptedAnswer": { "@type": "Answer", "text": "Distingui i contributi obbligatori LPP dai riscatti volontari e dai versamenti 3a. Per il trattamento italiano verifica le istruzioni vigenti con il certificato di salario; una deduzione svizzera non prova una deduzione italiana. Per i frontalieri fiscali dell’accordo Italia–Svizzera, la FAQ 5.3 AFC esclude la TOU. Per altre categorie verifica condizioni e procedura con l’autorità fiscale. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } }
 ]
 }
 ]
 },

 pillarOssSvizzera: {
 title: 'OSS in Svizzera 2026: stipendi, titolo e offerte',
 description: 'OSS (operatore socio-sanitario) in Svizzera per italiani: stipendi medi, riconoscimento SRK, offerte in Ticino, formazione, confronto con OSS Italia.',
 keywords: 'oss svizzera, operatore socio sanitario svizzera, oss ticino, stipendio oss svizzera, riconoscimento titolo oss srk, lavoro oss lugano, lavoro oss bellinzona',
 ogTitle: 'OSS in Svizzera — Stipendi, Riconoscimento SRK, Offerte 2026',
 ogDescription: 'Vuoi lavorare come OSS in Svizzera? Stipendi, riconoscimento titolo SRK, aziende sanitarie che assumono frontalieri italiani, iter pratico.',
 canonicalPath: '/vita-in-ticino/oss-svizzera/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "OSS in Svizzera 2026 — Guida a Stipendi, Riconoscimento Titolo e Offerte",
 "description": "Lavorare come OSS in Svizzera: equivalenza titoli, procedura SRK, stipendi per fascia di esperienza, aziende sanitarie che assumono frontalieri.",
 "author": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "datePublished": "2026-04-23",
 "dateModified": "2026-04-23",
 "inLanguage": "it",
 "mainEntityOfPage": `${BASE_URL}/vita-in-ticino/oss-svizzera/`,
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Cos'è un OSS e come si chiama in Svizzera?", "acceptedAnswer": { "@type": "Answer", "text": "L'OSS italiano (operatore socio-sanitario) corrisponde in Svizzera alla figura dell'Assistente di cura AFC (FaGe, Fachfrau Gesundheit in tedesco; ASSC, Assistente socio-sanitario in italiano ticinese). È una professione sanitaria regolamentata con formazione triennale che si occupa di igiene, mobilizzazione, somministrazione farmaci sotto supervisione infermieristica." } },
 { "@type": "Question", "name": "Qual è lo stipendio di un OSS in Svizzera?", "acceptedAnswer": { "@type": "Answer", "text": "Dipende dal contratto del datore. Nelle case per anziani con il CCL ROCA (scala valida dal 1° gennaio 2025) un operatore sociosanitario va da CHF 59.198 a CHF 80.686 lordi l'anno, tredicesima compresa, secondo classe e scatti; nelle cliniche private ticinesi (tabella valida dal 1° gennaio 2023) la classe 9A va da CHF 52.963 a CHF 76.361. L'Ente Ospedaliero Cantonale ha una scala propria." } },
 { "@type": "Question", "name": "Come si fa riconoscere il titolo OSS italiano in Svizzera?", "acceptedAnswer": { "@type": "Answer", "text": "La domanda di riconoscimento si presenta online alla Croce Rossa Svizzera (CRS/SRK), con diploma e curriculum formativo. La tassa indicata dalla CRS è di CHF 930 se non servono misure di compensazione e di CHF 1.000 se servono; le misure si pagano a parte. Dal dossier completo alla prima decisione possono passare fino a quattro mesi. La CRS stabilisce se il titolo è riconosciuto direttamente o a quali condizioni (pagina CRS consultata a dicembre 2026)." } },
 { "@type": "Question", "name": "Quali strutture assumono OSS italiani in Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "Le principali strutture che assumono frontalieri OSS sono: Ente Ospedaliero Cantonale (Ospedale Civico Lugano, Ospedale Beata Vergine Mendrisio, Ospedale San Giovanni Bellinzona), Cliniche private (Moncucco, Luganese, Sant'Anna), Case per anziani (Cigno Bianco, Serena, ecc.), agenzie di cure a domicilio (Spitex, SCuDo). La job board aggiornata raccoglie le posizioni settimanalmente." } },
 { "@type": "Question", "name": "Conviene fare l'OSS in Svizzera invece che in Italia?", "acceptedAnswer": { "@type": "Answer", "text": "Sì, se si ha accesso ai valichi ticinesi. Lo stipendio netto mensile di un OSS in Svizzera (frontaliere) è circa €2.800-3.400, contro €1.300-1.600 in Italia per un ruolo equivalente. Il differenziale netto compensa ampiamente i costi di pendolarismo e il carico fiscale del nuovo regime. Il mercato svizzero è inoltre stabile e in costante crescita per effetto dell'invecchiamento della popolazione." } },
 { "@type": "Question", "name": "Quanto dura la formazione ASSC in Svizzera e si può fare da frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "L'attestato federale di operatore sociosanitario (ASSC) si ottiene in Ticino con un tirocinio in azienda di 3 anni per maggiorenni (18 anni compiuti entro l'anno), con la teoria alla Scuola per operatori sociosanitari del Centro professionale sociosanitario di Mendrisio; per i minorenni c'è la scuola a tempo pieno di 4 anni a Giubiasco-Canobbio. Il tirocinio richiede un contratto con un'azienda formatrice. Per il salario dell'apprendista orientamento.ch riporta, a titolo di raccomandazione, circa CHF 741, 988 e 1.256 al mese nei tre anni; gli importi variano per cantone e datore." } },
 { "@type": "Question", "name": "Quali sono le differenze tra OSS, ASSC e infermiere in Ticino?", "acceptedAnswer": { "@type": "Answer", "text": "L'ASSC (operatore sociosanitario AFC) è la figura svizzera più vicina all'OSS italiano, ma ha una formazione triennale: svolge cure di base, igiene, mobilizzazione e, su indicazione del personale infermieristico, prepara e somministra farmaci. L'infermiere si forma in una scuola specializzata superiore (SSS) o universitaria professionale (SUP), ha autonomia clinica e pianifica le cure. Nelle case per anziani con il CCL ROCA (scala 2025) l'operatore sociosanitario va da CHF 59.198 a CHF 80.686 lordi l'anno e l'infermiere da CHF 66.841 a CHF 93.503, tredicesima compresa." } },
 { "@type": "Question", "name": "Quali turni lavorano gli OSS in Ticino e come sono retribuiti?", "acceptedAnswer": { "@type": "Answer", "text": "Negli ospedali e nelle case per anziani si lavora su turni di mattino, pomeriggio e notte. Orari, indennità per notti, domeniche, festivi e picchetto sono fissati dal contratto collettivo o dal regolamento del datore: chiedili prima di firmare. La legge sul lavoro prevede di regola almeno 11 ore consecutive di riposo al giorno." } }
 ]
 }
 ]
 },

 pillarStipendiChVsIt: {
 title: 'Stipendi Svizzera vs Italia 2026 — confrontare il netto',
 description: 'Come confrontare retribuzioni nette e costo della vita tra Svizzera e Italia: imposte, contributi e indice Eurostat 2025, con i limiti del confronto nazionale.',
 keywords: 'stipendi svizzera italia, confronto retribuzioni svizzera italia, differenza stipendio svizzera italia, stipendio netto frontaliere, costo della vita svizzera italia, vale la pena fare il frontaliere',
 ogTitle: 'Stipendi Svizzera vs Italia 2026 — confrontare il netto',
 ogDescription: 'Come confrontare retribuzione netta e spese reali tra Svizzera e Italia, con i limiti dell’indice nazionale Eurostat 2025.',
 canonicalPath: '/statistiche/stipendi-svizzera-vs-italia/',
 structuredData: [
 {
 "@context": "https://schema.org",
 "@type": "Article",
 "headline": "Stipendi Svizzera vs Italia 2026 — confrontare il netto",
 "description": "Come confrontare retribuzioni nette e costo della vita tra Svizzera e Italia: imposte, contributi e indice Eurostat 2025, con i limiti del confronto nazionale.",
 "author": { "@type": "Organization", "@id": "https://frontaliereticino.ch/#organization", "name": "Frontaliere Ticino" },
 "publisher": { "@id": "https://frontaliereticino.ch/#organization" },
 "datePublished": "2026-04-23",
 "dateModified": "2026-10-29",
 "inLanguage": "it",
 "mainEntityOfPage": `${BASE_URL}/statistiche/stipendi-svizzera-vs-italia/`,
 "speakable": SPEAKABLE_SECTION
 },
 {
 "@context": "https://schema.org",
 "@type": "FAQPage",
 "mainEntity": [
 { "@type": "Question", "name": "Di quanto sono più alti gli stipendi in Svizzera rispetto all'Italia?", "acceptedAnswer": { "@type": "Answer", "text": "Le retribuzioni variano per professione, esperienza, contratto collettivo e percentuale d'impiego. Confronta dati riferiti allo stesso ruolo, alla stessa area e allo stesso anno; una media generale non predice lo stipendio individuale." } },
 { "@type": "Question", "name": "Il costo della vita a Lugano è più alto di Milano?", "acceptedAnswer": { "@type": "Answer", "text": "Eurostat confronta i livelli nazionali dei prezzi: nel 2025 l'indice complessivo dei consumi delle famiglie era circa 171 in Svizzera e 100 in Italia (UE=100). L'indice non misura gli affitti di Lugano e Milano; per un confronto locale servono prezzi omogenei e aggiornati." } },
 { "@type": "Question", "name": "Quali settori hanno il differenziale più ampio?", "acceptedAnswer": { "@type": "Answer", "text": "Il confronto salariale varia per professione, esperienza, contratto collettivo, percentuale d'impiego e luogo di lavoro. Confronta offerte o statistiche riferite allo stesso ruolo e allo stesso anno invece di applicare percentuali generali per settore." } },
 { "@type": "Question", "name": "Vale sempre la pena fare il frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "La convenienza dipende da salario netto, imposte e contributi, assicurazione, cambio, tragitto e organizzazione familiare. Confronta un'offerta reale con un'alternativa italiana equivalente; non esiste una distanza o un incremento mensile valido per tutti." } },
 { "@type": "Question", "name": "Le tasse in Svizzera cancellano il vantaggio stipendiale?", "acceptedAnswer": { "@type": "Answer", "text": "Il vantaggio netto dipende da salario, contributi, imposte, assicurazione, cambio e costi di pendolarismo. Per i nuovi frontalieri fiscali il confronto deve includere anche l’imposta italiana con credito per quella svizzera. I vecchi qualificati restano tassati esclusivamente in Svizzera sul salario dell’articolo 9, senza passaggio automatico nel 2034. Usa il simulatore con i tuoi dati. https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" } },
 { "@type": "Question", "name": "Quanto vale il potere d'acquisto reale dei salari svizzeri?", "acceptedAnswer": { "@type": "Answer", "text": "Eurostat confronta i livelli nazionali dei prezzi: nel 2025 l'indice complessivo dei consumi delle famiglie era circa 171 in Svizzera e 100 in Italia (UE=100). L'indice non confronta gli affitti delle singole città né sostituisce un budget familiare basato su spese effettive." } },
 { "@type": "Question", "name": "In quali ruoli non conviene diventare frontaliere?", "acceptedAnswer": { "@type": "Answer", "text": "Non esiste una categoria di ruolo che sia sempre conveniente o sconveniente. Confronta la retribuzione effettiva con imposte, contributi, assicurazione, trasporto, tempi di viaggio e necessità familiari." } }
 ]
 }
 ]
 },

  'social-hub': {
    title: 'Lavoro, stipendio e notizie per frontalieri | Frontaliere Ticino',
    description: 'Dai social alle risorse utili: offerte di lavoro in Ticino, calcolo dello stipendio netto, traffico ai valichi, guide e riepilogo settimanale.',
    keywords: 'offerte lavoro Ticino, stipendio netto frontaliere, traffico dogane, guide frontalieri',
    ogTitle: 'Risorse per frontalieri — Frontaliere Ticino',
    ogDescription: 'Offerte di lavoro, strumenti per il netto, traffico ai valichi e guide pratiche per frontalieri.',
    canonicalPath: '/social/',
    structuredData: {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: 'Risorse per frontalieri — Frontaliere Ticino',
      url: `${BASE_URL}/social/`,
      description: 'Offerte di lavoro, strumenti per il netto, traffico ai valichi e guide pratiche per frontalieri.',
      inLanguage: 'it',
    },
  },

  // ─── Author profile pages (Google News A1 — E-E-A-T) ─────────────────────
  // Derived from the registry (data/authors.ts), never copied by hand: the
  // copies that lived here kept the superseded expertise text after the
  // registry was corrected (PR 11327). The SPA, the static build
  // (build-plugins/shared/authorEditorial.ts) and llms.txt all read the same
  // resolver, services/seo/authorProfileMetadata.ts. Guard:
  // tests/author-metadata-single-source.test.ts.
  ...authorSeoPageEntries(),

};

export default currentPensionContent(withCurrentCopyrightNotice(SEO_PAGES_METADATA));
