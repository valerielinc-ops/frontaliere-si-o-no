import type { CareerLocale } from './careerLandingsData';

// Swiss local time in January is CET (UTC+1).
export const SCHOOL_COMPETITIONS_DEADLINE = '2027-01-08T17:00:00+01:00';
export const SCHOOL_COMPETITIONS_OFFICIAL = 'https://www.ti.ch/concorsiscolastici';
export const SCHOOL_COMPETITIONS_FULL_NOTICE = 'https://www4.ti.ch/fileadmin/DECS/SA/concorsi_scolastici/2027-2028_FU-230-26_Annuncio_completo_Concorsi_scolastici.pdf';
export const SCHOOL_COMPETITIONS_PDF = 'https://www.amtsblattportal.ch/api/v1/publications/63a557fe-573e-4056-a965-46d59932e8a2/pdf';

type SchoolCompetitionCopy = {
  openTitle: string;
  closedTitle: string;
  deadline: string;
  closed: string;
  categories: string;
  duration: string;
  apply: string;
  next: string;
  official: string;
  fullNotice: string;
  pdf: string;
  gazette: string;
};

export const SCHOOL_COMPETITIONS_COPY: Record<CareerLocale, SchoolCompetitionCopy> = {
  it: {
    openTitle: 'Concorsi scolastici Ticino 2027/28: scadenza 8 gennaio',
    closedTitle: 'Concorsi scolastici Ticino 2027/28: bando chiuso',
    deadline: '8 gennaio 2027 alle 17:00 (ora svizzera)',
    closed: 'Il concorso generale 2027/28 si è chiuso l’8 gennaio alle 17:00 (ora svizzera).',
    categories: 'Il bando riguarda docenti e operatori scolastici di scuole medie, medie superiori, speciali, professionali del secondario II e specializzate superiori. Comprende anche educazione precoce speciale, operatori pedagogici per l’integrazione, sostegno pedagogico per infanzia ed elementari, unità scolastiche differenziate delle elementari, docenti di lingua e integrazione e classi per il Centro federale d’asilo.',
    duration: 'Il bando è per l’anno scolastico 2027/28, con inizio previsto il 1° settembre 2027. Per alcune materie il Cantone può assegnare incarichi biennali fino al 2029 o triennali fino al 2030, secondo le esigenze di servizio e i requisiti del bando.',
    apply: 'Per partecipare, accedi a GAGI dal sito del Cantone, compila il formulario, carica gli allegati in PDF e convalida l’invio. Consulta il punto 10 delle Norme generali per l’elenco applicabile alla tua situazione, che comprende curriculum, titoli di studio e professionali, eventuali abilitazioni, certificati di lavoro ed estratti del casellario. Il questionario sul casellario giudiziale è richiesto a tutti. Il Cantone pubblica anche il questionario sullo stato di salute e il modulo per richiedere il codice dell’estratto specifico per privati.',
    next: 'Per il prossimo concorso generale, controlla il Foglio ufficiale di inizio dicembre. Il Cantone pubblica le date e le modalità di candidatura per ogni nuovo bando.',
    official: 'Bandi scolastici sul sito del Cantone',
    fullNotice: 'Bando completo e documentazione (PDF)',
    pdf: 'Avviso del Foglio ufficiale (PDF firmato)',
    gazette: 'Offerte aperte del Foglio ufficiale',
  },
  en: {
    openTitle: 'Ticino teaching competitions 2027/28: 8 January deadline',
    closedTitle: 'Ticino teaching competitions 2027/28: applications closed',
    deadline: '8 January 2027 at 17:00 Swiss time',
    closed: 'The general call for 2027/28 closed on 8 January at 17:00 Swiss time.',
    categories: 'The call covers teachers and education staff in lower and upper secondary schools, special schools, upper secondary vocational schools and higher professional colleges. It also covers early special education, inclusion staff, educational support in kindergarten and primary schools, specialised primary units, language and integration teachers, and classes for the federal asylum centre.',
    duration: 'The call covers the 2027/28 school year, with an expected start on 1 September 2027. In some subjects, the canton may offer two-year appointments through 2029 or three-year appointments through 2030, depending on staffing needs and the eligibility criteria.',
    apply: 'Sign in to GAGI from the cantonal website, fill in the online form, upload your attachments as PDFs and confirm submission. Section 10 of the general rules lists the documents for your situation, including a CV, academic and professional qualifications, teaching credentials where applicable, employment certificates and criminal record extracts. All applicants must complete the criminal record questionnaire. The canton also provides the health questionnaire and the form for requesting the code for a special private extract.',
    next: 'Check the official gazette in early December for the next general call. The canton publishes deadlines and application instructions for each new round.',
    official: 'School competitions on the cantonal website',
    fullNotice: 'Full notice and required documents (PDF)',
    pdf: 'Official gazette notice (signed PDF)',
    gazette: 'Open vacancies in the official gazette',
  },
  de: {
    openTitle: 'Lehrerstellen Tessin 2027/28: Frist am 8. Januar',
    closedTitle: 'Lehrerstellen Tessin 2027/28: Frist abgelaufen',
    deadline: '8. Januar 2027 um 17:00 Uhr Schweizer Zeit',
    closed: 'Die allgemeine Ausschreibung 2027/28 endete am 8. Januar um 17:00 Uhr Schweizer Zeit.',
    categories: 'Die Ausschreibung umfasst Lehr- und Fachpersonal an Schulen der Sekundarstufen I und II, Sonderschulen, Berufsfachschulen der Sekundarstufe II und höheren Fachschulen. Hinzu kommen heilpädagogische Früherziehung, pädagogische Integrationsfachkräfte, schulische Förderung in Kindergarten und Primarschule, spezialisierte Primarschuleinheiten, Sprach- und Integrationsunterricht sowie Klassen für das Bundesasylzentrum.',
    duration: 'Die Ausschreibung gilt für das Schuljahr 2027/28 mit vorgesehenem Stellenantritt am 1. September 2027. Für einzelne Fächer kann der Kanton je nach Bedarf und bei erfüllten Voraussetzungen Aufträge für zwei Jahre bis 2029 oder für drei Jahre bis 2030 vergeben.',
    apply: 'Melden Sie sich über die Kantonswebsite bei GAGI an, füllen Sie das Onlineformular aus, laden Sie die Beilagen als PDF hoch und bestätigen Sie die Einreichung. Ziffer 10 der allgemeinen Bestimmungen nennt die Unterlagen für Ihre Situation, darunter Lebenslauf, Bildungs- und Berufsabschlüsse, gegebenenfalls Lehrbefähigungen, Arbeitszeugnisse und Strafregisterauszüge. Alle Bewerbenden müssen den Fragebogen zum Strafregister ausfüllen. Der Kanton stellt auch den Gesundheitsfragebogen und das Formular für den Code zum Sonderprivatauszug bereit.',
    next: 'Beachten Sie für die nächste allgemeine Ausschreibung das Amtsblatt von Anfang Dezember. Der Kanton veröffentlicht Fristen und Bewerbungsmodalitäten für jede neue Ausschreibung.',
    official: 'Schulausschreibungen auf der Kantonswebsite',
    fullNotice: 'Vollständige Ausschreibung und Unterlagen (PDF)',
    pdf: 'Ausschreibung im Amtsblatt (signiertes PDF)',
    gazette: 'Offene Stellen im Amtsblatt',
  },
  fr: {
    openTitle: 'Concours enseignants au Tessin 2027/28 : délai au 8 janvier',
    closedTitle: 'Concours enseignants au Tessin 2027/28 : clôturé',
    deadline: '8 janvier 2027 à 17 h, heure suisse',
    closed: 'Le concours général 2027/28 a pris fin le 8 janvier à 17 h, heure suisse.',
    categories: 'Le concours concerne le personnel enseignant et éducatif des écoles du secondaire I et II, des écoles spécialisées, des écoles professionnelles du secondaire II et des écoles supérieures. Il couvre aussi l’éducation précoce spécialisée, les services d’intégration et de soutien pédagogique au préscolaire et au primaire, les unités différenciées du primaire, l’enseignement de langue et d’intégration et les classes du centre fédéral d’asile.',
    duration: 'Le concours porte sur l’année scolaire 2027/28, avec une prise de fonctions prévue le 1er septembre 2027. Pour certaines matières, le canton peut proposer des engagements de deux ans jusqu’en 2029 ou de trois ans jusqu’en 2030, selon les besoins du service et les conditions du concours.',
    apply: 'Connectez-vous à GAGI depuis le site cantonal, remplissez le formulaire, joignez les pièces en PDF et validez l’envoi. Le point 10 des dispositions générales précise les pièces à fournir selon votre situation, dont le CV, les diplômes, les titres professionnels, les autorisations d’enseigner le cas échéant, les certificats de travail et les extraits du casier judiciaire. Le questionnaire sur le casier judiciaire est exigé de tous les candidats. Le canton fournit aussi le questionnaire de santé et le formulaire de demande de code pour l’extrait spécial destiné à des particuliers.',
    next: 'Consultez la Feuille officielle de début décembre pour le prochain concours général. Le canton publie les dates et les modalités de candidature à chaque nouvelle édition.',
    official: 'Concours scolaires sur le site cantonal',
    fullNotice: 'Avis complet et pièces requises (PDF)',
    pdf: 'Avis de la Feuille officielle (PDF signé)',
    gazette: 'Offres ouvertes de la Feuille officielle',
  },
};
