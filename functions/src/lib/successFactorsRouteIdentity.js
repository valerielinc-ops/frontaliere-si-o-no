/** Shared, strict identity for a SuccessFactors career module route. */
export const SUCCESS_FACTORS_HOST_RE = /(?:^|\.)(?:successfactors\.(?:com|eu|localhost)|sapsf\.(?:com|eu)|jobs\.sap\.com)$/i;

function valuesFor(url, key) {
  return [...url.searchParams.entries()]
    .filter(([name]) => name.toLowerCase() === key)
    .map(([, value]) => value);
}

export function successFactorsHasUnprovenVacancySelector(url) {
  const selectors = [...url.searchParams.entries()]
    .filter(([name]) => /^(?:job|jobid)$/i.test(name))
    .map(([, value]) => value);
  if (!selectors.length) return false;
  const requisitions = valuesFor(url, 'career_job_req_id');
  return selectors.length !== 1 || requisitions.length !== 1
    || !/^[0-9]{1,20}$/.test(requisitions[0]) || selectors[0] !== requisitions[0];
}

/**
 * Recognize a possible application module for guard scoping, without proving
 * vacancy ownership. Malformed, conflicting, and duplicate identity markers
 * intentionally remain candidates so callers can fail closed; only
 * successFactorsModuleIdentity may authorize a selected route.
 */
export function successFactorsApplicationRouteCandidate(url) {
  const secureOrLocalhost = url?.protocol === 'https:'
    || (url?.protocol === 'http:' && /(?:^|\.)localhost$/iu.test(url.hostname));
  if (!url || !secureOrLocalhost || !SUCCESS_FACTORS_HOST_RE.test(url.hostname)
    || url.username || url.password || url.hash) return false;
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname).toLowerCase().replace(/\/+$/u, '');
  } catch {
    return false;
  }
  if (!['/career', '/careers'].includes(pathname)) return false;

  const namespaces = valuesFor(url, 'career_ns').map((value) => value.trim().toLowerCase());
  const requisitions = valuesFor(url, 'career_job_req_id');
  const selectors = [...url.searchParams.keys()].filter((name) => /^(?:job|jobid)$/iu.test(name));
  if (namespaces.length > 1 || requisitions.length > 0 || selectors.length > 0) return true;
  if (namespaces.length === 0) return false;
  return !['job_listing', 'job_listing_summary'].includes(namespaces[0]);
}

export function successFactorsModuleIdentity(url) {
  const secureOrLocalhost = url?.protocol === 'https:'
    || (url?.protocol === 'http:' && /(?:^|\.)localhost$/iu.test(url.hostname));
  if (!url || !secureOrLocalhost || !SUCCESS_FACTORS_HOST_RE.test(url.hostname)
    || url.username || url.password || url.hash
    || successFactorsHasUnprovenVacancySelector(url)
    // `/careers` is the module path some tenants publish in their own Apply links.
    || !['/career', '/careers'].includes(url.pathname.replace(/\/+$/, ''))) return null;
  const company = valuesFor(url, 'company');
  const requisition = valuesFor(url, 'career_job_req_id');
  const namespace = valuesFor(url, 'career_ns');
  if (!(company.length === 1 && /^[a-z0-9][a-z0-9 _-]{0,99}$/i.test(company[0])
    && requisition.length === 1 && /^[0-9]{1,20}$/.test(requisition[0])
    // Older SuccessFactors job routes omit career_ns; an explicit requisition
    // still makes that /career URL the application module. A present value
    // must remain the application namespace, and duplicates stay ambiguous.
    && (namespace.length === 0
      || (namespace.length === 1 && namespace[0].toLowerCase() === 'job_application')))) return null;
  return {
    origin: url.origin,
    path: url.pathname.replace(/\/+$/, ''),
    company: company[0].toLowerCase(),
    requisition: requisition[0],
    namespace: namespace[0]?.toLowerCase() || 'job_application',
  };
}
