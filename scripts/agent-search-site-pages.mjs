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
/** Above this share of missing pages of one kind the site is not well: keep the deployed Worker. */
const MAX_LOST_SHARE = 0.05;
/** A page removed since the last sitemap must not stop a small family. */
const LOST_ALWAYS_ALLOWED = 1;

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
  { kind: 'jobs', sitemaps: ['sector', 'auto-sector-hubs', 'professions', 'profession-cities', 'profession-cantons', 'career-landings', 'recency'] },
  { kind: 'jobMarket', sitemaps: ['job-market'] },
];
/**
 * Canton job sitemaps are named in the index. The file without a language opens with the canton hub in
 * the four languages; those ending in -en, -de or -fr list city pages and job ads.
 */
const CANTON_JOBS_SITEMAP_RX = /^(sitemap-jobs-(?!expired|legacy)[a-z-]+?)(?:-(?:en|de|fr))?\.xml$/;
/** Ticino has no file without a language: its hub is read from here, the other languages from its hreflang. */
const TICINO_HUB = { sitemap: 'sitemap-jobs-ticino', url: `${SITE_ORIGIN}/cerca-lavoro-ticino/` }; // cathedral-allow: TI hub

const localeOf = (url) => /^https:\/\/[^/]+\/(en|de|fr)\//.exec(url)?.[1] ?? 'it';
const locs = (xml) => [...xml.matchAll(/<url>\s*<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1].replaceAll('&amp;', '&'));

/** Kinds whose <head> carries figures of the day; the Worker keeps the text until its next deploy. */
const DAILY_KINDS = new Set(['border', 'jobs', 'jobHub', 'jobMarket']);
const NUMBER = "\\d[\\d.,'’\\s]*";
const COUNTED = 'posti|offert[ae]|annunci|annuncio|lavori|posizioni|aziende|datori|openings?|positions?|jobs?|vacanc(?:y|ies)|ads|offers?|employers|companies|Stellen|Stellenangebote|Jobs|Arbeitgeber|Firmen|postes?|offres?|emplois?|annonces?|employeurs|entreprises';
/** «7426 posti», «26 offene Stellen», «7 Apotheker-Stellen»: one word may stand between the number and the noun. */
const COUNT_RX = new RegExp(`(?<![\\p{L}\\d])${NUMBER}(?:[\\p{L}-]+[\\s-])?(?:${COUNTED})(?![\\p{L}])`, 'iu');
const TITLE_COUNT_RX = new RegExp(`(\\s*(?:\\s[—–-]|:))\\s*${NUMBER}((?:[\\p{L}-]+[\\s-])?(?:${COUNTED}))(?![\\p{L}])(\\s(?:per|for|as|für|als|pour|comme)\\s.+)?.*$`, 'iu');
/** «Posti liberi: 4», «Offerte per Cuoco: 22»: the number closes the sentence or the title; a year is not a count. */
const TRAILING_COUNT_RX = new RegExp(`((?<![\\p{L}])(?:${COUNTED})(?![\\p{L}])[^:.!?]*?)\\s*(?:\\s[—–-]|:)\\s*(?!20\\d{2}[.!?…]?$)\\d[\\d.,'’]*[.!?…]?$`, 'iu');
/** What follows the last separator of a title. */
const TITLE_TAIL_RX = /\s*(?:\s[—–-]|:)\s((?:(?!\s[—–-]\s|:\s).)+)$/u;
/** A clock time or a full date: when the page was built. */
const BUILD_MOMENT_RX = /\b\d{1,2}:\d{2}\b|\b\d{1,2}(?:\.|er)?\s\p{L}+\s20\d{2}\b|\b\p{L}+\s\d{1,2},\s20\d{2}\b|\b\d{1,2}[./]\d{1,2}[./]20\d{2}\b/u;
/** In place of a crossing's timestamped reading: what the page shows whenever it is opened. */
const LIVE_READING = {
  it: 'Tempi di attesa in diretta al valico di confine.',
  en: 'Live wait time at this border crossing.',
  de: 'Aktuelle Wartezeit an diesem Grenzübergang.',
  fr: 'Temps d’attente en direct à ce poste-frontière.',
};

/**
 * Leaves out what the build counted that day, and nothing else: «Lavoro in Zurigo 2026 — 7426 posti oggi» →
 * «Lavoro in Zurigo 2026»; «22 offerte per Cuoco: …» → «Offerte per Cuoco: …»; a sentence with a count
 * further on, or with the moment of the build, goes, and so does the end of a title that dates it. Salaries,
 * years and durations stay.
 */
export function withoutDailyFigures({ title, excerpt }, kind, lang = 'it') {
  const sentences = excerpt.split(/(?<=[.!?…])\s+/).map((sentence) => {
    const rest = COUNT_RX.exec(sentence)?.index === 0
      ? sentence.replace(new RegExp(`^${NUMBER}(?=\\p{L})`, 'u'), '')
      : sentence;
    if (COUNT_RX.test(rest) || TRAILING_COUNT_RX.test(rest) || BUILD_MOMENT_RX.test(rest)) return '';
    return rest.charAt(0).toUpperCase() + rest.slice(1);
  });
  // A crossing's description is one timestamped reading, whatever its sentences.
  const reading = kind === 'border' && /\b\d{1,2}:\d{2}\b/.test(excerpt);
  const undated = title.replace(TITLE_TAIL_RX, (all, tail) => (BUILD_MOMENT_RX.test(tail) ? '' : all)) || title;
  return {
    title: undated.replace(TRAILING_COUNT_RX, '$1').replace(TITLE_COUNT_RX, (_, separator, noun, rest) => (rest ? `${separator} ${noun}${rest}` : '')) || title,
    excerpt: reading ? LIVE_READING[lang] : sentences.filter(Boolean).join(' '),
  };
}

/** At most EXCERPT_MAX characters, ending where a sentence or at least a word ends. */
export function clipExcerpt(text) {
  if (text.length <= EXCERPT_MAX) return text;
  const head = text.slice(0, EXCERPT_MAX);
  const sentence = /^.*[.!?](?=\s)/su.exec(head)?.[0] ?? '';
  if (sentence.length >= EXCERPT_MAX / 2) return sentence;
  return `${head.slice(0, head.slice(0, -1).lastIndexOf(' ')).replace(/[\s,;:·—–-]+$/u, '')}…`;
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
      versions.map((v) => clipExcerpt(v?.texts.excerpt ?? '')),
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
  // A sitemap can only speak for this site: anything else would end up in the answers of the search.
  const ours = (url) => url.startsWith(`${SITE_ORIGIN}/`);
  for (const { kind, sitemaps, exclude } of SITE_PAGE_FAMILIES) {
    for (const name of sitemaps) {
      const listed = locs(await readText(fetchImpl, `${SITE_ORIGIN}/sitemap-${name}.xml`));
      const kept = listed.filter((url) => ours(url) && !exclude?.test(new URL(url).pathname) && !/\.\w{2,4}$/.test(url));
      if (!kept.length) throw new Error(`sitemap-${name}.xml lists no page`);
      add(kind, kept);
    }
  }
  const index = await readText(fetchImpl, `${SITE_ORIGIN}/sitemap.xml`);
  const cantonSitemaps = [...index.matchAll(/<loc>\s*[^<\s]*\/([^/<\s]+\.xml)\s*<\/loc>/g)].map((m) => m[1]).filter((f) => CANTON_JOBS_SITEMAP_RX.test(f));
  if (!cantonSitemaps.length) throw new Error('sitemap.xml names no canton job sitemap');
  const cantonsWithHub = new Set();
  // The hub keeps its kind even when a listing sitemap names it too.
  const addHubs = (urls) => { for (const url of urls) wanted.set(url, 'jobHub'); };
  addHubs([TICINO_HUB.url]);
  for (const file of cantonSitemaps) {
    // `/<section>/` or `/<locale>/<section>/`: the hub, never a job ad.
    const hubs = locs(await readText(fetchImpl, `${SITE_ORIGIN}/${file}`)).slice(0, 4)
      .filter((url) => ours(url) && /^\/(?:(?:en|de|fr)\/)?[^/]+\/$/.test(new URL(url).pathname));
    if (hubs.length) cantonsWithHub.add(CANTON_JOBS_SITEMAP_RX.exec(file)[1]);
    addHubs(hubs);
  }
  const hubless = [...new Set(cantonSitemaps.map((file) => CANTON_JOBS_SITEMAP_RX.exec(file)[1]))].filter((canton) => canton !== TICINO_HUB.sitemap && !cantonsWithHub.has(canton));
  if (hubless.length) throw new Error(`no job hub in ${hubless.join(', ')}`);

  const queue = [...wanted];
  const answers = [];
  /** Pages of each kind that did not answer, or that a sitemap lists and the site no longer has. */
  const lost = new Map();
  const lose = (kind, reason) => lost.set(kind, [...(lost.get(kind) ?? []), reason]);
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [url, kind] = next;
      try {
        const html = await readText(fetchImpl, url);
        if (!html) lose(kind, `${url} is gone`);
        const head = html.split(/<\/head>/i)[0];
        const texts = html ? parsePageHead(head, url) : null;
        answers.push({ url, kind, texts: texts && DAILY_KINDS.has(kind) ? withoutDailyFigures(texts, kind, localeOf(url)) : texts, alternates: headAlternates(head, url) });
        // The hreflang versions a sitemap does not list are pages of the family too.
        for (const alternate of html ? Object.values(headAlternates(head, url)) : []) {
          if (!wanted.has(alternate) && alternate.startsWith(`${SITE_ORIGIN}/`)) {
            wanted.set(alternate, kind);
            queue.push([alternate, kind]);
          }
        }
      } catch (error) {
        lose(kind, String(error?.message || error));
      }
    }
  }));
  // Its other languages come from this page alone: one lost request would drop the whole canton.
  if (!answers.some(({ url, texts }) => url === TICINO_HUB.url && texts)) throw new Error(`no job hub in ${TICINO_HUB.sitemap}: ${TICINO_HUB.url} did not answer`);
  // Per kind: thirty calculators missing are lost in four thousand pages, not among the calculators.
  for (const [kind, reasons] of lost) {
    const total = [...wanted.values()].filter((other) => other === kind).length;
    if (reasons.length > Math.max(LOST_ALWAYS_ALLOWED, total * MAX_LOST_SHARE)) {
      throw new Error(`${reasons.length} of ${total} pages of kind ${kind} are missing (first: ${reasons[0]})`);
    }
  }
  // Fetch order depends on the network: sort, so the same site gives the same file.
  const rows = groupPages(answers.sort((a, b) => (a.url < b.url ? -1 : 1)));
  const counts = Object.fromEntries(Object.keys(SITE_PAGE_KINDS).map((kind) => [kind, rows.filter((row) => row[0] === kind).length]));
  const missing = Object.keys(counts).filter((kind) => counts[kind] === 0);
  if (missing.length) throw new Error(`no page of kind ${missing.join(', ')}`);
  log(`${TAG} ${rows.length} pages, ${answers.filter((a) => a.texts).length} language versions, ${[...lost.values()].flat().length} missing: ${JSON.stringify(counts)}`);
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
