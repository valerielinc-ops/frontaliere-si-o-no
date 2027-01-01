#!/usr/bin/env node
// Confronta un campione per sezione con il corpus pubblicato e le pagine vive.
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ARTICLES_API_BASE } from './lib/articles-api-base.mjs';
import { assertCorpusObserved } from './lib/assert-corpus-observed.mjs';
import { decodeHtmlEntities } from './lib/decode-html-entities.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { repairSerpSnippet } from '../build-plugins/shared/clauseTail.mjs';
import routes from './lib/section-shard-slugs.json' with { type: 'json' };

const LABEL = '[audit-article-corpus-drift]';
const SITE = 'https://frontaliereticino.ch';
const LOCALES = ['it', 'en', 'de', 'fr'];
const SECTIONS = {
  frontaliere: { registry: 'articles.json', key: 'blog', route: 'articolifrontaliere', sitemap: 'sitemap-blog.xml' },
  svizzera: { registry: 'swiss-articles.json', key: 'swiss', route: 'articolisvizzera', sitemap: 'sitemap-blog-ch.xml' },
};
const CATEGORIES = ['content-mismatch', 'fetch-or-liveness', 'not-published', 'ok'];
const MIN_PARAGRAPH_LENGTH = 30;
const DESCRIPTION_BUDGET = 150;

function parseArgs(argv) {
  const args = { section: 'all', sampleSize: 20, report: join(tmpdir(), 'article-corpus-drift-report.json') };
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = argv.slice(i, i + 2);
    if (!value || value.startsWith('--')) throw new Error(`Valore mancante per ${flag}`);
    if (flag === '--section') args.section = value;
    else if (flag === '--sample-size') args.sampleSize = Number(value);
    else if (flag === '--report') args.report = value;
    else if (flag === '--only-ids') args.onlyIds = [...new Set(value.split(',').map((id) => id.trim()).filter(Boolean))];
    else throw new Error(`Argomento sconosciuto: ${flag}`);
  }
  if (args.section !== 'all' && !Object.hasOwn(SECTIONS, args.section)) throw new Error('Sezione sconosciuta');
  if (!Number.isSafeInteger(args.sampleSize) || args.sampleSize < 1) throw new Error('Campione non valido');
  return args;
}

function normalize(text) {
  return decodeHtmlEntities(String(text ?? '').replace(/<!--[^]*?-->|<\/?[a-z][\w:-]*\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi, ''))
    .replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (entity, code) => {
      const point = Number(code.replace(/^x/i, '0x'));
      return point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    })
    .normalize('NFC').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
}

function plainMarkdown(text) {
  return text.replace(/\[([^\]]+)\]\([^\n)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/(^|[\s([>{"'“‘])(_{1,3})(?=\S)([^\n]*?\S)\2(?=$|[\s)\]}.,!?;:'"”’<])/g, '$1$3');
}

function paragraphs(translations) {
  return Object.entries(translations).filter(([key]) => /^body\d+$/.test(key))
    .flatMap(([, body]) => body.split(/\r?\n\s*\r?\n/))
    .flatMap((block) => block.split(/\r?\n(?=\s*(?:#{1,6}\s|[-+*]\s|\d+[.)]\s|[|>]))/))
    .map((block) => block.trim().replace(/^#{1,6}[^\n]*(?:\n|$)/, '').trim())
    .filter((block) => !block.startsWith('|'))
    .map((block) => normalize(plainMarkdown(block.replace(/^>\s?|^(?:[-+*]|\d+[.)])\s+/, ''))))
    .filter((block) => block.length >= MIN_PARAGRAPH_LENGTH);
}

function attribute(tag, name) {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
  return match?.[1] ?? match?.[2];
}

function articleSchema(html) {
  for (const [, tag, data] of html.matchAll(/(<script\b[^>]*>)([^]*?)<\/script\s*>/gi)) {
    if (attribute(tag, 'type') !== 'application/ld+json') continue;
    try {
      const schema = JSON.parse(data);
      const nodes = schema?.['@graph'] ?? [schema].flat();
      const article = nodes.find((node) => [node?.['@type']].flat()
        .some((type) => ['Article', 'NewsArticle', 'BlogPosting', 'Event', 'WebPage'].includes(type)));
      if (article) return article;
    } catch {
      // Uno script estraneo o illeggibile non identifica il pezzo.
    }
  }
  return {};
}

// Marcatori emessi da boostDescriptionForCtr e clampMetaDescription.
const DESCRIPTION_SUFFIX = {
  it: /^(?:Aggiornato 20\d{2}\.|Scopri guide pratiche\b)/,
  en: /^(?:Updated for 20\d{2}\.|Explore practical guides\b)/,
  de: /^(?:Aktualisiert 20\d{2}\.|Entdecke praktische Ratgeber\b)/,
  fr: /^(?:Mis à jour 20\d{2}\.|Découvrez des guides pratiques\b)/,
};

function descriptionMatches(expected, actual, full, locale) {
  if (actual === expected) return true;
  // Il JSON-LD conserva l'estratto integrale, anche dopo taglio e completamento.
  if (!actual || full !== expected || actual.length > DESCRIPTION_BUDGET) return false;
  if (expected.length < DESCRIPTION_BUDGET && actual.startsWith(expected)) {
    return /^[\s.!?…(]/.test(actual.slice(expected.length));
  }
  if (expected.length <= DESCRIPTION_BUDGET) return false;
  const prefix = actual.replace(/…$/, '').trimEnd();
  if (expected.startsWith(prefix) && (/[.!?…]$/.test(actual) || expected[prefix.length] === ' ')) {
    return true;
  }
  // Il taglio per frase può essere seguito dal marcatore annuale o dal
  // completamento localizzato. Ogni parola precedente deve coincidere.
  const suffix = DESCRIPTION_SUFFIX[locale];
  return Boolean(suffix && [...actual.matchAll(/[.!?] +/g)].some(({ index, 0: boundary }) => {
    const end = index + boundary.length;
    return expected.startsWith(actual.slice(0, end)) && suffix.test(actual.slice(end));
  }));
}

const CLOCK_TOLERANCE_MS = 60_000;

// Di quanto la data della pagina segue quella del corpus. NaN se una delle due manca.
function dateLead(expected, actual) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(expected)) return Date.parse(actual.slice(0, 10)) - Date.parse(expected);
  const zone = /(?:Z|[+-]\d\d:\d\d)$/i;
  if (zone.test(expected)) return Date.parse(actual) - Date.parse(expected);
  return Date.parse(`${actual.replace(zone, '')}Z`) - Date.parse(`${expected}Z`);
}

export function compareArticle(record, html, { date, updatedAt }) {
  const schema = articleSchema(html);
  const body = html.match(/<article\b[^>]*>([^]*?)<\/article\s*>/i)?.[1];
  if (!body) return { category: 'fetch-or-liveness', reason: 'HTML senza corpo articolo' };
  const content = body
    .replace(/<(script|style|template)\b[^>]*>[^]*?<\/\1\s*>/gi, '')
    .replace(/<section\b[^>]*\bdata-article-related\b[^>]*>[^]*?<\/section\s*>/gi, '')
    .replace(/<\/?(?:p|li|section|div|h[1-6]|br|td|th|tr|blockquote)\b[^>]*>/gi, ' ');
  const pageText = normalize(content);
  const title = normalize(body.match(/<h1\b[^>]*>([^]*?)<\/h1\s*>/i)?.[1] ?? schema.headline);
  const meta = [...html.matchAll(/<meta\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)]
    .map(([tag]) => tag).find((tag) => attribute(tag, 'name')?.toLowerCase() === 'description');
  const description = normalize(meta && attribute(meta, 'content'));
  const expectedTitle = normalize(plainMarkdown(record.meta.title)).replace(/\s*\|\s*Frontaliere Ticino$/i, '');
  const expectedDescription = repairSerpSnippet(normalize(plainMarkdown(record.meta.excerpt)));
  const differences = [];
  const add = (field, corpus, page) => differences.push({ field, corpus: corpus.slice(0, 120), page: page.slice(0, 120) });
  // In italiano titolo e descrizione della pagina vengono dal record SEO, che l'API
  // non pubblica: uno scarto lì non dice se la pagina è rimasta indietro.
  if (record.locale !== 'it') {
    if (title !== expectedTitle) add('title', expectedTitle, title);
    if (expectedDescription && !descriptionMatches(expectedDescription, description, normalize(schema.description), record.locale)) {
      add('description', expectedDescription, description);
    }
  }
  // Lo schema Event descrive le date dell'evento, non quelle editoriali.
  if (schema['@type'] !== 'Event') {
    const published = normalize(schema.datePublished);
    if (date && !(Math.abs(dateLead(date, published)) <= CLOCK_TOLERANCE_MS)) add('datePublished', date, published);
    // Una pagina rigenerata dichiara una revisione più recente del corpus: è indietro solo se più vecchia.
    const modified = normalize(schema.dateModified);
    if (updatedAt && !(dateLead(updatedAt, modified) >= -CLOCK_TOLERANCE_MS)) add('dateModified', updatedAt, modified);
  }
  for (const paragraph of paragraphs(record.translations)) {
    if (!pageText.includes(paragraph)) {
      const start = pageText.indexOf(paragraph.slice(0, 24));
      add('paragraph', paragraph, start < 0 ? '' : pageText.slice(start));
    }
  }
  if (differences.length) return { category: 'content-mismatch', differences };
  return { category: 'ok' };
}

export function categorizeLocaleVerdicts(verdicts) {
  if (LOCALES.some((locale) => !CATEGORIES.includes(verdicts[locale]))) return 'fetch-or-liveness';
  return CATEGORIES.find((category) => Object.values(verdicts).includes(category));
}

function pacedFetch() {
  let lastStart = -Infinity;
  return async (url) => {
    const wait = 500 - (performance.now() - lastStart);
    if (wait > 0) await sleep(Math.ceil(wait));
    lastStart = performance.now();
    return fetch(url, {
      redirect: 'manual',
      headers: { 'User-Agent': 'FrontaliereTicino-ArticleCorpusDriftAudit/1.0', 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(15_000),
    });
  };
}

async function api(request, path, format = 'json') {
  const response = await request(`${ARTICLES_API_BASE}/${path}`);
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response[format]();
}

function pageUrl(section, locale, slug) {
  return `${SITE}/${locale === 'it' ? '' : `${locale}/`}${routes[section.route][locale]}/${encodeURIComponent(slug)}/`;
}

export async function checkPage(request, url, record, dates) {
  try {
    const response = await request(url);
    if (response.status === 404) return { category: 'not-published', url, reason: 'HTTP 404' };
    if (!response.ok) return { category: 'fetch-or-liveness', url, reason: `HTTP ${response.status}` };
    const html = await response.text();
    const lang = attribute(html.match(/<html\b[^>]*>/i)?.[0] ?? '', 'lang');
    if (lang && lang.split('-')[0].toLowerCase() !== record.locale) {
      return { category: 'not-published', url, reason: `Lingua servita: ${lang}` };
    }
    return { ...compareArticle(record, html, dates), url };
  } catch (error) {
    return { category: 'fetch-or-liveness', url, reason: error.message };
  }
}

function sitemapDates(xml) {
  return new Map([...xml.matchAll(/<url>([^]*?)<\/url>/g)].map(([, entry]) => [
    normalize(entry.match(/<loc>([^<]+)<\/loc>/)?.[1]),
    normalize(entry.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1]),
  ]));
}

export function selectSample(registry, { onlyIds, sampleSize }, now = Date.now()) {
  const pool = registry.filter(({ date }) => date === '' || Date.parse(date) <= now);
  if (onlyIds) return pool.filter(({ id }) => onlyIds.includes(id));
  const sample = [];
  while (sample.length < sampleSize && pool.length) {
    sample.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  }
  return sample;
}

function validateRecord(record, section, locale, id) {
  if (record?.schemaVersion !== 1 || record.section !== section || record.locale !== locale
      || record.id !== id || !record.meta?.title?.trim() || typeof record.meta?.excerpt !== 'string'
      || !record.translations || !Object.entries(record.translations)
        .some(([key, value]) => /^body\d+$/.test(key) && typeof value === 'string' && value.trim())) {
    throw new Error('Contenuto API assente o illeggibile');
  }
}

async function audit(request, args, manifest, load, previous, samePublication = false) {
  const slugs = await load('slugs.json');
  if (slugs.commit !== manifest.commit) throw new Error('Manifest e registro slug di revisioni diverse');
  const sections = {};
  for (const [name, section] of Object.entries(SECTIONS)) {
    if (args.section !== 'all' && args.section !== name) continue;
    const registry = await load(section.registry);
    if (!Array.isArray(registry) || registry.some(({ id, date, commit }) =>
      !id || (date !== '' && !Number.isFinite(Date.parse(date))) || commit !== manifest.commit)) {
      throw new Error(`Registro API incoerente: ${section.registry}`);
    }
    const dates = sitemapDates(await load(section.sitemap, 'text'));
    if (!dates.size) throw new Error(`Sitemap API illeggibile: ${section.sitemap}`);
    const sample = selectSample(registry, {
      ...args, onlyIds: previous?.[name]?.results.map(({ articleId }) => articleId) ?? args.onlyIds,
    });
    const bodyApi = manifest.capabilities?.articleBodies;
    if (bodyApi?.schemaVersion !== 1 || bodyApi.sections?.[name]?.status !== 'public') {
      throw new Error(`API dei testi non disponibile: ${name}`);
    }
    const indexes = new Map();
    for (const locale of LOCALES) {
      const indexPath = bodyApi.sections[name].locales?.[locale]?.index;
      if (!indexPath) throw new Error(`Indice dei testi assente: ${name}/${locale}`);
      const index = await load(indexPath);
      if (index.section !== name || index.locale !== locale || !index.entries) {
        throw new Error(`Indice dei testi illeggibile: ${name}/${locale}`);
      }
      indexes.set(locale, index.entries);
    }
    const results = [];
    for (const { id, date, updatedAt } of sample) {
      const verdicts = {};
      const diagnostics = {};
      const italianSlug = slugs[section.key]?.[id]?.it;
      const lastmod = italianSlug && dates.get(pageUrl(section, 'it', italianSlug));
      // La sitemap può usare la pubblicazione come lastmod in assenza di una revisione.
      const modified = updatedAt || (lastmod && dateLead(date, lastmod) !== 0 ? lastmod : undefined);
      const prior = previous?.[name]?.results.find(({ articleId }) => articleId === id);
      for (const locale of LOCALES) {
        if (prior?.localeVerdicts[locale] === 'ok' && samePublication) {
          verdicts[locale] = 'ok';
          continue;
        }
        const slug = slugs[section.key]?.[id]?.[locale];
        const fallback = slugs.fallbackReasons?.[section.key]?.[id]?.[locale];
        const url = slug ? pageUrl(section, locale, slug) : undefined;
        let verdict;
        if (!slug || fallback) {
          verdict = { category: 'not-published', url, reason: fallback || 'Slug della traduzione assente' };
        } else {
          try {
            const entry = indexes.get(locale)[id];
            if (entry?.status !== 'available' || !entry.path || !entry.expectedHash) {
              throw new Error(`Testo API indisponibile: ${entry?.status ?? 'assente'}`);
            }
            const record = await load(entry.path);
            validateRecord(record, name, locale, id);
            if (record.revision !== entry.expectedHash) throw new Error('Testo e indice di revisioni diverse');
            verdict = await checkPage(request, url, record, { date, updatedAt: modified });
          } catch (error) {
            verdict = { category: 'fetch-or-liveness', url, reason: error.message };
          }
        }
        verdicts[locale] = verdict.category;
        if (verdict.category !== 'ok') diagnostics[locale] = JSON.stringify(verdict);
      }
      const category = categorizeLocaleVerdicts(verdicts);
      results.push({ articleId: id, ok: category === 'ok', category, localeVerdicts: verdicts, localeDiagnostics: diagnostics });
      console.log(`${LABEL} ${name}/${id}: ${category}`);
    }
    const okCount = results.filter(({ ok }) => ok).length;
    sections[name] = { corpusSize: registry.length, sampled: sample.length, okCount, failCount: sample.length - okCount, results };
  }
  return sections;
}

export function assertReportObserved(sections) {
  assertCorpusObserved(LABEL, Object.fromEntries(Object.entries(sections).map(([name, section]) => [
    name, { total: section.corpusSize, observed: section.results?.filter(({ localeVerdicts }) =>
      Object.values(localeVerdicts).some((category) => category !== 'fetch-or-liveness')).length ?? 0 },
  ])));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const request = pacedFetch();
  const manifest = await api(request, 'manifest.json');
  if (!manifest.commit) throw new Error('Manifest senza revisione');
  const documents = new Map();
  async function load(path, format) {
    if (!documents.has(path)) documents.set(path, await api(request, path, format));
    return documents.get(path);
  }
  let publication = manifest;
  let sections = await audit(request, args, manifest, load);
  try {
    if (Object.values(sections).some(({ failCount }) => failCount > 0)) {
      // Una ripubblicazione recente può arrivare alla cache prima del manifest.
      await sleep(3000);
      const latest = await api(request, 'manifest.json');
      if (!latest.commit) throw new Error('Manifest senza revisione');
      const samePublication = latest.commit === manifest.commit && latest.generatedAt === manifest.generatedAt;
      // Anche una risposta API incoerente può essere stata servita dalla cache.
      documents.clear();
      sections = await audit(request, args, latest, load, sections, samePublication);
      publication = latest;
    }
  } finally {
    mkdirSync(dirname(args.report), { recursive: true });
    writeFileSync(args.report, JSON.stringify({
      generatedAt: new Date().toISOString(),
      corpusCommit: publication.commit,
      corpusGeneratedAt: publication.generatedAt,
      sampleSizeRequested: args.sampleSize,
      sections,
    }, null, 2) + '\n');
  }
  assertReportObserved(sections);
  if (Object.values(sections).some(({ failCount }) => failCount > 0)) process.exitCode = 1;
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((error) => {
    console.error(LABEL, error);
    process.exitCode = 1;
  });
}
