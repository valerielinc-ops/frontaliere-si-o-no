import { createHash } from 'node:crypto';
import { WINDOW_DAYS } from '../publish-pharmacy-duty-cantons.mjs';
import fs from 'node:fs/promises';
import sharp from 'sharp';

import { shiftDateKey, yearRoundDutyWindow } from '../../services/pharmacies/dutyCalendar.mjs';

const MONTHS = new Map([
  ['janvier', 1],
  ['jan.', 1],
  ['janv.', 1],
  ['février', 2],
  ['fevrier', 2],
  ['fév.', 2],
  ['fev.', 2],
  ['févr.', 2],
  ['fevr.', 2],
  ['mars', 3],
  ['avril', 4],
  ['mai', 5],
  ['juin', 6],
  ['juillet', 7],
  ['août', 8],
  ['aout', 8],
  ['septembre', 9],
  ['sept.', 9],
  ['octobre', 10],
  ['oct.', 10],
  ['novembre', 11],
  ['nov.', 11],
  ['décembre', 12],
  ['decembre', 12],
  ['déc.', 12],
  ['dec.', 12],
]);

const JURA_SOURCE_URL = 'https://www.jura.ch/fr/Autorites/Administration/CHA/SIC/Urgences/Numeros-d-urgence-Urgence.html';
const BASEL_STADT_SOURCE_URL = 'https://www.bs.ch/gd/md/hoheitliche-funktionen/kantonsapothekerin/liste-der-apotheken-basel-stadt';
const ZURICH_SOURCE_URL = 'https://www.avkz.ch/notfalldienst';
const SOLOTHURN_SOURCE_URL = 'https://avso.ch/notfalldienst-apotheken/';
const JURA_COVERAGE_NAME = 'Giura';
const BASEL_STADT_COVERAGE_NAME = 'Basilea Città';
const ZURICH_COVERAGE_NAME = 'Zurigo';
const SOLOTHURN_COVERAGE_NAME = 'Soletta · Dorneck-Thierstein, Olten e Soletta';
const BASEL_STADT_PHARMACY = Object.freeze({
  id: 'bs-24-stunden-apotheke-basel',
  name: '24 Stunden Apotheke Basel AG',
  city: 'Basel',
});
const ZURICH_PHARMACY = Object.freeze({
  id: 'zh-bellevue-apotheke',
  name: 'Bellevue Apotheke',
  city: 'Zürich',
});
const GERMAN_MONTHS = new Map([
  ['januar', 1],
  ['februar', 2],
  ['märz', 3],
  ['maerz', 3],
  ['april', 4],
  ['mai', 5],
  ['juni', 6],
  ['juli', 7],
  ['august', 8],
  ['september', 9],
  ['oktober', 10],
  ['november', 11],
  ['dezember', 12],
]);
const SOLOTHURN_REGIONS = Object.freeze({
  // AVSO supplies the date/identity assignment. The current cantonal health
  // page confirms the 10:00–12:00 interval for Olten/Solothurn, while Saner
  // Dornach publishes the current 09:00–12:00 Dorneck-Thierstein interval.
  'DORNECK-THIERSTEIN': Object.freeze({ key: 'dorneck-thierstein', coverageName: 'Dorneck-Thierstein', startsAt: '09:00', endsAt: '12:00' }),
  OLTEN: Object.freeze({ key: 'olten', coverageName: 'Olten', startsAt: '10:00', endsAt: '12:00' }),
  SOLOTHURN: Object.freeze({ key: 'solothurn', coverageName: 'Solothurn', startsAt: '10:00', endsAt: '12:00' }),
});
const SOLOTHURN_IDENTITIES = Object.freeze({
  'SANER APOTHEKE DORNACH': { id: 'so-dorneck-saner-apotheke-dornach', name: 'Saner Apotheke Dornach', city: 'Dornach', postalCode: '4143' },
  'APOTHEKE DROGERIE KURZ': { id: 'so-olten-apotheke-drogerie-kurz', name: 'Apotheke - Drogerie Kurz', city: 'Trimbach', postalCode: '4632' },
  'APOTHEKE - DROGERIE KURZ': { id: 'so-olten-apotheke-drogerie-kurz', name: 'Apotheke - Drogerie Kurz', city: 'Trimbach', postalCode: '4632' },
  'APOTHEKE ZUM KREUZ': { id: 'so-olten-apotheke-zum-kreuz', name: 'Apotheke zum Kreuz', city: 'Olten', postalCode: '4600' },
  'CENTRAL-APOTHEKE OLTEN': { id: 'so-olten-central-apotheke-olten', name: 'Central-Apotheke Olten', city: 'Olten', postalCode: '4600' },
  'DROPA DROGERIE APOTHEKE HAGENDORF': { id: 'so-olten-dropa-drogerie-apotheke-haegendorf', name: 'DROPA Drogerie Apotheke Hägendorf', city: 'Hägendorf', postalCode: '4614' },
  'DROGERIE APOTHEKE HAGENDORF': { id: 'so-olten-dropa-drogerie-apotheke-haegendorf', name: 'DROPA Drogerie Apotheke Hägendorf', city: 'Hägendorf', postalCode: '4614' },
  'HAMMER-APOTHEKE': { id: 'so-olten-hammer-apotheke', name: 'Hammer-Apotheke', city: 'Olten', postalCode: '4600' },
  'JURA APOTHEKE EICHENBERGER': { id: 'so-olten-jura-apotheke-eichenberger', name: 'Jura Apotheke Eichenberger', city: 'Dulliken', postalCode: '4657' },
  'APOTHEKE SANTE SALIPARK': { id: 'so-olten-apotheke-sante-saelipark', name: 'Apotheke Santé Sälipark', city: 'Olten', postalCode: '4600' },
  'SANER APOTHEKE OLTEN BIFANG': { id: 'so-olten-saner-apotheke-olten-bifang', name: 'Saner Apotheke Olten Bifang', city: 'Olten', postalCode: '4600' },
  'AMAVITA BIBERIST': { id: 'so-solothurn-amavita-biberist', name: 'Amavita Biberist', city: 'Biberist', postalCode: '4562' },
  'AMAVITA DERENDINGEN': { id: 'so-solothurn-amavita-derendingen', name: 'Amavita Derendingen', city: 'Derendingen', postalCode: '4552' },
  'AMBASSADOR APOTHEKE': { id: 'so-solothurn-ambassador-apotheke', name: 'Ambassador Apotheke', city: 'Solothurn', postalCode: '4500' },
  'APOTHEKE COOP-VITALITY - GRENCHEN': { id: 'so-solothurn-coop-vitality-grenchen', name: 'Apotheke Coop-Vitality - Grenchen', city: 'Grenchen', postalCode: '2540' },
  'COOP-VITALITY APOTHEKE - BIBERIST': { id: 'so-solothurn-coop-vitality-biberist', name: 'Coop-Vitality Apotheke - Biberist', city: 'Biberist', postalCode: '4562' },
  'MEDBASE APOTHEKE - GRENCHEN': { id: 'so-solothurn-medbase-grenchen', name: 'Medbase Apotheke - Grenchen', city: 'Grenchen', postalCode: '2540' },
  'MEDBASE APOTHEKE - OENSINGEN': { id: 'so-solothurn-medbase-oensingen', name: 'Medbase Apotheke - Oensingen', city: 'Oensingen', postalCode: '4702' },
  'MEDBASE APOTHEKE - SOLOTHURN': { id: 'so-solothurn-medbase-solothurn', name: 'Medbase Apotheke - Solothurn', city: 'Solothurn', postalCode: '4500' },
  'MEDBASE APOTHEKE - ZUCHWIL': { id: 'so-solothurn-medbase-zuchwil', name: 'Medbase Apotheke - Zuchwil', city: 'Zuchwil', postalCode: '4528' },
  'TOPPHARM HIRSCH-APOTHEKE': { id: 'so-solothurn-toppharm-hirsch-apotheke', name: 'TopPharm Hirsch-Apotheke', city: 'Solothurn', postalCode: '4500' },
  'WEISSENSTEIN APOTHEKE': { id: 'so-solothurn-weissenstein-apotheke', name: 'Weissenstein Apotheke', city: 'Langendorf', postalCode: '4513' },
});
const MOUTIER_SOURCE_NAME_BY_COLOUR = Object.freeze({
  blue: { id: 'ju-moutier-centre-migros', name: 'Centre Migros', city: 'Moutier' },
  green: { id: 'ju-moutier-centre-coop', name: 'Centre Coop', city: 'Moutier' },
  red: { id: 'ju-moutier-gare', name: 'Gare', city: 'Moutier' },
});

const AJOIE_AMAVITA_PORRENTRUY = Object.freeze({
  id: 'ju-ajoie-amavita-porrentruy',
  name: 'Amavita Porrentruy',
  city: 'Porrentruy',
});
const AJOIE_IDENTITIES = Object.freeze({
  AMAVITA: AJOIE_AMAVITA_PORRENTRUY,
  // The official Ajoie PDF now qualifies the same Porrentruy identity with
  // its street name. Keep the source alias on the canonical record instead of
  // treating the address-qualified label as a new pharmacy.
  'AMAVITA - MALVOISINS 1': AJOIE_AMAVITA_PORRENTRUY,
  'AMAVITA PORRENTRUY': AJOIE_AMAVITA_PORRENTRUY,
  // The same official PDF also omits one R in the city spelling on some rows.
  'AMAVITA PORRENTUY': AJOIE_AMAVITA_PORRENTRUY,
  'MILLIET VILLE': { id: 'ju-ajoie-milliet-ville', name: 'Amavita Milliet Ville', city: 'Porrentruy' },
  BENU: { id: 'ju-ajoie-benu-porrentruy', name: 'Benu Porrentruy', city: 'Porrentruy' },
  ERARD: { id: 'ju-ajoie-erard-alle', name: 'Pharmacie Erard', city: 'Alle' },
  NEUKOMM: { id: 'ju-ajoie-neukomm-courgenay', name: 'Pharmacie Neukomm', city: 'Courgenay' },
  'SUN STORE ESPLANADE': { id: 'ju-ajoie-sun-store-esplanade', name: 'Sun Store Esplanade', city: 'Porrentruy' },
  'SST MILLIET GARE': { id: 'ju-ajoie-sun-store-milliet-gare', name: 'Sun Store Milliet Gare', city: 'Porrentruy' },
});

const DELEMONT_IDENTITY_NAMES = Object.freeze([
  'Pharmacie du Jura',
  'Coop Vitality',
  'Benu-Ville',
  'Amavita Delémont',
  'Sun Store Bassecourt',
  'Benu-Gare',
  'Val Terbi',
  'Amavita Pré Guillaume',
  'Sun Store',
  'Voirol',
  'Tilleul',
  'Pharmacie du Centre',
  'Pharmacie du Canal',
]);

function normalizeWhitespace(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function stripHtml(value) {
  return normalizeWhitespace(String(value || '')
    .replace(/<br\s*\/?\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'"));
}

function normalizeKey(value) {
  return normalizeWhitespace(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
}

function monthNumber(value) {
  return MONTHS.get(normalizeWhitespace(value).toLocaleLowerCase('fr')) || null;
}

function parseDateParts(value) {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1])));
  return date.getUTCFullYear() === Number(match[3])
    && date.getUTCMonth() === Number(match[2]) - 1
    && date.getUTCDate() === Number(match[1])
    ? `${match[3]}-${match[2]}-${match[1]}`
    : null;
}

function isoDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function nextDate(value) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function localIso(dateKey, time) {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const lastSundayMarch = (() => {
    const value = new Date(Date.UTC(year, 2, 31));
    value.setUTCDate(31 - value.getUTCDay());
    return value.toISOString().slice(0, 10);
  })();
  const lastSundayOctober = (() => {
    const value = new Date(Date.UTC(year, 9, 31));
    value.setUTCDate(31 - value.getUTCDay());
    return value.toISOString().slice(0, 10);
  })();
  const [hour] = String(time).split(':').map(Number);
  const summerTime = (dateKey > lastSundayMarch && dateKey < lastSundayOctober)
    || (dateKey === lastSundayMarch && hour >= 3)
    || (dateKey === lastSundayOctober && hour < 3);
  const offset = summerTime ? '+02:00' : '+01:00';
  return new Date(`${dateKey}T${time}:00${offset}`).toISOString();
}

function identity(id, name, city, sourceUrl, fetchedAt, cantonCode = 'JU', sourceType = 'official') {
  return {
    id,
    name,
    city,
    cantonCode,
    country: 'CH',
    sourceUrl,
    sourceType,
    lastVerifiedAt: fetchedAt,
  };
}

function duty({ id, pharmacy, coverageName, startsAt, endsAt, dutyType = 'weekend', sourceUrl, fetchedAt, sourceType = 'official', coverageType = 'canton' }) {
  const expired = Date.parse(endsAt) <= Date.parse(fetchedAt);
  return {
    id,
    pharmacyId: pharmacy.id,
    pharmacyName: pharmacy.name,
    coverageType,
    coverageName,
    startsAt,
    endsAt,
    dutyType,
    status: expired ? 'expired' : 'verified',
    sourceUrl,
    sourceType,
    fetchedAt,
    verifiedAt: fetchedAt,
  };
}

function swissFetchWeek(fetchedAt) {
  const fetchedAtMs = Date.parse(fetchedAt);
  if (!Number.isFinite(fetchedAtMs)) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Zurich',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(fetchedAtMs));
  const values = Object.fromEntries(parts
    .filter((part) => part.type !== 'literal')
    .map((part) => [part.type, Number(part.value)]));
  const localDate = new Date(Date.UTC(values.year, values.month - 1, values.day));
  const weekday = localDate.getUTCDay() || 7;
  localDate.setUTCDate(localDate.getUTCDate() - weekday + 1);
  const startMs = localDate.getTime();
  localDate.setUTCDate(localDate.getUTCDate() + 7);
  return { year: values.year, startMs, endMs: localDate.getTime(), startDate: new Date(startMs).toISOString().slice(0, 10) };
}

function hasDutyInFetchWeek(rows, week) {
  // A fetch after the current Sunday's interval has ended correctly marks
  // that source row as expired. It still proves that the official calendar
  // covered the fetch week; operational consumers keep filtering to
  // `verified` rows when they publish a currently active duty.
  return rows.some((row) => (row.status === 'verified' || row.status === 'expired')
    && Date.parse(row.endsAt) > week.startMs
    && Date.parse(row.startsAt) < week.endMs);
}

function delemontIdentity(name, sourceUrl, fetchedAt) {
  const known = DELEMONT_IDENTITY_NAMES.find((candidate) => normalizeKey(candidate) === normalizeKey(name));
  if (!known) throw new Error(`Delémont pharmacy identity is not allowlisted: ${name}`);
  const cleanName = known;
  const id = `ju-delemont-${normalizeKey(cleanName).toLocaleLowerCase('en-US').replace(/[^a-z0-9]+/g, '-')}`;
  return identity(id, cleanName, 'Delémont', sourceUrl, fetchedAt);
}

function identityForAjoie(rawName, sourceUrl, fetchedAt) {
  const key = normalizeKey(rawName).replace(/^SUN STORE\s+/, 'SUN STORE ');
  const sourceIdentity = AJOIE_IDENTITIES[key] || AJOIE_IDENTITIES[normalizeWhitespace(rawName).toLocaleUpperCase('fr')];
  if (!sourceIdentity) throw new Error(`Ajoie pharmacy identity is not allowlisted: ${rawName}`);
  return identity(sourceIdentity.id, sourceIdentity.name, sourceIdentity.city, sourceUrl, fetchedAt);
}

function extractDelemontRows(text, { sourceUrl, fetchedAt, calendarYear = new Date().getUTCFullYear() } = {}) {
  const rows = [];
  const pharmacies = new Map();
  if (!String(text || '').trim()) throw new Error('Il PDF di Delémont non contiene testo estraibile');
  const lines = String(text || '').split(/\r?\n/);
  let previousMonth = null;
  let currentYear = calendarYear;
  for (const line of lines) {
    if (!/\bdu\s+sam\b/i.test(line) || !/\bau\s+sam\b/i.test(line)) continue;
    const match = /^\s*(.+?)\s+du\s+sam\s+(\d{1,2})\s+([^\s]+).*?au\s+sam\s+(\d{1,2})\s+([^\s]+)\s+à\s*8\s*h/i.exec(line);
    if (!match) continue;
    const name = normalizeWhitespace(match[1]);
    const startMonth = monthNumber(match[3]);
    const endMonth = monthNumber(match[5]);
    if (!startMonth || !endMonth) continue;
    if (previousMonth === null && startMonth === 12) currentYear -= 1;
    else if (previousMonth !== null && startMonth < previousMonth) currentYear += 1;
    const startYear = currentYear;
    const endYear = endMonth < startMonth ? startYear + 1 : startYear;
    const startsOn = isoDate(startYear, startMonth, Number(match[2]));
    const endsOn = isoDate(endYear, endMonth, Number(match[4]));
    if (!startsOn || !endsOn) throw new Error(`Invalid Delémont duty interval: ${line}`);
    const pharmacy = delemontIdentity(name, sourceUrl, fetchedAt);
    pharmacies.set(pharmacy.id, pharmacy);
    rows.push(duty({
      id: `ju-delemont-${startsOn}`,
      pharmacy,
      coverageName: 'Delémont',
      startsAt: localIso(startsOn, '08:00'),
      endsAt: localIso(endsOn, '08:00'),
      sourceUrl,
      fetchedAt,
    }));
    previousMonth = startMonth;
  }
  if (rows.length < 52) throw new Error(`Delémont calendar unexpectedly contains only ${rows.length} weekly rows`);
  return { rows, pharmacies: [...pharmacies.values()] };
}

function extractAjoieRows(text, { sourceUrl, fetchedAt } = {}) {
  const rows = [];
  const pharmacies = new Map();
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const match = /\bdu\s+(\d{2}\.\d{2}\.\d{4})\s+au\s+(\d{2}\.\d{2}\.\d{4})\s+Pharmacie\s+(.+?)\s*$/i.exec(line);
    if (!match) continue;
    const startsOn = parseDateParts(match[1]);
    const endsOn = parseDateParts(match[2]);
    const rawName = normalizeWhitespace(match[3]);
    if (!startsOn || !endsOn || !rawName) throw new Error(`Invalid Ajoie duty interval: ${line}`);
    const pharmacy = identityForAjoie(rawName, sourceUrl, fetchedAt);
    pharmacies.set(pharmacy.id, pharmacy);
    rows.push(duty({
      id: `ju-ajoie-${startsOn}`,
      pharmacy,
      coverageName: 'Ajoie',
      startsAt: localIso(startsOn, '08:00'),
      endsAt: localIso(endsOn, '08:00'),
      sourceUrl,
      fetchedAt,
    }));
  }
  if (rows.length < 45) throw new Error(`Ajoie calendar unexpectedly contains only ${rows.length} weekly rows`);
  return { rows, pharmacies: [...pharmacies.values()] };
}

export function parseBaselStadtDutyPage({ html, sourceUrl, fetchedAt } = {}) {
  const dutyWindow = yearRoundDutyWindow(fetchedAt);
  if (!dutyWindow) throw new Error(`Invalid Basel-Stadt fetch timestamp: ${fetchedAt}`);
  const sourceRows = [];
  const rowPattern = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;
  while ((rowMatch = rowPattern.exec(String(html || '')))) {
    const cells = [];
    const cellPattern = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
    let cellMatch;
    while ((cellMatch = cellPattern.exec(rowMatch[1]))) cells.push(stripHtml(cellMatch[1]));
    if (cells.length > 0) sourceRows.push(cells);
  }
  if (sourceRows.length === 0) {
    const cells = [];
    const cellPattern = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
    let cellMatch;
    while ((cellMatch = cellPattern.exec(String(html || '')))) cells.push(stripHtml(cellMatch[1]));
    if (cells.length > 0) sourceRows.push(cells);
  }
  const record = sourceRows.find((cells) => cells.some((value) => /24\s+Stunden\s+Apotheke\s+Basel\s+AG/i.test(value)));
  if (!record) throw new Error('Basel-Stadt page did not expose the allowlisted 24-hour pharmacy identity');
  const recordText = record.join(' ');
  if (!/Petersgraben\s+3\b/i.test(recordText) || !/4051\s+Basel\b/i.test(recordText)) {
    throw new Error('Basel-Stadt 24-hour pharmacy address changed or is unresolved');
  }
  if (!/Montag\s*[-–]\s*Sonntag\s+24\s+Stunden/i.test(recordText)) {
    throw new Error('Basel-Stadt page no longer declares Monday-Sunday 24-hour opening');
  }
  if (!/365\s+Tage\s+durchgehend/i.test(recordText)) {
    throw new Error('Basel-Stadt page no longer declares year-round opening');
  }

  const pharmacy = identity(
    BASEL_STADT_PHARMACY.id,
    BASEL_STADT_PHARMACY.name,
    BASEL_STADT_PHARMACY.city,
    sourceUrl,
    fetchedAt,
    'BS',
  );
  const rows = [];
  for (let date = dutyWindow.validFrom; date <= dutyWindow.validTo; date = nextDate(date)) {
    const next = nextDate(date);
    rows.push(duty({
      id: `bs-24-stunden-${date}`,
      pharmacy,
      coverageName: BASEL_STADT_COVERAGE_NAME,
      startsAt: localIso(date, '00:00'),
      endsAt: localIso(next, '00:00'),
      dutyType: '24h',
      sourceUrl,
      fetchedAt,
    }));
  }
  return { rows, pharmacies: [pharmacy], coverageName: BASEL_STADT_COVERAGE_NAME };
}

export function parseZurichDutyPage({ html, sourceUrl, fetchedAt } = {}) {
  const dutyWindow = yearRoundDutyWindow(fetchedAt);
  if (!dutyWindow) throw new Error(`Invalid Zürich fetch timestamp: ${fetchedAt}`);
  const pageText = stripHtml(String(html || ''));
  if (!/Bellevue\s+Apotheke/i.test(pageText)) {
    throw new Error('Zürich page did not expose the allowlisted Bellevue Apotheke identity');
  }
  if (!/Theaterstrasse\s+14\b/i.test(pageText) || !/Bellevue\s+Apotheke[\s\S]*?Zürich/i.test(pageText)) {
    throw new Error('Zürich Bellevue Apotheke address or city changed or is unresolved');
  }
  if (!/täglich\s+24\s+Stunden\s+geöffnet/i.test(pageText)) {
    throw new Error('Zürich page no longer declares daily 24-hour opening');
  }
  if (!/365\s+Tage\s+im\s+Jahr\s+geöffnet/i.test(pageText)) {
    throw new Error('Zürich page no longer declares year-round opening');
  }

  const pharmacy = identity(
    ZURICH_PHARMACY.id,
    ZURICH_PHARMACY.name,
    ZURICH_PHARMACY.city,
    sourceUrl,
    fetchedAt,
    'ZH',
    'association',
  );
  const rows = [];
  for (let date = dutyWindow.validFrom; date <= dutyWindow.validTo; date = nextDate(date)) {
    const next = nextDate(date);
    rows.push(duty({
      id: `zh-bellevue-${date}`,
      pharmacy,
      coverageName: ZURICH_COVERAGE_NAME,
      startsAt: localIso(date, '00:00'),
      endsAt: localIso(next, '00:00'),
      dutyType: '24h',
      sourceUrl,
      fetchedAt,
      sourceType: 'association',
    }));
  }
  return { rows, pharmacies: [pharmacy], coverageName: ZURICH_COVERAGE_NAME };
}

function germanMonthNumber(value) {
  return GERMAN_MONTHS.get(normalizeWhitespace(value).toLocaleLowerCase('de')) || null;
}

function parseGermanDate(value, localYear) {
  const match = /(?:Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag),?\s+(\d{1,2})\.\s+([^\s]+)\s+(\d{4})/i.exec(normalizeWhitespace(value));
  if (!match) return null;
  const month = germanMonthNumber(match[2]);
  const year = Number(match[3]);
  if (!month || !Number.isInteger(year) || Math.abs(year - localYear) > 1) return null;
  return isoDate(year, month, Number(match[1]));
}

function solothurnIdentity(rawName, postalCity, sourceUrl, fetchedAt) {
  const key = normalizeKey(rawName);
  const known = SOLOTHURN_IDENTITIES[key];
  if (!known) throw new Error(`Solothurn pharmacy identity is not allowlisted: ${rawName}`);
  const match = /^(\d{4})\s+(.+)$/.exec(normalizeWhitespace(postalCity));
  if (!match || match[1] !== known.postalCode || normalizeKey(match[2]) !== normalizeKey(known.city)) {
    throw new Error(`Solothurn pharmacy address changed or is unresolved: ${rawName} (${postalCity})`);
  }
  return identity(known.id, known.name, known.city, sourceUrl, fetchedAt, 'SO', 'association');
}

export function parseSolothurnDutyPage({ html, sourceUrl, fetchedAt } = {}) {
  const fetchWeek = swissFetchWeek(fetchedAt);
  if (!fetchWeek) throw new Error(`Invalid Solothurn fetch timestamp: ${fetchedAt}`);
  const pageText = stripHtml(String(html || ''));
  if (!/Die Apotheken des Kantons Solothurn sind in 3 Regionen aufgeteilt/i.test(pageText)
    || !/Notfalldienst an Sonn- und Feiertagen/i.test(pageText)) {
    throw new Error('Solothurn page no longer declares the three-region Sunday/holiday duty system');
  }

  const rows = [];
  const pharmacies = new Map();
  const regions = new Set();
  const seenRows = new Set();
  const cardPattern = /<div\b[^>]*class=["'][^"']*grid-col[^"']*dmach-grid-item[^"']*["'][^>]*>([\s\S]*?)(?=<div\b[^>]*class=["'][^"']*grid-col[^"']*dmach-grid-item|$)/gi;
  const valuePattern = /<p\b[^>]*class=["'][^"']*dmach-acf-value[^"']*["'][^>]*>([\s\S]*?)<\/p>/gi;
  let cardMatch;
  while ((cardMatch = cardPattern.exec(String(html || '')))) {
    const values = [];
    let valueMatch;
    valuePattern.lastIndex = 0;
    while ((valueMatch = valuePattern.exec(cardMatch[1]))) {
      // AVSO added a labeled opening-hours field before the pharmacy name;
      // ignore only that known metadata and keep identity matching fail-closed.
      const fieldLabel = /<span\b[^>]*class=["'][^"']*\bdmach-acf-label\b[^"']*["'][^>]*>([^<]*)/i.exec(valueMatch[1]);
      if (fieldLabel && normalizeKey(fieldLabel[1]) === 'OFFNUNGSZEITEN') continue;
      values.push(stripHtml(valueMatch[1]));
    }
    if (values.length < 5) continue;
    const region = SOLOTHURN_REGIONS[normalizeKey(values[0])];
    if (!region) throw new Error(`Solothurn duty region is not allowlisted: ${values[0]}`);
    // AVSO publishes the upcoming calendar before the current calendar has ended.
    const date = parseGermanDate(values[1], fetchWeek.year);
    if (!date) throw new Error(`Solothurn duty date is invalid or outside the adjacent calendar years: ${values[1]}`);
    const pharmacy = solothurnIdentity(values[2], values[4], sourceUrl, fetchedAt);
    const rowId = `so-${region.key}-${date}`;
    if (seenRows.has(rowId)) throw new Error(`Solothurn calendar contains duplicate duty: ${rowId}`);
    seenRows.add(rowId);
    regions.add(region.key);
    pharmacies.set(pharmacy.id, pharmacy);
    rows.push(duty({
      id: rowId,
      pharmacy,
      coverageType: 'region',
      coverageName: region.coverageName,
      startsAt: localIso(date, region.startsAt),
      endsAt: localIso(date, region.endsAt),
      dutyType: 'holiday',
      sourceUrl,
      sourceType: 'association',
      fetchedAt,
    }));
  }
  if (regions.size !== Object.keys(SOLOTHURN_REGIONS).length) {
    throw new Error(`Solothurn calendar does not expose all three regions: ${[...regions].sort().join(', ') || 'none'}`);
  }
  if (!hasDutyInFetchWeek(rows, fetchWeek)) {
    throw new Error(`Solothurn calendar has no duty in fetch week ${fetchWeek.startDate}`);
  }
  rows.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id));
  return {
    rows,
    pharmacies: [...pharmacies.values()],
    coverageName: SOLOTHURN_COVERAGE_NAME,
  };
}

function numericWordMatches(bboxHtml) {
  const words = [];
  const re = /<word xMin="([0-9.]+)" yMin="([0-9.]+)" xMax="([0-9.]+)" yMax="([0-9.]+)">([^<]+)<\/word>/g;
  let match;
  while ((match = re.exec(String(bboxHtml || '')))) {
    const value = match[5].trim();
    if (!/^(?:[1-9]|[12][0-9]|3[01])$/.test(value)) continue;
    const xMin = Number(match[1]);
    const yMin = Number(match[2]);
    if (yMin < 95 || yMin > 780) continue;
    if (!((xMin > 85 && xMin < 280) || (xMin >= 350 && xMin < 570))) continue;
    words.push({ value: Number(value), xMin, yMin, xMax: Number(match[3]), yMax: Number(match[4]) });
  }
  return words;
}

function monthHeaders(bboxHtml) {
  const headers = [];
  const re = /<word xMin="([0-9.]+)" yMin="([0-9.]+)" xMax="([0-9.]+)" yMax="([0-9.]+)">([^<]+)<\/word>/g;
  let match;
  while ((match = re.exec(String(bboxHtml || '')))) {
    const month = monthNumber(match[5].trim());
    if (!month) continue;
    headers.push({ month, xMin: Number(match[1]), yMin: Number(match[2]) });
  }
  return headers;
}

function classifyColour(rawPixels, { scanCell = false } = {}) {
  const counts = { red: 0, green: 0, blue: 0 };
  for (let index = 0; index < rawPixels.length; index += 3) {
    const red = rawPixels[index];
    const green = rawPixels[index + 1];
    const blue = rawPixels[index + 2];
    // Lo sfondo pastello delle festività non è il colore del glifo.
    if (scanCell && Math.max(red, green, blue) - Math.min(red, green, blue) < 80) continue;
    if (red > 130 && red > green * 1.18 && red > blue * 1.15) counts.red += 1;
    else if (green > 90 && green > red * 1.12 && green > blue * 1.02) counts.green += 1;
    else if (blue > 90 && blue > red * 1.05 && blue > green * 1.02) counts.blue += 1;
  }
  const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const [colour, count] = ranked[0];
  if (scanCell && ranked[1][1] >= 4) throw new Error('La cella Moutier contiene due colori di farmacia');
  return count >= 4 && count > ranked[1][1] ? colour : null;
}

async function colourForWord(word, image) {
  const scaleX = image.info.width / 595;
  const scaleY = image.info.height / 841.5;
  const left = Math.max(0, Math.floor((word.xMin - 2) * scaleX));
  const top = Math.max(0, Math.floor((word.yMin - 2) * scaleY));
  const width = Math.max(1, Math.ceil((word.xMax - word.xMin + 4) * scaleX));
  const height = Math.max(1, Math.ceil((word.yMax - word.yMin + 4) * scaleY));
  const crop = await sharp(image.data, { raw: image.info })
    .extract({ left, top, width: Math.min(width, image.info.width - left), height: Math.min(height, image.info.height - top) })
    .raw()
    .toBuffer();
  return classifyColour(crop);
}

// La scansione ha due semestri affiancati e un'intestazione con l'anno per ogni mese.
function moutierScanHeaders(bboxHtml, calendarYear) {
  const columns = [[], []];
  const words = bboxHtml.matchAll(/<word xMin="([0-9.]+)" yMin="([0-9.]+)" xMax="[0-9.]+" yMax="[0-9.]+">(\d{4})<\/word>/g);
  for (const [, x, y, year] of words) {
    const column = Number(x) >= 55 && Number(x) <= 65 ? 0
      : Number(x) >= 328 && Number(x) <= 338 ? 1 : null;
    if (column !== null) columns[column].push({ y: Number(y), year: Number(year) });
  }
  for (const column of columns) column.sort((a, b) => a.y - b.y);
  if (columns[0].length !== 6 || columns[1].length !== 7 ||
      columns[1][6].year !== calendarYear + 1 ||
      [...columns[0], ...columns[1].slice(0, 6)].some((header) => header.year !== calendarYear)) return null;
  return columns;
}

function moutierScanLines(image, left, right) {
  const { width, height } = image.info;
  const lines = [];
  for (let y = 0; y < height; y++) {
    let dark = 0;
    for (let x = left; x < right; x++) {
      const offset = (y * width + x) * 3;
      if (Math.max(image.data[offset], image.data[offset + 1], image.data[offset + 2]) < 140) dark++;
    }
    if (dark < (right - left) * 0.68) continue;
    if (lines.length && lines.at(-1).end === y - 1) lines.at(-1).end = y;
    else lines.push({ start: y, end: y });
  }
  return lines.map(({ start, end }) => (start + end) / 2);
}

async function readMoutierScan(image, columns, calendarYear) {
  const entries = new Map();
  for (const [side, headers] of columns.entries()) {
    const left = image.info.width * (side === 0 ? 0.092 : 0.548);
    const cellWidth = image.info.width * 0.365 / 8;
    const lines = moutierScanLines(image, Math.ceil(left + cellWidth), Math.floor(left + 8 * cellWidth));
    for (const [index, header] of headers.slice(0, 6).entries()) {
      const month = side * 6 + index + 1;
      const first = new Date(Date.UTC(calendarYear, month - 1, 1));
      const offset = (first.getUTCDay() + 6) % 7;
      const days = new Date(Date.UTC(calendarYear, month, 0)).getUTCDate();
      const weekCount = Math.ceil((offset + days) / 7);
      const boundary = ({ y }) => lines.findLastIndex((line) => line < y * image.info.height / 841.68);
      const start = boundary(header);
      const end = headers[index + 1] ? boundary(headers[index + 1]) : start + weekCount + 2;
      const grid = lines.slice(start, end + 1);
      if (start < 0 || grid.length !== weekCount + 3 ||
          grid.slice(1).some((line, i) => Math.abs((line - grid[i]) / image.info.height - 0.0177) > 0.002)) {
        throw new Error(`Griglia Moutier ambigua per il mese ${month}`);
      }
      for (let cell = 0; cell < weekCount * 7; cell++) {
        const week = Math.floor(cell / 7);
        const x = left + (1 + cell % 7) * cellWidth;
        const y = grid[week + 2];
        const height = grid[week + 3] - y;
        const crop = await sharp(image.data, { raw: image.info }).extract({
          left: Math.round(x + cellWidth * 0.2),
          top: Math.round(y + height * 0.18),
          width: Math.round(cellWidth * 0.6),
          height: Math.round(height * 0.64),
        }).raw().toBuffer();
        const colour = classifyColour(crop, { scanCell: true });
        const day = cell - offset + 1;
        if (day < 1 || day > days) {
          if (colour) throw new Error(`Cella colorata fuori mese nella griglia Moutier: ${month}`);
          continue;
        }
        const date = isoDate(calendarYear, month, day);
        if (!colour) throw new Error(`Colore mancante o ambiguo nella griglia Moutier: ${date}`);
        entries.set(date, colour);
      }
    }
  }
  return entries;
}

/**
 * Nella scansione a due semestri le righe e le colonne identificano le date.
 * Per l'impaginazione precedente si campiona il colore dei glifi dal livello testo.
 */
export async function parseMoutierCalendar({ bboxHtml, imagePath, sourceUrl, fetchedAt, calendarYear = new Date().getUTCFullYear() } = {}) {
  const image = await sharp(imagePath).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const headers = monthHeaders(bboxHtml);
  const scanHeaders = moutierScanHeaders(bboxHtml, calendarYear);
  const entries = scanHeaders ? await readMoutierScan(image, scanHeaders, calendarYear) : new Map();
  for (const word of (scanHeaders ? [] : numericWordMatches(bboxHtml))) {
    const side = word.xMin > 300 ? 'right' : 'left';
    const header = headers
      .filter((candidate) => (candidate.xMin > 300 ? 'right' : 'left') === side && candidate.yMin < word.yMin)
      .sort((a, b) => b.yMin - a.yMin)[0];
    if (!header) continue;
    const colour = await colourForWord(word, image);
    if (!colour) throw new Error(`Moutier calendar date ${word.value} has no pharmacy colour`);
    const year = header.month === 1 && header.yMin > 700 ? calendarYear + 1 : calendarYear;
    const dateKey = isoDate(year, header.month, word.value);
    if (!dateKey) continue;
    if (entries.has(dateKey)) throw new Error(`Moutier calendar contains duplicate coloured date: ${dateKey}`);
    entries.set(dateKey, colour);
  }
  const expectedDates = [];
  const firstDate = `${calendarYear}-01-01`;
  const lastDate = `${calendarYear}-12-31`;
  for (let date = firstDate; date <= lastDate; date = nextDate(date)) expectedDates.push(date);
  const missing = expectedDates.filter((date) => !entries.has(date));
  if (missing.length > 0) throw new Error(`Moutier calendar is missing ${missing.length} coloured dates: ${missing.slice(0, 12).join(', ')}`);

  const pharmacies = new Map();
  const rows = [];
  for (const date of expectedDates) {
    const pharmacy = MOUTIER_SOURCE_NAME_BY_COLOUR[entries.get(date)];
    if (!pharmacy) throw new Error(`Moutier calendar has an unsupported colour on ${date}`);
    const resolved = identity(pharmacy.id, pharmacy.name, pharmacy.city, sourceUrl, fetchedAt);
    pharmacies.set(resolved.id, resolved);
    const next = nextDate(date);
    rows.push(duty({
      id: `ju-moutier-night-${date}`,
      pharmacy: resolved,
      coverageName: 'Moutier',
      startsAt: localIso(date, '18:30'),
      endsAt: localIso(next, '08:00'),
      dutyType: 'night',
      sourceUrl,
      fetchedAt,
    }));
    const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    if (weekday === 0) {
      rows.push(duty({
        id: `ju-moutier-sunday-morning-${date}`,
        pharmacy: resolved,
        coverageName: 'Moutier',
        startsAt: localIso(date, '10:00'),
        endsAt: localIso(date, '12:00'),
        dutyType: 'weekend',
        sourceUrl,
        fetchedAt,
      }));
      rows.push(duty({
        id: `ju-moutier-sunday-evening-${date}`,
        pharmacy: resolved,
        coverageName: 'Moutier',
        startsAt: localIso(date, '18:30'),
        endsAt: localIso(date, '19:00'),
        dutyType: 'weekend',
        sourceUrl,
        fetchedAt,
      }));
    }
  }
  return { rows, pharmacies: [...pharmacies.values()] };
}

function validateWeeklyPlan(label, rows, fetchedAt) {
  const first = rows[0]?.startsAt;
  const last = rows.at(-1)?.endsAt;
  for (const [index, row] of rows.entries()) {
    const start = row.startsAt.slice(0, 10);
    if (new Date(start).getUTCDay() !== 6 ||
        row.endsAt !== localIso(shiftDateKey(start, 7), '08:00') ||
        (index > 0 && rows[index - 1].endsAt !== row.startsAt)) {
      throw new Error(`${label}: settimane non contigue o duplicate alla data ${start}`);
    }
  }
  const now = Date.parse(fetchedAt);
  if (!Number.isFinite(now) || !(Date.parse(first) <= now) ||
      !(Date.parse(last) >= now + WINDOW_DAYS * 86_400_000)) {
    throw new Error(`${label}: il piano ${first ?? '?'} → ${last ?? '?'} non copre la raccolta e i prossimi ${WINDOW_DAYS} giorni, serve il nuovo piano`);
  }
  return { first, last };
}

export function parseDelemontPdf({ text, pdf, transcription, sourceUrl, fetchedAt, calendarYear }) {
  if (text.trim()) return extractDelemontRows(text, { sourceUrl, fetchedAt, calendarYear });
  const fingerprint = createHash('sha256').update(pdf).digest('hex');
  if (transcription?.sha256 !== fingerprint) {
    throw new Error(`Delémont: PDF senza testo con SHA-256 ${fingerprint}, serve una nuova trascrizione verificata`);
  }
  const entries = transcription.rows;
  if (!Array.isArray(entries) || entries[0]?.startsOn !== transcription.startsOn ||
      entries.at(-1)?.endsOn !== transcription.endsOn) {
    throw new Error('Delémont: righe mancanti nel periodo della trascrizione');
  }
  const pharmacies = new Map();
  const rows = entries.map(({ startsOn, endsOn, name }) => {
    for (const date of [startsOn, endsOn]) {
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date) || shiftDateKey(date, 0) !== date) {
        throw new Error('Delémont: data non valida nella trascrizione');
      }
    }
    const pharmacy = delemontIdentity(name, sourceUrl, fetchedAt);
    pharmacies.set(pharmacy.id, pharmacy);
    return duty({
      id: `ju-delemont-${startsOn}`, pharmacy, coverageName: 'Delémont',
      startsAt: localIso(startsOn, '08:00'), endsAt: localIso(endsOn, '08:00'), sourceUrl, fetchedAt,
    });
  });
  validateWeeklyPlan('Delémont', rows, fetchedAt);
  return { rows, pharmacies: [...pharmacies.values()] };
}

export function parseJuraCalendars({ delemontText, delemontPdf, delemontTranscription, delemontSourceUrl, ajoieText, ajoieSourceUrl, fetchedAt, moutier, calendarYear = new Date().getUTCFullYear() } = {}) {
  const delemont = parseDelemontPdf({ text: delemontText, pdf: delemontPdf, transcription: delemontTranscription, sourceUrl: delemontSourceUrl, fetchedAt, calendarYear });
  const ajoie = extractAjoieRows(ajoieText, { sourceUrl: ajoieSourceUrl, fetchedAt });
  const ajoiePeriod = validateWeeklyPlan('Ajoie', ajoie.rows, fetchedAt);
  const validFrom = [delemont.rows[0].startsAt, ajoiePeriod.first, `${calendarYear}-01-01T00:00:00.000Z`].sort().at(-1).slice(0, 10);
  const validTo = [delemont.rows.at(-1).endsAt, ajoiePeriod.last, `${calendarYear}-12-31T23:59:59.999Z`].sort()[0].slice(0, 10);
  const rows = [...delemont.rows, ...ajoie.rows, ...(moutier?.rows || [])]
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id));
  const pharmacies = [...new Map([...delemont.pharmacies, ...ajoie.pharmacies, ...(moutier?.pharmacies || [])].map((entry) => [entry.id, entry])).values()];
  return { rows, pharmacies, validFrom, validTo, coverageName: JURA_COVERAGE_NAME };
}

export {
  BASEL_STADT_COVERAGE_NAME,
  BASEL_STADT_PHARMACY,
  BASEL_STADT_SOURCE_URL,
  JURA_COVERAGE_NAME,
  JURA_SOURCE_URL,
  SOLOTHURN_COVERAGE_NAME,
  SOLOTHURN_SOURCE_URL,
  ZURICH_COVERAGE_NAME,
  ZURICH_PHARMACY,
  ZURICH_SOURCE_URL,
  classifyColour,
  extractAjoieRows,
  extractDelemontRows,
  localIso,
};
