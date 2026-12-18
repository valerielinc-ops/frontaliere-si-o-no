/**
 * step-timing — un'ora per passo nei log dei membri crawler.
 *
 * I log dei membri non avevano timestamp (vedi infra/crawler-runner/console-ts.mjs, opt-in e relativo al
 * processo): il costo fisso di circa 85 s per membro (mediana, p90 165 s; CRF_STIMA 17-12) era la differenza fra la
 * durata del membro nello stato dell'ondata e la riga `Durata`, che il template stampa PRIMA del passo di
 * localizzazione, della validazione e della scrittura della slice. Senza una riga di tempo per passo restava
 * un'attribuzione inferita. Ogni riga e' una sola riga JSON a prefisso fisso, come `[pipeline-timing]`:
 *
 *   [step-timing] {"step":"step5-localize-start","member":"coop-ticino","at":"2026-12-17T21:14:03.120Z",
 *                  "sinceProcessMs":41230,"sinceLastMs":812}
 *
 * `sinceProcessMs` parte dall'avvio del processo node (non dell'ondata): sommato alla riga `.started` del membro
 * da' anche l'attesa dello slot e il tempo di `npm run`. Solo osservazione: un errore di scrittura non cambia nulla.
 */

let lastAt = null;
let exitHookRegistered = false;

/** Azzera lo stato del modulo (solo per i test). */
export function _resetStepTiming() {
  lastAt = null;
  exitHookRegistered = false;
}

/**
 * @param {string} step  nome stabile del passo, es. `step5-localize-start`
 * @param {Record<string, unknown>} [fields]  dettagli aggiuntivi (conteggi, esito)
 * @param {{ now?: () => number, uptimeSeconds?: () => number, write?: (line: string) => void, member?: string, env?: NodeJS.ProcessEnv, registerExit?: boolean }} [options]
 */
export function stepTiming(step, fields = {}, {
  now = Date.now,
  uptimeSeconds = () => process.uptime(),
  write = (line) => console.log(line),
  env = process.env,
  member = env.JOBS_HOUSEKEEPING_SCOPE || env.CRAWLER_LAUNCH_SLUG || '',
  registerExit = true,
} = {}) {
  try {
    const at = now();
    const event = {
      step,
      member,
      at: new Date(at).toISOString(),
      sinceProcessMs: Math.round(uptimeSeconds() * 1000),
      sinceLastMs: lastAt === null ? null : at - lastAt,
      ...fields,
    };
    lastAt = at;
    write(`[step-timing] ${JSON.stringify(event)}`);
    if (registerExit && !exitHookRegistered && typeof process?.once === 'function') {
      exitHookRegistered = true;
      process.once('exit', (code) => stepTiming('process-exit', { exitCode: code }, { now, uptimeSeconds, write, env, member, registerExit: false }));
    }
  } catch {
    // Osservazione: un sink che fallisce non cambia l'esito del crawler.
  }
}
