/**
 * Tenants read from the web index, which carry an ATS coordinate and no employer.
 *
 * DISCOVER files them without a name because the archive proves only that the
 * tenant existed. Without a name TRACE cannot resolve an employer domain either,
 * so the ordinary path ends every one of them in a retry. The tenant's own live
 * page is what names the employer, exactly as in EXPAND.
 */
import { isCovered } from './coverage.mjs';
import { platformListingExtractorFor } from './platform-extractors.mjs';
import { listingPathHints } from './platform-registry.mjs';
import { normalizeHost, registrableDomain, tenantLabel } from './registrable.mjs';
import { probeTenant } from './tenant-enum.mjs';

const REFLINE_DOMAIN = 'refline.ch';
const SHARED_REFLINE_HOST = `apply.${REFLINE_DOMAIN}`;

/** `host`, or `host/<id>` on the shared host whose tenant sits in the path. */
function tenantCoordinate(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  let url;
  try { url = new URL(raw.includes('://') ? raw : `https://${raw}`); } catch { return ''; }
  const host = normalizeHost(url.hostname);
  if (host !== SHARED_REFLINE_HOST) return host;
  const id = /^\/(\d+)(?:\/|$)/.exec(url.pathname)?.[1];
  return id ? `${host}/${id}` : '';
}

/**
 * Which record already holds each tenant: any candidate, whatever its status,
 * plus the tenants our own crawlers read (`pathHits` of the shared host).
 *
 * @param {Record<string, any>[]} candidates
 * @param {{ platforms?: Record<string, any> }} registry
 * @returns {Map<string, Set<string>>} coordinate → candidate keys, '' for a crawler
 */
export function claimedTenantCoordinates(candidates, registry) {
  const claims = new Map();
  const claim = (raw, key) => {
    const coordinate = tenantCoordinate(raw);
    if (!coordinate) return;
    if (!claims.has(coordinate)) claims.set(coordinate, new Set());
    claims.get(coordinate).add(key);
  };
  for (const candidate of candidates) {
    for (const raw of [
      candidate.tenantHost, candidate.careersUrl,
      ...(candidate.careersUrls || []), ...(candidate.applyTenantPaths || []),
    ]) claim(raw, candidate.key);
  }
  for (const segment of Object.keys(registry?.platforms?.[REFLINE_DOMAIN]?.pathHits || {})) {
    claim(`${SHARED_REFLINE_HOST}${segment}`, '');
  }
  return claims;
}

/** A Refline tenant filed by DISCOVER that nobody has named yet. */
export function isUnnamedDiscoveryTenant(candidate) {
  return candidate?.status === 'new' && candidate.platform === REFLINE_DOMAIN
    && String(candidate.tenantHost || '').startsWith(`${SHARED_REFLINE_HOST}/`)
    && !candidate.name && !candidate.domain
    && Boolean(candidate.sources?.includes(`tenant:${REFLINE_DOMAIN}`));
}

/**
 * The page names the vendor, or falls back to the label of the vendor's host:
 * `Refline AG`, `Powered by Refline`, `apply`. None of them is the employer.
 */
function isVendorName(name, host) {
  const words = name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.includes(registrableDomain(host).split('.')[0])
    || words.join(' ') === tenantLabel(host);
}

/**
 * Read the live tenant and accept it only with a named employer we do not crawl
 * and at least one vacancy.
 *
 * @param {Record<string, any>} candidate
 * @param {{ platforms: Record<string, any> }} registry
 * @param {any} coverage
 * @param {typeof probeTenant} [probe]
 * @returns {Promise<Record<string, any>>} a TRACE result
 */
export async function verifyDiscoveryTenant(candidate, registry, coverage, probe = probeTenant) {
  const { tenantHost } = candidate;
  const [host, path] = tenantHost.split('/');
  const platform = registrableDomain(host);
  const report = await probe(tenantHost, {
    paths: listingPathHints(registry.platforms[platform]),
    listingExtractor: platformListingExtractorFor(platform),
  });
  const result = (verdict, rest) => ({
    c: candidate, verdict, trail: { reachable: false, failureStatuses: report.failureStatuses || [] }, ...rest,
  });
  if (!report.live) {
    return report.retryable
      ? result('retry', { reason: 'tenant ATS temporaneamente non verificabile' })
      : result('dead', { reason: report.aggregator ? 'tenant ATS con più datori' : 'tenant ATS senza annunci' });
  }
  if (!report.vacancyCount) return result('dead', { reason: 'tenant ATS senza annunci' });

  let page;
  try { page = new URL(report.url); } catch { page = null; }
  if (!page || normalizeHost(page.hostname) !== host || (path && page.pathname.split('/')[1] !== path)) {
    return result('dead', { reason: 'tenant ATS rediretto altrove' });
  }
  const name = String(report.company || '').trim();
  if (!name || isVendorName(name, host)) {
    return result('dead', { reason: 'tenant ATS senza nome del datore' });
  }
  if (isCovered(coverage, { name, sourceHost: path ? '' : host }).covered) {
    return result('dead', { reason: 'datore già coperto da un crawler' });
  }
  return result('discovery_tenant', {
    tenantPatch: {
      name,
      platform,
      tenantHost,
      careersUrl: `${page.origin}${page.pathname}`,
      vacancyCount: report.vacancyCount,
      vacancySignals: report.signals,
      trailVia: 'discovery_tenant',
    },
  });
}
