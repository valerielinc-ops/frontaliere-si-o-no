/**
 * Visible facts of the per-company pages (/<jobs-locale>/azienda-<slug>/ and
 * siblings), which list Ticino jobs only: what the ads say, permit and tax
 * rules with their source, wages from the BFS survey, the exchange-rate effect.
 *
 * The page never states where the company is based, what it does or what it
 * pays: the ads give work places, not that. The job categories are no proof of
 * the industry either: in December 2026 a bank had only «healthcare» ads and an
 * insurer only «marketing» ones.
 */
import { capitalizeFirst, cantonPlacePhrase } from '../../services/cantonList';
import {
  CROSS_BORDER_TAX_FACTS,
  CROSS_BORDER_TAX_SOURCE,
  G_PERMIT_FACTS,
  G_PERMIT_SOURCE,
} from '../../services/crossBorderEmploymentFacts';
import { BORDER_WAIT_LOCALE_PREFIX, BORDER_WAIT_MAP_SECTION } from '../borderWaitData';
import { regionWageSentence } from './lseSentences';
import { socialShareRange } from './salaryLandingShell';

export type CompanyHubFactsLocale = 'it' | 'en' | 'de' | 'fr';

export interface CompanyHubFactsInput {
  readonly companyName: string;
  readonly displayCanton: string;
  readonly cantonCode: string;
  readonly primaryLocation: string;
  /** Work places of the ads, already linked and escaped. */
  readonly locationsHtml: string;
  /** Contract types of the ads in the page language. */
  readonly companyContracts: readonly string[];
  readonly jobCount: number;
  readonly locale: CompanyHubFactsLocale;
  readonly esc: (raw: string) => string;
}

const SIMULATOR_HREF: Record<CompanyHubFactsLocale, string> = {
  it: '/calcola-stipendio/',
  en: '/en/calculate-salary/',
  de: '/de/gehalt-berechnen/',
  fr: '/fr/calculer-salaire/',
};

export function renderCompanyHubAbout(input: CompanyHubFactsInput): string {
  const { locale, esc, jobCount, locationsHtml } = input;
  const company = esc(input.companyName);
  const place = esc(cantonPlacePhrase(input.displayCanton, locale));
  const contracts = input.companyContracts.filter(Boolean).map(esc).join(', ');
  const count = `<strong>${{
    it: jobCount === 1 ? 'una posizione aperta' : `${jobCount} posizioni aperte`,
    en: jobCount === 1 ? 'one open position' : `${jobCount} open positions`,
    de: jobCount === 1 ? 'eine offene Stelle' : `${jobCount} offene Stellen`,
    fr: jobCount === 1 ? 'un poste ouvert' : `${jobCount} postes ouverts`,
  }[locale]}</strong>`;
  const copy = {
    it: {
      title: `Informazioni su ${company}`,
      lead: `${company} ha ${count} ${place}.`,
      places: ` Luoghi di lavoro: ${locationsHtml}.`,
      contracts: ` Tipi di contratto: ${contracts}.`,
      open: ' Apri il singolo annuncio per leggere mansioni, requisiti e luogo di lavoro.',
    },
    en: {
      title: `About ${company}`,
      lead: `${company} has ${count} ${place}.`,
      places: ` Places of work: ${locationsHtml}.`,
      contracts: ` Contract types: ${contracts}.`,
      open: ' Open the single ad for duties, requirements and place of work.',
    },
    de: {
      title: `Über ${company}`,
      lead: `${company} hat ${count} ${place}.`,
      places: ` Arbeitsorte: ${locationsHtml}.`,
      contracts: ` Vertragsarten: ${contracts}.`,
      open: ' Aufgaben, Anforderungen und Arbeitsort stehen im einzelnen Inserat.',
    },
    fr: {
      title: `À propos de ${company}`,
      lead: `${company} a ${count} ${place}.`,
      places: ` Lieux de travail : ${locationsHtml}.`,
      contracts: ` Types de contrat : ${contracts}.`,
      open: ' Ouvrez l’annonce pour lire les tâches, les exigences et le lieu de travail.',
    },
  }[locale];
  return `<section class="s-7uP4UM"><h2>${copy.title}</h2><p>${copy.lead}${locationsHtml ? copy.places : ''}${contracts ? copy.contracts : ''}${locationsHtml ? '' : copy.open}</p></section>`;
}

/** What the page says about working there from abroad and about the pay. */
export function renderCompanyHubFrontalierFacts(input: CompanyHubFactsInput): string {
  const { locale, esc } = input;
  const company = esc(input.companyName);
  const place = esc(cantonPlacePhrase(input.displayCanton, locale));
  const where = input.primaryLocation ? esc(input.primaryLocation) : '';
  const simulator = SIMULATOR_HREF[locale];
  const map = `${BORDER_WAIT_LOCALE_PREFIX[locale]}/${BORDER_WAIT_MAP_SECTION[locale]}/`;
  const social = socialShareRange();
  const wages = esc(regionWageSentence(input.cantonCode, locale));
  const permit = `<p>${esc(G_PERMIT_FACTS[locale])} <a href="${G_PERMIT_SOURCE}">SPOP</a></p>`;
  const tax = `<p>${esc(CROSS_BORDER_TAX_FACTS[locale])} <a href="${CROSS_BORDER_TAX_SOURCE}">ESTV</a></p>`;
  const copy = {
    it: {
      infoTitle: 'Informazioni per frontalieri',
      intro: `Chi lavora ${place} e abita in Italia paga i contributi sociali e l’imposta alla fonte in Svizzera. Prendi lo stipendio dell’annuncio di ${company} e calcola il netto con il <a href="${simulator}">simulatore gratuito</a>.`,
      social: `<strong>Contributi sociali svizzeri.</strong> Dallo stipendio lordo escono AVS-AI-IPG (5,3 % a carico del dipendente, altrettanto a carico del datore), assicurazione contro la disoccupazione (1,1 % fino a CHF 148.200 l’anno) e cassa pensioni. Gli accrediti di vecchiaia vanno dal 7 % a 25 anni al 18 % dai 55 anni sulla parte di stipendio assicurata, e almeno metà dei contributi la paga il datore. Nel nostro simulatore i contributi a carico del lavoratore pesano il ${social} del lordo, secondo l’età e lo stipendio. L’imposta alla fonte si aggiunge e dipende da reddito, stato civile e figli.`,
      commute: `<strong>Il tragitto.</strong> Prima di accettare prova il percorso${where ? ` fino a ${where}` : ''} negli orari in cui lo faresti davvero: le code cambiano da un valico all’altro e da un’ora all’altra. Le attese del momento sono nella <a href="${map}">mappa live dei valichi</a>. Conta anche carburante e parcheggio quando confronti l’offerta di ${company} con un lavoro in Italia.`,
      payTitle: `Quanto si guadagna in Ticino e quanto conta il cambio`,
      pay: `<strong>Salari di riferimento.</strong> ${wages} Sono valori di tutti i settori, non di ${company}: la retribuzione dipende dal contratto collettivo applicato, dalla funzione, dall’anzianità e dalle certificazioni richieste.`,
      fx: `<strong>Il cambio franco-euro.</strong> Lo stipendio è in franchi, le spese di casa in euro. Se il cambio passa da 1,06 a 0,95 euro per franco, lo stesso netto vale circa il 10 % in meno. Tieni in franchi quello che spendi in Svizzera e, prima di cambiare il resto, confronta il tasso e le commissioni della tua banca con quelli di un servizio di cambio.`,
    },
    en: {
      infoTitle: 'Information for cross-border workers',
      intro: `If you work ${place} and live in Italy, you pay social contributions and withholding tax in Switzerland. Take the salary in the ${company} ad and work out the net with the <a href="${simulator}">free simulator</a>.`,
      social: `<strong>Swiss social contributions.</strong> AVS-AI-IPG (5.3 % paid by the employee, the same by the employer), unemployment insurance (1.1 % up to CHF 148,200 a year) and the pension fund come off the gross salary. Retirement credits rise from 7 % at age 25 to 18 % from age 55 on the insured part of the salary, and the employer pays at least half of the contributions. In our simulator the employee’s contributions take ${social} of the gross, depending on age and salary. Withholding tax comes on top and depends on income, marital status and children.`,
      commute: `<strong>The commute.</strong> Before you accept, try the route${where ? ` to ${where}` : ''} at the times you would really travel: queues change from one crossing to another and from hour to hour. Current waits are on the <a href="${map}">live crossings map</a>. Count fuel and parking too when you compare the ${company} offer with a job in Italy.`,
      payTitle: 'Wages in Ticino and the effect of the exchange rate',
      pay: `<strong>Reference salaries.</strong> ${wages} These figures cover every industry, not ${company}: pay depends on the applicable collective agreement, the position, seniority and the certifications required.`,
      fx: `<strong>The franc-euro rate.</strong> The salary is in francs, household costs are in euros. If the rate moves from 1.06 to 0.95 euros per franc, the same net is worth about 10 % less. Keep in francs what you spend in Switzerland and, before you exchange the rest, compare your bank’s rate and fees with those of an exchange service.`,
    },
    de: {
      infoTitle: 'Informationen für Grenzgänger',
      intro: `Wer ${place} arbeitet und in Italien wohnt, zahlt Sozialabgaben und Quellensteuer in der Schweiz. Nehmen Sie den Lohn aus dem Inserat von ${company} und berechnen Sie das Netto mit dem <a href="${simulator}">kostenlosen Simulator</a>.`,
      social: `<strong>Schweizerische Sozialabzüge.</strong> Vom Bruttolohn gehen AHV-IV-EO (5,3 % für Arbeitnehmende, ebenso viel für den Arbeitgeber), Arbeitslosenversicherung (1,1 % bis CHF 148’200 pro Jahr) und Pensionskasse ab. Die Altersgutschriften steigen von 7 % mit 25 Jahren auf 18 % ab 55 Jahren des versicherten Lohns; mindestens die Hälfte der Beiträge zahlt der Arbeitgeber. In unserem Simulator machen die Abzüge der Arbeitnehmenden je nach Alter und Lohn ${social} des Bruttolohns aus. Dazu kommt die Quellensteuer, die von Einkommen, Zivilstand und Kindern abhängt.`,
      commute: `<strong>Der Arbeitsweg.</strong> Testen Sie die Strecke${where ? ` nach ${where}` : ''} vor der Zusage zu den Zeiten, zu denen Sie wirklich fahren würden: Die Staus unterscheiden sich je nach Grenzübergang und Uhrzeit. Die aktuellen Wartezeiten zeigt die <a href="${map}">Live-Karte der Grenzübergänge</a>. Rechnen Sie auch Treibstoff und Parkplatz ein, wenn Sie das Angebot von ${company} mit einer Stelle in Italien vergleichen.`,
      payTitle: 'Löhne im Tessin und die Rolle des Wechselkurses',
      pay: `<strong>Referenzlöhne.</strong> ${wages} Die Werte gelten für alle Branchen, nicht für ${company}: Der Lohn hängt vom anwendbaren Gesamtarbeitsvertrag, von der Funktion, vom Dienstalter und von den verlangten Zertifikaten ab.`,
      fx: `<strong>Der Kurs Franken-Euro.</strong> Der Lohn kommt in Franken, die Ausgaben zu Hause fallen in Euro an. Fällt der Kurs von 1,06 auf 0,95 Euro pro Franken, ist dasselbe Netto rund 10 % weniger wert. Behalten Sie in Franken, was Sie in der Schweiz ausgeben, und vergleichen Sie vor dem Wechseln Kurs und Gebühren Ihrer Bank mit denen eines Wechseldienstes.`,
    },
    fr: {
      infoTitle: 'Informations pour les frontaliers',
      intro: `Si vous travaillez ${place} et habitez en Italie, vous payez les cotisations sociales et l’impôt à la source en Suisse. Prenez le salaire de l’annonce de ${company} et calculez le net avec le <a href="${simulator}">simulateur gratuit</a>.`,
      social: `<strong>Cotisations sociales suisses.</strong> On retranche du salaire brut l’AVS-AI-APG (5,3 % à la charge du salarié, autant à la charge de l’employeur), l’assurance chômage (1,1 % jusqu’à CHF 148’200 par an) et la caisse de pension. Les bonifications de vieillesse vont de 7 % à 25 ans à 18 % dès 55 ans sur la part assurée du salaire, et l’employeur paie au moins la moitié des cotisations. Dans notre simulateur, les cotisations du salarié représentent ${social} du brut, selon l’âge et le salaire. L’impôt à la source s’y ajoute et dépend du revenu, de l’état civil et des enfants.`,
      commute: `<strong>Le trajet.</strong> Avant d’accepter, essayez le trajet${where ? ` jusqu’à ${where}` : ''} aux heures où vous le feriez vraiment : les files changent d’un poste-frontière à l’autre et d’une heure à l’autre. Les attentes du moment figurent sur la <a href="${map}">carte en direct des passages frontaliers</a>. Comptez aussi le carburant et le parking pour comparer l’offre de ${company} avec un emploi en Italie.`,
      payTitle: 'Les salaires au Tessin et l’effet du taux de change',
      pay: `<strong>Salaires de référence.</strong> ${wages} Ces valeurs couvrent toutes les branches, pas ${company} : la rémunération dépend de la convention collective applicable, de la fonction, de l’ancienneté et des certifications demandées.`,
      fx: `<strong>Le taux franc-euro.</strong> Le salaire est en francs, les dépenses du ménage en euros. Si le taux passe de 1,06 à 0,95 euro pour un franc, le même net vaut environ 10 % de moins. Gardez en francs ce que vous dépensez en Suisse et, avant de changer le reste, comparez le taux et les frais de votre banque avec ceux d’un service de change.`,
    },
  }[locale];
  return [
    `<section class="s-7uP4UM"><h2>${copy.infoTitle}</h2><p>${copy.intro}</p>${permit}${tax}<p>${copy.social}</p><p>${copy.commute}</p></section>`,
    `<section class="s-7uP4UM"><h2>${capitalizeFirst(copy.payTitle)}</h2><p>${copy.pay}</p><p>${copy.fx}</p></section>`,
  ].join('\n');
}
