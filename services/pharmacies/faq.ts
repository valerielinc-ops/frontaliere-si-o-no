import type { Locale } from '../i18n';
import type { Pharmacy } from './types';
import { META_DESCRIPTION_MAX_CHARS } from '../../build-plugins/shared/titleSuffix';

export interface PharmacyFaqItem {
  question: string;
  answer: string;
}

export const DAY_LABELS: Record<Locale, Record<string, string>> = {
  it: {
    monday: 'lunedì', tuesday: 'martedì', wednesday: 'mercoledì', thursday: 'giovedì',
    friday: 'venerdì', saturday: 'sabato', sunday: 'domenica',
  },
  en: {
    monday: 'Monday', tuesday: 'Tuesday', wednesday: 'Wednesday', thursday: 'Thursday',
    friday: 'Friday', saturday: 'Saturday', sunday: 'Sunday',
  },
  de: {
    monday: 'Montag', tuesday: 'Dienstag', wednesday: 'Mittwoch', thursday: 'Donnerstag',
    friday: 'Freitag', saturday: 'Samstag', sunday: 'Sonntag',
  },
  fr: {
    monday: 'lundi', tuesday: 'mardi', wednesday: 'mercredi', thursday: 'jeudi',
    friday: 'vendredi', saturday: 'samedi', sunday: 'dimanche',
  },
};

export const PARTIAL_HOURS: Record<Locale, string> = {
  it: 'Orari pubblicati incompleti', en: 'Published hours are incomplete',
  de: 'Veröffentlichte Öffnungszeiten sind unvollständig', fr: 'Horaires publiés incomplets',
};

const CLOSED_HOUR_LABELS: Record<Locale, string> = {
  it: 'chiusa', en: 'closed', de: 'geschlossen', fr: 'fermée',
};
const UNKNOWN_DAY_LABELS: Record<Locale, string> = {
  it: 'giorno sconosciuto', en: 'unknown day', de: 'unbekannter Tag', fr: 'jour inconnu',
};
const META_DAY_LABELS: Record<Locale, Record<string, string>> = {
  it: { monday: 'lun', tuesday: 'mar', wednesday: 'mer', thursday: 'gio', friday: 'ven', saturday: 'sab', sunday: 'dom' },
  en: { monday: 'Mon', tuesday: 'Tue', wednesday: 'Wed', thursday: 'Thu', friday: 'Fri', saturday: 'Sat', sunday: 'Sun' },
  de: { monday: 'Mo', tuesday: 'Di', wednesday: 'Mi', thursday: 'Do', friday: 'Fr', saturday: 'Sa', sunday: 'So' },
  fr: { monday: 'lun', tuesday: 'mar', wednesday: 'mer', thursday: 'jeu', friday: 'ven', saturday: 'sam', sunday: 'dim' },
};
const META_HOURS_LABELS: Record<Locale, { complete: string; partial: string }> = {
  it: { complete: 'Orari', partial: 'Orari parziali' },
  en: { complete: 'Hours', partial: 'Partial hours' },
  de: { complete: 'Öffnungszeiten', partial: 'Zeiten (teilweise)' },
  fr: { complete: 'Horaires', partial: 'Horaires partiels' },
};
const META_PHONE_LABELS: Record<Locale, string> = { it: 'Tel.', en: 'Tel.', de: 'Tel.', fr: 'Tél.' };
const WEEKDAY_ORDER = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

export function hoursAreComplete(pharmacy: Pharmacy): boolean {
  const rows = pharmacy.openingHours || [];
  if (rows.some((hour) => !WEEKDAY_ORDER.includes(hour.dayOfWeek))) return false;
  return WEEKDAY_ORDER.every((day) => {
    const entries = rows.filter((hour) => hour.dayOfWeek === day);
    return entries.length > 0 && entries.every((hour) => hour.isClosed || Boolean(hour.opens && hour.closes))
      && !(entries.some((hour) => hour.isClosed) && entries.some((hour) => !hour.isClosed));
  });
}

function publishedHoursByDay(pharmacy: Pharmacy, locale: Locale): Map<string, string[]> {
  const days = new Map<string, string[]>();
  for (const hour of pharmacy.openingHours || []) {
    if (!hour.isClosed && (!hour.opens || !hour.closes)) continue;
    const values = days.get(hour.dayOfWeek) || [];
    values.push(hour.isClosed ? CLOSED_HOUR_LABELS[locale] : `${hour.opens}–${hour.closes}`);
    days.set(hour.dayOfWeek, values);
  }
  return days;
}

export function publishedHours(pharmacy: Pharmacy, locale: Locale): string {
  return [...publishedHoursByDay(pharmacy, locale)]
    .map(([day, values]) => `${DAY_LABELS[locale][day] || UNKNOWN_DAY_LABELS[locale]}: ${values.join(', ')}`)
    .join('; ');
}

function compactPublishedHours(pharmacy: Pharmacy, locale: Locale): string {
  const days = publishedHoursByDay(pharmacy, locale);
  const unknownOrder = new Map([...days.keys()].filter((day) => !WEEKDAY_ORDER.includes(day)).map((day, index) => [day, index] as const));
  const orderedDays = [...days].sort(([left], [right]) => {
    const leftIndex = WEEKDAY_ORDER.indexOf(left);
    const rightIndex = WEEKDAY_ORDER.indexOf(right);
    return (leftIndex < 0 ? WEEKDAY_ORDER.length + (unknownOrder.get(left) || 0) : leftIndex)
      - (rightIndex < 0 ? WEEKDAY_ORDER.length + (unknownOrder.get(right) || 0) : rightIndex);
  });
  const grouped = new Map<string, { days: string[]; values: string[]; known: boolean }>();
  for (const [day, values] of orderedDays) {
    const dayIndex = WEEKDAY_ORDER.indexOf(day);
    const known = dayIndex >= 0;
    const groupingValues = known ? [...values].sort() : values;
    const key = known ? JSON.stringify(groupingValues) : `unknown:${day}`;
    const group = grouped.get(key);
    if (group) group.days.push(day);
    else grouped.set(key, { days: [day], values, known });
  }
  const groups = [...grouped.values()].sort((left, right) => {
    const leftDay = left.days[0];
    const rightDay = right.days[0];
    const leftIndex = WEEKDAY_ORDER.indexOf(leftDay);
    const rightIndex = WEEKDAY_ORDER.indexOf(rightDay);
    return (leftIndex < 0 ? WEEKDAY_ORDER.length + (unknownOrder.get(leftDay) || 0) : leftIndex)
      - (rightIndex < 0 ? WEEKDAY_ORDER.length + (unknownOrder.get(rightDay) || 0) : rightIndex);
  });
  return groups.map((group) => {
    const dayRuns: string[][] = [];
    for (const day of group.days) {
      const previousRun = dayRuns[dayRuns.length - 1];
      const previousIndex = previousRun ? WEEKDAY_ORDER.indexOf(previousRun[previousRun.length - 1]) : -1;
      const currentIndex = WEEKDAY_ORDER.indexOf(day);
      if (previousRun && group.known && currentIndex === previousIndex + 1) previousRun.push(day);
      else dayRuns.push([day]);
    }
    const dayLabel = dayRuns.map((run) => {
      const start = META_DAY_LABELS[locale][run[0]] || UNKNOWN_DAY_LABELS[locale];
      const end = META_DAY_LABELS[locale][run[run.length - 1]] || UNKNOWN_DAY_LABELS[locale];
      return run.length === 1 ? start : `${start}–${end}`;
    }).join(', ');
    return `${dayLabel}: ${group.values.join(', ')}`;
  }).join('; ');
}

export function pharmacyHoursMeta(pharmacy: Pharmacy, locale: Locale): string {
  const summary = compactPublishedHours(pharmacy, locale);
  if (!summary) return '';
  const label = hoursAreComplete(pharmacy) ? META_HOURS_LABELS[locale].complete : META_HOURS_LABELS[locale].partial;
  return ` ${label}: ${summary}.`;
}

function compactPharmacyStreetAddress(address: string): string {
  const normalized = String(address || '').replace(/\s+/g, ' ').trim();
  const street = normalized.match(/\b(?:via|viale|piazza|corso|largo|vicolo|strada|route|rue|chemin|strasse|straße|weg|platz)\b[^,;]*/i)?.[0];
  return (street || normalized).replace(/\s*[-,]?\s*(?:cp|cap)\s*\d+\s*$/i, '').trim();
}

/** Compose the title, published hours and contact into the shared SERP budget. */
export function pharmacyMetaDescription(pharmacy: Pharmacy, title: string, locale: Locale): string {
  const hours = pharmacyHoursMeta(pharmacy, locale);
  const postalCity = [pharmacy.postalCode, pharmacy.city].filter(Boolean).join(' ');
  const fullAddress = [pharmacy.address, postalCity].filter(Boolean).join(', ');
  const street = compactPharmacyStreetAddress(pharmacy.address);
  const addressOptions = [...new Set([
    fullAddress,
    [street, postalCity].filter(Boolean).join(', '),
    street,
    ...(!street ? [postalCity, pharmacy.city].filter(Boolean) : []),
  ].filter(Boolean))];
  const titleWithoutGenericPrefix = title.replace(/^Farmacia\s+/i, '');
  const titleWithoutCity = titleWithoutGenericPrefix.endsWith(` — ${pharmacy.city}`)
    ? titleWithoutGenericPrefix.slice(0, -(` — ${pharmacy.city}`).length)
    : titleWithoutGenericPrefix;
  const titleOptions = [...new Set([title, titleWithoutGenericPrefix, titleWithoutCity])];
  const phone = pharmacy.phone ? ` ${META_PHONE_LABELS[locale]} ${pharmacy.phone}.` : '';
  const city = String(pharmacy.city || '').toLowerCase();

  for (const address of addressOptions) {
    for (const descriptionTitle of titleOptions) {
      if (city && !descriptionTitle.toLowerCase().includes(city) && !address.toLowerCase().includes(city)) continue;
      const candidate = `${descriptionTitle}.${hours}${address ? ` ${address}.` : ''}${phone}`;
      if (candidate.length <= META_DESCRIPTION_MAX_CHARS) return candidate;
    }
  }

  // If the localized hours heading itself is what exceeds the budget, remove
  // that heading before considering any omission of schedule data. Every day
  // group and interval stays intact in this compact form.
  const summary = compactPublishedHours(pharmacy, locale);
  const compactPhone = pharmacy.phone ? ` ${pharmacy.phone}.` : '';
  const hoursWithoutHeading = summary ? ` ${summary}.` : '';
  for (const contact of [phone, compactPhone]) {
    for (const address of addressOptions) {
      for (const descriptionTitle of titleOptions) {
        if (city && !descriptionTitle.toLowerCase().includes(city) && !address.toLowerCase().includes(city)) continue;
        const candidate = `${descriptionTitle}.${hoursWithoutHeading}${address ? ` ${address}.` : ''}${contact}`;
        if (candidate.length <= META_DESCRIPTION_MAX_CHARS) return candidate;
      }
    }
  }

  // Long registered pharmacy names can consume the whole SERP budget before
  // the complete schedule fits. Keep the city and every published hour, and
  // drop the redundant name/address/contact from the description; the page
  // title and body still carry the full pharmacy identity and address.
  const conciseTitleOptions = [...new Set([
    ...titleOptions.filter((descriptionTitle) => !city || descriptionTitle.toLowerCase().includes(city)),
    pharmacy.city,
  ].filter(Boolean))];
  for (const descriptionTitle of conciseTitleOptions) {
    for (const schedule of [hours, hoursWithoutHeading]) {
      const candidate = `${descriptionTitle}.${schedule}`;
      if (candidate.length <= META_DESCRIPTION_MAX_CHARS) return candidate;
    }
  }

  throw new Error(`Pharmacy metadata for ${pharmacy.slug} cannot fit all published hours and contact details in ${META_DESCRIPTION_MAX_CHARS} characters`);
}

function hoursSummary(pharmacy: Pharmacy, locale: Locale): string {
  if (!pharmacy.openingHours?.length) {
    return locale === 'it'
      ? 'La fonte non pubblica orari verificabili per questa sede.'
      : locale === 'de'
        ? 'Die Quelle veröffentlicht für diesen Standort keine überprüfbaren Öffnungszeiten.'
        : locale === 'fr'
          ? 'La source ne publie pas d’horaires vérifiables pour ce site.'
          : 'The source does not publish verifiable hours for this location.';
  }
  return pharmacy.openingHours.map((hour) => {
    const day = DAY_LABELS[locale][hour.dayOfWeek] || hour.dayOfWeek;
    const interval = hour.isClosed
      ? locale === 'it' ? 'chiusa' : locale === 'de' ? 'geschlossen' : locale === 'fr' ? 'fermée' : 'closed'
      : `${hour.opens}–${hour.closes}`;
    return `${day}: ${interval}`;
  }).join('; ');
}

function faqCopy(pharmacy: Pharmacy, locale: Locale): PharmacyFaqItem[] {
  const location = `${pharmacy.address}, ${pharmacy.postalCode} ${pharmacy.city}`;
  const phone = pharmacy.phone;
  const services = pharmacy.services?.length ? pharmacy.services.join(', ') : undefined;
  if (locale === 'it') {
    return [
      { question: `Dove si trova ${pharmacy.name}?`, answer: `${pharmacy.name} si trova in ${location}.` },
      { question: `Qual è il numero di telefono di ${pharmacy.name}?`, answer: phone ? `Il numero pubblicato per ${pharmacy.name} è ${phone}.` : 'La fonte indicata non pubblica un numero di telefono verificabile.' },
      { question: `Quali sono gli orari pubblicati di ${pharmacy.name}?`, answer: hoursSummary(pharmacy, locale) },
      { question: `Quali servizi sono pubblicati per ${pharmacy.name}?`, answer: services ? `I servizi pubblicati sono: ${services}.` : 'La fonte indicata non pubblica servizi verificabili per questa sede.' },
      { question: `Come posso verificare le informazioni su ${pharmacy.name}?`, answer: 'Controlla la fonte e la data di recupero mostrate nella scheda e contatta direttamente la farmacia: orari, turni e disponibilità possono cambiare.' },
    ];
  }
  if (locale === 'de') {
    return [
      { question: `Wo befindet sich ${pharmacy.name}?`, answer: `${pharmacy.name} befindet sich in ${location}.` },
      { question: `Wie lautet die Telefonnummer von ${pharmacy.name}?`, answer: phone ? `Die veröffentlichte Telefonnummer von ${pharmacy.name} ist ${phone}.` : 'Die angegebene Quelle veröffentlicht keine überprüfbare Telefonnummer.' },
      { question: `Welche Öffnungszeiten sind für ${pharmacy.name} veröffentlicht?`, answer: hoursSummary(pharmacy, locale) },
      { question: `Welche Leistungen sind für ${pharmacy.name} veröffentlicht?`, answer: services ? `Veröffentlicht sind: ${services}.` : 'Die angegebene Quelle veröffentlicht für diesen Standort keine überprüfbaren Leistungen.' },
      { question: `Wie kann ich die Angaben zu ${pharmacy.name} prüfen?`, answer: 'Prüfe die in der Seite angegebene Quelle und das Abrufdatum und kontaktiere die Apotheke direkt: Zeiten, Notdienst und Verfügbarkeit können sich ändern.' },
    ];
  }
  if (locale === 'fr') {
    return [
      { question: `Où se trouve ${pharmacy.name} ?`, answer: `${pharmacy.name} se trouve à ${location}.` },
      { question: `Quel est le numéro de téléphone de ${pharmacy.name} ?`, answer: phone ? `Le numéro publié de ${pharmacy.name} est ${phone}.` : 'La source indiquée ne publie pas de numéro de téléphone vérifiable.' },
      { question: `Quels sont les horaires publiés de ${pharmacy.name} ?`, answer: hoursSummary(pharmacy, locale) },
      { question: `Quels services sont publiés pour ${pharmacy.name} ?`, answer: services ? `Les services publiés sont : ${services}.` : 'La source indiquée ne publie pas de services vérifiables pour ce site.' },
      { question: `Comment vérifier les informations sur ${pharmacy.name} ?`, answer: 'Consultez la source et la date de collecte affichées sur la fiche et contactez directement la pharmacie : horaires, gardes et disponibilité peuvent changer.' },
    ];
  }
  return [
    { question: `Where is ${pharmacy.name} located?`, answer: `${pharmacy.name} is located at ${location}.` },
    { question: `What is the phone number for ${pharmacy.name}?`, answer: phone ? `The published phone number for ${pharmacy.name} is ${phone}.` : 'The cited source does not publish a verifiable phone number.' },
    { question: `What hours are published for ${pharmacy.name}?`, answer: hoursSummary(pharmacy, locale) },
    { question: `What services are published for ${pharmacy.name}?`, answer: services ? `The published services are: ${services}.` : 'The cited source does not publish verifiable services for this location.' },
    { question: `How can I verify information about ${pharmacy.name}?`, answer: 'Check the source and retrieval date shown on the page and contact the pharmacy directly: hours, duties and availability can change.' },
  ];
}

export function pharmacyFaqHeading(locale: Locale): string {
  return locale === 'it' ? 'Domande frequenti'
    : locale === 'de' ? 'Häufige Fragen'
      : locale === 'fr' ? 'Questions fréquentes'
        : 'Frequently asked questions';
}

export function pharmacyFaqItems(pharmacy: Pharmacy, locale: Locale): PharmacyFaqItem[] {
  return faqCopy(pharmacy, locale);
}

export function pharmacyFaqStructuredData(pharmacy: Pharmacy, locale: Locale, canonicalUrl: string): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    '@id': `${canonicalUrl}#faq`,
    mainEntity: pharmacyFaqItems(pharmacy, locale).map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer },
    })),
  };
}
