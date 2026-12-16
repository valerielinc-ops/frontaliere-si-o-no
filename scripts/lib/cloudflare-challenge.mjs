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
 * Sicuro in concorrenza: ogni chiamata prenota il suo slot (e il suo posto nel tetto) prima di attendere.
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
  let nextAt = null;
  return {
    get count() { return count; },
    get maxRequests() { return maxRequests; },
    async take(label = '') {
      if (count >= maxRequests) {
        const error = new Error(`request budget exhausted (${maxRequests} per run)${label ? ` before ${label}` : ''}`);
        error.code = 'request_budget_exhausted';
        throw error;
      }
      // Lo slot si PRENOTA in modo sincrono (nessun await tra controllo del tetto, conteggio e prenotazione):
      // due take() concorrenti non leggono lo stesso istante, non partono insieme e non superano il tetto.
      const n = ++count;
      const current = now();
      const slot = nextAt === null ? current : Math.max(current, nextAt);
      nextAt = slot + minIntervalMs;
      const wait = slot - current;
      if (wait > 0) await sleep(wait);
      return n;
    },
  };
}
