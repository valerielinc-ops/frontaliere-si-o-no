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
 *      "sparse": ["/build-plugins/", ...] }]
 *
 * Contratto del fetcher (come alten-snapshot.mjs): `node <fetcher> [--out <dir>] [--dry-run]`,
 * env `RESIDENTIAL_HOST` e `RESIDENTIAL_ROLE` (primary|secondary), carica su
 * `gs://<bucket>/residential/<member>/` con `latest.json` per ultimo, codici di
 * uscita 0 ok / 3 challenge / 4 copia incompleta / 5 upload / 1 altro.
 *
 * CLI (usata dal launcher; stampa errori su stderr ed esce 1 se il registro non e' valido):
 *   node scripts/residential/members.mjs --list     `<member>\t<fetcher>` per riga
 *   node scripts/residential/members.mjs --sparse   unione dei pattern sparse, uno per riga
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';

const MEMBER_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const FETCHER_RE = /^scripts\/residential\/[a-z0-9][a-z0-9-]*\.mjs$/;
// Percorsi pesanti che un membro non puo' mai materializzare nel worktree del runner.
const HEAVY_PREFIXES = ['/public', '/data/jobs', '/packages/articles/content'];

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MEMBERS_FILE = path.join(here, 'members.json');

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
 * @returns {Array<{ member: string, fetcher: string, sparse: string[] }>}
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
    return { member, fetcher, sparse: Array.isArray(sparse) ? sparse : [] };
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

export function unionSparse(members) {
  return [...new Set(members.flatMap((entry) => entry.sparse))];
}

function main(argv) {
  const mode = argv[0];
  if (mode !== '--list' && mode !== '--sparse') {
    console.error('uso: members.mjs --list | --sparse');
    return 64;
  }
  try {
    const members = loadResidentialMembers();
    if (mode === '--list') for (const entry of members) console.log(`${entry.member}\t${entry.fetcher}`);
    else for (const pattern of unionSparse(members)) console.log(pattern);
    return 0;
  } catch (error) {
    console.error(`registro dei membri non valido: ${error.message}`);
    return 1;
  }
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  process.exitCode = main(process.argv.slice(2));
}
