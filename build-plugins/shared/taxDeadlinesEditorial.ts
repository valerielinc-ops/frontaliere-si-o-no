/**
 * Testo generato dal server per `/tasse-e-pensione/scadenze-fiscali/` nelle quattro lingue: le
 * stesse date e gli stessi testi del calendario interattivo, dall'anno più recente.
 */
import itFisco from '../../services/locales/it-fisco';
import enFisco from '../../services/locales/en-fisco';
import deFisco from '../../services/locales/de-fisco';
import frFisco from '../../services/locales/fr-fisco';
import { TAX_CALENDAR_YEARS, formatDeadline } from '../../services/italianTaxDeadlines';
import { getTaxCalendarDeadlines } from '../../services/taxCalendarDeadlines';

export type TaxDeadlinesLocale = 'it' | 'en' | 'de' | 'fr';

const TEXTS: Record<TaxDeadlinesLocale, Record<string, string>> = { it: itFisco, en: enFisco, de: deFisco, fr: frFisco };

const COPY: Record<TaxDeadlinesLocale, { intro: string; heading: (year: number) => string; workers: string; sources: string }> = {
 it: {
  intro: 'Qui trovi le date che contano per chi abita in Italia e lavora in Svizzera: dichiarazione dei redditi, IRPEF, ricalcolo dell’imposta alla fonte in Ticino, cassa malati e pilastro 3a. Nel calendario interattivo puoi filtrarle, segnare quelle fatte e vedere le festività ticinesi.',
  heading: year => `Scadenze fiscali dei frontalieri nel ${year}`,
  workers: 'Un nuovo frontaliere dichiara in Italia lo stipendio svizzero. Un vecchio frontaliere non lo dichiara: le date della dichiarazione lo riguardano solo se ha altri redditi.',
  sources: 'Fonti',
 },
 en: {
  intro: 'These are the dates that matter if you live in Italy and work in Switzerland: tax return, Italian income tax (IRPEF), recalculation of tax at source in Ticino, health insurance and pillar 3a. In the interactive calendar you can filter them, tick off the ones you have done and see Ticino public holidays.',
  heading: year => `Tax deadlines for cross-border workers in ${year}`,
  workers: 'New cross-border workers declare their Swiss salary in Italy. Old cross-border workers do not: the tax return dates concern them only if they have other income.',
  sources: 'Sources',
 },
 de: {
  intro: 'Diese Termine zählen, wenn Sie in Italien wohnen und in der Schweiz arbeiten: Steuererklärung, italienische Einkommenssteuer (IRPEF), Neuberechnung der Quellensteuer im Tessin, Krankenkasse und Säule 3a. Im interaktiven Kalender können Sie sie filtern, erledigte abhaken und die Tessiner Feiertage sehen.',
  heading: year => `Steuertermine für Grenzgängerinnen und Grenzgänger ${year}`,
  workers: 'Neue Grenzgängerinnen und Grenzgänger deklarieren den Schweizer Lohn in Italien. Bisherige tun das nicht: Die Termine der Steuererklärung betreffen sie nur, wenn sie andere Einkünfte haben.',
  sources: 'Quellen',
 },
 fr: {
  intro: 'Voici les dates qui comptent si vous habitez en Italie et travaillez en Suisse : déclaration de revenus, impôt italien sur le revenu (IRPEF), nouveau calcul de l’impôt à la source au Tessin, caisse maladie et pilier 3a. Dans le calendrier interactif, vous pouvez les filtrer, cocher celles déjà faites et voir les jours fériés tessinois.',
  heading: year => `Échéances fiscales des frontaliers en ${year}`,
  workers: 'Les nouveaux frontaliers déclarent leur salaire suisse en Italie. Les anciens ne le déclarent pas : les dates de la déclaration ne les concernent que s’ils ont d’autres revenus.',
  sources: 'Sources',
 },
};

/** Dove si leggono i termini: Italia, Ticino, Confederazione, INPS. */
const SOURCES = [
 ['D.P.R. 322/1998', 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:presidente.repubblica:decreto:1998-07-22;322'],
 ['D.P.R. 435/2001', 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:presidente.repubblica:decreto:2001-12-07;435'],
 ['D.M. 164/1999', 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:ministero.finanze:decreto:1999-05-31;164'],
 ['Canton Ticino', 'https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1'],
 ['priminfo.admin.ch', 'https://www.priminfo.admin.ch/it/zahlen-und-fakten/wechsel'],
 ['INPS', 'https://www.inps.it/it/it/dettaglio-scheda.it.schede-servizio-strumento.schede-servizi.assegno-unico-e-universale-per-i-figli-a-carico-55984.assegno-unico-e-universale-per-i-figli-a-carico.html'],
] as const;

const FISCAL = new Set(['irpef', 'svizzera', 'contributi', 'dichiarazione', 'altro']);

export function renderTaxDeadlinesEditorial(locale: TaxDeadlinesLocale): string[] {
 const texts = TEXTS[locale];
 const copy = COPY[locale];
 const deadlines = getTaxCalendarDeadlines((key, params) => {
  if (!texts[key]) throw new Error(`Testo del calendario mancante (${locale}): ${key}`);
  return Object.entries(params).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), texts[key]);
 }).filter(item => FISCAL.has(item.category));

 const list = (year: number) => {
  const items = deadlines
   .filter(item => item.date.startsWith(`${year}-`))
   .sort((a, b) => a.date.localeCompare(b.date))
   .map(item => `<li class="s-wP4Jn1"><time datetime="${item.date}">${formatDeadline(item.date, locale)}</time> · <strong>${item.title}</strong>. ${item.description}</li>`);
  return `<ul class="s-2u1Hmp">${items.join('')}</ul>`;
 };

 return [
  copy.intro,
  copy.workers,
  ...[...TAX_CALENDAR_YEARS].reverse().flatMap(year => [
   `<h2 class="s-o3IET6">${copy.heading(year)}</h2>`,
   ...(year === 2027 ? [texts['calendar.note2027']] : []),
   list(year),
  ]),
  `<p class="s-tTvoK-">${copy.sources}: ${SOURCES.map(([name, url]) => `<a class="s-OsohZU" href="${url}" rel="noopener">${name}</a>`).join(', ')}.</p>`,
 ];
}
