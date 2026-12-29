/**
 * Prose of the weekly «company in a Ticino town» pages.
 *
 * Only three kinds of statement are allowed here: what our own count says, what
 * a named official source says, and what the Code of Obligations says
 * (art. 329a holidays, 335b probation, 335c notice, 340-340c non-compete).
 * Recruiting times, bonuses, «market benchmarks» and typical net shares differ
 * from employer to employer and have no source, so they stay out.
 */
import { BORDER_WAIT_LOCALE_PREFIX, BORDER_WAIT_MAP_SECTION } from '../borderWaitData';
import { escHtml as escapeHtml } from './htmlEscape';
import { regionWageSentence } from './lseSentences';
import { socialShareRange } from './salaryLandingShell';

export type CompanyCityLocale = 'it' | 'en' | 'de' | 'fr';

export interface CompanyCityIntroArgs {
  readonly employer: string;
  readonly city: string;
  readonly topRoles: readonly string[];
  /** Average of the gross yearly salaries the ads themselves state. */
  readonly avgSalary?: number;
  readonly reportedSalaryCount?: number;
}

export interface CompanyCityArgs {
  readonly employer: string;
  readonly city: string;
  readonly jobsCount: number;
}

export interface CompanyCityMethodologyArgs extends CompanyCityArgs {
  readonly delta: number;
  readonly hasHistoricalDelta: boolean;
}

export interface CompanyCityCopy {
  readonly intro: (args: CompanyCityIntroArgs) => string;
  readonly editorial: (args: CompanyCityArgs) => string;
  readonly methodology: (args: CompanyCityMethodologyArgs) => string;
  readonly updateAnswer: string;
  readonly teleworkAnswer: (employer: string) => string;
  /** HTML paragraphs: names are escaped here. */
  readonly frontalier: (args: CompanyCityArgs) => string[];
}

const NUMBER_LOCALE: Record<CompanyCityLocale, string> = { it: 'it-CH', en: 'en-US', de: 'de-CH', fr: 'fr-CH' };
const SIMULATOR: Record<CompanyCityLocale, string> = {
  it: '/calcola-stipendio/',
  en: '/en/calculate-salary/',
  de: '/de/gehalt-berechnen/',
  fr: '/fr/calculer-salaire/',
};

const amount = (value: number, locale: CompanyCityLocale): string => `CHF ${value.toLocaleString(NUMBER_LOCALE[locale])}`;
const mapHref = (locale: CompanyCityLocale): string => `${BORDER_WAIT_LOCALE_PREFIX[locale]}/${BORDER_WAIT_MAP_SECTION[locale]}/`;

export const COMPANY_CITY_COPY: Record<CompanyCityLocale, CompanyCityCopy> = {
  it: {
    intro: ({ employer, city, topRoles, avgSalary, reportedSalaryCount }) => {
      const roles = topRoles.length > 0 ? ` I titoli più frequenti: ${topRoles.slice(0, 3).join(', ')}.` : '';
      const pay = avgSalary && reportedSalaryCount
        ? reportedSalaryCount === 1
          ? ` Un annuncio dichiara lo stipendio: circa ${amount(avgSalary, 'it')} lordi l'anno.`
          : ` ${reportedSalaryCount} annunci dichiarano lo stipendio: in media circa ${amount(avgSalary, 'it')} lordi l'anno.`
        : ' Gli annunci di questa settimana non dichiarano lo stipendio: più sotto trovi i salari di riferimento ufficiali del Ticino.';
      return `Le offerte attive di ${employer} a ${city}, con il link a ogni annuncio. Mansioni, requisiti e tipo di contratto sono nel singolo annuncio.${roles}${pay}`;
    },
    editorial: ({ employer, city, jobsCount }) =>
      `Qui vedi quante posizioni ha aperte ${employer} a ${city} (${jobsCount === 1 ? 'una questa settimana' : `${jobsCount} questa settimana`}) e se il numero sale o scende rispetto alla rilevazione precedente. Il numero dice quanti annunci sono pubblicati, non quante persone saranno assunte. Per candidarti apri l'annuncio e segui le istruzioni del datore.`,
    methodology: ({ employer, city, delta, hasHistoricalDelta }) => {
      const change = !hasHistoricalDelta
        ? 'Per questa pagina non c\'è ancora una rilevazione precedente con cui fare il confronto.'
        : delta === 0
          ? 'Rispetto alla rilevazione precedente il numero non è cambiato.'
          : `Rispetto alla rilevazione precedente la differenza è di ${delta > 0 ? `+${delta}` : delta}.`;
      return `Contiamo gli annunci attivi di ${employer} che indicano ${city} come luogo di lavoro. Gli annunci arrivano dai siti dei datori e da portali di lavoro pubblici. ${change} Una differenza può dipendere anche da un annuncio ripubblicato o tolto dal portale. Quando un annuncio non risulta più online, esce dall'elenco al primo aggiornamento utile.`;
    },
    updateAnswer: 'L\'elenco si aggiorna quando ripubblichiamo il sito con gli annunci più recenti. Il confronto con il passato usa invece una rilevazione alla settimana.',
    teleworkAnswer: (employer) =>
      `Lo decide ${employer}: guarda l'annuncio o chiedi al colloquio. Per le imposte, chi è frontaliere ai sensi dell'accordo tra Italia e Svizzera può lavorare da casa in Italia fino al 25 % del tempo di lavoro senza perdere questo stato: con un tempo pieno su cinque giorni è poco più di un giorno alla settimana. Fatti scrivere nel contratto quanti giorni e da quale luogo.`,
    frontalier: ({ employer, city }) => {
      const e = escapeHtml(employer);
      const c = escapeHtml(city);
      return [
        `<strong>Permesso e tragitto.</strong> Per lavorare a ${c} da frontaliere serve il permesso G: con la cittadinanza UE/AELS devi abitare in uno Stato UE/AELS e rientrare a casa almeno una volta alla settimana. Il permesso si chiede dopo la firma del contratto e dura cinque anni se il contratto è a tempo indeterminato o supera un anno, altrimenti quanto il contratto. Prima di accettare prova il percorso negli orari di lavoro e guarda le code sulla <a href="${mapHref('it')}">mappa live dei valichi</a>.`,
        `<strong>Stipendio.</strong> ${escapeHtml(regionWageSentence('TI', 'it'))} Sono valori di tutti i settori, non di ${e}. Nel nostro simulatore i contributi sociali a carico del lavoratore pesano il ${socialShareRange()} del lordo, secondo l'età e lo stipendio; poi c'è l'imposta alla fonte, che dipende da reddito, stato civile e figli. Un nuovo frontaliere paga anche le imposte in Italia, con un credito per quelle svizzere. Calcola il tuo netto nel <a href="${SIMULATOR.it}">simulatore stipendio</a>.`,
        `<strong>Che cosa chiedere a ${e}.</strong> La legge garantisce almeno 4 settimane di vacanze l'anno, 5 fino ai 20 anni compiuti, e non impone la tredicesima: chiedi se è compresa nello stipendio indicato. Chiedi anche quale contratto collettivo si applica, quanta parte della cassa pensioni paga il datore (la legge prevede almeno la metà) e quanti giorni di telelavoro sono possibili.`,
        `<strong>Il contratto, prima di firmare.</strong> Il periodo di prova dura al massimo 3 mesi, con disdetta di 7 giorni. Dopo la prova la legge prevede un preavviso di 1 mese nel primo anno di servizio, 2 mesi dal secondo al nono e 3 mesi dal decimo, se il contratto o il contratto collettivo non dicono altro. Un divieto di concorrenza vale solo se è scritto, deve avere limiti di luogo, tempo e attività e può superare i 3 anni solo in circostanze particolari (Codice delle obbligazioni, art. 335b, 335c e 340-340c).`,
      ];
    },
  },
  en: {
    intro: ({ employer, city, topRoles, avgSalary, reportedSalaryCount }) => {
      const roles = topRoles.length > 0 ? ` Most frequent titles: ${topRoles.slice(0, 3).join(', ')}.` : '';
      const pay = avgSalary && reportedSalaryCount
        ? reportedSalaryCount === 1
          ? ` One ad states the salary: about ${amount(avgSalary, 'en')} gross a year.`
          : ` ${reportedSalaryCount} ads state the salary: about ${amount(avgSalary, 'en')} gross a year on average.`
        : ' This week’s ads do not state a salary: the official reference wages for Ticino are further down.';
      return `Active ${employer} openings in ${city}, each linked to its ad. Duties, requirements and contract type are in the single ad.${roles}${pay}`;
    },
    editorial: ({ employer, city, jobsCount }) =>
      `This page shows how many positions ${employer} has open in ${city} (${jobsCount === 1 ? 'one this week' : `${jobsCount} this week`}) and whether the number is going up or down compared with the previous count. It tells you how many ads are published, not how many people will be hired. To apply, open the ad and follow the employer’s instructions.`,
    methodology: ({ employer, city, delta, hasHistoricalDelta }) => {
      const change = !hasHistoricalDelta
        ? 'There is no earlier count for this page to compare with yet.'
        : delta === 0
          ? 'The number has not changed since the previous count.'
          : `The difference from the previous count is ${delta > 0 ? `+${delta}` : delta}.`;
      return `We count the active ${employer} ads that give ${city} as the place of work. The ads come from employers’ websites and public job portals. ${change} A difference can also come from an ad that was republished or removed from the portal. Once an ad is no longer online, it leaves the list at the next update.`;
    },
    updateAnswer: 'The list is updated when we republish the site with the latest ads. The comparison with the past uses one count a week.',
    teleworkAnswer: (employer) =>
      `That is up to ${employer}: check the ad or ask at the interview. For tax purposes, a cross-border worker as defined in the Italy-Switzerland agreement can work from home in Italy for up to 25 % of working time without losing that status: for a full-time job over five days that is just over one day a week. Have the number of days and the place written into the contract.`,
    frontalier: ({ employer, city }) => {
      const e = escapeHtml(employer);
      const c = escapeHtml(city);
      return [
        `<strong>Permit and commute.</strong> To work in ${c} as a cross-border worker you need a G permit: EU/EFTA citizens must live in an EU/EFTA country and return home at least once a week. You apply after the contract is signed; the permit lasts five years if the contract is open-ended or longer than one year, otherwise as long as the contract. Before you accept, try the route at working hours and check the queues on the <a href="${mapHref('en')}">live crossings map</a>.`,
        `<strong>Salary.</strong> ${escapeHtml(regionWageSentence('TI', 'en'))} These figures cover every industry, not ${e}. In our simulator the employee’s social contributions take ${socialShareRange()} of the gross, depending on age and salary; withholding tax comes next and depends on income, marital status and children. A new cross-border worker also pays tax in Italy, with a credit for the Swiss tax. Work out your net in the <a href="${SIMULATOR.en}">salary simulator</a>.`,
        `<strong>What to ask ${e}.</strong> The law guarantees at least 4 weeks of holidays a year, 5 up to the age of 20, and does not require a 13th salary: ask whether it is included in the salary quoted. Also ask which collective agreement applies, how much of the pension fund the employer pays (at least half by law) and how many days of remote work are possible.`,
        `<strong>The contract, before you sign.</strong> Probation lasts 3 months at most, with 7 days’ notice. After that the statutory notice is 1 month in the first year of service, 2 months from the second to the ninth and 3 months from the tenth, unless the contract or collective agreement says otherwise. A non-compete clause is valid only in writing, must be limited in place, time and activity, and can exceed 3 years only in special circumstances (Code of Obligations, art. 335b, 335c and 340-340c).`,
      ];
    },
  },
  de: {
    intro: ({ employer, city, topRoles, avgSalary, reportedSalaryCount }) => {
      const roles = topRoles.length > 0 ? ` Häufigste Stellentitel: ${topRoles.slice(0, 3).join(', ')}.` : '';
      const pay = avgSalary && reportedSalaryCount
        ? reportedSalaryCount === 1
          ? ` Ein Inserat nennt den Lohn: rund ${amount(avgSalary, 'de')} brutto pro Jahr.`
          : ` ${reportedSalaryCount} Inserate nennen den Lohn: im Durchschnitt rund ${amount(avgSalary, 'de')} brutto pro Jahr.`
        : ' Die Inserate dieser Woche nennen keinen Lohn: Die amtlichen Referenzlöhne für das Tessin stehen weiter unten.';
      return `Die offenen Stellen von ${employer} in ${city}, jeweils mit Link zum Inserat. Aufgaben, Anforderungen und Vertragsart stehen im einzelnen Inserat.${roles}${pay}`;
    },
    editorial: ({ employer, city, jobsCount }) =>
      `Hier sehen Sie, wie viele Stellen ${employer} in ${city} ausgeschrieben hat (${jobsCount === 1 ? 'eine diese Woche' : `${jobsCount} diese Woche`}) und ob die Zahl gegenüber der letzten Zählung steigt oder sinkt. Sie sagt, wie viele Inserate online sind, nicht wie viele Personen eingestellt werden. Für die Bewerbung öffnen Sie das Inserat und folgen den Angaben des Arbeitgebers.`,
    methodology: ({ employer, city, delta, hasHistoricalDelta }) => {
      const change = !hasHistoricalDelta
        ? 'Für diese Seite gibt es noch keine frühere Zählung zum Vergleich.'
        : delta === 0
          ? 'Gegenüber der letzten Zählung ist die Zahl gleich geblieben.'
          : `Der Unterschied zur letzten Zählung beträgt ${delta > 0 ? `+${delta}` : delta}.`;
      return `Wir zählen die aktiven Inserate von ${employer}, die ${city} als Arbeitsort nennen. Die Inserate stammen von den Websites der Arbeitgeber und von öffentlichen Stellenportalen. ${change} Ein Unterschied kann auch daher kommen, dass ein Inserat neu aufgeschaltet oder vom Portal entfernt wurde. Ist ein Inserat nicht mehr online, verschwindet es bei der nächsten Aktualisierung aus der Liste.`;
    },
    updateAnswer: 'Die Liste wird aktualisiert, wenn wir die Website mit den neuesten Inseraten neu veröffentlichen. Der Vergleich mit früher beruht auf einer Zählung pro Woche.',
    teleworkAnswer: (employer) =>
      `Das entscheidet ${employer}: Schauen Sie im Inserat nach oder fragen Sie im Gespräch. Steuerlich gilt: Wer Grenzgänger im Sinne des Abkommens zwischen Italien und der Schweiz ist, darf bis zu 25 % der Arbeitszeit zu Hause in Italien arbeiten, ohne diesen Status zu verlieren. Bei einer Vollzeitstelle mit fünf Tagen ist das etwas mehr als ein Tag pro Woche. Lassen Sie Anzahl Tage und Ort im Vertrag festhalten.`,
    frontalier: ({ employer, city }) => {
      const e = escapeHtml(employer);
      const c = escapeHtml(city);
      return [
        `<strong>Bewilligung und Arbeitsweg.</strong> Für die Arbeit in ${c} als Grenzgänger brauchen Sie die G-Bewilligung: EU/EFTA-Angehörige müssen in einem EU/EFTA-Staat wohnen und mindestens einmal pro Woche nach Hause zurückkehren. Das Gesuch folgt nach der Vertragsunterzeichnung. Die Bewilligung gilt fünf Jahre, wenn der Vertrag unbefristet ist oder länger als ein Jahr dauert, sonst so lange wie der Vertrag. Testen Sie die Strecke vor der Zusage zu den Arbeitszeiten und prüfen Sie die Staus auf der <a href="${mapHref('de')}">Live-Karte der Grenzübergänge</a>.`,
        `<strong>Lohn.</strong> ${escapeHtml(regionWageSentence('TI', 'de'))} Die Werte gelten für alle Branchen, nicht für ${e}. In unserem Simulator machen die Sozialabzüge der Arbeitnehmenden je nach Alter und Lohn ${socialShareRange()} des Bruttolohns aus. Danach folgt die Quellensteuer, die von Einkommen, Zivilstand und Kindern abhängt. Neue Grenzgänger zahlen auch in Italien Steuern, mit Anrechnung der Schweizer Steuer. Berechnen Sie Ihr Netto im <a href="${SIMULATOR.de}">Lohnsimulator</a>.`,
        `<strong>Was Sie ${e} fragen sollten.</strong> Das Gesetz garantiert mindestens 4 Wochen Ferien pro Jahr, 5 Wochen bis zum 20. Altersjahr, und schreibt keinen 13. Monatslohn vor: Fragen Sie, ob er im genannten Lohn enthalten ist. Fragen Sie auch, welcher Gesamtarbeitsvertrag gilt, welchen Anteil der Pensionskasse der Arbeitgeber zahlt (von Gesetzes wegen mindestens die Hälfte) und wie viele Tage Homeoffice möglich sind.`,
        `<strong>Der Vertrag, bevor Sie unterschreiben.</strong> Die Probezeit dauert höchstens 3 Monate, mit einer Kündigungsfrist von 7 Tagen. Danach beträgt die gesetzliche Frist 1 Monat im ersten Dienstjahr, 2 Monate vom zweiten bis zum neunten und 3 Monate ab dem zehnten, sofern Vertrag oder Gesamtarbeitsvertrag nichts anderes vorsehen. Ein Konkurrenzverbot gilt nur schriftlich, muss nach Ort, Zeit und Tätigkeit begrenzt sein und darf 3 Jahre nur unter besonderen Umständen überschreiten (Obligationenrecht, Art. 335b, 335c und 340-340c).`,
      ];
    },
  },
  fr: {
    intro: ({ employer, city, topRoles, avgSalary, reportedSalaryCount }) => {
      const roles = topRoles.length > 0 ? ` Intitulés les plus fréquents : ${topRoles.slice(0, 3).join(', ')}.` : '';
      const pay = avgSalary && reportedSalaryCount
        ? reportedSalaryCount === 1
          ? ` Une annonce indique le salaire : environ ${amount(avgSalary, 'fr')} brut par an.`
          : ` ${reportedSalaryCount} annonces indiquent le salaire : environ ${amount(avgSalary, 'fr')} brut par an en moyenne.`
        : ' Les annonces de cette semaine n’indiquent pas de salaire : les salaires de référence officiels du Tessin figurent plus bas.';
      return `Les offres actives de ${employer} à ${city}, avec le lien vers chaque annonce. Les tâches, les exigences et le type de contrat figurent dans l’annonce.${roles}${pay}`;
    },
    editorial: ({ employer, city, jobsCount }) =>
      `Cette page montre combien de postes ${employer} a ouverts à ${city} (${jobsCount === 1 ? 'un cette semaine' : `${jobsCount} cette semaine`}) et si le nombre monte ou baisse par rapport au relevé précédent. Il indique combien d’annonces sont publiées, pas combien de personnes seront engagées. Pour postuler, ouvrez l’annonce et suivez les instructions de l’employeur.`,
    methodology: ({ employer, city, delta, hasHistoricalDelta }) => {
      const change = !hasHistoricalDelta
        ? 'Il n’existe pas encore de relevé précédent pour comparer cette page.'
        : delta === 0
          ? 'Le nombre n’a pas changé depuis le relevé précédent.'
          : `La différence avec le relevé précédent est de ${delta > 0 ? `+${delta}` : delta}.`;
      return `Nous comptons les annonces actives de ${employer} qui indiquent ${city} comme lieu de travail. Les annonces viennent des sites des employeurs et de portails d’emploi publics. ${change} Une différence peut aussi venir d’une annonce republiée ou retirée du portail. Quand une annonce n’est plus en ligne, elle sort de la liste à la mise à jour suivante.`;
    },
    updateAnswer: 'La liste est mise à jour quand nous republions le site avec les annonces les plus récentes. La comparaison avec le passé repose sur un relevé par semaine.',
    teleworkAnswer: (employer) =>
      `C’est ${employer} qui décide : consultez l’annonce ou posez la question à l’entretien. Sur le plan fiscal, un frontalier au sens de l’accord entre l’Italie et la Suisse peut travailler chez lui en Italie jusqu’à 25 % du temps de travail sans perdre ce statut : pour un plein temps sur cinq jours, c’est un peu plus d’un jour par semaine. Faites inscrire dans le contrat le nombre de jours et le lieu.`,
    frontalier: ({ employer, city }) => {
      const e = escapeHtml(employer);
      const c = escapeHtml(city);
      return [
        `<strong>Permis et trajet.</strong> Pour travailler à ${c} comme frontalier, il faut le permis G : les ressortissants UE/AELE doivent habiter dans un État UE/AELE et rentrer chez eux au moins une fois par semaine. La demande se fait après la signature du contrat. Le permis dure cinq ans si le contrat est à durée indéterminée ou dépasse un an, sinon aussi longtemps que le contrat. Avant d’accepter, essayez le trajet aux heures de travail et regardez les files sur la <a href="${mapHref('fr')}">carte en direct des passages frontaliers</a>.`,
        `<strong>Salaire.</strong> ${escapeHtml(regionWageSentence('TI', 'fr'))} Ces valeurs couvrent toutes les branches, pas ${e}. Dans notre simulateur, les cotisations sociales du salarié représentent ${socialShareRange()} du brut, selon l’âge et le salaire ; vient ensuite l’impôt à la source, qui dépend du revenu, de l’état civil et des enfants. Un nouveau frontalier paie aussi l’impôt en Italie, avec un crédit pour l’impôt suisse. Calculez votre net dans le <a href="${SIMULATOR.fr}">simulateur de salaire</a>.`,
        `<strong>Que demander à ${e} ?</strong> La loi garantit au moins 4 semaines de vacances par an, 5 semaines jusqu’à l’âge de 20 ans, et n’impose pas de 13e salaire : demandez s’il est compris dans le salaire indiqué. Demandez aussi quelle convention collective s’applique, quelle part de la caisse de pension l’employeur paie (au moins la moitié selon la loi) et combien de jours de télétravail sont possibles.`,
        `<strong>Le contrat, avant de signer.</strong> Le temps d’essai dure 3 mois au maximum, avec un délai de congé de 7 jours. Ensuite, le délai légal est de 1 mois pendant la première année de service, de 2 mois de la deuxième à la neuvième et de 3 mois dès la dixième, sauf si le contrat ou la convention collective prévoit autre chose. Une clause de non-concurrence n’est valable que par écrit, doit être limitée dans le lieu, le temps et l’activité et ne peut dépasser 3 ans que dans des circonstances particulières (Code des obligations, art. 335b, 335c et 340-340c).`,
      ];
    },
  },
};
