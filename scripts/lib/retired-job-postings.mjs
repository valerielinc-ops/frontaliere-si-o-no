/**
 * Explicitly withdrawn job postings. Match the source posting by its exact
 * source URL, then retire only the validated public routes below.
 *
 * Do not substitute a crawler id, title substring, or URL tail for the source
 * URL: different Air Zermatt postings share the same numeric tail.
 */
export const RETIRED_JOB_POSTINGS = Object.freeze([
  Object.freeze({
    key: 'air-zermatt-paramedic-flight-operations-100',
    sourceUrls: Object.freeze([
      'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571',
      'https://www.air-zermatt.ch/en/service/vacancies/paramedic-with-some-airport-duty-100-571',
    ]),
    routes: Object.freeze([
      '/cerca-lavoro-vallese/rettungssanitater-in-mit-anteil-flugbetrieb-100-raron-air-zermatt/',
      '/cerca-lavoro-vallese/transport-oder-rettungssanitater-in-mit-anteil-flugbetrieb-100-raron-air-zermatt/',
      '/cerca-lavoro-vallese/passengere-con-trasporti-aerei-100-air-zermatt-ag-raron/',
      '/cerca-lavoro-vallese/paramedic-with-some-airport-duty-100-raron-air-zermatt/',
      '/cerca-lavoro-vallese/passengers-with-100-air-transport-air-zermatt-ag-raron/',
      '/cerca-lavoro-vallese/passagers-a-100-transport-aerien-air-zermatt-ag-raron/',
      '/de/jobs-im-wallis/rettungssanitater-in-mit-anteil-flugbetrieb-100-raron-air-zermatt/',
      '/de/jobs-im-wallis/transport-oder-rettungssanitater-in-mit-anteil-flugbetrieb-100-raron-air-zermatt/',
      '/de/jobs-im-wallis/passengere-con-trasporti-aerei-100-air-zermatt-ag-raron/',
      '/de/jobs-im-wallis/paramedic-with-some-airport-duty-100-raron-air-zermatt/',
      '/de/jobs-im-wallis/passengers-with-100-air-transport-air-zermatt-ag-raron/',
      '/de/jobs-im-wallis/passagers-a-100-transport-aerien-air-zermatt-ag-raron/',
      '/en/find-jobs-valais/rettungssanitater-in-mit-anteil-flugbetrieb-100-raron-air-zermatt/',
      '/en/find-jobs-valais/transport-oder-rettungssanitater-in-mit-anteil-flugbetrieb-100-raron-air-zermatt/',
      '/en/find-jobs-valais/passengere-con-trasporti-aerei-100-air-zermatt-ag-raron/',
      '/en/find-jobs-valais/paramedic-with-some-airport-duty-100-raron-air-zermatt/',
      '/en/find-jobs-valais/passengers-with-100-air-transport-air-zermatt-ag-raron/',
      '/en/find-jobs-valais/passagers-a-100-transport-aerien-air-zermatt-ag-raron/',
      '/fr/trouver-emploi-valais/rettungssanitater-in-mit-anteil-flugbetrieb-100-raron-air-zermatt/',
      '/fr/trouver-emploi-valais/transport-oder-rettungssanitater-in-mit-anteil-flugbetrieb-100-raron-air-zermatt/',
      '/fr/trouver-emploi-valais/passengere-con-trasporti-aerei-100-air-zermatt-ag-raron/',
      '/fr/trouver-emploi-valais/paramedic-with-some-airport-duty-100-raron-air-zermatt/',
      '/fr/trouver-emploi-valais/passengers-with-100-air-transport-air-zermatt-ag-raron/',
      '/fr/trouver-emploi-valais/passagers-a-100-transport-aerien-air-zermatt-ag-raron/',
    ]),
  }),
]);

const retiredSourceUrls = new Set(RETIRED_JOB_POSTINGS.flatMap(({ sourceUrls }) => sourceUrls));

export const RETIRED_JOB_ROUTE_PATHS = Object.freeze(
  [...new Set(RETIRED_JOB_POSTINGS.flatMap(({ routes }) => routes))],
);

const retiredJobRoutePaths = new Set(RETIRED_JOB_ROUTE_PATHS.map(normalizeJobRoutePath));

/**
 * Worker table kept separate from article retirements so article-only gates
 * continue to derive their set from article sources.
 */
export const EDGE_RETIRED_JOB_PATHS = Object.freeze(
  Object.fromEntries(RETIRED_JOB_ROUTE_PATHS.map((route) => [route, null])),
);

function exactSourceUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (retiredSourceUrls.has(trimmed)) return trimmed;
  if (!trimmed.startsWith('url:')) return null;
  const sourceUrl = trimmed.slice(4);
  return retiredSourceUrls.has(sourceUrl) ? sourceUrl : null;
}

/** Match only exact source URL identity fields, never the legacy crawler id. */
export function isRetiredJobPosting(job) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) return false;
  if (typeof job.sourceIdentity === 'string' && job.sourceIdentity.trim()) {
    return exactSourceUrl(job.sourceIdentity) !== null;
  }

  const directUrls = [job.url, job.sourceUrl]
    .filter((value) => typeof value === 'string' && value.trim());
  if (directUrls.length > 0) {
    return directUrls.every((value) => exactSourceUrl(value) !== null);
  }

  const historyIdentities = Array.isArray(job.sourceIdentityHistory)
    ? job.sourceIdentityHistory
      .map((entry) => (typeof entry === 'string' ? entry : entry?.sourceIdentity))
      .filter((identity) => typeof identity === 'string' && identity.trim())
    : [];
  return historyIdentities.length > 0
    && historyIdentities.every((identity) => exactSourceUrl(identity) !== null);
}

/** Remove retired source records from a publication array without mutating it. */
export function filterRetiredJobPostings(jobs) {
  if (!Array.isArray(jobs)) return [];
  return jobs.filter((job) => !isRetiredJobPosting(job));
}

function normalizeJobRoutePath(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  let pathname;
  try {
    pathname = new URL(raw, 'https://frontaliereticino.ch').pathname;
  } catch {
    return '';
  }
  const canonical = `/${pathname.split('/').filter(Boolean).join('/')}`;
  return canonical.replace(/\/+$/, '').toLowerCase() || '/';
}

/** Match one of the validated route paths, including slash/index variants. */
export function isRetiredJobRoutePath(value) {
  const path = normalizeJobRoutePath(value);
  if (!path) return false;
  if (retiredJobRoutePaths.has(path)) return true;
  if (path.endsWith('/index.html')) {
    return retiredJobRoutePaths.has(path.slice(0, -'/index.html'.length));
  }
  return false;
}
