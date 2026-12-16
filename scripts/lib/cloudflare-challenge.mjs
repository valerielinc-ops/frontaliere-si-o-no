/**
 * cloudflare-challenge.mjs — riconoscimento della pagina di challenge di
 * Cloudflare/Kinsta, errore tipizzato e pacer di richieste per i crawler con
 * browser (opt-in per membro; nato per `alten-switzerland`, riusabile da usi,
 * ksml, stellenpartner).
 *
 * Non risolve nessuna challenge e non usa servizi a pagamento: serve a
 * (1) riconoscere subito che la pagina e' una challenge invece di aspettare
 * 60 s, (2) dare all'errore un tipo (`anti_bot_challenge`) che il crawler
 * classifica come `anti_bot_block` e NON ritenta nello stesso gradino, e
 * (3) tenere il ritmo verso la sorgente sotto 1 richiesta/s con un tetto
 * dichiarato per run.
 */

// Titoli della pagina intermedia (Cloudflare li localizza; Kinsta usa l'inglese).
const CHALLENGE_TITLE_RE = new RegExp(
  [
    'just a moment',
    'checking your browser',
    'attention required',
    'nur einen moment',
    'un instant',
    'un momento',
    'einen moment',
    'verifica(?:ndo)? (?:in corso|che sei)',
    'vérification',
  ].join('|'),
  'i',
);

// Marcatori nel corpo: script/iframe Turnstile o il redirect della guardia Kinsta.
const CHALLENGE_BODY_RE = /challenges\.cloudflare\.com|cf-chl-|__cf_chl_|ki-cf-botcl|cf-turnstile|Checking your browser/i;

/**
 * @param {{ title?: string, html?: string, status?: number, cfMitigated?: string|null }} snapshot
 * @returns {boolean}
 */
export function isCloudflareChallenge({ title = '', html = '', status = 0, cfMitigated = null } = {}) {
  if (String(cfMitigated || '').toLowerCase() === 'challenge') return true;
  if (CHALLENGE_TITLE_RE.test(String(title || ''))) return true;
  // Una pagina vera ha un titolo proprio: il solo marcatore nel corpo conta
  // soltanto se la risposta e' un rifiuto (403/429/503) o la pagina e' minuscola.
  const body = String(html || '');
  if (CHALLENGE_BODY_RE.test(body)) {
    return [403, 429, 503].includes(Number(status)) || body.length < 20_000;
  }
  return false;
}

export class AntiBotChallengeError extends Error {
  /**
   * @param {string} message
   * @param {{ tier?: string, waitedMs?: number, title?: string }} [detail]
   */
  constructor(message, detail = {}) {
    super(message);
    this.name = 'AntiBotChallengeError';
    this.code = 'anti_bot_challenge';
    this.tier = detail.tier || null;
    this.waitedMs = detail.waitedMs ?? null;
    this.pageTitle = detail.title || null;
  }
}

export function isAntiBotChallengeError(error) {
  return error?.code === 'anti_bot_challenge' || error?.name === 'AntiBotChallengeError';
}

/**
 * Pacer: al massimo `maxRequests` richieste per run, mai piu' di una ogni
 * `minIntervalMs`. `take()` attende il prossimo slot e lancia quando il tetto
 * e' esaurito: un run che lo supera non deve silenziosamente continuare.
 * Sicuro in concorrenza: il posto nel tetto si prenota in modo sincrono e le chiamate escono in fila,
 * una alla volta; ognuna misura l'attesa dall'uscita reale della precedente, quindi una pausa
 * dell'event loop non fa partire insieme richieste che avevano prenotato slot futuri.
 *
 * @param {{ minIntervalMs?: number, maxRequests?: number, now?: () => number, sleep?: (ms: number) => Promise<unknown> }} [options]
 */
export function createRequestPacer({
  minIntervalMs = 1100,
  maxRequests = 40,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let count = 0;
  let lastAt = null;
  let queue = Promise.resolve();
  return {
    get count() { return count; },
    get maxRequests() { return maxRequests; },
    async take(label = '') {
      if (count >= maxRequests) {
        const error = new Error(`request budget exhausted (${maxRequests} per run)${label ? ` before ${label}` : ''}`);
        error.code = 'request_budget_exhausted';
        throw error;
      }
      // Il posto nel tetto si prenota senza await: due take() concorrenti non superano il tetto.
      const n = ++count;
      // Poi si esce in fila: l'attesa si calcola dall'uscita REALE della precedente (lastAt), non da uno
      // slot prenotato prima. Se l'event loop resta fermo piu' di un intervallo, chi segue aspetta comunque
      // `minIntervalMs` dopo la partenza effettiva della richiesta precedente.
      const previous = queue;
      let release;
      queue = new Promise((resolve) => { release = resolve; });
      try {
        await previous;
        if (lastAt !== null) {
          const wait = lastAt + minIntervalMs - now();
          if (wait > 0) await sleep(wait);
        }
        lastAt = now();
        return n;
      } finally {
        release();
      }
    },
  };
}
