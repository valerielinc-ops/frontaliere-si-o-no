#!/usr/bin/env node
/**
 * Official Ticino wage medians by economic division, from the Ustat cube of the
 * federal wage structure survey (RSS/LSE). Writes data/ustat-rss-ticino.json,
 * read by the data page (build-plugins/shared/citableData.ts).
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
import { fileURLToPath } from 'node:url';

const CUBE_URL = 'https://www3.ti.ch/DFE/DR/USTAT/allegati/cubo/cubi_RSS_02_csv.zip';
const SOURCE_PAGE = 'https://www3.ti.ch/DFE/DR/USTAT/index.php?fuseaction=definizioni.fonti&tema=35&id=64&proID=178';
const OUTPUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'ustat-rss-ticino.json');

async function cubePath() {
  if (process.argv[2]) return process.argv[2];
  const response = await fetch(CUBE_URL, { headers: { 'user-agent': 'frontaliere-data-refresh/1.0' } });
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
const totals = csv
  .slice(1)
  .map((line) => line.split(';'))
  .filter((c) => c[2] === 'Totale' && c[3] === 'Totale' && c[4] === 'Totale' && c[5] === 'Totale' && c[6] === 'p50');
const year = Math.max(...totals.map((c) => Number(c[0])));

const divisions = {};
let total = null;
for (const [anno, label, , , , , , valore, info] of totals) {
  if (Number(anno) !== year) continue;
  // «( )» is published with limited reliability; «X» and «...» are not published.
  const published = info === 'ok' || info === '( )';
  const row = {
    label: label.replace(/^\d{2} /, ''),
    medianMonthlyChf: published ? Math.round(Number(valore)) : null,
    reliability: info === 'ok' ? 'ok' : published ? 'limited' : 'not-published',
  };
  if (label === 'Totale') total = row;
  else divisions[label.slice(0, 2)] = row;
}
const employees = csv
  .map((line) => line.split(';'))
  .find((c) => Number(c[0]) === year && c.slice(1, 7).join(';') === 'Totale;Totale;Totale;Totale;Totale;AD_salariati');
if (total && employees) total.employees = Math.round(Number(employees[7]));
if (!total?.medianMonthlyChf || !total.employees || Object.keys(divisions).length < 50) {
  throw new Error(`unexpected cube layout: ${Object.keys(divisions).length} divisions, total ${total?.medianMonthlyChf}`);
}

fs.writeFileSync(OUTPUT, `${JSON.stringify({
  year,
  area: 'Ticino',
  population: 'private sector',
  unit: 'gross monthly wage in CHF, standardised to full time, p50',
  source: 'Ustat (Ufficio di statistica del Canton Ticino), from the Swiss wage structure survey (RSS) of the Federal Statistical Office',
  sourceUrl: SOURCE_PAGE,
  dataUrl: CUBE_URL,
  total,
  divisions,
}, null, 2)}\n`);
console.log(`wrote ${OUTPUT}: ${year}, ${Object.keys(divisions).length} divisions, total CHF ${total.medianMonthlyChf}`);
