import { SECTION_LEGACY_TI_PATH } from '../build-plugins/shared/cantonResolvers.mjs';
import { fetchGooglebotPathCount, resolveZoneId, withCfRetry } from './lib/cf-analytics.mjs';
import { createGithubIssue, resolveGithubIssue } from './lib/github-issue-creator.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

const PATH = `${SECTION_LEGACY_TI_PATH.it}ultimi-3-giorni/`;
const HOUR_MS = 60 * 60 * 1000;
const WORKFLOW = 'Googlebot Job Recency Monitor';
const TITLE = 'Googlebot: letture sotto soglia sulla pagina ultimi 3 giorni';

export async function monitorGooglebotRecency({
  token,
  now = Date.now(),
  dryRun = true,
  fetchImpl = fetch,
  sleepImpl,
  log = console.log,
  openIssue = createGithubIssue,
  closeIssue = resolveGithubIssue,
} = {}) {
  let count = null;
  if (token) {
    // Drop the last closed hour as a buffer for Analytics ingestion.
    const until = Math.floor(now / HOUR_MS) * HOUR_MS - HOUR_MS;
    try {
      const quietRetry = { log: () => {}, sleepImpl };
      const zone = await withCfRetry(
        () => resolveZoneId(token, undefined, undefined, fetchImpl),
        { ...quietRetry, token, label: 'Cloudflare zone' },
      );
      count = await fetchGooglebotPathCount(token, zone, PATH, {
        since: new Date(until - 48 * HOUR_MS),
        until: new Date(until),
        fetchImpl,
        ...quietRetry,
      });
    } catch {
      log('Cloudflare Analytics: lettura non disponibile.');
    }
  }

  const status = count === null ? 'unknown' : count < 2 ? 'low' : 'ok';
  log(`Googlebot Job Recency Monitor: ${status}${dryRun ? ' (dry-run)' : ''}`);
  if (dryRun || status === 'unknown') return status;

  if (status === 'low') {
    await openIssue({
      title: TITLE,
      description: 'Le letture Googlebot della pagina «ultimi 3 giorni» sono sotto soglia nella finestra di 48 ore. Verificare accessibilità della pagina e andamento della scansione.',
      workflow: WORKFLOW,
      exactTitle: true,
    });
  } else {
    await closeIssue(TITLE, { workflow: WORKFLOW, exactTitle: true });
  }
  return status;
}

if (isInvokedDirectly(import.meta.url)) {
  await monitorGooglebotRecency({
    token: process.env.CF_API_TOKEN,
    dryRun: !process.argv.includes('--sync-issue'),
  });
}
