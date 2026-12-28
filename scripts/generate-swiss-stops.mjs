#!/usr/bin/env node
/**
 * Writes data/swiss-stops.json: every public transport stop in service in
 * Switzerland, as [name, latitude, longitude].
 *
 * Source: Federal Office of Transport, «Haltestellen des öffentlichen Verkehrs»
 * (GeoIV-ID 98.2). Its release notes say «Nutzung frei unter Angabe der
 * Datenquelle» (O-BY), so every page that shows a stop names the source.
 *
 *   curl -O https://data.geo.admin.ch/ch.bav.haltestellen-oev/haltestellen-oev/haltestellen-oev_2056_de.csv.zip
 *   unzip haltestellen-oev_2056_de.csv.zip
 *   node scripts/generate-swiss-stops.mjs --csv Betriebspunkt.csv --version <YYYY-MM-DD, «Stand» in the notes>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_URL = 'https://data.geo.admin.ch/ch.bav.haltestellen-oev/haltestellen-oev/haltestellen-oev_2056_de.csv.zip';
// «Haltestelle ausser Betrieb» is a third type and stays out.
const STOP_TYPES = new Set(['Haltestelle', 'Haltestelle und Bedienpunkt']);
// Chairlifts and lifts do not take anyone to an event; many piers have no boats in winter.
const NOT_TRANSPORT = new Set(['', 'Sesselbahn', 'Aufzug', 'Schiff']);
const MIN_STOPS = 25_000;

/** Swiss coordinates (EPSG:2056) to degrees, swisstopo's approximate formula: about one metre. */
export function lv95ToWgs84(east, north) {
  const y = (east - 2_600_000) / 1_000_000;
  const x = (north - 1_200_000) / 1_000_000;
  const lng = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x ** 2 - 0.0436 * y ** 3;
  const lat = 16.9023892 + 3.238272 * x - 0.270978 * y ** 2 - 0.002528 * x ** 2 - 0.0447 * y ** 2 * x - 0.014 * x ** 3;
  return { lat: (lat * 100) / 36, lng: (lng * 100) / 36 };
}

function csvCells(line) {
  return [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)]
    .map(([, cell]) => (cell.startsWith('"') ? cell.slice(1, -1).replaceAll('""', '"') : cell).trim());
}

/** Stops in service, in a stable order. Throws when the file is not the expected one. */
export function parseStops(csv) {
  const [head, ...lines] = csv.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  const header = csvCells(head);
  const column = (name) => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`CSV column missing: ${name}`);
    return index;
  };
  const [name, type, vehicle, end, east, north] = [
    'Name', 'Betriebspunkttyp_Bezeichnung', 'Verkehrsmittel_Bezeichnung', 'Gueltigkeit_EndeGueltigkeit', 'E', 'N',
  ].map(column);
  return lines.map(csvCells)
    .filter((row) => STOP_TYPES.has(row[type]) && !NOT_TRANSPORT.has(row[vehicle]) && !row[end])
    .map((row) => {
      const { lat, lng } = lv95ToWgs84(Number(row[east]), Number(row[north]));
      if (!row[name] || !(lat > 45 && lat < 48.5) || !(lng > 5 && lng < 11)) throw new Error(`Unexpected stop: ${row.join(',')}`);
      return [row[name], Number(lat.toFixed(5)), Number(lng.toFixed(5))];
    })
    .sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[0].localeCompare(b[0], 'de'));
}

if (isInvokedDirectly(import.meta.url)) {
  const option = (flag) => process.argv[process.argv.indexOf(flag) + 1];
  if (!process.argv.includes('--csv') || !/^\d{4}-\d{2}-\d{2}$/.test(option('--version') ?? '')) {
    console.error('usage: node scripts/generate-swiss-stops.mjs --csv <Betriebspunkt.csv> --version <YYYY-MM-DD>');
    process.exit(2);
  }
  const stops = parseStops(readFileSync(option('--csv'), 'utf8'));
  if (stops.length < MIN_STOPS) throw new Error(`Only ${stops.length} stops: file not written`);
  const rows = stops.map((stop) => JSON.stringify(stop)).join(',\n');
  const file = join(ROOT, 'data', 'swiss-stops.json');
  writeFileSync(file, `{"source":${JSON.stringify(SOURCE_URL)},"version":"${option('--version')}","stops":[\n${rows}\n]}\n`);
  console.log(`${stops.length} stops`);
}
