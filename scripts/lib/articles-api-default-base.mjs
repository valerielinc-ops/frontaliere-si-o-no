/**
 * Default origin of the published article-corpus JSON API.
 *
 * Pure leaf on purpose: no `process.env`, no `window`, and its only import is the
 * JSON identity of the corpus (`corpus-identity.json`, the single place that names
 * the corpus account; read as JSON, not through `corpus-identity.mjs`, because that
 * module carries a Node-only CLI). It is read by
 * Node scripts (`scripts/lib/articles-api-base.mjs`), by the browser bundle
 * (`services/articlesApiBase.ts`) and by the Vite build plugins
 * (`build-plugins/shared/publishedArticleLinkIndex.ts`), so the three defaults
 * cannot drift apart. The Cloudflare Worker is a standalone file that cannot
 * import it; `tests/articles-api-default-base.test.ts` pins the two together.
 *
 * The corpus publisher deploys the API as static files on GitHub Pages
 * (`/manifest.json`, `/slugs.json`, `/meta-<locale>.json`, `/bodies/...`).
 * Keep this origin aligned with the corpus publish-api deployment.
 */
import identity from './corpus-identity.json' with { type: 'json' };

export const DEFAULT_ARTICLES_API_BASE = identity.pagesBase;
