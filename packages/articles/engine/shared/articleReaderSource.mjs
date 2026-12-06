/**
 * AST-backed source reader shared by the TypeScript article engine and the
 * corpus floor verifier.
 *
 * The source files are generated TypeScript modules, not arbitrary text. The
 * reader intentionally accepts only a named object literal whose keys and
 * values are static literals. That keeps the site and corpus on one grammar:
 * comments, property order and type assertions are harmless, while computed
 * keys, calls, spreads and partial dynamic values fail closed.
 */

import nodeFs from 'node:fs';
import {
  findTopLevelVariable,
  isObjectLiteral,
  parseStaticSource,
  readStaticObjectProperties,
  readStaticString,
  staticPropertyName,
  unwrapStaticExpression,
} from './staticSourceAst.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'];

function invalidArgument(name) {
  throw new TypeError('parseArticleUrlSlugs: ' + name + ' must be a non-empty string');
}

function malformed(message) {
  throw new SyntaxError(`parseArticleUrlSlugs: ${message}`);
}

/**
 * Parse one `const <slugConst> = { ... }` source block into its locale URL
 * map. A missing declaration is a grammar error; callers that treat the
 * source file as optional must handle the file's absence before calling this
 * parser.
 *
 * Rows may omit non-Italian locales (a partially published article); the
 * returned row then holds only the locales that are present. `it` is required.
 *
 * @param {string} source
 * @param {string} slugConst
 * @returns {Record<string, Partial<Record<string, string>>>}
 */
export function parseArticleUrlSlugs(source, slugConst) {
  if (typeof source !== 'string' || source.trim().length === 0) invalidArgument('source');
  if (typeof slugConst !== 'string' || slugConst.trim().length === 0) invalidArgument('slugConst');

  let sourceFile;
  try {
    sourceFile = parseStaticSource(source, `${slugConst}.ts`, { errorPrefix: 'parseArticleUrlSlugs:' });
  } catch {
    // Preserve the old public error category for a truncated declaration. It
    // is still a hard parser error; callers must not fall back to article ids.
    malformed(`missing slug map declaration for ${slugConst}`);
  }

  const declaration = findTopLevelVariable(sourceFile, slugConst);
  if (!declaration?.initializer) {
    malformed(`missing slug map declaration for ${slugConst}`);
  }
  const root = unwrapStaticExpression(declaration.initializer);
  if (!isObjectLiteral(root)) {
    malformed(`malformed slug map for ${slugConst}`);
  }

  let properties;
  try {
    properties = readStaticObjectProperties(root, `slug map ${slugConst}`);
  } catch (error) {
    malformed(`malformed slug map for ${slugConst}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (properties.length === 0) {
    malformed(`empty slug map for ${slugConst}`);
  }

  const out = {};
  for (const property of properties) {
    const articleId = staticPropertyName(property.name);
    if (!articleId) malformed(`malformed slug map for ${slugConst}`);
    if (Object.prototype.hasOwnProperty.call(out, articleId)) {
      malformed(`duplicate article id ${articleId}`);
    }

    let localeProperties;
    if (!isObjectLiteral(property.initializer)) {
      malformed(`malformed slug map for ${slugConst}`);
    }
    try {
      localeProperties = readStaticObjectProperties(
        property.initializer,
        `locale map for ${articleId}`,
      );
    } catch (error) {
      malformed(`malformed locale map for ${articleId}: ${error instanceof Error ? error.message : String(error)}`);
    }

    const fields = {};
    for (const localeProperty of localeProperties) {
      const locale = staticPropertyName(localeProperty.name);
      if (!locale || !LOCALES.includes(locale)) continue;
      if (Object.prototype.hasOwnProperty.call(fields, locale)) {
        malformed(`duplicate locale ${locale} for ${articleId}`);
      }
      let value;
      try {
        value = readStaticString(localeProperty.initializer, sourceFile, {
          label: `locale ${locale} for ${articleId}`,
          errorPrefix: 'parseArticleUrlSlugs:',
        });
      } catch (error) {
        malformed(`malformed locale map for ${articleId}: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!value.trim()) malformed(`empty locale ${locale} for ${articleId}`);
      fields[locale] = value;
    }

    // Italian is the source language of every article and stays mandatory. The
    // other locales may be absent while a translation is still being resumed
    // (partial publish): the row then carries only the locales that exist, and
    // consumers must treat a missing locale as "no page, no hreflang" instead
    // of falling back to the article id or to Italian.
    if (!Object.prototype.hasOwnProperty.call(fields, 'it')) {
      malformed(`incomplete locale map for ${articleId}; missing it`);
    }
    out[articleId] = Object.fromEntries(
      LOCALES.filter((locale) => Object.prototype.hasOwnProperty.call(fields, locale))
        .map((locale) => [locale, fields[locale]]),
    );
  }
  return out;
}

/**
 * Whether an article has a published page in `locale`.
 *
 * `row` is the article's entry from {@link parseArticleUrlSlugs}. A row that
 * lacks the locale (or carries an empty value) means the translation is not
 * published yet: the article has no page, no hreflang and no inbound link in
 * that locale, and callers must skip it instead of falling back to the article
 * id or to the Italian slug (both would point at a page that does not exist).
 *
 * An article with NO row at all is a different case: the registry simply does
 * not describe it (absent or older registry), and callers keep their
 * historical behaviour for it, so the generated output of a complete registry
 * is byte-identical to what it was before partial rows were allowed.
 *
 * @param {Partial<Record<string, string>> | undefined} row
 * @param {string} locale
 * @returns {boolean}
 */
export function isArticleLocalePublished(row, locale) {
  if (!row) return true;
  const slug = row[locale];
  return typeof slug === 'string' && slug.trim().length > 0;
}

/**
 * Whether the page of an article in a non-Italian locale is emitted, so it may
 * be advertised (hreflang) and linked: the locale needs its slug AND its body.
 * A slug whose body is missing is not published: the page would carry the
 * Italian text under another language's URL, so it is not emitted at all.
 *
 * The slug alone answers only for (a) a tree that carries no body at all
 * (`treeHasBodies` false: a checkout without the corpus bodies, which cannot
 * judge) and (b) an article of the closed legacy list
 * ({@link readLegacyFallbackBodyArticleIds}): no body in any language, served
 * by the fallback renderer, whose live pages are not removed by this rule.
 * Once the tree holds bodies it is judged complete, and any other article
 * without its own body in the locale has no page, whatever the other locales
 * hold, even when it has no body in ANY locale. A locale directory that is
 * missing while the others are present is a defect to see, not a reason to
 * advertise pages that do not exist.
 *
 * This is the one rule behind the og-pages emission, the sitemap alternates and
 * every surface that links an article page (RSS, ticker, archives, canton
 * lists, related links, hub cards): they reach it through
 * {@link isArticleLocaleEmitted}, which feeds it from the body files.
 *
 * @param {string | undefined} slug the locale's slug from the article's row
 * @param {boolean} hasLocaleBody the article owns a body in this locale
 * @param {boolean} treeHasBodies the tree owns at least one body, in any locale
 * @param {boolean} [isLegacyFallback] the article is in the closed legacy list
 * @returns {boolean}
 */
export function isArticleLocalePageEmitted(slug, hasLocaleBody, treeHasBodies, isLegacyFallback = false) {
  if (typeof slug !== 'string' || slug.trim().length === 0) return false;
  return hasLocaleBody || !treeHasBodies || isLegacyFallback;
}

export const LEGACY_FALLBACK_BODY_ARTICLES_FILENAME = 'legacy-fallback-body-articles.json';

/** Article ids in the legacy list are matched exactly: lowercase, digits, dashes. */
const CANONICAL_ARTICLE_ID_RE = /^[a-z0-9-]+$/;

/**
 * @param {string} raw content of `legacy-fallback-body-articles.json`
 * @returns {ReadonlySet<string>} the article ids
 */
export function parseLegacyFallbackBodyArticles(raw) {
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.articles)) {
    throw new Error('legacy-fallback-body-articles: missing the `articles` array');
  }
  const ids = new Set();
  for (const row of parsed.articles) {
    if (typeof row?.id !== 'string' || !row.id.trim() || typeof row?.reason !== 'string' || !row.reason.trim()) {
      throw new Error(`legacy-fallback-body-articles: row without id/reason: ${JSON.stringify(row)}`);
    }
    // The set is matched by exact article id: an id with edge spaces or other
    // non-canonical characters would pass a trim() check and then never match,
    // silently taking the article's localized pages away. Same rule as the
    // corpus loader (scripts/lib/corpus-sections.mjs).
    if (!CANONICAL_ARTICLE_ID_RE.test(row.id)) {
      throw new Error(`legacy-fallback-body-articles: non-canonical id ${JSON.stringify(row.id)} (only [a-z0-9-], no edge spaces)`);
    }
    if (ids.has(row.id)) throw new Error(`legacy-fallback-body-articles: duplicate id ${row.id}`);
    ids.add(row.id);
  }
  return ids;
}

/** @type {ReadonlySet<string> | undefined} */
let legacyFallbackIds;

/**
 * The closed list of legacy articles (no body in any language, served by the
 * fallback renderer), read once per process from the file next to this module
 * (`engine/shared/` in the corpus, `packages/articles/engine/shared/` in the
 * site). An absent file is an empty list; a present but malformed one throws,
 * because an empty list would silently take live pages away.
 *
 * @returns {ReadonlySet<string>}
 */
export function readLegacyFallbackBodyArticleIds() {
  if (legacyFallbackIds) return legacyFallbackIds;
  const file = new URL(LEGACY_FALLBACK_BODY_ARTICLES_FILENAME, import.meta.url);
  legacyFallbackIds = nodeFs.existsSync(file)
    ? parseLegacyFallbackBodyArticles(nodeFs.readFileSync(file, 'utf-8'))
    : new Set();
  return legacyFallbackIds;
}

/** `<root>/<locale>` listings already read, keyed by body root. */
const bodyIdsCache = new Map();

/** mtime/ctime of the four locale directories: any added or removed body moves it. */
function bodyRootSignature(fs, path, bodyRoot) {
  if (typeof fs.statSync !== 'function') return null;
  const parts = [];
  for (const locale of LOCALES) {
    const dir = path.join(bodyRoot, locale);
    if (!fs.existsSync(dir)) {
      parts.push('-');
      continue;
    }
    let stat;
    try {
      stat = fs.statSync(dir);
    } catch {
      // Removed between existsSync and statSync (a dev watcher recreating the
      // directory): no signature, so this call re-reads and caches nothing.
      return null;
    }
    parts.push(`${stat.mtimeMs}/${stat.ctimeMs}`);
  }
  return parts.join('|');
}

/**
 * The ids that own a body file, per locale: `<bodyRoot>/<locale>/<id>.ts`
 * (`services/locales/<bodyDir>` in the site, `content/<bodyDir>` in the
 * corpus). Only the directory listing is read, never the files, so it stays
 * cheap on a 4.5k-article section and works from a sparse checkout that does
 * not carry the bodies (the sets are then all empty and the rule keeps the
 * slug-only answer, see {@link isArticleLocalePageEmitted}).
 *
 * The listing is remembered per `bodyRoot` for the life of the process and
 * re-read as soon as the mtime/ctime of one of the four locale directories
 * moves, so a dev server that gains a body does not keep serving the old set.
 * The sets are shared: callers must not mutate them.
 *
 * @typedef {Record<'it' | 'en' | 'de' | 'fr', ReadonlySet<string>>} ArticleBodyIds
 *
 * @param {{ existsSync: (p: string) => boolean, readdirSync: (p: string) => string[], statSync?: (p: string) => { mtimeMs: number, ctimeMs: number } }} fs
 * @param {{ join: (...parts: string[]) => string }} path
 * @param {string} bodyRoot directory that holds one sub-directory per locale
 * @returns {ArticleBodyIds}
 */
export function readArticleBodyIds(fs, path, bodyRoot) {
  const signature = bodyRootSignature(fs, path, bodyRoot);
  const cacheKey = bodyRoot;
  if (signature !== null) {
    const hit = bodyIdsCache.get(cacheKey);
    if (hit && hit.fs === fs && hit.signature === signature) return hit.ids;
  }
  /** @type {Record<string, Set<string>>} */
  const out = {};
  for (const locale of LOCALES) {
    const ids = new Set();
    const dir = path.join(bodyRoot, locale);
    if (fs.existsSync(dir)) {
      for (const file of fs.readdirSync(dir)) {
        if (file.endsWith('.ts')) ids.add(file.slice(0, -'.ts'.length));
      }
    }
    out[locale] = ids;
  }
  const result = /** @type {ArticleBodyIds} */ (out);
  if (signature !== null) bodyIdsCache.set(cacheKey, { fs, signature, ids: result });
  return result;
}

/**
 * The single decision on whether article `articleId` has a page in `locale`,
 * for every consumer that links or lists an article page.
 *
 * - no slug row at all: the registry does not describe the article, historical
 *   behaviour (listed), as in {@link isArticleLocalePublished};
 * - `it`: the slug is enough, Italian is the source language and og-pages
 *   writes the Italian page from the SEO entry whether or not a body exists;
 * - `en`/`de`/`fr`: the slug AND the body ({@link isArticleLocalePageEmitted}),
 *   judged against `bodyIds`. A tree without any body (sparse checkout) cannot
 *   be judged and keeps the slug-only answer; a tree with bodies is complete,
 *   so an article missing from the locale's set has no page, including an
 *   article with no body in any locale. The one exception is the closed
 *   legacy list ({@link readLegacyFallbackBodyArticleIds}): those articles
 *   follow the slug in every language, as they do today.
 *
 * Every build of the site and of the corpus runs on a body tree that is either
 * complete or absent (full checkout, corpus overlay, sparse checkout without
 * `content/`): no path carries a part of the bodies. A path that ever does
 * must not call this rule with that tree.
 *
 * `bodyIds` is required: a caller that has no body availability must read it
 * ({@link readArticleBodyIds}) instead of falling back to the slug alone.
 *
 * @param {Partial<Record<string, string>> | undefined} row
 * @param {string} locale
 * @param {string} articleId
 * @param {ArticleBodyIds} bodyIds
 * @param {ReadonlySet<string>} [legacyIds] the closed legacy list (default: the file)
 * @returns {boolean}
 */
export function isArticleLocaleEmitted(row, locale, articleId, bodyIds, legacyIds = readLegacyFallbackBodyArticleIds()) {
  if (!row) return true;
  if (!isArticleLocalePublished(row, locale)) return false;
  if (locale === 'it') return true;
  return isArticleLocalePageEmitted(
    row[locale],
    Boolean(bodyIds[/** @type {'en' | 'de' | 'fr'} */ (locale)]?.has(articleId)),
    LOCALES.some((l) => (bodyIds[l]?.size ?? 0) > 0),
    legacyIds.has(articleId),
  );
}
