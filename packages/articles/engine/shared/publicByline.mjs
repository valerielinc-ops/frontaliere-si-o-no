/**
 * The signature a reader sees on an article.
 *
 * Owner decision 2026-12-26: articles recorded under the invented bylines are
 * signed by the newsroom. The records keep their `authorSlug`/`authorName`, and
 * the profile pages under /autori/ keep their addresses and their disclosure;
 * only what is shown (byline, structured data, feed) goes through here.
 *
 * Plain `.mjs`: `rssFeeds.mjs` runs under Node without a TypeScript loader.
 */

export const NEWSROOM_BYLINE = Object.freeze({
  authorSlug: 'redazione',
  authorName: 'Redazione Frontaliere Ticino',
});

const INVENTED_SLUGS = new Set(['marco-ferrari', 'laura-bianchi']);
const INVENTED_NAMES = new Set(['Marco Ferrari', 'Laura Bianchi']);

/** @param {string | undefined} name */
export function isInventedByline(name) {
  return INVENTED_NAMES.has(String(name ?? '').trim());
}

/**
 * The slug decides; the name only when the record carries no slug.
 *
 * @param {{ authorSlug?: string, authorName?: string }} article
 * @returns {{ authorSlug?: string, authorName?: string }}
 */
export function publicArticleByline({ authorSlug, authorName }) {
  const invented = authorSlug ? INVENTED_SLUGS.has(authorSlug) : isInventedByline(authorName);
  return invented ? { ...NEWSROOM_BYLINE } : { authorSlug, authorName };
}
