import { sourcePostingUrlHref } from './job-identity.mjs';

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const LONG_NUMBER_RE = /\d{5,}/;
const LONG_HEX_RE = /(?<![0-9a-z])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{12,}(?![0-9a-z])/i;

// Segments after which the next one names a posting, whether or not it is the leaf.
const JOB_SEGMENTS = new Set(['job', 'jobs', 'offer', 'position', 'vacancy', 'vacancies']);
// A token in the leaf needs one of these above it. The additions to
// JOB_SEGMENTS are the ones seen in committed posting URLs.
const POSTING_CONTEXT_SEGMENTS = new Set([
  ...JOB_SEGMENTS,
  'emplois', 'job-advertisement', 'job-detail', 'job-posting-page', 'job-vacancies', 'jobdetail',
  'offene-stellen', 'open-jobs', 'postes-vacantes', 'postes-vacants', 'posti-vacanti', 'stellen',
  'stellenangebot',
]);
// A segment made of these words (plus LIST_FILLERS, `-` or `_` between, any
// extension) makes the path a search, a list or a filter. A title that merely
// contains one (`executive-search-consultant`) does not.
const LIST_WORDS = new Set([
  'categories', 'category', 'filter', 'filters', 'jobsearch', 'jobsuche', 'list', 'page',
  'recherche', 'result', 'results', 'ricerca', 'search', 'stellensuche', 'suche', 'tag', 'tags',
]);
const LIST_FILLERS = new Set(['job', 'jobs', 'stellen']);
// Search section seen in committed URLs that the words above do not spell.
const LIST_PHRASES = new Set(['suchen-und-bewerben']);
// A path ending in one of these is a list too.
const LIST_LEAVES = new Set(['jobs', 'vacancies']);
// A segment with one of these names says the next one is not a posting.
const OTHER_ID_SEGMENTS = new Set([
  'board', 'category', 'client', 'companies', 'company', 'department', 'employer', 'location', 'org',
  'organisation', 'organization', 'plz', 'postalcode', 'postcode', 'session', 'sid', 'team',
  'tenant', 'token', 'widget', 'widgetid', 'zip',
]);
// Query or fragment names (without `.`, `_`, `-`) that identify a posting.
const POSTING_PARAMS = new Set([
  'ghjid', 'id', 'jid', 'jobid', 'offerid', 'positionid', 'postingid', 'reqid', 'requisitionid', 'vacancyid',
]);

const hasToken = (value) => UUID_RE.test(value) || LONG_NUMBER_RE.test(value) || LONG_HEX_RE.test(value);

const PERCENT_RE = /%[0-9a-f]{2}/gi;
const DELIMITER_RE = /[/\\?#]/;

/**
 * The one normalisation every URL part goes through before it is classified:
 * percent-decode once, lowercase. `null` means doubt, and then nothing in the
 * URL is proof: bad or double encoding, a needlessly encoded letter, digit or
 * `-._~` (it can spell a word the rules look for), control characters, or
 * surrounding whitespace.
 */
function normalizePart(raw) {
  let decoded;
  try { decoded = decodeURIComponent(raw); } catch { return null; }
  const disguised = (raw.match(PERCENT_RE) || [])
    .some((code) => /[\w.~-]/.test(String.fromCharCode(parseInt(code.slice(1), 16))));
  if (disguised || decoded.match(PERCENT_RE) || /\p{Cc}/u.test(decoded) || decoded !== decoded.trim()) return null;
  return decoded.toLowerCase();
}

/**
 * Path segments without `;…` matrix parameters. A segment hiding a delimiter,
 * an empty one (`//`) and a `.`/`..` the URL parser left are doubt too.
 */
function normalizePath(path) {
  const trimmed = path.replace(/^\//, '').replace(/\/$/, '');
  if (!trimmed) return [];
  const segments = trimmed.split('/').map((raw) => {
    const part = normalizePart(raw);
    if (part === null || DELIMITER_RE.test(part)) return null;
    const name = part.split(';')[0];
    return ['', '.', '..'].includes(name) ? null : name;
  });
  return segments.includes(null) ? null : segments;
}

/** `[name, value]` pairs of a query or a parameter fragment. */
function normalizeParams(query) {
  const pairs = query.split('&').filter(Boolean).map((pair) => {
    const [name, ...value] = pair.replace(/\+/g, ' ').split('=');
    return [normalizePart(name), normalizePart(value.join('='))];
  });
  return pairs.some((pair) => pair.includes(null)) ? null : pairs;
}

/** Every part of a posting URL, normalised; `null` when any of them is doubtful. */
function normalizePostingUrl(href) {
  const { pathname, search, hash } = new URL(href);
  const fragment = hash.slice(1);
  // A hash route (`#/…`, `#offer/…`) is a path with its own query.
  const isRoute = /^(?:\/|(?:job|offer)\/)/i.test(fragment);
  const [route, ...routeQuery] = fragment.split('?');
  const parts = {
    path: normalizePath(pathname),
    query: normalizeParams(search.slice(1)),
    route: isRoute ? normalizePath(route) : [],
    fragment: normalizeParams(isRoute ? routeQuery.join('?') : fragment),
  };
  return Object.values(parts).includes(null) ? null : { ...parts, isRoute };
}

function isListSegment(name) {
  const stem = name.replace(/\.[a-z]{2,5}$/, '');
  const words = stem.split(/[-_]/);
  return LIST_PHRASES.has(stem) || (words.some((word) => LIST_WORDS.has(word))
    && words.every((word) => LIST_WORDS.has(word) || LIST_FILLERS.has(word)));
}

/**
 * A token in a path counts only under an explicit posting segment, for bare
 * numbers, slug+id and UUIDs alike: right after a JOB_SEGMENTS one, or in the
 * leaf below a POSTING_CONTEXT_SEGMENTS one. A bare-number leaf is also a page
 * or a filter value, so it must follow that segment or a hyphenated title.
 * Never in a search, list or filter path.
 */
function pathNamesPosting(segments) {
  if (segments.some(isListSegment)) return false;
  const endsInList = LIST_LEAVES.has(segments.at(-1));
  return segments.some((segment, index) => {
    const previous = segments[index - 1];
    if (!hasToken(segment) || OTHER_ID_SEGMENTS.has(previous)) return false;
    if (index < segments.length - 1) return !endsInList && JOB_SEGMENTS.has(previous);
    if (!segments.slice(0, index).some((name) => POSTING_CONTEXT_SEGMENTS.has(name))) return false;
    return !/^\d+(?:\.html?)?$/.test(segment)
      || POSTING_CONTEXT_SEGMENTS.has(previous) || /[-_]/.test(previous);
  });
}

function paramNamesPosting(params) {
  return params.some(([name, value]) => (
    POSTING_PARAMS.has(name.replace(/[._-]/g, '')) && !DELIMITER_RE.test(value) && hasToken(value)
  ));
}

/**
 * Whether an identity carries a token that names one posting. In a URL the token
 * must sit in the path as pathNamesPosting reads it, in a posting-id parameter,
 * or in a hash route or parameter read the same way: a host, a tenant folder, a session
 * or tracking value and a postal-code filter are all shared by a listing's
 * postings. An `id:` identity is judged whole. A careers listing page
 * (`…/it/jobs`) has no such token. Four digits are not enough: they are as often
 * a year or a postal code. `mergeUrlKey` is not reused: it reads a token from
 * any query parameter and misses five-digit ids such as `/job/12345`.
 */
export function hasSinglePostingToken(value) {
  if (!value.startsWith('url:')) return hasToken(value);
  const href = sourcePostingUrlHref(value.slice(4));
  const url = href && normalizePostingUrl(href);
  if (!url) return false;
  if (pathNamesPosting(url.path) || paramNamesPosting(url.query)) return true;
  return url.isRoute ? pathNamesPosting(url.route) : paramNamesPosting(url.fragment);
}

/**
 * Identities a record declares for itself: its own `url` and `sourceIdentity`.
 * `sourceIdentityHistory` is left out on purpose — dedup merges accumulate the
 * identities of other postings there. URL comparison keeps case, query and
 * fragment. The raw crawler `id` is left out too: it can be derived from a
 * listing page or a title.
 */
export function ownPostingIdentities(record = {}) {
  const identities = new Set();
  const declared = String(record?.sourceIdentity ?? '').trim();
  for (const url of [record?.url, declared.startsWith('url:') ? declared.slice(4) : '']) {
    const href = sourcePostingUrlHref(String(url ?? '').trim());
    if (href) identities.add(`url:${href}`);
  }
  if (/^id:/iu.test(declared)) identities.add(`id:${declared.slice(3).trim().toLowerCase()}`);
  return identities;
}

/** Pair records by stable id and their own unambiguous, exact posting URL. */
export function sameStableIdAndExactOwnPostingUrl(left, right) {
  const leftId = typeof left?.id === 'string' ? left.id.trim() : '';
  if (!leftId || typeof right?.id !== 'string' || leftId !== right.id.trim()) return false;
  const urls = (record) => [...ownPostingIdentities(record)].filter((identity) => identity.startsWith('url:'));
  const leftUrls = urls(left);
  const rightUrls = urls(right);
  return leftUrls.length === 1 && rightUrls.length === 1 && leftUrls[0] === rightUrls[0];
}

/** A trailing slash on the path names the same page; query, hash and case do not change. */
export function postingIdentityRouteKey(identity) {
  if (!identity.startsWith('url:')) return identity;
  const url = new URL(identity.slice(4));
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return `url:${url.href}`;
}
