// Temporary bridge (2026-11-29): the GitHub account that hosts these shard
// repositories is suspended, so GitHub Pages answers every URL of their origins
// with its own «Site not found» 404. While that exact page comes back, the
// Worker answers 503 + Retry-After instead, so crawlers keep the URLs.
//
// The bridge ends by itself at OFFLINE_SECTIONS_503_UNTIL_MS: a long 503 leads
// to deindexing too, so from then on the previous 404 is served again. A section
// whose origin comes back needs no deploy: the «Site not found» page is gone.
//
// PROVENANCE CONTRACT. Only a 404 marked with markGithubOriginAbsent() may
// become a 503, and only the shard pipeline marks one, after reading GitHub's
// «Site not found» page as the origin answer of that same request. Every other
// 404 (R2, a Worker route, a published site's own 404.html) is unmarked and
// stays a 404. A branch serving these sections from another source therefore
// needs to do nothing, and must never call markGithubOriginAbsent(). The mark
// lives in memory: it never reaches the wire and no upstream header can forge it.
//
// Pure module: shared by the Worker and by scripts/cf-5xx-issue-sync.mjs.
// tests/locale-router-offline-sections.test.ts pins the list to
// scripts/lib/section-shard-slugs.json and section-shard-owners.json.

export const OFFLINE_SECTIONS_503_UNTIL_MS = Date.parse('2026-12-06T00:00:00Z');
export const OFFLINE_SECTION_RETRY_AFTER_SECONDS = 3600;
export const OFFLINE_SECTION_HEADER = 'x-frontaliere-offline-section';

export const OFFLINE_SECTION_PREFIXES = Object.freeze({
  uri: Object.freeze([
    '/cerca-lavoro-uri',
    '/en/find-jobs-uri',
    '/de/jobs-in-uri',
    '/fr/trouver-emploi-uri',
  ]),
  vaud: Object.freeze([
    '/cerca-lavoro-vaud',
    '/en/find-jobs-vaud',
    '/de/jobs-in-der-waadt',
    '/fr/trouver-emploi-vaud',
  ]),
  vallese: Object.freeze([
    '/cerca-lavoro-vallese',
    '/en/find-jobs-valais',
    '/de/jobs-im-wallis',
    '/fr/trouver-emploi-valais',
  ]),
  articolifrontaliere: Object.freeze([
    '/articoli-frontaliere',
    '/en/cross-border-articles',
    '/de/grenzgaenger-artikel',
    '/fr/articles-frontalier',
  ]),
  articolisvizzera: Object.freeze([
    '/articoli-svizzera',
    '/en/swiss-articles',
    '/de/schweiz-artikel',
    '/fr/articles-suisse',
  ]),
});

export function isOfflineSectionBridgeActive(now = Date.now()) {
  return now < OFFLINE_SECTIONS_503_UNTIL_MS;
}

/** Section root, its flat .html form, or anything under it. */
export function isOfflineSectionPath(pathname) {
  return Object.values(OFFLINE_SECTION_PREFIXES).some((prefixes) => prefixes.some(
    (prefix) => pathname === prefix || pathname === `${prefix}.html` || pathname.startsWith(`${prefix}/`),
  ));
}

const githubOriginAbsentResponses = new WeakSet();

export function markGithubOriginAbsent(response) {
  githubOriginAbsentResponses.add(response);
  return response;
}

export function isGithubOriginAbsent(response) {
  return githubOriginAbsentResponses.has(response);
}

// Both strings of the GitHub Pages page served when no site owns the host. A
// missing page inside a published site serves that site's own 404.html instead.
export function isGithubPagesSiteNotFound(body) {
  return body.includes('<title>Site not found &middot; GitHub Pages</title>')
    && body.includes("There isn't a GitHub Pages site here.");
}
