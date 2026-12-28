/**
 * Frontaliere public-holiday landings (#4480) — Vite build plugin.
 *
 * Emits 8 static HTML pages (2 page types × 4 locales):
 *   'ticino'   — official Ticino / Switzerland holiday calendar (this year + next)
 *   'ch-vs-it' — Switzerland (Ticino) vs Italy: the non-coinciding days (the
 *                frontaliere differentiator) + bridge-day planning
 *
 * All content is derived from the catalogue in
 * build-plugins/shared/ticinoHolidaysCatalog.mjs, computed for the years of the
 * BUILD DATE (current + next; from September the title leads with next year),
 * so the yearly rollover needs no manual refresh. The committed snapshot
 * data/seo/frontaliere-holidays.json is written by
 * scripts/update-holidays-dataset.mjs from the same catalogue. No floor/threshold loop — the page set
 * is fixed and curated, so no below-floor bridge / searchConsoleCompat self-map
 * is required.
 *
 * Pattern mirrors costOfLivingLandingsPlugin: buildSeoPageHtml shell,
 * seoContentOutsideRoot, WriteCollector, sitemap-holidays.xml + index patch.
 * Env gate: SKIP_HOLIDAYS=1 fast-exits (local builds only; CI always runs).
 */

import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';

import { BASE_URL, MIN_INDEXABLE_WORDS, countHtmlBodyWords } from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import {
  renderSeoHeroImage,
  seoHeroImageObject,
  seoHeroImageUrl,
  SEO_HERO_WIDTH,
  SEO_HERO_HEIGHT,
  type SeoHeroImageOpts,
} from './shared/seoHeroImage';
import { buildLocaleAlternateBlock } from './shared/localeAlternateBlock';
import { CALC_HREF } from './shared/calcHref';
import { COMPLETE_WORK_GUIDE_HREF } from './shared/pillarGuideHrefs';
import { formatPageGenerationDate } from './shared/pageGenerationDate';
import { WriteCollector } from './batchWrite';
import { imageObjectLd } from '../services/seo/imageObjectLd';
import { guardArticleJsonLdDescription } from './shared/safeTruncate';
import {
  HOLIDAY_LOCALES,
  HOLIDAY_PAGE_IDS,
  buildHolidaysLandingPath,
  type HolidayLocale,
  type HolidayPageId,
  type HolidaysDataset,
  type HolidayRecord,
} from './holidaysLandingsData';
import { buildSchoolCalendarPath, schoolCalendarFor } from './schoolCalendarData';
import { emitCarnivalLandings } from './carnivalLandingsPlugin';
import {
  buildHolidaysDataset,
  holidayFocusYear,
  holidayYearsFor,
  TICINO_HOLIDAYS_LAW,
  TICINO_HOLIDAYS_SOURCE_URL,
  TICINO_SUNDAY_LIKE_IDS,
} from './shared/ticinoHolidaysCatalog.mjs';
import {
  H1_STYLE,
  H2_STYLE,
  H3_STYLE,
  LEDE_STYLE,
  BODY_STYLE,
  HERO_EYEBROW_STYLE,
  LINK_ACCENT_STYLE,
  TABLE_HEAD_STYLE,
  TABLE_CELL_STYLE,
  renderStatGrid,
} from './shared/seoContentTokens';

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const OG_LOCALE: Record<HolidayLocale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

// Net-salary calculator path per locale — shared single source of truth
// (build-plugins/shared/calcHref.ts), not a local duplicate.
const CALCULATOR_URL = CALC_HREF;

// Work/permits guide URL per locale (satisfies the "linking da guide
// permessi/lavoro" acceptance criterion via a reciprocal in-page link) —
// shared single source of truth (build-plugins/shared/pillarGuideHrefs.ts),
// not a local duplicate. The local copy this replaced pointed EN at
// /en/cross-border-worker-guide/… (404) and DE at /de/grenzgaenger-leitfaden/…
// (200 but noindex,follow, i.e. a wall for the BFS-depth gate) — #5428.
const PERMITS_GUIDE_URL: Record<HolidayLocale, string> = COMPLETE_WORK_GUIDE_HREF;

const WEEKDAY_ABBR: Record<HolidayLocale, readonly string[]> = {
  it: ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'],
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  de: ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'],
  fr: ['dim', 'lun', 'mar', 'mer', 'jeu', 'ven', 'sam'],
};

// ── Dataset (computed for the build date) ─────────────────────────────────

/**
 * Dataset for the build date `dateStamp` (YYYY-MM-DD). Computed, not read from
 * the committed JSON: a JSON frozen at the last manual refresh is what kept
 * the page on «2026 e 2027» while Search Console already asked for 2027.
 */
function datasetFor(dateStamp: string): { ds: HolidaysDataset; focus: number; other: number } {
  const now = new Date(`${dateStamp}T12:00:00Z`);
  const years = holidayYearsFor(now);
  const focus = holidayFocusYear(now);
  const other = years.find((y) => y !== focus) ?? focus;
  return { ds: buildHolidaysDataset(years, dateStamp) as unknown as HolidaysDataset, focus, other };
}

function formatDate(iso: string, locale: HolidayLocale): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const wd = WEEKDAY_ABBR[locale][d.getUTCDay()];
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${wd} ${dd}.${mm}.${d.getUTCFullYear()}`;
}

/** Compute bridge (ponte) opportunities for the given year's Ticino holidays. */
interface Bridge {
  readonly holiday: string;
  readonly holidayDate: string;
  readonly bridgeDay: string; // ISO of the bridge day
  readonly direction: 'before' | 'after';
}
function computeBridges(
  holidays: readonly HolidayRecord[],
  year: number,
  locale: HolidayLocale,
): Bridge[] {
  const out: Bridge[] = [];
  for (const h of holidays) {
    if (!h.ticino) continue;
    const iso = h.dates[String(year)];
    if (!iso) continue;
    const d = new Date(`${iso}T00:00:00Z`);
    const dow = d.getUTCDay(); // 0 Sun .. 6 Sat
    if (dow === 2) {
      // Tuesday → bridge the Monday before
      const b = new Date(d);
      b.setUTCDate(b.getUTCDate() - 1);
      out.push({
        holiday: h.name[locale],
        holidayDate: formatDate(iso, locale),
        bridgeDay: b.toISOString().slice(0, 10),
        direction: 'before',
      });
    } else if (dow === 4) {
      // Thursday → bridge the Friday after
      const b = new Date(d);
      b.setUTCDate(b.getUTCDate() + 1);
      out.push({
        holiday: h.name[locale],
        holidayDate: formatDate(iso, locale),
        bridgeDay: b.toISOString().slice(0, 10),
        direction: 'after',
      });
    }
  }
  return out;
}

// ── Locale copy ───────────────────────────────────────────────────────────

interface HolidayCopy {
  readonly breadcrumbHome: string;
  readonly breadcrumbHub: string;
  readonly breadcrumbHubPath: string;
  readonly updatedLabel: string;
  readonly ctaCalc: string;
  readonly ctaGuide: string;
  readonly relatedLabel: string;
  readonly tableHeadDate: string;
  readonly tableHeadHoliday: string;
  readonly tableHeadTicino: string;
  readonly tableHeadItaly: string;
  readonly bridgesTitle: string;
  readonly bridgesIntro: (y: number) => string;
  readonly longWeekends: string;
  readonly sundayLikeTitle: string;
  readonly sundayLike: string;
  readonly notSundayLike: string;
  readonly faqTitle: string;
  readonly nonCoincTitle: string;
  // page-specific
  readonly ticino: {
    /** `focus` is the year readers search now (see holidayFocusYear), `other` the second covered year. */
    title: (focus: number) => string;
    description: (focus: number, other: number, holidays: number, bridges: number) => string;
    eyebrow: string;
    h1: (focus: number, other: number) => string;
    lede: (n: number, y1: number, weekdays: number) => string;
    calendarTitle: (y: number) => string;
    intro: string;
    statFestiviLabel: string;
    statBridgesLabel: string;
    statNonCoincLabel: string;
  };
  readonly chVsIt: {
    title: (y1: number) => string;
    description: string;
    eyebrow: string;
    h1: string;
    lede: (tiOnly: number, itOnly: number) => string;
    intro: string;
    tiOnlyHeading: string;
    tiOnlyIntro: string;
    itOnlyHeading: string;
    itOnlyIntro: string;
    statBothLabel: string;
    statTiOnlyLabel: string;
    statItOnlyLabel: string;
    worksInCh: string;
    closedLabel: string;
    openLabel: string;
  };
  /** `ticinoOnly`: left out of the Switzerland/Italy comparison. */
  readonly faqs: ReadonlyArray<{ q: string; a: string; ticinoOnly?: true }>;
  /** Official source line, before the linked law title. */
  readonly sourceLabel: string;
}

const COPY: Record<HolidayLocale, HolidayCopy> = {
  it: {
    breadcrumbHome: 'Home',
    breadcrumbHub: 'Guida frontaliere',
    breadcrumbHubPath: COMPLETE_WORK_GUIDE_HREF.it,
    updatedLabel: 'Aggiornato il',
    ctaCalc: 'Calcola il tuo stipendio netto →',
    ctaGuide: 'Guida completa al lavoro frontaliere',
    relatedLabel: 'Approfondisci',
    tableHeadDate: 'Data',
    tableHeadHoliday: 'Festività',
    tableHeadTicino: 'Ticino',
    tableHeadItaly: 'Italia',
    bridgesTitle: 'Ponti e pianificazione delle ferie',
    bridgesIntro: (y) =>
      `Quando un giorno festivo cade di martedì o giovedì, con un solo giorno di ferie (il lunedì o il venerdì) hai quattro giorni liberi. In Ticino nel ${y} succede con:`,
    longWeekends: 'Fine settimana di tre giorni senza prendere ferie:',
    sundayLikeTitle: 'Quali festivi valgono come una domenica',
    sundayLike: 'Nove festivi sono parificati alla domenica: il lavoro è vietato, salvo le eccezioni previste dalla legge.',
    notSundayLike: 'Negli altri giorni ufficiali la legge non vieta di lavorare: conta il contratto.',
    faqTitle: 'Domande frequenti',
    nonCoincTitle: 'I festivi che NON coincidono',
    ticino: {
      title: (focus) => `Giorni festivi Ticino ${focus}: festività, date e ponti`,
      description: (focus, other, n, bridges) =>
        `Le ${n} festività ufficiali del Ticino nel ${focus} con data e giorno della settimana, ${bridges} ponti e i giorni che in Italia sono lavorativi. Anche il ${other}.`,
      eyebrow: 'Calendario frontalieri',
      h1: (focus, other) => `Giorni festivi in Ticino: le festività ${focus} e ${other}`,
      lede: (n, y1, weekdays) =>
        `Nel ${y1} il Ticino ha ${n} giorni festivi ufficiali: ${weekdays} cadono in settimana e ${n - weekdays} nel fine settimana.`,
      calendarTitle: (y) => `Calendario festivi ${y}`,
      intro:
        'Il Ticino è, con Svitto, il cantone svizzero con più giorni festivi, molti di tradizione cattolica. Per chi vive in Italia e lavora in Ticino alcuni non corrispondono alle festività italiane: nei giorni festivi italiani non riconosciuti in Ticino si lavora regolarmente, mentre nei festivi ticinesi non riconosciuti in Italia di solito si resta a casa. Conoscere in anticipo il calendario aiuta a pianificare ferie, viaggi e spostamenti al valico.',
      statFestiviLabel: 'Festivi in Ticino',
      statBridgesLabel: 'Ponti convenienti',
      statNonCoincLabel: 'Non coincidono con l’Italia',
    },
    chVsIt: {
      title: (y1) => `Giorni festivi Svizzera vs Italia ${y1}`,
      description:
        'Festivi di Ticino e Italia a confronto: i giorni che non coincidono e quando chi lavora in Svizzera deve comunque andare al lavoro.',
      eyebrow: 'Confronto frontalieri',
      h1: 'Giorni festivi: Svizzera (Ticino) vs Italia',
      lede: (tiOnly, itOnly) =>
        `${tiOnly} festivi valgono solo in Ticino e ${itOnly} solo in Italia: ecco il confronto completo per chi vive in Italia e lavora in Svizzera.`,
      intro:
        'Il vero interesse per il frontaliere non è l’elenco dei festivi, ma il confronto: nei giorni in cui il Ticino chiude e l’Italia lavora il frontaliere di solito resta a casa, mentre nei giorni in cui l’Italia chiude ma il Ticino lavora deve comunque presentarsi al lavoro in Svizzera. La tabella qui sotto segna per ogni festività se è riconosciuta in Ticino, in Italia o in entrambi.',
      tiOnlyHeading: 'Festivi solo in Ticino (l’Italia lavora)',
      tiOnlyIntro:
        'In questi giorni in Ticino di solito non si lavora, mentre in Italia è una normale giornata lavorativa. Per turni, sanità e commercio decide il contratto:',
      itOnlyHeading: 'Festivi solo in Italia (in Ticino si lavora)',
      itOnlyIntro:
        'In questi giorni l’Italia è chiusa ma il frontaliere lavora regolarmente in Svizzera:',
      statBothLabel: 'Comuni ai due Paesi',
      statTiOnlyLabel: 'Solo Ticino',
      statItOnlyLabel: 'Solo Italia',
      worksInCh: 'Il frontaliere lavora in Svizzera',
      closedLabel: 'Festivo',
      openLabel: 'Lavorativo',
    },
    faqs: [
      {
        q: 'Quali giorni festivi ha il Ticino che non ha l’Italia?',
        a: 'In Ticino sono festivi ma in Italia no: San Giuseppe (19 marzo), Ascensione, Lunedì di Pentecoste, Corpus Domini, Santi Pietro e Paolo (29 giugno) e la Festa nazionale svizzera (1° agosto). In questi giorni di solito il frontaliere non lavora; per turni, sanità e commercio decide il contratto.',
      },
      {
        q: 'Quali festività italiane non valgono in Ticino?',
        a: 'L’Anniversario della Liberazione (25 aprile) e la Festa della Repubblica (2 giugno) sono festivi in Italia ma non in Ticino: in questi giorni il frontaliere lavora regolarmente in Svizzera.',
      },
      {
        q: 'Il frontaliere è pagato nei giorni festivi svizzeri?',
        a: 'Per legge è pagato solo il 1° agosto. Per gli altri festivi conta il contratto, individuale o collettivo: con uno stipendio mensile di norma la paga non cambia, con una paga oraria va controllato. Vale lo stesso per chi abita in Ticino.',
      },
      {
        ticinoOnly: true,
        q: 'Il Venerdì Santo è festivo in Ticino?',
        a: 'No. Il Venerdì Santo non è un giorno festivo ufficiale in Ticino, come non lo è in Italia. È festivo invece il lunedì di Pasqua.',
      },
    ],
    sourceLabel: 'Fonte ufficiale dell’elenco dei giorni festivi: Cantone Ticino,',
  },
  en: {
    breadcrumbHome: 'Home',
    breadcrumbHub: 'Cross-border guide',
    breadcrumbHubPath: COMPLETE_WORK_GUIDE_HREF.en,
    updatedLabel: 'Updated on',
    ctaCalc: 'Calculate your net salary →',
    ctaGuide: 'Complete cross-border work guide',
    relatedLabel: 'Read more',
    tableHeadDate: 'Date',
    tableHeadHoliday: 'Holiday',
    tableHeadTicino: 'Ticino',
    tableHeadItaly: 'Italy',
    bridgesTitle: 'Bridge days and leave planning',
    bridgesIntro: (y) =>
      `When a public holiday falls on a Tuesday or Thursday, a single day off (the Monday or the Friday) gives you four free days. In Ticino in ${y} this works with:`,
    longWeekends: 'Three-day weekends without taking leave:',
    sundayLikeTitle: 'Which holidays count as a Sunday',
    sundayLike: 'Nine holidays count as a Sunday: work is forbidden, apart from the exceptions in the law.',
    notSundayLike: 'On the other official days the law does not forbid work: your contract decides.',
    faqTitle: 'Frequently asked questions',
    nonCoincTitle: 'The holidays that do NOT coincide',
    ticino: {
      title: (focus) => `Ticino public holidays ${focus}: dates and long weekends`,
      description: (focus, other, n, bridges) =>
        `The ${n} official public holidays in Ticino in ${focus} with date and weekday, ${bridges} bridge days and the days that are working days in Italy. Also ${other}.`,
      eyebrow: 'Cross-border calendar',
      h1: (focus, other) => `Public holidays in Ticino: dates for ${focus} and ${other}`,
      lede: (n, y1, weekdays) =>
        `Ticino has ${n} official public holidays in ${y1}: ${weekdays} fall on weekdays and ${n - weekdays} at the weekend.`,
      calendarTitle: (y) => `Holiday calendar ${y}`,
      intro:
        'Together with Schwyz, Ticino has the most public holidays of any Swiss canton, many of Catholic tradition. If you live in Italy and work in Ticino, some do not match the Italian holidays: on Italian holidays that Ticino does not recognise you work as normal, while on Ticino holidays that Italy does not recognise you usually stay home. Knowing the calendar in advance helps plan leave, trips and border crossings.',
      statFestiviLabel: 'Holidays in Ticino',
      statBridgesLabel: 'Useful bridge days',
      statNonCoincLabel: 'Do not match Italy',
    },
    chVsIt: {
      title: (y1) => `Public holidays: Switzerland vs Italy ${y1}`,
      description:
        'Public holidays in Ticino and Italy side by side: which days do not coincide and when cross-border workers still have to go to work.',
      eyebrow: 'Cross-border comparison',
      h1: 'Public holidays: Switzerland (Ticino) vs Italy',
      lede: (tiOnly, itOnly) =>
        `${tiOnly} holidays apply only in Ticino and ${itOnly} only in Italy: here is the full comparison for people who live in Italy and work in Switzerland.`,
      intro:
        'What matters to a cross-border worker is not the list itself but the comparison: on days when Ticino closes and Italy works, the cross-border worker usually stays home; on days when Italy closes but Ticino works, they still have to show up in Switzerland. The table below marks, for each holiday, whether it is recognised in Ticino, in Italy or in both.',
      tiOnlyHeading: 'Holidays only in Ticino (Italy works)',
      tiOnlyIntro:
        'On these days most people in Ticino do not work, while in Italy it is a normal working day. For shifts, health care and retail the contract decides:',
      itOnlyHeading: 'Holidays only in Italy (Ticino works)',
      itOnlyIntro: 'On these days Italy is closed but the cross-border worker works as usual in Switzerland:',
      statBothLabel: 'Shared by both countries',
      statTiOnlyLabel: 'Ticino only',
      statItOnlyLabel: 'Italy only',
      worksInCh: 'The frontaliere works in Switzerland',
      closedLabel: 'Holiday',
      openLabel: 'Working day',
    },
    faqs: [
      {
        q: 'Which Ticino holidays does Italy not have?',
        a: 'Public holidays in Ticino but not in Italy: St Joseph’s Day (19 March), Ascension Day, Whit Monday, Corpus Christi, Saints Peter and Paul (29 June) and the Swiss National Day (1 August). On these days cross-border workers usually do not work; for shifts, health care and retail the contract decides.',
      },
      {
        q: 'Which Italian holidays do not apply in Ticino?',
        a: 'Liberation Day (25 April) and Republic Day (2 June) are holidays in Italy but not in Ticino: on these days the cross-border worker works as usual in Switzerland.',
      },
      {
        q: 'Is the cross-border worker paid on Swiss public holidays?',
        a: 'By law only 1 August is paid. For the other holidays it depends on your individual or collective contract: a monthly salary normally stays the same, an hourly wage needs checking. The same applies to people who live in Ticino.',
      },
      {
        ticinoOnly: true,
        q: 'Is Good Friday a public holiday in Ticino?',
        a: 'No. Good Friday is not an official public holiday in Ticino, nor is it in Italy. Easter Monday is.',
      },
    ],
    sourceLabel: 'Official source for the list of public holidays: Canton Ticino,',
  },
  de: {
    breadcrumbHome: 'Home',
    breadcrumbHub: 'Grenzgänger-Leitfaden',
    breadcrumbHubPath: COMPLETE_WORK_GUIDE_HREF.de,
    updatedLabel: 'Aktualisiert am',
    ctaCalc: 'Nettolohn berechnen →',
    ctaGuide: 'Vollständiger Grenzgänger-Leitfaden',
    relatedLabel: 'Mehr erfahren',
    tableHeadDate: 'Datum',
    tableHeadHoliday: 'Feiertag',
    tableHeadTicino: 'Tessin',
    tableHeadItaly: 'Italien',
    bridgesTitle: 'Brückentage und Urlaubsplanung',
    bridgesIntro: (y) =>
      `Fällt ein Feiertag auf einen Dienstag oder Donnerstag, ergibt ein einziger Ferientag (Montag oder Freitag) vier freie Tage. Im Tessin klappt das ${y} mit:`,
    longWeekends: 'Drei freie Tage am Stück ohne Ferientag:',
    sundayLikeTitle: 'Welche Feiertage wie ein Sonntag gelten',
    sundayLike: 'Neun Feiertage sind dem Sonntag gleichgestellt: Arbeiten ist verboten, ausser in den gesetzlichen Ausnahmen.',
    notSundayLike: 'An den übrigen offiziellen Feiertagen verbietet das Gesetz die Arbeit nicht: Es gilt der Arbeitsvertrag.',
    faqTitle: 'Häufige Fragen',
    nonCoincTitle: 'Die Feiertage, die NICHT übereinstimmen',
    ticino: {
      title: (focus) => `Feiertage Tessin ${focus}: alle Daten und Brückentage`,
      description: (focus, other, n, bridges) =>
        `Die ${n} offiziellen Feiertage im Tessin ${focus} mit Datum und Wochentag, ${bridges} Brückentagen und den Tagen, an denen Italien arbeitet. Auch für ${other}.`,
      eyebrow: 'Grenzgänger-Kalender',
      h1: (focus, other) => `Feiertage im Tessin: alle Daten ${focus} und ${other}`,
      lede: (n, y1, weekdays) =>
        `Das Tessin hat ${y1} ${n} offizielle Feiertage: ${weekdays} fallen auf Wochentage, ${n - weekdays} auf das Wochenende.`,
      calendarTitle: (y) => `Feiertagskalender ${y}`,
      intro:
        'Das Tessin hat zusammen mit Schwyz die meisten Feiertage aller Schweizer Kantone, viele davon aus katholischer Tradition. Für alle, die in Italien wohnen und im Tessin arbeiten: Einige stimmen nicht mit den italienischen Feiertagen überein: an italienischen Feiertagen, die das Tessin nicht kennt, wird normal gearbeitet, während man an Tessiner Feiertagen, die Italien nicht kennt, meist zu Hause bleibt. Wer den Kalender im Voraus kennt, plant Urlaub, Reisen und Grenzübertritte leichter.',
      statFestiviLabel: 'Feiertage im Tessin',
      statBridgesLabel: 'Nützliche Brückentage',
      statNonCoincLabel: 'Weichen von Italien ab',
    },
    chVsIt: {
      title: (y1) => `Feiertage: Schweiz vs. Italien ${y1}`,
      description:
        'Feiertage im Tessin und in Italien im Vergleich: welche Tage abweichen und wann Grenzgänger trotzdem zur Arbeit müssen.',
      eyebrow: 'Grenzgänger-Vergleich',
      h1: 'Feiertage: Schweiz (Tessin) vs. Italien',
      lede: (tiOnly, itOnly) =>
        `${tiOnly} Feiertage gelten nur im Tessin und ${itOnly} nur in Italien: hier der vollständige Vergleich für alle, die in Italien wohnen und in der Schweiz arbeiten.`,
      intro:
        'Für einen Grenzgänger zählt nicht die Liste, sondern der Vergleich: an Tagen, an denen das Tessin schliesst und Italien arbeitet, bleibt der Grenzgänger meist zu Hause; an Tagen, an denen Italien schliesst, das Tessin aber arbeitet, muss er trotzdem in der Schweiz erscheinen. Die Tabelle unten zeigt für jeden Feiertag, ob er im Tessin, in Italien oder in beiden anerkannt ist.',
      tiOnlyHeading: 'Feiertage nur im Tessin (Italien arbeitet)',
      tiOnlyIntro:
        'An diesen Tagen wird im Tessin meist nicht gearbeitet, in Italien ist es ein normaler Arbeitstag. Bei Schichtarbeit, im Gesundheitswesen und im Handel gilt der Arbeitsvertrag:',
      itOnlyHeading: 'Feiertage nur in Italien (im Tessin wird gearbeitet)',
      itOnlyIntro: 'An diesen Tagen ist Italien geschlossen, der Grenzgänger arbeitet aber normal in der Schweiz:',
      statBothLabel: 'In beiden Ländern',
      statTiOnlyLabel: 'Nur Tessin',
      statItOnlyLabel: 'Nur Italien',
      worksInCh: 'Der Grenzgänger arbeitet in der Schweiz',
      closedLabel: 'Feiertag',
      openLabel: 'Arbeitstag',
    },
    faqs: [
      {
        q: 'Welche Tessiner Feiertage hat Italien nicht?',
        a: 'Im Tessin, aber nicht in Italien Feiertag: Josefstag (19. März), Auffahrt, Pfingstmontag, Fronleichnam, Peter und Paul (29. Juni) und der Schweizer Bundesfeiertag (1. August). An diesen Tagen arbeiten Grenzgänger meist nicht; bei Schichtarbeit, im Gesundheitswesen und im Handel gilt der Arbeitsvertrag.',
      },
      {
        q: 'Welche italienischen Feiertage gelten im Tessin nicht?',
        a: 'Der Tag der Befreiung (25. April) und der Tag der Republik (2. Juni) sind in Italien Feiertag, im Tessin aber nicht: an diesen Tagen arbeitet der Grenzgänger normal in der Schweiz.',
      },
      {
        q: 'Wird der Grenzgänger an Schweizer Feiertagen bezahlt?',
        a: 'Von Gesetzes wegen bezahlt ist nur der 1. August. Bei den übrigen Feiertagen gilt der Einzel- oder Gesamtarbeitsvertrag: Beim Monatslohn ändert sich in der Regel nichts, beim Stundenlohn lohnt sich ein Blick in den Vertrag. Das gilt auch für alle, die im Tessin wohnen.',
      },
      {
        ticinoOnly: true,
        q: 'Ist der Karfreitag im Tessin ein Feiertag?',
        a: 'Nein. Der Karfreitag ist im Tessin kein offizieller Feiertag, in Italien auch nicht. Der Ostermontag dagegen schon.',
      },
    ],
    sourceLabel: 'Offizielle Quelle der Feiertagsliste: Kanton Tessin,',
  },
  fr: {
    breadcrumbHome: 'Accueil',
    breadcrumbHub: 'Guide frontalier',
    breadcrumbHubPath: COMPLETE_WORK_GUIDE_HREF.fr,
    updatedLabel: 'Mis à jour le',
    ctaCalc: 'Calculez votre salaire net →',
    ctaGuide: 'Guide complet du travail frontalier',
    relatedLabel: 'Pour aller plus loin',
    tableHeadDate: 'Date',
    tableHeadHoliday: 'Jour férié',
    tableHeadTicino: 'Tessin',
    tableHeadItaly: 'Italie',
    bridgesTitle: 'Ponts et planification des congés',
    bridgesIntro: (y) =>
      `Lorsqu’un jour férié tombe un mardi ou un jeudi, un seul jour de congé (le lundi ou le vendredi) donne quatre jours libres. Au Tessin, en ${y}, c’est le cas avec :`,
    longWeekends: 'Week-ends de trois jours sans poser de congé :',
    sundayLikeTitle: 'Quels jours fériés comptent comme un dimanche',
    sundayLike: 'Neuf jours fériés sont assimilés au dimanche : le travail est interdit, sauf exceptions prévues par la loi.',
    notSundayLike: 'Les autres jours officiels, la loi n’interdit pas de travailler : c’est le contrat qui compte.',
    faqTitle: 'Questions fréquentes',
    nonCoincTitle: 'Les jours fériés qui NE coïncident PAS',
    ticino: {
      title: (focus) => `Jours fériés Tessin ${focus} : toutes les dates et les ponts`,
      description: (focus, other, n, bridges) =>
        `Les ${n} jours fériés officiels du Tessin en ${focus} avec date et jour de la semaine, ${bridges} ponts et les jours ouvrés en Italie. Aussi pour ${other}.`,
      eyebrow: 'Calendrier frontalier',
      h1: (focus, other) => `Jours fériés au Tessin : les dates ${focus} et ${other}`,
      lede: (n, y1, weekdays) =>
        `En ${y1}, le Tessin compte ${n} jours fériés officiels : ${weekdays} tombent en semaine et ${n - weekdays} le week-end.`,
      calendarTitle: (y) => `Calendrier des jours fériés ${y}`,
      intro:
        'Avec Schwytz, le Tessin est le canton suisse qui compte le plus de jours fériés, beaucoup de tradition catholique. Pour qui vit en Italie et travaille au Tessin, certains ne correspondent pas aux fêtes italiennes : les jours fériés italiens non reconnus au Tessin sont travaillés normalement, tandis que les jours fériés tessinois non reconnus en Italie sont généralement chômés. Connaître le calendrier à l’avance aide à planifier les congés, les voyages et les passages à la frontière.',
      statFestiviLabel: 'Jours fériés au Tessin',
      statBridgesLabel: 'Ponts utiles',
      statNonCoincLabel: 'Ne coïncident pas avec l’Italie',
    },
    chVsIt: {
      title: (y1) => `Jours fériés : Suisse vs Italie ${y1}`,
      description:
        'Jours fériés du Tessin et d’Italie comparés : lesquels diffèrent et quels jours le frontalier doit quand même aller travailler.',
      eyebrow: 'Comparaison frontalier',
      h1: 'Jours fériés : Suisse (Tessin) vs Italie',
      lede: (tiOnly, itOnly) =>
        `${tiOnly} jours fériés ne valent qu’au Tessin et ${itOnly} qu’en Italie : voici la comparaison complète pour ceux qui vivent en Italie et travaillent en Suisse.`,
      intro:
        'Ce qui intéresse le frontalier n’est pas la liste mais la comparaison : les jours où le Tessin ferme et où l’Italie travaille, le frontalier reste en général chez lui ; les jours où l’Italie ferme mais où le Tessin travaille, il doit tout de même se présenter en Suisse. Le tableau ci-dessous indique, pour chaque jour férié, s’il est reconnu au Tessin, en Italie ou dans les deux.',
      tiOnlyHeading: 'Jours fériés uniquement au Tessin (l’Italie travaille)',
      tiOnlyIntro:
        'Ces jours-là, on ne travaille généralement pas au Tessin, alors qu’en Italie c’est un jour ouvré normal. Pour le travail en équipe, la santé et le commerce, c’est le contrat qui compte :',
      itOnlyHeading: 'Jours fériés uniquement en Italie (le Tessin travaille)',
      itOnlyIntro: 'Ces jours-là, l’Italie est fermée mais le frontalier travaille normalement en Suisse :',
      statBothLabel: 'Communs aux deux pays',
      statTiOnlyLabel: 'Tessin seulement',
      statItOnlyLabel: 'Italie seulement',
      worksInCh: 'Le frontalier travaille en Suisse',
      closedLabel: 'Férié',
      openLabel: 'Ouvré',
    },
    faqs: [
      {
        q: 'Quels jours fériés le Tessin a-t-il que l’Italie n’a pas ?',
        a: 'Fériés au Tessin mais pas en Italie : Saint-Joseph (19 mars), Ascension, Lundi de Pentecôte, Fête-Dieu, Saints Pierre et Paul (29 juin) et la Fête nationale suisse (1er août). Ces jours-là, le frontalier ne travaille généralement pas ; pour le travail en équipe, la santé et le commerce, c’est le contrat qui compte.',
      },
      {
        q: 'Quelles fêtes italiennes ne valent pas au Tessin ?',
        a: 'La Fête de la Libération (25 avril) et la Fête de la République (2 juin) sont fériées en Italie mais pas au Tessin : ces jours-là le frontalier travaille normalement en Suisse.',
      },
      {
        q: 'Le frontalier est-il payé les jours fériés suisses ?',
        a: 'Seul le 1er août est payé de par la loi. Pour les autres jours fériés, c’est le contrat, individuel ou collectif, qui compte : avec un salaire mensuel, la paie ne change en général pas ; avec un salaire horaire, il faut vérifier. C’est pareil pour qui habite au Tessin.',
      },
      {
        ticinoOnly: true,
        q: 'Le Vendredi saint est-il férié au Tessin ?',
        a: 'Non. Le Vendredi saint n’est pas un jour férié officiel au Tessin, ni en Italie. Le lundi de Pâques, lui, est férié.',
      },
    ],
    sourceLabel: 'Source officielle de la liste des jours fériés : Canton du Tessin,',
  },
};

// ── Render ────────────────────────────────────────────────────────────────

interface RenderResult {
  readonly urlPath: string;
  readonly html: string;
  readonly wordCount: number;
}

function checkMark(on: boolean, label: string): string {
  return on
    ? `<span aria-label="${esc(label)}" style="color:var(--color-success,#16a34a);font-weight:700">✓</span>`
    : `<span aria-label="—" style="color:var(--color-body);opacity:.5">—</span>`;
}

function renderPage(opts: {
  locale: HolidayLocale;
  page: HolidayPageId;
  dateStamp: string;
  distDir?: string;
  /**
   * Locales whose page for THIS `page` id the build will actually write. The
   * `MIN_INDEXABLE_WORDS` floor below is evaluated per locale (and per page
   * id), so it can drop DE while keeping IT — and an hreflang block built
   * from the full `HOLIDAY_LOCALES` list would then advertise a page nothing
   * wrote (the #5114 `missingTarget` class). Pass 1 of the caller's two-pass
   * render leaves this at the empty default: it only reads `wordCount`, which
   * is derived from the body and does not depend on the hreflang block.
   */
  eligibleLocales?: ReadonlySet<string>;
}): RenderResult {
  const { locale, page, dateStamp, distDir, eligibleLocales = new Set<string>() } = opts;
  const L = COPY[locale];
  // y1 = the year readers search now (leads title, H1 and the first table),
  // y2 = the other covered year.
  const { ds, focus: y1, other: y2 } = datasetFor(dateStamp);
  const holidays = ds.holidays;

  const urlPath = buildHolidaysLandingPath(locale, page);
  const canonicalUrl = `${BASE_URL}${urlPath}`;
  const homeUrl = locale === 'it' ? `${BASE_URL}/` : `${BASE_URL}/${locale}/`;
  const hubUrl = `${BASE_URL}${L.breadcrumbHubPath}`;
  const calcUrl = `${BASE_URL}${CALCULATOR_URL[locale]}`;
  const guideUrl = `${BASE_URL}${PERMITS_GUIDE_URL[locale]}`;

  const tiOnly = holidays.filter((h) => h.coincidence === 'ticino-only');
  const itOnly = holidays.filter((h) => h.coincidence === 'italy-only');
  const both = holidays.filter((h) => h.coincidence === 'both');
  const ticinoDays = holidays.filter((h) => h.ticino && h.dates[String(y1)]);
  const tiCount = ticinoDays.length;
  const weekdayOf = (h: HolidayRecord): number => new Date(`${h.dates[String(y1)]}T00:00:00Z`).getUTCDay();
  const weekdayCount = ticinoDays.filter((h) => weekdayOf(h) !== 0 && weekdayOf(h) !== 6).length;
  const bridges = computeBridges(holidays, y1, locale);

  // hreflang (4 locales + x-default IT), emitted only when every locale's
  // page for this `page` id is actually written this build — otherwise
  // nothing, since a partial set only trades audit-hreflang's [missingTarget]
  // for [tooFew] (#5114).
  const alternates = buildLocaleAlternateBlock({
    eligibleLocales,
    hrefFor: (alt) => `${BASE_URL}${buildHolidaysLandingPath(alt as HolidayLocale, page)}`,
    indent: '    ',
  });

  const isTicino = page === 'ticino';
  const title = isTicino ? L.ticino.title(y1) : L.chVsIt.title(y1);
  const description = isTicino ? L.ticino.description(y1, y2, tiCount, bridges.length) : L.chVsIt.description;
  const eyebrow = isTicino ? L.ticino.eyebrow : L.chVsIt.eyebrow;
  const h1 = isTicino ? L.ticino.h1(y1, y2) : L.chVsIt.h1;
  const lede = isTicino ? L.ticino.lede(tiCount, y1, weekdayCount) : L.chVsIt.lede(tiOnly.length, itOnly.length);

  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: L.breadcrumbHome, item: homeUrl },
      { '@type': 'ListItem', position: 2, name: L.breadcrumbHub, item: hubUrl },
      { '@type': 'ListItem', position: 3, name: h1, item: canonicalUrl },
    ],
  };

  const faqs = L.faqs.filter((f) => isTicino || !f.ticinoOnly);
  const faqLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: faqs.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  };

  // One description of the hero, used three times: the <img>, `Article.image`
  // and `og:image`. Declared once so the JSON-LD and the OG tag cannot end up
  // naming a different card than the one on the page — they all derive their
  // URL from this single (family, key, locale).
  const hero: SeoHeroImageOpts = { family: 'holidays', key: page, locale, headline: h1, eyebrow, alt: h1 };

  const articleLd = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    headline: h1,
    description: guardArticleJsonLdDescription(description),
    image: seoHeroImageObject(hero),
    inLanguage: locale,
    url: canonicalUrl,
    author: { '@type': 'Organization', '@id': `${BASE_URL}/#organization`, name: 'Frontaliere Ticino', url: `${BASE_URL}/` },
    publisher: {
      '@type': 'Organization',
      '@id': `${BASE_URL}/#organization`,
      name: 'Frontaliere Ticino',
      url: `${BASE_URL}/`,
      logo: imageObjectLd({ url: `${BASE_URL}/icons/icon-512x512.png`, width: 512, height: 512 }),
    },
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
  };

  // Shared style block for table + FAQ (byte-thrifty, avoids inline dup).
  const styleBlock = `<style>.hd{${TABLE_HEAD_STYLE}}.hc{${TABLE_CELL_STYLE}}.hf{margin:0 0 10px;padding:14px 16px;background:var(--color-surface-alt);border:1px solid var(--color-edge);border-radius:12px}.hfs{font-weight:700;cursor:pointer;color:var(--color-heading);line-height:1.45}.hfa{margin:10px 0 0;color:var(--color-body);line-height:1.65}</style>`;

  // Statistics tiles differ per page.
  const statTilesHtml = isTicino
    ? renderStatGrid([
        { label: L.ticino.statFestiviLabel, value: String(tiCount), tone: 'accent' },
        { label: L.ticino.statBridgesLabel, value: String(bridges.length), tone: 'success' },
        { label: L.ticino.statNonCoincLabel, value: String(tiOnly.length + itOnly.length), tone: 'warning' },
      ])
    : renderStatGrid([
        { label: L.chVsIt.statBothLabel, value: String(both.length), tone: 'accent' },
        { label: L.chVsIt.statTiOnlyLabel, value: String(tiOnly.length), tone: 'success' },
        { label: L.chVsIt.statItOnlyLabel, value: String(itOnly.length), tone: 'warning' },
      ]);

  // Calendar table (ticino page): TI holidays for y1 + y2.
  function calendarTable(year: number): string {
    const rows = holidays
      .filter((h) => h.ticino && h.dates[String(year)])
      .sort((a, b) => a.dates[String(year)].localeCompare(b.dates[String(year)]))
      .map((h) => {
        const coincClass =
          h.coincidence === 'ticino-only'
            ? ' style="background:var(--color-surface-alt)"'
            : '';
        return `<tr${coincClass}><td class="hc">${esc(formatDate(h.dates[String(year)], locale))}</td><td class="hc">${esc(h.name[locale])}</td><td class="hc" style="text-align:center">${checkMark(h.ticino, L.tableHeadTicino)}</td><td class="hc" style="text-align:center">${checkMark(h.italy, L.tableHeadItaly)}</td></tr>`;
      })
      .join('');
    return `<div class="s-card" style="overflow-x:auto;padding:0;border-radius:14px"><table aria-label="${esc(L.ticino.calendarTitle(year))}" style="width:100%;border-collapse:collapse"><caption style="text-align:left;padding:12px 14px;font-weight:700">${esc(L.ticino.calendarTitle(year))}</caption><thead><tr><th class="hd">${esc(L.tableHeadDate)}</th><th class="hd">${esc(L.tableHeadHoliday)}</th><th class="hd" style="text-align:center">${esc(L.tableHeadTicino)}</th><th class="hd" style="text-align:center">${esc(L.tableHeadItaly)}</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  // Comparison table (ch-vs-it page): all holidays y1 with TI/IT flags.
  function comparisonTable(): string {
    const rows = holidays
      .filter((h) => h.dates[String(y1)])
      .sort((a, b) => a.dates[String(y1)].localeCompare(b.dates[String(y1)]))
      .map((h) => {
        const rowStyle =
          h.coincidence !== 'both' ? ' style="background:var(--color-surface-alt)"' : '';
        return `<tr${rowStyle}><td class="hc">${esc(formatDate(h.dates[String(y1)], locale))}</td><td class="hc">${esc(h.name[locale])}</td><td class="hc" style="text-align:center">${checkMark(h.ticino, L.tableHeadTicino)}</td><td class="hc" style="text-align:center">${checkMark(h.italy, L.tableHeadItaly)}</td></tr>`;
      })
      .join('');
    return `<div class="s-card" style="overflow-x:auto;padding:0;border-radius:14px"><table aria-label="${esc(L.chVsIt.h1)}" style="width:100%;border-collapse:collapse"><thead><tr><th class="hd">${esc(L.tableHeadDate)}</th><th class="hd">${esc(L.tableHeadHoliday)}</th><th class="hd" style="text-align:center">${esc(L.tableHeadTicino)}</th><th class="hd" style="text-align:center">${esc(L.tableHeadItaly)}</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function nonCoincList(items: readonly HolidayRecord[]): string {
    return `<ul style="margin:8px 0 0;padding-left:20px;line-height:1.7">${items
      .map((h) => `<li><strong>${esc(h.name[locale])}</strong> — ${esc(formatDate(h.dates[String(y1)], locale))}</li>`)
      .join('')}</ul>`;
  }

  function bridgesBlock(): string {
    // Friday or Monday off: three days in a row without using leave.
    const longWeekends = ticinoDays
      .filter((h) => weekdayOf(h) === 1 || weekdayOf(h) === 5)
      .sort((a, b) => a.dates[String(y1)].localeCompare(b.dates[String(y1)]));
    if (bridges.length === 0 && longWeekends.length === 0) return '';
    const items = bridges
      .map(
        (b) =>
          `<li><strong>${esc(b.holiday)}</strong> (${esc(b.holidayDate)}) → ${esc(formatDate(b.bridgeDay, locale))}</li>`,
      )
      .join('');
    return `<section class="s-KZc0LQ"><h2 style="${H2_STYLE}">${esc(L.bridgesTitle)}</h2>${bridges.length > 0 ? `<p style="${BODY_STYLE};max-width:780px">${esc(L.bridgesIntro(y1))}</p><ul style="margin:8px 0 0;padding-left:20px;line-height:1.7">${items}</ul>` : ''}${longWeekends.length > 0 ? `<p style="${BODY_STYLE};max-width:780px">${esc(L.longWeekends)}</p>${nonCoincList(longWeekends)}` : ''}</section>`;
  }

  // Which official days forbid work and which leave it to the contract.
  function sundayLikeBlock(): string {
    const names = (sunday: boolean) => ticinoDays
      .filter((h) => TICINO_SUNDAY_LIKE_IDS.has(h.id) === sunday)
      .map((h) => esc(h.name[locale]))
      .join(', ');
    return `<section class="s-KZc0LQ"><h2 style="${H2_STYLE}">${esc(L.sundayLikeTitle)}</h2><p style="${BODY_STYLE};max-width:780px">${esc(L.sundayLike)} <strong>${names(true)}</strong>.</p><p style="${BODY_STYLE};max-width:780px">${esc(L.notSundayLike)} <strong>${names(false)}</strong>.</p></section>`;
  }

  const faqHtml = faqs
    .map((f) => `<details class="hf"><summary class="hfs">${esc(f.q)}</summary><p class="hfa">${esc(f.a)}</p></details>`)
    .join('');

  // Related links — cross-link the sibling page + calculator + guide.
  const siblingPage: HolidayPageId = isTicino ? 'ch-vs-it' : 'ticino';
  const siblingUrl = `${BASE_URL}${buildHolidaysLandingPath(locale, siblingPage)}`;
  const siblingLabel = isTicino ? L.chVsIt.h1 : L.ticino.h1(y1, y2);
  const schoolLabel: Record<HolidayLocale, string> = {
    it: `Vacanze scolastiche Ticino ${y1}`,
    en: `Ticino school holidays ${y1}`,
    de: `Schulferien Tessin ${y1}`,
    fr: `Vacances scolaires Tessin ${y1}`,
  };
  const relatedHtml = [
    { href: siblingUrl, label: siblingLabel },
    // Only for a year whose official school calendar is out.
    ...(schoolCalendarFor(y1)
      ? [{ href: `${BASE_URL}${buildSchoolCalendarPath(locale, y1)}`, label: schoolLabel[locale] }]
      : []),
    { href: guideUrl, label: L.ctaGuide },
    { href: calcUrl, label: L.ctaCalc.replace(' →', '') },
  ]
    .map((r) => `<li style="margin:4px 0"><a href="${esc(r.href)}" style="${LINK_ACCENT_STYLE}">${esc(r.label)}</a></li>`)
    .join('');

  const body = `
    ${styleBlock}
    <nav class="s-bcr">
      <a href="${esc(homeUrl)}" class="s-bcl">${esc(L.breadcrumbHome)}</a>
      <span> / </span>
      <a href="${esc(hubUrl)}" class="s-bcl">${esc(L.breadcrumbHub)}</a>
      <span> / </span>
      <span>${esc(h1)}</span>
    </nav>
    <header>
      <p style="${HERO_EYEBROW_STYLE}">${esc(eyebrow)}</p>
      <h1 style="${H1_STYLE}">${esc(h1)}</h1>
      <p style="${LEDE_STYLE}">${esc(lede)}</p>
    </header>
    <section class="s-KZc0LQ">${isTicino ? calendarTable(y1) : comparisonTable()}</section>
    ${statTilesHtml}
    ${isTicino ? bridgesBlock() : ''}
    ${renderSeoHeroImage(hero)}
    <p class="text-sm font-medium text-accent mt-1">${esc(formatPageGenerationDate(dateStamp, locale))}</p>
    <div class="s-KZc0LQ"><a href="${esc(calcUrl)}" class="s-cta">${esc(L.ctaCalc)}</a></div>
    <section class="s-KZc0LQ">
      <p style="${BODY_STYLE};max-width:820px">${esc(isTicino ? L.ticino.intro : L.chVsIt.intro)}</p>
    </section>
    ${
      isTicino
        ? `<section class="s-KZc0LQ">${calendarTable(y2)}</section>
           ${sundayLikeBlock()}
           <section class="s-KZc0LQ">
             <h2 style="${H2_STYLE}">${esc(L.nonCoincTitle)}</h2>
             <h3 style="${H3_STYLE}">${esc(L.chVsIt.tiOnlyHeading)}</h3>
             <p style="${BODY_STYLE};max-width:780px">${esc(L.chVsIt.tiOnlyIntro)}</p>
             ${nonCoincList(tiOnly)}
             <h3 style="${H3_STYLE}">${esc(L.chVsIt.itOnlyHeading)}</h3>
             <p style="${BODY_STYLE};max-width:780px">${esc(L.chVsIt.itOnlyIntro)}</p>
             ${nonCoincList(itOnly)}
           </section>`
        : `<section class="s-KZc0LQ">
             <h2 style="${H2_STYLE}">${esc(L.chVsIt.tiOnlyHeading)}</h2>
             <p style="${BODY_STYLE};max-width:780px">${esc(L.chVsIt.tiOnlyIntro)}</p>
             ${nonCoincList(tiOnly)}
             <h3 style="${H3_STYLE}">${esc(L.chVsIt.itOnlyHeading)}</h3>
             <p style="${BODY_STYLE};max-width:780px">${esc(L.chVsIt.itOnlyIntro)}</p>
             ${nonCoincList(itOnly)}
           </section>
           ${bridgesBlock()}`
    }
    <p class="text-sm text-muted">${esc(L.sourceLabel)} <a href="${esc(TICINO_HOLIDAYS_SOURCE_URL)}" rel="noopener" target="_blank" style="${LINK_ACCENT_STYLE}">${esc(TICINO_HOLIDAYS_LAW)}</a></p>
    <section class="s-KZc0LQ">
      <h2 style="${H2_STYLE}">${esc(L.faqTitle)}</h2>
      ${faqHtml}
    </section>
    <section class="s-KZc0LQ">
      <h2 style="${H2_STYLE}">${esc(L.relatedLabel)}</h2>
      <ul style="list-style:none;padding:0;margin:0">${relatedHtml}</ul>
    </section>`;

  // buildSeoPageHtml supplies the single crawler-facing main landmark. Keep
  // the page layout class on a neutral wrapper so holiday pages do not nest
  // a second main inside the shared SEO shell.
  const bodyHtml = `<div class="s-xzWvwM">${body}</div>`;
  const wordCount = countHtmlBodyWords(body);

  const html = buildSeoPageHtml({
    locale,
    title,
    description,
    canonicalUrl,
    robots: wordCount >= MIN_INDEXABLE_WORDS ? 'index,follow' : 'noindex,follow',
    ogType: 'article',
    ogLocale: OG_LOCALE[locale],
    // Without this the page shared the site-wide /og-image.png with every
    // other page on the site. The card carries this page's own headline.
    ogImage: seoHeroImageUrl(hero),
    ogImageWidth: SEO_HERO_WIDTH,
    ogImageHeight: SEO_HERO_HEIGHT,
    ogImageType: 'image/webp',
    ogImageAlt: h1,
    hreflangHtml: alternates,
    jsonLdScripts: [
      JSON.stringify(breadcrumbLd),
      JSON.stringify(articleLd),
      JSON.stringify(faqLd),
    ],
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'guida', activeSubTab: 'first-day' },
  });

  return { urlPath, html, wordCount };
}

// ── Sitemap ───────────────────────────────────────────────────────────────

function buildSitemapXml(
  entries: ReadonlyArray<{ canonical: string; alternates: readonly string[] }>,
  today: string,
): string {
  const urls = entries
    .map(({ canonical, alternates }) => {
      const alts = alternates
        .map((a) => {
          const [lang, ...rest] = a.split('|');
          return `    <xhtml:link rel="alternate" hreflang="${lang}" href="${rest.join('|')}" />`;
        })
        .join('\n');
      return `  <url>\n    <loc>${BASE_URL}${canonical}</loc>\n${alts}\n    <changefreq>monthly</changefreq>\n    <priority>0.6</priority>\n  </url>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n</urlset>\n`;
}

function patchSitemapIndex(distDir: string, dateStamp: string): void {
  const indexPath = np.join(distDir, 'sitemap.xml');
  if (!fs.existsSync(indexPath)) return;
  try {
    let idx = fs.readFileSync(indexPath, 'utf-8');
    if (!idx.includes('sitemap-holidays.xml')) {
      idx = idx.replace(
        '</sitemapindex>',
        `  <sitemap>\n    <loc>${BASE_URL}/sitemap-holidays.xml</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>\n</sitemapindex>`,
      );
    } else {
      idx = idx.replace(
        /(<loc>https:\/\/frontaliereticino\.ch\/sitemap-holidays\.xml<\/loc>\s*<lastmod>)\d{4}-\d{2}-\d{2}(<\/lastmod>)/,
        `$1${dateStamp}$2`,
      );
    }
    fs.writeFileSync(indexPath, idx, 'utf-8');
  } catch (err) {
    console.warn('[holidays] failed to patch sitemap index', err);
  }
}

// ── Plugin entry ────────────────────────────────────────────────────────────

export function holidaysLandingsPlugin(rootDir: string): Plugin {
  return {
    name: 'holidays-landings',
    apply: 'build',
    async closeBundle() {
      if (process.env.SKIP_HOLIDAYS === '1') {
        console.log('\x1b[33m[holidays]\x1b[0m Skipped (SKIP_HOLIDAYS=1)');
        return;
      }
      const distDir = np.resolve(rootDir, 'dist');
      if (!fs.existsSync(distDir)) return;

      const dateStamp = new Date().toISOString().slice(0, 10);
      const collector = new WriteCollector({ distDir, pluginName: 'holidaysLandingsPlugin' });
      const sitemapEntries: Array<{ canonical: string; alternates: readonly string[] }> = [];
      let pagesWritten = 0;
      let thinSkipped = 0;

      for (const pageId of HOLIDAY_PAGE_IDS) {
        // ── Pass 1: which locales clear the indexability floor? ────────────
        // The floor is per-locale AND per page id, so it can drop DE while
        // keeping IT for the same page. Settling the set BEFORE any page is
        // rendered for real is what makes it impossible to advertise a
        // landing that never gets written (#5114 class). `wordCount` derives
        // from the body alone, so this pass is unaffected by the empty
        // hreflang block it renders with.
        const eligibleLocales = new Set<string>(
          HOLIDAY_LOCALES.filter(
            (locale) =>
              renderPage({ locale, page: pageId, dateStamp, distDir }).wordCount >=
              MIN_INDEXABLE_WORDS,
          ),
        );

        // Sitemap alternates track the same set: an ineligible locale has no
        // page, so advertising it would point the crawler at a 404.
        const altLinks = HOLIDAY_LOCALES.filter((alt) => eligibleLocales.has(alt)).map(
          (alt) => `${alt}|${BASE_URL}${buildHolidaysLandingPath(alt, pageId)}`,
        );
        if (eligibleLocales.has('it')) {
          altLinks.push(`x-default|${BASE_URL}${buildHolidaysLandingPath('it', pageId)}`);
        }

        // ── Pass 2: render for real, with the settled alternate set ────────
        let itWasWritten = false;
        for (const locale of HOLIDAY_LOCALES) {
          const rendered = renderPage({ locale, page: pageId, dateStamp, distDir, eligibleLocales });
          if (rendered.wordCount < MIN_INDEXABLE_WORDS) {
            thinSkipped++;
            console.warn(
              `\x1b[33m[holidays]\x1b[0m ${locale}/${pageId} below MIN_INDEXABLE_WORDS (${rendered.wordCount}) — skipping`,
            );
            continue;
          }
          const indexPath = np.join(distDir, rendered.urlPath, 'index.html');
          const flatPath = np.join(distDir, rendered.urlPath.replace(/\/+$/, '') + '.html');
          collector.add(indexPath, rendered.html);
          collector.add(flatPath, rendered.html);

          if (locale === 'it') {
            itWasWritten = true;
            sitemapEntries.push({ canonical: rendered.urlPath, alternates: altLinks });
          } else if (itWasWritten) {
            sitemapEntries.push({ canonical: rendered.urlPath, alternates: altLinks });
          }
          pagesWritten++;
        }
      }

      const t0 = Date.now();
      const written = await collector.flush();
      console.log(
        `\x1b[36m[holidays]\x1b[0m Generated ${pagesWritten} pages (${thinSkipped} thin-skipped) — flushed ${written} files in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
      );

      const carnivalEntries = await emitCarnivalLandings(rootDir, dateStamp);
      sitemapEntries.push(...carnivalEntries);
      if (sitemapEntries.length > 0) {
        try {
          fs.writeFileSync(
            np.join(distDir, 'sitemap-holidays.xml'),
            buildSitemapXml(sitemapEntries, dateStamp),
            'utf-8',
          );
        } catch (err) {
          console.warn('\x1b[33m[holidays]\x1b[0m sitemap write failed:', err);
        }
      }
      if (fs.existsSync(np.join(distDir, 'sitemap-holidays.xml'))) {
        patchSitemapIndex(distDir, dateStamp);
      }
    },
  };
}

// Test-only export.
export { renderPage as __renderHolidayPageForTest, computeBridges as __computeBridgesForTest };
