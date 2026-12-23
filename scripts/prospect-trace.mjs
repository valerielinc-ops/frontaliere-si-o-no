#!/usr/bin/env node
/**
 * Prospector stage 2 — TRACE.
 *
 * Takes `new` candidates and answers one question each: where does this
 * employer actually publish its vacancies?
 *
 *   name only        -> guess-and-verify a domain (domain-resolve)
 *   domain known     -> follow the careers trail two hops (careers-trail)
 *   third-party host -> record a platform sighting; two unrelated employers on
 *                       one host promote it to `confirmed`, which is what
 *                       unlocks tenant enumeration in stage 3
 *   own site only    -> mark self-hosted; it needs a bespoke crawler
 *   nothing          -> `dead`, with the reason kept in the ledger
 *
 * This stage is the only one that visits employer sites, so it carries the
 * politeness budget: one request per host per second, robots.txt honoured,
 * and a hard cap per run.
 *
 * Usage:
 *   node scripts/prospect-trace.mjs --limit=40
 *   node scripts/prospect-trace.mjs --key=acme-trasporti.ch
 *   node scripts/prospect-trace.mjs --source=osm --limit=150
 *   node scripts/prospect-trace.mjs --limit=20 --dry-run
 */
import {
  appendLedger,
  loadCandidates,
  saveCandidates,
  setStatus,
  byStatus,
  isTraceRetryDue,
  discoveryNoiseReason,
  traceDiscoveryCandidate,
  NO_CAREERS_REASON,
  NO_CAREERS_RECHECK_BATCH,
  reviveStaleNoCareersCandidates,
  reviveUnresolvedDomainCandidates,
  statusCounts,
  startLedgerPhase,
  finishLedgerPhase,
  resolveCandidateKey,
} from './lib/prospector/candidate-store.mjs';
import { reconcileEmployerRegistry, scheduleEmployerTraceRetry, shareEmployerResolver } from './lib/prospector/employer-registry.mjs';
import { enrichRegisteredEmployers } from './lib/prospector/sources/registered-employers.mjs';
import { resolveDomain, withOvertureObservation } from './lib/prospector/domain-resolve.mjs';
import { loadRegistry, saveRegistry, observePlatform } from './lib/prospector/platform-registry.mjs';
import { registrableDomain } from './lib/prospector/registrable.mjs';
import { loadCoverage } from './lib/prospector/coverage.mjs';
import { mapPool } from './lib/prospector/polite-fetch.mjs';
import {
  CONCURRENCY,
  GOOGLE_PLACES_USAGE_PATH,
  PROSPECTOR_GOOGLE_PLACES_LIMIT,
} from './lib/prospector/config.mjs';
import { assertKnownFlags } from './lib/prospector/cli-flags.mjs';
import {
  parseTraceLimit,
  prioritizeTraceCandidates,
  summarizeLaneOutcomes,
  summarizeTraceSelection,
  traceLane,
} from './lib/prospector/trace-priority.mjs';
import { loadSourceYields } from './lib/prospector/source-yield.mjs';
import { createAttemptObserver, traceAttemptOutcome } from './lib/prospector/attempt-telemetry.mjs';
import { applicationDomainHints, attributableTraceHosts, indexApplicationHostOwners, planApplicationTenantPrepass, traceWithApplicationTenant } from './lib/prospector/trace-candidate.mjs';
import { isUnnamedDiscoveryTenant } from './lib/prospector/discovery-tenants.mjs';
import { createPersistentGooglePlacesBudget } from './lib/google-places-budget.mjs';
import {
  appendDiscoveryHealth,
  recordDomainResolverOutcome,
  startDiscoveryHealthRun,
} from './lib/prospector/source-health.mjs';

const argv = process.argv.slice(2);
// `--dry-run` e' riconosciuto letteralmente: un refuso (`--dryrun`, `-n`) non
// e' un flag diverso, e' nessun flag, e la corsa scrive davvero.
assertKnownFlags(argv, { booleans: ['dry-run'], valued: ['key', 'limit', 'source'] });
const arg = (n, d) => { const h = argv.find((a) => a.startsWith(`--${n}=`)); return h ? h.slice(n.length + 3) : d; };
const flag = (n) => argv.includes(`--${n}`);

const limit = parseTraceLimit(arg('limit', undefined), 40);
const onlyKey = arg('key', '');
const onlySource = arg('source', '');
const dryRun = flag('dry-run');
startLedgerPhase('trace', { dryRun });

const store = loadCandidates();
const registry = loadRegistry();
const applicationHostOwners = indexApplicationHostOwners(Object.values(store.candidates));
const knownDomainOwners = new Map();
for (const candidate of Object.values(store.candidates)) {
  const domain = candidate?.domain ? registrableDomain(candidate.domain) : null;
  if (!domain || !candidate?.name) continue;
  const owners = knownDomainOwners.get(domain) || new Set();
  owners.add(candidate.name);
  knownDomainOwners.set(domain, owners);
}
const googlePlacesBudget = createPersistentGooglePlacesBudget({
  file: GOOGLE_PLACES_USAGE_PATH,
  checkedAt: new Date().toISOString(),
  monthlyLimit: PROSPECTOR_GOOGLE_PLACES_LIMIT,
  enabled: Boolean(process.env.GOOGLE_MAPS_API_KEY) && !dryRun,
});
function exactResolverScope(options) {
  // TRACE always supplies the same owner index, Places key and budget object.
  // If a new caller-specific option appears, skip the exact-query cache until
  // its effect on the resolver is represented here.
  if (Object.keys(options || {}).length !== 1) return null;
  const places = options.googlePlaces;
  if (!places || Object.keys(places).length !== 3
    || places.apiKey !== process.env.GOOGLE_MAPS_API_KEY || places.budget !== googlePlacesBudget
    || places.knownDomainOwners !== knownDomainOwners) return null;
  return ['trace', googlePlacesBudget.month, googlePlacesBudget.reason()];
}
const resolverHealth = startDiscoveryHealthRun({ phase: 'trace' });

const rechecked = onlyKey || onlySource || dryRun ? [] : reviveStaleNoCareersCandidates(store);
const retriedDomains = onlyKey || onlySource || dryRun ? [] : reviveUnresolvedDomainCandidates(store);

const now = Date.now();
const due = onlyKey ? [] : byStatus(store, 'new')
  .filter((c) => isTraceRetryDue(c, now))
  .filter((c) => !onlySource || (c.sources || []).includes(onlySource))
  .map(traceDiscoveryCandidate);
const sourceYields = onlyKey ? {} : loadSourceYields(store, { now });
const queue = onlyKey
  // Manual --key intentionally bypasses automatic retry cooldown/evidence suppression.
  ? [store.candidates[resolveCandidateKey(store, onlyKey)]]
    .filter((candidate) => candidate && !discoveryNoiseReason(candidate))
    .map(traceDiscoveryCandidate)
  // Prefer direct careers URLs, known employer domains and recent SECO
  // observations; reserve a weighted share for weaker fallback candidates.
  : prioritizeTraceCandidates(due, limit, now, sourceYields);
// Fixed here: the registry prepass and the verdicts change the fields a lane is read from.
const lanes = queue.map(traceLane);

console.log('═══ Prospector · TRACE ═══');
if (rechecked.length) console.log(`ricontrollo periodico: ${rechecked.length} siti senza pagina carriere (max ${NO_CAREERS_RECHECK_BATCH} per run)`);
if (retriedDomains.length) console.log(`nuovo generatore di domini: ${retriedDomains.length} candidati rimessi in coda`);
console.log(`in coda: ${queue.length} candidati (di ${byStatus(store, 'new').length} nuovi)\n`);
if (!onlyKey) {
  const { starved, ...selection } = summarizeTraceSelection(due, queue, limit);
  console.log(`Resa per fonte: ${JSON.stringify(sourceYields)}`);
  console.log(`Selezione TRACE: ${JSON.stringify(selection)}`);
  if (starved.length) console.warn(`::warning::TRACE: nessun posto per ${starved.join(', ')}, che hanno candidati pronti`);
  if (selection.freeSlots) console.warn(`::warning::TRACE: ${selection.freeSlots} posti liberi, i primi tentativi sono finiti e le riprove sono al tetto`);
  if (selection.restQuotaDeficit) console.warn(`::warning::TRACE: ${selection.restQuotaDeficit} posti in meno del previsto ai cantoni fuori confine`);
}

if (!dryRun && !onlyKey && !onlySource) {
  const counts = await enrichRegisteredEmployers(queue);
  appendLedger({ eventType: 'employer_registration_prepass', at: new Date().toISOString(), ...counts });
}
const employerRegistry = reconcileEmployerRegistry(store, registry.platforms);
// A bounded prepass uses the EXPAND probe and the existing TRACE batch.
const tenantPrepass = planApplicationTenantPrepass(queue, Object.values(store.candidates), registry, employerRegistry);
const discoveryTenants = queue.filter(isUnnamedDiscoveryTenant).length;
const coverage = tenantPrepass.selected.size || discoveryTenants ? loadCoverage() : null;
const observeTrace = createAttemptObserver('trace', appendLedger, { dryRun });
const durations = queue.map(() => 0);
const { result: results, metrics: overtureMetrics } = await withOvertureObservation(
  process.env.PROSPECTOR_OVERTURE_INDEX_PATH,
  async (observeOverture) => {
    const resolve = observeOverture
      ? (employer, options) => resolveDomain(employer, { ...options, observeOverture })
      : resolveDomain;
    const employerResolve = shareEmployerResolver(employerRegistry, resolve, {
      manual: Boolean(onlyKey),
      queryScope: exactResolverScope,
      observe: ({ exactQuery, ...event }) => appendLedger({
        ...event, eventType: exactQuery ? 'employer_query' : 'employer_resolution', at: new Date().toISOString(),
      }),
    });
    const traceOne = (c, lane) => observeTrace(() => traceWithApplicationTenant(c, {
      resolveDomain: (input, options) => employerResolve(c, observeOverture ? { ...input, country: c.country } : input, options),
      applicationTenant: tenantPrepass.selected.get(c.key)?.tenant,
      inheritedApplicationTenant: tenantPrepass.selected.get(c.key)?.inherited,
      registry,
      coverage,
      googlePlaces: {
        apiKey: process.env.GOOGLE_MAPS_API_KEY,
        budget: googlePlacesBudget,
      },
      knownDomainOwners,
      applyDomainHints: applicationDomainHints(c, applicationHostOwners, registry),
    }), traceAttemptOutcome, { lane });
    return mapPool(queue, CONCURRENCY, async (c, index) => {
      const started = performance.now();
      try {
        return await traceOne(c, lanes[index]);
      } finally {
        durations[index] = performance.now() - started;
      }
    });
  },
);
if (overtureMetrics) {
  console.log(`Indice Overture TRACE: ${JSON.stringify(overtureMetrics)}`);
  if (!dryRun) appendLedger({ eventType: 'overture_trace', at: new Date().toISOString(), ...overtureMetrics });
}

let traced = 0;
let applicationDomainsVerified = 0;
let applicationTenantsVerified = 0;
let inheritedTenantsVerified = 0;
let discoveryTenantsVerified = 0;
let dead = 0;
let deferred = 0;
let platformHits = 0;
const promoted = [];

for (const r of results) {
  if (!r) continue;
  const { c } = r;
  const stored = store.candidates[c.key];
  const documentSignal = c === stored ? {} : { discoveryDocumentUrl: c.discoveryDocumentUrl };
  if (r.verdict === 'application_tenant' || r.verdict === 'discovery_tenant') {
    if (store.candidates[c.key]?.status !== 'new') continue;
    setStatus(store, c.key, 'traced', {
      ...r.tenantPatch,
      ...documentSignal,
      reason: null,
      traceRetryable: null,
      traceRetryAt: null,
    });
    traced++;
    if (r.verdict === 'discovery_tenant') discoveryTenantsVerified++;
    else if (r.tenantPatch.employerTenantInherited) inheritedTenantsVerified++;
    else applicationTenantsVerified++;
    continue;
  }
  if (r.resolution?.source === 'seco_apply_host') applicationDomainsVerified++;
  if (r.resolution?.googlePlaces) {
    recordDomainResolverOutcome(resolverHealth, 'google_places', r.resolution.googlePlaces);
  }
  if (r.resolution?.triedHints?.length) {
    store.candidates[c.key].emailDomainHintsTried = [
      ...new Set([...(c.emailDomainHintsTried || []), ...r.resolution.triedHints]),
    ];
  }
  if (r.verdict === 'retry') {
    deferred++;
    setStatus(store, c.key, 'new', scheduleEmployerTraceRetry(stored, r.reason, r.resolution?.employerRetryAt));
    console.log(`  ↻ ${String(c.name || c.key).slice(0, 32).padEnd(34)} ${r.reason} — riprovo dopo ${store.candidates[c.key].traceRetryAt}`);
    continue;
  }
  if (r.verdict === 'dead') {
    dead++;
    setStatus(store, c.key, 'dead', {
      reason: r.reason,
      ...(r.reason === NO_CAREERS_REASON ? { noCareersVerdictAt: new Date().toISOString() } : {}),
      traceRetryable: false,
      domain: r.domain || undefined,
      traceRetryAt: null,
    });
    continue;
  }
  traced++;
  const hosts = r.trail.externalHosts;
  // Without an independently known employer domain the outlink is observable,
  // but cannot safely become an employer-to-platform registry sighting.
  const attributableHosts = attributableTraceHosts(r);
  for (const h of attributableHosts) {
    platformHits++;
    const { platform, promoted: justPromoted } = observePlatform(registry, {
      tenantHost: h.host,
      employerDomain: r.domain,
      note: `careers outlink, score ${h.score}`,
    });
    if (justPromoted && platform) promoted.push(platform.domain);
  }
  const best = attributableHosts.slice().sort((a, b) => b.score - a.score)[0];
  setStatus(store, c.key, 'traced', {
    ...documentSignal,
    domain: r.domain,
    ...(r.resolution?.placeId ? { googlePlaceId: r.resolution.placeId } : {}),
    domainEvidence: r.resolution?.evidence,
    careersUrl: best?.url || r.trail.careersUrls[0],
    careersUrls: r.trail.careersUrls,
    platform: best ? registrableDomain(best.host) : null,
    tenantHost: best?.host || null,
    vacancyCount: best?.vacancyCount ?? 0,
    vacancySignals: best?.signals,
    selfHosted: r.selfHosted,
    trailVia: r.trail.via,
    reason: null,
    traceRetryable: null,
    traceRetryAt: null,
  });
  const tag = best
    ? `${best.host} (score ${best.score.toFixed(1)}, ${best.vacancyCount} annunci)`
    : (!r.domain && hosts.length ? 'carriere raggiunte; datore non verificato' : 'sito proprio');
  console.log(`  ✓ ${String(c.name).slice(0, 32).padEnd(34)} ${String(r.domain || 'dominio non verificato').padEnd(26)} → ${tag}`);
}

console.log(`\ntracciati: ${traced}   rimandati: ${deferred}   esauriti: ${dead}   sightings piattaforma: ${platformHits}`);
const laneOutcomes = summarizeLaneOutcomes(lanes, results, durations);
console.log(`Esito per corsia: ${JSON.stringify(laneOutcomes)}`);
if (!dryRun) appendLedger({ eventType: 'trace_lanes', at: new Date().toISOString(), lanes: laneOutcomes });
console.log(`Domini verificati da host SECO: ${applicationDomainsVerified}`);
console.log(`Tenant verificati da host SECO: ${applicationTenantsVerified}/${tenantPrepass.selected.size - tenantPrepass.inheritedSelected} candidati selezionati`);
console.log(`Tenant verificati dall'indice web: ${discoveryTenantsVerified}/${discoveryTenants} candidati selezionati`);
const tenantMetrics = {
  proposed: tenantPrepass.inheritedProposed,
  verified: inheritedTenantsVerified,
  rejected: tenantPrepass.inheritedSelected - inheritedTenantsVerified,
  saturated: tenantPrepass.inheritedProposed - tenantPrepass.inheritedSelected,
};
console.log(`Tenant ATS da registro datori: ${JSON.stringify(tenantMetrics)}`);
if (!dryRun) appendLedger({ eventType: 'employer_tenant_prepass', at: new Date().toISOString(), ...tenantMetrics });
console.log(`Google Places: ${googlePlacesBudget.requests}/${googlePlacesBudget.monthlyLimit} richieste riservate${googlePlacesBudget.reason() ? ` · ${googlePlacesBudget.reason()}` : ''}`);
if (promoted.length) console.log(`PIATTAFORME PROMOSSE a confirmed: ${[...new Set(promoted)].join(', ')}`);
const conf = Object.values(registry.platforms).filter((p) => p.status !== 'candidate' && p.status !== 'rejected');
console.log(`registro: ${Object.keys(registry.platforms).length} piattaforme, ${conf.length} azionabili`);
console.log(`coda: ${JSON.stringify(statusCounts(store))}`);

if (dryRun) console.log('\n--dry-run: niente scritto.');
else {
  appendDiscoveryHealth(resolverHealth);
  saveCandidates(store);
  saveRegistry(registry);
  console.log('\nstato salvato.');
}
finishLedgerPhase(dryRun ? 'dry_run' : 'complete', {
  inputCount: queue.length,
  successCount: traced,
  retryCount: deferred + dead,
});
