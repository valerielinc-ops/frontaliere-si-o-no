/**
 * The optional links a candidate gives with the CV (LinkedIn, GitHub, a site, publications), shared by the
 * browser (components/community/AssistedApplicationCandidateLinks.tsx) and the server, which re-checks every
 * link it reads: the browser's word is never enough.
 *
 * Pure JavaScript, no import, no lookbehind (the browser bundle carries it; scripts/ci/check-client-lookbehind.mjs).
 * This only judges the address as written. Whether a host resolves to a public address is the reader's job
 * (assistedApplicationCandidateLinks.js).
 */

export const CANDIDATE_LINK_TYPES = ['linkedin', 'github', 'publication', 'site'];
export const MAX_CANDIDATE_LINKS = 5;
export const MAX_CANDIDATE_LINK_LENGTH = 300;

const PUBLICATION_HOSTS = ['orcid.org', 'doi.org', 'dx.doi.org', 'researchgate.net', 'arxiv.org'];

const hostIs = (host, domain) => host === domain || host.endsWith(`.${domain}`);

/** linkedin | github | publication | site, from the host alone. */
export function candidateLinkTypeOfHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^www\./, '');
  if (hostIs(host, 'linkedin.com') || host === 'lnkd.in') return 'linkedin';
  if (hostIs(host, 'github.com') || hostIs(host, 'gitlab.com')) return 'github';
  if (/^scholar\.google\.[a-z.]+$/.test(host) || PUBLICATION_HOSTS.some((domain) => hostIs(host, domain))) return 'publication';
  return 'site';
}

const LOCAL_SUFFIX = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|goog)$/;

/**
 * The address the candidate typed, as an https URL, or the reason it cannot be one.
 * «linkedin.com/in/x» gets its https://; an explicit http:// is taken as a typo for https://; any other scheme,
 * a login in the address, a port, an IP address or an internal name is refused.
 * `maxLength` is for the callers whose address is longer than a profile link (a posting's address with its query).
 * @returns {{url:string, type:string} | {error:'empty'|'invalid'|'not_https'|'not_public'|'too_long'}}
 */
export function normalizeCandidateLinkUrl(raw, { maxLength = MAX_CANDIDATE_LINK_LENGTH } = {}) {
  const text = String(raw ?? '').trim();
  if (!text) return { error: 'empty' };
  if (/\s/.test(text)) return { error: 'invalid' };
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text);
  // «example.com:8080/x» has a colon but no scheme; «mailto:», «javascript:», «ftp://» do.
  const hasScheme = scheme && (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || !/^[a-z0-9.-]+:\d/i.test(text));
  if (hasScheme && !/^https?:\/\//i.test(text)) return { error: 'not_https' };
  const candidate = hasScheme ? text.replace(/^http:\/\//i, 'https://') : `https://${text.replace(/^\/\//, '')}`;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    return { error: 'invalid' };
  }
  if (url.protocol !== 'https:' || url.username || url.password) return { error: 'not_https' };
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  // `new URL` writes decimal, octal and hex IPv4 forms as dotted decimal and brackets IPv6.
  if (!host.includes('.') || /^\d+(\.\d+){3}$/.test(host) || host.includes(':') || host.startsWith('[')
    || LOCAL_SUFFIX.test(host) || url.port) return { error: 'not_public' };
  if (!/^[a-z0-9.-]+$/.test(host) && !host.startsWith('xn--') && !/[^\x00-\x7f]/.test(host)) return { error: 'invalid' };
  url.hash = '';
  const href = url.href.replace(/\/$/, '');
  if (href.length > maxLength) return { error: 'too_long' };
  return { url: href, type: candidateLinkTypeOfHost(host) };
}

/**
 * What is stored and used: at most MAX_CANDIDATE_LINKS distinct, valid https links, each with the type the
 * candidate chose (or the host's). Anything else is dropped without a word: the browser already told them.
 * @returns {Array<{url:string, type:string}>}
 */
export function sanitizeCandidateLinks(value) {
  if (!Array.isArray(value)) return [];
  const links = [];
  const seen = new Set();
  for (const item of value) {
    const normalized = normalizeCandidateLinkUrl(typeof item === 'string' ? item : item?.url);
    if (!normalized.url || seen.has(normalized.url.toLowerCase())) continue;
    seen.add(normalized.url.toLowerCase());
    const chosen = typeof item === 'object' && CANDIDATE_LINK_TYPES.includes(item?.type) ? item.type : normalized.type;
    links.push({ url: normalized.url, type: chosen });
    if (links.length >= MAX_CANDIDATE_LINKS) break;
  }
  return links;
}

/**
 * The value of each form field the links can fill: the first link of each kind.
 * `website` is the candidate's own site or portfolio, `publications` their first publication page.
 */
export function candidateLinkFields(links) {
  const first = (type) => sanitizeCandidateLinks(links).find((link) => link.type === type)?.url || '';
  return { linkedin: first('linkedin'), github: first('github'), website: first('site'), publications: first('publication') };
}
