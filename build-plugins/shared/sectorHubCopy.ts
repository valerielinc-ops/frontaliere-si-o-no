/**
 * Search copy of the Ticino hubs whose label alone is not what people type.
 *
 * `buildSectorHubSeo` builds every hub from its display label («Lavoro
 * Commercio al dettaglio»). Shop staff search «commessa» or «cassiera», young
 * people search «apprendistato 2027», and a few hubs share a job with a guide
 * page (/lavoro-ticino-operaio/, /lavoro-ticino-impiegato/, /stage-lugano/):
 * their titles say that this is the list of ads, not the guide.
 */
import { clampSiteSuffix, formatSeoTitle } from './seoContentTokensPure';
import type { JobBoardLocale } from '../jobBoardSeoPure';
import type { SectorHubKey } from './jobSectorPaths';

export interface SectorHubCopyContext {
  /** Active ads, zero or more. */
  readonly count: number;
  /** Calendar year shown by the other hubs. */
  readonly year: string;
  /** Year in which the advertised apprenticeships start, when the ads say it. */
  readonly startYear?: number;
  /** What the listing contains today (`sectorEvidenceSentence`). */
  readonly live: string;
  /** «offerta»/«offerte» and its equivalents, already matched to `count`. */
  readonly countNoun: string;
}

export interface SectorHubCopy {
  readonly title: string;
  readonly ogT: string;
  readonly desc: string;
  readonly h1: string;
  readonly intro: string;
  readonly question: string;
  readonly answer: string;
}

interface CopyEntry {
  /** Start of the title, before the place, the year and the count. */
  readonly keyword: string;
  /** Meta description; `ads` is «26 offerte», or a countless noun with no ads. */
  readonly desc: (ads: string, forYear: string) => string;
  readonly h1: (ads: string, forYear: string) => string;
  /** The subject is «this page»: the evidence sentence that follows refers to it. */
  readonly lead: string;
  readonly note?: string;
  readonly question: string;
}

const LOCATION: Record<JobBoardLocale, string> = { it: 'Ticino', en: 'Ticino', de: 'Tessin', fr: 'Tessin' };

/** Used in place of «26 offerte» while a hub has no ads. */
const NO_COUNT: Record<JobBoardLocale, string> = {
  it: 'nessuna offerta oggi', en: 'no openings today', de: 'heute keine Stellen', fr: 'aucune offre ouverte',
};

const FOR_YEAR: Record<JobBoardLocale, (year: number) => string> = {
  it: (year) => ` per il ${year}`,
  en: (year) => ` for ${year}`,
  de: (year) => ` für ${year}`,
  fr: (year) => ` pour ${year}`,
};

/** True only of the ads that state a year: many do not. */
const START_YEAR_NOTE: Record<JobBoardLocale, (year: number) => string> = {
  it: (year) => `Gli annunci che indicano l’anno di inizio parlano soprattutto del ${year}.`,
  en: (year) => `Most of the ads that state a start year mention ${year}.`,
  de: (year) => `Inserate mit Angabe zum Lehrbeginn nennen meist ${year}.`,
  fr: (year) => `Les annonces qui précisent l’année de début citent surtout ${year}.`,
};

const ACCESS_NOTE: Record<JobBoardLocale, string> = {
  it: 'Gli annunci sono leggibili senza accesso; un accesso gratuito permette di proseguire alla candidatura ufficiale.',
  en: "Read full listings without signing in. Free sign-in is required to continue to the employer's official application page.",
  de: 'Die Inserate sind ohne Anmeldung lesbar. Für die offizielle Bewerbung ist eine kostenlose Anmeldung erforderlich.',
  fr: "Les annonces sont lisibles sans connexion. Une connexion gratuite est nécessaire pour accéder à la candidature officielle de l'employeur.",
};

const ANSWER: Record<JobBoardLocale, { some: (ads: string) => string; none: string }> = {
  it: { some: (ads) => `Oggi l’elenco contiene ${ads}. Si aggiorna ogni giorno.`, none: 'Oggi non ci sono annunci attivi. L’elenco si aggiorna ogni giorno.' },
  en: { some: (ads) => `The list contains ${ads} today. It is updated every day.`, none: 'There are no active ads today. The list is updated every day.' },
  de: { some: (ads) => `Heute enthält die Liste ${ads}. Sie wird täglich aktualisiert.`, none: 'Heute gibt es keine aktiven Inserate. Die Liste wird täglich aktualisiert.' },
  fr: { some: (ads) => `La liste contient ${ads} aujourd’hui. Elle est mise à jour chaque jour.`, none: 'Aucune annonce active aujourd’hui. La liste est mise à jour chaque jour.' },
};

const COPY: Partial<Record<SectorHubKey, Record<JobBoardLocale, CopyEntry>>> = {
  apprendistato: {
    it: {
      keyword: 'Apprendistato',
      desc: (ads, forYear) => `Apprendistato in Ticino${forYear}: ${ads} con professione, azienda formatrice e sede. Elenco aggiornato ogni giorno, senza stage.`,
      h1: (ads, forYear) => `Posti di apprendistato in Ticino${forYear}: ${ads}`,
      lead: 'Questa pagina raccoglie i posti di apprendistato in Ticino, con attestato AFC o certificato CFP.',
      note: 'Gli stage sono in una pagina a parte.',
      question: 'Quanti posti di apprendistato ci sono in Ticino?',
    },
    en: {
      keyword: 'Apprenticeships',
      desc: (ads, forYear) => `Apprenticeships in Ticino${forYear}: ${ads} with trade, training company and workplace. Updated every day, internships excluded.`,
      h1: (ads, forYear) => `Apprenticeship places in Ticino${forYear}: ${ads}`,
      lead: 'This page collects the apprenticeship places in Ticino that lead to a Swiss federal certificate (AFC or CFP).',
      note: 'Internships have their own page.',
      question: 'How many apprenticeship places are there in Ticino?',
    },
    de: {
      keyword: 'Lehrstellen',
      desc: (ads, forYear) => `Lehrstellen im Tessin${forYear}: ${ads} mit Beruf, Lehrbetrieb und Arbeitsort. Täglich aktualisiert, ohne Praktika.`,
      h1: (ads, forYear) => `Offene Lehrstellen im Tessin${forYear}: ${ads}`,
      lead: 'Diese Seite sammelt die offenen Lehrstellen im Tessin mit Abschluss EFZ oder EBA.',
      note: 'Praktika haben eine eigene Seite.',
      question: 'Wie viele Lehrstellen gibt es im Tessin?',
    },
    fr: {
      keyword: 'Apprentissage',
      desc: (ads, forYear) => `Apprentissage au Tessin${forYear} : ${ads} avec métier, entreprise formatrice et lieu. Liste mise à jour chaque jour, sans les stages.`,
      h1: (ads, forYear) => `Places d’apprentissage au Tessin${forYear} : ${ads}`,
      lead: 'Cette page rassemble les places d’apprentissage au Tessin, avec CFC ou AFP.',
      note: 'Les stages ont leur propre page.',
      question: 'Combien de places d’apprentissage y a-t-il au Tessin ?',
    },
  },
  commercio: {
    it: {
      keyword: 'Lavoro commessa, venditrice e cassiera',
      desc: (ads) => `Lavoro in negozio in Ticino: ${ads} per commessa, venditrice, cassiera e personale di vendita. Elenco aggiornato ogni giorno.`,
      h1: (ads) => `Lavoro come commessa, venditrice o cassiera in Ticino: ${ads}`,
      lead: 'Questa pagina raccoglie le offerte dei negozi e dei supermercati in Ticino: commessa e commesso, venditrice e venditore, cassiera e cassiere, impiegati del commercio al dettaglio.',
      question: 'Quante offerte ci sono per commessa, venditrice e cassiera in Ticino?',
    },
    en: {
      keyword: 'Shop assistant and cashier jobs',
      desc: (ads) => `Shop jobs in Ticino: ${ads} for shop assistants, sales associates and cashiers. The list is updated every day.`,
      h1: (ads) => `Shop assistant, sales and cashier jobs in Ticino: ${ads}`,
      lead: 'This page collects the openings in shops and supermarkets in Ticino: shop assistants, sales associates, cashiers and trained retail staff.',
      question: 'How many shop jobs are there in Ticino?',
    },
    de: {
      keyword: 'Jobs Verkäuferin und Verkäufer',
      desc: (ads) => `Arbeiten im Detailhandel im Tessin: ${ads} für Verkäuferinnen, Verkäufer und Kassenpersonal. Täglich aktualisiert.`,
      h1: (ads) => `Verkauf, Laden und Kasse im Tessin: ${ads}`,
      lead: 'Diese Seite sammelt die offenen Stellen in Läden und Supermärkten im Tessin: Verkäuferinnen und Verkäufer, Kassenpersonal und Detailhandelsfachleute.',
      question: 'Wie viele Stellen gibt es im Detailhandel im Tessin?',
    },
    fr: {
      keyword: 'Emploi vendeuse, vendeur et caissière',
      desc: (ads) => `Travailler en magasin au Tessin : ${ads} pour vendeuse, vendeur, caissière et caissier. Liste mise à jour chaque jour.`,
      h1: (ads) => `Emploi en magasin au Tessin : ${ads} pour la vente et la caisse`,
      lead: 'Cette page rassemble les offres des magasins et des supermarchés au Tessin : vendeuses et vendeurs, caissières et caissiers, gestionnaires du commerce de détail.',
      question: 'Combien d’offres y a-t-il en magasin au Tessin ?',
    },
  },
  impiegati: {
    it: {
      keyword: 'Impiegati d’ufficio e segretarie',
      desc: (ads) => `Lavoro d’ufficio in Ticino: ${ads} tra amministrazione, segretariato, assistenza di direzione e back office. Aggiornate ogni giorno.`,
      h1: (ads) => `Lavoro d’ufficio in Ticino: ${ads} per impiegati e segretarie`,
      lead: 'Questa pagina raccoglie le offerte d’ufficio in Ticino: amministrazione, segretariato, assistenza di direzione, back office e impiego di commercio.',
      note: 'Gli apprendistati sono in una pagina a parte.',
      question: 'Quante offerte per impiegati d’ufficio ci sono in Ticino?',
    },
    en: {
      keyword: 'Office and secretary jobs',
      desc: (ads) => `Office jobs in Ticino: ${ads} in administration, secretarial work, management assistance and back office. Updated every day.`,
      h1: (ads) => `Office work in Ticino: ${ads} for administrative staff`,
      lead: 'This page collects the office jobs in Ticino: administration, secretarial work, management assistance, back office and commercial employees.',
      note: 'Apprenticeships have their own page.',
      question: 'How many office jobs are there in Ticino?',
    },
    de: {
      keyword: 'Jobs Büro und Sekretariat',
      desc: (ads) => `Büroarbeit im Tessin: ${ads} in Administration, Sekretariat, Direktionsassistenz und Backoffice. Täglich aktualisiert.`,
      h1: (ads) => `Büro und Administration im Tessin: ${ads}`,
      lead: 'Diese Seite sammelt die Bürostellen im Tessin: Administration, Sekretariat, Direktionsassistenz, Backoffice und kaufmännische Stellen.',
      note: 'Lehrstellen haben eine eigene Seite.',
      question: 'Wie viele Bürostellen gibt es im Tessin?',
    },
    fr: {
      keyword: 'Emploi bureau et secrétariat',
      desc: (ads) => `Emploi de bureau au Tessin : ${ads} en administration, secrétariat, assistance de direction et back-office. Mis à jour chaque jour.`,
      h1: (ads) => `Travail de bureau au Tessin : ${ads} en administration et secrétariat`,
      lead: 'Cette page rassemble les offres de bureau au Tessin : administration, secrétariat, assistance de direction, back-office et emplois de commerce.',
      note: 'Les apprentissages ont leur propre page.',
      question: 'Combien d’offres d’emploi de bureau y a-t-il au Tessin ?',
    },
  },
  stage: {
    it: {
      keyword: 'Stage',
      desc: (ads) => `Stage in Ticino: ${ads} con azienda, sede e requisiti indicati nell’annuncio. Elenco aggiornato ogni giorno, senza apprendistati.`,
      h1: (ads) => `Stage aperti in Ticino: ${ads}`,
      lead: 'Questa pagina raccoglie gli stage aperti in Ticino, nelle aziende e negli enti pubblici.',
      note: 'Gli apprendistati AFC e CFP sono in una pagina a parte.',
      question: 'Quanti stage ci sono in Ticino?',
    },
    en: {
      keyword: 'Internships',
      desc: (ads) => `Internships in Ticino: ${ads} with company, workplace and requirements as stated in the ad. Updated every day, apprenticeships excluded.`,
      h1: (ads) => `Open internships in Ticino: ${ads}`,
      lead: 'This page collects the open internships in Ticino, in companies and public bodies.',
      note: 'Apprenticeships have their own page.',
      question: 'How many internships are there in Ticino?',
    },
    de: {
      keyword: 'Praktikum',
      desc: (ads) => `Praktikum im Tessin: ${ads} mit Betrieb, Arbeitsort und Anforderungen gemäss Inserat. Täglich aktualisiert, ohne Lehrstellen.`,
      h1: (ads) => `Offene Praktika im Tessin: ${ads}`,
      lead: 'Diese Seite sammelt die offenen Praktika im Tessin, in Unternehmen und bei öffentlichen Arbeitgebern.',
      note: 'Lehrstellen haben eine eigene Seite.',
      question: 'Wie viele Praktika gibt es im Tessin?',
    },
    fr: {
      keyword: 'Stages',
      desc: (ads) => `Stages au Tessin : ${ads} avec entreprise, lieu et exigences indiqués dans l’annonce. Mis à jour chaque jour, sans les apprentissages.`,
      h1: (ads) => `Stages ouverts au Tessin : ${ads}`,
      lead: 'Cette page rassemble les stages ouverts au Tessin, dans les entreprises et les organismes publics.',
      note: 'Les apprentissages ont leur propre page.',
      question: 'Combien de stages y a-t-il au Tessin ?',
    },
  },
  operai: {
    it: {
      keyword: 'Operai generici e di produzione',
      desc: (ads) => `Lavoro per operaie e operai in Ticino: ${ads} in produzione, assemblaggio e confezionamento. Elenco aggiornato ogni giorno.`,
      h1: (ads) => `Lavoro in fabbrica in Ticino: ${ads} per operaie e operai`,
      lead: 'Questa pagina raccoglie le offerte per operaie e operai in Ticino: produzione, assemblaggio, confezionamento e lavori generici.',
      note: 'I mestieri dell’edilizia hanno una pagina propria.',
      question: 'Quante offerte per operai ci sono in Ticino?',
    },
    en: {
      keyword: 'Factory and production jobs',
      desc: (ads) => `Factory jobs in Ticino: ${ads} in production, assembly and packaging. The list is updated every day.`,
      h1: (ads) => `Factory work in Ticino: ${ads} in production and assembly`,
      lead: 'This page collects the factory jobs in Ticino: production, assembly, packaging and general work.',
      note: 'Building trades have their own page.',
      question: 'How many factory jobs are there in Ticino?',
    },
    de: {
      keyword: 'Jobs Produktion und Fabrik',
      desc: (ads) => `Arbeiten in der Produktion im Tessin: ${ads} in Fertigung, Montage und Verpackung. Täglich aktualisiert.`,
      h1: (ads) => `Arbeit in der Fabrik im Tessin: ${ads} in Produktion und Montage`,
      lead: 'Diese Seite sammelt die Stellen für Arbeiterinnen und Arbeiter im Tessin: Produktion, Montage, Verpackung und Hilfsarbeiten.',
      note: 'Die Bauberufe haben eine eigene Seite.',
      question: 'Wie viele Stellen in der Produktion gibt es im Tessin?',
    },
    fr: {
      keyword: 'Emploi ouvrier de production',
      desc: (ads) => `Travail en usine au Tessin : ${ads} en production, assemblage et conditionnement. Liste mise à jour chaque jour.`,
      h1: (ads) => `Travail en usine au Tessin : ${ads} pour ouvrières et ouvriers`,
      lead: 'Cette page rassemble les offres pour ouvrières et ouvriers au Tessin : production, assemblage, conditionnement et travaux généraux.',
      note: 'Les métiers du bâtiment ont leur propre page.',
      question: 'Combien d’offres pour ouvriers y a-t-il au Tessin ?',
    },
  },
  giardinieri: {
    it: {
      keyword: 'Lavoro giardiniere',
      desc: (ads) => `Lavoro nel verde in Ticino: ${ads} per giardiniere, paesaggista e aiuto giardiniere. Elenco aggiornato ogni giorno.`,
      h1: (ads) => `Lavoro come giardiniera o giardiniere in Ticino: ${ads}`,
      lead: 'Questa pagina raccoglie le offerte per giardinieri, paesaggisti e aiuto giardinieri in Ticino.',
      question: 'Quante offerte per giardinieri ci sono in Ticino?',
    },
    en: {
      keyword: 'Gardener jobs',
      desc: (ads) => `Gardening jobs in Ticino: ${ads} for gardeners, landscapers and gardening assistants. The list is updated every day.`,
      h1: (ads) => `Gardening and landscaping work in Ticino: ${ads}`,
      lead: 'This page collects the openings for gardeners, landscapers and gardening assistants in Ticino.',
      question: 'How many gardening jobs are there in Ticino?',
    },
    de: {
      keyword: 'Jobs Gärtnerin und Gärtner',
      desc: (ads) => `Arbeiten im Gartenbau im Tessin: ${ads} für Gärtnerinnen, Gärtner und Hilfskräfte. Täglich aktualisiert.`,
      h1: (ads) => `Gartenbau und Landschaftsbau im Tessin: ${ads}`,
      lead: 'Diese Seite sammelt die offenen Stellen für Gärtnerinnen, Gärtner und Hilfskräfte im Garten- und Landschaftsbau im Tessin.',
      question: 'Wie viele Stellen für Gärtnerinnen und Gärtner gibt es im Tessin?',
    },
    fr: {
      keyword: 'Emploi jardinière et jardinier',
      desc: (ads) => `Travailler dans les jardins au Tessin : ${ads} pour jardinier, paysagiste et aide-jardinier. Mis à jour chaque jour.`,
      h1: (ads) => `Emploi de jardinier et de paysagiste au Tessin : ${ads}`,
      lead: 'Cette page rassemble les offres pour jardiniers, paysagistes et aides-jardiniers au Tessin.',
      question: 'Combien d’offres pour jardiniers y a-t-il au Tessin ?',
    },
  },
};

/** The copy of one hub, or null where the display label is already the right search phrase. */
export function buildSectorHubCopy(
  locale: JobBoardLocale,
  sector: SectorHubKey,
  { count, year, startYear, live, countNoun }: SectorHubCopyContext,
): SectorHubCopy | null {
  const entry = COPY[sector]?.[locale];
  if (!entry) return null;
  const ads = count > 0 ? `${count} ${countNoun}` : NO_COUNT[locale];
  // An apprenticeship starts next summer: the calendar year would be wrong for
  // months, so without a year in the ads the title carries none.
  const isApprenticeship = sector === 'apprendistato';
  const forYear = isApprenticeship && startYear ? FOR_YEAR[locale](startYear) : '';
  const startNote = isApprenticeship && startYear ? START_YEAR_NOTE[locale](startYear) : '';
  const ogT = formatSeoTitle({
    keyword: entry.keyword,
    location: LOCATION[locale],
    year: isApprenticeship ? (startYear ? String(startYear) : undefined) : year,
    count: count > 0 ? count : undefined,
    countNoun,
  });
  return {
    title: clampSiteSuffix(ogT, 'Frontaliere Ticino', 60),
    ogT,
    desc: entry.desc(ads, forYear),
    h1: entry.h1(ads, forYear),
    intro: [entry.lead, live, startNote, entry.note, ACCESS_NOTE[locale]].filter(Boolean).join(' '),
    question: entry.question,
    answer: count > 0 ? ANSWER[locale].some(ads) : ANSWER[locale].none,
  };
}
