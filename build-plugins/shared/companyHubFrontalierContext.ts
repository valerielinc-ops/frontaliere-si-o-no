/**
 * Company-hub frontalier context: the collapsed prose of the per-company pages
 * emitted by jobsSeoPagesPlugin.ts (/<jobs-locale>/(azienda|company|unternehmen|
 * entreprise)-<slug>/), which list Ticino jobs only.
 *
 * Every figure has a source: wages are the BFS medians for Ticino
 * (./lseSentences.ts), net pay comes from the site's own calculator, the
 * exchange rate from the daily snapshot. The industry is named only when the
 * curated profile declares it: job categories say which roles a company is
 * filling, not what the company does (a retailer that looks for a nurse is not
 * a healthcare employer).
 *
 * Pure function: no I/O, no shared state.
 */

import { cantonPlacePhrase } from '../../services/cantonList';
import { G_PERMIT_SOURCE } from '../../services/crossBorderEmploymentFacts';
import { BASE_URL } from '../constants';
import { GUIDE_HUB_HREF } from './pillarGuideHrefs';
import fuelPricesSnapshot from '../../public/data/fuel-prices.json';
import { SECTION_LEGACY_TI_PATH } from './cantonSection';
import { groupThousands, ticinoSectorMedianChf } from './lseSentences';
import { DIVISION_LABELS, LSE_WAGES } from './lseWages';
import { singleNetAnnualCHF } from './salaryLandingShell';

export type CompanyHubFrontalierContextLocale = 'it' | 'en' | 'de' | 'fr';

export interface CompanyHubFrontalierContextInput {
 readonly companyName: string;
 readonly displayCanton: string;
 readonly primaryLocation: string;
 /** NOGA division of the curated profile, when the BFS publishes its Ticino median. */
 readonly nogaDivision?: string;
 /** Contract types found in the ads, already written in the page language. */
 readonly companyContracts: readonly string[];
 readonly jobCount: number;
 readonly locale: CompanyHubFrontalierContextLocale;
 readonly esc: (raw: string) => string;
}

type FuelPricesExchangeSnapshot = {
 readonly generatedAt?: string;
 readonly sources?: {
  readonly exchangeRate?: {
   readonly eurPerChf?: number;
  };
 };
};

/** Rate and date of the daily snapshot, or null when either is missing: no made-up rate. */
function snapshotFx(locale: CompanyHubFrontalierContextLocale): { rate: number; rateLabel: string; date: string } | null {
 const snapshot = fuelPricesSnapshot as FuelPricesExchangeSnapshot;
 const rate = snapshot.sources?.exchangeRate?.eurPerChf;
 const date = snapshot.generatedAt ? new Date(snapshot.generatedAt) : null;
 if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return null;
 if (!date || Number.isNaN(date.getTime())) return null;
 return {
  rate,
  rateLabel: locale === 'en' ? rate.toFixed(2) : rate.toFixed(2).replace('.', ','),
  date: new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : locale, { day: 'numeric', month: 'long', year: 'numeric' }).format(date),
 };
}

const roundTo100 = (value: number): number => Math.round(value / 100) * 100;

const SALARY_CALCULATOR_PATH: Record<CompanyHubFrontalierContextLocale, string> = {
 it: '/calcola-stipendio/',
 en: '/en/calculate-salary/',
 de: '/de/gehalt-berechnen/',
 fr: '/fr/calculer-salaire/',
};

function collapsibleCompanySection(html: string): string {
 const match = html.match(/^<section class="s-7uP4UM"><h2>([\s\S]*?)<\/h2>([\s\S]*)<\/section>$/);
 if (!match) return html;
 return `<details class="company-hub-seo-details"><summary>${match[1]}</summary><div class="company-hub-seo-body">${match[2]}</div></details>`;
}

/**
 * Produce the prose block. Returns an empty string only if companyName is
 * empty; thin pages are the ones that need it most.
 */
export function renderCompanyHubFrontalierContext(
 input: CompanyHubFrontalierContextInput
): string {
 if (!input.companyName) return '';
 const { displayCanton, primaryLocation, locale, esc, jobCount } = input;
 const company = esc(input.companyName);
 const place = esc(cantonPlacePhrase(displayCanton, locale));
 const where = primaryLocation ? esc(primaryLocation) : '';
 const contracts = input.companyContracts.filter(Boolean).slice(0, 3).map(esc).join(', ');
 // Canonical tables, never a hand-typed path per locale (#7491, #5428).
 const jobBoard = `${BASE_URL}${SECTION_LEGACY_TI_PATH[locale]}`;
 const guide = `${BASE_URL}${GUIDE_HUB_HREF[locale]}`;
 const calc = `${BASE_URL}${SALARY_CALCULATOR_PATH[locale]}`;

 const division = input.nogaDivision && DIVISION_LABELS[input.nogaDivision] && LSE_WAGES.regions.ticino.sectors[input.nogaDivision]
  ? input.nogaDivision
  : 'total';
 const sector = division === 'total' ? '' : esc(DIVISION_LABELS[division][locale]);
 const monthly = ticinoSectorMedianChf(division);
 const chf = (value: number): string => `CHF ${groupThousands(value, locale)}`;
 const eur = (value: number): string => `EUR ${groupThousands(value, locale)}`;
 const netNew = roundTo100(singleNetAnnualCHF(monthly * 12, 30, 'NEW'));
 const netOld = roundTo100(singleNetAnnualCHF(monthly * 12, 30, 'OLD'));
 const fx = snapshotFx(locale);
 const eurNew = fx ? eur(roundTo100(netNew * fx.rate)) : '';
 const eurOld = fx ? eur(roundTo100(netOld * fx.rate)) : '';
 const year = LSE_WAGES.year;

 const blocks: string[] = [];
 const section = (title: string, html: string): void => {
  blocks.push(`<section class="s-7uP4UM"><h2>${title}</h2>${html}</section>`);
 };
 const faq = (pairs: ReadonlyArray<readonly [string, string]>): string =>
  `<dl class="s-i7j-Ox">${pairs.map(([q, a]) => `<dt class="s-mRmzDD">${q}</dt><dd class="s-afNmi4">${a}</dd>`).join('')}</dl>`;

 if (locale === 'it') {
  section(`Lavorare da ${company} come frontaliere`,
   `<p>${company} ha ${jobCount === 1 ? 'una posizione aperta' : `${jobCount} posizioni aperte`} ${place}${where ? `, ${jobCount === 1 ? '' : 'per esempio '}a ${where}` : ''}. Un frontaliere lavora con il permesso G: servono la residenza in uno Stato UE/AELS, il rientro al domicilio almeno una volta a settimana e un contratto con un datore di lavoro svizzero. La distanza dal confine non conta per il permesso.${contracts ? ` Negli annunci compaiono questi tipi di contratto: ${contracts}.` : ''}</p>` +
   `<p>Prima di accettare confronta tre cose: lo stipendio con la mediana ufficiale ${sector ? `del settore «${sector}»` : 'del Ticino'}, che trovi qui sotto; i contributi e l’<strong>imposta alla fonte</strong>, spiegati nella <a href="${guide}">guida frontaliere</a>; il <strong>tragitto</strong> da casa${where ? ` a ${where}` : ''}, con il valico che useresti nelle ore di punta.</p>`);
  section('Quanto resta di uno stipendio in Ticino: un esempio',
   `<p>In Ticino la mediana lorda ${sector ? `del settore «${sector}»` : 'di tutti i settori'} è di ${chf(monthly)} al mese, tredicesima compresa per un dodicesimo (Ufficio federale di statistica, ${year}): ${chf(monthly * 12)} all’anno. Con questo lordo un nuovo frontaliere di 30 anni, single e senza figli, residente in un comune della fascia dei 20 km, tiene circa ${chf(netNew)} all’anno dopo contributi sociali, ritenuta svizzera e imposte italiane. Un vecchio frontaliere nella stessa situazione, tassato solo in Svizzera, tiene circa ${chf(netOld)}.${fx ? ` Al cambio del ${fx.date} (${fx.rateLabel} euro per franco) sono circa ${eurNew} e ${eurOld}.` : ''} È un esempio sul Ticino, non lo stipendio di ${company}.</p>` +
   `<p>Dal netto togli i costi del frontaliere: tragitto, eventuale parcheggio e, se scegli la LAMal, il premio della cassa malati. Età, situazione familiare e comune di residenza cambiano il risultato: prova il tuo caso nel <a href="${calc}">calcolatore stipendio</a>. Per altri datori di lavoro guarda le <a href="${jobBoard}">offerte in Ticino</a>.</p>`);
  section('Come candidarsi e domande frequenti',
   `<p><strong>Da dove vengono gli annunci.</strong> Leggiamo ogni giorno le pagine «Lavora con noi» delle aziende e Job-Room, il portale pubblico del lavoro in Svizzera. Ogni scheda porta all’annuncio originale: controlla lì che il posto sia ancora aperto prima di candidarti a ${company}.</p>` +
   faq([
    [`${company} accetta candidature spontanee?`, `Dipende dall’azienda: guarda la sezione carriere del suo sito. Se c’è un modulo per le candidature spontanee usa quello e indica la funzione che cerchi, da quando sei disponibile e che lavoreresti con un permesso G.`],
    ['Che cosa chiedere oltre allo stipendio?', `Conta il contratto. Chiedi se è prevista la 13ª mensilità (la legge non la impone), quanto paga l’azienda per la cassa pensioni e quanti giorni di telelavoro sono ammessi. Per legge le vacanze sono almeno 4 settimane. Per le imposte dei frontalieri il telelavoro dall’Italia non deve superare il 25 % del tempo.`],
    ['Che cosa succede dopo la firma?', `Prima di iniziare serve il permesso G. Per il Ticino i documenti e la domanda sono sul <a href="${G_PERMIT_SOURCE}">sito del Cantone</a>. La durata della selezione cambia da un’azienda all’altra: al primo contatto chiedi quanti colloqui sono previsti e quando arriva la risposta.`],
   ]));
 } else if (locale === 'en') {
  section(`Working at ${company} as a cross-border worker`,
   `<p>${company} has ${jobCount === 1 ? 'one open position' : `${jobCount} open positions`} ${place}${where ? `, ${jobCount === 1 ? '' : 'for example '}in ${where}` : ''}. Cross-border workers need a G permit: residence in an EU/EFTA state, a return home at least once a week and a contract with a Swiss employer. Distance from the border does not matter for the permit.${contracts ? ` Contract types found in the ads: ${contracts}.` : ''}</p>` +
   `<p>Compare three things before you accept: the salary with the official median ${sector ? `for “${sector}”` : 'for Ticino'}, shown below; social contributions and <strong>withholding tax</strong>, explained in the <a href="${guide}">cross-border worker guide</a>; and the <strong>commute</strong> from home${where ? ` to ${where}` : ''}, with the border crossing you would use at rush hour.</p>`);
  section('What is left of a Ticino salary: an example',
   `<p>In Ticino the gross median ${sector ? `for “${sector}”` : 'across all industries'} is ${chf(monthly)} a month, including one twelfth of the 13th salary (Federal Statistical Office, ${year}): ${chf(monthly * 12)} a year. On that gross, a new cross-border worker aged 30, single, without children and living in a municipality of the 20 km zone keeps about ${chf(netNew)} a year after social contributions, Swiss withholding and Italian tax. An old cross-border worker in the same situation, taxed only in Switzerland, keeps about ${chf(netOld)}.${fx ? ` At the rate of ${fx.date} (${fx.rateLabel} euros per franc) that is about ${eurNew} and ${eurOld}.` : ''} This is an example for Ticino, not the salary paid by ${company}.</p>` +
   `<p>Subtract the costs of cross-border work from the net: commuting, parking if needed and, if you choose LAMal, the health insurance premium. Age, family situation and home municipality change the result: try your own case in the <a href="${calc}">salary calculator</a>. For other employers see the <a href="${jobBoard}">jobs in Ticino</a>.</p>`);
  section('How to apply &amp; FAQ',
   `<p><strong>Where the ads come from.</strong> Every day we read the companies’ careers pages and Job-Room, the public job portal in Switzerland. Each listing links to the original ad: check there that the position is still open before you apply to ${company}.</p>` +
   faq([
    [`Does ${company} accept speculative applications?`, `It depends on the company: look at the careers section of its website. If there is a form for speculative applications, use it and say which role you are looking for, when you can start and that you would work with a G permit.`],
    ['What should you ask about besides salary?', `The contract is what counts. Ask whether a 13th salary is included (the law does not require it), how much the company pays into the pension fund and how many days of telework are allowed. By law, holidays are at least 4 weeks. For cross-border workers’ taxes, telework from Italy must not exceed 25 % of working time.`],
    ['What happens after you sign?', `You need the G permit before you start. For Ticino, the documents and the application are on the <a href="${G_PERMIT_SOURCE}">canton’s website</a> (in Italian). The length of the selection varies from company to company: at the first contact, ask how many interviews are planned and when you will get an answer.`],
   ]));
 } else if (locale === 'de') {
  section(`Bei ${company} als Grenzgänger arbeiten`,
   `<p>${company} hat ${jobCount === 1 ? 'eine offene Stelle' : `${jobCount} offene Stellen`} ${place}${where ? `, ${jobCount === 1 ? '' : 'zum Beispiel '}in ${where}` : ''}. Grenzgänger arbeiten mit der G-Bewilligung: Nötig sind der Wohnsitz in einem EU/EFTA-Staat, die Rückkehr an den Wohnort mindestens einmal pro Woche und ein Vertrag mit einem Schweizer Arbeitgeber. Die Entfernung zur Grenze spielt für die Bewilligung keine Rolle.${contracts ? ` In den Inseraten genannte Vertragsarten: ${contracts}.` : ''}</p>` +
   `<p>Vergleichen Sie vor der Zusage drei Dinge: den Lohn mit dem offiziellen Median ${sector ? `der Branche «${sector}»` : 'des Tessins'}, den Sie unten finden; die Sozialabgaben und die <strong>Quellensteuer</strong>, erklärt im <a href="${guide}">Grenzgänger-Ratgeber</a>; und den <strong>Arbeitsweg</strong>${where ? ` nach ${where}` : ''} mit dem Grenzübergang, den Sie zu Stosszeiten nutzen würden.</p>`);
  section('Was von einem Tessiner Lohn übrig bleibt: ein Beispiel',
   `<p>Im Tessin beträgt der Bruttomedian ${sector ? `der Branche «${sector}»` : 'über alle Branchen'} ${chf(monthly)} pro Monat, inklusive eines Zwölftels des 13. Monatslohns (Bundesamt für Statistik, ${year}): ${chf(monthly * 12)} pro Jahr. Davon bleiben einem neuen Grenzgänger, 30 Jahre alt, ledig, ohne Kinder und wohnhaft in einer Gemeinde der 20-km-Zone, nach Sozialabgaben, Schweizer Quellensteuer und italienischer Steuer rund ${chf(netNew)} pro Jahr. Einem alten Grenzgänger in derselben Lage, der nur in der Schweiz besteuert wird, bleiben rund ${chf(netOld)}.${fx ? ` Zum Kurs vom ${fx.date} (${fx.rateLabel} Euro pro Franken) sind das rund ${eurNew} und ${eurOld}.` : ''} Das ist ein Beispiel für das Tessin, nicht der Lohn bei ${company}.</p>` +
   `<p>Ziehen Sie vom Netto die Kosten als Grenzgänger ab: Arbeitsweg, allenfalls Parkplatz und, wenn Sie sich nach KVG versichern, die Krankenkassenprämie. Alter, Familiensituation und Wohngemeinde ändern das Ergebnis: Rechnen Sie Ihren Fall im <a href="${calc}">Lohnrechner</a> durch. Weitere Arbeitgeber finden Sie bei den <a href="${jobBoard}">Stellen im Tessin</a>.</p>`);
  section('Bewerbung &amp; häufige Fragen',
   `<p><strong>Woher die Inserate kommen.</strong> Wir lesen täglich die Karriereseiten der Unternehmen und Job-Room, das öffentliche Stellenportal der Schweiz. Jede Anzeige führt zum Originalinserat: Prüfen Sie dort, ob die Stelle noch offen ist, bevor Sie sich bei ${company} bewerben.</p>` +
   faq([
    [`Akzeptiert ${company} Initiativbewerbungen?`, `Das hängt vom Unternehmen ab: Schauen Sie im Karrierebereich seiner Website nach. Gibt es ein Formular für Initiativbewerbungen, nutzen Sie es und nennen Sie die gesuchte Funktion, Ihren frühesten Eintritt und dass Sie mit einer G-Bewilligung arbeiten würden.`],
    ['Wonach sollten Sie neben dem Lohn fragen?', `Entscheidend ist der Vertrag. Fragen Sie, ob ein 13. Monatslohn vorgesehen ist (das Gesetz schreibt ihn nicht vor), wie viel die Firma in die Pensionskasse einzahlt und wie viele Homeoffice-Tage erlaubt sind. Gesetzlich sind mindestens 4 Wochen Ferien. Für die Steuern der Grenzgänger darf das Homeoffice in Italien 25 % der Arbeitszeit nicht überschreiten.`],
    ['Was passiert nach der Unterschrift?', `Vor dem Stellenantritt brauchen Sie die G-Bewilligung. Für das Tessin finden Sie Unterlagen und Gesuch auf der <a href="${G_PERMIT_SOURCE}">Website des Kantons</a> (italienisch). Wie lange die Auswahl dauert, ist von Firma zu Firma verschieden: Fragen Sie beim ersten Kontakt, wie viele Gespräche geplant sind und wann Sie eine Antwort erhalten.`],
   ]));
 } else {
  section(`Travailler chez ${company} comme frontalier`,
   `<p>${company} a ${jobCount === 1 ? 'un poste ouvert' : `${jobCount} postes ouverts`} ${place}${where ? `, ${jobCount === 1 ? '' : 'par exemple '}à ${where}` : ''}. Un frontalier travaille avec le permis G : il faut un domicile dans un État de l’UE ou de l’AELE, un retour au domicile au moins une fois par semaine et un contrat avec un employeur suisse. La distance de la frontière ne compte pas pour le permis.${contracts ? ` Types de contrat indiqués dans les annonces : ${contracts}.` : ''}</p>` +
   `<p>Avant d’accepter, comparez trois éléments : le salaire avec la médiane officielle ${sector ? `de la branche « ${sector} »` : 'du Tessin'}, indiquée ci-dessous ; les cotisations et l’<strong>impôt à la source</strong>, expliqués dans le <a href="${guide}">guide frontalier</a> ; le <strong>trajet</strong> depuis votre domicile${where ? ` jusqu’à ${where}` : ''}, avec le poste-frontière que vous prendriez aux heures de pointe.</p>`);
  section('Ce qui reste d’un salaire au Tessin : un exemple',
   `<p>Au Tessin, la médiane brute ${sector ? `de la branche « ${sector} »` : 'toutes branches confondues'} est de ${chf(monthly)} par mois, un douzième du 13e salaire compris (Office fédéral de la statistique, ${year}) : ${chf(monthly * 12)} par an. Sur ce brut, un nouveau frontalier de 30 ans, célibataire, sans enfant et domicilié dans une commune de la zone des 20 km garde environ ${chf(netNew)} par an après les cotisations sociales, l’impôt à la source suisse et l’impôt italien. Un ancien frontalier dans la même situation, imposé seulement en Suisse, garde environ ${chf(netOld)}.${fx ? ` Au taux du ${fx.date} (${fx.rateLabel} euro pour un franc), cela fait environ ${eurNew} et ${eurOld}.` : ''} C’est un exemple pour le Tessin, pas le salaire versé par ${company}.</p>` +
   `<p>Retranchez du net les coûts du travail frontalier : trajet, parking éventuel et, si vous choisissez la LAMal, la prime de la caisse maladie. L’âge, la situation familiale et la commune de domicile changent le résultat : faites le calcul pour votre cas avec le <a href="${calc}">calculateur de salaire</a>. Pour d’autres employeurs, voyez les <a href="${jobBoard}">offres au Tessin</a>.</p>`);
  section('Comment postuler &amp; FAQ',
   `<p><strong>D’où viennent les annonces.</strong> Nous lisons chaque jour les pages carrières des entreprises et Job-Room, le portail public de l’emploi en Suisse. Chaque fiche mène à l’annonce d’origine : vérifiez-y que le poste est encore ouvert avant de postuler chez ${company}.</p>` +
   faq([
    [`${company} accepte-t-elle les candidatures spontanées ?`, `Cela dépend de l’entreprise : consultez la rubrique carrières de son site. S’il existe un formulaire de candidature spontanée, utilisez-le et indiquez la fonction recherchée, votre date de disponibilité et le fait que vous travailleriez avec un permis G.`],
    ['Que demander en plus du salaire ?', `Tout dépend du contrat. Demandez si un 13e salaire est prévu (la loi ne l’impose pas), combien l’entreprise verse à la caisse de pension et combien de jours de télétravail sont admis. La loi garantit au moins 4 semaines de vacances. Pour l’impôt des frontaliers, le télétravail depuis l’Italie ne doit pas dépasser 25 % du temps de travail.`],
    ['Que se passe-t-il après la signature ?', `Il faut le permis G avant de commencer. Pour le Tessin, les documents et la demande se trouvent sur le <a href="${G_PERMIT_SOURCE}">site du canton</a> (en italien). La durée de la sélection varie d’une entreprise à l’autre : au premier contact, demandez combien d’entretiens sont prévus et quand vous aurez une réponse.`],
   ]));
 }

 return blocks.map(collapsibleCompanySection).join('\n');
}
