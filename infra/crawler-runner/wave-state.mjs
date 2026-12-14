#!/usr/bin/env node
/**
 * Stato condiviso di un'ondata: un SHA del sito unico per tutti i task.
 *
 * Il codice dei crawler sta nel sito e si clona a runtime; senza un punto di
 * coordinamento, due task che partono a minuti di distanza potrebbero leggere
 * due `origin/main` diversi. `crawler_waves/<execution>` in Firestore fissa lo
 * SHA al primo task che arriva; gli altri lo leggono da li'.
 *
 *   node wave-state.mjs resolve    -> stampa assegnazioni shell per `eval`
 *
 * Il documento e' creato con la precondizione `exists: false` di Firestore: una
 * scrittura atomica, il perdente della corsa rilegge il documento del vincente.
 * Un override `SITE_CODE_COMMIT` vince su origin/main (e' quello dello shadow dal
 * ramo della PR) ma passa comunque dal documento, cosi' tutti i task concordano.
 * Credenziali: metadata server (nessuna chiave); `WAVE_STATE_ACCESS_TOKEN`
 * serve solo ai test e alle prove fuori da Cloud Run.
 */
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const SITE_GIT_URL = 'https://github.com/valerielinc-ops/frontaliere-si-o-no.git';
const METADATA_TOKEN_URL = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
const COMMIT_RE = /^[0-9a-f]{40}$/u;

/**
 * Id numerico dell'ondata = callerRunId = prima parte del token di generazione (`<id>-1`, grammatica
 * `[1-9][0-9]*-[1-9][0-9]*`). Il vecchio valore (secondi di createdAt) coincideva per due esecuzioni
 * create nello stesso secondo: stesso token, quindi stessa generazione per ondate diverse.
 *
 * Codifica INIETTIVA dell'esecuzione, solo cifre (il ledger, il contratto e l'osservatore trattano
 * callerRunId come stringa `[1-9][0-9]*` e non lo convertono mai in numero; la seconda parte, il
 * tentativo, resta 1 e quella si' viene letta con Number()):
 *   - nome `crawler-wave-<5 caratteri [a-z0-9]>` (formato di Cloud Run): secondi epoch della
 *     creazione (10 cifre) + suffisso letto in base 36 e scritto a 8 cifre con zeri a sinistra
 *     (36^5 = 60466176 < 10^8). Sempre 18 cifre; due esecuzioni distinte danno id distinti
 *     perche' o i secondi o il suffisso differiscono. 18 cifre stanno anche nel limite di 20 cifre
 *     dell'identita' di stazione (`check-crawler-generation-token.mjs`).
 *   - qualunque altro nome (prova locale, job con altro nome): `9` + secondi + il nome in byte,
 *     tre cifre per byte. Lunghezza 11 + 3n: mai 18, quindi non collide con la forma sopra; due nomi
 *     diversi danno byte diversi.
 * La stessa esecuzione da' sempre lo stesso valore (il documento lo conserva e tutti i task lo rileggono).
 */
const STANDARD_EXECUTION_RE = /^crawler-wave-([a-z0-9]{5})$/u;

export function waveNumericId(createdAt, execution) {
  const name = String(execution);
  const seconds = String(Math.floor(createdAt.getTime() / 1000));
  const standard = STANDARD_EXECUTION_RE.exec(name);
  if (standard) return `${seconds}${String(parseInt(standard[1], 36)).padStart(8, '0')}`;
  const bytes = [...Buffer.from(name, 'utf8')].map((byte) => String(byte).padStart(3, '0')).join('');
  return `9${seconds}${bytes}`;
}

export function docUrl(projectId, execution) {
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/crawler_waves/${encodeURIComponent(execution)}`;
}

export function parseWaveDoc(doc) {
  const f = doc?.fields ?? {};
  const siteCodeCommit = f.siteCodeCommit?.stringValue;
  const createdAt = f.createdAt?.timestampValue;
  const numericId = f.numericId?.stringValue;
  if (!COMMIT_RE.test(siteCodeCommit ?? '') || !createdAt || !/^[1-9][0-9]*$/u.test(numericId ?? '')) {
    throw new Error('crawler_waves document is malformed');
  }
  return { siteCodeCommit, createdAt, numericId, mode: f.mode?.stringValue ?? null };
}

async function metadataToken(fetchImpl) {
  const response = await fetchImpl(METADATA_TOKEN_URL, { headers: { 'Metadata-Flavor': 'Google' } });
  if (!response.ok) throw new Error(`metadata token HTTP ${response.status}`);
  return (await response.json()).access_token;
}

export function resolveSiteCommit({ override, run = execFileSync } = {}) {
  if (override) {
    if (!COMMIT_RE.test(override)) throw new Error('SITE_CODE_COMMIT must be a full 40-hex SHA');
    return override;
  }
  const out = run('git', ['ls-remote', SITE_GIT_URL, 'refs/heads/main'], { encoding: 'utf8', timeout: 60_000 });
  const sha = String(out).split(/\s+/u)[0];
  if (!COMMIT_RE.test(sha)) throw new Error('git ls-remote did not return the SHA of origin/main');
  return sha;
}

export async function resolveWave({
  projectId = 'frontaliere-ticino',
  execution,
  job = 'crawler-wave',
  mode = 'shadow',
  override = '',
  fetchImpl = fetch,
  token = null,
  now = () => new Date(),
  resolveCommit = resolveSiteCommit,
} = {}) {
  if (!execution) throw new Error('CLOUD_RUN_EXECUTION is required');
  const accessToken = token ?? await metadataToken(fetchImpl);
  const headers = { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' };
  const readExisting = async () => {
    const response = await fetchImpl(docUrl(projectId, execution), { headers });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`crawler_waves read HTTP ${response.status}`);
    return parseWaveDoc(await response.json());
  };
  const existing = await readExisting();
  if (existing) return { ...existing, created: false };

  const createdAt = now();
  const siteCodeCommit = resolveCommit({ override });
  const name = `projects/${projectId}/databases/(default)/documents/crawler_waves/${encodeURIComponent(execution)}`;
  const body = {
    writes: [{
      update: {
        name,
        fields: {
          siteCodeCommit: { stringValue: siteCodeCommit },
          createdAt: { timestampValue: createdAt.toISOString() },
          numericId: { stringValue: waveNumericId(createdAt, execution) },
          mode: { stringValue: mode },
          job: { stringValue: job },
          execution: { stringValue: execution },
          override: { booleanValue: Boolean(override) },
        },
      },
      currentDocument: { exists: false },
    }],
  };
  const response = await fetchImpl(`https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:commit`, {
    method: 'POST', headers, body: JSON.stringify(body),
  });
  if (response.ok) return { ...(await readExisting()), created: true };
  // Lost the race (ALREADY_EXISTS / FAILED_PRECONDITION): the winner's document is the truth.
  if ([400, 409].includes(response.status)) {
    const winner = await readExisting();
    if (winner) return { ...winner, created: false };
  }
  throw new Error(`crawler_waves create HTTP ${response.status}`);
}

export function shellAssignments(wave) {
  return [
    `WAVE_SITE_COMMIT=${wave.siteCodeCommit}`,
    `WAVE_NUMERIC_ID=${wave.numericId}`,
    `WAVE_CREATED_AT=${wave.createdAt}`,
    `WAVE_CREATED_BY_THIS_TASK=${wave.created ? 1 : 0}`,
  ].join('\n');
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  const [command] = process.argv.slice(2);
  if (command !== 'resolve') {
    console.error('usage: wave-state.mjs resolve');
    process.exit(2);
  }
  resolveWave({
    execution: process.env.CLOUD_RUN_EXECUTION,
    job: process.env.CLOUD_RUN_JOB || 'crawler-wave',
    mode: process.env.WAVE_MODE || 'shadow',
    override: process.env.SITE_CODE_COMMIT || '',
    token: process.env.WAVE_STATE_ACCESS_TOKEN || null,
    projectId: process.env.GOOGLE_CLOUD_PROJECT || 'frontaliere-ticino',
  }).then((wave) => {
    process.stdout.write(`${shellAssignments(wave)}\n`);
  }).catch((error) => {
    console.error(`wave-state: ${error.message}`);
    process.exit(1);
  });
}
