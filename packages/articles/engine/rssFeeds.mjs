/**
 * RSS 2.0 feed generation for the two article sections — the ONE implementation.
 *
 * This used to live entirely in `scripts/generate-rss-feeds.mjs` in the site
 * repository, which is where it stopped making sense: the feeds are derived
 * from the corpus (registry + per-locale meta + bodies + slug maps), and the
 * corpus has its own repository now. The articles repo republishes them next to
 * the sitemaps, and the site pulls both as static files (issue #4974 item 2).
 *
 * It is MOVED here rather than reimplemented there. A second copy of this
 * parse/emit logic would drift silently — a feed is not diffed by anyone once
 * it is served, so an emitter that quietly stopped matching would go unnoticed
 * until an aggregator dropped the channel. AGENTS.md #6: one module, two
 * callers, drift impossible by construction.
 *
 * The only site-shaped inputs are hoisted into `layout`:
 *   - `seoDir`     where `seo-blog*.ts` live               (site: services/seo)
 *   - `localesDir` where `blog-meta-*.ts` + body dirs live (site: services/locales)
 *   - `slugDir`    where `router{Blog,Swiss}Data.ts` live  (site: services/)
 * All three default to the site layout, so the in-repo caller is unchanged.
 *
 * ── Image URLs come from the registry, not the filesystem ──────────────
 * The previous implementation resolved each item's `media:content` by probing
 * `public/images/{blog,places}/` for three extensions and falling back to the
 * app icon. That probe is unavailable to a repo that holds only the corpus,
 * and it was redundant: `Article.image` is already the CDN URL (the registry
 * runs every path through `cdnBlogImage()` — see content/blogImageCdnMirror.ts).
 * Verified before the switch: for all 100 items across the two IT feeds, the
 * registry value equals the URL the filesystem probe produced, byte for byte.
 * Reading it from the registry also means an article whose hero image has not
 * been mirrored to the deploying checkout no longer silently degrades to the
 * app icon in the feed.
 */
import {
  registerActiveArticleSections,
  SITE_RENDERED_ARTICLE_SECTIONS,
} from './shared/articleSectionCore.mjs';
import { isArticleLocaleEmitted, parseArticleUrlSlugs, readArticleBodyIds } from './shared/articleReaderSource.mjs';
import { parseStaticArticleTranslationSource, parseStaticBlogBodySource } from './shared/articleStaticSource.mjs';
import {
  findAllSeoEntryMatches,
  hasInterpolatedStaticProperty,
  lastStaticPropertyValue,
  readStructuredSeoDescription,
  readStructuredSeoDescriptionState,
  readStructuredSeoObjectProperty,
} from './shared/seo-entry.mjs';
import { createImageCreditReader, mediaRssCreditXml, renderImageCreditHtml } from './shared/imageCredits.mjs';
import { articleSectionEntry } from './shared/articleSectionCore.mjs';
import { cantonRssChannel } from './shared/cantonSectionCopy.mjs';
import { isInventedByline } from './shared/publicByline.mjs';
import {
  ARTICLE_INDEX_EXCLUSIONS_FILES,
  articleIndexExclusionKey,
  loadArticleIndexExclusions,
} from './shared/articleIndexExclusions.mjs';

export const BASE_URL = 'https://frontaliereticino.ch';
export const RSS_LOCALES = ['it', 'en', 'de', 'fr'];
export const RSS_MAX_ITEMS = 50;

/** IDs whose evaluated registry rows explicitly declare an unknown date. */
export function rssUnknownDateIds(registry) {
  return new Set(registry.filter((a) => a && a.id && a.date === '').map((a) => a.id));
}

/**
 * Every frontaliere SEO chunk, including the one new articles are written to.
 *
 * This was `['seo-blog.ts', 'seo-blog-2.ts']`, on the reasoning that the feed
 * "only needs the freshest chunks". That stopped being true the moment
 * create-article started appending to `seo-blog-5.ts` (its `SECTION.seoFile`):
 * the two chunks the feed read stopped receiving articles, and since they are
 * the sole source of the item list, the feed froze.
 *
 * Measured when found: `seo-blog.ts` ends 2026-05-03 and `seo-blog-2.ts`
 * 2026-03-15, while `seo-blog-5.ts` held 1617 entries ending that same day. The
 * live rss.xml's newest item was dated 3 May — nearly three months of daily
 * publishing invisible to every subscriber and aggregator, with nothing failing
 * anywhere, because a feed that stops updating still serves 200.
 *
 * Reading all of them costs nothing at the output: items are sorted by
 * publication date and cut to RSS_MAX_ITEMS, so the feed keeps the same size —
 * it just contains the articles that exist.
 */
const FRONTALIERE_SEO_CHUNKS = [
  'seo-blog.ts',
  'seo-blog-2.ts',
  'seo-blog-3.ts',
  'seo-blog-4.ts',
  'seo-blog-5.ts',
  'seo-blog-6.ts',
  'seo-blog-7.ts',
];

/**
 * Per-kind feed profile: the fields that are local to the RSS table (no other
 * consumer needs them) — which SEO chunks hold the items, the slug fallback,
 * the feed file names and the channel copy. Keyed by the section `kind` from
 * ARTICLE_SECTION_CORE, not by the section name. The two rows are the two
 * hand-written entries this table held before it became table-driven, value
 * for value.
 *
 * The `canton` row (P7a) derives everything from the section core: its own
 * SEO chunk (`seo-blog-canton-<code>.ts`, the same file the article renderer's
 * descriptor reads), its own feed names (`rss-canton-<code>[-<locale>].xml`)
 * and a channel titled with the canton's display name in each locale
 * (`shared/cantonSectionCopy.mjs`), so no canton can borrow svizzera's
 * channel. `channel` is a function of the core entry for every kind; the two
 * historical rows return the same literals they always held.
 * `rssSectionFor` still fails loudly on a kind with no row.
 */
const RSS_KIND_PROFILES = {
  frontaliere: {
    seoFiles: FRONTALIERE_SEO_CHUNKS,
    // Localized slug fallback: missing locale → IT slug → articleId.
    slugFallback: 'it',
    mainFeed: () => 'rss.xml',
    feedFile: () => (locale) => `rss-${locale}.xml`,
    channel: () => ({
      it: { title: 'Frontaliere Ticino', description: 'Notizie e guide per frontalieri italiani in Ticino' },
      en: { title: 'Frontaliere Ticino — English', description: 'News and guides for cross-border workers in Ticino' },
      de: { title: 'Frontaliere Ticino — Deutsch', description: 'Nachrichten und Leitfaden für Grenzgänger im Tessin' },
      fr: { title: 'Frontaliere Ticino — Français', description: 'Actualités et guides pour les frontaliers au Tessin' },
    }),
  },
  national: {
    seoFiles: ['seo-blog-ch.ts'],
    // National slugs default to the article id per-locale (matches the
    // indexing-api URL resolution in generate-article.yml: SWISS_SLUGS[id][loc]
    // with an id fallback, NOT an IT-slug fallback).
    slugFallback: 'id',
    mainFeed: (core) => `rss-${core.section}.xml`,
    feedFile: (core) => (locale) => `rss-${core.section}-${locale}.xml`,
    channel: () => ({
      it: { title: 'Frontaliere Ticino — Svizzera', description: 'Notizie e guide sulla Svizzera: economia, lavoro, fisco e vita quotidiana' },
      en: { title: 'Frontaliere Ticino — Switzerland', description: 'News and guides about Switzerland: economy, work, taxes and daily life' },
      de: { title: 'Frontaliere Ticino — Schweiz', description: 'Nachrichten und Leitfäden zur Schweiz: Wirtschaft, Arbeit, Steuern und Alltag' },
      fr: { title: 'Frontaliere Ticino — Suisse', description: 'Actualités et guides sur la Suisse : économie, travail, fiscalité et vie quotidienne' },
    }),
  },
  canton: {
    // Never shared with another section: the article renderer reads this
    // section's entries from `services/seo/seo-blog-<section>.ts`
    // (articleSectionDescriptors.ts, canton row), the feed reads the same file.
    seoFiles: (core) => [`seo-blog-${core.section}.ts`],
    // Same fallback the archive applies to a canton article without a slug in
    // this locale (`blogUrlSlugs[id]?.[locale] ?? id`): the id, not the IT slug.
    slugFallback: 'id',
    mainFeed: (core) => `rss-${core.section}.xml`,
    feedFile: (core) => (locale) => `rss-${core.section}-${locale}.xml`,
    channel: (core) => cantonRssChannel(core.section),
  },
};

/** Root-relative prefix of a section's article URLs in one locale (IT has no locale segment). */
function articlePrefixFor(core, locale) {
  return locale === 'it' ? `/${core.indexSlug.it}/` : `/${locale}/${core.indexSlug[locale]}/`;
}

/**
 * One RSS table row for a core section entry. `slugFile`/`slugConst`/
 * `metaFile`/`bodyDir`/`articlePrefix` come from the core (the canonical
 * tuple); the rest from the section kind's profile.
 */
export function rssSectionFor(core) {
  const profile = Object.prototype.hasOwnProperty.call(RSS_KIND_PROFILES, core.kind) ? RSS_KIND_PROFILES[core.kind] : undefined;
  if (!profile) {
    throw new Error(`rssFeeds: nessun profilo RSS per la sezione attiva "${core.section}" (tipo ${core.kind})`);
  }
  const channel = profile.channel(core);
  return {
    id: core.section,
    seoFiles: typeof profile.seoFiles === 'function' ? profile.seoFiles(core) : profile.seoFiles,
    slugFile: core.slugDataFile,
    slugConst: core.slugConst,
    metaFile: (locale) => `${core.metaPrefix}-${locale}.ts`,
    bodyDir: core.bodyDir,
    slugFallback: profile.slugFallback,
    mainFeed: profile.mainFeed(core),
    feedFile: profile.feedFile(core),
    localeMeta: Object.fromEntries(RSS_LOCALES.map((locale) => [locale, {
      title: channel[locale].title,
      description: channel[locale].description,
      language: locale,
      articlePrefix: articlePrefixFor(core, locale),
    }])),
  };
}

/**
 * Publisher table: one row per ACTIVE section of ARTICLE_SECTION_CORE_LIST, in
 * core order (frontaliere, svizzera, then activated cantons). Inactive canton
 * sections are not in the list. The corpus/API publisher uses this active
 * table because canton feeds are served from R2.
 */
export const RSS_SECTIONS = [];

function refreshRssSections(entries) {
  RSS_SECTIONS.splice(0, RSS_SECTIONS.length, ...entries.map(rssSectionFor));
}

registerActiveArticleSections(refreshRssSections);

/**
 * RSS rows that a monolith site build may render. Keep this as a projection of
 * the core selector rather than filtering `RSS_SECTIONS` at each call site:
 * the latter is the active publisher table and intentionally includes cantons.
 */
export const SITE_RSS_SECTIONS = SITE_RENDERED_ARTICLE_SECTIONS.map(rssSectionFor);

/**
 * RSS table row of ANY known section id, active or not (throws on an unknown
 * id). `RSS_SECTIONS` stays the active list the publisher iterates; this is
 * what the canton publisher (corpus, R2) and the tests use to build one
 * canton's feeds — pass the row to `buildSectionFeeds`.
 * @param {string} id
 */
export function rssSectionForId(id) {
  return rssSectionFor(articleSectionEntry(id));
}

const DEFAULT_LAYOUT = { seoDir: 'services/seo', localesDir: 'services/locales', slugDir: null };

/**
 * Where the slug-data module sits. `slugDataFile` in the canonical section
 * tuple is a SITE-relative path (`services/routerBlogData.ts`); a repo holding
 * only the corpus keeps the same file under a different parent. `slugDir`
 * re-parents it by filename; left null, the tuple's path is used verbatim.
 */
function resolveSlugFile(path, slugFile, slugDir) {
  if (!slugDir) return slugFile;
  return path.join(slugDir, path.basename(slugFile));
}

// ── Parsers ───────────────────────────────────────────────────────────

/** Parse seo-blog*.ts chunks for per-article SEO metadata. */
function parseSeoBlogs(fs, path, rootDir, seoDir, seoFiles) {
  const articles = new Map(); // articleId → metadata

  for (const file of seoFiles) {
    const filePath = path.join(rootDir, seoDir, file);
    if (!fs.existsSync(filePath)) continue;
    const src = fs.readFileSync(filePath, 'utf-8');

    // Split into per-entry blocks: each starts with 'blog-{id}': {
    const entryPositions = findAllSeoEntryMatches(src, filePath).map(({ id, index, closeIdx }) => ({
      articleId: id,
      start: index,
      end: closeIdx + 1,
    }));

    for (let i = 0; i < entryPositions.length; i++) {
      const { articleId, start, end } = entryPositions[i];
      const block = src.slice(start, end);

      // `(?:[^"\\]|\\.)*`, not `[^"]+`: create-article escapes literal quotes in
      // these values (`.replace(/"/g, '\\"')`), and the naive class stops at the
      // backslash-quote, truncating the headline to whatever preceded it — e.g.
      // `Laghi lombardi, inizio estate tragico: \"`. Matching the escape is only
      // half of it: what the file holds is the ESCAPED form, so the backslash
      // has to come back out before the value is used as text, exactly as
      // parseLocalizedField does for its own fields.
      // Keep the producer aligned with corpus-floors: duplicate static
      // properties are last-write-wins, and the SEO description may live in
      // the JSON-LD-shaped structuredData object. A first-match regex here
      // could publish stale metadata while the floor validated the live value.
      const dynamicField = ['headline', 'description', 'datePublished', 'dateModified', 'articleSection', 'ogDescription']
        .find((field) => hasInterpolatedStaticProperty(block, field));
      if (dynamicField || readStructuredSeoDescriptionState(block).dynamic) {
        throw new Error(
          `RSS: entry '${articleId}' contains an interpolated SEO field` +
            (dynamicField ? ` '${dynamicField}'` : ' in structuredData') +
            '; refusing to publish a reduced section feed.',
        );
      }
      const headline = lastStaticPropertyValue(block, 'headline');
      const description = lastStaticPropertyValue(block, 'description')
        ?? readStructuredSeoDescription(block);
      const datePublished = lastStaticPropertyValue(block, 'datePublished');
      const dateModified = lastStaticPropertyValue(block, 'dateModified');
      const articleSection = lastStaticPropertyValue(block, 'articleSection');
      // Resolve the final static assignment with the same balanced reader as
      // the other SEO fields. This keeps duplicate metadata deterministic and
      // supports every literal form emitted by the generator.
      const ogDescription = lastStaticPropertyValue(block, 'ogDescription');

      // Per-article byline, from the same `"author"` object the page's JSON-LD
      // and visible byline are built from. Carry only a named real Person or
      // editorial-profile Organization: the newsroom fallback is the channel
      // title and repeating it as <dc:creator> would say nothing.
      const authorBlock = readStructuredSeoObjectProperty(block, 'author');
      const authorType = authorBlock ? lastStaticPropertyValue(authorBlock, '@type') : undefined;
      const authorId = authorBlock ? lastStaticPropertyValue(authorBlock, '@id') : undefined;
      const authorUrl = authorBlock ? lastStaticPropertyValue(authorBlock, 'url') : undefined;
      const isNamedAuthor = authorType === 'Organization'
        ? Boolean(authorId?.includes('#profile') || authorUrl?.includes('/autori/'))
        : authorType === 'Person'
          ? Boolean(authorId?.includes('#person') || authorUrl?.includes('/autori/'))
          : false;
      const namedAuthor = isNamedAuthor
        ? lastStaticPropertyValue(authorBlock ?? '', 'name') ?? ''
        : '';
      // A profile Organization is a newsroom signature, not a person: the feed
      // reader has no profile page to open, so the attribution has to say so.
      // An invented byline is the newsroom: the channel title already names it.
      const authorName = isInventedByline(namedAuthor)
        ? ''
        : authorType === 'Organization' && namedAuthor && !namedAuthor.startsWith('Redazione')
          ? `${namedAuthor} (Redazione Frontaliere Ticino)`
          : namedAuthor;

      // An item needs a REAL date: `<pubDate>` and the newest-first sort are
      // built from it, and `new Date('garbage').toUTCString()` is the literal
      // "Invalid Date" — it does not throw, so toRfc822's catch never fires.
      if (!headline || !datePublished || !Number.isFinite(Date.parse(datePublished))) continue;

      articles.set(articleId, {
        headline,
        description: description || ogDescription || headline,
        datePublished,
        dateModified: dateModified || datePublished,
        articleSection: articleSection || 'Notizie',
        excerpt: ogDescription || description || headline,
        authorName,
      });
    }
  }

  return articles;
}

/** Parse the `BlogArticleId` → per-locale URL-slug map. */
function parseBlogSlugs(fs, path, rootDir, slugFile, slugConst) {
  const filePath = path.join(rootDir, slugFile);
  if (!fs.existsSync(filePath)) return new Map();
  const src = fs.readFileSync(filePath, 'utf-8');

  return new Map(Object.entries(parseArticleUrlSlugs(src, slugConst)));
}

function parseLocalizedFields(fs, path, rootDir, localesDir, metaFileName) {
  const filePath = path.join(rootDir, localesDir, metaFileName);
  const titles = new Map();
  const excerpts = new Map();
  if (!fs.existsSync(filePath)) return { titles, excerpts };
  const src = fs.readFileSync(filePath, 'utf-8');

  for (const [articleId, fields] of parseStaticArticleTranslationSource(src, filePath)) {
    const title = fields.get('title');
    if (title !== undefined) titles.set(articleId, title);
    const excerpt = fields.get('excerpt');
    if (excerpt !== undefined) excerpts.set(articleId, excerpt);
  }
  return { titles, excerpts };
}

/** Concatenate the per-locale body chunks of every article in a body dir. */
function parseBlogBodies(fs, path, rootDir, localesDir, bodyDir, locale) {
  const bodies = new Map();
  const dir = path.join(rootDir, localesDir, bodyDir, locale);
  if (!fs.existsSync(dir)) return bodies;

  const files = fs.readdirSync(dir).filter((file) => file.endsWith('.ts'));
  for (const file of files) {
    const filePath = path.join(dir, file);
    const src = fs.readFileSync(filePath, 'utf-8');
    const parsed = parseStaticBlogBodySource(src, filePath);

    for (const [id, fields] of Object.entries(parsed)) {
      const body = Object.entries(fields)
        .filter(([field]) => /^body\d+$/.test(field))
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([, value]) => value)
        .join('\n');
      if (body.length > 50) bodies.set(id, body);
    }
  }

  return bodies;
}

// ── XML helpers ───────────────────────────────────────────────────────

function escapeXml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// A CDATA section can't contain the literal sequence `]]>` (it's the section
// terminator) — a body/excerpt that happens to include it would close the
// CDATA early and leave the rest as unescaped XML, breaking the feed
// (follow-up #5586). Split it across two adjacent CDATA sections instead:
// close after the first `]]`, then reopen a new section starting with `>`.
// The two sections concatenate back to the original literal text.
function escapeCData(text) {
  return String(text || '').replace(/]]>/g, ']]]]><![CDATA[>');
}

/**
 * Remove the SPA-only `nav:<action>` links from syndicated article bodies.
 *
 * `nav:` is an internal router action, not a URL scheme. Leaving markdown such
 * as `[Calcola la pensione](nav:pension)` in RSS therefore gives crawlers a
 * malformed relative URL (`/nav:pension/`) which cannot exist on the site.
 * Article HTML already treats these links as plain text; RSS must keep the
 * same safe representation instead of exporting the private routing syntax.
 */
export function sanitizeFeedBody(body) {
  return String(body || '')
    .replace(/\[([^\]]+)\]\(\s*nav:[^)]+\)/gi, '$1')
    .replace(/\bnav:[a-z0-9-]+\b/gi, '');
}

/**
 * Normalize line endings before article text enters RSS CDATA.
 *
 * Static TypeScript literals can preserve a source body's literal CRLF, while
 * the feed's runtime contract uses LF. Normalize both CRLF and lone CR so a
 * platform-written body cannot leak a second line-ending representation.
 */
export function normalizeFeedLineEndings(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n');
}

function toRfc822(isoDate) {
  try {
    return new Date(isoDate).toUTCString();
  } catch {
    return new Date().toUTCString();
  }
}

const FALLBACK_IMAGE = `${BASE_URL}/icons/icon-512x512.png`;

// ── Feed rendering ────────────────────────────────────────────────────

function renderFeed(section, locale, articles, slugs, titles, excerpts, bodies, bodyIds, images, credits, repairSerpSnippet) {
  const meta = section.localeMeta[locale];

  // The IT per-locale feed's self-link points at the section's main feed
  // (rss.xml / rss-svizzera.xml), since the main feed is a byte copy of the IT
  // one. Preserves the exact pre-#1226 frontaliere output.
  const feedUrl =
    locale === 'it' ? `${BASE_URL}/${section.mainFeed}` : `${BASE_URL}/${section.feedFile(locale)}`;

  const items = [];
  for (const [articleId, article] of articles) {
    const locSlugs = slugs.get(articleId);
    // A translation that is not published yet has no page in this locale: it
    // is left out of the locale's feed instead of linking a missing URL. The
    // page exists only with its slug AND its body (`isArticleLocaleEmitted`),
    // the rule og-pages applies when it writes the page.
    if (!isArticleLocaleEmitted(locSlugs, locale, articleId, bodyIds)) continue;
    // Section-aware slug fallback: frontaliere → IT-slug then id; svizzera → id.
    const slug =
      locSlugs?.[locale] ||
      (section.slugFallback === 'it' ? locSlugs?.it : undefined) ||
      articleId;
    const title = titles.get(articleId) || article.headline;
    // Il testo memorizzato in content/seo/** e' stato troncato dal generatore
    // senza spelare la coda: 3.544 campi su 1.137 articoli finiscono su una
    // parola funzionale (misurato 2026-08-09). ogPagesPlugin lo ripara al
    // proprio punto di definizione unico; questa era l'unica superficie che
    // leggeva gli stessi campi e li spediva verbatim (issue #5453).
    const excerpt = repairSerpSnippet(
      excerpts.get(articleId) || article.excerpt || article.description,
    );

    // Per-item byline. Without it a feed reader has nothing but the channel
    // title to attribute the piece to, so a named editorial profile would be
    // syndicated as written by the Redazione. The newsroom Organization yields
    // no <dc:creator> because the channel already says that.
    const creator = article.authorName || '';

    items.push({
      title,
      slug,
      excerpt: excerpt.slice(0, 500),
      pubDate: article.datePublished,
      category: article.articleSection,
      imageUrl: images.get(articleId) || FALLBACK_IMAGE,
      // Credit record of that cover (P14); null for the app-icon fallback and
      // for every cover without a record.
      imageCredit: credits.get(articleId) ?? null,
      articleId,
      creator,
    });
  }

  // Sort by date descending and take top N
  items.sort((a, b) => new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime());
  const topItems = items.slice(0, RSS_MAX_ITEMS);
  if (topItems.length === 0) return null;

  const lastBuildDate = toRfc822(topItems[0].pubDate);

  // <guid> is built from articleId, not slug (issue #162): a slug rename
  // (e.g. dropping a placeholder like slug-traffico-da-record) used to
  // change the guid, which re-presents the item as new to every existing
  // subscriber. The id is permanent for the article's lifetime, so it
  // survives renames. isPermaLink is false because the id alone does not
  // resolve to a URL — <link> below still carries the current, renameable
  // slug.
  const itemsXml = topItems
    .map((item) => {
      const body = sanitizeFeedBody(bodies?.get(item.articleId));
      // A reader shows the cover away from the article page, so a credited
      // Commons cover carries its credit in the item too (P14): the localised
      // line at the end of the body, and Media RSS credit/licence inside
      // media:content. An uncredited cover keeps the self-closing element.
      const creditHtml = item.imageCredit ? renderImageCreditHtml(item.imageCredit, locale) : '';
      const encoded = body && creditHtml ? `${body}\n\n${creditHtml}` : body;
      const normalizedEncoded = normalizeFeedLineEndings(encoded);
      const contentEncoded = normalizedEncoded
        ? `\n      <content:encoded><![CDATA[${escapeCData(normalizedEncoded)}]]></content:encoded>`
        : '';
      const mediaContent = item.imageCredit
        ? `<media:content url="${escapeXml(item.imageUrl)}" medium="image">${mediaRssCreditXml(item.imageCredit, locale)}</media:content>`
        : `<media:content url="${escapeXml(item.imageUrl)}" medium="image"/>`;
      return `    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${BASE_URL}${meta.articlePrefix}${escapeXml(item.slug)}/</link>
      <description><![CDATA[${escapeCData(item.excerpt)}]]></description>${contentEncoded}
      <pubDate>${toRfc822(item.pubDate)}</pubDate>${item.creator ? `\n      <dc:creator><![CDATA[${escapeCData(item.creator)}]]></dc:creator>` : ''}
      <guid isPermaLink="false">${BASE_URL}${meta.articlePrefix}${escapeXml(item.articleId)}</guid>
      <category>${escapeXml(item.category)}</category>
      ${mediaContent}
    </item>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
     xmlns:media="http://search.yahoo.com/mrss/"
     xmlns:content="http://purl.org/rss/1.0/modules/content/"
     xmlns:dc="http://purl.org/dc/elements/1.1/"
     xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(meta.title)}</title>
    <link>${BASE_URL}</link>
    <description>${escapeXml(meta.description)}</description>
    <language>${meta.language}</language>
    <lastBuildDate>${lastBuildDate}</lastBuildDate>
    <image>
      <url>${BASE_URL}/icons/icon-512x512.png</url>
      <title>${escapeXml(meta.title)}</title>
      <link>${BASE_URL}</link>
    </image>
    <atom:link href="${feedUrl}" rel="self" type="application/rss+xml"/>
    <atom:link rel="hub" href="https://pubsubhubbub.appspot.com/"/>
${itemsXml}
  </channel>
</rss>
`;
}

/**
 * Build every RSS feed for one section.
 *
 * Returns `{ id, articleCount, slugCount, feeds }` where `feeds` is an ordered
 * `[filename, xml]` list — the caller decides where the bytes land (public/ in
 * the site, dist/api/ in the publisher). Nothing is written here.
 *
 * `registry` is the section's article array; `id` and `image` are read to
 * resolve `media:content` without touching the filesystem, and `date === ''`
 * (publication date unknown) keeps that article out of the feed.
 *
 * `indexExclusions` is the loaded ledger of articles withdrawn from the index.
 * Omit it and the ledger is read from `rootDir`; the corpus passes it explicitly
 * for canton sections, whose `rootDir` is a view that does not carry the file.
 */
export function buildSectionFeeds({ fs, path, rootDir, section, registry = [], layout = {}, repairSerpSnippet, indexExclusions }) {
  // NON opzionale, e senza fallback identita'. Il produttore reale dei feed e'
  // `scripts/build-api.mjs` del repo corpus (qui dentro l'unico altro chiamante
  // e' tests/rss-feeds-module.test.ts), quindi un default silenzioso renderebbe
  // la riparazione inerte proprio dove serve, dietro una CI verde di questo
  // repo. E' la forma dell'incidente SiteShellContract, peggiorata: un
  // parametro `undefined` mai invocato non lancia nemmeno un TypeError.
  if (typeof repairSerpSnippet !== 'function') {
    throw new TypeError(
      'buildSectionFeeds: repairSerpSnippet is required (issue #5453). Pass it from ' +
        'build-plugins/shared/clauseTail.mjs — the feeds ship stored corpus text verbatim without it.',
    );
  }
  const { seoDir, localesDir, slugDir } = { ...DEFAULT_LAYOUT, ...layout };

  const articles = parseSeoBlogs(fs, path, rootDir, seoDir, section.seoFiles);
  const slugs = parseBlogSlugs(
    fs,
    path,
    rootDir,
    resolveSlugFile(path, section.slugFile, slugDir),
    section.slugConst,
  );
  if (articles.size === 0) {
    return { id: section.id, articleCount: 0, slugCount: slugs.size, feeds: [] };
  }

  // `Article.image` is already absolute for blog heroes (the registry maps them
  // through `cdnBlogImage`), but the older `/images/places/*` entries are still
  // origin-relative and are NOT offloaded to the CDN — the filesystem probe this
  // replaces served exactly those from BASE_URL. Same split, no host guessing.
  //
  // The same registry value keys the cover's credit record (P14), read from
  // the same two layouts as the article page: `content/image-credits` in the
  // corpus repo (the real producer, scripts/build-api.mjs), and
  // `packages/articles/content/image-credits` in the site.
  const imageCredits = createImageCreditReader(fs, [
    path.join(rootDir, 'packages/articles/content/image-credits'),
    path.join(rootDir, 'content/image-credits'),
  ], { legacyVisionRegistryRoot: rootDir });
  const images = new Map();
  const credits = new Map();
  for (const a of registry) {
    if (!a || !a.id || !a.image) continue;
    images.set(a.id, a.image.startsWith('http') ? a.image : `${BASE_URL}${a.image}`);
    const credit = imageCredits.get(a.image);
    if (credit) credits.set(a.id, credit);
  }

  // `date: ''` in the registry is the corpus stating that the publication date
  // is UNKNOWN (corpus PR 2082, "omit unverified historical article dates").
  // A feed item cannot exist without a `<pubDate>`, so such an article stays
  // out of every feed even if a stale `datePublished` literal survives in its
  // SEO entry: the registry is the editorial decision, the SEO literal is not.
  // Only the explicit '' marker counts — a registry row without a `date` field
  // at all (image-only callers) says nothing about the date.
  const unknownDateIds = rssUnknownDateIds(registry);
  // A noindex page is not something to announce to subscribers and aggregators.
  // This is the opposite call from a canonical override, whose page stays
  // indexable through its winner and whose item therefore stays in the feed.
  const withdrawn = indexExclusions ?? loadArticleIndexExclusions(
    fs,
    ARTICLE_INDEX_EXCLUSIONS_FILES.map((candidate) => path.join(rootDir, candidate)),
  );
  const feedArticles = unknownDateIds.size || withdrawn.size
    ? new Map([...articles].filter(([id]) => (
      !unknownDateIds.has(id) && !withdrawn.has(articleIndexExclusionKey(section.id, id))
    )))
    : articles;

  // Which locales own a body file, per article: the same availability og-pages
  // judges a page by, read once per section (directory listing only).
  const bodyIds = readArticleBodyIds(fs, path, path.join(rootDir, localesDir, section.bodyDir));

  const feeds = [];
  for (const locale of RSS_LOCALES) {
    const metaFileName = section.metaFile(locale);
    const { titles, excerpts } = parseLocalizedFields(fs, path, rootDir, localesDir, metaFileName);
    const bodies = parseBlogBodies(fs, path, rootDir, localesDir, section.bodyDir, locale);

    const xml = renderFeed(section, locale, feedArticles, slugs, titles, excerpts, bodies, bodyIds, images, credits, repairSerpSnippet);
    if (!xml) continue;

    feeds.push([section.feedFile(locale), xml]);
    // The main feed is a byte copy of the Italian one — the IT feed already
    // self-links to the main filename (see `feedUrl` above), so no re-render.
    if (locale === 'it') feeds.push([section.mainFeed, xml]);
  }

  return { id: section.id, articleCount: articles.size, slugCount: slugs.size, feeds };
}

/**
 * Build every feed in `sections`. `registries` is keyed by section id.
 * Defaults to the active publisher table for the corpus/R2 caller; a site
 * emitter must pass `SITE_RSS_SECTIONS` explicitly.
 */
export function buildAllRssFeeds({ fs, path, rootDir, registries = {}, layout = {}, repairSerpSnippet, sections = RSS_SECTIONS, indexExclusions }) {
  return sections.map((section) =>
    buildSectionFeeds({
      fs,
      path,
      rootDir,
      section,
      registry: registries[section.id] ?? [],
      layout,
      repairSerpSnippet,
      indexExclusions,
    }),
  );
}
