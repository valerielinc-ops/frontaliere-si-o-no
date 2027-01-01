/**
 * residential-recording-fetch.mjs — `fetch` che REGISTRA le richieste di un crawl
 * eseguito da un IP residenziale, per costruire un page-store
 * (`residential-page-store.mjs`).
 *
 * Il crawl del membro gira com'e' (stesso parser, stesso client, stesso User-Agent):
 * questo fetch si mette al posto di `globalThis.fetch` e fa quattro cose:
 *   - ritmo: mai piu' di una richiesta ogni `minIntervalMs` (1,1 s), tetto `cap`;
 *   - registra ogni risposta «da conservare» (`storeStatus`: di default le 2xx; le famiglie HTML aggiungono
 *     redirect e 404/410/451, che il crawler legge come ogni altra risposta): metodo, URL, corpo della
 *     richiesta, testo della risposta e, per i redirect, `location`;
 *   - si FERMA alla prima 429 o 403 (o al tetto, o dopo troppi errori di fila): da quel
 *     momento ogni richiesta e' rifiutata senza rete, con un errore NON transitorio, cosi'
 *     il client non ritenta ne' ripiega su un browser;
 *   - rifiuta gli host fuori da `allowedHost` (il Mac non deve parlare con altri siti).
 *
 * `stopped` e' una promessa che si risolve con la ragione dello stop: chi esegue il
 * crawl la mette in `Promise.race` per non aspettare i tempi di attesa del client.
 */
import { createRequestPacer } from './cloudflare-challenge.mjs';
import { buildPageStoreEntry, pageStoreKey } from './residential-page-store.mjs';
import { transportErrorKind } from './transient-fetch.mjs';

export const STOP_HTTP_STATUSES = new Set([403, 429]);
const MAX_CONSECUTIVE_FAILURES = 8;

/** Default (famiglia Workday): solo le 2xx. */
export const STORE_STATUS_2XX = (status) => status >= 200 && status < 300;
/**
 * Famiglie HTML (prospector, SBB): le 2xx, i redirect (il trasporto li segue a mano) e le risposte definitive
 * «non c'e'» (404/410/451: `robots.txt` assente, dettaglio di un annuncio ritirato). 403/429 sono lo stop, ogni altro
 * stato (5xx, 400...) non si conserva: il giro non e' completo.
 */
export const STORE_STATUS_HTTP = (status) => (status >= 200 && status < 400) || status === 404 || status === 410 || status === 451;
/** Con `textOnly` un corpo che non e' testo non si conserva (il formato dello store e' una stringa UTF-8): il giro resta incompleto. */
const NON_TEXT_CONTENT_TYPE = /^(?:image|audio|video)\/|pdf|octet-stream|zip|gzip|font/i;

/** Errore dei rifiuti: ne' transitorio ne' di connessione (vedi transient-fetch.mjs). */
export class RecordingRefusedError extends Error {
  constructor(message, reason) {
    super(message);
    this.name = 'RecordingRefusedError';
    this.code = 'ERR_PUBLIC_FETCH_POLICY';
    this.reason = reason;
  }
}

/**
 * @param {{ realFetch?: typeof fetch, cap?: number, minIntervalMs?: number, allowedHost?: (host: string) => boolean, storeStatus?: (status: number) => boolean, textOnly?: boolean, softStopUrl?: (url: string, status: number) => boolean, userAgent?: string, now?: () => number, sleep?: (ms: number) => Promise<unknown>, log?: (line: string) => void }} [options]
 */
export function createRecordingFetch({
  realFetch = globalThis.fetch,
  cap = 600,
  minIntervalMs = 1100,
  allowedHost = () => true,
  storeStatus = STORE_STATUS_2XX,
  textOnly = false,
  softStopUrl = () => false,
  userAgent = '',
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = () => {},
} = {}) {
  const pacer = createRequestPacer({ minIntervalMs, maxRequests: cap, now, sleep });
  /** @type {Map<string, object>} */
  const stored = new Map();
  const attempted = new Set();
  const byStatus = {};
  const state = { stop: null, consecutiveFailures: 0, refused: 0, networkErrors: 0 };
  const foreignHosts = {};
  const networkErrorKinds = {};
  let sent = 0;
  let resolveStopped;
  const stopped = new Promise((resolve) => { resolveStopped = resolve; });

  const stop = (reason, detail) => {
    if (state.stop) return;
    state.stop = { reason, detail };
    log(`STOP (${reason}): ${detail}`);
    resolveStopped(state.stop);
  };

  const refuse = (message, reason) => {
    state.refused += 1;
    return new RecordingRefusedError(message, reason);
  };

  async function recordingFetch(input, { storeVariant, ...init } = {}) {
    // Un `Request` porta URL, metodo e corpo in se': chiave e chiamata vera li devono usare (il client Workday
    // chiama sempre fetch(url, init), ma il registratore sta al posto di `fetch` per qualunque chiamante).
    const isRequest = typeof Request !== 'undefined' && input instanceof Request;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String(input?.url ?? input);
    const method = String(init?.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase();
    let body = init?.body;
    if (body === undefined && isRequest && !['GET', 'HEAD'].includes(method) && input.body !== null) {
      body = await input.clone().text();
    }
    if (state.stop) throw refuse(`recording stopped (${state.stop.reason}): ${method} ${url}`, state.stop.reason);
    let host = '';
    try { host = new URL(url).hostname.toLowerCase(); } catch { /* URL non valido: lo rifiuta il controllo sotto */ }
    if (!host || !allowedHost(host)) {
      foreignHosts[host || '(url non valido)'] = (foreignHosts[host || '(url non valido)'] || 0) + 1;
      throw refuse(`host not allowed for the residential crawl: ${host || url}`, 'foreign-host');
    }
    try {
      await pacer.take(`${method} ${url}`);
    } catch (error) {
      if (error?.code === 'request_budget_exhausted') {
        stop('budget', error.message);
        throw refuse(error.message, 'budget');
      }
      throw error;
    }
    // Lo stop puo' essere arrivato mentre si aspettava il ritmo.
    if (state.stop) throw refuse(`recording stopped (${state.stop.reason}): ${method} ${url}`, state.stop.reason);
    attempted.add(pageStoreKey({ method, url, body, storeVariant }));
    let response;
    try {
      sent += 1;
      // Lo UA con cui il Mac chiede NON entra nella chiave dello store (metodo + URL + corpo): la VM, col suo UA, trova le stesse voci.
      if (userAgent) {
        const headers = new Headers(isRequest ? input.headers : undefined);
        for (const [name, value] of new Headers(init?.headers)) headers.set(name, value);
        headers.set('user-agent', userAgent);
        response = await realFetch(isRequest ? new Request(input, { headers }) : url, { ...init, headers });
      } else {
        response = await realFetch(isRequest ? input : url, init);
      }
    } catch (error) {
      state.networkErrors += 1;
      const kind = transportErrorKind(error);
      networkErrorKinds[kind] = (networkErrorKinds[kind] || 0) + 1;
      state.consecutiveFailures += 1;
      if (state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) stop('errors', `${state.consecutiveFailures} failed requests in a row (${error?.message || error})`);
      throw error;
    }
    byStatus[response.status] = (byStatus[response.status] || 0) + 1;
    // Una risposta 403 che il chiamante dichiara «morbida» (`softStopUrl`, di norma `robots.txt`, che il trasporto del
    // prospector legge come «tutto permesso» se non risponde) si conserva e il giro prosegue; ogni altra 403/429 ferma.
    if (STOP_HTTP_STATUSES.has(response.status) && !(response.status === 403 && softStopUrl(url, response.status))) {
      stop(`http-${response.status}`, `${method} ${url}`);
      return response;
    }
    const contentType = response.headers?.get?.('content-type') || '';
    if ((storeStatus(response.status) || (response.status === 403 && softStopUrl(url, response.status))) && !(textOnly && NON_TEXT_CONTENT_TYPE.test(contentType))) {
      const text = await response.text();
      const success = response.status >= 200 && response.status < 300;
      if (success) state.consecutiveFailures = 0;
      const location = response.status >= 300 && response.status < 400 ? response.headers?.get?.('location') || '' : '';
      const entry = buildPageStoreEntry({
        method,
        url,
        body,
        storeVariant,
        status: response.status,
        contentType,
        location,
        text,
      });
      stored.set(entry.key, entry);
      // Una 2xx torna com'era (headers originali); redirect e 404 tornano come la VM li ricostruisce dallo store.
      const headers = success ? response.headers : new Headers({ ...(contentType ? { 'content-type': contentType } : {}), ...(location ? { location } : {}) });
      const noBody = (text === '' && [204, 205].includes(response.status)) || response.status === 304;
      return new Response(noBody ? null : text, { status: response.status, statusText: response.statusText, headers });
    }
    state.consecutiveFailures += 1;
    if (state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) stop('errors', `${state.consecutiveFailures} failed requests in a row (HTTP ${response.status})`);
    return response;
  }

  return {
    fetch: recordingFetch,
    stopped,
    get stop() { return state.stop; },
    /** Richieste davvero partite verso la rete (uno slot prenotato e poi rifiutato per uno stop non conta). */
    get requests() { return sent; },
    get entries() { return [...stored.values()]; },
    get attemptedKeys() { return attempted; },
    get byStatus() { return { ...byStatus }; },
    get refused() { return state.refused; },
    /** Richieste rifiutate per host fuori dall'insieme ammesso, per host: sulla VM andranno in rete, nello store mancano. */
    get foreignHosts() { return { ...foreignHosts }; },
    get networkErrors() { return state.networkErrors; },
    /** Le stesse, per causa (`timeout`, `dns`, `reset`, `tls`...): «fetch failed» da solo non dice se la fonte e' sparita o ci respinge. */
    get networkErrorKinds() { return { ...networkErrorKinds }; },
    /** Ogni richiesta tentata ha una risposta 2xx registrata. */
    get allAttemptedStored() { return [...attempted].every((key) => stored.has(key)); },
  };
}
