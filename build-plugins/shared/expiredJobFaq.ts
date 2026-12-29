/**
 * What an expired job ad says to cross-border workers, in every canton: a short
 * block on permit, tax and commute, and five questions.
 * Law quoted here: CO art. 321c (overtime), 329a (holidays), LPP art. 16 and 66
 * (pension credits and the employer's share), LAMal for people living in Italy.
 * No typical net share, duration or "standard practice": they depend on the
 * person, the contract and the authority.
 */
import { capitalizeFirst, cantonPlacePhrase } from '../../services/cantonList';
import {
  CROSS_BORDER_TAX_FACTS,
  CROSS_BORDER_TAX_SOURCE,
  G_PERMIT_FACTS,
  G_PERMIT_SOURCE,
} from '../../services/crossBorderEmploymentFacts';
import { BORDER_WAIT_LOCALE_PREFIX, BORDER_WAIT_MAP_SECTION } from '../borderWaitData';

export type ExpiredJobFaqLocale = 'it' | 'en' | 'de' | 'fr';

export interface ExpiredJobFaqInput {
  readonly locale: ExpiredJobFaqLocale;
  /** Canton name in the page language, already escaped. */
  readonly canton: string;
  readonly lamalHref: string;
}

const HEADING: Record<ExpiredJobFaqLocale, string> = {
  it: 'Domande frequenti',
  en: 'Frequently asked questions',
  de: 'Häufig gestellte Fragen',
  fr: 'Questions fréquentes',
};

function pairs({ locale, canton, lamalHref }: ExpiredJobFaqInput): Array<readonly [string, string]> {
  const place = cantonPlacePhrase(canton, locale);
  const permit = `${G_PERMIT_FACTS[locale]} <a href="${G_PERMIT_SOURCE}">SPOP</a>`;
  switch (locale) {
    case 'en':
      return [
        [`What is the net salary for a cross-border worker ${place}?`, 'It depends on gross pay, age, marital status, children and tax regime (old or new cross-border worker). Social contributions come off the gross first: AVS-AI-IPG 5.3%, unemployment insurance 1.1% up to CHF 148,200 a year, and the pension fund, which rises with age and is paid at least half by the employer. Then comes withholding tax. New cross-border workers who live in Italy also pay Italian tax. Use our simulator with the salary in the ad.'],
        ['Do cross-border workers need Swiss LAMal health insurance?', `People who live in Italy and work in Switzerland must take out Swiss LAMal cover within 3 months of starting work, unless they exercise the right of option to stay in the Italian SSN. The premium is the one each insurer sets for residents of Italy, the same in every canton of work, with the standard model and the ordinary deductible (CHF 300 for adults): <a href="${lamalHref}">compare LAMal premiums</a>.`],
        [`How do I get a G permit to work ${place}?`, permit],
        ['13th salary, holidays and overtime: what does Swiss law say?', 'The law does not require a 13th salary: check the contract or the collective agreement. Holidays are at least 4 weeks a year, 5 up to the age of 20 (Code of Obligations, art. 329a). Overtime is made up with time off of the same length if you agree; otherwise it is paid with a 25% supplement, unless a written agreement says otherwise (art. 321c).'],
        ['What documents do I need to apply for a Swiss job?', 'To apply: a CV in the language of the ad, a cover letter and, if you have them, work certificates and diplomas. After the contract is signed you apply for the G permit, and the cantonal office lists the documents it needs. For regulated professions (healthcare, schools, security) ask the competent authority early how to have your Italian qualification recognised and how long it takes.'],
      ];
    case 'de':
      return [
        [`Wie hoch ist der Nettolohn für Grenzgänger ${place}?`, 'Das hängt von Bruttolohn, Alter, Zivilstand, Kindern und Steuerregime (alter oder neuer Grenzgänger) ab. Vom Brutto gehen zuerst die Sozialabgaben weg: AHV-IV-EO 5,3 %, Arbeitslosenversicherung 1,1 % bis CHF 148’200 pro Jahr und die Pensionskasse, deren Beitrag mit dem Alter steigt und mindestens zur Hälfte vom Arbeitgeber bezahlt wird. Danach folgt die Quellensteuer. Neue Grenzgänger mit Wohnsitz in Italien zahlen zusätzlich italienische Steuern. Rechnen Sie den Lohn aus dem Inserat in unserem Simulator durch.'],
        ['Brauchen Grenzgänger eine Schweizer KVG-Versicherung?', `Wer in Italien wohnt und in der Schweiz arbeitet, muss sich innerhalb von 3 Monaten nach Arbeitsbeginn nach KVG versichern, ausser er nutzt das Optionsrecht zugunsten des italienischen SSN. Es gilt die Prämie, die jede Kasse für Personen mit Wohnsitz in Italien festlegt, in jedem Arbeitskanton gleich, mit Standardmodell und ordentlicher Franchise (CHF 300 für Erwachsene): <a href="${lamalHref}">KVG-Prämien vergleichen</a>.`],
        [`Wie erhalte ich die G-Bewilligung für eine Anstellung ${place}?`, permit],
        ['13. Monatslohn, Ferien und Überstunden: Was schreibt das Schweizer Recht vor?', 'Das Gesetz schreibt keinen 13. Monatslohn vor: Massgebend ist der Vertrag oder der Gesamtarbeitsvertrag. Der Ferienanspruch beträgt mindestens 4 Wochen pro Jahr, 5 Wochen bis zum 20. Altersjahr (Obligationenrecht, Art. 329a). Überstunden werden mit Ihrem Einverständnis durch Freizeit von gleicher Dauer ausgeglichen, sonst mit einem Zuschlag von 25 % bezahlt, sofern schriftlich nichts anderes vereinbart ist (Art. 321c).'],
        ['Welche Unterlagen brauche ich für eine Bewerbung in der Schweiz?', 'Für die Bewerbung: Lebenslauf in der Sprache des Inserats, Motivationsschreiben und, falls vorhanden, Arbeitszeugnisse und Diplome. Nach der Vertragsunterzeichnung folgt das Gesuch für die G-Bewilligung; die kantonale Behörde nennt die nötigen Unterlagen. Fragen Sie bei reglementierten Berufen (Gesundheit, Schule, Sicherheit) früh bei der zuständigen Behörde nach, wie Ihr italienischer Abschluss anerkannt wird und wie lange das dauert.'],
      ];
    case 'fr':
      return [
        [`Quel est le salaire net pour un frontalier ${place} ?`, 'Il dépend du salaire brut, de l’âge, de l’état civil, des enfants et du régime fiscal (ancien ou nouveau frontalier). On retranche d’abord les cotisations sociales : AVS-AI-APG 5,3 %, assurance chômage 1,1 % jusqu’à CHF 148’200 par an et caisse de pension, dont la part augmente avec l’âge et que l’employeur paie au moins pour moitié. Vient ensuite l’impôt à la source. Un nouveau frontalier domicilié en Italie paie aussi l’impôt italien. Faites le calcul avec le salaire de l’annonce dans notre simulateur.'],
        ['Les frontaliers doivent-ils souscrire à la LAMal suisse ?', `Les personnes qui habitent en Italie et travaillent en Suisse doivent s’assurer selon la LAMal dans les 3 mois suivant le début du travail, sauf si elles exercent le droit d’option pour rester au SSN italien. La prime est celle que chaque caisse fixe pour les personnes domiciliées en Italie, identique dans tous les cantons de travail, avec le modèle standard et la franchise ordinaire (CHF 300 pour les adultes) : <a href="${lamalHref}">comparer les primes LAMal</a>.`],
        [`Comment obtenir le permis G pour travailler ${place} ?`, permit],
        ['13e salaire, vacances et heures supplémentaires : que prévoit le droit suisse ?', 'La loi n’impose pas de 13e salaire : c’est le contrat ou la convention collective qui compte. Les vacances sont d’au moins 4 semaines par an, 5 semaines jusqu’à l’âge de 20 ans (Code des obligations, art. 329a). Les heures supplémentaires sont compensées par un congé de même durée si vous êtes d’accord ; sinon elles sont payées avec un supplément de 25 %, sauf accord écrit différent (art. 321c).'],
        ['Quels documents pour postuler à un emploi en Suisse ?', 'Pour postuler : un CV dans la langue de l’annonce, une lettre de motivation et, si vous en avez, des certificats de travail et des diplômes. Après la signature du contrat, il faut demander le permis G ; l’office cantonal indique les pièces nécessaires. Pour les professions réglementées (santé, écoles, sécurité), demandez tôt à l’autorité compétente comment faire reconnaître votre diplôme italien et combien de temps cela prend.'],
      ];
    default:
      return [
        [`Qual è lo stipendio netto per un frontaliere ${place}?`, 'Dipende da stipendio lordo, età, stato civile, figli e regime fiscale (vecchio o nuovo frontaliere). Dal lordo escono prima i contributi sociali: AVS-AI-IPG 5,3 %, assicurazione contro la disoccupazione 1,1 % fino a CHF 148.200 l’anno e cassa pensioni, che cresce con l’età ed è pagata almeno per metà dal datore. Poi c’è l’imposta alla fonte. Un nuovo frontaliere che abita in Italia paga anche le imposte italiane. Prova lo stipendio dell’annuncio nel nostro simulatore.'],
        ['Serve la cassa malati svizzera LAMal come frontaliere?', `Chi abita in Italia e lavora in Svizzera deve assicurarsi con la LAMal entro 3 mesi dall’inizio del lavoro, salvo esercizio del diritto d’opzione per restare nel SSN italiano. Il premio è quello che ogni cassa fissa per chi abita in Italia, uguale in tutti i cantoni di lavoro, con modello standard e franchigia ordinaria (CHF 300 per gli adulti): <a href="${lamalHref}">confronta i premi LAMal</a>.`],
        [`Come si ottiene il permesso G per lavorare ${place}?`, permit],
        ['Tredicesima, ferie e ore supplementari: cosa prevede la legge svizzera?', 'La legge non impone la tredicesima: conta il contratto o il contratto collettivo. Le vacanze sono almeno 4 settimane l’anno, 5 fino ai 20 anni compiuti (Codice delle obbligazioni, art. 329a). Le ore supplementari si recuperano con tempo libero di uguale durata, se sei d’accordo; altrimenti si pagano con un supplemento del 25 %, salvo un accordo scritto diverso (art. 321c).'],
        ['Quali documenti servono per candidarsi a un’offerta in Svizzera?', 'Per candidarti: un CV nella lingua dell’annuncio, una lettera di motivazione e, se li hai, certificati di lavoro e diplomi. Dopo la firma del contratto si chiede il permesso G: i documenti necessari li indica l’ufficio cantonale. Per le professioni regolamentate (sanità, scuola, sicurezza) chiedi presto all’autorità competente come far riconoscere il titolo italiano e quanto tempo serve.'],
      ];
  }
}

export function renderExpiredJobFaq(input: ExpiredJobFaqInput): string {
  const items = pairs(input)
    .map(([question, answer]) => `<dt><strong>${capitalizeFirst(question)}</strong></dt><dd>${answer}</dd>`)
    .join('');
  return `<section><h2>${HEADING[input.locale]}</h2><dl>${items}</dl></section>`;
}

export interface ExpiredJobFrontalierInfoInput {
  readonly locale: ExpiredJobFaqLocale;
  /** Work place given in the ad, already escaped; may be empty. */
  readonly location: string;
  /** Canton name in the page language, already escaped. */
  readonly canton: string;
  /** The live crossings map covers the Ticino border only. */
  readonly isTicino: boolean;
}

const SIMULATOR_HREF: Record<ExpiredJobFaqLocale, string> = {
  it: '/calcola-stipendio/',
  en: '/en/calculate-salary/',
  de: '/de/gehalt-berechnen/',
  fr: '/fr/calculer-salaire/',
};

export function renderExpiredJobFrontalierInfo({ locale, location, canton, isTicino }: ExpiredJobFrontalierInfoInput): string {
  const where = location ? `${location} (${canton})` : canton;
  const simulator = SIMULATOR_HREF[locale];
  const map = `${BORDER_WAIT_LOCALE_PREFIX[locale]}/${BORDER_WAIT_MAP_SECTION[locale]}/`;
  const copy = {
    it: {
      title: 'Informazioni per frontalieri',
      place: `Luogo di lavoro indicato nell’annuncio: ${where}. Per un posto simile calcola il netto dello stipendio offerto con il <a href="${simulator}">simulatore gratuito</a>: tiene conto di contributi sociali, imposta alla fonte e, per i nuovi frontalieri, imposte italiane.`,
      commute: `<strong>Il tragitto.</strong> Prova il percorso da casa negli orari di lavoro prima di accettare.${isTicino ? ` Le attese ai valichi con il Ticino sono nella <a href="${map}">mappa live</a>.` : ''}`,
    },
    en: {
      title: 'Information for cross-border workers',
      place: `Place of work given in the ad: ${where}. For a similar job, work out the net of the salary offered with the <a href="${simulator}">free simulator</a>: it covers social contributions, withholding tax and, for new cross-border workers, Italian tax.`,
      commute: `<strong>The commute.</strong> Try the route from home at working hours before you accept.${isTicino ? ` Waits at the Ticino crossings are on the <a href="${map}">live map</a>.` : ''}`,
    },
    de: {
      title: 'Informationen für Grenzgänger',
      place: `Arbeitsort laut Inserat: ${where}. Berechnen Sie für eine ähnliche Stelle das Netto des angebotenen Lohns mit dem <a href="${simulator}">kostenlosen Simulator</a>: Er berücksichtigt Sozialabgaben, Quellensteuer und für neue Grenzgänger die italienischen Steuern.`,
      commute: `<strong>Der Arbeitsweg.</strong> Testen Sie die Strecke von zu Hause aus zu den Arbeitszeiten, bevor Sie zusagen.${isTicino ? ` Die Wartezeiten an den Tessiner Grenzübergängen zeigt die <a href="${map}">Live-Karte</a>.` : ''}`,
    },
    fr: {
      title: 'Informations pour les frontaliers',
      place: `Lieu de travail indiqué dans l’annonce : ${where}. Pour un poste semblable, calculez le net du salaire proposé avec le <a href="${simulator}">simulateur gratuit</a> : il tient compte des cotisations sociales, de l’impôt à la source et, pour les nouveaux frontaliers, de l’impôt italien.`,
      commute: `<strong>Le trajet.</strong> Essayez le trajet depuis chez vous aux heures de travail avant d’accepter.${isTicino ? ` Les attentes aux passages frontaliers du Tessin figurent sur la <a href="${map}">carte en direct</a>.` : ''}`,
    },
  }[locale];
  return `<section><h2>${copy.title}</h2><p>${copy.place}</p><p>${G_PERMIT_FACTS[locale]} <a href="${G_PERMIT_SOURCE}">SPOP</a></p><p>${CROSS_BORDER_TAX_FACTS[locale]} <a href="${CROSS_BORDER_TAX_SOURCE}">ESTV</a></p><p>${copy.commute}</p></section>`;
}
