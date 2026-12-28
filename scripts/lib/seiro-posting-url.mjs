const JOBS_ORIGIN = 'https://seiro.ch/jobs';
const POSTING_PATH = /^\/[A-Za-z0-9-]+$/u;

/** Seiro's API paths and detail URLs preserve the spelling of the vacancy slug. */
export function seiroPostingUrlFromApiPath(path) {
  return typeof path === 'string' && POSTING_PATH.test(path) ? `${JOBS_ORIGIN}${path}` : null;
}

export function isExactSeiroPostingUrl(url) {
  return typeof url === 'string' && url.startsWith(JOBS_ORIGIN)
    && seiroPostingUrlFromApiPath(url.slice(JOBS_ORIGIN.length)) === url;
}
