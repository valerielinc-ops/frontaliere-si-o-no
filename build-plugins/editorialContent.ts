import { currentPensionContent } from '../services/pensionParameters';
/**
 * Section-specific editorial content for non-Italian locale static pages.
 *
 * Keyed by Italian canonical path prefix (longest-first for prefix matching).
 * Each entry provides 2-3 unique paragraphs per locale so that Google sees
 * topically-relevant content instead of generic boilerplate. This directly
 * prevents soft-404 classification by search engines.
 *
 * Italian editorial content remains inline in staticPagesPlugin.ts.
 */

import { AI_USE_STATEMENT } from '../packages/articles/engine/shared/aiDisclosure';
import { getBankComparisonContent, isBankComparisonSourcePath } from '../services/bankComparisonData';
import { renderRevenueModelHtml } from '../services/revenueDisclosure';
import { renderSiteOwnerHtml } from '../services/siteOwner';
import { adSlotHtml } from './lib/adSlotHtml';
import { renderSchoolCalendarSource, renderSchoolYearLinks } from './schoolCalendarLinks';
import { renderTaxDeadlinesEditorial } from './shared/taxDeadlinesEditorial';
import { BORDER_WAIT_CADENCE } from '../scripts/lib/border-wait-cadence.mjs';
import { ticinoSectorMedian } from './shared/lseSentences';
import { CLINICS, ROCA, formatChf } from './nursingPayFigures';
import { EXCHANGE_COMPARISON, EXCHANGE_COMPARISON_PATH } from './comparisons/exchangeComparison';
import { permitGAnswerHtml } from './shared/permitGGuideLink';

export type SectionEditorialMap = Record<string, Record<string, string[]>>;

export function renderBankComparisonEditorial(italianPath: string, locale: string): string[] | null {
  if (!isBankComparisonSourcePath(italianPath)) return null;
  const { copy, verdict, plans, ubsTerms, intesaTerms, geniusTerms, migration, formatDate } = getBankComparisonContent(locale);
  const time = (date: string) => `<time datetime="${date}">${formatDate(date)}</time>`;
  const headings = copy.columns.map(label => `<th scope="col" class="p-2">${label}</th>`).join('');
  const body = plans.map(({ name, use, fees, source }) => {
    const cells = fees.map(value => `<td class="p-2 align-top">${value}</td>`).join('');
    const sourceLink = `<a class="underline" href="${source.url}">${source.name}</a> · ${source.dateLabel} ${time(source.date)}`;
    return `<tr class="border-t"><th scope="row" class="p-2 align-top">${name}<br><span class="font-normal">${use}</span></th>${cells}<td class="p-2 align-top">${sourceLink}</td></tr>`;
  }).join('');
  return [
    `<h2 class="s-o3IET6">${copy.heading}</h2>`,
    `<p class="s-F2hp6o">${verdict}</p>`,
    `<div class="my-4 max-w-full overflow-x-auto focus-visible:outline" role="region" tabindex="0" aria-labelledby="bank-comparison-caption"><table class="min-w-[60rem] text-left text-sm"><caption id="bank-comparison-caption" class="p-2 text-left font-semibold">${copy.caption}</caption><thead><tr>${headings}</tr></thead><tbody>${body}</tbody></table></div>`,
    `<p class="s-F2hp6o">${ubsTerms}</p>`,
    `<p class="s-F2hp6o">${intesaTerms} ${geniusTerms}</p>`,
    `<p class="s-F2hp6o">${copy.compare}</p>`,
    `<p class="s-F2hp6o">${copy.migration} <a class="underline" href="${migration.url}">${time(migration.date)}</a>.</p>`,
  ];
}

// ── Helper: ponti-2026 hero block (stat tiles + advice + CTA + holiday table) ──
// CLAUDE.md rule #17 layout for the SEO landing at /vita-in-ticino/ponti-2026-ticino/.
// All colours bind to `var(--color-*)` semantic OKLCH tokens defined in
// index.css so the page renders correctly in both light and dark mode without
// inline hex values.
type PontiLocale = 'it' | 'en' | 'de' | 'fr';
type DowKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
type HolidayKey =
 | 'newYear' | 'epiphany' | 'stJoseph' | 'easterMonday'
 | 'liberation' | 'labour' | 'ascension' | 'whitMonday' | 'republic'
 | 'corpusChristi' | 'stPeterPaul' | 'swissNational' | 'assumption' | 'allSaints' | 'immaculate'
 | 'christmas' | 'stStephen';

const PONTI_DOW: Record<PontiLocale, Record<DowKey, string>> = {
 it: { mon: 'Lunedì', tue: 'Martedì', wed: 'Mercoledì', thu: 'Giovedì', fri: 'Venerdì', sat: 'Sabato', sun: 'Domenica' },
 en: { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' },
 de: { mon: 'Montag', tue: 'Dienstag', wed: 'Mittwoch', thu: 'Donnerstag', fri: 'Freitag', sat: 'Samstag', sun: 'Sonntag' },
 fr: { mon: 'Lundi', tue: 'Mardi', wed: 'Mercredi', thu: 'Jeudi', fri: 'Vendredi', sat: 'Samedi', sun: 'Dimanche' },
};

const PONTI_NAMES: Record<PontiLocale, Record<HolidayKey, string>> = {
 it: {
 newYear: 'Capodanno', epiphany: 'Epifania', stJoseph: 'San Giuseppe',
 easterMonday: 'Pasquetta', liberation: 'Festa della Liberazione (IT)',
 labour: 'Festa del Lavoro', ascension: 'Ascensione', whitMonday: 'Lunedì di Pentecoste',
 republic: 'Festa della Repubblica (IT)', corpusChristi: 'Corpus Domini', stPeterPaul: 'Santi Pietro e Paolo', swissNational: 'Festa nazionale svizzera',
 assumption: 'Assunzione / Ferragosto', allSaints: 'Ognissanti', immaculate: 'Immacolata',
 christmas: 'Natale', stStephen: 'Santo Stefano',
 },
 en: {
 newYear: "New Year's Day", epiphany: 'Epiphany', stJoseph: "St Joseph's Day",
 easterMonday: 'Easter Monday', liberation: 'Italian Liberation Day',
 labour: 'Labour Day', ascension: 'Ascension', whitMonday: 'Whit Monday',
 republic: 'Italian Republic Day', corpusChristi: 'Corpus Christi', stPeterPaul: 'Saints Peter and Paul', swissNational: 'Swiss National Day',
 assumption: 'Assumption', allSaints: "All Saints' Day", immaculate: 'Immaculate Conception',
 christmas: 'Christmas Day', stStephen: 'Boxing Day',
 },
 de: {
 newYear: 'Neujahr', epiphany: 'Dreikönigstag', stJoseph: 'Josefstag',
 easterMonday: 'Ostermontag', liberation: 'Italienischer Befreiungstag',
 labour: 'Tag der Arbeit', ascension: 'Auffahrt', whitMonday: 'Pfingstmontag',
 republic: 'Italienischer Tag der Republik', corpusChristi: 'Fronleichnam', stPeterPaul: 'Peter und Paul', swissNational: 'Schweizer Bundesfeier',
 assumption: 'Mariä Himmelfahrt', allSaints: 'Allerheiligen', immaculate: 'Mariä Empfängnis',
 christmas: 'Weihnachten', stStephen: 'Stephanstag',
 },
 fr: {
 newYear: "Jour de l'An", epiphany: 'Épiphanie', stJoseph: 'Saint-Joseph',
 easterMonday: 'Lundi de Pâques', liberation: 'Fête de la Libération (IT)',
 labour: 'Fête du Travail', ascension: 'Ascension', whitMonday: 'Lundi de Pentecôte',
 republic: 'Fête de la République (IT)', corpusChristi: 'Fête-Dieu', stPeterPaul: 'Saints Pierre et Paul', swissNational: 'Fête nationale suisse',
 assumption: 'Assomption', allSaints: 'Toussaint', immaculate: 'Immaculée Conception',
 christmas: 'Noël', stStephen: 'Saint-Étienne',
 },
};

// The 15 official Ticino holidays of 2026 as published by the Canton (DFE,
// «Giorni festivi in Ticino»; Legge concernente i giorni festivi ufficiali del
// 15.12.2009) plus the two Italy-only national holidays. San Giuseppe and
// SS. Pietro e Paolo ARE Ticino holidays; Good Friday and 2 January (St
// Berchtold) are NOT — they are holidays in many German-speaking cantons, not
// here. Easter 2026 = 5 Apr → Easter Monday 6 Apr, Ascension 14 May (Thu),
// Whit Monday 25 May, Corpus Christi 4 Jun.
const PONTI_2026_ROWS: ReadonlyArray<readonly [string, DowKey, HolidayKey, boolean, boolean]> = [
 ['1/1', 'thu', 'newYear', true, true],
 ['6/1', 'tue', 'epiphany', true, true],
 ['19/3', 'thu', 'stJoseph', true, false],
 ['6/4', 'mon', 'easterMonday', true, true],
 ['25/4', 'sat', 'liberation', false, true],
 ['1/5', 'fri', 'labour', true, true],
 ['14/5', 'thu', 'ascension', true, false],
 ['25/5', 'mon', 'whitMonday', true, false],
 ['2/6', 'tue', 'republic', false, true],
 ['4/6', 'thu', 'corpusChristi', true, false],
 ['29/6', 'mon', 'stPeterPaul', true, false],
 ['1/8', 'sat', 'swissNational', true, false],
 ['15/8', 'sat', 'assumption', true, true],
 ['1/11', 'sun', 'allSaints', true, true],
 ['8/12', 'tue', 'immaculate', true, true],
 ['25/12', 'fri', 'christmas', true, true],
 ['26/12', 'sat', 'stStephen', true, true],
];

// ── Top bridges (gold standard for the year) ──
// Listed Italian-side; per-locale labels generated below from this template.
type BridgeKey = 'newYear' | 'epiphany' | 'stJoseph' | 'easter' | 'mayDay' | 'ascension' | 'pentecost' | 'corpus' | 'stPeterPaul' | 'immaculate' | 'christmas';
interface BridgeMeta {
 readonly key: BridgeKey;
 /** Localised date span (e.g. "3 → 6 aprile"). */
 readonly span: string;
 /** Total days off enjoyed (3 or 4). */
 readonly days: number;
 /** Vacation days needed (0 or 1) — when 0 the bridge is "automatic". */
 readonly leave: number;
 /** Single emoji giving the bridge a visual hook — keep tasteful (no clown). */
 readonly emoji: string;
}

const PONTI_BRIDGES: ReadonlyArray<BridgeMeta> = [
 { key: 'newYear', span: '1 → 4', days: 4, leave: 1, emoji: '🎊' },
 { key: 'epiphany', span: '3 → 6', days: 4, leave: 1, emoji: '🧦' },
 { key: 'stJoseph', span: '19 → 22', days: 4, leave: 1, emoji: '🔨' },
 { key: 'easter', span: '4 → 6', days: 3, leave: 0, emoji: '🐣' },
 { key: 'mayDay', span: '1 → 3', days: 3, leave: 0, emoji: '🌷' },
 { key: 'ascension', span: '14 → 17', days: 4, leave: 1, emoji: '☁️' },
 { key: 'pentecost', span: '23 → 25', days: 3, leave: 0, emoji: '🕊️' },
 { key: 'corpus', span: '4 → 7', days: 4, leave: 1, emoji: '🌿' },
 { key: 'stPeterPaul', span: '27 → 29', days: 3, leave: 0, emoji: '🗝️' },
 { key: 'immaculate', span: '5 → 8', days: 4, leave: 1, emoji: '🕯️' },
 { key: 'christmas', span: '25 → 27', days: 3, leave: 0, emoji: '🎄' },
];

interface QuarterCopy {
 readonly emoji: string;
 readonly label: string;
 /** Short witty caption shown after the season label. */
 readonly quip: string;
}

interface PontiCopy {
 /** Section eyebrow above the headline panel (decorative emoji prefix included). */
 readonly eyebrow: string;
 /** Bold one-sentence statement inside the headline panel. */
 readonly leadStatement: string;
 /** Inline CTA text (becomes a quiet underline link, not a button-card). */
 readonly ctaLabel: string;
 readonly ctaHref: string;
 /** Heading for the ranked ponti list. */
 readonly bridgesHeading: string;
 /** Heading above the data table. */
 readonly tableHeading: string;
 /** Locale-specific span suffix used in PONTI_BRIDGES (e.g. "aprile"). */
 readonly bridgeMonths: Record<BridgeKey, string>;
 /** Locale-specific name for each bridge. */
 readonly bridgeNames: Record<BridgeKey, string>;
 /** Short ferie copy: "0 ferie" / "1 ferie" — locale dependant. */
 readonly leaveCopy: (n: number) => string;
 /** Days copy: "4 giorni" / "4 days". */
 readonly daysCopy: (n: number) => string;
 /** Column labels for the full table. */
 readonly cols: { date: string; day: string; holiday: string; ch: string; it: string };
 /** Seasonal quarter dividers (emoji + label + playful one-liner). */
 readonly quarters: [QuarterCopy, QuarterCopy, QuarterCopy, QuarterCopy];
 /** Legend explaining the ●/○ table glyphs. */
 readonly legend: string;
 /** Tiny playful closing line under the table. */
 readonly closingLine: string;
 /** Rule-#17 stat-tile grid (3–5 tiles) — slot 3 of the SEO-landing layout. */
 readonly tiles: ReadonlyArray<{ value: string; label: string; tone: 'accent' | 'success' | 'warning' | 'base' }>;
 /** Single-sentence "consiglio" banner — slot 4. */
 readonly advice: string;
 /** Twelve single-letter month abbreviations for the calendar strip. */
 readonly monthLetters: readonly [string, string, string, string, string, string, string, string, string, string, string, string];
 /** Caption rendered under the calendar strip. */
 readonly stripCaption: string;
 /** Aria-label for the calendar strip (a11y). */
 readonly stripA11y: string;
}

const PONTI_COPY_V2: Record<PontiLocale, PontiCopy> = {
 it: {
 eyebrow: '🇮🇹🇨🇭 Almanacco frontaliere · 2026',
 leadStatement: '<strong>15 festività ufficiali</strong> in Canton Ticino. Con <strong>6 giorni di ferie</strong> nei punti giusti metti in fila <strong>11 weekend lunghi</strong> da 3–4 giorni: 39 giorni di stacco in tutto. Mica male.',
 ctaLabel: 'Calcola il netto frontaliere con i festivi inclusi',
 ctaHref: '/calcola-stipendio/',
 bridgesHeading: '🌉 I ponti lunghi del 2026',
 tableHeading: '📅 Tutte le date sul calendario',
 bridgeMonths: {
 newYear: 'gennaio', epiphany: 'gennaio', stJoseph: 'marzo', easter: 'aprile', mayDay: 'maggio',
 ascension: 'maggio', pentecost: 'maggio', corpus: 'giugno', stPeterPaul: 'giugno', immaculate: 'dicembre', christmas: 'dicembre',
 },
 bridgeNames: {
 newYear: 'Capodanno', epiphany: 'Epifania', stJoseph: 'San Giuseppe', easter: 'Pasqua', mayDay: '1° maggio',
 ascension: 'Ascensione', pentecost: 'Pentecoste', corpus: 'Corpus Domini', stPeterPaul: 'Santi Pietro e Paolo', immaculate: 'Immacolata', christmas: 'Natale',
 },
 leaveCopy: (n) => (n === 0 ? '<span class="s-agVEfZ">🎁 0 ferie</span>' : `${n} ferie ben spese`),
 daysCopy: (n) => `${n} giorni di pausa`,
 cols: { date: 'Data', day: 'Giorno', holiday: 'Festività', ch: 'TI', it: 'IT' },
 quarters: [
 { emoji: '❄️', label: 'Inverno', quip: 'Tre ponti entro il 22 marzo: Capodanno, Epifania e San Giuseppe.' },
 { emoji: '🌷', label: 'Primavera', quip: 'Sei long weekend tra aprile e giugno — il picco anti-produttività del frontaliere.' },
 { emoji: '☀️', label: 'Estate', quip: 'Il 1° agosto e Ferragosto cadono di sabato. Cosmico complotto svizzero.' },
 { emoji: '🍂', label: 'Autunno', quip: 'Ognissanti cade di domenica; poi Immacolata e Natale chiudono l\'anno.' },
 ],
 legend: '<strong>●</strong> festa pagata · <strong>○</strong> giorno normale, ti tocca andare a lavorare',
 closingLine: 'Stampala, attaccala in cucina, conta i giorni alla rovescia. È un tuo diritto contrattuale.',
 tiles: [
 { value: '15', label: 'Festività ufficiali in Ticino', tone: 'accent' },
 { value: '11', label: 'Long weekend da 3-4 giorni', tone: 'success' },
 { value: '6', label: 'Ferie ti bastano per il pieno', tone: 'success' },
 { value: '39', label: 'Giorni di stacco nei long weekend', tone: 'accent' },
 { value: '4', label: 'Festivi sprecati nel weekend', tone: 'warning' },
 ],
 advice: 'La primavera è generosa: tra <strong>aprile</strong> e <strong>giugno</strong> cadono sei long weekend. L\'estate è piatta — 1° agosto e Ferragosto sono di sabato.',
 monthLetters: ['G', 'F', 'M', 'A', 'M', 'G', 'L', 'A', 'S', 'O', 'N', 'D'],
 stripCaption: 'Densità festività mese per mese',
 stripA11y: 'Calendario annuale 2026: numero di festività per ogni mese',
 },
 en: {
 eyebrow: '🇮🇹🇨🇭 Cross-border almanac · 2026',
 leadStatement: '<strong>15 official public holidays</strong> in Canton Ticino. Spend <strong>6 days of leave</strong> in the right places and you line up <strong>11 long weekends</strong> of 3–4 days: 39 days off in total. Not bad at all.',
 ctaLabel: 'Calculate cross-border net salary (holidays included)',
 ctaHref: '/en/calculate-salary/',
 bridgesHeading: '🌉 2026 long bridges, at a glance',
 tableHeading: '📅 Every date on the calendar',
 bridgeMonths: {
 newYear: 'January', epiphany: 'January', stJoseph: 'March', easter: 'April', mayDay: 'May',
 ascension: 'May', pentecost: 'May', corpus: 'June', stPeterPaul: 'June', immaculate: 'December', christmas: 'December',
 },
 bridgeNames: {
 newYear: 'New Year', epiphany: 'Epiphany', stJoseph: "St Joseph's Day", easter: 'Easter', mayDay: 'Labour Day',
 ascension: 'Ascension', pentecost: 'Pentecost', corpus: 'Corpus Christi', stPeterPaul: 'Saints Peter and Paul', immaculate: 'Immaculate Conception', christmas: 'Christmas',
 },
 leaveCopy: (n) => (n === 0 ? '<span class="s-agVEfZ">🎁 0 leave</span>' : `${n} day well spent`),
 daysCopy: (n) => `${n} days off`,
 cols: { date: 'Date', day: 'Day', holiday: 'Holiday', ch: 'TI', it: 'IT' },
 quarters: [
 { emoji: '❄️', label: 'Winter', quip: 'Three bridges by 22 March: New Year, Epiphany and St Joseph.' },
 { emoji: '🌷', label: 'Spring', quip: 'Six long weekends between April and June — peak anti-productivity for the commuter.' },
 { emoji: '☀️', label: 'Summer', quip: '1 August and 15 August both fall on a Saturday. The universe is unjust.' },
 { emoji: '🍂', label: 'Autumn', quip: 'All Saints falls on a Sunday; Immaculate Conception and Christmas close the year.' },
 ],
 legend: '<strong>●</strong> paid holiday · <strong>○</strong> normal working day',
 closingLine: 'Print it, pin it to the fridge, count down the days. Your contractual right.',
 tiles: [
 { value: '15', label: 'Official Ticino holidays', tone: 'accent' },
 { value: '11', label: 'Long weekends, 3-4 days each', tone: 'success' },
 { value: '6', label: 'Leave days to make the most of it', tone: 'success' },
 { value: '39', label: 'Days off across the long weekends', tone: 'accent' },
 { value: '4', label: 'Holidays wasted on weekends', tone: 'warning' },
 ],
 advice: 'Spring is the generous season: <strong>April</strong> to <strong>June</strong> holds six of the long weekends. Summer is flat — 1 and 15 August fall on a Saturday.',
 monthLetters: ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'],
 stripCaption: 'Holiday density, month by month',
 stripA11y: 'Year-2026 calendar: number of public holidays per month',
 },
 de: {
 eyebrow: '🇮🇹🇨🇭 Grenzgänger-Almanach · 2026',
 leadStatement: '<strong>15 offizielle Feiertage</strong> im Tessin. Mit <strong>6 Urlaubstagen</strong> an den richtigen Stellen reihen Sie <strong>11 lange Wochenenden</strong> von 3–4 Tagen aneinander: insgesamt 39 freie Tage. Nicht übel.',
 ctaLabel: 'Grenzgänger-Nettolohn berechnen (Feiertage inklusive)',
 ctaHref: '/de/gehalt-berechnen/',
 bridgesHeading: '🌉 Die langen Brücken 2026',
 tableHeading: '📅 Alle Daten im Kalender',
 bridgeMonths: {
 newYear: 'Januar', epiphany: 'Januar', stJoseph: 'März', easter: 'April', mayDay: 'Mai',
 ascension: 'Mai', pentecost: 'Mai', corpus: 'Juni', stPeterPaul: 'Juni', immaculate: 'Dezember', christmas: 'Dezember',
 },
 bridgeNames: {
 newYear: 'Neujahr', epiphany: 'Dreikönigstag', stJoseph: 'Josefstag', easter: 'Ostern', mayDay: '1. Mai',
 ascension: 'Auffahrt', pentecost: 'Pfingsten', corpus: 'Fronleichnam', stPeterPaul: 'Peter und Paul', immaculate: 'Mariä Empfängnis', christmas: 'Weihnachten',
 },
 leaveCopy: (n) => (n === 0 ? '<span class="s-agVEfZ">🎁 0 Urlaub</span>' : `${n} Urlaubstag gut investiert`),
 daysCopy: (n) => `${n} Tage frei`,
 cols: { date: 'Datum', day: 'Tag', holiday: 'Feiertag', ch: 'TI', it: 'IT' },
 quarters: [
 { emoji: '❄️', label: 'Winter', quip: 'Drei Brücken bis zum 22. März: Neujahr, Dreikönigstag und Josefstag.' },
 { emoji: '🌷', label: 'Frühling', quip: 'Sechs lange Wochenenden zwischen April und Juni — Anti-Produktivitätsspitze des Grenzgängers.' },
 { emoji: '☀️', label: 'Sommer', quip: '1. August und 15. August fallen auf einen Samstag. Kosmische Ungerechtigkeit.' },
 { emoji: '🍂', label: 'Herbst', quip: 'Allerheiligen fällt auf einen Sonntag; Mariä Empfängnis und Weihnachten schliessen das Jahr.' },
 ],
 legend: '<strong>●</strong> bezahlter Feiertag · <strong>○</strong> normaler Arbeitstag',
 closingLine: 'Ausdrucken, an den Kühlschrank pinnen, Tage zählen. Ihr vertragliches Recht.',
 tiles: [
 { value: '15', label: 'Offizielle Tessiner Feiertage', tone: 'accent' },
 { value: '11', label: 'Lange Wochenenden, je 3-4 Tage', tone: 'success' },
 { value: '6', label: 'Urlaubstage reichen aus', tone: 'success' },
 { value: '39', label: 'Freie Tage in den langen Wochenenden', tone: 'accent' },
 { value: '4', label: 'Feiertage am Wochenende verloren', tone: 'warning' },
 ],
 advice: 'Der Frühling ist grosszügig: Zwischen <strong>April</strong> und <strong>Juni</strong> liegen sechs der langen Wochenenden. Der Sommer ist flach — 1. und 15. August fallen auf einen Samstag.',
 monthLetters: ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'],
 stripCaption: 'Feiertagsdichte Monat für Monat',
 stripA11y: 'Kalender 2026: Anzahl der Feiertage pro Monat',
 },
 fr: {
 eyebrow: '🇮🇹🇨🇭 Almanach frontalier · 2026',
 leadStatement: "<strong>15 jours fériés officiels</strong> au Tessin. Avec <strong>6 jours de congé</strong> bien placés, vous enchaînez <strong>11 longs week-ends</strong> de 3–4 jours : 39 jours de pause au total. Pas mal.",
 ctaLabel: 'Calculer le salaire net frontalier (fériés inclus)',
 ctaHref: '/fr/calculer-salaire/',
 bridgesHeading: '🌉 Les longs ponts 2026',
 tableHeading: '📅 Toutes les dates du calendrier',
 bridgeMonths: {
 newYear: 'janvier', epiphany: 'janvier', stJoseph: 'mars', easter: 'avril', mayDay: 'mai',
 ascension: 'mai', pentecost: 'mai', corpus: 'juin', stPeterPaul: 'juin', immaculate: 'décembre', christmas: 'décembre',
 },
 bridgeNames: {
 newYear: 'Nouvel An', epiphany: 'Épiphanie', stJoseph: 'Saint-Joseph', easter: 'Pâques', mayDay: 'Fête du Travail',
 ascension: 'Ascension', pentecost: 'Pentecôte', corpus: 'Fête-Dieu', stPeterPaul: 'Saints Pierre et Paul', immaculate: 'Immaculée', christmas: 'Noël',
 },
 leaveCopy: (n) => (n === 0 ? '<span class="s-agVEfZ">🎁 0 congé</span>' : `${n} jour de congé bien placé`),
 daysCopy: (n) => `${n} jours de pause`,
 cols: { date: 'Date', day: 'Jour', holiday: 'Fête', ch: 'TI', it: 'IT' },
 quarters: [
 { emoji: '❄️', label: 'Hiver', quip: 'Trois ponts d\'ici au 22 mars : Nouvel An, Épiphanie et Saint-Joseph.' },
 { emoji: '🌷', label: 'Printemps', quip: 'Six longs week-ends entre avril et juin — pic anti-productivité du frontalier.' },
 { emoji: '☀️', label: 'Été', quip: 'Le 1er et le 15 août tombent un samedi. Injustice cosmique.' },
 { emoji: '🍂', label: 'Automne', quip: 'La Toussaint tombe un dimanche ; l\'Immaculée et Noël ferment l\'année.' },
 ],
 legend: '<strong>●</strong> férié payé · <strong>○</strong> jour ouvré normal',
 closingLine: 'Imprimez-le, collez-le au frigo, comptez à rebours. C\'est votre droit contractuel.',
 tiles: [
 { value: '15', label: 'Jours fériés officiels au Tessin', tone: 'accent' },
 { value: '11', label: 'Longs week-ends de 3-4 jours', tone: 'success' },
 { value: '6', label: 'Jours de congé bien placés', tone: 'success' },
 { value: '39', label: 'Jours de pause dans les longs week-ends', tone: 'accent' },
 { value: '4', label: 'Fériés perdus en week-end', tone: 'warning' },
 ],
 advice: 'Le printemps est généreux : d\'<strong>avril</strong> à <strong>juin</strong> tombent six des longs week-ends. L\'été est plat — le 1er et le 15 août tombent un samedi.',
 monthLetters: ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'],
 stripCaption: 'Densité de jours fériés mois par mois',
 stripA11y: 'Calendrier 2026 : nombre de jours fériés par mois',
 },
};

/**
 * Editorial-almanac hero block — Italian "pocket almanac" with Swiss precision.
 * Layout follows CLAUDE.md rule #17 (eyebrow → calendar strip → stat tiles →
 * advice → primary CTA → distinctive data area → quiet footer).
 *
 * Colors bind to OKLCH semantic tokens only (no inline hex). Tile chrome
 * matches STAT_TILE_* from build-plugins/shared/seoContentTokens.ts so the
 * page stays consistent with every other SEO landing. The calendar strip,
 * display-size ponti numerals and quarter-grouped table are the distinctive
 * "particolare" elements requested by the brand brief.
 */
function buildPontiHero(locale: PontiLocale): string {
 const copy = PONTI_COPY_V2[locale];
 const dow = PONTI_DOW[locale];
 const names = PONTI_NAMES[locale];

 // ── (1) Headline panel — warm Mediterranean amber, generous lede ──
 // Uses warning-subtle/border to bind to the existing amber palette and
 // mirror the section-vita identity color without inventing new values.
 const panelStyle = 'padding:clamp(1.5rem,4vw,2.25rem);border-radius:20px;background:var(--color-warning-subtle);border:1px solid var(--color-warning-border);margin:0 0 1.5rem';
 const eyebrowStyle = 'margin:0 0 .9rem;font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--color-section-vita)';
 const leadStyle = 'margin:0;font-size:clamp(1.125rem,2.6vw,1.625rem);line-height:1.4;color:var(--color-heading);font-weight:500;max-width:46ch;letter-spacing:-.005em';

 const headlinePanel = [
 `<div style="${panelStyle}">`,
 `<p style="${eyebrowStyle}">${copy.eyebrow}</p>`,
 `<p style="${leadStyle}">${copy.leadStatement}</p>`,
 `</div>`,
 ].join('');

 // ── (2) Calendar strip — 12 month letters with holiday-density dots ──
 // The signature visual: one row of monospaced letters and a row of dots
 // below counting CH-side holidays per month. Pure typography, no SVG.
 const monthOf = (date: string): number => parseInt(date.split('/')[1] ?? '0', 10);
 const densityByMonth: number[] = Array.from({ length: 12 }, (_, m) =>
 PONTI_2026_ROWS.filter(([d, , , ch]) => ch && monthOf(d) === m + 1).length,
 );
 const maxDensity = Math.max(...densityByMonth);
 const stripWrapStyle = 'margin:0 0 1.75rem;padding:1rem 1rem 1.1rem;border-radius:14px;background:var(--color-surface);border:1px solid var(--color-edge)';
 const stripRowStyle = 'display:grid;grid-template-columns:repeat(12,1fr);gap:2px;align-items:end';
 const stripLetterStyle = 'text-align:center;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:clamp(.75rem,1.8vw,.95rem);font-weight:600;letter-spacing:.05em;color:var(--color-subtle);font-variant-numeric:tabular-nums;line-height:1.4';
 const stripDotsStyle = 'display:flex;flex-direction:column;align-items:center;gap:2px;margin-top:6px;min-height:22px';
 const stripDotOn = 'width:5px;height:5px;border-radius:50%;background:var(--color-section-vita)';
 const stripDotOff = 'width:5px;height:5px;border-radius:50%;background:var(--color-edge)';
 const stripCaptionStyle = 'margin:.7rem 0 0;font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--color-subtle);text-align:center';
 const stripCells = copy.monthLetters.map((letter, idx) => {
 const count = densityByMonth[idx] ?? 0;
 // Each cell shows up to maxDensity dot slots so columns line up.
 const dots = Array.from({ length: Math.max(maxDensity, 1) }, (_, k) =>
 `<span aria-hidden="true" style="${k < count ? stripDotOn : stripDotOff}"></span>`,
 ).join('');
 return [
 `<div>`,
 `<div style="${stripLetterStyle}">${letter}</div>`,
 `<div style="${stripDotsStyle}" aria-label="${count}">${dots}</div>`,
 `</div>`,
 ].join('');
 }).join('');
 const calendarStrip = [
 `<figure role="img" aria-label="${copy.stripA11y}" style="${stripWrapStyle}">`,
 `<div style="${stripRowStyle}">${stripCells}</div>`,
 `<figcaption style="${stripCaptionStyle}">${copy.stripCaption}</figcaption>`,
 `</figure>`,
 ].join('');

 // ── (3) Stat tile grid — CLAUDE.md rule #17 slot 3 ──
 const tileTone: Record<'accent' | 'success' | 'warning' | 'base', string> = {
 accent: 'background:var(--color-accent-subtle);border:1px solid var(--color-accent-border)',
 success: 'background:var(--color-success-subtle);border:1px solid var(--color-success-border)',
 warning: 'background:var(--color-warning-subtle);border:1px solid var(--color-warning-border)',
 base: 'background:var(--color-surface);border:1px solid var(--color-edge)',
 };
 const tileGridStyle = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin:0 0 1.25rem';
 const tileBaseStyle = 'padding:16px 18px;border-radius:14px;color:var(--color-heading)';
 const tileValueStyle = 'font-size:clamp(1.5rem,4vw,1.875rem);font-weight:700;line-height:1.1;color:var(--color-heading);font-variant-numeric:tabular-nums;letter-spacing:-.01em';
 const tileLabelStyle = 'margin-top:6px;font-size:12px;font-weight:600;color:var(--color-body);line-height:1.35';
 const tileGrid = [
 `<div style="${tileGridStyle}">`,
 copy.tiles
 .map(
 (t) =>
 `<div style="${tileBaseStyle};${tileTone[t.tone]}"><div style="${tileValueStyle}">${t.value}</div><div style="${tileLabelStyle}">${t.label}</div></div>`,
 )
 .join(''),
 `</div>`,
 ].join('');

 // ── (4) Advice banner — CLAUDE.md rule #17 slot 4 ──
 const adviceStyle = 'margin:0 0 1.25rem;padding:14px 16px;border-radius:14px;background:var(--color-accent-subtle);border:1px solid var(--color-accent-border);color:var(--color-heading);line-height:1.55;font-size:.9375rem';
 const adviceBlock = `<aside data-pt-advice style="${adviceStyle}">${copy.advice}</aside>`;

 // ── (5) Primary CTA — pill, above the fold on mobile.
 // Uses --color-accent/--color-on-accent (same as CTA_PRIMARY_STYLE) so
 // contrast stays AA in both themes; the warm-amber identity is carried
 // by the headline panel and section-vita accents elsewhere on the page.
 const ctaStyle = 'display:inline-flex;align-items:center;gap:8px;padding:12px 22px;border-radius:999px;background:var(--color-accent);color:var(--color-on-accent);text-decoration:none;font-weight:600;font-size:.9375rem;letter-spacing:.01em';
 const ctaWrapStyle = 'margin:0 0 2.25rem';
 const ctaBlock = `<p style="${ctaWrapStyle}"><a href="${copy.ctaHref}" style="${ctaStyle}">${copy.ctaLabel} <span aria-hidden="true">→</span></a></p>`;

 // ── (6a) Numbered "ponti" list — display-size numerals, tabular ──
 const bridgesSectionHeading = 'margin:0 0 1.1rem;font-size:clamp(1.05rem,2.4vw,1.25rem);font-weight:700;color:var(--color-heading);letter-spacing:-.01em';
 const bridgeListStyle = 'list-style:none;padding:0;margin:0 0 2.5rem;border-top:1px solid var(--color-edge)';
 const bridgeItemStyle = 'display:grid;grid-template-columns:auto auto 1fr;align-items:center;column-gap:1rem;padding:1rem 0;border-bottom:1px solid var(--color-edge)';
 // CSS `font-feature-settings` requires a quoted string. Use SINGLE
 // quotes so the value survives interpolation into `<span style="...">`
 // — embedding `"tnum"` would close the outer style attribute early
 // (caught 2026-05-21 by dist-shrink parse-error report on 33 ponti
 // pages; the visible regression was the tabular-numerals CSS feature
 // not actually applying because the style attribute was malformed).
 const bridgeNumStyle = "font-size:clamp(2rem,5vw,2.75rem);font-weight:700;color:var(--color-section-vita);font-variant-numeric:tabular-nums;line-height:1;letter-spacing:-.04em;font-feature-settings:'tnum'";
 const bridgeEmojiStyle = 'font-size:1.625rem;line-height:1;text-align:center;width:2.25rem';
 const bridgeBodyStyle = 'min-width:0';
 const bridgeNameStyle = 'font-weight:700;color:var(--color-heading);font-size:1rem;line-height:1.3';
 const bridgeMetaStyle = 'margin-top:4px;font-size:.8125rem;color:var(--color-subtle);line-height:1.5;font-variant-numeric:tabular-nums';
 const bridgeItems = PONTI_BRIDGES.map((b, i) => {
 const num = String(i + 1).padStart(2, '0');
 const month = copy.bridgeMonths[b.key];
 const name = copy.bridgeNames[b.key];
 const meta = `${b.span} ${month} · ${copy.daysCopy(b.days)} · ${copy.leaveCopy(b.leave)}`;
 return [
 `<li style="${bridgeItemStyle}">`,
 `<span aria-hidden="true" style="${bridgeNumStyle}">${num}</span>`,
 `<span aria-hidden="true" style="${bridgeEmojiStyle}">${b.emoji}</span>`,
 `<div style="${bridgeBodyStyle}">`,
 `<div style="${bridgeNameStyle}">${name}</div>`,
 `<div style="${bridgeMetaStyle}">${meta}</div>`,
 `</div>`,
 `</li>`,
 ].join('');
 }).join('');

 // ── (6b) Seasonal table — quarter dividers in warm amber ──
 const tableWrapStyle = 'overflow-x:auto;margin:0 0 1.5rem;border-top:1px solid var(--color-edge)';
 const tblStyle = 'width:100%;border-collapse:collapse;font-size:.875rem;min-width:480px';
 const quarterCellStyle = 'padding:1.75rem 0 .5rem;border-bottom:1px solid var(--color-warning-border)';
 const quarterLabelStyle = 'font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--color-section-vita);display:inline-flex;align-items:center;gap:.45rem';
 const quarterQuipStyle = 'margin-top:6px;font-size:.875rem;font-style:italic;color:var(--color-body);font-weight:400;text-transform:none;letter-spacing:normal;line-height:1.45;max-width:52ch';
 const thStyle = 'background:transparent;text-align:left;padding:.7rem .75rem .7rem 0;border-bottom:1px solid var(--color-edge);font-weight:700;color:var(--color-subtle);font-size:11px;text-transform:uppercase;letter-spacing:.06em';
 const tdStyle = 'padding:.75rem .75rem .75rem 0;border-bottom:1px solid var(--color-edge);color:var(--color-body);font-size:.875rem;vertical-align:baseline';
 const yes = '<span class="s-Dlsrd7" aria-label="sì">●</span>';
 const no = '<span class="s-ltWc0L" aria-label="no">○</span>';
 const groups: Array<{ q: QuarterCopy; rows: typeof PONTI_2026_ROWS }> = [
 { q: copy.quarters[0], rows: PONTI_2026_ROWS.filter(([d]) => monthOf(d) <= 3) },
 { q: copy.quarters[1], rows: PONTI_2026_ROWS.filter(([d]) => { const m = monthOf(d); return m >= 4 && m <= 6; }) },
 { q: copy.quarters[2], rows: PONTI_2026_ROWS.filter(([d]) => { const m = monthOf(d); return m >= 7 && m <= 9; }) },
 { q: copy.quarters[3], rows: PONTI_2026_ROWS.filter(([d]) => monthOf(d) >= 10) },
 ];
 const tableBody = groups
 .map((g) => {
 if (g.rows.length === 0) return '';
 const dataRows = g.rows
 .map(
 ([date, dowKey, hKey, ch, it]) =>
 `<tr><td style="${tdStyle};font-variant-numeric:tabular-nums;white-space:nowrap;font-weight:700;color:var(--color-heading)">${date}</td><td style="${tdStyle}">${dow[dowKey]}</td><td style="${tdStyle};color:var(--color-heading)">${names[hKey]}</td><td style="${tdStyle};text-align:center">${ch ? yes : no}</td><td style="${tdStyle};text-align:center">${it ? yes : no}</td></tr>`,
 )
 .join('');
 const quarterDivider = `<tr><td colspan="5" style="${quarterCellStyle}"><div style="${quarterLabelStyle}"><span aria-hidden="true">${g.q.emoji}</span><span>${g.q.label}</span></div><div style="${quarterQuipStyle}">${g.q.quip}</div></td></tr>`;
 return `${quarterDivider}${dataRows}`;
 })
 .join('');
 const tableHeadingStyle = bridgesSectionHeading;
 const legendStyle = 'margin:.85rem 0 0;font-size:.8125rem;color:var(--color-subtle);line-height:1.55';
 const tableBlock = [
 `<h3 style="${tableHeadingStyle}">${copy.tableHeading}</h3>`,
 `<div style="${tableWrapStyle}">`,
 `<table style="${tblStyle}">`,
 `<thead><tr><th scope="col" style="${thStyle}">${copy.cols.date}</th><th scope="col" style="${thStyle}">${copy.cols.day}</th><th scope="col" style="${thStyle}">${copy.cols.holiday}</th><th scope="col" style="${thStyle};text-align:center">${copy.cols.ch}</th><th scope="col" style="${thStyle};text-align:center">${copy.cols.it}</th></tr></thead>`,
 `<tbody>${tableBody}</tbody>`,
 `</table></div>`,
 `<p style="${legendStyle}">${copy.legend}</p>`,
 ].join('');

 // ── (7) Closing line — quiet italic footer, no dashed border ──
 const closingStyle = 'margin:1.75rem 0 0;padding:1rem 1.25rem;border-radius:14px;background:var(--color-surface-alt);font-size:.9375rem;color:var(--color-body);line-height:1.55;font-style:italic;max-width:60ch';
 const closingBlock = `<p style="${closingStyle}">${copy.closingLine}</p>`;

 return [
 `<section class="s-ZNJpX1" aria-label="${copy.eyebrow}">`,
 headlinePanel,
 calendarStrip,
 tileGrid,
 adviceBlock,
 ctaBlock,
 `<h3 style="${bridgesSectionHeading}">${copy.bridgesHeading}</h3>`,
 `<ol style="${bridgeListStyle}">${bridgeItems}</ol>`,
 tableBlock,
 closingBlock,
 `</section>`,
 ].join('');
}

// ── Helper: school-calendar hero (visual timeline of the Ticino school year) ──
// Powers the SEO landing at /vita-in-ticino/vacanze-scolastiche-ticino-2026/.
// All dates are the OFFICIAL DECS 2026-2027 figures, verified against the
// cantonal source (ti.ch/decs → Calendario_scolastico_2026_2027.pdf, May 2026):
//   • Primo giorno  lun 31 ago 2026   • Autunnali  sab 31 ott → dom 8 nov 2026
//   • Natale  gio 24 dic 2026 → mer 6 gen 2027   • Carnevale  sab 6 → dom 14 feb 2027
//   • Pasqua  ven 26 mar → dom 4 apr 2027   • Ascensione  gio 6 mag 2027 (+ ponte ven 7)
//   • Pentecoste  lun 17 mag 2027   • Corpus Domini  gio 27 mag 2027
//   • Immacolata  mar 8 dic 2026   • San Giuseppe  ven 19 mar 2027
//   • Ultimo giorno  mer 16 giu 2027
// Colours bind to the `var(--color-*)` semantic OKLCH tokens in index.css so the
// page renders correctly in both light and dark mode without inline hex.
type SchoolLocale = 'it' | 'en' | 'de' | 'fr';
type SchoolTone = 'accent' | 'success' | 'warning' | 'base';

interface SchoolEvent {
 readonly emoji: string;
 readonly tone: SchoolTone;
 readonly name: string;
 /** Localised, human-readable date span. */
 readonly span: string;
 /** Optional duration chip (empty string = no chip). */
 readonly dur: string;
}

interface SchoolCopy {
 readonly eyebrow: string;
 readonly lede: string;
 readonly tiles: ReadonlyArray<{ value: string; label: string; tone: SchoolTone }>;
 readonly advice: string;
 readonly timelineHeading: string;
 readonly events: ReadonlyArray<SchoolEvent>;
 readonly chipsHeading: string;
 readonly chips: ReadonlyArray<string>;
 readonly ctaLabel: string;
 readonly ctaHref: string;
 readonly sourceNote: string;
}

const SCHOOL_COPY: Record<SchoolLocale, SchoolCopy> = {
 it: {
 eyebrow: '📚 Calendario scolastico Ticino · 2026-2027',
 lede: "Tutte le date ufficiali <strong>DECS</strong> dell'anno scolastico <strong>2026-2027</strong> in un colpo d'occhio: primo giorno, vacanze, ponti e ultimo giorno di scuola in Canton Ticino.",
 tiles: [
 { value: '31 ago', label: 'Primo giorno · lun 2026', tone: 'accent' },
 { value: '16 giu', label: 'Ultimo giorno · mer 2027', tone: 'accent' },
 { value: '5', label: "Vacanze e ponti nell'anno", tone: 'success' },
 { value: '4', label: 'Festività cantonali (scuola chiusa)', tone: 'warning' },
 ],
 advice: "<strong>Genitori frontalieri, attenzione:</strong> le scuole italiane di confine (Como, Varese, Valtellina) seguono un calendario diverso. Incrocia le due date per trovare finestre di ferie comuni ed evitare buchi di custodia.",
 timelineHeading: "🗓️ L'anno scolastico, tappa per tappa",
 events: [
 { emoji: '🎒', tone: 'accent', name: 'Primo giorno di scuola', span: 'lunedì 31 agosto 2026', dur: '' },
 { emoji: '🍂', tone: 'success', name: 'Vacanze autunnali', span: 'sab 31 ott → dom 8 nov 2026', dur: '9 giorni' },
 { emoji: '🎄', tone: 'success', name: 'Vacanze di Natale', span: 'gio 24 dic 2026 → mer 6 gen 2027', dur: '2 settimane' },
 { emoji: '🎭', tone: 'success', name: 'Vacanze di Carnevale', span: 'sab 6 feb → dom 14 feb 2027', dur: '9 giorni' },
 { emoji: '🐣', tone: 'success', name: 'Vacanze di Pasqua', span: 'ven 26 mar → dom 4 apr 2027', dur: '10 giorni' },
 { emoji: '☁️', tone: 'warning', name: "Ponte dell'Ascensione", span: 'gio 6 → dom 9 mag 2027', dur: '4 giorni' },
 { emoji: '🏁', tone: 'accent', name: 'Ultimo giorno di scuola', span: 'mercoledì 16 giugno 2027', dur: '' },
 { emoji: '☀️', tone: 'success', name: 'Vacanze estive', span: 'da giovedì 17 giugno 2027', dur: '~11 settimane' },
 ],
 chipsHeading: '🇨🇭 Altri giorni di scuola chiusa',
 chips: [
 '🕯️ Immacolata · mar 8 dic 2026',
 '✝️ San Giuseppe · ven 19 mar 2027',
 '🕊️ Lunedì di Pentecoste · lun 17 mag 2027',
 '🌿 Corpus Domini · gio 27 mag 2027',
 ],
 ctaLabel: 'Calcola il tuo stipendio netto da frontaliere',
 ctaHref: '/calcola-stipendio/',
 sourceNote: 'Date ufficiali: <a class="s-OsohZU" href="https://www4.ti.ch/decs/cosa-facciamo/calendario-scolastico" rel="noopener" target="_blank">DECS — Calendario scolastico 2026/2027</a>. Fa sempre stato il documento ufficiale cantonale.',
 },
 en: {
 eyebrow: '📚 Ticino school calendar · 2026-2027',
 lede: 'Every official <strong>DECS</strong> date for the <strong>2026-2027</strong> school year at a glance: first day, holidays, long weekends and the last day of school in Canton Ticino.',
 tiles: [
 { value: '31 Aug', label: 'First day · Mon 2026', tone: 'accent' },
 { value: '16 Jun', label: 'Last day · Wed 2027', tone: 'accent' },
 { value: '5', label: 'Breaks & long weekends', tone: 'success' },
 { value: '4', label: 'Cantonal holidays (school closed)', tone: 'warning' },
 ],
 advice: '<strong>Cross-border parents, note:</strong> Italian border schools (Como, Varese, Valtellina) follow a different calendar. Cross-check both to find shared holiday windows and avoid childcare gaps.',
 timelineHeading: '🗓️ The school year, step by step',
 events: [
 { emoji: '🎒', tone: 'accent', name: 'First day of school', span: 'Monday 31 August 2026', dur: '' },
 { emoji: '🍂', tone: 'success', name: 'Autumn break', span: 'Sat 31 Oct → Sun 8 Nov 2026', dur: '9 days' },
 { emoji: '🎄', tone: 'success', name: 'Christmas holidays', span: 'Thu 24 Dec 2026 → Wed 6 Jan 2027', dur: '2 weeks' },
 { emoji: '🎭', tone: 'success', name: 'Carnival break', span: 'Sat 6 Feb → Sun 14 Feb 2027', dur: '9 days' },
 { emoji: '🐣', tone: 'success', name: 'Easter holidays', span: 'Fri 26 Mar → Sun 4 Apr 2027', dur: '10 days' },
 { emoji: '☁️', tone: 'warning', name: 'Ascension long weekend', span: 'Thu 6 → Sun 9 May 2027', dur: '4 days' },
 { emoji: '🏁', tone: 'accent', name: 'Last day of school', span: 'Wednesday 16 June 2027', dur: '' },
 { emoji: '☀️', tone: 'success', name: 'Summer holidays', span: 'from Thursday 17 June 2027', dur: '~11 weeks' },
 ],
 chipsHeading: '🇨🇭 Other days school is closed',
 chips: [
 '🕯️ Immaculate Conception · Tue 8 Dec 2026',
 '✝️ St Joseph · Fri 19 Mar 2027',
 '🕊️ Whit Monday · Mon 17 May 2027',
 '🌿 Corpus Christi · Thu 27 May 2027',
 ],
 ctaLabel: 'Calculate your cross-border net salary',
 ctaHref: '/en/calculate-salary/',
 sourceNote: 'Official dates: <a class="s-OsohZU" href="https://www4.ti.ch/decs/cosa-facciamo/calendario-scolastico" rel="noopener" target="_blank">DECS — School calendar 2026/2027</a>. The cantonal document always prevails.',
 },
 de: {
 eyebrow: '📚 Schulkalender Tessin · 2026-2027',
 lede: 'Alle offiziellen <strong>DECS</strong>-Daten des Schuljahrs <strong>2026-2027</strong> auf einen Blick: erster Tag, Ferien, Brückentage und letzter Schultag im Kanton Tessin.',
 tiles: [
 { value: '31. Aug', label: 'Erster Tag · Mo 2026', tone: 'accent' },
 { value: '16. Juni', label: 'Letzter Tag · Mi 2027', tone: 'accent' },
 { value: '5', label: 'Ferien & Brücken im Jahr', tone: 'success' },
 { value: '4', label: 'Kantonale Feiertage (schulfrei)', tone: 'warning' },
 ],
 advice: '<strong>Grenzgänger-Eltern, Achtung:</strong> Italienische Grenzschulen (Como, Varese, Valtellina) folgen einem anderen Kalender. Gleichen Sie beide ab, um gemeinsame Ferienfenster zu finden und Betreuungslücken zu vermeiden.',
 timelineHeading: '🗓️ Das Schuljahr, Schritt für Schritt',
 events: [
 { emoji: '🎒', tone: 'accent', name: 'Erster Schultag', span: 'Montag 31. August 2026', dur: '' },
 { emoji: '🍂', tone: 'success', name: 'Herbstferien', span: 'Sa 31. Okt → So 8. Nov 2026', dur: '9 Tage' },
 { emoji: '🎄', tone: 'success', name: 'Weihnachtsferien', span: 'Do 24. Dez 2026 → Mi 6. Jan 2027', dur: '2 Wochen' },
 { emoji: '🎭', tone: 'success', name: 'Fasnachtsferien', span: 'Sa 6. Feb → So 14. Feb 2027', dur: '9 Tage' },
 { emoji: '🐣', tone: 'success', name: 'Osterferien', span: 'Fr 26. März → So 4. Apr 2027', dur: '10 Tage' },
 { emoji: '☁️', tone: 'warning', name: 'Auffahrtsbrücke', span: 'Do 6. → So 9. Mai 2027', dur: '4 Tage' },
 { emoji: '🏁', tone: 'accent', name: 'Letzter Schultag', span: 'Mittwoch 16. Juni 2027', dur: '' },
 { emoji: '☀️', tone: 'success', name: 'Sommerferien', span: 'ab Donnerstag 17. Juni 2027', dur: '~11 Wochen' },
 ],
 chipsHeading: '🇨🇭 Weitere schulfreie Tage',
 chips: [
 '🕯️ Mariä Empfängnis · Di 8. Dez 2026',
 '✝️ Josephstag · Fr 19. März 2027',
 '🕊️ Pfingstmontag · Mo 17. Mai 2027',
 '🌿 Fronleichnam · Do 27. Mai 2027',
 ],
 ctaLabel: 'Grenzgänger-Nettolohn berechnen',
 ctaHref: '/de/gehalt-berechnen/',
 sourceNote: 'Offizielle Daten: <a class="s-OsohZU" href="https://www4.ti.ch/decs/cosa-facciamo/calendario-scolastico" rel="noopener" target="_blank">DECS — Schulkalender 2026/2027</a>. Massgebend ist stets das kantonale Dokument.',
 },
 fr: {
 eyebrow: '📚 Calendrier scolaire Tessin · 2026-2027',
 lede: "Toutes les dates officielles <strong>DECS</strong> de l'année scolaire <strong>2026-2027</strong> en un coup d'œil : premier jour, vacances, ponts et dernier jour d'école au Tessin.",
 tiles: [
 { value: '31 août', label: 'Premier jour · lun 2026', tone: 'accent' },
 { value: '16 juin', label: 'Dernier jour · mer 2027', tone: 'accent' },
 { value: '5', label: "Vacances & ponts dans l'année", tone: 'success' },
 { value: '4', label: 'Fêtes cantonales (école fermée)', tone: 'warning' },
 ],
 advice: "<strong>Parents frontaliers, attention :</strong> les écoles italiennes frontalières (Côme, Varèse, Valteline) suivent un calendrier différent. Croisez les deux pour trouver des fenêtres de vacances communes et éviter les trous de garde.",
 timelineHeading: "🗓️ L'année scolaire, étape par étape",
 events: [
 { emoji: '🎒', tone: 'accent', name: "Premier jour d'école", span: 'lundi 31 août 2026', dur: '' },
 { emoji: '🍂', tone: 'success', name: "Vacances d'automne", span: 'sam 31 oct → dim 8 nov 2026', dur: '9 jours' },
 { emoji: '🎄', tone: 'success', name: 'Vacances de Noël', span: 'jeu 24 déc 2026 → mer 6 jan 2027', dur: '2 semaines' },
 { emoji: '🎭', tone: 'success', name: 'Vacances de Carnaval', span: 'sam 6 fév → dim 14 fév 2027', dur: '9 jours' },
 { emoji: '🐣', tone: 'success', name: 'Vacances de Pâques', span: 'ven 26 mars → dim 4 avr 2027', dur: '10 jours' },
 { emoji: '☁️', tone: 'warning', name: "Pont de l'Ascension", span: 'jeu 6 → dim 9 mai 2027', dur: '4 jours' },
 { emoji: '🏁', tone: 'accent', name: "Dernier jour d'école", span: 'mercredi 16 juin 2027', dur: '' },
 { emoji: '☀️', tone: 'success', name: "Vacances d'été", span: 'dès jeudi 17 juin 2027', dur: '~11 semaines' },
 ],
 chipsHeading: '🇨🇭 Autres jours de fermeture',
 chips: [
 '🕯️ Immaculée Conception · mar 8 déc 2026',
 '✝️ Saint-Joseph · ven 19 mars 2027',
 '🕊️ Lundi de Pentecôte · lun 17 mai 2027',
 '🌿 Fête-Dieu · jeu 27 mai 2027',
 ],
 ctaLabel: 'Calculez votre salaire net frontalier',
 ctaHref: '/fr/calculer-salaire/',
 sourceNote: "Dates officielles : <a class=\"s-OsohZU\" href=\"https://www4.ti.ch/decs/cosa-facciamo/calendario-scolastico\" rel=\"noopener\" target=\"_blank\">DECS — Calendrier scolaire 2026/2027</a>. Le document cantonal fait toujours foi.",
 },
};

function buildSchoolCalendarHero(locale: SchoolLocale): string {
 const copy = SCHOOL_COPY[locale];
 const toneBg: Record<SchoolTone, string> = {
 accent: 'background:var(--color-accent-subtle);border:1px solid var(--color-accent-border)',
 success: 'background:var(--color-success-subtle);border:1px solid var(--color-success-border)',
 warning: 'background:var(--color-warning-subtle);border:1px solid var(--color-warning-border)',
 base: 'background:var(--color-surface);border:1px solid var(--color-edge)',
 };

 // (1) Headline panel — warm section-vita identity, generous lede.
 const panelStyle = 'padding:clamp(1.4rem,4vw,2.1rem);border-radius:20px;background:var(--color-warning-subtle);border:1px solid var(--color-warning-border);margin:0 0 1.4rem';
 const eyebrowStyle = 'margin:0 0 .8rem;font-size:11px;font-weight:700;letter-spacing:.13em;text-transform:uppercase;color:var(--color-section-vita)';
 const leadStyle = 'margin:0;font-size:clamp(1.05rem,2.5vw,1.5rem);line-height:1.45;color:var(--color-heading);font-weight:500;max-width:48ch;letter-spacing:-.005em';
 const headlinePanel = `<div style="${panelStyle}"><p style="${eyebrowStyle}">${copy.eyebrow}</p><p style="${leadStyle}">${copy.lede}</p></div>`;

 // (2) Stat-tile grid — CLAUDE.md rule #17 slot 3.
 const tileGridStyle = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin:0 0 1.2rem';
 const tileBaseStyle = 'padding:15px 17px;border-radius:14px;color:var(--color-heading)';
 const tileValueStyle = 'font-size:clamp(1.4rem,4vw,1.75rem);font-weight:700;line-height:1.1;color:var(--color-heading);font-variant-numeric:tabular-nums;letter-spacing:-.01em';
 const tileLabelStyle = 'margin-top:6px;font-size:12px;font-weight:600;color:var(--color-body);line-height:1.35';
 const tileGrid = `<div style="${tileGridStyle}">${copy.tiles
 .map((t) => `<div style="${tileBaseStyle};${toneBg[t.tone]}"><div style="${tileValueStyle}">${t.value}</div><div style="${tileLabelStyle}">${t.label}</div></div>`)
 .join('')}</div>`;

 // (3) Advice banner — CLAUDE.md rule #17 slot 4.
 const adviceStyle = 'margin:0 0 1.2rem;padding:13px 15px;border-radius:14px;background:var(--color-accent-subtle);border:1px solid var(--color-accent-border);color:var(--color-heading);line-height:1.55;font-size:.9375rem';
 const adviceBlock = `<aside style="${adviceStyle}">${copy.advice}</aside>`;

 // (4) Primary CTA — pill, above the fold on mobile.
 const ctaStyle = 'display:inline-flex;align-items:center;gap:8px;padding:12px 22px;border-radius:999px;background:var(--color-accent);color:var(--color-on-accent);text-decoration:none;font-weight:600;font-size:.9375rem;letter-spacing:.01em';
 const ctaBlock = `<p style="margin:0 0 2rem"><a href="${copy.ctaHref}" style="${ctaStyle}">${copy.ctaLabel} <span aria-hidden="true">→</span></a></p>`;

 // (5) Visual timeline — one colour-coded card per period.
 const timelineHeadingStyle = 'margin:0 0 1rem;font-size:clamp(1.05rem,2.4vw,1.25rem);font-weight:700;color:var(--color-heading);letter-spacing:-.01em';
 const listStyle = 'list-style:none;padding:0;margin:0 0 1.75rem';
 const itemBase = 'display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:.85rem;padding:.8rem 1rem;border-radius:14px;margin-bottom:.55rem';
 const emojiStyle = 'font-size:1.5rem;line-height:1;width:1.9rem;text-align:center';
 const nameStyle = 'font-weight:700;color:var(--color-heading);font-size:.95rem;line-height:1.3';
 const spanStyle = 'margin-top:2px;color:var(--color-body);font-size:.85rem;line-height:1.4;font-variant-numeric:tabular-nums';
 const chipStyle = 'flex-shrink:0;justify-self:end;font-size:.72rem;font-weight:700;padding:.25rem .55rem;border-radius:999px;background:var(--color-surface);border:1px solid var(--color-edge);color:var(--color-subtle);white-space:nowrap;font-variant-numeric:tabular-nums';
 const items = copy.events
 .map((e) => {
 const durChip = e.dur ? `<span style="${chipStyle}">${e.dur}</span>` : '<span></span>';
 return `<li style="${itemBase};${toneBg[e.tone]}"><span aria-hidden="true" style="${emojiStyle}">${e.emoji}</span><div style="min-width:0"><div style="${nameStyle}">${e.name}</div><div style="${spanStyle}">${e.span}</div></div>${durChip}</li>`;
 })
 .join('');
 const timelineBlock = `<h2 style="${timelineHeadingStyle}">${copy.timelineHeading}</h2><ul style="${listStyle}">${items}</ul>`;

 // (6) Single-day cantonal closures — compact pill row.
 const chipsHeadingStyle = 'margin:0 0 .8rem;font-size:1rem;font-weight:700;color:var(--color-heading)';
 const chipsWrapStyle = 'display:flex;flex-wrap:wrap;gap:.5rem;margin:0 0 1.5rem;padding:0;list-style:none';
 const pillStyle = 'display:inline-flex;align-items:center;gap:.35rem;padding:.4rem .7rem;border-radius:999px;background:var(--color-surface);border:1px solid var(--color-edge);color:var(--color-body);font-size:.8rem;font-weight:600;line-height:1.3;font-variant-numeric:tabular-nums';
 const chipsBlock = `<h3 style="${chipsHeadingStyle}">${copy.chipsHeading}</h3><ul style="${chipsWrapStyle}">${copy.chips
 .map((c) => `<li style="${pillStyle}">${c}</li>`)
 .join('')}</ul>`;

 // (7) Source note — quiet footer, official DECS provenance.
 const sourceStyle = 'margin:0;padding:.9rem 1.1rem;border-radius:14px;background:var(--color-surface-alt);font-size:.85rem;color:var(--color-subtle);line-height:1.55';
 const sourceBlock = `<p style="${sourceStyle}">${copy.sourceNote}</p>`;

 return [
 `<section aria-label="${copy.eyebrow}" style="margin:0 0 1.5rem">`,
 headlinePanel,
 tileGrid,
 adviceBlock,
 ctaBlock,
 timelineBlock,
 chipsBlock,
 sourceBlock,
 `</section>`,
 ].join('');
}

export const SECTION_EDITORIAL: SectionEditorialMap = currentPensionContent({
 '/petizione-dosso-stabio': {
  it: [
   '<h2 class="s-o3IET6">Code al Gaggiolo: le segnalazioni</h2>',
   'La redazione sta raccogliendo segnalazioni di lavoratori frontalieri che attraversano il valico di Gaggiolo verso Stabio: dopo il dosso installato subito oltre la dogana, il tempo di percorrenza sarebbe aumentato di oltre 10 minuti rispetto ai tempi abituali. Le code, secondo queste osservazioni locali, iniziano già intorno alle 05:00 nei giorni feriali e si ripresentano anche nei festivi. Sono indicazioni da verificare con una rilevazione ufficiale, non una misura certificata.',
   '<h2 class="s-o3IET6">Un flusso intenso già prima dell’alba</h2>',
   'Il conteggio ufficiale OASI 2025 della stazione N24 Stabio-Gaggiolo registra 1.083 veicoli l’ora tra le 05:00 e le 06:00 nei giorni feriali. Il totale giornaliero medio è di 18.991 veicoli nei feriali, 15.836 il sabato e 12.489 la domenica: numeri che spiegano perché anche una variazione minima della capacità possa propagarsi rapidamente nella coda, senza dimostrare da soli che il dosso ne sia la causa.',
   '<h2 class="s-o3IET6">La richiesta: dati, proporzione e sicurezza</h2>',
   'Chiediamo che siano pubblicati la motivazione tecnica, la data di posa e i limiti di velocità collegati al dosso. Servono tempi di percorrenza e lunghezze delle code misurati prima e dopo l’intervento, in fasce orarie e giorni comparabili. Se l’impatto risultasse sproporzionato, chiediamo di rimuovere o abbassare il dosso solo dopo aver verificato una soluzione alternativa che mantenga la sicurezza stradale per residenti, frontalieri e utenti del valico.',
   '<p class="s-tTvoK-">Leggi le <a class="s-OsohZU" href="/articoli-frontaliere/dosso-dogana-stabio-gaggiolo-traffico-frontalieri/">segnalazioni e il contesto completo</a>, consulta lo <a class="s-OsohZU" href="/guida-frontaliere/tempi-attesa-dogana/gaggiolo/">storico dei tempi al Gaggiolo</a> e <a class="s-OsohZU" href="/petizione-dosso-stabio/">firma la petizione</a>.</p>',
   '<p class="s-tTvoK-">Fonti: <a class="s-OsohZU" href="https://www.oasi.ti.ch/web/rest/trafficcounts/sheet/051.pdf" rel="noopener">Osservatorio Ambientale della Svizzera Italiana, conteggio N24</a>; <a class="s-OsohZU" href="https://www.cdt.ch/news/la-corsia-che-rendera-via-gaggiolo-piu-scorrevole-395441" rel="noopener">Corriere del Ticino, via Gaggiolo</a>; <a class="s-OsohZU" href="https://www.stabio.ch/fileadmin/user_upload/Documenti/CC/Interpellanze/2024/Risposta_a_interpellanza_GUS_e_I_Verdi_-__Criticita_del_progetto_di_potenziamento_dell_autostrada_N2_Lugano_e_Mendrisio__PoLuMe__-_Quater.pdf" rel="noopener">Comune di Stabio, risposta su mobilità e sicurezza</a>.</p>',
  ],
  en: [
   '<h2 class="s-o3IET6">Queues at Gaggiolo: the reports</h2>',
   'Our newsroom is collecting reports from cross-border workers travelling through Gaggiolo towards Stabio: after the speed bump installed just beyond customs, travel time is reportedly more than 10 minutes longer than usual. According to these local observations, queues start around 05:00 on weekdays and also return on holidays. They need to be checked with an official survey; they are not certified measurements.',
   '<h2 class="s-o3IET6">A heavy flow before sunrise</h2>',
   'The official 2025 OASI count at station N24 Stabio-Gaggiolo records 1,083 vehicles per hour between 05:00 and 06:00 on weekdays. The daily total is 18,991 vehicles on weekdays, 15,836 on Saturday and 12,489 on Sunday: figures that explain why a small capacity change can quickly spread into a queue, without proving that the speed bump caused it.',
   '<h2 class="s-o3IET6">The request: data, proportion and safety</h2>',
   'We ask for the technical reason, installation date and speed limits linked to the bump to be published. Travel times and queue lengths should be measured before and after the intervention, across comparable hours and days. If the impact proves disproportionate, we ask for removal or lowering only after checking an alternative that preserves road safety for residents, workers and crossing users.',
   '<p class="s-tTvoK-">Read the <a class="s-OsohZU" href="/en/cross-border-articles/stabio-gaggiolo-customs-speed-bump-traffic-cross-border-workers/">full report and context</a>, consult the <a class="s-OsohZU" href="/en/cross-border-guide/border-waiting-times/gaggiolo/">Gaggiolo wait history</a> and <a class="s-OsohZU" href="/en/stabio-speed-bump-petition/">sign the petition</a>.</p>',
   '<p class="s-tTvoK-">Sources: <a class="s-OsohZU" href="https://www.oasi.ti.ch/web/rest/trafficcounts/sheet/051.pdf" rel="noopener">OASI, N24 traffic count</a>; <a class="s-OsohZU" href="https://www.cdt.ch/news/la-corsia-che-rendera-via-gaggiolo-piu-scorrevole-395441" rel="noopener">Corriere del Ticino, via Gaggiolo</a>; <a class="s-OsohZU" href="https://www.stabio.ch/fileadmin/user_upload/Documenti/CC/Interpellanze/2024/Risposta_a_interpellanza_GUS_e_I_Verdi_-__Criticita_del_progetto_di_potenziamento_dell_autostrada_N2_Lugano_e_Mendrisio__PoLuMe__-_Quater.pdf" rel="noopener">Municipality of Stabio, mobility and safety response</a>.</p>',
  ],
  de: [
   '<h2 class="s-o3IET6">Staus am Gaggiolo: die Meldungen</h2>',
   'Unsere Redaktion sammelt Meldungen von Grenzgängern, die über Gaggiolo nach Stabio fahren: Nach der unmittelbar hinter dem Zoll installierten Verkehrsschwelle soll die Fahrzeit mehr als 10 Minuten länger sein als üblich. Nach diesen lokalen Beobachtungen beginnen die Staus werktags gegen 05:00 Uhr und treten auch an Feiertagen auf. Sie müssen mit einer offiziellen Erhebung überprüft werden und sind keine zertifizierten Messungen.',
   '<h2 class="s-o3IET6">Starker Verkehrsfluss vor Sonnenaufgang</h2>',
   'Die offizielle OASI-Zählung 2025 an der Messstelle N24 Stabio-Gaggiolo erfasst werktags zwischen 05:00 und 06:00 Uhr 1.083 Fahrzeuge pro Stunde. Insgesamt sind es 18.991 Fahrzeuge pro Werktag, 15.836 am Samstag und 12.489 am Sonntag: Diese Zahlen erklären, warum eine kleine Kapazitätsänderung schnell eine Warteschlange auslösen kann, beweisen aber nicht, dass die Schwelle die Ursache ist.',
   '<h2 class="s-o3IET6">Die Forderung: Daten, Verhältnismässigkeit und Sicherheit</h2>',
   'Wir fordern die Veröffentlichung des technischen Grundes, des Einbaudatums und der mit der Schwelle verbundenen Geschwindigkeitsbegrenzungen. Fahrzeiten und Staulängen sollen vor und nach dem Eingriff an vergleichbaren Tagen und zu vergleichbaren Zeiten gemessen werden. Falls die Wirkung unverhältnismässig ist, fordern wir die Entfernung oder Absenkung erst nach Prüfung einer Alternative, die die Verkehrssicherheit gewährleistet.',
   '<p class="s-tTvoK-">Lies den <a class="s-OsohZU" href="/de/grenzgaenger-artikel/verkehrsschwelle-stabio-gaggiolo-stau-grenzgaenger/">vollständigen Bericht</a>, sieh die <a class="s-OsohZU" href="/de/grenzgaenger-ratgeber/wartezeiten-grenze/gaggiolo/">Wartehistorie Gaggiolo</a> an und <a class="s-OsohZU" href="/de/petition-geschwindigkeitsrampe-stabio/">unterschreibe die Petition</a>.</p>',
   '<p class="s-tTvoK-">Quellen: <a class="s-OsohZU" href="https://www.oasi.ti.ch/web/rest/trafficcounts/sheet/051.pdf" rel="noopener">OASI, Verkehrszählung N24</a>; <a class="s-OsohZU" href="https://www.cdt.ch/news/la-corsia-che-rendera-via-gaggiolo-piu-scorrevole-395441" rel="noopener">Corriere del Ticino, Via Gaggiolo</a>; <a class="s-OsohZU" href="https://www.stabio.ch/fileadmin/user_upload/Documenti/CC/Interpellanze/2024/Risposta_a_interpellanza_GUS_e_I_Verdi_-__Criticita_del_progetto_di_potenziamento_dell_autostrada_N2_Lugano_e_Mendrisio__PoLuMe__-_Quater.pdf" rel="noopener">Gemeinde Stabio, Antwort zu Mobilität und Sicherheit</a>.</p>',
  ],
  fr: [
   '<h2 class="s-o3IET6">Files à Gaggiolo : les signalements</h2>',
   'Notre rédaction recueille les signalements de travailleurs frontaliers qui passent par Gaggiolo vers Stabio : après le ralentisseur installé juste après la douane, le temps de trajet serait supérieur de plus de 10 minutes au temps habituel. Selon ces observations locales, les files commencent vers 05:00 en semaine et reviennent aussi les jours fériés. Elles doivent être vérifiées par un relevé officiel et ne constituent pas des mesures certifiées.',
   '<h2 class="s-o3IET6">Un flux important avant l’aube</h2>',
   'Le comptage officiel OASI 2025 de la station N24 Stabio-Gaggiolo enregistre 1 083 véhicules par heure entre 05:00 et 06:00 en semaine. Le total quotidien atteint 18 991 véhicules en semaine, 15 836 le samedi et 12 489 le dimanche : des volumes qui expliquent qu’une petite variation de capacité puisse rapidement se propager dans une file, sans prouver que le ralentisseur en soit la cause.',
   '<h2 class="s-o3IET6">La demande : données, proportion et sécurité</h2>',
   'Nous demandons la publication de la raison technique, de la date de pose et des limitations de vitesse liées au ralentisseur. Les temps de trajet et la longueur des files doivent être mesurés avant et après l’intervention, à des heures et des jours comparables. Si l’impact s’avère disproportionné, nous demandons le retrait ou l’abaissement uniquement après vérification d’une solution alternative garantissant la sécurité routière.',
   '<p class="s-tTvoK-">Lisez le <a class="s-OsohZU" href="/fr/articles-frontalier/ralentisseur-stabio-gaggiolo-files-frontaliers/">rapport complet</a>, consultez l’<a class="s-OsohZU" href="/fr/guide-frontalier/temps-attente-douane/gaggiolo/">historique d’attente à Gaggiolo</a> et <a class="s-OsohZU" href="/fr/petition-dos-d-ane-stabio/">signez la pétition</a>.</p>',
   '<p class="s-tTvoK-">Sources : <a class="s-OsohZU" href="https://www.oasi.ti.ch/web/rest/trafficcounts/sheet/051.pdf" rel="noopener">OASI, comptage N24</a> ; <a class="s-OsohZU" href="https://www.cdt.ch/news/la-corsia-che-rendera-via-gaggiolo-piu-scorrevole-395441" rel="noopener">Corriere del Ticino, via Gaggiolo</a> ; <a class="s-OsohZU" href="https://www.stabio.ch/fileadmin/user_upload/Documenti/CC/Interpellanze/2024/Risposta_a_interpellanza_GUS_e_I_Verdi_-__Criticita_del_progetto_di_potenziamento_dell_autostrada_N2_Lugano_e_Mendrisio__PoLuMe__-_Quater.pdf" rel="noopener">Commune de Stabio, réponse sur mobilité et sécurité</a>.</p>',
  ],
 },
 // ───── Calculator ─────────────────────────────────────────────
 '/calcola-stipendio/simula-busta-paga': {
 it: [
 'Il simulatore di busta paga ricostruisce voce per voce lo stipendio netto del frontaliere partendo dal lordo annuo in franchi svizzeri. Le deduzioni sociali obbligatorie — AVS/AI/IPG al 5,3 %, assicurazione contro la disoccupazione AC all\'1,1 %, infortuni non professionali LAA e indennità giornaliera di malattia IJM — vengono sottratte prima del calcolo dell\'imposta alla fonte cantonale, seguendo esattamente la sequenza di una busta paga reale svizzera.',
 'L\'imposta alla fonte viene calcolata con le tabelle in vigore del Canton Ticino. Per i vecchi frontalieri la A vale per chi è solo, la B per chi è sposato e ha un solo reddito in famiglia, la C per gli sposati con due redditi, la H per i genitori soli. Per i nuovi frontalieri le tabelle corrispondenti sono R, S, T e U. Il risultato viene convertito in euro al tasso di cambio selezionato per quantificare il potere d\'acquisto reale in Italia.',
 'Dopo la simulazione è possibile confrontare il netto ottenuto con i costi effettivi della vita da frontaliere: trasporto quotidiano attraverso il confine, premio della cassa malati LAMal, pranzi in zona lavorativa, parcheggio presso i valichi e assicurazione auto con targhe svizzere. Questo confronto permette di stimare il risparmio mensile effettivo rispetto a un impiego equivalente in Italia.',
 'Una busta paga svizzera (Lohnabrechnung) riporta voci che i lavoratori italiani possono trovare poco familiari: AVS/AI/IPG al 5,3 % copre previdenza vecchiaia, invalidità e indennità per perdita di guadagno; AC all\'1,1 % è l\'assicurazione contro la disoccupazione; LAA copre gli infortuni non professionali; IJM fornisce le indennità giornaliere di malattia; e il LPP è il contributo pensionistico obbligatorio del secondo pilastro, che varia per fascia d\'età dal 7 % (25–34 anni) fino al 18 % (55–64 anni).',
 'Comprendere la differenza tra lordo e netto in Svizzera rispetto all\'Italia è fondamentale per una corretta pianificazione finanziaria. In Svizzera le deduzioni sociali totalizzano il 12–16 % del lordo a seconda dell\'età, mentre in Italia i contributi INPS raggiungono il 9,19 % per i dipendenti, con aliquote IRPEF più elevate. Il sistema svizzero accumula più capitale previdenziale tramite il LPP obbligatorio: uno stipendio netto inferiore costruisce in realtà più risparmio pensionistico di un ruolo equivalente in Italia.',
 ],
 en: [
 'The payslip simulator reconstructs your net salary step by step starting from the gross annual amount in Swiss francs: AVS/AI/IPG (5.3%), unemployment insurance (1.1%), non-occupational accident insurance, and daily sickness benefits are deducted before calculating the withholding tax.',
 'Withholding tax is computed with the Canton Ticino tables in force: A, B, C and H for old cross-border workers, R, S, T and U for new ones. The table depends on marital status, the spouse\'s income and children. The result is then converted to euros at the selected exchange rate to show real purchasing power in Italy.',
 'After the simulation you can compare the net result against actual cross-border living costs: transport, health insurance if you choose LAMal, lunches, parking and car insurance. This gives you a realistic estimate of monthly savings.',
 'A Swiss payslip (Lohnabrechnung) typically lists several deductions that Italian workers may find unfamiliar: AVS/AI/APG at 5.3% covers old-age, disability, and maternity insurance; AC at 1.1% is unemployment insurance; NBU covers non-occupational accident insurance; KTG provides daily sickness benefits; and LPP is the mandatory occupational pension contribution that varies by age bracket (7% at age 25–34 rising to 18% at age 55–64).',
 'Understanding the difference between gross and net salary in Switzerland versus Italy is crucial for accurate financial planning. In Switzerland, social deductions total roughly 12–16% of gross pay depending on age, while in Italy INPS contributions reach 9.19% for employees plus higher IRPEF rates. The Swiss system front-loads pension savings via mandatory LPP, meaning a lower net salary actually builds more retirement capital than an equivalent Italian role — a factor often overlooked during salary negotiations.',
 ],
 de: [
 'Der Lohnabrechnungssimulator berechnet Ihr Nettogehalt Schritt für Schritt ab dem Bruttojahresbetrag in Schweizer Franken: AHV/IV/EO (5,3 %), Arbeitslosenversicherung (1,1 %), Nichtberufsunfallversicherung und Krankentaggeld werden vor der Quellensteuer abgezogen.',
 'Die Quellensteuer wird mit den geltenden Tessiner Tarifen berechnet: A, B, C und H für alte Grenzgänger, R, S, T und U für neue. Der Tarif hängt von Zivilstand, Einkommen des Ehepartners und Kindern ab. Das Ergebnis wird zum gewählten Wechselkurs in Euro umgerechnet, um die reale Kaufkraft in Italien zu zeigen.',
 'Nach der Simulation können Sie das Nettoergebnis mit den tatsächlichen Grenzgänger-Lebenshaltungskosten vergleichen: Arbeitsweg, Krankenkasse bei Versicherung nach KVG, Mittagessen, Parkplatz und Autoversicherung.',
 'Eine Schweizer Lohnabrechnung listet typischerweise mehrere Abzüge auf, die italienischen Arbeitnehmern unbekannt sein können: AHV/IV/EO mit 5,3 % deckt Alters-, Invaliditäts- und Mutterschaftsversicherung; ALV mit 1,1 % ist die Arbeitslosenversicherung; NBU die Nichtberufsunfallversicherung; KTG das Krankentaggeld; und BVG der obligatorische Pensionskassenbeitrag, der je nach Alter variiert (7 % bei 25–34 Jahren bis 18 % bei 55–64 Jahren).',
 'Das Verständnis des Unterschieds zwischen Brutto- und Nettogehalt in der Schweiz versus Italien ist entscheidend für die Finanzplanung. In der Schweiz betragen die Sozialabzüge je nach Alter insgesamt 12–16 % des Bruttogehalts, während in Italien die INPS-Beiträge 9,19 % für Arbeitnehmer plus höhere IRPEF-Sätze erreichen. Das Schweizer System baut über die obligatorische BVG mehr Vorsorgekapital auf als eine gleichwertige italienische Stelle — ein bei Gehaltsverhandlungen oft übersehener Faktor.',
 ],
 fr: [
 'Le simulateur de fiche de paie reconstitue votre salaire net étape par étape à partir du brut annuel en francs suisses : AVS/AI/APG (5,3 %), assurance chômage (1,1 %), assurance accidents non professionnels et indemnités journalières de maladie sont déduits avant le calcul de l\'impôt à la source.',
 'L\'impôt à la source est calculé avec les barèmes en vigueur du canton du Tessin : A, B, C et H pour les anciens frontaliers, R, S, T et U pour les nouveaux. Le barème dépend de l\'état civil, du revenu du conjoint et des enfants. Le résultat est converti en euros au taux de change sélectionné pour montrer le pouvoir d\'achat réel en Italie.',
 'Après la simulation, vous pouvez comparer le résultat net aux coûts réels de la vie transfrontalière : transport, caisse maladie si vous choisissez la LAMal, repas, parking et assurance auto.',
 'Une fiche de paie suisse (Lohnabrechnung) liste typiquement plusieurs déductions peu familières aux travailleurs italiens : AVS/AI/APG à 5,3 % couvre l\'assurance vieillesse, invalidité et maternité ; AC à 1,1 % est l\'assurance chômage ; AANP couvre les accidents non professionnels ; IJM fournit les indemnités journalières maladie ; et la LPP est la cotisation de prévoyance obligatoire qui varie selon l\'âge (7 % de 25 à 34 ans jusqu\'à 18 % de 55 à 64 ans).',
 'Comprendre la différence entre salaire brut et net en Suisse versus en Italie est crucial pour une planification financière précise. En Suisse, les déductions sociales totalisent environ 12–16 % du brut selon l\'âge, tandis qu\'en Italie les cotisations INPS atteignent 9,19 % pour les salariés plus des taux IRPEF plus élevés. Le système suisse accumule davantage de capital retraite via la LPP obligatoire, ce qui signifie qu\'un salaire net inférieur construit en réalité plus de prévoyance — un facteur souvent négligé lors des négociations salariales.',
 ],
 },
 '/calcola-stipendio/cosa-cambia-se': {
 en: [
 'The "What If" simulator lets you change one parameter at a time — marital status, distance from the border, number of children, work percentage, canton — and instantly see the impact on monthly and annual net salary, so you can evaluate real decisions before making them.',
 'Each scenario is calculated with the same rules as the main simulator: Swiss social deductions, cantonal withholding tax, and CHF-EUR conversion. Differences are highlighted visually for quick comparison.',
 'This tool is particularly useful when evaluating a change of residence, a marriage, the birth of a child, or a switch to part-time work: all situations that significantly modify a cross-border worker\'s taxation.',
 ],
 de: [
 'Der Was-wäre-wenn-Simulator ermöglicht es Ihnen, einen Parameter nach dem anderen zu ändern — Familienstand, Entfernung zur Grenze, Kinderzahl, Arbeitspensum, Kanton — und sofort die Auswirkung auf das monatliche und jährliche Nettogehalt zu sehen.',
 'Jedes Szenario wird mit denselben Regeln wie der Hauptsimulator berechnet: Schweizer Sozialabzüge, kantonale Quellensteuer und CHF-EUR-Umrechnung. Die Unterschiede werden visuell hervorgehoben.',
 'Dieses Tool ist besonders nützlich bei der Planung eines Wohnsitzwechsels, einer Heirat, der Geburt eines Kindes oder dem Wechsel in Teilzeit — alles Situationen, die die Besteuerung des Grenzgängers erheblich verändern.',
 ],
 fr: [
 'Le simulateur « Et si » permet de modifier un paramètre à la fois — état civil, distance de la frontière, nombre d\'enfants, taux d\'activité, canton — et de voir immédiatement l\'impact sur le salaire net mensuel et annuel.',
 'Chaque scénario est calculé avec les mêmes règles que le simulateur principal : déductions sociales suisses, impôt à la source cantonal et conversion CHF-EUR. Les différences sont mises en évidence visuellement.',
 'Cet outil est particulièrement utile pour évaluer un changement de résidence, un mariage, une naissance ou un passage à temps partiel : toutes des situations qui modifient significativement la fiscalité du frontalier.',
 ],
 },
 '/calcola-stipendio/confronta-stipendi': {
 en: [
 'The salary comparator compares net pay for the same role in Ticino (CHF) and in Lombardy/Piedmont (EUR), factoring in taxation, social contributions, and cost of living in both countries.',
 'Reference data comes from real salary statistics by sector and experience level, integrated with the tax and contribution rates in force in Switzerland and Italy for 2026.',
 'The comparison includes indirect costs typical of cross-border workers (transport, health insurance, currency exchange) to give a complete picture of the net economic advantage of working in Switzerland versus an equivalent position in Italy.',
 ],
 de: [
 'Der Gehaltsvergleicher vergleicht das Nettogehalt für die gleiche Stelle im Tessin (CHF) und in der Lombardei/Piemont (EUR) unter Berücksichtigung von Besteuerung, Sozialabgaben und Lebenshaltungskosten in beiden Ländern.',
 'Die Referenzdaten stammen aus realen Gehaltsstatistiken nach Branche und Erfahrungsstufe, integriert mit den 2026 geltenden Steuer- und Beitragssätzen in der Schweiz und Italien.',
 'Der Vergleich umfasst indirekte Grenzgänger-Kosten (Transport, Krankenversicherung, Währungsumtausch) für ein vollständiges Bild des wirtschaftlichen Nettovorteils der Arbeit in der Schweiz.',
 ],
 fr: [
 'Le comparateur de salaires compare la rémunération nette pour le même poste au Tessin (CHF) et en Lombardie/Piémont (EUR), en tenant compte de la fiscalité, des cotisations sociales et du coût de la vie dans les deux pays.',
 'Les données de référence proviennent de statistiques salariales réelles par secteur et niveau d\'expérience, intégrées avec les taux fiscaux et de cotisation en vigueur en Suisse et en Italie pour 2026.',
 'La comparaison inclut les coûts indirects typiques des frontaliers (transport, assurance maladie, change de devises) pour un tableau complet de l\'avantage économique net de travailler en Suisse.',
 ],
 },
 '/calcola-stipendio/quiz-stipendio': {
 en: [
 'The salary quiz tests your knowledge of the tax and contribution rules that determine a cross-border worker\'s net pay: social deductions, withholding tax, franchise, and the 2020 Agreement, applied since 2024.',
 'Each question includes a detailed explanation of the underlying mechanism, making the quiz both an assessment and a learning tool for anyone new to cross-border work.',
 ],
 de: [
 'Das Gehaltsquiz testet Ihr Wissen über die Steuer- und Beitragsregeln, die das Nettogehalt eines Grenzgängers bestimmen: Sozialabzüge, Quellensteuer, Franchise und das seit 2024 angewendete Abkommen von 2020.',
 'Jede Frage enthält eine ausführliche Erklärung des zugrunde liegenden Mechanismus, sodass das Quiz sowohl Wissenstest als auch Lernwerkzeug für Grenzgänger-Neulinge ist.',
 ],
 fr: [
 'Le quiz salarial teste vos connaissances sur les règles fiscales et de cotisation qui déterminent le net d\'un frontalier : déductions sociales, impôt à la source, franchise et l\'Accord de 2020, appliqué depuis 2024.',
 'Chaque question inclut une explication détaillée du mécanisme sous-jacent, faisant du quiz un outil d\'évaluation et de formation pour les nouveaux frontaliers.',
 ],
 },
 '/calcola-stipendio/': {
 en: [
 'The salary calculation tool uses the 2026 tax and social security parameters for Switzerland and Italy, applying the rules of the New Fiscal Agreement on cross-border worker taxation that entered into force in 2024.',
 'Results account for Canton Ticino specifics: withholding tax rates, tables for old (A, B, C, H) and new cross-border workers (R, S, T, U), dependent children and automatic CHF-EUR conversion at market rates.',
 'For a reliable estimate, enter your gross annual salary in Swiss francs: the system automatically applies AVS/AI/IPG, AC, LAA, IJM, and LPP contributions based on the age brackets defined by federal law.',
 '<p class="s-tTvoK-">Source: <a class="s-OsohZU" href="https://www.estv.admin.ch" rel="noopener">Federal Tax Administration (FTA)</a></p>',
 ],
 de: [
 'Das Gehaltsberechnungstool verwendet die Steuer- und Sozialversicherungsparameter 2026 für die Schweiz und Italien und wendet die Regeln des Neuen Steuerabkommens über die Besteuerung von Grenzgängern an, das 2024 in Kraft trat.',
 'Die Ergebnisse berücksichtigen Tessiner Besonderheiten: Quellensteuersätze, Tarife für alte (A, B, C, H) und neue Grenzgänger (R, S, T, U), Kinder und automatische CHF-EUR-Umrechnung zu Marktkursen.',
 'Für eine zuverlässige Schätzung geben Sie Ihr Bruttojahresgehalt in Schweizer Franken ein: Das System wendet automatisch AHV/IV/EO-, ALV-, UVG-, KTG- und BVG-Beiträge nach Altersgruppen des Bundesgesetzes an.',
 '<p class="s-tTvoK-">Quelle: <a class="s-OsohZU" href="https://www.estv.admin.ch" rel="noopener">Eidgenössische Steuerverwaltung (ESTV)</a></p>',
 ],
 fr: [
 'L\'outil de calcul de salaire utilise les paramètres fiscaux et de sécurité sociale 2026 pour la Suisse et l\'Italie, en appliquant les règles du Nouvel Accord fiscal sur l\'imposition des frontaliers entré en vigueur en 2024.',
 'Les résultats tiennent compte des spécificités du Tessin : taux d\'impôt à la source, barèmes des anciens (A, B, C, H) et des nouveaux frontaliers (R, S, T, U), enfants à charge et conversion automatique CHF-EUR aux taux du marché.',
 'Pour une estimation fiable, saisissez votre salaire brut annuel en francs suisses : le système applique automatiquement les cotisations AVS/AI/APG, AC, LAA, IJM et LPP selon les tranches d\'âge prévues par la loi fédérale.',
 '<p class="s-tTvoK-">Source : <a class="s-OsohZU" href="https://www.estv.admin.ch" rel="noopener">Administration fédérale des contributions (AFC)</a></p>',
 ],
 },

 // ───── Comparators ────────────────────────────────────────────
 [EXCHANGE_COMPARISON_PATH]: EXCHANGE_COMPARISON,
 '/compara-servizi/confronta-casse-malati': {
 en: [
 'The LAMal health insurance comparator compares monthly premiums from 14 recognized Swiss insurers (FOPH), calculated by canton, insurance model, deductible, age group, and accident coverage.',
 'Cross-border workers with a G permit can choose between Swiss LAMal and the Italian national health service: the choice cannot be changed freely; ask the canton of employment whether a new right of option applies. This tool helps compare costs before deciding.',
 'Premiums are calculated using the formula: base × (1 − model discount) × (1 + deductible factor) × age multiplier × (1 + accident coverage). Data covers cantons TI, GR, VS, ZH, GE, BE, and LU.',
 '<p class="s-tTvoK-">Source: <a class="s-OsohZU" href="https://www.bag.admin.ch" rel="noopener">Federal Office of Public Health (FOPH)</a></p>',
 ],
 de: [
 'Der KVG-Krankenkassenvergleicher vergleicht monatliche Prämien von 14 anerkannten Schweizer Versicherern (BAG), berechnet nach Kanton, Versicherungsmodell, Franchise, Altersgruppe und Unfalldeckung.',
 'Grenzgänger mit Ausweis G können zwischen der Schweizer KVG und dem italienischen nationalen Gesundheitsdienst wählen: Die Wahl kann nicht frei geändert werden; der Arbeitskanton prüft einen erneuten Anspruch auf das Optionsrecht. Dieses Tool hilft, die Kosten vor der Entscheidung zu vergleichen.',
 'Die Prämien werden berechnet mit: Basis × (1 − Modellrabatt) × (1 + Franchisefaktor) × Altersmultiplikator × (1 + Unfalldeckung). Die Daten umfassen die Kantone TI, GR, VS, ZH, GE, BE und LU.',
 '<p class="s-tTvoK-">Quelle: <a class="s-OsohZU" href="https://www.bag.admin.ch" rel="noopener">Bundesamt für Gesundheit (BAG)</a></p>',
 ],
 fr: [
 'Le comparateur d\'assurance maladie LAMal compare les primes mensuelles de 14 assureurs suisses reconnus (OFSP), calculées par canton, modèle d\'assurance, franchise, tranche d\'âge et couverture accidents.',
 'Les frontaliers avec un permis G peuvent choisir entre la LAMal suisse et le service national de santé italien : le choix ne peut pas être modifié librement ; le canton de travail vérifie les conditions d’un nouvel exercice. Cet outil aide à comparer les coûts avant de décider.',
 'Les primes sont calculées selon la formule : base × (1 − rabais modèle) × (1 + facteur franchise) × multiplicateur âge × (1 + couverture accidents). Les données couvrent les cantons TI, GR, VS, ZH, GE, BE et LU.',
 '<p class="s-tTvoK-">Source : <a class="s-OsohZU" href="https://www.bag.admin.ch" rel="noopener">Office fédéral de la santé publique (OFSP)</a></p>',
 ],
 },
 '/compara-servizi/confronta-offerte-lavoro': {
 en: [
 'To compare a job offer with your current pay, start with the annual gross amount, including any thirteenth salary, and spread both net amounts over 12 months. If you live in Italy and work in Ticino, your tax status, municipality and family situation affect what you keep.',
 'Subtract the cost of commuting and parking for each job, then add the value of benefits such as meal vouchers. Count the hours spent on the road separately. Remote work changes how often you commute.',
 ],
 de: [
 'Vergleiche ein Stellenangebot mit deinem heutigen Lohn auf Jahresbasis, einschliesslich eines allfälligen 13. Monatslohns. Verteile beide Nettobeträge auf zwölf Monate. Wer in Italien wohnt und im Tessin arbeitet, zahlt je nach Steuerstatus, Wohngemeinde und Familiensituation unterschiedlich viel.',
 'Ziehe für beide Stellen die Kosten für Arbeitsweg und Parkplatz ab und rechne den Wert von Leistungen wie Essensgutscheinen hinzu. Vergleiche die Fahrtzeit separat in Stunden. Mit Homeoffice fallen weniger Fahrten an.',
 ],
 fr: [
 'Pour comparer une offre à ton salaire actuel, pars du brut annuel, treizième salaire compris, et ramène les deux salaires nets à une moyenne sur douze mois. Si tu vis en Italie et travailles au Tessin, ton régime fiscal, ta commune et ta situation familiale influencent le résultat.',
 'Déduis les frais de trajet et de parking pour chaque emploi, puis ajoute les avantages comme les titres-restaurant. Compare le temps de trajet séparément en heures. Le télétravail réduit le nombre de déplacements.',
 ],
 },
 '/compara-servizi/costo-auto': {
 en: [
 'The car cost calculator compares annual expenses of owning and using a vehicle in Switzerland and in Italy, including liability insurance, road tax, maintenance, fuel, and tolls.',
 'For cross-border workers who cross the border daily, Swiss and Italian plates carry different costs: Swiss insurance covers driving throughout Europe but premiums can exceed CHF 1,500/year.',
 'The calculator also factors in fuel price differences across the border, motorway vignette costs, and the impact of choosing electric vs combustion vehicles on total annual ownership expenses.',
 ],
 de: [
 'Der Autokostenrechner vergleicht die jährlichen Kosten für Besitz und Nutzung eines Fahrzeugs in der Schweiz und in Italien, einschliesslich Haftpflichtversicherung, Strassensteuer, Wartung, Kraftstoff und Maut.',
 'Für Grenzgänger, die täglich die Grenze überqueren, sind Schweizer und italienische Kennzeichen mit unterschiedlichen Kosten verbunden: Die Schweizer Versicherung deckt ganz Europa ab, aber die Prämien können 1.500 CHF/Jahr übersteigen.',
 'Der Rechner berücksichtigt auch Kraftstoffpreisunterschiede an der Grenze, Autobahnvignettenkosten und den Einfluss der Wahl zwischen Elektro- und Verbrennungsfahrzeugen auf die jährlichen Gesamtkosten.',
 ],
 fr: [
 'Le calculateur de coûts auto compare les frais annuels de possession et d\'utilisation d\'un véhicule en Suisse et en Italie, incluant assurance RC, taxe de circulation, entretien, carburant et péages.',
 'Pour les frontaliers qui traversent la frontière quotidiennement, les plaques suisses et italiennes impliquent des coûts différents : l\'assurance suisse couvre toute l\'Europe mais les primes peuvent dépasser 1 500 CHF/an.',
 'Le calculateur prend aussi en compte les écarts de prix du carburant de part et d\'autre de la frontière, le coût de la vignette autoroutière et l\'impact du choix entre véhicule électrique et thermique sur les frais annuels totaux.',
 ],
 },
 '/compara-servizi/costo-della-vita': {
 it: [
 'Il costo della vita in Svizzera e in Italia varia per città, alloggio e composizione familiare: non esiste una percentuale di risparmio valida per tutti. Nell’indice Eurostat 2025 dei prezzi dei consumi delle famiglie (media UE=100), la Svizzera è circa 171 e l’Italia circa 100. È un indice nazionale basato sulle parità di potere d’acquisto: non confronta gli affitti di Lugano e Como e non implica che ogni voce costi il 71% in più. <a href="https://ec.europa.eu/eurostat/databrowser/view/tec00120/default/table?lang=en" rel="noopener">Consulta i dati Eurostat</a>.',
 'Per confrontare la residenza in Italia con quella in Ticino, considera separatamente affitto, spesa, assicurazione sanitaria e spostamenti. Il nostro <a href="https://frontaliereticino.ch/compara-servizi/costo-della-vita/">comparatore del costo della vita</a> permette di inserire la propria situazione; il <a href="https://frontaliereticino.ch/calcola-stipendio/">calcolatore stipendio netto</a> aiuta a stimare il reddito disponibile. I risultati dipendono dai dati inseriti e non sostituiscono una consulenza fiscale.',
 'Anche la scelta tra permesso G e B non determina da sola la tassazione. L’accordo Italia-Svizzera del 2020 è entrato in vigore il 17 luglio 2023 e distingue i nuovi frontalieri da chi può rientrare nel regime transitorio. Verifica requisiti e credito d’imposta nelle <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" rel="noopener">FAQ ufficiali dell’AFC</a> e valuta il tragitto con i <a href="https://frontaliereticino.ch/traffico-dogane/">tempi di attesa ai valichi</a>.',
 ],
 en: [
 'Living costs in Switzerland and Italy vary by city, housing and household size, so there is no single saving percentage for everyone. In Eurostat’s 2025 household-consumption price-level index (EU average=100), Switzerland is about 171 and Italy about 100. This national purchasing-power comparison does not compare rents in Lugano and Como and does not mean every Swiss expense is 71% higher. <a href="https://ec.europa.eu/eurostat/databrowser/view/tec00120/default/table?lang=en" rel="noopener">See Eurostat data</a>.',
 'To compare living in Italy with living in Ticino, calculate rent, groceries, health coverage and commuting separately. Our <a href="https://frontaliereticino.ch/en/service-comparison/cost-of-living/">cost-of-living comparator</a> lets you enter your situation; the <a href="https://frontaliereticino.ch/en/calculate-salary/">net salary calculator</a> helps estimate disposable income. Results depend on the inputs and are not tax advice.',
 'A G or B permit does not by itself determine your tax treatment. The 2020 Italy–Switzerland agreement took effect on 17 July 2023 and distinguishes new cross-border workers from those eligible for the transitional regime. Check the requirements and tax-credit rules in the <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" rel="noopener">official Swiss tax authority guidance</a>, then factor your route into the <a href="https://frontaliereticino.ch/en/border-wait/">border-wait tool</a>.',
 ],
 de: [
 'Die Lebenshaltungskosten in der Schweiz und Italien hängen von Stadt, Wohnform und Haushalt ab; ein allgemeiner Sparprozentsatz gilt nicht für alle. Im Eurostat-Preisniveauindex 2025 für den privaten Konsum (EU-Durchschnitt=100) liegt die Schweiz bei etwa 171 und Italien bei etwa 100. Dieser nationale Vergleich auf Basis von Kaufkraftparitäten vergleicht weder die Mieten in Lugano und Como noch bedeutet er, dass jede Ausgabe in der Schweiz 71 % höher ist. <a href="https://ec.europa.eu/eurostat/databrowser/view/tec00120/default/table?lang=en" rel="noopener">Eurostat-Daten ansehen</a>.',
 'Für den Vergleich zwischen Wohnsitz in Italien und im Tessin sollten Sie Miete, Lebensmittel, Krankenversicherung und Pendelkosten einzeln berechnen. Unser <a href="https://frontaliereticino.ch/de/service-vergleich/lebenshaltungskosten/">Lebenshaltungskosten-Vergleich</a> lässt sich an Ihre Situation anpassen; der <a href="https://frontaliereticino.ch/de/gehalt-berechnen/">Nettolohnrechner</a> hilft beim verfügbaren Einkommen. Das Ergebnis hängt von den eingegebenen Daten ab und ist keine Steuerberatung.',
 'Die Bewilligung G oder B legt die steuerliche Behandlung nicht allein fest. Das Italien-Schweiz-Abkommen von 2020 trat am 17. Juli 2023 in Kraft und unterscheidet neue Grenzgänger von Personen, die unter die Übergangsregelung fallen. Prüfen Sie Voraussetzungen und Steueranrechnung in den <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" rel="noopener">offiziellen Informationen der ESTV</a> und berücksichtigen Sie den Arbeitsweg mit dem <a href="https://frontaliereticino.ch/de/wartezeit-grenze/">Grenzwartezeiten-Tool</a>.',
 ],
 fr: [
 'Le coût de la vie en Suisse et en Italie dépend de la ville, du logement et de la taille du ménage : aucun pourcentage d’économie ne vaut pour tout le monde. Dans l’indice Eurostat 2025 des prix de la consommation des ménages (moyenne UE=100), la Suisse se situe autour de 171 et l’Italie autour de 100. Cette comparaison nationale fondée sur les parités de pouvoir d’achat ne compare pas les loyers de Lugano et de Côme et ne signifie pas que chaque dépense suisse est 71 % plus élevée. <a href="https://ec.europa.eu/eurostat/databrowser/view/tec00120/default/table?lang=en" rel="noopener">Consulter les données Eurostat</a>.',
 'Pour comparer une résidence en Italie et une résidence au Tessin, calculez séparément le loyer, les courses, l’assurance maladie et les déplacements. Notre <a href="https://frontaliereticino.ch/fr/comparaison-services/cout-de-la-vie/">comparateur du coût de la vie</a> permet de saisir votre situation ; le <a href="https://frontaliereticino.ch/fr/calculer-salaire/">calculateur de salaire net</a> aide à estimer le revenu disponible. Le résultat dépend des données saisies et ne constitue pas un conseil fiscal.',
 'Le permis G ou B ne détermine pas à lui seul le régime fiscal. L’accord Italie–Suisse de 2020 est entré en vigueur le 17 juillet 2023 et distingue les nouveaux frontaliers des personnes relevant du régime transitoire. Vérifiez les conditions et le crédit d’impôt dans les <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" rel="noopener">informations officielles de l’AFC</a> et prenez le trajet en compte avec l’outil des <a href="https://frontaliereticino.ch/fr/temps-attente-douane/">temps d’attente aux douanes</a>.',
 ],
 },
 '/compara-servizi/': {
 en: [
 'This section compares services, costs, and conditions relevant to those who work in Switzerland and live in Italy, with up-to-date data and interactive tools for informed decisions.',
 'Each comparator uses real data and verifiable sources to ensure reliable results. Parameters can be customized to your specific cross-border worker situation.',
 'The section includes eight dedicated comparator tools — from currency exchange and health insurance to cost of living and childcare — all maintained with data updated monthly. Browse each tool individually or use the overview to identify which comparisons matter most for your cross-border situation.',
 '<p class="s-tTvoK-">Source: <a class="s-OsohZU" href="https://www.bfs.admin.ch" rel="noopener">Federal Statistical Office (FSO)</a></p>',
 ],
 de: [
 'Dieser Bereich vergleicht Dienstleistungen, Kosten und Bedingungen, die für Personen relevant sind, die in der Schweiz arbeiten und in Italien leben, mit aktuellen Daten und interaktiven Tools.',
 'Jeder Vergleicher verwendet reale Daten und überprüfbare Quellen für zuverlässige Ergebnisse. Die Parameter können an Ihre spezifische Grenzgänger-Situation angepasst werden.',
 'Der Bereich umfasst acht spezialisierte Vergleichstools — von Währungsumrechnung und Krankenversicherung bis hin zu Lebenshaltungskosten und Kinderbetreuung — alle mit monatlich aktualisierten Daten. Nutzen Sie die einzelnen Tools oder die Übersicht, um die für Ihre Grenzgänger-Situation relevantesten Vergleiche zu finden.',
 '<p class="s-tTvoK-">Quelle: <a class="s-OsohZU" href="https://www.bfs.admin.ch" rel="noopener">Bundesamt für Statistik (BFS)</a></p>',
 ],
 fr: [
 'Cette section compare les services, coûts et conditions pertinents pour ceux qui travaillent en Suisse et vivent en Italie, avec des données actualisées et des outils interactifs pour des décisions éclairées.',
 'Chaque comparateur utilise des données réelles et des sources vérifiables pour garantir des résultats fiables. Les paramètres sont personnalisables selon votre situation spécifique de frontalier.',
 'La section comprend huit outils de comparaison dédiés — du change de devises à l\'assurance maladie, en passant par le coût de la vie et les crèches — tous alimentés par des données mises à jour mensuellement. Parcourez chaque outil ou utilisez la vue d\'ensemble pour identifier les comparaisons les plus pertinentes pour votre situation frontalière.',
 '<p class="s-tTvoK-">Source : <a class="s-OsohZU" href="https://www.bfs.admin.ch" rel="noopener">Office fédéral de la statistique (OFS)</a></p>',
 ],
 },

 // ───── Taxes & Pension ────────────────────────────────────────
 '/tasse-e-pensione/calcola-previdenza': {
 en: [
 'The pension simulator estimates retirement benefits by combining the first pillar AVS (maximum pension: CHF {pension.avsMax.comma}/month in {pension.year.plain}, plus a 13th monthly pension paid from December 2026), second pillar LPP (contribution credits from 7% to 18% based on age), and the optional third pillar 3a.',
 'For cross-border workers, the Swiss pension is paid even after permanently returning to Italy. AVS contributions accrued in Switzerland are combined with Italian INPS contributions thanks to the bilateral social security convention.',
 'The simulator also shows the impact of different strategies: voluntary third pillar 3a contributions, LPP buy-ins, and the effect of the conversion rate on the final pension, with projections at 5, 10, and 20 years.',
 '<p class="s-tTvoK-">Source: <a class="s-OsohZU" href="https://www.bsv.admin.ch" rel="noopener">Federal Social Insurance Office (FSIO)</a></p>',
 ],
 de: [
 'Der Vorsorgesimulator schätzt die Rentenleistungen durch Kombination der ersten Säule AHV (maximale Rente: CHF {pension.avsMax.dot}/Monat im Jahr {pension.year.plain}, dazu ab Dezember 2026 eine 13. Monatsrente), der zweiten Säule BVG (Gutschriften von 7 % bis 18 % je nach Alter) und der freiwilligen dritten Säule 3a.',
 'Für Grenzgänger wird die Schweizer Rente auch nach der endgültigen Rückkehr nach Italien gezahlt. In der Schweiz angesammelte AHV-Beiträge werden dank des bilateralen Sozialversicherungsabkommens mit italienischen INPS-Beiträgen kombiniert.',
 'Der Simulator zeigt auch die Auswirkung verschiedener Strategien: freiwillige Säule-3a-Einzahlungen, BVG-Einkäufe und den Effekt des Umwandlungssatzes auf die Endrente, mit Prognosen auf 5, 10 und 20 Jahre.',
 '<p class="s-tTvoK-">Quelle: <a class="s-OsohZU" href="https://www.bsv.admin.ch" rel="noopener">Bundesamt für Sozialversicherungen (BSV)</a></p>',
 ],
 fr: [
 'Le simulateur de prévoyance estime les prestations de retraite en combinant le premier pilier AVS (rente maximale : CHF {pension.avsMax.space}/mois en {pension.year.plain}, plus une 13e rente mensuelle versée dès décembre 2026), le deuxième pilier LPP (bonifications de 7 % à 18 % selon l\'âge) et le troisième pilier 3a facultatif.',
 'Pour les frontaliers, la pension suisse est versée même après le retour définitif en Italie. Les cotisations AVS accumulées en Suisse s\'ajoutent aux cotisations INPS italiennes grâce à la convention bilatérale de sécurité sociale.',
 'Le simulateur montre également l\'impact de différentes stratégies : versements volontaires au pilier 3a, rachats LPP et effet du taux de conversion sur la rente finale, avec des projections à 5, 10 et 20 ans.',
 '<p class="s-tTvoK-">Source : <a class="s-OsohZU" href="https://www.bsv.admin.ch" rel="noopener">Office fédéral des assurances sociales (OFAS)</a></p>',
 ],
 },
 '/tasse-e-pensione/scadenze-fiscali': {
 en: renderTaxDeadlinesEditorial('en'),
 de: renderTaxDeadlinesEditorial('de'),
 fr: renderTaxDeadlinesEditorial('fr'),
 },
 '/tasse-e-pensione/simula-terzo-pilastro': {
 en: [
 'The third pillar 3a simulator calculates accumulated capital and future pension based on annual contributions, duration, expected return, and withdrawal tax, showing the fiscal advantage over non-tax-advantaged investments.',
 'The annual contribution ceiling is CHF {pension.pillar3a.comma} in {pension.year.plain} for people affiliated with an occupational pension scheme. This ceiling does not mean that a contribution automatically reduces Swiss withholding tax; the tax treatment depends on the person’s assessment and applicable rules.',
 'The simulator also compares scenarios with different time horizons and returns, letting you visualise the effect of compound interest and tax relief over the long term.',
 'Fiscal cross-border workers covered by the 2020 Italy–Switzerland agreement cannot request supplementary ordinary taxation (TOU). Do not assume that a pillar 3a contribution is deductible from source tax; confirm the treatment that applies to your tax status with the competent authority. See the official FAQ: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.',
 'Compare bank and insurance products using their fees, terms, investment choices, guarantees, and access conditions. The suitable option depends on the contract and your circumstances.',
 ],
 de: [
 'Der Säule-3a-Simulator berechnet das angesammelte Kapital und die zukünftige Rente basierend auf jährlichen Einzahlungen, Laufzeit, erwarteter Rendite und Kapitalbezugssteuer — und zeigt den steuerlichen Vorteil gegenüber nicht begünstigten Anlagen.',
 'Der jährliche Maximalbetrag liegt {pension.year.plain} bei CHF {pension.pillar3a.dot}, für Personen mit Anschluss an eine Einrichtung der beruflichen Vorsorge. Daraus folgt keine automatische Reduktion der Schweizer Quellensteuer; die steuerliche Behandlung hängt vom Steuerstatus und den anwendbaren Regeln ab.',
 'Der Simulator vergleicht auch Szenarien mit unterschiedlichen Zeithorizonten und Renditen, sodass Sie den Effekt von Zinseszins und Steuervorteil über die Langfristigkeit hinweg visualisieren können.',
 'Steuerliche Grenzgänger im Anwendungsbereich des Italien-Schweiz-Abkommens von 2020 können keine nachträgliche ordentliche Veranlagung (NOV/TOU) beantragen. Leiten Sie daraus keinen Abzug von Säule-3a-Beiträgen bei der Quellensteuer ab. Prüfen Sie die Behandlung Ihres Steuerstatus bei der zuständigen Behörde. Siehe die offiziellen FAQ: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.',
 'Vergleichen Sie Bank- und Versicherungsprodukte anhand von Gebühren, Bedingungen, Anlagemöglichkeiten, Garantien und Zugriffsmöglichkeiten. Welche Lösung passt, hängt vom Vertrag und Ihrer Situation ab.',
 ],
 fr: [
 'Le simulateur du troisième pilier 3a calcule le capital accumulé et la rente future en fonction des versements annuels, de la durée, du rendement attendu et de l\'impôt de retrait, montrant l\'avantage fiscal par rapport aux investissements non privilégiés.',
 'Le plafond annuel de versement est de CHF {pension.pillar3a.space} en {pension.year.plain} pour les personnes affiliées à une institution de prévoyance professionnelle. Ce plafond ne signifie pas qu’un versement réduit automatiquement l’impôt suisse à la source ; le traitement fiscal dépend du statut et des règles applicables.',
 'Le simulateur compare également des scénarios avec différents horizons temporels et rendements, vous permettant de visualiser l\'effet des intérêts composés et de l\'avantage fiscal sur le long terme.',
 'Les frontaliers fiscaux relevant de l’accord Italie–Suisse de 2020 ne peuvent pas demander la taxation ordinaire ultérieure (TOU). N’en déduisez pas qu’un versement 3a est déductible de l’impôt à la source : vérifiez le traitement correspondant à votre statut auprès de l’autorité compétente. Consultez les FAQ officielles : https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.',
 'Comparez les produits bancaires et d’assurance selon leurs frais, conditions, choix de placement, garanties et modalités de retrait. La solution adaptée dépend du contrat et de votre situation.',
 ],
 },
 '/tasse-e-pensione/credito-imposta': {
 en: [
 'The tax credit calculator determines the foreign tax credit (Art. 165 TUIR) applicable in the Italian tax return, avoiding double taxation on Swiss employment income.',
 'Under the 2020 Agreement, applied since 2024, Italy taxes new cross-border workers\' income with an EUR 10,000 franchise and recognises a credit for Swiss withholding tax paid, reduced in proportion to the share of income taxed in Italy and up to the Italian tax due on that income (Art. 165, paragraph 10, TUIR; Agenzia delle Entrate circular 25/E of 2023: https://www.agenziaentrate.gov.it/portale/documents/20143/5476618/Circolare+Smart+working+e+Frontalieri+18+ago+2023.pdf/988122df-912b-afd1-8942-c2b20f0ab64c ).',
 'Old cross-border workers are taxed on that salary only in Switzerland, so there is nothing to credit in Italy. The calculator gives an estimate for people who declare the salary in Italy; it does not replace the calculation made in the tax return.',
 ],
 de: [
 'Der Steuergutschrift-Rechner ermittelt die Anrechnung ausländischer Steuern (Art. 165 TUIR) für die italienische Steuererklärung und vermeidet so die Doppelbesteuerung auf Schweizer Arbeitseinkommen.',
 'Nach dem seit 2024 angewendeten Abkommen von 2020 besteuert Italien das Einkommen neuer Grenzgänger mit einer Franchise von EUR 10.000 und erkennt eine Gutschrift für die gezahlte Schweizer Quellensteuer an, anteilig gekürzt auf den in Italien besteuerten Einkommensteil und höchstens bis zur italienischen Steuer auf dieses Einkommen (Art. 165 Abs. 10 TUIR; Rundschreiben 25/E von 2023 der Agenzia delle Entrate: https://www.agenziaentrate.gov.it/portale/documents/20143/5476618/Circolare+Smart+working+e+Frontalieri+18+ago+2023.pdf/988122df-912b-afd1-8942-c2b20f0ab64c ).',
 'Alte Grenzgänger werden für diesen Lohn nur in der Schweiz besteuert, in Italien ist also nichts anzurechnen. Der Rechner liefert eine Schätzung für Personen, die den Lohn in Italien deklarieren; er ersetzt die Berechnung in der Steuererklärung nicht.',
 ],
 fr: [
 'Le calculateur de crédit d\'impôt détermine le crédit pour impôts payés à l\'étranger (Art. 165 TUIR) applicable dans la déclaration fiscale italienne, évitant la double imposition sur le revenu de travail suisse.',
 'Avec l\'Accord de 2020, appliqué depuis 2024, l\'Italie impose le revenu des nouveaux frontaliers avec une franchise de 10 000 EUR et reconnaît un crédit pour l\'impôt à la source suisse payé, réduit en proportion de la part du revenu imposée en Italie et dans la limite de l\'impôt italien dû sur ce revenu (art. 165, alinéa 10, TUIR ; circulaire 25/E de 2023 de l\'Agenzia delle Entrate : https://www.agenziaentrate.gov.it/portale/documents/20143/5476618/Circolare+Smart+working+e+Frontalieri+18+ago+2023.pdf/988122df-912b-afd1-8942-c2b20f0ab64c ).',
 'Les anciens frontaliers sont imposés sur ce salaire uniquement en Suisse : il n\'y a donc rien à imputer en Italie. Le calculateur donne une estimation pour les personnes qui déclarent ce salaire en Italie ; il ne remplace pas le calcul fait dans la déclaration.',
 ],
 },
 '/tasse-e-pensione/crediti-imposta': {
 en: [
 'The tax credit calculator determines the foreign tax credit (Art. 165 TUIR) applicable in the Italian tax return, avoiding double taxation on Swiss employment income.',
 'Under the 2020 Agreement, applied since 2024, Italy taxes new cross-border workers\' income with an EUR 10,000 franchise and recognises a credit for Swiss withholding tax paid, up to the amount of Italian tax due.',
 'Three distinct credit regimes apply depending on your start date: the standard foreign tax credit for non-frontier workers, the old agreement credit for those who were already cross-border workers before 17 July 2023 with full exemption in Italy, and the new agreement credit with the EUR 10,000 franchise. Use the comparison tool to determine which regime applies to your case.',
 ],
 de: [
 'Der Steuergutschrift-Rechner ermittelt die Anrechnung ausländischer Steuern (Art. 165 TUIR) für die italienische Steuererklärung und vermeidet so die Doppelbesteuerung auf Schweizer Arbeitseinkommen.',
 'Nach dem seit 2024 angewendeten Abkommen von 2020 besteuert Italien das Einkommen neuer Grenzgänger mit einer Franchise von EUR 10.000 und erkennt eine Gutschrift für die gezahlte Schweizer Quellensteuer bis zur Höhe der geschuldeten italienischen Steuer an.',
 'Drei unterschiedliche Anrechnungsregime gelten je nach Arbeitsbeginn: die allgemeine Anrechnung ausländischer Steuern für Nicht-Grenzgänger, die Alt-Abkommen-Anrechnung für Personen, die schon vor dem 17. Juli 2023 Grenzgänger waren, mit voller Befreiung in Italien und die Neu-Abkommen-Anrechnung mit EUR 10.000 Franchise. Nutzen Sie das Vergleichstool, um festzustellen, welches Regime für Sie gilt.',
 ],
 fr: [
 'Le calculateur de crédit d\'impôt détermine le crédit pour impôts payés à l\'étranger (Art. 165 TUIR) applicable dans la déclaration fiscale italienne, évitant la double imposition sur le revenu de travail suisse.',
 'Avec l\'Accord de 2020, appliqué depuis 2024, l\'Italie impose le revenu des nouveaux frontaliers avec une franchise de 10 000 EUR et reconnaît un crédit pour l\'impôt à la source suisse payé, jusqu\'à concurrence de l\'impôt italien dû.',
 'Trois régimes de crédit distincts s\'appliquent selon votre date de début : le crédit d\'impôt étranger standard pour les non-frontaliers, le crédit de l\'ancien accord pour les personnes déjà frontalières avant le 17 juillet 2023 avec exonération totale en Italie, et le crédit du nouvel accord avec franchise de 10 000 EUR. Utilisez l\'outil de comparaison pour déterminer le régime applicable.',
 ],
 },
 '/tasse-e-pensione/dichiarazione-redditi': {
 en: [
 'The income tax return guide for cross-border workers covers both Italy and Switzerland. For Italy: Modello 730 or Redditi PF, income in francs converted at the exchange rate of the day each salary was received, franchise, and foreign tax credit in sections C and G of the 730 or RC and CE of the Redditi form.',
 'For Switzerland, distinguish a correction to an incorrect withholding-tax calculation from supplementary ordinary taxation (TOU). Fiscal cross-border workers covered by the 2020 Italy–Switzerland agreement cannot request TOU; a salary threshold or G permit alone does not establish eligibility for deductions. Check the procedure and deadlines for your status with the competent canton.',
 'Step-by-step instructions walk you through each form section, from declaring Swiss income in the Italian 730 to requesting the withholding tax rectification in Canton Ticino.',
 ],
 de: [
 'Der Leitfaden zur Steuererklärung für Grenzgänger deckt sowohl Italien als auch die Schweiz ab. Für Italien: Modello 730 oder Redditi PF, Einkommen in Franken zum Kurs des Tages umgerechnet, an dem der Lohn eingegangen ist, Franchise und Anrechnung ausländischer Steuern.',
 'Für die Schweiz sind eine Korrektur einer fehlerhaften Quellensteuerberechnung und die nachträgliche ordentliche Veranlagung (NOV/TOU) zu unterscheiden. Steuerliche Grenzgänger im Anwendungsbereich des Italien-Schweiz-Abkommens von 2020 können keine TOU beantragen; eine Einkommensgrenze oder der Ausweis G begründet allein keinen Anspruch auf Abzüge. Verfahren und Fristen sind für den jeweiligen Status beim zuständigen Kanton zu prüfen.',
 'Schritt-für-Schritt-Anleitungen führen Sie durch jeden Formularteil — von der Deklaration des Schweizer Einkommens im italienischen 730 bis zum Antrag auf Quellensteuerberichtigung im Kanton Tessin.',
 ],
 fr: [
 'Le guide de la déclaration de revenus pour frontaliers couvre l\'Italie et la Suisse. Pour l\'Italie : Modello 730 ou Redditi PF, revenus en francs convertis au cours du jour de réception de chaque salaire, franchise et crédit pour impôts étrangers dans les cadres C et G du 730 ou RC et CE du modèle Redditi.',
 'Pour la Suisse, distinguez la correction d’un calcul erroné de l’impôt à la source de la taxation ordinaire ultérieure (TOU). Les frontaliers fiscaux relevant de l’accord Italie–Suisse de 2020 ne peuvent pas demander la TOU ; un seuil de revenu ou le permis G ne suffit pas à établir un droit à des déductions. Vérifiez la procédure et les délais applicables à votre statut auprès du canton compétent.',
 'Des instructions pas à pas vous guident à travers chaque section du formulaire, de la déclaration du revenu suisse dans le 730 italien à la demande de rectification de l\'impôt à la source au Canton du Tessin.',
 ],
 },
 '/tasse-e-pensione/quiz-fiscale': {
 en: [
 'The weekly tax quiz tests cross-border worker knowledge on taxes, deductions, permits, and regulations. Each week 5 questions are selected from the pool: Swiss and Italian taxation, AVS/LPP contributions, LAMal health insurance, and G/B work permits.',
 'Questions cover real scenarios: cantonal withholding tax rates, the IRPEF allowance for new cross-border workers, social security contributions, health insurance and permits. Scores contribute to gamification achievements.',
 'New questions are added regularly to reflect legislative changes. Each wrong answer links to the relevant guide section, turning every mistake into a focused learning opportunity.',
 ],
 de: [
 'Das wöchentliche Steuerquiz testet das Wissen des Grenzgängers über Steuern, Abzüge, Bewilligungen und Vorschriften. Jede Woche werden 5 Fragen aus dem Pool ausgewählt: Schweizer und italienische Besteuerung, AHV/BVG-Beiträge, KVG-Versicherung und Arbeitsbewilligungen G/B.',
 'Die Fragen decken reale Szenarien ab: kantonale Quellensteuersätze, IRPEF-Freibetrag für neue Grenzgänger, Sozialversicherungsbeiträge, Krankenversicherung und Bewilligungen. Punktzahlen tragen zu Gamification-Erfolgen bei.',
 'Neue Fragen werden regelmässig ergänzt, um Gesetzesänderungen abzubilden. Jede falsche Antwort verlinkt auf den passenden Leitfadenabschnitt und macht jeden Fehler zu einer gezielten Lernmöglichkeit.',
 ],
 fr: [
 'Le quiz fiscal hebdomadaire teste les connaissances du frontalier sur les impôts, les déductions, les permis et la réglementation. Chaque semaine, 5 questions sont sélectionnées : fiscalité suisse et italienne, cotisations AVS/LPP, assurance LAMal et permis de travail G/B.',
 'Les questions couvrent des scénarios réels : taux d\'impôt à la source cantonal, abattement IRPEF pour les nouveaux frontaliers, cotisations sociales, assurance maladie et permis. Les scores contribuent aux succès de gamification.',
 'De nouvelles questions sont ajoutées régulièrement pour refléter les évolutions législatives. Chaque mauvaise réponse renvoie à la section du guide concernée, transformant chaque erreur en opportunité d\'apprentissage ciblée.',
 ],
 },
 '/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri': {
 en: [
 "This simulator estimates Swiss and Italian tax for people who meet the fiscal cross-border-worker definition. The 2020 agreement entered into force on 17 July 2023 and applies from 1 January 2024; starting work after the first date alone does not establish new-worker status.",
 "For qualifying new cross-border workers, Switzerland withholds 80% of the ordinarily applicable source-tax rate and Italy taxes the income with a credit for Swiss tax. The €10,000 Italian exemption on employment income applies under Italian law to eligible workers. The list of border municipalities is part of the definition: outside it, the ordinary tables apply (A, B, C, H in 2026; W, X, Y, Z from 2027 in Ticino).",
 "Enter salary, family details, your cross-border status and residence zone for an estimate. Withholding tax is read in the official Ticino tariff in force (codes R, S, T and U for new cross-border workers, which already include the 80% cap; A, B, C, H for old cross-border workers within 20 km; beyond 20 km W, X, Y, Z from 2027), and Swiss family allowances of CHF 2,580 per child are taxed at source but are not Italian IRPEF income. Results depend on the agreement's definition and transitional criteria, the applicable Ticino table, and your Italian tax position; confirm individual cases with the competent tax authorities.",
 ],
 de: [
 "Dieser Rechner schätzt die Schweizer und italienische Steuer für Personen, die die steuerliche Definition eines Grenzgängers erfüllen. Das Abkommen von 2020 trat am 17. Juli 2023 in Kraft und gilt ab dem 1. Januar 2024; der Arbeitsbeginn nach dem ersten Datum allein begründet keinen Status als neuer Grenzgänger.",
 "Für neue Grenzgänger, die die Voraussetzungen erfüllen, beträgt die Schweizer Quellensteuer 80 % des normalerweise anwendbaren Satzes; Italien besteuert das Einkommen und rechnet die Schweizer Steuer an. Der italienische Freibetrag von 10.000 € gilt nach italienischem Recht für anspruchsberechtigte Arbeitnehmer. Die Liste der Grenzgemeinden ist Teil der Definition: Ausserhalb davon gelten die ordentlichen Tarife (2026 A, B, C, H; ab 2027 im Tessin W, X, Y, Z).",
 "Geben Sie Gehalt, Familiendaten, Grenzgängerstatus und Wohnzone für eine Schätzung ein. Die Quellensteuer wird im geltenden offiziellen Tessiner Tarif abgelesen (Codes R, S, T und U für neue Grenzgänger, die die 80-%-Grenze bereits enthalten; A, B, C, H für alte Grenzgänger innerhalb von 20 km; über 20 km ab 2027 W, X, Y, Z); die Schweizer Familienzulagen von CHF 2.580 pro Kind werden an der Quelle besteuert, sind aber kein italienisches IRPEF-Einkommen. Das Ergebnis hängt von der Abkommensdefinition und den Übergangskriterien, dem anwendbaren Tessiner Tarif sowie Ihrer italienischen Steuersituation ab; klären Sie Einzelfälle mit den zuständigen Steuerbehörden.",
 ],
 fr: [
 "Ce simulateur estime l'impôt suisse et italien des personnes qui répondent à la définition fiscale du travailleur frontalier. L'accord de 2020 est entré en vigueur le 17 juillet 2023 et s'applique depuis le 1er janvier 2024 ; commencer à travailler après la première date ne suffit pas à déterminer le statut de nouveau frontalier.",
 "Pour les nouveaux frontaliers qui remplissent les conditions, la Suisse prélève 80 % du taux ordinaire applicable et l'Italie impose le revenu en imputant l'impôt suisse. La franchise italienne de 10 000 € s'applique aux salariés qui y ont droit selon la loi italienne. La liste des communes frontalières fait partie de la définition : hors de cette liste, les barèmes ordinaires s'appliquent (A, B, C, H en 2026 ; W, X, Y, Z dès 2027 au Tessin).",
 "Saisissez le salaire, la situation familiale, votre statut de frontalier et la zone de résidence pour obtenir une estimation. L'impôt à la source est lu dans le barème officiel du Tessin en vigueur (codes R, S, T et U pour les nouveaux frontaliers, qui incluent déjà le plafond de 80 % ; A, B, C, H pour les anciens frontaliers à moins de 20 km ; au-delà de 20 km W, X, Y, Z dès 2027) ; les allocations familiales suisses de CHF 2 580 par enfant sont imposées à la source mais ne sont pas un revenu IRPEF italien. Le résultat dépend de la définition de l'accord, des critères transitoires, du barème tessinois applicable et de votre situation fiscale italienne ; vérifiez les cas individuels auprès des autorités compétentes.",
 ],
 },
 '/tasse-e-pensione/': {
 en: [
 'This section covers the fiscal and pension aspects of cross-border work: Swiss withholding tax, Italian IRPEF, AVS/LPP contributions, and retirement planning.',
 'Information is updated to the 2020 Italy–Switzerland Agreement, applied since 2024, and accounts for Canton Ticino specifics regarding withholding tax and the transitional regime for old cross-border workers (who worked between 31 December 2018 and 17 July 2023).',
 'Key tools include the pension planner for AVS/LPP retirement projections, the tax calendar with filing deadlines for both countries, the third pillar 3a simulator for tax-advantaged savings, and the tax credit calculator for optimising your Italian return. Each tool is tailored to cross-border worker regulations in force for 2026.',
 '<p class="s-tTvoK-">Source: <a class="s-OsohZU" href="https://www.estv.admin.ch" rel="noopener">Federal Tax Administration (FTA)</a> · <a class="s-OsohZU" href="https://www.bsv.admin.ch" rel="noopener">FSIO</a></p>',
 ],
 de: [
 'Dieser Bereich deckt die steuerlichen und vorsorgerechtlichen Aspekte der Grenzgängerarbeit ab: Schweizer Quellensteuer, italienische IRPEF, AHV/BVG-Beiträge und Altersvorsorgeplanung.',
 'Die Informationen sind auf dem Stand des Abkommens von 2020 zwischen Italien und der Schweiz, angewendet seit 2024, und berücksichtigen Tessiner Besonderheiten bei der Quellensteuer und die Übergangsregelung für alte Grenzgänger (Tätigkeit zwischen dem 31. Dezember 2018 und dem 17. Juli 2023).',
 'Wichtige Tools sind der Vorsorgerechner für AHV/BVG-Prognosen, der Steuerkalender mit Fristen für beide Länder, der Säule-3a-Simulator für steuerbegünstigtes Sparen und der Steuergutschrift-Rechner zur Optimierung der italienischen Steuererklärung. Jedes Tool ist auf die geltenden Grenzgängerregelungen für 2026 zugeschnitten.',
 '<p class="s-tTvoK-">Quelle: <a class="s-OsohZU" href="https://www.estv.admin.ch" rel="noopener">Eidgenössische Steuerverwaltung (ESTV)</a> · <a class="s-OsohZU" href="https://www.bsv.admin.ch" rel="noopener">BSV</a></p>',
 ],
 fr: [
 'Cette section couvre les aspects fiscaux et de prévoyance du travail frontalier : impôt à la source suisse, IRPEF italien, cotisations AVS/LPP et planification de la retraite.',
 'Les informations sont à jour de l\'Accord de 2020 entre l\'Italie et la Suisse, appliqué depuis 2024, et tiennent compte des spécificités du Tessin pour l\'impôt à la source et le régime transitoire des anciens frontaliers (ayant travaillé entre le 31 décembre 2018 et le 17 juillet 2023).',
 'Les outils clés comprennent le planificateur de prévoyance pour les projections AVS/LPP, le calendrier fiscal avec les échéances des deux pays, le simulateur du troisième pilier 3a pour l\'épargne fiscalement avantageuse et le calculateur de crédit d\'impôt pour optimiser votre déclaration italienne. Chaque outil est adapté à la réglementation frontalière en vigueur pour 2026.',
 '<p class="s-tTvoK-">Source : <a class="s-OsohZU" href="https://www.estv.admin.ch" rel="noopener">Administration fédérale des contributions (AFC)</a> · <a class="s-OsohZU" href="https://www.bsv.admin.ch" rel="noopener">OFAS</a></p>',
 ],
 },

 // ───── Guide ──────────────────────────────────────────────────
 '/guida-frontaliere/guida-completa-lavoro-frontaliere-svizzera-2026': {
 en: [
 '<h2>What is a cross-border worker: definition and numbers</h2>',
 'A cross-border worker (Grenzgänger in German, frontalier in French) is a person who resides in one country and works in another, returning to their home at least weekly. In Switzerland, cross-border worker status is governed by the Agreement on the Free Movement of Persons (AFMP) between Switzerland and the European Union, in force since 1 June 2002. Cross-border workers receive the G permit, which authorises employment in Switzerland while maintaining residence abroad.',
 "In Canton Ticino, USTAT reports cross-border employment from Italy; salary comparisons still depend on role, experience, hours and contract. A single percentage cannot represent the pay difference across all sectors.",
 '<h2>G permit: requirements, procedure and documents</h2>',
 'The G permit (cross-border worker permit) authorises an EU/EFTA citizen to work in Switzerland while maintaining residence in their country. Fundamental requirements are: EU or EFTA citizenship, residence in an Italian municipality, an employment contract with a Swiss employer, and a valid identity document. For EU citizens with permanent contracts, the G permit is valid for 5 years and automatically renewable. Processing takes 5-10 working days; work can begin with just the application receipt.',
 '<h2>2026 tax regime: old and new agreement compared</h2>',
 "The fiscal categories are set by the 2020 Italy–Switzerland agreement, not by the G permit or hiring date alone. The transitional regime applies to people who met the fiscal cross-border-worker conditions in Ticino, Graubünden or Valais on 17 July 2023 or during the period from 31 December 2018 to 17 July 2023; there is no minimum employment period. Other workers who meet the agreement’s definition are taxed under its ordinary regime: Swiss source tax at 80% of the ordinary rate and Italian tax with a credit for Swiss tax. Residence, the official border-zone list, qualifying work and return-home rules all matter. Check the official FAQs: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 '<h2>Social contributions and Swiss pension system</h2>',
 'Mandatory Swiss social contributions are deducted directly from the payslip. The employee share of AVS/AHV (Old-Age and Survivors\' Insurance) is 5.3% of gross salary; unemployment-insurance contributions are subject to their own rules and salary ceiling. LPP old-age credits vary by age and apply to coordinated salary; actual plan contributions depend on the pension fund. The pillar 3a contribution ceiling is CHF {pension.pillar3a.comma} in {pension.year.plain} for people affiliated with an occupational pension scheme, while tax treatment depends on the applicable assessment.',
 '<h2>Health insurance: LAMal, right of option and CMB</h2>',
 'Cross-border workers have the "right of option": they can choose between Swiss mandatory health insurance (LAMal, CHF 306.90-509.40/month for adults from 26 living in Italy, without accident cover, FOPH 2027) and the Italian National Health Service (SSN, essentially free). The choice must be made within 3 months of starting work and cannot be changed freely; any new entitlement must be checked with the canton of employment. Those choosing SSN often add complementary private insurance (CMB, EUR 50-150/month) for Swiss coverage.',
 '<h2>Commuting and cost of living: Italy vs Switzerland</h2>',
 "Commuting costs depend on the actual route, vehicle, public-transport fares, parking and the number of office days. Calculate them using current fares and your own journey; crossing times vary by border and date, so check current traffic information. Eurostat’s 2025 household-consumption price-level index (EU average=100) places Switzerland at about 171 and Italy at about 100. This national purchasing-power comparison does not give city rents or a personal budget. Source: https://ec.europa.eu/eurostat/databrowser/view/tec00120/default/table?lang=en.",
 '<h2>Tax returns: obligations in Italy and Switzerland</h2>',
 'People taxed in Italy must follow the Italian return rules that apply to their situation and may claim a foreign tax credit within the legal limits. In Switzerland, distinguish correcting an erroneous withholding-tax calculation from requesting supplementary ordinary taxation. Fiscal cross-border workers covered by the 2020 Italy–Switzerland agreement cannot request TOU, so do not assume that pillar 3a contributions, commuting costs, or training expenses are deductible from source tax. Verify the applicable procedure and deadlines with the competent authority.',
 '<h2>Useful resources and calculation tools</h2>',
 'Frontaliere Ticino provides free tools: a fiscal simulator for net salary calculation, health insurance comparator for 14 LAMal providers, bank account comparator, and commuting cost calculator. Official reference sources include BFS/UST (employment statistics), SECO (labour market), DFE-TI (withholding tax rates), UFSP (LAMal premiums), and the Italian Revenue Agency (tax obligations).',
 ],
 de: [
 '<h2>Was ist ein Grenzgänger: Definition und Zahlen</h2>',
 'Ein Grenzgänger (frontaliere auf Italienisch, frontalier auf Französisch) ist eine Person, die in einem Staat wohnt und in einem anderen arbeitet und mindestens wöchentlich an ihren Wohnsitz zurückkehrt. In der Schweiz wird der Grenzgängerstatus durch das Freizügigkeitsabkommen (FZA) zwischen der Schweiz und der EU geregelt, das seit dem 1. Juni 2002 in Kraft ist. Grenzgänger erhalten den Ausweis G, der die Erwerbstätigkeit in der Schweiz bei Beibehaltung des Wohnsitzes im Ausland genehmigt.',
 "Im Kanton Tessin berichtet USTAT über Grenzgänger aus Italien; Lohnvergleiche hängen weiterhin von Beruf, Erfahrung, Arbeitszeit und Vertrag ab. Ein einzelner Prozentsatz beschreibt nicht alle Branchen.",
 '<h2>Ausweis G: Voraussetzungen, Verfahren und Dokumente</h2>',
 'Der Ausweis G (Grenzgängerbewilligung) berechtigt EU/EFTA-Bürger zur Arbeit in der Schweiz bei Beibehaltung des Wohnsitzes im Heimatland. Grundvoraussetzungen: EU- oder EFTA-Staatsangehörigkeit, Wohnsitz in einer italienischen Gemeinde, Arbeitsvertrag mit Schweizer Arbeitgeber und gültiges Identitätsdokument. Für EU-Bürger mit unbefristetem Vertrag gilt der Ausweis G 5 Jahre und wird automatisch verlängert. Die Bearbeitungszeit beträgt 5-10 Arbeitstage.',
 '<h2>Steuerregime 2026: altes und neues Abkommen im Vergleich</h2>',
 "Die Steuerkategorien ergeben sich aus dem Italien-Schweiz-Abkommen von 2020, nicht allein aus G-Bewilligung oder Einstellungsdatum. Die Übergangsregelung gilt für Personen, die am 17. Juli 2023 oder im Zeitraum vom 31. Dezember 2018 bis zum 17. Juli 2023 die steuerlichen Grenzgängerbedingungen in Tessin, Graubünden oder Wallis erfüllten; eine Mindestbeschäftigungsdauer gibt es nicht. Andere Personen, die die Abkommensdefinition erfüllen, unterliegen dem ordentlichen Regime: Schweizer Quellensteuer zu 80 % des ordentlichen Satzes und italienische Besteuerung mit Anrechnung der Schweizer Steuer. Wohnsitz, amtliche Grenzzonenliste, qualifizierte Arbeit und Rückkehrregeln sind zu prüfen. Siehe die offiziellen FAQ: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 '<h2>Sozialabgaben und Schweizer Vorsorgesystem</h2>',
 'Obligatorische Schweizer Sozialabgaben werden direkt vom Lohn abgezogen. Der Arbeitnehmeranteil an AHV/IV/EO beträgt 5,3 % des Bruttolohns; für die Arbeitslosenversicherung gelten eigene Regeln und eine Lohnobergrenze. Die Altersgutschriften der zweiten Säule (BVG) hängen vom Alter ab und werden auf dem koordinierten Lohn berechnet; die tatsächlichen Beiträge richten sich nach dem Vorsorgeplan. {pension.year.plain} liegt der Säule-3a-Beitragsplafond für Personen mit Anschluss an eine Einrichtung der beruflichen Vorsorge bei CHF {pension.pillar3a.dot}; die steuerliche Behandlung hängt von der Veranlagung ab.',
 '<h2>Krankenversicherung: KVG, Optionsrecht und CMB</h2>',
 'Grenzgänger haben das „Optionsrecht": Sie können zwischen der Schweizer obligatorischen Krankenversicherung (KVG, CHF 306.90-509.40/Monat für Erwachsene ab 26 mit Wohnsitz in Italien, ohne Unfall, BAG 2027) und dem italienischen Nationalen Gesundheitsdienst (SSN) wählen. Die Wahl muss innerhalb von 3 Monaten nach Arbeitsbeginn getroffen werden und kann nicht frei geändert werden; neue Umstände sind mit dem Arbeitskanton zu prüfen. Wer SSN wählt, schliesst oft eine Zusatzversicherung ab (CMB, EUR 50-150/Monat).',
 '<h2>Pendeln und Lebenshaltungskosten: Italien vs. Schweiz</h2>',
 "Pendelkosten hängen von Strecke, Fahrzeug, ÖV-Tarifen, Parkgebühren und Anzahl der Bürotage ab. Berechnen Sie sie anhand aktueller Tarife und Ihrer tatsächlichen Strecke; Wartezeiten variieren je nach Grenzübergang und Datum. Der Eurostat-Preisniveauindex 2025 für den privaten Konsum (EU-Durchschnitt=100) liegt für die Schweiz bei ungefähr 171 und für Italien bei ungefähr 100. Dieser nationale Kaufkraftvergleich enthält keine Stadtmieten und kein persönliches Haushaltsbudget. Quelle: https://ec.europa.eu/eurostat/databrowser/view/tec00120/default/table?lang=en.",
 '<h2>Steuererklärung: Pflichten in Italien und der Schweiz</h2>',
 'In Italien steuerpflichtige Personen müssen die für ihre Situation geltenden Erklärungspflichten erfüllen und können die ausländische Steuer im gesetzlichen Rahmen anrechnen. In der Schweiz sind die Korrektur einer fehlerhaften Quellensteuerberechnung und die nachträgliche ordentliche Veranlagung zu unterscheiden. Steuerliche Grenzgänger im Anwendungsbereich des Italien-Schweiz-Abkommens von 2020 können keine TOU beantragen; Säule 3a, Pendelkosten oder Weiterbildung sind daher nicht automatisch von der Quellensteuer abziehbar. Prüfen Sie Verfahren und Fristen bei der zuständigen Behörde.',
 '<h2>Nützliche Ressourcen und Berechnungstools</h2>',
 'Frontaliere Ticino bietet kostenlose Werkzeuge: Steuersimulator für die Nettoberechnung, Krankenkassenvergleich für 14 KVG-Anbieter, Bankkontenvergleich und Pendelkostenrechner. Offizielle Quellen: BFS/UST (Beschäftigungsstatistik), SECO (Arbeitsmarkt), DFE-TI (Quellensteuertarife), BAG (KVG-Prämien) und italienische Steuerbehörde.',
 ],
 fr: [
 '<h2>Qu\'est-ce qu\'un travailleur frontalier : définition et chiffres</h2>',
 'Un travailleur frontalier (Grenzgänger en allemand, frontaliere en italien) est une personne qui réside dans un État et travaille dans un autre, rentrant à son domicile au moins une fois par semaine. En Suisse, le statut de frontalier est régi par l\'Accord sur la Libre Circulation des Personnes (ALCP) entre la Suisse et l\'UE, en vigueur depuis le 1er juin 2002. Les frontaliers reçoivent le permis G, qui autorise l\'activité professionnelle en Suisse tout en maintenant la résidence à l\'étranger.',
 "Au Tessin, USTAT publie des données sur les frontaliers venant d'Italie ; les comparaisons salariales dépendent du métier, de l'expérience, du temps de travail et du contrat. Un seul pourcentage ne représente pas tous les secteurs.",
 '<h2>Permis G : conditions, procédure et documents</h2>',
 'Le permis G (permis frontalier) autorise un citoyen UE/AELE à travailler en Suisse tout en conservant sa résidence dans son pays. Conditions fondamentales : citoyenneté UE ou AELE, résidence dans une commune italienne, contrat de travail avec un employeur suisse et document d\'identité valide. Pour les citoyens UE en CDI, le permis G est valable 5 ans et renouvelable automatiquement. Le délai de traitement est de 5-10 jours ouvrables.',
 '<h2>Régime fiscal 2026 : ancien et nouvel accord comparés</h2>',
 "Les catégories fiscales découlent de l’accord Italie–Suisse de 2020, et pas du seul permis G ou de la date d’embauche. Le régime transitoire concerne les personnes qui remplissaient les conditions du frontalier fiscal au Tessin, dans les Grisons ou en Valais le 17 juillet 2023 ou entre le 31 décembre 2018 et le 17 juillet 2023 ; aucune durée minimale d’emploi n’est prévue. Les autres personnes qui répondent à la définition de l’accord relèvent du régime ordinaire : impôt suisse à la source à 80 % du taux ordinaire et impôt italien avec crédit pour l’impôt suisse. Résidence, liste officielle des communes frontalières, activité et règles de retour doivent être vérifiées. Consultez les FAQ officielles : https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 '<h2>Cotisations sociales et système de prévoyance suisse</h2>',
 'Les cotisations sociales suisses obligatoires sont prélevées directement sur le salaire. La part salariale AVS/AI/APG représente 5,3 % du salaire brut ; l’assurance-chômage suit ses propres règles et un plafond salarial. Les bonifications de vieillesse du deuxième pilier (LPP) varient selon l’âge et s’appliquent au salaire coordonné ; les cotisations effectives dépendent du plan de prévoyance. En {pension.year.plain}, le plafond de cotisation au pilier 3a est de CHF {pension.pillar3a.space} par an pour les personnes affiliées à une institution de prévoyance professionnelle ; le traitement fiscal dépend de la procédure d’imposition applicable.',
 '<h2>Assurance maladie : LAMal, droit d\'option et CMB</h2>',
 'Les frontaliers bénéficient du « droit d\'option » : ils peuvent choisir entre l\'assurance maladie obligatoire suisse (LAMal, CHF 306.90-509.40/mois pour les adultes dès 26 ans résidant en Italie, sans accident, OFSP 2027) et le Service National de Santé italien (SSN, essentiellement gratuit). Le choix doit être fait dans les 3 mois suivant le début du travail et ne peut pas être modifié librement ; les nouveaux événements sont à vérifier auprès du canton de travail. Ceux qui choisissent le SSN souscrivent souvent une assurance complémentaire (CMB, EUR 50-150/mois).',
 '<h2>Pendularité et coût de la vie : Italie vs Suisse</h2>',
 "Les frais de déplacement dépendent du trajet réel, du véhicule, des tarifs des transports publics, du stationnement et du nombre de jours au bureau. Calculez-les avec les tarifs actuels et votre parcours ; les attentes varient selon le passage et la date. L’indice Eurostat 2025 des prix de la consommation des ménages (moyenne UE=100) situe la Suisse autour de 171 et l’Italie autour de 100. Cette comparaison nationale fondée sur les parités de pouvoir d’achat ne donne ni les loyers par ville ni le budget d’un ménage. Source : https://ec.europa.eu/eurostat/databrowser/view/tec00120/default/table?lang=en.",
 '<h2>Déclaration fiscale : obligations en Italie et en Suisse</h2>',
 'Les personnes imposées en Italie doivent respecter les obligations déclaratives applicables à leur situation et peuvent imputer l’impôt étranger dans les limites prévues par la loi. En Suisse, distinguez la correction d’un calcul erroné de l’impôt à la source de la taxation ordinaire ultérieure. Les frontaliers fiscaux relevant de l’accord Italie–Suisse de 2020 ne peuvent pas demander la TOU : ne présumez donc pas que les versements 3a, les frais de déplacement ou la formation sont déductibles de l’impôt à la source. Vérifiez la procédure et les délais auprès de l’autorité compétente.',
 '<h2>Ressources utiles et outils de calcul</h2>',
 'Frontaliere Ticino offre des outils gratuits : simulateur fiscal pour le calcul du salaire net, comparateur d\'assurance maladie pour 14 assureurs LAMal, comparateur de comptes bancaires et calculateur de frais de pendularité. Sources officielles : OFS/UST (statistiques de l\'emploi), SECO (marché du travail), DFE-TI (barèmes d\'impôt à la source), OFSP (primes LAMal) et l\'Agence des revenus italienne.',
 ],
 },

 // ───── Taxation hub pillar page (P4) ──────────────────────────
 '/guida-tassazione-frontalieri-2026': {
 it: [
 '<h2>Tassazione frontalieri 2026: panoramica del sistema Italia-Svizzera</h2>',
 "Le regole fiscali per i frontalieri derivano dall’accordo Italia–Svizzera del 2020, entrato in vigore il 17 luglio 2023. Le categorie non dipendono soltanto dalla data di assunzione e dal comune: contano la definizione di frontaliere fiscale, i requisiti territoriali e la storia lavorativa. Il regime transitorio è riservato a chi ha soddisfatto i requisiti nel periodo previsto dall’accordo; per gli altri frontalieri qualificati si applica il regime ordinario. Verifica il tuo caso nelle FAQ ufficiali dell’AFC: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 'È vecchio frontaliere chi ha lavorato come dipendente in Ticino, nei Grigioni o in Vallese, anche per poco, tra il 31 dicembre 2018 e il 17 luglio 2023, abitando in un comune italiano che il Cantone di lavoro riconosceva allora come di confine e rientrando di regola ogni giorno. Anche oggi deve abitare in un comune dell’elenco e rientrare di regola ogni giorno; sono ammessi fino a 45 giorni l’anno senza rientro per motivi di lavoro. Il reddito di lavoro svizzero resta tassato esclusivamente in Svizzera. Il 2033 riguarda la fine della compensazione del 40% versata dalla Svizzera all’Italia, non la fine della tassazione esclusiva. Per i nuovi frontalieri che soddisfano i requisiti territoriali e di rientro dell’accordo, la Svizzera applica l’80% dell’ordinaria imposta alla fonte e l’Italia tassa il reddito riconoscendo il credito per le imposte svizzere. L’80% non è una ripartizione del reddito tra Stati. Chi vive fuori dalla fascia dei Comuni ammessi non beneficia automaticamente di questa aliquota ridotta. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte: AFC, accordo e FAQ</a>.',

 '<h2>Accordo Italia-Svizzera del 2020: cosa cambia</h2>',
 'L’accordo è entrato in vigore il 17 luglio 2023 e si applica dal 1° gennaio 2024. Per i nuovi frontalieri introduce la tassazione concorrente e lo scambio annuale di informazioni fiscali; per i vecchi qualificati conserva l’imposizione esclusiva svizzera. Il permesso G e lo status fiscale sono distinti: un permesso non prova da solo l’accesso al regime. Il limite territoriale va verificato nell’elenco ufficiale dei Comuni, insieme al lavoro nella regione di frontiera e al rientro quotidiano di principio. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">AFC / ESTV — FAQ</a>.',
 'Il Protocollo di modifica firmato il 30 maggio e il 6 giugno 2024, in vigore dal 9 febbraio 2026 e applicabile dal 1° gennaio 2024, consente fino al 25% di telelavoro dal domicilio nello Stato di residenza nell\'anno civile, senza modifica dello status. Questa flessibilità è particolarmente rilevante per i settori ICT, finanza e consulenza, dove il lavoro da remoto è diffuso.',

 '<h2>Doppia imposizione fiscale: come evitarla</h2>',
 'La doppia imposizione fiscale si verifica quando lo stesso reddito è tassato sia nel paese in cui è prodotto (Svizzera) sia nel paese di residenza del contribuente (Italia). Per i frontalieri italiani, il rischio è concreto: lavorando in Svizzera maturano redditi da lavoro dipendente su cui la Svizzera applica l\'imposta alla fonte, mentre l\'Italia — in virtù del principio di tassazione mondiale — pretenderebbe di tassare il medesimo reddito come persona residente fiscalmente in Italia. L\'Accordo contro le doppie imposizioni tra Svizzera e Italia (CDI, firmato il 9 marzo 1976 e oggi integrato dall’Accordo del 2020) risolve il problema attraverso due meccanismi combinati: la tassazione concorrente con credito d\'imposta e la franchigia di 10.000 EUR.',
 'Il credito d\'imposta funziona così: l\'IRPEF italiana dovuta sul reddito svizzero viene ridotta di un importo pari all\'imposta alla fonte pagata in Svizzera, fino a concorrenza della quota proporzionale di IRPEF relativa al reddito estero. Il tetto è la quota di imposta italiana netta che corrisponde al rapporto tra reddito estero e reddito complessivo; se una parte dello stipendio è esclusa, come con la franchigia, si riduce in proporzione anche l’imposta estera utilizzabile (art. 165, commi 1 e 10, TUIR; dal 2027 art. 185, commi 1 e 10, D.Lgs. 117/2026). Il credito richiesto non può superare l\'imposta effettivamente pagata in Svizzera. La franchigia di 10.000 EUR si applica preliminarmente: i primi 10.000 EUR del reddito svizzero sono esenti da IRPEF, e il calcolo del credito avviene sulla base residua. Per approfondire il meccanismo, visita la <a class="s-OsohZU" href="/tasse-e-pensione/dichiarazione-redditi/">guida dichiarazione redditi</a>.',
 'Attenzione agli errori tipici: molti frontalieri applicano la franchigia sul netto invece che sul lordo, oppure calcolano il credito d\'imposta senza considerare il rapporto reddito estero/complessivo. Un altro errore frequente è non presentare la dichiarazione italiana pensando di essere esenti come i vecchi frontalieri — i nuovi frontalieri devono sempre dichiarare in Italia. La documentazione da conservare: certificato di salario svizzero (Lohnausweis), ricevute dell\'imposta alla fonte, attestato di residenza italiano. In caso di dubbio rivolgiti a un CAF o a un consulente fiscale.',

 '<h2>Permesso G vs Permesso B: quale conviene fiscalmente</h2>',
 'Il permesso G riguarda il lavoro in Svizzera con residenza all’estero; il permesso B riguarda il soggiorno in Svizzera. Il permesso non determina da solo la residenza fiscale o il trattamento del reddito: occorre valutare le regole nazionali, le convenzioni e, per i frontalieri, i requisiti dell’accordo Italia–Svizzera. Per un confronto pratico, consulta il <a class="s-OsohZU" href="/guida-frontaliere/confronta-permesso-g-vs-b/">confronto permesso G vs B</a> e verifica il tuo status con le autorità competenti.',
 "Non esiste una soglia salariale che stabilisca se la residenza in Italia con G o in Svizzera con B sia più conveniente. Il permesso descrive la situazione di soggiorno, mentre il trattamento fiscale dipende dalla categoria applicabile e dalle circostanze individuali. Confronta reddito, nucleo familiare, comune, abitazione, copertura sanitaria e spostamenti. Verifica requisiti e procedure nelle FAQ ufficiali dell’AFC: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 "Un confronto tra permesso G e B non può fornire un risparmio annuale valido per tutti. Imposte, assicurazione, alloggio, pendolarismo e credito d’imposta dipendono da dati personali e aggiornati; inserisci valori verificabili nel simulatore e controlla il regime fiscale applicabile prima di prendere una decisione.",

 '<h2>Aliquote d\'imposta alla fonte Ticino 2026</h2>',
 "Le aliquote dell’imposta alla fonte dipendono da reddito, stato civile, figli e tabella applicabile e possono cambiare per anno fiscale. Per il calcolo usa le tabelle ufficiali pubblicate dalla Divisione delle contribuzioni del Canton Ticino e verifica quale regime si applica al tuo caso: https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte.",
 "<p>Il Canton Ticino pubblica tabelle distinte per vecchi e nuovi frontalieri fiscali e per la situazione familiare. Le aliquote variano secondo categoria, periodo fiscale e tabella applicabile: consulta la <a href=\"https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte\" rel=\"noopener\">pagina ufficiale delle tabelle d’imposta alla fonte</a>, senza applicare un’unica percentuale a tutti i casi.</p>",
 "<p class=\"s-3DDKBR\">Per i nuovi frontalieri il Canton Ticino pubblica tabelle specifiche (R, S, T e U), distinte dalle tabelle del regime transitorio. Verifica la tabella ufficiale e la tua classificazione fiscale prima di stimare la trattenuta.</p>",

 '<h2>Deduzioni fiscali: cosa verificare</h2>',
 'Per il reddito svizzero, distingui una correzione di una trattenuta errata dalla tassazione ordinaria ulteriore (TOU). I frontalieri fiscali coperti dall’accordo Italia–Svizzera del 2020 non possono chiedere la TOU; non possono quindi presumere deduzioni svizzere ulteriori per pilastro 3a, trasporto o formazione attraverso quella procedura. Verifica con la Divisione delle contribuzioni la procedura applicabile al tuo status. Fonte: <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">FAQ ufficiali AFC</a>.',
 'In Italia, franchigie, deduzioni e detrazioni dipendono dalla norma applicabile, dal tipo di reddito, dalla situazione familiare e dai documenti. Il permesso G o la sola qualifica di nuovo frontaliere non garantiscono tutte le agevolazioni. Consulta le istruzioni dell’Agenzia delle Entrate per l’anno della dichiarazione e verifica il credito per le imposte svizzere.',
 'Non esiste un risparmio fiscale standard valido per un reddito di CHF 80.000. Usa il <a class="s-OsohZU" href="/calcola-stipendio/simula-busta-paga/">simulatore busta paga</a> come stima con dati aggiornati e fai verificare il regime, le deduzioni e il risultato da una fonte competente.',

 '<h2>Casi particolari: telelavoro e pensionati</h2>',
 'Il telelavoro transfrontaliero è uno degli ambiti più dinamici della fiscalità dei frontalieri. Il Protocollo di modifica firmato il 30 maggio e il 6 giugno 2024, in vigore dal 9 febbraio 2026 e applicabile dal 1° gennaio 2024, consente fino al 25% dell\'attività dal domicilio nello Stato di residenza nel corso dell\'anno civile, senza modifiche allo statuto di frontaliere. Il Protocollo non disciplina le conseguenze oltre il 25% né eventuali obblighi di registro del datore: vanno verificati caso per caso.',
 'I pensionati: le rendite e i capitali AVS e LPP percepiti da chi abita in Italia sono tassati in Italia con un’imposta del 5% (art. 76 L. 413/1991; dal 2027 art. 37 dell’allegato al D.Lgs. 33/2025). Il regime dei vecchi frontalieri riguarda solo lo stipendio, non queste prestazioni.',

 '<h2>Errori fiscali comuni: cosa evitare</h2>',
 'Per ridurre gli errori, identifica lo status fiscale secondo l’accordo del 2020: permesso, data di assunzione o distanza dal confine, presi singolarmente, non bastano a determinare il regime. Verifica i requisiti per l’eventuale franchigia italiana e per il credito d’imposta usando le istruzioni ufficiali dell’anno di dichiarazione.',
 'Per il reddito svizzero, i frontalieri fiscali coperti dall’accordo non possono chiedere la TOU (FAQ 5.3 AFC). Una correzione di una trattenuta errata segue una procedura diversa; non presumere deduzioni automatiche per 3a, trasporto o formazione dall’imposta alla fonte. Verifica termini e procedura con il Cantone.',
 'Per la dichiarazione italiana, conserva certificati di salario e attestazioni delle imposte e verifica gli obblighi di dichiarazione, credito e monitoraggio patrimoniale applicabili al tuo caso. Importi, scadenze e conseguenze dipendono dalla norma e dall’anno: evita stime standard e consulta le fonti ufficiali o un professionista.',

 '<h2>FAQ avanzate: domande dai frontalieri</h2>',
 '<p><strong>D1. Come si determina il regime fiscale?</strong> Non dipende solo dalla data di assunzione o dalla distanza dal confine. Per il regime transitorio occorre verificare l’attività da frontaliere fiscale nel periodo qualificante, il Cantone, il Comune ammesso e le regole di rientro previste dall’accordo. Consulta le FAQ ufficiali AFC.</p>',
 '<p><strong>D2. Cosa cambia quando termina il lavoro o inizia la pensione?</strong> La fiscalità del salario durante l’impiego e quella delle prestazioni pensionistiche sono distinte. Non dedurre automaticamente l’estensione o la cessazione del regime transitorio dalla data di pensionamento: verifica la convenzione, il tipo di prestazione e lo status fiscale.</p>',
 '<p><strong>D3. Il part-time modifica il regime fiscale?</strong> Il part-time cambia il reddito e può cambiare le trattenute, ma da solo non determina la categoria fiscale. I versamenti 3a o le spese di trasporto non riducono automaticamente l’imposta alla fonte; verifica il trattamento con l’autorità competente.</p>',
 '<p><strong>D4. Posso dedurre le spese del mutuo italiano se ho il permesso G?</strong> Finché sei residente fiscale in Italia valgono le deduzioni e detrazioni IRPEF che ti spettano, alle condizioni e nei limiti di legge dell’anno (per gli interessi del mutuo sull’abitazione principale: 19% fino a 4.000 euro): controllali nelle istruzioni del 730 o del modello Redditi.</p>',
 '<p><strong>D5. Cosa succede se durante l’anno trasferisco la residenza dall’Italia alla Svizzera?</strong> La Convenzione tra Svizzera e Italia (art. 4, par. 4) divide l’anno alla data del trasferimento definitivo del domicilio: conta il trasferimento, non la sola iscrizione all’AIRE. Per le dichiarazioni dell’anno fatti assistere da un consulente.</p>',
 '<p><strong>D6. Se perdo il lavoro in Svizzera, chi paga la disoccupazione?</strong> Chi abita in Italia ed è disoccupato del tutto chiede la NASpI all’INPS, con il documento U1: non riceve l’indennità svizzera (Regolamento CE 883/2004, art. 65).</p>',
 '<p><strong>D7. Se ho un conto corrente svizzero, devo dichiararlo in Italia?</strong> Di regola no: chi lavora in modo continuativo in zona di frontiera non deve segnalare i conti e gli investimenti che ha nel Paese in cui lavora. Secondo le istruzioni dell\'Agenzia delle Entrate, l\'esonero vale solo se hai lavorato lì per la maggior parte dell\'anno e se, entro sei mesi dalla fine del lavoro, non hai più quelle attività all\'estero: altrimenti dichiari tutto l\'anno. Per il conto dove ricevi lo stipendio, e solo per quelle somme, la legge lo estende al coniuge e ai familiari di primo grado del titolare, come genitori e figli, se sono cointestatari o hanno una procura o una delega. Il quadro RW (quadro W nel 730) serve comunque per l\'IVAFE: 34,20 euro l\'anno per conto, se la giacenza media presso lo stesso intermediario supera 5.000 euro. Chi è obbligato a segnalare un conto e non lo fa paga dal 3% al 15% degli importi non dichiarati.</p>',
 '<p><strong>D8. Posso dedurre in Svizzera i contributi 3a o a un fondo pensione italiano?</strong> I frontalieri fiscali coperti dall’accordo Italia–Svizzera del 2020 non possono chiedere la TOU. Non presumere che i versamenti 3a o ai fondi italiani siano deducibili dall’imposta svizzera alla fonte; verifica il trattamento applicabile al tuo status con le autorità competenti.</p>',
 '<p><strong>D9. Come si gestisce la tassazione dei bonus e delle stock option?</strong> I bonus sono trattati come salario ordinario: assoggettati a imposta alla fonte svizzera e dichiarati in Italia con credito d\'imposta e franchigia. Le stock option invece sono tassate al momento dell\'esercizio con regole complesse (art. 51 c. 2 TUIR per le assegnazioni, art. 15 CDI per redditi da lavoro). Consigliata consulenza specializzata.</p>',
 '<p>È vecchio frontaliere chi ha lavorato come dipendente in Ticino, nei Grigioni o in Vallese, anche per poco, tra il 31 dicembre 2018 e il 17 luglio 2023, abitando in un comune italiano che il Cantone di lavoro riconosceva allora come di confine e rientrando di regola ogni giorno. Anche oggi deve abitare in un comune dell’elenco e rientrare di regola ogni giorno; sono ammessi fino a 45 giorni l’anno senza rientro per motivi di lavoro. Il reddito di lavoro svizzero resta tassato esclusivamente in Svizzera. Il 2033 riguarda la fine della compensazione del 40% versata dalla Svizzera all’Italia, non la fine della tassazione esclusiva. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte: AFC, accordo e FAQ</a>.</p>',
 '<p class="s-JBVO9H">Fonti normative: <a class="s-OsohZU" href="https://www.estv.admin.ch" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it" rel="noopener">Agenzia delle Entrate</a> · Accordo CH-IT 23.12.2020 (RS 0.642.045.43) · L. 83/2023 · L. 147/2013 art. 1 c. 175 (dal 2027 art. 217 D.Lgs. 117/2026) · L. 213/2023 art. 1 cc. 237-239 · Protocollo di modifica 30.5/6.6.2024 (RU 2026 104) · Convenzione CH-IT RS 0.672.945.41 art. 4 · Reg. (CE) 883/2004 art. 65 · TUIR art. 165 (dal 2027 art. 185 D.Lgs. 117/2026) · L. 413/1991 art. 76 (dal 2027 D.Lgs. 33/2025) · DPR 600/1973 · D.Lgs. 471/1997.</p>',
 ],
 en: [
 '<h2>Cross-border worker taxation 2026: Italy-Switzerland system overview</h2>',
 "Tax rules for cross-border workers follow the 2020 Italy–Switzerland agreement, which entered into force on 17 July 2023. The categories are not determined only by hiring date and municipality: the fiscal-worker definition, border-zone requirements and work history matter. The transitional regime is for people who met the agreement’s requirements during the qualifying period; other qualifying cross-border workers fall under the ordinary regime. Check your circumstances in the official Swiss tax authority FAQs: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 'You count as an “old” cross-border worker if you were employed in Ticino, Graubünden or Valais, even briefly, between 31 December 2018 and 17 July 2023 while living in an Italian municipality that the canton where you worked recognised as a border municipality at the time and, as a rule, returning home every day. You must still live in a listed municipality and, as a rule, return home daily; up to 45 days a year without returning are allowed for work reasons. Swiss employment income remains taxable exclusively in Switzerland. The 2033 deadline ends the 40% compensation paid by Switzerland to Italy, not exclusive Swiss taxation. For new workers meeting the agreement’s residence and return requirements, Switzerland levies 80% of the ordinary withholding tax and Italy taxes the income with credit for Swiss tax. The 80% is not an allocation of income between countries. Residence outside the qualifying municipality zone does not automatically qualify for the reduced Swiss rate. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source: FTA agreement and FAQ</a>.',

 '<h2>The 2020 Italy-Switzerland Agreement: what changed</h2>',
 'The agreement entered into force on 17 July 2023 and applies from 1 January 2024. It introduces concurrent taxation and annual tax-information exchange for new workers while preserving exclusive Swiss taxation for eligible old workers. A G permit and tax status are distinct: the permit alone does not establish eligibility. Check the official municipality list, employment in the border region and the requirement to return home daily in principle. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">AFC / ESTV — FAQ</a>.',
 'The Amending Protocol signed on 30 May and 6 June 2024, in force since 9 February 2026 and applicable from 1 January 2024, allows up to 25% telework from home in the state of residence during the calendar year, without changing cross-border status. This flexibility is especially relevant for ICT, finance, and consulting sectors, where remote work is widespread.',

 '<h2>Avoiding double taxation</h2>',
 'Double taxation occurs when the same income is taxed both in the country where it is earned (Switzerland) and in the country where the taxpayer resides (Italy). For Italian cross-border workers this risk is concrete: Switzerland applies withholding tax on employment income, while Italy — under the worldwide taxation principle — would also claim the right to tax the same income as a tax-resident individual. The Double Taxation Convention between Switzerland and Italy (DTA, signed 9 March 1976, now integrated by the 2020 Agreement) solves this problem via two combined mechanisms: concurrent taxation with a foreign tax credit, and the EUR 10,000 exemption.',
 'The foreign tax credit works as follows: Italian IRPEF owed on Swiss income is reduced by the Swiss withholding tax actually paid, up to a cap equal to the proportional IRPEF share on foreign income. The cap is the share of net Italian income tax matching the ratio of foreign income to total income; if part of the salary is excluded, as with the allowance, the usable foreign tax is reduced in proportion (art. 165(1) and (10) TUIR; from 2027 art. 185(1) and (10) of Legislative Decree 117/2026). The credit cannot exceed the tax actually paid in Switzerland. The EUR 10,000 exemption applies first: the first EUR 10,000 of Swiss income is exempt from IRPEF, and the tax credit computation occurs on the residual base. Common mistakes include applying the exemption to net instead of gross income, or computing the credit ignoring the foreign/total income ratio. New cross-border workers must always file an Italian return — unlike old cross-border workers.',
 'Documents to retain: Swiss salary certificate (Lohnausweis), withholding tax receipts, Italian residence certificate. If in doubt, ask a tax adviser.',

 '<h2>G permit vs B permit: tax implications</h2>',
 'The G permit covers work in Switzerland while living abroad; the B permit covers residence in Switzerland. A permit alone does not determine tax residence or income-tax treatment: national rules, tax treaties and, for cross-border workers, the Italy–Switzerland agreement must be assessed. See the <a href="/guida-frontaliere/confronta-permesso-g-vs-b/">G vs B comparison</a> and verify your status with the competent authorities.',
 "There is no salary threshold that determines whether living in Italy with a G permit or in Switzerland with a B permit is more economical. A permit describes residence status; tax treatment depends on the applicable category and individual circumstances. Compare income, household, municipality, housing, health coverage and commuting. Check eligibility and procedures in the official Swiss tax authority FAQs: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",

 '<h2>Withholding tax rates Ticino 2026</h2>',
 "Withholding-tax rates depend on income, marital status, dependent children and the applicable table, and can change by tax year. Use the official tables published by the Ticino Tax Division and verify which regime applies to your circumstances: https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte.",

 '<h2>Tax deductions: what to verify</h2>',
 'For Swiss employment income, distinguish correcting an erroneous withholding-tax calculation from supplementary ordinary taxation (TOU). Fiscal cross-border workers covered by the 2020 Italy–Switzerland agreement cannot request TOU, so they must not assume that this procedure allows extra deductions for pillar 3a, commuting, or training. Check the procedure that applies to your status with the cantonal tax authority. Official source: <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">FTA FAQs</a>.',
 'In Italy, exemptions, deductions and tax credits depend on the applicable law, income type, household circumstances and supporting documents. A G permit or the label “new cross-border worker” does not guarantee every tax benefit. Check the Revenue Agency instructions for the relevant tax year and verify any credit for Swiss tax paid.',
 'There is no standard tax saving for a CHF 80,000 salary. Use the <a class="s-OsohZU" href="/calcola-stipendio/simula-busta-paga/">salary calculator</a> only as an estimate based on current inputs, and verify the regime, deductions and result with a qualified source.',

 '<h2>Special cases: telework and retirees</h2>',
 'Cross-border teleworking is one of the most dynamic areas of cross-border taxation. The Amending Protocol signed on 30 May and 6 June 2024, in force since 9 February 2026 and applicable from 1 January 2024, allows up to 25% of activity from home in the state of residence during the calendar year, without changing cross-border status. The Protocol does not regulate what happens above 25% or any employer record-keeping duties: check these case by case.',
 'Retirees: AVS and LPP pensions and lump sums received by people living in Italy are taxed in Italy at 5% (art. 76 of Law 413/1991; from 2027 art. 37 of the annex to Legislative Decree 33/2025). The old cross-border worker regime covers only salary, not these benefits.',

 '<h2>Common tax mistakes to avoid</h2>',
 'To reduce errors, determine tax status under the 2020 agreement: a permit, hiring date or distance from the border alone does not establish the applicable regime. Check eligibility for any Italian exemption and foreign tax credit against the official instructions for the tax year.',
 'For Swiss employment income, fiscal cross-border workers covered by the agreement cannot request TOU (FTA FAQ 5.3). Correcting an erroneous withholding calculation follows a different procedure; do not assume automatic deductions for pillar 3a, commuting or training from source tax. Check the current process and deadlines with the canton.',
 'For the Italian return, keep salary certificates and tax statements and verify the filing, credit and foreign-asset reporting obligations that apply to your case. Amounts, deadlines and consequences depend on the law and tax year; avoid standard estimates and consult official guidance or a qualified adviser.',

 '<h2>Advanced FAQ: questions from cross-border workers</h2>',
 '<p><strong>Q1. How is the applicable tax regime determined?</strong> It is not determined by hiring date or distance from the border alone. Transitional status requires checking the qualifying fiscal cross-border work, canton, eligible municipality and return-home rules under the agreement. See the official FTA FAQs.</p>',
 '<p><strong>Q2. What changes when employment ends or retirement starts?</strong> Tax treatment of salary during employment and pension benefits is governed separately. Do not infer that transitional status automatically continues or ends on the retirement date; check the applicable treaty, benefit type and tax status.</p>',
 '<p><strong>Q3. Does part-time work change the tax regime?</strong> Part-time work changes income and may change withholding, but it does not by itself determine the tax category. Pillar 3a contributions or commuting expenses do not automatically reduce source tax; confirm the treatment with the competent authority.</p>',
 '<p><strong>Q4. Can I deduct my Italian mortgage with a G permit?</strong> While you are tax resident in Italy, the IRPEF deductions and tax reliefs you qualify for apply, subject to that year’s legal conditions and limits (for mortgage interest on your main home: 19% up to EUR 4,000): check the 730 or Redditi instructions.</p>',
 '<p><strong>Q5. What if I move my residence from Italy to Switzerland during the year?</strong> The Switzerland-Italy double taxation convention (art. 4(4)) splits the year at the date of the permanent move of your domicile: the move counts, not the AIRE registration alone. Get advice for that year’s returns.</p>',
 '<p><strong>Q6. If I lose my job in Switzerland, who pays unemployment benefit?</strong> A wholly unemployed person living in Italy applies to INPS for NASpI with the U1 form and does not receive Swiss unemployment benefit (Regulation (EC) 883/2004, art. 65).</p>',
 '<p><strong>Q7. If I hold a Swiss bank account, must I declare it in Italy?</strong> As a rule, no: people who work continuously in a border area do not have to report the accounts and investments they hold in the country where they work. According to the Italian tax agency\'s instructions, the exemption applies only if you worked there for most of the year and if, within six months of the end of the job, you no longer hold those assets abroad: otherwise you declare the whole year. For the account your salary is paid into, and only for those sums, the law extends it to the holder\'s spouse and first-degree relatives, such as parents and children, if they are joint holders or have a power of attorney. Section RW (section W in form 730) is still needed for the IVAFE tax: €34.20 a year per account, if the average balance with the same intermediary exceeds €5,000. Anyone who has to report an account and does not do so pays 3% to 15% of the undeclared amounts.</p>',
 '<p><strong>Q8. Can I deduct pillar 3a or Italian pension contributions in Switzerland?</strong> Fiscal cross-border workers covered by the 2020 Italy–Switzerland agreement cannot request TOU. Do not assume that 3a or Italian pension contributions are deductible from Swiss withholding tax; check the treatment for your status with the competent authorities.</p>',
 '<p><strong>Q9. How are bonuses and stock options taxed?</strong> Bonuses are treated as ordinary salary: subject to Swiss withholding tax and declared in Italy with credit and exemption. Stock options instead are taxed at exercise with complex rules (art. 51 para. 2 TUIR for grants, art. 15 DTA for employment income). Specialist advice recommended.</p>',
 '<p>You count as an “old” cross-border worker if you were employed in Ticino, Graubünden or Valais, even briefly, between 31 December 2018 and 17 July 2023 while living in an Italian municipality that the canton where you worked recognised as a border municipality at the time and, as a rule, returning home every day. You must still live in a listed municipality and, as a rule, return home daily; up to 45 days a year without returning are allowed for work reasons. Swiss employment income remains taxable exclusively in Switzerland. The 2033 deadline ends the 40% compensation paid by Switzerland to Italy, not exclusive Swiss taxation. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source: FTA agreement and FAQ</a>.</p>',
 '<p class="s-JBVO9H">Sources: <a class="s-OsohZU" href="https://www.estv.admin.ch" rel="noopener">Swiss Federal Tax Administration (AFC)</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it" rel="noopener">Italian Revenue Agency</a> · CH-IT Agreement 23.12.2020 (RS 0.642.045.43) · Italian Law 83/2023 · Law 147/2013 art. 1 para. 175 (from 2027 art. 217 Legislative Decree 117/2026) · Law 213/2023 art. 1 paras. 237-239 · Amending Protocol 30.5/6.6.2024 (RU 2026 104) · CH-IT double taxation convention RS 0.672.945.41 art. 4 · Reg. (EC) 883/2004 art. 65 · TUIR art. 165 (from 2027 art. 185 Legislative Decree 117/2026) · Law 413/1991 art. 76 (from 2027 Legislative Decree 33/2025).</p>',
 ],
 de: [
 '<h2>Besteuerung Grenzgänger 2026: Überblick Italien-Schweiz</h2>',
 "Die Steuerregeln für Grenzgänger beruhen auf dem Italien-Schweiz-Abkommen von 2020, das am 17. Juli 2023 in Kraft trat. Die Kategorien richten sich nicht nur nach Einstellungsdatum und Gemeinde: Entscheidend sind die steuerliche Grenzgängerdefinition, die Grenzzonenanforderungen und die Erwerbsbiografie. Die Übergangsregelung gilt für Personen, die die Abkommensvoraussetzungen im maßgeblichen Zeitraum erfüllten; andere qualifizierte Grenzgänger fallen unter das ordentliche Regime. Prüfen Sie Ihren Fall anhand der offiziellen FAQ: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 'Als „alter“ Grenzgänger gilt, wer zwischen dem 31. Dezember 2018 und dem 17. Juli 2023, auch nur kurz, im Tessin, in Graubünden oder im Wallis angestellt war, in einer italienischen Gemeinde wohnte, die der Arbeitskanton damals als Grenzgemeinde anerkannte, und in der Regel täglich nach Hause zurückkehrte. Auch heute muss die Person in einer Gemeinde der Liste wohnen und in der Regel täglich zurückkehren; bis zu 45 Tage pro Jahr ohne Rückkehr sind aus beruflichen Gründen erlaubt. Der Schweizer Arbeitslohn bleibt ausschliesslich in der Schweiz steuerpflichtig. 2033 endet die Ausgleichszahlung von 40% an Italien, nicht die ausschliessliche Schweizer Besteuerung. Bei neuen Grenzgängern, die Wohnsitz- und Rückkehrvoraussetzungen des Abkommens erfüllen, erhebt die Schweiz 80% der ordentlichen Quellensteuer; Italien besteuert das Einkommen unter Anrechnung der Schweizer Steuer. Die 80% sind keine Aufteilung des Einkommens zwischen den Staaten. Ein Wohnsitz ausserhalb der zugelassenen Gemeinden berechtigt nicht automatisch zum reduzierten Schweizer Satz. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Quelle: ESTV, Abkommen und FAQ</a>.',

 '<h2>Das Abkommen Italien-Schweiz von 2020: Änderungen</h2>',
 'Das Abkommen trat am 17. Juli 2023 in Kraft und wird seit dem 1. Januar 2024 angewendet. Für neue Grenzgänger führt es konkurrierende Besteuerung und jährlichen Steuerinformationsaustausch ein; für qualifizierte alte Grenzgänger bleibt die ausschliessliche Schweizer Besteuerung erhalten. G-Bewilligung und Steuerstatus sind verschieden. Massgeblich sind die amtliche Gemeindeliste, die Beschäftigung in der Grenzregion und grundsätzlich tägliche Rückkehr. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">AFC / ESTV — FAQ</a>.',
 'Das am 30. Mai und 6. Juni 2024 unterzeichnete Änderungsprotokoll, seit dem 9. Februar 2026 in Kraft und ab dem 1. Januar 2024 anwendbar, erlaubt bis zu 25 % Telearbeit vom Wohnsitz im Ansässigkeitsstaat im Kalenderjahr, ohne Änderung des Status. Diese Flexibilität ist besonders für ICT, Finanzen und Beratung relevant, wo Remote-Arbeit verbreitet ist.',

 '<h2>Doppelbesteuerung vermeiden</h2>',
 'Doppelbesteuerung entsteht, wenn dasselbe Einkommen sowohl im Quellenland (Schweiz) als auch im Wohnsitzland (Italien) besteuert wird. Für italienische Grenzgänger ist das Risiko konkret: Die Schweiz erhebt Quellensteuer auf Einkommen aus unselbständiger Tätigkeit, während Italien nach dem Welteinkommensprinzip dieselbe Einkunft als steuerlich ansässige Person besteuern würde. Das Doppelbesteuerungsabkommen (DBA, unterzeichnet 9. März 1976, jetzt durch das Abkommen von 2020 ergänzt) löst das Problem durch zwei kombinierte Mechanismen: konkurrierende Besteuerung mit ausländischer Steuergutschrift und den EUR-10.000-Freibetrag.',
 'Die ausländische Steuergutschrift funktioniert so: Die auf Schweizer Einkommen geschuldete italienische IRPEF wird um die tatsächlich bezahlte Schweizer Quellensteuer reduziert, bis zu einer Obergrenze, die dem proportionalen IRPEF-Anteil auf ausländisches Einkommen entspricht. Die Obergrenze ist der Anteil der italienischen Netto-Einkommensteuer, der dem Verhältnis von ausländischem Einkommen zu Gesamteinkommen entspricht; ist ein Teil des Lohns ausgenommen, wie beim Freibetrag, sinkt auch die anrechenbare ausländische Steuer anteilig (Art. 165 Abs. 1 und 10 TUIR; ab 2027 Art. 185 Abs. 1 und 10 D.Lgs. 117/2026). Die Gutschrift kann nicht höher sein als die in der Schweiz bezahlte Steuer. Der EUR-10.000-Freibetrag wird zuerst angewendet: Die ersten 10.000 EUR des Schweizer Einkommens sind IRPEF-frei, und die Gutschriftberechnung erfolgt auf der Restbasis. Neue Grenzgänger müssen immer eine italienische Steuererklärung einreichen.',

 '<h2>G-Ausweis vs. B-Ausweis: steuerliche Auswirkungen</h2>',
 'Die Wahl zwischen G-Ausweis (Grenzgänger) und B-Ausweis (Niederlassung) hat tiefgreifende steuerliche Folgen über die blosse Einkommensbesteuerung hinaus. Der G-Ausweis behält die italienische Steueransässigkeit: Besteuerung in Italien für das Welteinkommen, aber mit Nutzung der Steuergutschrift und des Freibetrags für Schweizer Einkommen. Der B-Ausweis verlegt die steuerliche Ansässigkeit in die Schweiz: ausschliesslich Schweizer Besteuerung für Erwerbs- und die meisten anderen Einkommen, mit Ausnahmen für italienische Immobilieneinkünfte (weiterhin in Italien besteuert).',
 "Es gibt keine Gehaltsschwelle, die festlegt, ob ein Wohnsitz in Italien mit G- oder in der Schweiz mit B-Bewilligung günstiger ist. Die Bewilligung beschreibt den Aufenthaltsstatus; die steuerliche Behandlung richtet sich nach der anwendbaren Kategorie und den persönlichen Umständen. Vergleichen Sie Einkommen, Haushalt, Gemeinde, Wohnung, Krankenversicherung und Arbeitsweg. Prüfen Sie Anspruch und Verfahren in den offiziellen FAQ der Schweizer Steuerverwaltung: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",

 '<h2>Quellensteuersätze Tessin 2026</h2>',
 "Die Quellensteuersätze richten sich nach Einkommen, Zivilstand, unterhaltsberechtigten Kindern und der anwendbaren Tabelle und können sich je Steuerjahr ändern. Verwenden Sie die offiziellen Tabellen der Steuerverwaltung des Kantons Tessin und prüfen Sie, welches Regime für Ihren Fall gilt: https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte.",

 '<h2>Steuerabzüge: was zu prüfen ist</h2>',
 'Bei Schweizer Erwerbseinkommen ist eine Korrektur einer fehlerhaften Quellensteuerberechnung von der nachträglichen ordentlichen Veranlagung (NOV/TOU) zu unterscheiden. Steuerliche Grenzgänger im Anwendungsbereich des Italien-Schweiz-Abkommens von 2020 können keine TOU beantragen und dürfen daher keine zusätzlichen Abzüge für Säule 3a, Pendelkosten oder Weiterbildung über dieses Verfahren voraussetzen. Prüfen Sie das für Ihren Status geltende Verfahren bei der kantonalen Steuerbehörde. Offizielle Quelle: <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">ESTV-FAQ</a>.',
 'In Italien hängen Freibeträge, Abzüge und Steuergutschriften vom anwendbaren Recht, der Einkommensart, der Familiensituation und den Belegen ab. Der G-Ausweis oder die Bezeichnung „neuer Grenzgänger“ garantiert nicht jede Steuervergünstigung. Prüfen Sie die Hinweise der Agenzia delle Entrate für das betreffende Steuerjahr und die Anrechnung der Schweizer Steuer.',
 'Eine pauschale Steuerersparnis für CHF 80.000 Einkommen gibt es nicht. Verwenden Sie den <a class="s-OsohZU" href="/calcola-stipendio/simula-busta-paga/">Lohnrechner</a> als Schätzung mit aktuellen Angaben und lassen Sie Steuerstatus, Abzüge und Ergebnis bei einer zuständigen Stelle überprüfen.',

 '<h2>Sonderfälle: Telearbeit und Rentner</h2>',
 'Die grenzüberschreitende Telearbeit ist einer der dynamischsten Bereiche der Grenzgängerbesteuerung. Das am 30. Mai und 6. Juni 2024 unterzeichnete Änderungsprotokoll, seit dem 9. Februar 2026 in Kraft und ab dem 1. Januar 2024 anwendbar, erlaubt bis zu 25 % der Tätigkeit vom Wohnsitz im Ansässigkeitsstaat im Kalenderjahr, ohne Änderung des Status. Was über 25 % gilt und allfällige Aufzeichnungspflichten des Arbeitgebers regelt das Protokoll nicht: Das ist im Einzelfall zu prüfen.',
 'Rentner: AHV- und BVG-Renten und -Kapitalleistungen an Personen mit Wohnsitz in Italien werden in Italien mit 5 % besteuert (Art. 76 Gesetz 413/1991; ab 2027 Art. 37 des Anhangs zum D.Lgs. 33/2025). Die Regelung für alte Grenzgänger betrifft nur den Lohn, nicht diese Leistungen.',

 '<h2>Häufige Fehler vermeiden</h2>',
 'Um Fehler zu vermeiden, bestimmen Sie den Steuerstatus nach dem Abkommen von 2020: Bewilligung, Einstellungsdatum oder Entfernung zur Grenze allein legen das Regime nicht fest. Prüfen Sie mögliche italienische Freibeträge und die Steuergutschrift anhand der offiziellen Hinweise für das Steuerjahr.',
 'Für Schweizer Erwerbseinkommen können steuerliche Grenzgänger im Anwendungsbereich des Abkommens keine TOU beantragen (ESTV-FAQ 5.3). Die Korrektur einer fehlerhaften Quellensteuerberechnung folgt einem anderen Verfahren; setzen Sie keine automatischen Abzüge für Säule 3a, Pendelkosten oder Weiterbildung von der Quellensteuer voraus. Fragen Sie beim Kanton nach Verfahren und Fristen.',
 'Für die italienische Erklärung bewahren Sie Lohnausweis und Steuerbescheinigungen auf und prüfen Sie die für Ihren Fall geltenden Erklärungs-, Anrechnungs- und Meldepflichten für Auslandsvermögen. Beträge, Fristen und Folgen richten sich nach Gesetz und Steuerjahr; vermeiden Sie pauschale Schätzungen und konsultieren Sie offizielle Hinweise oder eine Fachperson.',

 '<h2>Erweiterte FAQ: Fragen von Grenzgängern</h2>',
 '<p><strong>F1. Wie wird das anwendbare Steuerregime bestimmt?</strong> Es hängt nicht allein vom Einstellungsdatum oder von der Entfernung zur Grenze ab. Für den Übergangsstatus sind die qualifizierende Tätigkeit als steuerlicher Grenzgänger, der Kanton, die zugelassene Gemeinde und die Rückkehrregeln des Abkommens zu prüfen. Siehe die offiziellen ESTV-FAQ.</p>',
 '<p><strong>F2. Was ändert sich bei Ende der Arbeit oder beim Rentenbeginn?</strong> Die Besteuerung des Lohns während der Beschäftigung und diejenige von Rentenleistungen sind getrennt geregelt. Leiten Sie nicht allein aus dem Rentendatum ab, dass der Übergangsstatus automatisch weitergilt oder endet; prüfen Sie Abkommen, Leistungsart und Steuerstatus.</p>',
 '<p><strong>F3. Ändert Teilzeitarbeit das Steuerregime?</strong> Teilzeitarbeit verändert das Einkommen und kann die Quellensteuer beeinflussen, bestimmt aber nicht allein die Steuerkategorie. Säule-3a-Beiträge oder Pendelkosten senken die Quellensteuer nicht automatisch; prüfen Sie die Behandlung bei der zuständigen Behörde.</p>',
 '<p><strong>F4. Kann ich meine italienische Hypothek mit G-Ausweis abziehen?</strong> Solange Sie in Italien steuerlich ansässig sind, gelten die IRPEF-Abzüge, auf die Sie Anspruch haben, zu den Bedingungen und Grenzen des jeweiligen Jahres (Hypothekarzinsen für die Hauptwohnung: 19 % bis 4.000 Euro): siehe die Anleitung zum 730 oder zum Modell Redditi.</p>',
 '<p><strong>F5. Was passiert, wenn ich während des Jahres von Italien in die Schweiz umziehe?</strong> Das Doppelbesteuerungsabkommen Schweiz-Italien (Art. 4 Abs. 4) teilt das Jahr am Tag der endgültigen Verlegung des Wohnsitzes: Massgeblich ist der Umzug, nicht allein die AIRE-Eintragung. Für die Erklärungen dieses Jahres lassen Sie sich beraten.</p>',
 '<p><strong>F6. Wer zahlt, wenn ich die Stelle in der Schweiz verliere?</strong> Wer in Italien wohnt und vollarbeitslos ist, beantragt die NASpI beim INPS mit dem Formular U1 und erhält keine Schweizer Arbeitslosenentschädigung (Verordnung (EG) 883/2004, Art. 65).</p>',
 '<p><strong>F7. Muss ich ein Schweizer Bankkonto in Italien deklarieren?</strong> In der Regel nein: Wer dauerhaft im Grenzgebiet arbeitet, muss Konten und Anlagen im Arbeitsland nicht melden. Laut der Anleitung der italienischen Steuerbehörde gilt die Befreiung nur, wenn Sie den grössten Teil des Jahres dort gearbeitet haben und diese Vermögenswerte innert sechs Monaten nach Ende der Arbeit nicht mehr im Ausland halten: Sonst deklarieren Sie das ganze Jahr. Für das Lohnkonto, und nur für diese Beträge, dehnt das Gesetz sie auf den Ehepartner und die Verwandten ersten Grades des Inhabers aus, zum Beispiel Eltern und Kinder, wenn sie Mitinhaber sind oder eine Vollmacht haben. Der Abschnitt RW (Abschnitt W im Formular 730) ist trotzdem nötig für die Steuer IVAFE: 34,20 Euro pro Jahr und Konto, wenn das durchschnittliche Guthaben beim selben Finanzintermediär 5000 Euro übersteigt. Wer ein Konto melden muss und es nicht tut, zahlt 3 % bis 15 % der nicht deklarierten Beträge.</p>',
 '<p><strong>F8. Kann ich Säule-3a- oder italienische Vorsorgebeiträge in der Schweiz abziehen?</strong> Steuerliche Grenzgänger im Anwendungsbereich des Italien-Schweiz-Abkommens von 2020 können keine TOU beantragen. Setzen Sie daher nicht voraus, dass 3a- oder italienische Vorsorgebeiträge von der Schweizer Quellensteuer abgezogen werden; prüfen Sie die Behandlung Ihres Status bei den zuständigen Behörden.</p>',
 '<p><strong>F9. Wie werden Boni und Aktienoptionen besteuert?</strong> Boni werden als ordentlicher Lohn behandelt: Schweizer Quellensteuer und italienische Deklaration mit Gutschrift und Freibetrag. Aktienoptionen hingegen werden bei Ausübung mit komplexen Regeln besteuert (Art. 51 Abs. 2 TUIR für Zuteilungen, Art. 15 DBA für Erwerbseinkommen). Spezialberatung empfohlen.</p>',
 '<p>Als „alter“ Grenzgänger gilt, wer zwischen dem 31. Dezember 2018 und dem 17. Juli 2023, auch nur kurz, im Tessin, in Graubünden oder im Wallis angestellt war, in einer italienischen Gemeinde wohnte, die der Arbeitskanton damals als Grenzgemeinde anerkannte, und in der Regel täglich nach Hause zurückkehrte. Auch heute muss die Person in einer Gemeinde der Liste wohnen und in der Regel täglich zurückkehren; bis zu 45 Tage pro Jahr ohne Rückkehr sind aus beruflichen Gründen erlaubt. Der Schweizer Arbeitslohn bleibt ausschliesslich in der Schweiz steuerpflichtig. 2033 endet die Ausgleichszahlung von 40% an Italien, nicht die ausschliessliche Schweizer Besteuerung. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Quelle: ESTV, Abkommen und FAQ</a>.</p>',
 '<p class="s-JBVO9H">Quellen: <a class="s-OsohZU" href="https://www.estv.admin.ch" rel="noopener">Eidgenössische Steuerverwaltung (ESTV)</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it" rel="noopener">Agenzia delle Entrate</a> · CH-IT-Abkommen 23.12.2020 (SR 0.642.045.43) · Italienisches Gesetz 83/2023 · Gesetz 147/2013 Art. 1 Abs. 175 (ab 2027 Art. 217 D.Lgs. 117/2026) · Gesetz 213/2023 Art. 1 Abs. 237-239 · Änderungsprotokoll 30.5./6.6.2024 (AS 2026 104) · CH-IT-Doppelbesteuerungsabkommen SR 0.672.945.41 Art. 4 · VO (EG) 883/2004 Art. 65 · TUIR Art. 165 (ab 2027 Art. 185 D.Lgs. 117/2026) · Gesetz 413/1991 Art. 76 (ab 2027 D.Lgs. 33/2025).</p>',
 ],
 fr: [
 '<h2>Imposition des frontaliers 2026 : vue d\'ensemble Italie-Suisse</h2>',
 "Les règles fiscales des frontaliers découlent de l’accord Italie–Suisse de 2020, entré en vigueur le 17 juillet 2023. Les catégories ne dépendent pas uniquement de la date d’embauche et de la commune : la définition fiscale du frontalier, les conditions de la zone frontalière et le parcours professionnel comptent. Le régime transitoire vise les personnes ayant rempli les conditions de l’accord pendant la période prévue ; les autres frontaliers admissibles relèvent du régime ordinaire. Vérifiez votre situation dans les FAQ officielles de l’AFC : https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 'Est ancien frontalier celui qui a été salarié, même brièvement, au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, en habitant dans une commune italienne que le canton de travail reconnaissait alors comme frontalière et en rentrant en principe chaque jour. Aujourd’hui encore, il doit habiter dans une commune de la liste et rentrer en principe chaque jour ; jusqu’à 45 jours par an sans retour sont admis pour des raisons professionnelles. Le salaire suisse reste imposable exclusivement en Suisse. En 2033 prend fin la compensation de 40% versée à l’Italie, et non l’imposition exclusive en Suisse. Pour les nouveaux frontaliers remplissant les conditions de résidence et de retour de l’accord, la Suisse prélève 80% de l’impôt à la source ordinaire et l’Italie impose le revenu avec un crédit pour l’impôt suisse. Les 80% ne sont pas une répartition du revenu entre États. Une résidence hors des communes admises ne donne pas automatiquement droit au taux suisse réduit. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source : AFC, accord et FAQ</a>.',

 '<h2>L\'Accord Italie-Suisse de 2020 : les changements</h2>',
 'L’accord est entré en vigueur le 17 juillet 2023 et s’applique depuis le 1er janvier 2024. Il introduit l’imposition concurrente et l’échange annuel d’informations fiscales pour les nouveaux frontaliers, tout en maintenant l’imposition exclusive suisse pour les anciens admissibles. Le permis G est distinct du statut fiscal. Il faut vérifier la liste officielle des communes, le travail dans la région frontalière et le retour en principe quotidien. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">AFC / ESTV — FAQ</a>.',
 'Le Protocole de modification signé les 30 mai et 6 juin 2024, en vigueur depuis le 9 février 2026 et applicable depuis le 1er janvier 2024, autorise jusqu\'à 25 % de télétravail depuis le domicile dans l\'État de résidence au cours de l\'année civile, sans modification du statut. Cette flexibilité est particulièrement pertinente pour les secteurs ICT, finance et conseil où le télétravail est répandu.',

 '<h2>Éviter la double imposition</h2>',
 'La double imposition survient quand le même revenu est taxé à la fois dans le pays source (Suisse) et dans le pays de résidence (Italie). Pour les frontaliers italiens le risque est concret : la Suisse applique l\'impôt à la source sur le revenu d\'activité salariée, tandis que l\'Italie — selon le principe de l\'imposition mondiale — revendiquerait le droit d\'imposer le même revenu comme personne résidente. La Convention contre les doubles impositions (CDI Suisse-Italie, signée le 9 mars 1976 et intégrée par l\'Accord de 2020) résout le problème via deux mécanismes combinés : imposition concurrente avec crédit d\'impôt étranger et franchise de 10 000 EUR.',
 'Le crédit d\'impôt étranger fonctionne ainsi : l\'IRPEF italienne due sur le revenu suisse est réduite d\'un montant égal à l\'impôt à la source suisse effectivement payé, jusqu\'à un plafond équivalent à la part proportionnelle d\'IRPEF sur le revenu étranger. Le plafond est la part de l’impôt italien net qui correspond au rapport entre revenu étranger et revenu total ; si une partie du salaire est exclue, comme avec l’abattement, l’impôt étranger utilisable est réduit dans la même proportion (art. 165, al. 1 et 10, TUIR ; dès 2027 art. 185, al. 1 et 10, du D.Lgs. 117/2026). Le crédit ne peut excéder l\'impôt effectivement payé en Suisse. La franchise de 10 000 EUR s\'applique d\'abord : les premiers 10 000 EUR de revenu suisse sont exonérés d\'IRPEF, et le calcul du crédit se fait sur la base résiduelle. Les nouveaux frontaliers doivent toujours déposer une déclaration italienne, contrairement aux anciens frontaliers.',

 '<h2>Permis G vs Permis B : implications fiscales</h2>',
 'Le choix entre permis G (frontalier) et permis B (résident) a des implications fiscales profondes dépassant la simple imposition du revenu d\'activité. Le permis G conserve la résidence fiscale italienne : le frontalier est imposé en Italie sur son revenu mondial mais bénéficie du crédit d\'impôt et de la franchise sur les revenus suisses. Le permis B transfère la résidence fiscale en Suisse : imposition exclusive en Suisse pour le revenu d\'activité et la plupart des autres revenus, avec des exceptions pour les revenus immobiliers italiens (toujours imposés en Italie).',
 "Aucun seuil de salaire ne permet de déterminer si une résidence en Italie avec un permis G ou en Suisse avec un permis B est plus avantageuse. Le permis décrit la situation de séjour ; le traitement fiscal dépend de la catégorie applicable et de la situation personnelle. Comparez revenu, ménage, commune, logement, assurance maladie et déplacements. Vérifiez les conditions dans les FAQ officielles de l’AFC : https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",

 '<h2>Barèmes d\'impôt à la source Tessin 2026</h2>',
 "Les taux d’impôt à la source dépendent du revenu, de l’état civil, des enfants à charge et du barème applicable ; ils peuvent changer chaque année fiscale. Consultez les tableaux officiels de la Division des contributions du Tessin et vérifiez le régime qui s’applique à votre situation : https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte.",

 '<h2>Déductions fiscales : points à vérifier</h2>',
 'Pour les revenus d’emploi suisses, distinguez la correction d’un calcul erroné de l’impôt à la source de la taxation ordinaire ultérieure (TOU). Les frontaliers fiscaux relevant de l’accord Italie–Suisse de 2020 ne peuvent pas demander la TOU et ne doivent donc pas présumer que cette procédure permet des déductions supplémentaires pour le pilier 3a, les déplacements ou la formation. Vérifiez la procédure applicable à votre statut auprès de l’autorité fiscale cantonale. Source officielle : <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">FAQ AFC</a>.',
 'En Italie, exonérations, déductions et crédits d’impôt dépendent de la législation applicable, du type de revenu, de la situation familiale et des justificatifs. Le permis G ou la seule catégorie de « nouveau frontalier » ne garantit pas chaque avantage. Consultez les instructions de l’Agenzia delle Entrate pour l’année fiscale concernée et vérifiez le crédit pour impôts suisses.',
 'Il n’existe pas d’économie fiscale standard pour un salaire de CHF 80 000. Utilisez le <a class="s-OsohZU" href="/calcola-stipendio/simula-busta-paga/">simulateur de salaire</a> comme estimation fondée sur des données actuelles, puis vérifiez statut, déductions et résultat auprès d’une source compétente.',

 '<h2>Cas particuliers : télétravail et retraités</h2>',
 'Le télétravail transfrontalier est un domaine particulièrement dynamique. Le Protocole de modification signé les 30 mai et 6 juin 2024, en vigueur depuis le 9 février 2026 et applicable depuis le 1er janvier 2024, autorise jusqu\'à 25 % de l\'activité depuis le domicile dans l\'État de résidence au cours de l\'année civile, sans modification du statut. Le Protocole ne règle ni les conséquences au-delà de 25 % ni d\'éventuelles obligations de registre de l\'employeur : à vérifier au cas par cas.',
 'Retraités : les rentes et capitaux AVS et LPP perçus par des personnes domiciliées en Italie sont imposés en Italie à 5 % (art. 76 de la loi 413/1991 ; dès 2027 art. 37 de l’annexe au D.Lgs. 33/2025). Le régime des anciens frontaliers ne concerne que le salaire, pas ces prestations.',

 '<h2>Erreurs fiscales courantes à éviter</h2>',
 'Pour éviter les erreurs, déterminez le statut fiscal selon l’accord de 2020 : permis, date d’embauche ou distance à la frontière ne suffisent pas à établir le régime applicable. Vérifiez les conditions d’une éventuelle exonération italienne et du crédit d’impôt dans les instructions officielles de l’année fiscale.',
 'Pour les revenus d’emploi suisses, les frontaliers fiscaux relevant de l’accord ne peuvent pas demander la TOU (FAQ 5.3 AFC). La correction d’un calcul erroné de l’impôt à la source relève d’une autre procédure ; ne présumez pas de déductions automatiques pour le pilier 3a, les déplacements ou la formation. Vérifiez procédure et délais auprès du canton.',
 'Pour la déclaration italienne, conservez les certificats de salaire et attestations d’impôt et vérifiez les obligations déclaratives, le crédit d’impôt et le suivi des actifs étrangers applicables à votre situation. Montants, délais et conséquences dépendent du droit en vigueur et de l’année ; évitez les estimations standard et consultez les sources officielles ou un professionnel.',

 '<h2>FAQ avancées : questions des frontaliers</h2>',
 '<p><strong>Q1. Comment déterminer le régime fiscal applicable ?</strong> Il ne dépend pas uniquement de la date d’embauche ou de la distance à la frontière. Le régime transitoire exige de vérifier l’activité de frontalier fiscal durant la période qualifiante, le canton, la commune admise et les règles de retour prévues par l’accord. Consultez les FAQ officielles de l’AFC.</p>',
 '<p><strong>Q2. Que se passe-t-il à la fin de l’emploi ou au départ à la retraite ?</strong> Le traitement fiscal du salaire pendant l’emploi et celui des prestations de retraite relèvent de règles distinctes. Ne déduisez pas de la seule date de retraite que le régime transitoire se poursuit ou prend fin automatiquement ; vérifiez la convention, le type de prestation et le statut fiscal.</p>',
 '<p><strong>Q3. Le temps partiel modifie-t-il le régime fiscal ?</strong> Le temps partiel change le revenu et peut modifier la retenue, mais ne détermine pas à lui seul la catégorie fiscale. Les versements 3a ou les frais de déplacement ne réduisent pas automatiquement l’impôt à la source ; vérifiez le traitement auprès de l’autorité compétente.</p>',
 '<p><strong>Q4. Puis-je déduire mon hypothèque italienne avec le permis G ?</strong> Tant que vous êtes résident fiscal en Italie, les déductions IRPEF auxquelles vous avez droit s’appliquent, aux conditions et dans les limites de l’année (intérêts hypothécaires sur la résidence principale : 19 % jusqu’à 4 000 euros) : voyez les instructions du 730 ou du modèle Redditi.</p>',
 '<p><strong>Q5. Que se passe-t-il si je transfère mon domicile d’Italie en Suisse en cours d’année ?</strong> La convention de double imposition Suisse-Italie (art. 4, par. 4) partage l’année à la date du transfert définitif du domicile : c’est le déménagement qui compte, pas la seule inscription à l’AIRE. Faites-vous conseiller pour les déclarations de cette année.</p>',
 '<p><strong>Q6. Si je perds mon emploi en Suisse, qui verse le chômage ?</strong> Une personne domiciliée en Italie et au chômage complet demande la NASpI à l’INPS avec le document U1 et ne reçoit pas l’indemnité suisse (règlement (CE) 883/2004, art. 65).</p>',
 '<p><strong>Q7. Dois-je déclarer un compte bancaire suisse en Italie ?</strong> En principe non : qui travaille de façon continue en zone frontalière n\'a pas à signaler les comptes et placements détenus dans le pays où il travaille. Selon les instructions de l\'administration fiscale italienne, l\'exonération vaut seulement si vous y avez travaillé la plus grande partie de l\'année et si, dans les six mois après la fin du travail, vous ne détenez plus ces avoirs à l\'étranger : sinon, vous déclarez toute l\'année. Pour le compte où est versé le salaire, et seulement pour ces sommes, la loi l\'étend au conjoint et aux membres de la famille au premier degré du titulaire, comme les parents et les enfants, s\'ils sont cotitulaires ou munis d\'une procuration. Le cadre RW (cadre W dans le formulaire 730) reste nécessaire pour l\'IVAFE : 34,20 euros par an et par compte, si le solde moyen auprès du même intermédiaire dépasse 5 000 euros. Qui doit signaler un compte et ne le fait pas paie de 3 % à 15 % des montants non déclarés.</p>',
 '<p><strong>Q8. Puis-je déduire en Suisse des versements 3a ou des cotisations de prévoyance italiennes ?</strong> Les frontaliers fiscaux relevant de l’accord Italie–Suisse de 2020 ne peuvent pas demander la TOU. Ne présumez pas que les versements 3a ou les cotisations italiennes sont déductibles de l’impôt suisse à la source ; vérifiez le traitement applicable auprès des autorités compétentes.</p>',
 '<p><strong>Q9. Comment sont imposés les bonus et stock-options ?</strong> Les bonus sont traités comme salaire ordinaire : impôt à la source suisse et déclaration italienne avec crédit et franchise. Les stock-options sont imposées à l\'exercice avec des règles complexes (art. 51 al. 2 TUIR pour les attributions, art. 15 CDI pour le revenu d\'activité). Conseil spécialisé recommandé.</p>',
 '<p>Est ancien frontalier celui qui a été salarié, même brièvement, au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, en habitant dans une commune italienne que le canton de travail reconnaissait alors comme frontalière et en rentrant en principe chaque jour. Aujourd’hui encore, il doit habiter dans une commune de la liste et rentrer en principe chaque jour ; jusqu’à 45 jours par an sans retour sont admis pour des raisons professionnelles. Le salaire suisse reste imposable exclusivement en Suisse. En 2033 prend fin la compensation de 40% versée à l’Italie, et non l’imposition exclusive en Suisse. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source : AFC, accord et FAQ</a>.</p>',
 '<p class="s-JBVO9H">Sources : <a class="s-OsohZU" href="https://www.estv.admin.ch" rel="noopener">Administration fédérale des contributions (AFC)</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it" rel="noopener">Agenzia delle Entrate</a> · Accord CH-IT 23.12.2020 (RS 0.642.045.43) · Loi italienne 83/2023 · loi 147/2013 art. 1 al. 175 (dès 2027 art. 217 D.Lgs. 117/2026) · loi 213/2023 art. 1 al. 237-239 · Protocole de modification 30.5/6.6.2024 (RO 2026 104) · Convention de double imposition CH-IT RS 0.672.945.41 art. 4 · règlement (CE) 883/2004 art. 65 · TUIR art. 165 (dès 2027 art. 185 D.Lgs. 117/2026) · loi 413/1991 art. 76 (dès 2027 D.Lgs. 33/2025).</p>',
 ],
 },
 '/guida-frontaliere/primo-giorno-lavoro': {
 en: [
 'The first-day guide covers all practical steps for new cross-border workers: G permit collection, Swiss bank account opening, health insurance choice (LAMal or Italian NHS), and first tax return.',
 'Each step includes real timelines, required documents, and links to the relevant offices (Ticino Migration Office, INPS, Italian Revenue Agency) to complete procedures without errors.',
 'The interactive checklist guides you week by week through the first 90 days, from signing your contract to full fiscal and social security stabilisation.',
 ],
 de: [
 'Der Ersttagsleitfaden deckt alle praktischen Schritte für neue Grenzgänger ab: Abholung des Ausweises G, Eröffnung eines Schweizer Bankkontos, Wahl der Krankenversicherung (KVG oder italienischer NHS), AIRE-Registrierung und erste Steuererklärung.',
 'Jeder Schritt enthält realistische Fristen, erforderliche Dokumente und Links zu den zuständigen Ämtern (Migrationsamt Tessin, INPS, italienische Steuerbehörde).',
 'Die interaktive Checkliste begleitet Sie Woche für Woche durch die ersten 90 Tage — von der Vertragsunterzeichnung bis zur vollständigen steuerlichen und sozialversicherungsrechtlichen Stabilisierung.',
 ],
 fr: [
 'Le guide du premier jour couvre toutes les étapes pratiques pour les nouveaux frontaliers : obtention du permis G, ouverture d\'un compte bancaire suisse, choix de l\'assurance maladie (LAMal ou SSN italien) et première déclaration fiscale.',
 'Chaque étape inclut des délais réels, les documents requis et des liens vers les bureaux compétents (Office des migrations du Tessin, INPS, Agence des revenus italienne).',
 'La checklist interactive vous accompagne semaine après semaine pendant les 90 premiers jours, de la signature du contrat à la stabilisation fiscale et sociale complète.',
 ],
 },
 '/guida-frontaliere/permessi-di-lavoro': {
 en: [
 permitGAnswerHtml('en'),
 'The work permits comparison analyses the operational differences between G permit (cross-border, 5 years with a contract over one year) and B permit (residence, 5 years): taxation, access to services, right of stay, and implications for the family.',
 'The choice between G and B permit depends on distance from the border, family situation, fiscal circumstances, and expected duration of Swiss employment. This tool helps weigh the pros and cons of each scenario.',
 'The comparison also covers pension implications (AVS, LPP, unemployment insurance), family member residence rights, and the impact on both Italian and Swiss taxation.',
 ],
 de: [
 permitGAnswerHtml('de'),
 'Der Bewilligungsvergleich analysiert die betrieblichen Unterschiede zwischen Ausweis G (Grenzgänger, 5 Jahre bei Vertrag über einem Jahr) und Ausweis B (Aufenthalt, 5 Jahre): Besteuerung, Zugang zu Dienstleistungen, Aufenthaltsrecht und Auswirkungen auf die Familie.',
 'Die Wahl zwischen Ausweis G und B hängt von der Entfernung zur Grenze, der familiären Situation, den steuerlichen Umständen und der erwarteten Dauer der Beschäftigung in der Schweiz ab.',
 'Der Vergleich umfasst auch Vorsorgeaspekte (AHV, BVG, Arbeitslosenversicherung), Aufenthaltsrechte für Familienangehörige und die Auswirkungen auf die Besteuerung in beiden Ländern.',
 ],
 fr: [
 permitGAnswerHtml('fr'),
 'La comparaison des permis de travail analyse les différences opérationnelles entre le permis G (frontalier, 5 ans avec un contrat de plus d\'un an) et le permis B (séjour, 5 ans) : fiscalité, accès aux services, droit de séjour et implications pour la famille.',
 'Le choix entre permis G et B dépend de la distance de la frontière, de la situation familiale, des circonstances fiscales et de la durée prévue de l\'emploi en Suisse.',
 'La comparaison couvre aussi les implications de prévoyance (AVS, LPP, assurance chômage), les droits de séjour des membres de la famille et l\'impact sur la fiscalité italienne et suisse.',
 ],
 },
 '/guida-frontaliere/tempi-attesa-dogana/': {
 it: [
 `Le attese ai valichi sono misurate sul traffico delle strade che portano al confine. ${BORDER_WAIT_CADENCE.it} Per ogni valico trovi l’ultima misura con la sua ora, gli orari di apertura, la webcam dove disponibile e i valichi vicini da confrontare prima di partire.`,
 `Al mattino il traffico dei pendolari va verso il Ticino, nel tardo pomeriggio torna verso l’Italia: sono i momenti in cui conviene controllare la misura prima di mettersi in viaggio. Nei venerdì estivi, nella stagione sciistica e nei ponti festivi italiani si aggiunge il traffico turistico. Se puoi scegliere l’orario, guarda le attese per ora nella pagina del valico e sposta la partenza.`,
 'Per i frontalieri abituali il documento d\'identità deve essere sempre a portata di mano: anche all\'interno dell\'area Schengen i valichi possono essere oggetto di controlli a campione su veicoli, merci e dichiarazioni doganali. Le franchigie chiave da ricordare: importazioni alimentari fino a 1 kg di carne e 5 litri di bevande alcoliche per persona, contante fino a CHF 10.000 senza dichiarazione, sigarette fino a 250 g per maggiorenne — oltre queste soglie scatta l\'obbligo di dichiarazione e il pagamento di IVA e dazi.',
 'Chi guida un\'auto aziendale registrata in Svizzera deve tenere nel cruscotto la lettera di autorizzazione del datore di lavoro e una copia del libretto di circolazione: in caso di controllo doganale italiano, questi documenti evitano lunghi accertamenti e chiariscono immediatamente la natura del rapporto di lavoro frontaliere. Per i veicoli aziendali con targhe svizzere il limite massimo di permanenza in territorio italiano è di 60 giorni consecutivi, dopo i quali scatta l\'obbligo di reimportazione temporanea o definitiva.',
 ],
 en: [
 `Border waits are measured from the traffic on the roads leading to each crossing. ${BORDER_WAIT_CADENCE.en} For each crossing you will find the latest reading and when it was taken, the opening hours, the webcam where available and nearby crossings to compare before you leave.`,
 `In the morning commuter traffic heads into Ticino, and in the late afternoon it returns to Italy: those are the moments to check the reading before setting off. On summer Fridays, during the ski season and on Italian long weekends, tourist traffic comes on top. If you can choose your hours, look at the waits by hour on the crossing page and shift your departure.`,
 'For regular cross-border workers, your ID document must always be within reach: even within the Schengen area, crossings can be subject to spot checks on vehicles, goods, and customs declarations. Key allowances to remember: food imports up to 1 kg of meat and 5 litres of alcoholic beverages per person, cash up to CHF 10,000 without declaration, and cigarettes up to 250 g per adult — beyond these thresholds VAT and duties apply and a customs declaration becomes mandatory.',
 'If you drive a Swiss-registered company car, keep the employer authorisation letter and a copy of the vehicle registration in the glove compartment: at an Italian customs check these documents prevent prolonged questioning and immediately clarify the cross-border work relationship. Swiss-plated company vehicles can stay in Italian territory for a maximum of 60 consecutive days, after which a temporary or permanent re-import is mandatory.',
 ],
 de: [
 `${BORDER_WAIT_CADENCE.de} Zu jedem Übergang finden Sie den letzten Messwert mit Uhrzeit, abgeleitet aus dem Verkehr auf den Zufahrtsstrassen, dazu die Öffnungszeiten und Übergänge in der Nähe.`,
 `Am Morgen fliesst der Pendlerverkehr ins Tessin, am späten Nachmittag zurück nach Italien; an Sommerfreitagen, in der Skisaison und an italienischen Brückentagen kommt der Reiseverkehr hinzu. Prüfen Sie den Messwert vor der Abfahrt.`,
 'Für regelmässige Grenzgänger sollte der Ausweis stets griffbereit sein: Auch innerhalb des Schengen-Raums können die Übergänge Stichprobenkontrollen für Fahrzeuge, Waren und Zollanmeldungen unterliegen. Wichtige Freimengen: Lebensmittelimporte bis 1 kg Fleisch und 5 Liter alkoholische Getränke pro Person, Bargeld bis CHF 10\'000 ohne Anmeldung, Zigaretten bis 250 g pro Erwachsenem — darüber hinaus werden MwSt. und Zölle fällig und eine Zollanmeldung wird obligatorisch.',
 'Wer einen in der Schweiz zugelassenen Firmenwagen fährt, sollte das Schreiben des Arbeitgebers und eine Kopie des Fahrzeugausweises im Handschuhfach mitführen: Bei einer italienischen Zollkontrolle vermeiden diese Dokumente langwierige Befragungen. Schweizer Firmenfahrzeuge dürfen maximal 60 aufeinanderfolgende Tage in Italien verbleiben, danach ist eine vorübergehende oder definitive Wiedereinfuhr obligatorisch.',
 ],
 fr: [
 `Les attentes sont mesurées à partir du trafic sur les routes qui mènent aux postes-frontières. ${BORDER_WAIT_CADENCE.fr} Pour chaque passage, vous trouvez la dernière mesure et son heure, les horaires d’ouverture, la webcam lorsqu’elle est disponible et les passages voisins à comparer avant de partir.`,
 `Le matin, le trafic des pendulaires va vers le Tessin ; en fin d’après-midi, il repart vers l’Italie : ce sont les moments où il vaut la peine de vérifier la mesure avant de prendre la route. Les vendredis d’été, pendant la saison de ski et lors des ponts italiens, le trafic touristique s’y ajoute. Si vous pouvez choisir votre horaire, regardez les attentes par heure sur la page du passage et décalez votre départ.`,
 'Pour les frontaliers réguliers, gardez toujours votre pièce d\'identité à portée de main : même dans l\'espace Schengen, les passages peuvent faire l\'objet de contrôles aléatoires sur les véhicules, les marchandises et les déclarations douanières. Franchises clés : importations alimentaires jusqu\'à 1 kg de viande et 5 litres de boissons alcoolisées par personne, espèces jusqu\'à 10 000 CHF sans déclaration, cigarettes jusqu\'à 250 g par adulte — au-delà, TVA et droits de douane s\'appliquent et une déclaration devient obligatoire.',
 'Si vous conduisez un véhicule de société immatriculé en Suisse, gardez la lettre d\'autorisation de l\'employeur et une copie de la carte grise dans la boîte à gants : lors d\'un contrôle douanier italien, ces documents évitent les interrogations prolongées. Les véhicules de société à plaques suisses peuvent rester en territoire italien 60 jours consécutifs maximum, après quoi une réimportation temporaire ou définitive devient obligatoire.',
 ],
 },
 '/guida-frontaliere/tempi-attesa-dogana': {
 it: [
 'I valichi di frontiera tra Ticino e Italia sono il collo di bottiglia quotidiano per circa 79.000 frontalieri. La <a href="https://frontaliereticino.ch/guida-frontaliere/tempi-attesa-dogana/chiasso-centro/">dogana di Chiasso Centro</a> e il <a href="https://frontaliereticino.ch/guida-frontaliere/tempi-attesa-dogana/chiasso-brogeda/">valico di Brogeda</a> gestiscono il volume maggiore di traffico: nelle ore dei pendolari conviene guardare l’ultima attesa misurata prima di partire.',
 'Per ridurre i tempi di attesa, i frontalieri esperti utilizzano valichi secondari come <a href="https://frontaliereticino.ch/guida-frontaliere/tempi-attesa-dogana/stabio/">Stabio</a>, <a href="https://frontaliereticino.ch/guida-frontaliere/tempi-attesa-dogana/gaggiolo/">Gaggiolo</a> o <a href="https://frontaliereticino.ch/guida-frontaliere/tempi-attesa-dogana/ponte-tresa/">Ponte Tresa</a>, verificando per ogni valico accesso stradale e orari del servizio doganale richiesto. Gli orari delle merci non coincidono necessariamente con quelli del traffico turistico.',
 `Anche il calendario conta: nei venerdì estivi e nella stagione sciistica si aggiunge il traffico turistico, e nelle <a href="https://frontaliereticino.ch/tasse-e-pensione/festivita-ticino/">festività ticinesi</a> i flussi cambiano rispetto a un giorno feriale. Consulta la nostra mappa interattiva per vedere l’ultima misura e scegliere il percorso.`,
 ],
 en: [
 `The border crossing map shows the crossings between Ticino and Italy with their opening hours and the latest measured wait. ${BORDER_WAIT_CADENCE.en}`,
 'Each crossing has different characteristics: some are reserved for local residents, others handle heavy commercial traffic. Knowing which crossings suit your route gives you an alternative when the usual one is congested.',
 'The most used crossings by commuters are Chiasso–Ponte Chiasso, Stabio–Gaggiolo, and Brogeda. A smaller crossing such as Pizzamiglio can be an alternative, but it may lengthen the drive: the right choice depends on your destination in Ticino.',
 `Commuter traffic heads into Ticino in the morning and back to Italy in the late afternoon. Before leaving, compare the latest measured wait at your crossing with a nearby one; if you can choose your hours, look at the waits by hour on the crossing page. Flexible hours agreed with your employer help you avoid the busiest moments.`,
 'Alternative crossings make sense for specific parts of Ticino: Oria-Gandria serves the eastern side of Lake Lugano, while Ponte Tresa suits the Malcantone region. Check each crossing’s official access and customs-service hours before travelling: commercial clearance hours are distinct from tourist traffic hours.',
 ],
 de: [
 `Die Grenzübergangskarte zeigt die Übergänge zwischen dem Tessin und Italien mit Öffnungszeiten und der letzten gemessenen Wartezeit. ${BORDER_WAIT_CADENCE.de}`,
 'Jeder Übergang hat unterschiedliche Eigenschaften: Einige sind Anwohnern vorbehalten, andere wickeln schweren Güterverkehr ab. Wer die passenden Übergänge für die eigene Route kennt, hat eine Alternative, wenn sich der Verkehr am gewohnten staut.',
 'Die von Pendlern am häufigsten genutzten Übergänge sind Chiasso–Ponte Chiasso, Stabio–Gaggiolo und Brogeda. Ein kleinerer Übergang wie Pizzamiglio kann eine Alternative sein, verlängert aber unter Umständen die Fahrt.',
 `Der Pendlerverkehr fliesst am Morgen ins Tessin und am späten Nachmittag zurück nach Italien. Vergleichen Sie vor der Abfahrt die letzte gemessene Wartezeit an Ihrem Übergang mit einem Übergang in der Nähe; wer die Uhrzeit wählen kann, findet die Wartezeiten nach Uhrzeit auf der Seite des Übergangs. Flexible Arbeitszeiten helfen, die stärksten Stunden zu meiden.`,
 'Alternative Übergänge sind für bestimmte Tessiner Regionen sinnvoll: Oria-Gandria erschliesst den östlichen Luganersee, Ponte Tresa eignet sich für das Malcantone. Prüfen Sie für jeden Übergang die amtlichen Zugangs- und Dienstzeiten: Warenabfertigung und Reiseverkehr haben nicht zwingend dieselben Öffnungszeiten.',
 ],
 fr: [
 `La carte des postes-frontières montre les passages entre le Tessin et l’Italie avec leurs horaires d’ouverture et la dernière attente mesurée. ${BORDER_WAIT_CADENCE.fr}`,
 'Chaque passage a des caractéristiques différentes : certains sont réservés aux résidents locaux, d\'autres gèrent du trafic commercial lourd. Connaître les passages adaptés à votre trajet vous donne une alternative lorsque le passage habituel est saturé.',
 'Les passages les plus utilisés par les pendulaires sont Chiasso–Ponte Chiasso, Stabio–Gaggiolo et Brogeda. Un passage plus petit comme Pizzamiglio peut être une alternative, mais il allonge parfois le trajet.',
 `Le trafic des pendulaires va vers le Tessin le matin et repart vers l’Italie en fin d’après-midi. Avant de partir, comparez la dernière attente mesurée à votre passage avec celle d’un passage voisin ; si vous pouvez choisir votre horaire, regardez les attentes par heure sur la page du passage. Des horaires flexibles convenus avec l’employeur aident à éviter les moments les plus chargés.`,
 'Les passages alternatifs sont utiles selon la destination au Tessin : Oria-Gandria dessert l\'est du lac de Lugano, Ponte Tresa convient à la région du Malcantone. Vérifiez les horaires officiels de chaque passage et du service demandé : le dédouanement commercial et le trafic touristique peuvent avoir des horaires différents.',
 ],
 },
 // ───── Chiasso Centro / Brogeda (striking distance target) ──
 '/guida-frontaliere/tempi-attesa-dogana/chiasso-centro': {
 it: [
 `La dogana di <strong>Chiasso Centro</strong> e il valico di <strong>Brogeda</strong> sono il principale punto di passaggio per i frontalieri che lavorano in Ticino. Al mattino il traffico va verso la Svizzera, nel tardo pomeriggio torna verso l’Italia: in quelle ore guarda l’ultima attesa misurata prima di partire.`,
 'La <strong>differenza tra Chiasso Centro e Brogeda</strong> è sostanziale: Chiasso Centro è il valico urbano tradizionale, usato prevalentemente dal traffico locale e dai pedoni, mentre Brogeda è il grande valico autostradale che gestisce il traffico pesante e i flussi di lunga percorrenza dall\'autostrada A9. Brogeda ha più corsie, ma risente di più dei controlli sulle merci: quale dei due sia più veloce cambia da un’ora all’altra, quindi conviene confrontare le due misure.',
 '<strong>Come evitare la coda alla dogana di Chiasso</strong>: ci sono tre modi. Primo, spostare la partenza rispetto alle ore più cariche. Secondo, valutare i valichi alternativi come <a href="https://frontaliereticino.ch/guida-frontaliere/tempi-attesa-dogana/ponte-chiasso/">Ponte Chiasso</a> (pedonale e veicoli leggeri), <a href="https://frontaliereticino.ch/guida-frontaliere/tempi-attesa-dogana/novazzano/">Novazzano</a>, <a href="https://frontaliereticino.ch/guida-frontaliere/tempi-attesa-dogana/gaggiolo/">Gaggiolo</a> o <a href="https://frontaliereticino.ch/guida-frontaliere/tempi-attesa-dogana/stabio/">Stabio</a>, confrontando la loro ultima misura e i chilometri in più. Terzo, guardare le webcam pubbliche del Canton Ticino e app come <em>Google Maps</em> o <em>Waze</em> prima di uscire di casa.',
 `Chiasso Centro e Brogeda sono <strong>aperti 24 ore su 24</strong>. I controlli possono essere intensificati a campione o in occasione di eventi speciali (vertici internazionali, operazioni antifrode), e in quei casi le code si allungano. I venerdì estivi, l’inizio e la fine della stagione sciistica e i ponti festivi italiani sommano il traffico turistico a quello dei pendolari.`,
 ],
 en: [
 `The <strong>Chiasso Centro</strong> customs post and the <strong>Brogeda</strong> crossing are the main gateway for cross-border workers commuting into Ticino. Traffic heads into Switzerland in the morning and back to Italy in the late afternoon: at those times, check the latest measured wait before you leave.`,
 'The difference between Chiasso Centro and Brogeda is substantial: Chiasso Centro is the traditional urban crossing used mostly by local traffic and pedestrians, while Brogeda is the large motorway crossing on the A9, handling heavy freight and long-distance traffic. Brogeda has more lanes but suffers more from freight checks: which of the two is faster changes from one hour to the next, so compare both readings.',
 `There are three ways to avoid the queue at Chiasso: shift your departure away from the busiest hours, consider alternative crossings such as Ponte Chiasso, Novazzano, Gaggiolo or Stabio by comparing their latest reading and the extra distance, and check Canton Ticino’s public webcams and a navigation app before leaving.`,
 `Chiasso Centro and Brogeda are open around the clock. Random or event-driven checks (international summits, anti-fraud operations) make queues longer. On summer Fridays, at the start and end of the ski season and on Italian long weekends, tourist traffic adds to commuter traffic.`,
 ],
 de: [
 `Der Zoll <strong>Chiasso Centro</strong> und der Grenzübergang <strong>Brogeda</strong> sind das wichtigste Tor für Grenzgänger, die im Tessin arbeiten. Am Morgen fliesst der Verkehr in die Schweiz, am späten Nachmittag zurück nach Italien: Prüfen Sie dann vor der Abfahrt die letzte gemessene Wartezeit.`,
 'Der Unterschied zwischen Chiasso Centro und Brogeda ist erheblich: Chiasso Centro ist der traditionelle städtische Übergang, überwiegend für lokalen Verkehr und Fussgänger, während Brogeda der grosse Autobahnübergang an der A9 ist und Schwerverkehr sowie Fernverkehr abwickelt. Brogeda hat mehr Spuren, leidet aber stärker unter Warenkontrollen: Welcher der beiden schneller ist, ändert sich von Stunde zu Stunde, vergleichen Sie deshalb beide Messwerte.',
 `Drei Wege helfen, den Stau in Chiasso zu umgehen: die Abfahrt von den stärksten Stunden weg verschieben, Übergänge wie Ponte Chiasso, Novazzano, Gaggiolo oder Stabio anhand des letzten Messwerts und des Umwegs vergleichen und vor der Abfahrt die öffentlichen Webcams des Kantons Tessin und eine Navigations-App prüfen.`,
 `Chiasso Centro und Brogeda sind rund um die Uhr geöffnet. Stichproben oder Kontrollen bei besonderen Anlässen (internationale Gipfel, Einsätze gegen Betrug) verlängern die Schlangen. An Sommerfreitagen, zu Beginn und Ende der Skisaison und an italienischen Brückentagen kommt zum Pendlerverkehr der Reiseverkehr hinzu.`,
 ],
 fr: [
 `La douane de <strong>Chiasso Centro</strong> et le passage de <strong>Brogeda</strong> sont la principale porte d’entrée des frontaliers qui travaillent au Tessin. Le matin, le trafic va vers la Suisse ; en fin d’après-midi, il repart vers l’Italie : à ces heures-là, regardez la dernière attente mesurée avant de partir.`,
 'La différence entre Chiasso Centro et Brogeda est notable : Chiasso Centro est le passage urbain traditionnel, principalement utilisé par le trafic local et les piétons, tandis que Brogeda est le grand passage autoroutier sur l\'A9, qui gère le trafic poids lourd et la longue distance. Brogeda a plus de voies, mais souffre davantage des contrôles de marchandises : le plus rapide des deux change d’une heure à l’autre, comparez donc les deux mesures.',
 `Trois moyens d’éviter la file à Chiasso : décaler le départ par rapport aux heures les plus chargées, envisager d’autres passages comme Ponte Chiasso, Novazzano, Gaggiolo ou Stabio en comparant leur dernière mesure et les kilomètres en plus, et consulter avant de partir les webcams publiques du canton du Tessin et une application de navigation.`,
 `Chiasso Centro et Brogeda sont ouverts 24 heures sur 24. Des contrôles aléatoires ou liés à des événements (sommets internationaux, opérations antifraude) allongent les files. Les vendredis d’été, au début et à la fin de la saison de ski et lors des ponts italiens, le trafic touristique s’ajoute à celui des pendulaires.`,
 ],
 },

 '/guida-frontaliere/trasferimento-auto': {
 en: [
 'The car transfer guide covers procedures for registering an Italian vehicle in Switzerland and vice versa: customs clearance, MFK technical inspection, insurance, and timelines for re-registration.',
 'For cross-border workers using an Italian-plated vehicle, it explains the rules for driving in Switzerland: time limits, Swiss-valid insurance, fines, and special cases with company vehicles.',
 'Key topics include the temporary import rules (Form 15.30), the 60-day re-export deadline, and the documentation needed for customs clearance at the Stabio or Chiasso offices.',
 'Transferring a vehicle between countries involves significant costs: the 4% motor vehicle tax (customs duty on cars has been zero since 2024) and 8.1% import VAT (neither is due on a car admitted as household effects), the MFK technical inspection fee (CHF 100–250), new Swiss registration (CHF 50–120), and mandatory Swiss-valid insurance. Italian de-registration fees and PRA charges also apply. In total, transferring an average car from Italy to Switzerland costs CHF 2,500–5,000 depending on the vehicle\'s declared value.',
 'The documentation process typically takes 4–8 weeks from start to finish. Required documents include the original Italian registration certificate (carta di circolazione), proof of ownership, a valid EU roadworthiness certificate (revisione), customs Form 18.44 if the car is imported as household effects, and proof of Swiss residence or employment. Starting the process early and booking the MFK inspection in advance is critical, as waiting times at Ticino inspection centres can exceed three weeks.',
 ],
 de: [
 'Der Leitfaden zum Autotransfer deckt die Verfahren zur Ummatrikulierung eines italienischen Fahrzeugs in der Schweiz und umgekehrt ab: Verzollung, MFK-Prüfung, Versicherung und Fristen für die Ummeldung.',
 'Für Grenzgänger mit italienischem Kennzeichen werden die Fahrregeln in der Schweiz erläutert: Zeitlimits, in der Schweiz gültige Versicherung, Bussen und Sonderfälle mit Geschäftsfahrzeugen.',
 'Wichtige Themen sind die Regeln zur vorübergehenden Einfuhr (Formular 15.30), die 60-Tage-Wiederausfuhrfrist und die für die Verzollung am Zollamt Stabio oder Chiasso erforderlichen Dokumente.',
 'Der Fahrzeugtransfer zwischen den Ländern verursacht erhebliche Kosten: 4 % Automobilsteuer (Zölle auf Autos betragen seit 2024 null) und 8,1 % Einfuhr-MwSt. (beides entfällt für Übersiedlungsgut), MFK-Prüfungsgebühr (CHF 100–250), Schweizer Neuanmeldung (CHF 50–120) und eine obligatorische, in der Schweiz gültige Versicherung. Zusätzlich fallen italienische Abmeldegebühren und PRA-Kosten an. Insgesamt kostet der Transfer eines durchschnittlichen Autos CHF 2.500–5.000.',
 'Das Dokumentationsverfahren dauert üblicherweise 4–8 Wochen. Erforderliche Unterlagen sind die italienische Zulassungsbescheinigung (Carta di Circolazione), Eigentumsnachweis, ein gültiges EU-Prüfzeugnis (Revisione), Zollformular 18.44, falls das Auto als Übersiedlungsgut eingeführt wird, sowie Nachweis des Schweizer Wohnsitzes oder der Beschäftigung. Eine frühzeitige Planung und rechtzeitige Buchung der MFK-Prüfung ist entscheidend, da die Wartezeiten an Tessiner Prüfstellen drei Wochen übersteigen können.',
 ],
 fr: [
 'Le guide de transfert auto couvre les procédures d\'immatriculation d\'un véhicule italien en Suisse et vice versa : dédouanement, contrôle technique MFK, assurance et délais de réimmatriculation.',
 'Pour les frontaliers utilisant un véhicule à plaques italiennes, il explique les règles de circulation en Suisse : limites de temps, assurance valable en Suisse, amendes et cas particuliers avec véhicules d\'entreprise.',
 'Les sujets clés incluent les règles d\'importation temporaire (formulaire 15.30), le délai de réexportation de 60 jours et les documents nécessaires au dédouanement aux bureaux de Stabio ou Chiasso.',
 'Le transfert d\'un véhicule entre les deux pays implique des coûts importants : impôt sur les véhicules de 4 % (les droits de douane sur les voitures sont nuls depuis 2024) et TVA à l\'importation de 8,1 % (aucun des deux n\'est dû pour un effet de déménagement), frais du contrôle technique MFK (CHF 100–250), nouvelle immatriculation suisse (CHF 50–120) et assurance obligatoire valable en Suisse. Des frais de radiation italiens et des charges PRA s\'ajoutent. Au total, le transfert d\'une voiture moyenne coûte CHF 2 500–5 000.',
 'La procédure documentaire prend généralement 4 à 8 semaines. Les documents requis comprennent le certificat d\'immatriculation italien original (carta di circolazione), la preuve de propriété, un contrôle technique EU valide (revisione), le formulaire douanier 18.44 si la voiture est importée comme effet de déménagement, et la preuve de résidence ou d\'emploi en Suisse. Commencer tôt et réserver le contrôle MFK à l\'avance est crucial, car les délais d\'attente au Tessin peuvent dépasser trois semaines.',
 ],
 },
 '/guida-frontaliere/': {
 en: [
 'The cross-border guide collects practical and up-to-date information for those who work in Ticino and live in Italy: administrative procedures, permits, required documents and practical tips.',
 'Each section is designed to be consulted independently and contains direct links to official forms, relevant offices, and calculation tools to verify practical implications immediately.',
 'The guides cover the entire cross-border lifecycle: from first employment to retirement, including unemployment, car transfer, border crossings, and cross-border maternity/paternity leave.',
 '<p class="s-tTvoK-">Source: <a class="s-OsohZU" href="https://www.seco.admin.ch" rel="noopener">SECO - State Secretariat for Economic Affairs</a></p>',
 ],
 de: [
 'Der Grenzgänger-Leitfaden sammelt praktische und aktuelle Informationen für alle, die im Tessin arbeiten und in Italien leben: Verwaltungsverfahren, Bewilligungen, erforderliche Dokumente und praktische Tipps.',
 'Jeder Abschnitt ist für eigenständige Nutzung konzipiert und enthält direkte Links zu offiziellen Formularen, zuständigen Ämtern und Berechnungstools zur sofortigen Überprüfung praktischer Auswirkungen.',
 'Die Leitfäden decken den gesamten Grenzgänger-Lebenszyklus ab: vom ersten Arbeitstag bis zur Pensionierung, einschliesslich Arbeitslosigkeit, Autotransfer, Grenzübergänge und grenzüberschreitendem Mutter-/Vaterschaftsurlaub.',
 '<p class="s-tTvoK-">Quelle: <a class="s-OsohZU" href="https://www.seco.admin.ch" rel="noopener">SECO - Staatssekretariat für Wirtschaft</a></p>',
 ],
 fr: [
 'Le guide frontalier rassemble des informations pratiques et actualisées pour ceux qui travaillent au Tessin et vivent en Italie : procédures administratives, permis, documents requis et conseils pratiques.',
 'Chaque section est conçue pour être consultée de manière indépendante et contient des liens directs vers les formulaires officiels, les bureaux compétents et les outils de calcul pour vérifier immédiatement les implications pratiques.',
 'Les guides couvrent l\'ensemble du cycle de vie du frontalier : du premier emploi à la retraite, en passant par le chômage, le transfert auto, les postes frontières et le congé maternité/paternité transfrontalier.',
 '<p class="s-tTvoK-">Source : <a class="s-OsohZU" href="https://www.seco.admin.ch" rel="noopener">SECO - Secrétariat d\'État à l\'économie</a></p>',
 ],
 },

 // ───── Glossary ───────────────────────────────────────────────
 '/glossario-frontaliere/': {
 it: [
 'Il glossario fornisce definizioni chiare e contestualizzate dei termini tecnici che ogni frontaliere incontra quotidianamente: sigle fiscali (AVS, LPP, LAMal, IRPEF, INPS), documenti amministrativi (CU, Modello 730, Lohnausweis, Formulario U1) e concetti giuridici (domicilio fiscale, stabile organizzazione, quasi-residente, tassazione concorrente).',
 'Ogni voce è scritta con linguaggio accessibile e collegata agli strumenti del sito che utilizzano quel concetto. Ad esempio, dalla definizione di "imposta alla fonte" puoi accedere direttamente al simulatore di busta paga, e dalla voce "LPP" al calcolatore previdenziale. Questo approccio trasforma il glossario da semplice dizionario a punto di navigazione operativo.',
 'Comprendere questi termini è essenziale per leggere correttamente la busta paga svizzera, la dichiarazione dei redditi italiana, le comunicazioni ufficiali della Divisione delle contribuzioni ticinese e le lettere dell\'Agenzia delle Entrate. La terminologia bilingue (italiano-tedesco e italiano-francese) aiuta anche nelle comunicazioni dirette con le autorità svizzere.',
 'Il glossario copre anche le differenze terminologiche tra i sistemi svizzero e italiano: ad esempio, "contributi sociali" in Italia corrisponde a "Sozialabzüge" in Svizzera; "certificazione unica" (CU) è l\'equivalente italiano del "Lohnausweis" svizzero; e "pensione di vecchiaia INPS" ha il suo corrispettivo nel primo pilastro AVS/AHV svizzero. Queste corrispondenze evitano confusione nei documenti transfrontalieri.',
 'Le voci vengono aggiornate regolarmente in base alle novità legislative, alle modifiche dei regolamenti cantonali e alle domande più frequenti della community di frontalieri. Ogni termine include riferimenti alle fonti normative ufficiali (leggi federali, accordi bilaterali, circolari dell\'AFC) per consentire un approfondimento autonomo.',
 ],
 en: [
 'The glossary provides clear, contextualised definitions of technical terms every cross-border worker encounters: fiscal acronyms (AVS, LPP, LAMal, IRPEF, INPS), administrative documents (CU, Modello 730, Lohnausweis, U1 Form), and legal concepts (fiscal domicile, permanent establishment, quasi-resident, concurrent taxation).',
 'Each entry is written in accessible language and linked to the site\'s tools that use that concept. For example, from the definition of "withholding tax" you can access the payslip simulator directly, and from the "LPP" entry the pension calculator. This approach transforms the glossary from a simple dictionary into a practical navigation hub.',
 'Understanding these terms is crucial for reading Swiss payslips, Italian tax declarations, official communications from the Ticino tax division, and letters from the Italian Revenue Agency. Bilingual terminology (Italian-German and Italian-French) also helps with direct communications to Swiss authorities.',
 'The glossary also covers terminological differences between the Swiss and Italian systems: for example, "contributi sociali" in Italy corresponds to "Sozialabzüge" in Switzerland; "certificazione unica" (CU) is the Italian equivalent of the Swiss "Lohnausweis"; and "pensione di vecchiaia INPS" has its counterpart in the Swiss first-pillar AVS/AHV. These correspondences prevent confusion in cross-border documents.',
 'Entries are regularly updated based on legislative changes, cantonal regulation amendments, and the most frequent questions from the cross-border worker community. Each term includes references to official regulatory sources (federal laws, bilateral agreements, AFC circulars) to enable independent further research.',
 ],
 de: [
 'Das Glossar bietet verständliche, kontextualisierte Definitionen der Fachbegriffe, die jeder Grenzgänger antrifft: Steuerabkürzungen (AHV, BVG, KVG, IRPEF, INPS), Verwaltungsdokumente (CU, Modello 730, Lohnausweis, Formular U1) und juristische Konzepte (Steuerdomizil, Betriebsstätte, Quasi-Ansässigkeit, konkurrierende Besteuerung).',
 'Jeder Eintrag ist in allgemeinverständlicher Sprache verfasst und mit den Tools der Website verknüpft, die das jeweilige Konzept verwenden. Von der Definition „Quellensteuer" gelangen Sie direkt zum Lohnabrechnungssimulator, vom Eintrag „BVG" zum Vorsorgerechner. Dieser Ansatz verwandelt das Glossar von einem einfachen Wörterbuch in einen praktischen Navigationsknotenpunkt.',
 'Das Verständnis dieser Begriffe ist entscheidend für das Lesen von Schweizer Lohnabrechnungen, italienischen Steuererklärungen, offiziellen Mitteilungen der Tessiner Steuerverwaltung und Schreiben der italienischen Steuerbehörde. Die zweisprachige Terminologie (Italienisch-Deutsch und Italienisch-Französisch) hilft auch bei der direkten Kommunikation mit Schweizer Behörden.',
 'Das Glossar deckt auch terminologische Unterschiede zwischen dem schweizerischen und italienischen System ab: „contributi sociali" in Italien entspricht „Sozialabzüge" in der Schweiz; „certificazione unica" (CU) ist das italienische Äquivalent zum Schweizer „Lohnausweis"; und die „pensione di vecchiaia INPS" hat ihre Entsprechung in der ersten Säule AHV/AVS. Diese Zuordnungen vermeiden Verwirrung bei grenzüberschreitenden Dokumenten.',
 'Die Einträge werden regelmässig aktualisiert basierend auf Gesetzesänderungen, kantonalen Verordnungsanpassungen und den häufigsten Fragen der Grenzgänger-Community. Jeder Begriff enthält Verweise auf offizielle Rechtsquellen (Bundesgesetze, bilaterale Abkommen, ESTV-Rundschreiben) für eigenständige Vertiefung.',
 ],
 fr: [
 'Le glossaire fournit des définitions claires et contextualisées des termes techniques que tout frontalier rencontre : sigles fiscaux (AVS, LPP, LAMal, IRPEF, INPS), documents administratifs (CU, Modello 730, Lohnausweis, formulaire U1) et concepts juridiques (domicile fiscal, établissement stable, quasi-résident, taxation concurrente).',
 'Chaque entrée est rédigée dans un langage accessible et reliée aux outils du site qui utilisent ce concept. Par exemple, depuis la définition d\'« impôt à la source », vous accédez directement au simulateur de fiche de paie, et depuis l\'entrée « LPP » au calculateur de prévoyance. Cette approche transforme le glossaire d\'un simple dictionnaire en un hub de navigation pratique.',
 'Comprendre ces termes est essentiel pour lire les fiches de paie suisses, les déclarations fiscales italiennes, les communications officielles de la division des contributions tessinoise et les courriers de l\'administration fiscale italienne. La terminologie bilingue (italien-allemand et italien-français) aide aussi pour la communication directe avec les autorités suisses.',
 'Le glossaire couvre aussi les différences terminologiques entre les systèmes suisse et italien : par exemple, « contributi sociali » en Italie correspond à « Sozialabzüge » en Suisse ; « certificazione unica » (CU) est l\'équivalent italien du « Lohnausweis » suisse ; et la « pensione di vecchiaia INPS » a son correspondant dans le 1er pilier AVS/AHV. Ces correspondances évitent la confusion dans les documents transfrontaliers.',
 'Les entrées sont régulièrement mises à jour en fonction des évolutions législatives, des modifications réglementaires cantonales et des questions les plus fréquentes de la communauté frontalière. Chaque terme inclut des références aux sources normatives officielles (lois fédérales, accords bilatéraux, circulaires AFC) pour permettre un approfondissement autonome.',
 ],
 },

 // ───── FAQ ────────────────────────────────────────────────────
 '/domande-frequenti-frontalieri': {
 en: [
 'The FAQ answers the most common questions from cross-border workers between Switzerland and Italy: "Do I need to file a tax return in Italy?", "How much do I pay for health insurance?", "Does the EUR 10,000 franchise apply to my case?".',
 'Each answer includes updated regulatory references and direct links to the site\'s simulators to calculate the impact on your specific situation.',
 'Questions are organised by topic — tax, pension, healthcare, administrative — and updated regularly based on legislative changes and the most recurring queries from the community.',
 ],
 de: [
 'Die FAQ beantwortet die häufigsten Fragen von Grenzgängern zwischen der Schweiz und Italien: „Muss ich in Italien eine Steuererklärung einreichen?", „Wie viel zahle ich für Krankenversicherung?", „Gilt die EUR-10.000-Franchise für meinen Fall?".',
 'Jede Antwort enthält aktuelle Gesetzesverweise und direkte Links zu den Simulatoren der Website, um die Auswirkungen auf Ihre individuelle Situation zu berechnen.',
 'Die Fragen sind nach Themen geordnet — Steuern, Vorsorge, Gesundheit, Verwaltung — und werden regelmässig auf Basis von Gesetzesänderungen und den häufigsten Anfragen der Community aktualisiert.',
 ],
 fr: [
 'La FAQ répond aux questions les plus courantes des frontaliers entre la Suisse et l\'Italie : « Dois-je faire une déclaration de revenus en Italie ? », « Combien coûte l\'assurance maladie ? », « La franchise de 10 000 EUR s\'applique-t-elle à mon cas ? ».',
 'Chaque réponse inclut des références réglementaires actualisées et des liens directs vers les simulateurs du site pour calculer l\'impact sur votre situation spécifique.',
 'Les questions sont organisées par thème — fiscal, prévoyance, santé, administratif — et mises à jour régulièrement en fonction des évolutions législatives et des interrogations les plus fréquentes de la communauté.',
 ],
 },

 // ───── Living in Ticino ───────────────────────────────────────
 '/vivere-in-ticino/operatori-telefonici': {
 en: [
 'The mobile operators comparison analyses the most affordable plans for those who live in Italy and work in Switzerland: roaming coverage, cross-border plans, call costs, and data in border areas.',
 'For cross-border workers, mobile connectivity is critical: you need coverage in both countries, no extra charge for daily roaming, and flexible data options during your commute.',
 'The comparison includes Swiss providers (Swisscom, Salt, Sunrise) and Italian ones (Iliad, ho., Vodafone), with details on cross-border add-ons, eSIM support, and coverage quality in the Ticino border area.',
 ],
 de: [
 'Der Mobilfunk-Vergleich analysiert die günstigsten Tarife für Personen, die in Italien leben und in der Schweiz arbeiten: Roaming-Abdeckung, grenzüberschreitende Tarife, Gesprächskosten und Daten im Grenzgebiet.',
 'Für Grenzgänger ist mobile Konnektivität entscheidend: Abdeckung in beiden Ländern, keine Zusatzkosten für tägliches Roaming und flexible Datenoptionen während des Pendelns.',
 'Der Vergleich umfasst Schweizer Anbieter (Swisscom, Salt, Sunrise) und italienische (Iliad, ho., Vodafone), mit Details zu grenzüberschreitenden Zusatzoptionen, eSIM-Unterstützung und Netzqualität im Tessiner Grenzgebiet.',
 ],
 fr: [
 'Le comparateur d\'opérateurs mobiles analyse les offres les plus avantageuses pour ceux qui vivent en Italie et travaillent en Suisse : couverture roaming, forfaits transfrontaliers, coûts d\'appel et données dans les zones frontalières.',
 'Pour les frontaliers, la connectivité mobile est essentielle : couverture dans les deux pays, pas de frais supplémentaires pour le roaming quotidien et options data flexibles pendant le trajet.',
 'Le comparateur inclut les opérateurs suisses (Swisscom, Salt, Sunrise) et italiens (Iliad, ho., Vodafone), avec des détails sur les options transfrontalières, le support eSIM et la qualité de couverture dans la zone frontalière tessinoise.',
 ],
 },
 '/vivere-in-ticino/spesa-e-shopping': {
 en: [
 'The grocery cost calculator compares prices of a standard basket between Swiss supermarkets (Migros, Coop, Denner) and Italian ones (Esselunga, Lidl, Eurospin), accounting for the CHF-EUR exchange rate.',
 "Prices vary by product, retailer, exchange rate and date. Compare the same basket using current shop prices and check customs rules before bringing goods across the border.",
 'The tool also highlights customs rules for goods crossing the border, VAT refund thresholds, and practical tips on which products offer the best savings when purchased on the Italian side.',
 ],
 de: [
 'Der Einkaufskostenrechner vergleicht die Preise eines Standardwarenkorbs zwischen Schweizer Supermärkten (Migros, Coop, Denner) und italienischen (Esselunga, Lidl, Eurospin) unter Berücksichtigung des CHF-EUR-Wechselkurses.',
 "Preise hängen von Produkt, Geschäft, Wechselkurs und Zeitpunkt ab. Vergleichen Sie denselben Warenkorb anhand aktueller Preise und prüfen Sie vor dem Grenzübertritt die Zollbestimmungen.",
 'Das Tool zeigt auch Zollregeln für den Warenverkehr über die Grenze, MwSt-Erstattungsschwellen und praktische Tipps, welche Produkte auf der italienischen Seite die grössten Einsparungen bieten.',
 ],
 fr: [
 'Le calculateur du coût des courses compare les prix d\'un panier type entre les supermarchés suisses (Migros, Coop, Denner) et italiens (Esselunga, Lidl, Eurospin), en tenant compte du taux de change CHF-EUR.',
 "Les prix varient selon les produits, les magasins, le taux de change et la période. Comparez un panier identique à partir de prix actuels et vérifiez les règles douanières avant de franchir la frontière.",
 'L\'outil met aussi en évidence les règles douanières pour les marchandises traversant la frontière, les seuils de remboursement de TVA et des conseils pratiques sur les produits offrant les meilleures économies côté italien.',
 ],
 },
 '/vivere-in-ticino/costo-della-vita': {
 en: [
 "Eurostat’s 2025 household-consumption price-level index (EU average=100) places Switzerland at about 171 and Italy at about 100. It is a national purchasing-power comparison, not a city-level rent comparison or a household budget. Source: https://ec.europa.eu/eurostat/databrowser/view/tec00120/default/table?lang=en.",
 "There is no saving percentage that applies to everyone. A G or B permit describes a residence situation and does not by itself determine the tax result; compare the household’s actual housing, healthcare, commuting and tax circumstances.",
 "For a useful comparison, use current listings for similar homes and a like-for-like grocery basket, then add transport, health coverage and taxes applicable to your situation. Prices change by municipality, neighbourhood, household and date; the national Eurostat index cannot predict individual savings.",
 ],
 de: [
 "Der Eurostat-Preisniveauindex 2025 für den privaten Konsum (EU-Durchschnitt=100) weist für die Schweiz ungefähr 171 und für Italien ungefähr 100 aus. Es handelt sich um einen nationalen Kaufkraftvergleich, nicht um einen Mietvergleich einzelner Städte oder ein Haushaltsbudget. Quelle: https://ec.europa.eu/eurostat/databrowser/view/tec00120/default/table?lang=en.",
 "Ein allgemeiner Sparprozentsatz gilt nicht für alle. G und B beschreiben unterschiedliche Wohnsitzsituationen und bestimmen das steuerliche Ergebnis nicht allein; vergleichen Sie die tatsächlichen Kosten für Wohnung, Gesundheit, Arbeitsweg und Steuern.",
 "Vergleichen Sie aktuelle Inserate für ähnliche Wohnungen und einen vergleichbaren Warenkorb und berücksichtigen Sie danach Arbeitsweg, Krankenversicherung und die für Sie geltenden Steuern. Preise ändern sich je nach Gemeinde, Quartier, Haushalt und Zeitpunkt; der nationale Eurostat-Index sagt keine individuelle Ersparnis voraus.",
 ],
 fr: [
 "L’indice Eurostat 2025 des niveaux de prix de la consommation des ménages (moyenne UE=100) situe la Suisse autour de 171 et l’Italie autour de 100. Il s’agit d’une comparaison nationale fondée sur les parités de pouvoir d’achat, pas d’une comparaison des loyers par ville ou d’un budget familial. Source : https://ec.europa.eu/eurostat/databrowser/view/tec00120/default/table?lang=en.",
 "Aucun pourcentage d’économie ne vaut pour tout le monde. Les permis G et B décrivent des situations de résidence et ne déterminent pas à eux seuls le régime fiscal ; comparez logement, santé, déplacements et impôts selon votre situation.",
 "Pour une comparaison utile, consultez des annonces récentes de logements similaires et comparez un panier de courses équivalent, puis ajoutez les déplacements, l’assurance maladie et les impôts applicables. Les prix varient selon la commune, le quartier, le ménage et la période ; l’indice national Eurostat ne permet pas de prévoir une économie individuelle.",
 ],
 },
 '/vivere-in-ticino/asili-nido': {
 en: [
 'The nursery comparator lists a sample of childcare facilities in Ticino, with indicative fee ranges, opening hours and waiting lists.',
 'For cross-border families with young children, the choice of nursery is crucial: in Ticino, as in Italy, the fee depends on the municipality, the facility and family income. Ask for the current price list before comparing.',
 ],
 de: [
 'Der Kita-Vergleich führt eine Auswahl von Betreuungseinrichtungen im Tessin auf, mit ungefähren Tarifspannen, Öffnungszeiten und Wartelisten.',
 'Für Grenzgängerfamilien mit Kleinkindern ist die Wahl der Kita entscheidend: Im Tessin wie in Italien hängt der Tarif von der Gemeinde, der Einrichtung und dem Familieneinkommen ab. Verlangen Sie vor dem Vergleich die aktuelle Preisliste.',
 ],
 fr: [
 'Le comparateur de crèches présente un échantillon de structures d’accueil au Tessin, avec des fourchettes de tarifs, des horaires et des listes d’attente indicatifs.',
 'Pour les familles frontalières avec de jeunes enfants, le choix de la crèche est déterminant : au Tessin comme en Italie, le tarif dépend de la commune, de la structure et du revenu familial. Demandez la grille tarifaire à jour avant de comparer.',
 ],
 },
 '/vivere-in-ticino/ristrutturazioni': {
 en: [
 'The renovation calculator compares building works costs between Switzerland and Italy, factoring in Italian tax deductions (50% renovation bonus, 65% Ecobonus) and Ticino cantonal incentives.',
 'For cross-border workers who own property, Italian renovation and energy-saving deductions can be claimed on the income tax return, significantly reducing the net cost of the work.',
 'The calculator details eligible expenses, maximum deductible ceilings, and the 10-year instalment recovery schedule that applies to the Italian bonus ristrutturazione and Ecobonus schemes.',
 ],
 de: [
 'Der Renovierungsrechner vergleicht die Kosten für Bauarbeiten zwischen der Schweiz und Italien unter Berücksichtigung der italienischen Steuerabzüge (50 % Renovierungsbonus, 65 % Ecobonus) und Tessiner Kantonsincentives.',
 'Für Grenzgänger mit Immobilienbesitz können italienische Renovierungs- und Energiesparabzüge in der Steuererklärung geltend gemacht werden, was die Nettokosten der Arbeiten erheblich senkt.',
 'Der Rechner zeigt förderfähige Ausgaben, Höchstgrenzen für Abzüge und den 10-Jahres-Ratenabzug, der für den italienischen Bonus Ristrutturazione und den Ecobonus gilt.',
 ],
 fr: [
 'Le calculateur de rénovation compare les coûts de travaux entre la Suisse et l\'Italie, en tenant compte des déductions fiscales italiennes (bonus 50 % rénovation, Ecobonus 65 %) et des incitations cantonales tessinoises.',
 'Pour les frontaliers propriétaires, les déductions italiennes pour rénovation et économies d\'énergie peuvent être portées en déduction dans la déclaration de revenus, réduisant significativement le coût net des travaux.',
 'Le calculateur détaille les dépenses éligibles, les plafonds déductibles maximaux et le plan de récupération en 10 annuités applicable au bonus ristrutturazione et à l\'Ecobonus italiens.',
 ],
 },
 '/vivere-in-ticino/aziende-svizzera-italiana': {
 en: [
 'The companies directory lists the major employers in southern Switzerland (Canton Ticino), organized by sector: banking, insurance, pharmaceutical, IT, manufacturing, retail, public administration, and international organizations.',
 'For cross-border workers seeking employment, the directory provides key data on each company: sector, approximate headcount, location, and links to their careers pages for direct applications.',
 'The interactive map view pinpoints employer locations across Ticino, highlighting key economic sectors: pharmaceuticals in the Mendrisiotto, banking and finance in Lugano, and logistics along the Chiasso corridor. Canton Ticino\'s growing startup ecosystem, supported by USI and SUPSI incubators, also offers opportunities in tech and biotech for cross-border professionals.',
 ],
 de: [
 'Das Firmenverzeichnis listet die wichtigsten Arbeitgeber der Südschweiz (Kanton Tessin) nach Branche auf: Banken, Versicherungen, Pharma, IT, Industrie, Detailhandel, öffentliche Verwaltung und internationale Organisationen.',
 'Für Grenzgänger auf Jobsuche bietet das Verzeichnis Eckdaten zu jedem Unternehmen: Branche, ungefähre Mitarbeiterzahl, Standort und Links zu den Karriereseiten für Direktbewerbungen.',
 'Die interaktive Kartenansicht zeigt Arbeitgeberstandorte im gesamten Tessin und hebt die wirtschaftlichen Schwerpunkte hervor: Pharmaindustrie im Mendrisiotto, Banken und Finanzen in Lugano sowie Logistik entlang des Chiasso-Korridors. Das wachsende Startup-Ökosystem des Kantons, unterstützt durch die Inkubatoren der USI und SUPSI, bietet zudem Chancen in Tech und Biotech für Grenzgänger.',
 ],
 fr: [
 'L\'annuaire des entreprises répertorie les principaux employeurs de Suisse méridionale (Canton du Tessin) par secteur : banques, assurances, pharmaceutique, IT, industrie, commerce, administration publique et organisations internationales.',
 'Pour les frontaliers en recherche d\'emploi, l\'annuaire fournit des données clés sur chaque entreprise : secteur, effectif approximatif, localisation et liens vers les pages carrières pour des candidatures directes.',
 'La carte interactive localise les employeurs à travers le Tessin, mettant en évidence les secteurs économiques clés : industrie pharmaceutique dans le Mendrisiotto, banques et finance à Lugano, et logistique le long du corridor de Chiasso. L\'écosystème startup en croissance du canton, soutenu par les incubateurs de l\'USI et de la SUPSI, offre également des opportunités en tech et biotech pour les professionnels frontaliers.',
 ],
 },
 '/vivere-in-ticino/': {
 en: [
 'The "Living in Ticino" section covers practical aspects of daily life for those who work in the canton: housing, transport, shopping, family services, and leisure.',
 'Information is designed both for those considering a move to Switzerland and for those who stay in Italy and want to optimize daily commuting and cross-border living expenses.',
 'Practical coverage areas include housing market analysis for both sides of the border, transport options from train schedules to border crossing traffic, supermarket and shopping cost comparisons, childcare availability and fees, mobile phone plan comparisons, and home renovation cost calculators with Italian tax deduction benefits.',
 '<p class="s-tTvoK-">Source: <a class="s-OsohZU" href="https://www.bfs.admin.ch" rel="noopener">Federal Statistical Office (FSO)</a></p>',
 ],
 de: [
 'Der Bereich „Leben im Tessin" deckt praktische Aspekte des Alltags für im Kanton Arbeitende ab: Wohnen, Transport, Einkaufen, Familiendienste und Freizeit.',
 'Die Informationen richten sich sowohl an Personen, die einen Umzug in die Schweiz erwägen, als auch an jene, die in Italien bleiben und das tägliche Pendeln und die Lebenshaltungskosten als Grenzgänger optimieren möchten.',
 'Behandelte Praxisthemen umfassen die Wohnungsmarktanalyse beiderseits der Grenze, Transportoptionen von Zugfahrplänen bis Grenzübergangsverkehr, Supermarkt- und Einkaufskostenvergleiche, Verfügbarkeit und Kosten von Kinderbetreuung, Handytarifvergleiche sowie Renovierungskostenrechner mit italienischen Steuerabzugsmöglichkeiten.',
 '<p class="s-tTvoK-">Quelle: <a class="s-OsohZU" href="https://www.bfs.admin.ch" rel="noopener">Bundesamt für Statistik (BFS)</a></p>',
 ],
 fr: [
 'La section « Vivre au Tessin » couvre les aspects pratiques de la vie quotidienne pour ceux qui travaillent dans le canton : logement, transports, courses, services familiaux et loisirs.',
 'Les informations s\'adressent aussi bien à ceux qui envisagent un déménagement en Suisse qu\'à ceux qui restent en Italie et souhaitent optimiser le trajet quotidien et les dépenses de la vie transfrontalière.',
 'Les domaines pratiques couverts comprennent l\'analyse du marché immobilier des deux côtés de la frontière, les options de transport des horaires de trains au trafic frontalier, les comparaisons de coûts en supermarché, la disponibilité et les tarifs des crèches, les comparaisons de forfaits téléphoniques et les calculateurs de coûts de rénovation avec déductions fiscales italiennes.',
 '<p class="s-tTvoK-">Source : <a class="s-OsohZU" href="https://www.bfs.admin.ch" rel="noopener">Office fédéral de la statistique (OFS)</a></p>',
 ],
 },

 // ───── Statistics ─────────────────────────────────────────────
 '/statistiche/': {
 en: [
 'The statistics section presents aggregate data and trends on the cross-border phenomenon in Ticino: number of G permits by sector, average salary trends, cantonal unemployment rate, and border crossing traffic flows.',
 'Data comes from official sources (USTAT, SECO, FSO) and is updated periodically. Interactive charts allow exploration of time series and comparison of different periods.',
 'All charts are fully interactive: hover over data points for detailed values, filter by year or sector, and export visualisations for reports. Data is sourced from USTAT (Ticino cantonal statistics), SECO (State Secretariat for Economic Affairs), and the FSO (Federal Statistical Office), ensuring reliability and transparency in every figure presented.',
 '<p class="s-tTvoK-">Source: <a class="s-OsohZU" href="https://www.bfs.admin.ch" rel="noopener">Federal Statistical Office (FSO)</a> · <a class="s-OsohZU" href="https://www.seco.admin.ch" rel="noopener">SECO</a></p>',
 ],
 de: [
 'Der Statistikbereich präsentiert aggregierte Daten und Trends zum Grenzgängerphänomen im Tessin: Anzahl der G-Bewilligungen nach Branche, durchschnittliche Gehaltsentwicklung, kantonale Arbeitslosenquote und Verkehrsströme an den Grenzübergängen.',
 'Die Daten stammen aus offiziellen Quellen (USTAT, SECO, BFS) und werden regelmässig aktualisiert. Interaktive Grafiken ermöglichen die Erkundung von Zeitreihen und den Vergleich verschiedener Perioden.',
 'Alle Diagramme sind vollständig interaktiv: Fahren Sie mit der Maus über Datenpunkte für Detailwerte, filtern Sie nach Jahr oder Branche und exportieren Sie Visualisierungen für Berichte. Die Daten stammen von USTAT (Tessiner Kantonsstatistik), SECO (Staatssekretariat für Wirtschaft) und dem BFS (Bundesamt für Statistik) — für Zuverlässigkeit und Transparenz bei jeder dargestellten Kennzahl.',
 '<p class="s-tTvoK-">Quelle: <a class="s-OsohZU" href="https://www.bfs.admin.ch" rel="noopener">Bundesamt für Statistik (BFS)</a> · <a class="s-OsohZU" href="https://www.seco.admin.ch" rel="noopener">SECO</a></p>',
 ],
 fr: [
 'La section statistiques présente des données agrégées et des tendances sur le phénomène frontalier au Tessin : nombre de permis G par secteur, évolution des salaires moyens, taux de chômage cantonal et flux de trafic aux postes frontières.',
 'Les données proviennent de sources officielles (USTAT, SECO, OFS) et sont mises à jour périodiquement. Les graphiques interactifs permettent d\'explorer les séries temporelles et de comparer différentes périodes.',
 'Tous les graphiques sont entièrement interactifs : survolez les points de données pour les valeurs détaillées, filtrez par année ou secteur, et exportez les visualisations pour vos rapports. Les données proviennent de l\'USTAT (statistique cantonale tessinoise), du SECO (Secrétariat d\'État à l\'économie) et de l\'OFS (Office fédéral de la statistique), garantissant fiabilité et transparence pour chaque chiffre présenté.',
 '<p class="s-tTvoK-">Source : <a class="s-OsohZU" href="https://www.bfs.admin.ch" rel="noopener">Office fédéral de la statistique (OFS)</a> · <a class="s-OsohZU" href="https://www.seco.admin.ch" rel="noopener">SECO</a></p>',
 ],
 },

 // ───── Homepage (all locales) ─────────────────────────────────
 '/': {
 en: [
 'Frontaliere Ticino is the reference platform for cross-border workers between Switzerland (Canton Ticino) and Italy: it offers tax simulators, service comparators, practical guides, and decision-making tools updated for 2026.',
 'On the homepage you will find a quick summary of the most relevant news for cross-border workers, the data point of the week from official sources, and fast access to all the main simulators: net salary, payslip, permit comparison, bonuses, leave, and residence.',
 'The platform is designed for mobile-first consulting during commute times: every section has a precise goal, with concise entry points and complete deep-dives on dedicated pages.',
 ],
 de: [
 'Frontaliere Ticino ist die Referenzplattform für Grenzgänger zwischen der Schweiz (Kanton Tessin) und Italien: Sie bietet Steuersimuloren, Dienstleistungsvergleiche, praktische Leitfäden und Entscheidungshilfen, aktualisiert für 2026.',
 'Auf der Startseite finden Sie eine schnelle Zusammenfassung der relevantesten Nachrichten für Grenzgänger, den Datenpunkt der Woche aus offiziellen Quellen und schnellen Zugang zu allen Hauptsimulatoren: Nettogehalt, Lohnabrechnung, Bewilligungsvergleich, Boni, Urlaub und Wohnsitz.',
 'Die Plattform ist für die mobile Nutzung während der Pendelzeiten konzipiert: Jeder Abschnitt hat ein präzises Ziel, mit kompakten Einstiegspunkten und vollständigen Vertiefungen auf den jeweiligen Unterseiten.',
 ],
 fr: [
 'Frontaliere Ticino est la plateforme de référence pour les travailleurs frontaliers entre la Suisse (Canton du Tessin) et l\'Italie : elle propose des simulateurs fiscaux, des comparateurs de services, des guides pratiques et des outils d\'aide à la décision mis à jour pour 2026.',
 'Sur la page d\'accueil, vous trouverez un résumé rapide des actualités les plus pertinentes pour les frontaliers, le chiffre de la semaine issu de sources officielles, et un accès rapide à tous les simulateurs principaux : salaire net, fiche de paie, comparaison de permis, bonus, congés et résidence.',
 'La plateforme est conçue pour une consultation mobile pendant les trajets : chaque section a un objectif précis, avec des points d\'entrée concis et des approfondissements complets sur les pages dédiées.',
 ],
 },

 // ───── Glossary entries (generic, for terms without specific editorial) ──
 // This matches individual entries like /glossario-frontaliere/lohnausweis
 // since SECTION_EDITORIAL_KEYS sorts longest-first and this is more specific
 // than /glossario-frontaliere/ which is the index page.
 // Note: NOT used — individual entries match the /glossario-frontaliere/ prefix.
 // Extended editorial for the glossary section is in the existing key above.

 // ───── Border crossing waiting times (generic, for individual crossings) ──
 // Note: Individual crossings like /guida-frontaliere/tempi-attesa-dogana/lanzo-d-intelvi-arogno
 // match /guida-frontaliere/tempi-attesa-dogana which is already defined above.

 // ───── Articles hub ──────────────────────────────────────────
 '/articoli-frontaliere/': {
 en: [
 'The cross-border worker articles section is an editorially curated hub covering the key topics that matter to those who work in Ticino and live in Italy: taxation under the 2020 Agreement, LAMal vs Italian NHS health insurance, pension planning across two countries, and practical administrative procedures.',
 'Each article includes concrete scenarios with real numbers, links to the relevant calculators, and references to current Swiss and Italian legislation so you can immediately verify how the information applies to your situation.',
 'Articles are categorised by topic — fiscal, practical, news, pension — and updated whenever the law changes or new official data is published. The collection covers both new cross-border workers navigating the system for the first time and experienced workers optimising their financial position.',
 ],
 de: [
 'Der Grenzgänger-Artikelbereich ist ein redaktionell kuratierter Hub, der die wichtigsten Themen für Personen abdeckt, die im Tessin arbeiten und in Italien leben: Besteuerung nach dem Abkommen von 2020, KVG- vs. italienisches NHS-Krankenversicherung, grenzüberschreitende Altersvorsorge und praktische Verwaltungsverfahren.',
 'Jeder Artikel enthält konkrete Szenarien mit echten Zahlen, Links zu den relevanten Rechnern und Verweise auf aktuelle Schweizer und italienische Gesetzgebung, damit Sie sofort überprüfen können, wie die Informationen auf Ihre Situation zutreffen.',
 'Artikel sind nach Thema kategorisiert — Steuer, Praktisch, Aktuell, Vorsorge — und werden aktualisiert, wenn sich Gesetze ändern oder neue offizielle Daten veröffentlicht werden.',
 ],
 fr: [
 'La section articles frontaliers est un hub éditorial couvrant les sujets clés pour ceux qui travaillent au Tessin et vivent en Italie : fiscalité selon l\'Accord de 2020, assurance maladie LAMal vs SSN italien, prévoyance retraite transfrontalière et procédures administratives pratiques.',
 'Chaque article inclut des scénarios concrets avec de vrais chiffres, des liens vers les calculateurs pertinents et des références à la législation suisse et italienne en vigueur pour vérifier immédiatement comment l\'information s\'applique à votre situation.',
 'Les articles sont catégorisés par thème — fiscal, pratique, actualité, retraite — et mis à jour à chaque changement législatif ou publication de nouvelles données officielles.',
 ],
 },

 // ───── Ticinese dialect (striking distance target) ──────────
 '/dialetto-ticinese': {
 it: [
 'Il <strong>dialetto ticinese</strong> appartiene al gruppo lombardo-alpino occidentale ed è parlato in Canton Ticino, nelle valli italofone dei Grigioni (Mesolcina, Calanca, Val Bregaglia, Val Poschiavo) e in alcune zone dell\'Insubria italiana. Pur condividendo radici con il lombardo milanese e comasco, presenta peculiarità fonetiche e lessicali proprie legate alla storia linguistica della Svizzera italiana.',
 '<strong>Le 10 espressioni più usate al lavoro in Ticino</strong>: 1) "Ciao, cume la va?" (saluto informale tra colleghi); 2) "A gh\'è un casòtt" (c\'è un caos, usato in cantiere e in ufficio); 3) "Dà una man" (dare una mano, aiutare); 4) "Mangià on toch" (fare la pausa pranzo veloce); 5) "Fà fadiga" (faticare su un progetto); 6) "Tirà via" (portare a termine un compito); 7) "Vegn chì" (vieni qui, usato per chiamare un collega); 8) "L\'è mia cüra mia" (non è compito mio); 9) "Bon fin setimana" (buon fine settimana); 10) "Stà trancuill" (stai tranquillo, rassicurante).',
 '<strong>Parole in dialetto ticinese</strong> più frequenti nella vita quotidiana del frontaliere: <em>pèn</em> (pane), <em>aqua</em> (acqua), <em>cafè</em> (caffè), <em>scià</em> (qui), <em>là</em> (lì), <em>gatt</em> (gatto), <em>cà</em> (casa), <em>strada</em> (strada), <em>auto</em> (auto), <em>trenin</em> (treno), <em>pizz</em> (un po\'), <em>miga</em> (non/mica), <em>boccia</em> (bottiglia), <em>scerpa</em> (sciarpa), <em>pizzigà</em> (pizzicare). Molte parole sono comprensibili a chi parla lombardo lombardo o milanese, ma con pronuncia e accenti che rivelano l\'origine svizzero-italiana di chi le usa.',
 '<strong>Differenze tra dialetto ticinese e italiano standard</strong>: il ticinese conserva la <em>u</em> lombarda (pronunciata come la "u" francese), elide le vocali finali ("andà" invece di "andare"), raddoppia consonanti ("tucc" per "tutti"), e integra germanismi storici come <em>umbrèla</em> (ombrello, dal tedesco) o calchi francesi risalenti al periodo napoleonico. L\'italiano standard si è diffuso in Ticino solo nell\'Ottocento con l\'alfabetizzazione, mentre il dialetto è rimasto la lingua quotidiana nelle valli fino al Novecento.',
 'Per i <a href="https://frontaliereticino.ch/cerca-lavoro-ticino/">frontalieri che lavorano in Ticino</a>, imparare qualche espressione dialettale facilita l\'integrazione con i colleghi svizzeri, soprattutto nei settori dell\'edilizia, dell\'ospitalità e dell\'artigianato dove il dialetto è ancora vivo. Nei contesti professionali formali (banche, uffici pubblici, sanità) prevale l\'italiano standard, ma il dialetto resta un indicatore di familiarità culturale e viene spesso apprezzato come segno di rispetto per la cultura locale.',
 ],
 en: [
 'The Ticinese dialect belongs to the Western Lombard-Alpine group and is spoken in Canton Ticino, the Italian-speaking valleys of Grisons (Mesolcina, Calanca, Bregaglia, Poschiavo), and parts of Italian Insubria. While sharing roots with Milanese and Comasque Lombard, it has distinctive phonetic and lexical features tied to the linguistic history of Italian-speaking Switzerland.',
 'Understanding basic Ticinese phrases helps cross-border workers integrate with Swiss colleagues, especially in construction, hospitality, and trades where dialect is still widely spoken. Common expressions include "cume la va?" (how are you?), "dà una man" (give a hand), and "bon fin setimana" (have a good weekend). Each phrase carries cultural weight beyond its literal meaning.',
 'Ticinese preserves the Lombard "u" (pronounced like French "u"), drops final vowels (andà instead of andare), doubles consonants (tucc for tutti), and retains historical Germanisms from centuries of Swiss influence. Standard Italian only spread in Ticino during the 19th century with universal literacy; dialect remained the everyday language in valleys well into the 20th century.',
 'In formal professional contexts (banking, public administration, healthcare) standard Italian prevails, but dialect serves as a marker of cultural familiarity. Cross-border workers who pick up dialect expressions are often welcomed as a sign of respect for local culture — a useful soft skill when building long-term relationships with Ticino colleagues and employers.',
 ],
 de: [
 'Der Tessiner Dialekt gehört zur westlichen lombardisch-alpinen Sprachgruppe und wird im Kanton Tessin, in den italienischsprachigen Tälern Graubündens (Misox, Calancatal, Bergell, Puschlav) und in Teilen der italienischen Insubrien gesprochen. Er teilt Wurzeln mit dem Mailänder und Comasker Lombardisch, weist aber eigene phonetische und lexikalische Merkmale auf, die mit der Sprachgeschichte der italienischsprachigen Schweiz verbunden sind.',
 'Grundlegende Tessiner Ausdrücke zu beherrschen hilft Grenzgängern, sich mit Schweizer Kollegen zu verständigen, besonders im Bauwesen, Gastgewerbe und Handwerk, wo der Dialekt lebendig geblieben ist. Häufige Redewendungen sind "cume la va?" (wie geht\'s?), "dà una man" (eine Hand geben, helfen) und "bon fin setimana" (schönes Wochenende). Jede Wendung trägt kulturelle Bedeutung über den wörtlichen Sinn hinaus.',
 'Der Tessinerdialekt bewahrt das lombardische "u" (ausgesprochen wie das französische "u"), lässt Endvokale weg, verdoppelt Konsonanten und integriert historische Germanismen aus Jahrhunderten Schweizer Einflusses. Standarditalienisch verbreitete sich im Tessin erst im 19. Jahrhundert; der Dialekt blieb bis weit ins 20. Jahrhundert Alltagssprache in den Tälern.',
 'In formalen beruflichen Kontexten (Banken, Verwaltung, Gesundheitswesen) herrscht Standarditalienisch vor, aber der Dialekt dient als Zeichen kultureller Vertrautheit. Grenzgänger, die Dialektausdrücke aufschnappen, werden oft als Zeichen des Respekts für die lokale Kultur willkommen geheissen — eine nützliche Soft Skill für langfristige Beziehungen zu Tessiner Kollegen und Arbeitgebern.',
 ],
 fr: [
 'Le dialecte tessinois appartient au groupe lombard-alpin occidental et est parlé dans le canton du Tessin, les vallées italophones des Grisons (Mésolcine, Calanca, Bregaglia, Poschiavo) et certaines parties de l\'Insubrie italienne. Il partage ses racines avec le lombard milanais et comasque, mais présente des traits phonétiques et lexicaux distincts liés à l\'histoire linguistique de la Suisse italienne.',
 'Connaître quelques expressions tessinoises aide les frontaliers à s\'intégrer avec les collègues suisses, surtout dans la construction, l\'hôtellerie et l\'artisanat où le dialecte reste vivant. Expressions courantes : "cume la va?" (comment ça va ?), "dà una man" (donner un coup de main), "bon fin setimana" (bon week-end). Chaque formule porte une valeur culturelle au-delà du sens littéral.',
 'Le tessinois préserve le "u" lombard (prononcé comme le "u" français), supprime les voyelles finales, redouble les consonnes et conserve des germanismes historiques issus des siècles d\'influence suisse. L\'italien standard ne s\'est répandu au Tessin qu\'au XIXe siècle ; le dialecte est resté la langue quotidienne dans les vallées jusqu\'au XXe siècle.',
 'Dans les contextes professionnels formels (banques, administration, santé) l\'italien standard prévaut, mais le dialecte est un marqueur de familiarité culturelle. Les frontaliers qui adoptent des expressions dialectales sont souvent accueillis comme un signe de respect pour la culture locale — une compétence sociale utile pour tisser des relations durables avec collègues et employeurs tessinois.',
 ],
 },

 // ───── Ticino public holidays ────────────────────────────────
 '/tasse-e-pensione/festivita-ticino': {
 en: [
 "<p class=\"s-3DDKBR\"><strong>Looking for 2027?</strong> Next year's dates, weekdays and long weekends are on the page <a class=\"s-U9K6Vf\" href=\"https://frontaliereticino.ch/en/public-holidays-ticino/\">public holidays in Ticino</a>.</p>",
 "Canton Ticino has 15 official public holidays, set by the cantonal law of 15 December 2009 (RL 843.200): New Year, Epiphany, St Joseph's Day, Easter Monday, 1 May, Ascension, Whit Monday, Corpus Christi, Saints Peter and Paul, 1 August, Assumption, All Saints, Immaculate Conception, Christmas and St Stephen's Day. Good Friday and 2 January are not official holidays. With 15 days, Ticino and Schwyz have more official holidays than any other canton.",
 "In 2026 three holidays fall on a Saturday (1 August, 15 August and 26 December) and one on a Sunday (1 November); the other eleven fall between Monday and Friday. The law gives no substitute day off for a holiday at the weekend: if your collective or individual contract provides one, the contract applies.",
 "By law, 1 August is paid (Federal Constitution, art. 110 para. 3). For the other holidays it depends on your contract: individual, collective or standard. This also applies to workers paid by the hour.",
 "The Employment Act (art. 20a) treats 1 August, and at most eight other holidays chosen by the canton, like Sundays. On those days the rules on Sunday work apply: the employee must consent and, if the Sunday work is temporary, a 50% wage supplement is due (art. 19 para. 3). Any other surcharge or compensatory time is decided by the <a class=\"s-U9K6Vf\" href=\"https://frontaliereticino.ch/contratti-lavoro-svizzera/\">collective agreement of your sector</a>. The Employment Act does not cover every category of worker.",
 "Cross-border workers in Ticino follow the calendar of their place of work. Italian holidays such as 25 April, 2 June and local patron saint days are not public holidays in Ticino: to stay home you need annual leave or time off agreed with your employer. Conversely, St Joseph's Day, Ascension, Whit Monday, Corpus Christi and Saints Peter and Paul are holidays in Ticino but normally working days in Italy.",
 "Long weekends in 2026: with one day of leave you get four days off around St Joseph's Day (Thursday 19 March, take Friday 20), Ascension (Thursday 14 May, take Friday 15), Corpus Christi (Thursday 4 June, take Friday 5) and the Immaculate Conception (Tuesday 8 December, take Monday 7). Without leave you have Easter (4 to 6 April) and Saints Peter and Paul (27 to 29 June). Leave has to be agreed with your employer.",
 "The legal minimum annual leave is four weeks, and five weeks up to the age of 20 (art. 329a Code of Obligations). A collective or individual contract may give more.",
 "<p class=\"s-JBVO9H\">Sources: <a class=\"s-OsohZU\" href=\"https://m3.ti.ch/CAN/RLeggi/public/index.php/raccolta-leggi/pdfatto/atto/568\" rel=\"noopener\">Ticino law on official public holidays, RL 843.200, art. 1 (Italian)</a> · <a class=\"s-OsohZU\" href=\"https://www.fedlex.admin.ch/eli/cc/1966/57_57_57/fr#art_19\" rel=\"noopener\">Employment Act, art. 19 para. 3 and art. 20a (French)</a> · <a class=\"s-OsohZU\" href=\"https://www.fedlex.admin.ch/eli/cc/27/317_321_377/en#art_329_a\" rel=\"noopener\">Code of Obligations, art. 329a</a> · <a class=\"s-OsohZU\" href=\"https://www.fedlex.admin.ch/eli/cc/1999/404/en#art_110\" rel=\"noopener\">Federal Constitution, art. 110</a></p>",
 ],
 de: [
 "<p class=\"s-3DDKBR\"><strong>Sie suchen 2027?</strong> Daten, Wochentage und Brückentage des nächsten Jahres stehen auf der Seite <a class=\"s-U9K6Vf\" href=\"https://frontaliereticino.ch/de/feiertage-tessin/\">Feiertage im Tessin</a>.</p>",
 "<h2 class=\"s-lEEXLG\">Feiertage Tessin 2026: vollständiger offizieller Kalender</h2>",
 "Der Kanton Tessin hat 15 offizielle Feiertage, festgelegt im kantonalen Gesetz vom 15. Dezember 2009 (RL 843.200): Neujahr, Dreikönigstag, Josefstag, Ostermontag, 1. Mai, Auffahrt, Pfingstmontag, Fronleichnam, Peter und Paul, 1. August, Mariä Himmelfahrt, Allerheiligen, Mariä Empfängnis, Weihnachten und Stephanstag. Karfreitag und 2. Januar sind keine offiziellen Feiertage. Mit 15 Tagen hat das Tessin zusammen mit Schwyz die meisten Feiertage aller Kantone.",
 "<h2 class=\"s-FoMhWG\">Kalender Feiertage Tessin 2026</h2>",
 "<div class=\"s-Tzz0X_\"><table class=\"s-bzA9D0\"><thead><tr class=\"s-3WzZY3\"><th class=\"s-oF89cR\">Datum</th><th class=\"s-oF89cR\">Wochentag</th><th class=\"s-oF89cR\">Feiertag</th><th class=\"s-oF89cR\">Typ</th></tr></thead><tbody><tr><td class=\"s-z725d5\">Do 1. Jan 2026</td><td class=\"s-z725d5\">Donnerstag</td><td class=\"s-z725d5\">Neujahr</td><td class=\"s-z725d5\">Kantonal (TI)</td></tr><tr><td class=\"s-z725d5\">Di 6. Jan 2026</td><td class=\"s-z725d5\">Dienstag</td><td class=\"s-z725d5\">Dreikönigstag</td><td class=\"s-z725d5\">Kantonal (TI)</td></tr><tr><td class=\"s-z725d5\">Do 19. Mär 2026</td><td class=\"s-z725d5\">Donnerstag</td><td class=\"s-z725d5\">Josefstag</td><td class=\"s-z725d5\">Kantonal (TI)</td></tr><tr><td class=\"s-z725d5\">Mo 6. Apr 2026</td><td class=\"s-z725d5\">Montag</td><td class=\"s-z725d5\">Ostermontag</td><td class=\"s-z725d5\">Kantonal (TI)</td></tr><tr><td class=\"s-z725d5\">Fr 1. Mai 2026</td><td class=\"s-z725d5\">Freitag</td><td class=\"s-z725d5\">Tag der Arbeit</td><td class=\"s-z725d5\">Kantonal (TI)</td></tr><tr><td class=\"s-z725d5\">Do 14. Mai 2026</td><td class=\"s-z725d5\">Donnerstag</td><td class=\"s-z725d5\">Auffahrt</td><td class=\"s-z725d5\">Kantonal (TI)</td></tr><tr><td class=\"s-z725d5\">Mo 25. Mai 2026</td><td class=\"s-z725d5\">Montag</td><td class=\"s-z725d5\">Pfingstmontag</td><td class=\"s-z725d5\">Kantonal (TI)</td></tr><tr><td class=\"s-z725d5\">Do 4. Jun 2026</td><td class=\"s-z725d5\">Donnerstag</td><td class=\"s-z725d5\">Fronleichnam</td><td class=\"s-z725d5\">Kantonal (TI)</td></tr><tr><td class=\"s-z725d5\">Mo 29. Jun 2026</td><td class=\"s-z725d5\">Montag</td><td class=\"s-z725d5\">Peter und Paul</td><td class=\"s-z725d5\">Kantonal (TI)</td></tr><tr class=\"s-ATnCqo\"><td class=\"s-z725d5\"><strong>Sa 1. Aug 2026</strong></td><td class=\"s-z725d5\">Samstag</td><td class=\"s-z725d5\">Schweizer Bundesfeier</td><td class=\"s-z725d5\">Bundesfeiertag</td></tr><tr class=\"s-ATnCqo\"><td class=\"s-z725d5\"><strong>Sa 15. Aug 2026</strong></td><td class=\"s-z725d5\">Samstag</td><td class=\"s-z725d5\">Mariä Himmelfahrt</td><td class=\"s-z725d5\">Kantonal (TI)</td></tr><tr><td class=\"s-z725d5\">So 1. Nov 2026</td><td class=\"s-z725d5\">Sonntag</td><td class=\"s-z725d5\">Allerheiligen</td><td class=\"s-z725d5\">Kantonal (TI)</td></tr><tr><td class=\"s-z725d5\">Di 8. Dez 2026</td><td class=\"s-z725d5\">Dienstag</td><td class=\"s-z725d5\">Mariä Empfängnis</td><td class=\"s-z725d5\">Kantonal (TI)</td></tr><tr><td class=\"s-z725d5\">Fr 25. Dez 2026</td><td class=\"s-z725d5\">Freitag</td><td class=\"s-z725d5\">Weihnachten</td><td class=\"s-z725d5\">Kantonal (TI)</td></tr><tr><td class=\"s-z725d5\">Sa 26. Dez 2026</td><td class=\"s-z725d5\">Samstag</td><td class=\"s-z725d5\">Stephanstag</td><td class=\"s-z725d5\">Kantonal (TI)</td></tr></tbody></table></div>",
 "<h2 class=\"s-FoMhWG\">Was passiert, wenn ein Feiertag auf ein Wochenende fällt?</h2>",
 "2026 fallen drei Feiertage auf einen Samstag (1. August, 15. August und 26. Dezember) und einer auf einen Sonntag (1. November); die übrigen elf liegen zwischen Montag und Freitag. Das Gesetz gibt keinen Anspruch auf einen Ersatztag: Sieht der Gesamt- oder Einzelarbeitsvertrag einen vor, gilt der Vertrag.",
 "<h2 class=\"s-FoMhWG\">Lohn und Arbeit an Feiertagen</h2>",
 "Von Gesetzes wegen bezahlt ist der 1. August (Bundesverfassung, Art. 110 Abs. 3). Bei den übrigen Feiertagen gilt der Vertrag: Einzel-, Gesamt- oder Normalarbeitsvertrag. Das gilt auch für Beschäftigte im Stundenlohn.",
 "Das Arbeitsgesetz (Art. 20a) stellt den 1. August und höchstens acht weitere vom Kanton bestimmte Feiertage den Sonntagen gleich. An diesen Tagen gelten die Regeln der Sonntagsarbeit: Die Arbeitnehmenden müssen einverstanden sein, und bei vorübergehender Sonntagsarbeit ist ein Lohnzuschlag von 50 % geschuldet (Art. 19 Abs. 3). Weitere Zuschläge und Kompensationen regelt der <a class=\"s-U9K6Vf\" href=\"https://frontaliereticino.ch/contratti-lavoro-svizzera/\">Gesamtarbeitsvertrag Ihrer Branche</a>. Das Arbeitsgesetz gilt nicht für alle Arbeitnehmerkategorien.",
 "<h2 class=\"s-FoMhWG\">Italienische und Schweizer Feiertage: was für Grenzgänger gilt</h2>",
 "Grenzgänger im Tessin richten sich nach dem Kalender des Arbeitsorts. Der 25. April, der 2. Juni und die italienischen Patronatsfeste sind im Tessin keine Feiertage: Dafür braucht es Ferien oder eine mit dem Arbeitgeber vereinbarte Freistellung. Umgekehrt sind Josefstag, Auffahrt, Pfingstmontag, Fronleichnam sowie Peter und Paul im Tessin Feiertage, in Italien aber in der Regel Arbeitstage.",
 "<h2 class=\"s-FoMhWG\">Brückentage im Kalender Tessin 2026</h2>",
 "Mit einem Ferientag ergeben sich vier freie Tage am Stück: Josefstag (Donnerstag, 19. März, Freitag 20 frei), Auffahrt (Donnerstag, 14. Mai, Freitag 15), Fronleichnam (Donnerstag, 4. Juni, Freitag 5) und Mariä Empfängnis (Dienstag, 8. Dezember, Montag 7). Für die langen Wochenenden an Ostern (4. bis 6. April) und um Peter und Paul (27. bis 29. Juni) sind keine Ferientage nötig. Ferien müssen mit dem Arbeitgeber abgesprochen werden.",
 "<h2 class=\"s-FoMhWG\">Ferien und Feiertage</h2>",
 "Der gesetzliche Mindestanspruch beträgt vier Wochen Ferien pro Jahr, bis zum vollendeten 20. Altersjahr fünf Wochen (Art. 329a OR). Gesamt- oder Einzelarbeitsverträge können mehr vorsehen.",
 "<p class=\"s-JBVO9H\">Quellen: <a class=\"s-OsohZU\" href=\"https://m3.ti.ch/CAN/RLeggi/public/index.php/raccolta-leggi/pdfatto/atto/568\" rel=\"noopener\">Tessiner Feiertagsgesetz, RL 843.200, Art. 1 (italienisch)</a> · <a class=\"s-OsohZU\" href=\"https://www.fedlex.admin.ch/eli/cc/1966/57_57_57/de#art_20_a\" rel=\"noopener\">Arbeitsgesetz, Art. 19 Abs. 3 und Art. 20a</a> · <a class=\"s-OsohZU\" href=\"https://www.fedlex.admin.ch/eli/cc/27/317_321_377/de#art_329_a\" rel=\"noopener\">Obligationenrecht, Art. 329a</a> · <a class=\"s-OsohZU\" href=\"https://www.fedlex.admin.ch/eli/cc/1999/404/de#art_110\" rel=\"noopener\">Bundesverfassung, Art. 110</a>.</p>",
 ],
 fr: [
 "<p class=\"s-3DDKBR\"><strong>Vous cherchez 2027 ?</strong> Les dates, les jours de la semaine et les ponts de l'an prochain sont sur la page <a class=\"s-U9K6Vf\" href=\"https://frontaliereticino.ch/fr/jours-feries-tessin/\">jours fériés au Tessin</a>.</p>",
 "Le canton du Tessin compte 15 jours fériés officiels, fixés par la loi cantonale du 15 décembre 2009 (RL 843.200) : Nouvel An, Épiphanie, Saint-Joseph, lundi de Pâques, 1er mai, Ascension, lundi de Pentecôte, Fête-Dieu, Saints Pierre et Paul, 1er août, Assomption, Toussaint, Immaculée Conception, Noël et Saint-Étienne. Le Vendredi saint et le 2 janvier ne sont pas des jours fériés officiels. Avec 15 jours, le Tessin est, à égalité avec Schwytz, le canton qui en compte le plus.",
 "En 2026, trois jours fériés tombent un samedi (1er août, 15 août et 26 décembre) et un dimanche (1er novembre) ; les onze autres tombent entre le lundi et le vendredi. La loi ne donne pas droit à un jour de remplacement : si le contrat collectif ou individuel en prévoit un, c'est le contrat qui s'applique.",
 "De par la loi, le 1er août est payé (Constitution fédérale, art. 110, al. 3). Pour les autres jours fériés, c'est le contrat qui compte : contrat individuel, convention collective ou contrat-type. Cela vaut aussi pour les personnes payées à l'heure.",
 "La loi sur le travail (art. 20a) assimile au dimanche le 1er août et au plus huit autres jours fériés choisis par le canton. Ces jours-là, les règles du travail dominical s'appliquent : le consentement du travailleur est nécessaire et, si le travail du dimanche est temporaire, un supplément de salaire de 50 % est dû (art. 19, al. 3). Les autres majorations et compensations relèvent de la <a class=\"s-U9K6Vf\" href=\"https://frontaliereticino.ch/contratti-lavoro-svizzera/\">convention collective de votre branche</a>. La loi sur le travail ne s'applique pas à toutes les catégories de travailleurs.",
 "Au Tessin, le frontalier suit le calendrier du lieu de travail. Le 25 avril, le 2 juin et les fêtes patronales italiennes ne sont pas fériés au Tessin : pour s'absenter, il faut des vacances ou un congé convenu avec l'employeur. À l'inverse, la Saint-Joseph, l'Ascension, le lundi de Pentecôte, la Fête-Dieu et les Saints Pierre et Paul sont fériés au Tessin mais en principe travaillés en Italie.",
 "Ponts 2026 : avec un jour de vacances, on obtient quatre jours d'affilée pour la Saint-Joseph (jeudi 19 mars, prendre le vendredi 20), l'Ascension (jeudi 14 mai, vendredi 15), la Fête-Dieu (jeudi 4 juin, vendredi 5) et l'Immaculée Conception (mardi 8 décembre, lundi 7). Sans vacances, il y a les longs week-ends de Pâques (du 4 au 6 avril) et des Saints Pierre et Paul (du 27 au 29 juin). Les vacances se conviennent avec l'employeur.",
 "Le minimum légal est de quatre semaines de vacances par an, cinq jusqu'à 20 ans révolus (art. 329a du Code des obligations). Une convention collective ou un contrat individuel peut en prévoir davantage.",
 "<p class=\"s-JBVO9H\">Sources : <a class=\"s-OsohZU\" href=\"https://m3.ti.ch/CAN/RLeggi/public/index.php/raccolta-leggi/pdfatto/atto/568\" rel=\"noopener\">Loi tessinoise sur les jours fériés, RL 843.200, art. 1 (en italien)</a> · <a class=\"s-OsohZU\" href=\"https://www.fedlex.admin.ch/eli/cc/1966/57_57_57/fr#art_20_a\" rel=\"noopener\">Loi sur le travail, art. 19, al. 3, et art. 20a</a> · <a class=\"s-OsohZU\" href=\"https://www.fedlex.admin.ch/eli/cc/27/317_321_377/fr#art_329_a\" rel=\"noopener\">Code des obligations, art. 329a</a> · <a class=\"s-OsohZU\" href=\"https://www.fedlex.admin.ch/eli/cc/1999/404/fr#art_110\" rel=\"noopener\">Constitution fédérale, art. 110</a></p>",
 ],
 },

 // ───── Grocery price comparison ─────────────────────────────
 '/compara-servizi/confronta-prezzi-spesa': {
 en: [
 'The grocery price comparator benchmarks a standard weekly shopping basket across Swiss supermarkets (Migros, Coop, Denner, Aldi Suisse) and Italian equivalents (Esselunga, Lidl, Eurospin, Conad), applying the current CHF-EUR exchange rate to show real cost in a single currency.',
 "Compare equivalent products and package sizes across the listed stores where current price information is available. Prices vary by retailer, location, promotion, brand and date; the page does not establish a universal percentage difference between Ticino and nearby Italy.",
 "Use item-level comparisons to identify possible price differences. The result depends on the products and stores being compared; no category is consistently cheaper in every location or period.",
 "When comparing a shopping trip, include the actual extra distance, travel time, fuel or transport cost, and the products you plan to buy. A fixed break-even saving cannot be inferred without those inputs.",
 "Prices for cleaning products, medicines and clothing vary by product, retailer, location and date. Compare the same item and check applicable purchase and import rules before relying on a price difference.",
 ],
 de: [
 'Der Lebensmittelpreisvergleich bewertet einen standardisierten Wocheneinkauf in Schweizer Supermärkten (Migros, Coop, Denner, Aldi Suisse) und italienischen Pendants (Esselunga, Lidl, Eurospin, Conad) und wendet den aktuellen CHF-EUR-Wechselkurs an.',
 "Vergleichen Sie gleichartige Produkte und Packungsgrössen der aufgeführten Händler, sofern aktuelle Preisinformationen vorliegen. Preise unterscheiden sich nach Händler, Ort, Angebot, Marke und Datum; die Seite belegt keinen allgemeinen prozentualen Preisunterschied zwischen Tessin und dem nahen Italien.",
 "Nutzen Sie Einzelvergleiche, um mögliche Preisunterschiede zu erkennen. Das Ergebnis hängt von den verglichenen Produkten und Händlern ab; eine Kategorie ist nicht überall und jederzeit günstiger.",
 "Berücksichtigen Sie beim Vergleich eines Einkaufs die tatsächliche Zusatzstrecke, Fahrzeit, Kraftstoff- oder Transportkosten und die gekauften Produkte. Ohne diese Angaben lässt sich keine feste Gewinnschwelle ableiten.",
 "Die Preise für Reinigungsmittel, Medikamente und Kleidung variieren nach Produkt, Händler, Ort und Datum. Vergleichen Sie denselben Artikel und prüfen Sie die geltenden Kauf- und Einfuhrregeln.",
 ],
 fr: [
 'Le comparateur de prix alimentaires compare un panier de courses hebdomadaire standard dans les supermarchés suisses (Migros, Coop, Denner, Aldi Suisse) et italiens (Esselunga, Lidl, Eurospin, Conad), en appliquant le taux de change CHF-EUR actuel.',
 "Comparez des produits et formats équivalents dans les magasins indiqués lorsque des prix à jour sont disponibles. Les prix varient selon le distributeur, le lieu, les promotions, la marque et la date ; cette page n'établit pas de différence générale en pourcentage entre le Tessin et l'Italie voisine.",
 "Les comparaisons par article peuvent mettre en évidence des écarts de prix possibles. Le résultat dépend des produits et des magasins comparés ; aucune catégorie n'est systématiquement moins chère partout et toute l'année.",
 "Pour comparer un déplacement, prenez en compte la distance supplémentaire réelle, le temps de trajet, le carburant ou le transport et les produits achetés. Sans ces données, aucun seuil fixe de rentabilité ne peut être établi.",
 "Les prix des produits d'entretien, médicaments et vêtements varient selon le produit, le distributeur, le lieu et la date. Comparez le même article et vérifiez les règles d'achat et d'importation applicables.",
 ],
 },

 // ───── Mobile operator comparison ───────────────────────────
 '/compara-servizi/confronta-operatori-mobili': {
 en: [
 'The mobile operator comparator evaluates plans from Swiss operators (Swisscom, Salt, Sunrise, Yallo, Aldi Talk CH) and Italian operators (TIM, Vodafone IT, WindTre, Iliad IT) specifically for cross-border workers who need reliable coverage in both countries without excessive roaming charges.',
 'Key criteria for frontalieri: daily cross-border usage (EU roaming is included in most Italian plans under EU regulation, while Swiss operators are not EU-bound), data allowances for border zone reception gaps, calling between Swiss and Italian numbers, and international transfer costs when sending CHF earnings to an Italian bank account.',
 'The comparison is structured around three typical cross-border usage profiles: commuter (high data, daily crossing), remote-first (occasional border crossing, video calls priority), and family plan (multiple SIMs, children in Italian schools). Select your profile to see the most relevant operator ranking.',
 'A key consideration for frontalieri is the dual-SIM strategy: using an Italian SIM for data-heavy usage at home and an eSIM from a Swiss operator for work calls and local Swiss services. The tool calculates the combined monthly cost of this approach versus a single international plan, showing that dual-SIM typically saves EUR 15-25 per month.',
 'Network coverage quality varies significantly in the border zone: some areas between Chiasso and Como experience frequent handovers between Swiss and Italian cell towers, causing dropped calls and data interruptions. The comparison includes real-world coverage quality scores for the specific border corridors most used by frontalieri commuters.',
 ],
 de: [
 'Der Mobilfunkanbieter-Vergleich bewertet Tarife von Schweizer Anbietern (Swisscom, Salt, Sunrise, Yallo) und italienischen Anbietern (TIM, Vodafone IT, WindTre, Iliad IT) speziell für Grenzgänger, die in beiden Ländern eine zuverlässige Abdeckung ohne übermässige Roaming-Kosten benötigen.',
 'Wesentliche Kriterien: tägliche grenzüberschreitende Nutzung (EU-Roaming ist in den meisten italienischen Tarifen enthalten, während Schweizer Anbieter nicht EU-gebunden sind), Datenkontingente für Empfangslücken in der Grenzzone und Anrufkosten zwischen Schweizer und italienischen Nummern.',
 'Der Vergleich ist nach drei typischen Grenzgänger-Nutzungsprofilen strukturiert: Pendler (hohe Datenmenge, tägliches Überqueren), Remote-First (gelegentliches Grenzüberschreiten, Videokonferenzen) und Familienplan (mehrere SIM-Karten). Wählen Sie Ihr Profil für das relevanteste Anbieterranking.',
 'Eine wichtige Überlegung für Grenzgänger ist die Dual-SIM-Strategie: eine italienische SIM für datenintensive Nutzung zu Hause und eine eSIM eines Schweizer Anbieters für Arbeitsanrufe. Das Tool berechnet die kombinierten monatlichen Kosten und zeigt, dass Dual-SIM typischerweise EUR 15-25 pro Monat spart.',
 'Die Netzabdeckungsqualität variiert erheblich in der Grenzzone: Einige Gebiete zwischen Chiasso und Como erleben häufige Wechsel zwischen Schweizer und italienischen Mobilfunkmasten. Der Vergleich enthält reale Abdeckungsqualitätsbewertungen für die von Grenzgänger-Pendlern am häufigsten genutzten Grenzkorridore.',
 ],
 fr: [
 'Le comparateur d\'opérateurs mobiles évalue les forfaits des opérateurs suisses (Swisscom, Salt, Sunrise, Yallo) et italiens (TIM, Vodafone IT, WindTre, Iliad IT) spécifiquement pour les frontaliers ayant besoin d\'une couverture fiable dans les deux pays sans frais d\'itinérance excessifs.',
 'Critères clés : utilisation transfrontalière quotidienne (le roaming UE est inclus dans la plupart des forfaits italiens selon la réglementation UE, les opérateurs suisses n\'étant pas soumis à l\'UE), quotas de données et coûts d\'appel entre numéros suisses et italiens.',
 'La comparaison est structurée autour de trois profils d\'utilisation frontalière typiques : pendulaire (données élevées, traversée quotidienne), remote-first (traversée occasionnelle, priorité visioconférence) et forfait famille (plusieurs SIM). Sélectionnez votre profil pour le classement le plus pertinent.',
 'Une considération clé pour les frontaliers est la stratégie double SIM : utiliser une SIM italienne pour l\'usage intensif de données à domicile et une eSIM d\'un opérateur suisse pour les appels professionnels. L\'outil calcule le coût mensuel combiné, montrant que le double SIM économise typiquement EUR 15-25 par mois.',
 'La qualité de couverture réseau varie significativement dans la zone frontalière : certaines zones entre Chiasso et Côme subissent des basculements fréquents entre antennes suisses et italiennes. La comparaison inclut des scores de qualité de couverture réels pour les corridors frontaliers les plus empruntés.',
 ],
 },

 // ───── Renovation bonus calculator ──────────────────────────
 '/compara-servizi/calcola-bonus-ristrutturazione': {
 en: [
 'The renovation bonus calculator helps cross-border workers who own property in Italy estimate the net cost of home improvement works after applying Italian fiscal incentives: the 50% renovation deduction (Bonus Ristrutturazione), the 65% Ecobonus for energy efficiency upgrades, the Superbonus for qualifying thermal envelope improvements, and the 36% furniture bonus for new appliances purchased after renovation.',
 'The tool calculates the deduction spread (the bonus is recovered over 10 equal annual IRPEF deductions), the total fiscal saving over the full recovery period, and the effective net cost of the works. It accounts for the EUR 10,000 franchise applicable to new cross-border workers under the 2020 Agreement when calculating how much of the Italian tax liability can absorb the deduction.',
 'For cross-border workers, coordination between Swiss withholding tax paid and Italian IRPEF is critical: the deduction is only valuable if you have Italian tax liability to offset. The calculator shows the breakeven point and recommends whether maximising the deduction is optimal or whether alternative investments offer better after-tax returns given your specific Swiss-Italian tax position.',
 'Eligibility for the Bonus Ristrutturazione 2026 requires the property to be located in Italy and used as a primary or secondary residence. Qualifying works include structural renovations, seismic upgrades, bathroom and kitchen refurbishment, electrical and plumbing overhauls, and energy efficiency improvements. The maximum deductible expenditure is EUR 96,000 per property unit, yielding a maximum 50% deduction of EUR 48,000 spread over 10 years. Cross-border workers must retain all invoices showing traceable bank payments (bonifico parlante).',
 'Cross-border workers claim renovation deductions through their Italian tax return (Modello 730 or Redditi PF), specifically in Section III-A for building renovation expenses. The deduction offsets IRPEF liability — but under the 2020 Agreement, new frontalieri benefit from only a partial Italian tax base due to the EUR 10,000 franchise, which may limit the deductible amount. Workers should verify their projected Italian tax liability before committing to large renovation expenditures to ensure the full deduction can be absorbed over the 10-year recovery period.',
 ],
 de: [
 'Der Renovierungsbonus-Rechner hilft Grenzgängern, die in Italien Immobilien besitzen, die Nettokosten von Renovierungsarbeiten nach Anwendung italienischer Steueranreize zu schätzen: 50% Renovierungsabzug, 65% Ökobonus für Energieeffizienz-Upgrades, Superbonus und 36% Möbelbonus.',
 'Das Tool berechnet die Abzugsverteilung (der Bonus wird über 10 gleiche jährliche IRPEF-Abzüge zurückgewonnen), die gesamte Steuereinsparung über die gesamte Rückgewinnungsperiode und die effektiven Nettokosten. Es berücksichtigt die EUR 10.000-Franchise für neue Grenzgänger nach dem Abkommen von 2020.',
 'Für Grenzgänger ist die Koordination zwischen der in der Schweiz gezahlten Quellensteuer und der italienischen IRPEF entscheidend: Der Abzug ist nur dann wertvoll, wenn Sie eine ausreichende italienische Steuerschuld haben. Der Rechner zeigt den Breakeven-Punkt.',
 'Die Anspruchsberechtigung für den Bonus Ristrutturazione 2026 erfordert, dass die Immobilie in Italien liegt und als Haupt- oder Zweitwohnsitz genutzt wird. Förderfähige Arbeiten umfassen Strukturrenovierungen, Erdbebenertüchtigung, Bad- und Küchenrenovierung, Elektro- und Sanitärsanierung sowie Energieeffizienzverbesserungen. Der maximale abzugsfähige Aufwand beträgt EUR 96.000 pro Wohneinheit — maximal EUR 48.000 Abzug verteilt auf 10 Jahre. Grenzgänger müssen alle Rechnungen mit nachverfolgbaren Banküberweisungen (Bonifico Parlante) aufbewahren.',
 'Grenzgänger beanspruchen Renovierungsabzüge über ihre italienische Steuererklärung (Modello 730 oder Redditi PF), speziell in Abschnitt III-A für Gebäuderenovierungskosten. Der Abzug mindert die IRPEF-Schuld — doch unter dem Abkommen von 2020 profitieren neue Grenzgänger nur von einer teilweisen italienischen Bemessungsgrundlage aufgrund der EUR-10.000-Franchise, was den abzugsfähigen Betrag einschränken kann. Arbeitnehmer sollten ihre voraussichtliche italienische Steuerschuld prüfen, bevor sie grössere Renovierungsausgaben tätigen.',
 ],
 fr: [
 'Le calculateur de bonus rénovation aide les frontaliers propriétaires en Italie à estimer le coût net des travaux après application des incitations fiscales italiennes : déduction rénovation 50%, Écobonus 65% pour travaux d\'efficacité énergétique, Superbonus et bonus mobilier 36%.',
 'L\'outil calcule l\'étalement de la déduction (le bonus est récupéré en 10 tranches annuelles égales de déduction IRPEF), l\'économie fiscale totale sur la période de récupération et le coût net effectif. Il tient compte de la franchise de 10 000 EUR pour les nouveaux frontaliers selon l\'Accord de 2020.',
 'Pour les frontaliers, la coordination entre l\'impôt à la source suisse payé et l\'IRPEF italienne est critique : la déduction n\'est utile que si vous avez une charge fiscale italienne suffisante. Le calculateur montre le point d\'équilibre et recommande la stratégie optimale selon votre position fiscale suisse-italienne.',
 'L\'éligibilité au Bonus Ristrutturazione 2026 exige que le bien soit situé en Italie et utilisé comme résidence principale ou secondaire. Les travaux éligibles comprennent les rénovations structurelles, la mise aux normes antisismiques, la réfection de salle de bains et cuisine, la rénovation électrique et sanitaire, et les améliorations énergétiques. Le plafond de dépenses déductibles est de 96 000 EUR par unité immobilière — soit une déduction maximale de 48 000 EUR étalée sur 10 ans. Les frontaliers doivent conserver toutes les factures avec virements bancaires traçables (bonifico parlante).',
 'Les frontaliers déclarent les déductions rénovation via leur déclaration italienne (Modello 730 ou Redditi PF), spécifiquement dans la Section III-A pour les frais de rénovation immobilière. La déduction réduit l\'IRPEF due — mais sous l\'Accord de 2020, les nouveaux frontaliers ne bénéficient que d\'une base imposable italienne partielle en raison de la franchise de 10 000 EUR, ce qui peut limiter le montant déductible. Il est recommandé de vérifier sa charge fiscale italienne prévisionnelle avant d\'engager de grosses dépenses de rénovation.',
 ],
 },

 // ───── Living in Italy ───────────────────────────────────────
 '/vivere-in-ticino/vivere-in-italia': {
 en: [
 'This section covers the practical realities of living in Italy while working in Swiss Canton Ticino — the daily life of around 79,000 frontalieri who make this choice. Topics covered include Italian border regions (Como, Varese, Verbano-Cusio-Ossola, Novara provinces), commute times to the main border crossings, and the administrative consequences of Italian tax residence.',
 'Italian residence means paying IRPEF and regional/municipal surcharges on your worldwide income, maintaining AIRE registration if moving abroad, and potentially accessing Italian public services (healthcare via Italian NHS, Italian public schools for children, Italian state pension contributions from INPS). The guide maps out all these obligations and entitlements clearly.',
 "For families, the choice depends on school arrangements, healthcare eligibility, housing, taxes and commuting. Italy-resident G-permit workers who meet the requirements may have a health-insurance right of option; check the competent authority’s rules. Housing and everyday expenses vary by municipality and household, so compare current, equivalent costs instead of applying a general saving percentage.",
 'The section includes a detailed municipality comparison tool: enter your workplace in Ticino and the guide suggests optimal Italian comuni based on commute time, rental costs, school quality, local services, and proximity to supermarkets, pharmacies, and public transport connections to the border crossings.',
 'Tax planning for Italian-resident frontalieri requires understanding the interaction between Swiss withholding tax and Italian IRPEF: the guide walks through the annual tax return process step by step, including how to claim the foreign tax credit (Art. 165 TUIR), deduct commuting expenses, and report Swiss social security contributions on your 730/Redditi PF form.',
 ],
 de: [
 'Dieser Bereich deckt die praktischen Realitäten des Lebens in Italien bei der Arbeit im Schweizer Kanton Tessin ab — den Alltag von rund 79.000 Grenzgängern, die diese Wahl treffen. Behandelte Themen: italienische Grenzregionen (Como, Varese, Verbano-Cusio-Ossola, Novara), Pendelzeiten und administrative Konsequenzen des italienischen Steuerwohnsitzes.',
 'Italienischer Wohnsitz bedeutet IRPEF- und Regional-/Kommunalzuschlagszahlungen auf das Welteinkommen, AIRE-Registrierung und potenziellen Zugang zu italienischen öffentlichen Diensten (NHS, Schulen, INPS-Rentenversicherung). Der Leitfaden zeigt alle Pflichten und Ansprüche klar auf.',
 "Für Familien hängt die Entscheidung von Schule, Anspruch auf Gesundheitsversorgung, Wohnung, Steuern und Arbeitsweg ab. In Italien wohnhafte Personen mit G-Bewilligung können bei erfüllten Voraussetzungen ein Optionsrecht bei der Krankenversicherung haben; prüfen Sie die zuständigen Regeln. Wohn- und Alltagskosten variieren nach Gemeinde und Haushalt. Vergleichen Sie aktuelle, gleichartige Ausgaben statt einen allgemeinen Sparprozentsatz anzusetzen.",
 'Der Bereich enthält ein detailliertes Gemeindevergleichstool: Geben Sie Ihren Arbeitsort im Tessin ein und der Leitfaden schlägt optimale italienische Comuni basierend auf Pendelzeit, Mietkosten, Schulqualität, lokalen Dienstleistungen und Nähe zu Grenzübergängen vor.',
 'Die Steuerplanung für in Italien wohnhafte Grenzgänger erfordert das Verständnis der Wechselwirkung zwischen Schweizer Quellensteuer und italienischer IRPEF: Der Leitfaden führt Schritt für Schritt durch die jährliche Steuererklärung, einschliesslich der Beantragung der ausländischen Steuergutschrift (Art. 165 TUIR) und der Geltendmachung von Pendelkosten.',
 ],
 fr: [
 'Cette section couvre les réalités pratiques de la vie en Italie tout en travaillant dans le Canton suisse du Tessin — le quotidien d\'environ 79 000 frontaliers qui font ce choix. Sujets traités : régions frontalières italiennes (provinces de Côme, Varese, Verbano-Cusio-Ossola, Novare), temps de trajet et conséquences administratives de la résidence fiscale italienne.',
 'La résidence italienne implique le paiement de l\'IRPEF et des surtaxes régionales/communales sur les revenus mondiaux, l\'inscription AIRE et l\'accès potentiel aux services publics italiens (SSN, écoles publiques italiennes, cotisations retraite INPS). Le guide présente clairement toutes ces obligations et droits.',
 "Pour les familles, le choix dépend de la scolarité, de l’éligibilité à la couverture santé, du logement, des impôts et des déplacements. Les titulaires d’un permis G résidant en Italie qui remplissent les conditions peuvent disposer d’un droit d’option en matière d’assurance maladie ; vérifiez les règles auprès de l’autorité compétente. Les dépenses varient selon la commune et le ménage : comparez des coûts équivalents et récents plutôt que d’appliquer un pourcentage général.",
 'La section comprend un outil de comparaison détaillé des communes : entrez votre lieu de travail au Tessin et le guide suggère les comuni italiens optimaux basés sur le temps de trajet, les coûts locatifs, la qualité des écoles et la proximité des postes frontières.',
 'La planification fiscale pour les frontaliers résidant en Italie nécessite de comprendre l\'interaction entre l\'impôt à la source suisse et l\'IRPEF italienne : le guide détaille étape par étape le processus de déclaration fiscale annuelle, y compris la demande du crédit d\'impôt étranger (Art. 165 TUIR) et la déduction des frais de déplacement.',
 ],
 },

 // ───── Border municipalities ─────────────────────────────────
 '/vivere-in-ticino/comuni-di-frontiera': {
 en: [
 "This guide explains the Italian municipalities included in the agreement's official 20 km definition for fiscal frontier workers. The definition also concerns work in the Swiss border cantons and, in principle, daily return to the main residence; a permit G alone does not establish fiscal status.",
 'Practical information includes: distance from each comune to the nearest border crossing, commute time estimates to major Ticino employment centres (Lugano, Bellinzona, Locarno, Mendrisio), local public transport links (FerrovieNord, TILO regional rail, FlixBus routes), and rental market data showing average monthly rents versus Ticino equivalents.',
 "A move or change of municipality can affect whether the agreement's definition is met, but distance alone does not set a universal tax rate. The applicable treatment depends on the full facts and the worker's eligibility for the transitional regime.",
 "Compare municipalities using current official boundary information and your own commute, housing and family needs. Rankings or cost estimates are indicative only when their source, coverage and update date are shown.",
 "The 40% financial compensation under the agreement concerns transfers between Switzerland and Italy for qualifying old frontier workers through tax year 2033; it is not a 40% personal tax refund. Moving does not by itself establish eligibility for a different regime.",
 ],
 de: [
 "Dieser Leitfaden erklärt die italienischen Gemeinden, die in der offiziellen 20-km-Definition des Abkommens für steuerliche Grenzgänger enthalten sind. Die Definition betrifft auch die Arbeit in den Schweizer Grenzkantonen und grundsätzlich die tägliche Rückkehr zum Hauptwohnsitz; eine G-Bewilligung allein begründet keinen steuerlichen Status.",
 'Praktische Informationen: Entfernung jeder Gemeinde zum nächsten Grenzübergang, Pendelzeitschätzungen zu wichtigen Tessiner Beschäftigungszentren (Lugano, Bellinzona, Locarno, Mendrisio), ÖPNV-Verbindungen und Mietmarktdaten.',
 "Ein Umzug oder ein Wechsel der Gemeinde kann beeinflussen, ob die Abkommensdefinition erfüllt ist. Die Entfernung allein legt jedoch keinen allgemeinen Steuersatz fest; die Behandlung hängt von den gesamten Umständen und der Berechtigung zum Übergangsregime ab.",
 "Vergleichen Sie Gemeinden anhand aktueller offizieller Gebietsangaben sowie Ihrer eigenen Pendel-, Wohn- und Familienbedürfnisse. Bewertungen und Kostenschätzungen sind nur dann aussagekräftig, wenn Quelle, Umfang und Aktualisierungsdatum angegeben sind.",
 "Die finanzielle Entschädigung von 40 % nach dem Abkommen betrifft Zahlungen zwischen der Schweiz und Italien für anspruchsberechtigte alte Grenzgänger bis zum Steuerjahr 2033; sie ist keine persönliche Steuerrückerstattung von 40 %. Ein Umzug allein begründet keine Berechtigung zu einem anderen Steuerregime.",
 ],
 fr: [
 "Ce guide explique les communes italiennes comprises dans la définition officielle des 20 km de l'accord pour les frontaliers fiscaux. La définition porte aussi sur le travail dans les cantons suisses frontaliers et, en principe, le retour quotidien au domicile principal ; un permis G ne suffit pas à établir le statut fiscal.",
 'Informations pratiques : distance de chaque commune au poste frontière le plus proche, estimations des temps de trajet vers les principaux centres d\'emploi tessinois (Lugano, Bellinzone, Locarno, Mendrisio), liaisons de transport public et données du marché locatif.',
 "Un déménagement ou un changement de commune peut modifier le respect de la définition de l'accord, mais la distance seule ne détermine pas un taux d'imposition universel. Le traitement dépend de l'ensemble des faits et de l'éligibilité au régime transitoire.",
 "Comparez les communes au moyen des informations territoriales officielles à jour et selon vos besoins de trajet, de logement et de famille. Les classements et estimations de coûts ne sont indicatifs que si leur source, leur périmètre et leur date de mise à jour sont précisés.",
 "La compensation financière de 40 % prévue par l'accord concerne les transferts entre la Suisse et l'Italie pour les anciens frontaliers éligibles jusqu'à l'année fiscale 2033 ; il ne s'agit pas d'un remboursement fiscal personnel de 40 %. Un déménagement ne suffit pas à établir l'éligibilité à un autre régime.",
 ],
 },

 // ───── Italian-speaking Swiss schools ───────────────────────
 '/vivere-in-ticino/scuole-svizzera-italiana': {
 en: [
 'The Italian-speaking Swiss schools guide covers the education system in Canton Ticino and the bilingual border areas of Graubünden (Grigioni) for cross-border families considering schooling options in Switzerland. The Ticino system follows the Swiss model: scuola dell\'infanzia (3-6 years), scuola elementare (6-11), scuola media (11-15), and liceo/scuola professionale (15-18).',
 'For cross-border workers with children, enrolling in Ticino schools involves residency status checks — typically B permit holders can enrol children easily, while G permit holders face varying cantonal rules. The guide maps out school zones, lists the main public and private institutions, and explains the Ticino school calendar and holiday schedule.',
 'A cost comparison is included: Ticino public schools are free (with small material fees), while private schools set their own annual fees. Italian public schools in the border provinces offer a cheaper alternative for families living in Italy, with the guide providing commute time estimates and information on Italian-Swiss bilingual school programmes.',
 'For secondary education, the guide covers the unique Ticino "scuola media" system (ages 11-15), which has no direct equivalent in the Italian system, and explains the transition pathways to liceo, scuola professionale, or apprenticeship (formazione duale) — a distinctly Swiss option that combines school with practical training at a company.',
 'Language considerations are important: while instruction is in Italian (making the transition easier for Italian-resident children), Swiss-German is a mandatory second language from scuola media onwards. The guide lists schools with strong language support programmes and explains the cantonal integration support for newly arrived children of frontalieri.',
 ],
 de: [
 'Der Schulführer für die italienischsprachige Schweiz deckt das Bildungssystem im Kanton Tessin und den zweisprachigen Grenzgebieten Graubündens für grenzüberschreitende Familien ab: Scuola dell\'Infanzia (3-6 Jahre), Scuola Elementare (6-11), Scuola Media (11-15) und Liceo/Scuola Professionale (15-18).',
 'Für Grenzgänger mit Kindern beinhaltet die Einschulung im Tessin Wohnsitzprüfungen — B-Bewilligungsinhaber können Kinder in der Regel problemlos anmelden, während G-Bewilligungsinhaber unterschiedlichen Kantonsregeln gegenüberstehen. Der Leitfaden listet Schulzonen, Hauptinstitutionen und erklärt den Tessiner Schulkalender.',
 'Ein Kostenvergleich ist enthalten: Öffentliche Schulen im Tessin sind kostenlos, private Schulen legen ihre Jahresgebühren selbst fest. Italienische öffentliche Schulen in den Grenzprovinzen bieten eine günstigere Alternative für in Italien lebende Familien.',
 'Für die Sekundarstufe behandelt der Leitfaden das einzigartige Tessiner Scuola-Media-System (11-15 Jahre), das kein direktes Äquivalent im italienischen System hat, und erklärt die Übergangswege zum Liceo, zur Scuola Professionale oder zur Berufslehre (formazione duale) — eine typisch schweizerische Option.',
 'Sprachliche Aspekte sind wichtig: Obwohl der Unterricht auf Italienisch erfolgt (was den Übergang für in Italien lebende Kinder erleichtert), ist Deutsch ab der Scuola Media obligatorische Zweitsprache. Der Leitfaden listet Schulen mit starken Sprachförderprogrammen und erklärt die kantonale Integrationsunterstützung.',
 ],
 fr: [
 'Le guide des écoles de Suisse italophone couvre le système éducatif du Canton du Tessin et des zones frontalières bilingues des Grisons pour les familles transfrontalières : scuola dell\'infanzia (3-6 ans), scuola elementare (6-11), scuola media (11-15) et lycée/école professionnelle (15-18).',
 'Pour les frontaliers avec enfants, l\'inscription dans les écoles du Tessin implique des vérifications de statut de résidence — les titulaires de permis B peuvent généralement inscrire leurs enfants facilement, tandis que les titulaires de permis G font face à des règles cantonales variables.',
 'Une comparaison des coûts est incluse : les écoles publiques au Tessin sont gratuites, les écoles privées fixent elles-mêmes leurs frais annuels. Les écoles publiques italiennes dans les provinces frontalières offrent une alternative moins coûteuse pour les familles vivant en Italie.',
 'Pour l\'enseignement secondaire, le guide couvre le système unique tessinois de la "scuola media" (11-15 ans), sans équivalent direct dans le système italien, et explique les voies de transition vers le lycée, l\'école professionnelle ou l\'apprentissage (formazione duale) — une option typiquement suisse.',
 'Les considérations linguistiques sont importantes : bien que l\'enseignement soit en italien (facilitant la transition pour les enfants résidant en Italie), l\'allemand est obligatoire comme deuxième langue dès la scuola media. Le guide liste les écoles avec de solides programmes de soutien linguistique et d\'intégration cantonale.',
 ],
 },

 // ───── Border crossing traffic history ───────────────────────
 '/statistiche/storico-traffico-dogane': {
 en: [
 `The border traffic history section shows the average waits at the main crossings between Ticino and Italy, by day of the week and Swiss time. Choose a crossing and read the grid: each cell is the average of the readings taken in that hour, and a dot marks an hour without readings.`,
 `The grid helps you choose when to leave: compare the morning hours towards Ticino with the late-afternoon hours towards Italy, and see whether another day runs more smoothly. The best and worst times appear only when there are at least four readings.`,
 `The averages come from traffic measurements on the roads leading to the border, supplied by navigation services: the wait is the extra time compared with a clear road. ${BORDER_WAIT_CADENCE.en}`,
 `The past does not tell you what the road is like now: for the current situation open the <a href="/en/border-wait/">border-wait page</a>, which shows the latest reading for each crossing and when it was taken.`,
 `If you can choose how to travel, also consider the TILO regional trains through Chiasso and between Mendrisio and Varese: they do not depend on the queue of cars at customs.`,
 ],
 de: [
 `Der Bereich Grenzverkehr-Verlauf zeigt die durchschnittlichen Wartezeiten an den wichtigsten Übergängen zwischen dem Tessin und Italien, nach Wochentag und Schweizer Zeit. Wählen Sie einen Übergang und lesen Sie das Raster: Jedes Feld ist der Durchschnitt der Messungen dieser Stunde, ein Punkt steht für eine Stunde ohne Messung.`,
 `Das Raster hilft bei der Wahl der Abfahrtszeit: Vergleichen Sie die Morgenstunden Richtung Tessin mit den Stunden am späten Nachmittag Richtung Italien und prüfen Sie, ob es an einem anderen Tag flüssiger läuft. Die beste und die schlechteste Zeit erscheinen erst ab vier Messungen.`,
 `Die Durchschnitte stammen aus Verkehrsmessungen von Navigationsdiensten auf den Strassen zur Grenze: Die Wartezeit ist die zusätzliche Zeit gegenüber freier Strasse. ${BORDER_WAIT_CADENCE.de}`,
 `Die Vergangenheit sagt nicht, wie die Strasse jetzt aussieht: Die aktuelle Lage zeigt die <a href="/de/wartezeit-grenze/">Seite der Grenzwartezeiten</a> mit dem letzten Messwert jedes Übergangs und seiner Uhrzeit.`,
 `Wer das Verkehrsmittel wählen kann, prüft auch die TILO-Regionalzüge über Chiasso und zwischen Mendrisio und Varese: Sie hängen nicht von der Autoschlange am Zoll ab.`,
 ],
 fr: [
 `La section historique du trafic frontalier montre les attentes moyennes aux principaux passages entre le Tessin et l’Italie, par jour de la semaine et à l’heure suisse. Choisissez un passage et lisez la grille : chaque case est la moyenne des mesures de cette heure, un point indique une heure sans mesure.`,
 `La grille aide à choisir l’heure de départ : comparez les heures du matin vers le Tessin avec celles de la fin d’après-midi vers l’Italie, et regardez si un autre jour est plus fluide. Le meilleur et le pire horaire n’apparaissent qu’à partir de quatre mesures.`,
 `Les moyennes viennent de mesures du trafic sur les routes qui mènent à la frontière, fournies par des services de navigation : l’attente est le temps en plus par rapport à une route libre. ${BORDER_WAIT_CADENCE.fr}`,
 `Le passé ne dit pas comment est la route maintenant : pour la situation du moment, ouvrez la <a href="/fr/temps-attente-douane/">page des attentes à la douane</a>, avec la dernière mesure de chaque passage et son heure.`,
 `Si vous pouvez choisir votre moyen de transport, pensez aussi aux trains régionaux TILO via Chiasso et entre Mendrisio et Varèse : ils ne dépendent pas de la file des voitures à la douane.`,
 ],
 },

 // ───── Salary statistics comparison ─────────────────────────
 '/statistiche/confronta-stipendi': {
 en: [
 'The salary statistics section compares median and average gross wages across 24 industry sectors in Canton Ticino (CHF) versus the equivalent Italian provinces of Como, Varese, and Verbano-Cusio-Ossola (EUR), converted at current exchange rates to enable direct comparison of purchasing power.',
 'Data is sourced from the Swiss Federal Statistical Office (FSO/BFS) annual wage survey, ISTAT Italian employment statistics, and the SECO Cantonal Labour Market Monitor, providing a statistically robust picture of the cross-border salary differential by role, experience level, and contract type for 2026.',
 'The comparison is designed to support real negotiation decisions: if you are applying for a role in Ticino or planning to renegotiate, knowing the median salary for your sector and experience level in Switzerland versus Italy gives you objective data to back your position. The tool also calculates the net advantage after Swiss social contributions and cantonal withholding tax versus the Italian equivalent after IRPEF.',
 'Salary differences between Ticino and other Swiss cantons are significant: median wages in Ticino are typically 15–20% lower than in Zurich, Basel, or Geneva. However, Ticino remains attractive for Italian cross-border workers because even lower Swiss salaries translate into higher purchasing power in Italy after CHF-EUR conversion. The comparison helps evaluate whether a role in Ticino offers better net value than a higher-paid position in a more expensive Swiss canton.',
 'When interpreting gross-to-net conversion, cross-border workers must account for withholding tax rates that vary substantially by personal circumstances. A single worker (Table A) earning CHF 70,000 in Ticino pays about 10% withholding tax (2026), while a married sole earner with two children (Table B2) at the same salary pays about 1%. These differences can shift the net advantage by several hundred francs per month, making personal profile data essential for accurate salary comparison.',
 ],
 de: [
 'Die Gehaltsstatistik vergleicht Median- und Durchschnittsbruttogehälter in 24 Branchen im Kanton Tessin (CHF) mit den äquivalenten italienischen Provinzen Como, Varese und Verbano-Cusio-Ossola (EUR), umgerechnet zu aktuellen Wechselkursen für einen direkten Kaufkraftvergleich.',
 'Daten stammen aus der jährlichen BFS-Lohnerhebung, ISTAT-Beschäftigungsstatistiken und dem SECO-Kantonsarbeitsmarktmonitor — eine statistisch robuste Darstellung des grenzüberschreitenden Gehaltsgefälles nach Branche, Erfahrungsstufe und Vertragstyp für 2026.',
 'Der Vergleich unterstützt echte Verhandlungsentscheidungen: Kenntnis des Mediangehalts für Ihren Sektor und Ihre Erfahrungsstufe in der Schweiz versus Italien gibt Ihnen objektive Daten für Gehaltsverhandlungen. Das Tool berechnet auch den Nettovorteil nach Schweizer Sozialabgaben und kantonaler Quellensteuer.',
 'Gehaltsunterschiede zwischen dem Tessin und anderen Schweizer Kantonen sind erheblich: Die Medianlöhne im Tessin liegen typischerweise 15–20 % unter denen in Zürich, Basel oder Genf. Dennoch bleibt das Tessin für italienische Grenzgänger attraktiv, da selbst niedrigere Schweizer Gehälter nach CHF-EUR-Umrechnung eine höhere Kaufkraft in Italien bieten. Der Vergleich hilft einzuschätzen, ob eine Tessiner Stelle einen besseren Nettowert bietet als eine höher bezahlte Position in einem teureren Kanton.',
 'Bei der Interpretation der Brutto-Netto-Umrechnung müssen Grenzgänger die Quellensteuersätze berücksichtigen, die je nach persönlichen Umständen erheblich variieren. Ein lediger Arbeitnehmer (Tabelle A) mit CHF 70.000 zahlt im Tessin rund 10 % Quellensteuer (2026), während ein verheirateter Alleinverdiener mit zwei Kindern (Tabelle B2) beim gleichen Gehalt rund 1 % zahlt. Diese Unterschiede können den Nettovorteil um mehrere hundert Franken monatlich verschieben.',
 ],
 fr: [
 'La section statistiques salariales compare les salaires bruts médians et moyens dans 24 secteurs d\'activité du Canton du Tessin (CHF) versus les provinces italiennes équivalentes de Côme, Varèse et Verbano-Cusio-Ossola (EUR), convertis au taux de change actuel pour une comparaison directe du pouvoir d\'achat.',
 'Les données proviennent de l\'enquête annuelle sur les salaires de l\'OFS, des statistiques d\'emploi ISTAT et du Moniteur du Marché du Travail Cantonal SECO — une image statistiquement robuste du différentiel salarial transfrontalier par rôle, niveau d\'expérience et type de contrat pour 2026.',
 'La comparaison est conçue pour soutenir de vraies décisions de négociation : connaître le salaire médian pour votre secteur en Suisse versus Italie vous donne des données objectives. L\'outil calcule aussi l\'avantage net après cotisations sociales suisses et impôt à la source cantonal.',
 'Les écarts salariaux entre le Tessin et d\'autres cantons suisses sont significatifs : les salaires médians au Tessin sont typiquement 15–20 % inférieurs à ceux de Zurich, Bâle ou Genève. Pourtant, le Tessin reste attractif pour les frontaliers italiens car même les salaires suisses inférieurs offrent un pouvoir d\'achat supérieur en Italie après conversion CHF-EUR. La comparaison aide à évaluer si un poste au Tessin offre une meilleure valeur nette qu\'un poste mieux rémunéré dans un canton plus cher.',
 'Pour interpréter la conversion brut-net, les frontaliers doivent tenir compte des taux d\'imposition à la source qui varient considérablement selon la situation personnelle. Un travailleur célibataire (barème A) gagnant CHF 70 000 au Tessin paie environ 10 % d\'impôt à la source (2026), tandis qu\'une personne mariée, seule à gagner un revenu, avec deux enfants (barème B2) paie environ 1 % au même salaire. Ces différences peuvent décaler l\'avantage net de plusieurs centaines de francs par mois.',
 ],
 },

 // ───── Salary landing pages (for all /calcola-stipendio/stipendio-netto-* pages) ──
 '/calcola-stipendio/stipendio-netto': {
 en: [
 'This salary simulation shows the complete tax breakdown for a cross-border worker at this specific gross income level: Swiss social deductions (AVS 5.3%, unemployment 1.1%, accident insurance, daily sickness benefits), Canton Ticino withholding tax, and Italian IRPEF after the EUR 10,000 franchise under the 2020 Agreement.',
 'The net salary depends on several key parameters: marital status (tax table A for single, C for married), number of dependent children (each child reduces the withholding tax bracket), work percentage, and distance from the Swiss border (the 20 km rule determines whether the old or new fiscal regime applies).',
 'After viewing the simulation, use the "What If" tool to instantly see how changing one parameter (marriage, child, part-time) affects your net pay. You can also compare the result against actual cross-border living costs using the Cost of Living comparator.',
 ],
 de: [
 'Diese Gehaltssimulation zeigt die vollständige Steueraufschlüsselung für einen Grenzgänger auf dieser bestimmten Bruttoeinkommensstufe: Schweizer Sozialabzüge (AHV 5,3 %, Arbeitslosenversicherung 1,1 %, Unfallversicherung, Krankentaggeld), Tessiner Quellensteuer und italienische IRPEF nach der EUR 10.000-Freibetrag gemäss dem Abkommen von 2020.',
 'Das Nettogehalt hängt von mehreren Schlüsselparametern ab: Familienstand (Steuertabelle A für Alleinstehende, C für Verheiratete), Anzahl unterhaltsberechtigter Kinder, Beschäftigungsgrad und Entfernung zur Schweizer Grenze (die 20-km-Regel bestimmt das geltende Steuerregime).',
 'Nutzen Sie nach der Simulation das „Was-wäre-wenn"-Tool, um sofort zu sehen, wie eine Parameteränderung (Heirat, Kind, Teilzeit) Ihr Nettogehalt beeinflusst.',
 ],
 fr: [
 'Cette simulation salariale montre la décomposition fiscale complète pour un frontalier à ce niveau de revenu brut spécifique : déductions sociales suisses (AVS 5,3 %, chômage 1,1 %, assurance accidents, indemnités journalières maladie), impôt à la source du Canton du Tessin et IRPEF italienne après la franchise de 10 000 EUR selon l\'Accord de 2020.',
 'Le salaire net dépend de plusieurs paramètres clés : état civil (barème A pour célibataire, C pour marié), nombre d\'enfants à charge, taux d\'activité et distance de la frontière suisse (la règle des 20 km détermine le régime fiscal applicable).',
 'Après la simulation, utilisez l\'outil « Et si » pour voir instantanément comment la modification d\'un paramètre (mariage, enfant, temps partiel) affecte votre salaire net.',
 ],
 },

 // ───── Calculator: new cross-border workers beyond 20 km ────
 '/calcola-stipendio/nuovi-frontalieri-oltre-20-km': {
 it: [
 "Questa pagina tratta i casi in cui il comune di residenza non rientra nell'elenco ufficiale dei comuni previsto dalla definizione fiscale dell'accordo. Un permesso G e la sola distanza dal confine non bastano a determinare il regime fiscale.",
 "Per i nuovi frontalieri che soddisfano la definizione dell’accordo, la Svizzera applica l’imposta alla fonte pari all’80% dell’aliquota ordinaria e l’Italia tassa il reddito riconoscendo il credito per l’imposta svizzera. Chi abita in un comune fuori dall’elenco non è frontaliere ai sensi dell’Accordo: nel 2026 la Svizzera applica le tabelle ordinarie A, B, C e H; dal 2027 il Ticino usa W, X, Y e Z.",
 "Il regime transitorio dipende dai requisiti dell'articolo 9: attività come frontaliere nei Cantoni interessati il 17 luglio 2023 oppure nel periodo dal 31 dicembre 2018 a tale data, oltre agli altri criteri dell'accordo. Il 40% è una compensazione fra Stati per i vecchi frontalieri qualificati fino al 2033, non un rimborso personale.",
 "Non esiste un importo netto universale per una singola RAL: imposta, contributi e credito dipendono da tabella applicabile, situazione familiare, residenza e requisiti fiscali. Inserisci dati aggiornati nel simulatore e verifica il risultato con le tabelle ufficiali.",
 "Il simulatore fornisce una stima sulla base delle ipotesi mostrate e del cambio utilizzato dal calcolatore. Verifica la tabella corretta e il cambio del giorno; non usare il risultato come determinazione fiscale ufficiale.",
 ],
 en: [
 "This page explains cases where a residence municipality is not included in the official list used by the agreement's fiscal frontier-worker definition. A G permit and distance from the border alone do not determine the tax regime.",
 "For a qualifying new frontier worker, Switzerland withholds 80% of the ordinary source-tax rate and Italy taxes the income with a credit for Swiss tax. Someone living in a municipality outside the list is not a cross-border worker under the agreement: in 2026 Switzerland applies the ordinary tables A, B, C and H; from 2027 Ticino uses W, X, Y and Z.",
 "Transitional status depends on Article 9's requirements, including work as a frontier worker in a relevant canton on 17 July 2023 or between 31 December 2018 and that date, together with the other conditions. The 40% is an intergovernmental compensation for qualifying old frontier workers through 2033, not an individual refund.",
 ],
 de: [
 "Diese Seite behandelt Fälle, in denen die Wohngemeinde nicht in der offiziellen Liste der Gemeinden enthalten ist, die für die steuerliche Grenzgängerdefinition des Abkommens verwendet wird. Eine G-Bewilligung und die Entfernung zur Grenze allein bestimmen das Steuerregime nicht.",
 "Wer in einer Gemeinde ausserhalb der Liste wohnt, ist kein Grenzgänger im Sinne des Abkommens: 2026 wendet die Schweiz die ordentlichen Tarife A, B, C und H an, ab 2027 im Tessin W, X, Y und Z. Wer die Definition erfüllt, zahlt in der Schweiz 80 % der Quellensteuer; Italien besteuert das Einkommen mit Anrechnung der Schweizer Steuer.",
 "Der Übergangsstatus richtet sich nach den Voraussetzungen von Artikel 9, darunter eine Tätigkeit als Grenzgänger in einem betroffenen Kanton am 17. Juli 2023 oder zwischen dem 31. Dezember 2018 und diesem Datum sowie die weiteren Kriterien. Die 40 % sind eine zwischenstaatliche Entschädigung für anspruchsberechtigte alte Grenzgänger bis 2033, keine persönliche Rückerstattung.",
 ],
 fr: [
 "Cette page traite des cas où la commune de résidence ne figure pas dans la liste officielle utilisée par la définition fiscale du frontalier prévue par l'accord. Un permis G et la distance à la frontière ne suffisent pas à déterminer le régime fiscal.",
 "La personne qui habite dans une commune hors liste n’est pas frontalière au sens de l’accord : en 2026 la Suisse applique les barèmes ordinaires A, B, C et H ; dès 2027 le Tessin utilise W, X, Y et Z. Pour celle qui remplit la définition, la Suisse prélève 80 % de l’impôt à la source et l’Italie impose le revenu avec un crédit pour l’impôt suisse.",
 "Le régime transitoire dépend des conditions de l'article 9, notamment d'une activité de frontalier dans un canton concerné le 17 juillet 2023 ou entre le 31 décembre 2018 et cette date, ainsi que des autres critères. Les 40 % sont une compensation entre États pour les anciens frontaliers éligibles jusqu'en 2033, pas un remboursement individuel.",
 ],
 },

 // ───── Calculator: seasonal vs annual work with NASpI ───────
 '/calcola-stipendio/lavoro-stagionale-vs-annuale-naspi-frontalieri': {
 it: [
 "Per i nuovi frontalieri che soddisfano la definizione fiscale dell'accordo, la Svizzera applica un'imposta alla fonte pari all'80% dell'aliquota ordinaria e l'Italia tassa il reddito con credito per l'imposta svizzera. La soglia del 20 km riguarda i Comuni previsti dall'accordo; non si applica l'80% all'80% del reddito.",
 'La <strong>NASpI</strong> è un reddito assimilato a lavoro dipendente: si somma al reddito da frontaliere nella stessa dichiarazione IRPEF, non beneficia della franchigia di €10.000 (che vale solo per il reddito da lavoro estero) ed è quindi tassata insieme al resto sulla stessa base progressiva.',
 'La <strong>durata della NASpI</strong> dipende dalle settimane contribuite negli ultimi 4 anni, al netto di quelle già "consumate" da una NASpI precedente nello stesso periodo: se hai già percepito mesi di NASpI di recente, la spettanza residua per un nuovo evento di disoccupazione è inferiore — verificalo sempre con l\'INPS prima di pianificare uno scenario stagionale.',
 'Un <strong>versamento volontario a un fondo pensione complementare</strong> riduce l\'imponibile IRPEF fino a un massimale annuo (art. 8 D.Lgs. 252/2005), ma è comunque denaro che esce dalle tue tasche quest\'anno: il risparmio fiscale è sempre inferiore all\'importo versato, la convenienza va vista nel lungo periodo (accumulo previdenziale), non sul netto immediato.',
 ],
 en: [
 "For new frontier workers who meet the agreement's fiscal definition, Switzerland withholds 80% of the ordinary source-tax rate and Italy taxes the income with a credit for Swiss tax. The 20 km criterion concerns the municipalities listed under the agreement; the 80% is not tax on only 80% of income.",
 '<strong>NASpI</strong> is income assimilated to employment income: it is added to the frontaliere income in the same IRPEF return, does not benefit from the €10,000 exemption (which applies only to foreign employment income), and is therefore taxed together with the rest on the same progressive base.',
 '<strong>NASpI duration</strong> depends on weeks contributed in the last 4 years, net of weeks already "used" by a prior NASpI in the same period: if you already received NASpI months recently, your residual entitlement for a new unemployment event is lower — always verify with INPS before planning a seasonal scenario.',
 'A <strong>voluntary contribution to a supplementary pension fund</strong> reduces the IRPEF taxable base up to an annual cap (Art. 8 Legislative Decree 252/2005), but it is still money leaving your pocket this year: the tax saving is always lower than the amount contributed, and the benefit should be judged over the long term (retirement savings), not on the immediate net.',
 ],
 de: [
 "Für neue Grenzgänger, die die steuerliche Definition des Abkommens erfüllen, behält die Schweiz 80 % des ordentlichen Quellensteuersatzes ein; Italien besteuert das Einkommen mit Anrechnung der Schweizer Steuer. Das 20-km-Kriterium betrifft die im Abkommen aufgeführten Gemeinden; die 80 % beziehen sich nicht auf nur 80 % des Einkommens.",
 'Die <strong>NASpI</strong> ist ein dem Arbeitseinkommen gleichgestelltes Einkommen: sie wird in derselben IRPEF-Erklärung zum Grenzgängereinkommen addiert, profitiert nicht vom Freibetrag von 10.000 Euro (der nur für ausländisches Arbeitseinkommen gilt) und wird daher zusammen mit dem Rest auf derselben progressiven Basis besteuert.',
 'Die <strong>Dauer der NASpI</strong> hängt von den in den letzten 4 Jahren beitragspflichtigen Wochen ab, abzüglich jener, die bereits durch eine vorherige NASpI im selben Zeitraum "verbraucht" wurden: wurde kürzlich bereits NASpI bezogen, ist der verbleibende Anspruch für ein neues Arbeitslosigkeitsereignis geringer — prüfe dies immer bei der INPS, bevor du ein Saisonszenario planst.',
 'Eine <strong>freiwillige Einzahlung in eine ergänzende Pensionskasse</strong> reduziert die IRPEF-Bemessungsgrundlage bis zu einem Jahreshöchstbetrag (Art. 8 Gesetzesdekret 252/2005), bleibt aber Geld, das dieses Jahr aus deiner Tasche fliesst: die Steuerersparnis ist immer geringer als der eingezahlte Betrag, der Nutzen zeigt sich langfristig (Altersvorsorge), nicht im unmittelbaren Netto.',
 ],
 fr: [
 "Pour les nouveaux frontaliers qui remplissent la définition fiscale de l'accord, la Suisse prélève 80 % du taux ordinaire à la source et l'Italie impose le revenu en imputant l'impôt suisse. Le critère des 20 km concerne les communes prévues par l'accord ; les 80 % ne signifient pas que seule une part de 80 % du revenu est imposée.",
 'Le <strong>NASpI</strong> est un revenu assimilé au revenu d\'activité salariée : il s\'ajoute au revenu de frontalier dans la même déclaration IRPEF, ne bénéficie pas de la franchise de 10 000 euros (qui ne s\'applique qu\'au revenu de travail étranger) et est donc imposé avec le reste sur la même base progressive.',
 'La <strong>durée du NASpI</strong> dépend des semaines cotisées ces 4 dernières années, déduction faite de celles déjà "consommées" par un NASpI précédent dans la même période : si vous avez déjà perçu des mois de NASpI récemment, votre droit résiduel pour un nouvel événement de chômage est plus faible — vérifiez-le toujours auprès de l\'INPS avant de planifier un scénario saisonnier.',
 'Un <strong>versement volontaire à un fonds de pension complémentaire</strong> réduit la base imposable IRPEF jusqu\'à un plafond annuel (art. 8 décret législatif 252/2005), mais reste de l\'argent qui sort de votre poche cette année : l\'économie fiscale est toujours inférieure au montant versé, l\'intérêt se juge sur le long terme (épargne retraite), pas sur le net immédiat.',
 ],
 },

 // ───── Calculator: RAL vs net salary comparison ─────────────
 '/calcola-stipendio/confronta-retribuzione-ral': {
 en: [
 'The RAL vs net salary comparator converts a gross annual salary (RAL) stated in a Swiss job offer into the actual monthly net pay a cross-border worker receives after all Swiss deductions: AVS/AHV (5.3%), unemployment insurance (1.1%), non-occupational accident insurance, daily sickness benefits, LPP pension, and cantonal withholding tax.',
 'This tool is especially useful during salary negotiations: a RAL of CHF 80,000 can translate into very different monthly net amounts depending on marital status, number of children, canton, and age bracket for LPP contributions. Knowing the expected net before signing lets you make realistic comparisons with equivalent Italian salaries.',
 'The result includes CHF-EUR conversion at the current exchange rate and a side-by-side comparison with the net salary of an equivalent role in Lombardy or Piedmont, factoring in Italian IRPEF, INPS contributions, and regional surcharges, so you can concretely assess the economic advantage of working in Switzerland.',
 'Comparing RAL figures alone between Swiss and Italian offers is insufficient because the two countries have fundamentally different social security systems. Swiss employers contribute additionally to LPP pension (typically 50% employer share), accident insurance, and family allowances on top of the stated RAL. In Italy, employer-side INPS contributions are roughly 30% of gross salary but invisible on the payslip. A thorough comparison must factor in these hidden contributions to assess total compensation accurately.',
 "A Swiss compensation package may include salary, employer pension contributions, allowances and other benefits, depending on the contract and employer. Compare the written terms and do not add a fixed percentage to gross salary.",
 ],
 de: [
 'Der RAL-Netto-Vergleicher rechnet ein in einem Schweizer Stellenangebot genanntes Bruttojahresgehalt (RAL) in das tatsächliche monatliche Nettogehalt eines Grenzgängers um, nach allen Schweizer Abzügen: AHV/IV/EO (5,3 %), Arbeitslosenversicherung (1,1 %), Nichtberufsunfallversicherung, Krankentaggeld, BVG-Beiträge und kantonale Quellensteuer.',
 'Dieses Tool ist besonders nützlich bei Gehaltsverhandlungen: Eine RAL von CHF 80.000 kann je nach Familienstand, Kinderzahl, Kanton und Altersgruppe für die BVG-Beiträge zu sehr unterschiedlichen monatlichen Nettobeträgen führen. Das erwartete Netto vor Vertragsunterzeichnung zu kennen, ermöglicht realistische Vergleiche mit italienischen Gehältern.',
 'Das Ergebnis enthält die CHF-EUR-Umrechnung zum aktuellen Wechselkurs und einen direkten Vergleich mit dem Nettogehalt einer gleichwertigen Stelle in der Lombardei oder im Piemont unter Berücksichtigung der italienischen IRPEF, INPS-Beiträge und Regionalzuschläge.',
 'Ein reiner RAL-Vergleich zwischen Schweizer und italienischen Angeboten reicht nicht aus, da beide Länder grundlegend verschiedene Sozialsysteme haben. Schweizer Arbeitgeber zahlen zusätzlich BVG-Beiträge (typisch 50 % Arbeitgeberanteil), Unfallversicherung und Familienzulagen über die angegebene RAL hinaus. In Italien betragen die arbeitgeberseitigen INPS-Beiträge ca. 30 % des Bruttolohns, sind aber auf der Lohnabrechnung unsichtbar. Ein gründlicher Vergleich muss diese versteckten Beiträge einbeziehen.',
 "Ein Schweizer Gesamtpaket kann je nach Vertrag und Arbeitgeber Lohn, Arbeitgeberbeiträge zur Vorsorge, Zulagen und weitere Leistungen enthalten. Vergleichen Sie die schriftlichen Bedingungen und schlagen Sie keinen festen Prozentsatz auf den Bruttolohn auf.",
 ],
 fr: [
 'Le comparateur RAL vs net convertit un salaire brut annuel (RAL) mentionné dans une offre d\'emploi suisse en salaire net mensuel réel perçu par un frontalier après toutes les déductions suisses : AVS/AI/APG (5,3 %), assurance chômage (1,1 %), assurance accidents non professionnels, indemnités journalières maladie, LPP et impôt à la source cantonal.',
 'Cet outil est particulièrement utile lors des négociations salariales : une RAL de CHF 80 000 peut donner des nets mensuels très différents selon l\'état civil, le nombre d\'enfants, le canton et la tranche d\'âge pour la LPP. Connaître le net attendu avant de signer permet des comparaisons réalistes avec les salaires italiens.',
 'Le résultat inclut la conversion CHF-EUR au taux de change actuel et une comparaison directe avec le salaire net d\'un poste équivalent en Lombardie ou au Piémont, tenant compte de l\'IRPEF italienne, des cotisations INPS et des surtaxes régionales.',
 'Comparer les RAL seules entre offres suisses et italiennes est insuffisant car les deux pays ont des systèmes de sécurité sociale fondamentalement différents. Les employeurs suisses cotisent en plus à la LPP (typiquement 50 % part employeur), à l\'assurance accidents et aux allocations familiales au-delà de la RAL affichée. En Italie, les cotisations patronales INPS représentent environ 30 % du brut mais sont invisibles sur la fiche de paie. Une comparaison rigoureuse doit intégrer ces cotisations cachées.',
 "Un package suisse peut comprendre salaire, cotisations patronales de prévoyance, allocations et autres avantages selon le contrat et l'employeur. Comparez les conditions écrites sans ajouter de pourcentage fixe au salaire brut.",
 ],
 },

 // ───── Calculator: cross-border worker bonus estimate ───────
 '/calcola-stipendio/stima-bonus-frontaliere': {
 it: [
 'Lo stimatore dei bonus frontalieri calcola le prestazioni aggiuntive previste dalla legislazione italiana e svizzera per le famiglie dei lavoratori transfrontalieri. Include gli assegni familiari svizzeri (Familienzulagen), le deduzioni per figli dall\'imposta alla fonte cantonale e l\'Assegno Unico e Universale italiano (AUU) introdotto nel 2022 dall\'INPS. Dal 2027 in Ticino i nuovi frontalieri perdono la deduzione cantonale per i figli; i vecchi la mantengono.',
 'Per i frontalieri, il diritto ai bonus dipende dal paese di residenza e dalla tipologia di prestazione. Gli assegni familiari svizzeri vengono erogati dal datore di lavoro svizzero indipendentemente dalla residenza italiana del lavoratore: in Ticino ammontano a CHF 215 per figlio al mese (fino a 16 anni) e CHF 268 per figli in formazione (fino a 25 anni). Sono soggetti all\'imposta alla fonte svizzera.',
 'L\'Assegno Unico Universale italiano è subordinato alla presentazione dell\'ISEE ed è erogato dall\'INPS su domanda separata. Per i frontalieri residenti in Italia con figli a carico, l\'AUU può integrare significativamente il reddito familiare: l\'importo nel 2026 va da 58,30 a 203,80 EUR al mese per figlio minorenne, secondo l\'ISEE del nucleo (INPS, circolare n. 7 del 30 gennaio 2026).',
 'La legge svizzera non impone la tredicesima: è dovuta quando la prevedono il contratto individuale o il contratto collettivo (CCL). In Ticino è diffusa in molti settori e di solito equivale a un dodicesimo del salario annuo di base. Alcune aziende offrono anche gratifiche discrezionali o bonus legati ai risultati, soggetti alle stesse deduzioni sociali dello stipendio ordinario.',
 'Lo stimatore mostra il valore combinato mensile e annuale di tutti i bonus e le deduzioni applicabili al nucleo familiare. Il calcolo integra le prestazioni svizzere e italiane per determinare il reddito disponibile reale della famiglia frontaliera, aiutando a ottimizzare la posizione fiscale tra i due paesi e a valutare l\'impatto economico della composizione familiare sulla busta paga.',
 ],
 en: [
 'The cross-border worker bonus estimator calculates the additional benefits available under Italian and Swiss law: family allowances (assegni familiari), child deductions from withholding tax, and Italian bonus figli under the Assegno Unico e Universale (AUU) programme introduced in 2022. From 2027, new cross-border workers in Ticino lose the cantonal child deduction; old ones keep it.',
 'For frontalieri, bonus eligibility depends on the country of residence and the type of benefit: Swiss family allowances are paid by the Swiss employer regardless of Italian residence, while Italian AUU is means-tested using ISEE and requires a separate INPS application.',
 'In Canton Ticino, Swiss family allowances amount to CHF 215 per child per month (up to age 16) and CHF 268 for children in education (up to age 25). These allowances are subject to Swiss withholding tax and are paid on top of salary, representing a significant supplement for families with multiple children.',
 'The 13th month salary (tredicesima) is not required by Swiss law: it is due when the individual contract or a collective labour agreement (CCL/GAV) provides for it. It is common in many industries in Ticino and usually equals one twelfth of annual base pay. Some employers also offer discretionary bonuses or performance-linked gratifiche, subject to the same social deductions as regular salary.',
 'The estimator shows the combined monthly and annual value of all applicable bonuses and deductions, helping families optimise their fiscal position across both countries. By integrating Swiss allowances, Italian AUU, child-related tax deductions, and the 13th month, the tool provides a comprehensive view of total family income for cross-border households.',
 ],
 de: [
 'Der Grenzgänger-Bonus-Rechner berechnet die zusätzlichen Leistungen nach italienischem und schweizerischem Recht: Familienzulagen, Kinderabzüge bei der Quellensteuer und den italienischen Bonus Figli im Rahmen des Programms Assegno Unico e Universale (AUU), das 2022 eingeführt wurde. Ab 2027 verlieren neue Grenzgänger im Tessin den kantonalen Kinderabzug; alte behalten ihn.',
 'Für Grenzgänger hängt der Bonusanspruch vom Wohnsitzland und der Art der Leistung ab: Schweizer Familienzulagen werden unabhängig vom italienischen Wohnsitz vom Schweizer Arbeitgeber gezahlt, während der italienische AUU einkommensabhängig (ISEE) ist und einen separaten INPS-Antrag erfordert.',
 'Im Kanton Tessin betragen die Schweizer Familienzulagen CHF 215 pro Kind und Monat (bis 16 Jahre) und CHF 268 für Kinder in Ausbildung (bis 25 Jahre). Diese Zulagen unterliegen der Schweizer Quellensteuer und werden zusätzlich zum Lohn ausgezahlt — eine erhebliche Ergänzung für Familien mit mehreren Kindern.',
 'Das Schweizer Recht schreibt keinen 13. Monatslohn vor: Er ist geschuldet, wenn der Einzelarbeitsvertrag oder ein Gesamtarbeitsvertrag (GAV) ihn vorsieht. Im Tessin ist er in vielen Branchen üblich und entspricht meist einem Zwölftel des Jahresgrundlohns. Einige Arbeitgeber bieten zusätzlich Ermessensboni oder leistungsgebundene Gratifikationen an, die denselben Sozialabzügen wie das reguläre Gehalt unterliegen.',
 'Der Rechner zeigt den kombinierten monatlichen und jährlichen Wert aller anwendbaren Boni und Abzüge. Durch die Integration von Schweizer Zulagen, italienischem AUU, kindbezogenen Steuerabzügen und dem 13. Monatslohn bietet das Tool einen umfassenden Überblick über das Gesamtfamilieneinkommen grenzüberschreitender Haushalte.',
 ],
 fr: [
 'L\'estimateur de bonus frontalier calcule les prestations supplémentaires disponibles en droit italien et suisse : allocations familiales, déductions pour enfants de l\'impôt à la source et le bonus figli italien dans le cadre du programme Assegno Unico e Universale (AUU) introduit en 2022. Dès 2027, les nouveaux frontaliers du Tessin perdent la déduction cantonale pour enfants ; les anciens la gardent.',
 'Pour les frontaliers, l\'éligibilité aux bonus dépend du pays de résidence et du type de prestation : les allocations familiales suisses sont versées par l\'employeur suisse indépendamment de la résidence italienne, tandis que l\'AUU italien est soumis à conditions de ressources (ISEE) et nécessite une demande INPS séparée.',
 'Au Canton du Tessin, les allocations familiales suisses s\'élèvent à CHF 215 par enfant et par mois (jusqu\'à 16 ans) et CHF 268 pour les enfants en formation (jusqu\'à 25 ans). Ces allocations sont soumises à l\'impôt à la source suisse et s\'ajoutent au salaire — un complément significatif pour les familles avec plusieurs enfants.',
 'La loi suisse n\'impose pas de 13e mois : il est dû lorsque le contrat individuel ou une convention collective de travail (CCT) le prévoit. Au Tessin, il est courant dans de nombreux secteurs et équivaut en général à un douzième du salaire annuel de base. Certains employeurs proposent également des gratifications discrétionnaires ou des bonus liés aux résultats, soumis aux mêmes déductions sociales que le salaire ordinaire.',
 'L\'estimateur affiche la valeur mensuelle et annuelle combinée de tous les bonus et déductions applicables. En intégrant les allocations suisses, l\'AUU italien, les déductions fiscales pour enfants et le 13e mois, l\'outil fournit une vue complète du revenu familial total pour les ménages frontaliers.',
 ],
 },

 // ───── Calculator: parental leave check ─────────────────────
 '/calcola-stipendio/verifica-congedo-parentale': {
 it: [
 'Il verificatore del congedo parentale aiuta i frontalieri a comprendere i propri diritti secondo la legislazione svizzera e italiana. La Svizzera prevede 14 settimane di congedo maternità retribuite all\'80 % del salario attraverso l\'assicurazione per perdita di guadagno (IPG/EO), e 2 settimane di congedo paternità introdotto nel 2021 con le stesse condizioni economiche.',
 'L\'Italia offre protezioni aggiuntive: 5 mesi di congedo maternità obbligatorio retribuito dall\'INPS all\'80 % e un congedo parentale facoltativo fino a 11 mesi complessivi per nucleo familiare. Per il congedo facoltativo, l\'indennità è pari al 30 % della retribuzione per un massimo di 6 mesi, con un mese aggiuntivo all\'80 % introdotto dalla Legge di Bilancio 2024.',
 'Per i lavoratori frontalieri, il coordinamento tra i sistemi previdenziali svizzero e italiano determina quale paese eroga la prestazione. Se si è impiegati in Svizzera e residenti in Italia, l\'IPG svizzera copre il periodo obbligatorio di maternità e paternità. Il congedo parentale facoltativo italiano può essere richiesto all\'INPS in base alle regole di coordinamento bilaterale.',
 'Lo strumento calcola l\'impatto finanziario di ogni opzione di congedo sulla busta paga svizzera e sulla dichiarazione dei redditi italiana. Durante il congedo maternità svizzero, l\'indennità IPG è soggetta ai contributi AVS/AI/IPG ma è esente dall\'imposta alla fonte. Al rientro, il salario riprende integralmente senza alcuna penalizzazione contrattuale.',
 'Il verificatore chiarisce le scadenze da rispettare: la comunicazione al datore di lavoro svizzero deve avvenire almeno 3 mesi prima del parto, la domanda IPG va presentata entro 5 anni, e la richiesta di congedo parentale italiano all\'INPS richiede il modello SR23 compilato con i dati del rapporto di lavoro estero. La documentazione necessaria include il certificato di nascita, il contratto di lavoro e la conferma del datore di lavoro svizzero.',
 ],
 en: [
 'The parental leave checker helps cross-border workers understand their entitlements under both Swiss and Italian law. Switzerland provides 14 weeks of maternity leave at 80% salary (APG/EO insurance) and 2 weeks of paternity leave introduced in 2021 under the same conditions.',
 'Italy offers additional protections: 5 months of mandatory maternity leave paid by INPS at 80%, and optional parental leave of up to 11 months per family. For optional leave, the benefit is 30% of salary for up to 6 months, with an additional month at 80% introduced by the 2024 Budget Law.',
 'For cross-border workers, the coordination between Swiss and Italian social security systems determines which country pays the benefit. If employed in Switzerland and residing in Italy, Swiss APG covers the mandatory maternity and paternity period, while additional Italian parental leave may be available through INPS under bilateral coordination rules.',
 'The tool calculates the financial impact of each leave option on your Swiss payslip and Italian tax return. During Swiss maternity leave, APG benefits are subject to AVS/AI/APG contributions but exempt from withholding tax. Upon return, salary resumes in full with no contractual penalty.',
 'The checker clarifies deadlines: notification to the Swiss employer must be at least 3 months before the expected delivery date, the APG claim must be filed within 5 years, and the Italian parental leave application to INPS requires form SR23 with details of the foreign employment. Required documentation includes the birth certificate, employment contract, and confirmation from the Swiss employer.',
 ],
 de: [
 'Der Elternurlaub-Checker hilft Grenzgängern, ihre Ansprüche nach schweizerischem und italienischem Recht zu verstehen. Die Schweiz gewährt 14 Wochen Mutterschaftsurlaub bei 80 % Lohn (EO-Versicherung) und 2 Wochen Vaterschaftsurlaub, eingeführt 2021 unter denselben Bedingungen.',
 'Italien bietet zusätzlichen Schutz: 5 Monate obligatorischen Mutterschaftsurlaub (INPS, 80 %) und fakultativen Elternurlaub bis zu 11 Monate pro Familie. Für den fakultativen Urlaub beträgt die Entschädigung 30 % des Gehalts für maximal 6 Monate, mit einem zusätzlichen Monat bei 80 % gemäss dem Haushaltsgesetz 2024.',
 'Für Grenzgänger bestimmt die Koordination zwischen den schweizerischen und italienischen Sozialversicherungssystemen, welches Land die Leistung zahlt. Bei Beschäftigung in der Schweiz und Wohnsitz in Italien deckt die Schweizer EO die Pflichtzeit ab, während zusätzlicher italienischer Elternurlaub über INPS im Rahmen bilateraler Koordinationsregeln verfügbar sein kann.',
 'Das Tool berechnet die finanziellen Auswirkungen jeder Urlaubsoption auf die Schweizer Lohnabrechnung und die italienische Steuererklärung. Während des Schweizer Mutterschaftsurlaubs unterliegt die EO-Entschädigung den AHV/IV/EO-Beiträgen, ist aber von der Quellensteuer befreit. Bei Rückkehr wird das Gehalt vollständig ohne vertragliche Einbussen wieder aufgenommen.',
 'Der Checker klärt die einzuhaltenden Fristen: Mitteilung an den Schweizer Arbeitgeber mindestens 3 Monate vor der Geburt, EO-Antrag innerhalb von 5 Jahren, und italienischer Elternurlaubsantrag bei INPS mit Formular SR23 und Details des ausländischen Arbeitsverhältnisses. Erforderliche Unterlagen umfassen Geburtsurkunde, Arbeitsvertrag und Bestätigung des Schweizer Arbeitgebers.',
 ],
 fr: [
 'Le vérificateur de congé parental aide les frontaliers à comprendre leurs droits selon le droit suisse et italien. La Suisse accorde 14 semaines de congé maternité à 80 % du salaire (assurance APG/allocations perte de gain) et 2 semaines de congé paternité introduit en 2021 aux mêmes conditions.',
 'L\'Italie offre des protections supplémentaires : 5 mois de congé maternité obligatoire payé par l\'INPS à 80 %, et un congé parental facultatif jusqu\'à 11 mois par famille. Pour le congé facultatif, l\'indemnité est de 30 % du salaire pour 6 mois maximum, avec un mois supplémentaire à 80 % introduit par la loi de finances 2024.',
 'Pour les frontaliers, la coordination entre les systèmes de sécurité sociale suisse et italien détermine quel pays verse la prestation. En cas d\'emploi en Suisse et de résidence en Italie, l\'APG suisse couvre la période obligatoire de maternité et paternité, tandis que le congé parental italien supplémentaire peut être disponible via l\'INPS selon les règles de coordination bilatérale.',
 'L\'outil calcule l\'impact financier de chaque option de congé sur votre fiche de paie suisse et votre déclaration fiscale italienne. Pendant le congé maternité suisse, les indemnités APG sont soumises aux cotisations AVS/AI/APG mais exonérées de l\'impôt à la source. Au retour, le salaire reprend intégralement sans pénalité contractuelle.',
 'Le vérificateur précise les délais à respecter : notification à l\'employeur suisse au moins 3 mois avant l\'accouchement, demande APG à déposer dans les 5 ans, et demande de congé parental italien auprès de l\'INPS via le formulaire SR23 avec les détails de l\'emploi étranger. Les documents requis comprennent l\'acte de naissance, le contrat de travail et la confirmation de l\'employeur suisse.',
 ],
 },

 // ───── Calculator: residence change simulation ──────────────
 '/calcola-stipendio/simula-cambio-residenza': {
 it: [
 'Il simulatore di cambio residenza modella l\'impatto finanziario di un trasferimento tra comuni italiani oppure dall\'Italia alla Svizzera, con passaggio dal permesso G al permesso B. Per ogni scenario ricalcola lo stipendio netto, la tassazione complessiva, le addizionali comunali e regionali, e gli obblighi contributivi in entrambi i paesi.',
 "Il requisito della zona di confine è solo una delle condizioni fiscali previste dall’accordo: i Comuni ammessi e il rientro quotidiano vanno verificati insieme alla storia lavorativa. Il regime transitorio dipende dall’attività qualificante svolta nel periodo previsto; non basta la distanza dal confine. Consulta le FAQ ufficiali dell’AFC: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 'Le addizionali IRPEF comunali e regionali variano significativamente tra le province italiane di confine. Ad esempio, l\'addizionale regionale lombarda può raggiungere l\'1,73 % per i redditi più elevati, mentre il Piemonte applica aliquote fino all\'1,62 %. Le addizionali comunali aggiungono un ulteriore 0,1–0,8 % a seconda del Comune di residenza.',
 "Il simulatore può aiutare a confrontare le spese inserite dall’utente, ma non esiste un differenziale unico tra comuni italiani e svizzeri. Canoni, spesa e assicurazione dipendono da alloggio, nucleo e copertura scelta; usa dati aggiornati e valori equivalenti. Il requisito della fascia di confine è uno degli elementi previsti per alcune categorie fiscali e non determina da solo il regime applicabile. Verifica le condizioni nelle FAQ ufficiali dell’AFC: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 'Lo strumento risponde alla domanda cruciale: trasferirsi più vicino o più lontano dal confine, oppure traslocare direttamente in Svizzera, genera un guadagno finanziario netto dopo aver contabilizzato affitto, tasse, costi di pendolarismo, assistenza sanitaria e spese quotidiane? Il confronto viene mostrato su base mensile e annuale con il dettaglio di ogni voce di costo.',
 ],
 en: [
 'The residence change simulator models the financial impact of moving between Italian municipalities or from Italy to Switzerland (switching from G permit to B permit). It recalculates net salary, taxation, municipal surcharges, and social contribution obligations under each scenario.',
 "The border-zone requirement is only one of the agreement’s tax criteria: the official municipality list and return-home conditions must be considered alongside work history. Transitional eligibility depends on qualifying cross-border work during the specified period; distance alone does not determine the regime. See the official Swiss tax authority FAQs: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 'Italian IRPEF surcharges vary substantially across border provinces. For example, the Lombardy regional surcharge can reach 1.73% for higher incomes, while Piedmont applies rates up to 1.62%. Municipal surcharges add an additional 0.1–0.8% depending on the specific commune.',
 "The simulator can compare expenses entered by the user, but there is no single cost differential between Italian and Swiss municipalities. Rent, groceries and health coverage depend on housing, household and insurance choice; use current, like-for-like figures. A border-zone condition is one of the criteria for certain tax categories and does not by itself determine the applicable regime. Check the official Swiss tax authority FAQs: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 'The simulator helps you answer the critical question: does moving closer to or further from the border, or relocating to Switzerland entirely, result in a net financial gain after accounting for rent, taxes, commute costs, healthcare, and daily expenses? The comparison is shown on a monthly and annual basis with a detailed breakdown of each cost item.',
 ],
 de: [
 'Der Wohnsitzwechsel-Simulator modelliert die finanziellen Auswirkungen eines Umzugs zwischen italienischen Gemeinden oder von Italien in die Schweiz (Wechsel von Ausweis G zu Ausweis B). Er berechnet Nettogehalt, Besteuerung, Gemeindezuschläge und Sozialversicherungspflichten für jedes Szenario neu.',
 "Die Grenzzone ist nur eines der steuerlichen Abkommenskriterien: Die amtliche Gemeindeliste und die Rückkehrbedingungen müssen zusammen mit der Erwerbsbiografie geprüft werden. Für die Übergangsregelung zählt eine qualifizierende Grenzgängertätigkeit im festgelegten Zeitraum; die Entfernung allein bestimmt das Regime nicht. Siehe die offiziellen FAQ der Schweizer Steuerverwaltung: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 'Die italienischen IRPEF-Zuschläge unterscheiden sich erheblich zwischen den Grenzprovinzen. Der regionale Zuschlag der Lombardei kann bei höheren Einkommen 1,73 % erreichen, während das Piemont Sätze bis 1,62 % anwendet. Gemeindezuschläge addieren je nach Wohnort weitere 0,1–0,8 %.',
 "Der Simulator kann die vom Nutzer eingegebenen Ausgaben vergleichen, aber es gibt keinen einheitlichen Kostenunterschied zwischen italienischen und schweizerischen Gemeinden. Miete, Lebensmittel und Krankenversicherung hängen von Wohnung, Haushalt und Versicherungswahl ab; verwenden Sie aktuelle, vergleichbare Werte. Eine Grenzzonenbedingung ist eines der Kriterien bestimmter Steuerkategorien und bestimmt das anwendbare Regime nicht allein. Siehe die offiziellen FAQ der Schweizer Steuerverwaltung: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 'Der Simulator beantwortet die entscheidende Frage: Führt ein Umzug näher an die oder weiter weg von der Grenze — oder der vollständige Umzug in die Schweiz — nach Berücksichtigung von Miete, Steuern, Pendelkosten, Gesundheitsversorgung und Alltagsausgaben zu einem finanziellen Nettovorteil?',
 ],
 fr: [
 'Le simulateur de changement de résidence modélise l\'impact financier d\'un déménagement entre communes italiennes ou d\'Italie vers la Suisse (passage du permis G au permis B). Il recalcule le salaire net, la fiscalité, les surtaxes communales et les obligations de cotisation sociale pour chaque scénario.',
 "La zone frontalière n’est qu’un des critères fiscaux de l’accord : il faut aussi vérifier la liste officielle des communes, les conditions de retour et le parcours professionnel. Le régime transitoire dépend d’une activité frontalière admissible durant la période prévue ; la distance seule ne détermine pas le régime. Consultez les FAQ officielles de l’AFC : https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 'Les surtaxes IRPEF italiennes varient considérablement entre les provinces frontalières. Par exemple, la surtaxe régionale lombarde peut atteindre 1,73 % pour les revenus élevés, tandis que le Piémont applique des taux allant jusqu\'à 1,62 %. Les surtaxes communales ajoutent 0,1–0,8 % selon la commune.',
 "Le simulateur peut comparer les dépenses saisies, mais il n’existe pas de différentiel unique entre les communes italiennes et suisses. Loyer, alimentation et assurance maladie dépendent du logement, du ménage et de la couverture choisie ; utilisez des données récentes et comparables. La zone frontalière est l’un des critères de certaines catégories fiscales et ne détermine pas à elle seule le régime applicable. Consultez les FAQ officielles de l’AFC : https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.",
 'Le simulateur répond à la question cruciale : un déménagement plus proche ou plus loin de la frontière — ou une relocalisation complète en Suisse — aboutit-il à un gain financier net après prise en compte du loyer, des impôts, des frais de trajet, des soins de santé et des dépenses quotidiennes ?',
 ],
 },

 // ───── Calculator: what would you earn in Switzerland ────────
 '/calcola-stipendio/quanto-guadagneresti-in-svizzera': {
 it: [
 'Questo strumento stima quanto guadagneresti se accettassi un ruolo equivalente al tuo attuale impiego italiano nel Canton Ticino svizzero. Utilizza dati salariali settoriali dell\'Ufficio federale di statistica (UST/BFS) e applica l\'intera catena di deduzioni svizzere: AVS/AI/IPG, assicurazione contro la disoccupazione, infortuni non professionali, LPP e imposta alla fonte cantonale ticinese.',
 'La stima tiene conto del contesto transfrontaliero: se pendolaresti dall\'Italia, si applica il regime fiscale del permesso G con imposta alla fonte; se ti trasferissi in Svizzera, si applica la tassazione ordinaria del permesso B. Entrambi gli scenari vengono mostrati affiancati per un confronto diretto e immediato.',
 "Le statistiche salariali vanno lette per anno, cantone, settore, professione e livello di esperienza. Un dato nazionale o una media di settore non rappresenta automaticamente un'offerta in Ticino o una retribuzione individuale; confronta fonti e perimetri omogenei.",
 "Confronta offerte lorde omogenee e usa il cambio del giorno per convertire CHF in EUR. Non esiste un differenziale lordo fisso fra Ticino e Lombardia; il netto dipende anche da imposte, contributi, residenza e costi reali di pendolarismo.",
 'Utilizza questo strumento prima di colloqui di lavoro o trattative salariali per stabilire un\'aspettativa realistica del netto svizzero nel tuo settore e al tuo livello di esperienza. Il risultato include il dettaglio di ogni deduzione e la conversione in euro, così da negoziare con cognizione di causa.',
 ],
 en: [
 'This tool estimates what your current Italian salary would translate to if you took an equivalent role in Swiss Canton Ticino. It uses sector-specific salary data from the Federal Statistical Office (BFS) and applies the full Swiss deduction chain: AVS/AHV, unemployment, accident insurance, LPP pension, and Canton Ticino withholding tax.',
 'The estimate accounts for the cross-border context: if you would commute from Italy, the G permit withholding tax regime applies; if you would relocate to Switzerland, the B permit ordinary taxation applies. Both scenarios are shown side by side for immediate comparison.',
 "Salary statistics should be read by year, canton, sector, occupation and experience level. A national figure or sector average does not automatically represent a Ticino offer or an individual's pay; compare sources with the same scope.",
 "Compare equivalent gross offers and use the current exchange rate to convert CHF to EUR. There is no fixed gross salary gap between Ticino and Lombardy; net pay also depends on taxes, contributions, residence and actual commuting costs.",
 'Use this tool before job interviews or salary negotiations to establish a realistic expectation of Swiss net pay in your sector and at your experience level. The result includes a breakdown of every deduction, converted to euros for direct comparison.',
 ],
 de: [
 'Dieses Tool schätzt, was Ihr aktuelles italienisches Gehalt bedeuten würde, wenn Sie eine gleichwertige Stelle im Schweizer Kanton Tessin annehmen würden. Es verwendet branchenspezifische Gehaltsdaten des Bundesamts für Statistik (BFS) und wendet die vollständige Schweizer Abzugskette an: AHV/IV/EO, Arbeitslosenversicherung, Unfallversicherung, BVG und Tessiner Quellensteuer.',
 'Die Schätzung berücksichtigt den Grenzgängerkontext: Bei Pendeln aus Italien gilt das Quellensteuerregime des Ausweises G; bei Umzug in die Schweiz die ordentliche Besteuerung des Ausweises B. Beide Szenarien werden nebeneinander für einen direkten Vergleich dargestellt.',
 "Lohnstatistiken sollten nach Jahr, Kanton, Branche, Beruf und Erfahrung gelesen werden. Ein nationaler Wert oder Branchenmittel ist nicht automatisch ein Tessiner Angebot oder ein individueller Lohn; vergleichen Sie Quellen mit gleichem Umfang.",
 "Vergleichen Sie gleichwertige Bruttoangebote und verwenden Sie den aktuellen Wechselkurs für die Umrechnung von CHF in EUR. Es gibt keinen festen Lohnunterschied zwischen Tessin und Lombardei; das Netto hängt auch von Steuern, Beiträgen, Wohnort und tatsächlichen Pendelkosten ab.",
 'Nutzen Sie dieses Tool vor Vorstellungsgesprächen oder Gehaltsverhandlungen, um eine realistische Erwartung an das Schweizer Nettogehalt in Ihrem Sektor zu ermitteln. Das Ergebnis enthält eine Aufschlüsselung jedes Abzugs, umgerechnet in Euro zum direkten Vergleich.',
 ],
 fr: [
 'Cet outil estime ce que votre salaire italien actuel représenterait si vous acceptiez un poste équivalent dans le Canton du Tessin. Il utilise des données salariales sectorielles de l\'Office fédéral de la statistique (OFS) et applique la chaîne complète de déductions suisses : AVS/AI/APG, chômage, assurance accidents, LPP et impôt à la source tessinois.',
 'L\'estimation tient compte du contexte frontalier : en cas de pendularité depuis l\'Italie, le régime d\'impôt à la source du permis G s\'applique ; en cas de relocalisation en Suisse, la taxation ordinaire du permis B s\'applique. Les deux scénarios sont présentés côte à côte pour une comparaison immédiate.',
 "Les statistiques salariales doivent être lues par année, canton, secteur, métier et niveau d'expérience. Une donnée nationale ou une moyenne sectorielle ne représente pas automatiquement une offre tessinoise ni un salaire individuel ; comparez des sources de périmètre équivalent.",
 "Comparez des offres brutes équivalentes et utilisez le taux de change du jour pour convertir CHF et EUR. Il n'existe pas d'écart salarial brut fixe entre le Tessin et la Lombardie ; le net dépend aussi des impôts, cotisations, de la résidence et des frais réels de trajet.",
 'Utilisez cet outil avant les entretiens ou négociations salariales pour établir une attente réaliste du salaire net suisse dans votre secteur. Le résultat détaille chaque déduction, converti en euros pour une comparaison directe.',
 ],
 },

 // ───── Calculator: 2025 vs 2026 net salary comparison ───────
 '/calcola-stipendio/confronto-netto-2025-2026': {
 it: [
 'Il confronto netto 2025 vs 2026 mostra come la fase transitoria del Nuovo Accordo Fiscale tra Italia e Svizzera influisce sulla busta paga dei frontalieri. Con l\'assunzione progressiva della tassazione concorrente da parte dell\'Italia, la quota di imposta alla fonte trattenuta dalla Svizzera cambia, modificando il calcolo del netto per i lavoratori transfrontalieri.',
 "Il confronto stima il netto usando le ipotesi e le aliquote selezionate per ciascun anno. La definizione fiscale del frontaliere dipende dai requisiti dell'accordo, inclusi i Comuni ammessi e il rientro abituale; la distanza da sola non crea una ritenuta del 100 %.",
 'Ogni scenario mostra le differenze nette mese per mese, così da pianificare il budget familiare con precisione. La variazione annuale tra 2025 e 2026 dipende principalmente dall\'aggiornamento delle tabelle cantonali dell\'imposta alla fonte e dall\'eventuale variazione delle aliquote IRPEF e delle addizionali regionali e comunali italiane.',
 "Il regime transitorio non dipende soltanto dalla data di assunzione: occorre verificare i requisiti dell'articolo 9 dell'accordo, inclusa l'attività da frontaliere in un Cantone interessato il 17 luglio 2023 o nel periodo dal 31 dicembre 2018 a tale data. Le aliquote e i contributi possono cambiare per anno.",
 'Utilizza questo strumento per capire se il tuo netto aumenterà o diminuirà nel 2026 e di quanto, così da adeguare proattivamente la pianificazione finanziaria, i versamenti al terzo pilastro e la strategia di dichiarazione dei redditi.',
 ],
 en: [
 'The 2025 vs 2026 net salary comparison shows how the transitional phase of the New Fiscal Agreement between Switzerland and Italy affects your take-home pay. As Italy progressively assumes concurrent taxation, the withholding tax share retained by Switzerland changes, altering the net calculation for cross-border workers.',
 "The comparison estimates take-home pay using the assumptions and rates selected for each year. Fiscal frontier-worker status depends on the agreement's requirements, including eligible municipalities and the usual return to the main residence; distance alone does not create a 100% withholding rate.",
 'Each scenario shows month-by-month net differences to help you plan household budgets precisely. The annual variation between 2025 and 2026 depends mainly on updates to the cantonal withholding tax tables and any changes to Italian IRPEF rates and regional/municipal surcharges.',
 "Transitional status is not based only on the hiring date: Article 9 requires checking whether the person worked as a frontier worker in a relevant canton on 17 July 2023 or during 31 December 2018–17 July 2023, along with the other conditions. Rates and contributions may change by tax year.",
 'Use this tool to understand whether your net salary will increase or decrease in 2026 and by how much, so you can proactively adjust financial planning, third-pillar contributions, and tax return strategy.',
 ],
 de: [
 'Der Nettovergleich 2025 vs. 2026 zeigt, wie die Übergangsphase des Neuen Steuerabkommens zwischen der Schweiz und Italien Ihr Nettogehalt beeinflusst. Da Italien schrittweise die konkurrierende Besteuerung übernimmt, ändert sich der von der Schweiz einbehaltene Quellensteueranteil.',
 "Der Vergleich schätzt das Nettogehalt anhand der für jedes Jahr gewählten Annahmen und Sätze. Der steuerliche Grenzgängerstatus hängt von den Voraussetzungen des Abkommens ab, darunter zugelassene Gemeinden und die übliche Rückkehr zum Hauptwohnsitz; die Entfernung allein begründet keinen Quellensteuersatz von 100 %.",
 'Jedes Szenario zeigt monatliche Nettodifferenzen zur präzisen Haushaltsplanung. Die jährliche Veränderung zwischen 2025 und 2026 hängt hauptsächlich von Aktualisierungen der kantonalen Quellensteuertabellen und etwaigen Änderungen der italienischen IRPEF-Sätze ab.',
 "Der Übergangsstatus hängt nicht allein vom Einstellungsdatum ab: Artikel 9 verlangt die Prüfung, ob die Person am 17. Juli 2023 oder zwischen dem 31. Dezember 2018 und diesem Datum als Grenzgänger in einem betroffenen Kanton tätig war, sowie der übrigen Voraussetzungen. Sätze und Beiträge können sich je Steuerjahr ändern.",
 'Nutzen Sie dieses Tool, um zu verstehen, ob Ihr Nettogehalt 2026 steigt oder sinkt und um wie viel — damit Sie Finanzplanung, Dritte-Säule-Einzahlungen und Steuerstrategie proaktiv anpassen können.',
 ],
 fr: [
 'La comparaison du salaire net 2025 vs 2026 montre comment la phase transitoire du Nouvel Accord Fiscal entre la Suisse et l\'Italie affecte votre salaire net. À mesure que l\'Italie assume progressivement la taxation concurrente, la part d\'impôt à la source retenue par la Suisse change.',
 "La comparaison estime le salaire net selon les hypothèses et taux retenus pour chaque année. Le statut fiscal de frontalier dépend des conditions de l'accord, notamment des communes éligibles et du retour habituel au domicile principal ; la distance seule ne crée pas une retenue de 100 %.",
 'Chaque scénario montre les différences nettes mois par mois pour une planification budgétaire précise. La variation annuelle entre 2025 et 2026 dépend principalement des mises à jour des barèmes cantonaux et d\'éventuelles modifications des taux IRPEF italiens.',
 "Le régime transitoire ne dépend pas uniquement de la date d'embauche : l'article 9 exige de vérifier l'activité comme frontalier dans un canton concerné le 17 juillet 2023 ou pendant la période du 31 décembre 2018 au 17 juillet 2023, ainsi que les autres conditions. Les taux et cotisations peuvent changer selon l'année fiscale.",
 'Utilisez cet outil pour comprendre si votre salaire net augmentera ou diminuera en 2026 et de combien, afin d\'ajuster proactivement planification financière, versements au 3e pilier et stratégie fiscale.',
 ],
 },

 // ───── Calculator: G permit vs B permit comparison ──────────
 '/calcola-stipendio/confronto-permesso-g-vs-b': {
 it: [
 'Il confronto permesso G vs permesso B calcola l\'impatto finanziario complessivo della scelta tra il pendolarismo dall\'Italia (permesso G, residenza in Italia) e il trasferimento in Svizzera (permesso B). L\'analisi va oltre il semplice stipendio netto e include affitto, premi assicurativi sanitari, costi di pendolarismo, tasse comunali italiane e tassazione ordinaria svizzera.',
 "Per chi ha permesso G, confronta imposta alla fonte svizzera, eventuale IRPEF italiana con credito e franchigia di 10.000 € solo se spettante, assicurazione e spese effettive di viaggio. Il permesso da solo non determina il regime fiscale.",
 "Per chi trasferisce la residenza in Svizzera, verifica imposte, contributi, premi assicurativi e un canone reale della località scelta. Non assumere un costo medio d'affitto o un risparmio fisso senza un'offerta abitativa comparabile.",
 "Il confronto può mostrare scenari basati sui dati inseriti, ma non esiste una soglia salariale universale che renda sempre conveniente trasferirsi. Inserisci reddito netto, affitto, assicurazione, trasporti e bisogni familiari reali.",
 "Valuta il tempo di viaggio e l'accesso ai servizi usando il percorso e le esigenze effettive della famiglia. Tempi di coda e servizi variano per orario, località e situazione personale.",
 ],
 en: [
 'The G permit vs B permit comparison calculates the total financial impact of choosing cross-border commuter status (permit G, residence in Italy) versus Swiss residence (permit B). The analysis goes beyond net salary to include rent, healthcare premiums, commute costs, Italian municipal taxes, and Swiss ordinary taxation.',
 "For permit G, compare Swiss withholding, any Italian tax and credit, the €10,000 exemption only where eligible, insurance and actual travel expenses. The permit alone does not determine the tax regime.",
 "For a move to Switzerland, check taxes, contributions, insurance premiums and an actual rent in the chosen location. Do not assume an average rent or fixed saving without a comparable housing offer.",
 "The comparison can show scenarios based on entered data, but there is no universal salary threshold that always makes a move worthwhile. Enter actual net pay, rent, insurance, travel and family expenses.",
 "Assess travel time and access to services using the actual route and family needs. Queue times and services vary by time, location and personal circumstances.",
 ],
 de: [
 'Der Vergleich Ausweis G vs. Ausweis B berechnet die gesamten finanziellen Auswirkungen der Wahl zwischen Grenzgängerstatus (Ausweis G, Wohnsitz in Italien) und Schweizer Wohnsitz (Ausweis B). Die Analyse geht über das Nettogehalt hinaus und berücksichtigt Miete, Krankenkassenprämien, Pendelkosten, italienische Gemeindesteuern und Schweizer ordentliche Besteuerung.',
 "Vergleichen Sie bei Ausweis G die Schweizer Quellensteuer, eine allfällige italienische Steuer samt Anrechnung, den Freibetrag von 10.000 € nur bei Anspruch, Versicherung und tatsächliche Fahrtkosten. Die Bewilligung allein bestimmt das Steuerregime nicht.",
 "Prüfen Sie bei einem Umzug in die Schweiz Steuern, Beiträge, Versicherungsprämien und einen konkreten Mietpreis am gewählten Ort. Setzen Sie keine Durchschnittsmiete oder fixe Ersparnis ohne vergleichbares Wohnungsangebot voraus.",
 "Der Vergleich kann Szenarien mit den eingegebenen Daten zeigen, aber es gibt keine allgemeine Gehaltsschwelle, ab der ein Umzug immer vorteilhaft ist. Geben Sie tatsächliches Nettogehalt, Miete, Versicherung, Fahrtkosten und Familienausgaben ein.",
 "Bewerten Sie Reisezeit und Zugang zu Dienstleistungen anhand der tatsächlichen Strecke und des Familienbedarfs. Wartezeiten und Angebote unterscheiden sich nach Tageszeit, Ort und persönlicher Situation.",
 ],
 fr: [
 'La comparaison permis G vs permis B calcule l\'impact financier total du choix entre le statut de frontalier (permis G, résidence en Italie) et la résidence suisse (permis B). L\'analyse va au-delà du salaire net pour inclure le loyer, les primes d\'assurance maladie, les frais de trajet, les impôts communaux italiens et la taxation ordinaire suisse.',
 "Avec le permis G, comparez l'impôt suisse à la source, l'éventuel impôt italien avec crédit, la franchise de 10 000 € si vous y avez droit, l'assurance et les frais réels de déplacement. Le permis seul ne détermine pas le régime fiscal.",
 "En cas de déménagement en Suisse, vérifiez impôts, cotisations, primes d'assurance et loyer réel dans la commune choisie. Ne supposez ni loyer moyen ni économie fixe sans offre de logement comparable.",
 "Le comparateur peut présenter des scénarios à partir des données saisies, mais aucun seuil salarial universel ne rend un déménagement toujours avantageux. Indiquez le net, le loyer, l'assurance, les trajets et les dépenses familiales réels.",
 "Évaluez le temps de trajet et l'accès aux services selon l'itinéraire et les besoins réels de votre famille. Les files d'attente et les services varient selon l'horaire, le lieu et la situation personnelle.",
 ],
 },

 // ───── Guide: cross-border unemployment ─────────────────────
 '/guida-frontaliere/disoccupazione-transfrontaliera': {
 en: [
 "Cross-border workers who become unemployed generally claim benefits in their country of residence. The competent institution checks the applicable eligibility conditions; the PD U1 certificate does not itself establish entitlement.",
 "PD U1 certifies Swiss insurance and employment periods for INPS to assess the unemployment claim; it does not transfer the contributions paid. It is evidence of periods completed in Switzerland, not a payment between pension or unemployment institutions.",
 // locale-segment-ok: official external SECO source used across locales
 "Request PD U1 from the Swiss unemployment insurance fund that previously handled your case. If you have never registered with a fund, SECO indicates a fund at your last Swiss residence or, if you did not live in Switzerland, at your last employer’s place of business. <a href=\"https://www.arbeit.swiss/it/persone-in-cerca-dimpiego/prestazioni-dellassicurazione\">SECO — PD U1</a>.",
 ],
 de: [
 "Grenzgänger beantragen Arbeitslosenleistungen grundsätzlich im Wohnsitzstaat. Der zuständige Träger prüft die geltenden Anspruchsvoraussetzungen; die Bescheinigung PD U1 begründet allein keinen Leistungsanspruch.",
 "PD U1 bescheinigt Schweizer Versicherungs- und Beschäftigungszeiten für die Prüfung des Arbeitslosenantrags durch die INPS; die gezahlten Beiträge werden nicht übertragen. Sie belegt die in der Schweiz zurückgelegten Zeiten und bewirkt keine Zahlung zwischen Versicherungsinstitutionen.",
 // locale-segment-ok: official external SECO source used across locales
 "Beantragen Sie PD U1 bei der Schweizer Arbeitslosenkasse, die Ihren Fall zuvor betreut hat. Waren Sie nie angemeldet, nennt SECO eine Kasse am letzten Schweizer Wohnort oder, ohne Schweizer Wohnsitz, am Betriebssitz des letzten Arbeitgebers. <a href=\"https://www.arbeit.swiss/it/persone-in-cerca-dimpiego/prestazioni-dellassicurazione\">SECO — PD U1</a>.",
 ],
 fr: [
 "Les frontaliers demandent généralement les prestations de chômage dans leur pays de résidence. L’institution compétente vérifie les conditions applicables ; le certificat PD U1 ne crée pas à lui seul un droit aux prestations.",
 "Le PD U1 atteste les périodes suisses d’assurance et d’emploi pour l’examen de la demande de chômage par l’INPS ; il ne transfère pas les cotisations versées. Il prouve les périodes accomplies en Suisse et ne constitue pas un paiement entre institutions d’assurance.",
 // locale-segment-ok: official external SECO source used across locales
 "Demandez le PD U1 à la caisse suisse de chômage qui a précédemment traité votre dossier. Si vous n’avez jamais été inscrit, le SECO indique une caisse de votre dernier domicile suisse ou, sans domicile en Suisse, du lieu d’activité de votre dernier employeur. <a href=\"https://www.arbeit.swiss/it/persone-in-cerca-dimpiego/prestazioni-dellassicurazione\">SECO — PD U1</a>.",
 ],
 },

 // ───── Guide: G vs B permit comparison ──────────────────────
 '/guida-frontaliere/confronta-permesso-g-vs-b': {
 en: [
 'The G permit is for people who work in Switzerland and return to their home abroad, normally at least once a week. The B permit is for people who live in Switzerland. The permit alone does not decide how your salary is taxed: where you live, whether your municipality is on the border list and the date you started cross-border work also count.',
 'No salary level makes one permit better for everyone. Compare rent for similar homes, health premiums for every family member, travel costs for your actual office days and the tax that applies to your household.',
 'Before moving, check schooling, commuting time and pension records. Contributions paid in Switzerland stay on your record under either permit.',
 ],
 de: [
 'Die Bewilligung G gilt für Personen, die in der Schweiz arbeiten und in der Regel mindestens einmal pro Woche an ihren Wohnort im Ausland zurückkehren. Die Bewilligung B gilt für Personen, die in der Schweiz wohnen. Die Bewilligung allein bestimmt die Besteuerung nicht: Auch der Wohnsitz, die Aufnahme Ihrer Gemeinde in die Liste der Grenzgemeinden und der Beginn der Grenzgängertätigkeit zählen.',
 'Es gibt keinen Lohn, ab dem eine Bewilligung für alle besser ist. Vergleichen Sie Mieten ähnlicher Wohnungen, Krankenkassenprämien für jedes Familienmitglied, Fahrkosten für Ihre Arbeitstage vor Ort und die Steuern Ihres Haushalts.',
 'Prüfen Sie vor einem Umzug auch Schule, Arbeitsweg und Vorsorgeunterlagen. In der Schweiz bezahlte Beiträge bleiben mit beiden Bewilligungen angerechnet.',
 ],
 fr: [
 'Le permis G concerne les personnes qui travaillent en Suisse et rentrent à leur domicile à l’étranger, en principe au moins une fois par semaine. Le permis B concerne les personnes qui vivent en Suisse. Le permis ne détermine pas à lui seul l’imposition : la résidence, la présence de votre commune dans la liste des communes frontalières et la date de début du travail frontalier comptent aussi.',
 'Aucun niveau de salaire ne rend un permis préférable pour tout le monde. Comparez les loyers de logements similaires, les primes d’assurance maladie de chaque membre de la famille, les trajets selon vos jours sur site et les impôts de votre ménage.',
 'Avant de déménager, vérifiez aussi l’école, la durée du trajet et votre dossier de prévoyance. Les cotisations versées en Suisse restent acquises avec l’un ou l’autre permis.',
 ],
 },

 // ───── Guide: border map ────────────────────────────────────
 '/guida-frontaliere/mappa-confine': {
 en: [
 'The interactive border map shows the complete Swiss-Italian frontier in the Ticino region, marking all border crossings, customs offices, and key infrastructure. The map highlights the 20 km zone from the border — the threshold that determines which fiscal regime applies to cross-border workers under the 2020 Agreement.',
 'Each crossing is annotated with opening hours, traffic type (pedestrian, vehicle, commercial), and links to real-time webcam feeds where available. The map also shows major transport corridors: the A2 motorway (Chiasso-Gotthard), regional rail lines (TILO), and bus routes connecting Italian border towns to Ticino employment centres.',
 'For workers choosing a residence municipality, the map provides distance measurements to the nearest border crossing and commute time estimates to Lugano, Bellinzona, Locarno, and Mendrisio — essential data for the G permit vs B permit decision.',
 ],
 de: [
 'Die interaktive Grenzkarte zeigt die komplette schweizerisch-italienische Grenze in der Tessiner Region mit allen Grenzübergängen, Zollämtern und wichtiger Infrastruktur. Die Karte hebt die 20-km-Zone von der Grenze hervor — der Schwellenwert, der das Steuerregime für Grenzgänger nach dem Abkommen von 2020 bestimmt.',
 'Jeder Übergang ist mit Öffnungszeiten, Verkehrstyp (Fussgänger, Fahrzeug, Gewerbe) und Links zu Echtzeit-Webcams annotiert. Die Karte zeigt auch die Hauptverkehrskorridore: Autobahn A2 (Chiasso-Gotthard), Regionalbahnlinien (TILO) und Busverbindungen zwischen italienischen Grenzorten und Tessiner Beschäftigungszentren.',
 'Für Arbeitnehmer bei der Wohnsitzwahl bietet die Karte Entfernungsmessungen zum nächsten Grenzübergang und Pendlerzeitschätzungen nach Lugano, Bellinzona, Locarno und Mendrisio — wesentliche Daten für die Entscheidung zwischen Ausweis G und B.',
 ],
 fr: [
 'La carte interactive de la frontière montre l\'intégralité de la frontière suisse-italienne dans la région du Tessin, marquant tous les postes frontières, bureaux de douane et infrastructures clés. La carte met en évidence la zone des 20 km — le seuil déterminant le régime fiscal des frontaliers selon l\'Accord de 2020.',
 'Chaque poste est annoté avec les horaires d\'ouverture, le type de trafic (piéton, véhicule, commercial) et des liens vers les webcams en temps réel disponibles. La carte montre aussi les corridors de transport principaux : autoroute A2 (Chiasso-Gothard), lignes ferroviaires régionales (TILO) et bus reliant les villes frontalières italiennes aux centres d\'emploi tessinois.',
 'Pour les travailleurs choisissant une commune de résidence, la carte fournit les distances au poste frontière le plus proche et les estimations de temps de trajet vers Lugano, Bellinzone, Locarno et Mendrisio — des données essentielles pour la décision permis G vs B.',
 ],
 },

 // ───── Tax: Italian tax return ──────────────────────────────
 '/tasse-e-pensione/dichiarazione-redditi-italia': {
 en: [
 'This guide covers the two Italian forms used by people who work in Switzerland and are tax resident in Italy: the 730 and the Redditi Persone fisiche. New cross-border workers enter the Swiss salary in section C of the 730 with code 4, or in section RC of the Redditi form. Francs are converted at the exchange rate of the day the salary was received, or of the closest previous day.',
 'In the 730 the salary is entered in full: whoever calculates the tax deducts the €10,000 exemption. The credit for Swiss tax goes in section G, line G4, of the 730, or in section CE of the Redditi form. Old cross-border workers do not declare in Italy a salary that is taxed only in Switzerland.',
 'The guide also explains the most common deductions, such as mortgage interest and medical expenses, the documents to prepare and the deadlines. In 2026 these were 30 September for the 730 and 2 November for the Redditi form.',
 ],
 de: [
 'Der Leitfaden behandelt die zwei italienischen Formulare für Personen, die in der Schweiz arbeiten und in Italien steuerlich ansässig sind: 730 und Redditi Persone fisiche. Neue Grenzgänger tragen den Schweizer Lohn im Formular 730 in Abschnitt C mit Code 4 ein, im Formular Redditi in Abschnitt RC. Franken werden zum Kurs des Tages umgerechnet, an dem der Lohn eingegangen ist, oder zum Kurs des nächstliegenden Vortages.',
 'Im Formular 730 wird der ganze Lohn eingetragen: Den Freibetrag von 10\'000 Euro zieht ab, wer die Steuer berechnet. Die Anrechnung der Schweizer Steuer kommt im Formular 730 in Abschnitt G, Zeile G4, im Formular Redditi in Abschnitt CE. Alte Grenzgänger deklarieren einen nur in der Schweiz besteuerten Lohn nicht in Italien.',
 'Der Leitfaden erklärt auch die häufigsten Abzüge, etwa Hypothekarzinsen und Arztkosten, die nötigen Unterlagen und die Fristen. 2026 waren es der 30. September für das Formular 730 und der 2. November für das Formular Redditi.',
 ],
 fr: [
 'Ce guide porte sur les deux formulaires italiens des personnes qui travaillent en Suisse et sont fiscalement domiciliées en Italie : le 730 et le Redditi Persone fisiche. Un nouveau frontalier inscrit le salaire suisse dans le cadre C du 730 avec le code 4, ou dans le cadre RC du formulaire Redditi. Les francs sont convertis au cours du jour où le salaire a été reçu, ou du jour précédent le plus proche.',
 'Dans le 730, on inscrit le salaire entier : c\'est la personne qui calcule l\'impôt qui déduit la franchise de 10 000 euros. Le crédit pour l\'impôt suisse va dans le cadre G, ligne G4, du 730, ou dans le cadre CE du formulaire Redditi. Un ancien frontalier ne déclare pas en Italie un salaire imposé uniquement en Suisse.',
 'Le guide explique aussi les déductions les plus courantes, comme les intérêts hypothécaires et les frais médicaux, les documents à préparer et les échéances. En 2026, c\'était le 30 septembre pour le 730 et le 2 novembre pour le formulaire Redditi.',
 ],
 },

 // ───── Tax: Swiss tax return ────────────────────────────────
 '/tasse-e-pensione/dichiarazione-redditi-svizzera': {
 en: [
 'The Swiss tax guide explains how to check a withholding-tax calculation and request correction of an error under the procedure and deadlines set by the competent canton. A correction is not the same as supplementary ordinary taxation (TOU), and it does not create a general right to claim extra deductions.',
 'Fiscal cross-border workers covered by the 2020 Italy–Switzerland agreement cannot request TOU. A CHF 120,000 salary threshold or G permit alone does not establish eligibility for ordinary taxation or deductions. Verify your tax status, applicable procedure, and required documents with the cantonal tax authority. Official FAQ: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.',
 'The guide distinguishes Swiss source-tax procedures from the Italian IRPEF return and foreign tax credit, which follow separate rules. Keep the salary certificate and tax statements, and confirm the current filing requirements with the competent authorities.',
 ],
 de: [
 'Der Schweizer Steuerleitfaden erklärt, wie eine Quellensteuerberechnung überprüft und ein Fehler nach dem Verfahren und den Fristen des zuständigen Kantons korrigiert werden kann. Eine Korrektur ist nicht dasselbe wie eine nachträgliche ordentliche Veranlagung (NOV/TOU) und begründet kein allgemeines Recht auf zusätzliche Abzüge.',
 'Steuerliche Grenzgänger im Anwendungsbereich des Italien-Schweiz-Abkommens von 2020 können keine TOU beantragen. Ein Einkommen von CHF 120.000 oder der Ausweis G begründet allein weder einen Anspruch auf ordentliche Veranlagung noch auf Abzüge. Prüfen Sie Steuerstatus, Verfahren und erforderliche Unterlagen bei der kantonalen Steuerbehörde. Offizielle FAQ: https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.',
 'Der Leitfaden unterscheidet die Schweizer Quellensteuerverfahren von der italienischen IRPEF-Erklärung und der Anrechnung ausländischer Steuern, für die eigene Regeln gelten. Bewahren Sie Lohnausweis und Steuerbescheinigungen auf und prüfen Sie die aktuellen Pflichten bei den zuständigen Behörden.',
 ],
 fr: [
 'Le guide fiscal suisse explique comment vérifier un calcul d’impôt à la source et demander la correction d’une erreur selon la procédure et les délais fixés par le canton compétent. Une correction n’équivaut pas à une taxation ordinaire ultérieure (TOU) et n’accorde pas un droit général à des déductions supplémentaires.',
 'Les frontaliers fiscaux relevant de l’accord Italie–Suisse de 2020 ne peuvent pas demander la TOU. Un salaire de CHF 120 000 ou le permis G ne suffit pas à établir un droit à une taxation ordinaire ou à des déductions. Vérifiez votre statut fiscal, la procédure et les justificatifs requis auprès de l’autorité cantonale. FAQ officielle : https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf.',
 'Le guide distingue les procédures suisses d’impôt à la source de la déclaration IRPEF italienne et du crédit pour impôt étranger, qui relèvent de règles distinctes. Conservez le certificat de salaire et les attestations fiscales et vérifiez les obligations actuelles auprès des autorités compétentes.',
 ],
 },

 // ───── Tax: 2026 withholding tax rates ──────────────────────
 '/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2026': {
 it: [
 "Le tabelle ufficiali 2026 della Divisione delle contribuzioni del Ticino riportano le tariffe applicabili per categoria e situazione personale. Le categorie previste per il regime transitorio e per i nuovi frontalieri sono distinte; consulta la tabella dell'anno corrente prima di stimare il netto.",
 "Per i nuovi frontalieri fiscali che soddisfano la definizione dell'accordo, la Svizzera applica l'80% dell'aliquota ordinaria alla fonte. Chi abita in un comune fuori dall’elenco non è frontaliere ai sensi dell’Accordo: nel 2026 si applicano le tabelle ordinarie A, B, C e H. Il regime transitorio richiede requisiti specifici.",
 "La tariffa dipende dalla categoria applicabile, dal reddito e dalla situazione personale. Le tabelle ufficiali mostrano l'importo corretto; non è affidabile attribuire a ogni figlio una riduzione fissa in punti percentuali.",
 "Non applicare supplementi o riduzioni sulla base di una regola generale: verifica le voci riportate nella tabella cantonale pertinente e chiedi al datore di lavoro o alla Divisione delle contribuzioni di chiarire la categoria applicata.",
 "Consulta le tabelle ufficiali 2026 della Divisione delle contribuzioni del Canton Ticino e confrontale con la categoria indicata sul cedolino. In caso di dubbio, chiedi la verifica all'autorità cantonale: https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte",
 ],
 en: [
 "The official 2026 Canton Ticino tables list source-tax rates by applicable category and personal circumstances. The schedules for transitional-status and new frontier workers differ; consult the current table before estimating take-home pay.",
 "For new fiscal frontier workers who meet the agreement's definition, Switzerland applies 80% of the ordinary source-tax rate. Someone living in a municipality outside the list is not a cross-border worker under the agreement: in 2026 the ordinary tables A, B, C and H apply. Transitional status has separate requirements.",
 "The applicable rate depends on the tax category, income and personal circumstances. Use the official tables for the correct amount; a fixed reduction in percentage points per child should not be assumed.",
 "Do not apply surcharges or reductions on the basis of a general rule: check the applicable cantonal table and ask the employer or tax division to clarify the category used.",
 "Consult the official 2026 tables from the Canton Ticino Tax Division and compare them with the category shown on your payslip. Ask the cantonal authority to verify any uncertainty: https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte",
 ],
 de: [
 "Die offiziellen Quellensteuertabellen 2026 des Kantons Tessin enthalten die Sätze nach anwendbarer Kategorie und persönlicher Situation. Die Tabellen für den Übergangsstatus und für neue Grenzgänger unterscheiden sich; konsultieren Sie vor der Nettoschätzung die aktuelle Tabelle.",
 "Für neue steuerliche Grenzgänger, die die Abkommensdefinition erfüllen, erhebt die Schweiz 80 % des ordentlichen Quellensteuersatzes. Wer in einer Gemeinde ausserhalb der Liste wohnt, ist kein Grenzgänger im Sinne des Abkommens: 2026 gelten die ordentlichen Tarife A, B, C und H. Der Übergangsstatus hat eigene Voraussetzungen.",
 "Der anwendbare Satz hängt von der Steuerkategorie, dem Einkommen und den persönlichen Umständen ab. Massgeblich sind die offiziellen Tabellen; eine feste Senkung um Prozentpunkte pro Kind sollte nicht angenommen werden.",
 "Wenden Sie Zuschläge oder Abzüge nicht nach einer allgemeinen Regel an: Prüfen Sie die einschlägige kantonale Tabelle und lassen Sie die verwendete Kategorie vom Arbeitgeber oder der Steuerbehörde bestätigen.",
 "Konsultieren Sie die offiziellen Tabellen 2026 der Steuerverwaltung des Kantons Tessin und vergleichen Sie diese mit der Kategorie auf der Lohnabrechnung. Lassen Sie Unklarheiten von der kantonalen Behörde prüfen: https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte",
 ],
 fr: [
 "Les barèmes officiels 2026 du Canton du Tessin indiquent les taux selon la catégorie applicable et la situation personnelle. Les barèmes des travailleurs transitoires et des nouveaux frontaliers diffèrent ; consultez le tableau de l'année en cours avant d'estimer le net.",
 "Pour les nouveaux frontaliers fiscaux qui remplissent la définition de l'accord, la Suisse prélève 80 % du taux ordinaire à la source. La personne qui habite dans une commune hors liste n’est pas frontalière au sens de l’accord : en 2026, les barèmes ordinaires A, B, C et H s’appliquent. Le régime transitoire a ses propres conditions.",
 "Le taux dépend de la catégorie fiscale applicable, du revenu et de la situation personnelle. Consultez les barèmes officiels pour connaître le montant correct ; ne supposez pas une réduction fixe en points de pourcentage par enfant.",
 "N'appliquez pas de supplément ou de réduction sur la base d'une règle générale : vérifiez le barème cantonal applicable et demandez à l'employeur ou à la Division des contributions de confirmer la catégorie retenue.",
 "Consultez les barèmes officiels 2026 de la Division des contributions du Canton du Tessin et comparez-les à la catégorie indiquée sur votre fiche de paie. Demandez une vérification à l'autorité cantonale en cas de doute : https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte",
 ],
 },

 // ───── Tax: ristorni tracking ───────────────────────────────
 '/tasse-e-pensione/ristorni-fiscali': {
 en: [
 '<div class="overflow-x-auto"><table class="w-full text-sm"><thead><tr><th class="text-left">Tax year</th><th class="text-left">Amount</th><th class="text-left">Source</th></tr></thead><tbody><tr><th class="text-left" scope="row">2025</th><td>CHF 50,221,177</td><td><a href="https://www.lombardianotizie.online/ristorni-frontalieri-lombardia-ticino/" rel="noopener">Region of Lombardy, 18 December 2026</a>; read on 28 December 2026</td></tr></tbody></table></div>',
 'Ticino had withheld the compensation for tax year 2025 as a precaution. On 18 December 2026 the Region of Lombardy and Canton Ticino signed a letter of intent: a technical panel will look for an agreement by April 2027 and the canton pays the withheld amount.',
 'The cantons of Ticino, Graubünden and Valais pay 40% of the withholding tax of existing cross-border workers, those under Article 9 of the Agreement of 23 December 2020. The share stays at 40% through tax year 2033, then the compensation ends. The money goes to Italian border municipalities, not to workers, and does not change the tax on a payslip.',
 'New cross-border workers, meaning those who first became one after 17 July 2023, generate no compensation. Anyone who already met the conditions between 31 December 2018 and that date remains an old cross-border worker, even after changing jobs. For the new ones Switzerland withholds 80% of the ordinary withholding tax and the rest is paid in Italy. Source of the rules: <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" rel="noopener">Swiss Federal Tax Administration, factsheet on the Swiss-Italian agreement</a> (in Italian), read on 28 December 2026.',
 ],
 de: [
 '<div class="overflow-x-auto"><table class="w-full text-sm"><thead><tr><th class="text-left">Steuerjahr</th><th class="text-left">Betrag</th><th class="text-left">Quelle</th></tr></thead><tbody><tr><th class="text-left" scope="row">2025</th><td>50’221’177 Franken</td><td><a href="https://www.lombardianotizie.online/ristorni-frontalieri-lombardia-ticino/" rel="noopener">Region Lombardei, 18. Dezember 2026</a>; gelesen am 28. Dezember 2026</td></tr></tbody></table></div>',
 'Das Tessin hatte die Ausgleichszahlung für das Steuerjahr 2025 vorsorglich zurückbehalten. Am 18. Dezember 2026 unterzeichneten die Region Lombardei und der Kanton Tessin eine Absichtserklärung: Eine technische Arbeitsgruppe sucht bis April 2027 eine Einigung, und der Kanton überweist den zurückbehaltenen Betrag.',
 'Die Kantone Tessin, Graubünden und Wallis zahlen 40 % der Quellensteuer der bisherigen Grenzgänger nach Artikel 9 des Abkommens vom 23. Dezember 2020. Der Anteil bleibt bis zum Steuerjahr 2033 bei 40 %, danach endet der Ausgleich. Das Geld geht an italienische Grenzgemeinden, nicht an die Arbeitnehmenden, und ändert die Steuer auf der Lohnabrechnung nicht.',
 'Neue Grenzgänger, also Personen, die es erst nach dem 17. Juli 2023 geworden sind, lösen keinen Ausgleich aus. Wer die Voraussetzungen schon zwischen dem 31. Dezember 2018 und diesem Datum erfüllte, bleibt alter Grenzgänger, auch nach einem Stellenwechsel. Bei den neuen behält die Schweiz 80 % der ordentlichen Quellensteuer ein, der Rest wird in Italien bezahlt. Quelle der Regeln: <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" rel="noopener">Eidgenössische Steuerverwaltung, Merkblatt zum Abkommen Schweiz-Italien</a> (auf Italienisch), gelesen am 28. Dezember 2026.',
 ],
 fr: [
 '<div class="overflow-x-auto"><table class="w-full text-sm"><thead><tr><th class="text-left">Année fiscale</th><th class="text-left">Montant</th><th class="text-left">Source</th></tr></thead><tbody><tr><th class="text-left" scope="row">2025</th><td>50’221’177 francs</td><td><a href="https://www.lombardianotizie.online/ristorni-frontalieri-lombardia-ticino/" rel="noopener">Région Lombardie, 18 décembre 2026</a>; lu le 28 décembre 2026</td></tr></tbody></table></div>',
 'Le Tessin avait suspendu par précaution la compensation de l’année fiscale 2025. Le 18 décembre 2026, la Région Lombardie et le Canton du Tessin ont signé une lettre d’intention : un groupe technique cherchera un accord d’ici avril 2027 et le canton verse le montant suspendu.',
 'Les cantons du Tessin, des Grisons et du Valais versent 40 % de l’impôt à la source des anciens frontaliers, ceux de l’article 9 de l’Accord du 23 décembre 2020. La part reste à 40 % jusqu’à l’année fiscale 2033, puis la compensation prend fin. L’argent va aux communes italiennes frontalières, pas aux travailleurs, et ne change pas l’impôt sur la fiche de salaire.',
 'Les nouveaux frontaliers, c’est-à-dire ceux qui le sont devenus seulement après le 17 juillet 2023, ne donnent lieu à aucune compensation. Qui remplissait déjà les conditions entre le 31 décembre 2018 et cette date reste un ancien frontalier, même s’il change d’emploi. Pour les nouveaux, la Suisse retient 80 % de l’impôt à la source ordinaire et le reste se paie en Italie. Source des règles : <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf" rel="noopener">Administration fédérale des contributions, fiche sur l’accord Suisse-Italie</a> (en italien), lue le 28 décembre 2026.',
 ],
 },

 // ───── Vita: nursery comparison ─────────────────────────────
 '/vivere-in-ticino/confronta-asili-nido': {
 en: [
 'The nursery comparator lists 10 sample facilities in Canton Ticino (municipal, private and company nurseries) in Lugano, Bellinzona, Locarno, Mendrisio, Chiasso and Manno, with monthly fee range, ages, opening hours and waiting list. It includes no Italian nurseries. The values are indicative, with no official source for each facility: ask every nursery for its current fees, hours and places.',
 'For subsidised facilities the estimate places the fee within the range according to the monthly gross salary you enter, multiplied by 12: the minimum up to CHF 40,000 a year, the maximum from CHF 140,000. For the others it uses the top of the range. It then subtracts the family allowance for each child. This is our own simplification, not the rule of any municipality or nursery.',
 'In Italy municipal nursery fees depend on the municipality and the ISEE, and eligible families can apply to INPS for the Bonus Asilo Nido.',
 ],
 de: [
 'Der Kita-Vergleich führt 10 Beispiel-Einrichtungen im Kanton Tessin auf (kommunale, private und betriebliche Kitas) in Lugano, Bellinzona, Locarno, Mendrisio, Chiasso und Manno, mit monatlicher Tarifspanne, Alter, Öffnungszeiten und Warteliste. Italienische Kitas sind nicht enthalten. Die Werte sind Richtwerte ohne amtliche Quelle je Einrichtung: Fragen Sie jede Kita nach aktuellen Tarifen, Zeiten und Plätzen.',
 'Bei subventionierten Einrichtungen ordnet die Schätzung den Tarif nach dem eingegebenen monatlichen Bruttolohn (mal 12) in die Spanne ein: das Minimum bis CHF 40’000 im Jahr, das Maximum ab CHF 140’000. Bei den übrigen gilt der obere Wert. Anschliessend wird die Familienzulage je Kind abgezogen. Das ist unsere eigene Vereinfachung, nicht die Regel einer Gemeinde oder Kita.',
 'In Italien richten sich die Tarife der kommunalen Kitas nach Gemeinde und ISEE; berechtigte Familien können beim INPS den Bonus Asilo Nido beantragen.',
 ],
 fr: [
 'Le comparateur de crèches présente 10 structures témoins au Tessin (communales, privées et d’entreprise) à Lugano, Bellinzone, Locarno, Mendrisio, Chiasso et Manno, avec fourchette mensuelle, âges, horaires et liste d’attente. Il ne contient aucune crèche italienne. Les valeurs sont indicatives, sans source officielle pour chaque structure : demandez à chaque crèche ses tarifs, horaires et places à jour.',
 'Pour les structures subventionnées, l’estimation place le tarif dans la fourchette selon le salaire brut mensuel saisi, multiplié par 12 : le minimum jusqu’à CHF 40 000 par an, le maximum dès CHF 140 000. Pour les autres, elle retient le haut de la fourchette. Elle soustrait ensuite l’allocation familiale par enfant. C’est notre propre simplification, pas la règle d’une commune ou d’une crèche.',
 'En Italie, les tarifs des crèches communales dépendent de la commune et de l’ISEE, et les familles éligibles peuvent demander à l’INPS le Bonus Asilo Nido.',
 ],
 },

 // ───── Vita: attractions in Italian-speaking Switzerland ────
 '/vivere-in-ticino/attrazioni-svizzera-italiana': {
 en: [
 'Italian-speaking Switzerland offers a unique blend of Swiss efficiency and Mediterranean lifestyle. Canton Ticino and the Grigioni Italiane feature lakeside towns (Lugano, Locarno, Ascona), UNESCO heritage sites (Bellinzona castles, Monte San Giorgio), and world-class cultural events (Locarno Film Festival, Lugano Estival Jazz).',
 'For cross-border workers, understanding Ticino\'s cultural and leisure landscape helps with the residence decision: proximity to the Lake Lugano shores, hiking trails in the Valle Verzasca, and vibrant restaurant culture are quality-of-life factors that complement the financial analysis of permit G vs B.',
 'The guide covers seasonal highlights, family-friendly activities, public transport accessibility from Italian border towns, and practical tips for making the most of evenings and weekends in Ticino without a Swiss residence permit.',
 ],
 de: [
 'Die italienischsprachige Schweiz bietet eine einzigartige Mischung aus Schweizer Effizienz und mediterranem Lebensgefühl. Der Kanton Tessin und das Grigioni Italiano bieten Seestädte (Lugano, Locarno, Ascona), UNESCO-Welterbestätten (Burgen von Bellinzona, Monte San Giorgio) und erstklassige Kulturveranstaltungen (Filmfestival Locarno, Estival Jazz Lugano).',
 'Für Grenzgänger hilft das Verständnis der Tessiner Kultur- und Freizeitlandschaft bei der Wohnsitzentscheidung: Nähe zum Luganersee, Wanderwege im Val Verzasca und die lebendige Restaurantkultur sind Lebensqualitätsfaktoren, die die finanzielle Analyse von Ausweis G vs. B ergänzen.',
 'Der Leitfaden behandelt saisonale Highlights, familienfreundliche Aktivitäten, ÖV-Erreichbarkeit von italienischen Grenzorten und praktische Tipps für Abende und Wochenenden im Tessin ohne Schweizer Aufenthaltsbewilligung.',
 ],
 fr: [
 'La Suisse italophone offre un mélange unique d\'efficacité suisse et de style de vie méditerranéen. Le Canton du Tessin et les Grisons italiens proposent des villes lacustres (Lugano, Locarno, Ascona), des sites UNESCO (châteaux de Bellinzone, Monte San Giorgio) et des événements culturels de premier plan (Festival du Film de Locarno, Estival Jazz Lugano).',
 'Pour les frontaliers, comprendre le paysage culturel et de loisirs tessinois aide à la décision de résidence : la proximité du lac de Lugano, les sentiers de randonnée du Val Verzasca et la culture gastronomique animée sont des facteurs de qualité de vie qui complètent l\'analyse financière du permis G vs B.',
 'Le guide couvre les temps forts saisonniers, les activités familiales, l\'accessibilité en transports publics depuis les villes frontalières italiennes et des conseils pratiques pour profiter des soirées et week-ends au Tessin sans permis de résidence suisse.',
 ],
 },

 // ───── Vita: cross-border transport ─────────────────────────
 '/vivere-in-ticino/trasporti-frontalieri': {
 en: [
 'The cross-border transport guide covers all commuting options between Italy and Swiss Canton Ticino: car via major border crossings, TILO regional trains (Lombardy-Ticino integration), FlixBus and regional bus services, car-sharing platforms, and cycling routes for border-adjacent municipalities.',
 'Before choosing, count the days you actually travel each month. With few office days, compare the monthly pass with single tickets. For the car, add parking, wear, insurance and the vignette to the fuel, and ask your employer whether a parking space is available and at what price.',
 'Time-saving strategies include staggered departure times (avoiding the 7:00-8:00 peak at Chiasso), alternative border crossings for different Ticino destinations, and the combination of Italian park-and-ride facilities with Swiss regional transit for the final leg.',
 ],
 de: [
 'Der Grenzgänger-Transportführer deckt alle Pendleroptionen zwischen Italien und dem Schweizer Kanton Tessin ab: Auto über die Hauptgrenzübergänge, TILO-Regionalzüge (Lombardei-Tessin-Integration), FlixBus und regionale Busdienste, Fahrgemeinschaftsplattformen und Fahrradrouten für grenznahe Gemeinden.',
 'Zählen Sie vor der Wahl die Tage, an denen Sie wirklich pendeln. Bei wenigen Tagen vor Ort lohnt sich der Vergleich zwischen Monatsabo und Einzelbilletten. Beim Auto kommen zum Treibstoff Parkplatz, Abnützung, Versicherung und Vignette dazu. Fragen Sie den Arbeitgeber, ob es einen Parkplatz gibt und was er kostet.',
 'Zeitspartipps umfassen gestaffelte Abfahrtszeiten (Vermeidung der Spitze 7:00-8:00 bei Chiasso), alternative Grenzübergänge für verschiedene Tessiner Ziele und die Kombination italienischer Park-and-Ride-Anlagen mit dem Schweizer Regionalverkehr.',
 ],
 fr: [
 'Le guide des transports transfrontaliers couvre toutes les options de pendularité entre l\'Italie et le Canton du Tessin : voiture via les principaux postes frontières, trains régionaux TILO (intégration Lombardie-Tessin), FlixBus et services de bus régionaux, plateformes de covoiturage et itinéraires cyclables pour les communes proches de la frontière.',
 'Avant de choisir, comptez les jours où vous faites réellement le trajet. Avec peu de jours sur site, comparez l’abonnement mensuel et les billets à l’unité. Pour la voiture, ajoutez au carburant le stationnement, l’usure, l’assurance et la vignette, et demandez à l’employeur si une place est disponible et à quel prix.',
 'Les stratégies de gain de temps incluent des départs décalés (éviter le pic 7h00-8h00 à Chiasso), des postes frontières alternatifs selon la destination au Tessin, et la combinaison de parkings relais italiens avec le transport régional suisse pour le dernier tronçon.',
 ],
 },

 // ───── Statistics: best border municipalities ───────────────
 '/statistiche/migliori-comuni-frontiera': {
 en: [
 'The best border municipalities ranking evaluates Italian comuni within 20 km of the Swiss-Ticino border across multiple criteria relevant to cross-border workers: commute time to major Ticino employers, rental costs, municipal tax rates (addizionale comunale IRPEF), public transport connections, school quality, and access to services.',
 'The ranking uses a composite livability score that weights financial factors (rent, taxes, commute cost) alongside quality-of-life indicators (green spaces, services density, crime rates). Each municipality is profiled with population data, distance to the nearest border crossing, and average property prices.',
 'For cross-border workers choosing where to live in Italy, this ranking provides objective data to complement personal preferences. Filter by province (Como, Varese, VCO), distance from border, or specific criteria to find the municipality that best matches your priorities.',
 ],
 de: [
 'Das Ranking der besten Grenzgemeinden bewertet italienische Comuni innerhalb von 20 km der schweizerisch-tessinischen Grenze nach mehreren Kriterien: Pendelzeit zu den grössten Tessiner Arbeitgebern, Mietkosten, kommunale Steuersätze (Addizionale Comunale IRPEF), ÖV-Anbindung, Schulqualität und Zugang zu Dienstleistungen.',
 'Das Ranking verwendet einen zusammengesetzten Lebensqualitätswert, der finanzielle Faktoren (Miete, Steuern, Pendelkosten) mit Lebensqualitätsindikatoren (Grünflächen, Dienstleistungsdichte, Kriminalitätsraten) gewichtet. Jede Gemeinde wird mit Bevölkerungsdaten, Entfernung zum nächsten Grenzübergang und durchschnittlichen Immobilienpreisen profiliert.',
 'Für Grenzgänger bei der Wohnsitzwahl in Italien bietet dieses Ranking objektive Daten. Filtern Sie nach Provinz (Como, Varese, VCO), Grenzentfernung oder spezifischen Kriterien, um die Gemeinde zu finden, die am besten zu Ihren Prioritäten passt.',
 ],
 fr: [
 'Le classement des meilleures communes frontalières évalue les comuni italiens dans un rayon de 20 km de la frontière suisse-tessinoise selon plusieurs critères : temps de trajet vers les principaux employeurs tessinois, coûts de location, taux d\'imposition communaux (addizionale comunale IRPEF), liaisons de transport public, qualité scolaire et accès aux services.',
 'Le classement utilise un score de qualité de vie composite pondérant les facteurs financiers (loyer, impôts, coûts de trajet) et les indicateurs de qualité de vie (espaces verts, densité de services, taux de criminalité). Chaque commune est profilée avec données démographiques, distance au poste frontière le plus proche et prix immobiliers moyens.',
 'Pour les frontaliers choisissant où vivre en Italie, ce classement fournit des données objectives. Filtrez par province (Côme, Varèse, VCO), distance de la frontière ou critères spécifiques pour trouver la commune correspondant le mieux à vos priorités.',
 ],
 },

 // ───── Statistics: Ticino salary observatory ────────────────
 '/statistiche/osservatorio-stipendi-lavori-ticino': {
 en: [
 'The Ticino salary observatory tracks median and average wages by sector, role, and experience level across Canton Ticino, using data from the Swiss Federal Statistical Office (BFS) wage survey and employer-reported figures. The observatory covers 24 industry sectors, from banking and pharmaceuticals to construction and hospitality.',
 'For cross-border workers, the observatory provides essential benchmarking data for salary negotiations: knowing the median salary for your sector and seniority level in Ticino helps you assess whether an offer is competitive. The data includes gross salary ranges, 25th and 75th percentile brackets, and year-over-year trends.',
 'Interactive charts let you filter by sector, job category (management, professional, technical, operative), and compare Ticino salaries against Swiss national averages and Italian equivalents in the border provinces.',
 ],
 de: [
 'Das Tessiner Gehalts-Observatorium verfolgt Median- und Durchschnittsgehälter nach Branche, Rolle und Erfahrungsstufe im Kanton Tessin, basierend auf der BFS-Lohnerhebung und Arbeitgeberdaten. Das Observatorium deckt 24 Branchen ab, von Banken und Pharma bis Bau und Gastgewerbe.',
 'Für Grenzgänger liefert das Observatorium wesentliche Benchmarking-Daten für Gehaltsverhandlungen: Die Kenntnis des Mediangehalts für Ihren Sektor und Ihre Erfahrungsstufe im Tessin hilft zu beurteilen, ob ein Angebot wettbewerbsfähig ist. Die Daten umfassen Bruttolohnspannen, 25. und 75. Perzentil sowie Jahresvergleiche.',
 'Interaktive Diagramme ermöglichen Filterung nach Branche, Berufskategorie (Management, Fachkräfte, Technik, Operativ) und Vergleich mit dem Schweizer Landesdurchschnitt und italienischen Äquivalenten in den Grenzprovinzen.',
 ],
 fr: [
 'L\'observatoire des salaires tessinois suit les salaires médians et moyens par secteur, poste et niveau d\'expérience au Canton du Tessin, à partir de l\'enquête salariale de l\'OFS et des données d\'employeurs. L\'observatoire couvre 24 secteurs, de la banque et pharmacie à la construction et l\'hôtellerie.',
 'Pour les frontaliers, l\'observatoire fournit des données de benchmarking essentielles pour les négociations salariales : connaître le salaire médian pour votre secteur et niveau d\'ancienneté au Tessin permet d\'évaluer la compétitivité d\'une offre. Les données incluent les fourchettes de salaires bruts et les tendances annuelles.',
 'Les graphiques interactifs permettent de filtrer par secteur, catégorie professionnelle (management, spécialistes, technique, opératif) et de comparer les salaires tessinois avec les moyennes nationales suisses et les équivalents italiens dans les provinces frontalières.',
 ],
 },

 // ───── Statistics: Swiss unemployment ───────────────────────
 '/statistiche/disoccupazione-svizzera': {
 en: [
 'The Swiss unemployment statistics page tracks cantonal and national unemployment rates using SECO data, with a focus on Canton Ticino and its implications for cross-border workers. Ticino historically has one of the highest unemployment rates among Swiss cantons, typically 1-2 percentage points above the national average.',
 'For cross-border workers, Swiss unemployment figures signal labour market conditions: sectors with rising unemployment may indicate slower hiring, while low unemployment sectors present stronger negotiating positions. The data is broken down by sector, nationality, age group, and duration of unemployment.',
 'The page also covers the relationship between frontaliere employment and Swiss unemployment — a politically sensitive topic in Ticino. Charts show the correlation between cross-border worker numbers and cantonal unemployment over time, providing factual context for public debate.',
 ],
 de: [
 'Die Schweizer Arbeitslosenstatistik verfolgt kantonale und nationale Arbeitslosenquoten anhand von SECO-Daten, mit Fokus auf den Kanton Tessin und dessen Auswirkungen für Grenzgänger. Das Tessin hat historisch eine der höchsten Arbeitslosenquoten unter den Schweizer Kantonen, typischerweise 1-2 Prozentpunkte über dem nationalen Durchschnitt.',
 'Für Grenzgänger signalisieren Schweizer Arbeitslosenzahlen die Arbeitsmarktlage: Sektoren mit steigender Arbeitslosigkeit können langsamere Einstellungen anzeigen, während Sektoren mit niedriger Arbeitslosigkeit stärkere Verhandlungspositionen bieten. Die Daten sind nach Branche, Nationalität, Altersgruppe und Dauer aufgeschlüsselt.',
 'Die Seite beleuchtet auch die Beziehung zwischen Grenzgängerbeschäftigung und Schweizer Arbeitslosigkeit — ein politisch heikles Thema im Tessin. Grafiken zeigen die Korrelation zwischen Grenzgängerzahlen und kantonaler Arbeitslosigkeit über die Zeit.',
 ],
 fr: [
 'La page des statistiques du chômage suisse suit les taux de chômage cantonaux et nationaux à partir des données SECO, avec un focus sur le Canton du Tessin et ses implications pour les frontaliers. Le Tessin a historiquement l\'un des taux de chômage les plus élevés parmi les cantons suisses, typiquement 1-2 points au-dessus de la moyenne nationale.',
 'Pour les frontaliers, les chiffres du chômage suisse signalent les conditions du marché du travail : les secteurs avec un chômage en hausse peuvent indiquer un ralentissement des embauches, tandis que les secteurs à faible chômage offrent de meilleures positions de négociation.',
 'La page couvre aussi la relation entre l\'emploi frontalier et le chômage suisse — un sujet politiquement sensible au Tessin. Les graphiques montrent la corrélation entre le nombre de frontaliers et le chômage cantonal au fil du temps, fournissant un contexte factuel au débat public.',
 ],
 },

 // ───── Statistics: mortgage comparison ──────────────────────
 '/statistiche/confronto-mutui': {
 en: [
 'The mortgage comparison page analyses interest rates and conditions for home loans in Switzerland and Italy, relevant for cross-border workers who own or plan to buy property on either side of the border. Swiss mortgage rates (typically 1.5-3% for fixed rate) are compared with Italian rates (typically 2.5-4.5%).',
 'For cross-border workers, the mortgage decision involves currency considerations: a Swiss mortgage on an Italian property exposes you to CHF-EUR exchange rate risk, while an Italian mortgage may offer higher rates but eliminates currency mismatch. The comparison shows total interest paid over 15, 20, and 25-year terms under different rate scenarios.',
 'The tool also covers Swiss cantonal lending rules (typically 20% down payment, 33% income-to-debt ratio), Italian banking requirements for non-residents, and the impact of declaring Swiss income on Italian mortgage eligibility.',
 ],
 de: [
 'Die Hypothekenvergleichsseite analysiert Zinssätze und Konditionen für Wohnkredite in der Schweiz und Italien, relevant für Grenzgänger, die Immobilien auf beiden Seiten der Grenze besitzen oder erwerben möchten. Schweizer Hypothekenzinsen (typisch 1,5-3 % für Festzins) werden mit italienischen Zinsen (typisch 2,5-4,5 %) verglichen.',
 'Für Grenzgänger beinhaltet die Hypothekenentscheidung Währungsüberlegungen: Eine Schweizer Hypothek auf eine italienische Immobilie setzt Sie dem CHF-EUR-Wechselkursrisiko aus, während eine italienische Hypothek höhere Zinsen, aber kein Währungsrisiko birgt.',
 'Das Tool behandelt auch Schweizer kantonale Kreditregeln (typisch 20 % Eigenkapital, 33 % Einkommens-Schulden-Verhältnis), italienische Bankanforderungen für Nicht-Ansässige und die Auswirkungen der Deklaration von Schweizer Einkommen auf die italienische Hypothekenwürdigkeit.',
 ],
 fr: [
 'La page de comparaison des hypothèques analyse les taux d\'intérêt et conditions des prêts immobiliers en Suisse et en Italie, pertinents pour les frontaliers possédant ou prévoyant d\'acheter un bien de part et d\'autre de la frontière. Les taux hypothécaires suisses (typiquement 1,5-3 % à taux fixe) sont comparés aux taux italiens (typiquement 2,5-4,5 %).',
 'Pour les frontaliers, la décision hypothécaire implique des considérations de change : une hypothèque suisse sur un bien italien expose au risque de change CHF-EUR, tandis qu\'une hypothèque italienne offre des taux plus élevés mais élimine le décalage monétaire.',
 'L\'outil couvre aussi les règles de prêt cantonales suisses (typiquement 20 % d\'apport, ratio revenus-dettes de 33 %), les exigences bancaires italiennes pour les non-résidents et l\'impact de la déclaration de revenus suisses sur l\'éligibilité hypothécaire italienne.',
 ],
 },

 // ───── Statistics: border fuel prices ───────────────────────
 '/statistiche/prezzi-benzina-confine': {
 en: [
 'The border fuel price tracker monitors petrol and diesel prices at service stations on both sides of the Swiss-Italian border, updated hourly from official sources. The price differential between Swiss and Italian fuel is a significant daily cost factor for cross-border commuters.',
 'The gap between fuel prices in Italy and Ticino changes with international oil prices, national excise taxes, and seasonal demand. The tracker shows current prices at stations near major border crossings (Chiasso, Stabio, Ponte Tresa), helping you decide where to fill up each day.',
 'Whether filling up in Italy pays off depends on the prices of the day and the extra kilometres. The tool also factors in the time cost of detouring to Italian stations and Swiss customs rules on fuel quantity limits when crossing the border.',
 ],
 de: [
 'Der Benzinpreis-Tracker an der Grenze überwacht Benzin- und Dieselpreise an Tankstellen beiderseits der schweizerisch-italienischen Grenze, stündlich aktualisiert aus offiziellen Quellen. Das Preisgefälle zwischen Schweizer und italienischem Kraftstoff ist ein erheblicher täglicher Kostenfaktor für Grenzpendler.',
 'Der Preisunterschied beim Kraftstoff zwischen Italien und dem Tessin ändert sich mit internationalen Ölpreisen, nationalen Verbrauchssteuern und saisonaler Nachfrage. Der Tracker zeigt aktuelle Preise an Tankstellen nahe den Hauptgrenzübergängen (Chiasso, Stabio, Ponte Tresa).',
 'Ob sich das Tanken in Italien lohnt, hängt von den Tagespreisen und den zusätzlichen Kilometern ab. Das Tool berücksichtigt auch den Zeitaufwand für Umwege und Schweizer Zollregeln zur Kraftstoffmengenbeschränkung beim Grenzübertritt.',
 ],
 fr: [
 'Le tracker des prix du carburant à la frontière surveille les prix de l\'essence et du diesel aux stations-service des deux côtés de la frontière suisse-italienne, mis à jour toutes les heures à partir de sources officielles. L\'écart de prix entre le carburant suisse et italien est un facteur de coût quotidien significatif pour les pendulaires.',
 'L\'écart de prix du carburant entre l\'Italie et le Tessin varie avec les prix internationaux du pétrole, les accises nationales et la demande saisonnière. Le tracker affiche les prix actuels aux stations proches des principaux postes frontières (Chiasso, Stabio, Ponte Tresa).',
 'L\'intérêt de faire le plein en Italie dépend des prix du jour et des kilomètres supplémentaires. L\'outil prend aussi en compte le coût en temps du détour et les règles douanières suisses sur les limites de quantité de carburant.',
 ],
 },

 // ───── Statistics: health insurance premiums by municipality ─
 '/statistiche/premi-malattia-comuni': {
 en: [
 'The health insurance premium map is for residents of Switzerland: it shows monthly LAMal premiums by Swiss municipality and insurer. Italian residents must use the separate Italy country-of-residence premiums; Swiss municipality prices and optional models do not apply to them. Premiums vary significantly: from CHF 270 in the cheapest combination to over CHF 560 in the most expensive, depending on insurer, model (standard, HMO, telmed), deductible, and accident coverage inclusion.',
 'For cross-border workers who opt for Swiss LAMal instead of the Italian National Health Service, premium comparison is essential. The choice cannot be changed freely; ask the canton of employment whether a new right of option applies. The initial request for exemption must be made within three months of starting work.',
 'The tool also shows the premium evolution over the last 5 years and forecasts for the coming year, helping you anticipate annual cost increases. Filter by canton, insurer, and coverage model to find the optimal combination for your health profile and budget.',
 ],
 de: [
 'Die Krankenkassenprämien-Karte gilt für Personen mit Wohnsitz in der Schweiz und zeigt Prämien nach Schweizer Gemeinde und Versicherer. Für Personen mit Wohnsitz in Italien gelten gesonderte Länderprämien; Schweizer Gemeindeprämien und Wahlmodelle sind nicht auf sie übertragbar. Die Prämien variieren erheblich: von CHF 270 in der günstigsten Kombination bis über CHF 560 in der teuersten, je nach Versicherer, Modell (Standard, HMO, Telmed), Franchise und Unfalldeckung.',
 'Für Grenzgänger, die sich für die Schweizer KVG statt den italienischen Nationalen Gesundheitsdienst entscheiden, ist der Prämienvergleich entscheidend. Die Wahl kann nicht frei geändert werden; der Arbeitskanton prüft einen erneuten Anspruch auf das Optionsrecht. Der erste Befreiungsantrag ist innerhalb von drei Monaten nach Arbeitsbeginn zu stellen.',
 'Das Tool zeigt auch die Prämienentwicklung der letzten 5 Jahre und Prognosen für das kommende Jahr. Filtern Sie nach Kanton, Versicherer und Deckungsmodell, um die optimale Kombination für Ihr Gesundheitsprofil und Budget zu finden.',
 ],
 fr: [
 'La carte des primes concerne les personnes résidant en Suisse et présente les primes LAMal par commune suisse et assureur. Les résidents en Italie doivent utiliser les primes propres à leur pays de domicile ; les tarifs communaux suisses et les modèles particuliers ne leur sont pas applicables. Les primes varient considérablement : de CHF 270 dans la combinaison la moins chère à plus de CHF 560 dans la plus onéreuse, selon l\'assureur, le modèle (standard, HMO, télémédecine), la franchise et la couverture accidents.',
 'Pour les frontaliers qui optent pour la LAMal suisse plutôt que le Service National de Santé italien, la comparaison des primes est essentielle. Le choix ne peut pas être modifié librement ; le canton de travail vérifie les conditions d’un nouvel exercice. La demande initiale d’exemption doit être présentée dans les trois mois suivant le début du travail.',
 'L\'outil montre aussi l\'évolution des primes sur les 5 dernières années et les prévisions pour l\'année à venir. Filtrez par canton, assureur et modèle de couverture pour trouver la combinaison optimale pour votre profil de santé et budget.',
 ],
 },

 // ───── Job board ────────────────────────────────────────────
 '/cerca-lavoro-ticino': {
 en: [
 'The Ticino job board aggregates positions from over 100 employers in Canton Ticino, including multinational corporations, public institutions (USI, SUPSI, EOC), banking and insurance groups, pharmaceutical companies, and IT firms. Listings are sourced directly from company HR portals and updated daily by dedicated crawlers.',
 'Each listing includes normalised data: job title, company, location, contract type, publication date, and a direct link to apply on the employer\'s original website. Jobs are translated into all four supported languages (Italian, English, German, French) to help non-Italian-speaking candidates discover opportunities.',
 'Use the search and filter tools to narrow results by sector, location, contract type, or company. For cross-border workers, the board is designed to complement salary comparison tools — after finding a role, use the net salary simulator to estimate take-home pay under both the G permit and B permit tax regimes.',
 `The most in-demand sectors in Ticino for cross-border workers include pharmaceuticals and life sciences (with major employers in the Lugano and Mendrisio area), banking and financial services (particularly in Lugano\'s financial district), engineering and manufacturing (along the Chiasso–Mendrisio industrial corridor), IT and software development, and hospitality/tourism around Lake Lugano and the Locarno area. In the 2024 Federal Statistical Office survey, full-time gross monthly medians in Ticino differ widely between them: food service ${ticinoSectorMedian('56', 'en')}, pharmaceuticals ${ticinoSectorMedian('21', 'en')}, IT services ${ticinoSectorMedian('62', 'en')}, banking and financial services ${ticinoSectorMedian('64', 'en')}.`,
 'Preparing a Swiss-format CV and cover letter is essential for job applications in Ticino. Swiss employers expect a reverse-chronological CV with a professional photo, exact employment dates (month/year), and references listed with contact details. Cover letters should be concise (one page), addressed to the hiring manager by name, and written in Italian for Ticino roles. Including your Swiss work permit status (G permit) and availability date demonstrates familiarity with cross-border employment conventions.',
 ],
 de: [
 'Die Tessiner Stellenbörse aggregiert Positionen von über 100 Arbeitgebern im Kanton Tessin, darunter multinationale Konzerne, öffentliche Institutionen (USI, SUPSI, EOC), Banken- und Versicherungsgruppen, Pharmaunternehmen und IT-Firmen. Die Angebote stammen direkt von den HR-Portalen der Unternehmen und werden täglich aktualisiert.',
 'Jedes Inserat enthält normalisierte Daten: Stellenbezeichnung, Unternehmen, Standort, Vertragsart, Veröffentlichungsdatum und einen Direktlink zur Bewerbung auf der Originalwebsite des Arbeitgebers. Stellen werden in alle vier unterstützten Sprachen übersetzt.',
 'Nutzen Sie die Such- und Filtertools, um Ergebnisse nach Branche, Standort, Vertragsart oder Unternehmen einzugrenzen. Für Grenzgänger ist die Börse als Ergänzung zu den Gehaltsvergleichstools konzipiert — nach dem Finden einer Stelle können Sie den Nettosimulator nutzen.',
 `Die am meisten nachgefragten Branchen im Tessin für Grenzgänger umfassen Pharma und Life Sciences (mit grossen Arbeitgebern im Raum Lugano und Mendrisio), Bank- und Finanzdienstleistungen (besonders im Finanzdistrikt Lugano), Ingenieurwesen und Fertigung (entlang des Industriekorridors Chiasso–Mendrisio), IT und Softwareentwicklung sowie Gastronomie und Tourismus rund um den Luganersee und den Raum Locarno. Laut Erhebung 2024 des Bundesamts für Statistik liegen die Bruttomediane pro Monat bei Vollzeit im Tessin weit auseinander: Gastronomie ${ticinoSectorMedian('56', 'de')}, Pharma ${ticinoSectorMedian('21', 'de')}, IT-Dienstleistungen ${ticinoSectorMedian('62', 'de')}, Finanzdienstleistungen ${ticinoSectorMedian('64', 'de')}.`,
 'Die Erstellung eines Lebenslaufs und Bewerbungsschreibens im Schweizer Format ist für Bewerbungen im Tessin unerlässlich. Schweizer Arbeitgeber erwarten einen umgekehrt chronologischen Lebenslauf mit Passfoto, exakten Anstellungsdaten (Monat/Jahr) und Referenzen mit Kontaktdaten. Anschreiben sollten einseitig sein, den Personalverantwortlichen namentlich ansprechen und für Tessiner Stellen auf Italienisch verfasst sein. Die Angabe des Arbeitsbewilligungsstatus (Ausweis G) und Verfügbarkeitsdatums zeigt Vertrautheit mit den Grenzgänger-Konventionen.',
 ],
 fr: [
 'Le tableau d\'emploi tessinois agrège les postes de plus de 100 employeurs du Canton du Tessin, incluant des multinationales, des institutions publiques (USI, SUPSI, EOC), des groupes bancaires et d\'assurance, des entreprises pharmaceutiques et des sociétés IT. Les offres proviennent directement des portails RH des entreprises et sont mises à jour quotidiennement.',
 'Chaque offre inclut des données normalisées : intitulé du poste, entreprise, lieu, type de contrat, date de publication et lien direct pour postuler sur le site original de l\'employeur. Les postes sont traduits dans les quatre langues supportées.',
 'Utilisez les outils de recherche et de filtrage pour affiner les résultats par secteur, lieu, type de contrat ou entreprise. Pour les frontaliers, le tableau est conçu pour compléter les outils de comparaison salariale — après avoir trouvé un poste, utilisez le simulateur de salaire net.',
 `Les secteurs les plus recherchés au Tessin pour les frontaliers comprennent la pharma et les sciences de la vie (avec de grands employeurs dans la zone Lugano-Mendrisio), les services bancaires et financiers (notamment le quartier financier de Lugano), l\'ingénierie et la manufacture (le long du corridor industriel Chiasso–Mendrisio), l\'IT et le développement logiciel, ainsi que l\'hôtellerie et le tourisme autour du lac de Lugano et de Locarno. Selon l\'enquête 2024 de l\'Office fédéral de la statistique, les médianes brutes mensuelles à plein temps au Tessin diffèrent fortement : restauration ${ticinoSectorMedian('56', 'fr')}, industrie pharmaceutique ${ticinoSectorMedian('21', 'fr')}, services informatiques ${ticinoSectorMedian('62', 'fr')}, banque et services financiers ${ticinoSectorMedian('64', 'fr')}.`,
 'Préparer un CV et une lettre de motivation au format suisse est essentiel pour postuler au Tessin. Les employeurs suisses attendent un CV antichronologique avec photo professionnelle, dates d\'emploi exactes (mois/année) et références avec coordonnées. La lettre de motivation doit être concise (une page), adressée au responsable du recrutement par son nom, et rédigée en italien pour les postes tessinois. Indiquer son statut de permis de travail (permis G) et sa date de disponibilité démontre une connaissance des conventions d\'emploi transfrontalier.',
 ],
 },

 // ───── Swiss employment contracts guide ─────────────────────
 '/contratti-lavoro-svizzera': {
 en: [
 'The Swiss employment contracts guide explains the main contract types used in Canton Ticino: unlimited-term (CDI), fixed-term (CDD), temporary (staffing/interinale), and on-call contracts. For cross-border workers, understanding contract type is essential because it affects G permit duration, unemployment benefit eligibility, and notice period obligations.',
 'Swiss employment law provides strong protections compared to Italian norms: minimum notice periods scale from 1 month in the first year to 3 months after 9 years, the 13th month salary is standard practice (though not legally mandatory in all sectors), and trial periods are limited to 1-3 months.',
 'The guide also covers collective labour agreements (CCL/GAV) that apply in major Ticino sectors, minimum wage provisions (CHF 20.00 to 20.50 an hour in 2026, CHF 20.50 to 21.00 from 1 January 2027), overtime compensation rules, and the documentation you should verify before signing a Swiss employment contract.',
 ],
 de: [
 'Der Leitfaden zu Schweizer Arbeitsverträgen erklärt die Hauptvertragsarten im Kanton Tessin: unbefristet (CDI), befristet (CDD), temporär (Personalverleih/Interinale) und Arbeit auf Abruf. Für Grenzgänger ist das Verständnis der Vertragsart wesentlich, da sie Ausweis-G-Dauer, Arbeitslosengeldanspruch und Kündigungsfristen beeinflusst.',
 'Das Schweizer Arbeitsrecht bietet im Vergleich zu italienischen Normen starke Schutzrechte: Mindestkündigungsfristen skalieren von 1 Monat im ersten Jahr auf 3 Monate nach 9 Jahren, der 13. Monatslohn ist gängige Praxis, und Probezeiten sind auf 1-3 Monate begrenzt.',
 'Der Leitfaden behandelt auch Gesamtarbeitsverträge (GAV), die in wichtigen Tessiner Branchen gelten, Mindestlohnbestimmungen (20.00 bis 20.50 Franken pro Stunde 2026, 20.50 bis 21.00 Franken ab 1. Januar 2027), Überstundenregelungen und die Dokumentation, die Sie vor Unterzeichnung eines Schweizer Arbeitsvertrags prüfen sollten.',
 ],
 fr: [
 'Le guide des contrats de travail suisses explique les principaux types de contrats utilisés au Canton du Tessin : durée indéterminée (CDI), durée déterminée (CDD), temporaire (intérim) et sur appel. Pour les frontaliers, comprendre le type de contrat est essentiel car il affecte la durée du permis G, l\'éligibilité aux allocations chômage et les obligations de préavis.',
 'Le droit du travail suisse offre des protections solides par rapport aux normes italiennes : les préavis minimaux vont de 1 mois la première année à 3 mois après 9 ans, le 13e mois est la pratique standard, et les périodes d\'essai sont limitées à 1-3 mois.',
 'Le guide couvre aussi les conventions collectives de travail (CCT) applicables dans les grands secteurs tessinois, les dispositions sur le salaire minimum (de 20.00 à 20.50 francs de l\'heure en 2026, de 20.50 à 21.00 francs dès le 1er janvier 2027), les règles de compensation des heures supplémentaires et les documents à vérifier avant de signer un contrat suisse.',
 ],
 },

 // ───── TFR/severance for cross-border workers ───────────────
 '/tfr-liquidazione-frontaliere': {
 en: [
 'The TFR (Trattamento di Fine Rapporto) and severance guide clarifies what happens at the end of a Swiss employment relationship for cross-border workers. Unlike Italian law where TFR accrues automatically, Swiss law does not provide an equivalent: there is no end-of-service payment in Switzerland. However, the second pillar (LPP/BVG) serves a similar function.',
 "Leaving Swiss employment or returning to Italy does not automatically permit a cash withdrawal of the mandatory occupational pension balance. While compulsory Italian old-age, disability and survivors’ insurance applies, that portion remains vested. Different rules apply to extra-mandatory benefits; ask the pension fund to assess eligibility. <a href=\"https://www.ahv-iv.ch/p/880.i\">Source: OASI/DI, occupational pensions</a>.",
 'The guide covers the step-by-step process: notifying your pension fund, choosing between lump sum and transfer, tax implications in both Switzerland and Italy, and the interaction with Italian TFR if you had previous Italian employment. For workers returning to Italy, declaring the Swiss pension withdrawal on Italian tax returns is mandatory.',
 ],
 de: [
 'Der Leitfaden zu TFR (Trattamento di Fine Rapporto) und Abfindung klärt, was bei Beendigung eines Schweizer Arbeitsverhältnisses für Grenzgänger passiert. Anders als im italienischen Recht, wo TFR automatisch anfällt, gibt es im Schweizer Recht kein Äquivalent. Die zweite Säule (BVG) übernimmt jedoch eine ähnliche Funktion.',
 "Das Ende der Schweizer Beschäftigung oder die Rückkehr nach Italien berechtigt nicht automatisch zum Barbezug des obligatorischen BVG-Guthabens. Bei obligatorischer Alters-, Invaliditäts- und Hinterlassenenversicherung in Italien bleibt dieser Teil gebunden. Für überobligatorische Leistungen gelten andere Bedingungen; die Pensionskasse prüft den Einzelfall. <a href=\"https://www.ahv-iv.ch/p/880.i\">Quelle: AHV/IV, berufliche Vorsorge</a>.",
 'Der Leitfaden behandelt den Ablauf: Benachrichtigung der Pensionskasse, Wahl zwischen Kapitalbezug und Übertragung, steuerliche Auswirkungen in beiden Ländern und das Zusammenspiel mit dem italienischen TFR bei früherer italienischer Beschäftigung.',
 ],
 fr: [
 'Le guide du TFR (Trattamento di Fine Rapporto) et des indemnités de départ clarifie ce qui se passe à la fin d\'une relation de travail suisse pour les frontaliers. Contrairement au droit italien où le TFR s\'accumule automatiquement, le droit suisse ne prévoit pas d\'équivalent. Cependant, le deuxième pilier (LPP) remplit une fonction similaire.',
 "La fin de l’emploi suisse ou le retour en Italie ne permet pas automatiquement le versement en espèces de la part obligatoire LPP. Si une assurance italienne obligatoire vieillesse, invalidité et survivants subsiste, cette part reste liée. Les prestations surobligatoires suivent d’autres conditions; la caisse de pension examine le cas individuel. <a href=\"https://www.ahv-iv.ch/p/880.i\">Source : AVS/AI, prévoyance professionnelle</a>.",
 'Le guide couvre le processus étape par étape : notification de la caisse de pension, choix entre retrait en capital et transfert, implications fiscales dans les deux pays et interaction avec le TFR italien en cas d\'emploi antérieur en Italie.',
 ],
 },

 // ───── G vs B permit quiz ───────────────────────────────────
 '/quiz-permesso-b-o-g': {
 en: [
 'The G vs B permit quiz helps you determine which Swiss work permit is best suited to your situation through a series of practical questions about your employment, family configuration, commute preferences, and financial priorities. The quiz is not a legal determination — it provides a personalised recommendation based on common cross-border worker profiles.',
 "Questions cover key decision factors such as income, household circumstances, children’s schooling, commuting and long-term residence plans. There is no universal salary breakeven between G and B permits; the result depends on each person’s applicable tax category and actual costs.",
 'After completing the quiz, you receive a personalised analysis linking to the relevant calculators: net salary under each permit type, cost of living comparison, healthcare premium comparison, and the residence change simulator to model the financial impact of switching permits.',
 ],
 de: [
 'Das G-vs-B-Ausweis-Quiz hilft Ihnen, anhand praktischer Fragen zu Beschäftigung, Familienkonstellation, Pendlerpräferenzen und finanziellen Prioritäten zu bestimmen, welche Schweizer Arbeitsbewilligung am besten zu Ihrer Situation passt.',
 "Die Fragen decken Einkommen, Haushalt, Schulwahl der Kinder, Arbeitsweg und langfristige Wohnsitzplanung ab. Eine allgemeingültige Gehaltsschwelle für den Vergleich von G- und B-Bewilligung gibt es nicht; das Ergebnis hängt von der anwendbaren Steuerkategorie und den tatsächlichen Kosten ab.",
 'Nach Abschluss des Quiz erhalten Sie eine personalisierte Analyse mit Links zu den relevanten Rechnern: Nettogehalt je Bewilligungstyp, Lebenshaltungskostenvergleich, Krankenkassenprämienvergleich und der Wohnsitzwechsel-Simulator.',
 ],
 fr: [
 'Le quiz permis G vs B vous aide à déterminer quel permis de travail suisse convient le mieux à votre situation à travers une série de questions pratiques sur votre emploi, votre configuration familiale, vos préférences de trajet et vos priorités financières.',
 "Les questions portent sur le revenu, le ménage, la scolarité des enfants, les déplacements et les projets de résidence à long terme. Il n’existe pas de seuil de salaire universel entre permis G et B ; le résultat dépend de la catégorie fiscale applicable et des coûts réels.",
 'Après le quiz, vous recevez une analyse personnalisée avec liens vers les calculateurs pertinents : salaire net par type de permis, comparaison du coût de la vie, comparaison des primes d\'assurance maladie et simulateur de changement de résidence.',
 ],
 },

 // ───── 13th month salary calculator ─────────────────────────
 '/calcolo-tredicesima-frontaliere': {
 en: [
 'The 13th month salary calculator determines how the "tredicesima" (13th month payment) works for cross-border workers in Switzerland. In Swiss employment, the 13th month salary is a contractual provision rather than a legal obligation, but it is standard practice in most Ticino sectors and covered by collective labour agreements (CCL/GAV).',
 'The calculator shows how the 13th month is distributed: typically paid in December as a full monthly gross salary, subject to the same social deductions (AVS, unemployment, LPP) and withholding tax as regular monthly pay. This means the net 13th month may be lower than expected if your marginal tax bracket is higher.',
 'For Italian tax purposes, the 13th month is part of your total Swiss employment income and must be included in the annual IRPEF calculation. The guide clarifies the timing: Swiss CU documentation reflects 13 monthly payments, while Italian tax rules require annualised income reporting.',
 ],
 de: [
 'Der Rechner für den 13. Monatslohn erklärt, wie die „Tredicesima" (13. Monatsgehalt) für Grenzgänger in der Schweiz funktioniert. Im Schweizer Arbeitsrecht ist der 13. Monatslohn eine vertragliche Vereinbarung, aber in den meisten Tessiner Branchen Standardpraxis und durch Gesamtarbeitsverträge (GAV) abgedeckt.',
 'Der Rechner zeigt die Verteilung: typischerweise im Dezember als volles Bruttomonatsgehalt ausgezahlt, mit denselben Sozialabzügen (AHV, ALV, BVG) und Quellensteuer wie das reguläre Monatsgehalt. Das Netto des 13. Monatslohns kann daher niedriger als erwartet ausfallen.',
 'Für die italienische Steuer ist der 13. Monatslohn Teil des gesamten Schweizer Arbeitseinkommens und muss in die IRPEF-Jahresberechnung einbezogen werden. Die Schweizer CU-Dokumentation weist 13 Monatsgehälter aus, während italienische Steuerregeln eine annualisierte Einkommensmeldung erfordern.',
 ],
 fr: [
 'Le calculateur du 13e mois explique comment la « tredicesima » (13e mois de salaire) fonctionne pour les frontaliers en Suisse. En droit du travail suisse, le 13e mois est une disposition contractuelle plutôt qu\'une obligation légale, mais c\'est la pratique standard dans la plupart des secteurs tessinois, couverte par les conventions collectives (CCT/GAV).',
 'Le calculateur montre la distribution : typiquement versé en décembre comme un salaire mensuel brut complet, soumis aux mêmes déductions sociales (AVS, chômage, LPP) et impôt à la source que le salaire mensuel régulier. Le net du 13e mois peut donc être inférieur aux attentes.',
 'Pour l\'impôt italien, le 13e mois fait partie du revenu total d\'emploi suisse et doit être inclus dans le calcul annuel de l\'IRPEF. La documentation CU suisse reflète 13 mensualités, tandis que les règles fiscales italiennes exigent une déclaration de revenu annualisé.',
 ],
 },

 // ───── About us ─────────────────────────────────────────────
 '/chi-siamo': {
 en: [
 'Frontaliere Ticino is an independent information platform for cross-border workers between Switzerland (Canton Ticino) and Italy. The platform provides free calculators, comparison tools, practical guides, and job listings — all maintained with data from official Swiss and Italian sources.',
 'The project started from the direct experience of cross-border workers who found it difficult to navigate the complex fiscal, administrative, and practical landscape of working in one country and living in another. Every tool is designed to answer real questions with verifiable data.',
 'Content is updated continuously to reflect legislative changes, new tax rates, and evolving bilateral agreements. The platform operates independently of any financial institution, insurance provider, or employer, ensuring unbiased information for all users.',
 // The one AI statement shared with the IT page, React /chi-siamo/ and articles.
 AI_USE_STATEMENT.en,
 renderRevenueModelHtml('en'),
 ...renderSiteOwnerHtml('en', { heading: 's-o3IET6', link: 's-OsohZU' }),
 ],
 de: [
 'Frontaliere Ticino ist eine unabhängige Informationsplattform für Grenzgänger zwischen der Schweiz (Kanton Tessin) und Italien. Die Plattform bietet kostenlose Rechner, Vergleichstools, praktische Leitfäden und Stellenangebote — alle mit Daten aus offiziellen schweizerischen und italienischen Quellen gepflegt.',
 'Das Projekt entstand aus der direkten Erfahrung von Grenzgängern, die es schwierig fanden, die komplexe steuerliche, administrative und praktische Landschaft der Arbeit in einem Land bei Wohnsitz in einem anderen zu navigieren. Jedes Tool beantwortet echte Fragen mit überprüfbaren Daten.',
 'Inhalte werden kontinuierlich aktualisiert, um Gesetzesänderungen, neue Steuersätze und sich weiterentwickelnde bilaterale Abkommen widerzuspiegeln. Die Plattform arbeitet unabhängig von Finanzinstituten, Versicherungsanbietern oder Arbeitgebern.',
 AI_USE_STATEMENT.de,
 renderRevenueModelHtml('de'),
 ...renderSiteOwnerHtml('de', { heading: 's-o3IET6', link: 's-OsohZU' }),
 ],
 fr: [
 'Frontaliere Ticino est une plateforme d\'information indépendante pour les travailleurs frontaliers entre la Suisse (Canton du Tessin) et l\'Italie. La plateforme offre des calculateurs gratuits, des outils de comparaison, des guides pratiques et des offres d\'emploi — le tout alimenté par des données de sources officielles suisses et italiennes.',
 'Le projet est né de l\'expérience directe de frontaliers qui trouvaient difficile de naviguer dans le paysage fiscal, administratif et pratique complexe du travail dans un pays avec résidence dans un autre. Chaque outil répond à de vraies questions avec des données vérifiables.',
 'Le contenu est mis à jour en continu pour refléter les changements législatifs, les nouveaux taux d\'imposition et l\'évolution des accords bilatéraux. La plateforme fonctionne indépendamment de toute institution financière, assureur ou employeur.',
 AI_USE_STATEMENT.fr,
 renderRevenueModelHtml('fr'),
 ...renderSiteOwnerHtml('fr', { heading: 's-o3IET6', link: 's-OsohZU' }),
 ],
 },

 // ───── Contact ─────────────────────────────────────────────
 '/contattaci': {
 en: [
 'Frontaliere Ticino is available for questions about taxation, pensions, work permits, and daily life for cross-border workers between Switzerland and Italy. The team responds to practical queries about platform tools, calculator error reports, and suggestions for new features.',
 'Responses are provided within 48 business hours and are not tax or legal advice: for complex tax questions about your own case (tax returns, tax credits, 2026 new cross-border worker regime), contact a licensed tax adviser or an Italian patronato.',
 'The platform operates independently of banks, insurance companies, and employers: all information provided is impartial and based on official Swiss and Italian sources (FTA, Italian Revenue Agency, SECO, INPS).',
 ],
 de: [
 'Frontaliere Ticino steht für Fragen zu Besteuerung, Vorsorge, Arbeitsbewilligungen und Alltagsleben für Grenzgänger zwischen der Schweiz und Italien zur Verfügung. Das Team beantwortet praktische Anfragen zu den Plattform-Tools, meldet Rechenfehler und nimmt Vorschläge für neue Funktionen entgegen.',
 'Antworten werden innerhalb von 48 Arbeitsstunden bereitgestellt und sind keine Steuer- oder Rechtsberatung: Wenden Sie sich bei komplexen Steuerfragen zu Ihrem eigenen Fall (Steuererklärung, Steuergutschriften, Regelung für neue Grenzgänger 2026) an einen zugelassenen Treuhänder oder ein italienisches Patronato.',
 'Die Plattform arbeitet unabhängig von Banken, Versicherungen und Arbeitgebern: Alle bereitgestellten Informationen sind unparteiisch und basieren auf offiziellen Schweizer und italienischen Quellen (ESTV, Agenzia delle Entrate, SECO, INPS).',
 ],
 fr: [
 'Frontaliere Ticino est disponible pour les questions sur la fiscalité, la prévoyance, les permis de travail et la vie quotidienne des travailleurs frontaliers entre la Suisse et l\'Italie. L\'équipe répond aux questions pratiques sur les outils de la plateforme, signalements d\'erreurs et suggestions de nouvelles fonctionnalités.',
 'Les réponses sont fournies dans les 48 heures ouvrables et ne constituent pas un conseil fiscal ou juridique : pour les questions fiscales complexes sur votre situation (déclaration de revenus, crédits d\'impôt, régime des nouveaux frontaliers 2026), adressez-vous à un fiduciaire agréé ou à un patronato italien.',
 'La plateforme fonctionne indépendamment des banques, assurances et employeurs : toutes les informations fournies sont impartiales et basées sur des sources officielles suisses et italiennes (AFC, Agenzia delle Entrate, SECO, INPS).',
 ],
 },

 // ───── Consulting ─────────────────────────────────────────────
 '/consulenza': {
 en: [
 'The tax consulting service is designed for cross-border workers who want to discuss taxation, pensions, and fiscal topics in the Swiss-Italian cross-border context. The sessions are informational and follow the areas listed below.',
 'Key areas include: Italian tax returns for Swiss income, choosing the tax regime (old vs new cross-border workers), calculating and applying the €10,000 exemption, optimising foreign tax credits (Art. 165 TUIR), AVS/LPP/pillar 3a pension planning, and choosing between LAMal and NHS.',
 'Each consultation starts from an analysis of your individual situation — marital status, distance from the border, years of employment in Switzerland, gross income — to structure the discussion around your case.',
 ],
 de: [
 'Der Steuerberatungsservice richtet sich an Grenzgänger, die Besteuerung, Vorsorge und steuerliche Themen im schweizerisch-italienischen Grenzgängerkontext besprechen möchten. Die Sitzungen sind informativ und orientieren sich an den unten aufgeführten Bereichen.',
 'Die Hauptbereiche umfassen: italienische Steuererklärung für Schweizer Einkommen, Wahl des Steuerregimes (alte vs. neue Grenzgänger), Berechnung und Anwendung des Freibetrags von €10.000, Optimierung der Steuergutschriften für im Ausland gezahlte Steuern (Art. 165 TUIR), AHV/BVG/Säule-3a-Vorsorgeplanung.',
 'Jede Beratung beginnt mit einer Analyse der individuellen Situation — Familienstand, Entfernung zur Grenze, Beschäftigungsjahre in der Schweiz, Bruttoeinkommen — um das Gespräch über den konkreten Fall zu strukturieren.',
 ],
 fr: [
 'Le service de consultation fiscale s\'adresse aux travailleurs frontaliers qui souhaitent discuter de fiscalité, prévoyance et sujets fiscaux dans le contexte transfrontalier Suisse-Italie. Les sessions sont informatives et suivent les domaines indiqués ci-dessous.',
 'Les domaines principaux incluent : déclaration de revenus italienne pour les revenus suisses, choix du régime fiscal (anciens vs nouveaux frontaliers), calcul et application de la franchise de 10 000 €, optimisation des crédits d\'impôt pour impôts payés à l\'étranger (Art. 165 TUIR), planification AVS/LPP/3e pilier.',
 'Chaque consultation part de l\'analyse de la situation individuelle — état civil, distance de la frontière, années d\'emploi en Suisse, revenu brut — pour structurer l\'échange autour du cas présenté.',
 ],
 },

 // ───── Privacy ─────────────────────────────────────────────
 '/privacy': {
 en: [
 'Frontaliere Ticino processes user personal data in compliance with the General Data Protection Regulation (GDPR, EU Regulation 2016/679) and the Swiss Federal Act on Data Protection (nFADP 2023). The platform does not require mandatory registration: all calculators and comparators can be used without providing personal data.',
 'Data collected (email addresses for job alerts, browsing data via Google Analytics 4) is used exclusively for operating the services requested by the user and for aggregate analysis of platform usage. Data is never shared with third parties for marketing purposes.',
 'Tax and pension simulations run entirely in the user\'s browser: the data entered into calculators (salary, marital status, number of children) is never transmitted to servers. This architecture ensures maximum confidentiality of personal financial information.',
 ],
 de: [
 'Frontaliere Ticino verarbeitet personenbezogene Daten der Nutzer in Übereinstimmung mit der Datenschutz-Grundverordnung (DSGVO, EU-Verordnung 2016/679) und dem Schweizer Bundesgesetz über den Datenschutz (nDSG 2023). Die Plattform erfordert keine obligatorische Registrierung: Alle Rechner und Vergleicher können ohne Angabe persönlicher Daten genutzt werden.',
 'Erhobene Daten (E-Mail-Adressen für Jobbenachrichtigungen, Browsing-Daten über Google Analytics 4) werden ausschließlich für den Betrieb der vom Nutzer angeforderten Dienste und für die aggregierte Analyse der Plattformnutzung verwendet. Daten werden niemals für Marketingzwecke an Dritte weitergegeben.',
 'Steuer- und Vorsorgesimulationen laufen vollständig im Browser des Nutzers: Die in die Rechner eingegebenen Daten (Gehalt, Familienstand, Kinderzahl) werden niemals an Server übertragen. Diese Architektur gewährleistet maximale Vertraulichkeit persönlicher Finanzinformationen.',
 ],
 fr: [
 'Frontaliere Ticino traite les données personnelles des utilisateurs conformément au Règlement Général sur la Protection des Données (RGPD, Règlement UE 2016/679) et à la Loi fédérale suisse sur la protection des données (nLPD 2023). La plateforme ne requiert aucune inscription obligatoire : tous les calculateurs et comparateurs sont utilisables sans fournir de données personnelles.',
 'Les données éventuellement collectées (adresse e-mail pour les alertes emploi, données de navigation via Google Analytics 4) sont utilisées exclusivement pour le fonctionnement des services demandés par l\'utilisateur et pour l\'analyse agrégée de l\'utilisation de la plateforme. Aucune donnée n\'est cédée à des tiers à des fins marketing.',
 'Les simulations fiscales et de prévoyance s\'exécutent entièrement dans le navigateur de l\'utilisateur : les données saisies dans les calculateurs (salaire, état civil, nombre d\'enfants) ne sont jamais transmises aux serveurs. Cette architecture garantit la confidentialité maximale des informations financières personnelles.',
 ],
 },

 // ───── API Status ─────────────────────────────────────────────
 '/stato-api': {
 en: [
 'This page shows the real-time operational status of all external services used by the Frontaliere Ticino platform: CHF/EUR exchange rate (TwelveData API), border crossing traffic (Google Maps API), reCAPTCHA for form protection, and Firebase for storage and configurations.',
 'The platform is designed to work even when one or more external services are temporarily unavailable: exchange rates have a local cache with fallback to the most recent data, border pages keep showing the latest reading with its time, and calculators run entirely in the browser without depending on remote servers.',
 'The history of outages and average availability of each service are visible on this page, along with average API latency and data update frequency.',
 ],
 de: [
 'Diese Seite zeigt den Echtzeit-Betriebsstatus aller von der Plattform Frontaliere Ticino genutzten externen Dienste: CHF/EUR-Wechselkurs (TwelveData API), Grenzverkehr (Google Maps API), reCAPTCHA für Formularschutz und Firebase für Speicherung und Konfigurationen.',
 'Die Plattform ist so konzipiert, dass sie auch bei vorübergehender Nichtverfügbarkeit eines oder mehrerer externer Dienste funktioniert: Wechselkurse haben einen lokalen Cache mit Fallback auf die neuesten Daten, und die Rechner laufen vollständig im Browser ohne Abhängigkeit von Remote-Servern.',
 'Die Historie der Ausfälle und die durchschnittliche Verfügbarkeit jedes Dienstes sind auf dieser Seite sichtbar, zusammen mit der durchschnittlichen API-Latenz und der Datenaktualisierungsfrequenz.',
 ],
 fr: [
 'Cette page affiche l\'état opérationnel en temps réel de tous les services externes utilisés par la plateforme Frontaliere Ticino : taux de change CHF/EUR (TwelveData API), trafic aux postes frontière (Google Maps API), reCAPTCHA pour la protection des formulaires et Firebase pour le stockage et les configurations.',
 'La plateforme est conçue pour fonctionner même lorsqu\'un ou plusieurs services externes sont temporairement indisponibles : les taux de change disposent d\'un cache local avec repli sur les données les plus récentes, et les calculateurs fonctionnent entièrement dans le navigateur sans dépendre de serveurs distants.',
 'L\'historique des interruptions et la disponibilité moyenne de chaque service sont visibles sur cette page, ainsi que la latence moyenne des API et la fréquence de mise à jour des données.',
 ],
 },

 // ───── Blog index ─────────────────────────────────────────────
 // The visible "browse all articles" anchor closes the BFS path from
 // the recent-articles index to the full A-Z archive (/tutti/, /all/,
 // /alle/, /tous/). Without it, Semrush flags every article only
 // reachable via /tutti/page-N/ as an orphan in sitemap.
 '/articoli-frontaliere': {
 en: [
 '<strong>Cross-Border Articles</strong> is the editorial hub of Frontaliere Ticino with over 700 in-depth articles for cross-border workers between Italy and Switzerland. Content covers taxation (2020 Agreement, IRPEF, withholding tax), pensions (AVS, LPP, pillar 3a), practical guides (permits, banking, customs), and legislative updates.',
 'The articles section is built as an editorial hub: each piece dives deep into an operational topic and links to tools or guides so readers can move quickly from news to numerical simulation. Topics range from the taxation rules of the 2020 Agreement to practical guides on opening a Swiss bank account.',
 'Main categories: Tax (cross-border taxation, withholding tax, IRPEF), Practical (permits, customs, transport, banking), News (Swiss and Italian legislative updates), Pension (AVS, LPP, pillar 3a). Articles are updated whenever significant regulatory changes occur.',
 'The article library covers a broad range of categories tailored to cross-border worker needs: fiscal deep-dives on the 2020 Agreement and withholding tax tables, practical guides for opening Swiss bank accounts and transferring vehicles, pension planning articles comparing AVS projections with Italian INPS, job market analyses for Ticino\'s key sectors, and lifestyle content on housing, schools, and healthcare. A search and category filter system helps readers find relevant content quickly.',
 'Every article follows a rigorous editorial approach: content is verified against official sources including Swiss Federal Council publications, Canton Ticino tax authority (Divisione delle contribuzioni) circulars, Italian Agenzia delle Entrate guidelines, and bilateral agreement texts. Articles referencing 2026 regulations are reviewed and updated whenever new implementing provisions are published, ensuring readers always access current and actionable information rather than outdated guidance.',
 '<p class="s-_TvFy0"><a class="s-277ZFO" href="/en/cross-border-articles/all/">Browse all articles →</a></p>',
 ],
 de: [
 '<strong>Grenzgänger-Artikel</strong> ist der redaktionelle Hub von Frontaliere Ticino mit über 700 Vertiefungsartikeln für Grenzgänger zwischen Italien und der Schweiz. Die Inhalte decken Besteuerung (Abkommen von 2020, IRPEF, Quellensteuer), Vorsorge (AHV, BVG, Säule 3a), praktische Leitfäden (Bewilligungen, Bank, Zoll) und Gesetzesänderungen ab.',
 'Die Artikelsektion ist als redaktioneller Hub aufgebaut: Jeder Beitrag vertieft ein operatives Thema und verlinkt auf Tools oder Leitfäden, sodass Leser schnell von der Nachricht zur numerischen Simulation gelangen.',
 'Hauptkategorien: Steuer (Grenzgängerbesteuerung, Quellensteuer, IRPEF), Praktisch (Bewilligungen, Zoll, Transport, Bank), Neuigkeiten (Schweizer und italienische Gesetzesänderungen), Vorsorge (AHV, BVG, Säule 3a). Artikel werden bei jeder bedeutenden Rechtsänderung aktualisiert.',
 'Die Artikelbibliothek deckt ein breites Spektrum an Kategorien ab, die auf Grenzgänger-Bedürfnisse zugeschnitten sind: steuerliche Vertiefungen zum Abkommen von 2020 und den Quellensteuertabellen, praktische Leitfäden zur Eröffnung von Schweizer Bankkonten und zum Fahrzeugtransfer, Vorsorge-Artikel mit Vergleichen der AHV-Projektionen und der italienischen INPS, Arbeitsmarktanalysen für die Tessiner Schlüsselbranchen sowie Lifestyle-Inhalte zu Wohnen, Schulen und Gesundheitsversorgung.',
 'Jeder Artikel folgt einem rigorosen redaktionellen Ansatz: Die Inhalte werden anhand offizieller Quellen verifiziert — darunter Publikationen des Schweizer Bundesrats, Rundschreiben der Tessiner Steuerverwaltung (Divisione delle contribuzioni), Leitlinien der italienischen Agenzia delle Entrate und Abkommenstexte. Artikel mit Bezug auf 2026er-Regelungen werden bei jeder neuen Durchführungsbestimmung überprüft und aktualisiert, um stets aktuelle und umsetzbare Informationen zu gewährleisten.',
 '<p class="s-_TvFy0"><a class="s-277ZFO" href="/de/grenzgaenger-artikel/alle/">Alle Artikel ansehen →</a></p>',
 ],
 fr: [
 '<strong>Articles Frontalier</strong> est le hub éditorial de Frontaliere Ticino avec plus de 700 articles approfondis pour les travailleurs frontaliers entre l\'Italie et la Suisse. Les contenus couvrent la fiscalité (Accord de 2020, IRPEF, impôt à la source), la prévoyance (AVS, LPP, 3e pilier), des guides pratiques (permis, banque, douane) et les mises à jour législatives.',
 'La section articles est conçue comme un hub éditorial : chaque contenu approfondit un thème opérationnel et renvoie aux outils ou guides pour passer rapidement de l\'information à la simulation chiffrée.',
 'Catégories principales : Fiscal (fiscalité frontalière, impôt à la source, IRPEF), Pratique (permis, douane, transport, banque), Actualités (mises à jour législatives suisses et italiennes), Prévoyance (AVS, LPP, 3e pilier). Les articles sont mis à jour à chaque modification réglementaire significative.',
 'La bibliothèque d\'articles couvre un large éventail de catégories adaptées aux besoins des frontaliers : analyses fiscales approfondies de l\'Accord de 2020 et des barèmes d\'imposition à la source, guides pratiques pour l\'ouverture de comptes bancaires suisses et le transfert de véhicules, articles de planification retraite comparant les projections AVS avec l\'INPS italienne, analyses du marché de l\'emploi pour les secteurs clés du Tessin, et contenus lifestyle sur le logement, les écoles et la santé.',
 'Chaque article suit une approche éditoriale rigoureuse : les contenus sont vérifiés auprès de sources officielles incluant les publications du Conseil fédéral suisse, les circulaires de l\'administration fiscale tessinoise (Divisione delle contribuzioni), les directives de l\'Agenzia delle Entrate italienne et les textes des accords bilatéraux. Les articles référençant les réglementations 2026 sont révisés et mis à jour à chaque nouvelle disposition d\'application, garantissant des informations toujours actuelles et exploitables.',
 '<p class="s-_TvFy0"><a class="s-277ZFO" href="/fr/articles-frontalier/tous/">Voir tous les articles →</a></p>',
 ],
 },

 // ─────────────────────────────────────────────────────────────
 // Workstream C — New SEO landing pages (SemRush growth plan)
 // ─────────────────────────────────────────────────────────────
 '/guida-frontaliere/tassa-salute-frontalieri': {
 it: [
 "<h2 class=\"s-FoMhWG\">Chi paga, quanto e da quando</h2>",
 "<ul class=\"list-disc pl-6 space-y-2\"><li><strong>Chi paga:</strong> chi lavora in Svizzera e usa il servizio sanitario italiano, cioè i vecchi frontalieri che lo hanno scelto e chi soggiorna in Svizzera ma risiede in Italia, più chi opta per l'imposta sostitutiva. Chi ha iniziato dopo il 17 luglio 2023 e rientra ogni giorno non paga.</li><li><strong>Quanto:</strong> la legge in vigore nel 2026 indica il 3–6% del salario netto svizzero, da 30 a 200 euro al mese. La manovra 2027, approvata dalla Camera il 22 dicembre 2026, prevede al suo posto un importo fisso da 30 a 150 euro al mese, scelto dalla Regione.</li><li><strong>Da quando:</strong> al 21 dicembre 2026 nessuna Regione lo aveva ancora attuato, secondo la Camera dei deputati. Si versa solo quando la propria Regione pubblica il provvedimento con importo, scadenza e modalità di pagamento.</li></ul>",
 "<h2 class=\"s-FoMhWG\">Normativa e soggetti</h2>",
 "<p>Il contributo al SSN è previsto dalla legge italiana 213/2023, articolo 1, commi 237–239, e dal decreto 14 novembre 2025. Riguarda le categorie previste dalla legge, compresi i vecchi frontalieri dell'articolo 9 che hanno esercitato l'opzione per l'assistenza italiana, e i familiari a carico. Non è un'imposta svizzera sui soli nuovi frontalieri.</p>",
 "<h2 class=\"s-FoMhWG\">Importi e attuazione regionale</h2>",
 "<p>Al 24 dicembre 2026 il contributo sanitario introdotto dal 2024 non risulta ancora attuato dalle Regioni, secondo un dossier della Camera dei deputati del 21 dicembre. Il 18 dicembre la Regione Lombardia ha comunicato che il Ministero dell'Economia esclude l'applicazione retroattiva. Oggi la legge indica il 3–6% del salario netto svizzero, con limiti di 30–200 euro al mese. La manovra 2027, approvata dalla Camera il 22 dicembre e non ancora legge, prevede un importo fisso deciso dalla Regione tra 30 e 150 euro al mese e, per i familiari a carico, fino a 50 euro al mese. Riguarda i vecchi frontalieri che hanno scelto il servizio sanitario italiano, chi risiede in Italia, lavora e soggiorna in Svizzera e usa il servizio sanitario italiano, e chi sceglie l'imposta sostitutiva italiana pari al 25% di quella svizzera (possibile solo nei comuni elencati dalla legge, a chi ha lavorato nei Cantoni Grigioni, Ticino o Vallese tra il 31 dicembre 2018 e il 17 luglio 2023). Non pagano i nuovi frontalieri che rientrano ogni giorno, cioè chi ha iniziato dopo il 17 luglio 2023, né i vecchi frontalieri che non hanno fatto nessuna di queste scelte.</p>",
 "<p>Quando una Regione o Provincia autonoma attua il contributo, è il suo provvedimento a fissare quota annuale, scadenza e modalità di versamento: il 6% non si applica in automatico. In caso di omesso pagamento o comunicazione i limiti di legge possono raddoppiare.</p>",
 "<h2 class=\"s-FoMhWG\">Imposta sostitutiva: la legge in vigore</h2>",
 "<p>Chi abita in uno dei comuni elencati dalla legge può scegliere un'imposta sostitutiva italiana pari al 25% di quella svizzera se al 17 luglio 2023 lavorava, o tra il 31 dicembre 2018 e quella data aveva lavorato, nei Cantoni Grigioni, Ticino o Vallese; per i comuni delle province di Brescia e Sondrio contano solo Ticino e Vallese. Chi la sceglie deve comunque il contributo e può detrarne il 20% dall'imposta sostitutiva (<a href=\"https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2026-06-19;117~art221\" rel=\"noopener\">articolo 221 del testo unico delle imposte sui redditi</a>).</p>",
 "<h2 class=\"s-FoMhWG\">Bilancio 2027: cosa cambierebbe</h2>",
 "<p>Il 22 dicembre 2026 la Camera ha approvato il disegno di legge di bilancio 2027, che non è ancora legge ed è passato al Senato (atto S. 2132). Il dossier parlamentare descrive una proposta che dal 2027 sostituirebbe la percentuale sul salario con limiti fissi, entro cui la Regione deciderebbe l'importo. Il testo approvato dalla Camera prevede anche una sanzione pari al 100% della quota non versata e, dal 2027, apre l'imposta sostitutiva anche ai residenti di alcuni comuni delle province di Como e Varese che hanno lavorato nei Grigioni (<a href=\"https://documenti.camera.it/leg19/dossier/Pdf/ID0016fvol2.pdf\">dossier, volume II, pagg. 156–160</a>). <a href=\"https://www.camera.it/leg19/126?idDocumento=3174-bis&amp;leg=19\">Iter del disegno di legge</a> · <a href=\"https://documenti.camera.it/leg19/dossier/testi/ID0016d.htm\">Dossier della Camera</a> · <a href=\"https://documenti.camera.it/leg19/resoconti/assemblea/html/sed0766/stenografico.htm\">Voto finale del 22 dicembre</a>.</p>",
 "<h2 class=\"s-FoMhWG\">Stato in Lombardia e Piemonte</h2>",
 "<p><strong>Lombardia:</strong> La Regione ha annunciato la scelta del minimo del 3%, ma l’annuncio non determina l’importo individuale. Il <a href=\"https://www.lombardianotizie.online/medici-svizzera-stipendio/\" rel=\"noopener\">23 aprile 2026</a> indicava l'obiettivo di partire entro settembre; il <a href=\"https://www.lombardianotizie.online/frontalieri-ristorni-ticino/\" rel=\"noopener\">1° luglio 2026</a> ha confermato il 3%, senza una data di avvio. Non abbiamo trovato un atto regionale pubblicato con scadenza e modalità di versamento. Una cronaca di <a href=\"https://www.ossolanews.it/2026/08/08/leggi-notizia/argomenti/politica-27/articolo/ad-oggi-in-piemonte-lapplicazione-della-tassa-della-salute-non-e-prevista.html\" rel=\"noopener\">Ossolanews dell'8 agosto 2026</a> scrive invece che la Lombardia «ha regolarmente applicato» il contributo ai frontalieri; il dossier della Camera del 21 dicembre 2026 dice che finora le Regioni non l'hanno attuato. Il <a href=\"https://www.lombardianotizie.online/ristorni-frontalieri-lombardia-ticino/\" rel=\"noopener\">18 dicembre 2026</a> ha firmato con il Canton Ticino una lettera d'intenti che istituisce un tavolo tecnico sulle questioni aperte dell'Accordo, con l'obiettivo di un'intesa entro aprile 2027. Lo stesso giorno il Consiglio di Stato ticinese ha comunicato che verserà i 50,2 milioni di franchi di ristorni 2025 che aveva sospeso in via cautelativa (<a href=\"https://www.rsi.ch/s/4327111\" rel=\"noopener\">RSI, 18 dicembre 2026</a>).</p>",
 "<p><strong>Piemonte:</strong> per applicare il contributo occorre l’atto regionale dell’anno con importo, scadenza e istruzioni. L'<a href=\"https://www.cr.piemonte.it/mzodgfo/legislatura/12/atto/260/documento/10179/scarica\" rel=\"noopener\">ordine del giorno n. 260</a>, presentato in Consiglio regionale il 9 giugno 2025, afferma che il Piemonte non lo aveva ancora applicato e chiede alla Giunta di confermare la non applicazione: è un atto di consiglieri, non una decisione della Giunta. Il 7 agosto 2026 l'assessore regionale alla Sanità ha dichiarato che «ad oggi l'applicazione della tassa della salute non è prevista» (<a href=\"https://www.ossolanews.it/2026/08/08/leggi-notizia/argomenti/politica-27/articolo/ad-oggi-in-piemonte-lapplicazione-della-tassa-della-salute-non-e-prevista.html\" rel=\"noopener\">Ossolanews</a>).</p>",
 "<h2 class=\"s-FoMhWG\">Articoli su questo tema</h2>",
 "<ul><li><a href=\"/articoli-frontaliere/tassa-salute-aumentano-tensioni-ticino/\">Tensioni tra Italia e Ticino sulla tassa salute</a></li><li><a href=\"/articoli-frontaliere/frontalieri-tassa-salute-lombardia/\">La Lombardia annuncia il contributo entro settembre</a></li><li><a href=\"/articoli-frontaliere/tassa-salute-frontalieri-lombardia-minacce-ticino/\">Lo scontro tra Lombardia e Ticino</a></li><li><a href=\"/articoli-frontaliere/tassa-salute-frontalieri-sertori-2026/\">Il contributo e gli stipendi sanitari</a></li></ul>",
 "<h2 class=\"s-FoMhWG\">Vecchi frontalieri e diritto di opzione</h2>",
 "<p>I vecchi frontalieri non sono esclusi in blocco: pagano se hanno scelto il servizio sanitario italiano, perché la legge richiama i frontalieri dell'articolo 9, paragrafo 1, che hanno esercitato il diritto d'opzione per il SSN. Pagano anche se scelgono l'imposta sostitutiva. Chi non ha fatto né l'una né l'altra scelta non è tra chi deve il contributo; il solo permesso G o la data di assunzione non bastano a stabilirlo.</p>",
 "<h2 class=\"s-FoMhWG\">Versamento del contributo</h2>",
 "<p>Il decreto 14 novembre 2025 prevede un versamento annuale degli interessati direttamente alla Regione o alla Provincia autonoma di Bolzano tramite gli strumenti di pagamento dell'articolo 5 del Codice dell'amministrazione digitale. Non prevede una trattenuta del datore svizzero o un trasferimento tramite la Confederazione.</p>",
 "<h2 class=\"s-FoMhWG\">Documentazione fiscale</h2>",
 "<p>Non va inserito automaticamente nel credito per le imposte pagate in Svizzera: si tratta di un contributo al servizio sanitario italiano. Prima di indicarlo in dichiarazione verifica le istruzioni fiscali applicabili al tuo caso con il CAF o un professionista, conservando ricevute e avviso dell'ente competente.</p>",
 "<h2 class=\"s-FoMhWG\">Contributo SSN e LAMal</h2>",
 "<p>No. La LAMal riguarda l'assicurazione malattie svizzera; il contributo sanitario italiano dipende dalle categorie e dalle condizioni stabilite dalla legge. I nuovi frontalieri che rientrano ogni giorno non sono tra chi deve il contributo.</p>",
 "<p><a href=\"https://www.gazzettaufficiale.it/eli/id/2025/12/18/25A06706/sg\">Fonte normativa: decreto 14 novembre 2025</a></p>",
 ],
 en: [
 "<h2 class=\"s-FoMhWG\">Who pays, how much and from when</h2>",
 "<ul class=\"list-disc pl-6 space-y-2\"><li><strong>Who pays:</strong> people who work in Switzerland and use the Italian health service, meaning old cross-border workers who chose it and residents of Italy who stay in Switzerland, plus those who opt for the substitute tax. Those who started after 17 July 2023 and return home every day do not pay.</li><li><strong>How much:</strong> the law in force in 2026 sets 3–6% of net Swiss salary, from €30 to €200 a month. The 2027 budget, passed by the Chamber of Deputies on 22 December 2026, provides instead for a fixed amount of €30 to €150 a month, chosen by the region.</li><li><strong>From when:</strong> as of 21 December 2026 no region had implemented it yet, according to the Chamber of Deputies. You pay only once your region publishes the measure setting the amount, deadline and payment method.</li></ul>",
 "<h2 class=\"s-FoMhWG\">Legal framework and scope</h2>",
 "<p>The Italian SSN contribution is established by Law 213/2023, Article 1(237–239), and the decree of 14 November 2025. It covers the statutory categories, including existing cross-border workers under Article 9 who opted for Italian healthcare, and dependent family members. It is not a Swiss tax limited to new workers.</p>",
 "<h2 class=\"s-FoMhWG\">Amounts and regional implementation</h2>",
 "<p>As of 24 December 2026, the Italian regions had not yet implemented the health contribution introduced in 2024, according to a Chamber of Deputies briefing of 21 December. On 18 December the Lombardy Region reported that the Italian Finance Ministry rules out applying it retroactively. The law currently sets it at 3–6% of net Swiss salary, within EUR 30–200 a month. The 2027 budget, passed by the Chamber on 22 December and not yet law, provides for a fixed amount set by the region of between €30 and €150 a month and, for dependent family members, up to €50 a month. It concerns old cross-border workers who chose the Italian health service, residents of Italy who work and stay in Switzerland and use the Italian health service, and those who opt for the Italian substitute tax equal to 25% of the Swiss tax (only available in the municipalities listed by law, to people who worked in the cantons of Graubünden, Ticino or Valais between 31 December 2018 and 17 July 2023). New cross-border workers who return home every day, meaning those who started after 17 July 2023, do not pay, nor do old cross-border workers who made neither of these choices.</p>",
 "<p>When a region or autonomous province implements the contribution, its own measure sets the annual amount, deadline and payment method: 6% does not apply automatically. If payment or reporting is omitted, the statutory limits may double.</p>",
 "<h2 class=\"s-FoMhWG\">Substitute tax: the law in force</h2>",
 "<p>Residents of the municipalities listed by law may opt for an Italian substitute tax equal to 25% of the Swiss tax if on 17 July 2023 they were working, or between 31 December 2018 and that date had worked, in the cantons of Graubünden, Ticino or Valais; for municipalities in the provinces of Brescia and Sondrio only Ticino and Valais count. Those who opt still owe the contribution and can deduct 20% of it from the substitute tax (<a href=\"https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2026-06-19;117~art221\" rel=\"noopener\">Article 221 of the Italian income tax code, in Italian</a>).</p>",
 "<h2 class=\"s-FoMhWG\">2027 budget: what would change</h2>",
 "<p>On 22 December 2026 the Chamber of Deputies passed the 2027 budget bill, which is not yet law and has gone to the Senate (bill S. 2132). The parliamentary briefing describes a proposal to replace the salary percentage from 2027 with fixed limits within which the region would set the amount. The text passed by the Chamber also provides for a fine of 100% of the unpaid amount and, from 2027, opens the substitute tax to residents of certain municipalities in the provinces of Como and Varese who worked in Graubünden (<a href=\"https://documenti.camera.it/leg19/dossier/Pdf/ID0016fvol2.pdf\">briefing, volume II, pages 156–160, in Italian</a>). <a href=\"https://www.camera.it/leg19/126?idDocumento=3174-bis&amp;leg=19\">Track the budget bill</a> · <a href=\"https://documenti.camera.it/leg19/dossier/testi/ID0016d.htm\">Chamber of Deputies briefing</a> · <a href=\"https://documenti.camera.it/leg19/resoconti/assemblea/html/sed0766/stenografico.htm\">Final vote of 22 December</a>.</p>",
 "<h2 class=\"s-FoMhWG\">Status in Lombardy and Piedmont</h2>",
 "<p><strong>Lombardy:</strong> The region announced its intention to apply the 3% minimum. The announcement does not establish what any individual owes. On <a href=\"https://www.lombardianotizie.online/medici-svizzera-stipendio/\" rel=\"noopener\">23 April 2026</a> it set the goal of starting by September; on <a href=\"https://www.lombardianotizie.online/frontalieri-ristorni-ticino/\" rel=\"noopener\">1 July 2026</a> it confirmed the 3%, without a start date. We found no published regional measure with a deadline and payment method. A news report by <a href=\"https://www.ossolanews.it/2026/08/08/leggi-notizia/argomenti/politica-27/articolo/ad-oggi-in-piemonte-lapplicazione-della-tassa-della-salute-non-e-prevista.html\" rel=\"noopener\">Ossolanews of 8 August 2026</a>, on the other hand, says Lombardy “has regularly applied” the contribution to cross-border workers; the Chamber of Deputies briefing of 21 December 2026 says the regions have not implemented it so far. On <a href=\"https://www.lombardianotizie.online/ristorni-frontalieri-lombardia-ticino/\" rel=\"noopener\">18 December 2026</a> it signed a letter of intent with Canton Ticino setting up a technical panel on the open questions of the Agreement, aiming for a deal by April 2027. The same day the Ticino government announced that it will pay the CHF 50.2 million of 2025 tax compensation to Italian municipalities that it had withheld as a precaution (<a href=\"https://www.rsi.ch/s/4327111\" rel=\"noopener\">RSI, 18 December 2026, in Italian</a>).</p>",
 "<p><strong>Piedmont:</strong> applying the contribution requires the regional measure for the relevant year, with the amount, deadline and instructions. <a href=\"https://www.cr.piemonte.it/mzodgfo/legislatura/12/atto/260/documento/10179/scarica\" rel=\"noopener\">Agenda item no. 260</a>, tabled in the Regional Council on 9 June 2025, states that Piedmont had not yet applied it and asks the regional government to confirm this: it is an act by councillors, not a decision of the regional government. On 7 August 2026 the regional health councillor said that applying the health levy is not currently planned (<a href=\"https://www.ossolanews.it/2026/08/08/leggi-notizia/argomenti/politica-27/articolo/ad-oggi-in-piemonte-lapplicazione-della-tassa-della-salute-non-e-prevista.html\" rel=\"noopener\">Ossolanews, in Italian</a>).</p>",
 "<h2 class=\"s-FoMhWG\">Articles on this topic (in Italian)</h2>",
 "<ul><li><a href=\"/articoli-frontaliere/tassa-salute-aumentano-tensioni-ticino/\">Tensioni tra Italia e Ticino sulla tassa salute</a></li><li><a href=\"/articoli-frontaliere/frontalieri-tassa-salute-lombardia/\">La Lombardia annuncia il contributo entro settembre</a></li><li><a href=\"/articoli-frontaliere/tassa-salute-frontalieri-lombardia-minacce-ticino/\">Lo scontro tra Lombardia e Ticino</a></li><li><a href=\"/articoli-frontaliere/tassa-salute-frontalieri-sertori-2026/\">Il contributo e gli stipendi sanitari</a></li></ul>",
 "<h2 class=\"s-FoMhWG\">Existing workers and right of option</h2>",
 "<p>Old cross-border workers are not excluded as a group: they pay if they chose Italian healthcare, because the law refers to Article 9(1) cross-border workers who exercised the option for the SSN. They also pay if they opt for the substitute tax. Those who did neither are not among the persons liable; a G permit or hiring date alone does not settle the question.</p>",
 "<h2 class=\"s-FoMhWG\">Paying the contribution</h2>",
 "<p>The decree of 14 November 2025 provides for annual payments by the persons concerned directly to the region or Autonomous Province of Bolzano through the payment channels under Article 5 of Italy's Digital Administration Code. It does not provide for Swiss payroll withholding or transfers via the Swiss Confederation.</p>",
 "<h2 class=\"s-FoMhWG\">Tax documentation</h2>",
 "<p>Do not automatically claim it as a credit for Swiss taxes: this contribution funds Italian healthcare. Check the tax instructions applicable to your circumstances with a tax adviser and retain the payment receipt and the competent authority's notice.</p>",
 "<h2 class=\"s-FoMhWG\">SSN contribution and LAMal</h2>",
 "<p>No. LAMal concerns Swiss health insurance; the Italian contribution depends on statutory categories and conditions. New cross-border workers who return home every day are not among those liable for the contribution.</p>",
 "<p><a href=\"https://www.gazzettaufficiale.it/eli/id/2025/12/18/25A06706/sg\">Legal source: decree of 14 November 2025</a></p>",
 ],
 de: [
 "<h2 class=\"s-FoMhWG\">Wer zahlt, wie viel und ab wann</h2>",
 "<ul class=\"list-disc pl-6 space-y-2\"><li><strong>Wer zahlt:</strong> Personen, die in der Schweiz arbeiten und den italienischen Gesundheitsdienst nutzen, also alte Grenzgänger, die ihn gewählt haben, und in Italien Ansässige, die sich in der Schweiz aufhalten, sowie alle, die sich für die Ersatzsteuer entscheiden. Wer nach dem 17. Juli 2023 angefangen hat und täglich zurückkehrt, zahlt nicht.</li><li><strong>Wie viel:</strong> Das 2026 geltende Gesetz sieht 3–6 % des Schweizer Nettolohns vor, 30 bis 200 Euro im Monat. Der Haushalt 2027, von der Abgeordnetenkammer am 22. Dezember 2026 verabschiedet, sieht stattdessen einen festen Betrag von 30 bis 150 Euro im Monat vor, den die Region festlegt.</li><li><strong>Ab wann:</strong> Am 21. Dezember 2026 hatte laut der Abgeordnetenkammer noch keine Region den Beitrag umgesetzt. Sie zahlen erst, wenn Ihre Region Betrag, Frist und Zahlungsweise veröffentlicht.</li></ul>",
 "<h2 class=\"s-FoMhWG\">Rechtsgrundlage und Personengruppen</h2>",
 "<p>Der italienische SSN-Beitrag beruht auf Gesetz 213/2023, Artikel 1 Absätze 237–239, und dem Dekret vom 14. November 2025. Er betrifft die gesetzlich erfassten Gruppen, darunter bisherige Grenzgänger nach Artikel 9 mit Wahl der italienischen Gesundheitsversorgung sowie unterhaltsberechtigte Familienangehörige. Er ist keine Schweizer Steuer nur für neue Grenzgänger.</p>",
 "<h2 class=\"s-FoMhWG\">Beträge und regionale Umsetzung</h2>",
 "<p>Stand 24. Dezember 2026 haben die italienischen Regionen den 2024 eingeführten Gesundheitsbeitrag laut einem Dossier der Abgeordnetenkammer vom 21. Dezember noch nicht umgesetzt. Am 18. Dezember teilte die Region Lombardei mit, dass das italienische Wirtschaftsministerium eine rückwirkende Anwendung ausschliesst. Das Gesetz sieht derzeit 3–6% des Schweizer Nettolohns vor, in den Grenzen von 30–200 Euro pro Monat. Das Haushaltsgesetz 2027, das die Abgeordnetenkammer am 22. Dezember angenommen hat und das noch nicht in Kraft ist, sieht einen von der Region festgelegten Fixbetrag zwischen 30 und 150 Euro pro Monat vor, für unterhaltsberechtigte Angehörige bis zu 50 Euro pro Monat. Betroffen sind alte Grenzgänger, die sich für den italienischen Gesundheitsdienst entschieden haben, Personen mit Wohnsitz in Italien, die in der Schweiz arbeiten und sich dort aufhalten und den italienischen Gesundheitsdienst nutzen, sowie Personen, die die italienische Ersatzsteuer in Höhe von 25 % der Schweizer Steuer wählen (nur in den gesetzlich aufgeführten Gemeinden möglich und nur, wenn sie zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 in den Kantonen Graubünden, Tessin oder Wallis gearbeitet haben). Neue Grenzgänger, die täglich zurückkehren, also mit Arbeitsbeginn nach dem 17. Juli 2023, zahlen nicht, ebenso wenig alte Grenzgänger, die keine dieser Wahlen getroffen haben.</p>",
 "<p>Setzt eine Region oder autonome Provinz den Beitrag um, legt ihr eigener Beschluss Jahresbetrag, Frist und Zahlungsweg fest: 6% gelten nicht automatisch. Bei unterlassener Zahlung oder Meldung können sich die gesetzlichen Grenzen verdoppeln.</p>",
 "<h2 class=\"s-FoMhWG\">Ersatzsteuer: das geltende Recht</h2>",
 "<p>Wer in einer der gesetzlich aufgeführten Gemeinden wohnt, kann eine italienische Ersatzsteuer in Höhe von 25 % der Schweizer Steuer wählen, wenn er am 17. Juli 2023 in den Kantonen Graubünden, Tessin oder Wallis arbeitete oder zwischen dem 31. Dezember 2018 und diesem Tag dort gearbeitet hatte; für Gemeinden der Provinzen Brescia und Sondrio zählen nur Tessin und Wallis. Wer sie wählt, schuldet den Beitrag trotzdem und kann 20 % davon von der Ersatzsteuer abziehen (<a href=\"https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2026-06-19;117~art221\" rel=\"noopener\">Artikel 221 des italienischen Einkommensteuergesetzes, italienisch</a>).</p>",
 "<h2 class=\"s-FoMhWG\">Haushalt 2027: was sich ändern würde</h2>",
 "<p>Am 22. Dezember 2026 hat die Abgeordnetenkammer den Haushaltsentwurf 2027 angenommen; er ist noch nicht in Kraft und liegt nun beim Senat (Vorlage S. 2132). Nach einem Vorschlag des Haushaltsentwurfs 2027 würden feste Grenzen den Lohnprozentsatz ablösen, innerhalb deren die Region den Betrag festlegt. Der von der Kammer angenommene Text sieht zudem eine Busse von 100 % des nicht bezahlten Betrags vor und öffnet die Ersatzsteuer ab 2027 auch für Einwohner bestimmter Gemeinden der Provinzen Como und Varese, die in Graubünden gearbeitet haben (<a href=\"https://documenti.camera.it/leg19/dossier/Pdf/ID0016fvol2.pdf\">Dossier, Band II, S. 156–160, italienisch</a>). <a href=\"https://www.camera.it/leg19/126?idDocumento=3174-bis&amp;leg=19\">Stand des Gesetzgebungsverfahrens</a> · <a href=\"https://documenti.camera.it/leg19/dossier/testi/ID0016d.htm\">Dossier der Abgeordnetenkammer</a> · <a href=\"https://documenti.camera.it/leg19/resoconti/assemblea/html/sed0766/stenografico.htm\">Schlussabstimmung vom 22. Dezember</a>.</p>",
 "<h2 class=\"s-FoMhWG\">Stand in der Lombardei und im Piemont</h2>",
 "<p><strong>Lombardei:</strong> Die Region hat den Mindestsatz von 3% angekündigt. Die Ankündigung legt keinen individuellen Zahlbetrag fest. Am <a href=\"https://www.lombardianotizie.online/medici-svizzera-stipendio/\" rel=\"noopener\">23. April 2026</a> nannte sie das Ziel eines Starts bis September; am <a href=\"https://www.lombardianotizie.online/frontalieri-ristorni-ticino/\" rel=\"noopener\">1. Juli 2026</a> bestätigte sie die 3%, ohne Startdatum. Einen veröffentlichten regionalen Akt mit Frist und Zahlungsweg haben wir nicht gefunden. Ein Bericht von <a href=\"https://www.ossolanews.it/2026/08/08/leggi-notizia/argomenti/politica-27/articolo/ad-oggi-in-piemonte-lapplicazione-della-tassa-della-salute-non-e-prevista.html\" rel=\"noopener\">Ossolanews vom 8. August 2026</a> schreibt dagegen, die Lombardei habe den Beitrag für Grenzgänger «regulär angewandt»; laut dem Dossier der Abgeordnetenkammer vom 21. Dezember 2026 haben die Regionen ihn bisher nicht umgesetzt. Am <a href=\"https://www.lombardianotizie.online/ristorni-frontalieri-lombardia-ticino/\" rel=\"noopener\">18. Dezember 2026</a> hat sie mit dem Kanton Tessin eine Absichtserklärung unterzeichnet, die ein technisches Gremium zu den offenen Fragen des Abkommens einsetzt; Ziel ist eine Einigung bis April 2027. Am selben Tag teilte die Tessiner Regierung mit, dass sie die vorsorglich zurückbehaltenen 50,2 Millionen Franken Grenzgängerausgleich (Ristorni) für 2025 überweisen wird (<a href=\"https://www.rsi.ch/s/4327111\" rel=\"noopener\">RSI, 18. Dezember 2026, auf Italienisch</a>).</p>",
 "<p><strong>Piemont:</strong> Für die Anwendung braucht es den regionalen Beschluss für das betreffende Jahr mit Betrag, Frist und Anweisungen. Die <a href=\"https://www.cr.piemonte.it/mzodgfo/legislatura/12/atto/260/documento/10179/scarica\" rel=\"noopener\">Tagesordnung Nr. 260</a>, am 9. Juni 2025 im Regionalrat eingereicht, hält fest, dass das Piemont ihn noch nicht angewendet hatte, und fordert die Regionalregierung zur Bestätigung auf: Das ist ein Akt von Ratsmitgliedern, kein Beschluss der Regionalregierung. Am 7. August 2026 erklärte der regionale Gesundheitsassessor, die Anwendung der Abgabe sei derzeit nicht vorgesehen (<a href=\"https://www.ossolanews.it/2026/08/08/leggi-notizia/argomenti/politica-27/articolo/ad-oggi-in-piemonte-lapplicazione-della-tassa-della-salute-non-e-prevista.html\" rel=\"noopener\">Ossolanews, italienisch</a>).</p>",
 "<h2 class=\"s-FoMhWG\">Artikel zu diesem Thema (auf Italienisch)</h2>",
 "<ul><li><a href=\"/articoli-frontaliere/tassa-salute-aumentano-tensioni-ticino/\">Tensioni tra Italia e Ticino sulla tassa salute</a></li><li><a href=\"/articoli-frontaliere/frontalieri-tassa-salute-lombardia/\">La Lombardia annuncia il contributo entro settembre</a></li><li><a href=\"/articoli-frontaliere/tassa-salute-frontalieri-lombardia-minacce-ticino/\">Lo scontro tra Lombardia e Ticino</a></li><li><a href=\"/articoli-frontaliere/tassa-salute-frontalieri-sertori-2026/\">Il contributo e gli stipendi sanitari</a></li></ul>",
 "<h2 class=\"s-FoMhWG\">Bisherige Grenzgänger und Optionsrecht</h2>",
 "<p>Alte Grenzgänger sind nicht generell befreit: Sie zahlen, wenn sie die italienische Gesundheitsversorgung gewählt haben, denn das Gesetz nennt Grenzgänger nach Artikel 9 Absatz 1, die das Optionsrecht zugunsten des SSN ausgeübt haben. Sie zahlen auch, wenn sie die Ersatzsteuer wählen. Wer weder das eine noch das andere getan hat, gehört nicht zu den Beitragspflichtigen; G-Bewilligung oder Einstellungsdatum allein entscheiden das nicht.</p>",
 "<h2 class=\"s-FoMhWG\">Zahlung des Beitrags</h2>",
 "<p>Das Dekret vom 14. November 2025 sieht jährliche Zahlungen der Betroffenen direkt an die Region oder Autonome Provinz Bozen über die Zahlungswege nach Artikel 5 des italienischen Kodex der digitalen Verwaltung vor. Es sieht weder einen Schweizer Lohnabzug noch eine Überweisung durch den Bund vor.</p>",
 "<h2 class=\"s-FoMhWG\">Steuerunterlagen</h2>",
 "<p>Der Beitrag darf nicht automatisch als Schweizer Steuer angerechnet werden: Er finanziert die italienische Gesundheitsversorgung. Prüfen Sie die für Ihren Fall geltenden Steueranweisungen mit einer Fachperson und bewahren Sie Zahlungsbeleg und Mitteilung der zuständigen Behörde auf.</p>",
 "<h2 class=\"s-FoMhWG\">SSN-Beitrag und KVG</h2>",
 "<p>Nein. KVG/LAMal betrifft die Schweizer Krankenversicherung; der italienische Beitrag richtet sich nach gesetzlichen Personengruppen und Voraussetzungen. Neue Grenzgänger, die täglich zurückkehren, schulden den Beitrag nicht.</p>",
 "<p><a href=\"https://www.gazzettaufficiale.it/eli/id/2025/12/18/25A06706/sg\">Rechtsquelle: Dekret vom 14. November 2025</a></p>",
 ],
 fr: [
 "<h2 class=\"s-FoMhWG\">Qui paie, combien et à partir de quand</h2>",
 "<ul class=\"list-disc pl-6 space-y-2\"><li><strong>Qui paie :</strong> les personnes qui travaillent en Suisse et utilisent le service de santé italien, c’est-à-dire les anciens frontaliers qui l’ont choisi et les résidents d’Italie qui séjournent en Suisse, ainsi que ceux qui optent pour l’impôt substitutif. Les personnes qui ont commencé après le 17 juillet 2023 et rentrent chaque jour ne paient pas.</li><li><strong>Combien :</strong> la loi en vigueur en 2026 prévoit 3 à 6 % du salaire net suisse, de 30 à 200 euros par mois. Le budget 2027, adopté par la Chambre des députés le 22 décembre 2026, prévoit à la place un montant fixe de 30 à 150 euros par mois, choisi par la région.</li><li><strong>À partir de quand :</strong> au 21 décembre 2026, aucune région ne l’avait encore mise en œuvre, selon la Chambre des députés. Vous ne payez que lorsque votre région publie la mesure fixant le montant, l’échéance et le mode de paiement.</li></ul>",
 "<h2 class=\"s-FoMhWG\">Cadre légal et personnes concernées</h2>",
 "<p>La contribution au SSN italien repose sur la loi 213/2023, article 1, alinéas 237–239, et le décret du 14 novembre 2025. Elle concerne les catégories légales, dont les anciens frontaliers de l'article 9 ayant opté pour la couverture italienne, et les membres de famille à charge. Ce n'est pas un impôt suisse réservé aux nouveaux frontaliers.</p>",
 "<h2 class=\"s-FoMhWG\">Montants et application régionale</h2>",
 "<p>Au 24 décembre 2026, les régions italiennes n'avaient pas encore mis en œuvre la contribution santé introduite en 2024, selon un dossier de la Chambre des députés du 21 décembre. Le 18 décembre, la Région Lombardie a indiqué que le ministère italien de l'Économie exclut une application rétroactive. La loi prévoit actuellement 3–6% du salaire net suisse, dans les limites de 30–200 euros par mois. Le budget 2027, adopté par la Chambre le 22 décembre et pas encore en vigueur, prévoit un montant fixe décidé par la région, entre 30 et 150 euros par mois, et, pour les membres de la famille à charge, jusqu'à 50 euros par mois. La contribution concerne les anciens frontaliers qui ont choisi le service de santé italien, les personnes domiciliées en Italie qui travaillent et séjournent en Suisse et utilisent ce service, ainsi que celles qui optent pour l'impôt substitutif italien égal à 25 % de l'impôt suisse (possible uniquement dans les communes énumérées par la loi, à condition d'avoir travaillé dans les cantons des Grisons, du Tessin ou du Valais entre le 31 décembre 2018 et le 17 juillet 2023). Les nouveaux frontaliers qui rentrent chaque jour, c'est-à-dire ceux qui ont commencé après le 17 juillet 2023, ne paient pas, ni les anciens frontaliers qui n'ont fait aucun de ces choix.</p>",
 "<p>Quand une région ou une province autonome applique la contribution, c'est sa propre décision qui fixe le montant annuel, l'échéance et le mode de paiement : les 6% ne s'appliquent pas automatiquement. En cas de défaut de paiement ou de déclaration, les limites légales peuvent doubler.</p>",
 "<h2 class=\"s-FoMhWG\">Impôt substitutif : la loi en vigueur</h2>",
 "<p>Les habitants des communes énumérées par la loi peuvent opter pour un impôt substitutif italien égal à 25 % de l'impôt suisse si, au 17 juillet 2023, ils travaillaient, ou avaient travaillé entre le 31 décembre 2018 et cette date, dans les cantons des Grisons, du Tessin ou du Valais ; pour les communes des provinces de Brescia et de Sondrio, seuls le Tessin et le Valais comptent. Ceux qui optent doivent quand même la contribution et peuvent en déduire 20 % de l'impôt substitutif (<a href=\"https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2026-06-19;117~art221\" rel=\"noopener\">article 221 du code italien des impôts sur le revenu, en italien</a>).</p>",
 "<h2 class=\"s-FoMhWG\">Budget 2027 : ce qui changerait</h2>",
 "<p>Le 22 décembre 2026, la Chambre des députés a adopté le projet de budget 2027, qui n'est pas encore en vigueur et a été transmis au Sénat (texte S. 2132). Le dossier parlementaire décrit une proposition visant à remplacer dès 2027 le pourcentage du salaire par des limites fixes, dans lesquelles la région déciderait du montant. Le texte adopté par la Chambre prévoit aussi une amende égale à 100 % du montant non versé et ouvre, dès 2027, l'impôt substitutif aux habitants de certaines communes des provinces de Côme et de Varèse ayant travaillé dans les Grisons (<a href=\"https://documenti.camera.it/leg19/dossier/Pdf/ID0016fvol2.pdf\">dossier, volume II, p. 156–160, en italien</a>). <a href=\"https://www.camera.it/leg19/126?idDocumento=3174-bis&amp;leg=19\">Suivre le projet de loi</a> · <a href=\"https://documenti.camera.it/leg19/dossier/testi/ID0016d.htm\">Dossier de la Chambre des députés</a> · <a href=\"https://documenti.camera.it/leg19/resoconti/assemblea/html/sed0766/stenografico.htm\">Vote final du 22 décembre</a>.</p>",
 "<h2 class=\"s-FoMhWG\">Situation en Lombardie et au Piémont</h2>",
 "<p><strong>Lombardie :</strong> La Région a annoncé le choix du minimum de 3 %. Cette annonce ne fixe aucun montant individuel. Le <a href=\"https://www.lombardianotizie.online/medici-svizzera-stipendio/\" rel=\"noopener\">23 avril 2026</a>, elle visait un démarrage d'ici septembre ; le <a href=\"https://www.lombardianotizie.online/frontalieri-ristorni-ticino/\" rel=\"noopener\">1er juillet 2026</a>, elle a confirmé les 3 %, sans date de début. Nous n'avons pas trouvé d'acte régional publié fixant l'échéance et le mode de paiement. Un article d'<a href=\"https://www.ossolanews.it/2026/08/08/leggi-notizia/argomenti/politica-27/articolo/ad-oggi-in-piemonte-lapplicazione-della-tassa-della-salute-non-e-prevista.html\" rel=\"noopener\">Ossolanews du 8 août 2026</a> écrit au contraire que la Lombardie « a régulièrement appliqué » la contribution aux frontaliers ; selon le dossier de la Chambre des députés du 21 décembre 2026, les régions ne l'ont pas mise en œuvre jusqu'ici. Le <a href=\"https://www.lombardianotizie.online/ristorni-frontalieri-lombardia-ticino/\" rel=\"noopener\">18 décembre 2026</a>, elle a signé avec le canton du Tessin une lettre d'intention créant un groupe technique sur les questions ouvertes de l'Accord, avec l'objectif d'une entente d'ici avril 2027. Le même jour, le gouvernement tessinois a annoncé qu’il versera les 50,2 millions de francs de rétrocessions 2025 qu’il avait retenus à titre conservatoire (<a href=\"https://www.rsi.ch/s/4327111\" rel=\"noopener\">RSI, 18 décembre 2026, en italien</a>).</p>",
 "<p><strong>Piémont :</strong> l’application de la contribution exige l’acte régional de l’année, avec le montant, l’échéance et les instructions. L'<a href=\"https://www.cr.piemonte.it/mzodgfo/legislatura/12/atto/260/documento/10179/scarica\" rel=\"noopener\">ordre du jour n° 260</a>, déposé au Conseil régional le 9 juin 2025, indique que le Piémont ne l'avait pas encore appliquée et demande à l'exécutif régional de le confirmer : c'est un acte de conseillers, pas une décision de l'exécutif. Le 7 août 2026, l'assesseur régional à la santé a déclaré que l'application de la contribution n'était pas prévue à ce jour (<a href=\"https://www.ossolanews.it/2026/08/08/leggi-notizia/argomenti/politica-27/articolo/ad-oggi-in-piemonte-lapplicazione-della-tassa-della-salute-non-e-prevista.html\" rel=\"noopener\">Ossolanews, en italien</a>).</p>",
 "<h2 class=\"s-FoMhWG\">Articles sur ce sujet (en italien)</h2>",
 "<ul><li><a href=\"/articoli-frontaliere/tassa-salute-aumentano-tensioni-ticino/\">Tensioni tra Italia e Ticino sulla tassa salute</a></li><li><a href=\"/articoli-frontaliere/frontalieri-tassa-salute-lombardia/\">La Lombardia annuncia il contributo entro settembre</a></li><li><a href=\"/articoli-frontaliere/tassa-salute-frontalieri-lombardia-minacce-ticino/\">Lo scontro tra Lombardia e Ticino</a></li><li><a href=\"/articoli-frontaliere/tassa-salute-frontalieri-sertori-2026/\">Il contributo e gli stipendi sanitari</a></li></ul>",
 "<h2 class=\"s-FoMhWG\">Anciens frontaliers et droit d’option</h2>",
 "<p>Les anciens frontaliers ne sont pas exclus en bloc : ils paient s'ils ont choisi le service de santé italien, car la loi vise les frontaliers de l'article 9, paragraphe 1, ayant exercé l'option pour le SSN. Ils paient aussi s'ils optent pour l'impôt substitutif. Ceux qui n'ont fait ni l'un ni l'autre ne sont pas redevables ; le permis G ou la date d'embauche ne suffisent pas à le déterminer.</p>",
 "<h2 class=\"s-FoMhWG\">Paiement de la contribution</h2>",
 "<p>Le décret du 14 novembre 2025 prévoit un paiement annuel des intéressés directement à la région ou à la Province autonome de Bolzano, par les moyens de paiement de l'article 5 du Code italien de l'administration numérique. Il ne prévoit ni retenue sur salaire suisse ni transfert par la Confédération.</p>",
 "<h2 class=\"s-FoMhWG\">Documents fiscaux</h2>",
 "<p>Ne la déclarez pas automatiquement comme crédit pour impôts suisses: cette contribution finance les soins italiens. Vérifiez les instructions fiscales adaptées à votre situation avec un conseiller et conservez le reçu ainsi que l'avis de l'autorité compétente.</p>",
 "<h2 class=\"s-FoMhWG\">Contribution SSN et LAMal</h2>",
 "<p>Non. La LAMal concerne l'assurance maladie suisse; la contribution italienne dépend des catégories et conditions légales. Les nouveaux frontaliers qui rentrent chaque jour ne sont pas redevables de la contribution.</p>",
 "<p><a href=\"https://www.gazzettaufficiale.it/eli/id/2025/12/18/25A06706/sg\">Source juridique : décret du 14 novembre 2025</a></p>",
 ],
 },

 '/guida-frontaliere/lamal-frontalieri': {
 it: [
 '<p>Il diritto di opzione dipende da cittadinanza e residenza. Per i residenti in Italia precedentemente assicurati LAMal, la nascita di un figlio può consentire un nuovo esercizio entro tre mesi, secondo la situazione familiare. Verificare condizioni e continuità delle cure con il Cantone di lavoro e la ASL prima di cambiare. <a href="https://www.bag.admin.ch/dam/it/sd-web/VCH9YS6wMStK/angehoerige-von-grenzgaenger-aus-italien-mit-arbeitsort-ch.pdf" rel="noopener">UFSP / BAG / OFSP</a>.</p>',
 '<h2 class="s-FoMhWG">LAMal: l\'assicurazione sanitaria svizzera obbligatoria</h2>',
 '<p>La <strong>LAMal</strong> (Legge federale sull\'assicurazione malattia, KVG in tedesco) è la base del sistema sanitario svizzero dal 1996: ogni persona domiciliata o che lavora in Svizzera è obbligata ad assicurarsi presso una delle casse malati riconosciute. Per i frontalieri residenti in Italia e attivi in Canton Ticino la LAMal rappresenta una delle due opzioni assicurative possibili — l\'altra è il Servizio Sanitario Nazionale italiano — e la scelta, detta <em>diritto d\'opzione</em>, deve essere esercitata entro tre mesi dall\'inizio del rapporto di lavoro e non può essere modificata liberamente; eventuali nuovi eventi vanno verificati con il Cantone di lavoro. Si tratta di una delle decisioni finanziarie più importanti nella vita da frontaliere, con impatto pluridecennale su costi, qualità delle cure e copertura familiare.</p>',
 '<h2 class="s-FoMhWG">Come funziona il diritto d\'opzione</h2>',
 '<p>Chi ha diritto di opzione e sceglie la copertura italiana deve presentare una domanda formale di esenzione entro <strong>tre mesi</strong> dall’inizio del lavoro all’autorità competente del Cantone di lavoro. La sola iscrizione al SSN non equivale alla domanda. In mancanza di esenzione valida rimane l’obbligo assicurativo svizzero; il Cantone può disporre una affiliazione d’ufficio. Per un eventuale nuovo esercizio occorre verificare con il Cantone gli eventi e i requisiti applicabili al proprio caso. <a href="https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera" rel="noopener">Fonte: UFSP</a>.</p>',
 '<h2 class="s-FoMhWG">Premi 2027 delle casse malati per chi abita in Italia</h2>',
 '<p>Per i frontalieri residenti in Italia valgono i premi LAMal del Paese di domicilio, non quelli del Cantone di lavoro. La tabella ufficiale UFSP 2027 per l’Italia riporta 14 assicuratori e premi distinti per età e infortuni. Per adulti da 26 anni, senza infortuni, dal 1° gennaio 2027 i premi mensili vanno da CHF 306.90 a CHF 509.40 (nel 2026: da CHF 279 a CHF 487.20); la franchigia ordinaria è CHF 300 (CHF 0 per bambini). Non si possono scegliere franchigie opzionali o modelli HMO/Telmed. Fonte: https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf (2027), https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf (2026)</p>',
 '<h2 class="s-FoMhWG">Franchigie e modelli assicurativi a confronto</h2>',
 '<p>Le franchigie opzionali e i modelli con scelta limitata dei fornitori sono forme particolari riservate agli aventi diritto residenti in Svizzera. I residenti in Italia non possono sceglierli: per loro si confrontano le tariffe standard UE per Paese, età e copertura infortuni. <a href="https://www.bag.admin.ch/it/assicurazione-malattie-forme-particolari-dassicurazione" rel="noopener">Fonte: UFSP</a>.</p>',
 '<h2 class="s-FoMhWG">LAMal vs SSN: decisione strategica</h2>',
 "<p>Durante un soggiorno temporaneo in Svizzera, chi ha diritto a usare la TEAM può ricevere cure medicalmente necessarie nel sistema pubblico, tenendo conto della natura delle cure e della durata del soggiorno, alle condizioni e ai costi previsti per gli assicurati locali. Non si tratta soltanto di emergenze e non è garantita la gratuità. La TEAM non copre viaggi effettuati per ricevere cure programmate, cure private o rimpatrio; le cure programmate e la copertura nel Paese di residenza seguono procedure distinte da verificare prima con ASL e assicuratore. L’ammissibilità dipende anche da affiliazione e cittadinanza: non basta presumere che ogni tessera sia utilizzabile in Svizzera.</p><p>Gli assicurati LAMal domiciliati in Italia ricevono dalla cassa malati il modulo S1, da registrare presso l’istituzione sanitaria competente in Italia, per accedere alle prestazioni secondo le regole del Paese di domicilio. <a href=\"https://www.bag.admin.ch/it/cure-allestero-per-gli-assicurati-che-vivono-allestero\">UFSP / BAG / FOPH / OFSP — S1</a> · <a href=\"https://employment-social-affairs.ec.europa.eu/policies-and-activities/moving-working-europe/eu-social-security-coordination/european-health-insurance-card_en\">EU — TEAM / EHIC / CEAM</a></p>",
 '<h2 class="s-FoMhWG">Deduzione fiscale e documenti</h2>',
 '<p>Le istruzioni del modello 730/2026 non elencano i premi della LAMal tra le spese da detrarre, e l\'Accordo sui frontalieri non prevede la deduzione di 3.000 euro l\'anno che si legge spesso. Un vecchio frontaliere non dichiara in Italia lo stipendio tassato solo in Svizzera, quindi per lui la domanda non si pone. Nei casi particolari chiedi a un CAF. Fonte: <a href=\"https://www.agenziaentrate.gov.it/portale/documents/d/guest/730_-istruzioni_2026\" rel=\"noopener\">730/2026</a></p><p>Se sei un frontaliere assicurato in Svizzera con la LAMal di base (franchigia ordinaria, senza modelli alternativi), la disdetta deve arrivare alla cassa entro il 30 novembre per cambiare dal 1° gennaio, oppure entro il 31 marzo per cambiare dal 1° luglio. Conta la data di ricezione, non il timbro postale. La copertura di base è uguale in tutte le casse: cambia il premio. La cassa non può rifiutarti per motivi di salute. Tornare al servizio sanitario italiano è un\'altra cosa: la scelta fatta all\'inizio non si riapre perché cambia il premio.</p>',
 ],
 en: [
 '<p>Eligible workers choosing Italian coverage must formally request exemption from the competent authority of their canton of employment within three months of starting work. SSN enrolment alone is insufficient. Without a valid exemption, Swiss insurance remains mandatory and the canton may arrange affiliation. <a href="https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera" rel="noopener">UFSP / BAG / OFSP</a>.</p>',
 '<p>The right of option depends on nationality and residence. For residents of Italy previously insured under LAMal, the birth of a child may allow a new option within three months, depending on the family situation. Check eligibility and continuity of care with the canton of employment and Italian ASL before changing. <a href="https://www.bag.admin.ch/dam/it/sd-web/VCH9YS6wMStK/angehoerige-von-grenzgaenger-aus-italien-mit-arbeitsort-ch.pdf" rel="noopener">UFSP / BAG / OFSP</a>.</p>',
 '<h2 class="s-FoMhWG">LAMal: the Swiss compulsory health insurance</h2>',
 '<p><strong>LAMal</strong> (Federal Health Insurance Act, KVG in German) is the backbone of the Swiss health system since 1996. Everyone domiciled or working in Switzerland must be insured with an approved health fund. For cross-border workers resident in Italy and working in Canton Ticino, LAMal is one of two options — the other being the Italian National Health Service — and the choice (called <em>right of option</em>) must be exercised within three months of starting work and cannot be changed freely; any new entitlement must be checked with the canton of employment.</p>',
 '<h2 class="s-FoMhWG">2027 premiums for cross-border workers living in Italy</h2>',
 '<p>Cross-border workers resident in Italy pay country-of-residence LAMal premiums, not premiums for their Swiss canton of employment. The official FOPH 2027 Italy table lists 14 insurers with separate age and accident-cover rates. For adults aged 26+ without accident cover, monthly premiums from 1 January 2027 range from CHF 306.90 to CHF 509.40 (2026: CHF 279 to CHF 487.20); the ordinary deductible is CHF 300 (CHF 0 for children). Optional deductibles and HMO/Telmed models are unavailable. Source: https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf (2027), https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf (2026)</p>',
 '<h2 class="s-FoMhWG">LAMal vs SSN: the strategic decision</h2>',
 "<p>During a temporary stay in Switzerland, people entitled to use the EHIC can receive medically necessary public healthcare, taking account of the treatment and length of stay, on the conditions and at the costs applicable to locally insured people. This is not limited to emergencies and is not necessarily free. The EHIC does not cover travel for planned treatment, private care or repatriation; planned treatment and care in the country of residence follow separate procedures to check beforehand with the ASL and insurer. Eligibility also depends on insurance affiliation and citizenship: do not assume every card can be used in Switzerland.</p><p>LAMal-insured people resident in Italy receive form S1 from their insurer and register it with the competent Italian healthcare institution to access care under the rules of their country of residence. <a href=\"https://www.bag.admin.ch/it/cure-allestero-per-gli-assicurati-che-vivono-allestero\">UFSP / BAG / FOPH / OFSP — S1</a> · <a href=\"https://employment-social-affairs.ec.europa.eu/policies-and-activities/moving-working-europe/eu-social-security-coordination/european-health-insurance-card_en\">EU — TEAM / EHIC / CEAM</a></p>",
 '<p>The Italian 730/2026 instructions do not list LAMal premiums among deductible expenses, and the cross-border agreement does not provide for the €3,000 a year deduction that is often quoted. Old cross-border workers do not declare in Italy a salary taxed only in Switzerland, so the question does not arise for them. For special cases, ask an Italian tax assistance centre (CAF). Source: <a href=\"https://www.agenziaentrate.gov.it/portale/documents/d/guest/730_-istruzioni_2026\" rel=\"noopener\">730/2026</a></p><p>If you are a cross-border worker with Swiss basic LAMal insurance (ordinary deductible, no alternative model), your notice must reach the insurer by 30 November to switch from 1 January, or by 31 March to switch from 1 July. The date of receipt counts, not the postmark. Basic cover is the same with every insurer: only the premium changes. An insurer cannot refuse you because of your health. Going back to the Italian health service is a different matter: the choice made at the start does not reopen because the premium changes.</p>',
 ],
 de: [
 '<p>Berechtigte Personen, die die italienische Absicherung wählen, müssen innerhalb von drei Monaten nach Arbeitsbeginn beim zuständigen Arbeitskanton formell die Befreiung beantragen. Die SSN-Anmeldung allein genügt nicht. Ohne gültige Befreiung bleibt die Schweizer Versicherungspflicht bestehen; der Kanton kann die Aufnahme veranlassen. <a href="https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera" rel="noopener">UFSP / BAG / OFSP</a>.</p>',
 '<p>Das Optionsrecht hängt von Staatsangehörigkeit und Wohnsitz ab. Für in Italien wohnhafte, bisher KVG-versicherte Personen kann die Geburt eines Kindes je nach Familiensituation eine erneute Ausübung innerhalb von drei Monaten ermöglichen. Voraussetzungen und Versorgung vorher mit dem Arbeitskanton und der italienischen ASL klären. <a href="https://www.bag.admin.ch/dam/it/sd-web/VCH9YS6wMStK/angehoerige-von-grenzgaenger-aus-italien-mit-arbeitsort-ch.pdf" rel="noopener">UFSP / BAG / OFSP</a>.</p>',
 '<h2 class="s-FoMhWG">KVG/LAMal: die obligatorische Schweizer Krankenversicherung</h2>',
 '<p>Das <strong>KVG</strong> (Krankenversicherungsgesetz, LAMal auf Italienisch) ist seit 1996 das Rückgrat des Schweizer Gesundheitssystems. Jede in der Schweiz wohnhafte oder arbeitende Person muss bei einer anerkannten Krankenkasse versichert sein. Für Grenzgänger mit Wohnsitz in Italien und Arbeitsort im Tessin ist die KVG eine von zwei Optionen — die andere ist das italienische Gesundheitssystem SSN — und das <em>Optionsrecht</em> muss innerhalb von drei Monaten nach Arbeitsbeginn ausgeübt werden und kann nicht frei geändert werden; neue Umstände sind mit dem Arbeitskanton zu prüfen.</p>',
 '<h2 class="s-FoMhWG">Prämien 2027 für Grenzgänger mit Wohnsitz in Italien</h2>',
 '<p>Für Grenzgänger mit Wohnsitz in Italien gelten die KVG-Prämien des Wohnsitzlands, nicht des Schweizer Arbeitskantons. Die offizielle BAG-Tabelle 2027 für Italien nennt 14 Versicherer mit getrennten Prämien nach Alter und Unfalldeckung. Für Erwachsene ab 26 ohne Unfalldeckung liegen die Monatsprämien ab dem 1. Januar 2027 zwischen CHF 306.90 und CHF 509.40 (2026: CHF 279 bis 487.20); die ordentliche Franchise beträgt CHF 300 (CHF 0 für Kinder). Wahlfranchisen und HMO/Telmed-Modelle sind nicht verfügbar. Quelle: https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf (2027), https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf (2026)</p>',
 '<h2 class="s-FoMhWG">KVG vs SSN: die strategische Entscheidung</h2>',
 "<p>Bei einem vorübergehenden Aufenthalt in der Schweiz können Personen mit Anspruch auf Nutzung der EHIC medizinisch notwendige Leistungen im öffentlichen Gesundheitssystem erhalten, unter Berücksichtigung der Behandlung und Aufenthaltsdauer, zu den Bedingungen und Kosten für lokal Versicherte. Dies ist nicht auf Notfälle beschränkt und nicht zwingend kostenlos. Die EHIC deckt weder Reisen für geplante Behandlungen noch private Versorgung oder Rücktransport; geplante Behandlungen und Versorgung im Wohnsitzland folgen eigenen Verfahren, die vorab mit ASL und Versicherer zu klären sind. Die Berechtigung hängt auch von Versicherungszugehörigkeit und Staatsangehörigkeit ab: Nicht jede Karte ist automatisch in der Schweiz nutzbar.</p><p>In Italien wohnhafte KVG-Versicherte erhalten vom Versicherer das Formular S1 und registrieren es bei der zuständigen italienischen Gesundheitsinstitution, um Leistungen nach den Regeln des Wohnsitzlands zu erhalten. <a href=\"https://www.bag.admin.ch/it/cure-allestero-per-gli-assicurati-che-vivono-allestero\">UFSP / BAG / FOPH / OFSP — S1</a> · <a href=\"https://employment-social-affairs.ec.europa.eu/policies-and-activities/moving-working-europe/eu-social-security-coordination/european-health-insurance-card_en\">EU — TEAM / EHIC / CEAM</a></p>",
 '<p>Die Anleitung zum italienischen Formular 730/2026 führt KVG-Prämien nicht unter den abziehbaren Ausgaben auf, und das Grenzgängerabkommen sieht den oft genannten Abzug von 3\'000 Euro pro Jahr nicht vor. Alte Grenzgänger deklarieren den nur in der Schweiz besteuerten Lohn nicht in Italien; für sie stellt sich die Frage nicht. In besonderen Fällen hilft eine italienische Steuerberatungsstelle (CAF). Quelle: <a href=\"https://www.agenziaentrate.gov.it/portale/documents/d/guest/730_-istruzioni_2026\" rel=\"noopener\">730/2026</a></p><p>Für Grenzgänger mit der KVG-Grundversicherung in der Schweiz (ordentliche Franchise, kein alternatives Modell) gilt: Die Kündigung muss bis zum 30. November bei der Kasse eintreffen, um auf den 1. Januar zu wechseln, oder bis zum 31. März für einen Wechsel auf den 1. Juli. Massgebend ist das Eingangsdatum, nicht der Poststempel. Die Grundversicherung ist bei allen Kassen gleich: Nur die Prämie ändert sich. Eine Kasse darf Sie nicht wegen Ihrer Gesundheit ablehnen. Die Rückkehr zum italienischen Gesundheitsdienst ist etwas anderes: Die Wahl vom Anfang lässt sich nicht neu treffen, weil sich die Prämie ändert.</p>',
 ],
 fr: [
 '<p>Les personnes éligibles qui choisissent la couverture italienne doivent demander formellement une exemption à l’autorité du canton de travail dans les trois mois suivant le début de l’activité. L’inscription au SSN seule ne suffit pas. Sans exemption valable, l’assurance suisse reste obligatoire et le canton peut procéder à une affiliation. <a href="https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera" rel="noopener">UFSP / BAG / OFSP</a>.</p>',
 '<p>Le droit d’option dépend de la nationalité et du domicile. Pour les résidents en Italie précédemment assurés LAMal, la naissance d’un enfant peut permettre un nouvel exercice dans les trois mois, selon la situation familiale. Vérifier les conditions et la continuité des soins avec le canton de travail et l’ASL italienne avant de changer. <a href="https://www.bag.admin.ch/dam/it/sd-web/VCH9YS6wMStK/angehoerige-von-grenzgaenger-aus-italien-mit-arbeitsort-ch.pdf" rel="noopener">UFSP / BAG / OFSP</a>.</p>',
 '<h2 class="s-FoMhWG">LAMal : l\'assurance maladie obligatoire suisse</h2>',
 '<p>La <strong>LAMal</strong> (Loi fédérale sur l\'assurance maladie, KVG en allemand) est la colonne vertébrale du système de santé suisse depuis 1996. Toute personne domiciliée ou travaillant en Suisse doit être assurée auprès d\'une caisse maladie reconnue. Pour les frontaliers résidant en Italie et travaillant dans le canton du Tessin, la LAMal est l\'une des deux options — l\'autre étant le Service national de santé italien — et le <em>droit d\'option</em> doit être exercé dans les trois mois suivant le début du travail et ne peut pas être modifié librement ; les nouveaux événements sont à vérifier auprès du canton de travail.</p>',
 '<h2 class="s-FoMhWG">Primes 2027 pour les frontaliers résidant en Italie</h2>',
 '<p>Les frontaliers résidant en Italie paient les primes LAMal du pays de domicile, et non celles du canton de travail suisse. Le tableau officiel OFSP 2027 pour l’Italie comprend 14 assureurs et distingue âge et couverture accidents. Pour les adultes dès 26 ans sans couverture accidents, les primes mensuelles vont, dès le 1er janvier 2027, de CHF 306.90 à CHF 509.40 (2026 : de CHF 279 à CHF 487.20) ; la franchise ordinaire est CHF 300 (CHF 0 pour enfants). Les franchises à option et modèles HMO/Telmed ne sont pas disponibles. Source : https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf (2027), https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf (2026)</p>',
 '<h2 class="s-FoMhWG">LAMal vs SSN : la décision stratégique</h2>',
 "<p>Pendant un séjour temporaire en Suisse, les personnes autorisées à utiliser la CEAM peuvent recevoir les soins médicalement nécessaires du système public, compte tenu du traitement et de la durée du séjour, aux conditions et aux coûts applicables aux assurés locaux. Cela ne se limite pas aux urgences et ne garantit pas la gratuité. La CEAM ne couvre pas les voyages pour soins programmés, les soins privés ou le rapatriement ; les soins programmés et la couverture dans le pays de résidence suivent des procédures distinctes à vérifier au préalable avec l’ASL et l’assureur. L’éligibilité dépend aussi de l’affiliation et de la nationalité : toute carte n’est pas automatiquement utilisable en Suisse.</p><p>Les assurés LAMal domiciliés en Italie reçoivent le formulaire S1 de leur assureur et le font enregistrer auprès de l’institution sanitaire italienne compétente pour accéder aux prestations selon les règles du pays de résidence. <a href=\"https://www.bag.admin.ch/it/cure-allestero-per-gli-assicurati-che-vivono-allestero\">UFSP / BAG / FOPH / OFSP — S1</a> · <a href=\"https://employment-social-affairs.ec.europa.eu/policies-and-activities/moving-working-europe/eu-social-security-coordination/european-health-insurance-card_en\">EU — TEAM / EHIC / CEAM</a></p>",
 '<p>Les instructions du formulaire italien 730/2026 ne citent pas les primes LAMal parmi les dépenses déductibles, et l\'Accord sur les frontaliers ne prévoit pas la déduction de 3 000 euros par an que l\'on lit souvent. Un ancien frontalier ne déclare pas en Italie le salaire imposé uniquement en Suisse : la question ne se pose donc pas pour lui. Dans les cas particuliers, adressez-vous à un centre d\'assistance fiscale italien (CAF). Source : <a href=\"https://www.agenziaentrate.gov.it/portale/documents/d/guest/730_-istruzioni_2026\" rel=\"noopener\">730/2026</a></p><p>Si vous êtes frontalier avec la LAMal de base en Suisse (franchise ordinaire, sans modèle alternatif), la résiliation doit parvenir à la caisse au plus tard le 30 novembre pour changer au 1er janvier, ou le 31 mars pour changer au 1er juillet. C\'est la date de réception qui compte, pas le cachet de la poste. La couverture de base est la même dans toutes les caisses : seule la prime change. Une caisse ne peut pas vous refuser pour des raisons de santé. Revenir au service de santé italien est une autre question : le choix fait au début ne se rouvre pas parce que la prime change.</p>',
 ],
 },

 '/vita-in-ticino/outlet-svizzera-fox-town-mendrisio': {
 it: [
 '<h2 class="s-FoMhWG">Orari Fox Town 2027 e aperture nei giorni festivi</h2>',
 '<p>Fox Town è aperto <strong>tutti i giorni dalle 11:00 alle 19:00</strong>, domeniche comprese. Il <strong>24 e il 31 dicembre</strong> chiude prima: 11:00-17:00. È <strong>chiuso</strong> il 1° gennaio, la domenica di Pasqua (28 marzo 2027), il 1° agosto, il 25 e il 26 dicembre.</p>',
 '<p>Orari controllati il 23 dicembre sulla <a href="https://www.foxtown.com/it/orari-di-apertura" rel="noopener">pagina ufficiale Fox Town</a>: prima di partire in un giorno festivo, ricontrollali lì.</p>',
 '<h2 class="s-FoMhWG">Fox Town Mendrisio: il più grande outlet del lusso in Svizzera</h2>',
 '<p><strong>Fox Town Factory Stores</strong> è il più grande outlet di lusso della Svizzera, inaugurato nel 1995 a Mendrisio (Canton Ticino) e oggi tra le destinazioni shopping più visitate d\'Europa con oltre <strong>3 milioni di visitatori all\'anno</strong>. Situato in Via Angelo Maspoli 18, 6850 Mendrisio, a soli 3 chilometri dal valico doganale di Chiasso-Brogeda, è facilmente raggiungibile da Como (25 km), Varese (30 km), Milano (60 km) e Lugano (20 km). La struttura si estende su tre piani con oltre <strong>160 boutique</strong>, 15 ristoranti e caffetterie, un Casinò interno (uno dei più grandi d\'Europa), area bambini e servizi concierge multilingue.</p>',
 '<h2 class="s-FoMhWG">Marchi di lusso e sconti permanenti</h2>',
 '<p>Fox Town ospita i marchi più prestigiosi della moda internazionale a prezzi scontati del <strong>30-70%</strong> sul listino delle boutique in centro città. I marchi stabilmente presenti includono <strong>Gucci, Prada, Burberry, Armani, Dolce & Gabbana, Bottega Veneta, Moncler, Tod\'s, Versace, Balenciaga, Valentino, Fendi, Salvatore Ferragamo, Saint Laurent, Miu Miu, Alexander McQueen, Givenchy, Celine, Loewe, Kenzo, Etro, Marni</strong> e molti altri. Nei periodi di saldi (gennaio e luglio) e sulle collezioni di due stagioni precedenti gli sconti possono raggiungere il 90%. I marchi accessori (orologi, pelletteria, occhiali) includono Rolex Service, Tag Heuer, Longines, Hugo Boss, Calvin Klein, Ray-Ban, Oakley, Samsonite e Porsche Design.</p>',
 '<h2 class="s-FoMhWG">Come arrivare: auto, treno, navetta</h2>',
 '<p><strong>In auto</strong> dall\'Italia: autostrada A9 (verso Chiasso) → superare la dogana di Brogeda → uscita Mendrisio dopo 3 km. Parcheggio gratuito. Da Milano Centrale circa 50 minuti; da Como 30 minuti; da Varese 35 minuti; da Lugano 15 minuti. <strong>In treno</strong>: stazione Mendrisio San Martino sulla linea TILO S10 (Como-Lugano-Locarno), a soli 800 metri dall\'outlet, collegata con navetta gratuita ogni 15 minuti dalle 10:30 alle 19:30. Abbonamento TILO mensile circa CHF 250 dal Ticino; in giornata dall\'Italia biglietto 3ª classe da Chiasso circa CHF 6 A/R. <strong>Aeroporti</strong>: Milano Malpensa (70 km, 50 min in auto), Bergamo Orio al Serio (120 km), Lugano Agno (20 km). Servizio taxi e Uber disponibili.</p>',
 '<h2 class="s-FoMhWG">Pagamenti, tax-free e risparmio fiscale</h2>',
 '<p>Tutti i negozi accettano <strong>CHF, EUR e carte di credito internazionali</strong> (Visa, Mastercard, Amex). Il tasso di cambio applicato dai negozi è generalmente sfavorevole rispetto al mid-market: conviene pagare in CHF se si dispone di un conto svizzero, di Revolut/Wise o di una carta multivaluta. I <strong>turisti non residenti in Svizzera</strong> possono richiedere il rimborso dell\'IVA svizzera (aliquota 8,1%) per acquisti superiori a CHF 300: modulo compilato al momento dell\'acquisto, timbro doganale all\'uscita dalla Svizzera, rimborso entro 90 giorni. Chi rientra in Italia via terra ha di regola una franchigia di 300 euro (150 euro sotto i 15 anni). Per i lavoratori frontalieri e per chi abita in un comune entro 15 km dal confine il limite è di 50 euro: sopra questa cifra la merce va dichiarata (<a href="https://www.gazzettaufficiale.it/eli/gu/2009/04/07/81/sg/pdf" rel="noopener">D.M. 32/2009</a>). Fox Town collabora con Global Blue e Planet Tax Free: il banco Tax Refund è al piano terra all\'ingresso principale.</p>',
 '<h2 class="s-FoMhWG">Fox Town Privilege Card e servizi extra</h2>',
 '<p>La <strong>Fox Town Privilege Card</strong> è una tessera fedeltà gratuita richiedibile online o all\'Infopoint: offre sconti aggiuntivi del 5-10% in boutique selezionate, inviti a eventi esclusivi, promozioni via email e accesso alla <em>Privilege Lounge</em> con WiFi gratuito, bevande, giornali e servizio concierge. Servizi aggiuntivi: deposito bagagli, fasciatoi, area allattamento, carrozzine su richiesta, prenotazione taxi/navetta, shopping assistant multilingue (italiano, tedesco, inglese, francese, russo, cinese). Per gruppi organizzati è disponibile il servizio <em>VIP Shopping Tour</em> con sconti negoziati su misura. Il <strong>Casinò</strong> interno (dai 18 anni con documento) offre slot machine, roulette, black jack e poker. Consiglio: visita infrasettimanale al mattino per evitare folla (weekend e saldi sono molto affollati).</p>',
 ],
 en: [
 '<h2 class="s-FoMhWG">Fox Town opening hours 2027 and public holidays</h2>',
 '<p>Fox Town is open <strong>every day from 11:00 to 19:00</strong>, Sundays included. On <strong>24 and 31 December</strong> it closes early: 11:00-17:00. It is <strong>closed</strong> on 1 January, Easter Sunday (28 March 2027), 1 August, 25 and 26 December.</p>',
 '<p>Hours checked on 23 December on the <a href="https://www.foxtown.com/it/orari-di-apertura" rel="noopener">official Fox Town page</a>: check there again before travelling on a public holiday.</p>',
 '<h2 class="s-FoMhWG">Fox Town Mendrisio: Switzerland\'s largest luxury outlet</h2>',
 '<p><strong>Fox Town Factory Stores</strong> is Switzerland\'s largest luxury outlet, opened in 1995 in Mendrisio (Canton Ticino) and today among Europe\'s most visited shopping destinations with over <strong>3 million visitors a year</strong>. Located at Via Angelo Maspoli 18, 6850 Mendrisio, just 3 km from the Italian border crossing of Chiasso-Brogeda, it is easily reachable from Como (25 km), Varese (30 km), Milan (60 km) and Lugano (20 km). The structure extends over three floors with over <strong>160 boutiques</strong>, 15 restaurants and cafés, an in-house casino, a kids area, and multilingual concierge services.</p>',
 '<h2 class="s-FoMhWG">Luxury brands and permanent discounts</h2>',
 '<p>Fox Town hosts the most prestigious international fashion brands at 30-70% off city retail prices: Gucci, Prada, Burberry, Armani, Dolce & Gabbana, Bottega Veneta, Moncler, Tod\'s, Versace, Balenciaga, Valentino, Fendi, Salvatore Ferragamo, Saint Laurent and many others. During sales periods (January and July) and on two-season-old collections, discounts can reach 90%.</p>',
 '<h2 class="s-FoMhWG">Opening hours and how to get there</h2>',
 '<p>Open <strong>every day from 11:00 to 19:00</strong>, Sundays included. Closed five days a year: in 2027 on 1 January, Easter Sunday (28 March), 1 August, 25 and 26 December. Free parking. By train: Mendrisio San Martino station (TILO line) 800 m away with free shuttle every 15 minutes. Milan Malpensa Airport 70 km (50 min by car), Lugano Agno Airport 20 km.</p>',
 '<p>All stores accept CHF, EUR and international credit cards (Visa, Mastercard, Amex). Non-Swiss residents can request a refund of Swiss VAT (8.1% rate) on purchases over CHF 300 at the Tax Refund desk near the main entrance. The free Fox Town Privilege Card unlocks extra 5-10% discounts at selected boutiques, access to the Privilege Lounge with WiFi and drinks, and invitations to exclusive events.</p>',
 ],
 de: [
 '<h2 class="s-FoMhWG">Fox Town Öffnungszeiten 2027 und Feiertage</h2>',
 '<p>Fox Town ist <strong>täglich von 11:00 bis 19:00 Uhr</strong> geöffnet, auch sonntags. Am <strong>24. und 31. Dezember</strong> schliesst es früher: 11:00-17:00 Uhr. <strong>Geschlossen</strong> ist es am 1. Januar, am Ostersonntag (28. März 2027), am 1. August sowie am 25. und 26. Dezember.</p>',
 '<p>Zeiten am 23. Dezember auf der <a href="https://www.foxtown.com/it/orari-di-apertura" rel="noopener">offiziellen Fox-Town-Seite</a> geprüft: Vor einer Fahrt an einem Feiertag dort nochmals nachsehen.</p>',
 '<h2 class="s-FoMhWG">Fox Town Mendrisio: der grösste Luxus-Outlet der Schweiz</h2>',
 '<p><strong>Fox Town Factory Stores</strong> ist der grösste Luxus-Outlet der Schweiz, 1995 in Mendrisio (Kanton Tessin) eröffnet und heute mit über <strong>3 Millionen Besuchern pro Jahr</strong> eine der meistbesuchten Shopping-Destinationen Europas. Gelegen an der Via Angelo Maspoli 18, 6850 Mendrisio, nur 3 km vom Grenzübergang Chiasso-Brogeda entfernt, ist er bequem von Como (25 km), Varese (30 km), Mailand (60 km) und Lugano (20 km) erreichbar. Die Anlage erstreckt sich über drei Stockwerke mit über <strong>160 Boutiquen</strong>, 15 Restaurants, einem Casino und mehrsprachigem Concierge-Service.</p>',
 '<h2 class="s-FoMhWG">Luxusmarken und permanente Rabatte</h2>',
 '<p>Fox Town beherbergt die prestigeträchtigsten internationalen Modemarken mit 30-70 % Rabatt: Gucci, Prada, Burberry, Armani, Dolce & Gabbana, Bottega Veneta, Moncler, Tod\'s, Versace, Balenciaga, Valentino, Fendi und viele mehr. In den Schlussverkaufsperioden (Januar und Juli) und bei Kollektionen aus zwei Vorsaisonen können Rabatte bis zu 90 % erreichen.</p>',
 '<h2 class="s-FoMhWG">Öffnungszeiten und Anfahrt</h2>',
 '<p>Geöffnet <strong>täglich von 11:00 bis 19:00 Uhr</strong>, auch sonntags. An fünf Tagen im Jahr geschlossen: 2027 am 1. Januar, am Ostersonntag (28. März), am 1. August sowie am 25. und 26. Dezember. Kostenlose Parkplätze. Mit der Bahn: Bahnhof Mendrisio San Martino (TILO-Linie) 800 m entfernt, Gratis-Shuttle alle 15 Minuten. Flughafen Mailand Malpensa 70 km (50 Min Auto), Flughafen Lugano Agno 20 km.</p>',
 '<p>Alle Geschäfte akzeptieren CHF, EUR und internationale Kreditkarten. Nicht in der Schweiz ansässige Besucher können bei Einkäufen über CHF 300 die Schweizer MwSt (Satz 8,1 %) am Tax-Refund-Schalter zurückfordern. Die kostenlose Fox Town Privilege Card bietet zusätzliche 5-10 % Rabatt in ausgewählten Boutiquen sowie Zugang zur Privilege Lounge.</p>',
 ],
 fr: [
 '<h2 class="s-FoMhWG">Horaires Fox Town 2027 et jours fériés</h2>',
 '<p>Fox Town est ouvert <strong>tous les jours de 11h00 à 19h00</strong>, dimanche compris. Les <strong>24 et 31 décembre</strong>, il ferme plus tôt : 11h00-17h00. Il est <strong>fermé</strong> le 1er janvier, le dimanche de Pâques (28 mars 2027), le 1er août, les 25 et 26 décembre.</p>',
 '<p>Horaires vérifiés le 23 décembre sur la <a href="https://www.foxtown.com/it/orari-di-apertura" rel="noopener">page officielle de Fox Town</a> : revérifiez-les avant de vous déplacer un jour férié.</p>',
 '<h2 class="s-FoMhWG">Fox Town Mendrisio : le plus grand outlet de luxe en Suisse</h2>',
 '<p><strong>Fox Town Factory Stores</strong> est le plus grand outlet de luxe en Suisse, inauguré en 1995 à Mendrisio (canton du Tessin) et aujourd\'hui parmi les destinations shopping les plus visitées d\'Europe avec plus de <strong>3 millions de visiteurs par an</strong>. Situé Via Angelo Maspoli 18, 6850 Mendrisio, à seulement 3 km du poste-frontière de Chiasso-Brogeda, il est facilement accessible depuis Côme (25 km), Varèse (30 km), Milan (60 km) et Lugano (20 km). L\'ensemble se déploie sur trois étages avec plus de <strong>160 boutiques</strong>, 15 restaurants, un casino et un service de conciergerie multilingue.</p>',
 '<h2 class="s-FoMhWG">Marques de luxe et remises permanentes</h2>',
 '<p>Fox Town abrite les marques de mode internationales les plus prestigieuses avec des remises de 30 à 70 % : Gucci, Prada, Burberry, Armani, Dolce & Gabbana, Bottega Veneta, Moncler, Tod\'s, Versace, Balenciaga, Valentino, Fendi et bien d\'autres. Pendant les soldes (janvier et juillet) et sur les collections de deux saisons précédentes, les remises peuvent atteindre 90 %.</p>',
 '<h2 class="s-FoMhWG">Horaires et comment s\'y rendre</h2>',
 '<p>Ouvert <strong>tous les jours de 11h00 à 19h00</strong>, dimanche compris. Fermé cinq jours par an : en 2027, le 1er janvier, le dimanche de Pâques (28 mars), le 1er août, les 25 et 26 décembre. Parking gratuit. En train : gare de Mendrisio San Martino (ligne TILO) à 800 m, navette gratuite toutes les 15 minutes. Aéroport de Milan Malpensa à 70 km (50 min en voiture), aéroport de Lugano Agno à 20 km.</p>',
 '<p>Tous les magasins acceptent CHF, EUR et cartes de crédit internationales. Les visiteurs non-résidents en Suisse peuvent demander le remboursement de la TVA suisse (taux de 8,1 %) pour tout achat supérieur à CHF 300 au guichet Tax Refund. La Fox Town Privilege Card gratuite offre des remises supplémentaires de 5-10 % dans des boutiques sélectionnées et l\'accès à la Privilege Lounge.</p>',
 ],
 },

 '/vita-in-ticino/ponti-2026-ticino': {
 it: [
 buildPontiHero('it'),
 `<p><strong>Cerchi il 2027?</strong> Date, giorni della settimana e ponti del prossimo anno sono nella pagina <a href="/giorni-festivi-ticino/">giorni festivi in Ticino</a>.</p>`,
 '<h2 class="s-FoMhWG">Calendario ponti 2026 in Ticino — 15 festività ufficiali</h2>',
 '<p>Il calendario dei <strong>ponti 2026 in Canton Ticino</strong> è particolarmente favorevole per i frontalieri: diverse festività infrasettimanali permettono long weekend di 3–4 giorni senza consumare troppe ferie. Le <strong>15 festività ufficiali</strong> del Canton Ticino (Legge concernente i giorni festivi ufficiali del 15 dicembre 2009) sono: Capodanno (giovedì 1/1), Epifania (martedì 6/1), San Giuseppe (giovedì 19/3), Lunedì di Pasqua (6 aprile), Festa del Lavoro (venerdì 1/5), Ascensione (giovedì 14 maggio), Lunedì di Pentecoste (25 maggio), Corpus Domini (giovedì 4 giugno), Santi Pietro e Paolo (lunedì 29 giugno), Festa nazionale svizzera (sabato 1/8), Assunzione (sabato 15/8), Ognissanti (domenica 1/11), Immacolata (martedì 8/12), Natale (venerdì 25/12) e Santo Stefano (sabato 26/12). Il Venerdì Santo e il 2 gennaio, festivi in molti cantoni d\'oltralpe, in Ticino sono giorni lavorativi.</p>',
 '<h2 class="s-FoMhWG">I migliori long weekend del 2026</h2>',
 '<p>Per i frontalieri i ponti più convenienti del 2026 sono: <strong>Capodanno</strong> (giovedì 1/1, ponte di 4 giorni con 1 giorno di ferie venerdì 2/1); <strong>Epifania</strong> (martedì 6/1, ponte di 4 giorni con 1 giorno di ferie lunedì 5/1); <strong>San Giuseppe</strong> (giovedì 19/3, ponte di 4 giorni con 1 giorno di ferie venerdì 20/3); <strong>Pasqua</strong> (sabato 4 → lunedì 6 aprile, long weekend automatico di 3 giorni); <strong>1° maggio</strong> (venerdì, long weekend automatico); <strong>Ascensione</strong> (giovedì 14 maggio, ponte di 4 giorni con 1 giorno di ferie venerdì 15); <strong>Pentecoste</strong> (sabato 23 → lunedì 25 maggio, long weekend automatico di 3 giorni); <strong>Corpus Domini</strong> (giovedì 4 giugno, ponte di 4 giorni con 1 giorno di ferie venerdì 5); <strong>Santi Pietro e Paolo</strong> (sabato 27 → lunedì 29 giugno, long weekend automatico di 3 giorni); <strong>Immacolata</strong> (martedì 8/12, ponte di 4 giorni con 1 giorno di ferie lunedì 7/12); <strong>Natale</strong> (venerdì 25 + sabato 26 + domenica 27 dicembre, long weekend automatico di 3 giorni). Nel 2026 Festa nazionale svizzera (1/8), Assunzione (15/8), Ognissanti (1/11) e Santo Stefano (26/12) cadono nel weekend e non generano un ponte.</p>',
 '<h2 class="s-FoMhWG">Differenze tra calendario svizzero e italiano</h2>',
 '<p>Il calendario festivo svizzero differisce da quello italiano su <strong>otto giorni</strong>. Sono festività <strong>solo in Ticino</strong> (non in Italia): San Giuseppe (19/3), Ascensione (14/5), Lunedì di Pentecoste (25/5), Corpus Domini (4/6), Santi Pietro e Paolo (29/6) e Festa nazionale svizzera (1/8). Sono festività <strong>solo in Italia</strong> (non in Svizzera): 25 aprile (Festa della Liberazione) e 2 giugno (Festa della Repubblica). L\'Immacolata (8/12) non è festivo federale svizzero ma è festivo cantonale in Ticino. Il frontaliere segue il calendario del paese di lavoro (Svizzera) per ferie, indennità e festivi pagati; per le spese familiari in Italia (scuole, visite mediche, banche, pubblica amministrazione) deve invece tenere conto del calendario italiano. In caso di malattia o infortunio durante un giorno rosso italiano ma lavorativo svizzero, si applicano le regole del datore di lavoro svizzero e del CCL di settore.</p>',
 '<h2 class="s-FoMhWG">Chiusure dogana e traffico previsto</h2>',
 `<p>Le <strong>dogane tra Italia e Svizzera</strong> restano sempre aperte (autostradali 24/7, secondarie con orari differenziati) ma subiscono forti picchi di traffico nei weekend lunghi. Giornate di massimo traffico previste nel 2026: venerdì 3 aprile (ritorno vacanze pasquali), lunedì 6 aprile (ritorno in Italia), venerdì 1 maggio, giovedì 14 maggio (partenza Ascensione), lunedì 18 maggio (rientro), venerdì 31 luglio (partenza vacanze estive), venerdì 7 agosto (massimo esodo), mercoledì 23 dicembre (partenza Natale). In queste date conviene evitare le ore più cariche e guardare, prima di partire, l’ultima attesa misurata nella nostra pagina <em>Tempi attesa dogana</em>. ${BORDER_WAIT_CADENCE.it}</p>`,
 '<h2 class="s-FoMhWG">Stipendio frontaliere e festività</h2>',
 '<p>Lo <strong>stipendio del frontaliere</strong> non subisce decurtazioni per le festività svizzere: il salario mensile è calcolato sul lordo annuo che include già le giornate festive pagate (le 15 festività ufficiali ticinesi, 11 delle quali nel 2026 cadono in giorni feriali). In busta paga (Lohnabrechnung) i giorni festivi non appaiono come voce separata. Eventuali straordinari prestati in giornate festive sono pagati con maggiorazione del <strong>50–100 %</strong> a seconda del contratto collettivo di lavoro (CCL) o del contratto individuale: verificare sempre l\'articolo specifico del proprio CCL settoriale. La 13ª mensilità è prassi consolidata in molti settori (banche, assicurazioni, pubblica amministrazione, gran parte dell\'industria); la 14ª è rara in Svizzera.</p>',
 ],
 en: [
 buildPontiHero('en'),
 "<p class=\"s-3DDKBR\"><strong>Looking for 2027?</strong> Next year's dates, weekdays and long weekends are on the page <a class=\"s-U9K6Vf\" href=\"https://frontaliereticino.ch/en/public-holidays-ticino/\">public holidays in Ticino</a>.</p>",
 '<h2 class="s-FoMhWG">2026 public holidays calendar in Ticino — 15 official days</h2>',
 '<p>The <strong>2026 public holiday calendar in Canton Ticino</strong> is particularly favourable for cross-border workers: several midweek holidays create 3–4 day long weekends without burning much annual leave. Ticino officially recognises <strong>15 public holidays</strong> (cantonal law of 15 December 2009): New Year (Thu 1/1), Epiphany (Tue 6/1), St Joseph\'s Day (Thu 19/3), Easter Monday (6 April), Labour Day (Fri 1/5), Ascension (Thu 14 May), Whit Monday (25 May), Corpus Christi (Thu 4 June), Saints Peter and Paul (Mon 29 June), Swiss National Day (Sat 1/8), Assumption (Sat 15/8), All Saints (Sun 1/11), Immaculate Conception (Tue 8/12), Christmas (Fri 25/12) and St Stephen\'s Day (Sat 26/12). Good Friday and 2 January, holidays in many German-speaking cantons, are working days in Ticino.</p>',
 '<p>The most rewarding 2026 bridges for cross-border workers: New Year (Thu 1/1 + 1 day leave Fri 2/1, 4 days); Epiphany (Tue 6/1, 4-day bridge with 1 day leave on Mon 5/1); St Joseph (Thu 19/3 + 1 day leave Fri 20/3); Easter (Sat 4 → Mon 6 April, automatic 3 days); 1 May (Fri, automatic long weekend); Ascension (Thu 14 May + 1 day leave Fri 15); Pentecost (Sat 23 → Mon 25 May, automatic 3 days); Corpus Christi (Thu 4 June + 1 day leave Fri 5); Saints Peter and Paul (Sat 27 → Mon 29 June, automatic 3 days); Immaculate Conception (Tue 8/12 + 1 day leave Mon 7/12); Christmas (Fri 25 + Sat 26 + Sun 27 Dec, automatic 3 days). Swiss National Day, Assumption, All Saints and St Stephen\'s Day fall on a weekend in 2026 and do not produce a bridge.</p>',
 '<h2 class="s-FoMhWG">Differences with the Italian calendar</h2>',
 '<p>The Swiss holiday calendar differs from the Italian one on <strong>eight days</strong>. Observed only in Ticino (not in Italy): St Joseph\'s Day (19/3), Ascension (14/5), Whit Monday (25/5), Corpus Christi (4/6), Saints Peter and Paul (29/6) and Swiss National Day (1/8). Observed only in Italy (not in Switzerland): 25 April (Liberation Day) and 2 June (Republic Day). Immaculate Conception (8/12) is not a federal Swiss holiday but is recognised in Ticino. A cross-border worker follows the work-country calendar (Switzerland) for paid time off, holiday allowances and overtime premiums, but must plan family logistics in Italy (schools, doctors, banks, public offices) against the Italian calendar — the two diverge on enough days each year to matter for school pick-ups and bank deadlines.</p>',
 '<h2 class="s-FoMhWG">Border crossings and traffic outlook</h2>',
 `<p>The Italy–Switzerland border crossings stay open 24/7 on motorways and operate reduced hours on secondary roads, but they see severe traffic spikes on long-weekend Fridays and return Mondays. Peak traffic days for 2026: Fri 3 April (Easter departure), Mon 6 April (Easter return), Fri 1 May, Thu 14 May (Ascension departure), Mon 18 May (return), Fri 31 July (summer-holiday start), Fri 7 August (peak exodus) and Wed 23 December (Christmas departure). On those days, avoid the busiest hours and check the latest measured wait on our <em>Border wait times</em> page before you leave. ${BORDER_WAIT_CADENCE.en} Chiasso-Brogeda, Stabio-Gaggiolo and Ponte Tresa carry the most traffic; a smaller crossing such as Oria-Gandria can be an alternative if it suits your route.</p>`,
 '<h2 class="s-FoMhWG">Salary, overtime and holiday pay</h2>',
 '<p>Swiss salaries are <strong>not reduced</strong> on public holidays — the monthly salary already includes the gross annual figure with Ticino\'s 15 official holidays (11 of them on weekdays in 2026). Paid holidays do not appear as a separate line item on the Lohnabrechnung (payslip). Overtime worked on a public holiday is paid at a <strong>50–100% premium</strong> depending on the collective labour agreement (CCL) or individual contract — always check the specific article of your sector CCL before agreeing to work a festivo. The 13th-month salary is standard practice across banks, insurance, public administration and most industrial sectors; a 14th month is rare in Switzerland and usually replaced by performance bonuses or profit-share schemes.</p>',
 ],
 de: [
 buildPontiHero('de'),
 "<p class=\"s-3DDKBR\"><strong>Sie suchen 2027?</strong> Daten, Wochentage und Brückentage des nächsten Jahres stehen auf der Seite <a class=\"s-U9K6Vf\" href=\"https://frontaliereticino.ch/de/feiertage-tessin/\">Feiertage im Tessin</a>.</p>",
 '<h2 class="s-FoMhWG">Feiertage 2026 im Tessin — 15 offizielle Tage</h2>',
 '<p>Der <strong>Feiertagskalender 2026 im Tessin</strong> ist für Grenzgänger besonders günstig: mehrere Feiertage fallen unter der Woche und ermöglichen 3–4-tägige verlängerte Wochenenden ohne grossen Urlaubsabzug. Das Tessin erkennt <strong>15 offizielle Feiertage</strong> an (kantonales Gesetz vom 15. Dezember 2009): Neujahr (Do 1.1.), Dreikönigstag (Di 6.1.), Josefstag (Do 19.3.), Ostermontag (6.4.), Tag der Arbeit (Fr 1.5.), Auffahrt (Do 14.5.), Pfingstmontag (25.5.), Fronleichnam (Do 4.6.), Peter und Paul (Mo 29.6.), Schweizer Bundesfeier (Sa 1.8.), Mariä Himmelfahrt (Sa 15.8.), Allerheiligen (So 1.11.), Mariä Empfängnis (Di 8.12.), Weihnachten (Fr 25.12.) und Stephanstag (Sa 26.12.). Karfreitag und Berchtoldstag, in vielen Deutschschweizer Kantonen Feiertage, sind im Tessin Arbeitstage.</p>',
 '<p>Beste Brückentage 2026 für Grenzgänger: Neujahr (Do 1.1. + 1 Urlaubstag Fr 2.1., 4 Tage); Dreikönigstag (Di 6.1. + 1 Urlaubstag Mo 5.1.); Josefstag (Do 19.3. + 1 Urlaubstag Fr 20.3.); Ostern (Sa 4. → Mo 6.4., automatisch 3 Tage); 1. Mai (Fr, automatisch); Auffahrt (Do 14.5. + 1 Urlaubstag Fr 15.5.); Pfingsten (Sa 23. → Mo 25.5.); Fronleichnam (Do 4.6. + 1 Urlaubstag Fr 5.6.); Peter und Paul (Sa 27. → Mo 29.6., automatisch 3 Tage); Mariä Empfängnis (Di 8.12. + Mo 7.12. Urlaub); Weihnachten (Fr 25. + Sa 26. + So 27.12.). Bundesfeier (1.8.), Mariä Himmelfahrt (15.8.), Allerheiligen (1.11.) und Stephanstag (26.12.) fallen 2026 aufs Wochenende.</p>',
 '<h2 class="s-FoMhWG">Unterschiede zum italienischen Kalender</h2>',
 '<p>Der Schweizer Feiertagskalender unterscheidet sich vom italienischen an <strong>acht Tagen</strong>. Nur im Tessin (nicht in Italien): Josefstag (19.3.), Auffahrt (14.5.), Pfingstmontag (25.5.), Fronleichnam (4.6.), Peter und Paul (29.6.) und Schweizer Bundesfeier (1.8.). Nur in Italien (nicht in der Schweiz): 25. April (Befreiungstag) und 2. Juni (Tag der Republik). Mariä Empfängnis (8.12.) ist kein eidgenössischer Feiertag, im Tessin aber anerkannt. Grenzgänger richten sich für Lohn, Urlaub und Feiertagszuschläge nach dem Arbeitsland (Schweiz), müssen aber Familienlogistik in Italien (Schulen, Arztpraxen, Banken, Behörden) nach dem italienischen Kalender planen — die beiden divergieren an genügend Tagen pro Jahr, um Schulabholungen und Banküberweisungen zu beeinflussen.</p>',
 '<h2 class="s-FoMhWG">Grenzübergänge und Verkehrsprognose</h2>',
 `<p>Die Grenzübergänge zwischen Italien und der Schweiz bleiben rund um die Uhr offen (Autobahnen 24/7, Nebenstrassen mit reduzierten Zeiten), aber an Freitagen vor langen Wochenenden und an Rückreisemontagen kommt es zu starken Staus. Hauptverkehrstage 2026: Fr 3. April (Osterstart), Mo 6. April (Osterrückkehr), Fr 1. Mai, Do 14. Mai (Auffahrt), Mo 18. Mai (Rückkehr), Fr 31. Juli (Sommerferienstart), Fr 7. August (Hauptexodus) und Mi 23. Dezember (Weihnachtsstart). An diesen Tagen die stärksten Stunden meiden und vor der Abfahrt die letzte gemessene Wartezeit auf unserer Seite <em>Grenzwartezeiten</em> prüfen. ${BORDER_WAIT_CADENCE.de} Chiasso-Brogeda, Stabio-Gaggiolo und Ponte Tresa tragen den meisten Verkehr; ein kleinerer Übergang wie Oria-Gandria kann eine Alternative sein, wenn er zur Route passt.</p>`,
 '<h2 class="s-FoMhWG">Lohn, Überstunden und Feiertagszuschläge</h2>',
 '<p>Schweizer Löhne werden an Feiertagen <strong>nicht gekürzt</strong> — sie sind bereits im Jahresbruttolohn enthalten (die 15 offiziellen Tessiner Feiertage, 2026 davon 11 an Werktagen). Bezahlte Feiertage erscheinen nicht als separate Position auf der Lohnabrechnung. Überstunden an einem Feiertag werden je nach Gesamtarbeitsvertrag (GAV) oder individuellem Vertrag mit einem <strong>50–100 %-Zuschlag</strong> vergütet — vor Zustimmung zum Festtagseinsatz immer den spezifischen GAV-Artikel des Branchen-CCL prüfen. Der 13. Monatslohn ist in Banken, Versicherungen, öffentlicher Verwaltung und im grössten Teil der Industrie Standard; ein 14. Monat ist in der Schweiz selten und wird meist durch Boni oder Erfolgsbeteiligung ersetzt.</p>',
 ],
 fr: [
 buildPontiHero('fr'),
 "<p class=\"s-3DDKBR\"><strong>Vous cherchez 2027 ?</strong> Les dates, les jours de la semaine et les ponts de l'an prochain sont sur la page <a class=\"s-U9K6Vf\" href=\"https://frontaliereticino.ch/fr/jours-feries-tessin/\">jours fériés au Tessin</a>.</p>",
 '<h2 class="s-FoMhWG">Jours fériés 2026 au Tessin — 15 jours officiels</h2>',
 '<p>Le <strong>calendrier des jours fériés 2026 au Tessin</strong> est particulièrement favorable aux frontaliers : plusieurs fêtes tombent en milieu de semaine et permettent des longs week-ends de 3–4 jours sans trop entamer les congés annuels. Le Tessin reconnaît <strong>15 jours fériés officiels</strong> (loi cantonale du 15 décembre 2009) : Jour de l\'An (jeu 1/1), Épiphanie (mar 6/1), Saint-Joseph (jeu 19/3), Lundi de Pâques (6/4), Fête du Travail (ven 1/5), Ascension (jeu 14/5), Lundi de Pentecôte (25/5), Fête-Dieu (jeu 4/6), Saints Pierre et Paul (lun 29/6), Fête nationale suisse (sam 1/8), Assomption (sam 15/8), Toussaint (dim 1/11), Immaculée Conception (mar 8/12), Noël (ven 25/12) et Saint-Étienne (sam 26/12). Le Vendredi saint et le 2 janvier, fériés dans de nombreux cantons alémaniques, sont ouvrés au Tessin.</p>',
 '<p>Les ponts les plus rentables 2026 : Nouvel An (jeu 1/1 + 1 congé ven 2/1, 4 jours) ; Épiphanie (mar 6/1 + 1 jour de congé lun 5/1) ; Saint-Joseph (jeu 19/3 + 1 congé ven 20/3) ; Pâques (sam 4 → lun 6 avril, 3 jours automatiques) ; 1er mai (ven, automatique) ; Ascension (jeu 14/5 + 1 congé ven 15) ; Pentecôte (sam 23 → lun 25 mai) ; Fête-Dieu (jeu 4/6 + 1 congé ven 5) ; Saints Pierre et Paul (sam 27 → lun 29 juin, 3 jours automatiques) ; Immaculée (mar 8/12 + 1 congé lun 7/12) ; Noël (ven 25 + sam 26 + dim 27 décembre). Fête nationale suisse, Assomption, Toussaint et Saint-Étienne tombent en week-end en 2026.</p>',
 '<h2 class="s-FoMhWG">Différences avec le calendrier italien</h2>',
 '<p>Le calendrier suisse diffère de l\'italien sur <strong>huit jours</strong>. Fériés uniquement au Tessin (pas en Italie) : Saint-Joseph (19/3), Ascension (14/5), Lundi de Pentecôte (25/5), Fête-Dieu (4/6), Saints Pierre et Paul (29/6) et Fête nationale suisse (1/8). Fériés uniquement en Italie (pas en Suisse) : 25 avril (Libération) et 2 juin (République). L\'Immaculée Conception (8/12) n\'est pas un férié fédéral suisse, mais l\'est au Tessin. Un frontalier suit le calendrier du pays de travail (Suisse) pour ses congés, indemnités et primes de jour férié, mais doit planifier la logistique familiale en Italie (écoles, médecins, banques, administrations) sur le calendrier italien — les deux divergent sur suffisamment de jours par an pour affecter les sorties d\'école et les virements bancaires.</p>',
 '<h2 class="s-FoMhWG">Passages de frontière et prévisions de trafic</h2>',
 `<p>Les passages de frontière entre l\'Italie et la Suisse restent ouverts 24h/24 sur autoroute et fonctionnent à horaires réduits sur les routes secondaires, mais connaissent des pics de trafic intenses les vendredis avant un long week-end et les lundis de retour. Journées de pic 2026 : ven 3 avril (départ Pâques), lun 6 avril (retour), ven 1er mai, jeu 14 mai (départ Ascension), lun 18 mai (retour), ven 31 juillet (départ vacances d\'été), ven 7 août (exode maximal) et mer 23 décembre (départ Noël). Ces jours-là, évitez les heures les plus chargées et regardez avant de partir la dernière attente mesurée sur notre page <em>Temps d\'attente frontière</em>. ${BORDER_WAIT_CADENCE.fr} Chiasso-Brogeda, Stabio-Gaggiolo et Ponte Tresa concentrent le plus de trafic ; un passage plus petit comme Oria-Gandria peut être une alternative s’il convient à votre trajet.</p>`,
 '<h2 class="s-FoMhWG">Salaire, heures supplémentaires et primes de jour férié</h2>',
 '<p>Les salaires suisses <strong>ne sont pas réduits</strong> les jours fériés — ils intègrent déjà le brut annuel avec les 15 jours fériés officiels du Tessin (11 en semaine en 2026). Les fériés payés n\'apparaissent pas comme ligne séparée sur la Lohnabrechnung (fiche de paie). Les heures supplémentaires effectuées un jour férié sont majorées de <strong>50–100 %</strong> selon la convention collective de travail (CCT) ou le contrat individuel — toujours vérifier l\'article spécifique de la CCT de votre secteur avant d\'accepter de travailler un jour férié. Le 13ème mois est la norme dans les banques, assurances, administration publique et la majeure partie de l\'industrie ; un 14ème mois est rare en Suisse, généralement remplacé par des bonus ou de l\'intéressement.</p>',
 ],
 },

 '/vita-in-ticino/vacanze-scolastiche-ticino-2026': {
 it: [
 buildSchoolCalendarHero('it'),
 renderSchoolCalendarSource('it', 2026),
 renderSchoolYearLinks('it', 2026),
 '<h2 class="s-FoMhWG">Calendario scolastico Ticino 2026-2027</h2>',
 '<p>Il calendario delle <strong>vacanze scolastiche in Canton Ticino</strong> è stabilito ogni anno dal <em>Dipartimento dell\'educazione, della cultura e dello sport (DECS)</em> e pubblicato sul sito ti.ch/decs. Si applica alle <strong>scuole dell\'infanzia (3-6 anni), elementari (6-11 anni), medie (11-15 anni)</strong> pubbliche del cantone. Le scuole private seguono generalmente lo stesso calendario ma possono avere deviazioni di 1-2 giorni comunicate ai genitori a inizio anno. Le scuole italiane di confine (Como, Varese, Valtellina) hanno un calendario completamente diverso: chi ha figli divisi tra sistemi svizzero e italiano deve pianificare con attenzione ferie e custodia alternativa.</p>',
 '<h2 class="s-FoMhWG">Date vacanze 2026-2027</h2>',
 '<p>Per l\'anno scolastico <strong>2026-2027</strong> le date ufficiali DECS in Canton Ticino sono: <strong>inizio anno scolastico</strong> lunedì 31 agosto 2026; <strong>vacanze autunnali</strong> da sabato 31 ottobre a domenica 8 novembre 2026; <strong>vacanze di Natale</strong> da giovedì 24 dicembre 2026 a mercoledì 6 gennaio 2027; <strong>vacanze di carnevale</strong> da sabato 6 a domenica 14 febbraio 2027; <strong>vacanze di Pasqua</strong> da venerdì 26 marzo a domenica 4 aprile 2027; <strong>Ascensione</strong> giovedì 6 maggio 2027, con ponte fino a domenica 9 maggio (venerdì 7 maggio è giorno di vacanza); <strong>Lunedì di Pentecoste</strong> 17 maggio 2027; <strong>Corpus Domini</strong> giovedì 27 maggio 2027; <strong>fine anno scolastico</strong> mercoledì 16 giugno 2027. Le vacanze estive iniziano da giovedì 17 giugno 2027. Sono inoltre giorni di scuola chiusa l\'Immacolata (martedì 8 dicembre 2026) e San Giuseppe (venerdì 19 marzo 2027).</p>',
 `<div class="ad-unit">${adSlotHtml('ARTICLE_INLINE_MOBILE')}</div>`,
 '<h2 class="s-FoMhWG">Scuole dell\'infanzia (SI)</h2>',
 '<p>Le <strong>scuole dell\'infanzia ticinesi</strong> seguono il calendario delle elementari con alcune differenze: inizio più graduale a settembre (prime due settimane "inserimento progressivo"), chiusura estiva anticipata di circa 1 settimana rispetto alle elementari, pausa pranzo più strutturata. Gli orari standard sono 8:30-16:00 lunedì-venerdì con mensa interna facoltativa. Per i genitori frontalieri che lavorano orari lunghi sono disponibili <strong>centri extra-scolastici</strong> e <strong>doposcuola comunali</strong> aperti fino alle 18:00 (tariffa variabile da CHF 5 a CHF 25/giorno in base al reddito). Alcuni Comuni (Lugano, Bellinzona, Mendrisio, Chiasso) offrono anche servizio di <em>colonie diurne</em> durante le vacanze estive (8:00-17:00, CHF 20-40/giorno con pranzo).</p>',
 '<h2 class="s-FoMhWG">Mensa, trasporti e assicurazione scolastica</h2>',
 '<p>La <strong>mensa scolastica</strong> in Ticino costa circa CHF 8-12 per pasto e viene sussidiata per famiglie a basso reddito (richiedere alla direzione scolastica). Il <strong>trasporto scolastico</strong> è organizzato dal Comune di residenza per chi abita a più di 2 km dalla scuola (elementari) o 3 km (medie): bus gialli scolastici gratuiti o abbonamento TILO/ARCobaleno a prezzo ridotto. L\'<strong>assicurazione scolastica obbligatoria</strong> (RC + infortuni) è inclusa nella tassa comunale (CHF 30-80/anno) e copre anche gli spostamenti casa-scuola e le attività sportive. Materiale didattico e libri sono gratuiti fino alla 5ª elementare; dalle medie in poi è necessario acquistare alcuni volumi personalmente.</p>',
 '<h2 class="s-FoMhWG">Iscrizione: requisiti e scadenze</h2>',
 '<p>Per iscrivere un figlio alla scuola pubblica ticinese servono: <strong>residenza del bambino in Canton Ticino</strong> (quindi solo per frontalieri con permesso B, non G), certificato di nascita, documenti di identità dei genitori, certificato vaccinale. Le iscrizioni aprono in <strong>gennaio-febbraio</strong> per l\'anno scolastico successivo con scadenza entro il 31 marzo. Per i figli di frontalieri con permesso G la situazione è più complessa: le scuole svizzere non sono obbligate ad ammettere alunni residenti in Italia, salvo accordi specifici di confine o iscrizione a scuole private. Esistono <strong>scuole bilingui italo-svizzere</strong> a pagamento (SEL Sorengo, Liceo di Lugano) con retta annuale: chiedi alla scuola la retta e le condizioni per chi abita in Italia.</p>',
 '<h2 class="s-FoMhWG">Calendario italiano per figli oltre confine</h2>',
 '<p>Per confronto, il calendario scolastico <strong>italiano (Lombardia, Piemonte)</strong> 2026-2027 prevede: inizio anno 14 settembre 2026, vacanze di Natale 24 dicembre - 6 gennaio, carnevale 15-17 febbraio 2027, Pasqua 25 marzo - 6 aprile 2027, fine anno 10 giugno 2027. Le vacanze estive italiane sono leggermente più lunghe (quasi 12 settimane contro le ~11 svizzere). La mancanza di vacanze autunnali italiane è compensata da numerosi ponti festivi primaverili. Per famiglie divise tra i due sistemi è consigliabile consultare in anticipo il calendario USR (Ufficio Scolastico Regionale) competente e il calendario DECS ticinese per identificare finestre di ferie comuni.</p>',
 `<div class="ad-unit">${adSlotHtml('ARTICLE_END_MULTIPLEX')}</div>`,
 ],
 en: [
 buildSchoolCalendarHero('en'),
 renderSchoolCalendarSource('en', 2026),
 renderSchoolYearLinks('en', 2026),
 '<h2 class="s-FoMhWG">Ticino school calendar 2026-2027</h2>',
 '<p>The <strong>school holiday calendar in Canton Ticino</strong> is set annually by the Department of Education, Culture and Sport (DECS) and applies to public kindergartens (ages 3-6), primary schools (6-11) and lower secondary schools (11-15). Private schools generally follow the same calendar with 1-2 day deviations.</p>',
 '<h2 class="s-FoMhWG">2026-2027 holiday dates</h2>',
 '<p>For the 2026-2027 school year the official DECS dates in Canton Ticino are: school start Monday 31 August 2026; autumn break Saturday 31 October - Sunday 8 November 2026; Christmas holidays Thursday 24 December 2026 - Wednesday 6 January 2027; carnival Saturday 6 - Sunday 14 February 2027; Easter Friday 26 March - Sunday 4 April 2027; Ascension Thursday 6 May 2027 with a long weekend to Sunday 9 May (Friday 7 May is a day off); Whit Monday 17 May 2027; Corpus Christi Thursday 27 May 2027; end of school year Wednesday 16 June 2027. Summer holidays start on Thursday 17 June 2027. The Immaculate Conception (Tuesday 8 December 2026) and St Joseph (Friday 19 March 2027) are additional days off.</p>',
 `<div class="ad-unit">${adSlotHtml('ARTICLE_INLINE_MOBILE')}</div>`,
 '<h2 class="s-FoMhWG">Enrolment and cost</h2>',
 '<p>To enrol a child in a Ticino public school the child must be resident in Ticino (so only for B-permit cross-border workers, not G). Enrolment opens in January-February. For G-permit children there are bilingual private schools (SEL Sorengo, Liceo di Lugano) that charge annual fees: ask the school for the amount and the conditions for people living in Italy.</p>',
 `<div class="ad-unit">${adSlotHtml('ARTICLE_END_MULTIPLEX')}</div>`,
 ],
 de: [
 buildSchoolCalendarHero('de'),
 renderSchoolCalendarSource('de', 2026),
 renderSchoolYearLinks('de', 2026),
 '<h2 class="s-FoMhWG">Schulkalender Tessin 2026-2027</h2>',
 '<p>Der <strong>Schulferienkalender im Kanton Tessin</strong> wird jährlich vom Departement für Bildung, Kultur und Sport (DECS) festgelegt und gilt für öffentliche Kindergärten (3-6 Jahre), Primar- (6-11) und Sekundarschulen (11-15). Privatschulen folgen im Allgemeinen demselben Kalender mit Abweichungen von 1-2 Tagen.</p>',
 '<h2 class="s-FoMhWG">Ferientermine 2026-2027</h2>',
 '<p>Für das Schuljahr 2026-2027 gelten folgende offizielle DECS-Daten im Kanton Tessin: Schulbeginn Montag 31. August 2026; Herbstferien Samstag 31. Oktober - Sonntag 8. November 2026; Weihnachtsferien Donnerstag 24. Dezember 2026 - Mittwoch 6. Januar 2027; Fasnacht Samstag 6. - Sonntag 14. Februar 2027; Osterferien Freitag 26. März - Sonntag 4. April 2027; Auffahrt Donnerstag 6. Mai 2027 mit Brücke bis Sonntag 9. Mai (Freitag 7. Mai ist schulfrei); Pfingstmontag 17. Mai 2027; Fronleichnam Donnerstag 27. Mai 2027; Schulende Mittwoch 16. Juni 2027. Die Sommerferien beginnen am Donnerstag 17. Juni 2027. Schulfrei sind ausserdem Mariä Empfängnis (Dienstag 8. Dezember 2026) und Josephstag (Freitag 19. März 2027).</p>',
 `<div class="ad-unit">${adSlotHtml('ARTICLE_INLINE_MOBILE')}</div>`,
 '<h2 class="s-FoMhWG">Anmeldung und Kosten</h2>',
 '<p>Für die Anmeldung an einer öffentlichen Tessiner Schule muss das Kind im Tessin wohnhaft sein (also nur für Grenzgänger mit B-Bewilligung, nicht G). Die Anmeldung öffnet im Januar-Februar. Für G-Kinder gibt es zweisprachige Privatschulen (SEL Sorengo, Liceo di Lugano) mit Jahresgebühren: Fragen Sie die Schule nach dem Betrag und den Bedingungen für Personen mit Wohnsitz in Italien.</p>',
 `<div class="ad-unit">${adSlotHtml('ARTICLE_END_MULTIPLEX')}</div>`,
 ],
 fr: [
 buildSchoolCalendarHero('fr'),
 renderSchoolCalendarSource('fr', 2026),
 renderSchoolYearLinks('fr', 2026),
 '<h2 class="s-FoMhWG">Calendrier scolaire Tessin 2026-2027</h2>',
 '<p>Le <strong>calendrier des vacances scolaires au Tessin</strong> est fixé annuellement par le Département de l\'éducation, de la culture et du sport (DECS) et s\'applique aux écoles maternelles publiques (3-6 ans), primaires (6-11 ans) et secondaires (11-15 ans). Les écoles privées suivent généralement le même calendrier avec 1-2 jours d\'écart.</p>',
 '<h2 class="s-FoMhWG">Dates de vacances 2026-2027</h2>',
 '<p>Pour l\'année scolaire 2026-2027 les dates officielles DECS au Tessin sont : rentrée lundi 31 août 2026 ; vacances d\'automne samedi 31 octobre - dimanche 8 novembre 2026 ; vacances de Noël jeudi 24 décembre 2026 - mercredi 6 janvier 2027 ; carnaval samedi 6 - dimanche 14 février 2027 ; Pâques vendredi 26 mars - dimanche 4 avril 2027 ; Ascension jeudi 6 mai 2027 avec pont jusqu\'au dimanche 9 mai (vendredi 7 mai est un jour de congé) ; lundi de Pentecôte 17 mai 2027 ; Fête-Dieu jeudi 27 mai 2027 ; fin de l\'année mercredi 16 juin 2027. Les vacances d\'été commencent le jeudi 17 juin 2027. L\'Immaculée Conception (mardi 8 décembre 2026) et la Saint-Joseph (vendredi 19 mars 2027) sont aussi des jours sans école.</p>',
 `<div class="ad-unit">${adSlotHtml('ARTICLE_INLINE_MOBILE')}</div>`,
 '<h2 class="s-FoMhWG">Inscription et coûts</h2>',
 '<p>Pour inscrire un enfant à l\'école publique tessinoise, l\'enfant doit résider au Tessin (donc uniquement pour les frontaliers avec permis B, pas G). Les inscriptions ouvrent en janvier-février. Pour les enfants de frontaliers G, il existe des écoles privées bilingues (SEL Sorengo, Liceo di Lugano) avec des frais annuels : demandez à l\'école le montant et les conditions pour qui habite en Italie.</p>',
 `<div class="ad-unit">${adSlotHtml('ARTICLE_END_MULTIPLEX')}</div>`,
 ],
 },

 // ── Sprint 2 pillar pages (IT + EN/DE/FR editorial) ────────────
 '/tasse-e-pensione/tasse-svizzere-frontalieri': {
 it: [
 '<h2 class="s-FoMhWG">Come funzionano le tasse svizzere per un frontaliere italiano</h2>',
 "<p>Per i nuovi frontalieri fiscali che soddisfano la definizione dell'accordo Italia-Svizzera del 2020, la Svizzera applica l'80% dell'aliquota ordinaria alla fonte e l'Italia tassa il reddito con credito per l'imposta svizzera. Il regime transitorio dell'articolo 9 riguarda chi soddisfa i requisiti storici. La franchigia italiana di 10.000 € dipende dall'articolo 4 della legge 83/2023 e dai requisiti individuali; la data di assunzione da sola non basta.</p>",
 "<h2 class=\"s-FoMhWG\">Accordo fiscale Italia-Svizzera del 2020: chi paga cosa nel 2026</h2>",
 '<p>È vecchio frontaliere chi ha lavorato come dipendente in Ticino, nei Grigioni o in Vallese, anche per poco, tra il 31 dicembre 2018 e il 17 luglio 2023, abitando in un comune italiano che il Cantone di lavoro riconosceva allora come di confine e rientrando di regola ogni giorno. Anche oggi deve abitare in un comune dell’elenco e rientrare di regola ogni giorno; sono ammessi fino a 45 giorni l’anno senza rientro per motivi di lavoro. Il reddito di lavoro svizzero resta tassato esclusivamente in Svizzera. Il 2033 riguarda la fine della compensazione del 40% versata dalla Svizzera all’Italia, non la fine della tassazione esclusiva. Per i nuovi frontalieri che soddisfano i requisiti territoriali e di rientro dell’accordo, la Svizzera applica l’80% dell’ordinaria imposta alla fonte e l’Italia tassa il reddito riconoscendo il credito per le imposte svizzere. L’80% non è una ripartizione del reddito tra Stati. Chi vive fuori dalla fascia dei Comuni ammessi non beneficia automaticamente di questa aliquota ridotta. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte: AFC, accordo e FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Aliquote alla fonte Ticino 2026 — esempi pratici</h2>',
 "<p>Le tariffe dipendono dalla tabella ufficiale applicabile, dal reddito e dalla situazione personale. Per i nuovi frontalieri fiscali qualificati si applica l'80% dell'aliquota ordinaria; il regime transitorio utilizza tariffe distinte. Consulta il tariffario 2026 del Canton Ticino prima di stimare il netto, senza basarti su esempi salariali generici. <a href=\"https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte\">Tabelle ufficiali</a>.</p>",
 '<h2 class="s-FoMhWG">Dichiarazione redditi in Italia e credito d\'imposta</h2>',
 "<p>Chi è soggetto a imposizione italiana dichiara il reddito secondo le istruzioni dell'Agenzia delle Entrate e può chiedere il credito per le imposte svizzere nei limiti previsti. La franchigia di 10.000 € spetta solo ai redditi qualificati dall'articolo 4 della legge 83/2023. Verifica i quadri e gli importi applicabili con le istruzioni vigenti.</p>",
 '<h2 class="s-FoMhWG">Cantone Ticino vs altri cantoni frontalieri</h2>',
 "<p>Usa il <a class=\"s-IjpSYt\" href=\"/calcola-stipendio/\">calcolatore stipendio frontaliere</a> come stima, inserendo il tuo status fiscale documentato e i dati personali. Il risultato non sostituisce il tariffario ufficiale o il calcolo italiano; la franchigia di 10.000 € e le detrazioni non sono automatiche per tutti.</p>",
 '<p class="s-tTvoK-">Fonti ufficiali: <a class="s-OsohZU" href="https://www.estv.admin.ch/it" rel="noopener">Amministrazione federale delle contribuzioni (AFC)</a> · <a class="s-OsohZU" href="https://www4.ti.ch/dfe/dc/division" rel="noopener">Divisione contribuzioni Canton Ticino</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it/portale/" rel="noopener">Agenzia delle Entrate</a>.</p>',
 ],
 en: [
 '<h2 class="s-FoMhWG">How Swiss taxes work for Italian cross-border workers</h2>',
 "<p>For new fiscal frontier workers who meet the 2020 Italy-Switzerland agreement's definition, Switzerland withholds 80% of the ordinary source-tax rate and Italy taxes the income with credit for Swiss tax. Article 9's transitional regime applies only to workers who meet its historical criteria. The Italian €10,000 exemption depends on Article 4 of Law 83/2023 and individual eligibility; hiring date alone is not enough.</p>",
 "<h2 class=\"s-FoMhWG\">The 2020 Italy-Switzerland tax agreement: who pays what in 2026</h2>",
 '<p>You count as an “old” cross-border worker if you were employed in Ticino, Graubünden or Valais, even briefly, between 31 December 2018 and 17 July 2023 while living in an Italian municipality that the canton where you worked recognised as a border municipality at the time and, as a rule, returning home every day. You must still live in a listed municipality and, as a rule, return home daily; up to 45 days a year without returning are allowed for work reasons. Swiss employment income remains taxable exclusively in Switzerland. The 2033 deadline ends the 40% compensation paid by Switzerland to Italy, not exclusive Swiss taxation. For new workers meeting the agreement’s residence and return requirements, Switzerland levies 80% of the ordinary withholding tax and Italy taxes the income with credit for Swiss tax. The 80% is not an allocation of income between countries. Residence outside the qualifying municipality zone does not automatically qualify for the reduced Swiss rate. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source: FTA agreement and FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Ticino 2026 withholding rates — worked examples</h2>',
 "<p>Rates depend on the applicable official table, income and personal circumstances. Qualifying new fiscal frontier workers use 80% of the ordinary source-tax rate; the transitional regime has separate tables. Consult Canton Ticino's 2026 schedule before estimating net pay, and avoid treating a generic salary example as personal advice. <a href=\"https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte\">Official tables</a>.</p>",
 '<h2 class="s-FoMhWG">Italian tax return and tax credit</h2>',
 "<p>Anyone subject to Italian taxation reports income under the Italian Revenue Agency's current instructions and may claim a credit for Swiss tax within the applicable limits. The €10,000 exemption applies only to qualifying income under Article 4 of Law 83/2023. Verify the relevant forms and amounts using current guidance.</p>",
 '<h2 class="s-FoMhWG">Ticino vs other border cantons</h2>',
 "<p>Use the <a class=\"s-IjpSYt\" href=\"/en/calculate-salary/\">salary calculator</a> as an estimate, entering your documented tax status and personal details. The result does not replace the official tariff or Italian calculation; the €10,000 exemption and other relief are not automatic for everyone.</p>",
 '<p class="s-tTvoK-">Official sources: <a class="s-OsohZU" href="https://www.estv.admin.ch/en" rel="noopener">Swiss Federal Tax Administration (AFC)</a> · <a class="s-OsohZU" href="https://www4.ti.ch/dfe/dc/division" rel="noopener">Canton Ticino Tax Division</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it/portale/" rel="noopener">Italian Revenue Agency</a>.</p>',
 ],
 de: [
 '<h2 class="s-FoMhWG">Wie Schweizer Steuern für italienische Grenzgänger funktionieren</h2>',
 "<p>Für neue steuerliche Grenzgänger, die die Definition des Abkommens Schweiz-Italien von 2020 erfüllen, erhebt die Schweiz 80 % des ordentlichen Quellensteuersatzes; Italien besteuert das Einkommen mit Anrechnung der Schweizer Steuer. Das Übergangsregime nach Artikel 9 gilt nur bei Erfüllung der historischen Kriterien. Der italienische Freibetrag von 10.000 € richtet sich nach Artikel 4 des Gesetzes 83/2023 und der persönlichen Anspruchsberechtigung; das Einstellungsdatum allein genügt nicht.</p>",
 "<h2 class=\"s-FoMhWG\">Steuerabkommen Schweiz-Italien von 2020: wer zahlt was im Jahr 2026</h2>",
 '<p>Als „alter“ Grenzgänger gilt, wer zwischen dem 31. Dezember 2018 und dem 17. Juli 2023, auch nur kurz, im Tessin, in Graubünden oder im Wallis angestellt war, in einer italienischen Gemeinde wohnte, die der Arbeitskanton damals als Grenzgemeinde anerkannte, und in der Regel täglich nach Hause zurückkehrte. Auch heute muss die Person in einer Gemeinde der Liste wohnen und in der Regel täglich zurückkehren; bis zu 45 Tage pro Jahr ohne Rückkehr sind aus beruflichen Gründen erlaubt. Der Schweizer Arbeitslohn bleibt ausschliesslich in der Schweiz steuerpflichtig. 2033 endet die Ausgleichszahlung von 40% an Italien, nicht die ausschliessliche Schweizer Besteuerung. Bei neuen Grenzgängern, die Wohnsitz- und Rückkehrvoraussetzungen des Abkommens erfüllen, erhebt die Schweiz 80% der ordentlichen Quellensteuer; Italien besteuert das Einkommen unter Anrechnung der Schweizer Steuer. Die 80% sind keine Aufteilung des Einkommens zwischen den Staaten. Ein Wohnsitz ausserhalb der zugelassenen Gemeinden berechtigt nicht automatisch zum reduzierten Schweizer Satz. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Quelle: ESTV, Abkommen und FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Tessiner Sätze 2026 — Beispiele</h2>',
 "<p>Die Sätze richten sich nach der anwendbaren offiziellen Tabelle, dem Einkommen und den persönlichen Umständen. Qualifizierte neue steuerliche Grenzgänger verwenden 80 % des ordentlichen Quellensteuersatzes; für das Übergangsregime gelten eigene Tabellen. Prüfen Sie vor einer Nettoschätzung die offiziellen Tessiner Tabellen 2026 und verlassen Sie sich nicht auf allgemeine Gehaltsbeispiele. <a href=\"https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte\">Offizielle Tabellen</a>.</p>",
 '<h2 class="s-FoMhWG">Italienische Steuererklärung und Anrechnung</h2>',
 "<p>Wer in Italien steuerpflichtig ist, erklärt das Einkommen nach den aktuellen Anweisungen der Agenzia delle Entrate und kann Schweizer Steuern im gesetzlich vorgesehenen Umfang anrechnen. Der Freibetrag von 10.000 € gilt nur für qualifizierte Einkünfte nach Artikel 4 des Gesetzes 83/2023. Prüfen Sie die geltenden Formulare und Beträge anhand der aktuellen Hinweise.</p>",
 "<p>Nutze den <a class=\"s-IjpSYt\" href=\"/de/gehalt-berechnen/\">Gehaltsrechner</a> als Schätzung und gib deinen belegten Steuerstatus und persönliche Daten ein. Das Ergebnis ersetzt weder die offizielle Tabelle noch die italienische Steuerberechnung; der Freibetrag von 10.000 € und weitere Entlastungen gelten nicht automatisch für alle.</p>",
 '<p class="s-tTvoK-">Offizielle Quellen: <a class="s-OsohZU" href="https://www.estv.admin.ch/de" rel="noopener">Eidgenössische Steuerverwaltung (AFC)</a> · <a class="s-OsohZU" href="https://www4.ti.ch/dfe/dc/division" rel="noopener">Steuerdivision Kanton Tessin</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it/portale/" rel="noopener">Italienische Steuerbehörde</a>.</p>',
 ],
 fr: [
 '<h2 class="s-FoMhWG">Le fonctionnement des impôts suisses pour les frontaliers italiens</h2>',
 "<p>Pour les nouveaux frontaliers fiscaux qui remplissent la définition de l'accord italo-suisse de 2020, la Suisse prélève 80 % du taux ordinaire à la source et l'Italie impose le revenu en imputant l'impôt suisse. Le régime transitoire de l'article 9 ne concerne que les travailleurs qui remplissent les critères historiques. La franchise italienne de 10 000 € dépend de l'article 4 de la loi 83/2023 et de l'éligibilité individuelle ; la date d'embauche seule ne suffit pas.</p>",
 "<h2 class=\"s-FoMhWG\">Accord fiscal italo-suisse de 2020 : qui paie quoi en 2026</h2>",
 '<p>Est ancien frontalier celui qui a été salarié, même brièvement, au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, en habitant dans une commune italienne que le canton de travail reconnaissait alors comme frontalière et en rentrant en principe chaque jour. Aujourd’hui encore, il doit habiter dans une commune de la liste et rentrer en principe chaque jour ; jusqu’à 45 jours par an sans retour sont admis pour des raisons professionnelles. Le salaire suisse reste imposable exclusivement en Suisse. En 2033 prend fin la compensation de 40% versée à l’Italie, et non l’imposition exclusive en Suisse. Pour les nouveaux frontaliers remplissant les conditions de résidence et de retour de l’accord, la Suisse prélève 80% de l’impôt à la source ordinaire et l’Italie impose le revenu avec un crédit pour l’impôt suisse. Les 80% ne sont pas une répartition du revenu entre États. Une résidence hors des communes admises ne donne pas automatiquement droit au taux suisse réduit. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source : AFC, accord et FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Taux tessinois 2026 — exemples concrets</h2>',
 "<p>Les taux dépendent du barème officiel applicable, du revenu et de la situation personnelle. Les nouveaux frontaliers fiscaux éligibles relèvent de 80 % du taux ordinaire à la source ; le régime transitoire suit des barèmes distincts. Consultez les barèmes tessinois 2026 avant d'estimer le net et ne vous fiez pas à un exemple salarial générique. <a href=\"https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte\">Barèmes officiels</a>.</p>",
 '<h2 class="s-FoMhWG">Déclaration italienne et crédit d\'impôt</h2>',
 "<p>Les personnes imposables en Italie déclarent leurs revenus selon les instructions en vigueur de l'Agenzia delle Entrate et peuvent imputer l'impôt suisse dans les limites prévues. La franchise de 10 000 € ne concerne que les revenus éligibles selon l'article 4 de la loi 83/2023. Vérifiez les formulaires et montants dans les instructions à jour.</p>",
 "<p>Utilisez le <a class=\"s-IjpSYt\" href=\"/fr/calculer-salaire/\">calculateur salarial</a> comme estimation, en indiquant votre statut fiscal documenté et vos données personnelles. Le résultat ne remplace ni le barème officiel ni le calcul italien ; la franchise de 10 000 € et les autres allègements ne sont pas automatiques.</p>",
 '<p class="s-tTvoK-">Sources officielles : <a class="s-OsohZU" href="https://www.estv.admin.ch/fr" rel="noopener">Administration fédérale des contributions (AFC)</a> · <a class="s-OsohZU" href="https://www4.ti.ch/dfe/dc/division" rel="noopener">Division des contributions Tessin</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it/portale/" rel="noopener">Agence des impôts italienne</a>.</p>',
 ],
 },

 '/vita-in-ticino/lavoro-a-lugano': {
 it: [
 '<h2 class="s-FoMhWG">Lavoro a Lugano per frontalieri — perché è la capitale economica del Ticino</h2>',
 '<p>Lugano è il polo economico del Canton Ticino, collegato al principale valico autostradale tra Ticino e Lombardia, con una presenza costante di frontalieri italiani impiegati in città e nei comuni limitrofi (Paradiso, Massagno, Canobbio, Vezia). L\'economia lugane­se poggia su quattro pilastri: banche e gestione patrimoniale internazionale, sanità pubblica e privata, logistica e trasporti, retail di lusso.</p>',
 '<h2 class="s-FoMhWG">Settori principali e salari mediani lordi</h2>',
 `<p>La rilevazione dell\'Ufficio federale di statistica non pubblica dati per la sola città di Lugano né per anni di esperienza. Per il Ticino, nel 2024, le mediane lorde mensili a tempo pieno (tredicesima compresa per un dodicesimo) sono: banche e servizi finanziari ${ticinoSectorMedian('64', 'it')}, assicurazioni ${ticinoSectorMedian('65', 'it')}, informatica ${ticinoSectorMedian('62', 'it')}, sanità ${ticinoSectorMedian('86', 'it')}, studi di architettura e ingegneria ${ticinoSectorMedian('71', 'it')}, trasporti terrestri ${ticinoSectorMedian('49', 'it')}, commercio al dettaglio ${ticinoSectorMedian('47', 'it')}; sul totale dei settori ${ticinoSectorMedian('total', 'it')}. Tra i datori di lavoro della finanza ci sono UBS, BancaStato, EFG International, Julius Baer e Vontobel; nella sanità l\'Ente Ospedaliero Cantonale e le cliniche Moncucco, Sant\'Anna e Luganese.</p>`,
 '<h2 class="s-FoMhWG">Come arrivare a Lugano — valichi e tempi</h2>',
 '<p>I principali punti di ingresso per chi arriva dalla Lombardia sono: Chiasso-Brogeda (15-20 minuti dal centro Lugano via autostrada A2), Stabio-Gaggiolo (18-25 minuti), Ponte Chiasso (alternativa urbana). In treno la linea TiLo collega Como San Giovanni a Lugano in 35 minuti con cadenza ogni 30 minuti; da Varese Lugano in 55 minuti via Mendrisio. A questi tempi va aggiunta l\'attesa al valico, che cambia da un\'ora all\'altra: guarda l\'ultima misura prima di partire.</p>',
 '<h2 class="s-FoMhWG">Aziende che assumono a Lugano — top 20</h2>',
 '<p>La job board di Frontaliere Ticino aggrega settimanalmente le aziende luganesi con posizioni aperte a frontalieri italiani. Tra le aziende più attive: UBS, EFG International, BancaStato, Julius Baer, Vontobel, Ente Ospedaliero Cantonale, Clinica Moncucco, Clinica Sant\'Anna, Helsana, Swisslife, Rhenus, DHL, Planzer, Migros Ticino, Coop, Hugo Boss, Gucci (via Nassa), PwC, KPMG, Deloitte, Ernst & Young, e numerose boutique di commercialisti e avvocati internazionali. Per l\'elenco settimanale aggiornato consulta la pagina <a class="s-IjpSYt" href="/cerca-lavoro-ticino/">job board Ticino</a>.</p>',
 '<h2 class="s-FoMhWG">Permessi, contratti e burocrazia</h2>',
 '<p>Per lavorare a Lugano come frontaliere serve il permesso G, che il datore di lavoro svizzero chiede all\'Ufficio della migrazione del Cantone Ticino. I contratti standard svizzeri (CCL settoriali o contratti individuali) prevedono settimana lavorativa di 40-42 ore, 4-5 settimane di ferie, 13ª mensilità nella maggior parte dei settori, periodo di prova 1-3 mesi. La disdetta è regolata dal Codice delle Obbligazioni (CO): 1 mese nel primo anno, 2 mesi dal 2° al 9° anno, 3 mesi oltre. Per confrontare il netto Lugano con un ruolo italiano equivalente prova il <a class="s-IjpSYt" href="/calcola-stipendio/">calcolatore stipendio frontaliere</a>.</p>',
 ],
 en: [
 '<h2 class="s-FoMhWG">Working in Lugano — the economic capital of Ticino</h2>',
 '<p>Lugano is the economic hub of Canton Ticino, connected to the main motorway crossing between Ticino and Lombardy, with a steady presence of Italian cross-border workers employed in the city and neighbouring municipalities (Paradiso, Massagno, Canobbio, Vezia). The local economy rests on four pillars: international banking and wealth management, public and private healthcare, logistics and transport, and luxury retail.</p>',
 '<h2 class="s-FoMhWG">Main sectors and median gross pay</h2>',
 `<p>The Federal Statistical Office publishes no data for the city of Lugano alone, nor by years of experience. For Ticino in 2024, the full-time gross monthly medians (including one twelfth of the 13th salary) are: banking and financial services ${ticinoSectorMedian('64', 'en')}, insurance ${ticinoSectorMedian('65', 'en')}, IT services ${ticinoSectorMedian('62', 'en')}, human health ${ticinoSectorMedian('86', 'en')}, architecture and engineering ${ticinoSectorMedian('71', 'en')}, land transport ${ticinoSectorMedian('49', 'en')}, retail ${ticinoSectorMedian('47', 'en')}; all industries ${ticinoSectorMedian('total', 'en')}. Finance employers include UBS, BancaStato, EFG International, Julius Baer and Vontobel; in healthcare, Ente Ospedaliero Cantonale and the Moncucco, Sant\'Anna and Luganese clinics.</p>`,
 '<h2 class="s-FoMhWG">How to reach Lugano — crossings and travel time</h2>',
 '<p>Main entry points from Lombardy: Chiasso-Brogeda (15-20 minutes to Lugano centre via A2 motorway), Stabio-Gaggiolo (18-25 minutes), Ponte Chiasso (the urban alternative). By train the TiLo line runs Como San Giovanni to Lugano in 35 minutes every half hour; Varese to Lugano takes 55 minutes via Mendrisio. Add the wait at the crossing, which changes from one hour to the next: check the latest reading before you leave.</p>',
 '<h2 class="s-FoMhWG">Top employers hiring in Lugano</h2>',
 '<p>The Frontaliere Ticino job board aggregates weekly the Lugano employers with open positions for Italian cross-border workers. Most active companies include: UBS, EFG, BancaStato, Julius Baer, Vontobel, Ente Ospedaliero Cantonale, Moncucco and Sant\'Anna clinics, Helsana, Swisslife, Rhenus, DHL, Planzer, Migros Ticino, Coop, luxury retail (Via Nassa), PwC, KPMG, Deloitte, EY, plus many boutique accounting and law firms. For the live weekly list see the <a class="s-IjpSYt" href="/en/find-jobs-ticino/">Ticino job board</a>.</p>',
 '<h2 class="s-FoMhWG">Permits, contracts and paperwork</h2>',
 '<p>Working in Lugano as a frontaliere requires a G permit, which the Swiss employer requests from the Ticino cantonal migration office. Standard Swiss contracts (sector CCL or individual contracts) imply 40-42 hour work weeks, 4-5 weeks of holiday, a 13th month in most sectors, and a 1-3 month trial period. Notice is governed by the Code of Obligations (CO): 1 month in year one, 2 months years 2-9, 3 months thereafter. To compare Lugano net pay with an Italian equivalent role, use the <a class="s-IjpSYt" href="/en/calculate-salary/">cross-border salary calculator</a>.</p>',
 ],
 de: [
 '<h2 class="s-FoMhWG">Arbeiten in Lugano — die Wirtschaftshauptstadt des Tessins</h2>',
 '<p>Lugano ist das wirtschaftliche Zentrum des Kantons Tessin mit italienischen Grenzgängern, die in der Stadt und den umliegenden Gemeinden (Paradiso, Massagno, Canobbio, Vezia) beschäftigt sind. Die Wirtschaft stützt sich auf vier Säulen: internationales Banking und Vermögensverwaltung, öffentliches und privates Gesundheitswesen, Logistik und Transport, Luxuseinzelhandel.</p>',
 '<h2 class="s-FoMhWG">Branchen und Bruttomedianlöhne</h2>',
 `<p>Das Bundesamt für Statistik veröffentlicht weder Zahlen nur für die Stadt Lugano noch nach Berufsjahren. Für das Tessin betragen die Bruttomediane pro Monat bei Vollzeit 2024 (inklusive eines Zwölftels des 13. Monatslohns): Finanzdienstleistungen ${ticinoSectorMedian('64', 'de')}, Versicherungen ${ticinoSectorMedian('65', 'de')}, IT-Dienstleistungen ${ticinoSectorMedian('62', 'de')}, Gesundheitswesen ${ticinoSectorMedian('86', 'de')}, Architektur- und Ingenieurbüros ${ticinoSectorMedian('71', 'de')}, Landverkehr ${ticinoSectorMedian('49', 'de')}, Detailhandel ${ticinoSectorMedian('47', 'de')}; alle Branchen ${ticinoSectorMedian('total', 'de')}. Arbeitgeber im Finanzsektor sind unter anderem UBS, BancaStato, EFG International, Julius Baer und Vontobel, im Gesundheitswesen das Ente Ospedaliero Cantonale und die Kliniken Moncucco, Sant\'Anna und Luganese.</p>`,
 '<h2 class="s-FoMhWG">Anfahrt nach Lugano — Grenzübergänge und Fahrzeiten</h2>',
 '<p>Hauptübergänge aus der Lombardei: Chiasso-Brogeda (15-20 Minuten zum Zentrum Lugano via A2), Stabio-Gaggiolo (18-25 Minuten), Ponte Chiasso (Alternative im Stadtgebiet). Mit TiLo von Como San Giovanni nach Lugano in 35 Minuten alle 30 Minuten; Varese-Lugano 55 Minuten via Mendrisio. Dazu kommt die Wartezeit an der Grenze, die sich von Stunde zu Stunde ändert: Prüfen Sie vor der Abfahrt den letzten Messwert.</p>',
 '<h2 class="s-FoMhWG">Top-Arbeitgeber in Lugano</h2>',
 '<p>Die wöchentlich aktualisierte Job-Board von Frontaliere Ticino listet die aktivsten Arbeitgeber: UBS, EFG, BancaStato, Julius Baer, Vontobel, Ente Ospedaliero Cantonale, Kliniken Moncucco und Sant\'Anna, Helsana, Swisslife, Rhenus, DHL, Planzer, Migros Ticino, Coop, Luxus-Retail (Via Nassa), PwC, KPMG, Deloitte, EY. Vollständige wöchentliche Liste im <a class="s-IjpSYt" href="/de/jobs-im-tessin/">Tessiner Job-Board</a>.</p>',
 '<h2 class="s-FoMhWG">Bewilligungen, Verträge und Bürokratie</h2>',
 '<p>Für die Arbeit in Lugano als Grenzgänger braucht es eine G-Bewilligung, die der Schweizer Arbeitgeber beim Migrationsamt des Kantons Tessin beantragt. Standardverträge: 40-42 Stunden Woche, 4-5 Wochen Ferien, 13. Monatsgehalt in den meisten Branchen, 1-3 Monate Probezeit. Kündigungsfrist nach Obligationenrecht: 1 Monat im ersten Jahr, 2 Monate Jahre 2-9, 3 Monate danach. Für den Nettovergleich Lugano/Italien den <a class="s-IjpSYt" href="/de/gehalt-berechnen/">Grenzgänger-Rechner</a> nutzen.</p>',
 ],
 fr: [
 '<h2 class="s-FoMhWG">Travailler à Lugano — la capitale économique du Tessin</h2>',
 '<p>Lugano est le pôle économique du Canton du Tessin avec des frontaliers italiens employés dans la ville et les communes voisines (Paradiso, Massagno, Canobbio, Vezia). L\'économie repose sur quatre piliers : banque et gestion de patrimoine internationale, santé publique et privée, logistique et transports, commerce de luxe.</p>',
 '<h2 class="s-FoMhWG">Secteurs principaux et salaires bruts moyens</h2>',
 `<p>L\'Office fédéral de la statistique ne publie pas de données pour la seule ville de Lugano, ni par années d\'expérience. Pour le Tessin en 2024, les médianes brutes mensuelles à plein temps (un douzième du 13e salaire compris) sont : banque et services financiers ${ticinoSectorMedian('64', 'fr')}, assurances ${ticinoSectorMedian('65', 'fr')}, services informatiques ${ticinoSectorMedian('62', 'fr')}, santé ${ticinoSectorMedian('86', 'fr')}, architecture et ingénierie ${ticinoSectorMedian('71', 'fr')}, transports terrestres ${ticinoSectorMedian('49', 'fr')}, commerce de détail ${ticinoSectorMedian('47', 'fr')} ; toutes branches ${ticinoSectorMedian('total', 'fr')}. Parmi les employeurs de la finance figurent UBS, BancaStato, EFG International, Julius Baer et Vontobel ; dans la santé, l\'Ente Ospedaliero Cantonale et les cliniques Moncucco, Sant\'Anna et Luganese.</p>`,
 '<h2 class="s-FoMhWG">Comment rejoindre Lugano — postes-frontières et temps</h2>',
 '<p>Principaux points d\'entrée depuis la Lombardie : Chiasso-Brogeda (15-20 minutes du centre via A2), Stabio-Gaggiolo (18-25 minutes), Ponte Chiasso (l\'alternative urbaine). En train TiLo : Como San Giovanni-Lugano en 35 minutes toutes les 30 minutes ; Varèse-Lugano 55 minutes via Mendrisio. Il faut y ajouter l\'attente au passage, qui change d\'une heure à l\'autre : regardez la dernière mesure avant de partir.</p>',
 '<h2 class="s-FoMhWG">Employeurs principaux à Lugano</h2>',
 '<p>Le tableau des offres de Frontaliere Ticino recense chaque semaine les employeurs les plus actifs : UBS, EFG, BancaStato, Julius Baer, Vontobel, Ente Ospedaliero Cantonale, cliniques Moncucco et Sant\'Anna, Helsana, Swisslife, Rhenus, DHL, Planzer, Migros Ticino, Coop, commerce de luxe (Via Nassa), PwC, KPMG, Deloitte, EY. Liste hebdomadaire complète : <a class="s-IjpSYt" href="/fr/trouver-emploi-tessin/">job board tessinoise</a>.</p>',
 '<h2 class="s-FoMhWG">Permis, contrats et démarches</h2>',
 '<p>Pour travailler à Lugano en tant que frontalier il faut le permis G, que l\'employeur suisse demande à l\'office de la migration du canton du Tessin. Contrats standards : semaine de 40-42 heures, 4-5 semaines de congés, 13e mois dans la plupart des secteurs, période d\'essai 1-3 mois. Délai de préavis selon le Code des obligations : 1 mois la première année, 2 mois de la 2e à la 9e, 3 mois au-delà. Pour comparer le net Lugano avec l\'équivalent italien : <a class="s-IjpSYt" href="/fr/calculer-salaire/">calculateur salaire frontalier</a>.</p>',
 ],
 },

 '/tasse-e-pensione/nuova-legge-frontalieri-2026': {
 it: [
 "<h2 class=\"s-FoMhWG\">Regime fiscale dei frontalieri nel 2026: cronologia e punti chiave</h2>",
 '<p>È vecchio frontaliere chi ha lavorato come dipendente in Ticino, nei Grigioni o in Vallese, anche per poco, tra il 31 dicembre 2018 e il 17 luglio 2023, abitando in un comune italiano che il Cantone di lavoro riconosceva allora come di confine e rientrando di regola ogni giorno. Anche oggi deve abitare in un comune dell’elenco e rientrare di regola ogni giorno; sono ammessi fino a 45 giorni l’anno senza rientro per motivi di lavoro. Il reddito di lavoro svizzero resta tassato esclusivamente in Svizzera. Il 2033 riguarda la fine della compensazione del 40% versata dalla Svizzera all’Italia, non la fine della tassazione esclusiva. Per i nuovi frontalieri che soddisfano i requisiti territoriali e di rientro dell’accordo, la Svizzera applica l’80% dell’ordinaria imposta alla fonte e l’Italia tassa il reddito riconoscendo il credito per le imposte svizzere. L’80% non è una ripartizione del reddito tra Stati. Chi vive fuori dalla fascia dei Comuni ammessi non beneficia automaticamente di questa aliquota ridotta. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte: AFC, accordo e FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Cosa cambia concretamente nel 2026</h2>',
 '<p>Il limite di 45 giorni annui riguarda i mancati rientri per motivi professionali ammessi dall’accordo, non una franchigia generale di telelavoro. Superarlo comporta la perdita dello status fiscale di frontaliere per quell’anno. Le regole del lavoro da remoto vanno verificate separatamente. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte: AFC, accordo e FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Tabella fiscale 2024 vs 2025 vs 2026 — stipendio tipo</h2>',
 '<p>Per confrontare il netto servono almeno salario lordo, contributi sociali, stato familiare, Comune di residenza e regime fiscale documentato. Un vecchio frontaliere qualificato non passa al nuovo regime nel 2034. Il confronto tra anni deve usare gli stessi dati e le aliquote applicabili a ciascun anno, senza attribuire un risparmio automatico alla data di assunzione. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte: AFC, accordo e FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Impatto sullo stipendio — esempio pratico con due figli</h2>',
 "<p>Non esiste un netto valido per tutti con lo stesso lordo: contano status fiscale, tariffa, contributi, residenza, situazione familiare, cambio e imposte eventualmente dovute in Italia. Confronta i regimi usando dati personali documentati e considera la stima del simulatore come indicativa.</p>",
 '<h2 class="s-FoMhWG">Cosa fare ora — checklist per i nuovi e i vecchi frontalieri</h2>',
 '<p>Conserva contratti, certificati di salario, attestazioni fiscali e documenti di residenza e rientro. Verifica lo status storico sull’intervallo 31 dicembre 2018–17 luglio 2023; la sola data dell’ultimo contratto non basta. Per i nuovi frontalieri verifica la dichiarazione italiana e il credito d’imposta con un consulente. Non occorre pianificare un passaggio automatico al nuovo regime nel 2033. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Fonte: AFC, accordo e FAQ</a>. <a class="s-IjpSYt" href="/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/">simulatore tasse nuovi frontalieri</a></p>',
 '<p class="s-tTvoK-">Fonti: <a class="s-OsohZU" href="https://www.fedlex.admin.ch/eli/cc/2023/410/it" rel="noopener">RS 0.642.045.43</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it" rel="noopener">Circolari Agenzia delle Entrate 2024-2026</a> · Testo dell\'Accordo fiscale Italia-Svizzera 2020.</p>',
 ],
 en: [
 "<h2 class=\"s-FoMhWG\">Cross-border worker tax rules in 2026: timeline and key points</h2>",
 '<p>You count as an “old” cross-border worker if you were employed in Ticino, Graubünden or Valais, even briefly, between 31 December 2018 and 17 July 2023 while living in an Italian municipality that the canton where you worked recognised as a border municipality at the time and, as a rule, returning home every day. You must still live in a listed municipality and, as a rule, return home daily; up to 45 days a year without returning are allowed for work reasons. Swiss employment income remains taxable exclusively in Switzerland. The 2033 deadline ends the 40% compensation paid by Switzerland to Italy, not exclusive Swiss taxation. For new workers meeting the agreement’s residence and return requirements, Switzerland levies 80% of the ordinary withholding tax and Italy taxes the income with credit for Swiss tax. The 80% is not an allocation of income between countries. Residence outside the qualifying municipality zone does not automatically qualify for the reduced Swiss rate. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source: FTA agreement and FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">What changes concretely in 2026</h2>',
 '<p>The agreement’s 45-day annual limit concerns nights without returning home for professional reasons, not a general telework allowance. Exceeding it loses tax cross-border status for that year. Remote-work rules must be checked separately. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source: FTA agreement and FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Tax table 2024 vs 2025 vs 2026 — typical salary</h2>',
 '<p>A net-pay comparison needs gross salary, social contributions, family circumstances, municipality of residence and documented tax status. An eligible old worker does not switch regimes in 2034. Compare years using identical inputs and each year’s applicable rates, without assuming an automatic saving from the hire date. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source: FTA agreement and FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Salary impact — worked example with two children</h2>',
 "<p>No single net figure applies to everyone on the same gross salary: tax status, tariff, contributions, residence, family circumstances, exchange rate and any Italian tax all matter. Compare regimes using documented personal inputs and treat the calculator output as an estimate.</p>",
 '<h2 class="s-FoMhWG">What to do now — checklist for new and old frontalieri</h2>',
 '<p>Keep contracts, salary certificates, tax records and evidence of residence and return home. Check historic status over 31 December 2018–17 July 2023; the latest contract date alone is insufficient. New workers should verify Italian filing and tax-credit requirements with an adviser. There is no automatic regime switch to plan for in 2033. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source: FTA agreement and FAQ</a>. <a class="s-IjpSYt" href="/en/taxes-and-pension/tax-simulation-new-cross-border-workers/">new-regime tax simulator</a></p>',
 '<p class="s-tTvoK-">Sources: <a class="s-OsohZU" href="https://www.fedlex.admin.ch/eli/cc/2023/410/it" rel="noopener">RS 0.642.045.43</a> · <a class="s-OsohZU" href="https://www.agenziaentrate.gov.it" rel="noopener">Italian Revenue Agency circulars 2024-2026</a> · 2020 Italy-Switzerland tax agreement.</p>',
 ],
 de: [
 '<h2 class="s-FoMhWG">Neues Grenzgängergesetz 2026 — Zeitplan und Eckpunkte</h2>',
 '<p>Als „alter“ Grenzgänger gilt, wer zwischen dem 31. Dezember 2018 und dem 17. Juli 2023, auch nur kurz, im Tessin, in Graubünden oder im Wallis angestellt war, in einer italienischen Gemeinde wohnte, die der Arbeitskanton damals als Grenzgemeinde anerkannte, und in der Regel täglich nach Hause zurückkehrte. Auch heute muss die Person in einer Gemeinde der Liste wohnen und in der Regel täglich zurückkehren; bis zu 45 Tage pro Jahr ohne Rückkehr sind aus beruflichen Gründen erlaubt. Der Schweizer Arbeitslohn bleibt ausschliesslich in der Schweiz steuerpflichtig. 2033 endet die Ausgleichszahlung von 40% an Italien, nicht die ausschliessliche Schweizer Besteuerung. Bei neuen Grenzgängern, die Wohnsitz- und Rückkehrvoraussetzungen des Abkommens erfüllen, erhebt die Schweiz 80% der ordentlichen Quellensteuer; Italien besteuert das Einkommen unter Anrechnung der Schweizer Steuer. Die 80% sind keine Aufteilung des Einkommens zwischen den Staaten. Ein Wohnsitz ausserhalb der zugelassenen Gemeinden berechtigt nicht automatisch zum reduzierten Schweizer Satz. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Quelle: ESTV, Abkommen und FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Was sich 2026 konkret ändert</h2>',
 '<p>Die jährliche Grenze von 45 Tagen betrifft beruflich bedingte Nichtrückkehr, nicht einen allgemeinen Homeoffice-Freibetrag. Bei Überschreitung geht der steuerliche Grenzgängerstatus für das betreffende Jahr verloren. Telearbeitsregeln sind gesondert zu prüfen. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Quelle: ESTV, Abkommen und FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Steuertabelle 2024 vs 2025 vs 2026</h2>',
 '<p>Ein Nettovergleich benötigt Bruttolohn, Sozialbeiträge, Familienstand, Wohngemeinde und belegten Steuerstatus. Ein qualifizierter alter Grenzgänger wechselt 2034 nicht automatisch das Regime. Für Jahresvergleiche sind gleiche Eingaben und die jeweils geltenden Sätze nötig; das Einstellungsdatum allein begründet keinen pauschalen Vorteil. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Quelle: ESTV, Abkommen und FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Auswirkung auf das Gehalt — Beispiel mit zwei Kindern</h2>',
 "<p>Bei gleichem Bruttolohn gibt es keinen einheitlichen Nettobetrag: Steuerstatus, Tarif, Beiträge, Wohnort, Familiensituation, Wechselkurs und eine mögliche italienische Besteuerung sind entscheidend. Vergleichen Sie die Regime mit belegten persönlichen Angaben und behandeln Sie das Rechnerergebnis als Schätzung.</p>",
 '<h2 class="s-FoMhWG">Was jetzt zu tun ist — Checkliste</h2>',
 '<p>Verträge, Lohnausweise, Steuerbelege sowie Nachweise über Wohnsitz und Rückkehr aufbewahren. Den historischen Status im Zeitraum 31. Dezember 2018–17. Juli 2023 prüfen; das Datum des letzten Vertrags allein genügt nicht. Neue Grenzgänger sollten italienische Erklärung und Steueranrechnung fachlich prüfen lassen. Für 2033 ist kein automatischer Regimewechsel vorgesehen. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Quelle: ESTV, Abkommen und FAQ</a>. <a class="s-IjpSYt" href="/de/steuern-und-vorsorge/steuerberechnung-neue-grenzgaenger/">Steuersimulator neues Regime</a></p>',
 ],
 fr: [
 '<h2 class="s-FoMhWG">La nouvelle loi frontaliers 2026 — chronologie et points clés</h2>',
 '<p>Est ancien frontalier celui qui a été salarié, même brièvement, au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, en habitant dans une commune italienne que le canton de travail reconnaissait alors comme frontalière et en rentrant en principe chaque jour. Aujourd’hui encore, il doit habiter dans une commune de la liste et rentrer en principe chaque jour ; jusqu’à 45 jours par an sans retour sont admis pour des raisons professionnelles. Le salaire suisse reste imposable exclusivement en Suisse. En 2033 prend fin la compensation de 40% versée à l’Italie, et non l’imposition exclusive en Suisse. Pour les nouveaux frontaliers remplissant les conditions de résidence et de retour de l’accord, la Suisse prélève 80% de l’impôt à la source ordinaire et l’Italie impose le revenu avec un crédit pour l’impôt suisse. Les 80% ne sont pas une répartition du revenu entre États. Une résidence hors des communes admises ne donne pas automatiquement droit au taux suisse réduit. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source : AFC, accord et FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Ce qui change concrètement en 2026</h2>',
 '<p>La limite annuelle de 45 jours concerne les absences de retour pour raisons professionnelles, non un quota général de télétravail. Son dépassement entraîne la perte du statut fiscal de frontalier pour cette année. Les règles du télétravail doivent être vérifiées séparément. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source : AFC, accord et FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Tableau fiscal 2024 vs 2025 vs 2026</h2>',
 '<p>Comparer le net exige le salaire brut, les cotisations sociales, la situation familiale, la commune de résidence et le statut fiscal documenté. Un ancien frontalier admissible ne change pas automatiquement de régime en 2034. Il faut comparer les années avec les mêmes données et leurs taux applicables, sans déduire une économie automatique de la date d’embauche. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source : AFC, accord et FAQ</a>.</p>',
 '<h2 class="s-FoMhWG">Impact sur le salaire — exemple avec deux enfants</h2>',
 "<p>Un même salaire brut ne produit pas un net universel : statut fiscal, barème, cotisations, résidence, situation familiale, change et éventuel impôt italien comptent. Comparez les régimes avec des données personnelles documentées et considérez le résultat du simulateur comme une estimation.</p>",
 '<h2 class="s-FoMhWG">Que faire maintenant — checklist</h2>',
 '<p>Conservez contrats, certificats de salaire, justificatifs fiscaux, de résidence et de retour. Vérifiez le statut historique sur la période du 31 décembre 2018 au 17 juillet 2023 ; la date du dernier contrat ne suffit pas. Pour les nouveaux frontaliers, faites vérifier la déclaration italienne et le crédit d’impôt. Aucun changement automatique de régime n’est prévu en 2033. <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Source : AFC, accord et FAQ</a>. <a class="s-IjpSYt" href="/fr/impots-et-retraite/simulation-impots-nouveaux-frontaliers/">simulateur nouveau régime</a></p>',
 ],
 },

 '/vita-in-ticino/oss-svizzera': {
 it: [
 '<h2 class="s-FoMhWG">OSS in Svizzera — la professione equivalente e il suo ruolo</h2>',
 '<p>L\'OSS italiano (operatore socio-sanitario) corrisponde in Svizzera all\'Assistente di cura AFC, che nel Ticino italofono prende il nome di ASSC (Assistente socio-sanitario) e nella Svizzera tedesca FaGe (Fachfrau/Fachmann Gesundheit). È una professione sanitaria regolamentata con formazione triennale di tipo duale (scuola + tirocinio in struttura), che svolge attività di igiene, mobilizzazione, somministrazione di farmaci sotto supervisione infermieristica, assistenza nelle attività di vita quotidiana e raccolta di segni vitali. Le competenze sono paragonabili a quelle dell\'OSS italiano, con alcune differenze operative a seconda del contesto (ospedale acuto, casa anziani, cure a domicilio).</p>',
 '<h2 class="s-FoMhWG">Stipendi OSS in Ticino 2026</h2>',
 `<p>Il salario dipende dal contratto del datore. Nelle case per anziani con il CCL ROCA (scala valida dal 1° gennaio 2025) un operatore sociosanitario va da CHF ${formatChf(ROCA.oss.min, 'it')} a CHF ${formatChf(ROCA.oss.max, 'it')} lordi l\'anno, tredicesima compresa, secondo classe e scatti; nelle cliniche private ticinesi (tabella valida dal 1° gennaio 2023) la classe 9A va da CHF ${formatChf(CLINICS.oss.min, 'it')} a CHF ${formatChf(CLINICS.oss.max, 'it')}. L\'Ente Ospedaliero Cantonale ha una scala propria.</p>`,
 '<h2 class="s-FoMhWG">Riconoscimento titolo di studio — procedura SRK</h2>',
 '<p>Per lavorare come ASSC in Svizzera un OSS italiano chiede il riconoscimento del titolo alla Croce Rossa Svizzera (CRS/SRK), online, con diploma e curriculum formativo. La tassa indicata dalla CRS è di CHF 930 se non servono misure di compensazione e di CHF 1.000 se servono; le misure si pagano a parte. Dal dossier completo alla prima decisione possono passare fino a quattro mesi (pagina CRS consultata a dicembre 2026).</p>',
 '<h2 class="s-FoMhWG">Aziende sanitarie che assumono frontalieri OSS</h2>',
 '<p>Le principali strutture ticinesi che assumono ASSC frontalieri italiani sono: Ente Ospedaliero Cantonale EOC (Ospedale Civico Lugano, Ospedale Regionale Bellinzona e Valli, Ospedale Beata Vergine Mendrisio, Ospedale La Carità Locarno); cliniche private Moncucco, Sant\'Anna, Luganese, Santa Chiara, San Rocco; case per anziani cantonali (Serena Lugano, Cigno Bianco Agno, Paradiso, Generoso Novazzano); agenzie di cure a domicilio (SCuDo, ABAD, Spitex Ticino).</p>',
 '<h2 class="s-FoMhWG">Formazione e percorso per diventare ASSC in Ticino</h2>',
 '<p>In Ticino l\'attestato federale di ASSC si ottiene con un tirocinio in azienda di 3 anni per maggiorenni (18 anni compiuti entro l\'anno), con la teoria alla Scuola per operatori sociosanitari del Centro professionale sociosanitario di Mendrisio; per i minorenni c\'è la scuola a tempo pieno di 4 anni a Giubiasco-Canobbio. Per il salario dell\'apprendista <a class="s-IjpSYt" href="https://www.orientamento.ch/dyn/show/1900?id=947" rel="noopener" target="_blank">orientamento.ch</a> riporta, a titolo di raccomandazione, circa CHF 741, 988 e 1.256 al mese nei tre anni. Per valutare il netto da ASSC frontaliere: <a class="s-IjpSYt" href="/calcola-stipendio/">calcolatore stipendio frontaliere</a>.</p>',
 ],
 en: [
 '<h2 class="s-FoMhWG">Healthcare assistant (OSS) in Switzerland — the equivalent profession</h2>',
 '<p>The Italian OSS (operatore socio-sanitario) corresponds in Switzerland to the Assistente di cura AFC — called ASSC in Italian Ticino and FaGe (Fachfrau/Fachmann Gesundheit) in German-speaking Switzerland. It is a regulated healthcare profession with a dual three-year training (school + workplace apprenticeship) covering hygiene, mobilisation, medication administration under nursing supervision, assistance with daily living, and vital-sign monitoring. Skills are comparable to the Italian OSS, with some operational differences depending on setting (acute hospital, nursing home, home care).</p>',
 '<h2 class="s-FoMhWG">ASSC salaries in Ticino 2026</h2>',
 `<p>Pay depends on the employer\'s contract. In care homes under the ROCA collective agreement (scale valid from 1 January 2025) a healthcare assistant earns from CHF ${formatChf(ROCA.oss.min, 'en')} to CHF ${formatChf(ROCA.oss.max, 'en')} gross a year, 13th salary included, by class and step; in Ticino private clinics (table valid from 1 January 2023) class 9A runs from CHF ${formatChf(CLINICS.oss.min, 'en')} to CHF ${formatChf(CLINICS.oss.max, 'en')}. The Ente Ospedaliero Cantonale has its own scale.</p>`,
 '<h2 class="s-FoMhWG">Diploma recognition — the SRK procedure</h2>',
 '<p>To work as an ASSC in Switzerland, an Italian OSS applies online to the Swiss Red Cross (SRK/CRS) for recognition, with the diploma and training record. The fee stated by the Red Cross is CHF 930 if no compensatory measures are needed and CHF 1,000 if they are; the measures are paid separately. From a complete file to the first decision can take up to four months (Red Cross page consulted in December 2026).</p>',
 '<h2 class="s-FoMhWG">Healthcare employers hiring frontalieri</h2>',
 '<p>Main Ticino structures hiring Italian cross-border ASSC include: Ente Ospedaliero Cantonale EOC (Lugano Civico, Bellinzona, Mendrisio, Locarno hospitals); private clinics Moncucco, Sant\'Anna, Luganese, Santa Chiara, San Rocco; cantonal nursing homes (Serena Lugano, Cigno Bianco Agno, Paradiso, Generoso Novazzano); home-care agencies (SCuDo, ABAD, Spitex Ticino).</p>',
 '<h2 class="s-FoMhWG">Training path — becoming ASSC in Ticino from scratch</h2>',
 '<p>In Ticino the federal ASSC certificate is earned through a 3-year company apprenticeship for adults (aged 18 by the end of the year), with theory at the school for healthcare assistants of the Mendrisio health and social care vocational centre; minors follow a 4-year full-time school in Giubiasco-Canobbio. For apprentice pay, <a class="s-IjpSYt" href="https://www.orientamento.ch/dyn/show/1900?id=947" rel="noopener" target="_blank">orientamento.ch</a> gives as a recommendation about CHF 741, 988 and 1,256 a month over the three years. To estimate net pay as an ASSC cross-border worker, use the <a class="s-IjpSYt" href="/en/calculate-salary/">cross-border salary calculator</a>.</p>',
 ],
 de: [
 '<h2 class="s-FoMhWG">Pflegehelfer/Fachperson Gesundheit in der Schweiz</h2>',
 '<p>Die italienische Berufsfigur OSS entspricht in der Schweiz der Fachperson Gesundheit EFZ (FaGe auf Deutsch, ASSC auf Italienisch). Es ist ein reglementierter Gesundheitsberuf mit einer dreijährigen dualen Ausbildung (Schule + Lehrbetrieb): Hygiene, Mobilisation, Medikamentenverabreichung unter pflegerischer Aufsicht, Unterstützung im Alltag, Erhebung der Vitalzeichen. Die Kompetenzen sind mit dem italienischen OSS vergleichbar, mit Unterschieden je nach Einsatzbereich (Akutspital, Pflegeheim, Spitex).</p>',
 '<h2 class="s-FoMhWG">ASSC-Löhne im Tessin 2026</h2>',
 `<p>Der Lohn hängt vom Vertrag des Arbeitgebers ab. In Alters- und Pflegeheimen mit dem GAV ROCA (Skala gültig ab 1. Januar 2025) verdient eine FaGe von CHF ${formatChf(ROCA.oss.min, 'de')} bis CHF ${formatChf(ROCA.oss.max, 'de')} brutto im Jahr, inklusive 13. Monatslohn, je nach Klasse und Stufe; in den Tessiner Privatkliniken (Tabelle gültig ab 1. Januar 2023) reicht die Klasse 9A von CHF ${formatChf(CLINICS.oss.min, 'de')} bis CHF ${formatChf(CLINICS.oss.max, 'de')}. Das Ente Ospedaliero Cantonale hat eine eigene Skala.</p>`,
 '<h2 class="s-FoMhWG">Diplomanerkennung — SRK-Verfahren</h2>',
 '<p>Um in der Schweiz als ASSC (FaGe) zu arbeiten, beantragt eine italienische OSS die Anerkennung online beim Schweizerischen Roten Kreuz (SRK), mit Diplom und Ausbildungsnachweisen. Die vom SRK genannte Gebühr beträgt CHF 930 ohne Ausgleichsmassnahmen und CHF 1.000 mit Ausgleichsmassnahmen; diese werden separat bezahlt. Vom vollständigen Dossier bis zum ersten Entscheid können bis zu vier Monate vergehen (SRK-Seite, abgerufen im Dezember 2026).</p>',
 '<h2 class="s-FoMhWG">Arbeitgeber im Gesundheitswesen</h2>',
 '<p>Hauptarbeitgeber für italienische Grenzgänger-ASSC im Tessin: EOC (Spitäler Lugano Civico, Bellinzona, Mendrisio, Locarno); Privatkliniken Moncucco, Sant\'Anna, Luganese, Santa Chiara, San Rocco; Pflegeheime (Serena Lugano, Cigno Bianco Agno); Spitex-Organisationen (SCuDo, ABAD, Spitex Ticino). Für die Nettolohnberechnung als ASSC-Grenzgänger: <a class="s-IjpSYt" href="/de/gehalt-berechnen/">Grenzgänger-Gehaltsrechner</a>.</p>',
 ],
 fr: [
 '<h2 class="s-FoMhWG">Aide-soignant (OSS) en Suisse — la profession équivalente</h2>',
 '<p>L\'OSS italien correspond en Suisse à l\'Assistant en soins CFC, appelé ASSC au Tessin italophone et FaGe en Suisse alémanique. C\'est une profession de santé réglementée avec une formation duale sur trois ans (école + place d\'apprentissage), couvrant hygiène, mobilisation, administration de médicaments sous supervision infirmière, aide à la vie quotidienne, surveillance des paramètres vitaux. Les compétences sont comparables à celles de l\'OSS italien, avec des variantes selon le cadre (hôpital aigu, EMS, soins à domicile).</p>',
 '<h2 class="s-FoMhWG">Salaires ASSC au Tessin 2026</h2>',
 `<p>Le salaire dépend du contrat de l\'employeur. Dans les EMS sous la convention ROCA (grille valable dès le 1er janvier 2025), un ASSC gagne de CHF ${formatChf(ROCA.oss.min, 'fr')} à CHF ${formatChf(ROCA.oss.max, 'fr')} bruts par an, 13e salaire compris, selon la classe et l\'échelon ; dans les cliniques privées tessinoises (tableau valable dès le 1er janvier 2023), la classe 9A va de CHF ${formatChf(CLINICS.oss.min, 'fr')} à CHF ${formatChf(CLINICS.oss.max, 'fr')}. L\'Ente Ospedaliero Cantonale a sa propre grille.</p>`,
 '<h2 class="s-FoMhWG">Reconnaissance du diplôme — procédure CRS</h2>',
 '<p>Pour travailler comme ASSC en Suisse, un OSS italien demande en ligne la reconnaissance à la Croix-Rouge suisse (CRS), avec le diplôme et le dossier de formation. L\'émolument indiqué par la CRS est de CHF 930 sans mesure de compensation et de CHF 1 000 avec ; les mesures se paient à part. Entre le dossier complet et la première décision, il peut s\'écouler jusqu\'à quatre mois (page de la CRS consultée en décembre 2026).</p>',
 '<h2 class="s-FoMhWG">Employeurs du secteur santé</h2>',
 '<p>Principaux employeurs d\'ASSC frontaliers italiens au Tessin : EOC (hôpitaux Lugano Civico, Bellinzona, Mendrisio, Locarno) ; cliniques privées Moncucco, Sant\'Anna, Luganese, Santa Chiara, San Rocco ; EMS cantonaux (Serena Lugano, Cigno Bianco Agno) ; soins à domicile (SCuDo, ABAD, Spitex Ticino). Pour calculer le net en tant qu\'ASSC frontalier : <a class="s-IjpSYt" href="/fr/calculer-salaire/">calculateur salaire frontalier</a>.</p>',
 ],
 },

 '/statistiche/stipendi-svizzera-vs-italia': {
 it: [
 '<h2 class="s-FoMhWG">Stipendi Svizzera vs Italia — il quadro 2026</h2>',
 "<p>Non esiste un rapporto salariale unico fra Svizzera e Italia. La retribuzione dipende da professione, esperienza, ore, contratto collettivo, cantone e anno. Confronta offerte o statistiche omogenee, con lo stesso ruolo e lo stesso livello di esperienza, prima di valutare il netto.</p>",
 "<h2 class=\"s-FoMhWG\">Come confrontare stipendi equivalenti</h2>",
 "<p>Per un confronto utile servono ruolo, responsabilità, esperienza, percentuale d'impiego, mensilità, contratto collettivo e anno di riferimento. Le cifre medie senza una fonte e un perimetro comparabili non descrivono un'offerta individuale.</p>",
 '<h2 class="s-FoMhWG">Netto reale post-tasse — impatto del regime frontaliere</h2>',
 "<p>Il netto dipende da status fiscale, tariffa alla fonte, contributi, residenza, situazione familiare, cambio e imposte italiane eventualmente dovute. L'80% applicabile ai nuovi frontalieri qualificati riguarda l'aliquota ordinaria alla fonte, non la quota di reddito tassata. La franchigia italiana di 10.000 € spetta solo se ricorrono i requisiti di legge.</p>",
 "<h2 class=\"s-FoMhWG\">Costo della vita — dati nazionali e spese locali</h2>",
 "<p>Eurostat misura i livelli nazionali dei prezzi usando le parità di potere d'acquisto: nel 2025 l'indice complessivo dei consumi delle famiglie era circa 171 in Svizzera e 100 in Italia (UE=100). È un indicatore nazionale, non un confronto degli affitti di Lugano e Milano. Per il tuo budget confronta canoni e spese locali omogenei e aggiornati. <a href=\"https://ec.europa.eu/eurostat/statistics-explained/SEPDF/cache/2376.pdf\">Fonte Eurostat</a>.</p>",
 '<h2 class="s-FoMhWG">Quando vale la pena fare il frontaliere — matrice decisionale</h2>',
 "<p>La convenienza dipende da stipendio netto, imposte, contributi, assicurazione, cambio, costo e durata del tragitto, orari e bisogni familiari. Non esiste una distanza o una soglia di risparmio valida per tutti: confronta un'offerta concreta con le tue spese reali e verifica il regime fiscale personale.</p>",
 '<p class="s-tTvoK-">Riferimenti: <a href="https://ec.europa.eu/eurostat/statistics-explained/SEPDF/cache/2376.pdf">Eurostat, livelli dei prezzi 2025</a> · <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">AFC, FAQ fiscali per frontalieri</a> · <a href="https://documenti.camera.it/leg19/dossier/testi/FI0093.htm">Legge 83/2023, art. 4</a>. La pagina non riporta medie salariali: confronta offerte e statistiche con perimetri omogenei.</p>',
 ],
 en: [
 '<h2 class="s-FoMhWG">Switzerland vs Italy salaries — the 2026 picture</h2>',
 "<p>There is no single salary ratio between Switzerland and Italy. Pay depends on occupation, experience, hours, collective agreement, canton and year. Compare equivalent offers or statistics for the same role and experience level before estimating take-home pay.</p>",
 "<h2 class=\"s-FoMhWG\">How to compare equivalent salaries</h2>",
 "<p>A useful comparison needs the same role, responsibilities, experience, working hours, monthly-pay structure, collective agreement and reference year. Averages without comparable sources and scope do not describe an individual offer.</p>",
 '<h2 class="s-FoMhWG">Actual net pay post-tax — impact of the frontaliere regime</h2>',
 "<p>Net pay depends on tax status, withholding table, contributions, residence, family circumstances, exchange rate and any Italian tax due. The 80% rate for qualifying new frontier workers applies to the ordinary withholding rate, not to the share of income taxed. The Italian €10,000 exemption applies only where statutory requirements are met.</p>",
 "<h2 class=\"s-FoMhWG\">Cost of living — national data and local expenses</h2>",
 "<p>Eurostat measures national price levels using purchasing power parities: in 2025 the overall household-consumption index was about 171 in Switzerland and 100 in Italy (EU=100). This is a national indicator, not a comparison of rents in Lugano and Milan. For a personal budget, compare current, like-for-like local rents and expenses. <a href=\"https://ec.europa.eu/eurostat/statistics-explained/SEPDF/cache/2376.pdf\">Eurostat source</a>.</p>",
 '<h2 class="s-FoMhWG">When is frontaliere commuting worth it — decision matrix</h2>',
 "<p>Whether commuting is worthwhile depends on net salary, taxes, contributions, insurance, exchange rate, travel cost and time, work schedule and family needs. There is no distance or savings threshold that applies to everyone; compare an actual offer with your real expenses and tax situation.</p>",
 '<p class="s-tTvoK-">References: <a href="https://ec.europa.eu/eurostat/statistics-explained/SEPDF/cache/2376.pdf">Eurostat, 2025 price levels</a> · <a href="https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf">Swiss Federal Tax Administration, frontier-worker tax FAQ (Italian)</a> · <a href="https://documenti.camera.it/leg19/dossier/testi/FI0093.htm">Italian Law 83/2023, Article 4</a>. This page does not report average salaries; compare offers and statistics on a like-for-like basis.</p>',
 ],
 de: [
 '<h2 class="s-FoMhWG">Löhne Schweiz vs Italien — das Bild 2026</h2>',
 "<p>Zwischen der Schweiz und Italien gibt es kein einheitliches Lohnverhältnis. Der Lohn hängt von Beruf, Erfahrung, Arbeitszeit, Gesamtarbeitsvertrag, Kanton und Jahr ab. Vergleichen Sie gleichwertige Angebote oder Statistiken für dieselbe Tätigkeit und Erfahrung, bevor Sie das Nettogehalt schätzen.</p>",
 "<h2 class=\"s-FoMhWG\">Gleichwertige Löhne vergleichen</h2>",
 "<p>Ein aussagekräftiger Vergleich berücksichtigt Tätigkeit, Verantwortung, Erfahrung, Beschäftigungsgrad, Zahlungen pro Jahr, Gesamtarbeitsvertrag und Bezugsjahr. Durchschnittswerte ohne vergleichbare Quelle und Abgrenzung sagen nichts Sicheres über ein konkretes Angebot aus.</p>",
 '<h2 class="s-FoMhWG">Tatsächlicher Netto nach Steuern</h2>',
 "<p>Das Nettogehalt hängt von Steuerstatus, Quellensteuertarif, Beiträgen, Wohnort, Familiensituation, Wechselkurs und einer allfälligen italienischen Steuer ab. Die 80 % für qualifizierte neue Grenzgänger beziehen sich auf den ordentlichen Quellensteuersatz, nicht auf den steuerbaren Einkommensanteil. Der italienische Freibetrag von 10.000 € gilt nur bei erfüllten gesetzlichen Voraussetzungen.</p>",
 "<h2 class=\"s-FoMhWG\">Lebenshaltungskosten — nationale Daten und lokale Ausgaben</h2>",
 "<p>Eurostat misst nationale Preisniveaus anhand von Kaufkraftparitäten: 2025 lag der Gesamtindex des privaten Haushaltskonsums bei ungefähr 171 für die Schweiz und 100 für Italien (EU=100). Das ist ein nationaler Indikator und kein Vergleich der Mieten in Lugano und Mailand. Für das eigene Budget sollten aktuelle und vergleichbare lokale Mieten und Ausgaben gegenübergestellt werden. <a href=\"https://ec.europa.eu/eurostat/statistics-explained/SEPDF/cache/2376.pdf\">Eurostat-Quelle</a>.</p>",
 '<h2 class="s-FoMhWG">Wann lohnt sich der Grenzgänger-Status</h2>',
 "<p>Ob sich das Pendeln lohnt, hängt von Nettolohn, Steuern, Beiträgen, Versicherung, Wechselkurs, Fahrtkosten und -zeit, Arbeitsplan und Familienbedarf ab. Es gibt keine für alle gültige Entfernungs- oder Einsparschwelle. Vergleichen Sie ein konkretes Angebot mit Ihren tatsächlichen Ausgaben und Ihrer Steuersituation.</p>",
 '<p class="s-tTvoK-">Quellen: <a href="https://ec.europa.eu/eurostat/statistics-explained/SEPDF/cache/2376.pdf">Eurostat, Preisniveau 2025</a> · Eidgenössische Steuerverwaltung, Steuer-FAQ für Grenzgänger (auf Italienisch) · italienisches Gesetz 83/2023, Art. 4. Diese Seite nennt keine durchschnittlichen Löhne.</p>',
 ],
 fr: [
 '<h2 class="s-FoMhWG">Salaires Suisse vs Italie — tableau 2026</h2>',
 "<p>Il n'existe pas de rapport salarial unique entre la Suisse et l'Italie. La rémunération dépend du métier, de l'expérience, des heures, de la convention collective, du canton et de l'année. Comparez des offres ou des statistiques portant sur le même poste et le même niveau d'expérience avant d'estimer le net.</p>",
 "<h2 class=\"s-FoMhWG\">Comparer des salaires équivalents</h2>",
 "<p>Une comparaison utile doit porter sur le même métier, les mêmes responsabilités, l'expérience, le taux d'activité, les modalités de versement, la convention collective et la même année. Des moyennes sans sources et périmètres comparables ne décrivent pas une offre individuelle.</p>",
 '<h2 class="s-FoMhWG">Net réel après impôts — régime frontalier</h2>',
 "<p>Le net dépend du statut fiscal, du barème à la source, des cotisations, de la résidence, de la situation familiale, du change et d'un éventuel impôt italien. Les 80 % applicables aux nouveaux frontaliers éligibles concernent le taux ordinaire de retenue, pas la part du revenu imposée. La franchise italienne de 10 000 € ne s'applique que si les conditions légales sont remplies.</p>",
 "<h2 class=\"s-FoMhWG\">Coût de la vie — données nationales et dépenses locales</h2>",
 "<p>Eurostat mesure les niveaux nationaux des prix à l'aide des parités de pouvoir d'achat : en 2025, l'indice global de consommation des ménages était d'environ 171 en Suisse et 100 en Italie (UE=100). Cet indicateur national ne compare pas les loyers de Lugano et Milan. Pour votre budget, comparez des loyers et dépenses locales homogènes et à jour. <a href=\"https://ec.europa.eu/eurostat/statistics-explained/SEPDF/cache/2376.pdf\">Source Eurostat</a>.</p>",
 '<h2 class="s-FoMhWG">Quand ça vaut la peine d\'être frontalier</h2>',
 "<p>La pertinence du trajet dépend du salaire net, des impôts, cotisations, assurances, du change, du coût et du temps de déplacement, des horaires et des besoins familiaux. Aucune distance ou économie minimale ne vaut pour tout le monde : comparez une offre concrète à vos dépenses et à votre situation fiscale.</p>",
 '<p class="s-tTvoK-">Références : <a href="https://ec.europa.eu/eurostat/statistics-explained/SEPDF/cache/2376.pdf">Eurostat, niveaux des prix 2025</a> · Administration fédérale des contributions, FAQ fiscales pour frontaliers (en italien) · loi italienne 83/2023, art. 4. Cette page ne présente pas de salaires moyens.</p>',
 ],
 },

});

/**
 * Sorted prefixes (longest first) for correct prefix-matching.
 * This ensures e.g. '/calcola-stipendio/simula-busta-paga' matches
 * before the generic '/calcola-stipendio/' fallback.
 */
export const SECTION_EDITORIAL_KEYS: string[] = Object.keys(SECTION_EDITORIAL)
 .sort((a, b) => b.length - a.length);

/**
 * The SECTION_EDITORIAL entry for an Italian source path, for `locale`.
 *
 * 1. The longest key the path starts with — except the homepage key '/',
 *    which is the homepage's own copy and matches only '/'. As a prefix it
 *    matched EVERY path, so each EN/DE/FR page without a more specific key
 *    shipped the three homepage paragraphs («Sur la page d'accueil, vous
 *    trouverez…») padded with LOCALE_EDITORIAL: the identical body that
 *    audit:information-gain scored 0 % on the fr:/fr/~83248f and
 *    de:/de/~5b78c1 cohorts (2026-10-24).
 * 2. A section INDEX: source paths carry no trailing slash ('/statistiche')
 *    while the section keys do ('/statistiche/'), so /en/statistics/,
 *    /de/grenzgaenger-ratgeber/, /fr/calculer-salaire/ … never matched their
 *    own section copy («The statistics section presents…») and fell through
 *    to the homepage key. They now get it — EN/DE/FR only: the Italian index
 *    pages are owned by the inline chain of staticPagesPlugin, unchanged.
 */
export function findSectionEditorialKey(italianPath: string, locale?: string): string | undefined {
 const direct = SECTION_EDITORIAL_KEYS.find((key) => key !== '/' && italianPath.startsWith(key));
 if (direct) return direct;
 if (italianPath === '/') return Object.hasOwn(SECTION_EDITORIAL, '/') ? '/' : undefined;
 if (!locale || locale === 'it' || italianPath.endsWith('/')) return undefined;
 const asIndex = `${italianPath}/`;
 return SECTION_EDITORIAL_KEYS.find((key) => key !== '/' && asIndex.startsWith(key) && Boolean(SECTION_EDITORIAL[key]?.[locale]?.length));
}

/**
 * Site-wide EN/DE/FR editorial for static pages that have no section-specific
 * copy (and the padding that tops a short SECTION_EDITORIAL entry up to seven
 * paragraphs). Identical on every page that uses it: it is the fallback, not
 * page content. Moved here from staticPagesPlugin.ts so tests can compose the
 * fallback body the plugin emits (tests/spa-tab-static-content.test.ts).
 */
export const LOCALE_EDITORIAL: Record<string, string[]> = {
 en: [
 'This page is part of Frontaliere Ticino, the reference platform for cross-border workers between Switzerland (Canton Ticino) and Italy. Find practical tools, updated data, and verified information.',
 'Content is designed to help cross-border workers make informed decisions about taxation, pensions, transportation, cost of living, and administrative procedures.',
 'All tools and data are updated for the 2026 fiscal year, reflecting the New Bilateral Tax Agreement between Switzerland and Italy, current AVS/LPP contribution rates, and Canton Ticino withholding tax tables.',
 'The platform covers the complete cross-border worker lifecycle: from obtaining your G or B permit and opening a Swiss bank account, to filing your annual tax returns in both countries, planning your AVS and LPP pension, and comparing the cost of living on both sides of the border.',
 'All calculators and comparators use real, verifiable data from official Swiss and Italian sources — Federal Statistical Office, SECO, USTAT, INPS, and the Italian Revenue Agency — so you can trust the results to support real financial decisions.',
 'Cross-border workers benefit from Switzerland\'s high salaries while potentially maintaining a lower cost of living in Italy. The key financial factors include withholding tax rates, social security contributions, health insurance choices, and currency exchange rates — all of which vary based on your personal situation and work permit type.',
 'Whether you hold a G permit (cross-border commuter) or a B permit (Swiss resident), understanding the tax implications of the Italy–Switzerland tax agreement is essential. Tax status depends on the agreement conditions and qualifying frontier work between 31 December 2018 and 17 July 2023, rather than the hiring date alone.',
 'This platform provides free, no-registration-required tools built by domain experts. Every calculation follows official Swiss and Italian tax parameters, and results are presented in both CHF and EUR for immediate practical use.',
 ],
 de: [
 'Diese Seite ist Teil von Frontaliere Ticino, der Referenzplattform für Grenzgänger zwischen der Schweiz (Kanton Tessin) und Italien. Hier finden Sie praktische Tools, aktuelle Daten und verifizierte Informationen.',
 'Die Inhalte helfen Grenzgängern, fundierte Entscheidungen zu Besteuerung, Vorsorge, Transport, Lebenshaltungskosten und Verwaltungsverfahren zu treffen.',
 'Alle Tools und Daten sind für das Steuerjahr 2026 aktualisiert und berücksichtigen das Neue Bilaterale Steuerabkommen zwischen der Schweiz und Italien, aktuelle AHV/BVG-Beitragssätze und Tessiner Quellensteuertabellen.',
 'Die Plattform deckt den vollständigen Grenzgänger-Lebenszyklus ab: von der Beantragung des G- oder B-Ausweises und der Eröffnung eines Schweizer Bankkontos bis zur jährlichen Steuererklärung in beiden Ländern, der AHV/BVG-Vorsorgeplanung und dem Lebenshaltungskostenvergleich beider Seiten.',
 'Alle Rechner und Vergleicher nutzen verifizierbare Daten aus offiziellen Schweizer und italienischen Quellen — BFS, SECO, USTAT, INPS und die italienische Steuerbehörde — damit Sie sich bei echten Finanzentscheidungen auf die Ergebnisse verlassen können.',
 'Grenzgänger profitieren von den hohen Schweizer Gehältern bei potenziell niedrigeren Lebenshaltungskosten in Italien. Die wichtigsten finanziellen Faktoren umfassen Quellensteuersätze, Sozialversicherungsbeiträge, Krankenversicherungswahl und Wechselkurse — die alle von Ihrer persönlichen Situation und Aufenthaltsgenehmigung abhängen.',
 'Ob Sie eine G-Bewilligung (Grenzgänger) oder eine B-Bewilligung (Schweizer Aufenthalt) besitzen, das Verständnis der steuerlichen Auswirkungen des Steuerabkommens Italien–Schweiz ist entscheidend. Das Steuerregime hängt von den Abkommensbedingungen und qualifizierter Grenzgängertätigkeit zwischen dem 31. Dezember 2018 und dem 17. Juli 2023 ab, nicht allein vom Anstellungsdatum.',
 'Diese Plattform bietet kostenlose Tools ohne Registrierung, entwickelt von Fachexperten. Jede Berechnung folgt den offiziellen Schweizer und italienischen Steuerparametern, und die Ergebnisse werden sowohl in CHF als auch in EUR für den sofortigen praktischen Gebrauch dargestellt.',
 ],
 fr: [
 'Cette page fait partie de Frontaliere Ticino, la plateforme de référence pour les travailleurs frontaliers entre la Suisse (Canton du Tessin) et l\'Italie. Trouvez des outils pratiques, des données actualisées et des informations vérifiées.',
 'Le contenu aide les frontaliers à prendre des décisions éclairées sur la fiscalité, la prévoyance, les transports, le coût de la vie et les procédures administratives.',
 'Tous les outils et données sont mis à jour pour l\'année fiscale 2026, reflétant le Nouvel Accord Fiscal Bilatéral entre la Suisse et l\'Italie, les taux de cotisation AVS/LPP actuels et les barèmes d\'impôt à la source du Canton du Tessin.',
 'La plateforme couvre le cycle de vie complet du frontalier : de l\'obtention du permis G ou B et l\'ouverture d\'un compte bancaire suisse, aux déclarations fiscales annuelles dans les deux pays, la planification de la retraite AVS/LPP, et la comparaison du coût de la vie des deux côtés de la frontière.',
 'Tous les calculateurs et comparateurs utilisent des données réelles et vérifiables de sources officielles suisses et italiennes — OFS, SECO, USTAT, INPS et l\'Agence des revenus italienne — pour des résultats dignes de confiance dans vos décisions financières.',
 'Les travailleurs frontaliers bénéficient des salaires élevés suisses tout en maintenant potentiellement un coût de la vie inférieur en Italie. Les facteurs financiers clés incluent les taux d\'impôt à la source, les cotisations sociales, le choix de l\'assurance maladie et les taux de change — qui varient selon votre situation personnelle et votre type de permis.',
 'Que vous déteniez un permis G (frontalier) ou un permis B (résident suisse), comprendre les implications fiscales de l’accord fiscal Italie–Suisse est essentiel. Le régime fiscal dépend des conditions de l’accord et d’une activité frontalière qualifiée entre le 31 décembre 2018 et le 17 juillet 2023, et non de la seule date d’embauche.',
 'Cette plateforme offre des outils gratuits sans inscription, développés par des experts du domaine. Chaque calcul suit les paramètres fiscaux officiels suisses et italiens, et les résultats sont présentés en CHF et en EUR pour une utilisation pratique immédiate.',
 ],
 };
