#!/usr/bin/env node
/**
 * update-ti-withholding-tariffs.mjs - tariffa dell'imposta alla fonte del
 * Cantone Ticino, dal file ufficiale dell'Amministrazione federale delle
 * contribuzioni (AFC/ESTV) al JSON letto dal motore fiscale.
 *
 * Si lancia A MANO, una volta l'anno, quando l'AFC pubblica il nuovo file; la
 * CI non scarica nulla e non rigenera il JSON: `data/withholding-tax/ti-<anno>.json`
 * e' un dato committato.
 *
 *   1. scarica il file dalla pagina AFC "Quellensteuertarife - Import in
 *      Lohnbuchhaltungssysteme" (https://www.estv.admin.ch/de/quellensteuertarife-import-in-lohnbuchhaltungssysteme),
 *      per il 2026 https://www.estv2.admin.ch/qst/2026/loehne/tar26ti.zip, e
 *      scompattalo: contiene `tar26ti.txt`;
 *   2. `node scripts/update-ti-withholding-tariffs.mjs --input /percorso/tar26ti.txt --year 2026`
 *      (opzionale `--out <file>`; di default `data/withholding-tax/ti-<anno>.json`).
 *
 * Il file AFC e' a larghezza fissa: righe `06` = scaglioni di tariffa, 62
 * caratteri. Campi usati (posizioni 0-based):
 *   [2:6]   cantone/versione ("01TI")
 *   [6:16]  codice tariffa ("R2N" = tariffa R, 2 figli, N = senza imposta di culto)
 *   [16:24] valida dal (AAAAMMGG)
 *   [24:33] reddito mensile da, in centesimi di franco
 *   [33:42] ampiezza dello scaglione, in centesimi
 *   [43:45] numero di figli
 *   [45:54] importo minimo d'imposta, in centesimi (0 in tutta la tariffa TI)
 *   [54:59] aliquota, in centesimi di punto percentuale (120 = 1,20%)
 * Il generatore verifica tutte queste ipotesi e FALLISCE se il file non le
 * rispetta (scaglioni non contigui, importo minimo diverso da 0, figli diversi
 * dal codice...): meglio nessun JSON che un JSON sbagliato.
 *
 * Copre le tariffe A, B, C, H (ordinarie) e R, S, T, U (nuovi frontalieri,
 * Accordo 2020 art. 3: l'aliquota e' gia' quella dell'80%), variante N.
 * Nel 2026 sono coperti 0-5 figli (H e U da 1). Dal 2027 le famiglie gia'
 * coperte arrivano a 9 figli e W/X/Y/Z fuori accordo arrivano a 8 (Z da 1):
 * 113 codici AFC complessivi.
 *
 * Formato dell'output: per codice una lista piatta `[da, aliquota, da,
 * aliquota, ...]` dove `da` e' il reddito mensile in CHF dal quale vale
 * l'aliquota e le aliquote uguali consecutive sono fuse; sotto il primo `da`
 * (1 CHF al mese) l'imposta e' zero.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LETTERS = ['A', 'B', 'C', 'H', 'R', 'S', 'T', 'U'];
const NON_AGREEMENT_LETTERS = ['W', 'X', 'Y', 'Z'];
const MAX_CHILDREN_2026 = 5;
const MAX_CHILDREN_2027 = 9;
const MAX_CHILDREN_2027_FOREIGN = 8;
const MIN_CHILDREN = { H: 1, U: 1, Z: 1 };
const CHURCH_VARIANT = 'N';
const STEP_CENTS = 5000;
const FIRST_FROM_CENTS = 100;
const FIRST_STEP_CENTS = 25000;

export const SOURCE_PAGE_URL = 'https://www.estv.admin.ch/de/quellensteuertarife-import-in-lohnbuchhaltungssysteme';

/** Codici coperti per l'anno, nell'ordine in cui compaiono nel JSON. */
export function coveredCodes(year = 2026) {
  const is2027 = year === 2027;
  const letters = is2027 ? [...LETTERS, ...NON_AGREEMENT_LETTERS] : LETTERS;
  const codes = [];
  for (const letter of letters) {
    const maxChildren = is2027
      ? NON_AGREEMENT_LETTERS.includes(letter) ? MAX_CHILDREN_2027_FOREIGN : MAX_CHILDREN_2027
      : MAX_CHILDREN_2026;
    for (let kids = MIN_CHILDREN[letter] ?? 0; kids <= maxChildren; kids += 1) codes.push(`${letter}${kids}`);
  }
  return codes;
}

function fail(message) {
  throw new Error(`update-ti-withholding-tariffs: ${message}`);
}

function parseRow(line, lineNo) {
  if (line.length < 59) fail(`riga ${lineNo}: lunghezza ${line.length} < 59`);
  const field = (from, to) => {
    const raw = line.slice(from, to);
    if (!/^\d+$/.test(raw)) fail(`riga ${lineNo}: campo [${from}:${to}] non numerico: "${raw}"`);
    return Number(raw);
  };
  return {
    version: line.slice(2, 6),
    code: line.slice(6, 16).trim(),
    validFrom: line.slice(16, 24),
    fromCents: field(24, 33),
    stepCents: field(33, 42),
    children: field(43, 45),
    minTaxCents: field(45, 54),
    rate: field(54, 59),
  };
}

/**
 * Converte il testo AFC nel documento JSON. `year` e' l'anno di validita'
 * atteso: ogni riga deve avere `validFrom` = 1 gennaio di quell'anno.
 */
export function buildTariffDocument(text, { year, sourceUrl }) {
  const lines = text.split(/\r?\n/);
  const header = lines.find((line) => line.startsWith('00'));
  if (!header || header.slice(2, 4) !== 'TI') fail('manca la riga di testata 00TI: il file non e\' della tariffa Ticino');
  const fileDate = header.slice(19, 27).trim();
  const codes = coveredCodes(year);
  const wanted = new Set(codes.map((code) => `${code}${CHURCH_VARIANT}`));
  const byCode = new Map();
  lines.forEach((line, index) => {
    if (!line.startsWith('06')) return;
    const row = parseRow(line, index + 1);
    if (!wanted.has(row.code)) return;
    if (!byCode.has(row.code)) byCode.set(row.code, []);
    byCode.get(row.code).push(row);
  });

  const tariffs = {};
  let sourceRows = 0;
  for (const code of codes) {
    const rows = byCode.get(`${code}${CHURCH_VARIANT}`);
    if (!rows?.length) fail(`codice ${code}${CHURCH_VARIANT} assente dal file`);
    const flat = [];
    let previousEnd = null;
    let previousRate = null;
    for (const row of rows) {
      sourceRows += 1;
      if (row.validFrom !== `${year}0101`) fail(`${row.code}: valida dal ${row.validFrom}, atteso ${year}0101`);
      if (row.minTaxCents !== 0) fail(`${row.code}: importo minimo ${row.minTaxCents} diverso da 0, il formato compatto non lo prevede`);
      if (row.children !== Number(code.slice(1))) fail(`${row.code}: campo figli ${row.children} non coincide con il codice`);
      if (previousEnd === null) {
        if (row.fromCents !== FIRST_FROM_CENTS || row.stepCents !== FIRST_STEP_CENTS) fail(`${row.code}: primo scaglione ${row.fromCents}/${row.stepCents} diverso da ${FIRST_FROM_CENTS}/${FIRST_STEP_CENTS}`);
      } else {
        if (row.fromCents !== previousEnd) fail(`${row.code}: scaglione non contiguo a ${row.fromCents} (atteso ${previousEnd})`);
        if (row.stepCents !== STEP_CENTS) fail(`${row.code}: ampiezza ${row.stepCents} diversa da ${STEP_CENTS} a ${row.fromCents}`);
      }
      if (row.fromCents % 100 !== 0) fail(`${row.code}: scaglione ${row.fromCents} non e' un franco intero`);
      if (row.rate !== previousRate) flat.push(row.fromCents / 100, row.rate);
      previousRate = row.rate;
      previousEnd = row.fromCents + row.stepCents;
    }
    tariffs[code] = flat;
  }

  return {
    schemaVersion: 1,
    canton: 'TI',
    taxYear: year,
    validFrom: `${year}-01-01`,
    churchTaxVariant: CHURCH_VARIANT,
    source: {
      publisher: 'Amministrazione federale delle contribuzioni (AFC/ESTV)',
      url: sourceUrl ?? `https://www.estv2.admin.ch/qst/${year}/loehne/tar${String(year).slice(2)}ti.zip`,
      page: SOURCE_PAGE_URL,
      fileDate: /^\d{8}$/.test(fileDate) ? `${fileDate.slice(0, 4)}-${fileDate.slice(4, 6)}-${fileDate.slice(6, 8)}` : null,
      sourceRows,
      generator: 'scripts/update-ti-withholding-tariffs.mjs',
    },
    format: {
      rateUnit: 'centesimi di punto percentuale (120 = 1,20%)',
      tariffs: 'per codice (lettera + figli), lista piatta [redditoMensileDa, aliquota, ...] in CHF; l\'aliquota vale dal reddito mensile indicato (incluso) fino al successivo; sotto il primo scaglione l\'imposta e\' 0',
      incomeBasis: 'reddito mensile soggetto = (salario lordo + assegni familiari) / 12',
    },
    tariffs,
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input') args.input = argv[++i];
    else if (arg === '--year') args.year = Number(argv[++i]);
    else if (arg === '--out') args.out = argv[++i];
    else if (arg === '--source-url') args.sourceUrl = argv[++i];
    else fail(`argomento sconosciuto: ${arg}`);
  }
  return args;
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (!args.input || !Number.isInteger(args.year)) fail('uso: --input <tar26ti.txt> --year <aaaa> [--out <file>] [--source-url <url>]');
  const text = fs.readFileSync(args.input, 'latin1');
  const doc = buildTariffDocument(text, { year: args.year, sourceUrl: args.sourceUrl });
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const out = args.out ?? path.join(repoRoot, 'data', 'withholding-tax', `ti-${args.year}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  // Una riga per codice: diff leggibile e file compatto.
  const body = Object.entries(doc.tariffs).map(([code, flat]) => `    ${JSON.stringify(code)}: ${JSON.stringify(flat)}`).join(',\n');
  const head = JSON.stringify({ ...doc, tariffs: undefined }, null, 2).replace(/\n}$/, '');
  fs.writeFileSync(out, `${head},\n  "tariffs": {\n${body}\n  }\n}\n`);
  const codes = Object.keys(doc.tariffs).length;
  console.log(`scritti ${codes} codici (${doc.source.sourceRows} righe AFC) in ${out}`);
}

if ((() => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  try { main(); } catch (err) { console.error(err.message); process.exit(1); }
}
