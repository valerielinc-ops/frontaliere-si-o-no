import { createHash } from 'node:crypto';
import { scheduleTraceRetry } from './candidate-store.mjs';
import {
  corroboratedEmployerDomain, employerNameCanton, employerRegistration, verifiedUidEvidence,
} from './employer-identity.mjs';
import { NON_PLATFORM_HOSTS } from './config.mjs';
import { verifiedEmployerDomain } from './platform-registry.mjs';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function candidateIdentity(candidate, platforms) {
  const registration = employerRegistration(candidate);
  if (registration) return registration;
  const bucket = employerNameCanton(candidate);
  const domain = corroboratedEmployerDomain(candidate, platforms);
  if (bucket && domain && !NON_PLATFORM_HOSTS.has(domain)) return `domain:${bucket}:${domain}`;
  // P1 explicitly verifies this tenant against the source name. Retain the
  // complete tenant coordinate (including the path on shared hosts).
  if (bucket && candidate.trailVia === 'seco_apply_tenant' && candidate.tenantHost) {
    return `tenant:${bucket}:${candidate.tenantHost}`;
  }
  const proof = verifiedUidEvidence(candidate);
  return proof ? `uid:${proof.uid}` : '';
}

function future(at, now) {
  return Number.isFinite(Date.parse(at)) && Date.parse(at) > now;
}

/** Provisional index for discovery joins. Rebuild from current rows so a
 * settled alias or changed seat never leaves a second persisted reference. */
export function indexNominalEmployers(store) {
  const nominal = new Map();
  for (const [key, candidate] of Object.entries(store.candidates)) {
    if (candidate.status !== 'new' || !candidate.sources?.includes('seco') || candidate.domain) continue;
    const bucket = employerNameCanton(candidate);
    if (!bucket || /^[0-9 ]+@/.test(bucket)) continue;
    if (!nominal.has(bucket)) nominal.set(bucket, []);
    nominal.get(bucket).push(key);
  }
  return nominal;
}

/** Reconcile memberships without writing to candidates, aliases or ads. */
export function reconcileEmployerRegistry(store, platforms, now = Date.now()) {
  const groups = new Map();
  for (const [key, candidate] of Object.entries(store.candidates)) {
    if (['dead', 'rejected'].includes(candidate.status)) continue;
    const identity = candidateIdentity(candidate, platforms);
    if (!identity) continue;
    if (!groups.has(identity)) groups.set(identity, []);
    groups.get(identity).push([key, candidate]);
  }

  const byCandidate = new Map();
  const records = {};
  const knownDomains = new Map();
  let conflictingGroups = 0;
  for (const [identity, members] of groups) {
    const domains = new Set(members.map(([, candidate]) => verifiedEmployerDomain(candidate.domain)).filter(Boolean));
    if (domains.size > 1) {
      conflictingGroups++;
      continue;
    }
    if (domains.size) knownDomains.set(identity, [...domains][0]);
    const previous = store.employerRegistry?.records?.[identity];
    const positive = previous?.positive;
    const domain = verifiedEmployerDomain(positive?.result?.domain);
    const validPositive = domain && !platforms?.[domain] && !NON_PLATFORM_HOSTS.has(domain)
      && (!domains.size || domains.has(domain)) && future(positive.until, now);
    const keys = members.map(([key]) => key).sort();
    for (const key of keys) byCandidate.set(key, identity);
    records[identity] = {
      keys,
      ...(validPositive ? { positive } : {}),
      negatives: Object.fromEntries(Object.entries(previous?.negatives || {})
        .filter(([, negative]) => future(negative?.until, now))),
    };
  }

  store.employerRegistry = { version: 1, records };
  return { byCandidate, records, knownDomains, platforms, conflictingGroups };
}

/**
 * Serialize one identity's independent domain lookups. A positive can serve
 * its other seats. A negative applies only to the exact resolver input and
 * expires with the initiating candidate's existing retry policy.
 */
export function shareEmployerResolver(registry, resolve, {
  now = Date.now, observe = () => {}, manual = false,
  queryScope = (options) => Object.keys(options || {}).length ? null : [],
} = {}) {
  const inFlight = new Map();
  const exactQueries = new Map();

  const resolveUnconfirmed = async (candidate, input, options, scope) => {
    const fingerprint = digest([input, candidate.sources, candidate.country, candidate.canton, scope]);
    if (exactQueries.has(fingerprint)) {
      const { domain, evidence, retryable, triedHints } = await exactQueries.get(fingerprint);
      observe({ exactQuery: true, evidenceFingerprint: fingerprint, outcome: 'reused' });
      return { domain, evidence, retryable, triedHints };
    }
    const pending = Promise.resolve().then(() => resolve(input, options));
    exactQueries.set(fingerprint, pending);
    try {
      const result = await pending;
      observe({ exactQuery: true, evidenceFingerprint: fingerprint, outcome: result.domain ? 'resolved' : 'unresolved' });
      return result;
    } catch (error) {
      exactQueries.delete(fingerprint);
      throw error;
    }
  };

  return async (candidate, input, options) => {
    if (manual) return resolve(input, options);
    const scope = queryScope(options);
    if (scope === null) return resolve(input, options);
    const identity = registry.byCandidate.get(candidate.key);
    if (!identity) return resolveUnconfirmed(candidate, input, options, scope);
    const record = registry.records[identity];
    const fingerprint = digest([input, candidate.sources, candidate.country, candidate.canton, scope]);
    const reused = (entry, window) => {
      observe({ identity, window, evidenceFingerprint: fingerprint, retryAt: entry.until, outcome: 'reused' });
      return { ...entry.result, employerRetryAt: entry.result.domain ? undefined : entry.until };
    };

    while (true) {
      if (future(record.positive?.until, now())) return reused(record.positive, record.positive.window);
      const negative = record.negatives[fingerprint];
      if (future(negative?.until, now())) return reused(negative, `${fingerprint}:${negative.at}`);
      const pending = inFlight.get(identity);
      if (!pending) break;
      await pending;
    }

    const atMs = now();
    const at = new Date(atMs).toISOString();
    const window = `${fingerprint}:${at}`;
    let resolution;
    const pending = Promise.resolve().then(async () => {
      try {
        resolution = await resolve(input, options);
        const reportedDomain = verifiedEmployerDomain(resolution?.domain);
        const knownDomain = registry.knownDomains.get(identity);
        const domain = reportedDomain && (!knownDomain || knownDomain === reportedDomain)
          && !registry.platforms?.[reportedDomain] && !NON_PLATFORM_HOSTS.has(reportedDomain)
          ? reportedDomain : null;
        if (resolution?.domain && !domain) {
          resolution = { ...resolution, domain: null, source: null, retryable: true };
        }
        const retryable = resolution?.retryable === true;
        const reason = retryable ? 'dominio temporaneamente non verificabile' : 'dominio non risolto';
        const { traceRetryAt: until } = scheduleTraceRetry(domain ? {} : candidate, reason, now());
        if (domain) {
          record.positive = { at, until, window, result: { domain, evidence: resolution.evidence } };
        } else {
          record.negatives[fingerprint] = {
            at, until, result: { domain: null, retryable, triedHints: resolution?.triedHints },
          };
        }
        observe({ identity, window, evidenceFingerprint: fingerprint, retryAt: until, outcome: domain ? 'resolved' : 'unresolved' });
      } catch {
        resolution = { domain: null, retryable: true };
        const { traceRetryAt: until } = scheduleTraceRetry(candidate, 'dominio temporaneamente non verificabile', now());
        record.negatives[fingerprint] = { at, until, result: resolution };
        observe({ identity, window, evidenceFingerprint: fingerprint, retryAt: until, outcome: 'error' });
      }
    });
    inFlight.set(identity, pending);
    try {
      await pending;
      return resolution;
    } finally {
      inFlight.delete(identity);
    }
  };
}

/** Reused evidence consumes no attempt, but still updates the evidence cursor
 * used by the exhausted-candidate gate. */
export function scheduleEmployerTraceRetry(candidate, reason, sharedRetryAt, now = Date.now()) {
  const scheduled = scheduleTraceRetry(candidate, reason, now);
  const sharedUntil = Date.parse(sharedRetryAt);
  if (!Number.isFinite(sharedUntil)) return scheduled;
  return {
    reason: scheduled.reason,
    traceRetryable: scheduled.traceRetryable,
    traceRetryAt: new Date(Math.max(sharedUntil, Date.parse(candidate.traceRetryAt) || 0)).toISOString(),
    traceLastEvidenceSnapshot: scheduled.traceLastEvidenceSnapshot,
  };
}
