/**
 * Il piano delle ondate e lo store residenziale dei membri con un gradino lato VM (famiglie `GATED_FAMILIES`:
 * Workday, `http` = prospector e SBB).
 *
 * `crawler-wave-plan.mjs` decide quali membri di un gruppo la VM lancia. Un membro Workday con
 * 429 ripetuti e' `broken` con molte esecuzioni vuote: il piano lo mette in `skipped` per
 * backoff (misurato il 2026-12-16 su origin/main: 34 dei 38 membri), quindi uno store
 * residenziale non verrebbe mai letto. Questo modulo da' al piano due cose:
 *
 *  - lato VM, `resolveStoreFreshKeys`: le chiavi di salute dei membri registrati che hanno su GCS uno
 *    store COMPLETO e FRESCO (lo stesso criterio del gradino del client: `complete:true`, al massimo
 *    36 h: l'estremo e' incluso). Per quei membri il piano ignora backoff e cooldown 429 e applica la sola regola della
 *    fascia. Il criterio e' lo store, non il nome del membro; senza store tutto resta com'e';
 *  - lato Mac, `decideWaveDue`: il membro serve alla prossima ondata (orario da schedule.json)? Si calcola con lo
 *    stesso `planGroup` all'ora dell'ondata, ipotizzando lo store presente (e' il fetcher che lo
 *    produrra'): si registrano solo i membri `due`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RESIDENTIAL_DEFAULT_MAX_AGE_MS } from './residential-snapshot.mjs';
import { readResidentialPointer } from './residential-page-store.mjs';
import { GATED_FAMILIES, loadResidentialRegistry } from '../residential/members.mjs';

export const WORKDAY_FAMILY = 'workday';
/**
 * L'orario della prossima ondata ha UNA sola fonte: `infra/crawler-runner/vm/schedule.json`, la stessa che
 * `provision.sh` passa a Cloud Scheduler (`crawler-vm-start`). Nessuna variabile d'ambiente puo' farlo divergere.
 */
export const SCHEDULE_RELATIVE = 'infra/crawler-runner/vm/schedule.json';
const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Legge `schedule.json` e ne ricava ore e minuto UTC dell'avvio. Ammette solo la forma `M H[,H...] * * *` (ogni giorno) in UTC: qualunque altra forma lancia, e `decideWaveDue` rende allora il membro dovuto per prudenza.
 * @returns {{ timeZone: string, start: string, retry: string, startHoursUtc: number[], startMinuteUtc: number }}
 */
export function loadWaveSchedule({ root = SITE_ROOT, file = path.join(root, SCHEDULE_RELATIVE) } = {}) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data?.timeZone !== 'UTC') throw new Error(`${file}: timeZone "${data?.timeZone}" non supportato (solo UTC)`);
  const match = /^(\d{1,2}) (\d{1,2}(?:,\d{1,2})*) \* \* \*$/u.exec(String(data.start ?? ''));
  const minute = match ? Number(match[1]) : NaN;
  const hours = match ? match[2].split(',').map(Number).sort((a, b) => a - b) : [];
  if (!match || !(minute >= 0 && minute < 60) || hours.some((hour) => hour >= 24) || new Set(hours).size !== hours.length) {
    throw new Error(`${file}: start "${data?.start}" non e' nella forma "M H[,H...] * * *"`);
  }
  return { ...data, startHoursUtc: hours, startMinuteUtc: minute };
}

/** Prossima ondata strettamente dopo `now`, dall'orario `start` di schedule.json (stesso giorno se non e' ancora passato). */
export function nextWaveTime(now, schedule) {
  const hour = schedule.startHoursUtc.find((candidate) =>
    candidate > now.getUTCHours() || (candidate === now.getUTCHours() && schedule.startMinuteUtc > now.getUTCMinutes()),
  );
  const day = now.getUTCDate() + (hour === undefined ? 1 : 0);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day, hour ?? schedule.startHoursUtc[0], schedule.startMinuteUtc));
}

/** Le chiavi di salute dei membri registrati con un gradino lato VM, di qualunque famiglia. */
function registeredStoreKeys(loadMembers) {
  return new Set(loadMembers().filter((entry) => GATED_FAMILIES.includes(entry.family)).map((entry) => entry.member));
}

/**
 * Chiavi dei membri registrati (ogni famiglia con gradino) di un gruppo con uno store completo e fresco su GCS (o su disco con
 * `JOBS_RESIDENTIAL_SNAPSHOT_DIR`). Fail-open: qualunque errore (registro illeggibile, GCS
 * irraggiungibile, store mancante o scaduto) lascia il membro senza deroga, cioe' col piano di oggi.
 *
 * @param {{ keys: string[], now?: Date, env?: Record<string, string | undefined>, loadMembers?: () => Array<{member: string, family?: string}>, readPointer?: typeof readResidentialPointer, log?: (line: string) => void }} input
 * @returns {Promise<Set<string>>}
 */
export async function resolveStoreFreshKeys({
  keys,
  now = new Date(),
  env = process.env,
  loadMembers = () => loadResidentialRegistry(),
  readPointer = readResidentialPointer,
  log = (line) => console.error(line),
} = {}) {
  const fresh = new Set();
  if (String(env.CRAWLER_WAVE_RESIDENTIAL_STORE ?? '') === '0' || String(env.JOBS_RESIDENTIAL_PAGE_STORE ?? '') === '0') return fresh;
  let registered;
  try {
    registered = registeredStoreKeys(loadMembers);
  } catch (error) {
    log(`[wave-plan] registro residenziale illeggibile, nessuna deroga: ${error?.message || error}`);
    return fresh;
  }
  const candidates = [...new Set(keys)].filter((key) => registered.has(key));
  await Promise.all(candidates.map(async (key) => {
    try {
      const { pointer, ageMs } = await readPointer({
        member: key,
        now: now.getTime(),
        maxAgeMs: RESIDENTIAL_DEFAULT_MAX_AGE_MS,
        dir: String(env.JOBS_RESIDENTIAL_SNAPSHOT_DIR || ''),
        ...(env.JOBS_RESIDENTIAL_BUCKET ? { bucket: env.JOBS_RESIDENTIAL_BUCKET } : {}),
      });
      if (pointer.complete === true) {
        fresh.add(key);
        log(`[wave-plan] ${key}: store residenziale completo di ${(ageMs / 3_600_000).toFixed(1)} h: backoff e cooldown 429 ignorati`);
      } else {
        log(`[wave-plan] ${key}: store residenziale parziale: nessuna deroga`);
      }
    } catch (error) {
      log(`[wave-plan] ${key}: nessuna deroga (${error?.outcome || 'errore'}: ${error?.message || error})`);
    }
  }));
  return fresh;
}

/**
 * Il membro e' dovuto alla prossima ondata? Piano vero (`planGroup`) all'ora dell'ondata sul
 * `crawler-health.json` e sulle fasce del checkout, con lo store ipotizzato presente per i membri
 * registrati con gradino. Un membro che nessun gruppo lancia non e' dovuto. Se il piano non si puo'
 * calcolare (file mancanti) il membro e' dovuto: meglio una richiesta in piu' di uno store mancante.
 *
 * @returns {Promise<{ due: boolean, reason: string, wave: string, group?: string, tier?: number, forced?: boolean, computed: boolean }>}
 */
export async function decideWaveDue({
  member,
  now = new Date(),
  repoRoot,
  healthPath,
  tiersPath,
  schedulePath,
  waveAt = null,
  loadMembers = () => loadResidentialRegistry(),
} = {}) {
  // `waveAt` (solo per i test) fissa l'istante dell'ondata; in produzione viene sempre da schedule.json.
  let wave = waveAt ? new Date(waveAt) : null;
  try {
    if (!wave) wave = nextWaveTime(now, loadWaveSchedule({ root: repoRoot || SITE_ROOT, ...(schedulePath ? { file: schedulePath } : {}) }));
  } catch (error) {
    return { due: true, wave: null, computed: false, reason: `orario dell'ondata non leggibile (${error?.message || error}): dovuto per prudenza` };
  }
  const waveIso = wave.toISOString();
  try {
    const planModule = await import('../ci/crawler-wave-plan.mjs');
    const launcher = await import('../ci/crawler-group-launcher.mjs');
    const root = repoRoot || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const health = JSON.parse(fs.readFileSync(healthPath || path.join(root, 'data', 'crawler-health.json'), 'utf8'));
    const tiersFile = tiersPath || planModule.TIERS_PATH;
    const tiersDoc = fs.existsSync(tiersFile) ? JSON.parse(fs.readFileSync(tiersFile, 'utf8')) : null;
    const registered = registeredStoreKeys(loadMembers);
    for (const group of launcher.GROUP_IDS) {
      const groupPlan = launcher.loadGroupPlan(group, { repoRoot: root });
      const found = groupPlan.members.find((candidate) => planModule.healthKeyOf(candidate) === member);
      if (!found) continue;
      const plan = planModule.planGroup({
        group, health, tiersDoc, now: wave, plan: groupPlan, repoRoot: root,
        storeFresh: (key) => registered.has(key),
      });
      const skipped = plan.skipped.find((item) => item.slug === found.slug);
      if (!skipped) {
        const forced = plan.forced === found.slug;
        return { due: true, wave: waveIso, group: plan.group, forced, computed: true, reason: `dovuto all'ondata ${waveIso} (gruppo ${plan.group}${forced ? ', forzato: nessun altro membro dovuto' : ''})` };
      }
      return {
        due: false, wave: waveIso, group: plan.group, tier: skipped.tier, computed: true,
        reason: `non dovuto alla prossima ondata ${waveIso} (gruppo ${plan.group}, fascia ${skipped.tier}, freschezza di ${skipped.ageHours} h all'ondata, ${skipped.reason})`,
      };
    }
    return { due: false, wave: waveIso, computed: true, reason: `non dovuto alla prossima ondata ${waveIso}: nessun gruppo di ondata lancia ${member}` };
  } catch (error) {
    return { due: true, wave: waveIso, computed: false, reason: `piano delle ondate non calcolabile (${error?.message || error}): dovuto per prudenza` };
  }
}
