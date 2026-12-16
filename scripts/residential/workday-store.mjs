#!/usr/bin/env node
/**
 * workday-store.mjs — fetcher residenziale condiviso dai membri `family:"workday"`.
 *
 * Gira sul Mac (IP residenziale: da un IP di GCP il tenant Workday risponde 429 al
 * primo POST) e registra ESATTAMENTE le richieste che il crawler del membro fara' sulla
 * VM: esegue la stessa funzione di crawl del membro (parser o script `update-*-jobs.mjs`,
 * come dichiarata nel registro `scripts/residential/members.json`) con un `fetch` che
 * rispetta il ritmo, registra le risposte 2xx e si ferma alla prima 429/403. Le risposte
 * diventano un page-store (`scripts/lib/residential-page-store.mjs`) che la VM legge
 * PRIMA del cooldown (`scripts/lib/workday-residential-store.mjs`).
 *
 * Perche' si esegue il crawl vero e non un enumeratore: nessun parser Workday legge la
 * slice esistente per saltare dettagli (le richieste dipendono solo dallo stato vivo del
 * tenant), quindi il crawl senza dati e' identico a quello della VM, per costruzione, per
 * tutti e 38 i membri: facet, pagine, dettagli e retry sono quelli del codice vero.
 *
 *   node scripts/residential/workday-store.mjs [--member <m>] [--out <dir>] [--dry-run]
 *        [--max-requests <n>] [--force] [--no-verify]
 *   node scripts/residential/workday-store.mjs --replay <dir> [--member <m>]
 *   node scripts/residential/workday-store.mjs --check-imports
 *
 *   --member <m>      il membro (di norma da RESIDENTIAL_MEMBER, che passa il launcher)
 *   --out <dir>       copia locale (stesso layout di `residential/<m>/`); senza --out una
 *                     cartella temporanea che si cancella a fine run
 *   --dry-run         niente lettura ne' upload su GCS (con --out la copia resta su disco)
 *   --max-requests n  tetto di richieste di rete di questo membro (default dal registro, 600)
 *   --force           ignora `refreshHours` e il piano delle ondate e rifa' il giro anche con uno store fresco
 *   --no-verify       salta la ripetizione senza rete che prova la completezza
 *   --replay <dir>    NESSUNA rete: rilegge lo store in <dir> col client vero e stampa
 *                     hits/misses (la prova che la VM fara' zero richieste)
 *   --check-imports   importa il modulo di crawl di tutti i membri workday (nessuna rete)
 *
 * Codici di uscita (come il launcher li interpreta): 0 ok o saltato perche' fresco;
 * 3 stop per 429/403 (nessun ritentativo); 4 store incompleto, tetto, crawl fallito o
 * launcher troppo vecchio (nessun ritentativo); 5 upload; 1 altro.
 *
 * Chi si registra: solo i membri DOVUTI alla prossima ondata. Il Mac calcola il piano vero della VM
 * (`crawler-wave-plan.mjs`, `planGroup`) all'ora della prossima ondata (da `infra/crawler-runner/vm/schedule.json`, la fonte unica che usa anche
 * `provision.sh`: 21:00Z)
 * sul `crawler-health.json` del checkout, ipotizzando lo store presente (backoff e cooldown 429 non contano
 * per chi ha uno store: ne e' la ragione). Gli altri escono con «non dovuto alla prossima ondata». Poi
 * `refreshHours` resta il tetto di eta': un membro dovuto con uno store completo piu' giovane non si rifa'.
 * `RESIDENTIAL_WAVE_PLAN=0` spegne la selezione (tutti i membri come prima).
 *
 * Uno store `complete:true` richiede: nessuno stop, ogni richiesta con risposta 2xx e,
 * salvo --no-verify, la ripetizione del crawl SENZA rete che trova ogni richiesta nello
 * store. Uno store parziale si carica come `complete:false` (la VM lo usa solo per le hit
 * e non azzera il cooldown), ma mai sopra uno store completo ancora fresco.
 *
 * Env: RESIDENTIAL_MEMBER, RESIDENTIAL_HOST, RESIDENTIAL_ROLE (launcher);
 * RESIDENTIAL_BUDGET_FILE: contatore `{ "limit": n, "used": n }` del giro intero (il launcher
 * lo crea): il membro non supera quanto resta.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { decideWaveDue } from '../lib/workday-wave-store.mjs';
import {
  RESIDENTIAL_BUCKET,
  RESIDENTIAL_DEFAULT_MAX_AGE_MS,
  RESIDENTIAL_PREFIX,
  planResidentialUploads,
  residentialObjectName,
  residentialOrigin,
} from '../lib/residential-snapshot.mjs';
import {
  PAGE_STORE_FORMAT,
  readResidentialPageStore,
  writePageStoreFiles,
} from '../lib/residential-page-store.mjs';
import { createRecordingFetch } from '../lib/residential-recording-fetch.mjs';
import { createWorkdayStoreGate, setWorkdayStoreGate } from '../lib/workday-residential-store.mjs';
import { resetWorkdayImplicitRateLimitStateForTests } from '../lib/ats-clients/workday-client.mjs';
import { DEFAULT_MAX_REQUESTS, DEFAULT_REFRESH_HOURS, loadResidentialMembers } from './members.mjs';

export const MIN_REQUEST_INTERVAL_MS = 1100;
const WORKDAY_HOST_RE = /(?:^|\.)(?:myworkdayjobs|myworkdaysite)\.com$/i;
const here = path.dirname(fileURLToPath(import.meta.url));
const SITE_ROOT = path.resolve(here, '..', '..');

export const EXIT = Object.freeze({ ok: 0, other: 1, challenge: 3, incomplete: 4, upload: 5 });

export function isWorkdayHost(host) {
  return WORKDAY_HOST_RE.test(String(host || ''));
}

/** Le richieste che restano al giro intero (null = nessun contatore). */
export function readBudget(file) {
  if (!file) return null;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Number.isFinite(data?.limit) && Number.isFinite(data?.used)) {
      return { limit: data.limit, used: Math.max(0, data.used), remaining: Math.max(0, data.limit - Math.max(0, data.used)) };
    }
  } catch { /* contatore assente o illeggibile: nessun tetto globale */ }
  return null;
}

export function addToBudget(file, requests) {
  const budget = readBudget(file);
  if (!file || !budget) return;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ limit: budget.limit, used: budget.used + requests })}\n`);
  fs.renameSync(tmp, file);
}

/** Cosa fare di uno store fresco gia' su GCS: salta il giro. */
export function shouldSkipRefresh({ pointer, now = Date.now(), refreshHours = DEFAULT_REFRESH_HOURS }) {
  if (!pointer || pointer.format !== PAGE_STORE_FORMAT || pointer.complete !== true) return { skip: false, reason: 'nessuno store completo' };
  const fetchedMs = Date.parse(pointer.fetchedAt);
  if (!Number.isFinite(fetchedMs)) return { skip: false, reason: 'fetchedAt non valido' };
  const ageH = (now - fetchedMs) / 3_600_000;
  if (ageH < -10 / 60) return { skip: false, reason: 'fetchedAt nel futuro' };
  if (ageH < refreshHours) return { skip: true, reason: `store completo di ${ageH.toFixed(1)} h (host ${pointer.host || '?'}), sotto le ${refreshHours} h` };
  return { skip: false, reason: `store di ${ageH.toFixed(1)} h, oltre le ${refreshHours} h` };
}

/** Un parziale non si carica sopra uno store completo ancora utilizzabile dalla VM. */
export function shouldUploadPartial({ pointer, now = Date.now(), maxAgeMs = RESIDENTIAL_DEFAULT_MAX_AGE_MS, entries }) {
  if (!entries) return { upload: false, reason: 'nessuna risposta registrata' };
  if (pointer?.format === PAGE_STORE_FORMAT && pointer.complete === true) {
    const fetchedMs = Date.parse(pointer.fetchedAt);
    if (Number.isFinite(fetchedMs) && now - fetchedMs <= maxAgeMs) {
      return { upload: false, reason: 'esiste uno store completo ancora valido: non lo sovrascrivo con uno parziale' };
    }
  }
  return { upload: true, reason: 'parziale (complete:false)' };
}

function parseArgs(argv) {
  const options = { out: '', dryRun: false, force: false, verify: true, member: '', maxRequests: 0, replay: '', checkImports: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--force') options.force = true;
    else if (arg === '--no-verify') options.verify = false;
    else if (arg === '--check-imports') options.checkImports = true;
    else if (arg === '--out') options.out = argv[++i] || '';
    else if (arg === '--member') options.member = argv[++i] || '';
    else if (arg === '--replay') options.replay = argv[++i] || '';
    else if (arg === '--max-requests') options.maxRequests = Number(argv[++i]);
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`opzione sconosciuta: ${arg}`);
  }
  if (options.maxRequests && (!Number.isInteger(options.maxRequests) || options.maxRequests < 1)) {
    throw new Error('--max-requests vuole un intero positivo');
  }
  return options;
}

function workdayEntries(root = SITE_ROOT) {
  const file = path.join(root, 'scripts', 'residential', 'members.json');
  return loadResidentialMembers({ file, root }).filter((entry) => entry.family === 'workday');
}

async function importCrawl(entry, root = SITE_ROOT) {
  const mod = await import(pathToFileURL(path.join(root, entry.crawl.module)).href);
  const fn = mod[entry.crawl.export];
  if (typeof fn !== 'function') throw new Error(`${entry.member}: ${entry.crawl.module} non esporta la funzione ${entry.crawl.export}`);
  return fn;
}

function jobsOf(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.jobs)) return result.jobs;
  return [];
}

/**
 * Ripete il crawl con la rete spenta e lo store letto dal client vero.
 * @returns {Promise<{ hits: number, misses: number, networkAttempts: number, jobs: number, error: string | null }>}
 */
export async function replayCrawl({ entry, stageDir, crawl }) {
  const realFetch = globalThis.fetch;
  let networkAttempts = 0;
  globalThis.fetch = async (url) => {
    networkAttempts += 1;
    const error = new Error(`replay: rete spenta, richiesta rifiutata ${String(url?.url ?? url)}`);
    error.code = 'ERR_PUBLIC_FETCH_POLICY';
    throw error;
  };
  const lines = [];
  const gate = createWorkdayStoreGate({
    env: { JOBS_RESIDENTIAL_SNAPSHOT_DIR: stageDir, JOBS_RESIDENTIAL_MEMBER: entry.member },
    loadMembers: () => [{ member: entry.member, family: 'workday' }],
    registerExit: false,
    log: (line) => { lines.push(line); },
  });
  setWorkdayStoreGate(gate);
  resetWorkdayImplicitRateLimitStateForTests();
  let jobs = 0;
  let error = null;
  try {
    jobs = jobsOf(await crawl({ existingJobs: [] })).length;
  } catch (caught) {
    error = caught?.message || String(caught);
  } finally {
    globalThis.fetch = realFetch;
    setWorkdayStoreGate(null);
  }
  return { hits: gate.counters.hits, misses: gate.counters.misses, networkAttempts, jobs, error, lines };
}

/**
 * Il cuore del fetcher, senza GCS ne' variabili d'ambiente: esegue `crawl` col fetch che
 * registra, scrive lo store in `stageDir` e (con `verify`) lo prova con una ripetizione senza rete.
 *
 * @returns {Promise<{ complete: boolean, requests: number, jobs: number, stop: object | null, crawlError: string | null, entries: object[], written: object, recorder: object }>}
 */
export async function recordMember({
  entry,
  crawl,
  stageDir,
  origin = {},
  cap = DEFAULT_MAX_REQUESTS,
  verify = true,
  minIntervalMs = MIN_REQUEST_INTERVAL_MS,
  allowedHost = isWorkdayHost,
  now = Date.now,
  sleep,
  log = () => {},
}) {
  const recorder = createRecordingFetch({ cap, minIntervalMs, allowedHost, now, ...(sleep ? { sleep } : {}), log });
  const realFetch = globalThis.fetch;
  globalThis.fetch = recorder.fetch;
  // Mentre registra il client non deve leggere nessuno store: ogni richiesta e' vera.
  setWorkdayStoreGate(createWorkdayStoreGate({ env: { JOBS_RESIDENTIAL_PAGE_STORE: '0' }, registerExit: false }));
  const startedAt = now();
  const fetchedAt = new Date(startedAt).toISOString().replace(/\.\d{3}Z$/, 'Z');
  let crawlError = null;
  let jobs = 0;
  // `settled` diventa vero solo quando il crawl e' DAVVERO finito (ha restituito o ha lanciato): da quel momento
  // non puo' piu' chiamare `fetch`. Se lo stop vince la corsa il crawl e' ancora in volo e non si puo' cancellare:
  // il registratore resta al posto del `fetch` vero, rifiuta ogni richiesta successiva (errore tipizzato, nessuna
  // rete) e ci resta per tutta la vita del processo del membro.
  let settled = false;
  const running = (async () => crawl({ existingJobs: [] }))().then(
    (result) => { settled = true; return { result }; },
    (error) => { settled = true; return { error }; },
  );
  try {
    const outcome = await Promise.race([
      running,
      recorder.stopped.then(() => ({ stopped: true })),
    ]);
    if (outcome.error) crawlError = outcome.error?.message || String(outcome.error);
    else if (outcome.result !== undefined) jobs = jobsOf(outcome.result).length;
  } finally {
    if (settled) {
      globalThis.fetch = realFetch;
      setWorkdayStoreGate(null);
    } else {
      log('crawl ancora in volo dopo lo stop: il registratore resta al posto di fetch e rifiuta ogni richiesta (nessuna rete)');
    }
  }
  const stop = recorder.stop;
  const entries = recorder.entries;
  log(`crawl: ${recorder.requests} richieste in ${Math.round((now() - startedAt) / 1000)} s, ${entries.length} risposte 2xx registrate, `
    + `stati ${JSON.stringify(recorder.byStatus)}, ${jobs} annunci${stop ? `, STOP ${stop.reason}` : ''}${crawlError ? `, errore: ${crawlError}` : ''}`
    + `${Object.keys(recorder.foreignHosts).length ? `, richieste a host fuori dall'insieme ammesso (rifiutate, store incompleto): ${JSON.stringify(recorder.foreignHosts)}` : ''}`);

  let complete = !stop && !crawlError && entries.length > 0 && recorder.allAttemptedStored && recorder.refused === 0;
  const write = () => writePageStoreFiles({ stageDir, member: entry.member, family: 'workday', fetchedAt, complete, requests: recorder.requests, entries, ...origin });
  let written = write();
  if (complete && verify) {
    const replay = await replayCrawl({ entry, stageDir, crawl });
    log(`verifica senza rete: ${replay.hits} hits, ${replay.misses} misses, ${replay.networkAttempts} richieste tentate, ${replay.jobs} annunci${replay.error ? `, errore: ${replay.error}` : ''}`);
    if (replay.misses !== 0 || replay.networkAttempts !== 0 || replay.error || replay.jobs !== jobs) {
      complete = false;
      written = write();
      log('la ripetizione non ha riprodotto il crawl: store marcato complete:false');
    }
  }
  return { complete, requests: recorder.requests, jobs, stop, crawlError, entries, written, recorder };
}

function gcloud(args, { timeout = 5 * 60_000 } = {}) {
  // stderr catturato (e riemesso): serve a distinguere «oggetto inesistente» da rete, permessi e altro.
  try {
    return execFileSync('gcloud', args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout });
  } catch (error) {
    if (error?.stderr) process.stderr.write(String(error.stderr));
    throw error;
  }
}

/** Il puntatore remoto non si sa leggere: il membro non scrive niente (mai trattato come «assente»). */
export class RemotePointerError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RemotePointerError';
  }
}

const NOT_FOUND_RE = /\b(?:No URLs matched|matched no objects|HTTPError 404|404 (?:Not Found|No such object)|object (?:does not exist|not found)|no such object)\b/i;

/**
 * Il puntatore `latest.json` del membro su GCS.
 * - `null` SOLO per un oggetto davvero inesistente (gcloud lo dice con «No URLs matched» o un 404);
 * - ogni altro errore (rete, permessi, timeout) o un contenuto non JSON / non un oggetto lancia
 *   `RemotePointerError`: scambiarlo per «assente» farebbe sovrascrivere uno store completo fresco
 *   con uno parziale.
 */
export function readRemotePointer(member, bucket, { run = gcloud } = {}) {
  const url = `gs://${bucket}/${residentialObjectName(member, 'latest.json', RESIDENTIAL_PREFIX)}`;
  let raw;
  try {
    raw = run(['storage', 'cat', url], { timeout: 60_000 });
  } catch (error) {
    const detail = `${error?.stderr ?? ''}\n${error?.message ?? ''}`;
    if (NOT_FOUND_RE.test(detail)) return null;
    throw new RemotePointerError(`${member}: puntatore remoto non leggibile (${String(error?.message || error).split('\n')[0]})`);
  }
  let pointer;
  try {
    pointer = JSON.parse(raw);
  } catch (error) {
    throw new RemotePointerError(`${member}: latest.json remoto non e' JSON valido (${error.message})`);
  }
  if (!pointer || typeof pointer !== 'object' || Array.isArray(pointer)) {
    throw new RemotePointerError(`${member}: latest.json remoto non e' un oggetto`);
  }
  return pointer;
}

function envForRecording() {
  // Il Mac manda SOLO le richieste che registra: niente page-store, niente browser di ripiego, niente relay.
  process.env.JOBS_RESIDENTIAL_PAGE_STORE = '0';
  process.env.WORKDAY_BROWSER_FALLBACK = '0';
  delete process.env.JOBS_SOURCE_RELAY_URL;
}

async function main(argv = process.argv.slice(2), deps = {}) {
  const run = deps.gcloud || gcloud;
  const recordMemberImpl = deps.recordMember || recordMember;
  const importCrawlImpl = deps.importCrawl || importCrawl;
  const options = parseArgs(argv);
  if (options.help) {
    console.log('uso: workday-store.mjs [--member m] [--out dir] [--dry-run] [--max-requests n] [--force] [--no-verify] | --replay dir | --check-imports');
    return EXIT.ok;
  }
  if (options.checkImports) {
    let failures = 0;
    for (const entry of workdayEntries()) {
      try {
        await importCrawl(entry);
        console.log(`ok   ${entry.member}  ${entry.crawl.module}#${entry.crawl.export}`);
      } catch (error) {
        failures += 1;
        console.log(`FAIL ${entry.member}  ${error.message}`);
      }
    }
    return failures ? EXIT.other : EXIT.ok;
  }

  const memberName = options.member || process.env.RESIDENTIAL_MEMBER || '';
  if (!memberName) {
    console.error('RESIDENTIAL_MEMBER mancante: il launcher e\' troppo vecchio per le famiglie condivise (aggiorna il checkout root del Mac). Nessuna richiesta fatta.');
    return EXIT.incomplete;
  }
  const entry = workdayEntries().find((candidate) => candidate.member === memberName);
  if (!entry) {
    console.error(`membro "${memberName}" assente dal registro o non workday`);
    return EXIT.other;
  }

  if (options.replay) {
    const crawl = await importCrawl(entry);
    const result = await replayCrawl({ entry, stageDir: path.resolve(options.replay), crawl });
    for (const line of result.lines) console.log(line);
    console.log(`replay ${entry.member}: ${result.hits} hits, ${result.misses} misses, ${result.networkAttempts} richieste di rete tentate, ${result.jobs} annunci${result.error ? `, errore: ${result.error}` : ''}`);
    return result.misses === 0 && result.networkAttempts === 0 && !result.error ? EXIT.ok : EXIT.incomplete;
  }

  if (!options.force && process.env.RESIDENTIAL_WAVE_PLAN !== '0') {
    const wave = await decideWaveDue({ member: entry.member });
    if (!wave.due) {
      console.log(`[${entry.member}] salto: ${wave.reason}`);
      return EXIT.ok;
    }
    console.log(`[${entry.member}] ${wave.reason}`);
  }

  const bucket = process.env.JOBS_RESIDENTIAL_BUCKET || RESIDENTIAL_BUCKET;
  const refreshHours = entry.refreshHours ?? DEFAULT_REFRESH_HOURS;
  const keepStage = Boolean(options.out);
  const stageDir = options.out ? path.resolve(options.out) : fs.mkdtempSync(path.join(os.tmpdir(), `workday-store-${entry.member}-`));
  fs.mkdirSync(stageDir, { recursive: true });
  try {
    const origin = residentialOrigin(); // prima del crawl: un ruolo errato non deve costare richieste
    let pointer = null;
    if (!options.dryRun) {
      pointer = readRemotePointer(entry.member, bucket, { run });
      const verdict = options.force ? { skip: false, reason: '--force' } : shouldSkipRefresh({ pointer, refreshHours });
      if (verdict.skip) {
        console.log(`[${entry.member}] salto: ${verdict.reason}`);
        return EXIT.ok;
      }
      console.log(`[${entry.member}] scarico: ${verdict.reason}`);
    }
    const budgetFile = process.env.RESIDENTIAL_BUDGET_FILE || '';
    const budget = readBudget(budgetFile);
    if (budgetFile && !budget) {
      console.error(`contatore del giro (${budgetFile}) mancante o illeggibile: ${entry.member} non parte`);
      return EXIT.incomplete;
    }
    let cap = options.maxRequests || entry.maxRequests || DEFAULT_MAX_REQUESTS;
    if (budget) {
      if (budget.remaining <= 0) {
        console.error(`tetto globale del giro esaurito (${budget.used}/${budget.limit} richieste): ${entry.member} non parte`);
        return EXIT.incomplete;
      }
      cap = Math.min(cap, budget.remaining);
    }
    const crawl = await importCrawlImpl(entry);
    envForRecording();
    const rec = await recordMemberImpl({
      entry, crawl, stageDir, origin, cap, verify: options.verify, log: (line) => console.log(`[${entry.member}] ${line}`),
    });
    addToBudget(budgetFile, rec.requests);
    const { stop, entries, complete, written, recorder } = rec;
    // Prova di contratto: lo store appena scritto deve passare il lettore della VM.
    const check = await readResidentialPageStore({ member: entry.member, dir: stageDir });
    console.log(`[${entry.member}] store ${written.run}: ${check.entries.size} voci, complete:${check.complete}, host ${origin.host}${origin.role ? ` ruolo ${origin.role}` : ''}, lettore OK`);

    if (!complete) {
      // Un parziale non sovrascrive uno store completo fresco: il puntatore si rilegge subito prima
      // (un altro Mac puo' averne scritto uno completo durante il crawl) e se non si legge non si scrive.
      const latest = options.dryRun ? null : readRemotePointer(entry.member, bucket, { run });
      const decision = options.dryRun ? { upload: false, reason: 'dry-run' } : shouldUploadPartial({ pointer: latest, entries: entries.length, maxAgeMs: RESIDENTIAL_DEFAULT_MAX_AGE_MS });
      console.log(`[${entry.member}] store NON completo: ${decision.upload ? 'carico il parziale' : `non carico (${decision.reason})`}`);
      if (decision.upload) {
        const code = uploadStore({ stageDir, written, member: entry.member, bucket, run });
        if (code !== EXIT.ok) return code;
      }
      if (stop && ['http-429', 'http-403'].includes(stop.reason)) return EXIT.challenge;
      return EXIT.incomplete;
    }
    if (options.dryRun) {
      console.log(`dry-run: nessun upload${keepStage ? ` (copia in ${stageDir})` : ''}`);
      return EXIT.ok;
    }
    return uploadStore({ stageDir, written, member: entry.member, bucket, run });
  } catch (error) {
    if (error instanceof RemotePointerError) {
      console.error(`[${entry.member}] ${error.message}: il membro fallisce senza scrivere latest.json (fail-closed)`);
      return EXIT.other;
    }
    console.error(`errore: ${error?.stack || error}`);
    return EXIT.other;
  } finally {
    if (!keepStage) fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

function uploadStore({ stageDir, written, member, bucket, run = gcloud }) {
  const steps = planResidentialUploads({ stageDir, run: written.run, runFiles: written.runFiles, member, bucket });
  for (let attempt = 1; ; attempt += 1) {
    try {
      for (const step of steps) run(step.args);
      console.log(`[${member}] caricato gs://${bucket}/${residentialObjectName(member, written.run)} e latest.json`);
      return EXIT.ok;
    } catch (error) {
      console.error(`[${member}] upload fallito (tentativo ${attempt}/3): ${error.message}`);
      if (attempt >= 3) return EXIT.upload;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
    }
  }
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().then((code) => {
    process.exitCode = code;
    // Dopo uno stop il crawl del membro puo' restare in volo (richieste rifiutate, attese del
    // parser): non si aspetta, si esce dopo aver svuotato l'output.
    setTimeout(() => process.exit(code), 500);
  });
}

export { main, parseArgs };
