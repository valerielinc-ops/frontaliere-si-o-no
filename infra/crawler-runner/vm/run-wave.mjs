#!/usr/bin/env node
/**
 * Orchestratore dell'ondata crawler sulla VM spot `crawler-vm` (europe-west6).
 *
 * Alternativa a basso costo al Cloud Run Job `crawler-wave`: stessa immagine, stesso
 * `crawler-entry.sh`, stessi gruppi 01..25. Un task Cloud Run = un `docker run` qui; l'entry
 * ricava il gruppo da `CLOUD_RUN_TASK_INDEX` e l'identita' dell'ondata da `CLOUD_RUN_EXECUTION`,
 * quindi emuliamo solo quelle variabili (piu' `CLOUD_RUN_JOB`, che accende il ramo ADC dei
 * moduli di lease e Firestore). Nessun file dell'immagine o dell'entry e' toccato.
 *
 * Gira DENTRO l'immagine crawler (node 22), lanciato da `boot.sh`, con il socket di docker
 * montato: parla con l'Engine API, quindi non serve il CLI. Solo moduli built-in di Node.
 *
 * Il piano dei membri dovuti NON si calcola qui: `crawler-entry.sh` esegue `crawler-wave-plan.mjs`
 * dal clone dello SHA dell'ondata, per gruppo, esattamente come su Cloud Run. Ogni gruppo ha almeno
 * un membro dovuto, quindi l'orchestratore lancia sempre tutti i gruppi configurati.
 *
 * Stato: `gs://<bucket>/vm/waves/<WAVE_ID>.json` (scrittore unico: questo processo) e
 * `vm/current.json` (ultima ondata pianificata). Un gruppo `done` (uscita 0 dell'entry: in modo
 * commit significa consegna, finalizzatore e ledger riusciti) non si rilancia mai nella stessa
 * ondata; un gruppo `running` trovato al boot e' stato interrotto (spot) e si rilancia con lo
 * STESSO WAVE_ID: stesso SHA del sito, stesso token di generazione, lease dello stesso proprietario.
 *
 * Configurazione: `vm/config.json` nel bucket, sovrascrivibile con l'attributo di istanza
 * `wave-overrides` (JSON) per le prove a mano. Senza override vale la pianificazione automatica.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Filtro condiviso delle credenziali (infra/crawler-runner/redact-secrets.mjs). Sulla VM boot.sh lo scarica accanto a
// questo file (vm/redact-secrets.mjs, pubblicato da deploy.sh); nel repo sta una cartella sopra.
const { redactSecrets } = await import('./redact-secrets.mjs').catch(() => import('../redact-secrets.mjs'));

export const GROUP_IDS = Object.freeze(Array.from({ length: 25 }, (_, i) => String(i + 1).padStart(2, '0')));
export const WAVE_ID_RE = /^crawler-wave-[a-z0-9]{5}$/u;
const COMMIT_RE = /^[0-9a-f]{40}$/u;
const IMAGE_RE = /^[a-z0-9.-]+\/[A-Za-z0-9._/-]+@sha256:[0-9a-f]{64}$/u;
const MEMORY_RE = /^[1-9][0-9]*(m|g)$/iu;
const ZONE_RE = /^[a-z]+-[a-z]+\d+-[a-z]$/u;
export const TERMINAL = Object.freeze(['done', 'failed']);
/** Lease di gruppo tenuta da un altro proprietario (p.es. un'esecuzione Cloud Run): l'entry esce 3 prima di crawlare (nel messaggio `$?` dell'acquire varia: 3 occupata, 4 stato sconosciuto, 2 uso errato). */
export const LEASE_BUSY_RE = /gia' protetto da una lease viva/u;

export const DEFAULT_CONFIG = Object.freeze({
  image: '',
  mode: 'shadow',
  groups: GROUP_IDS,
  groupConcurrency: 3,
  memory: '5g',
  groupTimeoutSeconds: 21000,
  maxVmSeconds: 14 * 3600,
  maxAttemptsPerGroup: 2,
  retryFailedGroups: false,
  siteCodeCommit: '',
  reportIssues: true,
  bucket: 'frontaliere-ticino-crawler',
  project: 'frontaliere-ticino',
  // Ore UTC intere, estremi inclusi. Ogni avvio ha quasi un’ora di margine per il boot.
  newWaveWindowsUtc: [{ startHour: 9, endHour: 9 }, { startHour: 21, endHour: 21 }],
  // Un'ondata incompleta si riprende (retry dopo uno spot) solo se piu' giovane di cosi'.
  resumeWithinHours: 8,
  // Dopo un'ondata pianificata nessun'altra parte prima di queste ore (doppio avvio, retry a ondata completa).
  minWaveGapHours: 11,
  // Cartella del disco della VM con il binario di CloakBrowser (214 MB), montata in ogni gruppo: si scarica una volta per
  // versione invece che a ogni container (misurato: da 60 s a 2417 s per lo stesso file, vedi containerSpec).
  cloakBrowserCache: true,
  // Zona della VM (boot.sh la legge dal metadata server e la passa in VM_ZONE).
  zone: 'europe-west6-a',
  // Fuori dalla regione di questo job, i membri respinti dalla rete (crawler-egress-suspects.mjs) si
  // rilanciano li', dalla Svizzera: un lancio per gruppo, --tasks 1. `false` lo spegne.
  egressFallback: { job: 'crawler-wave', region: 'europe-west6' },
  env: { CRAWLER_RUNNER_MAX_PARALLEL_CAP: '4' },
});

// ---------------------------------------------------------------------------
// Funzioni pure (coperte da tests/crawler-vm-run-wave.test.ts)
// ---------------------------------------------------------------------------

export function normalizeGroups(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  const out = [];
  for (const raw of list) {
    const text = String(raw).trim();
    if (!text) continue;
    const id = /^\d{1,2}$/u.test(text) ? text.padStart(2, '0') : text;
    if (!GROUP_IDS.includes(id)) throw new Error(`gruppo non valido: ${JSON.stringify(raw)}`);
    if (!out.includes(id)) out.push(id);
  }
  if (out.length === 0) throw new Error('nessun gruppo configurato');
  return out;
}

/** Fonde default, config.json e override di istanza e valida il risultato. */
export function buildConfig(fileConfig = {}, overrides = {}) {
  const merged = { ...DEFAULT_CONFIG, ...fileConfig, ...overrides };
  merged.env = { ...DEFAULT_CONFIG.env, ...(fileConfig.env ?? {}), ...(overrides.env ?? {}) };
  merged.groups = normalizeGroups(merged.groups);
  if (!IMAGE_RE.test(String(merged.image))) throw new Error('image deve essere un riferimento per digest (…@sha256:<64 hex>)');
  if (!['shadow', 'commit'].includes(merged.mode)) throw new Error(`mode non valido: ${merged.mode}`);
  if (!Number.isInteger(merged.groupConcurrency) || merged.groupConcurrency < 1 || merged.groupConcurrency > 6) throw new Error('groupConcurrency deve essere un intero 1..6');
  if (!ZONE_RE.test(String(merged.zone))) throw new Error(`zone non valida: ${merged.zone}`);
  if (!MEMORY_RE.test(String(merged.memory))) throw new Error(`memory non valida: ${merged.memory}`);
  for (const key of ['groupTimeoutSeconds', 'maxVmSeconds', 'maxAttemptsPerGroup', 'resumeWithinHours', 'minWaveGapHours']) {
    if (!(Number.isFinite(merged[key]) && merged[key] > 0)) throw new Error(`${key} deve essere un numero positivo`);
  }
  if (merged.siteCodeCommit && !COMMIT_RE.test(merged.siteCodeCommit)) throw new Error('siteCodeCommit deve essere uno SHA di 40 hex');
  return merged;
}

export function memoryBytes(value) {
  const match = MEMORY_RE.exec(String(value));
  if (!match) throw new Error(`memory non valida: ${value}`);
  const n = Number.parseInt(value, 10);
  return n * (match[1].toLowerCase() === 'g' ? 1024 ** 3 : 1024 ** 2);
}

/**
 * Identita' dell'ondata nel formato di un'esecuzione Cloud Run (`crawler-wave-<5 base36>`): la
 * codifica del token di generazione (wave-state.mjs) la riconosce e produce un id di 18 cifre.
 * Cinque cifre base 36 = minuti dall'epoca (fino al 2085): univoco per minuto di avvio.
 */
export function waveIdFor(date) {
  const minutes = Math.floor(date.getTime() / 60_000);
  const id = `crawler-wave-${minutes.toString(36).padStart(5, '0')}`;
  if (!WAVE_ID_RE.test(id)) throw new Error(`id ondata fuori formato: ${id}`);
  return id;
}

export function inWindow(date, window) {
  const hour = date.getUTCHours();
  return hour >= window.startHour && hour <= window.endHour;
}

const hoursBetween = (a, b) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 3_600_000;

/**
 * Cosa fare a questo boot. `current` = vm/current.json (ultima ondata pianificata) con il suo stato.
 * @returns {{action:'resume'|'new'|'idle', reason:string, waveId?:string}}
 */
export function decideWave({ now, current = null, currentState = null, overrides = {}, config }) {
  if (overrides.resumeWaveId) {
    if (!WAVE_ID_RE.test(overrides.resumeWaveId)) throw new Error('resumeWaveId non valido');
    return { action: 'resume', reason: 'override-resume', waveId: overrides.resumeWaveId };
  }
  if (overrides.forceNew || overrides.groups || overrides.mode || overrides.siteCodeCommit) {
    return { action: 'new', reason: 'override-manuale', manual: true };
  }
  if (current && currentState && !currentState.complete && hoursBetween(now, currentState.createdAt) < config.resumeWithinHours) {
    return { action: 'resume', reason: 'ondata-incompleta', waveId: current.waveId };
  }
  if (!config.newWaveWindowsUtc.some((window) => inWindow(now, window))) return { action: 'idle', reason: 'fuori-finestra-e-niente-da-riprendere' };
  if (currentState && hoursBetween(now, currentState.createdAt) < config.minWaveGapHours) {
    return { action: 'idle', reason: 'ondata-recente-gia-presente' };
  }
  return { action: 'new', reason: 'finestra-pianificata' };
}

export function newWaveState({ waveId, config, now, manual = false }) {
  return {
    waveId,
    createdAt: now.toISOString(),
    mode: config.mode,
    manual,
    siteCodeCommit: config.siteCodeCommit || null,
    image: config.image,
    groups: Object.fromEntries(config.groups.map((id) => [id, { status: 'pending', attempts: 0 }])),
    complete: false,
  };
}

/**
 * Un gruppo `running` al boot e' stato interrotto dallo spot: si rilancia (entro il tetto dei tentativi).
 * Eccezione (idempotenza): se il disco persistente porta il marker locale di un'uscita 0 di quel gruppo in
 * quest'ondata (`localDone`), la consegna e' gia' avvenuta e solo la scrittura dello stato su GCS e' andata
 * persa: il gruppo e' `done`, non si rilancia e non si consegna due volte.
 */
export function markInterrupted(state, { maxAttempts, localDone = new Set() }) {
  const changed = [];
  for (const [id, group] of Object.entries(state.groups)) {
    if (group.status !== 'running') continue;
    if (localDone.has(id)) {
      group.status = 'done';
      group.recoveredFrom = 'local-marker';
      group.endedAt = group.endedAt ?? new Date().toISOString();
      changed.push(id);
      continue;
    }
    group.status = group.attempts >= maxAttempts ? 'failed' : 'interrupted';
    if (group.status === 'failed') group.failure = 'abandoned-after-interruptions';
    group.interruptedAt = new Date().toISOString();
    changed.push(id);
  }
  return changed;
}

export function isComplete(state) {
  return Object.values(state.groups).every((group) => TERMINAL.includes(group.status));
}

/**
 * Scrittore dello stato dell'ondata. Una transizione e' durevole solo se il PUT su GCS e' riuscito: dopo `attempts`
 * tentativi con backoff esponenziale il fallimento si PROPAGA (`flush()` rifiuta, e resta rifiutato per sempre), cosi'
 * l'orchestratore esce con errore invece di finire e spegnere la VM con lo stato durevole indietro rispetto alla realta'.
 */
export function makeStateWriter({ write, attempts = 6, baseMs = 2000, sleep: wait = sleep, log: note = () => {} }) {
  let chain = Promise.resolve();
  let failure = null;
  const flush = () => {
    if (failure) return Promise.reject(failure);
    const run = chain.then(async () => {
      if (failure) throw failure;
      for (let n = 1; ; n += 1) {
        try { await write(); return; } catch (error) {
          if (n >= attempts) {
            failure = new Error(`stato dell'ondata non durevole dopo ${attempts} tentativi: ${error.message}`);
            throw failure;
          }
          note('stato-put-ritento', { tentativo: n, error: error.message });
          await wait(baseMs * 2 ** (n - 1));
        }
      }
    });
    chain = run.catch(() => {});
    return run;
  };
  return { flush, get failure() { return failure; } };
}

const doneMarker = (stateDir, waveId, group) => path.join(stateDir, 'vm', 'done', `${waveId}-${group}`);
/** Marker sul disco persistente: il gruppo ha finito con uscita 0 (scritto PRIMA del PUT dello stato). */
export function writeLocalDone(stateDir, waveId, group) {
  const file = doneMarker(stateDir, waveId, group);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${new Date().toISOString()}\n`);
}
export function readLocalDone(stateDir, waveId) {
  const found = new Set();
  for (const group of GROUP_IDS) if (fs.existsSync(doneMarker(stateDir, waveId, group))) found.add(group);
  return found;
}

/** Gruppi ancora da lanciare, i piu' lunghi per primi (LPT) usando la durata dell'ultima ondata. */
export function pendingGroups(state, { stats = {}, retryFailed = false } = {}) {
  const wanted = Object.entries(state.groups)
    .filter(([, group]) => group.status === 'pending' || group.status === 'interrupted' || group.status === 'deferred' || (retryFailed && group.status === 'failed' && group.attempts < 2))
    .map(([id]) => id);
  return wanted.sort((a, b) => (stats[b]?.seconds ?? 0) - (stats[a]?.seconds ?? 0) || a.localeCompare(b));
}

/** Uscite per cui l'issue di gruppo NON la apre gia' il launcher dentro il container. */
export const ORCHESTRATOR_REPORTED_EXITS = Object.freeze([1, 2, 3, 4, 125, 126, 127, 134, 137, 139, 143]);

export function classifyExit({ exitCode, oomKilled = false, timedOut = false, logText = '' }) {
  if (timedOut) return { status: 'failed', code: 'vm-timeout', report: true, summary: `task fermato dopo il timeout del gruppo (exit ${exitCode})` };
  if (oomKilled || exitCode === 137) return { status: 'failed', code: 'vm-oom', report: true, summary: `container ucciso per memoria (exit ${exitCode}, OOMKilled=${oomKilled}): nessun processo ha potuto segnalare il guasto` };
  // Lease occupata: nessun crawl e nessun guasto. Il gruppo resta non terminale (`deferred`): l'ondata risulta incompleta e
  // lo riprende il retry (`resumeWaveId` per un'ondata manuale), non e' un `failed` ne' una issue.
  if (exitCode === 3 && LEASE_BUSY_RE.test(logText)) {
    return { status: 'deferred', code: 'lease-busy', report: false, summary: 'lease del gruppo tenuta da un altro proprietario: rinviato al retry' };
  }
  if (exitCode === 0) return { status: 'done', code: 'ok', report: false, summary: 'ok' };
  if (ORCHESTRATOR_REPORTED_EXITS.includes(exitCode)) {
    return { status: 'failed', code: 'vm-task-exit', report: true, summary: `l'entry e' uscita con ${exitCode} prima o fuori dal launcher (clone, lease, chiusura o crash di processo)` };
  }
  return { status: 'failed', code: 'launcher-exit', report: false, summary: `exit ${exitCode}: gia' segnalato dal launcher del gruppo` };
}

/** Misure che l'entry stampa a fine task (`MISURE ...` e `MISURE-CHECKOUT ...`). */
export function parseMeasures(logText) {
  const out = {};
  const run = /MISURE gruppo=\d+ durata=(\d+)s uscita=(\d+) maxrss_kb\([^)]*\)=(\S+) cgroup_peak_bytes=(\S+)/u.exec(logText);
  if (run) {
    out.entrySeconds = Number(run[1]);
    out.entryExit = Number(run[2]);
    out.maxRssKb = /^\d+$/u.test(run[3]) ? Number(run[3]) : null;
    out.cgroupPeakBytes = /^\d+$/u.test(run[4]) ? Number(run[4]) : null;
  }
  const checkout = /MISURE-CHECKOUT gruppo=\d+ durata_clone_s=(\d+)[^\n]*?picco_memoria_checkout_mib=(\S+)/u.exec(logText);
  if (checkout) {
    out.cloneSeconds = Number(checkout[1]);
    out.checkoutPeakMib = /^\d+$/u.test(checkout[2]) ? Number(checkout[2]) : null;
  }
  const members = /membri dovuti: (\d+) su (\d+)/u.exec(logText);
  if (members) out.membersDue = `${members[1]}/${members[2]}`;
  const tooMany = /429 nei log dei membri: (\d+)/u.exec(logText);
  if (tooMany) out.http429 = Number(tooMany[1]);
  const suspects = /^EGRESS_SOSPETTI gruppo=\d{2} membri=([a-z0-9-]+:\d+:(?:rete|calo)(?:,[a-z0-9-]+:\d+:(?:rete|calo))*)$/mu.exec(logText);
  if (suspects) {
    out.egressSuspects = suspects[1].split(',').map((part) => {
      const [slug, count, trigger] = part.split(':');
      return { slug, count: Number(count), refused: trigger === 'rete' };
    });
  }
  return out;
}

/** Il ripiego serve solo quando la VM sta fuori dalla regione del job svizzero. */
export function egressFallbackActive(config) {
  return Boolean(config.egressFallback) && !config.zone.startsWith(`${config.egressFallback.region}-`);
}

/** Variabili che `crawler-entry.sh` si aspetta da Cloud Run, per il gruppo `group` dell'ondata. */
export function taskEnv({ group, waveId, config }) {
  const env = {
    ...config.env,
    CLOUD_RUN_JOB: 'crawler-wave',
    CLOUD_RUN_EXECUTION: waveId,
    CLOUD_RUN_TASK_INDEX: '0',
    CLOUD_RUN_TASK_COUNT: '1',
    GROUP_OVERRIDE: group,
    WAVE_MODE: config.mode,
    GOOGLE_CLOUD_PROJECT: config.project,
    CRAWLER_BUCKET: config.bucket,
    // Le issue aperte dal launcher (crawler-wave-report.mjs, github-issue-creator.mjs) linkano la VM e i log dell'ondata, non la console Cloud Run.
    CRAWLER_WAVE_RUNTIME: 'vm',
    PROSPECTIVE_THROTTLE_DIR: '/prospective-throttle',
    CRAWLER_VM_INSTANCE: 'crawler-vm',
    CRAWLER_VM_ZONE: config.zone,
  };
  if (egressFallbackActive(config)) env.CRAWLER_EGRESS_FALLBACK = '1';
  if (config.siteCodeCommit) env.SITE_CODE_COMMIT = config.siteCodeCommit;
  return Object.entries(env).map(([key, value]) => `${key}=${value}`);
}

/** Corpo di `POST /containers/create` per un gruppo. `Binds` usa il percorso dell'HOST. */
export function containerSpec({ group, waveId, config, hostWorkDir, hostCloakCache = '' }) {
  const limit = memoryBytes(config.memory);
  const throttleDir = path.posix.join(path.posix.dirname(hostWorkDir), '.prospective-throttle');
  const binds = [`${hostWorkDir}:/work`, `${throttleDir}:/prospective-throttle`];
  // CloakBrowser scarica il suo Chromium (214 MB, da cloakbrowser.dev) al primo uso in un container senza cache: un
  // container per gruppo, quindi a ogni ondata. Misurato sul membro locarno-film-festival, 15 s di crawl: 85 s (16-12
  // 21:00Z), 777 s (hu2ba) e 2417 s (hu3f0) per lo stesso file; il resto del tempo e' tutto download. La cartella sta sul
  // disco di docker (eseguibile, a differenza di /mnt/stateful_partition) e sopravvive allo spegnimento della VM; le
  // installazioni concorrenti di CloakBrowser estraggono in una cartella privata e la rinominano, quindi piu' gruppi
  // possono condividerla. Contiene binario, marker di versione e la cache di validazione (solo l'hash della chiave).
  if (hostCloakCache && config.cloakBrowserCache !== false) binds.push(`${hostCloakCache}:/root/.cloakbrowser`);
  return {
    Image: config.image,
    Env: taskEnv({ group, waveId, config }),
    Labels: { 'crawler-vm': '1', 'crawler-wave': waveId, 'crawler-group': group },
    HostConfig: {
      Binds: binds,
      Memory: limit,
      MemorySwap: limit, // niente swap: un OOM deve essere un OOM, come su Cloud Run
      Init: true,
      PidsLimit: 4096,
    },
  };
}

// ---------------------------------------------------------------------------
// I/O: metadata, GCS, Firestore, Engine API di docker
// ---------------------------------------------------------------------------

const log = (event, fields = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), event, ...fields }));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const METADATA = 'http://metadata.google.internal/computeMetadata/v1';

let tokenCache = { value: '', expiresAt: 0 };
export async function metadataToken(fetchImpl = fetch) {
  if (tokenCache.value && Date.now() < tokenCache.expiresAt - 60_000) return tokenCache.value;
  const response = await fetchImpl(`${METADATA}/instance/service-accounts/default/token`, { headers: { 'Metadata-Flavor': 'Google' } });
  if (!response.ok) throw new Error(`metadata token HTTP ${response.status}`);
  const body = await response.json();
  tokenCache = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
  return tokenCache.value;
}

/**
 * Rilancia dal job Cloud Run svizzero i soli membri indicati di un gruppo (`--tasks 1`). Non aspetta la
 * fine: l'esecuzione ha lease, commit, ledger e segnalazioni proprie, come ogni lancio mirato.
 */
export async function runSwissFallback({ group, members, config, siteCommit, fetchImpl = fetch, token = () => metadataToken(fetchImpl) }) {
  const { job, region } = config.egressFallback;
  // Lo stesso codice del sito dell'ondata, non l'ultimo main: i due lati scrivono gli stessi dati.
  if (!COMMIT_RE.test(String(siteCommit))) throw new Error('commit del sito dell’ondata sconosciuto: nessun lancio');
  const slugs = members.map((member) => member.slug);
  const env = {
    ...config.env, WAVE_MODE: 'commit', GROUP_OVERRIDE: group, CRAWLER_RUNNER_ONLY_MEMBERS: slugs.join(','), SITE_CODE_COMMIT: siteCommit,
    // Il lancio svizzero confronta quanto legge con quanto ha letto Milano e scrive l'eventuale sosta.
    CRAWLER_EGRESS_MILAN_COUNTS: members.map((member) => `${member.slug}:${member.count}`).join(','),
    CRAWLER_BUCKET: config.bucket,
  };
  const response = await fetchImpl(`https://run.googleapis.com/v2/projects/${config.project}/locations/${region}/jobs/${job}:run`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ overrides: { taskCount: 1, containerOverrides: [{ env: Object.entries(env).map(([name, value]) => ({ name, value: String(value) })) }] } }),
  });
  if (!response.ok) throw new Error(`jobs.run ${job} HTTP ${response.status}`);
  const operation = await response.json();
  return { launched: true, members: slugs, execution: String(operation?.metadata?.name ?? '').split('/').pop() };
}

/**
 * Toglie dal rilancio i membri in sosta (stato scritto da `crawler-egress-suspects.mjs`): `until` ferma il solo
 * calo del conteggio, `blockedUntil` anche il rifiuto di rete, perche' la Svizzera non e' servita per due lanci di
 * fila. Uno stato illeggibile non ferma il rilancio.
 */
export async function splitByCooldown(suspects, { gcs, now }) {
  const due = [];
  const cooling = [];
  for (const suspect of suspects) {
    const state = await gcs.getJson(`vm/egress/${suspect.slug}.json`).catch(() => null);
    const paused = [state?.blockedUntil, suspect.refused ? null : state?.until].some((until) => Date.parse(until ?? '') > now.getTime());
    if (paused) cooling.push(suspect.slug);
    else due.push(suspect);
  }
  return { due, cooling };
}

async function metadataAttribute(name, fetchImpl = fetch) {
  const response = await fetchImpl(`${METADATA}/instance/attributes/${name}`, { headers: { 'Metadata-Flavor': 'Google' } });
  if (response.status === 404) return '';
  if (!response.ok) throw new Error(`metadata attribute ${name} HTTP ${response.status}`);
  return (await response.text()).trim();
}

export function makeGcs({ bucket, fetchImpl = fetch }) {
  const auth = async () => ({ Authorization: `Bearer ${await metadataToken(fetchImpl)}` });
  return {
    async getJson(object) {
      const response = await fetchImpl(`https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(object)}?alt=media`, { headers: await auth() });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`GCS get ${object} HTTP ${response.status}`);
      return response.json();
    },
    async put(object, body, contentType = 'application/json', { attempts = 4 } = {}) {
      const payload = typeof body === 'string' ? body : JSON.stringify(body, null, 2);
      for (let attempt = 1; ; attempt += 1) {
        try {
          const response = await fetchImpl(`https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(object)}`, {
            method: 'POST', headers: { ...(await auth()), 'Content-Type': contentType }, body: payload,
          });
          if (response.ok) return;
          throw new Error(`GCS put ${object} HTTP ${response.status}`);
        } catch (error) {
          if (attempt >= attempts) throw error;
          await sleep(attempt * 2000);
        }
      }
    },
  };
}

/** SHA e id numerico scritti dal primo task in `crawler_waves/<WAVE_ID>` (sola lettura). */
export async function readWaveDoc({ project, waveId, fetchImpl = fetch }) {
  try {
    const response = await fetchImpl(`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/crawler_waves/${encodeURIComponent(waveId)}`, {
      headers: { Authorization: `Bearer ${await metadataToken(fetchImpl)}` },
    });
    if (!response.ok) return null;
    const fields = (await response.json()).fields ?? {};
    return { siteCodeCommit: fields.siteCodeCommit?.stringValue ?? null, numericId: fields.numericId?.stringValue ?? null };
  } catch {
    return null;
  }
}

/** Client minimo dell'Engine API di docker sul socket unix. */
export function makeDocker(socketPath = '/var/run/docker.sock') {
  const request = (method, apiPath, body, { raw = false } = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ socketPath, path: apiPath, method, headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {} }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        if (res.statusCode >= 400) return reject(new Error(`docker ${method} ${apiPath.split('?')[0]} HTTP ${res.statusCode}: ${buffer.toString('utf8').slice(0, 300)}`));
        if (raw) return resolve(buffer);
        const text = buffer.toString('utf8');
        resolve(text ? JSON.parse(text) : null);
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
  return {
    create: (name, spec) => request('POST', `/containers/create?name=${encodeURIComponent(name)}`, spec),
    start: (id) => request('POST', `/containers/${id}/start`),
    wait: (id) => request('POST', `/containers/${id}/wait`),
    stop: (id, seconds = 90) => request('POST', `/containers/${id}/stop?t=${seconds}`),
    inspect: (id) => request('GET', `/containers/${id}/json`),
    remove: (id) => request('DELETE', `/containers/${id}?force=1`),
    async logs(id, tail = 4000) {
      // Ogni log del container passa dal filtro delle credenziali PRIMA di essere classificato o caricato nel bucket.
      return redactSecrets(demuxDockerLogs(await request('GET', `/containers/${id}/logs?stdout=1&stderr=1&tail=${tail}`, undefined, { raw: true })));
    },
  };
}

/** Il flusso dei log di un container senza TTY e' multiplexato: 8 byte di intestazione per frame. */
export function demuxDockerLogs(buffer) {
  const parts = [];
  let offset = 0;
  while (offset + 8 <= buffer.length) {
    const size = buffer.readUInt32BE(offset + 4);
    parts.push(buffer.subarray(offset + 8, offset + 8 + size).toString('utf8'));
    offset += 8 + size;
  }
  return parts.join('');
}

// ---------------------------------------------------------------------------
// Esecuzione
// ---------------------------------------------------------------------------

async function runGroup({ group, waveId, config, docker, hostWork, hostCloakCache, localWork, onStarted, onHeartbeat }) {
  const hostWorkDir = path.posix.join(hostWork, group);
  const localWorkDir = path.join(localWork, group);
  fs.rmSync(localWorkDir, { recursive: true, force: true });
  fs.mkdirSync(localWorkDir, { recursive: true });
  const name = `crawler-${waveId}-${group}`;
  await docker.remove(name).catch(() => {});
  const created = await docker.create(name, containerSpec({ group, waveId, config, hostWorkDir, hostCloakCache }));
  const startedAt = Date.now();
  await docker.start(created.Id);
  onStarted?.(created.Id);
  // Il launcher scrive i log dei membri su file: ogni 10 minuti si salva la coda dei log del container
  // (`logs/NN.live.log`) per capire dove sta un gruppo lento senza accesso alla VM.
  const heartbeat = setInterval(() => {
    docker.logs(created.Id, 200).then((text) => onHeartbeat?.(text)).catch(() => {});
  }, 600_000);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    log('group-timeout', { group, seconds: config.groupTimeoutSeconds });
    docker.stop(created.Id, 90).catch((error) => log('group-stop-failed', { group, error: error.message }));
  }, config.groupTimeoutSeconds * 1000);
  try {
    const { StatusCode: exitCode } = await docker.wait(created.Id);
    const inspected = await docker.inspect(created.Id).catch(() => null);
    const logText = await docker.logs(created.Id).catch(() => '');
    return {
      containerId: created.Id,
      exitCode,
      oomKilled: Boolean(inspected?.State?.OOMKilled),
      timedOut,
      seconds: Math.round((Date.now() - startedAt) / 1000),
      logText,
    };
  } finally {
    clearTimeout(timer);
    clearInterval(heartbeat);
    await docker.remove(created.Id).catch(() => {});
    fs.rmSync(localWorkDir, { recursive: true, force: true });
  }
}

/** Apre la issue di gruppo con lo stesso titolo, label e gate di `crawler-wave-report.mjs` (container dedicato). */
async function reportFault({ group, waveId, config, docker, hostState, result, classification, siteCommit }) {
  if (!config.reportIssues || config.mode !== 'commit') return { reported: false, reason: config.mode !== 'commit' ? 'shadow-mode' : 'disabled' };
  if (!siteCommit) return { reported: false, reason: 'sha-sconosciuto' };
  const name = `crawler-report-${waveId}-${group}`;
  await docker.remove(name).catch(() => {});
  const spec = {
    Image: config.image,
    Entrypoint: ['bash', '/state/vm/report-fault.sh'],
    Env: [
      `GROUP=${group}`, `WAVE_ID=${waveId}`, `WAVE_SITE_COMMIT=${siteCommit}`, `WAVE_MODE=${config.mode}`,
      `FAULT_CODE=${classification.code}`, `FAULT_SUMMARY=${classification.summary}`, `FAULT_EXIT=${result.exitCode}`,
      `GOOGLE_CLOUD_PROJECT=${config.project}`, 'CLOUD_RUN_JOB=crawler-wave', `CLOUD_RUN_EXECUTION=${waveId}`,
      `CLOUD_RUN_TASK_INDEX=${Number(group) - 1}`,
    ],
    Labels: { 'crawler-vm': '1', 'crawler-report': '1' },
    HostConfig: { Binds: [`${hostState}:/state:ro`], Memory: memoryBytes('2g'), MemorySwap: memoryBytes('2g'), Init: true },
  };
  const created = await docker.create(name, spec);
  try {
    await docker.start(created.Id);
    const { StatusCode } = await docker.wait(created.Id);
    const output = await docker.logs(created.Id, 40).catch(() => '');
    log('report-fault', { group, code: classification.code, exit: StatusCode, tail: output.split('\n').slice(-6).join(' | ').slice(0, 600) });
    return { reported: StatusCode === 0, reason: `report-exit-${StatusCode}` };
  } finally {
    await docker.remove(created.Id).catch(() => {});
  }
}

/** `20261216T010008Z`: nome ordinabile dell'oggetto di un boot. */
export function bootStamp(date) {
  return date.toISOString().replace(/\.\d{3}Z$/u, 'Z').replace(/[-:]/gu, '');
}

/**
 * Traccia su GCS di OGNI boot (`vm/boots/<YYYYMMDDTHHMMSSZ>.json`), anche quando la decisione e' `idle`: i log di stdout
 * non bastano (il logging agent di COS non fa in tempo a spedire un boot di 15 s). Best-effort: un errore o un PUT appeso
 * non cambia mai l'esito del boot (ogni scrittura ha un tetto di tempo). Niente segreti: solo i NOMI degli override.
 * Un record senza `endedAt` = boot morto (spot rimosso, SIGKILL) dopo la decisione.
 */
export function makeBootRecorder({ gcs, now, note = () => {}, timeoutMs = 20000, startedMs = Date.now() }) {
  const object = `vm/boots/${bootStamp(now)}.json`;
  let doc = null;
  let chain = Promise.resolve();
  const put = () => {
    const body = JSON.parse(JSON.stringify(doc));
    chain = chain.then(async () => {
      let timer;
      try {
        await Promise.race([
          Promise.resolve().then(() => gcs.put(object, body, 'application/json', { attempts: 2 })),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timeout ${timeoutMs} ms`)), timeoutMs); }),
        ]);
      } catch (error) {
        note('boot-record-non-scritto', { object, error: error?.message ?? String(error) });
      } finally {
        clearTimeout(timer);
      }
    });
    return chain;
  };
  return {
    object,
    get doc() { return doc; },
    /** Prima scrittura, subito dopo `decideWave`. */
    open({ decision, config, manual, overrides, registerCurrentIgnoredReason }) {
      doc = {
        t: now.toISOString(),
        action: decision.action,
        reason: decision.reason,
        waveId: decision.waveId ?? null,
        mode: config.mode,
        manual,
        overrides: Object.keys(overrides ?? {}),
        image: config.image || null,
        ...(registerCurrentIgnoredReason && { registerCurrentIgnoredReason }),
      };
      return put();
    },
    /** Aggiorna il record in memoria (waveId di una nuova ondata, riepilogo gruppi) senza scrivere. */
    set(patch) { if (doc) Object.assign(doc, patch); },
    /** Scrittura finale. Se `open` non e' mai avvenuto (morto prima della decisione) lascia comunque un record minimo. */
    close({ exitCode, error = null, signal = null }) {
      doc ??= { t: now.toISOString(), action: null, reason: 'prima-della-decisione', waveId: null };
      Object.assign(doc, { endedAt: new Date().toISOString(), seconds: Math.round((Date.now() - startedMs) / 1000), exitCode });
      if (error) doc.error = String(error).slice(0, 300);
      if (signal) doc.signal = signal;
      return put();
    },
  };
}

const summarizeGroups = (state) => Object.fromEntries(Object.entries(state?.groups ?? {}).map(([id, g]) => [id, g.status]));

export async function main({ env = process.env, deps = {} } = {}) {
  const startedMs = Date.now();
  const bucket = env.CRAWLER_BUCKET || DEFAULT_CONFIG.bucket;
  const gcs = deps.gcs ?? makeGcs({ bucket });
  const now = deps.now ?? new Date();
  const recorder = makeBootRecorder({ gcs, now, note: log, timeoutMs: deps.bootRecordTimeoutMs ?? 20000, startedMs });
  try {
    const code = await runBoot({ env, deps: { ...deps, gcs, now }, recorder, startedMs });
    await recorder.close({ exitCode: code });
    return code;
  } catch (error) {
    await recorder.close({ exitCode: 1, error: error?.message ?? String(error) });
    throw error;
  }
}

async function runBoot({ env, deps, recorder, startedMs }) {
  const stateDir = env.STATE_DIR || '/state';
  const hostState = env.HOST_STATE || stateDir;
  // /mnt/stateful_partition e' noexec su COS: i task lavorano in una cartella eseguibile del disco di docker.
  const hostWork = env.HOST_WORK || path.posix.join(hostState, 'work');
  // Accanto alla cartella di lavoro (che boot.sh svuota a ogni avvio) ma fuori da essa: sopravvive fra le ondate.
  const hostCloakCache = env.HOST_CLOAK_CACHE ?? path.posix.join(path.posix.dirname(hostWork), 'cloakbrowser-cache');
  const localWork = env.WORK_ROOT || path.join(stateDir, 'work');
  const gcs = deps.gcs;
  const docker = deps.docker ?? makeDocker();
  const now = deps.now;

  const fileConfig = deps.fileConfig ?? JSON.parse(fs.readFileSync(path.join(stateDir, 'vm', 'config.json'), 'utf8'));
  const overridesText = deps.overridesText ?? await metadataAttribute('wave-overrides').catch(() => '');
  const overrides = overridesText ? JSON.parse(overridesText) : {};
  const config = buildConfig(fileConfig, { ...(env.VM_ZONE ? { zone: env.VM_ZONE } : {}), ...overrides });
  const manual = Boolean(overridesText);

  const current = await gcs.getJson('vm/current.json');
  const currentState = current ? await gcs.getJson(`vm/waves/${current.waveId}.json`) : null;
  const decision = decideWave({ now, current, currentState, overrides, config });
  log('decisione', { ...decision, mode: config.mode, manual, groups: config.groups.length, concurrency: config.groupConcurrency });
  let registerCurrentIgnoredReason;
  if (decision.action === 'new' && overrides.registerCurrent === true) {
    const { groups = DEFAULT_CONFIG.groups, mode = DEFAULT_CONFIG.mode } = fileConfig;
    if (config.mode !== mode) {
      registerCurrentIgnoredReason = 'modo-diverso';
    } else if (normalizeGroups(groups).some((group) => !config.groups.includes(group))) {
      registerCurrentIgnoredReason = 'gruppi-incompleti';
    } else if (!config.newWaveWindowsUtc.some((window) => inWindow(now, window))) {
      registerCurrentIgnoredReason = 'fuori-finestra';
    }
    if (registerCurrentIgnoredReason) log('registerCurrent-ignorato', { reason: registerCurrentIgnoredReason });
  }
  await recorder.open({ decision, config, manual, overrides, registerCurrentIgnoredReason });
  if (decision.action === 'idle') return 0;

  let waveId = decision.waveId;
  let state;
  if (decision.action === 'resume') {
    state = await gcs.getJson(`vm/waves/${waveId}.json`);
    if (!state) throw new Error(`stato dell'ondata ${waveId} assente`);
    if (state.complete) { log('ondata-gia-completa', { waveId }); return 0; }
    const changed = markInterrupted(state, { maxAttempts: config.maxAttemptsPerGroup, localDone: readLocalDone(stateDir, waveId) });
    log('ripresa', { waveId, interrotti: changed });
  } else {
    waveId = waveIdFor(now);
    recorder.set({ waveId });
    state = newWaveState({ waveId, config, now, manual: decision.manual === true || manual });
    // Solo una manuale completa puo' spostare la pianificazione con registerCurrent.
    if (!state.manual || (overrides.registerCurrent === true && !registerCurrentIgnoredReason)) {
      await gcs.put('vm/current.json', { waveId, createdAt: state.createdAt });
    }
  }
  // In ripresa vale la configurazione dell'ondata: modo e immagine non cambiano a meta'.
  const effective = { ...config, mode: state.mode, image: state.image || config.image, siteCodeCommit: state.siteCodeCommit || config.siteCodeCommit };
  const stats = (await gcs.getJson('vm/stats.json')) ?? {};
  const writer = makeStateWriter({
    write: () => gcs.put(`vm/waves/${waveId}.json`, state, 'application/json', { attempts: 1 }),
    sleep: deps.sleep ?? sleep,
    baseMs: deps.backoffMs ?? 2000,
    log,
  });
  const flush = writer.flush;
  await flush();

  let terminating = false;
  const onSignal = (signal) => {
    if (terminating) return;
    terminating = true;
    log('segnale', { signal });
    // I gruppi `running` restano tali: il prossimo boot li marca `interrotti` e li rilancia con lo stesso WAVE_ID.
    recorder.set({ groups: summarizeGroups(state) });
    flush().catch(() => {}).then(() => recorder.close({ exitCode: 143, signal })).finally(() => process.exit(143));
  };
  if (!deps.noSignals) {
    process.on('SIGTERM', () => onSignal('SIGTERM'));
    process.on('SIGINT', () => onSignal('SIGINT'));
  }

  const queue = pendingGroups(state, { stats, retryFailed: config.retryFailedGroups });
  log('piano', { waveId, mode: effective.mode, gruppi: queue });
  const deadline = startedMs + config.maxVmSeconds * 1000;
  let siteCommit = state.siteCodeCommit;

  const worker = async () => {
    while (queue.length > 0 && !terminating) {
      if (Date.now() + 600_000 > deadline) { log('tetto-vm', { restano: queue.length }); return; }
      const group = queue.shift();
      const entry = state.groups[group];
      entry.status = 'running';
      entry.attempts += 1;
      entry.startedAt = new Date().toISOString();
      delete entry.failure;
      delete entry.egressSuspects;
      await flush();
      log('gruppo-start', { group, attempt: entry.attempts });
      let result;
      try {
        result = await runGroup({
          group, waveId, config: effective, docker, hostWork, hostCloakCache, localWork,
          onHeartbeat: (text) => gcs.put(`vm/waves/${waveId}/logs/${group}.live.log`, text, 'text/plain').catch(() => {}),
        });
      } catch (error) {
        entry.status = 'failed';
        entry.failure = `orchestratore: ${error.message}`;
        entry.endedAt = new Date().toISOString();
        log('gruppo-errore', { group, error: error.message });
        await flush();
        continue;
      }
      const classification = classifyExit(result);
      // Prima di ogni PUT: se lo stato su GCS non si scrive, il prossimo boot vede comunque che il gruppo ha consegnato.
      if (classification.status === 'done') writeLocalDone(stateDir, waveId, group);
      const measures = parseMeasures(result.logText);
      Object.assign(entry, {
        status: classification.status, exit: result.exitCode, oomKilled: result.oomKilled, timedOut: result.timedOut,
        seconds: result.seconds, endedAt: new Date().toISOString(), code: classification.code, ...measures,
      });
      if (classification.status === 'failed') entry.failure = classification.summary;
      await gcs.put(`vm/waves/${waveId}/logs/${group}.log`, result.logText, 'text/plain').catch((error) => log('log-non-caricato', { group, error: error.message }));
      if (!siteCommit) {
        siteCommit = (await (deps.readWaveDoc ?? readWaveDoc)({ project: config.project, waveId }))?.siteCodeCommit ?? null;
        if (siteCommit) state.siteCodeCommit = siteCommit;
      }
      // Un solo lancio per gruppo e per ondata; in shadow e su una lease occupata non parte niente.
      if (egressFallbackActive(effective) && effective.mode === 'commit' && classification.status !== 'deferred'
        && entry.egressSuspects?.length && !entry.egressFallback?.launched) {
        const { due, cooling } = await splitByCooldown(entry.egressSuspects, { gcs, now: deps.now ?? new Date() });
        entry.egressFallback = due.length
          ? await (deps.runSwissFallback ?? runSwissFallback)({ group, members: due, config: effective, siteCommit })
            .catch((error) => ({ launched: false, members: due.map((member) => member.slug), error: error.message }))
          : { launched: false, members: [] };
        if (cooling.length) entry.egressFallback.cooling = cooling;
        log('ripiego-svizzero', { group, ...entry.egressFallback });
      }
      if (classification.report) {
        entry.report = await reportFault({ group, waveId, config: effective, docker, hostState, result, classification, siteCommit })
          .catch((error) => ({ reported: false, reason: `errore: ${error.message}` }));
      }
      if (classification.status === 'done' || (result.seconds > 0 && classification.status !== 'deferred')) stats[group] = { seconds: result.seconds, at: entry.endedAt };
      log('gruppo-fine', { group, status: entry.status, exit: result.exitCode, seconds: result.seconds, ...measures });
      await flush();
    }
  };
  await Promise.all(Array.from({ length: Math.min(config.groupConcurrency, queue.length) }, worker));

  state.complete = isComplete(state);
  if (state.complete) state.completedAt = new Date().toISOString();
  state.vmSeconds = (state.vmSeconds ?? 0) + Math.round((Date.now() - startedMs) / 1000);
  await flush(); // rifiuta se lo stato finale non e' durevole: niente 'fine', niente uscita 0
  await gcs.put('vm/stats.json', stats).catch(() => {});
  const summary = Object.fromEntries(Object.entries(state.groups).map(([id, g]) => [id, g.status]));
  recorder.set({ complete: state.complete, groups: summary, vmSecondsQuestoBoot: Math.round((Date.now() - startedMs) / 1000) });
  log('fine', { waveId, complete: state.complete, vmSecondsQuestoBoot: Math.round((Date.now() - startedMs) / 1000), gruppi: summary });
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(JSON.stringify({ event: 'errore-fatale', error: error?.message ?? String(error) }));
    // I container dei gruppi tengono vivo l'event loop: l'uscita con errore dev'essere esplicita.
    process.exit(1);
  });
}
