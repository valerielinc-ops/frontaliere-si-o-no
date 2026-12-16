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
import { readResidentialPageStore, pageStoreKey, isPageStoreError } from './residential-page-store.mjs';
import { loadResidentialRegistry } from '../residential/members.mjs';

const MEMBER_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const WORKDAY_FAMILY = 'workday';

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
  let member = '';
  let active = false;
  if (String(env.JOBS_RESIDENTIAL_PAGE_STORE ?? '') !== '0') {
    member = residentialMemberFromEnv(env);
    if (member) {
      try {
        active = loadMembers().some((entry) => entry.member === member && entry.family === WORKDAY_FAMILY);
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

  const summary = () => {
    if (!store) return;
    log(`[residential-page-store] ${member}: ${counters.hits} hits, ${counters.misses} misses (network only for the misses; `
      + `store ${store.fetchedAt}, ${store.complete ? 'complete' : 'partial'}, ${store.entries.size} entries)`);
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
          process.once('exit', summary);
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
    counters,
    enabled: () => active,
    summary,
    /**
     * @param {{ tenant: string, method?: string, url: string, body?: unknown }} request
     * @returns {Promise<{ hit: boolean, data?: unknown, complete?: boolean }>}
     */
    async lookup({ tenant, method = 'GET', url, body }) {
      if (!active) return { hit: false };
      await load();
      if (!store) return { hit: false };
      if (store.complete && !tenants.has(tenant)) {
        tenants.add(tenant);
        clearCooldown(tenant);
      }
      const entry = store.entries.get(pageStoreKey({ method, url, body })) ?? null;
      let data;
      if (entry && entry.status >= 200 && entry.status < 300) {
        try {
          data = JSON.parse(entry.text);
        } catch {
          data = undefined;
        }
      }
      if (data === undefined) {
        counters.misses += 1;
        log(`[residential-page-store] ${member}: miss ${String(method).toUpperCase()} ${url}${entry ? ' (entry unusable)' : ''}`);
        return { hit: false };
      }
      counters.hits += 1;
      return { hit: true, data, complete: store.complete };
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
