/**
 * The `ssg-article-grid` block on the article-hub landing pages
 * (`/articoli-frontaliere/`, `/articoli-svizzera/` and their locale slugs).
 *
 * ─── Why this lives here ──────────────────────────────────────────────────
 * Two producers need to emit this exact markup:
 *
 *   1. the site's full build — `build-plugins/staticPagesPlugin.ts`, which
 *      renders the whole landing page from scratch;
 *   2. nanako's fast-publish — which has to refresh the grid on every article
 *      it publishes, because the landing is the ONLY article surface a full
 *      deploy still owned.
 *
 * Before this module existed, only (1) could emit it. When
 * `ARTICOLIFRONTALIERE_BUILD_EMIT_SKIP` was turned on (2026-07-29 19:28) the
 * site stopped writing the landing to the shard and nothing took over: the
 * grid froze at its 2026-07-29 contents while every article published after
 * it was live at its own URL, listed in `/tutti/`, and in the sitemap. The
 * hub — the page a reader actually lands on — kept showing a week-old set,
 * and nothing failed, which is why it went unnoticed.
 *
 * Extracted VERBATIM from staticPagesPlugin so the bytes are unchanged; the
 * two call sites differ only in where they read titles from (see
 * `resolveMeta`), because the site has its SEO map and the corpus has its
 * `blog-meta-<locale>` chunks.
 *
 * The renderer also flattens the small markdown subset that can arrive in a
 * corpus excerpt. The card is a plain-text preview, so headings and emphasis
 * must not be escaped into visible text as literal syntax. Both helpers stay
 * inside the `packages/articles` confinement boundary
 * (`tests/packages-articles-confinement.test.ts`).
 */

import { CDN_BLOG_BASE } from './blogImageCdnFinalize';
import { articleSourceDate } from './shared/sourceDates';
import { stripMarkdownPlain } from './shared/stripMarkdownPlain';
import { ARTICLE_HUB_CARD_LIMIT } from './shared/articleHubCardBudget.mjs';

export { ARTICLE_HUB_CARD_LIMIT };

export type HubCardLocale = 'it' | 'en' | 'de' | 'fr';

/** One registry entry, as parsed from `blog-articles-data.ts`. */
export interface HubCardArticle {
  readonly id: string;
  readonly category: string;
  readonly date: string;
  readonly image: string;
}

/** Title + description for one card. `null` when the caller has neither. */
export interface HubCardMeta {
  readonly title: string;
  readonly desc: string;
}

/**
 * Shared static-card limit for article hubs, declared in
 * `shared/articleHubCardBudget.mjs` so standalone probes use the same value.
 *
 * Keeping this in the engine makes the site and corpus renderers agree on the
 * same concise editorial shortlist. The full article archive remains
 * available separately; the landing grid surfaces only its newest entries.
 */
export interface RenderArticleHubCardsArgs {
  /** Registry entries, ALREADY sorted newest-first — the order is the caller's. */
  readonly articles: readonly HubCardArticle[];
  readonly locale: HubCardLocale;
  /** Section slug for this locale, e.g. `articoli-frontaliere`. */
  readonly sectionSlug: string;
  /** `''` for IT (served at the root), else `en` / `de` / `fr`. */
  readonly localePrefix: string;
  /**
   * id → slug for `locale`. An article without a slug has no page in `locale`:
   * it gets no card, the link is never built on the id.
   */
  readonly resolveSlug: (id: string) => string | undefined;
  /**
   * False for an article that has no page in `locale` (its translation is not
   * published yet): it gets no card, and the next article takes its place, so
   * the grid never links a missing page and still shows `limit` cards.
   *
   * Absent, the default is the slug alone: an article is listed only when
   * `resolveSlug` gives it a slug. A caller that can tell whether the body
   * exists should pass the page rule (`isArticleLocaleEmitted`), because a slug
   * without its body is not a page either.
   */
  readonly hasLocalePage?: (id: string) => boolean;
  /**
   * Card title + description. The site passes its SEO map keyed by path; the
   * corpus passes its `blog-meta-<locale>` lookup keyed by id. Returning null
   * makes the card fall back to a de-slugified id, exactly as before.
   */
  readonly resolveMeta: (id: string, articlePath: string) => HubCardMeta | null;
  /** Resolve the final owned route for the emitted card href, when available. */
  readonly resolveHref?: (href: string) => string;
  /** Cards to render. Defaults to the shared card-count limit. */
  readonly limit?: number;
}

export const ARTICLES_HEADING: Record<string, string> = {
  it: 'Ultimi Articoli per Frontalieri',
  en: 'Latest Articles for Cross-Border Workers',
  de: 'Neueste Artikel für Grenzgänger',
  fr: 'Derniers Articles pour Frontaliers',
};

const CATEGORY_COLORS: Record<string, string> = {
  fiscale: 'background:var(--color-accent-subtle);color:#4338ca',
  pratico: 'background:#ecfdf5;color:#047857',
  novita: 'background:#fff7ed;color:#c2410c',
  pensione: 'background:#fdf4ff;color:#7e22ce',
};

const CATEGORY_LABELS: Record<string, Record<string, string>> = {
  fiscale: { it: 'Fiscale', en: 'Tax', de: 'Steuer', fr: 'Fiscal' },
  pratico: { it: 'Pratico', en: 'Practical', de: 'Praktisch', fr: 'Pratique' },
  novita: { it: 'Novità', en: 'News', de: 'News', fr: 'Actualité' },
  pensione: { it: 'Pensione', en: 'Pension', de: 'Rente', fr: 'Retraite' },
};

/** Same escaping the site applies — kept local so this module imports nothing. */
function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Card previews are plain text, even when the source excerpt is markdown.
 *
 * `refresh-hub-landing` flattens escaped newlines in meta fields to spaces
 * before it calls this shared renderer. Add a line boundary before heading
 * markers so the shared plain-text stripper can remove both the normal
 * multiline form and the flattened `... ## Heading` form. The replacement is
 * deliberately local to markdown heading markers; ordinary hash text stays
 * untouched.
 */
function stripHubMarkdown(value: string): string {
  const withHeadingBoundaries = String(value ?? '').replace(
    /(^|\s)(#{1,6})(?=\s)/g,
    '$1\n$2',
  );
  return stripMarkdownPlain(withHeadingBoundaries);
}

/**
 * A hero at the root of `/images/blog` (site-relative, or already on the site
 * or CDN host). Only these have a 480w thumbnail
 * (`scripts/generate-image-thumbnails.mjs`).
 */
const ROOT_BLOG_IMAGE = /^(?:https:\/\/(?:cdn\.)?frontaliereticino\.ch)?\/images\/blog\/([^/?#\s]+)\.(?:webp|png|jpe?g|avif)$/i;

/**
 * `srcset` with the 480w thumbnail alone: nothing is encoded at build time, and
 * a high-density phone offered the 1200w file as well takes it for every card.
 * `src` stays the 1200w hero, for crawlers and as the fallback. The thumbnail
 * URL is absolute on the CDN, where the deploy offloads it. A missing thumbnail
 * would leave a broken card (the browser does not fall back to `src` by itself),
 * hence the `onerror`.
 */
function cardSrcSetAttrs(image: string): string {
  const base = ROOT_BLOG_IMAGE.exec(image)?.[1];
  if (!base) return '';
  // Grid: one column, two from 640px, three from 1024px inside a 56rem shell.
  return ` srcset="${CDN_BLOG_BASE}/thumbnails/${base}-480w.webp 480w"`
    + ' sizes="(min-width: 1024px) 280px, (min-width: 640px) 50vw, 100vw"'
    + ` onerror="this.onerror=null;this.removeAttribute('srcset')"`;
}

/**
 * The inner HTML of `<div class="ssg-article-grid">` — cards only, no wrapper.
 *
 * The per-card styles are CSS classes rather than inline style attributes.
 * The shared 16-card limit keeps the landing grid a concise preview; readers
 * can reach the full archive from the hub navigation. The `.ssg-*` rules live
 * in `public/assets/seo-static.css`, already linked on these pages.
 */
export function renderArticleHubCards(args: RenderArticleHubCardsArgs): string {
  const { articles, locale, sectionSlug, localePrefix, resolveSlug, resolveMeta, resolveHref, hasLocalePage } = args;
  const limit = args.limit ?? ARTICLE_HUB_CARD_LIMIT;
  // Safe default: no predicate means "the slug is the page", never "every row
  // is listed". A card whose locale has no slug is omitted instead of linking
  // the article id, which is not a URL.
  const slugOf = (id: string): string | undefined => {
    const slug = resolveSlug(id);
    return typeof slug === 'string' && slug.trim().length > 0 ? slug : undefined;
  };
  const listed = articles.filter((art) => slugOf(art.id) !== undefined && (!hasLocalePage || hasLocalePage(art.id)));

  return listed.slice(0, limit).map((art, idx) => {
    const artSlug = slugOf(art.id) as string;
    // Trailing slash: the canonical form. The renderer passes both the stable
    // article id and the final path to `resolveMeta`: callers may resolve
    // metadata by id (as the canton renderer does) or by a normalised path (as
    // the static-page renderer does).
    const artPath = localePrefix
      ? `/${localePrefix}/${sectionSlug}/${artSlug}/`
      : `/${sectionSlug}/${artSlug}/`;
    const meta = resolveMeta(art.id, artPath);
    const href = resolveHref ? resolveHref(artPath) : artPath;
    const title = meta
      ? esc(stripHubMarkdown(meta.title))
      : art.id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    // Strip source markdown before truncating and escaping. Escaping first can
    // cut inside an entity when a `&` lands near the limit (`…&am`), while
    // truncating before the strip can leave a visible heading marker behind.
    const descText = meta ? stripHubMarkdown(meta.desc) : '';
    const desc = meta ? esc(descText.substring(0, 150)) : '';
    const catColor = CATEGORY_COLORS[art.category] ?? CATEGORY_COLORS.fiscale;
    const catLabel = CATEGORY_LABELS[art.category]?.[locale] ?? art.category;
    // timeZone pinned: 17 registry entries are bare `YYYY-MM-DD`, parsed as
    // midnight UTC, and an unpinned toLocaleDateString formats them in the
    // runner's zone — `2026-06-30` renders "29 giu 2026" under TZ=America/*.
    // Dormant on GitHub runners (UTC) and exactly the drift to avoid now that
    // two different machines emit this same markup.
    //
    // `date: ''` is the corpus saying the publication date is UNKNOWN (corpus
    // PR 2082): no date span at all, never `new Date('')` → "Invalid Date".
    const sourceDate = articleSourceDate(art.date);
    const dateHtml = sourceDate
      ? `<span class="ssg-art-date">${new Date(sourceDate).toLocaleDateString(
        locale === 'it' ? 'it-IT' : locale,
        { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' },
      )}</span>`
      : '';
    // First two cards are above-the-fold on the hub — mark them
    // fetchpriority="high" (eager load, but flagged to the browser as LCP
    // candidates) to prioritize the likely LCP images.
    const imgLoadingAttrs = idx < 2 ? ' fetchpriority="high"' : ' loading="lazy"';
    // The visible label includes category, date, title, and description. A
    // title-only aria-label would override that text as the accessible name
    // and fail WCAG 2.5.3 (Label in Name). Let visible descendants provide
    // the anchor's name instead.
    return `<a href="${href}" class="ssg-art-card"><img src="${art.image}" alt="${title}" width="400" height="200" class="ssg-art-img"${cardSrcSetAttrs(art.image)}${imgLoadingAttrs}><div class="ssg-art-body"><span class="ssg-art-cat" style="${catColor}">${esc(catLabel)}</span>${dateHtml}<h3 class="ssg-art-title">${title}</h3>${desc ? `<p class="ssg-art-desc">${desc}</p>` : ''}</div></a>`;
  }).join('');
}

/** Opening tag of the grid, as emitted by staticPagesPlugin. */
export const ARTICLE_HUB_GRID_OPEN = '<div class="ssg-article-grid">';
const GRID_OPEN = ARTICLE_HUB_GRID_OPEN;

/**
 * Footer nav of the SSG root shell, and the LAST element inside
 * `<div class="s-wWmcGm">` on every landing staticPagesPlugin emits — hub
 * branches, article branches and the generic fallback alike. That is what
 * makes it the insert anchor for `ensureArticleHubCards`: the grid always
 * goes immediately before it, so inserting there reproduces the site
 * template's own ordering rather than guessing at one.
 */
export const ARTICLE_HUB_SHELL_NAV_OPEN = '<nav class="s-eazYqN">';

/**
 * `<h2>` + grid, as ONE block — the exact bytes staticPagesPlugin emits
 * between `</article>` and the footer nav on both hub branches.
 *
 * Extracted because three call sites now produce it (the frontaliere hub
 * branch, the svizzera hub branch, and `ensureArticleHubCards` below) and a
 * literal repeated three times drifts. With one producer, a change to the
 * heading tag or the grid marker reaches every emitter at once — which is the
 * property the corpus-side refresher depends on to find the marker at all.
 */
export function renderArticleHubGridBlock(cardsHtml: string, headingLocale: string): string {
  const heading = ARTICLES_HEADING[headingLocale] ?? ARTICLES_HEADING.it;
  // No-op on all four current headings (no `&<>"` in any of them), so the
  // bytes are unchanged; present so a future heading with an ampersand cannot
  // emit invalid markup.
  return `<h2 class="s-sXAwQz">${esc(heading)}</h2>${GRID_OPEN}${cardsHtml}</div>`;
}

/**
 * An EMPTY inline-styled box — the CLS reservation staticPagesPlugin's generic
 * fallback branch puts where a hub's content would go
 * (`<div style="${sp};height:38rem;margin-top:1.5rem"></div>`). Matched only
 * when it sits immediately before the shell nav, and only when it has no
 * children and no text: that is reserved space with nothing in it, and the
 * grid is precisely the content it was reserving.
 *
 * NOT an ad slot. AdSense placeholders are class-based
 * (`<div class="s-1zvlaE" aria-hidden="true">`), never inline-styled, so this
 * pattern cannot match one — Non-Negotiable #7 stays intact.
 */
const TRAILING_EMPTY_SKELETON = /<div style="[^"]*"><\/div>$/;

/**
 * The head of a refreshed landing is the live copy's, not this render's: an
 * image preload written for a card of an older grid stays there and downloads at
 * high priority a picture the page no longer shows. Only the hero's preload is
 * kept. No hero found → nothing is touched.
 */
function dropStaleCardPreloads(html: string): string {
  const hero = /<img class="s-zYpvpO" src="([^"]+)"/.exec(html)?.[1];
  if (!hero) return html;
  return html.replace(
    /\s*<link rel="preload" as="image"[^>]*\bhref="([^"]+)"[^>]*>/g,
    (tag, href: string) => (href.includes('/images/blog/') && href !== hero ? '' : tag),
  );
}

/**
 * Put the grid on a landing page — refreshing it when present, CREATING it
 * when it is not.
 *
 * ─── The deadlock this closes ────────────────────────────────────────────
 * `replaceArticleHubCards` can only refresh, and the site build is no longer
 * on the serving path for these pages: `scripts/lib/deploy-shard-sections.sh`
 * excludes both article sections from the shard push loop unconditionally, so
 * nothing this build emits for them ever reaches the shard the Worker serves.
 *
 * That left `/articoli-svizzera/` (x4 locales) with no writer at all. Its live
 * bytes come from the GENERIC fallback branch — copy, an empty 38rem box, the
 * nav — emitted before the hub branch at `staticPagesPlugin.ts` existed, so it
 * carries no `ssg-article-grid` marker. The site cannot rewrite it (not on the
 * serving path); the corpus would not (no marker to replace, `absent++`,
 * exit 0). 617 articles, zero of them reachable from the page readers land on,
 * frozen since 2026-07-29 with nothing red anywhere.
 *
 * Refresh-only is what made "nobody writes" reachable. Create-or-refresh makes
 * it unreachable: the side that IS on the serving path can now produce the
 * marker it needs, and the first run self-heals into the ordinary replace path
 * for every run after it.
 *
 * ─── Fail-closed, unchanged ──────────────────────────────────────────────
 * A marker that is present but unbalanced still returns `null` — a malformed
 * page is a page someone should look at, not one to overwrite. A page with no
 * shell nav also returns `null`: without the anchor there is no defensible
 * place to put the grid, and "append somewhere" is how a hub ends up with its
 * cards after `</html>`.
 */
export function ensureArticleHubCards(
  html: string,
  cardsHtml: string,
  headingLocale: string,
): string | null {
  // Marker present → this is a refresh, and an unbalanced grid must still
  // refuse rather than fall through to the insert path (which would leave the
  // broken grid in place AND add a second one).
  if (html.includes(GRID_OPEN)) {
    const refreshed = replaceArticleHubCards(html, cardsHtml);
    return refreshed === null ? null : dropStaleCardPreloads(refreshed);
  }

  const at = html.lastIndexOf(ARTICLE_HUB_SHELL_NAV_OPEN);
  if (at === -1) return null;

  const head = html.slice(0, at).replace(TRAILING_EMPTY_SKELETON, '');
  return dropStaleCardPreloads(head + renderArticleHubGridBlock(cardsHtml, headingLocale) + html.slice(at));
}

/**
 * Swap the grid inside an already-rendered landing page.
 *
 * The fast-publish path does NOT rebuild the landing — its editorial copy,
 * FAQ block, nav and head are the site build's output and must survive
 * untouched. Only the grid is a function of the corpus, so only the grid is
 * replaced.
 *
 * Scanned with a depth counter rather than a regex: the cards contain nested
 * `<div>`s, so `<div class="ssg-article-grid">[\s\S]*?</div>` would stop at
 * the first inner close and silently truncate the page — and a truncated hub
 * still returns 200, which is the failure mode worth engineering against.
 *
 * Returns `null` when the marker is absent or unbalanced; callers must treat
 * that as "leave the page alone", never as "write an empty grid".
 */
export function replaceArticleHubCards(html: string, cardsHtml: string): string | null {
  const start = html.indexOf(GRID_OPEN);
  if (start === -1) return null;

  let i = start + GRID_OPEN.length;
  let depth = 1;
  const openRx = /<div\b/gi;
  const closeRx = /<\/div>/gi;

  while (depth > 0) {
    openRx.lastIndex = i;
    closeRx.lastIndex = i;
    const nextOpen = openRx.exec(html);
    const nextClose = closeRx.exec(html);
    if (!nextClose) return null;               // unbalanced — refuse
    if (nextOpen && nextOpen.index < nextClose.index) {
      depth++;
      i = nextOpen.index + nextOpen[0].length;
    } else {
      depth--;
      i = nextClose.index + nextClose[0].length;
    }
  }

  const end = i - '</div>'.length;
  return html.slice(0, start + GRID_OPEN.length) + cardsHtml + html.slice(end);
}
