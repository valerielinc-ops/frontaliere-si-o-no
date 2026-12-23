/**
 * Keep the sitemaps registered in Search Console equal to the published ones.
 *
 * Why every file and not only the two indexes. The Sitemaps report "shows only
 * sitemaps that were submitted using this report or the API"
 * (https://support.google.com/webmasters/answer/7451001): the children of an
 * index are crawled but have no row, so an unreadable shard is invisible. The
 * owner asked for all of them to be there (2026-12-23). The limits leave room:
 * 1,000 rows in the report, 500 index files per property, 200 requests/minute
 * per user (https://developers.google.com/webmaster-tools/limits).
 *
 * The list is never written by hand: it is robots.txt plus every index it
 * declares, read from the live site.
 */
import { fetchGsc } from './gsc-fetch.mjs';
import { GSC_SITE_PROPERTY, GSC_SITE_URL } from './gsc-property.mjs';

const DAY_MS = 86_400_000;
const USER_AGENT = 'FrontaliereTicino-SitemapSync/1.0 (+https://frontaliereticino.ch)';
export const SITEMAPS_API = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(GSC_SITE_PROPERTY)}/sitemaps`;

/** Rows the Sitemaps report can show: above this, "all present" cannot be true. */
export const REPORT_ROW_LIMIT = 1000;
/** 200 requests/minute per user: 400 ms between writes stays at 150. */
export const SUBMIT_INTERVAL_MS = 400;
export const MAX_SUBMISSIONS_PER_RUN = 400;
/** A run of failures this long is an outage: the rest waits for the next run. */
export const MAX_CONSECUTIVE_FAILURES = 5;
/** Google has not read a registered sitemap for this long: ask again. */
export const STALE_READ_DAYS = 14;
/** Submitted this long ago and never read: worth a look. */
export const NEVER_READ_DAYS = 3;
/** Google retries a missing sitemap "for a few days, and then stops". */
export const GONE_REMOVAL_DAYS = 30;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isNumberedShard = (loc) => /-\d{3}\.xml$/.test(loc);

/** `Sitemap:` records of a robots.txt, this host only. */
export function parseRobotsSitemaps(text) {
  return [...String(text).matchAll(/^[ \t]*sitemap:[ \t]*(\S+)/gim)]
    .map((match) => match[1])
    .filter(isOwnSitemapUrl);
}

function isOwnSitemapUrl(loc) {
  return loc.startsWith(`${GSC_SITE_URL}/`) && /\.xml$/.test(loc);
}

/**
 * Children of a sitemap index, or null when the document is not a complete
 * index. A truncated answer must not look like a shorter list: everything
 * missing from it would be reported as gone.
 */
export function parseSitemapIndex(xml) {
  const text = String(xml);
  if (!/<sitemapindex[\s>]/.test(text) || !/<\/sitemapindex>\s*$/.test(text)) return null;
  return [...text.matchAll(/<sitemap>([\s\S]*?)<\/sitemap>/g)]
    .map(([, block]) => ({
      loc: block.match(/<loc>\s*([^<]+?)\s*<\/loc>/)?.[1],
      lastmod: block.match(/<lastmod>\s*([^<]+?)\s*<\/lastmod>/)?.[1] ?? null,
    }))
    .filter(({ loc }) => loc && isOwnSitemapUrl(loc));
}

/**
 * Has a sitemap changed since it was submitted? `lastmod` in our main index is
 * a day (the newest entry of the file), so a day equal to the submission day
 * is undecided: the publish time of the index settles it. It also stands in for
 * a missing `lastmod` (news and blog sitemaps have none): those are sent again
 * after every publish, since nothing says they did not change.
 */
export function changedSince({ lastmod, publishedAt }, lastSubmitted) {
  const submitted = Date.parse(lastSubmitted ?? '');
  if (!Number.isFinite(submitted)) return true;
  const published = Date.parse(publishedAt ?? '');
  const modified = Date.parse(lastmod ?? '');
  if (!Number.isFinite(modified)) return published > submitted;
  if (/T/.test(lastmod)) return modified > submitted;
  const submittedDay = new Date(submitted).toISOString().slice(0, 10);
  if (lastmod > submittedDay) return true;
  return lastmod === submittedDay && published > submitted;
}

async function getText(url, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return { text: await response.text(), lastModified: response.headers.get('last-modified') };
}

/** First bytes only: a sitemap may weigh several megabytes. Throws unless it is one. */
export async function readSitemapHead(url, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let head = '';
  while (head.length < 4096 && !/<(?:urlset|sitemapindex)[\s>]/.test(head)) {
    const { done, value } = await reader.read();
    if (done) break;
    head += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  if (!/<(?:urlset|sitemapindex)[\s>]/.test(head)) throw new Error('not a sitemap');
  return head;
}

/**
 * Every published sitemap: the ones robots.txt declares and the children of
 * each index among them. `failures` lists what could not be read; with a
 * failure the list is incomplete and nothing may be called gone.
 */
export async function readPublishedSitemaps({ fetchImpl = fetch } = {}) {
  const published = new Map();
  const failures = [];
  const robots = await getText(`${GSC_SITE_URL}/robots.txt`, fetchImpl);
  const declared = parseRobotsSitemaps(robots.text);
  if (declared.length === 0) throw new Error('robots.txt declares no sitemap');

  const plain = [];
  for (const loc of declared) {
    if (published.has(loc)) continue;
    try {
      if (!/<sitemapindex[\s>]/.test(await readSitemapHead(loc, fetchImpl))) {
        plain.push(loc);
        continue;
      }
      const { text, lastModified } = await getText(loc, fetchImpl);
      const children = parseSitemapIndex(text);
      if (!children?.length) throw new Error('incomplete or empty sitemap index');
      const publishedAt = lastModified ? new Date(lastModified).toISOString() : null;
      const newestChild = children.map(({ lastmod }) => lastmod).filter(Boolean).sort().at(-1) ?? null;
      published.set(loc, { lastmod: publishedAt ?? newestChild, publishedAt, isIndex: true });
      for (const child of children) {
        published.set(child.loc, { lastmod: child.lastmod, publishedAt, isIndex: false });
      }
    } catch (error) {
      failures.push({ loc, reason: error.message });
    }
  }
  // Declared in robots.txt only: like the entries without `lastmod`, sent again after every publish.
  const publishedAt = [...published.values()].map((info) => info.publishedAt).filter(Boolean).sort().at(-1) ?? null;
  for (const loc of plain) {
    if (!published.has(loc)) published.set(loc, { lastmod: null, publishedAt, isIndex: false });
  }
  return { published, failures };
}

/** What to send, and why. Pure: `registered` is the answer of `sitemaps.list`. */
export function planSubmissions(published, registered, now = Date.now()) {
  const byPath = new Map(registered.map((entry) => [entry.path, entry]));
  const plan = [];
  for (const [loc, info] of published) {
    const entry = byPath.get(loc);
    if (!entry) {
      plan.push({ loc, reason: 'missing' });
    } else if (changedSince(info, entry.lastSubmitted)) {
      plan.push({ loc, reason: 'changed' });
    } else {
      const lastContact = Math.max(Date.parse(entry.lastDownloaded ?? '') || 0, Date.parse(entry.lastSubmitted) || 0);
      if (now - lastContact > STALE_READ_DAYS * DAY_MS) plan.push({ loc, reason: 'stale-read' });
    }
  }
  const order = { missing: 0, changed: 1, 'stale-read': 2 };
  return plan.sort((a, b) => order[a.reason] - order[b.reason] || a.loc.localeCompare(b.loc));
}

/**
 * Registered sitemaps the site no longer declares. `removable` needs three
 * facts at once: the address answers 404/410 now, and Google has neither read
 * it nor received it for GONE_REMOVAL_DAYS. Anything else is only reported.
 */
export function classifyUndeclared(entry, httpStatus, now = Date.now()) {
  const gone = httpStatus === 404 || httpStatus === 410;
  const lastContact = Math.max(Date.parse(entry.lastDownloaded ?? '') || 0, Date.parse(entry.lastSubmitted ?? '') || 0);
  return {
    loc: entry.path,
    httpStatus,
    gone,
    removable: gone && lastContact > 0 && now - lastContact > GONE_REMOVAL_DAYS * DAY_MS,
    // A numbered shard disappears when its family gets smaller: expected.
    expected: isNumberedShard(entry.path),
  };
}

/** Problems of the registered sitemaps, from Google's own answer. */
export function registrationProblems(published, registered, now = Date.now()) {
  const byPath = new Map(registered.map((entry) => [entry.path, entry]));
  const problems = [];
  for (const loc of published.keys()) {
    const entry = byPath.get(loc);
    if (!entry) {
      problems.push({ loc, kind: 'missing', detail: 'non risulta in Search Console dopo l’invio' });
      continue;
    }
    if (Number(entry.errors) > 0) problems.push({ loc, kind: 'errors', detail: `${entry.errors} errori segnalati da Google` });
    if (!entry.lastDownloaded && now - Date.parse(entry.lastSubmitted) > NEVER_READ_DAYS * DAY_MS) {
      problems.push({ loc, kind: 'never-read', detail: `inviata il ${entry.lastSubmitted.slice(0, 10)}, mai letta` });
    }
  }
  if (published.size > REPORT_ROW_LIMIT) {
    problems.push({ loc: `${GSC_SITE_URL}/robots.txt`, kind: 'limit', detail: `${published.size} sitemap: il rapporto ne mostra ${REPORT_ROW_LIMIT}` });
  }
  return problems;
}

/**
 * Problems of this run's own requests. A changed sitemap Google already lists
 * stays listed when its PUT fails, so `registrationProblems` cannot see it.
 */
export function submissionProblems({ failed, stopped, deferred }) {
  const problems = failed.map(({ loc, error }) => ({ loc, kind: 'submit-failed', detail: `invio non riuscito (${error})` }));
  if (stopped) problems.push({ loc: `${GSC_SITE_URL}/sitemap.xml`, kind: 'stopped', detail: `invio interrotto (${stopped}), ${deferred} sitemap rimandate` });
  return problems;
}

export async function listRegisteredSitemaps(accessToken) {
  const response = await fetchGsc(SITEMAPS_API, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) throw new Error(`sitemaps.list HTTP ${response.status}`);
  return (await response.json()).sitemap ?? [];
}

/** PUT submits, DELETE removes the row; fetchGsc retries 429, 5xx and network errors. */
export async function writeSitemap(accessToken, loc, method = 'PUT') {
  const response = await fetchGsc(`${SITEMAPS_API}/${encodeURIComponent(loc)}`, {
    method,
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  await response.body?.cancel();
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
}

/** False when the site gives no answer at all: then no sitemap can be blamed for being silent. */
export async function siteAnswers(fetchImpl = fetch) {
  return getText(`${GSC_SITE_URL}/robots.txt`, fetchImpl).then(() => true, () => false);
}

/** Send the plan one by one; stops on 401/403, after a run of failures and at `deadline`. */
export async function submitPlan(plan, submit, { intervalMs = SUBMIT_INTERVAL_MS, max = MAX_SUBMISSIONS_PER_RUN, deadline = Infinity } = {}) {
  const submitted = [];
  const failed = [];
  let consecutive = 0;
  let stopped = null;
  for (const item of plan.slice(0, max)) {
    if (Date.now() > deadline) {
      stopped = 'out-of-time';
      break;
    }
    try {
      await submit(item.loc);
      submitted.push(item);
      consecutive = 0;
    } catch (error) {
      failed.push({ ...item, error: error.message });
      consecutive += 1;
      if (error.status === 401 || error.status === 403) stopped = 'access-denied';
      else if (consecutive >= MAX_CONSECUTIVE_FAILURES) stopped = 'consecutive-failures';
      if (stopped) break;
    }
    if (intervalMs > 0) await sleep(intervalMs);
  }
  return { submitted, failed, stopped, deferred: plan.length - submitted.length - failed.length };
}
