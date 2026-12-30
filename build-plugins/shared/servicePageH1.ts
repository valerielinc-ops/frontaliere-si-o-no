/**
 * H1 of the service pages whose heading repeats the title.
 *
 * differentiateH1FromTitle tells the two apart with a label («(guida
 * frontaliere)», «(cross-border guide)»), which says nothing on a privacy or
 * bank page. Keyed by Italian source path; a locale is missing where the page
 * already has a heading of its own.
 */
type H1Locale = 'it' | 'en' | 'de' | 'fr';

export const SERVICE_PAGE_H1: Readonly<Record<string, Partial<Record<H1Locale, string>>>> = {
  '/compara-servizi/cambio-franco-euro/': {
    it: 'Quanti euro ricevi per i tuoi franchi',
    en: 'How many euros you get for your Swiss francs',
    de: 'So viele Euro erhalten Sie für Ihre Franken',
    fr: "Combien d'euros recevez-vous pour vos francs suisses",
  },
  '/compara-servizi/confronta-banche/': {
    it: 'Conti bancari in Svizzera e in Italia a confronto',
    en: 'Compare Swiss and Italian bank accounts',
    de: 'Schweizer und italienische Bankkonten im Vergleich',
    fr: 'Comparer les comptes bancaires suisses et italiens',
  },
  '/compara-servizi/confronta-casse-malati/': {
    en: 'Compare LAMal health insurance premiums in Ticino',
    de: 'Krankenkassenprämien im Tessin vergleichen',
    fr: 'Comparer les primes des caisses maladie au Tessin',
  },
  '/calcola-stipendio/confronto-netto-2025-2026-entro-20km/': {
    en: 'Net pay in 2025 and 2026 if you live within 20 km of the border',
    de: 'Nettolohn 2025 und 2026 bei Wohnsitz bis 20 km von der Grenze',
    fr: 'Salaire net en 2025 et 2026 à moins de 20 km de la frontière',
  },
  '/calcola-stipendio/confronto-netto-2025-2026-oltre-20km/': {
    en: 'Net pay in 2025 and 2026 if you live over 20 km from the border',
    de: 'Nettolohn 2025 und 2026 bei Wohnsitz über 20 km von der Grenze',
    fr: 'Salaire net en 2025 et 2026 à plus de 20 km de la frontière',
  },
  '/calcola-stipendio/confronto-permesso-g-vs-b-entro-20km/': {
    en: 'G or B permit: which one leaves you more within 20 km',
    de: 'Bewilligung G oder B: Was bleibt bis 20 km netto übrig',
    fr: 'Permis G ou B : lequel vous laisse plus à moins de 20 km',
  },
  '/calcola-stipendio/confronto-permesso-g-vs-b-oltre-20km/': {
    en: 'G or B permit: which one leaves you more beyond 20 km',
    de: 'Bewilligung G oder B: Was bleibt über 20 km netto übrig',
    fr: 'Permis G ou B : lequel vous laisse plus à plus de 20 km',
  },
  '/vita-in-ticino/outlet-svizzera-fox-town-mendrisio/': {
    en: 'Fox Town Mendrisio: opening hours, brands and parking',
    de: 'Fox Town Mendrisio: Öffnungszeiten, Marken und Parkplätze',
    fr: 'Fox Town Mendrisio : horaires, marques et parking',
  },
  '/tasse-e-pensione/ristorni-fiscali/': { it: 'Ristorni dei frontalieri 2026: quanto arriva ai comuni di confine' },
  '/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2026/': { it: 'Aliquote 2026 dell’imposta alla fonte in Ticino' },
  '/tfr-liquidazione-frontaliere/': { it: 'TFR italiano e secondo pilastro svizzero a confronto' },
  '/contratti-lavoro-svizzera/': { it: 'I contratti collettivi di lavoro in Svizzera e in Ticino' },
  '/statistiche/stipendi-svizzera-vs-italia/': { it: 'Quanto si guadagna in Svizzera e in Italia nel 2026' },
  // No «you approve»: a proposal left unanswered for 12 hours is accepted and sent.
  '/automatizza-ricerca-lavoro-svizzera/': {
    en: 'Job search in Switzerland: proposals and applications for 30 days',
    de: 'Jobsuche in der Schweiz: Vorschläge und Bewerbungen für 30 Tage',
    fr: "Recherche d'emploi en Suisse : propositions et candidatures pendant 30 jours",
  },
  '/aziende-candidature-spontanee/': {
    it: 'Chi accetta candidature spontanee',
    en: 'Who accepts spontaneous applications',
    de: 'Wer Spontanbewerbungen annimmt',
    fr: 'Qui accepte les candidatures spontanées',
  },
  '/pubblica-offerta-gratuita/': {
    it: 'Pubblica la tua offerta di lavoro, è gratis',
    en: 'Publish your job offer for free',
    de: 'Stellenangebot kostenlos veröffentlichen',
    fr: "Publiez gratuitement votre offre d'emploi",
  },
  '/autori/': {
    it: 'Chi firma i nostri contenuti',
    en: 'Who signs our content',
    de: 'Wer unsere Inhalte zeichnet',
    fr: 'Qui signe nos contenus',
  },
  '/autori/laura-bianchi/': { it: 'Laura Bianchi', en: 'Laura Bianchi', de: 'Laura Bianchi', fr: 'Laura Bianchi' },
  '/autori/marco-ferrari/': { it: 'Marco Ferrari', en: 'Marco Ferrari', de: 'Marco Ferrari', fr: 'Marco Ferrari' },
  '/autori/samuele-valente/': { it: 'Samuele Valente', en: 'Samuele Valente', de: 'Samuele Valente', fr: 'Samuele Valente' },
  '/metodologia/': {
    it: 'Come scriviamo e controlliamo gli articoli',
    en: 'How we write and check our articles',
    de: 'So schreiben und prüfen wir unsere Artikel',
    fr: 'Comment nous rédigeons et vérifions nos articles',
  },
  '/correzioni/': {
    it: 'Come correggiamo gli errori',
    en: 'How we correct errors',
    de: 'So korrigieren wir Fehler',
    fr: 'Comment nous corrigeons les erreurs',
  },
  '/privacy/': {
    it: 'Come trattiamo i tuoi dati personali',
    en: 'How we handle your personal data',
    de: 'So gehen wir mit Ihren personenbezogenen Daten um',
    fr: 'Comment nous traitons vos données personnelles',
  },
  '/eliminazione-dati/': {
    it: 'Come chiedere la cancellazione dei tuoi dati',
    en: 'How to have your personal data deleted',
    de: 'So lassen Sie Ihre personenbezogenen Daten löschen',
    fr: 'Comment faire supprimer vos données personnelles',
  },
  '/termini-di-servizio/': {
    it: 'Condizioni d’uso di Frontaliere Ticino',
    en: 'Terms for using Frontaliere Ticino',
    de: 'Bedingungen für die Nutzung von Frontaliere Ticino',
    fr: "Conditions d'utilisation de Frontaliere Ticino",
  },
  '/contattaci/': { it: 'Scrivi alla redazione' },
  '/mappa-del-sito/': { it: 'Tutte le sezioni del sito' },
  '/stato-api/': { it: 'Stato dei servizi e delle fonti dati' },
};

export function servicePageH1(sourcePath: string, locale: H1Locale): string | undefined {
  return Object.hasOwn(SERVICE_PAGE_H1, sourcePath) ? SERVICE_PAGE_H1[sourcePath][locale] : undefined;
}
