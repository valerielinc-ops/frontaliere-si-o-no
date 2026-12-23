import { isIP } from 'node:net';
import { resolveDomain as defaultResolveDomain } from './domain-resolve.mjs';
import { isRetryableTraceStatus, traceCareers as defaultTraceCareers, traceFromCareersUrl as defaultTraceFromCareersUrl } from './careers-trail.mjs';
import { isCovered, normalizeCompanyName } from './coverage.mjs';
import { checkEmployerIdentity } from './employer-identity.mjs';
import { probeTenant } from './tenant-enum.mjs';
import { isUnnamedDiscoveryTenant, verifyDiscoveryTenant } from './discovery-tenants.mjs';
import { listingPathHints } from './platform-registry.mjs';
import { evaluateSourceBackedSwissGeography, isExplicitlyForeign, locationEvidenceCandidates } from './location-evidence.mjs';
import { isKnownSwissMunicipalityInCanton, normalizeSwissCantonCode, normalizeSwissTargetLocationText } from '../target-swiss-locations.mjs';
import { NON_PLATFORM_HOSTS } from './config.mjs';
import { normalizeHost, registrableDomain } from './registrable.mjs';

export function applicationHostDomain(host) {
  if (typeof host !== 'string' || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/i.test(host)
    || isIP(host)) return '';
  return registrableDomain(host);
}

export function indexApplicationHostOwners(candidates) {
  const owners = new Map();
  for (const candidate of candidates) {
    const name = normalizeCompanyName(candidate.name || '');
    for (const host of [...(candidate.applyHosts || []), candidate.domain]) {
      const domain = applicationHostDomain(host);
      if (!domain) continue;
      if (!owners.has(domain)) owners.set(domain, new Set());
      owners.get(domain).add(name || null);
    }
  }
  return owners;
}

export function applicationDomainHints(candidate, owners, registry) {
  if (!candidate.sources?.includes('seco')) return [];
  const name = normalizeCompanyName(candidate.name || '');
  return [...new Set((candidate.applyHosts || []).map(applicationHostDomain).filter((domain) => {
    if (!domain || !name || NON_PLATFORM_HOSTS.has(domain) || domain === 'jobcloud.ch'
      || registry?.platforms?.[domain]) return false;
    const claimants = owners.get(domain);
    return claimants?.size === 1 && claimants.has(name);
  }))];
}

function isApplicationTenantCoordinate(coordinate, registry) {
  if (/^apply\.refline\.ch\/\d+$/.test(coordinate)) {
    return registry?.platforms?.['refline.ch']?.status === 'confirmed';
  }
  const domain = applicationHostDomain(coordinate);
  const platform = registry?.platforms?.[domain];
  if (!platform || platform.status !== 'confirmed' || domain === 'refline.ch'
    || NON_PLATFORM_HOSTS.has(domain) || normalizeHost(coordinate) === domain) return false;
  return platform.tenantShape === 'subdomain'
    || (platform.tenantShape === 'mixed' && platform.hostSamples?.includes(coordinate));
}

function applicationTenantCoordinates(candidate, registry) {
  return [...new Set([...(candidate.applyHosts || []), ...(candidate.applyTenantPaths || [])]
    .filter(coordinate => isApplicationTenantCoordinate(coordinate, registry)))];
}

function applicationTenants(candidate, registry) {
  if (!candidate.sources?.includes('seco') || candidate.domain) return [];
  return applicationTenantCoordinates(candidate, registry);
}

export function indexApplicationTenants(candidates, registry) {
  const claims = new Map();
  const occupied = new Set(candidates.map((candidate) => candidate.tenantHost?.toLowerCase()).filter(Boolean));
  for (const candidate of candidates) {
    for (const tenant of applicationTenants(candidate, registry)) {
      if (occupied.has(tenant)) continue;
      if (!claims.has(tenant)) claims.set(tenant, []);
      claims.get(tenant).push(candidate.key);
    }
  }
  const byCandidate = new Map();
  for (const [tenant, keys] of claims) {
    if (keys.length !== 1) continue;
    const [key] = keys;
    if (!byCandidate.has(key)) byCandidate.set(key, tenant);
  }
  return byCandidate;
}

function isShareableApplicationTenant(coordinate, registry) {
  if (!isApplicationTenantCoordinate(coordinate, registry)) return false;
  if (coordinate.includes('/')) return true; // P1 validates the exact Refline path.
  const platform = registry.platforms[applicationHostDomain(coordinate)];
  return platform.tenantShape === 'subdomain'
    && new Set(platform.hostEmployers?.[coordinate] || []).size <= 1;
}

/** Allocate the same P1 probe pool, giving independent application hints precedence. */
export function planApplicationTenantPrepass(queue, candidates, registry, employers) {
  const cap = 20;
  const direct = indexApplicationTenants(candidates, registry);
  const selected = new Map();
  for (const candidate of queue) {
    if (selected.size === cap) break;
    if (direct.has(candidate.key)) selected.set(candidate.key, { tenant: direct.get(candidate.key), inherited: false });
  }

  const donorCoordinates = new Map();
  const owners = new Map();
  for (const candidate of candidates) {
    const identity = employers.byCandidate.get(candidate.key);
    const tenant = candidate.tenantHost;
    if (!tenant) continue;
    const coordinate = tenant.toLowerCase();
    if (!owners.has(coordinate)) owners.set(coordinate, new Set());
    owners.get(coordinate).add(identity);
    if (!identity || candidate.trailVia !== 'seco_apply_tenant' || candidate.employerTenantInherited === true
      || !isShareableApplicationTenant(tenant, registry)) continue;
    if (!donorCoordinates.has(identity)) donorCoordinates.set(identity, new Set());
    donorCoordinates.get(identity).add(tenant);
  }

  let inheritedProposed = 0;
  let inheritedSelected = 0;
  for (const candidate of queue) {
    if (direct.has(candidate.key) || candidate.status !== 'new' || candidate.tenantHost || candidate.careersUrl
      || isExplicitlyForeign('', candidate.country) || !normalizeSwissCantonCode(candidate.canton)
      || !(candidate.city || /^\d{4}$/.test(String(candidate.zip || '')))) continue;
    const identity = employers.byCandidate.get(candidate.key);
    const coordinates = donorCoordinates.get(identity);
    if (coordinates?.size !== 1) continue;
    const [tenant] = coordinates;
    if (owners.get(tenant.toLowerCase())?.size !== 1
      || applicationTenantCoordinates(candidate, registry).some(coordinate => coordinate !== tenant)) continue;
    inheritedProposed++;
    if (selected.size === cap) continue;
    selected.set(candidate.key, { tenant, inherited: true });
    inheritedSelected++;
  }
  return { selected, inheritedProposed, inheritedSelected };
}

function tenantSurfaceUrl(value, host, path) {
  const url = new URL(value);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port
    || normalizeHost(url.hostname) !== host || (path && url.pathname.split('/')[1] !== path)) return null;
  return url;
}

function vacancyMatchesApplicationSeat(vacancy, candidate, host, path) {
  if (!['jsonld', 'microdata'].includes(vacancy.via) || vacancy.authoritativeLocationConflict
    || !vacancy.url || !tenantSurfaceUrl(vacancy.url, host, path)) return false;
  if (vacancy.company && checkEmployerIdentity({ company: vacancy.company }, vacancy.url, {}, candidate).status !== 'match') return false;
  const canton = normalizeSwissCantonCode(candidate.canton);
  const city = normalizeSwissTargetLocationText(candidate.city || '');
  const zip = String(candidate.zip || '').trim();
  const locations = locationEvidenceCandidates(vacancy)
    .map(evidence => evaluateSourceBackedSwissGeography([evidence]));
  if (locations.some(location => location.explicitlyForeign)) return false;
  return locations.some(({ candidate: evidence, geography }) => {
    if (geography?.canton !== canton) return false;
    const locality = normalizeSwissTargetLocationText(evidence.addressLocality || '');
    const code = String(evidence.postalCode || '').trim();
    if ((city && locality && locality !== city) || (zip && code && code !== zip)) return false;
    return Boolean((/^\d{4}$/.test(zip) && code === zip)
      || (city && locality === city && isKnownSwissMunicipalityInCanton(city, canton, { allowOfficialLocality: true })));
  });
}

export async function verifyApplicationTenant(candidate, tenant, registry, coverage, probe = probeTenant, { inherited = false } = {}) {
  if (!tenant || candidate.status !== 'new'
    || (inherited && isExplicitlyForeign('', candidate.country))
    || isCovered(coverage, { ...candidate, sourceHost: tenant }).covered) return null;
  const [host, path] = tenant.split('/');
  const platform = registrableDomain(host);
  try {
    const report = await probe(tenant, {
      paths: listingPathHints(registry.platforms[platform]),
      ...(inherited ? { includeVacancies: true } : {}),
    });
    if (!report.live || !report.company || !report.vacancyCount) return null;
    if (checkEmployerIdentity({ company: report.company }, report.url, {}, candidate).status !== 'match') return null;
    const observed = tenantSurfaceUrl(report.url, host, path);
    if (!observed) return null;
    const vacancyCount = inherited
      ? (report.vacancies || []).filter(vacancy => vacancyMatchesApplicationSeat(vacancy, candidate, host, path)).length
      : report.vacancyCount;
    if (!vacancyCount) return null;
    return {
      platform,
      tenantHost: tenant,
      careersUrl: `${observed.origin}${observed.pathname}`,
      vacancyCount,
      vacancySignals: report.signals,
      trailVia: 'seco_apply_tenant',
      ...(inherited ? { employerTenantInherited: true } : {}),
    };
  } catch {
    return null;
  }
}

export async function traceWithApplicationTenant(candidate, deps = {}) {
  if (isUnnamedDiscoveryTenant(candidate)) {
    return verifyDiscoveryTenant(candidate, deps.registry, deps.coverage, deps.probeDiscoveryTenant);
  }
  const tenantPatch = await verifyApplicationTenant(
    candidate, deps.applicationTenant, deps.registry, deps.coverage, deps.probeApplicationTenant,
    { inherited: deps.inheritedApplicationTenant },
  );
  if (tenantPatch) return { c: candidate, verdict: 'application_tenant', tenantPatch };
  return traceCandidate(candidate, deps);
}

export function employerDomainLookupInput(candidate, applyDomainHints) {
  const tried = new Set(candidate.emailDomainHintsTried || []);
  const hints = candidate.emailDomainHints || [];
  const identity = { name: candidate.name, city: candidate.city, zip: candidate.zip };
  if (applyDomainHints?.length) identity.applyDomainHints = applyDomainHints;
  if (!hints.length) return identity;
  // A hint can pass as the owner and then prove unusable: untried ones go first.
  return { ...identity, domainHints: [...hints.filter((d) => !tried.has(d)), ...hints.filter((d) => tried.has(d))] };
}

function domainResolverOptions(deps) {
  if (!deps.googlePlaces && !deps.knownDomainOwners) return undefined;
  return {
    ...(deps.googlePlaces
      ? { googlePlaces: { ...deps.googlePlaces, knownDomainOwners: deps.knownDomainOwners } }
      : {}),
    ...(deps.knownDomainOwners && !deps.googlePlaces
      ? { knownDomainOwners: deps.knownDomainOwners }
      : {}),
  };
}

/**
 * Trace one candidate, preferring a supplied careers URL over guessing an
 * employer domain. A URL without an independently known employer domain is
 * still fetched, but its host is not promoted to an employer identity here.
 *
 * @param {Record<string, any>} candidate
 * @param {{ resolveDomain?: typeof defaultResolveDomain, traceCareers?: typeof defaultTraceCareers, traceFromCareersUrl?: (careersUrl: string, employerDomain: string|null) => ReturnType<typeof defaultTraceFromCareersUrl>, googlePlaces?: object, knownDomainOwners?: Map<string, Set<string>> }} [deps]
 * @returns {Promise<Record<string, any>>}
 */
export async function traceCandidate(candidate, deps = {}) {
  const resolve = deps.resolveDomain || defaultResolveDomain;
  const trace = deps.traceCareers || defaultTraceCareers;
  const traceFromUrl = deps.traceFromCareersUrl || defaultTraceFromCareersUrl;

  let domain = candidate.domain ? registrableDomain(candidate.domain) : null;
  let resolution = null;
  if (!domain && !candidate.careersUrl) {
    const identity = employerDomainLookupInput(candidate, deps.applyDomainHints);
    const resolverOptions = domainResolverOptions(deps);
    resolution = resolverOptions ? await resolve(identity, resolverOptions) : await resolve(identity);
    domain = resolution.domain;
  }
  if (!domain && !candidate.careersUrl) {
    return {
      c: candidate,
      verdict: 'retry',
      reason: resolution?.retryable ? 'dominio temporaneamente non verificabile' : 'dominio non risolto',
      resolution,
    };
  }

  // `traceFromCareersUrl` uses the supplied employer domain only as contextual
  // metadata; null is valid when the page is a direct observation without a
  // separately verified employer domain.
  const trail = candidate.careersUrl
    ? await traceFromUrl(candidate.careersUrl, domain)
    : await trace(domain);
  if (!trail.reachable) {
    const retryable = typeof trail.retryable === 'boolean'
      ? trail.retryable
      : (trail.failureStatuses || []).some(isRetryableTraceStatus);
    return {
      c: candidate,
      domain,
      verdict: retryable ? 'retry' : 'dead',
      reason: 'sito irraggiungibile',
      resolution,
      trail,
    };
  }
  if (!trail.externalHosts?.length && trail.retryable
    && trail.rejectedHosts?.some((host) => host.retryable)) {
    return {
      c: candidate,
      domain,
      verdict: 'retry',
      reason: 'verifica ATS temporaneamente non riuscita',
      resolution,
      trail,
    };
  }
  if (!trail.careersUrls.length && !trail.externalHosts.length) {
    return {
      c: candidate,
      domain,
      verdict: trail.retryable ? 'retry' : 'dead',
      reason: 'nessuna pagina carriere',
      resolution,
      trail,
    };
  }

  // A direct careers URL can be hosted by an ATS or job board. Reaching it is
  // useful evidence, but its host alone does not identify the employer. Resolve
  // the employer independently before allowing the candidate into SYNTHESIZE
  // or attributing any outbound host to it.
  if (!domain && candidate.careersUrl) {
    const identity = employerDomainLookupInput(candidate, deps.applyDomainHints);
    const resolverOptions = domainResolverOptions(deps);
    resolution = resolverOptions ? await resolve(identity, resolverOptions) : await resolve(identity);
    domain = resolution?.domain ? registrableDomain(resolution.domain) : null;
  }
  if (!domain) {
    return {
      c: candidate,
      domain: null,
      verdict: 'retry',
      reason: resolution?.retryable ? 'dominio temporaneamente non verificabile' : 'dominio non risolto',
      resolution,
      trail,
    };
  }

  // The trail helper can only call a direct URL self-hosted when its origin is
  // the independently resolved employer domain. A career page on another
  // origin with no ATS outlink has unknown ownership, not proof of self-hosting.
  const blockedAtsVerification = trail.rejectedHosts?.some((host) => host.blockedByRobots || host.policyBlocked);
  let selfHosted = blockedAtsVerification && !trail.externalHosts.length ? null : trail.selfHosted;
  if (candidate.careersUrl && !trail.externalHosts.length && !blockedAtsVerification) {
    try {
      const resolvedCareersUrl = trail.careersUrls?.[0] || candidate.careersUrl;
      selfHosted = registrableDomain(new URL(resolvedCareersUrl).hostname) === domain
        ? true
        : null;
    } catch {
      selfHosted = null;
    }
  }
  return { c: candidate, domain, verdict: 'traced', trail, resolution, selfHosted };
}

/**
 * Return only outlinks attributable to a known employer identity.
 *
 * @param {{ domain?: string|null, trail?: { externalHosts?: unknown[] } }} result
 * @returns {unknown[]}
 */
export function attributableTraceHosts(result) {
  return result.domain ? (result.trail?.externalHosts || []) : [];
}
