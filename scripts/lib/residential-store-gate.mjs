/**
 * residential-store-gate.mjs — il gradino «page-store residenziale» lato VM, uguale per ogni famiglia.
 *
 * Un Mac con IP residenziale ha gia' fatto le richieste che il crawler del membro fara' e ha caricato
 * le risposte su GCS (`scripts/lib/residential-page-store.mjs`). Qui la VM le legge PRIMA della rete:
 * una richiesta presente nello store non esce mai verso il sito, ne' passa da Jina o da un browser.
 *
 *   - il membro e' quello del processo (`JOBS_RESIDENTIAL_MEMBER`, poi `JOBS_HOUSEKEEPING_SCOPE`, poi il
 *     nome della slice `JOBS_SLICE_FILE`) e deve stare nel registro `scripts/residential/members.json`
 *     con la `family` del gradino; altrimenti il gradino e' spento e nulla cambia;
 *   - store mancante/stantio/corrotto: un esito tipizzato nel log e si prosegue come prima;
 *   - store `complete:true`: ogni hit e' prova di «sito sano» (`onHealthy`: la famiglia Workday ci azzera
 *     il cooldown da 429 ereditato); store `complete:false`: serve le sole hit e non tocca niente;
 *   - una richiesta assente (annuncio comparso dopo il giro del Mac) = la catena di oggi, una richiesta;
 *     hits e misses si contano e si loggano con la riga `[residential-page-store]`.
 *
 * Due consumatori, stesso gradino:
 *   - il client Workday (`lookup`: dati JSON gia' decodificati, `workday-residential-store.mjs`);
 *   - gli strati a `fetch` (`withResidentialStore`: una `Response` dallo store, `serves`: la richiesta e'
 *     nello store, senza contarla) usati dal trasporto del prospector e dal crawler SBB.
 *
 * Spegnimento: `JOBS_RESIDENTIAL_PAGE_STORE=0`.
 */
import fs from 'node:fs';
import { readResidentialPageStore, pageStoreKey, isPageStoreError } from './residential-page-store.mjs';
import { loadResidentialRegistry } from '../residential/members.mjs';

const MEMBER_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
/** Statuses with no body: `new Response(text, { status })` throws for these. */
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

const defaultLog = (line) => console.log(line);

/**
 * Scrittura che non passa dal buffer di `console`. Misurato: con stdout su una pipe e dati ancora in coda (un log
 * grande appena scritto) un `process.exit()` butta cio' che `console.log` ha in coda, quindi anche una riga scritta
 * in un gestore di `exit`; una `fs.writeSync` sul descrittore 1 la consegna. Una pipe non bloccante piena risponde
 * EAGAIN: si riprova per al massimo ~2 s, poi si ripiega sul log normale.
 */
function writeLineSync(line, fallback) {
  // Il `\n` iniziale: se in coda c'e' una riga a meta' la nostra non vi si incolla (misurato: succede).
  const bytes = Buffer.from(`\n${line}\n`, 'utf8');
  let written = 0;
  let waits = 0;
  try {
    while (written < bytes.length) {
      try {
        written += fs.writeSync(1, bytes, written, bytes.length - written);
      } catch (error) {
        if (error?.code !== 'EAGAIN' || (waits += 1) > 200) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
  } catch {
    try { fallback(line); } catch { /* nessun altro posto dove scrivere */ }
  }
}

/** Ogni quante richieste (hit + miss) il gradino scrive anche il riepilogo: il log mostra il conteggio anche se il processo non esce in modo ordinato. */
export const SUMMARY_PROGRESS_EVERY = 200;

/** Il membro del processo, o '' se non si puo' dire. */
export function residentialMemberFromEnv(env = process.env) {
  const explicit = String(env.JOBS_RESIDENTIAL_MEMBER || '').trim();
  if (explicit) return MEMBER_RE.test(explicit) ? explicit : '';
  const scope = String(env.JOBS_HOUSEKEEPING_SCOPE || '').trim();
  if (MEMBER_RE.test(scope)) return scope;
  const slice = /(?:^|\/)data\/jobs\/by-crawler\/([a-z0-9][a-z0-9-]{0,40})\.json$/.exec(String(env.JOBS_SLICE_FILE || '').trim());
  return slice ? slice[1] : '';
}

/**
 * La `Response` che il sito avrebbe dato: stato, tipo di contenuto, `location` dei redirect e corpo.
 * Nient'altro (nessun cookie, nessun altro header): e' quanto il crawler legge.
 * @param {{ status: number, contentType?: string, location?: string, text: string }} entry
 */
export function responseFromStoreEntry(entry) {
  const headers = new Headers();
  if (entry.contentType) headers.set('content-type', entry.contentType);
  if (entry.location) headers.set('location', entry.location);
  return new Response(NULL_BODY_STATUSES.has(entry.status) ? null : entry.text, { status: entry.status, headers });
}

/**
 * Il riepilogo `[residential-page-store] <membro>: N hits, M misses (...)` esce in tre momenti, per non dipendere da come
 * il processo finisce: ogni `progressEvery` richieste, a `beforeExit` (fine ordinata) e a `exit` (anche con `process.exit()`),
 * questi ultimi con una scrittura sincrona su stdout. Una riga identica alla precedente non si ripete.
 *
 * @param {{ family: string, env?: Record<string, string | undefined>, loadMembers?: () => Array<{member: string, family?: string}>, readStore?: typeof readResidentialPageStore, interpret?: (entry: any) => ({ ok: boolean, value?: unknown }), onHealthy?: (tenant: string) => void, log?: (line: string) => void, now?: () => number, registerExit?: boolean }} options
 */
export function createResidentialStoreGate({
  family,
  env = process.env,
  loadMembers = () => loadResidentialRegistry(),
  readStore = readResidentialPageStore,
  // Quali voci si servono. Default: ogni voce dello store (anche un 404 o un redirect, che il crawler legge come la rete).
  interpret = (entry) => ({ ok: true, value: entry }),
  onHealthy = () => {},
  log = defaultLog,
  now = Date.now,
  registerExit = true,
  progressEvery = SUMMARY_PROGRESS_EVERY,
  exitTarget = process,
  finalWrite = log === defaultLog ? (line) => writeLineSync(line, log) : log,
} = {}) {
  let member = '';
  let active = false;
  if (String(env.JOBS_RESIDENTIAL_PAGE_STORE ?? '') !== '0') {
    member = residentialMemberFromEnv(env);
    if (member) {
      try {
        active = loadMembers().some((entry) => entry.member === member && entry.family === family);
      } catch (error) {
        log(`[residential-page-store] ${member}: registry unreadable, gate off: ${error?.message || error}`);
      }
    }
  }
  const counters = { hits: 0, misses: 0, errors: 0 };
  const tenants = new Set();
  let loading = null;
  let store = null;
  let exitRegistered = false;

  let lastSummary = '';
  const summaryLine = () => (store
    ? `[residential-page-store] ${member}: ${counters.hits} hits, ${counters.misses} misses (network only for the misses; `
      + `store ${store.fetchedAt}, ${store.complete ? 'complete' : 'partial'}, ${store.entries.size} entries)`
    : '');
  const summary = (write = log) => {
    const line = summaryLine();
    if (!line || line === lastSummary) return;
    lastSummary = line;
    write(line);
  };
  const noteLookup = () => {
    const total = counters.hits + counters.misses;
    if (progressEvery > 0 && total > 0 && total % progressEvery === 0) summary();
  };

  const load = () => {
    loading ||= (async () => {
      try {
        const loaded = await readStore({
          member,
          now: now(),
          dir: String(env.JOBS_RESIDENTIAL_SNAPSHOT_DIR || ''),
          ...(env.JOBS_RESIDENTIAL_BUCKET ? { bucket: env.JOBS_RESIDENTIAL_BUCKET } : {}),
          ...(env.JOBS_RESIDENTIAL_PAGE_STORE_MAX_AGE_H
            && Number(env.JOBS_RESIDENTIAL_PAGE_STORE_MAX_AGE_H) > 0
            ? { maxAgeMs: Number(env.JOBS_RESIDENTIAL_PAGE_STORE_MAX_AGE_H) * 3_600_000 }
            : {}),
        });
        store = loaded;
        log(`[residential-page-store] ${member}: store ${store.run} loaded from ${store.source}: ${store.entries.size} entries, `
          + `${store.complete ? 'complete' : 'PARTIAL'}, ${(store.ageMs / 3_600_000).toFixed(1)}h old`);
        if (registerExit && !exitRegistered) {
          exitRegistered = true;
          exitTarget.on('beforeExit', () => summary(finalWrite));
          exitTarget.once('exit', () => summary(finalWrite));
        }
      } catch (error) {
        counters.errors += 1;
        const outcome = isPageStoreError(error) ? error.outcome : 'store_error';
        log(`[residential-page-store] ${member}: ${outcome}: ${error?.message || error}; falling back to the network path`);
      }
    })();
    return loading;
  };

  return {
    member,
    family,
    counters,
    enabled: () => active,
    summary: () => summary(finalWrite),
    /** Lo store del processo e' stato letto (null se mancante, stantio o corrotto). */
    loaded: () => store,
    /**
     * La richiesta e' nello store e si serve? Non conta hit ne' miss: serve a chi deve decidere PRIMA
     * di una pausa o di un limite di ritmo che una hit non richiede.
     * @param {{ method?: string, url: string, body?: unknown, storeVariant?: string }} request
     */
    async serves({ method = 'GET', url, body, storeVariant }) {
      if (!active) return false;
      await load();
      if (!store) return false;
      const entry = store.entries.get(pageStoreKey({ method, url, body, storeVariant })) ?? null;
      return Boolean(entry) && interpret(entry).ok;
    },
    /**
     * @param {{ tenant?: string, method?: string, url: string, body?: unknown, storeVariant?: string }} request
     * @returns {Promise<{ hit: boolean, value?: any, entry?: any, complete?: boolean }>}
     */
    async lookup({ tenant = '', method = 'GET', url, body, storeVariant }) {
      if (!active) return { hit: false };
      await load();
      if (!store) return { hit: false };
      if (store.complete && !tenants.has(tenant)) {
        tenants.add(tenant);
        onHealthy(tenant);
      }
      const entry = store.entries.get(pageStoreKey({ method, url, body, storeVariant })) ?? null;
      const served = entry ? interpret(entry) : { ok: false };
      if (!entry || !served.ok) {
        counters.misses += 1;
        log(`[residential-page-store] ${member}: miss ${String(method).toUpperCase()} ${url}${entry ? ' (entry unusable)' : ''}`);
        noteLookup();
        return { hit: false };
      }
      counters.hits += 1;
      noteLookup();
      return { hit: true, value: served.value, entry, complete: store.complete };
    },
  };
}

// ---- gradino del processo, per le famiglie a `fetch` ---------------------------------------------

/** Famiglia dei membri raggiunti da uno strato a `fetch` (prospector, SBB): vedi `members.mjs`. */
export const FETCH_FAMILY = 'http';

let processGate = null;

/** Il gradino del processo (creato alla prima richiesta, dall'ambiente di allora). */
export function getResidentialStoreGate() {
  processGate ||= createResidentialStoreGate({ family: FETCH_FAMILY });
  return processGate;
}

/** Sostituisce (o azzera, con null) il gradino del processo: test e ripetizione del fetcher. */
export function setResidentialStoreGate(gate) {
  processGate = gate;
}

/**
 * Le `Response` costruite da uno store `complete:true`. Il segnale vive in questo `WeakSet` e non in un header: un
 * sito non puo' dichiararsi «servito dallo store», e il trasporto lo legge dalla stessa `Response` che attraversa il
 * ciclo dei redirect (che la ritorna com'e'). Chi decide un soccorso da IP pulito (Jina, browser) lo usa per non
 * ritentare da GCP una pagina che arriva gia' da un IP residenziale.
 */
const completeStoreResponses = new WeakSet();

/** La `Response` viene da uno store residenziale completo (non da un parziale, non dalla rete)? */
export function isCompleteStoreResponse(response) {
  return typeof response === 'object' && response !== null && completeStoreResponses.has(response);
}

/** I `fetch` gia' avvolti dallo store: il trasporto del prospector risolve il suo `fetch` piu' volte, lo store si consulta una volta sola. */
const wrappedFetches = new WeakSet();

/** `fetch` gia' davanti a uno store (o che ne chiama uno): non si avvolge una seconda volta. */
export function isStoreFronted(fetchImpl) {
  return typeof fetchImpl === 'function' && wrappedFetches.has(fetchImpl);
}

/** Dichiara che `fetchImpl` passa gia' da un `fetch` con lo store davanti (un adattatore che ne chiama uno). */
export function markStoreFronted(fetchImpl) {
  if (typeof fetchImpl === 'function') wrappedFetches.add(fetchImpl);
  return fetchImpl;
}

function requestParts(input, init = {}) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String(input?.url ?? input);
  const method = String(init?.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase();
  return { url, method, body: init?.body };
}

/**
 * `fetch` con lo store davanti: una hit e' una `Response` dallo store, una miss e' `baseFetch` com'e' oggi.
 * A gradino spento (nessun membro, spento da env, famiglia diversa) ritorna `baseFetch` stesso: stessa
 * funzione, stesso comportamento, nessun costo.
 *
 * @param {typeof fetch} baseFetch
 * @param {{ gate?: ReturnType<typeof createResidentialStoreGate> }} [options]
 * @returns {typeof fetch}
 */
export function withResidentialStore(baseFetch, { gate = getResidentialStoreGate() } = {}) {
  if (!gate.enabled() || wrappedFetches.has(baseFetch)) return baseFetch;
  const wrapped = async (input, init) => {
    const request = requestParts(input, init);
    // Un corpo non testuale non si sa chiavare: va in rete come oggi.
    if (request.body !== undefined && typeof request.body !== 'string') return baseFetch(input, init);
    const served = await gate.lookup(request);
    if (served.hit) {
      const response = responseFromStoreEntry(served.entry);
      if (served.complete === true) completeStoreResponses.add(response);
      return response;
    }
    return baseFetch(input, init);
  };
  wrappedFetches.add(wrapped);
  return wrapped;
}

/** La richiesta e' nello store del processo? (senza contarla: per saltare l'attesa di ritmo di una hit) */
export async function residentialStoreServes(request, { gate = getResidentialStoreGate() } = {}) {
  return gate.enabled() ? gate.serves(request) : false;
}
