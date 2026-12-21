#!/usr/bin/env node
/** Reconcile a committed candidate snapshot in memory and exercise the resolver
 * dispatch with a stub. Does not read credentials, visit sites or write files.
 */
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { assertKnownFlags } from './lib/prospector/cli-flags.mjs';
import { normalizeCompanyName } from './lib/prospector/coverage.mjs';
import { employerNameCanton } from './lib/prospector/employer-identity.mjs';
import { indexNominalEmployers, reconcileEmployerRegistry, shareEmployerResolver } from './lib/prospector/employer-registry.mjs';

import { isTraceRetryDue, traceDiscoveryCandidate } from './lib/prospector/candidate-store.mjs';
import { applicationDomainHints, employerDomainLookupInput, indexApplicationHostOwners } from './lib/prospector/trace-candidate.mjs';

const argv = process.argv.slice(2);
assertKnownFlags(argv, {
  booleans: ['assert-idempotent', 'assert-no-duplicate-resolution'], valued: ['ref'],
});
const ref = argv.find(arg => arg.startsWith('--ref='))?.slice('--ref='.length) || 'origin/main';
const snapshot = (path) => JSON.parse(execFileSync(
  'git', ['show', `${ref}:${path}`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
));
const store = snapshot('data/prospector/candidates.json');
const { platforms } = snapshot('data/prospector/platforms.json');
const now = Date.parse(store.updatedAt);
assert(Number.isFinite(now), 'Timestamp snapshot non valido');
const rows = Object.entries(store.candidates);
const unsecured = rows.filter(([, c]) => c.status === 'new' && c.sources?.[0] === 'seco' && !c.domain);
const names = new Set(unsecured.map(([, c]) => normalizeCompanyName(c.name)).filter(name => name && !/^[\d ]+$/.test(name)));
const buckets = new Map();
for (const [, candidate] of unsecured) {
  const bucket = employerNameCanton(candidate);
  if (bucket) buckets.set(bucket, (buckets.get(bucket) || 0) + 1);
}

const nominal = indexNominalEmployers(store);
const storeBeforeBytes = Buffer.byteLength(JSON.stringify(store, null, 2));
const before = JSON.stringify({ candidates: store.candidates, candidateAliases: store.candidateAliases });
const registry = reconcileEmployerRegistry(store, platforms, now);
assert.equal(JSON.stringify({ candidates: store.candidates, candidateAliases: store.candidateAliases }), before);
const addedJsonBytes = Buffer.byteLength(JSON.stringify(store, null, 2)) - storeBeforeBytes;
const first = JSON.stringify(store.employerRegistry);
const second = reconcileEmployerRegistry(store, platforms, now);
const idempotent = JSON.stringify(store.employerRegistry) === first;
if (argv.includes('--assert-idempotent')) assert(idempotent);

let calls = 0;
const attempts = new Map();
const share = shareEmployerResolver(second, async (input) => {
  calls++;
  const domain = second.knownDomains.get(input.identity) || 'synthetic-employer.example';
  return { domain, evidence: ['synthetic-replay'] };
}, {
  now: () => now,
  observe: ({ identity, outcome }) => {
    if (outcome === 'resolved') attempts.set(identity, (attempts.get(identity) || 0) + 1);
  },
});
let exercised = 0;
let seats = 0;
for (const [identity, record] of Object.entries(second.records)) {
  if (record.keys.length < 2) continue;
  const prior = calls;
  seats += record.keys.length;
  exercised++;
  delete record.positive;
  await Promise.all(record.keys.map((key) => share({ key }, { identity })));
  if (argv.includes('--assert-no-duplicate-resolution')) {
    assert.equal(calls - prior, 1, `Risoluzioni duplicate: ${identity}`);
  }
}
const owners = indexApplicationHostOwners(Object.values(store.candidates));
const unknown = rows.filter(([key, c]) => c.status === 'new' && !c.domain && !second.byCandidate.has(key)
  && isTraceRetryDue(c, now) && !traceDiscoveryCandidate(c).careersUrl);
let exactCalls = 0;
let exactReuses = 0;
const query = shareEmployerResolver(second, async () => {
  exactCalls++;
  return { domain: null, retryable: true };
}, {
  now: () => now,
  queryScope: () => ['offline'],
  observe: ({ outcome }) => { if (outcome === 'reused') exactReuses++; },
});
for (const [key, raw] of unknown) {
  const candidate = { ...traceDiscoveryCandidate(raw), key };
  const input = employerDomainLookupInput(candidate, applicationDomainHints(candidate, owners, { platforms }));
  await query(candidate, input);
}
assert.equal(exactCalls + exactReuses, unknown.length);
const repeated = [...buckets.values()].filter(count => count > 1);
console.log(JSON.stringify({
  ref,
  snapshotUpdatedAt: store.updatedAt,
  candidateRowsPreserved: rows.length,
  unsecuredSecoRows: unsecured.length,
  nominalGroups: names.size,
  nameCantonBuckets: buckets.size,
  provisionalBuckets: nominal.size,
  provisionalSeatReferences: [...nominal.values()].reduce((count, keys) => count + keys.length, 0),
  addedJsonBytes,
  repeatedBuckets: repeated.length,
  rowsInRepeatedBuckets: repeated.reduce((a, b) => a + b, 0),
  establishedIdentities: Object.keys(second.records).length,
  establishedSecoWithoutDomain: unsecured.filter(([key]) => second.byCandidate.has(key)).length,
  conflictingGroups: second.conflictingGroups,
  multiSeatIdentitiesExercised: exercised,
  seatsExercised: seats,
  simulatedResolverCalls: calls,
  duplicateCalls: [...attempts.values()].reduce((total, count) => total + count - 1, 0),
  unconfirmedQueryCandidates: unknown.length,
  unconfirmedStubCalls: exactCalls,
  identicalUnconfirmedQueriesReused: exactReuses,
  idempotent,
}, null, 2));
