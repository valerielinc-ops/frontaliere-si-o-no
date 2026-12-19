/**
 * workday-residential-store.mjs — gradino «page-store residenziale» del client
 * Workday (`ats-clients/workday-client.mjs`).
 *
 * Un Mac con IP residenziale ha gia' fatto le richieste che il crawler del
 * membro fara' (scripts/residential/workday-store.mjs) e ha caricato le
 * risposte su GCS. Qui la VM le legge PRIMA del cooldown da 429 e prima della
 * rete: una richiesta presente nello store non esce mai verso Workday.
 *
 *   - il membro e' quello del processo (`JOBS_HOUSEKEEPING_SCOPE`, oppure il
 *     nome della slice `JOBS_SLICE_FILE`, oppure `JOBS_RESIDENTIAL_MEMBER`) e
 *     deve stare nel registro `scripts/residential/members.json` con
 *     `family:"workday"`; altrimenti il gradino e' spento e nulla cambia;
 *   - store mancante/stantio/corrotto: un esito tipizzato nel log e si prosegue
 *     come prima (cooldown, rete);
 *   - store `complete:true`: il cooldown ereditato dal run precedente viene
 *     dimenticato (il Mac ha dimostrato che il tenant risponde) e ogni hit conta
 *     come tenant sano; store `complete:false`: serve le sole hit, senza toccare
 *     il cooldown;
 *   - una richiesta assente (annuncio comparso dopo il giro del Mac) = una sola
 *     richiesta di rete, come oggi; hits/misses si contano e si loggano.
 *
 * Spegnimento: `JOBS_RESIDENTIAL_PAGE_STORE=0`.
 */
import { clearWorkdayCooldownMemory } from './workday-rate-limit-cooldown.mjs';
import { readResidentialPageStore } from './residential-page-store.mjs';
import { createResidentialStoreGate, residentialMemberFromEnv } from './residential-store-gate.mjs';
import { loadResidentialRegistry } from '../residential/members.mjs';

export { residentialMemberFromEnv };

const WORKDAY_FAMILY = 'workday';

/** Una voce Workday si serve solo se e' una 2xx con un corpo JSON valido. */
function interpretWorkdayEntry(entry) {
  if (!(entry.status >= 200 && entry.status < 300)) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(entry.text) };
  } catch {
    return { ok: false };
  }
}

/**
 * Il gradino Workday e' il gradino generico (`residential-store-gate.mjs`) con la famiglia `workday`,
 * le risposte decodificate come JSON e, su uno store completo, l'azzeramento del cooldown da 429 del tenant.
 *
 * @param {{ env?: Record<string, string | undefined>, loadMembers?: () => Array<{member: string, family?: string}>, readStore?: typeof readResidentialPageStore, clearCooldown?: (tenant: string) => void, log?: (line: string) => void, now?: () => number, registerExit?: boolean }} [options]
 */
export function createWorkdayStoreGate({
  env = process.env,
  loadMembers = () => loadResidentialRegistry(),
  readStore = readResidentialPageStore,
  clearCooldown = clearWorkdayCooldownMemory,
  log = (line) => console.log(line),
  now = Date.now,
  registerExit = true,
} = {}) {
  const gate = createResidentialStoreGate({
    family: WORKDAY_FAMILY, env, loadMembers, readStore, interpret: interpretWorkdayEntry, onHealthy: clearCooldown, log, now, registerExit,
  });
  return {
    member: gate.member,
    counters: gate.counters,
    enabled: gate.enabled,
    summary: gate.summary,
    /**
     * @param {{ tenant: string, method?: string, url: string, body?: unknown, storeVariant?: string }} request
     * @returns {Promise<{ hit: boolean, data?: unknown, complete?: boolean }>}
     */
    async lookup(request) {
      const served = await gate.lookup(request);
      return served.hit ? { hit: true, data: served.value, complete: served.complete } : { hit: false };
    },
  };
}

let processGate = null;

/** Il gradino del processo (creato alla prima richiesta, dall'ambiente di allora). */
export function getWorkdayStoreGate() {
  processGate ||= createWorkdayStoreGate();
  return processGate;
}

/** Sostituisce (o azzera, con null) il gradino del processo: test e ripetizione del fetcher. */
export function setWorkdayStoreGate(gate) {
  processGate = gate;
}
