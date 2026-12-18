/**
 * Finestra del gate di ricorrenza delle issue dei crawler, in funzione della cadenza del membro.
 *
 * Il gate di `github-issue-creator.mjs` conta le occorrenze in una finestra mobile e apre la issue alla N-esima
 * (3). Con la finestra fissa di 48 h, pensata per due ondate al giorno, un membro di fascia 2 (ogni 2 giorni) o 4
 * (ogni 4 giorni) non puo' mai arrivare a 3 occorrenze, e uno di fascia 1 con un'ondata al giorno sta sul bordo.
 * Qui la finestra e' 3 x l'intervallo della fascia (`crawler-wave-tiers.json`), con un minimo di 96 h. Dal 17-12 tutti
 * i membri sono di fascia 1 (24 h): la finestra e' il minimo, 96 h; 48/96 h restano per gli override.
 *
 * Modulo senza dipendenze dal piano d'ondata: `crawler-wave-plan.mjs` importa il launcher, quindi il launcher non
 * puo' importare il piano. La parita' con `TIER_DEFINITIONS`/`expandTiers`/`tierOf` e' coperta da test.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const TIERS_FILE = path.join(HERE, 'crawler-wave-tiers.json');
export const MIN_GATE_WINDOW_HOURS = 96;
export const GATE_OCCURRENCES = 3;
/** Intervallo d'ondata per fascia, in ore (specchio di TIER_DEFINITIONS). */
export const TIER_INTERVAL_HOURS = Object.freeze({ 1: 24, 2: 48, 4: 96 });
/** Fascia dei membri che il file non nomina (stessa regola di `tierOf`: `DEFAULT_TIER` del piano, 1 = giornaliera). */
export const DEFAULT_TIER = 1;

export function gateWindowHoursForTier(tier) {
  const interval = TIER_INTERVAL_HOURS[tier] ?? TIER_INTERVAL_HOURS[DEFAULT_TIER];
  return Math.max(MIN_GATE_WINDOW_HOURS, GATE_OCCURRENCES * interval);
}

/** Chiave di un membro nel file delle fasce: basename della slice primaria, altrimenti il crawlerId. */
export function tierKeyOf(member) {
  return member?.slice ? path.basename(member.slice, '.json') : (member?.crawlerId ?? member?.slug);
}

function expand(tiersDoc) {
  const out = {};
  for (const [tier, value] of Object.entries(tiersDoc?.tiers ?? {})) {
    if (typeof value === 'string') for (const key of value.split(',').filter(Boolean)) out[key] = Number(tier);
    else out[tier] = value;
  }
  return out;
}

export function tierOfMember(member, tiersDoc) {
  const key = tierKeyOf(member);
  const override = tiersDoc?.overrides?.[key]?.tier;
  if (override !== undefined && TIER_INTERVAL_HOURS[override]) return override;
  return expand(tiersDoc)[key] ?? DEFAULT_TIER;
}

export function readTiersDoc(file = TIERS_FILE) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** `{ "<slug>": ore, "*": 96 }` per i membri del gruppo: il valore di CRAWLER_FAILURE_GATE_WINDOWS. */
export function crawlerGateWindows(members, tiersDoc = readTiersDoc()) {
  const out = { '*': MIN_GATE_WINDOW_HOURS };
  for (const member of members ?? []) {
    if (member?.slug) out[member.slug] = gateWindowHoursForTier(tierOfMember(member, tiersDoc));
  }
  return out;
}
