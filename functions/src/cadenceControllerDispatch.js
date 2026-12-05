/**
 * cadenceControllerDispatch.js - cablaggio della function schedulata `cadenceController`.
 *
 * `cadenceController.js` non importa firebase-admin e non legge segreti: le sue
 * dipendenze arrivano dal chiamante. Questo modulo le compone dalle sorgenti
 * uniche gia' in uso dal loop clock, senza ridefinire niente:
 *
 *   - repo del corpus  `LOOP_CLOCK_CORPUS_REPOSITORY` (loopClockTable.js), pinnata a
 *                      scripts/lib/corpus-identity.json da tests/corpus-identity.test.ts;
 *   - token            `getRemoteConfigValue(CORPUS_GITHUB_PAT_KEY)`, la stessa chiave del
 *                      loop clock (remoteConfigSecrets.js), nessun nome nuovo;
 *   - Remote Config    il client `getRemoteConfig(app)` e Firestore `getFirestore(app)`,
 *                      entrambi sulla stessa app inizializzata dalle altre function
 *                      (`ensureAdminApp`), passati da index.js.
 *
 * Strategia di attivazione (default sicuro, CLAUDE.md "Esperimenti e feature flag"):
 * il parametro `CADENCE_CONTROLLER_MODE` si legge dal template Remote Config a OGNI
 * tick con `getTemplate()` di firebase-admin, che interroga l'API REST senza cache ne'
 * stato locale: non esiste un passo di `fetchAndActivate` da eseguire, la modifica
 * pubblicata vale dal tick successivo (al massimo 5 minuti). Parametro assente, vuoto o
 * non valido = modo `off`: il tick legge solo il template e ritorna, senza leggere
 * Firestore, ne' il PAT, ne' GitHub, e senza scrivere niente. Per accendere: il
 * proprietario crea i parametri `CADENCE_CONTROLLER_*` e porta `MODE` a `observe`
 * (calcola e logga, non scrive RC ne' issue) e poi a `on`.
 */

import { runCadenceControllerTick } from './cadenceController.js';
import { LOOP_CLOCK_CORPUS_REPOSITORY } from './loopClockTable.js';
import { CORPUS_GITHUB_PAT_KEY, getRemoteConfigValue } from './remoteConfigSecrets.js';

export const CADENCE_CONTROLLER_CLOUD_SCHEDULE = '*/5 * * * *';

/** `owner/repo` -> `{ owner, repo }`; vuoto o malformato e' un errore, non un default. */
export function corpusFromRepository(fullName) {
  const [owner, repo, ...rest] = String(fullName || '').split('/');
  if (!owner || !repo || rest.length) throw new Error('cadence_controller_corpus_repository_invalid');
  return { owner, repo };
}

/**
 * Un tick del controllore con le dipendenze di produzione.
 *
 * @param {object} deps
 * @param {() => object} deps.getRemoteConfigClient  client Remote Config sull'app inizializzata
 * @param {() => object} deps.getDb                  Firestore sull'app inizializzata
 * @param {string} [deps.scheduledAt]                `event.scheduleTime`
 * @param {Function} [deps.fetchImpl]
 * @param {Function} [deps.getRemoteConfigValueImpl]
 * @param {Function} [deps.runTick]
 * @param {object} [deps.logger]
 */
export async function dispatchCadenceController({
  getRemoteConfigClient,
  getDb,
  scheduledAt,
  fetchImpl = globalThis.fetch,
  getRemoteConfigValueImpl = getRemoteConfigValue,
  runTick = runCadenceControllerTick,
  logger = console,
} = {}) {
  const now = scheduledAt ? new Date(scheduledAt) : new Date();
  return runTick({
    rc: getRemoteConfigClient(),
    db: getDb(),
    fetch: fetchImpl,
    getToken: () => getRemoteConfigValueImpl(CORPUS_GITHUB_PAT_KEY),
    corpus: corpusFromRepository(LOOP_CLOCK_CORPUS_REPOSITORY),
    now: () => (Number.isNaN(now.getTime()) ? new Date() : now),
    logger,
  });
}
