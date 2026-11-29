import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * identical-twin-import-gate.mjs — cancello di PR: un gemello `identical` non
 * acquista un import relativo verso un file che il corpus non avra'.
 *
 * ## Il guasto che chiude
 *
 * La #9887 (2026-09-25) ha spostato le costanti di
 * `scripts/ci/claude-codex-fallback.mjs`, gemello `identical`, nel modulo nuovo
 * `scripts/lib/codex-fallback-contract.mjs`, che il manifest di sync del corpus
 * non elencava. Il trasporto delle 04:47 UTC del 26/09 ha portato l'importatore
 * senza il modulo: PR corpus #1890 rossa su 30 file di test con
 * `ERR_MODULE_NOT_FOUND`, trasporto giornaliero fermo dietro il guard «PR di
 * trasporto gia' in volo», e al merge si sarebbe rotto anche il review gate del
 * corpus. Riparato a mano con la PR corpus #1892.
 *
 * Il guard esisteva gia': `undeclaredRelativeImports()` in
 * `corpus-ahead-check.mjs`. Ma gira una volta al giorno alle 08:47 UTC e commenta
 * la issue cumulativa #6369: ha visto il pericolo quattro ore DOPO che il
 * trasporto aveva aperto la #1890. Questo file pone la stessa domanda, con la
 * stessa funzione, nel momento in cui il pericolo nasce: la PR del sito.
 *
 * ## Cosa blocca e cosa no
 *
 * - Blocca un pericolo INTRODOTTO dalla PR: presente su HEAD e assente sulla
 *   base, dove «assente» si misura con l'albero E con le dichiarazioni della
 *   base. La PR puo' introdurlo aggiungendo l'import, aggiungendo il file
 *   importato, o togliendo una riga del transport manifest che lo copriva.
 * - La base: `tests.yml` la passa sempre con `--base` (`pull_request.base.sha`
 *   sulle PR, `merge_group.base_sha` nella coda), quindi il diff copre tutti i
 *   commit della PR. Senza `--base` vale `HEAD^1` solo se HEAD e' un merge
 *   commit (la forma di `refs/pull/N/merge`); un HEAD con un solo genitore e'
 *   un errore, non un'ipotesi.
 * - Un pericolo gia' presente sulla base resta un `::warning::`. Bloccarlo
 *   renderebbe rossa ogni PR che tocca quel gemello per un difetto che non ha
 *   introdotto; peggio, una voce tolta dal manifest del CORPUS renderebbe rosse
 *   tutte le PR del sito senza che nessuna abbia cambiato niente. Quei casi
 *   restano del controllo giornaliero.
 * - Manifest del corpus illeggibile (dopo tre tentativi) o base non
 *   risolvibile: rosso. Un cancello che non ha potuto guardare non e' verde;
 *   se era un'indisponibilita' passeggera basta un rerun.
 *
 * Costo: i gemelli si leggono dal checkout (o da `git show HEAD:` se lo sparse
 * non li ha); la base si legge solo per i pochi pericoli candidati, perche' il
 * checkout di CI e' `filter: tree:0` e ogni oggetto assente e' un fetch.
 *
 * Uso:
 *   node scripts/ci/identical-twin-import-gate.mjs                     # base = HEAD^1 di un merge commit
 *   node scripts/ci/identical-twin-import-gate.mjs --base origin/main  # base esplicita
 *   node scripts/ci/identical-twin-import-gate.mjs --manifest <file>   # manifest locale, senza rete
 *
 * Env: `CORPUS_REPO` / `CORPUS_REF` come `corpus-ahead-check.mjs`.
 *
 * ## Ripiego TEMPORANEO (corpus in 404, account bloccato)
 *
 * Vale solo se TUTTE le condizioni sono vere, altrimenti resta rosso:
 * repo e ref di default; manifest 404 a ogni tentativo E, in una conferma SENZA
 * credenziali, 404 sul manifest e sul `README.md` dello stesso repo (un manifest
 * solo spostato non basta; raw risponde 404, non 401, anche a un token non valido
 * o senza accesso, quindi un 404 ottenuto con `GH_TOKEN` non prova niente); prima di
 * `SNAPSHOT_EXPIRES_AT`; istantanea con il digest fissato qui, letta dalla BASE
 * (da HEAD solo nella PR che la introduce); nessun file `identical` ne' file del
 * cancello toccato dalla PR. Il manifest vivo ha sempre la precedenza.
 *
 * Rinnovo: una PR che cambia SOLO la riga `SNAPSHOT_EXPIRES_AT` di questo file,
 * a non piu' di `SNAPSHOT_MAX_WINDOW_DAYS` da adesso. Anche dopo la scadenza.
 * Da rimuovere quando il corpus torna leggibile. Sono protezioni contro
 * l'errore, non contro una PR che riscrive il cancello: il job esegue lo script
 * della PR.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CORPUS_REF,
  CORPUS_REPO,
  MANIFEST_PATH_IN_CORPUS,
  TRANSPORT_MANIFEST,
  declaredTwinPaths,
  fetchRaw,
  identicalTwinEntries,
  parseTransportManifest,
  readSiteText,
  relativeImportSpecifiers,
  resolveRelativeImport,
  transportManifestPaths,
  undeclaredRelativeImports,
} from './corpus-ahead-check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Separa i pericoli di HEAD fra introdotti dalla PR e gia' presenti sulla base.
 *
 * Un pericolo esisteva alla base se, CON L'ALBERO E LE DICHIARAZIONI DELLA
 * BASE, l'importatore importava gia' quel file e quel file non era dichiarato.
 * Tre modi di introdurlo, quindi: la PR aggiunge l'import, aggiunge il file
 * importato (prima l'import non risolveva), oppure toglie la dichiarazione (una
 * riga del transport manifest, che vive in questo repo). Se nessuna delle tre
 * cose e' cambiata non si legge nemmeno la base.
 *
 * @param {object} args
 * @param {Array<{from: string, mode?: string, spec: string, target: string}>} args.hazards
 *   pericoli calcolati su HEAD da `undeclaredRelativeImports`.
 * @param {Set<string>} args.changed path cambiati fra base e HEAD.
 * @param {(rel: string) => string|null} args.readBase sorgente alla base, null se assente.
 * @param {(rel: string) => boolean} [args.isDeclaredAtBase] il path era dichiarato alla base?
 * @returns {{introduced: Array<object>, preexisting: Array<object>}}
 */
export function splitIntroducedHazards({ hazards, changed, readBase, isDeclaredAtBase = () => false }) {
  const introduced = [];
  const preexisting = [];
  const existsAtBase = (rel) => readBase(rel) !== null;
  for (const h of hazards) {
    const declaredAtBase = isDeclaredAtBase(h.target);
    if (!declaredAtBase && !changed.has(h.from) && !changed.has(h.target)) {
      preexisting.push(h);
      continue;
    }
    const baseSource = declaredAtBase ? null : readBase(h.from);
    const atBase =
      baseSource !== null &&
      relativeImportSpecifiers(baseSource).some(
        (spec) => resolveRelativeImport(h.from, spec, existsAtBase) === h.target,
      );
    (atBase ? preexisting : introduced).push(h);
  }
  return { introduced, preexisting };
}

/**
 * La consegna del transport alla base. Uguale a quella di HEAD se la PR non
 * tocca ne' il transport manifest ne' un file sotto uno dei suoi glob: e' il
 * caso di quasi ogni PR, e cosi' non costa niente.
 *
 * @param {object} args
 * @param {Set<string>} args.changed
 * @param {string[]} args.headPaths `transportManifestPaths()` su HEAD.
 * @param {(rel: string) => string|null} args.readBase
 * @param {(dir: string) => string[]} args.listBase file tracciati sotto `dir` alla base.
 * @returns {string[]}
 */
export function transportPathsAtBase({ changed, headPaths, readBase, listBase }) {
  const headText = readSiteText(TRANSPORT_MANIFEST);
  const globsOf = (text) => (text === null ? [] : parseTransportManifest(text).globs);
  const touchesGlob = (globs) => [...changed].some((p) => globs.some((g) => p.startsWith(`${g}/`)));
  if (!changed.has(TRANSPORT_MANIFEST) && !touchesGlob(globsOf(headText))) return headPaths;
  const baseText = readBase(TRANSPORT_MANIFEST);
  if (baseText === null) return [];
  const { listed, globs } = parseTransportManifest(baseText);
  const out = new Set(listed);
  for (const g of globs) for (const rel of listBase(g)) out.add(rel);
  return [...out];
}

/** Il rimedio, uguale per ogni pericolo introdotto: detto una volta sola. */
export const REMEDY = [
  'Rimedio, prima del merge: registra il file importato nel manifest del corpus',
  '(`scripts/ci/loop-sync-manifest.json` in nanakokyobashi-rgb/frontaliere-articles, `mode: identical`)',
  'e crealo nel corpus con gli stessi byte, come nella PR corpus #1892; poi rilancia questo job.',
  'Se il modulo entra nel grafo di un bootstrap trusted del corpus (es. `scripts/ci/review-gate-bootstrap-manifest.json`),',
  "quella voce va nello stesso merge dell'importatore. In alternativa evita l'import nel gemello `identical`.",
].join('\n');

function gitLines(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function changedPaths(base) {
  const out = gitLines(['diff', '--name-only', '--no-renames', '-z', base, 'HEAD']);
  return new Set(out.split('\0').filter(Boolean));
}

function baseReader(base) {
  const cache = new Map();
  return (rel) => {
    if (!cache.has(rel)) {
      let text = null;
      try {
        text = gitLines(['show', `${base}:${rel}`]);
      } catch {
        text = null; // assente alla base
      }
      cache.set(rel, text);
    }
    return cache.get(rel);
  };
}

function listBaseReader(base) {
  return (dir) => gitLines(['ls-tree', '-r', '--name-only', '-z', base, '--', dir]).split('\0').filter(Boolean);
}

/**
 * La base del confronto. Con `--base` e' quella. Senza, HEAD deve essere un
 * merge commit: sul checkout di `tests.yml` (`ref: github.ref`, cioe'
 * `refs/pull/N/merge`) `HEAD^1` e' la punta di main e il diff copre TUTTI i
 * commit della PR. Su un HEAD con un solo genitore `HEAD^1` sarebbe solo il
 * commit precedente della PR: un import introdotto in un commit prima passerebbe
 * per «gia' presente». Meglio rosso che quella risposta.
 */
function resolveBase(explicit) {
  if (explicit) return explicit;
  const parents = gitLines(['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(/\s+/).length - 1;
  if (parents < 2) {
    throw new Error("HEAD non e' un merge commit: senza --base il confronto coprirebbe solo l'ultimo commit della PR");
  }
  return 'HEAD^1';
}

const MANIFEST_FETCH_ATTEMPTS = 3;

export const SNAPSHOT_PATH = 'scripts/ci/data/identical-twin-manifest-snapshot.json';
/** `nanakokyobashi-rgb/frontaliere-articles@2b1e0538a45f`, blob a3bd553ab529. */
export const SNAPSHOT_SHA256 = 'ac841b9c193c0872c373ca7586c22dfaee962a24c4b9a65f5212beb9f3c5f603';
/** Scadenza dura: prorogarla richiede una PR di solo rinnovo, rivista. */
export const SNAPSHOT_EXPIRES_AT = '2026-12-06T00:00:00Z';
export const SNAPSHOT_MAX_WINDOW_DAYS = 14;
const SNAPSHOT_REPO = 'nanakokyobashi-rgb/frontaliere-articles';
const SNAPSHOT_REF = 'main';
const REPO_SENTINEL = 'README.md';
const GATE_PATH = 'scripts/ci/identical-twin-import-gate.mjs';
const EXPIRY_LINE_RE = /^export const SNAPSHOT_EXPIRES_AT = '\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z';$/gm;

/** I soli file del cancello che la PR introduttiva deve poter cambiare. */
const BOOTSTRAP_PATHS = new Set([SNAPSHOT_PATH, GATE_PATH]);

/** I file che decidono il verdetto: nel ripiego una PR non li cambia. */
export const FALLBACK_PROTECTED_PATHS = [
  SNAPSHOT_PATH,
  GATE_PATH,
  'scripts/ci/corpus-ahead-check.mjs',
  TRANSPORT_MANIFEST,
];

/** Vero se fra i due sorgenti cambia solo il valore della riga di scadenza. */
export function isExpiryOnlyChange(baseText, headText) {
  const mask = (text) => ((text.match(EXPIRY_LINE_RE) || []).length === 1 ? text.replace(EXPIRY_LINE_RE, '<expiry>') : null);
  const a = mask(baseText);
  return a !== null && a === mask(headText) && baseText !== headText;
}

/**
 * I path della PR che il ripiego non puo' giudicare: ogni gemello `identical`
 * (anche cancellato o rinominato: il diff e' `--no-renames`) e i file che
 * decidono il verdetto. La PR che introduce l'istantanea puo' cambiare solo
 * `BOOTSTRAP_PATHS`.
 */
export function snapshotBlockedPaths({ manifest, changed, bootstrap, renewal = false }) {
  const blocked = new Set(identicalTwinEntries(manifest).map((e) => e.path));
  for (const p of FALLBACK_PROTECTED_PATHS) if (!(bootstrap && BOOTSTRAP_PATHS.has(p))) blocked.add(p);
  if (renewal && changed.size === 1) blocked.delete(GATE_PATH);
  return [...changed].filter((p) => blocked.has(p)).sort();
}

/** Digest e scadenza. Lancia con il motivo; ritorna il manifest. */
export function verifySnapshot({ text, now, sha256 = SNAPSHOT_SHA256, expiresAt = SNAPSHOT_EXPIRES_AT }) {
  const deadline = Date.parse(expiresAt);
  if (!Number.isFinite(deadline) || !(now < deadline)) throw new Error(`istantanea scaduta il ${expiresAt}`);
  if (deadline - now > SNAPSHOT_MAX_WINDOW_DAYS * 86_400_000) {
    throw new Error(`scadenza ${expiresAt} oltre la finestra massima di ${SNAPSHOT_MAX_WINDOW_DAYS} giorni`);
  }
  const actual = createHash('sha256').update(text, 'utf8').digest('hex');
  if (actual !== sha256) throw new Error(`digest dell'istantanea diverso da quello fissato (${actual.slice(0, 12)})`);
  return JSON.parse(text);
}

/**
 * La base del ripiego e' il primo genitore del merge commit quando c'e':
 * `pull_request.base.sha` puo' essere piu' vecchio della punta di main contenuta
 * in `refs/pull/N/merge`, e il diff attribuirebbe alla PR i commit di main.
 */
function fallbackBaseOf(explicit) {
  const parents = gitLines(['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(/\s+/).length - 1;
  return parents >= 2 ? 'HEAD^1' : resolveBase(explicit);
}

function loadSnapshot({ explicitBase, now }) {
  const base = fallbackBaseOf(explicitBase);
  const changed = changedPaths(base);
  // `ls-tree` distingue «assente alla base» (vuoto) da un errore git (lancia):
  // un `show` fallito non deve far credere di essere nella PR introduttiva.
  const bootstrap = gitLines(['ls-tree', '--name-only', base, '--', SNAPSHOT_PATH]).trim() === '';
  const text = gitLines(['show', `${bootstrap ? 'HEAD' : base}:${SNAPSHOT_PATH}`]);
  const manifest = verifySnapshot({ text, now });
  if (!Array.isArray(manifest.files)) throw new Error('istantanea senza array `files`');
  const renewal =
    !bootstrap &&
    changed.size === 1 &&
    changed.has(GATE_PATH) &&
    isExpiryOnlyChange(gitLines(['show', `${base}:${GATE_PATH}`]), gitLines(['show', `HEAD:${GATE_PATH}`]));
  const blocked = snapshotBlockedPaths({ manifest, changed, bootstrap, renewal });
  if (blocked.length) {
    throw new Error(`la PR tocca file non verificabili senza il manifest vivo: ${blocked.join(', ')}`);
  }
  return { manifest, base, bootstrap };
}

/**
 * Conferma senza credenziali: manifest e README devono dare 404 anche a una
 * richiesta anonima. `fetchRaw` allega `GH_TOKEN` se c'e', e raw risponde 404
 * anche a un token non valido: qui gli header vengono sostituiti. Qualunque altro
 * esito (200, 401, 403, 429, 5xx, rete, timeout) non abilita il ripiego.
 */
async function corpusAnswers404Anonymously(fetchImpl) {
  const anonymous = (url, init) => fetchImpl(url, { ...init, headers: { 'User-Agent': 'corpus-ahead-check' } });
  for (const rel of [MANIFEST_PATH_IN_CORPUS, REPO_SENTINEL]) {
    if ((await fetchRaw(CORPUS_REPO, CORPUS_REF, rel, { fetchImpl: anonymous })) !== null) return false;
  }
  return true;
}

async function loadManifest(manifestFile, { fetchImpl, retryDelayMs }) {
  if (manifestFile) return JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  // Tre tentativi: un blip di raw.githubusercontent.com non deve diventare un
  // rosso; un'indisponibilita' vera si'.
  let lastError;
  let notFound = 0;
  for (let attempt = 1; attempt <= MANIFEST_FETCH_ATTEMPTS; attempt += 1) {
    try {
      const buf = await fetchRaw(CORPUS_REPO, CORPUS_REF, MANIFEST_PATH_IN_CORPUS, { fetchImpl });
      if (!buf) {
        notFound += 1;
        throw new Error(`manifest non trovato: ${CORPUS_REPO}@${CORPUS_REF}/${MANIFEST_PATH_IN_CORPUS}`);
      }
      return JSON.parse(buf.toString('utf8'));
    } catch (e) {
      lastError = e;
      if (attempt < MANIFEST_FETCH_ATTEMPTS) await new Promise((r) => setTimeout(r, attempt * retryDelayMs));
    }
  }
  if (notFound === MANIFEST_FETCH_ATTEMPTS) lastError.allAttempts404 = true;
  throw lastError;
}

function describe(h) {
  return `\`${h.from}\` e' \`identical\` e importa \`${h.spec}\` (${h.target}), che il manifest di sync del corpus non dichiara`;
}

export async function main(
  argv = process.argv.slice(2),
  { fetchImpl = globalThis.fetch, now = Date.now(), retryDelayMs = 3000 } = {},
) {
  const valueOf = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };

  // Fail-closed sui due input: un cancello che non ha potuto guardare non e' un
  // cancello verde. Il rosso dice quale input manca, e un rerun basta se era
  // un'indisponibilita' passeggera.
  let manifest;
  let snapshot = null;
  const manifestFile = valueOf('--manifest');
  try {
    try {
      manifest = await loadManifest(manifestFile, { fetchImpl, retryDelayMs });
    } catch (live) {
      const candidate =
        !manifestFile &&
        live?.allAttempts404 === true &&
        CORPUS_REPO === SNAPSHOT_REPO &&
        CORPUS_REF === SNAPSHOT_REF;
      let confirmed = false;
      if (candidate) {
        try {
          confirmed = await corpusAnswers404Anonymously(fetchImpl);
        } catch (e) {
          throw new Error(`${live.message}; conferma anonima del 404 fallita: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
        }
      }
      if (!confirmed) throw live;
      try {
        snapshot = loadSnapshot({ explicitBase: valueOf('--base'), now });
      } catch (e) {
        throw new Error(`${live.message}; ripiego sull'istantanea rifiutato: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
      }
      manifest = snapshot.manifest;
      console.log(`::warning::identical-twin-import-gate: corpus in 404, uso l'istantanea ${SNAPSHOT_SHA256.slice(0, 12)} (scade ${SNAPSHOT_EXPIRES_AT}${snapshot.bootstrap ? ', PR introduttiva: letta da HEAD' : ''}). Verifica degradata.`);
    }
    if (!Array.isArray(manifest.files)) throw new Error('manifest senza array `files`');
  } catch (e) {
    console.log(`::error::identical-twin-import-gate: manifest del corpus illeggibile (${e instanceof Error ? e.message : e}); impossibile verificare gli import dei gemelli identical. Se e' un'indisponibilita' di rete, rilancia il job.`);
    return 1;
  }

  let base;
  let changed;
  try {
    base = snapshot ? snapshot.base : resolveBase(valueOf('--base'));
    changed = changedPaths(base);
  } catch (e) {
    console.log(`::error::identical-twin-import-gate: base del confronto non risolvibile (${e instanceof Error ? e.message.split('\n')[0] : e}).`);
    return 1;
  }

  const readBase = baseReader(base);
  const entries = identicalTwinEntries(manifest);
  const headTransport = transportManifestPaths();
  const declared = declaredTwinPaths(manifest, headTransport);
  const declaredAtBase = declaredTwinPaths(
    manifest,
    transportPathsAtBase({ changed, headPaths: headTransport, readBase, listBase: listBaseReader(base) }),
  );
  const hazards = undeclaredRelativeImports({ entries, read: readSiteText, isDeclared: (rel) => declared.has(rel) });
  const { introduced, preexisting } = splitIntroducedHazards({
    hazards,
    changed,
    readBase,
    isDeclaredAtBase: (rel) => declaredAtBase.has(rel),
  });

  for (const h of preexisting) {
    console.log(`::warning file=${h.from}::${describe(h)}. Gia' presente su \`${base}\`, non introdotto da questa PR.`);
  }
  for (const h of introduced) {
    console.log(`::error file=${h.from}::${describe(h)}. Il trasporto porterebbe l'importatore senza il modulo: ERR_MODULE_NOT_FOUND nel corpus (corpus #1890).`);
  }
  console.log(
    `identical-twin-import-gate: ${entries.length} gemelli identical, ${hazards.length} import non dichiarati ` +
      `(${introduced.length} introdotti da questa PR, ${preexisting.length} gia' presenti) — base ${base}, ` +
      `manifest ${manifestFile || (snapshot ? `ISTANTANEA ${SNAPSHOT_PATH}` : `${CORPUS_REPO}@${CORPUS_REF}`)}.`,
  );
  if (introduced.length) {
    console.log(REMEDY);
    return 1;
  }
  return 0;
}

const invokedDirectly = process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();

if (invokedDirectly) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(`identical-twin-import-gate fallito: ${e && e.stack ? e.stack : e}`);
      process.exit(1);
    },
  );
}
