/**
 * Job-board sections by path prefix, with or without the leading slash. German
 * has two prefixes: `jobs-im-` (Tessin, Aargau, Thurgau, Jura, Wallis) and
 * `jobs-in-` for every other canton. The build drops the flat `<slug>.html`
 * copy under these sections; a prefix missing here publishes every page twice.
 */
export const JOB_SECTION_PATH_RX = /^\/?(cerca-lavoro-|en\/find-jobs-|de\/jobs-i[mn]-|fr\/trouver-emploi-)/;
