/**
 * Il piano delle ondate e lo store residenziale dei membri Workday.
 *
 * `crawler-wave-plan.mjs` decide quali membri di un gruppo la VM lancia. Un membro Workday con
 * 429 ripetuti e' `broken` con molte esecuzioni vuote: il piano lo mette in `skipped` per
 * backoff (misurato il 2026-12-16 su origin/main: 34 dei 38 membri), quindi uno store
 * residenziale non verrebbe mai letto. Questo modulo da' al piano due cose:
 *
 *  - lato VM, `resolveStoreFreshKeys`: le chiavi di salute dei membri registrati che hanno su GCS uno
 *    store COMPLETO e FRESCO (lo stesso criterio del gradino del client: `complete:true`, meno di
 *    36 h). Per quei membri il piano ignora backoff e cooldown 429 e applica la sola regola della
 *    fascia. Il criterio e' lo store, non il nome del membro; senza store tutto resta com'e';
 *  - lato Mac, `decideWaveDue`: il membro serve alla prossima ondata (21:00Z)? Si calcola con lo
 *    stesso `planGroup` all'ora dell'ondata, ipotizzando lo store presente (e' il fetcher che lo
 *    produrra'): si registrano solo i membri `due`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RESIDENTIAL_DEFAULT_MAX_AGE_MS } from './residential-snapshot.mjs';
import { readResidentialPointer } from './residential-page-store.mjs';
import { loadResidentialRegistry } from '../residential/members.mjs';

export const WORKDAY_FAMILY = 'workday';
/** L'ora (UTC) dell'ondata: Cloud Scheduler `crawler-vm-start` parte alle 21:00Z. */
export const DEFAULT_WAVE_HOUR_UTC = 21;

/** Prossima ondata strettamente dopo `now` (stesso giorno se l'ora non e' ancora passata). */
export function nextWaveTime(now = new Date(), hourUtc = DEFAULT_WAVE_HOUR_UTC) {
  const hour = Number.isInteger(hourUtc) && hourUtc >= 0 && hourUtc < 24 ? hourUtc : DEFAULT_WAVE_HOUR_UTC;
  const wave = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, 0, 0, 0));
  if (wave.getTime() <= now.getTime()) wave.setUTCDate(wave.getUTCDate() + 1);
  return wave;
}

function waveHourFromEnv(env) {
  const raw = env.RESIDENTIAL_WAVE_HOUR_UTC;
  if (raw === undefined || raw === '') return DEFAULT_WAVE_HOUR_UTC;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 && value < 24 ? value : DEFAULT_WAVE_HOUR_UTC;
}

function registeredWorkdayKeys(loadMembers) {
  return new Set(loadMembers().filter((entry) => entry.family === WORKDAY_FAMILY).map((entry) => entry.member));
}

/**
 * Chiavi dei membri Workday di un gruppo con uno store completo e fresco su GCS (o su disco con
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
    registered = registeredWorkdayKeys(loadMembers);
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
 * Workday registrati. Un membro che nessun gruppo lancia non e' dovuto. Se il piano non si puo'
 * calcolare (file mancanti) il membro e' dovuto: meglio una richiesta in piu' di uno store mancante.
 *
 * @returns {Promise<{ due: boolean, reason: string, wave: string, group?: string, tier?: number, forced?: boolean, computed: boolean }>}
 */
export async function decideWaveDue({
  member,
  now = new Date(),
  env = process.env,
  repoRoot,
  healthPath,
  tiersPath,
  loadMembers = () => loadResidentialRegistry(),
} = {}) {
  const wave = nextWaveTime(now, waveHourFromEnv(env));
  const waveIso = wave.toISOString();
  try {
    const planModule = await import('../ci/crawler-wave-plan.mjs');
    const launcher = await import('../ci/crawler-group-launcher.mjs');
    const root = repoRoot || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const health = JSON.parse(fs.readFileSync(healthPath || path.join(root, 'data', 'crawler-health.json'), 'utf8'));
    const tiersFile = tiersPath || planModule.TIERS_PATH;
    const tiersDoc = fs.existsSync(tiersFile) ? JSON.parse(fs.readFileSync(tiersFile, 'utf8')) : null;
    const registered = registeredWorkdayKeys(loadMembers);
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
