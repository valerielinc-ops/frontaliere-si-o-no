#!/usr/bin/env node
/**
 * Official Ticino wage figures by economic division, from the Ustat cube of the
 * federal wage structure survey (RSS/LSE). Writes data/ustat-rss-ticino.json,
 * read by the data page (build-plugins/shared/citableData.ts), and the sector
 * table of the estimator (scripts/lib/salary-estimation.mjs).
 *
 * A division Ustat does not publish is asked to the Federal Statistical Office
 * (STAT-TAB, major region Ticino, public and private sector together): today
 * only insurance (65) comes from there.
 *
 *   node scripts/update-ustat-rss-ticino.mjs              # download and write
 *   node scripts/update-ustat-rss-ticino.mjs <cube.zip>   # from a local copy
 *
 * Run it when Ustat publishes a new survey year (every two years).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CUBE_URL = 'https://www3.ti.ch/DFE/DR/USTAT/allegati/cubo/cubi_RSS_02_csv.zip';
const SOURCE_PAGE = 'https://www3.ti.ch/DFE/DR/USTAT/index.php?fuseaction=definizioni.fonti&tema=35&id=64&proID=178';
const FEDERAL_CUBE = 'px-x-0304010000_201';
const FEDERAL_URL = `https://www.pxweb.bfs.admin.ch/api/v1/de/${FEDERAL_CUBE}/${FEDERAL_CUBE}.px`;  // locale-segment-ok: portale esterno UST, «de» è la lingua della sua API
/** Divisions the estimator needs and Ustat withholds. */
const FEDERAL_CANDIDATES = ['61', '65'];
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = path.join(ROOT, 'data', 'ustat-rss-ticino.json');
const ESTIMATOR = path.join(ROOT, 'scripts', 'lib', 'salary-estimation.mjs');
// Cloud Functions are deployed on their own, so they carry a generated copy.
const FUNCTIONS_ESTIMATOR = path.join(ROOT, 'functions', 'src', 'lib', 'salaryEstimation.js');
const AGENT = 'frontaliere-data-refresh/1.0';

async function cubePath() {
  if (process.argv[2]) return process.argv[2];
  const response = await fetch(CUBE_URL, { headers: { 'user-agent': AGENT } });
  if (!response.ok) throw new Error(`${CUBE_URL}: HTTP ${response.status}`);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ustat-rss-')), 'cube.zip');
  fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  return file;
}

const csv = execFileSync('unzip', ['-p', await cubePath(), 'cubi_RSS_02.csv'], { maxBuffer: 1 << 28 })
  .toString('utf8')
  .replace(/^\uFEFF/, '')
  .split(/\r?\n/);

// anno;noga08_2_descr;sesso;posizione;formazione2;residenti_2;statistica;valore;info
const rows = csv
  .slice(1)
  .map((line) => line.split(';'))
  .filter((c) => c[2] === 'Totale' && c[4] === 'Totale');
const year = Math.max(...rows.map((c) => Number(c[0])));

const cells = new Map();
for (const [anno, label, , position, , residency, statistic, value, info] of rows) {
  if (Number(anno) === year) cells.set([label, position, residency, statistic].join(';'), { value, info });
}

/** «( )» is published with limited reliability; «X» and «...» are not published. */
function read(label, position, residency, statistic) {
  const cell = cells.get([label, position, residency, statistic].join(';'));
  if (!cell || (cell.info !== 'ok' && cell.info !== '( )')) return null;
  return { value: Math.round(Number(cell.value)), reliability: cell.info === 'ok' ? 'ok' : 'limited' };
}

const POSITIONS = {
  nonManagement: 'Senza funzione di quadro',
  supervisor: 'Responsabile esecuzione lavori',
  lowerManagement: 'Quadri inferiori',
  upperManagement: 'Quadri superiori e medi',
};

function division(label) {
  const median = read(label, 'Totale', 'Totale', 'p50');
  const figure = (position, residency, statistic) => read(label, position, residency, statistic)?.value ?? null;
  return {
    label: label.replace(/^\d{2} /, ''),
    medianMonthlyChf: median?.value ?? null,
    reliability: median?.reliability ?? 'not-published',
    employees: figure('Totale', 'Totale', 'AD_salariati'),
    p25MonthlyChf: figure('Totale', 'Totale', 'p25'),
    p75MonthlyChf: figure('Totale', 'Totale', 'p75'),
    frontierMedianMonthlyChf: figure('Totale', 'Frontalieri', 'p50'),
    byPosition: Object.fromEntries(Object.entries(POSITIONS).map(([key, position]) => {
      const cell = read(label, position, 'Totale', 'p50');
      return [key, { medianMonthlyChf: cell?.value ?? null, reliability: cell?.reliability ?? 'not-published' }];
    })),
  };
}

const divisions = {};
let total = null;
for (const label of new Set(rows.map((c) => c[1]))) {
  if (label === 'Totale') total = division(label);
  else divisions[label.slice(0, 2)] = division(label);
}
if (!total?.medianMonthlyChf || !total.employees || Object.keys(divisions).length < 50) {
  throw new Error(`unexpected cube layout: ${Object.keys(divisions).length} divisions, total ${total?.medianMonthlyChf}`);
}

/** Median and quartiles of the withheld divisions, from the federal cube. */
async function federalDivisions() {
  const codes = FEDERAL_CANDIDATES.filter((code) => !divisions[code]?.medianMonthlyChf);
  if (!codes.length) return {};
  const select = (code, values) => ({ code, selection: { filter: 'item', values } });
  const response = await fetch(FEDERAL_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': AGENT },
    body: JSON.stringify({
      query: [
        select('Jahr', [String(year)]),
        select('Grossregion', ['7']),
        select('Wirtschaftsabteilung', codes),
        select('Berufliche Stellung', ['-1']),
        select('Geschlecht', ['-1']),
        // Median, P25, P75.
        select('Zentralwert und andere Perzentile', ['1', '3', '4']),
      ],
      response: { format: 'json-stat2' },
    }),
  });
  if (!response.ok) throw new Error(`${FEDERAL_URL}: HTTP ${response.status}`);
  const cube = await response.json();
  // json-stat2, row-major: one value per division and percentile, in the order asked.
  return Object.fromEntries(codes.flatMap((code, i) => {
    const [median, p25, p75] = cube.value.slice(i * 3, i * 3 + 3);
    if (!median) return [];
    return [[code, {
      label: cube.dimension.Wirtschaftsabteilung.category.label[code].replace(/^>?\s*\d{2}\s*/, ''),
      medianMonthlyChf: Math.round(median),
      p25MonthlyChf: p25 ? Math.round(p25) : null,
      p75MonthlyChf: p75 ? Math.round(p75) : null,
    }]];
  }));
}

const data = {
  year,
  area: 'Ticino',
  population: 'private sector',
  unit: 'gross monthly wage in CHF, standardised to full time, p50',
  source: 'Ustat (Ufficio di statistica del Canton Ticino), from the Swiss wage structure survey (RSS) of the Federal Statistical Office',
  sourceUrl: SOURCE_PAGE,
  dataUrl: CUBE_URL,
  total,
  divisions,
  federal: {
    source: 'Federal Statistical Office (FSO), Swiss wage structure survey, STAT-TAB, major region Ticino, public and private sector',
    sourceUrl: `https://www.pxweb.bfs.admin.ch/pxweb/de/${FEDERAL_CUBE}/-/${FEDERAL_CUBE}.px/`,  // locale-segment-ok: portale esterno UST, «de» è la lingua della sua API
    population: 'public and private sector',
    divisions: await federalDivisions(),
  },
};
fs.writeFileSync(OUTPUT, `${JSON.stringify(data, null, 2)}\n`);
console.log(`wrote ${OUTPUT}: ${year}, ${Object.keys(divisions).length} divisions, total CHF ${total.medianMonthlyChf}, federal ${Object.keys(data.federal.divisions).join(', ') || 'none'}`);

const load = (file) => import(pathToFileURL(path.join(ROOT, 'scripts', 'lib', file)).href);
const { SECTOR_NOGA_DIVISIONS } = await load('salary-estimation.mjs');
const { deriveSectorMedians, renderSectorTable } = await load('ustat-sector-medians.mjs');
const marker = /\/\/ BEGIN-USTAT-SECTORS[\s\S]*?\/\/ END-USTAT-SECTORS/;
const block = renderSectorTable(deriveSectorMedians(data, SECTOR_NOGA_DIVISIONS), year);
for (const [file, declaration] of [[ESTIMATOR, 'const'], [FUNCTIONS_ESTIMATOR, 'export const']]) {
  const source = fs.readFileSync(file, 'utf8');
  if (!marker.test(source)) throw new Error(`marker block not found in ${file}`);
  fs.writeFileSync(file, source.replace(marker, block.replace('const TICINO_SECTOR_MEDIANS', `${declaration} TICINO_SECTOR_MEDIANS`)));
  console.log(`wrote the sector table in ${file}`);
}
