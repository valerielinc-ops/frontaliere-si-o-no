#!/usr/bin/env node
/**
 * Filtro condiviso che oscura le credenziali PRIMA che un log lasci la macchina (bucket GCS dei crawler).
 *
 * Difesa in profondita': il canale di autenticazione di git non mette piu' il token in nessun argv o URL
 * (crawler-entry.sh), ma un log puo' sempre raccogliere una credenziale da una fonte che non controlliamo
 * (un messaggio d'errore di git, un header stampato da un crawler, una traccia diagnostica accesa a mano).
 * Questo filtro e' l'ultimo passaggio: `gcs_put` di crawler-entry.sh lo applica a ogni file caricato e la VM
 * (vm/run-wave.mjs) a ogni log del container.
 *
 * Cosa oscura (tutto diventa `[REDACTED]`, il resto della riga resta com'e'):
 *   - credenziali in un URL:          https://utente:SEGRETO@host/...   e   https://SEGRETO@host/...
 *   - header di autenticazione:       Authorization: Basic|Bearer|token ...  (anche Proxy-, anche in JSON o git config)
 *   - token GitHub:                   ghp_/gho_/ghu_/ghs_/ghr_..., github_pat_...
 *   - la forma `x-access-token:...` e il suo base64 (prefisso fisso `eC1hY2Nlc3MtdG9rZW46`)
 *   - token OAuth di Google (`ya29.`) e i campi JSON access_token/refresh_token/id_token/private_key
 *   - il VALORE LETTERALE delle variabili d'ambiente che portano un segreto (GITHUB_PAT, GH_TOKEN, ... e ogni
 *     variabile con nome *TOKEN/*PAT/*SECRET/*PASSWORD/*API_KEY), anche in base64 come `x-access-token:<valore>`.
 *     Prende cosi' anche un formato che le regole sopra non conoscono.
 *
 * Uso da riga di comando:
 *   node redact-secrets.mjs < ingresso > uscita           (stdin -> stdout)
 *   node redact-secrets.mjs --in-place <file|cartella>... (riscrive sul posto, ricorsivo, salta i symlink)
 * Lavora a righe e in latin1 (byte per byte): un file non UTF-8 o un archivio non viene alterato fuori dalle
 * righe con segreti. Esce non zero a ogni errore: chi lo lancia NON deve caricare il file originale.
 */
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const REDACTED = '[REDACTED]';

/** base64 di `x-access-token:` (15 byte = 5 gruppi pieni, quindi il prefisso e' stabile). */
const X_ACCESS_TOKEN_B64_PREFIX = 'eC1hY2Nlc3MtdG9rZW46';

/** Variabili sempre trattate come segreti (oltre a quelle scelte dal nome). */
export const SECRET_ENV_NAMES = Object.freeze([
  'GITHUB_PAT', 'GH_TOKEN', 'GITHUB_TOKEN', 'APP_TOKEN', 'GH_ENTERPRISE_TOKEN', 'REMOTE_CONFIG_ACCESS_TOKEN',
]);
const SECRET_ENV_NAME_RE = /(^|_)(TOKEN|PAT|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|AUTH_JSON)$/u;
const MIN_LITERAL_LENGTH = 12;          // sotto questa lunghezza un valore letterale darebbe falsi positivi ovunque
const MIN_LITERAL_LENGTH_NAMED = 8;     // per le variabili dichiaratamente segrete (SECRET_ENV_NAMES)

/** Valori letterali da cercare nei log, ricavati da un ambiente (di default process.env). */
export function envLiterals(env = process.env) {
  const out = new Set();
  for (const [name, value] of Object.entries(env)) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    const named = SECRET_ENV_NAMES.includes(name);
    if (!named && !SECRET_ENV_NAME_RE.test(name)) continue;
    if (trimmed.length < (named ? MIN_LITERAL_LENGTH_NAMED : MIN_LITERAL_LENGTH)) continue;
    out.add(trimmed);
    out.add(Buffer.from(`x-access-token:${trimmed}`).toString('base64'));
  }
  // i piu' lunghi per primi: un valore che ne contiene un altro non lascia code in chiaro
  return [...out].sort((a, b) => b.length - a.length);
}

const RULES = [
  // https://utente:SEGRETO@host  (qualunque schema con userinfo e password)
  [/\b([a-z][a-z0-9+.-]*:\/\/)([^\s/@:'"]*):([^\s/@'"]+)@/giu, (_m, scheme, user) => `${scheme}${user}:${REDACTED}@`],
  // https://SEGRETO@host  (solo http/https: un `ssh://git@host` non e' un segreto)
  [/\b(https?:\/\/)([^\s/@:'"]+)@/giu, (_m, scheme) => `${scheme}${REDACTED}@`],
  // Authorization / Proxy-Authorization: <schema> <valore>   (header, JSON, `git config`, `-c http.extraheader=...`)
  [/(\bauthorization\b["']?\s*[:=]\s*["']?)(?:(basic|bearer|token|negotiate|digest)\s+)?[^\s"',;]+/giu,
    (_m, head, scheme) => `${head}${scheme ? `${scheme} ` : ''}${REDACTED}`],
  // token GitHub (classici e a grana fine)
  [/(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9_]{10,}/gu, () => REDACTED],
  [/(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{10,}/gu, () => REDACTED],
  // x-access-token:SEGRETO fuori da un URL, e il suo base64 (header Basic gia' decodificato o incollato altrove)
  [/\bx-access-token:(?!\[REDACTED\])[^\s@/"']+/giu, () => `x-access-token:${REDACTED}`],
  [new RegExp(`(?<![A-Za-z0-9+/])${X_ACCESS_TOKEN_B64_PREFIX}[A-Za-z0-9+/]*={0,2}`, 'gu'), () => REDACTED],
  // token OAuth di Google e campi JSON che portano segreti
  [/(?<![A-Za-z0-9])ya29\.[A-Za-z0-9_-]{20,}/gu, () => REDACTED],
  [/("(?:access_token|refresh_token|id_token|private_key)"\s*:\s*")(?:\\.|[^"\\])+"/giu, (_m, head) => `${head}${REDACTED}"`],
];

/**
 * Oscura le credenziali in `text`. `literals` = valori letterali da cercare (default: ricavati da process.env).
 * Idempotente: filtrare due volte da' lo stesso risultato.
 */
export function redactSecrets(text, { literals } = {}) {
  let out = String(text);
  const values = literals ?? envLiterals();
  for (const literal of values) {
    if (literal && out.includes(literal)) out = out.split(literal).join(REDACTED);
  }
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out;
}

/** Filtro a righe sullo stream: il file non e' mai letto per intero e i byte non toccati restano identici. */
export async function redactStream(readable, writable, options = {}) {
  const literals = (options.literals ?? envLiterals()).map((v) => Buffer.from(v, 'utf8').toString('latin1'));
  readable.setEncoding('latin1');
  let carry = '';
  const write = (chunk) => new Promise((resolve, reject) => {
    if (writable.write(chunk, 'latin1', (error) => (error ? reject(error) : undefined))) resolve();
    else writable.once('drain', resolve);
  });
  for await (const chunk of readable) {
    const text = carry + chunk;
    const cut = text.lastIndexOf('\n');
    if (cut < 0) { carry = text; continue; }
    carry = text.slice(cut + 1);
    await write(redactSecrets(text.slice(0, cut + 1), { literals }));
  }
  if (carry) await write(redactSecrets(carry, { literals }));
}

function listFiles(target) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink()) return [];
  if (stat.isFile()) return [target];
  if (!stat.isDirectory()) return [];
  return fs.readdirSync(target).flatMap((entry) => listFiles(path.join(target, entry)));
}

/** Riscrive `file` sul posto (file temporaneo + rename: mai un file a meta'). Restituisce true se e' cambiato. */
export async function redactFileInPlace(file, options = {}) {
  const temp = `${file}.redact-${process.pid}.tmp`;
  const mode = fs.statSync(file).mode;
  try {
    const output = fs.createWriteStream(temp, { mode });
    const finished = new Promise((resolve, reject) => { output.on('finish', resolve); output.on('error', reject); });
    await redactStream(fs.createReadStream(file), output, options);
    output.end();
    await finished;
    const changed = !fs.readFileSync(file).equals(fs.readFileSync(temp));
    if (changed) fs.renameSync(temp, file);
    return changed;
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

async function main(argv) {
  const inPlaceAt = argv.indexOf('--in-place');
  if (inPlaceAt < 0) {
    if (argv.length > 0) throw new Error(`argomenti non validi: ${argv.join(' ')} (uso: redact-secrets.mjs [--in-place percorso...])`);
    await redactStream(process.stdin, process.stdout);
    return;
  }
  const targets = argv.filter((arg, index) => index !== inPlaceAt);
  if (targets.length === 0) throw new Error('--in-place richiede almeno un percorso');
  let changed = 0;
  const literals = envLiterals();
  for (const target of targets) {
    if (!fs.existsSync(target)) throw new Error(`percorso inesistente: ${target}`);
    for (const file of listFiles(target)) if (await redactFileInPlace(file, { literals })) changed += 1;
  }
  process.stderr.write(`redact-secrets: ${changed} file riscritti\n`);
}

// Guard canonico (tests/entrypoint-guard-identity.test.ts): identita' del modulo via realpath, non suffisso del path.
// Inline e non `isInvokedDirectly` perche' il file viaggia da solo nell'immagine e sulla VM, senza scripts/lib.
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`redact-secrets: ERRORE: ${error.message}\n`);
    process.exit(1);
  });
}
