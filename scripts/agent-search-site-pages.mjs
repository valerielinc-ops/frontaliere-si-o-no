#!/usr/bin/env node
/**
 * Writes infra/cloudflare-agent-search/site-pages.js: the calculators, border
 * crossings, comparators, premium pages, FAQ and job hubs of the live site,
 * with the title and description of their own <head> in every language.
 *
 * The agent search indexed articles, glossary and guides only, so an action
 * query («calcola stipendio netto», «tempi di attesa Chiasso Brogeda») answered
 * with articles about the tool instead of the tool. Those pages change title a
 * few times a year: reading ~3,900 of them at every index build would be
 * thousands of Worker requests a day, so they are read once per deploy (and
 * once a week, same workflow) and shipped inside the Worker.
 *
 *   node scripts/agent-search-site-pages.mjs [--out <file>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGENT_SEARCH_USER_AGENT,
  LOCALES,
  SITE_ORIGIN,
  SITE_PAGE_KINDS,
  parsePageHead,
  tagAttribute,
} from '../infra/cloudflare-agent-search/agent-search.js';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

const TAG = '[agent-search-site-pages]';
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../infra/cloudflare-agent-search/site-pages.js');
const EXCERPT_MAX = 160;
const CONCURRENCY = 4;
/** Below this share of answered pages the site did not answer: keep the deployed Worker. */
const MIN_ANSWERED_SHARE = 0.95;

/** Account, legal and editorial pages: nothing an agent should be sent to for an answer. */
const NOT_A_TOOL_RX = /^\/(?:autori|benvenuto-frontaliere|buongiorno-frontaliere|chi-siamo|community|contattaci|correzioni|digest-settimanale|eliminazione-dati|gamificazione|mappa-del-sito|metodologia|petizione-[^/]+|privacy|profilo|stato-api|strumento-della-settimana|supporto|termini-di-servizio)\//;

/**
 * Where each kind of page is listed. `head` keeps the first entries of a
 * sitemap: the job sitemaps open with the canton hub in its four languages.
 * @type {Array<{ kind: string, sitemaps: string[], exclude?: RegExp, head?: number }>}
 */
export const SITE_PAGE_FAMILIES = [
  {
    kind: 'tool',
    sitemaps: ['pages', 'salary-hub', 'frontaliere-pillar', 'fr-salaire-net', 'border-wait-map', 'holidays', 'minimum-wage', 'cost-of-living', 'comparisons', 'school-calendar'],
    exclude: NOT_A_TOOL_RX,
  },
  { kind: 'border', sitemaps: ['border-wait'] },
  { kind: 'premiums', sitemaps: ['health-premiums'] },
  { kind: 'faq', sitemaps: ['faq-hub'] },
  { kind: 'jobs', sitemaps: ['sector', 'auto-sector-hubs', 'professions', 'profession-cities', 'profession-cantons', 'career-landings', 'recency', 'job-market'] },
];
/** Canton job sitemaps are named in the index; the hub is their first `<url>` in each language. */
const CANTON_JOBS_SITEMAP_RX = /^sitemap-jobs-(?!expired|legacy)[a-z-]+?(?:-(?:en|de|fr))?\.xml$/;

const localeOf = (url) => /^https:\/\/[^/]+\/(en|de|fr)\//.exec(url)?.[1] ?? 'it';
const locs = (xml) => [...xml.matchAll(/<url>\s*<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1].replaceAll('&amp;', '&'));

/** Kinds whose <head> carries figures of the day; the Worker keeps the text until its next deploy. */
const DAILY_KINDS = new Set(['border', 'jobs']);
const YEAR_RX = /\b20\d{2}\b/g;
const hasFigure = (text) => /\d/.test(text.replace(YEAR_RX, ''));
/** In place of a crossing's timestamped reading: what the page shows whenever it is opened. */
const LIVE_READING = {
  it: 'Tempi di attesa in diretta al valico di confine.',
  en: 'Live wait time at this border crossing.',
  de: 'Aktuelle Wartezeit an diesem Grenzübergang.',
  fr: 'Temps d’attente en direct à ce poste-frontière.',
};

/**
 * «Lavoro in Zurigo 2026 — 7426 posti oggi» → «Lavoro in Zurigo 2026»; «22 offerte per Cuoco: …» →
 * «Offerte per Cuoco: …»; a sentence with a figure anywhere else goes.
 */
export function withoutDailyFigures({ title, excerpt }, lang = 'it') {
  const sentences = excerpt.split(/(?<=[.!?…])\s+/).map((sentence) => {
    if (!hasFigure(sentence)) return sentence;
    const rest = sentence.replace(/^\d[\d.,'’\s]*\s(?=\p{L})/u, '');
    return hasFigure(rest) ? '' : rest.charAt(0).toUpperCase() + rest.slice(1);
  });
  // A crossing's description is one timestamped reading, whatever its sentences.
  const reading = /\b\d{1,2}:\d{2}\b/.test(excerpt);
  return {
    title: title.replace(/\s*(?:\s[—–-]|:)\s*\d[\d.,'’\s]*\s\p{L}.*$/u, '') || title,
    excerpt: reading ? LIVE_READING[lang] : sentences.filter(Boolean).join(' '),
  };
}

/** Language versions a page names in its own <head>; a page alone names itself. */
export function headAlternates(head, url) {
  const urls = {};
  for (const [tag] of head.matchAll(/<link\b[^>]*>/gi)) {
    if (tagAttribute(tag, 'rel')?.toLowerCase() !== 'alternate') continue;
    const lang = tagAttribute(tag, 'hreflang');
    const href = tagAttribute(tag, 'href');
    if (href && LOCALES.includes(lang)) urls[lang] = href;
  }
  urls[localeOf(url)] = url;
  return urls;
}

/** One row per page: kind, URL per language, then title and description per language (empty when not indexable). */
export function groupPages(answers) {
  const byUrl = new Map(answers.filter((a) => a.texts).map((a) => [a.url, a]));
  const rows = [];
  const done = new Set();
  for (const answer of byUrl.values()) {
    if (done.has(answer.url)) continue;
    const versions = LOCALES.map((locale) => byUrl.get(answer.alternates[locale]) ?? (locale === localeOf(answer.url) ? answer : undefined));
    for (const version of versions) if (version) done.add(version.url);
    rows.push([
      answer.kind,
      versions.map((v) => v?.url ?? ''),
      versions.map((v) => v?.texts.title ?? ''),
      versions.map((v) => (v?.texts.excerpt ?? '').slice(0, EXCERPT_MAX)),
    ]);
  }
  return rows;
}

async function readText(fetchImpl, url) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        headers: { 'User-Agent': AGENT_SEARCH_USER_AGENT, Accept: 'text/html,application/xml' },
        signal: AbortSignal.timeout(20_000),
      });
      // A page that is gone is an answer: it is left out, not retried.
      if (response.status === 404 || response.status === 410) return '';
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      return await response.text();
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
}

export async function collectSitePages({ fetchImpl = fetch, log = console.log } = {}) {
  const wanted = new Map();
  const add = (kind, urls) => { for (const url of urls) if (!wanted.has(url)) wanted.set(url, kind); };
  for (const { kind, sitemaps, exclude } of SITE_PAGE_FAMILIES) {
    for (const name of sitemaps) {
      const listed = locs(await readText(fetchImpl, `${SITE_ORIGIN}/sitemap-${name}.xml`));
      const kept = listed.filter((url) => !exclude?.test(new URL(url).pathname) && !/\.\w{2,4}$/.test(url));
      if (!kept.length) throw new Error(`sitemap-${name}.xml lists no page`);
      add(kind, kept);
    }
  }
  const index = await readText(fetchImpl, `${SITE_ORIGIN}/sitemap.xml`);
  const cantonSitemaps = [...index.matchAll(/<loc>\s*[^<\s]*\/([^/<\s]+\.xml)\s*<\/loc>/g)].map((m) => m[1]).filter((f) => CANTON_JOBS_SITEMAP_RX.test(f));
  if (!cantonSitemaps.length) throw new Error('sitemap.xml names no canton job sitemap');
  for (const file of cantonSitemaps) {
    // `/<section>/` or `/<locale>/<section>/`: the hub, never a job ad.
    add('jobs', locs(await readText(fetchImpl, `${SITE_ORIGIN}/${file}`)).slice(0, 4)
      .filter((url) => /^\/(?:(?:en|de|fr)\/)?[^/]+\/$/.test(new URL(url).pathname)));
  }

  const queue = [...wanted];
  const answers = [];
  let failed = 0;
  let firstFailure = '';
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [url, kind] = next;
      try {
        const html = await readText(fetchImpl, url);
        const head = html.split(/<\/head>/i)[0];
        const texts = html ? parsePageHead(head, url) : null;
        answers.push({ url, kind, texts: texts && DAILY_KINDS.has(kind) ? withoutDailyFigures(texts, localeOf(url)) : texts, alternates: headAlternates(head, url) });
        // The hreflang versions a sitemap does not list are pages of the family too.
        for (const alternate of html ? Object.values(headAlternates(head, url)) : []) {
          if (!wanted.has(alternate) && alternate.startsWith(`${SITE_ORIGIN}/`)) {
            wanted.set(alternate, kind);
            queue.push([alternate, kind]);
          }
        }
      } catch (error) {
        failed += 1;
        firstFailure ||= String(error?.message || error);
      }
    }
  }));
  if (failed > wanted.size * (1 - MIN_ANSWERED_SHARE)) {
    throw new Error(`${failed} of ${wanted.size} pages did not answer (first: ${firstFailure})`);
  }
  // Fetch order depends on the network: sort, so the same site gives the same file.
  const rows = groupPages(answers.sort((a, b) => (a.url < b.url ? -1 : 1)));
  const counts = Object.fromEntries(Object.keys(SITE_PAGE_KINDS).map((kind) => [kind, rows.filter((row) => row[0] === kind).length]));
  const missing = Object.keys(counts).filter((kind) => counts[kind] === 0);
  if (missing.length) throw new Error(`no page of kind ${missing.join(', ')}`);
  log(`${TAG} ${rows.length} pages, ${answers.filter((a) => a.texts).length} language versions, ${failed} unanswered: ${JSON.stringify(counts)}`);
  return rows;
}

export const renderModule = (rows) => `// Generated by scripts/agent-search-site-pages.mjs at deploy: do not edit, do not commit.
export const SITE_PAGES = ${JSON.stringify(rows)};
`;

if (isInvokedDirectly(import.meta.url)) {
  const outIndex = process.argv.indexOf('--out');
  collectSitePages()
    .then((rows) => fs.writeFileSync(outIndex > 0 ? process.argv[outIndex + 1] : OUT, renderModule(rows)))
    .catch((error) => {
      console.error(`::error::${TAG} ${error?.message || error}`);
      process.exit(1);
    });
}
