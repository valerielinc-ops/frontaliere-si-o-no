import { createHash } from 'node:crypto';
import { appendFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { fetchRetry, getServiceAccountToken, sleep } from './lib/ga4-service-account.mjs';

const ARTICLES_API = 'https://cdn.frontaliereticino.ch/edge/articles-api';
const RUNNER_CONFIG_URL = 'https://firestore.googleapis.com/v1/projects/frontaliere-ticino/databases/(default)/documents/config/corpus_runner?mask.fieldPaths=paused';
const DATASTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';
const USER_AGENT = 'FrontaliereTicino/1.0';
const MIN_DAILY_ARTICLES = 8;
const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOWS = 2;
const REQUEST_TIMEOUT_MS = 30_000;
// The registry and its manifest are two uploads of the same release: a read in
// between sees two releases and the hash does not match.
const RELEASE_READS = 3;
const RELEASE_READ_WAIT_MS = 60_000;

/** Articles dated in each of the last two 24-hour windows, most recent first. */
export function borderArticleWindows(articles, now) {
  const counts = Array(WINDOWS).fill(0);
  for (const { date } of articles) {
    // Older entries carry a day without a time, or nothing: they cannot be
    // placed in a window, and none of them is recent.
    if (typeof date !== 'string' || !date.includes('T')) continue;
    const age = now.getTime() - Date.parse(date);
    if (age >= 0 && age < WINDOWS * DAY_MS) counts[Math.floor(age / DAY_MS)] += 1;
  }
  return counts;
}

async function readRegistry({ fetchImpl, wait }) {
  const get = async (file) => {
    const response = await fetchRetry(`${ARTICLES_API}/${file}`, { headers: { 'User-Agent': USER_AGENT } }, 2, REQUEST_TIMEOUT_MS, fetchImpl);
    if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
    return response.text();
  };
  for (let read = 1; ; read += 1) {
    const manifest = JSON.parse(await get('manifest.json'));
    const body = await get('articles.json');
    if (createHash('sha256').update(body).digest('hex') === manifest.fileHashes?.['articles.json']) {
      const articles = JSON.parse(body);
      if (!Array.isArray(articles) || articles.length === 0) throw new Error('articles.json: empty registry');
      return articles;
    }
    if (read === RELEASE_READS) throw new Error('articles.json does not match its manifest');
    await wait(RELEASE_READ_WAIT_MS);
  }
}

/** The runner generates only with an explicit `paused: false`, so only that counts as active. */
async function readPause({ now, getToken, fetchImpl }) {
  const token = await getToken();
  if (!token) throw new Error('no Firestore token');
  const response = await fetchRetry(RUNNER_CONFIG_URL, { headers: { Authorization: `Bearer ${token}` } }, 2, REQUEST_TIMEOUT_MS, fetchImpl);
  if (!response.ok) throw new Error(`corpus_runner: HTTP ${response.status}`);
  const document = await response.json();
  if (document.fields?.paused?.booleanValue !== false) return 'paused';
  const changedAt = Date.parse(document.updateTime);
  if (!Number.isFinite(changedAt)) throw new Error('corpus_runner: no update time');
  // The document keeps no history. If it changed inside the measured windows,
  // the low count may come from a pause that has just ended.
  return now.getTime() - changedAt < WINDOWS * DAY_MS ? 'pending' : 'active';
}

const datastoreToken = () => getServiceAccountToken([DATASTORE_SCOPE], { logInfo: () => {}, logError: () => {} });

export async function runBorderArticlesMonitor({
  now = new Date(),
  getToken = datastoreToken,
  fetchImpl = fetch,
  wait = sleep,
  outputFile = '',
  log = console,
} = {}) {
  let status;
  let detail = '';
  try {
    const counts = borderArticleWindows(await readRegistry({ fetchImpl, wait }), now);
    detail = `last 24 h=${counts[0]}, previous 24 h=${counts[1]}, minimum=${MIN_DAILY_ARTICLES}`;
    if (counts.some((count) => count >= MIN_DAILY_ARTICLES)) status = 'ok';
    else {
      const generation = await readPause({ now, getToken, fetchImpl });
      status = generation === 'active' ? 'alarm' : generation;
    }
  } catch (error) {
    status = 'unavailable';
    detail = [detail, error instanceof Error ? error.message : String(error)].filter(Boolean).join('; ');
  }

  if (outputFile) appendFileSync(outputFile, `status=${status}\n`);
  log.log(`[border-articles] status=${status}; ${detail}`);
  return status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const status = await runBorderArticlesMonitor({ outputFile: process.env.GITHUB_OUTPUT });
  // A check that cannot read its source must show up as a failed run: the pause
  // it watches for would otherwise go unseen again.
  if (status === 'unavailable') process.exitCode = 1;
}
