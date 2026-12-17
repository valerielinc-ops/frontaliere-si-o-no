#!/usr/bin/env node
/**
 * Pianificazione delle ondate crawler (VM spot e Cloud Run Jobs): cadenza giornaliera, fasce solo per override.
 *
 * Cadenza: dal 17-12-2026 TUTTI i membri sono giornalieri (24 h). Fino al 16-12 valevano fasce per rango di annunci
 * osservati (`_lastObservedJobs` in data/crawler-health.json: primi 100 ogni giorno, 101-300 ogni 2, resto ogni 4); la
 * misura (CRF_STIMA) ha mostrato che portare tutti a 24 h costa circa 3,7 CHF/mese di VM in piu' (l'ondata e' dominata
 * da code e costi fissi, non dal numero di membri). Le fasce 2 e 4 restano definite ma non sono piu' assegnate dal rango:
 * si ottengono solo con un override in `crawler-wave-tiers.json` (valvola per rallentare un membro).
 * Il membro e' "dovuto" quando la sua ultima freschezza osservata (`_lastObservedFreshnessAt`) ha almeno
 * `intervallo - DUE_SLACK_HOURS`. La freschezza e' l'ora in cui il GRUPPO chiude (non quella dell'avvio dell'ondata):
 * con ondate di 4-6 h un gruppo che chiude alle 02:00-05:00Z ha 16-19 h alle 21:00Z del giorno dopo. Con la slack
 * precedente (4 h, soglia 20 h) quei membri NON erano dovuti e tornavano a giorni alterni; con 8 h (soglia 16 h)
 * lo sono, e un membro appena fatto dalla stessa ondata (retry della notte: 0-8 h) non lo e' mai.
 *
 * Aggiungere un crawler NON richiede di toccare il file delle fasce: un membro assente riceve la fascia
 * calcolata (la 1, giornaliera) o, in mancanza, `DEFAULT_TIER` (`tierOf`); il file non puo' invece
 * avere voci di membri che nel roster non ci sono piu' (lo verifica `tests/crawler-wave-plan.test.ts`).
 *
 * La decisione e' calcolata a runtime e non scrive stato. `crawler-wave-tiers.json`
 * e' un file DERIVATO (`--regen-tiers`): fotografa le fasce (oggi tutte la 1) e conserva gli override; i
 * membri nuovi, non ancora nel file, ricevono la fascia calcolata al momento.
 *
 * Regole che tengono in piedi il resto del sistema:
 * - un gruppo ha sempre almeno un membro dovuto, altrimenti non scrive la sua
 *   riga di ledger e il delivery gate lo legge come `not_persisted`;
 * - il gruppo di quarantena (aggregazione non filtrabile) esegue sempre tutti;
 * - un membro `rate-limited-cooldown` con `nextAttemptAfter` nel futuro non e'
 *   dovuto (il cooldown Workday lo rispetta anche il crawler, qui si risparmia
 *   il lancio);
 * - un membro `broken` con molte esecuzioni consecutive senza risultato (blocco
 *   anti-bot, selettori morti, retry esauriti) va in backoff: l'intervallo della
 *   sua fascia si moltiplica (x2 da 5 esecuzioni vuote, x4 da 10, x8 da 15, tetto
 *   16 giorni) invece di consumare tempo di task a ogni ondata. Il tentativo si
 *   ripete a ogni scadenza, e un successo azzera `consecutiveEmptyRuns` e quindi
 *   il backoff. Lo stato e' quello di `crawler-health.json`, nessun file nuovo.
 *
 * - un membro con uno STORE RESIDENZIALE completo e fresco su GCS (`scripts/lib/workday-wave-store.mjs`,
 *   scritto da un Mac con IP residenziale) non e' in backoff ne' in cooldown 429: la VM lo serve dallo
 *   store senza toccare il tenant, quindi vale la sola regola della fascia. Senza store, o con uno
 *   parziale o scaduto, il piano e' quello di sempre. `CRAWLER_WAVE_RESIDENTIAL_STORE=0` lo spegne.
 *
 * Uso:
 *   node scripts/ci/crawler-wave-plan.mjs --group 07 [--now ISO] [--json]
 *   node scripts/ci/crawler-wave-plan.mjs --regen-tiers [--write]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  GROUP_IDS,
  loadGroupPlan,
  normalizeGroup,
  supportsDueFilter,
} from './crawler-group-launcher.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const TIERS_PATH = path.join(__dirname, 'crawler-wave-tiers.json');
export const HEALTH_PATH = path.join(REPO_ROOT, 'data', 'crawler-health.json');

export const TIER_DEFINITIONS = Object.freeze([
  { tier: 1, upTo: Infinity, intervalHours: 24 },
  // fasce 2 e 4: `upTo: 0` = mai assegnate dal rango, solo con un override del file delle fasce
  { tier: 2, upTo: 0, intervalHours: 48 },
  { tier: 4, upTo: 0, intervalHours: 96 },
]);
/** Fascia di un membro senza voce nel file ne' rango calcolato: giornaliera (stessa regola di crawler-gate-window.mjs). */
export const DEFAULT_TIER = 1;
/**
 * Margine sotto l'intervallo: un membro e' dovuto da `intervallo - DUE_SLACK_HOURS`. Deve coprire la durata
 * dell'ondata (4-6 h stimate per 728 membri; resumeWithinHours della VM = 8): vedi il commento di testa.
 */
export const DUE_SLACK_HOURS = 8;
const HOUR_MS = 3_600_000;

/** Backoff dei membri rotti: da quante esecuzioni vuote consecutive, ogni quante raddoppia, moltiplicatore massimo, tetto in ore. */
export const BACKOFF_AFTER_EMPTY_RUNS = 5;
export const BACKOFF_STEP_EMPTY_RUNS = 5;
export const BACKOFF_MAX_MULTIPLIER = 8;
export const BACKOFF_MAX_INTERVAL_HOURS = 16 * 24;

/**
 * Moltiplicatore dell'intervallo di un membro: 1 se sano o con poche esecuzioni vuote.
 * `overrides[key].backoff === false` lo spegne per quel membro (per forzare un nuovo tentativo
 * dopo una correzione del crawler senza aspettare la scadenza).
 */
export function backoffMultiplier(entry, override = null) {
  if (override?.backoff === false) return 1;
  if (entry?.status !== 'broken') return 1;
  const runs = Number(entry?.consecutiveEmptyRuns);
  if (!Number.isFinite(runs) || runs < BACKOFF_AFTER_EMPTY_RUNS) return 1;
  const steps = 1 + Math.floor((runs - BACKOFF_AFTER_EMPTY_RUNS) / BACKOFF_STEP_EMPTY_RUNS);
  return Math.min(BACKOFF_MAX_MULTIPLIER, 2 ** steps);
}

export function intervalHoursForTier(tier) {
  const found = TIER_DEFINITIONS.find((definition) => definition.tier === tier);
  if (!found) throw new Error(`unknown crawler wave tier ${JSON.stringify(tier)}`);
  return found.intervalHours;
}

/** Key of a member in crawler-health.json: basename of its primary slice. */
export function healthKeyOf(member) {
  return member.slice ? path.basename(member.slice, '.json') : member.crawlerId;
}

/** Rank members by observed jobs (desc), ties by key, and assign the tier (today every rank lands in tier 1: see TIER_DEFINITIONS). */
export function computeTiers(health, keys) {
  const crawlers = health?.crawlers ?? {};
  const ranked = [...new Set(keys)].sort((a, b) => {
    const diff = (Number(crawlers[b]?._lastObservedJobs) || 0) - (Number(crawlers[a]?._lastObservedJobs) || 0);
    return diff !== 0 ? diff : (a < b ? -1 : a > b ? 1 : 0);
  });
  const tiers = {};
  ranked.forEach((key, index) => {
    tiers[key] = TIER_DEFINITIONS.find((definition) => index < definition.upTo).tier;
  });
  return tiers;
}

export function allRosterMembers({ repoRoot = REPO_ROOT } = {}) {
  return GROUP_IDS.flatMap((group) => loadGroupPlan(group, { repoRoot }).members.map((member) => ({ ...member, group })));
}

export function regenerateTiers({ health, previous = null, now = new Date(), repoRoot = REPO_ROOT } = {}) {
  const keys = allRosterMembers({ repoRoot }).map(healthKeyOf);
  return {
    generatedAt: now.toISOString(),
    rule: 'every roster member -> 1 day (24 h); tiers 2 and 4 only via overrides',
    tiers: packTiers(computeTiers(health, keys)),
    overrides: previous?.overrides ?? {},
  };
}

function freshnessOf(entry) {
  // A summary-missing observation is timestamped by the generation ledger at
  // `checkedAt`, but that only proves the group ran. It does not publish a new
  // summary for this member. Keep scheduling from the last published summary;
  // without one, freshness is unknown and the member is due. The full
  // discriminant avoids applying this rule to ordinary summaries or other
  // observations that happen to carry a ledger timestamp.
  const isGenerationLedgerSummaryMissing =
    entry?._lastObservedFreshnessSource === 'generation-ledger' &&
    entry?._lastObservedAbortKind === 'summary-missing';
  if (isGenerationLedgerSummaryMissing && entry?._lastObservedSummaryMissing?.membershipAttested !== true) {
    // Legacy or incomplete membership evidence cannot prove which crawler was
    // selected. Never treat the ledger receipt as a published summary; keep
    // the observation unknown so normal scheduling retries it fail-closed.
    return null;
  }
  const observedAt = isGenerationLedgerSummaryMissing
    ? entry?._lastObservedGeneratedAt
    : entry?._lastObservedFreshnessAt;
  const time = Date.parse(observedAt ?? '');
  return Number.isNaN(time) ? null : time;
}

function cooldownUntil(entry) {
  if (entry?.status !== 'rate-limited-cooldown') return null;
  const time = Date.parse(entry?._lastObservedRateLimit?.nextAttemptAfter ?? '');
  return Number.isNaN(time) ? null : time;
}

/**
 * Il file delle fasce tiene una stringa per fascia (`{"1": "a,b", "2": "c"}`)
 * e non una riga per chiave: 721 chiavi come stringhe JSON separate farebbero
 * scattare lo sweep dei file gemelli su centinaia di file senza alcun legame
 * con la logica. `expandTiers` accetta anche la forma per chiave.
 */
export function packTiers(byKey) {
  const groups = {};
  for (const [key, tier] of Object.entries(byKey)) (groups[tier] ??= []).push(key);
  return Object.fromEntries(Object.entries(groups).map(([tier, keys]) => [tier, keys.sort().join(',')]));
}

const expandedCache = new WeakMap();
export function expandTiers(tiersDoc) {
  const packed = tiersDoc?.tiers;
  if (!packed) return {};
  if (expandedCache.has(packed)) return expandedCache.get(packed);
  const out = {};
  for (const [tier, value] of Object.entries(packed)) {
    if (typeof value === 'string') {
      for (const key of value.split(',').filter(Boolean)) out[key] = Number(tier);
    } else out[tier] = value;
  }
  expandedCache.set(packed, out);
  return out;
}

const VALID_TIERS = new Set(TIER_DEFINITIONS.map((definition) => definition.tier));

/**
 * Errori del file delle fasce, tutti insieme e prima di pianificare: una fascia fuori da 1/2/4
 * (nella forma per stringhe o in un override) darebbe un errore a meta' del piano, quando
 * `intervalHoursForTier` incontra il membro, dopo avere gia' valutato gli altri.
 */
export function validateTiersDoc(tiersDoc) {
  const errors = [];
  if (!tiersDoc) return errors;
  const allowed = [...VALID_TIERS].join('/');
  for (const [tier, value] of Object.entries(tiersDoc.tiers ?? {})) {
    // forma impacchettata: la chiave e' la fascia; forma per chiave: il valore e' la fascia
    const isPacked = typeof value === 'string';
    const effective = isPacked ? Number(tier) : value;
    if (!VALID_TIERS.has(effective)) errors.push(`tiers.${tier}: fascia ${JSON.stringify(effective)} non ammessa (${allowed})`);
  }
  for (const [key, entry] of Object.entries(tiersDoc.overrides ?? {})) {
    const tier = entry?.tier;
    const backoff = entry?.backoff;
    // un override porta una fascia, lo spegnimento del backoff (`backoff: false`), o entrambi
    if (tier === undefined && backoff === undefined) errors.push(`overrides.${key}: manca \`tier\` (${allowed}) o \`backoff\``);
    if (tier !== undefined && !VALID_TIERS.has(tier)) errors.push(`overrides.${key}.tier: ${JSON.stringify(tier)} non ammesso (${allowed})`);
    if (backoff !== undefined && backoff !== false) errors.push(`overrides.${key}.backoff: ${JSON.stringify(backoff)} non ammesso (solo false)`);
  }
  return errors;
}

export function assertValidTiersDoc(tiersDoc) {
  const errors = validateTiersDoc(tiersDoc);
  if (errors.length > 0) throw new Error(`crawler-wave-tiers.json non valido, nessun piano calcolato: ${errors.join('; ')}`);
}

export function tierOf(key, tiersDoc, computedTiers) {
  const override = tiersDoc?.overrides?.[key]?.tier;
  if (override !== undefined) {
    if (!VALID_TIERS.has(override)) throw new Error(`override della fascia di ${key}: ${JSON.stringify(override)} non ammesso (${[...VALID_TIERS].join('/')})`);
    return override;
  }
  return expandTiers(tiersDoc)[key] ?? computedTiers[key] ?? DEFAULT_TIER;
}

/**
 * Due members of one group at `now`.
 * `storeFresh` (Set di chiavi di salute o predicato): membri con uno store residenziale completo e fresco;
 * per loro backoff e cooldown 429 non contano. Senza, il risultato e' identico a prima.
 * @returns {{group, due: string[], skipped: object[], forced: string|null, quarantine: boolean}}
 */
export function planGroup({ group, health, tiersDoc = null, now = new Date(), plan = null, repoRoot = REPO_ROOT, storeFresh = null }) {
  assertValidTiersDoc(tiersDoc);
  const groupPlan = plan ?? loadGroupPlan(group, { repoRoot });
  const members = groupPlan.members;
  const nowMs = now.getTime();
  if (!supportsDueFilter(groupPlan)) {
    return { group: groupPlan.group, due: members.map((m) => m.slug), skipped: [], forced: null, quarantine: true };
  }
  const computed = computeTiers(health, allRosterMembers({ repoRoot }).map(healthKeyOf));
  const hasStore = (key) => (typeof storeFresh === 'function' ? Boolean(storeFresh(key)) : Boolean(storeFresh?.has?.(key)));
  const evaluated = members.map((member) => {
    const key = healthKeyOf(member);
    const entry = health?.crawlers?.[key];
    const tier = tierOf(key, tiersDoc, computed);
    const byStore = hasStore(key);
    const multiplier = byStore ? 1 : backoffMultiplier(entry, tiersDoc?.overrides?.[key]);
    const interval = Math.min(intervalHoursForTier(tier) * multiplier, BACKOFF_MAX_INTERVAL_HOURS) * HOUR_MS;
    const freshness = freshnessOf(entry);
    const cooldown = byStore ? null : cooldownUntil(entry);
    const ageMs = freshness === null ? Infinity : nowMs - freshness;
    const overdue = ageMs - (interval - DUE_SLACK_HOURS * HOUR_MS);
    const coolingDown = cooldown !== null && cooldown > nowMs;
    return { slug: member.slug, key, tier, multiplier, byStore, ageHours: Number.isFinite(ageMs) ? Math.round(ageMs / HOUR_MS) : null, overdue, coolingDown, due: overdue >= 0 && !coolingDown };
  });
  let due = evaluated.filter((item) => item.due).map((item) => item.slug);
  let forced = null;
  if (due.length === 0) {
    const candidates = evaluated.filter((item) => !item.coolingDown);
    const pool = candidates.length > 0 ? candidates : evaluated;
    forced = [...pool].sort((a, b) => b.overdue - a.overdue || (a.slug < b.slug ? -1 : 1))[0].slug;
    due = [forced];
  }
  const dueSet = new Set(due);
  return {
    group: groupPlan.group,
    due: members.filter((m) => dueSet.has(m.slug)).map((m) => m.slug),
    skipped: evaluated.filter((item) => !dueSet.has(item.slug)).map((item) => ({ slug: item.slug, tier: item.tier, ageHours: item.ageHours, reason: item.coolingDown ? 'cooldown' : (item.multiplier > 1 ? 'backoff' : 'not-due') })),
    forced,
    quarantine: false,
    ...(storeFresh ? { byStore: members.filter((m) => dueSet.has(m.slug) && evaluated.find((item) => item.slug === m.slug)?.byStore).map((m) => m.slug) } : {}),
  };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json' || arg === '--write' || arg === '--regen-tiers') out[arg.slice(2)] = true;
    else if (arg.startsWith('--')) { out[arg.slice(2)] = argv[i + 1]; i += 1; }
    else out._.push(arg);
  }
  return out;
}

export function main(argv, { healthPath = HEALTH_PATH, tiersPath = TIERS_PATH, out = (text) => process.stdout.write(text), storeFresh = null } = {}) {
  const args = parseArgs(argv);
  const now = args.now ? new Date(args.now) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error('invalid --now');
  const health = readJson(healthPath);
  const previous = fs.existsSync(tiersPath) ? readJson(tiersPath) : null;
  if (args['regen-tiers']) {
    const doc = regenerateTiers({ health, previous, now });
    const text = `${JSON.stringify(doc, null, 2)}\n`;
    if (args.write) fs.writeFileSync(tiersPath, text);
    else out(text);
    return 0;
  }
  if (!args.group) throw new Error('usage: crawler-wave-plan.mjs --group NN [--now ISO] [--json] | --regen-tiers [--write]');
  const result = planGroup({ group: normalizeGroup(args.group), health, tiersDoc: previous, now, storeFresh });
  if (args.json) out(`${JSON.stringify({ ...result, now: now.toISOString() }, null, 1)}\n`);
  else out(`${result.due.join(',')}\n`);
  return 0;
}

/**
 * I membri del gruppo con uno store residenziale completo e fresco (solo per il comando `--group`).
 * Import dinamico e fail-open: se il modulo o GCS non rispondono il piano resta quello di sempre.
 */
async function storeFreshForCli(argv) {
  const args = parseArgs(argv);
  if (!args.group || args['regen-tiers']) return null;
  try {
    const now = args.now ? new Date(args.now) : new Date();
    const groupPlan = loadGroupPlan(normalizeGroup(args.group));
    const { resolveStoreFreshKeys } = await import('../lib/workday-wave-store.mjs');
    const fresh = await resolveStoreFreshKeys({ keys: groupPlan.members.map(healthKeyOf), now });
    return fresh.size > 0 ? fresh : null;
  } catch (error) {
    console.error(`[wave-plan] store residenziale non letto, piano di sempre: ${error?.message || error}`);
    return null;
  }
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  try {
    const argv = process.argv.slice(2);
    const storeFresh = await storeFreshForCli(argv);
    process.exitCode = main(argv, { storeFresh });
  } catch (error) { console.error(error?.message || String(error)); process.exitCode = 2; }
}
