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
 * A locale whose body is missing while the Italian one exists is not published:
 * the page would carry the Italian text under another language's URL, so it is
 * not emitted at all. An article without any body in the tree (a partial
 * checkout) cannot be judged and keeps the slug-only answer.
 *
 * This is the one rule behind the og-pages emission, the sitemap alternates and
 * every surface that links an article page (RSS, ticker, archives, canton
 * lists, related links, hub cards): they reach it through
 * {@link isArticleLocaleEmitted}, which feeds it from the body files.
 *
 * @param {string | undefined} slug the locale's slug from the article's row
 * @param {boolean} hasItalianBody
 * @param {boolean} hasLocaleBody
 * @returns {boolean}
 */
export function isArticleLocalePageEmitted(slug, hasItalianBody, hasLocaleBody) {
  if (typeof slug !== 'string' || slug.trim().length === 0) return false;
  return !(hasItalianBody && !hasLocaleBody);
}

/**
 * The ids that own a body file, per locale: `<bodyRoot>/<locale>/<id>.ts`
 * (`services/locales/<bodyDir>` in the site, `content/<bodyDir>` in the
 * corpus). Only the directory listing is read, never the files, so it stays
 * cheap on a 3k-article section and works from a sparse checkout that does not
 * carry the bodies (the sets are then empty and the rule keeps the slug-only
 * answer, see {@link isArticleLocalePageEmitted}).
 *
 * @typedef {Record<'it' | 'en' | 'de' | 'fr', ReadonlySet<string>>} ArticleBodyIds
 *
 * @param {{ existsSync: (p: string) => boolean, readdirSync: (p: string) => string[] }} fs
 * @param {{ join: (...parts: string[]) => string }} path
 * @param {string} bodyRoot directory that holds one sub-directory per locale
 * @returns {ArticleBodyIds}
 */
export function readArticleBodyIds(fs, path, bodyRoot) {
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
  return /** @type {ArticleBodyIds} */ (out);
}

/**
 * The single decision on whether article `articleId` has a page in `locale`,
 * for every consumer that links or lists an article page.
 *
 * - no slug row at all: the registry does not describe the article, historical
 *   behaviour (listed), as in {@link isArticleLocalePublished};
 * - `it`: the slug is enough, Italian is the source language;
 * - `en`/`de`/`fr`: the slug AND the body ({@link isArticleLocalePageEmitted}),
 *   judged against `bodyIds`.
 *
 * `bodyIds` is required: a caller that has no body availability must read it
 * ({@link readArticleBodyIds}) instead of falling back to the slug alone. Only
 * an availability without any body of this article (no locale at all)
 * degrades to slug-only.
 *
 * @param {Partial<Record<string, string>> | undefined} row
 * @param {string} locale
 * @param {string} articleId
 * @param {ArticleBodyIds} bodyIds
 * @returns {boolean}
 */
export function isArticleLocaleEmitted(row, locale, articleId, bodyIds) {
  if (!row) return true;
  if (!isArticleLocalePublished(row, locale)) return false;
  if (locale === 'it') return true;
  // The slug-only fallback is for a tree that carries none of this article's
  // bodies (sparse or partial checkout). A body in ANY locale proves the
  // article's bodies are present here, so the locale's own body is then
  // required: an EN body without the IT one must not let an FR slug through.
  const bodyPresent = LOCALES.some((l) => Boolean(bodyIds[l]?.has(articleId)));
  return isArticleLocalePageEmitted(
    row[locale],
    bodyPresent,
    Boolean(bodyIds[/** @type {'en' | 'de' | 'fr'} */ (locale)]?.has(articleId)),
  );
}
