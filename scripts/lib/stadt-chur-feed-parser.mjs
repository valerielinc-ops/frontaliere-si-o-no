import { assertXmlRecordCount, parseCompleteXmlFeed } from './complete-xml-feed.mjs';

/**
 * Stadt Chur (jobs.chur.ch, Rexx Systems ATS) feed parsers.
 *
 * The live feed is RSS 2.0 (`<item>`, textual `<link>`, `<description>`,
 * `<pubDate>`) — NOT Atom, despite the `rss_generator-rss0.php` endpoint and
 * the historical "Atom" naming. Both dialects are handled so the crawler works
 * whether the direct fetch or the morss open-source proxy passthrough served
 * the bytes.
 *
 * Extracted from update-stadt-chur-jobs.mjs so the pure parsing logic is unit
 * testable without running the crawler's main() (which fetches + writes files).
 */

export function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&#x27;/g, "'");
}

/** Parse Atom `<entry>` elements (link via href attr, `<summary>`, `<updated>`). */
export function parseAtomEntries(xmlText = '') {
  const feed = parseCompleteXmlFeed(xmlText, {
    source: 'Stadt Chur Atom feed',
    rootPath: ['feed'],
    containerPath: ['feed'],
    recordsPath: ['feed', 'entry'],
    nextLinkPath: ['feed', 'link'],
  });
  const entries = [];
  const entryRegex = /<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/g;
  let match;
  let scannedRecordCount = 0;
  while ((match = entryRegex.exec(xmlText)) !== null) {
    scannedRecordCount += 1;
    const block = match[1];
    const get = (tag) => {
      const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
      return m ? decodeHtmlEntities(m[1].trim()) : '';
    };
    const getAttr = (tag, attr) => {
      const m = block.match(new RegExp(`<${tag}[^>]*\\s${attr}="([^"]*)"`));
      return m ? decodeHtmlEntities(m[1].trim()) : '';
    };
    const title = get('title');
    const link = getAttr('link', 'href') || get('link');
    if (!title || !link) {
      throw new Error(`Stadt Chur Atom feed: entry ${scannedRecordCount} is missing title or detail URL`);
    }
    entries.push({
      title,
      link,
      id: get('id'),
      summary: get('summary'),
      updated: get('published'),
      category: getAttr('category', 'term'),
    });
  }
  assertXmlRecordCount('Stadt Chur Atom feed', feed.records.length, scannedRecordCount);
  return entries;
}
/**
 * `<content:encoded>` (or any other namespace prefix — the exact prefix
 * depends on which tool serialized the feed, e.g. morss's full-text mode
 * assigns its own generated prefix) holds the full readable body when the
 * feed was fetched in full-text mode instead of raw passthrough.
 */
function extractEncodedContent(block) {
  const m = block.match(/<(?:[\w.-]+:)?encoded(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?encoded>/);
  if (!m) return '';
  return decodeHtmlEntities(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim());
}

/** Parse RSS 2.0 `<item>` elements (textual `<link>`, `<description>`, `<pubDate>`). */
export function parseRssItems(xmlText = '') {
  const feed = parseCompleteXmlFeed(xmlText, {
    source: 'Stadt Chur RSS feed',
    rootPath: ['rss'],
    containerPath: ['rss', 'channel'],
    recordsPath: ['rss', 'channel', 'item'],
    nextLinkPath: ['rss', 'channel', 'atom:link'],
  });
  const entries = [];
  const itemRegex = /<item[^>]*>([\s\S]*?)<\/item>/g;
  let match;
  let scannedRecordCount = 0;
  while ((match = itemRegex.exec(xmlText)) !== null) {
    scannedRecordCount += 1;
    const block = match[1];
    const get = (tag) => {
      const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
      return m ? decodeHtmlEntities(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim()) : '';
    };
    const link = get('link') || get('guid');
    const title = get('title');
    if (!title || !link) {
      throw new Error(`Stadt Chur RSS feed: item ${scannedRecordCount} is missing title or source URL`);
    }
    // Only keep real job-detail links (Rexx emits `...-de-jNNNN.html`) hosted
    // on jobs.chur.ch itself; skip channel/self rows, malformed items, or
    // (when served via the untrusted morss proxy) links pointing off-domain.
    if (!/j\d+\.html/i.test(link) || !link.startsWith('https://jobs.chur.ch/')) continue;
    entries.push({
      title,
      link,
      id: get('guid') || link,
      summary: get('description'),
      content: extractEncodedContent(block),
      updated: get('pubDate'),
      category: get('category'),
    });
  }
  assertXmlRecordCount('Stadt Chur RSS feed', feed.records.length, scannedRecordCount);
  return entries;
}

/**
 * Dispatch on the actual feed dialect so the crawler works whether the direct
 * fetch (Atom) or the morss proxy (RSS 2.0) served the bytes.
 */
export function parseFeed(xmlText = '') {
  if (/<entry[\s>]/.test(xmlText)) {
    const atom = parseAtomEntries(xmlText);
    if (atom.length) return atom;
  }
  return parseRssItems(xmlText);
}

/**
 * Parse the `items` array of an rss2json.com (https://rss2json.com) API
 * response into the same entry shape the XML parsers above produce, so
 * `buildJob()` never needs to know which source served the data.
 *
 * Tertiary fallback (morss.it outage, 2026-08-20 → 2026-08-26, #6560):
 * rss2json.com fetches+parses the feed server-side and returns it as JSON —
 * no XML dialect to detect, and its egress IP is independent of morss.it's.
 * Same untrusted-proxy safety filter as `parseRssItems` (#4129): only keep
 * items whose link is a real Rexx job-detail URL on `jobs.chur.ch` itself.
 */
export function parseRss2JsonItems(items = []) {
  const entries = [];
  for (const item of Array.isArray(items) ? items : []) {
    const link = String(item?.link || item?.guid || '');
    if (!String(item?.title || '').trim() || !link) {
      throw new Error('Stadt Chur rss2json response contains an item without title or source URL');
    }
    if (!/j\d+\.html/i.test(link) || !link.startsWith('https://jobs.chur.ch/')) continue;
    entries.push({
      title: String(item?.title || ''),
      link,
      id: String(item?.guid || link),
      summary: String(item?.description || ''),
      content: String(item?.content || ''),
      updated: String(item?.pubDate || ''),
      category: Array.isArray(item?.categories) ? String(item.categories[0] || '') : '',
    });
  }
  return entries;
}
