#!/usr/bin/env node
/**
 * Prospector stage 3 — EXPAND. The stage that makes coverage compound.
 *
 * Stages 1-2 find employers one at a time. This one finds them by the hundred:
 * for every platform the registry has confirmed, enumerate its tenants and file
 * each live one as an already-traced candidate — careers URL, vacancy count and
 * company name all come straight off the tenant page, so nothing has to be
 * resolved or guessed.
 *
 * The economics are the whole point of the loop. Writing one family extractor
 * for a vendor costs the same as writing one bespoke crawler for one employer,
 * and buys every tenant that vendor has. The tenants are, by construction, the
 * employers nobody else indexes: a company big enough to run its own careers
 * infrastructure does not rent a subdomain.
 *
 * Name seeds. The slug enumerator turns employer names we already hold into
 * candidate tenant ids (`Acme Trasporti SA` -> `acmetrasporti`). Dead
 * candidates are the best seeds of all — we know the employer exists and we
 * failed to place it, which is exactly the case a tenant probe resolves.
 *
 * Usage:
 *   node scripts/prospect-expand.mjs                     # every confirmed platform
 *   node scripts/prospect-expand.mjs --platform=example.com
 *   node scripts/prospect-expand.mjs --platforms=2 --max-probe=200
 */
import {
  loadRegistry,
  saveRegistry,
  enumerablePlatforms,
  enumerablePathTenantPlatforms,
  recordExpansionAttempt,
  recordExpansionResult,
  seedCuratedTenants,
} from './lib/prospector/platform-registry.mjs';
import { loadCandidates, saveCandidates, upsertCandidate, setStatus, statusCounts, startLedgerPhase, finishLedgerPhase } from './lib/prospector/candidate-store.mjs';
import { enumerateTenants, probeTenant } from './lib/prospector/tenant-enum.mjs';
import { loadCoverage, isCovered } from './lib/prospector/coverage.mjs';
import { registrableDomain, tenantLabel } from './lib/prospector/registrable.mjs';
import { assertKnownFlags } from './lib/prospector/cli-flags.mjs';

const argv = process.argv.slice(2);
// `--dry-run` e' riconosciuto letteralmente: un refuso (`--dryrun`, `-n`) non
// e' un flag diverso, e' nessun flag, e la corsa scrive davvero.
assertKnownFlags(argv, {
  booleans: ['dry-run'],
  valued: ['platform', 'platforms', 'shared-platforms', 'max-probe'],
});
const arg = (n, d) => { const h = argv.find((a) => a.startsWith(`--${n}=`)); return h ? h.slice(n.length + 3) : d; };
const flag = (n) => argv.includes(`--${n}`);

const onlyPlatform = arg('platform', '');
const maxPlatforms = Number(arg('platforms', 3));
const maxSharedPlatforms = Number(arg('shared-platforms', 1));
const maxProbe = Number(arg('max-probe', 250));
const dryRun = flag('dry-run');
startLedgerPhase('expand', { dryRun });

const registry = loadRegistry();
seedCuratedTenants(registry);
const store = loadCandidates();
const coverage = loadCoverage();
const applicationTenants = new Set(Object.values(store.candidates)
  .filter((candidate) => candidate.trailVia === 'seco_apply_tenant' && candidate.tenantHost)
  .map((candidate) => candidate.tenantHost));

// Probe the curated candidate once and reuse its result in this pass. Normal
// enumeration takes over in subsequent passes after a positive observation.
const breezy = registry.platforms['breezy.hr'];
let breezyProbe = null;
if ((!onlyPlatform || onlyPlatform === 'breezy.hr') && maxPlatforms > 0 && maxProbe > 0
  && breezy?.status === 'candidate') {
  try {
    breezyProbe = await probeTenant('microhabitat.breezy.hr');
    if (breezyProbe.live && breezyProbe.vacancyCount > 0) breezy.status = 'confirmed';
  } catch (error) {
    console.warn(`Breezy seed probe unavailable: ${String(error?.message || error).slice(0, 100)}`);
  }
}

const targets = onlyPlatform
  ? [registry.platforms[registrableDomain(onlyPlatform)]].filter(Boolean)
  : [
    ...enumerablePlatforms(registry).slice(0, maxPlatforms),
    ...enumerablePathTenantPlatforms(registry).slice(0, maxSharedPlatforms),
  ].filter((platform, index, all) => all.findIndex((item) => item.domain === platform.domain) === index);

if (!targets.length) {
  console.log('Nessuna piattaforma confermata da espandere. Serve prima uno stadio TRACE.');
  finishLedgerPhase(dryRun ? 'dry_run' : 'no_targets', { inputCount: 0, successCount: 0 });
  if (!dryRun) saveRegistry(registry);
  process.exit(0);
}

console.log('═══ Prospector · EXPAND ═══');
console.log(`piattaforme da espandere: ${targets.map((p) => `${p.domain}[${p.status}]`).join(', ')}\n`);

// Seed the slug prober with every employer name we know of but could not place.
const seeds = Object.values(store.candidates)
  .filter((c) => c.status === 'dead' || c.status === 'new')
  .map((c) => c.name)
  .filter(Boolean);
console.log(`semi per la sonda slug: ${seeds.length} nomi di datori non ancora collocati\n`);

let filed = 0;
let covered = 0;
let unidentified = 0;

for (const platform of targets) {
  // Una piattaforma che esplode non deve costare le altre, ne' il lavoro gia'
  // fatto in questo giro: l'enumerazione parla con vendor arbitrari e con due
  // servizi esterni (indice web, log dei certificati) che rispondono come
  // vogliono.
  // Mark the attempt before any network call. An empty or failing vendor must
  // still yield the next run's budget to the rest of the confirmed registry.
  const expansionAt = new Date().toISOString();
  recordExpansionAttempt(platform, expansionAt);
  let res;
  try {
    res = platform === breezy && breezyProbe?.live ? {
      discovered: [breezyProbe.host], live: [breezyProbe],
      byMethod: { curated: 1 }, outcome: 'complete',
    } : await enumerateTenants(platform, {
      nameSeeds: seeds,
      maxProbe,
      probeOffset: platform.expansionProbeOffset || 0,
      retryHosts: platform.expansionRetryHosts || [],
    });
  } catch (err) {
    recordExpansionResult(platform, { outcome: 'unavailable' }, expansionAt);
    console.log(`${platform.domain}: enumerazione fallita — ${(err instanceof Error ? err.message : String(err)).slice(0, 120)}`);
    continue;
  }
  recordExpansionResult(platform, res, expansionAt);
  const live = res.live;
  platform.tenantCount = Math.max(platform.tenantCount || 0, live.length);
  console.log(`${platform.domain}: ${res.discovered.length} host candidati (${JSON.stringify(res.byMethod)}) → ${live.length} tenant VIVI; esito=${res.outcome}, fonti=${JSON.stringify(res.sourceOutcomes)}`);

  for (const t of live) {
    // TRACE has already verified and filed these exact ATS tenants against
    // their SECO employer. Enumeration may independently rediscover them.
    if (applicationTenants.has(t.host)) { covered++; continue; }
    const label = tenantLabel(t.host);
    const cand = {
      name: t.company || label,
      domain: undefined,
      tenantHost: t.host,
      platform: platform.domain,
      careersUrl: t.url,
      vacancyCount: t.vacancyCount,
      vacancySignals: t.signals,
      country: 'CH',
    };
    // `sourceHost` and not `domain`: the tenant host is where we READ the
    // vacancies, not the employer's own domain. Handing it to `domain` would put
    // it through the registrable-domain fold and let one Umantis tenant stand in
    // for every other. Omitting it entirely — which is what this call did until
    // 2026-08-25 — is how `recruitingapp-2761.umantis.com` got promoted a second
    // time as "EOC candiDati Posizioni", the tenant's own page title, alongside
    // the EOC crawler that had been reading that exact host for months.
    if (isCovered(coverage, { name: cand.name, key: label, sourceHost: cand.tenantHost }).covered) { covered++; continue; }
    const upsert = upsertCandidate(store, { ...cand, key: `${label}@${platform.domain}` }, `tenant:${platform.domain}`);
    if (upsert.rejected || !upsert.key) {
      unidentified++;
      console.log(`    - identità non verificata: ${String(t.company || label).slice(0, 40).padEnd(42)} ${t.host}`);
      continue;
    }
    const { key, created } = upsert;
    // A tombstone may intentionally prevent recreating a candidate. Do not
    // issue a status update unless the upsert left a live record to update.
    if (!store.candidates[key]) continue;
    // Tenants arrive already traced — the platform handed us the careers URL.
    // upsertCandidate stores the identity-filtered data. Refresh only the safe
    // probe fields here: the raw name can be a generic path-host label such as
    // "jobs", and must not overwrite a path-based fallback identity.
    const probePatch = {
      careersUrl: cand.careersUrl,
      tenantHost: cand.tenantHost,
      platform: cand.platform,
      vacancyCount: cand.vacancyCount,
      vacancySignals: cand.vacancySignals,
      country: cand.country,
    };
    setStatus(store, key, 'traced', probePatch);
    if (created) {
      filed++;
      console.log(`    + ${String(t.company || label).slice(0, 40).padEnd(42)} ${t.host.padEnd(38)} ${t.vacancyCount} annunci`);
    }
  }
  if (live.length && platform.status === 'candidate') platform.status = 'confirmed';
}

console.log(`\nnuovi datori dai tenant: ${filed}   già coperti: ${covered}   identità non verificate: ${unidentified}`);
console.log(`coda: ${JSON.stringify(statusCounts(store))}`);
if (dryRun) console.log('\n--dry-run: niente scritto.');
else { saveCandidates(store); saveRegistry(registry); console.log('\nstato salvato.'); }
finishLedgerPhase(dryRun ? 'dry_run' : 'complete', {
  inputCount: targets.length,
  successCount: filed,
  retryCount: covered,
});
