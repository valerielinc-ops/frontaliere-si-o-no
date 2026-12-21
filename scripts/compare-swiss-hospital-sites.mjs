import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

function parseCsv(text) {
  const records = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (ch === ';' || ch === '\n')) {
      row.push(field.replace(/\r$/, '')); field = '';
      if (ch === '\n') { records.push(row); row = []; }
    } else field += ch;
  }
  if (quoted) throw new Error('CSV incompleto');
  if (field || row.length) records.push([...row, field.replace(/\r$/, '')]);
  const headers = records.shift().map((value) => value.replace(/^\uFEFF/, ''));
  return records.filter((values) => values.some(Boolean)).map((values) => {
    if (values.length !== headers.length) throw new Error('Riga CSV incompatibile');
    return Object.fromEntries(headers.map((key, index) => [key, values[index]]));
  });
}

const normalize = (value) => String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase('de-CH').replace(/\s+/gu, ' ');

export function compareHospitalSites(csv, inventory) {
  const rows = parseCsv(csv);
  if (!Array.isArray(inventory?.hospitals)) throw new Error('Inventario incompatibile');
  const sites = new Map();
  for (const row of rows) {
    const site = { bur: row.BUR_Stao, hospitalId: row.Spital_ID, uid: row.UID, entid: row.ENTID,
      name: row.Name_Stao, hospitalName: row.Name_Spital, locality: row.Ort_Stao, canton: row.Kanton_Stao };
    if (!site.bur || !site.hospitalId || !site.name || !site.canton) throw new Error('Sede UST incompleta');
    const existing = sites.get(site.bur);
    if (existing && JSON.stringify(existing) !== JSON.stringify(site)) throw new Error('BUR con dati incompatibili');
    sites.set(site.bur, site);
  }
  const results = inventory.hospitals.map((hospital) => {
    const candidates = [...sites.values()].filter((site) => normalize(site.canton) === normalize(hospital.canton)
      && [site.name, site.hospitalName].some((name) => normalize(name) === normalize(hospital.name)));
    return { name: hospital.name, canton: hospital.canton, category: hospital.category,
      status: candidates.length === 0 ? 'none' : candidates.length === 1 ? 'candidate' : 'ambiguous', candidates };
  });
  return { source: 'UST Liste der Spitalbetriebe 2025, OPEN-BY', sites: sites.size,
    hospitals: new Set([...sites.values()].map((site) => site.hospitalId)).size,
    total: results.length, counts: Object.fromEntries(['none', 'candidate', 'ambiguous'].map((status) =>
      [status, results.filter((entry) => entry.status === status).length])), promoted: 0, results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4) throw new Error('Uso: node compare-swiss-hospital-sites.mjs CSV INVENTARIO');
    console.log(JSON.stringify(compareHospitalSites(readFileSync(process.argv[2], 'utf8'), JSON.parse(readFileSync(process.argv[3], 'utf8'))), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
