import { buildHolidaysDataset, holidayFocusYear } from './ticinoHolidaysCatalog.mjs';

export const TICINO_HOLIDAYS_EDITORIAL_PATHS = {
  it: '/tasse-e-pensione/festivita-ticino/',
  en: '/en/taxes-and-pension/ticino-public-holidays/',
  de: '/de/steuern-und-vorsorge/tessin-feiertage/',
  fr: '/fr/impots-et-retraite/jours-feries-tessin/',
} as const;

type Locale = keyof typeof TICINO_HOLIDAYS_EDITORIAL_PATHS;

const LOCALE_TAGS = { it: 'it-CH', en: 'en-GB', de: 'de-CH', fr: 'fr-CH' };
const LAW_URL = 'https://www3.ti.ch/CAN/RLeggi/public/index.php/raccolta-leggi/legge-piatta/num/568';
const LAW = `<a href="${LAW_URL}">RL 843.200</a>`;
const COPY = {
  it: {
    title: (year: number) => `Festività in Ticino ${year}: giorni pagati e ponti`,
    h1: (year: number) => `Festività in Ticino ${year}: calendario e regole sulla paga`,
    description: (year: number) => `Festività in Ticino ${year}: i 15 giorni ufficiali, quali sono pagati, i ponti e i festivi nel weekend. Il 24 e il 31 dicembre sono festivi?`,
    closingDays: (source: string) => `Il 24 e il 31 dicembre non figurano tra le 15 festività ufficiali del Ticino. La legge indica a parte le domeniche (art. 1, ${source}).`,
    calendar: '<a href="/giorni-festivi-ticino/">Calendario dei giorni festivi in Ticino</a>',
    headers: ['Data', 'Giorno', 'Festività', 'Festivo anche in Italia'],
    yes: 'Sì', no: 'No', none: 'Nessuno',
    weekend: 'Festività di sabato o domenica',
    bridges: 'Ponti con un giorno di ferie',
    longWeekends: 'Fine settimana lunghi senza ferie',
    leave: 'Ferie da prendere',
    schedule: 'Per chi lavora dal lunedì al venerdì. Le ferie vanno concordate con il datore di lavoro.',
    decemberQuestion: 'Il 24 e il 31 dicembre sono festivi in Ticino?',
  },
  en: {
    title: (year: number) => `Ticino public holidays ${year}: paid days and long weekends`,
    h1: (year: number) => `Ticino ${year}: which public holidays are paid?`,
    description: (year: number) => `Ticino public holidays ${year}: all 15 official dates, paid days, weekend holidays and bridge days. Are 24 and 31 December public holidays?`,
    closingDays: (source: string) => `24 and 31 December are absent from Ticino’s 15 official public holidays. The law lists Sundays separately (art. 1, ${source}).`,
    calendar: '<a href="/en/public-holidays-ticino/">Ticino public holiday calendar</a>',
    headers: ['Date', 'Day', 'Public holiday', 'Also a public holiday in Italy'],
    yes: 'Yes', no: 'No', none: 'None',
    weekend: 'Public holidays on a Saturday or Sunday',
    bridges: 'Long weekends with one day of leave',
    longWeekends: 'Long weekends without taking leave',
    leave: 'Day of leave',
    schedule: 'For people who work Monday to Friday. Agree any annual leave with your employer.',
    decemberQuestion: 'Are 24 and 31 December public holidays in Ticino?',
  },
  de: {
    title: (year: number) => `Feiertage im Tessin ${year}: bezahlte Tage und Brücken`,
    h1: (year: number) => `Tessiner Feiertage ${year}: Wann gibt es Lohn und Brückentage?`,
    description: (year: number) => `Feiertage im Tessin ${year}: alle 15 offiziellen Feiertage, bezahlte Tage, Wochenenden und Brückentage. Sind der 24. und 31. Dezember Feiertage?`,
    closingDays: (source: string) => `Der 24. und der 31. Dezember zählen im Tessin nicht zu den 15 offiziellen Feiertagen. Sonntage nennt das Gesetz gesondert (Art. 1, ${source}).`,
    calendar: '<a href="/de/feiertage-tessin/">Feiertagskalender für das Tessin</a>',
    headers: ['Datum', 'Wochentag', 'Feiertag', 'Auch in Italien ein Feiertag'],
    yes: 'Ja', no: 'Nein', none: 'Keine',
    weekend: 'Feiertage am Samstag oder Sonntag',
    bridges: 'Brücken mit einem Ferientag',
    longWeekends: 'Lange Wochenenden ohne Ferientag',
    leave: 'Ferientag',
    schedule: 'Für alle, die von Montag bis Freitag arbeiten. Ferien sind mit dem Arbeitgeber zu vereinbaren.',
    decemberQuestion: 'Sind der 24. und 31. Dezember im Tessin Feiertage?',
  },
  fr: {
    title: (year: number) => `Jours fériés au Tessin ${year} : jours payés et ponts`,
    h1: (year: number) => `Tessin ${year} : quels jours fériés sont payés ?`,
    description: (year: number) => `Jours fériés au Tessin ${year} : les 15 dates officielles, les jours payés, les week-ends et les ponts. Les 24 et 31 décembre sont-ils fériés ?`,
    closingDays: (source: string) => `Les 24 et 31 décembre ne figurent pas parmi les 15 jours fériés officiels du Tessin. La loi mentionne les dimanches séparément (art. 1, ${source}).`,
    calendar: '<a href="/fr/jours-feries-tessin/">Calendrier des jours fériés au Tessin</a>',
    headers: ['Date', 'Jour', 'Jour férié', 'Férié aussi en Italie'],
    yes: 'Oui', no: 'Non', none: 'Aucun',
    weekend: 'Jours fériés le samedi ou le dimanche',
    bridges: 'Ponts avec un jour de congé',
    longWeekends: 'Week-ends prolongés sans congé',
    leave: 'Jour de congé à poser',
    schedule: 'Pour les personnes qui travaillent du lundi au vendredi. Les congés sont à convenir avec l’employeur.',
    decemberQuestion: 'Les 24 et 31 décembre sont-ils fériés au Tessin ?',
  },
};

export function getTicinoHolidaySeo(locale: Locale, year = holidayFocusYear(new Date())) {
  const title = COPY[locale].title(year);
  const description = COPY[locale].description(year);
  return { title, description, ogTitle: title, ogDescription: description, h1: COPY[locale].h1(year) };
}

function asDate(iso: string) {
  return new Date(`${iso}T00:00:00Z`);
}

function offset(date: Date, days: number) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

function toIso(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function buildTicinoHolidaysEditorial(year: number, locale: Locale) {
  const copy = COPY[locale];
  const dateFormat = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(LOCALE_TAGS[locale], { timeZone: 'UTC', ...options });
  const dayAndMonth = dateFormat({ day: 'numeric', month: 'long' });
  const fullDate = dateFormat({ day: 'numeric', month: 'long', year: 'numeric' });
  const weekday = dateFormat({ weekday: 'long' });
  const list = new Intl.ListFormat(LOCALE_TAGS[locale], { type: 'conjunction' });
  const { holidays } = buildHolidaysDataset([year], '');
  const rows = holidays.filter((holiday) => holiday.ticino).map((holiday) => {
    const iso = holiday.dates[String(year)];
    const date = asDate(iso);
    return { ...holiday, iso, date, day: date.getUTCDay(), label: holiday.name[locale] };
  }).sort((a, b) => a.iso.localeCompare(b.iso));
  const dates = new Set(rows.map((row) => row.iso));
  const describe = (row: typeof rows[number]) => `${row.label} (${weekday.format(row.date)} ${dayAndMonth.format(row.date)})`;
  const weekend = rows.filter(({ day }) => day === 0 || day === 6);
  const bridges = rows.flatMap((row) => {
    if (row.day !== 2 && row.day !== 4) return [];
    const leave = offset(row.date, row.day === 2 ? -1 : 1);
    return dates.has(toIso(leave)) ? [] : [{ ...row, leave }];
  });
  const longWeekends = rows.filter(({ day }) => day === 1 || day === 5).map((row) => ({
    ...row,
    start: offset(row.date, row.day === 1 ? -2 : 0),
    end: offset(row.date, row.day === 5 ? 2 : 0),
  }));
  const bridgeText = bridges.map((row) => `${describe(row)} (${copy.leave}: ${weekday.format(row.leave)} ${dayAndMonth.format(row.leave)})`).join('; ');
  const longWeekendText = longWeekends.map((row) => `${row.label} (${dayAndMonth.formatRange(row.start, row.end)})`).join('; ');
  const weekendSummary = `${copy.weekend} (${year}): ${list.format(weekend.map(describe)) || copy.none}.`;
  const bridgeSummary = `${copy.bridges}: ${bridgeText || copy.none}. ${copy.longWeekends}: ${longWeekendText || copy.none}. ${copy.schedule}`;
  const table = `<div class="overflow-x-auto"><table class="w-full"><caption>${getTicinoHolidaySeo(locale, year).title}</caption><thead><tr>${copy.headers.map((label) => `<th scope="col" class="p-2 text-left">${label}</th>`).join('')}</tr></thead><tbody>${rows.map((row, index) => `<tr id="${index + 1}"><td class="p-2"><time datetime="${row.iso}">${fullDate.format(row.date)}</time></td><td class="p-2">${weekday.format(row.date)}</td><th scope="row" class="p-2 text-left">${row.label}</th><td class="p-2">${row.italy ? copy.yes : copy.no}</td></tr>`).join('')}</tbody></table></div>`;
  return {
    rows, dates, weekend, bridges, longWeekends, weekendSummary, bridgeSummary, table,
    opening: `<p>${copy.closingDays(LAW)} ${copy.calendar}.</p>`,
    decemberQuestion: copy.decemberQuestion,
    decemberAnswer: copy.closingDays('RL 843.200'),
    dateLabel: (row: typeof rows[number]) => `${weekday.format(row.date)} ${fullDate.format(row.date)}`,
    nationalDay: describe(rows.find((row) => row.id === 'festa-nazionale')!),
  };
}
