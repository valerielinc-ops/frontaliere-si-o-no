/**
 * Default origin of the published article-corpus JSON API.
 *
 * Pure leaf on purpose: no `process.env`, no `window`, no imports. It is read by
 * Node scripts (`scripts/lib/articles-api-base.mjs`), by the browser bundle
 * (`services/articlesApiBase.ts`) and by the Vite build plugins
 * (`build-plugins/shared/publishedArticleLinkIndex.ts`), so the three defaults
 * cannot drift apart. The Cloudflare Worker is a standalone file that cannot
 * import it; `tests/articles-api-default-base.test.ts` pins the two together.
 *
 * The API is served as static files from the CDN under a fixed prefix
 * (`/manifest.json`, `/slugs.json`, `/meta-<locale>.json`, `/bodies/...`).
 * The files must be on that prefix before this value reaches production.
 */
export const DEFAULT_ARTICLES_API_BASE = 'https://cdn.frontaliereticino.ch/edge/articles-api';
