#!/usr/bin/env node
/**
 * Avviso, mai blocco: cerca nei testi del sito le frasi su tasse, permessi,
 * dogana e cassa malati già smentite sulle fonti ufficiali
 * (scripts/ci/lib/fiscalFactRules.mjs, M1-M24).
 *
 * Esce sempre con 0: le regole sono state messe a punto sugli errori noti e su
 * testi nuovi possono sbagliare. In CI stampa una `::warning` per frase, in
 * locale l'elenco completo.
 *
 *   node scripts/ci/check-fiscal-facts-advisory.mjs            # superfici del sito
 *   node scripts/ci/check-fiscal-facts-advisory.mjs <file...>  # solo questi file
 *   … --from-list changed-paths.txt                            # i file del sito elencati lì (CI)
 *   … --json                                                   # per un altro script
 *
 * `data/corrections-log.json` (pagina /correzioni/) resta fuori: cita gli errori
 * per rettificarli.
 */
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FISCAL_FACT_FIX, findFiscalFactIssues } from './lib/fiscalFactRules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const SCAN_DIRS = ['data/faq-hub', 'build-plugins', 'services/locales', 'services/seo', 'components'];
const EXCLUDED = /(?:^|\/)(?:corrections-log\.json|corrections[A-Za-z]*\.ts|[^/]+\.(?:test|spec)\.[a-z]+)$/;
const TEXT_FILE = /\.(?:ts|tsx|mjs|json|txt|md)$/;

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(full);
    return entry.isFile() && TEXT_FILE.test(entry.name) ? [full] : [];
  });
}

/** Testo leggibile di una riga di codice: via commenti, tag ed entità più comuni. */
export function readableLine(line) {
  const trimmed = line.trim();
  if (/^(?:\/\/|\/\*|\*)/.test(trimmed)) return '';
  return trimmed
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:nbsp|#160);/g, ' ')
    .replace(/&(?:rsquo|#39|apos);/g, '’')
    .replace(/\\(['"`])/g, '$1');
}

/** Segnalazioni di un testo sorgente, una per regola e per riga. */
export function scanSource(source, file) {
  return source.split('\n').flatMap((line, index) =>
    findFiscalFactIssues(readableLine(line)).map((issue) => ({ file, line: index + 1, ...issue })),
  );
}

/** Percorsi di un elenco (uno per riga) che contengono testi del sito. */
export function siteTextPaths(list) {
  return list
    .split('\n')
    .map((line) => line.trim())
    .filter((file) => TEXT_FILE.test(file) && !EXCLUDED.test(file) && SCAN_DIRS.some((dir) => file.startsWith(`${dir}/`)));
}

function filesToScan(argv) {
  const listIndex = argv.indexOf('--from-list');
  if (listIndex >= 0) {
    const list = argv[listIndex + 1];
    if (!list || !existsSync(list)) return [];
    // Un file cancellato dalla PR è nell'elenco ma non più sul disco.
    return siteTextPaths(readFileSync(list, 'utf8')).map((file) => path.join(ROOT, file)).filter((file) => existsSync(file));
  }
  const requested = argv.filter((arg) => !arg.startsWith('--')).map((arg) => path.resolve(arg));
  return requested.length > 0 ? requested : SCAN_DIRS.flatMap((dir) => listFiles(path.join(ROOT, dir)));
}

function main(argv) {
  const json = argv.includes('--json');
  const files = filesToScan(argv)
    .filter((file) => !EXCLUDED.test(file.split(path.sep).join('/')));
  const issues = files.flatMap((file) =>
    scanSource(readFileSync(file, 'utf8'), path.relative(ROOT, file).split(path.sep).join('/')),
  );
  if (json) {
    console.log(JSON.stringify({ files: files.length, issues }, null, 1));
    return;
  }
  for (const issue of issues) {
    const text = `${issue.id} (${issue.azione}) ${issue.tema}. Corretto: ${FISCAL_FACT_FIX[issue.id]}. Frase: ${issue.sentence.slice(0, 200)}`;
    console.log(
      process.env.GITHUB_ACTIONS === 'true'
        ? `::warning file=${issue.file},line=${issue.line}::${text}`
        : `${issue.file}:${issue.line}  ${text}`,
    );
  }
  console.log(`fatti fiscali: ${files.length} file letti, ${issues.length} frasi da controllare (solo avviso)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2));
}
