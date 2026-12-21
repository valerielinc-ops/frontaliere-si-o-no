import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { forumDraft } from './lib/seo-forum-drafts.mjs';

const source = 'https://swissforum.co.uk/latest.rss';
const origin = new URL(source).origin;
const maxBytes = 1024 * 1024;
const recentDays = 14;
const day = 24 * 60 * 60 * 1000;

const parser = new XMLParser({ parseTagValue: false, processEntities: false });

function canonicalThread(link) {
  const url = typeof link === 'string' && URL.parse(link);
  if (!url || url.origin !== origin || url.username || url.password) return null;
  const match = /^\/t\/([a-z0-9_-]+)\/([1-9][0-9]*)\/?$/i.exec(url.pathname);
  return match ? { id: match[2], url: origin + '/t/' + match[1] + '/' + match[2] } : null;
}

function parseTopics(xml) {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml) || XMLValidator.validate(xml) !== true) {
    throw new Error('invalid_xml');
  }
  const channel = parser.parse(xml).rss?.channel;
  if (!channel || typeof channel !== 'object' || Array.isArray(channel)) throw new Error('invalid_feed');
  return Array.isArray(channel.item) ? channel.item : [channel.item].filter(Boolean);
}

async function readFeed(fetchFeed) {
  const response = await fetchFeed(source, {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(12000),
    headers: { 'User-Agent': 'FrontaliereSEO/1.0 (public RSS monitor)' },
  });
  if (response.status >= 300 && response.status < 400) throw new Error('redirect_refused');
  if (!response.ok) throw new Error('http_' + response.status);
  if (!response.body || !/^(?:application\/(?:rss\+xml|xml)|text\/xml)\b/i.test(response.headers.get('content-type') ?? '')) {
    throw new Error('invalid_feed');
  }

  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new Error('feed_too_large');
    chunks.push(chunk);
  }
  return parseTopics(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)));
}

export async function monitorForum({ now = new Date(), fetchFeed = fetch } = {}) {
  const common = {
    source,
    checkedAt: now.toISOString(),
    recentDays,
    affiliateLinks: 'disabled_without_verified_rules_and_human_ledger',
  };
  let items;
  try {
    items = await readFeed(fetchFeed);
  } catch (error) {
    // Never serialize a transport exception that may contain raw feed data.
    const reason = /^(?:invalid_(?:xml|feed)|redirect_refused|http_\d{3}|feed_too_large)$/.test(error?.message)
      ? error.message
      : 'feed_unavailable';
    return { ...common, status: 'unavailable', reason, counts: null, queue: [] };
  }

  const counts = { read: items.length, invalid: 0, duplicate: 0, closed: 0, stale: 0, unrelated: 0, research: 0, draft: 0 };
  const seen = new Set();
  const queue = [];
  for (const item of items) {
    const thread = canonicalThread(item?.link);
    const published = typeof item?.pubDate === 'string' ? Date.parse(item.pubDate) : NaN;
    const title = item?.title;
    if (!thread || !Number.isFinite(published) || published > now.getTime() || typeof title !== 'string') {
      counts.invalid++;
      continue;
    }
    if (seen.has(thread.id)) {
      counts.duplicate++;
      continue;
    }
    seen.add(thread.id);
    if (item['discourse:topicClosed'] === 'true' || item['discourse:topicArchived'] === 'true') {
      counts.closed++;
      continue;
    }
    if (now.getTime() - published > recentDays * day) {
      counts.stale++;
      continue;
    }
    const candidate = forumDraft(title, typeof item.description === 'string' ? item.description : '');
    if (!candidate) {
      counts.unrelated++;
      continue;
    }
    counts[candidate.status]++;
    queue.push({ ...thread, publishedAt: new Date(published).toISOString(), ...candidate });
  }
  queue.sort((a, b) => Number(b.status === 'draft') - Number(a.status === 'draft') ||
    b.publishedAt.localeCompare(a.publishedAt));
  return { ...common, status: 'ok', counts, queue };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const report = await monitorForum();
  const json = JSON.stringify(report, null, 2) + '\n';
  if (process.argv[2]) await writeFile(process.argv[2], json);
  else process.stdout.write(json);
  if (report.status !== 'ok') process.exitCode = 1;
}
