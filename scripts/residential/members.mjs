#!/usr/bin/env node
/**
 * members.mjs — registro dei membri del crawler letti da un IP residenziale.
 *
 * Il launcher del workspace (`bin/residential-fetch`) non conosce i membri: li
 * scopre da `scripts/residential/members.json`, letto dal worktree del runner
 * dopo l'aggiornamento a `origin/main`. Aggiungere un membro = una PR sul sito
 * (fetcher + riga nel registro + test), nessuna modifica alla root.
 *
 *   [{ "member": "alten",
 *      "fetcher": "scripts/residential/alten-snapshot.mjs",
 *      "sparse": ["/build-plugins/", ...] },
 *    { "member": "novartis",
 *      "fetcher": "scripts/residential/workday-store.mjs",     // fetcher condiviso dalla famiglia
 *      "family": "workday",                                    // sparse comune: FAMILY_SPARSE.workday
 *      "crawl": { "module": "scripts/lib/novartis-job-parser.mjs", "export": "fetchAllNovartisJobs" },
 *      "refreshHours": 20, "maxRequests": 600 },               // opzionali (default 20 e 600)
 *    { "member": "stellentreff",
 *      "fetcher": "scripts/residential/page-store.mjs",
 *      "family": "http",                                       // strato a fetch: prospector, SBB
 *      "hosts": ["stellentreff.ch"],                           // gli unici siti (e sottodomini) che il Mac puo' chiamare
 *      "crawl": { "module": "scripts/lib/stellentreff-job-parser.mjs", "export": "fetchAllStellentreffJobs" },
 *      "sparse": ["/data/prospector/crawlers/stellentreff.json"],
 *      "tolerateRobots403": true,                              // opzionale: un 403 su robots.txt non ferma il giro (vedi page-store.mjs)
 *      "recordUserAgent": "browser" }]                         // opzionale, solo `http`: sul Mac le richieste escono con lo UA Chrome (come alten)
 *
 * Una famiglia (`family`) condivide fetcher e sparse: i 38 membri Workday si registrano con una riga
 * ciascuno. Il launcher passa al fetcher il membro in RESIDENTIAL_MEMBER. Le famiglie con un gradino lato
 * VM (`GATED_FAMILIES`) sono quelle il cui store si legge davvero: `workday` (client Workday) e `http`
 * (trasporto del prospector e crawler SBB). L'ordine del registro e' l'ordine del giro del launcher: i membri
 * piu' costosi o piu' preziosi stanno prima, perche' il tetto di richieste del giro li serva per primi.
 *
 * Contratto del fetcher (come alten-snapshot.mjs): `node <fetcher> [--out <dir>] [--dry-run]`,
 * env `RESIDENTIAL_HOST` e `RESIDENTIAL_ROLE` (primary|secondary), carica su
 * `gs://<bucket>/residential/<member>/` con `latest.json` per ultimo, codici di
 * uscita 0 ok / 3 challenge / 4 copia incompleta / 5 upload / 1 altro.
 *
 * Host primario per famiglia (`FAMILY_HOSTS`): il ruolo del launcher e' per macchina (`--role`), ma una
 * famiglia puo' preferire UNA macchina (oggi `workday` sul Mac principale, dove l'IP non riceve i 429 che il
 * Mac agenti riceve dal CGNAT dell'operatore). Il registro la dichiara; `--roles --host <etichetta>` la
 * traduce in un ruolo per membro. Chi non e' nella tabella (alten, famiglia `http`) segue il ruolo della
 * macchina, come prima.
 *
 * CLI (usata dal launcher; stampa errori su stderr ed esce 1 se il registro non e' valido):
 *   node scripts/residential/members.mjs --list     `<member>\t<fetcher>` per riga (formato FISSO: il launcher vecchio lo legge)
 *   node scripts/residential/members.mjs --sparse   unione dei pattern sparse, uno per riga
 *   node scripts/residential/members.mjs --roles --host <etichetta>
 *       `<member>\t<primary|secondary|->\t<ore|->` per riga, nell'ordine di --list. Il ruolo `-` = decide il
 *       ruolo della macchina; le ore sono il limite di freschezza di un secondary (`-` = quello del launcher).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';

const MEMBER_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const FETCHER_RE = /^scripts\/residential\/[a-z0-9][a-z0-9-]*\.mjs$/;
/** Famiglie il cui store e' letto da un gradino sulla VM; il piano delle ondate (`workday-wave-store.mjs`) le tratta tutte. */
export const GATED_FAMILIES = Object.freeze(['workday', 'http']);
const HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const FAMILY_RE = /^[a-z][a-z0-9-]{0,20}$/;
// Dove sta la funzione che fa il crawl di un membro con gradino (`workday`, `http`): il parser del membro
// o il suo script `update-*-jobs.mjs` (che si importa senza avviarsi), mai altrove.
const CRAWL_MODULE_RE = /^scripts\/(?:lib\/[a-z0-9][a-z0-9-]*-job-parser|update-[a-z0-9][a-z0-9-]*-jobs)\.mjs$/;
const CRAWL_EXPORT_RE = /^[A-Za-z_$][A-Za-z0-9_$]{0,80}$/;
export const DEFAULT_REFRESH_HOURS = 20;
export const DEFAULT_MAX_REQUESTS = 600;
// Percorsi pesanti che un membro non puo' mai materializzare nel worktree del runner.
const HEAVY_PREFIXES = ['/public', '/data/jobs', '/packages/articles/content'];

/**
 * Sparse comune a una famiglia: lo stesso insieme per tutti i membri, dichiarato
 * una volta. Solo cio' che serve ai moduli del crawl per caricarsi e girare (le
 * slice `data/jobs/` NON servono: il Mac crawla la rete, non la base dati).
 */
const CRAWL_RUNTIME_SPARSE = [
  '/build-plugins/',
  '/services/',
  '/functions/src/',
  '/packages/articles/engine/',
  '/data/canton-municipalities.json',
  '/data/canton-url-slugs.json',
  '/data/canton-location-aliases.json',
  '/data/swiss-locality-postal-codes.json',
  '/data/swiss-postal-code-index.json',
  '/data/swiss-postal-codes.json',
  '/data/swiss-canton-salary-index.json',
    // il piano delle ondate (`decideWaveDue`): salute dei crawler e i 50 workflow dei gruppi (roster e membri)
  '/data/crawler-health.json',
    // l'orario della prossima ondata (fonte unica con provision.sh)
  '/infra/crawler-runner/vm/schedule.json',
  '/.github/workflows/crawler-group-[0-9][0-9].yml',
];

export const FAMILY_SPARSE = Object.freeze({
  workday: Object.freeze([...CRAWL_RUNTIME_SPARSE]),
  // Prospector e SBB caricano gli stessi moduli comuni; la spec del membro sta nella sua riga del registro.
  http: Object.freeze([...CRAWL_RUNTIME_SPARSE]),
});

/**
 * Preferenza di host per famiglia. `primaryHost` e' l'etichetta della macchina (`RESIDENTIAL_HOST`, es. da
 * `residential-fetch install --host`) che scarica sempre; ogni altra macchina e' secondary per quella famiglia e
 * salta un membro con copia piu' giovane di `secondaryFreshHours`.
 *
 * Perche' 26 ore (workday): il secondary (Mac agenti, 06:00Z) gira 45 minuti PRIMA del primario (06:45Z) e il
 * primario scarica una volta al giorno (`DEFAULT_REFRESH_HOURS` 20 salta il giro serale delle 18:45Z). La copia
 * che il secondary vede ha ~21-23 h alle 06:00Z e ~11 h alle 18:00Z: con 26 h non anticipa mai il primario. Se
 * il primario salta la mattina (Mac spento) la copia alle 18:00Z ha ~35 h, oltre le 26: il secondary ci prova
 * prima dell'ondata delle 21:00Z (lo store e' leggibile dalla VM fino a 36 h, `RESIDENTIAL_DEFAULT_MAX_AGE_MS`).
 * Un valore piu' basso (8 h, il default del launcher) farebbe scaricare il secondary alle 06:00Z: e' il 429.
 */
export const FAMILY_HOSTS = Object.freeze({
  workday: Object.freeze({ primaryHost: 'mac-principale', secondaryFreshHours: 26 }),
});

const HOST_LABEL_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
export const SECONDARY_FRESH_HOURS_RANGE = Object.freeze({ min: 1, max: 168 });

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MEMBERS_FILE = path.join(here, 'members.json');
/**
 * Il registro come path del repository. Il letterale sta qui perche' la chiusura di import del
 * runner (`scripts/ci/crawler-runner-closure.mjs`) porta sul disco della VM i path `scripts/...`
 * citati nei sorgenti: il gradino del client Workday legge il registro a runtime, e senza questo
 * letterale il file non ci sarebbe (e `fs-trace` lo segnalerebbe come lacuna).
 */
export const RESIDENTIAL_REGISTRY_RELATIVE = 'scripts/residential/members.json';

function isSafeSparsePattern(pattern) {
  if (typeof pattern !== 'string' || !pattern.startsWith('/') || pattern === '/') return false;
  if (/[\s\\!*?[\]]/.test(pattern) || pattern.split('/').includes('..')) return false;
  const bare = pattern.replace(/\/+$/, '');
  return !HEAVY_PREFIXES.some((heavy) => bare === heavy || bare.startsWith(`${heavy}/`) || heavy.startsWith(`${bare}/`));
}

/**
 * Valida il registro e ritorna i membri normalizzati. Lancia con TUTTI i
 * problemi trovati (non solo il primo).
 *
 * @param {unknown} data
 * @param {{ fetcherExists?: (relativePath: string) => boolean }} [options]
 * @returns {Array<{ member: string, fetcher: string, sparse: string[], family?: string, hosts?: string[], crawl?: { module: string, export: string }, refreshHours?: number, maxRequests?: number }>}
 */
export function parseResidentialMembers(data, { fetcherExists = () => true } = {}) {
  const problems = [];
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error('registro vuoto o non e\' un array');
  }
  const seen = new Set();
  const members = data.map((entry, index) => {
    const where = `membro #${index}`;
    const member = entry?.member;
    const fetcher = entry?.fetcher;
    const sparse = entry?.sparse ?? [];
    if (typeof member !== 'string' || !MEMBER_RE.test(member)) problems.push(`${where}: nome non valido`);
    else if (seen.has(member)) problems.push(`${where}: nome duplicato "${member}"`);
    else seen.add(member);
    const label = typeof member === 'string' ? member : where;
    if (typeof fetcher !== 'string' || !FETCHER_RE.test(fetcher)) {
      problems.push(`${label}: fetcher fuori da scripts/residential/*.mjs`);
    } else if (!fetcherExists(fetcher)) {
      problems.push(`${label}: fetcher ${fetcher} non esiste`);
    }
    if (!Array.isArray(sparse)) problems.push(`${label}: sparse non e' un array`);
    else {
      for (const pattern of sparse) {
        if (!isSafeSparsePattern(pattern)) problems.push(`${label}: pattern sparse non ammesso ${JSON.stringify(pattern)}`);
      }
    }
    const normalized = { member, fetcher, sparse: Array.isArray(sparse) ? sparse : [] };
    if (entry?.family !== undefined) {
      const family = entry.family;
      if (typeof family !== 'string' || !FAMILY_RE.test(family)) problems.push(`${label}: family non valida`);
      else {
        normalized.family = family;
        if (family in FAMILY_SPARSE) normalized.sparse = [...new Set([...FAMILY_SPARSE[family], ...normalized.sparse])];
      }
    }
    if (entry?.crawl !== undefined) {
      const crawl = entry.crawl;
      if (!crawl || typeof crawl.module !== 'string' || !CRAWL_MODULE_RE.test(crawl.module)
        || typeof crawl.export !== 'string' || !CRAWL_EXPORT_RE.test(crawl.export)) {
        problems.push(`${label}: crawl deve essere { module: scripts/lib/<x>-job-parser.mjs | scripts/update-<x>-jobs.mjs, export }`);
      } else if (!fetcherExists(crawl.module)) {
        problems.push(`${label}: modulo del crawl ${crawl.module} non esiste`);
      } else {
        normalized.crawl = { module: crawl.module, export: crawl.export };
      }
    }
    if (GATED_FAMILIES.includes(normalized.family) && !normalized.crawl) problems.push(`${label}: un membro ${normalized.family} dichiara crawl`);
    if (entry?.hosts !== undefined) {
      if (!Array.isArray(entry.hosts) || entry.hosts.length === 0 || !entry.hosts.every((host) => typeof host === 'string' && HOST_RE.test(host))) {
        problems.push(`${label}: hosts deve essere un elenco non vuoto di nomi di dominio in minuscolo`);
      } else {
        normalized.hosts = [...new Set(entry.hosts)];
      }
    }
    if (entry?.tolerateRobots403 !== undefined) {
      if (typeof entry.tolerateRobots403 !== 'boolean') problems.push(`${label}: tolerateRobots403 deve essere booleano`);
      else if (entry.tolerateRobots403) normalized.tolerateRobots403 = true;
    }
    if (entry?.recordUserAgent !== undefined) {
      if (entry.recordUserAgent !== 'browser') problems.push(`${label}: recordUserAgent ammette solo "browser"`);
      else if (normalized.family !== 'http') problems.push(`${label}: recordUserAgent vale solo per la famiglia http`);
      else normalized.recordUserAgent = 'browser';
    }
    if (normalized.family === 'http' && !normalized.hosts) problems.push(`${label}: un membro http dichiara hosts (i soli siti che il Mac puo' chiamare)`);
    for (const [name, min, max] of [['refreshHours', 1, 168], ['maxRequests', 10, 5000]]) {
      if (entry?.[name] === undefined) continue;
      if (!Number.isInteger(entry[name]) || entry[name] < min || entry[name] > max) problems.push(`${label}: ${name} fuori da ${min}..${max}`);
      else normalized[name] = entry[name];
    }
    return normalized;
  });
  if (problems.length) throw new Error(problems.join('; '));
  return members;
}

/** Legge e valida `members.json` (accanto a questo file, o `file`). */
export function loadResidentialMembers({ file = DEFAULT_MEMBERS_FILE, root = path.resolve(path.dirname(file), '..', '..') } = {}) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`registro illeggibile (${file}): ${error.message}`);
  }
  return parseResidentialMembers(data, { fetcherExists: (relativePath) => fs.existsSync(path.join(root, relativePath)) });
}

/**
 * Il registro per chi lo CONSULTA a runtime (il client Workday sulla VM): stessa validazione dei campi,
 * ma nessun controllo che fetcher e moduli di crawl esistano sul disco. Quei file non fanno parte della
 * chiusura del runner: un `existsSync` fallito sarebbe una lacuna per il tracciamento degli accessi.
 */
export function loadResidentialRegistry({ file = DEFAULT_MEMBERS_FILE } = {}) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`registro illeggibile (${file}): ${error.message}`);
  }
  return parseResidentialMembers(data, { fetcherExists: () => true });
}

export function unionSparse(members) {
  return [...new Set(members.flatMap((entry) => entry.sparse))];
}

/** Valida una tabella di preferenze di host (stesso contratto di `FAMILY_HOSTS`); lancia con tutti i problemi. */
export function validateFamilyHosts(table = FAMILY_HOSTS) {
  const problems = [];
  for (const [family, pref] of Object.entries(table)) {
    if (!FAMILY_RE.test(family)) problems.push(`famiglia "${family}": nome non valido`);
    if (typeof pref?.primaryHost !== 'string' || !HOST_LABEL_RE.test(pref.primaryHost)) problems.push(`famiglia "${family}": primaryHost non valido`);
    const hours = pref?.secondaryFreshHours;
    const { min, max } = SECONDARY_FRESH_HOURS_RANGE;
    if (!Number.isInteger(hours) || hours < min || hours > max) problems.push(`famiglia "${family}": secondaryFreshHours deve essere un intero ${min}..${max}`);
  }
  if (problems.length) throw new Error(problems.join('; '));
  return table;
}

/**
 * Ruolo per membro di una macchina. `role: null` = la famiglia non ha preferenze, decide il ruolo della
 * macchina; `secondaryFreshHours` e' valorizzato solo per un secondary di una famiglia con preferenza.
 * @param {Array<{ member: string, family?: string }>} members
 * @param {string} host etichetta della macchina (`[a-z0-9-]`)
 * @returns {Array<{ member: string, role: 'primary' | 'secondary' | null, secondaryFreshHours: number | null }>}
 */
export function memberRoles(members, host, table = FAMILY_HOSTS) {
  if (typeof host !== 'string' || !HOST_LABEL_RE.test(host)) throw new Error(`etichetta host non valida: ${JSON.stringify(host)} (ammessi a-z, 0-9 e "-")`);
  validateFamilyHosts(table);
  return members.map((entry) => {
    const pref = entry.family !== undefined && Object.hasOwn(table, entry.family) ? table[entry.family] : null;
    if (!pref) return { member: entry.member, role: null, secondaryFreshHours: null };
    if (pref.primaryHost === host) return { member: entry.member, role: 'primary', secondaryFreshHours: null };
    return { member: entry.member, role: 'secondary', secondaryFreshHours: pref.secondaryFreshHours };
  });
}

function main(argv) {
  const mode = argv[0];
  const usage = 'uso: members.mjs --list | --sparse | --roles --host <etichetta>';
  if (mode !== '--list' && mode !== '--sparse' && mode !== '--roles') {
    console.error(usage);
    return 64;
  }
  let host = null;
  if (mode === '--roles') {
    if (argv.length !== 3 || argv[1] !== '--host') {
      console.error(usage);
      return 64;
    }
    host = argv[2];
  }
  try {
    const members = loadResidentialMembers();
    if (mode === '--list') for (const entry of members) console.log(`${entry.member}\t${entry.fetcher}`);
    else if (mode === '--roles') {
      for (const row of memberRoles(members, host)) console.log(`${row.member}\t${row.role ?? '-'}\t${row.secondaryFreshHours ?? '-'}`);
    } else for (const pattern of unionSparse(members)) console.log(pattern);
    return 0;
  } catch (error) {
    console.error(`registro dei membri non valido: ${error.message}`);
    return 1;
  }
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  process.exitCode = main(process.argv.slice(2));
}
